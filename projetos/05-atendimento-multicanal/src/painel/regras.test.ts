// bun test src/painel  — regras de quem falou e de quem está esperando (mesmos casos do vigia do Telegram)
import { expect, test } from "bun:test";
import { conversasDePerguntas, esperandoDesde, esperandoPerguntas, motivoBloqueioML, msgML, msgShopee, pedidoNoChatShopee, produtoNoChatShopee } from "./regras.ts";

const COMPRADOR = 111, LOJA = 999;
const sp = (id: number, from: number, s: number, extra: any = {}) => ({
  message_id: String(id), from_id: from, to_id: from === COMPRADOR ? LOJA : COMPRADOR, created_timestamp: s,
  message_type: "text", content: { text: `m${id}` }, status: from === COMPRADOR ? "user_chat" : "normal", source: from === COMPRADOR ? "android" : "mini_webchat", ...extra,
});

test("Shopee: cliente falou depois da resposta da loja = esperando desde a 1ª fala dele", () => {
  const msgs = [sp(1, COMPRADOR, 100), sp(2, LOJA, 200), sp(3, COMPRADOR, 300), sp(4, COMPRADOR, 400)].map((x) => msgShopee(x, COMPRADOR));
  expect(esperandoDesde(msgs)).toBe(300_000);
});

test("Shopee: resposta automática e robô da Shopee não contam como resposta", () => {
  const msgs = [
    sp(1, COMPRADOR, 100),
    sp(2, LOJA, 110, { status: "offwork_autoreply", source: "server" }),
    sp(3, LOJA, 120, { status: "auto_reply", source: "server" }),
    sp(4, LOJA, 130, { message_type: "bundle_message", source: "server", content: {} }),
  ].map((x) => msgShopee(x, COMPRADOR));
  expect(msgs.slice(1).every((m) => m.de === "robo")).toBe(true);
  expect(esperandoDesde(msgs)).toBe(100_000);
});

test("Shopee: resposta de gente da loja zera a espera", () => {
  const msgs = [sp(1, COMPRADOR, 100), sp(2, LOJA, 200)].map((x) => msgShopee(x, COMPRADOR));
  expect(esperandoDesde(msgs)).toBeNull();
});

test("Shopee: pedir atendente conta como fala do cliente; foto e cartão de pedido viram balão", () => {
  const a = msgShopee(sp(1, COMPRADOR, 100, { message_type: "faq_liveagent", content: {} }), COMPRADOR);
  expect(a.de).toBe("cliente");
  const f = msgShopee(sp(2, COMPRADOR, 100, { message_type: "image", content: { url: "https://cf.shopee.com.br/file/x" } }), COMPRADOR);
  expect([f.tipo, f.url]).toEqual(["foto", "https://cf.shopee.com.br/file/x"]);
  const raw = [sp(3, COMPRADOR, 100, { message_type: "order", content: { order_sn: "A1" } }), sp(4, COMPRADOR, 200, { message_type: "order", content: { order_sn: "B2" } })];
  expect(pedidoNoChatShopee(raw)).toBe("B2");
  expect(msgShopee(raw[0], COMPRADOR).texto).toBe("Pedido A1");
});

test("Shopee: cliente pelo computador (status normal, origem pc_mall_minichat) conta como cliente esperando", () => {
  const pc = { status: "normal", source: "pc_mall_minichat" };
  const msgs = [
    sp(1, LOJA, 100),
    sp(2, COMPRADOR, 200, { ...pc, message_type: "faq_liveagent", content: {} }),
    sp(3, COMPRADOR, 210, { message_type: "bundle_message", status: "normal", source: "server", content: { messages: [] } }),
    sp(4, COMPRADOR, 300, { ...pc, content: { text: "quero trocar o tamanho" } }),
    sp(5, COMPRADOR, 310, { message_type: "notification", status: "normal", source: "server", content: {} }),
  ].map((x) => msgShopee(x, COMPRADOR));
  expect(msgs.map((m) => m.de)).toEqual(["loja", "cliente", "sistema", "cliente", "sistema"]);
  expect(esperandoDesde(msgs)).toBe(200_000);
});

