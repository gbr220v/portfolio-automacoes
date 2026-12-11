// vigia.ts — avisa no Telegram quando um cliente está esperando resposta, para não estourar o SLA do chat.
// Pedido de 10/11/2026: "problemas com SLA de respostas no chat da Shopee e do Mercado Livre em todos os CNPJs".
//
//   bun vigia.ts                uma rodada (na VPS, o timer chama a cada 1 minuto)
//   bun vigia.ts --simular      mostra o que avisaria, sem mandar nada nem gravar o estado
//   bun vigia.ts --configurar   depois de mandar /start para o bot: grava o chat e manda uma mensagem de teste
//                               (desde 25/11/2026 não precisa: a rodada cadastra sozinha quem manda /start)
//
// O que vigia:
//   Mercado Livre A e B:   perguntas sem resposta e mensagens pós-venda em que a última fala é do comprador
//                          (conversa bloqueada, por exemplo por pedido cancelado, fica de fora: não dá para responder).
//   Shopee A, B e C:       chat em que a última mensagem do cliente é mais nova que a última resposta HUMANA da loja.
//   Magalu A e C:          pergunta sem resposta, chat em que a última fala é do cliente e chamado do SAC na vez da loja
//                          (waiting_seller, com o prazo; o CPF que a Magalu põe na mensagem vai escondido). 01/12/2026.
//                          Resposta automática (status auto_reply) e robô da loja (origem "server") não contam.
//   (A extensão da Amazon, que lê as mensagens dos compradores por e-mail via Apps Script, fica fora deste recorte.)
//
// Avisa na hora (de madrugada, sem som). Enquanto ninguém responde, cobra com UMA lista de todos que esperam, que apaga a
// anterior: sai quando alguém cruza 30 min, 1 h, 2 h ou 4 h e, às 7 h, a lista da manhã; das 22 h às 7 h não sai lista
// (26/11/2026: a cobrança de 15 em 15 min por cliente dava ~600 mensagens em 1,5 dia; regra em cobranca.ts).
// Quando respondem, edita o aviso para "respondida em X min" e põe 👌 nele (pedido do dono, 25/11/2026), e risca o cliente
// na lista. O aviso traz o botão "💬 Responder no painel" (01/12/2026): abre a conversa no painel de conversas (../painel);
// some na edição para "respondida". Reclamação não tem botão (o painel não trata reclamação). VIGIA_PAINEL_URL= vazio desliga.
// Às 8 h manda o resumo de ontem (e prova que está vivo).
// Credencial do bot: <CREDENCIAIS>/Telegram SLA.txt (linha "token: ..." e, depois do --configurar, "chat: ..."), fora do código.
// 24/11/2026: o aviso traz o NÚMERO DA VENDA, a conta e a EMPRESA (CNPJ) e a mensagem inteira do cliente.
// VIGIA_TELEGRAM troca o arquivo do bot. Pode ter várias linhas
// "chat:" (cada pessoa que deu /start + --configurar). VIGIA_COBRAR_MIN=0 desliga a lista de cobrança.
//   Número da venda: ML pós-venda = o pack/pedido da conversa. Shopee = o cartão de pedido que o cliente mandou no chat
//   ou, se não mandou, o pedido mais novo do mesmo comprador nos últimos 30 dias (get_order_detail → buyer_user_id).
//   Pergunta do ML e chat da Shopee sem pedido = antes da compra (mostra o anúncio, quando tem).
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import * as ml from "../../../../compartilhado/canais/mercadolivre.ts";
import * as mg from "../../../../compartilhado/canais/magalu.ts";
import * as sp from "../../../../compartilhado/canais/shopee.ts";
import { marcoDe, ehNoite, quandoCobrar } from "./cobranca.ts";
// regras da Magalu do painel de conversas (o mesmo id de conversa vai no botão "Responder no painel")
import { RESOLVIDO_SAC, TIPO_SAC, dataSac, esperandoTicket, idPerguntaMagalu, msgMagalu, msgTicket, produtoNoChatMagalu, situacaoEntregaMagalu } from "../painel/regras.ts";

/** Pendência que saiu da lista por um motivo que não é "responderam" (ex.: pedido do aviso de atraso já faturado): vira o texto da edição. */
const resolvidoPor = new Map<string, string>();

const CONTAS_ML = ["A", "B"];
const CONTAS_SHOPEE = ["A", "B", "C"];
const CONTAS_MAGALU = ["A", "C"]; // 01/12/2026: perguntas, chat e SAC da Magalu
const SV_MAGALU = "https://services.magalu.com";
const EMPRESA: Record<string, string> = { A: "Loja A", B: "Loja B", C: "Loja C" }; // CNPJ de cada conta
const COBRAR = process.env.VIGIA_COBRAR_MIN !== "0"; // lista de cobrança (quando sai: cobranca.ts)
const PEDIDOS_SHOPEE_DIAS = 30; // até onde procura o pedido do comprador
const PEDIDOS_SHOPEE_CACHE_MIN = 10; // a lista comprador → pedido é refeita no máximo a cada 10 min
const JANELA_SHOPEE_H = Number(process.env.VIGIA_JANELA_H ?? 48); // conversa sem movimento há mais que isso não é olhada
const FALHAS_PARA_AVISAR = 5; // rodadas seguidas sem conseguir ler uma conta (≈ 5 min)
const REPETIR_FALHA = 4 * 3600_000; // o aviso de falha repete a cada 4 h, só de dia (07/12/2026)
const HORA_RESUMO = 8;
const COBRANCAS_GUARDADAS = 10; // os últimos avisos de cada reclamação ganham o 👌 quando ela encerra
// botão "Responder no painel" no aviso (01/12/2026): abre a conversa do cliente no painel de conversas. Vazio desliga.
const PAINEL_URL = (process.env.VIGIA_PAINEL_URL ?? "https://chat.exemplo.com.br").replace(/\/+$/, "");

const simular = Bun.argv.includes("--simular");
const DADOS = join(import.meta.dir, "dados");
const ARQ_ESTADO = join(DADOS, "estado.json");
const ARQ_TELEGRAM = join(ml.CREDENCIAIS, process.env.VIGIA_TELEGRAM ?? "Telegram SLA.txt");
mkdirSync(DADOS, { recursive: true });

// ───────────────────────── Telegram ─────────────────────────
function lerTelegram(): { token: string; chats: string[] } {
  if (!existsSync(ARQ_TELEGRAM)) throw new Error(`falta ${ARQ_TELEGRAM} (com a linha "token: <token do BotFather>")`);
  const txt = readFileSync(ARQ_TELEGRAM, "utf8");
  const token = txt.match(/^\s*(?:token\s*:\s*)?(\d{6,}:[\w-]{30,})\s*$/im)?.[1];
  const chats = [...txt.matchAll(/^\s*chat\s*:\s*(-?\d+)\s*$/gim)].map((m) => m[1]);
  if (!token) throw new Error(`não achei o token do bot em ${ARQ_TELEGRAM}`);
  return { token, chats };
}

