// checagens.ts — o que a varredura aponta em cada anúncio, além do preço (que vem do mapa de promoções):
//   STATUS        parado com estoque, bloqueado pelo canal, em análise/curadoria
//   ESTOQUE       vende sem ter (canal com estoque, planilha zerada) · tem e não vende (planilha com estoque, anúncio parado ou zerado)
//   FORA DE LINHA referência/cor fora da planilha, na lista de fora de linha ou em linha branca, e ainda à venda
//   SKU           anúncio sem SKU ou com SKU que não diz referência e cor
//   FALTA         referência e cor com estoque na planilha e sem nenhum anúncio na conta
//
// As referências, cores e códigos de fornecedor abaixo são fictícios (no original são os da operação).
import type { Variacao } from "./anuncios.ts";
import type { LinhaEstoque } from "./planilha.ts";
import { linhaDaPlanilha, FORA_DE_LINHA, alvoDoSku, converterSku } from "../../../compartilhado/regra-preco.ts";

export type Achado = {
  checagem: string; tipo: string; canal: string; conta: string; anuncio: string; titulo: string;
  refCor: string; variacoes: number; tamanhos: string; estoqueCanal: number | null; estoquePlanilha: number | null; detalhe: string;
};

// estoque virtual (produção sob encomenda, ex.: uma linha com 996 no canal): não é estoque de verdade
const VIRTUAL = 900;
// o que não vai para a conta por decisão (propriedade intelectual, "não vai")
const NAO_VAI: Record<string, string[]> = { "Mercado Livre": ["1009"], TikTok: [] };
// SKU de fornecedor e acessório: não estão na planilha de estoque, não entram em fora de linha nem em falta
const FORNECEDOR = /(^|-)(FXA|FXB|FXC|FXD|FXE|FXF|FXG)(-|$)|^FXB|^FXF|CINTO|MOUSEPAD|PALMILHA|^FXH/i;
// linhas com preço fixo, fora da planilha por natureza (chinelos, linha R, acessórios)
const FIXOS = /^(CH\d*|R\d+|1010|LINHAX|LINHAY|PUFF|TAM|EPI)$/;
// cores tiradas dos canais por decisão, que a planilha ainda lista
const TIRADAS = (chave: string) => /^(1011\|BEGE|1012\|CINZA|1013\|AVELA|1014\|)/.test(chave);
// obrigatório nos canais: só linha cinza (COMUM) e amarela (LANÇAMENTO); verde e azul se decide por canal
const OBRIGATORIA = (status: string) => status === "COMUM" || status === "LANÇAMENTO";

const partes = (sku: string) => converterSku(sku).toUpperCase().split("-").filter(Boolean);
const tamDe = (sku: string) => { const p = partes(sku); const t = p[p.length - 1] ?? ""; return /^\d+(\/\d+)?$/.test(t) ? t : ""; };
const refCorDe = (sku: string) => { const p = partes(sku); return (tamDe(sku) ? p.slice(0, -1) : p).join("-") || "(sem SKU)"; };

/** Agrupa variações por anúncio + referência/cor, numa linha de achado. */
function agrupar(checagem: string, tipo: string, vs: { v: Variacao; plan?: number | null }[], detalhe: (vs: Variacao[]) => string): Achado[] {
  const g = new Map<string, { v: Variacao; plan?: number | null }[]>();
  for (const x of vs) { const k = `${x.v.canal}|${x.v.conta}|${x.v.anuncio}|${refCorDe(x.v.sku)}`; (g.get(k) ?? g.set(k, []).get(k)!).push(x); }
  return [...g.values()].map((xs) => {
    const v = xs[0].v;
    const soma = (f: (x: typeof xs[number]) => number | null | undefined) => xs.some((x) => f(x) != null) ? xs.reduce((t, x) => t + (f(x) ?? 0), 0) : null;
    return {
      checagem, tipo, canal: v.canal, conta: v.conta, anuncio: v.anuncio, titulo: v.titulo, refCor: refCorDe(v.sku), variacoes: xs.length,
      tamanhos: xs.map((x) => tamDe(x.v.sku)).filter(Boolean).sort((a, b) => parseInt(a) - parseInt(b)).join(" "),
      estoqueCanal: soma((x) => x.v.estoque), estoquePlanilha: soma((x) => x.plan), detalhe: detalhe(xs.map((x) => x.v)),
    };
  });
}

