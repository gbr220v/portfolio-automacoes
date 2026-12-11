// relatorio.ts — o Excel da varredura e o texto do e-mail.
import ExcelJS from "exceljs";
import type { Linha } from "../../../compartilhado/regra-preco.ts";
import type { Variacao } from "./anuncios.ts";
import type { Achado } from "./checagens.ts";
import type { Rodada } from "./corrigir.ts";

export type Resultado = {
  inicio: Date; fim: Date; planilha: string; corrigiu: boolean; motivoSemCorrecao: string;
  rodadas: Rodada[]; antes: Linha[]; depois: Linha[]; variacoes: Variacao[]; achados: Achado[]; erros: string[]; excelMapa: string;
};

const br = (n: number | null | undefined) => (n == null || isNaN(n) ? "" : n.toFixed(2).replace(".", ","));
const chaveL = (l: Linha) => `${l.canal}|${l.conta}|${l.anuncio}|${l.sku}`;
const PROBLEMA_PRECO = (l: Linha) => ["SEM PROMOÇÃO", "ACIMA DA REGRA", "ABAIXO DA REGRA"].includes(l.situacao);

/** Variações que estavam fora da regra antes da correção e ficaram certas depois. */
export function corrigidas(r: Resultado) {
  const depois = new Map(r.depois.map((l) => [chaveL(l), l]));
  return r.antes.filter((a) => PROBLEMA_PRECO(a)).map((a) => ({ a, d: depois.get(chaveL(a)) })).filter(({ d }) => d && !PROBLEMA_PRECO(d) && d.situacao !== "SEM REGRA");
}

/** Dias até a promoção do ML acabar (todas vencem no fim do mês com a campanha). */
export function diasParaVirarML(r: Resultado) {
  const ds = r.depois.filter((l) => l.canal === "Mercado Livre" && l.venceEmDias != null).map((l) => l.venceEmDias!);
  return ds.length ? Math.min(...ds) : null;
}

export function resumoPorConta(r: Resultado) {
  const contas = [...new Set([...r.variacoes, ...r.depois].map((x) => `${x.canal}|${x.conta}`))].sort();
  const corr = corrigidas(r);
  return contas.map((cc) => {
    const [canal, conta] = cc.split("|");
    const vs = r.variacoes.filter((v) => v.canal === canal && v.conta === conta);
    const ac = (ch: string, tipo?: RegExp) => r.achados.filter((a) => a.canal === canal && a.conta === conta && a.checagem === ch && (!tipo || tipo.test(a.tipo)));
    const soma = (xs: Achado[]) => xs.reduce((t, a) => t + a.variacoes, 0);
    const preco = r.depois.filter((l) => l.canal === canal && l.conta === conta);
    return {
      canal, conta,
      anuncios: new Set(vs.map((v) => v.anuncio)).size, aVenda: new Set(vs.filter((v) => v.ativo).map((v) => v.anuncio)).size,
      corrigidas: corr.filter(({ a }) => a.canal === canal && a.conta === conta).length,
      precoPendente: preco.filter(PROBLEMA_PRECO).length,
      bloqueados: soma(ac("STATUS", /bloqueado|curadoria/)), paradosComEstoque: soma(ac("STATUS", /parado com estoque/)),
      vendeSemTer: soma(ac("ESTOQUE", /vende sem ter/)), temENaoVende: soma(ac("ESTOQUE", /tem e não vende/)),
      foraDeLinha: soma(ac("FORA DE LINHA")), sku: soma(ac("SKU")), faltaAnunciar: ac("FALTA ANUNCIAR").length,
    };
  });
}

