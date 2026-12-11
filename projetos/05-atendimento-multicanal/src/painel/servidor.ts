// servidor.ts — painel de conversas estilo WhatsApp (pedido do dono, 01/12/2026): lê ML (A, B), Shopee (A, B, C) e
// Magalu (A, C) a cada 30 s e responde direto no marketplace. Um login só para a equipe; a senha vem da variável de
// ambiente PAINEL_SENHA (trocar a senha = trocar a variável; as sessões abertas continuam até sair).
//
//   PAINEL_SENHA=... bun servidor.ts     sobe em http://127.0.0.1:8790 e já começa a ler os canais
//   PAINEL_ENVIO=todos bun servidor.ts   com o envio ligado (ou a lista: pergunta,posvenda,chat)
//   PAINEL_COLETA=0                      só a tela, sem ler os canais (para mexer no visual)
//   PAINEL_SEGURO=1                      cookie só por HTTPS (na VPS, atrás do endereço com cadeado)
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ml from "../../../../compartilhado/canais/mercadolivre.ts";
import * as banco from "./banco.ts";
import { CONTAS_ML, envioLigado, enviar, rodada, situacao } from "./canais.ts";
import { EMPRESA, NOME_CANAL } from "./regras.ts";

const PORTA = Number(process.env.PAINEL_PORTA ?? 8790);
const HOST = process.env.PAINEL_HOST ?? "127.0.0.1";
const SEGURO = process.env.PAINEL_SEGURO === "1";
const COLETA_S = Number(process.env.PAINEL_COLETA_S ?? 30);
const PUBLICO = join(import.meta.dir, "publico");
// muda quando a tela muda: a página aberta compara e se recarrega sozinha (01/12/2026: a tela antiga mostrava "undefined" no SAC)
const VERSAO_TELA = createHash("sha1").update(["app.js", "app.css", "index.html"].map((f) => readFileSync(join(PUBLICO, f), "utf8")).join("|")).digest("hex").slice(0, 10);
const SESSAO_DIAS = 30;

// ───────────── login ─────────────
const sha = (s: string) => createHash("sha256").update(s).digest();
function senhaCerta(tentativa: string): boolean {
  const senha = process.env.PAINEL_SENHA;
  return !!senha && timingSafeEqual(sha(tentativa), sha(senha));
}
const tentativas = new Map<string, { n: number; desde: number }>(); // por IP: 10 erros em 15 min trava
function travado(ip: string) {
  const t = tentativas.get(ip);
  if (!t || Date.now() - t.desde > 15 * 60_000) return false;
  return t.n >= 10;
}
function errou(ip: string) {
  const t = tentativas.get(ip);
  if (!t || Date.now() - t.desde > 15 * 60_000) tentativas.set(ip, { n: 1, desde: Date.now() });
  else t.n++;
}
function abrirSessao(): string {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  banco.db.run("DELETE FROM sessoes WHERE expira < ?", [Date.now()]);
  banco.db.run("INSERT INTO sessoes VALUES (?, ?, ?)", [token, "equipe", Date.now() + SESSAO_DIAS * 864e5]);
  return token;
}
const sessaoValida = (token?: string) => !!token && !!banco.db.query("SELECT 1 FROM sessoes WHERE token = ? AND expira > ?").get(token, Date.now());
const cookie = (req: Request, nome: string) => req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${nome}=`))?.slice(nome.length + 1);

// ───────────── respostas ─────────────
const SEGURANCA = {
  "content-security-policy": "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  // same-origin: os links e fotos de fora não recebem o endereço do painel, e o login continua mandando a origem certa
  // (com no-referrer o navegador manda "Origin: null" no formulário e o login era recusado)
  "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "x-frame-options": "DENY",
  // no endereço com cadeado, o navegador passa a usar sempre HTTPS (só neste nome, sem os outros do domínio)
  ...(SEGURO ? { "strict-transport-security": `max-age=${365 * 86400}` } : {}),
};
const json = (dados: unknown, status = 200) => new Response(JSON.stringify(dados), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SEGURANCA } });
const ir = (para: string, setCookie?: string) => new Response(null, { status: 303, headers: { location: para, ...(setCookie ? { "set-cookie": setCookie } : {}), ...SEGURANCA } });
const arquivo = (nome: string, tipo: string) => new Response(Bun.file(join(PUBLICO, nome)), { headers: { "content-type": tipo, "cache-control": "no-cache", ...SEGURANCA } });

/** Conversa pedida no link (?c=ID, o botão do aviso no Telegram): passa pelo login e abre direto nela. */
const conversaDoLink = (url: URL) => {
  const c = url.searchParams.get("c") ?? "";
  return /^(?:ML|SP|MG)-[A-Z0-9]{1,6}-[\w-]{1,100}$/.test(c) ? c : "";
};
const comConversa = (caminho: string, c: string) => (c ? `${caminho}?c=${encodeURIComponent(c)}` : caminho);

function paginaLogin(erro = "", c = "") {
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Conversas · Entrar</title><link rel="stylesheet" href="/app.css"><link rel="icon" href="/icone.svg"></head>
<body class="tela-login"><form method="post" action="${comConversa("/login", c)}" class="caixa-login">
<img src="/icone.svg" alt="" width="56" height="56"><h1>Conversas dos clientes</h1><p>Mercado Livre, Shopee e Magalu · Loja A</p>
<label for="senha">Senha da equipe</label><input id="senha" name="senha" type="password" autocomplete="current-password" required autofocus>
${erro ? `<p class="erro">${erro}</p>` : ""}<button type="submit">Entrar</button></form></body></html>`;
  return new Response(html, { status: erro ? 401 : 200, headers: { "content-type": "text/html; charset=utf-8", ...SEGURANCA } });
}

