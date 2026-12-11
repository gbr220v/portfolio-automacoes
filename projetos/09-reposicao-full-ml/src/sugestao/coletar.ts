// Coleta, só leitura: pedidos de 90 dias do ML (contas B e A) e a planilha de estoque. Salva em dados\.
//   bun coletar.ts            (janelas até ontem; FIM=AAAA-MM-DD para outro fim)
import { mkdirSync } from "node:fs";
import { conectar, chamar } from "../../../../compartilhado/canais/mercadolivre.ts";
import { lerEstoque } from "../../../../compartilhado/planilha.ts";
import { DADOS, JAN } from "./base.ts";

mkdirSync(DADOS, { recursive: true });
const [de, ate] = JAN.d90;
// o offset do /orders/search tem teto: fatias de ~15 dias
const fatias: [string, string][] = [];
for (let t = Date.parse(`${de}T00:00:00-03:00`); t <= Date.parse(`${ate}T00:00:00-03:00`); t += 15 * 86400e3) {
  const a = new Date(t - 3 * 3600e3).toISOString().slice(0, 10);
  const b = new Date(Math.min(t + 14 * 86400e3, Date.parse(`${ate}T00:00:00-03:00`)) - 3 * 3600e3).toISOString().slice(0, 10);
  fatias.push([a, b]);
}
for (const conta of ["B", "A"]) {
  const con = await conectar(conta);
  const todos: any[] = [];
  for (const [a, b] of fatias) {
    let offset = 0, total = 1;
    while (offset < total) {
      const r = await chamar(con, "GET", "/orders/search", {
        seller: con.token.user_id, "order.date_created.from": `${a}T00:00:00.000-03:00`, "order.date_created.to": `${b}T23:59:59.999-03:00`,
        sort: "date_asc", limit: 50, offset,
      });
      total = r.paging.total; todos.push(...r.results); offset += 50;
    }
  }
  await Bun.write(`${DADOS}/pedidos-${conta}.json`, JSON.stringify(todos));
  console.log(`${conta}: ${todos.length} pedidos de ${de} a ${ate}`);
}
const p = await lerEstoque();
await Bun.write(`${DADOS}/estoque-planilha.json`, JSON.stringify(p));
console.log(`planilha "${p.planilha}", alterada em ${new Date(p.atualizada).toLocaleString("pt-BR")}`);
