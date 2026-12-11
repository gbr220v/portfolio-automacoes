// enviar.ts — leva para a VPS (/opt/robos/win) os scripts que rodam de madrugada, sem mexer nos do PC.
// Nasceu em 31/10/2026 para a virada de novembro (o notebook não fica ligado de noite).
//
//   bun enviar.ts              mostra o que iria e as trocas de caminho (nada sai do PC)
//   bun enviar.ts --enviar     manda o código e os dados
//   bun enviar.ts --enviar --so=a.ts,b.ts   manda SÓ esses (da lista CODIGO); os de fora do repositório não vão
//   bun enviar.ts --credenciais   manda as credenciais e tokens (nunca impressos), com chmod 600
//   bun enviar.ts --credenciais=Soft-Keys.txt,dafiti.json   só essas (não sobrescreve token que rotaciona)
//
// Na cópia da VPS, "%USERPROFILE%\..." vira "/opt/robos/win/..." (Desktop, Downloads e Credenciais com os mesmos
// nomes), e a barra invertida dos caminhos vira barra normal. O original do PC não muda.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const L1 = process.env.REPO ?? join(homedir(), "Desktop", "local1"); // o repositório dos robôs no PC
const CRED = process.env.CREDENCIAIS ?? "./credenciais";
const VPS = process.env.VPS_HOST ?? "root@SEU_SERVIDOR";
const CHAVE = process.env.VPS_CHAVE_SSH ?? "~/.ssh/chave_vps";
const RAIZ = "/opt/robos/win";
const PALCO = join(process.env.TEMP ?? "C:/Windows/Temp", "vps-envio");
// a pasta do usuário no Windows (%USERPROFILE%), com barra normal: é o prefixo que vira RAIZ na cópia
const PERFIL = (process.env.USERPROFILE ?? homedir()).replace(/\\/g, "/");

