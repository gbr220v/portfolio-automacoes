# API clients for 8 marketplaces and the ERP

> Every marketplace authenticates its own way, and several of them rotate the token on every renewal. I wrote a single
> client layer (`conectar` + `chamar`, "connect" + "call") that serves every bot in the operation, on several machines
> at once, without one machine killing another's token.

**Stack:** TypeScript (Bun; the Amazon client also runs on Node) · OAuth2 (`client_credentials`,
`authorization_code` + PKCE) · HMAC-SHA256 signatures · AES-128-CBC · ssh ·
**Runs on:** inside the bots, on the Linux VPS and on the office's Windows PCs ·
**In production since:** 09/2026

The code lives in [`../../compartilhado/`](../../compartilhado/) ("shared"), because the other projects in this
portfolio import it from there. This folder holds the case study and, in [`docs/`](docs/), one summary per channel of
what each API taught (in Portuguese).

## The problem

- The operation sells on 8 marketplaces (Mercado Livre, Shopee, TikTok Shop, Dafiti, Magalu, Amazon, SHEIN and
  Netshoes), with up to 3 company tax IDs (CNPJs) per channel (5 stores on TikTok). Behind them sit an **ERP** (SoftUp,
  the system that receives orders, issues invoices and controls stock) and a monthly Google spreadsheet.
- Each channel authenticates differently: OAuth2 with and without PKCE, an HMAC signature on every request (each with
  its own recipe), a key that arrives encrypted, a fixed pair of headers.
- With several stores on the same channel, the risk is **reading from one store and writing to another**.
- **Rotating tokens.** On Mercado Livre, Shopee, TikTok and Magalu the *refresh token* (the key that issues a new access
  token) is single-use: whoever renews gets a new pair, and the old one dies. Once the bots moved to a VPS and people
  kept running scripts on their PCs, two machines started renewing the same account, each with its own copy of the
  file. The second one used a refresh token that was already dead, and the account stayed down until someone
  re-authorized it in the browser.
- Platform errors are vague ("JSON Parse error", a `403` with no reason, a message in Chinese) and each one rate-limits
  in its own way.

## The solution

- **One file per channel** in `compartilhado/canais/`, all with the same shape:
  - `conectar(store)` returns a valid credential: it reads it from the file, renews it when it is about to expire and
    checks that the credential really belongs to the requested store;
  - `chamar(...)` signs the request, retries what is transient and, on error, returns the platform's real reason.
- **`tokens.ts`:** the VPS became the **owner of every rotating token**. The PC pulls the token from it before reading
  and pushes it back right after renewing.
- **No secret in the code:** keys and tokens live in files in the `CREDENCIAIS` folder (an environment variable).
- **One summary per channel** in [`docs/`](docs/): authentication, token lifetime, limits and the errors that already
  happened.

## How it works

```mermaid
flowchart LR
  R["Bot or script"] --> C["conectar(store)"]
  C --> P["puxarToken: does the VPS have a newer one?"]
  P --> V{"Expiring soon?"}
  V -- no --> CH["chamar: sign and send"]
  V -- yes --> RN["renew on the platform"]
  RN --> S["save right away + empurrarToken to the VPS"]
  S --> CH
  CH --> API[("Marketplace API")]
  API -- "429 / limit" --> CH
  API -- "401" --> RN
```

## Technical decisions worth highlighting

1. **The VPS owns the token (the problem of two machines renewing the same account).** I did not build a token server:
   ssh and the file's modification time were enough.
   - `puxarToken` ("pull token"), before reading: a single ssh command returns the date and the content of the file on
     the VPS. The PC only writes if the remote one is newer (with a 2 s margin), only writes complete JSON
     (`JSON.parse` before writing) and copies the remote date onto the local copy (`utimesSync`), so the next
     comparison is fair.
   - `empurrarToken` ("push token"), right after renewing: writes to a `.tmp` with `umask 077`, hands the file to the
     bots' user and runs `mv`. The swap is atomic: the bot on the VPS never reads half a file.
   - On the VPS both functions do nothing, because the file there is the official one. The renewal timers run there
     overnight, so during the day the PC almost always just pulls. Without network, the PC carries on with the local
     file and logs the reason.
   - The same module serves Bling (the hub used for bulk product listing), whose program runs on Node: that is why ssh
     goes through `node:child_process`, which works on both.
