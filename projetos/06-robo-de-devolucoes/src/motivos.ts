// Tradução do motivo de cada canal para a lista suspensa da coluna "Motivo" da aba DEVOLUCAO TROCAS.
// Os textos abaixo são os itens EXATOS da lista (conferidos na planilha de outubro em 03/10/2026). O Web App
// ainda casa com a lista da planilha sem acento/caixa, para sobreviver a um ajuste de grafia na lista.
// Motivo que não tem tradução segura fica em branco: a equipe preenche, e o texto do canal vai para "Detalhes".

export const MOTIVO = {
  PEQUENO: "Ficou pequeno",
  GRANDE: "Ficou grande",
  NAO_SERVIU: "Não serviu",
  NAO_CALCOU: "Não calçou bem",
  DEFEITO: "Defeito",
  NAO_GOSTOU: "Não gostou do produto",
  PREFERE: "Prefere outro produto",
  BARATO: "MAIS BARATO EM OUTRA LOJA",
  NAO_NECESSARIO: "NÃO É MAIS NECESSARIO",
  ARREPENDIMENTO: "Arrependimento/Comprou errado",
  ENVIADO_ERRADO: "ENVIADO ERRADO",
  INSUCESSO: "Insucesso na entrega",
  CANCELADO: "CANCELADO",
} as const;

export const semAcento = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();

type Regra = [RegExp, string];
const traduzir = (regras: Regra[], texto: string) => regras.find(([re]) => re.test(texto))?.[1] ?? "";

// Mercado Livre: pelo `name` do motivo (GET /post-purchase/v1/claims/reasons/{id}).
// Decisão de 03/10/2026: PDD9939 "chegou bem, mas não quero mais" (repentant_buyer) = Não gostou do produto.
const REGRAS_ML: Regra[] = [
  [/smaller/, MOTIVO.PEQUENO],
  [/bigger|larger/, MOTIVO.GRANDE],
  [/size_guide|doesnt_fit|not_fit/, MOTIVO.NAO_SERVIU],
  [/different_color_or_size|different_item|wrong_item|incomplete/, MOTIVO.ENVIADO_ERRADO],
  [/broken|damaged|defect|faulty|not_working/, MOTIVO.DEFEITO],
  [/repentant|different_than_published|not_as_described/, MOTIVO.NAO_GOSTOU],
  [/not_receive|undelivered|lost|delayed|out_of_time/, MOTIVO.INSUCESSO],
];
export const motivoML = (nome: string) => traduzir(REGRAS_ML, nome.toLowerCase());

// TikTok Shop: pelo `return_reason` (ex.: "buyer_return_and_refund_item_doesn't_fit").
const REGRAS_TIKTOK: Regra[] = [
  [/sample/, ""],
  [/doesn.?t_fit|size/, MOTIVO.NAO_SERVIU],
  [/defective|damaged|broken|not_working/, MOTIVO.DEFEITO],
  [/not_received|wasn.?t_received|lost|delay/, MOTIVO.INSUCESSO],
  [/no_need|no_longer/, MOTIVO.NAO_NECESSARIO],
  [/wrong|missing|incomplete/, MOTIVO.ENVIADO_ERRADO],
  [/not_as_expected|not_match|color|fabric|material|style|quality/, MOTIVO.NAO_GOSTOU],
  [/changed_mind|by_mistake|ordered_wrong/, MOTIVO.ARREPENDIMENTO],
  [/cheaper|better_price/, MOTIVO.BARATO],
];
export const motivoTikTok = (motivo: string) => traduzir(REGRAS_TIKTOK, motivo.toLowerCase());

// Dafiti: pelo `motivo_devolucao` do arquivo STATUS_DE_DEVOLUCAO (texto em português, maiúsculo).
const REGRAS_DAFITI: Regra[] = [
  [/FICOU GRANDE|MAIOR/, MOTIVO.GRANDE],
  [/FICOU PEQUENO|MENOR/, MOTIVO.PEQUENO],
  [/TAMANHO/, MOTIVO.NAO_SERVIU], // "INSATISFAÇÃO COM TAMANHO/COR"
  [/DEFEITO|AVARIA|DANIFICADO/, MOTIVO.DEFEITO],
  [/RECEBI ERRADO|PRODUTO ERRADO|DIFERENTE DO PEDIDO|INCOMPLETO/, MOTIVO.ENVIADO_ERRADO],
  [/PREFIRO OUTRO/, MOTIVO.PREFERE],
  [/MAIS BARATO/, MOTIVO.BARATO],
  [/NAO PRECISO|NAO E MAIS NECESS/, MOTIVO.NAO_NECESSARIO],
  [/ARREPEND|DESIST|COMPREI ERRADO/, MOTIVO.ARREPENDIMENTO],
  [/NAO GOSTEI|ABAIXO DAS EXPECTATIVAS|DIFERENTE DA (FOTO|DESCRICAO|IMAGEM)|QUALIDADE/, MOTIVO.NAO_GOSTOU],
  [/ATRASO|NAO RECEBI|EXTRAVI/, MOTIVO.INSUCESSO],
];
export const motivoDafiti = (texto: string) => traduzir(REGRAS_DAFITI, semAcento(texto));

