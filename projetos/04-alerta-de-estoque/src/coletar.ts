// coletar.ts — estoque de cada tamanho À VENDA em todas as contas com API e nos dois sites. Só leitura.
//
// Mesma leitura da varredura de segunda (robô de varredura), só com o que está no ar, mais a TikTok C2 e os sites:
//   ML       active (cada variação) + paused com sub_status out_of_stock (o tamanho que zerou e pausou o anúncio)
//   TikTok   ACTIVATE                      Shopee  NORMAL (estoque de cada modelo)
//   Dafiti   active + aprovado (pending de produto antigo continua à venda; ver o robô de varredura)
//   Sites    Shoppub A (loja-a.exemplo.com.br) e D (loja-d.exemplo.com.br): variação ativa, com o pai ativo, que não
//            "vende sem estoque". Token só de leitura de produtos.
//   Magalu   SKU PUBLISHED e ativo; estoque AVAILABLE de cada SKU (a API só dá estoque SKU a SKU)
//   Amazon   todos os anúncios filhos com quantidade (fulfillment_availability); só a A tem conta
//   Shein    SKU na vitrine (isOnShelf no shein-br), estoque usableInventory. A conta B inteira saiu da vitrine em 24/11
//            (vendia abaixo do PREÇO BLACK): leitura com 0 à venda vale como lida.
// Pedido do dono em 25/11/2026: "são todos os canais que você tem que verificar dos 3 CNPJ" (Magalu, Amazon e Shein
// entraram nesse dia). Fora porque não têm API para nós: Netshoes/Zattini (integração única, é da SoftUp), Temu, Kwai, Renner.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CREDENCIAIS, conectar as conectarML } from "../../../compartilhado/canais/mercadolivre.ts";
import { anunciosAtivos } from "./externo.ts";
import { conectar as conectarTT, chamar as chamarTT } from "../../../compartilhado/canais/tiktok.ts";
import { conectar as conectarSH, chamar as chamarSH } from "../../../compartilhado/canais/shopee.ts";
import { chamar as chamarDF, paginar, type Conta } from "../../../compartilhado/canais/dafiti.ts";
import { conectar as conectarMG, chamar as chamarMG } from "../../../compartilhado/canais/magalu.ts";
import { todosAnuncios as anunciosAmazon } from "../../../compartilhado/canais/amazon.ts";
import { conectar as conectarSE, chamar as chamarSE } from "../../../compartilhado/canais/shein.ts";
import type { Item } from "./regras.ts";

export const CONTAS: [string, string][] = [
  ["Mercado Livre", "A"], ["Mercado Livre", "B"],
  ["TikTok", "A"], ["TikTok", "B"], ["TikTok", "C"], ["TikTok", "A2"], ["TikTok", "C2"],
  ["Shopee", "A"], ["Shopee", "B"], ["Shopee", "C"],
  ["Dafiti", "A"], ["Dafiti", "C"],
  ["Magalu", "A"], ["Magalu", "C"],
  ["Amazon", "A"],
  ["Shein", "A"], ["Shein", "B"], ["Shein", "C"],
  ["Site", "A"], ["Site", "D"],
];
/** Canal em que a conta pode estar sem nada à venda de propósito (Shein B fora da vitrine desde 24/11/2026). */
const PODE_VIR_VAZIO = new Set(["Shein"]);

async function ml(conta: string): Promise<Item[]> {
  const con = await conectarML(conta);
  const saida: Item[] = [];
  for (const status of ["active", "paused"]) {
    for (const it of await anunciosAtivos(con, status)) {
      // pausado por nós (sem sub_status) não está à venda; out_of_stock = zerou e o ML pausou
      if (status === "paused" && !(it.subStatus ?? []).includes("out_of_stock")) continue;
      const vars = it.vars?.length ? it.vars : [{ sku: it.sku, estoque: it.estoque }];
      for (const v of vars) {
        if (v.estoque == null) continue;
        saida.push({ canal: "Mercado Livre", conta, anuncio: it.id, titulo: it.titulo, sku: v.sku ?? "", estoque: status === "paused" ? 0 : Number(v.estoque) });
      }
    }
  }
  return saida;
}

