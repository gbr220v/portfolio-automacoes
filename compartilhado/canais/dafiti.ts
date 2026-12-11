// dafiti.ts — cliente da Seller Center API (Dafiti / Kanui / Tricae).
//
// Existem DUAS contas e portanto duas credenciais: Dafiti A e Dafiti C. Toda função aqui
// recebe a conta como primeiro argumento, para nunca ler uma e gravar na outra.
//
// AUTENTICAÇÃO — OAuth2 client_credentials, sem navegador e sem refresh token:
//   POST /oauth/client-credentials
//   Authorization: Basic base64(application_id:application_secret)
//   grant_type=client_credentials                      -> access_token válido por 3600 s
//
// O token é curto e barato de tirar, então não vale guardar em disco: fica em memória e renova
// quando falta pouco. Diferente do Bling, onde o refresh_token de 30 dias TEM que persistir.
//
// TETO: 30 requisições por segundo (E429). Aqui a fila usa 20/s, que deixa margem e ainda é
// 8 vezes mais rápido que o teto do Bling (3/s).
//
// Nada de credencial em código: fica em <CREDENCIAIS>/dafiti.json, como as do Bling.

import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";

// No original, PASTA e garantirPasta vinham do cores.ts do programa de cadastro (uma pasta fora do código);
// aqui seguem o padrão CREDENCIAIS dos outros clientes.
const PASTA = process.env.CREDENCIAIS ?? "./credenciais";
function garantirPasta(): void {
  if (!existsSync(PASTA)) mkdirSync(PASTA, { recursive: true });
}

export const API_BASE = "https://api.sellercenter.com.br";

/** A doc fala em `sellercenter.[sua-instância]`; no Brasil os dois hosts respondem ao POST,
 *  então tentamos em ordem e o que devolver token fica valendo para a sessão. */
const HOSTS_OAUTH = ["https://api.sellercenter.com.br", "https://sellercenter.com.br"];

const CONFIG = join(PASTA, "dafiti.json");
const FOLGA_MS = 60 * 1000;
const INTERVALO_MS = 50; // 20 req/s — o teto é 30
const TENTATIVAS = 3;

export type Conta = "A" | "C";
export type Credencial = { applicationId: string; applicationSecret: string };
export type ConfigDafiti = Partial<Record<Conta, Credencial>>;

export class ErroDafiti extends Error {
  readonly status?: number;
  readonly detalhe?: unknown;
  constructor(msg: string, status?: number, detalhe?: unknown) {
    super(msg);
    this.status = status;
    this.detalhe = detalhe;
  }
}

// ------------------------------------------------------------------ credenciais
export function lerConfig(): ConfigDafiti {
  try {
    if (!existsSync(CONFIG)) return {};
    return JSON.parse(readFileSync(CONFIG, "utf-8"));
  } catch {
    return {};
  }
}

export function credencialDe(conta: Conta): Credencial | null {
  const c = lerConfig()[conta];
  return c?.applicationId && c?.applicationSecret ? c : null;
}

export function salvarCredencial(conta: Conta, cred: Credencial): void {
  const applicationId = (cred.applicationId ?? "").trim();
  const applicationSecret = (cred.applicationSecret ?? "").trim();
  if (!applicationId || !applicationSecret) throw new ErroDafiti("Informe o Application ID e o Application Secret.");
  garantirPasta();
  const atual = lerConfig();
  writeFileSync(CONFIG, JSON.stringify({ ...atual, [conta]: { applicationId, applicationSecret } }, null, 2), "utf-8");
  try {
    chmodSync(CONFIG, 0o600);
  } catch {
    /* no Windows o chmod é limitado; o que protege é o arquivo ficar fora da pasta do código */
  }
}

export function contasConfiguradas(): Conta[] {
  const c = lerConfig();
  return (["A", "C"] as Conta[]).filter((k) => c[k]?.applicationId && c[k]?.applicationSecret);
}

// ------------------------------------------------------------------ token
type Token = { valor: string; expira_em: number; host: string };
const tokens = new Map<Conta, Token>();

