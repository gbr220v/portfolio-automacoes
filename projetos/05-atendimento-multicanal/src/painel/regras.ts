// regras.ts — transforma o que cada API devolve em conversa + balões (sem rede, para dar para testar).
// Mesma regra do vigia do Telegram (../vigia/vigia.ts): o cliente "está esperando" quando falou depois da última
// resposta de GENTE da loja. Resposta automática da Shopee (auto_reply, offwork_autoreply, origem "server") não conta.

import { createHash } from "node:crypto";

// marketplace = mensagem da própria plataforma para a loja (SAC da Magalu): pede resposta, mas não é o cliente
export type De = "cliente" | "loja" | "robo" | "sistema" | "marketplace";
export type Msg = {
  id: string; de: De; texto: string; em: number; // em = milissegundos
  tipo: "texto" | "foto" | "anexo" | "pedido" | "produto" | "aviso";
  url?: string; // foto da Shopee (link público) ou anexo do ML (passa pelo servidor, que tem o token)
  pergunta?: string; // ML: id da pergunta (a resposta vai para ela)
  // Shopee: conversa do cliente com o assistente automático da Shopee, que chega à loja dentro do bundle_message quando ele pede
  // atendente. Aparece na tela, mas não conta na espera (o vigia do Telegram não vê essas mensagens). 02/12/2026
  assistente?: boolean;
};
export type Canal = "ML" | "SP" | "MG"; // a extensão da Amazon (lida por e-mail) fica fora deste recorte
export type Tipo = "pergunta" | "posvenda" | "chat" | "sac";
export type Conversa = {
  id: string; canal: Canal; conta: string; tipo: Tipo;
  cliente: string; clienteId: string;
  pedido?: string; anuncio?: string; anuncioId?: string;
  ultimaEm: number; esperandoDesde: number | null;
  podeResponder: boolean; bloqueio?: string; limite: number;
  alvo: Record<string, any>; // o que o envio precisa (pack, comprador, perguntas sem resposta...)
};

export const NOME_CANAL: Record<Canal, string> = { ML: "Mercado Livre", SP: "Shopee", MG: "Magalu" };
export const EMPRESA: Record<string, string> = { A: "Loja A", B: "Loja B", C: "Loja C" };

/** Desde quando o cliente espera: a 1ª fala dele depois da última resposta de gente da loja (null = ninguém esperando). */
export function esperandoDesde(msgs: Msg[]): number | null {
  const ordem = [...msgs].sort((a, b) => a.em - b.em);
  let desde: number | null = null;
  for (const m of ordem) {
    if (m.assistente) continue;
    if (m.de === "loja") desde = null;
    else if (m.de === "cliente" && desde === null) desde = m.em;
  }
  return desde;
}

// ───────────── Shopee ─────────────
const ROTULO_SHOPEE: Record<string, string> = {
  sticker: "[figurinha]", video: "[vídeo]", item_list: "[mandou produtos]", faq_liveagent: "pediu para falar com um atendente",
  bundle_message: "aviso automático da Shopee", logistics_info_card: "aviso de entrega da Shopee", logistics_card: "aviso de entrega da Shopee",
  notification: "aviso automático da Shopee",
};
/** Tipo que o painel ainda não conhece: nada de nome técnico na tela. */
const rotuloShopee = (tipo: string, de: De) =>
  ROTULO_SHOPEE[tipo] ?? (de === "cliente" ? "[mensagem que o painel não mostra: veja na Shopee]" : "aviso automático da Shopee");

/** Texto das mensagens que têm texto. O assistente da Shopee escreve em extended_markdown, rich_text (HTML; o plain_text vem
 *  limpo), faq_liveagent_prompt (uma cópia por idioma) e bot_text_with_suggestion_card. Conferido em 02/12/2026. */
function textoShopee(tipo: string, c: any): string {
  if (tipo === "rich_text") return String(c.plain_text || String(c.text ?? "").replace(/<[^>]*>/g, "")).trim();
  if (tipo === "faq_liveagent_prompt") {
    const l: any[] = c.live_agent_text ?? [];
    return String((l.find((x) => /^pt/i.test(String(x.lang))) ?? l[0])?.text ?? "");
  }
  if (tipo === "bot_text_with_suggestion_card") return String(c.comparison_summary ?? "");
  return String(c.text ?? "");
}
const TEXTO_SHOPEE = new Set(["text", "extended_markdown", "rich_text", "faq_liveagent_prompt", "bot_text_with_suggestion_card"]);
const linkProdutoShopee = (c: any) => (c.item_id && c.shop_id ? `https://shopee.com.br/product/${c.shop_id}/${c.item_id}` : undefined);
/** Nome do produto do cartão: o que veio no próprio cartão, o nome lido do anúncio (`nomes`, por item_id) ou o número. */
const nomeProdutoShopee = (c: any, nomes: Record<string, string>) =>
  String(c.item_card_v2?.name?.text || nomes[String(c.item_id)] || `Produto ${c.item_id ?? ""}`.trim());
