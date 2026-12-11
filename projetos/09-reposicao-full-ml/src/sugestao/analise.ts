// Sugestão de envio ao FULL do Mercado Livre (contas B e A). Só leitura: nada é gravado no ML. 1ª versão em 10/11/2026.
//   bun coletar.ts && bun gerar.ts      (ver LEIA-ME.md)
//
// Regras:
// - vendas = pedidos pagos (e cancelados pelo ML depois da entrega = devolução, como no robô do FULL), por data em SP;
//   30 e 90 dias fechados até ontem (base.ts).
// - fora: fora de linha, CH2 (decisão de 21/10), linha ciano (LIQUIDA), linha branca, "só site", cor tirada, SKU de marca
//   própria (MAS/FEM) que não está na planilha de estoque (= fora de linha), sem margem no preço de novembro.
// - o SKU vende na conta se teve 2+ em 30 dias, ou 1+ em 30 dias e 3+ em 90 dias (bota: só 2+ em 30 dias).
// - o estoque do FULL fica preso ao anúncio: vai para cada anúncio com 2+ vendas daquele SKU em 30 dias (e sempre para o
//   que mais vende); a venda dos outros anúncios segue saindo daqui.
// - previsão = 30 dias de FULL a partir da chegada (~20/11): venda de 30 dias no anúncio × 1,4 (mínimo 2); bota × 1,0. O 1,4 vem da conta B em 2025: de 20/11 a 19/12/2025 ela vendeu 1,38× o ritmo de 10–19/11/2025.
// - estoque: Dafiti 11/11 + ML B + ML A, juntos, deixam aqui a metade e no mínimo 3 pares de cada tamanho; tamanho com
//   3 ou menos fica todo aqui. CH fora desse teto (estoque não falta). Fornecedor fora da planilha: A CONFIRMAR.
import ExcelJS from "exceljs";
import { estoquePorLinha } from "../externo.ts";
import { FORA_DE_LINHA, partes } from "../../../../compartilhado/regra-preco.ts";
import { ehVenda, diaSP, JAN, dentro, chaveFisica, skuNorm, DADOS } from "./base.ts";

