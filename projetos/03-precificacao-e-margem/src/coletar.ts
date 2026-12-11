// Coleta as vendas de um canal/conta e grava na base.
//
//   bun coletar.ts ML A --desde=2026-11-01 --ate=2026-11-24     (sem datas: ontem e hoje)
//   bun coletar.ts ML A --desde=... --sem-gravar                 só mostra o resumo
import { gravar } from "./base.ts";
import { conferir, diaBrasilia, r2, type ItemVendido } from "./tipos.ts";

// cada canal tem o seu arquivo em coletores/<canal>.ts (ml.ts, shopee.ts...) com `coletar(conta, desde, ate)`
const [canal, conta] = [Bun.argv[2]?.toUpperCase(), Bun.argv[3]?.toUpperCase()];
const opc = (n: string) => Bun.argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
const dia = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(Date.now() + offset * 864e5);
if (!canal || !conta) throw new Error("Uso: bun coletar.ts CANAL CONTA [--desde=AAAA-MM-DD] [--ate=AAAA-MM-DD] [--sem-gravar]");
const coletor: (conta: string, desde: string, ate: string) => Promise<ItemVendido[]> =
  (await import(`./coletores/${canal.toLowerCase()}.ts`)).coletar;
const desde = opc("desde") ?? dia(-1), ate = opc("ate") ?? dia(0);

const itens = await coletor(conta, desde, ate);
// a mesma linha duas vezes infla a soma (a base guardaria uma só): é defeito do coletor, não segue
const chaves = new Set<string>(), repetidas = itens.map((i) => `${i.pedido}#${i.linha}`).filter((c) => chaves.size === chaves.add(c).size);
if (repetidas.length) throw new Error(`${repetidas.length} linhas repetidas no coletor (pedido#linha): ${repetidas.slice(0, 5).join(", ")}`);
const foraDoPeriodo = itens.filter((i) => { const d = diaBrasilia(i.data); return d < desde || d > ate; });
if (foraDoPeriodo.length) throw new Error(`${foraDoPeriodo.length} linhas fora de ${desde}–${ate} no horário de Brasília: ${foraDoPeriodo.slice(0, 5).map((i) => i.pedido).join(", ")}`);
const soma = (f: (i: ItemVendido) => number, l = itens) => r2(l.reduce((a, i) => a + f(i), 0));
const pagos = itens.filter((i) => i.status === "pago");
const bruto = soma((i) => i.bruto, pagos), repasse = soma((i) => i.repasse, pagos);
console.log(`${canal} ${conta} ${desde} a ${ate}: ${itens.length} linhas (${pagos.length} pagas, ${itens.length - pagos.length} canceladas/devolvidas)`);
console.log(`  pagas: bruto ${bruto} | comissão ${soma((i) => i.comissao, pagos)} | tarifa ${soma((i) => i.tarifa, pagos)} | frete ${soma((i) => i.frete, pagos)} | cupom loja ${soma((i) => i.descontoLoja, pagos)} | outras ${soma((i) => i.outras, pagos)}`);
console.log(`  repasse ${repasse} = ${bruto ? r2((1 - repasse / bruto) * 100) : 0}% de taxa | FULL ${pagos.filter((i) => i.modalidade === "FULL").length} linhas | ainda não liquidado ${pagos.filter((i) => !i.liquidado).length}`);
// todo coletor marca com detalhe.diferenca* o que não bateu com o valor do próprio canal (ML: diferenca_mp; Dafiti: diferenca_resumo)
for (const campo of [...new Set(itens.flatMap((i) => Object.keys(i.detalhe).filter((k) => k.startsWith("diferenca"))))]) {
  const difs = itens.filter((i) => i.detalhe[campo]);
  if (difs.length) console.log(`  ATENÇÃO: ${difs.length} linhas com ${campo}:`, difs.slice(0, 10).map((i) => `${i.pedido} ${i.detalhe[campo]}`).join(", "));
}
const furos = conferir(itens);
if (furos.length) throw new Error(`${furos.length} linhas não fecham a conta (repasse ≠ bruto − taxas): ${furos.slice(0, 5).map((f) => f.i.pedido).join(", ")}`);
if (!Bun.argv.includes("--sem-gravar")) console.log(`  gravadas ${gravar(itens)} linhas na base`);
