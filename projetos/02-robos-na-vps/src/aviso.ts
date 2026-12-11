// aviso.ts — aviso de FALHA de um robô que roda na VPS, pelo Telegram do vigia do chat (bot próprio,
// `Telegram Chat.txt`: o dono, o analista e quem mais deu "Iniciar" lá). Nasceu em 04/12/2026, quando os robôs que ainda
// rodavam no notebook foram para a VPS: no notebook a falha virava um arquivo na Área de Trabalho, que na VPS ninguém vê.
//
// Só MANDA (quem lê o /start é o vigia do chat). No PC a credencial do bot não existe: não manda nada e devolve 0.
// Nunca derruba o robô: se o Telegram falhar, só escreve na saída.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ARQ = join(process.env.CREDENCIAIS ?? "./credenciais", "Telegram Chat.txt");

/** Texto do aviso: o que falhou, os detalhes e o que pedir ao Claude. */
export function textoDaFalha(robo: string, linhas: string[], pedir: string): string {
  const limpa = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return [`⚠️ <b>Robô com problema: ${limpa(robo)}</b>`, ...linhas.slice(0, 8).map((l) => "• " + limpa(l).slice(0, 300)), "", `Peça ao Claude: "${limpa(pedir)}"`].join("\n");
}

export async function avisarFalha(robo: string, linhas: string[], pedir: string): Promise<number> {
  try {
    if (!existsSync(ARQ)) return 0;
    const t = readFileSync(ARQ, "utf8");
    const token = t.match(/^\s*token\s*:\s*(\S+)\s*$/im)?.[1] ?? "";
    const chats = [...t.matchAll(/^\s*chat\s*:\s*(-?\d+)\s*$/gim)].map((m) => m[1]);
    if (!token || !chats.length) return 0;
    const text = textoDaFalha(robo, linhas, pedir);
    let ok = 0;
    for (const chat_id of chats) {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id, text, parse_mode: "HTML" }), signal: AbortSignal.timeout(30_000) });
      const j: any = await r.json().catch(() => ({}));
      if (j.ok) ok++; else console.log(`[aviso de falha: o Telegram recusou para um dos chats: ${j.description ?? r.status}]`);
    }
    return ok;
  } catch (e: any) {
    console.log(`[aviso de falha não saiu: ${e?.message ?? e}]`);
    return 0;
  }
}