export async function gerarExcel(r: Resultado, caminho: string) {
  const wb = new ExcelJS.Workbook();
  const aba = (nome: string, colunas: [string, number][], cor = "FF1F4E78") => {
    const ws = wb.addWorksheet(nome, { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = colunas.map(([header, width]) => ({ header, width }));
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: cor } };
    return ws;
  };

  // RESUMO
  const res = aba("RESUMO", [["Canal", 16], ["Conta", 9], ["Anúncios", 10], ["À venda", 10], ["Preço corrigido (variações)", 14], ["Preço pendente", 12], ["Bloqueado/em análise", 13], ["Parado com estoque", 12], ["Vende sem ter", 11], ["Tem e não vende", 11], ["Fora de linha à venda", 12], ["SKU quebrado", 10], ["Falta anunciar (ref/cor)", 13]]);
  for (const c of resumoPorConta(r)) res.addRow([c.canal, c.conta, c.anuncios, c.aVenda, c.corrigidas, c.precoPendente, c.bloqueados, c.paradosComEstoque, c.vendeSemTer, c.temENaoVende, c.foraDeLinha, c.sku, c.faltaAnunciar]);
  res.getRow(1).height = 45; res.getRow(1).alignment = { wrapText: true, vertical: "middle" };
  res.addRow([]);
  const nota = (t: string) => { const row = res.addRow([t]); res.mergeCells(row.number, 1, row.number, 13); row.alignment = { wrapText: true }; };
  nota(`Rodada de ${r.inicio.toLocaleString("pt-BR")} a ${r.fim.toLocaleTimeString("pt-BR")}. Planilha de estoque: ${r.planilha}.`);
  nota(r.corrigiu ? "Correção automática de preço: FEITA (só a regra; Dafiti só baixa; DE do ML não sobe sozinho)." : `Correção automática de preço: NÃO FEITA — ${r.motivoSemCorrecao}`);
  for (const rod of r.rodadas.filter((x) => x.acao !== "nada a corrigir")) nota(`${rod.canal} ${rod.conta}: ${rod.acao} — ${rod.detalhe}`);
  const dias = diasParaVirarML(r);
  if (dias != null && dias <= 10) nota(`ATENÇÃO: as promoções do Mercado Livre acabam em ${dias} dia(s) (fim da campanha do mês). Criar a campanha do mês que vem e rodar mercadolivre\\promocoes.ts na virada.`);
  for (const e of r.erros) nota(`Erro de leitura: ${e}`);
  if (r.excelMapa) nota(`Mapa de promoções completo: ${r.excelMapa}`);

  // CORRIGIDO
  const co = aba("PREÇO CORRIGIDO", [["Canal", 14], ["Conta", 8], ["Anúncio", 22], ["SKU", 24], ["Antes", 18], ["Cliente via", 11], ["Cliente vê", 11], ["Regra", 10], ["Origem da regra", 40]], "FF2E7D32");
  for (const { a, d } of corrigidas(r)) co.addRow([a.canal, a.conta, a.anuncio, a.sku, a.situacao, br(a.atual), br(d!.atual), br(d!.alvo), d!.regra]);

  // PREÇO PENDENTE (agrupado por anúncio e situação)
  const pp = aba("PREÇO PENDENTE", [["Canal", 14], ["Conta", 8], ["Anúncio", 22], ["Ref", 8], ["Cor", 14], ["Situação", 18], ["Variações", 9], ["Cheio", 10], ["Cliente vê", 11], ["Regra", 10], ["Promoção", 30], ["Obs", 50]], "FFC62828");
  const g = Map.groupBy(r.depois.filter(PROBLEMA_PRECO), (l) => `${l.canal}|${l.conta}|${l.anuncio}|${l.ref}|${l.cor}|${l.situacao}`);
  for (const ls of g.values()) { const l = ls[0]; pp.addRow([l.canal, l.conta, l.anuncio, l.ref, l.cor, l.situacao, ls.length, br(l.cheio), br(l.atual), br(l.alvo), l.promocao, l.obs]); }

  // checagens
  const COLS: [string, number][] = [["Tipo", 34], ["Canal", 14], ["Conta", 8], ["Anúncio", 22], ["Título", 45], ["Ref/cor", 22], ["Variações", 9], ["Tamanhos", 22], ["Estoque no canal", 10], ["Estoque na planilha", 10], ["O que fazer / detalhe", 55]];
  for (const [nome, cor] of [["STATUS", "FFEF6C00"], ["ESTOQUE", "FF6A1B9A"], ["FORA DE LINHA", "FF4E342E"], ["SKU", "FF37474F"], ["FALTA ANUNCIAR", "FF00695C"]] as const) {
    const ws = aba(nome, COLS, cor);
    for (const a of r.achados.filter((x) => x.checagem === nome).sort((x, y) => `${x.tipo}${x.canal}${x.conta}${x.refCor}`.localeCompare(`${y.tipo}${y.canal}${y.conta}${y.refCor}`, "pt", { numeric: true })))
      ws.addRow([a.tipo, a.canal, a.conta, a.anuncio, a.titulo, a.refCor, a.variacoes, a.tamanhos, a.estoqueCanal, a.estoquePlanilha, a.detalhe]);
  }
  for (const ws of wb.worksheets) if (ws.rowCount > 1 && ws.name !== "RESUMO") ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } };
  await wb.xlsx.writeFile(caminho);
}

export function textoEmail(r: Resultado, caminho: string) {
  const linhas = resumoPorConta(r);
  const tot = (k: keyof (typeof linhas)[number]) => linhas.reduce((t, c) => t + Number(c[k] || 0), 0);
  const dias = diasParaVirarML(r);
  const p: string[] = [
    `Varredura semanal dos anúncios — ${r.inicio.toLocaleDateString("pt-BR")}`,
    "",
    r.corrigiu ? `Preço e promoção: ${tot("corrigidas")} variações corrigidas pela regra; ${tot("precoPendente")} ficaram pendentes.`
      : `Preço e promoção: NÃO corrigi nada — ${r.motivoSemCorrecao}. Pendentes: ${tot("precoPendente")} variações.`,
    ...r.rodadas.filter((x) => x.acao === "bloqueado" || x.acao === "erro").map((x) => `  • ${x.canal} ${x.conta}: ${x.acao} — ${x.detalhe}`),
    `Bloqueados ou em análise pelo canal: ${tot("bloqueados")} variações.`,
    `Parados com estoque na planilha: ${tot("paradosComEstoque")} variações.`,
    `Estoque: ${tot("vendeSemTer")} vendendo sem ter; ${tot("temENaoVende")} com estoque e zerados no canal.`,
    `Fora de linha à venda: ${tot("foraDeLinha")} variações. SKU quebrado: ${tot("sku")}. Falta anunciar: ${tot("faltaAnunciar")} ref/cor (somando as contas).`,
  ];
  if (dias != null && dias <= 10) p.push("", `ATENÇÃO: as promoções do Mercado Livre acabam em ${dias} dia(s). Criar a campanha do mês que vem.`);
  if (r.erros.length) p.push("", "Erros de leitura:", ...r.erros.map((e) => `  • ${e}`));
  p.push("", `Detalhe por conta e anúncio no Excel anexo (cópia em ${caminho}).`);
  return p.join("\n");
}
