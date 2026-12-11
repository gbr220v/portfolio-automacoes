# FULL do Mercado Livre: vendas, reposição e plano de envio

> Três peças em volta do FULL do Mercado Livre: um robô que lança sozinho as vendas FULL na planilha do mês, um alerta diário de reposição por tamanho e uma sugestão do que enviar, baseada na conversão de cada anúncio, na grade completa e no estoque próprio.

**Stack:** TypeScript (Bun), API do Mercado Livre, ExcelJS, Google Apps Script (Web App da planilha) · **Roda em:** VPS Linux, timer do systemd todo dia às 7h15 (robô + alerta); a sugestão de envio roda sob demanda · **Em produção desde:** outubro/2026 (alerta e sugestão desde novembro/2026)

## O problema

O **FULL** é o fulfillment do Mercado Livre: a loja manda os pares para o centro de distribuição do ML, que guarda,
separa e entrega. O anúncio ganha entrega rápida e costuma vender mais, mas aparecem três trabalhos novos:

1. **Lançar as vendas.** A planilha mensal de vendas tem a **aba CANAIS**, com um bloco de colunas (quantidade e valor
   por dia) para cada canal e conta. Os outros blocos são preenchidos por um robô que lê os pedidos do ERP (o
   **SoftUp**, por onde passam os pedidos dos marketplaces), mas o pedido FULL não passa pelo ERP: a equipe digitava.
2. **Repor a tempo.** No FULL, o tamanho que zera lá fica **inativo** e o anúncio para de vender aquele número. Calçado
   precisa da grade completa.
3. **Decidir o que mandar.** O estoque enviado fica preso ao anúncio, sai do estoque próprio (que também abastece os
   outros canais) e não pode deixar a loja sem par.

## A solução

- **`robo.ts` (vendas FULL na planilha).** Busca os pedidos do mês de cada conta, descobre quais saíram pelo FULL e
  grava quantidade e valor por dia nos blocos FULL da aba CANAIS, por um Web App do Apps Script.
- **`alerta.ts` (reposição).** Lê o estoque de cada tamanho no FULL e o ritmo de venda do SKU no anúncio, e manda um
  e-mail com uma planilha quando há tamanho **zerado** ou **para repor**.
- **`sugestao/` (plano de envio).** Pedidos de 90 dias + planilha de estoque → análise por modelo → planilha de envio,
  com as regras: conversão do anúncio **a partir de 2,5%**, **grade completa** do modelo e **nunca zerar o estoque
  próprio**.

## Como funciona

```mermaid
flowchart LR
  subgraph Diário na VPS
    PED[Pedidos do mês<br/>/orders/search] --> ROBO[robo.ts]
    ENV[Tipo do envio<br/>/shipments, com cache] --> ROBO
    ROBO -->|Web App| CAN[Aba CANAIS<br/>blocos FULL]
    INV[Estoque no FULL<br/>por tamanho] --> AL[alerta.ts]
    RIT[Venda 14/30 dias<br/>do SKU no anúncio] --> AL
    AL --> MAIL[E-mail + planilha<br/>Repor FULL]
  end
  subgraph Sob demanda
    P90[Pedidos 90 dias] --> COL[sugestao/coletar.ts]
    PLA[Planilha de estoque] --> COL
    COL --> AN[sugestao/analise.ts<br/>regras por SKU]
    VIS[Visitas 60 dias<br/>por anúncio] --> C60[sugestao/conversao60.ts]
    AN --> C60
    C60 --> PLANO[Plano de envio .xlsx]
  end
```

**Robô de vendas.** O que separa o FULL na API é o **envio** (`GET /shipments/{id}` → `logistic_type = "fulfillment"`):
a busca de pedidos ignora o filtro de logística e o campo `fulfilled` do pedido quer dizer "entregue", não FULL. O tipo
do envio não muda, então fica num cache e cada rodada só consulta os envios novos. Conta como venda: pedido pago, ou
cancelado pelo ML **depois da entrega** (é devolução e segue contando). O dia é o da compra no fuso de São Paulo.

**Alerta de reposição.** Ritmo = venda dos últimos 14 dias ÷ 14 (sem venda: 30 dias ÷ 30). **ZERADO**: 0 no FULL.
**REPOR**: até 10 dias de cobertura ou 1 par ou menos. Quanto: o que falta para voltar a 20 dias de venda × 1,4.

