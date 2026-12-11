// Margem de cada venda: repasse do canal − custo do par − imposto − ADS rateado.
//
//   custo   = coluna CUSTO (MASCULINO) / VALOR CUSTO (FEMININO) da planilha de estoque, pela linha do SKU; ou o custo
//             lançado à mão na tela Custos (por começo de SKU, ex.: "2001-FX"), que vale mais que a planilha
//   imposto = parâmetro imposto_pct ("alíquota média", editável na tela Parâmetros) sobre o bruto da venda
//   ADS     = gasto do mês do anúncio ÷ unidades pagas do anúncio no mês (ML, pela API); gasto do mês da conta sem
//             anúncio (Dafiti, lançado na tela) ÷ bruto pago da conta no mês. Anúncio com gasto e sem venda no mês
//             não cai em venda nenhuma: aparece à parte como "ADS sem venda".
import { db } from "./base.ts";
import { r2 } from "./tipos.ts";
import { linhaDaPlanilha } from "./tabela-precos/motor.ts";
import { converterSku } from "./tabela-precos/mapa.ts";

db.exec(`CREATE TABLE IF NOT EXISTS custos (
  chave TEXT PRIMARY KEY, custo REAL NOT NULL, nome TEXT NOT NULL, origem TEXT NOT NULL, atualizado TEXT NOT NULL)`);
db.exec(`CREATE TABLE IF NOT EXISTS ads_gasto (
  canal TEXT NOT NULL, conta TEXT NOT NULL, mes TEXT NOT NULL, anuncio TEXT NOT NULL, custo REAL NOT NULL,
  atualizado TEXT NOT NULL, PRIMARY KEY (canal, conta, mes, anuncio))`);
db.exec("CREATE TABLE IF NOT EXISTS parametros (chave TEXT PRIMARY KEY, valor TEXT NOT NULL, atualizado TEXT NOT NULL)");
db.run("INSERT OR IGNORE INTO parametros VALUES ('imposto_pct', '10', ?)", [new Date().toISOString()]);

export const parametro = (chave: string) => (db.query("SELECT valor FROM parametros WHERE chave = ?").get(chave) as any)?.valor as string | undefined;
export const gravarParametro = (chave: string, valor: string) =>
  db.run("INSERT INTO parametros VALUES (?, ?, ?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor, atualizado = excluded.atualizado", [chave, valor, new Date().toISOString()]);

const norm = (s: string) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Custos da planilha de estoque (valores das abas MASCULINO/FEMININO, como o Web App devolve). Chave = "REF|COR",
 *  a mesma do precos.json (precos.py). Devolve quantas linhas gravou. */
export function gravarCustosDaPlanilha(abas: Record<string, { valores: any[][] }>): number {
  const agora = new Date().toISOString();
  const ins = db.prepare("INSERT INTO custos VALUES (?, ?, ?, 'planilha', ?) ON CONFLICT (chave) DO UPDATE SET custo = excluded.custo, nome = excluded.nome, atualizado = excluded.atualizado WHERE custos.origem = 'planilha'");
  let n = 0;
  db.transaction(() => {
    const vistos = new Set<string>();
    for (const [aba, { valores }] of Object.entries(abas)) {
      const cab = valores[1] ?? [];
      const col = cab.findIndex((h: any) => ["CUSTO", "VALORCUSTO"].includes(norm(h)));
      if (col < 0) throw new Error(`${aba}: coluna CUSTO/VALOR CUSTO não achada na linha 2`);
      for (const linha of valores.slice(2)) {
        const modelo = linha[0], custo = linha[col];
        if (typeof modelo !== "string" || typeof custo !== "number" || custo <= 0) continue;
        const m = modelo.trim().match(/^\s*([A-Z]?\d+)\s*-?\s*(.*)/);
        if (!m) continue;
        const chave = `${m[1]}|${norm(m[2])}`;
        if (vistos.has(chave)) continue; // igual ao precos.py: vale a 1ª linha
        vistos.add(chave);
        ins.run(chave, custo, `${aba}: ${modelo.trim()}`, agora);
        n++;
      }
    }
  })();
  return n;
}

export const gravarCustoManual = (prefixo: string, custo: number, nome: string) =>
  db.run("INSERT INTO custos VALUES (?, ?, ?, 'manual', ?) ON CONFLICT (chave) DO UPDATE SET custo = excluded.custo, nome = excluded.nome, origem = 'manual', atualizado = excluded.atualizado",
    [`SKU:${prefixo.toUpperCase()}`, custo, nome, new Date().toISOString()]);
export const apagarCustoManual = (prefixo: string) => db.run("DELETE FROM custos WHERE chave = ? AND origem = 'manual'", [`SKU:${prefixo.toUpperCase()}`]);

/** Custo de 1 unidade do SKU: o manual de prefixo mais longo, senão o da linha da planilha. */
export function custoDoSku(sku: string): { custo: number; de: string } | null {
  const s = converterSku(sku).toUpperCase();
  const manuais = db.query("SELECT chave, custo FROM custos WHERE origem = 'manual'").all() as { chave: string; custo: number }[];
  const man = manuais.filter((m) => s.startsWith(m.chave.slice(4))).sort((a, b) => b.chave.length - a.chave.length)[0];
  if (man) return { custo: man.custo, de: `manual ${man.chave.slice(4)}` };
  const linha = s ? linhaDaPlanilha(s) : null;
  const c = linha && (db.query("SELECT custo FROM custos WHERE chave = ?").get(linha) as any);
  return c ? { custo: c.custo, de: `planilha ${linha}` } : null;
}

