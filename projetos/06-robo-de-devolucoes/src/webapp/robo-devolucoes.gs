/**
 * ROBÔ DEVOLUÇÕES — Web App que grava na aba DEVOLUCAO TROCAS da planilha do mês.
 *
 * Quem chama: o robô (../robo.ts), todo dia às 10h, pelo cliente compartilhado/planilha.ts.
 * O robô lê as notas de devolução da SoftUp e o motivo na API de cada canal; este script só lê e grava
 * na planilha.
 *
 * Regras de escrita (decididas em 03/10/2026):
 *  - Linha nova só vai em linha VAZIA (todas as colunas que o robô escreve vazias), de cima para baixo.
 *  - Linha da equipe: só completa célula VAZIA, e só se o nº do pedido da linha ainda for o mesmo da leitura.
 *  - Colunas achadas pelo NOME do cabeçalho (o layout dessa aba já mudou: coluna "Data da venda" em 08/2026).
 *  - Nº do pedido gravado como TEXTO (o TikTok tem 18 dígitos; como número, perde os últimos).
 *
 * O Web App original também atende outros robôs (ADS e FULL do Mercado Livre, TikTok por loja, score dos
 * marketplaces, leitura da planilha de estoque). Aqui fica só a parte das devoluções.
 *
 * Propriedades do script: SEGREDO (obrigatória, a mesma do arquivo de credencial do robô)
 *                         EMAIL_AVISO (opcional; sem ela, o e-mail vai para o dono do script).
 */

// As pastas do Drive com as planilhas mensais (elas estão em DUAS).
var PASTAS_PLANILHAS = [
  'ID_DA_PASTA_1',
  'ID_DA_PASTA_2'
];
var SUFIXO_LEGADO = '26';
var TZ = 'America/Sao_Paulo';
var ABA_CAMINHO = 'DEVOLUÇÕES A CAMINHO';

var COLUNAS = {
  data: /^data\s*(da\s*)?devolu/i,
  dataVenda: /^data\s*da\s*venda/i,
  canal: /loja\s*\/?\s*marketplace/i,
  conta: /^cnpj/i,
  pedido: /^n\S{0,3}\s*(do\s*)?pedido/i,
  cliente: /nome\s*(do\s*)?cliente/i,
  qtd: /^qtd|^quantidade/i,
  sku: /c[óo]digo|sku/i,
  motivo: /^motivo/i,
  tipo: /troca.*devolu|devolu.*estorno/i,
  detalhes: /^detalhes/i,
  valorNF: /^valor\s*nf/i,
  devolucaoEmitida: /devolu\S*\s*emitida/i
};
// colunas que o robô escreve numa linha nova: a linha só é "vazia" se TODAS estiverem vazias
var COLUNAS_DO_ROBO = ['data', 'dataVenda', 'canal', 'conta', 'pedido', 'cliente', 'qtd', 'sku', 'motivo', 'tipo', 'detalhes', 'valorNF', 'devolucaoEmitida'];

// UMA formatação só (06/10/2026). Medido na planilha de outubro: 96% das células já eram Roboto 11,
// preto, centralizado; o resto era colagem de outros lugares (Arial, Inter, Calibri, Poppins, cinzas diferentes).
// A cada gravação, as linhas de dados (abaixo do cabeçalho, até a última coluna dele) voltam a esse padrão.
// Fundo NÃO muda (a equipe pode usar cor para marcar algo); cabeçalho e linhas de soma do topo também não.
var ESTILO = { fonte: 'Roboto', tamanho: 11, cor: '#000000' };

