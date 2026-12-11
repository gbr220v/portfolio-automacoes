// Servidor local só para conferir o site gerado: bun servir.ts [porta]
import { join } from "path";
const DIST = join(import.meta.dir, "..", "dist");
const porta = Number(process.argv[2] || 4321);
Bun.serve({
  port: porta,
  async fetch(req) {
    let caminho = decodeURIComponent(new URL(req.url).pathname);
    if (caminho.endsWith("/")) caminho += "index.html";
    const arq = Bun.file(join(DIST, caminho));
    if (await arq.exists()) return new Response(arq);
    const pasta = Bun.file(join(DIST, caminho, "index.html"));
    if (await pasta.exists()) return Response.redirect(caminho + "/", 301);
    return new Response(Bun.file(join(DIST, "404.html")), { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
console.log(`servindo dist/ em http://localhost:${porta}`);
