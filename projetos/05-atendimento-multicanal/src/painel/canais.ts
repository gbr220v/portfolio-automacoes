// canais.ts — lê as conversas do Mercado Livre (A, B), da Shopee (A, B, C) e da Magalu (A, C) e envia as respostas.
// (A extensão da Amazon, que lê as mensagens dos compradores por e-mail via Apps Script, fica fora deste recorte.)
//
// LEITURA não marca como lido (mark_as_read=false no ML): o vigia do Telegram (../vigia) acha as conversas novas pelo "não
// lido". A exceção é a conversa já respondida (última mensagem da loja): o painel dá baixa nela no ML (baixaML) e no chat
// da Magalu (baixaMagalu). Na Shopee a resposta pelo painel já deixa a conversa lida.
// ENVIO só sai com PAINEL_ENVIO ligado ("todos" ou a lista de tipos: pergunta,posvenda,chat). Desligado, a tela mostra a
// caixa de resposta travada. Assim dá para ligar canal por canal, com o 1º envio de teste combinado com a equipe.
import * as ml from "../../../../compartilhado/canais/mercadolivre.ts";
import * as mg from "../../../../compartilhado/canais/magalu.ts";
import * as sp from "../../../../compartilhado/canais/shopee.ts";
import * as banco from "./banco.ts";
import {
  type Canal, type Conversa, type Msg, type Tipo, conversasDePerguntas, esperandoDesde, esperandoPerguntas, motivoBloqueioML, msgML, msgShopee, pedidoNoChatShopee, produtoNoChatShopee,
  EMPRESA, RESOLVIDO_SAC, SITUACAO_SAC, TIPO_SAC, situacaoEntregaMagalu, conversasDePerguntasMagalu, dataSac, destinoTicket, esperandoTicket, msgMagalu, msgTicket, produtoNoChatMagalu,
} from "./regras.ts";

export const CONTAS_ML = ["A", "B"];
export const CONTAS_SHOPEE = ["A", "B", "C"];
export const CONTAS_MAGALU = ["A", "C"]; // 01/12/2026: perguntas, chat e SAC (o app da Magalu já tinha os escopos)
const DIAS = 7; // histórico que a tela mostra
const LIMITE_PERGUNTA = 2000; // o ML aceita até 2.000 caracteres na resposta de pergunta
const LIMITE_SHOPEE = 1000;

const ENVIO = (process.env.PAINEL_ENVIO ?? "").split(",").map((s) => s.trim()).filter(Boolean);
export const envioLigado = (tipo: Tipo, canal?: Canal) => ENVIO.includes("todos") || ENVIO.includes(tipo);

/** Situação de cada conta na última leitura (a tela avisa quando uma conta não está sendo lida). */
export const situacao: Record<string, { ok: boolean; em: number; erro?: string; desde?: number }> = {};

// ───────────────────────── Mercado Livre ─────────────────────────
async function nomeML(con: ml.Conexao, id: string): Promise<string> {
  const k = `ml-user-${id}`;
  const c = banco.lerCache<string>(k);
  if (c) return c;
  const u = await ml.chamar(con, "GET", `/users/${id}`).catch(() => null);
  const nome = u?.nickname ?? `Cliente ${id}`;
  if (u) banco.gravarCache(k, nome);
  return nome;
}

async function anuncioML(con: ml.Conexao, item: string): Promise<string> {
  const k = `ml-item-${item}`;
  const c = banco.lerCache<string>(k, 7 * 1440);
  if (c) return c;
  const it = await ml.chamar(con, "GET", `/items/${item}`, { attributes: "title" }).catch(() => null);
  if (it?.title) banco.gravarCache(k, it.title);
  return it?.title ?? item;
}

/** Pedido do pack (ou o próprio pedido, quando a venda não é pack): comprador e produto. Guardado para sempre. */
async function vendaML(con: ml.Conexao, pack: string): Promise<{ comprador: string; nome: string; produto: string; item?: string }> {
  const k = `ml-venda-${con.conta}-${pack}`;
  const c = banco.lerCache<any>(k);
  if (c) return c;
  let pedido = await ml.chamar(con, "GET", `/packs/${pack}`).then((p: any) => p?.orders?.[0]?.id).catch(() => null);
  const o = await ml.chamar(con, "GET", `/orders/${pedido ?? pack}`).catch(() => null);
  if (!o) return { comprador: "", nome: `Venda ${pack}`, produto: "" };
  const it = o.order_items?.[0];
  const variacao = (it?.item?.variation_attributes ?? []).map((a: any) => a.value_name).filter(Boolean).join(" / ");
  const nome = [o.buyer?.first_name, o.buyer?.last_name].filter(Boolean).join(" ") || o.buyer?.nickname || `Cliente ${o.buyer?.id}`;
  const extra = (o.order_items?.length ?? 0) > 1 ? ` (+${o.order_items.length - 1} produto(s))` : "";
  const venda = { comprador: String(o.buyer?.id ?? ""), nome, produto: `${it?.item?.title ?? ""}${variacao ? ` · ${variacao}` : ""}${extra}`, item: it?.item?.id };
  banco.gravarCache(k, venda);
  return venda;
}

