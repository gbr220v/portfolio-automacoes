# Varredura semanal de anúncios em 4 marketplaces

> Toda segunda de manhã, um robô passa por todos os anúncios de 11 lojas em Mercado Livre, TikTok Shop, Shopee e Dafiti, corrige sozinho o preço que saiu da regra e entrega num e-mail, com Excel, o que precisa de decisão humana.

**Stack:** TypeScript (Bun), ExcelJS, APIs do Mercado Livre, TikTok Shop, Shopee e Dafiti, Google Apps Script (Web App), Python · **Roda em:** VPS Linux, timer do systemd toda segunda às 7h30 · **Em produção desde:** outubro/2026 (na VPS desde 12/2026)

## O problema

A operação vendia em várias empresas e marketplaces ao mesmo tempo. Cada loja tinha muitos anúncios, e cada
anúncio, várias variações (cor e tamanho). Com o tempo, as lojas "derivavam":

- o preço saía da regra (promoção vencida, anúncio novo sem promoção, preço acima ou abaixo da tabela);
- anúncio ficava pausado com estoque, ou à venda sem estoque;
- produto fora de linha continuava no ar;
- SKU sem referência e cor, e por isso fora de qualquer regra de preço ou estoque;
- modelo com estoque que nem tinha anúncio em alguma conta.

Conferir isso à mão em 11 lojas era inviável. E corrigir tudo automaticamente seria perigoso: parte desses pontos
depende de decisão de negócio.

## A solução

Uma varredura semanal que separa o que é **regra fechada** do que é **decisão**:

- **Corrige sozinha (só preço e promoção):** TikTok e Shopee sobem e descem para a regra; no Mercado Livre aplica
  promoção em quem está sem e alinha quem está acima ou abaixo, desde que a regra caiba no preço "de" (riscado) atual.
  O preço "de" nunca sobe sozinho.
- **Só aponta:** status (bloqueado, em análise, parado com estoque), estoque × anúncio, fora de linha à venda, SKU
  quebrado e referências sem anúncio. Na Dafiti o preço também só é apontado, porque lá ele é aplicado pela planilha
  mensal da ferramenta de promoções do próprio canal (PromoTools).

No fim, um Excel com uma aba por checagem e um e-mail com o resumo por conta.

## Como funciona

```mermaid
flowchart LR
  P[Planilha de estoque<br/>Google Sheets] -->|Web App| T[Tabela de preços<br/>e estoque por tamanho]
  T --> M1[Mapa de promoções<br/>antes]
  M1 --> C{Travas OK?}
  C -->|sim| K[Scripts de cada canal<br/>com --aplicar]
  C -->|não| R
  K --> M2[Mapa de promoções<br/>depois]
  M2 --> R[Excel + e-mail]
  A[Anúncios de 11 lojas<br/>ML, TikTok, Shopee, Dafiti] --> CH[Checagens:<br/>status, estoque, fora de linha,<br/>SKU, falta anunciar]
  T --> CH
  CH --> R
```

1. Lê a planilha de estoque (o Google Sheets onde a equipe controla estoque por tamanho e marca, pela cor da linha, o
   que é lançamento, promoção, liquidação ou fora de linha) por um Web App do Apps Script e regenera a tabela de preços.
2. Roda o mapa de promoções (que compara o preço de cada variação com a regra), chama o script de correção de cada
   conta em paralelo e roda o mapa de novo para medir o que de fato ficou certo.
3. Lê todos os anúncios, em qualquer status, com o estoque de cada variação.
4. Cruza anúncio × planilha e gera os achados.
5. Monta o Excel e manda o e-mail.

## Decisões técnicas que valem destacar

- **Corrigir só o que é regra, apontar o resto.** O código separa explicitamente o que pode ser escrito
  (`corrigir.ts`) do que só é lido e reportado (`checagens.ts`). Status, estoque, fora de linha, SKU e "falta
  anunciar" nunca são alterados pelo robô.
- **Travas antes de gravar.** Se a planilha de estoque não atualizou na rodada, nada é corrigido: com a tabela velha,
  o robô poderia desfazer preço certo. Se numa conta mais de 25% das variações (e mais de 100) mudariam de preço, aquela
  conta fica só no relatório, porque o mais provável é erro na planilha.
- **Medir antes e depois.** O mapa de promoções roda antes e depois da correção. A aba "preço corrigido" mostra só o
  que estava fora da regra e ficou certo, e não o que o script disse que fez.
- **Modo ensaio.** `--sem-corrigir --sem-email` gera o mesmo Excel sem gravar nada e sem avisar ninguém.
- **Migração validada lado a lado.** Antes de ligar o timer na VPS, o ensaio rodou na VPS e no computador antigo ao
  mesmo tempo, e os dois Excel saíram com as mesmas linhas em todas as abas. Só então a tarefa antiga foi desligada
  (desligada, não apagada, para poder voltar).
- **Falha isolada por conta.** Cada conta é lida e corrigida em separado (em paralelo, com credencial e limite de API
  próprios). Erro numa conta vira uma linha no relatório e não derruba as outras. Detalhes de cada API também estão no
  código: a curadoria da Dafiti (produto antigo "pendente" continua à venda; só o produto novo sai da busca), o
  estoque "virtual" de itens sob encomenda e a retentativa em erros 5xx do Mercado Livre.

## Resultado

- A conferência de todos os anúncios das 11 lojas virou uma rotina semanal sem ninguém precisar lembrar.
- O desvio de preço que é regra fechada passou a ser corrigido sozinho, com conferência pós-gravação.
- O que depende de decisão chega pronto para agir: um Excel com uma aba por tipo de problema, já agrupado por anúncio,
  referência e cor.
- A rotina saiu de um computador do escritório e passou para a VPS, validada com saídas idênticas antes da troca.

## Arquivos

| Arquivo | O que faz |
|---|---|
| `src/varredura.ts` | Orquestra a rodada: planilha, correção, leitura dos anúncios, checagens, Excel e e-mail; flags `--sem-corrigir` e `--sem-email` |
| `src/planilha.ts` | Lê a planilha de estoque pelo Web App, regenera a tabela de preços e monta o estoque por referência, cor e tamanho |
| `src/corrigir.ts` | Roda o mapa de promoções e os scripts de correção de cada conta, com as travas |
| `src/anuncios.ts` | Lê todos os anúncios das 11 lojas, em qualquer status, com o estoque de cada variação |
| `src/anuncios-ml.ts` | Leitura paginada dos anúncios do Mercado Livre (scan + lotes de 20, com retentativa) |
| `src/checagens.ts` | As checagens que só apontam: status, estoque × anúncio, fora de linha, SKU e falta anunciar |
| `src/relatorio.ts` | O Excel (uma aba por checagem) e o texto do e-mail |
| `src/systemd/varredura.service`, `src/systemd/varredura.timer` | Agendamento na VPS |

Dependências de outros módulos do portfólio: clientes de API em `compartilhado/canais/`, o Web App da planilha em
`compartilhado/planilha.ts` e a regra de preço em `compartilhado/regra-preco.ts`. As referências, cores e códigos de
fornecedor que aparecem no código são fictícios.
