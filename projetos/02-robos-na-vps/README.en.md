# Moving 34 bots from a laptop to a Linux VPS with systemd timers

> The operation's bots depended on a laptop being switched on. I moved them, one at a time and without stopping the
> operation, to a Linux VPS with systemd timers: every bot went through a preview, a dry run and one real run before
> being switched on, and failures now arrive on Telegram.

**Stack:** Bun + TypeScript · ssh · systemd (service + timer) · Python (installer on the server) · Telegram Bot API ·
**Runs on:** Linux VPS, unprivileged `robo` user, 34 timers (from every minute to monthly) and 2 web services ·
**In production since:** 10/2026 (first bots on 31/10/2026; the rest of the laptop on 04/12/2026)

## The problem

- About 34 bots (pricing, stock, customer chat, marketplace tokens, reports) ran on the **Windows Task Scheduler** of a
  laptop. Laptop off = bot stopped. The monthly price switch, for example, runs at midnight on the 1st.
- The code was born on Windows: `C:\...` paths written in the code, credentials in a folder of the user profile,
  failures reported as a file on the Desktop (which nobody sees on a VPS).
- Some marketplaces rotate the *refresh token* on every renewal. Two machines renewing the same account knock each
  other out, so tokens could not simply be copied over.
- The operation could not stop: on switch day every bot had to keep working, and the laptop was leaving on a set date.

## The solution

Three pieces of code and one pair of systemd files per bot:

- **`enviar.ts`** ("send") builds the package: it takes only the listed files, rewrites Windows paths into VPS paths in
  a copy (the original is untouched), checks whether any Windows path is left in executable code and ships it over
  ssh. Credentials go in a separate mode, with mode 600, and are never printed.
- **`robos-do-pc.ts`** ("the PC's bots") does the migration **bot by bot**, in five steps: preview (hash of each file
  on the PC × on the VPS) → send (code + systemd files, with the hash checked on the server) → dry run (the bot's mode
  that writes nothing and notifies nobody) → run (once for real, through systemd, exactly as the timer will) → enable
  the timer. After that, the Windows task is disabled, **not deleted**.
- **`aviso.ts`** ("alert") turns a failure into a Telegram message, without ever taking the bot down.
- **systemd:** each bot is a `.service` (`Type=oneshot`, `robo` user, its own timezone, PATH and timeout) plus a
  `.timer` with the schedule.

## How it works

```mermaid
flowchart LR
  PC[Repository on the laptop] -->|paraLinux: rewrites paths in a copy| PAC[Bot package]
  PAC -->|preview: sha256 on PC x on VPS| VPS[(VPS /opt/robos/win)]
  PAC -->|--enviar: base64 + sha256 over ssh| INST[Python installer checks the hash and swaps the file]
  INST --> VPS
  VPS -->|--ensaiar| ENS[Run without writing]
  ENS -->|--rodar| REAL[1 real run through systemd]
  REAL -->|--ligar| TIMER[systemd timer]
  TIMER -->|failure| TG[Telegram]
  TIMER --> WIN[Windows task disabled]
```

## Technical decisions worth highlighting

1. **Dry run before switching on.** Every bot has a dry-run command that writes nothing and sends no e-mail
   (`--sem-email`, `--sem-corrigir`, `--pasta=/tmp/...`). `--ensaiar` ("rehearse") runs it on the VPS as the `robo`
   user, with the same environment as the timer. For the weekly listing scan, I ran the dry run **on the VPS and on the
   laptop at the same time** and compared the outputs: the same rows in the report's 7 tabs. Only then came `--rodar`
   (a real run triggered by systemd itself, showing the tail of the output and of the error file) and `--ligar`.
2. **Only the code that is needed, with paths rewritten.** Each bot declares the files it needs; whatever is already on
   the VPS and identical (checked by sha256) is not sent again. The `paraLinux` function rewrites, in a copy, Windows
   profile paths (`%USERPROFILE%\...`) into `/opt/robos/win/...`, which mirrors Desktop, Downloads and Credentials, and
   turns backslashes after folder variables (`${CREDENCIAIS}\\file`) into forward slashes. At the end it lists any
   Windows path left in executable code. Data files marked `umaVez` ("once") are only sent if the VPS does not have them
   yet: from then on, the official state is the one on the server.
