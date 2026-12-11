// Robô de devoluções — preenche a aba DEVOLUCAO TROCAS a partir das notas de devolução da SoftUp,
// com o motivo escrito pela equipe na própria nota (dados complementares) ou, na falta dele, o da API de cada
// canal, e mantém a aba "DEVOLUÇÕES A CAMINHO".
//
//   bun robo.ts                         preview dos últimos 10 dias (não grava nada)
//   bun robo.ts --gravar                grava (é o que a tarefa diária roda)
//   bun robo.ts --desde 2026-09-01 --ate 2026-09-30
//   bun robo.ts --xlsx "./10.OUTUBRO.xlsx=2026-10"   preview contra uma planilha exportada
//   bun robo.ts --sem-caminho           pula a lista "a caminho"
//
// Relatório de cada rodada na pasta ROBO_DEVOLUCOES_LOG (padrão: ./relatorios/devolucoes).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listarDevs, temDev, textoLivreDaNota, vendaDaNota, CONTA_DO_LOGIN, type NotaDev } from "./softup.ts";
import { MOTIVO, motivoEquipe } from "./motivos.ts";
import {
  aCaminhoDafiti, aCaminhoML, aCaminhoShopee, aCaminhoTikTok, CHEGOU, motivoPedidoDafiti, motivoPedidoML, motivoPedidoShopee,
  motivoPedidoTikTok,
  type ACaminho, type Motivo,
} from "./canais.ts";
import { mesesParaLer, planejar, type LinhaAba, type NotaEnriquecida } from "./plano.ts";
import { enviarEmail, gravar, gravarACaminho, lerAba, lerAbaXlsx, padronizar, webAppConfigurado } from "../../../compartilhado/planilha.ts";

const PASTA_LOG = process.env.ROBO_DEVOLUCOES_LOG ?? "./relatorios/devolucoes";
const DIAS_PADRAO = 10; // cobre o atraso do relatório de motivos da Dafiti (publicado 2x por semana)
// A rodada automática não volta antes do início do robô (01/10/2026): setembro só entra rodando à mão com --desde.
const PRIMEIRO_DIA = "2026-10-01";
const DIAS_A_CAMINHO = 45;

const hoje = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
const menosDias = (iso: string, d: number) => new Date(Date.parse(iso + "T12:00:00Z") - d * 864e5).toISOString().slice(0, 10);
const real = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function args() {
  const a = process.argv.slice(2);
  const valor = (nome: string) => { const i = a.indexOf(nome); return i >= 0 ? a[i + 1] : undefined; };
  const xlsx: { caminho: string; mes: string }[] = [];
  a.forEach((x, i) => { if (x === "--xlsx") { const [caminho, mes] = a[i + 1].split(/=(?=\d{4}-\d{2}$)/); xlsx.push({ caminho, mes }); } });
  const ate = valor("--ate") ?? hoje();
  return { gravar: a.includes("--gravar"), semCaminho: a.includes("--sem-caminho"), desde: valor("--desde") ?? [menosDias(ate, DIAS_PADRAO), PRIMEIRO_DIA].sort().pop()!, ate, xlsx };
}

/** Roda `fn` em todos os itens com no máximo `n` ao mesmo tempo. */
async function emLotes<T, R>(itens: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const res: R[] = new Array(itens.length);
  let prox = 0;
  await Promise.all(Array.from({ length: Math.min(n, itens.length) }, async () => {
    while (prox < itens.length) { const i = prox++; res[i] = await fn(itens[i]); }
  }));
  return res;
}

