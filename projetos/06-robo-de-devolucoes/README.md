# Robô de devoluções: notas do ERP cruzadas com o motivo de cada marketplace

> Lançar as devoluções na planilha do mês era trabalho manual, e o motivo de cada uma ficava espalhado em cinco
> canais. O robô lê as notas fiscais de devolução do ERP, busca o motivo na API de cada marketplace, preenche a
> planilha sem duplicar nada e gera sozinho o relatório quinzenal de trocas.

**Stack:** Bun + TypeScript · Google Apps Script (Web App) · APIs do ERP SoftUp, do Mercado Livre, do TikTok Shop, da
Dafiti e da Shopee · Playwright pelo Chrome DevTools Protocol (emissão da nota) · **Roda em:** VPS Linux, timer
systemd todo dia às 10 h; a emissão da nota roda num PC com o Chrome logado no ERP · **Em produção desde:** 10/2026

## O problema

- Toda devolução gera uma **nota fiscal de devolução** no **SoftUp**, o ERP (sistema de gestão) da empresa. Essa nota
  é a fonte oficial: data, valor (que vira imposto abatido), SKU e a chave da nota de venda.
- A planilha de vendas do mês tem a aba **DEVOLUCAO TROCAS**: uma linha por item devolvido, com canal, pedido,
  motivo e valor. Dela sai a taxa de trocas e devoluções por produto e por canal.
- O motivo não está na nota. Está em cada marketplace, cada um num formato: reclamação no Mercado Livre, devolução no
  TikTok, um arquivo compactado nos documentos da Dafiti, código + texto livre do comprador na Shopee.
- Lançar tudo à mão atrasava, e o motivo do Mercado Livre enganava: quando uma reclamação termina em devolução, o ML
  **cancela** o pedido. Devoluções de verdade apareciam como "cancelado" e saíam da taxa.
- A API do ERP consulta notas, mas **não emite** a nota de devolução. Isso só se faz pela tela.

## A solução

- **Robô diário (`src/robo.ts`).** Lê no ERP as notas de devolução dos últimos 10 dias, em todos os logins (um por
  CNPJ). Cada item vira uma linha na aba do **mês da nota**. O motivo vem, nesta ordem: o que a equipe escreveu nos
  dados complementares da nota (vale mais, porque foi apurado com o cliente) e, se não houver, a API do canal. Sem
  `--gravar`, o robô só mostra o que faria.
- **Aba DEVOLUÇÕES A CAMINHO.** Refeita todo dia com as devoluções abertas nos canais nos últimos 45 dias que ainda
  não têm nota. Quando uma delas chega, a linha fica laranja e sai um e-mail.
- **Relatório quinzenal (`src/fechamento.ts`).** No dia 16 gera a quinzena de 1 a 15; no dia 1º, a segunda quinzena e
  o mês cheio. Exporta a aba, puxa as vendas do período no ERP, roda o gerador de análise de trocas da empresa e
  manda o resultado por e-mail. Se o servidor ficar fora num desses dias, gera no primeiro dia em que rodar, porque
  confere quais relatórios ainda faltam na pasta.
- **Emissão da nota (`src/emitir/`).** Como a API não emite, um script dirige a tela do ERP num Chrome já logado,
  confere a nota gerada e só então transmite à SEFAZ (a Fazenda estadual, que autoriza a nota).

## Como funciona

```mermaid
flowchart LR
  ERP[SoftUp: notas de devolução] --> R[robo.ts]
  ML[Reclamações ML] --> R
  TT[Devoluções TikTok] --> R
  DF[Arquivo de status Dafiti] --> R
  SP[Devoluções Shopee] --> R
  R -->|motivos.ts + plano.ts| WA[Web App Apps Script]
  WA --> PL[(Planilha do mês)]
  PL --> F[fechamento.ts]
  F -->|relatório quinzenal| EM[E-mail]
  CH[Chrome logado no ERP] -->|tela.mjs via CDP| ERP
```

## Decisões técnicas que valem destacar

1. **Idempotência de ponta a ponta.** O Google às vezes devolve erro depois de já ter gravado, e o robô repete a
   chamada. Cada chamada ao Web App leva um `id`, e a repetição com o mesmo `id` recebe a resposta guardada no
   `CacheService` em vez de executar de novo (em partes, porque o cache aceita até 100 KB por item). A conferência
   acontece dentro de uma trava (`LockService`): a repetição espera a primeira terminar. Além disso, cada linha do robô leva a marca
   `[robô] NF dev <nº>`, e nota que já tem a marca não é gravada de novo. A proteção nasceu de um incidente real no
   primeiro dia, quando 15 linhas foram gravadas duas vezes.