async function telegram(metodo: string, corpo: object): Promise<any> {
  const { token } = lerTelegram();
  const r = await fetch(`https://api.telegram.org/bot${token}/${metodo}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`Telegram ${metodo}: ${j.description ?? r.status}`);
  return j.result;
}

type Ids = Record<string, number>; // chat → id da mensagem

/** Mensagens mandadas nesta rodada, por tipo (1 = o que CADA pessoa recebe). Vai para o rodadas.log (26/11/2026, para
 *  medir o volume depois da lista única). */
const enviadas: Record<string, number> = {};

/** Manda para todos os chats. `respondendo` = o aviso original, para a cobrança sair como resposta a ele.
 *  `tipo` = aviso, lista, reclamacao, resumo, falha (conta no rodadas.log). */
async function mandar(texto: string, opc: { silencioso?: boolean; respondendo?: Ids; tipo?: string; botao?: { texto: string; url: string } } = {}): Promise<Ids> {
  const tipo = opc.tipo ?? "outros";
  enviadas[tipo] = (enviadas[tipo] ?? 0) + 1;
  if (simular) { console.log(`\n[TELEGRAM${opc.silencioso ? " sem som" : ""}]\n${texto}${opc.botao ? `\n[ ${opc.botao.texto} ] → ${opc.botao.url}` : ""}`); return {}; }
  const { chats } = lerTelegram();
  if (!chats.length) throw new Error("chat do Telegram não configurado: rode  bun vigia.ts --configurar");
  const ids: Ids = {};
  for (const chat of chats) {
    const resp = opc.respondendo?.[chat];
    const corpo = {
      chat_id: chat, text: texto, parse_mode: "HTML", disable_notification: !!opc.silencioso,
      link_preview_options: { is_disabled: true },
      ...(resp ? { reply_parameters: { message_id: resp, allow_sending_without_reply: true } } : {}),
    };
    try {
      // a edição para "respondida" não repete o botão: ele some quando o cliente é atendido
      const botao = opc.botao ? { reply_markup: { inline_keyboard: [[{ text: opc.botao.texto, url: opc.botao.url }]] } } : {};
      const r = await telegram("sendMessage", { ...corpo, ...botao }).catch(async (e) => {
        if (!opc.botao) throw e;
        console.warn(`botão recusado no chat ${chat} (${e.message}): mando o aviso sem ele`); // o aviso nunca deixa de sair
        return telegram("sendMessage", corpo);
      });
      ids[chat] = r.message_id;
    } catch (e: any) { console.error(`não mandei para o chat ${chat}: ${e.message}`); }
  }
  if (!Object.keys(ids).length) throw new Error("o Telegram recusou a mensagem em todos os chats");
  return ids;
}

async function editar(ids: Ids, texto: string) {
  if (simular) return console.log(`\n[TELEGRAM editar]\n${texto}`);
  for (const [chat, id] of Object.entries(ids))
    await telegram("editMessageText", { chat_id: chat, message_id: id, text: texto, parse_mode: "HTML", link_preview_options: { is_disabled: true } })
      .catch((e) => console.warn(`não editei o aviso ${id}: ${e.message}`)); // mensagem velha (>48 h) não edita: tudo bem
}

/**
 * Pedido do dono (25/11/2026): "quando forem respondidas, dê um ok na mensagem para eu saber que já foi feito".
 * Põe a reação 👌 no aviso (e nas cobranças) de cada chat. Reação do próprio bot não toca no celular.
 */
async function reagir(lista: Ids[], emoji = "👌") {
  if (!lista.length) return;
  if (simular) return console.log(`[TELEGRAM reação ${emoji} em ${lista.length} mensagem(ns)]`);
  for (const ids of lista)
    for (const [chat, id] of Object.entries(ids))
      await telegram("setMessageReaction", { chat_id: chat, message_id: id, reaction: [{ type: "emoji", emoji }] })
        .catch((e) => console.warn(`não reagi no aviso ${id}: ${e.message}`)); // mensagem apagada: tudo bem
}

/** Apaga uma mensagem do bot (a lista de cobrança anterior). Mensagem com mais de 48 h não apaga: tudo bem. */
async function apagar(ids: Ids) {
  if (simular) return console.log(`[TELEGRAM apagar ${Object.keys(ids).length} mensagem(ns)]`);
  for (const [chat, id] of Object.entries(ids))
    await telegram("deleteMessage", { chat_id: chat, message_id: id }).catch((e) => console.warn(`não apaguei a lista ${id}: ${e.message}`));
}

const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const corta = (s: string, n = 220) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// ───────────────────────── estado ─────────────────────────
type Pendente = {
  chave: string; canal: "Mercado Livre" | "Shopee" | "Magalu"; conta: string; tipo: string; desde: number; texto: string;
  onde?: string; // anúncio (título)
  pedido?: string; // número da venda no canal
  outrosPedidos?: number; // Shopee: mais pedidos do mesmo comprador no período
  painel?: string; // id da conversa no painel de conversas (../painel): o botão do aviso abre direto nela
};
// avisoId = estado antigo (1 chat); cobrancas = cobranças por cliente de antes de 26/11/2026; marco = o último marco de espera
// que já entrou numa lista (ou no aviso novo), ver cobranca.ts
type Item = Pendente & { msgs?: Ids; avisoId?: number; avisos: number; ultimoAviso: number; cobrancas?: Ids[]; marco?: number };
/** A lista de cobrança que está no chat: o texto de cada cliente no envio, para riscar quem for respondido. */
type Lista = { msgs: Ids; chaves: string[]; linhas: Record<string, string>; manha: boolean; respondidas: number };
type Estado = {
  itens: Record<string, Item>;
  shopee: Record<string, { latest: string; pend: (Omit<Pendente, "chave" | "canal" | "conta"> & { comprador?: string }) | null }>; // cache por conversa
  titulos: Record<string, string>; // anúncio do ML → título
  pedidosShopee?: Record<string, { em: number; porComprador: Record<string, string[]> }>; // conta → comprador → pedidos (o mais novo primeiro)
  reclamacoes?: Record<string, Record<string, Rec>>; // conta do ML → reclamação aberta → o que já foi avisado
  falhas: Record<string, { seguidas: number; avisou?: number; desde?: number }>;
  historico: { dia: string; canal: string; conta: string; tipo: string; min: number }[];
  ultimoResumo?: string;
  lista?: Lista;
  listaManha?: string; // dia (AAAA-MM-DD) em que a lista da manhã já foi decidida
};
const primeiraVez = !existsSync(ARQ_ESTADO); // sem histórico: o resumo de ontem sairia vazio
const estado: Estado = !primeiraVez
  ? JSON.parse(readFileSync(ARQ_ESTADO, "utf8"))
  : { itens: {}, shopee: {}, titulos: {}, falhas: {}, historico: [] };
/** Ids das mensagens de um aviso (o estado antigo guardava só um id, do chat único). */
const idsDe = (it: Item): Ids => it.msgs ?? (it.avisoId && lerTelegram().chats[0] ? { [lerTelegram().chats[0]]: it.avisoId } : {});

const agora = Date.now();
const hojeBR = (t = agora) => new Date(t).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }); // AAAA-MM-DD
const horaBR = () => Number(new Date(agora).toLocaleString("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }));
const minutos = (desde: number) => Math.max(0, Math.round((agora - desde) / 60000));
const duracao = (min: number) => (min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}` : `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`);

// ───────────────────────── Mercado Livre ─────────────────────────
async function tituloML(con: ml.Conexao, itemId: string): Promise<string> {
  if (estado.titulos[itemId]) return estado.titulos[itemId];
  try {
    const it = await ml.chamar(con, "GET", `/items/${itemId}`, { attributes: "title" });
    return (estado.titulos[itemId] = it.title ?? itemId);
  } catch { return itemId; }
}

async function coletarML(conta: string): Promise<Pendente[]> {
  const con = await ml.conectar(conta);
  const uid = con.token.user_id;
  const saida: Pendente[] = [];

  // perguntas antes da compra
  const q = await ml.chamar(con, "GET", "/questions/search", { seller_id: uid, status: "UNANSWERED", api_version: 4, limit: 50, sort_fields: "date_created", sort_types: "ASC" });
  for (const p of q.questions ?? []) {
    saida.push({
      chave: `ML-${conta}-p-${p.id}`, canal: "Mercado Livre", conta, tipo: "pergunta antes da compra",
      desde: Date.parse(p.date_created), texto: p.text ?? "", onde: `${await tituloML(con, p.item_id)} (${p.item_id})`,
      // no painel as perguntas do mesmo cliente no mesmo anúncio são uma conversa só (../painel/regras.ts)
      ...(p.from?.id ? { painel: `ML-${conta}-p-${p.item_id}-${p.from.id}` } : {}),
    });
  }

  // mensagens pós-venda: as não lidas + as que já estão sendo vigiadas (alguém pode ter aberto sem responder)
  const naoLidas = await ml.chamar(con, "GET", "/messages/unread", { role: "seller", tag: "post_sale" });
  const packs = new Set<string>((naoLidas.results ?? []).map((r: any) => String(r.resource).split("/")[2]).filter(Boolean));
  for (const it of Object.values(estado.itens)) if (it.chave.startsWith(`ML-${conta}-m-`)) packs.add(it.chave.split("-m-")[1]);
  for (const pack of packs) {
    const m = await ml.chamar(con, "GET", `/messages/packs/${pack}/sellers/${uid}`, { tag: "post_sale", mark_as_read: "false", limit: 10 });
    if (m.conversation_status?.status && m.conversation_status.status !== "active") continue; // bloqueada: não dá para responder
    const msgs: any[] = m.messages ?? []; // a mais nova primeiro
    const doComprador: any[] = [];
    for (const x of msgs) { if (String(x.from?.user_id) === String(uid)) break; doComprador.push(x); }
    if (!doComprador.length) continue;
    const primeira = doComprador[doComprador.length - 1];
    const texto = doComprador.reverse().map((x) => x.text || (x.message_attachments?.length ? "[anexo]" : "")).filter(Boolean).join(" / ");
    saida.push({
      chave: `ML-${conta}-m-${pack}`, canal: "Mercado Livre", conta, tipo: "mensagem pós-venda",
      desde: Date.parse(primeira.message_date?.created ?? primeira.date_created), texto, pedido: pack, painel: `ML-${conta}-m-${pack}`,
    });
  }
  return saida;
}

// ───────────────────────── reclamações do ML ─────────────────────────
// 24/11/2026: reclamações do ML (contas A e B) no mesmo bot. Sem cobrança de 15 min (duram dias e muita
// devolução traz mensagem que nem pede resposta): um aviso por novidade.
//   - reclamação nova: venda, tipo, motivo, se pesa na reputação, situação e a mensagem do cliente;
//   - mensagem nova PARA nós (do cliente ou do mediador do ML) dentro da reclamação;
//   - vez de agir nossa (action_responsible = respondent, ação obrigatória ou revisão da devolução); vira "feito" quando sai.
// Quando a reclamação some das abertas, o aviso de abertura ganha "encerrada" e todos os avisos dela ganham 👌 (pedido do dono, 25/11/2026).
// Busca: /post-purchase/v1/claims/search.
type Rec = {
  atualizado: string; vistas: string[]; vez: boolean; venda: string; tipo: string; abertura?: { msgs: Ids; texto: string }; avisoVez?: Ids;
  outros?: Ids[]; // os últimos avisos de mensagem e de "vez de agir" desta reclamação: ganham 👌 quando ela encerra
};
const guardar = (rec: Rec, ids: Ids) => { rec.outros = [...(rec.outros ?? []), ids].slice(-COBRANCAS_GUARDADAS); return ids; };
const TIPO_REC: Record<string, string> = { returns: "devolução", change: "troca", mediations: "mediação, o ML entrou", cancel_purchase: "cancelamento", fulfillment: "problema na entrega" };
const dataCurta = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" }) : "");
const msgId = (x: any) => String(x.hash ?? `${x.sender_role}-${x.date_created}`);
const textoMsg = (x: any) => `“${html(corta(String(x.message ?? "").trim() || "(sem texto)", 1500))}”${x.attachments?.length ? ` [+${x.attachments.length} anexo(s)]` : ""}`;

async function reclamacoesML(conta: string) {
  const con = await ml.conectar(conta);
  const uid = con.token.user_id;
  const abertas: any[] = [];
  for (let off = 0; off < 500; off += 50) {
    const r = await ml.chamar(con, "GET", "/post-purchase/v1/claims/search", { status: "opened", player_role: "respondent", player_user_id: uid, limit: 50, offset: off, sort: "date_created:desc" });
    abertas.push(...(r.data ?? []));
    if ((r.data ?? []).length < 50) break;
  }
  const todas = (estado.reclamacoes ??= {});
  const base = !todas[conta]; // 1ª vez desta conta: guarda o que já está aberto e manda um resumo só
  const recs = (todas[conta] ??= {});
  const rotulo = `<b>Mercado Livre ${conta}</b> · ${EMPRESA[conta]}`;
  const vezNossa: string[] = [];
  for (const c of abertas) {
    const id = String(c.id);
    const rec = recs[id];
    if (rec && rec.atualizado === String(c.last_updated)) { if (rec.vez) vezNossa.push(id); continue; } // nada mudou
    const d = await ml.chamar(con, "GET", `/post-purchase/v1/claims/${id}/detail`).catch(() => ({} as any));
    const ms: any[] = await ml.chamar(con, "GET", `/post-purchase/v1/claims/${id}/messages`).then((m: any) => (Array.isArray(m) ? m : m.data ?? [])).catch(() => []);
    const paraNos = ms.filter((x) => x.receiver_role === "respondent" && x.sender_role !== "respondent"); // a mais nova primeiro
    const acoes: any[] = (c.players ?? []).find((p: any) => p.role === "respondent")?.available_actions ?? [];
    const vez = d.action_responsible === "respondent" || acoes.some((a) => a.mandatory || /return_review/.test(a.action));
    const prazo = d.due_date ?? acoes.find((a) => a.due_date)?.due_date;
    const situacao = `ℹ️ ${html(d.title || "sem título")}${prazo ? ` · prazo ${dataCurta(prazo)}` : ""}`;
    if (!rec) {
      let venda = String(c.resource_id);
      if (c.resource === "shipment") venda = String((await ml.chamar(con, "GET", `/shipments/${c.resource_id}`).catch(() => null))?.order_id ?? `envio ${c.resource_id}`);
      const tipo = TIPO_REC[c.type] ?? c.type;
      const novo: Rec = { atualizado: String(c.last_updated), vistas: paraNos.map(msgId), vez, venda, tipo };
      recs[id] = novo;
      if (vez) vezNossa.push(id);
      if (base) continue;
      const motivo = await ml.chamar(con, "GET", `/post-purchase/v1/claims/reasons/${c.reason_id}`).catch(() => null);
      const rep = await ml.chamar(con, "GET", `/post-purchase/v1/claims/${id}/affects-reputation`).catch(() => null);
      const doCliente = paraNos.filter((x) => x.sender_role === "complainant");
      const texto = [
        `⚠️ <b>Reclamação nova</b> · ${rotulo}`,
        `🧾 Venda <b>${html(venda)}</b> · reclamação ${id}`,
        `📌 ${html(tipo)}${motivo?.detail ? ` · “${html(motivo.detail)}”` : ` · ${html(c.reason_id ?? "")}`}`,
        rep?.affects_reputation ? `📉 Pesa na reputação: <b>${rep.affects_reputation === "affected" ? "sim" : "não"}</b>` : "",
        situacao,
        doCliente.length ? `💬 Cliente: ${textoMsg(doCliente[0])}` : "",
        vez ? `⏰ <b>Precisa de ação de vocês</b>` : "",
      ].filter(Boolean).join("\n");
      novo.abertura = { msgs: await mandar(texto, { tipo: "reclamacao" }), texto };
      continue;
    }
    // mudou: mensagens novas para nós e troca de vez
    rec.atualizado = String(c.last_updated);
    for (const x of [...paraNos].reverse()) {
      if (rec.vistas.includes(msgId(x))) continue;
      rec.vistas.push(msgId(x));
      const quem = x.sender_role === "mediator" ? "🧑‍⚖️ <b>Mediador do ML escreveu</b>" : "💬 <b>Cliente escreveu na reclamação</b>";
      guardar(rec, await mandar([`${quem} · ${rotulo}`, `🧾 Venda <b>${html(rec.venda)}</b> · reclamação ${id} (${html(rec.tipo)})`, textoMsg(x)].join("\n"), { tipo: "reclamacao" }));
    }
    if (vez && !rec.vez) rec.avisoVez = guardar(rec, await mandar([`⏰ <b>Reclamação: vez de vocês agirem</b> · ${rotulo}`, `🧾 Venda <b>${html(rec.venda)}</b> · reclamação ${id} (${html(rec.tipo)})`, situacao].join("\n"), { tipo: "reclamacao" }));
    if (!vez && rec.vez && rec.avisoVez) await editar(rec.avisoVez, `✅ <b>feito</b> · ${rotulo}\n<s>Reclamação ${id} · venda ${html(rec.venda)}</s>`);
    rec.vez = vez;
    if (vez) vezNossa.push(id);
  }
  // encerradas: saíram da lista de abertas
  const ids = new Set(abertas.map((c) => String(c.id)));
  for (const [id, rec] of Object.entries(recs)) {
    if (ids.has(id)) continue;
    if (rec.abertura) await editar(rec.abertura.msgs, `✅ <b>encerrada</b>\n<s>${rec.abertura.texto}</s>`);
    await reagir([...(rec.abertura ? [rec.abertura.msgs] : []), ...(rec.outros ?? [])]);
    delete recs[id];
  }
  if (base) {
    await mandar([
      `📋 <b>Reclamações abertas agora</b> · ${rotulo}: ${abertas.length}`,
      vezNossa.length ? `⏰ Precisam de ação de vocês: ${vezNossa.map((i) => `${i} (venda ${html(recs[i].venda)})`).join(", ")}` : "Nenhuma esperando ação de vocês.",
      "Daqui em diante aviso cada reclamação nova, cada mensagem nova do cliente ou do mediador e quando for a vez de vocês.",
    ].join("\n"), { silencioso: true, tipo: "reclamacao" });
  }
}

// ───────────────────────── Shopee ─────────────────────────
const ROTULO_SHOPEE: Record<string, string> = {
  image: "[foto]", sticker: "[figurinha]", video: "[vídeo]", product: "[mandou um produto]", item: "[mandou um produto]",
  order: "[mandou um pedido]", faq_liveagent: "[pediu para falar com atendente]", item_list: "[mandou produtos]",
};

/** Lê o histórico e diz se o cliente espera resposta (mensagens dele depois da última resposta humana da loja). */
function analisarShopee(msgs: any[], comprador: number) {
  const doCliente: any[] = [];
  for (const x of msgs) { // a mais nova primeiro
    const doComprador = x.from_id === comprador;
    if (!doComprador && x.status === "normal" && x.source !== "server") break; // resposta de gente da loja
    // do lado do cliente, cartão do sistema e robô vêm da origem "server". O cliente pelo COMPUTADOR (pc_mall_minichat) vem com
    // status "normal", não "user_chat": até 02/12/2026 ele não gerava aviso (7 mensagens numa das lojas). Mesma regra do painel.
    if (doComprador && x.source !== "server" && !/auto_?reply/.test(String(x.status))) doCliente.push(x);
  }
  if (!doCliente.length) return null;
  const primeira = doCliente[doCliente.length - 1];
  const texto = doCliente.reverse().map((x) => (x.message_type === "text" ? x.content?.text : ROTULO_SHOPEE[x.message_type] ?? `[${x.message_type}]`)).filter(Boolean).join(" / ");
  // cartão de pedido que o cliente mandou na conversa (o mais novo): é a venda de que ele está falando
  const pedido = msgs.find((x) => x.content?.order_sn)?.content.order_sn as string | undefined;
  return { tipo: "chat", desde: Number(primeira.created_timestamp) * 1000, texto, comprador: String(comprador), ...(pedido ? { pedido } : {}) };
}

/** Pedidos do comprador na conta nos últimos 30 dias (o mais novo primeiro). A lista da conta fica em cache. */
async function pedidosDoComprador(conta: string, cred: any, token: any, comprador: string, novo: boolean): Promise<string[]> {
  const ps = (estado.pedidosShopee ??= {});
  const velho = (min: number) => !ps[conta] || agora - ps[conta].em > min * 60_000;
  // chat novo de quem não está na lista: pode ter comprado agora há pouco, refaz se a lista tem mais de 1 min
  if (velho(PEDIDOS_SHOPEE_CACHE_MIN) || (novo && !ps[conta]?.porComprador[comprador] && velho(1))) {
    const fim = Math.floor(agora / 1000);
    const sns = new Set<string>();
    for (let ini = fim - PEDIDOS_SHOPEE_DIAS * 86400; ini < fim; ini += 15 * 86400) { // a Shopee aceita no máximo 15 dias por consulta
      let cursor = "";
      for (let pag = 0; pag < 50; pag++) {
        const l = await sp.chamar(cred, token, "GET", "/api/v2/order/get_order_list", {
          time_range_field: "create_time", time_from: String(ini), time_to: String(Math.min(ini + 15 * 86400, fim)), page_size: "100", cursor,
        });
        for (const o of l.order_list ?? []) sns.add(o.order_sn);
        if (!l.more) break;
        cursor = l.next_cursor ?? "";
      }
    }
    const lista = [...sns];
    const achados: { sn: string; comprador: string; criado: number }[] = [];
    for (let i = 0; i < lista.length; i += 50) {
      const d = await sp.chamar(cred, token, "GET", "/api/v2/order/get_order_detail", { order_sn_list: lista.slice(i, i + 50).join(","), response_optional_fields: "buyer_user_id" });
      for (const o of d.order_list ?? []) achados.push({ sn: o.order_sn, comprador: String(o.buyer_user_id), criado: Number(o.create_time) });
    }
    const porComprador: Record<string, string[]> = {};
    for (const a of achados.sort((x, y) => y.criado - x.criado)) (porComprador[a.comprador] ??= []).push(a.sn);
    ps[conta] = { em: agora, porComprador };
  }
  return ps[conta].porComprador[comprador] ?? [];
}

async function coletarShopee(conta: string): Promise<Pendente[]> {
  const { cred, token } = await sp.conectar(conta);
  const r = await sp.chamar(cred, token, "GET", "/api/v2/sellerchat/get_conversation_list", { direction: "older", type: "all", page_size: "40" });
  const saida: Pendente[] = [];
  for (const c of r.conversations ?? []) {
    const ultima = Number(BigInt(c.last_message_timestamp ?? 0) / 1000000n);
    const chave = `SP-${conta}-${c.conversation_id}`;
    // sem movimento há mais de 48 h: sai do cache, e o aviso vira "parei de vigiar" (antes ficava no cache e virava
    // "respondida" sem ninguém ter respondido; corrigido em 26/11/2026)
    if (agora - ultima > JANELA_SHOPEE_H * 3600_000) { delete estado.shopee[chave]; continue; }
    let cache = estado.shopee[chave];
    if (!cache || cache.latest !== String(c.latest_message_id)) {
      const m = await sp.chamar(cred, token, "GET", "/api/v2/sellerchat/get_message", { conversation_id: String(c.conversation_id), page_size: "25" });
      cache = estado.shopee[chave] = { latest: String(c.latest_message_id), pend: analisarShopee(m.messages ?? [], c.to_id) };
    }
    if (!cache.pend) continue;
    const { comprador, ...pend } = cache.pend;
    const p: Pendente = { chave, canal: "Shopee", conta, ...pend, painel: chave }; // no painel: SP-<conta>-<conversa>, igual
    if (!p.pedido && comprador) {
      // sem cartão no chat: o pedido mais novo do mesmo comprador (se a busca falhar, o aviso sai sem o número)
      const sns = await pedidosDoComprador(conta, cred, token, comprador, !estado.itens[chave])
        .catch((e) => { console.error(`pedidos Shopee ${conta}: ${e.message}`); return [] as string[]; });
      if (sns.length) Object.assign(p, { pedido: sns[0], outrosPedidos: sns.length - 1 });
    }
    saida.push(p);
  }
  // cache de conversa que saiu da janela não serve mais
  for (const k of Object.keys(estado.shopee)) if (k.startsWith(`SP-${conta}-`) && !saida.some((p) => p.chave === k) && !(r.conversations ?? []).some((c: any) => k === `SP-${conta}-${c.conversation_id}`)) delete estado.shopee[k];
  return saida;
}

// ───────────────────────── Magalu (01/12/2026) ─────────────────────────
// Perguntas sem resposta (ou com a resposta recusada), chat em que a última fala é do cliente e chamado do SAC em que é a
// vez da loja (waiting_seller). As mensagens do SAC que a Magalu manda trazem o CPF do cliente: no Telegram ele vai escondido.
const semCpf = (s: string) => s.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "«CPF»");
const dataCurtaBR = (n: number) => new Date(n).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

