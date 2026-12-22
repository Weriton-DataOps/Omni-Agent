'use strict';

// C · Incenso no teto. A ilha está colada na borda de cima da tela, então a fumaça que sobe do sigilo
// bate num teto de verdade. Em vez de brigar com isso, a variante usa: fios finos e contínuos (linhas
// de fumaça, como incenso ou vela recém-apagada) nascem na haste e na lâmina, contornam o anel, sobem,
// achatam no teto e escorrem para as orelhas, afinando até sumir.
//
// Cada fio é uma "linha de emissão" (streakline): a fonte solta um ponto a cada intervalo num buffer
// circular de N pontos, e todos os pontos são carregados por um campo de velocidade que muda no tempo.
// Ligar os pontos em ordem de nascimento desenha exatamente o que a fumaça desenha no ar: o desvio
// de agora vira a curva que sobe depois. Por isso o fio serpenteia e se enrola sozinho, sem animação
// desenhada à mão, e o número de pontos é fixo (o mais velho é reciclado): nada acumula, nada reseta.
//
// O campo tem quatro partes: empuxo para cima (some perto do teto), espalhamento para os lados no
// teto, um rotacional de senos (sem divergência, dá redemoinho em vez de "chuvisco") e o anel como
// obstáculo: a fumaça desliza pela borda dele em vez de entrar, então o núcleo nunca fica coberto.
(() => {
  const B = window.OmniBancada;
  const N = 54;          // pontos por fio: ~1 px entre pontos, linha lisa mesmo na lupa
  const TRECHO = 3;      // segmentos por traço: menos chamadas de stroke, degrau de alfa invisível
  const TETO = 2.2;      // y onde a fumaça assenta (px lógicos); acima disso só o teto
  const PAREDE = 0.9;    // y mínimo: o teto físico, ninguém passa

  const liso = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  function criar({ ctx, W, H }) {
    const cx = W / 2;
    // fontes: a haste solta um fio no alto (o pavio da vela), a lâmina solta os de baixo. alt é a
    // altura na lâmina em unidades de R abaixo do centro do anel; lado diz por onde o fio contorna o
    // anel. Os dois últimos só aparecem quando a ilha acorda.
    const defs = [
      { haste: true, lado: 0, extra: false },
      { alt: 2.45, lado: -1, extra: false },
      { alt: 2.15, lado: 1, extra: false },
      { alt: 1.75, lado: -1, extra: true },
      { alt: 2.75, lado: 1, extra: true },
    ];
    const fios = defs.map((d) => ({
      ...d,
      x: new Float32Array(N), y: new Float32Array(N),
      vx: new Float32Array(N), vy: new Float32Array(N),
      idade: new Float32Array(N), dens: new Float32Array(N),
      cab: 0, cheio: 0, acum: 0, giro: 0,
      fase: Math.random() * 100, fase2: Math.random() * 100,
    }));
    // fases do campo: cada palco tem a sua, então os três não ficam em sincronia artificial
    const f1 = Math.random() * 6.28, f2 = Math.random() * 6.28, f3 = Math.random() * 6.28;
    let tempo = Math.random() * 50;
    let aquecido = false;
    let corCache = '', corQuente = '', corFria = '';
    const pts = new Float32Array((N + 1) * 4); // x, y, alfa, largura do fio montado para desenhar

    // Parâmetros que dependem da energia: o lampião baixo (0) e acordado (1).
    function regime(p) {
      const e = p.energia;
      return {
        e,
        V: 8 + 9 * e,                     // empuxo, px/s
        T: 7 + 9 * e,                     // turbulência, px/s (da ordem do empuxo: é o que enrola)
        intervalo: 0.115 - 0.05 * e,      // s entre pontos emitidos (define a vida: N × intervalo)
      };
    }

    function fonte(f, g) {
      if (f.haste) return { x: g.cx, y: g.haste.y0 - 0.4 };
      return { x: g.cx + f.lado * 1.1, y: g.cy + f.alt * g.R };
    }

    // Velocidade do ar em (x, y). Devolve em saida[0], saida[1] para não alocar por ponto.
    const saida = [0, 0];
    function campo(x, y, idade, ix, iy, f, g, r) {
      const { V, T } = r;
      const dx = x - cx;
      const ax = Math.abs(dx);
      // empuxo: forte embaixo, some nos últimos 8 px antes do teto
      const sobe = liso(TETO, TETO + 8, y);
      // o impulso (ix, iy) é o que o ponto trouxe da fonte; também para no teto
      let vx = ix;
      let vy = -V * sobe + iy * (iy < 0 ? sobe : 1);
      // no teto o ar empurrado para cima só tem para onde ir: para os lados, para longe do meio
      const lado = Math.max(-1, Math.min(1, dx / 3));
      vx += lado * V * 1.1 * (1 - sobe);
      // perto da parede lateral a camada do teto escorre um pouco para baixo (a orelha arredonda)
      vy += V * 0.4 * liso(W / 2 - 10, W / 2 - 2, ax) * (1 - sobe * 0.6);
      // redemoinho: rotacional de uma função de corrente feita de senos. Laminar perto da fonte
      // (como a fumaça de vela, que sobe reta antes de quebrar), solto depois.
      const lam = T * liso(0.15, 1.2, idade);
      if (lam > 0) {
        const t = tempo;
        // as fases em y andam para cima com o tempo: os redemoinhos sobem junto com a fumaça
        const a = 0.5 * x + 0.8 * t + f1, b = 0.38 * y + 0.9 * t + f2, c = 0.3 * x - 0.45 * y + 1.2 * t + f3;
        const sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b), cb = Math.cos(b), cc = Math.cos(c);
        // ψ = sin a·sin b + 0,8·sin c ; v = (∂ψ/∂y, −∂ψ/∂x), escalado para ~1 de pico
        vx += lam * 1.6 * (0.38 * sa * cb - 0.8 * 0.45 * cc);
        // no teto a componente vertical cai (a fumaça não atravessa), mas não zera: a camada rola
        vy -= lam * 1.6 * (0.5 * ca * sb + 0.8 * 0.3 * cc) * (0.55 + 0.45 * sobe);
      }
      // obstáculo: o anel (com folga). Tira a componente que entra e troca por deslize tangente,
      // para o lado do fio; dentro da folga, empurra para fora.
      const ox = dx, oy = y - g.cy;
      const d = Math.hypot(ox, oy) || 0.001;
      const raio = 1.32 * g.R;
      if (d < raio * 1.7) {
        const ux = ox / d, uy = oy / d;
        const w = 1 - liso(raio, raio * 1.7, d);
        const vn = vx * ux + vy * uy;
        if (vn < 0) {
          vx -= ux * vn * w;
          vy -= uy * vn * w;
          const s = f.lado || (dx >= 0 ? 1 : -1);
          const tx = s > 0 ? uy : -uy, ty = s > 0 ? -ux : ux;
          vx += tx * -vn * w;
          vy += ty * -vn * w;
        }
        if (d < raio) {
          vx += ux * (raio - d) * 5;
          vy += uy * (raio - d) * 5;
        }
      }
      saida[0] = vx;
      saida[1] = vy;
    }

    function emitir(f, g, r) {
      const i = f.cab;
      const s = fonte(f, g);
      f.x[i] = s.x;
      f.y[i] = s.y;
      if (f.haste) {
        // o pavio balança devagar para um lado e para o outro: escolhe um lado do teto por vez,
        // e no tempo os dois lados recebem o mesmo tanto
        const balanco = Math.sin(tempo * 0.47 + f.fase) * 0.7 + Math.sin(tempo * 0.21 + f.fase2) * 0.5;
        f.vx[i] = balanco * r.V * 0.6;
        f.vy[i] = 0;
      } else {
        // a fonte oscila de lado: é essa oscilação que vira a serpente subindo pelo fio
        const onda = Math.sin(f.giro + f.fase) * (0.65 + 0.35 * Math.sin(tempo * 0.37 + f.fase2));
        f.vx[i] = f.lado * r.V * 0.35 + onda * r.V * (1.0 - 0.35 * r.e);
        f.vy[i] = 0;
      }
      f.idade[i] = 0;
      // densidade de nascimento: o fio engrossa e afina em ondas que sobem com ele; às vezes quase
      // some e o fio parece se partir, como fumaça de verdade
      const pulso = Math.sin(tempo * 1.9 + f.fase) * Math.sin(tempo * 0.73 + f.fase2);
      f.dens[i] = Math.min(1, Math.max(0.06, 0.66 + 0.6 * pulso));
      f.cab = (i + 1) % N;
      if (f.cheio < N) f.cheio++;
    }

    function passo(dt, p, g, r) {
      tempo += dt;
      // o impulso da fonte se dissipa devagar: é a memória que desenha a serpente
      const dissipa = Math.exp(-dt * 1.3);
      const raioAnel = 1.12 * g.R;
      for (const f of fios) {
        // fase da oscilação da fonte, proporcional ao empuxo: o comprimento de onda da serpente
        // (empuxo / frequência) fica o mesmo em repouso e no hover, só anda mais rápido
        f.giro = (f.giro + dt * 0.45 * r.V) % (Math.PI * 2);
        f.acum += dt;
        let guarda = 4;
        while (f.acum >= r.intervalo && guarda-- > 0) {
          f.acum -= r.intervalo;
          emitir(f, g, r);
        }
        if (f.acum > r.intervalo) f.acum = 0;
        for (let k = 0; k < f.cheio; k++) {
          f.idade[k] += dt;
          campo(f.x[k], f.y[k], f.idade[k], f.vx[k], f.vy[k], f, g, r);
          f.vx[k] *= dissipa;
          f.vy[k] *= dissipa;
          let x = f.x[k] + saida[0] * dt;
          let y = f.y[k] + saida[1] * dt;
          if (y < PAREDE) y = PAREDE;
          // trava dura do anel: o deslize do campo cuida do caso comum, mas um impulso forte ainda
          // atravessaria. Quem entra volta para a borda e perde o impulso que apontava para dentro.
          const ox = x - g.cx, oy = y - g.cy;
          const d2 = ox * ox + oy * oy;
          if (d2 < raioAnel * raioAnel) {
            const d = Math.sqrt(d2) || 0.001;
            const ux = ox / d, uy = oy / d;
            x = g.cx + ux * raioAnel;
            y = g.cy + uy * raioAnel;
            const vn = f.vx[k] * ux + f.vy[k] * uy;
            if (vn < 0) { f.vx[k] -= vn * ux; f.vy[k] -= vn * uy; }
          }
          f.x[k] = x;
          f.y[k] = y;
        }
      }
    }

    function desenhar(p, g, r) {
      if (p.cor !== corCache) {
        corCache = p.cor;
        corQuente = B.clarear(p.cor, 0.45);
        corFria = B.clarear(p.cor, 0.12);
      }
      const e = r.e;
      const vida = N * r.intervalo;
      const dens = Math.min(1.4, 0.5 + 0.5 * p.densidade);
      const largura = (0.42 + 0.25 * e) * (0.85 + 0.15 * p.densidade);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      for (const f of fios) {
        const presenca = f.extra ? liso(0.15, 0.85, e) : 1;
        if (presenca <= 0.01 || f.cheio < 2) continue;
        // monta o fio da fonte (agora) até o ponto mais velho: x, y, alfa, largura relativa
        const s = fonte(f, g);
        pts[0] = s.x; pts[1] = s.y; pts[2] = 0; pts[3] = 1;
        let n = 1;
        for (let j = 1; j <= f.cheio; j++) {
          const k = (f.cab - j + N) % N;
          const u = f.idade[k] / vida;
          const y = f.y[k];
          const ax = Math.abs(f.x[k] - cx);
          // nasce transparente (não desenha galho no sigilo), morre longo; some antes da borda
          // lateral e antes do fundo arredondado
          let a = liso(0, 0.16, u) * (1 - liso(0.42, 1, u));
          a *= 1 - liso(W / 2 - 8, W / 2 - 1.5, ax);
          a *= 1 - liso(H - 9, H - 4, y);
          // no teto o fio achata: fica largo e ralo, como a fumaça que se espalha numa laje
          const laje = 1 - liso(TETO + 0.5, TETO + 5, y);
          pts[n * 4] = f.x[k];
          pts[n * 4 + 1] = y;
          pts[n * 4 + 2] = a * f.dens[k] * (1 - 0.5 * laje);
          pts[n * 4 + 3] = (1 + 2.2 * u) * (1 + 1.4 * laje);
          n++;
        }
        const forca = presenca * dens * (0.8 + 0.12 * e);
        // duas passadas: véu largo e fraco (o volume da fumaça) e o fio fino por cima
        for (let passada = 0; passada < 2; passada++) {
          const veu = passada === 0;
          if (veu) ctx.strokeStyle = p.cor;
          for (let s0 = 0; s0 < n - 1; s0 += TRECHO) {
            const s1 = Math.min(n - 1, s0 + TRECHO);
            let a = 0, wr = 0;
            for (let q = s0; q <= s1; q++) { a += pts[q * 4 + 2]; wr += pts[q * 4 + 3]; }
            a /= s1 - s0 + 1;
            wr /= s1 - s0 + 1;
            if (a < 0.01) continue;
            const um = (s0 + s1) / 2 / N;
            const w = largura * wr;
            if (veu) {
              ctx.globalAlpha = Math.min(1, a * forca * 0.12);
              ctx.lineWidth = w * 3;
            } else {
              // perto da fonte o fio é mais claro (quente); depois esfria para a cor
              ctx.strokeStyle = um < 0.22 ? corQuente : corFria;
              ctx.globalAlpha = Math.min(1, a * forca * (0.66 - 0.3 * um));
              ctx.lineWidth = w;
            }
            ctx.beginPath();
            // curva pelos pontos médios: começa e termina em meios, então trechos vizinhos colam
            if (s0 === 0) ctx.moveTo(pts[0], pts[1]);
            else ctx.moveTo((pts[(s0 - 1) * 4] + pts[s0 * 4]) / 2, (pts[(s0 - 1) * 4 + 1] + pts[s0 * 4 + 1]) / 2);
            for (let q = s0; q < s1; q++) {
              const o = q * 4;
              ctx.quadraticCurveTo(pts[o], pts[o + 1], (pts[o] + pts[o + 4]) / 2, (pts[o + 1] + pts[o + 5]) / 2);
            }
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    return {
      quadro(dt, agora, p) {
        const g = B.encaixe(W, H, p.escala);
        const r = regime(p);
        // aquece a simulação antes do primeiro quadro: a ilha já abre com fumaça no teto, e o modo
        // reduzido ganha um quadro parado bonito em vez de fios nascendo
        if (!aquecido) {
          for (let i = 0; i < 360; i++) passo(1 / 60, p, g, r);
          aquecido = true;
        }
        if (!p.reduzido) passo(Math.min(0.05, dt / 1000), p, g, r);
        ctx.clearRect(0, 0, W, H);
        desenhar(p, g, r);
        // o sigilo por cima de tudo: a fumaça passa atrás, nunca sobre o traço
        B.sigilo(ctx, g, { cor: p.cor, brilho: 0.5 + 0.45 * r.e, traco: Math.max(1.15, 0.1 * g.R) });
      },
    };
  }

  B.registrar({
    id: 'c',
    nome: 'C · Incenso no teto',
    ideia: 'Fios de incenso nascem na haste e na lâmina, contornam o anel, batem no teto da tela e escorrem para as orelhas.',
    criar,
  });
})();
