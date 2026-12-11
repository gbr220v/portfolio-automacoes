# Alerta de estoque nos canais de venda

> Um robô que lê, de hora em hora, o estoque de cada tamanho à venda em 20 contas de marketplaces e sites e avisa no Telegram quando um tamanho zera, está acabando ou está vendendo o que não existe, sem nunca mexer no estoque.

**Stack:** TypeScript (Bun), APIs do Mercado Livre, TikTok Shop, Shopee, Dafiti, Magalu, Amazon SP-API e SHEIN, API da Shoppub (sites), Google Apps Script (Web App da planilha), Telegram Bot API · **Roda em:** VPS Linux, timer do systemd de hora em hora das 8h às 22h, mais o resumo do dia às 16h40 · **Em produção desde:** novembro/2026

## O problema

A operação trabalha com estoque "infinito" nos canais: em vez da quantidade real, cada tamanho vai para o marketplace
com um número alto e fixo (2.000, 1.000, 500 ou 200; nos sites, 9.999), e a reposição física é controlada numa planilha
de estoque. Esse número cai a cada venda e, quando chega a zero, **o tamanho some do anúncio**, sem aviso nenhum. Do
outro lado, a planilha pode ter o par e o cliente não consegue comprar: venda perdida.

Havia ainda um caso pior. O nº 33 feminino não tem reposição: vende só o que a planilha tem. Se o canal mostra mais do
que isso, a loja vende um par que não existe.

Conferir isso à mão em 20 contas, várias vezes por dia, era inviável.

## A solução

Um robô que **só avisa** (decisão do dono para o começo: reposição automática só depois de um período sem alarme falso):

- lê o estoque de cada tamanho à venda em todas as contas com API e nos dois sites;
- compara com a leitura anterior (estado gravado por tamanho e anúncio) e com a planilha de estoque;
- manda no grupo do Telegram **só o que é novidade**, de hora em hora, e um **resumo do dia** fixo, que sai sempre.

| Aviso | Quando |
|---|---|
| Vendendo o que não tem | nº 33 feminino com mais no canal do que na planilha (vem primeiro, é o mais grave) |
| Zerou | tamanho de estoque infinito que tinha estoque e agora está em 0 |
| Zerado com par na planilha | zerado no canal, mas a planilha tem par (venda perdida) |
| Acabando | estoque infinito abaixo de 100 (volta a avisar só depois de passar de 200 de novo) |
| Voltou | o que tinha aviso e voltou ao normal |
| Não consegui ler | a conta que falhou fica como estava; avisa quando começa a falhar, não de hora em hora |

**Não avisa:** queima de estoque e outlet (linha da planilha marcada como liquidação, categoria Outlet do site, título
com "outlet" ou "queima"), estoque real vendendo o último par, referência fora de linha e o que está no `ignorar.txt`
(zerado de propósito).

## Como funciona

```mermaid
flowchart LR
  subgraph Leitura em paralelo por canal
    ML[Mercado Livre] --> COL
    TT[TikTok Shop] --> COL
    SH[Shopee] --> COL
    DF[Dafiti] --> COL
    MG[Magalu] --> COL
    AM[Amazon] --> COL
    SE[SHEIN] --> COL
    ST[Sites Shoppub] --> COL
  end
  COL[coletar.ts<br/>estoque por tamanho] --> AV[regras.ts<br/>avaliar]
  PL[Planilha de estoque<br/>Web App] --> AV
  EST[(estado.json<br/>leitura anterior)] --> AV
  IGN[ignorar.txt +<br/>fora de linha] --> AV
  AV --> MSG[montarMensagem]
  MSG -->|só novidade<br/>ou resumo do dia| TG[Telegram]
  AV --> EST
```

1. `coletar.ts` lê os canais em paralelo e as contas de cada canal em sequência (os tokens são por conta). Erro numa
   conta não derruba as outras: ela vai para a lista de falhas e não entra nas "lidas".
