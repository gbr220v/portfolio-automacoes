// Coletor da Amazon (A): cada pedido com o valor real que a Amazon lançou na conta. Só leitura.
//
// Fontes (documentação da API do canal, "Taxa real por pedido"):
//   GET /orders/v0/orders                    pedidos criados no período (todos os status)
//   GET /orders/v0/orders/{id}/orderItems    linhas: OrderItemId, ASIN, SKU, título, preço (para o previsto)
//   GET /finances/2024-06-19/transactions    lançamentos por pedido, INCLUSIVE os diferidos (DD7 = 7 dias depois da
//                                            entrega), que o /finances/v0 ainda não mostra. Cada lançamento traz
//                                            totalAmount e breakdowns (Commission, AmazonForAllFee, MFNPostageFee...)
// Repasse = Σ totalAmount dos lançamentos RELEASED + DEFERRED do pedido. O DEFERRED_RELEASED fica de fora: é o mesmo
// valor do RELEASED que o liberou (ligados por DEFERRED_TRANSACTION_ID / RELEASE_TRANSACTION_ID).
// Conferido em 24/11/2026: a soma RELEASED bate ao centavo com a soma dos eventos do /finances/v0 nos 80 pedidos de
// 01/09 a 24/11.
//
// Onde cai cada coisa:
//   bruto        OurPricePrincipal (preço do item, já com o preço promocional do anúncio)
//   descontoLoja promoção da Amazon bancada pela loja (breakdown com "Promotion"/"Discount" no nome)
//   comissao     Commission (14%), ShippingHB (comissão sobre o frete), GiftwrapCommission
//   tarifa       AmazonForAllFee (1,5% até 02/11/2026, 2,5% a partir de 05/11, sobre item + frete do comprador)
//   frete        MFNPostageFee (etiqueta do Envios/Easy Ship, por faixa de preço) + MFNShippingChargeback (o frete que o
//                comprador pagou e a Amazon recolhe de volta) − ShippingPrincipal (esse mesmo frete, que entra na venda).
//                Taxas do FBA, se um dia houver, também vão aqui
//   outras       RefundCommission (taxa de reembolso), nao_recebido (preço devolvido ao comprador) e o que for novo
// Não entram (não são por venda): ProductAdsPayment (ADS, mensal), Subscription (mensalidade), DebtRecovery, Transfer.
//
// Pedido ainda sem lançamento de venda (não enviado ou enviado há menos de ~48 h): previsto, `liquidado=false` e
// `detalhe.previsto = 1`, com as taxas do pedido mais recente já lançado e a etiqueta do pedido de preço mais próximo.
import { chamar, MARKETPLACE } from "../../../../compartilhado/canais/amazon.ts";
import { diaBrasilia, r2, ratear, type ItemVendido } from "../tipos.ts";

const PARALELO = 5;
const DIA = 864e5;

/** Ritmo da SP-API (cada operação tem o seu): fichas que voltam a `porSegundo`, até `rajada`. */
function ritmo(porSegundo: number, rajada: number) {
  let fichas = rajada, ultimo = Date.now();
  return async () => {
    for (;;) {
      const agora = Date.now();
      fichas = Math.min(rajada, fichas + ((agora - ultimo) / 1000) * porSegundo);
      ultimo = agora;
      if (fichas >= 1) { fichas--; return; }
      await Bun.sleep(Math.ceil(((1 - fichas) / porSegundo) * 1000));
    }
  };
}
// getOrders 0,0167/s rajada 20; getOrderItems 0,5/s rajada 30; listTransactions 0,5/s rajada 10 (usamos menos)
const vezPedidos = ritmo(1 / 60, 5), vezItens = ritmo(0.5, 10), vezFinancas = ritmo(0.5, 5);

const valor = (x: any) => Number(x?.Amount ?? x?.currencyAmount ?? 0);
const idDe = (ids: any[] | undefined, nome: string) => ids?.find((r: any) => r.relatedIdentifierName === nome)?.relatedIdentifierValue;

async function pedidosCriados(desde: string, ate: string): Promise<any[]> {
  const fim = Math.min(new Date(`${ate}T23:59:59.999-03:00`).getTime(), Date.now() - 3 * 60_000); // a API exige 2 min de folga
  const pedidos: any[] = [];
  let next: string | undefined;
  do {
    await vezPedidos();
    const q: Record<string, string | number> = next
      ? { MarketplaceIds: MARKETPLACE, NextToken: next }
      : { MarketplaceIds: MARKETPLACE, CreatedAfter: new Date(`${desde}T00:00:00-03:00`).toISOString(), CreatedBefore: new Date(fim).toISOString(), MaxResultsPerPage: 100 };
    const r = await chamar("GET", "/orders/v0/orders", q);
    pedidos.push(...(r.payload?.Orders ?? []));
    next = r.payload?.NextToken;
  } while (next);
  return pedidos.filter((p) => { const d = diaBrasilia(p.PurchaseDate); return d >= desde && d <= ate; });
}

