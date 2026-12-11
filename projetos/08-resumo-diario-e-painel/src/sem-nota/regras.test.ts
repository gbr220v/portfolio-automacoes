import { expect, test } from "bun:test";
import { classificar, diaSP, juntarItens, mensagem, type Pendente } from "./regras.ts";

// 04/12/2026 10h de Brasília
const AGORA = new Date("2026-12-04T13:00:00Z");
const p = (canal: string, prazo?: string, pedido = "1"): Pendente => ({ canal, conta: "C", pedido, itens: ["1001-MAS-PTO-40"], prazo });

test("diaSP aceita data pura, ISO com fuso, microssegundos da Dafiti e unix da Shopee/TikTok", () => {
  expect(diaSP("2026-11-26")).toBe("2026-11-26");
  expect(diaSP("2026-12-07T15:40:00-03:00")).toBe("2026-12-07");
  expect(diaSP("2026-12-09T00:00:00.000000-03:00")).toBe("2026-12-09");
  expect(diaSP(1_796_439_540)).toBe("2026-12-04"); // 05/12 02:59 UTC = 04/12 23:59 em Brasília (ship_by_date da Shopee)
});

test("classifica vencido, hoje, amanhã e depois", () => {
  const r = classificar([p("Magalu", "2026-11-26", "a"), p("Shopee", "2026-12-04T23:59:00-03:00", "b"), p("TikTok", "2026-12-05", "c"), p("Dafiti", "2026-12-20", "d")], AGORA);
  expect(r.vencidos.map((x) => [x.pedido, x.dias])).toEqual([["a", 8]]);
  expect(r.hoje.map((x) => x.pedido)).toEqual(["b"]);
  expect(r.amanha.map((x) => x.pedido)).toEqual(["c"]);
  expect(r.depois).toBe(1);
});

test("sem prazo conta como hoje e a mensagem avisa", () => {
  const r = classificar([p("Mercado Livre")], AGORA);
  expect(r.hoje.length).toBe(1);
  expect(mensagem(r, [], AGORA)).toContain("prazo não informado");
});

test("só amanhã e nenhuma falha: não manda nada", () => {
  expect(mensagem(classificar([p("TikTok", "2026-12-05")], AGORA), [], AGORA)).toBe("");
});

test("falha de leitura manda mesmo sem pedido em risco", () => {
  const m = mensagem(classificar([], AGORA), [{ rotulo: "Magalu C", motivo: "login bloqueado" }], AGORA);
  expect(m).toContain("Não consegui conferir");
  expect(m).toContain("Magalu C");
});

test("mensagem com vencido mostra canal, conta, pedido, SKU e dias de atraso, e escapa HTML", () => {
  const m = mensagem(classificar([{ canal: "Magalu", conta: "C", pedido: "123456", itens: ["1002-FEM-CAF-37"], prazo: "2026-11-26" },
    { canal: "Shopee", conta: "A", pedido: "<x>", itens: [], prazo: "2026-12-04" }], AGORA), [], AGORA);
  expect(m).toContain("🔴 <b>1 pedido com o prazo de despacho VENCIDO</b>");
  expect(m).toContain("• Magalu C · <code>123456</code> · 1002-FEM-CAF-37 · venceu 26/11 (8 dias)");
  expect(m).toContain("1 pedido precisa sair HOJE"); // 10h: manhã
  expect(m).toContain("&lt;x&gt;");
});

test("juntarItens soma SKUs repetidos e ignora vazios", () => {
  expect(juntarItens(["A", "B", "A", "", " "])).toEqual(["A ×2", "B"]);
});
