# Automation catalog

Every automation in the operation, one per line. Those with a full case study link to their folder; the others are
described here only and were not brought into the repository.

🇧🇷 [Versão em português](CATALOGO.md)

Where it runs: **VPS** = scheduled bot on the server · **PC** = tool I run on demand · **GAS** = Google Apps Script ·
**Web** = dashboard or program with a UI.

## Integration and infrastructure

| Automation | What it does | Where |
|---|---|---|
| [Marketplace API clients](projetos/01-clientes-api-marketplaces/README.en.md) | Authentication, signing and calls for 8 marketplaces and the ERP behind one interface | foundation |
| [Bots on a VPS](projetos/02-robos-na-vps/README.en.md) | Moves the bots to a Linux server with systemd timers and ships only the code each one needs | VPS |
| Centralized tokens | The VPS owns rotating tokens: machines pull before use and push back after refreshing | VPS |
| Token renewal | Renews Shopee and TikTok access before it expires | VPS |
| Central sales collector | Fills the monthly per-channel sales sheet from the ERP | GAS |
| New channel without a column | Warns when the ERP shows a channel with no column in the sheet (sales that would vanish from revenue) | GAS |
| Open stores | On boot, opens each company's seller center in the right Chrome profile | PC |
| New PC | Package that restores the work environment on a new computer: connectors, memory and settings | PC |

## Pricing and promotions

| Automation | What it does | Where |
|---|---|---|
| [Per-channel pricing and margin](projetos/03-precificacao-e-margem/README.en.md) | Net sale and margin of every order, using the fee the channel actually charged, on a dashboard with login | VPS + Web |
| Single price table | The final-price rule for every channel in one file, with history and tests | foundation |
| Promotion map | Reads every active listing and shows, variant by variant, the price the customer sees and whether it matches the rule | PC |
| Price switchover | On the day the rule changes, updates prices on every channel with an API | VPS |
| Mercado Livre promotions | Creates the store's monthly campaign, joins marketplace campaigns and realigns prices already on promotion | PC |
| Shopee, TikTok and Magalu promotions | Applies the store promotion at the rule price; on TikTok, waits for a new listing's approval first | PC |
| Dafiti campaigns | Decides the price of each eligible product and fills the campaign sheet | PC |
| SHEIN losses | Measures every sale below the rule, builds the evidence pack and fixes storefront and price | PC + VPS |
| Website price change | Computes the new price of every website product, kits included, for approval before writing | PC |

## Catalog and listings

| Automation | What it does | Where |
|---|---|---|
| Listing program | Local server with a browser UI, packaged as a single `.exe` with Bun, that produces the product listing sheet | Web |
| Listing via API | Creates the product on Mercado Livre, Shopee, TikTok, Magalu, SHEIN and Amazon from the central catalog, no spreadsheet export | PC |
| Clone the best seller | Copies a product's best-selling listing to the other Mercado Livre account | PC |
| Add and remove colors | Adds a new color to an existing listing, or removes a discontinued one, on every channel | PC |
| Zero out on all channels | Finds a product or supplier on every account, in any status, sets stock to 0 and reads it back | PC |
| Listing coverage | Answers "is every product listed in every store?" by crossing 15 accounts with the stock sheet | PC |
| ERP master catalog | Matches every listing's SKU against the ERP's central catalog and creates or renames what is missing, so sales come in clean | VPS + PC |
| Website SKUs | Standardizes website product SKUs to the ERP format | PC |
| Size guides | Checks Mercado Livre size charts against the official source and fixes them | PC |
| Bulk photo fix | Compares each listing's photos with the central catalog by image and replaces the wrong ones (175 listings in one run) | PC |
| Lifestyle images | Uses AI to generate in-scene product photos from white-background shots | PC |
| Supplier lines | Builds the catalog entry for a supplier's line from listings that already sell, uploads photos and lists it on the channels | PC |
| New models | Analyzes best sellers by footwear type to suggest the next collection | PC |
| Amazon listings | Generates Amazon's listing file and, later, creates via the Listings API and waits for each variant to become buyable | PC |