async function coletarMagalu(conta: string): Promise<Pendente[]> {
  const con = await mg.conectar(conta);
  const saida: Pendente[] = [];
  for (const status of ["WAITING_RESPONSE", "RESPONSE_REJECTED"]) {
    const r = await mg.chamar(con, "GET", `${SV_MAGALU}/v0/questions`, { _limit: 100, status });
    for (const q of r.results ?? []) saida.push({
      chave: `MG-${conta}-q-${q.id}`, canal: "Magalu", conta,
      tipo: status === "RESPONSE_REJECTED" ? "pergunta (a Magalu recusou a resposta)" : "pergunta antes da compra",
      desde: Date.parse(q.question?.when_at), texto: String(q.question?.message ?? ""),
      onde: q.subject?.extra?.name ?? q.question?.product?.description, painel: idPerguntaMagalu(conta, q),
    });
  }
  // chat: 30 dias de movimento (a lista diz quem falou por último; as mensagens só são lidas quando foi o cliente)
  const cs = await mg.chamar(con, "GET", `${SV_MAGALU}/v0/conversations`, { _limit: 100, last_interaction_at_start: new Date(agora - 30 * 864e5).toISOString() });
  for (const c of cs.results ?? []) {
    if (c.last_message?.user?.type !== "CUSTOMER") continue;
    const ms = await mg.chamar(con, "GET", `${SV_MAGALU}/v0/conversations/${c.id}/messages`, { _limit: 20 }); // a mais nova primeiro
    const doCliente = [];
    for (const x of ms.results ?? []) { const m = msgMagalu(x); if (m.de === "loja") break; if (m.de === "cliente") doCliente.push(m); }
    if (!doCliente.length) continue;
    doCliente.reverse();
    const chave = `MG-${conta}-c-${c.id}`;
    saida.push({ chave, canal: "Magalu", conta, tipo: "chat", desde: doCliente[0].em, texto: doCliente.map((m) => m.texto).join(" / "),
      onde: produtoNoChatMagalu(ms.results ?? []), painel: chave });
  }
  // SAC: só o que espera a loja
  const ts = await mg.chamar(con, "GET", "/seller/v0/tickets", { _limit: 100, status: "waiting_seller" });
  for (const t of ts.results ?? []) {
    // aviso de atraso no despacho com o pedido já faturado/despachado (ou cancelado): a Magalu demora dias para fechar, mas não há
    // mais nada a fazer (01/12/2026): sai da lista e o aviso vira "resolvido" com o 👌
    if (t.type === "shipping_notification" && t.order?.code) {
      const o = await mg.chamar(con, "GET", "/seller/v1/orders", { _limit: 1, code: String(t.order.code) }).catch(() => null);
      const s = o ? situacaoEntregaMagalu(o.results?.[0]) : null;
      if (s) { resolvidoPor.set(`MG-${conta}-t-${t.id}`, `resolvido: ${RESOLVIDO_SAC[s]}`); continue; }
    }
    const ms = await mg.chamar(con, "GET", `/seller/v0/tickets/${t.id}/messages`, { _limit: 100 }).catch(() => ({ results: [] }));
    const msgs = (ms.results ?? []).map(msgTicket).filter((m: any) => Number.isFinite(m.em));
    const desde = esperandoTicket("waiting_seller", msgs, dataSac(t.updated_at)) ?? agora;
    const novas = msgs.filter((m: any) => m.em >= desde && m.de !== "loja").sort((a: any, b: any) => a.em - b.em);
    const prazo = dataSac(t.due_date);
    const item = t.order?.delivery?.items?.[0];
    const chave = `MG-${conta}-t-${t.id}`;
    saida.push({
      chave, canal: "Magalu", conta, tipo: `SAC (${TIPO_SAC[t.type] ?? t.type ?? "chamado"})`, desde,
      texto: semCpf(novas.map((m: any) => `${m.de === "marketplace" ? "[Magalu] " : ""}${m.texto}`).join(" / ") || "(chamado sem mensagem)"),
      pedido: t.order?.code ? String(t.order.code) : undefined,
      onde: [item?.description ?? item?.name, t.protocol ? `protocolo ${t.protocol}` : "",
        Number.isFinite(prazo) ? `prazo ${dataCurtaBR(prazo)}${prazo < agora ? " (VENCIDO)" : ""}` : ""].filter(Boolean).join(" · "),
      painel: chave,
    });
  }
  return saida;
}

