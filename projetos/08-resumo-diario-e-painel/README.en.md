# Daily operations monitoring: Telegram summary, mobile dashboard and missing-invoice alert

> Three bots that tell the owner and the team, without anyone opening a spreadsheet, what happened yesterday, how the month is going and what is about to go wrong, including paid orders that still have no invoice.

**Stack:** TypeScript (Bun), TikTok Shop, Shopee, SHEIN, Mercado Livre, Magalu and Dafiti APIs, ERP API (SoftUp), Monday API, Telegram Bot API, Google Apps Script (Web App) + Google Drive, SQLite · **Runs on:** Linux VPS, systemd timers (summary at 7:30 am, dashboard at 7:40 am, invoice alert at 8:10 am and 2:10 pm) · **In production since:** November 2026 (summary) and December 2026 (dashboard and invoice alert)

## The problem

The business sold through several companies (separate tax IDs), two own websites and several marketplaces. The day's
numbers existed, but scattered: in the ERP, in each channel's seller panel, in spreadsheets and in other bots.
Knowing "how did yesterday go" meant opening several systems. Three questions came up every day:

1. How much did we sell yesterday, per company and per channel, and where are we against the monthly target?
2. Did any sale go out below the price table because of a discount the store itself gave?
3. Is anything stuck: a customer without an answer, an order about to be late, an overdue task?

And there was a concrete incident: three orders from one marketplace went 10 days without an invoice, because the
integration between the ERP and that channel was turned off. Nobody noticed until the channel opened a late-shipment
warning.

## The solution

One case study with three pieces that complement each other:

- **Owner's summary (`src/resumo/`)**, every day at 7:30 am on Telegram: yesterday's sales per company and channel
  compared with the same weekday of the previous week; the monthly target with expected-to-date, projection and what
  is left per day; prices below the rule, counting only discounts paid by the store; customers without an answer and
  complaints; overdue tasks on the Monday board; sales at a loss. Extra reminders only show up when there is something
  to remind.
- **General dashboard (`src/painel/`)**, at 7:40 am: a single screen that opens on a phone, with sales, target, margin
  per channel, receivables, stock on the channels, customer service, store ratings and live-stream commissions. The bot
  does not call any channel API: it gathers what the other bots on the same VPS have already computed and writes a
  file to Google Drive through an Apps Script Web App. The screen reads that file.
- **Missing-invoice alert (`src/sem-nota/`)**, at 8:10 am and 2:10 pm: reads Magalu, Mercado Livre, Shopee, Dafiti and
  TikTok and sends on Telegram the orders that are **paid and have no invoice** with a shipping deadline that has
  passed or ends today. Those due tomorrow show up only as a count.

## How it works

```mermaid
flowchart LR
  ERP[SoftUp ERP<br/>sales per login] --> RES[Owner's summary<br/>7:30]
  CAN[Channel APIs<br/>TikTok, Shopee, SHEIN] --> RES
  EST[State of other bots<br/>chat, stock, lives] --> RES
  MON[Monday<br/>tasks] --> RES
  RES -->|Telegram| DONO[Owner]
  RES -->|painel.json| PAI[General dashboard<br/>7:40]
  PRE[Pricing system<br/>SQLite base] --> PAI
  EST --> PAI
  PAI -->|Web App| DRV[File on Drive] --> TELA[Screen on phone]
  MKT[Magalu, ML, Shopee,<br/>Dafiti, TikTok] --> SN[Missing-invoice alert<br/>8:10 and 14:10]
  SN -->|Telegram| EQ[Owner and team]
```

- **Sales** come from the ERP (SoftUp), one login per company, excluding returns. Marketplace values use the same
  normalization factor as the sales spreadsheet, so the numbers match what the owner already follows.
- **Target:** the weight of each day of the month is the marketplace sales of the same weekday 52 weeks earlier. That
  way "expected to date" follows seasonality (weekends, start of month) instead of splitting the target evenly.
