// bun test — regras do robô de estoque (regras.ts), sem rede.
import { describe, expect, test } from "bun:test";
import { avaliar, candidatosReposicao, montarMensagem, emPedacos, partesSku, ehQueimaOuOutlet, type Estado, type InfoPlanilha, type Item } from "./regras.ts";

const it_ = (sku: string, estoque: number, conta = "A", canal = "Mercado Livre", anuncio = "MLB1"): Item => ({ canal, conta, anuncio, titulo: "", sku, estoque });
const todas = new Set(["Mercado Livre A", "Mercado Livre B", "Site D"]);
const semPlanilha = (): InfoPlanilha => null;
const nunca = () => false;
const plan = (qtd: number, vende = true) => (): InfoPlanilha => ({ nome: "1002 MOSTARDA", qtd, vende });

/** Roda várias leituras em sequência, como o robô faria ao longo do dia. */
function rodar(leituras: Item[][], planilha = semPlanilha, lidas = todas) {
  let estado: Estado = {};
  const saidas = leituras.map((itens) => { const r = avaliar(itens, estado, lidas, planilha, nunca); estado = r.estado; return r; });
  return { saidas, estado };
}
const tipos = (r: { avisos: { tipo: string }[] }) => r.avisos.map((a) => a.tipo);

describe("estoque infinito", () => {
  test("1ª rodada só grava a base, sem aviso", () => {
    const { saidas } = rodar([[it_("1001-MAS-PRETO-40", 0), it_("1001-MAS-PRETO-41", 50)]]);
    expect(saidas[0].primeira).toBe(true);
    expect(saidas[0].avisos).toEqual([]);
  });
  test("zerou: de 2000 para 0 avisa uma vez; continuar em 0 não repete", () => {
    const { saidas } = rodar([[it_("1001-MAS-PRETO-40", 2000)], [it_("1001-MAS-PRETO-40", 0)], [it_("1001-MAS-PRETO-40", 0)]]);
    expect(tipos(saidas[1])).toEqual(["ZEROU"]);
    expect(saidas[2].avisos).toEqual([]);
  });
  test("acabando: cruza abaixo de 100 uma vez; 99↔101 não repete; repôs (2000) = voltou", () => {
    const { saidas } = rodar([[it_("X-1", 500)], [it_("X-1", 99)], [it_("X-1", 101)], [it_("X-1", 98)], [it_("X-1", 2000)], [it_("X-1", 90)]]);
    expect(saidas.map(tipos)).toEqual([[], ["ACABANDO"], [], [], ["VOLTOU"], ["ACABANDO"]]);
  });
  test("acabando e depois zerou: os dois avisos; repôs = voltou", () => {
    const { saidas } = rodar([[it_("X-1", 200)], [it_("X-1", 40)], [it_("X-1", 0)], [it_("X-1", 2000)]]);
    expect(saidas.map(tipos)).toEqual([[], ["ACABANDO"], ["ZEROU"], ["VOLTOU"]]);
  });
  test("estoque real (grade da LIQUIDA) vendendo o último par não avisa", () => {
    const { saidas } = rodar([[it_("1003-MAS-MARROM-44", 2)], [it_("1003-MAS-MARROM-44", 1)], [it_("1003-MAS-MARROM-44", 0)]], plan(1));
    expect(saidas.flatMap(tipos)).toEqual([]);
  });
});

