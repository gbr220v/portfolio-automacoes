# Netshoes — estudada e encerrada

| | |
|---|---|
| **Autenticação** | Par fixo de headers: `client_id` + `access_token`. Sem OAuth, sem expiração, sem refresh |
| **Token** | Não vence. **Um por loja**, e o da loja já é usado pela integradora (o ERP) |
| **Limite de taxa** | Por loja, **dividido com o ERP**; varia por endpoint, sem número publicado |
| **Lojas** | A |
| **Cliente** | Escrito e testado no sandbox; fica fora deste repositório porque a integração foi encerrada |
| **Situação** | Encerrada em 15/10/2026. O cadastro segue por planilha e os dados vêm pela API do ERP |

Entrou no portfólio porque foi a decisão de **não** integrar, e porque as regras dela mudaram o jeito de ligar os
outros canais (ver a SHEIN).

## O que aconteceu

1. App criado no portal (APIs Marketplace 1.0, 2.0 e OAuth) em 02/10/2026. O sandbox funcionou no mesmo dia.
2. O suporte disse que não existe segunda chave para a mesma conta, mas que daria para usar o token do ERP em paralelo.
3. Na produção, o token sozinho não basta: o `client_id` identifica a integradora, e o token da loja está preso ao
   `client_id` do ERP, que o lojista nunca vê. Com o `client_id` do nosso app, a produção respondeu `401`.
4. Resposta oficial: **a integração é única por loja**. Um app próprio só entra na produção depois da validação técnica
   e **no lugar do ERP**. Trocar o ERP derrubaria pedidos, estoque, notas e relatórios, então a decisão foi encerrar.

## Regras que valeram enquanto o uso em paralelo estava em estudo

- **Nunca regenerar o token:** o ERP cairia junto.
- **Nunca aceitar a "troca de integradora"** que o suporte oferece logo de cara.
- **Nunca cadastrar URL de notificação (webhook):** a loja tem um campo só, e a nossa apagaria a do ERP (os pedidos
  parariam de entrar). O cliente recusava escrita em caminhos com `notif`, `callback` ou `webhook`.
- Estoque e status de pedido são do ERP: o cliente recusava escrita em `/stocks` e `/orders` na loja de produção.
- **O limite é compartilhado:** se a nossa ferramenta estourar o limite, quem falha é a chamada do ERP. O cliente fazia
  uma chamada por vez, com pelo menos 1 s entre elas, e esperava 5, 15 e 30 s no `429`. Dois scripts ao mesmo tempo
  não, porque a fila só vale dentro do mesmo processo.

## Armadilhas da API

| Sintoma | Causa |
|---|---|
| `403 Access Denied` com credencial certa | Caminho que não existe devolve 403, não 404. 403 não quer dizer credencial errada |
| Resposta vazia sem JSON | Lista vazia vem como `204` sem corpo (o cliente devolve `null`) |
| `401` na produção | O token de sandbox só chama o sandbox, e vice-versa; e o `client_id` tem que ser o da integradora dona do token |
| Swagger em `403` | Só abre com login no portal |
| Campanhas e cards de desconto | Não têm API: só pelo portal do vendedor. Pela API dá para mudar o preço (De/Por), não para entrar em campanha |

## Regras do catálogo que pesam na integração

- Nome com até 100 caracteres; descrição até 3.000, sem HTML; SKU sem espaço e que **nunca muda**.
- De 1 a 6 fotos JPG de 400 a 1.200 px; família mínima de 4 tamanhos para calçado.
- Produto: Recebido → Criticado ou Em catalogação → Aprovado. Em catalogação e aprovado não aceitam alteração.
- Pedido: aprovado → faturado → enviado → entregue; só o aprovado pode ser cancelado; pedido "frozen" está em análise de
  risco e não pode ser enviado. Troca vira pedido novo com o número original + "T".
