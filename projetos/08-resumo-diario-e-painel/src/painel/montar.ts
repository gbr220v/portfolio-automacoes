// montar.ts — Painel Geral (pedido do dono em 01/12/2026: "Dashboard geral consolidado"; blocos e frequência aprovados:
// 1 vez por dia, às 7h40). Junta num retrato só o que os outros robôs da VPS já calculam e manda para a tela pelo Web
// App "Robô Painel Geral" (robo-painel-geral.gs), que regrava um arquivo de texto no Drive. A tela lê esse arquivo.
//
//   bun montar.ts                    mostra o resumo e não manda nada
//   bun montar.ts --enviar           manda para a tela (o que o painel-geral.timer roda às 7h40)
//   bun montar.ts --dia=2026-12-02   como se hoje fosse esse dia
//
// Fontes (todas na mesma VPS, só leitura; nada aqui chama API de canal):
//   resumo/dados/painel.json           vendas de ontem, meta do mês, preço abaixo da regra (resumo do dono, 7h30)
//   precificação (SQLite)              margem do mês por canal e conta (rotina da precificação, 6h15)
//   receber/dados/receber.json         o que os canais ainda vão pagar (robô do a receber, 7h)
//   estoque-alerta/dados/estado.json   tamanhos zerados e acabando nos canais (robô de estoque, de hora em hora)
//   sla-chat/dados/estado.json         clientes esperando resposta e reclamações do ML (vigia do chat, a cada minuto)
//   score/dados/historico/<dia>.json   notas das lojas (robô do score, 7h45: às 7h40 vale a leitura do dia anterior)
//   lives-tiktok/dados/painel.json     comissão das lives do mês (robô das lives, de hora em hora)
//   parceiro-sku/dados/estado.json     vendas do parceiro de dropshipping sem SKU
// Nada de cliente (LGPD): só contagens, canal, conta, SKU e valores. Cada bloco que falhar vira um aviso e o resto sai.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const L1 = process.env.RAIZ_ROBOS ?? join(import.meta.dir, "..");
const arg = (n: string) => Bun.argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
const ENVIAR = Bun.argv.includes("--enviar");

const hojeBR = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const somar = (s: string, dias: number) => { const [a, m, d] = s.split("-").map(Number); return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10); };
const diaBR = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(ms));
const r2 = (n: number) => Math.round(n * 100) / 100;
const HOJE = arg("dia") ?? hojeBR();
const ONTEM = somar(HOJE, -1);
const MES = ONTEM.slice(0, 7); // no dia 1º o painel ainda mostra o mês que acabou de fechar

const avisos: string[] = [];
const lerJson = (rel: string) => JSON.parse(readFileSync(join(L1, rel), "utf8"));
const idadeHoras = (rel: string) => (Date.now() - statSync(join(L1, rel)).mtimeMs) / 3600e3;
/** Um bloco do painel: se falhar, vira aviso e o bloco fica null (a tela mostra "não consegui ler"). */
async function bloco<T>(nome: string, fn: () => T | Promise<T>): Promise<T | null> {
  try { return await fn(); } catch (e: any) { avisos.push(`${nome}: ${String(e?.message ?? e).slice(0, 160)}`); return null; }
}

// ───────── 1–3. vendas, meta e preço (resumo do dono) ─────────
async function lerResumo() {
  const rel = "resumo/dados/painel.json";
  // o resumo do dono roda às 7h30 e leva alguns minutos (SoftUp): espera até 20 min pelo número de ontem
  for (let i = 0; ; i++) {
    const d = existsSync(join(L1, rel)) ? lerJson(rel) : null;
    if (d?.ontem === ONTEM) return d;
    if (!ENVIAR || i >= 40) throw new Error(d ? `o resumo do dono ainda é de ${d.ontem}` : "o resumo do dono ainda não gravou os números do painel");
    await Bun.sleep(30_000);
  }
}