// ==========================================================================
// ENTRADA DO WEB APP
// ==========================================================================
function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    var segredo = PropertiesService.getScriptProperties().getProperty('SEGREDO');
    if (!segredo) return json_({ ok: false, erro: 'Propriedade SEGREDO não configurada no script.' });
    if (req.segredo !== segredo) return json_({ ok: false, erro: 'Segredo inválido.' });
    var acoes = { ler: ler_, gravar: gravar_, acaminho: aCaminho_, email: email_, padronizar: padronizar_, exportar: exportar_ };
    if (!acoes[req.acao]) return json_({ ok: false, erro: 'Ação desconhecida: ' + req.acao });
    var lock = LockService.getScriptLock();
    lock.waitLock(300000);
    try {
      // IDEMPOTÊNCIA (incidente de 03/10/2026): o Google às vezes devolve erro ao robô DEPOIS de o script ter
      // gravado, e o robô repete a chamada. Com o mesmo `id`, a repetição recebe a resposta guardada em vez de
      // executar de novo. Conferido DENTRO da trava: a repetição espera a 1ª chamada terminar.
      // Vale também para a leitura (06/10/2026): o Google às vezes perde a resposta no caminho de volta, e a
      // repetição recebe a leitura guardada em vez de abrir a planilha de novo.
      var cache = CacheService.getScriptCache();
      var chave = req.id ? 'resp:' + req.id : null;
      var guardada = chave ? lerGuardada_(cache, chave) : null;
      if (guardada) return ContentService.createTextOutput(guardada).setMimeType(ContentService.MimeType.JSON);
      var res = acoes[req.acao](req);
      res.ok = true;
      var texto = JSON.stringify(res);
      if (chave) guardar_(cache, chave, texto);
      return ContentService.createTextOutput(texto).setMimeType(ContentService.MimeType.JSON);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, erro: String((err && err.message) || err) });
  }
}

// O CacheService aceita até 100 KB por item: resposta maior vai em partes (45 mil caracteres cada, folga para
// acentos, que ocupam 2 bytes). Fica guardada por 6 h.
var PARTE_CACHE = 45000;
function guardar_(cache, chave, texto) {
  try {
    if (texto.length <= PARTE_CACHE) { cache.put(chave, texto, 21600); return; }
    var n = Math.ceil(texto.length / PARTE_CACHE), partes = {};
    for (var i = 0; i < n; i++) partes[chave + ':' + i] = texto.substr(i * PARTE_CACHE, PARTE_CACHE);
    partes[chave] = 'PARTES:' + n;
    cache.putAll(partes, 21600);
  } catch (e) {
    // sem cache a resposta ainda vai; só a repetição deixa de ser instantânea
  }
}
function lerGuardada_(cache, chave) {
  var v = cache.get(chave);
  if (!v) return null;
  var m = /^PARTES:(\d+)$/.exec(v);
  if (!m) return v;
  var chaves = [];
  for (var i = 0; i < +m[1]; i++) chaves.push(chave + ':' + i);
  var achadas = cache.getAll(chaves), texto = '';
  for (var j = 0; j < chaves.length; j++) {
    if (achadas[chaves[j]] === undefined || achadas[chaves[j]] === null) return null;   // parte expirou: executa de novo
    texto += achadas[chaves[j]];
  }
  return texto;
}