2. **Nunca sobrescrever a equipe.** Pedido que a equipe já lançou só tem as células **vazias** completadas. Se a
   equipe pôs o valor da nota inteira numa das linhas do pedido, o robô não completa o valor das outras, porque o
   imposto abatido seria somado duas vezes.
3. **Regra do cancelamento do Mercado Livre.** O ML cancela o pedido quando a reclamação termina em devolução ou
   troca. A regra corrigida: se o produto foi **entregue**, vale o motivo da reclamação; só vira "cancelado" o pedido
   cancelado **sem entrega**; pacote que voltou sem ser entregue vira "insucesso na entrega".
4. **Motivo traduzido para a lista da planilha.** `motivos.ts` converte o código de cada canal para a mesma lista
   suspensa da aba. Na Shopee, o texto livre do comprador separa o genérico "não serviu" em "ficou grande" e "ficou
   pequeno". O arquivo de status da Dafiti chega como zip; o robô o descompacta em memória com `inflateRawSync` e lê
   o CSV, sem biblioteca de fora.
5. **Emissão pela tela com travas antes de transmitir.** O script se conecta por CDP a um Chrome já logado (porta só
   em 127.0.0.1) e aceita só venda com 1 item, cuja variação na tela bate com o SKU. Na conferência, exige finalidade
   Devolução, CFOP 1.202 ou 2.202 (os códigos fiscais de devolução de venda) e o valor da venda; se algo não bater, para sem transmitir. Nota gerada e não
   transmitida nunca é gerada de novo (pularia um número da sequência fiscal): ela é terminada por outro comando.
6. **Prévia por padrão e uma formatação só.** Sem `--gravar`, nada é escrito. A cada rodada, o Web App devolve as
   linhas de dados à mesma fonte e alinhamento e reaplica a lista suspensa na coluna de motivo, sem tocar no
   cabeçalho nem nas linhas de soma.

## Resultado

- Com a regra do cancelamento corrigida, apareceram 92 devoluções e trocas entre os 116 "cancelados" de um mês, que
  antes ficavam fora da taxa.
- O mês anterior ao robô foi reconstruído a partir das notas: 313 linhas gravadas numa rodada, sem duplicar o que a
  equipe já tinha lançado.
- O relatório quinzenal de trocas deixou de ser montado à mão: sai sozinho nos dias 1º e 16 e chega por e-mail.
- A aba de devoluções a caminho mostra o que ainda vai voltar, e a chegada vira e-mail.
- Primeiro lote de notas emitidas pela tela: 5 notas, todas autorizadas pela SEFAZ.

## Arquivos

| Arquivo | O que faz |
|---|---|
| `src/robo.ts` | Programa principal: lê as notas, busca os motivos, decide o que gravar, refaz a aba a caminho e avisa por e-mail se falhar |
| `src/softup.ts` | Notas de devolução na API do ERP, a venda de cada nota, o texto livre do XML da nota e o canal pelo código do pedido |
| `src/canais.ts` | Reclamações do ML, devoluções do TikTok e da Shopee, e o arquivo de status da Dafiti (zip/CSV) |
| `src/motivos.ts` | Tradução do motivo de cada canal para a lista da planilha |
| `src/plano.ts` | Decide o que gravar: linha nova, célula vazia a completar, marca do robô, meses a ler |
| `src/fechamento.ts` | Relatório quinzenal e mensal de trocas |
| `src/teste.test.ts` | Testes com dados fictícios: motivos, zip/CSV da Dafiti, decisão do que gravar, períodos do relatório |
| `src/teste-ambiente.ts` | Preparo dos testes (chave fictícia do ERP; os testes não chamam API) |
| `src/webapp/robo-devolucoes.gs` | Web App do Apps Script que lê e grava a planilha (segredo compartilhado, trava e idempotência) |
| `src/emitir/achar.ts` | Acha a venda pelo número da nota de venda e diz se já tem devolução (só leitura) |
| `src/emitir/tela.mjs` | Dirige a tela do ERP pelo Chrome (Playwright via CDP): ver, emitir, conferir e transmitir |
| `src/emitir/conferir.ts` | Confere na API o número da nota, a chave da venda devolvida e o status na SEFAZ |
| `../../compartilhado/planilha.ts` | Cliente do Web App (ler, gravar, exportar a aba, mandar e-mail) |
| `../../compartilhado/softup-config.ts` | Chaves da API do ERP, lidas de fora do código |
