// alerta.ts — robô de estoque: avisa no grupo do Telegram quando um tamanho zera ou o estoque infinito fica baixo
// nos marketplaces e nos sites. Pedido do dono em 24/11/2026; o grupo tem o dono e a equipe.
// Decisões dele (24/11): Telegram em grupo; SÓ AVISA (não repõe sozinho) no começo; confere às 8h, 13h e 18h.
// Pedido do dono, 25/11/2026: "quero que avise sempre quando zerar e também o resumo de como está 1 vez ao dia sempre às 16:40".
// Desde então confere de hora em hora, das 8h às 22h (avisa o que é novo), e a 1ª rodada a partir das 16h40 manda o
// resumo do dia (sai sempre, mesmo sem novidade).
//
//   bun alerta.ts               rodada normal: lê tudo, avisa o que é novo e grava o estado
//   bun alerta.ts --simular     lê tudo e mostra a mensagem aqui, sem mandar e sem gravar o estado
//   bun alerta.ts --resumo      manda o resumo do dia agora (com --simular: só mostra), fora do horário das 16h40
//   bun alerta.ts --configurar  liga o robô ao grupo (depois de pôr o bot no grupo) e manda uma mensagem de teste
//
// Regras do aviso em regras.ts; leitura dos canais e dos sites em coletar.ts; o que nunca avisar em ignorar.txt.
// Credencial: <CREDENCIAIS>/Telegram Avisos.txt ("token: <do BotFather>" e, depois do --configurar, "chat: <id>").
// Roda na VPS (estoque-alerta.timer). No PC, só --simular: rodar a rodada real nos dois mandaria aviso dobrado.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CREDENCIAIS } from "../../../compartilhado/canais/mercadolivre.ts";
import { lerEstoque, type PlanilhaEstoque } from "../../../compartilhado/planilha.ts";
import { linhaDaPlanilha, FORA_DE_LINHA, converterSku } from "../../../compartilhado/regra-preco.ts";
import { coletar } from "./coletar.ts";
import { avaliar, montarMensagem, emPedacos, partesSku, ehQueimaOuOutlet, agruparLinhas, candidatosReposicao, chave, contaDe, rotulo, LIMITE, type Estado, type InfoPlanilha, type Item } from "./regras.ts";