describe("zerado com par na planilha", () => {
  test("já zerado no começo entra na lista de abertura, sem aviso; continua na lista", () => {
    const { saidas } = rodar([[it_("1002-MAS-MOST-38", 0)], [it_("1002-MAS-MOST-38", 0)]], plan(5));
    expect(saidas[0].pendentes.length).toBe(1);
    expect(saidas[1].avisos).toEqual([]);
    expect(saidas[1].pendentes.length).toBe(1);
  });
  test("anúncio novo criado com 0 e a planilha tem par: avisa (pendente) e, quando recebe estoque, voltou", () => {
    const { saidas } = rodar([[it_("A-38", 2000)], [it_("A-38", 2000), it_("1004-GRAY-38", 0, "C", "TikTok")], [it_("A-38", 2000), it_("1004-GRAY-38", 8, "C", "TikTok")]],
      plan(8), new Set(["Mercado Livre A", "TikTok C"]));
    expect(saidas.map(tipos)).toEqual([[], ["PENDENTE"], ["VOLTOU"]]);
  });
  test("estoque infinito que zerou com par na planilha: um aviso só (ZEROU, com a planilha)", () => {
    const { saidas } = rodar([[it_("1002-MAS-MOST-38", 2000)], [it_("1002-MAS-MOST-38", 0)]], plan(5));
    expect(tipos(saidas[1])).toEqual(["ZEROU"]);
    expect(saidas[1].avisos[0].planilha).toBe(5);
  });
  test("cadastro duplicado zerado, com outro da mesma conta vendendo o tamanho, não é pendente", () => {
    const pl = (it: Item): InfoPlanilha => ({ nome: "1005 Cinza/Branco", qtd: 11, vende: true });
    const velho = it_("1005-MAS-CINZA-40", 0, "A", "Site", "111"), novo = it_("1005-MAS-CIN-BCO-OCE-40", 9988, "A", "Site", "222");
    expect(avaliar([velho, novo], {}, new Set(["Site A"]), pl, nunca).pendentes).toEqual([]);
    expect(avaliar([velho], {}, new Set(["Site A"]), pl, nunca).pendentes.length).toBe(1);
  });
  test("saiu da lista por regra nova, continuando em 0, não vira 'voltou'", () => {
    const e1 = avaliar([it_("1002-MAS-MOST-38", 0)], {}, todas, plan(5), nunca).estado;
    const e2 = avaliar([it_("1002-MAS-MOST-38", 0)], e1, todas, plan(5), nunca).estado;
    expect(avaliar([it_("1002-MAS-MOST-38", 0)], e2, todas, plan(0), nunca).avisos).toEqual([]);
  });
  test("linha que não vende no canal (feminino LIQUIDA zerado no marketplace) não é pendente", () => {
    const { saidas } = rodar([[it_("1101-FEM-MEL-37", 0)]], plan(3, false));
    expect(saidas[0].pendentes).toEqual([]);
  });
  test("planilha não veio: o pendente fica como estava e não vira 'voltou'", () => {
    let estado = avaliar([it_("1002-MAS-MOST-38", 0)], {}, todas, plan(5), nunca).estado;
    const r = avaliar([it_("1002-MAS-MOST-38", 0)], estado, todas, semPlanilha, nunca, false);
    expect(r.avisos).toEqual([]);
    expect(r.estado[Object.keys(r.estado)[0]].p).toBe(1);
  });
});

describe("contas e exceções", () => {
  test("conta que não foi lida fica como estava (não vira 'zerou' nem some)", () => {
    const r1 = avaliar([it_("X-1", 2000), it_("Y-1", 2000, "B")], {}, todas, semPlanilha, nunca);
    const r2 = avaliar([it_("X-1", 2000)], r1.estado, new Set(["Mercado Livre A"]), semPlanilha, nunca);
    expect(r2.avisos).toEqual([]);
    expect(Object.keys(r2.estado).length).toBe(2);
    expect(r2.estado["Mercado Livre|B|MLB1|Y-1"].e).toBe(2000);
  });
  test("ignorar não avisa, mas guarda o estado", () => {
    const r1 = avaliar([it_("1006-MAS-PTO-40", 2000)], {}, todas, semPlanilha, nunca);
    const r2 = avaliar([it_("1006-MAS-PTO-40", 0)], r1.estado, todas, semPlanilha, () => true);
    expect(r2.avisos).toEqual([]);
    expect(r2.estado["Mercado Livre|A|MLB1|1006-MAS-PTO-40"].e).toBe(0);
  });
});

describe("queima de estoque e outlet não avisam", () => {
  test("linha ciano da planilha (LIQUIDA/QUEIMA), categoria Outlet do site e título com outlet/queima", () => {
    expect(ehQueimaOuOutlet(it_("1003-MAS-MARROM-44", 0), "LIQUIDA")).toBe(true);
    expect(ehQueimaOuOutlet({ ...it_("1007-MAS-CAFE-40", 0, "A", "Site"), categorias: ["Masculino", "Outlet"] })).toBe(true);
    expect(ehQueimaOuOutlet({ ...it_("1101-FEM-MEL-37", 0, "D", "Site"), categorias: ["OUTLET"] })).toBe(true);
    expect(ehQueimaOuOutlet({ ...it_("X-1", 0), titulo: "Bota Queima de Estoque" })).toBe(true);
    expect(ehQueimaOuOutlet({ ...it_("1002-MAS-MOST-38", 0), categorias: ["Masculino", "Botas e Coturnos"] }, "COMUM")).toBe(false);
  });
});

