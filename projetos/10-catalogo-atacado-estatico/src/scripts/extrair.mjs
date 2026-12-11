// Lê o Google Sites do atacado já renderizado (como o cliente vê) e grava a estrutura em dados/site.json
// Uso: node extrair.mjs [slug ...]   (sem slug = site inteiro)
import { chromium, devices } from "playwright";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "fs";
import { createHash } from "crypto";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://sites.google.com/view/catalogo-exemplo/";
const SAIDA = join(RAIZ, "dados", "site.json");
const CACHE = join(RAIZ, "cache-imagens");
mkdirSync(dirname(SAIDA), { recursive: true });
mkdirSync(CACHE, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "pt-BR" });
const ctxCel = await browser.newContext({ ...devices["Pixel 7"], locale: "pt-BR" });
// no celular só interessa a geometria: as fotos viram um pixel (larguras e espaçamentos não mudam, testado)
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
await ctxCel.route(/sitesv-images|googleusercontent/, (r) => (r.request().resourceType() === "image" ? r.fulfill({ body: PIXEL, contentType: "image/png" }) : r.continue()));

// Os links de foto do Google Sites são tokens que mudam a cada carga e expiram em minutos.
// Por isso a foto é guardada pelo hash do conteúdo, aproveitando o que o navegador já baixou.
const capturadas = new Map(); // url -> Buffer
ctx.on("response", async (r) => {
  const u = r.url();
  if (!u.includes("sitesv-images") || r.status() !== 200) return;
  try { capturadas.set(u, await r.body()); } catch {}
});
const chaveDe = (buf) => createHash("sha1").update(buf).digest("hex").slice(0, 16);
async function guardarFotos(page, urls) {
  const mapa = {};
  const faltam = [...new Set(urls)].filter((u) => !capturadas.has(u));
  const fila = [...faltam];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (fila.length) {
      const u = fila.shift();
      for (let t = 1; t <= 3; t++) {
        const r = await page.request.get(u).catch(() => null);
        if (r && r.ok()) { capturadas.set(u, await r.body()); break; }
        if (t === 3) console.log(`  ! foto não baixou (${r ? r.status() : "erro"}): ${u.slice(0, 80)}`);
      }
    }
  }));
  for (const u of new Set(urls)) {
    const buf = capturadas.get(u);
    if (!buf) continue;
    const k = chaveDe(buf);
    const arq = join(CACHE, `${k}.img`);
    if (!existsSync(arq)) writeFileSync(arq, buf);
    mapa[u] = k;
  }
  return { mapa, baixadasAgora: faltam.length };
}

