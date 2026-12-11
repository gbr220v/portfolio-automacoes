// Notas de devolução (registros DEV) da SoftUp: a espinha do robô.
// Cada DEV é a nota fiscal de devolução que a equipe emite quando processa a volta: traz a data, o valor
// exato (base do imposto abatido), o SKU, o cliente e a chave da nota de venda (PDVNFeChaveDev).
// Pegadinhas da API: o filtro por pedido é feito no servidor, PDVCodInterno casa exato e a consulta por pedido
// devolve a venda E a DEV.
import { configSoftup } from "../../../compartilhado/softup-config.ts";

// as chaves da API vêm de compartilhado/softup-config.ts (fora do código)
const cfg = configSoftup();

/** Venda mais antiga que ainda pode virar devolução (já houve volta de venda com 211 dias). */
export const INICIO_VENDAS = "2025-06-01";

export type Login = "A" | "B" | "C" | "SITE_A" | "SITE_D";
export const CONTA_DO_LOGIN: Record<Login, string> = {
  A: "Loja A",
  B: "Loja B",
  C: "Loja C",
  SITE_A: "Loja A",
  SITE_D: "Loja D",
};

export interface ItemDev { sku: string; qtd: number; valor: number }
export interface NotaDev {
  login: Login;
  codigo: string; // PDVCodInterno, ex.: "DEV ML"
  canal: string; // como na lista da coluna C ("Mercado Livre", "Dafiti"...); "" se não reconhecido
  numero: number; // PDVNumero da DEV
  nfe: string; // número da NF de devolução
  data: string; // AAAA-MM-DD (PDVDataHora da DEV)
  cliente: string;
  pedVar: string; // PedidoLojaVirtualVarchar
  ped: string; // PedidoLojaVirtual
  total: number;
  chaveVenda: string; // chave da NF de venda que a DEV devolve
  xml: string; // link público do XML da nota (S3 da SoftUp)
  itens: ItemDev[];
}
export interface VendaOriginal { data: string; pedidoWeb: string; numero: number }

/** "DEV ML" → "Mercado Livre" etc. Devolve "" para código desconhecido (o robô avisa). */
export function canalDoCodigo(codigo: string): string {
  const c = codigo.toUpperCase().replace(/\bDEV\b/g, "").trim();
  if (/^ML\b|MELI|MERCADO/.test(c)) return "Mercado Livre";
  if (/DAF/.test(c)) return "Dafiti";
  if (/TIK/.test(c)) return "TikTok";
  if (/NETS/.test(c)) return "Netshoes";
  if (/SHE/.test(c)) return "Shein";
  if (/SHOP/.test(c)) return "Shopee";
  if (/MAGA/.test(c)) return "Magalu";
  if (/AMAZ/.test(c)) return "Amazon";
  if (/LOJA|SITE/.test(c)) return "Site";
  return "";
}

export const ehDev = (codigo: unknown) => /\bDEV\b/i.test(String(codigo ?? ""));

