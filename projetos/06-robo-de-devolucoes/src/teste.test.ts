// bun test   (na pasta do projeto) — pedidos, notas, SKUs, clientes e valores são fictícios
import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { MOTIVO, motivoDafiti, motivoEquipe, motivoML, motivoShopee, motivoTikTok } from "./motivos.ts";
import { marcaRobo, mesesParaLer, normPedido, planejar, type LinhaAba, type NotaEnriquecida } from "./plano.ts";
import { lerCsvStatus, lerZip, reclamacaoQueVale, situacaoML } from "./canais.ts";
import { canalDoCodigo, textoLivreDoXml } from "./softup.ts";
import { anteriorDe, mesCheio, montarTrocas, periodoDoArquivo, periodosFechados, quinzena } from "./fechamento.ts";

describe("motivos", () => {
  test("ML: nomes reais vistos em 03/10/2026", () => {
    expect(motivoML("repentant_buyer")).toBe(MOTIVO.NAO_GOSTOU); // decisão de 03/10/2026
    expect(motivoML("smaller_than_expected_fashion")).toBe(MOTIVO.PEQUENO);
    expect(motivoML("not_match_size_guide_fashion")).toBe(MOTIVO.NAO_SERVIU);
    expect(motivoML("different_color_or_size_fashion")).toBe(MOTIVO.ENVIADO_ERRADO);
    expect(motivoML("different_color_or_size_fashion_change")).toBe(MOTIVO.ENVIADO_ERRADO);
    expect(motivoML("broken_item_fashion")).toBe(MOTIVO.DEFEITO);
    expect(motivoML("damaged_package_broken_item_fashion")).toBe(MOTIVO.DEFEITO);
    expect(motivoML("different_than_published")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoML("delivered_but_not_receive_package")).toBe(MOTIVO.INSUCESSO);
    expect(motivoML("empty_box")).toBe(""); // sem tradução segura: equipe decide
  });
  test("TikTok", () => {
    expect(motivoTikTok("buyer_return_and_refund_item_doesn't_fit")).toBe(MOTIVO.NAO_SERVIU);
    expect(motivoTikTok("ecom_order_delivered_refund_reason_defective")).toBe(MOTIVO.DEFEITO);
    expect(motivoTikTok("ecom_order_delivered_refund_and_return_reason_otherstypedamaged_latam")).toBe(MOTIVO.DEFEITO);
    expect(motivoTikTok("ecom_order_delivered_refund_reason_not_received")).toBe(MOTIVO.INSUCESSO);
    expect(motivoTikTok("ecom_order_delivered_refund_and_return_reason_no_need")).toBe(MOTIVO.NAO_NECESSARIO);
    expect(motivoTikTok("buyer_return_and_refund_color_or_pattern_not_as_expected")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoTikTok("buyer_return_and_refund_fabric,_material_or_style_not_as_expected")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoTikTok("ecom_order_delivered_refund_and_return_reason_not_match_description")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoTikTok("system_refund_sample_buy_now_refund_later")).toBe("");
  });
  test("Dafiti: motivos do STATUS_DE_DEVOLUCAO", () => {
    expect(motivoDafiti("FICOU GRANDE")).toBe(MOTIVO.GRANDE);
    expect(motivoDafiti("FICOU PEQUENO")).toBe(MOTIVO.PEQUENO);
    expect(motivoDafiti("PREFIRO OUTRO PRODUTO")).toBe(MOTIVO.PREFERE);
    expect(motivoDafiti("NÃO GOSTEI DA COR")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoDafiti("ABAIXO DAS EXPECTATIVAS")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoDafiti("RECEBI ERRADO")).toBe(MOTIVO.ENVIADO_ERRADO);
    expect(motivoDafiti("PRODUTO MAIS BARATO EM OUTRA LOJA")).toBe(MOTIVO.BARATO);
    expect(motivoDafiti("INSATISFAÇÃO COM TAMANHO/COR")).toBe(MOTIVO.NAO_SERVIU);
    expect(motivoDafiti("ESTÁ COM DEFEITO SEM USO")).toBe(MOTIVO.DEFEITO);
  });
  test("texto da equipe nos dados complementares da nota (desde 05/10/2026)", () => {
    const xml = (t: string) => `<NFe><infAdic><infAdFisco>${t}</infAdFisco></infAdic></NFe>`;
    // padrão que a SoftUp põe sozinha: não é motivo
    expect(textoLivreDoXml(xml("TOTAL APROXIMADO DE TRIBUTOS NACIONAIS R$ 10.00 E TRIBUTOS FEDERAIS R$ 20.00 - Pedido Web Nº 1234567 -"))).toBe("");
    expect(textoLivreDoXml(xml("TOTAL APROXIMADO DE TRIBUTOS NACIONAIS R$ 30.00 E TRIBUTOS FEDERAIS R$ 40.00- Pedido Web Nº: 7654321 -"))).toBe("");
    // o 1º caso real (uma nota do site)
    expect(textoLivreDoXml(xml("Nao quer mais o produto -"))).toBe("Nao quer mais o produto");
    // motivo escrito junto do padrão
    expect(textoLivreDoXml(xml("TOTAL APROXIMADO DE TRIBUTOS NACIONAIS R$ 50.00 E TRIBUTOS FEDERAIS R$ 60.00 - Pedido Web Nº 123456 - FICOU GRANDE, TROCOU PELO 41")))
      .toBe("FICOU GRANDE, TROCOU PELO 41");
    expect(textoLivreDoXml(`<infAdic><infCpl>Defeito: sola descolando</infCpl></infAdic>`)).toBe("Defeito: sola descolando");
    expect(textoLivreDoXml("<NFe></NFe>")).toBe("");
    // rótulo genérico que a equipe escrevia antes (22 notas em set–out/2026): não é motivo
    for (const t of ["DEVOLUÇÃO", "DEVOLUÇAÕ", "DEVOLUÇAO", "devolução", "Devolução de mercadoria", "TROCA"]) expect(textoLivreDoXml(xml(t))).toBe("");
    expect(textoLivreDoXml(xml("Devolução: ficou grande"))).toBe("Devolução: ficou grande");
  });
  test("motivo escrito pela equipe → lista da planilha", () => {
    expect(motivoEquipe("Nao quer mais o produto")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoEquipe("FICOU GRANDE, TROCOU PELO 41")).toBe(MOTIVO.GRANDE);
    expect(motivoEquipe("ficou apertado no peito do pé")).toBe(MOTIVO.PEQUENO);
    expect(motivoEquipe("Defeito: sola descolando")).toBe(MOTIVO.DEFEITO);
    expect(motivoEquipe("mandamos errado, era 42 e foi 44")).toBe(MOTIVO.ENVIADO_ERRADO);
    expect(motivoEquipe("cliente devolveu outro tênis (de outra marca)")).toBe("Enviado errado (cliente enviou outro produto)");
    expect(motivoEquipe("pedido cancelado antes de sair")).toBe(MOTIVO.CANCELADO);
    expect(motivoEquipe("preferiu outro modelo")).toBe(MOTIVO.PREFERE);
    expect(motivoEquipe("arrependimento")).toBe(MOTIVO.ARREPENDIMENTO);
    expect(motivoEquipe("não gostou da cor")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoEquipe("cliente ligou e pediu reembolso")).toBe(""); // sem tradução segura: fica em branco, texto em Detalhes
  });
  test("Shopee: código + texto do comprador (textos no estilo dos casos reais, ago–out/2026)", () => {
    expect(motivoShopee("ITEM_NOT_FIT", "ficou folgado, vou pedir um número abaixo")).toBe(MOTIVO.GRANDE);
    expect(motivoShopee("ITEM_NOT_FIT", "a tira ficou larga e sai do pé")).toBe(MOTIVO.GRANDE);
    expect(motivoShopee("ITEM_NOT_FIT", "Muito grande, não serviu")).toBe(MOTIVO.GRANDE);
    expect(motivoShopee("ITEM_NOT_FIT", "pedi o meu número e o pé nem entrou")).toBe(MOTIVO.PEQUENO);
    expect(motivoShopee("ITEM_NOT_FIT", "quero devolver, ficou pequena")).toBe(MOTIVO.PEQUENO);
    expect(motivoShopee("ITEM_NOT_FIT", "preciso de uma maior")).toBe(MOTIVO.PEQUENO);
    expect(motivoShopee("ITEM_NOT_FIT", "O produto não serviu.")).toBe(MOTIVO.NAO_SERVIU);
    expect(motivoShopee("FUNCTIONAL_DMG", "solado torto")).toBe(MOTIVO.DEFEITO);
    expect(motivoShopee("DAMAGED_OTHERS", "chegou amassado")).toBe(MOTIVO.DEFEITO);
    expect(motivoShopee("WRONG_ITEM", "o produto é diferente do anúncio, acabamento ruim")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoShopee("WRONG_ITEM", "veio outra cor")).toBe(MOTIVO.ENVIADO_ERRADO);
    expect(motivoShopee("CHANGE_MIND", "Eu mudei de ideia sobre o produto")).toBe(MOTIVO.NAO_GOSTOU);
    expect(motivoShopee("CHANGE_MIND", "comprei duas vezes sem querer")).toBe(MOTIVO.ARREPENDIMENTO);
    expect(motivoShopee("CHANGE_MIND", "a qualidade não é o que eu esperava")).toBe(MOTIVO.NAO_GOSTOU);
  });
  test("canal pelo código da DEV", () => {
    expect(canalDoCodigo("DEV ML")).toBe("Mercado Livre");
    expect(canalDoCodigo("DEV DEV ML")).toBe("Mercado Livre");
    expect(canalDoCodigo("DEV DAFITI")).toBe("Dafiti");
    expect(canalDoCodigo("DEV NETSHO")).toBe("Netshoes");
    expect(canalDoCodigo("DEV Shein")).toBe("Shein");
    expect(canalDoCodigo("DEV Shopee")).toBe("Shopee");
    expect(canalDoCodigo("DEV TikTok")).toBe("TikTok");
    expect(canalDoCodigo("DEV XPTO")).toBe("");
  });
});