- **Price below the rule:** every pair sold yesterday is compared with the pricing rule on the date of the sale. Only
  discounts paid by the store count: on TikTok, full price minus the seller discount; on Shopee, the promotion price
  minus the store voucher (from the order's escrow statement); on SHEIN, price minus store promotion and voucher; on
  other channels, the item value in the ERP. Mercado Livre FULL (stock kept in Mercado Livre's own fulfillment center,
  whose sales do not go through the ERP) is left out.
- **Missing invoice:** each channel has its own way of saying "paid, no invoice" and its own deadline field
  (`invoice_pending` + shipment SLA on ML, empty `access_key` on Shopee, `NEED_INVOICE` on TikTok, `pending` item on
  Dafiti, `approved` delivery on Magalu). Fulfillment orders are left out.

## Technical decisions worth highlighting

- **A failing part does not take down the rest.** In the summary, each block runs isolated and, on error, becomes an
  "I couldn't read this" line with the reason. In the dashboard, the block becomes `null`, goes into a warning list and
  the screen shows "couldn't read" only in that spot. The dashboard also warns when a source is stale (stock bot not
  written for more than 26 h, chat watcher for more than 2 h, pricing data for more than 30 h).
- **Silence only when everything is really fine.** The invoice alert sends nothing if there is no overdue order and
  none due today, **and** every channel was read. A channel that did not respond always shows up in the message: a
  read failure never turns into "all good".
- **Rules separated from data collection, with offline tests.** `sem-nota/regras.ts` (classify by deadline, build the
  message) makes no network calls and has tests: São Paulo time zone, dates with microseconds, unix timestamps, orders
  with no deadline, HTML escaping. The same goes for the live-stream reminder (`resumo/escala-lives.ts`).
- **The dashboard reuses, it does not recompute.** The summary writes the same numbers to `painel.json`; the dashboard
  waits up to 20 minutes for them and reads the pricing database and the other bots' state. No channel API is called
  twice for the same number.
- **Contract enforced on both ends.** The screen reads the Drive file by stripping the backslashes the Drive connector
  adds. So the bot removes backslashes and double quotes from every text, and the Web App rejects a snapshot with a
  backslash or with no blocks: a malformed snapshot never replaces what the screen already shows. The Web App only
  accepts calls that carry the shared secret.
- **Privacy (LGPD) by design.** None of the three reads or shows buyer data: only channel, account, order number, SKU,
  counts and amounts.

## Results

- Every day at 7:30 am, the owner gets a summary of the previous day and of the monthly target without opening any
  system. The same message shows off-rule discounts, overdue tasks and sales at a loss.
- The team got a single screen, on the phone, with numbers that used to live in several places.
- A paid order without an invoice now triggers an alert twice a day, before the channel flags it as late. That was
  exactly the case of the three orders that sat for 10 days.

## Files

| File | What it does |
|---|---|
| `src/resumo/resumo.ts` | The owner's summary: sales, target with seasonal curve, price below the rule, no answer, tasks, losses; writes `painel.json` and sends to Telegram (`--simular`, `--dia=`) |
| `src/resumo/escala-lives.ts` | Reminder of TikTok live streams with no host on the schedule (only shows up when there is one) |
| `src/resumo/escala-lives.test.ts` | Tests for the reminder |
| `src/painel/montar.ts` | Builds the day's snapshot from what the other bots wrote and sends it to the Web App (`--enviar`) |
| `src/painel/robo-painel-geral.gs` | Apps Script Web App: validates the snapshot and rewrites the file the screen reads |
| `src/sem-nota/vigia.ts` | Reads the 5 channels and sends the paid-without-invoice alert (`--simular`) |
| `src/sem-nota/regras.ts` | Deadline classification and message text, no network |
| `src/sem-nota/regras.test.ts` | Tests for the rules |
| `src/externo.ts` | Signatures of functions from other modules (ERP client, pricing system, Amazon shipping watcher) |
| `src/systemd/*.service`, `src/systemd/*.timer` | Scheduling of the three bots on the VPS |

The dashboard screen (an HTML page that reads the Drive file) is not in this repository. API clients live in
`compartilhado/canais/` and the pricing rule in `compartilhado/regra-preco.ts`. References and SKU codes in the code
are fictitious.