// ───────── 4. margem do mês (precificação) ─────────
async function lerMargem() {
  const { linhasComMargem, adsSemVenda } = await import("../externo.ts");
  const { db } = await import("../externo.ts");
  const de = `${MES}-01`;
  const linhas = linhasComMargem({ de, ate: ONTEM });
  if (!linhas.length) throw new Error(`a base da precificação não tem vendas de ${de} a ${ONTEM}`);
  type G = { canal: string; conta: string; pedidos: Set<string>; pares: number; bruto: number; taxas: number; repasse: number; custo: number; imposto: number; ads: number; margem: number; brutoComCusto: number; paresSemCusto: number; naoPagos: Set<string>; ultimoDia: string };
  const grupos = new Map<string, G>();
  const prejuizo = new Map<string, { canal: string; conta: string; sku: string; titulo: string; pares: number; margem: number; bruto: number }>();
  for (const l of linhas) {
    const k = `${l.canal}|${l.conta}`;
    const g = grupos.get(k) ?? { canal: l.canal, conta: l.conta, pedidos: new Set(), pares: 0, bruto: 0, taxas: 0, repasse: 0, custo: 0, imposto: 0, ads: 0, margem: 0, brutoComCusto: 0, paresSemCusto: 0, naoPagos: new Set(), ultimoDia: "" };
    grupos.set(k, g);
    if (l.dia > g.ultimoDia) g.ultimoDia = l.dia;
    if (l.status !== "pago") { g.naoPagos.add(l.pedido); continue; }
    g.pedidos.add(l.pedido); g.pares += l.quantidade; g.bruto += l.bruto; g.taxas += l.taxas; g.repasse += l.repasse; g.imposto += l.imposto; g.ads += l.ads;
    if (l.custo === null || l.margem === null) { g.paresSemCusto += l.quantidade; continue; }
    g.custo += l.custo; g.margem += l.margem; g.brutoComCusto += l.bruto;
    if (l.margem < 0) {
      const kp = `${l.canal}|${l.conta}|${l.sku}`;
      const p = prejuizo.get(kp) ?? { canal: l.canal, conta: l.conta, sku: l.sku, titulo: String(l.titulo).slice(0, 70), pares: 0, margem: 0, bruto: 0 };
      p.pares += l.quantidade; p.margem += l.margem; p.bruto += l.bruto;
      prejuizo.set(kp, p);
    }
  }
  const contas = [...grupos.values()].map((g) => ({
    canal: g.canal, conta: g.conta, pedidos: g.pedidos.size, pares: g.pares, bruto: r2(g.bruto), taxas: r2(g.taxas), repasse: r2(g.repasse),
    custo: r2(g.custo), imposto: r2(g.imposto), ads: r2(g.ads), margem: r2(g.margem), brutoComCusto: r2(g.brutoComCusto),
    margemPct: g.brutoComCusto ? r2((g.margem / g.brutoComCusto) * 100) : null, taxaPct: g.bruto ? r2((g.taxas / g.bruto) * 100) : null,
    paresSemCusto: g.paresSemCusto, cancelados: g.naoPagos.size, ultimoDia: g.ultimoDia,
  })).sort((a, b) => b.bruto - a.bruto);
  const semVenda = adsSemVenda({ de, ate: ONTEM });
  // custos da conta do mês (mensalidade, multa, estúdio, ADS da Amazon): fora das vendas, lidos pela rotina das 6h15
  const { custosDaConta, FORA_DO_TOTAL } = await import("../externo.ts");
  const cc = custosDaConta(MES);
  if (cc.atualizado && Date.now() - Date.parse(cc.atualizado) > 30 * 3600e3) avisos.push(`custos da conta: a última leitura foi em ${cc.atualizado.slice(0, 10)}`);
  const atualizada = String((db.query("SELECT MAX(atualizado) m FROM itens").get() as any)?.m ?? "");
  if (atualizada && Date.now() - Date.parse(atualizada) > 30 * 3600e3) avisos.push(`margem: a última coleta da precificação foi em ${atualizada.slice(0, 10)}`);
  return {
    de, ate: ONTEM, atualizada, contas,
    adsSemVenda: r2(semVenda.reduce((a, x) => a + x.custo, 0)),
    custosConta: cc.atualizado ? {
      total: cc.total, aParte: cc.aParte,
      linhas: cc.linhas.map((c) => ({ canal: c.canal, conta: c.conta, nome: c.nome, valor: c.valor, foraDoTotal: FORA_DO_TOTAL.has(c.tipo) })),
    } : null,
    prejuizo: [...prejuizo.values()].sort((a, b) => a.margem - b.margem).slice(0, 12).map((p) => ({ ...p, margem: r2(p.margem), bruto: r2(p.bruto) })),
    prejuizoPares: [...prejuizo.values()].reduce((a, p) => a + p.pares, 0),
    prejuizoValor: r2([...prejuizo.values()].reduce((a, p) => a + p.margem, 0)),
  };
}

