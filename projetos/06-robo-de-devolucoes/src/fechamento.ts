// Relatório quinzenal de trocas e devoluções — dias 1º e 16 de cada mês, automático (desde 06/10/2026).
//
//   bun fechamento.ts                                    gera o que já fechou e ainda não tem relatório (a tarefa diária roda isto)
//   bun fechamento.ts --periodo 2026-10-01 2026-10-15    um período específico (refaz mesmo que já exista)
//   bun fechamento.ts --mes 2026-10                      o mês cheio (refaz mesmo que já exista)
//   bun fechamento.ts --sem-email                        não manda e-mail
//
// Calendário: no dia 16 fecha a quinzena de 01 a 15; no dia 1º fecha a de 16 ao fim do mês anterior e o mês cheio
// (como o fechamento de agosto/2026). Se o PC estiver desligado no dia, gera no primeiro dia em que rodar.
//
// Para cada período:
//  1. Lê a aba DEVOLUCAO TROCAS pelo Web App: a do mês do período e as dos meses vizinhos (a equipe às vezes lança na
//     planilha do mês errado), sem contar duas vezes a linha que a virada de mês copiou para as duas.
//  2. Puxa as vendas próprias do período na SoftUp (scripts/gerar.ts do projeto de relatórios da SoftUp, em SOFTUP_MCP).
//  3. Roda o gerador oficial (scripts/analise_trocas_detalhado.ts, v2.1, no mesmo projeto), comparando com o relatório anterior
//     do mesmo tipo (quinzena com quinzena, mês com mês).
//  4. Salva na pasta ROBO_TROCAS_PASTA no padrão de nome de agosto/2026 e manda por
//     e-mail o resumo com o arquivo anexado.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import { enviarEmail, exportarAba, type Exportacao } from "../../../compartilhado/planilha.ts";
import { envSoftup } from "../../../compartilhado/softup-config.ts";

const PASTA = process.env.ROBO_TROCAS_PASTA ?? "./relatorios/trocas";
const PASTA_TRABALHO = join(PASTA, "Robo", "fechamento");
const SOFTUP = process.env.SOFTUP_MCP ?? "../softup-mcp"; // projeto de relatórios da SoftUp (gerar.ts e o gerador DETALHADO)
/** Primeiro período automático. Setembro/2026 foi gravado e gerado à mão em 14/10/2026. */
export const PISO = "2026-10-01";
const MESES = ["JANEIRO", "FEVEREIRO", "MARÇO", "ABRIL", "MAIO", "JUNHO", "JULHO", "AGOSTO", "SETEMBRO", "OUTUBRO", "NOVEMBRO", "DEZEMBRO"];

export interface Periodo { tipo: "quinzena" | "mes"; inicio: string; fim: string; rotulo: string; arquivo: string }

const dois = (n: number) => String(n).padStart(2, "0");
const ultimoDia = (ano: number, mes: number) => new Date(Date.UTC(ano, mes, 0)).getUTCDate();

/** Nomes iguais aos de agosto/2026: "Trocas Devolucoes - AGOSTO 01 a 15-2026 DETALHADO.xlsx". */
export function quinzena(ano: number, mes: number, parte: 1 | 2): Periodo {
  const [d1, d2] = parte === 1 ? [1, 15] : [16, ultimoDia(ano, mes)];
  const nome = `${MESES[mes - 1]} ${dois(d1)} a ${dois(d2)}-${ano}`; // o mesmo rótulo dos relatórios manuais de agosto
  return {
    tipo: "quinzena", inicio: `${ano}-${dois(mes)}-${dois(d1)}`, fim: `${ano}-${dois(mes)}-${dois(d2)}`,
    rotulo: nome, arquivo: `Trocas Devolucoes - ${nome} DETALHADO.xlsx`,
  };
}
/** "Trocas Devolucoes - AGOSTO 2026 DETALHADO.xlsx". */
export function mesCheio(ano: number, mes: number): Periodo {
  return {
    tipo: "mes", inicio: `${ano}-${dois(mes)}-01`, fim: `${ano}-${dois(mes)}-${dois(ultimoDia(ano, mes))}`,
    rotulo: `${MESES[mes - 1]} ${ano}`, arquivo: `Trocas Devolucoes - ${MESES[mes - 1]} ${ano} DETALHADO.xlsx`,
  };
}