// ───────────────────────── mensagens ─────────────────────────
function cabecalho(p: Pendente) {
  return `<b>${p.canal} ${p.conta}</b> · ${EMPRESA[p.conta] ?? p.conta} · ${p.tipo}${p.pedido ? ` · venda ${html(p.pedido)}` : ""}`;
}
function linhaVenda(p: Pendente) {
  if (p.pedido) return `🧾 Venda <b>${html(p.pedido)}</b>${p.outrosPedidos ? ` (o cliente tem mais ${p.outrosPedidos} pedido(s) nos últimos ${PEDIDOS_SHOPEE_DIAS} dias)` : ""}`;
  if (p.canal === "Shopee") return `🛒 Sem venda: o cliente não comprou nesta loja nos últimos ${PEDIDOS_SHOPEE_DIAS} dias`;
  return "";
}
function textoAviso(p: Pendente) {
  return [
    `🔔 <b>${p.canal} ${p.conta}</b> · ${EMPRESA[p.conta] ?? p.conta} · ${p.tipo}`,
    linhaVenda(p),
    p.onde ? `📦 ${html(corta(p.onde, 120))}` : "",
    `💬 “${html(corta(p.texto || "(sem texto)", 1500))}”`,
    `⏱ esperando há ${duracao(minutos(p.desde))}`,
  ].filter(Boolean).join("\n");
}

