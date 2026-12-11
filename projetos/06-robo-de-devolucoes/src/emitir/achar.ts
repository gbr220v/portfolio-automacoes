// Acha na SoftUp (login A) as vendas das NFs informadas e se já existe DEV. Só leitura.
//   bun achar.ts <nf>,<nf> [início AAAA-MM-DD] [fim AAAA-MM-DD]
import { configSoftup } from "../../../../compartilhado/softup-config.ts";
const cfg = configSoftup();
const emp = cfg.empresas.find((e) => e.id === "A")!;
const NFS = (process.argv[2] ?? "").split(",");
const [INI, FIM] = [process.argv[3] ?? "2026-11-20", process.argv[4] ?? "2026-12-09"];
async function pagina(p: number, extra: Record<string, unknown> = {}, ini = INI, fim = FIM) {
  const corpo = { Chave: emp.chave, Codigo_Apos: 0, Codigo_Ate: 0, Criada_Apos: ini, Criada_Ate: fim, PDVCodInterno: "", PessoaCNPJ: "", PessoaCPF: "",
    PDVFreteModalidade: "", PedidoLojaVirtualVarchar: "", NumPag: p, HoraApos: "00:00:00", HoraAte: "23:59:59", ListarVendas: true, ...extra };
  const r = await fetch(cfg.baseUrl + "/api_sgo/WSConsultaVendasPessoas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(120_000) });
  const j: any = await r.json(); return j.RetornoListaVendasPessoas?.vendas ?? [];
}
const achadas: any[] = []; const devs: any[] = [];
for (let p = 1; p <= 400; p++) {
  const vs = await pagina(p); if (!vs.length) break;
  for (const v of vs) {
    if (NFS.includes(String(v.PDVNumeroNFe ?? ""))) achadas.push(v);
    if (/\bDEV\b/i.test(String(v.PDVCodInterno ?? ""))) devs.push(v);
  }
}
for (const nf of NFS) {
  const v = achadas.find((x) => String(x.PDVNumeroNFe) === nf);
  if (!v) { console.log(`NF ${nf}: NÃO ACHADA no período`); continue; }
  const pedidos = [String(v.PedidoLojaVirtualVarchar ?? "").trim(), String(v.PedidoLojaVirtual ?? "").trim()].filter((x) => x && x !== "0");
  const dev = devs.filter((d) => (d.PDVNFeChaveDev && d.PDVNFeChaveDev === v.PDVNFEChavex) || pedidos.some((p) => p === String(d.PedidoLojaVirtualVarchar ?? "").trim() || p === String(d.PedidoLojaVirtual ?? "").trim()));
  // devolução pode ter sido emitida depois do período: consulta pelo pedido até hoje
  let devPed: any[] = [];
  for (const p of pedidos.slice(0, 1)) { devPed = (await pagina(1, { PedidoLojaVirtualVarchar: p }, "2025-06-01", "2026-12-09")).filter((d: any) => /\bDEV\b/i.test(String(d.PDVCodInterno ?? ""))); }
  console.log(JSON.stringify({ nf, venda: v.PDVNumero, data: String(v.PDVDataHora).slice(0, 16), canal: v.PDVCodInterno, status: v.PDVStatus ?? v.PDVSituacao, cfop: v.PDVCFOP, pedido: pedidos.join(" / "),
    cliente: String(v.PessoaRazaoSocial ?? "").trim(), total: v.PDVTotalGeral, comFrete: v.PDVTotalcomFrete,
    itens: (v.Itens ?? []).map((i: any) => `${i.ProdutoReferencia} x${i.PDVItemQuantidade} ${i.PDVItemValorVenda}`),
    chaveConfere: String(v.PDVNFEChavex ?? "").slice(-12), devJa: [...dev, ...devPed].map((d) => `${d.PDVCodInterno} venda ${d.PDVNumero} NF ${d.PDVNumeroNFe}`) }));
}
