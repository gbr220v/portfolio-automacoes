// Base única das vendas (SQLite, embutido no bun). Arquivo em precificacao/dados/precificacao.db.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { diaBrasilia, type ItemVendido } from "./tipos.ts";

const PASTA = join(import.meta.dir, "dados");
mkdirSync(PASTA, { recursive: true });
export const db = new Database(process.env.PRECIFICACAO_DB ?? join(PASTA, "precificacao.db"));
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA busy_timeout = 15000"); // mais de um coletor gravando ao mesmo tempo espera a vez

db.exec(`CREATE TABLE IF NOT EXISTS itens (
  canal TEXT NOT NULL, conta TEXT NOT NULL, pedido TEXT NOT NULL, linha TEXT NOT NULL,
  modalidade TEXT NOT NULL, data TEXT NOT NULL, dia TEXT NOT NULL, status TEXT NOT NULL, status_canal TEXT NOT NULL,
  sku TEXT NOT NULL, titulo TEXT NOT NULL, anuncio TEXT NOT NULL, quantidade INTEGER NOT NULL,
  bruto REAL NOT NULL, desconto_loja REAL NOT NULL, comissao REAL NOT NULL, tarifa REAL NOT NULL, frete REAL NOT NULL,
  outras REAL NOT NULL, repasse REAL NOT NULL, liquidado INTEGER NOT NULL, detalhe TEXT NOT NULL,
  atualizado TEXT NOT NULL,
  PRIMARY KEY (canal, conta, pedido, linha)
)`);
db.exec("CREATE INDEX IF NOT EXISTS itens_dia ON itens (dia)");

const upsert = db.prepare(`INSERT INTO itens VALUES (
  $canal, $conta, $pedido, $linha, $modalidade, $data, $dia, $status, $statusCanal, $sku, $titulo, $anuncio, $quantidade,
  $bruto, $descontoLoja, $comissao, $tarifa, $frete, $outras, $repasse, $liquidado, $detalhe, $atualizado)
  ON CONFLICT (canal, conta, pedido, linha) DO UPDATE SET
  modalidade=excluded.modalidade, data=excluded.data, dia=excluded.dia, status=excluded.status,
  status_canal=excluded.status_canal, sku=excluded.sku, titulo=excluded.titulo, anuncio=excluded.anuncio,
  quantidade=excluded.quantidade, bruto=excluded.bruto, desconto_loja=excluded.desconto_loja,
  comissao=excluded.comissao, tarifa=excluded.tarifa, frete=excluded.frete, outras=excluded.outras,
  repasse=excluded.repasse, liquidado=excluded.liquidado, detalhe=excluded.detalhe, atualizado=excluded.atualizado`);

export const gravar = db.transaction((itens: ItemVendido[]) => {
  const agora = new Date().toISOString();
  for (const i of itens)
    upsert.run({
      $canal: i.canal, $conta: i.conta, $pedido: i.pedido, $linha: i.linha, $modalidade: i.modalidade, $data: i.data,
      $dia: diaBrasilia(i.data), $status: i.status, $statusCanal: i.statusCanal, $sku: i.sku, $titulo: i.titulo,
      $anuncio: i.anuncio, $quantidade: i.quantidade, $bruto: i.bruto, $descontoLoja: i.descontoLoja,
      $comissao: i.comissao, $tarifa: i.tarifa, $frete: i.frete, $outras: i.outras, $repasse: i.repasse,
      $liquidado: i.liquidado ? 1 : 0, $detalhe: JSON.stringify(i.detalhe), $atualizado: agora,
    });
  return itens.length;
});
