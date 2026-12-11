// TABELA ÚNICA DE PREÇOS: o preço de venda final de um SKU nos marketplaces (pedido do dono em 01/12/2026).
//
// Um motor só, no lugar das duas cópias da regra. LIGADO em 02/12/2026: os dois módulos de promoções que tinham a regra
// copiada (o do TikTok, que quase todos os canais importam, e o do Mercado Livre) só repassam o que sai daqui (neste
// portfólio: tiktok.ts e compartilhado/regra-preco.ts). Os preços fixos ficam em regras.json (dado, não código; aqui vai
// o regras.exemplo.json); o Preço Site e o preço de Natal vêm da planilha de estoque (precos.json, gerado por um script
// Python a partir da planilha).
//
// A regra (de 01/12/2026 em diante), nesta ordem:
//   1. linha da planilha com Preço Site -> no período de Natal o preço de Natal da linha (menos as "só site"); senão o Preço Site
//   2. sem linha na planilha -> preço fixo do regras.json (referência, fornecedor, chinelos)
//   3. fora de linha, sem cor ou sem preço -> erro (vai para a lista; nenhum script aplica nada)
// As regras de antes (BLACK + 30, PREÇO BLACK) acabaram em 30/11/2026: ficam congeladas em historico.ts e só respondem
// quando a data pedida é anterior a 01/12/2026 (análise de venda antiga). Na troca, um script de prova comparou o que os
// scripts recebiam das duas cópias antigas com o que recebem agora, em todos os SKUs dos canais.
//
// Só no Mercado Livre (canal "ML"): o SKU-pai sem cor (REF-LINHA) vale se todas as cores tiverem o mesmo preço, e o
// anúncio pode ter preço próprio (fixoPorAnuncioML).
import { join } from "node:path";
import { historicoML, historicoOutros } from "./historico.ts";

export type Canal = "ML" | "OUTROS";
export type Preco = { site: number; black: number | null; nome: string; natal?: number | null; obs?: string | null };
export type Alvo = { preco: number; origem: string } | { erro: string };
type Escopo = { canais?: Canal[] };

// em produção: regras.json, com os preços reais (fora do portfólio)
const REGRAS = process.env.TABELA_PRECOS_REGRAS ?? join(import.meta.dir, "regras.exemplo.json");
const R = JSON.parse(await Bun.file(REGRAS).text());
const PLANILHA = process.env.TABELA_PRECOS_PLANILHA ?? join(import.meta.dir, "dados", "precos.json");
export const tab: Record<string, Preco> = JSON.parse(await Bun.file(PLANILHA).text());

const norm = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const vale = (x: Escopo, canal: Canal) => !x.canais?.length || x.canais.includes(canal);
const temSite = (v: Preco | undefined): v is Preco => !!v && typeof v.site === "number" && v.site > 1;

// REGRA_DATA=2026-12-25 (variável de ambiente) faz a regra calcular como se fosse esse dia (simular uma virada antes)
export const hoje = () => (process.env.REGRA_DATA ? Date.parse(`${process.env.REGRA_DATA}T12:00:00-03:00`) : Date.now());
// Esta regra vale de 01/12/2026 em diante. Quem pergunta o preço de uma data anterior (análise de venda antiga) recebe a
// regra daquele tempo, congelada em historico.ts.
export const VALE_DESDE = Date.parse(`${R.valeDesde}T00:00:00-03:00`);
let antesOutros: ReturnType<typeof historicoOutros> | undefined;
let antesML: ReturnType<typeof historicoML> | undefined;
export const NATAL_INICIO = Date.parse(`${R.natal.de}T00:00:00-03:00`);
export const NATAL_FIM = Date.parse(`${R.natal.ate}T00:00:00-03:00`);
export const mesDoNatal = (quando = hoje()) => quando >= NATAL_INICIO && quando < NATAL_FIM;
/** Preço de Natal da linha da planilha (null = sem Natal, linha "só site" ou fora do período). */
export function natalDaLinha(v: Preco | undefined, quando = hoje()): number | null {
  if (!v || !mesDoNatal(quando) || !(typeof v.natal === "number" && v.natal > 1)) return null;
  return /SITE/.test(norm(v.obs ?? "")) ? null : v.natal;
}

