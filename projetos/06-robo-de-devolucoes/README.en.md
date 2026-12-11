# Returns robot: ERP credit notes matched with each marketplace's return reason

> Logging returns in the monthly spreadsheet was manual work, and the reason for each return was scattered across five
> channels. The robot reads the return invoices from the ERP, fetches the reason from each marketplace's API, fills the
> spreadsheet without ever duplicating a row, and produces the biweekly exchanges report on its own.

**Stack:** Bun + TypeScript · Google Apps Script (Web App) · SoftUp ERP, Mercado Livre, TikTok Shop, Dafiti and Shopee
APIs · Playwright over the Chrome DevTools Protocol (invoice issuing) · **Runs on:** Linux VPS, systemd timer every day
at 10 a.m.; invoice issuing runs on a PC with Chrome logged into the ERP · **In production since:** 10/2026

## The problem

- Every return produces a **return invoice** (a Brazilian electronic tax document, NF-e) in **SoftUp**, the company's
  ERP. That invoice is the official source: date, amount (which becomes a tax deduction), SKU and the key of the
  original sales invoice.
- The monthly sales spreadsheet has a **DEVOLUCAO TROCAS** tab (returns and exchanges): one row per returned item,
  with channel, order, reason and amount. The exchange and return rate per product and per channel comes from it.
- The reason is not on the invoice. It lives in each marketplace, each in its own format: a claim on Mercado Livre, a
  return on TikTok, a zipped file in Dafiti's documents area, a reason code plus the buyer's free text on Shopee.
- Logging everything by hand ran late, and Mercado Livre's status was misleading: when a claim ends in a return, ML
  **cancels** the order. Real returns showed up as "cancelled" and dropped out of the rate.
- The ERP API can query invoices but **cannot issue** a return invoice. That can only be done through the UI.

## The solution

- **Daily robot (`src/robo.ts`).** Reads the return invoices from the last 10 days in the ERP, across every login
  (one per company tax ID). Each item becomes a row in the tab of **the invoice's month**. The reason comes, in this
  order, from what the team wrote in the invoice's additional information field (it wins, because it was confirmed
  with the customer) and, failing that, from the channel's API. Without `--gravar`, the robot only shows what it
  would do.
- **DEVOLUÇÕES A CAMINHO tab (returns on the way).** Rebuilt every day with the returns opened on the channels in the
  last 45 days that have no invoice yet. When one of them arrives, the row turns orange and an e-mail goes out.
- **Biweekly report (`src/fechamento.ts`).** On the 16th it produces the 1st–15th half; on the 1st, the second half
  and the full month. It exports the tab, pulls the period's sales from the ERP, runs the company's exchanges
  analysis generator and e-mails the result. If the server is down on one of those days, it catches up on the next
  run, because it checks which reports are still missing from the folder.
- **Invoice issuing (`src/emitir/`).** Since the API cannot issue, a script drives the ERP's UI in an already
  logged-in Chrome, checks the generated invoice and only then transmits it to SEFAZ (the state tax authority).

## How it works

```mermaid
flowchart LR
  ERP[SoftUp: return invoices] --> R[robo.ts]
  ML[ML claims] --> R
  TT[TikTok returns] --> R
  DF[Dafiti status file] --> R
  SP[Shopee returns] --> R
  R -->|motivos.ts + plano.ts| WA[Apps Script Web App]
  WA --> PL[(Monthly spreadsheet)]
  PL --> F[fechamento.ts]
  F -->|biweekly report| EM[E-mail]
  CH[Chrome logged into the ERP] -->|tela.mjs over CDP| ERP
```

## Technical decisions worth highlighting

1. **End-to-end idempotency.** Google sometimes returns an error after the write has already happened, and the robot
   retries. Every call to the Web App carries an `id`, and a retry with the same `id` gets the response stored in
   `CacheService` instead of running again (split into parts, because the cache holds up to 100 KB per item). The
   check runs inside a lock (`LockService`): the retry waits for the first call to finish. On top of that, every row
   the robot writes carries the mark `[robô] NF dev <nº>`, and an invoice that already has the mark is never written
   again. This protection came from a real incident on day one, when 15 rows were written twice.