async function enriquecer(n: NotaDev, avisos: string[]): Promise<NotaEnriquecida> {
  const venda = await vendaDaNota(n).catch((e) => { avisos.push(`Venda da DEV ${n.numero}: ${e.message}`); return null; });
  let m: Motivo = { motivo: "", tipo: "Devolução", detalhe: "" };
  let pedido = venda?.pedidoWeb || n.pedVar || n.ped;
  try {
    if (n.canal === "Mercado Livre" && (n.login === "A" || n.login === "B")) {
      pedido = /^2000\d{8,}$/.test(n.ped) ? n.ped : venda?.pedidoWeb || n.ped;
      m = await motivoPedidoML(n.login, pedido);
    } else if (n.canal === "TikTok" && (n.login === "A" || n.login === "C")) {
      pedido = n.pedVar || venda?.pedidoWeb || "";
      m = await motivoPedidoTikTok(n.login, pedido);
    } else if (n.canal === "Dafiti" && (n.login === "A" || n.login === "C")) {
      m = await motivoPedidoDafiti(n.login, n.pedVar, n.itens.map((i) => i.sku));
      pedido = m.pedidoCanal || venda?.pedidoWeb || n.pedVar;
    } else if (n.canal === "Shopee" && (n.login === "A" || n.login === "B" || n.login === "C")) {
      pedido = n.pedVar || venda?.pedidoWeb || n.ped;
      m = await motivoPedidoShopee(n.login, pedido);
    }
  } catch (e) {
    avisos.push(`Motivo da DEV ${n.numero} (${n.canal} ${n.login}, pedido ${pedido}): ${(e as Error).message}`);
  }
  if (!n.canal) avisos.push(`DEV ${n.numero}: código "${n.codigo}" não corresponde a nenhum canal da lista — canal em branco.`);
  // O motivo que a equipe escreveu nos dados complementares da nota vale mais que o do canal (é o que ela apurou
  // com o cliente) e é o único que existe para site, Netshoes, Shein e Shopee. Os dois ficam em Detalhes.
  const textoNF = await textoLivreDaNota(n).catch((e) => { avisos.push(`XML da DEV ${n.numero}: ${e.message}`); return ""; });
  if (textoNF) {
    const daNota = motivoEquipe(textoNF);
    if (daNota) m = { ...m, motivo: daNota, tipo: daNota === MOTIVO.CANCELADO ? "Estorno" : m.tipo };
    m = { ...m, detalhe: [`NF: ${textoNF}`, m.detalhe].filter(Boolean).join(" · ") };
  }
  return {
    numero: n.numero, nfe: n.nfe, data: n.data, dataVenda: venda?.data ?? "", canal: n.canal,
    conta: CONTA_DO_LOGIN[n.login], login: n.login, pedido,
    aliases: [pedido, n.ped, n.pedVar, venda?.pedidoWeb ?? "", m.pedidoCanal ?? ""].filter(Boolean),
    cliente: n.cliente || m.cliente || "", itens: n.itens, motivo: m.motivo, tipo: m.tipo, detalheCanal: m.detalhe,
  };
}

/** Pedidos de devolução já tratados à mão que não devem voltar ao aviso (resolvidas.txt, um por linha, # comenta). */
function lerResolvidas(): Set<string> {
  const arq = join(import.meta.dir, "resolvidas.txt");
  if (!existsSync(arq)) return new Set();
  return new Set(readFileSync(arq, "utf8").split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter(Boolean));
}

