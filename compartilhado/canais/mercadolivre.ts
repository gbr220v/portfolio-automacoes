// Base comum da API do Mercado Livre: credencial, token e chamada autenticada.
//
// App: <CREDENCIAIS>/API ML <CONTA>.txt (linhas "ID <app id>" e "Secret <secret>"). Hoje só existe o da loja A
// (dona do app); conta sem .txt próprio (B, C) usa o app da A.
// Token de cada conta em <CREDENCIAIS>/API ML <CONTA> token.json, fora do projeto.
//
// Dois jeitos de ter token:
// - dona do app (A): client_credentials, só com ID + Secret, sem navegador. Dura 6 horas e é pedido de novo.
// - outra conta (B): autoriza o app pelo link (authorization_code + PKCE) e recebe um refresh_token
//   de 6 meses que só serve uma vez; toda renovação devolve outro, salvo na hora.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { empurrarToken, puxarToken } from "../tokens.ts";

export const CREDENCIAIS = process.env.CREDENCIAIS ?? "./credenciais"; // chaves e tokens dos canais
export const API = "https://api.mercadolibre.com";
const AUTORIZACAO = "https://auth.mercadolivre.com.br/authorization";
const REDIRECT = "https://loja-a.exemplo.com.br"; // igual ao callback_url do app, caractere por caractere
const APP_PADRAO = "A";
const MARGEM = 10 * 60 * 1000; // renova quando faltar menos que isso

export type Credencial = { dono: string; appId: string; secret: string };

export type Token = {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  user_id: number;
  refresh_token?: string; // só no token autorizado pelo link
  vence_em: number; // epoch em ms, calculado na hora em que o token chegou
  app: string; // conta dona do app que gerou o token
};

const arquivoApp = (conta: string) => join(CREDENCIAIS, `API ML ${conta}.txt`);
export const caminhoToken = (conta: string) => join(CREDENCIAIS, `API ML ${conta} token.json`);
const caminhoPkce = (conta: string) => join(import.meta.dir, `.pkce-${conta}`);

/** Credencial do app da conta; sem .txt próprio, a do app da loja A. */
export async function lerCredencial(conta: string): Promise<Credencial> {
  const dono = existsSync(arquivoApp(conta)) ? conta : APP_PADRAO;
  const arquivo = arquivoApp(dono);
  if (!existsSync(arquivo)) throw new Error(`Não achei ${arquivo}`);
  const linhas = (await Bun.file(arquivo).text()).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // o valor vem na mesma linha do rótulo ou na linha de baixo
  const valor = (rotulo: string) => {
    const i = linhas.findIndex((l) => new RegExp(`^${rotulo}\\b`, "i").test(l));
    if (i < 0) return "";
    return linhas[i].slice(rotulo.length).replace(/^[\s:=]+/, "") || linhas[i + 1] || "";
  };
  const appId = valor("ID");
  const secret = valor("Secret");
  if (!appId || !secret) throw new Error(`${arquivo} sem "ID" ou "Secret"`);
  return { dono, appId, secret };
}

async function lerToken(conta: string): Promise<Token | null> {
  const arquivo = caminhoToken(conta);
  puxarToken(arquivo); // a VPS renova de madrugada (../tokens.ts)
  return existsSync(arquivo) ? JSON.parse(await Bun.file(arquivo).text()) : null;
}

async function salvarToken(conta: string, token: Token) {
  await Bun.write(caminhoToken(conta), JSON.stringify(token, null, 2));
  empurrarToken(caminhoToken(conta));
}