// ───────── 5. a receber ─────────
function lerReceber() {
  const r = lerJson("receber/dados/receber.json");
  if (r.dia !== HOJE) avisos.push(`à receber: a última leitura é de ${r.dia}`);
  const porConta = new Map<string, { canal: string; conta: string; total: number; passou: number }>();
  let total = 0, retido = 0, passou = 0, semData = 0, proximos7 = 0;
  const em7 = somar(r.dia, 7);
  for (const p of r.parcelas as any[]) {
    const v = Number(p.valor) || 0;
    if (p.situacao === "retido") { retido += v; continue; }
    total += v;
    const k = `${p.canal}|${p.conta}`;
    const c = porConta.get(k) ?? { canal: p.canal, conta: p.conta, total: 0, passou: 0 };
    c.total += v;
    if (p.situacao !== "disponivel") {
      if (!p.data) semData += v;
      else if (p.data < r.dia) { passou += v; c.passou += v; }
      else if (p.data <= em7) proximos7 += v;
    }
    porConta.set(k, c);
  }
  return {
    dia: r.dia, total: r2(total), retido: r2(retido), passou: r2(passou), semData: r2(semData), proximos7: r2(proximos7),
    contas: [...porConta.values()].map((c) => ({ ...c, total: r2(c.total), passou: r2(c.passou) })).sort((a, b) => b.total - a.total),
    semLeitura: (r.sem_leitura ?? []).map((s: any) => `${s.canal} ${s.contas}`),
  };
}

// ───────── 6. estoque nos canais ─────────
function lerEstoque() {
  const rel = "estoque-alerta/dados/estado.json";
  const es = lerJson(rel);
  if (idadeHoras(rel) > 26) avisos.push(`estoque: o robô de estoque não grava desde ${String(es.gravado ?? "").slice(0, 10)}`);
  const regs = Object.entries<any>(es.estado ?? {});
  // chave "Canal|Conta|anúncio|SKU"; z = era infinito (≥100) e zerou; b = infinito abaixo de 100; p = 0 no canal com par na planilha
  const agrupar = (filtro: (r: any) => boolean) => {
    const porSku = new Map<string, Set<string>>();
    for (const [k, r] of regs) {
      if (!filtro(r)) continue;
      const [canal, conta, , sku] = k.split("|");
      if (!sku) continue;
      const s = porSku.get(sku) ?? new Set<string>();
      s.add(`${canal} ${conta}`);
      porSku.set(sku, s);
    }
    return [...porSku].map(([sku, contas]) => ({ sku, contas: [...contas].sort() })).sort((a, b) => b.contas.length - a.contas.length || a.sku.localeCompare(b.sku));
  };
  const zerados = agrupar((r) => r.z && r.e <= 0), acabando = agrupar((r) => r.b && r.e > 0), pendentes = agrupar((r) => r.p);
  return {
    gravado: es.gravado ?? "", anunciosLidos: regs.length,
    zerados: zerados.length, acabando: acabando.length, pendentes: pendentes.length,
    listaZerados: zerados.slice(0, 30), listaPendentes: pendentes.slice(0, 30), listaAcabando: acabando.slice(0, 15),
    falhas: (es.falhas ?? []).map((f: any) => String(f?.conta ?? f).slice(0, 80)),
  };
}

