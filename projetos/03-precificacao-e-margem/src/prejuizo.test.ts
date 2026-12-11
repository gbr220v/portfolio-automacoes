// bun test — a causa de cada venda com prejuízo e o texto do ponto 6 do resumo do dono (prejuizo.ts).
// Não usa a base de verdade nem a planilha de verdade: base em memória e a planilha pequena de exemplo da tabela única.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
process.env.PRECIFICACAO_DB = ":memory:";
process.env.TABELA_PRECOS_PLANILHA = join(import.meta.dir, "tabela-precos", "planilha.exemplo.json");
const { agrupar, causaDe, explicar, linhasDoResumo, precoPorPar, precoQueEmpata, prejuizoDoDia } = await import("./prejuizo.ts");

// uma venda: bruto − cupom − comissão − tarifa − frete = repasse; margem = repasse − custo − imposto − ADS
// (valores de exemplo, redondos; imposto de exemplo de 10%)
const venda = (x: Partial<Record<string, any>> = {}) => {
  const l: any = { canal: "ML", conta: "A", modalidade: "", pedido: "1", dia: "2026-12-10", status: "pago", sku: "1001-MAS-TERRA-40", titulo: "Tênis", anuncio: "MLB1",
    quantidade: 1, bruto: 229.9, descontoLoja: 0, comissao: 36.78, tarifa: 0, frete: 25, outras: 0, liquidado: true, custo: 100, ads: 0, ...x };
  l.taxas = l.descontoLoja + l.comissao + l.tarifa + l.frete + l.outras;
  l.repasse = x.repasse ?? Math.round((l.bruto - l.taxas) * 100) / 100;
  l.imposto = x.imposto ?? Math.round(l.bruto * 10) / 100;
  l.margem = l.custo === null ? null : Math.round((l.repasse - l.custo - l.imposto - l.ads) * 100) / 100;
  return l;
};
const tabela = (preco: number | null, nome = "1001 - Terra") => () => ({ preco, nome });

describe("a causa do prejuízo", () => {
  test("par que saiu por R$ 0 é amostra ou brinde", () => {
    expect(causaDe(venda({ bruto: 0, comissao: 0, frete: 14.37 }), 229.9)).toBe("gratis");
  });
  test("venda que dá lucro antes do ADS: a causa é o ADS, mesmo vendida abaixo da tabela", () => {
    const l = venda({ ads: 60 });
    expect(l.margem).toBeLessThan(0);
    expect(causaDe(l, 229.9)).toBe("ads");
    expect(causaDe(venda({ ads: 60 }), 289.9)).toBe("ads");
  });
  test("vendida mais de 3% abaixo da tabela", () => {
    const l = venda({ bruto: 149.9, comissao: 24, custo: 120 });
    expect(causaDe(l, 179.9)).toBe("abaixo");
    expect(causaDe(l, 152.9)).toBe("naoCobre"); // 2% abaixo: está no preço da tabela
  });
  test("no preço da tabela, ou sem preço na tabela, e não cobre: o preço não cobre neste canal", () => {
    const l = venda({ bruto: 149.9, comissao: 24, custo: 120 });
    expect(causaDe(l, 149.9)).toBe("naoCobre");
    expect(causaDe(l, null)).toBe("naoCobre");
  });
  test("o cupom da loja conta no preço por par", () => {
    expect(precoPorPar(venda({ bruto: 229.9, descontoLoja: 23 }))).toBe(206.9);
  });
});

describe("o preço que empata", () => {
  test("cobre custo, frete, comissão e imposto, sem ADS, no ,90 acima", () => {
    const l = venda({ bruto: 149.9, comissao: 24, frete: 20, custo: 120 }); // variável = (24 + 14,99) ÷ 149,90 = 26,01%; fixo = 140
    const p = precoQueEmpata(l)!;
    expect(p).toBe(189.9); // 140 ÷ 0,7399 = 189,22 -> 189,90
    const naquele = venda({ bruto: p, comissao: Math.round(p * (24 / 149.9) * 100) / 100, frete: 20, custo: 120 });
    expect(naquele.margem).toBeGreaterThanOrEqual(0);
    expect(naquele.margem).toBeLessThan(1);
  });
  test("sem custo ou de graça não tem conta", () => {
    expect(precoQueEmpata(venda({ custo: null }))).toBe(null);
    expect(precoQueEmpata(venda({ bruto: 0, comissao: 0 }))).toBe(null);
  });
});

