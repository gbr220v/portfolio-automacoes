import { test, expect } from "bun:test";
import { marcoDe, ehNoite, quandoCobrar } from "./cobranca.ts";

test("marcos de 30 min, 1 h, 2 h e 4 h", () => {
  expect([0, 29, 30, 59, 60, 119, 120, 239, 240, 5000].map(marcoDe)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
});

test("madrugada é das 22 h às 7 h", () => {
  expect([21, 22, 23, 0, 6, 7].map(ehNoite)).toEqual([false, true, true, true, true, false]);
});

test("ninguém esperando ou madrugada: não manda", () => {
  expect(quandoCobrar([], 10, "2026-11-26", "2026-11-26")).toBeNull();
  expect(quandoCobrar([{ min: 300, marco: 1 }], 23, "2026-11-26", "2026-11-26")).toBeNull();
  expect(quandoCobrar([{ min: 300, marco: 1 }], 3, "2026-11-27", "2026-11-26")).toBeNull();
});

test("lista da manhã: 1ª rodada do dia depois das 7 h, uma vez só", () => {
  expect(quandoCobrar([{ min: 900, marco: 4 }], 7, "2026-11-27", "2026-11-26")).toBe("manha");
  expect(quandoCobrar([{ min: 900, marco: 4 }], 8, "2026-11-27", "2026-11-27")).toBeNull();
});

test("marco cruzado depois da última lista manda; sem marco novo, não", () => {
  expect(quandoCobrar([{ min: 31, marco: 0 }], 10, "2026-11-26", "2026-11-26")).toBe("marco");
  expect(quandoCobrar([{ min: 45, marco: 1 }], 10, "2026-11-26", "2026-11-26")).toBeNull();
  expect(quandoCobrar([{ min: 45, marco: 1 }, { min: 125, marco: 2 }], 10, "2026-11-26", "2026-11-26")).toBe("marco");
});

test("passou de 4 h: só a lista da manhã cobra de novo", () => {
  expect(quandoCobrar([{ min: 600, marco: 4 }], 15, "2026-11-26", "2026-11-26")).toBeNull();
  expect(quandoCobrar([{ min: 1500, marco: 4 }], 7, "2026-11-27", "2026-11-26")).toBe("manha");
});

test("a conta: um cliente esperando 15 h de dia gera 4 listas, não 60", () => {
  let marco = 0, listas = 0;
  for (let min = 1; min <= 900; min++) {
    if (quandoCobrar([{ min, marco }], 12, "2026-11-26", "2026-11-26")) { listas++; marco = marcoDe(min); }
  }
  expect(listas).toBe(4);
});
