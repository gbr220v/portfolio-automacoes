// Painel web da precificação: venda líquida e margem por canal, custos e parâmetros. Só com login.
//
//   bun servidor.ts                 http://127.0.0.1:8787  (PORTA, HOST e HTTPS=1 por variável de ambiente)
// Na VPS fica atrás do Caddy (HTTPS) e só escuta em 127.0.0.1. Usuários: bun usuarios.ts criar <usuario> "<nome>".
import { db } from "./base.ts";
import {
  adsSemVenda, apagarCustoManual, gravarAds, gravarCustoManual, gravarParametro, linhasComMargem, parametro, type LinhaMargem,
} from "./margem.ts";
import { abrirSessao, conferirSenha, fecharSessao, usuarioDaSessao } from "./usuarios.ts";
import { converterSku, partes } from "./tabela-precos/mapa.ts";

const PORTA = Number(process.env.PORTA ?? 8787), HOST = process.env.HOST ?? "127.0.0.1", SEGURO = process.env.HTTPS === "1";
const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const inteiro = new Intl.NumberFormat("pt-BR");
const brl = (v: number) => moeda.format(v);
const pct = (v: number) => (Number.isFinite(v) ? `${(v * 100).toFixed(1).replace(".", ",")}%` : "—");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const dataBR = (d: string) => d.split("-").reverse().join("/");
const hojeBR = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const neg = (v: number | null) => (v !== null && v < 0 ? ' class="neg"' : "");
const NOME_CANAL: Record<string, string> = { ML: "Mercado Livre", SHOPEE: "Shopee", TIKTOK: "TikTok", DAFITI: "Dafiti", AMAZON: "Amazon", MAGALU: "Magalu", SHEIN: "Shein", NETSHOES: "Netshoes" };

const CSS = `
:root{--fundo:#f6f7f9;--cartao:#fff;--texto:#1b1f24;--suave:#5b6470;--linha:#e3e6ea;--marca:#1f4e79;--neg:#b42318;--pos:#067647;--aviso:#fff6e0}
@media (prefers-color-scheme:dark){:root{--fundo:#111418;--cartao:#1a1f25;--texto:#e8eaed;--suave:#9aa3ad;--linha:#2a3139;--marca:#7fb2e5;--neg:#ff8a80;--pos:#7ad69b;--aviso:#3a3020}}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--fundo);color:var(--texto)}
header{background:var(--cartao);border-bottom:1px solid var(--linha);padding:10px 16px;display:flex;gap:18px;align-items:center;flex-wrap:wrap}
header b{color:var(--marca)}header a{color:var(--texto);text-decoration:none}header a.ativo{font-weight:600;color:var(--marca)}
header form{margin-left:auto}main{padding:16px;max-width:1280px;margin:0 auto}
h1{font-size:20px;margin:4px 0 12px}h2{font-size:16px;margin:22px 0 8px}
.cartoes{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.cartao{background:var(--cartao);border:1px solid var(--linha);border-radius:8px;padding:10px 12px}
.cartao small{color:var(--suave);display:block}.cartao strong{font-size:18px;display:block;margin-top:2px}
.tabela{overflow-x:auto;background:var(--cartao);border:1px solid var(--linha);border-radius:8px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:6px 10px;border-bottom:1px solid var(--linha);text-align:right;white-space:nowrap}
th{font-weight:600;color:var(--suave);font-size:13px}td.t,th.t{text-align:left}tr:last-child td{border-bottom:0}
.neg{color:var(--neg)}.pos{color:var(--pos)}.aviso{background:var(--aviso);border:1px solid var(--linha);border-radius:8px;padding:8px 12px;margin:10px 0}
form.filtro{display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin-bottom:12px}label{font-size:13px;color:var(--suave);display:flex;flex-direction:column;gap:2px}
input,select,button{font:inherit;padding:6px 8px;border:1px solid var(--linha);border-radius:6px;background:var(--cartao);color:var(--texto)}
button{background:var(--marca);color:#fff;border:0;cursor:pointer}button.leve{background:transparent;color:var(--marca);border:1px solid var(--linha)}
.nota{color:var(--suave);font-size:13px;margin-top:18px}.login{max-width:340px;margin:12vh auto;background:var(--cartao);border:1px solid var(--linha);border-radius:10px;padding:22px}
.login form{display:flex;flex-direction:column;gap:10px}`;

