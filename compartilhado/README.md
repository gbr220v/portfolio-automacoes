# compartilhado/

Os clientes de API que os outros projetos importam. Todos são TypeScript para o **Bun** e seguem o mesmo molde:
`conectar(conta)` devolve uma credencial válida (renova sozinho quando precisa) e `chamar(...)` assina a requisição,
repete o que é passageiro e devolve o motivo real do erro.

O estudo de caso desta camada está em [`../projetos/01-clientes-api-marketplaces/`](../projetos/01-clientes-api-marketplaces/README.md).

**Nenhum segredo fica no código.** Chaves e tokens são lidos de arquivos na pasta `CREDENCIAIS`
(`process.env.CREDENCIAIS ?? "./credenciais"`). As lojas aparecem como `A`, `B`, `C` (e `A2`, `C2` no TikTok).

| Arquivo | O que tem |
|---|---|
| `canais/mercadolivre.ts` | Mercado Livre: OAuth2 `client_credentials` (conta dona do app) e `authorization_code` + PKCE (outras contas), refresh token de uso único salvo na hora, nova tentativa em 429/409 e renovação em 401 |
| `canais/shopee.ts` | Shopee Open Platform v2: assinatura HMAC-SHA256, descoberta do host (produção/teste, Brasil/global), refresh token que gira |
| `canais/tiktok.ts` | TikTok Shop: assinatura HMAC-SHA256 da API 202309, backoff exponencial nos códigos de limite e em resposta que não é JSON, envio de imagem multipart |
| `canais/magalu.ts` | Magalu: OAuth2 `authorization_code` no ID Magalu, conferência da loja pelo `tenant` do JWT, pausa de 15 min depois de renovação recusada |
| `canais/dafiti.ts` | Dafiti Seller Center: OAuth2 `client_credentials` (Basic), token só em memória, fila de 20 req/s (o teto é 30), paginação e desembrulho da lista |
| `canais/shein.ts` | SHEIN Open Platform: assinatura `x-lt-*` e decifragem AES-128-CBC da `secretKey`, portadas do SDK oficial em Java |
| `canais/amazon.ts` | Amazon SP-API: token LWA de 1 h pelo refresh token, nova tentativa em 429 e leitura de todos os anúncios passando do teto de 1.000 da busca |
| `tokens.ts` | `puxarToken` / `empurrarToken`: a VPS é a dona dos tokens que giram; o PC puxa antes de ler e empurra depois de renovar (ssh) |
| `softup-config.ts` | Chaves do ERP SoftUp: do `.env` no PC, do arquivo de chaves na VPS |
| `softup-mcp-config.ts` | Trecho mínimo do `config.ts` do servidor MCP do ERP (tipo `Config` e `carregarConfig`), de que o `softup-config.ts` depende |
| `planilha.ts` | Cliente do Web App em Apps Script que lê e grava a planilha do mês: redirecionamento seguido à mão, `id` idempotente nas novas tentativas. Também `enviarEmail` (e-mail com anexos pela conta do robô) e `lerEstoque` / `PlanilhaEstoque` (a planilha de estoque) |
| `regra-preco.ts` | Só reexporta a regra de preço de todos os canais, que mora no projeto [`03-precificacao-e-margem`](../projetos/03-precificacao-e-margem/) |
