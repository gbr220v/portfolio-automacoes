// regra-preco.ts — a regra de preço de todos os canais, para os outros projetos do portfólio.
//
// Só reexporta. A regra mora no projeto 03 (projetos/03-precificacao-e-margem/src/tabela-precos/):
//   motor.ts   a tabela única de preços (planilha -> preços fixos do regras.json -> erro)
//   mapa.ts    SKU antigo -> SKU novo, referência/cor/tamanho e a situação de cada variação no mapa de promoções
//   tiktok.ts  o que é só do TikTok (preço fixo por período e margem por loja)
// No sistema real, os robôs importavam esses nomes de dois módulos de promoções (o do TikTok e o do mapa de promoções);
// os nomes são os mesmos, para quem importava não mudar.
//
// Em produção o motor lê regras.json e a planilha de preços (dados/precos.json); fora dela, aponte
// TABELA_PRECOS_REGRAS e TABELA_PRECOS_PLANILHA para os arquivos de exemplo do projeto 03.

// a tabela única (motor.ts). O `alvo` genérico do motor fica de fora: o `alvo` daqui é o do mapa (abaixo).
export {
  alvoDoSku, alvoDoSkuML, alvoDoItem,
  linhaDaPlanilha, natalDaLinha, mesDoNatal, hoje,
  NATAL_INICIO, NATAL_FIM, VALE_DESDE, FORA_DE_LINHA, FIXO_LINHA, tab,
} from "../projetos/03-precificacao-e-margem/src/tabela-precos/motor.ts";
export type { Alvo, Preco, Canal } from "../projetos/03-precificacao-e-margem/src/tabela-precos/motor.ts";

// o mapa de promoções (mapa.ts)
export {
  converterSku, partes, alvo, situacao, linha, EXCECOES, diasAte, dataBR,
} from "../projetos/03-precificacao-e-margem/src/tabela-precos/mapa.ts";
export type { Linha } from "../projetos/03-precificacao-e-margem/src/tabela-precos/mapa.ts";

// só do TikTok (tiktok.ts)
export { alvoTikTok, comMargem, deDaLoja, FIXO_TIKTOK } from "../projetos/03-precificacao-e-margem/src/tabela-precos/tiktok.ts";
