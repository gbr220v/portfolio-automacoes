// cobranca.ts — quando sai a lista de cobrança do vigia do chat (sem rede; testado em cobranca.test.ts).
//
// 26/11/2026: a cobrança de 15 em 15 min POR CLIENTE (e de 2 em 2 h depois de 24 h, inclusive de madrugada) deu ~600
// mensagens em 1,5 dia para cada um que recebe; um cliente sozinho gerou 60. Decisões (26/11/2026):
//   - "Lista única": em vez de uma cobrança por cliente, UMA mensagem com todos que estão esperando; a lista anterior é apagada.
//   - "Marcos + nada à noite": a lista sai quando alguém cruza 30 min, 1 h, 2 h ou 4 h de espera; depois disso, 1 vez por dia,
//     na lista da manhã (7 h). Das 22 h às 7 h não sai lista. O aviso do cliente novo continua saindo na hora.

export const MARCOS_MIN = [30, 60, 120, 240];
export const NOITE = { de: 22, ate: 7 };

/** Quantos marcos a espera já cruzou (0 = menos de 30 min; 4 = 4 h ou mais). */
export const marcoDe = (min: number) => MARCOS_MIN.filter((m) => min >= m).length;
export const ehNoite = (hora: number) => hora >= NOITE.de || hora < NOITE.ate;

/** Cliente esperando: minutos de espera e o marco que já entrou numa lista (ou no aviso novo). */
export type Espera = { min: number; marco?: number };

/**
 * "manha" = primeira rodada do dia fora da madrugada (lista de todos; é a cobrança do dia de quem passou de 4 h);
 * "marco" = alguém cruzou um marco depois da última lista; null = não manda nada.
 * `esperas` não inclui quem acabou de ganhar o aviso novo nesta rodada.
 */
export function quandoCobrar(esperas: Espera[], hora: number, hoje: string, listaManha?: string): "manha" | "marco" | null {
  if (!esperas.length || ehNoite(hora)) return null;
  if (listaManha !== hoje) return "manha";
  return esperas.some((e) => marcoDe(e.min) > (e.marco ?? 0)) ? "marco" : null;
}