// formatos reais do chat da Shopee em 02/12/2026, com os números e o produto trocados
test("Shopee: conversa com o assistente (dentro do bundle) aparece, é do robô e não conta na espera", () => {
  const assistente = { source: "unkown", status: "normal" }; // assim mesmo: o que vem do lado da loja dentro do bundle
  const dentro = [
    sp(1, COMPRADOR, 100), // cliente pergunta ao assistente
    sp(2, LOJA, 110, { ...assistente, message_type: "extended_markdown", content: { text: "Boa noite! Como posso ajudar?" } }),
    sp(3, LOJA, 120, { ...assistente, message_type: "rich_text", content: { text: "<p><span>Oi 😊</span></p>", plain_text: "Oi 😊\n" } }),
    sp(4, LOJA, 130, { ...assistente, message_type: "faq_liveagent_prompt", content: { live_agent_text: [{ lang: "id", text: "Vou encaminhar ao vendedor." }] } }),
  ].map((x) => msgShopee(x, COMPRADOR, { assistente: true }));
  expect(dentro.map((m) => [m.de, m.assistente])).toEqual([["cliente", true], ["robo", true], ["robo", true], ["robo", true]]);
  expect(dentro.slice(1).map((m) => m.texto)).toEqual(["Boa noite! Como posso ajudar?", "Oi 😊", "Vou encaminhar ao vendedor."]);
  const pacote = msgShopee(sp(5, COMPRADOR, 140, { message_type: "bundle_message", source: "server", status: "normal", content: { messages: ["1", "2"] } }), COMPRADOR);
  expect([pacote.de, pacote.texto]).toEqual(["sistema", "O assistente automático da Shopee passou a conversa para a loja"]);
  // a espera começa na fala do cliente FORA do assistente (a mesma hora que o vigia do Telegram vê)
  expect(esperandoDesde([...dentro, pacote])).toBeNull();
  expect(esperandoDesde([...dentro, pacote, msgShopee(sp(6, COMPRADOR, 200), COMPRADOR)])).toBe(200_000);
  // sem a marca, a mesma mensagem do assistente contaria como resposta de gente da loja
  expect(msgShopee(sp(2, LOJA, 110, { ...assistente, message_type: "extended_markdown", content: { text: "x" } }), COMPRADOR).de).toBe("loja");
});

test("Shopee: cartão de produto com nome, convite de compra com variação e preço, foto com legenda", () => {
  const item = msgShopee(sp(1, COMPRADOR, 100, { message_type: "item", content: { shop_id: 7, item_id: 548 } }), COMPRADOR, { nomes: { 548: "Mocassim Exemplo" } });
  expect([item.tipo, item.texto, item.url]).toEqual(["produto", "Mocassim Exemplo", "https://shopee.com.br/product/7/548"]);
  expect(msgShopee(sp(2, COMPRADOR, 100, { message_type: "item", content: { shop_id: 7, item_id: 549 } }), COMPRADOR).texto).toBe("Produto 549");
  const convite = msgShopee(sp(3, LOJA, 100, { message_type: "chat_order_invitation_card", content: {
    item_id: 548, shop_id: 7, model_id: 22,
    item_card_v2: { name: { text: "Mocassim Exemplo" }, display_price: { discount_price: "9990000" },
      item_model_v2: [{ model_id: 22, name: { text: "Preto,39" }, display_price: { discount_price: "8990000", applied_pix_discount: true } }] },
  } }), COMPRADOR);
  expect([convite.de, convite.tipo, convite.texto]).toEqual(["loja", "produto", "Convite para comprar: Mocassim Exemplo · Preto / 39 · R$ 89,90 no Pix"]);
  const foto = msgShopee(sp(4, COMPRADOR, 100, { message_type: "image_with_text", content: { text: "Olha a foto", image_url: "https://cf.shopee.sg/file/x" } }), COMPRADOR);
  expect([foto.de, foto.tipo, foto.texto, foto.url]).toEqual(["cliente", "foto", "Olha a foto", "https://cf.shopee.sg/file/x"]);
  // produto do topo: o mais recente da própria loja (cartão, convite ou o anúncio de onde o cliente veio, no bundle)
  expect(produtoNoChatShopee([
    sp(5, COMPRADOR, 100, { message_type: "bundle_message", content: { messages: [] }, source_content: { item_id: 548 } }),
    sp(6, COMPRADOR, 200, { message_type: "item", content: { shop_id: 8, item_id: 900 } }), // outra loja: não conta
  ], 7)).toBe("548");
});

