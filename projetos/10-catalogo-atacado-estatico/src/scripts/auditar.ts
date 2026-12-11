// Auditoria de ponta a ponta: o que o cliente vê no domínio × o que está publicado no Google Sites.
// Compara botões, carrosséis, textos (Google × domínio) e fotos (assinatura das fotos do Google × fotos usadas no site).
// Uso: bun auditar.ts   (lista as diferenças; o atualizar.ts usa a função auditar() em toda rodada)
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { assinaturaDoArquivo, digital, menu } from "./digital.ts";

const RAIZ = join(import.meta.dir, "..");
const DOMINIO = "https://catalogo.exemplo.com.br";
const CACHE = join(RAIZ, "cache-imagens");
const MEMO_ARQ = join(RAIZ, "dados", "assinaturas.json");
const memo: Record<string, string> = existsSync(MEMO_ARQ) ? JSON.parse(readFileSync(MEMO_ARQ, "utf8")) : {};
let memoMudou = false;

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const rota = (slug: string) => (slug === "início" ? "/" : `/${semAcento(slug)}/`);
export const limpa = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&nbsp;| /g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const paragrafos = (html: string) => [...html.matchAll(/<(p|h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => limpa(m[2])).filter((t) => t && t.length > 1);
const corpoGoogle = (html: string) => html.slice(html.indexOf("<body")).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<nav[\s\S]*?<\/nav>/g, "");
const zero = (r: any) => !r || (!r.w && !r.h);

function assinatura(chave: string) {
  if (memo[chave]) return memo[chave];
  const arq = join(CACHE, `${chave}.img`);
  if (!existsSync(arq)) return null;
  memo[chave] = assinaturaDoArquivo(readFileSync(arq));
  memoMudou = true;
  return memo[chave];
}
export function salvarMemo() { if (memoMudou) writeFileSync(MEMO_ARQ, JSON.stringify(memo)); }

// botões e carrosséis do HTML publicado no Google (sem o botão invisível "Copy heading link")
export function resumoDoHtmlGoogle(html: string) {
  const corpo = corpoGoogle(html);
  const botoes = [...corpo.matchAll(/<a[^>]*class="FKF6mc[^"]*"[^>]*aria-label="([^"]*)"/g)].map((m) => limpa(m[1])).filter((b) => b && !/copy heading link|copiar link/i.test(b));
  return { corpo, botoes, carrosseis: (corpo.match(/class="mr3rhf"/g) || []).length };
}

/** Diferenças de uma página. `d` = resultado de digital(slug) (HTML e assinaturas das fotos do Google, recém-lidos). */
export async function auditar(slug: string, d: Awaited<ReturnType<typeof digital>>, site: any, comDominio = true) {
  const p = site.paginas[slug];
  if (!p) return ["página não existe no site"];
  const dif: string[] = [];
  const g = resumoDoHtmlGoogle(d.html);
  // textos que o Google tem no HTML mas não mostra (caixa de tamanho zero): ficam fora da comparação
  const comps = p.secoes.flatMap((s: any) => s.colunas.flatMap((c: any) => c.comps));
  const ocultos = new Set(comps.filter((k: any) => k.tipo === "texto" && zero(k.r) && zero(k.rm)).flatMap((k: any) => k.blocos.map((b: any) => limpa((b.runs || []).map((r: any) => r.t || "").join("")))));
  const textosG = paragrafos(g.corpo.replace(/<a[^>]*class="FKF6mc[\s\S]*?<\/a>/g, "")).filter((t) => !g.botoes.includes(t) && !ocultos.has(t));

  if (comDominio) {
    const r = await fetch(DOMINIO + rota(slug) + "?auditoria=" + Date.now()).catch(() => null);
    if (!r || !r.ok) dif.push(`domínio não respondeu (${r?.status ?? "sem conexão"})`);
    else {
      const html = await r.text();
      const corpoD = html.slice(html.indexOf("<main"), html.lastIndexOf("</main>"));
      const botoesD = [...corpoD.matchAll(/<a class="btn"[^>]*title="([^"]*)"/g)].map((m) => limpa(m[1])).filter(Boolean);
      const carD = (corpoD.match(/class="car"/g) || []).length;
      const textosD = paragrafos(corpoD);
      if (g.carrosseis !== carD) dif.push(`carrosséis: ${g.carrosseis} no Google × ${carD} no domínio`);
      if (g.botoes.join("|") !== botoesD.join("|")) dif.push(`botões diferentes (${g.botoes.length} no Google × ${botoesD.length} no domínio)`);
      const soG = textosG.filter((t) => !textosD.includes(t)), soD = textosD.filter((t) => !textosG.includes(t));
      if (soG.length || soD.length) dif.push(`textos: ${soG.length} só no Google${soG[0] ? ` (ex.: "${soG[0].slice(0, 60)}")` : ""}, ${soD.length} só no domínio${soD[0] ? ` (ex.: "${soD[0].slice(0, 60)}")` : ""}`);
    }
  }

  // fotos: o conjunto de fotos publicadas no Google tem que ser o mesmo usado no site
  const doGoogle = new Set(d.assinaturas.filter((a) => !a.startsWith("erro")));
  const chaves = new Set<string>();
  const add = (f: any) => { if (typeof f === "string" && f.startsWith("foto:")) chaves.add(f.slice(5)); };
  add(site.logo);
  add(site.favicon);
  for (const s of p.secoes) { add(s.fundo); for (const c of s.colunas) for (const k of c.comps) { add(k.src); (k.slides || []).forEach(add); } }
  const doSite = new Set([...chaves].map(assinatura).filter(Boolean) as string[]);
  const faltam = [...doGoogle].filter((a) => !doSite.has(a)).length, sobram = [...doSite].filter((a) => !doGoogle.has(a)).length;
  if (faltam || sobram) dif.push(`fotos: ${faltam} do Google não estão no site, ${sobram} do site não estão mais no Google`);
  return dif;
}

if (import.meta.main) {
  const site = JSON.parse(readFileSync(join(RAIZ, "dados", "site.json"), "utf8"));
  let total = 0;
  for (const { slug } of await menu()) {
    const d = await digital(slug);
    const dif = await auditar(slug, d, site);
    if (dif.length) total++;
    console.log(`${dif.length ? "DIFERE" : "igual "} ${slug.padEnd(22)} ${dif.join(" | ")}`);
  }
  salvarMemo();
  console.log(total ? `\n${total} página(s) com diferença` : "\nTUDO IGUAL: o domínio mostra exatamente o que está publicado no Google");
}
