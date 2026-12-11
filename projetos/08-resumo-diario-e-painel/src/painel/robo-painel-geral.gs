/**
 * Robô Painel Geral — Web App próprio (cada robô novo ganha um Web App com o nome dele).
 *
 * Recebe do robô painel/montar.ts --enviar (que a VPS roda todo dia às 7h40) o retrato do dia: vendas e meta,
 * margem, a receber, estoque, atendimento, notas das lojas e lives. Grava num arquivo de texto do Drive, e a tela
 * "Painel Geral" lê esse arquivo ao abrir. Não mexe em planilha nenhuma e não lê nada: só regrava aquele arquivo.
 *
 * COMO IMPLANTAR (uma vez, com a conta Google da empresa):
 *  1. script.google.com → Novo projeto → nome "Robô Painel Geral" → apagar o que vier e colar este arquivo inteiro.
 *  2. Engrenagem (Configurações do projeto) → Propriedades do script → adicionar SEGREDO = a senha gerada para o robô
 *     (a mesma da variável WEBAPP_SEGREDO no servidor; nunca vai para o código).
 *  3. No editor, escolher a função `autorizar` e clicar em Executar; aceitar a permissão do Drive. O registro tem de
 *     mostrar o nome do arquivo e "SEGREDO configurado: sim".
 *  4. Implantar → Nova implantação → tipo App da Web → Executar como: Eu → Quem pode acessar: Qualquer pessoa → Implantar.
 *  5. Copiar a URL do App da Web (termina em /exec): ela vai para a variável WEBAPP_URL do servidor.
 *
 * Depois de mudar este arquivo: Implantar → Gerenciar implantações → lápis → Versão: Nova versão → Implantar
 * (a URL continua a mesma).
 */

// arquivo "Painel Geral - dados da tela (robô).txt", no Drive da conta da empresa (criado em 01/12/2026)
var ARQUIVO_ID = 'ID_DO_ARQUIVO';

function doGet() {
  return json_({ ok: true, robo: 'Robô Painel Geral: ativo.' });
}

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    var segredo = PropertiesService.getScriptProperties().getProperty('SEGREDO');
    if (!segredo) return json_({ ok: false, erro: 'Propriedade SEGREDO não configurada no script.' });
    if (req.segredo !== segredo) return json_({ ok: false, erro: 'Segredo inválido.' });
    if (req.acao !== 'gravar') return json_({ ok: false, erro: 'Ação desconhecida: ' + req.acao });

    var r = req.retrato;
    // retrato vazio ou torto não substitui o que a tela já mostra
    if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(r.lido) || !r.conferencia || !Array.isArray(r.conferencia.blocos) || !r.conferencia.blocos.length) {
      return json_({ ok: false, erro: 'Retrato incompleto: esperava lido (AAAA-MM-DD) e conferencia.blocos com pelo menos um bloco.' });
    }
    var texto = JSON.stringify(r);
    // a tela tira toda barra invertida antes de ler (o conector do Drive acrescenta barras): o texto não pode ter nenhuma
    if (texto.indexOf('\\') !== -1) return json_({ ok: false, erro: 'O retrato tem barra invertida ou aspas dentro de um texto: a tela não conseguiria ler.' });
    var arquivo = DriveApp.getFileById(ARQUIVO_ID);
    arquivo.setContent(texto);
    return json_({ ok: true, arquivo: arquivo.getName(), bytes: texto.length, lido: r.lido, blocos: r.conferencia.blocos.length });
  } catch (erro) {
    return json_({ ok: false, erro: String(erro && erro.message ? erro.message : erro) });
  }
}

/** Rodar uma vez no editor: pede a permissão do Drive e confere a configuração. Não grava nada. */
function autorizar() {
  Logger.log('Arquivo: ' + DriveApp.getFileById(ARQUIVO_ID).getName());
  Logger.log('SEGREDO configurado: ' + (PropertiesService.getScriptProperties().getProperty('SEGREDO') ? 'sim' : 'NÃO'));
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