async function coletarACaminho(ate: string, avisos: string[]): Promise<ACaminho[]> {
  const fontes: [string, () => Promise<ACaminho[]>][] = [
    ["ML A", () => aCaminhoML("A", DIAS_A_CAMINHO)], ["ML B", () => aCaminhoML("B", DIAS_A_CAMINHO)],
    ["TikTok A", () => aCaminhoTikTok("A", DIAS_A_CAMINHO)], ["TikTok C", () => aCaminhoTikTok("C", DIAS_A_CAMINHO)],
    ["Dafiti A", () => aCaminhoDafiti("A")], ["Dafiti C", () => aCaminhoDafiti("C")],
    ["Shopee A", () => aCaminhoShopee("A", DIAS_A_CAMINHO)], ["Shopee B", () => aCaminhoShopee("B", DIAS_A_CAMINHO)],
    ["Shopee C", () => aCaminhoShopee("C", DIAS_A_CAMINHO)],
  ];
  const todas: ACaminho[] = [];
  for (const [nome, fn] of fontes) {
    try { todas.push(...(await fn())); } catch (e) { avisos.push(`A caminho ${nome}: ${(e as Error).message}`); }
  }
  // tira o que já tem nota de devolução (a volta já foi processada)
  const comDev = await emLotes(todas, 4, (a) =>
    a.pedidoSoftup.valor ? temDev(a.login, a.pedidoSoftup.campo, a.pedidoSoftup.valor, ate).catch(() => false) : Promise.resolve(false));
  const ordem = (s: string) => (s === CHEGOU ? 0 : /a caminho|armaz/.test(s) ? 1 : 2);
  // e o que a equipe já resolveu por fora (resolvidas.txt): nota no pedido irmão do pacote, venda sem NF etc.
  const resolvidas = lerResolvidas();
  return todas.filter((a, i) => !comDev[i] && !resolvidas.has(a.pedido) && !resolvidas.has(a.pedidoSoftup.valor)).sort((a, b) => ordem(a.situacao) - ordem(b.situacao) || a.abertaEm.split("/").reverse().join().localeCompare(b.abertaEm.split("/").reverse().join()));
}

