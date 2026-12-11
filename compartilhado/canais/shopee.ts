// Base comum da Shopee Open Platform (API v2): credencial, token salvo e chamada assinada.
//
// Credencial: <CREDENCIAIS>/Shopee A Live.txt (produção) ou Shopee A.txt (teste), com Partner ID + Partner Key.
// O app é um só para as lojas A, B e C.
// Token salvo em <CREDENCIAIS>/Shopee <CONTA> token.json, fora do projeto.
// A chave nunca é impressa: as mensagens de erro mostram só os rótulos do arquivo.
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { empurrarToken, puxarToken } from "../tokens.ts";

export const DESKTOP = process.env.PASTA_AVISOS ?? "."; // só para os avisos, que precisam ficar à vista
export const CREDENCIAIS = process.env.CREDENCIAIS ?? "./credenciais"; // chaves e tokens dos canais
// a Shopee volta para cá com ?code=&shop_id=; tem que bater com o Redirect URL Domain do app (com www)
export const REDIRECT = "https://www.loja-a.exemplo.com.br";

// Testados nessa ordem; fica o primeiro que aceita a credencial.
// Loja do Brasil troca o code e renova o token SÓ no host brasileiro: no global o code dá invalid_code
// (05/10/2026, não está no guia). O global continua listando as lojas autorizadas.
const HOSTS = {
  producao: ["https://openplatform.shopee.com.br", "https://partner.shopeemobile.com"],
  sandbox: ["https://openplatform.sandbox.test-stable.shopee.sg", "https://partner.test-stable.shopeemobile.com"],
};

export type Ambiente = keyof typeof HOSTS;

// Link de autorização no formato novo (sem sign), com endereço próprio do Brasil. Guia: open.shopee.com/developer-guide/20
export const AUTORIZAR: Record<Ambiente, string> = {
  producao: "https://open.shopee.com.br/auth",
  sandbox: "https://open.sandbox.test-stable.shopee.com.br/auth",
};

// Loja de outra região (ex.: a loja de teste de Singapura, porque o sandbox não cria loja do Brasil em 02/10/2026)
export const AUTORIZAR_GLOBAL: Record<Ambiente, string> = {
  producao: "https://open.shopee.com/auth",
  sandbox: "https://open.sandbox.test-stable.shopee.com/auth",
};

export type Credencial = { partnerId: number; partnerKey: string; dica?: Ambiente };

export type Token = {
  access_token: string;
  refresh_token: string;
  expira_em: number; // unix, do access_token (cerca de 4 h)
  refresh_expira_em: number; // unix, cerca de 30 dias; gira a cada renovação
  autorizacao_vence: number; // unix, 365 dias depois da autorização da loja
  shop_id: number;
  host: string;
  ambiente: Ambiente;
  loja?: { nome: string; regiao: string; status: string };
};

const agora = () => Math.floor(Date.now() / 1000);

/**
 * Arquivo da credencial: o de produção ("Live") antes do de teste. Um app só atende as 3 lojas,
 * então conta sem arquivo próprio (B, C) usa o app da A.
 */
function arquivoCredencial(conta: string): string {
  const candidatos = [...new Set([conta, "A"])].flatMap((c) => [`Shopee ${c} Live.txt`, `Shopee ${c}.txt`]);
  const achado = candidatos.map((n) => join(CREDENCIAIS, n)).find((c) => existsSync(c));
  if (!achado) throw new Error(`Não achei nenhum destes em ${CREDENCIAIS}: ${candidatos.join(", ")}`);
  return achado;
}

export async function lerCredencial(conta: string): Promise<Credencial> {
  const arquivo = arquivoCredencial(conta);
  const linhas = (await Bun.file(arquivo).text()).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // aceita "rótulo: valor", "rótulo = valor" ou o valor na linha de baixo do rótulo (como sai do console)
  const pares: { rotulo: string; valor: string }[] = [];
  for (let i = 0; i < linhas.length; i++) {
    const mesma = linhas[i].match(/^(.*?(?:id|key|chave)[^:=]*?)\s*[:=]\s*(\S+)$/i);
    if (mesma) pares.push({ rotulo: mesma[1], valor: mesma[2] });
    else if (/id|key|chave/i.test(linhas[i]) && linhas[i + 1]) pares.push({ rotulo: linhas[i], valor: linhas[++i] });
  }
  const ehId = (p: { rotulo: string; valor: string }) => /partner|id/i.test(p.rotulo) && /^\d+$/.test(p.valor);
  const ehKey = (p: { rotulo: string; valor: string }) => /key|chave/i.test(p.rotulo) && !/^\d+$/.test(p.valor) && p.valor.length >= 20;
  // com teste e produção no mesmo arquivo, vale a de produção ("Live")
  let id = pares.find((p) => ehId(p) && /live/i.test(p.rotulo)) ?? pares.find(ehId);
  let key = pares.find((p) => ehKey(p) && /live/i.test(p.rotulo)) ?? pares.find(ehKey);

  // arquivo sem rótulo: uma linha só de dígitos e outra longa
  if (!id || !key) {
    const soNumero = linhas.find((l) => /^\d{5,12}$/.test(l));
    const longa = linhas.find((l) => /^[A-Za-z0-9]{32,}$/.test(l));
    if (soNumero && longa) {
      id = { rotulo: "", valor: soNumero };
      key = { rotulo: "", valor: longa };
    }
  }
  if (!id || !key) {
    const rotulos = linhas.filter((l) => !/^[A-Za-z0-9]{12,}$/.test(l) && !/^\d+$/.test(l));
    throw new Error(`${arquivo}: não achei o Partner ID e a Partner Key. Rótulos lidos: ${rotulos.join(" | ") || "(nenhum)"}`);
  }
  const rotulos = `${id.rotulo} ${key.rotulo}`;
  const dica: Ambiente | undefined = /test|sandbox/i.test(rotulos) ? "sandbox" : /live|produ/i.test(rotulos) ? "producao" : undefined;
  return { partnerId: Number(id.valor), partnerKey: key.valor, dica };
}

