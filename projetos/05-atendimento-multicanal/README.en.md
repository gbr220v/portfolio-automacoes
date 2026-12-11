# Multichannel customer service: conversation panel and SLA watcher on Telegram

> Customer messages from three marketplaces were spread across seven different dashboards, and response deadlines
> kept slipping. I built a watcher that flags on Telegram who is waiting for an answer, and a WhatsApp-style web panel
> that brings every conversation together and replies straight to the marketplace.

**Stack:** Bun + TypeScript · SQLite (`bun:sqlite`) · `Bun.serve` with framework-free HTML/CSS/JS · Mercado Livre,
Shopee (Open Platform) and Magalu APIs · Telegram Bot API · **Runs on:** Linux VPS: the panel is a systemd service
listening only on 127.0.0.1, exposed through an HTTPS tunnel (no open ports); the watcher is a systemd timer that
fires every minute · **In production since:** 11/2026 (watcher) and 12/2026 (panel)

## The problem

- The business sells on three marketplaces with several accounts (one per company tax ID): Mercado Livre with 2
  accounts, Shopee with 3 and Magalu with 2. Each account has its own inbox: pre-sale questions, post-sale messages,
  chat and customer-service tickets.
- Marketplaces measure the **SLA** (time to first response), and it feeds into the store's reputation. Nobody was
  watching seven dashboards all day, and replies were late.
- Each channel has its own traps: on Shopee, auto-replies and Shopee's own assistant look like "a reply from the
  store"; on Mercado Livre, opening a conversation through the API marks it as read; Mercado Livre post-sale messages
  are capped at 350 characters.

## The solution

Two programs that share the same "who is waiting" rule:

- **Watcher (`src/vigia/`).** Every minute it reads the channels. When a customer is left waiting, it sends a Telegram
  alert with the account, the order number, the customer's full message and a **"Reply in the panel"** button. When
  someone replies, the alert is edited to "answered in X min" and gets a 👌 reaction. While anyone is still waiting,
  **a single reminder list** goes out (replacing the previous one) whenever someone crosses 30 min, 1 h, 2 h or 4 h.
  No list goes out overnight. At 8 a.m. a summary of the previous day arrives, which also proves the watcher is alive.
- **Panel (`src/painel/`).** A WhatsApp-style page: conversation list on the left (longest wait first), the
  conversation as chat bubbles on the right, the product being discussed pinned at the top with a link, and a reply
  box that already enforces the channel's character limit. The reply goes out through the marketplace API. One login
  for the whole team, with the password in an environment variable.

Two extensions exist outside this excerpt: Amazon chat arrives by e-mail and is read through Gmail/Apps Script (the
SP-API does not deliver buyer messages), and TikTok Shop chat is read from the screen (the API does not open chat to
small sellers).

## How it works

```mermaid
flowchart LR
  ML[Mercado Livre API] --> R[regras.ts: bubbles and who is waiting]
  SP[Shopee API] --> R
  MG[Magalu API] --> R
  R --> V[vigia.ts: 1-minute timer]
  V -->|alert, list, 👌| TG[Telegram]
  TG -->|Reply in the panel button| P[Web panel]
  R --> P
  P -->|SQLite: conversations, sends| DB[(painel.db)]
  P -->|reply| ML
  P -->|reply| SP
  P -->|reply| MG
```

## Technical decisions worth highlighting

1. **Read without marking as read.** Both the panel and the watcher read Mercado Livre messages with
   `mark_as_read=false`. If the panel marked them as read, the watcher would miss them. Marking as read is explicit and
   only happens when the store spoke last: on Mercado Livre it is a read without that parameter (the API has no other
   way to mark a conversation as read); on Magalu it is the conversation's `read_by` endpoint. While a customer is
   waiting, the conversation stays unread on the marketplace.
2. **One tested rule for "waiting".** `regras.ts` turns each API response into chat bubbles and decides who is
   waiting, and the watcher imports the same functions. Auto-replies (`auto_reply`, out-of-office, `server` origin)
   and the customer's conversation with Shopee's assistant (which arrives packed inside a `bundle_message`) do not
   count as a reply. A customer writing from a desktop browser arrives with a different origin (`pc_mall_minichat`)
   and counts too.
3. **Reminders redesigned after an incident.** The first version nagged every 15 min per customer and produced about
   600 messages in a day and a half for each recipient. The rule became a pure function (`cobranca.ts`, no network,
   with tests): a single list, milestones at 30 min / 1 h / 2 h / 4 h, and nothing from 10 p.m. to 7 a.m. The alert
   for a new customer still goes out immediately, silently at night.
4. **Sending with brakes.** Sending starts disabled and is enabled per message type
   (`PAINEL_ENVIO=pergunta,posvenda,chat`). Each send carries an idempotency key, only one reply per conversation can
   be in flight (the login is shared; a second one comes back with a warning), and everything is logged in the
   `envios` table with the text and the channel's response. A conversation locked by the marketplace (mediation,
   cancelled order) does not accept replies and does not count as waiting.
5. **Security for an internet-facing panel.** Constant-time password check (`timingSafeEqual`); 10 failures in
   15 min lock the IP; session in an `HttpOnly` + `SameSite=Lax` cookie; every POST must come from the page itself
   (Origin); CSP with no third-party scripts; HSTS; everything a customer writes is rendered as text, never as HTML.
   The server listens only on 127.0.0.1, and the real client IP (`cf-connecting-ip`) is trusted only when the
   request comes from the local tunnel.
6. **The alert follows the conversation.** The watcher stores the id of each Telegram alert so it can edit it later
   ("answered in X min", 👌 reaction, button removed) and delete the previous reminder list. A Magalu late-dispatch
   notice, which does not accept replies, leaves the queue on its own once the orders API shows the shipment was
   invoiced or dispatched.

## Results

- Reminders dropped from about 600 messages in a day and a half to one self-replacing list, sent only when someone
  crosses a waiting milestone.
- The panel covers 7 accounts across 3 marketplaces on a single screen, and the link in the Telegram alert opens the
  conversation directly.
- Acceptance test on day one: 9 replies sent from the panel, 9 delivered and confirmed through the channel API, and
  the waiting queue went to zero.
- On Shopee, replying from the panel already marks the conversation as read on the marketplace: after 39 replies from
  the panel, none of the week's 30 conversations was pending.

## Files

| File | What it does |
|---|---|
| `src/painel/servidor.ts` | HTTP server: login, sessions, security headers and the `/api/estado`, `/api/conversa`, `/api/enviar` and `/anexo/ML/...` routes |
| `src/painel/canais.ts` | Reads Mercado Livre, Shopee and Magalu every 30 s, stores them, sends the reply to the channel and marks conversations as read |
| `src/painel/regras.ts` | Turns each API response into chat bubbles and decides who is waiting (the same rule the watcher uses) |
| `src/painel/regras.test.ts` | Tests for the rules: auto-replies, Shopee assistant, desktop customers, Magalu tickets |
| `src/painel/banco.ts` | SQLite (WAL): conversations, messages, sessions, cache and a log of every send |
| `src/painel/publico/` | The UI (plain HTML, CSS and JS, no third-party library) |
| `src/vigia/vigia.ts` | The watcher run: reads the channels, alerts on Telegram, edits the alert when someone replies, sends the reminder list and the 8 a.m. summary |
| `src/vigia/cobranca.ts` | When the reminder list goes out (waiting milestones and overnight silence), no network |
| `src/vigia/cobranca.test.ts` | Tests for the reminders |
| `../../compartilhado/canais/` | API clients (Mercado Livre, Shopee, Magalu) used by both programs |