async function perguntasML(con: ml.Conexao, conta: string, uid: string) {
  const desde = Date.now() - DIAS * 864e5;
  const todas = new Map<string, any>();
  for (let off = 0; off < 1000; off += 50) {
    const r = await ml.chamar(con, "GET", "/questions/search", { seller_id: uid, api_version: 4, limit: 50, offset: off, sort_fields: "date_created", sort_types: "DESC" });
    const qs: any[] = r.questions ?? [];
    for (const q of qs) todas.set(String(q.id), q);
    if (qs.length < 50 || Date.parse(qs[qs.length - 1].date_created) < desde) break;
  }
  // sem resposta de qualquer idade
  const sem = await ml.chamar(con, "GET", "/questions/search", { seller_id: uid, status: "UNANSWERED", api_version: 4, limit: 50, sort_fields: "date_created", sort_types: "ASC" });
  for (const q of sem.questions ?? []) todas.set(String(q.id), q);

  const vistos = new Set<string>();
  for (const g of conversasDePerguntas([...todas.values()], conta)) {
    vistos.add(g.id);
    const antes = banco.mensagens(g.id); // perguntas mais velhas que a janela continuam no histórico
    const msgs = [...new Map([...antes, ...g.msgs].map((m) => [m.id, m])).values()];
    const quando = Math.max(...msgs.map((m) => m.em));
    if (quando < desde && !g.pendentes.length && !antes.length) continue; // pergunta velha respondida: não precisa aparecer
    banco.gravar({
      id: g.id, canal: "ML", conta, tipo: "pergunta", cliente: await nomeML(con, g.comprador), clienteId: g.comprador,
      anuncio: await anuncioML(con, g.item), anuncioId: g.item, ultimaEm: quando,
      esperandoDesde: esperandoPerguntas(msgs, g.pendentes), podeResponder: g.pendentes.length > 0,
      bloqueio: g.pendentes.length ? undefined : "Tudo respondido. No Mercado Livre só dá para responder quando o cliente pergunta.",
      limite: LIMITE_PERGUNTA, alvo: { pendentes: g.pendentes },
    }, g.msgs);
  }
  // conversa que ainda esperava mas não veio na busca (pergunta velha respondida por fora, ou apagada): confere uma a uma
  for (const c of banco.conversasRecentes(365).filter((c) => c.canal === "ML" && c.conta === conta && c.tipo === "pergunta" && c.esperandoDesde && !vistos.has(c.id))) {
    const pendentes: string[] = [];
    const novas: Msg[] = [];
    for (const id of c.alvo.pendentes ?? []) {
      const q = await ml.chamar(con, "GET", `/questions/${id}`, { api_version: 4 }).catch(() => null);
      if (q?.status === "UNANSWERED") pendentes.push(id);
      if (q?.answer?.text) novas.push({ id: `a${id}`, de: "loja", tipo: "texto", texto: q.answer.text, em: Date.parse(q.answer.date_created) });
    }
    const msgs = [...banco.mensagens(c.id), ...novas];
    banco.gravar({ ...c, esperandoDesde: esperandoPerguntas(msgs, pendentes), podeResponder: pendentes.length > 0, alvo: { pendentes },
      ultimaEm: Math.max(c.ultimaEm, ...novas.map((m) => m.em)),
      bloqueio: pendentes.length ? undefined : "Tudo respondido. No Mercado Livre só dá para responder quando o cliente pergunta." }, novas);
  }
}

/** Lê uma conversa pós-venda (pack) e grava. Devolve se a última mensagem é da loja (= respondida, ninguém esperando). */
export async function packML(con: ml.Conexao, conta: string, uid: string, pack: string): Promise<{ ultimaDaLoja: boolean } | undefined> {
  const r = await ml.chamar(con, "GET", `/messages/packs/${pack}/sellers/${uid}`, { tag: "post_sale", mark_as_read: "false", limit: 50 });
  const raw: any[] = r.messages ?? []; // a mais nova primeiro
  const id = `ML-${conta}-m-${pack}`;
  if (!raw.length && !banco.conversa(id)) return;
  const msgs = raw.flatMap((x) => msgML(x, uid, conta));
  const venda = await vendaML(con, pack);
  const todas = [...new Map([...banco.mensagens(id), ...msgs].map((m) => [m.id, m])).values()];
  const comprador = venda.comprador || String(raw.find((x) => String(x.from?.user_id) !== String(uid))?.from?.user_id ?? "");
  const bloqueio = motivoBloqueioML(r.conversation_status);
  banco.gravar({
    id, canal: "ML", conta, tipo: "posvenda", cliente: venda.nome, clienteId: comprador, pedido: pack,
    anuncio: venda.produto || undefined, anuncioId: venda.item,
    ultimaEm: Math.max(0, ...todas.map((m) => m.em)),
    esperandoDesde: bloqueio ? null : esperandoDesde(todas), // bloqueada não tem como responder: não fica "esperando"
    podeResponder: !bloqueio && !!comprador, bloqueio, limite: Number(r.seller_max_message_length ?? 350),
    alvo: { pack, comprador },
  }, msgs);
  return { ultimaDaLoja: !!raw[0] && String(raw[0].from?.user_id) === String(uid) };
}

