# Multichannel e-commerce automation

> About 60 automations and 34 production bots, built in 2026 for a footwear e-commerce operation running several
> companies, 2 own websites and 8 marketplaces. They took repetitive spreadsheet, pricing, stock, customer-service and
> listing-review work off the team.

🇧🇷 [Versão em português](README.md)

> **About this repository.** The code is real but **anonymized**: company names, people, suppliers, account
> identifiers, addresses and figures were replaced. It shows how the problems were solved; it does not run without the
> original credentials and infrastructure.

## About me

**Gabriel Branquinho Rodrigues** · E-commerce and Automation Analyst

I work where e-commerce operations meet technology. I sit down with the team to find what is repetitive or
error-prone and turn it into bots that run on their own: marketplace integration, pricing, stock, customer service and
reports. This repository brings together what I built in 2026 for an operation with 24 stores across 8 marketplaces.

[LinkedIn](https://www.linkedin.com/in/gabriel-branquinho2020/) · [gabriel.rodrigues2114@gmail.com](mailto:gabriel.rodrigues2114@gmail.com)

## By the numbers

| | |
|---|---|
| **~72k lines** of code | TypeScript (Bun), Python and Google Apps Script |
| **34 scheduled bots** | on a Linux VPS, driven by systemd timers |
| **8 marketplaces via API** | Mercado Livre, Shopee, TikTok Shop, Dafiti, Amazon (SP-API), Magalu, SHEIN and Netshoes |
| **24 stores** monitored | several companies (tax IDs), each with accounts on several channels |
| **+ ERP, catalog and websites** | SoftUp (fiscal ERP), Bling (product catalog), Shoppub (2 websites) and Google Sheets |
| **28 test files** | on the rules that cannot be wrong, such as pricing, stock alerts and chat follow-up |

## Context

The business sold the same footwear catalog across 24 marketplace stores and two websites, through several companies.
The team was small and almost everything was manual: typing each channel's sales into the monthly spreadsheet,
checking price and promotion listing by listing, finding out too late that a size had sold out on a channel, answering
customers in each marketplace's own inbox and logging returns one by one.

I automated one pain point at a time, always following the same principle: **read and report first; write only after a
dry run, and always verify the result**.

## Architecture

```mermaid
flowchart LR
    subgraph Channels["Sales channels"]
        ML[Mercado Livre]
        SH[Shopee]
        TT[TikTok Shop]
        DF[Dafiti]
        AZ[Amazon]
        MG[Magalu]
        SN[SHEIN]
        ST[Own websites]
    end
    ERP[(SoftUp ERP<br/>invoices and orders)]
    CAD[(Bling<br/>product catalog)]
    subgraph VPS["Linux VPS · 34 systemd timers"]
        CL[API clients<br/>+ centralized tokens]
        RB[Bots<br/>stock · pricing · chat · returns · reports]
    end
    Channels <--> CL
    ERP <--> CL
    CAD <--> CL
    CL --> RB
    RB --> TG[Telegram<br/>alerts and summaries]
    RB --> EM[E-mail + Excel]
    RB --> GS[Google Sheets<br/>monthly sheet]
    RB --> WEB[Web dashboards<br/>margin · chat · overview]
```

## Case studies

| # | Project | Problem solved | Technical highlights |
|---|---|---|---|
| 01 | [Marketplace API clients](projetos/01-clientes-api-marketplaces/README.en.md) | One layer for 8 marketplaces + ERP | OAuth2 + PKCE, HMAC-SHA256 request signing, rotating tokens owned by a single machine |
| 02 | [Bots on a VPS](projetos/02-robos-na-vps/README.en.md) | Bots depended on a laptop staying on | 34 systemd timers, side-by-side PC × VPS dry runs, selective deployment |
| 03 | [Per-channel pricing and margin](projetos/03-precificacao-e-margem/README.en.md) | Nobody knew what was left from each sale | Actual fee of every order, SQLite, dashboard with login, single price table with tests |
| 04 | [Stock alerts](projetos/04-alerta-de-estoque/README.en.md) | A size sold out on a channel and nobody noticed | Hourly reads of every channel, alerts only on change, daily summary |
| 05 | [Multichannel customer service](projetos/05-atendimento-multicanal/README.en.md) | Customer messages scattered across each marketplace's inbox, response deadlines missed | WhatsApp-style panel that replies straight to the marketplace + deadline watcher on Telegram |
| 06 | [Returns bot](projetos/06-robo-de-devolucoes/README.en.md) | Returns logged by hand, with no reliable reason | NF-e XML + reason from each channel's API; ERP screen automation via Chrome DevTools Protocol |
| 07 | [Weekly listing sweep](projetos/07-varredura-de-anuncios/README.en.md) | Listing and price errors spread over 11 stores | Fixes only what is a closed rule and reports the rest; Excel + e-mail |
| 08 | [Daily summary and operations dashboard](projetos/08-resumo-diario-e-painel/README.en.md) | Knowing how the day was going meant pulling data from several systems | Telegram summary at 7:30 am, mobile dashboard, alert for paid orders without an invoice |
| 09 | [FULL replenishment (Mercado Livre)](projetos/09-reposicao-full-ml/README.en.md) | What should go to the marketplace's warehouse? | 90-day demand per model, full size runs and a conversion filter |
| 10 | [Static wholesale catalog](projetos/10-catalogo-atacado-estatico/README.en.md) | Make a catalog the team edits in Google Sites light and fast | Scraping, responsive WebP images, client-side search, published every 30 min |

All ~60 automations, one per line: **[CATALOG.en.md](CATALOG.en.md)**.

Shared code (API clients, tokens, spreadsheet access) lives in [`compartilhado/`](compartilhado/README.en.md).

## Principles found throughout the code

- **Read-only first.** Almost every tool starts by showing the problem; writing comes later, behind `--aplicar`
  ("apply").
- **Dry run before writing.** Every bot that changes something has a simulation mode, and after writing it reads the
  data back to verify.
- **Each bot owns what it writes.** Each bot has its own area of the spreadsheet; a cell with a formula is never
  overwritten, it raises a warning instead.
- **Alert without noise.** Alerts only on change, summaries at a fixed time, failures reported at most once a day.
- **One rule, one place.** The selling-price rule moved from two copied files into a single tested table, and the 44
  scripts depending on it did not change.
- **Easy rollback.** When moving to the VPS, the old scheduled task was disabled, not deleted.

## Stack

**Languages:** TypeScript (Bun), Python, Google Apps Script, SQL (SQLite), shell.
**Integrations:** REST APIs with OAuth2/PKCE and HMAC signing, Amazon SP-API, Telegram Bot API, Google Sheets/Drive,
Cloudinary, Chrome DevTools Protocol (screen automation where there is no API).
**Infrastructure:** Linux VPS, systemd (services + timers), SSH/SCP, custom web dashboards with login.

## How it was built

Built with **Claude Code** (AI-assisted programming). My role: scoping each problem with the operations team,
defining the business rules, validating results in dry-run mode, deciding what went to production and running the bots
day to day.

## Layout

```
compartilhado/        channel API clients, tokens, spreadsheet ("shared")
projetos/NN-name/     one case study per folder: README (pt), README.en (en) and src/
CATALOGO.md           every automation, one per line (CATALOG.en.md in English)
```

Code comments are in Portuguese, as in the original.