describe("mensagem", () => {
  test("agrupa por produto, com numerações e contas", () => {
    const { saidas } = rodar([
      [it_("1002-MAS-MOST-38", 2000), it_("1002-MAS-MOST-37", 2000, "B"), it_("1001-MAS-AREIA-41", 465, "B")],
      [it_("1002-MAS-MOST-38", 0), it_("1002-MAS-MOST-37", 0, "B"), it_("1001-MAS-AREIA-41", 98, "B")],
    ], (): InfoPlanilha => null);
    const txt = montarMensagem({ data: "24/11", avisos: saidas[1].avisos, falhas: ["Shopee C (timeout)"] });
    expect(txt).toContain("<b>1002 MOST</b> nº 37 38 — ML A, ML B");
    expect(txt).toContain("<b>1001 AREIA</b> nº 41 — ML B (menor: 98)");
    expect(txt).toContain("Não consegui ler Shopee C");
    expect(txt).not.toMatch(/\d{1,2}:\d{2}/); // sem hora
  });
  test("nada novo = sem mensagem", () => {
    expect(montarMensagem({ data: "24/11", avisos: [], falhas: [] })).toBe("");
  });
  test("mensagem grande é cortada sem quebrar linha", () => {
    const t = Array.from({ length: 300 }, (_, i) => `linha ${i} ${"x".repeat(30)}`).join("\n");
    const ps = emPedacos(t);
    expect(ps.length).toBeGreaterThan(1);
    expect(ps.every((p) => p.length <= 3800)).toBe(true);
    expect(ps.join("\n")).toBe(t);
  });
  test("SKU antigo da loja C e conjugado", () => {
    expect(partesSku("MAS1002PRETO-38")).toEqual({ ref: "1002", cor: "PRETO", tam: "38" });
    expect(partesSku("1102-FEM-ROSE-38/39").tam).toBe("38/39");
  });
});

describe("nº 33 feminino: vende só o que a planilha tem (decidido em 25/11/2026)", () => {
  const real = (qtd: number, vende = true) => (): InfoPlanilha => ({ nome: "1103 Preto", qtd, vende, real: true });
  test("mais no canal do que na planilha = ACIMA em TODA rodada enquanto durar", () => {
    const { saidas } = rodar([[it_("1103-FEM-PTO-33", 2000)], [it_("1103-FEM-PTO-33", 2000)], [it_("1103-FEM-PTO-33", 6)]], real(6));
    expect(saidas.map((s) => s.acima.length)).toEqual([1, 1, 0]);
  });
  test("planilha 0 e canal com estoque = ACIMA; canal 0 = nada", () => {
    const { saidas } = rodar([[it_("1104-FEM-PTO-33", 1000)], [it_("1104-FEM-PTO-33", 0)]], real(0));
    expect(saidas.map((s) => s.acima.length)).toEqual([1, 0]);
    expect(saidas[1].avisos).toEqual([]);
  });
  test("zerado com par na planilha = venda perdida, mesmo com estoque real (não infinito)", () => {
    const { saidas } = rodar([[it_("1103-FEM-PTO-33", 6)], [it_("1103-FEM-PTO-33", 0)]], real(6));
    expect(saidas[1].pendentes.length).toBe(1);
    expect(tipos(saidas[1])).toEqual(["PENDENTE"]);
  });
  test("pares no FULL da Dafiti não contam como acima da planilha", () => {
    const d: Item = { ...it_("1105-FEM-PTO-33", 2, "A", "Dafiti", "123456"), full: 2 };
    const { saidas } = rodar([[d]], real(0), new Set(["Dafiti A"]));
    expect(saidas[0].acima.length).toBe(0);
  });
  test("ignorado (ignorar.txt) não esconde o ACIMA: vender o que não tem é pior", () => {
    const r = avaliar([it_("1106-FEM-PTO-33", 2000)], {}, todas, real(1), () => true);
    expect(r.acima.length).toBe(1);
  });
  test("mensagem: o bloco 'vendendo o que não tem' vem primeiro e sai mesmo sem novidade", () => {
    const r = avaliar([it_("1105-FEM-PTO-33", 2000)], { "Mercado Livre|A|MLB1|1105-FEM-PTO-33": { e: 2000, max: 2000 } }, todas, real(0), nunca);
    const txt = montarMensagem({ data: "25/11", avisos: r.avisos, falhas: [], acima: r.acima });
    expect(txt).toContain("Vendendo o que não tem");
    expect(txt).toContain("planilha tem 0 par(es)");
  });
});

