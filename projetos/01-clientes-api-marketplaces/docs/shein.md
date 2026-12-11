# SHEIN (Open Platform) — o que a integração ensinou

| | |
|---|---|
| **Autenticação** | A loja autoriza por um link → `tempToken` → troca por `openKeyId` + `secretKey` (que vem cifrada em AES-128-CBC). Toda chamada é assinada com HMAC-SHA256 nos headers `x-lt-*` |
| **Token** | As chaves **não vencem**: valem até a loja tirar a autorização ou pedir chave nova. O `tempToken` vale poucos minutos (5 a 10) |
| **Limite de taxa** | Não documentado. Páginas de até 100 produtos e 30 pedidos; janela de pedidos de até 48 h |
| **Lojas** | A, B e C num app só (CNPJs diferentes) |
| **Cliente** | [`compartilhado/canais/shein.ts`](../../../compartilhado/canais/shein.ts) |
| **Em produção desde** | 24/11/2026 |

## Como autentica

- A documentação oficial só abre com login e é montada por JavaScript (a leitura automática volta vazia). A
  assinatura e a decifragem foram **portadas do SDK oficial em Java** (`SignUtil`, `AesUtil`) e testadas sem rede antes
  da primeira chamada de verdade.
- **Link de autorização:** `openapi-sem.sheincorp.com/#/empower?appid=…&redirectUrl=<base64>&state=<loja>`. O
  `redirectUrl` **tem de começar com `https://`** e ir em base64, então `http://localhost` não serve. O script copia o
  link, vigia a área de transferência e pega sozinho o endereço da volta quando a pessoa o copia da barra do navegador.
- **Troca:** `POST /open-api/auth/get-by-token`, assinada com o App ID e o App Secret → `openKeyId` e `secretKey`.
  A `secretKey` vem cifrada: AES-128-CBC com PKCS5, chave = 16 primeiros bytes do App Secret e IV fixo (o do SDK).
- **Toda chamada** leva `x-lt-openKeyId`, `x-lt-timestamp` (em ms, vale 5 min) e `x-lt-signature`:
  5 caracteres aleatórios + base64(hex(HMAC-SHA256(`openKeyId&timestamp&caminho`, chave = `secretKey` + os 5
  caracteres))). O caminho vai sem domínio e sem query.
- Resposta `{ code, msg, info }`: só `code = "0"` é sucesso.
- **Conferência de conta:** depois da troca, o script lê os dados da loja e recusa salvar se as chaves forem iguais às
  de outra loja (sinal de que o navegador estava logado na conta errada).
- **Convive com o ERP e com o hub de cadastro.** No painel, cada sistema tem a sua linha e a sua chave. Regra: nunca
  pedir chave nova na linha de outro sistema, porque o `openKeyId` continua o mesmo mas a `secretKey` muda, e o outro
  sistema para.

## Armadilhas e erros que já aconteceram

| Sintoma | Causa | O que fiz |
|---|---|---|
| `401 IP is not in the whitelist` na primeira chamada da loja | Toda chamada de loja exige o IP cadastrado no portal (a troca do `tempToken`, não) | Cadastrei os IPs de saída. Como a VPS tem IP fixo e o do escritório pode mudar, os robôs da SHEIN rodam na VPS |
| Erro com mensagem em chinês na troca ("gere o token temporário de novo") | O `tempToken` venceu | Gerar o link de novo e copiar o endereço assim que a página abre |
| Assinatura recusada | Domínio errado (o do link de autorização, ou o da China), header errado, chave antiga depois de reautorizar, `secretKey` não decifrada | Domínio da API fixo no cliente; decifragem testada com os vetores do SDK |
| Tirar ou pôr na vitrine falhava | A rota exige o header `language` | Header fixo no cliente |
| Pedidos fora do período | Datas em **UTC+8**, formato `YYYY-MM-DD HH:mm:ss`, janela de até 48 h. A data do pedido só vem na lista, não no detalhe | Conversão de fuso e janelas de 48 h no coletor |
| Listas sem total | A rota não informa a contagem | Paginar até vir menos que o `pageSize` |
| SKU da loja difícil de achar | Os códigos SPU (produto), SKC (cor) e SKU (tamanho) são da SHEIN; o da loja vem em `sellerSku`, e alguns anúncios antigos têm SKU fora do padrão | Cruzamento por SKU exato e por prefixo |
| O estoque mostrado não é o real | Outro sistema publica um número fixo por tamanho | A API não é usada como fonte de estoque |
| Cores voltaram à vitrine sem ninguém pedir | Mudança fora dos nossos robôs | Vigia diário na VPS (só lê) que avisa por e-mail se alguma cor de uma loja pausada estiver no ar |
| Produto novo aprovado não aparecia | Cor aprovada **não entra sozinha** na vitrine (`isOnShelf: false`) | O script de publicação põe na vitrine as cores aprovadas; cada cor é analisada separada |
| Voltar à vitrine ficou parado | Pode cair em avaliação de risco (código `0462`) por até 24 h | Esperar; não repetir a chamada |
| O preço "DE" sumiu | Fora da vitrine, a SHEIN grava o preço como `basePrice` e zera o `specialPrice` | A conferência olha o preço pago, não o DE |
| `20003` ao publicar calçado | Calçado não aceita `quantity_info` nem `package_type` no SKU | Campos retirados para essa categoria |
| Atributos errados ao copiar de anúncios existentes | Anúncios de terceiros tinham valores errados | Estrutura copiada, valores escolhidos no `query-attribute-template` |
| `403` nas rotas de fatura | O pacote de faturas tem que ser assinado no portal de desenvolvedor | Assinado; as rotas de fatura passaram a responder |
| No Git Bash, `/open-api/...` virava um caminho do Windows | Conversão automática de caminhos do MSYS | `MSYS_NO_PATHCONV=1` |

## Preço: o "POR" do anúncio não é o preço praticado

- O `salePrice` do catálogo é inflado de propósito: em cada venda a loja aplica por cima a promoção e o cupom da loja,
  e a SHEIN às vezes um cupom dela. O que a loja recebe é o `estimatedIncome` do pedido.
- **Preço praticado = POR − promoção − cupom da loja.** É esse que se compara com a tabela de preços.
- Não há rota conhecida para listar as promoções ativas, então o praticado sai dos pedidos (`order-detail`).
- A virada de preço do mês calcula o POR para que, depois do desconto mais comum da loja, o cliente pague pelo menos a
  regra do mês. Só sobe preço, não mexe em cor com trava de campanha e tem um teto de alterações por rodada.

## Dados pessoais

O detalhe do pedido pode trazer dados do cliente (`receiveMsg`): nunca exibidos nem gravados em log.
