// REGRA DE ANTES DE 01/12/2026, CONGELADA — o conteúdo real fica fora deste portfólio.
//
// No sistema real este arquivo guarda as regras de preço que valiam antes da tabela única (BLACK + 30 até outubro,
// PREÇO BLACK em novembro), copiadas das duas cópias antigas no dia da troca, com os preços fixos de cada época. O motor
// (motor.ts) chama daqui sozinho quando a data pedida é anterior a `valeDesde`: é o que mantém igual a análise de venda
// antiga (prejuízo de um mês passado, resumo do dono de um dia passado). Não se mexe nele.
//
// Como ele é só uma lista de preços reais congelados, aqui fica a mesma assinatura respondendo que a regra não está incluída.

type Preco = { site: number; black: number | null; nome: string; natal?: number | null; obs?: string | null };
type Alvo = { preco: number; origem: string } | { erro: string };

const FORA: Alvo = { erro: "regra anterior à tabela única: não incluída no portfólio" };

/** A regra de todos os canais menos o ML, como era antes da tabela única. */
export function historicoOutros(_tab: Record<string, Preco>) {
  return (_sku: string, _titulo: string, _quando: number): Alvo => FORA;
}

/** A regra do Mercado Livre, como era antes da tabela única: por SKU e por anúncio. */
export function historicoML(_tab: Record<string, Preco>) {
  return {
    alvoDoSku: (_sku: string, _quando: number): Alvo => FORA,
    alvoDoItem: (_it: any, _quando: number): Alvo => FORA,
  };
}
