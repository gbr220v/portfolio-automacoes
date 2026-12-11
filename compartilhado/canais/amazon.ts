// Base da Selling Partner API (Amazon) da conta A: credencial, token LWA e chamada autenticada.
//
// App privado (Solution Provider Portal, aprovado em 16/10/2026), autorizado na própria conta.
// Chaves em <CREDENCIAIS>/Amazon A Credenciais.txt, fora do projeto. O arquivo pode ter qualquer formato:
// cada chave é reconhecida pelo começo dela (client id "amzn1.application-oa2-client.", secret "amzn1.oa2-cs.v1.",
// refresh token "Atzr|"). O id do vendedor (token de comerciante) vai numa linha "SELLER_ID=…", se houver.
// Nunca imprimir as chaves: as mensagens só dizem se cada uma foi encontrada.
//
// Token: refresh token (longa duração) -> access token de 1 hora em POST api.amazon.com/auth/o2/token.
// Chamada: header x-amz-access-token; sem IAM nem assinatura SigV4.
// Roda no bun e no node (o robô da NF-e roda no node por causa do navegador): nada de Bun.* aqui.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const CREDENCIAIS = process.env.CREDENCIAIS ?? "./credenciais";
export const ARQUIVO = join(CREDENCIAIS, "Amazon A Credenciais.txt");
export const API = "https://sellingpartnerapi-na.amazon.com"; // região NA (o Brasil fica nela)
// Amazon.com.br: o id é público (tabela "Marketplace IDs" da doc da SP-API); aqui vem do ambiente
export const MARKETPLACE = process.env.AMAZON_MARKETPLACE_ID ?? "ID_DO_MARKETPLACE";
// id do vendedor (token de comerciante). Não é segredo (vai no link da loja), mas fica fora do código do portfólio.
export const SELLER_ID = process.env.AMAZON_SELLER_ID ?? "SELLER_ID_EXEMPLO";
const LWA = "https://api.amazon.com/auth/o2/token";

export type Credencial = { clientId: string; secret: string; refresh: string; sellerId: string };

/** Lê as chaves do arquivo; se faltar alguma, diz qual (sem mostrar as que achou). */
export async function lerCredencial(): Promise<Credencial> {
  if (!existsSync(ARQUIVO)) throw new Error(`Não achei ${ARQUIVO}`);
  const texto = readFileSync(ARQUIVO, "utf8");
  const achar = (re: RegExp) => texto.match(re)?.[0] ?? "";
  const c: Credencial = {
    clientId: achar(/amzn1\.application-oa2-client\.[A-Za-z0-9]+/),
    secret: achar(/amzn1\.oa2-cs\.v1\.[A-Za-z0-9]+/),
    refresh: achar(/Atzr\|[^\s"']+/),
    sellerId: texto.match(/SELLER_ID\s*[=:]\s*([A-Z0-9]{8,20})/i)?.[1] ?? "",
  };
  const faltam = [
    !c.clientId && "client id (amzn1.application-oa2-client.…)",
    !c.secret && "client secret (amzn1.oa2-cs.v1.…)",
    !c.refresh && "refresh token (Atzr|…)",
  ].filter(Boolean);
  if (faltam.length) throw new Error(`${ARQUIVO}: falta ${faltam.join(", ")}`);
  return c;
}

let cache: { token: string; vence: number } | null = null;

/** Access token válido (pede outro quando falta menos de 5 minutos). */
export async function token(): Promise<string> {
  if (cache && cache.vence - Date.now() > 5 * 60_000) return cache.token;
  const c = await lerCredencial();
  const resp = await fetch(LWA, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.clientId, client_secret: c.secret }),
  });
  const json: any = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.access_token) throw new Error(`LWA recusou (${resp.status}): ${json.error ?? ""} ${json.error_description ?? ""}`.trim());
  cache = { token: json.access_token, vence: Date.now() + Number(json.expires_in ?? 3600) * 1000 };
  return cache.token;
}

/** Chamada autenticada. Devolve o JSON ou lança o erro da Amazon (code + message). */
export async function chamar(
  metodo: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  caminho: string,
  query: Record<string, string | number | string[]> = {},
  corpo?: object,
): Promise<any> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) qs.set(k, Array.isArray(v) ? v.join(",") : String(v));
  const url = `${API}${caminho}${qs.size ? `?${qs}` : ""}`;
  for (let t = 0; ; t++) {
    const resp = await fetch(url, {
      method: metodo,
      headers: {
        "x-amz-access-token": await token(),
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": "LojaA-Integracao/1.0 (Language=TypeScript; Platform=Bun)",
      },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    // 429 = passou do ritmo da operação (cada uma tem o seu): espera e tenta de novo
    if (resp.status === 429 && t < 6) { await new Promise((r) => setTimeout(r, 2000 * (t + 1))); continue; }
    const texto = await resp.text();
    const json = texto ? JSON.parse(texto) : null;
    if (!resp.ok) {
      const erros = (json?.errors ?? []).map((e: any) => `[${e.code}] ${e.message}${e.details ? ` (${e.details})` : ""}`).join(" | ");
      throw new Error(`Amazon ${metodo} ${caminho} -> HTTP ${resp.status}: ${erros || texto.slice(0, 300)}`);
    }
    return json;
  }
}

/** Todos os anúncios da conta (ou só os do filtro, ex.: { variationParentSku: "1001-MAS" } = as variações de um pai).
 * A busca (searchListingsItems) para em 1.000 itens por consulta e a conta já passou disso (1.062 em 20/10/2026, e
 * alguns pais com muitas variações ficavam de fora): lê em ordem crescente de SKU e, se não couber, em ordem
 * decrescente, e junta. Lança erro se a união não fechar com o total que a própria Amazon informa (aí é dividir por
 * data de criação). */
export async function todosAnuncios(includedData: string, filtro: Record<string, string> = {}): Promise<any[]> {
  const itens = new Map<string, any>();
  let total = 0;
  for (const sortOrder of ["ASC", "DESC"]) {
    let pageToken: string | undefined;
    let lidos = 0;
    do {
      const q: Record<string, string> = { marketplaceIds: MARKETPLACE, includedData, pageSize: "20", sortBy: "sku", sortOrder, ...filtro };
      if (pageToken) q.pageToken = pageToken;
      const r: any = await chamar("GET", `/listings/2021-08-01/items/${SELLER_ID}`, q);
      total = r.numberOfResults ?? total;
      for (const it of r.items ?? []) { if (!itens.has(it.sku)) itens.set(it.sku, it); lidos++; }
      pageToken = r.pagination?.nextToken;
    } while (pageToken);
    if (lidos >= total) break;
  }
  if (itens.size < total) throw new Error(`a busca da Amazon trouxe ${itens.size} de ${total} anúncios: passou de 2.000, dividir por data de criação`);
  return [...itens.values()];
}

/** Um anúncio pelo SKU (o pai não vem no filtro variationParentSku). */
export async function anuncio(sku: string, includedData: string): Promise<any> {
  return chamar("GET", `/listings/2021-08-01/items/${SELLER_ID}/${encodeURIComponent(sku)}`, { marketplaceIds: MARKETPLACE, includedData });
}
