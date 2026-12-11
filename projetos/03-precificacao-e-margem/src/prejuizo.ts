// Vendas com prejuízo de um dia, com a causa de cada uma (parte 3 da precificação: alertas).
//
//   bun prejuizo.ts                    ontem (fuso de Brasília): mostra na tela, não manda nada
//   bun prejuizo.ts --dia=2026-12-01   outro dia
//
// Prejuízo = margem negativa da venda paga: o que o canal deposita − custo do par − imposto − ADS do anúncio no mês
// (a mesma conta do painel da precificação, margem.ts). Só conta quem perde mais de R$ 1,00 na linha.
// A causa, nesta ordem:
//   gratis    o par saiu por R$ 0 (amostra para criador ou brinde): o prejuízo é o custo do par + o frete
//   ads       a venda dá lucro; quem leva a margem é o ADS do anúncio (gasto do mês ÷ pares vendidos do anúncio)
//   abaixo    vendido mais de 3% abaixo do preço da tabela única (tabela-precos) naquele dia
//   naoCobre  vendido no preço da tabela (ou sem preço na tabela) e mesmo assim não cobre custo + taxas deste canal;
//             "empata perto de" = (custo + taxas fixas e frete do par) ÷ (1 − comissão % − imposto %), sem ADS, no ,90 acima
// Quem usa: o resumo diário do dono (ponto 6), todo dia, depois da rotina da precificação (6h15).
// Fora: SHEIN, Netshoes e TikTok B (ainda sem venda por pedido na base) e os pares sem custo cadastrado.
import { db } from "./base.ts";
import { linhasComMargem, type LinhaMargem } from "./margem.ts";
import { alvoDoSku, alvoDoSkuML } from "./tabela-precos/motor.ts";
import { converterSku, partes } from "./tabela-precos/mapa.ts";

export type Causa = "gratis" | "ads" | "abaixo" | "naoCobre";
export interface Perda {
  canal: string; conta: string; produto: string; causa: Causa; pares: number; perda: number;
  vendidoA: number; tabela: number | null; adsPorPar: number; empata: number | null;
}
export interface Prejuizo { dia: string; conferidas: number; paresSemCusto: number; pares: number; perda: number; grupos: Perda[]; avisos: string[] }

const r2 = (n: number) => Math.round(n * 100) / 100;
const MINIMO = 1; // perda menor que isso na linha é arredondamento, não entra
const NOME_CANAL: Record<string, string> = { ML: "ML", SHOPEE: "Shopee", TIKTOK: "TikTok", DAFITI: "Dafiti", AMAZON: "Amazon", MAGALU: "Magalu", SHEIN: "SHEIN", NETSHOES: "Netshoes" };

/** Preço que a loja recebeu por par, antes das taxas (o cupom da loja já descontado). */
export const precoPorPar = (l: LinhaMargem) => r2((l.bruto - l.descontoLoja) / (l.quantidade || 1));

/** A causa do prejuízo da linha. `tabela` = preço da tabela única para o SKU no dia (null = sem preço na tabela). */
export function causaDe(l: LinhaMargem, tabela: number | null): Causa {
  if (l.bruto < 1) return "gratis";
  if ((l.margem ?? 0) + l.ads >= 0) return "ads";
  if (tabela !== null && precoPorPar(l) < tabela * 0.97) return "abaixo";
  return "naoCobre";
}

/** Preço por par em que a venda empata neste canal (sem ADS), no ,90 acima. null = não dá para estimar. */
export function precoQueEmpata(l: LinhaMargem): number | null {
  if (l.bruto < 1 || l.custo === null) return null;
  const q = l.quantidade || 1;
  const variavel = (l.comissao + l.descontoLoja + l.imposto) / l.bruto; // o que cresce junto com o preço
  const fixo = (l.custo + l.tarifa + l.frete + l.outras) / q; // o que não muda com o preço
  if (variavel >= 0.9) return null;
  const p = fixo / (1 - variavel);
  return r2(Math.ceil(p - 0.9 - 1e-9) + 0.9);
}

function naTabela(l: LinhaMargem): { preco: number | null; nome: string } {
  const sku = converterSku(String(l.sku ?? "").toUpperCase().trim());
  const quando = Date.parse(`${l.dia}T12:00:00-03:00`);
  let a: any;
  try { a = l.canal === "ML" ? alvoDoSkuML(sku, quando) : alvoDoSku(sku, l.titulo, quando); } catch { a = { erro: "sem regra" }; }
  const pt = partes(l.sku);
  const daPlanilha = "erro" in a ? undefined : String(a.origem).match(/^(?:MASCULINO|FEMININO): ([^|]+?) \|/)?.[1];
  return { preco: "erro" in a ? null : a.preco, nome: daPlanilha ?? (`${pt.ref} ${pt.cor}`.trim() || String(l.sku)) };
}

