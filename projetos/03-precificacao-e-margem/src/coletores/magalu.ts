// Coletor da Magalu (A, C): cada pedido com os lançamentos reais da API de Análise Financeira. Só leitura.
//
// Fontes (documentação da API do canal, "Taxa real por pedido"):
//   GET /seller/v1/orders?purchased_at__gte&purchased_at__lte      pedidos do período (todos os status)
//   GET /seller/v1/financial-analysis/transactions?created_at__gte&created_at__lte   (janela de no máx. 15 dias)
//       cada lançamento com type CREDIT/DEBIT/INFORMATIVE, category/subcategory, value em centavos e order_id.
//       Traz também os pedidos ainda não entregues, que o /financial-analysis/orders/{id} devolve como 404.
// Repasse = Σ CREDIT − Σ DEBIT (regra da própria doc), sem INFORMATIVE e sem o PROMOTION/ABSOLUTE_DISCOUNT (o preço
// promocional da loja, que já vem descontado no SALE; contar de novo seria bitributação) nem o estorno dele
// (CHARGEBACK_ABSOLUTE_DISCOUNT).
//
// Onde cai cada coisa:
//   bruto        SALE/PRODUCT ("Receita total da venda do produto", já com o preço promocional da loja)
//   descontoLoja DISCOUNT/PRODUCT (desconto dado ao comprador) − PROMOTION/* CREDIT (a parte que o Magalu reembolsa:
//                cupom, % PIX...) + PROMOTION/* DEBIT (a parte da loja e os estornos dos reembolsos)
//   comissao     COMMISSION/SERVICE (4%) + COMMISSION/TECHNOLOGY (12%) + COMMISSION/FREIGHT
//   tarifa       FEES/PLATFORM (tarifa fixa: R$ 5,00 até set/2026, R$ 5,50 desde out/2026) + FEES/PAYMENT_PROCESSING
//                (MDR, 4%) + FEES/FREIGHT − REFUND/PAYMENT (MDR devolvido)
//   frete        SHIPPING_COST/FREIGHT (DEBIT no Magalu Entregas; CREDIT na logística própria) + SHIPPING_SHARE/FREIGHT
//                ("Coparticipação de frete compartilhado") − MARKETPLACE/SHIPPING_SUBSIDY
//   outras       REFUND/ORDER (estorno ao comprador = nao_recebido), REFUND/PENALTY e o que for novo, com o nome
//
// Pedido sem SALE lançado: cancelado antes de pagar (valor não recebido) ou previsto pelos `amounts` do próprio pedido
// (`liquidado=false`, `detalhe.previsto = 1`): a comissão do item (20%) dividida em 16% comissão + 4% MDR, a tarifa
// fixa = comissão do pedido − dos itens, o desconto do item como se fosse da loja e o frete = o pago pelo comprador.
// Na conta C, 6 de 8 pedidos entregues entre nov/2025 e fev/2026 não têm análise financeira na API (404 e sem transação).
// Cancelado/devolvido com SALE mas sem o REFUND/ORDER ainda: `detalhe.estorno_pendente = 1`, `liquidado=false`.
// `linha` = SKU (a transação liga ao item pelo SKU); `anuncio` = código do produto no Magalu (entity.id do SALE).
import { chamar, conectar, type Conexao } from "../../../../compartilhado/canais/magalu.ts";
import { diaBrasilia, r2, ratear, type ItemVendido } from "../tipos.ts";

const JANELA = 15 * 864e5 - 1000; // a API recusa janela maior que 15 dias
const reais = (x: any) => (x?.total ?? x?.value ?? 0) / (x?.normalizer || 100);

/** Pedidos pela data de compra. A API recusa janela maior que 90 dias (DATE_RANGE_EXCEDED): divide em 89. */
export async function pedidos(con: Conexao, desde: string, ate: string): Promise<any[]> {
  const lista = new Map<string, any>();
  const fim = new Date(`${ate}T23:59:59.999-03:00`).getTime();
  for (let ini = new Date(`${desde}T00:00:00-03:00`).getTime(); ini <= fim; ini += 89 * 864e5) {
    const q = { purchased_at__gte: new Date(ini).toISOString(), purchased_at__lte: new Date(Math.min(ini + 89 * 864e5 - 1, fim)).toISOString() };
    for (let off = 0; ; off += 50) {
      const r = await chamar(con, "GET", "/seller/v1/orders", { ...q, _limit: 50, _offset: off });
      for (const o of r.results ?? []) lista.set(String(o.code), o);
      if ((r.results ?? []).length < 50) break;
    }
  }
  return [...lista.values()].filter((o) => { const d = diaBrasilia(o.purchased_at ?? o.created_at); return d >= desde && d <= ate; });
}