async function itensDoPedido(id: string): Promise<any[]> {
  const itens: any[] = [];
  let next: string | undefined;
  do {
    await vezItens();
    const r = await chamar("GET", `/orders/v0/orders/${id}/orderItems`, next ? { NextToken: next } : {});
    itens.push(...(r.payload?.OrderItems ?? []));
    next = r.payload?.NextToken;
  } while (next);
  return itens;
}

/** Lançamentos postados de `desde` até agora, agrupados pelo pedido. A API devolve vazio se a janela passar de 180 dias. */
async function lancamentos(desde: number): Promise<Map<string, any[]>> {
  const porPedido = new Map<string, any[]>();
  const fim = Date.now() - 3 * 60_000;
  for (let ini = desde; ini < fim; ini += 179 * DIA) {
    let next: string | undefined;
    do {
      await vezFinancas();
      const q: Record<string, string> = { postedAfter: new Date(ini).toISOString(), postedBefore: new Date(Math.min(ini + 179 * DIA, fim)).toISOString(), marketplaceId: MARKETPLACE };
      if (next) q.nextToken = next;
      const r = await chamar("GET", "/finances/2024-06-19/transactions", q);
      for (const t of r.payload?.transactions ?? []) {
        const pedido = idDe(t.relatedIdentifiers, "ORDER_ID");
        if (pedido) porPedido.set(pedido, [...(porPedido.get(pedido) ?? []), t]);
      }
      next = r.payload?.nextToken;
    } while (next);
  }
  return porPedido;
}

/** Folhas da árvore de breakdowns. Base/Tax (o imposto dentro da taxa) não descem: o valor da taxa já inclui os dois. */
function folhas(bs: any[] | undefined): { nome: string; v: number }[] {
  return (bs ?? []).flatMap((b) => {
    const filhos = (b.breakdowns ?? []) as any[];
    if (!filhos.length || filhos.every((f) => f.breakdownType === "Base" || f.breakdownType === "Tax"))
      return [{ nome: b.breakdownType as string, v: valor(b.breakdownAmount) }];
    return folhas(filhos);
  });
}

type Campo = "descontoLoja" | "comissao" | "tarifa" | "frete" | "outras";
function classe(nome: string): Campo {
  if (nome === "RefundCommission") return "outras";
  if (/Commission$|^ShippingHB$/.test(nome)) return "comissao";
  if (/^AmazonForAllFee$|ClosingFee$/.test(nome)) return "tarifa";
  if (/^MFN(PostageFee|ShippingChargeback)$|^FBA|Fulfillment/.test(nome)) return "frete";
  if (/Promo|Discount/i.test(nome)) return /Ship/i.test(nome) ? "frete" : "descontoLoja";
  return "outras";
}

type Soma = Record<Campo | "bruto" | "repasse", number> & { detalhe: Record<string, number> };
const nova = (): Soma => ({ bruto: 0, descontoLoja: 0, comissao: 0, tarifa: 0, frete: 0, outras: 0, repasse: 0, detalhe: {} });
const anotar = (s: Soma, campo: Campo, nome: string, custo: number) => {
  s[campo] += custo;
  s.detalhe[nome] = r2((s.detalhe[nome] ?? 0) + custo);
};

/** Uma folha de lançamento na soma da linha (ou do pedido): custo positivo = sai da loja. */
function lancar(s: Soma, nome: string, v: number, venda: boolean) {
  if (nome === "OurPricePrincipal" || nome === "ProductCharges") {
    if (venda && v > 0) s.bruto += v;
    else anotar(s, "outras", "nao_recebido", -v); // preço devolvido ao comprador (reembolso)
  } else if (nome === "ShippingPrincipal" || nome === "Shipping") anotar(s, "frete", "frete_pago_pelo_comprador", -v);
  else anotar(s, classe(nome), nome, -v);
}

const conta_ = (ts: any[]) => ts.filter((t) => t.transactionStatus === "RELEASED" || t.transactionStatus === "DEFERRED");
const ehVenda = (t: any) => t.transactionType === "Shipment" && t.description === "Order Payment";

