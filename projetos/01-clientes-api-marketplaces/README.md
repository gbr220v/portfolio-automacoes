# Clientes de API para 8 marketplaces e o ERP

> Cada marketplace autentica de um jeito, e vários trocam o token a cada renovação. Escrevi uma camada única de
> clientes (`conectar` + `chamar`) que serve todos os robôs da operação, em várias máquinas ao mesmo tempo, sem que
> uma derrube o token da outra.

**Stack:** TypeScript (Bun; o cliente da Amazon também roda no Node) · OAuth2 (`client_credentials`,
`authorization_code` + PKCE) · assinaturas HMAC-SHA256 · AES-128-CBC · ssh ·
**Roda em:** dentro dos robôs, na VPS Linux e nos PCs Windows do escritório ·
**Em produção desde:** 09/2026

O código está em [`../../compartilhado/`](../../compartilhado/), porque os outros projetos do portfólio importam dali.
Esta pasta tem o estudo de caso e, em [`docs/`](docs/), um resumo por canal do que cada API ensinou.

## O problema

- A operação vende em 8 marketplaces (Mercado Livre, Shopee, TikTok Shop, Dafiti, Magalu, Amazon, SHEIN e Netshoes),
  com até 3 CNPJs por canal (5 lojas no TikTok). Por trás, um **ERP** (a SoftUp, o sistema que recebe os pedidos,
  emite as notas fiscais e controla o estoque) e uma planilha do mês no Google.
- Cada canal autentica de um jeito: OAuth2 com e sem PKCE, assinatura HMAC em toda requisição (cada um com a sua
  receita), chave que chega cifrada, um par fixo de headers.
- Com várias lojas no mesmo canal, o risco é **ler numa loja e gravar em outra**.
- **Tokens que giram.** No Mercado Livre, na Shopee, no TikTok e no Magalu o *refresh token* (a chave que gera um novo
  token de acesso) é de uso único: quem renova recebe um par novo, e o antigo morre. Quando os robôs foram para uma VPS
  e as pessoas seguiram rodando scripts nos PCs, duas máquinas passaram a renovar a mesma conta, cada uma com a sua
  cópia do arquivo. A segunda usava um refresh já morto, e a conta caía até alguém autorizar de novo pelo navegador.
- Os erros das plataformas são vagos ("JSON Parse error", `403` sem motivo, mensagem em chinês) e cada uma limita a
  taxa de chamadas de um jeito.

## A solução

- **Um arquivo por canal** em `compartilhado/canais/`, todos com o mesmo molde:
  - `conectar(loja)` devolve uma credencial válida: lê do arquivo, renova quando falta pouco para vencer e confere se
    a credencial é mesmo da loja pedida;
  - `chamar(...)` assina a requisição, repete o que é passageiro e, no erro, devolve o motivo real da plataforma.
- **`tokens.ts`:** a VPS passou a ser a **dona de cada token que gira**. O PC puxa o token dela antes de ler e empurra
  para ela logo depois de renovar.
- **Nenhum segredo no código:** chaves e tokens ficam em arquivos na pasta `CREDENCIAIS` (variável de ambiente).
- **Um resumo por canal** em [`docs/`](docs/): autenticação, validade do token, limites e os erros que já aconteceram.

## Como funciona

```mermaid
flowchart LR
  R["Robô ou script"] --> C["conectar(loja)"]
  C --> P["puxarToken: a VPS tem um mais novo?"]
  P --> V{"Vence logo?"}
  V -- não --> CH["chamar: assina e envia"]
  V -- sim --> RN["renova na plataforma"]
  RN --> S["salva na hora + empurrarToken para a VPS"]
  S --> CH
  CH --> API[("API do marketplace")]
  API -- "429 / limite" --> CH
  API -- "401" --> RN
```

## Decisões técnicas que valem destacar

1. **A VPS é a dona do token (o problema de duas máquinas renovando a mesma conta).** Não criei um servidor de tokens:
   bastaram ssh e a data de modificação do arquivo.
   - `puxarToken`, antes de ler: um só comando ssh devolve a data e o conteúdo do arquivo na VPS. O PC só grava se o
     de lá for mais novo (com 2 s de folga), só grava JSON inteiro (`JSON.parse` antes de escrever) e copia a data de
     lá para a cópia local (`utimesSync`), para a comparação seguinte ser justa.
   - `empurrarToken`, logo depois de renovar: grava num `.tmp` com `umask 077`, passa o arquivo ao usuário dos robôs e
     faz `mv`. A troca é atômica: o robô da VPS nunca lê meio arquivo.
   - Na VPS as duas funções não fazem nada, porque o arquivo de lá é o oficial. Os timers de renovação rodam lá de
     madrugada, então de dia o PC quase sempre só puxa. Sem rede, o PC segue com o arquivo local e avisa o motivo.
   - O mesmo módulo atende o Bling (o hub usado para cadastrar produtos em massa), cujo programa roda no Node: por isso
     o ssh usa `node:child_process`, que serve aos dois.
