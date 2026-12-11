// Usuários do painel (login com senha; a senha fica só como hash argon2 na base).
//
//   bun usuarios.ts criar analista "Analista"      pede a senha no terminal
//   bun usuarios.ts senha analista              troca a senha
//   bun usuarios.ts apagar analista
//   bun usuarios.ts listar
import { db } from "./base.ts";

db.exec("CREATE TABLE IF NOT EXISTS usuarios (usuario TEXT PRIMARY KEY, nome TEXT NOT NULL, hash TEXT NOT NULL, criado TEXT NOT NULL)");
db.exec("CREATE TABLE IF NOT EXISTS sessoes (token TEXT PRIMARY KEY, usuario TEXT NOT NULL, expira INTEGER NOT NULL)");

export async function conferirSenha(usuario: string, senha: string): Promise<{ usuario: string; nome: string } | null> {
  const u = db.query("SELECT usuario, nome, hash FROM usuarios WHERE usuario = ?").get(usuario.toLowerCase()) as any;
  if (!u) { await Bun.password.hash(senha); return null; } // mesmo tempo de resposta com ou sem usuário
  return (await Bun.password.verify(senha, u.hash)) ? { usuario: u.usuario, nome: u.nome } : null;
}

const DIAS = 7;
export function abrirSessao(usuario: string): string {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  db.run("DELETE FROM sessoes WHERE expira < ?", [Date.now()]);
  db.run("INSERT INTO sessoes VALUES (?, ?, ?)", [token, usuario, Date.now() + DIAS * 864e5]);
  return token;
}
export const fecharSessao = (token: string) => db.run("DELETE FROM sessoes WHERE token = ?", [token]);
export function usuarioDaSessao(token: string | undefined): { usuario: string; nome: string } | null {
  if (!token) return null;
  return db.query("SELECT u.usuario, u.nome FROM sessoes s JOIN usuarios u ON u.usuario = s.usuario WHERE s.token = ? AND s.expira > ?").get(token, Date.now()) as any;
}

if (import.meta.main) {
  const [acao, usuario, nome] = Bun.argv.slice(2);
  const pedirSenha = () => {
    const s = prompt("Senha (mínimo 10 caracteres):") ?? "";
    if (s.length < 10) throw new Error("Senha curta: use pelo menos 10 caracteres.");
    return s;
  };
  if (acao === "listar") console.log(db.query("SELECT usuario, nome, criado FROM usuarios").all());
  else if (acao === "criar" && usuario) {
    db.run("INSERT INTO usuarios VALUES (?, ?, ?, ?)", [usuario.toLowerCase(), nome ?? usuario, await Bun.password.hash(pedirSenha()), new Date().toISOString()]);
    console.log(`usuário ${usuario} criado`);
  } else if (acao === "senha" && usuario) {
    db.run("UPDATE usuarios SET hash = ? WHERE usuario = ?", [await Bun.password.hash(pedirSenha()), usuario.toLowerCase()]);
    db.run("DELETE FROM sessoes WHERE usuario = ?", [usuario.toLowerCase()]);
    console.log(`senha de ${usuario} trocada (sessões abertas encerradas)`);
  } else if (acao === "apagar" && usuario) {
    db.run("DELETE FROM sessoes WHERE usuario = ?", [usuario.toLowerCase()]);
    db.run("DELETE FROM usuarios WHERE usuario = ?", [usuario.toLowerCase()]);
    console.log(`usuário ${usuario} apagado`);
  } else console.log("Uso: bun usuarios.ts criar|senha|apagar|listar <usuario> [nome]");
}