/** Taxas e etiquetas dos pedidos já lançados, para o previsto dos que ainda não foram. */
function referencias(porPedido: Map<string, any[]>) {
  let ultima = "", comissao = 0.14, afa = 0.025;
  const etiquetas: { unit: number; fee: number; quando: string }[] = [];
  for (const ts of porPedido.values()) {
    let principal = 0, qtd = 0, postagem = 0;
    for (const t of conta_(ts)) {
      for (const it of t.items ?? []) {
        const f = folhas(it.breakdowns);
        const pr = f.filter((x) => x.nome === "OurPricePrincipal").reduce((a, x) => a + x.v, 0);
        const fr = f.filter((x) => x.nome === "ShippingPrincipal").reduce((a, x) => a + x.v, 0);
        if (ehVenda(t)) { principal += pr; qtd += (it.contexts ?? []).find((c: any) => c.quantityShipped)?.quantityShipped ?? 0; }
        postagem -= f.filter((x) => x.nome === "MFNPostageFee").reduce((a, x) => a + x.v, 0);
        // a taxa vale pela data do envio: a do lançamento original (não a cópia liberada, que tem a data da liberação)
        if (ehVenda(t) && pr > 0 && !idDe(t.relatedIdentifiers, "DEFERRED_TRANSACTION_ID") && t.postedDate > ultima) {
          ultima = t.postedDate;
          comissao = Math.round((-f.filter((x) => x.nome === "Commission").reduce((a, x) => a + x.v, 0) / pr) * 1000) / 1000;
          afa = Math.round((-f.filter((x) => x.nome === "AmazonForAllFee").reduce((a, x) => a + x.v, 0) / (pr + fr)) * 1000) / 1000;
        }
      }
    }
    if (principal > 0 && qtd > 0 && postagem > 0) etiquetas.push({ unit: principal / qtd, fee: postagem / qtd, quando: ts[0]?.postedDate ?? "" });
  }
  const etiqueta = (unit: number) =>
    etiquetas.length
      ? etiquetas.sort((a, b) => Math.abs(a.unit - unit) - Math.abs(b.unit - unit) || b.quando.localeCompare(a.quando))[0].fee
      : 0;
  return { comissao, afa, etiqueta, temEtiqueta: etiquetas.length > 0 };
}