function pagina(titulo: string, u: { nome: string } | null, ativo: string, corpo: string) {
  const nav = u
    ? `<header><b>Precificação</b>${[["/", "Painel"], ["/custos", "Custos"], ["/parametros", "Parâmetros"]]
        .map(([h, n]) => `<a href="${h}"${ativo === h ? ' class="ativo"' : ""}>${n}</a>`).join("")}
       <form method="post" action="/sair"><span style="color:var(--suave);margin-right:8px">${esc(u.nome)}</span><button class="leve">Sair</button></form></header>`
    : "";
  return new Response(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(titulo)}</title><style>${CSS}</style></head><body>${nav}<main>${corpo}</main></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
}
const redirecionar = (para: string, cookie?: string) => new Response(null, { status: 303, headers: { location: para, ...(cookie ? { "set-cookie": cookie } : {}) } });
const cookie = (req: Request, nome: string) => req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${nome}=`))?.slice(nome.length + 1);

// ─── agregação ───
type Soma = ReturnType<typeof somar>;
function somar(ls: LinhaMargem[]) {
  const pagas = ls.filter((l) => l.status === "pago"), com = pagas.filter((l) => l.custo !== null), fora = ls.filter((l) => l.status !== "pago");
  const s = (a: LinhaMargem[], f: (l: LinhaMargem) => number) => a.reduce((x, l) => x + f(l), 0);
  return {
    pedidos: new Set(pagas.map((l) => `${l.canal}|${l.conta}|${l.pedido}`)).size, unidades: s(pagas, (l) => l.quantidade),
    bruto: s(pagas, (l) => l.bruto), taxas: s(pagas, (l) => l.taxas), repasse: s(pagas, (l) => l.repasse),
    imposto: s(pagas, (l) => l.imposto), ads: s(pagas, (l) => l.ads), custo: s(com, (l) => l.custo!),
    brutoCom: s(com, (l) => l.bruto), unidadesCom: s(com, (l) => l.quantidade), margem: s(com, (l) => l.margem!), semCusto: pagas.length - com.length,
    brutoSem: s(pagas.filter((l) => l.custo === null), (l) => l.bruto), canceladas: fora.length, perda: s(fora, (l) => l.repasse),
    previstas: pagas.filter((l) => !l.liquidado).length,
  };
}
const agrupar = (ls: LinhaMargem[], chave: (l: LinhaMargem) => string) => {
  const m = new Map<string, LinhaMargem[]>();
  for (const l of ls) m.set(chave(l), [...(m.get(chave(l)) ?? []), l]);
  return [...m.entries()].map(([k, v]) => ({ k, s: somar(v) }));
};
const colunasSoma = (s: Soma) => `<td>${inteiro.format(s.unidades)}</td><td>${brl(s.bruto)}</td><td>${brl(s.taxas)}</td><td>${pct(s.taxas / s.bruto)}</td>
  <td>${brl(s.repasse)}</td><td>${brl(s.custo)}</td><td>${brl(s.imposto)}</td><td>${brl(s.ads)}</td><td${neg(s.margem)}>${brl(s.margem)}</td>
  <td${neg(s.margem)}>${pct(s.margem / s.brutoCom)}</td><td>${s.semCusto ? `<span class="neg">${s.semCusto}</span>` : "0"}</td>`;
const cabSoma = `<th>Pares</th><th>Vendido</th><th>Taxas do canal</th><th>Taxa %</th><th>Repasse</th><th>Custo</th><th>Imposto</th><th>ADS</th><th>Margem</th><th>Margem %</th><th>Sem custo</th>`;

function filtroDe(url: URL) {
  const hoje = hojeBR();
  return { de: url.searchParams.get("de") || `${hoje.slice(0, 7)}-01`, ate: url.searchParams.get("ate") || hoje, canal: url.searchParams.get("canal") || "", conta: url.searchParams.get("conta") || "" };
}

function painel(url: URL, u: any) {
  const f = filtroDe(url);
  const ls = linhasComMargem(f), t = somar(ls), pagas = ls.filter((l) => l.status === "pago");
  const semVenda = adsSemVenda(f), totalSemVenda = semVenda.reduce((a, x) => a + x.custo, 0);
  const canais = (db.query("SELECT DISTINCT canal FROM itens ORDER BY canal").all() as any[]).map((r) => r.canal);
  const contas = (db.query("SELECT DISTINCT conta FROM itens ORDER BY conta").all() as any[]).map((r) => r.conta);
  const opcoes = (lista: string[], atual: string, nomes: Record<string, string> = {}) =>
    `<option value="">Todos</option>${lista.map((c) => `<option value="${esc(c)}"${c === atual ? " selected" : ""}>${esc(nomes[c] ?? c)}</option>`).join("")}`;
  const qs = new URLSearchParams(f as any).toString();
  const cartao = (rotulo: string, valor: string, extra = "", cls = "") => `<div class="cartao"><small>${rotulo}</small><strong${cls}>${valor}</strong>${extra ? `<small>${extra}</small>` : ""}</div>`;

  const porCanal = agrupar(pagas, (l) => `${NOME_CANAL[l.canal] ?? l.canal} ${l.conta}${l.modalidade ? ` ${l.modalidade}` : ""}`).sort((a, b) => b.s.bruto - a.s.bruto);
  const porRef = agrupar(pagas, (l) => partes(l.sku).ref || "(sem SKU)").sort((a, b) => b.s.bruto - a.s.bruto).slice(0, 40);
  const negativas = pagas.filter((l) => l.margem !== null && l.margem < 0).sort((a, b) => a.margem! - b.margem!);
  const semCusto = agrupar(pagas.filter((l) => l.custo === null), (l) => converterSku(l.sku).split("-").slice(0, 2).join("-") || "(sem SKU)").sort((a, b) => b.s.bruto - a.s.bruto);

  return pagina("Precificação — Painel", u, "/", `
