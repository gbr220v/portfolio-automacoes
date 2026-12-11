// Plano de envio ao FULL do ML pela CONVERSÃO, com vendas dos últimos 60 dias (pedido de 12/11/2026). Só leitura.
//   bun coletar.ts && bun conversao60.ts        (CONV_MIN=0.03, DIAS=20 por padrão)
//
// - Conversão do anúncio = pedidos ÷ visitas em 60 dias (como no painel do ML). O estoque do FULL fica preso ao anúncio,
//   então cada linha é SKU + anúncio.
// - Entra: anúncio ativo com conversão acima de CONV_MIN e SKU com 2+ vendas nele em 60 dias; mesmas exclusões do
//   analise.ts (fora de linha, CH2, ciano, branca, "só site", cor tirada, sem margem no preço do mês).
// - Sugestão = DIAS de venda no FULL: ritmo (o maior entre 30 e 60 dias) × DIAS × 1,4 (bota × 1,0), mínimo 2.
// - Pode enviar = o que o estoque daqui deixa ir: fica aqui a metade e no mínimo 3 por tamanho, já tirada a P.O. da
//   Dafiti; o limite é do tamanho (B + A juntas). CH sem teto; fornecedor fora da planilha = A CONFIRMAR.
// - Grade: no FULL a variação sem estoque lá fica inativa (decidido em 10/11) → o modelo aprovado leva os outros tamanhos
//   com 1 par (ou o ritmo, se vendeu), se aqui sobrarem 2+.
import { mkdirSync } from "node:fs";
import ExcelJS from "exceljs";
import { conectar, chamar } from "../../../../compartilhado/canais/mercadolivre.ts";
import { skus, dafiti, FATOR, plan, PO_DAFITI, type Sku } from "./analise.ts";
import { estoquePorLinha } from "../externo.ts";
import { ehVenda, diaSP, JAN, dentro, DADOS, dataBR, chaveFisica, skuNorm } from "./base.ts";

