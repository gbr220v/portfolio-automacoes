// Coletor do Mercado Livre (A, B): cada pedido com a taxa real do pagamento no Mercado Pago. Só leitura.
//
// Fontes (documentação da API do canal, "Taxa real por pedido"):
//   GET /orders/search          pedidos do dia (todos os status)
//   GET mercadopago /v1/payments/{id}   charges_details: o que sai da loja (accounts.from = "collector"), menos o estornado
//   GET /shipments/{id}         logistic_type "fulfillment" = FULL; shipping_option.cost = o frete que o comprador paga
//   GET mercadopago /v1/payments/search?order.id={id do ENVIO}   o frete do comprador quando vem num pagamento à parte
// Repasse = Σ pagamentos (valor − estornado − cobranças da loja). No pedido sem estorno, bate com o net_received_amount.
//
// Dois casos em que o pedido parece ter rendido menos do que rendeu (achados no cruzamento de 01/12/2026):
//   - extravio/roubo no Mercado Envios: o pagamento fica "refunded" com status_detail "bpp_covered" (refunds[].metadata.
//     coverage.flow "shipment_stale"). O ML devolve o dinheiro ao comprador por conta dele e NÃO estorna as taxas da
//     loja: a venda continua paga. Só "bpp_refunded" (devolução) tira o dinheiro da loja.
//   - frete do comprador pago à parte: pagamento com description "marketplace_shipment" e order.id = id do envio. Não
//     aparece em order.payments; a cobrança de frete da loja vem somada com ele (tabela do vendedor + parte do comprador).
import { chamar, conectar, type Conexao } from "../../../../compartilhado/canais/mercadolivre.ts";
import { diaBrasilia, r2, ratear, type ItemVendido } from "../tipos.ts";

const PARALELO = 5;
const MOVIMENTOU = new Set(["approved", "refunded", "charged_back", "in_mediation", "partially_refunded"]);

async function pagamentoMP(con: Conexao, id: number): Promise<any> {
  for (let t = 0; ; t++) {
    const r = await fetch(`https://api.mercadopago.com/v1/payments/${id}`, { headers: { authorization: `Bearer ${con.token.access_token}` } });
    if ((r.status === 429 || r.status >= 500) && t < 5) { await Bun.sleep(2000 * (t + 1)); continue; }
    if (!r.ok) throw new Error(`Mercado Pago ${id} recusado (${r.status}): ${await r.text()}`);
    return r.json();
  }
}

/** Pagamentos do Mercado Pago ligados ao ENVIO (o frete que o comprador pagou à parte). */
async function pagamentosDoEnvio(con: Conexao, envio: number | string): Promise<any[]> {
  for (let t = 0; ; t++) {
    const r = await fetch(`https://api.mercadopago.com/v1/payments/search?order.id=${envio}`, { headers: { authorization: `Bearer ${con.token.access_token}` } });
    if ((r.status === 429 || r.status >= 500) && t < 5) { await Bun.sleep(2000 * (t + 1)); continue; }
    if (!r.ok) throw new Error(`Mercado Pago, busca do envio ${envio} recusada (${r.status}): ${await r.text()}`);
    return ((await r.json()) as any).results ?? [];
  }
}

function classe(nome: string): "descontoLoja" | "comissao" | "tarifa" | "frete" | "outras" {
  if (nome === "ml_sale_fee") return "comissao";
  if (nome.startsWith("mp_")) return "tarifa";
  if (nome.startsWith("shp_")) return "frete";
  if (nome === "coupon_fee") return "descontoLoja";
  return "outras";
}

