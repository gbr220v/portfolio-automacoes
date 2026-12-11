// vigia.ts — aviso no Telegram de pedido PAGO e ainda SEM NOTA FISCAL com o prazo de despacho vencido ou vencendo hoje.
// Pedido do dono em 04/12/2026: 3 pedidos da Magalu da loja C ficaram 10 dias sem nota (a integração do ERP com o canal
// estava desligada) e só apareceram quando a Magalu abriu aviso de atraso no SAC.
//
// Só LÊ os canais. Não mostra dado de comprador (nome, CPF, endereço): só canal, conta, nº do pedido, SKU e prazo.
//   Magalu A/C            entrega "approved" (pago, sem NF-e)          prazo = shipping.handling_time.limit_date
//   Mercado Livre A/B     envio com substatus "invoice_pending"        prazo = /shipments/{id}/sla expected_date
//   Shopee A/B/C          READY_TO_SHIP/PROCESSED com chave vazia      prazo = ship_by_date
//   Dafiti A/C            item "pending" (ou pronto sem chave da nota) prazo = targetToShipAt
//   TikTok A, A Sandálias, C, C2  AWAITING_SHIPMENT + NEED_INVOICE     prazo = rts_sla_time   (a B não tem escopo de pedidos)
// Amazon: aviso próprio. Shein (só responde à VPS, status sem mapa) e Netshoes (sem API): ainda não.
//
// Vai pelo bot do vigia do chat (o dono, o analista e quem deu /start). Só MANDA.
//   bun vigia.ts --simular     mostra a mensagem e não manda nada (no PC é sempre assim, a não ser com --mandar)
//   bun vigia.ts               manda (VPS, sem-nota.timer: todo dia 8h10 e 14h10)
import * as ml from "../../../../compartilhado/canais/mercadolivre.ts";
import * as sp from "../../../../compartilhado/canais/shopee.ts";
import * as mg from "../../../../compartilhado/canais/magalu.ts";
import * as tk from "../../../../compartilhado/canais/tiktok.ts";
import { chamar as daf } from "../../../../compartilhado/canais/dafiti.ts";
import { classificar, juntarItens, mensagem, type Falha, type Pendente } from "./regras.ts";

const curto = (e: any) => String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 160);

// ───────── Magalu ─────────
async function magalu(conta: string): Promise<Pendente[]> {
  const con = await mg.conectar(conta);
  const saida: Pendente[] = [];
  for (let off = 0; off < 1000; off += 50) {
    const r = await mg.chamar(con, "GET", "/seller/v1/deliveries", { status: "approved", _limit: 50, _offset: off });
    const lista: any[] = r.results ?? r.data ?? [];
    for (const d of lista) {
      if (d.shipping?.provider?.extras?.is_fulfillment) continue;
      saida.push({
        canal: "Magalu", conta,
        pedido: String(d.order?.code ?? String(d.code ?? "").replace(/^LU-/, "").replace(/-\d+$/, "")),
        itens: juntarItens((d.items ?? []).flatMap((i: any) => Array(Number(i.quantity ?? 1)).fill(i.info?.sku ?? i.sku?.code ?? i.sku))),
        prazo: d.shipping?.handling_time?.limit_date ?? undefined,
      });
    }
    if (lista.length < 50) break;
  }
  return saida;
}

// ───────── Mercado Livre ─────────
async function mercadoLivre(conta: string): Promise<Pendente[]> {
  const con = await ml.conectar(conta);
  const uid = String(con.token.user_id);
  const desde = new Date(Date.now() - 10 * 864e5).toISOString().replace("Z", "-00:00");
  const envios = new Map<string, { pedido: string; skus: string[] }>();
  for (let off = 0; off < 1000; off += 50) {
    const r = await ml.chamar(con, "GET", "/orders/search", { seller: uid, "order.status": "paid", "order.date_created.from": desde, sort: "date_desc", limit: 50, offset: off });
    const ords: any[] = r.results ?? [];
    for (const o of ords) {
      const sid = o.shipping?.id;
      if (!sid || (o.tags ?? []).includes("delivered")) continue;
      const e = envios.get(String(sid)) ?? { pedido: String(o.pack_id ?? o.id), skus: [] };
      for (const i of o.order_items ?? []) e.skus.push(...Array(Number(i.quantity ?? 1)).fill(i.item?.seller_sku ?? i.item?.seller_custom_field ?? i.item?.id));
      envios.set(String(sid), e);
    }
    if (ords.length < 50 || off + 50 >= Number(r.paging?.total ?? 0)) break;
  }
  const saida: Pendente[] = [];
  for (const [sid, e] of envios) {
    const s = await ml.chamar(con, "GET", `/shipments/${sid}`, {});
    if (s.logistic_type === "fulfillment" || s.substatus !== "invoice_pending") continue;
    const sla = await ml.chamar(con, "GET", `/shipments/${sid}/sla`, {}).catch(() => null);
    saida.push({ canal: "Mercado Livre", conta, pedido: e.pedido, itens: juntarItens(e.skus), prazo: sla?.expected_date ?? undefined });
  }
  return saida;
}

