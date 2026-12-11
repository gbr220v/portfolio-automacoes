# Catálogo de automações

Todas as automações da operação, uma por linha. As que têm estudo de caso completo apontam para a pasta delas.
As outras estão descritas aqui e não vieram para o repositório.

🇺🇸 [English version](CATALOG.en.md)

Legenda de onde roda: **VPS** = robô agendado no servidor · **PC** = ferramenta que eu rodo quando preciso ·
**GAS** = Google Apps Script · **Web** = painel ou programa com interface.

## Integração e infraestrutura

| Automação | O que faz | Onde |
|---|---|---|
| [Clientes de API dos marketplaces](projetos/01-clientes-api-marketplaces/) | Autenticação, assinatura e chamadas de 8 marketplaces e do ERP num formato só | base de tudo |
| [Robôs na VPS](projetos/02-robos-na-vps/) | Leva os robôs para um servidor Linux com timers systemd e manda só o código necessário | VPS |
| Tokens centralizados | A VPS é a dona dos tokens que giram: as máquinas puxam antes de usar e devolvem depois de renovar | VPS |
| Renovação de tokens | Renova sozinha o acesso da Shopee e do TikTok antes de vencer | VPS |
| Coletor central de vendas | Preenche a planilha mensal de vendas por canal a partir do ERP | GAS |
| Canal novo sem coluna | Avisa quando surge no ERP um canal sem coluna na planilha (venda que sumiria do faturamento) | GAS |
| Abrir lojas | Ao ligar o PC, abre o painel de vendedor de cada empresa no perfil certo do Chrome | PC |
| PC novo | Pacote que restaura num computador novo o ambiente de trabalho: conectores, memória e configurações | PC |

## Preço e promoções

| Automação | O que faz | Onde |
|---|---|---|
| [Precificação e margem por canal](projetos/03-precificacao-e-margem/) | Venda líquida e margem de cada pedido, com a taxa real cobrada pelo canal, num painel com login | VPS + Web |
| Tabela única de preços | Regra do preço final de todos os canais num arquivo só, com histórico e testes | base |
| Mapa de promoções | Lê todos os anúncios ativos e mostra, variação por variação, o preço que o cliente vê e se bate com a regra | PC |
| Virada de preços | No dia em que a regra muda, troca o preço em todos os canais com API | VPS |
| Promoções do Mercado Livre | Cria a campanha própria do mês, entra nas campanhas do marketplace e alinha o preço de quem já está em promoção | PC |
| Promoções da Shopee, TikTok e Magalu | Aplica a promoção da loja com o preço da regra; no TikTok, espera o anúncio novo ser aprovado para aplicar | PC |
| Campanhas da Dafiti | Decide o preço de cada produto elegível e preenche a planilha da campanha | PC |
| Prejuízo na SHEIN | Mede cada venda feita abaixo da regra, monta o pacote de prova e corrige vitrine e preço | PC + VPS |
| Troca de preços dos sites | Calcula o preço novo de cada produto dos sites, incluindo kits, para aprovação antes de gravar | PC |

## Catálogo e cadastro

| Automação | O que faz | Onde |
|---|---|---|
| Programa de cadastro | Servidor local com interface no navegador, empacotado num `.exe` com Bun, que gera a planilha de cadastro do produto | Web |
| Cadastro direto pela API | Cria o produto no Mercado Livre, Shopee, TikTok, Magalu, SHEIN e Amazon a partir do cadastro central, sem exportar planilha | PC |
| Clonar campeão | Copia para a outra conta do Mercado Livre o anúncio que mais vende de um produto | PC |
| Acrescentar e remover cor | Põe uma cor nova num anúncio que já existe ou tira a cor que saiu de produção, em todos os canais | PC |
| Zerar nos canais | Acha um produto ou fornecedor em todas as contas, em qualquer status, zera o estoque e relê para conferir | PC |
| Cobertura de cadastro | Responde "todo produto está anunciado em todas as lojas?" cruzando 15 contas com a planilha de estoque | PC |
| Catálogo mestre do ERP | Cruza o SKU de todo anúncio com o catálogo central do ERP e cria ou renomeia o que falta, para a venda entrar sem erro | VPS + PC |
| SKUs dos sites | Padroniza o SKU dos produtos dos sites no formato do ERP | PC |
| Guias de tamanho | Confere as tabelas de medidas dos anúncios do Mercado Livre contra a fonte oficial e corrige | PC |
| Correção de fotos em lote | Compara as fotos de cada anúncio com o cadastro central pela imagem e troca as erradas (175 anúncios numa rodada) | PC |
| Imagens ambientadas | Gera com IA fotos de produto em cenário a partir das fotos de fundo branco | PC |
| Linhas de fornecedores | Monta o cadastro de uma linha de fornecedor a partir dos anúncios que já vendem, sobe as fotos e cria nos canais | PC |
| Novos modelos | Analisa os campeões de venda por tipo de calçado para sugerir a próxima coleção | PC |
| Cadastro na Amazon | Gera o arquivo de cadastro da Amazon e, depois, cria pela Listings API e espera cada variação ficar comprável | PC |

