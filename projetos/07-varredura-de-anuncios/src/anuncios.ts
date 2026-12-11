// anuncios.ts — todos os anúncios de cada canal, em qualquer status, com o estoque de cada variação.
// Uma linha por variação (SKU). Só leitura.
//
// O que cada canal chama de status:
//   ML       active · paused (sub_status out_of_stock = sem estoque) · under_review · inactive
//   TikTok   ACTIVATE · SELLER_DEACTIVATED · PLATFORM_DEACTIVATED · FREEZE · PENDING · FAILED · DRAFT
//   Shopee   NORMAL · UNLIST · BANNED · REVIEWING
//   Dafiti   active · inactive, e à parte a curadoria (approvalStatus approved · pending · rejected)
import { conectar as conectarML } from "../../../compartilhado/canais/mercadolivre.ts";
import { anunciosAtivos } from "./anuncios-ml.ts";
import { conectar as conectarTT, chamar as chamarTT } from "../../../compartilhado/canais/tiktok.ts";
import { conectar as conectarSH, chamar as chamarSH } from "../../../compartilhado/canais/shopee.ts";
import { chamar as chamarDF, paginar, type Conta } from "../../../compartilhado/canais/dafiti.ts";

export type Variacao = {
  canal: string; conta: string; anuncio: string; titulo: string; sku: string;
  status: string;        // status do canal, como ele devolve
  detalhe: string;       // sub_status (ML), curadoria (Dafiti)
  ativo: boolean;        // à venda (no ar e aprovado)
  estoque: number | null; // estoque do anúncio no canal
  criado?: string;       // Dafiti: data de criação (curadoria pendente só tira da busca o produto novo)
};

// Dafiti: troca de preço manda o produto de volta para a curadoria (pending), mas a versão aprovada continua à venda
// (13/10/2026: um produto pending desde a troca de preço aparecia na busca normalmente). Só o produto NOVO pendente está fora.
export const NOVO_DIAS = 30;
const novo = (criado?: string) => !!criado && Date.now() - Date.parse(criado) < NOVO_DIAS * 86_400_000;

export const CONTAS: Record<string, string[]> = {
  "Mercado Livre": ["A", "B"], TikTok: ["A", "B", "C", "A2"], Shopee: ["A", "B", "C"], Dafiti: ["A", "C"],
};

async function ml(conta: string): Promise<Variacao[]> {
  const con = await conectarML(conta);
  const saida: Variacao[] = [];
  for (const status of ["active", "paused", "under_review", "inactive"]) {
    for (const it of await anunciosAtivos(con, status)) {
      const base = { canal: "Mercado Livre", conta, anuncio: it.id, titulo: it.titulo, status: it.status ?? status, detalhe: (it.subStatus ?? []).join(", ") };
      const vars = it.vars?.length ? it.vars : [{ sku: it.sku, estoque: it.estoque }];
      for (const v of vars) saida.push({ ...base, sku: v.sku ?? "", ativo: base.status === "active", estoque: v.estoque ?? null });
    }
  }
  return saida;
}

async function tiktok(conta: string): Promise<Variacao[]> {
  const { cred, token, loja } = await conectarTT(conta);
  const saida: Variacao[] = [];
  let pagina = "";
  do {
    const q: Record<string, string> = { page_size: "100", shop_cipher: loja.cipher };
    if (pagina) q.page_token = pagina;
    const d = await chamarTT(cred, token, "POST", "/product/202309/products/search", q, {});
    for (const p of d.products ?? []) {
      if (p.status === "DELETED") continue;
      for (const s of p.skus ?? []) {
        saida.push({
          canal: "TikTok", conta, anuncio: p.id, titulo: p.title, sku: s.seller_sku ?? "", status: p.status, detalhe: "",
          ativo: p.status === "ACTIVATE", estoque: (s.inventory ?? []).reduce((t: number, i: any) => t + Number(i.quantity ?? 0), 0),
        });
      }
    }
    pagina = d.next_page_token ?? "";
  } while (pagina);
  return saida;
}