// Texto que a EQUIPE escreve nos dados complementares da nota de devolução (desde 05/10/2026), em português livre.
// Vale mais que o motivo do canal: é o que a equipe apurou com o cliente. A ordem importa (o mais específico primeiro).
const REGRAS_EQUIPE: Regra[] = [
  [/CANCEL/, MOTIVO.CANCELADO],
  [/DUPLICIDADE|DUPLICAD/, "Enviado em duplicidade"],
  [/(CLIENTE|ELE|ELA) (ENVIOU|DEVOLVEU|MANDOU) OUTRO|DEVOLVEU OUTRO/, "Enviado errado (cliente enviou outro produto)"],
  [/USAD/, "DEVOLVEU USADA"],
  [/ENVIAD\S* ERRAD|MANDAMOS ERRAD|PRODUTO ERRADO|ITEM ERRADO|TROCAD/, MOTIVO.ENVIADO_ERRADO],
  [/REENVI/, "Reenvio"],
  [/INSUCESSO|NAO ENTREG|EXTRAVI|DEVOLVID\S* PELOS CORREIOS|ENDERECO/, MOTIVO.INSUCESSO],
  [/DEFEIT|DESCOL|RASG|DESCOST|MANCHAD|AVARI|QUEBR/, MOTIVO.DEFEITO],
  [/FICOU GRANDE|\bGRANDE\b|FOLGAD|\bLARG[OA]\b|PRECISO DE (UM|UMA) MENOR|NUMERO MENOR/, MOTIVO.GRANDE],
  [/FICOU PEQUEN|PEQUEN|APERTAD|NEM ENTROU|NAO ENTROU|PRECISO DE (UM|UMA) MAIOR|NUMERO MAIOR/, MOTIVO.PEQUENO],
  [/DUAS VEZES|POR ENGANO|COMPREI .*ERRAD/, MOTIVO.ARREPENDIMENTO],
  [/NAO CALCOU|CALCOU MAL|DESCONFORT|MACHUC|INCOMOD/, MOTIVO.NAO_CALCOU],
  [/NAO SERVIU|TAMANHO|NUMERACAO/, MOTIVO.NAO_SERVIU],
  [/PREFER|PREFIR|OUTRO MODELO|OUTRO PRODUTO/, MOTIVO.PREFERE],
  [/MAIS BARATO|PRECO MENOR/, MOTIVO.BARATO],
  [/NAO (E|EH) MAIS NECESS|NAO PRECISA/, MOTIVO.NAO_NECESSARIO],
  [/ARREPEND|COMPROU ERRADO|COMPREI ERRADO|DESIST/, MOTIVO.ARREPENDIMENTO],
  // decisão de 03/10/2026: "não quer mais" = Não gostou do produto (a lista também tem "NÃO QUER MAIS O
  // PRODUTO", que o relatório de trocas passou a ler como Não gostou em 14/10/2026; o robô grava o rótulo canônico)
  [/NAO QUER MAIS|NAO GOST|\bCOR\b|DIFERENTE DA (FOTO|IMAGEM|DESCRICAO)|QUALIDADE|EXPECTATIVA/, MOTIVO.NAO_GOSTOU],
];
export const motivoEquipe = (texto: string) => traduzir(REGRAS_EQUIPE, semAcento(texto));

// Shopee: o código (`reason`) diz o grupo e o texto do comprador (`text_reason`, em português) refina.
// Ex. (set/2026): ITEM_NOT_FIT + "o pé nem entrou" = Ficou pequeno.
export function motivoShopee(codigo: string, texto: string): string {
  const doTexto = motivoEquipe(texto ?? "");
  const c = (codigo ?? "").toUpperCase();
  if (/NOT_FIT|SIZE/.test(c)) return [MOTIVO.GRANDE, MOTIVO.PEQUENO, MOTIVO.NAO_CALCOU].includes(doTexto as any) ? doTexto : MOTIVO.NAO_SERVIU;
  if (/DMG|DAMAGE|DEFECT|BROKEN|FAULT/.test(c)) return MOTIVO.DEFEITO;
  // "item errado" que, pelo texto, é "diferente do anúncio" não é erro da expedição
  if (/WRONG|MISSING|INCOMPLETE/.test(c)) return /DIFERENTE D[OA] (ANUNCIO|FOTO|IMAGEM|DESCRICAO)|ACABAMENTO|QUALIDADE/.test(semAcento(texto ?? "")) ? MOTIVO.NAO_GOSTOU : MOTIVO.ENVIADO_ERRADO;
  if (/DIFFERENT|DESCRIPTION|NOT_AS/.test(c)) return MOTIVO.NAO_GOSTOU;
  if (/NOT_RECEIPT|NON_RECEIPT|NOT_RECEIVED|LOST/.test(c)) return MOTIVO.INSUCESSO;
  // mudou de ideia: o texto diz se foi compra repetida, tamanho etc.; sem pista, a regra do ML (não quer mais = Não gostou)
  if (/CHANGE_MIND/.test(c)) return doTexto && doTexto !== MOTIVO.CANCELADO ? doTexto : MOTIVO.NAO_GOSTOU;
  return doTexto;
}