export const FORA_DE_LINHA = new Set<string>(R.foraDeLinha);
export const FIXO_LINHA: Record<string, number> = Object.fromEntries(R.fixoPorLinha.map((x: any) => [x.linha, x.preco]));
const LINHAS = new Set<string>(R.linhasDoSku);
const COR: Record<string, string> = R.cores;
const COR_POR_REF: Record<string, string> = R.corPorReferencia;
const FIXO_REF = R.fixoPorReferencia as ({ ref: string; preco: number } & Escopo)[];
const FIXO_COR = R.fixoPorCor as ({ cor: string; preco: number } & Escopo)[];
const UMA_COR = R.soUmaCorContinua as { ref: string; cores: string[] }[];
const FIXO_MLB: Record<string, number> = Object.fromEntries(R.fixoPorAnuncioML.map((x: any) => [x.id, x.preco]));

// ───────────── leitura do SKU ─────────────
// SKU do Bling (REF-LINHA-COR-TAM), antigo da loja C (REF-COR-TAM) ou sem tamanho (1001-MAS-PTO).
const partes = (sku: string) => String(sku ?? "").toUpperCase().split("-").filter(Boolean);
const refDe = (p: string[]) => (p[0] === "O07" ? "007" : p[0] ?? "");
function corDe(p: string[]): string {
  const fim = /^\d+(\/\d+)?$/.test(p[p.length - 1] ?? "") ? -1 : undefined; // o tamanho (37, 34/35) é o último pedaço
  return norm((LINHAS.has(p[1]) ? p.slice(2, fim) : p.slice(1, fim)).join(""));
}
const candidatas = (ref: string, cor: string) => [COR_POR_REF[`${ref}|${cor}`], cor, COR[cor]];

/** Linha da planilha de estoque do SKU (chave "REF|COR" do precos.json). null = cor ou referência sem linha. */
export function linhaDaPlanilha(sku: string): string | null {
  const p = partes(sku);
  const ref = refDe(p);
  if (!ref) return null;
  const cor = corDe(p);
  for (const c of candidatas(ref, cor)) if (c && tab[`${ref}|${c}`]) return `${ref}|${c}`;
  return null;
}

const umaCor = (ref: string, cor: string): Alvo | null => {
  const r = UMA_COR.find((x) => x.ref === ref);
  return r && !r.cores.includes(cor) ? { erro: `${ref} ${cor} fora de linha (só o Preto continua)` } : null;
};
const daLinha = (v: Preco, quando: number): Alvo => {
  const natal = natalDaLinha(v, quando);
  return natal ? { preco: natal, origem: `${v.nome} | Presentes de Natal (01 a 31/12)` } : { preco: v.site, origem: `${v.nome} | Preço Site (de 01/12/2026 em diante)` };
};

