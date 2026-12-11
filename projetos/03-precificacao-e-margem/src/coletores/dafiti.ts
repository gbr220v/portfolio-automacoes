// Coletor da Dafiti (A, C): cada item de pedido com a taxa real dos lançamentos do financeiro. Só leitura.
//
// Fontes (documentação da API do canal, "Taxa real por pedido"):
//   GET /v2/orders?dateStart&dateEnd&shipmentTypes[]=…(os 5)   pedidos pela data de criação, com TODOS os itens.
//        Sem o filtro de envio o FULL (shipment.type "warehouse") some da lista.
//   GET /v2/finance/transactions?statementType=marketplace|consignment&startDate&endDate
//        cada lançamento traz orderItemId (= linha), typeId/typeName e groupName. FULL fica no "consignment".
//   GET /v2/order/{id}/finance   resumo da própria Dafiti por pedido (transactionSummary): conferência do que foi somado.
//
// Na Dafiti 1 item do pedido = 1 unidade, e cada item tem os seus lançamentos. Não há rateio de pedido.
// Repasse = Σ lançamentos do item. bruto = paidPrice (= o "Item Price Credit" que entra na entrega).
// Antes da entrega só existe a Dafitilog: o resto é PREVISTO pela regra medida (ver `previsto`).
import { chamar, type Conta } from "../../../../compartilhado/canais/dafiti.ts";
import { diaBrasilia, r2, ratear, type ItemVendido } from "../tipos.ts";

const PARALELO = 5;
const ENVIOS = ["warehouse", "dropshipping", "crossdocking", "dropshipping_crossdocking", "crossdocking_dropshipping"];

// Regra medida nos pedidos de set–nov/2026 (contas A e C), usada só no previsto (bateu ao centavo em 671 de 673 itens
// pagos e liquidados de out–nov; os 2 fora são do FULL: Pick Fee avulsa e extravio com meia comissão):
//   comissão = taxa × (paidPrice + juros do parcelamento); a Dafiti cobra a comissão também sobre os juros que a
//   cliente pagou e depois devolve os juros inteiros no "Seller Credit Item" (= extraAttributes.installment_fee).
//   Envio próprio: 18% (GET /v2/seller/commissions: 18% em todas as categorias) + R$ 10,99 de Dafitilog por item.
//   FULL: 16% + R$ 9,00 por item (7,20 "Consignment  Service Fee" + 1,80 "Consignment Delivery Fee").
export const REGRA = {
  envio: { taxa: 0.18, fixo: { "CTE DAFITILOG ITEM": 10.99 } as Record<string, number> },
  FULL: { taxa: 0.16, fixo: { "Consignment  Service Fee": 7.2, "Consignment Delivery Fee": 1.8 } as Record<string, number> },
};

type Classe = "descontoLoja" | "comissao" | "tarifa" | "frete" | "outras" | "receita";

/** Em que campo do ItemVendido cada tipo de lançamento entra (typeId de GET /v2/finance/transaction/types). */
function classe(t: any): Classe {
  switch (t.typeId) {
    case 13: return "receita"; // Item Price Credit: o preço pago pela cliente, lançado na entrega
    case 15: case 16: case 75: case 76: return "comissao"; // Commission e o estorno (na devolução a Dafiti devolve só metade)
    case 7: case 8: case 77: // Shipping Fee (Item Level) = CTE DAFITILOG ITEM, lançada quando o item é enviado
    case 50: case 51: // Consignment Delivery Fee (FULL): Service Fee 7,20 + Delivery Fee 1,80
    case 34: case 35: case 52: // Pick/Pack Fee (FULL)
    case 3: case 4: case 18: case 21: case 22: case 27: case 28: case 33: case 41: case 46: case 49: case 63: case 78:
      return "tarifa";
    case 53: // Pick Fee Credit: no envio próprio é o estorno das cobranças repetidas de Return Delivery Fee
      return t.statementType === "consignment" ? "tarifa" : "frete";
    case 24: case 98: return "frete"; // Return Delivery Fee: frete da devolução cobrado da loja
    case 61: case 62: return "descontoLoja"; // Discount Fee
    default: return "outras"; // Seller Credit/Debit Item (juros do parcelamento), Return: Revenue, multa, extravio…
  }
}