// mesma varredura de seções/colunas/componentes, só com a geometria, para casar por ordem com a do PC
function geometria() {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
  const secoes = [];
  for (const s of document.querySelectorAll("section.yaqOZd")) {
    if (s.closest("header")) continue;
    const r = rect(s);
    if (r.h === 0) continue;
    const linha = s.querySelector(".LS81yb");
    secoes.push({ r, colunas: [...(linha ? linha.children : [])].map((col) => ({ r: rect(col), comps: [...col.querySelectorAll(".tyJCtd")].map((c) => ({ r: rect(c), m: (() => { const alvo = c.querySelector("img, .mr3rhf, a.FKF6mc, iframe, .iwQgFb"); return alvo ? rect(alvo) : null; })(), tb: [...c.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li")].filter((b) => !b.closest("a.FKF6mc") && !(b.parentElement.closest("p, h1, h2, h3, h4, h5, h6, li") && b.tagName !== "LI")).map((b) => { const s = getComputedStyle(b); return { fs: s.fontSize, lh: s.lineHeight }; }), recuo: (() => { const b = c.querySelector("p, h1, h2, h3, h4, h5, h6, li"); return b ? Math.round(b.getBoundingClientRect().left - c.getBoundingClientRect().left) : null; })() })) })) });
  }
  return { vw: innerWidth, vh: innerHeight, secoes };
}

async function abrir(slug, contexto = ctx) {
  const page = await contexto.newPage();
  await page.goto(BASE + encodeURI(slug), { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(2500);
  // rola até o fim para o Google montar tudo que é preguiçoso
  for (let i = 0; i < 200; i++) {
    const fim = await page.evaluate(() => { window.scrollBy(0, 900); return window.scrollY + innerHeight >= document.documentElement.scrollHeight - 5; });
    await page.waitForTimeout(120);
    if (fim) break;
  }
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.scrollTo(0, 0));
  return page;
}

// tudo que roda dentro da página
function lerPagina() {
  const limparUrl = (u) => {
    if (!u) return null;
    try {
      const x = new URL(u, location.href);
      if (x.hostname === "www.google.com" && x.pathname === "/url") return x.searchParams.get("q");
      return x.href;
    } catch { return u; }
  };
  const urlFundo = (el) => { const m = getComputedStyle(el).backgroundImage.match(/url\("?(.*?)"?\)/); return m ? m[1] : null; };
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
  const cor = (c) => c;

  // serializa texto rico com o estilo computado de cada trecho
  function textoRico(caixa) {
    const blocos = [];
    const base = { size: "16px", weight: "400", color: "rgb(33, 33, 33)", family: '"Open Sans", sans-serif' };
    function runs(el, acc) {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) {
          if (!n.textContent) continue;
          const s = getComputedStyle(n.parentElement);
          const a = n.parentElement.closest("a");
          acc.push({ t: n.textContent, size: s.fontSize, weight: s.fontWeight, color: s.color, family: s.fontFamily, italic: s.fontStyle === "italic", underline: s.textDecorationLine.includes("underline"), ls: s.letterSpacing, href: a ? limparUrl(a.getAttribute("href")) : null });
        } else if (n.nodeName === "BR") acc.push({ br: true });
        else if (n.nodeType === 1 && !n.matches("a.FKF6mc, button, [role=button]")) runs(n, acc);
      }
      return acc;
    }
    // inclui as quebras de linha soltas entre parágrafos (o Google usa <br> fora de <p> como linha em branco)
    const blocosEl = caixa.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, br");
    for (const b of blocosEl) {
      if (b.closest("a.FKF6mc")) continue;
      if (b.tagName === "BR") {
        if (b.parentElement.closest("p, h1, h2, h3, h4, h5, h6, li")) continue; // <br> dentro de parágrafo já entra nos trechos
        blocos.push({ tag: "br", h: Math.round(b.getBoundingClientRect().height), runs: [] });
        continue;
      }
      if (b.parentElement.closest("p, h1, h2, h3, h4, h5, h6, li") && b.tagName !== "LI") continue;
      const s = getComputedStyle(b);
      blocos.push({ tag: b.tagName.toLowerCase(), lista: b.tagName === "LI" ? b.parentElement.tagName.toLowerCase() : null, align: s.textAlign, lh: s.lineHeight, mt: s.marginTop, mb: s.marginBottom, pt: s.paddingTop, pb: s.paddingBottom, indent: s.marginLeft, fs: s.fontSize, ff: s.fontFamily, fw: s.fontWeight, cor: s.color, recuo: Math.round(b.getBoundingClientRect().left - caixa.getBoundingClientRect().left), runs: runs(b, []) });
    }
    return blocos;
  }

  function componente(c) {
    const r = rect(c);
    const car = c.querySelector(".mr3rhf");
    if (car) {
      const slides = [...car.querySelectorAll(".nQBJnb")].map((s) => { const m = (s.getAttribute("style") || "").match(/url\(&quot;(.*?)&quot;\)|url\("(.*?)"\)/); return m ? (m[1] || m[2]) : urlFundo(s); }).filter(Boolean);
      const ar = (car.getAttribute("style") || "").match(/aspect-ratio:\s*([\d.]+)\s*\/\s*([\d.]+)/);
      const legendas = [...car.querySelectorAll(".nQBJnb")].map((s) => s.getAttribute("aria-label") || "");
      return { tipo: "carrossel", r, slides, proporcao: ar ? +ar[1] / +ar[2] : r.w / r.h, autostart: car.dataset.autostart === "true", pontos: car.dataset.showdots !== "false", velocidade: +car.dataset.transitionspeed || 0 };
    }
    // título com texto: o Google põe um ícone de "link para este título" (a.FKF6mc vazio) — isso é texto, não botão
    const temTexto = [...c.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li")].some((e) => !e.closest("a.FKF6mc") && e.innerText.trim());
    const btn = temTexto ? null : c.querySelector("a.FKF6mc");
    if (btn) {
      const br = rect(btn);
      const s = getComputedStyle(btn);
      return { tipo: "botao", r, texto: btn.innerText.trim(), href: limparUrl(btn.getAttribute("href")), novaAba: btn.getAttribute("target") === "_blank", bw: br.w, bx: br.x - r.x, bg: s.backgroundColor, color: s.color, radius: s.borderRadius };
    }
    const img = c.querySelector("img");
    if (img) {
      const ir = img.getBoundingClientRect(), box = (img.closest(".t3iYD") || img.parentElement).getBoundingClientRect();
      const a = img.closest("a");
      return { tipo: "imagem", r, src: img.currentSrc || img.src, alt: img.getAttribute("alt") || "", href: a ? limparUrl(a.getAttribute("href")) : null, novaAba: a ? a.getAttribute("target") === "_blank" : false, nat: [img.naturalWidth, img.naturalHeight], caixa: [box.width, box.height], recorte: [(ir.x - box.x) / ir.width, (ir.y - box.y) / ir.height, box.width / ir.width, box.height / ir.height] };
    }
    if (c.querySelector(".iwQgFb")) return { tipo: "divisor", r };
    const ifr = c.querySelector("iframe");
    if (ifr) {
      // embed do Google Sites: o mapa fica num iframe direto; outros embeds ficam num iframe intermediário
      return { tipo: "embed", r, src: ifr.getAttribute("src") || ifr.getAttribute("data-src"), titulo: ifr.getAttribute("aria-label") || ifr.title || "" };
    }
    const blocos = textoRico(c);
    if (blocos.some((b) => b.runs.some((x) => x.t && x.t.trim()))) return { tipo: "texto", r, blocos, pad: getComputedStyle(c).padding };
    // espaçador (KUB40b) e caixa de texto vazia (mGzaTb) são conhecidos; qualquer outra coisa é um tipo de bloco novo
    return { tipo: "vazio", r, classe: c.className, html: c.innerHTML.slice(0, 300), desconhecido: !/KUB40b|mGzaTb/.test(c.className) };
  }

  // cabeçalho da página (capa)
  const header = document.querySelector("header");
  let capa = null;
  if (header) {
    const fundos = [...header.querySelectorAll("*")].map((e) => ({ e, u: urlFundo(e) })).filter((x) => x.u && x.u.includes("sitesv-images"));
    const tituloEl = header.querySelector("h1, [role=heading]");
    capa = { r: rect(header), imagem: fundos[0]?.u || null, titulo: tituloEl ? tituloEl.innerText.trim() : "", seta: !!header.querySelector('[aria-label*="Rolar"], [aria-label*="Scroll"], .zDUgLc') };
  }

  // seções do conteúdo, fora do cabeçalho
  const secoes = [];
  for (const s of document.querySelectorAll("section.yaqOZd")) {
    if (s.closest("header")) continue;
    const r = rect(s);
    if (r.h === 0) continue;
    const fundoEl = s.querySelector(".IFuOkc");
    const linha = s.querySelector(".LS81yb");
    const colunas = [];
    for (const col of linha ? linha.children : []) {
      const cr = rect(col);
      const comps = [...col.querySelectorAll(".tyJCtd")].map(componente);
      colunas.push({ r: cr, comps });
    }
    secoes.push({ r, fundo: fundoEl ? urlFundo(fundoEl) : null, corFundo: getComputedStyle(fundoEl || s).backgroundColor, enfase: s.className, colunas });
  }

  // navegação
  const nav = [...document.querySelectorAll("nav li a, [role=navigation] li a")].map((a) => ({ texto: a.innerText.trim(), href: a.getAttribute("href"), nivel: a.closest("ul")?.parentElement?.closest("li") ? 2 : 1 })).filter((x) => x.texto);
  const vistos = new Set();
  const navUnica = nav.filter((n) => (vistos.has(n.href) ? false : vistos.add(n.href)));
  const tituloSite = document.querySelector(".O13XJf, .Ftdbab, [jsname=t9sxtb] h1")?.innerText?.trim() || "";
  const logo = [...document.querySelectorAll("header img, .IyxFAc img, img.lzy1Td")].map((i) => i.currentSrc || i.src)[0] || null;
  const favicon = document.querySelector("link[rel~=icon]")?.href || null;
  return { titulo: document.title, tituloSite, logo, favicon, capa, secoes, nav: navUnica, larguraConteudo: document.querySelector("[role=main]")?.getBoundingClientRect().width || innerWidth };
}

// os nomes chegam codificados (in%C3%ADcio): o bun no Windows corrompe acentos ao repassar argumentos ("início" vira "ininício")
const pedidos = process.argv.slice(2).map((a) => { try { return decodeURIComponent(a); } catch { return a; } });
const alertas = []; // problemas desta rodada: o atualizar.ts não publica se houver algum
const site = existsSync(SAIDA) ? JSON.parse(readFileSync(SAIDA, "utf8")) : { paginas: {} };
let slugs = pedidos;
if (!slugs.length) {
  const p = await abrir("início", ctxCel);
  const d = await p.evaluate(lerPagina);
  slugs = d.nav.map((n) => decodeURIComponent(n.href.split("/").pop()));
  await p.close();
}
for (const slug of slugs) {
  const t0 = Date.now();
  const page = await abrir(slug);
  const dados = await page.evaluate(lerPagina);
  // fotos: troca o link temporário pela chave do conteúdo (foto:xxxx)
  const urls = [dados.logo, dados.favicon, ...dados.secoes.flatMap((s) => [s.fundo, ...s.colunas.flatMap((c) => c.comps.flatMap((k) => [k.src, ...(k.slides || [])]))])].filter((u) => u && u.includes("sitesv-images"));
  const { mapa: chaves, baixadasAgora } = await guardarFotos(page, urls);
  await page.close();
  const troca = (u) => (u && chaves[u] ? `foto:${chaves[u]}` : u && u.includes("sitesv-images") ? null : u);
  dados.logo = troca(dados.logo);
  dados.favicon = troca(dados.favicon);
  let semFoto = 0, quebradas = 0;
  for (const s of dados.secoes) {
    s.fundo = troca(s.fundo);
    for (const c of s.colunas) for (const k of c.comps) {
      if (k.src) { k.src = troca(k.src); if (!k.src) semFoto++; }
      if (k.slides) {
        // foto quebrada no PRÓPRIO Google Sites (lá o slide aparece vazio, com url(#BAD_URL)): fica de fora e não trava a publicação
        const n0 = k.slides.length; k.slides = k.slides.filter((u) => !String(u).includes("BAD_URL")); quebradas += n0 - k.slides.length;
        const n = k.slides.length; k.slides = k.slides.map(troca).filter(Boolean); semFoto += n - k.slides.length;
      }
    }
  }
  if (quebradas) console.log(`  ! ${slug}: ${quebradas} foto(s) de carrossel QUEBRADA(S) no próprio Google Sites (#BAD_URL) — ficaram de fora; corrigir no Google`);
  if (semFoto) { console.log(`  ! ${slug}: ${semFoto} foto(s) não baixaram`); alertas.push(`${slug}: ${semFoto} foto(s) não baixaram do Google Sites`); }
  dados.secoes.forEach((s, i) => s.colunas.forEach((c) => c.comps.forEach((k) => {
    if (k.desconhecido || (k.tipo === "embed" && !k.src)) alertas.push(`${slug}: bloco de um tipo que o site novo ainda não conhece (seção ${i + 1}, classe "${k.classe || "embed"}")`);
  })));
  capturadas.clear();
  // geometria no celular, casada por posição (mesma ordem de seções/colunas/componentes)
  const pc = await abrir(slug, ctxCel);
  const cel = await pc.evaluate(geometria);
  await pc.close();
  dados.celular = { vw: cel.vw, vh: cel.vh };
  let casou = cel.secoes.length === dados.secoes.length;
  dados.secoes.forEach((s, i) => {
    const sc = cel.secoes[i];
    if (!sc || sc.colunas.length !== s.colunas.length) { casou = false; return; }
    s.rm = sc.r;
    s.colunas.forEach((c, j) => {
      const cc = sc.colunas[j];
      c.rm = cc.r;
      c.comps.forEach((k, n) => { if (cc.comps[n]) { k.rm = cc.comps[n].r; k.mm = cc.comps[n].m; k.recuoCel = cc.comps[n].recuo; if (k.tipo === "texto") k.tbCel = cc.comps[n].tb; } else casou = false; });
    });
  });
  if (!casou) { console.log(`  ! ${slug}: geometria do celular não casou 100% com a do PC`); alertas.push(`${slug}: a leitura do celular não bateu com a do computador`); }
  site.paginas[slug] = dados;
  if (slug === "início" || !site.nav) { site.nav = dados.nav; site.tituloSite = dados.tituloSite; site.logo = dados.logo; site.favicon = dados.favicon; }
  const tipos = {};
  for (const s of dados.secoes) for (const c of s.colunas) for (const k of c.comps) tipos[k.tipo] = (tipos[k.tipo] || 0) + 1;
  const fotos = dados.secoes.flatMap((s) => s.colunas.flatMap((c) => c.comps.flatMap((k) => (k.slides ? k.slides : k.src ? [k.src] : [])))).length;
  console.log(`${slug.padEnd(24)} ${String(dados.secoes.length).padStart(3)} seções  ${String(fotos).padStart(4)} fotos (${baixadasAgora} buscadas à parte)  ${JSON.stringify(tipos)}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
site.extraidoEm = new Date().toISOString().slice(0, 10);
site.alertas = alertas;
if (alertas.length) console.log(["ALERTAS:", ...alertas].join("\n  - "));
writeFileSync(SAIDA, JSON.stringify(site, null, 1));
await browser.close();