const ler = async (n: string) => JSON.parse(await Bun.file(n).text());
export const plan = await ler(`${DADOS}/estoque-planilha.json`);
const estoque = estoquePorLinha(plan);
const norm = (s: string) => String(s ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// coluna B (Observ.) e custo de cada linha da planilha
const obs = new Map<string, string>(), custo = new Map<string, number>();
for (const [aba, { valores }] of Object.entries<any>(plan.abas)) {
  const cab = (valores[1] ?? []).map((v: any) => norm(String(v)));
  const iC = aba === "MASCULINO" ? cab.indexOf("CUSTO") : cab.indexOf("VALORCUSTO");
  for (let r = 2; r < valores.length; r++) {
    const m = String(valores[r][0] ?? "").trim().match(/^\s*([A-Z]?\d+)\s*-?\s*(.*)/);
    if (!m || /\d{2,}/.test(m[2])) continue;
    const k = `${m[1]}|${norm(m[2])}`;
    if (!obs.has(k)) obs.set(k, String(valores[r][1] ?? "").trim());
    const c = Number(valores[r][iC]);
    if (!custo.has(k) && c > 0) custo.set(k, c);
  }
}

// P.O. da Dafiti ainda não entregue (sai do mesmo estoque daqui). PO_DAFITI=caminho para outra; PO_DAFITI=nenhuma para ignorar.
// (23/11/2026) a P.O. de 11/11 nunca foi criada na Dafiti (a última é de 07/10): padrão "nenhuma". Quando houver P.O. nova
// ainda não recebida (GET /v2/purchase-orders, status ACCEPTED/INBOUND), passe o arquivo dela em PO_DAFITI.
export const PO_DAFITI = process.env.PO_DAFITI ?? "nenhuma";
export const dafiti = new Map<string, number>();
if (PO_DAFITI !== "nenhuma") {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(PO_DAFITI);
  const ws = wb.worksheets[0];
  for (let r = 4; r <= ws.rowCount; r++) {
    const sku = ws.getRow(r).getCell(7).value as string, q = Number(ws.getRow(r).getCell(9).value);
    if (sku && q) { const k = chaveFisica(sku).chave; dafiti.set(k, (dafiti.get(k) ?? 0) + q); }
  }
}

// ---------- regras ----------
const FORA = new Set([...FORA_DE_LINHA, "1299"]);
const TIRADA = (linha: string) => /^(1202\|(?!PRETO$)|1203\|CINZA$|1204\|AVELA$|1205\|)/.test(linha);
const BOTA = /\bbot(a|as|ina|inas|inha|inhas|im)\b|coturno|chelsea/i;
const INVERNO_REFS = new Set(["1201", "1007"]);
// referências de fornecedor com SKU de linha própria (nomes trocados por códigos genéricos)
const FORNECEDOR_MAS = new Set(["CH", "CH2", "S2", "S3", "S13", "S26", "FX1", "FX2", "FX3", "FX4", "FX5", "FX6", "FX7", "FX8", "FX9"]);
const RESERVA = 3;
const MINIMO = 2; // menos de 2 pares por anúncio no FULL não compensa
const podeIr = (e: number) => Math.max(0, Math.min(Math.floor(e / 2), e - RESERVA));
export const FATOR = 1.4;
const TAXA_ML = 0.19, IMPOSTO = 0.10, FRETE = 25; // taxa média do ML + premissa de imposto (valor de exemplo) + frete médio
const cobre = (x: number) => Math.ceil(x - 1e-9);
const mediana = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

type Por = { v30: number; d90: number };
type Agg = { conta: string; chave: string; linha: string | null; tam: string; v30: number; r30: number; d90: number;
  anuncios: Map<string, Por>; votos: Map<string, number>; titulo: string; precosNov: number[]; precos30: number[] };
const aggs = new Map<string, Agg>(); // conta|chave
const pega = (conta: string, sku: string) => {
  const { chave, linha, tam } = chaveFisica(sku);
  const k = `${conta}|${chave}`;
  return aggs.get(k) ?? aggs.set(k, { conta, chave, linha, tam, v30: 0, r30: 0, d90: 0, anuncios: new Map(), votos: new Map(), titulo: "", precosNov: [], precos30: [] }).get(k)!;
};
for (const conta of ["B", "A"]) for (const o of await ler(`${DADOS}/pedidos-${conta}.json`)) {
  if (!ehVenda(o)) continue;
  const d = diaSP(o.date_created);
  if (!dentro(d, JAN.d90)) continue;
  for (const it of o.order_items) {
    if (!it.item.seller_sku) continue;
    const a = pega(conta, it.item.seller_sku), q = it.quantity, em30 = dentro(d, JAN.d30);
    const an = a.anuncios.get(it.item.id) ?? a.anuncios.set(it.item.id, { v30: 0, d90: 0 }).get(it.item.id)!;
    an.d90 += q; a.d90 += q;
    a.votos.set(skuNorm(it.item.seller_sku), (a.votos.get(skuNorm(it.item.seller_sku)) ?? 0) + q * (em30 ? 100 : 1));
    if (!a.titulo || em30) a.titulo = it.item.title;
    if (em30) { an.v30 += q; a.v30 += q; a.r30 += q * it.unit_price; a.precos30.push(it.unit_price); }
    if (dentro(d, JAN.mes)) a.precosNov.push(it.unit_price);
  }
}

export type Sku = Agg & { ref: string; cor: string; sku: string; bota: boolean; tipo: "planilha" | "CH" | "confirmar";
  estoque: number | null; margem: number | null; preco: number; vende: boolean; motivo: string };
export type Envio = { s: Sku; mlb: string; v30: number; d90: number; previsao: number; enviar: number; motivo: string; fica: number | string };
export const skus: Sku[] = [];
export const envios: Envio[] = [];
for (const a of aggs.values()) {
  const sku = [...a.votos].sort((x, y) => y[1] - x[1])[0]?.[0] ?? a.chave.replace(/^sku:/, "");
  const p = sku.split("-");
  const { ref } = partes(sku);
  const lp = a.linha ? estoque.get(a.linha) : undefined;
  const corSku = p.slice(["MAS", "FEM", "UNI", "FX", "FXW", "FY", "FZ"].includes(p[1]) ? 2 : 1, /^\d+(\/\d+)?$/.test(p[p.length - 1]) ? -1 : undefined).join(" ");
  const cor = lp ? lp.nome.replace(/^[A-Z]+:\s*/, "").replace(/^[A-Z]?\d+\s*-?\s*/, "") : corSku;
  const preco = mediana(a.precosNov.length ? a.precosNov : a.precos30);
  const c = a.linha ? custo.get(a.linha) : undefined;
  const marcaPropria = ["MAS", "FEM", "UNI"].includes(p[1]) && !FORNECEDOR_MAS.has(ref);
  const s: Sku = { ...a, ref, cor, sku, bota: BOTA.test(a.titulo) || INVERNO_REFS.has(ref), tipo: lp ? "planilha" : ref === "CH" ? "CH" : "confirmar",
    estoque: lp && a.tam in lp.tamanhos ? Math.max(0, lp.tamanhos[a.tam]) : null, preco, vende: false,
    margem: c && preco ? Math.round((preco * (1 - TAXA_ML - IMPOSTO) - FRETE - c) * 100) / 100 : null, motivo: "" };
  skus.push(s);
  const fora = (m: string) => { s.motivo = m; };
  const obsL = a.linha ? obs.get(a.linha) ?? "" : "";
  if (FORA.has(ref)) { fora(`${ref} fora de linha`); continue; }
  if (ref === "CH2") { fora("CH2 fica fora do FULL (decisão de 21/10)"); continue; }
  if (lp) {
    if (TIRADA(a.linha!)) { fora("cor tirada dos canais"); continue; }
    if (/FORA/.test(lp.status)) { fora("linha branca na planilha (fora de linha)"); continue; }
    if (/LIQUIDA/.test(lp.status)) { fora("linha ciano (LIQUIDA): fora de todo marketplace"); continue; }
    if (/s[oó]\s*site/i.test(obsL)) { fora(`planilha: "${obsL}"`); continue; }
    if (s.estoque == null) { fora(`tamanho ${a.tam} não existe na planilha`); continue; }
  } else if (marcaPropria) { fora("não está na planilha de estoque (fora de linha)"); continue; }
  if (!a.tam) { fora("SKU sem tamanho"); continue; }
  const vivo = a.v30 >= 1;
  if (!(a.v30 >= 2 || (vivo && !s.bota && a.d90 >= 3))) { fora(s.bota ? `bota: ${a.v30} em 30 dias (bota só vai com 2+)` : !vivo ? `parou: 0 em 30 dias (${a.d90} em 90)` : `vende pouco: ${a.v30} em 30 dias, ${a.d90} em 90`); continue; }
  if (s.margem != null && s.margem < 0) { fora(`sem margem no preço do mês: a R$ ${preco.toFixed(2).replace(".", ",")} sobra R$ ${s.margem.toFixed(2).replace(".", ",")} por par`); continue; }
  s.vende = true;
  // um envio por anúncio que vende o SKU sozinho (a mesma régua, no anúncio); a venda dos outros segue saindo daqui
  const ans = [...a.anuncios].sort((x, y) => y[1].v30 - x[1].v30 || y[1].d90 - x[1].d90);
  for (const [mlb, v] of ans) {
    if (!(v.v30 >= 2 || (v.v30 >= 1 && !s.bota && v.d90 >= 3))) continue;
    // só os 30 dias do anúncio: a média de 90 infla onde a venda migrou para outro anúncio (CH: os de tamanho único)
    const est = s.bota ? v.v30 : v.v30 * FATOR;
    envios.push({ s, mlb, v30: v.v30, d90: v.d90, previsao: Math.max(MINIMO, cobre(est)), enviar: 0, motivo: "", fica: "" });
  }
  if (!envios.some((e) => e.s === s)) { s.vende = false; s.motivo = `venda espalhada: ${a.v30} em 30 dias divididos em ${a.anuncios.size} anúncios`; }
}

// ---------- divisão do estoque daqui ----------
const porChave = new Map<string, Envio[]>();
for (const e of envios) (porChave.get(e.s.chave) ?? porChave.set(e.s.chave, []).get(e.s.chave)!).push(e);
export const ficaPorChave = new Map<string, number>();
for (const [k, es] of porChave) {
  const t = es[0].s.tipo;
  if (t !== "planilha") { for (const e of es) { e.enviar = e.previsao; e.fica = t === "CH" ? "fora da planilha (estoque não falta)" : "A CONFIRMAR"; } continue; }
  const E = es[0].s.estoque!, D = dafiti.get(k) ?? 0;
  let cap = Math.max(0, podeIr(E) - D);
  // 1º: o mínimo de 2 por linha, a quem vende mais; linha que não chega a 2 não vai
  for (const e of [...es].sort((x, y) => y.previsao - x.previsao || y.v30 - x.v30 || (x.s.conta === "B" ? -1 : 1))) {
    if (cap < MINIMO) break;
    e.enviar = MINIMO; cap -= MINIMO;
  }
  while (cap > 0) {
    const cand = es.filter((e) => e.enviar > 0 && e.enviar < e.previsao)
      .sort((x, y) => (y.previsao - y.enviar) - (x.previsao - x.enviar) || y.v30 - x.v30 || (x.s.conta === "B" ? -1 : 1));
    if (!cand.length) break;
    cand[0].enviar++; cap--;
  }
  const fica = E - D - es.reduce((s, e) => s + e.enviar, 0);
  ficaPorChave.set(k, fica);
  for (const e of es) {
    e.fica = fica;
    e.motivo = e.enviar >= e.previsao ? `previsão ${e.previsao}` : !e.enviar ? `só ${E} aqui${D ? ` e ${D} vão para a Dafiti` : ""}: fica aqui` : `previsão ${e.previsao}, limitado pelo estoque (${E} aqui${D ? `, ${D} para a Dafiti` : ""})`;
  }
}

if (import.meta.main) {
  await Bun.write(`${DADOS}/envios.json`, JSON.stringify(envios.map((e) => ({ conta: e.s.conta, sku: e.s.sku, ref: e.s.ref, cor: e.s.cor, tam: e.s.tam, mlb: e.mlb, v30: e.v30, d90: e.d90, prev: e.previsao, enviar: e.enviar, fica: e.fica, est: e.s.estoque, daf: dafiti.get(e.s.chave) ?? 0, motivo: e.motivo })), null, 1));
  for (const conta of ["B", "A"]) {
    const ss = skus.filter((s) => s.conta === conta), es = envios.filter((e) => e.s.conta === conta);
    console.log(`\n===== ${conta}: ${ss.reduce((a, s) => a + s.v30, 0)} pares em 30d; previsão ${es.reduce((a, e) => a + e.previsao, 0)}; enviar ${es.reduce((a, e) => a + e.enviar, 0)} pares em ${es.filter((e) => e.enviar).length} linhas (SKU+anúncio)`);
    const porRef = new Map<string, { v: number; r: number; e: number; p: number; m: Set<string> }>();
    for (const s of ss) { const k = `${s.ref} ${s.cor}`; const x = porRef.get(k) ?? { v: 0, r: 0, e: 0, p: 0, m: new Set() }; x.v += s.v30; x.r += s.r30; if (s.motivo && s.v30) x.m.add(s.motivo.replace(/\d+([.,]\d+)?/g, "#")); porRef.set(k, x); }
    for (const e of es) { const x = porRef.get(`${e.s.ref} ${e.s.cor}`)!; x.e += e.enviar; x.p += e.previsao; if (!e.enviar) x.m.add(e.motivo.replace(/\d+/g, "#")); }
    for (const [k, x] of [...porRef].filter(([, x]) => x.v >= 2).sort((a, b) => b[1].v - a[1].v)) console.log(`  ${k.slice(0, 24).padEnd(24)} v30 ${String(x.v).padStart(4)}  R$ ${x.r.toFixed(0).padStart(6)}  prev ${String(x.p).padStart(4)}  enviar ${String(x.e).padStart(4)}  ${[...x.m].slice(0, 3).join(" | ").slice(0, 110)}`);
  }
}