**Plano de envio.** Conversão do anúncio = pedidos ÷ visitas em 60 dias. Entra o anúncio ativo com conversão a partir
do corte e pelo menos 30 visitas (abaixo disso a conversão é sorte). Sugestão = 20 dias de venda (o maior ritmo entre
30 e 60 dias) × 1,4. Pode enviar, por tamanho e somando as contas: metade do estoque próprio, deixando no mínimo 3 pares,
já descontado o que está separado para o FULL da Dafiti. O modelo aprovado leva os outros tamanhos da grade com 1 par
(ou pelo ritmo, se venderam) quando sobram 2 ou mais.

## Decisões técnicas que valem destacar

- **Regravar o mês inteiro, todo dia.** Pedido pago depois, devolução, ajuste: tudo entra porque a rodada regrava do dia
  1 até ontem (e, nos dias 2 e 3, o mês anterior inteiro). Não existe "rodada perdida".
- **Falha não vira zero.** Conta cuja API falhou não é mandada à planilha: o bloco dela fica como estava e chega um
  aviso por e-mail. Se a busca de pedidos trouxer menos do que o total que a própria API informa, nada é gravado; se
  algum envio vendido ficar sem tipo, a conta não é gravada (contaria a menos).
- **Trava de linha na planilha.** O Web App confere que cada linha do bloco corresponde ao dia certo antes de gravar;
  célula com fórmula não é tocada.
- **Cache do que não muda.** O tipo de logística de um envio é imutável: a primeira rodada de um mês consultou 579
  envios (27 s), as seguintes só os novos (5 s).
- **Regras de envio que protegem o estoque próprio.** `podeIr(e) = min(⌊e/2⌋, e − 3)`: nunca mais que a metade, nunca
  menos que 3 pares ficando. O mínimo de 2 pares por anúncio vai primeiro a quem vende mais, e o resto é distribuído
  um a um para quem está mais longe da sugestão.
- **Modelo, não só SKU.** Calçado espalha a venda pela grade (1 venda em cada tamanho): a régua de "vende" e os
  bloqueios (sem margem, fora de linha) valem para o modelo (referência + cor) na conta, e o SKU vendido em vários
  anúncios soma a venda dos anúncios que não vão ao FULL no anúncio principal.

## Resultado

- Os blocos FULL da aba CANAIS deixaram de ser digitados: o robô lança as duas contas todo dia, com zero nos dias sem
  venda FULL, e avisa por e-mail quando algo não fecha.
- Reposição por exceção: o e-mail só sai quando há tamanho zerado ou com 10 dias ou menos de cobertura (ou um aviso de
  leitura), já com a quantidade a repor e a planilha pronta.
- A decisão do que mandar ao FULL passou a sair de uma planilha gerada pelas regras, com a explicação de cada linha
  ("estoque limita", "completa a grade", "repor") e uma aba com o que converte mas fica de fora, e por quê.
- 12 testes das regras do robô (o que é venda, devolução depois da entrega, dia no fuso de São Paulo, carrinho com
  envio compartilhado, envio sem tipo, fora do período).

## Arquivos

| Arquivo | O que faz |
|---|---|
| `src/robo.ts` | Vendas FULL do mês por conta e dia, gravadas nos blocos FULL da aba CANAIS (`--gravar`, `--mes AAAA-MM`) |
| `src/robo.test.ts` | Testes das regras do robô (`bun test`) |
| `src/alerta.ts` | Estoque de cada tamanho no FULL, cobertura e o que repor; e-mail e planilha de reposição |
| `src/externo.ts` | Datas e períodos do mês, conexão com nova tentativa e leitura da planilha de estoque por linha (vinham de outros robôs) |
| `src/sugestao/base.ts` | Base da sugestão: o que é venda, dia em São Paulo, janelas de 30 e 90 dias e a chave do par físico |
| `src/sugestao/coletar.ts` | Coleta só leitura: pedidos de 90 dias das duas contas e a planilha de estoque |
| `src/sugestao/analise.ts` | Regras por SKU: exclusões, venda mínima, margem no preço do mês, previsão e divisão do estoque próprio |
| `src/sugestao/conversao60.ts` | Plano de envio pela conversão de 60 dias, com grade completa; gera a planilha de envio |
| `src/systemd/` | Serviço e timer diário (robô + alerta) |
