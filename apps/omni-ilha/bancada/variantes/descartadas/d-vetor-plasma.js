'use strict';

// D · Vórtice: o anel do sigilo é um horizonte de eventos com um disco de acreção em volta.
//
// Cada fio de plasma é uma FUNÇÃO do seu tempo de vida (posição analítica), não um ponto integrado
// quadro a quadro. Isso dá duas coisas de graça:
//   - o rastro é a própria trajetória amostrada para trás no tempo, então vira um filamento curvo,
//     liso e contínuo, sem buffer de rastro (e sem o resíduo fantasma que o esmaecimento de 8 bits
//     deixa num canvas offscreen);
//   - o tempo corre num relógio de fase (tau) cuja velocidade sobe com a energia. No hover o vórtice
//     acelera sem nenhum salto: muda a velocidade do relógio, não a forma das órbitas.
//
// Três tipos de fio, sorteados a cada renascimento:
//   órbita   gira fora do anel (1,25R a 2,2R), Kepleriano (mais perto, mais rápido), ondulando
//   queda    nasce dentro do anel e espirala até o núcleo, acelerando — o que o horizonte engole
//   jato     escapa pelos polos: sobe abrindo como fumaça pela haste, desce afinando pela lâmina
//
// O conjunto é um pool fixo: nada acumula, e cada fio que morre renasce noutro lugar com o
// envelope em zero (sem estalo). Uma máscara elíptica esmaece tudo antes da borda da ilha.
OmniBancada.registrar({
  id: 'd',
  nome: 'D · Vórtice',
  ideia: 'Disco de acreção: plasma orbita o anel como horizonte de eventos, cai no núcleo e escapa em jatos pela haste e pela lâmina.',
  criar({ ctx, W, H }) {
    const B = OmniBancada;
    const PI2 = Math.PI * 2;
    const MAX = 44;            // teto do pool (densidade 2 + hover); acima disso é só custo
    const SEG = 7;             // segmentos por rastro: liso na lupa 5×, barato em 1×
    const GIRO = 1.05;         // rad por unidade de tau na órbita de raio R
    const ACHATA = 0.88;       // disco levemente inclinado: a elipse lê como disco, não como halo
    const SENTIDO = 1;         // todos giram para o mesmo lado: é um redemoinho, não um enxame

    const fios = [];
    for (let i = 0; i < MAX; i++) fios.push({ ativo: false });
    let tau = 0;
    let iniciado = false;
    let assinaturaParada = '';
    const pts = new Float32Array((SEG + 1) * 2);

    // gradientes que só dependem de geometria e cor ficam guardados; refeitos só quando mudam
    let cacheChave = '';
    let mascara = null;
    let brilhoDisco = null;

    const sorteio = (a, b) => a + Math.random() * (b - a);

    // Ângulo acumulado de um fio de disco no instante u: a integral de r^-1,5 com r linear no tempo,
    // ∫ (r0 + k u)^-1,5 du = (−2/k)(r^-0,5 − r0^-0,5). Assim a queda acelera ao se aproximar do núcleo.
    function giro(f, u) {
      const rb = f.r0 + f.k * u;
      return Math.abs(f.k) > 1e-4
        ? (-2 / f.k) * (1 / Math.sqrt(rb) - 1 / Math.sqrt(f.r0))
        : u / (f.r0 * Math.sqrt(f.r0));
    }

    // Equilíbrio no instante: com 15 fios o sorteio puro deixa um lado cheio e o outro vazio por
    // segundos. Quem renasce nasce do lado oposto ao centro de massa dos vivos (com folga aleatória),
    // e o jato vai para o polo que está com menos.
    function ladoVazio(f) {
      let sx = 0;
      let sy = 0;
      let cima = 0;
      for (const o of fios) {
        if (!o.ativo || o === f) continue;
        if (o.tipo === 2) { cima += o.cima ? 1 : -1; continue; }
        const th = o.fi + SENTIDO * GIRO * giro(o, o.u);
        sx += Math.cos(th);
        sy += Math.sin(th);
      }
      const desvio = Math.hypot(sx, sy) > 1.2 ? Math.atan2(sy, sx) + Math.PI + sorteio(-1.1, 1.1) : Math.random() * PI2;
      return { angulo: desvio, cima: cima === 0 ? Math.random() < 0.5 : cima < 0 };
    }

    // Renasce um fio. 'meioDaVida' sorteia a idade: o estado inicial já nasce espalhado no tempo,
    // sem um pulso sincronizado de todos acendendo juntos.
    function nascer(f, meioDaVida) {
      const t = Math.random();
      const vazio = ladoVazio(f);
      f.ativo = true;
      f.fi = vazio.angulo;
      if (t < 0.56) {
        f.tipo = 0;                                   // órbita
        f.r0 = sorteio(1.25, 2.15);
        f.k = sorteio(-0.07, 0.04);                   // deriva radial lenta, mais para dentro
        f.dur = sorteio(4.5, 8);
        f.amp = sorteio(0.05, 0.16);
        f.m = Math.random() < 0.5 ? 2 : 3;
        f.psi = sorteio(-0.9, 0.9);
        f.arco = sorteio(1.1, 2.3);                   // comprimento do rastro em radianos
        f.forca = sorteio(0.55, 1);
        // no fim da vida parte dos fios se descola do disco: foge para fora e sobe (empuxo de fumaça).
        // É isso que tira a cara de "disco de vinil" e dá a lambida da chama da arte original.
        f.foge = Math.random() < 0.6 ? sorteio(0.15, 0.7) : 0;
        f.sobe = Math.random() < 0.65 ? sorteio(0.4, 1.5) : 0;
      } else if (t < 0.80) {
        f.tipo = 1;                                   // queda
        f.r0 = sorteio(0.72, 0.9);
        f.dur = sorteio(3, 5.5);
        f.k = (sorteio(0.3, 0.38) - f.r0) / f.dur;    // chega perto do núcleo no fim da vida
        f.amp = sorteio(0.02, 0.06);
        f.m = 2;
        f.psi = sorteio(-0.6, 0.6);
        f.arco = sorteio(1.4, 2.4);
        f.forca = sorteio(0.45, 0.8);
        f.foge = 0;
        f.sobe = 0;
      } else {
        f.tipo = 2;                                   // jato
        f.cima = vazio.cima;
        f.dur = sorteio(2.6, 4.2);
        f.amp = f.cima ? sorteio(0.3, 0.6) : sorteio(0.18, 0.42);
        f.psi = sorteio(2.2, 3.6) * (Math.random() < 0.5 ? -1 : 1);
        f.alcance = f.cima ? sorteio(1.0, 1.4) : sorteio(1.5, 2.0);
        f.forca = sorteio(0.55, 0.9);
      }
      f.larg = sorteio(0.7, 1.35);                    // fios de espessuras diferentes: fumaça não é arame
      f.fi2 = Math.random() * PI2;
      // o rastro de órbita é medido em ângulo; converte para tempo pela velocidade angular inicial
      if (f.tipo !== 2) f.passo = f.arco / (SEG * GIRO * Math.pow(f.r0, -1.5));
      else f.passo = (f.dur * 0.32) / SEG;
      // nascido no meio da vida (estado inicial): recua o ângulo de partida para a CABEÇA cair no
      // lado vazio, e não o ponto onde ele teria nascido
      f.u = meioDaVida ? Math.random() * f.dur : 0;
      if (f.tipo !== 2) f.fi = vazio.angulo - SENTIDO * GIRO * giro(f, f.u);
    }

    // Posição do fio no instante u da sua vida, em px. 'abre' (energia) alarga o disco e alonga os jatos.
    function posicao(f, u, g, abre, saida, j) {
      if (u < 0) u = 0;
      let x;
      let y;
      if (f.tipo === 2) {
        const h = u / f.dur;
        const lado = f.cima ? -1 : 1;
        // sobe abrindo como fumaça; desce fechando para a ponta da lâmina
        const largura = f.cima ? 0.25 + 1.1 * h : 1.6 - 1.2 * h;
        const alt = 0.98 + f.alcance * h * (1 + 0.3 * abre);
        x = g.cx + g.R * f.amp * Math.sin(f.psi * u + f.fi) * largura;
        y = g.cy + lado * g.R * alt;
      } else {
        // raio de base anda em linha reta no tempo; o ângulo vem da integral fechada (giro)
        const rb = f.r0 + f.k * u;
        const th = f.fi + SENTIDO * GIRO * giro(f, u);
        const s = u / f.dur;
        const s2 = s * s;
        // duas ondulações: a lenta (modo 2–3) entorta a órbita, a rápida (modo 5) faz o fio tremer
        const onda = f.amp * Math.sin(f.m * th + f.fi * 3 + f.psi * u)
          + 0.035 * Math.sin(5 * th - 2.3 * u + f.fi2);
        const r = (rb + onda + f.foge * s2) * g.R * (f.tipo === 0 ? 1 + 0.1 * abre : 1);
        x = g.cx + r * Math.cos(th);
        y = g.cy + r * Math.sin(th) * ACHATA - g.R * f.sobe * s2 * (1 + 0.4 * abre);
      }
      saida[j] = x;
      saida[j + 1] = y;
    }

    function preparar(g, cor) {
      const chave = cor + '|' + g.R.toFixed(3);
      if (chave === cacheChave) return;
      cacheChave = chave;
      // máscara: elipse do tamanho da ilha, opaca no miolo, zerando na borda (topo e cantos redondos)
      mascara = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      mascara.addColorStop(0, 'rgba(0,0,0,1)');
      mascara.addColorStop(0.72, 'rgba(0,0,0,1)');
      mascara.addColorStop(1, 'rgba(0,0,0,0)');
      // luz do disco: um anel difuso que pega no raio do horizonte e some para fora
      brilhoDisco = ctx.createRadialGradient(0, 0, 0, 0, 0, 2.4 * g.R);
      brilhoDisco.addColorStop(0, B.rgba(cor, 0.35));
      brilhoDisco.addColorStop(0.2, B.rgba(cor, 0.25));
      brilhoDisco.addColorStop(0.43, B.rgba(cor, 0.9));
      brilhoDisco.addColorStop(0.62, B.rgba(cor, 0.35));
      brilhoDisco.addColorStop(1, B.rgba(cor, 0));
    }

    // Buffer do véu na resolução real deste palco (1× na ilha, 5× na lupa): lê a escala do transform
    // que a bancada já pôs no ctx. Só recria se a escala mudar.
    let veu = null;
    let veuCtx = null;
    let veuK = 0;
    function garantirVeu() {
      const k = ctx.getTransform().a;
      if (k === veuK && veu) return;
      veuK = k;
      veu = document.createElement('canvas');
      veu.width = Math.ceil(W * k);
      veu.height = Math.ceil(H * k);
      veuCtx = veu.getContext('2d');
    }

    function desenhar(g, p) {
      garantirVeu();
      const e = p.energia;
      const c = B.rgb(p.cor);
      // cabeça do fio puxa para o branco (o miolo quente do plasma), cauda fica na cor
      const cl = (v) => Math.round(v + (255 - v) * 0.6);
      const corA = `rgba(${c.r},${c.g},${c.b},`;
      const mioloA = `rgba(${cl(c.r)},${cl(c.g)},${cl(c.b)},`;
      preparar(g, p.cor);

      ctx.clearRect(0, 0, W, H);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // luz do disco, respirando devagar (duas senoides fora de fase: não lê como pisca)
      const respiro = 0.5 + 0.3 * Math.sin(tau * 0.9) + 0.2 * Math.sin(tau * 0.37 + 1.3);
      ctx.save();
      ctx.translate(g.cx, g.cy);
      ctx.scale(1, ACHATA);
      ctx.globalAlpha = (0.10 + 0.12 * e) * (0.75 + 0.25 * respiro);
      ctx.fillStyle = brilhoDisco;
      ctx.fillRect(-2.4 * g.R, -2.4 * g.R, 4.8 * g.R, 4.8 * g.R);
      ctx.restore();

      veuCtx.setTransform(1, 0, 0, 1, 0, 0);
      veuCtx.clearRect(0, 0, veu.width, veu.height);
      veuCtx.setTransform(veuK, 0, 0, veuK, 0, 0);
      veuCtx.globalCompositeOperation = 'lighter';
      veuCtx.lineCap = 'round';
      veuCtx.lineJoin = 'round';

      const vivo = 0.85 + 0.35 * e;
      for (const f of fios) {
        if (!f.ativo) continue;
        const s = f.u / f.dur;
        // envelope: entra e sai suave; o jato some mais cedo no fim (vira fumaça e dissolve)
        const env = Math.sin(Math.PI * Math.min(1, s)) ** (f.tipo === 2 ? 1.3 : 0.8);
        const a = env * f.forca * vivo;
        if (a < 0.01) continue;
        for (let j = 0; j <= SEG; j++) posicao(f, f.u - j * f.passo, g, e, pts, j * 2);
        // o fio afina nas duas pontas: nasce tênue na cabeça, pega o pico logo atrás (miolo quase
        // branco) e morre na cauda na cor. Cabeça cheia com ponta redonda lia como minhoca.
        const grad = ctx.createLinearGradient(pts[0], pts[1], pts[SEG * 2], pts[SEG * 2 + 1]);
        grad.addColorStop(0, mioloA + (a * 0.15).toFixed(3) + ')');
        grad.addColorStop(0.12, mioloA + a.toFixed(3) + ')');
        grad.addColorStop(0.4, corA + (a * 0.65).toFixed(3) + ')');
        grad.addColorStop(1, corA + '0)');
        const caminho = new Path2D();
        caminho.moveTo(pts[0], pts[1]);
        for (let j = 1; j < SEG; j++) {
          const mx = (pts[j * 2] + pts[j * 2 + 2]) / 2;
          const my = (pts[j * 2 + 1] + pts[j * 2 + 3]) / 2;
          caminho.quadraticCurveTo(pts[j * 2], pts[j * 2 + 1], mx, my);
        }
        caminho.lineTo(pts[SEG * 2], pts[SEG * 2 + 1]);
        // véu: largo, no buffer que vai ser desfocado (a fumaça macia em volta do fio)
        veuCtx.strokeStyle = grad;
        veuCtx.lineWidth = 2.8 * f.larg;
        veuCtx.stroke(caminho);
        // corpo e fio de plasma, nítidos, direto na ilha
        ctx.strokeStyle = grad;
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = 1.2 * f.larg;
        ctx.stroke(caminho);
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = 0.55 * f.larg;
        ctx.stroke(caminho);
      }

      // véu desfocado por baixo dos fios nítidos (um blur só por quadro, num buffer do tamanho da
      // ilha). Desenhado em espaço de pixel do canvas, para o raio do blur não depender do transform.
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'destination-over';
      ctx.globalAlpha = 0.7;
      ctx.filter = `blur(${(1.5 * veuK).toFixed(2)}px)`;
      ctx.drawImage(veu, 0, 0);
      ctx.restore();

      // máscara elíptica: esmaece o que chega perto da borda, em vez de o canvas cortar seco.
      // Centro em 0,45H e raio 0,48H: zera no topo e no fundo, pega os cantos redondos da ilha,
      // e deixa opaco quase tudo acima do anel (onde a fumaça sobe e o jato da haste passa).
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'destination-in';
      ctx.translate(W / 2, H * 0.45);
      ctx.scale(W * 0.53, H * 0.48);
      ctx.fillStyle = mascara;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();

      B.sigilo(ctx, g, { cor: p.cor, brilho: 0.45 + 0.5 * e });
    }

    // Quantos fios vivos: lampião baixo em repouso, disco cheio no hover.
    function alvoAtivos(p) {
      return Math.min(MAX, Math.round((15 + 15 * p.energia) * Math.max(0, p.densidade)));
    }

    return {
      quadro(dt, agora, p) {
        const g = B.encaixe(W, H, p.escala);
        if (!iniciado) {
          iniciado = true;
          const n = alvoAtivos(p);
          for (let i = 0; i < n; i++) nascer(fios[i], true);
        }
        if (p.reduzido) {
          // quadro congelado: só redesenha se algum parâmetro visível mudou
          const sig = [p.energia.toFixed(2), p.densidade, p.escala, p.cor].join('|');
          if (sig === assinaturaParada) return;
          assinaturaParada = sig;
          desenhar(g, p);
          return;
        }
        // dt pode vir negativo no 1º quadro (carimbo do rAF anterior ao performance.now() do laço):
        // sem a trava, a vida do fio anda para trás e o envelope vira NaN
        const dtau = (Math.max(0, dt) / 1000) * (1 + 1.9 * p.energia);
        tau += dtau;
        const n = alvoAtivos(p);
        for (let i = 0; i < MAX; i++) {
          const f = fios[i];
          if (f.ativo) {
            f.u += dtau;
            if (f.u >= f.dur) {
              // renasce no lugar de outro se ainda conta; senão dorme até a energia pedir de novo
              if (i < n) nascer(f, false);
              else f.ativo = false;
            }
          } else if (i < n) {
            nascer(f, false);
          }
        }
        desenhar(g, p);
      },
    };
  },
});