// o que a virada importa (rastreado em 31/10/2026 a partir de meta/virada_precos.ts e das remoções da Shopee)
const CODIGO = [
  "meta/virada_precos.ts",
  "mercadolivre/api.ts", "mercadolivre/deal.ts", "mercadolivre/promocoes.ts",
  "mercadolivre/dados/precos.json", "mercadolivre/dados/campanhas.json",
  "tiktok-shop/api.ts", "tiktok-shop/promocoes.ts",
  // tabela única de preços (02/12/2026): as duas promocoes.ts acima só repassam o que sai daqui
  "tabela-precos/motor.ts", "tabela-precos/historico.ts", "tabela-precos/regras.json",
  "shopee/api.ts", "shopee/black.ts", "shopee/remover_cor.ts", "shopee/estoque_modelo.ts",
  "amazon/api.ts", "amazon/promo_regra.ts", "amazon/vigia-envio.ts",
  "devolucoes/planilha.ts", "devolucoes/plano.ts",
  "vps/tokens.ts",
  // vigia da centralizadora SoftUp (03/11/2026): coletores do mapa de promoções + cruzamento com a conta centralizadora
  "softup-centralizadora/api.ts", "softup-centralizadora/cruzar.ts", "softup-centralizadora/vigia.ts",
  "promocoes-mapa/regra.ts", "promocoes-mapa/coletores/ml.ts", "promocoes-mapa/coletores/tiktok.ts",
  "promocoes-mapa/coletores/shopee.ts", "promocoes-mapa/coletores/dafiti.ts",
  "Cadastro de produtos no bling/programa/src/dafiti_api.ts", "Cadastro de produtos no bling/programa/src/cores.ts",
  // relatório diário de vendas por ref/cor/numeração em PDF (10/11/2026); na VPS roda `bun install` na pasta
  "vendas-diario/diario.ts", "vendas-diario/package.json", "vendas-diario/bun.lock",
  // vigia do chat (10/11/2026): avisa no Telegram cliente esperando resposta no ML e na Shopee
  "sla-chat/vigia.ts",
  // lista única de cobrança (26/11/2026, 2º PC): o vigia importa a regra; conferencia.ts rodou uma vez em 28/11
  "sla-chat/cobranca.ts", "sla-chat/conferencia.ts",
  // TikTok por loja na aba CANAIS (11/11/2026): separa a loja de sandálias (A2) da loja A
  "tiktok-canais/robo.ts",
  // notas das lojas (17/11/2026, pedido da equipe): e-mail quando a nota muda + aba quinzenal da Score Marketplaces
  "score/regras.ts", "score/coletar.ts", "score/aba.ts", "score/robo.ts",
  // vigia do parceiro de dropshipping (24/11/2026, pedido do dono): pedido que entrou na SoftUp sem SKU avisa na hora no Telegram
  "parceiro-sku/vigia.ts",
  // Robô Controle de Lives (26/11/2026, pedido do dono): planilha "Comissão Lives TikTok" de hora em hora, pelo Web App
  // próprio (lives-tiktok/robo-lives.gs). dados/gmvmax.json vai junto (GMV Max do esboço); dados/fechadas.json NÃO: o
  // estado é da VPS.
  "lives-tiktok/regras.ts", "lives-tiktok/tiktok.ts", "lives-tiktok/planilha.ts", "lives-tiktok/robo.ts", "lives-tiktok/dados/gmvmax.json",
  // painel de conversas ML + Shopee (01/12/2026, pedido do dono): chat-painel.service em 127.0.0.1:8790, publicado em
  // chat.exemplo.com.br por um túnel HTTPS. O banco (chat-painel/dados) é da VPS: não vai.
  "chat-painel/servidor.ts", "chat-painel/canais.ts", "chat-painel/banco.ts", "chat-painel/regras.ts",
  "chat-painel/publico/index.html", "chat-painel/publico/app.css", "chat-painel/publico/app.js", "chat-painel/publico/icone.svg",
  // Magalu no painel e no vigia (01/12/2026): o cliente da Magalu (já estava na VPS, levado à parte pelo estoque-alerta e pela
  // precificação) passa a aceitar o endereço completo de services.magalu.com (perguntas e chat)
  "magalu/api.ts",
  // Amazon no painel e no vigia (04/12/2026, pedido do dono): as mensagens dos compradores chegam por e-mail e o Web App
  // "Robô Chat Amazon" (amazon-chat/robo-chat-amazon.gs, na conta de e-mail da loja) lê e responde
  "amazon-chat/webapp.ts", "amazon-chat/regras.ts",
];
// fora do repositório (caminho a partir da pasta do usuário): a regra de SKU do relatório de segunda, usada pelo diário
const EXTERNOS = [
  "Downloads/09 - Projetos e Dev/softup-mcp/src/api.ts",
  "Downloads/09 - Projetos e Dev/softup-mcp/src/processar.ts",
  "Downloads/09 - Projetos e Dev/softup-mcp/src/sku.ts",
];
const PASTAS_VAZIAS = ["tiktok-shop/dados", "shopee/dados", "amazon/dados", "softup-centralizadora/dados", "sla-chat/dados", "score/dados", "parceiro-sku/dados", "lives-tiktok/dados", "chat-painel/dados"];
const CREDENCIAIS = [
  "API ML A.txt", "API ML A token.json", "API ML B token.json",
  "Amazon A Credenciais.txt", "Robo Devolucoes.txt",
  "Shopee A Live.txt", "Shopee A token.json", "Shopee B token.json", "Shopee C token.json",
  ...["A", "B", "C", "A2", "C2"].flatMap((c) => [`TkTk ${c}.txt`, `TkTk ${c} token.json`]),
  "Soft-Keys.txt", "Telegram SLA.txt",
  // SHEIN (24/11/2026): app + chaves das 3 lojas. Não giram (valem até reautorizar), então reenviar não derruba nada.
  "API Shein.txt", "API Shein A token.json", "API Shein B token.json", "API Shein C token.json",
  // vigia do parceiro de dropshipping (24/11/2026): chat(s) do Telegram e, se tiver, o token do bot próprio
  "Telegram Parceiro.txt",
  // vigia do chat ML/Shopee no bot do dono (24/11/2026); o sla-chat.service aponta para ele (VIGIA_TELEGRAM)
  "Telegram Chat.txt",
  // Robô Controle de Lives (26/11/2026): URL + segredo do Web App da planilha. Não gira: reenviar não derruba nada.
  "Robo Lives.txt",
  // painel de conversas (01/12/2026): senha única da equipe. Não gira.
  "Painel Chat.txt",
  // Robô Chat Amazon (04/12/2026): URL + segredo do Web App na conta de e-mail que recebe as mensagens da Amazon. Não gira.
  "Robo Chat Amazon.txt",
];
// a Dafiti lê a credencial de ~/Documents/Cadastro Bling/dafiti.json (homedir), não de Credenciais
const DAFITI_CRED = join(homedir(), "Documents", "Cadastro Bling", "dafiti.json");
const DAFITI_VPS = "/home/robo/Documents/Cadastro Bling";
const SAIDAS = ["Meta/virada-precos", "Mercado Livre/Promocoes", "TikTok/backup", "Shopee/backup", "Amazon"].map((p) => `Downloads/01 - Vendas e Relatorios/${p}`);

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "%USERPROFILE%\\Downloads\\..." como aparece num literal "..." do código (barra invertida dobrada)
const PERFIL_INVERTIDA = new RegExp(`"${escapar(PERFIL.replace(/\//g, "\\\\"))}\\\\\\\\((?:[^"\\\\\\n]|\\\\\\\\)*)"`, "g");
// "%USERPROFILE%/..." com barra normal (imports e logs)
const PERFIL_NORMAL = new RegExp(`(["'\`])${escapar(PERFIL)}/`, "g");

