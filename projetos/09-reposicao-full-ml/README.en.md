# Mercado Livre FULL: sales, restocking and shipment plan

> Three pieces around Mercado Livre's FULL: a bot that posts FULL sales to the monthly spreadsheet on its own, a daily per-size restocking alert, and a suggestion of what to send, based on each listing's conversion rate, the complete size run and the store's own stock.

**Stack:** TypeScript (Bun), Mercado Livre API, ExcelJS, Google Apps Script (spreadsheet Web App) · **Runs on:** Linux VPS, systemd timer every day at 7:15 a.m. (bot + alert); the shipment suggestion runs on demand · **In production since:** October 2026 (alert and suggestion since November 2026)

## The problem

**FULL** is Mercado Livre's fulfillment service: the store sends the pairs to ML's distribution center, which stores,
picks and delivers them. The listing gets fast delivery and usually sells more, but three new jobs show up:

1. **Posting the sales.** The monthly sales spreadsheet has the **CANAIS tab**, with a block of columns (quantity and
   value per day) for each channel and account. The other blocks are filled by a bot that reads orders from the ERP
   (**SoftUp**, through which marketplace orders flow), but FULL orders do not go through the ERP: the team typed them in.
2. **Restocking in time.** On FULL, a size that runs out there becomes **inactive** and the listing stops selling that
   size. Shoes need the complete size run.
3. **Deciding what to send.** The stock sent is tied to the listing, comes out of the store's own stock (which also
   supplies the other channels) and must not leave the store without pairs.

## The solution

- **`robo.ts` (FULL sales in the spreadsheet).** Fetches each account's orders for the month, finds which ones shipped
  through FULL and writes quantity and value per day into the FULL blocks of the CANAIS tab, through an Apps Script Web
  App.
- **`alerta.ts` (restocking).** Reads the stock of each size on FULL and the SKU's sales pace on the listing, and sends
  an e-mail with a spreadsheet when a size is **out of stock** or **needs restocking**.
- **`sugestao/` (shipment plan).** 90 days of orders + stock spreadsheet → analysis per model → shipment spreadsheet,
  with the rules: listing conversion **from 2.5%**, **complete size run** of the model and **never zeroing the store's
  own stock**.

## How it works

```mermaid
flowchart LR
  subgraph Daily on the VPS
    PED[Month's orders<br/>/orders/search] --> ROBO[robo.ts]
    ENV[Shipment type<br/>/shipments, cached] --> ROBO
    ROBO -->|Web App| CAN[CANAIS tab<br/>FULL blocks]
    INV[FULL stock<br/>per size] --> AL[alerta.ts]
    RIT[14/30-day sales<br/>of the SKU on the listing] --> AL
    AL --> MAIL[E-mail + spreadsheet<br/>Restock FULL]
  end
  subgraph On demand
    P90[90 days of orders] --> COL[sugestao/coletar.ts]
    PLA[Stock spreadsheet] --> COL
    COL --> AN[sugestao/analise.ts<br/>rules per SKU]
    VIS[60-day visits<br/>per listing] --> C60[sugestao/conversao60.ts]
    AN --> C60
    C60 --> PLANO[Shipment plan .xlsx]
  end
```

**Sales bot.** What identifies FULL in the API is the **shipment** (`GET /shipments/{id}` → `logistic_type =
"fulfillment"`): the order search ignores the logistics filter and the order's `fulfilled` field means "delivered", not
FULL. A shipment's type never changes, so it is cached and each run only looks up new shipments. Counts as a sale: a
paid order, or one cancelled by ML **after delivery** (it is a return and still counts). The day is the purchase date in
the São Paulo time zone.

**Restocking alert.** Pace = sales in the last 14 days ÷ 14 (no sales: 30 days ÷ 30). **OUT**: 0 on FULL. **RESTOCK**:
up to 10 days of coverage, or 1 pair or less. How many: what is missing to get back to 20 days of sales × 1.4.

**Shipment plan.** Listing conversion = orders ÷ visits over 60 days. An active listing enters if its conversion is at
or above the cutoff and it has at least 30 visits (below that, conversion is luck). Suggestion = 20 days of sales (the
higher pace between 30 and 60 days) × 1.4. What can be sent, per size and adding up the accounts: half of the store's
own stock, always leaving at least 3 pairs, after subtracting what is already set aside for Dafiti's FULL. An approved
model takes the other sizes of the run with 1 pair (or by pace, if they sold) when 2 or more are left.

## Technical decisions worth highlighting

- **Rewrite the whole month, every day.** A late payment, a return, an adjustment: everything gets in because each run
  rewrites from day 1 to yesterday (and, on days 2 and 3, the whole previous month). There is no "missed run".
- **A failure does not become zero.** An account whose API failed is not sent to the spreadsheet: its block stays as it
  was and an e-mail warning goes out. If the order search returns fewer orders than the total the API itself reports,
  nothing is written; if any sold shipment has no type, the account is not written (it would undercount).
- **Row lock on the spreadsheet.** The Web App checks that each row of the block matches the right day before writing;
  cells with formulas are not touched.
- **Cache what never changes.** A shipment's logistics type is immutable: the first run of a month looked up 579
  shipments (27 s), the following ones only the new ones (5 s).
- **Shipping rules that protect the store's own stock.** `podeIr(e) = min(⌊e/2⌋, e − 3)`: never more than half, never
  fewer than 3 pairs left. The minimum of 2 pairs per listing goes first to whoever sells most, and the rest is
  distributed one by one to whoever is furthest from its suggestion.
- **Model, not just SKU.** Shoe sales spread across the size run (1 sale in each size): the "sells" threshold and the
  blocks (no margin, discontinued) apply to the model (reference + color) in the account, and a SKU sold on several
  listings adds the sales of the listings that do not go to FULL to the main listing.

## Results

- The FULL blocks of the CANAIS tab are no longer typed in: the bot posts both accounts every day, with zero on days
  without FULL sales, and warns by e-mail when something does not add up.
- Restocking by exception: the e-mail only goes out when a size is out of stock or has 10 days of coverage or less (or
  there is a reading warning), already with the quantity to restock and the spreadsheet ready.
- Deciding what to send to FULL now comes from a spreadsheet generated by the rules, with an explanation on every row
  ("stock limits", "completes the size run", "restock") and a tab with what converts but stays out, and why.
- 12 tests for the bot's rules (what is a sale, return after delivery, day in the São Paulo time zone, cart with a
  shared shipment, shipment with no type, outside the period).

## Files

| File | What it does |
|---|---|
| `src/robo.ts` | The month's FULL sales per account and day, written to the FULL blocks of the CANAIS tab (`--gravar`, `--mes YYYY-MM`) |
| `src/robo.test.ts` | Tests for the bot's rules (`bun test`) |
| `src/alerta.ts` | Stock of each size on FULL, coverage and what to restock; e-mail and restocking spreadsheet |
| `src/externo.ts` | Month dates and periods, connection with retry, and reading the stock spreadsheet per line (they came from other bots) |
| `src/sugestao/base.ts` | Suggestion base: what is a sale, São Paulo day, 30- and 90-day windows and the physical-pair key |
| `src/sugestao/coletar.ts` | Read-only collection: 90 days of orders from both accounts and the stock spreadsheet |
| `src/sugestao/analise.ts` | Rules per SKU: exclusions, minimum sales, margin at the month's price, forecast and split of the store's own stock |
| `src/sugestao/conversao60.ts` | Shipment plan by 60-day conversion, with the complete size run; generates the shipment spreadsheet |
| `src/systemd/` | Daily service and timer (bot + alert) |