function doGet() {
  return ContentService.createTextOutput('Robô Devoluções: ativo.');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ==========================================================================
// AÇÕES
// ==========================================================================
/** { meses: ['2026-09','2026-10'] } → linhas de cada aba (só as que têm pedido ou SKU). */
function ler_(req) {
  return {
    meses: req.meses.map(function (mes) {
      var p = mes.split('-');
      var ss = acharPlanilhaDoMes_(+p[0], +p[1], true);
      if (!ss) return { mes: mes, existe: false, linhas: [], listaMotivos: [] };
      var aba = abaDevolucoes_(ss);
      var cab = cabecalho_(aba);
      var ultima = aba.getLastRow();
      var linhas = [];
      if (ultima > cab.linha) {
        var faixa = aba.getRange(cab.linha + 1, 1, ultima - cab.linha, aba.getLastColumn());
        var disp = corrigirPedidos_(faixa.getDisplayValues(), faixa.getValues(), cab.col.pedido);
        for (var i = 0; i < disp.length; i++) {
          var v = valorDe_(disp[i], cab);
          if (!v('pedido') && !v('sku')) continue;
          linhas.push({
            mes: mes, linha: cab.linha + 1 + i, pedido: v('pedido'), sku: v('sku'), dataVenda: v('dataVenda'),
            motivo: v('motivo'), detalhes: v('detalhes'), valorNF: v('valorNF'), devolucaoEmitida: v('devolucaoEmitida')
          });
        }
      }
      return { mes: mes, existe: true, linhas: linhas, listaMotivos: listaValidacao_(aba, cab.linha + 1, cab.col.motivo) };
    })
  };
}

/** { mes, novas: [{campos}], preencher: [{linha, pedido, campos}] } */
function gravar_(req) {
  var p = req.mes.split('-');
  var ss = acharPlanilhaDoMes_(+p[0], +p[1]);
  var aba = abaDevolucoes_(ss);
  var cab = cabecalho_(aba);
  var lista = listaValidacao_(aba, cab.linha + 1, cab.col.motivo);
  var avisos = [];

  // 1) completar células vazias de linhas da equipe
  var preenchidas = 0;
  (req.preencher || []).forEach(function (it) {
    var celPedido = aba.getRange(it.linha, cab.col.pedido);
    var agora = textoPedido_(celPedido.getValue(), celPedido.getDisplayValue());
    if (normPedido_(agora) !== normPedido_(it.pedido)) {
      avisos.push('Linha ' + it.linha + ' mudou desde a leitura (pedido "' + agora + '", esperado "' + it.pedido + '"): não completei.');
      return;
    }
    Object.keys(it.campos).forEach(function (k) {
      if (!cab.col[k]) return;
      var cel = aba.getRange(it.linha, cab.col[k]);
      if (String(cel.getDisplayValue()).trim() !== '') return;   // nunca sobrescreve
      cel.setValue(valorCelula_(k, it.campos[k], lista));
      formatar_(aba.getRange(it.linha, cab.col[k]), k);
      preenchidas++;
    });
  });

  // 2) linhas novas: só em linha vazia, de cima para baixo. Segunda trava contra repetição: nota de devolução
  //    que já tem a marca "[robô] NF dev <nº>" na aba não é gravada de novo.
  var naAba = notasDoRoboNaAba_(aba, cab);
  var repetidas = 0;
  var novas = (req.novas || []).filter(function (x) {
    var n = notaDaMarca_(x.campos.detalhes);
    if (n && naAba[n]) { repetidas++; return false; }
    return true;
  });
  if (repetidas) avisos.push(repetidas + ' linha(s) já estavam na aba com a marca do robô: não gravei de novo.');
  var destino = linhasVazias_(aba, cab, novas.length);
  var faixas = agruparConsecutivas_(destino);
  var feitas = 0;
  faixas.forEach(function (f) {
    var lote = novas.slice(feitas, feitas + f.qtd);
    feitas += f.qtd;
    if (cab.col.pedido) aba.getRange(f.inicio, cab.col.pedido, f.qtd, 1).setNumberFormat('@');
    COLUNAS_DO_ROBO.forEach(function (k) {
      if (!cab.col[k]) return;
      var valores = lote.map(function (x) { return [valorCelula_(k, x.campos[k], lista)]; });
      var faixa = aba.getRange(f.inicio, cab.col[k], f.qtd, 1);
      faixa.setValues(valores);
      formatar_(faixa, k);
    });
  });
  if (destino.length) estenderSoma_(aba, cab, destino[destino.length - 1], avisos);
  padronizarAba_(aba, cab);
  return { mes: req.mes, gravadas: novas.length, repetidas: repetidas, preenchidas: preenchidas, linhaInicial: destino.length ? destino[0] : 0, avisos: avisos };
}

/** { mes } → só aplica a formatação padrão (sem gravar nada). */
function padronizar_(req) {
  var p = req.mes.split('-');
  var aba = abaDevolucoes_(acharPlanilhaDoMes_(+p[0], +p[1]));
  var cab = cabecalho_(aba);
  return { mes: req.mes, linhas: padronizarAba_(aba, cab) };
}

/** Fonte, tamanho, cor e alinhamento únicos nas linhas de dados; a mesma lista suspensa na coluna Motivo inteira. */
function padronizarAba_(aba, cab) {
  var ini = cab.linha + 1, n = aba.getMaxRows() - cab.linha;
  if (n < 1) return 0;
  aba.getRange(ini, 1, n, cab.ultimaCol)
    .setFontFamily(ESTILO.fonte).setFontSize(ESTILO.tamanho).setFontColor(ESTILO.cor)
    .setFontWeight('normal').setFontStyle('normal').setFontLine('none')
    .setHorizontalAlignment('center').setVerticalAlignment('middle');
  if (cab.col.motivo) {
    // a regra que a maioria da coluna usa (a das etiquetas coloridas) vira a da coluna inteira; colar só a
    // validação, como o "Colar especial > só validação" da tela, preserva as cores das etiquetas
    var coluna = aba.getRange(ini, cab.col.motivo, n, 1);
    var regras = coluna.getDataValidations(), conta = {}, primeira = {};
    for (var i = 0; i < regras.length; i++) {
      var r = regras[i][0];
      if (!r) continue;
      var k = JSON.stringify(r.getCriteriaValues());
      conta[k] = (conta[k] || 0) + 1;
      if (primeira[k] === undefined) primeira[k] = i;
    }
    var melhor = Object.keys(conta).sort(function (a, b) { return conta[b] - conta[a]; })[0];
    if (melhor !== undefined && conta[melhor] < n) {
      aba.getRange(ini + primeira[melhor], cab.col.motivo).copyTo(coluna, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
    }
  }
  return n;
}

function notaDaMarca_(detalhes) {
  var m = String(detalhes || '').match(/\[rob[ôo]\] NF dev (\d+)/i);
  return m ? m[1] : null;
}

/** { "<nº da nota DEV>": true } para cada linha que o robô já gravou nessa aba. */
function notasDoRoboNaAba_(aba, cab) {
  var res = {};
  var ultima = aba.getLastRow();
  if (!cab.col.detalhes || ultima <= cab.linha) return res;
  aba.getRange(cab.linha + 1, cab.col.detalhes, ultima - cab.linha, 1).getDisplayValues().forEach(function (l) {
    var n = notaDaMarca_(l[0]);
    if (n) res[n] = true;
  });
  return res;
}

/** { mes, cabecalho: [...], linhas: [[...]] } → refaz a aba DEVOLUÇÕES A CAMINHO da planilha do mês. */
function aCaminho_(req) {
  var p = req.mes.split('-');
  var ss = acharPlanilhaDoMes_(+p[0], +p[1]);
  var aba = ss.getSheetByName(ABA_CAMINHO) || ss.insertSheet(ABA_CAMINHO);
  var cab = req.cabecalho;
  aba.clear();
  aba.getRange(1, 1).setValue('Devoluções abertas nos canais que ainda NÃO têm nota de devolução na SoftUp. ' +
    'Laranja = já chegou: emitir a nota. Atualizado pelo robô em ' + Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy HH:mm') +
    ' — não editar, a aba é refeita todo dia.');
  aba.getRange(1, 1).setFontWeight('bold');
  aba.getRange(2, 1, 1, cab.length).setValues([cab]).setFontWeight('bold').setBackground('#e8eaed');
  var linhas = req.linhas || [];
  if (linhas.length) {
    var colPedido = cab.indexOf('Nº pedido') + 1;
    if (colPedido) aba.getRange(3, colPedido, linhas.length, 1).setNumberFormat('@');
    aba.getRange(3, 1, linhas.length, cab.length).setValues(linhas.map(function (l) { return l.map(function (x) { return String(x); }); }));
    aba.getRange(3, 1, linhas.length, cab.length).setBackgrounds(linhas.map(function (l) {
      var cor = /^CHEGOU/.test(l[0]) ? '#fce8b2' : null;
      return cab.map(function () { return cor; });
    }));
  }
  aba.getRange(1, 1, aba.getMaxRows(), Math.max(cab.length, 1)).setFontFamily(ESTILO.fonte).setFontSize(ESTILO.tamanho);
  aba.setFrozenRows(2);
  return { linhas: linhas.length };
}

/** { assunto, corpo, anexos?: [{ nome, tipo, base64 }] } — anexo usado pelo relatório quinzenal de trocas. */
function email_(req) {
  // req.para (opcional, desde 10/11/2026): destinatário próprio de um robô (ex.: o relatório diário de vendas).
  // Sem ele, vale o EMAIL_AVISO de sempre.
  var para = req.para || PropertiesService.getScriptProperties().getProperty('EMAIL_AVISO') || Session.getEffectiveUser().getEmail();
  var anexos = (req.anexos || []).map(function (a) {
    return Utilities.newBlob(Utilities.base64Decode(a.base64), a.tipo || 'application/octet-stream', a.nome);
  });
  if (anexos.length) MailApp.sendEmail(para, req.assunto, req.corpo, { attachments: anexos });
  else MailApp.sendEmail(para, req.assunto, req.corpo);
  return { anexos: anexos.length, para: para };
}

/**
 * { mes } → a aba DEVOLUCAO TROCAS inteira como texto (o que aparece na tela), DA LINHA 1 até a última, com as
 * linhas vazias no lugar: o arquivo que o fechamento monta tem a mesma numeração da planilha (a aba "Faltou
 * preencher" do relatório aponta a linha para a equipe corrigir). O pedido vem com os dígitos inteiros.
 */
function exportar_(req) {
  var p = req.mes.split('-');
  var ss = acharPlanilhaDoMes_(+p[0], +p[1], true);
  if (!ss) return { mes: req.mes, existe: false, cabecalho: [], linhas: [] };
  var aba = abaDevolucoes_(ss);
  var cab = cabecalho_(aba);
  var faixa = aba.getRange(1, 1, Math.max(aba.getLastRow(), cab.linha), cab.ultimaCol);
  var grade = corrigirPedidos_(faixa.getDisplayValues(), faixa.getValues(), cab.col.pedido);
  return {
    mes: req.mes, existe: true, planilha: ss.getName(), linhaCabecalho: cab.linha, grade: grade,
    cabecalho: grade[cab.linha - 1], linhas: grade.slice(cab.linha)
  };
}

// ==========================================================================
// AUXILIARES
// ==========================================================================
function abaDevolucoes_(ss) {
  var abas = ss.getSheets().filter(function (s) {
    var n = semAcento_(s.getName());
    return n.indexOf('DEVOLU') >= 0 && n.indexOf('TROCA') >= 0;
  });
  if (abas.length !== 1) throw new Error('Esperava 1 aba DEVOLUCAO TROCAS em "' + ss.getName() + '", achei ' + abas.length + '.');
  return abas[0];
}

/** Linha do cabeçalho = a primeira (até a 10) que tem pedido, SKU e motivo. */
function cabecalho_(aba) {
  var topo = aba.getRange(1, 1, Math.min(10, aba.getLastRow() || 1), aba.getLastColumn() || 1).getDisplayValues();
  for (var r = 0; r < topo.length; r++) {
    var col = {};
    for (var c = 0; c < topo[r].length; c++) {
      var t = String(topo[r][c]).trim();
      if (!t) continue;
      for (var k in COLUNAS) if (!col[k] && COLUNAS[k].test(t)) { col[k] = c + 1; break; }
    }
    if (col.pedido && col.sku && col.motivo) {
      var ultimaCol = 0;
      for (var u = 0; u < topo[r].length; u++) if (String(topo[r][u]).trim()) ultimaCol = u + 1;
      return { linha: r + 1, col: col, ultimaCol: ultimaCol };
    }
  }
  throw new Error('Cabeçalho da aba "' + aba.getName() + '" não encontrado (procurei Nº PEDIDO, Código/SKU e Motivo nas 10 primeiras linhas).');
}

function valorDe_(linha, cab) {
  return function (k) { return cab.col[k] ? String(linha[cab.col[k] - 1]).trim() : ''; };
}

/**
 * Nº do pedido como texto, sem notação científica (06/10/2026: na 08.AGOSTO a equipe digitou pedidos do ML como
 * NÚMERO, e a tela mostra "2,00002E+15" — vários pedidos viravam o mesmo texto). Número inteiro vira seus dígitos.
 */
function textoPedido_(bruto, exibido) {
  if (typeof bruto === 'number' && isFinite(bruto) && Math.floor(bruto) === bruto) return BigInt(bruto).toString();
  return String(exibido);
}

/** Troca, na grade exibida, a coluna do pedido pelo texto certo (a partir dos valores brutos da mesma faixa). */
function corrigirPedidos_(exibidos, brutos, colPedido) {
  if (!colPedido) return exibidos;
  return exibidos.map(function (l, i) {
    var copia = l.slice();
    copia[colPedido - 1] = textoPedido_(brutos[i][colPedido - 1], l[colPedido - 1]);
    return copia;
  });
}

/** `qtd` números de linha vazios (todas as COLUNAS_DO_ROBO vazias), de cima para baixo. Cria linhas no fim se faltar. */
function linhasVazias_(aba, cab, qtd) {
  if (!qtd) return [];
  var ultima = Math.max(aba.getLastRow(), cab.linha);
  var res = [];
  if (ultima > cab.linha) {
    var disp = aba.getRange(cab.linha + 1, 1, ultima - cab.linha, aba.getLastColumn()).getDisplayValues();
    for (var i = 0; i < disp.length && res.length < qtd; i++) {
      var v = valorDe_(disp[i], cab);
      var vazia = COLUNAS_DO_ROBO.every(function (k) { return !cab.col[k] || v(k) === ''; });
      if (vazia) res.push(cab.linha + 1 + i);
    }
  }
  for (var n = ultima + 1; res.length < qtd; n++) res.push(n);
  var falta = res[res.length - 1] - aba.getMaxRows();
  if (falta > 0) aba.insertRowsAfter(aba.getMaxRows(), falta);
  return res;
}

function agruparConsecutivas_(linhas) {
  var faixas = [];
  linhas.forEach(function (l) {
    var f = faixas[faixas.length - 1];
    if (f && f.inicio + f.qtd === l) f.qtd++;
    else faixas.push({ inicio: l, qtd: 1 });
  });
  return faixas;
}

function valorCelula_(k, v, listaMotivos) {
  if (v === undefined || v === null || v === '') return '';
  if (k === 'data' || k === 'dataVenda') {
    var m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], 12) : String(v);   // meio-dia: nenhum fuso desloca o dia
  }
  if (k === 'qtd' || k === 'valorNF') return Number(v);
  if (k === 'pedido') return String(v);
  if (k === 'motivo') {
    var alvo = semAcento_(v);
    for (var i = 0; i < listaMotivos.length; i++) if (semAcento_(listaMotivos[i]) === alvo) return listaMotivos[i];
    return String(v);
  }
  return String(v);
}

