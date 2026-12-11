# Atendimento multicanal: painel de conversas e vigia de SLA no Telegram

> As mensagens de clientes de três marketplaces ficavam espalhadas em sete painéis diferentes, e o prazo de resposta
> estourava. Construí um vigia que avisa no Telegram quem está esperando e um painel web estilo WhatsApp que junta
> todas as conversas e responde direto no marketplace.

**Stack:** Bun + TypeScript · SQLite (`bun:sqlite`) · `Bun.serve` com HTML/CSS/JS sem framework · APIs do Mercado
Livre, da Shopee (Open Platform) e da Magalu · Telegram Bot API · **Roda em:** VPS Linux: o painel é um serviço
systemd ouvindo só em 127.0.0.1, publicado por um túnel HTTPS (nenhuma porta aberta); o vigia é um timer systemd a
cada 1 minuto · **Em produção desde:** 11/2026 (vigia) e 12/2026 (painel)

## O problema

- A operação vende em três marketplaces com várias contas (uma por CNPJ): Mercado Livre em 2 contas, Shopee em 3 e
  Magalu em 2. Cada conta tem a sua caixa de mensagens: perguntas antes da compra, pós-venda, chat e chamados de SAC.
- Os marketplaces medem o **SLA** (tempo até a primeira resposta) e ele entra na reputação da loja. Ninguém ficava
  olhando sete painéis o dia todo, e as respostas atrasavam.
- Cada canal tem as suas armadilhas: na Shopee, a resposta automática e o assistente da própria Shopee parecem
  "resposta da loja"; no Mercado Livre, abrir a conversa pela API marca a mensagem como lida; no pós-venda do ML a
  mensagem tem no máximo 350 caracteres.

## A solução

Dois programas que dividem a mesma regra de "quem está esperando":

- **Vigia (`src/vigia/`).** A cada minuto lê os canais e, quando um cliente fica esperando, manda um aviso no
  Telegram com a conta, o número da venda, a mensagem inteira do cliente e um botão **"Responder no painel"**. Quando
  alguém responde, o aviso é editado para "respondida em X min" e ganha uma reação 👌. Enquanto houver gente
  esperando, sai **uma lista única** de cobrança (que apaga a anterior) quando alguém cruza 30 min, 1 h, 2 h ou 4 h.
  De madrugada não sai lista. Às 8 h chega o resumo do dia anterior, que também prova que o vigia está vivo.
- **Painel (`src/painel/`).** Uma página estilo WhatsApp: lista de conversas à esquerda (quem espera há mais tempo
  primeiro), a conversa com balões à direita, o produto citado no topo com link e a caixa de resposta já com o limite
  de caracteres do canal. A resposta sai pela API do marketplace. Um login só para a equipe, com a senha numa
  variável de ambiente.

Existem ainda duas extensões fora deste recorte: o chat da Amazon chega por e-mail e é lido via Gmail/Apps Script (a
SP-API não entrega as mensagens), e o chat do TikTok Shop é lido pela tela (a API não libera o chat para lojas
pequenas).

## Como funciona

```mermaid
flowchart LR
  ML[API Mercado Livre] --> R[regras.ts: balões e quem espera]
  SP[API Shopee] --> R
  MG[API Magalu] --> R
  R --> V[vigia.ts: timer de 1 min]
  V -->|aviso, lista, 👌| TG[Telegram]
  TG -->|botão Responder no painel| P[Painel web]
  R --> P
  P -->|SQLite: conversas, envios| DB[(painel.db)]
  P -->|resposta| ML
  P -->|resposta| SP
  P -->|resposta| MG
```

## Decisões técnicas que valem destacar

1. **Ler sem marcar como lido.** O painel e o vigia leem as mensagens do Mercado Livre com `mark_as_read=false`. Se
   o painel marcasse como lido, o vigia perderia a mensagem. A baixa é explícita e só acontece quando a última fala
   é da loja: no ML é uma leitura sem esse parâmetro (a API não tem outra forma de marcar como lida); na Magalu, o
   `read_by` da conversa. Com cliente esperando, a conversa continua não lida no marketplace.
