// tela.mjs — SoftUp pela tela, no Chrome do robô de devolução (porta 9240). Roda no NODE.
// A API da SoftUp não emite nota de devolução: o robô conecta no Chrome já aberto e logado (DevTools Protocol)
// e clica pela tela, com travas antes de transmitir.
//   node tela.mjs estado              URL atual e se está logado
//   node tela.mjs esperar-login       espera até 30 min alguém entrar com o login
//   node tela.mjs ver <venda>         abre geranotadevolucao.aspx?<venda> e mostra itens/caixas/botões, SEM clicar
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");

const BASE = "https://app.softupsistemas.com.br/sistema/";
// texto que a tela mostra para o login certo (a emissão só roda nele)
const LOGIN_TELA = process.env.SOFTUP_LOGIN_TELA ?? "LOGIN 01 LOJA A";
const [modo, arg] = process.argv.slice(2);

const browser = await chromium.connectOverCDP("http://127.0.0.1:9240");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().includes("softupsistemas")) ?? (await ctx.newPage());
const naLogin = async () => /login\.aspx/i.test(page.url()) || (await page.locator("#vUSERNAME").isVisible().catch(() => false));

if (modo === "estado") {
  console.log(page.url(), (await naLogin()) ? "NAO LOGADO" : "LOGADO");
} else if (modo === "esperar-login") {
  for (let t = 0; t < 360 && (await naLogin()); t++) await page.waitForTimeout(5000);
  console.log((await naLogin()) ? "tempo esgotado, ainda na tela de login" : `LOGADO: ${page.url()}`);
} else if (modo === "ver") {
  if (await naLogin()) { console.log("NAO LOGADO"); process.exit(2); }
  await page.goto(`${BASE}geranotadevolucao.aspx?${arg}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  const info = await page.evaluate(() => ({
    url: location.href,
    titulo: document.title,
    texto: document.body.innerText.replace(/\n{2,}/g, "\n").slice(0, 2500),
    caixas: [...document.querySelectorAll("input[type=checkbox]")].map((c) => ({ id: c.id, name: c.name, checked: c.checked, visivel: !!c.offsetParent })),
    botoes: [...document.querySelectorAll("input[type=button],input[type=submit],button,a.btn,[id^=BTN]")].map((b) => ({ id: b.id, valor: b.value || b.innerText, visivel: !!b.offsetParent })).filter((b) => b.id || b.valor),
    grid: (document.querySelector("input[name=GridContainerDataV]")?.value ?? "").slice(0, 1500),
  }));
  console.log(JSON.stringify(info, null, 1));
} else if (modo === "emitir") {
  // node tela.mjs emitir <venda> <SKU esperado>  — gera a NF de devolução do único item e transmite
  const sku = process.argv[4];
  const semAcento = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
  const [, , cor, tam] = sku.split("-"); // ex.: 1001-MAS-CAFE-41
  if (await naLogin()) { console.log("NAO LOGADO"); process.exit(2); }
  await page.goto(`${BASE}geranotadevolucao.aspx?${arg}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  const tela = await page.evaluate(() => ({ texto: document.body.innerText, grid: document.querySelector("input[name=GridContainerDataV]")?.value ?? "[]" }));
  if (!tela.texto.includes(LOGIN_TELA)) throw new Error(`não está no ${LOGIN_TELA}`);
  const itens = JSON.parse(tela.grid);
  if (itens.length !== 1) throw new Error(`venda ${arg}: ${itens.length} itens na tela, esperava 1`);
  const variacao = semAcento(itens[0][5]);
  // aceita "38 Terra Masculino" para TERRA-38; nome diferente do SKU (TABACO = "43 Marrom") só com VARIACAO="43 Marrom" explícito
  const bate = variacao === `${tam} ${semAcento(cor)}` || variacao.startsWith(`${tam} ${semAcento(cor)} `) || (process.env.VARIACAO && semAcento(process.env.VARIACAO) === variacao);
  if (!bate) throw new Error(`venda ${arg}: variação na tela "${itens[0][5].trim()}", esperava ${tam} ${cor}`);
  console.log(`tela ok: ${itens[0][3]} | ${itens[0][5].trim()} | qtd ${itens[0][7]} | R$ ${itens[0][11]}`);

  const mensagens = [];
  ctx.on("dialog", (d) => { mensagens.push(`${d.type()}: ${d.message()}`); d.accept().catch(() => {}); });
  // a caixa é estilizada (o Playwright a vê como invisível): clique pelo DOM, que dispara o gx.fn.checkboxClick
  const marcado = await page.evaluate(() => { const c = document.querySelector("#vGRIDSELECTED_0001"); if (!c.checked) c.click(); return { checked: c.checked, value: c.value }; });
  console.log("caixa:", JSON.stringify(marcado));
  if (!marcado.checked) throw new Error("não consegui marcar o item");
  await page.waitForTimeout(800);
  // clique por setTimeout (lição de 06/12: o JS da SoftUp quebra se o clique esperar a navegação)
  await page.evaluate(() => setTimeout(() => document.querySelector("#BTNGERANOTADEVOL").click(), 50));
  await page.waitForURL(/wemissaonfewwp\.aspx/i, { timeout: 90_000 }).catch(() => {});
  console.log("mensagens:", JSON.stringify(mensagens));
  if (!/wemissaonfewwp\.aspx/i.test(page.url())) throw new Error(`PAROU: depois de "Gerar Nota de Devolução" não abriu a conferência (url ${page.url()}). NÃO gerar de novo: conferir na lista de vendas.`);
  const lanc = page.url().split("?")[1];
  await page.locator("#BTNTRANSMITIR").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  const conf = (await page.locator("body").innerText()).replace(/\n{2,}/g, "\n");
  console.log(`conferência ${page.url()}\n` + conf.slice(conf.indexOf("Confira") >= 0 ? conf.indexOf("Confira") : 0).slice(0, 1800));
  const venda = conf.match(/N[ºo°]\s*Venda\s*\n?\s*(\d+)/i)?.[1];
  if (venda && lanc && !lanc.startsWith(venda)) throw new Error(`PAROU na conferência: venda ${venda} ≠ lançamento ${lanc}. NÃO transmitido.`);
  if (!/Finalidade NFe\s*\n?\s*Devolu/i.test(conf)) throw new Error(`PAROU na conferência ${lanc}: finalidade não é Devolução. NÃO transmitido.`);
  if (!/\b[12]\.202\b/.test(conf)) throw new Error(`PAROU na conferência ${lanc}: CFOP não é 1.202/2.202. NÃO transmitido.`);
  if (!conf.includes(itens[0][11])) throw new Error(`PAROU na conferência ${lanc}: valor ${itens[0][11]} não aparece. NÃO transmitido.`);
  if (process.argv[5] !== "--transmitir") { console.log(`PARADO ANTES DE TRANSMITIR (lançamento ${lanc}). Para transmitir: node tela.mjs transmitir ${lanc}`); process.exit(0); }
  await transmitir(lanc);
} else if (modo === "transmitir") {
  // node tela.mjs transmitir <lançamento> — termina a nota que está aberta na conferência (wemissaonfewwp.aspx?<lançamento>)
  const mensagens = [];
  ctx.on("dialog", (d) => { mensagens.push(`${d.type()}: ${d.message()}`); d.accept().catch(() => {}); });
  if (!page.url().includes(`wemissaonfewwp.aspx?${arg}`)) throw new Error(`a aba não está na conferência do lançamento ${arg} (url ${page.url()})`);
  await transmitir(arg);
  console.log("mensagens:", JSON.stringify(mensagens));
}

async function transmitir(lanc) {
  await page.locator("#BTNTRANSMITIR").waitFor({ timeout: 60_000 });
  await page.evaluate(() => setTimeout(() => document.querySelector("#BTNTRANSMITIR").click(), 50));
  await page.waitForURL((u) => !/wemissaonfewwp\.aspx/i.test(u.toString()), { timeout: 180_000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const t = (await page.locator("body").innerText()).replace(/\n{2,}/g, "\n");
  console.log(`depois de transmitir (lançamento ${lanc}): ${page.url()}`);
  if (/wemissaonfewwp\.aspx/i.test(page.url())) console.log("AINDA NA CONFERÊNCIA:\n" + t.slice(0, 1500));
}
process.exit(0); // sai sem fechar o Chrome