// Baixa no ML (pedido do dono, 10/12/2026): a leitura do painel usa mark_as_read=false, então a conversa respondida pelo painel seguia
// "não lida" dentro do ML. O ML não tem "marcar como lida": é esta mesma leitura, SEM o mark_as_read=false, que marca.
// Só é chamada para conversa cuja última mensagem é da loja. Se uma mensagem do cliente chegar bem nessa hora, ela fica
// lida no ML, mas a conversa é relida e aparece esperando no painel (o log registra).
async function baixaML(con: ml.Conexao, conta: string, uid: string, pack: string) {
  const r = await ml.chamar(con, "GET", `/messages/packs/${pack}/sellers/${uid}`, { tag: "post_sale", limit: 50 });
  const nova = (r.messages ?? [])[0];
  if (nova && String(nova.from?.user_id) !== String(uid)) {
    console.warn(`[${new Date().toISOString()}] ML ${conta} pack ${pack}: mensagem do cliente chegou junto com a baixa (ficou lida no ML)`);
    await packML(con, conta, uid, pack);
  }
}

async function posVendaML(con: ml.Conexao, conta: string, uid: string) {
  const naoLidas = await ml.chamar(con, "GET", "/messages/unread", { role: "seller", tag: "post_sale" });
  const naoLidasNoML = new Set<string>((naoLidas.results ?? []).map((r: any) => String(r.resource).split("/")[2]).filter(Boolean));
  const packs = new Set(naoLidasNoML);
  // as que já estão na tela: a esperando a cada rodada; as outras dos últimos 3 dias, a cada 5 min (resposta dada pelo app do ML)
  for (const c of banco.conversasRecentes(3)) {
    if (c.canal !== "ML" || c.conta !== conta || c.tipo !== "posvenda") continue;
    if (c.esperandoDesde || Date.now() - c.conferidaEm > 5 * 60_000) packs.add(c.alvo.pack);
  }
  for (const pack of [...packs].slice(0, 40)) {
    const lida = await packML(con, conta, uid, pack);
    // não lida no ML mas já respondida (pelo painel): dá baixa. A que tem cliente esperando continua não lida.
    if (lida?.ultimaDaLoja && naoLidasNoML.has(pack)) await baixaML(con, conta, uid, pack);
  }
}

export async function lerML(conta: string) {
  const con = await ml.conectar(conta);
  const uid = String(con.token.user_id);
  await perguntasML(con, conta, uid);
  await posVendaML(con, conta, uid);
}