const nomeDe = (t: any) => String(t.groupName || t.typeName).trim();
const iso = (s: string) => s.replace(/\.\d+(?=[+-]\d\d:\d\d$)/, ""); // "…10:46:04.000000-03:00" → "…10:46:04-03:00"
// devolução a caminho ou recebida; "return_waiting_for_approval" (pedida, não aprovada) e "return_rejected" seguem pagas
const DEVOLUCAO = new Set(["returned", "return_shipped_by_customer", "return_delivered"]);

async function pedidosDoPeriodo(conta: Conta, desde: string, ate: string): Promise<any[]> {
  const pedidos: any[] = [];
  for (let offset = 0; ; offset += 100) {
    const r: any = await chamar(conta, "/v2/orders", {
      cru: true, query: { dateStart: desde, dateEnd: ate, "shipmentTypes[]": ENVIOS, limit: 100, offset },
    });
    pedidos.push(...(r.items ?? []));
    if (!r.pagination?.hasNext) break; // a página pode vir com menos itens que o limit e ainda ter próxima
  }
  const vistos = new Set<number>();
  return pedidos.filter((o) => !vistos.has(o.id) && vistos.add(o.id));
}

/** Lançamentos do financeiro por item do pedido (orderItemId), sem repetir o mesmo lançamento (id). */
async function buscarLancamentos(conta: Conta, filtros: Record<string, any>[]): Promise<Map<number, any[]>> {
  const porItem = new Map<number, any[]>(), vistos = new Set<number>();
  for (const filtro of filtros)
    for (const statementType of ["marketplace", "consignment"]) // o FULL fica só no "consignment"
      for (let offset = 0; ; offset += 100) {
        const r: any = await chamar(conta, "/v2/finance/transactions", {
          cru: true, query: { ...filtro, statementType, limit: 100, offset, sort: "id" },
        });
        for (const t of r.items ?? []) {
          // mensalidade (Fee Fixo), multa, estúdio, adiantamento do FULL: são da conta, não de um pedido
          if (!t.orderItemId || vistos.has(t.id)) continue;
          vistos.add(t.id);
          (porItem.get(t.orderItemId) ?? porItem.set(t.orderItemId, []).get(t.orderItemId)!).push(t);
        }
        if ((r.items ?? []).length < 100) break;
      }
  return porItem;
}

/** Tudo de `desde` até agora: o lançamento da venda de hoje cai na entrega, e o da devolução semanas depois. */
const lancamentosDesde = (conta: Conta, desde: string) =>
  buscarLancamentos(conta, [{
    startDate: new Date(`${desde}T00:00:00-03:00`).toISOString(), // a API só aceita com milissegundos e Z
    endDate: new Date(Date.now() + 864e5).toISOString(),
  }]);

/** Os mesmos lançamentos pelo nº do pedido (outro caminho da API), 40 pedidos por chamada. */
const lancamentosDosPedidos = (conta: Conta, numeros: string[]) =>
  buscarLancamentos(conta, Array.from({ length: Math.ceil(numeros.length / 40) }, (_, n) => ({ "orderNumbers[]": numeros.slice(n * 40, n * 40 + 40) })));

/** O que a regra medida prevê para o item, sem nenhum lançamento: comissão, tarifa fixa e o crédito dos juros. */
export function previsto(i: any) {
  const regra = i.shipment?.type === "warehouse" ? REGRA.FULL : REGRA.envio;
  const juros = Number(i.extraAttributes?.installment_fee ?? 0);
  const bruto = Number(i.paidPrice);
  const comissao = r2(regra.taxa * (bruto + juros));
  const tarifa = r2(Object.values(regra.fixo).reduce((a, b) => a + b, 0));
  return { bruto, comissao, tarifa, juros, fixo: regra.fixo, repasse: r2(bruto - comissao - tarifa + juros) };
}

