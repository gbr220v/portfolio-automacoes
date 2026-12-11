// Base comum da TikTok Shop API: credencial, token salvo e chamada assinada.
//
// Credenciais: <CREDENCIAIS>/TkTk <CONTA>.txt (linha "Key Application" + linha "Secret").
// Token salvo em <CREDENCIAIS>/TkTk <CONTA> token.json, fora do projeto.
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { empurrarToken, puxarToken } from "../tokens.ts";

export const DESKTOP = process.env.PASTA_AVISOS ?? "."; // só para os avisos, que precisam ficar à vista
export const CREDENCIAIS = process.env.CREDENCIAIS ?? "./credenciais"; // chaves e tokens dos canais
export const AUTH = "https://auth.tiktok-shops.com";
const API = "https://open-api.tiktokglobalshop.com";

export type Credencial = { appKey: string; appSecret: string };

export type Loja = { id: string; name: string; region: string; cipher: string; code: string };

export type Token = {
  access_token: string;
  access_token_expire_in: number;
  refresh_token: string;
  refresh_token_expire_in: number;
  open_id: string;
  seller_name: string;
  seller_base_region: string;
  granted_scopes?: string[];
  lojas?: Loja[];
};

export async function lerCredencial(conta: string): Promise<Credencial> {
  const arquivo = join(CREDENCIAIS, `TkTk ${conta}.txt`);
  if (!existsSync(arquivo)) throw new Error(`Não achei ${arquivo}`);
  const linhas = (await Bun.file(arquivo).text()).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // o valor vem na linha de baixo do rótulo
  const depoisDe = (re: RegExp) => linhas[linhas.findIndex((l) => re.test(l)) + 1];
  const appKey = depoisDe(/key/i);
  const appSecret = depoisDe(/secret/i);
  if (!appKey || !appSecret) throw new Error(`${arquivo} sem "Key Application" ou "Secret"`);
  return { appKey, appSecret };
}

export const caminhoToken = (conta: string) => join(CREDENCIAIS, `TkTk ${conta} token.json`);

export async function lerToken(conta: string): Promise<Token> {
  const arquivo = caminhoToken(conta);
  puxarToken(arquivo); // a VPS renova de madrugada (../tokens.ts)
  if (!existsSync(arquivo)) throw new Error(`Sem token salvo para ${conta}. Autorize a loja primeiro.`);
  return JSON.parse(await Bun.file(arquivo).text());
}

export async function salvarToken(conta: string, token: Token) {
  await Bun.write(caminhoToken(conta), JSON.stringify(token, null, 2));
  empurrarToken(caminhoToken(conta));
}

/** Assinatura da API 202309: HMAC-SHA256(segredo + caminho + chaves ordenadas + corpo + segredo). */
function assinar(caminho: string, params: Record<string, string>, segredo: string, corpo = ""): string {
  const base = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "access_token")
    .sort()
    .map((k) => k + params[k])
    .join("");
  return createHmac("sha256", segredo).update(segredo + caminho + base + corpo + segredo).digest("hex");
}