/** Preço que o cliente vê no cartão (a Shopee manda em centésimos de milésimo: "8990000" = R$ 89,90). */
function precoCartaoShopee(p: any): string {
  const v = Number(p?.discount_price) / 1e5;
  if (!(v > 0)) return "";
  return `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${p.applied_pix_discount ? " no Pix" : ""}`;
}

/** Uma mensagem da Shopee (get_message) virando balão. `comprador` = to_id da conversa.
 *  `assistente`: veio de dentro do bundle_message (conversa com o assistente da Shopee); `nomes`: nome do anúncio por item_id. */
export function msgShopee(x: any, comprador: number, opc: { assistente?: boolean; nomes?: Record<string, string> } = {}): Msg {
  const doCliente = Number(x.from_id) === Number(comprador);
  // dentro do bundle, o que sai do lado da loja é o assistente da Shopee (origem "unkown", status "normal"), nunca gente
  const robo = !doCliente && (opc.assistente || x.source === "server" || /auto_?reply/.test(String(x.status)));
  // do lado do cliente, o que é do sistema vem da origem "server" (bundle_message, notification, auto_reply). O cliente que escreve
  // pelo COMPUTADOR (origem pc_mall_minichat) vem com status "normal", não "user_chat": antes de 02/12/2026 ele não contava como
  // esperando (7 mensagens numa das lojas sem aviso). Levantamento das 3 contas em 02/12: nenhum outro caso do cliente com outra origem.
  const sistemaDoCliente = x.source === "server" || /auto_?reply/.test(String(x.status));
  const de: De = doCliente ? (sistemaDoCliente ? "sistema" : "cliente") : robo ? "robo" : "loja";
  const base = { id: String(x.message_id), em: Number(x.created_timestamp) * 1000, ...(opc.assistente ? { assistente: true } : {}) };
  const c = x.content ?? {};
  const nomes = opc.nomes ?? {};
  const tipo = String(x.message_type);
  if (TEXTO_SHOPEE.has(tipo)) {
    const texto = textoShopee(tipo, c);
    if (texto) return { ...base, de, tipo: "texto", texto };
  }
  switch (tipo) {
    case "image": return { ...base, de, tipo: "foto", texto: "", url: c.url ?? c.thumb_url };
    // foto com legenda (02/12/2026: aparecia como "mensagem que o painel não mostra")
    case "image_with_text": return { ...base, de, tipo: "foto", texto: String(c.text ?? ""), url: c.image_url || c.url || undefined };
    case "order": return { ...base, de, tipo: "pedido", texto: `Pedido ${c.order_sn ?? ""}`.trim() };
    case "item": case "product":
      return { ...base, de, tipo: "produto", texto: nomeProdutoShopee(c, nomes), url: linkProdutoShopee(c) };
    // convite de compra que a loja manda (produto + variação + preço que o cliente vê)
    case "chat_order_invitation_card": {
      const card = c.item_card_v2 ?? {};
      const modelo = (card.item_model_v2 ?? []).find((m: any) => String(m.model_id) === String(c.model_id)) ?? card.item_model_v2?.[0];
      const variacao = String(modelo?.name?.text ?? "").split(",").map((s) => s.trim()).filter(Boolean).join(" / ");
      const preco = precoCartaoShopee(modelo?.display_price ?? card.display_price);
      return { ...base, de, tipo: "produto", url: linkProdutoShopee(c),
        texto: [`Convite para comprar: ${nomeProdutoShopee(c, nomes)}`, variacao, preco].filter(Boolean).join(" · ") };
    }
    // pedir atendente conta como fala do cliente (o vigia do Telegram também conta)
    case "faq_liveagent": return { ...base, de, tipo: "aviso", texto: `O cliente ${ROTULO_SHOPEE.faq_liveagent}` };
    case "bundle_message": return { ...base, de, tipo: "aviso", texto: "O assistente automático da Shopee passou a conversa para a loja" };
    default: return { ...base, de, tipo: "aviso", texto: rotuloShopee(tipo, de) };
  }
}