function formatar_(faixa, k) {
  if (k === 'data' || k === 'dataVenda') faixa.setNumberFormat('dd/MM/yyyy');
  else if (k === 'valorNF') faixa.setNumberFormat('"R$" #,##0.00');
}

function listaValidacao_(aba, linha, col) {
  if (!col) return [];
  var regra = aba.getRange(linha, col).getDataValidation();
  if (!regra || regra.getCriteriaType() !== SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) return [];
  return regra.getCriteriaValues()[0] || [];
}

/** O "Soma NF" do topo é =SUM(P5:P490): se o robô passar da linha final, estende a faixa. */
function estenderSoma_(aba, cab, ultimaGravada, avisos) {
  if (!cab.col.valorNF || cab.linha < 2) return;
  var faixa = aba.getRange(1, cab.col.valorNF, cab.linha - 1, 1);
  var formulas = faixa.getFormulas();
  for (var r = 0; r < formulas.length; r++) {
    var m = String(formulas[r][0]).match(/^=SUM\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/i);
    if (!m || +m[4] >= ultimaGravada) continue;
    var nova = '=SUM(' + m[1] + m[2] + ':' + m[3] + (ultimaGravada + 200) + ')';
    aba.getRange(r + 1, cab.col.valorNF).setFormula(nova);
    avisos.push('A soma da NF (' + String(formulas[r][0]) + ') não alcançava a linha ' + ultimaGravada + ': estendida para ' + nova + '.');
  }
}

