// mapa.ts — o que é comum aos coletores do mapa de promoções: a linha do mapa, a regra de preço e a situação de cada
// variação. (No sistema real é o regra.ts do mapa de promoções; vários robôs importam daqui o converterSku e o partes.)
//
// A regra é a mesma de todos os canais: o alvoDoSku da tabela única (motor.ts), com o que é só do TikTok (tiktok.ts).
// O ML usa o alvoDoItem do motor, que é a mesma regra + os preços fixos por anúncio.
// Se a regra mudar, muda lá — aqui só se lê.
import { alvoDoSku } from "./motor.ts";
import { alvoTikTok, comMargem } from "./tiktok.ts";

export type Linha = {
  canal: string; conta: string; anuncio: string; sku: string; ref: string; cor: string; tam: string; titulo: string;
  cheio: number; atual: number; promocao: string; fim: string; alvo: number | null; regra: string;
  situacao: string; venceEmDias: number | null; obs: string;
};

// SKU antigo da loja C: MAS1002PRETO-38 = 1002-MAS-PRETO-38 (às vezes sem o tamanho: MAS1001MOSTARDA-)
export const converterSku = (sku: string) => {
  const m = String(sku ?? "").toUpperCase().match(/^(MAS|FEM)(\d{3,4})([A-Z]+)-(\d+(?:\/\d+)?)?$/);
  return m ? `${m[2]}-${m[1]}-${m[3]}${m[4] ? `-${m[4]}` : ""}` : String(sku ?? "");
};

const LINHAS = new Set(["MAS", "FEM", "UNI", "FX", "FXW", "FY"]);
const norm = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Referência, cor e tamanho a partir do SKU (do Bling ou antigo da loja C). */
export function partes(skuBruto: string) {
  const p = converterSku(skuBruto).toUpperCase().split("-").filter(Boolean);
  const ref = p[0] === "O07" ? "007" : p[0] ?? "";
  const temTam = /^\d+(\/\d+)?$/.test(p[p.length - 1] ?? "");
  const tam = temTam ? p[p.length - 1] : "";
  const corPartes = LINHAS.has(p[1]) ? p.slice(2, temTam ? -1 : undefined) : p.slice(1, temTam ? -1 : undefined);
  return { ref, cor: norm(corPartes.join("")), tam };
}

// contaTikTok: loja do TikTok que pode ter o POR acima da regra (margem para relâmpago e cupom, comMargem do tiktok.ts)
export function alvo(sku: string, titulo: string, contaTikTok = ""): { preco: number | null; regra: string } {
  // TikTok: com o fixo por período só do TikTok (FIXO_TIKTOK do tiktok.ts)
  const a = contaTikTok ? alvoTikTok(contaTikTok, converterSku(sku), titulo) : comMargem(contaTikTok, alvoDoSku(converterSku(sku), titulo));
  return "erro" in a ? { preco: null, regra: a.erro } : { preco: a.preco, regra: a.origem };
}

// exceções decididas à mão: ficam fora da regra de propósito (chave: canal|conta|anúncio ou canal|conta|ref)
export const EXCECOES: Record<string, string> = {
  "Dafiti|A|1007": "exceção: fica abaixo da regra (não se sobe preço na Dafiti)",
};

const DIA = 86_400_000;
export const diasAte = (fim: Date | null) => (fim && !isNaN(fim.getTime()) ? Math.floor((fim.getTime() - Date.now()) / DIA) : null);
export const dataBR = (d: Date | null) => (d && !isNaN(d.getTime()) ? d.toLocaleDateString("pt-BR") : "");

/** Situação da variação. "Sem promoção" = o comprador vê o preço cheio. */
// `comparar`: preço que NÓS damos (no ML, sem a parte que o próprio ML banca na co-participação); o padrão é o que o cliente vê
export function situacao(l: Pick<Linha, "canal" | "conta" | "anuncio" | "ref" | "cheio" | "atual" | "alvo"> & { comparar?: number }) {
  const exc = EXCECOES[`${l.canal}|${l.conta}|${l.anuncio}`] ?? EXCECOES[`${l.canal}|${l.conta}|${l.ref}`];
  const comPromo = l.atual < l.cheio - 0.005;
  if (!comPromo) {
    if (l.alvo != null && l.alvo >= l.cheio - 0.005) return { situacao: "CHEIO = REGRA", obs: "o preço cheio já é o da regra" };
    return { situacao: "SEM PROMOÇÃO", obs: "" };
  }
  if (l.alvo == null) return { situacao: "SEM REGRA", obs: "" };
  const nosso = l.comparar ?? l.atual;
  if (Math.abs(nosso - l.alvo) < 0.01) return { situacao: "OK", obs: "" };
  if (exc) return { situacao: "OK (exceção)", obs: exc };
  // abaixo da regra por decisão (13/10/2026):
  // - ML com cheio <= regra: o ML recusa promoção no preço da regra ("não crível"); fica nas sobras de 01/10
  // - Dafiti: não se sobe preço (desde 28/09/2026 a Dafiti inativa quem sobe, até a Black)
  if (nosso < l.alvo && l.canal === "Mercado Livre" && l.alvo >= l.cheio - 0.005)
    return { situacao: "OK (exceção)", obs: "cheio <= regra: o ML não aceita promoção no preço da regra; fica nas sobras (decidido 13/10)" };
  if (nosso < l.alvo && l.canal === "Dafiti") return { situacao: "OK (exceção)", obs: "abaixo da regra: na Dafiti não se sobe preço (decidido 28/09)" };
  return { situacao: nosso > l.alvo ? "ACIMA DA REGRA" : "ABAIXO DA REGRA", obs: "" };
}

/** Monta a linha completa a partir do que o coletor leu. */
export function linha(base: Omit<Linha, "ref" | "cor" | "tam" | "alvo" | "regra" | "situacao" | "obs" | "venceEmDias"> & { fimData: Date | null; alvoPronto?: { preco: number | null; regra: string }; obs?: string; comparar?: number }): Linha {
  const { ref, cor, tam } = partes(base.sku);
  const a = base.alvoPronto ?? alvo(base.sku, base.titulo, base.canal === "TikTok" ? base.conta : "");
  const s = situacao({ canal: base.canal, conta: base.conta, anuncio: base.anuncio, ref, cheio: base.cheio, atual: base.atual, alvo: a.preco, comparar: base.comparar });
  const { fimData, alvoPronto, obs, comparar, ...resto } = base;
  return { ...resto, ref, cor, tam, alvo: a.preco, regra: a.regra, situacao: s.situacao, venceEmDias: diasAte(fimData), obs: [s.obs, obs].filter(Boolean).join(" | ") };
}