/** Períodos já fechados em `hoje` (fecham no dia seguinte ao último dia), do piso em diante, na ordem em que saem. */
export function periodosFechados(hoje: string, piso = PISO): Periodo[] {
  const res: Periodo[] = [];
  let [a, m] = piso.split("-").map(Number);
  const [ha, hm] = hoje.split("-").map(Number);
  while (a < ha || (a === ha && m <= hm)) {
    for (const p of [quinzena(a, m, 1), quinzena(a, m, 2), mesCheio(a, m)]) if (p.inicio >= piso && p.fim < hoje) res.push(p);
    if (++m > 12) { m = 1; a++; }
  }
  return res;
}

/** Lê o nome de um relatório da pasta e devolve o período dele (ou null se não for um relatório DETALHADO). */
export function periodoDoArquivo(nome: string): Periodo | null {
  const q = nome.match(/^Trocas Devolucoes - ([A-ZÇ]+) (\d{2}) a (\d{2})-(\d{4}) DETALHADO\.xlsx$/i);
  if (q) {
    const mes = MESES.indexOf(q[1].toUpperCase()) + 1;
    if (mes > 0) return quinzena(+q[4], mes, q[2] === "01" ? 1 : 2);
  }
  const m = nome.match(/^Trocas Devolucoes - ([A-ZÇ]+) (\d{4}) DETALHADO\.xlsx$/i);
  if (m) {
    const mes = MESES.indexOf(m[1].toUpperCase()) + 1;
    if (mes > 0) return mesCheio(+m[2], mes);
  }
  return null;
}

/** O relatório anterior do mesmo tipo (para a aba "Evolução"): o de fim mais recente antes do início do período. */
export function anteriorDe(p: Periodo, arquivos: string[]): Periodo | null {
  return arquivos.map(periodoDoArquivo).filter((x): x is Periodo => !!x && x.tipo === p.tipo && x.fim < p.inicio)
    .sort((a, b) => b.fim.localeCompare(a.fim))[0] ?? null;
}