/** Junta as linhas com prejuízo por canal, conta, produto e causa. `tabelaDe` é trocável para o teste. */
export function agrupar(linhas: LinhaMargem[], tabelaDe: (l: LinhaMargem) => { preco: number | null; nome: string } = naTabela): Perda[] {
  const grupos = new Map<string, Perda & { bruto: number; ads: number; empatas: number[] }>();
  for (const l of linhas) {
    if (l.status !== "pago" || l.margem === null || l.margem > -MINIMO) continue;
    const t = tabelaDe(l);
    const causa = causaDe(l, t.preco);
    const k = [l.canal, l.conta, t.nome, causa].join("|");
    const g = grupos.get(k) ?? { canal: NOME_CANAL[l.canal] ?? l.canal, conta: l.conta, produto: t.nome, causa, pares: 0, perda: 0, vendidoA: 0, tabela: t.preco, adsPorPar: 0, empata: null, bruto: 0, ads: 0, empatas: [] };
    g.pares += l.quantidade; g.perda += l.margem; g.bruto += l.bruto - l.descontoLoja; g.ads += l.ads;
    const e = causa === "naoCobre" || causa === "abaixo" ? precoQueEmpata(l) : null;
    if (e !== null) g.empatas.push(e);
    grupos.set(k, g);
  }
  return [...grupos.values()].map(({ bruto, ads, empatas, ...g }) => ({
    ...g, perda: r2(g.perda), vendidoA: r2(bruto / (g.pares || 1)), adsPorPar: r2(ads / (g.pares || 1)),
    empata: empatas.length ? Math.max(...empatas) : null,
  })).sort((a, b) => a.perda - b.perda);
}

/** As vendas com prejuízo do dia (AAAA-MM-DD). Lê a base da precificação; não grava nada. */
export function prejuizoDoDia(dia: string): Prejuizo {
  const linhas = linhasComMargem({ de: dia, ate: dia }).filter((l) => l.status === "pago");
  const comCusto = linhas.filter((l) => l.margem !== null);
  const grupos = agrupar(comCusto);
  const avisos: string[] = [];
  const ultima = (db.query("SELECT MAX(atualizado) u FROM itens").get() as any)?.u as string | undefined;
  if (!ultima || Date.now() - Date.parse(ultima) > 30 * 3600e3) avisos.push(`a coleta da precificação está parada desde ${ultima ? ultima.slice(0, 10).split("-").reverse().join("/") : "sempre"}`);
  if (!linhas.length) avisos.push("a base da precificação não tem venda paga nesse dia");
  return {
    dia, conferidas: comCusto.length, paresSemCusto: linhas.filter((l) => l.margem === null).reduce((a, l) => a + l.quantidade, 0),
    pares: grupos.reduce((a, g) => a + g.pares, 0), perda: r2(grupos.reduce((a, g) => a + g.perda, 0)), grupos, avisos,
  };
}

const html = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const reais = (n: number) => `R$ ${Math.abs(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nPares = (q: number) => `${q.toLocaleString("pt-BR")} ${q === 1 ? "par" : "pares"}`;

/** O porquê de um grupo, em uma frase para o dono. */
export function explicar(g: Perda): string {
  if (g.causa === "gratis") return "saiu de graça (amostra para criador ou brinde)";
  if (g.causa === "ads") return `a venda dá lucro, mas o ADS do anúncio leva ${reais(g.adsPorPar)} por par`;
  const empata = g.empata !== null && g.empata > g.vendidoA ? `; empata perto de ${reais(g.empata)}` : "";
  if (g.causa === "abaixo") return `vendido a ${reais(g.vendidoA)}, tabela ${reais(g.tabela!)}${empata}`;
  return `vendido a ${reais(g.vendidoA)}${g.tabela === null ? " (sem preço na tabela)" : ""} e não cobre custo + taxas deste canal${empata}`;
}

/** As linhas do ponto do resumo do dono (HTML do Telegram). `titulo` vem sem os dois-pontos. */
export function linhasDoResumo(p: Prejuizo, titulo: string, limite = 6): string[] {
  const linhas = [`${titulo}: ${p.grupos.length ? `⚠️ <b>${nPares(p.pares)} · −${reais(p.perda)}</b>` : "✅ nenhuma"} (de ${p.conferidas.toLocaleString("pt-BR")} ${p.conferidas === 1 ? "venda conferida" : "vendas conferidas"})`];
  for (const g of p.grupos.slice(0, limite)) linhas.push(`• ${html(g.canal)} ${html(g.conta)} · ${html(g.produto)} (${g.pares}): ${html(explicar(g))} · −${reais(g.perda)}`);
  const resto = p.grupos.slice(limite);
  if (resto.length) linhas.push(`• e mais ${resto.length} (${nPares(resto.reduce((a, g) => a + g.pares, 0))}, −${reais(resto.reduce((a, g) => a + g.perda, 0))})`);
  for (const a of p.avisos) linhas.push(`⚠️ ${html(a)}`);
  linhas.push(`<i>Prejuízo = o que o canal deposita − custo do par − imposto − ADS do anúncio no mês.${p.paresSemCusto ? ` Sem custo cadastrado: ${nPares(p.paresSemCusto)}.` : ""} Fora: SHEIN, Netshoes e TikTok B.</i>`);
  return linhas;
}

if (import.meta.main) {
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const [a, m, d] = hoje.split("-").map(Number);
  const dia = Bun.argv.find((x) => x.startsWith("--dia="))?.slice(6) ?? new Date(Date.UTC(a, m - 1, d - 1)).toISOString().slice(0, 10);
  console.log(linhasDoResumo(prejuizoDoDia(dia), `📉 <b>Vendas com prejuízo em ${dia.split("-").reverse().join("/")}</b>`, 30).join("\n"));
}