/** Produto mais recente citado na conversa (cartão, convite ou o anúncio de onde o cliente veio, no bundle). Só da própria loja. */
export function produtoNoChatShopee(raw: any[], loja: number | string): string | undefined {
  for (const x of [...raw].sort((a, b) => Number(b.created_timestamp) - Number(a.created_timestamp))) {
    const item = x.content?.item_id ?? x.source_content?.item_id;
    if (item && String(x.content?.shop_id ?? loja) === String(loja)) return String(item);
  }
  return undefined;
}

/** Número do pedido que o cliente mandou no chat (o cartão mais novo). */
export const pedidoNoChatShopee = (raw: any[]): string | undefined =>
  [...raw].sort((a, b) => Number(b.created_timestamp) - Number(a.created_timestamp)).find((x) => x.content?.order_sn)?.content.order_sn;

// ───────────── Mercado Livre ─────────────
/** Perguntas (questions/search) agrupadas por anúncio + comprador: cada grupo vira uma conversa. */
export function conversasDePerguntas(perguntas: any[], conta: string): { id: string; item: string; comprador: string; msgs: Msg[]; pendentes: string[] }[] {
  const grupos = new Map<string, any[]>();
  for (const p of perguntas) {
    if (!p?.from?.id || !p.item_id) continue;
    const k = `ML-${conta}-p-${p.item_id}-${p.from.id}`;
    grupos.set(k, [...(grupos.get(k) ?? []), p]);
  }
  return [...grupos].map(([id, ps]) => {
    const msgs: Msg[] = [];
    const pendentes: string[] = [];
    for (const p of ps.sort((a, b) => Date.parse(a.date_created) - Date.parse(b.date_created))) {
      const status = String(p.status);
      if (/DELETED|BANNED|DISABLED/.test(status)) continue; // apagada ou bloqueada pelo ML: não aparece para o cliente
      msgs.push({ id: `q${p.id}`, de: "cliente", tipo: "texto", texto: String(p.text ?? ""), em: Date.parse(p.date_created), pergunta: String(p.id) });
      if (p.answer?.text) msgs.push({ id: `a${p.id}`, de: "loja", tipo: "texto", texto: String(p.answer.text), em: Date.parse(p.answer.date_created) });
      else if (status === "UNANSWERED") pendentes.push(String(p.id));
    }
    return { id, item: String(ps[0].item_id), comprador: String(ps[0].from.id), msgs, pendentes };
  }).filter((g) => g.msgs.length);
}

/** Pergunta do ML: espera desde a pergunta sem resposta mais antiga. CLOSED_UNANSWERED/UNDER_REVIEW não entram em `pendentes`. */
export function esperandoPerguntas(msgs: Msg[], pendentes: string[]): number | null {
  if (!pendentes.length) return null;
  const primeira = msgs.find((m) => m.pergunta === pendentes[0]);
  return primeira?.em ?? null;
}

/** Mensagem pós-venda do ML virando balão. `vendedor` = user_id da conta. */
export function msgML(x: any, vendedor: string | number, conta: string): Msg[] {
  const de: De = String(x.from?.user_id) === String(vendedor) ? "loja" : "cliente";
  const em = Date.parse(x.message_date?.created ?? x.message_date?.received ?? x.date_created);
  const saida: Msg[] = [];
  const texto = String(x.text ?? "").trim();
  if (texto) saida.push({ id: String(x.id), de, tipo: "texto", texto, em });
  for (const [i, a] of (x.message_attachments ?? []).entries()) {
    const foto = /^image\//.test(String(a.type)) || /\.(jpe?g|png|webp|gif)$/i.test(String(a.filename));
    saida.push({ id: `${x.id}-${i}`, de, tipo: foto ? "foto" : "anexo", texto: foto ? "" : String(a.original_filename ?? "anexo"), em,
      url: `/anexo/ML/${conta}/${encodeURIComponent(String(a.filename))}` });
  }
  if (x.message_moderation?.status && !/clean|non_moderated/.test(x.message_moderation.status) && saida[0])
    saida[0].texto += `\n(⚠ moderada pelo ML: ${x.message_moderation.status}${x.message_moderation.reason ? `, ${x.message_moderation.reason}` : ""})`;
  return saida;
}

/** Por que o ML não deixa responder (conversation_status). */
export function motivoBloqueioML(st: any): string | undefined {
  if (!st?.status || st.status === "active") return undefined;
  const sub = String(st.substatus ?? "");
  if (/mediation/.test(sub)) return "Em mediação: o ML bloqueou a conversa. Responda pela reclamação.";
  if (/time|expired/.test(sub)) return "O prazo para conversar sobre esta venda acabou.";
  if (/cancel/.test(sub)) return "Venda cancelada: o ML bloqueou a conversa.";
  if (/fulfillment|shipping/.test(sub)) return "O ML bloqueou a conversa por causa do envio.";
  return `O ML bloqueou esta conversa (${sub || st.status}).`;
}

