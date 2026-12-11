# Catálogo de atacado: espelho estático e rápido de um Google Sites

> A equipe continua editando o catálogo no Google Sites; a cada 30 minutos um robô copia o que mudou para um site estático leve, com fotos otimizadas e busca, confere página por página e só publica se estiver igual ao original.

**Stack:** TypeScript (Bun) e Node.js, Playwright (Chrome sem janela), sharp (WebP), Cloudflare Pages (wrangler), Google Apps Script (e-mail de aviso) · **Roda em:** VPS Linux, timer do systemd a cada 30 minutos · **Em produção desde:** outubro/2026

## O problema

O catálogo de atacado era um Google Sites: fácil de editar para a equipe, sem precisar de desenvolvedor. Mas, para o
cliente, era pesado para carregar, principalmente no celular com rede móvel.

Trocar de ferramenta significaria tirar da equipe a autonomia de editar. A ideia foi manter o Google Sites como
"painel de edição" e servir ao cliente uma cópia fiel, leve e rápida, que se atualiza sozinha.

## A solução

Um pipeline que lê o Google Sites já renderizado, como o cliente vê, e gera um site estático com as mesmas medidas,
cores, carrosséis e botões:

1. **Extrair** (`extrair.mjs`): abre cada página no Chrome (computador e celular), grava a estrutura de seções,
   colunas e blocos (texto rico com o estilo de cada trecho, imagem, carrossel, botão, divisor, mapa) e guarda as fotos.
2. **Imagens** (`imagens.ts`): converte cada foto em WebP nas larguras de 400, 800, 1200 e 1600 px (as capas ganham
   uma versão maior), sem ampliar foto pequena.
3. **Gerar** (`gerar.ts`): monta HTML, CSS e JS sem biblioteca, com `srcset`/`sizes`, carrosséis que só carregam as
   fotos quando chegam perto da tela e um índice de busca (`busca.json`) com os produtos.
4. **Conferir e publicar** (`atualizar.ts`): compara o resultado com o Google Sites e publica no Cloudflare Pages.

## Como funciona

```mermaid
flowchart LR
  GS[Google Sites<br/>onde a equipe edita] -->|impressão digital<br/>leve| CK{Mudou ou<br/>está diferente?}
  CK -->|não| FIM[Nada a fazer]
  CK -->|sim| EX[Extrair páginas<br/>Playwright]
  EX --> CF{Confere com o<br/>Google publicado}
  CF -->|diferente| EX
  CF -->|igual| IMG[WebP 400 a 1600 px]
  IMG --> TR{Travas}
  TR -->|problema| MAIL[Não publica<br/>e avisa por e-mail]
  TR -->|ok| GEN[HTML, CSS, JS<br/>e índice de busca]
  GEN --> PUB[Cloudflare Pages]
  PUB --> AUD[Auditoria:<br/>domínio x Google]
```

Em toda rodada:

- Calcula a **impressão digital** de cada página: o hash da estrutura do HTML (sem scripts, sem menu e sem os tokens
  que mudam a cada carga) mais, para cada foto, o hash dos primeiros 4 KB e o tamanho total, lidos com requisição
  `Range`. Detecta até troca de foto sem baixar as fotos inteiras. A rodada normal usa cerca de 10 a 15 MB. A cópia
  completa baixa cerca de 1,6 GB e leva uns 15 minutos.
- **Audita de ponta a ponta** as páginas que não mudaram: compara botões, carrosséis e textos do domínio publicado com
  o Google, e o conjunto de fotos do Google com o usado no site. Página diferente é recopiada, qualquer que seja a causa.
- Extrai só as páginas que mudaram ou estão diferentes, confere de novo e publica.

## Decisões técnicas que valem destacar

- **Foto guardada pelo hash do conteúdo.** Os links de foto do Google Sites são tokens que mudam a cada carga e expiram
  em minutos; pedir outro tamanho dá erro 403. Por isso o extrator guarda os bytes que o próprio navegador já baixou e
  usa o hash do conteúdo como nome. A mesma foto nunca é baixada nem convertida duas vezes.
