# Migração de 34 robôs de um notebook para uma VPS Linux com timers systemd

> Os robôs da operação dependiam de um notebook ligado. Levei-os, um por um e sem parar a operação, para uma VPS
> Linux com timers systemd: cada robô passou por prévia, ensaio e uma rodada real antes de ser ligado, e falha agora
> chega no Telegram.

**Stack:** Bun + TypeScript · ssh · systemd (service + timer) · Python (instalador no servidor) · Telegram Bot API ·
**Roda em:** VPS Linux, usuário sem privilégio `robo`, 34 timers (do minuto a minuto ao mensal) e 2 serviços web ·
**Em produção desde:** 10/2026 (primeiros robôs em 31/10/2026; o resto do notebook em 04/12/2026)

## O problema

- Cerca de 34 robôs (preço, estoque, atendimento, tokens dos marketplaces, relatórios) rodavam no **Agendador de
  Tarefas do Windows** de um notebook. Notebook desligado = robô parado. A virada de preço do mês, por exemplo, roda à
  meia-noite do dia 1º.
- O código nasceu no Windows: caminhos `C:\...` escritos no código, credenciais numa pasta do perfil do usuário, falha
  avisada por um arquivo na Área de Trabalho (que numa VPS ninguém vê).
- Alguns marketplaces trocam o *refresh token* a cada renovação. Duas máquinas renovando a mesma conta derrubam uma à
  outra, então os tokens não podiam simplesmente ser copiados.
- Não dava para parar a operação: no dia da troca, cada robô tinha que continuar funcionando, e o notebook ia sair de
  uso numa data marcada.

## A solução

Três peças de código e um par de arquivos systemd por robô:

- **`enviar.ts`** monta o pacote: pega só os arquivos da lista, troca os caminhos do Windows pelos da VPS numa cópia (o
  original não muda), confere se sobrou caminho do Windows em código que roda e manda por ssh. Credenciais vão num modo
  separado, com permissão 600, e nunca são impressas.
- **`robos-do-pc.ts`** faz a migração **robô a robô**, em cinco passos: prévia (hash de cada arquivo no PC × na VPS) →
  enviar (código + arquivos do systemd, com hash conferido no servidor) → ensaiar (o modo do robô que não grava nem
  avisa ninguém) → rodar (uma vez de verdade, pelo systemd, como o timer fará) → ligar o timer. Depois disso, a tarefa
  do Windows é desligada, **não apagada**.
- **`aviso.ts`** transforma falha em mensagem no Telegram, sem nunca derrubar o robô.
- **systemd:** cada robô é um `.service` (`Type=oneshot`, usuário `robo`, fuso, PATH e tempo máximo próprios) mais um
  `.timer` com o horário.

## Como funciona

```mermaid
flowchart LR
  PC[Repositório no notebook] -->|paraLinux: troca os caminhos numa cópia| PAC[Pacote do robô]
  PAC -->|prévia: sha256 no PC x na VPS| VPS[(VPS /opt/robos/win)]
  PAC -->|--enviar: base64 + sha256 por ssh| INST[Instalador Python confere o hash e troca o arquivo]
  INST --> VPS
  VPS -->|--ensaiar| ENS[Rodada sem gravar]
  ENS -->|--rodar| REAL[1 rodada real pelo systemd]
  REAL -->|--ligar| TIMER[Timer systemd]
  TIMER -->|falha| TG[Telegram]
  TIMER --> WIN[Tarefa do Windows desligada]
```

## Decisões técnicas que valem destacar

1. **Ensaio antes de ligar.** Cada robô tem um comando de ensaio que não grava nem manda e-mail (`--sem-email`,
   `--sem-corrigir`, `--pasta=/tmp/...`). O `--ensaiar` roda esse comando na VPS como o usuário `robo`, com o mesmo
   ambiente do timer. Na varredura semanal de anúncios, rodei o ensaio **na VPS e no notebook ao mesmo tempo** e
   comparei as saídas: as mesmas linhas nas 7 abas do relatório. Só então veio o `--rodar` (uma rodada real disparada
   pelo próprio systemd, mostrando o fim da saída e do arquivo de erros) e o `--ligar`.
2. **Só o código necessário, com os caminhos trocados.** Cada robô declara os arquivos de que precisa; o que já está
   na VPS e é igual (conferido por sha256) não vai de novo. A função `paraLinux` troca, numa cópia, os caminhos do
   perfil do Windows (`%USERPROFILE%\...`) por `/opt/robos/win/...`, que espelha Desktop, Downloads e Credenciais, e
   troca a barra invertida depois de variáveis de pasta (`${CREDENCIAIS}\\arquivo`). No fim, lista qualquer caminho do
   Windows que tenha sobrado em código que roda. Arquivos de dados marcados como `umaVez` só vão se a VPS ainda não
   tiver: a partir daí o estado oficial é o de lá.