async function tiktok(conta: string): Promise<Item[]> {
  const { cred, token, loja } = await conectarTT(conta);
  const saida: Item[] = [];
  let pagina = "";
  do {
    const q: Record<string, string> = { page_size: "100", shop_cipher: loja.cipher };
    if (pagina) q.page_token = pagina;
    const d = await chamarTT(cred, token, "POST", "/product/202309/products/search", q, {}); // mesma chamada da varredura
    for (const p of d.products ?? []) {
      if (p.status !== "ACTIVATE") continue;
      for (const s of p.skus ?? []) saida.push({
        canal: "TikTok", conta, anuncio: p.id, titulo: p.title, sku: s.seller_sku ?? "",
        estoque: (s.inventory ?? []).reduce((t: number, i: any) => t + Number(i.quantity ?? 0), 0),
      });
    }
    pagina = d.next_page_token ?? "";
  } while (pagina);
  return saida;
}

async function shopee(conta: string): Promise<Item[]> {
  const { cred, token } = await conectarSH(conta);
  const api = async (caminho: string, q: Record<string, string>) => { const r = await chamarSH(cred, token, "GET", caminho, q); return r.response ?? r; };
  const ids: number[] = [];
  for (let offset = 0; offset < 10000; ) {
    const r = await api("/api/v2/product/get_item_list", { offset: String(offset), page_size: "100", item_status: "NORMAL" });
    ids.push(...(r.item ?? []).map((x: any) => x.item_id));
    if (!r.has_next_page) break;
    offset = r.next_offset;
  }
  const estoqueDe = (x: any) => x?.stock_info_v2?.summary_info?.total_available_stock ?? x?.stock_info?.[0]?.current_stock ?? null;
  const saida: Item[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await api("/api/v2/product/get_item_base_info", { item_id_list: ids.slice(i, i + 50).join(",") });
    for (const b of r.item_list ?? []) {
      if (b.item_status !== "NORMAL") continue;
      const base = { canal: "Shopee", conta, anuncio: String(b.item_id), titulo: b.item_name };
      const linhas = b.has_model ? (await api("/api/v2/product/get_model_list", { item_id: String(b.item_id) })).model ?? [] : [b];
      for (const m of linhas) {
        const e = estoqueDe(m);
        if (e != null) saida.push({ ...base, sku: (b.has_model ? m.model_sku : b.item_sku) ?? "", estoque: Number(e) });
      }
    }
  }
  return saida;
}

const NOVO_DIAS = 30;
async function dafiti(conta: string): Promise<Item[]> {
  const novo = (criado?: string) => !!criado && Date.now() - Date.parse(criado) < NOVO_DIAS * 86_400_000;
  const produtos = (await paginar<any>(conta as Conta, "v2/products")).filter((p) =>
    p.status === "active" && !/_DELETED_/.test(p.sellerSku ?? "") &&
    (p.approvalStatus === "approved" || (p.approvalStatus === "pending" && !novo(p.createdAt))));
  const estoque = new Map<number, number>();
  const full = new Map<number, number>();
  let falhas = 0;
  const sets = [...new Set(produtos.map((p) => p.productSetId))];
  for (const ps of sets) {
    const lista = await chamarDF<any[]>(conta as Conta, `v2/stock/product-set/${ps}`, { cru: true }).catch(() => { falhas++; return []; });
    for (const s of lista ?? []) {
      const disp = Number(s.available ?? s.quantity ?? 0);
      estoque.set(s.productId, disp);
      // available = o nosso livre (quantity - reservedStock) + o que está no FULL da Dafiti (25/11: 1105 Preto 33 com 2 lá)
      const nosso = Math.max(0, Number(s.quantity ?? 0) - Number(s.reservedStock ?? 0));
      if (s.quantity != null && disp > nosso) full.set(s.productId, disp - nosso);
    }
  }
  // a leitura do estoque engole erro produto a produto: se falhou em muitos, a conta não foi lida de verdade
  if (sets.length && falhas > sets.length * 0.2) throw new Error(`estoque não veio em ${falhas} de ${sets.length} produtos`);
  return produtos.filter((p) => estoque.has(p.id)).map((p) => ({
    canal: "Dafiti", conta, anuncio: String(p.productSetId), titulo: p.name ?? "", sku: p.sellerSku ?? "", estoque: estoque.get(p.id)!,
    ...(full.has(p.id) ? { full: full.get(p.id) } : {}),
  }));
}

