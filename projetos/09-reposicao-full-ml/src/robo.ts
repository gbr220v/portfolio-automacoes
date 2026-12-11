// Robô do FULL do Mercado Livre — grava, dia a dia, as vendas Full (unidades e valor) das contas A e B nos blocos
// "(FULL) MELI A" e "(FULL) MELI B" da aba CANAIS da planilha do mês. Criado em 27/10/2026 (pedido interno:
// "API ML puxar vendas do full para preencher na planilha automaticamente"). Ver LEIA-ME.md.
//
// O pedido Full não passa pela SoftUp (os pack ids do Full não existem na API dela), então o Coletor Central nunca
// preencheu esses blocos: a equipe digitava. Na API do ML, o que separa o Full é o ENVIO: GET /shipments/{id} →
// logistic_type "fulfillment". A busca de pedidos ignora filtro de logística (27/10/2026: shipping.logistic_type=
// fulfillment devolve todos os pedidos) e o campo `fulfilled` do pedido não é Full (é "entregue"). O tipo do envio
// não muda, então fica guardado em dados\envios.json e cada rodada só consulta os envios novos.
//
// Regras (as do (FULL) DAFITI A, decididas em 03/10/2026):
//   - QTD = unidades, VALOR = preço de venda × quantidade (o que o comprador pagou pelo produto, sem frete);
//   - dia = date_created no fuso de São Paulo (o ML devolve em -04:00);
//   - cancelado FORA. O pedido que o ML cancela ao fechar uma reclamação DEPOIS da entrega é devolução, não
//     cancelamento (robô de devoluções, 14/10/2026), e continua contando, como o item "returned" da Dafiti;
//   - pedido ainda sem pagamento não conta (entra quando pagar: o mês é regravado todo dia).
// Regrava o mês inteiro a cada rodada; nos dias 2 e 3 também o mês anterior (mesma regra do robô de ADS do ML).
// Conta cuja API falhar não é mandada à planilha: o bloco dela fica como estava e vira aviso por e-mail.
//
//   bun robo.ts                  preview: mostra o que gravaria e o que mudaria na planilha, não grava
//   bun robo.ts --gravar         grava (é o que a tarefa diária roda)
//   bun robo.ts --mes 2026-09    um mês específico (até ontem, se for o mês corrente)
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { chamar, type Conexao } from "../../../compartilhado/canais/mercadolivre.ts";
import { gravarFullMl, enviarEmail, type DiaFullMl } from "../../../compartilhado/planilha.ts";
import { conectarComRetry, hojeSP, periodos, type Periodo } from "./externo.ts";

export const CONTAS = ["A", "B"];
const TZ = "America/Sao_Paulo";
const ARQ_ENVIOS = join(import.meta.dir, "dados", "envios.json");
const SAIDA = "/opt/robos/full-ml-ultima.txt"; // saída da última rodada (ver systemd/full-ml.service)

/** É venda? Pago, ou cancelado pelo ML ao fechar reclamação depois da entrega (= devolução, segue contando). */
export function ehVenda(o: any): boolean {
  if (o?.status === "paid" || o?.status === "partially_refunded") return true;
  if (o?.status !== "cancelled") return false;
  return (o.tags ?? []).includes("delivered") && o.cancel_detail?.code !== "shipment_not_delivered";
}

export type Envios = Record<string, string>; // id do envio → logistic_type

export interface PedidoFull { id: number; dia: string; skus: string; qtd: number; valor: number }
export interface Resumo { dias: DiaFullMl[]; pedidos: PedidoFull[]; semTipo: string[]; foraDoPeriodo: string[] }

const centavos = (v: number) => Math.round(v * 100) / 100;

/** Pedidos da conta → um registro por dia com venda Full. Pedido que conta como venda e cujo envio não tem tipo
 *  conhecido volta em `semTipo` (quem chama não grava a conta: contaria a menos). */
