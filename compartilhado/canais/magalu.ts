// Base comum da API do Magalu: credencial, token e chamada autenticada.
//
// App próprio, criado em 03/11/2026 pela CLI idm (idm.exe nesta pasta). Um app só para todas as lojas:
// no login o seller escolhe a loja (choose_tenants=true) e cada loja ganha o próprio token.
// App: <CREDENCIAIS>/API Magalu.txt (saída do "idm client create": linhas "Client ID:" e "Client Secret:").
// Token de cada conta em <CREDENCIAIS>/API Magalu <CONTA> token.json, fora do projeto.
//
// OAuth authorization_code no ID Magalu. Access token de 2 h; o refresh_token devolve outro a cada renovação,
// salvo na hora. A doc não diz quanto tempo o refresh_token vive.
// 05/11/2026: dois PCs usam o Magalu, então o token mora na VPS (../tokens.ts): puxa antes de ler/renovar,
// empurra depois de salvar. Sem isso, um PC renovando matava o refresh_token do outro.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { empurrarToken, puxarToken } from "../tokens.ts";

export const CREDENCIAIS = process.env.CREDENCIAIS ?? "./credenciais"; // chaves e tokens dos canais
export const API = "https://api.magalu.com";
const LOGIN = "https://id.magalu.com/login";
const OAUTH = "https://id.magalu.com/oauth/token";
export const PORTA = 8096;
export const REDIRECT = `http://localhost:${PORTA}/callback`; // cadastrado no app, caractere por caractere
const MARGEM = 10 * 60 * 1000; // renova quando faltar menos que isso

// as mesmas permissões cadastradas no app (idm client create --scopes)
export const ESCOPOS = [
  "apiin:all",
  "open:portfolio-categories-seller:read",
  "open:portfolio-skus-seller:read", "open:portfolio-skus-seller:write",
  "open:portfolio-prices-seller:read", "open:portfolio-prices-seller:write",
  "open:portfolio-stocks-seller:read", "open:portfolio-stocks-seller:write",
  "open:portfolio-scores-seller:read",
  "open:order-order-seller:read",
  "open:order-delivery-seller:read", "open:order-delivery-seller:write",
  "open:order-invoice-seller:read",
  "open:order-logistics-seller:read", "open:order-logistics-seller:write",
  "open:order-financial-report-seller:read",
  "open:promotion-promotions-seller:read", "open:promotion-promotions-seller:write",
  "open:promotion-skus-seller:read", "open:promotion-skus-seller:write",
  "open:promotion-subscriptions-seller:read", "open:promotion-subscriptions-seller:write",
  "open:promotion-subscriptions-seller:delete",
  "open:sac-transaction-seller:read",
  "open:tickets-seller:read", "open:tickets-seller:write",
  "open:ticket-messages-seller:read", "open:ticket-messages-seller:write",
  "open:ticket-returns-seller:read", "open:ticket-returns-seller:write",
  "open:ticket-events-seller:read", "open:ticket-events-seller:write",
  "services:questions-seller:read", "services:questions-seller:write",
  "services:conversations-seller:read", "services:conversations-seller:write",
  "services:tickets-seller:read", "services:tickets-seller:write",
  "services:ticket-messages-seller:read", "services:ticket-messages-seller:write",
];

export type Credencial = { clientId: string; secret: string };

export type Token = {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  vence_em: number; // epoch em ms, calculado na hora em que o token chegou
};

const ARQUIVO_APP = join(CREDENCIAIS, "API Magalu.txt");
export const caminhoToken = (conta: string) => join(CREDENCIAIS, `API Magalu ${conta} token.json`);

export async function lerCredencial(): Promise<Credencial> {
  if (!existsSync(ARQUIVO_APP)) throw new Error(`Não achei ${ARQUIVO_APP}`);
  const texto = await Bun.file(ARQUIVO_APP).text();
  const clientId = texto.match(/Client ID:\s*(\S+)/)?.[1];
  const secret = texto.match(/Client Secret:\s*(\S+)/)?.[1];
  if (!clientId || !secret) throw new Error(`${ARQUIVO_APP} sem "Client ID:" ou "Client Secret:"`);
  return { clientId, secret };
}

