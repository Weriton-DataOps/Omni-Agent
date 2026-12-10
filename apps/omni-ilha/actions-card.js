'use strict';

// O card Actions da ilha: as contas e as linhas, sem DOM — o renderer só desenha o que este módulo decide.
// Lote 5 do Oracle (10/12): o resumo passou a trazer `hoje` (o que mexeu: execução, ponto quebrado, entrega
// vencida), `acumulado` (a fila de decisão sem data) e `fora` (o que não cabe nas linhas do card), e
// `pedidos` com 5 linhas em vez de 3. O card dizia "PRA VOCÊ 102", que é o depósito inteiro — 97 daqueles
// 104 eram vereditos, testes e itens propostos sem data nenhuma, e o número grande não era tarefa de hoje.
// Roda no Node (a suíte) e no renderer, que o carrega por <script> antes do renderer.js (window.actionsCard).
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.actionsCard = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  const LINHAS = 5;
  const ROTULO_PEDIDO = { veredito: 'veredito', teste: 'olhar', entrega: 'venceu', 'item-proposto': 'item', conserto: 'conserto' };
  // Os estados que ANDAM sozinhos: ponto verde e quieto. Todo o resto pisca em âmbar, inclusive um estado
  // que a ilha ainda não conhece — num card de olhada rápida, o desconhecido tem de chamar, não passar
  // batido. "esperando sessão" anda: a execução está na fila e não pede nada dele (lote 5, item 2).
  const ANDAM = ['andando', 'enviada', 'na fila', 'esperando sessão'];

  const numero = (valor) => (valor === null || valor === undefined || valor === '' || !Number.isFinite(Number(valor)) ? null : Number(valor));
  const texto = (valor) => String(valor === null || valor === undefined ? '' : valor);

  // A execução da caixa do Rick traz o estado na frente do texto ("andando: peguei"), e o ROTULO_PEDIDO não
  // conhece `execucao-rick`: a linha ficava sem rótulo nenhum e o estado só aparecia no title. É o estado que
  // diz se a tarefa anda ou espera alguém — vai para a tela.
  function estadoDaLinha(pedido) {
    if (!pedido || pedido.tipo !== 'execucao-rick') return '';
    const corte = texto(pedido.texto).indexOf(':');
    return corte > 0 ? texto(pedido.texto).slice(0, corte).trim() : '';
  }

  function linhaDoCard(pedido) {
    const p = pedido || {};
    const estado = estadoDaLinha(p);
    const anda = ANDAM.indexOf(estado) >= 0;
    return {
      nome: texto(p.titulo),
      rotulo: estado || ROTULO_PEDIDO[p.tipo] || '',
      texto: texto(p.texto),
      pulsa: !anda,
      tom: anda ? 'st-andamento' : 'st-espera',
    };
  }

  // O que o card mostra enquanto há decisão esperando. Oracle antigo, sem as contas novas, continua como
  // antes: o número grande é o total de pedidos, sem o pequeno ao lado e sem o "+N".
  function vistaDeDecisao(resumo) {
    const r = resumo || {};
    const hoje = numero(r.hoje);
    const acumulado = numero(r.acumulado);
    const fora = numero(r.fora);
    const pedidos = Array.isArray(r.pedidos) ? r.pedidos : [];
    return {
      numero: String(hoje === null ? numero(r.praVoce) || 0 : hoje),
      rotulo: 'PRA VOCÊ',
      acumulado: acumulado > 0 ? '+' + acumulado : '',
      mais: fora > 0 ? '+' + fora + ' no painel' : '',
      linhas: pedidos.slice(0, LINHAS).map(linhaDoCard),
    };
  }

  return { LINHAS, ROTULO_PEDIDO, ANDAM, estadoDaLinha, linhaDoCard, vistaDeDecisao };
});