describe("relatório quinzenal (fechamento.ts)", () => {
  test("nomes iguais aos de agosto/2026", () => {
    expect(quinzena(2026, 8, 1).arquivo).toBe("Trocas Devolucoes - AGOSTO 01 a 15-2026 DETALHADO.xlsx");
    expect(quinzena(2026, 8, 2).arquivo).toBe("Trocas Devolucoes - AGOSTO 16 a 31-2026 DETALHADO.xlsx");
    expect(mesCheio(2026, 8).arquivo).toBe("Trocas Devolucoes - AGOSTO 2026 DETALHADO.xlsx");
    expect(quinzena(2026, 9, 2).fim).toBe("2026-09-30");
    expect(quinzena(2028, 2, 2).fim).toBe("2028-02-29"); // bissexto
    expect(mesCheio(2027, 3).rotulo).toBe("MARÇO 2027");
  });
  test("calendário: dia 16 fecha 01–15; dia 1º fecha 16–fim e o mês", () => {
    const r = (hoje: string) => periodosFechados(hoje, "2026-10-01").map((p) => p.rotulo);
    expect(r("2026-10-15")).toEqual([]);
    expect(r("2026-10-16")).toEqual(["OUTUBRO 01 a 15-2026"]);
    expect(r("2026-10-31")).toEqual(["OUTUBRO 01 a 15-2026"]);
    expect(r("2026-11-01")).toEqual(["OUTUBRO 01 a 15-2026", "OUTUBRO 16 a 31-2026", "OUTUBRO 2026"]);
    expect(r("2027-01-16").slice(-4)).toEqual(["DEZEMBRO 01 a 15-2026", "DEZEMBRO 16 a 31-2026", "DEZEMBRO 2026", "JANEIRO 01 a 15-2027"]);
    expect(r("2026-10-06")).toEqual([]); // setembro não entra no automático
  });
  test("relatório anterior: mesmo tipo, o mais recente antes do início", () => {
    const pasta = ["Trocas Devolucoes - AGOSTO 01 a 15-2026 DETALHADO.xlsx", "Trocas Devolucoes - AGOSTO 16 a 31-2026 DETALHADO.xlsx",
      "Trocas Devolucoes - AGOSTO 2026 DETALHADO.xlsx", "Trocas Devolucoes - JULHO 2026 DETALHADO.xlsx", "DEV JULHO.xlsx", "Robo"];
    expect(anteriorDe(quinzena(2026, 10, 1), pasta)?.rotulo).toBe("AGOSTO 16 a 31-2026");
    expect(anteriorDe(mesCheio(2026, 10), pasta)?.rotulo).toBe("AGOSTO 2026");
    expect(anteriorDe(quinzena(2026, 8, 2), pasta)?.rotulo).toBe("AGOSTO 01 a 15-2026");
    expect(anteriorDe(quinzena(2026, 7, 1), pasta)).toBeNull();
    expect(periodoDoArquivo("Trocas Devolucoes - MARÇO 2027 DETALHADO.xlsx")?.inicio).toBe("2027-03-01");
  });
  test("junta as abas sem contar duas vezes a linha que a virada copiou", () => {
    const cab = ["Data devolução feita", "Data da venda", "Loja/Marketplace", "CNPJ", "Nº PEDIDO", "Nome Cliente", "Qtd", "Código/SKU ", "Motivo"];
    const out = {
      mes: "2026-10", existe: true, cabecalho: cab,
      linhas: [["01/10/2026", "", "", "Loja A", "100001", "CLIENTE 1", "1", "1001 PTO", "Não gostou do produto"],
        ["05/10/2026", "", "Site", "Loja A", "100002", "CLIENTE 2", "1", "1003", ""]],
    };
    const set = {
      mes: "2026-09", existe: true, cabecalho: [...cab.slice(0, 2), "Coluna nova", ...cab.slice(2)], // layout diferente
      linhas: [["01/10/2026", "", "x", "", "Loja A", "100001", "CLIENTE 1", "1", "1001 PTO", "Não gostou do produto"], // cópia da virada
        ["02/10/2026", "", "x", "Dafiti", "Loja A", "100003", "Cliente 3", "1", "1002-MAS-CAF-41", "Ficou grande"],      // só em setembro
        ["29/09/2026", "", "x", "ML", "Loja B", "100004", "Cliente 4", "1", "1004", "Ficou pequeno"]],                    // fora do período
    };
    const nov = { mes: "2026-11", existe: false, cabecalho: [], linhas: [] };
    const r = montarTrocas([set, out, nov], quinzena(2026, 10, 1));
    expect(r.linhas.map((l) => l[4])).toEqual(["100001", "100002", "100003"]);
    expect(r.linhas[2]).toEqual(["02/10/2026", "", "Dafiti", "Loja A", "100003", "Cliente 3", "1", "1002-MAS-CAF-41", "Ficou grande"]);
    expect(r.vizinhas).toEqual({ "2026-09": 1 });
    expect(() => montarTrocas([set], quinzena(2026, 10, 1))).toThrow(/2026-10/);
    // desde a v6 a exportação vem da linha 1: o topo (linhas 1–3) vai junto e a numeração bate com a planilha
    const comTopo = { ...out, linhaCabecalho: 4, grade: [["FINANCEIRO"], [""], ["R$ 0,00"], cab, ...out.linhas] };
    expect(montarTrocas([comTopo], quinzena(2026, 10, 1)).topo).toEqual([["FINANCEIRO"], [""], ["R$ 0,00"]]);
    expect(montarTrocas([out], quinzena(2026, 10, 1)).topo).toEqual([]); // v5: sem topo
  });
});