const CONV_MIN = Number(process.env.CONV_MIN ?? 0.03);
// (19/11/2026) corte "a partir de" (>=) e com decimal: o critério da equipe é 2,5% e o toFixed(0) virava "3%"
const PCT = (CONV_MIN * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const DIAS = Number(process.env.DIAS ?? 20);
const SEM_ESTOQUE = process.env.SEM_ESTOQUE === "1"; // ignora a planilha de estoque daqui (a fábrica repõe)
// CONTAS=A para uma conta só: o estoque daqui fica todo para ela (sem dividir com a outra)
const CONTAS = (process.env.CONTAS ?? "B,A").split(",").map((c) => c.trim().toUpperCase());
const NOME_CONTAS = CONTAS.map((c) => (c === "A" ? "ML Loja A" : c === "B" ? "ML Loja B" : c)).join(" + ");
const RESERVA = 3, MINIMO = 2;
const MIN_VISITAS = Number(process.env.MIN_VISITAS ?? 30); // abaixo disso a conversão é sorte (2 vendas em 6 visitas = 33%)
const podeIr = (e: number) => Math.max(0, Math.min(Math.floor(e / 2), e - RESERVA));
const ler = async (n: string) => JSON.parse(await Bun.file(n).text());
const FIM = JAN.d30[1];
const D60 = [diaSP(Date.parse(`${FIM}T12:00:00-03:00`) - 59 * 86400e3), FIM] as const;
const estoque = estoquePorLinha(plan);

// ---------- vendas: por anúncio (pedidos) e por SKU no anúncio (pares) ----------
type An = { conta: string; mlb: string; titulo: string; pedidos: number; pares: number; visitas: number | null; status?: string; skusVar?: Set<string> };
const ans = new Map<string, An>();
const porSku = new Map<string, { conta: string; mlb: string; sku: string; titulo: string; p60: number; p30: number }>();
for (const conta of CONTAS) for (const o of await ler(`${DADOS}/pedidos-${conta}.json`)) {
  const d = diaSP(o.date_created);
  if (!ehVenda(o) || !dentro(d, D60)) continue;
  const vistos = new Set<string>();
  for (const it of o.order_items) {
    const k = `${conta}|${it.item.id}`;
    const a = ans.get(k) ?? ans.set(k, { conta, mlb: it.item.id, titulo: it.item.title, pedidos: 0, pares: 0, visitas: null }).get(k)!;
    a.pares += it.quantity;
    if (!vistos.has(k)) { a.pedidos++; vistos.add(k); }
    if (!it.item.seller_sku) continue;
    const sku = skuNorm(it.item.seller_sku), ks = `${k}|${sku}`;
    const x = porSku.get(ks) ?? porSku.set(ks, { conta, mlb: it.item.id, sku, titulo: it.item.title, p60: 0, p30: 0 }).get(ks)!;
    x.p60 += it.quantity; x.titulo = it.item.title;
    if (dentro(d, JAN.d30)) x.p30 += it.quantity;
  }
}
const vendasSkuConta = new Map<string, number>(); // conta|sku → pares em 60 dias em todos os anúncios
for (const x of porSku.values()) vendasSkuConta.set(`${x.conta}|${x.sku}`, (vendasSkuConta.get(`${x.conta}|${x.sku}`) ?? 0) + x.p60);

// ---------- visitas de 60 dias (1 anúncio por consulta; cache do dia) ----------
const cons: Record<string, any> = Object.fromEntries(await Promise.all(CONTAS.map(async (c) => [c, await conectar(c)])));
const CACHE = `${DADOS}/visitas60-${FIM}.json`;
const cache: Record<string, number> = (await Bun.file(CACHE).exists()) ? await ler(CACHE) : {};
async function buscarVisitas(lista: Array<{ conta: string; mlb: string }>) {
  const faltam = lista.filter((a) => a.mlb && a.mlb !== "—" && cache[a.mlb] == null);
  for (let i = 0; i < faltam.length; i += 8) {
    await Promise.all(faltam.slice(i, i + 8).map(async (a) => {
      for (let t = 0; t < 3; t++) {
        try {
          const r = await chamar(cons[a.conta], "GET", `/items/${a.mlb}/visits/time_window`, { last: 65, unit: "day" });
          cache[a.mlb] = (r?.results ?? []).filter((d: any) => dentro(String(d.date).slice(0, 10), D60)).reduce((s: number, d: any) => s + (d.total ?? 0), 0);
          return;
        } catch { await Bun.sleep(1500); }
      }
    }));
  }
  await Bun.write(CACHE, JSON.stringify(cache));
}
await buscarVisitas([...ans.values()].filter((a) => a.pedidos >= 2));
for (const a of ans.values()) a.visitas = cache[a.mlb] ?? null;
const conv = (a?: An) => (a && a.visitas ? a.pedidos / a.visitas : null);

// ---------- elegibilidade (regras do analise.ts que não dependem de venda) ----------
const skuInfo = new Map<string, Sku>(); // conta|chave física
for (const s of skus) skuInfo.set(`${s.conta}|${s.chave}`, s);
const SO_VENDA = /^(bota:|parou|vende pouco|venda espalhada)/;
const bloqueio = (s?: Sku) => !s ? "sem dado do SKU" : (!s.vende && !SO_VENDA.test(s.motivo)) ? s.motivo
  : s.margem != null && s.margem < 0 ? `sem margem no preço do mês (sobra R$ ${s.margem.toFixed(2).replace(".", ",")} por par)` : "";

// status e variações dos anúncios aprovados
async function detalhe(a: An) {
  if (a.status) return;
  try {
    const it = await chamar(cons[a.conta], "GET", `/items/${a.mlb}`, { include_attributes: "all" });
    a.status = it.status;
    const skuAttr = (attrs: any[]) => attrs?.find((x: any) => x.id === "SELLER_SKU")?.value_name ?? null;
    a.skusVar = new Set((it.variations ?? []).map((v: any) => skuNorm(skuAttr(v.attributes) ?? v.seller_custom_field ?? "")).filter(Boolean));
    if (!it.variations?.length) { const s = skuAttr(it.attributes); if (s) a.skusVar.add(skuNorm(s)); }
  } catch { a.status = "erro na API"; a.skusVar = new Set(); }
}

type Linha = { conta: string; ref: string; cor: string; tam: string; sku: string; nome: string; mlb: string; p60: number; p30: number;
  vendasConta: number; pedidosAn: number; visitas: number | null; cv: number | null; chave: string; tipo: string; bota: boolean;
  estoqueAqui: number | null; podeTam: number | string; sugestao: number; enviar: number; fica: number | string; obs: string; grade: boolean;
  ef60: number; ef30: number; nAnuncios: number; linhaPlan: string; estPlan: number | null; daf: number }; // ef = venda que a linha atende (a do anúncio + a dos anúncios do SKU que não vão)
const linhas: Linha[] = [];
const abaixo: Linha[] = [];
const fora: Array<Linha & { motivo: string }> = [];
const nova = (x: { conta: string; mlb: string; sku: string; titulo: string; p60: number; p30: number }, s: Sku, a?: An): Linha => {
  const { tam } = chaveFisica(x.sku);
  return { conta: x.conta, ref: s.ref, cor: s.cor, tam, sku: x.sku, nome: x.titulo, mlb: x.mlb, p60: x.p60, p30: x.p30,
    vendasConta: vendasSkuConta.get(`${x.conta}|${x.sku}`) ?? x.p60, pedidosAn: a?.pedidos ?? 0, visitas: a?.visitas ?? null, cv: conv(a),
    chave: s.chave, tipo: s.tipo, bota: s.bota, estoqueAqui: null, podeTam: "", sugestao: 0, enviar: 0, fica: "", obs: "", grade: false,
    ef60: x.p60, ef30: x.p30, nAnuncios: porSkuAnuncios(x.conta, x.sku), linhaPlan: "", estPlan: null, daf: 0 };
};
function porSkuAnuncios(conta: string, sku: string) { let n = 0; for (const y of porSku.values()) if (y.conta === conta && y.sku === sku) n++; return n; }
const ritmo = (p30: number, p60: number) => Math.max(p30 / 30, p60 / 60);
const sugere = (l: Linha) => Math.max(MINIMO, Math.ceil(ritmo(l.ef30, l.ef60) * DIAS * (l.bota ? 1 : FATOR) - 1e-9));

// SKU vendido em mais de um anúncio (decidido em 12/11/2026): a necessidade é do SKU (soma de TODOS os anúncios). O FULL vai
// para o anúncio ativo que mais vende o SKU e para cada outro anúncio ativo com 2+ vendas dele; a venda de anúncio com
// 1 venda (ou pausado/fechado) soma na do principal, porque a venda dele migra para o anúncio que está no FULL.
const grupos = new Map<string, Array<{ conta: string; mlb: string; sku: string; titulo: string; p60: number; p30: number }>>();
for (const x of porSku.values()) (grupos.get(`${x.conta}|${x.sku}`) ?? grupos.set(`${x.conta}|${x.sku}`, []).get(`${x.conta}|${x.sku}`)!).push(x);
// (12/11/2026) A venda de calçado se espalha pela grade: a 1207 Preto da conta A vendeu 2 em 60 dias, 1 em cada tamanho, e ficava
// fora. Agora vale o MODELO (ref + cor, sem tamanho e sem marca): SKU com 1+ venda entra se o modelo somou 2+ na conta.
const modeloTot = new Map<string, number>();
const modeloK = (conta: string, sku: string) => `${conta}|${skuNorm(sku).replace(/-[\d/]+$/, "").replace(/-(MAS|FEM|UNI)-/, "-")}`;
for (const x of porSku.values()) modeloTot.set(modeloK(x.conta, x.sku), (modeloTot.get(modeloK(x.conta, x.sku)) ?? 0) + x.p60);
// (12/11/2026) Bloqueio de um tamanho vale para o MODELO na conta: o preço do mês é o mesmo em toda a grade, então
// "sem margem" num tamanho é sem margem no modelo (1002 Mostarda e 1104 Preto da conta B voltavam pela grade).
const MOD_BLOQ = /sem margem|ciano|LIQUIDA|fora de linha|CH2|cor tirada|planilha:/;
const bloqModelo = new Map<string, string>();
for (const xs of grupos.values()) {
  const tot60 = xs.reduce((s, x) => s + x.p60, 0), tot30 = xs.reduce((s, x) => s + x.p30, 0);
  if (tot60 < 2 && !(tot60 >= 1 && (modeloTot.get(modeloK(xs[0].conta, xs[0].sku)) ?? 0) >= 2)) continue;
  const s = skuInfo.get(`${xs[0].conta}|${chaveFisica(xs[0].sku).chave}`);
  if (!s) continue;
  xs.sort((a, b) => b.p60 - a.p60 || b.p30 - a.p30);
  // (12/11/2026) SKU sem cor/marca (ex.: "49-999" numa bota da conta B) não casa com o estoque: corrigir antes do FULL
  if (skuNorm(xs[0].sku).split("-").length < 3) { fora.push({ ...nova(xs[0], s, ans.get(`${xs[0].conta}|${xs[0].mlb}`)), motivo: "SKU fora do padrão no anúncio (sem cor/marca): corrigir o SKU antes do FULL" }); continue; }
  const b = bloqueio(s);
  if (b) {
    if (MOD_BLOQ.test(b)) bloqModelo.set(modeloK(xs[0].conta, xs[0].sku), b);
    const l = nova(xs[0], s, ans.get(`${xs[0].conta}|${xs[0].mlb}`)); if ((l.cv ?? 0) >= CONV_MIN) fora.push({ ...l, motivo: b }); continue;
  }
  for (const x of xs) await detalhe(ans.get(`${x.conta}|${x.mlb}`)!);
  const ativos = xs.filter((x) => ans.get(`${x.conta}|${x.mlb}`)!.status === "active");
  if (!ativos.length) { fora.push({ ...nova(xs[0], s, ans.get(`${xs[0].conta}|${xs[0].mlb}`)), motivo: "nenhum anúncio desse SKU está ativo hoje" }); continue; }
  let recebe = ativos.filter((x, i) => i === 0 || x.p60 >= 2);
  if (CONV_MIN > 0) {
    const ok = recebe.filter((x) => { const a = ans.get(`${x.conta}|${x.mlb}`); const c = conv(a); return c != null && c >= CONV_MIN && (a!.visitas ?? 0) >= MIN_VISITAS; });
    for (const x of recebe.filter((x) => !ok.includes(x))) abaixo.push(nova(x, s, ans.get(`${x.conta}|${x.mlb}`)));
    recebe = ok;
    if (!recebe.length) continue;
  }
  const r60 = tot60 - recebe.reduce((t, x) => t + x.p60, 0), r30 = tot30 - recebe.reduce((t, x) => t + x.p30, 0);
  recebe.forEach((x, i) => {
    const l = nova(x, s, ans.get(`${x.conta}|${x.mlb}`));
    l.nAnuncios = xs.length;
    if (i === 0 && r60 > 0) {
      l.ef60 += r60; l.ef30 += r30;
      l.obs = `soma ${r60} venda(s) de ${xs.length - recebe.length} outro(s) anúncio(s) do SKU que não vão ao FULL`;
    }
    l.sugestao = sugere(l);
    linhas.push(l);
  });
}
for (let i = linhas.length - 1; i >= 0; i--) {
  const m = bloqModelo.get(modeloK(linhas[i].conta, linhas[i].sku));
  if (m) { fora.push({ ...linhas[i], motivo: `modelo fora (outro tamanho: ${m})` }); linhas.splice(i, 1); }
}

// ---------- grade: outros tamanhos do modelo aprovado ----------
const base = (sku: string) => skuNorm(sku).replace(/-[\d/]+$/, "").replace(/-(MAS|FEM|UNI)-/, "-");
const GRADE_CH = ["37", "38", "39", "40", "41", "42", "43", "44"];
const CACHE_S = `${DADOS}/anuncio-por-sku.json`;
const cacheS: Record<string, string[]> = (await Bun.file(CACHE_S).exists()) ? await ler(CACHE_S) : {};
const tem = new Set(linhas.map((l) => `${l.conta}|${l.sku}`));
const modelos = new Map<string, Linha>(); // conta|modelo → linha aprovada que mais vende
for (const l of [...linhas].sort((a, b) => b.p60 - a.p60)) if (!modelos.has(`${l.conta}|${base(l.sku)}`)) modelos.set(`${l.conta}|${base(l.sku)}`, l);
for (const [k, l] of modelos) {
  const conta = l.conta;
  const lin = chaveFisica(l.sku).linha;
  const lp = lin ? estoque.get(lin) : undefined;
  const grade = lp ? Object.keys(lp.tamanhos).filter((t) => /^\d+$/.test(t)) : l.tipo === "CH" ? GRADE_CH : [];
  for (const t of grade) {
    const sku = l.sku.replace(/-[\d/]+$/, `-${t}`);
    if ([...tem].some((x) => x.startsWith(`${conta}|`) && base(x.split("|")[1]) === base(sku) && chaveFisica(x.split("|")[1]).tam === t)) continue;
    // anúncio: o aprovado, se tiver esse tamanho; senão, o anúncio ativo da conta com esse SKU que mais vendeu
    const aprovados = linhas.filter((x) => !x.grade && x.conta === conta && base(x.sku) === base(sku)).map((x) => ans.get(`${conta}|${x.mlb}`)!);
    let mlb = aprovados.find((a) => a.skusVar?.has(skuNorm(sku)))?.mlb ?? "";
    if (!mlb) {
      const kc = `${conta}|${skuNorm(sku)}`;
      if (!cacheS[kc]) {
        const r = await chamar(cons[conta], "GET", `/users/${cons[conta].token.user_id}/items/search`, { seller_sku: sku, status: "active" }).catch(() => null);
        cacheS[kc] = r?.results ?? [];
      }
      mlb = [...cacheS[kc]].sort((a, z) => (porSku.get(`${conta}|${z}|${skuNorm(sku)}`)?.p60 ?? 0) - (porSku.get(`${conta}|${a}|${skuNorm(sku)}`)?.p60 ?? 0))[0] ?? "";
    }
    if (l.ref === "1201" && t === "33") continue; // a 1201 não tem 33 (excluído de tudo em 19/10/2026; nunca recriar)
    const est = lp ? lp.tamanhos[t] ?? 0 : null;
    if (!mlb && !(est && est > 0)) continue; // tamanho que não existe no modelo
    const v = mlb ? porSku.get(`${conta}|${mlb}|${skuNorm(sku)}`) : undefined;
    const a = mlb ? ans.get(`${conta}|${mlb}`) : undefined;
    const s = skuInfo.get(`${conta}|${chaveFisica(sku).chave}`) ?? ({ ...skuInfo.get(`${conta}|${l.chave}`)!, chave: chaveFisica(sku).chave } as Sku);
    const g = nova({ conta, mlb: mlb || "—", sku, titulo: v?.titulo ?? a?.titulo ?? l.nome, p60: v?.p60 ?? 0, p30: v?.p30 ?? 0 }, s, a);
    g.grade = true;
    g.sugestao = g.p60 > 0 ? sugere(g) : 1;
    if (!mlb) g.obs = "sem anúncio ATIVO desse tamanho na conta: criar/ativar para mandar";
    linhas.push(g); tem.add(`${conta}|${sku}`);
  }
}
await Bun.write(CACHE_S, JSON.stringify(cacheS));
// conversão de TODO anúncio da lista (os de completar a grade também): pedidos 60 dias ÷ visitas 60 dias
await buscarVisitas(linhas);
for (const l of linhas) if (l.mlb !== "—" && cache[l.mlb] != null) {
  l.visitas = cache[l.mlb]; l.pedidosAn = ans.get(`${l.conta}|${l.mlb}`)?.pedidos ?? 0;
  l.cv = l.visitas ? l.pedidosAn / l.visitas : null;
}

// SEM_ESTOQUE=1 (pedido de 12/11/2026: "pode ignorar a planilha de estoque... conseguimos quanto quisermos na fábrica"):
// cada linha vai com a sugestão inteira, só pela venda; sem teto, sem reserva aqui e sem P.O. da Dafiti.
if (SEM_ESTOQUE) for (const l of linhas) {
  l.estoqueAqui = null; l.podeTam = "sem limite (fábrica)"; l.fica = "";
  if (l.mlb !== "—") l.enviar = l.sugestao;
}
// ---------- divisão do estoque daqui (por tamanho, B + A juntas) ----------
if (!SEM_ESTOQUE) {
const porChave = new Map<string, Linha[]>();
for (const l of linhas) (porChave.get(l.chave) ?? porChave.set(l.chave, []).get(l.chave)!).push(l);
for (const [k, ls] of porChave) {
  const lin = chaveFisica(ls[0].sku).linha, lp = lin ? estoque.get(lin) : undefined;
  if (!lp) {
    for (const l of ls) if (l.mlb !== "—") {
      l.enviar = l.sugestao;
      l.podeTam = l.tipo === "CH" ? "sem teto (estoque não falta)" : "A CONFIRMAR";
      l.fica = l.tipo === "CH" ? "fora da planilha" : "A CONFIRMAR";
      if (l.tipo !== "CH") l.obs ||= "fornecedor fora da planilha de estoque: confirmar quantos há";
    }
    continue;
  }
  const tam = chaveFisica(ls[0].sku).tam;
  const E = Math.max(0, lp.tamanhos[tam] ?? 0), D = dafiti.get(k) ?? 0;
  const pode = Math.max(0, podeIr(E) - D);
  let cap = pode;
  const vende = ls.filter((l) => !l.grade && l.mlb !== "—"), comp = ls.filter((l) => l.grade && l.mlb !== "—");
  for (const l of [...vende].sort((x, y) => y.sugestao - x.sugestao || y.p60 - x.p60)) { if (cap < MINIMO) break; l.enviar = MINIMO; cap -= MINIMO; }
  while (cap > 0) {
    const c = vende.filter((l) => l.enviar > 0 && l.enviar < l.sugestao).sort((x, y) => (y.sugestao - y.enviar) - (x.sugestao - x.enviar) || y.p60 - x.p60);
    if (!c.length) break;
    c[0].enviar++; cap--;
  }
  // fora do teto, 1 par quando aqui sobram 2+ (fura a reserva de 3, pedido de 10/11): primeiro quem vende, depois a grade
  const resta = () => E - D - ls.reduce((s, x) => s + x.enviar, 0);
  for (const l of vende) if (!l.enviar && resta() >= 2) { l.enviar = 1; l.obs = `estoque curto aqui: vai 1 par (sugestão era ${l.sugestao})`; }
  for (const l of comp) {
    if (cap >= l.sugestao) { l.enviar = l.sugestao; cap -= l.sugestao; }
    else if (cap > 0) { l.enviar = cap; cap = 0; }
    else if (resta() >= 2) { l.enviar = 1; l.obs ||= "1 par só para a variação não inativar (aqui fica pouco)"; }
    else l.obs ||= "sem estoque aqui para completar a grade: repor";
  }
  for (const l of ls) {
    l.estoqueAqui = Math.max(0, E - D); l.podeTam = pode; l.linhaPlan = lp.nome.replace(/^[A-Z]+: /, ""); l.estPlan = E; l.daf = D;
    if (!l.grade && l.enviar < l.sugestao) l.obs ||= l.enviar ? `estoque limita: sugestão era ${l.sugestao}` : E - D <= 0 && D ? `a P.O. da Dafiti já leva os ${E} daqui: repor` : `só ${E - D} aqui: não dá para mandar (repor)`;
  }
}
// (12/11/2026) Tirada a regra "modelo cujo tamanho que vende está sem estoque não vai": zerava a 1207 Whisky inteira
// (35 pares na planilha, 0 só no 41 e 43). Agora os tamanhos com estoque vão e o zerado fica marcado "repor".
// fica aqui por tamanho, depois de tudo
for (const [k, ls] of porChave) {
  const lin = chaveFisica(ls[0].sku).linha, lp = lin ? estoque.get(lin) : undefined;
  if (!lp) continue;
  const E = Math.max(0, lp.tamanhos[chaveFisica(ls[0].sku).tam] ?? 0), D = dafiti.get(k) ?? 0;
  const fica = Math.max(0, E - D - ls.reduce((s, l) => s + l.enviar, 0));
  for (const l of ls) l.fica = fica;
}
}
for (const l of linhas) if (l.grade && !l.obs) l.obs = l.p60 ? `completa a grade: tamanho com ${l.p60} venda(s) em 60 dias, vai pelo ritmo` : "completa a grade: sem venda, 1 par para não inativar";

// ---------- planilha ----------
const wb = new ExcelJS.Workbook();
const AZUL = "FF1F3864", TOT = "FFD9E1F2", VERDE = "FFE2EFDA", CINZA = "FFF2F2F2";
const pct = "0.0%";
const per = `Vendas e visitas de ${dataBR(D60[0])} a ${dataBR(D60[1])} (60 dias) · conversão = pedidos ÷ visitas do anúncio · ${CONV_MIN > 0 ? `corte: a partir de ${PCT}%` : "sem corte de conversão (mais vendidos)"}`;
function aba(nome: string, titulo: string, cab: string[], larg: number[]) {
  const ws = wb.addWorksheet(nome, { views: [{ state: "frozen", ySplit: 3 }] });
  ws.getCell("A1").value = titulo; ws.getCell("A1").font = { bold: true, size: 13, color: { argb: AZUL } };
  ws.getCell("A2").value = per; ws.getCell("A2").font = { italic: true, size: 9, color: { argb: "FF595959" } };
  const r = ws.getRow(3);
  cab.forEach((c, i) => {
    const x = r.getCell(i + 1); x.value = c; x.font = { bold: true, color: { argb: "FFFFFFFF" } };
    x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AZUL } }; x.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });
  r.height = 45;
  larg.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: cab.length } };
  return ws;
}
function total(ws: ExcelJS.Worksheet, n: number, rot: number, cols: number[]) {
  const r = ws.addRow([]);
  r.getCell(rot).value = "TOTAL";
  for (const c of cols) { const L = ws.getColumn(c).letter; r.getCell(c).value = { formula: `SUM(${L}4:${L}${3 + n})` }; }
  for (let c = 1; c <= ws.columnCount; c++) { r.getCell(c).font = { bold: true }; r.getCell(c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: TOT } }; }
}
const tamN = (t: string) => Number(String(t).split("/")[0]) || 99;