// ───────────── Magalu (01/12/2026) ─────────────
// Perguntas e Conversas: https://services.magalu.com/v0/...; SAC: https://api.magalu.com/seller/v0/tickets.
// Specs: https://developers.magalu.com/llms.txt

/** Id da conversa de perguntas da Magalu: anúncio + cliente. O cliente vem pelo e-mail, que NÃO pode ir para o id (o id vai
 *  no link do botão do Telegram), então entra um resumo dele. O vigia (../vigia) usa a mesma função para o botão. */
export function idPerguntaMagalu(conta: string, q: any): string {
  const cliente = String(q?.question?.owner?.external_id ?? q?.question?.owner?.name ?? "?");
  return `MG-${conta}-q-${q?.subject?.id ?? "x"}-${createHash("sha1").update(cliente).digest("hex").slice(0, 10)}`;
}

/** Perguntas da Magalu agrupadas por anúncio + cliente (como no ML). WAITING_RESPONSE e RESPONSE_REJECTED pedem resposta. */
export function conversasDePerguntasMagalu(perguntas: any[], conta: string) {
  const grupos = new Map<string, any[]>();
  for (const q of perguntas) {
    if (!q?.id || !q.question) continue;
    const k = idPerguntaMagalu(conta, q);
    grupos.set(k, [...(grupos.get(k) ?? []), q]);
  }
  return [...grupos].map(([id, qs]) => {
    const msgs: Msg[] = [];
    const pendentes: string[] = [];
    let emAnalise = 0;
    for (const q of qs.sort((a, b) => Date.parse(a.question.when_at) - Date.parse(b.question.when_at))) {
      const st = String(q.status);
      if (/DELETED|^REJECTED/.test(st)) continue; // apagada ou recusada pela Magalu: o cliente não vê
      msgs.push({ id: `q${q.id}`, de: "cliente", tipo: "texto", texto: String(q.question.message ?? ""), em: Date.parse(q.question.when_at), pergunta: String(q.id) });
      if (q.answer?.message) msgs.push({ id: `a${q.id}`, de: "loja", tipo: "texto", em: Date.parse(q.answer.when_at ?? q.question.when_at),
        texto: String(q.answer.message) + (st === "RESPONSE_REJECTED" ? "\n(⚠ a Magalu recusou esta resposta: responda de novo)" : "") });
      if (st === "WAITING_RESPONSE" || st === "RESPONSE_REJECTED") pendentes.push(String(q.id));
      else if (st === "NEW" || st === "WAITING_MODERATION") emAnalise++;
    }
    const q0 = qs[0];
    return {
      id, msgs, pendentes, emAnalise,
      cliente: String(q0.question.owner?.name ?? "Cliente"),
      clienteId: id.split("-").pop()!,
      produto: String(q0.subject?.extra?.name ?? q0.question.product?.description ?? q0.subject?.id ?? ""),
      url: typeof q0.subject?.extra?.url === "string" ? q0.subject.extra.url.replace(/(\.com\.br)\/\/+/, "$1/") : undefined,
    };
  }).filter((g) => g.msgs.length);
}

/** Mensagem do chat da Magalu. O cliente vem em from_user (CUSTOMER); a da loja vem com to_user = SELLER e from_user vazio. */
export function msgMagalu(x: any): Msg {
  const id = String(x.id);
  const em = Date.parse(x.when_at);
  const campo = (n: string) => (x.custom_fields ?? []).find((f: any) => f?.name === n)?.value;
  // cartão automático de quando o cliente abre o chat pelo anúncio
  if (x.integration && String(x.content) === "PRODUCT_MESSAGE")
    return { id, de: "sistema", tipo: "aviso", texto: `O cliente abriu o chat pelo anúncio: ${campo("productTitle") ?? campo("productId") ?? "produto"}`, em };
  const de: De = x.from_user?.type === "CUSTOMER" ? "cliente" : x.to_user?.type === "SELLER" || x.from_user?.type === "SELLER" ? "loja" : "sistema";
  let texto = String(x.content ?? "").trim();
  const anexos = Array.isArray(x.attachments) ? x.attachments.length : 0;
  if (anexos) texto += `${texto ? "\n" : ""}[${anexos} anexo(s): veja na Magalu]`;
  if (x.moderation?.status && !/APPROVED/.test(String(x.moderation.status))) texto += `\n(⚠ moderação da Magalu: ${x.moderation.status})`;
  return { id, de, tipo: "texto", texto: texto || "(sem texto)", em };
}
/** Produto do chat: o último cartão de anúncio que o cliente mandou. */
export const produtoNoChatMagalu = (raw: any[]): string | undefined => {
  for (const x of [...raw].sort((a, b) => Date.parse(b.when_at) - Date.parse(a.when_at)))
    if (x.integration && String(x.content) === "PRODUCT_MESSAGE") return (x.custom_fields ?? []).find((f: any) => f?.name === "productTitle")?.value;
  return undefined;
};