export function resumir(pedidos: any[], envios: Envios, de: string, ate: string): Resumo {
  const porDia = new Map<string, DiaFullMl>();
  const lista: PedidoFull[] = [], semTipo: string[] = [], foraDoPeriodo: string[] = [];
  for (const o of pedidos) {
    if (!ehVenda(o)) continue;
    const envio = o.shipping?.id;
    if (!envio) continue; // sem envio do ML não é Full
    const tipo = envios[String(envio)];
    if (!tipo) { semTipo.push(String(o.id)); continue; }
    if (tipo !== "fulfillment") continue;
    const dia = hojeSP(new Date(o.date_created));
    if (dia < de || dia > ate) { foraDoPeriodo.push(`${o.id} (${dia})`); continue; }
    const itens: any[] = o.order_items ?? [];
    const qtd = itens.reduce((s, i) => s + (Number(i.quantity) || 0), 0);
    const valor = itens.reduce((s, i) => s + (Number(i.unit_price) || 0) * (Number(i.quantity) || 0), 0);
    const d = porDia.get(dia) ?? { data: dia, qtd: 0, valor: 0 };
    d.qtd += qtd;
    d.valor = centavos(d.valor + valor);
    porDia.set(dia, d);
    lista.push({ id: o.id, dia, skus: itens.map((i) => i.item?.seller_sku ?? i.item?.id).join(", "), qtd, valor: centavos(valor) });
  }
  const dias = [...porDia.values()].sort((a, b) => a.data.localeCompare(b.data));
  return { dias, pedidos: lista.sort((a, b) => a.dia.localeCompare(b.dia)), semTipo, foraDoPeriodo };
}

/** Pedidos da conta criados entre as datas (dias de São Paulo), todas as páginas. */
async function buscarPedidos(con: Conexao, de: string, ate: string): Promise<any[]> {
  const pedidos = new Map<number, any>();
  let total = 0;
  for (let offset = 0; ; offset += 50) {
    const r = await chamar(con, "GET", "/orders/search", {
      seller: con.token.user_id, "order.date_created.from": `${de}T00:00:00.000-03:00`,
      "order.date_created.to": `${ate}T23:59:59.999-03:00`, sort: "date_asc", limit: 50, offset,
    });
    total = r.paging?.total ?? 0;
    for (const o of r.results ?? []) pedidos.set(o.id, o);
    if (!r.results?.length || offset + 50 >= total) break;
  }
  if (pedidos.size < total) throw new Error(`a busca de pedidos trouxe ${pedidos.size} de ${total}: não gravo para não contar a menos`);
  return [...pedidos.values()];
}

/** Consulta o logistic_type só dos envios que contam como venda e ainda não estão guardados. */
async function completarEnvios(con: Conexao, pedidos: any[], envios: Envios) {
  const faltam = [...new Set(pedidos.filter(ehVenda).map((o) => o.shipping?.id).filter(Boolean).map(String))].filter((id) => !envios[id]);
  for (let i = 0; i < faltam.length; i += 5) {
    await Promise.all(faltam.slice(i, i + 5).map(async (id) => {
      const s = await chamar(con, "GET", `/shipments/${id}`);
      if (s?.logistic_type) envios[id] = s.logistic_type;
    }));
  }
  return faltam.length;
}

async function lerEnvios(): Promise<Envios> {
  return existsSync(ARQ_ENVIOS) ? JSON.parse(await Bun.file(ARQ_ENVIOS).text()) : {};
}
async function salvarEnvios(envios: Envios) {
  mkdirSync(dirname(ARQ_ENVIOS), { recursive: true });
  await Bun.write(ARQ_ENVIOS, JSON.stringify(envios));
}

const reais = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function imprimir(conta: string, p: Periodo, nPedidos: number, novos: number, r: Resumo) {
  const un = r.dias.reduce((s, d) => s + d.qtd, 0), valor = r.dias.reduce((s, d) => s + d.valor, 0);
  console.log(`  ${conta}: ${nPedidos} pedidos no período (${novos} envios consultados agora), ${r.pedidos.length} Full = ${un} un, R$ ${reais(valor)}`);
  for (const x of r.pedidos) console.log(`     ${x.dia.slice(8)}/${x.dia.slice(5, 7)}  ${x.id}  ${x.qtd} un  R$ ${reais(x.valor).padStart(9)}  ${x.skus}`);
}