test("ML perguntas: agrupa por anúncio + comprador e guarda as sem resposta (a mais antiga primeiro)", () => {
  const q = (id: number, item: string, from: number, quando: string, extra: any = {}) =>
    ({ id, item_id: item, from: { id: from }, date_created: quando, text: `p${id}`, status: "UNANSWERED", ...extra });
  const g = conversasDePerguntas([
    q(3, "MLB1", 7, "2026-12-01T10:00:00Z"),
    q(1, "MLB1", 7, "2026-12-01T08:00:00Z", { status: "ANSWERED", answer: { text: "r1", date_created: "2026-12-01T09:00:00Z" } }),
    q(2, "MLB1", 8, "2026-12-01T08:30:00Z"),
    q(4, "MLB1", 7, "2026-12-01T11:00:00Z", { status: "DELETED" }),
  ], "A");
  expect(g.map((x) => x.id).sort()).toEqual(["ML-A-p-MLB1-7", "ML-A-p-MLB1-8"]);
  const c7 = g.find((x) => x.comprador === "7")!;
  expect(c7.msgs.map((m) => `${m.de}:${m.texto}`)).toEqual(["cliente:p1", "loja:r1", "cliente:p3"]);
  expect(c7.pendentes).toEqual(["3"]);
  expect(esperandoPerguntas(c7.msgs, c7.pendentes)).toBe(Date.parse("2026-12-01T10:00:00Z"));
});

test("ML pós-venda: quem é a loja, anexo passa pelo servidor e conversa em mediação fica bloqueada", () => {
  const ms = msgML({ id: "x1", from: { user_id: 5 }, text: "oi", message_date: { created: "2026-12-01T10:00:00Z" },
    message_attachments: [{ filename: "abc.jpg", type: "image/jpeg" }] }, 9, "B");
  expect(ms.map((m) => [m.de, m.tipo])).toEqual([["cliente", "texto"], ["cliente", "foto"]]);
  expect(ms[1].url).toBe("/anexo/ML/B/abc.jpg");
  expect(msgML({ id: "x2", from: { user_id: 9 }, text: "ok", message_date: { created: "2026-12-01T10:00:00Z" } }, 9, "B")[0].de).toBe("loja");
  expect(motivoBloqueioML({ status: "active" })).toBeUndefined();
  expect(motivoBloqueioML({ status: "blocked", substatus: "blocked_by_mediation" })).toContain("mediação");
});

// ───────────── Magalu (01/12/2026) ─────────────
import { conversasDePerguntasMagalu, dataSac, destinoTicket, esperandoTicket, idPerguntaMagalu, msgMagalu, msgTicket } from "./regras.ts";

test("Magalu: chat — cliente em from_user, loja em to_user, cartão de anúncio vira aviso", () => {
  const cartao = msgMagalu({ id: "1", when_at: "2026-11-28T21:33:31.064Z", content: "PRODUCT_MESSAGE", integration: true, from_user: { type: "CUSTOMER" },
    custom_fields: [{ name: "productTitle", value: "Papete Couro" }] });
  expect(cartao).toMatchObject({ de: "sistema", tipo: "aviso" });
  expect(cartao.texto).toContain("Papete Couro");
  const cli = msgMagalu({ id: "2", when_at: "2026-11-28T21:33:31.345Z", content: "Tem frete grátis?", from_user: { type: "CUSTOMER" }, to_user: null, moderation: { status: "APPROVED" } });
  const loja = msgMagalu({ id: "3", when_at: "2026-11-29T10:00:00Z", content: "Tem sim!", from_user: null, to_user: { type: "SELLER" } });
  expect(cli.de).toBe("cliente");
  expect(loja.de).toBe("loja");
  expect(esperandoDesde([cartao, cli])).toBe(Date.parse("2026-11-28T21:33:31.345Z")); // o cartão não conta
  expect(esperandoDesde([cartao, cli, loja])).toBeNull();
});

