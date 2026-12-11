// Coletor da Shopee (A, B, C): cada pedido com a taxa real do extrato (escrow) da Shopee. Só leitura.
//
// Fontes (documentação da API do canal, "Taxa real por pedido"):
//   GET /api/v2/order/get_order_list        pedidos criados no dia (todos os status)
//   GET /api/v2/order/get_order_detail      status, data e fulfillment_flag (FULL), até 50 por chamada
//   GET /api/v2/payment/get_escrow_detail   o extrato do pedido (order_income). O _batch NÃO traz order_adjustment
//                                           nem escrow_amount_after_adjustment: devolução depois da liberação some
//   GET /api/v2/payment/get_escrow_list     pedidos com o valor já liberado (payout_amount), janelas de 14 dias
//   GET /api/v2/returns/get_return_list     devoluções; ACCEPTED = reembolso aprovado
// Repasse = escrow_amount_after_adjustment, o líquido final que a Shopee informa. As taxas entram BRUTAS
// (commission_fee, service_fee): no Brasil o desconto PIX e o cupom da Shopee saem da loja e voltam do mesmo tamanho
// como abatimento dessas taxas (seller_product_rebate); com as brutas a conta fecha com o escrow ao centavo.
import { chamar, conectar } from "../../../../compartilhado/canais/shopee.ts";
import { r2, ratear, type ItemVendido } from "../tipos.ts";

const PARALELO = 5;
type Con = Awaited<ReturnType<typeof conectar>>;
type Classe = "descontoLoja" | "comissao" | "tarifa" | "frete" | "outras";

// Campos do order_income que entram na conta do escrow: +1 sai da loja, −1 entra. Os de imposto/região que não
// valem para o Brasil ficam na lista para, se um dia vierem, caírem em `outras` com o nome em vez de virar diferença.
const CAMPOS: [string, Classe, 1 | -1][] = [
  ["voucher_from_seller", "descontoLoja", 1], // cupom da loja
  ["seller_coin_cash_back", "descontoLoja", 1], // moedas bancadas pela loja
  ["trade_in_bonus_by_seller", "descontoLoja", 1],
  ["commission_fee", "comissao", 1], // 12,6% sobre o preço menos o cupom da loja (nov/2026)
  ["service_fee", "tarifa", 1], // 1,4% + 5% + R$ 20 por unidade (R$ 26 acima de ~R$ 200) — sem a parte de afiliado
  ["seller_transaction_fee", "tarifa", 1],
  ["seller_order_processing_fee", "tarifa", 1],
  ["shipping_seller_protection_fee_amount", "tarifa", 1], // seguro do envio, R$ 0,49 por pedido
  ["delivery_seller_protection_fee_premium_amount", "tarifa", 1],
  ["actual_shipping_fee", "frete", 1], // frete da transportadora...
  ["buyer_paid_shipping_fee", "frete", -1], // ...pago pelo comprador...
  ["shopee_shipping_rebate", "frete", -1], // ...ou subsidiado pela Shopee
  ["shipping_fee_discount_from_3pl", "frete", -1],
  ["reverse_shipping_fee", "frete", 1], // frete da devolução
  ["final_return_to_seller_shipping_fee", "frete", 1], // frete da volta na entrega que falhou
  ["rsf_seller_protection_fee_claim_amount", "frete", -1],
  ["shipping_fee_sst", "frete", 1],
  ["reverse_shipping_fee_sst", "frete", 1],
  ["order_ams_commission_fee", "outras", 1], // comissão do afiliado
  ["campaign_fee", "outras", 1],
  ["pay_per_sale", "outras", 1],
  ["ads_escrow_top_up_fee_or_technical_support_fee", "outras", 1],
  ["sspl_fee", "outras", 1],
  ["fbs_fee", "outras", 1],
  ["buyer_paid_packaging_fee", "outras", -1],
  ["final_escrow_product_gst", "outras", 1],
  ["escrow_tax", "outras", 1],
  ["sales_tax_on_lvg", "outras", 1],
  ["withholding_tax", "outras", 1],
  ["withholding_vat_tax", "outras", 1],
  ["withholding_pit_tax", "outras", 1],
  ["withholding_cit_tax", "outras", 1],
  ["overseas_return_service_fee", "outras", 1],
  ["vat_on_imported_goods", "outras", 1],
  ["th_import_duty", "outras", 1],
];
// o mesmo valor por item, quando a Shopee dá (usado se a soma dos itens bater com o do pedido)
const POR_ITEM: Record<string, string> = {
  voucher_from_seller: "discount_from_voucher_seller",
  order_ams_commission_fee: "ams_commission_fee",
  seller_order_processing_fee: "seller_order_processing_fee",
};
const DEVOLUCAO_ENCERRADA = new Set(["CANCELLED", "CLOSED"]); // sem reembolso
const NAO_PAGO = new Set(["UNPAID"]);

