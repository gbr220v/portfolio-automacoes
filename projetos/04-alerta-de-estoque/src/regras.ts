// regras.ts — o que vira aviso no robô de estoque. Não usa rede nem disco, para dar para testar (alerta.test.ts).
//
// Pedido do dono, 24/11/2026: "tenho problema quando zera alguma numeração nos canais de vendas e meu estoque é
// infinito, quero ser avisado quando o estoque ficar baixo nos marketplaces e nos sites".
//
// O estoque "infinito" é o virtual que vai para os canais (2.000, 1.000, 500, 200; nos sites 9.999/99.999). Ele CAI a
// cada venda (ML B: a 1001 já estava em 465 em 24/11) e, quando chega a zero, o tamanho some do anúncio. O estoque
// REAL (grade da LIQUIDA, tamanhos com a quantidade da planilha) fica de 1 a ~20 pares e acabar é normal.
//
// Avisos (cada um sai UMA vez; o estado de cada tamanho fica em dados/estado.json):
//   ZEROU      tamanho de estoque infinito (já visto com 100 ou mais) que tinha estoque e agora está em 0
//   ACABANDO   tamanho de estoque infinito que caiu abaixo de 100 (volta a avisar depois de passar de 200 de novo)
//   PENDENTE   zerado no canal com par na planilha de estoque (venda perdida), quando é novidade
//   voltaram   o que tinha aviso aberto e voltou ao normal
// Não avisa: QUEIMA DE ESTOQUE e OUTLET (linha ciano da planilha; categoria Outlet dos sites); tamanho de estoque real
// que vendeu o último par; o que já estava zerado quando o robô começou (decisões antigas: CH2, S13, S26, 1009,
// 1002 Preto…), salvo se a planilha tiver par; referência fora de linha; o que está no ignorar.txt.

export const LIMITE = 100; // abaixo disso o estoque infinito está "acabando"; 100 ou mais = tamanho de estoque infinito
export const REARMAR = 200; // o aviso de "acabando" só volta depois de o tamanho passar daqui (repôs)

/** `full`: pares no FULL da Dafiti (consignação). Existem de verdade e não entram na planilha: ficam fora da comparação. */
export type Item = { canal: string; conta: string; anuncio: string; titulo: string; sku: string; estoque: number; categorias?: string[]; full?: number };

/** Queima de estoque e outlet NÃO avisam (pedido do dono, 24/11/2026: "promoção queima de estoque ou outlet não precisa ser
 *  avisado"): linha ciano da planilha (LIQUIDA/QUEIMA), produto do site em categoria ativa Outlet/Queima/Liquida, ou
 *  anúncio com esses termos no título. */
const QUEIMA = /outlet|queima|liquida/i;
export const ehQueimaOuOutlet = (it: Item, statusLinha?: string | null) =>
  statusLinha === "LIQUIDA" || QUEIMA.test(it.titulo ?? "") || (it.categorias ?? []).some((c) => QUEIMA.test(c));
/** z = zerou avisado; b = acabando avisado; p = zerado com par na planilha; a = "vendendo o que não tem" já avisado. */
export type Registro = { e: number; max: number; z?: 1; b?: 1; p?: 1; a?: 1 };
export type Estado = Record<string, Registro>;
/** `real` = tamanho SEM reposição, que vende só o que a planilha tem: o nº 33 da linha feminina (decidido em 25/11/2026). */
export type InfoPlanilha = { nome: string; qtd: number | null; vende: boolean; real?: boolean } | null;
export type Tipo = "ZEROU" | "ACABANDO" | "PENDENTE" | "VOLTOU" | "ACIMA";
export type Aviso = { tipo: Tipo; item: Item; nome: string; planilha: number | null };

export const chave = (i: Pick<Item, "canal" | "conta" | "anuncio" | "sku">) => `${i.canal}|${i.conta}|${i.anuncio}|${i.sku}`;
export const contaDe = (i: Pick<Item, "canal" | "conta">) => `${i.canal} ${i.conta}`;