async function shopee(conta: string): Promise<Variacao[]> {
  const { cred, token } = await conectarSH(conta);
  const api = async (caminho: string, q: Record<string, string>) => { const r = await chamarSH(cred, token, "GET", caminho, q); return r.response ?? r; };
  const ids: { id: number; status: string }[] = [];
  for (const status of ["NORMAL", "UNLIST", "BANNED", "REVIEWING"]) {
    for (let offset = 0; offset < 10000; ) {
      const r = await api("/api/v2/product/get_item_list", { offset: String(offset), page_size: "100", item_status: status });
      ids.push(...(r.item ?? []).map((x: any) => ({ id: x.item_id, status: x.item_status })));
      if (!r.has_next_page) break;
      offset = r.next_offset;
    }
  }
  const saida: Variacao[] = [];
  const estoqueDe = (x: any) => x?.stock_info_v2?.summary_info?.total_available_stock ?? x?.stock_info?.[0]?.current_stock ?? null;
  for (let i = 0; i < ids.length; i += 50) {
    const r = await api("/api/v2/product/get_item_base_info", { item_id_list: ids.slice(i, i + 50).map((x) => x.id).join(",") });
    for (const b of r.item_list ?? []) {
      const base = { canal: "Shopee", conta, anuncio: String(b.item_id), titulo: b.item_name, status: b.item_status, detalhe: "", ativo: b.item_status === "NORMAL" };
      if (b.has_model) {
        const m = await api("/api/v2/product/get_model_list", { item_id: String(b.item_id) });
        for (const md of m.model ?? []) saida.push({ ...base, sku: md.model_sku ?? "", estoque: estoqueDe(md) });
      } else saida.push({ ...base, sku: b.item_sku ?? "", estoque: estoqueDe(b) });
    }
  }
  return saida;
}

async function dafiti(conta: string): Promise<Variacao[]> {
  const produtos = (await paginar<any>(conta as Conta, "v2/products")).filter((p) => p.status !== "deleted" && !/_DELETED_/.test(p.sellerSku ?? ""));
  const estoque = new Map<number, number>();
  // estoque por produto: GET /v2/stock/product-set/{id} (achado em 13/10/2026; o /v2/products não traz)
  for (const ps of [...new Set(produtos.map((p) => p.productSetId))]) {
    const lista = await chamarDF<any[]>(conta as Conta, `v2/stock/product-set/${ps}`, { cru: true }).catch(() => []);
    for (const s of lista ?? []) estoque.set(s.productId, Number(s.available ?? s.quantity ?? 0));
  }
  return produtos.map((p) => ({
    canal: "Dafiti", conta, anuncio: String(p.productSetId), titulo: p.name ?? "", sku: p.sellerSku ?? "", status: p.status,
    detalhe: p.approvalStatus ?? "", estoque: estoque.get(p.id) ?? null, criado: p.createdAt,
    ativo: p.status === "active" && (p.approvalStatus === "approved" || (p.approvalStatus === "pending" && !novo(p.createdAt))),
  }));
}

const COLETORES: Record<string, (conta: string) => Promise<Variacao[]>> = { "Mercado Livre": ml, TikTok: tiktok, Shopee: shopee, Dafiti: dafiti };

/** Lê todos os canais (em paralelo; as contas de cada canal em sequência). Erro numa conta não derruba as outras. */
export async function lerAnuncios(log: (s: string) => void) {
  const erros: string[] = [];
  const partes = await Promise.all(Object.entries(CONTAS).map(async ([canal, contas]) => {
    const linhas: Variacao[] = [];
    for (const conta of contas) {
      try {
        const ls = await COLETORES[canal](conta);
        linhas.push(...ls);
        log(`${canal} ${conta}: ${new Set(ls.map((l) => l.anuncio)).size} anúncios, ${ls.length} variações`);
      } catch (e: any) {
        erros.push(`${canal} ${conta}: ${String(e.message ?? e).slice(0, 200)}`);
        log(`${canal} ${conta}: ERRO ${String(e.message ?? e).slice(0, 200)}`);
      }
    }
    return linhas;
  }));
  return { variacoes: partes.flat(), erros };
}
