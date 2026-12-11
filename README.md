# Automação de e-commerce multicanal

> Cerca de 60 automações e 34 robôs em produção, construídos em 2026 para uma operação de e-commerce de calçados
> com várias empresas, 2 sites próprios e 8 marketplaces. Elas tiraram da equipe o trabalho repetitivo de
> planilha, preço, estoque, atendimento e conferência de anúncios.

🇺🇸 [English version](README.en.md)

> **Sobre este repositório.** O código é real, mas está **anonimizado**: trocamos nomes de empresa, pessoas,
> fornecedores, identificadores de conta, endereços e valores. Ele mostra como as coisas foram resolvidas. Não roda
> sem as credenciais e a infraestrutura originais.

## Sobre mim

**Gabriel Branquinho Rodrigues** · Analista de E-commerce e Automação

Trabalho na ponta entre a operação de e-commerce e a tecnologia. Levanto com a equipe o que é repetitivo ou propenso
a erro e transformo isso em robôs que rodam sozinhos: integração com marketplaces, preço, estoque, atendimento e
relatórios. Este repositório reúne o que construí em 2026 numa operação com 24 lojas em 8 marketplaces.

[LinkedIn](https://www.linkedin.com/in/gabriel-branquinho2020/) · [gabriel.rodrigues2114@gmail.com](mailto:gabriel.rodrigues2114@gmail.com)

## Em números

| | |
|---|---|
| **~72 mil linhas** de código | TypeScript (Bun), Python e Google Apps Script |
| **34 robôs agendados** | numa VPS Linux, com timers do systemd |
| **8 marketplaces por API** | Mercado Livre, Shopee, TikTok Shop, Dafiti, Amazon (SP-API), Magalu, SHEIN e Netshoes |
| **24 lojas** monitoradas | várias empresas (CNPJs), cada uma com contas em vários canais |
| **+ ERP, cadastro e sites** | SoftUp (ERP fiscal), Bling (cadastro), Shoppub (2 sites) e Google Sheets |
| **28 arquivos de teste** | nas regras que não podem errar, como preço, alerta de estoque e cobrança do chat |

## O contexto

A operação vendia o mesmo catálogo de calçados em 24 lojas de marketplace e em dois sites, por várias empresas. A
equipe era pequena e quase tudo era manual: digitar as vendas de cada canal na planilha do mês, conferir preço e
promoção anúncio por anúncio, descobrir tarde demais que um tamanho tinha zerado num canal, responder cliente em oito
painéis diferentes e lançar devoluções uma a uma.

Fui automatizando uma dor de cada vez, sempre com o mesmo princípio: **primeiro só ler e mostrar; gravar só depois de
um ensaio e sempre conferindo o resultado**.

## Arquitetura

```mermaid
flowchart LR
    subgraph Canais["Canais de venda"]
        ML[Mercado Livre]
        SH[Shopee]
        TT[TikTok Shop]
        DF[Dafiti]
        AZ[Amazon]
        MG[Magalu]
        SN[SHEIN]
        ST[Sites próprios]
    end
    ERP[(ERP SoftUp<br/>notas e pedidos)]
    CAD[(Bling<br/>cadastro)]
    subgraph VPS["VPS Linux · 34 timers systemd"]
        CL[Clientes de API<br/>+ tokens centralizados]
        RB[Robôs<br/>estoque · preço · chat · devoluções · relatórios]
    end
    Canais <--> CL
    ERP <--> CL
    CAD <--> CL
    CL --> RB
    RB --> TG[Telegram<br/>alertas e resumos]
    RB --> EM[E-mail + Excel]
    RB --> GS[Google Sheets<br/>planilha do mês]
    RB --> WEB[Painéis web<br/>margem · chat · painel geral]
```

## Estudos de caso

| # | Projeto | O que resolve | Destaques técnicos |
|---|---|---|---|
| 01 | [Clientes de API dos marketplaces](projetos/01-clientes-api-marketplaces/) | Uma camada única para 8 marketplaces + ERP | OAuth2 + PKCE, assinatura HMAC-SHA256, tokens que giram centralizados numa máquina só |
| 02 | [Robôs na VPS](projetos/02-robos-na-vps/) | Os robôs dependiam de um notebook ligado | 34 timers systemd, ensaio em paralelo PC × VPS, implantação seletiva |
| 03 | [Precificação e margem por canal](projetos/03-precificacao-e-margem/) | Ninguém sabia quanto sobrava em cada venda | Taxa real de cada pedido, SQLite, painel com login, tabela única de preços com testes |
| 04 | [Alerta de estoque](projetos/04-alerta-de-estoque/) | Tamanho zerava num canal e ninguém via | Leitura de hora em hora de todos os canais, aviso só quando muda, resumo diário |
| 05 | [Atendimento multicanal](projetos/05-atendimento-multicanal/) | Mensagens de clientes espalhadas pelo painel de cada marketplace e prazo de resposta estourando | Painel estilo WhatsApp que responde direto no marketplace + vigia de prazo no Telegram |
| 06 | [Robô de devoluções](projetos/06-robo-de-devolucoes/) | Devoluções lançadas à mão, sem motivo confiável | XML da NF-e + motivo pela API de cada canal; automação da tela do ERP via Chrome DevTools Protocol |
| 07 | [Varredura semanal de anúncios](projetos/07-varredura-de-anuncios/) | Erros de cadastro e preço espalhados em 11 lojas | Corrige sozinha só o que é regra fechada e aponta o resto; Excel + e-mail |
| 08 | [Resumo diário e painel da operação](projetos/08-resumo-diario-e-painel/) | Saber como estava o dia exigia juntar dados de vários sistemas | Resumo no Telegram às 7h30, painel no celular, alerta de pedido sem nota fiscal |
| 09 | [Reposição do FULL (Mercado Livre)](projetos/09-reposicao-full-ml/) | O que mandar para o depósito do marketplace? | Demanda de 90 dias por modelo, grade completa e filtro de conversão |
| 10 | [Catálogo de atacado estático](projetos/10-catalogo-atacado-estatico/) | Deixar leve e rápido um catálogo que a equipe edita no Google Sites | Extração, imagens WebP responsivas, busca no cliente, publicação a cada 30 min |

Todas as ~60 automações, uma por linha: **[CATALOGO.md](CATALOGO.md)**.

O código compartilhado (clientes de API, tokens, planilha) fica em [`compartilhado/`](compartilhado/).

## Princípios que aparecem em todo o código

- **Só leitura primeiro.** Quase toda ferramenta nasce mostrando o problema. Gravar vem depois, com `--aplicar`.
- **Ensaio antes de gravar.** Todo robô que muda algo tem modo de simulação. Depois de gravar, ele relê o dado e
  confere.
- **O robô é dono do que escreve.** Cada robô tem a sua área na planilha. Célula com fórmula nunca é sobrescrita: vira
  aviso.
- **Avisar sem fazer barulho.** Alertas só quando algo muda, resumo em horário fixo e falha avisada no máximo uma vez
  por dia.
- **Uma regra, um lugar.** O preço de venda saiu de dois arquivos copiados para uma tabela única com testes. Os 44
  scripts que dependiam dela não precisaram mudar.
- **Volta rápida.** Na migração para a VPS, a tarefa antiga ficou desligada e não apagada.

## Stack

**Linguagens:** TypeScript (Bun), Python, Google Apps Script, SQL (SQLite), shell.
**Integrações:** APIs REST com OAuth2/PKCE e assinatura HMAC, Amazon SP-API, Telegram Bot API, Google Sheets/Drive,
Cloudinary, Chrome DevTools Protocol (automação de tela onde não há API).
**Infraestrutura:** VPS Linux, systemd (services + timers), SSH/SCP, painéis web próprios com login.

## Como foi feito

Desenvolvi com o **Claude Code**, programando com assistência de IA. Meu papel foi levantar cada problema com a
operação, definir as regras de negócio, validar os resultados em modo ensaio, decidir o que ia para produção e
acompanhar os robôs no dia a dia.

## Estrutura

```
compartilhado/        clientes de API dos canais, tokens, planilha
projetos/NN-nome/     um estudo de caso por pasta: README (pt), README.en (en) e src/
CATALOGO.md           todas as automações, uma por linha
```