// ───────────────────────── Magalu, Amazon, Shein (25/11/2026) ─────────────────────────
async function magalu(conta: string): Promise<Item[]> {
  const con = await conectarMG(conta);
  const skus: any[] = [];
  for (let off = 0; off < 20000; off += 100) { // a listagem não informa o total: para na página incompleta
    const xs = (await chamarMG(con, "GET", "/seller/v1/portfolios/skus", { _limit: 100, _offset: off, status: "PUBLISHED" })).results ?? [];
    skus.push(...xs.filter((x: any) => x.active !== false));
    if (xs.length < 100) break;
  }
  const saida: Item[] = [];
  let falhas = 0;
  for (const x of skus) { // a API só dá estoque SKU a SKU (/stocks sem SKU = 404); ~15 por segundo
    const r = await chamarMG(con, "GET", `/seller/v1/portfolios/stocks/${encodeURIComponent(x.sku)}`).catch(() => { falhas++; return null; });
    if (!r) continue;
    const estoque = (r.results ?? []).filter((s: any) => s.type === "AVAILABLE").reduce((t: number, s: any) => t + Number(s.quantity ?? 0), 0);
    saida.push({ canal: "Magalu", conta, anuncio: x.sku, titulo: x.title ?? "", sku: x.sku, estoque });
  }
  if (skus.length && falhas > skus.length * 0.2) throw new Error(`estoque não veio em ${falhas} de ${skus.length} SKUs`);
  return saida;
}

async function amazon(conta: string): Promise<Item[]> {
  if (conta !== "A") throw new Error("só a A tem conta na Amazon");
  const saida: Item[] = [];
  for (const it of await anunciosAmazon("summaries,attributes")) {
    const a = it.attributes ?? {};
    if (a.parentage_level?.some((x: any) => x.value === "parent")) continue;
    const disp = (a.fulfillment_availability ?? []).filter((f: any) => f.quantity != null);
    const nossa = disp.find((f: any) => f.fulfillment_channel_code === "DEFAULT") ?? disp[0]; // FBA, se houver, fica fora
    if (!nossa) continue;
    saida.push({ canal: "Amazon", conta, anuncio: it.sku, titulo: it.summaries?.[0]?.itemName ?? "", sku: it.sku, estoque: Number(nossa.quantity) });
  }
  return saida;
}

async function shein(conta: string): Promise<Item[]> {
  const c = await conectarSE(conta);
  // a SHEIN devolve 429 (openapi00006) com chamadas seguidas: 1,2 s entre elas e espera crescente no 429
  const devagar = async <T>(f: () => Promise<T>): Promise<T> => {
    for (let t = 1; ; t++) {
      try { const r = await f(); await Bun.sleep(1200); return r; }
      catch (e: any) { if (!/429/.test(String(e?.message)) || t > 6) throw e; await Bun.sleep(5000 * t); }
    }
  };
  const skus: string[] = [];
  for (let p = 1; p <= 500; p++) {
    const r: any = await devagar(() => chamarSE(c, "POST", "/open-api/openapi-business-backend/product/query", undefined, { pageNum: p, pageSize: 100 }));
    const d = r?.data ?? [];
    for (const x of d) skus.push(...(x.skuCodeList ?? []));
    if (d.length < 100) break;
  }
  const unicos = [...new Set(skus)];
  const saida: Item[] = [];
  let detalhados = 0;
  for (let i = 0; i < unicos.length; i += 100) {
    const r: any[] = (await devagar(() => chamarSE(c, "POST", "/open-api/openapi-business-backend/product/full-detail", undefined, { skuCodes: unicos.slice(i, i + 100) }))) ?? [];
    for (const p of r) {
      detalhados++;
      if ((p.shelfDetails ?? []).find((s: any) => s.site === "shein-br")?.isOnShelf !== true) continue;
      const e = p.goodsInventory?.usableInventory;
      if (e == null) continue;
      saida.push({ canal: "Shein", conta, anuncio: String(p.skcName ?? p.spuName ?? p.skuCode), titulo: p.spuName ?? "", sku: p.sellerSku ?? "", estoque: Number(e) });
    }
  }
  if (!detalhados) throw new Error("a SHEIN não devolveu nenhum produto (leitura vazia)"); // loja lida de verdade, mesmo com 0 na vitrine
  return saida;
}