2. `alerta.ts` lê a planilha de estoque (Google Sheets, por um Web App do Apps Script) e liga cada SKU à sua linha pela
   regra de preço compartilhada (`linhaDaPlanilha`, `converterSku`).
3. `regras.ts` compara a leitura de agora com o estado anterior e decide os avisos. Não usa rede nem disco, por isso é
   todo testável.
4. A mensagem sai em HTML no Telegram, cortada em pedaços que cabem no limite da API sem quebrar linha. Só depois de
   mandar, o estado novo é gravado: se o Telegram falhar, o aviso sai na rodada seguinte.

## Decisões técnicas que valem destacar

- **Conta que falhou fica como estava.** Uma API fora do ar não pode virar "zerou tudo". O estado das contas que não
  foram lidas é copiado da rodada anterior, e uma leitura vazia (sem nenhum tamanho) conta como falha, salvo no canal em
  que a conta pode estar vazia de propósito.
- **Cada aviso sai uma vez.** O estado guarda, por tamanho e anúncio, o último estoque, o maior estoque já visto e
  marcas de "já avisado". "Acabando" tem histerese (avisa abaixo de 100, rearma acima de 200), para 99 ↔ 101 não virar
  uma enxurrada.
- **"Estoque infinito" é inferido, não configurado.** Um tamanho só é tratado como infinito se já foi visto com 100 ou
  mais naquele anúncio; o estoque real (1 a ~20 pares) acabar é normal e não avisa.
- **Duplicado não é venda perdida.** Se o mesmo modelo, cor e tamanho está à venda com estoque em outro anúncio da mesma
  conta, o zerado é um cadastro antigo e fica fora da lista.
- **Proteção contra sincronização em massa.** 50 tamanhos ou mais zerando de uma vez numa conta vira um aviso próprio
  ("pode ser o ERP regravando o estoque"), em vez de 50 linhas de alarme.
- **Reposição automática só com regra segura, ainda em ensaio.** O diagnóstico mostrou que 94% dos tamanhos zerados eram
  decisão (zerados de propósito), não acidente: repor tudo desfaria essas decisões. A regra escolhida
  (`candidatosReposicao`) só repõe o tamanho parado em até 2 contas enquanto segue com estoque infinito em 5 ou mais, e
  volta para o teto que ele já teve. Por enquanto só mostra (`--simular --reposicao`); não grava em canal nenhum.

## Resultado

- 20 contas em 7 marketplaces e 2 sites conferidas de hora em hora; cerca de 28 mil tamanhos à venda por rodada.
- O grupo recebe só novidade ao longo do dia e um resumo fixo à tarde com o que está zerado com par na planilha, o que
  está abaixo de 100 e o nº 33 vendendo o que não tem.
- O caso que motivou a regra de reposição apareceu de fato: um modelo parado numa conta do TikTok enquanto vendia
  normalmente nas outras.
- 39 testes cobrindo as regras (zerou, acabando, pendente, voltou, conta que falhou, duplicado, nº 33, mensagem,
  reposição).

Fora do robô por não terem API disponível para a operação: Netshoes/Zattini (a integração é do ERP SoftUp), Temu, Kwai.

## Arquivos

| Arquivo | O que faz |
|---|---|
| `src/regras.ts` | O que vira aviso: avaliar a leitura contra o estado, candidatos à reposição, nomes e mensagem do Telegram (sem rede nem disco) |
| `src/coletar.ts` | Leitura do estoque por tamanho em cada canal e nos sites (só leitura) |
| `src/alerta.ts` | A rodada: planilha de estoque, `ignorar.txt`, estado, horário do resumo, Telegram (`--simular`, `--resumo`, `--configurar`) |
| `src/externo.ts` | Listagem dos anúncios do Mercado Livre (vinha do módulo de promoções do ML) |
| `src/alerta.test.ts` | Testes das regras (`bun test`) |
| `src/systemd/` | Serviço e timer (de hora em hora das 8h às 22h, mais 16h40) |
