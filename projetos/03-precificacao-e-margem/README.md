# Precificação e margem real por venda

> Em cada venda de cada marketplace, quanto o canal deposita de verdade e quanto sobra depois do custo do par, do imposto e do ADS, com uma tabela única de preços para todos os robôs e um aviso diário das vendas que deram prejuízo.

**Stack:** TypeScript (Bun), SQLite (`bun:sqlite`), APIs do Mercado Livre, Shopee, TikTok Shop, Dafiti, Amazon SP-API e Magalu, Google Apps Script (Web App da planilha) · **Roda em:** VPS Linux: coleta todo dia às 6h15 por timer do systemd e painel web como serviço · **Em produção desde:** novembro/2026 (tabela única de preços desde 12/2026)

## O problema

A operação vende calçados em vários marketplaces, com mais de uma conta (CNPJ) em quase todos. A margem era calculada
com a tabela pública de taxas de cada canal, mas o que cai na conta é outra coisa:

- o frete que o comprador paga às vezes vem num pagamento separado do pedido;
- o cupom que o canal dá sai da loja e volta nas taxas;
- a tarifa fixa muda de faixa conforme o preço;
- a devolução, o frete de volta e o "diferido" de alguns canais só fecham semanas depois da venda.

Ninguém sabia, venda a venda, quanto sobrava. E havia um segundo problema, do lado do preço: a regra do preço de venda
(Preço Site, preço de Natal, preço fixo de fornecedor, chinelos, preços que valem só num canal) estava **copiada em dois
módulos**, e 44 scripts importavam de um ou de outro. Mudar um preço exigia mexer em dois lugares e torcer para as duas
cópias continuarem iguais.

## A solução

Um sistema em três partes:

1. **Venda líquida e margem.** Um coletor por canal lê pela API a taxa que o próprio canal informou para cada pedido e
   grava tudo num formato único (`ItemVendido`) numa base SQLite. A margem de cada venda é
   `repasse − custo × pares − imposto − ADS`. Um painel web com login mostra a margem por canal, conta e produto e deixa
   lançar custo por SKU, parâmetros (alíquota de imposto), o ADS da Dafiti e ver os custos da conta.
2. **Tabela única de preços.** Um motor só (`tabela-precos/motor.ts`) e um arquivo de regras em JSON (dado, não código),
   com testes. Os dois módulos antigos passaram a só repassar os nomes que saem do motor; os 44 scripts não mudaram uma
   linha. Neste portfólio, os outros projetos importam a regra por `compartilhado/regra-preco.ts`.
3. **Alertas.** Toda manhã o resumo diário do dono recebe as vendas de ontem com margem negativa, agrupadas por canal,
   conta e produto, com a causa (saiu de graça, ADS, vendido abaixo da tabela ou o preço não cobre) e o preço em que a
   venda empataria.

## Como funciona

```mermaid
flowchart LR
  CAN[APIs dos canais<br/>ML, Shopee, TikTok,<br/>Dafiti, Amazon, Magalu] -->|taxa real<br/>por pedido| COL[coletores/*.ts]
  ROT[rotina.ts<br/>todo dia, recoleta 40 dias] --> COL
  COL -->|ItemVendido<br/>conta fechada ao centavo| DB[(SQLite)]
  PLA[Planilha de estoque<br/>custo e Preço Site] --> MAR
  ADS[ADS do ML<br/>por anúncio] --> MAR
  DB --> MAR[margem.ts]
  MAR --> PAI[servidor.ts<br/>painel com login]
  REG[regras.json] --> MOT[tabela-precos/motor.ts]
  PLA --> MOT
  MOT --> PRE[prejuizo.ts]
  MAR --> PRE
  PRE --> RES[resumo diário<br/>do dono]
  MOT --> OUT[outros robôs<br/>regra-preco.ts]
```

1. A rotina diária lê o custo de cada linha de produto na planilha de estoque (Google Sheets, por um Web App do Apps
   Script) e chama o coletor de cada canal e conta para os últimos 40 dias.
