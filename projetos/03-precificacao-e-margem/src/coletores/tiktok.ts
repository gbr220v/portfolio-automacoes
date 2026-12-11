// Coletor do TikTok Shop (A, C, A2, C2; a B não tem o escopo de pedidos): cada pedido com a taxa real que o
// TikTok cobrou ou prevê cobrar. Só leitura. Doc: documentação da API do canal, "Taxa real por pedido".
//
// Fontes:
//   POST /order/202309/orders/search                         pedidos criados no período (todos os status), com as linhas
//   GET  /finance/202501/orders/{id}/statement_transactions  o que já foi LIQUIDADO, por SKU, com cada taxa separada
//   GET  /finance/202507/orders/unsettled                    o PREVISTO do que ainda não liquidou, por pedido
//   GET  /finance/202309/statements + /finance/202501/statements/{id}/statement_transactions
//                                                            ajuste ligado a pedido (ex.: LOGISTICS_REIMBURSEMENT)
// Repasse = Σ settlement_amount liquidado + Σ est_settlement_amount previsto + ajustes do pedido.
// Cada linha do pedido do TikTok é 1 unidade (line_items não têm quantidade).
import { chamar, conectar } from "../../../../compartilhado/canais/tiktok.ts";
import { r2, ratear, type ItemVendido } from "../tipos.ts";

const PARALELO = 5;
type Classe = "descontoLoja" | "comissao" | "tarifa" | "frete" | "outras";
// valor = custo para a loja (positivo sai, negativo entra); porLinha = divide igual entre as linhas (taxa fixa por item)
type Parte = { nome: string; classe: Classe; valor: number; porLinha?: boolean };
const num = (x: unknown) => Number(x ?? 0) || 0;

// campos que repetem outro e não somam (conferido: com eles a soma não fecha com fee_tax_amount / shipping_cost_amount)
const NAO_SOMA = new Set(["affiliate_commission_amount_before_pit", "affiliate_commission_before_pit_amount", "tiktok_shop_shipping_incentive_amount"]);
const COMISSAO = new Set(["platform_commission_amount", "dynamic_commission_amount", "referral_fee_amount"]);
const TARIFA = new Set(["fee_per_item_sold_amount", "transaction_fee_amount", "credit_card_handling_fee_amount", "seller_paylater_handling_fee_amount", "dt_handling_fee_amount"]);
// sfp_service_fee_amount = taxa do programa de frete grátis (6% na conta A): conta como frete
const FRETE = new Set(["sfp_service_fee_amount", "smart_shipping_fee_amount", "shipping_fee_guarantee_service_fee", "failed_delivery_shipping_fee", "buyer_fault_return_shipping_fee"]);
const classeTaxa = (k: string): Classe => (COMISSAO.has(k) ? "comissao" : TARIFA.has(k) ? "tarifa" : FRETE.has(k) ? "frete" : "outras");
// receita da venda: subtotal antes do desconto + desconto da loja (negativo) = bruto da linha
const BASE = new Set(["subtotal_before_discount_amount", "seller_discount_amount"]);

/**
 * Quebra uma transação (liquidada ou prevista) em: receita da venda (base), partes (custos com o nome do TikTok) e
 * o líquido que o TikTok informa. O que o detalhamento não explica vira parte com nome próprio, nunca some.
 */