// ───────────────────────── lista de cobrança (26/11/2026) ─────────────────────────
function linhaLista(it: Item) {
  const canal = it.canal === "Mercado Livre" ? "ML" : it.canal;
  const venda = it.pedido ? `venda ${html(it.pedido)}` : it.canal === "Shopee" ? "sem venda" : "";
  return [`• <b>${canal} ${it.conta}</b> · ${it.tipo}`, venda, `esperando <b>${duracao(minutos(it.desde))}</b>`].filter(Boolean).join(" · ")
    + `\n   “${html(corta(it.texto || "(sem texto)", 90))}”`;
}
function textoLista(l: Lista) {
  const falta = l.chaves.filter((c) => estado.itens[c]);
  const titulo = !falta.length
    ? "✅ <b>Todos desta lista já foram respondidos</b>"
    : `${l.manha ? "☀️ <b>Bom dia.</b> " : "⏰ "}<b>${falta.length} cliente${falta.length > 1 ? "s" : ""} esperando resposta</b>`;
  const linhas = l.chaves.map((c) => (estado.itens[c] ? l.linhas[c] : `✅ <s>${l.linhas[c].replace(/\n/g, " ")}</s>`));
  return [titulo, ...linhas].join("\n");
}
/** Manda a lista nova com todos que esperam e apaga a anterior: no chat fica só a mais nova. */
async function mandarLista(manha: boolean, silencioso: boolean) {
  const its = Object.values(estado.itens).sort((a, b) => a.desde - b.desde);
  const nova: Lista = { msgs: {}, chaves: its.map((it) => it.chave), linhas: Object.fromEntries(its.map((it) => [it.chave, linhaLista(it)])), manha, respondidas: 0 };
  nova.msgs = await mandar(textoLista(nova), { silencioso, tipo: "lista" });
  if (estado.lista) await apagar(estado.lista.msgs);
  estado.lista = nova;
  for (const it of its) { it.marco = marcoDe(minutos(it.desde)); it.avisos++; it.ultimoAviso = agora; }
}
/** Quem foi respondido sai riscado da lista que está no chat (edição não toca no celular). */
async function atualizarLista() {
  const l = estado.lista;
  if (!l) return;
  const feitas = l.chaves.filter((c) => !estado.itens[c]).length;
  if (feitas === l.respondidas) return;
  l.respondidas = feitas;
  await editar(l.msgs, textoLista(l));
}