/** Troca os caminhos do Windows pelos da VPS numa cópia do código. Devolve o texto novo e as linhas trocadas. */
export function paraLinux(src: string): { texto: string; trocas: string[] } {
  const trocas: string[] = [];
  const linhas = src.split("\n").map((l) => {
    let n = l
      // "%USERPROFILE%\\Downloads\\..." (aspas duplas): prefixo e todas as barras do literal
      .replace(PERFIL_INVERTIDA, (_, resto: string) => `"${RAIZ}/${resto.replace(/\\\\/g, "/")}"`)
      // "%USERPROFILE%/..." com barra normal (imports e logs)
      .replace(PERFIL_NORMAL, `$1${RAIZ}/`);
    // `${CREDENCIAIS}\\TkTk ${conta} token.json`, `${PASTA}\\backup\\x.json`: barras de caminho depois de uma pasta
    if (/\$\{(CREDENCIAIS|DESKTOP|PASTA|DADOS|PASTA_LOG|L1)\}\\\\/.test(n)) n = n.replace(/(?<=[\w\-}.)\]])\\\\(?=[\w$ ])/g, "/");
    if (n !== l && !/^\s*\/\//.test(l)) trocas.push(`- ${l.trim().slice(0, 150)}\n+ ${n.trim().slice(0, 150)}`);
    return n;
  });
  return { texto: linhas.join("\n"), trocas };
}

function ssh(cmd: string, stdin?: Blob) {
  const r = Bun.spawnSync(["ssh", "-i", CHAVE, "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", VPS, cmd], { stdin: stdin ?? "ignore", stdout: "pipe", stderr: "pipe" });
  const out = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
  if (r.exitCode !== 0) throw new Error(`ssh saiu com ${r.exitCode}: ${out.slice(0, 500)}`);
  return out;
}

function empacotar(pasta: string, tgz: string) {
  // o tar do Windows: o do Git lê "C:" como servidor remoto
  const r = Bun.spawnSync(["C:/Windows/System32/tar.exe", "-czf", tgz, "-C", pasta, "."], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`tar: ${new TextDecoder().decode(r.stderr)}`);
}

