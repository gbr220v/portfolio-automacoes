// resumo.ts — Resumo do dono: toda manhã, no Telegram do dono, os pontos-chave que ele pediu em 24/11/2026
// ("pode me enviar no telegram todos esses 5 pontos chaves de manhã").
//
//   bun resumo.ts                  vendas de ontem (fuso de Brasília) e manda no Telegram
//   bun resumo.ts --simular        só mostra na tela, não manda nada
//   bun resumo.ts --dia=2026-11-23 como se "ontem" fosse esse dia
//
//   1. Vendas de ontem por empresa e canal: SoftUp (o ERP), os 5 logins, sem devolução (DEV). Marketplace no padrão da
//      planilha (×10/7, ver FATOR_MKT); site, parceiro de dropshipping e venda sem canal como estão. Comparado com o
//      mesmo dia da semana anterior.
//   2. Meta do mês: meta\metas.json e a curva da sentinela da meta: o peso de cada dia é a venda de marketplace do mesmo
//      dia da semana 52 semanas antes. Marketplace = A/B/C com canal, menos DEV/parceiro/Loja.
//   3. Preço abaixo da regra: o preço que a LOJA deu em cada par vendido ontem contra a regra de todos os canais
//      (alvoDoSku, na data da venda). Desconto bancado pelo canal não conta.
//      - TikTok (pela API): preço cheio − desconto do vendedor (o desconto do TikTok fica fora).
//      - Shopee (pela API, escrow): preço da promoção − cupom da loja (moedas e cupom da Shopee ficam fora).
//      - SHEIN (pela API): POR − promoção da loja − cupom da loja.
//      - ML, Dafiti, Netshoes, Amazon e outros: valor do item na SoftUp × 10/7 (o ML bate com a regra ao centavo).
//   4. Sem resposta agora: o que os robôs da VPS guardam (vigia do chat e reclamações, vendas do parceiro sem SKU, estoque).
//   5. Demandas atrasadas: o quadro de demandas do dono no Monday.
//   6. Vendas com prejuízo (02/12/2026, alertas da precificação): as vendas pagas de ontem com margem negativa e a causa
//      de cada uma (amostra/brinde, ADS, abaixo da tabela, preço que não cobre neste canal).
//      A conta é do sistema de precificação, sobre a base que a rotina das 6h15 atualiza na VPS.
//
// Cada parte que falhar vira uma linha "não consegui ler" e o resto sai assim mesmo. Não lê nada de cliente (LGPD):
// só SKU, valores e status. Manda só para o chat do dono; não edita nem apaga nada.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { consultarVendasItens, type Venda } from "../externo.ts";

const CRED = process.env.CREDENCIAIS ?? "./credenciais";
const ARQ_CHAVES = `${CRED}/softup-chaves.txt`;
const ARQ_MONDAY = `${CRED}/monday-api.txt`;
const BASE = process.env.SOFTUP_BASE ?? "https://api.exemplo.com.br/sistema/rest";
const L1 = process.env.RAIZ_ROBOS ?? join(import.meta.dir, "..");
const DADOS = join(import.meta.dir, "dados");
const QUADRO_DEMANDAS = Number(process.env.MONDAY_QUADRO ?? 0);

// padrão de análise da empresa: marketplace ×10/7 (o número que vai para a planilha de vendas)
const FATOR_MKT = 10 / 7;
// decisão do dono (25/11/2026): a meta é comparada com o NÚMERO DA PLANILHA (marketplace ×10/7), o mesmo das vendas
// de ontem e do painel. (A sentinela da meta, um robô mais antigo, ainda compara sem o fator.)
const META_COM_FATOR = true;

const LOGINS: [string, RegExp][] = [
  ["A", /^\s*CHAVE_A\s*[=:]\s*(\S+)/m],
  ["B", /^\s*CHAVE_B\s*[=:]\s*(\S+)/m],
  ["C", /^\s*CHAVE_C\s*[=:]\s*(\S+)/m],
  ["SITE_A", /^\s*CHAVE_SITE_A\s*[=:]\s*(\S+)/m],
  ["SITE_D", /^\s*CHAVE_SITE_D\s*[=:]\s*(\S+)/m],
];
const EMPRESA: Record<string, string> = { A: "Loja A", B: "Loja B", C: "Loja C", SITE_A: "Site da Loja A", SITE_D: "Site da Loja D" };
const CANAL: Record<string, string> = {
  ML: "ML", DAFITI: "Dafiti", NETSHOES: "Netshoes", "CLUBE NETS": "Clube Netshoes", Shein: "SHEIN", SHEIN: "SHEIN", AMAZON: "Amazon",
  MAGALU: "Magalu", ZATTINI: "Zattini", Loja: "site", Parceiro: "parceiro (atacado)", TikTok: "TikTok", Shopee: "Shopee", "": "sem canal",
};
const NAO_MKT = /^(DEV|Parceiro|Loja|NuvemShop)/i;
const NAO_PRODUTO = /^(FRETE|CARIMBO|ETIQ)/i;
const ehMarketplace = (canal: string) => !!canal && !NAO_MKT.test(canal);

const arg = (n: string) => Bun.argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
const simular = Bun.argv.includes("--simular");
// Os mesmos números em forma de dados para o Painel Geral (painel/montar.ts lê dados/painel.json na VPS, às 7h40).
const PAINEL: Record<string, unknown> = {};

