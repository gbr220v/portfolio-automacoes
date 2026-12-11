# Magalu — o que a integração ensinou

| | |
|---|---|
| **Autenticação** | OAuth2 `authorization_code` no ID Magalu, com escolha da loja no login (`choose_tenants=true`) |
| **Token** | Access token de 2 h (o máximo). Refresh token que gira a cada renovação; a documentação não diz quanto ele vive |
| **Limite de taxa** | `429` → espera crescente. Janelas de 90 dias (pedidos) e 15 dias (lançamentos financeiros) |
| **Lojas** | A e C, num app só |
| **Cliente** | [`compartilhado/canais/magalu.ts`](../../../compartilhado/canais/magalu.ts) |
| **Em produção desde** | 03/11/2026 |

## Como autentica

- **Não existe tela para criar ou editar o app:** tudo é feito pela CLI `idm`. O Client Secret só aparece uma vez,
  na criação; se perder, é outro app.
- O script de autorização sobe um servidor em `localhost` para receber a volta e copia o link para a área de
  transferência. O código vale 10 minutos e só uma vez.
- A troca do código vai em **JSON** e a renovação vai em **formulário**, no mesmo endpoint (é o que a documentação
  pede).
- O JWT não traz o nome da loja, só o `tenant`. Na troca, o cliente compara o `tenant` com o dos tokens já salvos e
  recusa salvar se a loja escolhida for a de outra conta.
- Dois PCs e a VPS usam a Magalu: o token mora na VPS (ver o README do projeto), e o cliente relê o arquivo antes de
  renovar, para usar o que outra máquina já renovou em vez de queimar o refresh token.

## O incidente do bloqueio de IP (dez/2026)

O login da Magalu passou a responder `403 Access Denied` (uma página HTML, de um CDN) para o IP da VPS, enquanto a API
seguia atendendo. O painel de conversas (a cada ~34 s) e o vigia do chat (a cada minuto) pediam token novo em toda
rodada: mais de mil pedidos por conta numa madrugada, o que mantinha o endereço bloqueado. O que mudou no cliente:

- **Pausa de 15 minutos por conta e por máquina** depois de uma renovação recusada, num arquivo `.pausa` ao lado do
  token que não vai para a VPS. Durante a pausa, o erro diz a hora da próxima tentativa.
- **Usar o token atual até vencer** quando a renovação falha e ainda falta mais de 1 minuto.
- Mensagem de erro clara ("o login bloqueou o endereço deste computador") no lugar de "JSON Parse error".
- Enquanto o IP não é liberado, a renovação passou a uma máquina do escritório (que renova com folga maior que a VPS,
  então a VPS nem chega a tentar) e foi pedida a liberação ao suporte. Regra: não tentar contornar o bloqueio.

## Armadilhas e erros que já aconteceram

| Sintoma | Causa | O que fiz |
|---|---|---|
| Preço 100 vezes maior | Valores em **centavos** (`normalizer: 100`) | Divisão pelo `normalizer` em todo lugar |
| `404` em preço e estoque | `/prices` e `/stocks` só funcionam com o SKU no caminho | Consulta por SKU |
| Perguntas e conversas não respondiam | Ficam em outro servidor (`services.magalu.com`) | O `chamar()` aceita o endereço completo desse servidor |
| `422` na nota do produto | `X-Tenant-Id` e `X-Channel-Id` são obrigatórios | Cabeçalhos certos; mesmo assim a rota volta vazia para essas lojas |
| A listagem não informa total | Sem campo de contagem | Conferir com a soma das listagens por status |
| `PATCH` com só `dimensions` foi descartado | O SKU aceita o `datasheet` inteiro | `PATCH` com a lista inteira (atual + novos) → `202`, aplica em menos de 1 minuto |
| Documentação "vazia" para leitura automática | O OpenAPI vem comprimido dentro do JavaScript da página | Os specs saem do `llms.txt` oficial |
| Não existe ambiente de teste | Tudo é produção | Gravação sempre com backup, releitura e comparação |
| Dados pessoais em campos de texto | O id do autor da pergunta é o e-mail do cliente, e avisos do SAC trazem documento do cliente no texto | Nunca exibir nem gravar em log esses campos |

## Conciliação do repasse

- **Repasse = Σ créditos − Σ débitos**, sem os lançamentos informativos e sem o desconto promocional da loja (que já
  vem descontado na venda; a documentação avisa que contar de novo é bitributação).
- Taxas vistas em 2026: 4% de serviço + 12% de tecnologia + 4% de meio de pagamento, mais uma tarifa fixa por item.
- A análise por pedido só existe para pedido **entregue**; antes disso, a rota de lançamentos já traz venda e taxas.
- Cancelado com venda lançada e estorno ainda não lançado fica com saldo positivo até o estorno: o coletor marca como
  estorno pendente.
- Resultado: o saldo pela rota de lançamentos bateu ao centavo com o da análise por pedido em todos os pedidos
  conferidos das duas lojas.