test("33 feminino descendo de 2000 para a planilha (6) não vira 'acabando' nem 'zerou'", () => {
  const real = (): InfoPlanilha => ({ nome: "1103 Preto", qtd: 6, vende: true, real: true });
  const { saidas } = rodar([[it_("1103-FEM-PTO-33", 2000)], [it_("1103-FEM-PTO-33", 6)], [it_("1103-FEM-PTO-33", 3)]], real);
  expect(saidas.flatMap(tipos)).toEqual([]);
});

describe("de hora em hora + resumo das 16h40 (pedido do dono, 25/11/2026)", () => {
  const real = (qtd: number) => (): InfoPlanilha => ({ nome: "1103 Preto", qtd, vende: true, real: true });
  test("'vendendo o que não tem': acima = todos enquanto durar; acimaNovos = só quando aparece (ou volta a aparecer)", () => {
    const l = (n: number) => [it_("1103-FEM-PTO-33", n)];
    const { saidas } = rodar([l(2000), l(2000), l(6), l(2000)], real(6));
    expect(saidas.map((s) => s.acima.length)).toEqual([1, 1, 0, 1]);
    expect(saidas.map((s) => s.acimaNovos.length)).toEqual([1, 0, 0, 1]);
  });
  test("sem planilha o 'já avisado' fica como estava (não repete quando a planilha volta)", () => {
    const r1 = avaliar([it_("1103-FEM-PTO-33", 2000)], {}, todas, real(6), nunca);
    const r2 = avaliar([it_("1103-FEM-PTO-33", 2000)], r1.estado, todas, semPlanilha, nunca, false);
    const r3 = avaliar([it_("1103-FEM-PTO-33", 2000)], r2.estado, todas, real(6), nunca);
    expect([r1.acimaNovos.length, r3.acima.length, r3.acimaNovos.length]).toEqual([1, 1, 0]);
  });
  test("baixos = estoque infinito abaixo de 100 agora (tenha aviso aberto ou não); ignorado e 33 feminino não entram", () => {
    const { saidas } = rodar([[it_("1001-MAS-AREIA-41", 2000), it_("1001-MAS-AREIA-42", 2000)], [it_("1001-MAS-AREIA-41", 98), it_("1001-MAS-AREIA-42", 300)], [it_("1001-MAS-AREIA-41", 97), it_("1001-MAS-AREIA-42", 300)]]);
    expect(saidas.map((s) => s.baixos.length)).toEqual([0, 1, 1]);
    expect(avaliar([it_("1006-MAS-PTO-40", 50)], { "Mercado Livre|A|MLB1|1006-MAS-PTO-40": { e: 2000, max: 2000 } }, todas, semPlanilha, () => true).baixos).toEqual([]);
  });
  test("resumo sai mesmo sem novidade, com o que está zerado, o que está baixo e quantos foram conferidos", () => {
    const vazio = montarMensagem({ data: "25/11", avisos: [], falhas: [], resumo: true, pendentes: [], baixos: [], conferido: "Conferi 28.288 tamanhos à venda em 20 contas." });
    expect(vazio).toContain("Resumo do estoque nos canais");
    expect(vazio).toContain("Nenhum tamanho zerado no canal com par na planilha");
    expect(vazio).toContain("Conferi 28.288 tamanhos à venda em 20 contas.");
    expect(vazio).not.toMatch(/\d{1,2}:\d{2}/); // sem hora
    const { saidas } = rodar([[it_("1002-MAS-MOST-38", 2000), it_("1001-MAS-AREIA-41", 2000)], [it_("1002-MAS-MOST-38", 0), it_("1001-MAS-AREIA-41", 98)]], plan(5));
    const txt = montarMensagem({ data: "25/11", avisos: [], falhas: [], resumo: true, pendentes: saidas[1].pendentes, baixos: saidas[1].baixos });
    expect(txt).toContain("Zerados no canal, com par na planilha");
    expect(txt).toContain("Abaixo de 100 agora");
  });
  test("fora do resumo, nada novo continua sem mensagem (a lista do dia saiu da 1ª rodada da manhã)", () => {
    const { saidas } = rodar([[it_("1002-MAS-MOST-38", 0)], [it_("1002-MAS-MOST-38", 0)]], plan(5));
    expect(montarMensagem({ data: "25/11", avisos: saidas[1].avisos, falhas: [], pendentes: saidas[1].pendentes, baixos: saidas[1].baixos })).toBe("");
  });
});

