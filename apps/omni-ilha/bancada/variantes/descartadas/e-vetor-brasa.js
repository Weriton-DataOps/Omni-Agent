'use strict';

// E · Fumaça de fluido: um fluido de verdade, só que minúsculo.
//
// É o "stable fluids" do Jos Stam simplificado numa grade de 66×60 células (1,5 célula por px lógico):
// advecção semi-lagrangiana de velocidade e densidade, projeção de pressão por Gauss-Seidel com poucas
// voltas (aquecida com a pressão do quadro anterior, então converge sem gastar), empuxo para cima
// proporcional à densidade e confinamento de vorticidade para os turbilhões não morrerem na difusão
// numérica. Partícula nenhuma: o estado é um punhado de Float32Array de tamanho fixo, então nada
// acumula e o laço roda o dia todo sem deriva.
//
// O anel é um OBSTÁCULO sólido na simulação: a fumaça que sobe da lâmina bate embaixo dele, se divide,
// contorna pelos lados e volta a se juntar em cima da haste, como na arte do omni-512. Isso mantém o
// núcleo limpo sem máscara de desenho: ali dentro simplesmente não entra fumaça.
//
// O teto (y = 0) é parede de propósito, porque a ilha é pendurada na borda de cima da tela: a fumaça
// lambe o teto e se espalha para os lados, onde some num degradê antes da borda. As linhas de cima
// dissipam mais rápido para o teto não virar uma faixa saturada.
//
// Sem Math.random: um PRNG com semente fixa, então os três palcos (que recebem o mesmo dt) mostram a
// mesma fumaça, e o quadro do modo reduzido é sempre o mesmo.
OmniBancada.registrar({
  id: 'e',
  nome: 'E · Fumaça de fluido',
  ideia: 'Fluido simulado numa grade de 66×60: a fumaça nasce nas pontas do sigilo, sobe por empuxo, contorna o anel, se enrola e lambe o teto.',
  criar({ ctx, W, H }) {
    const B = OmniBancada;
    const NX = 66;
    const NY = 60;
    const N = NX * NY;
    const CEL = W / NX; // px lógicos por célula (44/66 = 40/60: a célula é quadrada)
    const PASSO_MS = 1000 / 60; // a simulação anda em passo fixo; o dt real só decide quantos passos
    const VOLTAS_PRESSAO = 5;

    const u = new Float32Array(N);
    const v = new Float32Array(N);
    const u0 = new Float32Array(N);
    const v0 = new Float32Array(N);
    const d = new Float32Array(N);
    const d0 = new Float32Array(N);
    const pr = new Float32Array(N);
    const dv = new Float32Array(N);
    const giro = new Float32Array(N);
    const modulo = new Float32Array(N); // |giro|, calculado uma vez em vez de quatro por célula
    const solido = new Uint8Array(N);
    const mascara = new Float32Array(N); // desvanecimento de desenho perto das bordas (não mexe na física)
    const teto = new Float32Array(NY); // dissipação extra por linha, forte no teto e nula a partir de ~5 px

    // mulberry32: barato, com semente, bom o bastante para sortear redemoinhos
    let semente = 0x5fb4cc;
    const sorte = () => {
      semente = (semente + 0x6d2b79f5) | 0;
      let t = Math.imul(semente ^ (semente >>> 15), 1 | semente);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    // buffer do tamanho da grade: putImageData nele e drawImage escalado com suavização no palco
    const buf = document.createElement('canvas');
    buf.width = NX;
    buf.height = NY;
    const bctx = buf.getContext('2d');
    const img = bctx.createImageData(NX, NY);
    const px = img.data;

    // Bordas do desenho: some em ~4 px nos lados e ~3 px embaixo, para nunca haver corte seco do canvas.
    // Em cima só atenua um pouco: o encontro com o teto é parte do conceito.
    {
      const liso = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
      for (let j = 0; j < NY; j++) {
        const y = (j + 0.5) * CEL;
        const my = liso(0, 3, H - y) * (0.55 + 0.45 * liso(0, 2.5, y));
        for (let i = 0; i < NX; i++) {
          const x = (i + 0.5) * CEL;
          mascara[j * NX + i] = my * liso(0.5, 5, x) * liso(0.5, 5, W - x);
        }
        teto[j] = 0.07 * Math.max(0, 1 - y / 6);
      }
    }

    // Fontes, em unidades do R do anel a partir do centro (cx, cy): [dx, dy, raio em células, peso,
    // fase, saída lateral]. Pares espelhados com fases diferentes: assimétrico no instante, equilibrado
    // no tempo.
    const FONTES = [
      // O último número é quanto a fonte balança para os lados: pouco na lâmina (a silhueta afina para
      // baixo, como o losango da arte), muito nos lados do anel (é ali que a chama lambe para fora).
      [-0.34, 2.35, 1.4, 1.0, 0.0, 0.0, 0.45], // lâmina baixa
      [0.34, 2.35, 1.4, 1.0, 2.1, 0.0, 0.45],
      [-0.5, 1.45, 1.4, 0.75, 4.0, -0.05, 0.8], // lâmina meio, logo abaixo do anel
      [0.5, 1.45, 1.4, 0.75, 5.3, 0.05, 0.8],
      [-1.22, 0.4, 1.5, 0.85, 1.3, -0.12, 1.3], // lados do anel
      [1.22, 0.4, 1.5, 0.85, 3.7, 0.12, 1.3],
      [0.0, 2.95, 1.1, 0.5, 0.7, 0.0, 0.3], // ponta da lâmina
      [0.0, -1.72, 1.1, 0.3, 2.9, 0.0, 1.0], // topo da haste
    ];

    let geo = null;
    let escalaFeita = -1;
    let acumulado = 0;
    let tempo = 0;
    let aquecido = false;

    // O sólido depende da escala; refaz só quando ela muda.
    function prepararGeometria(escala) {
      if (escala === escalaFeita) return;
      escalaFeita = escala;
      geo = B.encaixe(W, H, escala);
      const cx = geo.cx / CEL - 0.5;
      const cy = geo.cy / CEL - 0.5;
      const r = (geo.R * 1.08) / CEL;
      for (let j = 0; j < NY; j++) {
        for (let i = 0; i < NX; i++) {
          const k = j * NX + i;
          const dx = i - cx;
          const dy = j - cy;
          solido[k] = dx * dx + dy * dy <= r * r ? 1 : 0;
          if (solido[k]) { d[k] = 0; u[k] = 0; v[k] = 0; }
        }
      }
    }

    // Borrifo com núcleo (1 − q/4)², sem exp: injeta densidade e puxa a velocidade local para o jato.
    function borrifar(xc, yc, raio, quant, vx, vy, puxa) {
      const alc = raio * 2;
      const i0 = Math.max(1, Math.floor(xc - alc));
      const i1 = Math.min(NX - 2, Math.ceil(xc + alc));
      const j0 = Math.max(1, Math.floor(yc - alc));
      const j1 = Math.min(NY - 2, Math.ceil(yc + alc));
      const inv = 1 / (raio * raio);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = j * NX + i;
          if (solido[k]) continue;
          const dx = i - xc;
          const dy = j - yc;
          const q = (dx * dx + dy * dy) * inv;
          if (q >= 4) continue;
          const w = (1 - q / 4) * (1 - q / 4);
          d[k] += quant * w;
          const a = w * puxa;
          u[k] += (vx - u[k]) * a;
          v[k] += (vy - v[k]) * a;
        }
      }
    }

    // Redemoinho: um giro rígido que cai a zero no raio. É o que faz a fumaça "se enrolar" de verdade;
    // o confinamento de vorticidade depois mantém o giro vivo por alguns décimos de segundo.
    function redemoinho(xc, yc, raio, forca) {
      const alc = Math.ceil(raio);
      const inv = 1 / (raio * raio);
      for (let j = Math.max(1, Math.floor(yc) - alc); j <= Math.min(NY - 2, Math.ceil(yc) + alc); j++) {
        for (let i = Math.max(1, Math.floor(xc) - alc); i <= Math.min(NX - 2, Math.ceil(xc) + alc); i++) {
          const dx = i - xc;
          const dy = j - yc;
          const q = (dx * dx + dy * dy) * inv;
          if (q >= 1) continue;
          const w = (1 - q) * forca;
          const k = j * NX + i;
          u[k] -= dy * w;
          v[k] += dx * w;
        }
      }
    }

    // Semi-lagrangiano: cada célula olha para trás ao longo da velocidade e amostra bilinear de onde veio.
    function adveccao(destino, origem, fu, fv, h) {
      const xmax = NX - 1.001;
      const ymax = NY - 1.001;
      for (let j = 1; j < NY - 1; j++) {
        for (let i = 1; i < NX - 1; i++) {
          const k = j * NX + i;
          if (solido[k]) { destino[k] = 0; continue; }
          let x = i - h * fu[k];
          let y = j - h * fv[k];
          x = x < 0 ? 0 : x > xmax ? xmax : x;
          y = y < 0 ? 0 : y > ymax ? ymax : y;
          const i0 = x | 0;
          const j0 = y | 0;
          const sx = x - i0;
          const sy = y - j0;
          const a = j0 * NX + i0;
          destino[k] = (1 - sy) * ((1 - sx) * origem[a] + sx * origem[a + 1])
            + sy * ((1 - sx) * origem[a + NX] + sx * origem[a + NX + 1]);
        }
      }
    }

    // A velocidade advecta a si mesma: u e v no mesmo laço, com um retrocesso só (é o trecho mais caro
    // do passo, e fazer em dois laços pagava o retrocesso duas vezes).
    function adveccaoVelocidade(h) {
      const xmax = NX - 1.001;
      const ymax = NY - 1.001;
      for (let j = 1; j < NY - 1; j++) {
        for (let i = 1; i < NX - 1; i++) {
          const k = j * NX + i;
          if (solido[k]) { u[k] = 0; v[k] = 0; continue; }
          let x = i - h * u0[k];
          let y = j - h * v0[k];
          x = x < 0 ? 0 : x > xmax ? xmax : x;
          y = y < 0 ? 0 : y > ymax ? ymax : y;
          const i0 = x | 0;
          const j0 = y | 0;
          const sx = x - i0;
          const sy = y - j0;
          const a = j0 * NX + i0;
          const p00 = (1 - sx) * (1 - sy);
          const p10 = sx * (1 - sy);
          const p01 = (1 - sx) * sy;
          const p11 = sx * sy;
          u[k] = p00 * u0[a] + p10 * u0[a + 1] + p01 * u0[a + NX] + p11 * u0[a + NX + 1];
          v[k] = p00 * v0[a] + p10 * v0[a + 1] + p01 * v0[a + NX] + p11 * v0[a + NX + 1];
        }
      }
    }

    // Bordas da velocidade: teto é parede (nada atravessa para cima), lados e chão são abertos (copiam
    // o vizinho), para o ar entrar por baixo e a fumaça poder sair pelos lados depois de lamber o teto.
    function bordasVelocidade() {
      for (let i = 0; i < NX; i++) {
        u[i] = u[NX + i]; v[i] = 0; v[NX + i] = Math.max(0, v[NX + i]);
        const b = (NY - 1) * NX + i;
        u[b] = u[b - NX]; v[b] = v[b - NX];
      }
      for (let j = 0; j < NY; j++) {
        const e = j * NX;
        u[e] = u[e + 1]; v[e] = v[e + 1];
        u[e + NX - 1] = u[e + NX - 2]; v[e + NX - 1] = v[e + NX - 2];
      }
    }

    // Projeção: tira a divergência para o fluido ficar incompressível (é o que gera os rolos). O sólido
    // entra só zerando a velocidade dentro dele antes e depois; é um vazamento pequeno e barato.
    function projetar() {
      for (let k = 0; k < N; k++) if (solido[k]) { u[k] = 0; v[k] = 0; }
      for (let j = 1; j < NY - 1; j++) {
        for (let i = 1; i < NX - 1; i++) {
          const k = j * NX + i;
          dv[k] = -0.5 * (u[k + 1] - u[k - 1] + v[k + NX] - v[k - NX]);
        }
      }
      for (let it = 0; it < VOLTAS_PRESSAO; it++) {
        for (let j = 1; j < NY - 1; j++) {
          for (let i = 1; i < NX - 1; i++) {
            const k = j * NX + i;
            pr[k] = (dv[k] + pr[k - 1] + pr[k + 1] + pr[k - NX] + pr[k + NX]) * 0.25;
          }
        }
        // teto: derivada nula (parede); lados e chão: pressão zero (abertos)
        for (let i = 0; i < NX; i++) { pr[i] = pr[NX + i]; pr[(NY - 1) * NX + i] = 0; }
        for (let j = 0; j < NY; j++) { pr[j * NX] = 0; pr[j * NX + NX - 1] = 0; }
      }
      for (let j = 1; j < NY - 1; j++) {
        for (let i = 1; i < NX - 1; i++) {
          const k = j * NX + i;
          if (solido[k]) continue;
          u[k] -= 0.5 * (pr[k + 1] - pr[k - 1]);
          v[k] -= 0.5 * (pr[k + NX] - pr[k - NX]);
        }
      }
      bordasVelocidade();
    }

    // Confinamento de vorticidade: empurra o fluido no sentido do giro que já existe, devolvendo os
    // turbilhões pequenos que a advecção bilinear borra.
    function vorticidade(eps) {
      for (let j = 1; j < NY - 1; j++) {
        for (let i = 1; i < NX - 1; i++) {
          const k = j * NX + i;
          const w = 0.5 * (v[k + 1] - v[k - 1] - u[k + NX] + u[k - NX]);
          giro[k] = w;
          modulo[k] = w < 0 ? -w : w;
        }
      }
      for (let j = 2; j < NY - 2; j++) {
        for (let i = 2; i < NX - 2; i++) {
          const k = j * NX + i;
          const gx = 0.5 * (modulo[k + 1] - modulo[k - 1]);
          const gy = 0.5 * (modulo[k + NX] - modulo[k - NX]);
          const inv = eps * giro[k] / (Math.sqrt(gx * gx + gy * gy) + 1e-5);
          u[k] += gy * inv;
          v[k] -= gx * inv;
        }
      }
    }

    // Um passo de 1/60 s. e = energia (0 lampião baixo, 1 acordada), dens = p.densidade.
    function passo(e, dens) {
      tempo += 1 / 60;
      const t = tempo;
      const cx = geo.cx / CEL - 0.5;
      const cy = geo.cy / CEL - 0.5;
      const Rc = geo.R / CEL;
      const vazao = (0.10 + 0.05 * e) * dens;
      const subida = -(0.30 + 0.5 * e);

      // fontes: vazão e balanço lateral respiram em senos de períodos primos entre si, então o desenho
      // nunca se repete de forma visível
      for (const [fx, fy, raio, pesoBase, fase, saida, solto] of FONTES) {
        // em repouso a lâmina quase não fuma (senão a fumaça empoça embaixo do anel e vira borrão);
        // os lados do anel e a haste mantêm o lampião aceso
        const peso = fy > 1 ? pesoBase * (0.4 + 0.6 * e) : pesoBase;
        const resp = 0.55 + 0.45 * Math.sin(t * 1.7 + fase) * Math.sin(t * 0.63 + fase * 1.9);
        const balanco = solto * (0.22 * Math.sin(t * 2.3 + fase * 1.3) + 0.12 * Math.sin(t * 5.1 + fase));
        const x = cx + fx * Rc + 0.6 * solto * Math.sin(t * 1.1 + fase);
        borrifar(x, cy + fy * Rc, raio, vazao * peso * resp, balanco + saida * 2, subida, 0.35);
      }

      // redemoinhos sorteados ao redor do sigilo: mais frequentes e fortes acordada
      const chance = 0.18 + 0.12 * e;
      if (sorte() < chance) {
        const x = cx + (sorte() - 0.5) * 3.2 * Rc;
        const y = cy + (sorte() * 3.6 - 2.0) * Rc;
        const sinal = sorte() < 0.5 ? -1 : 1;
        redemoinho(x, y, 2.5 + sorte() * 2.5, sinal * (0.07 + 0.05 * e));
      }

      // empuxo: densidade é fumaça quente, sobe; o arrasto leve impede a grade de "embalar"
      const empuxo = 0.010 + 0.016 * e;
      const arrasto = 0.992;
      for (let k = 0; k < N; k++) {
        v[k] = (v[k] - empuxo * Math.min(d[k], 3)) * arrasto;
        u[k] *= arrasto;
      }
      vorticidade(0.10 + 0.08 * e);

      // velocidade: advecta a si mesma e projeta
      u0.set(u);
      v0.set(v);
      const h = 1 + 0.4 * e; // acordada, o tempo do fluido corre mais rápido
      adveccaoVelocidade(h);
      bordasVelocidade();
      projetar();

      // densidade: advecta na velocidade nova, dissipa (mais no teto)
      d0.set(d);
      adveccao(d, d0, u, v, h);
      const dissipa = 0.978 + 0.006 * e;
      for (let j = 0; j < NY; j++) {
        const f = dissipa - teto[j];
        const k0 = j * NX;
        for (let i = 0; i < NX; i++) d[k0 + i] *= f;
      }
    }

    // Tabela densidade → RGBA: rala é a cor translúcida, densa clareia para quase branco.
    // 256 degraus cobrindo densidade 0..2,5; refeita só quando cor ou energia mudam.
    const TAB = new Uint8ClampedArray(256 * 4);
    const DMAX = 2.5;
    let tabCor = '';
    let tabE = -1;
    function refazerTabela(cor, e) {
      if (cor === tabCor && Math.abs(e - tabE) < 0.01) return;
      tabCor = cor;
      tabE = e;
      const c = B.rgb(cor);
      // A fumaça rala usa a cor um pouco mais saturada (afastada do próprio cinza): misturada com o
      // fundo escuro, a cor pura vira cinza-azulado; saturada, lê como neon. A densa clareia para um
      // tom claro da MESMA cor, não para branco, que lavava tudo de cinza na rodada anterior.
      const cinza = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
      const sat = (x) => Math.max(0, Math.min(255, x + (x - cinza) * 0.45));
      const viva = { r: sat(c.r), g: sat(c.g), b: sat(c.b) };
      const clara = { r: c.r + (255 - c.r) * 0.8, g: c.g + (255 - c.g) * 0.8, b: c.b + (255 - c.b) * 0.8 };
      const alfaMax = 0.72 + 0.14 * e;
      const clareia = 0.45 + 0.3 * e;
      for (let n = 0; n < 256; n++) {
        const x = (n / 255) * DMAX;
        const a = alfaMax * (x / (x + 0.22));
        const w = clareia * Math.max(0, Math.min(1, (x - 0.3) / 1.4));
        TAB[n * 4] = viva.r + (clara.r - viva.r) * w;
        TAB[n * 4 + 1] = viva.g + (clara.g - viva.g) * w;
        TAB[n * 4 + 2] = viva.b + (clara.b - viva.b) * w;
        TAB[n * 4 + 3] = a * 255;
      }
    }

    // Além da tabela, a borda da fumaça (onde a densidade muda rápido) clareia e ganha alfa: é o que
    // faz aparecer os fios finos e luminosos da arte em vez de uma névoa uniforme.
    let fio = 0;
    function pintar() {
      const esc = 255 / DMAX;
      for (let j = 0; j < NY; j++) {
        const borda = j === 0 || j === NY - 1;
        for (let i = 0; i < NX; i++) {
          const k = j * NX + i;
          const o = k * 4;
          const m = mascara[k];
          let n = (d[k] * m * esc) | 0;
          if (n <= 0) { px[o + 3] = 0; continue; }
          if (n > 255) n = 255;
          const t = n * 4;
          let r = TAB[t];
          let g = TAB[t + 1];
          let b = TAB[t + 2];
          let a = TAB[t + 3];
          if (!borda && i > 0 && i < NX - 1) {
            const gx = d[k + 1] - d[k - 1];
            const gy = d[k + NX] - d[k - NX];
            let w = (gx * gx + gy * gy) * fio * m;
            if (w > 0.55) w = 0.55;
            r += (255 - r) * w; g += (255 - g) * w; b += (255 - b) * w; a += (255 - a) * w * 0.6;
          }
          px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a;
        }
      }
      bctx.putImageData(img, 0, 0);
    }

    return {
      quadro(dt, agora, p) {
        prepararGeometria(p.escala);
        const e = Math.max(0, Math.min(1, p.energia));
        const dens = Math.max(0, p.densidade);
        // aquece antes do primeiro quadro: a ilha já abre com fumaça formada, e o modo reduzido
        // congela justamente esse estado (sempre o mesmo, pela semente fixa)
        if (!aquecido) {
          aquecido = true;
          for (let n = 0; n < 150; n++) passo(e, dens);
        }
        if (!p.reduzido) {
          acumulado += dt;
          let passos = 0;
          while (acumulado >= PASSO_MS && passos < 2) { passo(e, dens); acumulado -= PASSO_MS; passos++; }
          if (acumulado > PASSO_MS) acumulado = 0; // quadro atrasado: descarta em vez de correr atrás
        }
        refazerTabela(p.cor, e);
        fio = 5 + 5 * e;
        pintar();

        ctx.clearRect(0, 0, W, H);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(buf, 0, 0, W, H);
        B.sigilo(ctx, geo, { cor: p.cor, brilho: 0.45 + 0.4 * e });
      },
    };
  },
});