async function api(con: Con, caminho: string, q: Record<string, string>): Promise<any> {
  for (let t = 0; ; t++) {
    try {
      return await chamar(con.cred, con.token, "GET", caminho, q);
    } catch (e: any) {
      const m = String(e?.message ?? e);
      // 8300017 (sem mensagem) veio uma vez no get_escrow_detail da conta A na rotina de 24/11/2026 e passou ao repetir
      if (/too_many|429|rate.?limit|HTTP 5\d\d|system_error|server_busy|inner_error|8300017/i.test(m) && t < 6) {
        await Bun.sleep(2000 * (t + 1));
        continue;
      }
      throw e; // token inválido etc.: para aqui
    }
  }
}

async function emLotes<T, R>(lista: T[], f: (x: T) => Promise<R>): Promise<R[]> {
  const saida: R[] = [];
  for (let i = 0; i < lista.length; i += PARALELO) saida.push(...(await Promise.all(lista.slice(i, i + PARALELO).map(f))));
  return saida;
}

const unix = (dia: string, hora: string) => Math.floor(new Date(`${dia}T${hora}-03:00`).getTime() / 1000);
const isoBrasilia = (s: number) => new Date((s - 3 * 3600) * 1000).toISOString().replace(/\.\d{3}Z$/, "-03:00");
const slug = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Janelas [de, ate] de até `dias` dias, de `inicio` até agora (unix). */
function janelas(inicio: number, dias: number): [number, number][] {
  const agora = Math.floor(Date.now() / 1000), saida: [number, number][] = [];
  for (let de = inicio; de < agora; de += dias * 86400) saida.push([de, Math.min(de + dias * 86400 - 1, agora)]);
  return saida;
}

type Conferencia = { pedidos: number; centavo: number; naoPago: number; difs: string[] };

