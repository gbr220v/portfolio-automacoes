// Decide o que gravar na aba DEVOLUCAO TROCAS — funções puras, sem rede (testadas em teste.test.ts).
//
// Regras (decididas em 03/10/2026):
//  · Uma linha por item de cada nota de devolução (DEV) da SoftUp, na planilha do MÊS DA NOTA.
//  · Nunca sobrescreve o que a equipe digitou. Pedido já lançado à mão: o robô só completa célula VAZIA
//    (data da venda, motivo, valor da NF, "devolução emitida"), e só quando a linha corresponde a um item sem ambiguidade.
//  · Linha gravada pelo robô leva "[robô] NF dev <nº>" em Detalhes: é assim que ele se reconhece nas rodadas
//    seguintes (duas devoluções do mesmo pedido em datas diferentes não se confundem).
//  · Cancelamento depois da nota emitida também entra (motivo CANCELADO): abate imposto, e o relatório de trocas
//    já tira CANCELADO da taxa.

export interface ItemNota { sku: string; qtd: number; valor: number }
export interface NotaEnriquecida {
  numero: number; // PDVNumero da DEV
  nfe: string;
  data: string; // AAAA-MM-DD
  dataVenda: string; // AAAA-MM-DD ou ""
  canal: string;
  conta: string;
  login: string;
  pedido: string; // como a equipe usa na coluna E
  aliases: string[]; // todos os números que podem ter sido digitados para esse pedido
  cliente: string;
  itens: ItemNota[];
  motivo: string;
  tipo: string; // Devolução | Troca | Estorno
  detalheCanal: string;
}

/** Linha da aba como o Web App devolve na ação "ler". */
export interface LinhaAba {
  mes: string; // AAAA-MM
  linha: number;
  pedido: string;
  sku: string;
  dataVenda: string;
  motivo: string;
  detalhes: string;
  valorNF: string;
  devolucaoEmitida: string;
}

export interface Campos {
  data?: string; dataVenda?: string; canal?: string; conta?: string; pedido?: string; cliente?: string;
  qtd?: number; sku?: string; motivo?: string; tipo?: string; detalhes?: string; valorNF?: number; devolucaoEmitida?: string;
}
export interface Nova { mes: string; nota: number; campos: Campos }
export interface Preencher { mes: string; linha: number; pedido: string; nota: number; campos: Campos }
export interface Plano {
  novas: Nova[];
  preencher: Preencher[];
  jaLancadas: { nota: number; pedido: string; onde: string }[];
}

