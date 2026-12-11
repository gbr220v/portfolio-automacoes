# Weekly listing sweep across 4 marketplaces

> Every Monday morning, a bot goes through every listing of 11 stores on Mercado Livre, TikTok Shop, Shopee and Dafiti, fixes on its own any price that drifted from the pricing rule, and sends an email with an Excel file listing what needs a human decision.

**Stack:** TypeScript (Bun), ExcelJS, Mercado Livre, TikTok Shop, Shopee and Dafiti APIs, Google Apps Script (Web App), Python · **Runs on:** Linux VPS, systemd timer every Monday at 7:30 am · **In production since:** October 2026 (on the VPS since December 2026)

## The problem

The business sold through several companies and marketplaces at once. Each store had many listings, and each
listing had several variations (color and size). Over time, the stores drifted:

- prices left the rule (expired promotion, new listing with no promotion, price above or below the price table);
- listings sat paused while there was stock, or stayed on sale with no stock;
- discontinued products stayed live;
- SKUs had no reference and color, so no price or stock rule could apply to them;
- models with stock had no listing at all in some account.

Checking this by hand across 11 stores was not feasible. Fixing everything automatically would have been risky too:
some of these points depend on business decisions.

## The solution

A weekly sweep that separates **settled rules** from **decisions**:

- **Fixes on its own (price and promotion only):** on TikTok and Shopee, prices go up or down to the rule; on Mercado
  Livre it adds a promotion to listings without one and aligns listings above or below the rule, as long as the rule
  fits under the current list price (the struck-through "from" price). The list price never goes up on its own.
- **Only reports:** status (blocked, under review, paused with stock), stock vs. listing, discontinued items on sale,
  broken SKUs and references with no listing. On Dafiti the price is only reported too, because there it is applied
  through the monthly spreadsheet of the channel's own promotion tool (PromoTools).

At the end, an Excel file with one sheet per check and an email with a summary per account.

## How it works

```mermaid
flowchart LR
  P[Stock spreadsheet<br/>Google Sheets] -->|Web App| T[Price table<br/>and stock per size]
  T --> M1[Promotion map<br/>before]
  M1 --> C{Safeguards OK?}
  C -->|yes| K[Per-channel scripts<br/>with --aplicar]
  C -->|no| R
  K --> M2[Promotion map<br/>after]
  M2 --> R[Excel + email]
  A[Listings of 11 stores<br/>ML, TikTok, Shopee, Dafiti] --> CH[Checks:<br/>status, stock, discontinued,<br/>SKU, missing listing]
  T --> CH
  CH --> R
```

1. Reads the stock spreadsheet (the Google Sheets file where the team tracks stock per size and marks, by row color,
   what is a new release, on promotion, on clearance or discontinued) through an Apps Script Web App, and rebuilds the
   price table.
2. Runs the promotion map (which compares each variation's price with the rule), calls each account's fix script in
   parallel, and runs the map again to measure what actually ended up right.
3. Reads every listing, in any status, with the stock of each variation.
4. Cross-checks listings against the spreadsheet and produces the findings.
5. Builds the Excel file and sends the email.

## Technical decisions worth highlighting

- **Fix only what is a rule, report the rest.** The code explicitly separates what may be written (`corrigir.ts`)
  from what is only read and reported (`checagens.ts`). Status, stock, discontinued items, SKUs and missing listings
  are never changed by the bot.
- **Safeguards before writing.** If the stock spreadsheet did not refresh in this run, nothing is fixed: with a stale
  table, the bot could undo a correct price. If more than 25% of an account's variations (and more than 100) would
  change price, that account stays in the report only, because a spreadsheet error is the most likely cause.
- **Measure before and after.** The promotion map runs before and after the fixes. The "price fixed" sheet shows only
  what was off the rule and ended up right, not what the script claimed to have done.
- **Dry-run mode.** `--sem-corrigir --sem-email` (no fixes, no email) produces the same Excel file without writing
  anything or notifying anyone.
- **Migration validated side by side.** Before turning on the timer on the VPS, the dry run ran on the VPS and on the
  old computer at the same time, and both Excel files came out with the same rows on every sheet. Only then was the
  old task disabled (disabled, not deleted, so it could be rolled back).
- **Failures isolated per account.** Each account is read and fixed separately (in parallel, with its own credentials
  and API limits). An error in one account becomes a line in the report and does not take the others down. API
  details are handled in the code too: Dafiti's curation (an old "pending" product is still on sale; only a new one is
  hidden from search), "virtual" stock for made-to-order items, and retries on Mercado Livre 5xx errors.

## Results

- Checking every listing of the 11 stores became a weekly routine that nobody has to remember.
- Price drift that falls under a settled rule is now fixed automatically, with a check after writing.
- What depends on a decision arrives ready to act on: an Excel file with one sheet per kind of problem, already
  grouped by listing, reference and color.
- The routine moved from an office computer to the VPS, validated with identical outputs before the switch.

## Files

| File | What it does |
|---|---|
| `src/varredura.ts` | Orchestrates the run: spreadsheet, fixes, listing read, checks, Excel and email; `--sem-corrigir` and `--sem-email` flags |
| `src/planilha.ts` | Reads the stock spreadsheet through the Web App, rebuilds the price table and builds stock per reference, color and size |
| `src/corrigir.ts` | Runs the promotion map and each account's fix scripts, with the safeguards |
| `src/anuncios.ts` | Reads every listing of the 11 stores, in any status, with the stock of each variation |
| `src/anuncios-ml.ts` | Paginated read of Mercado Livre listings (scan + batches of 20, with retries) |
| `src/checagens.ts` | The report-only checks: status, stock vs. listing, discontinued, SKU and missing listing |
| `src/relatorio.ts` | The Excel file (one sheet per check) and the email text |
| `src/systemd/varredura.service`, `src/systemd/varredura.timer` | Scheduling on the VPS |

Dependencies on other modules in this portfolio: API clients in `compartilhado/canais/`, the spreadsheet Web App in
`compartilhado/planilha.ts` and the pricing rule in `compartilhado/regra-preco.ts`. The references, colors and
supplier codes in the code are fictitious.
