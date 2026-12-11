// Rotina diária (VPS): recoleta as vendas dos últimos DIAS de todos os canais/contas, atualiza os custos da planilha
// de estoque e o ADS do Mercado Livre do mês atual e do anterior. Recoletar 40 dias pega devolução, cancelamento e o
// valor fechado pelo canal, que chegam depois da venda.
//
//   bun rotina.ts                 tudo, sem e-mail
//   bun rotina.ts --email         manda e-mail só se alguma conta falhar
//   bun rotina.ts --dias=60
//   bun rotina.ts --canais=ML,DAFITI     só esses canais (o ADS do ML só roda se o ML estiver na lista)
import { existsSync } from "node:fs";
import { join } from "node:path";
import { db, gravar } from "./base.ts";
import { conferir, diaBrasilia, type ItemVendido } from "./tipos.ts";
import { gravarCustosDaPlanilha } from "./margem.ts";
import { adsMLdoMes } from "./ads.ts";
import { enviarEmail, lerEstoque } from "../../../compartilhado/planilha.ts";

const CONTAS: Record<string, string[]> = {
  // TikTok B fora: o app da conta B não tem o escopo de pedidos (erro 105005, 24/11/2026). Volta depois de reautorizar.
  ML: ["A", "B"], SHOPEE: ["A", "B", "C"], TIKTOK: ["A", "C", "A2", "C2"], DAFITI: ["A", "C"],
  AMAZON: ["A"], MAGALU: ["A", "C"], SHEIN: ["A", "B", "C"],
};
const DIAS = Number(Bun.argv.find((a) => a.startsWith("--dias="))?.split("=")[1] ?? 40);
const SO = Bun.argv.find((a) => a.startsWith("--canais="))?.split("=")[1]?.toUpperCase().split(",");
if (SO) for (const c of Object.keys(CONTAS)) if (!SO.includes(c)) delete CONTAS[c];
const dia = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(Date.now() + offset * 864e5);
const desde = dia(-DIAS), ate = dia(0);
const log: string[] = [], falhas: string[] = [];
const anotar = (s: string) => { console.log(s); log.push(s); };

try {
  const est = await lerEstoque();
  anotar(`custos da planilha: ${gravarCustosDaPlanilha(est.abas)} linhas (planilha atualizada em ${est.atualizada.slice(0, 10)})`);
} catch (e: any) { falhas.push(`custos: ${e.message}`); anotar(`custos: FALHOU (${e.message}); ficam os da última leitura`); }

for (const [canal, contas] of Object.entries(CONTAS)) {
  const arquivo = join(import.meta.dir, "coletores", `${canal.toLowerCase()}.ts`);
  if (!existsSync(arquivo)) { anotar(`${canal}: sem coletor ainda`); continue; }
  const { coletar } = await import(arquivo);
  for (const conta of contas) {
    try {
      const itens: ItemVendido[] = (await coletar(conta, desde, ate)).filter((i: ItemVendido) => { const d = diaBrasilia(i.data); return d >= desde && d <= ate; });
      const furos = conferir(itens);
      if (furos.length) throw new Error(`${furos.length} linhas não fecham a conta (ex.: ${furos[0].i.pedido})`);
      anotar(`${canal} ${conta}: ${gravar(itens)} linhas de ${desde} a ${ate}`);
    } catch (e: any) { falhas.push(`${canal} ${conta}: ${e.message}`); anotar(`${canal} ${conta}: FALHOU (${e.message})`); }
  }
}

// Venda paga que o canal ainda não fechou e já saiu da janela acima: recoleta só o dia dela (até 120 dias atrás), para
// o cruzamento do contas a receber (outro robô) não apontar como "sem pagamento" o que o canal pagou depois.
const antigos = db.query(`select canal, conta, dia from itens where status = 'pago' and liquidado = 0 and bruto > 0 and dia < ? and dia >= ?
  group by canal, conta, dia order by dia desc limit 30`).all(desde, dia(-120)) as { canal: string; conta: string; dia: string }[];
for (const a of antigos) {
  if (!CONTAS[a.canal]?.includes(a.conta)) continue;
  try {
    const { coletar } = await import(join(import.meta.dir, "coletores", `${a.canal.toLowerCase()}.ts`));
    const itens: ItemVendido[] = (await coletar(a.conta, a.dia, a.dia)).filter((i: ItemVendido) => diaBrasilia(i.data) === a.dia);
    const furos = conferir(itens);
    if (furos.length) throw new Error(`${furos.length} linhas não fecham a conta (ex.: ${furos[0].i.pedido})`);
    anotar(`${a.canal} ${a.conta}: venda antiga em aberto, ${gravar(itens)} linhas de ${a.dia} relidas`);
  } catch (e: any) { falhas.push(`${a.canal} ${a.conta} ${a.dia}: ${e.message}`); anotar(`${a.canal} ${a.conta} ${a.dia}: FALHOU (${e.message})`); }
}

const mes = ate.slice(0, 7), anterior = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
for (const conta of CONTAS.ML ? ["A", "B"] : []) for (const m of [anterior, mes]) {
  try { const r = await adsMLdoMes(conta, m); anotar(`ADS ML ${conta} ${m}: ${r.anuncios} anúncios, R$ ${r.total.toFixed(2)}`); }
  catch (e: any) { falhas.push(`ADS ML ${conta} ${m}: ${e.message}`); anotar(`ADS ML ${conta} ${m}: FALHOU (${e.message})`); }
}

// Custos da conta (mensalidade, multa, estúdio, ADS da Amazon): os dois meses anteriores e o atual, porque o estorno de
// uma multa pode chegar no mês seguinte. Conta que falha fica com o que já estava gravado.
if (!SO) try {
  const { atualizarCustosConta } = await import("./custos-conta.ts");
  const doisAtras = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 3, 1)).toISOString().slice(0, 10);
  const r = await atualizarCustosConta(doisAtras);
  anotar(`custos da conta desde ${doisAtras}: ${r.linhas.length} linhas`);
  for (const f of r.falhas) { falhas.push(`custos da conta ${f}`); anotar(`custos da conta ${f}: FALHOU`); }
} catch (e: any) { falhas.push(`custos da conta: ${e.message}`); anotar(`custos da conta: FALHOU (${e.message})`); }

if (falhas.length && Bun.argv.includes("--email"))
  await enviarEmail(`Precificação: ${falhas.length} falha(s) na coleta de ${ate.split("-").reverse().join("/")}`,
    `A rotina da precificação não conseguiu atualizar:\n\n${falhas.join("\n")}\n\nO painel continua com os dados da última coleta dessas contas.\n\nRegistro completo:\n${log.join("\n")}`);
if (falhas.length) process.exitCode = 1;
