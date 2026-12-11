// varredura.ts — varredura semanal de TODOS os anúncios em todos os canais com API (13/10/2026).
// Roda toda segunda às 7h30 na VPS (varredura.timer, desde 10/12/2026; antes era uma tarefa agendada no Windows).
//
//   bun varredura.ts                  rodada completa (corrige preço pela regra e manda o e-mail)
//   bun varredura.ts --sem-corrigir   só relatório, não mexe em nada
//   bun varredura.ts --sem-email      não manda o e-mail (o Excel sai igual)
//
// Etapas:
//   1. planilha de estoque pelo Web App (ação `estoque`) -> tabela de preços (precos.py) e estoque por tamanho
//   2. mapa de promoções (promocoes-mapa) -> corrige preço/promoção pela regra, com travas (corrigir.ts) -> mapa de novo
//   3. todos os anúncios, em qualquer status, com o estoque de cada variação (anuncios.ts)
//   4. checagens: status, estoque × anúncio, fora de linha à venda, SKU quebrado, falta anunciar (checagens.ts)
//   5. Excel na pasta de saída e e-mail com o resumo e o Excel (Web App, ação `email`)
// Canais: Mercado Livre A/B, TikTok A/B/C/A2, Shopee A/B/C, Dafiti A/C. Netshoes, Magalu e Amazon não
// têm API conectada.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atualizarPlanilha, estoquePorLinha } from "./planilha.ts";
import { rodarMapa, corrigir, type Rodada } from "./corrigir.ts";
import { lerAnuncios } from "./anuncios.ts";
import { checar } from "./checagens.ts";
import { gerarExcel, textoEmail, corrigidas, type Resultado } from "./relatorio.ts";
import { enviarEmail } from "../../../compartilhado/planilha.ts";

const PASTA = process.env.PASTA_SAIDA ?? join("saida", "varredura");
const CACHE_PLANILHA = join(process.env.DADOS_PRECOS ?? "./dados", "estoque-planilha.json");
const semCorrigir = Bun.argv.includes("--sem-corrigir");
const semEmail = Bun.argv.includes("--sem-email");

const inicio = new Date();
const carimbo = `${inicio.toISOString().slice(0, 10)}_${String(inicio.getHours()).padStart(2, "0")}${String(inicio.getMinutes()).padStart(2, "0")}`;
const pastaLog = join(PASTA, "logs", carimbo);
mkdirSync(pastaLog, { recursive: true });
const registro: string[] = [];
const log = (s: string) => {
  const l = `[${((Date.now() - inicio.getTime()) / 60000).toFixed(1).padStart(5)} min] ${s}`;
  console.log(l);
  registro.push(l);
  writeFileSync(join(pastaLog, "varredura.txt"), registro.join("\r\n"));
};

async function main() {
  // 1. planilha
  const pl = await atualizarPlanilha(log);
  let planilhaTxt = "";
  let estoque = null;
  if (pl.ok) {
    estoque = estoquePorLinha(pl.planilha);
    planilhaTxt = `"${pl.planilha.planilha}", alterada em ${new Date(pl.planilha.atualizada).toLocaleString("pt-BR")} (lida agora; tabela de preços atualizada)`;
  } else {
    log(`Planilha de estoque NÃO atualizou: ${pl.motivo}`);
    // o estoque da última leitura ainda serve para as checagens (com a data dela); o preço não se corrige
    if (existsSync(CACHE_PLANILHA)) {
      const velha = JSON.parse(readFileSync(CACHE_PLANILHA, "utf-8"));
      estoque = estoquePorLinha(velha);
      planilhaTxt = `NÃO atualizou (${pl.motivo}); estoque da leitura de ${new Date(velha.atualizada).toLocaleString("pt-BR")}`;
    } else planilhaTxt = `NÃO atualizou (${pl.motivo}); sem estoque para cruzar`;
  }

  // 2. preço e promoção
  const antes = await rodarMapa(log, pastaLog, "mapa-antes");
  let depois = antes;
  let rodadas: Rodada[] = [];
  const motivoSemCorrecao = semCorrigir ? "rodada pedida só como relatório (--sem-corrigir)" : !pl.ok ? `a planilha de estoque não atualizou (${pl.motivo}), e corrigir com a tabela velha pode desfazer preço certo` : "";
  if (!motivoSemCorrecao) {
    rodadas = await corrigir(antes.linhas, log, pastaLog);
    if (rodadas.some((r) => r.acao === "corrigido")) depois = await rodarMapa(log, pastaLog, "mapa-depois");
  }

  // 3 e 4. anúncios, status e estoque
  const { variacoes, erros } = await lerAnuncios(log);
  writeFileSync(join(pastaLog, "anuncios.json"), JSON.stringify(variacoes));
  const achados = checar(variacoes, estoque);
  writeFileSync(join(pastaLog, "achados.json"), JSON.stringify(achados, null, 1));
  log(`Checagens: ${achados.length} achados (${[...Map.groupBy(achados, (a) => a.checagem)].map(([k, v]) => `${k} ${v.length}`).join(", ")})`);

  // 5. relatório
  const r: Resultado = {
    inicio, fim: new Date(), planilha: planilhaTxt, corrigiu: !motivoSemCorrecao, motivoSemCorrecao, rodadas,
    antes: antes.linhas, depois: depois.linhas, variacoes, achados, erros: [...new Set([...antes.erros, ...depois.erros, ...erros])], excelMapa: depois.excel,
  };
  const caminho = join(PASTA, `varredura-${carimbo}.xlsx`);
  await gerarExcel(r, caminho);
  const corpo = textoEmail(r, caminho);
  writeFileSync(join(pastaLog, "resumo.txt"), corpo);
  log(`Excel: ${caminho}`);
  if (!semEmail) {
    const assunto = `Varredura semanal de anúncios ${inicio.toLocaleDateString("pt-BR")}: ${corrigidas(r).length} preços corrigidos, ${achados.filter((a) => a.checagem !== "FALTA ANUNCIAR").length} pontos para ver`;
    await enviarEmail(assunto, corpo, [{ nome: `varredura-${carimbo}.xlsx`, tipo: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", base64: Buffer.from(readFileSync(caminho)).toString("base64") }]);
    log("E-mail enviado.");
  }
  console.log("\n" + corpo);
}

main().catch(async (e) => {
  const msg = String(e?.stack ?? e);
  log(`FALHOU: ${msg}`);
  if (!semEmail) await enviarEmail(`Varredura semanal de anúncios ${inicio.toLocaleDateString("pt-BR")}: FALHOU`, `A varredura parou com erro:\n\n${msg}\n\nLog em ${pastaLog}`).catch(() => {});
  process.exit(1);
});