function quebrar(t: any, previsto: boolean): { base: number; partes: Parte[]; liquido: number } {
  const p = previsto ? "est_" : "";
  const partes: Parte[] = [];
  const add = (nome: string, classe: Classe, valorTikTok: number, porLinha = false) => { if (r2(valorTikTok)) partes.push({ nome, classe, valor: r2(-valorTikTok), porLinha }); };
  let base = 0, rev = 0, taxa = 0, frete = 0;
  for (const [k, v] of Object.entries(t.revenue_breakdown ?? {})) {
    rev += num(v);
    if (BASE.has(k)) base += num(v);
    else add(k, "outras", num(v)); // estorno ao comprador (refund_*), COD etc.
  }
  for (const grupo of ["fee", "tax"] as const)
    for (const [k, v] of Object.entries(t.fee_tax_breakdown?.[grupo] ?? {})) {
      if (NAO_SOMA.has(k)) continue;
      taxa += num(v);
      add(k, grupo === "tax" ? "outras" : classeTaxa(k), num(v), k === "fee_per_item_sold_amount");
    }
  for (const [k, v] of Object.entries(t.shipping_cost_breakdown ?? {})) {
    if (typeof v === "object" || NAO_SOMA.has(k)) continue; // supplementary_component = parcelas do actual_shipping_fee
    frete += num(v);
    add(k, "frete", num(v)); // customer_paid_shipping_fee_amount entra positivo e abate o frete
  }
  // ajuste ligado ao pedido (LOGISTICS_REIMBURSEMENT = ressarcimento de pacote perdido...), com o tipo como nome
  const ajuste = num(t[`${p}adjustment_amount`]);
  add(t.type && t.type !== "ORDER" ? t.type : "adjustment_amount", "outras", ajuste);
  // o que o detalhamento não explica dentro de cada total
  const totRev = num(t[`${p}revenue_amount`]), totTaxa = num(t[previsto ? "est_fee_tax_amount" : "fee_tax_amount"]);
  const totFrete = num(t[`${p}shipping_cost_amount`]), liquido = num(t[`${p}settlement_amount`]);
  const sobra = {
    rev: r2(totRev - rev),
    // no previsto, o detalhamento não traz a taxa fixa por item (R$ 6 por linha na conta A), mas o est_fee_tax_amount traz
    taxa: r2(totTaxa - taxa),
    frete: r2(totFrete - frete),
    total: r2(liquido - (totRev + totTaxa + totFrete + ajuste)),
  };
  if (previsto) {
    add("receita_sem_detalhe_prevista", "outras", sobra.rev);
    add("taxa_sem_detalhe_prevista", "tarifa", sobra.taxa, true);
    // o detalhamento do previsto às vezes repete o actual_shipping_fee (pedido entregue esperando liquidar); vale o total
    add("frete_sem_detalhe_previsto", "frete", sobra.frete);
    add("diferenca_prevista", "outras", sobra.total);
  } else add("diferenca", "outras", sobra.rev + sobra.taxa + sobra.frete + sobra.total);
  return { base: r2(base), partes, liquido: r2(liquido) };
}

async function paginar(chamada: (pt: string) => Promise<any>, lista: string): Promise<any[]> {
  const todos: any[] = [];
  for (let pt = ""; ;) {
    const r = await chamada(pt);
    todos.push(...(r?.[lista] ?? []));
    pt = r?.next_page_token ?? "";
    if (!pt || !(r?.[lista] ?? []).length) return todos;
  }
}

async function emLotes<T, R>(lista: T[], f: (x: T) => Promise<R>): Promise<R[]> {
  const saida: R[] = [];
  for (let i = 0; i < lista.length; i += PARALELO) saida.push(...(await Promise.all(lista.slice(i, i + PARALELO).map(f))));
  return saida;
}

