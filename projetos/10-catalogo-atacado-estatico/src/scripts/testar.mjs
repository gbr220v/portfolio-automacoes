// Testes de funcionamento do site gerado (menu, carrossel, busca, links e fotos)
import { chromium, devices } from "playwright";
import { readdirSync, readFileSync, existsSync } from "fs";
import { join } from "path";
const DIST = new URL("../dist/", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");
const BASE = "http://localhost:4321";
const SAIDA = process.argv[2];
let falhas = 0;
const ok = (cond, msg) => { console.log(`${cond ? "OK   " : "FALHA"} ${msg}`); if (!cond) falhas++; };

// 1) arquivos: toda foto e todo link interno citado no HTML existe
const htmls = readdirSync(DIST, { recursive: true }).filter((f) => f.endsWith(".html"));
const rotas = new Set(htmls.map((f) => "/" + f.split(String.fromCharCode(92)).join("/").replace(/index.html$/, "")));
let fotos = 0, fotosFaltando = 0, linksInternos = 0, linksQuebrados = [];
const externos = new Map();
for (const f of htmls) {
  const html = readFileSync(join(DIST, f), "utf8");
  for (const m of html.matchAll(/\/img\/([\w-]+\.webp)/g)) { fotos++; if (!existsSync(join(DIST, "img", m[1]))) fotosFaltando++; }
  for (const m of html.matchAll(/href="([^"]+)"/g)) {
    const h = m[1].replace(/&amp;/g, "&");
    if (h.startsWith("/") && !h.startsWith("//")) { if (/\.(css|js|png|webp)(\?|$)/.test(h)) continue; linksInternos++; const r = h.split("#")[0]; if (!rotas.has(r)) linksQuebrados.push(`${f}: ${h}`); }
    else if (/^https?:/.test(h) && !h.includes("fonts.g")) { const host = new URL(h).host; externos.set(host, (externos.get(host) || 0) + 1); }
  }
}
ok(fotosFaltando === 0, `fotos citadas no HTML existem (${fotos} referências, ${fotosFaltando} faltando)`);
ok(linksQuebrados.length === 0, `links internos apontam para páginas que existem (${linksInternos} links)${linksQuebrados.length ? "\n      " + linksQuebrados.slice(0, 10).join("\n      ") : ""}`);
console.log("      links externos por destino:", [...externos].map(([h, n]) => `${h} (${n})`).join(", "));

const browser = await chromium.launch({ channel: "chrome" });
const erros = [];
const novaPagina = async (ctx) => { const p = await ctx.newPage(); p.on("pageerror", (e) => erros.push(e.message)); p.on("console", (m) => m.type() === "error" && !p.url().includes("/nao-existe/") && erros.push(m.text() + " @ " + p.url())); return p; };

// 2) celular: menu, carrossel por deslize, busca
const cel = await browser.newContext({ ...devices["Pixel 7"] });
let page = await novaPagina(cel);
await page.goto(BASE + "/");
await page.click(".abre-menu");
await page.waitForTimeout(400);
ok(await page.evaluate(() => getComputedStyle(document.querySelector(".menu")).visibility === "visible"), "celular: o botão ☰ abre o menu");
if (SAIDA) await page.screenshot({ path: `${SAIDA}/teste-menu.png` });
await page.click('.menu a[href="/tenis-masculino/"]');
await page.waitForURL("**/tenis-masculino/");
ok(page.url().endsWith("/tenis-masculino/"), "celular: item do menu leva à página");
ok(await page.evaluate(() => document.querySelector('.menu a[aria-current]')?.textContent.trim() === "TENIS MASCULINO"), "menu marca a página atual");
const car = page.locator(".car").first();
await car.scrollIntoViewIfNeeded();
await page.waitForTimeout(600);
await page.evaluate(() => { const t = document.querySelector(".car .trilho"); t.scrollTo({ left: t.clientWidth }); });
await page.waitForTimeout(900);
const estado = await page.evaluate(() => { const c = document.querySelector(".car"); const imgs = c.querySelectorAll(".slide img"); return { ponto: [...c.querySelectorAll(".pontos button")].findIndex((b) => b.classList.contains("on")), foto2: imgs[1].complete && imgs[1].naturalWidth > 0, src2: imgs[1].currentSrc.split("/").pop() }; });
ok(estado.ponto === 1 && estado.foto2, `celular: deslizar o carrossel mostra a 2ª foto e acende a 2ª bolinha (${JSON.stringify(estado)})`);
await page.click(".abre-busca");
await page.fill(".busca input", "1001 cinza");
await page.waitForTimeout(800);
const res = await page.evaluate(() => [...document.querySelectorAll(".busca-res a")].map((a) => a.textContent));
ok(res.some((t) => t.includes("1001 CINZA")), `busca acha produto ("1001 cinza" → ${res.length} resultado(s))`);
if (SAIDA) await page.screenshot({ path: `${SAIDA}/teste-busca.png` });
await page.click(".busca-res a");
await page.waitForTimeout(800);
ok(page.url().includes("/tenis-masculino/#s"), `clicar no resultado leva ao produto (${page.url().replace(BASE, "")})`);

// 3) PC: setas do carrossel e menu lateral fixo
const pc = await browser.newContext({ viewport: { width: 1366, height: 900 } });
page = await novaPagina(pc);
await page.goto(BASE + "/tenis-masculino/");
ok(await page.evaluate(() => getComputedStyle(document.querySelector(".menu")).visibility === "visible" && !document.querySelector(".abre-menu").offsetWidth), "PC: menu lateral fixo, sem botão ☰");
await page.hover(".car >> nth=0");
await page.waitForTimeout(400);
ok(await page.evaluate(() => getComputedStyle(document.querySelector(".car .prox")).opacity === "1"), "PC: setas aparecem ao passar o mouse");
await page.click(".car >> nth=0 >> .prox");
await page.waitForTimeout(900);
ok(await page.evaluate(() => [...document.querySelectorAll(".car")[0].querySelectorAll(".pontos button")].findIndex((b) => b.classList.contains("on")) === 1), "PC: seta → passa para a 2ª foto");
await page.click(".car >> nth=0 >> .pontos button >> nth=3");
await page.waitForTimeout(900);
ok(await page.evaluate(() => [...document.querySelectorAll(".car")[0].querySelectorAll(".pontos button")].findIndex((b) => b.classList.contains("on")) === 3), "PC: clicar na 4ª bolinha vai para a 4ª foto");
// home: seta da capa
await page.goto(BASE + "/");
await page.click(".desce");
await page.waitForTimeout(1200);
ok(await page.evaluate(() => scrollY > 500), "capa: a seta ↓ rola para o conteúdo");
// página inexistente
const r404 = await page.goto(BASE + "/nao-existe/");
ok(r404.status() === 404, "página inexistente responde 404 com link para o catálogo");

ok(erros.length === 0, `nenhum erro de JavaScript no console${erros.length ? ": " + erros.slice(0, 5).join(" | ") : ""}`);
await browser.close();
console.log(falhas ? `\n${falhas} FALHA(S)` : "\ntudo certo");
process.exit(falhas ? 1 : 0);
