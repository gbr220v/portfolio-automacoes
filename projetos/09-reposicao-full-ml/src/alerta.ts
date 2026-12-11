// Alerta de reposição do FULL do Mercado Livre (contas A e B). Só leitura no ML. Criado em 10/11/2026.
//   bun alerta.ts            mostra o estoque do FULL, a cobertura e o que repor
//   bun alerta.ts --email    idem, e manda e-mail quando há tamanho para repor (é o que a tarefa diária roda)
//
// Por que: no FULL do ML o tamanho sem estoque lá fica INATIVO e para de vender; calçado precisa da grade completa
// (pedido de 10/11/2026: "quando for abaixando já quero que vá me avisando para ir repondo").
//
// Regras (variáveis de ambiente para mudar):
// - estoque = disponível no FULL de cada inventory_id (GET /inventories/{id}/stock/fulfillment);
// - ritmo = venda do SKU no anúncio nos últimos 14 dias ÷ 14 (sem venda em 14 dias: 30 dias ÷ 30);
// - ZERADO: 0 no FULL → tamanho inativo, repor já;
// - REPOR: cobertura até AVISO_DIAS (padrão 10: o tempo de separar, enviar e o ML receber) ou 1 par ou menos;
// - quanto: o que falta para voltar a ALVO_DIAS (padrão 20) de venda × 1,4 (ritmo da Black, como na sugestão), mínimo 1.
import { mkdirSync } from "node:fs";
import ExcelJS from "exceljs";
import { chamar, type Conexao } from "../../../compartilhado/canais/mercadolivre.ts";
import { enviarEmail } from "../../../compartilhado/planilha.ts";
import { conectarComRetry, hojeSP } from "./externo.ts";
import { ehVenda } from "./robo.ts";

const AVISO_DIAS = Number(process.env.AVISO_DIAS ?? 10);
const ALVO_DIAS = Number(process.env.ALVO_DIAS ?? 20);
const FATOR = Number(process.env.FATOR ?? 1.4);
const CONTAS = ["B", "A"];
const PASTA = process.env.PASTA_SAIDA ?? "./saida"; // onde a planilha de reposição é gravada
const email = process.argv.includes("--email");

const diaSP = (iso: string | number | Date) => new Date(new Date(iso).getTime() - 3 * 3600e3).toISOString().slice(0, 10);
const menos = (dia: string, n: number) => diaSP(Date.parse(`${dia}T12:00:00-03:00`) - n * 86400e3);
const ontem = menos(hojeSP(), 1);
const d14 = menos(ontem, 13), d30 = menos(ontem, 29);
const skuAttr = (attrs: any[]) => attrs?.find((a: any) => a.id === "SELLER_SKU")?.value_name ?? null;

type Linha = { conta: string; mlb: string; titulo: string; variacao: string; sku: string; inventario: string;
  estoque: number; v14: number; v30: number; ritmo: number; cobertura: number | null; status: "ZERADO" | "REPOR" | "ok"; repor: number };

async function anunciosFull(con: Conexao): Promise<string[]> {
  const ids = new Set<string>();
  for (const status of ["active", "paused"]) {
    for (let offset = 0; ; offset += 50) {
      const r = await chamar(con, "GET", `/users/${con.token.user_id}/items/search`, { logistic_type: "fulfillment", status, limit: 50, offset });
      for (const id of r.results ?? []) ids.add(id);
      if (!r.results?.length || offset + 50 >= (r.paging?.total ?? 0)) break;
    }
  }
  return [...ids];
}

async function vendas(con: Conexao): Promise<Map<string, { v14: number; v30: number }>> {
  const m = new Map<string, { v14: number; v30: number }>(); // mlb|sku → pares
  for (let offset = 0; ; offset += 50) {
    const r = await chamar(con, "GET", "/orders/search", {
      seller: con.token.user_id, "order.date_created.from": `${d30}T00:00:00.000-03:00`,
      "order.date_created.to": `${ontem}T23:59:59.999-03:00`, sort: "date_asc", limit: 50, offset,
    });
    for (const o of r.results ?? []) {
      if (!ehVenda(o)) continue;
      const dia = diaSP(o.date_created);
      for (const it of o.order_items ?? []) {
        const k = `${it.item.id}|${String(it.item.seller_sku ?? "").toUpperCase()}`;
        const x = m.get(k) ?? m.set(k, { v14: 0, v30: 0 }).get(k)!;
        x.v30 += it.quantity;
        if (dia >= d14) x.v14 += it.quantity;
      }
    }
    if (!r.results?.length || offset + 50 >= (r.paging?.total ?? 0)) break;
  }
  return m;
}