- **Conferir antes de publicar, e de novo depois.** Logo depois de uma edição, o Google às vezes entrega uma versão
  antiga em cache. Depois de extrair, o robô compara botões e carrosséis com o HTML publicado; se não bater, espera e
  extrai de novo (até 2 vezes). Página que continua diferente volta para a versão anterior, fica sem impressão digital
  (para ser tentada na próxima rodada) e só vira e-mail se persistir por 3 rodadas seguidas.
- **Travas contra publicar algo quebrado.** Não publica se aparecer um tipo de bloco que o gerador ainda não conhece,
  se uma foto não baixou, se a geometria do celular não casou com a do computador, se uma página ficou vazia, se o site
  encolheu mais de 30% ou se uma página perdeu mais da metade dos blocos. Nesses casos volta os dados bons e manda
  e-mail (o mesmo problema só é reavisado depois de 24 h, e há outro e-mail quando volta ao normal).
- **Medidas do celular sem baixar fotos.** A leitura no celular serve só para a geometria (larguras e espaçamentos), então
  as fotos são trocadas por um PNG de 1 pixel na própria rede do navegador. O layout não muda e o download cai cerca
  de 90%.
- **Uma rodada por vez, sem estado quebrado.** Um arquivo de trava impede duas rodadas simultâneas (com validade de 3 h,
  caso uma rodada morra no meio), fotos WebP que não são mais usadas são apagadas e o login da ferramenta de publicação
  é renovado uma vez por dia para não expirar em semanas sem mudança.
- **Testes de navegador.** `testar.mjs` confere com Playwright o site gerado: toda foto e todo link interno existem,
  o menu abre no celular, o carrossel desliza e acende a bolinha certa, a busca acha um produto e leva até ele, a página
  inexistente responde 404 e não há erro de JavaScript no console.

## Resultado

- A equipe continua editando no Google Sites, como antes, e o cliente recebe um site estático leve, com fotos em WebP
  no tamanho certo para cada tela e busca de produto.
- A cópia se mantém fiel sozinha, a cada 30 minutos, e se corrige quando o Google entrega uma versão velha.
- Quando algo não dá para copiar com segurança, o site do cliente continua com a última versão boa e a equipe recebe
  um e-mail dizendo o motivo.
- A rotina saiu de um computador do escritório (que, suspenso, parava tudo) para a VPS.

## Arquivos

| Arquivo | O que faz |
|---|---|
| `src/scripts/atualizar.ts` | A rodada: impressão digital, auditoria, extração com reconferência, travas, geração, publicação e avisos |
| `src/scripts/extrair.mjs` | Lê o Google Sites renderizado (computador e celular) e grava a estrutura e as fotos pelo hash |
| `src/scripts/digital.ts` | Impressão digital leve de cada página (estrutura do HTML + 4 KB iniciais de cada foto) e leitura do menu |
| `src/scripts/auditar.ts` | Auditoria de ponta a ponta: domínio publicado x Google Sites (botões, carrosséis, textos e fotos) |
| `src/scripts/imagens.ts` | Converte as fotos em WebP nas larguras de 400 a 1600 px |
| `src/scripts/gerar.ts` | Gera o site estático (HTML por página, fontes usadas, ícones) e o índice de busca |
| `src/scripts/servir.ts` | Servidor local para conferir o site gerado |
| `src/scripts/testar.mjs` | Testes de navegador do site gerado (Playwright) |
| `src/modelo/` | CSS, JS (menu, carrosséis e busca, sem bibliotecas), página 404 e cabeçalhos de cache |
| `src/publicar.json` | Destino da publicação (exemplo) |

O endereço do Google Sites, o domínio e o nome da marca no código são exemplos, e as cores da marca foram trocadas
por neutras. O envio de e-mail usa o Web App em `compartilhado/planilha.ts`.
