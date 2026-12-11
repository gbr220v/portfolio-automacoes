// Gera o site estático em dist/ a partir de dados/site.json + dados/imagens.json
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";

const RAIZ = join(import.meta.dir, "..");
const DIST = join(RAIZ, "dist");
const MODELO = join(RAIZ, "modelo");
const site = JSON.parse(readFileSync(join(RAIZ, "dados", "site.json"), "utf8"));
const mapa: Record<string, any> = JSON.parse(readFileSync(join(RAIZ, "dados", "imagens.json"), "utf8"));
const NOME_SITE = "Loja A Atacado";
const DESCRICAO = "Catálogo atacado Loja A: calçados, coleção 2026. Pedido mínimo e condições de compra no catálogo.";

// ---------- utilidades ----------
const esc = (s: string) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const chave = (f: string) => (f && f.startsWith("foto:") ? f.slice(5) : "");
const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const rota = (slug: string) => (slug === "início" || slug === "" ? "/" : `/${semAcento(slug)}/`);

function link(href: string | null): { url: string; externo: boolean } | null {
  if (!href) return null;
  const m = href.match(/sites\.google\.com\/view\/catalogo-exemplo\/?([^?#]*)/) || href.match(/^\/view\/catalogo-exemplo\/?([^?#]*)/);
  if (m) return { url: rota(decodeURIComponent(m[1] || "")), externo: false };
  return { url: href, externo: true };
}
const abrirLink = (l: { url: string; externo: boolean }) => `href="${esc(l.url)}"${l.externo ? ' target="_blank" rel="noopener"' : ""}`;

// <img> responsivo; "tamanho" é o atributo sizes
function imagem(u: string, tamanho: string, o: { alt?: string; cedo?: boolean; cls?: string; preguica?: boolean } = {}) {
  const k = chave(u), m = mapa[k];
  if (!m) throw new Error("foto sem versão gerada: " + u.slice(0, 80));
  const srcset = m.larguras.map((w: number) => `/img/${k}-${w}.webp ${w}w`).join(", ");
  const src = `/img/${k}-${m.larguras[Math.min(1, m.larguras.length - 1)]}.webp`;
  const attrs = o.preguica
    ? `data-src="${src}" data-srcset="${srcset}"` // fotos 2, 3, 4 do carrossel: só carregam quando o carrossel chega perto da tela
    : `src="${src}" srcset="${srcset}"`;
  return `<img ${attrs} sizes="${tamanho}" width="${m.w}" height="${m.h}" alt="${esc(o.alt || "")}"${o.cls ? ` class="${o.cls}"` : ""}${o.cedo ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async">`;
}

// largura que a coluna ocupa em cada faixa de tela (para o navegador escolher o tamanho certo da foto)
function sizesColuna(span: number, fracao = 1) {
  const pc = Math.round((1020 * span) / 12 * fracao);
  const tablet = Math.round(((92 * span) / 12) * fracao);
  return `(min-width: 1280px) ${pc}px, (min-width: 768px) ${tablet}vw, ${Math.round(fracao * 100)}vw`;
}

// ---------- componentes ----------
const BASE_TEXTO = { size: "16px", weight: "400", color: "rgb(33, 33, 33)" };
function texto(k: any) {
  let j = -1; // índice só dos blocos de texto (sem as linhas vazias), para casar com a medida do celular
  return k.blocos
    .map((b: any) => {
      if (b.tag === "br") return `<div class="linha-vazia" style="height:${b.h}px"></div>`;
      j++;
      const st: string[] = [];
      // no celular o tema do Google muda o tamanho dos títulos (ex.: h1 com linha de 40px em vez de 52px)
      const cel = k.tbCel?.[j];
      const mudaNoCel = !!cel && (cel.fs !== b.fs || cel.lh !== b.lh);
      if (cel && cel.fs !== b.fs) st.push(`--fsm:${cel.fs}`);
      if (cel && cel.lh !== b.lh && cel.lh !== "normal") st.push(`--lhm:${cel.lh}`);
      if (b.align && !["start", "left"].includes(b.align)) st.push(`text-align:${b.align === "end" ? "right" : b.align}`);
      if (b.lh && b.lh !== "normal") st.push(`line-height:${b.lh}`);
      for (const [p, v] of [["margin-top", b.mt], ["margin-bottom", b.mb], ["padding-top", b.pt], ["padding-bottom", b.pb]]) if (v && v !== "0px") st.push(`${p}:${v}`);
      // o tamanho do bloco define a altura mínima de cada linha (o título do Google tem base 34,7px mesmo com letras menores)
      const blocoFs = b.fs || BASE_TEXTO.size, blocoFw = b.fw || BASE_TEXTO.weight, blocoCor = b.cor || BASE_TEXTO.color, blocoFf = b.ff || '"Open Sans", sans-serif';
      if (blocoFs !== BASE_TEXTO.size) st.push(`font-size:${blocoFs}`);
      if (blocoFw !== BASE_TEXTO.weight) st.push(`font-weight:${blocoFw}`);
      if (blocoCor !== BASE_TEXTO.color) st.push(`color:${blocoCor}`);
      if (!blocoFf.includes("Open Sans")) st.push(`font-family:${blocoFf.replace(/"/g, "'")}`);
      const runs = b.runs
        .map((r: any) => {
          if (r.br) return "<br>";
          const s: string[] = [];
          // se o bloco muda de tamanho no celular, o trecho fixa o seu (no Google o trecho tem tamanho próprio)
          if (r.size !== blocoFs || mudaNoCel) s.push(`font-size:${r.size}`);
          // letra menor que a do bloco: altura de linha "normal" para não esticar a linha (como no Google)
          if (parseFloat(r.size) < parseFloat(blocoFs)) s.push("line-height:normal");
          if (r.weight !== blocoFw) s.push(`font-weight:${r.weight}`);
          if (r.color !== blocoCor) s.push(`color:${r.color}`);
          if (r.family && r.family !== blocoFf) s.push(`font-family:${r.family.replace(/"/g, "'")}`);
          if (r.italic) s.push("font-style:italic");
          if (r.underline) s.push("text-decoration:underline");
          if (r.ls && r.ls !== "normal") s.push(`letter-spacing:${r.ls}`);
          const conteudo = esc(r.t).replace(/ {2,}/g, (m: string) => " " + "&nbsp;".repeat(m.length - 1));
          const l = link(r.href);
          const span = s.length ? `<span style="${s.join(";")}">${conteudo}</span>` : conteudo;
          return l ? `<a ${abrirLink(l)}>${span}</a>` : span;
        })
        .join("");
      const tag = b.tag === "li" ? "p" : b.tag;
      return `<${tag}${st.length ? ` style="${st.join(";")}"` : ""}>${runs || "<br>"}</${tag}>`;
    })
    .join("");
}

function carrossel(k: any, span: number, idx: number, cedo: boolean) {
  const sizes = sizesColuna(span);
  const slides = k.slides
    .map((u: string, i: number) => `<div class="slide">${imagem(u, sizes, { cedo: cedo && i === 0, preguica: i > 0 })}</div>`)
    .join("");
  const pontos = k.pontos && k.slides.length > 1 ? `<div class="pontos">${k.slides.map((_: any, i: number) => `<button type="button" aria-label="Foto ${i + 1}"${i === 0 ? ' class="on"' : ""}></button>`).join("")}</div>` : `<div class="pontos"></div>`;
  const setas = k.slides.length > 1 ? `<button type="button" class="seta ant" aria-label="Anterior"><svg viewBox="0 0 24 24"><path d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg></button><button type="button" class="seta prox" aria-label="Avançar"><svg viewBox="0 0 24 24"><path d="M10 6 8.6 7.4 13.2 12l-4.6 4.6L10 18l6-6z"/></svg></button>` : "";
  return `<div class="car" style="--ar:${k.proporcao.toFixed(4)}"${k.autostart ? ` data-auto="${k.velocidade || 4000}"` : ""}><div class="janela"><div class="trilho">${slides}</div>${setas}</div>${pontos}</div>`;
}

function componente(k: any, ctx: { span: number; colW: number; colWm: number | null; cedo: boolean; idx: number }) {
  // largura própria do componente quando ele não ocupa a coluna toda (ex.: cartões quadrados da home)
  const interna = ctx.colW - 25;
  const larguraPc = k.tipo === "imagem" ? k.caixa[0] : k.tipo === "botao" ? k.bw : null;
  const vars: string[] = [];
  let fracao = 1;
  if (larguraPc && larguraPc < interna * 0.97) { fracao = larguraPc / interna; vars.push(`--w:${(fracao * 100).toFixed(2)}%`); }
  if (k.mm && ctx.colWm && ["imagem", "carrossel", "botao"].includes(k.tipo)) {
    const fm = k.mm.w / (ctx.colWm - 30);
    if (fm < 0.97) vars.push(`--wm:${(fm * 100).toFixed(2)}%`);
  }
  let html = "";
  switch (k.tipo) {
    case "imagem": {
      const corpo = imagem(k.src, sizesColuna(ctx.span, fracao), { alt: k.alt, cedo: ctx.cedo });
      const l = link(k.href);
      html = l ? `<a class="img" ${abrirLink(l)}>${corpo}</a>` : `<div class="img">${corpo}</div>`;
      break;
    }
    case "carrossel": html = carrossel(k, ctx.span, ctx.idx, ctx.cedo); break;
    case "botao": {
      const l = link(k.href);
      html = `<a class="btn" ${l ? abrirLink(l) : ""} style="background:${k.bg};color:${k.color}" title="${esc(k.texto)}"><span>${esc(k.texto) || "&nbsp;"}</span></a>`;
      break;
    }
    case "divisor": html = `<hr>`; break;
    case "embed": {
      const h = k.r.h, hm = k.rm?.h || h;
      html = `<iframe class="embed" loading="lazy" src="${esc(k.src)}" title="${esc(k.titulo || "Mapa")}" style="--h:${h}px;--hm:${hm}px" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>`;
      break;
    }
    case "texto": {
      // margem interna da caixa de texto do Google (14px em cima/embaixo, 8px nas laterais)
      if (k.pad) vars.push(`--tpad:${k.pad}`);
      html = `<div class="txt">${texto(k)}</div>`;
      break;
    }
    case "vazio": html = `<div class="esp" style="--h:${k.r.h}px;--hm:${k.rm?.h ?? k.r.h}px"></div>`; break;
  }
  return { html, vars };
}

// ---------- página ----------
function pagina(slug: string, p: any, busca: any[]) {
  const nomeMenu = site.nav.find((n: any) => decodeURIComponent(n.href.split("/").pop()) === slug)?.texto || slug;
  const ehHome = slug === "início";
  let temCapa = false;
  let primeiraFoto = true;
  const secoes = p.secoes.map((s: any, si: number) => {
    const capa = !!s.fundo && s.r.h >= 860;
    if (capa) temCapa = si === 0 || temCapa;
    // componente com tamanho zero o Google não mostra: some de vez se for zero nas duas telas
    const zero = (r: any) => !r || (!r.w && !r.h);
    for (const c of s.colunas) c.comps = c.comps.filter((k: any) => !(zero(k.r) && zero(k.rm)));
    // no PC só a coluna mais alta define o fim da seção; as outras ficam com o respiro padrão
    const fimConteudo = (c: any) => Math.max(0, ...c.comps.filter((k: any) => !zero(k.r)).map((k: any) => k.r.y + k.r.h));
    const maisAlta = Math.max(...s.colunas.map(fimConteudo));
    const cols = s.colunas.map((c: any) => {
      const span = Math.max(1, Math.round((c.r.w / 1020) * 12));
      if (!c.comps.length) return `<div class="col vazia" style="--s:${span}"></div>`;
      // espaçamento vertical medido no Google Sites:
      // no PC o respiro fica na seção (mede do topo da seção); no celular as colunas empilham e cada uma tem o seu (mede do topo da coluna)
      const geo = (chaveR: "r" | "rm", caixa: any) => {
        if (!caixa || !caixa.h) return null;
        const mts: number[] = [];
        let fim = caixa.y;
        for (const k of c.comps) {
          const r = k[chaveR];
          if (!r) return null;
          if (zero(r)) { mts.push(0); continue; } // escondido nesta tela: não conta no espaçamento
          mts.push(Math.max(0, r.y - fim));
          fim = r.y + r.h;
        }
        return { mts, pb: Math.max(0, caixa.y + caixa.h - fim) };
      };
      const gPc = geo("r", s.r)!;
      const gCel = geo("rm", c.rm);
      const comps = c.comps.map((k: any, i: number) => {
        const cedo = primeiraFoto && (k.tipo === "imagem" || k.tipo === "carrossel") && si < 3;
        if (cedo) primeiraFoto = false;
        const { html, vars } = componente(k, { span, colW: c.r.w, colWm: c.rm?.w ?? null, cedo, idx: si });
        vars.push(`--mt:${gPc.mts[i]}px`, `--mtm:${gCel ? gCel.mts[i] : gPc.mts[i]}px`);
        const oculto = zero(k.r) ? " so-cel" : k.rm && zero(k.rm) ? " so-pc" : "";
        return `<div class="comp c-${k.tipo}${oculto}" style="${vars.join(";")}">${html}</div>`;
      });
      const pbPc = fimConteudo(c) >= maisAlta - 1 ? gPc.pb : 0;
      // no celular o Google deixa colunas estreitas (ex.: 3 de 12) com largura menor e centralizadas
      const larguraCel = c.rm?.w && p.celular?.vw ? c.rm.w / (p.celular.vw - 10) : 1;
      const cwm = larguraCel < 0.98 ? `;--cwm:${(larguraCel * 100).toFixed(2)}%` : "";
      return `<div class="col" style="--s:${span};--pb:${pbPc}px;--pbm:${gCel ? gCel.pb : pbPc}px${cwm}">${comps.join("")}</div>`;
    });
    // índice de busca: produtos pelos textos dos botões e das caixas de texto
    for (const c of s.colunas) for (const k of c.comps) {
      const t = k.tipo === "botao" ? k.texto : k.tipo === "texto" ? k.blocos.map((b: any) => b.runs.map((r: any) => (r.br ? " " : r.t || "")).join("")).join(" ") : "";
      const limpo = (t || "").replace(/\s+/g, " ").trim().replace(/^(BAIXAR IMAGE[MN]S?|DOWNLOAD( MODELO)?)\s+/i, "");
      if (limpo && !/ATENDENTE|CLIQUE AQUI/i.test(limpo)) busca.push({ t: limpo.slice(0, 160), p: nomeMenu, u: `${rota(slug)}#s${si}` });
    }
    if (capa) {
      return `<section id="s${si}" class="sec capa">${imagem(s.fundo, "100vw", { cls: "capa-img", cedo: true, alt: "" })}<button type="button" class="desce" aria-label="Rolar para baixo"><svg viewBox="0 0 24 24"><path d="M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z"/></svg></button></section>`;
    }
    const cls = s.enfase?.includes("WxWicb") ? "sec fina" : "sec";
    return `<section id="s${si}" class="${cls}"><div class="linha">${cols.join("")}</div></section>`;
  });

  const nav = site.nav
    .map((n: any) => {
      const s = decodeURIComponent(n.href.split("/").pop());
      return `<li><a href="${rota(s)}"${s === slug ? ' aria-current="page"' : ""}>${esc(n.texto)}</a></li>`;
    })
    .join("");
  const capaPagina = p.secoes.find((s: any) => s.fundo)?.fundo;
  const ogImg = capaPagina && mapa[chave(capaPagina)] ? `/img/${chave(capaPagina)}-${mapa[chave(capaPagina)].larguras.find((w: number) => w >= 1200) ?? mapa[chave(capaPagina)].larguras.at(-1)}.webp` : "";
  const titulo = ehHome ? `${NOME_SITE} | Catálogo 2026` : `${nomeMenu} | ${NOME_SITE}`;
  const logo = site.logo && mapa[chave(site.logo)] ? `<a class="logo" href="/" aria-label="Início">${imagem(site.logo, "88px", { alt: "Loja A", cedo: true })}</a>` : "";

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(DESCRICAO)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${NOME_SITE}">
<meta property="og:title" content="${esc(titulo)}">
<meta property="og:description" content="${esc(DESCRICAO)}">
${ogImg ? `<meta property="og:image" content="${ogImg}">` : ""}
<meta name="theme-color" content="#ffffff">
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTES_URL}">
<link rel="stylesheet" href="/estilo.css?v=${VERSAO}">
<script src="/app.js?v=${VERSAO}" defer></script>
</head>
<body class="${temCapa ? "com-capa" : "sem-capa"}">
<header class="topo">
<button type="button" class="ico abre-menu" aria-label="Abrir menu"><svg viewBox="0 0 24 24"><path d="M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z"/></svg></button>
${logo}
<button type="button" class="ico abre-busca" aria-label="Pesquisar"><svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg></button>
</header>
<nav class="menu" aria-label="Páginas">
<button type="button" class="fecha-menu" aria-label="Fechar menu"><svg viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>
<div class="menu-titulo">${esc(site.tituloSite || "INICIO")}</div>
<ul>${nav}</ul>
</nav>
<div class="veu"></div>
<div class="busca" hidden>
<div class="busca-barra"><svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg><input type="search" placeholder="Pesquisar neste site" aria-label="Pesquisar neste site" autocomplete="off"><button type="button" class="fecha-busca" aria-label="Fechar pesquisa"><svg viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button></div>
<ul class="busca-res"></ul>
</div>
<main>
${secoes.join("\n")}
</main>
</body>
</html>
`;
}

// ---------- montagem ----------
const VERSAO = Date.now().toString(36);
// fontes do Google usadas nos textos (se mudarem a fonte no Google Sites, o site novo carrega a nova sozinho)
const FONTES_SISTEMA = ["arial", "helvetica", "times new roman", "georgia", "verdana", "courier new", "sans-serif", "serif", "monospace"];
const fontes = new Map<string, Set<number>>([["Open Sans", new Set([400, 600, 700])], ["Roboto", new Set([500])]]);
for (const p of Object.values<any>(site.paginas)) for (const s of p.secoes) for (const c of s.colunas) for (const k of c.comps) if (k.tipo === "texto")
  for (const b of k.blocos) for (const r of [b, ...(b.runs || [])]) {
    const fam = String(r.family || r.ff || "").split(",")[0].replace(/["']/g, "").trim();
    if (!fam || FONTES_SISTEMA.includes(fam.toLowerCase())) continue;
    const peso = Math.round(Number(r.weight || r.fw || 400) / 100) * 100;
    if (!fontes.has(fam)) fontes.set(fam, new Set());
    fontes.get(fam)!.add(peso);
  }
const FONTES_URL = "https://fonts.googleapis.com/css2?" + [...fontes].map(([f, pesos]) => `family=${f.replace(/ /g, "+")}:wght@${[...pesos].sort((a, b) => a - b).join(";")}`).join("&") + "&display=swap";
for (const pasta of Object.keys(site.paginas).map((s) => rota(s)).filter((r) => r !== "/")) rmSync(join(DIST, pasta), { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
const busca: any[] = [];
let total = 0;
for (const [slug, p] of Object.entries<any>(site.paginas)) {
  const html = pagina(slug, p, busca);
  const destino = join(DIST, rota(slug), "index.html");
  mkdirSync(join(destino, ".."), { recursive: true });
  writeFileSync(destino, html);
  total += html.length;
  console.log(`${rota(slug).padEnd(26)} ${(html.length / 1024).toFixed(0).padStart(4)} KB`);
}
writeFileSync(join(DIST, "busca.json"), JSON.stringify(busca));
for (const arq of ["estilo.css", "app.js", "_headers", "404.html"]) if (existsSync(join(MODELO, arq))) copyFileSync(join(MODELO, arq), join(DIST, arq));
// ícone da aba: o mesmo que está configurado no Google Sites; sem ele, o logo sobre a cor da marca
const faviconGoogle = site.favicon && join(RAIZ, "cache-imagens", `${chave(site.favicon)}.img`);
if (faviconGoogle && existsSync(faviconGoogle)) {
  const sharp = (await import("sharp")).default;
  for (const [arq, lado] of [["favicon.png", 64], ["apple-touch-icon.png", 180]] as const) await sharp(faviconGoogle).resize(lado, lado, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toFile(join(DIST, arq));
} else if (site.logo) {
  const sharp = (await import("sharp")).default;
  const logo = await sharp(join(RAIZ, "cache-imagens", `${chave(site.logo)}.img`)).trim().toBuffer();
  for (const [arq, lado] of [["favicon.png", 64], ["apple-touch-icon.png", 180]] as const) {
    const miolo = await sharp(logo).resize({ width: Math.round(lado * 0.8), height: Math.round(lado * 0.8), fit: "inside" }).toBuffer();
    await sharp({ create: { width: lado, height: lado, channels: 4, background: "#5f6b7a" } }).composite([{ input: miolo, gravity: "center" }]).png().toFile(join(DIST, arq));
  }
}
console.log(`ok: ${Object.keys(site.paginas).length} páginas, ${(total / 1024).toFixed(0)} KB de HTML, ${busca.length} itens na busca`);
