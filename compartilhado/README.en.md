# compartilhado/ (shared)

The API clients that the other projects import. They are all TypeScript for **Bun** and share the same shape:
`conectar(conta)` ("connect(account)") returns a valid credential, renewing it when needed, and `chamar(...)` ("call")
signs the request, retries what is transient and surfaces the platform's real error reason.

The case study for this layer is in [`../projetos/01-clientes-api-marketplaces/`](../projetos/01-clientes-api-marketplaces/README.en.md).

**No secret lives in the code.** Keys and tokens are read from files in the `CREDENCIAIS` folder
(`process.env.CREDENCIAIS ?? "./credenciais"`). Stores show up as `A`, `B`, `C` (plus `A2`, `C2` on TikTok).
Code comments are in Portuguese.

| File | What it holds |
|---|---|
| `canais/mercadolivre.ts` | Mercado Livre: OAuth2 `client_credentials` (account that owns the app) and `authorization_code` + PKCE (other accounts), single-use refresh token saved right away, retry on 429/409 and renewal on 401 |
| `canais/shopee.ts` | Shopee Open Platform v2: HMAC-SHA256 signature, host discovery (production/test, Brazil/global), rotating refresh token |
| `canais/tiktok.ts` | TikTok Shop: HMAC-SHA256 signature for the 202309 API, exponential backoff on rate-limit codes and on non-JSON responses, multipart image upload |
| `canais/magalu.ts` | Magalu: OAuth2 `authorization_code` on ID Magalu, store check through the JWT `tenant`, 15-minute pause after a refused renewal |
| `canais/dafiti.ts` | Dafiti Seller Center: OAuth2 `client_credentials` (Basic), in-memory token, 20 req/s queue (the cap is 30), pagination and list unwrapping |
| `canais/shein.ts` | SHEIN Open Platform: `x-lt-*` signature and AES-128-CBC decryption of the `secretKey`, ported from the official Java SDK |
| `canais/amazon.ts` | Amazon SP-API: 1-hour LWA token from the refresh token, retry on 429 and full listing read past the search's 1,000-item cap |
| `tokens.ts` | `puxarToken` / `empurrarToken` (pull/push token): the VPS owns the rotating tokens; the PC pulls before reading and pushes after renewing (over ssh) |
| `softup-config.ts` | SoftUp ERP keys: from `.env` on the PC, from the key file on the VPS |
| `softup-mcp-config.ts` | Minimal excerpt of the ERP MCP server's `config.ts` (`Config` type and `carregarConfig`), which `softup-config.ts` depends on |
| `planilha.ts` | Client for the Apps Script Web App that reads and writes the monthly spreadsheet: redirect followed by hand, idempotent `id` across retries. Also `enviarEmail` (e-mail with attachments from the bot's account) and `lerEstoque` / `PlanilhaEstoque` (the stock spreadsheet) |
| `regra-preco.ts` | Only re-exports the pricing rule for every channel, which lives in project [`03-precificacao-e-margem`](../projetos/03-precificacao-e-margem/) |
