// Fala com o Web App "Robô Devoluções" (Apps Script), que é quem lê e grava na planilha do mês.
// URL e segredo ficam em <CREDENCIAIS>/Robo Devolucoes.txt (linhas "URL=..." e "SEGREDO=...").
// Para o preview antes do Web App existir, a aba também pode ser lida de um .xlsx exportado (lerAbaXlsx).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Tipos do plano do robô de devoluções (no original vinham do plano.ts dele), trazidos para cá para o cliente
// não depender de outro projeto.
export interface LinhaAba {
  mes: string; // AAAA-MM
  linha: number;
  pedido: string;
  sku: string;
  dataVenda: string;
  motivo: string;
  detalhes: string;
  valorNF: string;
  devolucaoEmitida: string;
}
export interface Campos {
  data?: string; dataVenda?: string; canal?: string; conta?: string; pedido?: string; cliente?: string;
  qtd?: number; sku?: string; motivo?: string; tipo?: string; detalhes?: string; valorNF?: number; devolucaoEmitida?: string;
}
export interface Nova { mes: string; nota: number; campos: Campos }
export interface Preencher { mes: string; linha: number; pedido: string; nota: number; campos: Campos }

// (ROBO_DEVOLUCOES_CRED só existe para o teste ponta a ponta apontar para um Web App simulado)
export const CREDENCIAL = process.env.ROBO_DEVOLUCOES_CRED ?? join(process.env.CREDENCIAIS ?? "./credenciais", "Robo Devolucoes.txt");

function lerCredencial() {
  if (!existsSync(CREDENCIAL)) return null;
  const kv = Object.fromEntries(
    readFileSync(CREDENCIAL, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")).trim().toUpperCase(), l.slice(l.indexOf("=") + 1).trim()]),
  );
  return kv.URL && kv.SEGREDO ? { url: kv.URL, segredo: kv.SEGREDO } : null;
}
export const webAppConfigurado = () => lerCredencial() !== null;

async function chamar<T>(acao: string, dados: object): Promise<T> {
  const cred = lerCredencial();
  if (!cred) throw new Error(`Web App não configurado: falta URL ou SEGREDO em ${CREDENCIAL}`);
  // O Apps Script responde o POST com 302 para script.googleusercontent.com, e a resposta tem que ser buscada
  // com GET. O fetch do bun segue o 302 repetindo o POST, e o Google devolve 404 (visto em 03/10/2026):
  // por isso o redirecionamento é seguido à mão.
  //
  // O Google às vezes devolve uma página de erro (404) DEPOIS de o script ter executado (03/10/2026: a 1ª
  // gravação entrou, a resposta veio com erro, a 2ª tentativa gravou de novo e duplicou 15 linhas). Por isso cada
  // chamada leva um `id` que se repete nas tentativas: o Web App devolve a resposta guardada em vez de executar de novo.
  //
  // A resposta se perde no próprio Google (06/10/2026, as 3 tentativas da rodada das 10h): o endereço da resposta
  // (script.googleusercontent.com/macros/echo) às vezes demora uns 12 s e redireciona de volta para o Web App, que
  // mostra a página de status ("Robô Devoluções: ativo.") ou "Página não encontrada". O script já executou: basta
  // repetir. Por isso o GET da resposta não segue redirecionamento (perdeu = tenta de novo) e há 6 tentativas.
  const ESPERAS_S = [5, 10, 20, 30, 60];
  const id = crypto.randomUUID();
  for (let tentativa = 1; ; tentativa++) {
    const inicio = Date.now();
    let etapa = "POST";
    try {
      const post = await fetch(cred.url, {
        method: "POST", headers: { "Content-Type": "application/json" }, redirect: "manual",
        body: JSON.stringify({ segredo: cred.segredo, acao, id, ...dados }), signal: AbortSignal.timeout(360_000),
      });
      const destino = post.headers.get("location");
      etapa = destino ? "GET da resposta" : "POST";
      const r = destino ? await fetch(destino, { redirect: "manual", signal: AbortSignal.timeout(120_000) }) : post;
      const segundos = Math.round((Date.now() - inicio) / 1000);
      if (r.status >= 300 && r.status < 400) throw new Error(`o Google perdeu a resposta (redirecionou de volta, ${segundos} s)`);
      const texto = await r.text();
      let json: any;
      try { json = JSON.parse(texto); } catch {
        const titulo = texto.match(/<title>([^<]*)<\/title>/i)?.[1] ?? texto.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 120);
        throw new Error(`resposta não é JSON (HTTP ${r.status} no ${etapa}, ${segundos} s): ${titulo}`);
      }
      if (!json.ok) {
        const erro = new Error(json.erro ?? "erro sem mensagem");
        // configuração errada não se resolve tentando de novo
        if (/segredo|ação desconhecida/i.test(erro.message)) (erro as any).definitivo = true;
        throw erro;
      }
      if (tentativa > 1) console.warn(`Web App (${acao}): deu certo na tentativa ${tentativa}.`);
      return json as T;
    } catch (e) {
      console.warn(`Web App (${acao}), tentativa ${tentativa}: ${(e as Error).message}`);
      if ((e as any).definitivo || tentativa > ESPERAS_S.length) throw new Error(`Web App (${acao}), ${tentativa} tentativa(s): ${(e as Error).message}`);
      await Bun.sleep(ESPERAS_S[tentativa - 1] * 1000);
    }
  }
}