/** Lançamentos criados de `desde` até agora, agrupados pelo pedido (janelas de 15 dias, sem repetir). */
export async function lancamentos(con: Conexao, desde: string): Promise<Map<string, any[]>> {
  const porPedido = new Map<string, any[]>();
  const vistos = new Set<string>();
  for (let ini = new Date(`${desde}T00:00:00-03:00`).getTime(); ini < Date.now(); ini += JANELA + 1000) {
    const q = { created_at__gte: new Date(ini).toISOString(), created_at__lte: new Date(Math.min(ini + JANELA, Date.now())).toISOString() };
    for (let off = 0; ; off += 100) {
      const r = await chamar(con, "GET", "/seller/v1/financial-analysis/transactions", { ...q, _limit: 100, _offset: off });
      for (const t of r.results ?? []) {
        const chave = `${t.identifier}|${t.batch_id}`;
        if (vistos.has(chave) || !t.order_id) continue;
        vistos.add(chave);
        porPedido.set(String(t.order_id), [...(porPedido.get(String(t.order_id)) ?? []), t]);
      }
      if ((r.results ?? []).length < 100) break;
    }
  }
  return porPedido;
}

type Campo = "bruto" | "descontoLoja" | "comissao" | "tarifa" | "frete" | "outras";
/** Campo do lançamento; null = não entra no saldo (INFORMATIVE e o preço promocional da loja). */
function classe(t: any): Campo | null {
  const cat = t.category, sub = t.subcategory ?? "";
  if (t.type !== "CREDIT" && t.type !== "DEBIT") return null;
  if (cat === "PROMOTION" && /ABSOLUTE_DISCOUNT$/.test(sub)) return null;
  if (cat === "SALE") return "bruto";
  if (cat === "DISCOUNT" || cat === "PROMOTION") return "descontoLoja";
  if (cat === "COMMISSION") return "comissao";
  if (cat === "FEES" || (cat === "REFUND" && sub === "PAYMENT")) return "tarifa";
  if (cat === "SHIPPING_COST" || cat === "SHIPPING_SHARE" || (cat === "MARKETPLACE" && sub === "SHIPPING_SUBSIDY")) return "frete";
  return "outras";
}

type Soma = Record<Campo | "repasse", number> & { detalhe: Record<string, number> };
const nova = (): Soma => ({ bruto: 0, descontoLoja: 0, comissao: 0, tarifa: 0, frete: 0, outras: 0, repasse: 0, detalhe: {} });

