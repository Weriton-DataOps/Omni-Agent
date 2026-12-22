'use strict';
// Rosto do Omni — rig 2,5D sobre a arte original (base.png, 1254x1254).
// O sigilo grande sai do rosto (remendo de textura com blend "darken", só SVG, sem ler pixel)
// e volta pequeno na testa; olhos e boca são camadas de luz no mesmo traço neon do sigilo.
// Cada olho é um sigilo em miniatura: anel + traço vertical. Tudo paramétrico, então
// expressão é número e a cabeça gira projetando as peças num elipsoide.
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const consulta = new URLSearchParams(location.search);
  const PARADO = consulta.has('parado');
  const RAD = Math.PI / 180;

  window.addEventListener('error', (e) => {
    const d = document.createElement('div');
    d.className = 'erro';
    d.textContent = String(e.message || e);
    document.body.appendChild(d);
  });

  function el(tag, attrs, pai) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    if (pai) pai.appendChild(n);
    return n;
  }
  function sorteio(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const limita = (v, a, b) => Math.max(a, Math.min(b, v));
  const mistura = (a, b, t) => a + (b - a) * t;

  // Geometria medida na base.png
  const GEO = {
    olhos: [[551, 628], [673, 628]], // [esquerda da tela, direita da tela]
    boca: [612, 796],
    sigilo: [612, 492],
    remendo: { cx: 612, cy: 578, rx: 94, ry: 130 },
    elip: { cx: 612, cy: 650, rx: 175, ry: 260, rz: 115 },
  };
  const ROSTO = 'M612,428 C660,428 720,452 752,500 C780,545 788,600 784,660 C780,730 752,790 706,842 '
    + 'C668,884 636,903 612,903 C588,903 556,884 518,842 C472,790 444,730 440,660 C436,600 444,545 472,500 '
    + 'C504,452 564,428 612,428 Z';
  const CORPO = 'M520,836 L704,836 L724,884 L930,990 L1180,1254 L74,1254 L320,990 L500,884 Z';

  // ---------- expressões ----------
  const OLHO_BASE = { abre: 0.85, baixo: 0.1, inclina: 0, pupila: 1, sob: 0, sobAng: 0 };
  const BOCA_BASE = { w: 38, curva: 0, abre: 0, torto: 0 };
  const EXPR = {
    neutro: { olho: {} },
    atento: { olho: { abre: 1.2, baixo: 0, pupila: 1.15, sob: 0.9 }, boca: { w: 32, abre: 0.14 } },
    foco: { olho: { abre: 0.5, baixo: 0.3, inclina: 0.55, pupila: 0.75, sob: -0.4 }, boca: { w: 32, curva: -0.15 } },
    desconfiado: {
      olhos: [{ abre: 0.36, baixo: 0.35, inclina: 0.7, sob: -0.6 }, { abre: 0.82, inclina: 0.05, sob: 0.7 }],
      boca: { w: 34, curva: -0.25, torto: -0.7 },
    },
    sarcastico: {
      olhos: [{ abre: 0.78, sob: 1.1, sobAng: -0.3 }, { abre: 0.48, baixo: 0.25, inclina: 0.35, sob: -0.3 }],
      boca: { w: 38, curva: 0.35, torto: 1 },
    },
    feliz: { olho: { abre: 0.68, baixo: 0.55, sob: 0.35 }, boca: { w: 44, curva: 0.85, abre: 0.14 } },
    bravo: { olho: { abre: 0.62, baixo: 0.25, inclina: 1.1, pupila: 0.7, sob: -0.8 }, boca: { w: 36, curva: -0.65 } },
    cansado: { olho: { abre: 0.38, baixo: 0.1, sobAng: 0.9, sob: -0.1 }, boca: { w: 34, curva: -0.3 } },
    escaneando: { olho: { abre: 0.7, baixo: 0.2, pupila: 0.9 }, boca: { w: 32 }, varre: true },
    falando: { olho: { abre: 0.92, sob: 0.25 }, boca: { w: 36 }, fala: true },
    pensando: {
      olhos: [{ abre: 0.8, sob: 0.9 }, { abre: 0.6, baixo: 0.2, sob: 0.05 }],
      boca: { w: 30, torto: 0.5 }, olhar: [-0.6, -0.7],
    },
  };
  function resolve(nome) {
    const x = EXPR[nome] || EXPR.neutro;
    const olhos = x.olhos
      ? x.olhos.map((o) => Object.assign({}, OLHO_BASE, o))
      : [Object.assign({}, OLHO_BASE, x.olho), Object.assign({}, OLHO_BASE, x.olho)];
    return { olhos, boca: Object.assign({}, BOCA_BASE, x.boca), fala: !!x.fala, varre: !!x.varre, olhar: x.olhar || null };
  }

  // ---------- formas ----------
  // Olho em referencial local: +x aponta para o nariz (canto interno).
  function formaOlho(e) {
    const a = 40, yo = -4, yi = 2;
    const D = 11 - 13 * e.baixo;
    const abre = limita(e.abre, 0, 1.3);
    const ancora = (y) => y + D - abre * (D + 19);
    const cO = ancora(yo), cI = ancora(yi) + 9 * e.inclina * Math.min(1, abre * 2);
    const sup = `M${-a},${yo} C${-a * 0.45},${cO} ${a * 0.45},${cI} ${a},${yi}`;
    const inf = `C${a * 0.45},${yi + D} ${-a * 0.45},${yo + D} ${-a},${yo}`;
    const yb = -28 - 10 * e.sob;
    const sob = `M${-a * 0.95},${yb + 8 * e.sobAng} Q0,${yb - 4} ${a * 0.82},${yb + 2 + 13 * e.inclina}`;
    return { cheio: sup + ' ' + inf + ' Z', sup, inf: `M${a},${yi} ` + inf, sob };
  }
  function formaBoca(b, fala) {
    const w = b.w, o = limita(b.abre + fala, 0, 1);
    const yL = -12 * b.curva + 5 * b.torto, yR = -12 * b.curva - 10 * b.torto;
    const meio = b.curva * 2.5;
    const sup = `M${-w},${yL} C${-w * 0.35},${meio - o * 3} ${w * 0.35},${meio - o * 3} ${w},${yR}`;
    const inf = `C${w * 0.35},${meio + o * 18} ${-w * 0.35},${meio + o * 18} ${-w},${yL}`;
    return { cheio: sup + ' ' + inf + ' Z', sup, inf: `M${w},${yR} ` + inf, o };
  }
  // Ponto do rosto projetado num elipsoide: deslocamento extra e encurtamento local.
  function projeta(x, y, yaw, pitch) {
    const E = GEO.elip;
    const u = (x - E.cx) / E.rx, v = (y - E.cy) / E.ry;
    const s = Math.sqrt(Math.max(0.08, 1 - u * u - v * v));
    const z = E.rz * s;
    return {
      dx: z * Math.sin(yaw),
      dy: -z * Math.sin(pitch),
      sx: 1 - Math.tan(yaw) * (E.rz / E.rx) * (u / s),
      sy: 1 + Math.tan(pitch) * (E.rz / E.ry) * (v / s),
    };
  }

  // ---------- montagem ----------
  function criaRosto(cartao, opcoes) {
    const p = 'r' + opcoes.id + '-';
    const url = (id) => `url(#${p}${id})`;
    const svg = el('svg', { viewBox: opcoes.viewBox || '267 300 724 800', preserveAspectRatio: 'xMidYMid meet' }, cartao);
    const defs = el('defs', {}, svg);

    // Nebulosa viva: deslocamento por turbulência, só fora do rosto.
    const fNeb = el('filter', { id: p + 'neb', x: '-4%', y: '-4%', width: '108%', height: '108%' }, defs);
    const turb = el('feTurbulence', { type: 'fractalNoise', baseFrequency: '0.007 0.010', numOctaves: 2, seed: 7, result: 't' }, fNeb);
    if (opcoes.nebulosa && !PARADO) {
      el('animate', { attributeName: 'baseFrequency', dur: '16s', repeatCount: 'indefinite',
        values: '0.007 0.010;0.0082 0.0118;0.0074 0.0094;0.007 0.010' }, turb);
    }
    el('feDisplacementMap', { in: 'SourceGraphic', in2: 't', scale: 18, xChannelSelector: 'R', yChannelSelector: 'G' }, fNeb);

    const fPena = el('filter', { id: p + 'pena', x: '-10%', y: '-10%', width: '120%', height: '120%' }, defs);
    el('feGaussianBlur', { stdDeviation: 7 }, fPena);
    const mRosto = el('mask', { id: p + 'mRosto', maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 1254, height: 1254 }, defs);
    const gm = el('g', { filter: url('pena'), fill: '#fff' }, mRosto);
    el('path', { d: ROSTO }, gm);
    el('path', { d: CORPO }, gm);
    el('ellipse', { cx: 428, cy: 640, rx: 30, ry: 72 }, gm);
    el('ellipse', { cx: 796, cy: 640, rx: 30, ry: 72 }, gm);

    // Remendo: textura de obsidiana gerada, aplicada com "darken" sob máscara radial.
    const gRem = el('radialGradient', { id: p + 'gRem' }, defs);
    el('stop', { offset: '0', 'stop-color': '#fff' }, gRem);
    el('stop', { offset: '0.62', 'stop-color': '#fff' }, gRem);
    el('stop', { offset: '1', 'stop-color': '#fff', 'stop-opacity': 0 }, gRem);
    const R = GEO.remendo;
    const mRem = el('mask', { id: p + 'mRem', maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 1254, height: 1254 }, defs);
    el('ellipse', { cx: R.cx, cy: R.cy, rx: R.rx, ry: R.ry, fill: url('gRem') }, mRem);
    const fTex = el('filter', { id: p + 'tex', x: 0, y: 0, width: 1, height: 1, filterUnits: 'objectBoundingBox', 'color-interpolation-filters': 'sRGB' }, defs);
    el('feTurbulence', { type: 'fractalNoise', baseFrequency: 0.045, numOctaves: 3, seed: 3, result: 'n' }, fTex);
    el('feColorMatrix', { in: 'n', type: 'matrix', result: 'base',
      values: '0.028 0 0 0 0  0.03 0 0 0 0.004  0.075 0 0 0 0.012  0 0 0 0 1' }, fTex);
    el('feTurbulence', { type: 'turbulence', baseFrequency: 0.016, numOctaves: 2, seed: 11, result: 'v' }, fTex);
    el('feColorMatrix', { in: 'v', type: 'matrix', result: 'veia',
      values: '0 0 0 0 0.2  0 0 0 0 0.14  0 0 0 0 0.6  -2.4 0 0 0 0.16' }, fTex);
    const mg = el('feMerge', {}, fTex);
    el('feMergeNode', { in: 'base' }, mg);
    el('feMergeNode', { in: 'veia' }, mg);

    // Brilho neon: núcleo claro, halo ciano e halo azul largo.
    const fBri = el('filter', { id: p + 'bri', filterUnits: 'userSpaceOnUse', x: -140, y: -140, width: 280, height: 280, 'color-interpolation-filters': 'sRGB' }, defs);
    el('feGaussianBlur', { in: 'SourceAlpha', stdDeviation: 11, result: 'c' }, fBri);
    el('feFlood', { 'flood-color': '#1268ff', 'flood-opacity': 0.85 }, fBri);
    el('feComposite', { in2: 'c', operator: 'in', result: 'cc' }, fBri);
    el('feGaussianBlur', { in: 'SourceAlpha', stdDeviation: 3.2, result: 'b' }, fBri);
    el('feFlood', { 'flood-color': '#2fb4ff', 'flood-opacity': 0.95 }, fBri);
    el('feComposite', { in2: 'b', operator: 'in', result: 'bb' }, fBri);
    const mb = el('feMerge', {}, fBri);
    for (const n of ['cc', 'cc', 'bb', 'SourceGraphic']) el('feMergeNode', { in: n }, mb);

    const gOlho = el('radialGradient', { id: p + 'gOlho', cx: '0.5', cy: '0.55', r: '0.6' }, defs);
    el('stop', { offset: '0', 'stop-color': '#3aa8ff', 'stop-opacity': 0.32 }, gOlho);
    el('stop', { offset: '0.65', 'stop-color': '#0a2a60', 'stop-opacity': 0.35 }, gOlho);
    el('stop', { offset: '1', 'stop-color': '#000', 'stop-opacity': 0.55 }, gOlho);
    const gBoca = el('linearGradient', { id: p + 'gBoca', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    el('stop', { offset: '0', 'stop-color': '#8fe0ff', 'stop-opacity': 0.75 }, gBoca);
    el('stop', { offset: '1', 'stop-color': '#1450c8', 'stop-opacity': 0.25 }, gBoca);

    // Camadas
    const cabeca = el('g', {}, svg);
    const cabelo = el('g', {}, cabeca);
    el('image', { href: 'base.png', x: 0, y: 0, width: 1254, height: 1254,
      filter: opcoes.nebulosa ? url('neb') : null }, cabelo);
    if (!opcoes.nebulosa) cabelo.firstChild.removeAttribute('filter');
    const rosto = el('g', { mask: url('mRosto') }, cabeca);
    el('image', { href: 'base.png', x: 0, y: 0, width: 1254, height: 1254 }, rosto);
    const rem = el('g', { mask: url('mRem') }, rosto);
    el('rect', { x: R.cx - R.rx, y: R.cy - R.ry, width: R.rx * 2, height: R.ry * 2, filter: url('tex'), style: 'mix-blend-mode:darken' }, rem);
    const sorte = sorteio(42);
    const estrelas = el('g', { mask: url('mRem') }, rosto);
    for (let i = 0; i < 80; i++) {
      const ang = sorte() * Math.PI * 2, rr = Math.sqrt(sorte());
      const cx = R.cx + Math.cos(ang) * rr * R.rx, cy = R.cy + Math.sin(ang) * rr * R.ry;
      const r = 0.35 + sorte() * sorte() * 1.5;
      el('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: r.toFixed(2),
        fill: sorte() < 0.25 ? '#8fb8ff' : '#fff', opacity: (0.35 + sorte() * 0.6).toFixed(2) }, estrelas);
    }

    const feicoes = el('g', {}, cabeca);
    // Sigilo pequeno na testa (mesma proporção do original)
    const sigilo = el('g', { filter: url('bri'), fill: 'none', stroke: '#c9f4ff', 'stroke-linecap': 'round' }, feicoes);
    el('circle', { r: 20, 'stroke-width': 2.8 }, sigilo);
    el('line', { x1: 0, y1: -29, x2: 0, y2: 42, 'stroke-width': 2.6 }, sigilo);
    el('circle', { cy: -32.5, r: 3, 'stroke-width': 1.6 }, sigilo);

    const olhos = GEO.olhos.map((_, k) => {
      const g = el('g', {}, feicoes);
      const fundo = el('path', { fill: url('gOlho') }, g);
      const clip = el('clipPath', { id: p + 'clip' + k }, defs);
      const clipPath = el('path', {}, clip);
      const luz = el('g', { filter: url('bri'), fill: 'none', 'stroke-linecap': 'round' }, g);
      const dentro = el('g', { 'clip-path': url('clip' + k) }, luz);
      const iris = el('g', {}, dentro);
      const anel = el('circle', { r: 8.5, stroke: '#9fe6ff', 'stroke-width': 1.9, fill: 'rgba(110,210,255,.16)' }, iris);
      const traco = el('line', { x1: 0, y1: -14, x2: 0, y2: 17, stroke: '#e6fbff', 'stroke-width': 1.8 }, iris);
      const sup = el('path', { stroke: '#c9f4ff', 'stroke-width': 2.3 }, luz);
      const inf = el('path', { stroke: '#7fdcff', 'stroke-width': 1.4, opacity: 0.8 }, luz);
      const sob = el('path', { stroke: '#9fe6ff', 'stroke-width': 2, opacity: 0.6 }, luz);
      return { g, fundo, clipPath, iris, anel, traco, sup, inf, sob };
    });

    const boca = (() => {
      const g = el('g', {}, feicoes);
      const fundo = el('path', { fill: url('gBoca') }, g);
      const luz = el('g', { filter: url('bri'), fill: 'none', 'stroke-linecap': 'round' }, g);
      const sup = el('path', { stroke: '#c9f4ff', 'stroke-width': 2.5 }, luz);
      const inf = el('path', { stroke: '#7fdcff', 'stroke-width': 1.4 }, luz);
      return { g, fundo, sup, inf };
    })();

    function desenha(c, t) {
      const yaw = c.hx * 11 * RAD, pitch = -c.hy * 7 * RAD;
      cartao.style.transform = `rotateY(${(c.hx * 11).toFixed(2)}deg) rotateX(${(-c.hy * 7).toFixed(2)}deg)`;
      const resp = c.respira || 0;
      cabeca.setAttribute('transform', `translate(0 ${resp.toFixed(2)})`);
      cabelo.setAttribute('transform', `translate(${(-Math.sin(yaw) * 26).toFixed(2)} ${(Math.sin(pitch) * 18).toFixed(2)})`);
      rosto.setAttribute('transform', `translate(${(Math.sin(yaw) * 16).toFixed(2)} ${(-Math.sin(pitch) * 12).toFixed(2)})`);

      const [sx0, sy0] = GEO.sigilo;
      const ps = projeta(sx0, sy0, yaw, pitch);
      sigilo.setAttribute('transform', `translate(${(sx0 + ps.dx).toFixed(2)} ${(sy0 + ps.dy).toFixed(2)}) scale(${ps.sx.toFixed(3)} ${ps.sy.toFixed(3)})`);

      olhos.forEach((o, k) => {
        const [x, y] = GEO.olhos[k];
        const pr = projeta(x, y, yaw, pitch);
        const espelho = k === 1 ? -1 : 1;
        o.g.setAttribute('transform', `translate(${(x + pr.dx).toFixed(2)} ${(y + pr.dy).toFixed(2)}) scale(${(espelho * pr.sx).toFixed(3)} ${pr.sy.toFixed(3)})`);
        const e = Object.assign({}, c.olhos[k], { abre: c.olhos[k].abre * c.pisca });
        const f = formaOlho(e);
        o.fundo.setAttribute('d', f.cheio);
        o.clipPath.setAttribute('d', f.cheio);
        o.sup.setAttribute('d', f.sup);
        o.inf.setAttribute('d', f.inf);
        o.sob.setAttribute('d', f.sob);
        const pu = e.pupila;
        o.anel.setAttribute('r', (8.5 * pu).toFixed(2));
        o.traco.setAttribute('y1', (-8.5 * pu - 6).toFixed(2));
        o.traco.setAttribute('y2', (8.5 * pu + 9).toFixed(2));
        o.iris.setAttribute('transform', `translate(${(espelho * c.gx * 14).toFixed(2)} ${(c.gy * 5 + 1).toFixed(2)})`);
      });

      const [bx, by] = GEO.boca;
      const pb = projeta(bx, by, yaw, pitch);
      boca.g.setAttribute('transform', `translate(${(bx + pb.dx).toFixed(2)} ${(by + pb.dy).toFixed(2)}) scale(${pb.sx.toFixed(3)} ${pb.sy.toFixed(3)})`);
      const fb = formaBoca(c.boca, c.fala || 0);
      boca.fundo.setAttribute('d', fb.cheio);
      boca.sup.setAttribute('d', fb.sup);
      boca.inf.setAttribute('d', fb.inf);
      boca.inf.setAttribute('opacity', limita(fb.o * 6, 0, 0.85).toFixed(2));
      boca.fundo.setAttribute('opacity', limita(fb.o * 5, 0, 1).toFixed(2));
    }
    return { desenha };
  }

  // ---------- estado e animação ----------
  function estadoDe(nome, olhar) {
    const x = resolve(nome);
    const [gx, gy] = x.olhar || olhar || [0, 0];
    return { nome, gx, gy, hx: gx * 0.6, hy: gy * 0.6, olhos: x.olhos, boca: x.boca, pisca: 1, fala: 0, respira: 0, _x: x };
  }

  function animado(rosto, inicio) {
    let alvo = estadoDe(inicio.expr, inicio.olhar);
    const atual = estadoDe(inicio.expr, inicio.olhar);
    let mouse = null, ultimoMouse = -1e9, sacada = [0, 0], proxSacada = 0, proxPisca = 2.5, piscaIni = -1;
    const fixo = !!inicio.olhar;

    window.addEventListener('mousemove', (ev) => {
      if (fixo) return;
      const r = inicio.palco.getBoundingClientRect();
      mouse = [limita((ev.clientX - (r.left + r.width / 2)) / 420, -1, 1), limita((ev.clientY - (r.top + r.height * 0.42)) / 360, -1, 1)];
      ultimoMouse = performance.now() / 1000;
    });

    let t0 = performance.now() / 1000, antes = t0;
    function quadro() {
      const agora = performance.now() / 1000, t = agora - t0, dt = Math.min(0.05, agora - antes);
      antes = agora;
      const x = alvo._x;
      let gx = alvo.gx, gy = alvo.gy;
      if (!PARADO && !fixo && !x.olhar) {
        if (mouse && agora - ultimoMouse < 3) [gx, gy] = mouse;
        else {
          if (t > proxSacada) { sacada = [(Math.random() - 0.5) * 0.7, (Math.random() - 0.5) * 0.35]; proxSacada = t + 1.2 + Math.random() * 2.4; }
          [gx, gy] = sacada;
        }
      }
      if (x.varre && !PARADO) { gx = Math.sin(t * 1.7) * 0.95; gy = 0.1; }
      const kO = 1 - Math.exp(-dt * 20), kC = 1 - Math.exp(-dt * 4), kE = 1 - Math.exp(-dt * 9);
      atual.gx = mistura(atual.gx, gx, kO); atual.gy = mistura(atual.gy, gy, kO);
      atual.hx = mistura(atual.hx, gx * 0.6, kC); atual.hy = mistura(atual.hy, gy * 0.6, kC);
      for (let k = 0; k < 2; k++) for (const c in atual.olhos[k]) atual.olhos[k][c] = mistura(atual.olhos[k][c], x.olhos[k][c], kE);
      for (const c in atual.boca) atual.boca[c] = mistura(atual.boca[c], x.boca[c], kE);
      if (!PARADO) {
        if (t > proxPisca && piscaIni < 0) piscaIni = t;
        if (piscaIni >= 0) {
          const f = (t - piscaIni) / 0.17;
          atual.pisca = f >= 1 ? 1 : Math.abs(Math.cos(f * Math.PI)) ** 0.7;
          if (f >= 1) { piscaIni = -1; proxPisca = t + 2.5 + Math.random() * 4; }
        }
        atual.respira = Math.sin(t * 1.15) * 2.4;
        atual.fala = x.fala ? 0.08 + 0.42 * Math.abs(Math.sin(t * 8.3) * Math.sin(t * 3.1 + 1)) : 0;
      } else {
        atual.fala = x.fala ? 0.3 : 0;
      }
      rosto.desenha(atual, t);
      if (!PARADO) requestAnimationFrame(quadro);
    }
    if (PARADO) {
      // sem animação: já no alvo
      Object.assign(atual, estadoDe(inicio.expr, inicio.olhar));
      atual.fala = alvo._x.fala ? 0.3 : 0;
      rosto.desenha(atual, 0);
    } else requestAnimationFrame(quadro);

    return {
      expressao(nome) { const o = [alvo.gx, alvo.gy]; alvo = estadoDe(nome, fixo ? o : null); if (PARADO) { Object.assign(atual, alvo); rosto.desenha(atual, 0); } },
      olhar(gx, gy) { alvo.gx = gx; alvo.gy = gy; mouse = [gx, gy]; ultimoMouse = performance.now() / 1000; },
    };
  }

  // ---------- página ----------
  if (consulta.has('grande')) document.body.classList.add('grande');
  const ZOOM = consulta.has('expressoes');
  if (ZOOM) document.body.classList.add('expressoes');
  const palco = document.getElementById('palco');
  const cartao = document.createElement('div');
  cartao.className = 'cartao';
  palco.appendChild(cartao);
  const exprIni = consulta.get('expr') || 'neutro';
  const olharIni = consulta.get('olhar') ? consulta.get('olhar').split(',').map(Number) : null;
  const principal = animado(criaRosto(cartao, { id: 'p', nebulosa: true }), { expr: exprIni, olhar: olharIni, palco });
  window.rosto = principal;

  const botoes = document.getElementById('botoes');
  for (const nome of Object.keys(EXPR)) {
    const b = document.createElement('button');
    b.textContent = nome;
    if (nome === exprIni) b.className = 'on';
    b.onclick = () => { for (const x of botoes.children) x.className = ''; b.className = 'on'; principal.expressao(nome); };
    botoes.appendChild(b);
  }

  function mini(pai, nome, id, olhar, largura) {
    const caixa = document.createElement('div');
    caixa.className = 'mini';
    caixa.style.perspective = '900px';
    if (ZOOM) caixa.style.aspectRatio = '360 / 500';
    if (largura) { caixa.style.width = largura + 'px'; caixa.style.height = Math.round(largura * 800 / 724) + 'px'; }
    const c = document.createElement('div');
    c.className = 'cartao';
    c.style.cssText += ';width:100%;height:100%;transform-style:preserve-3d';
    caixa.appendChild(c);
    pai.appendChild(caixa);
    const r = criaRosto(c, { id, nebulosa: false, viewBox: ZOOM ? '432 418 360 500' : null });
    const e = estadoDe(nome, olhar);
    e.fala = e._x.fala ? 0.3 : 0;
    r.desenha(e, 0);
    return caixa;
  }
  if (!consulta.has('sograde') || true) {
    const grade = document.getElementById('grade');
    const olharGrade = { escaneando: [0.8, 0.1], desconfiado: [-0.35, 0], sarcastico: [0.25, 0] };
    Object.keys(EXPR).forEach((nome, i) => {
      const fig = document.createElement('figure');
      mini(fig, nome, 'g' + i, olharGrade[nome] || null);
      const cap = document.createElement('figcaption');
      cap.textContent = nome;
      fig.appendChild(cap);
      grade.appendChild(fig);
    });
    const tam = document.getElementById('tamanhos');
    [48, 96, 160].forEach((w, i) => mini(tam, 'neutro', 't' + i, null, w));
  }
})();