<h1>Venda líquida e margem</h1>
<form class="filtro" method="get">
  <label>De<input type="date" name="de" value="${esc(f.de)}"></label><label>Até<input type="date" name="ate" value="${esc(f.ate)}"></label>
  <label>Canal<select name="canal">${opcoes(canais, f.canal, NOME_CANAL)}</select></label><label>Conta<select name="conta">${opcoes(contas, f.conta)}</select></label>
  <button>Ver</button><a href="/vendas.csv?${esc(qs)}">Baixar planilha (CSV)</a>
</form>
${t.semCusto ? `<div class="aviso">${t.semCusto} vendas (${brl(t.brutoSem)}) estão <b>sem custo</b> e ficam fora da margem. Lance o custo em <a href="/custos">Custos</a>.</div>` : ""}
<div class="cartoes">
  ${cartao("Vendido (pagas)", brl(t.bruto), `${inteiro.format(t.pedidos)} pedidos, ${inteiro.format(t.unidades)} pares`)}
  ${cartao("Taxas do canal", brl(t.taxas), `${pct(t.taxas / t.bruto)} do vendido`)}
  ${cartao("Repasse", brl(t.repasse), t.previstas ? `${t.previstas} vendas ainda não fechadas pelo canal` : "tudo fechado pelo canal")}
  ${cartao("Custo dos pares", brl(t.custo))}
  ${cartao(`Imposto (${esc(parametro("imposto_pct"))}%)`, brl(t.imposto))}
  ${cartao("ADS nas vendas", brl(t.ads), totalSemVenda ? `+ ${brl(totalSemVenda)} sem venda` : "")}
  ${cartao("Margem", brl(t.margem), `${pct(t.margem / t.brutoCom)} do vendido com custo`, neg(t.margem))}
  ${cartao("Canceladas/devolvidas", inteiro.format(t.canceladas), t.perda ? `repasse delas: ${brl(t.perda)}${t.perda > 0 ? " (estorno ainda não lançado pelo canal)" : ""}` : "")}
