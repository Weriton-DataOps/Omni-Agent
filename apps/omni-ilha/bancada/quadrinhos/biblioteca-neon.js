'use strict';
// Figurinhas de quadrinho do Omni: contorno de tinta escura por baixo, traço neon com bloom por cima.
// Cada fábrica desenha em volta de (0,0) e devolve atualiza(t), com t em segundos desde a entrada.
(function () {
  const E = {};
  const TAU = Math.PI * 2;
  const f = (n) => n.toFixed(2);
  const ESTRELA = 'M0,-24 C2,-6 6,-2 24,0 C6,2 2,6 0,24 C-2,6 -6,2 -24,0 C-6,-2 -2,-6 0,-24 Z';
  const ESCURO = 'rgba(5,10,28,0.92)';

  function entrada(ctx, t, extra) {
    ctx.g.setAttribute('transform', `scale(${f(Math.max(0.001, ctx.pop(t, 0.32)))})${extra || ''}`);
    ctx.g.setAttribute('opacity', f(ctx.entra(t, 0.12)));
  }

  // Nuvem de quadrinho: arcos para fora ao redor de uma elipse.
  function nuvem(rx, ry, n) {
    const p = [];
    for (let i = 0; i < n; i++) p.push([Math.cos((i / n) * TAU) * rx, Math.sin((i / n) * TAU) * ry]);
    let d = `M${f(p[0][0])},${f(p[0][1])}`;
    for (let i = 1; i <= n; i++) {
      const [x, y] = p[i % n], [px, py] = p[i - 1];
      const r = Math.hypot(x - px, y - py) * 0.62;
      d += ` A${f(r)},${f(r)} 0 0 1 ${f(x)},${f(y)}`;
    }
    return d + ' Z';
  }

  // 💢 veia de raiva: quatro cantos curvos virados para o centro
  E.veia = (ctx, e) => {
    const cor = e.cor || ctx.cores.brasa;
    for (let i = 0; i < 4; i++) {
      const q = ctx.el('g', { transform: `rotate(${i * 90})` }, ctx.g);
      ctx.tinta(q, 'path', { d: 'M9,-36 Q9,-9 36,-9' }, { cor, largura: 7, contornoExtra: 7 });
    }
    return (t) => {
      const bate = 1 + 0.16 * Math.pow(Math.max(0, ctx.onda(t, 1.4)), 6);
      entrada(ctx, t, ` scale(${f(bate)})`);
    };
  };

  // gota de suor
  E.gota = (ctx, e) => {
    const g = ctx.el('g', {}, ctx.g);
    ctx.tinta(g, 'path', { d: 'M0,-38 C7,-22 22,-6 22,10 C22,24 12,33 0,33 C-12,33 -22,24 -22,10 C-22,-6 -7,-22 0,-38 Z' },
      { cor: e.cor || '#8fd8ff', largura: 4.5, fundo: 'rgba(8,30,80,0.95)', preenche: 'rgba(40,140,255,0.16)' });
    ctx.tinta(g, 'path', { d: 'M-11,8 C-11,17 -6,23 1,24' }, { cor: ctx.cores.nucleo, largura: 3, contorno: false });
    return (t) => {
      entrada(ctx, t);
      g.setAttribute('transform', `translate(0 ${f(6 * Math.sin(t * 2.1))})`);
    };
  };

  E.interrogacao = (ctx, e) => {
    ctx.texto(ctx.g, '?', { tamanho: e.tamanho || 128, cor: e.cor || ctx.cores.neon });
    return (t) => entrada(ctx, t, ` rotate(${f(10 * ctx.onda(t, 0.55))})`);
  };

  E.exclamacao = (ctx, e) => {
    ctx.texto(ctx.g, e.dupla ? '!!' : '!', { tamanho: e.tamanho || 136, cor: e.cor || ctx.cores.ambar });
    return (t) => {
      const sacode = t < 0.7 ? 9 * Math.sin(t * 55) * (1 - t / 0.7) : 0;
      entrada(ctx, t, ` rotate(${f(sacode + 8)})`);
    };
  };

  E.zzz = (ctx, e) => {
    const zs = [0, 1, 2].map(() => ctx.texto(ctx.g, 'Z', { tamanho: 64, cor: e.cor || ctx.cores.violeta, contorno: 8 }));
    return (t) => {
      ctx.g.setAttribute('opacity', f(ctx.entra(t, 0.4)));
      zs.forEach((z, i) => {
        const fase = (t * 0.36 + i / 3) % 1;
        const x = -30 + fase * 90 + 10 * Math.sin(fase * TAU);
        z.setAttribute('transform', `translate(${f(x)} ${f(40 - fase * 150)}) rotate(-12) scale(${f(0.5 + fase * 0.75)})`);
        z.setAttribute('opacity', f(Math.sin(fase * Math.PI)));
      });
    };
  };

  // faíscas de quatro pontas (kira)
  E.faiscas = (ctx, e) => {
    const cor = e.cor || ctx.cores.nucleo;
    const pts = e.pontos || [[0, 0, 1], [44, -36, 0.55], [-30, -50, 0.42], [30, 36, 0.35]];
    const es = pts.map(([x, y, s], i) => {
      const g = ctx.el('g', {}, ctx.g);
      ctx.tinta(g, 'path', { d: ESTRELA }, { cor, largura: 2, preenche: cor, halo: e.halo || ctx.cores.halo, contornoExtra: 4 });
      return { g, x, y, s, fase: i * 0.37 };
    });
    return (t) => {
      entrada(ctx, t);
      for (const s of es) {
        const k = s.s * (0.55 + 0.45 * Math.abs(Math.sin((t * 1.3 + s.fase) * Math.PI)));
        s.g.setAttribute('transform', `translate(${s.x} ${s.y}) rotate(${f(t * 40 * (s.fase + 0.3))}) scale(${f(k)})`);
      }
    };
  };

  // emanata: tracinhos de reação saindo de um ponto
  E.choque = (ctx, e) => {
    const dir = e.dir == null ? -90 : e.dir;
    const cor = e.cor || ctx.cores.neon;
    const gs = (e.angulos || [-38, 0, 38]).map((a, i, todos) => {
      const rot = ctx.el('g', { transform: `rotate(${dir + a})` }, ctx.g);
      const g = ctx.el('g', {}, rot);
      ctx.tinta(g, 'line', { x1: 0, y1: 0, x2: i === (todos.length >> 1) ? 50 : 38, y2: 0 }, { cor, largura: 6 });
      return g;
    });
    return (t) => {
      entrada(ctx, t);
      gs.forEach((g, i) => g.setAttribute('transform', `translate(${f(18 + 10 * Math.max(0, ctx.onda(t, 1.2, i * 0.15)))} 0)`));
    };
  };

  // linhas de foco/impacto em volta da cabeça
  E.foco = (ctx, e) => {
    const sorte = ctx.sorteio(e.seed || 9);
    const cor = e.cor || ctx.cores.neon;
    const n = e.n || 36, r0 = e.r0 || 330, r1 = e.r1 || 450;
    const grupo = ctx.el('g', { filter: ctx.brilhoCor(ctx.cores.halo, 0.5) }, ctx.g);
    const ls = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + sorte() * 0.1;
      const ini = r0 + sorte() * 50, fim = r1 + sorte() * 90;
      const l = ctx.el('line', {
        x1: f(Math.cos(a) * ini), y1: f(Math.sin(a) * ini * 1.2), x2: f(Math.cos(a) * fim), y2: f(Math.sin(a) * fim * 1.2),
        stroke: cor, 'stroke-width': f(1.5 + sorte() * 3.5), 'stroke-linecap': 'round',
      }, grupo);
      ls.push({ l, fase: sorte() });
    }
    return (t) => {
      ctx.g.setAttribute('opacity', f(ctx.entra(t, 0.15)));
      ctx.g.setAttribute('transform', `scale(${f(1.08 - 0.08 * ctx.entra(t, 0.3))})`);
      for (const x of ls) x.l.setAttribute('opacity', f(0.3 + 0.7 * Math.abs(Math.sin((t * 2.4 + x.fase) * Math.PI))));
    };
  };

  E.espiral = (ctx, e) => {
    let d = '';
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * TAU * 2.6, r = 3 + i * 0.42;
      d += (i ? 'L' : 'M') + f(Math.cos(a) * r) + ',' + f(Math.sin(a) * r);
    }
    const g = ctx.el('g', {}, ctx.g);
    ctx.tinta(g, 'path', { d }, { cor: e.cor || ctx.cores.violeta, largura: 4.5 });
    return (t) => { entrada(ctx, t); g.setAttribute('transform', `rotate(${f(t * 260)})`); };
  };

  // estrelinhas orbitando a cabeça (tontura)
  E.orbita = (ctx, e) => {
    const rx = e.rx || 190, ry = e.ry || 44;
    const cor = e.cor || ctx.cores.ambar;
    ctx.el('ellipse', { rx, ry, fill: 'none', stroke: cor, 'stroke-width': 2, 'stroke-dasharray': '3 12', opacity: 0.55, filter: ctx.brilhoCor(cor, 0.6) }, ctx.g);
    const es = [0, 1, 2].map(() => {
      const g = ctx.el('g', {}, ctx.g);
      ctx.tinta(g, 'path', { d: ESTRELA }, { cor, largura: 2, preenche: cor, contornoExtra: 4 });
      return g;
    });
    return (t) => {
      ctx.g.setAttribute('opacity', f(ctx.entra(t, 0.3)));
      es.forEach((g, i) => {
        const a = t * 2.4 + (i * TAU) / 3, z = Math.sin(a);
        g.setAttribute('transform', `translate(${f(Math.cos(a) * rx)} ${f(z * ry)}) scale(${f(0.55 + 0.3 * z)})`);
        g.setAttribute('opacity', f(0.45 + 0.55 * (z + 1) / 2));
      });
    };
  };

  // balão de pensamento com reticências
  E.pensamento = (ctx, e) => {
    const cor = e.cor || ctx.cores.neon;
    const g = ctx.el('g', {}, ctx.g);
    for (const [x, y, r] of [[-104, 104, 9], [-72, 70, 14]]) {
      ctx.tinta(ctx.el('g', { transform: `translate(${x} ${y})` }, g), 'circle', { r }, { cor, largura: 3.5, fundo: ESCURO });
    }
    const nv = ctx.el('g', {}, g);
    ctx.tinta(nv, 'path', { d: nuvem(e.rx || 92, e.ry || 62, 9) }, { cor, largura: 4, fundo: ESCURO });
    const pontos = [-28, 0, 28].map((x) => ctx.el('circle', { cx: x, cy: 0, r: 7.5, fill: ctx.cores.nucleo, filter: ctx.brilhoCor(ctx.cores.halo, 0.6) }, nv));
    return (t) => {
      entrada(ctx, t);
      nv.setAttribute('transform', `translate(0 ${f(3 * Math.sin(t * 1.3))})`);
      pontos.forEach((p, i) => p.setAttribute('cy', f(-9 * Math.max(0, Math.sin((t * 1.6 - i * 0.22) * TAU)))));
    };
  };

  E.lampada = (ctx, e) => {
    const cor = e.cor || ctx.cores.ambar;
    const g = ctx.el('g', {}, ctx.g);
    ctx.tinta(g, 'path', { d: 'M-15,22 C-15,8 -30,0 -30,-20 C-30,-40 -16,-52 0,-52 C16,-52 30,-40 30,-20 C30,0 15,8 15,22 Z' },
      { cor, largura: 4.5, fundo: 'rgba(40,26,0,0.92)' });
    ctx.tinta(g, 'path', { d: 'M-13,32 L13,32 M-10,41 L10,41' }, { cor, largura: 4 });
    ctx.tinta(g, 'path', { d: 'M-9,8 L-5,-22 L3,-10 L9,-28' }, { cor: '#fff3d0', largura: 2.5, contorno: false, halo: cor });
    const raios = ctx.el('g', {}, ctx.g);
    for (const a of [-160, -125, -90, -55, -20]) {
      const r = ctx.el('g', { transform: `translate(0 -20) rotate(${a}) translate(46 0)` }, raios);
      ctx.tinta(r, 'line', { x1: 0, y1: 0, x2: 20, y2: 0 }, { cor, largura: 5 });
    }
    return (t) => {
      entrada(ctx, t);
      const liga = t < 0.55 ? (Math.sin(t * 48) > 0 ? 1 : 0.15) : 1;
      raios.setAttribute('opacity', f(liga * (0.75 + 0.25 * Math.sin(t * 5))));
    };
  };

  // vapor de raiva saindo para fora (espelho: true para o lado esquerdo)
  E.vapor = (ctx, e) => {
    const cor = e.cor || '#ffb8a8';
    const sopros = [0, 1, 2].map(() => {
      const g = ctx.el('g', {}, ctx.g);
      ctx.tinta(g, 'path', { d: nuvem(24, 17, 6) }, { cor, largura: 3.5, fundo: 'rgba(40,8,6,0.85)', halo: ctx.cores.brasa });
      return g;
    });
    return (t) => {
      ctx.g.setAttribute('opacity', f(ctx.entra(t, 0.2)));
      sopros.forEach((g, i) => {
        const fase = (t * 0.9 + i / 3) % 1;
        g.setAttribute('transform', `translate(${f(fase * 80)} ${f(-fase * 64)}) scale(${f(0.4 + fase * 0.9)})`);
        g.setAttribute('opacity', f(Math.sin(fase * Math.PI)));
      });
    };
  };

  E.nota = (ctx, e) => {
    const cor = e.cor || ctx.cores.violeta;
    const g = ctx.el('g', {}, ctx.g);
    ctx.tinta(g, 'path', { d: 'M8,22 L8,-34 C18,-26 30,-22 30,-8' }, { cor, largura: 4.5 });
    ctx.tinta(g, 'ellipse', { cx: -3, cy: 24, rx: 13, ry: 9, transform: 'rotate(-20 -3 24)' }, { cor, largura: 3, preenche: cor });
    return (t) => {
      entrada(ctx, t);
      g.setAttribute('transform', `translate(0 ${f(-8 * Math.sin(t * 1.8))}) rotate(${f(10 * Math.sin(t * 1.8 + 1))})`);
    };
  };

  // linhas de desânimo/suspeita caindo pela testa (deixam o centro livre para o sigilo)
  E.sombra = (ctx, e) => {
    const cor = e.cor || ctx.cores.violeta;
    const xs = e.xs || [-112, -86, -60, 60, 86, 112];
    const g = ctx.el('g', { filter: ctx.brilhoCor(cor, 0.5) }, ctx.g);
    const ls = xs.map((x, i) => ctx.el('line', {
      x1: x, y1: -70, x2: x, y2: 30 - Math.abs(x) * 0.4 + (i % 2) * 20,
      stroke: cor, 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-dasharray': '20 11',
    }, g));
    return (t) => {
      ctx.g.setAttribute('opacity', f(0.85 * ctx.entra(t, 0.5)));
      ls.forEach((l) => l.setAttribute('stroke-dashoffset', f(-t * 32)));
    };
  };

  // cantos de mira + linha de varredura
  E.hud = (ctx, e) => {
    const cor = e.cor || ctx.cores.verde;
    const w = e.w || 205, h = e.h || 262, k = 46;
    const cantos = ctx.el('g', {}, ctx.g);
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.tinta(cantos, 'path', { d: `M${sx * w},${sy * (h - k)} L${sx * w},${sy * h} L${sx * (w - k)},${sy * h}` }, { cor, largura: 4 });
    }
    const varre = ctx.el('g', {}, ctx.g);
    ctx.el('line', { x1: -w + 18, y1: 0, x2: w - 18, y2: 0, stroke: cor, 'stroke-width': 2.5, filter: ctx.brilhoCor(cor, 0.7) }, varre);
    for (const x of [-w + 18, w - 18]) ctx.el('circle', { cx: x, cy: 0, r: 4, fill: cor, filter: ctx.brilhoCor(cor, 0.7) }, varre);
    return (t) => {
      ctx.g.setAttribute('opacity', f(ctx.entra(t, 0.2)));
      cantos.setAttribute('transform', `scale(${f(1.18 - 0.18 * ctx.entra(t, 0.35))})`);
      varre.setAttribute('transform', `translate(0 ${f(Math.sin(t * 1.6) * (h - 40))})`);
      varre.setAttribute('opacity', f(t < 0.35 ? 0 : 1));
    };
  };

  // balão de fala com onda sonora
  E.balao = (ctx, e) => {
    const cor = e.cor || ctx.cores.neon;
    const g = ctx.el('g', {}, ctx.g);
    ctx.tinta(g, 'path', { d: 'M-70,-40 Q-70,-62 -48,-62 L58,-62 Q80,-62 80,-40 L80,6 Q80,28 58,28 L-20,28 L-56,58 L-40,28 L-48,28 Q-70,28 -70,6 Z' },
      { cor, largura: 4, fundo: ESCURO });
    const barras = [-46, -30, -14, 2, 18, 34, 50].map((x) => ctx.el('rect', {
      x: x - 4, y: -21, width: 8, height: 8, rx: 4, fill: ctx.cores.nucleo, filter: ctx.brilhoCor(ctx.cores.halo, 0.5),
    }, g));
    return (t) => {
      entrada(ctx, t);
      barras.forEach((b, i) => {
        const h = 8 + 34 * Math.abs(Math.sin(t * 7 + i * 1.3) * Math.sin(t * 3.1 + i * 0.7));
        b.setAttribute('height', f(h));
        b.setAttribute('y', f(-17 - h / 2));
      });
    };
  };

  window.OMNI_QUADRINHOS = {
    nome: 'neon de gibi',
    escala: 1.6,
    descricao: 'Rosto liso como foi criado. A emoção é pós-produção: figurinhas de quadrinho em traço neon e o sigilo reagindo (cor, tremor, giro, órbita).',
    elementos: E,
    expressoes: {
      neutro: { elementos: [] },
      surpreso: { sigilo: { escala: 1.12, pulso: 1 }, elementos: [
        { tipo: 'foco', ancora: 'rosto', dy: -30, fixo: true },
        { tipo: 'exclamacao', ancora: 'acimaDir', dx: -30, dy: 50 },
        { tipo: 'choque', ancora: 'temporaEsq', dx: -50, dy: -40, dir: -125 },
      ] },
      pensando: { sigilo: { orbita: 1 }, elementos: [
        { tipo: 'pensamento', ancora: 'acimaDir', dx: 10, dy: 40 },
      ] },
      ideia: { sigilo: { cor: '#fff3d0', halo: '#ffb020', pulso: 1 }, elementos: [
        { tipo: 'lampada', ancora: 'acima', dy: 40, escala: 1.2 },
        { tipo: 'faiscas', ancora: 'acimaDir', dx: -60, dy: 110, escala: 0.7, atraso: 0.25 },
      ] },
      feliz: { sigilo: { pulso: 0.6 }, elementos: [
        { tipo: 'faiscas', ancora: 'temporaDir', dx: 70, dy: -50 },
        { tipo: 'faiscas', ancora: 'temporaEsq', dx: -80, dy: 10, escala: 0.7, espelho: true, atraso: 0.12 },
        { tipo: 'nota', ancora: 'acimaDir', dx: -20, dy: 60, atraso: 0.2 },
      ] },
      sarcastico: { sigilo: { inclina: 16 }, elementos: [
        { tipo: 'faiscas', ancora: 'temporaDir', dx: 80, dy: -20, escala: 0.8, pontos: [[0, 0, 1]] },
        { tipo: 'choque', ancora: 'ladoDir', dx: 50, dy: -60, dir: -25, angulos: [-28, 0, 28] },
      ] },
      desconfiado: { sigilo: { inclina: -9, apagado: 0.35 }, elementos: [
        { tipo: 'sombra', ancora: 'sigilo', dy: -20, fixo: true },
        { tipo: 'interrogacao', ancora: 'acimaDir', dx: -40, dy: 70, tamanho: 100 },
      ] },
      bravo: { sigilo: { cor: '#ffe0d8', halo: '#ff3a1c', tremor: 1 }, elementos: [
        { tipo: 'veia', ancora: 'temporaDir', dx: 40, dy: -30, escala: 1.1 },
        { tipo: 'vapor', ancora: 'ladoDir', dx: 40, dy: -20 },
        { tipo: 'vapor', ancora: 'ladoEsq', dx: -40, dy: -20, espelho: true, atraso: 0.2 },
      ] },
      'sem-graça': { sigilo: { inclina: 6, apagado: 0.2 }, elementos: [
        { tipo: 'gota', ancora: 'temporaEsq', dx: -80, dy: 0 },
      ] },
      cansado: { sigilo: { apagado: 0.7, inclina: 12 }, elementos: [
        { tipo: 'sombra', ancora: 'sigilo', dy: -20, cor: '#7a6cff', fixo: true },
        { tipo: 'zzz', ancora: 'acimaDir', dx: -70, dy: 130 },
      ] },
      tonto: { sigilo: { gira: 1, apagado: 0.2 }, elementos: [
        { tipo: 'orbita', ancora: 'acima', dy: 90, fixo: true, rx: 230, ry: 54 },
        { tipo: 'espiral', ancora: 'temporaDir', dx: 80, dy: -60, escala: 0.8 },
      ] },
      escaneando: { sigilo: { cor: '#dfffee', halo: '#21e08a', orbita: 1 }, elementos: [
        { tipo: 'hud', ancora: 'rosto', dy: 5, fixo: true },
      ] },
      falando: { sigilo: { pulso: 1 }, elementos: [
        { tipo: 'balao', ancora: 'ladoDir', dx: 95, dy: 120 },
      ] },
    },
  };
})();