// ───────────────────────── Shopee ─────────────────────────
/** Pedidos do comprador nos últimos 30 dias (o mais novo primeiro). A lista da conta fica 10 min em cache. */
async function pedidosDoComprador(conta: string, cred: any, token: any, comprador: string): Promise<string[]> {
  const k = `sp-pedidos-${conta}`;
  let porComprador = banco.lerCache<Record<string, string[]>>(k, 10);
  if (!porComprador) {
    const fim = Math.floor(Date.now() / 1000);
    const sns = new Set<string>();
    for (let ini = fim - 30 * 86400; ini < fim; ini += 15 * 86400) { // a Shopee aceita no máximo 15 dias por consulta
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
    porComprador = {};
    for (const a of achados.sort((x, y) => y.criado - x.criado)) (porComprador[a.comprador] ??= []).push(a.sn);
    banco.gravarCache(k, porComprador);
  }
  return porComprador[comprador] ?? [];
}

// 02/12/2026: o painel passou a abrir o bundle_message e a dar nome aos produtos; conversa gravada com versão anterior é relida uma vez
const VERSAO_SP = 2;

/** Mensagens de dentro do bundle_message: a conversa do cliente com o assistente da Shopee, que chega à loja quando ele pede
 *  atendente. `message_id_list` só funciona COM colchetes ("[1,2]"; sem eles, param_error) e, vazia, devolve a conversa inteira:
 *  por isso só pede quando falta alguma e filtra a resposta pelos ids pedidos. Conferido em 02/12/2026. */
async function dentroDoBundle(cred: any, token: any, conversa: string, raw: any[], jaTem: Set<string>): Promise<any[]> {
  const ids = [...new Set(raw.filter((x) => x.message_type === "bundle_message").flatMap((x) => (x.content?.messages ?? []).map(String)))]
    .filter((i) => !jaTem.has(i));
  const saida: any[] = [];
  for (let k = 0; k < ids.length; k += 50) {
    const pedidos = ids.slice(k, k + 50);
    const r = await sp.chamar(cred, token, "GET", "/api/v2/sellerchat/get_message",
      { conversation_id: conversa, page_size: "50", message_id_list: `[${pedidos.join(",")}]` });
    saida.push(...(r.messages ?? []).filter((x: any) => pedidos.includes(String(x.message_id))));
  }
  return saida;
}

/** Nome dos anúncios da loja citados nos cartões de produto (guardado por 7 dias). Produto de outra loja fica com o número. */
async function nomesShopee(conta: string, cred: any, token: any, raw: any[]): Promise<Record<string, string>> {
  const loja = String(token.shop_id);
  const itens = new Set<string>();
  for (const x of raw) {
    const item = x.content?.item_id ?? x.source_content?.item_id;
    if (item && !x.content?.item_card_v2 && String(x.content?.shop_id ?? loja) === loja) itens.add(String(item));
  }
  const nomes: Record<string, string> = {};
  const faltam: string[] = [];
  for (const i of itens) {
    const n = banco.lerCache<string>(`sp-item-${conta}-${i}`, 7 * 1440);
    if (n) nomes[i] = n; else faltam.push(i);
  }
  for (let k = 0; k < faltam.length; k += 50) {
    const r = await sp.chamar(cred, token, "GET", "/api/v2/product/get_item_base_info", { item_id_list: faltam.slice(k, k + 50).join(",") }).catch(() => null);
    for (const it of r?.item_list ?? []) {
      if (!it.item_name) continue;
      nomes[String(it.item_id)] = it.item_name;
      banco.gravarCache(`sp-item-${conta}-${it.item_id}`, it.item_name);
    }
  }
  return nomes;
}

/** Lê uma conversa da Shopee e grava. `c` = item da get_conversation_list. */
export async function conversaShopee(conta: string, cred: any, token: any, c: any) {
  const id = `SP-${conta}-${c.conversation_id}`;
  const m = await sp.chamar(cred, token, "GET", "/api/v2/sellerchat/get_message", { conversation_id: String(c.conversation_id), page_size: "25" });
  const raw: any[] = m.messages ?? [];
  if (!raw.length && !banco.conversa(id)) { banco.gravarCache(`sp-vazia-${id}`, String(c.latest_message_id)); return; }
  const antigas = banco.mensagens(id);
  // falha ao abrir o bundle ou ao ler nomes não pode travar a conversa: segue sem eles e tenta de novo na próxima mensagem
  const dentro = await dentroDoBundle(cred, token, String(c.conversation_id), raw, new Set(antigas.filter((x) => x.assistente).map((x) => x.id)))
    .catch(() => [] as any[]);
  const nomes = await nomesShopee(conta, cred, token, [...raw, ...dentro]).catch(() => ({} as Record<string, string>));
  const msgs = [
    ...raw.map((x) => msgShopee(x, c.to_id, { nomes })),
    ...dentro.map((x) => msgShopee(x, c.to_id, { assistente: true, nomes })),
  ];
  const todas = [...new Map([...antigas, ...msgs].map((x) => [x.id, x])).values()];
  const espera = esperandoDesde(todas);
  const antes = banco.conversa(id);
  // produto mais recente citado (cartão, convite de compra ou o anúncio de onde o cliente veio) vai para o topo da conversa
  const item = produtoNoChatShopee([...raw, ...dentro], token.shop_id);
  const anuncio = item ? nomes[item] ?? [...raw, ...dentro].find((x) => String(x.content?.item_id) === item)?.content?.item_card_v2?.name?.text ?? `Produto ${item}` : antes?.anuncio;
  const anuncioId = item ? `https://shopee.com.br/product/${token.shop_id}/${item}` : antes?.anuncioId;
  let pedido = pedidoNoChatShopee(raw) ?? antes?.pedido;
  let outros = antes?.alvo.outrosPedidos ?? 0;
  if (!pedido && espera) {
    const sns = await pedidosDoComprador(conta, cred, token, String(c.to_id)).catch(() => [] as string[]);
    if (sns.length) { pedido = sns[0]; outros = sns.length - 1; }
  }
  banco.gravar({
    id, canal: "SP", conta, tipo: "chat", cliente: c.to_name || `Cliente ${c.to_id}`, clienteId: String(c.to_id), pedido, anuncio, anuncioId,
    ultimaEm: Math.max(Number(BigInt(c.last_message_timestamp ?? 0) / 1000000n), ...todas.map((x) => x.em)),
    esperandoDesde: espera, podeResponder: true, limite: LIMITE_SHOPEE,
    alvo: { latest: String(c.latest_message_id), outrosPedidos: outros, v: VERSAO_SP },
  }, msgs);
}

export async function lerShopee(conta: string) {
  const { cred, token } = await sp.conectar(conta);
  const desde = Date.now() - DIAS * 864e5;
  let nano = "";
  for (let pag = 0; pag < 10; pag++) {
    const r = await sp.chamar(cred, token, "GET", "/api/v2/sellerchat/get_conversation_list",
      { direction: "older", type: "all", page_size: "40", ...(nano ? { next_message_time_nano: nano } : {}) });
    const convs: any[] = r.conversations ?? [];
    let acabou = false;
    for (const c of convs) {
      const ultima = Number(BigInt(c.last_message_timestamp ?? 0) / 1000000n);
      if (ultima < desde) { acabou = true; break; }
      const id = `SP-${conta}-${c.conversation_id}`;
      const latest = String(c.latest_message_id);
      const gravada = banco.conversa(id);
      if ((gravada?.alvo.latest === latest && gravada?.alvo.v === VERSAO_SP) || banco.lerCache<string>(`sp-vazia-${id}`) === latest) continue; // nada novo
      await conversaShopee(conta, cred, token, c);
    }
    nano = r.page_result?.next_cursor?.next_message_time_nano ?? "";
    if (acabou || !r.page_result?.more || !nano) break;
  }
}

// ───────────────────────── Magalu ─────────────────────────
const SV_MAGALU = "https://services.magalu.com"; // perguntas e chat; o SAC fica em api.magalu.com
const LIMITE_PERGUNTA_MG = 2000;
const LIMITE_CHAT_MG = 2200; // maxLength do content (conversations.openapi.yaml)
const LIMITE_SAC_MG = 3000; // maxLength do message (sac.yaml)
// quem assina a resposta na Magalu: o mesmo dono que ela mostra nas conversas e nas respostas antigas (conferido em 01/12/2026)
const DONO_MAGALU: Record<string, { name: string; external_id: string }> = {
  A: { name: "Loja A", external_id: "loja-a" }, C: { name: "Loja C", external_id: "loja-c" },
};
const fimMagalu = (s: string) => `Tudo respondido. Na Magalu só dá para responder quando o cliente pergunta.${s}`;

async function perguntasMagalu(con: mg.Conexao, conta: string) {
  const desde = Date.now() - DIAS * 864e5;
  const todas = new Map<string, any>();
  // a lista sem filtro + as que pedem resposta (de qualquer idade); volume baixo (uma das lojas tinha 2 perguntas em 01/12/2026)
  for (const status of ["", "WAITING_RESPONSE", "RESPONSE_REJECTED"]) {
    for (let off = 0; off < 500; off += 100) {
      const r = await mg.chamar(con, "GET", `${SV_MAGALU}/v0/questions`, { _limit: 100, _offset: off, ...(status ? { status } : {}) });
      for (const q of r.results ?? []) todas.set(String(q.id), q);
      if ((r.results ?? []).length < 100) break;
    }
  }
  const vistos = new Set<string>();
  for (const g of conversasDePerguntasMagalu([...todas.values()], conta)) {
    vistos.add(g.id);
    const antes = banco.mensagens(g.id);
    const msgs = [...new Map([...antes, ...g.msgs].map((m) => [m.id, m])).values()];
    const quando = Math.max(...msgs.map((m) => m.em));
    if (quando < desde && !g.pendentes.length && !antes.length) continue;
    banco.gravar({
      id: g.id, canal: "MG", conta, tipo: "pergunta", cliente: g.cliente, clienteId: g.clienteId,
      anuncio: g.produto || undefined, anuncioId: g.url, ultimaEm: quando,
      esperandoDesde: esperandoPerguntas(msgs, g.pendentes), podeResponder: g.pendentes.length > 0,
      bloqueio: g.pendentes.length ? undefined : g.emAnalise ? "A Magalu ainda está analisando a pergunta do cliente." : fimMagalu(""),
      limite: LIMITE_PERGUNTA_MG, alvo: { pendentes: g.pendentes },
    }, g.msgs);
  }
  // esperava e sumiu da lista (apagada ou respondida por fora): deixa de esperar
  for (const c of banco.conversasRecentes(365).filter((c) => c.canal === "MG" && c.conta === conta && c.tipo === "pergunta" && c.esperandoDesde && !vistos.has(c.id)))
    banco.gravar({ ...c, esperandoDesde: null, podeResponder: false, alvo: { pendentes: [] }, bloqueio: fimMagalu("") }, []);
}

/** Lê uma conversa do chat da Magalu e grava. `c` = item de /v0/conversations. */
async function conversaMagalu(con: mg.Conexao, conta: string, c: any) {
  const id = `MG-${conta}-c-${c.id}`;
  const r = await mg.chamar(con, "GET", `${SV_MAGALU}/v0/conversations/${c.id}/messages`, { _limit: 50 }); // ler não marca como lida
  const raw: any[] = r.results ?? [];
  if (!raw.length && !banco.conversa(id)) return;
  const msgs = raw.map(msgMagalu);
  const todas = [...new Map([...banco.mensagens(id), ...msgs].map((m) => [m.id, m])).values()];
  const antes = banco.conversa(id);
  const cliente = c.from_user?.preference?.display_name || c.from_user?.full_name || antes?.cliente || "Cliente";
  banco.gravar({
    id, canal: "MG", conta, tipo: "chat", cliente: String(cliente), clienteId: String(c.from_user?.id ?? ""),
    anuncio: produtoNoChatMagalu(raw) ?? antes?.anuncio, ultimaEm: Math.max(0, ...todas.map((m) => m.em)),
    esperandoDesde: esperandoDesde(todas), podeResponder: c.status !== "CLOSED",
    bloqueio: c.status === "CLOSED" ? "Conversa encerrada na Magalu." : undefined, limite: LIMITE_CHAT_MG,
    alvo: { conversa: String(c.id), latest: String(c.last_message?.id ?? ""), dono: c.owner?.ref_key ? { name: String(c.owner.name ?? c.owner.ref_key), external_id: String(c.owner.ref_key) } : undefined },
  }, msgs);
}

// Baixa na Magalu (pedido do dono, 10/12/2026, junto com a do ML): ler as mensagens não marca a conversa como lida (isso é o PATCH
// read_by). Conversa com mensagem não lida pela loja (unread_to_count) e já respondida (última mensagem da loja) recebe a baixa.
// A Shopee não precisa: a resposta pelo painel já deixa a conversa lida lá (39 respostas até 10/12, nenhuma ficou não lida).
const ultimaDaLoja = (msgs: Msg[]) =>
  [...msgs].filter((m) => (m.de === "loja" || m.de === "cliente") && !m.assistente).sort((a, b) => a.em - b.em).at(-1)?.de === "loja";
async function baixaMagalu(con: mg.Conexao, conta: string, c: any) {
  if (!(Number(c.unread_to_count) > 0) || !ultimaDaLoja(banco.mensagens(`MG-${conta}-c-${c.id}`))) return;
  await mg.chamar(con, "PATCH", `${SV_MAGALU}/v0/conversations/${c.id}/read_by`);
  console.log(`[${new Date().toISOString()}] baixa na Magalu ${conta}: conversa ${c.id} (${c.unread_to_count} não lida(s), já respondida)`);
}

async function chatMagalu(con: mg.Conexao, conta: string) {
  const desde = new Date(Date.now() - DIAS * 864e5).toISOString();
  const r = await mg.chamar(con, "GET", `${SV_MAGALU}/v0/conversations`, { _limit: 100, last_interaction_at_start: desde });
  const vistas = new Set<string>();
  for (const c of r.results ?? []) {
    const id = `MG-${conta}-c-${c.id}`;
    vistas.add(id);
    if (banco.conversa(id)?.alvo.latest !== String(c.last_message?.id ?? "")) await conversaMagalu(con, conta, c); // senão, nada novo
    await baixaMagalu(con, conta, c).catch((e) => console.warn(`baixa na Magalu falhou (${id}): ${e.message}`));
  }
  // esperando há mais que a janela: confere de 5 em 5 min pela própria conversa
  for (const c of banco.conversasRecentes(365).filter((c) => c.canal === "MG" && c.conta === conta && c.tipo === "chat" && c.esperandoDesde && !vistas.has(c.id) && Date.now() - c.conferidaEm > 5 * 60_000)) {
    const conv = await mg.chamar(con, "GET", `${SV_MAGALU}/v0/conversations/${c.alvo.conversa}`).catch(() => null);
    if (conv) await conversaMagalu(con, conta, conv);
    else banco.conferida(c.id);
  }
}

/** Lê um chamado do SAC da Magalu e grava. `t` = item de /seller/v0/tickets. */
async function ticketMagalu(con: mg.Conexao, conta: string, t: any) {
  const id = `MG-${conta}-t-${t.id}`;
  const r = await mg.chamar(con, "GET", `/seller/v0/tickets/${t.id}/messages`, { _limit: 100 });
  const msgs = (r.results ?? []).map(msgTicket).filter((m: Msg) => Number.isFinite(m.em));
  const todas = [...new Map([...banco.mensagens(id), ...msgs].map((m) => [m.id, m])).values()];
  const item = t.order?.delivery?.items?.[0];
  const prazo = dataSac(t.due_date);
  const quando = (n: number) => new Date(n).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const situacao = SITUACAO_SAC[t.status] ?? t.status;
  const fechado = t.closed || t.status === "closed";
  // aviso de atraso cujo pedido já foi faturado/despachado (ou cancelado): nada a fazer, sai da fila (a Magalu demora dias para fechar)
  const resolvido = !fechado && t.type === "shipping_notification" && t.status === "waiting_seller" && t.order?.code
    ? await entregaDoPedidoMagalu(con, conta, String(t.order.code)) : null;
  const assunto = [`SAC · ${TIPO_SAC[t.type] ?? t.type ?? "chamado"}`, t.protocol ? `protocolo ${t.protocol}` : "", situacao,
    resolvido ? RESOLVIDO_SAC[resolvido] : "",
    !fechado && !resolvido && Number.isFinite(prazo) ? `prazo ${quando(prazo)}${prazo < Date.now() ? " (vencido)" : ""}` : ""].filter(Boolean).join(" · ");
  const nomeCliente = (r.results ?? []).find((x: any) => x.sender?.type === "customer")?.sender?.name;
  // a Magalu já recusou mensagem neste chamado, nesta mesma situação: a caixa vira a explicação (volta se a situação mudar)
  const negado = banco.conversa(id)?.alvo.semMensagem === String(t.status);
  const bloqueio = fechado ? "Chamado encerrado na Magalu."
    : resolvido ? `Nada a fazer: ${RESOLVIDO_SAC[resolvido]}. A Magalu fecha o chamado sozinha.`
    : negado ? semMensagemSac(String(t.type)) : undefined;
  banco.gravar({
    id, canal: "MG", conta, tipo: "sac", cliente: String(nomeCliente ?? (t.order?.code ? `Pedido ${t.order.code}` : "Cliente")), clienteId: String(t.order?.id ?? ""),
    pedido: t.order?.code ? String(t.order.code) : undefined,
    anuncio: item ? `${item.description ?? item.name ?? ""}${item.sku ? ` (${item.sku})` : ""}`.trim() : undefined,
    ultimaEm: Math.max(dataSac(t.updated_at) || 0, ...todas.map((m) => m.em)),
    esperandoDesde: resolvido ? null : esperandoTicket(String(t.status), todas, dataSac(t.updated_at)),
    podeResponder: !bloqueio, bloqueio, limite: LIMITE_SAC_MG,
    alvo: { ticket: String(t.id), tipo: String(t.type ?? ""), destino: destinoTicket(todas), status: String(t.status), atualizado: String(t.updated_at ?? ""), assunto,
      ...(negado ? { semMensagem: String(t.status) } : {}), ...(resolvido ? { resolvido } : {}) },
  }, msgs);
}

/** Situação da entrega do pedido na Magalu (despachado/cancelado/null), com 2 min de cache: o vigia e o painel perguntam a cada rodada. */
async function entregaDoPedidoMagalu(con: mg.Conexao, conta: string, codigo: string): Promise<"despachado" | "cancelado" | null> {
  const k = `mg-entrega-${conta}-${codigo}`;
  const c = banco.lerCache<string>(k, 2);
  if (c !== undefined) return (c || null) as any;
  const o = await mg.chamar(con, "GET", "/seller/v1/orders", { _limit: 1, code: codigo }).catch(() => null);
  if (!o) return null; // sem resposta: continua como estava (esperando)
  const s = situacaoEntregaMagalu(o.results?.[0]);
  banco.gravarCache(k, s ?? "");
  return s;
}

/** O que fazer quando a Magalu não aceita mensagem no chamado (TICKET_OPERATION_DENIED, visto em 01/12/2026 num aviso de atraso). */
function semMensagemSac(tipo: string): string {
  if (tipo === "shipping_notification")
    return "A Magalu não aceita mensagem neste chamado: é um aviso de atraso no despacho. Ele se resolve quando a Magalu recebe a nota fiscal e o despacho do pedido (pela integração da SoftUp) ou quando a loja marca \"produto enviado\" no SAC da Magalu.";
  return "A Magalu não aceita mensagem neste chamado na situação atual. Resolva pelo SAC do portal da Magalu.";
}

async function sacMagalu(con: mg.Conexao, conta: string) {
  const desde = Date.now() - DIAS * 864e5;
  const lista = new Map<string, any>();
  // os mais novos + os que esperam a loja (de qualquer idade)
  for (const q of [{ _sort: "updated_at:desc" }, { status: "waiting_seller" }]) {
    const r = await mg.chamar(con, "GET", "/seller/v0/tickets", { _limit: 100, ...q });
    for (const t of r.results ?? []) lista.set(String(t.id), t);
  }
  for (const t of lista.values()) {
    const id = `MG-${conta}-t-${t.id}`;
    const antes = banco.conversa(id);
    if (!antes && t.status !== "waiting_seller" && !(dataSac(t.updated_at) > desde)) continue; // velho e sem pendência
    // faturar o pedido não mexe no chamado: o aviso de atraso que ainda espera é conferido a cada 2 min (situação da entrega)
    const conferirEntrega = t.type === "shipping_notification" && t.status === "waiting_seller" && !antes?.alvo.resolvido &&
      Date.now() - (antes?.conferidaEm ?? 0) > 2 * 60_000;
    if (antes && antes.alvo.atualizado === String(t.updated_at ?? "") && antes.alvo.status === String(t.status) && !conferirEntrega) continue; // nada novo
    await ticketMagalu(con, conta, t);
  }
}

export async function lerMagalu(conta: string) {
  const con = await mg.conectar(conta);
  await perguntasMagalu(con, conta);
  await chatMagalu(con, conta);
  await sacMagalu(con, conta);
}

/** Resposta na Magalu (pergunta, chat ou SAC) e releitura do que mudou. */
async function enviarMagalu(c: Conversa, texto: string): Promise<string> {
  const con = await mg.conectar(c.conta);
  const dono = c.alvo.dono ?? DONO_MAGALU[c.conta];
  if (!dono) throw new Error(`Conta ${c.conta} sem dono cadastrado para a Magalu.`);
  if (c.tipo === "pergunta") {
    const pergunta = c.alvo.pendentes?.[0];
    if (!pergunta) throw new Error("Não há pergunta sem resposta nesta conversa.");
    await mg.chamar(con, "POST", `${SV_MAGALU}/v0/questions/${pergunta}/answer`, {}, { message: texto, owner: dono });
    const resto = (c.alvo.pendentes as string[]).slice(1);
    const nova: Msg = { id: `a${pergunta}`, de: "loja", tipo: "texto", texto, em: Date.now() };
    const msgs = [...banco.mensagens(c.id).filter((m) => m.id !== nova.id), nova];
    banco.gravar({ ...c, alvo: { pendentes: resto }, podeResponder: resto.length > 0, ultimaEm: nova.em,
      esperandoDesde: esperandoPerguntas(msgs, resto), bloqueio: resto.length ? undefined : fimMagalu("") }, [nova]);
    return `resposta da pergunta ${pergunta}`;
  }
  if (c.tipo === "chat") {
    const r = await mg.chamar(con, "POST", `${SV_MAGALU}/v0/conversations/${c.alvo.conversa}/messages`, {}, { content: texto, owner: dono });
    const conv = await mg.chamar(con, "GET", `${SV_MAGALU}/v0/conversations/${c.alvo.conversa}`).catch(() => null);
    if (conv) {
      await conversaMagalu(con, c.conta, conv).catch(() => {});
      await baixaMagalu(con, c.conta, conv).catch((e) => console.warn(`baixa na Magalu falhou (${c.id}): ${e.message}`));
    }
    return `mensagem ${r?.id ?? ""} na conversa ${c.alvo.conversa}`;
  }
  // SAC: vai para quem falou por último com a loja (o cliente ou a própria Magalu)
  const destino = c.alvo.destino === "channel" ? "channel" : "customer";
  let r: any;
  try {
    r = await mg.chamar(con, "POST", `/seller/v0/tickets/${c.alvo.ticket}/messages`, {},
      { message: texto, destination: destino, owner: { code: dono.external_id, name: dono.name } });
  } catch (e: any) {
    if (!/TICKET_OPERATION_DENIED/.test(String(e.message))) throw e;
    // a Magalu não deixa mandar mensagem nesta situação do chamado: a tela troca a caixa pela explicação
    const motivo = semMensagemSac(String(c.alvo.tipo ?? ""));
    banco.gravar({ ...c, podeResponder: false, bloqueio: motivo, alvo: { ...c.alvo, semMensagem: String(c.alvo.status) } }, []);
    throw new Error(motivo);
  }
  const t = await mg.chamar(con, "GET", `/seller/v0/tickets/${c.alvo.ticket}`).catch(() => null);
  if (t) await ticketMagalu(con, c.conta, t).catch(() => {});
  return `mensagem ${r?.id ?? ""} no chamado ${c.alvo.ticket} (para ${destino === "channel" ? "a Magalu" : "o cliente"})`;
}

// ───────────────────────── rodada ─────────────────────────
let rodando = false;
export async function rodada() {
  if (rodando) return;
  rodando = true;
  try {
    const tarefas = [
      ...CONTAS_ML.map((c) => ({ rotulo: `Mercado Livre ${c}`, ir: () => lerML(c) })),
      ...CONTAS_SHOPEE.map((c) => ({ rotulo: `Shopee ${c}`, ir: () => lerShopee(c) })),
      ...CONTAS_MAGALU.map((c) => ({ rotulo: `Magalu ${c}`, ir: () => lerMagalu(c) })),
    ];
    for (const t of tarefas) {
      const antes = situacao[t.rotulo];
      try {
        await t.ir();
        situacao[t.rotulo] = { ok: true, em: Date.now() };
        if (antes && !antes.ok) banco.subirVersao();
      } catch (e: any) {
        console.error(`${new Date().toISOString()} ${t.rotulo}: ${e.message}`);
        situacao[t.rotulo] = { ok: false, em: Date.now(), erro: String(e.message).slice(0, 300), desde: antes && !antes.ok ? antes.desde : Date.now() };
        if (!antes || antes.ok) banco.subirVersao();
      }
    }
  } finally { rodando = false; }
}

// ───────────────────────── envio ─────────────────────────
/** Manda a resposta no marketplace e relê a conversa. Lança o erro do canal (a tela mostra). */
export async function enviar(c: Conversa, texto: string): Promise<string> {
  if (!envioLigado(c.tipo, c.canal)) throw new Error("O envio por este painel ainda não foi ligado para este tipo de conversa.");
  if (!c.podeResponder) throw new Error(c.bloqueio ?? "Esta conversa não aceita resposta.");
  if (texto.length > c.limite) throw new Error(`Passou do limite do canal: ${texto.length} de ${c.limite} caracteres.`);

  if (c.canal === "MG") return enviarMagalu(c, texto);
  if (c.canal === "ML") {
    const con = await ml.conectar(c.conta);
    const uid = String(con.token.user_id);
    if (c.tipo === "pergunta") {
      const pergunta = c.alvo.pendentes?.[0];
      if (!pergunta) throw new Error("Não há pergunta sem resposta nesta conversa.");
      await ml.chamar(con, "POST", "/answers", {}, { question_id: Number(pergunta), text: texto });
      const resto = (c.alvo.pendentes as string[]).slice(1);
      const nova: Msg = { id: `a${pergunta}`, de: "loja", tipo: "texto", texto, em: Date.now() };
      const msgs = [...banco.mensagens(c.id), nova];
      banco.gravar({ ...c, alvo: { pendentes: resto }, podeResponder: resto.length > 0, ultimaEm: nova.em,
        esperandoDesde: esperandoPerguntas(msgs, resto),
        bloqueio: resto.length ? undefined : "Tudo respondido. No Mercado Livre só dá para responder quando o cliente pergunta." }, [nova]);
      return `resposta da pergunta ${pergunta}`;
    }
    const r = await ml.chamar(con, "POST", `/messages/packs/${c.alvo.pack}/sellers/${uid}`, { tag: "post_sale" },
      { from: { user_id: uid }, to: { user_id: String(c.alvo.comprador) }, text: texto });
    const lida = await packML(con, c.conta, uid, c.alvo.pack).catch(() => undefined);
    if (lida?.ultimaDaLoja) await baixaML(con, c.conta, uid, c.alvo.pack).catch((e) => console.warn(`baixa no ML falhou (pack ${c.alvo.pack}): ${e.message}`));
    return `mensagem ${r?.id ?? ""} no pack ${c.alvo.pack}`;
  }

  const { cred, token } = await sp.conectar(c.conta);
  const r = await sp.chamar(cred, token, "POST", "/api/v2/sellerchat/send_message", {}, { to_id: Number(c.clienteId), message_type: "text", content: { text: texto } });
  if (r?.error) throw new Error(`Shopee recusou: ${r.message ?? r.error}`);
  // relê a conversa (a lista traz o latest novo)
  const conv = c.id.split("-").slice(2).join("-");
  const l = await sp.chamar(cred, token, "GET", "/api/v2/sellerchat/get_conversation_list", { direction: "older", type: "all", page_size: "20" }).catch(() => null);
  const item = (l?.conversations ?? []).find((x: any) => String(x.conversation_id) === conv);
  if (item) await conversaShopee(c.conta, cred, token, item).catch(() => {});
  return `mensagem ${r?.message_id ?? ""}`;
}