/** Chamada assinada à Open API. Devolve o `data` da resposta ou lança o erro do TikTok. */
export async function chamar(
  cred: Credencial,
  token: Token,
  metodo: "GET" | "POST" | "PUT" | "DELETE",
  caminho: string,
  query: Record<string, string> = {},
  corpo?: object,
): Promise<any> {
  const texto = corpo ? JSON.stringify(corpo) : "";
  // os dois códigos abaixo = limite de chamadas (da loja, do app ou da rota): espera e tenta de novo (1 s, 2 s, 4 s, 8 s, 16 s)
  for (let tentativa = 0; ; tentativa++) {
    const params: Record<string, string> = {
      ...query,
      app_key: cred.appKey,
      timestamp: String(Math.floor(Date.now() / 1000)),
    };
    params.sign = assinar(caminho, params, cred.appSecret, texto);
    const resp = await fetch(`${API}${caminho}?${new URLSearchParams(params)}`, {
      method: metodo,
      headers: { "content-type": "application/json", "x-tts-access-token": token.access_token },
      body: texto || undefined,
    });
    // resposta que não é JSON (página de erro do gateway, 14/10/2026: "Failed to parse JSON" por ~2 min) = passageira
    const bruto = await resp.text();
    let json: any;
    try {
      json = JSON.parse(bruto);
    } catch {
      if (tentativa < 5) { await Bun.sleep(2000 * 2 ** tentativa); continue; }
      throw new Error(`${caminho}: resposta não é JSON (HTTP ${resp.status}): ${bruto.slice(0, 200)}`);
    }
    if ((json.code === 36_009_037 || json.code === 36_009_002) && tentativa < 5) {
      await Bun.sleep(1000 * 2 ** tentativa);
      continue;
    }
    if (json.code !== 0) throw new Error(`${caminho} recusado (${json.code}): ${json.message}`);
    return json.data;
  }
}

/**
 * Sobe uma imagem para o TikTok e devolve a `uri` que o cadastro de produto usa.
 * uso: MAIN_IMAGE, ATTRIBUTE_IMAGE (foto da cor), SIZE_CHART_IMAGE ou DESCRIPTION_IMAGE.
 * Em multipart o corpo não entra na assinatura.
 */
export async function enviarImagem(cred: Credencial, token: Token, url: string, uso: string): Promise<{ uri: string; width: number; height: number }> {
  const original = await fetch(url);
  if (!original.ok) throw new Error(`Não consegui baixar ${url} (HTTP ${original.status})`);
  const caminho = "/product/202309/images/upload";
  const params: Record<string, string> = { app_key: cred.appKey, timestamp: String(Math.floor(Date.now() / 1000)) };
  params.sign = assinar(caminho, params, cred.appSecret);
  const dados = await original.arrayBuffer();
  // mesma folga do chamar(): resposta que não é JSON ou limite de chamadas = espera e tenta de novo
  for (let tentativa = 0; ; tentativa++) {
    params.timestamp = String(Math.floor(Date.now() / 1000));
    delete params.sign;
    params.sign = assinar(caminho, params, cred.appSecret);
    const form = new FormData();
    form.append("data", new Blob([dados]), url.split("/").pop() ?? "imagem.jpg");
    form.append("use_case", uso);
    const resp = await fetch(`${API}${caminho}?${new URLSearchParams(params)}`, {
      method: "POST",
      headers: { "x-tts-access-token": token.access_token },
      body: form,
    });
    const bruto = await resp.text();
    let json: any;
    try {
      json = JSON.parse(bruto);
    } catch {
      if (tentativa < 5) { await Bun.sleep(2000 * 2 ** tentativa); continue; }
      throw new Error(`imagem ${url}: resposta não é JSON (HTTP ${resp.status}): ${bruto.slice(0, 200)}`);
    }
    if ((json.code === 36_009_037 || json.code === 36_009_002) && tentativa < 5) { await Bun.sleep(1000 * 2 ** tentativa); continue; }
    if (json.code !== 0) throw new Error(`imagem ${url} recusada (${json.code}): ${json.message}`);
    return json.data;
  }
}

/** Credencial + token válido + cipher da loja, prontos para chamar. */
export async function conectar(conta: string) {
  conta = conta.toUpperCase();
  const cred = await lerCredencial(conta);
  const token = await lerToken(conta);
  if (token.access_token_expire_in * 1000 < Date.now()) {
    throw new Error(`Token da ${conta} venceu. Rode: bun token.ts ${conta} --renovar`);
  }
  const loja = token.lojas?.[0];
  if (!loja) throw new Error(`Token da ${conta} sem loja. Rode: bun token.ts ${conta} --lojas`);
  return { cred, token, loja };
}