/** O preço de venda final do SKU. `titulo` só serve para a palmilha (anúncio sem referência no SKU). */
export function alvo(sku: string, o: { canal?: Canal; titulo?: string; quando?: number } = {}): Alvo {
  const canal = o.canal ?? "OUTROS", quando = o.quando ?? hoje();
  if (quando < VALE_DESDE) return canal === "ML" ? (antesML ??= historicoML(tab)).alvoDoSku(sku, quando) : (antesOutros ??= historicoOutros(tab))(sku, o.titulo as string, quando);
  const pt = R.palmilhaPeloTitulo;
  if (vale(pt, canal) && /^palmilha/i.test(o.titulo ?? "")) return { preco: pt.preco, origem: "palmilha (preço pelo título do anúncio)" };
  const p = partes(sku);
  const ref = refDe(p);
  const pai = canal === "ML" && p.length <= 2; // SKU-pai do ML: REF-LINHA, sem cor

  // 1. a planilha manda
  if (ref && !FORA_DE_LINHA.has(ref)) {
    if (pai) {
      const linhas = Object.entries(tab).filter(([k, v]) => k.startsWith(`${ref}|`) && temSite(v))
        .map(([, v]) => ({ preco: natalDaLinha(v, quando) ?? v.site, natal: natalDaLinha(v, quando) != null }));
      const precos = new Set(linhas.map((l) => l.preco));
      if (precos.size === 1) return { preco: [...precos][0], origem: `${ref} (todas as cores) | ${linhas.every((l) => l.natal) ? "Presentes de Natal (01 a 31/12)" : "Preço Site (de 01/12/2026 em diante)"}` };
      if (precos.size > 1) return { erro: `${sku}: SKU-pai e as cores têm preço diferente (Preço Site/Natal)` };
    } else {
      const l = linhaDaPlanilha(sku);
      const v = l ? tab[l] : undefined;
      if (l && temSite(v)) return umaCor(ref, l.split("|")[1]) ?? daLinha(v, quando);
    }
  }

  // 2. sem linha na planilha: os fixos
  const fixo = FIXO_REF.find((x) => x.ref === ref && vale(x, canal));
  if (fixo) return { preco: fixo.preco, origem: "preço fixo" };
  const fornecedor = FIXO_REF.find((x) => x.ref === `${p[0]}-${p[1]}` && vale(x, canal));
  if (fornecedor) return { preco: fornecedor.preco, origem: canal === "ML" ? "preço fixo" : "preço fixo (fornecedor)" };
  for (const c of R.chinelos) if (c.refComeca ? ref.startsWith(c.refComeca) : new RegExp(c.refRegex).test(ref)) return { preco: c.preco, origem: c.origem };

  // 3. o que fica de fora
  if (FORA_DE_LINHA.has(ref)) return { erro: `${ref} fora de linha` };
  if (pai) return { erro: `${sku}: SKU-pai e as cores têm preços diferentes` };
  const cor = corDe(p);
  const semPreco: Alvo = { erro: canal === "ML" ? `${sku} sem preço no estoque` : `${ref} ${cor}: sem preço no estoque` };
  if (!cor) return canal === "ML" ? semPreco : { erro: `${sku}: sem cor no SKU` };
  const fora = umaCor(ref, cor);
  if (fora) return fora;
  const daCor = FIXO_COR.find((x) => x.cor === `${ref}|${cor}` && vale(x, canal));
  if (daCor) return { preco: daCor.preco, origem: canal === "ML" ? `${ref} ${cor} | cor nova, preço fixo` : "preço decidido à mão" };
  if (linhaDaPlanilha(sku)) return { erro: `${ref} ${cor}: a linha da planilha está sem Preço Site` };
  return semPreco;
}

/** A regra de todos os canais menos o ML (mesma assinatura da cópia antiga, a do módulo de promoções do TikTok). */
export const alvoDoSku = (sku: string, titulo = "", quando = hoje()): Alvo => alvo(sku, { canal: "OUTROS", titulo, quando });
/** A regra do Mercado Livre por SKU (mesma assinatura da cópia antiga, a do módulo de promoções do ML). */
export const alvoDoSkuML = (sku: string, quando = hoje()): Alvo => alvo(sku, { canal: "ML", quando });

/** Preço alvo do anúncio do ML: todas as variações têm que dar o mesmo preço. `it` = { id, sku, vars: [{ sku }], titulo, cor }. */
export function alvoDoItem(it: any, quando = hoje()): Alvo {
  if (quando < VALE_DESDE) return (antesML ??= historicoML(tab)).alvoDoItem(it, quando);
  if (FIXO_MLB[it.id]) return { preco: FIXO_MLB[it.id], origem: "preço fixo do anúncio" };
  // com variações, vale o SKU de cada variação (o do anúncio é o SKU-pai, sem cor)
  const daVariacao = (it.vars ?? []).map((v: any) => v.sku).filter(Boolean) as string[];
  let skus = daVariacao.length ? daVariacao : ([it.sku].filter(Boolean) as string[]);
  if (!skus.length && /cl[aá]ssico/i.test(it.titulo ?? "")) skus = [`1005-MAS-${it.cor ?? ""}-0`]; // Clássico = 1005 (anúncio antigo sem SKU)
  if (!skus.length) return { erro: "anúncio sem SKU" };
  const alvos = skus.map((s) => alvoDoSkuML(s, quando));
  const erro = alvos.find((a) => "erro" in a);
  if (erro) return erro;
  const precos = new Set(alvos.map((a: any) => a.preco));
  if (precos.size > 1) return { erro: `cores com preços diferentes (${[...precos].join(" / ")})` };
  return alvos[0];
}
