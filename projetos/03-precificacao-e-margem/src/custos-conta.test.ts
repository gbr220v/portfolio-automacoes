// bun test custos-conta.test.ts — a classificação e a soma dos custos da conta (sem chamar canal nenhum)
// Valores de exemplo, redondos.
import { describe, expect, test } from "bun:test";

process.env.PRECIFICACAO_DB = ":memory:";
const { FORA_DO_TOTAL, custosDaConta, somar, tipoAmazon, tipoDafiti } = await import("./custos-conta.ts");
const { db } = await import("./base.ts");

describe("tipos", () => {
  test("Dafiti: mensalidade, multa com crédito, estúdio, Down Payment e o que for novo", () => {
    expect(tipoDafiti({ typeId: 1, typeName: "Selling Fee" }).tipo).toBe("mensalidade");
    expect(tipoDafiti({ typeId: 54, typeName: "Penalty" }).tipo).toBe("multa");
    expect(tipoDafiti({ typeId: 55, typeName: "Penalty Credit" }).tipo).toBe("multa");
    expect(tipoDafiti({ typeId: 56, typeName: "Studio Fee" }).tipo).toBe("estudio");
    expect(tipoDafiti({ typeId: 64, typeName: "Down Payment" })).toEqual({ tipo: "down_payment_full", nome: "Down Payment do FULL" });
    expect(FORA_DO_TOTAL.size).toBe(0);
    expect(tipoDafiti({ typeId: 99, typeName: " Taxa Nova " })).toEqual({ tipo: "outros_99", nome: "Taxa Nova" });
  });
  test("Amazon: ADS e mensalidade são custo; transferência e cobrança de saldo não", () => {
    expect(tipoAmazon({ transactionType: "ProductAdsPayment", description: "ProductAdsPayment" })?.tipo).toBe("ads");
    expect(tipoAmazon({ transactionType: "ServiceFee", description: "Subscription" })?.tipo).toBe("mensalidade");
    expect(tipoAmazon({ transactionType: "Transfer" })).toBeNull();
    expect(tipoAmazon({ transactionType: "DebtRecovery", description: "DebtPayment" })).toBeNull();
    expect(tipoAmazon({ transactionType: "ServiceFee", description: "Outra" })?.tipo).toBe("outros_ServiceFee");
  });
});

describe("somar", () => {
  const l = (data: string, tipo: string, valor: number, conta = "C") => ({ canal: "DAFITI", conta, data, tipo, nome: tipo, valor });
  test("débito vira custo positivo e o crédito abate no mesmo tipo (conta C, outubro/2026)", () => {
    const r = somar([l("2026-10-15T12:00:00Z", "multa", -1000), l("2026-10-21T12:00:00Z", "multa", -500), l("2026-10-22T12:00:00Z", "multa", 600), l("2026-10-05T12:00:00Z", "mensalidade", -100)]);
    expect(r.find((c) => c.tipo === "multa")).toMatchObject({ mes: "2026-10", valor: 900, lancamentos: 3 });
    expect(r.find((c) => c.tipo === "mensalidade")?.valor).toBe(100);
  });
  test("o mês é o de Brasília: lançamento de 01h (UTC) do dia 1º ainda é do mês anterior", () => {
    expect(somar([l("2026-12-01T01:30:00Z", "mensalidade", -100)])[0].mes).toBe("2026-11");
    expect(somar([l("2026-12-01T03:30:00Z", "mensalidade", -100)])[0].mes).toBe("2026-12");
  });
});

test("custosDaConta: o Down Payment do FULL é custo e entra no total (decidido em 03/12/2026)", () => {
  const ins = (tipo: string, valor: number) => db.run("INSERT INTO custos_conta VALUES ('DAFITI', 'A', '2026-11', ?, ?, ?, 1, '2026-12-02T10:00:00Z')", [tipo, tipo, valor]);
  ins("mensalidade", 100); ins("estudio", 2000); ins("multa", -200); ins("down_payment_full", 1500);
  const r = custosDaConta("2026-11");
  expect(r.total).toBe(3400);
  expect(r.aParte).toBe(0);
  expect(r.linhas.map((l) => l.tipo).slice(0, 2)).toEqual(["estudio", "down_payment_full"]);
  expect(custosDaConta("2026-08").linhas).toEqual([]);
});