2. **Single-use refresh saved immediately, and a store check.** The new pair is written before anything else: if the
   process dies right after the renewal, the token is not lost. During authorization, each client checks whose
   credential it is before saving (the user on Mercado Livre, the JWT `tenant` on Magalu, the `openKeyId` on SHEIN) and
   refuses if it belongs to another store (browser logged into the wrong account). Every function takes the store as
   its first argument.
3. **Retry only what is transient.** `429` and `409` on Mercado Livre; TikTok's rate-limit codes and non-JSON
   responses, with growing waits; `429` on Amazon and Magalu. On Mercado Livre and Magalu, a `401` renews the token once
   and retries. Everything else becomes an error carrying the platform's real message.
4. **Do not insist when the platform blocks you.** Magalu's login blocked the VPS IP after more than a thousand renewal
   requests in one night. The client now pauses for 15 minutes per store and per machine after a refusal, and keeps
   using the current token until it expires ([docs/magalu.md](docs/magalu.md)).
5. **Respect each API's caps and limits.** A 20 req/s queue on Dafiti (the cap is 30). On Amazon, the listing search
   stops at 1,000: the client reads in ascending and descending order, merges and checks against the reported total.
   On SHEIN, whose documentation only opens after login, the signature and decryption were ported from the official
   Java SDK and tested offline before the first call.
6. **Know when not to integrate.** Netshoes accepts only one integration per store, and the store's one belongs to the
   ERP. Integrating would mean replacing the ERP, so I closed the integration and recorded why
   ([docs/netshoes.md](docs/netshoes.md)).

## Results

- 7 channels in production with their own client (Mercado Livre, Shopee, TikTok Shop, Dafiti, Magalu, Amazon and
  SHEIN), plus the ERP and the monthly spreadsheet. Netshoes was studied and closed, with the reason documented.
- The ~34 scheduled bots on the VPS (see [`../02-robos-na-vps/`](../02-robos-na-vps/README.en.md)) and the day-to-day
  scripts import these clients. Changing machines does not change the code: only the `CREDENCIAIS` folder.
- Rotating tokens now coexist across several machines, with the VPS renewing them overnight.
- Payout reconciliation (what the marketplace pays the store after fees) matches the statement to the cent: Dafiti on
  671 of 673 items, Amazon on 80 of 80 orders, Magalu on every order checked.

## Files

| File | What it does |
|---|---|
| [`../../compartilhado/canais/mercadolivre.ts`](../../compartilhado/canais/mercadolivre.ts) | Mercado Livre: OAuth2 `client_credentials` and `authorization_code` + PKCE |
| [`../../compartilhado/canais/shopee.ts`](../../compartilhado/canais/shopee.ts) | Shopee: HMAC-SHA256 signature and rotating refresh token |
| [`../../compartilhado/canais/tiktok.ts`](../../compartilhado/canais/tiktok.ts) | TikTok Shop: HMAC-SHA256 signature and growing waits on rate-limit codes |
| [`../../compartilhado/canais/dafiti.ts`](../../compartilhado/canais/dafiti.ts) | Dafiti: `client_credentials` with Basic, in-memory token, 20 req/s queue |
| [`../../compartilhado/canais/magalu.ts`](../../compartilhado/canais/magalu.ts) | Magalu: `authorization_code`, store checked by `tenant`, pause after a refusal |
| [`../../compartilhado/canais/amazon.ts`](../../compartilhado/canais/amazon.ts) | Amazon SP-API: 1-hour LWA token and full listing read |
| [`../../compartilhado/canais/shein.ts`](../../compartilhado/canais/shein.ts) | SHEIN: `x-lt-*` signature and AES decryption of the key |
| [`../../compartilhado/tokens.ts`](../../compartilhado/tokens.ts) | `puxarToken` / `empurrarToken`: the VPS as owner of the rotating tokens |
| [`../../compartilhado/softup-config.ts`](../../compartilhado/softup-config.ts) and [`softup-mcp-config.ts`](../../compartilhado/softup-mcp-config.ts) | ERP keys, on the PC and on the VPS |
| [`../../compartilhado/planilha.ts`](../../compartilhado/planilha.ts) | Client for the Web App (Google Apps Script) that reads and writes the monthly spreadsheet and sends e-mail |
| [`docs/`](docs/) | One summary per channel (Portuguese): [Mercado Livre](docs/mercado-livre.md), [Shopee](docs/shopee.md), [TikTok Shop](docs/tiktok-shop.md), [Dafiti](docs/dafiti.md), [Magalu](docs/magalu.md), [Amazon](docs/amazon.md), [SHEIN](docs/shein.md), [Netshoes](docs/netshoes.md) |
