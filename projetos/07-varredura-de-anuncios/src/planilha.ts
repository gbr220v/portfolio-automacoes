// planilha.ts — a planilha de estoque lida pelo Web App do Apps Script (ação `estoque`).
// Daqui saem duas coisas:
//   1. a tabela de preços da regra: grava dados/estoque.xlsx e roda o precos.py, como era feito à mão
//      com um conector do Google Drive (que perde a autorização a cada 7 dias e não serve para tarefa agendada);
//   2. o estoque por tamanho de cada linha (REF|COR) e o status da linha pela cor do fundo da coluna A.
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// exceljs só é carregado dentro do atualizarPlanilha (27/11/2026): outro robô da VPS usa só o estoquePorLinha
// e não tem o exceljs instalado.
import { lerEstoque, type PlanilhaEstoque } from "../../../compartilhado/planilha.ts";

const DADOS_ML = process.env.DADOS_PRECOS ?? "./dados";
const PYTHON = process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3"); // na VPS (Linux) o comando é python3

// legenda da planilha (fica nas abas MASCULINO e FEMININO); a linha branca é fora de linha
const STATUS: Record<string, string> = {
  "#ffff00": "LANÇAMENTO", "#00ff00": "PROMOÇÃO", "#00ffff": "LIQUIDA", "#d9d9d9": "COMUM", "#cccccc": "COMUM", "#ffffff": "FORA (linha branca)",
};
const norm = (s: string) => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export type LinhaEstoque = { chave: string; nome: string; status: string; tamanhos: Record<string, number>; total: number };

/** Estoque por linha da planilha, com a mesma chave do precos.json (REF|COR) e a mesma regra do precos.py
 *  (a 1ª linha com a chave vale). */
export function estoquePorLinha(p: PlanilhaEstoque): Map<string, LinhaEstoque> {
  const mapa = new Map<string, LinhaEstoque>();
  for (const [aba, { valores, fundosA }] of Object.entries(p.abas)) {
    const cab = valores[1] ?? [];
    const colTam = cab.map((v, i) => [v, i] as const).filter(([v]) => typeof v === "number" && v >= 30 && v <= 50);
    for (let r = 2; r < valores.length; r++) {
      const modelo = valores[r][0];
      if (typeof modelo !== "string") continue;
      const m = modelo.trim().match(/^\s*([A-Z]?\d+)\s*-?\s*(.*)/);
      // cor não tem número: "1001 E 1002" e "1003 Branca - 199.00" são linhas de resumo/anotação, não modelo
      if (!m || /\d{2,}/.test(m[2])) continue;
      const chave = `${m[1]}|${norm(m[2])}`;
      if (mapa.has(chave)) continue;
      const tamanhos: Record<string, number> = {};
      for (const [t, i] of colTam) tamanhos[String(t)] = Number(valores[r][i]) || 0;
      mapa.set(chave, {
        chave, nome: `${aba}: ${modelo.trim()}`, status: STATUS[String(fundosA[r] ?? "").toLowerCase()] ?? `cor ${fundosA[r]}`,
        tamanhos, total: Object.values(tamanhos).reduce((a, b) => a + b, 0),
      });
    }
  }
  return mapa;
}

/** Baixa a planilha e atualiza a tabela de preços. Devolve a planilha (ou o motivo de não ter conseguido). */
export async function atualizarPlanilha(log: (s: string) => void): Promise<{ ok: true; planilha: PlanilhaEstoque } | { ok: false; motivo: string }> {
  let p: PlanilhaEstoque;
  try {
    p = await lerEstoque();
  } catch (e: any) {
    return { ok: false, motivo: `Web App (ação estoque): ${String(e.message ?? e).slice(0, 200)}` };
  }
  if (!p.abas?.MASCULINO || !p.abas?.FEMININO) return { ok: false, motivo: "a planilha veio sem as abas MASCULINO e FEMININO" };
  mkdirSync(DADOS_ML, { recursive: true });
  writeFileSync(join(DADOS_ML, "estoque-planilha.json"), JSON.stringify(p));

  // o precos.py lê um .xlsx: monta um com os valores e a cor da coluna A
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  for (const [aba, { valores, fundosA }] of Object.entries(p.abas)) {
    const ws = wb.addWorksheet(aba);
    valores.forEach((linha, r) => {
      const row = ws.getRow(r + 1);
      linha.forEach((v, c) => { if (v !== "" && v != null) row.getCell(c + 1).value = v; });
      const cor = String(fundosA[r] ?? "").replace("#", "").toUpperCase();
      if (/^[0-9A-F]{6}$/.test(cor)) row.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${cor}` } };
    });
  }
  await wb.xlsx.writeFile(join(DADOS_ML, "estoque.xlsx"));
  const r = Bun.spawnSync([PYTHON, join(DADOS_ML, "..", "precos.py")], { env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  const saida = (r.stdout.toString() + r.stderr.toString()).trim();
  if (r.exitCode !== 0) return { ok: false, motivo: `precos.py falhou: ${saida.slice(-300)}` };
  log(`Planilha "${p.planilha}" (alterada em ${new Date(p.atualizada).toLocaleString("pt-BR")}) -> ${saida.split(/\r?\n/).pop()}`);
  return { ok: true, planilha: p };
}

export const idadeTabelaDePrecos = () => (Date.now() - statSync(join(DADOS_ML, "precos.json")).mtimeMs) / 3_600_000;
