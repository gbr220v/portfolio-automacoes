// Gasto de ADS do Mercado Livre por anúncio e mês (Product Ads), gravado em ads_gasto. Só leitura no ML.
//
//   bun ads.ts A 2026-11        (sem mês: o mês atual)
// Mesmo endpoint do robô de ADS do ML: /marketplace/advertising/MLB/advertisers/{id}/product_ads/ads/search, métrica cost.
import { conectar } from "../../../compartilhado/canais/mercadolivre.ts";
import { ANUNCIANTES } from "./externo.ts";
import { gravarAds } from "./margem.ts";

export async function adsMLdoMes(conta: string, mes: string) {
  const con = await conectar(conta);
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const fimMes = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const de = `${mes}-01`, ate = fimMes < hoje ? fimMes : hoje;
  const base = `https://api.mercadolibre.com/marketplace/advertising/MLB/advertisers/${ANUNCIANTES[conta]}/product_ads/ads/search`;
  const linhas: { canal: string; conta: string; mes: string; anuncio: string; custo: number }[] = [];
  for (let offset = 0; ; offset += 50) {
    const q = new URLSearchParams({ limit: "50", offset: String(offset), date_from: de, date_to: ate, metrics: "cost" });
    let r: Response;
    for (let t = 1; ; t++) {
      r = await fetch(`${base}?${q}`, { headers: { authorization: `Bearer ${con.token.access_token}`, "api-version": "2" } });
      if ((r.status === 429 || r.status >= 500) && t < 6) { await Bun.sleep(3000 * t); continue; }
      break;
    }
    if (!r.ok) throw new Error(`ADS ML ${conta} recusado (${r.status}): ${(await r.text()).slice(0, 300)}`);
    const d: any = await r.json();
    for (const a of d.results ?? []) if (a.metrics?.cost) linhas.push({ canal: "ML", conta, mes, anuncio: a.item_id, custo: a.metrics.cost });
    if (offset + 50 >= (d.paging?.total ?? 0)) break;
  }
  gravarAds(linhas);
  return { anuncios: linhas.length, total: linhas.reduce((a, l) => a + l.custo, 0) };
}

if (import.meta.main) {
  const conta = (Bun.argv[2] ?? "").toUpperCase();
  const mes = Bun.argv[3] ?? new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date()).slice(0, 7);
  if (!ANUNCIANTES[conta]) throw new Error("Uso: bun ads.ts A|B [AAAA-MM]");
  const r = await adsMLdoMes(conta, mes);
  console.log(`ADS ML ${conta} ${mes}: ${r.anuncios} anúncios com gasto, R$ ${r.total.toFixed(2)}`);
}
