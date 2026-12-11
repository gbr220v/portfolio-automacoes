// bun test — a regra da tabela única de preços (motor.ts), com as regras e a planilha de exemplo
// (regras.exemplo.json e planilha.exemplo.json, valores inventados).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
process.env.TABELA_PRECOS_PLANILHA = join(import.meta.dir, "planilha.exemplo.json");
const { alvo, alvoDoItem, alvoDoSku, alvoDoSkuML, linhaDaPlanilha, natalDaLinha, tab } = await import("./motor.ts");

const dia = (d: string) => Date.parse(`${d}T12:00:00-03:00`);
const DEZ = dia("2026-12-10"), JAN = dia("2027-01-10");
const preco = (a: any) => ("erro" in a ? a.erro : a.preco);

describe("1. a planilha manda: Natal de 01 a 31/12, Preço Site depois", () => {
  test("linha com preço de Natal: Natal de 01 a 31/12, Preço Site em janeiro", () => {
    expect(preco(alvoDoSku("1001-MAS-TERRA-40", "", DEZ))).toBe(230);
    expect(preco(alvoDoSku("1001-MAS-TERRA-40", "", JAN))).toBe(290);
    expect((alvoDoSku("1001-MAS-TERRA-40", "", DEZ) as any).origem).toContain("Presentes de Natal");
  });
  test("linha 'só site' não vai ao preço de Natal nos marketplaces", () => {
    expect(preco(alvoDoSku("1002-MAS-MOSTARDA-40", "", DEZ))).toBe(300);
    expect(natalDaLinha(tab["1002|MOSTARDA"], DEZ)).toBe(null);
    expect(natalDaLinha(tab["1001|TERRA"], DEZ)).toBe(230);
    expect(natalDaLinha(tab["1001|TERRA"], JAN)).toBe(null);
  });
  test("a cor do SKU acha a linha: apelido da cor, SKU antigo sem linha e sem tamanho", () => {
    expect(linhaDaPlanilha("1001-MAS-MAR-40")).toBe("1001|AZUL");
    expect(linhaDaPlanilha("1001-TERRA-40")).toBe("1001|TERRA");
    expect(linhaDaPlanilha("1003-FEM-PTO")).toBe("1003|PRETO");
    expect(linhaDaPlanilha("1005-MAS-MARINHO-44")).toBe("1005|AZULMARINHO");
    expect(linhaDaPlanilha("1001-MAS-ROXO-40")).toBe(null);
    expect(preco(alvoDoSkuML("1001-MAS-MAR-40", JAN))).toBe(230);
  });
  test("1003: só o Preto continua", () => {
    expect(preco(alvoDoSku("1003-FEM-PTO-36", "", JAN))).toBe(400);
    expect(preco(alvoDoSku("1003-FEM-CARAMELO-36", "", JAN))).toBe("1003 CARAMELO fora de linha (só o Preto continua)");
  });
});

describe("2. sem linha na planilha: os fixos do regras.json", () => {
  test("referência, fornecedor e chinelos", () => {
    expect(preco(alvoDoSku("1010-MAS-LILAS-38", "", JAN))).toBe(250);
    expect(alvoDoSku("2001-FX-PRETO-40", "", JAN)).toEqual({ preco: 200, origem: "preço fixo (fornecedor)" });
    expect(alvoDoSkuML("2001-FX-PRETO-40", JAN)).toEqual({ preco: 200, origem: "preço fixo" });
    expect(preco(alvoDoSku("CH2-MAS-PTO-40", "", JAN))).toBe(150);
    expect(preco(alvoDoSku("S10-FX-PTO-40", "", JAN))).toBe(150);
  });
  test("1010: a cor com linha segue a planilha; a cor sem linha fica no fixo", () => {
    expect(preco(alvoDoSku("1010-MAS-MUSGO-38", "", DEZ))).toBe(200);
    expect(preco(alvoDoSku("1010-MAS-MUSGO-38", "", JAN))).toBe(260);
    expect(preco(alvoDoSku("1010-MAS-LILAS-38", "", DEZ))).toBe(250);
  });
  test("preço que só vale num canal", () => {
    expect(preco(alvoDoSkuML("PALMILHA-37", JAN))).toBe(19);
    expect(preco(alvoDoSku("PALMILHA-37", "", JAN))).toBe("PALMILHA-37: sem cor no SKU");
    expect(preco(alvoDoSku("qualquer-coisa", "Palmilha Gel Conforto", JAN))).toBe(20);
    expect(preco(alvo("qualquer-coisa", { canal: "ML", titulo: "Palmilha Gel Conforto", quando: JAN }))).not.toBe(20);
    expect(preco(alvoDoSku("2002-MAS-PRETO-40", "", JAN))).toBe(50);
    expect("erro" in alvoDoSkuML("2002-MAS-PRETO-40", JAN)).toBe(true);
  });
});

