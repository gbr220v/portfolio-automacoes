// Converte as fotos guardadas pelo extrair.mjs (cache-imagens/<chave>.img) em WebP leve, em várias larguras
// Entrada: dados/site.json (fotos como "foto:<chave>")   Saída: dist/img/<chave>-<largura>.webp + dados/imagens.json
import sharp from "sharp";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

const RAIZ = join(import.meta.dir, "..");
const site = JSON.parse(readFileSync(join(RAIZ, "dados", "site.json"), "utf8"));
const CACHE = join(RAIZ, "cache-imagens");
const DIST = join(RAIZ, "dist", "img");
mkdirSync(DIST, { recursive: true });
const MAPA_ARQ = join(RAIZ, "dados", "imagens.json");
const mapa: Record<string, any> = existsSync(MAPA_ARQ) ? JSON.parse(readFileSync(MAPA_ARQ, "utf8")) : {};
const LARGURAS = [400, 800, 1200, 1600];

// junta as fotos usadas, marcando as de fundo (capa), que ganham uma versão maior
const fotos = new Map<string, boolean>();
const add = (f: string | null | undefined, fundo = false) => { if (f?.startsWith("foto:")) { const k = f.slice(5); fotos.set(k, fundo || !!fotos.get(k)); } };
add(site.logo);
for (const p of Object.values<any>(site.paginas)) for (const s of p.secoes) {
  add(s.fundo, true);
  for (const c of s.colunas) for (const k of c.comps) { add(k.src); for (const sl of k.slides || []) add(sl); }
}

let novas = 0, faltando = 0, bytesWebp = 0;
const fila = [...fotos.entries()];
async function processar([k, fundo]: [string, boolean]) {
  const orig = join(CACHE, `${k}.img`);
  if (!existsSync(orig)) { faltando++; console.log("  falta no cache:", k); return; }
  const meta = await sharp(orig).metadata();
  const alvo = fundo ? [...LARGURAS, 2400] : LARGURAS;
  let larguras = alvo.filter((w) => w < meta.width! * 0.95);
  larguras.push(Math.min(meta.width!, alvo[alvo.length - 1])); // a maior é o tamanho real (sem ampliar)
  larguras = [...new Set(larguras)].sort((a, b) => a - b);
  for (const w of larguras) {
    const destino = join(DIST, `${k}-${w}.webp`);
    if (!existsSync(destino)) {
      await sharp(orig).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: 80, effort: 5 }).toFile(destino);
      novas++;
    }
    bytesWebp += Bun.file(destino).size;
  }
  mapa[k] = { w: meta.width, h: meta.height, larguras };
}
await Promise.all(Array.from({ length: 6 }, async () => { while (fila.length) await processar(fila.shift()!); }));
writeFileSync(MAPA_ARQ, JSON.stringify(mapa, null, 1));
console.log(`ok: ${fotos.size} fotos, ${novas} arquivos WebP novos, ${faltando} faltando | total WebP ${(bytesWebp / 1048576).toFixed(1)} MB`);
if (faltando) process.exit(1);
