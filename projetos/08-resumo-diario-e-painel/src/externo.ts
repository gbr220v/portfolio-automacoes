// externo.ts — o contrato das funções de outros módulos da operação que este projeto usa e que não fazem parte dele.
// Aqui ficam só as assinaturas (e os tipos que o código usa); a implementação fica no módulo indicado em cada bloco.
import type { Database } from "bun:sqlite";

const naoIncluido = (modulo: string): never => {
  throw new Error(`implementado em ${modulo}, fora deste projeto do portfólio`);
};

// ───────── cliente da API de vendas da SoftUp (o ERP) — softup-mcp/src/api.ts ─────────
export interface ItemVenda {
  ProdutoReferencia?: string; // SKU inteiro, ex.: "1002-FEM-PTO-36"
  PDVItemQuantidade?: string | number; // ex.: "1.000"
  ProdutoDescricao?: string;
  PDVItemValorVenda?: string | number;
  [k: string]: unknown;
}
export interface Venda {
  PDVNumero?: number;
  PDVCodInterno?: string; // canal / devolução (ex.: "ML", "Shopee", "Loja", "DEV DAFITI")
  PDVTotalGeral?: string | number;
  PDVTotalProdutos?: string | number;
  Itens?: ItemVenda[];
  _empresaId?: string; // injetado pelo orquestrador: qual login/CNPJ vendeu
  [k: string]: unknown;
}
/** Vendas (com itens) de um período, paginadas de 50 em 50; autenticação pela chave do login no corpo da requisição. */
export function consultarVendasItens(
  baseUrl: string, chave: string, dataInicio: string, dataFim: string, opts: { timeoutMs?: number; maxPaginas?: number } = {},
): Promise<Venda[]> {
  return naoIncluido("softup-mcp/src/api.ts");
}

// ───────── sistema de precificação: vendas com prejuízo — precificacao/prejuizo.ts ─────────
export type Causa = "gratis" | "ads" | "abaixo" | "naoCobre";
export interface Perda {
  canal: string; conta: string; produto: string; causa: Causa; pares: number; perda: number;
  vendidoA: number; tabela: number | null; adsPorPar: number; empata: number | null;
}
export interface Prejuizo { dia: string; conferidas: number; paresSemCusto: number; pares: number; perda: number; grupos: Perda[]; avisos: string[] }
/** As vendas pagas do dia em que o depósito do canal não cobre custo do par + imposto + ADS, agrupadas pela causa. */
export function prejuizoDoDia(dia: string): Prejuizo { return naoIncluido("precificacao/prejuizo.ts"); }
/** As linhas desse bloco no resumo do Telegram. */
export function linhasDoResumo(p: Prejuizo, titulo: string, limite = 6): string[] { return naoIncluido("precificacao/prejuizo.ts"); }

// ───────── sistema de precificação: margem por venda — precificacao/margem.ts e precificacao/base.ts ─────────
export interface Filtro { de: string; ate: string; canal?: string; conta?: string }
export interface LinhaMargem {
  canal: string; conta: string; modalidade: string; pedido: string; dia: string; status: string; sku: string; titulo: string;
  anuncio: string; quantidade: number; bruto: number; taxas: number; descontoLoja: number; comissao: number; tarifa: number;
  frete: number; outras: number; repasse: number; liquidado: boolean;
  custo: number | null; imposto: number; ads: number; margem: number | null;
}
/** Linhas do período com custo, imposto, ADS e margem (taxa real de cada pedido, lida na API de cada canal). */
export function linhasComMargem(f: Filtro): LinhaMargem[] { return naoIncluido("precificacao/margem.ts"); }
/** Gasto de ADS de anúncios que não venderam no período. */
export function adsSemVenda(f: Filtro): { canal: string; conta: string; anuncio: string; mes: string; custo: number }[] { return naoIncluido("precificacao/margem.ts"); }
/** A base SQLite da precificação (tabela `itens` com a coluna `atualizado`). */
export const db = new Proxy({}, { get: () => naoIncluido("precificacao/base.ts") }) as Database;

// ───────── sistema de precificação: custos da conta (mensalidade, multa, estúdio...) — precificacao/custos-conta.ts ─────────
export interface CustoConta { canal: string; conta: string; mes: string; tipo: string; nome: string; valor: number; lancamentos: number }
/** Tipos de custo que aparecem na tela mas ficam fora do total. */
export const FORA_DO_TOTAL = new Set<string>();
export function custosDaConta(mes: string): { linhas: CustoConta[]; total: number; aParte: number; atualizado: string } { return naoIncluido("precificacao/custos-conta.ts"); }

// ───────── vigia de envio da Amazon (SP-API) — amazon/vigia-envio.ts ─────────
export type EmRisco = { id: string; enviarAte: string; dias: number; falta: string; itens: string[] };
export type Risco = { vencidos: EmRisco[]; hoje: EmRisco[]; amanha: EmRisco[] };
/** Pedidos da Amazon com o prazo de envio vencido, vencendo hoje ou amanhã e ainda sem postagem. */
export function emRisco(agora = new Date()): Promise<Risco> { return naoIncluido("amazon/vigia-envio.ts"); }
/** As linhas do bloco no resumo; lista vazia quando não há pedido vencido. */
export function linhasResumo(r: Risco, agora = new Date()): string[] { return naoIncluido("amazon/vigia-envio.ts"); }
