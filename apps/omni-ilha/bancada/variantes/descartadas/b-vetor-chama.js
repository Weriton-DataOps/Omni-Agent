'use strict';

// B · Chama viva: a chama azul do omni-512.png, só que viva.
//
// A arte original envolve o sigilo num losango de fogo pintado; em 44×40 o pincel vira borrão, e
// "bolinhas subindo" viram chuvisco. Aqui a chama é simulada: partículas nascem rentes ao contorno
// (por fora do anel, dos lados da lâmina e da haste), são levadas por um campo de fluxo sem
// divergência (o curl de uma soma de senos que sobe com o tempo) mais empuxo, e cada passo delas é
// depositado como um risco num campo de densidade. O campo esmaece e se espalha um pouco a cada
// quadro. Partículas que nascem no mesmo trecho seguem o mesmo fluxo, então os riscos se emendam em
// fios contínuos que serpenteiam, se enrolam e se desfazem: língua, não ponto.
//
// Por que um campo em ponto flutuante e não um canvas de rastro com destination-out: o canvas guarda
// alfa em 8 bits e o esmaecimento multiplicativo encalha em 1–3/255, deixando uma névoa fantasma que
// nunca some. O float esmaece até zero de verdade e ainda deixa mapear densidade → cor por uma rampa
// (petróleo funda na franja, quase branco onde a chama adensa), que é o miolo de uma chama azul.
//
// Forma: o fluxo abre os fios abaixo do centro do anel e fecha acima dele, e o anel empurra tudo para
// fora; o que nasce na lâmina sobe abrindo e o que passa do anel converge. Sai o losango da arte.
(() => {
  const PI2 = Math.PI * 2;
  const MAX = 520; // teto absoluto do reservatório (densidade 2 com a ilha acordada)

  // Gerador com semente (mulberry32): o quadro parado de p.reduzido sai sempre igual.
  function semeado(s) {
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let q = Math.imul(s ^ (s >>> 15), 1 | s);
      q = (q + Math.imul(q ^ (q >>> 7), 61 | q)) ^ q;
      return ((q ^ (q >>> 14)) >>> 0) / 4294967296;
    };
  }
  const suave = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v * v * (3 - 2 * v));

  function criar({ ctx, W, H }) {
    // Resolução do campo: 2 células por px lógico basta para a ilha (mesmo em tela 150–200%); a lupa
    // ganha 3 para o fio não virar degrau ampliado.
    const F = ctx.getTransform().a > 2.01 ? 3 : 2;
    const FW = W * F;
    const FH = H * F;
    const N = FW * FH;
    let campo = new Float32Array(N);
    let aux = new Float32Array(N);
    const buf = document.createElement('canvas');
    buf.width = FW;
    buf.height = FH;
    const bctx = buf.getContext('2d');
    const img = bctx.createImageData(FW, FH);
    const pix = new Uint32Array(img.data.buffer); // um pixel = uma escrita (RGBA little-endian)
    const rampa = new Uint32Array(256);
    let corDaRampa = '';

    // Partículas em vetores paralelos; a que morre troca de lugar com a última (sem splice, sem lixo).
    const px = new Float32Array(MAX);
    const py = new Float32Array(MAX);
    const kx = new Float32Array(MAX); // empurrão inicial para fora do contorno (a "lambida")
    const ky = new Float32Array(MAX);
    const idade = new Float32Array(MAX);
    const vida = new Float32Array(MAX);
    const peso = new Float32Array(MAX);
    let vivas = 0;
    let saldo = 0;   // fração de partícula a nascer que sobrou do passo anterior
    let relogio = 0; // tempo do fluxo; anda mais rápido com energia, sem saltar de fase
    let rnd = Math.random;
    let aquecido = false;
    let congelado = false;

    // Densidade → cor. A franja fica mais funda que p.cor (fumaça), o meio é a cor, e só onde os fios
    // se somam ela clareia para quase branco. Refeita só quando a cor muda.
    function montarRampa(cor) {
      const c = OmniBancada.rgb(cor);
      for (let i = 0; i < 256; i++) {
        const v = 1 - Math.exp(-(i / 255) * 3.2);
        const quente = suave((v - 0.62) / 0.38) * 0.75;
        const fundo = 0.6 + 0.4 * suave(v / 0.45);
        const m = (k) => Math.round(k * fundo + (255 - k * fundo) * quente);
        const a = Math.round(255 * Math.min(1, Math.pow(v, 0.8) * 1.04));
        rampa[i] = ((a << 24) | (m(c.b) << 16) | (m(c.g) << 8) | m(c.r)) >>> 0;
      }
      rampa[0] = 0;
      corDaRampa = cor;
    }

    // Esmaece até a borda da ilha em vez de deixar o canvas cortar seco.
    function borda(x, y) {
      return suave((Math.min(x, W - x) - 1.5) / 6) * suave((y - 1) / 6) * suave((H - y - 1.5) / 5);
    }

    // Campo de fluxo: curl de ψ = a1·sen(A)·sen(B) + a2·sen(C) + a3·sen(D). Curl não tem divergência,
    // então os fios rolam e se enrolam sem se juntar num ponto; as fases correm em +y·k, o padrão sobe.
    let fvx = 0;
    let fvy = 0;
    function fluxo(x, y, g, e) {
      const r = relogio;
      // três ondas largas (o serpentear) e uma fina (os ganchos que se enrolam); as fases em x andam
      // nos dois sentidos, então nenhum lado fica com a chama por muito tempo
      const A = 0.52 * x + 1.7 * r;
      const Bf = 0.46 * y + 2.3 * r;
      const C = 0.83 * x - 0.61 * y - 1.9 * r;
      const D = -1.21 * x + 0.97 * y + 2.9 * r;
      const E = 1.9 * x + 1.7 * y + 4.1 * r;
      const sA = Math.sin(A), cA = Math.cos(A), sB = Math.sin(Bf), cB = Math.cos(Bf);
      const cC = Math.cos(C), cD = Math.cos(D), cE = Math.cos(E);
      const a1 = 13, a2 = 6, a3 = 3.6, a4 = 2.2;
      const dX = a1 * 0.52 * cA * sB + a2 * 0.83 * cC - a3 * 1.21 * cD + a4 * 1.9 * cE;
      const dY = a1 * 0.46 * sA * cB - a2 * 0.61 * cC + a3 * 0.97 * cD + a4 * 1.7 * cE;
      const turb = 0.85 + 0.8 * e;
      fvx = dY * turb;
      fvy = -dX * turb;

      const X = x - g.cx;
      const Y = y - g.cy;
      // Empuxo mais forte no eixo que nas bordas: as línguas de fora ficam baixas e as do meio sobem,
      // e a silhueta afina para uma ponta em vez de terminar num muro reto na borda de cima.
      const q = X / (1.9 * g.R);
      fvy -= (7 + 10 * e) * (1 - 0.45 * Math.min(1, q * q));
      // abre abaixo do centro do anel, fecha acima, e fecha mais forte do que abre (losango)
      const s = Math.max(-1, Math.min(1, Y / (1.3 * g.R)));
      fvx += X * s * (s < 0 ? 1.7 : 0.9);
      // o anel é um obstáculo: a chama contorna por fora, com um vão escuro de ~1 px que deixa o
      // traço do anel ler em 44 px, e o miolo fica escuro
      const d = Math.hypot(X, Y);
      const lim = g.R + 2;
      if (d < lim && d > 0.01) {
        const f = ((lim - d) * 30) / d;
        fvx += X * f;
        fvy += Y * f;
      }
      // a lâmina também: abaixo do anel a chama a abraça dos dois lados mas não a cruza, senão em
      // 44 px a lâmina some no meio dos fios
      if (Y > g.R * 0.7 && y < g.lamina.y1 + 1) {
        const ax = Math.abs(X);
        const faixa = 1.5;
        if (ax < faixa) fvx += (X < 0 ? -1 : 1) * (faixa - ax) * 28;
      }
    }

    function nascer(g, e) {
      let x = 0, y = 0, nx = 0, ny = 0;
      for (let tent = 0; ; tent++) {
        const r = rnd();
        let arco; // coordenada ao longo do contorno, em radianos, para modular as línguas
        if (r < 0.5) {
          // anel, por fora do traço (e do vão escuro), fora da abertura de baixo
          const ab = g.anel.abertura + 0.1;
          const phi = Math.PI / 2 + ab + rnd() * (PI2 - 2 * ab);
          nx = Math.cos(phi);
          ny = Math.sin(phi);
          x = g.cx + nx * (g.R + 1.6);
          y = g.cy + ny * (g.R + 1.6);
          arco = phi;
        } else if (r < 0.85) {
          // lâmina, mais perto do topo (larga) que da ponta
          const u = 1 - Math.sqrt(rnd());
          const y0 = g.cy + g.R * 0.95;
          y = y0 + (g.lamina.y1 - 0.5 - y0) * u;
          const lado = rnd() < 0.5 ? -1 : 1;
          x = g.cx + lado * (1.1 + 0.6 * (1 - u));
          nx = lado;
          ny = 0.1;
          // cada lado tem as suas línguas e elas correm ao longo da lâmina (≈2 por lado)
          arco = 7 + lado * (1 + 2.4 * u);
        } else {
          // haste: anda junto com o topo do anel, de que ela é a continuação
          y = g.haste.y0 + rnd() * (g.haste.y1 - g.haste.y0);
          const lado = rnd() < 0.5 ? -1 : 1;
          x = g.cx + lado * 0.9;
          nx = lado;
          ny = -0.3;
          arco = 1.5 * Math.PI - lado * 0.4;
        }
        // Línguas: a vontade de nascer varia ao longo do contorno e anda no tempo, então os fios saem
        // em feixes que crescem, migram e somem, em vez de uma franja uniforme.
        const l = 0.5 + 0.5 * Math.sin(5 * arco + 2.6 * relogio + 1.4 * Math.sin(3 * arco - 1.5 * relogio));
        if (rnd() < 0.15 + 0.85 * l * l) break;
        if (tent >= 3) return;
      }
      const i = vivas++;
      px[i] = x;
      py[i] = y;
      const v0 = 4 + 6 * rnd() + 6 * e;
      kx[i] = nx * v0;
      ky[i] = ny * v0;
      idade[i] = 0;
      vida[i] = (0.7 + 0.8 * rnd()) * (1 + 0.2 * e);
      peso[i] = 0.7 + 0.6 * rnd();
    }

    // Deposita massa m no ponto (x, y) lógico, repartida bilinear entre as 4 células vizinhas.
    function depositar(x, y, m) {
      const fx = x * F - 0.5;
      const fy = y * F - 0.5;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      if (ix < 1 || iy < 1 || ix > FW - 3 || iy > FH - 3) return;
      const ax = fx - ix;
      const ay = fy - iy;
      const i = iy * FW + ix;
      campo[i] += m * (1 - ax) * (1 - ay);
      campo[i + 1] += m * ax * (1 - ay);
      campo[i + FW] += m * (1 - ax) * ay;
      campo[i + FW + 1] += m * ax * ay;
    }

    // Um passo de simulação de h segundos.
    function passo(h, g, p) {
      const e = p.energia;
      relogio += h * (1 + 0.7 * e);

      // campo: esmaece e espalha (difusão em células, escalada por F² para o borrão ser o mesmo em px)
      const manter = Math.exp(-h / (0.22 + 0.02 * e));
      const w = Math.min(0.22, 0.005 * F * F * (h / 0.0167));
      for (let yy = 1; yy < FH - 1; yy++) {
        let i = yy * FW + 1;
        for (let xx = 1; xx < FW - 1; xx++, i++) {
          const c = campo[i];
          aux[i] = (c + w * (campo[i - 1] + campo[i + 1] + campo[i - FW] + campo[i + FW] - 4 * c)) * manter;
        }
      }
      const troca = campo;
      campo = aux;
      aux = troca;

      // nascimentos, com teto (nada acumula)
      const dens = Math.max(0, p.densidade);
      // acordada: mais fios e mais finos (massa menor), em vez de fios mais gordos que viram pelagem
      const teto = Math.min(MAX, Math.round(240 * Math.max(0.25, dens) * (1 + 0.6 * e)));
      saldo += (110 + 190 * e) * dens * h;
      while (saldo >= 1) {
        saldo -= 1;
        if (vivas < teto) nascer(g, e);
      }

      const massa = (0.42 - 0.08 * e) * F * F; // por px lógico de risco; F² mantém a mesma densidade por px²
      for (let i = 0; i < vivas; i++) {
        idade[i] += h;
        const u = idade[i] / vida[i];
        if (u >= 1) {
          const j = --vivas;
          px[i] = px[j]; py[i] = py[j]; kx[i] = kx[j]; ky[i] = ky[j];
          idade[i] = idade[j]; vida[i] = vida[j]; peso[i] = peso[j];
          i--;
          continue;
        }
        const x0 = px[i];
        const y0 = py[i];
        fluxo(x0, y0, g, e);
        const dec = Math.exp(-idade[i] / 0.16);
        const x1 = x0 + (fvx + kx[i] * dec) * h;
        const y1 = y0 + (fvy + ky[i] * dec) * h;
        px[i] = x1;
        py[i] = y1;
        // nasce rápido, morre devagar: a ponta do fio some esgarçando
        const env = u < 0.12 ? u / 0.12 : Math.pow((1 - u) / 0.88, 1.4);
        const m = massa * peso[i] * env * borda(x1, y1);
        if (m <= 0.001) continue;
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        const n = Math.max(1, Math.ceil((len * F) / 0.7));
        const mm = (m * len) / n;
        for (let k = 1; k <= n; k++) depositar(x0 + (dx * k) / n, y0 + (dy * k) / n, mm);
      }
    }

    function pintar(p) {
      if (corDaRampa !== p.cor) montarRampa(p.cor);
      const ganho = 165 * (0.85 + 0.2 * p.energia);
      for (let i = 0; i < N; i++) {
        const v = campo[i] * ganho;
        pix[i] = v < 1 ? 0 : rampa[v >= 255 ? 255 : v | 0];
      }
      bctx.putImageData(img, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(buf, 0, 0, W, H);
    }

    function zerar() {
      campo.fill(0);
      aux.fill(0);
      vivas = 0;
      saldo = 0;
      relogio = 0;
    }

    return {
      quadro(dt, agora, p) {
        const g = OmniBancada.encaixe(W, H, p.escala);
        if (p.reduzido) {
          // quadro parado: 1,6 s simulados com semente fixa e congelados ali
          if (!congelado) {
            rnd = semeado(7);
            zerar();
            for (let k = 0; k < 96; k++) passo(1 / 60, g, p);
            congelado = true;
            aquecido = false;
          }
        } else {
          if (congelado) { congelado = false; rnd = Math.random; zerar(); }
          // a chama já nasce acesa: aquece 1,2 s antes do primeiro quadro, em vez de brotar do nada
          if (!aquecido) {
            for (let k = 0; k < 72; k++) passo(1 / 60, g, p);
            aquecido = true;
          }
          let resta = Math.min(0.05, dt / 1000);
          while (resta > 1e-4) {
            const h = Math.min(0.02, resta);
            passo(h, g, p);
            resta -= h;
          }
        }
        pintar(p);
        // cintila de leve com a chama, sem tirar o sigilo do lugar; halo contido, porque a chama já
        // faz o brilho em volta e halo forte vira anéis concêntricos no miolo escuro
        const cintila = p.reduzido ? 0 : 0.05 * Math.sin(relogio * 7.3) * Math.sin(relogio * 3.1 + 1);
        OmniBancada.sigilo(ctx, g, { cor: p.cor, brilho: 0.32 + 0.28 * p.energia + cintila });
      },
    };
  }

  OmniBancada.registrar({
    id: 'b',
    nome: 'B · Chama viva',
    ideia: 'A chama do omni-512 ganhando vida: fios de fogo nascem rentes ao anel e à lâmina, lambem para fora, se enrolam e somem, num losango em miniatura.',
    criar,
  });
})();