describe("o agrupamento e o texto", () => {
  const linhas = [
    venda({ bruto: 149.9, comissao: 24, custo: 120 }), venda({ bruto: 149.9, comissao: 24, custo: 120, pedido: "2" }),
    venda({ canal: "TIKTOK", bruto: 0, comissao: 0, frete: 14.37, custo: 100, pedido: "3" }),
    venda({ pedido: "4" }), // dá lucro: não entra
    venda({ status: "cancelado", bruto: 0, comissao: 0, pedido: "5" }), // cancelada: não entra
    venda({ custo: null, pedido: "6" }), // sem custo: não entra
    venda({ bruto: 229.9, custo: 145.5, pedido: "7" }), // perde menos de R$ 1,00: não entra
  ];
  test("junta por canal, conta, produto e causa; o pior primeiro; quem não perde fica de fora", () => {
    expect(linhas[6].margem).toBeGreaterThan(-1);
    const g = agrupar(linhas, tabela(149.9));
    expect(g.map((x: any) => [x.canal, x.causa, x.pares])).toEqual([["TikTok", "gratis", 1], ["ML", "naoCobre", 2]]);
    expect(g[1].vendidoA).toBe(149.9);
    expect(g[1].perda).toBe(Math.round(linhas[0].margem * 2 * 100) / 100);
    expect(g[1].empata).toBeGreaterThan(149.9);
  });
  test("a frase de cada causa", () => {
    const [gratis, naoCobre] = agrupar(linhas, tabela(149.9));
    expect(explicar(gratis)).toBe("saiu de graça (amostra para criador ou brinde)");
    expect(explicar(naoCobre)).toMatch(/^vendido a R\$ 149,90 e não cobre custo \+ taxas deste canal; empata perto de R\$ \d+,90$/);
    expect(explicar(agrupar(linhas.slice(0, 1), tabela(179.9))[0])).toMatch(/^vendido a R\$ 149,90, tabela R\$ 179,90; empata perto de/);
    expect(explicar(agrupar([venda({ ads: 60 })], tabela(229.9))[0])).toBe("a venda dá lucro, mas o ADS do anúncio leva R$ 60,00 por par");
    expect(explicar(agrupar(linhas.slice(0, 1), tabela(null))[0])).toContain("(sem preço na tabela)");
  });
  test("o ponto do resumo: total, os piores, o resto somado e o rodapé", () => {
    const grupos = agrupar(linhas, tabela(149.9));
    const p = { dia: "2026-12-10", conferidas: 5, paresSemCusto: 1, pares: 3, perda: grupos.reduce((a: number, g: any) => a + g.perda, 0), grupos, avisos: [] };
    const t = linhasDoResumo(p, "📉 <b>6. Vendas com prejuízo (ontem)</b>", 1);
    expect(t[0]).toMatch(/^📉 <b>6\. Vendas com prejuízo \(ontem\)<\/b>: ⚠️ <b>3 pares · −R\$ [\d.,]+<\/b> \(de 5 vendas conferidas\)$/);
    expect(t[1]).toStartWith("• TikTok A · 1001 - Terra (1): saiu de graça");
    expect(t[2]).toMatch(/^• e mais 1 \(2 pares, −R\$ /);
    expect(t[3]).toContain("Sem custo cadastrado: 1 par.");
    const nada = linhasDoResumo({ ...p, grupos: [], pares: 0, perda: 0, paresSemCusto: 0 }, "X");
    expect(nada[0]).toBe("X: ✅ nenhuma (de 5 vendas conferidas)");
    expect(nada[1]).not.toContain("Sem custo");
  });
  test("base vazia: avisa que a coleta está parada, em vez de dizer que não houve prejuízo", () => {
    const p = prejuizoDoDia("2026-12-10");
    expect(p.grupos).toEqual([]);
    expect(p.avisos.join(" ")).toContain("coleta da precificação está parada");
    expect(p.avisos.join(" ")).toContain("não tem venda paga nesse dia");
  });
});