// ───────────── dados para a tela ─────────────
function estado() {
  const conversas = banco.conversasRecentes().map((c) => {
    const u = banco.ultimaMensagem(c.id);
    return {
      id: c.id, canal: c.canal, conta: c.conta, tipo: c.tipo, cliente: c.cliente, pedido: c.pedido, anuncio: c.anuncio,
      ultimaEm: c.ultimaEm, esperandoDesde: c.esperandoDesde, podeResponder: c.podeResponder, versao: c.versao,
      ultima: u ? { de: u.de, texto: u.tipo === "foto" ? "📷 Foto" : u.tipo === "anexo" ? "📎 Anexo" : u.texto.slice(0, 140) } : null,
    };
  });
  const contas = Object.entries(situacao).map(([rotulo, s]) => ({ rotulo, ok: s.ok, em: s.em, desde: s.desde, erro: s.ok ? undefined : s.erro }));
  return { versao: banco.versaoAtual(), agora: Date.now(), conversas, contas, tela: VERSAO_TELA };
}

function detalhe(id: string) {
  const c = banco.conversa(id);
  if (!c) return null;
  const pendente = c.tipo === "pergunta" ? c.alvo.pendentes?.[0] : undefined;
  return {
    conversa: {
      id: c.id, canal: c.canal, nomeCanal: NOME_CANAL[c.canal], conta: c.conta, empresa: EMPRESA[c.conta] ?? c.conta, tipo: c.tipo,
      cliente: c.cliente, pedido: c.pedido, outrosPedidos: c.alvo.outrosPedidos ?? 0, anuncio: c.anuncio, anuncioId: c.anuncioId,
      esperandoDesde: c.esperandoDesde, podeResponder: c.podeResponder, bloqueio: c.bloqueio, limite: c.limite, versao: c.versao,
      envioLigado: envioLigado(c.tipo, c.canal), respondendo: pendente,
      maisPerguntas: c.tipo === "pergunta" ? Math.max(0, (c.alvo.pendentes?.length ?? 0) - 1) : 0,
      assunto: c.alvo.assunto, destino: c.tipo === "sac" ? c.alvo.destino : undefined, // SAC da Magalu: tipo, protocolo, prazo e a quem vai a resposta
    },
    mensagens: banco.mensagens(id),
  };
}

