# Shopee — o que a integração ensinou

| | |
|---|---|
| **Autenticação** | Link de autorização (formato novo, sem assinatura) → `code` → token; **toda chamada assinada** com HMAC-SHA256 |
| **Token** | Access token de 4 h (o antigo ainda vale 5 min). Refresh token de 30 dias que **gira** a cada renovação. Autorização da loja de até 365 dias |
| **Limite de taxa** | Janelas de 14 a 15 dias nas rotas de pedido e pagamento; até 50 pedidos por consulta de detalhe |
| **Lojas** | A, B e C, de CNPJs diferentes, num app só |
| **Cliente** | [`compartilhado/canais/shopee.ts`](../../../compartilhado/canais/shopee.ts) |
| **Em produção desde** | 05/10/2026 |

## Como autentica

- **App da categoria "Seller In-House System"**, a de vendedor que integra as próprias lojas. A categoria define todos
  os endpoints liberados e não muda depois. Um app atendeu as 3 lojas, mesmo sendo de CNPJs diferentes.
- **Assinatura:** `sign` = HMAC-SHA256 em hex, com a Partner Key, sobre
  `partner_id + caminho + timestamp` (chamada pública ou de autorização) ou
  `partner_id + caminho + timestamp + access_token + shop_id` (chamada de loja). O timestamp vale 5 minutos.
- **Autorização:** o link volta com `?code=&shop_id=`. O `code` vale 10 minutos e só uma vez. Troca em
  `/api/v2/auth/token/get`; renovação em `/api/v2/auth/access_token/get`.
- **Refresh que gira:** o cliente salva o token novo antes de qualquer outra chamada. Se o refresh novo se perder, o
  último usado ainda vale 4 horas e devolve outro; depois disso, só autorizando de novo.
- A **Partner Key de produção tem data de validade**: o reset no console precisa ser feito antes, senão a API para nas
  três lojas.
- O cliente **descobre sozinho** se a credencial é de teste ou de produção: chama uma rota pública em cada host e fica
  com o primeiro que aceita a assinatura. O host vai salvo junto com o token.

## Armadilhas e erros que já aconteceram

| Sintoma | Causa | O que fiz |
|---|---|---|
| `invalid_code` na troca do código, embora o host global liste a loja | Loja do Brasil troca o código e renova **só** no host brasileiro (não está no guia) | O cliente tenta o host brasileiro primeiro |
| A autorização da loja B renovou a loja A | O link autoriza a loja que estiver logada naquele navegador | O script recusa salvar um `shop_id` que já é de outra conta; o link é aberto no perfil certo |
| "Invalid account or password" no login | A tela pedia o login da conta de desenvolvedor, não o da loja | Documentado no passo a passo |
| "The domain of redirect_uri is not consistent" | O domínio de volta cadastrado tem `www` | Mesmo domínio, com `www`, no link e no console (o ML usa sem `www`: não misturar) |
| Dados do comprador mascarados (`****`) | A lista branca de IP está desligada | Decisão consciente: com ela ligada só IPs fixos chamam a API (um Apps Script não chamaria); os dados do cliente vêm do ERP |
| Sandbox não cria loja do Brasil | Limitação do sandbox | Teste de ponta a ponta com uma loja de teste de outra região |
| `error_model_remove_model_in_promotion` ao apagar uma cor | A Shopee recusa apagar modelo se o **anúncio** está em promoção | O script guarda o preço de cada modelo, tira o anúncio do desconto, apaga, devolve os que ficam com o mesmo preço e confere |
| Nada muda durante uma oferta relâmpago | Oferta relâmpago em andamento trava estoque e desconto | O script para e avisa |
| `add_discount_item` volta sem erro e sem aplicar | As variações ainda não apareciam no `get_model_list` | Conferir o `count` da resposta e repetir até bater |
| "The item is still being created" | A variação só entra alguns segundos depois do anúncio | Espera e nova tentativa |
| SKU novo não aparece na releitura | A Shopee leva ~20 s para mostrar | Releitura com espera |
| `param_error` no chat | `message_id_list` exige colchetes; com a lista vazia, devolve a conversa inteira | Colchetes sempre e filtro pelos ids pedidos |
| Mensagem do cliente pelo computador não era reconhecida | Pelo app vem `status: "user_chat"`, pelo computador vem `status: "normal"` | Identificar o cliente pelo lado da conversa, não pelo status |
| Atributo some depois de gravado | Valor livre em atributo de lista fechada é descartado em silêncio | Conferir pela releitura e usar a árvore de atributos da categoria |
| `api_suspended` na saúde da conta | Rota antiga | `account_health/get_shop_performance` |

## Conciliação do repasse

- O líquido final é `escrow_amount_after_adjustment`, em `get_escrow_detail` (um pedido por vez).
- **A fórmula da documentação não fecha no Brasil** em pedido com cupom da Shopee ou desconto de PIX: esses descontos
  saem da loja e voltam do mesmo tamanho como abatimento das taxas. Com as taxas **brutas** (`commission_fee`,
  `service_fee`) a conta fecha sempre.
- `get_escrow_detail_batch` (até 50) **não** traz os ajustes posteriores (ex.: devolução aprovada depois da
  liberação). Só a consulta pedido a pedido traz.
- **Fast Escrow:** a Shopee adianta o dinheiro em lote e, na conclusão, desconta pedido a pedido o que faltou.
- Pedido `UNPAID` já tem repasse previsto: não é venda.
- Taxas vistas em nov/2026: comissão de 12,6% + taxa de serviço de 1,4% + 5% de programa, mais uma tarifa fixa por
  unidade.
- Resultado: o repasse calculado bateu ao centavo com o da Shopee em todos os pedidos das três lojas no período testado.