/** Pedidos criados entre `desde` e `ate` (AAAA-MM-DD, inclusive, horário de Brasília). */
export async function coletar(conta: string, desde: string, ate: string): Promise<ItemVendido[]> {
  conta = conta.toUpperCase();
  const { cred, token, loja } = await conectar(conta);
  if (!token.granted_scopes?.includes("seller.order.info"))
    throw new Error(`TikTok ${conta}: o app não tem o escopo de pedidos (seller.order.info). Sem ele não há pedido para ler; autorizar de novo com o escopo é decisão manual.`);
  // erro 36_009_003 = "Internal error. Please try again" (passageiro, 24/11/2026 na conta A): espera e repete; o cliente da API só repete limite
  const api = async (metodo: "GET" | "POST", caminho: string, query: Record<string, string>, corpo?: object): Promise<any> => {
    for (let t = 0; ; t++) {
      try { return await chamar(cred, token, metodo, caminho, { shop_cipher: loja.cipher, ...query }, corpo); }
      catch (e) {
        if (t < 4 && (e as Error).message.includes(`(${36_009_003})`)) { await Bun.sleep(3000 * (t + 1)); continue; }
        throw e;
      }
    }
  };
  const ini = Math.floor(Date.parse(`${desde}T00:00:00-03:00`) / 1000);
  const fim = Math.floor(Date.parse(`${ate}T00:00:00-03:00`) / 1000) + 86400;
  const agora = Math.floor(Date.now() / 1000);

  // 1. pedidos do período
  const pedidos = await paginar((pt) => api("POST", "/order/202309/orders/search", { page_size: "100", ...(pt ? { page_token: pt } : {}) },
    { create_time_ge: ini, create_time_lt: fim }), "orders");
  const ids = new Set(pedidos.map((o) => String(o.id)));

  // 2. previsto (ainda não liquidado): search_time é a criação do pedido; sem teto, e filtro pelos pedidos do período
  const naoLiquidado = new Map<string, any[]>();
  for (const t of await paginar((pt) => api("GET", "/finance/202507/orders/unsettled",
    { search_time_ge: String(ini), page_size: "100", sort_field: "order_create_time", sort_order: "ASC", ...(pt ? { page_token: pt } : {}) }), "transactions")) {
    const id = String(t.type === "ORDER" ? t.order_id : t.adjustment_order_id || t.order_id || "");
    if (ids.has(id)) naoLiquidado.set(id, [...(naoLiquidado.get(id) ?? []), t]);
  }

  // 3. ajuste liquidado ligado a pedido: só aparece nos extratos (statements), não na consulta por pedido
  const ajustes = new Map<string, any[]>();
  const extratos = await paginar((pt) => api("GET", "/finance/202309/statements",
    { statement_time_ge: String(ini), statement_time_lt: String(agora + 86400), sort_field: "statement_time", page_size: "100", ...(pt ? { page_token: pt } : {}) }), "statements");
  await emLotes(extratos.filter((s) => num(s.adjustment_amount) !== 0), async (s) => {
    const txs = await paginar((pt) => api("GET", `/finance/202501/statements/${s.id}/statement_transactions`,
      { sort_field: "order_create_time", page_size: "100", ...(pt ? { page_token: pt } : {}) }), "transactions");
    for (const t of txs) {
      const id = String(t.adjustment_order_id || "");
      if (t.type !== "ORDER" && ids.has(id)) ajustes.set(id, [...(ajustes.get(id) ?? []), t]);
    }
  });

  // 4. liquidado por pedido (por SKU), pedido a pedido; pedido nunca pago não tem financeiro
  const liquidado = new Map<string, any>();
  await emLotes(pedidos.filter((o) => o.status !== "UNPAID" && num(o.paid_time) > 0), async (o) => {
    const f = await api("GET", `/finance/202501/orders/${o.id}/statement_transactions`, {});
    if ((f?.sku_transactions ?? []).length !== num(f?.total_count))
      throw new Error(`TikTok ${conta}: pedido ${o.id} veio com ${f?.sku_transactions?.length} de ${f?.total_count} transações`);
    liquidado.set(String(o.id), f);
  });

  const saida: ItemVendido[] = [];
  let nLiq = 0, nBate = 0, nPrev = 0, nSem = 0;
  for (const o of pedidos) {
    const id = String(o.id);
    const linhas: any[] = o.line_items ?? [];
    const brutos = linhas.map((l) => r2(num(l.original_price) - num(l.seller_discount)));
    const soma = linhas.map(() => ({ descontoLoja: 0, comissao: 0, tarifa: 0, frete: 0, outras: 0 }));
    const det = linhas.map(() => ({}) as Record<string, number>);
    const rep = linhas.map(() => 0), base = linhas.map(() => 0), estorno = linhas.map(() => 0);
    const todas = linhas.map((_, i) => i);
    // reparte uma transação entre as linhas-alvo, proporcional ao bruto. O repasse de cada linha sai da conta dela
    // (receita − custos), e a última fecha com o líquido do TikTok: assim cada linha fecha ao centavo
    const lancar = (q: ReturnType<typeof quebrar>, alvo: number[]) => {
      const b = alvo.map((i) => brutos[i]);
      const baseL = ratear(q.base, b), custo = alvo.map(() => 0);
      for (const pt of q.partes)
        ratear(pt.valor, pt.porLinha ? b.map(() => 1) : b).forEach((v, j) => {
          const i = alvo[j];
          custo[j] += v;
          soma[i][pt.classe] += v;
          det[i][pt.nome] = r2((det[i][pt.nome] ?? 0) + v);
          if (pt.nome.startsWith("refund_subtotal") || pt.nome === "seller_discount_refund_amount") estorno[i] += v;
        });
      let ja = 0;
      alvo.forEach((i, j) => {
        const v = j < alvo.length - 1 ? r2(baseL[j] - custo[j]) : r2(q.liquido - ja);
        ja += v;
        base[i] += baseL[j];
        rep[i] += v;
      });
    };

    const f = liquidado.get(id);
    const txs: any[] = f?.sku_transactions ?? [];
    const prev = naoLiquidado.get(id) ?? [], adj = ajustes.get(id) ?? [];
    let calculado = 0, somaSku = 0; // conferência: bruto do TikTok − taxas do detalhamento, contra o settlement_amount do pedido
    for (const t of txs) {
      const q = quebrar(t, false);
      calculado += q.base - q.partes.filter((p) => p.nome !== "diferenca").reduce((a, p) => a + p.valor, 0);
      somaSku += q.liquido;
      const alvo = todas.filter((i) => String(linhas[i].sku_id) === String(t.sku_id));
      lancar(q, alvo.length ? alvo : todas);
    }
    // o total do pedido tem de ser a soma dos SKUs; se não for, o repasse fica com o total do TikTok e a sobra tem nome
    const dPedido = txs.length ? r2(num(f.settlement_amount) - somaSku) : 0;
    if (dPedido) lancar({ base: 0, partes: [{ nome: "diferenca", classe: "outras", valor: -dPedido }], liquido: dPedido }, todas);
    for (const t of adj) lancar(quebrar(t, false), todas);
    for (const t of prev) lancar(quebrar(t, true), todas);
    let bate = txs.length > 0 && Math.abs(r2(calculado - num(f.settlement_amount))) < 0.005;
    if (txs.length) nLiq++;
    if (prev.length) nPrev++;
    if (!txs.length && !prev.length && !adj.length) nSem++;

    const cancelado = o.status === "CANCELLED" || o.status === "UNPAID";
    const entregue = num(o.delivery_time) > 0 || o.status === "DELIVERED" || o.status === "COMPLETED";
    const extra = `${o.is_sample_order ? " SAMPLE" : ""}${o.is_replacement_order ? " REPLACEMENT" : ""}`;
    linhas.forEach((l, i) => {
      // o que o financeiro não cobre do bruto da linha: venda que não entrou (cancelada antes de liquidar) ou diferença
      const resto = r2(brutos[i] - base[i]);
      const linhaCancelada = cancelado || l.display_status === "CANCELLED";
      if (resto) {
        // pedido pago que o TikTok ainda não previu (acabou de entrar): repasse 0 até a próxima coleta, sem chamar de perda
        const semFinanceiro = !txs.length && !prev.length;
        const nome = linhaCancelada ? "nao_recebido" : !semFinanceiro ? "diferenca" : adj.length ? "nao_recebido" : "sem_previsto_ainda";
        if (nome === "diferenca") bate = false;
        soma[i].outras += resto;
        det[i][nome] = r2((det[i][nome] ?? 0) + resto);
      }
      const devolvida = brutos[i] > 0 && estorno[i] >= brutos[i] - 0.01;
      const status: ItemVendido["status"] = linhaCancelada ? "cancelado" : devolvida ? (entregue ? "devolvido" : "cancelado") : "pago";
      saida.push({
        canal: "TIKTOK", conta, modalidade: o.fulfillment_type === "FULFILLMENT_BY_TIKTOK" ? "FULL" : "",
        pedido: id, linha: String(l.id), data: new Date(num(o.create_time) * 1000).toISOString(), status,
        statusCanal: `${o.status}${l.display_status && l.display_status !== o.status ? `/${l.display_status}` : ""}${extra}`,
        sku: l.seller_sku ?? "", titulo: l.product_name ?? "", anuncio: String(l.product_id ?? ""), quantidade: 1, bruto: brutos[i],
        descontoLoja: r2(soma[i].descontoLoja), comissao: r2(soma[i].comissao), tarifa: r2(soma[i].tarifa), frete: r2(soma[i].frete),
        outras: r2(soma[i].outras), repasse: r2(rep[i]), liquidado: txs.length > 0 && !prev.length,
        detalhe: Object.fromEntries(Object.entries(det[i]).filter(([, v]) => v)),
      });
    });
    if (bate) nBate++;
  }
  console.log(`  TikTok ${conta}: ${pedidos.length} pedidos | liquidados ${nLiq} (batem ao centavo com o settlement_amount: ${nBate}) | com previsto ${nPrev} | sem financeiro ${nSem}`);
  return saida;
}
