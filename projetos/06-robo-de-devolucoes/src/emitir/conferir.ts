// Confere pela API as DEVs criadas hoje: nº da NF, chave da venda devolvida e cStat do XML (100 = autorizada).
//   bun conferir.ts <lançamento> [<lançamento> ...]
import { configSoftup } from "../../../../compartilhado/softup-config.ts";
const cfg = configSoftup(); const emp = cfg.empresas.find((e) => e.id === "A")!;
const lancs = process.argv.slice(2);
const HOJE = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
let vs: any[] = []; for (let p = 1; p <= 50; p++) {
  const rr = await fetch(cfg.baseUrl + "/api_sgo/WSConsultaVendasPessoas", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Chave: emp.chave, Codigo_Apos: 0, Codigo_Ate: 0, Criada_Apos: HOJE, Criada_Ate: HOJE, PDVCodInterno: "", PessoaCNPJ: "", PessoaCPF: "",
      PDVFreteModalidade: "", PedidoLojaVirtualVarchar: "", NumPag: p, HoraApos: "00:00:00", HoraAte: "23:59:59", ListarVendas: true }) });
  const v = ((await rr.json()) as any).RetornoListaVendasPessoas?.vendas ?? []; if (!v.length) break; vs.push(...v);
}
for (const l of lancs) {
  const v = vs.find((x) => String(x.PDVNumero) === l);
  if (!v) { console.log(`lançamento ${l}: ainda não aparece na API`); continue; }
  let cstat = "sem XML";
  if (v.PDVNFeLinkXMLS3) { const x = await (await fetch(v.PDVNFeLinkXMLS3)).text(); cstat = x.match(/<protNFe[\s\S]*?<cStat>(\d+)<\/cStat>[\s\S]*?<xMotivo>([^<]*)/)?.slice(1).join(" ") ?? "XML sem protocolo"; }
  console.log(`lançamento ${l}: ${v.PDVCodInterno} | NF ${v.PDVNumeroNFe} | status ${v.PDVStatus ?? "?"} | devolve chave …${String(v.PDVNFeChaveDev ?? "").slice(-12)} | ${(v.Itens ?? []).map((i: any) => i.ProdutoReferencia).join(",")} | R$ ${v.PDVTotalGeral} | SEFAZ: ${cstat}`);
}
