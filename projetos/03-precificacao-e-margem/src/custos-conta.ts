// Custos da conta: o que o canal cobra da loja FORA de uma venda (mensalidade, multa, taxa de estúdio, ADS da Amazon).
// A margem por pedido (margem.ts) não enxerga esses lançamentos; aqui eles ficam somados por canal, conta, mês e tipo,
// para o painel geral mostrar quanto sobra do mês depois deles. Pedido do dono ("custos fixos"), 02/12/2026.
//
//   bun custos-conta.ts                      lê desde o 1º dia de dois meses atrás, grava e mostra
//   bun custos-conta.ts --desde=2026-09-01   desde outro dia
//   bun custos-conta.ts --sem-gravar         só mostra
//
// Fontes (só leitura):
//   Dafiti A e C     /v2/finance/transactions, lançamentos do "pedido da conta" (um nº de pedido fixo por conta) e a
//                    mensalidade (typeId 1, que vem sem pedido), nos extratos normal e do FULL (consignment)
//   Amazon A         /finances/2024-06-19/transactions, o que não tem pedido: ProductAdsPayment (ADS) e a mensalidade
// Não tem custo de conta pela API: Mercado Livre e Shopee (o ADS do ML já entra por anúncio na margem), TikTok, Magalu,
// SHEIN. O ADS da Dafiti é pré-pago e lançado na tela Custos: também já está na margem.
//
// valor > 0 = saiu da loja. Crédito (estorno de multa, "Penalty Credit") entra negativo no mesmo tipo.
// O "Down Payment" do FULL da Dafiti (todo fim de mês) É CUSTO e entra no total (decidido em 03/12/2026;
// até 02/12 ficava à parte). FORA_DO_TOTAL segue existindo, vazio, para um lançamento novo que ninguém saiba o que é.
import { db } from "./base.ts";
import { r2 } from "./tipos.ts";

export interface CustoConta { canal: string; conta: string; mes: string; tipo: string; nome: string; valor: number; lancamentos: number }
export interface Lancamento { canal: string; conta: string; data: string; tipo: string; nome: string; valor: number }

db.exec(`CREATE TABLE IF NOT EXISTS custos_conta (
  canal TEXT NOT NULL, conta TEXT NOT NULL, mes TEXT NOT NULL, tipo TEXT NOT NULL, nome TEXT NOT NULL, valor REAL NOT NULL,
  lancamentos INTEGER NOT NULL, atualizado TEXT NOT NULL, PRIMARY KEY (canal, conta, mes, tipo))`);

/** Tipos que aparecem na tela mas não entram na soma (ver o cabeçalho). */
export const FORA_DO_TOTAL = new Set<string>();

/** Dafiti: lançamento da conta → tipo e nome. O que for novo entra como `outros`, com o nome que a Dafiti dá. */
export function tipoDafiti(t: { typeId: number; typeName?: string }): { tipo: string; nome: string } {
  if (t.typeId === 1) return { tipo: "mensalidade", nome: "mensalidade" };
  if (t.typeId === 54 || t.typeId === 55) return { tipo: "multa", nome: "multas, já sem os estornos e créditos" };
  if (t.typeId === 56) return { tipo: "estudio", nome: "taxa de estúdio (Studio Fee)" };
  if (t.typeId === 64) return { tipo: "down_payment_full", nome: "Down Payment do FULL" };
  return { tipo: `outros_${t.typeId}`, nome: String(t.typeName ?? `tipo ${t.typeId}`).trim() };
}

/** Amazon: lançamento sem pedido → tipo e nome; null = movimento de dinheiro, não é custo (transferência, cobrança de saldo negativo). */
export function tipoAmazon(t: { transactionType?: string; description?: string }): { tipo: string; nome: string } | null {
  const tipo = String(t.transactionType ?? ""), desc = String(t.description ?? "");
  if (tipo === "Transfer" || tipo === "DebtRecovery") return null;
  if (tipo === "ProductAdsPayment") return { tipo: "ads", nome: "ADS (anúncios patrocinados)" };
  if (tipo === "ServiceFee" && desc === "Subscription") return { tipo: "mensalidade", nome: "mensalidade" };
  return { tipo: `outros_${tipo || "sem_tipo"}`, nome: desc || tipo || "lançamento sem nome" };
}