/**
 * Compara a leitura de agora com a anterior.
 * - `lidas`: contas lidas com sucesso nesta rodada. As que falharam ficam como estavam (não viram "zerou").
 * - `planilha(item)`: a linha da planilha de estoque do SKU, com `vende` = a linha deve estar à venda nesse canal; null se
 *   não achou. `planilhaOk = false` (a planilha não veio): os pendentes ficam como estavam, sem aviso novo.
 * - `ignorar(item)`: prefixos do ignorar.txt e referências fora de linha.
 * - Rodada sem estado anterior = primeira: só grava a base e devolve os pendentes (para a mensagem de abertura).
 */
export function avaliar(
  itens: Item[], anterior: Estado, lidas: Set<string>,
  planilha: (it: Item) => InfoPlanilha, ignorar: (it: Item) => boolean, planilhaOk = true,
) {
  const primeira = Object.keys(anterior).length === 0;
  const estado: Estado = {};
  const avisos: Aviso[] = [];
  const pendentes: Aviso[] = [];
  // tamanho sem reposição com MAIS no canal do que na planilha: vende o que não tem ("pior que nem vender", decidido em
  // 25/11/2026). `acima` = todos enquanto durar (vale mesmo para queima/outlet); `acimaNovos` = os que apareceram agora.
  // Desde que o robô confere de hora em hora (pedido do dono, 25/11), o alerta.ts repete os antigos só às 8h, 13h, 18h e no resumo.
  const acima: Aviso[] = [];
  const acimaNovos: Aviso[] = [];
  // estoque infinito abaixo de 100 agora (aviso aberto ou não): vai no resumo do dia
  const baixos: Aviso[] = [];

  // mesmo modelo, cor e tamanho à venda COM estoque em outro anúncio/cadastro da mesma conta: o cliente ainda compra, então
  // o zerado é duplicado (ex.: site A, 24/11: o cadastro antigo 1005-MAS-CINZA zerado e o 1005-MAS-CIN-BCO-OCE com 9.990)
  const tamDe = (it: Item) => partesSku(it.sku).tam.split("/").pop() ?? "";
  const vendeEmOutro = new Set<string>();
  for (const it of itens) if (it.estoque > 0) vendeEmOutro.add(`${contaDe(it)}|${planilha(it)?.nome ?? nomeDoSku(it.sku)}|${tamDe(it)}`);

  // conta que falhou: guarda o que se sabia dela
  for (const [k, r] of Object.entries(anterior)) {
    const [canal, conta] = k.split("|");
    if (!lidas.has(`${canal} ${conta}`)) estado[k] = r;
  }

  for (const it of itens) {
    if (!lidas.has(contaDe(it))) continue;
    const k = chave(it);
    const ant = anterior[k];
    const e = it.estoque;
    const max = Math.max(ant?.max ?? 0, e);
    const reg: Registro = { e, max };
    if (ant?.z && e < LIMITE) reg.z = 1;
    if (ant?.b && e < REARMAR) reg.b = 1;
    estado[k] = reg;

    const pl = planilha(it);
    const nome = pl?.nome ?? nomeDoSku(it.sku);
    const qtd = pl?.qtd ?? null;
    // tamanho sem reposição nunca é "estoque infinito": em 25/11 o 33 feminino desceu de 2.000 para a planilha (1 a 11)
    // de propósito, e isso não é "acabando" nem "zerou". Para ele valem só o ACIMA e a venda perdida.
    const infinito = max >= LIMITE && !pl?.real;
    const aviso = (tipo: Tipo): Aviso => ({ tipo, item: it, nome, planilha: qtd });
    if (pl?.real && planilhaOk && e - (it.full ?? 0) > (qtd ?? 0)) {
      reg.a = 1;
      acima.push(aviso("ACIMA"));
      if (!ant?.a) acimaNovos.push(aviso("ACIMA"));
    } else if (!planilhaOk && ant?.a) reg.a = 1; // sem planilha não dá para comparar: fica como estava
    // ignorado não guarda marca de zerou/acabando: senão o que zerou ANTES de entrar no ignorar.txt (um fornecedor, 26–27/11) segue
    // contado como zerado no resumo do dono e no Painel Geral, mesmo sem nunca mais avisar (01/12/2026)
    if (ignorar(it)) { delete reg.z; delete reg.b; continue; }
    if (infinito && e > 0 && e < LIMITE) baixos.push(aviso("ACABANDO"));

    // zerado com par na planilha: estoque infinito que zerou, ou tamanho que nunca recebeu estoque (ex.: anúncio novo
    // criado com 0). Estoque real que vendeu o último par não entra: a planilha costuma atualizar depois. Exceção: o
    // tamanho sem reposição (33 feminino) fica à venda enquanto a planilha tiver par, então zerado com par = venda perdida.
    const duplicado = vendeEmOutro.has(`${contaDe(it)}|${nome}|${tamDe(it)}`);
    const pendente = planilhaOk ? e <= 0 && !!pl?.vende && (qtd ?? 0) > 0 && (infinito || max === 0 || !!pl?.real) && !duplicado : !!ant?.p && e <= 0;
    if (pendente) { reg.p = 1; pendentes.push(aviso("PENDENTE")); }

    if (primeira) continue;
    // anúncio (ou tamanho) que apareceu depois da 1ª rodada: só o pendente faz sentido (não há leitura anterior)
    if (!ant) { if (pendente && planilhaOk) avisos.push(aviso("PENDENTE")); continue; }

    if (infinito && e <= 0 && ant.e > 0 && !ant.z) { reg.z = 1; reg.b = 1; avisos.push(aviso("ZEROU")); }
    else if (infinito && e > 0 && e < LIMITE && ant.e >= LIMITE && !ant.b) { reg.b = 1; avisos.push(aviso("ACABANDO")); }
    else if (pendente && !ant.p && planilhaOk) avisos.push(aviso("PENDENTE"));

    // voltou: tinha aviso aberto e não tem mais (estoque infinito reposto acima de 200, ou o pendente recebeu estoque).
    // Com estoque de verdade: sair da lista por regra nova ou por duplicado (continua em 0) não é "voltou".
    if ((ant.z || ant.b || ant.p) && !(reg.z || reg.b || reg.p) && e > 0) avisos.push(aviso("VOLTOU"));
  }
  return { estado, avisos, pendentes, primeira, acima, acimaNovos, baixos };
}