export const caminhoToken = (conta: string) => join(CREDENCIAIS, `Shopee ${conta} token.json`);

export async function lerToken(conta: string): Promise<Token> {
  const arquivo = caminhoToken(conta);
  puxarToken(arquivo); // a VPS renova de madrugada (../tokens.ts)
  if (!existsSync(arquivo)) throw new Error(`Sem token salvo para ${conta}. Autorize a loja primeiro: bun token.ts ${conta} --link`);
  return JSON.parse(await Bun.file(arquivo).text());
}

export async function salvarToken(conta: string, token: Token) {
  await Bun.write(caminhoToken(conta), JSON.stringify(token, null, 2));
  empurrarToken(caminhoToken(conta));
}

/** sign = HMAC-SHA256 em hex de partner_id + caminho + timestamp (+ access_token + shop_id nas chamadas de loja). */
function assinar(cred: Credencial, caminho: string, ts: number, token?: { access_token: string; shop_id: number }): string {
  const base = `${cred.partnerId}${caminho}${ts}${token ? token.access_token + token.shop_id : ""}`;
  return createHmac("sha256", cred.partnerKey).update(base).digest("hex");
}

/** Query assinada; sem token é chamada pública/de autorização. */
export function query(cred: Credencial, caminho: string, token?: { access_token: string; shop_id: number }, extra: Record<string, string> = {}) {
  const ts = agora();
  const p: Record<string, string> = { ...extra, partner_id: String(cred.partnerId), timestamp: String(ts) };
  if (token) Object.assign(p, { access_token: token.access_token, shop_id: String(token.shop_id) });
  p.sign = assinar(cred, caminho, ts, token);
  return new URLSearchParams(p).toString();
}

/** Lê a resposta da Shopee: { error, message, response, request_id }. Erro vazio = sucesso. */
async function ler(resp: Response, caminho: string): Promise<any> {
  const texto = await resp.text();
  let json: any;
  try {
    json = JSON.parse(texto);
  } catch {
    throw new Error(`${caminho}: HTTP ${resp.status}, resposta não é JSON: ${texto.slice(0, 200)}`);
  }
  if (json.error) throw new Error(`${caminho} recusado (${json.error}): ${json.message}`);
  return json;
}

/** Chamada sem loja (pública ou de autorização). Devolve o JSON inteiro. */
export async function chamarPublica(cred: Credencial, host: string, metodo: "GET" | "POST", caminho: string, extra: Record<string, string> = {}, corpo?: object) {
  const resp = await fetch(`${host}${caminho}?${query(cred, caminho, undefined, extra)}`, {
    method: metodo,
    headers: { "content-type": "application/json" },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  return ler(resp, caminho);
}

/**
 * Descobre em qual endereço a credencial vale (teste ou produção), com uma chamada pública que só confere a assinatura.
 * Devolve também o erro de cada endereço recusado, para diagnóstico (IP fora da whitelist aparece aqui).
 */
export async function descobrirHost(cred: Credencial): Promise<{ host: string; ambiente: Ambiente; lojas: any[] }> {
  const ordem: Ambiente[] = cred.dica === "producao" ? ["producao", "sandbox"] : cred.dica === "sandbox" ? ["sandbox", "producao"] : ["producao", "sandbox"];
  const recusas: string[] = [];
  for (const ambiente of ordem) {
    for (const host of HOSTS[ambiente]) {
      try {
        const json = await chamarPublica(cred, host, "GET", "/api/v2/public/get_shops_by_partner", { page_size: "100", page_no: "1" });
        return { host, ambiente, lojas: json.authed_shop_list ?? json.response?.authed_shop_list ?? [] };
      } catch (e: any) {
        recusas.push(`${host}: ${e.message ?? e}`);
      }
    }
  }
  throw new Error(`Nenhum endereço aceitou a credencial:\n  ${recusas.join("\n  ")}`);
}

/** Renova com o refresh_token (que gira) e salva na hora. */
export async function renovar(conta: string, cred?: Credencial): Promise<Token> {
  cred ??= await lerCredencial(conta);
  const antigo = await lerToken(conta);
  const json = await chamarPublica(cred, antigo.host, "POST", "/api/v2/auth/access_token/get", {}, {
    refresh_token: antigo.refresh_token,
    shop_id: antigo.shop_id,
    partner_id: cred.partnerId,
  });
  const token: Token = {
    ...antigo,
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expira_em: agora() + json.expire_in,
    refresh_expira_em: agora() + 30 * 86400,
  };
  await salvarToken(conta, token); // o refresh antigo já morreu: salvar antes de qualquer outra chamada
  return token;
}

/** Chamada de loja assinada. Devolve o `response` da Shopee (ou o JSON inteiro, se não houver). */
export async function chamar(cred: Credencial, token: Token, metodo: "GET" | "POST", caminho: string, extra: Record<string, string> = {}, corpo?: object): Promise<any> {
  const resp = await fetch(`${token.host}${caminho}?${query(cred, caminho, token, extra)}`, {
    method: metodo,
    headers: { "content-type": "application/json" },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const json = await ler(resp, caminho);
  return json.response ?? json;
}

/** Credencial + token válido (renova sozinho se faltar menos de 5 min), prontos para chamar. */
export async function conectar(conta: string) {
  conta = conta.toUpperCase();
  const cred = await lerCredencial(conta);
  let token = await lerToken(conta);
  if (token.expira_em - agora() < 300) token = await renovar(conta, cred);
  return { cred, token };
}