const mesBrasilia = (quando: string) => new Date(new Date(quando).getTime() - 3 * 3600e3).toISOString().slice(0, 7);

/** Junta os lançamentos por canal, conta, mês (de Brasília) e tipo. `valor` do lançamento: negativo = saiu da loja. */
export function somar(lancs: Lancamento[]): CustoConta[] {
  const m = new Map<string, CustoConta>();
  for (const l of lancs) {
    const mes = mesBrasilia(l.data), k = `${l.canal}|${l.conta}|${mes}|${l.tipo}`;
    const c = m.get(k) ?? { canal: l.canal, conta: l.conta, mes, tipo: l.tipo, nome: l.nome, valor: 0, lancamentos: 0 };
    c.valor = r2(c.valor - l.valor);
    c.lancamentos++;
    m.set(k, c);
  }
  return [...m.values()].sort((a, b) => `${a.mes}${a.canal}${a.conta}${a.tipo}`.localeCompare(`${b.mes}${b.canal}${b.conta}${b.tipo}`));
}

// na Dafiti o lançamento que é da conta (e não de uma venda) vem com este nº de pedido; a mensalidade vem sem pedido
const PEDIDO_DA_CONTA: Record<string, string> = { A: "123456", C: "654321" }; // números fictícios

async function lerDafiti(conta: "A" | "C", desde: string): Promise<Lancamento[]> {
  const { chamar } = await import("../../../compartilhado/canais/dafiti.ts");
  const periodo = { startDate: `${desde}T03:00:00.000Z`, endDate: new Date(Date.now() + 864e5).toISOString() };
  const vistos = new Set<number>(), lancs: Lancamento[] = [];
  for (const statementType of ["marketplace", "consignment"])
    for (const filtro of [{ "orderNumbers[]": [PEDIDO_DA_CONTA[conta]] }, { "typeIds[]": [1] }])
      for (let offset = 0; ; offset += 100) {
        const r: any = await chamar(conta, "/v2/finance/transactions", { cru: true, query: { ...periodo, ...filtro, statementType, limit: 100, offset, sort: "id" } });
        for (const t of r.items ?? []) {
          if (vistos.has(t.id)) continue;
          vistos.add(t.id);
          lancs.push({ canal: "DAFITI", conta, data: t.date, ...tipoDafiti(t), valor: Number(t.amount?.value ?? t.amount) });
        }
        if ((r.items ?? []).length < 100) break;
      }
  return lancs;
}

async function lerAmazon(conta: string, desde: string): Promise<Lancamento[]> {
  const { chamar, MARKETPLACE } = await import("../../../compartilhado/canais/amazon.ts");
  const lancs: Lancamento[] = [];
  for (let next = ""; ;) {
    const q: Record<string, string> = { postedAfter: `${desde}T03:00:00.000Z`, marketplaceId: MARKETPLACE };
    if (next) q.nextToken = next;
    const r = await chamar("GET", "/finances/2024-06-19/transactions", q);
    for (const t of r.payload?.transactions ?? []) {
      if ((t.relatedIdentifiers ?? []).some((i: any) => i.relatedIdentifierName === "ORDER_ID" && i.relatedIdentifierValue)) continue;
      const tipo = tipoAmazon(t);
      if (tipo) lancs.push({ canal: "AMAZON", conta, data: t.postedDate, ...tipo, valor: Number(t.totalAmount?.currencyAmount ?? 0) });
    }
    next = r.payload?.nextToken ?? "";
    if (!next) break;
  }
  return lancs;
}