// ───────────────────────── rodada ─────────────────────────
/**
 * Quem manda /start no bot entra sozinho na lista (25/11/2026: "qualquer um entra", sem precisar do --configurar).
 * Quem já recebe ganha um aviso sem som com o nome de quem entrou, para um estranho não passar despercebido.
 * Os updates lidos são confirmados (offset): cada /start é tratado uma vez só.
 */
async function novosInscritos() {
  const { chats } = lerTelegram();
  const ups: any[] = await telegram("getUpdates", { timeout: 0, allowed_updates: ["message"] });
  let ultimo = 0;
  for (const u of ups) {
    ultimo = Math.max(ultimo, u.update_id);
    const m = u.message;
    if (!m || m.chat?.type !== "private" || !/^\/start\b/i.test(m.text ?? "")) continue;
    const id = String(m.chat.id);
    if (chats.includes(id)) continue;
    const nome = [m.chat.first_name, m.chat.last_name].filter(Boolean).join(" ") || m.chat.username || "?";
    const linhas = readFileSync(ARQ_TELEGRAM, "utf8").split(/\r?\n/).filter((l) => l.trim());
    writeFileSync(ARQ_TELEGRAM, [...linhas.map((l) => (/^\s*\d{6,}:/.test(l) ? `token: ${l.trim()}` : l)), `chat: ${id}`].join("\n") + "\n");
    console.log(`novo inscrito: ${nome}`);
    await telegram("sendMessage", { chat_id: id, parse_mode: "HTML",
      text: "✅ <b>Aviso do chat ligado.</b>\nQuando um cliente do Mercado Livre (A, B), da Shopee (A, B, C) ou da Magalu (A, C) mandar mensagem e estiver esperando resposta, chega aqui: a conta e a empresa, o número da venda e a mensagem dele." })
      .catch((e) => console.error(`boas-vindas para ${nome}: ${e.message}`));
    for (const c of chats) await telegram("sendMessage", { chat_id: c, text: `🔔 ${nome} começou a receber os avisos do chat.`, disable_notification: true }).catch(() => {});
    chats.push(id);
  }
  if (ultimo) await telegram("getUpdates", { offset: ultimo + 1, timeout: 0 });
}