// ───────── Shopee ─────────
async function shopee(conta: string): Promise<Pendente[]> {
  const { cred, token } = await sp.conectar(conta);
  const ate = Math.floor(Date.now() / 1000), de = ate - 15 * 86400 + 60; // a Shopee aceita janela de até 15 dias
  const sns = new Set<string>();
  for (const status of ["READY_TO_SHIP", "PROCESSED"]) {
    let cursor = "";
    for (let pg = 0; pg < 20; pg++) {
      const r = await sp.chamar(cred, token, "GET", "/api/v2/order/get_order_list",
        { time_range_field: "create_time", time_from: String(de), time_to: String(ate), page_size: "100", order_status: status, cursor });
      for (const o of r.order_list ?? []) sns.add(String(o.order_sn));
      if (!r.more) break;
      cursor = r.next_cursor;
    }
  }
  const lista = [...sns], saida: Pendente[] = [];
  for (let k = 0; k < lista.length; k += 50) {
    const d = await sp.chamar(cred, token, "GET", "/api/v2/order/get_order_detail",
      { order_sn_list: lista.slice(k, k + 50).join(","), response_optional_fields: "item_list,invoice_data" });
    for (const o of d.order_list ?? []) {
      if (String(o.invoice_data?.access_key ?? "").replace(/\D/g, "").length === 44) continue;
      saida.push({
        canal: "Shopee", conta, pedido: String(o.order_sn),
        itens: juntarItens((o.item_list ?? []).flatMap((i: any) => Array(Number(i.model_quantity_purchased ?? 1)).fill(i.model_sku || i.item_sku))),
        prazo: o.ship_by_date ? new Date(o.ship_by_date * 1000).toISOString() : undefined,
      });
    }
  }
  return saida;
}

// ───────── Dafiti ─────────
async function dafiti(conta: "A" | "C"): Promise<Pendente[]> {
  const pedidos = new Map<string, { skus: string[]; prazo?: string }>();
  for (const status of ["pending", "ready_to_ship"]) {
    for (let off = 0; off < 2000; off += 100) {
      const r: any = await daf(conta, "/v2/order-items", { query: { "status[]": [status], limit: 100, offset: off }, cru: true });
      const itens: any[] = r.items ?? r.data ?? (Array.isArray(r) ? r : []);
      for (const it of itens) {
        if (String(it.invoiceAccesskey ?? "").replace(/\D/g, "").length === 44) continue; // já tem nota
        const n = String(it.purchase?.orderNumber ?? it.orderId);
        const p = pedidos.get(n) ?? { skus: [] };
        p.skus.push(it.product?.sellerSku ?? "?");
        if (it.targetToShipAt && (!p.prazo || it.targetToShipAt < p.prazo)) p.prazo = it.targetToShipAt;
        pedidos.set(n, p);
      }
      if (itens.length < 100) break;
    }
  }
  return [...pedidos].map(([pedido, p]) => ({ canal: "Dafiti", conta, pedido, itens: juntarItens(p.skus), prazo: p.prazo }));
}