async function main() {
  const args = process.argv.slice(2);
  const gravar = args.includes("--gravar");
  const iMes = args.indexOf("--mes");
  const mesForcado = iMes >= 0 ? args[iMes + 1] : undefined;
  if (iMes >= 0 && !/^\d{4}-\d{2}$/.test(mesForcado ?? "")) throw new Error("Use --mes AAAA-MM");
  const inicio = Date.now();
  console.log(`${gravar ? "GRAVANDO" : "PREVIEW (não grava; use --gravar)"} — FULL do Mercado Livre — ${new Date().toLocaleString("pt-BR", { timeZone: TZ })}`);

  const envios = await lerEnvios();
  const avisos: string[] = [];
  for (const p of periodos(hojeSP(), mesForcado)) {
    console.log(`\n${p.mes} (${p.de.slice(8)} a ${p.ate.slice(8)})`);
    const contas: Record<string, DiaFullMl[]> = {};
    for (const conta of CONTAS) {
      try {
        const con = await conectarComRetry(conta);
        const pedidos = await buscarPedidos(con, p.de, p.ate);
        let novos = 0;
        try { novos = await completarEnvios(con, pedidos, envios); } finally { await salvarEnvios(envios); }
        const r = resumir(pedidos, envios, p.de, p.ate);
        if (r.semTipo.length) throw new Error(`envio sem tipo de logística nos pedidos ${r.semTipo.join(", ")}`);
        for (const x of r.foraDoPeriodo) avisos.push(`${conta} ${p.mes}: pedido Full ${x} fora do período — ignorado.`);
        imprimir(conta, p, pedidos.length, novos, r);
        contas[conta] = r.dias;
      } catch (e) {
        avisos.push(`${conta} ${p.mes}: ${(e as Error).message} — o bloco (FULL) MELI ${conta} ficou como estava.`);
      }
    }
    if (!Object.keys(contas).length) continue;
    let r;
    try { r = await gravarFullMl(p.mes, p.ate, contas, !gravar); }
    catch (e) {
      // no preview, o Web App sem a ação nova não impede de ver os números da API
      if (!gravar && /ação desconhecida/i.test((e as Error).message)) {
        console.log("  (o Web App \"Robô Devoluções\" ainda não tem a ação fullml: sem comparação com a planilha. Ver LEIA-ME.)");
        continue;
      }
      throw e;
    }
    if (!r.existe) { avisos.push(...r.avisos); continue; }
    console.log(`  → "${r.planilha}" (${(r.blocos ?? []).join("; ")}): ${r.gravados} células ${gravar ? "gravadas" : "conferidas"}, ${r.alterados} ${gravar ? "mudaram" : "mudariam"}`);
    for (const e of r.exemplos) console.log(`     ${e}`);
    avisos.push(...r.avisos.map((a) => `${p.mes}: ${a}`));
  }

  if (avisos.length) {
    console.log("\nAVISOS:\n  • " + avisos.join("\n  • "));
    if (gravar) {
      await enviarEmail(`[Robô FULL ML] ${avisos.length} aviso(s)`,
        "A rodada do robô do FULL do Mercado Livre terminou com avisos:\n\n  • " + avisos.join("\n  • ") + `\n\nSaída completa: ${SAIDA}`)
        .catch((e) => console.error("E-mail de aviso não saiu:", e.message));
    }
  }
  console.log(`\nConcluído em ${Math.round((Date.now() - inicio) / 1000)} s.`);
}

if (import.meta.main) {
  main().catch(async (e) => {
    console.error("FALHOU:", (e as Error).stack ?? e);
    if (process.argv.includes("--gravar")) {
      const dica = /ação desconhecida/i.test((e as Error).message)
        ? "\n\nO Web App \"Robô Devoluções\" ainda não tem a ação fullml: cole o robo-devolucoes.gs novo no projeto e publique uma versão nova (LEIA-ME do full-ml)."
        : "";
      await enviarEmail("[Robô FULL ML] FALHOU",
        `O robô do FULL do Mercado Livre falhou:\n\n${(e as Error).message}${dica}\n\nNada novo foi gravado nesta rodada; a próxima ` +
        `regrava o mês inteiro. Saída completa: ${SAIDA}`)
        .catch((e2) => console.error("E-mail de falha também não saiu:", e2.message));
    }
    process.exit(1);
  });
}