// ───────── 7. atendimento ─────────
function lerAtendimento() {
  const rel = "sla-chat/dados/estado.json";
  const c = lerJson(rel);
  if (idadeHoras(rel) > 2) avisos.push(`atendimento: o vigia do chat não grava há ${Math.round(idadeHoras(rel))} h`);
  const curto = (canal: string) => (canal === "Mercado Livre" ? "ML" : canal);
  const itens = Object.values<any>(c.itens ?? {});
  const porConta = new Map<string, number>();
  for (const i of itens) porConta.set(`${curto(i.canal)} ${i.conta}`, (porConta.get(`${curto(i.canal)} ${i.conta}`) ?? 0) + 1);
  const maisAntigo = itens.length ? Math.min(...itens.map((i) => Number(i.desde) || Date.now())) : null;
  const recs = Object.entries<any>(c.reclamacoes ?? {}).flatMap(([conta, x]) => Object.values<any>(x ?? {}).map((r) => ({ conta, vez: !!r.vez, tipo: String(r.tipo ?? "") })));
  const ontem = (c.historico ?? []).filter((h: any) => h.dia === ONTEM && Number.isFinite(h.min));
  const mediaOntem = ontem.length ? Math.round(ontem.reduce((a: number, h: any) => a + h.min, 0) / ontem.length) : null;
  return {
    esperando: itens.length, porConta: [...porConta].map(([conta, qtd]) => ({ conta, qtd })).sort((a, b) => b.qtd - a.qtd),
    maisAntigoDesde: maisAntigo ? new Date(maisAntigo).toISOString() : null,
    reclamacoes: recs.length, reclamacoesNossaVez: recs.filter((r) => r.vez).length,
    reclamacoesPorConta: ["A", "B"].map((conta) => ({ conta: `ML ${conta}`, abertas: recs.filter((r) => r.conta === conta).length, nossaVez: recs.filter((r) => r.conta === conta && r.vez).length })),
    respondidasOntem: ontem.length, minutosMedioOntem: mediaOntem,
  };
}

// ───────── 8. notas das lojas ─────────
function lerScore() {
  const pasta = join(L1, "score", "dados", "historico");
  const dias = readdirSync(pasta).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  if (!dias.length) throw new Error("o robô do score ainda não tem leitura");
  const ultimo = dias[dias.length - 1];
  const lojas = JSON.parse(readFileSync(join(pasta, ultimo), "utf8")) as any[];
  return {
    dia: ultimo.slice(0, 10),
    lojas: lojas.map((l) => ({
      loja: l.loja, status: l.status, resumo: String(l.resumo ?? ""),
      fora: (l.indicadores ?? []).filter((i: any) => i.status === "ruim" || i.status === "atencao")
        .map((i: any) => ({ nome: i.nome, texto: i.texto, meta: i.meta ?? "", status: i.status })),
    })),
  };
}

// ───────── 9. lives do TikTok ─────────
function lerLives() {
  const rel = "lives-tiktok/dados/painel.json";
  if (!existsSync(join(L1, rel))) throw new Error("o robô das lives ainda não gravou o resumo do painel");
  const l = lerJson(rel);
  const mes = l.meses.find((m: any) => m.mes === MES) ?? l.meses[l.meses.length - 1];
  return { atualizado: l.atualizado, ...mes, avisos: (l.avisos ?? []).slice(0, 6) };
}

// ───────── parceiro de dropshipping: vendas sem SKU ─────────
function lerParceiro() {
  const st = lerJson("parceiro-sku/dados/estado.json");
  const pend = Object.values<any>(st.vendas ?? {}).filter((r) => r.ruins > 0 && !r.corrigida);
  return { vendas: pend.length, pares: pend.reduce((a, r) => a + r.ruins, 0) };
}

// ───────── texto seguro para a tela ─────────
// A tela tira toda barra invertida antes de ler (o conector do Drive acrescenta barras), então nenhum texto pode ter
// barra invertida nem aspas duplas: troca por "/" e "'".
const limpar = (x: any): any =>
  typeof x === "string" ? x.replace(/\\/g, "/").replace(/"/g, "'").replace(/[\u0000-\u001f]/g, " ")
    : Array.isArray(x) ? x.map(limpar)
    : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, limpar(v)])) : x;

async function enviar(retrato: object): Promise<string> {
  const kv = { URL: process.env.WEBAPP_URL ?? "", SEGREDO: process.env.WEBAPP_SEGREDO ?? "" };
  if (!kv.URL || !kv.SEGREDO) throw new Error("Web App não configurado: faltam WEBAPP_URL ou WEBAPP_SEGREDO");
  for (let tentativa = 1; ; tentativa++) {
    try {
      // o Apps Script responde o POST com 302 e a resposta tem de ser buscada com GET
      const post = await fetch(kv.URL, { method: "POST", headers: { "Content-Type": "application/json" }, redirect: "manual", body: JSON.stringify({ segredo: kv.SEGREDO, acao: "gravar", retrato }), signal: AbortSignal.timeout(120_000) });
      const destino = post.headers.get("location");
      const r = destino ? await fetch(destino, { redirect: "manual", signal: AbortSignal.timeout(120_000) }) : post;
      const json = JSON.parse(await r.text());
      if (!json.ok) throw Object.assign(new Error(json.erro ?? "erro sem mensagem"), { definitivo: true });
      return `${json.bytes} bytes no arquivo "${json.arquivo}"`;
    } catch (e: any) {
      if (e.definitivo || tentativa >= 3) throw e;
      await Bun.sleep(20_000 * tentativa);
    }
  }
}

