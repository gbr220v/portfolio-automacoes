// robos-do-pc.ts — leva para a VPS os robôs que ainda rodavam só no notebook (Agendador do Windows). O notebook saía da
// operação em 15/12/2026: o que ficasse nele parava. Um robô por vez, sempre na mesma ordem:
//
//   bun robos-do-pc.ts                    prévia: o que cada robô manda e o que já está igual na VPS (nada sai do PC)
//   bun robos-do-pc.ts --enviar=NOME      manda o código e os 2 arquivos do systemd desse robô (hash conferido; timer não mexido)
//   bun robos-do-pc.ts --ensaiar=NOME     roda na VPS o comando de ensaio do robô (o que não grava nem avisa ninguém)
//   bun robos-do-pc.ts --rodar=NOME       roda o serviço uma vez de verdade, como o timer fará, e mostra a saída
//   bun robos-do-pc.ts --ligar=NOME       liga o timer na VPS
//
// Nenhuma credencial sai do PC por aqui. As chaves da SoftUp, na VPS, vêm do Soft-Keys.txt que já está lá
// (compartilhado/softup-config.ts); o .env do softup-mcp fica só no PC.
// Depois da 1ª rodada boa na VPS, a tarefa do Windows é DESLIGADA (não apagada): Disable-ScheduledTask -TaskName "...".
// Não usa o enviar.ts --enviar, que manda todos os robôs e poderia trocar um arquivo mais novo da VPS.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { paraLinux } from "./enviar.ts";

const L1 = process.env.REPO ?? join(homedir(), "Desktop", "local1"); // o repositório dos robôs no PC
const VPS = process.env.VPS_HOST ?? "root@SEU_SERVIDOR";
const CHAVE = process.env.VPS_CHAVE_SSH ?? "~/.ssh/chave_vps";
const RAIZ = "/opt/robos/win";
const VL1 = `${RAIZ}/Desktop/local1`;

