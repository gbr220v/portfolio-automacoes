# TikTok Shop — o que a integração ensinou

| | |
|---|---|
| **Autenticação** | OAuth pelo link do Partner Center (`auth_code`) + **assinatura HMAC-SHA256 em toda chamada** |
| **Token** | Access token de 7 dias. Refresh token com validade longa, mas que **gira** a cada renovação |
| **Limite de taxa** | Por loja, por app e por rota; erro com código próprio de limite, não `429` |
| **Lojas** | 5 lojas (A, B, C e as segundas lojas A2 e C2), **um app por loja** |
| **Cliente** | [`compartilhado/canais/tiktok.ts`](../../../compartilhado/canais/tiktok.ts) |
| **Em produção desde** | 30/09/2026 |

## Como autentica

- **App privado só pode ser autorizado pela loja dona dele.** Cada loja criou o próprio app no Partner Center, e a
  credencial de cada uma fica num arquivo com o nome da conta.
- **Troca do código e renovação** em `auth.tiktok-shops.com/api/v2/token/get` e `/token/refresh`. O cliente salva o
  refresh token novo a cada renovação. A VPS renova todo dia as contas com menos de 3 dias de validade.
- **Assinatura (API 202309):** `sign` = HMAC-SHA256 em hex, com o App Secret, sobre
  `secret + caminho + (pares chave+valor da query em ordem alfabética, sem sign e access_token) + corpo JSON + secret`.
  O token vai no header `x-tts-access-token`; rotas de loja exigem `shop_cipher` (vem de `/authorization/202309/shops`).
- **Upload de imagem (multipart):** o corpo **não** entra na assinatura.
- Um erro de "token inválido" quer dizer que a assinatura está certa: é um bom teste de diagnóstico.

## Armadilhas e erros que já aconteceram

| Sintoma | Causa | O que fiz |
|---|---|---|
| Códigos de limite de chamadas (família `36009xxx`) | Limite da loja, do app ou da rota | Backoff exponencial: 1, 2, 4, 8 e 16 s |
| Resposta que não é JSON por ~2 min ("Failed to parse JSON") | Página de erro do gateway | Tratada como passageira, com espera e nova tentativa |
| "Internal error. Please try again" | Passageiro | Repetir |
| Erro de escopo logo depois de mudar o app | Propagação leva alguns segundos; escopo novo exige autorizar a loja de novo | Autorizar de novo e esperar |
| Variações sumiram depois de corrigir um SKU | `partial_edit` apaga as variações omitidas (depois da análise) | Mandar **todas** as variações sempre, com backup e comparação antes/depois |
| Edição não entrou ou análise `FAILED` sem motivo | Editar anúncio ativo dispara análise; uma 2ª edição durante a análise derruba a 1ª | Esperar a análise acabar; foto e tabela de medidas trocadas na mesma edição |
| Anúncios duplicados | Dois processos de cadastro da mesma loja rodando juntos; a trava de SKU repetido não pega concorrência | Apagados com backup; regra de nunca rodar dois cadastros da mesma loja ao mesmo tempo |
| "Missing Brand Authorization" / "Potential Counterfeit" | Marca não autorizada na loja ou modelo parecido com o de outra marca | Recusa de propriedade intelectual conta contra a loja: não reenviar sem decisão |
| Anúncio recusado por uma palavra | O TikTok proíbe certos termos no título, na descrição e no nome da cor | O cadastro recusa enviar se o termo aparecer e permite trocar a palavra só no envio |
| Relatório de lives vazio | Período que começa no próprio dia volta vazio | Pedir um período maior |
| Lives de contas que não são da loja | A lista traz as lives de todas as contas que venderam produto da loja (afiliados) | Filtro pelas contas próprias |
| Nota da loja (SPS) com "Invalid path" | As rotas de nota da loja só existem para os EUA | A nota segue pelo painel |
| Loja B sem pedidos | O app dela não tem o escopo de pedidos | O coletor para com aviso; a rota de afiliados funciona mesmo sem esse escopo |

## Conciliação do repasse

- **Liquidado:** `GET /finance/202501/orders/{id}/statement_transactions`, por SKU. `settlement = revenue + fee_tax +
  shipping_cost`, e cada total é a soma do seu detalhamento **menos três campos que repetem outro** (a comissão de
  afiliado antes do imposto, o incentivo de frete e o grupo de componentes suplementares).
- **Previsto:** `GET /finance/202507/orders/unsettled` para o que ainda não liquidou.
- **Ajuste ligado a pedido** (ex.: reembolso de logística) só aparece no extrato diário, não na consulta por pedido.
- Cada linha do pedido é **1 unidade**: não há campo de quantidade.
- No estorno, a comissão e a taxa por item voltam; o programa de frete e o afiliado não voltam.
- Amostra grátis para afiliado (`is_sample_order`) tem bruto zero e frete cobrado da loja.
- Resultado: bateram ao centavo 352 de 352 pedidos liquidados de um mês na loja A, e todos os das outras lojas.
