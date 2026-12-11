// tokens.ts — o token que gira a cada renovação (Shopee, ML, TikTok, Bling, Magalu) tem uma casa só: a VPS (/opt/robos).
// Desde 31/10/2026 a VPS roda as viradas de madrugada (o notebook não fica ligado de noite), e duas máquinas
// renovando a mesma conta com cópias diferentes derrubam uma à outra (o refresh antigo morre).
//
// No PC: antes de ler o token, puxa da VPS se lá estiver mais novo; depois de salvar um renovado, empurra para lá.
// Na VPS (Linux) não faz nada: o arquivo de lá é o oficial. Sem rede, segue com o arquivo local e avisa.
//
// 05/11/2026: entrou um 2º PC trabalhando junto. Bling (o bling-tokens.json do programa de cadastro) e Magalu também
// passaram a morar aqui, e o ssh passou a ser o do node:child_process para servir ao programa do Bling, que roda com node.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";

const VPS = process.env.VPS_HOST ?? "root@SEU_SERVIDOR";
const CHAVE = process.env.VPS_CHAVE_SSH ?? "~/.ssh/chave_vps"; // com barra normal: serve ao ssh do Git e ao do Windows
const REMOTO = process.env.VPS_CREDENCIAIS ?? "/opt/robos/win/Desktop/Credenciais";
const nome = (arquivo: string) => arquivo.split(/[\\/]/).pop()!;

// funciona no bun e no node; devolve no mesmo formato do Bun.spawnSync de antes (exitCode + stdout em bytes)
function ssh(cmd: string, stdin?: Uint8Array) {
  const rodar = () => spawnSync("ssh", ["-i", CHAVE, "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", VPS, cmd], {
    input: stdin, stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true, timeout: 30000,
  });
  let t0 = Date.now();
  let r = rodar();
  // bun 1.3.14 no Windows: se o programa ficou parado mais que o timeout (o painel do chat espera 30 s entre leituras), a 1ª
  // chamada seguinte volta ETIMEDOUT na hora, sem rodar o ssh (relógio interno atrasado). A 2ª funciona. (01/12/2026)
  if (/ETIMEDOUT/.test(r.error?.message ?? "") && Date.now() - t0 < 1000) { t0 = Date.now(); r = rodar(); }
  // motivo da falha, para o aviso (01/12/2026: o painel do chat avisava "não respondeu" em toda rodada sem dizer por quê)
  const motivo = (r.error ? r.error.message : r.signal ? `cortado (${r.signal})` : String(r.stderr ?? "").trim().split(/\r?\n/).pop()?.slice(0, 160) ?? "")
    + ` em ${((Date.now() - t0) / 1000).toFixed(1)} s`;
  return { exitCode: r.status ?? -1, stdout: r.stdout ?? new Uint8Array(), motivo };
}

export function puxarToken(arquivo: string) {
  if (process.platform !== "win32") return;
  const r = ssh(`f='${REMOTO}/${nome(arquivo)}'; [ -f "$f" ] || exit 3; stat -c %Y "$f"; cat "$f"`);
  if (r.exitCode === 3) return; // ainda não existe na VPS
  if (r.exitCode !== 0) return console.warn(`(token: VPS não respondeu [saída ${r.exitCode}${r.motivo ? ": " + r.motivo : ""}], sigo com o ${nome(arquivo)} daqui)`);
  const txt = new TextDecoder().decode(r.stdout);
  const quebra = txt.indexOf("\n");
  const remoto = Number(txt.slice(0, quebra)), conteudo = txt.slice(quebra + 1);
  const local = existsSync(arquivo) ? statSync(arquivo).mtimeMs / 1000 : 0;
  if (!(remoto > local + 2)) return;
  JSON.parse(conteudo); // só grava token inteiro
  writeFileSync(arquivo, conteudo);
  utimesSync(arquivo, remoto, remoto);
}

export function empurrarToken(arquivo: string) {
  if (process.platform !== "win32") return;
  const f = `${REMOTO}/${nome(arquivo)}`;
  const r = ssh(`umask 077; cat > '${f}.tmp' && chown robo:robo '${f}.tmp' && mv '${f}.tmp' '${f}'`, readFileSync(arquivo));
  if (r.exitCode !== 0) console.warn(`(token: não consegui mandar o ${nome(arquivo)} para a VPS [saída ${r.exitCode}${r.motivo ? ": " + r.motivo : ""}]; ela pode estar com um mais velho)`);
}