const linhas: Linha[] = [];
const avisos: string[] = [];
for (const conta of CONTAS) {
  try {
    const con = await conectarComRetry(conta);
    const ids = await anunciosFull(con);
    console.log(`${conta}: ${ids.length} anúncio(s) no FULL`);
    if (!ids.length) continue;
    const v = await vendas(con);
    for (const id of ids) {
      const it = await chamar(con, "GET", `/items/${id}`, { include_attributes: "all" });
      const partes = it.variations?.length
        ? it.variations.map((x: any) => ({ inv: x.inventory_id, sku: skuAttr(x.attributes) ?? x.seller_custom_field ?? "", nome: x.attribute_combinations.map((a: any) => a.value_name).join(" / ") }))
        : [{ inv: it.inventory_id, sku: skuAttr(it.attributes) ?? it.seller_custom_field ?? "", nome: "" }];
      for (const p of partes) {
        if (!p.inv) { avisos.push(`${conta} ${id} ${p.sku || p.nome}: sem inventory_id (não está no FULL)`); continue; }
        let estoque = 0;
        try {
          const s = await chamar(con, "GET", `/inventories/${p.inv}/stock/fulfillment`);
          estoque = Number(s?.available_quantity ?? 0);
        } catch (e) { avisos.push(`${conta} ${id} ${p.sku}: estoque do FULL não leu (${(e as Error).message.slice(0, 80)})`); continue; }
        const vv = v.get(`${id}|${String(p.sku).toUpperCase()}`) ?? { v14: 0, v30: 0 };
        const ritmo = vv.v14 ? vv.v14 / 14 : vv.v30 / 30;
        const cobertura = ritmo ? estoque / ritmo : null;
        const alvo = Math.ceil(ritmo * ALVO_DIAS * FATOR - 1e-9);
        const status: Linha["status"] = estoque <= 0 ? "ZERADO" : (cobertura != null && cobertura <= AVISO_DIAS) || estoque <= 1 ? "REPOR" : "ok";
        const repor = status === "ok" ? 0 : Math.max(1, alvo - estoque);
        linhas.push({ conta, mlb: id, titulo: it.title, variacao: p.nome, sku: p.sku, inventario: p.inv, estoque, v14: vv.v14, v30: vv.v30, ritmo, cobertura, status, repor });
      }
    }
  } catch (e) {
    avisos.push(`${conta}: ${(e as Error).message} — conta não conferida hoje`);
  }
}

const alerta = linhas.filter((l) => l.status !== "ok").sort((a, b) => (a.status === "ZERADO" ? -1 : 1) - (b.status === "ZERADO" ? -1 : 1) || (a.cobertura ?? 0) - (b.cobertura ?? 0));
const fmt = (l: Linha) => `${l.conta} ${l.sku || l.variacao} (${l.mlb}): ${l.estoque} no FULL, ${l.v14} vendidos em 14 dias` +
  (l.cobertura != null ? `, dá ${l.cobertura.toFixed(1).replace(".", ",")} dias` : "") + ` → repor ${l.repor}`;
console.log(`\n${linhas.length} tamanho(s) no FULL; ${alerta.filter((l) => l.status === "ZERADO").length} zerado(s), ${alerta.filter((l) => l.status === "REPOR").length} para repor.`);
for (const l of alerta) console.log(`  ${l.status.padEnd(6)} ${fmt(l)}`);
if (avisos.length) console.log("\nAVISOS:\n  • " + avisos.join("\n  • "));

let arquivo = "";
if (alerta.length) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Repor no FULL", { views: [{ state: "frozen", ySplit: 3 }] });
  ws.getCell("A1").value = `REPOSIÇÃO DO FULL DO ML — ${ontem.split("-").reverse().join("/")}`;
  ws.getCell("A1").font = { bold: true, size: 13, color: { argb: "FF1F3864" } };
  ws.getCell("A2").value = `ZERADO = tamanho inativo no FULL · REPOR = até ${AVISO_DIAS} dias de venda ou 1 par · quanto = volta a ${ALVO_DIAS} dias × ${String(FATOR).replace(".", ",")}`;
  ws.getCell("A2").font = { italic: true, size: 9 };
  const cab = ["Situação", "Conta", "SKU", "Variação", "Anúncio", "No FULL", "Vendas 14 dias", "Vendas 30 dias", "Dias de estoque", "Repor (pares)", "Título"];
  cab.forEach((c, i) => { const x = ws.getRow(3).getCell(i + 1); x.value = c; x.font = { bold: true, color: { argb: "FFFFFFFF" } }; x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } }; });
  [10, 7, 24, 22, 16, 9, 11, 11, 11, 11, 50].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  for (const l of alerta) {
    const r = ws.addRow([l.status, l.conta, l.sku, l.variacao, l.mlb, l.estoque, l.v14, l.v30, l.cobertura == null ? "sem venda" : Math.round(l.cobertura * 10) / 10, l.repor, l.titulo]);
    r.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: l.status === "ZERADO" ? "FFF8CBAD" : "FFFFF2CC" } };
  }
  const t = ws.addRow(["TOTAL"]);
  t.getCell(10).value = { formula: `SUM(J4:J${3 + alerta.length})` };
  t.font = { bold: true };
  mkdirSync(PASTA, { recursive: true });
  arquivo = `${PASTA}/Repor FULL ML - ${ontem.slice(8)}-${ontem.slice(5, 7)}.xlsx`;
  await wb.xlsx.writeFile(arquivo);
  console.log(`\n${arquivo}`);
}

if (email && (alerta.length || avisos.length)) {
  const z = alerta.filter((l) => l.status === "ZERADO"), r = alerta.filter((l) => l.status === "REPOR");
  const corpo = [
    z.length ? `ZERADOS no FULL (tamanho inativo, não vende):\n  • ${z.map(fmt).join("\n  • ")}` : "",
    r.length ? `REPOR (até ${AVISO_DIAS} dias de estoque):\n  • ${r.map(fmt).join("\n  • ")}` : "",
    alerta.length ? `Total a repor: ${alerta.reduce((s, l) => s + l.repor, 0)} pares (para voltar a ${ALVO_DIAS} dias de venda).` : "",
    avisos.length ? `Avisos:\n  • ${avisos.join("\n  • ")}` : "",
    arquivo ? `Planilha: ${arquivo}` : "",
  ].filter(Boolean).join("\n\n");
  await enviarEmail(`[FULL ML] ${z.length ? `${z.length} zerado(s), ` : ""}${r.length} para repor`, corpo)
    .then(() => console.log("e-mail enviado"))
    .catch((e) => console.error("e-mail não saiu:", e.message));
}