/** Anexo do ML: o arquivo só sai com o token da conta, então passa por aqui. */
async function anexoML(conta: string, arquivoML: string) {
  if (!CONTAS_ML.includes(conta) || !/^[\w.\-]+$/.test(arquivoML)) return new Response("não encontrado", { status: 404 });
  const con = await ml.conectar(conta);
  const r = await fetch(`${ml.API}/messages/attachments/${arquivoML}?tag=post_sale&site_id=MLB`, { headers: { authorization: `Bearer ${con.token.access_token}` } });
  if (!r.ok) return new Response("anexo indisponível", { status: 404 });
  return new Response(r.body, { headers: { "content-type": r.headers.get("content-type") ?? "application/octet-stream", "cache-control": "private, max-age=86400", ...SEGURANCA } });
}

// conversa com resposta saindo agora: o login é um só, então duas pessoas podem responder o mesmo cliente ao mesmo tempo
const saindo = new Set<string>();

async function apiEnviar(req: Request) {
  const corpo: any = await req.json().catch(() => ({}));
  const texto = String(corpo.texto ?? "").replace(/\r\n/g, "\n").trim();
  const chave = String(corpo.chave ?? "");
  const c = banco.conversa(String(corpo.id ?? ""));
  if (!c) return json({ ok: false, erro: "Conversa não encontrada." }, 404);
  if (!texto) return json({ ok: false, erro: "Escreva a resposta." }, 400);
  if (!/^[\w-]{8,64}$/.test(chave)) return json({ ok: false, erro: "Pedido inválido: recarregue a página." }, 400);
  const ja = banco.envioPorChave(chave);
  if (ja?.ok) return json({ ok: true, repetido: true }); // clique repetido: já foi
  if (ja) banco.db.run("DELETE FROM envios WHERE chave = ?", [chave]); // tentativa anterior falhou: pode tentar de novo
  if (saindo.has(c.id)) return json({ ok: false, erro: "Outra resposta para este cliente está saindo agora. Espere um instante e confira a conversa antes de mandar de novo." }, 409);
  saindo.add(c.id);
  try {
    const r = await enviar(c, texto);
    banco.registrarEnvio(chave, c.id, texto, true, r);
    console.log(`${new Date().toISOString()} enviado ${c.id}: ${r}`);
    return json({ ok: true });
  } catch (e: any) {
    const erro = String(e.message ?? e).slice(0, 500);
    banco.registrarEnvio(chave, c.id, texto, false, erro);
    console.error(`${new Date().toISOString()} envio falhou ${c.id}: ${erro}`);
    // 422, não 502: um 5xx da origem o Cloudflare troca pela página dele e a tela perdia o motivo (01/12/2026)
    return json({ ok: false, erro }, 422);
  } finally { saindo.delete(c.id); }
}