2. Cada coletor devolve uma linha por item vendido: bruto, cupom da loja, comissão, tarifa, frete, outras e repasse.
   Antes de gravar, a rotina confere que toda linha fecha a conta; a que não fecha derruba só aquela conta, com o
   pedido de exemplo no log.
3. A gravação é por chave (canal, conta, pedido, linha): recoletar atualiza, não duplica. O previsto vira fechado com
   o tempo, conforme o canal liquida.
4. A margem junta a venda com o custo (planilha ou o custo lançado na tela, que vale mais), o imposto (parâmetro) e o
   ADS (no ML, o gasto do mês do anúncio dividido pelos pares vendidos dele no mês; na Dafiti, o gasto da conta lançado
   na tela, rateado pelo vendido).
5. O motor de preço responde "qual é o preço de venda deste SKU, neste canal, nesta data", na ordem: linha da planilha
   (Preço Site, ou o preço de Natal no período) → preço fixo do `regras.json` → erro (vai para a lista; nenhum robô
   aplica nada).
6. O aviso de prejuízo compara o preço vendido com o da tabela naquele dia para achar a causa.

## Decisões técnicas que valem destacar

- **Taxa real, e a conta fecha ao centavo.** Todo coletor obedece a mesma invariante:
  `repasse = bruto − cupom da loja − comissão − tarifa − frete − outras`. O que não se explica fica no campo `detalhe`
  com nome (`diferenca`, `nao_recebido`), nunca escondido num arredondamento. Cada coletor foi conferido contra o
  líquido que o próprio canal informa (no ML, o valor líquido do pagamento; na Shopee, o escrow pedido a pedido; no
  TikTok, o settlement).
- **Fechado × previsto.** A flag `liquidado` separa o valor que o canal já fechou do previsto, que ainda pode mudar com
  devolução ou ajuste. Por isso a rotina recoleta 40 dias todo dia e, além deles, os dias mais antigos que ainda têm
  venda paga em aberto (até 120 dias, 30 por rodada).
- **Armadilha de canal vira código, com data.** Exemplos: o filtro de data do ML não respeita o fuso (o coletor busca
  um dia antes e tira o repetido pelo id); o frete do comprador pode vir num pagamento separado; extravio coberto pelo
  ML parece cancelamento mas não é (o estorno não sai da loja). Cada caso está comentado no coletor.
- **A regra de preço como dado, com prova de equivalência antes de trocar.** Os preços fixos ficam num JSON com escopo
  por canal (`["ML"]`, `["OUTROS"]` ou todos); o motor só aplica a ordem. Antes de ligar, um script de prova comparou tudo
  o que os scripts importavam das duas cópias antigas com o que passariam a receber, em todos os SKUs dos canais e em 7
  datas: **168.253 comparações, nenhuma diferença**. No teste negativo (dois preços errados de propósito) a prova acusou
  1.916 diferenças. A regra antiga ficou congelada para responder a datas anteriores à troca, e a análise de venda
  antiga não mudou.
- **Compatibilidade pelos nomes.** Os módulos antigos viraram reexportações com os mesmos nomes (`alvoDoSku`,
  `linhaDaPlanilha`, `converterSku`…): a troca do miolo não exigiu mudar nenhum dos scripts que importavam deles.
- **Painel pequeno e fechado.** `Bun.serve` com HTML gerado no servidor, sem framework; senha só como hash argon2
  (`Bun.password`), com o mesmo tempo de resposta para usuário que existe ou não; sessão em cookie `HttpOnly` e
  `SameSite=Strict`; o serviço escuta só em 127.0.0.1 e um proxy reverso publica em HTTPS.

## Resultado

- 6 canais e 14 contas com a venda líquida coletada todo dia, a partir da taxa real de cada pedido. Na conferência de
  novembro/2026, os pedidos liquidados bateram com o canal em todos os casos testados (por exemplo, 156 de 156 na
  Shopee e 352 de 352 numa conta do TikTok).