export const normPedido = (s: unknown) => String(s ?? "").replace(/[\s.'"\-\/]/g, "").replace(/^0+(?=\d)/, "").toUpperCase();
export const normSku = (s: unknown) => String(s ?? "").replace(/-INATIVO$/i, "").replace(/\s+/g, "").toUpperCase();
export const marcaRobo = (nota: number) => `[robô] NF dev ${nota}`;
const notaDaMarca = (detalhes: string) => detalhes.match(/\[rob[ôo]\] NF dev (\d+)/i)?.[1];
const vazio = (v: unknown) => v === undefined || v === null || String(v).trim() === "";

function detalhes(n: NotaEnriquecida) {
  return [marcaRobo(n.numero), n.detalheCanal].filter(Boolean).join(" · ");
}

function camposNovos(n: NotaEnriquecida, item: ItemNota): Campos {
  return {
    data: n.data, dataVenda: n.dataVenda, canal: n.canal, conta: n.conta, pedido: n.pedido, cliente: n.cliente,
    qtd: item.qtd, sku: item.sku, motivo: n.motivo, tipo: n.tipo, detalhes: detalhes(n),
    valorNF: Math.round(item.valor * 100) / 100, devolucaoEmitida: "Sim",
  };
}

/**
 * Completa só o que está vazio na linha da equipe. `semValor`: a equipe já lançou o valor desta nota em outra linha
 * (ex.: set/2026, pedido com 2 pares: o valor da nota inteira numa linha e a outra sem valor). Completar
 * a outra linha com o valor do item somaria a nota duas vezes no imposto abatido.
 */
function camposVazios(l: LinhaAba, n: NotaEnriquecida, item: ItemNota, semValor = false): Campos {
  const c: Campos = {};
  if (vazio(l.dataVenda) && n.dataVenda) c.dataVenda = n.dataVenda;
  if (vazio(l.motivo) && n.motivo) c.motivo = n.motivo;
  if (vazio(l.valorNF) && !semValor) c.valorNF = Math.round(item.valor * 100) / 100;
  if (vazio(l.devolucaoEmitida)) c.devolucaoEmitida = "Sim";
  return c;
}

export function planejar(notas: NotaEnriquecida[], aba: LinhaAba[]): Plano {
  const plano: Plano = { novas: [], preencher: [], jaLancadas: [] };
  // linhas que o próprio robô gravou, por nº da nota de devolução
  const doRobo = new Map<string, LinhaAba[]>();
  for (const l of aba) {
    const n = notaDaMarca(l.detalhes);
    if (!n) continue;
    if (!doRobo.has(n)) doRobo.set(n, []);
    doRobo.get(n)!.push(l);
  }
  // linhas da equipe (sem a marca do robô), por pedido normalizado; cada linha só "cobre" um item uma vez
  const daEquipe = new Map<string, LinhaAba[]>();
  for (const l of aba) {
    if (notaDaMarca(l.detalhes) || vazio(l.pedido)) continue;
    const k = normPedido(l.pedido);
    if (!daEquipe.has(k)) daEquipe.set(k, []);
    daEquipe.get(k)!.push(l);
  }
  const usadas = new Set<LinhaAba>();

  for (const n of notas) {
    const proprias = doRobo.get(String(n.numero));
    if (proprias) {
      // o motivo pode chegar depois (a Dafiti publica o relatório 2x por semana): completa se ainda estiver vazio
      for (const l of proprias) {
        if (vazio(l.motivo) && n.motivo) plano.preencher.push({ mes: l.mes, linha: l.linha, pedido: l.pedido, nota: n.numero, campos: { motivo: n.motivo } });
      }
      plano.jaLancadas.push({ nota: n.numero, pedido: n.pedido, onde: "gravada pelo robô" });
      continue;
    }
    const chaves = [...new Set(n.aliases.map(normPedido).filter(Boolean))];
    const mes = n.data.slice(0, 7);
    // A virada de mês copia para a planilha nova os lançamentos do mês novo que estavam na velha, e a linha fica
    // nas DUAS abas (ex.: set/2026, o mesmo pedido em setembro e em outubro). Completa a do mês da nota, para o
    // valor da NF cair na soma do mês certo; a de outro mês só serve se não houver a do mês.
    const todas = chaves.flatMap((k) => daEquipe.get(k) ?? []).filter((l) => !usadas.has(l));
    const doMes = todas.filter((l) => l.mes === mes);
    const candidatas = doMes.length ? doMes : todas;
    if (!candidatas.length) {
      for (const item of n.itens) plano.novas.push({ mes, nota: n.numero, campos: camposNovos(n, item) });
      continue;
    }
    // pareia item ↔ linha da equipe: primeiro pelo SKU exato, depois por sobra (1 para 1)
    const livres = [...candidatas];
    const pares: [ItemNota, LinhaAba | undefined][] = n.itens.map((item) => {
      const i = livres.findIndex((l) => normSku(l.sku) === normSku(item.sku));
      return [item, i >= 0 ? livres.splice(i, 1)[0] : undefined];
    });
    const semPar = pares.filter(([, l]) => !l);
    // sobra: a equipe escreve o SKU do jeito dela ("1141", "CJ2 PTO"); se sobrou o mesmo número de linhas e itens, casa na ordem
    if (semPar.length && semPar.length <= livres.length) semPar.forEach((p) => (p[1] = livres.shift()));
    const equipeJaPosValor = pares.some(([, l]) => l && !vazio(l.valorNF));
    for (const [item, l] of pares) {
      if (l) {
        usadas.add(l);
        const campos = camposVazios(l, n, item, equipeJaPosValor);
        if (Object.keys(campos).length) plano.preencher.push({ mes: l.mes, linha: l.linha, pedido: l.pedido, nota: n.numero, campos });
        plano.jaLancadas.push({ nota: n.numero, pedido: n.pedido, onde: `${l.mes} linha ${l.linha}` });
      } else {
        plano.novas.push({ mes, nota: n.numero, campos: camposNovos(n, item) });
      }
    }
  }
  return plano;
}

/** Meses que o robô precisa ler: o de cada nota e o anterior (a equipe às vezes lança na planilha do mês velho). */
export function mesesParaLer(notas: { data: string }[]): string[] {
  const s = new Set<string>();
  for (const n of notas) {
    const [a, m] = n.data.split("-").map(Number);
    s.add(n.data.slice(0, 7));
    s.add(m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`);
  }
  return [...s].sort();
}
