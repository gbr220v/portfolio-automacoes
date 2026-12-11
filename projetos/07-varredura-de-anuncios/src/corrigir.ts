// corrigir.ts — preço e promoção: roda o mapa (promocoes-mapa) e, onde há o que corrigir pela regra, o script de
// cada canal com --aplicar. Só regra fechada (decisão de 13/10/2026: "Corrige a regra, relata o resto"):
//   TikTok   promocoes.ts --aplicar                         (sobe e desce; a loja A2 com a margem dela)
//   Shopee   black.ts --todas --aplicar                     (sobe e desce)
//   Dafiti   NÃO corrige desde 16/10/2026: o preço de lá vai pela planilha mensal do PromoTools (só relata)
//   ML       promocoes.ts --aplicar (quem está sem promoção) + alinhar.ts (acima/abaixo, dentro do DE de hoje)
//            O DE nunca sobe sozinho: subir DE é decisão de negócio, e o ML recusa quando a regra passa do cheio antigo.
// TRAVAS: sem a planilha atualizada nesta rodada, não corrige nada; conta com mudança grande demais (mais de 25% das
// variações E mais de 100) fica só no relatório, porque o mais provável é erro na planilha.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Linha } from "../../../compartilhado/regra-preco.ts";

// raiz onde ficam os robôs de cada canal (promocoes-mapa, tiktok-shop, shopee, mercadolivre...): eles são chamados
// como processos separados, cada um com o seu --aplicar e o seu log
const RAIZ = process.env.RAIZ_ROBOS ?? join(import.meta.dir, "..", "..");
const MAPA = join(RAIZ, "promocoes-mapa");
const BUN = process.execPath;

export type Rodada = { canal: string; conta: string; candidatas: number; total: number; acao: "corrigido" | "bloqueado" | "nada a corrigir" | "erro"; detalhe: string };

/** Roda o mapa de promoções inteiro e devolve as linhas (o JSON que ele grava em promocoes-mapa\dados). */
export async function rodarMapa(log: (s: string) => void, pastaLog: string, nome: string): Promise<{ linhas: Linha[]; erros: string[]; excel: string }> {
  mkdirSync(join(MAPA, "dados"), { recursive: true }); // máquina nova (VPS, 04/12/2026): a pasta ainda não existe na 1ª rodada
  const antes = new Set(readdirSync(join(MAPA, "dados")));
  const r = Bun.spawnSync([BUN, "mapa.ts"], { cwd: MAPA, env: process.env });
  const saida = r.stdout.toString() + r.stderr.toString();
  writeFileSync(join(pastaLog, `${nome}.txt`), saida);
  const novo = readdirSync(join(MAPA, "dados")).filter((f) => /^mapa-.*\.json$/.test(f) && !antes.has(f)).sort().pop();
  if (r.exitCode !== 0 || !novo) throw new Error(`mapa de promoções falhou (saída em ${nome}.txt): ${saida.trim().split(/\r?\n/).slice(-2).join(" ")}`);
  const j = JSON.parse(readFileSync(join(MAPA, "dados", novo), "utf-8"));
  log(`Mapa de promoções (${nome}): ${j.linhas.length} variações${j.erros?.length ? `, erros: ${j.erros.join("; ")}` : ""}`);
  return { linhas: j.linhas, erros: j.erros ?? [], excel: saida.match(/Excel: (.*\.xlsx)/)?.[1]?.trim() ?? "" };
}

// esperando decisão (não se corrige sozinho até decidir): palmilha, com preço diferente no ML e nos outros canais
const PENDENTE_DECISAO = (l: Linha) => /palmilha/i.test(`${l.sku} ${l.titulo}`);
// regra >= cheio não cabe como promoção (precisa subir o DE, decisão de negócio): ex. linha R da loja A2
const CANDIDATA = (l: Linha) => l.alvo != null && l.alvo < l.cheio - 0.005 && !PENDENTE_DECISAO(l) && (
  l.situacao === "ACIMA DA REGRA" || l.situacao === "SEM PROMOÇÃO" ||
  (l.situacao === "ABAIXO DA REGRA" && l.canal !== "Dafiti"));

/** No ML, o alinhar só vale onde a regra cabe no DE de hoje: 5% a 80% de desconto e abaixo do cheio (crível). */
function listaAlinharML(linhas: Linha[], conta: string) {
  const porAnuncio = new Map<string, Linha>();
  for (const l of linhas) if (l.canal === "Mercado Livre" && l.conta === conta && (l.situacao === "ACIMA DA REGRA" || l.situacao === "ABAIXO DA REGRA") && CANDIDATA(l)) porAnuncio.set(l.anuncio, l);
  return [...porAnuncio.values()].filter((l) => l.alvo! <= l.cheio * 0.95 && l.alvo! >= l.cheio * 0.2).map((l) => `${l.anuncio}=${l.alvo}`);
}

async function rodar(cmd: string[], cwd: string, arquivo: string) {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: process.env });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  await p.exited;
  writeFileSync(arquivo, out + err);
  return { ok: p.exitCode === 0, saida: out + err };
}
const contar = (s: string, re: RegExp) => (s.match(re) ?? []).length;