3. **Instalação atômica e conferida.** O pacote leva cada arquivo em base64 com o seu sha256. O instalador em Python,
   no servidor, confere **todos** os hashes antes de tocar em qualquer arquivo ("nada foi trocado"), grava em `.tmp` e
   troca com `os.replace`, ajusta o dono para `robo`, roda `daemon-reload` e não mexe no timer. Se o serviço estiver
   rodando naquele momento, recusa a troca.
4. **Credenciais com cuidado.** Nunca vão no pacote de código. O modo `--credenciais` empacota a lista, manda pela
   entrada do ssh e grava com `umask 077`, pasta 700 e arquivos 600, do usuário `robo`; a saída mostra só a contagem.
   Na prática ele é usado **com lista** (`--credenciais=Soft-Keys.txt,...`): reenviar um token velho do PC derrubaria o
   token que gira na VPS. Por isso a VPS virou a dona desses tokens, e o PC passou a puxar de lá
   ([`compartilhado/tokens.ts`](../../compartilhado/tokens.ts), detalhado no
   [projeto 01](../01-clientes-api-marketplaces/README.md)).
5. **Falha que alguém vê.** `aviso.ts` manda ao Telegram o nome do robô, até 8 linhas de detalhe (com HTML escapado) e
   o que pedir para corrigir. Se o próprio Telegram falhar, só escreve na saída: o aviso nunca derruba o robô. Cada
   serviço grava a última rodada em `<robo>-ultima.txt` (`StandardOutput=truncate:`) e acumula os erros em
   `<robo>-erros.txt` (`StandardError=append:`).
6. **Volta rápida e horários bem pensados.** A tarefa do Windows é desligada com `Disable-ScheduledTask`, não apagada:
   voltar é religar a tarefa e dar `systemctl disable --now` no timer. Nos timers, `Persistent=true` nos robôs que
   precisam recuperar a rodada perdida depois de um reinício (relatórios, viradas de preço, tokens) e **sem**
   `Persistent` nos avisos em que rodar atrasado não serve ou duplicaria mensagem (prazo de envio, nota fiscal, resumo
   do analista, vigias de minuto em minuto). Todo horário de relógio no `OnCalendar` leva o fuso `America/Sao_Paulo`.
   Serviço com dois passos usa `sh -c` e falha se qualquer um dos dois falhar.

## Resultado

- 34 timers e 2 serviços web (painel de conversas e painel de precificação, `Restart=always`) rodando na VPS; o
  notebook pôde ser desligado na data marcada.
- A renovação diária dos tokens (TikTok às 9h, Shopee às 9h10) passou para a VPS, e as máquinas pararam de derrubar o
  token uma da outra.
- Falha de robô chega no Telegram, com o que pedir para corrigir.
- Migração sem parada: nenhum robô foi ligado na VPS sem prévia, ensaio e uma rodada real.

### Os 34 timers