// ───────────────────────── sites (Shoppub) ─────────────────────────
const SITES: Record<string, { base: string; arquivo: string }> = {
  A: { base: "https://www.loja-a.exemplo.com.br", arquivo: "Shoppub A token.txt" },
  D: { base: "https://www.loja-d.exemplo.com.br", arquivo: "Shoppub D token.txt" },
};

async function site(conta: string): Promise<Item[]> {
  const { base, arquivo } = SITES[conta];
  const caminho = join(CREDENCIAIS, arquivo);
  if (!existsSync(caminho)) throw new Error(`falta a credencial ${arquivo}`);
  const token = readFileSync(caminho, "utf8").trim();
  const saida: Item[] = [];
  // categoria ativa de cada cadastro (a do pai vale para os tamanhos: na D, só 1/3 dos filhos tem categoria própria).
  // Serve para não avisar o que está no Outlet (A "Outlet", D "OUTLET").
  const cats = new Map<number, string[]>();
  const ids = new Map<Item, { id: number; pai?: number }>();
  let url: string | null = `${base}/api/v1/produtos/?page_size=100`;
  let paginas = 0;
  while (url) {
    let r: Response | undefined;
    for (let t = 1; t <= 6; t++) {
      r = await fetch(url, { headers: { Authorization: `Token ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(60_000) }).catch(() => undefined);
      if (r?.ok) break;
      // 429 = rápido demais: espera o que a Shoppub pedir
      const espera = r?.status === 429 ? Number(r.headers.get("retry-after") ?? 10) : 5 * t;
      if (r && r.status !== 429 && r.status < 500) throw new Error(`HTTP ${r.status} em /produtos/`);
      await Bun.sleep(Math.min(espera, 60) * 1000);
    }
    if (!r?.ok) throw new Error(`a Shoppub não respondeu (/produtos/, página ${paginas + 1})`);
    const j: any = await r.json();
    for (const p of j.results ?? []) {
      cats.set(p.id, (p.categorias_info ?? []).filter((c: any) => c.ativo !== false).map((c: any) => String(c.nome ?? "")));
      if (p.is_wrapper || !p.ativo || p.parent_info?.ativo === false || p.vender_sem_estoque) continue;
      const it: Item = { canal: "Site", conta, anuncio: String(p.parent ?? p.id), titulo: p.nome ?? "", sku: p.sku ?? "", estoque: Number(p.estoque ?? 0) };
      saida.push(it);
      ids.set(it, { id: p.id, pai: p.parent ?? undefined });
    }
    url = j.next ?? null;
    paginas++;
  }
  for (const it of saida) {
    const { id, pai } = ids.get(it)!;
    it.categorias = [...new Set([...(cats.get(id) ?? []), ...(pai ? cats.get(pai) ?? [] : [])])];
  }
  return saida;
}

const LEITORES: Record<string, (conta: string) => Promise<Item[]>> = {
  "Mercado Livre": ml, TikTok: tiktok, Shopee: shopee, Dafiti: dafiti, Magalu: magalu, Amazon: amazon, Shein: shein, Site: site,
};

/** Lê tudo: canais em paralelo, as contas de cada canal em sequência (os tokens são por conta). Erro numa conta não
 *  derruba as outras: ela vai em `falhas` e não entra em `lidas`. */
export async function coletar(log: (s: string) => void) {
  const itens: Item[] = [];
  const lidas = new Set<string>();
  const falhas: string[] = [];
  await Promise.all([...new Set(CONTAS.map(([c]) => c))].map(async (canal) => {
    for (const [c, conta] of CONTAS.filter(([c]) => c === canal)) {
      const nome = `${c} ${conta}`;
      try {
        const xs = await LEITORES[c](conta);
        if (!xs.length && !PODE_VIR_VAZIO.has(c)) throw new Error("nenhum tamanho à venda (leitura vazia)");
        itens.push(...xs);
        lidas.add(nome);
        log(`${nome}: ${xs.length} tamanhos à venda, ${xs.filter((x) => x.estoque <= 0).length} zerados`);
      } catch (e: any) {
        falhas.push(`${nome} (${String(e?.message ?? e).slice(0, 160)})`);
        log(`${nome}: ERRO ${String(e?.message ?? e).slice(0, 300)}`);
      }
    }
  }));
  return { itens, lidas, falhas };
}
