// bun test — regras do robô do FULL do ML que não dependem da API nem da planilha.
import { describe, expect, test } from "bun:test";
import { ehVenda, resumir } from "./robo.ts";

// formato real do /orders/search (conta A, 01/10/2026; valores de exemplo), com o que o resumo usa
const pedido = (id: number, envio: number | null, extra: any = {}) => ({
  id, status: "paid", tags: ["paid", "delivered", "d2c", "one_shot", "pack_order"],
  date_created: "2026-10-01T09:08:48.000-04:00", total_amount: 200,
  shipping: envio ? { id: envio } : {},
  order_items: [{ item: { id: "MLB0000000000", seller_sku: "CH-MAS-TABACO-43" }, quantity: 1, unit_price: 200 }],
  ...extra,
});

describe("ehVenda: o que conta como venda", () => {
  test("pago e parcialmente reembolsado contam", () => {
    expect(ehVenda({ status: "paid" })).toBe(true);
    expect(ehVenda({ status: "partially_refunded" })).toBe(true);
  });
  test("cancelado antes da entrega fica fora", () => {
    expect(ehVenda({ status: "cancelled", tags: ["not_delivered"] })).toBe(false);
    expect(ehVenda({ status: "cancelled", tags: [] })).toBe(false);
  });
  test("cancelado pelo ML depois da entrega (reclamação) é devolução: conta", () => {
    expect(ehVenda({ status: "cancelled", tags: ["delivered", "not_paid"] })).toBe(true);
  });
  test("pacote que voltou sem ser entregue fica fora, mesmo com a tag", () => {
    expect(ehVenda({ status: "cancelled", tags: ["delivered"], cancel_detail: { code: "shipment_not_delivered" } })).toBe(false);
  });
  test("sem pagamento ainda não conta", () => {
    expect(ehVenda({ status: "payment_required" })).toBe(false);
    expect(ehVenda({ status: "payment_in_process" })).toBe(false);
    expect(ehVenda(null)).toBe(false);
  });
});

describe("resumir: pedidos → dias para a planilha", () => {
  const envios = { "1": "fulfillment", "2": "xd_drop_off", "3": "fulfillment", "4": "fulfillment" };
  test("só o envio fulfillment conta; QTD em unidades e VALOR = preço × quantidade", () => {
    const r = resumir([
      pedido(10, 1, { order_items: [{ item: { id: "A", seller_sku: "1201-FEM-PRETO-36" }, quantity: 2, unit_price: 250 }] }),
      pedido(11, 2), // coleta/agência: não é Full
    ], envios, "2026-10-01", "2026-10-26");
    expect(r.dias).toEqual([{ data: "2026-10-01", qtd: 2, valor: 500 }]);
    expect(r.pedidos).toEqual([{ id: 10, dia: "2026-10-01", skus: "1201-FEM-PRETO-36", qtd: 2, valor: 500 }]);
    expect(r.semTipo).toEqual([]);
  });
  test("o dia é o de São Paulo: 23h30 em -04:00 já é o dia seguinte", () => {
    const r = resumir([pedido(10, 1, { date_created: "2026-10-01T23:30:00.000-04:00" })], envios, "2026-10-01", "2026-10-26");
    expect(r.dias.map((d) => d.data)).toEqual(["2026-10-02"]);
  });
  test("carrinho: dois pedidos no mesmo envio somam no dia; vários dias saem em ordem", () => {
    const r = resumir([
      pedido(12, 4, { date_created: "2026-10-05T10:00:00.000-04:00" }),
      pedido(10, 3), pedido(11, 3, { order_items: [{ item: { id: "B" }, quantity: 1, unit_price: 100 }] }),
    ], envios, "2026-10-01", "2026-10-26");
    expect(r.dias).toEqual([{ data: "2026-10-01", qtd: 2, valor: 300 }, { data: "2026-10-05", qtd: 1, valor: 200 }]);
    expect(r.pedidos.find((x) => x.id === 11)?.skus).toBe("B"); // sem seller_sku: mostra o MLB
  });
  test("cancelado antes da entrega e pedido sem envio não contam", () => {
    const r = resumir([
      pedido(10, 1, { status: "cancelled", tags: ["not_delivered"] }),
      pedido(11, null),
    ], envios, "2026-10-01", "2026-10-26");
    expect(r.dias).toEqual([]);
  });
  test("devolução depois da entrega continua contando como venda", () => {
    const r = resumir([pedido(10, 1, { status: "cancelled", tags: ["delivered", "not_paid"], paid_amount: 0 })], envios, "2026-10-01", "2026-10-26");
    expect(r.dias).toEqual([{ data: "2026-10-01", qtd: 1, valor: 200 }]);
  });
  test("venda com envio de tipo desconhecido volta em semTipo (não grava a conta); cancelado nem é consultado", () => {
    const r = resumir([pedido(10, 99), pedido(11, 98, { status: "cancelled", tags: [] })], envios, "2026-10-01", "2026-10-26");
    expect(r.semTipo).toEqual(["10"]);
    expect(r.dias).toEqual([]);
  });
  test("pedido Full fora do período é separado, não somado", () => {
    const r = resumir([pedido(10, 1, { date_created: "2026-09-30T22:00:00.000-04:00" })], envios, "2026-10-01", "2026-10-26");
    expect(r.dias).toEqual([]);
    expect(r.foraDoPeriodo).toEqual(["10 (2026-09-30)"]);
  });
});