2. **Never overwrite the team.** For an order the team has already logged, only **empty** cells are filled in. If the
   team put the full invoice amount on one of the order's rows, the robot does not fill the amount on the others,
   because the tax deduction would be counted twice.
3. **Mercado Livre's cancellation rule.** ML cancels the order when a claim ends in a return or exchange. The fixed
   rule: if the product was **delivered**, the claim's reason applies; only an order cancelled **without delivery** is
   logged as "cancelled"; a package that came back undelivered becomes "delivery failure".
4. **Reasons translated into the spreadsheet's list.** `motivos.ts` maps each channel's code to the tab's dropdown
   list. On Shopee, the buyer's free text splits the generic "didn't fit" into "too big" and "too small". Dafiti's
   status file arrives as a zip; the robot inflates it in memory with `inflateRawSync` and reads the CSV, with no
   third-party library.
5. **Issuing through the UI, with checks before transmitting.** The script connects over CDP to an already logged-in
   Chrome (port bound to 127.0.0.1) and only accepts single-item sales whose variation on screen matches the SKU. On
   the review screen it requires purpose "Return", CFOP 1.202 or 2.202 (the fiscal operation codes for a sales return)
   and the sale amount; if anything does not match, it stops without transmitting. An invoice generated but not
   transmitted is never generated again (that would skip a number in the fiscal sequence): a separate command
   finishes it.
6. **Preview by default and a single formatting.** Without `--gravar`, nothing is written. On every run the Web App
   resets the data rows to the same font and alignment and reapplies the dropdown on the reason column, without
   touching the header or the summary rows.

## Results

- With the cancellation rule fixed, 92 returns and exchanges surfaced among one month's 116 "cancelled" orders; they
  had been left out of the rate.
- The month before the robot was rebuilt from the invoices: 313 rows written in one run, without duplicating what the
  team had already logged.
- The biweekly exchanges report is no longer assembled by hand: it goes out on its own on the 1st and the 16th and
  arrives by e-mail.
- The returns-on-the-way tab shows what is still coming back, and each arrival becomes an e-mail.
- First batch of invoices issued through the UI: 5 invoices, all authorized by SEFAZ.

## Files

| File | What it does |
|---|---|
| `src/robo.ts` | Main program: reads the invoices, fetches the reasons, decides what to write, rebuilds the on-the-way tab and e-mails on failure |
| `src/softup.ts` | Return invoices from the ERP API, the sale behind each invoice, the free text in the invoice XML and the channel from the order code |
| `src/canais.ts` | Mercado Livre claims, TikTok and Shopee returns, and Dafiti's status file (zip/CSV) |
| `src/motivos.ts` | Translates each channel's reason into the spreadsheet's list |
| `src/plano.ts` | Decides what to write: new row, empty cell to fill, robot mark, months to read |
| `src/fechamento.ts` | Biweekly and monthly exchanges report |
| `src/teste.test.ts` | Tests with fictitious data: reasons, Dafiti zip/CSV, what to write, report periods |
| `src/teste-ambiente.ts` | Test setup (fictitious ERP key; the tests call no API) |
| `src/webapp/robo-devolucoes.gs` | Apps Script Web App that reads and writes the spreadsheet (shared secret, lock and idempotency) |
| `src/emitir/achar.ts` | Finds the sale by its sales invoice number and tells whether it already has a return (read-only) |
| `src/emitir/tela.mjs` | Drives the ERP UI through Chrome (Playwright over CDP): view, issue, review and transmit |
| `src/emitir/conferir.ts` | Checks the invoice number, the returned sale's key and the SEFAZ status through the API |
| `../../compartilhado/planilha.ts` | Web App client (read, write, export the tab, send e-mail) |
| `../../compartilhado/softup-config.ts` | ERP API keys, read from outside the code |