// Item 7 da lista do dono: reposição automática só do que parou em poucas contas e segue vendendo nas outras.
describe("reposição", () => {
  const CONTAS = ["TikTok A", "TikTok B", "TikTok C", "Shopee A", "Shopee B", "Mercado Livre A", "Mercado Livre B", "Site A"];
  const lidas = new Set(CONTAS);
  const item = (conta: string, estoque: number, sku = "1004-MAS-PRETO-40", anuncio = "A"): Item => { const [canal, ...resto] = conta.startsWith("Mercado") ? ["Mercado Livre", conta.split(" ")[2]] : conta.split(" "); return { canal, conta: resto.join(" "), anuncio: `${anuncio}-${conta}`, titulo: "", sku, estoque }; };
  const planilha = (qtd: number, vende = true, real = false) => (): InfoPlanilha => ({ nome: "1004 PRETO", qtd, vende, real });
  /** Todas as contas com 2.000 na 1ª leitura; a 2ª leitura é a que se quer avaliar. */
  const depois = (segunda: Item[], pl = planilha(8), ignorar: (it: Item) => boolean = () => false) => {
    const primeira = CONTAS.map((c) => item(c, 2000));
    const r1 = avaliar(primeira, {}, lidas, pl, ignorar);
    const r2 = avaliar(segunda, r1.estado, lidas, pl, ignorar);
    return candidatosReposicao(segunda, r2.estado, lidas, pl, ignorar);
  };
  const comUmaZerada = (zerada: string, estoque = 0) => CONTAS.map((c) => item(c, c === zerada ? estoque : 2000));

  test("zerou numa conta só e vende nas outras 7: repõe no teto que tinha", () => {
    const r = depois(comUmaZerada("TikTok C"));
    expect(r.map((x) => `${x.item.canal} ${x.item.conta} → ${x.teto}`)).toEqual(["TikTok C → 2000"]);
    expect(r[0].vendendoEm).toBe(7);
  });
  test("abaixo de 100 numa conta só também repõe", () => {
    expect(depois(comUmaZerada("Shopee A", 40)).length).toBe(1);
  });
  test("zerou em todas as contas (decisão): não repõe nada", () => {
    expect(depois(CONTAS.map((c) => item(c, 0)))).toEqual([]);
  });
  test("só site: zerado em todos os marketplaces e vendendo no site não repõe", () => {
    expect(depois(CONTAS.map((c) => item(c, c === "Site A" ? 2000 : 0)))).toEqual([]);
  });
  test("parado em 3 contas já é demais: não repõe", () => {
    expect(depois(CONTAS.map((c) => item(c, ["TikTok A", "TikTok B", "TikTok C"].includes(c) ? 0 : 2000)))).toEqual([]);
  });
  test("planilha sem par, linha que não vende, tamanho sem reposição e ignorar.txt ficam de fora", () => {
    const leitura = comUmaZerada("TikTok C");
    expect(depois(leitura, planilha(0))).toEqual([]);
    expect(depois(leitura, planilha(8, false))).toEqual([]);
    expect(depois(leitura, planilha(8, true, true))).toEqual([]);
    expect(depois(leitura, planilha(8), (it) => it.sku.startsWith("1004"))).toEqual([]);
  });
  test("outro anúncio da mesma conta já vende o tamanho: não repõe o duplicado", () => {
    expect(depois([...comUmaZerada("TikTok C"), item("TikTok C", 2000, "1004-MAS-PRETO-40", "B")])).toEqual([]);
  });
  test("tamanho que nunca teve estoque infinito nesse anúncio não repõe", () => {
    const leitura = [...CONTAS.map((c) => item(c, 2000)), item("Shopee A", 0, "1004-MAS-PRETO-41", "NOVO")];
    const pl = planilha(8);
    const r = avaliar(leitura, {}, lidas, pl, () => false);
    expect(candidatosReposicao(leitura, r.estado, lidas, pl, () => false)).toEqual([]);
  });
});