function linha(conta: string, o: any, i: any, lanc: any[]): ItemVendido {
  const soma = { descontoLoja: 0, comissao: 0, tarifa: 0, frete: 0, outras: 0, receita: 0 };
  const detalhe: Record<string, number> = {};
  let repasse = 0, estornoReceita = 0;
  for (const t of lanc) {
    const c = classe(t), v = Number(t.amount);
    repasse += v;
    if (c === "receita") { soma.receita += v; continue; }
    if (t.typeId === 14) estornoReceita += v; // Item Price (Return: Revenue): o preço devolvido à cliente
    soma[c] -= v; // lançamento de débito vem negativo; a taxa no ItemVendido é positiva (crédito fica negativo)
    detalhe[nomeDe(t)] = r2((detalhe[nomeDe(t)] ?? 0) - v);
  }
  const bruto = r2(Number(i.paidPrice));
  const receita = r2(soma.receita);
  const temReceita = lanc.some((t) => t.typeId === 13);

  let status: ItemVendido["status"] = "pago";
  if (i.status === "canceled") status = "cancelado";
  else if (i.status === "failed") status = receita + estornoReceita > 0 ? "pago" : "cancelado"; // extraviado e indenizado = pago
  else if (DEVOLUCAO.has(i.status)) status = "devolvido";

  let liquidado: boolean;
  if (status === "cancelado") liquidado = lanc.length > 0; // como no ML/Shopee; com Dafitilog já cobrada, o valor é final
  else if (status === "devolvido") liquidado = i.status === "returned" && estornoReceita < 0;
  else liquidado = temReceita && i.status !== "return_waiting_for_approval"; // devolução pedida: ainda pode estornar

  if (status === "pago" && !temReceita) {
    // ainda não entregue: o que já foi lançado (a Dafitilog sai no envio) + o previsto pela regra para o que falta
    const p = previsto(i);
    const ja = new Set(lanc.map(nomeDe));
    repasse += bruto;
    if (!lanc.some((t) => t.typeId === 16)) {
      soma.comissao += p.comissao; detalhe["Commission (previsto)"] = p.comissao; repasse -= p.comissao;
    }
    for (const [nome, valor] of Object.entries(p.fixo))
      if (!ja.has(nome)) { soma.tarifa += valor; detalhe[`${nome} (previsto)`] = valor; repasse -= valor; }
    if (p.juros && !lanc.some((t) => t.typeId === 36)) {
      soma.outras -= p.juros; detalhe["Seller Credit Item (previsto)"] = r2(-p.juros); repasse += p.juros;
    }
    detalhe.previsto = 1;
  }
  repasse = r2(repasse);
  // o que os lançamentos não explicam: cancelado (a cliente não pagou ou recebeu de volta) ou diferença a investigar
  const resto = r2(bruto - soma.descontoLoja - soma.comissao - soma.tarifa - soma.frete - soma.outras - repasse);
  if (resto) {
    const nome = status === "cancelado" || (status === "devolvido" && !temReceita) ? "nao_recebido" : "diferenca";
    soma.outras += resto;
    detalhe[nome] = r2((detalhe[nome] ?? 0) + resto);
  }
  return {
    canal: "DAFITI", conta, modalidade: i.shipment?.type === "warehouse" ? "FULL" : "", pedido: String(o.number),
    linha: String(i.id), data: iso(o.createdAt), status, statusCanal: i.status,
    sku: i.product?.sellerSku ?? "", titulo: i.product?.name ?? "", anuncio: i.product?.sku ?? "", quantidade: 1, bruto,
    descontoLoja: r2(soma.descontoLoja), comissao: r2(soma.comissao), tarifa: r2(soma.tarifa), frete: r2(soma.frete),
    outras: r2(soma.outras), repasse, liquidado, detalhe,
  };
}

const somaPedido = (o: any, porItem: Map<number, any[]>) =>
  r2((o.items ?? []).reduce((a: number, i: any) => a + (porItem.get(i.id) ?? []).reduce((b, t) => b + Number(t.amount), 0), 0));