## Sales, reports and monitoring

| Automation | What it does | Where |
|---|---|---|
| [Daily summary and operations dashboard](projetos/08-resumo-diario-e-painel/README.en.md) | Owner's summary on Telegram, mobile dashboard and alert for paid orders without an invoice | VPS |
| [Weekly listing sweep](projetos/07-varredura-de-anuncios/README.en.md) | Every Monday goes through every listing, fixes closed-rule issues and sends the rest in Excel | VPS |
| [FULL replenishment](projetos/09-reposicao-full-ml/README.en.md) | FULL sales in the sheet every day and a suggestion of what to send to Mercado Livre's warehouse | VPS + PC |
| Analyst summary | Daily card with the checks the bots already ran across 24 stores; the analyst only looks at what comes up red | VPS |
| Daily sales report | PDF by style, color and size, by e-mail | VPS |
| Weekly sales report | Monday Excel with overall summary, by style and by color | VPS |
| Target sentinel | Tracks the monthly target with a projection and what is still needed per day | VPS |
| Sales X-ray | Places each Mercado Livre product in a bucket ("sells well", "converts but lacks traffic"…) with the reason and next step | PC |
| Store ratings | Reads the reputation of 8 stores via API and reports only changes; countdown to the end of protection periods | VPS |
| Buying experience | Monthly report of Mercado Livre listings with a poor buying experience, with each one's history | VPS |
| Receivables | How much each channel still has to pay, on one screen | VPS |
| Mercado Livre ads | Daily spend and sales per sponsored listing straight into the sheet | VPS |
| Dafiti ads balance | Tracks the prepaid ads balance in the sheet | GAS |
| TikTok per store | TikTok sales split by store in the monthly sheet | VPS |
| Live-stream commissions | Self-updating commission sheet for TikTok live streams | VPS + GAS |
| Listing review | Five-pillar listing review sheet, with automatic pre-review for Mercado Livre | GAS |

## Stock, orders and invoices

| Automation | What it does | Where |
|---|---|---|
| [Stock alerts](projetos/04-alerta-de-estoque/README.en.md) | Telegram alert when a size sells out or is running low on any channel | VPS |
| Stock sheet hit zero | Alert when a size hits zero in the stock sheet | VPS |
| Website orders | Tells customer service when an order has been awaiting payment for 30 min or is cancelled | VPS |
| Amazon NF-e | Issues invoices for Amazon orders through the ERP, via API and, where the API falls short, via the screen | PC |
| Late shipment | Warns about Amazon orders close to missing the shipping deadline | VPS |
| Order without SKU | Instant alert when a dropshipping partner's order enters the ERP without the model's SKU | VPS |
| Sale without variant | Finds and fixes TikTok sales that reach the ERP without size and color | PC |
| Partner settlement | Builds the fortnightly dropshipping settlement in Excel | PC |

## Customer service

| Automation | What it does | Where |
|---|---|---|
| [Multichannel customer service](projetos/05-atendimento-multicanal/README.en.md) | WhatsApp-style panel that replies straight to the marketplace + response-deadline watcher on Telegram | VPS + Web |
| [Returns bot](projetos/06-robo-de-devolucoes/README.en.md) | Logs each return with the reason from the channel and issues the return invoice through the ERP's screen | VPS + PC |
| Amazon chat | The API does not deliver messages: an Apps Script reads and replies through the e-mail Amazon relays to | GAS |
| TikTok chat | The API does not open chat to small stores: reads only the conversation list from the screen, once an hour, without opening any | PC |

## Websites

| Automation | What it does | Where |
|---|---|---|
| [Static wholesale catalog](projetos/10-catalogo-atacado-estatico/README.en.md) | Mirrors a Google Sites catalog into a fast static site every 30 min | VPS |
| SEO audit | Technical diagnosis of both websites: checkout, images, caching and AI-crawler access at the CDN | PC |