describe("arquivo STATUS_DE_DEVOLUCAO", () => {
  const csv = "﻿partition_field;custom_primary_key;codigo_do_seller;nome_do_seller;objeto_de_rastreio;descricao_do_evento;motivo_devolucao;data_do_evento;data_de_postagem;numero_do_pedido;src_status\n" +
    "X;BR00SELLERAP1BR123456;BR00SELLER;Loja A;AP1BR;DELIVERED;FICOU GRANDE;2026-09-25;2026-09-04;123456;returned\n";
  test("zip com deflate", () => {
    const dados = new TextEncoder().encode(csv);
    const comp = deflateRawSync(dados);
    const nome = new TextEncoder().encode("a.csv");
    const local = new Uint8Array(30 + nome.length);
    const dvL = new DataView(local.buffer);
    dvL.setUint32(0, 0x04034b50, true); dvL.setUint16(8, 8, true); dvL.setUint32(18, comp.length, true); dvL.setUint32(22, dados.length, true); dvL.setUint16(26, nome.length, true);
    local.set(nome, 30);
    const central = new Uint8Array(46 + nome.length);
    const dvC = new DataView(central.buffer);
    dvC.setUint32(0, 0x02014b50, true); dvC.setUint16(10, 8, true); dvC.setUint32(20, comp.length, true); dvC.setUint32(24, dados.length, true); dvC.setUint16(28, nome.length, true); dvC.setUint32(42, 0, true);
    central.set(nome, 46);
    const fim = new Uint8Array(22);
    const dvF = new DataView(fim.buffer);
    dvF.setUint32(0, 0x06054b50, true); dvF.setUint32(16, local.length + comp.length, true);
    const zip = new Uint8Array([...local, ...comp, ...central, ...fim]);
    expect(lerZip(zip)).toBe(csv.replace(/^﻿/, "")); // o TextDecoder já tira o BOM
  });
  test("csv", () => {
    const [l] = lerCsvStatus(csv);
    expect(l.pedido).toBe("123456");
    expect(l.motivo).toBe("FICOU GRANDE");
    expect(l.evento).toBe("DELIVERED");
    expect(l.rastreio).toBe("AP1BR");
  });
});