if (import.meta.main) {
  const enviar = Bun.argv.includes("--enviar");
  // --credenciais=Soft-Keys.txt,dafiti.json manda só esses: reenviar token velho do PC derruba o da VPS (ML B,
  // Shopee e TikTok trocam o refresh a cada renovação)
  const credArg = Bun.argv.find((a) => a.startsWith("--credenciais"));
  const cred = !!credArg;
  const soEstas = credArg?.includes("=") ? credArg.split("=")[1].split(",").map((s) => s.trim()) : null;
  // --so=lives-tiktok/robo.ts,devolucoes/planilha.ts manda SÓ esses arquivos da lista (26/11/2026): enviar tudo de um
  // PC que não é o principal pode levar versão velha (ex.: mercadolivre/dados/precos.json, a régua da virada)
  const soArg = Bun.argv.find((a) => a.startsWith("--so="));
  const so = soArg ? soArg.slice(5).split(",").map((s) => s.trim()).filter(Boolean) : null;
  const foraDaLista = (so ?? []).filter((f) => !CODIGO.includes(f));
  if (foraDaLista.length) throw new Error(`--so: fora da lista CODIGO: ${foraDaLista.join(", ")}`);
  const lista = so ?? CODIGO;
  rmSync(PALCO, { recursive: true, force: true });
  if (!cred) {
    const codigo = join(PALCO, "codigo");
    let total = 0;
    for (const f of lista) {
      const destino = join(codigo, f);
      mkdirSync(dirname(destino), { recursive: true });
      if (f.endsWith(".ts")) {
        const { texto, trocas } = paraLinux(readFileSync(join(L1, f), "utf8"));
        writeFileSync(destino, texto);
        total += trocas.length;
        if (!enviar && trocas.length) console.log(`\n== ${f} (${trocas.length})\n${trocas.join("\n")}`);
      } else cpSync(join(L1, f), destino);
    }
    for (const p of PASTAS_VAZIAS) mkdirSync(join(codigo, p), { recursive: true });
    // sobrou caminho do Windows em código que roda? (comentário não conta)
    const sobra = lista.filter((f) => f.endsWith(".ts")).flatMap((f) =>
      readFileSync(join(codigo, f), "utf8").split("\n").map((l, i) => ({ f, i: i + 1, l })).filter(({ l }) => !/^\s*(\/\/|\*)/.test(l) && /C:[\\/]|\\\\(?![nrtbdswDSW.\\(\[|^$*+?{}\/'"`-])/.test(l)));
    console.log(`\n${lista.length} arquivos${so ? " (só os do --so)" : ""}, ${total} linhas com caminho trocado. Sobrou para conferir: ${sobra.length}`);
    for (const s of sobra) console.log(`  ${s.f}:${s.i}  ${s.l.trim().slice(0, 140)}`);
    if (enviar) {
      const tgz = join(PALCO, "codigo.tgz");
      empacotar(codigo, tgz);
      const pastas = SAIDAS.map((p) => `'${RAIZ}/${p}'`).join(" ");
      console.log(ssh(`set -e; mkdir -p '${RAIZ}/Desktop/local1' ${pastas}; tar -xzf - -C '${RAIZ}/Desktop/local1'; chown -R robo:robo '${RAIZ}'; echo "codigo na VPS: $(find '${RAIZ}/Desktop/local1' -type f | wc -l) arquivos"`, Bun.file(tgz)).trim());
    }
    // os de fora do repositório vão para o mesmo caminho relativo debaixo de /opt/robos/win
    const externo = join(PALCO, "externo");
    for (const f of so ? [] : EXTERNOS) {   // com --so, os de fora do repositório não vão
      const destino = join(externo, f);
      mkdirSync(dirname(destino), { recursive: true });
      writeFileSync(destino, paraLinux(readFileSync(join(PERFIL, f), "utf8")).texto);
    }
    if (enviar && !so && EXTERNOS.length) {
      const tgz = join(PALCO, "externo.tgz");
      empacotar(externo, tgz);
      console.log(ssh(`set -e; tar -xzf - -C '${RAIZ}'; chown -R robo:robo '${RAIZ}'; echo "fora do repositório: ${EXTERNOS.length} arquivos"`, Bun.file(tgz)).trim());
    }
  } else {
    const pasta = join(PALCO, "cred");
    mkdirSync(pasta, { recursive: true });
    const lista = CREDENCIAIS.filter((n) => !soEstas || soEstas.includes(n));
    const d = `${RAIZ}/Desktop/Credenciais`;
    if (lista.length) {
      for (const n of lista) cpSync(join(CRED, n), join(pasta, n));
      const tgz = join(PALCO, "cred.tgz");
      empacotar(pasta, tgz);
      rmSync(pasta, { recursive: true, force: true });
      console.log(ssh(`set -e; umask 077; mkdir -p '${d}'; tar -xzf - -C '${d}'; chown -R robo:robo '${d}'; chmod 700 '${d}'; chmod 600 '${d}'/*; echo "credenciais na VPS: $(ls '${d}' | wc -l) arquivos (enviadas agora: ${lista.length})"`, Bun.file(tgz)).trim());
    }
    if (!soEstas || soEstas.includes("dafiti.json"))
      console.log(ssh(`set -e; umask 077; mkdir -p '${DAFITI_VPS}'; cat > '${DAFITI_VPS}/dafiti.json'; chown -R robo:robo /home/robo/Documents; chmod 600 '${DAFITI_VPS}/dafiti.json'; echo "dafiti.json na VPS"`, Bun.file(DAFITI_CRED)).trim());
  }
  rmSync(PALCO, { recursive: true, force: true });
}