export interface Leitura { mes: string; existe: boolean; linhas: LinhaAba[]; listaMotivos: string[] }
export const lerAba = (meses: string[]) => chamar<{ meses: Leitura[] }>("ler", { meses });

export interface ResultadoGravacao { mes: string; gravadas: number; repetidas?: number; preenchidas: number; linhaInicial: number; avisos: string[] }
export const gravar = (mes: string, novas: Nova[], preencher: Preencher[]) =>
  chamar<ResultadoGravacao>("gravar", { mes, novas, preencher });

export const gravarACaminho = (mes: string, cabecalho: string[], linhas: (string | number)[][]) =>
  chamar<{ linhas: number }>("acaminho", { mes, cabecalho, linhas });

export interface Anexo { nome: string; tipo: string; base64: string }
// `para` (opcional): destinatário próprio; o Web App antigo ignora e manda para o EMAIL_AVISO (a resposta não traz `para`)
export const enviarEmail = (assunto: string, corpo: string, anexos: Anexo[] = [], para?: string) =>
  chamar<{ anexos?: number; para?: string }>("email", { assunto, corpo, ...(anexos.length ? { anexos } : {}), ...(para ? { para } : {}) });

/** A aba DEVOLUCAO TROCAS inteira, como texto da tela (para o relatório quinzenal). */
export interface Exportacao {
  mes: string; existe: boolean; planilha?: string;
  linhaCabecalho?: number; grade?: string[][]; // desde a v6: a aba desde a linha 1, com as vazias no lugar
  cabecalho: string[]; linhas: string[][];
}
export const exportarAba = (mes: string) => chamar<Exportacao>("exportar", { mes });

/** ADS do Mercado Livre (aba GASTOS ADS MKTP) — usado pelo robô de ADS do ML (ads-ml/robo.ts). */
export interface DiaAdsMl { data: string; invest: number; qtd: number; vendas: number }
export interface ResultadoAdsMl {
  mes: string; existe: boolean; planilha?: string; blocos?: string[];
  gravados: number; alterados: number; exemplos: string[]; avisos: string[];
}
export const gravarAdsMl = (mes: string, contas: Record<string, DiaAdsMl[]>) =>
  chamar<ResultadoAdsMl>("adsml", { mes, contas });

/** Vendas FULL do Mercado Livre (aba CANAIS) — usado pelo robô do FULL (full-ml/robo.ts). Grava do dia 1 até
 *  `ate` (zero no dia que não vier); `simular` devolve o que mudaria sem gravar. */
export interface DiaFullMl { data: string; qtd: number; valor: number }
export interface ResultadoFullMl {
  mes: string; existe: boolean; simulado: boolean; planilha?: string; blocos?: string[];
  gravados: number; alterados: number; exemplos: string[]; avisos: string[];
}
export const gravarFullMl = (mes: string, ate: string, contas: Record<string, DiaFullMl[]>, simular = false) =>
  chamar<ResultadoFullMl>("fullml", { mes, ate, contas, simular });

/** TikTok por loja (aba CANAIS) — usado pelo robô tiktok-canais/robo.ts. `colunas` = título da
 *  coluna → dias; mesmas regras do FULL do ML (dia 1 até `ate`, zero no dia que não vier, coluna ausente intacta). */
export const gravarTikTok = (mes: string, ate: string, colunas: Record<string, DiaFullMl[]>, simular = false) =>
  chamar<ResultadoFullMl>("tiktok", { mes, ate, colunas, simular });

