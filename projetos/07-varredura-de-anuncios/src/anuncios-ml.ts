// anuncios-ml.ts — leitura de todos os anúncios de uma conta do Mercado Livre num status.
// Trazido do robô de promoções do ML (mercadolivre/promocoes.ts), que é de onde a varredura importa a função;
// só a parte que a varredura usa.
import { chamar, type Conexao } from "../../../compartilhado/canais/mercadolivre.ts";

const PARALELO = 5;

export async function emLotes<T, R>(lista: T[], fn: (x: T) => Promise<R>): Promise<R[]> {
  const saida: R[] = new Array(lista.length);
  let i = 0;
  await Promise.all(Array.from({ length: PARALELO }, async () => {
    while (i < lista.length) {
      const k = i++;
      saida[k] = await fn(lista[k]);
    }
  }));
  return saida;
}

const skuDe = (attrs: any[] = []) => attrs.find((a) => a.id === "SELLER_SKU")?.value_name ?? null;

// status: "active" (padrão), "paused", "under_review", "inactive" — a varredura semanal lê todos
export async function anunciosAtivos(con: Conexao, status = "active") {
  const ids: string[] = [];
  let scroll: string | undefined;
  for (;;) {
    let r: any;
    for (let t = 1; ; t++) {
      try { r = await chamar(con, "GET", `/users/${con.token.user_id}/items/search`, { search_type: "scan", status, limit: 100, ...(scroll ? { scroll_id: scroll } : {}) }); break; } catch (e: any) {
        if (t < 6 && /\((500|502|503|504)\)|JSON Parse/.test(e.message)) { await Bun.sleep(10_000 * t); continue; }
        throw e;
      }
    }
    if (!r.results?.length) break;
    ids.push(...r.results);
    scroll = r.scroll_id;
  }
  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += 20) lotes.push(ids.slice(i, i + 20));
  // 5xx do ML é passageiro (21/10/2026: um 503 "upstream connect error" derrubou a virada das duas contas): tenta de novo
  // 403 "Resource deprecated" no /items em lote (04–10/11/2026): lê o lote um a um por /items/{id} no mesmo formato
  const umAUm = async (l: string[]) => {
    const r: any[] = [];
    for (const id of l) {
      for (let t = 1; ; t++) {
        try { r.push({ code: 200, body: await chamar(con, "GET", `/items/${id}`, { include_attributes: "all" }) }); break; } catch (e: any) {
          if (t < 5 && /\((429|500|502|503|504)\)|JSON Parse|Unable to connect|ECONNRESET|fetch failed/i.test(e.message)) { await Bun.sleep(3_000 * t); continue; }
          r.push({ code: 404, body: null }); break;
        }
      }
    }
    return r;
  };
  const ler = async (l: string[]) => {
    for (let t = 1; ; t++) {
      try { return await chamar(con, "GET", "/items", { ids: l.join(","), include_attributes: "all" }); } catch (e: any) {
        if (/\(403\).*deprecated/i.test(e.message)) return umAUm(l);
        if (t < 6 && /\((500|502|503|504)\)|JSON Parse|Unable to connect|ECONNRESET/i.test(e.message)) { await Bun.sleep(10_000 * t); continue; }
        throw e;
      }
    }
  };
  const itens = (await emLotes(lotes, ler)).flat();
  return itens.filter((x: any) => x.code === 200).map(({ body: b }: any) => ({
    id: b.id, titulo: b.title, preco: b.price, sku: b.seller_custom_field || skuDe(b.attributes),
    cor: b.attributes?.find((a: any) => a.id === "COLOR")?.value_name,
    status: b.status, subStatus: (b.sub_status ?? []) as string[], estoque: b.available_quantity,
    vars: (b.variations ?? []).map((v: any) => ({ sku: v.seller_custom_field || skuDe(v.attributes), estoque: v.available_quantity })),
  }));
}
