'use strict';
// A aba "Conversas" da janela do Actions (lote 10) — própria do Oráculo, não cópia da ilha.
//
// À esquerda a LISTA: a conversa dos agentes em cima, as demandas da caixa embaixo, cada linha com
// título, quem pediu, para quem, há quanto tempo e o que está sendo feito agora. À direita o FIO do
// canal aberto: as falas em balões, com nome e cor por agente, e, entre elas, o que a execução foi
// fazendo. Só leitura — responder, mandar de novo e "já olhei" continuam onde sempre estiveram.
//
// Regras desta tela:
//  1. ela NUNCA fala com o GitHub: tudo vem de window.actions.conversas() (o banco, pela API);
//  2. ela NUNCA calcula situação: a frase vem pronta do servidor (função pura, com teste);
//  3. todo texto de fora passa por esc() — o comentário é dado, nunca HTML;
//  4. atualiza sozinha sem perder rolagem nem piscar: só repinta quando o conteúdo mudou de verdade.
(function () {
  const TRATO = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (t) => String(t === null || t === undefined ? '' : t).replace(/[&<>"']/g, (c) => TRATO[c]);

  const ROTULO = {
    'espera-voce': 'esperando você',
    andando: 'em andamento',
    'espera-agente': 'esperando um agente',
    concluida: 'concluídas',
  };
  const ORDEM = ['espera-voce', 'andando', 'espera-agente', 'concluida'];
  const COR = { Omni: 'omni', Rick: 'rick', Trama: 'trama' };

  const hora = (ms) => {
    const d = new Date(Number(ms) || 0);
    if (!Number.isFinite(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  // o modelo que a tela desenha: os canais agrupados na ordem do painel, concluídas recolhidas
  function modelo(dados) {
    const canais = (dados && dados.canais) || [];
    const grupos = ORDEM
      .map((chave) => ({ chave, rotulo: ROTULO[chave], recolhido: chave === 'concluida', canais: canais.filter((c) => c.grupo === chave) }))
      .filter((g) => g.canais.length);
    return { esperandoVoce: Number((dados && dados.esperandoVoce) || 0), grupos, canais };
  }

  function balao(i) {
    const quem = esc(i.autor);
    const cor = COR[i.autor] || 'sem';
    const para = i.paraQuem ? `<span class="para">para ${esc(i.paraQuem)}</span>` : '<span class="para aviso">aviso</span>';
    const marcas = `${i.editado ? '<span class="marca">editada</span>' : ''}${i.apagado ? '<span class="marca sumiu">apagada no GitHub</span>' : ''}`;
    const frase = i.frase ? `<div class="frase f-${esc(i.espera === 'weriton' ? 'voce' : i.espera || 'fim')}">${esc(i.frase)}</div>` : '';
    return `<div class="balao c-${cor}">
      <div class="quem"><b>${quem}</b>${para}<time>${hora(i.em)}</time>${marcas}</div>
      <p>${esc(i.texto)}</p>${frase}</div>`;
  }

  function evento(i) {
    const abre = i.detalhe && i.detalhe !== i.texto ? ` data-detalhe="${esc(i.detalhe)}"` : '';
    return `<div class="passo p-${esc(String(i.estado || '').replace(/\s/g, '-'))}"${abre}>
      <time>${hora(i.em)}</time><span>${esc(i.texto)}</span>${abre ? '<em class="mais">detalhe</em>' : ''}</div>`;
  }

  function cartao(c, aberto) {
    const n = Number(c.issue);
    return `<div class="fala-cartao${n === aberto ? ' ativo' : ''}" data-issue="${n}">
      <b>${c.tipo === 'conversa' ? '<span class="selo">conversa</span>' : ''}${esc(c.titulo)}</b>
      <div class="meta"><span>${esc(c.quemPediu)} → ${esc(c.paraQuem)}</span><span>${esc(c.desde)}</span><span class="num">#${n}</span></div>
      <p class="agora">${esc(c.agora)}</p></div>`;
  }

  function fio(c, aberto) {
    const n = Number(c.issue);
    const itens = (c.linha || []).map((i) => (i.tipo === 'mensagem' ? balao(i) : evento(i))).join('');
    return `<section class="fio" data-fio="${n}"${n === aberto ? '' : ' hidden'}>
      <header><b>${esc(c.titulo)}</b><span>${esc(c.quemPediu)} → ${esc(c.paraQuem)} · ${esc(c.desde)}</span></header>
      ${itens || '<div class="vazio">nada dito por aqui ainda.</div>'}</section>`;
  }

  // qual canal abre sozinho: a conversa dos agentes, que é o que ele quer ver; senão o primeiro da lista
  const padrao = (canais) => (canais.find((c) => c.tipo === 'conversa') || canais[0] || {}).issue || 0;

  function html(dados, aberto) {
    const m = modelo(dados);
    const alvo = Number(aberto) || padrao(m.canais);
    if (!m.canais.length) {
      return `${ESTILO}<div class="conversas"><nav class="falas"><div class="vazio">nenhuma conversa por enquanto.</div></nav><div class="fios"></div></div>`;
    }
    const lista = m.grupos.map((g) => `<div class="secao${g.chave === 'espera-voce' ? ' quente' : ''}">${esc(g.rotulo)}<span class="n">${g.canais.length}</span></div>
      ${g.canais.map((c) => cartao(c, alvo)).join('')}`).join('');
    return `${ESTILO}<div class="conversas">
      <nav class="falas">${lista}</nav>
      <div class="fios">${m.canais.map((c) => fio(c, alvo)).join('')}
        <button class="nova" id="conversas-nova" hidden>mensagem nova ↓</button></div>
    </div>`;
  }

  // O estilo mora aqui, com a aba: a janela do Actions é cópia literal da ilha, e quanto menos ela
  // diverge, mais barato é trazer a próxima versão de lá.
  const ESTILO = `<style>
  .conversas { display: grid; grid-template-columns: minmax(300px, 400px) 1fr; height: 100%; min-height: 0; }
  .conversas .falas { overflow-y: auto; padding: 12px; border-right: 1px solid var(--fio); display: flex; flex-direction: column; gap: 6px; }
  .conversas .secao .n { background: var(--laranja); color: #1b1206; font-weight: 700; border-radius: 9px; padding: 0 6px; font-size: 11px; }
  .conversas .secao { margin: 8px 2px 0; font-size: 10.5px; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; color: var(--tinta-3); display: flex; gap: 8px; align-items: center; }
  .conversas .secao .n { background: var(--vidro-luz); color: var(--tinta-2); }
  .conversas .secao.quente { color: var(--laranja); }
  .fala-cartao { padding: 9px 12px; border-radius: 10px; cursor: pointer; background: linear-gradient(180deg, var(--vidro-luz), var(--vidro)); box-shadow: inset 0 1px 0 var(--fio-luz), inset 0 0 0 1px var(--fio); }
  .fala-cartao:hover { background: linear-gradient(180deg, rgba(255,255,255,.11), rgba(255,255,255,.05)); }
  .fala-cartao.ativo { box-shadow: inset 0 1px 0 var(--fio-luz), inset 0 0 0 1px rgba(143,184,246,.45); }
  .fala-cartao b { display: block; font-weight: 600; font-size: 12.5px; line-height: 1.35; }
  .fala-cartao .selo { font-size: 9.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: #10131a; background: var(--azul); border-radius: 5px; padding: 0 5px; margin-right: 6px; vertical-align: 1px; }
  .fala-cartao .meta { color: var(--tinta-3); font-size: 11px; display: flex; gap: 10px; margin-top: 4px; flex-wrap: wrap; }
  .fala-cartao .meta .num { font: 10.5px Consolas, monospace; margin-left: auto; }
  .fala-cartao .agora { margin: 4px 0 0; color: var(--tinta-2); font-size: 12px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .conversas .fios { position: relative; overflow-y: auto; padding: 18px 26px 40px; }
  .fio > header { position: sticky; top: -18px; background: linear-gradient(180deg, var(--fundo) 70%, transparent); padding: 4px 0 10px; display: flex; gap: 10px; align-items: baseline; }
  .fio > header b { font-size: 14px; } .fio > header span { color: var(--tinta-3); font-size: 11.5px; }
  .balao { max-width: 760px; margin: 0 0 10px; padding: 9px 13px; border-radius: 12px; background: var(--vidro); box-shadow: inset 0 0 0 1px var(--fio); border-left: 3px solid var(--tinta-3); }
  .balao.c-omni { border-left-color: var(--verde); margin-left: 56px; }
  .balao.c-rick { border-left-color: var(--azul); }
  .balao.c-trama { border-left-color: var(--laranja); }
  .balao .quem { display: flex; gap: 8px; align-items: baseline; font-size: 11.5px; color: var(--tinta-3); }
  .balao .quem b { font-size: 12.5px; color: var(--tinta); }
  .balao .quem .para { color: var(--tinta-2); } .balao .quem .para.aviso { font-style: italic; }
  .balao .quem time { font: 10.5px Consolas, monospace; margin-left: auto; }
  .balao .quem .marca { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: var(--tinta-3); }
  .balao .quem .marca.sumiu { color: var(--vermelho); }
  .balao p { margin: 5px 0 0; white-space: pre-wrap; font-size: 12.5px; }
  .balao .frase { margin-top: 6px; font-size: 11.5px; color: var(--tinta-2); }
  .balao .frase.f-voce { color: var(--laranja); } .balao .frase.f-Omni { color: var(--verde); } .balao .frase.f-fim { color: var(--tinta-3); }
  .passo { display: flex; gap: 10px; align-items: baseline; margin: 0 0 8px 20px; font-size: 11.5px; color: var(--tinta-2); }
  .passo time { font: 10.5px Consolas, monospace; color: var(--tinta-3); }
  .passo[data-detalhe] { cursor: pointer; }
  .passo .mais { font-size: 10.5px; color: var(--tinta-3); font-style: normal; }
  .passo.p-falhou, .passo.p-bloqueada, .passo.p-sem-sessão { color: var(--laranja); }
  .passo.p-concluida { color: var(--verde); }
  .passo .detalhe { color: var(--tinta-2); font-size: 11.5px; }
  .conversas .vazio { color: var(--tinta-3); font-size: 12px; padding: 6px 4px; }
  .conversas .nova { position: sticky; bottom: 8px; left: 50%; border: 0; border-radius: 12px; padding: 5px 12px; font-size: 11.5px; cursor: pointer; color: #10131a; background: var(--azul); font-weight: 600; }
  </style>`;

  // ── a janela ───────────────────────────────────────────────────────────────────────────────────────
  function iniciar() {
    const tela = document.getElementById('tela-conversas');
    const botao = document.getElementById('aba-conversas');
    if (!tela || !botao) return;
    const filtros = document.getElementById('filtros');
    const busca = document.getElementById('busca');
    let dados = { ok: true, esperandoVoce: 0, canais: [] };
    let aberto = 0;
    let pintado = '';
    let minha = false;

    // o contador vive na ABA, como o de Ideias e o de Execuções, e conta só o que espera ELE
    function rotular() {
      botao.innerHTML = `Conversas${dados.esperandoVoce ? `<span class="n">${dados.esperandoVoce}</span>` : ''}`;
    }
    // os filtros do topo são dos pontos; nesta aba eles não filtram nada, então saem do caminho
    function mostrar(ehMinha) {
      minha = ehMinha;
      botao.classList.toggle('ativa', minha);
      tela.hidden = !minha;
      if (filtros) filtros.style.display = minha ? 'none' : '';
      if (busca) busca.style.display = minha ? 'none' : '';
      if (minha) { pintar(true); carregar(); }
    }

    const fioDe = (n) => tela.querySelector(`[data-fio="${n}"]`);
    const rolo = () => tela.querySelector('.fios');
    const noFim = () => { const r = rolo(); return !r || r.scrollTop + r.clientHeight >= r.scrollHeight - 24; };

    function pintar(forcar) {
      const corpo = html(dados, aberto);
      if (!forcar && corpo === pintado) return;             // nada mudou: não toca no DOM, não pisca
      const r = rolo();
      const colado = noFim();
      const antes = r ? r.scrollTop : 0;
      const lista = tela.querySelector('.falas');
      const listaAntes = lista ? lista.scrollTop : 0;
      const cresceu = pintado && contar(corpo) > contar(pintado);
      pintado = corpo;
      tela.innerHTML = corpo;
      const novo = rolo();
      if (novo) novo.scrollTop = colado ? novo.scrollHeight : antes;
      const nl = tela.querySelector('.falas');
      if (nl) nl.scrollTop = listaAntes;
      const aviso = document.getElementById('conversas-nova');
      if (aviso && cresceu && !colado) aviso.hidden = false;
    }
    const contar = (corpo) => (corpo.match(/class="balao/g) || []).length;

    async function carregar() {
      if (!window.actions || !window.actions.conversas) return;
      try {
        const r = await window.actions.conversas();
        if (r && r.ok) dados = r;
      } catch (e) { /* janela aberta com a API fora do ar não quebra a aba */ }
      if (!aberto && dados.canais.length) aberto = Number(padrao(dados.canais));
      rotular();
      if (minha) pintar(false);
    }

    document.addEventListener('click', (ev) => {
      const alvo = ev.target.closest('[data-aba],[data-aba-bt],[data-issue],[data-detalhe],#conversas-nova');
      if (!alvo) return;
      const aba = alvo.dataset.aba || alvo.dataset.abaBt;
      if (aba) { mostrar(aba === 'conversas'); return; }
      if (alvo.id === 'conversas-nova') { const r = rolo(); if (r) r.scrollTop = r.scrollHeight; alvo.hidden = true; return; }
      if (alvo.dataset.issue) {
        aberto = Number(alvo.dataset.issue);
        for (const f of tela.querySelectorAll('[data-fio]')) f.hidden = Number(f.dataset.fio) !== aberto;
        for (const c of tela.querySelectorAll('[data-issue]')) c.classList.toggle('ativo', Number(c.dataset.issue) === aberto);
        pintado = html(dados, aberto);
        const f = fioDe(aberto);
        if (f) f.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (alvo.dataset.detalhe) {
        const ja = alvo.querySelector('.detalhe');
        if (ja) { ja.remove(); return; }
        const d = document.createElement('div');
        d.className = 'detalhe';
        d.textContent = alvo.dataset.detalhe;              // textContent: o motivo é texto, nunca HTML
        alvo.appendChild(d);
      }
    });

    // a ilha também troca de aba por fora (menu da janela): o painel dela nunca pode ficar por cima
    if (window.actions && window.actions.aoTrocarAba) window.actions.aoTrocarAba((a) => mostrar(a === 'conversas'));
    carregar();
    setInterval(carregar, 15_000);
    window.addEventListener('focus', carregar);
  }

  if (typeof module === 'object' && module && module.exports) {
    module.exports = { modelo, html, esc, hora };
  } else if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
    else iniciar();
  }
})();