// uma consulta à VPS por conta e por processo; antes de renovar, consulta de novo (forcar)
const consultadas = new Set<string>();
async function lerToken(conta: string, forcar = false): Promise<Token | null> {
  const arquivo = caminhoToken(conta);
  if (forcar || !consultadas.has(conta)) {
    consultadas.add(conta);
    puxarToken(arquivo);
  }
  return existsSync(arquivo) ? JSON.parse(await Bun.file(arquivo).text()) : null;
}

async function salvarToken(conta: string, token: Token) {
  await Bun.write(caminhoToken(conta), JSON.stringify(token, null, 2));
  empurrarToken(caminhoToken(conta));
}

/** Corpo do JWT (sem conferir assinatura), só para saber de qual loja é o token. Token opaco devolve null. */
export function lerJwt(accessToken: string): any {
  const partes = accessToken.split(".");
  if (partes.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(partes[1], "base64url").toString());
  } catch {
    return null;
  }
}

/** POST /oauth/token. A doc manda JSON na troca do código e formulário na renovação. */
async function pedirToken(corpo: Record<string, string>, comoFormulario: boolean): Promise<Token> {
  const resp = await fetch(OAUTH, {
    method: "POST",
    headers: {
      "content-type": comoFormulario ? "application/x-www-form-urlencoded" : "application/json",
      accept: "application/json",
    },
    body: comoFormulario ? new URLSearchParams(corpo) : JSON.stringify(corpo),
  });
  const texto = await resp.text();
  let json: any = {};
  try {
    json = texto ? JSON.parse(texto) : {};
  } catch { /* página HTML no lugar do JSON: cai no erro abaixo com o status */ }
  // 04/12/2026: o id.magalu.com passou a responder "Access Denied" (403, página HTML) para a VPS e o painel mostrava
  // só "JSON Parse error: Unrecognized token '<'"
  if (resp.status === 403 && /access denied/i.test(texto)) {
    throw new Error("O login da Magalu (id.magalu.com) bloqueou o endereço deste computador (403 Access Denied); a renovação do acesso fica parada");
  }
  if (!resp.ok || !json.access_token) {
    throw new Error(`ID Magalu recusou o token (${resp.status}): ${json.error_description ?? json.error ?? texto.slice(0, 200)}`);
  }
  return { ...json, vence_em: Date.now() + json.expires_in * 1000 };
}

/** Link de login do ID Magalu; o state leva a conta para conferir na volta. */
export async function linkAutorizacao(conta: string): Promise<string> {
  const cred = await lerCredencial();
  return `${LOGIN}?${new URLSearchParams({
    client_id: cred.clientId,
    redirect_uri: REDIRECT,
    scope: ESCOPOS.join(" "),
    response_type: "code",
    choose_tenants: "true", // sempre true para seller
    state: conta,
  })}`;
}

/** Troca o código (vale 10 min, uso único) pelo token e confere que não é a loja de outro token já salvo. */
export async function trocarCodigo(conta: string, codigo: string): Promise<Token> {
  const cred = await lerCredencial();
  const token = await pedirToken(
    { client_id: cred.clientId, client_secret: cred.secret, redirect_uri: REDIRECT, code: codigo, grant_type: "authorization_code" },
    false,
  );
  // o JWT não traz o nome da loja, só o tenant; loja repetida = escolheu a loja errada no login
  const tenant = lerJwt(token.access_token)?.tenant;
  for (const f of readdirSync(CREDENCIAIS)) {
    const outra = f.match(/^API Magalu (\w+) token\.json$/)?.[1];
    if (!outra || outra === conta) continue;
    const salvo = await lerToken(outra);
    if (tenant && salvo && lerJwt(salvo.access_token)?.tenant === tenant) {
      throw new Error(`Essa é a loja da ${outra}, não a da ${conta}. Nada foi salvo; rode de novo e escolha a loja ${conta}.`);
    }
  }
  await salvarToken(conta, token);
  return token;
}