// ─── junção das abas ───
const RE = { data: /^data\s*(da\s*)?devolu/i, pedido: /^n\S{0,3}\s*(do\s*)?pedido/i, sku: /c[óo]digo|sku/i };
const normTitulo = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
const normValor = (s: string) => String(s ?? "").replace(/[\s.'"\-\/]/g, "").toUpperCase();
export function dataIso(s: string): string {
  const t = String(s ?? "").trim();
  let m = t.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}

/**
 * A aba que o gerador vai ler: TODAS as linhas da planilha do mês do período (o gerador filtra as datas, como no
 * fechamento manual) + as linhas DO PERÍODO lançadas nas planilhas vizinhas, desde que a mesma devolução
 * (data + pedido + SKU) não esteja na do mês. É o que resolve a linha que a virada copia para as duas abas.
 */
export function montarTrocas(exps: Exportacao[], p: Periodo): { topo: string[][]; cabecalho: string[]; linhas: string[][]; vizinhas: Record<string, number> } {
  const mesDoPeriodo = p.inicio.slice(0, 7);
  const principal = exps.find((e) => e.existe && e.mes === mesDoPeriodo);
  if (!principal) throw new Error(`a planilha de ${mesDoPeriodo} não foi encontrada no Drive`);
  // as linhas acima do cabeçalho vão junto para o arquivo ter a MESMA numeração da planilha (a aba "Faltou
  // preencher" do relatório aponta a linha para a equipe corrigir) — validação de 06/10/2026 com AGOSTO 01 a 15
  const topo = principal.grade && principal.linhaCabecalho ? principal.grade.slice(0, principal.linhaCabecalho - 1) : [];
  const col = (cab: string[], re: RegExp) => cab.findIndex((t) => re.test(String(t).trim()));
  const chave = (cab: string[], l: string[]) =>
    [dataIso(l[col(cab, RE.data)] ?? ""), normValor(l[col(cab, RE.pedido)] ?? ""), normValor(l[col(cab, RE.sku)] ?? "")].join("|");
  const noPeriodo = (cab: string[], l: string[]) => { const d = dataIso(l[col(cab, RE.data)] ?? ""); return d >= p.inicio && d <= p.fim; };
  const cab = principal.cabecalho;
  const vistas = new Set(principal.linhas.filter((l) => noPeriodo(cab, l)).map((l) => chave(cab, l)));
  const linhas = principal.linhas.map((l) => [...l]);
  const vizinhas: Record<string, number> = {};
  for (const e of exps) {
    if (!e.existe || e === principal) continue;
    // as colunas podem estar em outra ordem (o layout dessa aba já mudou): casa pelo título
    const mapa = cab.map((t) => e.cabecalho.findIndex((u) => normTitulo(u) === normTitulo(t)));
    for (const l of e.linhas) {
      if (!noPeriodo(e.cabecalho, l)) continue;
      const k = chave(e.cabecalho, l);
      if (vistas.has(k)) continue;
      vistas.add(k);
      linhas.push(mapa.map((i) => (i >= 0 ? l[i] : "")));
      vizinhas[e.mes] = (vizinhas[e.mes] ?? 0) + 1;
    }
  }
  return { topo, cabecalho: cab, linhas, vizinhas };
}

const mesVizinho = (mes: string, delta: number) => {
  const [a, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${dois(d.getUTCMonth() + 1)}`;
};

// ─── execução ───
async function rodar(cmd: string[], cwd: string) {
  // as chaves da SoftUp vão pelo ambiente: na VPS o projeto de relatórios não tem .env (compartilhado/softup-config.ts)
  const p = Bun.spawn(cmd, { cwd, env: { ...process.env, ...envSoftup() }, stdout: "pipe", stderr: "pipe" });
  const [saida, erro] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { codigo: await p.exited, saida: saida + erro };
}

function registrar(texto: string) {
  mkdirSync(PASTA_TRABALHO, { recursive: true });
  const quando = new Date().toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" });
  appendFileSync(join(PASTA_TRABALHO, "fechamento.log"), `${quando}  ${texto}\n`);
  console.log(texto);
}

async function gerarRelatorio(p: Periodo, comEmail: boolean) {
  mkdirSync(PASTA_TRABALHO, { recursive: true });
  const saida = join(PASTA, p.arquivo);

  // 1) aba de trocas (mês do período + vizinhos)
  const meses = [mesVizinho(p.inicio.slice(0, 7), -1), p.inicio.slice(0, 7), mesVizinho(p.inicio.slice(0, 7), 1)];
  const exps: Exportacao[] = [];
  for (const mes of meses) exps.push(await exportarAba(mes));
  const { topo, cabecalho, linhas, vizinhas } = montarTrocas(exps, p);
  const { default: ExcelJS } = await import(join(SOFTUP, "node_modules", "exceljs", "excel.js").replace(/\\/g, "/"));
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("DEVOLUCAO TROCAS");
  // linha a linha na posição exata (addRow de linha vazia não garante o lugar): numeração igual à da planilha
  [...topo, cabecalho, ...linhas].forEach((l, i) => l.forEach((v, j) => { if (v !== "") ws.getRow(i + 1).getCell(j + 1).value = v; }));
  const arqTrocas = join(PASTA_TRABALHO, `trocas_${p.inicio}_a_${p.fim}.xlsx`);
  await wb.xlsx.writeFile(arqTrocas);

  // 2) vendas do período (SoftUp)
  const v = await rodar(["node", "scripts/gerar.ts", p.inicio, p.fim], SOFTUP);
  const geradoVendas = join(SOFTUP, `analise_vendas_${p.inicio}_a_${p.fim}.xlsx`);
  if (v.codigo !== 0 || !existsSync(geradoVendas)) throw new Error(`vendas da SoftUp falharam: ${v.saida.trim().split("\n").slice(-3).join(" | ")}`);
  const arqVendas = join(PASTA_TRABALHO, basename(geradoVendas));
  renameSync(geradoVendas, arqVendas);

  // 3) gerador oficial DETALHADO v2.1
  const anterior = anteriorDe(p, readdirSync(PASTA));
  const args = ["node", "scripts/analise_trocas_detalhado.ts", "--trocas", arqTrocas, "--vendas", arqVendas,
    "--inicio", p.inicio, "--fim", p.fim, "--rotulo", p.rotulo, "--saida", saida];
  if (anterior) args.push("--anterior", join(PASTA, anterior.arquivo), "--rotuloAnterior", anterior.rotulo);
  const g = await rodar(args, SOFTUP);
  if (g.codigo !== 0 || !existsSync(saida)) throw new Error(`gerador DETALHADO falhou: ${g.saida.trim().split("\n").slice(-4).join(" | ")}`);

  // 4) resumo + e-mail com o arquivo
  const validacao = g.saida.split("=== VALIDAÇÃO ===")[1]?.split("Excel gerado:")[0]?.trim() ?? "";
  const taxa = validacao.match(/Taxa total: ([\d,.]+ ?%) vs limite ([\d,.]+ ?%)/);
  const estourou = /Taxa total:[^\n]*ESTOUROU/.test(validacao);
  const extras = Object.entries(vizinhas).map(([mes, n]) => `${n} linha(s) do período estavam na planilha de ${mes}`).join("; ");
  registrar(`OK ${p.rotulo}: ${taxa ? `${taxa[1]} (limite ${taxa[2]})` : "taxa não lida"} → ${saida}${extras ? ` · ${extras}` : ""}`);
  if (!comEmail) return;
  const corpo = [
    `Relatório de trocas e devoluções ${p.rotulo} (${p.inicio.split("-").reverse().join("/")} a ${p.fim.split("-").reverse().join("/")}).`,
    anterior ? `Comparado com ${anterior.rotulo}.` : "Sem relatório anterior do mesmo tipo para comparar.",
    "", validacao, "",
    ...(extras ? [`Observação: ${extras}; entraram na conta sem duplicar.`] : []),
    `O arquivo completo vai anexo e está salvo em ${saida}`,
  ].join("\n");
  const assunto = `Trocas e devoluções ${p.rotulo}: ${taxa ? `${taxa[1]}${estourou ? " — acima" : " — dentro"} do limite de ${taxa[2]}` : "relatório pronto"}`;
  await enviarEmail(assunto, corpo, [{
    nome: p.arquivo, tipo: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    base64: readFileSync(saida).toString("base64"),
  }]);
}

function argumentos() {
  const a = process.argv.slice(2);
  const valor = (n: string, k = 1) => { const i = a.indexOf(n); return i >= 0 ? a[i + k] : undefined; };
  const hoje = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  let pedidos: Periodo[] | null = null;
  if (valor("--mes")) { const [ano, mes] = valor("--mes")!.split("-").map(Number); pedidos = [mesCheio(ano, mes)]; }
  if (valor("--periodo")) {
    const [ini, fim] = [valor("--periodo")!, valor("--periodo", 2)!];
    const [ano, mes, dia] = ini.split("-").map(Number);
    const q = quinzena(ano, mes, dia <= 15 ? 1 : 2);
    pedidos = [q.inicio === ini && q.fim === fim ? q : { ...q, inicio: ini, fim, rotulo: `${ini} a ${fim}`, arquivo: `Trocas Devolucoes - ${ini} a ${fim} DETALHADO.xlsx` }];
  }
  return { hoje, pedidos, comEmail: !a.includes("--sem-email") };
}

async function main() {
  const { hoje, pedidos, comEmail } = argumentos();
  // automático: só o que já fechou e ainda não tem arquivo na pasta; pedido à mão: refaz
  const fila = pedidos ?? periodosFechados(hoje).filter((p) => !existsSync(join(PASTA, p.arquivo)));
  if (!fila.length) { console.log(`Nenhum relatório de trocas pendente em ${hoje}.`); return; }
  let falhas = 0;
  for (const p of fila) {
    try {
      console.log(`Gerando ${p.rotulo} (${p.inicio} a ${p.fim})...`);
      await gerarRelatorio(p, comEmail);
    } catch (e) {
      falhas++;
      registrar(`FALHOU ${p.rotulo}: ${(e as Error).message}`);
      if (comEmail) {
        await enviarEmail(`Relatório de trocas ${p.rotulo} FALHOU`,
          `O relatório quinzenal de trocas e devoluções ${p.rotulo} não foi gerado:\n\n${(e as Error).message}\n\n` +
          `A próxima rodada diária tenta de novo. Para gerar à mão: bun fechamento.ts (pasta do robô).`)
          .catch((e2) => console.error("E-mail de falha também não saiu:", e2.message));
      }
    }
  }
  if (falhas) process.exit(1);
}

if (import.meta.main) await main();
