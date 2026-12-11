// app.js — tela do painel de conversas. Pergunta ao servidor a cada 8 s se algo mudou; tudo o que vem do cliente
// entra na tela como TEXTO (textContent), nunca como HTML.
"use strict";

const $ = (id) => document.getElementById(id);
const NOME_CANAL = { ML: "Mercado Livre", SP: "Shopee", MG: "Magalu" };
const NOME_TIPO = { pergunta: "Pergunta antes da compra", posvenda: "Pós-venda", chat: "Chat", sac: "SAC" };
const FUSO = "America/Sao_Paulo";
const fmtHora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" });
const fmtDia = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit", year: "numeric" });
const fmtDiaCurto = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit" });
const diaDe = (t) => new Date(t).toLocaleDateString("sv-SE", { timeZone: FUSO });

let versao = -1;
let dados = { conversas: [], contas: [], agora: Date.now() };
let filtro = "todas";
let aberta = null; // id da conversa aberta
let detalhe = null; // { conversa, mensagens } da aberta
let enviando = false;
let chaveEnvio = novaChave();

function novaChave() { return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join(""); }

/** Cria elemento: el("div", { class: "x", onclick }, "texto", outroEl) */
function el(tag, attrs = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const f of filhos.flat()) if (f !== undefined && f !== null && f !== false) e.append(f instanceof Node ? f : String(f));
  return e;
}

function duracao(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  if (min < 1440) return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
  return `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`;
}
function quando(t) {
  const hoje = diaDe(Date.now());
  if (diaDe(t) === hoje) return fmtHora.format(t);
  if (diaDe(t) === diaDe(Date.now() - 864e5)) return "ontem";
  return fmtDiaCurto.format(t);
}
function nomeDia(t) {
  if (diaDe(t) === diaDe(Date.now())) return "Hoje";
  if (diaDe(t) === diaDe(Date.now() - 864e5)) return "Ontem";
  return fmtDia.format(t);
}
function iniciais(nome) {
  const p = String(nome || "?").replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] ?? "?") + (p.length > 1 ? p[p.length - 1][0] : p[0]?.[1] ?? "")).toUpperCase();
}
function avatar(c) { return el("div", { class: `avatar ${c.canal}`, "aria-hidden": "true" }, iniciais(c.cliente), el("span", { class: "sigla" }, c.conta)); }
function pilulaEspera(desde) {
  const ms = Date.now() - desde;
  return el("span", { class: `espera${ms < 15 * 60000 ? " morna" : ""}`, title: "Cliente esperando resposta" }, `⏱ ${duracao(ms)}`);
}

// ───────── lista ─────────
function visiveis() {
  const busca = $("busca").value.trim().toLowerCase();
  return dados.conversas
    .filter((c) => filtro === "todas" || (filtro === "esperando" ? !!c.esperandoDesde : c.canal === filtro))
    .filter((c) => !busca || [c.cliente, c.pedido, c.anuncio, c.ultima?.texto, `${NOME_CANAL[c.canal]} ${c.conta}`].some((x) => String(x ?? "").toLowerCase().includes(busca)))
    .sort((a, b) => (!!b.esperandoDesde - !!a.esperandoDesde) || (a.esperandoDesde && b.esperandoDesde ? a.esperandoDesde - b.esperandoDesde : b.ultimaEm - a.ultimaEm));
}

function desenharLista() {
  const lista = $("conversas");
  const itens = visiveis();
  const nEsperando = dados.conversas.filter((c) => c.esperandoDesde).length;
  $("n-esperando").textContent = nEsperando || "";
  $("n-esperando").className = nEsperando ? "" : "zero";
  document.title = nEsperando ? `(${nEsperando}) Conversas` : "Conversas";
  lista.replaceChildren(...(itens.length ? itens.map((c) => {
    const previa = c.ultima ? `${c.ultima.de === "loja" ? "Você: " : c.ultima.de === "robo" ? "Automática: " : ""}${c.ultima.texto}` : "";
    return el("li", { class: `conversa${c.esperandoDesde ? " esperando" : ""}${c.id === aberta ? " aberta" : ""}`, onclick: () => abrir(c.id), "data-id": c.id },
      avatar(c),
      el("div", { class: "corpo" },
        el("div", { class: "l1" }, el("span", { class: "nome" }, c.cliente), el("span", { class: "hora" }, quando(c.ultimaEm))),
        el("div", { class: "l2" }, el("span", { class: "previa" }, previa), c.esperandoDesde ? pilulaEspera(c.esperandoDesde) : null),
        el("div", { class: "onde" }, `${NOME_CANAL[c.canal]} ${c.conta} · ${NOME_TIPO[c.tipo]}${c.pedido ? ` · venda ${c.pedido}` : ""}`)));
  }) : [el("li", { class: "lista-vazia" }, filtro === "esperando" ? "Ninguém esperando resposta. 🎉" : dados.conversas.length ? "Nada encontrado." : "Carregando as conversas…")]));

  const ruins = (dados.contas || []).filter((s) => !s.ok && Date.now() - (s.desde ?? s.em) > 3 * 60000);
  $("avisos").replaceChildren(...ruins.map((s) => el("div", { class: "aviso-conta", title: s.erro || "" },
    `⚠️ ${s.rotulo}: não consigo ler há ${duracao(Date.now() - (s.desde ?? s.em))}. Confira esse canal direto no marketplace.`)));
}