function itensDoPedido(conta: string, d: any, e: any, liberado: any, devolucoes: any[], conf: Conferencia): ItemVendido[] {
  const o = e.order_income;
  if (!o) throw new Error(`Shopee ${conta} ${d.order_sn}: extrato sem order_income`);
  const v = (k: string) => Number(o[k] ?? 0);
  const itens: any[] = o.items ?? [];
  if (!itens.length) throw new Error(`Shopee ${conta} ${d.order_sn}: extrato sem itens`);

  // bruto = preço depois da promoção da loja (discounted_price, subtotal da linha), sem o frete do comprador
  let brutos = itens.map((i) => r2(i.discounted_price ?? 0));
  const brutoPedido = r2(v("original_cost_of_goods_sold") || brutos.reduce((a, b) => a + b, 0));
  if (Math.abs(brutos.reduce((a, b) => a + b, 0) - brutoPedido) > 0.005) brutos = ratear(brutoPedido, brutos); // combo/bundle

  // cada valor que sai da loja, com o nome da Shopee, dividido por linha
  const partes: Record<string, { classe: Classe; valores: number[] }> = {};
  const por = (nome: string, classe: Classe, total: number, porItem?: number[]) => {
    total = r2(total);
    if (!total) return;
    // valor negativo é rateado pelo módulo: assim frete e subsídio do mesmo pedido arredondam igual e se anulam na linha
    const valores = porItem && Math.abs(porItem.reduce((a, b) => a + b, 0) - total) <= 0.005 ? porItem.map(r2)
      : total < 0 ? ratear(-total, brutos).map((x) => -x) : ratear(total, brutos);
    partes[nome] = { classe, valores };
  };

  const st = d.order_status;
  const naoPago = NAO_PAGO.has(st);
  const alvo = r2(o.escrow_amount_after_adjustment ?? v("escrow_amount") + (o.order_adjustment ?? []).reduce((a: number, x: any) => a + x.amount, 0));
  if (naoPago) {
    // ainda não pago: o extrato é só previsão. Como no ML, sem pagamento não há repasse
    por("nao_recebido", "outras", brutoPedido);
    conf.naoPago++;
  } else {
    // a parte de afiliado da taxa de serviço vai junto com a comissão do afiliado
    const afiliado = r2((o.net_service_fee_info_list ?? []).filter((x: any) => /afiliad/i.test(x.rule_display_name ?? "")).reduce((a: number, x: any) => a + (x.fee_amount ?? 0), 0));
    for (const [campo, classe, sinal] of CAMPOS) {
      let total = sinal * v(campo);
      if (campo === "service_fee" && afiliado) { total -= afiliado; por("service_fee_afiliados", "outras", afiliado); }
      const k = POR_ITEM[campo];
      por(campo, classe, total, k && sinal === 1 ? itens.map((i) => Number(i[k] ?? 0)) : undefined);
    }
    // cancelado ou devolvido antes da liberação: seller_return_refund (negativo) é o que voltou ao comprador
    por("nao_recebido", "outras", -v("seller_return_refund"));
    // devolução depois da liberação: ajuste no extrato ("Ajuste após reembolso aprovado")
    const ajustes: Record<string, number> = {};
    for (const a of o.order_adjustment ?? []) {
      const nome = `ajuste_${slug(a.adjustment_reason || "sem motivo").replace(/^ajuste_/, "")}`; // ajuste_apos_reembolso_aprovado
      ajustes[nome] = (ajustes[nome] ?? 0) - a.amount;
    }
    for (const [nome, valor] of Object.entries(ajustes)) por(nome, "outras", valor);
    // conferência com o líquido que a própria Shopee informa
    const custos = Object.values(partes).reduce((a, p) => a + p.valores.reduce((x, y) => x + y, 0), 0);
    const dif = r2(brutoPedido - custos - alvo);
    conf.pedidos++;
    if (Math.abs(dif) > 0.005) {
      por("diferenca", "outras", dif);
      conf.difs.push(`${d.order_sn} ${dif}`);
    } else conf.centavo++;
  }
  const repasse = naoPago ? 0 : alvo;

  // devoluções: ACCEPTED = reembolso aprovado; aberta = ainda pode mudar o valor
  const aceitas = devolucoes.filter((r) => r.status === "ACCEPTED");
  const refletida = v("seller_return_refund") < 0 || (o.order_adjustment ?? []).some((a: any) => a.amount < 0);
  const devolucaoPendente = devolucoes.some((r) => !DEVOLUCAO_ENCERRADA.has(r.status) && r.status !== "ACCEPTED") || (aceitas.length > 0 && !refletida);
  const devolvidas = new Map<string, number>();
  for (const r of aceitas) for (const i of r.item ?? []) devolvidas.set(`${i.item_id}|${i.model_id}`, (devolvidas.get(`${i.item_id}|${i.model_id}`) ?? 0) + (i.amount ?? 0));

  const detalheInfo: Record<string, number> = {};
  if (liberado && Math.abs(liberado.payout_amount - v("escrow_amount")) > 0.005) {
    // o liberado deveria ser o escrow_amount (o ajuste vem depois, em separado)
    detalheInfo.diferenca_liberado = r2(liberado.payout_amount - v("escrow_amount"));
    console.warn(`  Shopee ${conta} ${d.order_sn}: liberado ${liberado.payout_amount} ≠ escrow ${v("escrow_amount")}`);
  }
  const liquidado = !!liberado && !naoPago && st !== "CANCELLED" && !devolucaoPendente;
  const modalidade = d.fulfillment_flag === "fulfilled_by_shopee" ? "FULL" : "";

  const vistos = new Map<string, number>();
  let repassado = 0;
  return itens.map((it, n): ItemVendido => {
    const soma = { descontoLoja: 0, comissao: 0, tarifa: 0, frete: 0, outras: 0 };
    const detalhe: Record<string, number> = {};
    for (const [nome, p] of Object.entries(partes)) {
      if (!p.valores[n]) continue;
      soma[p.classe] = r2(soma[p.classe] + p.valores[n]);
      detalhe[nome] = p.valores[n];
    }
    Object.assign(detalhe, detalheInfo);
    const chave = `${it.item_id}|${it.model_id ?? ""}`;
    const rep = (vistos.get(chave) ?? 0) + 1;
    vistos.set(chave, rep);
    const qtd = Number(it.quantity_purchased ?? 1);
    const status: ItemVendido["status"] =
      naoPago || st === "CANCELLED" ? "cancelado" : (devolvidas.get(chave) ?? 0) >= qtd ? "devolvido" : "pago";
    const bruto = brutos[n];
    // a última linha leva o arredondamento: o repasse do pedido inteiro é exatamente o da Shopee
    const daLinha = n < itens.length - 1 ? r2(bruto - soma.descontoLoja - soma.comissao - soma.tarifa - soma.frete - soma.outras) : r2(repasse - repassado);
    repassado = r2(repassado + daLinha);
    return {
      canal: "SHOPEE", conta, modalidade, pedido: d.order_sn, linha: rep > 1 ? `${chave}|${rep}` : chave,
      data: isoBrasilia(d.create_time), status, statusCanal: st, sku: it.model_sku || it.item_sku || "",
      titulo: it.item_name ?? "", anuncio: String(it.item_id), quantidade: qtd, bruto, ...soma,
      repasse: daLinha, liquidado, detalhe,
    };
  });
}