</div>
<h2>Por canal e conta</h2>
<div class="tabela"><table><tr><th class="t">Canal</th>${cabSoma}</tr>
${porCanal.map((g) => `<tr><td class="t">${esc(g.k)}</td>${colunasSoma(g.s)}</tr>`).join("")}
<tr><td class="t"><b>Total</b></td>${colunasSoma(t)}</tr></table></div>
<h2>Por referência (40 que mais venderam)</h2>
<div class="tabela"><table><tr><th class="t">Ref.</th>${cabSoma}<th>Preço médio</th><th>Margem por par</th></tr>
${porRef.map((g) => `<tr><td class="t">${esc(g.k)}</td>${colunasSoma(g.s)}<td>${brl(g.s.bruto / g.s.unidades)}</td><td${neg(g.s.margem)}>${g.s.unidadesCom ? brl(g.s.margem / g.s.unidadesCom) : "—"}</td></tr>`).join("")}
</table></div>
<h2>Vendas com margem negativa (${negativas.length})</h2>
${negativas.length ? `<div class="tabela"><table><tr><th class="t">Dia</th><th class="t">Canal</th><th class="t">Pedido</th><th class="t">SKU</th><th>Vendido</th><th>Taxas</th><th>Repasse</th><th>Custo</th><th>Imposto</th><th>ADS</th><th>Margem</th></tr>
${negativas.slice(0, 100).map((l) => `<tr><td class="t">${dataBR(l.dia)}</td><td class="t">${esc(NOME_CANAL[l.canal] ?? l.canal)} ${esc(l.conta)}</td><td class="t">${esc(l.pedido)}</td><td class="t">${esc(l.sku)}</td>
<td>${brl(l.bruto)}</td><td>${brl(l.taxas)}</td><td>${brl(l.repasse)}</td><td>${brl(l.custo!)}</td><td>${brl(l.imposto)}</td><td>${brl(l.ads)}</td><td class="neg">${brl(l.margem!)}</td></tr>`).join("")}
</table></div>${negativas.length > 100 ? `<p class="nota">Mostrando as 100 piores; o CSV tem todas.</p>` : ""}` : "<p>Nenhuma.</p>"}
${semCusto.length ? `<h2>Vendido sem custo</h2><div class="tabela"><table><tr><th class="t">Começo do SKU</th><th>Vendas</th><th>Pares</th><th>Vendido</th></tr>
${semCusto.map((g) => `<tr><td class="t">${esc(g.k)}</td><td>${g.s.semCusto}</td><td>${g.s.unidades}</td><td>${brl(g.s.bruto)}</td></tr>`).join("")}</table></div>` : ""}
${semVenda.length ? `<h2>ADS sem venda no mês (${brl(totalSemVenda)})</h2><div class="tabela"><table><tr><th class="t">Canal</th><th class="t">Anúncio</th><th class="t">Mês</th><th>Gasto</th></tr>
${semVenda.slice(0, 30).map((a) => `<tr><td class="t">${esc(NOME_CANAL[a.canal] ?? a.canal)} ${esc(a.conta)}</td><td class="t">${esc(a.anuncio)}</td><td class="t">${esc(a.mes)}</td><td>${brl(a.custo)}</td></tr>`).join("")}
</table></div>${semVenda.length > 30 ? `<p class="nota">${semVenda.length} anúncios; mostrando os 30 de maior gasto.</p>` : ""}` : ""}
<p class="nota"><b>Como se calcula.</b> Vendido = o que o comprador pagou pelos pares, sem o frete pago por ele. Taxas do canal = comissão, tarifas,
frete cobrado da loja e cupom bancado pela loja, como o próprio canal informa em cada pedido. Repasse = vendido − taxas do canal.
Margem = repasse − custo do par − imposto (${esc(parametro("imposto_pct"))}% sobre o vendido) − ADS. ADS por anúncio = gasto do mês do anúncio ÷ pares
vendidos dele no mês; ADS lançado por conta (Dafiti) = rateado pelo vendido da conta no mês. Venda "não fechada" usa o valor que o canal prevê e
pode mudar com devolução ou ajuste. Canceladas e devolvidas ficam fora das somas; o repasse delas aparece no cartão próprio (negativo = custo
que ficou com a loja, como frete e parte da comissão; positivo = devolução em que o canal ainda não lançou o estorno).</p>`);
}

function csv(url: URL) {
  const f = filtroDe(url);
  const n = (v: number | null) => (v === null ? "" : v.toFixed(2).replace(".", ","));
  const cab = ["dia", "canal", "conta", "modalidade", "pedido", "status", "sku", "titulo", "anuncio", "pares", "vendido", "cupom_loja", "comissao", "tarifa", "frete", "outras", "repasse", "fechado_pelo_canal", "custo", "imposto", "ads", "margem"];
  const linhas = linhasComMargem(f).map((l) => [dataBR(l.dia), l.canal, l.conta, l.modalidade, l.pedido, l.status, l.sku, l.titulo, l.anuncio, l.quantidade,
    n(l.bruto), n(l.descontoLoja), n(l.comissao), n(l.tarifa), n(l.frete), n(l.outras), n(l.repasse), l.liquidado ? "sim" : "não", n(l.custo), n(l.imposto), n(l.ads), n(l.margem)]
    .map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";"));
  return new Response("﻿" + [cab.join(";"), ...linhas].join("\r\n"), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="vendas-liquidas-${f.de}-a-${f.ate}.csv"` },
  });
}