test("Magalu: perguntas agrupadas por anúncio + cliente, sem o e-mail no id", () => {
  const base = (id: string, status: string, quando: string, resposta?: string) => ({
    id, status, subject: { id: "ab1c2d3e4f", extra: { name: "Tênis", url: "https://www.magazineluiza.com.br//tenis/p/ab1c2d3e4f/" } },
    question: { message: `pergunta ${id}`, when_at: quando, owner: { name: "Cliente X", external_id: "cliente@exemplo.com" } },
    ...(resposta ? { answer: { message: resposta, when_at: quando } } : {}),
  });
  const gs = conversasDePerguntasMagalu([base("a", "APPROVED", "2026-11-01T10:00:00Z", "É colado"), base("b", "WAITING_RESPONSE", "2026-11-02T10:00:00Z"),
    base("c", "DELETED", "2026-11-03T10:00:00Z")], "A");
  expect(gs.length).toBe(1);
  expect(gs[0].id).toBe(idPerguntaMagalu("A", base("x", "", "")));
  expect(gs[0].id).not.toContain("@");
  expect(gs[0].pendentes).toEqual(["b"]);
  expect(gs[0].msgs.map((m) => m.id)).toEqual(["qa", "aa", "qb"]); // a apagada não aparece
  expect(gs[0].url).toBe("https://www.magazineluiza.com.br/tenis/p/ab1c2d3e4f/");
  expect(esperandoPerguntas(gs[0].msgs, gs[0].pendentes)).toBe(Date.parse("2026-11-02T10:00:00Z"));
});

test("Magalu: SAC — data sem fuso é UTC, Magalu não é o cliente, espera só em waiting_seller e responde a quem falou por último", () => {
  expect(dataSac("2026-11-27T11:09:31")).toBe(Date.parse("2026-11-27T11:09:31Z"));
  expect(dataSac("2026-11-27T11:09:31-03:00")).toBe(Date.parse("2026-11-27T14:09:31Z"));
  const mag = msgTicket({ id: "m1", created_at: "2026-11-27T11:09:32", message: "Postagem atrasada", sender: { type: "channel" } });
  const cli = msgTicket({ id: "m2", created_at: "2026-11-27T12:00:00", message: "Cadê meu pedido?", sender: { type: "customer" } });
  const loja = msgTicket({ id: "m3", created_at: "2026-11-27T13:00:00", message: "Já foi postado", sender: { type: "seller" } });
  expect([mag.de, cli.de, loja.de]).toEqual(["marketplace", "cliente", "loja"]);
  expect(esperandoTicket("waiting_seller", [mag], 0)).toBe(mag.em);
  expect(esperandoTicket("waiting_customer", [mag, cli], 0)).toBeNull();
  expect(esperandoTicket("waiting_seller", [mag, cli, loja], 5)).toBe(5); // a Magalu diz que é a vez da loja, mesmo depois da resposta
  expect(destinoTicket([mag])).toBe("channel");
  expect(destinoTicket([mag, cli])).toBe("customer");
});

test("Magalu: aviso de atraso resolvido quando a entrega já foi faturada/despachada ou o pedido cancelado", async () => {
  const { situacaoEntregaMagalu } = await import("./regras.ts");
  expect(situacaoEntregaMagalu({ status: "approved", deliveries: [{ status: "approved" }] })).toBeNull(); // caso de 01/12
  expect(situacaoEntregaMagalu({ status: "approved", deliveries: [{ status: "shipped" }] })).toBe("despachado"); // caso de 19/11
  expect(situacaoEntregaMagalu({ deliveries: [{ status: "invoiced" }] })).toBe("despachado");
  expect(situacaoEntregaMagalu({ deliveries: [{ status: "cancelled" }] })).toBe("cancelado");
  expect(situacaoEntregaMagalu({ deliveries: [{ status: "cancelled" }, { status: "approved" }] })).toBeNull();
  expect(situacaoEntregaMagalu(undefined)).toBeNull();
});
