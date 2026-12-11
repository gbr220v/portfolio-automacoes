// regras.ts — o que é "pedido pago sem nota fiscal perto do prazo" e a mensagem do Telegram. Sem rede: testável.
//
// Pedido do dono em 04/12/2026 ("sim eu aprovo vc mandar esse aviso"), depois que 3 pedidos da Magalu da loja C ficaram
// 10 dias sem nota porque a integração do ERP com o canal estava desligada, e só apareceram quando a Magalu abriu aviso
// de atraso.

export type Pendente = {
  canal: string;    // "Magalu", "Mercado Livre", "Shopee", "Dafiti", "TikTok"
  conta: string;    // "A", "C", "A Sandálias"...
  pedido: string;   // o número que a equipe procura no painel do canal
  itens: string[];  // "SKU" ou "SKU ×2"
  prazo?: string;   // despachar até: data ("2026-11-26") ou data e hora ISO; sem prazo = tratado como hoje
};
export type EmRisco = Pendente & { dia: string; dias: number; semPrazo: boolean };
export type Risco = { vencidos: EmRisco[]; hoje: EmRisco[]; amanha: EmRisco[]; depois: number };
export type Falha = { rotulo: string; motivo: string };

/** O dia (AAAA-MM-DD) no horário de Brasília. Aceita data pura, ISO (inclusive com microssegundos) e segundos unix. */
export function diaSP(d: Date | string | number): string {
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const data = typeof d === "number" ? new Date(d < 1e12 ? d * 1000 : d)
    : typeof d === "string" ? new Date(d.replace(/(\.\d{3})\d+/, "$1")) : d;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(data);
}
const br = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);

/** Junta SKUs repetidos: ["A", "A", "B"] → ["A ×2", "B"]. */
export function juntarItens(skus: string[]): string[] {
  const n = new Map<string, number>();
  for (const s of skus.map((x) => String(x ?? "").trim()).filter(Boolean)) n.set(s, (n.get(s) ?? 0) + 1);
  return [...n].map(([s, q]) => (q > 1 ? `${s} ×${q}` : s));
}

/** Separa por prazo de despacho. `dias` = dias de atraso (vencidos) ou 0. */
export function classificar(ps: Pendente[], agora: Date): Risco {
  const hoje = diaSP(agora), amanha = diaSP(new Date(agora.getTime() + 864e5));
  const r: Risco = { vencidos: [], hoje: [], amanha: [], depois: 0 };
  for (const p of ps) {
    let dia = hoje, semPrazo = true;
    if (p.prazo) {
      try { dia = diaSP(p.prazo); semPrazo = false; } catch { /* prazo ilegível: tratado como hoje */ }
    }
    const item: EmRisco = { ...p, dia, dias: Math.max(0, diasEntre(dia, hoje)), semPrazo };
    if (dia < hoje) r.vencidos.push(item); else if (dia === hoje) r.hoje.push(item); else if (dia === amanha) r.amanha.push(item); else r.depois++;
  }
  const ordem = (a: EmRisco, b: EmRisco) => a.dia.localeCompare(b.dia) || a.canal.localeCompare(b.canal) || a.pedido.localeCompare(b.pedido);
  for (const l of [r.vencidos, r.hoje, r.amanha]) l.sort(ordem);
  return r;
}

const MAX = 15;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const s = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
const linha = (p: EmRisco, vencido: boolean) =>
  `• ${esc(p.canal)} ${esc(p.conta)} · <code>${esc(p.pedido)}</code> · ${esc(p.itens.join(", ") || "item não lido")}`
  + (vencido ? ` · venceu ${br(p.dia)} (${s(p.dias, "dia", "dias")})` : p.semPrazo ? " · prazo não informado" : "");
const lista = (ps: EmRisco[], vencido: boolean) => [...ps.slice(0, MAX).map((p) => linha(p, vencido)), ...(ps.length > MAX ? [`• e mais ${ps.length - MAX}`] : [])];

export const CANAIS_CONFERIDOS = "Magalu, Mercado Livre, Shopee, Dafiti e TikTok";

/** A mensagem do Telegram; "" quando não há nada vencido, nada para hoje e nenhum canal deixou de ser lido. */
export function mensagem(r: Risco, falhas: Falha[], agora: Date): string {
  if (!r.vencidos.length && !r.hoje.length && !falhas.length) return "";
  const tarde = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23" }).format(agora)) >= 12;
  const l: string[] = ["🧾 <b>Pedidos pagos SEM NOTA FISCAL</b>"];
  if (r.vencidos.length) l.push("", `🔴 <b>${s(r.vencidos.length, "pedido com o prazo de despacho VENCIDO", "pedidos com o prazo de despacho VENCIDO")}</b>`, ...lista(r.vencidos, true));
  if (r.hoje.length) l.push("", `🟡 <b>${s(r.hoje.length, tarde ? "pedido vence HOJE" : "pedido precisa sair HOJE", tarde ? "pedidos vencem HOJE" : "pedidos precisam sair HOJE")}</b>`, ...lista(r.hoje, false));
  if (!r.vencidos.length && !r.hoje.length) l.push("", "Nenhum pedido sem nota vencido ou vencendo hoje nos canais que consegui ler.");
  if (r.amanha.length) l.push("", `Amanhã ${r.amanha.length === 1 ? "vence mais 1 sem nota" : `vencem mais ${r.amanha.length} sem nota`}.`);
  if (falhas.length) l.push("", `⚠️ <b>Não consegui conferir:</b> ${falhas.map((f) => `${esc(f.rotulo)} (${esc(f.motivo.slice(0, 90))})`).join("; ")}`);
  l.push("", `<i>Confere ${CANAIS_CONFERIDOS}. A Amazon tem aviso próprio; Shein e Netshoes ainda não entram.</i>`);
  return l.join("\n");
}