describe("3. o que fica de fora", () => {
  test("fora de linha, sem cor e sem preço", () => {
    expect(preco(alvoDoSku("1999-MAS-CAFE-40", "", JAN))).toBe("1999 fora de linha");
    expect(preco(alvoDoSku("1001-MAS", "", JAN))).toBe("1001-MAS: sem cor no SKU");
    expect(preco(alvoDoSku("1001-MAS-ROXO-40", "", JAN))).toBe("1001 ROXO: sem preço no estoque");
    expect(preco(alvoDoSkuML("1001-MAS-ROXO-40", JAN))).toBe("1001-MAS-ROXO-40 sem preço no estoque");
  });
});

describe("Mercado Livre: SKU-pai e anúncio", () => {
  test("SKU-pai vale quando todas as cores têm o mesmo preço", () => {
    expect(preco(alvoDoSkuML("1006-MAS", JAN))).toBe(350);
    expect(preco(alvoDoSkuML("1004-MAS", JAN))).toBe(350);
    expect(preco(alvoDoSkuML("1004-MAS", DEZ))).toContain("SKU-pai e as cores têm preço diferente"); // Natal 175 × 290
    expect(preco(alvoDoSkuML("4444-MAS", JAN))).toContain("SKU-pai");
  });
  test("anúncio: preço fixo do anúncio, variações com o mesmo preço, cores com preço diferente, modelo sem SKU", () => {
    expect(preco(alvoDoItem({ id: "MLB0000000000", sku: "QUALQUER", vars: [] }, JAN))).toBe(350);
    expect(preco(alvoDoItem({ id: "MLB1", sku: "1006-MAS", vars: [{ sku: "1006-MAS-CAFE-40" }, { sku: "1006-MAS-PRETO-41" }] }, JAN))).toBe(350);
    expect(preco(alvoDoItem({ id: "MLB2", sku: null, vars: [{ sku: "1004-MAS-BCO-40" }, { sku: "1004-MAS-OFF-40" }] }, DEZ))).toBe("cores com preços diferentes (175 / 290)");
    expect(preco(alvoDoItem({ id: "MLB3", sku: null, vars: [], titulo: "Tênis Clássico Masculino", cor: "MARINHO" }, JAN))).toBe(340);
    expect(preco(alvoDoItem({ id: "MLB4", sku: null, vars: [], titulo: "Outro" }, JAN))).toBe("anúncio sem SKU");
  });
});

describe("antes de 01/12/2026: a regra daquele tempo, congelada em historico.ts", () => {
  const NOV = dia("2026-11-15");
  test("data anterior à tabela única vai para a regra congelada (fora do portfólio), por SKU e por anúncio", () => {
    expect(preco(alvoDoSku("1001-MAS-TERRA-40", "", NOV))).toContain("não incluída no portfólio");
    expect(preco(alvoDoSkuML("1001-MAS-TERRA-40", NOV))).toContain("não incluída no portfólio");
    expect(preco(alvoDoItem({ id: "MLB0000000000", sku: "QUALQUER", vars: [] }, NOV))).toContain("não incluída no portfólio");
  });
});

describe("regras.exemplo.json: o arquivo que a pessoa edita", () => {
  const R = JSON.parse(readFileSync(join(import.meta.dir, "regras.exemplo.json"), "utf8"));
  test("todo preço é número maior que 1 e toda entrada tem explicação", () => {
    const entradas = [...R.fixoPorReferencia, ...R.fixoPorCor, ...R.fixoPorLinha, ...R.fixoPorAnuncioML];
    for (const e of entradas) { expect(typeof e.preco === "number" && e.preco > 1).toBe(true); expect(String(e.nota ?? "").length).toBeGreaterThan(3); }
    for (const c of R.chinelos) expect(c.preco > 1 && !!c.origem && !!(c.refComeca || c.refRegex)).toBe(true);
  });
  test("nenhuma referência aparece duas vezes no mesmo canal", () => {
    const vistos = new Set<string>();
    for (const e of R.fixoPorReferencia) for (const canal of e.canais?.length ? e.canais : ["ML", "OUTROS"]) {
      expect(vistos.has(`${e.ref}|${canal}`)).toBe(false);
      vistos.add(`${e.ref}|${canal}`);
    }
  });
  test("só existem os canais ML e OUTROS; as datas do Natal são válidas", () => {
    for (const e of [...R.fixoPorReferencia, ...R.fixoPorCor, R.palmilhaPeloTitulo]) for (const c of e.canais ?? []) expect(["ML", "OUTROS"]).toContain(c);
    expect(Date.parse(R.natal.de) < Date.parse(R.natal.ate)).toBe(true);
  });
});