function custos(u: any, msg = "") {
  const manuais = db.query("SELECT chave, custo, nome, atualizado FROM custos WHERE origem = 'manual' ORDER BY chave").all() as any[];
  const planilha = db.query("SELECT chave, custo, nome, atualizado FROM custos WHERE origem = 'planilha' ORDER BY chave").all() as any[];
  const hoje = hojeBR(), d60 = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(Date.now() - 60 * 864e5);
  const sem = agrupar(linhasComMargem({ de: d60, ate: hoje }).filter((l) => l.status === "pago" && l.custo === null),
    (l) => converterSku(l.sku).split("-").slice(0, 2).join("-")).sort((a, b) => b.s.bruto - a.s.bruto);
  return pagina("Precificação — Custos", u, "/custos", `
<h1>Custos dos pares</h1>${msg ? `<div class="aviso">${esc(msg)}</div>` : ""}
<p>O custo vem sozinho da planilha de estoque (coluna CUSTO da MASCULINO e VALOR CUSTO da FEMININO). O que não está lá é lançado aqui, pelo começo
do SKU: <code>CH-</code> vale para todo CH; <code>2001-FY-GELO</code> só para essa cor. O lançado aqui vale mais que a planilha.</p>
<form class="filtro" method="post" action="/custos">
  <label>Começo do SKU<input name="prefixo" required placeholder="ex.: 2001-FY-"></label>
  <label>Custo por par (R$)<input name="custo" required inputmode="decimal" placeholder="100,00"></label>
  <label style="flex:1;min-width:220px">De onde veio<input name="nome" required placeholder="ex.: nota do fornecedor de 10/11"></label>
  <button>Gravar</button>
</form>
${sem.length ? `<h2>Vendido nos últimos 60 dias sem custo</h2><div class="tabela"><table><tr><th class="t">Começo do SKU</th><th>Vendas</th><th>Pares</th><th>Vendido</th></tr>
${sem.map((g) => `<tr><td class="t">${esc(g.k)}</td><td>${g.s.semCusto}</td><td>${g.s.unidades}</td><td>${brl(g.s.bruto)}</td></tr>`).join("")}</table></div>` : "<p>Nada vendido sem custo nos últimos 60 dias.</p>"}
<h2>Lançados aqui (${manuais.length})</h2>
<div class="tabela"><table><tr><th class="t">Começo do SKU</th><th>Custo</th><th class="t">De onde veio</th><th class="t">Atualizado</th><th></th></tr>
${manuais.map((m) => `<tr><td class="t">${esc(m.chave.slice(4))}</td><td>${brl(m.custo)}</td><td class="t">${esc(m.nome)}</td><td class="t">${dataBR(m.atualizado.slice(0, 10))}</td>
<td><form method="post" action="/custos/apagar"><input type="hidden" name="prefixo" value="${esc(m.chave.slice(4))}"><button class="leve">Apagar</button></form></td></tr>`).join("")}</table></div>
<h2>Da planilha de estoque (${planilha.length})</h2>
<details><summary>Ver todos</summary><div class="tabela"><table><tr><th class="t">Linha</th><th class="t">Na planilha</th><th>Custo</th></tr>
${planilha.map((p) => `<tr><td class="t">${esc(p.chave)}</td><td class="t">${esc(p.nome)}</td><td>${brl(p.custo)}</td></tr>`).join("")}</table></div></details>`);
}