export interface Filtro { de: string; ate: string; canal?: string; conta?: string }

export interface LinhaMargem {
  canal: string; conta: string; modalidade: string; pedido: string; dia: string; status: string; sku: string; titulo: string;
  anuncio: string; quantidade: number; bruto: number; taxas: number; descontoLoja: number; comissao: number; tarifa: number;
  frete: number; outras: number; repasse: number; liquidado: boolean;
  custo: number | null; imposto: number; ads: number; margem: number | null;
}

/** Linhas do período com custo, imposto, ADS e margem. Só vendas pagas entram nas somas do painel. */
export function linhasComMargem(f: Filtro): LinhaMargem[] {
  const imp = Number(parametro("imposto_pct") ?? 10) / 100;
  const onde = ["dia BETWEEN $de AND $ate"], args: Record<string, string> = { $de: f.de, $ate: f.ate };
  if (f.canal) { onde.push("canal = $canal"); args.$canal = f.canal; }
  if (f.conta) { onde.push("conta = $conta"); args.$conta = f.conta; }
  const linhas = db.query(`SELECT * FROM itens WHERE ${onde.join(" AND ")} ORDER BY dia, canal, conta, pedido`).all(args) as any[];

  // ADS por unidade do anúncio no mês e por real da conta no mês (rateio sobre TODO o mês, não só o período filtrado)
  const meses = [...new Set(linhas.map((l) => l.dia.slice(0, 7)))];
  const porUnidade = new Map<string, number>(), porReal = new Map<string, number>();
  for (const mes of meses) {
    for (const g of db.query(`SELECT a.canal, a.conta, a.anuncio, a.custo, SUM(i.quantidade) un FROM ads_gasto a
        JOIN itens i ON i.canal = a.canal AND i.conta = a.conta AND i.anuncio = a.anuncio AND substr(i.dia,1,7) = a.mes AND i.status = 'pago'
        WHERE a.mes = ? AND a.anuncio <> '' GROUP BY a.canal, a.conta, a.anuncio`).all(mes) as any[])
      porUnidade.set(`${g.canal}|${g.conta}|${g.anuncio}|${mes}`, g.custo / g.un);
    for (const g of db.query(`SELECT a.canal, a.conta, a.custo, (SELECT SUM(bruto) FROM itens i WHERE i.canal = a.canal AND i.conta = a.conta
        AND substr(i.dia,1,7) = a.mes AND i.status = 'pago') b FROM ads_gasto a WHERE a.mes = ? AND a.anuncio = ''`).all(mes) as any[])
      if (g.b) porReal.set(`${g.canal}|${g.conta}|${mes}`, g.custo / g.b);
  }

  const cache = new Map<string, ReturnType<typeof custoDoSku>>();
  return linhas.map((l) => {
    if (!cache.has(l.sku)) cache.set(l.sku, custoDoSku(l.sku));
    const c = cache.get(l.sku);
    const pago = l.status === "pago";
    const mes = l.dia.slice(0, 7);
    const ads = pago ? r2((porUnidade.get(`${l.canal}|${l.conta}|${l.anuncio}|${mes}`) ?? 0) * l.quantidade + (porReal.get(`${l.canal}|${l.conta}|${mes}`) ?? 0) * l.bruto) : 0;
    const custo = c ? r2(c.custo * l.quantidade) : null;
    const imposto = pago ? r2(l.bruto * imp) : 0;
    return {
      canal: l.canal, conta: l.conta, modalidade: l.modalidade, pedido: l.pedido, dia: l.dia, status: l.status, sku: l.sku,
      titulo: l.titulo, anuncio: l.anuncio, quantidade: l.quantidade, bruto: l.bruto,
      taxas: r2(l.desconto_loja + l.comissao + l.tarifa + l.frete + l.outras), descontoLoja: l.desconto_loja,
      comissao: l.comissao, tarifa: l.tarifa, frete: l.frete, outras: l.outras, repasse: l.repasse, liquidado: !!l.liquidado,
      custo, imposto, ads, margem: pago && custo !== null ? r2(l.repasse - custo - imposto - ads) : null,
    };
  });
}

/** Gasto de ADS de anúncios que não tiveram venda paga no mês (não entra em venda nenhuma). */
export function adsSemVenda(f: Filtro): { canal: string; conta: string; anuncio: string; mes: string; custo: number }[] {
  return db.query(`SELECT a.canal, a.conta, a.anuncio, a.mes, a.custo FROM ads_gasto a
    WHERE a.anuncio <> '' AND a.mes BETWEEN substr($de,1,7) AND substr($ate,1,7)
      AND ($canal = '' OR a.canal = $canal) AND ($conta = '' OR a.conta = $conta) AND a.custo > 0
      AND NOT EXISTS (SELECT 1 FROM itens i WHERE i.canal = a.canal AND i.conta = a.conta AND i.anuncio = a.anuncio
        AND substr(i.dia,1,7) = a.mes AND i.status = 'pago')
    ORDER BY a.custo DESC`).all({ $de: f.de, $ate: f.ate, $canal: f.canal ?? "", $conta: f.conta ?? "" }) as any[];
}

export const gravarAds = db.transaction((linhas: { canal: string; conta: string; mes: string; anuncio: string; custo: number }[]) => {
  const agora = new Date().toISOString();
  const ins = db.prepare("INSERT INTO ads_gasto VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (canal, conta, mes, anuncio) DO UPDATE SET custo = excluded.custo, atualizado = excluded.atualizado");
  for (const l of linhas) ins.run(l.canal, l.conta, l.mes, l.anuncio, r2(l.custo), agora);
  return linhas.length;
});