// ───────────────────────── reposição ─────────────────────────
// Item 7 da lista do dono (01/12/2026): repor sozinho o estoque infinito. O diagnóstico de 02/12/2026 mostrou que 94% dos
// tamanhos zerados eram decisão (linha S, um fornecedor, "só site"…): repor tudo o que zera desfaria essas decisões. Só é seguro
// repor o tamanho que parou em POUCAS contas enquanto o mesmo modelo, cor e tamanho segue com estoque infinito na
// maioria das outras (foi o caso da 1004 Preto/Gray no TikTok C em 25/11). O que zera em todo lugar é decisão: só avisa.
export const MIN_VENDENDO = 5; // contas em que o mesmo tamanho segue com estoque infinito (100 ou mais)
export const MAX_PARADAS = 2; // contas em que ele está zerado ou abaixo de 100, contando esta
export type Reposicao = { item: Item; nome: string; planilha: number | null; teto: number; vendendoEm: number; paradasEm: number };

/** Tamanhos que a reposição automática recolocaria no teto (`Registro.max`). Não grava nada: só escolhe.
 *  `estado` = o da leitura atual (para o teto que cada tamanho já teve nesse anúncio). */
export function candidatosReposicao(
  itens: Item[], estado: Estado, lidas: Set<string>, planilha: (it: Item) => InfoPlanilha, ignorar: (it: Item) => boolean,
): Reposicao[] {
  const tamDe = (it: Item) => partesSku(it.sku).tam.split("/").pop() ?? "";
  const quem = (it: Item) => `${planilha(it)?.nome ?? nomeDoSku(it.sku)}|${tamDe(it)}`;
  // o melhor estoque do tamanho em cada conta (dois anúncios do mesmo produto na conta: vale o que está vendendo)
  const porConta = new Map<string, Map<string, number>>();
  for (const it of itens) {
    if (!lidas.has(contaDe(it))) continue;
    const m = porConta.get(quem(it)) ?? porConta.set(quem(it), new Map()).get(quem(it))!;
    m.set(contaDe(it), Math.max(m.get(contaDe(it)) ?? 0, it.estoque));
  }
  const saida: Reposicao[] = [];
  for (const it of itens) {
    if (!lidas.has(contaDe(it)) || it.estoque >= LIMITE || (it.full ?? 0) > 0) continue;
    const teto = estado[chave(it)]?.max ?? 0;
    const pl = planilha(it);
    // só o que JÁ teve estoque infinito neste anúncio, de linha que deve estar à venda, com par na planilha
    if (teto < LIMITE || !pl || pl.real || !pl.vende || (pl.qtd ?? 0) <= 0 || ignorar(it)) continue;
    const contas = porConta.get(quem(it))!;
    if ((contas.get(contaDe(it)) ?? 0) >= LIMITE) continue; // outro anúncio da mesma conta já vende esse tamanho
    const vendendoEm = [...contas.values()].filter((e) => e >= LIMITE).length, paradasEm = contas.size - vendendoEm;
    if (vendendoEm >= MIN_VENDENDO && paradasEm <= MAX_PARADAS) saida.push({ item: it, nome: pl.nome, planilha: pl.qtd, teto, vendendoEm, paradasEm });
  }
  return saida;
}

