'use strict';

// Bancada da casca. O contorno é um menisco: o corpo da ilha (largura × altura, cantos de baixo com
// raio pequeno) e, dos dois lados, um ombro colado no topo da tela que nasce com `espessura` px e afina
// até zero em `ombro` px, seguindo (1 − s/ombro)^curva. A `concordancia` é o raio côncavo que casa o
// ombro com a lateral do corpo (no formato de hoje, o ombro é só essa concordância: as orelhas de 10 px).
//
// Camadas de cada casca, de trás para a frente: sombra (SVG, mascarada para não escurecer o vidro),
// vidro (div com clip-path no contorno e backdrop-filter sobre a cena), brilho da borda (SVG) e a chama F.
(() => {
  const B = window.OmniBancada;
  const F = B && B.variantes.find((v) => v.id === 'f');
  const $ = (id) => document.getElementById(id);
  const PW = 640;
  const PH = 110;
  const CX = PW / 2;
  const reduzido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const CHAMA = { densidade: 0, escala: 1, cor: '#2f6bff', reduzido };
  const todas = new URLSearchParams(location.search).get('todas') === '1';

  const TONS = {
    escuro: [8, 10, 18],
    grafite: [36, 40, 52],
    azul: [47, 107, 255],
    claro: [255, 255, 255],
  };

  const CONTROLES = [
    ['largura', 'largura do corpo', 44, 140, 1],
    ['altura', 'altura', 30, 60, 1],
    ['raioBaixo', 'canto de baixo', 0, 22, 1],
    ['ombro', 'ombro (cada lado)', 0, 300, 1],
    ['espessura', 'espessura do ombro', 0, 16, 0.5],
    ['curva', 'curva do afinar', 0.5, 4, 0.05],
    ['concordancia', 'concordância', 0, 24, 1],
    ['desfoque', 'desfoque', 0, 40, 1],
    ['saturacao', 'saturação', 1, 2.2, 0.05],
    ['tinta', 'tinta do vidro', 0, 1, 0.01],
    ['borda', 'brilho da borda', 0, 1, 0.01],
    ['sombra', 'sombra', 0, 1, 0.01],
  ];

  const MODELOS = [
    { id: 'hoje', nome: 'Hoje', ideia: 'A ilha como está: poço opaco, cantos de 20 px, orelhas côncavas de 10 px. Fica aqui de régua.',
      v: { largura: 44, altura: 40, raioBaixo: 20, ombro: 10, espessura: 0, curva: 1, concordancia: 10, desfoque: 0, saturacao: 1, tinta: 1, tom: 'escuro', borda: 0.12, sombra: 0.6 } },
    { id: 'hoje-faixa', nome: 'Hoje + faixa', ideia: 'O escolhido: o Hoje com as orelhas viradas numa faixa de 180 px por lado, que nasce com 4 px e afina até sumir na borda da tela. É o que está na ilha.',
      v: { largura: 44, altura: 40, raioBaixo: 20, ombro: 180, espessura: 4, curva: 1.3, concordancia: 10, desfoque: 0, saturacao: 1, tinta: 1, tom: 'escuro', borda: 0.12, sombra: 0.6 } },
    { id: 'menisco', nome: 'Menisco', ideia: 'A gota pendurada no teto: corpo de vidro fumê, cantos de 6 px, ombros de 90 px que nascem com 6 px e escorrem até sumir.',
      v: { largura: 60, altura: 40, raioBaixo: 6, ombro: 90, espessura: 6, curva: 1.6, concordancia: 10, desfoque: 18, saturacao: 1.4, tinta: 0.5, tom: 'escuro', borda: 0.55, sombra: 0.5 } },
    { id: 'horizonte', nome: 'Horizonte', ideia: 'Uma película que corre longe pela borda da tela, fina desde o começo: a ilha parece a parte mais grossa de uma linha.',
      v: { largura: 60, altura: 38, raioBaixo: 5, ombro: 260, espessura: 3, curva: 1.15, concordancia: 9, desfoque: 20, saturacao: 1.5, tinta: 0.45, tom: 'escuro', borda: 0.5, sombra: 0.35 } },
    { id: 'gota-azul', nome: 'Gota azul', ideia: 'O mesmo menisco tingido com o azul da chama: o vidro pega a cor do Omni e a sombra quase some.',
      v: { largura: 60, altura: 40, raioBaixo: 8, ombro: 70, espessura: 8, curva: 2.2, concordancia: 14, desfoque: 16, saturacao: 1.6, tinta: 0.3, tom: 'azul', borda: 0.6, sombra: 0.3 } },
    { id: 'lamina', nome: 'Lâmina', ideia: 'Recorte seco: canto de 2 px, ombro reto que afina em linha, borda bem marcada. Mais ferramenta, menos gota.',
      v: { largura: 58, altura: 38, raioBaixo: 2, ombro: 140, espessura: 4, curva: 1, concordancia: 4, desfoque: 14, saturacao: 1.3, tinta: 0.55, tom: 'grafite', borda: 0.9, sombra: 0.55 } },
    { id: 'gelo', nome: 'Gelo', ideia: 'Vidro claro e leitoso, bem desfocado: o fundo vira névoa e a chama fica no centro de um cristal.',
      v: { largura: 60, altura: 40, raioBaixo: 6, ombro: 110, espessura: 6, curva: 1.8, concordancia: 12, desfoque: 28, saturacao: 1.7, tinta: 0.14, tom: 'claro', borda: 0.7, sombra: 0.4 } },
  ];

  // ── geometria ────────────────────────────────────────────
  function contorno(v) {
    const meio = v.largura / 2;
    const xl = CX - meio;
    const xr = CX + meio;
    const L = Math.max(0, v.ombro);
    const rj = Math.min(v.concordancia, L);
    const t0 = v.espessura;
    const espessura = (s) => (L <= 0 ? 0 : t0 * Math.pow(Math.max(0, 1 - s / L), v.curva));
    const rb = Math.max(0, Math.min(v.raioBaixo, meio, v.altura - t0 - rj));
    const N = 28;
    const f = (n) => Math.round(n * 100) / 100;

    // borda de baixo, da ponta do ombro esquerdo até a ponta do direito (é também o traço do brilho)
    const pts = [];
    for (let i = N; i >= 0; i--) {
      const s = rj + (L - rj) * (i / N);
      pts.push(`${f(xl - s)} ${f(espessura(s))}`);
    }
    let d = `M ${f(xl - L)} 0 L ${pts.join(' L ')}`;
    if (rj > 0) d += ` Q ${f(xl)} ${f(t0)} ${f(xl)} ${f(t0 + rj)}`;
    else d += ` L ${f(xl)} ${f(t0)}`;
    d += ` L ${f(xl)} ${f(v.altura - rb)}`;
    if (rb > 0) d += ` Q ${f(xl)} ${f(v.altura)} ${f(xl + rb)} ${f(v.altura)}`;
    d += ` L ${f(xr - rb)} ${f(v.altura)}`;
    if (rb > 0) d += ` Q ${f(xr)} ${f(v.altura)} ${f(xr)} ${f(v.altura - rb)}`;
    d += ` L ${f(xr)} ${f(t0 + rj)}`;
    if (rj > 0) d += ` Q ${f(xr)} ${f(t0)} ${f(xr + rj)} ${f(espessura(rj))}`;
    for (let i = 0; i <= N; i++) {
      const s = rj + (L - rj) * (i / N);
      d += ` L ${f(xr + s)} ${f(espessura(s))}`;
    }
    const borda = d;
    return { aberto: borda, fechado: `${borda} L ${f(xr + L)} 0 Z`, alcance: meio + L };
  }

  // ── cenas: o topo de três telas de verdade ───────────────
  const CODIGO = [
    '<span class="c">// a chama viva do Omni na ilha</span>',
    '<span class="k">const</span> <span class="v">chama</span> = <span class="v">variante</span>.<span class="f">criar</span>({ <span class="v">ctx</span>, <span class="v">W</span>, <span class="v">H</span> });',
    '<span class="k">let</span> <span class="v">energia</span> = <span class="n">0</span>; <span class="k">let</span> <span class="v">alvo</span> = <span class="n">0</span>;',
    '<span class="k">const</span> <span class="f">laco</span> = (<span class="v">agora</span>) => { <span class="v">energia</span> += (<span class="v">alvo</span> - <span class="v">energia</span>) * <span class="n">0.08</span>; };',
  ].join('\n');
  const CENAS = {
    vscode: { rotulo: 'VS Code', html: `<div class="cena vscode"><div class="barra"><span class="menu">Arquivo Editar Seleção Ver …</span><span class="titulo">fumaca.js — Omni</span><span class="ctl">— ▢ ✕</span></div><div class="codigo">${CODIGO}</div></div>` },
    navegador: { rotulo: 'navegador', html: `<div class="cena navegador"><div class="abas"><div class="aba-n">Caixa de entrada (12)</div><div class="aba-n ativa">Painel de leads</div><div class="aba-n">Pull request #58</div><div class="aba-n">Documentação</div></div><div class="ferramentas"><span>‹ › ⟳</span><span class="url">painel.exemplo.com/leads?periodo=30d</span><span>☆ ⋮</span></div><div class="pagina">Leads do mês · 1.284 · +18%</div></div>` },
    mesa: { rotulo: 'área de trabalho', html: `<div class="cena mesa">${[[24, 14, '#f59e0b'], [24, 62, '#10b981'], [72, 14, '#ef4444'], [560, 18, '#e5e7eb'], [586, 62, '#60a5fa']].map(([x, y, c]) => `<span class="icone" style="left:${x}px;top:${y}px;background:${c}"></span>`).join('')}</div>` },
  };

  // ── uma vista com uma casca dentro ───────────────────────
  let serial = 0;
  const instancias = [];

  function vista(container, cena, zoom, estado) {
    const el = document.createElement('div');
    el.className = zoom > 1 ? 'vista zoom' : 'vista';
    const uid = `c${++serial}`;
    el.innerHTML = `<div class="palco">${CENAS[cena].html}
      <div class="casca" style="left:0;width:${PW}px;height:${PH}px">
        <svg class="sombra" width="${PW}" height="${PH}" viewBox="0 0 ${PW} ${PH}">
          <defs>
            <filter id="${uid}b" x="-20%" y="-50%" width="140%" height="300%"><feGaussianBlur stdDeviation="5"/></filter>
            <mask id="${uid}m" maskUnits="userSpaceOnUse" x="0" y="0" width="${PW}" height="${PH}"><rect width="${PW}" height="${PH}" fill="#fff"/><path class="furo" fill="#000"/></mask>
          </defs>
          <g mask="url(#${uid}m)"><path class="sombra-p" transform="translate(0 3)" filter="url(#${uid}b)"/></g>
        </svg>
        <div class="vidro" style="width:${PW}px;height:${PH}px"></div>
        <svg class="brilho" width="${PW}" height="${PH}" viewBox="0 0 ${PW} ${PH}">
          <defs>
            <linearGradient id="${uid}g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${PW}" y2="0"><stop class="g0" offset="0"/><stop class="g1" offset=".5"/><stop class="g2" offset="1"/></linearGradient>
            <linearGradient id="${uid}v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop class="v1" offset="1" stop-color="#fff"/></linearGradient>
          </defs>
          <path class="veu" fill="url(#${uid}v)"/>
          <path class="aro" fill="none" stroke="url(#${uid}g)" stroke-width="1" stroke-linejoin="round"/>
        </svg>
        <canvas></canvas>
      </div></div><span class="rotulo">${CENAS[cena].rotulo}${zoom > 1 ? ' · lupa 3×' : ''}</span>`;
    container.appendChild(el);

    const cv = el.querySelector('canvas');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(44 * zoom * dpr);
    cv.height = Math.round(40 * zoom * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, 0, 0);
    let inst = null;
    try { inst = F && F.criar({ ctx, W: 44, H: 40 }); } catch (e) { console.error('chama F', e); }
    instancias.push({ inst, estado, el });

    const casca = {
      aplicar(v) {
        const c = contorno(v);
        const [r, g, b] = TONS[v.tom] || TONS.escuro;
        el.querySelector('.furo').setAttribute('d', c.fechado);
        // só o corpo faz sombra: a película do ombro é fina demais e, com sombra, vira uma laje cinza
        const corpo = contorno({ ...v, ombro: Math.min(v.ombro, v.concordancia), espessura: 0 });
        const sp = el.querySelector('.sombra-p');
        sp.setAttribute('d', corpo.fechado);
        sp.setAttribute('fill', `rgba(0,0,0,${(0.55 * v.sombra).toFixed(3)})`);
        const vidro = el.querySelector('.vidro');
        vidro.style.clipPath = `path('${c.fechado}')`;
        vidro.style.background = `rgba(${r},${g},${b},${v.tinta})`;
        const filtro = v.desfoque > 0 ? `blur(${v.desfoque}px) saturate(${v.saturacao})` : 'none';
        vidro.style.backdropFilter = filtro;
        vidro.style.webkitBackdropFilter = filtro;
        // brilho: o aro some nas pontas dos ombros e é mais forte no corpo
        const a = 0.42 * v.borda;
        const g0 = el.querySelector('.g0'); const g1 = el.querySelector('.g1'); const g2 = el.querySelector('.g2');
        const grad = el.querySelector(`#${uid}g`);
        grad.setAttribute('x1', String(CX - c.alcance)); grad.setAttribute('x2', String(CX + c.alcance));
        g0.setAttribute('stop-color', '#fff'); g0.setAttribute('stop-opacity', '0');
        g1.setAttribute('stop-color', '#fff'); g1.setAttribute('stop-opacity', String(a));
        g2.setAttribute('stop-color', '#fff'); g2.setAttribute('stop-opacity', '0');
        el.querySelector('.aro').setAttribute('d', c.aberto);
        const veu = el.querySelector('.veu');
        veu.setAttribute('d', c.fechado);
        el.querySelector('.v1').setAttribute('stop-opacity', String((0.07 * v.borda).toFixed(3)));
        cv.style.left = `${CX - 22}px`;
        cv.style.top = `${Math.max(0, (v.altura - 40) / 2)}px`;
      },
    };
    return casca;
  }

  function quadro(container, estado) {
    const c1 = document.createElement('div'); c1.className = 'col';
    const c3 = document.createElement('div'); c3.className = 'col';
    container.append(c1, c3);
    return [
      vista(c1, 'vscode', 1, estado),
      vista(c1, 'navegador', 1, estado),
      vista(c1, 'mesa', 1, estado),
      vista(c3, 'navegador', 3, estado),
      vista(c3, 'vscode', 3, estado),
    ];
  }

  function acordar(cartao, estado) {
    cartao.addEventListener('mouseenter', () => { estado.hover = true; });
    cartao.addEventListener('mouseleave', () => { estado.hover = false; });
    // fora da tela a chama não anda (são 35 instâncias); ?todas=1 liga todas, para a captura
    if (todas) { estado.visivel = true; return; }
    new IntersectionObserver(([e]) => { estado.visivel = e.isIntersecting; }).observe(cartao);
  }

  // ── oficina ──────────────────────────────────────────────
  const atual = { ...MODELOS[1].v };
  const oficinaEstado = { hover: false, energia: 0, visivel: true };
  const oficina = $('oficina');
  const vistasOficina = oficina.querySelector('.vistas');
  vistasOficina.innerHTML = '';
  const cascasOficina = quadro(vistasOficina, oficinaEstado);
  acordar(oficina, oficinaEstado);

  const controles = $('controles');
  for (const [id, rotulo, min, max, passo] of CONTROLES) {
    const l = document.createElement('label');
    l.innerHTML = `<span>${rotulo}</span><input type="range" id="k-${id}" min="${min}" max="${max}" step="${passo}"><output></output>`;
    controles.appendChild(l);
  }
  const tomL = document.createElement('label');
  tomL.innerHTML = `<span>cor do vidro</span><select id="k-tom">${Object.keys(TONS).map((t) => `<option>${t}</option>`).join('')}</select><output></output>`;
  controles.appendChild(tomL);

  function escreverControles() {
    for (const [id, , , , passo] of CONTROLES) {
      const i = $(`k-${id}`);
      i.value = atual[id];
      i.nextElementSibling.textContent = passo < 1 ? Number(atual[id]).toFixed(2) : String(atual[id]);
    }
    $('k-tom').value = atual.tom;
  }
  function redesenharOficina() {
    for (const c of cascasOficina) c.aplicar(atual);
    $('valores').textContent = JSON.stringify(atual);
  }
  controles.addEventListener('input', () => {
    for (const [id] of CONTROLES) atual[id] = Number($(`k-${id}`).value);
    atual.tom = $('k-tom').value;
    escreverControles();
    redesenharOficina();
  });
  function carregar(m) {
    Object.assign(atual, m.v);
    escreverControles();
    redesenharOficina();
    for (const b of $('presets').children) b.classList.toggle('ativo', b.dataset.id === m.id);
  }
  for (const m of MODELOS) {
    const b = document.createElement('button');
    b.textContent = m.nome;
    b.dataset.id = m.id;
    b.addEventListener('click', () => carregar(m));
    $('presets').appendChild(b);
  }

  // ── galeria: um cartão por modelo ────────────────────────
  const galeria = $('galeria');
  MODELOS.forEach((m, i) => {
    const cartao = document.createElement('section');
    cartao.className = 'cartao';
    cartao.innerHTML = `<h2>${i + 1}. ${m.nome}<small>${m.id}</small></h2><p>${m.ideia} <button class="levar">levar para a oficina</button></p><div class="vistas"></div>`;
    galeria.appendChild(cartao);
    const estado = { hover: false, energia: 0, visivel: false };
    for (const c of quadro(cartao.querySelector('.vistas'), estado)) c.aplicar(m.v);
    acordar(cartao, estado);
    cartao.querySelector('.levar').addEventListener('click', () => { carregar(m); oficina.scrollIntoView({ behavior: 'smooth' }); });
  });

  carregar(MODELOS[1]);

  // ── laço ─────────────────────────────────────────────────
  if (!F) {
    oficina.insertAdjacentHTML('beforeend', '<p class="erro">a variante F não carregou: a chama não aparece</p>');
    return;
  }
  let ultimo = performance.now();
  function laco(agora) {
    const dt = Math.min(50, agora - ultimo);
    ultimo = agora;
    const vistos = new Set();
    for (const p of instancias) {
      if (!vistos.has(p.estado)) {
        vistos.add(p.estado);
        p.estado.energia += ((p.estado.hover ? 1 : 0) - p.estado.energia) * 0.08;
      }
      if (!p.inst || !p.estado.visivel) continue;
      try { p.inst.quadro(dt, agora, { ...CHAMA, energia: p.estado.energia }); }
      catch (e) { console.error('chama F', e); p.inst = null; }
    }
    requestAnimationFrame(laco);
  }
  requestAnimationFrame(laco);
})();
