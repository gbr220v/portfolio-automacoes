// Base comum da sugestão de envio ao FULL do ML: o que é venda, dia em SP, janelas e a chave do par físico.
import { join } from "node:path";
import { linhaDaPlanilha, converterSku, partes } from "../../../../compartilhado/regra-preco.ts";

export const DADOS = join(import.meta.dir, "dados");

/** Venda = pago, ou cancelado pelo ML depois da entrega (= devolução, segue contando), como no robô do FULL. */
export const ehVenda = (o: any) =>
  o.status === "paid" || o.status === "partially_refunded" ||
  (o.status === "cancelled" && (o.tags ?? []).includes("delivered") && o.cancel_detail?.code !== "shipment_not_delivered");

export const diaSP = (iso: string | number | Date) => new Date(new Date(iso).getTime() - 3 * 3600e3).toISOString().slice(0, 10);
const menos = (dia: string, n: number) => diaSP(Date.parse(`${dia}T12:00:00-03:00`) - n * 86400e3);

// janelas fechadas até ontem (ou até o dia de FIM=AAAA-MM-DD)
const FIM = process.env.FIM ?? menos(diaSP(Date.now()), 1);
export const JAN = {
  d30: [menos(FIM, 29), FIM],
  d90: [menos(FIM, 89), FIM],
  mes: [`${FIM.slice(0, 7)}-01`, FIM], // preço do mês corrente, para a margem
} as const;

export const dentro = (d: string, [a, b]: readonly [string, string]) => d >= a && d <= b;
export const dataBR = (d: string) => d.split("-").reverse().join("/");
export const skuNorm = (s: string) => converterSku(String(s ?? "").trim()).toUpperCase();

/** Par físico: linha da planilha de estoque + tamanho; fora da planilha, o próprio SKU. */
export function chaveFisica(sku: string) {
  const s = skuNorm(sku);
  const c = s ? linhaDaPlanilha(s) : null;
  const { tam } = partes(s);
  return { chave: c && tam ? `${c}|${tam.split("/").pop()}` : `sku:${s}`, linha: c, tam };
}
