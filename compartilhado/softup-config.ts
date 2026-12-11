// softup-config.ts — as chaves da SoftUp (o ERP) para os robôs que usam o softup-mcp (sentinela da meta, devoluções).
// No PC vêm do .env do softup-mcp, como sempre. Na VPS esse .env não existe: vêm do Soft-Keys.txt que já está lá
// (o mesmo arquivo que o resumo do dono lê desde novembro). Nenhuma chave muda de lugar nem é escrita em log.
// Criado em 04/12/2026, quando os robôs do notebook foram para a VPS.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { carregarConfig, type Config } from "./softup-mcp-config.ts";

const ENV = process.env.SOFTUP_MCP_ENV ?? "../softup-mcp/.env";
const CHAVES = join(process.env.CREDENCIAIS ?? "./credenciais", "Soft-Keys.txt");
const BASE = "https://api64.erpgestao.com.br/sistema/rest";
// mesmas contas do softup-mcp-config.ts e mesmas linhas que o resumo do dono procura no Soft-Keys.txt
// (uma chave por CNPJ: as 3 lojas dos marketplaces e os 2 sites; os números de conta aqui são fictícios)
const LOGINS = [
  { id: "A", nome: "Loja A", conta: "00001", re: /^\s*CHAVE_A\s*[=:]\s*(\S+)/m },
  { id: "B", nome: "Loja B", conta: "00002", re: /^\s*CHAVE_B\s*[=:]\s*(\S+)/m },
  { id: "C", nome: "Loja C", conta: "00003", re: /^\s*CHAVE_C\s*[=:]\s*(\S+)/m },
  { id: "SITE_A", nome: "Site Loja A", conta: "00004", re: /^\s*Login 4 ID 00004\s*[=:]\s*(\S+)/m },
  { id: "SITE_D", nome: "Site Loja D", conta: "00005", re: /^\s*Login 5 ID 00005\s*[=:]\s*(\S+)/m },
];

export function configSoftup(): Config {
  if (existsSync(ENV)) return carregarConfig({ caminhoEnv: ENV });
  const texto = readFileSync(CHAVES, "utf-8");
  const empresas = LOGINS.flatMap((l) => { const chave = texto.match(l.re)?.[1]; return chave ? [{ id: l.id, nome: l.nome, conta: l.conta, chave }] : []; });
  if (!empresas.length) throw new Error("Nenhuma chave da SoftUp: não há .env do softup-mcp nem linhas CHAVE_A/B/C no Soft-Keys.txt.");
  return { baseUrl: BASE, empresas };
}

/** As mesmas chaves como variáveis de ambiente (SOFTUP_CHAVE_A...), para passar a um script do softup-mcp chamado
 *  por outro robô: o carregarConfig dele aceita a chave vinda do ambiente quando não há .env (é o caso da VPS). */
export function envSoftup(): Record<string, string> {
  return Object.fromEntries(configSoftup().empresas.map((e) => [`SOFTUP_CHAVE_${e.id}`, e.chave]));
}
