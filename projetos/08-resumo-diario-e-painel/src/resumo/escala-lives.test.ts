// bun test escala-lives.test.ts — o lembrete da Escala das lives no resumo do dono
import { expect, test } from "bun:test";
import { lembreteEscala } from "./escala-lives.ts";

const aviso = (lives: string[]) => `${lives.length} live(s) sem apresentador na Escala: ${lives.join("; ")}.`;

test("com a Escala em dia (ou sem leitura) não sai lembrete", () => {
  expect(lembreteEscala(null)).toEqual([]);
  expect(lembreteEscala({ atualizado: "03/12/2026 08:10", avisos: ["24 live(s) aguardando o gasto de GMV Max (a comissão delas aparece quando ele chegar)."] })).toEqual([]);
});

test("mostra quantas faltam, a mais antiga, até 6 lives e o resto em número", () => {
  const lives = ["27/11 10:22–12:46 Loja A", "27/11 12:11–14:29 Loja A Atendimento", "29/11 18:16–20:01 Loja A Atendimento", "01/12 07:40–09:43 Loja A Atendimento",
    "02/12 11:19–13:03 Loja A", "02/12 11:19–13:03 Loja A Atendimento", "02/12 15:00–16:00 Loja A", "02/12 19:00–20:00 Loja A"];
  const r = lembreteEscala({ atualizado: "03/12/2026 08:10", avisos: ["outro aviso", aviso(lives)] });
  expect(r[0]).toContain("<b>8 lives sem apresentador</b>, a mais antiga de 27/11");
  expect(r.filter((l) => l.startsWith("• "))).toHaveLength(7);
  expect(r).toContain("• e mais 2");
  expect(r.at(-1)).toBe("<i>Leitura do robô das lives de 03/12/2026.</i>");
});

test("uma live só: no singular", () => {
  const r = lembreteEscala({ avisos: [aviso(["02/12 11:19–13:03 Loja A"])] });
  expect(r[0]).toContain("<b>1 live sem apresentador</b>");
  expect(r[1]).toContain("a comissão dela não é calculada");
  expect(r).toHaveLength(3);
});