export const TIPO_SAC: Record<string, string> = {
  cancellation: "cancelamento", shipping: "entrega", shipping_notification: "aviso de entrega", feedback: "avaliação",
  general: "dúvida geral", payment: "pagamento", return: "devolução", exchange: "troca", product: "produto", invoice: "nota fiscal",
};
export const SITUACAO_SAC: Record<string, string> = {
  waiting_seller: "esperando vocês", waiting_customer: "esperando o cliente", waiting_marketplace: "com a Magalu",
  waiting_rating: "esperando a avaliação do cliente", waiting_return_info: "esperando dados da devolução",
  waiting_item_return: "esperando o produto voltar", waiting_banking_account: "esperando a conta do cliente",
  waiting_customer_complement: "esperando o cliente completar", waiting_rating_complement: "esperando a avaliação do cliente",
  waiting_customer_close_ticket: "esperando o cliente encerrar", closed: "encerrado",
};
/** Datas do SAC vêm sem fuso ("2026-11-27T11:09:31"): tratadas como UTC (o horário dos outros campos da Magalu é UTC). */
export const dataSac = (s: any): number => (typeof s === "string" && s ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`) : NaN);

/** Mensagem do SAC da Magalu: o remetente é o cliente, a loja ou a própria Magalu (channel). */
export function msgTicket(x: any): Msg {
  const tipo = String(x.sender?.type ?? "");
  const de: De = tipo === "customer" ? "cliente" : tipo === "seller" ? "loja" : "marketplace";
  let texto = String(x.message ?? "").trim();
  const anexos = Array.isArray(x.attachments) ? x.attachments.length : 0;
  if (anexos) texto += `${texto ? "\n" : ""}[${anexos} anexo(s): veja no SAC da Magalu]`;
  if (x.moderation?.status && /block|reject/i.test(String(x.moderation.status))) texto += `\n(⚠ moderação da Magalu: ${x.moderation.status})`;
  return { id: String(x.id), de, tipo: "texto", texto: texto || "(sem texto)", em: dataSac(x.created_at) };
}

/** SAC: só espera quando a Magalu diz que é a vez da loja (waiting_seller), desde a 1ª fala depois da última resposta nossa. */
export function esperandoTicket(status: string, msgs: Msg[], atualizado: number): number | null {
  if (status !== "waiting_seller") return null;
  let desde: number | null = null;
  for (const m of [...msgs].sort((a, b) => a.em - b.em)) {
    if (m.de === "loja") desde = null;
    else if ((m.de === "cliente" || m.de === "marketplace") && desde === null) desde = m.em;
  }
  return desde ?? (Number.isFinite(atualizado) ? atualizado : Date.now());
}

/** A quem a resposta do SAC vai: a quem falou por último com a loja (cliente ou Magalu). */
export function destinoTicket(msgs: Msg[]): "customer" | "channel" {
  const ultima = [...msgs].sort((a, b) => b.em - a.em).find((m) => m.de === "cliente" || m.de === "marketplace");
  return ultima?.de === "marketplace" ? "channel" : "customer";
}

/** Aviso de atraso no despacho (SAC shipping_notification): a Magalu NÃO fecha o chamado quando o pedido é faturado (em 19/11/2026
 *  um chamado ficou aberto 10 dias depois do despacho). Com a entrega faturada, despachada ou entregue (ou o pedido cancelado), não
 *  há mais nada a fazer: o painel tira da fila e o vigia dá o aviso por resolvido (pedido do dono, 01/12/2026). `pedido` = item de
 *  GET /seller/v1/orders. */
export function situacaoEntregaMagalu(pedido: any): "despachado" | "cancelado" | null {
  const sts = (pedido?.deliveries ?? []).map((d: any) => String(d?.status ?? "").toLowerCase()).filter(Boolean);
  if (sts.some((s: string) => ["invoiced", "shipped", "delivered"].includes(s))) return "despachado";
  if (sts.length && sts.every((s: string) => /^cancel/.test(s))) return "cancelado";
  return null;
}
export const RESOLVIDO_SAC = {
  despachado: "pedido já faturado/despachado na Magalu",
  cancelado: "pedido cancelado na Magalu",
} as const;