// ───────────── servidor ─────────────
const servidor = Bun.serve({
  port: PORTA, hostname: HOST,
  async fetch(req, srv) {
    const url = new URL(req.url);
    // o IP que o Cloudflare informa só vale quando o pedido chega pelo túnel (cloudflared na mesma máquina); vindo da rede,
    // qualquer um poderia inventar esse cabeçalho para escapar da trava de 10 senhas erradas
    const direto = srv.requestIP(req)?.address ?? "?";
    const local = direto === "127.0.0.1" || direto === "::1" || direto === "::ffff:127.0.0.1";
    const ip = (local && req.headers.get("cf-connecting-ip")) || direto;
    // http:// sem cadeado chegando pelo túnel: manda para https (a senha não pode passar aberta). O Cloudflare informa o
    // esquema original; a regra "Always Use HTTPS" do domínio inteiro NÃO foi ligada de propósito (mexeria nos outros nomes).
    if (SEGURO && local) {
      const esquema = req.headers.get("x-forwarded-proto") ?? /"scheme":"(\w+)"/.exec(req.headers.get("cf-visitor") ?? "")?.[1];
      if (esquema === "http") return new Response(null, { status: 301, headers: { location: `https://${url.host}${url.pathname}${url.search}` } });
    }
    // pedido que muda algo precisa vir da própria página (contra site de fora mandando formulário)
    if (req.method === "POST") {
      const origem = req.headers.get("origin");
      let host = "";
      try { host = origem ? new URL(origem).host : url.host; } catch { /* "null" e afins: recusa */ }
      if (host !== url.host) return new Response("origem recusada", { status: 403 });
    }
    if (url.pathname === "/app.css") return arquivo("app.css", "text/css; charset=utf-8");
    if (url.pathname === "/icone.svg") return arquivo("icone.svg", "image/svg+xml");
    const conversa = conversaDoLink(url);
    if (url.pathname === "/login") {
      if (req.method !== "POST") return paginaLogin("", conversa);
      if (travado(ip)) return paginaLogin("Muitas tentativas. Espere 15 minutos.", conversa);
      const senha = String((await req.formData().catch(() => null))?.get("senha") ?? "");
      if (!senhaCerta(senha)) { errou(ip); await Bun.sleep(600); return paginaLogin("Senha errada.", conversa); }
      tentativas.delete(ip);
      // Lax (não Strict): o link do botão do Telegram vem "de fora" e, com Strict, o navegador não mandaria o cookie e pediria
      // a senha a cada toque. Formulário de fora continua barrado pela conferência de origem (Origin) de todo POST.
      return ir(conversa ? `/#c=${encodeURIComponent(conversa)}` : "/", `sessao=${abrirSessao()}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSAO_DIAS * 86400}${SEGURO ? "; Secure" : ""}`);
    }
    const token = cookie(req, "sessao");
    if (!sessaoValida(token)) return url.pathname.startsWith("/api/") ? json({ erro: "sessão expirada" }, 401) : ir(comConversa("/login", conversa));
    if (url.pathname === "/sair") { banco.db.run("DELETE FROM sessoes WHERE token = ?", [token!]); return ir("/login", "sessao=; Max-Age=0; Path=/"); }
    if (url.pathname === "/" && conversa) return ir(`/#c=${encodeURIComponent(conversa)}`);
    if (url.pathname === "/") return arquivo("index.html", "text/html; charset=utf-8");
    if (url.pathname === "/app.js") return arquivo("app.js", "text/javascript; charset=utf-8");
    if (url.pathname === "/api/estado") {
      const v = Number(url.searchParams.get("v") ?? -1);
      return v === banco.versaoAtual() ? json({ versao: v, igual: true, tela: VERSAO_TELA }) : json(estado());
    }
    if (url.pathname === "/api/conversa") {
      const d = detalhe(url.searchParams.get("id") ?? "");
      return d ? json(d) : json({ erro: "conversa não encontrada" }, 404);
    }
    if (url.pathname === "/api/enviar" && req.method === "POST") return apiEnviar(req);
    const m = url.pathname.match(/^\/anexo\/ML\/([A-Z0-9]{1,6})\/(.+)$/);
    if (m) return anexoML(m[1], decodeURIComponent(m[2])).catch(() => new Response("anexo indisponível", { status: 502 }));
    return new Response("não encontrado", { status: 404 });
  },
});
console.log(`painel de conversas em http://${servidor.hostname}:${servidor.port} (envio: ${process.env.PAINEL_ENVIO || "desligado"})`);
if (!process.env.PAINEL_SENHA) console.warn("ATENÇÃO: falta a variável de ambiente PAINEL_SENHA. Ninguém consegue entrar.");

if (process.env.PAINEL_COLETA !== "0") {
  const volta = async () => {
    const t = Date.now();
    await rodada().catch((e) => console.error(`rodada: ${e.message}`));
    if (process.env.PAINEL_LOG === "1") console.log(`${new Date().toISOString()} rodada em ${Math.round((Date.now() - t) / 100) / 10} s`);
    setTimeout(volta, COLETA_S * 1000);
  };
  volta();
}