async function rodada() {
  if (!simular) await novosInscritos().catch((e) => console.error(`novos inscritos: ${e.message}`)); // nunca derruba a rodada
  const atuais = new Map<string, Pendente>();
  const lidas = new Set<string>(); // contas que responderam nesta rodada (só nelas dá para dar item como resolvido)
  let puladas = 0; // contas que não precisavam ser lidas nesta rodada (canal lido com intervalo maior); no log contam como lidas
  const tarefas = [
    ...CONTAS_ML.map((c) => ({ rotulo: `Mercado Livre ${c}`, prefixo: `ML-${c}-`, ir: () => coletarML(c) })),
    // reclamações: só avisos por novidade (nenhum item entra na cobrança)
    ...CONTAS_ML.map((c) => ({ rotulo: `Reclamações ML ${c}`, prefixo: `MLR-${c}-`, ir: async () => { await reclamacoesML(c); return [] as Pendente[]; } })),
    ...CONTAS_SHOPEE.map((c) => ({ rotulo: `Shopee ${c}`, prefixo: `SP-${c}-`, ir: () => coletarShopee(c) })),
    ...CONTAS_MAGALU.map((c) => ({ rotulo: `Magalu ${c}`, prefixo: `MG-${c}-`, ir: () => coletarMagalu(c) })),
  ];
  for (const t of tarefas) {
    try {
      const lista: Pendente[] | null = await t.ir();
      if (!lista) { puladas++; continue; } // rodada sem leitura desta conta (canal lido com intervalo maior): nada some, nada é dado como respondido
      for (const p of lista) atuais.set(p.chave, p);
      lidas.add(t.prefixo);
      const f = estado.falhas[t.rotulo];
      if (f?.avisou) await mandar(`✅ Voltei a ler <b>${t.rotulo}</b>.`, { silencioso: true, tipo: "falha" });
      delete estado.falhas[t.rotulo];
    } catch (e: any) {
      const f = (estado.falhas[t.rotulo] ??= { seguidas: 0, desde: agora });
      f.seguidas++;
      console.error(`${t.rotulo}: ${e.message}`);
      // 07/12/2026: a Magalu ficou de sexta a segunda sem leitura e este aviso repetiu de hora em hora,
      // com som e de madrugada (~136 por pessoa); virou ruído e ninguém agiu no fim de semana. Agora o 1º sai na hora (à
      // noite, sem som) e ele repete a cada 4 h, só de dia (das 7h às 22h).
      const noiteAgora = ehNoite(horaBR());
      if (f.seguidas >= FALHAS_PARA_AVISAR && (!f.avisou || (!noiteAgora && agora - f.avisou >= REPETIR_FALHA))) {
        const desde = f.desde
          ? `desde ${new Date(f.desde).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`
          : `há ${f.seguidas} rodadas`;
        await mandar(`⚠️ <b>Vigia sem enxergar ${t.rotulo}</b> ${desde}.\nAté voltar, confira esse chat na mão. (Repito a cada 4 h, só de dia.)\nErro: ${html(corta(e.message, 300))}`, { silencioso: noiteAgora, tipo: "falha" });
        f.avisou = agora;
      }
    }
  }

  const hora = horaBR();
  const noite = ehNoite(hora);
  // novos: o aviso do cliente sai na hora (de madrugada, sem som). A cobrança é a lista, mais abaixo.
  const novosAgora = new Set<string>();
  for (const p of [...atuais.values()].sort((a, b) => a.desde - b.desde)) {
    const it = estado.itens[p.chave];
    if (!it) {
      const botao = PAINEL_URL && p.painel ? { texto: "💬 Responder no painel", url: `${PAINEL_URL}/?c=${encodeURIComponent(p.painel)}` } : undefined;
      const msgs = await mandar(textoAviso(p), { silencioso: noite, tipo: "aviso", botao });
      estado.itens[p.chave] = { ...p, msgs, avisos: 1, ultimoAviso: agora, marco: marcoDe(minutos(p.desde)) };
      novosAgora.add(p.chave);
      continue;
    }
    Object.assign(it, { texto: p.texto, desde: p.desde, onde: p.onde ?? it.onde, pedido: it.pedido ?? p.pedido });
    it.marco ??= marcoDe(minutos(p.desde)); // item de antes de 26/11/2026: começa do marco em que está
  }
  // respondidas (só em conta que foi lida agora; conta com erro mantém o que tinha)
  for (const [chave, it] of Object.entries(estado.itens)) {
    if (atuais.has(chave) || ![...lidas].some((pre) => chave.startsWith(pre))) continue;
    const min = minutos(it.desde);
    const corpo = textoAviso(it).replace(/⏱ esperando há .*/, "").trim();
    if (chave.startsWith("SP-") && !estado.shopee[chave]) {
      // saiu da janela sem ninguém responder: não é "respondida"
      await editar(idsDe(it), `⚫ <b>parei de vigiar</b>: ${JANELA_SHOPEE_H} h sem resposta nem movimento\n${corpo}`);
      delete estado.itens[chave];
      continue;
    }
    const motivo = resolvidoPor.get(chave); // ex.: aviso de atraso com o pedido já faturado na Magalu
    await editar(idsDe(it), motivo
      ? `✅ <b>${motivo}</b> (aberto há ${duracao(min)})\n<s>${corpo}</s>`
      : `✅ <b>respondida</b> (cliente esperou ${duracao(min)})\n<s>${corpo}</s>`);
    await reagir([idsDe(it), ...(it.cobrancas ?? [])]);
    estado.historico.push({ dia: hojeBR(), canal: it.canal, conta: it.conta, tipo: it.tipo, min });
    delete estado.itens[chave];
  }

  // lista de cobrança: uma mensagem com todos que esperam, só nos marcos e de manhã (cobranca.ts)
  // Erro aqui nunca derruba a rodada: sem gravar o estado, o aviso novo desta rodada sairia de novo no minuto seguinte.
  try {
    const esperas = Object.values(estado.itens).filter((it) => !novosAgora.has(it.chave)).map((it) => ({ min: minutos(it.desde), marco: it.marco }));
    const motivo = COBRAR ? quandoCobrar(esperas, hora, hojeBR(), estado.listaManha) : null;
    if (!noite) estado.listaManha = hojeBR(); // a lista da manhã é decidida uma vez por dia, tenha alguém esperando ou não
    if (motivo) await mandarLista(motivo === "manha", false);
    else await atualizarLista();
  } catch (e: any) { console.error(`lista de cobrança: ${e.message}`); }

  // resumo de ontem às 8 h
  if (primeiraVez) estado.ultimoResumo = hojeBR();
  if (horaBR() >= HORA_RESUMO && estado.ultimoResumo !== hojeBR()) {
    const ontem = hojeBR(agora - 86400_000);
    const h = estado.historico.filter((x) => x.dia === ontem);
    const linhas: string[] = [];
    const grupos = new Map<string, number[]>();
    for (const x of h) grupos.set(`${x.canal} ${x.conta}`, [...(grupos.get(`${x.canal} ${x.conta}`) ?? []), x.min]);
    for (const [g, mins] of [...grupos].sort()) {
      const media = Math.round(mins.reduce((a, b) => a + b, 0) / mins.length);
      linhas.push(`• ${g}: ${mins.length} respondida(s), média ${duracao(media)}, pior ${duracao(Math.max(...mins))}`);
    }
    const abertos = Object.values(estado.itens);
    await mandar([
      `📋 <b>Vigia do chat: resumo de ontem (${ontem.split("-").reverse().join("/")})</b>`,
      linhas.length ? linhas.join("\n") : "Nenhuma mensagem de cliente chegou ontem.",
      abertos.length ? `\n🔴 Esperando agora: ${abertos.length}` : "\n🟢 Ninguém esperando agora.",
    ].join("\n"), { silencioso: true, tipo: "resumo" });
    estado.ultimoResumo = hojeBR();
  }
  const limite = hojeBR(agora - 31 * 86400_000);
  estado.historico = estado.historico.filter((x) => x.dia >= limite);

  if (!simular) writeFileSync(ARQ_ESTADO, JSON.stringify(estado, null, 1));
  // enviadas=aviso:1,lista:1 só quando mandou algo (1 = o que cada pessoa recebe); serve para medir o volume de mensagens
  const env = Object.entries(enviadas).map(([t, n]) => `${t}:${n}`).join(",");
  const resumo = `${new Date(agora).toISOString()} esperando=${atuais.size} lidas=${lidas.size + puladas}/${tarefas.length}${env ? ` enviadas=${env}` : ""}`;
  console.log(resumo);
  if (!simular) appendFileSync(join(DADOS, "rodadas.log"), resumo + "\n");
}