// casos reais de setembro/2026 (achado de 14/10/2026: o ML cancela o pedido ao fechar a reclamação de devolução)
describe("situação do pedido no ML", () => {
  const devolvida = { type: "returns", reason_id: "PDD9939", resolution: { reason: "item_returned" } };
  test("cancelado pela reclamação depois da entrega = devolução com o motivo da reclamação", () => {
    const o = { status: "cancelled", tags: ["delivered", "not_paid"], cancel_detail: { code: "mediations", description: "Mediations cancel the order" } };
    expect(situacaoML(o, [devolvida])).toEqual({ tipo: "reclamacao", claim: devolvida });
  });
  test("vale a reclamação que terminou em devolução, não a que o cliente desistiu", () => {
    const desistiu = { type: "returns", reason_id: "PDD9977", resolution: { reason: "return_cancelled" } };
    const voltou = { type: "returns", reason_id: "PDD9977", resolution: { reason: "item_returned" } };
    expect(reclamacaoQueVale([desistiu, voltou])).toBe(voltou);
  });
  test("troca por mediação (\"Orders cannot determine a valid cause\") também é reclamação", () => {
    const troca = { type: "mediations", reason_id: "PDD9944", resolution: { reason: "item_changed" } };
    const o = { status: "cancelled", tags: ["delivered"], cancel_detail: { code: "unknown" } };
    expect(situacaoML(o, [troca])).toEqual({ tipo: "reclamacao", claim: troca });
  });
  test("desistência antes da entrega = CANCELADO", () => {
    const o = { status: "cancelled", tags: ["not_delivered"], cancel_detail: { code: "buyer_cancel_express", description: "There is a mediation with status cancel_purchase" } };
    expect(situacaoML(o, [{ type: "cancel_purchase", reason_id: "PNR9501", resolution: { reason: "coverage_decision" } }]).tipo).toBe("cancelado");
  });
  test("pacote que voltou sem ser entregue = insucesso na entrega", () => {
    const o = { status: "cancelled", tags: ["not_delivered"], cancel_detail: { code: "shipment_not_delivered", description: "The shipment was not delivered" } };
    expect(situacaoML(o, []).tipo).toBe("insucesso");
  });
  test("entregue, sem reclamação = sem motivo", () => {
    expect(situacaoML({ status: "paid", tags: ["delivered"] }, []).tipo).toBe("sem-reclamacao");
  });
});

