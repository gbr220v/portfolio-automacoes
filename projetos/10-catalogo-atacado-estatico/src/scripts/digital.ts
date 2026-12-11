// Impressão digital leve de cada página do Google Sites (~10 MB para o site todo, sem baixar fotos inteiras)
// = estrutura do HTML (sem scripts, sem menu, sem os tokens que mudam a cada carga)
// + para cada foto: hash dos primeiros 4 KB + tamanho total (detecta foto trocada)
// Teste: bun digital.ts início tenis-masculino   (calcula duas vezes e diz se é estável)
import { createHash } from "crypto";

const BASE = "https://sites.google.com/view/catalogo-exemplo/";
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36" };
const sha = (s: string | Uint8Array) => createHash("sha1").update(s).digest("hex").slice(0, 16);
// mesma assinatura de inicioDaFoto(), calculada a partir do arquivo original guardado no cache
export const assinaturaDoArquivo = (buf: Uint8Array) => `${sha(buf.subarray(0, 4096))}:${buf.length}`;

async function inicioDaFoto(u: string) {
  for (let t = 1; t <= 3; t++) {
    try {
      const r = await fetch(u, { headers: { ...UA, Range: "bytes=0-4095" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const total = (r.headers.get("content-range") || "").split("/")[1] || r.headers.get("content-length") || "?";
      // lê no máximo 4 KB mesmo se o servidor ignorar o Range
      const leitor = r.body!.getReader();
      const partes: Uint8Array[] = [];
      let n = 0;
      while (n < 4096) { const { done, value } = await leitor.read(); if (done) break; partes.push(value); n += value.length; }
      await leitor.cancel().catch(() => {});
      const buf = Buffer.concat(partes).subarray(0, 4096);
      return `${sha(buf)}:${total}`;
    } catch (e) {
      if (t === 3) return `erro:${String(e).slice(0, 40)}`;
      await Bun.sleep(500 * t);
    }
  }
  return "erro";
}

export async function menu(): Promise<{ texto: string; slug: string }[]> {
  const html = await (await fetch(BASE + encodeURI("início"), { headers: UA })).text();
  const nav = html.match(/<nav[\s\S]*?<\/nav>/)?.[0] || "";
  const itens: { texto: string; slug: string }[] = [];
  for (const m of nav.matchAll(/<a[^>]*href="\/view\/catalogo-exemplo\/([^"#?]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const slug = decodeURIComponent(m[1]);
    const texto = m[2].replace(/<[^>]+>/g, "").trim();
    if (texto && !itens.some((i) => i.slug === slug)) itens.push({ texto, slug });
  }
  return itens;
}

export async function digital(slug: string) {
  const html = await (await fetch(BASE + encodeURI(slug), { headers: UA })).text();
  const fotos = [...new Set([...html.matchAll(/https:\/\/sites\.google\.com\/sitesv-images-rt\/[\w-]+(?:=[\w-]+)?/g)].map((m) => m[0]))];
  const corpo = html
    .slice(html.indexOf("<body"))
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<nav[\s\S]*?<\/nav>/g, "") // menu é comparado à parte
    .replace(/sitesv-images-rt\/[\w-]+(=[\w-]+)?/g, "IMG")
    .replace(/\s(nonce|jsdata|data-ved|data-fb-key|id|jsname|data-id|data-hl-id)="[^"]*"/g, "")
    .replace(/usg=[\w-]+/g, "")
    .replace(/h\.[a-z0-9]{8,}/g, "h.X");
  // as fotos aparecem no HTML na mesma ordem da página
  const assinaturas: string[] = new Array(fotos.length);
  const fila = fotos.map((u, i) => [u, i] as const);
  await Promise.all(Array.from({ length: 8 }, async () => { while (fila.length) { const [u, i] = fila.shift()!; assinaturas[i] = await inicioDaFoto(u); } }));
  const erros = assinaturas.filter((a) => a.startsWith("erro")).length;
  return { estrutura: sha(corpo), fotos: sha(assinaturas.join("|")), nFotos: fotos.length, erros, html, assinaturas };
}

if (import.meta.main) {
  for (const s of process.argv.slice(2)) {
    const a = await digital(s), b = await digital(s);
    const igual = a.estrutura === b.estrutura && a.fotos === b.fotos;
    console.log(s.padEnd(22), `${a.estrutura}/${a.fotos}`, igual ? "ESTÁVEL" : `MUDA SOZINHO (${b.estrutura}/${b.fotos})`, `${a.nFotos} fotos, ${a.erros} erros`);
  }
  console.log("menu:", (await menu()).map((m) => m.texto).join(" | "));
}