async function tokenValido(conta: Conta): Promise<Token> {
  const guardado = tokens.get(conta);
  if (guardado && guardado.expira_em - FOLGA_MS > Date.now()) return guardado;

  const cred = credencialDe(conta);
  if (!cred) throw new ErroDafiti(`Sem credencial da Dafiti ${conta}. Rode: node scripts/dafiti_conectar.ts ${conta}`);

  // O application_id tem EXATAMENTE 20 caracteres — sondado em 22/09/2026: com 20 o erro vira
  // `invalid_client` (formato aceito, credencial inexistente); com 24, 32 ou 36 volta
  // `invalid_app_id`. Avisar aqui poupa procurar o erro no lugar errado.
  if (cred.applicationId.length !== 20) {
    throw new ErroDafiti(
      `O Application ID da Dafiti ${conta} tem ${cred.applicationId.length} caracteres; a Dafiti só aceita 20. ` +
        `Confira se não copiou junto algum espaço ou se não trocou com o Secret.`,
    );
  }

  const basic = Buffer.from(`${cred.applicationId}:${cred.applicationSecret}`).toString("base64");
  const erros: string[] = [];

  for (const host of HOSTS_OAUTH) {
    let resp: Response;
    try {
      resp = await fetch(`${host}/oauth/client-credentials`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: "grant_type=client_credentials",
      });
    } catch (e) {
      erros.push(`${host}: ${(e as Error).message}`);
      continue;
    }
    const texto = await resp.text();
    if (!resp.ok) {
      erros.push(`${host}: HTTP ${resp.status} ${texto.slice(0, 200)}`);
      continue;
    }
    let dados: any;
    try {
      dados = JSON.parse(texto);
    } catch {
      erros.push(`${host}: resposta não é JSON — ${texto.slice(0, 120)}`);
      continue;
    }
    const valor = dados.access_token ?? dados.accessToken ?? dados.token;
    if (!valor) {
      erros.push(`${host}: sem access_token — campos: ${Object.keys(dados).join(", ")}`);
      continue;
    }
    const segundos = Number(dados.expires_in ?? dados.expiresIn ?? 3600);
    const t: Token = { valor, expira_em: Date.now() + segundos * 1000, host };
    tokens.set(conta, t);
    return t;
  }
  throw new ErroDafiti(`Não consegui o token da Dafiti ${conta}:\n  ${erros.join("\n  ")}`);
}

/** Onde o token foi obtido — só para o relatório de conexão dizer qual host respondeu. */
export function hostDoToken(conta: Conta): string | undefined {
  return tokens.get(conta)?.host;
}

// ------------------------------------------------------------------ chamada
let fila: Promise<unknown> = Promise.resolve();
let ultima = 0;
const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type Opcoes = {
  metodo?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  corpo?: unknown;
  query?: Record<string, string | number | string[] | undefined>;
  /** devolve o envelope cru em vez de tentar achar a lista dentro dele */
  cru?: boolean;
};

export async function chamar<T = any>(conta: Conta, caminho: string, op: Opcoes = {}): Promise<T> {
  const tarefa = fila.then(() => executar<T>(conta, caminho, op));
  fila = tarefa.catch(() => undefined);
  return await tarefa;
}