async function consultar(login: Login, filtros: Record<string, unknown>, ini: string, fim: string, pagina = 1): Promise<any[]> {
  const emp = cfg.empresas.find((e) => e.id === login);
  if (!emp) throw new Error(`SoftUp: sem chave para o login ${login}`);
  const corpo = {
    Chave: emp.chave, Codigo_Apos: 0, Codigo_Ate: 0, Criada_Apos: ini, Criada_Ate: fim,
    PDVCodInterno: "", PessoaCNPJ: "", PessoaCPF: "", PDVFreteModalidade: "", PedidoLojaVirtualVarchar: "",
    NumPag: pagina, HoraApos: "00:00:00", HoraAte: "23:59:59", ListarVendas: true, ...filtros,
  };
  // a SoftUp tem dias de timeout (23 e 26/09/2026): 3 tentativas com espera crescente
  for (let tentativa = 1; ; tentativa++) {
    try {
      const r = await fetch(cfg.baseUrl + "/api_sgo/WSConsultaVendasPessoas", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corpo), signal: AbortSignal.timeout(120_000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const ret = ((await r.json()) as any).RetornoListaVendasPessoas ?? {};
      if (ret.error) throw new Error(String(ret.error));
      return ret.vendas ?? [];
    } catch (e) {
      if (tentativa >= 3) throw new Error(`SoftUp ${login} falhou 3 vezes: ${(e as Error).message}`);
      await Bun.sleep(5000 * tentativa);
    }
  }
}

function paraNota(login: Login, v: any): NotaDev {
  return {
    login,
    codigo: String(v.PDVCodInterno ?? ""),
    canal: canalDoCodigo(String(v.PDVCodInterno ?? "")),
    numero: Number(v.PDVNumero),
    nfe: String(v.PDVNumeroNFe ?? ""),
    data: String(v.PDVDataHora ?? "").slice(0, 10),
    cliente: String(v.PessoaRazaoSocial ?? "").trim(),
    pedVar: String(v.PedidoLojaVirtualVarchar ?? "").trim(),
    ped: String(v.PedidoLojaVirtual ?? "").trim(),
    total: Number(v.PDVTotalGeral ?? 0),
    chaveVenda: String(v.PDVNFeChaveDev ?? ""),
    xml: String(v.PDVNFeLinkXMLS3 ?? ""),
    itens: (v.Itens ?? []).map((i: any) => ({
      sku: String(i.ProdutoReferencia ?? "").replace(/-INATIVO$/i, "").trim(),
      qtd: Number(i.PDVItemQuantidade ?? 0),
      valor: Number(i.PDVItemValorVenda ?? 0) * Number(i.PDVItemQuantidade ?? 1),
    })),
  };
}

/** Todas as notas de devolução emitidas no período, em todos os logins. */
export async function listarDevs(ini: string, fim: string, avisos: string[]): Promise<NotaDev[]> {
  const notas: NotaDev[] = [];
  for (const emp of cfg.empresas) {
    const login = emp.id as Login;
    try {
      for (let p = 1; p <= 300; p++) {
        const vendas = await consultar(login, {}, ini, fim, p);
        if (!vendas.length) break;
        for (const v of vendas) if (ehDev(v.PDVCodInterno)) notas.push(paraNota(login, v));
      }
    } catch (e) {
      avisos.push(`SoftUp ${login}: ${(e as Error).message} — as devoluções desse login ficaram de fora desta rodada.`);
    }
  }
  return notas.sort((a, b) => a.data.localeCompare(b.data) || a.numero - b.numero);
}

/** Todos os registros (venda e DEV) de um pedido. `campo` = filtro do servidor. */
export async function registrosDoPedido(login: Login, campo: "PedidoLojaVirtualVarchar" | "PedidoLojaVirtual", pedido: string, ate: string) {
  if (!pedido) return [];
  return consultar(login, { [campo]: pedido }, INICIO_VENDAS, ate);
}

const pedidoWebDaObs = (obs: unknown) => String(obs ?? "").match(/Pedido Web N\S*\s*:?\s*([A-Za-z0-9]+)/i)?.[1] ?? "";

/** A venda que a DEV devolve: data (PDVDataHora) e o nº do pedido no canal ("Pedido Web N°" da observação). */
export async function vendaDaNota(n: NotaDev): Promise<VendaOriginal | null> {
  for (const [campo, pedido] of [["PedidoLojaVirtualVarchar", n.pedVar], ["PedidoLojaVirtual", n.ped]] as const) {
    const regs = (await registrosDoPedido(n.login, campo, pedido, n.data)).filter((v) => !ehDev(v.PDVCodInterno));
    if (!regs.length) continue;
    const venda = regs.find((v) => n.chaveVenda && v.PDVNFEChavex === n.chaveVenda) ?? regs[0];
    return { data: String(venda.PDVDataHora ?? "").slice(0, 10), pedidoWeb: pedidoWebDaObs(venda.PDVObservacao), numero: Number(venda.PDVNumero) };
  }
  return null;
}

/**
 * O que a equipe escreveu nos "dados complementares" da nota (XML: infAdFisco e infCpl), sem o texto que a
 * SoftUp põe sozinha ("TOTAL APROXIMADO DE TRIBUTOS ... - Pedido Web Nº ... -"). Desde 05/10/2026 a equipe
 * escreve ali o motivo da devolução (1º caso: uma nota do site, "Nao quer mais o produto -"). Vazio = não escreveu.
 */
export function textoLivreDoXml(xml: string): string {
  const campos = [...xml.matchAll(/<(infAdFisco|infCpl)>([^<]*)<\/\1>/g)].map((m) => m[2]).join(" ");
  const texto = campos
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/TOTAL APROXIMADO DE TRIBUTOS.*?FEDERAIS\s*R\$\s*[\d.,]+/gi, " ")
    .replace(/Pedido Web N\S*\s*:?\s*[A-Za-z0-9]+/gi, " ")
    .replace(/(^|\s)[-–|;]+(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–.,;:]+|[\s\-–.,;:]+$/g, "")
    .trim();
  // rótulo genérico não é motivo: 22 das 365 notas de set–out/2026 tinham só "DEVOLUÇÃO" (e variações como "DEVOLUÇAÕ")
  const generico = texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z ]/g, "").trim();
  return /^(NOTA (FISCAL )?(DE )?)?(DEVOLU[A-Z]*|DEV|TROCA|ESTORNO|RETORNO)( DE (MERCADORIA|VENDA|PRODUTO))?$/.test(generico) ? "" : texto;
}

export async function textoLivreDaNota(n: NotaDev): Promise<string> {
  if (!n.xml) return "";
  const r = await fetch(n.xml, { signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`XML da NF ${n.nfe}: HTTP ${r.status}`);
  return textoLivreDoXml(await r.text());
}

/** Já existe nota de devolução para esse pedido? (usado na lista "a caminho") */
export async function temDev(login: Login, campo: "PedidoLojaVirtualVarchar" | "PedidoLojaVirtual", pedido: string, ate: string) {
  return (await registrosDoPedido(login, campo, pedido, ate)).some((v) => ehDev(v.PDVCodInterno));
}