const soFull = (o: any) => (o.items ?? []).every((i: any) => i.shipment?.type === "warehouse");

/** O total que a Dafiti dá para o pedido, por um caminho diferente da soma por data:
 *  - pedido com item de envio próprio: o resumo do próprio pedido (GET /v2/order/{id}/finance, transactionSummary);
 *  - pedido só FULL: esse resumo responde 404, então vale a busca dos lançamentos pelo nº do pedido. */
async function totaisDaDafiti(conta: Conta, pedidos: any[]): Promise<Map<number, number>> {
  const total = new Map<number, number>();
  const comResumo = pedidos.filter((o) => !soFull(o)), full = pedidos.filter(soFull);
  for (let n = 0; n < comResumo.length; n += PARALELO)
    await Promise.all(comResumo.slice(n, n + PARALELO).map(async (o) => {
      const f: any = await chamar(conta, `/v2/order/${o.id}/finance`, { cru: true }).catch(() => null);
      if (f?.transactionSummary) total.set(o.id, r2(f.transactionSummary.reduce((a: number, t: any) => a + Number(t.amount), 0)));
    }));
  if (full.length) {
    const porItem = await lancamentosDosPedidos(conta, full.map((o) => String(o.number)));
    for (const o of full) total.set(o.id, somaPedido(o, porItem));
  }
  return total;
}

/** Itens dos pedidos criados entre `desde` e `ate` (AAAA-MM-DD, inclusive, horário de Brasília). */
export async function coletar(conta: string, desde: string, ate: string): Promise<ItemVendido[]> {
  const c = conta.toUpperCase() as Conta;
  if (c !== "A" && c !== "C") throw new Error(`Dafiti: conta ${conta} não existe (só A e C)`);
  const pedidos = (await pedidosDoPeriodo(c, desde, ate)).filter((o) => {
    const d = diaBrasilia(iso(o.createdAt));
    return d >= desde && d <= ate;
  });
  const porItem = await lancamentosDesde(c, desde);

  // conferência: soma dos lançamentos por data × total da Dafiti por pedido
  const lancados = pedidos.filter((o) => (o.items ?? []).some((i: any) => porItem.has(i.id)));
  let total = await totaisDaDafiti(c, lancados);
  let diferentes = lancados.filter((o) => total.has(o.id) && total.get(o.id) !== somaPedido(o, porItem));
  if (diferentes.length) {
    // quase sempre é um lançamento que caiu entre uma busca e outra: busca de novo só esses pedidos e compara
    const novos = await lancamentosDosPedidos(c, diferentes.map((o) => String(o.number)));
    for (const o of diferentes) for (const i of o.items ?? []) porItem.set(i.id, novos.get(i.id) ?? []);
    total = new Map([...total, ...(await totaisDaDafiti(c, diferentes))]);
    diferentes = diferentes.filter((o) => total.get(o.id) !== somaPedido(o, porItem));
  }
  const semConferencia = lancados.filter((o) => !total.has(o.id)).length;
  console.log(`  Dafiti ${c}: ${pedidos.length} pedidos, ${lancados.length} com lançamento no financeiro; conferidos com o total da Dafiti ${lancados.length - semConferencia}, diferentes ${diferentes.length}${semConferencia ? `, sem total para conferir ${semConferencia}` : ""}`);

  const saida: ItemVendido[] = [];
  for (const o of pedidos) {
    const linhas = (o.items ?? []).map((i: any) => linha(c, o, i, porItem.get(i.id) ?? []));
    if (diferentes.includes(o)) {
      const partes = ratear(r2(total.get(o.id)! - somaPedido(o, porItem)), linhas.map((l: ItemVendido) => l.bruto));
      linhas.forEach((l: ItemVendido, n: number) => { if (partes[n]) l.detalhe.diferenca_resumo = partes[n]; });
    }
    saida.push(...linhas);
  }
  return saida;
}
