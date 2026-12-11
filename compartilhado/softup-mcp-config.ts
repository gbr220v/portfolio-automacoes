// softup-mcp-config.ts — trecho mínimo do src/config.ts do softup-mcp (o servidor MCP do ERP SoftUp, um projeto à
// parte), trazido para cá porque o softup-config.ts depende dele: o tipo Config e o carregarConfig.
// Carrega as credenciais das 5 empresas (1 chave por CNPJ) do .env / ambiente.
// Regra de ouro: chave NUNCA em código, log ou commit. Só lida do .env (fora do git) ou do ambiente.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

export interface Empresa {
  id: string; // rótulo curto: A, B, C, SITE_A, SITE_D
  nome: string; // nome legível
  conta: string; // ID da conta SoftUp
  chave: string; // API key (do .env)
}

export interface Config {
  baseUrl: string;
  empresas: Empresa[];
}

const BASE_PADRAO = "https://api64.erpgestao.com.br/sistema/rest";

// números de conta fictícios
const LOGINS = [
  { id: "A", env: "SOFTUP_CHAVE_A", nome: "Loja A", conta: "00001" },
  { id: "B", env: "SOFTUP_CHAVE_B", nome: "Loja B", conta: "00002" },
  { id: "C", env: "SOFTUP_CHAVE_C", nome: "Loja C", conta: "00003" },
  { id: "SITE_A", env: "SOFTUP_CHAVE_SITE_A", nome: "Site Loja A", conta: "00004" },
  { id: "SITE_D", env: "SOFTUP_CHAVE_SITE_D", nome: "Site Loja D", conta: "00005" },
] as const;

/** Carrega um .env simples em process.env (não sobrescreve o que já existe). Silencioso se não houver arquivo. */
export function carregarDotEnv(caminho = ".env"): void {
  let texto: string;
  try {
    texto = readFileSync(caminho, "utf8");
  } catch {
    return; // .env é opcional; as chaves podem vir direto do ambiente
  }
  for (const linha of texto.split(/\r?\n/)) {
    const s = linha.trim();
    if (!s || s.startsWith("#")) continue;
    const eq = s.indexOf("="); // 1º '=' apenas; a chave base64 termina em '==' e fica no valor
    if (eq < 0) continue;
    const nome = s.slice(0, eq).trim();
    let valor = s.slice(eq + 1);
    const hash = valor.search(/\s#/); // comentário inline " # ..."; base64 não tem espaço, então é seguro
    if (hash >= 0) valor = valor.slice(0, hash);
    valor = valor.trim().replace(/^["']|["']$/g, "");
    if (!(nome in process.env)) process.env[nome] = valor;
  }
}

/** Lê as chaves das empresas configuradas. Empresas sem chave são omitidas (não quebram). Nunca loga chave. */
export function carregarConfig(opts: { caminhoEnv?: string } = {}): Config {
  carregarDotEnv(opts.caminhoEnv ?? ".env");
  // .exe standalone: também procura o .env na mesma pasta do executável.
  try {
    carregarDotEnv(join(dirname(process.execPath), ".env"));
  } catch {
    /* ignore */
  }
  const baseUrl = (process.env.SOFTUP_BASE_URL?.trim() || BASE_PADRAO).replace(/\/+$/, "");
  const empresas: Empresa[] = [];
  for (const l of LOGINS) {
    const chave = process.env[l.env]?.trim();
    if (chave) empresas.push({ id: l.id, nome: l.nome, conta: l.conta, chave });
  }
  if (empresas.length === 0) {
    throw new Error(
      `Nenhuma chave configurada. Preencha ${LOGINS.map((l) => l.env).join(", ")} no .env (veja .env.example).`,
    );
  }
  return { baseUrl, empresas };
}