/** Pedidos criados entre `desde` e `ate` (AAAA-MM-DD, inclusive, horário de Brasília). */
export async function coletar(conta: string, desde: string, ate: string): Promise<ItemVendido[]> {
  conta = conta.toUpperCase();
  const con = await conectar(conta);

  const lista: string[] = [];
  for (let d = new Date(`${desde}T12:00:00-03:00`); d <= new Date(`${ate}T12:00:00-03:00`); d.setUTCDate(d.getUTCDate() + 1)) {
    const dia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
    for (let cursor = ""; ; ) {
      const r = await api(con, "/api/v2/order/get_order_list", {
        time_range_field: "create_time", time_from: String(unix(dia, "00:00:00")), time_to: String(unix(dia, "23:59:59")),
        page_size: "100", cursor,
      });
      lista.push(...(r.order_list ?? []).map((o: any) => o.order_sn));
      if (!r.more) break;
      cursor = r.next_cursor;
    }
  }
  const sns = [...new Set(lista)];

  const blocos: string[][] = [];
  for (let i = 0; i < sns.length; i += 50) blocos.push(sns.slice(i, i + 50));
  const detalhes = new Map<string, any>();
  for (const r of await emLotes(blocos, (b) => api(con, "/api/v2/order/get_order_detail", {
    order_sn_list: b.join(","), response_optional_fields: "item_list,pay_time,fulfillment_flag,order_status",
  }))) for (const o of r.order_list ?? []) detalhes.set(o.order_sn, o);

  const extratos = new Map<string, any>();
  for (const e of await emLotes(sns, (sn) => api(con, "/api/v2/payment/get_escrow_detail", { order_sn: sn }))) {
    delete e.buyer_user_name; // não guarda dado do comprador
    extratos.set(e.order_sn, e);
  }

  // valores já liberados e devoluções: tudo o que aconteceu de `desde` até hoje
  const inicio = unix(desde, "00:00:00");
  const liberados = new Map<string, any>();
  for (const [de, ate_] of janelas(inicio, 14))
    for (let p = 1; ; p++) {
      const r = await api(con, "/api/v2/payment/get_escrow_list", { release_time_from: String(de), release_time_to: String(ate_), page_size: "100", page_no: String(p) });
      for (const l of r.escrow_list ?? []) liberados.set(l.order_sn, l);
      if (!r.more) break;
    }
  const devolucoes = new Map<string, any[]>();
  for (const [de, ate_] of janelas(inicio, 14))
    for (let p = 0; ; p++) {
      const r = await api(con, "/api/v2/returns/get_return_list", { page_no: String(p), page_size: "50", create_time_from: String(de), create_time_to: String(ate_) });
      for (const d of r.return ?? []) devolucoes.set(d.order_sn, [...(devolucoes.get(d.order_sn) ?? []), d]);
      if (!r.more) break;
    }

  const conf: Conferencia = { pedidos: 0, centavo: 0, naoPago: 0, difs: [] };
  const saida: ItemVendido[] = [];
  for (const sn of sns) {
    const d = detalhes.get(sn), e = extratos.get(sn);
    if (!d || !e) throw new Error(`Shopee ${conta} ${sn}: sem ${!d ? "detalhe do pedido" : "extrato (escrow)"}`);
    saida.push(...itensDoPedido(conta, d, e, liberados.get(sn), devolucoes.get(sn) ?? [], conf));
  }
  saida.sort((a, b) => a.data.localeCompare(b.data));
  console.log(`  conferência com o escrow da Shopee: ${conf.centavo} de ${conf.pedidos} pedidos ao centavo` +
    (conf.naoPago ? ` | ${conf.naoPago} ainda não pagos (sem repasse)` : "") +
    (conf.difs.length ? ` | DIFERENÇA em ${conf.difs.length}: ${conf.difs.slice(0, 10).join(", ")}` : ""));
  return saida;
}
