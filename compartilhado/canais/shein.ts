// Base comum da API da SHEIN (SHEIN Open Platform): credencial do app, chaves de cada loja e chamada assinada.
//
// Montado em 10/11/2026 a partir do SDK oficial da Shein (github.com/sheinsight/open-sdk-java: SignUtil, AesUtil e
// HttpClientProxy). Ligado às 3 lojas em 24/11/2026. Passo a passo em
// projetos/01-clientes-api-marketplaces/docs/shein.md.
//
// App: <CREDENCIAIS>/API Shein.txt, com as linhas "App ID:" e "App Secret:".
// Chaves de cada loja: <CREDENCIAIS>/API Shein <CONTA> token.json ({ openKeyId, secretKey, loja, salvo_em }).
// As chaves NÃO vencem: valem até a loja tirar a autorização ou pedir chave nova no painel. Numa reautorização o
// openKeyId continua o mesmo e a secretKey muda (a antiga para de funcionar).
import { existsSync } from "node:fs";
import { createDecipheriv, createHmac, randomUUID } from "node:crypto";
import { join } from "node:path";

export const CREDENCIAIS = process.env.CREDENCIAIS ?? "./credenciais"; // chaves e tokens dos canais
export const API = "https://openapi.sheincorp.com"; // o outro domínio oficial (openapi.sheincorp.cn) é o da China
export const AUTORIZACAO = "https://openapi-sem.sheincorp.com/#/empower"; // só para o link; chamar a API aqui dá erro
// A Shein só aceita volta com https:// (Depuração de autorização, 24/11/2026). A home da loja A mantém ?tempToken=... na barra.
export const REDIRECT = "https://www.loja-a.exemplo.com.br";
export const CONTAS = ["A", "B", "C"] as const;

export type App = { appId: string; appSecret: string };
export type Chaves = { openKeyId: string; secretKey: string; loja?: unknown; salvo_em?: string };

const ARQUIVO_APP = join(CREDENCIAIS, "API Shein.txt");
export const caminhoChaves = (conta: string) => join(CREDENCIAIS, `API Shein ${conta} token.json`);

export function conferirConta(conta: string | undefined): string {
  const c = (conta ?? "").toUpperCase();
  if (!(CONTAS as readonly string[]).includes(c)) throw new Error(`Conta inválida: "${conta ?? ""}". Use ${CONTAS.join(", ")}.`);
  return c;
}

export async function lerApp(): Promise<App> {
  if (!existsSync(ARQUIVO_APP)) throw new Error(`Não achei ${ARQUIVO_APP} (linhas "App ID:" e "App Secret:")`);
  const texto = await Bun.file(ARQUIVO_APP).text();
  const appId = texto.match(/App ID:\s*(\S+)/i)?.[1];
  const appSecret = texto.match(/App Secret:\s*(\S+)/i)?.[1];
  if (!appId || !appSecret) throw new Error(`${ARQUIVO_APP} sem "App ID:" ou "App Secret:"`);
  return { appId, appSecret };
}

// Assinatura de toda chamada (SignUtil.calculateSignature do SDK):
//   5 caracteres aleatórios + base64( hex( HMAC-SHA256( chave = segredo + aleatórios, texto = "id&timestamp&caminho" ) ) )
// "caminho" é só o path (/open-api/...), sem domínio e sem query string. Timestamp em ms; vale 5 minutos.
// Na troca do tempToken, id = App ID e segredo = App Secret; no resto, id = openKeyId e segredo = secretKey da loja.
export function assinar(id: string, segredo: string, caminho: string, timestamp: string, aleatorio = randomUUID().slice(0, 5)): string {
  const hex = createHmac("sha256", segredo + aleatorio).update(`${id}&${timestamp}&${caminho}`, "utf8").digest("hex");
  return aleatorio + Buffer.from(hex, "utf8").toString("base64");
}

// A secretKey vem cifrada na troca do tempToken (AesUtil.decrypt do SDK): AES-128-CBC com PKCS5, chave = 16 primeiros
// bytes do App Secret (completa com zero se for menor) e IV fixo "space-station-de".
export function decifrar(cifrada: string, appSecret: string): string {
  const chave = Buffer.alloc(16);
  Buffer.from(appSecret, "utf8").copy(chave, 0, 0, 16);
  const d = createDecipheriv("aes-128-cbc", chave, Buffer.from("space-station-de", "utf8"));
  return Buffer.concat([d.update(Buffer.from(cifrada, "base64")), d.final()]).toString("utf8");
}

export class ErroShein extends Error {
  // info: o corpo da recusa (no publishOrEdit traz o motivo campo a campo); não é impresso aqui
  constructor(public codigo: string, mensagem: string, public http = 0, public info?: unknown) {
    super(mensagem);
  }
}

type Envelope<T> = { code?: string | number; msg?: string; info?: T };
type Query = Record<string, string | number | boolean>;