// ───────── TikTok ─────────
const NOME_TIKTOK: Record<string, string> = { A: "A", A2: "A Sandálias", C: "C", C2: "C2" };
async function tiktok(conta: string): Promise<Pendente[]> {
  const { cred, token, loja } = await tk.conectar(conta);
  const saida: Pendente[] = [];
  let pagina = "";
  for (let pg = 0; pg < 20; pg++) {
    const r = await tk.chamar(cred, token, "POST", "/order/202309/orders/search",
      { page_size: "50", shop_cipher: loja.cipher, ...(pagina ? { page_token: pagina } : {}) }, { order_status: "AWAITING_SHIPMENT" });
    for (const o of r.orders ?? []) {
      if (o.need_upload_invoice !== "NEED_INVOICE") continue;
      saida.push({
        canal: "TikTok", conta: NOME_TIKTOK[conta] ?? conta, pedido: String(o.id),
        itens: juntarItens((o.line_items ?? []).map((i: any) => i.seller_sku || i.sku_id)),
        prazo: o.rts_sla_time ? new Date(o.rts_sla_time * 1000).toISOString() : undefined,
      });
    }
    pagina = r.next_page_token ?? "";
    if (!pagina) break;
  }
  return saida;
}

const TAREFAS: { rotulo: string; ir: () => Promise<Pendente[]> }[] = [
  ...["A", "C"].map((c) => ({ rotulo: `Magalu ${c}`, ir: () => magalu(c) })),
  ...["A", "B"].map((c) => ({ rotulo: `Mercado Livre ${c}`, ir: () => mercadoLivre(c) })),
  ...["A", "B", "C"].map((c) => ({ rotulo: `Shopee ${c}`, ir: () => shopee(c) })),
  ...(["A", "C"] as const).map((c) => ({ rotulo: `Dafiti ${c}`, ir: () => dafiti(c) })),
  ...["A", "A2", "C", "C2"].map((c) => ({ rotulo: `TikTok ${NOME_TIKTOK[c]}`, ir: () => tiktok(c) })),
];

/** Lê todos os canais; um canal que falha não derruba os outros (vai para `falhas`). */
export async function coletar(): Promise<{ pendentes: Pendente[]; falhas: Falha[]; resumo: string[] }> {
  const pendentes: Pendente[] = [], falhas: Falha[] = [], resumo: string[] = [];
  for (const t of TAREFAS) {
    try {
      const ps = await t.ir();
      pendentes.push(...ps);
      resumo.push(`${t.rotulo}: ${ps.length}`);
    } catch (e) {
      falhas.push({ rotulo: t.rotulo, motivo: curto(e) });
      resumo.push(`${t.rotulo}: FALHOU`);
    }
  }
  return { pendentes, falhas, resumo };
}

async function mandar(texto: string): Promise<number> {
  const tokenBot = process.env.TELEGRAM_TOKEN ?? "";
  // um ou mais chats (os que deram /start no bot do vigia do chat), separados por vírgula
  const chats = (process.env.TELEGRAM_CHAT ?? "").split(",").map((c) => c.trim()).filter(Boolean);
  if (!tokenBot || !chats.length) { console.log("[Telegram não configurado neste computador: nada foi mandado]"); return 0; }
  let ok = 0;
  for (const chat_id of chats) {
    const r = await fetch(`https://api.telegram.org/bot${tokenBot}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id, text: texto, parse_mode: "HTML", disable_web_page_preview: true }), signal: AbortSignal.timeout(30_000),
    });
    const j: any = await r.json().catch(() => ({}));
    if (j.ok) ok++; else console.log(`[Telegram recusou para um dos chats: ${j.description ?? r.status}]`);
  }
  return ok;
}

if (import.meta.main) {
  const simular = process.argv.includes("--simular") || (process.platform === "win32" && !process.argv.includes("--mandar"));
  const agora = new Date();
  const { pendentes, falhas, resumo } = await coletar();
  const r = classificar(pendentes, agora);
  console.log(`${new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(agora)} | sem nota: vencidos ${r.vencidos.length} · hoje ${r.hoje.length} · amanhã ${r.amanha.length} · depois ${r.depois}`);
  console.log(`  ${resumo.join(" | ")}`);
  for (const f of falhas) console.error(`${agora.toISOString()} ${f.rotulo}: ${f.motivo}`);
  const texto = mensagem(r, falhas, agora);
  if (!texto) console.log("nada vencido nem vencendo hoje, e todos os canais lidos: nenhuma mensagem");
  else if (simular) console.log(`--- simulação, nada foi mandado ---\n${texto}`);
  else console.log(`mandado para ${await mandar(texto)} chat(s)`);
}