// ───────── rodada ─────────
const resumo = await bloco("vendas e meta", lerResumo);
const retrato = limpar({
  lido: HOJE, ontem: ONTEM, mes: MES, geradoEm: new Date().toISOString(),
  vendas: resumo?.vendas ?? null, meta: resumo?.meta ?? null, preco: resumo?.preco ?? null,
  margem: await bloco("margem", lerMargem),
  receber: await bloco("à receber", lerReceber),
  estoque: await bloco("estoque", lerEstoque),
  atendimento: await bloco("atendimento", lerAtendimento),
  score: await bloco("notas das lojas", lerScore),
  lives: await bloco("lives", lerLives),
  parceiro: await bloco("parceiro de dropshipping", lerParceiro),
});
retrato.avisos = limpar(avisos);
const BLOCOS = ["vendas", "meta", "preco", "margem", "receber", "estoque", "atendimento", "score", "lives", "parceiro"];
retrato.conferencia = { blocos: BLOCOS.filter((b) => retrato[b] !== null), faltam: BLOCOS.filter((b) => retrato[b] === null) };

const R = (n: number | null | undefined) => (n == null ? "—" : `R$ ${Math.round(n).toLocaleString("pt-BR")}`);
console.log(`Painel Geral de ${HOJE} (vendas de ${ONTEM}, mês ${MES})`);
if (retrato.vendas) console.log(`  vendas de ontem: ${R(retrato.vendas.total)} · ${retrato.vendas.pedidos} pedidos`);
if (retrato.meta) console.log(`  meta: ${R(retrato.meta.acumulado)} de ${R(retrato.meta.meta)} · projeção ${R(retrato.meta.projecao)}`);
if (retrato.margem) {
  const t = retrato.margem.contas.reduce((a: any, c: any) => ({ bruto: a.bruto + c.bruto, margem: a.margem + c.margem, base: a.base + c.brutoComCusto }), { bruto: 0, margem: 0, base: 0 });
  console.log(`  margem do mês: ${R(t.margem)} sobre ${R(t.base)} com custo (${t.base ? ((t.margem / t.base) * 100).toFixed(1) : "—"}%) · vendido ${R(t.bruto)} em ${retrato.margem.contas.length} contas`);
  const cc = retrato.margem.custosConta;
  if (cc) console.log(`  custos da conta no mês: ${R(cc.total)} em ${cc.linhas.filter((l: any) => !l.foraDoTotal).length} itens · sobra ${R(t.margem - cc.total)}${cc.aParte ? ` · à parte (a confirmar): ${R(cc.aParte)}` : ""}`);
}
if (retrato.receber) console.log(`  a receber: ${R(retrato.receber.total)} (+ ${R(retrato.receber.retido)} retido) · passou da data ${R(retrato.receber.passou)}`);
if (retrato.estoque) console.log(`  estoque: ${retrato.estoque.zerados} SKUs zerados · ${retrato.estoque.acabando} acabando · ${retrato.estoque.pendentes} com par na planilha e 0 no canal`);
if (retrato.atendimento) console.log(`  atendimento: ${retrato.atendimento.esperando} esperando · ${retrato.atendimento.reclamacoes} reclamações (${retrato.atendimento.reclamacoesNossaVez} nossa vez)`);
if (retrato.score) console.log(`  notas (${retrato.score.dia}): ${retrato.score.lojas.map((l: any) => `${l.loja} ${l.status}`).join(" · ")}`);
if (retrato.lives) console.log(`  lives ${retrato.lives.mes}: ${retrato.lives.apresentadores.map((a: any) => `${a.nome} ${R(a.comissao)}`).join(" · ")}`);
for (const a of avisos) console.log(`  AVISO ${a}`);
const texto = JSON.stringify(retrato);
console.log(`  ${texto.length} bytes, blocos: ${retrato.conferencia.blocos.join(", ")}${retrato.conferencia.faltam.length ? ` · faltam: ${retrato.conferencia.faltam.join(", ")}` : ""}`);
if (ENVIAR) console.log(`Enviado para a tela: ${await enviar(retrato)}`);