async function main() {
  const op = args();
  const avisos: string[] = [];
  const inicio = Date.now();
  console.log(`${op.gravar ? "GRAVANDO" : "PREVIEW (não grava)"} — notas de devolução de ${op.desde} a ${op.ate}`);

  const notas = await listarDevs(op.desde, op.ate, avisos);
  console.log(`  ${notas.length} notas de devolução na SoftUp`);
  const enriquecidas = await emLotes(notas, 4, (n) => enriquecer(n, avisos));

  let aba: LinhaAba[] = [];
  const meses = mesesParaLer(notas);
  if (op.xlsx.length) {
    for (const x of op.xlsx) aba.push(...(await lerAbaXlsx(x.caminho, x.mes)));
  } else if (webAppConfigurado()) {
    const r = await lerAba(meses);
    for (const m of r.meses) {
      if (!m.existe) avisos.push(`Planilha de ${m.mes} não encontrada — o que for desse mês não foi gravado.`);
      aba.push(...m.linhas);
    }
  } else if (op.gravar) {
    throw new Error("Web App não configurado — não dá para gravar. Veja o README.md.");
  } else {
    avisos.push("Web App ainda não configurado: o preview não conferiu o que a equipe já lançou na aba.");
  }

  const plano = planejar(enriquecidas, aba);
  const aCaminho = op.semCaminho ? [] : await coletarACaminho(op.ate, avisos);
  const chegaram = aCaminho.filter((a) => a.situacao === CHEGOU);

  // ─── resumo ───
  const porCanal: Record<string, { novas: number; valor: number; semMotivo: number }> = {};
  for (const n of plano.novas) {
    const k = `${n.campos.canal || "?"} ${n.campos.conta}`;
    porCanal[k] ??= { novas: 0, valor: 0, semMotivo: 0 };
    porCanal[k].novas++; porCanal[k].valor += n.campos.valorNF ?? 0; if (!n.campos.motivo) porCanal[k].semMotivo++;
  }
  const valorNovas = plano.novas.reduce((s, n) => s + (n.campos.valorNF ?? 0), 0);
  const resumo = [
    `Notas de devolução (${op.desde} a ${op.ate}): ${notas.length}`,
    `Linhas novas: ${plano.novas.length} (${real(valorNovas)} em notas de devolução)`,
    ...Object.entries(porCanal).sort().map(([k, v]) => `   ${k}: ${v.novas} linhas, ${real(v.valor)}${v.semMotivo ? `, ${v.semMotivo} sem motivo` : ""}`),
    `Linhas da equipe completadas (célula vazia): ${plano.preencher.length}`,
    `Já lançadas: ${plano.jaLancadas.length}`,
    `A caminho: ${aCaminho.length} (${chegaram.length} chegaram e estão sem nota)`,
    ...(avisos.length ? ["", "Avisos:", ...avisos.map((a) => `   • ${a}`)] : []),
  ];
  console.log("\n" + resumo.join("\n"));

  mkdirSync(PASTA_LOG, { recursive: true });
  const carimbo = new Date().toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(/[: ]/g, "-").slice(0, 16);
  const arquivo = join(PASTA_LOG, `${carimbo}_${op.gravar ? "gravado" : "preview"}.json`);
  writeFileSync(arquivo, JSON.stringify({ op, resumo, plano, aCaminho, avisos, notas: enriquecidas }, null, 1));
  console.log(`\nRelatório: ${arquivo}`);

  if (!op.gravar) return;

  const gravados: string[] = [];
  const mesesGravados = [...new Set([...plano.novas.map((n) => n.mes), ...plano.preencher.map((p) => p.mes)])].sort();
  for (const mes of mesesGravados) {
    const r = await gravar(mes, plano.novas.filter((n) => n.mes === mes), plano.preencher.filter((p) => p.mes === mes));
    gravados.push(`${mes}: ${r.gravadas} linhas novas a partir da linha ${r.linhaInicial}, ${r.preenchidas} completadas`);
    avisos.push(...r.avisos.map((a) => `${mes}: ${a}`));
  }
  // a gravação já devolve a aba à formatação padrão; no dia sem nada a gravar, a do mês atual é padronizada à parte
  if (!mesesGravados.includes(op.ate.slice(0, 7))) {
    await padronizar(op.ate.slice(0, 7)).catch((e) => avisos.push(`Formatação padrão da aba: ${e.message}`));
  }
  if (!op.semCaminho) {
    const cab = ["Situação", "Canal", "Conta", "Nº pedido", "Cliente", "SKU", "Motivo", "Motivo no canal", "Aberta em", "Chegou em", "Rastreio"];
    await gravarACaminho(op.ate.slice(0, 7), cab, aCaminho.map((a) =>
      [a.situacao, a.canal, a.conta, a.pedido, a.cliente, a.sku, a.motivo, a.motivoCanal, a.abertaEm, a.chegouEm, a.rastreio]));
  }
  console.log(gravados.join("\n"));

  if (chegaram.length || avisos.length) {
    const corpo = [
      chegaram.length ? `${chegaram.length} devoluções CHEGARAM e ainda não têm nota de devolução na SoftUp:` : "",
      ...chegaram.map((a) => `  • ${a.canal} ${a.conta} — pedido ${a.pedido} — ${a.cliente} — ${a.sku} — chegou ${a.chegouEm || "?"}`),
      chegaram.length ? "\nA lista completa está na aba DEVOLUÇÕES A CAMINHO da planilha do mês." : "",
      "", "Rodada de hoje:", ...gravados.map((g) => `  ${g}`),
      ...(avisos.length ? ["", "Avisos:", ...avisos.map((a) => `  • ${a}`)] : []),
    ].filter((l) => l !== "").join("\n");
    const assunto = chegaram.length ? `Devoluções: ${chegaram.length} chegaram e estão sem nota` : `Robô de devoluções: ${avisos.length} aviso(s)`;
    await enviarEmail(assunto, corpo).catch((e) => console.error("E-mail não enviado:", e.message));
  }
  console.log(`\nConcluído em ${Math.round((Date.now() - inicio) / 1000)} s.`);
}

main().catch(async (e) => {
  console.error("FALHOU:", e.message);
  // rodada automática que falha inteira não pode passar em silêncio (lição do incidente dos sites em 19/08/2026)
  if (process.argv.includes("--gravar")) {
    await enviarEmail("Robô de devoluções FALHOU", `A rodada de hoje parou com erro:\n\n${e.stack ?? e.message}\n\nNada foi gravado depois do erro. Rodar de novo: bun robo.ts --gravar (pasta do robô).`)
      .catch((e2) => console.error("E-mail de falha também não saiu:", e2.message));
  }
  process.exit(1);
});