3. **Atomic, verified install.** The package carries each file in base64 with its sha256. The Python installer on the
   server checks **every** hash before touching any file ("nothing was replaced"), writes to `.tmp` and swaps with
   `os.replace`, sets the owner to `robo`, runs `daemon-reload` and leaves the timer alone. If the service happens to
   be running at that moment, it refuses the swap.
4. **Careful with credentials.** They never travel in the code package. The `--credenciais` mode packs the list, sends
   it through ssh's stdin and writes it with `umask 077`, folder 700 and files 600, owned by `robo`; the output only
   shows the count. In practice it is used **with a list** (`--credenciais=Soft-Keys.txt,...`): resending an old token
   from the PC would kill the rotating token on the VPS. That is why the VPS became the owner of those tokens, and the
   PC started pulling them from there ([`compartilhado/tokens.ts`](../../compartilhado/tokens.ts), detailed in
   [project 01](../01-clientes-api-marketplaces/README.en.md)).
5. **A failure someone sees.** `aviso.ts` sends to Telegram the bot's name, up to 8 lines of detail (HTML-escaped) and
   what to ask for a fix. If Telegram itself fails, it only writes to the output: the alert never takes the bot down.
   Each service keeps its last run in `<bot>-ultima.txt` (`StandardOutput=truncate:`) and accumulates errors in
   `<bot>-erros.txt` (`StandardError=append:`).