function montar(conta: string, p: any, itens: any[], ts: any[], ref: ReturnType<typeof referencias>): ItemVendido[] {
  const linhas = new Map<string, Soma>(itens.map((i) => [String(i.OrderItemId), nova()]));
  const pedido = nova(); // o que vem sem linha (etiqueta): dividido pelo bruto no fim
  const vendidas = new Set<string>();
  let diferido = false, temEtiqueta = false, difInterna = 0;
  for (const t of conta_(ts)) {
    if (t.transactionStatus === "DEFERRED") diferido = true;
    if (t.description === "MfnPostageFee") temEtiqueta = true;
    let somaItens = 0;
    for (const it of t.items ?? []) {
      const id = it.relatedIdentifiers?.find((r: any) => r.itemRelatedIdentifierName === "ORDER_ADJUSTMENT_ITEM_ID")?.itemRelatedIdentifierValue;
      const s = (id && linhas.get(String(id))) || pedido;
      if (id && ehVenda(t)) vendidas.add(String(id));
      const total = valor(it.totalAmount);
      const f = folhas(it.breakdowns);
      for (const x of f) lancar(s, x.nome, x.v, ehVenda(t));
      s.repasse += total;
      somaItens += total;
      // a soma das folhas tem de dar o total do item; se não der, a sobra vira diferença
      const sobra = r2(total - f.reduce((a, x) => a + x.v, 0));
      if (sobra) anotar(s, "outras", "diferenca", -sobra);
    }
    difInterna += r2(valor(t.totalAmount) - somaItens);
  }
  if (Math.abs(difInterna) > 0.005) { pedido.repasse += difInterna; anotar(pedido, "outras", "diferenca", -difInterna); }

  // linhas sem lançamento de venda: previsto (ou o valor que não entrou, se o pedido foi cancelado)
  const cancelado = p.OrderStatus === "Canceled" || p.OrderStatus === "Pending" || p.OrderStatus === "PendingAvailability";
  const previstas = new Set<string>();
  for (const i of itens) {
    const id = String(i.OrderItemId), s = linhas.get(id)!;
    if (vendidas.has(id)) continue;
    const bruto = valor(i.ItemPrice), promo = valor(i.PromotionDiscount), frComp = valor(i.ShippingPrice) - valor(i.ShippingDiscount);
    s.bruto += bruto;
    if (cancelado) { anotar(s, "outras", "nao_recebido", bruto); continue; }
    previstas.add(id);
    if (promo) anotar(s, "descontoLoja", "PromotionDiscount", promo);
    anotar(s, "comissao", "Commission", r2(ref.comissao * (bruto - promo)));
    anotar(s, "tarifa", "AmazonForAllFee", r2(ref.afa * (bruto - promo + frComp)));
    if (frComp) anotar(s, "frete", "frete_pago_pelo_comprador", -frComp);
    // etiqueta ainda não comprada: só no Envios/Easy Ship ("Std EZ"); no envio por conta própria a Amazon não cobra
    if (!temEtiqueta && (p.EasyShipShipmentStatus || /\bEZ\b/.test(p.ShipServiceLevel ?? ""))) {
      if (frComp) anotar(s, "frete", "MFNShippingChargeback", frComp);
      const q = Number(i.QuantityOrdered ?? 1) || 1;
      anotar(s, "frete", "MFNPostageFee", r2(ref.etiqueta(bruto / q) * q));
    }
    s.repasse = s.bruto - s.descontoLoja - s.comissao - s.tarifa - s.frete - s.outras;
  }

  const ids = itens.map((i) => String(i.OrderItemId));
  const brutos = ids.map((id) => r2(linhas.get(id)!.bruto));
  const partes = Object.fromEntries((["descontoLoja", "comissao", "tarifa", "frete", "outras", "repasse"] as const).map((k) => [k, ratear(r2(pedido[k]), brutos)]));
  const detPedido = Object.entries(pedido.detalhe).map(([k, v]) => [k, ratear(v, brutos)] as const);
  const brutoTotal = r2(brutos.reduce((a, b) => a + b, 0));
  const devolvido = r2(ids.reduce((a, id) => a + (linhas.get(id)!.detalhe.nao_recebido ?? 0), 0));
  const status: ItemVendido["status"] = cancelado
    ? "cancelado"
    : brutoTotal > 0 && devolvido >= brutoTotal - 0.01 ? (p.OrderStatus === "Shipped" ? "devolvido" : "cancelado") : "pago";

  return itens.map((i, n) => {
    const id = ids[n], s = linhas.get(id)!;
    const v: Record<Campo | "repasse", number> = {
      descontoLoja: r2(s.descontoLoja + partes.descontoLoja[n]), comissao: r2(s.comissao + partes.comissao[n]),
      tarifa: r2(s.tarifa + partes.tarifa[n]), frete: r2(s.frete + partes.frete[n]), outras: r2(s.outras + partes.outras[n]),
      repasse: r2(s.repasse + partes.repasse[n]),
    };
    const detalhe: Record<string, number> = { ...s.detalhe };
    for (const [k, rateado] of detPedido) detalhe[k] = r2((detalhe[k] ?? 0) + rateado[n]);
    // conferência da linha: o centavo do rateio entre linhas vira `arredondamento`; mais que isso, `diferenca`
    const resto = r2(brutos[n] - v.descontoLoja - v.comissao - v.tarifa - v.frete - v.outras - v.repasse);
    if (resto) {
      const nome = Math.abs(resto) <= 0.02 && ids.length > 1 ? "arredondamento" : "diferenca";
      v.outras = r2(v.outras + resto);
      detalhe[nome] = r2((detalhe[nome] ?? 0) + resto);
    }
    for (const k of Object.keys(detalhe)) if (!detalhe[k]) delete detalhe[k];
    if (previstas.has(id)) detalhe.previsto = 1;
    return {
      canal: "AMAZON", conta, modalidade: p.FulfillmentChannel === "AFN" ? "FULL" : "", pedido: p.AmazonOrderId, linha: id,
      data: p.PurchaseDate, status, statusCanal: p.OrderStatus, sku: i.SellerSKU ?? "", titulo: i.Title ?? "", anuncio: i.ASIN ?? "",
      quantidade: Number(i.QuantityOrdered ?? 0), bruto: brutos[n], ...v,
      liquidado: vendidas.has(id) && !diferido && !detalhe.previsto,
      detalhe,
    };
  });
}

/** Pedidos criados entre `desde` e `ate` (AAAA-MM-DD, inclusive, horário de Brasília). Só a conta A existe. */
export async function coletar(conta: string, desde: string, ate: string): Promise<ItemVendido[]> {
  if (conta !== "A") throw new Error(`A Amazon só tem a conta A (pedido: ${conta})`);
  const pedidos = await pedidosCriados(desde, ate);
  // lançamentos desde 30 dias antes: os do período e mais referências de taxa e etiqueta para o previsto
  const porPedido = await lancamentos(new Date(`${desde}T00:00:00-03:00`).getTime() - 30 * DIA);
  const ref = referencias(porPedido);
  const saida: ItemVendido[] = [];
  for (let i = 0; i < pedidos.length; i += PARALELO) {
    const lote = pedidos.slice(i, i + PARALELO);
    const itens = await Promise.all(lote.map((p) => itensDoPedido(p.AmazonOrderId)));
    lote.forEach((p, n) => saida.push(...montar(conta, p, itens[n], porPedido.get(p.AmazonOrderId) ?? [], ref)));
  }
  return saida;
}
