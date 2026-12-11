// banco.ts — conversas, mensagens, login e o que o painel enviou (SQLite em src/painel/dados/painel.db, fora do Git).
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Conversa, Msg } from "./regras.ts";

const DADOS = join(import.meta.dir, "dados");
mkdirSync(DADOS, { recursive: true });
export const db = new Database(join(DADOS, process.env.PAINEL_BANCO ?? "painel.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
db.exec(`
CREATE TABLE IF NOT EXISTS conversas (
  id TEXT PRIMARY KEY, canal TEXT NOT NULL, conta TEXT NOT NULL, tipo TEXT NOT NULL,
  cliente TEXT NOT NULL, cliente_id TEXT NOT NULL, pedido TEXT, anuncio TEXT, anuncio_id TEXT,
  ultima_em INTEGER NOT NULL, esperando_desde INTEGER, pode_responder INTEGER NOT NULL, bloqueio TEXT, limite INTEGER NOT NULL,
  alvo TEXT NOT NULL, conferida_em INTEGER NOT NULL, versao INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conversas_ultima ON conversas (ultima_em);
CREATE TABLE IF NOT EXISTS mensagens (
  id TEXT NOT NULL, conversa_id TEXT NOT NULL, de TEXT NOT NULL, tipo TEXT NOT NULL, texto TEXT NOT NULL, url TEXT, em INTEGER NOT NULL,
  pergunta TEXT, PRIMARY KEY (conversa_id, id)
);
CREATE INDEX IF NOT EXISTS mensagens_conversa ON mensagens (conversa_id, em);
CREATE TABLE IF NOT EXISTS cache (chave TEXT PRIMARY KEY, valor TEXT NOT NULL, em INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS envios (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chave TEXT UNIQUE, conversa_id TEXT NOT NULL, texto TEXT NOT NULL, em INTEGER NOT NULL,
  ok INTEGER NOT NULL, resposta TEXT
);
CREATE TABLE IF NOT EXISTS usuarios (usuario TEXT PRIMARY KEY, nome TEXT NOT NULL, hash TEXT NOT NULL, criado TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessoes (token TEXT PRIMARY KEY, usuario TEXT NOT NULL, expira INTEGER NOT NULL);
`);
// 02/12/2026: conversa do cliente com o assistente da Shopee (dentro do bundle_message): aparece, mas não conta na espera
if (!(db.query("PRAGMA table_info(mensagens)").all() as any[]).some((c) => c.name === "assistente"))
  db.exec("ALTER TABLE mensagens ADD COLUMN assistente INTEGER");

// ───────────── versão: a tela pergunta "mudou algo desde a versão N?" ─────────────
let versao = (db.query("SELECT MAX(versao) AS v FROM conversas").get() as any)?.v ?? 0;
export const versaoAtual = () => versao;

type Linha = Omit<Conversa, "alvo" | "podeResponder"> & { alvo: string; podeResponder: number; conferidaEm: number; versao: number };
const deLinha = (r: any): Conversa & { conferidaEm: number; versao: number } => ({
  id: r.id, canal: r.canal, conta: r.conta, tipo: r.tipo, cliente: r.cliente, clienteId: r.cliente_id,
  pedido: r.pedido ?? undefined, anuncio: r.anuncio ?? undefined, anuncioId: r.anuncio_id ?? undefined,
  ultimaEm: r.ultima_em, esperandoDesde: r.esperando_desde, podeResponder: !!r.pode_responder, bloqueio: r.bloqueio ?? undefined,
  limite: r.limite, alvo: JSON.parse(r.alvo), conferidaEm: r.conferida_em, versao: r.versao,
});

export function conversa(id: string) {
  const r = db.query("SELECT * FROM conversas WHERE id = ?").get(id);
  return r ? deLinha(r) : null;
}

/** Conversas com movimento nos últimos `dias` + as que têm cliente esperando (de qualquer idade). */
export function conversasRecentes(dias = 7) {
  return (db.query("SELECT * FROM conversas WHERE ultima_em > ? OR esperando_desde IS NOT NULL ORDER BY ultima_em DESC")
    .all(Date.now() - dias * 864e5) as any[]).map(deLinha);
}

export function mensagens(conversaId: string): Msg[] {
  return (db.query("SELECT * FROM mensagens WHERE conversa_id = ? ORDER BY em, rowid").all(conversaId) as any[])
    .map((r) => ({ id: r.id, de: r.de, tipo: r.tipo, texto: r.texto, url: r.url ?? undefined, em: r.em, pergunta: r.pergunta ?? undefined,
      ...(r.assistente ? { assistente: true } : {}) }));
}

export const ultimaMensagem = (conversaId: string) =>
  db.query("SELECT de, tipo, texto FROM mensagens WHERE conversa_id = ? AND de != 'sistema' ORDER BY em DESC, rowid DESC LIMIT 1").get(conversaId) as
    { de: string; tipo: string; texto: string } | null;

/** Grava a conversa e os balões. Só sobe a versão (e a tela redesenha) se algo mudou de verdade. */
export function gravar(c: Conversa, msgs: Msg[]) {
  const antes = db.query("SELECT * FROM conversas WHERE id = ?").get(c.id) as any;
  const nMsgs = (db.query("SELECT COUNT(*) AS n FROM mensagens WHERE conversa_id = ?").get(c.id) as any).n;
  const ins = db.prepare(`INSERT INTO mensagens (id, conversa_id, de, tipo, texto, url, em, pergunta, assistente) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (conversa_id, id) DO UPDATE SET de = excluded.de, tipo = excluded.tipo, texto = excluded.texto, url = excluded.url, em = excluded.em,
      assistente = excluded.assistente`);
  const novo: Linha = {
    ...c, alvo: JSON.stringify(c.alvo), podeResponder: c.podeResponder ? 1 : 0, conferidaEm: Date.now(), versao: antes?.versao ?? 0,
  };
  db.transaction(() => {
    for (const m of msgs) ins.run(m.id, c.id, m.de, m.tipo, m.texto, m.url ?? null, m.em, m.pergunta ?? null, m.assistente ? 1 : null);
  })();
  const nDepois = (db.query("SELECT COUNT(*) AS n FROM mensagens WHERE conversa_id = ?").get(c.id) as any).n;
  const mudou = !antes || nDepois !== nMsgs || antes.esperando_desde !== c.esperandoDesde || antes.ultima_em !== c.ultimaEm ||
    antes.pode_responder !== novo.podeResponder || (antes.bloqueio ?? undefined) !== c.bloqueio || antes.pedido !== (c.pedido ?? null) ||
    antes.cliente !== c.cliente || antes.anuncio !== (c.anuncio ?? null) || antes.alvo !== novo.alvo;
  if (mudou) novo.versao = ++versao;
  db.run(`INSERT INTO conversas (id, canal, conta, tipo, cliente, cliente_id, pedido, anuncio, anuncio_id, ultima_em, esperando_desde,
      pode_responder, bloqueio, limite, alvo, conferida_em, versao) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET cliente = excluded.cliente, cliente_id = excluded.cliente_id, pedido = excluded.pedido,
      anuncio = excluded.anuncio, anuncio_id = excluded.anuncio_id, ultima_em = excluded.ultima_em, esperando_desde = excluded.esperando_desde,
      pode_responder = excluded.pode_responder, bloqueio = excluded.bloqueio, limite = excluded.limite, alvo = excluded.alvo,
      conferida_em = excluded.conferida_em, versao = excluded.versao`,
    [c.id, c.canal, c.conta, c.tipo, c.cliente, c.clienteId, c.pedido ?? null, c.anuncio ?? null, c.anuncioId ?? null, c.ultimaEm,
      c.esperandoDesde, novo.podeResponder, c.bloqueio ?? null, c.limite, novo.alvo, novo.conferidaEm, novo.versao]);
  return mudou;
}

/** Só marca que a conversa foi conferida agora (nada mudou). */
export const conferida = (id: string) => db.run("UPDATE conversas SET conferida_em = ? WHERE id = ?", [Date.now(), id]);
/** Conversa que mudou por fora (ex.: status das contas): a tela redesenha. */
export const subirVersao = () => ++versao;

// ───────────── cache simples (nome de comprador, título de anúncio, pedidos da Shopee) ─────────────
export function lerCache<T>(chave: string, validadeMin = Infinity): T | undefined {
  const r = db.query("SELECT valor, em FROM cache WHERE chave = ?").get(chave) as any;
  if (!r || Date.now() - r.em > validadeMin * 60_000) return undefined;
  return JSON.parse(r.valor);
}
export const gravarCache = (chave: string, valor: unknown) =>
  db.run("INSERT INTO cache VALUES (?, ?, ?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor, em = excluded.em", [chave, JSON.stringify(valor), Date.now()]);

// ───────────── envios (a chave evita mandar duas vezes se a tela repetir o clique) ─────────────
export const envioPorChave = (chave: string) => db.query("SELECT * FROM envios WHERE chave = ?").get(chave) as any;
export const registrarEnvio = (chave: string, conversaId: string, texto: string, ok: boolean, resposta: string) =>
  db.run("INSERT INTO envios (chave, conversa_id, texto, em, ok, resposta) VALUES (?, ?, ?, ?, ?, ?)", [chave, conversaId, texto, Date.now(), ok ? 1 : 0, resposta]);