| Robô (timer) | O que faz | Quando roda |
|---|---|---|
| `a-receber` | Lê o saldo a receber de cada marketplace (só leitura) e manda o retrato para o painel | Todo dia, 7h |
| `ads-ml` | Grava gasto e vendas do ADS do Mercado Livre (lojas A e B) na planilha do mês | Todo dia, 9h40 |
| `amazon-envio` | Avisa no Telegram pedido da Amazon com prazo de envio vencido ou vencendo sem postagem | Todo dia, 8h e 15h |
| `centralizadora-vigia` | Confere se o SKU à venda nos canais bate com o cadastro do ERP e manda e-mail | Todo dia, 6h30 |
| `devolucoes` | Preenche a aba de devoluções e trocas da planilha e gera o fechamento quinzenal | Todo dia, 10h |
| `estoque-alerta` | Avisa no Telegram tamanho zerado ou estoque baixo nos marketplaces e sites | De hora em hora, 8h às 22h, e resumo às 16h40 |
| `experiencia-ml` | Relatório mensal da "experiência de compra" dos anúncios do Mercado Livre, por e-mail | Dia 1º, 8h20 |
| `full-ml` | Grava as vendas FULL (o fulfillment do Mercado Livre) na planilha e manda o alerta de reposição | Todo dia, 7h15 |
| `lembrete-dafiti` | Lembrete por e-mail da regra nova de preço da Dafiti | Uma vez: 01/12/2026, 7h30 |
| `lembrete-full-ml` | Lembrete por e-mail para continuar o envio ao FULL | Uma vez: 20/11/2026, 7h30 |
| `lives-tiktok` | Atualiza a planilha de comissão das lives do TikTok | De hora em hora, 8h10 às 23h10 |
| `meta-sentinela` | E-mail diário da meta dos marketplaces e promoção no anúncio do ML que ficou sem | Todo dia, 7h |
| `painel-geral` | Junta vendas, meta, margem, a receber, estoque, atendimento, notas e lives e manda para o painel | Todo dia, 7h40 |
| `pedidos-site` | Avisa o atendimento de pedido dos sites aguardando pagamento há 30 min ou cancelado | A cada 2 min |
| `planilha-zerou` | Avisa no Telegram quando um tamanho zera na planilha de estoque | De hora em hora, 8h às 18h |
| `precificacao-rotina` | Recoleta 40 dias de vendas de todos os canais (com a taxa real), custos e ADS para a precificação | Todo dia, 6h15 |
| `raio-x` | Raio-X de vendas do ML: por que cada produto vende ou não vende; Excel por e-mail | Segunda, 5h |
| `resumo-analista` | Cartão das lojas no Telegram do analista: vendas, envios do dia, chat e reclamações | Todo dia, 7h50 |
| `resumo-dono` | Resumo no Telegram do dono: vendas de ontem, meta, preço abaixo da regra, chat sem resposta e demandas atrasadas | Todo dia, 7h30 |
| `score-lojas` | Notas das lojas (ML, Shopee, Amazon, Dafiti): e-mail quando mudam e aba quinzenal na planilha | Todo dia, 7h45 |
| `sem-nota` | Avisa pedido pago e sem nota fiscal com o prazo de despacho vencido ou vencendo hoje | Todo dia, 8h10 e 14h10 |
| `shein-virada` | Virada de preço da SHEIN nas 3 lojas, já contando promoção e cupom da loja | Dia 1º, 0h20 |
| `shein-vitrine` | Confere se alguma cor voltou à vitrine da SHEIN na loja B e avisa por e-mail | Todo dia, 8h |
| `shopee-apagar-tamanho` | Apaga um tamanho fora da grade de alguns anúncios da Shopee depois de uma oferta relâmpago | Uma vez: 01/11/2026, 2h |
| `shopee-token` | Renova o token da Shopee de todas as lojas | Todo dia, 9h10 |
| `sla-chat` | Vigia do chat (Mercado Livre e Shopee): avisa no Telegram cliente esperando resposta | A cada 1 min |
| `sla-chat-conferencia` | Conferência por e-mail do vigia do chat (mensagens por dia) | Uma vez: 28/11/2026, 9h |
| `tiktok-canais` | Separa as vendas do TikTok por loja na aba de canais da planilha | Todo dia, 7h20 |
| `tiktok-token` | Renova o token do TikTok Shop de todas as lojas | Todo dia, 9h |
| `varredura` | Varredura de todos os anúncios: corrige o preço pela regra e manda o Excel por e-mail | Segunda, 7h30 |
| `vendas-diario` | Relatório diário de vendas por referência, cor e numeração (PDF por e-mail) | Todo dia, 7h |
| `vendas-semanal` | Relatório de vendas da semana, com dois Excel por e-mail | Segunda, 9h |
| `vigia-sku-parceiro` | Avisa no Telegram pedido do parceiro de dropshipping que entrou no ERP sem o SKU da numeração | A cada 1 min |
| `virada-precos` | Virada de preço do mês no Mercado Livre, TikTok, Shopee e Amazon, com e-mail no fim | Dia 1º, 0h10 (data fixa, reprogramada a cada virada) |

Quatro deles são de uma vez só (`OnCalendar` com data). Fora dos timers, dois serviços ficam sempre no ar
(`Type=simple`, `Restart=always`), ouvindo só em `127.0.0.1` e publicados em HTTPS por um proxy ou túnel: o painel de
conversas e o painel de precificação.

## Arquivos

| Arquivo | O que faz |
|---|---|
| [`src/robos-do-pc.ts`](src/robos-do-pc.ts) | Migração robô a robô: prévia por hash, envio conferido, ensaio, rodada real e ligar o timer |
| [`src/enviar.ts`](src/enviar.ts) | Pacote do código com troca de caminhos Windows → Linux (`paraLinux`) e envio das credenciais com permissão 600 |
| [`src/aviso.ts`](src/aviso.ts) | Aviso de falha no Telegram, que nunca derruba o robô |
| [`systemd/sla-chat.*`](systemd/) | Vigia de minuto em minuto (`AccuracySec=5s`, sem `Persistent`) |
| [`systemd/tiktok-token.*`](systemd/) | Renovação diária de token, que veio do notebook |
| [`systemd/devolucoes.*`](systemd/) | Dois passos num serviço só, com falha se qualquer um falhar |
| [`systemd/varredura.*`](systemd/) | Semanal (segunda), com tempo máximo longo |
| [`systemd/estoque-alerta.*`](systemd/) | Dois horários no mesmo timer: de hora em hora e um resumo |
| [`systemd/virada-precos.*`](systemd/) | Rodada de data fixa (virada de preço do mês) |

No código original, os caminhos (repositório, credenciais, chave ssh, servidor) eram literais do Windows. No
portfólio eles vêm do ambiente (`REPO`, `CREDENCIAIS`, `VPS_HOST`, `VPS_CHAVE_SSH`), e o prefixo do perfil do Windows
sai de `%USERPROFILE%`. A lógica é a mesma.