// Resposta padrão: { code, msg, info }; só code "0" é sucesso. Nunca registra a resposta inteira (pode ter chave).
async function enviar<T>(metodo: "GET" | "POST", caminho: string, cabecalhos: Record<string, string>, query?: Query, corpo?: unknown): Promise<T> {
  const url = new URL(API + caminho);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
  const r = await fetch(url, {
    method: metodo,
    headers: { "Content-Type": "application/json;charset=UTF-8", ...cabecalhos },
    body: metodo === "GET" ? undefined : JSON.stringify(corpo ?? {}),
    signal: AbortSignal.timeout(30_000),
  });
  const texto = await r.text();
  let json: Envelope<T> = {};
  try {
    json = JSON.parse(texto);
  } catch {}
  if (!r.ok) throw new ErroShein(String(json.code ?? r.status), `HTTP ${r.status} em ${caminho}: ${json.msg ?? texto.slice(0, 200)}`, r.status);
  if (String(json.code) !== "0") throw new ErroShein(String(json.code ?? "?"), `${caminho}: ${json.msg ?? "recusado"} (code ${json.code})`, r.status, json.info);
  return json.info as T;
}

// Troca o tempToken (volta do link de autorização; vale poucos minutos) pelas chaves da loja.
export async function trocarTempToken(tempToken: string): Promise<Chaves> {
  const app = await lerApp();
  const caminho = "/open-api/auth/get-by-token";
  const ts = String(Date.now());
  const info = await enviar<{ openKeyId?: string; secretKey?: string } | null>(
    "POST",
    caminho,
    { "x-lt-appid": app.appId, "x-lt-timestamp": ts, "x-lt-signature": assinar(app.appId, app.appSecret, caminho, ts) },
    undefined,
    { tempToken },
  );
  if (!info?.openKeyId || !info.secretKey) {
    throw new ErroShein("sem_chaves", `A Shein não devolveu openKeyId/secretKey (campos: ${Object.keys(info ?? {}).join(", ") || "nenhum"})`);
  }
  return { openKeyId: info.openKeyId, secretKey: decifrar(info.secretKey, app.appSecret) };
}

export async function lerChaves(conta: string): Promise<Chaves | null> {
  const arquivo = caminhoChaves(conta);
  if (!existsSync(arquivo)) return null;
  return JSON.parse(await Bun.file(arquivo).text());
}

// Recusa salvar se o openKeyId já é de outra conta: é o sinal de que o link foi aberto no perfil errado do navegador.
// Nesse caso a outra loja foi REAUTORIZADA e a secretKey antiga dela parou de valer: grava a nova no arquivo dela.
export async function salvarChaves(conta: string, chaves: Chaves): Promise<void> {
  for (const outra of CONTAS) {
    if (outra === conta) continue;
    const dela = await lerChaves(outra);
    if (dela?.openKeyId === chaves.openKeyId) {
      await Bun.write(caminhoChaves(outra), JSON.stringify({ ...dela, ...chaves, salvo_em: new Date().toISOString() }, null, 2));
      throw new Error(
        `Essas chaves são da ${outra}: o link foi aberto no perfil do navegador da ${outra}. A chave da ${outra} foi atualizada ` +
          `(a antiga deixou de valer). Nada foi salvo para a ${conta}: rode de novo e abra o link no perfil da ${conta}.`,
      );
    }
  }
  await Bun.write(caminhoChaves(conta), JSON.stringify({ ...chaves, salvo_em: new Date().toISOString() }, null, 2));
}

export async function conectar(conta: string): Promise<Chaves & { conta: string }> {
  const c = conferirConta(conta);
  const chaves = await lerChaves(c);
  if (!chaves) throw new Error(`A ${c} ainda não está ligada: rode "bun autorizar.ts ${c}" na pasta da SHEIN`);
  return { ...chaves, conta: c };
}

// Chamada de uma loja. A maior parte da API da Shein é POST com corpo JSON.
export async function chamar<T = any>(c: Chaves, metodo: "GET" | "POST", caminho: string, query?: Query, corpo?: unknown): Promise<T> {
  const ts = String(Date.now());
  return enviar<T>(
    metodo,
    caminho,
    // "language" é obrigatório nas APIs de gravação (modify-skc-shelf recusou sem ele em 24/11/2026: spmp0001)
    { "x-lt-openKeyId": c.openKeyId, "x-lt-timestamp": ts, "x-lt-signature": assinar(c.openKeyId, c.secretKey, caminho, ts), language: "en" },
    query,
    corpo,
  );
}

// Dados da loja. Conferido na loja A em 24/11/2026: { storeInfo: { supplierId, storeName, storeStatus },
// storeProductQuota: { totalLimit, availableLimit, usedQuota, supplierBusinessMode } }.
export const CAMINHO_LOJA = "/open-api/openapi-business-backend/query-store-info";
export const loja = (c: Chaves) => chamar<Record<string, any> | null>(c, "POST", CAMINHO_LOJA);

// "LOJA A (comerciante 000000)": identifica a loja sem mostrar chave nenhuma.
export function nomeLoja(d: Record<string, any> | null | undefined): string {
  const s = d?.storeInfo ?? d ?? {};
  const nome = s.storeName ?? s.shopName ?? s.supplierName ?? "(sem nome)";
  return s.supplierId ? `${nome} (comerciante ${s.supplierId})` : String(nome);
}