const DADOS = join(import.meta.dir, "dados");
const ARQ_ESTADO = join(DADOS, "estado.json");
const ARQ_TELEGRAM = join(CREDENCIAIS, "Telegram Avisos.txt");
const ARQ_IGNORAR = join(import.meta.dir, "ignorar.txt");
const log = (s: string) => console.log(s);
const hoje = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }); // AAAA-MM-DD
const dataBR = (d: string) => d.split("-").reverse().slice(0, 2).join("/");
/** Hora e minuto em São Paulo, só para decidir o que mandar (a mensagem não leva hora). */
const horaSP = () => {
  const [h, m] = new Date().toLocaleTimeString("sv-SE", { timeZone: "America/Sao_Paulo", hour12: false }).split(":").map(Number);
  return { h, minutos: h * 60 + m };
};
const RESUMO_A_PARTIR = 16 * 60 + 40; // resumo do dia às 16h40 (pedido do dono, 25/11/2026); se essa rodada falhar, vai na seguinte
// "vendendo o que não tem" que continua: volta nos horários de antes (8h, 13h, 18h) e no resumo, não de hora em hora
const REPETIR_ACIMA = new Set([8, 13, 18]);
const nomeDaConta = (falha: string) => falha.replace(/ \([\s\S]*$/, "");

// ───────────────────────── Telegram ─────────────────────────
function lerTelegram(): { token: string; chat?: string } {
  if (!existsSync(ARQ_TELEGRAM)) throw new Error(`falta ${ARQ_TELEGRAM} (com a linha "token: <token do BotFather>")`);
  const txt = readFileSync(ARQ_TELEGRAM, "utf8");
  const token = txt.match(/^\s*token:\s*(\S+)/m)?.[1] ?? "";
  if (!/^\d{6,}:[\w-]{30,}$/.test(token)) throw new Error(`o token em "Telegram Avisos.txt" não parece um token do BotFather (número:letras)`);
  return { token, chat: txt.match(/^\s*chat:\s*(-?\d+)/m)?.[1] };
}

async function telegram(metodo: string, corpo: object): Promise<any> {
  const { token } = lerTelegram();
  for (let t = 1; ; t++) {
    const r = await fetch(`https://api.telegram.org/bot${token}/${metodo}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(30_000),
    }).catch((e) => ({ ok: false, status: 0, json: async () => ({ ok: false, description: String(e) }) }) as any);
    const j = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
    if (j.ok) return j.result;
    if (j.parameters?.retry_after && t < 4) { await Bun.sleep(j.parameters.retry_after * 1000); continue; }
    if (r.status === 0 && t < 4) { await Bun.sleep(5000 * t); continue; }
    const erro: any = new Error(`Telegram ${metodo}: ${j.description ?? r.status}`);
    erro.migrar = j.parameters?.migrate_to_chat_id;
    throw erro;
  }
}

function gravarChat(id: string | number) {
  const linhas = readFileSync(ARQ_TELEGRAM, "utf8").split(/\r?\n/).filter((l) => l.trim() && !/^\s*chat:/.test(l));
  writeFileSync(ARQ_TELEGRAM, [...linhas, `chat: ${id}`].join("\n") + "\n");
}

async function mandar(texto: string) {
  const { chat } = lerTelegram();
  if (!chat) throw new Error("grupo do Telegram não configurado: rode  bun alerta.ts --configurar");
  for (const pedaco of emPedacos(texto)) {
    const corpo = { text: pedaco, parse_mode: "HTML", link_preview_options: { is_disabled: true } };
    try {
      await telegram("sendMessage", { chat_id: lerTelegram().chat, ...corpo });
    } catch (e: any) {
      // grupo que virou supergrupo muda de número: grava o novo e manda de novo
      if (!e.migrar) throw e;
      gravarChat(e.migrar);
      await telegram("sendMessage", { chat_id: e.migrar, ...corpo });
    }
  }
}

async function configurar() {
  const eu = await telegram("getMe", {});
  // grupo ou canal (24/11: o dono criou o grupo de avisos); no canal o bot precisa ser ADMINISTRADOR para publicar
  const ups: any[] = await telegram("getUpdates", { timeout: 0, allowed_updates: ["message", "my_chat_member", "channel_post"] });
  const grupos = ups.map((u) => (u.message ?? u.my_chat_member ?? u.channel_post)?.chat).filter((c) => c && /group|channel/.test(c.type));
  const g = grupos[grupos.length - 1];
  if (!g) {
    console.log(`Nenhum grupo ou canal encontrado. No Telegram: adicione o @${eu.username} ao grupo (no canal, como administrador) e mande lá  /start@${eu.username}  — depois rode de novo.`);
    process.exit(1);
  }
  gravarChat(g.id);
  await mandar(`✅ <b>Robô de estoque conectado</b> a este grupo.\nAqui vão chegar os avisos de tamanho zerado ou de estoque baixo nos marketplaces e nos sites (às 8h, 13h e 18h, só quando houver novidade).`);
  console.log(`Grupo "${g.title}" gravado em Telegram Avisos.txt e mensagem de teste enviada.`);
}

// ───────────────────────── planilha de estoque ─────────────────────────
// mesma leitura da varredura (robô de varredura, estoquePorLinha), sem o ExcelJS: chave REF|COR, a 1ª linha vale
const STATUS: Record<string, string> = {
  "#ffff00": "LANÇAMENTO", "#00ff00": "PROMOÇÃO", "#00ffff": "LIQUIDA", "#d9d9d9": "COMUM", "#cccccc": "COMUM", "#ffffff": "FORA",
};
const norm = (s: string) => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
type Linha = { aba: string; nome: string; status: string; tamanhos: Record<string, number> };

function estoquePorLinha(p: PlanilhaEstoque) {
  const mapa = new Map<string, Linha>();
  for (const [aba, { valores, fundosA }] of Object.entries(p.abas)) {
    const colTam = (valores[1] ?? []).map((v, i) => [v, i] as const).filter(([v]) => typeof v === "number" && v >= 30 && v <= 50);
    for (let r = 2; r < valores.length; r++) {
      const modelo = valores[r][0];
      if (typeof modelo !== "string") continue;
      const m = modelo.trim().match(/^\s*([A-Z]?\d+)\s*-?\s*(.*)/);
      if (!m || /\d{2,}/.test(m[2])) continue; // "1005 E 1006", "1001 Branca - 200.00": anotação, não modelo
      const chave = `${m[1]}|${norm(m[2])}`;
      if (mapa.has(chave)) continue;
      const tamanhos: Record<string, number> = {};
      for (const [t, i] of colTam) tamanhos[String(t)] = Number(valores[r][i]) || 0;
      mapa.set(chave, { aba, nome: `${m[1]} ${m[2]}`.replace(/\s+/g, " ").trim(), status: STATUS[String(fundosA[r] ?? "").toLowerCase()] ?? "?", tamanhos });
    }
  }
  return mapa;
}

/** A linha deve estar à venda (e sem buraco na grade)? Só cinza (COMUM) e amarela (LANÇAMENTO). A ciano é LIQUIDA/QUEIMA:
 *  está à venda (masculino em todos os canais desde 24/11; feminino nos sites), mas queima de estoque não avisa. */
const vendeNoCanal = (l: Linha) => l.status === "COMUM" || l.status === "LANÇAMENTO";

/** ignorar.txt: "PREFIXO" = começo do SKU; "TAM 33" = esse tamanho em qualquer SKU; "1103 TAM 33" = o 33 só da 1103;
 *  "ANUNCIO Site A 111" = só esse anúncio/cadastro dessa conta (cadastro duplicado, 06/12/2026). */
function lerIgnorar(): { prefixos: string[]; tamanhos: { ref: string | null; tam: string }[]; anuncios: Set<string> } {
  const linhas = existsSync(ARQ_IGNORAR)
    ? readFileSync(ARQ_IGNORAR, "utf8").split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim().toUpperCase()).filter(Boolean) : [];
  const ehAnuncio = (l: string) => /^ANUNCIO\s+/.test(l);
  // "ANUNCIO <canal> <conta> <anúncio>": o canal pode ter espaço (Mercado Livre); conta e anúncio são as duas últimas palavras
  const anuncios = new Set(linhas.filter(ehAnuncio).map((l) => l.replace(/^ANUNCIO\s+/, "").split(/\s+/).join("|")));
  const resto = linhas.filter((l) => !ehAnuncio(l));
  const tamanhos = resto.map((l) => l.match(/^(?:(\S+)\s+)?TAM\s+(\d+)$/)).filter(Boolean).map((m) => ({ ref: m![1] ?? null, tam: m![2] }));
  return { prefixos: resto.filter((l) => !/(^|\s)TAM\s+\d+$/.test(l)), tamanhos, anuncios };
}

// ───────────────────────── rodada ─────────────────────────
type Salvo = { estado: Estado; resumoEm?: string; falhas?: string[]; semPlanilha?: boolean };

async function rodada(simular: boolean, forcarResumo: boolean) {
  const data = hoje();
  const agora = horaSP();
  log(`Robô de estoque — ${dataBR(data)}${simular ? " (simulação: não manda nem grava)" : ""}`);
  const salvo: Salvo = existsSync(ARQ_ESTADO) ? JSON.parse(readFileSync(ARQ_ESTADO, "utf8")) : { estado: {} };

  const [lido, planilha] = await Promise.all([
    coletar(log),
    lerEstoque().then((p) => (p.abas?.MASCULINO && p.abas?.FEMININO ? estoquePorLinha(p) : null)).catch((e) => { log(`planilha: ERRO ${e?.message ?? e}`); return null; }),
  ]);
  log(planilha ? `planilha de estoque: ${planilha.size} linhas` : "planilha de estoque: não veio");

  const ignorados = lerIgnorar();
  const linhaDe = (it: Item) => { const chave = planilha && linhaDaPlanilha(converterSku(it.sku)); return chave ? planilha!.get(chave) : undefined; };
  const ignorar = (it: Item) => {
    const sku = it.sku.toUpperCase(), conv = converterSku(it.sku).toUpperCase();
    const { ref, tam } = partesSku(it.sku);
    const tams = tam.split("/");
    const anuncio = [...it.canal.split(/\s+/), it.conta, it.anuncio].join("|").toUpperCase();
    return FORA_DE_LINHA.has(ref) || ignorados.anuncios.has(anuncio) || ignorados.prefixos.some((p) => sku.startsWith(p) || conv.startsWith(p)) ||
      ignorados.tamanhos.some((t) => (!t.ref || t.ref === ref) && tams.includes(t.tam)) ||
      ehQueimaOuOutlet(it, linhaDe(it)?.status);
  };
  const info = (it: Item): InfoPlanilha => {
    const l = linhaDe(it);
    if (!l) return null;
    const tam = partesSku(it.sku).tam.split("/").pop()!; // conjugado 38/39: o estoque fica no número maior
    // nº 33 feminino: sem reposição, vende só o que a planilha tem e fica à venda até acabar (decidido em 25/11/2026)
    const real = tam === "33" && l.aba === "FEMININO";
    return { nome: l.nome, qtd: tam in l.tamanhos ? l.tamanhos[tam] : null, vende: vendeNoCanal(l), real };
  };

  const r = avaliar(lido.itens, salvo.estado, lido.lidas, info, ignorar, !!planilha);
  const resumo = !r.primeira && (forcarResumo || (agora.minutos >= RESUMO_A_PARTIR && salvo.resumoEm !== data));
  // de hora em hora, falha que continua não repete: avisa quando começa e aparece no resumo
  const falhas = resumo ? lido.falhas : lido.falhas.filter((f) => !(salvo.falhas ?? []).includes(nomeDaConta(f)));
  const gerais: string[] = [];
  if (!planilha && (resumo || !salvo.semPlanilha))
    gerais.push("Não consegui ler a planilha de estoque: o aviso de \"zerado com par na planilha\" fica para a próxima leitura.");
  // muita coisa zerando de uma vez numa conta costuma ser sincronização (Bling/SoftUp) regravando o estoque
  for (const [conta, n] of Map.groupBy(r.avisos.filter((a) => a.tipo === "ZEROU"), (a) => `${a.item.canal} ${a.item.conta}`))
    if (n.length >= 50) gerais.push(`${n.length} tamanhos zeraram de uma vez em ${conta.replace("Mercado Livre", "ML")}: pode ser uma sincronização do Bling ou da SoftUp regravando o estoque. Conferir.`);

  const acima = resumo || r.primeira || REPETIR_ACIMA.has(agora.h) ? r.acima : r.acimaNovos;
  const texto = montarMensagem({
    data: dataBR(data), avisos: r.avisos, falhas, avisosGerais: gerais,
    pendentes: r.pendentes, abertura: r.primeira, resumo, acima, baixos: r.baixos,
    conferido: `Conferi ${lido.itens.length.toLocaleString("pt-BR")} tamanhos à venda em ${lido.lidas.size} contas.`,
  });
  const conta = (t: string) => r.avisos.filter((a) => a.tipo === t).length;
  log(`\n${lido.itens.length} tamanhos à venda em ${lido.lidas.size} contas; falhas: ${lido.falhas.length}. ` +
    `${resumo ? "RESUMO DO DIA. " : ""}Avisos: VENDENDO O QUE NÃO TEM ${r.acima.length} (novos ${r.acimaNovos.length}), abaixo de ${LIMITE} ${r.baixos.length}, zerou ${conta("ZEROU")}, pendente novo ${conta("PENDENTE")}, acabando ${conta("ACABANDO")}, voltou ${conta("VOLTOU")}; ` +
    `zerados com par na planilha: ${r.pendentes.length}.`);
  log(texto ? `\n----- mensagem -----\n${texto.replace(/<\/?b>/g, "")}\n--------------------` : "\nNada novo: sem mensagem.");
  if (simular) {
    log(`\nzerados com par na planilha agora (${r.pendentes.length}):\n${agruparLinhas(r.pendentes, 40).join("\n").replace(/<\/?b>/g, "") || "nenhum"}`);
    // ensaio da reposição (item 7 da lista do dono): o que seria recolocado no teto. Não grava em canal nenhum.
    if (Bun.argv.includes("--reposicao")) {
      const rep = planilha ? candidatosReposicao(lido.itens, r.estado, lido.lidas, info, ignorar) : [];
      log(`\nENSAIO DA REPOSIÇÃO: ${rep.length} tamanho(s) seriam repostos${planilha ? "" : " (sem a planilha não dá para escolher)"}`);
      for (const x of rep.sort((a, b) => a.nome.localeCompare(b.nome) || contaDe(a.item).localeCompare(contaDe(b.item)) || a.item.sku.localeCompare(b.item.sku)))
        log(`  ${x.nome} nº ${partesSku(x.item.sku).tam} — ${rotulo(x.item.canal, x.item.conta)}: está em ${x.item.estoque}, voltaria para ${x.teto} (vende em ${x.vendendoEm} conta(s), parado em ${x.paradasEm}; planilha ${x.planilha})  [${x.item.anuncio} ${x.item.sku}]`);
      // o que está parado e NÃO seria reposto, com o motivo, para conferir a regra
      const fora = lido.itens.filter((it) => lido.lidas.has(contaDe(it)) && it.estoque < LIMITE && (r.estado[chave(it)]?.max ?? 0) >= LIMITE && !ignorar(it) && !info(it)?.real && !rep.some((x) => x.item === it));
      const motivos = new Map<string, number>();
      for (const it of fora) { const pl = info(it); const m = !pl ? "sem linha na planilha" : !pl.vende ? "linha que não é cinza nem amarela" : (pl.qtd ?? 0) <= 0 ? "planilha sem par nesse tamanho" : (it.full ?? 0) > 0 ? "tem par no FULL" : "parado em muitas contas ou vendendo em poucas (decisão, não acidente)"; motivos.set(m, (motivos.get(m) ?? 0) + 1); }
      log(`  parados e NÃO repostos (fora do ignorar.txt): ${fora.length} — ${[...motivos].map(([m, n]) => `${n} ${m}`).join("; ") || "nenhum"}`);
      for (const it of fora.filter((it) => !info(it)).slice(0, 25)) log(`    sem linha na planilha: ${rotulo(it.canal, it.conta)} ${it.sku} (está em ${it.estoque}, teto ${r.estado[chave(it)]?.max})`);
      const nunca = r.pendentes.filter((a) => (r.estado[chave(a.item)]?.max ?? 0) < LIMITE && !a.item.sku.match(/-33$/));
      log(`  zerados com par na planilha que NUNCA tiveram estoque nesse anúncio (sem teto para repor; seguem só no aviso): ${nunca.length}`);
    }
    return;
  }

  if (texto) await mandar(texto); // se o Telegram falhar, o estado não é gravado e o aviso sai na próxima rodada
  mkdirSync(DADOS, { recursive: true });
  const novo: Salvo & { gravado: string } = {
    estado: r.estado, resumoEm: resumo && agora.minutos >= RESUMO_A_PARTIR ? data : salvo.resumoEm, // --resumo de manhã não tira o das 16h40
    falhas: lido.falhas.map(nomeDaConta), semPlanilha: !planilha, gravado: new Date().toISOString(),
  };
  writeFileSync(ARQ_ESTADO, JSON.stringify(novo));
  log("estado gravado.");
}

if (import.meta.main) {
  try {
    if (Bun.argv.includes("--configurar")) await configurar();
    else await rodada(Bun.argv.includes("--simular"), Bun.argv.includes("--resumo"));
  } catch (e: any) {
    console.error(`ERRO: ${e?.message ?? e}`);
    process.exit(1);
  }
}