async function configurar() {
  const { chats } = lerTelegram();
  const eu = await telegram("getMe", {});
  const atualizacoes: any[] = await telegram("getUpdates", { timeout: 0 });
  const vistos = new Map<string, string>();
  for (const u of atualizacoes) {
    const c = u.message?.chat ?? u.my_chat_member?.chat ?? u.channel_post?.chat;
    if (c) vistos.set(String(c.id), c.title || [c.first_name, c.last_name].filter(Boolean).join(" ") || c.username || "?");
  }
  console.log(`Bot: @${eu.username}`);
  if (!vistos.size) return console.log(`Nenhuma mensagem nova no bot. Abra o @${eu.username} no Telegram, toque em Iniciar (/start) e rode de novo.`);
  const [id, nome] = [...vistos].at(-1)!; // o último que falou com o bot (um grupo, se ele foi adicionado num grupo)
  if (chats.includes(id)) return console.log(`O chat de ${nome} já está configurado.`);
  // acrescenta o chat (cada pessoa que deu /start recebe); token solto numa linha ganha o "token: "
  const linhas = readFileSync(ARQ_TELEGRAM, "utf8").split(/\r?\n/).filter((l) => l.trim());
  writeFileSync(ARQ_TELEGRAM, [...linhas.map((l) => (/^\s*\d{6,}:/.test(l) ? `token: ${l.trim()}` : l)), `chat: ${id}`].join("\n") + "\n");
  console.log(`Chat gravado: ${nome}${chats.length ? ` (agora são ${chats.length + 1} chats)` : ""}`);
  await telegram("sendMessage", { chat_id: id, parse_mode: "HTML",
    text: "✅ <b>Aviso do chat ligado.</b>\nQuando um cliente do Mercado Livre (A, B), da Shopee (A, B, C) ou da Magalu (A, C) mandar mensagem e estiver esperando resposta, chega aqui: a conta e a empresa, o número da venda e a mensagem dele." });
  console.log("Mensagem de teste enviada.");
}

if (Bun.argv.includes("--configurar")) await configurar();
else await rodada();