// conversão do modelo = melhor anúncio aprovado do modelo (para ordenar a planilha por modelo, do que mais converte)
const cvModelo = new Map<string, number>();
for (const l of linhas) if (!l.grade && l.cv != null) { const k = `${l.conta}|${base(l.sku)}`; cvModelo.set(k, Math.max(cvModelo.get(k) ?? 0, l.cv)); }
const cvM = (l: Linha) => cvModelo.get(`${l.conta}|${base(l.sku)}`) ?? 0;

// 0) Lista simples (pedido de 12/11/2026): SKU | Modelo | Vendas 2 meses | Conversão do anúncio | Sugestão de pares
{
  const ws = aba("Lista", `ENVIO AO FULL — ${NOME_CONTAS.toUpperCase()} — ${CONV_MIN > 0 ? `CONVERSÃO A PARTIR DE ${PCT}%` : "MAIS VENDIDOS"}`,
    ["SKU", "Modelo", "Vendas últimos 2 meses do SKU (todos os anúncios)", "Anúncios com venda do SKU", "Anúncio que recebe o FULL", "Vendas últimos 2 meses neste anúncio",
      "Taxa de conversão do anúncio", ...(SEM_ESTOQUE ? [] : ["Linha na planilha de estoque", "Estoque na planilha (este tamanho)", "P.O. Dafiti 11/11 (já separado)", "Estoque aqui (planilha − P.O.)"]), "Sugestão de envio (pares)", "Observação"],
    [26, 18, 15, 11, 16, 14, 13, ...(SEM_ESTOQUE ? [] : [20, 12, 11, 12]), 13, 62]);
  const vModelo = new Map<string, number>(), primeiro = new Set<string>();
  for (const [k, n] of vendasSkuConta) { const [c, sku] = k.split("|"); const km = `${c}|${base(sku)}`; if (linhas.some((l) => l.conta === c && l.sku === sku)) vModelo.set(km, (vModelo.get(km) ?? 0) + n); }
  const vM = (l: Linha) => vModelo.get(`${l.conta}|${base(l.sku)}`) ?? 0;
  const ord = [...linhas].sort((a, b) => vM(b) - vM(a) || base(a.sku).localeCompare(base(b.sku)) || tamN(a.tam) - tamN(b.tam) || b.p60 - a.p60);
  const cS = SEM_ESTOQUE ? 8 : 12;
  for (const l of ord) {
    // venda do SKU só na 1ª linha dele, para o TOTAL não contar duas vezes o SKU que vai para 2 anúncios
    const k = `${l.conta}|${l.sku}`, vSku = primeiro.has(k) ? null : (vendasSkuConta.get(k) ?? 0);
    primeiro.add(k);
    const r = ws.addRow([l.sku, `${l.ref} ${l.cor}`, vSku, vSku == null ? null : l.nAnuncios, l.mlb, l.p60, l.cv ?? (l.mlb === "—" ? "sem anúncio" : "sem visitas"),
      ...(SEM_ESTOQUE ? [] : [l.linhaPlan || "fora da planilha", l.estPlan ?? "—", l.daf || 0, l.estoqueAqui ?? "—"]), l.enviar, l.obs]);
    r.getCell(7).numFmt = pct;
    r.getCell(cS).fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERDE } }; r.getCell(cS).font = { bold: true };
    if (/repor|NÃO VAI|criar|não dá|curto/.test(l.obs)) r.getCell(cS + 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFCE4D6" } };
  }
  total(ws, ord.length, 2, [3, 6, cS]);
}
// 1) Resumo por modelo
{
  const ws = aba("Resumo por modelo", `PLANO DE ENVIO AO FULL DO ML — MODELOS QUE MAIS CONVERTEM (${NOME_CONTAS})`,
    ["Conta", "Referência", "Cor", "Nome do produto", "Conversão (melhor anúncio)", "Vendas 60 dias (pares)", "Enviar ao FULL (pares)", "Grade a enviar (tamanho:pares)", "Atenção"],
    [7, 11, 18, 52, 12, 12, 12, 46, 46]);
  const g = new Map<string, { l: Linha; v: number; e: number; tams: Map<string, number>; at: Set<string> }>();
  for (const l of linhas) {
    const k = `${l.conta}|${base(l.sku)}`;
    const x = g.get(k) ?? g.set(k, { l, v: 0, e: 0, tams: new Map(), at: new Set() }).get(k)!;
    if (x.l.grade && !l.grade) x.l = l; // nome/ref vêm de um tamanho que vendeu
    x.v += l.p60; x.e += l.enviar;
    if (l.enviar) x.tams.set(l.tam, (x.tams.get(l.tam) ?? 0) + l.enviar);
    if (/^NÃO VAI/.test(l.obs)) x.at.add("NÃO VAI: os tamanhos que vendem estão sem estoque aqui (repor antes)");
    else if (/repor|não dá|criar\/ativar|confirmar|curto/.test(l.obs)) x.at.add(`${l.tam}: ${l.obs.split(":")[0]}`);
  }
  const arr = [...g.values()].sort((a, b) => Number(b.e > 0) - Number(a.e > 0) || cvM(b.l) - cvM(a.l) || b.v - a.v);
  for (const x of arr) {
    const r = ws.addRow([x.l.conta, x.l.ref, x.l.cor, x.l.nome, cvM(x.l), x.v, x.e,
      [...x.tams].sort((a, b) => tamN(a[0]) - tamN(b[0])).map(([t, q]) => `${t}:${q}`).join("  "), [...x.at].join(" · ") || "—"]);
    r.getCell(5).numFmt = pct; r.getCell(7).fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERDE } };
    r.getCell(4).alignment = { wrapText: true }; r.getCell(8).alignment = { wrapText: true }; r.getCell(9).alignment = { wrapText: true };
  }
  total(ws, arr.length, 4, [6, 7]);
  const n = ws.rowCount + 2;
  [
    `Quanto enviar = ${DIAS} dias de venda no FULL: ritmo do SKU no anúncio (o maior entre 30 e 60 dias) × ${DIAS} × 1,4 (ritmo da Black; bota × 1,0), mínimo 2.`,
    SEM_ESTOQUE ? "Estoque daqui IGNORADO (a fábrica repõe): cada SKU vai com a sugestão inteira, só pela venda." : `Limite do estoque: fica aqui a metade e no mínimo 3 pares por tamanho${CONTAS.length > 1 ? " (B e A juntas)" : ` (estoque todo para ${NOME_CONTAS}, sem dividir com a outra conta)`}, já descontada a P.O. da Dafiti de 11/11.`,
    "Grade: o FULL inativa a variação sem estoque lá, então os outros tamanhos do modelo vão com 1 par (ou o ritmo, se venderam) quando aqui sobram 2+.",
    "Fora: fora de linha, CH2, linha ciano/branca, \"só site\", cor tirada, sem margem no preço do mês e anúncio pausado (aba \"Converte, mas não vai\").",
    "CH não tem teto (estoque não falta). Fornecedor fora da planilha de estoque (S13, 1301, S24...) = A CONFIRMAR a quantidade.",
  ].forEach((t, i) => { ws.getCell(n + i, 1).value = t; ws.getCell(n + i, 1).font = { size: 9, color: { argb: "FF404040" } }; });
}
// 2) Plano por SKU
{
  const ws = aba("Plano por SKU", "PLANO DE ENVIO POR SKU (cada linha = SKU no anúncio; o estoque do FULL fica preso ao anúncio)",
    ["Conta", "SKU", "Nome do produto", "Tamanho", "Anúncio", "Vendas 60 dias (SKU no anúncio)", "Vendas 60 dias (SKU na conta)", "Visitas 60 dias (anúncio)", "Conversão (anúncio)",
      "Estoque aqui (sem a P.O. Dafiti)", "Pode enviar (máximo do tamanho)", `Sugestão (${DIAS} dias)`, "ENVIAR", "Fica aqui", "Observação"],
    [7, 24, 50, 8, 15, 11, 11, 11, 11, 11, 13, 11, 10, 10, 50]);
  const ord = [...linhas].sort((a, b) => cvM(b) - cvM(a) || a.conta.localeCompare(b.conta) || base(a.sku).localeCompare(base(b.sku)) || tamN(a.tam) - tamN(b.tam) || b.p60 - a.p60);
  for (const l of ord) {
    const r = ws.addRow([l.conta, l.sku, l.nome, l.tam, l.mlb, l.p60, l.vendasConta, l.visitas ?? "", l.cv, l.estoqueAqui ?? (SEM_ESTOQUE ? "ignorado" : "fora da planilha"), l.podeTam, l.sugestao, l.enviar, l.fica, l.obs]);
    r.getCell(9).numFmt = pct;
    r.getCell(13).fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERDE } }; r.getCell(13).font = { bold: true };
    if (l.grade) for (const c of [1, 2, 3, 4, 5, 6, 7, 8, 9]) r.getCell(c).font = { color: { argb: "FF7F7F7F" } };
    if (/repor|não dá|criar/.test(l.obs)) r.getCell(15).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFCE4D6" } };
  }
  total(ws, ord.length, 5, [6, 12, 13]);
}
// 3) Converte, mas não vai
{
  const ws = aba("Converte, mas não vai", `CONVERTEM ${PCT}% OU MAIS, MAS FICAM FORA (e por quê)`,
    ["Conta", "SKU", "Nome do produto", "Anúncio", "Vendas 60 dias (SKU no anúncio)", "Visitas 60 dias (anúncio)", "Conversão (anúncio)", "Motivo"], [7, 24, 50, 15, 11, 11, 11, 60]);
  const ord = fora.sort((a, b) => (b.cv ?? 0) - (a.cv ?? 0));
  for (const l of ord) { const r = ws.addRow([l.conta, l.sku, l.nome, l.mlb, l.p60, l.visitas ?? "", l.cv, l.motivo]); r.getCell(7).numFmt = pct; }
  total(ws, ord.length, 4, [5]);
}
// 4) Vendem, mas convertem pouco (referência: os grandes anúncios que ficam de fora pelo corte)
{
  const ws = aba(`Abaixo de ${PCT}%`, `VENDEM, MAS O ANÚNCIO CONVERTE MENOS DE ${PCT}% (fora pelo corte)`,
    ["Conta", "SKU", "Nome do produto", "Anúncio", "Vendas 60 dias (SKU no anúncio)", "Pedidos 60 dias (anúncio)", "Visitas 60 dias (anúncio)", "Conversão (anúncio)"], [7, 24, 50, 15, 11, 11, 11, 11]);
  const ord = abaixo.sort((a, b) => b.p60 - a.p60);
  for (const l of ord) { const r = ws.addRow([l.conta, l.sku, l.nome, l.mlb, l.p60, l.pedidosAn, l.visitas ?? "sem dado", l.cv]); r.getCell(8).numFmt = pct; }
  total(ws, ord.length, 4, [5]);
}
const PASTA = process.env.PASTA_SAIDA ?? "./saida"; // onde o plano é gravado
mkdirSync(PASTA, { recursive: true });
const SAIDA = `${PASTA}/Plano envio FULL ML${CONTAS.length === 1 ? ` ${CONTAS[0]}` : ""} - ${CONV_MIN > 0 ? `conversao a partir de ${PCT}%` : "mais vendidos"} 60 dias${SEM_ESTOQUE ? " - sem limite de estoque" : ""} - ${dataBR(FIM).slice(0, 5).replace("/", "-")}.xlsx`;
await wb.xlsx.writeFile(SAIDA);