// ───────────────────────── nomes e mensagem ─────────────────────────

const LINHAS = new Set(["MAS", "FEM", "UNI", "FX", "FXW", "FY"]);
/** "1002-MAS-MOST-38" -> { ref: "1002", cor: "MOST", tam: "38" }; SKU antigo da loja C (MAS1002PRETO-38) também. */
export function partesSku(sku: string) {
  const s = String(sku ?? "").toUpperCase().trim();
  const antigo = s.match(/^(MAS|FEM)(\d{3,4})([A-Z]+)-(\d+(?:\/\d+)?)?$/);
  const p = (antigo ? `${antigo[2]}-${antigo[1]}-${antigo[3]}${antigo[4] ? `-${antigo[4]}` : ""}` : s).split("-").filter(Boolean);
  const temTam = /^\d+(\/\d+)?$/.test(p[p.length - 1] ?? "");
  const tam = temTam ? p[p.length - 1] : "";
  const ref = p[0] === "O07" ? "007" : p[0] ?? "";
  const resto = LINHAS.has(p[1]) ? p.slice(2, temTam ? -1 : undefined) : p.slice(1, temTam ? -1 : undefined);
  return { ref, cor: resto.join(" "), tam };
}
export const nomeDoSku = (sku: string) => { const p = partesSku(sku); return [p.ref, p.cor].filter(Boolean).join(" ") || "(sem SKU)"; };

const CURTO: Record<string, string> = { "Mercado Livre": "ML" };
export const rotulo = (canal: string, conta: string) => `${CURTO[canal] ?? canal} ${conta}`;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const porNumero = (a: string, b: string) => parseFloat(a) - parseFloat(b) || a.localeCompare(b);

/** Uma linha por produto (referência + cor): numerações, contas e o número que importa. */
export function agruparLinhas(avisos: Aviso[], maximo = 25): string[] {
  const g = new Map<string, Aviso[]>();
  for (const a of avisos) (g.get(a.nome) ?? g.set(a.nome, []).get(a.nome)!).push(a);
  const linhas = [...g.entries()]
    .sort((x, y) => y[1].length - x[1].length || x[0].localeCompare(y[0]))
    .map(([nome, xs]) => {
      const tams = [...new Set(xs.map((x) => partesSku(x.item.sku).tam).filter(Boolean))].sort(porNumero);
      const contas = [...new Set(xs.map((x) => rotulo(x.item.canal, x.item.conta)))].sort();
      const extra: string[] = [];
      if (xs[0].tipo === "ACABANDO") extra.push(`menor: ${Math.min(...xs.map((x) => x.item.estoque))}`);
      if (xs[0].tipo === "ACIMA") extra.push(`no canal até ${Math.max(...xs.map((x) => x.item.estoque - (x.item.full ?? 0)))}`);
      const pl = new Map<string, number>();
      for (const x of xs) if (x.planilha) pl.set(partesSku(x.item.sku).tam, x.planilha);
      if (pl.size || xs[0].tipo === "ACIMA") extra.push(`planilha tem ${[...pl.values()].reduce((a, b) => a + b, 0)} par(es)`);
      return `• <b>${esc(nome)}</b>${tams.length ? ` nº ${tams.join(" ")}` : ""} — ${esc(contas.join(", "))}${extra.length ? ` (${extra.join("; ")})` : ""}`;
    });
  return linhas.length > maximo ? [...linhas.slice(0, maximo), `  … e mais ${linhas.length - maximo} produto(s)`] : linhas;
}

