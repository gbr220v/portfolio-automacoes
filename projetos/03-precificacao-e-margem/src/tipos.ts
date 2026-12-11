// Formato único de uma venda, igual para todos os canais. Cada coletor (coletores/<canal>.ts) devolve uma lista destes.
//
// A conta que todo coletor tem de fechar, ao centavo:
//   repasse = bruto − descontoLoja − comissao − tarifa − frete − outras
// `conferir()` lista as linhas em que ela não fecha. Taxa que o canal cobra por pedido (frete, tarifa fixa) e o pedido
// tem mais de uma linha: o coletor divide pelo bruto de cada linha, e a soma das linhas fecha com o pedido.

export type Canal = "ML" | "SHOPEE" | "TIKTOK" | "DAFITI" | "AMAZON" | "MAGALU" | "SHEIN" | "NETSHOES";

export interface ItemVendido {
  canal: Canal;
  conta: string; // A, B, C, A2, C2
  modalidade: string; // "FULL" (estoque no canal) ou "" (envio nosso)
  pedido: string; // número do pedido no canal
  linha: string; // identifica a linha dentro do pedido (id do item no pedido); único com canal+conta+pedido
  data: string; // data e hora da compra, ISO com fuso
  status: "pago" | "cancelado" | "devolvido";
  statusCanal: string; // status como o canal escreve, para conferência
  sku: string; // SKU do vendedor como está no canal
  titulo: string;
  anuncio: string; // id do anúncio no canal (MLB, item_id...)
  quantidade: number;
  bruto: number; // o que o comprador pagou pelos itens da linha, sem o frete que ele pagou à parte
  descontoLoja: number; // desconto/cupom bancado pela loja que sai depois do bruto (ex.: coupon_fee do ML)
  comissao: number; // comissão do canal (a parte em %)
  tarifa: number; // tarifa fixa, taxa de pagamento/processamento, parcelamento
  frete: number; // frete cobrado da loja
  outras: number; // o resto que sai da loja (afiliado, etc.) — nome de cada uma em `detalhe`
  repasse: number; // o que o canal deposita por esta linha
  liquidado: boolean; // true = o canal já fechou o valor; false = previsto, ainda pode mudar (devolução, ajuste)
  detalhe: Record<string, number>; // cada taxa com o nome que o canal usa, em R$, para conferência
}

export const r2 = (n: number) => Math.round(n * 100) / 100;

/** Linhas em que repasse ≠ bruto − descontos − taxas (tolerância de 1 centavo por linha). */
export function conferir(itens: ItemVendido[]) {
  return itens
    .map((i) => ({ i, dif: r2(i.bruto - i.descontoLoja - i.comissao - i.tarifa - i.frete - i.outras - i.repasse) }))
    .filter((x) => Math.abs(x.dif) > 0.011);
}

/** Dia da compra no horário de Brasília (AAAA-MM-DD), para agrupar. */
export const diaBrasilia = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(iso));

/** Divide um valor do pedido entre as linhas, proporcional ao bruto; a última linha leva o arredondamento. */
export function ratear(valor: number, brutos: number[]): number[] {
  const total = brutos.reduce((a, b) => a + b, 0);
  if (!brutos.length) return [];
  const partes = brutos.map((b) => (total ? r2((valor * b) / total) : r2(valor / brutos.length)));
  partes[partes.length - 1] = r2(valor - partes.slice(0, -1).reduce((a, b) => a + b, 0));
  return partes;
}