function parametros(u: any, msg = "") {
  const lancados = db.query("SELECT canal, conta, mes, custo, atualizado FROM ads_gasto WHERE anuncio = '' ORDER BY mes DESC, canal, conta").all() as any[];
  return pagina("Precificação — Parâmetros", u, "/parametros", `
<h1>Parâmetros</h1>${msg ? `<div class="aviso">${esc(msg)}</div>` : ""}
<h2>Imposto</h2>
<form class="filtro" method="post" action="/parametros/imposto"><label>Alíquota sobre o vendido (%)<input name="imposto" required inputmode="decimal" value="${esc(parametro("imposto_pct"))}"></label><button>Gravar</button></form>
<h2>ADS sem API (gasto do mês por conta)</h2>
<p>O ADS do Mercado Livre vem sozinho, por anúncio. O da Dafiti não tem API: lance aqui o gasto do mês de cada conta (painel Dafiti Ads ou aba
GASTOS ADS MKTP). Ele é rateado pelo vendido da conta no mês. Lançar de novo o mesmo mês substitui o valor.</p>
<form class="filtro" method="post" action="/parametros/ads">
  <label>Canal<select name="canal"><option value="DAFITI">Dafiti</option></select></label>
  <label>Conta<select name="conta"><option>A</option><option>C</option></select></label>
  <label>Mês<input type="month" name="mes" required value="${hojeBR().slice(0, 7)}"></label>
  <label>Gasto (R$)<input name="custo" required inputmode="decimal" placeholder="1.234,56"></label><button>Gravar</button>
</form>
${lancados.length ? `<div class="tabela"><table><tr><th class="t">Canal</th><th class="t">Mês</th><th>Gasto</th><th class="t">Atualizado</th></tr>
${lancados.map((a) => `<tr><td class="t">${esc(NOME_CANAL[a.canal] ?? a.canal)} ${esc(a.conta)}</td><td class="t">${esc(a.mes)}</td><td>${brl(a.custo)}</td><td class="t">${dataBR(a.atualizado.slice(0, 10))}</td></tr>`).join("")}</table></div>` : ""}`);
}

const numeroBR = (s: string) => {
  const t = String(s ?? "").trim().replace(/[R$\s]/g, "");
  const v = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  if (!Number.isFinite(v) || v < 0) throw new Error(`valor inválido: ${s}`);
  return v;
};

const tentativas = new Map<string, { n: number; ate: number }>();
function telaLogin(erro = "") {
  return pagina("Precificação — Entrar", null, "", `<div class="login"><h1>Precificação</h1>${erro ? `<div class="aviso">${esc(erro)}</div>` : ""}
<form method="post" action="/login"><label>Usuário<input name="usuario" required autocomplete="username"></label>
<label>Senha<input type="password" name="senha" required autocomplete="current-password"></label><button>Entrar</button></form></div>`);
}