2. **Uma regra só para "esperando", com teste.** `regras.ts` transforma o retorno de cada API em balões e decide quem
   espera, e o vigia importa as mesmas funções. Resposta automática (`auto_reply`, fora do expediente, origem
   `server`) e a conversa do cliente com o assistente da Shopee (que chega empacotada num `bundle_message`) não contam
   como resposta. O cliente que escreve pelo computador chega com outra origem (`pc_mall_minichat`) e também conta.
3. **Cobrança redesenhada a partir de um incidente.** A primeira versão cobrava a cada 15 min por cliente e gerou
   cerca de 600 mensagens em um dia e meio para cada pessoa que recebia. A regra virou uma função pura
   (`cobranca.ts`, sem rede, com teste): lista única, marcos de 30 min / 1 h / 2 h / 4 h e nada das 22 h às 7 h. O
   aviso do cliente novo continua saindo na hora, sem som de madrugada.
4. **Envio com freios.** O envio nasce desligado e é ligado por tipo (`PAINEL_ENVIO=pergunta,posvenda,chat`). Cada
   envio leva uma chave de idempotência, só uma resposta por conversa pode estar em andamento (o login é
   compartilhado; a segunda volta com aviso) e tudo fica registrado na tabela `envios`, com o texto e a resposta do
   canal. Conversa bloqueada pelo marketplace (mediação, venda cancelada) não aceita resposta e não conta como
   esperando.
5. **Segurança de um painel exposto na internet.** Senha comparada em tempo constante (`timingSafeEqual`); 10 erros
   em 15 min travam o IP; sessão em cookie `HttpOnly` + `SameSite=Lax`; todo POST precisa vir da própria página
   (Origin); CSP sem script de fora; HSTS; tudo o que o cliente escreve entra na tela como texto, nunca como HTML. O
   servidor ouve só em 127.0.0.1 e o IP real (`cf-connecting-ip`) só é aceito quando o pedido vem do túnel local.
6. **O aviso acompanha a conversa.** O vigia guarda o id de cada aviso no Telegram para editá-lo depois ("respondida
   em X min", reação 👌, botão removido) e para apagar a lista de cobrança anterior. Um aviso de atraso de despacho
   da Magalu, que não aceita resposta, sai da fila sozinho quando a API de pedidos mostra que a entrega foi
   faturada ou despachada.

## Resultado

- A cobrança caiu de cerca de 600 mensagens em um dia e meio para uma lista que se substitui, só quando alguém cruza
  um marco de espera.
- O painel cobre 7 contas em 3 marketplaces numa tela só, com o link do aviso do Telegram abrindo direto a conversa.
- Teste de aceite no primeiro dia: 9 respostas enviadas pelo painel, 9 entregues e conferidas na API do canal, e a
  fila de espera zerou.
- Na Shopee, a resposta pelo painel já deixa a conversa lida no marketplace: depois de 39 respostas pelo painel,
  nenhuma das 30 conversas da semana estava pendente.

## Arquivos

| Arquivo | O que faz |
|---|---|
| `src/painel/servidor.ts` | Servidor HTTP: login, sessões, cabeçalhos de segurança e as rotas `/api/estado`, `/api/conversa`, `/api/enviar` e `/anexo/ML/...` |
| `src/painel/canais.ts` | Lê ML, Shopee e Magalu a cada 30 s, grava no banco, envia a resposta no canal e dá a baixa de "lida" |
| `src/painel/regras.ts` | Transforma o retorno de cada API em balões e decide quem está esperando (a mesma regra do vigia) |
| `src/painel/regras.test.ts` | Testes das regras: resposta automática, assistente da Shopee, cliente pelo computador, SAC da Magalu |
| `src/painel/banco.ts` | SQLite (WAL): conversas, mensagens, sessões, cache e o registro de cada envio |
| `src/painel/publico/` | A tela (HTML, CSS e JS puros, sem biblioteca de fora) |
| `src/vigia/vigia.ts` | A rodada do vigia: lê os canais, avisa no Telegram, edita o aviso quando respondem, manda a lista de cobrança e o resumo das 8 h |
| `src/vigia/cobranca.ts` | Quando sai a lista de cobrança (marcos de espera e silêncio à noite), sem rede |
| `src/vigia/cobranca.test.ts` | Testes da cobrança |
| `../../compartilhado/canais/` | Clientes das APIs (Mercado Livre, Shopee, Magalu) usados pelos dois programas |