async function executar<T>(conta: Conta, caminho: string, op: Opcoes): Promise<T> {
  const url = new URL(`${API_BASE}/${caminho.replace(/^\/+/, "")}`);
  for (const [k, v] of Object.entries(op.query ?? {})) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) for (const item of v) url.searchParams.append(k.endsWith("[]") ? k : `${k}[]`, String(item));
    else url.searchParams.set(k, String(v));
  }

  let ultimoErro: ErroDafiti | null = null;
  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa++) {
    const desde = Date.now() - ultima;
    if (desde < INTERVALO_MS) await esperar(INTERVALO_MS - desde);
    ultima = Date.now();

    const token = await tokenValido(conta);
    let resp: Response;
    try {
      resp = await fetch(url, {
        method: op.metodo ?? "GET",
        headers: {
          Authorization: `Bearer ${token.valor}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: op.corpo === undefined ? undefined : JSON.stringify(op.corpo),
      });
    } catch (e) {
      ultimoErro = new ErroDafiti(`Falha de rede em ${caminho}: ${(e as Error).message}`);
      await esperar(500 * tentativa);
      continue;
    }

    const texto = await resp.text();
    // 401 no meio do caminho é token vencido: descarta e tenta de novo
    if (resp.status === 401 && tentativa < TENTATIVAS) {
      tokens.delete(conta);
      continue;
    }
    if (resp.status === 429) {
      await esperar(1000 * tentativa);
      ultimoErro = new ErroDafiti("Teto de 30 req/s da Dafiti", 429);
      continue;
    }
    if (!resp.ok) throw new ErroDafiti(`Dafiti ${conta} HTTP ${resp.status} em ${caminho}: ${texto.slice(0, 300)}`, resp.status);

    if (!texto.trim()) return undefined as T;
    let dados: any;
    try {
      dados = JSON.parse(texto);
    } catch {
      throw new ErroDafiti(`Dafiti ${conta}: resposta não é JSON em ${caminho} — ${texto.slice(0, 150)}`);
    }
    return op.cru ? dados : (desembrulhar(dados) as T);
  }
  throw ultimoErro ?? new ErroDafiti(`Dafiti ${conta}: falhou em ${caminho}`);
}

/** POST com corpo XML (importação de estoque: /v2/import/product-stock-update-xml). Devolve o JSON da resposta. */
export async function chamarXml<T = any>(conta: Conta, caminho: string, xml: string): Promise<T> {
  const token = await tokenValido(conta);
  const resp = await fetch(`${API_BASE}/${caminho.replace(/^\/+/, "")}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token.valor}`, "Content-Type": "text/xml", Accept: "application/json" },
    body: xml,
  });
  const texto = await resp.text();
  if (!resp.ok) throw new ErroDafiti(`Dafiti ${conta} HTTP ${resp.status} em ${caminho}: ${texto.slice(0, 300)}`, resp.status);
  // a importação responde texto/XML, não JSON (05/10/2026)
  try {
    return (texto.trim() ? JSON.parse(texto) : undefined) as T;
  } catch {
    return texto as T;
  }
}

/** A API embrulha a lista em algum campo, e o nome varia por endpoint. Acha sem chutar. */
export function desembrulhar(dados: any): any {
  if (Array.isArray(dados)) return dados;
  for (const campo of ["items", "data", "results", "products", "collection", "member", "hydra:member"]) {
    if (Array.isArray(dados?.[campo])) return dados[campo];
  }
  return dados;
}

/** Paginação: a doc fala em limit/offset/totalCount, mas não custa aceitar page também. */
export async function paginar<T = any>(
  conta: Conta,
  caminho: string,
  query: Opcoes["query"] = {},
  limite = 100,
): Promise<T[]> {
  const tudo: T[] = [];
  for (let offset = 0; offset < 100_000; offset += limite) {
    const bruto = await chamar<any>(conta, caminho, { query: { ...query, limit: limite, offset }, cru: true });
    const lote = desembrulhar(bruto);
    if (!Array.isArray(lote)) {
      throw new ErroDafiti(`${caminho} não devolveu lista — campos: ${Object.keys(bruto ?? {}).join(", ")}`);
    }
    tudo.push(...lote);
    // o total vem em `pagination.totalCount` — conferido em 22/09/2026 no /v2/products
    const total = Number(bruto?.pagination?.totalCount ?? bruto?.totalCount ?? 0);
    // só no terminal: redirecionado para arquivo, o \r vira uma linha gigante e ilegível
    if (process.stdout.isTTY) process.stdout.write(`\r  ${caminho}: ${tudo.length}${total ? `/${total}` : ""}   `);
    if (lote.length < limite) break;
    if (total && tudo.length >= total) break;
  }
  if (tudo.length && process.stdout.isTTY) process.stdout.write("\n");
  return tudo;
}