export function montar(conta: string, o: any, ts: any[]): ItemVendido[] {
  const itens = (o.deliveries ?? []).flatMap((d: any) => (d.items ?? []).map((i: any) => ({ ...i, entrega: d })));
  const skus = [...new Set(itens.map((i: any) => String(i.info?.sku ?? "")))] as string[];
  const linhas = new Map(skus.map((s) => [s, nova()]));
  const pedido = nova(); // lançamento sem item (estorno no cartão/Pix): dividido pelo bruto
  const anuncio = new Map<string, string>();
  // sem SALE lançado (só o preço promocional, por exemplo) o pedido ainda não tem valor do canal: vai para o previsto
  const temVenda = ts.some((t) => t.category === "SALE");
  let temEstorno = false;
  for (const t of temVenda ? ts : []) {
    const campo = classe(t);
    if (!campo) continue;
    const v = t.value / (t.normalizer || 100), sinal = t.type === "CREDIT" ? 1 : -1;
    const sku = String(t.entity?.extras?.sku ?? (t.entity?.type === "ITEM" ? t.entity?.id : "") ?? "");
    const s = linhas.get(sku) ?? pedido;
    if (campo === "bruto") {
      s.bruto += sinal * v;
      if (t.entity?.id && sku) anuncio.set(sku, String(t.entity.id));
    } else {
      // custo positivo = sai da loja
      const nome = t.category === "REFUND" && t.subcategory === "ORDER" ? "nao_recebido" : `${t.category}/${t.subcategory}`;
      s[campo] += -sinal * v;
      s.detalhe[nome] = r2((s.detalhe[nome] ?? 0) - sinal * v);
      if (nome === "nao_recebido") temEstorno = true;
    }
    s.repasse += sinal * v;
  }

  const cancelado = o.status === "cancelled";
  const devolvido = cancelado && (o.deliveries ?? []).some((d: any) => (d.returns ?? []).length);
  const status: ItemVendido["status"] = devolvido ? "devolvido" : cancelado ? "cancelado" : o.status === "new" ? "cancelado" : "pago";

  // sem venda lançada: cancelado antes de pagar (não recebido) ou previsto pelos `amounts` do pedido
  const previsto = !temVenda && status === "pago";
  if (!temVenda) {
    const comPedido = reais(o.amounts?.commission);
    const comItens = itens.reduce((a: number, i: any) => a + reais(i.amounts?.commission), 0);
    const freteComprador = reais(o.amounts?.freight);
    for (const i of itens) {
      const s = linhas.get(String(i.info?.sku ?? ""))!;
      const bruto = r2(reais(i.unit_price) * (i.quantity ?? 1));
      s.bruto += bruto;
      if (!previsto) { s.outras += bruto; s.detalhe.nao_recebido = r2((s.detalhe.nao_recebido ?? 0) + bruto); continue; }
      // a comissão do item no pedido = 20% (serviço 4 + tecnologia 12 + MDR 4); a tarifa fixa é a sobra do pedido
      const com = reais(i.amounts?.commission), desc = reais(i.amounts?.discount);
      const partes: [Campo, string, number][] = [
        ["descontoLoja", "DISCOUNT/PRODUCT", desc],
        ["comissao", "COMMISSION/SERVICE+TECHNOLOGY", r2(com * 0.8)],
        ["tarifa", "FEES/PAYMENT_PROCESSING", r2(com - r2(com * 0.8))],
      ];
      for (const [campo, nome, v] of partes) if (v) { s[campo] += v; s.detalhe[nome] = r2((s.detalhe[nome] ?? 0) + v); }
    }
    if (previsto) {
      // no Magalu Entregas o lançamento de frete veio igual ao frete pago pelo comprador (24/11/2026)
      const fixa = r2(comPedido - comItens);
      if (fixa) { pedido.tarifa += fixa; pedido.detalhe["FEES/PLATFORM"] = fixa; }
      if (freteComprador) { pedido.frete += freteComprador; pedido.detalhe["SHIPPING_COST/FREIGHT"] = freteComprador; }
    }
    for (const s of [...linhas.values(), pedido]) s.repasse = s.bruto - s.descontoLoja - s.comissao - s.tarifa - s.frete - s.outras;
  }

  const brutos = skus.map((s) => r2(linhas.get(s)!.bruto));
  const campos = ["descontoLoja", "comissao", "tarifa", "frete", "outras", "repasse"] as const;
  const rateio = Object.fromEntries(campos.map((k) => [k, ratear(r2(pedido[k]), brutos)]));
  const detPedido = Object.entries(pedido.detalhe).map(([k, v]) => [k, ratear(v, brutos)] as const);
  const porSku = new Map(itens.map((i: any) => [String(i.info?.sku ?? ""), i]));
  return skus.map((sku, n) => {
    const s = linhas.get(sku)!, i: any = porSku.get(sku);
    const v = Object.fromEntries(campos.map((k) => [k, r2(s[k] + rateio[k][n])])) as Record<(typeof campos)[number], number>;
    const detalhe: Record<string, number> = { ...s.detalhe };
    for (const [k, partes] of detPedido) detalhe[k] = r2((detalhe[k] ?? 0) + partes[n]);
    // o centavo do rateio entre linhas vira `arredondamento`; mais que isso, `diferenca`
    const resto = r2(brutos[n] - v.descontoLoja - v.comissao - v.tarifa - v.frete - v.outras - v.repasse);
    if (resto) {
      const nome = Math.abs(resto) <= 0.02 && skus.length > 1 ? "arredondamento" : "diferenca";
      v.outras = r2(v.outras + resto);
      detalhe[nome] = r2((detalhe[nome] ?? 0) + resto);
    }
    for (const k of Object.keys(detalhe)) if (!detalhe[k]) delete detalhe[k];
    if (previsto) detalhe.previsto = 1;
    const semEstorno = (status === "cancelado" || status === "devolvido") && temVenda && !temEstorno;
    if (semEstorno) detalhe.estorno_pendente = 1;
    const qtd = itens.filter((x: any) => String(x.info?.sku ?? "") === sku).reduce((a: number, x: any) => a + (x.quantity ?? 0), 0);
    return {
      canal: "MAGALU", conta, modalidade: i?.entrega?.shipping?.provider?.extras?.is_fulfillment ? "FULL" : "",
      pedido: String(o.code), linha: sku, data: o.purchased_at ?? o.created_at, status, statusCanal: o.status,
      sku, titulo: i?.info?.name ?? i?.info?.description ?? "", anuncio: anuncio.get(sku) ?? sku, quantidade: qtd,
      bruto: brutos[n], ...v,
      // fechado: entregue (finished) com a venda lançada, ou cancelado/devolvido com o estorno lançado
      liquidado: !previsto && temVenda && (status === "pago" ? o.status === "finished" : !semEstorno),
      detalhe,
    };
  });
}

/** Pedidos comprados entre `desde` e `ate` (AAAA-MM-DD, inclusive, horário de Brasília). */
export async function coletar(conta: string, desde: string, ate: string): Promise<ItemVendido[]> {
  const con = await conectar(conta);
  const lista = await pedidos(con, desde, ate);
  const porPedido = lista.length ? await lancamentos(con, desde) : new Map<string, any[]>();
  return lista.flatMap((o) => montar(conta, o, porPedido.get(String(o.code)) ?? []));
}
