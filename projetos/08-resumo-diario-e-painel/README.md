# Monitoramento diário da operação: resumo no Telegram, painel no celular e aviso de pedido sem nota

> Três robôs que entregam ao dono e à equipe, sem ninguém abrir planilha, o que aconteceu ontem, como o mês está indo e o que está prestes a dar problema, incluindo pedido pago que ainda não tem nota fiscal.

**Stack:** TypeScript (Bun), APIs de TikTok Shop, Shopee, SHEIN, Mercado Livre, Magalu e Dafiti, API do ERP (SoftUp), API do Monday, Telegram Bot API, Google Apps Script (Web App) + Google Drive, SQLite · **Roda em:** VPS Linux, timers do systemd (resumo às 7h30, painel às 7h40, aviso de nota às 8h10 e 14h10) · **Em produção desde:** 11/2026 (resumo) e 12/2026 (painel e aviso de nota)

## O problema

A operação vendia em vários CNPJs, dois sites próprios e vários marketplaces. Os números do dia existiam, mas
espalhados: no ERP, no painel de cada canal, em planilhas e em outros robôs. Para saber "como foi ontem" era preciso
abrir vários sistemas. Três perguntas apareciam todo dia:

1. Quanto vendemos ontem, por empresa e por canal, e como estamos em relação à meta do mês?
2. Alguma venda saiu abaixo da tabela de preço por desconto que a própria loja deu?
3. Tem algo travado: cliente sem resposta, pedido atrasando, demanda vencida?

E houve um incidente concreto: três pedidos de um marketplace ficaram 10 dias sem nota fiscal, porque a integração
do ERP com aquele canal estava desligada. Ninguém viu até o canal abrir um aviso de atraso.

## A solução

Um estudo de caso com três peças que se completam:

- **Resumo do dono (`src/resumo/`)**, todo dia às 7h30 no Telegram: vendas de ontem por empresa e canal comparadas com
  o mesmo dia da semana anterior; meta do mês com previsto, projeção e quanto falta por dia; preço abaixo da regra,
  contando só o desconto que saiu da loja; clientes sem resposta e reclamações; demandas atrasadas no quadro do Monday;
  vendas com prejuízo. Lembretes extras só aparecem quando há o que lembrar.
- **Painel geral (`src/painel/`)**, às 7h40: uma tela só, que abre no celular, com vendas, meta, margem por canal, a
  receber, estoque nos canais, atendimento, notas das lojas e lives. O robô não chama API de canal: junta o que os
  outros robôs da mesma VPS já calcularam e grava um arquivo no Drive por um Web App do Apps Script. A tela lê esse
  arquivo.
- **Aviso de pedido sem nota (`src/sem-nota/`)**, às 8h10 e às 14h10: lê Magalu, Mercado Livre, Shopee, Dafiti e
  TikTok e manda no Telegram os pedidos **pagos e sem nota fiscal** com o prazo de despacho vencido ou vencendo hoje.
  Os que vencem amanhã aparecem só como contagem.

## Como funciona

```mermaid
flowchart LR
  ERP[ERP SoftUp<br/>vendas por login] --> RES[Resumo do dono<br/>7h30]
  CAN[APIs dos canais<br/>TikTok, Shopee, SHEIN] --> RES
  EST[Estado de outros robôs<br/>chat, estoque, lives] --> RES
  MON[Monday<br/>demandas] --> RES
  RES -->|Telegram| DONO[Dono]
  RES -->|painel.json| PAI[Painel geral<br/>7h40]
  PRE[Base SQLite<br/>da precificação] --> PAI
  EST --> PAI
  PAI -->|Web App| DRV[Arquivo no Drive] --> TELA[Tela no celular]
  MKT[Magalu, ML, Shopee,<br/>Dafiti, TikTok] --> SN[Aviso sem nota<br/>8h10 e 14h10]
  SN -->|Telegram| EQ[Dono e equipe]
```

- **Vendas** vêm do ERP (SoftUp), um login por empresa, sem devoluções. O valor de marketplace usa o mesmo fator de
  padronização da planilha de vendas, para os números baterem com o que o dono já acompanha.
- **Meta:** o peso de cada dia do mês é a venda de marketplace do mesmo dia da semana 52 semanas antes. Com isso o
  "previsto até ontem" respeita a sazonalidade (fim de semana, início de mês) em vez de dividir a meta por igual.
- **Preço abaixo da regra:** cada par vendido ontem é comparado com a regra de preço na data da venda. Só conta o
  desconto que a loja bancou: no TikTok, preço cheio menos o desconto do vendedor; na Shopee, o preço da promoção menos
  o cupom da loja (do extrato do pedido); na SHEIN, preço menos promoção e cupom da loja; nos outros canais, o valor do
  item no ERP. Fica de fora o FULL do Mercado Livre (estoque guardado no centro de distribuição do próprio ML, cuja
  venda não passa pelo ERP).