/** Score Marketplaces (17/11/2026) — usado pelo robô das notas das lojas (score/robo.ts). Cria a aba quinzenal "DD-MM"
 *  com a grade (só se ela ainda não existir; aba existente não é tocada). Precisa do Web App com a ação "scoreaba". */
export interface ResultadoAbaScore { criada: boolean; existe: boolean; simulada?: boolean; nome: string; linhas?: number; colunas?: number }
// `equivalentes`: outros nomes que já contam como a aba do ciclo (ex.: "17-11" feita à mão cobre o ciclo "16-11")
export const criarAbaScore = (nome: string, grade: string[][], simular = false, equivalentes: string[] = []) =>
  chamar<ResultadoAbaScore>("scoreaba", { nome, grade, ...(simular ? { simular: true } : {}), ...(equivalentes.length ? { equivalentes } : {}) });
export interface ResultadoColunasTikTok {
  mes: string; existe: boolean; simulado: boolean; planilha?: string; criadas: string[]; jaExistiam: string[];
  totaisDia?: string; blocos?: string[]; avisos: string[];
}
/** Cria colunas TIKTOK novas logo depois de outra (e refaz o TOTAL/DIA para somá-las). Coluna que já existe fica. */
export const criarColunasTikTok = (mes: string, colunas: { titulo: string; depoisDe: string }[], simular = false) =>
  chamar<ResultadoColunasTikTok>("tiktokcolunas", { mes, colunas, simular });

/** Só a formatação padrão da aba (a gravação já faz isso; serve para o dia em que não há nada a gravar). */
export const padronizar = (mes: string) => chamar<{ linhas: number }>("padronizar", { mes });

// Planilha de estoque (ESTOQUE - 2026) para a varredura semanal de anúncios (varredura/): valores das abas
// MASCULINO e FEMININO e a cor de fundo da coluna A (status da linha). Só leitura.
export interface AbaEstoque { valores: any[][]; fundosA: string[] }
export interface PlanilhaEstoque { planilha: string; atualizada: string; abas: Record<string, AbaEstoque> }
export const lerEstoque = () => chamar<PlanilhaEstoque>("estoque", {});

// ─── leitura de um .xlsx exportado (só para preview) — mesmas regras de cabeçalho do Web App ───
const COLUNAS: Record<string, RegExp> = {
  data: /^data\s*(da\s*)?devolu/i, dataVenda: /^data\s*da\s*venda/i, pedido: /^n\S{0,3}\s*(do\s*)?pedido/i,
  sku: /c[óo]digo|sku/i, motivo: /^motivo/i, detalhes: /^detalhes/i, valorNF: /^valor\s*nf/i, devolucaoEmitida: /devolu\S*\s*emitida/i,
};
export async function lerAbaXlsx(caminho: string, mes: string): Promise<LinhaAba[]> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(caminho);
  const ws = wb.worksheets.find((w: any) => /devolu/i.test(w.name) && /troca/i.test(w.name));
  if (!ws) throw new Error(`${caminho}: sem aba DEVOLUCAO TROCAS`);
  const texto = (v: any): string => {
    if (v === null || v === undefined) return "";
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (typeof v === "object") {
      if (v.richText) return v.richText.map((r: any) => r.text).join("");
      if (v.text !== undefined) return texto(v.text);
      if (v.result !== undefined) return texto(v.result);
      return ""; // célula com erro (#VALUE!) ou fórmula sem resultado
    }
    return String(v);
  };
  let cab = 0;
  const col: Record<string, number> = {};
  for (let r = 1; r <= 10 && !cab; r++) {
    const row = ws.getRow(r);
    const achadas: Record<string, number> = {};
    row.eachCell((c: any, i: number) => {
      for (const [k, re] of Object.entries(COLUNAS)) if (!(k in achadas) && re.test(texto(c.value).trim())) achadas[k] = i;
    });
    if (achadas.pedido && achadas.motivo && achadas.sku) { cab = r; Object.assign(col, achadas); }
  }
  if (!cab) throw new Error(`${caminho}: cabeçalho da aba não encontrado`);
  const linhas: LinhaAba[] = [];
  for (let r = cab + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const v = (k: string) => (col[k] ? texto(row.getCell(col[k]).value).trim() : "");
    if (!v("pedido") && !v("sku")) continue;
    linhas.push({ mes, linha: r, pedido: v("pedido"), sku: v("sku"), dataVenda: v("dataVenda"), motivo: v("motivo"), detalhes: v("detalhes"), valorNF: v("valorNF"), devolucaoEmitida: v("devolucaoEmitida") });
  }
  return linhas;
}
