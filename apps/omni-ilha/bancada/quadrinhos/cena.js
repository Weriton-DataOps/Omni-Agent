'use strict';
// Cena do Omni sem olho nem boca: a arte original (rosto liso) + sigilo vetorial que reage
// + "acoplados" de quadrinho (figurinhas) presos em âncoras da cabeça.
// A biblioteca de figurinhas é um arquivo à parte: biblioteca-<lib>.js define window.OMNI_QUADRINHOS.
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const consulta = new URLSearchParams(location.search);
  const T_FIXO = consulta.has('t') ? Number(consulta.get('t')) : ((consulta.has('grade') && !consulta.has('vivo')) ? 1.2 : null);
  const SIGILO_TESTA = consulta.get('sigilo') === 'testa';
  const LIB = (consulta.get('lib') || 'exemplo').replace(/[^a-z0-9-]/gi, '');
  const RAD = Math.PI / 180;
  const BASE = '../rosto/base.png';
  const VISTA = '170 40 884 960';

  window.addEventListener('error', (e) => {
    const d = document.createElement('div');
    d.className = 'erro';
    d.textContent = String(e.message || e) + (e.filename ? ' @' + e.filename.split('/').pop() + ':' + e.lineno : '');
    document.body.appendChild(d);
  });

  function el(tag, attrs, pai) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs || {}) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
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

  // Geometria medida na base.png (1254x1254)
  const REMENDO = { cx: 612, cy: 578, rx: 94, ry: 130 };
  const ELIP = { cx: 612, cy: 650, rx: 175, ry: 260, rz: 115 };
  const SIG = SIGILO_TESTA ? { x: 612, y: 492, escala: 1 } : { x: 612, y: 565, escala: 2.35 };
  const ROSTO = 'M612,428 C660,428 720,452 752,500 C780,545 788,600 784,660 C780,730 752,790 706,842 '
    + 'C668,884 636,903 612,903 C588,903 556,884 518,842 C472,790 444,730 440,660 C436,600 444,545 472,500 '
    + 'C504,452 564,428 612,428 Z';
  const CORPO = 'M520,836 L704,836 L724,884 L930,990 L1180,1254 L74,1254 L320,990 L500,884 Z';
  const ANCORAS = {
    acima: [612, 150], acimaDir: [850, 230], acimaEsq: [374, 230],
    temporaDir: [730, 478], temporaEsq: [494, 478],
    ladoDir: [818, 600], ladoEsq: [406, 600],
    rosto: [612, 660], bochechaDir: [702, 728], bochechaEsq: [522, 728],
    queixo: [612, 880], sigilo: [SIG.x, SIG.y],
    ombroDir: [900, 960], ombroEsq: [324, 960],
  };
  const CORES = {
    neon: '#9fe6ff', nucleo: '#e6fbff', halo: '#2fb4ff', azul: '#1268ff', violeta: '#a77bff',
    brasa: '#ff5a3c', ambar: '#ffc14a', verde: '#5dffb0', tinta: '#03050c',
  };

  function projeta(x, y, yaw, pitch) {
    const u = (x - ELIP.cx) / ELIP.rx, v = (y - ELIP.cy) / ELIP.ry;
    const s = Math.sqrt(Math.max(0.08, 1 - u * u - v * v));
    const z = ELIP.rz * s;
    return { dx: z * Math.sin(yaw), dy: -z * Math.sin(pitch) };
  }

  // ---------- cena ----------
  function criaCena(caixa, opcoes) {
    const p = 'c' + opcoes.id + '-';
    const url = (id) => `url(#${p}${id})`;
    const svg = el('svg', { viewBox: opcoes.viewBox || VISTA, preserveAspectRatio: 'xMidYMid meet' }, caixa);
    svg.style.cssText = 'display:block;width:100%;height:100%;overflow:visible';
    const defs = el('defs', {}, svg);

    const fNeb = el('filter', { id: p + 'neb', x: '-4%', y: '-4%', width: '108%', height: '108%' }, defs);
    const turb = el('feTurbulence', { type: 'fractalNoise', baseFrequency: '0.007 0.010', numOctaves: 2, seed: 7, result: 't' }, fNeb);
    if (opcoes.nebulosa && T_FIXO == null) {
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

    // Remendo: some com o sigilo pintado na arte (ele volta vetorial, para poder reagir).
    const gRem = el('radialGradient', { id: p + 'gRem' }, defs);
    el('stop', { offset: '0', 'stop-color': '#fff' }, gRem);
    el('stop', { offset: '0.62', 'stop-color': '#fff' }, gRem);
    el('stop', { offset: '1', 'stop-color': '#fff', 'stop-opacity': 0 }, gRem);
    const mRem = el('mask', { id: p + 'mRem', maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 1254, height: 1254 }, defs);
    el('ellipse', { cx: REMENDO.cx, cy: REMENDO.cy, rx: REMENDO.rx, ry: REMENDO.ry, fill: url('gRem') }, mRem);
    const fTex = el('filter', { id: p + 'tex', x: 0, y: 0, width: 1, height: 1, 'color-interpolation-filters': 'sRGB' }, defs);
    el('feTurbulence', { type: 'fractalNoise', baseFrequency: 0.045, numOctaves: 3, seed: 3, result: 'n' }, fTex);
    el('feColorMatrix', { in: 'n', type: 'matrix', result: 'base',
      values: '0.028 0 0 0 0  0.03 0 0 0 0.004  0.075 0 0 0 0.012  0 0 0 0 1' }, fTex);
    el('feTurbulence', { type: 'turbulence', baseFrequency: 0.016, numOctaves: 2, seed: 11, result: 'v' }, fTex);
    el('feColorMatrix', { in: 'v', type: 'matrix', result: 'veia',
      values: '0 0 0 0 0.2  0 0 0 0 0.14  0 0 0 0 0.6  -2.4 0 0 0 0.16' }, fTex);
    const mg = el('feMerge', {}, fTex);
    el('feMergeNode', { in: 'base' }, mg);
    el('feMergeNode', { in: 'veia' }, mg);

    // Bloom colorido, com cache por cor (userSpaceOnUse: linha reta não some por bbox nula).
    const brilhos = new Map();
    function brilhoCor(cor, forca) {
      const chave = cor + '|' + (forca || 1);
      if (brilhos.has(chave)) return brilhos.get(chave).url;
      const id = p + 'bri' + brilhos.size;
      const f = el('filter', { id, filterUnits: 'userSpaceOnUse', x: -1600, y: -1600, width: 3200, height: 3200, 'color-interpolation-filters': 'sRGB' }, defs);
      const k = forca || 1;
      el('feGaussianBlur', { in: 'SourceAlpha', stdDeviation: 11 * k, result: 'c' }, f);
      const f1 = el('feFlood', { 'flood-color': cor, 'flood-opacity': 0.85 }, f);
      el('feComposite', { in2: 'c', operator: 'in', result: 'cc' }, f);
      el('feGaussianBlur', { in: 'SourceAlpha', stdDeviation: 3.2 * k, result: 'b' }, f);
      const f2 = el('feFlood', { 'flood-color': cor, 'flood-opacity': 0.95 }, f);
      el('feComposite', { in2: 'b', operator: 'in', result: 'bb' }, f);
      const m = el('feMerge', {}, f);
      for (const n of ['cc', 'cc', 'bb', 'SourceGraphic']) el('feMergeNode', { in: n }, m);
      brilhos.set(chave, { url: `url(#${id})`, f1, f2 });
      return `url(#${id})`;
    }

    // Camadas
    const cabeca = el('g', {}, svg);
    const cabelo = el('g', {}, cabeca);
    const imgCabelo = el('image', { href: BASE, x: 0, y: 0, width: 1254, height: 1254 }, cabelo);
    if (opcoes.nebulosa) imgCabelo.setAttribute('filter', url('neb'));
    const rosto = el('g', { mask: url('mRosto') }, cabeca);
    el('image', { href: BASE, x: 0, y: 0, width: 1254, height: 1254 }, rosto);
    const rem = el('g', { mask: url('mRem') }, rosto);
    el('rect', { x: REMENDO.cx - REMENDO.rx, y: REMENDO.cy - REMENDO.ry, width: REMENDO.rx * 2, height: REMENDO.ry * 2,
      filter: url('tex'), style: 'mix-blend-mode:darken' }, rem);
    const sorte = sorteio(42);
    const estrelas = el('g', { mask: url('mRem') }, rosto);
    for (let i = 0; i < 80; i++) {
      const ang = sorte() * Math.PI * 2, rr = Math.sqrt(sorte());
      el('circle', {
        cx: (REMENDO.cx + Math.cos(ang) * rr * REMENDO.rx).toFixed(1), cy: (REMENDO.cy + Math.sin(ang) * rr * REMENDO.ry).toFixed(1),
        r: (0.35 + sorte() * sorte() * 1.5).toFixed(2), fill: sorte() < 0.25 ? '#8fb8ff' : '#fff', opacity: (0.35 + sorte() * 0.6).toFixed(2),
      }, estrelas);
    }

    // Sigilo vetorial (mesmas proporções do pintado). Em coordenadas locais: anel r=20.
    const sigFora = el('g', {}, cabeca);
    const sigBrilho = { cor: CORES.halo };
    const sig = el('g', { fill: 'none', stroke: CORES.nucleo, 'stroke-linecap': 'round' }, sigFora);
    sig.setAttribute('filter', brilhoCor(CORES.halo));
    const sigAnel = el('circle', { r: 20, 'stroke-width': 2.8 }, sig);
    el('line', { x1: 0, y1: -29, x2: 0, y2: 42, 'stroke-width': 2.6 }, sig);
    el('circle', { cy: -32.5, r: 3, 'stroke-width': 1.6 }, sig);
    const sigOrbita = el('circle', { r: 26, 'stroke-width': 2.2, 'stroke-dasharray': '14 150', opacity: 0 }, sig);

    const acoplados = el('g', {}, cabeca);

    // ---------- contexto para as bibliotecas ----------
    function ctxPara(g) {
      return {
        g, el, sorteio, limita, mistura, cores: CORES,
        brilho: brilhoCor(CORES.halo),
        brilhoCor,
        // Traço de quadrinho: contorno de tinta escura por baixo + linha neon com bloom por cima.
        tinta(pai, tag, attrs, o) {
          o = o || {};
          const cor = o.cor || CORES.neon, larg = o.largura || 3;
          const grupo = el('g', {}, pai);
          const base = Object.assign({ fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, attrs);
          if (o.contorno !== false) {
            el(tag, Object.assign({}, base, { stroke: CORES.tinta, 'stroke-width': larg + (o.contornoExtra || 5), fill: o.fundo || (o.preenche ? CORES.tinta : 'none'), opacity: 0.92 }), grupo);
          }
          const neon = el(tag, Object.assign({}, base, { stroke: cor, 'stroke-width': larg, fill: o.preenche || 'none' }), grupo);
          if (o.brilho !== false) neon.setAttribute('filter', brilhoCor(o.halo || cor, o.forca));
          return grupo;
        },
        texto(pai, str, o) {
          o = o || {};
          const t = el('text', {
            'font-family': o.fonte || '"Segoe UI Black","Arial Black",Impact,sans-serif', 'font-size': o.tamanho || 60,
            'font-weight': 900, 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: o.cor || CORES.neon,
            stroke: CORES.tinta, 'stroke-width': o.contorno || 9, 'stroke-linejoin': 'round', 'paint-order': 'stroke',
            filter: o.brilho === false ? null : brilhoCor(o.halo || o.cor || CORES.neon, o.forca),
          }, pai);
          t.textContent = str;
          return t;
        },
        // Curvas de tempo (t em segundos desde que a figurinha entrou)
        pop(t, dur) { dur = dur || 0.35; const x = limita(t / dur, 0, 1); const c = 1.70158 * 1.4; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); },
        entra(t, dur) { return limita(t / (dur || 0.3), 0, 1); },
        onda(t, hz, fase) { return Math.sin((t * (hz || 1) + (fase || 0)) * Math.PI * 2); },
      };
    }

    let instancias = [], sigAlvo = {}, sigAtual = { intensidade: 1, inclina: 0, escala: 1, pulso: 0, tremor: 0, orbita: 0, apagado: 0, gira: 0 };
    let lib = null;

    function define(nome, biblioteca) {
      lib = biblioteca;
      for (const i of instancias) i.g.remove();
      instancias = [];
      const x = (lib.expressoes && lib.expressoes[nome]) || { elementos: [] };
      sigAlvo = Object.assign({ cor: CORES.nucleo, halo: CORES.halo, intensidade: 1, inclina: 0, escala: 1, pulso: 0, tremor: 0, orbita: 0, apagado: 0, gira: 0 }, x.sigilo || {});
      if (T_FIXO != null) Object.assign(sigAtual, sigAlvo);
      sig.setAttribute('stroke', sigAlvo.cor);
      sig.setAttribute('filter', brilhoCor(sigAlvo.halo));
      for (const e of x.elementos || []) {
        const fab = lib.elementos && lib.elementos[e.tipo];
        if (!fab) throw new Error('figurinha inexistente: ' + e.tipo);
        const [ax, ay] = ANCORAS[e.ancora] || ANCORAS.acima;
        const fora = el('g', {}, acoplados);
        const g = el('g', {}, fora);
        const atualiza = fab(ctxPara(g), e);
        instancias.push({ g: fora, dentro: g, ax: ax + (e.dx || 0), ay: ay + (e.dy || 0), e, atualiza, atraso: e.atraso || 0 });
      }
    }

    function quadro(t, pose) {
      const yaw = pose.hx * 11 * RAD, pitch = -pose.hy * 7 * RAD;
      caixa.style.transform = `rotateY(${(pose.hx * 11).toFixed(2)}deg) rotateX(${(-pose.hy * 7).toFixed(2)}deg)`;
      cabeca.setAttribute('transform', `translate(0 ${(pose.respira || 0).toFixed(2)})`);
      cabelo.setAttribute('transform', `translate(${(-Math.sin(yaw) * 26).toFixed(2)} ${(Math.sin(pitch) * 18).toFixed(2)})`);
      rosto.setAttribute('transform', `translate(${(Math.sin(yaw) * 16).toFixed(2)} ${(-Math.sin(pitch) * 12).toFixed(2)})`);
      // gravação quadro a quadro: a nebulosa anda pelo relógio do quadro, não pelo SMIL
      if (T_FIXO != null && opcoes.nebulosa) {
        const a = (t / 16) * Math.PI * 2;
        turb.setAttribute('baseFrequency', `${(0.0075 + 0.0006 * Math.sin(a)).toFixed(5)} ${(0.0104 + 0.0012 * Math.sin(a * 2 + 1)).toFixed(5)}`);
      }

      const k = T_FIXO != null ? 1 : 0.12;
      for (const c of ['intensidade', 'inclina', 'escala', 'pulso', 'tremor', 'orbita', 'apagado', 'gira']) sigAtual[c] = mistura(sigAtual[c], sigAlvo[c], k);
      const ps = projeta(SIG.x, SIG.y, yaw, pitch);
      const pulso = 1 + sigAtual.pulso * 0.06 * Math.sin(t * Math.PI * 2 * 1.4);
      const tx = sigAtual.tremor * 2.2 * Math.sin(t * 61), ty = sigAtual.tremor * 1.6 * Math.sin(t * 47 + 1);
      sigFora.setAttribute('transform', `translate(${(SIG.x + ps.dx + tx).toFixed(2)} ${(SIG.y + ps.dy + ty).toFixed(2)}) rotate(${(sigAtual.inclina + sigAtual.gira * t * 140).toFixed(2)}) scale(${(SIG.escala * sigAtual.escala * pulso).toFixed(3)})`);
      sig.setAttribute('opacity', limita(sigAtual.intensidade * (1 - 0.75 * sigAtual.apagado), 0, 1).toFixed(3));
      sigOrbita.setAttribute('opacity', limita(sigAtual.orbita, 0, 1).toFixed(2));
      sigOrbita.setAttribute('stroke-dashoffset', (-t * 220 * Math.max(0.3, sigAtual.orbita)).toFixed(1));

      for (const i of instancias) {
        const pr = projeta(i.ax, i.ay, yaw, pitch);
        const tl = t - i.atraso;
        const esc = (i.e.escala || 1) * (i.e.fixo ? 1 : (lib.escala || 1));
        i.g.setAttribute('transform', `translate(${(i.ax + pr.dx * 1.25).toFixed(2)} ${(i.ay + pr.dy * 1.25).toFixed(2)}) scale(${((i.e.espelho ? -1 : 1) * esc).toFixed(3)} ${esc.toFixed(3)})`);
        i.g.style.display = tl < 0 ? 'none' : '';
        if (tl >= 0) i.atualiza(tl);
      }
    }
    return { define, quadro };
  }

  // ---------- página ----------
  function carregaLib(nome) {
    return new Promise((ok, falha) => {
      const s = document.createElement('script');
      s.src = `biblioteca-${nome}.js`;
      s.onload = () => (window.OMNI_QUADRINHOS ? ok(window.OMNI_QUADRINHOS) : falha(new Error('biblioteca sem window.OMNI_QUADRINHOS')));
      s.onerror = () => falha(new Error('biblioteca não encontrada: ' + nome));
      document.head.appendChild(s);
    });
  }

  function cartaoEm(pai, classe) {
    const caixa = document.createElement('div');
    caixa.className = classe;
    const c = document.createElement('div');
    c.className = 'cartao';
    caixa.appendChild(c);
    pai.appendChild(caixa);
    return c;
  }

  carregaLib(LIB).then((lib) => {
    document.getElementById('titulo').textContent = `Omni em quadrinhos — ${lib.nome || LIB}`;
    if (lib.descricao) document.getElementById('nota').textContent = lib.descricao;
    const nomes = Object.keys(lib.expressoes || {});
    const cenas = [];

    if (consulta.has('grade')) {
      document.body.classList.add('modo-grade');
      const grade = document.getElementById('grade');
      nomes.forEach((nome, i) => {
        const fig = document.createElement('figure');
        const c = cartaoEm(fig, 'celula');
        const cena = criaCena(c, { id: 'g' + i, nebulosa: false });
        cena.define(nome, lib);
        cenas.push({ cena, inicio: 0 });
        const cap = document.createElement('figcaption');
        cap.textContent = nome;
        fig.appendChild(cap);
        grade.appendChild(fig);
      });
      const mini = document.getElementById('mini');
      nomes.forEach((nome, i) => {
        const fig = document.createElement('figure');
        const c = cartaoEm(fig, 'pequena');
        const cena = criaCena(c, { id: 'm' + i, nebulosa: false });
        cena.define(nome, lib);
        cenas.push({ cena, inicio: 0 });
        mini.appendChild(fig);
      });
    } else {
      if (consulta.has('grande')) document.body.classList.add('modo-grande');
      const c = cartaoEm(document.getElementById('palco'), 'principal');
      const cena = criaCena(c, { id: 'p', nebulosa: true });
      const ini = consulta.get('expr') || nomes[0];
      cena.define(ini, lib);
      const item = { cena, inicio: 0, principal: true };
      cenas.push(item);
      const botoes = document.getElementById('botoes');
      for (const nome of nomes) {
        const b = document.createElement('button');
        b.textContent = nome;
        if (nome === ini) b.className = 'on';
        b.onclick = () => {
          for (const x of botoes.children) x.className = '';
          b.className = 'on';
          cena.define(nome, lib);
          item.inicio = performance.now() / 1000;
        };
        botoes.appendChild(b);
      }
      window.omni = { expressao: (n) => { cena.define(n, lib); item.inicio = performance.now() / 1000; } };
      if (consulta.has('demo')) {
        let i = Math.max(0, nomes.indexOf(ini));
        setInterval(() => { i = (i + 1) % nomes.length; botoes.children[i].click(); }, 4200);
      }
    }

    // pose: cabeça acompanha o mouse devagar
    const olhar = consulta.get('olhar') ? consulta.get('olhar').split(',').map(Number) : null;
    const pose = { hx: olhar ? olhar[0] * 0.6 : 0, hy: olhar ? olhar[1] * 0.6 : 0, respira: 0 };
    let alvo = [pose.hx, pose.hy];
    window.addEventListener('mousemove', (ev) => {
      if (olhar) return;
      alvo = [limita((ev.clientX / innerWidth - 0.3) * 1.6, -1, 1) * 0.6, limita((ev.clientY / innerHeight - 0.45) * 1.6, -1, 1) * 0.6];
    });
    const t0 = performance.now() / 1000;
    for (const c of cenas) c.inicio = t0;
    function quadro() {
      const agora = performance.now() / 1000;
      if (T_FIXO == null) {
        pose.hx = mistura(pose.hx, alvo[0], 0.06);
        pose.hy = mistura(pose.hy, alvo[1], 0.06);
        pose.respira = Math.sin((agora - t0) * 1.15) * 2.4;
      }
      for (const c of cenas) {
        const t = T_FIXO != null ? T_FIXO : (consulta.has('vivo') && !c.principal ? (agora - c.inicio) % 5 : agora - c.inicio);
        c.cena.quadro(t, c.principal ? pose : { hx: 0, hy: 0, respira: 0 });
      }
      if (T_FIXO == null) requestAnimationFrame(quadro);
    }
    quadro();
    // gravador: renderiza um instante exato, com a cabeça balançando de leve
    window.omniRender = (t) => {
      const p = { hx: 0.22 * Math.sin(t * 0.9), hy: 0.14 * Math.sin(t * 0.6 + 1), respira: Math.sin(t * 1.15) * 2.4 };
      for (const c of cenas) c.cena.quadro(t, c.principal ? p : { hx: 0, hy: 0, respira: 0 });
    };
    if (consulta.has('rotulo')) {
      const r = document.createElement('div');
      r.className = 'rotulo';
      r.textContent = consulta.get('expr') || nomes[0];
      document.querySelector('.principal').appendChild(r);
    }
    document.body.dataset.pronto = '1';
  }).catch((e) => {
    const d = document.createElement('div');
    d.className = 'erro';
    d.textContent = String(e.message || e);
    document.body.appendChild(d);
  });
})();