// ───────── conversa ─────────
async function abrir(id, { empurrar = true } = {}) {
  if (aberta !== id) { $("texto").value = ""; chaveEnvio = novaChave(); $("erro-envio").textContent = ""; }
  aberta = id;
  if (empurrar && location.hash !== `#c=${encodeURIComponent(id)}`) history.pushState(null, "", `#c=${encodeURIComponent(id)}`);
  $("app").classList.add("com-conversa");
  desenharLista();
  await carregarDetalhe();
}

function fechar() {
  aberta = null; detalhe = null;
  $("app").classList.remove("com-conversa");
  for (const id of ["chat-topo", "contexto", "mensagens", "responder"]) $(id).hidden = true;
  $("vazio").hidden = false;
  desenharLista();
}

async function carregarDetalhe() {
  if (!aberta) return;
  const id = aberta;
  const r = await fetch(`/api/conversa?id=${encodeURIComponent(id)}`, { cache: "no-store" });
  if (r.status === 401) return location.assign("/login");
  if (!r.ok || id !== aberta) return;
  detalhe = await r.json();
  desenharConversa();
}

function linkAnuncio(c) {
  if (c.canal === "ML" && /^MLB\d+$/.test(c.anuncioId || "")) return `https://produto.mercadolivre.com.br/MLB-${c.anuncioId.slice(3)}`;
  if (c.canal === "MG" && /^https:\/\/www\.magazineluiza\.com\.br\//.test(c.anuncioId || "")) return c.anuncioId;
  if (c.canal === "SP" && /^https:\/\/shopee\.com\.br\/product\/\d+\/\d+$/.test(c.anuncioId || "")) return c.anuncioId;
  return null;
}

function linkVenda(c) {
  if (c.canal === "ML") return `https://www.mercadolivre.com.br/vendas/${c.pedido}/detalhe`;
  return null;
}

function desenharConversa() {
  const { conversa: c, mensagens } = detalhe;
  $("vazio").hidden = true;
  for (const id of ["chat-topo", "contexto", "mensagens", "responder"]) $(id).hidden = false;
  $("chat-avatar").replaceWith(Object.assign(avatar(c), { id: "chat-avatar" }));
  $("chat-nome").textContent = c.cliente;
  $("chat-sub").textContent = `${c.nomeCanal} ${c.conta} · ${c.empresa} · ${NOME_TIPO[c.tipo]}`;

  const ctx = [];
  if (c.pedido) {
    const lv = linkVenda(c);
    const venda = lv ? el("a", { href: lv, target: "_blank", rel: "noopener" }, c.pedido) : c.pedido;
    ctx.push(el("span", {}, "🧾 Venda ", venda, c.outrosPedidos ? ` (+${c.outrosPedidos} pedido(s) do mesmo cliente em 30 dias)` : ""));
  } else if (c.canal === "SP") ctx.push(el("span", {}, "🛒 Sem pedido do cliente nesta loja nos últimos 30 dias"));
  if (c.anuncio) {
    const link = linkAnuncio(c);
    ctx.push(el("span", {}, "📦 ", link ? el("a", { href: link, target: "_blank", rel: "noopener" }, c.anuncio) : c.anuncio));
  }
  if (c.assunto) ctx.push(el("span", {}, "📌 ", c.assunto));
  if (c.esperandoDesde) ctx.push(pilulaEspera(c.esperandoDesde));
  $("contexto").replaceChildren(...ctx);
  $("contexto").hidden = !ctx.length;

  // balões, com o dia entre eles
  const caixa = $("mensagens");
  const noFim = caixa.scrollHeight - caixa.scrollTop - caixa.clientHeight < 80;
  const nos = [];
  let dia = "", anterior = null;
  for (const m of mensagens) {
    if (diaDe(m.em) !== dia) { dia = diaDe(m.em); nos.push(el("div", { class: "dia" }, nomeDia(m.em))); anterior = null; }
    if (m.de === "sistema") { nos.push(el("div", { class: "sistema-msg" }, m.texto)); anterior = null; continue; }
    nos.push(balao(m, anterior?.de !== m.de, c));
    anterior = m;
  }
  if (detalhe.pendente) nos.push(detalhe.pendente);
  caixa.replaceChildren(...nos);
  desenharCaixa(); // antes de rolar: a caixa de resposta muda a altura da área das mensagens
  if (noFim || caixa.dataset.conversa !== c.id) { grudado = true; rolarProFim(); }
  caixa.dataset.conversa = c.id;
}

// fica no fim da conversa enquanto a pessoa não rolar para cima (foto que termina de carregar empurra o fim)
let grudado = true;
function rolarProFim() { const cx = $("mensagens"); cx.scrollTop = cx.scrollHeight; requestAnimationFrame(() => { cx.scrollTop = cx.scrollHeight; }); }
$("mensagens").addEventListener("scroll", () => { const cx = $("mensagens"); grudado = cx.scrollHeight - cx.scrollTop - cx.clientHeight < 80; });

function balao(m, primeiro, c) {
  const conteudo = [];
  // assistente: conversa do cliente com o robô da Shopee antes de pedir atendente (não conta na espera)
  if (m.de === "robo") conteudo.push(el("div", { class: "rotulo" }, m.assistente ? "Assistente automático da Shopee" : "Resposta automática"));
  if (m.de === "cliente" && m.assistente) conteudo.push(el("div", { class: "rotulo" }, "Para o assistente da Shopee"));
  if (m.de === "marketplace") conteudo.push(el("div", { class: "rotulo" }, `${NOME_CANAL[c.canal] ?? "Marketplace"} (não é o cliente)`));
  if (m.tipo === "foto" && m.url) {
    conteudo.push(el("a", { href: m.url, target: "_blank", rel: "noopener" }, el("img", { src: m.url, alt: "Foto enviada na conversa", onload: () => { if (grudado) rolarProFim(); } })));
    if (m.texto) conteudo.push(el("span", { class: "txt" }, m.texto)); // foto com legenda (Shopee image_with_text)
  } else if (m.tipo === "anexo" && m.url) conteudo.push(el("a", { class: "cartao", href: m.url, target: "_blank", rel: "noopener" }, `📎 ${m.texto || "Anexo"}`));
  else if (m.tipo === "produto") conteudo.push(m.url ? el("a", { class: "cartao", href: m.url, target: "_blank", rel: "noopener" }, `📦 ${m.texto}`) : el("span", { class: "cartao" }, `📦 ${m.texto}`));
  else if (m.tipo === "pedido") conteudo.push(el("span", { class: "cartao" }, `🧾 ${m.texto}`));
  else if (m.texto) conteudo.push(el("span", { class: "txt" }, m.texto));
  const ehPergunta = c.tipo === "pergunta" && m.pergunta && m.pergunta === c.respondendo;
  return el("div", { class: `balao ${m.de}${primeiro ? " primeiro" : ""}${m.enviando ? " enviando" : ""}`, title: ehPergunta ? "Esta é a pergunta que a resposta vai responder" : undefined },
    ...conteudo, el("span", { class: "hora" }, fmtHora.format(m.em)));
}

function desenharCaixa() {
  const c = detalhe.conversa;
  const texto = $("texto");
  let motivo = "";
  if (c.bloqueio) motivo = c.bloqueio;
  else if (!c.envioLigado) motivo = `O envio pelo painel ainda vai ser ligado (depois do teste). Por enquanto, responda ${c.canal === "ML" ? "pelo" : "pela"} ${c.nomeCanal}.`;
  $("bloqueio").hidden = !motivo;
  $("bloqueio").textContent = motivo;
  $("caixa").hidden = !!motivo;
  const pergunta = c.tipo === "pergunta" && c.respondendo ? detalhe.mensagens.find((m) => m.pergunta === c.respondendo) : null;
  const sac = c.tipo === "sac" && c.destino;
  $("respondendo").hidden = !(pergunta || sac) || !!motivo;
  if (pergunta) $("respondendo").textContent = `Respondendo: “${pergunta.texto}”${c.maisPerguntas ? ` (e depois mais ${c.maisPerguntas} pergunta(s))` : ""}`;
  else if (sac) $("respondendo").textContent = c.destino === "channel" ? "A resposta vai para a Magalu (foi ela quem escreveu por último)." : "A resposta vai para o cliente.";
  texto.maxLength = c.limite + 200; // deixa passar um pouco para o contador mostrar o excesso
  texto.placeholder = c.tipo === "posvenda" ? `Escreva a resposta (até ${c.limite} caracteres, limite do Mercado Livre)` : "Escreva a resposta";
  contar();
}

function contar() {
  if (!detalhe) return;
  const c = detalhe.conversa;
  const n = $("texto").value.trim().length;
  const perto = n > c.limite * 0.8;
  $("contador").textContent = perto || c.tipo === "posvenda" ? `${n}/${c.limite}` : "";
  $("contador").className = `contador${n > c.limite ? " passou" : ""}`;
  $("enviar").disabled = enviando || !n || n > c.limite;
  const t = $("texto");
  t.style.height = "auto";
  t.style.height = `${Math.min(t.scrollHeight, 160)}px`;
}

async function enviar() {
  if (!detalhe || enviando) return;
  const c = detalhe.conversa;
  const texto = $("texto").value.trim();
  if (!texto || texto.length > c.limite) return;
  enviando = true;
  $("erro-envio").textContent = "";
  detalhe.pendente = balao({ de: "loja", tipo: "texto", texto, em: Date.now(), enviando: true }, true, c);
  desenharConversa();
  try {
    const r = await fetch("/api/enviar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: c.id, texto, chave: chaveEnvio }) });
    if (r.status === 401) return location.assign("/login");
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.erro || "Não foi possível enviar.");
    $("texto").value = "";
    chaveEnvio = novaChave();
  } catch (e) {
    $("erro-envio").textContent = `Não foi enviada: ${e.message}`;
  } finally {
    enviando = false;
    if (detalhe) detalhe.pendente = null;
    await atualizar(true);
    await carregarDetalhe();
  }
}

// ───────── atualização ─────────
let telaVersao = null;
async function atualizar(forcar = false) {
  try {
    const r = await fetch(`/api/estado?v=${forcar ? -1 : versao}`, { cache: "no-store" });
    if (r.status === 401) return location.assign("/login");
    const j = await r.json();
    // saiu versão nova da tela: recarrega sozinha (sem perder texto que alguém esteja escrevendo)
    if (j.tela) { telaVersao ??= j.tela; if (j.tela !== telaVersao && !enviando && !$("texto").value.trim()) return location.reload(); }
    if (j.igual) { desenharLista(); return; } // só o relógio das esperas anda
    dados = j;
    versao = j.versao;
    desenharLista();
    const c = aberta && j.conversas.find((x) => x.id === aberta);
    if (c && detalhe && c.versao !== detalhe.conversa.versao && !enviando) await carregarDetalhe();
  } catch { /* sem rede: tenta de novo na próxima */ }
}

function pelaUrl() {
  const id = decodeURIComponent((location.hash.match(/^#c=(.+)$/) || [])[1] || "");
  if (id) abrir(id, { empurrar: false }); else fechar();
}

$("filtros").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-filtro]");
  if (!b) return;
  filtro = b.dataset.filtro;
  for (const x of $("filtros").querySelectorAll("button")) x.classList.toggle("ativo", x === b);
  desenharLista();
});
$("busca").addEventListener("input", desenharLista);
$("voltar").addEventListener("click", () => { history.pushState(null, "", location.pathname); fechar(); });
$("texto").addEventListener("input", contar);
$("texto").addEventListener("keydown", (e) => {
  // no computador, Enter envia e Shift+Enter pula linha (como no WhatsApp Web); no celular, Enter pula linha
  if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) { e.preventDefault(); enviar(); }
});
$("enviar").addEventListener("click", enviar);
window.addEventListener("popstate", pelaUrl);
document.addEventListener("visibilitychange", () => { if (!document.hidden) atualizar(); });

atualizar().then(pelaUrl);
setInterval(atualizar, 8000);
