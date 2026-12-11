// externo.ts — o que este projeto usa de outros módulos do sistema real e não está em compartilhado/.
// Trazido sem mudança de lógica, de dois lugares:
//   - robô de ADS do Mercado Livre: hojeSP, somarDias, fimDoMes, periodos e conectarComRetry
//   - robô de varredura (planilha de estoque): estoquePorLinha
import { conectar, type Conexao } from "../../../compartilhado/canais/mercadolivre.ts";
import type { PlanilhaEstoque } from "../../../compartilhado/planilha.ts";

// ───────────────────────── robô de ADS do ML ─────────────────────────
const TZ = "America/Sao_Paulo";

export const hojeSP = (agora = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(agora); // AAAA-MM-DD
export function somarDias(iso: string, n: number) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const fimDoMes = (mes: string) => { const [a, m] = mes.split("-").map(Number); return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10); };

export interface Periodo { mes: string; de: string; ate: string }

/** O que regravar hoje: o mês de ontem (do dia 1 até ontem) e, nos dias 2 e 3, o mês anterior inteiro.
 *  No dia 1 o "mês de ontem" já é o mês anterior inteiro. */
export function periodos(hoje: string, mesForcado?: string): Periodo[] {
  const ontem = somarDias(hoje, -1);
  if (mesForcado) {
    if (mesForcado > ontem.slice(0, 7)) throw new Error(`--mes ${mesForcado}: o mês ainda não tem dia fechado (ontem foi ${ontem}).`);
    return [{ mes: mesForcado, de: `${mesForcado}-01`, ate: mesForcado === ontem.slice(0, 7) ? ontem : fimDoMes(mesForcado) }];
  }
  const atual: Periodo = { mes: ontem.slice(0, 7), de: `${ontem.slice(0, 7)}-01`, ate: ontem };
  const dia = +hoje.slice(8, 10);
  if (dia === 2 || dia === 3) {
    const anterior = somarDias(atual.de, -1).slice(0, 7);
    return [{ mes: anterior, de: `${anterior}-01`, ate: fimDoMes(anterior) }, atual];
  }
  return [atual];
}

// Às vezes duas tarefas disparam juntas e as duas tentam renovar o token de uso único da conta: a que perde falha antes
// de gravar. Esperar e conectar de novo relê o arquivo de token, que a outra já renovou.
export async function conectarComRetry(conta: string): Promise<Conexao> {
  try { return await conectar(conta); }
  catch (e) {
    console.warn(`${conta}: falha ao conectar (${(e as Error).message}); tentando de novo em 30 s.`);
    await Bun.sleep(30_000);
    return await conectar(conta);
  }
}

// ───────────────────────── planilha de estoque (robô de varredura) ─────────────────────────
// legenda da planilha (cor do fundo da coluna A); a linha branca é fora de linha
const STATUS: Record<string, string> = {
  "#ffff00": "LANÇAMENTO", "#00ff00": "PROMOÇÃO", "#00ffff": "LIQUIDA", "#d9d9d9": "COMUM", "#cccccc": "COMUM", "#ffffff": "FORA (linha branca)",
};
const norm = (s: string) => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export type LinhaEstoque = { chave: string; nome: string; status: string; tamanhos: Record<string, number>; total: number };

/** Estoque por linha da planilha, com a mesma chave da tabela de preços (REF|COR); a 1ª linha com a chave vale. */
export function estoquePorLinha(p: PlanilhaEstoque): Map<string, LinhaEstoque> {
  const mapa = new Map<string, LinhaEstoque>();
  for (const [aba, { valores, fundosA }] of Object.entries(p.abas)) {
    const cab = valores[1] ?? [];
    const colTam = cab.map((v, i) => [v, i] as const).filter(([v]) => typeof v === "number" && v >= 30 && v <= 50);
    for (let r = 2; r < valores.length; r++) {
      const modelo = valores[r][0];
      if (typeof modelo !== "string") continue;
      const m = modelo.trim().match(/^\s*([A-Z]?\d+)\s*-?\s*(.*)/);
      // cor não tem número: "1005 E 1006" e "1001 Branca - 200.00" são linhas de resumo/anotação, não modelo
      if (!m || /\d{2,}/.test(m[2])) continue;
      const chave = `${m[1]}|${norm(m[2])}`;
      if (mapa.has(chave)) continue;
      const tamanhos: Record<string, number> = {};
      for (const [t, i] of colTam) tamanhos[String(t)] = Number(valores[r][i]) || 0;
      mapa.set(chave, {
        chave, nome: `${aba}: ${modelo.trim()}`, status: STATUS[String(fundosA[r] ?? "").toLowerCase()] ?? `cor ${fundosA[r]}`,
        tamanhos, total: Object.values(tamanhos).reduce((a, b) => a + b, 0),
      });
    }
  }
  return mapa;
}