Bun.serve({
  port: PORTA, hostname: HOST,
  async fetch(req) {
    const url = new URL(req.url);
    // formulário só do próprio site (contra envio vindo de outra página)
    if (req.method === "POST") {
      const origem = req.headers.get("origin");
      if (origem && new URL(origem).host !== (req.headers.get("x-forwarded-host") ?? url.host)) return new Response("origem recusada", { status: 403 });
    }
    if (url.pathname === "/login") {
      if (req.method !== "POST") return telaLogin();
      const f = await req.formData(), usuario = String(f.get("usuario") ?? "").toLowerCase();
      const t = tentativas.get(usuario);
      if (t && t.n >= 8 && t.ate > Date.now()) return telaLogin("Muitas tentativas. Espere 15 minutos.");
      const u = await conferirSenha(usuario, String(f.get("senha") ?? ""));
      if (!u) {
        tentativas.set(usuario, { n: (t && t.ate > Date.now() ? t.n : 0) + 1, ate: Date.now() + 15 * 60e3 });
        await Bun.sleep(700);
        return telaLogin("Usuário ou senha errados.");
      }
      tentativas.delete(usuario);
      return redirecionar("/", `sessao=${abrirSessao(u.usuario)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${7 * 86400}${SEGURO ? "; Secure" : ""}`);
    }
    const u = usuarioDaSessao(cookie(req, "sessao"));
    if (!u) return req.method === "GET" ? redirecionar("/login") : new Response("sessão expirada", { status: 401 });
    try {
      if (req.method === "GET" && url.pathname === "/") return painel(url, u);
      if (req.method === "GET" && url.pathname === "/vendas.csv") return csv(url);
      if (req.method === "GET" && url.pathname === "/custos") return custos(u);
      if (req.method === "GET" && url.pathname === "/parametros") return parametros(u);
      if (req.method === "POST") {
        const f = await req.formData(), g = (k: string) => String(f.get(k) ?? "").trim();
        if (url.pathname === "/sair") { fecharSessao(cookie(req, "sessao")!); return redirecionar("/login", "sessao=; Max-Age=0; Path=/"); }
        if (url.pathname === "/custos") {
          const prefixo = g("prefixo").toUpperCase();
          if (prefixo.length < 2) return custos(u, "Começo do SKU curto demais.");
          gravarCustoManual(prefixo, numeroBR(g("custo")), `${g("nome")} (${u.nome})`);
          return custos(u, `Custo de ${prefixo} gravado.`);
        }
        if (url.pathname === "/custos/apagar") { apagarCustoManual(g("prefixo")); return custos(u, `Custo de ${g("prefixo")} apagado.`); }
        if (url.pathname === "/parametros/imposto") {
          const v = numeroBR(g("imposto"));
          if (v > 40) return parametros(u, "Alíquota acima de 40%: confira o valor.");
          gravarParametro("imposto_pct", String(v));
          return parametros(u, `Imposto gravado: ${v}%.`);
        }
        if (url.pathname === "/parametros/ads") {
          if (!/^\d{4}-\d{2}$/.test(g("mes")) || !["A", "C"].includes(g("conta")) || g("canal") !== "DAFITI") return parametros(u, "Dados inválidos.");
          gravarAds([{ canal: "DAFITI", conta: g("conta"), mes: g("mes"), anuncio: "", custo: numeroBR(g("custo")) }]);
          return parametros(u, `ADS Dafiti ${g("conta")} ${g("mes")} gravado.`);
        }
      }
      return new Response("não encontrado", { status: 404 });
    } catch (e: any) {
      console.error(e);
      return pagina("Erro", u, "", `<div class="aviso">Erro: ${esc(e.message ?? e)}</div>`);
    }
  },
});
console.log(`Precificação no ar em http://${HOST}:${PORTA}`);