const TITULOS: Record<Tipo, string> = {
  ZEROU: "🔴 <b>Zerou</b> (o tamanho sumiu do anúncio):",
  PENDENTE: "🔴 <b>Zerado no canal, com par na planilha</b> (venda perdida):",
  ACABANDO: `🟡 <b>Acabando</b> (estoque infinito abaixo de ${LIMITE}):`,
  VOLTOU: "✅ <b>Voltou ao normal:</b>",
  ACIMA: "🚨 <b>Vendendo o que não tem</b> (nº 33 feminino com mais no canal do que na planilha; acertar ou zerar):",
};

/** Texto do aviso no Telegram (HTML). Vazio = nada para avisar.
 *  `resumo` = o resumo do dia das 16h40 (pedido do dono, 25/11/2026): sai sempre, mesmo sem novidade, com o que está zerado com par
 *  na planilha, o que está abaixo de 100 (`baixos`) e quantos tamanhos foram conferidos (`conferido`). */
export function montarMensagem(o: {
  data: string; avisos: Aviso[]; falhas: string[]; avisosGerais?: string[];
  pendentes?: Aviso[]; abertura?: boolean; resumo?: boolean; acima?: Aviso[]; baixos?: Aviso[]; conferido?: string;
}): string {
  const blocos: string[] = [];
  if (o.acima?.length) blocos.push([TITULOS.ACIMA, ...agruparLinhas(o.acima, 40)].join("\n")); // primeiro: é o mais grave
  for (const tipo of ["ZEROU", "PENDENTE", "ACABANDO", "VOLTOU"] as Tipo[]) {
    const xs = o.avisos.filter((a) => a.tipo === tipo);
    if (xs.length) blocos.push([TITULOS[tipo], ...agruparLinhas(xs)].join("\n"));
  }
  if (o.resumo) {
    blocos.push(o.pendentes?.length
      ? [`📋 <b>Zerados no canal, com par na planilha</b> (venda perdida, ${o.pendentes.length} tamanho(s)):`, ...agruparLinhas(o.pendentes, 30)].join("\n")
      : "✅ Nenhum tamanho zerado no canal com par na planilha.");
    if (o.baixos?.length) blocos.push([`🟡 <b>Abaixo de ${LIMITE} agora</b> (${o.baixos.length} tamanho(s)):`, ...agruparLinhas(o.baixos, 20)].join("\n"));
    if (!o.acima?.length) blocos.push("✅ Nenhum nº 33 feminino vendendo mais do que a planilha tem.");
    if (o.conferido) blocos.push(esc(o.conferido));
  } else if (o.abertura && o.pendentes?.length)
    blocos.push([`📋 <b>Hoje já estão zerados no canal, com par na planilha</b> (${o.pendentes.length} tamanho(s)):`, ...agruparLinhas(o.pendentes, 20)].join("\n"));
  const falhas = [...o.falhas.map((f) => `⚠️ Não consegui ler ${esc(f)}. Essa conta fica como estava até a próxima leitura.`), ...(o.avisosGerais ?? []).map((a) => `⚠️ ${esc(a)}`)];
  if (!blocos.length && !falhas.length && !o.abertura) return "";
  const cab = o.abertura
    ? `📦 <b>Robô de estoque ligado</b> (${o.data})\nVou avisar aqui quando um tamanho zerar ou o estoque infinito cair abaixo de ${LIMITE}, nos marketplaces e nos sites. Confiro de hora em hora, das 8h às 22h, e só escrevo quando há novidade; às 16h40 mando o resumo do dia.`
    : o.resumo ? `📋 <b>Resumo do estoque nos canais</b> (${o.data})` : `📦 <b>Estoque nos canais</b> (${o.data})`;
  return [cab, ...blocos, ...(falhas.length ? [falhas.join("\n")] : [])].join("\n\n");
}

/** Corta em pedaços que cabem numa mensagem do Telegram (4.096 caracteres), sem quebrar linha. */
export function emPedacos(texto: string, tamanho = 3800): string[] {
  const saida: string[] = [];
  let atual = "";
  for (const l of texto.split("\n")) {
    if (atual && atual.length + l.length + 1 > tamanho) { saida.push(atual); atual = ""; }
    atual = atual ? `${atual}\n${l}` : l;
  }
  if (atual) saida.push(atual);
  return saida;
}