6. **Quick rollback and well-chosen schedules.** The Windows task is disabled with `Disable-ScheduledTask`, not
   deleted: going back means re-enabling the task and running `systemctl disable --now` on the timer. In the timers,
   `Persistent=true` for bots that must catch up on a missed run after a reboot (reports, price switches, tokens) and
   **no** `Persistent` for alerts where a late run is useless or would duplicate a message (shipping deadline, invoice,
   the analyst's summary, every-minute watchers). Every wall-clock time in `OnCalendar` carries the
   `America/Sao_Paulo` timezone. A two-step service uses `sh -c` and fails if either step fails.

## Results

- 34 timers and 2 web services (customer-chat panel and pricing panel, `Restart=always`) running on the VPS; the laptop
  could be switched off on the set date.
- Daily token renewal (TikTok at 9:00, Shopee at 9:10) moved to the VPS, and the machines stopped knocking out each
  other's tokens.
- Bot failures arrive on Telegram, with what to ask for a fix.
- Migration with no downtime: no bot was switched on at the VPS without a preview, a dry run and one real run.

### The 34 timers

| Bot (timer) | What it does | When it runs |
|---|---|---|
| `a-receber` | Reads the receivable balance of each marketplace (read-only) and sends the snapshot to the dashboard | Daily, 7:00 |
| `ads-ml` | Writes Mercado Livre ADS spend and sales (stores A and B) to the monthly spreadsheet | Daily, 9:40 |
| `amazon-envio` | Telegram alert for Amazon orders whose shipping deadline has passed or is about to, with no shipment | Daily, 8:00 and 15:00 |
| `centralizadora-vigia` | Checks that the SKU on sale in the channels matches the ERP catalog and sends an e-mail | Daily, 6:30 |
| `devolucoes` | Fills in the returns/exchanges tab of the spreadsheet and produces the fortnightly closing | Daily, 10:00 |
| `estoque-alerta` | Telegram alert for sizes out of stock or low stock on the marketplaces and websites | Hourly, 8:00–22:00, plus a summary at 16:40 |
| `experiencia-ml` | Monthly e-mail report on the "purchase experience" score of Mercado Livre listings | 1st of the month, 8:20 |
| `full-ml` | Writes FULL (Mercado Livre's fulfillment) sales to the spreadsheet and sends the restock alert | Daily, 7:15 |
| `lembrete-dafiti` | E-mail reminder about Dafiti's new pricing rule | Once: 01/12/2026, 7:30 |
| `lembrete-full-ml` | E-mail reminder to continue the FULL shipment | Once: 20/11/2026, 7:30 |
| `lives-tiktok` | Updates the TikTok live-stream commission spreadsheet | Hourly, 8:10–23:10 |
| `meta-sentinela` | Daily e-mail on the marketplaces' sales target, and a promotion on any ML listing left without one | Daily, 7:00 |
| `painel-geral` | Gathers sales, target, margin, receivables, stock, customer service, ratings and lives into the dashboard | Daily, 7:40 |
| `pedidos-site` | Alerts customer service about website orders awaiting payment for 30 min or cancelled | Every 2 min |
| `planilha-zerou` | Telegram alert when a size hits zero in the stock spreadsheet | Hourly, 8:00–18:00 |
| `precificacao-rotina` | Re-collects 40 days of sales from every channel (with the real fee), costs and ADS for pricing | Daily, 6:15 |
| `raio-x` | ML sales X-ray: why each product sells or doesn't; Excel by e-mail | Monday, 5:00 |
| `resumo-analista` | Store card on the analyst's Telegram: sales, today's shipments, chat and complaints | Daily, 7:50 |
| `resumo-dono` | Owner's Telegram summary: yesterday's sales, target, prices below the rule, unanswered chats and overdue tasks | Daily, 7:30 |
| `score-lojas` | Store ratings (ML, Shopee, Amazon, Dafiti): e-mail when they change and a fortnightly tab in the spreadsheet | Daily, 7:45 |
| `sem-nota` | Alert for paid orders without an invoice whose dispatch deadline has passed or ends today | Daily, 8:10 and 14:10 |
| `shein-virada` | Monthly SHEIN price switch on the 3 stores, accounting for the store's promotion and coupon | 1st of the month, 0:20 |
| `shein-vitrine` | Checks whether any color came back to the SHEIN storefront on store B and sends an e-mail | Daily, 8:00 |
| `shopee-apagar-tamanho` | Deletes an off-grid size from some Shopee listings after a flash sale ends | Once: 01/11/2026, 2:00 |
| `shopee-token` | Renews the Shopee token for every store | Daily, 9:10 |
| `sla-chat` | Chat watcher (Mercado Livre and Shopee): Telegram alert for customers waiting for an answer | Every 1 min |
| `sla-chat-conferencia` | E-mail check of the chat watcher (messages per day) | Once: 28/11/2026, 9:00 |
| `tiktok-canais` | Splits TikTok sales per store in the spreadsheet's channels tab | Daily, 7:20 |
| `tiktok-token` | Renews the TikTok Shop token for every store | Daily, 9:00 |
| `varredura` | Scan of every listing: fixes the price by the rule and sends the Excel by e-mail | Monday, 7:30 |
| `vendas-diario` | Daily sales report by style, color and size (PDF by e-mail) | Daily, 7:00 |
| `vendas-semanal` | Weekly sales report, with two Excel files by e-mail | Monday, 9:00 |
| `vigia-sku-parceiro` | Telegram alert for a dropshipping partner's order that entered the ERP without the size SKU | Every 1 min |
| `virada-precos` | Monthly price switch on Mercado Livre, TikTok, Shopee and Amazon, with an e-mail at the end | 1st of the month, 0:10 (fixed date, rescheduled at each switch) |

Four of them are one-off (`OnCalendar` with a date). Outside the timers, two services stay up all the time
(`Type=simple`, `Restart=always`), listening only on `127.0.0.1` and published over HTTPS by a proxy or tunnel: the
customer-chat panel and the pricing panel.

## Files

| File | What it does |
|---|---|
| [`src/robos-do-pc.ts`](src/robos-do-pc.ts) | Bot-by-bot migration: hash preview, verified send, dry run, real run and timer enable |
| [`src/enviar.ts`](src/enviar.ts) | Code package with Windows → Linux path rewriting (`paraLinux`) and credential upload with mode 600 |
| [`src/aviso.ts`](src/aviso.ts) | Failure alert on Telegram that never takes the bot down |
| [`systemd/sla-chat.*`](systemd/) | Every-minute watcher (`AccuracySec=5s`, no `Persistent`) |
| [`systemd/tiktok-token.*`](systemd/) | Daily token renewal that came from the laptop |
| [`systemd/devolucoes.*`](systemd/) | Two steps in one service, failing if either fails |
| [`systemd/varredura.*`](systemd/) | Weekly (Monday), with a long timeout |
| [`systemd/estoque-alerta.*`](systemd/) | Two schedules in the same timer: hourly and a summary |
| [`systemd/virada-precos.*`](systemd/) | Fixed-date run (monthly price switch) |

In the original code, the paths (repository, credentials, ssh key, server) were Windows literals. In the portfolio
they come from the environment (`REPO`, `CREDENCIAIS`, `VPS_HOST`, `VPS_CHAVE_SSH`), and the Windows profile prefix
comes from `%USERPROFILE%`. The logic is the same. Code comments are in Portuguese.