async function itensDoPedido(con: Conexao, o: any): Promise<ItemVendido[]> {
  const soma = { descontoLoja: 0, comissao: 0, tarifa: 0, frete: 0, outras: 0 };
  const detalhe: Record<string, number> = {};
  let repasse = 0, freteComprador = 0, estornado = 0, liberado = true, algumPago = false, coberto = false;
  for (const p of o.payments ?? []) {
    if (!MOVIMENTOU.has(p.status)) continue;
    const mp = await pagamentoMP(con, p.id);
    algumPago = true;
    // extravio/roubo coberto pelo ML: o estorno ao comprador não sai da loja
    if (mp.status_detail === "bpp_covered") coberto = true;
    const est = mp.status_detail === "bpp_covered" ? 0 : mp.transaction_amount_refunded ?? 0;
    estornado += est;
    let cobrado = 0, recebido = 0, cobrancaEstornada = false;
    for (const c of mp.charges_details ?? []) {
      if (c.amounts?.refunded) cobrancaEstornada = true;
      const v = r2((c.amounts?.original ?? 0) - (c.amounts?.refunded ?? 0));
      if (!v) continue;
      if (c.accounts?.from === "collector") {
        soma[classe(c.name)] += v;
        detalhe[c.name] = r2((detalhe[c.name] ?? 0) + v);
        cobrado += v;
      } else if (c.accounts?.to === "collector") {
        // entra para a loja: financing_transfer = juros pagos pelo comprador, que saem de novo no financing_fee
        soma.outras -= v;
        detalhe[c.name] = r2((detalhe[c.name] ?? 0) - v);
        recebido += v;
      }
    }
    // o frete pago pelo comprador vem à parte do transaction_amount, entra no depósito e sai na cobrança de frete
    const frComp = mp.shipping_amount ?? 0;
    const doPagamento = r2(mp.transaction_amount + frComp - est - cobrado + recebido);
    // conferência com o líquido que o próprio Mercado Pago informa. Não vale com estorno: o net_received_amount é o
    // do dia do pagamento e não muda quando o ML devolve o frete ou o comprador recebe o dinheiro de volta
    const net = mp.transaction_details?.net_received_amount;
    if (!est && !cobrancaEstornada && typeof net === "number" && Math.abs(doPagamento - net) > 0.01)
      detalhe.diferenca_mp = r2((detalhe.diferenca_mp ?? 0) + net - doPagamento);
    repasse += doPagamento;
    freteComprador += frComp;
    if (mp.money_release_status !== "released") liberado = false;
  }

  let modalidade = "";
  if (o.shipping?.id) {
    const sh = await chamar(con, "GET", `/shipments/${o.shipping.id}`).catch(() => null);
    if (sh?.logistic_type === "fulfillment") modalidade = "FULL";
    // o comprador pagava frete, ele não veio no pagamento do pedido e a loja foi cobrada do frete: procura o pagamento
    // à parte. No pack (vários pedidos, um envio) a cobrança de frete cai num pedido só, e é nele que o frete entra
    if ((sh?.shipping_option?.cost ?? 0) > 0 && !freteComprador && soma.frete > 0)
      for (const p of await pagamentosDoEnvio(con, o.shipping.id)) {
        if (!MOVIMENTOU.has(p.status)) continue;
        const v = r2(p.transaction_amount - (p.transaction_amount_refunded ?? 0));
        repasse += v;
        freteComprador += v;
        const net = p.transaction_details?.net_received_amount;
        if (!p.transaction_amount_refunded && typeof net === "number" && Math.abs(v - net) > 0.01)
          detalhe.diferenca_mp = r2((detalhe.diferenca_mp ?? 0) + net - v);
        if (p.money_release_status !== "released") liberado = false;
      }
  }
  if (freteComprador) { soma.frete -= freteComprador; detalhe.frete_pago_pelo_comprador = r2(-freteComprador); }

  const itens = o.order_items ?? [];
  const brutos = itens.map((it: any) => r2(it.unit_price * it.quantity));
  const bruto = r2(brutos.reduce((a: number, b: number) => a + b, 0));
  repasse = r2(repasse);
  // o que o pagamento não explica: estorno/cancelamento (o comprador recebeu de volta) ou diferença a investigar
  const resto = r2(bruto - soma.descontoLoja - soma.comissao - soma.tarifa - soma.frete - soma.outras - repasse);
  if (resto) {
    const nome = estornado || !algumPago || o.status === "cancelled" ? "nao_recebido" : "diferenca";
    soma.outras += resto;
    detalhe[nome] = resto;
  }

  // coberto pelo ML e sem nenhum estorno que saia da loja: o pedido está "cancelled", mas a venda foi paga
  const pagoPorCobertura = coberto && estornado < 0.01;
  const status: ItemVendido["status"] = pagoPorCobertura ? "pago"
    : o.status === "cancelled" || !algumPago ? "cancelado" : estornado >= bruto - 0.01 ? (o.tags?.includes("delivered") ? "devolvido" : "cancelado") : "pago";

  const partes = Object.fromEntries(Object.entries(soma).map(([k, v]) => [k, ratear(r2(v), brutos)]));
  const repasses = ratear(repasse, brutos);
  return itens.map((it: any, n: number) => ({
    canal: "ML", conta: con.conta, modalidade, pedido: String(o.id), linha: `${it.item.id}|${it.item.variation_id ?? ""}`,
    data: o.date_created, status, statusCanal: pagoPorCobertura ? `${o.status} bpp_covered` : o.status, sku: it.item.seller_sku ?? "", titulo: it.item.title ?? "",
    anuncio: it.item.id, quantidade: it.quantity, bruto: brutos[n],
    descontoLoja: partes.descontoLoja[n], comissao: partes.comissao[n], tarifa: partes.tarifa[n], frete: partes.frete[n],
    outras: partes.outras[n], repasse: repasses[n], liquidado: algumPago && liberado,
    detalhe: itens.length === 1 ? detalhe : Object.fromEntries(Object.entries(detalhe).map(([k, v]) => [k, ratear(v, brutos)[n]])),
  }));
}

/** Pedidos criados entre `desde` e `ate` (AAAA-MM-DD, inclusive, horário de Brasília). */
export async function coletar(conta: string, desde: string, ate: string): Promise<ItemVendido[]> {
  const con = await conectar(conta);
  // o filtro de data do ML não respeita o fuso pedido: um pedido das 23h57 (-04:00) veio nos dois dias. Por isso a busca
  // começa um dia antes, o pedido repetido sai pelo id e fica só o que é do período no horário de Brasília
  const porId = new Map<string, any>();
  const inicio = new Date(`${desde}T12:00:00-03:00`);
  inicio.setUTCDate(inicio.getUTCDate() - 1);
  for (let d = inicio; d <= new Date(`${ate}T12:00:00-03:00`); d.setUTCDate(d.getUTCDate() + 1)) {
    const dia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
    for (let offset = 0; ; offset += 50) {
      const r = await chamar(con, "GET", "/orders/search", {
        seller: con.token.user_id, sort: "date_asc", limit: 50, offset,
        "order.date_created.from": `${dia}T00:00:00.000-03:00`, "order.date_created.to": `${dia}T23:59:59.999-03:00`,
      });
      for (const o of r.results) porId.set(String(o.id), o);
      if (offset + 50 >= r.paging.total) break;
    }
  }
  const pedidos = [...porId.values()].filter((o) => { const dia = diaBrasilia(o.date_created); return dia >= desde && dia <= ate; });
  const saida: ItemVendido[] = [];
  for (let i = 0; i < pedidos.length; i += PARALELO)
    for (const lote of await Promise.all(pedidos.slice(i, i + PARALELO).map((o) => itensDoPedido(con, o)))) saida.push(...lote);
  return saida;
}