function normPedido_(s) {
  return String(s === undefined || s === null ? '' : s).replace(/[\s.'"\-\/]/g, '').replace(/^0+(?=\d)/, '').toUpperCase();
}

function semAcento_(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
}

// ==========================================================================
// LOCALIZAR A PLANILHA DO MÊS ("MM.MÊS-AA" numa das pastas acima; a mesma regra do coletor de vendas)
// ==========================================================================
function acharPlanilhaDoMes_(ano, mes, opcional) {
  var prefixo = ('0' + mes).slice(-2) + '.';
  var aa = ('0' + (ano % 100)).slice(-2);
  var porId = {};
  PASTAS_PLANILHAS.forEach(function (idPasta) {
    var arquivos = DriveApp.getFolderById(idPasta).getFiles();
    while (arquivos.hasNext()) {
      var f = arquivos.next();
      var alvo = f.getTargetId();
      if (f.getMimeType() !== MimeType.GOOGLE_SHEETS && !alvo) continue;
      var nome = f.getName().replace(/\s+/g, '');
      if (nome.indexOf(prefixo) !== 0) continue;
      var m = nome.match(/-(\d{2})$/);
      if ((m ? m[1] : SUFIXO_LEGADO) !== aa) continue;
      porId[alvo || f.getId()] = f.getName();
    }
  });
  var ids = Object.keys(porId);
  if (ids.length > 1) {
    throw new Error('Mais de uma planilha do mês ' + prefixo + aa + ': ' +
      ids.map(function (id) { return '"' + porId[id] + '"'; }).join(', ') + '.');
  }
  if (ids.length === 1) return SpreadsheetApp.openById(ids[0]);
  if (opcional) return null;
  throw new Error('Planilha do mês ' + prefixo + aa + ' não encontrada.');
}

// ==========================================================================
// PARA RODAR PELO EDITOR (autoriza o script e confere a aba antes de implantar)
// ==========================================================================
function testarAcesso() {
  var hoje = new Date();
  var ano = +Utilities.formatDate(hoje, TZ, 'yyyy'), mes = +Utilities.formatDate(hoje, TZ, 'MM');
  var ss = acharPlanilhaDoMes_(ano, mes);
  var aba = abaDevolucoes_(ss);
  var cab = cabecalho_(aba);
  var letras = Object.keys(cab.col).map(function (k) { return k + '=' + String.fromCharCode(64 + cab.col[k]); }).join(', ');
  Logger.log('Planilha: ' + ss.getName() + ' | aba: ' + aba.getName() + ' | cabeçalho na linha ' + cab.linha);
  Logger.log('Colunas: ' + letras);
  Logger.log('Motivos da lista: ' + listaValidacao_(aba, cab.linha + 1, cab.col.motivo).join(' | '));
  Logger.log('SEGREDO configurado: ' + (PropertiesService.getScriptProperties().getProperty('SEGREDO') ? 'sim' : 'NÃO'));
}