- Custos que não são de pedido (mensalidade, multa, taxa de estúdio, adiantamento do FULL da Dafiti, isto é, do
  estoque guardado no armazém do canal) somados por canal, conta, mês e tipo, fora da margem por venda.
- A regra de preço num lugar só: um preço muda num arquivo, os testes rodam e os 44 scripts passam a usá-lo.
- No primeiro mês medido, o aviso apontou 261 vendas com prejuízo, cerca de três quartos delas no Mercado Livre, cada
  uma com a causa e o preço em que empataria: virou uma lista de ações (rever ADS de um anúncio, achar um cupom, subir
  o preço num canal).

## Arquivos

| Arquivo | O que faz |
|---|---|
| `src/tipos.ts` | Formato único da venda (`ItemVendido`), a conferência da conta e o rateio proporcional entre itens |
| `src/base.ts` | Base SQLite (WAL), tabela de itens e gravação por chave (recoletar atualiza, não duplica) |
| `src/coletores/ml.ts` | Mercado Livre: cobranças do pagamento, frete do comprador à parte, envios do FULL, extravio coberto |
| `src/coletores/shopee.ts` | Shopee: escrow pedido a pedido |
| `src/coletores/tiktok.ts` | TikTok Shop: transações do extrato por pedido e o previsto dos não liquidados |
| `src/coletores/dafiti.ts` | Dafiti: transações financeiras (venda normal e do FULL) |
| `src/coletores/amazon.ts` | Amazon SP-API: transações liberadas e diferidas |
| `src/coletores/magalu.ts` | Magalu: transações da análise financeira |
| `src/coletar.ts` | Coleta um canal e conta à mão e para se uma linha não fecha, repete ou cai fora do período |
| `src/rotina.ts` | Rotina diária: custos da planilha, coleta de todas as contas, ADS do ML, custos da conta e e-mail do resultado |
| `src/margem.ts` | Margem por venda: custo (planilha ou tela), imposto, ADS; parâmetros e custos lançados à mão |
| `src/ads.ts` | Gasto de ADS do ML por anúncio no mês |
| `src/externo.ts` | Ids de anunciante do ML (por variável de ambiente), que no sistema real vinham do robô de ADS |
| `src/custos-conta.ts` | Custos da conta fora das vendas (Dafiti e Amazon) por mês e tipo |
| `src/prejuizo.ts` | Vendas com prejuízo do dia, com a causa e o preço em que empata; texto do resumo diário |
| `src/servidor.ts` | Painel web com login |
| `src/usuarios.ts` | Usuários do painel (senha só como hash) e sessões |
| `src/tabela-precos/motor.ts` | A regra de preço de venda de todos os canais |
| `src/tabela-precos/mapa.ts` | SKU antigo → SKU novo, referência/cor/tamanho e a situação de cada variação no mapa de promoções |
| `src/tabela-precos/tiktok.ts` | O que é só do TikTok: preço fixo por período e margem por loja |
| `src/tabela-precos/historico.ts` | Ponto de entrada da regra antiga congelada (no portfólio só devolve erro: os preços antigos são reais) |
| `src/tabela-precos/regras.exemplo.json` | Regras de exemplo, no mesmo formato do arquivo real (valores inventados) |
| `src/tabela-precos/planilha.exemplo.json` | Preço Site e preço de Natal de exemplo, como viriam da planilha (valores inventados) |
| `src/tabela-precos/motor.test.ts` | Testes da regra de preço (`bun test`) |
| `src/prejuizo.test.ts` | Testes da causa do prejuízo e do texto do resumo |
| `src/custos-conta.test.ts` | Testes da classificação e da soma dos custos da conta |
| `src/systemd/` | Unidades do systemd: rotina diária (serviço + timer) e painel |
| `../../compartilhado/regra-preco.ts` | Reexporta a regra de preço para os outros projetos |
