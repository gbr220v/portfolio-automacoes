// tiktok.ts — o que é só do TikTok na regra de preço. Vem do módulo de promoções do TikTok, que antes guardava uma das
// duas cópias da regra; desde 02/12/2026 a regra de todos os canais está no motor.ts e este módulo só repassa os nomes que
// os outros scripts já importavam dele (alvoDoSku, linhaDaPlanilha, FORA_DE_LINHA…: ver compartilhado/regra-preco.ts).
// Aqui fica o que é do TikTok:
//   - preço fixo só no TikTok, por período (FIXO_TIKTOK), e a margem por loja (MARGEM, hoje vazia)
//   - o preço cheio (DE) das lojas com margem (deDaLoja)
// A parte que aplica a promoção na API do TikTok fica fora do portfólio.
import { alvoDoSku, hoje, type Alvo } from "./motor.ts";

// a regra de todos os canais, com os mesmos nomes de sempre (quem importava daqui não muda)
export { FIXO_LINHA, FORA_DE_LINHA, NATAL_FIM, NATAL_INICIO, alvoDoSku, hoje, linhaDaPlanilha, mesDoNatal, natalDaLinha } from "./motor.ts";

const r2 = (n: number) => Math.round(n * 100) / 100;

// lojas em que o POR fica acima da regra: relâmpago + cupom podem tirar até essa fração sem passar do valor final
// 27/10/2026: "a partir de hoje, não tem mais essa regra de cupom no preço, será só o valor final mesmo". As lojas A2 e
// C2 tinham o POR 30% acima do final (A2: 0.3, C2: 0.3, desde 13–14/10) para caber relâmpago e cupom; agora o POR é o
// próprio preço final, como nas outras lojas.
const MARGEM: Record<string, number> = {};

/** Valor terminado em ,90 mais próximo (257,00 -> 256,90; 328,43 -> 328,90). */
function ao90(v: number): number {
  const base = Math.floor(v) + 0.9;
  return r2([base - 1, base, base + 1].reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a)));
}

export function comMargem(conta: string, alvo: Alvo): Alvo {
  const m = MARGEM[conta];
  if (!m || "erro" in alvo) return alvo;
  const brl = (n: number) => n.toFixed(2).replace(".", ",");
  return { preco: ao90(alvo.preco / (1 - m)), origem: `${alvo.origem} | final ${brl(alvo.preco)} ÷ ${brl(1 - m)}` };
}

// Preço fixo SÓ no TikTok, por período (os outros canais seguem o alvoDoSku). Caso típico: uma cor com preço especial só
// nas lojas do TikTok por alguns dias; sem este fixo, a regra do mês a puxaria de volta. (Exemplo inventado.)
export const FIXO_TIKTOK: { ref: RegExp; desde: number; ate: number; preco: number; origem: string }[] = [
  { ref: /^(1008|MAS1008)(?!\d)/i, desde: Date.parse("2026-11-28T00:00:00-03:00"), ate: Date.parse("2026-12-01T00:00:00-03:00"),
    preco: 180, origem: "1008 só no TikTok: 180,00 de 28/11 a 30/11 (exemplo)" },
];
/** O alvo do TikTok: o fixo do período (FIXO_TIKTOK) ou a regra de todos os canais com a margem da loja. */
export function alvoTikTok(conta: string, sku: string, titulo: string, quando = hoje()): Alvo {
  const f = FIXO_TIKTOK.find((x) => x.ref.test(sku) && quando >= x.desde && quando < x.ate);
  return f ? { preco: f.preco, origem: f.origem } : comMargem(conta, alvoDoSku(sku, titulo, quando));
}

/**
 * Preço cheio (DE) do anúncio nas lojas com margem: o do Bling quando o POR cabe abaixo dele; senão POR ÷ (1 − margem)
 * no ,90 (decidido em 14/10/2026: pode ficar diferente do Bling).
 */
export function deDaLoja(conta: string, sku: string, titulo: string, precoBling: number): number {
  const m = MARGEM[conta];
  if (!m) return precoBling;
  const por = comMargem(conta, alvoDoSku(sku, titulo));
  if ("erro" in por) return precoBling;
  if (por.preco < precoBling - 0.005) {
    // De→Por abaixo de 5% não chama atenção: DE + R$ 120 (decidido em 14/10/2026: o desconto tem que ser chamativo)
    return 1 - por.preco / precoBling < 0.05 ? r2(precoBling + 120) : precoBling;
  }
  return ao90(por.preco / (1 - m));
}
