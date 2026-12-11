# Mercado Livre — o que a integração ensinou

| | |
|---|---|
| **Autenticação** | OAuth2. Conta dona do app: `client_credentials`. Outras contas: `authorization_code` + PKCE (S256) |
| **Token** | Access token de 6 h. Refresh token de 6 meses e **de uso único**: cada renovação devolve outro |
| **Limite de taxa** | 18.000 requisições por hora por app; `429` comum em `/user-products`; `409` = ML sobrecarregado |
| **Lojas** | A (dona do app) e B (autorizou pelo link) |
| **Cliente** | [`compartilhado/canais/mercadolivre.ts`](../../../compartilhado/canais/mercadolivre.ts) |
| **Em produção desde** | 01/10/2026 |

## Como autentica

- **Conta dona do app:** `POST /oauth/token` com `grant_type=client_credentials`, só com ID e Secret, sem navegador.
  O token vale só para essa conta e não tem refresh: quando vence, pede-se outro.
- **Outra conta:** o cliente gera `code_verifier` aleatório e `code_challenge = base64url(sha256(verifier))`, monta o
  link de autorização e guarda o verifier até a troca. Quem abre o link precisa estar logado na conta certa. O código
  `TG-...` vence em minutos e só serve uma vez.
- **Renovação:** `grant_type=refresh_token`. Como o refresh token só serve uma vez, o novo é salvo antes de qualquer
  outra chamada. Uma conta sem credencial própria usa o app da loja A; por isso o token guarda o campo `app`, que diz
  qual credencial renova aquele token.
- A autorização cai se ninguém usar a API por 6 meses ou se a senha da conta mudar: aí é autorizar de novo.

## Armadilhas e erros que já aconteceram

| Sintoma | Causa | O que fiz |
|---|---|---|
| Tela "não foi possível conectar o aplicativo à sua conta" | `redirect_uri` diferente do cadastrado (com `www` ou barra no fim) e falta de PKCE | Callback idêntico, caractere por caractere, e `code_challenge` sempre |
| Token da 2ª conta veio sem `refresh_token` | O fluxo "refresh token" estava desligado no app | Ligar o fluxo (ele põe `offline_access` nos escopos) e autorizar de novo; o cliente avisa quando falta |
| Token salvo na conta errada | O navegador estava logado em outra loja já conectada | Na troca do código, o cliente compara o `user_id` com os tokens já salvos e recusa salvar |
| `invalid_grant` | Código vencido ou já usado, ou refresh token já usado por outro processo | Autorizar de novo; e a VPS virou a única que renova (ver o README do projeto) |
| `GET /items?ids=...` respondendo `403 Resource deprecated` por alguns minutos | Instabilidade do ML (nov/2026) | Nova tentativa e, se insistir, leitura de um anúncio por vez |
| `/visits/items` com datas passou a devolver o total desde a criação | Mudança silenciosa do ML (23/11/2026) | Visitas por anúncio pela rota `/items/{id}/visits/time_window`, somando os dias |
| `items/search?status=under_review` devolve 0, mas há anúncios travados | O filtro não pega anúncio travado por infração | Comparar a busca sem status com a soma dos filtros; o motivo sai em `/moderations/infractions` |
| A busca de anúncios para em 1.000 | Limite do `offset` | `search_type=scan` e seguir o `scroll_id` |
| Escrita de ADS responde `401 User does not have permission to write` | ADS só é leitura para app comum, mesmo com escopo de escrita | ADS ficou só leitura (relatórios); mudança de campanha pelo painel |
| `/orders/search` com `shipping.logistic_type` devolve o mesmo total | O filtro é ignorado | Quem diz se o pedido saiu do FULL (o fulfillment do ML) é o envio: `/shipments/{id}` → `logistic_type` |
| Campo `fulfilled` do pedido parecia "é FULL" | Quer dizer "entregue" | Ignorado para esse fim |
| `/items/validate` responde 400 com só avisos | A validação devolve 400 até quando nada impede a criação | Só é erro a causa com tipo diferente de `warning` |
| Anúncio novo não aparece na busca | Fica `paused (picture_download_pending)` por 1 a 2 min e a busca leva minutos (às vezes mais de 20) para listar | Promoção aplicada direto no item, sem esperar a busca |
| Troca de preço em promoção responde 200, mas o preço não muda | Novo POST na mesma promoção mantém o preço antigo | Sair (`DELETE`) e entrar de novo; nesse intervalo o ML responde "No candidates found" e o anúncio fica a preço cheio, então o script insiste e devolve o preço antigo se o novo não entrar |
| `OFFER_RANGE_INVALID` | Datas de promoção com fuso ou janela longa | Datas sem fuso, em horário de Brasília, no máximo ~30 dias |
| `item.category_id.not_modifiable` | Categoria só muda em anúncio sem venda | Recriar quando necessário |
| Anúncio novo cai numa família nova | `family_name` igual não basta: a família é o nome mais os atributos de agrupamento | Ler a família e mandar os mesmos atributos desde a criação |
| Cópia de anúncio entre contas recusada | `value_id` de atributo e grade de tamanhos são da conta | Atributos pelo `value_name`; grade vinda de um anúncio da conta de destino |

## Conciliação do repasse

- O pagamento sai de `api.mercadopago.com/v1/payments/{id}` com o **mesmo token do ML**. Em `charges_details`, só conta
  o que tem `accounts.from = "collector"` (sai da loja), menos o que foi estornado.
- **Extravio no Mercado Envios:** o pagamento fica `refunded` com `status_detail: "bpp_covered"`. O ML devolve o
  dinheiro ao comprador por conta dele e **não estorna as taxas da loja**: a venda continua paga. Só `bpp_refunded`
  (devolução) tira o dinheiro da loja. A documentação do Mercado Pago não lista esse status; foi provado no extrato.
- **Frete pago à parte pelo comprador:** vem em outro pagamento (`description: "marketplace_shipment"`), ligado ao id
  do envio, que não aparece em `order.payments`.
- **Relatório de liberações** (`release_report`) é o extrato real do dinheiro. Armadilha: o POST que agenda o relatório
  volta a frequência para diária em CSV; é preciso repetir o PUT da configuração e reler.
- Com essas regras, o repasse calculado bateu ao centavo com o extrato em 726 de 736 pedidos de um período de 6 semanas.