type Robo = {
  /** nome do serviço e do timer na VPS */ unidade: string;
  /** tarefa do Agendador do Windows que ele substitui */ tarefa: string;
  /** arquivos do repositório que vão (o resto da cadeia já está na VPS, igual) */ codigo: string[];
  /** dados que só vão se a VPS ainda não tiver (depois disso o arquivo de lá é o oficial) */ umaVez?: string[];
  /** pasta e comando do ensaio, que não grava nem avisa ninguém; "" = não tem ensaio separado */ ensaio: { pasta: string; cmd: string } | null;
};
export const ROBOS: Record<string, Robo> = {
  "tiktok-token": { unidade: "tiktok-token", tarefa: "TikTok - renovar token", codigo: ["vps/aviso.ts", "tiktok-shop/token.ts"], ensaio: null },
  "shopee-token": { unidade: "shopee-token", tarefa: "Shopee - renovar token", codigo: ["vps/aviso.ts", "shopee/token.ts"], ensaio: null },
  "ads-ml": { unidade: "ads-ml", tarefa: "ADS ML - robo diario", codigo: ["ads-ml/robo.ts"], ensaio: { pasta: "ads-ml", cmd: "robo.ts" } },
  meta: { unidade: "meta-sentinela", tarefa: "Meta - sentinela diaria", codigo: ["meta/meta.ts", "mercadolivre/virada.ts", "vps/softup-config.ts", "~/Downloads/09 - Projetos e Dev/softup-mcp/src/config.ts"],
    umaVez: ["meta/lembretes.json"], ensaio: { pasta: "meta", cmd: "meta.ts --sem-email" } },
  // o fechamento quinzenal decide o que falta gerar pelos relatórios que já existem na pasta: por isso os de outubro e
  // novembro vão uma vez (sem eles a VPS geraria e mandaria por e-mail todos de novo)
  devolucoes: { unidade: "devolucoes", tarefa: "Devolucoes - robo diario",
    codigo: ["devolucoes/robo.ts", "devolucoes/resolvidas.txt", "devolucoes/canais.ts", "devolucoes/motivos.ts", "devolucoes/softup.ts", "devolucoes/fechamento.ts", "vps/softup-config.ts",
      "Cadastro de produtos no bling/programa/src/cabecalho.ts", "Cadastro de produtos no bling/programa/src/gerador.ts", "Cadastro de produtos no bling/programa/src/termos.ts",
      ...["package.json", "scripts/gerar.ts", "scripts/analise_trocas_detalhado.ts", "src/config.ts", "src/datas.ts", "src/excel.ts", "src/api.ts", "src/processar.ts", "src/sku.ts"].map((f) => `~/Downloads/09 - Projetos e Dev/softup-mcp/${f}`)],
    umaVez: ["OUTUBRO 01 a 15-2026", "OUTUBRO 16 a 31-2026", "OUTUBRO 2026", "NOVEMBRO 01 a 15-2026", "NOVEMBRO 16 a 30-2026", "NOVEMBRO 2026"].map((n) => `~/Downloads/01 - Vendas e Relatorios/Trocas e Devolucoes/Trocas Devolucoes - ${n} DETALHADO.xlsx`),
    ensaio: { pasta: "devolucoes", cmd: "robo.ts" } },
  // a varredura chama outros programas (mapa de promoções e o corretor de preço de cada canal): por isso a lista longa.
  // Na VPS, depois do --enviar: `bun install` em varredura e em promocoes-mapa (exceljs).
  varredura: { unidade: "varredura", tarefa: "Varredura semanal de anuncios",
    codigo: ["varredura/varredura.ts", "varredura/anuncios.ts", "varredura/checagens.ts", "varredura/corrigir.ts", "varredura/relatorio.ts", "varredura/planilha.ts", "varredura/package.json",
      "promocoes-mapa/mapa.ts", "promocoes-mapa/excel.ts", "promocoes-mapa/package.json", "mercadolivre/alinhar.ts", "mercadolivre/precos.py", "shopee/black.ts",
      "Cadastro de produtos no bling/programa/scripts/dafiti_black.ts"],
    ensaio: { pasta: "varredura", cmd: "varredura.ts --sem-corrigir --sem-email" } },
  "full-ml": { unidade: "full-ml", tarefa: "FULL ML - robo diario", codigo: ["full-ml/robo.ts", "full-ml/alerta.ts", "varredura/package.json"], umaVez: ["full-ml/dados/envios.json"], ensaio: { pasta: "full-ml", cmd: "robo.ts" } },
  // o relatório de segunda: no PC era `node src\rodar.ts` no softup-mcp e os 2 Excel ficavam em Documentos; na VPS é o
  // vendas-diario\semanal.ts, que gera os mesmos 2 arquivos e manda por e-mail. O ensaio grava numa pasta de teste.
  "vendas-semanal": { unidade: "vendas-semanal", tarefa: "SoftUp - Relatorio Semanal",
    codigo: ["vendas-diario/semanal.ts", "vps/softup-config.ts",
      ...["package.json", "src/config.ts", "src/datas.ts", "src/excel.ts", "src/api.ts", "src/processar.ts", "src/sku.ts"].map((f) => `~/Downloads/09 - Projetos e Dev/softup-mcp/${f}`)],
    ensaio: { pasta: "vendas-diario", cmd: "semanal.ts --sem-email --pasta=/tmp/vendas-semanal-ensaio 2026-11-23 2026-11-30" } },
  // o raio-X de vendas (11/12/2026) já nasceu na VPS: não substitui tarefa do Windows. Usa a cadeia que já está lá (mercadolivre/api,
  // promocoes-mapa/regra, tiktok-shop/promocoes, tabela-precos, varredura/planilha, devolucoes/planilha, vps/softup-config e aviso,
  // dafiti_api, softup-mcp/src/api; conferida igual por hash em 11/12) e o exceljs da varredura; vai só o que é dele.
  "raio-x": { unidade: "raio-x", tarefa: "(nenhuma: nasceu na VPS)",
    codigo: ["raio-x/base.ts", "raio-x/coletar-ml.ts", "raio-x/coletar-outros.ts", "raio-x/analisar.ts", "raio-x/semanal.ts"],
    ensaio: { pasta: "raio-x", cmd: "semanal.ts --sem-email" } },
};

function ssh(cmd: string, stdin?: Uint8Array | string) {
  const r = Bun.spawnSync(["ssh", "-i", CHAVE, "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=30", VPS, cmd], {
    stdin: stdin == null ? "ignore" : typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin, stdout: "pipe", stderr: "pipe",
  });
  const out = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
  if (r.exitCode !== 0) throw new Error(`ssh saiu com ${r.exitCode}: ${out.slice(0, 3000)}`);
  return out.trim();
}
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const sha = (t: string | Uint8Array) => createHash("sha256").update(t).digest("hex");
// "~/x" = a partir da pasta do usuário (o softup-mcp mora em Downloads, fora do repositório); o resto é a partir do repositório
const noPc = (f: string) => (f.startsWith("~/") ? join(homedir(), f.slice(2)) : join(L1, f));
const naVps = (f: string) => (f.startsWith("~/") ? `${RAIZ}/${f.slice(2)}` : `${VL1}/${f}`);
const comoNaVps = (f: string): string | Uint8Array => (/\.(ts|py)$/.test(f) ? paraLinux(readFileSync(noPc(f), "utf8")).texto : readFileSync(noPc(f)));
const systemdDe = (r: Robo) => [`vps/systemd/${r.unidade}.service`, `vps/systemd/${r.unidade}.timer`];
const valor = (a: string) => Bun.argv.find((x) => x.startsWith(`--${a}=`))?.split("=")[1];
function robo(nome: string): Robo {
  const r = ROBOS[nome];
  if (!r) throw new Error(`não conheço o robô "${nome}". Tenho: ${Object.keys(ROBOS).join(", ")}`);
  return r;
}