// ───────────────────────── datas e números ─────────────────────────
const DIA = 86_400_000;
const hojeBR = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const somar = (s: string, dias: number) => { const [a, m, d] = s.split("-").map(Number); return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10); };
const SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const diaSemana = (s: string) => SEMANA[new Date(`${s}T12:00:00Z`).getUTCDay()];
const br = (s: string) => s.split("-").reverse().slice(0, 2).join("/");
const inicioBR = (s: string) => Date.parse(`${s}T00:00:00-03:00`);
const meioDia = (s: string) => Date.parse(`${s}T12:00:00-03:00`);
const r2 = (n: number) => Math.round(n * 100) / 100;
const reais = (n: number) => `R$ ${Math.round(n).toLocaleString("pt-BR")}`;
const centavos = (n: number) => `R$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const mil = (n: number) => (Math.abs(n) >= 1000 ? `${(n / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : `${Math.round(n)}`);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const num = (q: unknown) => Number(String(q ?? 0).replace(",", ".")) || 0;
const html = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const pares = (q: number) => `${q.toLocaleString("pt-BR")} ${q === 1 ? "par" : "pares"}`;

// ───────────────────────── SoftUp ─────────────────────────
const chaves = () => {
  const texto = readFileSync(ARQ_CHAVES, "utf-8");
  return LOGINS.map(([id, re]) => {
    const chave = texto.match(re)?.[1];
    if (!chave) throw new Error(`falta a chave do login ${id} no arquivo de chaves da SoftUp`);
    return { id, chave };
  });
};

const cacheDia = new Map<string, Venda[]>();
/** Vendas de um dia dos logins pedidos (com _empresaId), com 3 tentativas porque a SoftUp às vezes estoura o tempo. */
async function vendasDoDia(dia: string, ids = LOGINS.map((l) => l[0])): Promise<Venda[]> {
  const todas: Venda[] = [];
  for (const { id, chave } of chaves().filter((c) => ids.includes(c.id))) {
    const k = `${id}|${dia}`;
    if (!cacheDia.has(k)) {
      let vs: Venda[] | null = null;
      for (let t = 1; !vs; t++) {
        try { vs = await consultarVendasItens(BASE, chave, dia, dia, { timeoutMs: 120_000 }); } catch (e) {
          if (t >= 3) throw new Error(`SoftUp ${id} ${br(dia)}: ${String(e).slice(0, 150)}`);
          await Bun.sleep(20_000 * t);
        }
      }
      for (const v of vs) v._empresaId = id;
      cacheDia.set(k, vs);
    }
    todas.push(...cacheDia.get(k)!);
  }
  return todas;
}

const canalDe = (v: Venda) => String(v.PDVCodInterno ?? "").trim();
const valorDe = (v: Venda) => num(v.PDVTotalGeral) * (ehMarketplace(canalDe(v)) ? FATOR_MKT : 1);
const paresDe = (v: Venda) => (v.Itens ?? []).filter((i) => !NAO_PRODUTO.test(String(i.ProdutoReferencia ?? ""))).reduce((a, i) => a + num(i.PDVItemQuantidade), 0);

// ───────────────────────── 1. vendas de ontem ─────────────────────────
async function parteVendas(ontem: string): Promise<string[]> {
  const [vs, semanaPassada] = [await vendasDoDia(ontem), await vendasDoDia(somar(ontem, -7)).catch(() => null)];
  const validas = vs.filter((v) => !/^DEV/i.test(canalDe(v)));
  const total = validas.reduce((a, v) => a + valorDe(v), 0);
  const totalPares = validas.reduce((a, v) => a + paresDe(v), 0);
  const linhas = [`🛒 <b>1. Vendas de ontem</b> (${diaSemana(ontem)}, ${br(ontem)}): <b>${reais(total)}</b> · ${validas.length.toLocaleString("pt-BR")} pedidos · ${pares(totalPares)}`];
  const painel = {
    dia: ontem, total: r2(total), pedidos: validas.length, pares: totalPares, semanaPassada: null as number | null,
    porEmpresa: LOGINS.map(([id]) => {
      const daqui = validas.filter((v) => v._empresaId === id);
      const porCanal = new Map<string, number>();
      for (const v of daqui) { const c = CANAL[canalDe(v)] ?? canalDe(v); porCanal.set(c, (porCanal.get(c) ?? 0) + valorDe(v)); }
      return { id, empresa: EMPRESA[id], total: r2(daqui.reduce((a, v) => a + valorDe(v), 0)), pedidos: daqui.length,
        canais: [...porCanal].sort((a, b) => b[1] - a[1]).map(([canal, valor]) => ({ canal, valor: r2(valor) })) };
    }).filter((e) => e.pedidos),
  };
  PAINEL.vendas = painel;
  if (semanaPassada) {
    const antes = semanaPassada.filter((v) => !/^DEV/i.test(canalDe(v))).reduce((a, v) => a + valorDe(v), 0);
    painel.semanaPassada = r2(antes);
    if (antes > 0) { const d = pct(total, antes) - 100; linhas.push(`${d >= 0 ? "📈" : "📉"} ${d >= 0 ? "+" : ""}${d}% sobre ${diaSemana(ontem)} passada (${br(somar(ontem, -7))}: ${reais(antes)})`); }
  }
  for (const [id] of LOGINS) {
    const daqui = validas.filter((v) => v._empresaId === id);
    if (!daqui.length) continue;
    const porCanal = new Map<string, number>();
    for (const v of daqui) { const c = CANAL[canalDe(v)] ?? canalDe(v); porCanal.set(c, (porCanal.get(c) ?? 0) + valorDe(v)); }
    const canais = [...porCanal].sort((a, b) => b[1] - a[1]).map(([c, x]) => `${html(c)} ${mil(x)}`).join(" · ");
    linhas.push(`• <b>${EMPRESA[id]}</b> ${reais(daqui.reduce((a, v) => a + valorDe(v), 0))} (${daqui.length}): ${canais}`);
  }
  linhas.push(`<i>Marketplace no padrão da planilha (10/7). FULL do ML não passa pela SoftUp.</i>`);
  return linhas;
}

// ───────────────────────── 2. meta do mês ─────────────────────────
type Dias = Record<string, { mkt: number; em: number }>;
/** Venda de marketplace (A/B/C) de cada dia; dia com mais de 3 dias fica guardado, os recentes são lidos de novo. */
async function marketplacePorDia(ini: string, fim: string, arquivo: string, refazerRecentes = true): Promise<Record<string, number>> {
  mkdirSync(DADOS, { recursive: true });
  const guardado: Dias = existsSync(arquivo) ? JSON.parse(readFileSync(arquivo, "utf8")) : {};
  const limite = somar(hojeBR(), -3);
  for (let d = ini; d <= fim; d = somar(d, 1)) {
    if (guardado[d] && (!refazerRecentes || d < limite)) continue;
    const vs = await vendasDoDia(d, ["A", "B", "C"]);
    guardado[d] = { mkt: r2(vs.filter((v) => ehMarketplace(canalDe(v))).reduce((a, v) => a + num(v.PDVTotalGeral), 0)), em: Date.now() };
  }
  writeFileSync(arquivo, JSON.stringify(guardado, null, 1));
  const saida: Record<string, number> = {};
  for (let d = ini; d <= fim; d = somar(d, 1)) saida[d] = guardado[d]?.mkt ?? 0;
  return saida;
}

/** Peso de cada dia do mês (a mesma curva da sentinela): mesmo dia da semana, 52 semanas antes. */
async function curva(mes: string): Promise<Record<string, number>> {
  const arq = join(DADOS, `curva-${mes}.json`);
  if (existsSync(arq)) return JSON.parse(readFileSync(arq, "utf8"));
  const ini = `${mes}-01`;
  const [a, m] = mes.split("-").map(Number);
  const ultimo = new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
  const ref = await marketplacePorDia(somar(ini, -364), somar(ultimo, -364), join(DADOS, `ano-passado-${mes}.json`), false);
  const porDia: Record<string, number> = {};
  for (let d = ini; d <= ultimo; d = somar(d, 1)) porDia[d] = ref[somar(d, -364)] ?? 0;
  const tot = Object.values(porDia).reduce((x, y) => x + y, 0);
  const pesos = Object.fromEntries(Object.entries(porDia).map(([d, v]) => [d, tot ? v / tot : 0]));
  writeFileSync(arq, JSON.stringify(pesos, null, 1));
  return pesos;
}

async function parteMeta(ontem: string): Promise<string[]> {
  const mes = ontem.slice(0, 7);
  const nomeMes = new Date(`${mes}-15T12:00:00Z`).toLocaleString("pt-BR", { month: "long", timeZone: "UTC" });
  const metas: Record<string, number> = existsSync(join(L1, "meta", "metas.json")) ? JSON.parse(readFileSync(join(L1, "meta", "metas.json"), "utf8")) : {};
  const meta = metas[mes] ?? 0;
  const dias = await marketplacePorDia(`${mes}-01`, ontem, join(DADOS, `marketplace-${mes}.json`));
  const f = META_COM_FATOR ? FATOR_MKT : 1;
  const acum = Object.values(dias).reduce((a, b) => a + b, 0) * f;
  const vOntem = (dias[ontem] ?? 0) * f;
  const regua = META_COM_FATOR ? "" : " <i>(valor da SoftUp, a mesma régua da sentinela da meta)</i>";
  PAINEL.meta = { mes, meta, acumulado: r2(acum), ontem: r2(vOntem), porDia: Object.entries(dias).map(([dia, v]) => ({ dia, venda: r2(v * f) })) };
  if (!meta) return [`🎯 <b>2. Meta de ${nomeMes}</b>: marketplaces ${reais(acum)} até ontem.${regua}`, `Ainda não há meta para ${nomeMes}: me diga o número e ela entra aqui.`];
  const pesos = await curva(mes);
  const todos = Object.keys(pesos).sort();
  const pesoAte = todos.filter((d) => d <= ontem).reduce((a, d) => a + pesos[d], 0);
  const previsto = meta * pesoAte;
  const projecao = pesoAte ? acum / pesoAte : 0;
  const restantes = todos.filter((d) => d > ontem).length;
  const falta = Math.max(0, meta - acum);
  Object.assign(PAINEL.meta as object, {
    previsto: r2(previsto), projecao: r2(projecao), falta: r2(falta), diasRestantes: restantes,
    porDia: todos.map((d) => ({ dia: d, venda: d <= ontem ? r2((dias[d] ?? 0) * f) : null, metaDia: r2(meta * (pesos[d] ?? 0)) })),
  });
  const linhas = [
    `🎯 <b>2. Meta de ${nomeMes}</b> (marketplaces): <b>${reais(acum)} de ${reais(meta)} (${pct(acum, meta)}%)</b>${regua}`,
    `Previsto até ontem pela curva: ${reais(previsto)} → ${pct(acum, previsto)}% do previsto · ontem ${reais(vOntem)} (meta do dia ${reais(meta * (pesos[ontem] ?? 0))})`,
    `Projeção do mês: <b>${reais(projecao)}</b>${falta > 0 && restantes ? ` · faltam ${reais(falta)} em ${restantes} dias (${reais(falta / restantes)} por dia)` : falta === 0 ? " · meta batida ✅" : ""}`,
  ];
  return linhas;
}

// ───────────────────────── 3. preço abaixo da regra ─────────────────────────
type Par = { canal: string; conta: string; sku: string; titulo: string; qtd: number; preco: number; quando: number; causa: string };
type Alvo = { preco: number; origem: string } | { erro: string };

// exceção decidida: chinelo na Dafiti tem um preço próprio, abaixo da regra (valor fictício aqui)
const PRECO_CHINELO_DAFITI = Number(process.env.PRECO_CHINELO_DAFITI ?? 99.9);

// SKU do vendedor da SHEIN em vários formatos (cópia do lerSku do robô da SHEIN, que lê a planilha ao ser importado).
// Os códigos de linha, de fornecedor e as referências abaixo são fictícios.
const LINHAS_SKU = new Set(["MAS", "FEM", "A", "FXT", "FXTWN", "FXA"]);
const RUIDO = new Set(["ADULTO", "MASCULINA", "MASCULINO", "FEMININO", "FEMININA", "BOTA", "BOTAFEMININO", "TENIS"]);
const REF = /^([A-Z]?\d{2,4}|CH2?|R\d{1,2}|F0\d)$/;
const COR_SHEIN: Record<string, string> = {
  OCREMOSTARDA: "MOSTARDA", VERDEMILITAR: "MILITAR", "1001|CAFE": "TERRACAFE", "1002|CAFE": "MARROMCAFE",
  "1002|BRANCOEBEGE": "BEGEOFF", "1003|VERDE": "VERDEMUSGO", "1003|CHOCOLATE": "CAFE", "1004|NIQUELALVEJADO": "NIQUEL",
};
const normal = (s: string) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function lerSkuShein(bruto: string): { ref: string; cor: string; tam: string; fornecedor?: string } | null {
  let u = String(bruto ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();
  if (!u) return null;
  u = u.replace(/[\s*=\/]+/g, "-").replace(/-+/g, "-").replace(/-$/, "");
  let m = u.match(/^(MAS|FEM)(\d{3,4})([A-Z]+?)-?(\d{2})?$/);
  if (m) return { ref: m[2], cor: normal(m[3]), tam: m[4] ?? "" };
  m = u.match(/^FXTWN(R\d{1,2})([A-Z]+?)\d?-(\d{2})$/);
  if (m) return { ref: m[1], cor: normal(m[2]), tam: m[3] };
  m = u.match(/^FXE(\d{3})([A-Z]+)-(\d{2})$/);
  if (m) return { ref: m[1], cor: m[2], tam: m[3], fornecedor: "FXE" };
  const p = u.split("-").filter(Boolean);
  let tam = "";
  const ult = p[p.length - 1] ?? "";
  if (/^\d{2}$/.test(ult)) { tam = ult; p.pop(); } else { const g = ult.match(/^(.*[A-Z])(\d{2})$/); if (g) { tam = g[2]; p[p.length - 1] = g[1]; } }
  const colada = (p[0] ?? "").match(/^(\d{3,4})([A-Z]+)$/);
  if (colada) p.splice(0, 1, colada[1], colada[2]);
  if (/^(FXB|FXC|DROP|FXH|FXF)/.test(p[0] ?? "")) return { ref: "", cor: normal(p.join("")), tam, fornecedor: p[0].slice(0, 3) };
  const ref = REF.test(p[0] ?? "") ? p.shift()! : "";
  return { ref, cor: normal(p.filter((t) => !LINHAS_SKU.has(normal(t)) && !RUIDO.has(normal(t))).join("")), tam };
}

async function lerTikTok(ontem: string, avisos: string[]): Promise<Par[]> {
  const tk = await import("../../../../compartilhado/canais/tiktok.ts");
  const saida: Par[] = [];
  const de = Math.floor(inicioBR(ontem) / 1000);
  // a B fica de fora: o app dela não tem o escopo de pedidos
  for (const conta of ["A", "C", "A2", "C2"]) {
    const antes = saida.length; // as contas são lidas uma de cada vez: o que esta conta leu fica no fim da lista
    for (let tentativa = 1; tentativa <= 2; tentativa++) {
    try {
      const { cred, token, loja } = await tk.conectar(conta);
      let pageToken = "";
      for (let pag = 0; pag < 50; pag++) {
        const q: Record<string, string> = { page_size: "100", shop_cipher: loja.cipher };
        if (pageToken) q.page_token = pageToken;
        const r = await tk.chamar(cred, token, "POST", "/order/202309/orders/search", q, { create_time_ge: de, create_time_lt: de + 86400 });
        for (const o of r.orders ?? []) {
          if (["UNPAID", "CANCELLED"].includes(String(o.status))) continue;
          for (const it of o.line_items ?? []) {
            const cheio = num(it.original_price);
            if (!cheio || it.is_gift) continue;
            saida.push({ canal: "TikTok", conta, sku: String(it.seller_sku ?? ""), titulo: String(it.product_name ?? ""), qtd: 1, preco: r2(cheio - num(it.seller_discount)), quando: num(o.create_time) * 1000, causa: "desconto da loja" });
          }
        }
        pageToken = r.next_page_token ?? "";
        if (!pageToken || !(r.orders ?? []).length) break;
      }
      break;
    } catch (e: any) {
      // conexão que cai no meio: tenta de novo uma vez, do zero (tira o que a tentativa leu pela metade)
      saida.length = antes;
      if (tentativa === 2) avisos.push(`TikTok ${conta}: ${String(e.message ?? e).slice(0, 90)}`);
      else await Bun.sleep(5_000);
    }
    }
  }
  return saida;
}

async function lerShopee(ontem: string, avisos: string[]): Promise<Par[]> {
  const sp = await import("../../../../compartilhado/canais/shopee.ts");
  const saida: Par[] = [];
  const de = Math.floor(inicioBR(ontem) / 1000);
  for (const conta of ["A", "B", "C"]) {
    try {
      const { cred, token } = await sp.conectar(conta);
      const pedidos: { sn: string; status: string }[] = [];
      let cursor = "";
      for (let pag = 0; pag < 50; pag++) {
        const l = await sp.chamar(cred, token, "GET", "/api/v2/order/get_order_list", {
          time_range_field: "create_time", time_from: String(de), time_to: String(de + 86399), page_size: "100", cursor, response_optional_fields: "order_status",
        });
        for (const o of l.order_list ?? []) pedidos.push({ sn: o.order_sn, status: String(o.order_status ?? "") });
        if (!l.more) break;
        cursor = l.next_cursor ?? "";
      }
      for (const p of pedidos.filter((x) => !["UNPAID", "CANCELLED", "IN_CANCEL"].includes(x.status))) {
        const e = await sp.chamar(cred, token, "GET", "/api/v2/payment/get_escrow_detail", { order_sn: p.sn });
        const oi = e.order_income ?? {};
        const codigos = (oi.seller_voucher_code ?? []).join(", ");
        for (const it of oi.items ?? []) {
          const q = num(it.quantity_purchased) || 1;
          const cupom = num(it.discount_from_voucher_seller);
          saida.push({
            canal: "Shopee", conta, sku: String(it.model_sku || it.item_sku || ""), titulo: "", qtd: q, preco: r2((num(it.discounted_price) - cupom) / q),
            quando: meioDia(ontem), causa: cupom > 0 ? `cupom da loja${codigos ? ` ${codigos}` : ""}` : "promoção da loja",
          });
        }
      }
    } catch (e: any) { avisos.push(`Shopee ${conta}: ${String(e.message ?? e).slice(0, 90)}`); }
  }
  return saida;
}

async function lerShein(ontem: string, avisos: string[]): Promise<Par[]> {
  const sh = await import("../../../../compartilhado/canais/shein.ts");
  const saida: Par[] = [];
  const utc8 = (d: number) => new Date(d + 8 * 3600e3).toISOString().slice(0, 19).replace("T", " ");
  const ini = inicioBR(ontem);
  for (const conta of sh.CONTAS) {
    try {
      const c = await sh.conectar(conta);
      const lista = new Map<string, string>();
      for (let page = 1; page < 50; page++) {
        const r: any = await sh.chamar(c, "POST", "/open-api/order/order-list", undefined, { queryType: 1, startTime: utc8(ini), endTime: utc8(ini + DIA - 1000), page, pageSize: 30 });
        const os = r?.orderList ?? [];
        for (const o of os) lista.set(o.orderNo, String(o.orderStatus ?? ""));
        if (os.length < 30) break;
      }
      const nums = [...lista].filter(([, st]) => st !== "6").map(([n]) => n); // 6 = devolvido
      for (let i = 0; i < nums.length; i += 10) {
        const d: any = await sh.chamar(c, "POST", "/open-api/order/order-detail", undefined, { orderNoList: nums.slice(i, i + 10) });
        for (const o of Array.isArray(d) ? d : d?.orderList ?? []) {
          for (const it of o.orderGoodsInfoList ?? []) {
            const promo = num(it.orderCurrencyPromotionPrice), cupom = num(it.orderCurrencyStoreCouponPrice);
            saida.push({
              canal: "SHEIN", conta, sku: String(it.sellerSku ?? ""), titulo: String(it.goodsTitle ?? ""), qtd: 1, preco: r2(num(it.sellerCurrencyPrice) - promo - cupom),
              quando: meioDia(ontem), causa: cupom > 0 ? "cupom da loja" : promo > 0 ? "promoção da loja" : "preço do anúncio",
            });
          }
        }
      }
    } catch (e: any) { avisos.push(`SHEIN ${conta}: ${String(e.message ?? e).slice(0, 90)}`); }
  }
  return saida;
}

/** Itens de marketplace da SoftUp que não são TikTok, Shopee nem SHEIN (esses três vêm do próprio canal). */
async function lerSoftupPrecos(ontem: string): Promise<Par[]> {
  const saida: Par[] = [];
  for (const v of await vendasDoDia(ontem, ["A", "B", "C"])) {
    const canal = canalDe(v);
    if (!ehMarketplace(canal) || /^(TikTok|Shopee|Shein)$/i.test(canal)) continue;
    const itens = (v.Itens ?? []).filter((i) => !NAO_PRODUTO.test(String(i.ProdutoReferencia ?? "")) && num(i.PDVItemQuantidade) > 0);
    // o valor do item é unitário ou da linha? confere com o total de produtos da venda
    const somaUnit = itens.reduce((a, i) => a + num(i.PDVItemValorVenda) * num(i.PDVItemQuantidade), 0);
    const ehLinha = Math.abs(itens.reduce((a, i) => a + num(i.PDVItemValorVenda), 0) - num(v.PDVTotalProdutos)) < 0.05 && Math.abs(somaUnit - num(v.PDVTotalProdutos)) >= 0.05;
    for (const i of itens) {
      const q = num(i.PDVItemQuantidade);
      const unit = num(i.PDVItemValorVenda) / (ehLinha ? q : 1);
      saida.push({ canal: CANAL[canal] ?? canal, conta: String(v._empresaId), sku: String(i.ProdutoReferencia ?? ""), titulo: String(i.ProdutoDescricao ?? ""), qtd: q, preco: r2(unit * FATOR_MKT), quando: meioDia(ontem), causa: "preço da venda" });
    }
  }
  return saida;
}

async function partePreco(ontem: string): Promise<string[]> {
  const { alvoDoSku, converterSku, EXCECOES, partes } = await import("../../../../compartilhado/regra-preco.ts");
  const avisos: string[] = [];
  const fontes = await Promise.all([
    lerSoftupPrecos(ontem).catch((e) => { avisos.push(`SoftUp: ${String(e.message ?? e).slice(0, 90)}`); return [] as Par[]; }),
    lerTikTok(ontem, avisos).catch((e) => { avisos.push(`TikTok: ${String(e.message ?? e).slice(0, 90)}`); return [] as Par[]; }),
    lerShopee(ontem, avisos).catch((e) => { avisos.push(`Shopee: ${String(e.message ?? e).slice(0, 90)}`); return [] as Par[]; }),
    lerShein(ontem, avisos).catch((e) => { avisos.push(`SHEIN: ${String(e.message ?? e).slice(0, 90)}`); return [] as Par[]; }),
  ]);
  const todos = fontes.flat();
  const regraDe = (p: Par): Alvo => {
    if (p.canal === "SHEIN") {
      const s = lerSkuShein(p.sku);
      if (!s?.ref) return { erro: "SKU sem referência" };
      if (s.fornecedor) return alvoDoSku(`${s.ref}-${s.fornecedor}-${s.cor}-${s.tam || "40"}`, "", p.quando);
      let ultimo: Alvo = { erro: "sem preço" };
      for (const cor of [s.cor, COR_SHEIN[`${s.ref}|${s.cor}`], COR_SHEIN[s.cor]].filter(Boolean)) {
        ultimo = alvoDoSku(`${s.ref}-${cor}-${s.tam || "40"}`, p.titulo, p.quando);
        if (!("erro" in ultimo)) return ultimo;
      }
      return ultimo;
    }
    return alvoDoSku(converterSku(p.sku.toUpperCase().trim()), p.titulo, p.quando);
  };
  type Grupo = { chave: string; canal: string; conta: string; produto: string; preco: number; regra: number; causa: string; pares: number; aMenos: number };
  const grupos = new Map<string, Grupo>();
  let semRegra = 0, conferidos = 0;
  for (const p of todos) {
    const a = regraDe(p);
    if ("erro" in a) { if (!/fora de linha/.test(a.erro)) semRegra += p.qtd; continue; }
    conferidos += p.qtd;
    if (p.preco >= a.preco - 0.5) continue; // meio real de folga para arredondamento
    const ref = converterSku(p.sku).toUpperCase().split("-")[0] ?? "";
    if (EXCECOES[`${p.canal}|${p.conta}|${ref}`]) continue;
    if (p.canal === "Dafiti" && (/^CH/.test(ref) || /^R\d+$/.test(ref)) && p.preco >= PRECO_CHINELO_DAFITI - 0.5) continue; // chinelo na Dafiti (decidido 13/11)
    // nome da linha da planilha ("MASCULINO: 1001 - Preto | PREÇO BLACK") ou, nos preços fixos, referência + cor do SKU
    const daPlanilha = a.origem.match(/^(?:MASCULINO|FEMININO): ([^|]+?) \|/)?.[1];
    const pt = partes(p.canal === "SHEIN" ? `${lerSkuShein(p.sku)?.ref ?? ""}-${lerSkuShein(p.sku)?.cor ?? ""}` : p.sku);
    const nome = daPlanilha ?? `${pt.ref} ${pt.cor}`.trim();
    const k = [p.canal, p.conta, nome, p.preco, a.preco, p.causa].join("|");
    const g = grupos.get(k) ?? { chave: k, canal: p.canal, conta: p.conta, produto: nome, preco: p.preco, regra: a.preco, causa: p.causa, pares: 0, aMenos: 0 };
    g.pares += p.qtd; g.aMenos = r2(g.aMenos + (a.preco - p.preco) * p.qtd);
    grupos.set(k, g);
  }
  const lista = [...grupos.values()].sort((x, y) => y.aMenos - x.aMenos);
  const totPares = lista.reduce((a, g) => a + g.pares, 0), totMenos = lista.reduce((a, g) => a + g.aMenos, 0);
  const dataRegra = (() => { try { return br(new Date(statSync(join(L1, "mercadolivre", "dados", "precos.json")).mtimeMs - 3 * 3600e3).toISOString().slice(0, 10)); } catch { return "?"; } })();
  PAINEL.preco = {
    pares: totPares, aMenos: r2(totMenos), conferidos, semRegra, regraDe: dataRegra, avisos,
    grupos: lista.slice(0, 12).map((g) => ({ canal: g.canal, conta: g.conta, produto: g.produto, pares: g.pares, preco: g.preco, regra: g.regra, causa: g.causa, aMenos: g.aMenos })),
  };
  const linhas = [`💸 <b>3. Preço abaixo da regra (ontem)</b>: ${lista.length ? `⚠️ <b>${pares(totPares)} · ${centavos(totMenos)} a menos</b>` : `✅ nenhum par abaixo da regra`} (de ${pares(conferidos)} conferidos)`];
  for (const g of lista.slice(0, 8)) {
    linhas.push(`• ${html(g.canal)} ${g.conta} · ${html(g.produto)} (${g.pares}): loja deu ${centavos(g.preco)}, regra ${centavos(g.regra)} · ${html(g.causa)} · −${centavos(g.aMenos)}`);
  }
  if (lista.length > 8) linhas.push(`• e mais ${lista.length - 8} grupos (${pares(lista.slice(8).reduce((a, g) => a + g.pares, 0))}, −${centavos(lista.slice(8).reduce((a, g) => a + g.aMenos, 0))})`);
  if (semRegra) linhas.push(`Sem regra para comparar: ${pares(semRegra)} (SKU fora da planilha ou sem referência).`);
  for (const a of avisos) linhas.push(`⚠️ não consegui ler ${html(a)}`);
  linhas.push(`<i>Só o desconto que sai da loja; o que o canal banca não conta. Regra da planilha de ${dataRegra}. Fora: FULL do ML e TikTok B (o app não lê pedidos).</i>`);
  return linhas;
}

// ───────────────────────── 4. sem resposta agora ─────────────────────────
const lerEstado = (pasta: string) => { const f = join(L1, pasta, "dados", "estado.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; };
const desde = (t: number) => { const d = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(t)); const h = hojeBR(); return d === h ? "hoje" : d === somar(h, -1) ? "ontem" : br(d); };

function parteSemResposta(): string[] {
  const linhas = [`⏳ <b>4. Sem resposta agora</b>`];
  try {
    const chat = lerEstado("sla-chat");
    if (!chat) linhas.push("💬 Chat: o vigia ainda não tem dados.");
    else {
      const itens = Object.values<any>(chat.itens ?? {});
      if (!itens.length) linhas.push("💬 Chat: nenhum cliente esperando ✅");
      else {
        const velho = itens.reduce((a, b) => (b.desde < a.desde ? b : a));
        const porConta = new Map<string, number>();
        for (const i of itens) porConta.set(`${i.canal === "Mercado Livre" ? "ML" : i.canal} ${i.conta}`, (porConta.get(`${i.canal === "Mercado Livre" ? "ML" : i.canal} ${i.conta}`) ?? 0) + 1);
        linhas.push(`💬 Chat: <b>${itens.length} ${itens.length === 1 ? "cliente esperando" : "clientes esperando"}</b> (${[...porConta].map(([c, q]) => `${c} ${q}`).join(" · ")}); o mais antigo desde ${desde(velho.desde)} (${velho.canal === "Mercado Livre" ? "ML" : velho.canal} ${velho.conta})`);
      }
      const recs = Object.values<any>(chat.reclamacoes ?? {}).flatMap((x: any) => Object.values<any>(x));
      if (recs.length) linhas.push(`⚖️ Reclamações abertas no ML: ${recs.length}, ${recs.filter((r) => r.vez).length} esperando ação nossa`);
    }
  } catch (e: any) { linhas.push(`⚠️ não consegui ler o vigia do chat: ${html(String(e.message ?? e).slice(0, 80))}`); }
  try {
    const st = lerEstado("parceiro-sku");
    if (st) {
      const pend = Object.entries<any>(st.vendas ?? {}).filter(([, r]) => r.ruins > 0 && !r.corrigida);
      linhas.push(pend.length ? `📦 Parceiro de dropshipping sem SKU: <b>${pend.length} ${pend.length === 1 ? "venda" : "vendas"}</b>, ${pares(pend.reduce((a, [, r]) => a + r.ruins, 0))} fora das grades` : "📦 Parceiro de dropshipping sem SKU: nenhuma ✅");
    }
  } catch (e: any) { linhas.push(`⚠️ não consegui ler o vigia do parceiro de dropshipping: ${html(String(e.message ?? e).slice(0, 80))}`); }
  try {
    const es = lerEstado("estoque-alerta");
    if (es) {
      const regs = Object.values<any>(es.estado ?? es); // o arquivo guarda { estado, ultimoResumo, gravado }
      const z = regs.filter((r) => r.z && r.e <= 0).length, b = regs.filter((r) => r.b && r.e > 0).length, p = regs.filter((r) => r.p).length;
      linhas.push(`👟 Grade: ${z} tamanhos zerados e ${b} acabando (estoque infinito abaixo de 100); ${p} zerados no canal com par na planilha`);
    }
  } catch (e: any) { linhas.push(`⚠️ não consegui ler o robô de estoque: ${html(String(e.message ?? e).slice(0, 80))}`); }
  return linhas;
}

// ───────────────────────── 5. demandas atrasadas ─────────────────────────
async function parteDemandas(): Promise<string[]> {
  const titulo = `📋 <b>5. Demandas atrasadas</b> (quadro de demandas do dono)`;
  const token = existsSync(ARQ_MONDAY) ? readFileSync(ARQ_MONDAY, "utf8").match(/^\s*(?:token\s*:\s*)?(eyJ[\w.-]{40,})\s*$/m)?.[1] : undefined;
  if (!token) return [titulo, "Ainda não ligado: falta o token do Monday no arquivo de credencial."];
  // ids das colunas do quadro (pessoa, situação e prazo): os do quadro real ficam na configuração
  const q = `query { boards(ids: [${QUADRO_DEMANDAS}]) { items_page(limit: 300) { items { name column_values(ids: ["multiple_person_exemplo","color_exemplo","date_exemplo"]) { id text } } } } }`;
  const r = await fetch("https://api.monday.com/v2", {
    method: "POST", headers: { Authorization: token, "Content-Type": "application/json", "API-Version": "2024-10" }, body: JSON.stringify({ query: q }), signal: AbortSignal.timeout(30_000),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j.errors) throw new Error(`Monday: ${JSON.stringify(j.errors ?? j).slice(0, 120)}`);
  const itens = (j.data?.boards?.[0]?.items_page?.items ?? []).map((i: any) => {
    const c = Object.fromEntries(i.column_values.map((v: any) => [v.id, v.text ?? ""]));
    return { nome: String(i.name), quem: c.multiple_person_exemplo || "sem responsável", situacao: c.color_exemplo || "Nova", prazo: c.date_exemplo || "" };
  });
  const hoje = hojeBR();
  const abertas = itens.filter((i: any) => i.situacao !== "Feita");
  const atrasadas = abertas.filter((i: any) => i.prazo && i.prazo < hoje).sort((a: any, b: any) => a.prazo.localeCompare(b.prazo));
  const travadas = abertas.filter((i: any) => i.situacao === "Travada");
  if (!atrasadas.length) return [titulo.replace("</b>", "</b>:") + ` nenhuma ✅ (${abertas.length} em aberto)`];
  const porPessoa = new Map<string, number>();
  for (const a of atrasadas) for (const p of String(a.quem).split(",").map((s) => s.trim().split(" ")[0])) porPessoa.set(p, (porPessoa.get(p) ?? 0) + 1);
  const linhas = [`${titulo}: <b>${atrasadas.length} de ${abertas.length} em aberto</b> (${[...porPessoa].map(([p, q]) => `${html(p)} ${q}`).join(" · ")})`];
  for (const a of atrasadas.slice(0, 3)) linhas.push(`• ${html(a.nome)} — ${html(String(a.quem).split(",").map((s) => s.trim().split(" ")[0]).join(" e "))}, prazo ${br(a.prazo)}`);
  if (atrasadas.length > 3) linhas.push(`• e mais ${atrasadas.length - 3}`);
  if (travadas.length) linhas.push(`🚧 Travadas: ${travadas.length}`);
  return linhas;
}

// ───────────────────────── 6. vendas com prejuízo ─────────────────────────
async function partePrejuizo(ontem: string): Promise<string[]> {
  const { prejuizoDoDia, linhasDoResumo } = await import("../externo.ts");
  const p = prejuizoDoDia(ontem);
  PAINEL.prejuizo = { pares: p.pares, perda: p.perda, conferidas: p.conferidas, paresSemCusto: p.paresSemCusto, grupos: p.grupos.slice(0, 12), avisos: p.avisos };
  return linhasDoResumo(p, "📉 <b>6. Vendas com prejuízo (ontem)</b>");
}

// ───────────────────────── Telegram ─────────────────────────
function chatDoDono(): { token: string; chat: string } {
  const token = process.env.TELEGRAM_TOKEN;
  const chat = process.env.TELEGRAM_CHAT; // só o chat do dono (outros que entrarem no bot não recebem)
  if (!token || !chat) throw new Error(`faltam TELEGRAM_TOKEN e TELEGRAM_CHAT`);
  return { token, chat };
}

async function mandar(blocos: string[][]) {
  // limite do Telegram: 4.096 caracteres por mensagem; junta as partes enquanto couber
  const msgs: string[] = [];
  for (const b of blocos.map((x) => x.join("\n"))) {
    if (msgs.length && (msgs[msgs.length - 1] + "\n\n" + b).length <= 3900) msgs[msgs.length - 1] += "\n\n" + b;
    else msgs.push(b.slice(0, 4000));
  }
  if (simular) { console.log(msgs.join("\n\n──── (mensagem seguinte) ────\n\n")); return; }
  const { token, chat } = chatDoDono();
  for (const texto of msgs) {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ chat_id: chat, text: texto, parse_mode: "HTML", link_preview_options: { is_disabled: true } }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(`Telegram: ${j.description ?? r.status}`);
  }
  console.log(msgs.join("\n\n"));
  console.log(`\nenviado: ${msgs.length} mensagem(ns)`);
}

// ───────────────────────── rodada ─────────────────────────
const ontem = arg("dia") ?? somar(hojeBR(), -1);
const falhou = (nome: string) => (e: any) => [`⚠️ <b>${nome}</b>: não consegui ler (${html(String(e?.message ?? e).slice(0, 150))})`];
const blocos: string[][] = [[`☀️ <b>Resumo do dono · ${diaSemana(somar(ontem, 1))}, ${br(somar(ontem, 1))}</b>`]];
blocos.push(await parteVendas(ontem).catch(falhou("1. Vendas de ontem")));
blocos.push(await parteMeta(ontem).catch(falhou("2. Meta do mês")));
blocos.push(await partePreco(ontem).catch(falhou("3. Preço abaixo da regra")));
blocos.push((() => { try { return parteSemResposta(); } catch (e) { return falhou("4. Sem resposta agora")(e); } })());
blocos.push(await parteDemandas().catch(falhou("5. Demandas atrasadas")));
blocos.push(await partePrejuizo(ontem).catch(falhou("6. Vendas com prejuízo")));
// lembrete da Escala das lives do TikTok: só entra quando há live sem apresentador (escala-lives.ts)
try {
  const { lembreteEscalaDoArquivo } = await import("./escala-lives.ts");
  const lembrete = lembreteEscalaDoArquivo(join(L1, "lives-tiktok", "dados", "painel.json"));
  if (lembrete.length) blocos.push(lembrete);
} catch (e) { blocos.push(falhou("Lembrete da Escala das lives")(e)); }
// Amazon: pedido com o prazo de envio vencido e sem postagem; só entra quando há (vigia de envio da Amazon, 03/12/2026)
try {
  const { emRisco, linhasResumo } = await import("../externo.ts");
  const atraso = linhasResumo(await emRisco());
  if (atraso.length) blocos.push(atraso);
} catch (e) { blocos.push(falhou("Amazon: envio no prazo")(e)); }
// antes do Telegram: se o envio falhar, o painel ainda recebe os números do dia
try { mkdirSync(DADOS, { recursive: true }); writeFileSync(join(DADOS, "painel.json"), JSON.stringify({ geradoEm: new Date().toISOString(), ontem, ...PAINEL }, null, 1)); }
catch (e) { console.error(`painel.json: ${e}`); }
await mandar(blocos);