const FONTES: { canal: string; conta: string; ler: (desde: string) => Promise<Lancamento[]> }[] = [
  { canal: "DAFITI", conta: "A", ler: (d) => lerDafiti("A", d) },
  { canal: "DAFITI", conta: "C", ler: (d) => lerDafiti("C", d) },
  { canal: "AMAZON", conta: "A", ler: (d) => lerAmazon("A", d) },
];

/** Lê cada conta desde `desde` (AAAA-MM-01) e regrava os meses lidos. Conta que falha fica com o que já estava gravado. */
export async function atualizarCustosConta(desde: string, gravar = true): Promise<{ linhas: CustoConta[]; falhas: string[] }> {
  if (!/^\d{4}-\d{2}-01$/.test(desde)) throw new Error(`"desde" tem de ser o 1º dia de um mês (AAAA-MM-01), veio ${desde}`);
  const linhas: CustoConta[] = [], falhas: string[] = [];
  const agora = new Date().toISOString();
  for (const f of FONTES) {
    try {
      const doMes = somar(await f.ler(desde)).filter((c) => c.mes >= desde.slice(0, 7));
      linhas.push(...doMes);
      if (gravar) db.transaction(() => {
        db.run("DELETE FROM custos_conta WHERE canal = ? AND conta = ? AND mes >= ?", [f.canal, f.conta, desde.slice(0, 7)]);
        for (const c of doMes) db.run("INSERT INTO custos_conta VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [c.canal, c.conta, c.mes, c.tipo, c.nome, c.valor, c.lancamentos, agora]);
      })();
    } catch (e: any) { falhas.push(`${f.canal} ${f.conta}: ${String(e?.message ?? e).slice(0, 200)}`); }
  }
  return { linhas, falhas };
}

/** O que está gravado para o mês (AAAA-MM), com o total (sem o que é FORA_DO_TOTAL) e quando foi lido. */
export function custosDaConta(mes: string): { linhas: CustoConta[]; total: number; aParte: number; atualizado: string } {
  const linhas = db.query("SELECT canal, conta, mes, tipo, nome, valor, lancamentos FROM custos_conta WHERE mes = ? ORDER BY valor DESC").all(mes) as CustoConta[];
  const soma = (fora: boolean) => r2(linhas.filter((c) => FORA_DO_TOTAL.has(c.tipo) === fora).reduce((a, c) => a + c.valor, 0));
  const atualizado = String((db.query("SELECT MAX(atualizado) m FROM custos_conta").get() as any)?.m ?? "");
  return { linhas, total: soma(false), aParte: soma(true), atualizado };
}

if (import.meta.main) {
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const padrao = new Date(Date.UTC(Number(hoje.slice(0, 4)), Number(hoje.slice(5, 7)) - 3, 1)).toISOString().slice(0, 10);
  const desde = Bun.argv.find((a) => a.startsWith("--desde="))?.slice(8) ?? padrao;
  const { linhas, falhas } = await atualizarCustosConta(desde, !Bun.argv.includes("--sem-gravar"));
  let mes = "";
  linhas.sort((a, b) => a.mes.localeCompare(b.mes) || b.valor - a.valor);
  for (const c of linhas) {
    if (c.mes !== mes) {
      mes = c.mes;
      const doMes = linhas.filter((x) => x.mes === mes && !FORA_DO_TOTAL.has(x.tipo));
      console.log(`\n${mes}: R$ ${r2(doMes.reduce((a, x) => a + x.valor, 0)).toFixed(2)} de custo da conta`);
    }
    console.log(`  ${`${c.canal} ${c.conta}`.padEnd(11)} ${c.valor.toFixed(2).padStart(10)}  ${c.nome}${FORA_DO_TOTAL.has(c.tipo) ? "  [fora do total]" : ""} (${c.lancamentos} lanç.)`);
  }
  for (const f of falhas) console.log(`FALHOU ${f}`);
  console.log(Bun.argv.includes("--sem-gravar") ? "\nsó mostrei; nada gravado." : "\ngravado na base.");
  if (falhas.length) process.exitCode = 1;
}