if (import.meta.main) {
  const enviar = valor("enviar"), ensaiar = valor("ensaiar"), rodar = valor("rodar"), ligar = valor("ligar");

  if (!enviar && !ensaiar && !rodar && !ligar) {
    for (const [nome, r] of Object.entries(ROBOS)) {
      const arquivos = [...r.codigo.map((f) => ({ f, destino: naVps(f), dado: comoNaVps(f) })), ...systemdDe(r).map((f) => ({ f, destino: `/etc/systemd/system/${f.split("/").pop()}`, dado: readFileSync(join(L1, f), "utf8").replace(/\r\n/g, "\n") }))];
      const la = ssh(arquivos.map((a) => `[ -f ${q(a.destino)} ] && sha256sum ${q(a.destino)} | cut -d' ' -f1 || echo FALTA`).join("; ") + `; systemctl is-enabled ${r.unidade}.timer 2>/dev/null || true`).split("\n");
      console.log(`\n${nome} (substitui a tarefa "${r.tarefa}") — timer na VPS: ${la[arquivos.length] || "não instalado"}`);
      arquivos.forEach((a, i) => console.log(`  ${la[i] === "FALTA" ? "falta    " : la[i] === sha(a.dado) ? "igual    " : "diferente"} ${a.f}`));
    }
    console.log("\nprévia: nada saiu do PC.");
  }

  if (enviar) {
    const r = robo(enviar);
    const arquivos: { destino: string; dado: string | Uint8Array; seFalta?: boolean }[] = [...r.codigo.map((f) => ({ destino: naVps(f), dado: comoNaVps(f) })),
      ...(r.umaVez ?? []).map((f) => ({ destino: naVps(f), dado: comoNaVps(f), seFalta: true })), ...systemdDe(r).map((f) => ({ destino: `/etc/systemd/system/${f.split("/").pop()}`, dado: readFileSync(join(L1, f), "utf8").replace(/\r\n/g, "\n") as string | Uint8Array }))];
    const pacote = JSON.stringify(arquivos.map((a) => ({ destino: a.destino, sha: sha(a.dado), b64: Buffer.from(a.dado).toString("base64"), seFalta: !!a.seFalta })));
    const instalador = `
import json, sys, base64, hashlib, os, pwd
itens = json.load(sys.stdin)
for i in itens:
    if hashlib.sha256(base64.b64decode(i["b64"])).hexdigest() != i["sha"]:
        sys.exit("hash diferente em " + i["destino"] + ": nada foi trocado")
robo = pwd.getpwnam("robo")
for i in itens:
    if i.get("seFalta") and os.path.exists(i["destino"]):
        print("  já tem " + i["destino"] + " (não troquei)")
        continue
    os.makedirs(os.path.dirname(i["destino"]), exist_ok=True)
    with open(i["destino"] + ".tmp", "wb") as f: f.write(base64.b64decode(i["b64"]))
    if not i["destino"].startswith("/etc/systemd/"):
        os.chown(i["destino"] + ".tmp", robo.pw_uid, robo.pw_gid)
        os.chown(os.path.dirname(i["destino"]), robo.pw_uid, robo.pw_gid)
    os.replace(i["destino"] + ".tmp", i["destino"])
    print("  ok " + i["destino"])
`;
    console.log(ssh(`set -e; if [ "$(systemctl is-active ${r.unidade}.service)" = "activating" ]; then echo "o ${r.unidade} está rodando agora: nada foi trocado"; exit 3; fi; ` +
      `cat > /tmp/robos-do-pc.json; python3 -c ${q(instalador)} < /tmp/robos-do-pc.json; rm -f /tmp/robos-do-pc.json; systemctl daemon-reload; echo 'código e systemd na VPS (timer não mexido)'`, pacote));
  }

  if (ensaiar) {
    const r = robo(ensaiar);
    if (!r.ensaio) console.log(`o ${ensaiar} não tem ensaio separado: use --rodar=${ensaiar}`);
    else console.log(ssh(`cd ${q(`${VL1}/${r.ensaio.pasta}`)} && sudo -u robo env HOME=/home/robo TZ=America/Sao_Paulo PATH=/home/robo/.bun/bin:/usr/local/bin:/usr/bin:/bin /home/robo/.bun/bin/bun ${r.ensaio.cmd} 2>&1 | tail -n 80`));
  }

  if (rodar) {
    const r = robo(rodar);
    console.log(ssh(`systemctl start ${r.unidade}.service; echo "resultado: $(systemctl show -p Result --value ${r.unidade}.service)"; echo '--- saída'; tail -n 60 ${RAIZ}/${r.unidade}-ultima.txt; echo '--- erros (fim)'; tail -n 8 ${RAIZ}/${r.unidade}-erros.txt 2>/dev/null || true`));
  }

  if (ligar) {
    const r = robo(ligar);
    console.log(ssh(`systemctl enable --now ${r.unidade}.timer 2>&1; systemctl list-timers ${r.unidade}.timer --no-pager | head -3`));
  }
}