export function checar(variacoes: Variacao[], estoque: Map<string, LinhaEstoque> | null): Achado[] {
  const achados: Achado[] = [];
  const refsDaPlanilha = new Set([...(estoque?.keys() ?? [])].map((k) => k.split("|")[0]));
  const daPlanilha = (v: Variacao) => {
    const chave = linhaDaPlanilha(converterSku(v.sku));
    const linha = chave ? estoque?.get(chave) : undefined;
    const tam = tamDe(v.sku).split("/").pop()!; // conjugado 38/39: o estoque fica no número maior
    return { chave, linha, qtd: linha && tam in linha.tamanhos ? linha.tamanhos[tam] : null };
  };

  // ---------- STATUS ----------
  // por canal: o "inactive" do ML é do ML; o da Dafiti é nosso (desligado por nós)
  const BLOQUEIO: Record<string, string> = {
    "Mercado Livre|under_review": "em análise no ML", "Mercado Livre|inactive": "inativo pelo ML",
    "TikTok|PLATFORM_DEACTIVATED": "desativado pelo TikTok", "TikTok|FREEZE": "congelado pelo TikTok",
    "TikTok|FAILED": "reprovado na auditoria do TikTok", "TikTok|PENDING": "em auditoria no TikTok",
    "Shopee|BANNED": "banido pela Shopee", "Shopee|REVIEWING": "em análise na Shopee",
  };
  const bloqueio = (v: Variacao) => BLOQUEIO[`${v.canal}|${v.status}`];
  const doCanal = variacoes.filter(bloqueio);
  achados.push(...agrupar("STATUS", "bloqueado ou em análise pelo canal", doCanal.map((v) => ({ v, plan: daPlanilha(v).qtd })), (vs) => `${bloqueio(vs[0])}${vs[0].detalhe ? ` (${vs[0].detalhe})` : ""}`));
  // Dafiti: recusado na curadoria, ou produto novo ainda não aprovado (fora da busca). O "pending" de produto antigo é a
  // troca de preço sendo analisada, e a versão aprovada continua à venda: não é problema.
  const curadoria = variacoes.filter((v) => v.canal === "Dafiti" && v.status === "active" && !v.ativo);
  achados.push(...agrupar("STATUS", "Dafiti: recusado ou produto novo em curadoria (fora da busca)", curadoria.map((v) => ({ v, plan: daPlanilha(v).qtd })),
    (vs) => vs[0].detalhe === "rejected" ? "recusado na curadoria: ver o motivo no Seller Center" : `produto novo (criado em ${new Date(vs[0].criado!).toLocaleDateString("pt-BR")}) aguardando a curadoria`));
  // parado por nós (pausado, desativado, deslistado, inativo) com estoque na planilha: venda perdida
  const paradoComEstoque = variacoes.filter((v) => !v.ativo && !bloqueio(v) && !curadoria.includes(v))
    .map((v) => ({ v, d: daPlanilha(v) }))
    .filter(({ v, d }) => (d.qtd ?? 0) > 0 && d.linha && OBRIGATORIA(d.linha.status) && !TIRADAS(d.chave!) && !FORA_DE_LINHA.has(partes(v.sku)[0] ?? ""));
  achados.push(...agrupar("STATUS", "parado com estoque na planilha", paradoComEstoque.map(({ v, d }) => ({ v, plan: d.qtd })), (vs) => `status ${vs[0].status}${vs[0].detalhe ? ` (${vs[0].detalhe})` : ""}`));

  // ---------- ESTOQUE × ANÚNCIO (só variações à venda e com linha na planilha) ----------
  const aVenda = variacoes.filter((v) => v.ativo).map((v) => ({ v, d: daPlanilha(v) })).filter(({ d }) => d.qtd != null);
  const semTer = aVenda.filter(({ v, d }) => (v.estoque ?? 0) > 0 && (v.estoque ?? 0) < VIRTUAL && d.qtd === 0);
  achados.push(...agrupar("ESTOQUE", "vende sem ter (canal com estoque, planilha zerada)", semTer.map(({ v, d }) => ({ v, plan: d.qtd })), () => "risco de venda sem produto: zerar no canal ou conferir a planilha"));
  const naoVende = aVenda.filter(({ v, d }) => v.estoque === 0 && (d.qtd ?? 0) > 0);
  achados.push(...agrupar("ESTOQUE", "tem e não vende (planilha com estoque, canal zerado)", naoVende.map(({ v, d }) => ({ v, plan: d.qtd })), () => "estoque não chegou ao canal: conferir a integração"));

  // ---------- FORA DE LINHA À VENDA ----------
  const fora = variacoes.filter((v) => v.ativo && !FORNECEDOR.test(v.sku)).map((v) => {
    // SKU digitado com a letra O no lugar do zero
    const p = partes(v.sku); const ref = p[0] === "1O15" ? "1015" : p[0] ?? ""; const d = daPlanilha(v);
    // preço decidido fora da planilha (referências de preço fixo, fornecedor X, chinelos): não é fora de linha
    const a = v.sku.trim() ? alvoDoSku(converterSku(v.sku), v.titulo) : { erro: "sem SKU" };
    const decidido = "preco" in a && !/Preço Site|BLACK/.test(a.origem);
    let motivo = "";
    if (FORA_DE_LINHA.has(ref)) motivo = "referência na lista de fora de linha";
    else if (d.chave && TIRADAS(d.chave)) motivo = "cor tirada dos canais por decisão";
    else if (d.linha && /FORA/.test(d.linha.status)) motivo = `linha branca na planilha (${d.linha.nome})`;
    else if (decidido) motivo = "";
    else if (!d.chave && refsDaPlanilha.has(ref)) motivo = "cor fora da planilha (a referência existe com outras cores)";
    else if (!d.chave && !FIXOS.test(ref) && ["MAS", "FEM", "A", "FXT", "FXTWN"].includes(p[1] ?? "") && estoque) motivo = "referência fora da planilha";
    return { v, motivo, plan: d.qtd };
  }).filter((x) => x.motivo);
  for (const [motivo, xs] of Map.groupBy(fora, (x) => x.motivo)) achados.push(...agrupar("FORA DE LINHA", motivo, xs, () => "pela regra, fora da planilha = fora de linha: confirmar e tirar do ar"));

  // ---------- SKU ----------
  const skuRuim = variacoes.filter((v) => v.ativo && (!v.sku.trim() || /^\d+(-\d+)?$/.test(v.sku.trim())));
  achados.push(...agrupar("SKU", "anúncio sem SKU ou com SKU sem referência e cor", skuRuim.map((v) => ({ v })), (vs) => (vs[0].sku ? `SKU "${vs[0].sku}"` : "sem SKU") + ": a regra de preço e o estoque não se aplicam"));

  // ---------- FALTA ANUNCIAR (linha com estoque na planilha e nenhuma variação na conta) ----------
  if (estoque) {
    const contas = [...new Set(variacoes.map((v) => `${v.canal}|${v.conta}`))];
    const temNaConta = new Map<string, Set<string>>();
    for (const v of variacoes) { const c = linhaDaPlanilha(converterSku(v.sku)); if (c) (temNaConta.get(`${v.canal}|${v.conta}`) ?? temNaConta.set(`${v.canal}|${v.conta}`, new Set()).get(`${v.canal}|${v.conta}`)!).add(c); }
    for (const cc of contas) {
      const [canal, conta] = cc.split("|");
      if (canal === "TikTok" && conta === "A2") continue; // loja só de sandálias
      for (const l of estoque.values()) {
        const ref = l.chave.split("|")[0];
        if (l.total <= 0 || !OBRIGATORIA(l.status) || FORA_DE_LINHA.has(ref) || TIRADAS(l.chave) || temNaConta.get(cc)?.has(l.chave) || NAO_VAI[canal]?.includes(ref)) continue;
        achados.push({ checagem: "FALTA ANUNCIAR", tipo: "com estoque na planilha e sem anúncio na conta", canal, conta, anuncio: "", titulo: l.nome, refCor: l.chave.replace("|", " "), variacoes: 0, tamanhos: Object.entries(l.tamanhos).filter(([, q]) => q > 0).map(([t]) => t).join(" "), estoqueCanal: null, estoquePlanilha: l.total, detalhe: l.status });
      }
    }
  }
  return achados;
}