// ---------- console ----------
const soma = (a: Linha[], f: (l: Linha) => number) => a.reduce((s, l) => s + f(l), 0);
console.log(`janela ${D60[0]} a ${D60[1]}; anúncios com 2+ pedidos: ${[...ans.values()].filter((a) => a.pedidos >= 2).length}; sem visita: ${[...ans.values()].filter((a) => a.pedidos >= 2 && a.visitas == null).length}; P.O. Dafiti: ${PO_DAFITI}`);
for (const conta of CONTAS) {
  const v = linhas.filter((l) => l.conta === conta);
  console.log(`${conta}: enviar ${soma(v, (l) => l.enviar)} pares (vendeu ${soma(v.filter((l) => !l.grade), (l) => l.enviar)} + grade ${soma(v.filter((l) => l.grade), (l) => l.enviar)}) em ${new Set(v.map((l) => base(l.sku))).size} modelos; sugestão ${soma(v, (l) => l.sugestao)}; abaixo do corte ${abaixo.filter((l) => l.conta === conta).length} linhas (${soma(abaixo.filter((l) => l.conta === conta), (l) => l.p60)} pares em 60d); fora por regra ${fora.filter((l) => l.conta === conta).length}`);
}
const g = new Map<string, { cv: number; v: number; e: number; nome: string }>();
for (const l of linhas) { const k = `${l.conta} ${base(l.sku)}`; const x = g.get(k) ?? g.set(k, { cv: cvM(l), v: 0, e: 0, nome: l.nome }).get(k)!; x.v += l.p60; x.e += l.enviar; }
for (const [k, x] of [...g].sort((a, b) => b[1].cv - a[1].cv)) console.log(`  ${k.padEnd(28)} ${(x.cv * 100).toFixed(1).padStart(5)}%  v60 ${String(x.v).padStart(4)}  enviar ${String(x.e).padStart(4)}  ${x.nome.slice(0, 50)}`);
console.log("\nabaixo do corte, maiores:");
for (const l of abaixo.sort((a, b) => b.p60 - a.p60).slice(0, 12)) console.log(`  ${l.conta} ${l.sku.padEnd(22)} ${l.mlb} v60 ${l.p60} conv ${((l.cv ?? 0) * 100).toFixed(1)}%`);
console.log("\nfora por regra:");
for (const l of fora) console.log(`  ${l.conta} ${l.sku.padEnd(22)} conv ${((l.cv ?? 0) * 100).toFixed(1)}% v60 ${l.p60}: ${l.motivo}`);
console.log("\n" + SAIDA);
