# Wholesale catalog: a fast static mirror of a Google Sites site

> The team keeps editing the catalog in Google Sites; every 30 minutes a bot copies what changed into a lightweight static site with optimized photos and search, checks it page by page, and only publishes if it matches the original.

**Stack:** TypeScript (Bun) and Node.js, Playwright (headless Chrome), sharp (WebP), Cloudflare Pages (wrangler), Google Apps Script (alert email) · **Runs on:** Linux VPS, systemd timer every 30 minutes · **In production since:** October 2026

## The problem

The wholesale catalog was a Google Sites site: easy for the team to edit, no developer needed. But for customers it was
heavy to load, especially on a phone over a mobile network.

Switching tools would have taken away the team's ability to edit on their own. The idea was to keep Google Sites as
the "editing panel" and serve customers a faithful, lightweight, fast copy that updates itself.

## The solution

A pipeline that reads the Google Sites pages already rendered, the way a customer sees them, and generates a static
site with the same measurements, colors, carousels and buttons:

1. **Extract** (`extrair.mjs`): opens each page in Chrome (desktop and phone), records the structure of sections,
   columns and blocks (rich text with the style of each run, image, carousel, button, divider, map) and stores the
   photos.
2. **Images** (`imagens.ts`): converts each photo to WebP at 400, 800, 1200 and 1600 px wide (cover images get a larger
   version), never upscaling a small photo.
3. **Generate** (`gerar.ts`): builds HTML, CSS and JS with no libraries, with `srcset`/`sizes`, carousels that only
   load their photos when they get close to the viewport, and a search index (`busca.json`) of the products.
4. **Check and publish** (`atualizar.ts`): compares the result with Google Sites and publishes to Cloudflare Pages.

## How it works

```mermaid
flowchart LR
  GS[Google Sites<br/>where the team edits] -->|lightweight<br/>fingerprint| CK{Changed or<br/>different?}
  CK -->|no| FIM[Nothing to do]
  CK -->|yes| EX[Extract pages<br/>Playwright]
  EX --> CF{Matches the<br/>published Google page?}
  CF -->|different| EX
  CF -->|same| IMG[WebP 400 to 1600 px]
  IMG --> TR{Safeguards}
  TR -->|problem| MAIL[Do not publish<br/>and email]
  TR -->|ok| GEN[HTML, CSS, JS<br/>and search index]
  GEN --> PUB[Cloudflare Pages]
  PUB --> AUD[Audit:<br/>domain vs Google]
```

On every run:

- Computes a **fingerprint** for each page: the hash of the HTML structure (without scripts, the menu, or the tokens
  that change on every load) plus, for each photo, the hash of its first 4 KB and its total size, read with a `Range`
  request. It detects even a swapped photo without downloading whole photos. A normal run uses about 10 to 15 MB. A
  full copy downloads about 1.6 GB and takes around 15 minutes.
- **Audits end to end** the pages that did not change: compares buttons, carousels and texts on the published domain
  with Google, and the set of photos on Google with the set used on the site. A page that differs is copied again,
  whatever the cause.
- Extracts only the pages that changed or differ, checks again and publishes.

## Technical decisions worth highlighting

- **Photos stored by content hash.** Google Sites photo links are tokens that change on every load and expire within
  minutes; asking for a different size returns 403. So the extractor keeps the bytes the browser itself already
  downloaded and names the file by the hash of its content. The same photo is never downloaded or converted twice.
- **Check before publishing, and again after.** Right after an edit, Google sometimes serves an old cached version.
  After extracting, the bot compares buttons and carousels with the published HTML; if they don't match, it waits and
  extracts again (up to 2 more times). A page that still differs goes back to its previous version, is left without a
  fingerprint (so it is retried on the next run), and only triggers an email if it persists for 3 runs in a row.
- **Safeguards against publishing something broken.** It does not publish if a block type the generator doesn't know
  yet shows up, if a photo failed to download, if the phone geometry didn't match the desktop one, if a page came out
  empty, if the site shrank by more than 30%, or if a page lost more than half of its blocks. In those cases it
  restores the good data and sends an email (the same problem is only reported again after 24 h, and another email
  goes out when things are back to normal).
- **Phone measurements without downloading photos.** The phone pass is only used for geometry (widths and spacing), so
  photos are replaced by a 1-pixel PNG at the browser's network layer. The layout doesn't change and the download
  drops by about 90%.
- **One run at a time, no broken state.** A lock file prevents two simultaneous runs (valid for 3 h, in case a run dies
  midway), WebP files no longer in use are deleted, and the publishing tool's login is refreshed once a day so it
  doesn't expire during weeks with no changes.
- **Browser tests.** `testar.mjs` checks the generated site with Playwright: every photo and internal link exists, the
  menu opens on a phone, the carousel swipes and lights up the right dot, search finds a product and takes you to it,
  a missing page returns 404, and there are no JavaScript errors in the console.

## Results

- The team keeps editing in Google Sites as before, and customers get a lightweight static site with WebP photos sized
  for each screen and product search.
- The copy stays faithful on its own, every 30 minutes, and corrects itself when Google serves a stale version.
- When something can't be copied safely, the customer-facing site keeps the last good version and the team gets an
  email with the reason.
- The routine moved from an office computer (which stopped everything when it went to sleep) to the VPS.

## Files

| File | What it does |
|---|---|
| `src/scripts/atualizar.ts` | The run: fingerprint, audit, extraction with re-checking, safeguards, generation, publishing and alerts |
| `src/scripts/extrair.mjs` | Reads the rendered Google Sites pages (desktop and phone) and stores the structure and the photos by hash |
| `src/scripts/digital.ts` | Lightweight fingerprint of each page (HTML structure + first 4 KB of each photo) and menu reading |
| `src/scripts/auditar.ts` | End-to-end audit: published domain vs Google Sites (buttons, carousels, texts and photos) |
| `src/scripts/imagens.ts` | Converts photos to WebP at 400 to 1600 px wide |
| `src/scripts/gerar.ts` | Generates the static site (one HTML per page, fonts in use, icons) and the search index |
| `src/scripts/servir.ts` | Local server to check the generated site |
| `src/scripts/testar.mjs` | Browser tests of the generated site (Playwright) |
| `src/modelo/` | CSS, JS (menu, carousels and search, no libraries), 404 page and cache headers |
| `src/publicar.json` | Publishing target (example) |

The Google Sites address, the domain and the brand name in the code are examples, and the brand colors were replaced
with neutral ones. Email alerts go through the Web App in `compartilhado/planilha.ts`.
