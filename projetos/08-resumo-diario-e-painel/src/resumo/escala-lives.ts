// escala-lives.ts — lembrete da Escala das lives do TikTok no resumo do dono (03/12/2026: o lembrete vai para o dono).
// O robô das lives (de hora em hora na VPS) grava em dados/painel.json o aviso das lives que
// ainda não têm apresentador na aba Escala da planilha "Comissão Lives TikTok". Sem o nome, a comissão não é calculada.
// Aqui esse aviso vira um bloco do resumo. Só aparece quando há live sem apresentador: com a Escala em dia, não sai nada.
import { existsSync, readFileSync } from "node:fs";

const MAX = 6;

/** As linhas do lembrete a partir do painel.json das lives; lista vazia = nada a lembrar. */
export function lembreteEscala(painel: { atualizado?: string; avisos?: string[] } | null): string[] {
  const aviso = (painel?.avisos ?? []).map((a) => String(a).match(/^(\d+) live\(s\) sem apresentador na Escala: (.+?)\.?$/)).find(Boolean);
  if (!aviso) return [];
  const lives = aviso[2].split("; ").map((s) => s.trim()).filter(Boolean);
  const n = Number(aviso[1]);
  const linhas = [
    `🎥 <b>Lembrete: Escala das lives do TikTok</b>: ⚠️ <b>${n} ${n === 1 ? "live sem apresentador" : "lives sem apresentador"}</b>${lives[0] ? `, a mais antiga de ${lives[0].slice(0, 5)}` : ""}`,
    `Sem o nome de quem apresentou na aba Escala da planilha Comissão Lives TikTok, a comissão ${n === 1 ? "dela" : "delas"} não é calculada.`,
    ...lives.slice(0, MAX).map((l) => `• ${l}`),
  ];
  if (lives.length > MAX) linhas.push(`• e mais ${lives.length - MAX}`);
  if (painel?.atualizado) linhas.push(`<i>Leitura do robô das lives de ${String(painel.atualizado).slice(0, 10)}.</i>`);
  return linhas;
}

/** Lê o painel.json das lives (na VPS, ao lado dos outros robôs); sem arquivo, não há lembrete. */
export function lembreteEscalaDoArquivo(arquivo: string): string[] {
  return existsSync(arquivo) ? lembreteEscala(JSON.parse(readFileSync(arquivo, "utf8"))) : [];
}