export async function corrigir(linhas: Linha[], log: (s: string) => void, pastaLog: string): Promise<Rodada[]> {
  const rodadas: Rodada[] = [];
  const contas = Map.groupBy(linhas, (l) => `${l.canal}|${l.conta}`);
  const tarefas: Promise<void>[] = [];
  for (const [chave, ls] of contas) {
    const [canal, conta] = chave.split("|");
    const candidatas = ls.filter(CANDIDATA).length;
    const rod: Rodada = { canal, conta, candidatas, total: ls.length, acao: "nada a corrigir", detalhe: "" };
    rodadas.push(rod);
    if (!candidatas) continue;
    // Dafiti: o preço vai pela planilha mensal do PromoTools, não pela API (decisão de 16/10/2026). Baixar a promoção
    // própria toda semana também puxa para baixo o piso dos 60 dias e tira espaço de desconto na campanha.
    // Fica só no relatório.
    if (canal === "Dafiti") {
      rod.acao = "bloqueado";
      rod.detalhe = `${candidatas} variações fora da regra: o preço da Dafiti vai pela planilha do PromoTools (não corrige pela API)`;
      continue;
    }
    if (candidatas > 100 && candidatas > ls.length * 0.25) {
      rod.acao = "bloqueado";
      rod.detalhe = `${candidatas} de ${ls.length} variações mudariam de preço (${Math.round((candidatas / ls.length) * 100)}%): grande demais para fazer sozinho. Conferir a planilha de estoque antes.`;
      continue;
    }
    const arq = (s: string) => join(pastaLog, `corrigir-${canal.replace(/ /g, "")}-${conta}${s}.txt`);
    // tudo em paralelo: cada conta tem credencial e limite próprios
    tarefas.push((async () => {
      try {
        if (canal === "TikTok") {
          const r = await rodar([BUN, "promocoes.ts", conta, "--aplicar"], join(RAIZ, "tiktok-shop"), arq(""));
          rod.detalhe = `${contar(r.saida, /\| conferido/g)} anúncios conferidos${contar(r.saida, /CONFERIR/g) ? `, ${contar(r.saida, /CONFERIR/g)} para conferir` : ""}`;
          rod.acao = r.ok ? "corrigido" : "erro";
        } else if (canal === "Shopee") {
          const r = await rodar([BUN, "black.ts", conta, "--todas", "--aplicar"], join(RAIZ, "shopee"), arq(""));
          rod.detalhe = `${contar(r.saida, / \| regra \| /g)} anúncios aplicados, ${contar(r.saida, /ERRO/g)} com erro`;
          rod.acao = r.ok ? "corrigido" : "erro";
        } else if (canal === "Dafiti") {
          const r = await rodar([BUN, "scripts/dafiti_black.ts", conta, "--todas", "--cheio-fornecedor-x", "--aplicar"], join(RAIZ, "cadastro-bling", "programa"), arq(""));
          rod.detalhe = r.saida.match(/Baixados e conferidos: .*/)?.[0] ?? "ver log";
          rod.acao = r.ok ? "corrigido" : "erro";
        } else if (canal === "Mercado Livre") {
          const r1 = await rodar([BUN, "promocoes.ts", conta, "--aplicar"], join(RAIZ, "mercadolivre"), arq("-sem-promocao"));
          const lista = listaAlinharML(linhas, conta);
          let feitos = 0, falhas = 0;
          if (lista.length) {
            // em lotes paralelos: cada anúncio leva ~40 s (o ML demora a liberar depois de sair da promoção)
            const n = Math.min(4, lista.length);
            const lotes = Array.from({ length: n }, (_, i) => lista.filter((_, k) => k % n === i));
            const res = await Promise.all(lotes.map((l, i) => {
              const f = join(pastaLog, `alinhar-${conta}-${i}.txt`);
              writeFileSync(f, l.join("\n"));
              return rodar([BUN, "alinhar.ts", conta, `@${f}`, "--aplicar"], join(RAIZ, "mercadolivre"), arq(`-alinhar-${i}`));
            }));
            for (const r of res) { feitos += contar(r.saida, /\| conferido/g); falhas += contar(r.saida, /FALHOU|anúncio pulado/g); }
          }
          const sem = r1.saida.match(/Aplicadas e conferidas: (\d+) de (\d+)/);
          rod.detalhe = `sem promoção: ${sem ? `${sem[1]} de ${sem[2]} aplicadas` : "nada a aplicar"}; alinhados ${feitos} de ${lista.length}${falhas ? `, ${falhas} devolvidos ao preço anterior` : ""}`;
          rod.acao = r1.ok ? "corrigido" : "erro";
        }
      } catch (e: any) {
        rod.acao = "erro";
        rod.detalhe = String(e.message ?? e).slice(0, 200);
      }
      log(`${canal} ${conta}: ${rod.acao} — ${rod.detalhe}`);
    })());
  }
  await Promise.all(tarefas);
  return rodadas;
}