const nota = (o: Partial<NotaEnriquecida> = {}): NotaEnriquecida => ({
  numero: 1001, nfe: "5001", data: "2026-10-02", dataVenda: "2026-09-10", canal: "Mercado Livre", conta: "Loja A", login: "A",
  pedido: "200001", aliases: ["200001", "300001"], cliente: "Cliente Exemplo", itens: [{ sku: "1002-FEM-PTO-36", qtd: 1, valor: 100 }],
  motivo: MOTIVO.NAO_GOSTOU, tipo: "Devolução", detalheCanal: "ML: não quero mais", ...o,
});
const linha = (o: Partial<LinhaAba> = {}): LinhaAba => ({
  mes: "2026-10", linha: 20, pedido: "", sku: "", dataVenda: "", motivo: "", detalhes: "", valorNF: "", devolucaoEmitida: "", ...o,
});

describe("planejar", () => {
  test("pedido que a equipe não lançou vira linha nova, no mês da nota, com a marca do robô", () => {
    const p = planejar([nota()], []);
    expect(p.novas).toHaveLength(1);
    expect(p.novas[0].mes).toBe("2026-10");
    expect(p.novas[0].campos.detalhes).toStartWith(marcaRobo(1001));
    expect(p.novas[0].campos.valorNF).toBe(100);
    expect(p.novas[0].campos.devolucaoEmitida).toBe("Sim");
  });
  test("nota já gravada pelo robô não se repete", () => {
    const p = planejar([nota()], [linha({ pedido: "200001", detalhes: `${marcaRobo(1001)} · ML: x` })]);
    expect(p.novas).toHaveLength(0);
    expect(p.jaLancadas).toHaveLength(1);
  });
  test("linha do robô sem motivo ganha o motivo quando ele aparece no canal (e só se ainda estiver vazia)", () => {
    const robo = linha({ linha: 30, pedido: "200001", detalhes: `${marcaRobo(1001)} · Dafiti: ...` });
    expect(planejar([nota()], [robo]).preencher).toEqual([{ mes: "2026-10", linha: 30, pedido: "200001", nota: 1001, campos: { motivo: MOTIVO.NAO_GOSTOU } }]);
    expect(planejar([nota()], [{ ...robo, motivo: "Defeito" }]).preencher).toHaveLength(0); // a equipe já escolheu: não mexe
    expect(planejar([nota({ motivo: "" })], [robo]).preencher).toHaveLength(0);
  });
  test("pedido lançado à mão: só completa o vazio, nunca sobrescreve", () => {
    const p = planejar([nota()], [linha({ pedido: " 200001 ", sku: "1002 preta", motivo: "Ficou grande", valorNF: "R$ 100,00" })]);
    expect(p.novas).toHaveLength(0);
    expect(p.preencher).toHaveLength(1);
    expect(p.preencher[0].campos).toEqual({ dataVenda: "2026-09-10", devolucaoEmitida: "Sim" });
  });
  test("pedido lançado nas duas abas (cópia da virada): completa a do mês da nota", () => {
    const n = nota({ data: "2026-10-05", pedido: "100001", aliases: ["100001"] });
    const set = linha({ mes: "2026-09", linha: 86, pedido: "100001" });
    const out = linha({ mes: "2026-10", linha: 7, pedido: "100001" });
    const p = planejar([n], [set, out]); // setembro vem primeiro na leitura, como no Web App
    expect(p.novas).toHaveLength(0);
    expect(p.preencher.map((x) => `${x.mes} L${x.linha}`)).toEqual(["2026-10 L7"]);
    // só existe no mês anterior (lançada antes da virada): completa essa mesmo
    expect(planejar([n], [set]).preencher.map((x) => `${x.mes} L${x.linha}`)).toEqual(["2026-09 L86"]);
  });
  test("nota com 2 pares e o valor inteiro numa linha da equipe: não completa o valor da outra (caso de set/2026)", () => {
    const n = nota({ canal: "Dafiti", pedido: "400001", aliases: ["400001"], itens: [{ sku: "1003-MAS-AZU-39", qtd: 1, valor: 150 }, { sku: "1003-MAS-CIN-39", qtd: 1, valor: 150 }] });
    const p = planejar([n], [
      linha({ mes: "2026-09", linha: 28, pedido: "400001", sku: "1003-MAS-AZU-39", valorNF: "R$ 300,00", devolucaoEmitida: "Sim" }),
      linha({ mes: "2026-09", linha: 29, pedido: "400001", sku: "1003-MAS-CIN-39", devolucaoEmitida: "Sim" }),
    ]);
    expect(p.preencher.every((x) => x.campos.valorNF === undefined)).toBe(true);
    // sem valor em nenhuma linha da equipe, cada uma recebe o valor do seu item
    const q = planejar([n], [linha({ mes: "2026-09", linha: 28, pedido: "400001", sku: "1003-MAS-AZU-39" }), linha({ mes: "2026-09", linha: 29, pedido: "400001", sku: "1003-MAS-CIN-39" })]);
    expect(q.preencher.map((x) => x.campos.valorNF)).toEqual([150, 150]);
  });
  test("ML: a equipe anotou o nº do pacote (pack_id), que vem como apelido do pedido (caso de set/2026)", () => {
    const n = nota({ pedido: "200002", aliases: ["200002", "300002", "200003"] });
    expect(planejar([n], [linha({ pedido: "200003", sku: "1004-MAS-TAB-39" })]).novas).toHaveLength(0);
  });
  test("acha o pedido por qualquer um dos números (ex.: Dafiti 46… × 26…)", () => {
    const n = nota({ canal: "Dafiti", pedido: "400002", aliases: ["400002", "500002"] });
    expect(planejar([n], [linha({ pedido: "500002" })]).novas).toHaveLength(0);
  });
  test("nota com 2 itens e a equipe lançou 1: grava só o que falta, casando pelo SKU", () => {
    const n = nota({ itens: [{ sku: "1005-MAS-PTO-42", qtd: 2, valor: 120 }, { sku: "1005-MAS-TAB-41", qtd: 1, valor: 120 }] });
    const p = planejar([n], [linha({ pedido: "200001", sku: "1005-MAS-TAB-41" })]);
    expect(p.novas.map((x) => x.campos.sku)).toEqual(["1005-MAS-PTO-42"]);
  });
  test("duas notas do mesmo pedido, uma linha da equipe: a segunda vira linha nova", () => {
    const a = nota({ numero: 1, itens: [{ sku: "A-1", qtd: 1, valor: 10 }] });
    const b = nota({ numero: 2, itens: [{ sku: "B-1", qtd: 1, valor: 20 }] });
    const p = planejar([a, b], [linha({ pedido: "200001", sku: "A-1" })]);
    expect(p.novas.map((x) => x.nota)).toEqual([2]);
  });
  test("normaliza pedido digitado com espaço, ponto ou zero à esquerda", () => {
    expect(normPedido(" 400003 ")).toBe("400003");
    expect(normPedido("0012.345-6")).toBe("123456");
  });
  test("meses lidos: o da nota e o anterior (virada de ano incluída)", () => {
    expect(mesesParaLer([{ data: "2026-10-02" }, { data: "2027-01-05" }])).toEqual(["2026-09", "2026-10", "2026-12", "2027-01"]);
  });
});
