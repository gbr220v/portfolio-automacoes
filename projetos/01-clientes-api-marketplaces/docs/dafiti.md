# Dafiti — o que a integração ensinou

| | |
|---|---|
| **Autenticação** | OAuth2 `client_credentials` com `Authorization: Basic base64(application_id:application_secret)` |
| **Token** | 1 hora, **sem refresh**: quando vence, pede-se outro. Fica só em memória |
| **Limite de taxa** | 30 requisições por segundo (erro `E429`); o cliente usa uma fila de 20/s |
| **Lojas** | A e C, uma credencial por loja |
| **Cliente** | [`compartilhado/canais/dafiti.ts`](../../../compartilhado/canais/dafiti.ts) |
| **Em produção desde** | 22/09/2026 |

Dafiti, Kanui e Tricae ficam na mesma plataforma (Seller Center), então a API é uma só. A documentação é pública e
pode ser pesquisada sem login.

## Como autentica

- A credencial é criada pelo próprio vendedor, sem aprovação da Dafiti, uma por loja.
- `POST /oauth/client-credentials` com Basic e `grant_type=client_credentials` → token de 3.600 s. Como é curto e
  barato, não vale guardar em disco: o cliente guarda em memória e pede outro quando falta 1 minuto.
- A documentação fala em `sellercenter.[sua-instância]`; no Brasil, dois hosts respondem. O cliente tenta em ordem e
  guarda qual respondeu.
- **O `application_id` tem exatamente 20 caracteres.** Com 20, credencial errada dá `invalid_client`; com outro
  tamanho, dá `invalid_app_id`. O cliente confere o tamanho antes, para o erro apontar o lugar certo.
- Toda função recebe a loja como primeiro argumento, para nunca ler numa e gravar na outra.

## Armadilhas e erros que já aconteceram

| Sintoma | Causa | O que fiz |
|---|---|---|
| `400` ao filtrar por status | `status[]` tem que ir como array | O cliente transforma qualquer lista em `chave[]=...` |
| A lista de itens vem desde 2021 | Sem `sort=updatedAt&sortDir=desc` a ordem é do mais antigo | Ordenação explícita |
| Vendas do FULL (estoque no centro de distribuição da Dafiti) não aparecem | `/v2/orders` sem `shipmentTypes[]=warehouse` devolve só os pedidos enviados pela loja | Pedir os 5 tipos de envio; em `/v2/order-items` esse filtro dá 500 |
| Total do dia errado | Um pedido pode ter um item FULL e outro enviado pela loja; cada filtro mostra só o seu | Somar por item, nunca pelo total do pedido |
| Filtro de data ignorado | Em `/v2/orders`, `createdAtStart` é ignorado; `dateStart`/`dateEnd` funcionam | Datas certas por rota |
| Paginação parava cedo | A página pode vir com menos itens que o `limit` e ainda ter próxima | Paginar até `hasNext = false` |
| Data recusada no financeiro | Só aceita com milissegundos e `Z` (`2026-11-01T03:00:00.000Z`) | Formato fixo |
| `422 The image must be between 800 X 800, and 1200 X 1600` | Limite de tamanho da foto | O endereço da imagem no Cloudinary encaixa a foto (`c_pad`) |
| Anúncio voltou para análise depois de trocar foto ou atributo | Toda mudança de conteúdo manda o anúncio de `approved` para `pending` | Sem impacto na venda: a vitrine segue com a versão aprovada até a nova ser aceita |
| O motivo da devolução não vem no item | A API do pedido não traz o motivo do cliente | O motivo vem num CSV que a Dafiti publica duas vezes por semana; a API lista e baixa (link S3 assinado, que **recusa** o header `Authorization`). Os arquivos se juntam pela chave primária, porque cada um cobre ~5 semanas |
| Campanhas da Dafiti sem rota | A API não inscreve produto nas campanhas da plataforma | A promoção própria (preço especial com datas) vai pela API; as campanhas pelo painel |
| Produto inativado depois de subir preço | Perto de grandes campanhas, aumento de preço inativa o produto | Nessas épocas o robô só baixa preço |
| Rota de nota de conteúdo devolve `null` | Existe, mas não está ligada para as categorias da loja | O que vale é o status de curadoria e o motivo da recusa (`/v2/product-quality-control/rejected`) |
| Importação de estoque responde XML | O endpoint de importação não responde JSON | O cliente devolve o texto quando não é JSON |

## Conciliação do repasse

- Os lançamentos vêm de `/v2/finance/transactions`, cada um ligado ao item do pedido. O FULL fica só no extrato de
  consignação.
- A venda é lançada **na entrega**, não na compra; a devolução, semanas depois. Por isso a busca vai do início do
  período até hoje.
- Comissão de 18% no envio próprio e 16% no FULL, sobre o preço pago mais os juros do parcelamento. Na devolução, a
  Dafiti estorna **só metade** da comissão.
- O frete de devolução chega a ser cobrado várias vezes e o excesso é estornado em outro tipo de lançamento: somados,
  fica uma cobrança só.
- `/v2/order/{id}/finance` dá 404 para pedido só FULL.
- Resultado: o previsto bateu ao centavo com o liquidado em 671 de 673 itens de dois meses (os 2 restantes eram
  eventos avulsos do FULL).
