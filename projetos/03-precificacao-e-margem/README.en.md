# Pricing and real margin per sale

> For every sale on every marketplace, how much the channel actually deposits and how much is left after the cost of the pair, taxes and ads, with a single price table for every bot and a daily alert of the sales that lost money.

**Stack:** TypeScript (Bun), SQLite (`bun:sqlite`), Mercado Livre, Shopee, TikTok Shop, Dafiti, Amazon SP-API and Magalu APIs, Google Apps Script (spreadsheet Web App) · **Runs on:** Linux VPS: collection every day at 6:15 a.m. via a systemd timer, and the web panel as a service · **In production since:** November 2026 (single price table since December 2026)

## The problem

The business sells shoes on several marketplaces, with more than one account (company tax ID) on almost all of them.
The margin used to be calculated from each channel's public fee table, but what actually lands in the bank is different:

- the shipping the buyer pays sometimes comes in a payment separate from the order;
- the coupon the channel gives is taken from the store and returned in the fees;
- the fixed fee changes bracket depending on the price;
- returns, return shipping and the "deferred" amounts of some channels only settle weeks after the sale.

Nobody knew, sale by sale, how much was left. And there was a second problem, on the price side: the selling-price rule
(website price, Christmas price, fixed supplier prices, flip-flops, prices valid on a single channel) was **copied in two
modules**, and 44 scripts imported from one or the other. Changing a price meant editing two places and hoping both
copies stayed the same.

## The solution

A system in three parts:

1. **Net sale and margin.** One collector per channel reads, through the API, the fee the channel itself reported for
   each order and stores everything in a single format (`ItemVendido`) in a SQLite database. The margin of each sale is
   `payout − cost × pairs − tax − ads`. A web panel with login shows the margin per channel, account and product and lets
   you enter cost per SKU, parameters (tax rate), Dafiti ad spend, and see the account-level costs.
2. **Single price table.** A single engine (`tabela-precos/motor.ts`) and a rules file in JSON (data, not code), with
   tests. The two old modules now only re-export the names that come out of the engine; the 44 scripts did not change a
   single line. In this portfolio, the other projects import the rule through `compartilhado/regra-preco.ts`.
3. **Alerts.** Every morning the owner's daily summary receives yesterday's sales with a negative margin, grouped by
   channel, account and product, with the cause (shipped for free, ads, sold below the table, or the price does not
   cover it) and the price at which the sale would break even.

## How it works

```mermaid
flowchart LR
  CAN[Channel APIs<br/>ML, Shopee, TikTok,<br/>Dafiti, Amazon, Magalu] -->|real fee<br/>per order| COL[coletores/*.ts]
  ROT[rotina.ts<br/>daily, re-collects 40 days] --> COL
  COL -->|ItemVendido<br/>reconciled to the cent| DB[(SQLite)]
  PLA[Stock spreadsheet<br/>cost and website price] --> MAR
  ADS[ML ads<br/>per listing] --> MAR
  DB --> MAR[margem.ts]
  MAR --> PAI[servidor.ts<br/>panel with login]
  REG[regras.json] --> MOT[tabela-precos/motor.ts]
  PLA --> MOT
  MOT --> PRE[prejuizo.ts]
  MAR --> PRE
  PRE --> RES[owner's daily<br/>summary]
  MOT --> OUT[other bots<br/>regra-preco.ts]
```

1. The daily routine reads the cost of each product line from the stock spreadsheet (Google Sheets, through an Apps
   Script Web App) and calls the collector of each channel and account for the last 40 days.
2. Each collector returns one row per item sold: gross, store coupon, commission, fee, shipping, other and payout.
   Before saving, the routine checks that every row reconciles; a row that does not reconcile fails only that account,
   with a sample order in the log.
3. Saving is by key (channel, account, order, line): re-collecting updates, it does not duplicate. The forecast becomes
   settled over time, as the channel settles it.
4. The margin joins the sale with the cost (spreadsheet, or the cost entered on screen, which takes precedence), the
   tax (a parameter) and the ads (on ML, the month's spend on the listing divided by the pairs it sold that month; on
   Dafiti, the account's spend entered on screen, prorated by sales).
5. The price engine answers "what is the selling price of this SKU, on this channel, on this date", in this order:
   spreadsheet line (website price, or the Christmas price during that period) → fixed price from `regras.json` → error
   (goes to the list; no bot applies anything).
6. The loss alert compares the price sold with the table price on that day to find the cause.

## Technical decisions worth highlighting

- **Real fees, reconciled to the cent.** Every collector obeys the same invariant:
  `payout = gross − store coupon − commission − fee − shipping − other`. Whatever cannot be explained goes in the
  `detalhe` field with a name (`diferenca`, `nao_recebido`), never hidden in a rounding. Each collector was checked
  against the net amount the channel itself reports (on ML, the payment's net amount; on Shopee, the escrow order by
  order; on TikTok, the settlement).
- **Settled × forecast.** The `liquidado` flag separates the amount the channel has already settled from the forecast,
  which can still change with a return or an adjustment. That is why the routine re-collects 40 days every day and, on
  top of that, the older days that still have open paid sales (up to 120 days, 30 per run).
- **Channel pitfalls become code, with a date.** Examples: ML's date filter ignores the time zone (the collector fetches
  one extra day and removes duplicates by id); the buyer's shipping may come in a separate payment; a loss in transit
  covered by ML looks like a cancellation but is not (the refund does not come out of the store). Each case is commented
  in the collector.