## Vendas, relatórios e monitoramento

| Automação | O que faz | Onde |
|---|---|---|
| [Resumo diário e painel da operação](projetos/08-resumo-diario-e-painel/) | Resumo do dono no Telegram, painel no celular e alerta de pedido pago sem nota fiscal | VPS |
| [Varredura semanal de anúncios](projetos/07-varredura-de-anuncios/) | Toda segunda passa por todos os anúncios, corrige o que é regra fechada e manda o resto em Excel | VPS |
| [Reposição do FULL](projetos/09-reposicao-full-ml/) | Vendas FULL na planilha todo dia e sugestão do que enviar ao depósito do Mercado Livre | VPS + PC |
| Resumo do analista | Cartão diário com as conferências de 24 lojas que os robôs já fizeram; o analista só olha o que vier em vermelho | VPS |
| Relatório diário de vendas | PDF por referência, cor e numeração, por e-mail | VPS |
| Relatório semanal de vendas | Excel de segunda-feira com resumo geral, por referência e por cor | VPS |
| Sentinela da meta | Acompanha a meta do mês com projeção e o que falta por dia | VPS |
| Raio-X de vendas | Põe cada produto do Mercado Livre numa caixa ("vende bem", "converte, mas falta visita"…) com o motivo e o que fazer | PC |
| Notas das lojas | Lê a reputação de 8 lojas pela API e avisa só quando muda; prazo de proteção com contagem regressiva | VPS |
| Experiência de compra | Relatório mensal dos anúncios do Mercado Livre com experiência ruim, com o histórico de cada um | VPS |
| A receber | Quanto cada canal ainda vai pagar, numa tela só | VPS |
| ADS do Mercado Livre | Gasto e vendas por anúncio patrocinado direto na planilha, todo dia | VPS |
| Saldo de ADS da Dafiti | Controle do saldo pré-pago de anúncios na planilha | GAS |
| TikTok por loja | Vendas do TikTok separadas por loja na planilha do mês | VPS |
| Comissão das lives | Planilha de comissão das lives do TikTok que se atualiza sozinha | VPS + GAS |
| Conferência de anúncios | Planilha de conferência de anúncios em 5 pilares, com pré-conferência automática do Mercado Livre | GAS |

## Estoque, pedidos e notas

| Automação | O que faz | Onde |
|---|---|---|
| [Alerta de estoque](projetos/04-alerta-de-estoque/) | Avisa no Telegram quando um tamanho zera ou está acabando em qualquer canal | VPS |
| Planilha zerou | Avisa quando um tamanho zera na planilha de estoque | VPS |
| Pedidos dos sites | Avisa o atendimento quando um pedido fica 30 min aguardando pagamento ou é cancelado | VPS |
| NF-e da Amazon | Emite a nota dos pedidos da Amazon pelo ERP, pela API e, onde ela não alcança, pela tela | PC |
| Atraso no envio | Avisa pedido da Amazon perto de estourar o prazo de envio | VPS |
| Pedido sem SKU | Avisa na hora quando um pedido do parceiro de dropshipping entra no ERP sem o SKU do modelo | VPS |
| Venda sem variação | Acha e corrige venda do TikTok que entra no ERP sem o tamanho e a cor | PC |
| Acerto com o parceiro | Monta o acerto quinzenal das vendas de dropshipping em Excel | PC |

## Atendimento

| Automação | O que faz | Onde |
|---|---|---|
| [Atendimento multicanal](projetos/05-atendimento-multicanal/) | Painel estilo WhatsApp que responde direto no marketplace + vigia de prazo de resposta no Telegram | VPS + Web |
| [Robô de devoluções](projetos/06-robo-de-devolucoes/) | Lança cada devolução com o motivo vindo do canal e emite a nota de devolução pela tela do ERP | VPS + PC |
| Chat da Amazon | A API não entrega as mensagens: um Apps Script lê e responde pelo e-mail que a Amazon usa | GAS |
| Chat do TikTok | A API não libera o chat para lojas pequenas: lê só a lista de conversas pela tela, uma vez por hora, sem abrir nenhuma | PC |

## Sites

| Automação | O que faz | Onde |
|---|---|---|
| [Catálogo de atacado estático](projetos/10-catalogo-atacado-estatico/) | Espelha um catálogo do Google Sites num site estático rápido, a cada 30 min | VPS |
| Auditoria de SEO | Diagnóstico técnico dos dois sites: checkout, imagens, cache e acesso de robôs de IA na CDN | PC |