- **Sem nota:** cada canal tem o seu jeito de dizer "pago e sem nota" e o seu campo de prazo (`invoice_pending` +
  SLA do envio no ML, `access_key` vazio na Shopee, `NEED_INVOICE` no TikTok, item `pending` na Dafiti, entrega
  `approved` na Magalu). Pedidos de fulfillment ficam de fora.

## Decisões técnicas que valem destacar

- **Uma parte que falha não derruba o resto.** No resumo, cada bloco roda isolado e, se der erro, vira uma linha "não
  consegui ler" com o motivo. No painel, o bloco fica `null`, entra num aviso e a tela mostra "não consegui ler" só
  naquele lugar. O painel também avisa quando a fonte está velha (robô de estoque sem gravar há mais de 26 h, vigia
  do chat há mais de 2 h, coleta da precificação há mais de 30 h).
- **Silêncio só quando está tudo bem de verdade.** O aviso de nota não manda nada se não há pedido vencido nem
  vencendo hoje, **e** todos os canais foram lidos. Canal que não respondeu sempre aparece na mensagem: falha de
  leitura nunca vira "está tudo certo".
- **Regra separada da coleta, com testes sem rede.** `sem-nota/regras.ts` (classificar por prazo, montar a mensagem)
  não faz nenhuma chamada de rede e tem testes: fuso de Brasília, datas com microssegundos, timestamp unix, pedido
  sem prazo, escape de HTML. O mesmo vale para o lembrete das lives (`resumo/escala-lives.ts`).
- **O painel reaproveita, não recalcula.** O resumo grava os mesmos números em `painel.json`; o painel espera até 20
  minutos por eles e lê a base da precificação e o estado dos outros robôs. Nenhuma API de canal é chamada duas vezes
  para o mesmo número.
- **Contrato defendido nas duas pontas.** A tela lê o arquivo do Drive tirando as barras invertidas que o conector
  acrescenta. Por isso o robô limpa barras e aspas de todo texto, e o Web App recusa retrato com barra invertida ou sem
  blocos: um retrato torto nunca substitui o que a tela já mostra. O Web App só aceita chamadas com o segredo
  compartilhado.
- **LGPD por desenho.** Nenhum dos três lê ou mostra dado de comprador: só canal, conta, número do pedido, SKU,
  contagens e valores.

## Resultado

- O dono recebe todo dia, às 7h30, um resumo do dia anterior e da meta sem abrir nenhum sistema. Pela mesma mensagem
  ele vê desconto fora da regra, demandas atrasadas e vendas com prejuízo.
- A equipe ganhou uma tela única, que abre no celular, com os números que antes estavam em vários lugares.
- Pedido pago sem nota fiscal virou aviso duas vezes por dia, antes que o canal abra atraso. Era exatamente o caso
  dos três pedidos que ficaram 10 dias parados.

## Arquivos

| Arquivo | O que faz |
|---|---|
| `src/resumo/resumo.ts` | O resumo do dono: vendas, meta com curva, preço abaixo da regra, sem resposta, demandas, prejuízo; grava `painel.json` e manda no Telegram (`--simular`, `--dia=`) |
| `src/resumo/escala-lives.ts` | Lembrete de lives do TikTok sem apresentador na escala (só aparece quando há) |
| `src/resumo/escala-lives.test.ts` | Testes do lembrete |
| `src/painel/montar.ts` | Monta o retrato do dia a partir do que os outros robôs gravaram e envia ao Web App (`--enviar`) |
| `src/painel/robo-painel-geral.gs` | Web App do Apps Script: valida o retrato e regrava o arquivo que a tela lê |
| `src/sem-nota/vigia.ts` | Lê os 5 canais e manda o aviso de pedido pago sem nota (`--simular`) |
| `src/sem-nota/regras.ts` | Classificação por prazo e texto da mensagem, sem rede |
| `src/sem-nota/regras.test.ts` | Testes das regras |
| `src/externo.ts` | Assinaturas das funções de outros módulos (cliente do ERP, precificação, vigia de envio da Amazon) |
| `src/systemd/*.service`, `src/systemd/*.timer` | Agendamento dos três robôs na VPS |

A tela do painel (uma página HTML que lê o arquivo do Drive) não está neste repositório. Clientes de API em
`compartilhado/canais/` e regra de preço em `compartilhado/regra-preco.ts`. As referências e os códigos de SKU no
código são fictícios.