- **The price rule as data, with an equivalence proof before switching.** Fixed prices live in a JSON file scoped by
  channel (`["ML"]`, `["OUTROS"]` or all); the engine only applies the order. Before switching, a proof script compared
  everything the scripts imported from the two old copies with what they would receive afterwards, across every SKU on
  the channels and 7 dates: **168,253 comparisons, zero differences**. In the negative test (two prices deliberately
  wrong) the proof flagged 1,916 differences. The old rule was frozen to answer dates before the switch, so the analysis
  of old sales did not change.
- **Compatibility through names.** The old modules became re-exports with the same names (`alvoDoSku`,
  `linhaDaPlanilha`, `converterSku`…): replacing the core did not require changing any of the scripts that imported them.
- **A small, locked-down panel.** `Bun.serve` with server-rendered HTML, no framework; passwords only as an argon2 hash
  (`Bun.password`), with the same response time whether the user exists or not; session in an `HttpOnly`,
  `SameSite=Strict` cookie; the service listens only on 127.0.0.1 and a reverse proxy publishes it over HTTPS.

## Results

- 6 channels and 14 accounts with the net sale collected every day, from each order's real fee. In the November 2026
  check, the settled orders matched the channel in every case tested (for example, 156 out of 156 on Shopee and 352 out
  of 352 on one TikTok account).
- Costs that do not belong to an order (monthly fee, penalty, studio fee, the down payment for Dafiti's FULL, that is,
  for stock kept in the channel's warehouse) summed by channel, account, month and type, outside the per-sale margin.
- The price rule in a single place: a price changes in one file, the tests run, and the 44 scripts start using it.
- In the first month measured, the alert flagged 261 loss-making sales, about three quarters of them on Mercado Livre,
  each with its cause and break-even price: it became a list of actions (review a listing's ads, find a coupon, raise
  the price on a channel).

## Files

| File | What it does |
|---|---|
| `src/tipos.ts` | Single sale format (`ItemVendido`), the reconciliation check and the proportional split across items |
| `src/base.ts` | SQLite database (WAL), items table and keyed upsert (re-collecting updates, does not duplicate) |
| `src/coletores/ml.ts` | Mercado Livre: payment charges, buyer shipping paid separately, FULL shipments, covered losses |
| `src/coletores/shopee.ts` | Shopee: escrow order by order |
| `src/coletores/tiktok.ts` | TikTok Shop: statement transactions per order and the forecast for unsettled ones |
| `src/coletores/dafiti.ts` | Dafiti: financial transactions (regular and FULL sales) |
| `src/coletores/amazon.ts` | Amazon SP-API: released and deferred transactions |
| `src/coletores/magalu.ts` | Magalu: financial-analysis transactions |
| `src/coletar.ts` | Collects one channel and account by hand, stopping if a row does not reconcile, repeats or falls outside the period |
| `src/rotina.ts` | Daily routine: spreadsheet costs, collection of every account, ML ads, account costs and a result e-mail |
| `src/margem.ts` | Margin per sale: cost (spreadsheet or screen), tax, ads; parameters and manually entered costs |
| `src/ads.ts` | ML ad spend per listing in the month |
| `src/externo.ts` | ML advertiser ids (from environment variables), which in the real system came from the ads bot |
| `src/custos-conta.ts` | Account costs outside sales (Dafiti and Amazon) per month and type |
| `src/prejuizo.ts` | The day's loss-making sales, with the cause and break-even price; text for the daily summary |
| `src/servidor.ts` | Web panel with login |
| `src/usuarios.ts` | Panel users (password only as a hash) and sessions |
| `src/tabela-precos/motor.ts` | The selling-price rule for every channel |
| `src/tabela-precos/mapa.ts` | Old SKU → new SKU, reference/color/size and the status of each variation on the promotions map |
| `src/tabela-precos/tiktok.ts` | What is TikTok-only: fixed price for a period and per-store margin |
| `src/tabela-precos/historico.ts` | Entry point of the frozen old rule (in the portfolio it only returns an error: the old prices are real) |
| `src/tabela-precos/regras.exemplo.json` | Example rules, in the same format as the real file (made-up values) |
| `src/tabela-precos/planilha.exemplo.json` | Example website and Christmas prices, as they would come from the spreadsheet (made-up values) |
| `src/tabela-precos/motor.test.ts` | Tests for the price rule (`bun test`) |
| `src/prejuizo.test.ts` | Tests for the loss cause and the summary text |
| `src/custos-conta.test.ts` | Tests for the classification and sum of account costs |
| `src/systemd/` | systemd units: daily routine (service + timer) and panel |
| `../../compartilhado/regra-preco.ts` | Re-exports the price rule for the other projects |
