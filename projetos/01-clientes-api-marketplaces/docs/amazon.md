# Amazon (SP-API) — o que a integração ensinou

| | |
|---|---|
| **Autenticação** | LWA (Login with Amazon): refresh token de longa duração → access token de 1 h. Header `x-amz-access-token`, sem IAM nem assinatura SigV4 |
| **Token** | 1 hora; o cliente pede outro quando falta menos de 5 min |
| **Limite de taxa** | Cota por operação (ex.: pedidos, 1 por minuto com rajada de 20; finanças, 0,5 por segundo); `429` → espera crescente |
| **Lojas** | A |
| **Cliente** | [`compartilhado/canais/amazon.ts`](../../../compartilhado/canais/amazon.ts) |
| **Em produção desde** | 16/10/2026 |

## Como autentica

- **App privado** no Solution Provider Portal, autorizado na própria conta. O arquivo de credencial pode ter qualquer
  formato: cada chave é reconhecida pelo prefixo (client id, client secret e refresh token têm prefixos fixos). As
  mensagens de erro só dizem qual chave falta, nunca mostram as que achou.
- `POST api.amazon.com/auth/o2/token` com `grant_type=refresh_token` → access token de 1 h, guardado em memória.
- Região NA (o Brasil fica nela). O cliente roda no Bun e no Node (o robô de nota fiscal usa Node por causa do
  navegador), então não usa nada específico do Bun.

## Armadilhas e erros que já aconteceram

| Sintoma | Causa | O que fiz |
|---|---|---|
| A busca de anúncios trazia menos itens que a conta tem | `searchListingsItems` para em 1.000 itens por consulta | `todosAnuncios()` lê em ordem crescente e decrescente de SKU, junta e confere com o `numberOfResults`; se não fechar, lança erro |
| Gravação em lote arriscada | Erro de atributo só aparece depois de enviar | Toda gravação: `mode=VALIDATION_PREVIEW`, depois 1 SKU de teste, releitura e só então o lote |
| Não existe nota de qualidade do anúncio | A SP-API não tem essa rota | A régua passou a ser os `issues` do anúncio (atributo faltando, foto sem fundo branco, tipo de produto trocado pela Amazon) |
| Relatório de defeitos de listagem recusado | Descontinuado em 2022 | Substituto oficial: o relatório FYP de anúncios suprimidos |
| Conta "em risco" com nota de saúde ótima | O status da conta e a nota (AHR) são independentes | O robô de notas olha o `accountStatuses`, não só a nota; o motivo era a taxa de envio atrasado |
| Pedidos recentes recusados | `CreatedBefore` tem que ser pelo menos 2 minutos antes de agora | Margem fixa na consulta |
| Finanças vazias | A janela da API de transações vai até 180 dias | Consulta em janelas |
| Atributo vazio completado | `PATCH` com `replace` só dos campos vazios volta `ACCEPTED` na hora | Releitura logo depois; o anúncio continua comprável |

## Conciliação do repasse

- **Repasse = soma dos lançamentos `RELEASED` + `DEFERRED` do pedido.** O `DEFERRED_RELEASED` fica de fora: é o mesmo
  valor do `RELEASED` que o liberou (um aponta para o outro).
- **Venda diferida:** o pagamento fica `DEFERRED` até 7 dias depois da entrega. O valor é real, mas ainda não foi
  liberado.
- A API antiga de eventos financeiros só mostra o que já foi liberado: não serve para a venda diferida.
- A etiqueta do envio é lançada como taxa de serviço própria, sem linha do item, quando a etiqueta é comprada.
- Taxas vistas em nov/2026: comissão de 14% sobre o item e a taxa AmazonForAll, que passou de 1,5% para 2,5% no
  começo de novembro.
- Resultado: a soma dos lançamentos liberados bateu ao centavo com a API antiga em 80 de 80 pedidos.
