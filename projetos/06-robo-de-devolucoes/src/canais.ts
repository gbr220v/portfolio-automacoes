// Motivo da devolução e lista "a caminho", pela API de cada canal (só leitura).
// ML: claims do pedido · TikTok: returns/search · Dafiti: arquivo STATUS_DE_DEVOLUCAO (Documentos Legais).
// Endpoints e pegadinhas de cada API ficam documentados junto dos clientes de cada canal (compartilhado/canais).
import { inflateRawSync } from "node:zlib";
import { conectar as mlConectar, chamar as mlChamar, type Conexao } from "../../../compartilhado/canais/mercadolivre.ts";
import { conectar as ttConectar, chamar as ttChamar } from "../../../compartilhado/canais/tiktok.ts";
import { chamar as dafChamar } from "../../../compartilhado/canais/dafiti.ts";
import { conectar as spConectar, chamar as spChamar } from "../../../compartilhado/canais/shopee.ts";
import { MOTIVO, motivoDafiti, motivoML, motivoShopee, motivoTikTok } from "./motivos.ts";

export interface Motivo {
  motivo: string; // item da lista da planilha, ou "" (a equipe preenche)
  tipo: "Devolução" | "Troca" | "Estorno";
  detalhe: string; // texto original do canal, vai para "Detalhes"
  pedidoCanal?: string; // nº do pedido como a equipe usa (ex.: Dafiti "46…")
  cliente?: string;
}
const semMotivo = (detalhe: string): Motivo => ({ motivo: "", tipo: "Devolução", detalhe });
const dataBR = (iso: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");

// ───────────────────────────── Mercado Livre ─────────────────────────────
const mlConexoes = new Map<string, Conexao>();
async function ml(conta: string) {
  if (!mlConexoes.has(conta)) mlConexoes.set(conta, await mlConectar(conta));
  return mlConexoes.get(conta)!;
}
const mlRazoes = new Map<string, any>();
async function razaoML(c: Conexao, id: string) {
  if (!mlRazoes.has(id)) mlRazoes.set(id, await mlChamar(c, "GET", `/post-purchase/v1/claims/reasons/${id}`).catch(() => ({ id, name: "", detail: id })));
  return mlRazoes.get(id);
}

/**
 * A reclamação que decide o motivo: a que terminou em devolução ou troca; senão a de devolução/troca; senão qualquer
 * uma que não seja a desistência antes da entrega (cancel_purchase).
 */
export function reclamacaoQueVale(reclamacoes: any[]): any | undefined {
  const r = reclamacoes.filter((x) => x && x.type !== "cancel_purchase");
  return r.find((x) => /item_returned|item_changed/.test(x.resolution?.reason ?? ""))
    ?? r.find((x) => x.type === "returns" || x.type === "change") ?? r[0];
}

/**
 * Como o ML diz o que aconteceu com um pedido que virou nota de devolução.
 * O ML também CANCELA o pedido quando uma reclamação termina em devolução ou troca ("Mediations cancel the order",
 * "Orders cannot determine a valid cause"): o par foi entregue e voltou, então é devolução, com o motivo da
 * reclamação. Só é CANCELADO o pedido cancelado sem entrega (achado em 14/10/2026: em setembro, 92 dos 116
 * "cancelados" eram devoluções e trocas por reclamação, e saíam da taxa de trocas).
 */
export function situacaoML(o: any, reclamacoes: any[]): { tipo: "cancelado" | "insucesso" | "sem-reclamacao"; detalhe: string } | { tipo: "reclamacao"; claim: any } {
  const claim = reclamacaoQueVale(reclamacoes);
  if (o.status === "cancelled") {
    const porque = `ML: pedido cancelado${o.cancel_detail?.description ? ` (${o.cancel_detail.description})` : ""}`;
    if (o.cancel_detail?.code === "shipment_not_delivered") return { tipo: "insucesso", detalhe: `${porque}: o pacote voltou sem ser entregue` };
    if (!(o.tags ?? []).includes("delivered") || !claim) return { tipo: "cancelado", detalhe: porque };
  }
  return claim ? { tipo: "reclamacao", claim } : { tipo: "sem-reclamacao", detalhe: "ML: sem reclamação aberta no pedido" };
}

/** Motivo de um pedido do ML: o da reclamação (devolução ou troca); cancelado sem entrega → CANCELADO. */
export async function motivoPedidoML(conta: "A" | "B", orderId: string): Promise<Motivo> {
  const c = await ml(conta);
  const o = await mlChamar(c, "GET", `/orders/${orderId}`);
  const reclamacoes = [];
  for (const m of o.mediations ?? []) reclamacoes.push(await mlChamar(c, "GET", `/post-purchase/v1/claims/${m.id}`).catch(() => null));
  // A equipe às vezes anota o nº do PACOTE (pack_id, "2000…") em vez do nº do pedido: vai como apelido do pedido
  // (dois casos de set/2026, que o robô lançaria em dobro). Para o ML, pedidoCanal só entra nos apelidos.
  const pacote = o.pack_id ? { pedidoCanal: String(o.pack_id) } : {};
  const s = situacaoML(o, reclamacoes);
  if (s.tipo === "cancelado") return { motivo: MOTIVO.CANCELADO, tipo: "Estorno", detalhe: s.detalhe, ...pacote };
  if (s.tipo === "insucesso") return { motivo: MOTIVO.INSUCESSO, tipo: "Devolução", detalhe: s.detalhe, ...pacote };
  if (s.tipo === "sem-reclamacao") return { ...semMotivo(s.detalhe), ...pacote };
  const razao = await razaoML(c, s.claim.reason_id);
  const troca = s.claim.type === "change" || s.claim.resolution?.reason === "item_changed";
  return {
    motivo: motivoML(razao.name ?? ""),
    tipo: troca ? "Troca" : "Devolução",
    detalhe: `ML: ${razao.detail ?? s.claim.reason_id}${o.status === "cancelled" ? " (o ML cancelou o pedido ao fechar a reclamação)" : ""}`,
    ...pacote,
  };
}

export interface ACaminho {
  situacao: string; // "CHEGOU — emitir nota", "a caminho", ...
  canal: string;
  conta: string;
  login: "A" | "B" | "C";
  pedido: string; // como a equipe usa
  pedidoSoftup: { campo: "PedidoLojaVirtualVarchar" | "PedidoLojaVirtual"; valor: string };
  cliente: string;
  sku: string;
  motivo: string;
  motivoCanal: string;
  abertaEm: string; // dd/mm/aaaa
  chegouEm: string;
  rastreio: string;
}
export const CHEGOU = "CHEGOU — emitir nota";

/** Devoluções e trocas do ML abertas nos últimos `dias`, com a situação da volta. */
export async function aCaminhoML(conta: "A" | "B", dias: number): Promise<ACaminho[]> {
  const c = await ml(conta);
  const desde = new Date(Date.now() - dias * 864e5).toISOString().slice(0, 10);
  const lista: ACaminho[] = [];
  for (const tipo of ["returns", "change"]) {
    for (let off = 0; off < 1000; off += 50) {
      const r = await mlChamar(c, "GET", "/post-purchase/v1/claims/search", {
        player_role: "respondent", player_user_id: c.token.user_id, type: tipo,
        range: `date_created:after:${desde}T00:00:00.000-03:00`, limit: 50, offset: off, sort: "date_created:desc",
      });
      for (const claim of r.data ?? []) {
        if (claim.resource !== "order") continue;
        const volta = await mlChamar(c, "GET", `/post-purchase/v2/claims/${claim.id}/returns`).catch(() => null);
        if (!volta || /cancel|expired|failed/.test(volta.status ?? "")) continue;
        const envios: any[] = volta.shipments ?? [];
        const paraNos = envios.find((s) => s.destination?.name === "seller_address");
        const armazem = envios.find((s) => s.destination?.name === "warehouse");
        let situacao = "aguardando o cliente postar";
        if (paraNos?.status === "delivered") situacao = CHEGOU;
        else if (paraNos) situacao = "a caminho";
        else if (armazem?.status === "delivered") situacao = "no armazém do ML (triagem)";
        else if (armazem && armazem.status !== "pending" && armazem.status !== "ready_to_ship") situacao = "a caminho do armazém do ML";
        const o = await mlChamar(c, "GET", `/orders/${claim.resource_id}`).catch(() => null);
        const razao = await razaoML(c, claim.reason_id);
        const comprador = [o?.buyer?.first_name, o?.buyer?.last_name].filter(Boolean).join(" ") || o?.buyer?.nickname || "";
        lista.push({
          situacao, canal: "Mercado Livre", conta: conta === "A" ? "Loja A" : "Loja B", login: conta,
          pedido: String(claim.resource_id),
          pedidoSoftup: { campo: "PedidoLojaVirtual", valor: String(claim.resource_id) },
          cliente: comprador,
          sku: (o?.order_items ?? []).map((i: any) => i.item?.seller_sku).filter(Boolean).join(", "),
          motivo: motivoML(razao.name ?? ""), motivoCanal: razao.detail ?? claim.reason_id,
          abertaEm: dataBR(String(claim.date_created).slice(0, 10)),
          chegouEm: situacao === CHEGOU ? dataBR(String(volta.last_updated ?? "").slice(0, 10)) : "",
          rastreio: (paraNos ?? armazem)?.tracking_number ?? "",
        });
      }
      if (!r.data?.length || off + 50 >= (r.paging?.total ?? 0)) break;
    }
  }
  return lista;
}

// ───────────────────────────── TikTok Shop ─────────────────────────────
const ttDevolucoes = new Map<string, Map<string, any>>(); // conta → order_id → return mais recente
async function devolucoesTikTok(conta: string, dias: number) {
  if (ttDevolucoes.has(conta)) return ttDevolucoes.get(conta)!;
  const { cred, token, loja } = await ttConectar(conta);
  const desde = Math.floor((Date.now() - dias * 864e5) / 1000);
  const porPedido = new Map<string, any>();
  let pageToken = "";
  // (o filtro create_time_ge não é respeitado pela API; a lista vem inteira e o corte por data é de quem usa)
  for (let i = 0; i < 100; i++) {
    const q: Record<string, string> = { page_size: "50", shop_cipher: loja.cipher };
    if (pageToken) q.page_token = pageToken;
    const r = await ttChamar(cred, token, "POST", "/return_refund/202309/returns/search", q, { create_time_ge: desde });
    for (const d of r.return_orders ?? []) {
      const atual = porPedido.get(d.order_id);
      if (!atual || d.create_time > atual.create_time) porPedido.set(d.order_id, d);
    }
    pageToken = r.next_page_token ?? "";
    if (!pageToken || !(r.return_orders ?? []).length) break;
  }
  ttDevolucoes.set(conta, porPedido);
  return porPedido;
}
async function pedidosTikTok(conta: string, ids: string[]) {
  const { cred, token, loja } = await ttConectar(conta);
  const res = new Map<string, any>();
  for (let i = 0; i < ids.length; i += 50) {
    const r = await ttChamar(cred, token, "GET", "/order/202309/orders", { ids: ids.slice(i, i + 50).join(","), shop_cipher: loja.cipher });
    for (const o of r.orders ?? []) res.set(String(o.id), o);
  }
  return res;
}

export async function motivoPedidoTikTok(conta: string, orderId: string): Promise<Motivo> {
  const d = (await devolucoesTikTok(conta, 180)).get(orderId);
  if (d && !/CANCEL/.test(d.return_status)) {
    return { motivo: motivoTikTok(d.return_reason ?? ""), tipo: "Devolução", detalhe: `TikTok: ${d.return_reason_text ?? d.return_reason}` };
  }
  const o = (await pedidosTikTok(conta, [orderId])).get(orderId);
  if (o?.status === "CANCELLED") return { motivo: MOTIVO.CANCELADO, tipo: "Estorno", detalhe: "TikTok: pedido cancelado" };
  return semMotivo("TikTok: sem devolução aberta no pedido");
}

const TT_SITUACAO: Record<string, string> = {
  AWAITING_BUYER_SHIP: "aguardando o cliente postar",
  BUYER_SHIPPED_ITEM: "a caminho (cliente postou)",
  RETURN_OR_REFUND_REQUEST_PENDING: "aguardando aprovação",
  RETURN_OR_REFUND_REQUEST_COMPLETE: CHEGOU,
};
export async function aCaminhoTikTok(conta: "A" | "C", dias: number): Promise<ACaminho[]> {
  // o returns/search ignora o create_time_ge (trouxe devoluções de abril num filtro de 45 dias): filtra aqui
  const desde = Math.floor((Date.now() - dias * 864e5) / 1000);
  const devs = [...(await devolucoesTikTok(conta, 180)).values()]
    .filter((d) => d.create_time >= desde && d.return_type !== "REFUND" && TT_SITUACAO[d.return_status]);
  const pedidos = await pedidosTikTok(conta, devs.map((d) => String(d.order_id)));
  const dt = (s: number) => dataBR(new Date(s * 1000 - 3 * 36e5).toISOString().slice(0, 10));
  return devs.map((d) => ({
    situacao: TT_SITUACAO[d.return_status], canal: "TikTok", conta: conta === "A" ? "Loja A" : "Loja C", login: conta,
    pedido: String(d.order_id), pedidoSoftup: { campo: "PedidoLojaVirtualVarchar" as const, valor: String(d.order_id) },
    cliente: pedidos.get(String(d.order_id))?.recipient_address?.name ?? "",
    sku: (d.return_line_items ?? []).map((l: any) => l.seller_sku).join(", "),
    motivo: motivoTikTok(d.return_reason ?? ""), motivoCanal: d.return_reason_text ?? "",
    abertaEm: dt(d.create_time), chegouEm: TT_SITUACAO[d.return_status] === CHEGOU ? dt(d.update_time ?? d.create_time) : "",
    rastreio: d.return_tracking_number ?? "",
  }));
}

// ───────────────────────────── Shopee ─────────────────────────────
// Conectada em produção em 05/10/2026 (lojas A, B e C). Na SoftUp o pedido é o próprio order_sn (PedidoLojaVirtualVarchar).
// O token é renovado às 9h10 pela tarefa "Shopee - renovar token"; o robô roda às 10h com ele ainda válido.
type ContaShopee = "A" | "B" | "C";
const spConexoes = new Map<string, Awaited<ReturnType<typeof spConectar>>>();
async function shopee(conta: ContaShopee) {
  if (!spConexoes.has(conta)) spConexoes.set(conta, await spConectar(conta));
  const { cred, token } = spConexoes.get(conta)!;
  return (caminho: string, q: Record<string, string>) => spChamar(cred, token, "GET", caminho, q);
}

const spDevolucoes = new Map<string, Map<string, any>>(); // conta → order_sn → devolução mais recente
/** Devoluções da loja nos últimos `dias` (a API aceita janelas de no máximo ~15 dias: varre em blocos de 14). */
async function devolucoesShopee(conta: ContaShopee, dias = 180) {
  if (spDevolucoes.has(conta)) return spDevolucoes.get(conta)!;
  const get = await shopee(conta);
  const agora = Math.floor(Date.now() / 1000);
  const porPedido = new Map<string, any>();
  for (let fim = agora; fim > agora - dias * 86400; fim -= 14 * 86400) {
    for (let pag = 0; pag < 50; pag++) {
      const r = await get("/api/v2/returns/get_return_list", {
        page_no: String(pag), page_size: "50", create_time_from: String(fim - 14 * 86400), create_time_to: String(fim),
      });
      for (const d of r.return ?? []) {
        const atual = porPedido.get(d.order_sn);
        if (!atual || d.create_time > atual.create_time) porPedido.set(d.order_sn, d);
      }
      if (!r.more) break;
    }
  }
  spDevolucoes.set(conta, porPedido);
  return porPedido;
}

export async function motivoPedidoShopee(conta: ContaShopee, orderSn: string): Promise<Motivo> {
  const d = (await devolucoesShopee(conta)).get(orderSn);
  if (d && d.status !== "CANCELLED") {
    return { motivo: motivoShopee(d.reason, d.text_reason ?? ""), tipo: "Devolução", detalhe: `Shopee: ${d.text_reason || d.reason}` };
  }
  const get = await shopee(conta);
  const o = (await get("/api/v2/order/get_order_detail", { order_sn_list: orderSn }).catch(() => null))?.order_list?.[0];
  if (o?.order_status === "CANCELLED") return { motivo: MOTIVO.CANCELADO, tipo: "Estorno", detalhe: "Shopee: pedido cancelado" };
  return semMotivo("Shopee: sem devolução aberta no pedido");
}

const SP_SITUACAO: Record<string, string> = {
  LOGISTICS_DELIVERY_DONE: CHEGOU,
  LOGISTICS_REQUEST_CREATED: "aguardando o cliente postar",
  LOGISTICS_PENDING_ARRANGE: "aguardando o cliente postar",
  LOGISTICS_READY: "aguardando o cliente postar",
  LOGISTICS_PICKUP_DONE: "a caminho",
  LOGISTICS_PICKUP_RETRY: "aguardando o cliente postar",
  LOGISTICS_DELIVERY_FAILED: "a volta não foi entregue (ver rastreio)",
  LOGISTICS_LOST: "extraviada na volta",
};
export async function aCaminhoShopee(conta: ContaShopee, dias: number): Promise<ACaminho[]> {
  const get = await shopee(conta);
  const desde = Math.floor(Date.now() / 1000) - dias * 86400;
  const dt = (s: number) => dataBR(new Date(s * 1000 - 3 * 36e5).toISOString().slice(0, 10));
  const lista: ACaminho[] = [];
  for (const d of (await devolucoesShopee(conta)).values()) {
    if (d.create_time < desde || d.status === "CANCELLED" || !d.needs_logistics) continue;
    const det = await get("/api/v2/returns/get_return_detail", { return_sn: d.return_sn }).catch(() => null);
    const log = det?.logistics_status ?? "";
    const situacao = SP_SITUACAO[log] ?? (log ? "a caminho" : "aguardando o cliente postar");
    let chegouEm = "";
    if (situacao === CHEGOU) {
      const t = await get("/api/v2/returns/get_reverse_tracking_info", { return_sn: d.return_sn }).catch(() => null);
      chegouEm = t?.reverse_logistics_update_time ? dt(t.reverse_logistics_update_time) : "";
    }
    lista.push({
      situacao, canal: "Shopee", conta: CONTA_SHOPEE[conta], login: conta,
      pedido: d.order_sn, pedidoSoftup: { campo: "PedidoLojaVirtualVarchar", valor: d.order_sn },
      cliente: "", // a Shopee mascara os dados do comprador (whitelist de IP desligada); o nome sai da SoftUp na nota
      sku: (d.item ?? []).map((i: any) => i.variation_sku || i.item_sku).filter(Boolean).join(", "),
      motivo: motivoShopee(d.reason, d.text_reason ?? ""), motivoCanal: d.text_reason || d.reason,
      abertaEm: dt(d.create_time), chegouEm, rastreio: d.tracking_number ?? "",
    });
  }
  return lista;
}
const CONTA_SHOPEE: Record<ContaShopee, string> = { A: "Loja A", B: "Loja B", C: "Loja C" };

// ───────────────────────────── Dafiti ─────────────────────────────
type ContaDafiti = "A" | "C";
export interface LinhaStatusDafiti {
  pedido: string; motivo: string; evento: string; dataEvento: string; dataPostagem: string; rastreio: string; status: string;
}

/** Lê o único arquivo de um .zip (deflate ou sem compressão) pelo diretório central. */
export function lerZip(buf: Uint8Array): string {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let fim = buf.length - 22;
  while (fim >= 0 && dv.getUint32(fim, true) !== 0x06054b50) fim--;
  if (fim < 0) throw new Error("zip sem diretório central");
  const central = dv.getUint32(fim + 16, true);
  const metodo = dv.getUint16(central + 10, true);
  const tamanho = dv.getUint32(central + 20, true);
  const local = dv.getUint32(central + 42, true);
  const inicio = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
  const dados = buf.subarray(inicio, inicio + tamanho);
  return new TextDecoder("utf-8").decode(metodo === 0 ? dados : inflateRawSync(dados));
}

export function lerCsvStatus(texto: string): LinhaStatusDafiti[] {
  const linhas = texto.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const cab = linhas[0].split(";").map((c) => c.trim());
  const col = (nome: string) => cab.indexOf(nome);
  return linhas.slice(1).map((l) => {
    const v = l.split(";");
    const pega = (nome: string) => (v[col(nome)] ?? "").trim();
    return {
      pedido: pega("numero_do_pedido"), motivo: pega("motivo_devolucao"), evento: pega("descricao_do_evento"),
      dataEvento: pega("data_do_evento"), dataPostagem: pega("data_de_postagem"), rastreio: pega("objeto_de_rastreio"), status: pega("src_status"),
      chave: pega("custom_primary_key"),
    } as LinhaStatusDafiti & { chave: string };
  });
}

const dafStatus = new Map<ContaDafiti, Map<string, LinhaStatusDafiti>>();
/** Junta os últimos arquivos STATUS_DE_DEVOLUCAO da conta (2 por semana, janela móvel de ~5 semanas cada).
 *  60 arquivos ≈ 7 meses: cobre devolução processada com atraso (o lote de setembro/2026 tinha vendas de abril). */
export async function statusDafiti(conta: ContaDafiti, arquivos = 60): Promise<Map<string, LinhaStatusDafiti>> {
  if (dafStatus.has(conta)) return dafStatus.get(conta)!;
  const lista: any[] = [];
  for (let offset = 0; lista.length < arquivos && offset < 1000; offset += 50) {
    const r: any = await dafChamar(conta, "/v2/seller/profile/external-files", { cru: true, query: { limit: 50, offset, sort: "uploadedAt", sortDir: "DESC" } });
    const pagina = r.items ?? [];
    lista.push(...pagina.filter((f: any) => /^STATUS_DE_DEVOLUCAO/i.test(f.fileName)));
    if (pagina.length < 50) break;
  }
  lista.splice(arquivos);
  const porPedido = new Map<string, LinhaStatusDafiti>();
  const vistos = new Set<string>();
  for (const f of lista) { // do mais novo para o mais velho: a primeira ocorrência é a mais atual
    const resp = await fetch(f.downloadUrl); // link assinado do S3: SEM o token, senão o S3 recusa
    if (!resp.ok) throw new Error(`Dafiti ${conta}: não baixei ${f.fileName} (${resp.status})`);
    for (const l of lerCsvStatus(lerZip(new Uint8Array(await resp.arrayBuffer()))) as (LinhaStatusDafiti & { chave: string })[]) {
      if (vistos.has(l.chave)) continue;
      vistos.add(l.chave);
      if (!porPedido.has(l.pedido)) porPedido.set(l.pedido, l);
    }
  }
  dafStatus.set(conta, porPedido);
  return porPedido;
}

/** Pedido da Dafiti pelo id interno (o "26…" que a SoftUp guarda): nº "46…", cliente e itens. */
export async function pedidoDafiti(conta: ContaDafiti, orderId: string) {
  return dafChamar<any>(conta, `/v2/orders/${orderId}`, { cru: true }).catch(() => null);
}

export async function motivoPedidoDafiti(conta: ContaDafiti, orderId: string, skus: string[]): Promise<Motivo> {
  const o = await pedidoDafiti(conta, orderId);
  const numero = o?.number ? String(o.number) : "";
  const cliente = o?.customer ? `${o.customer.firstName ?? ""} ${o.customer.lastName ?? ""}`.trim() : "";
  const st = numero ? (await statusDafiti(conta)).get(numero) : undefined;
  if (st?.motivo) return { motivo: motivoDafiti(st.motivo), tipo: "Devolução", detalhe: `Dafiti: ${st.motivo}`, pedidoCanal: numero, cliente };
  const itens = (o?.items ?? []).filter((i: any) => !skus.length || skus.includes(i.product?.sellerSku));
  if (itens.some((i: any) => i.status === "canceled")) return { motivo: MOTIVO.CANCELADO, tipo: "Estorno", detalhe: "Dafiti: item cancelado", pedidoCanal: numero, cliente };
  const falha = itens.find((i: any) => i.status === "failed" || i.failureReason?.name);
  if (falha) return { motivo: MOTIVO.INSUCESSO, tipo: "Devolução", detalhe: `Dafiti: ${falha.failureReason?.description ?? "entrega não realizada"}`, pedidoCanal: numero, cliente };
  const entregue = itens.length && itens.every((i: any) => i.status === "delivered");
  const detalhe = entregue ? "Dafiti: pedido consta como entregue, sem devolução registrada no canal" : "Dafiti: motivo fora do relatório STATUS_DE_DEVOLUCAO";
  return { ...semMotivo(detalhe), pedidoCanal: numero, cliente };
}

const DAF_SITUACAO: Record<string, string> = {
  DELIVERED: CHEGOU, IN_TRANSIT: "a caminho", TO_BE_DELIVERED: "a caminho", WAITING_FOR_DROP_OFF: "aguardando o cliente postar",
};
export async function aCaminhoDafiti(conta: ContaDafiti): Promise<ACaminho[]> {
  const lista: ACaminho[] = [];
  for (const st of (await statusDafiti(conta)).values()) {
    const situacao = DAF_SITUACAO[st.evento] ?? st.evento.toLowerCase();
    const r: any = await dafChamar(conta, "/v2/orders", { cru: true, query: { "orderNumbers[]": [st.pedido], limit: 1, offset: 0 } }).catch(() => null);
    const o = r?.items?.[0];
    lista.push({
      situacao, canal: "Dafiti", conta: conta === "A" ? "Loja A" : "Loja C", login: conta,
      pedido: st.pedido, pedidoSoftup: { campo: "PedidoLojaVirtualVarchar", valor: o?.id ? String(o.id) : "" },
      cliente: o?.customer ? `${o.customer.firstName ?? ""} ${o.customer.lastName ?? ""}`.trim() : "",
      sku: (o?.items ?? []).filter((i: any) => /return/.test(i.status)).map((i: any) => i.product?.sellerSku).join(", "),
      motivo: motivoDafiti(st.motivo), motivoCanal: st.motivo,
      abertaEm: dataBR(st.dataPostagem), chegouEm: situacao === CHEGOU ? dataBR(st.dataEvento) : "", rastreio: st.rastreio,
    });
  }
  return lista;
}