/** POST /oauth/token (qualquer grant). */
async function pedirToken(cred: Credencial, params: Record<string, string>): Promise<Token> {
  const resp = await fetch(`${API}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ ...params, client_id: cred.appId, client_secret: cred.secret }),
  });
  const json: any = await resp.json();
  if (!resp.ok) throw new Error(`Mercado Livre recusou o token (${json.error ?? resp.status}): ${json.message}`);
  return { ...json, vence_em: Date.now() + json.expires_in * 1000, app: cred.dono };
}

/** Link de autorização com PKCE. O verifier fica guardado até a troca do código. */
export async function linkAutorizacao(conta: string): Promise<string> {
  const cred = await lerCredencial(conta);
  const verifier = randomBytes(48).toString("base64url");
  await Bun.write(caminhoPkce(conta), verifier);
  return `${AUTORIZACAO}?${new URLSearchParams({
    response_type: "code",
    client_id: cred.appId,
    redirect_uri: REDIRECT,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: conta,
  })}`;
}

/** Troca o código TG- pelo token e confere que não é a conta de outro token já salvo. */
export async function trocarCodigo(conta: string, codigo: string): Promise<Token> {
  const pkce = caminhoPkce(conta);
  if (!existsSync(pkce)) throw new Error(`Gere o link antes: bun token.ts ${conta} --link`);
  const cred = await lerCredencial(conta);
  const token = await pedirToken(cred, {
    grant_type: "authorization_code",
    code: codigo,
    redirect_uri: REDIRECT,
    code_verifier: await Bun.file(pkce).text(),
  });
  rmSync(pkce);
  for (const f of readdirSync(CREDENCIAIS)) {
    const outra = f.match(/^API ML (\w+) token\.json$/)?.[1];
    if (!outra || outra === conta) continue;
    if ((await lerToken(outra))?.user_id === token.user_id) {
      throw new Error(`O navegador estava logado na ${outra}, não na ${conta}. Nada foi salvo; gere o link de novo e abra logado na ${conta}.`);
    }
  }
  await salvarToken(conta, token);
  if (!token.refresh_token) {
    console.warn(`\nATENÇÃO: veio sem refresh_token (o app não tem o escopo offline_access). Este token morre em 6h e não renova.`);
  }
  return token;
}

/** Token novo: pelo refresh_token se a conta autorizou pelo link, por client_credentials se é dona do app. */
export async function renovar(conta: string): Promise<Token> {
  const antigo = await lerToken(conta);
  let token: Token;
  if (antigo?.refresh_token) {
    token = await pedirToken(await lerCredencial(antigo.app), { grant_type: "refresh_token", refresh_token: antigo.refresh_token });
  } else if (existsSync(arquivoApp(conta))) {
    token = await pedirToken(await lerCredencial(conta), { grant_type: "client_credentials" });
  } else if (antigo) {
    throw new Error(`O token da ${conta} não tem refresh_token (falta offline_access no app). Autorize de novo: bun token.ts ${conta} --link`);
  } else {
    throw new Error(`A conta ${conta} ainda não autorizou o app. Rode: bun token.ts ${conta} --link`);
  }
  await salvarToken(conta, token);
  return token;
}

export type Conexao = { conta: string; token: Token };

/** Token válido da conta, renovado se estiver perto de vencer. */
export async function conectar(conta: string): Promise<Conexao> {
  conta = conta.toUpperCase();
  let token = await lerToken(conta);
  if (!token || token.vence_em - Date.now() < MARGEM) token = await renovar(conta);
  return { conta, token };
}

/** Chamada autenticada. Devolve o JSON da resposta ou lança o erro do Mercado Livre. */
export async function chamar(
  con: Conexao,
  metodo: "GET" | "POST" | "PUT" | "DELETE",
  caminho: string,
  query: Record<string, string | number> = {},
  corpo?: object,
): Promise<any> {
  const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
  const enviar = () =>
    fetch(`${API}${caminho}${qs ? `?${qs}` : ""}`, {
      method: metodo,
      headers: { authorization: `Bearer ${con.token.access_token}`, "content-type": "application/json", accept: "application/json" },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  let resp = await enviar();
  // 429 = passou do ritmo permitido; 409 "internal capacity constraints" = ML sobrecarregado: espera e tenta de novo
  for (let t = 1; (resp.status === 429 || resp.status === 409) && t <= 6; t++) {
    await Bun.sleep(2000 * t);
    resp = await enviar();
  }
  if (resp.status === 401) {
    // token derrubado antes da hora (troca de senha, revogação etc.): renova uma vez e tenta de novo
    con.token = await renovar(con.conta);
    resp = await enviar();
  }
  const texto = await resp.text();
  const json = texto ? JSON.parse(texto) : null;
  // o ML põe o motivo detalhado em `cause` (ex.: atributo obrigatório faltando na validação de anúncio)
  const causa = Array.isArray(json?.cause) && json.cause.length ? ` | ${json.cause.map((c: any) => `[${c.type ?? "?"}:${c.code ?? ""}] ${c.message ?? ""}`).join(" | ")}` : "";
  if (!resp.ok) throw new Error(`${metodo} ${caminho} recusado (${resp.status}): ${json?.message ?? texto}${causa}`);
  return json;
}