2. **Refresh de uso único salvo na hora, e conferência da loja.** O par novo é gravado antes de qualquer outra coisa:
   se o processo cair logo depois da renovação, o token não se perde. Na autorização, cada cliente confere de quem é a
   credencial antes de salvar (o usuário no Mercado Livre, o `tenant` do JWT no Magalu, o `openKeyId` na SHEIN) e
   recusa se for a de outra loja (navegador logado na conta errada). Toda função recebe a
   loja como primeiro argumento.
3. **Repetir só o que é passageiro.** `429` e `409` no Mercado Livre; os códigos de limite do TikTok e resposta que não
   é JSON, com espera crescente; `429` na Amazon e no Magalu. No Mercado Livre e no Magalu, um `401` renova o token uma
   vez e repete. O resto vira erro com a mensagem real da plataforma.
4. **Não insistir quando a plataforma bloqueia.** O login do Magalu bloqueou o IP da VPS depois de mais de mil pedidos
   de renovação numa madrugada. O cliente passou a pausar 15 minutos por loja e por máquina depois de uma recusa e a
   usar o token atual até ele vencer ([docs/magalu.md](docs/magalu.md)).
5. **Respeitar tetos e limites de cada API.** Fila de 20 req/s na Dafiti (o teto é 30). Na Amazon, a busca de anúncios
   para em 1.000: o cliente lê em ordem crescente e decrescente, junta e confere com o total informado. Na SHEIN, cuja
   documentação só abre com login, a assinatura e a decifragem foram portadas do SDK oficial em Java e testadas sem
   rede antes da primeira chamada.
6. **Saber quando não integrar.** A Netshoes só aceita uma integração por loja, e a da loja é a do ERP. Integrar
   significaria trocar o ERP, então encerrei a integração e registrei o motivo ([docs/netshoes.md](docs/netshoes.md)).

## Resultado

- 7 canais em produção com cliente próprio (Mercado Livre, Shopee, TikTok Shop, Dafiti, Magalu, Amazon e SHEIN), mais
  o ERP e a planilha do mês. A Netshoes foi estudada e encerrada, com o motivo documentado.
- Os cerca de 34 robôs agendados da VPS (ver [`../02-robos-na-vps/`](../02-robos-na-vps/)) e os scripts do dia a dia
  importam estes clientes. Mudar de máquina não muda o código: só a pasta `CREDENCIAIS`.
- Os tokens que giram passaram a conviver em várias máquinas, com a VPS renovando de madrugada.
- A conciliação do repasse (o que o marketplace paga à loja depois das taxas) bate ao centavo com o extrato: Dafiti em
  671 de 673 itens, Amazon em 80 de 80 pedidos, Magalu em todos os pedidos conferidos.

## Arquivos

| Arquivo | O que faz |
|---|---|
| [`../../compartilhado/canais/mercadolivre.ts`](../../compartilhado/canais/mercadolivre.ts) | Mercado Livre: OAuth2 `client_credentials` e `authorization_code` + PKCE |
| [`../../compartilhado/canais/shopee.ts`](../../compartilhado/canais/shopee.ts) | Shopee: assinatura HMAC-SHA256 e refresh token que gira |
| [`../../compartilhado/canais/tiktok.ts`](../../compartilhado/canais/tiktok.ts) | TikTok Shop: assinatura HMAC-SHA256 e espera crescente nos códigos de limite |
| [`../../compartilhado/canais/dafiti.ts`](../../compartilhado/canais/dafiti.ts) | Dafiti: `client_credentials` com Basic, token em memória, fila de 20 req/s |
| [`../../compartilhado/canais/magalu.ts`](../../compartilhado/canais/magalu.ts) | Magalu: `authorization_code`, loja conferida pelo `tenant`, pausa depois de recusa |
| [`../../compartilhado/canais/amazon.ts`](../../compartilhado/canais/amazon.ts) | Amazon SP-API: token LWA de 1 h e leitura completa dos anúncios |
| [`../../compartilhado/canais/shein.ts`](../../compartilhado/canais/shein.ts) | SHEIN: assinatura `x-lt-*` e decifragem AES da chave |
| [`../../compartilhado/tokens.ts`](../../compartilhado/tokens.ts) | `puxarToken` / `empurrarToken`: a VPS como dona dos tokens que giram |
| [`../../compartilhado/softup-config.ts`](../../compartilhado/softup-config.ts) e [`softup-mcp-config.ts`](../../compartilhado/softup-mcp-config.ts) | Chaves do ERP, no PC e na VPS |
| [`../../compartilhado/planilha.ts`](../../compartilhado/planilha.ts) | Cliente do Web App (Google Apps Script) que lê e grava a planilha do mês e manda e-mail |
| [`docs/`](docs/) | Um resumo por canal: [Mercado Livre](docs/mercado-livre.md), [Shopee](docs/shopee.md), [TikTok Shop](docs/tiktok-shop.md), [Dafiti](docs/dafiti.md), [Magalu](docs/magalu.md), [Amazon](docs/amazon.md), [SHEIN](docs/shein.md), [Netshoes](docs/netshoes.md) |
