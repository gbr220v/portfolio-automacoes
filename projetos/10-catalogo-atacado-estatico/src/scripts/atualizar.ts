// Mantém https://catalogo.exemplo.com.br igual ao Google Sites (que continua sendo onde se edita o catálogo).
//   bun atualizar.ts              → rodada normal (~15 MB): checa, AUDITA e só recopia as páginas que mudaram ou estão diferentes
//   bun atualizar.ts --completo   → copia tudo de novo (~1,6 GB, uns 15 min)
//   --paginas=lançamentos,cintos  → copia essas páginas mesmo sem diferença
//   --sem-publicar / --sem-email
// Roda sozinho de 30 em 30 min na VPS, pelo timer "catalogo-atacado" do systemd.
// (Até 27/10/2026 rodava num PC do escritório, por uma tarefa agendada do Windows, hoje DESLIGADA.)
//
// Em TODA rodada, cada página passa por uma auditoria de ponta a ponta (auditar.ts): o que o cliente vê no domínio
// (botões, carrosséis, textos) e as fotos usadas no site × o que está publicado no Google agora. Página diferente é
// recopiada na hora, qualquer que seja a causa (cache antigo do Google, publicação que falhou, mudança não detectada).
// Depois de copiar, confere de novo antes de publicar. Problema que persiste 3 rodadas vira e-mail.
import { $ } from "bun";
import { appendFileSync, copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { join } from "path";
import { digital, menu } from "./digital.ts";
import { auditar, limpa, resumoDoHtmlGoogle, salvarMemo } from "./auditar.ts";
import { enviarEmail } from "../../../../compartilhado/planilha.ts";

const AQUI = import.meta.dir;
const RAIZ = join(AQUI, "..");
const DADOS = join(RAIZ, "dados");
const SITE = join(DADOS, "site.json"), ANTERIOR = join(DADOS, "site-anterior.json"), DIGITAIS = join(DADOS, "digitais.json");
const TRAVA = join(DADOS, "rodando.trava"), AVISO = join(DADOS, "ultimo-aviso.json"), TOKEN_OK = join(DADOS, "ultima-renovacao-cloudflare.txt");
const PERSISTENTES = join(DADOS, "diferencas-persistentes.json"); // página → rodadas seguidas em que ficou diferente
const VERSAO_WRANGLER = "4.151.2"; // versão fixa: a 4.151 em diante tenta mandar o Pages para o Workers sem --force
const WRANGLER = `wrangler@${VERSAO_WRANGLER}`;
const completo = process.argv.includes("--completo") || !existsSync(SITE);
const semPublicar = process.argv.includes("--sem-publicar");
const semEmail = process.argv.includes("--sem-email");
const forcadas = (process.argv.find((a) => a.startsWith("--paginas="))?.slice(10) || "").split(",").map((s) => s.trim()).filter(Boolean);

const hoje = () => new Date().toISOString().slice(0, 10);
const log = (m: string) => { console.log(m); appendFileSync(join(RAIZ, "atualizacoes.log"), `${hoje()} ${m}\n`); };
const lerJson = (arq: string, padrao: any) => (existsSync(arq) ? JSON.parse(readFileSync(arq, "utf8")) : padrao);
const blocos = (site: any) => Object.fromEntries(Object.entries<any>(site.paginas).map(([s, p]) => [s, p.secoes.reduce((n: number, sec: any) => n + sec.colunas.reduce((m: number, c: any) => m + c.comps.length, 0), 0)]));
const soma = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
function resumoExtraido(p: any) {
  const comps = (p?.secoes || []).flatMap((s: any) => s.colunas.flatMap((c: any) => c.comps));
  return { botoes: comps.filter((k: any) => k.tipo === "botao").map((k: any) => limpa(k.texto || "")).filter(Boolean), carrosseis: comps.filter((k: any) => k.tipo === "carrossel").length };
}

// ---------- avisos por e-mail (o mesmo problema só é avisado de novo depois de 24 h) ----------
async function avisar(problema: string, publicou = false) {
  log(`${publicou ? "AVISO" : "NÃO PUBLICADO"} — ${problema}`);
  const ultimo = lerJson(AVISO, null);
  if (ultimo && ultimo.problema === problema && Date.now() - ultimo.quando < 24 * 3600e3) return;
  writeFileSync(AVISO, JSON.stringify({ problema, quando: Date.now() }));
  if (semEmail) return;
  await enviarEmail(
    "Catálogo atacado: site diferente do Google Sites",
    `O site do catálogo (https://catalogo.exemplo.com.br) não conseguiu ficar igual ao Google Sites.\n\nMotivo:\n${problema}\n\nA rotina continua tentando sozinha a cada 30 minutos. Histórico no servidor em /opt/robos/catalogo-atacado/atualizacoes.log.`,
  ).catch((e) => log(`e-mail de aviso falhou: ${e}`));
}
async function normalizou() {
  if (!existsSync(AVISO)) return;
  rmSync(AVISO);
  if (!semEmail) await enviarEmail("Catálogo atacado: voltou ao normal", "O site do catálogo voltou a ficar igual ao Google Sites.").catch(() => {});
}

// ---------- uma rodada por vez ----------
if (existsSync(TRAVA) && Date.now() - statSync(TRAVA).mtimeMs < 3 * 3600e3) { console.log("rodada anterior ainda em andamento"); process.exit(0); }
writeFileSync(TRAVA, String(process.pid));
try {
  await rodada();
} catch (e: any) {
  await avisar(`erro inesperado: ${String(e?.stderr || e?.message || e).slice(0, 800)}`);
  if (existsSync(ANTERIOR) && !existsSync(SITE)) copyFileSync(ANTERIOR, SITE);
  process.exitCode = 1;
} finally {
  salvarMemo();
  rmSync(TRAVA, { force: true });
}

async function rodada() {
  // ---------- 1. o que mudou e o que está diferente? ----------
  const itensMenu = await menu();
  if (itensMenu.length < 3) return avisar(`não consegui ler o menu do Google Sites (${itensMenu.length} itens).`);
  const slugs = itensMenu.map((i) => i.slug);
  const antes = lerJson(DIGITAIS, {});
  const siteAntes = lerJson(SITE, { paginas: {} });
  const agora: Record<string, any> = { _menu: slugs.join("|") };
  const mudaram: string[] = [], diferentes: string[] = [];
  for (const s of slugs) {
    const d = await digital(s);
    if (d.erros) return avisar(`${d.erros} foto(s) da página "${s}" não responderam na checagem.`);
    agora[s] = `${d.estrutura}/${d.fotos}`;
    if (antes[s] !== agora[s]) { mudaram.push(s); continue; }
    if (completo || !siteAntes.paginas[s]) continue;
    // auditoria de ponta a ponta: o domínio mostra o que o Google publicou?
    const dif = await auditar(s, d, siteAntes);
    if (dif.length) { diferentes.push(s); log(`auditoria: ${s} está diferente do Google — ${dif.join(" | ")}`); }
  }
  const menuMudou = antes._menu !== agora._menu;
  const sairam = Object.keys(siteAntes.paginas).filter((s) => !slugs.includes(s));
  const extrair = completo ? slugs : [...new Set([...mudaram, ...diferentes, ...forcadas.filter((s) => slugs.includes(s)), ...slugs.filter((s) => !siteAntes.paginas[s]), ...(menuMudou ? ["início"] : [])])];
  await manterLoginCloudflare();
  if (!extrair.length && !sairam.length && !menuMudou) {
    console.log("tudo igual ao Google Sites");
    writeFileSync(join(DADOS, "ultima-checagem.txt"), hoje());
    rmSync(PERSISTENTES, { force: true });
    return normalizou();
  }
  if (mudaram.length || completo) log(completo ? "cópia completa" : `mudaram no Google: ${mudaram.join(", ")}${menuMudou ? " | menu mudou" : ""}`);

  // ---------- 2. copia, conferindo contra o Google publicado (o Google às vezes entrega versão antiga em cache) ----------
  if (existsSync(SITE)) copyFileSync(SITE, ANTERIOR);
  if (completo) rmSync(SITE, { force: true });
  let pendentes = [...extrair];
  const conferidas: Record<string, string> = {};
  for (let tentativa = 0; tentativa <= 2 && pendentes.length; tentativa++) {
    if (tentativa > 0) { log(`cópia veio diferente do Google publicado em: ${pendentes.join(", ")} — copiando de novo`); await Bun.sleep(90_000); }
    // nomes codificados: o bun no Windows corrompe acentos ao repassar argumentos (início → ininício)
    await $`node ${join(AQUI, "extrair.mjs")} ${pendentes.map(encodeURIComponent)}`.cwd(AQUI);
    const extraido = lerJson(SITE, { paginas: {} });
    const ainda: string[] = [];
    for (const s of pendentes) {
      const d = await digital(s);
      const g = resumoDoHtmlGoogle(d.html), e = resumoExtraido(extraido.paginas[s]);
      const dif = d.erros ? [`${d.erros} foto(s) sem resposta`] : await auditar(s, d, extraido, false); // fotos
      if (g.carrosseis !== e.carrosseis) dif.push(`carrosséis ${g.carrosseis} × ${e.carrosseis}`);
      if (g.botoes.join("|") !== e.botoes.join("|")) dif.push(`botões ${g.botoes.length} × ${e.botoes.length}`);
      if (dif.length) { ainda.push(s); console.log(`  ${s}: ${dif.join(" | ")}`); }
      else conferidas[s] = `${d.estrutura}/${d.fotos}`; // impressão digital da versão que acabou de ser conferida
    }
    pendentes = ainda;
  }
  const novo = lerJson(SITE, { paginas: {} });
  // página que não ficou certa volta para a versão anterior e é tentada na próxima rodada
  for (const s of pendentes) { if (siteAntes.paginas[s]) novo.paginas[s] = siteAntes.paginas[s]; else delete novo.paginas[s]; delete agora[s]; }
  for (const s of sairam) delete novo.paginas[s];
  novo.paginas = Object.fromEntries(slugs.filter((s) => novo.paginas[s]).map((s) => [s, novo.paginas[s]])); // ordem do menu
  writeFileSync(SITE, JSON.stringify(novo, null, 1));
  Object.assign(agora, conferidas);
  await $`bun ${join(AQUI, "imagens.ts")}`.cwd(AQUI);

  // ---------- 3. travas antes de publicar ----------
  const problemas: string[] = [...(novo.alertas || [])];
  const bNovo = blocos(novo), bAntes = blocos(siteAntes);
  for (const s of slugs) if (!bNovo[s] && !pendentes.includes(s)) problemas.push(`página sem conteúdo: ${s}`);
  if (soma(bAntes) && soma(bNovo) < soma(bAntes) * 0.7) problemas.push(`o site encolheu demais: ${soma(bAntes)} → ${soma(bNovo)} blocos`);
  for (const [s, n] of Object.entries(bAntes)) if (bNovo[s] !== undefined && bNovo[s] < n * 0.5) problemas.push(`${s} perdeu mais da metade dos blocos: ${n} → ${bNovo[s]}`);
  if (problemas.length) {
    if (existsSync(ANTERIOR)) copyFileSync(ANTERIOR, SITE); // volta os dados bons; tenta de novo na próxima rodada
    return avisar(problemas.map((p) => `- ${p}`).join("\n"));
  }

  // ---------- 4. gera o site ----------
  await $`bun ${join(AQUI, "gerar.ts")}`.cwd(AQUI);
  const usadas = new Set<string>();
  for (const arq of readdirSync(join(RAIZ, "dist"), { recursive: true }) as string[]) {
    if (!arq.endsWith(".html")) continue;
    for (const m of readFileSync(join(RAIZ, "dist", arq), "utf8").matchAll(/\/img\/([\w-]+\.webp)/g)) usadas.add(m[1]);
  }
  let removidas = 0;
  for (const f of readdirSync(join(RAIZ, "dist", "img"))) if (!usadas.has(f)) { rmSync(join(RAIZ, "dist", "img", f)); removidas++; }
  const atualizadas = extrair.filter((s) => !pendentes.includes(s));
  const resumo = `${atualizadas.join(", ") || "-"} (${Object.keys(novo.paginas).length} páginas, ${soma(bNovo)} blocos, ${usadas.size} arquivos de foto, ${removidas} antigos removidos)`;

  // ---------- 5. publica ----------
  if (semPublicar) return log(`gerado sem publicar: ${resumo}`);
  if (atualizadas.length || sairam.length || menuMudou) {
    const cfg = JSON.parse(readFileSync(join(RAIZ, "publicar.json"), "utf8"));
    if (cfg.destino !== "cloudflare") throw new Error(`destino de publicação desconhecido: ${cfg.destino}`);
    await $`npx --yes ${WRANGLER} pages deploy ${join(RAIZ, "dist")} --project-name=${cfg.projeto} --branch=main --commit-dirty=true`.cwd(AQUI);
    log(`publicado: ${resumo}`);
  }
  writeFileSync(DIGITAIS, JSON.stringify(agora, null, 1)); // páginas pendentes ficam sem impressão digital → tentadas de novo

  // ---------- 6. diferença que persiste vira e-mail ----------
  const persist: Record<string, number> = lerJson(PERSISTENTES, {});
  const ficaram = [...pendentes];
  const novoPersist: Record<string, number> = {};
  for (const s of ficaram) novoPersist[s] = (persist[s] || 0) + 1;
  writeFileSync(PERSISTENTES, JSON.stringify(novoPersist));
  const graves = Object.entries(novoPersist).filter(([, n]) => n >= 3).map(([s, n]) => `${s} (${n} rodadas seguidas)`);
  if (graves.length) return avisar(`páginas que continuam diferentes do Google mesmo recopiando: ${graves.join(", ")}`, true);
  if (!ficaram.length) await normalizou();
}

// o login do wrangler renova sozinho quando é usado; uma vez por dia garante que não expire em semanas sem mudança
async function manterLoginCloudflare() {
  if (existsSync(TOKEN_OK) && readFileSync(TOKEN_OK, "utf8") === hoje()) return;
  const r = await $`npx --yes ${WRANGLER} whoami`.cwd(AQUI).quiet().nothrow();
  if (r.exitCode !== 0 || !String(r.stdout).includes("logged in")) throw new Error("o login do Cloudflare expirou no servidor — refazer o login do wrangler do usuário robo (ver README, seção Servidor)");
  writeFileSync(TOKEN_OK, hoje());
}