// Renovação que falhou fica em pausa por 15 min nesta conta, NESTA MÁQUINA (arquivo ".pausa" ao lado do token, que não
// vai e nem vem da VPS). 04/12/2026: com o login da Magalu barrando a VPS, o painel (a cada ~34 s) e o vigia do
// Telegram (a cada minuto, um processo novo por vez) pediam token novo em toda rodada nas duas contas — mais de mil
// pedidos por conta numa madrugada, o que mantém o endereço bloqueado. Token novo que outro PC empurre para o arquivo é
// usado na hora: conectar relê o arquivo antes de chamar renovar.
const PAUSA_RENOVAR = 15 * 60 * 1000;
const arquivoPausa = (conta: string) => `${caminhoToken(conta)}.pausa`;

function pausaAtiva(conta: string): { ate: number; erro: string } | null {
  try {
    const p = JSON.parse(readFileSync(arquivoPausa(conta), "utf8"));
    return Date.now() < p.ate ? p : null;
  } catch {
    return null;
  }
}

export async function renovar(conta: string): Promise<Token> {
  const antigo = await lerToken(conta, true);
  if (!antigo?.refresh_token) throw new Error(`A conta ${conta} ainda não autorizou o app. Rode: bun autorizar.ts ${conta}`);
  const pausa = pausaAtiva(conta);
  if (pausa) {
    const hora = new Date(pausa.ate).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
    throw new Error(`${pausa.erro} (próxima tentativa às ${hora})`);
  }
  const cred = await lerCredencial();
  let token: Token;
  try {
    token = await pedirToken(
      { grant_type: "refresh_token", client_id: cred.clientId, client_secret: cred.secret, refresh_token: antigo.refresh_token },
      true,
    );
  } catch (e: any) {
    try {
      writeFileSync(arquivoPausa(conta), JSON.stringify({ ate: Date.now() + PAUSA_RENOVAR, erro: String(e?.message ?? e).slice(0, 300) }));
    } catch { /* sem gravar a pausa, só perde a proteção */ }
    throw e;
  }
  rmSync(arquivoPausa(conta), { force: true });
  await salvarToken(conta, token);
  return token;
}

export type Conexao = { conta: string; token: Token };

/** Token válido da conta, renovado se estiver perto de vencer. */
export async function conectar(conta: string): Promise<Conexao> {
  conta = conta.toUpperCase();
  let token = await lerToken(conta);
  if (!token || token.vence_em - Date.now() < MARGEM) {
    // o outro PC pode já ter renovado: usar o dele em vez de queimar o refresh_token
    token = await lerToken(conta, true);
    if (!token || token.vence_em - Date.now() < MARGEM) {
      try {
        token = await renovar(conta);
      } catch (e) {
        // renovação falhou, mas o token de agora ainda vale alguns minutos: usa até vencer
        if (!token || token.vence_em - Date.now() < 60 * 1000) throw e;
      }
    }
  }
  return { conta, token };
}

/** Chamada autenticada em api.magalu.com. Devolve o JSON da resposta ou lança o erro do Magalu. */
export async function chamar(
  con: Conexao,
  metodo: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  caminho: string,
  query: Record<string, string | number> = {},
  corpo?: object,
): Promise<any> {
  const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
  const enviar = () =>
    // Perguntas e Conversas ficam em outro servidor (services.magalu.com, 01/12/2026, painel de conversas): o endereço
    // completo passa direto; o resto continua relativo a api.magalu.com
    fetch(`${caminho.startsWith("https://services.magalu.com/") ? "" : API}${caminho}${qs ? `?${qs}` : ""}`, {
      method: metodo,
      headers: { authorization: `Bearer ${con.token.access_token}`, "content-type": "application/json", accept: "application/json" },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  let resp = await enviar();
  for (let t = 1; resp.status === 429 && t <= 6; t++) {
    await Bun.sleep(2000 * t);
    resp = await enviar();
  }
  if (resp.status === 401) {
    // token derrubado antes da hora: renova uma vez e tenta de novo
    con.token = await renovar(con.conta);
    resp = await enviar();
  }
  const texto = await resp.text();
  let json: any = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {
    json = texto;
  }
  // o motivo de verdade vem em errors/detail (o message costuma ser só "Unprocessable entity")
  const detalhe = json?.errors ?? json?.detail ?? json?.details ?? json?.fields;
  if (!resp.ok) throw new Error(`${metodo} ${caminho} recusado (${resp.status}): ${json?.message ?? json?.error ?? texto}${detalhe ? ` ${JSON.stringify(detalhe).slice(0, 400)}` : ""}`);
  return json;
}
