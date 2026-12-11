# Stock alert across sales channels

> A bot that reads, every hour, the stock of every size on sale in 20 marketplace and website accounts and warns on Telegram when a size hits zero, is running out, or is selling something that does not exist, without ever touching the stock.

**Stack:** TypeScript (Bun), Mercado Livre, TikTok Shop, Shopee, Dafiti, Magalu, Amazon SP-API and SHEIN APIs, Shoppub API (websites), Google Apps Script (spreadsheet Web App), Telegram Bot API · **Runs on:** Linux VPS, systemd timer every hour from 8 a.m. to 10 p.m., plus the daily summary at 4:40 p.m. · **In production since:** November 2026

## The problem

The business works with "infinite" stock on the channels: instead of the real quantity, each size is sent to the
marketplace with a high, fixed number (2,000, 1,000, 500 or 200; 9,999 on the websites), and physical restocking is
tracked in a stock spreadsheet. That number drops with every sale and, when it reaches zero, **the size disappears from
the listing**, with no warning at all. Meanwhile, the spreadsheet may have the pair and the customer cannot buy it: a
lost sale.

There was an even worse case. Women's size 33 has no restocking: it sells only what the spreadsheet has. If the channel
shows more than that, the store sells a pair that does not exist.

Checking this by hand across 20 accounts, several times a day, was not feasible.

## The solution

A bot that **only warns** (the owner's decision for the start: automatic restocking only after a period with no false
alarms):

- it reads the stock of each size on sale in every account with an API and on both websites;
- it compares it with the previous reading (state saved per size and listing) and with the stock spreadsheet;
- it posts to the Telegram group **only what is new**, every hour, and a fixed **daily summary** that is always sent.

| Alert | When |
|---|---|
| Selling what it does not have | women's size 33 with more on the channel than in the spreadsheet (comes first, it is the most serious) |
| Hit zero | infinite-stock size that had stock and is now at 0 |
| Zero with pairs in the spreadsheet | zero on the channel, but the spreadsheet has pairs (lost sale) |
| Running out | infinite stock below 100 (only warns again after going back above 200) |
| Back to normal | what had an alert and is back to normal |
| Could not read | the failing account stays as it was; warns when it starts failing, not every hour |

**Does not warn:** clearance and outlet (spreadsheet line marked as clearance, the website's Outlet category, title with
"outlet" or "queima"), real stock selling its last pair, discontinued references and whatever is in `ignorar.txt`
(zeroed on purpose).

## How it works

```mermaid
flowchart LR
  subgraph Parallel reading per channel
    ML[Mercado Livre] --> COL
    TT[TikTok Shop] --> COL
    SH[Shopee] --> COL
    DF[Dafiti] --> COL
    MG[Magalu] --> COL
    AM[Amazon] --> COL
    SE[SHEIN] --> COL
    ST[Shoppub websites] --> COL
  end
  COL[coletar.ts<br/>stock per size] --> AV[regras.ts<br/>avaliar]
  PL[Stock spreadsheet<br/>Web App] --> AV
  EST[(estado.json<br/>previous reading)] --> AV
  IGN[ignorar.txt +<br/>discontinued] --> AV
  AV --> MSG[montarMensagem]
  MSG -->|only news<br/>or daily summary| TG[Telegram]
  AV --> EST
```

1. `coletar.ts` reads the channels in parallel and each channel's accounts in sequence (tokens are per account). An
   error in one account does not bring down the others: it goes to the failure list and is not counted as "read".
2. `alerta.ts` reads the stock spreadsheet (Google Sheets, through an Apps Script Web App) and links each SKU to its line
   through the shared price rule (`linhaDaPlanilha`, `converterSku`).
3. `regras.ts` compares the current reading with the previous state and decides the alerts. It uses no network and no
   disk, so it is fully testable.
4. The message goes out as HTML on Telegram, split into chunks that fit the API limit without breaking lines. Only after
   sending is the new state saved: if Telegram fails, the alert goes out on the next run.

## Technical decisions worth highlighting

- **A failing account stays as it was.** An API being down must not turn into "everything hit zero". The state of the
  accounts that were not read is copied from the previous run, and an empty reading (no sizes at all) counts as a
  failure, except on the channel where the account may be empty on purpose.
- **Each alert goes out once.** The state keeps, per size and listing, the last stock, the highest stock ever seen and
  "already warned" flags. "Running out" has hysteresis (warns below 100, re-arms above 200), so 99 ↔ 101 does not become
  a flood.
- **"Infinite stock" is inferred, not configured.** A size is only treated as infinite if it has been seen with 100 or
  more on that listing; real stock (1 to ~20 pairs) running out is normal and does not warn.
- **A duplicate is not a lost sale.** If the same model, color and size is on sale with stock in another listing of the
  same account, the zeroed one is an old listing and stays off the list.
- **Protection against mass syncs.** 50 or more sizes hitting zero at once in one account becomes a single alert of its
  own ("it may be the ERP rewriting the stock"), instead of 50 alarm lines.
- **Automatic restocking only with a safe rule, still in trial.** The diagnosis showed that 94% of the zeroed sizes were
  decisions (zeroed on purpose), not accidents: restocking everything would undo those decisions. The chosen rule
  (`candidatosReposicao`) only restocks a size stopped in at most 2 accounts while it still has infinite stock in 5 or
  more, and brings it back to the ceiling it already had. For now it only shows (`--simular --reposicao`); it writes to
  no channel.

## Results

- 20 accounts on 7 marketplaces and 2 websites checked every hour; about 28 thousand sizes on sale per run.
- The group receives only news during the day and a fixed summary in the afternoon with what is zeroed with pairs in the
  spreadsheet, what is below 100 and size 33 selling what it does not have.
- The case that motivated the restocking rule did happen: a model stopped in one TikTok account while selling normally in
  the others.
- 39 tests covering the rules (hit zero, running out, pending, back to normal, failing account, duplicate, size 33,
  message, restocking).

Left out of the bot because no API is available to the business: Netshoes/Zattini (the integration belongs to the
SoftUp ERP), Temu, Kwai.

## Files

| File | What it does |
|---|---|
| `src/regras.ts` | What becomes an alert: evaluating the reading against the state, restocking candidates, names and the Telegram message (no network, no disk) |
| `src/coletar.ts` | Reads the stock per size on each channel and on the websites (read-only) |
| `src/alerta.ts` | The run: stock spreadsheet, `ignorar.txt`, state, summary timing, Telegram (`--simular`, `--resumo`, `--configurar`) |
| `src/externo.ts` | Mercado Livre listing reader (came from the ML promotions module) |
| `src/alerta.test.ts` | Tests for the rules (`bun test`) |
| `src/systemd/` | Service and timer (every hour from 8 a.m. to 10 p.m., plus 4:40 p.m.) |
