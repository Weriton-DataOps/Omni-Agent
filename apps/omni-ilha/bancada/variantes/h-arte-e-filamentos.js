'use strict';

// H · Arte + filamentos vivos.
//
// Duas camadas, cada uma com um trabalho:
//   1. a BASE é a própria chama da arte (window.OmniChama), numa textura WebGL, com um warp SUAVE:
//      um campo de curl noise que corre para cima desloca a amostra em poucos px, então as fitas
//      ondulam com ondas subindo, e uma luz que também sobe passa por elas. É isso que garante a cara
//      da arte: as fitas, o azul royal, o losango. O warp só faz ela respirar; não pode virar outra
//      chama (com energia, as línguas acima do anel esticam um pouco e o branco das bordas cresce).
//   2. por cima, FIOS vivos: partículas que nascem onde a arte tem chama (o alfa da imagem é o mapa de
//      densidade), sobem por um campo de curl noise, se enrolam e somem quando saem da chama. Cada uma
//      risca um traço fino branco-azulado num buffer de rastro que esmaece, então o que se vê é um
//      filamento curto subindo, como as bordas brilhantes das fitas da arte. Mais faíscas cintilando.
//      Em 44×40 a textura sozinha mal se mexe aos olhos; os fios é que fazem a subida ser percebida.
//
// Um só contexto WebGL para a página toda (o Chrome derruba os mais velhos depois de ~16). Cada palco
// renderiza num canto do canvas compartilhado e copia para o seu ctx. Sem WebGL (ou com o contexto
// perdido) a base cai para a arte em 2D com respiração por escala, e os fios continuam iguais.
(() => {
  const B = window.OmniBancada;
  const TAU = Math.PI * 2;

  // ---------- ruído (JS): valor 2D suave, para o campo de curl dos fios ----------
  // Hash inteiro barato; o ruído de valor basta porque o curl só precisa ser contínuo e girar.
  function hash2(ix, iy) {
    let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function ruido(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }
  // potencial do fluxo: duas oitavas que deslizam no tempo em ritmos diferentes, para o redemoinho
  // não andar em bloco
  function potencial(x, y, t) {
    return ruido(x * 1.1, y * 1.1 + t * 0.35) + 0.5 * ruido(x * 2.3 + 7.1, y * 2.3 + t * 0.8);
  }
  // curl do potencial (rotacional 2D): campo sem divergência, então os fios giram em vez de se
  // juntar num ponto — é o que dá o enrolar das fitas
  function curl(x, y, t, saida) {
    const e = 0.02;
    const dx = (potencial(x + e, y, t) - potencial(x - e, y, t)) / (2 * e);
    const dy = (potencial(x, y + e, t) - potencial(x, y - e, t)) / (2 * e);
    saida.x = dy;
    saida.y = -dx;
    return saida;
  }

  // ---------- a arte: textura POT e mapa de densidade ----------
  // A imagem é 469×640 (não potência de 2). Redesenhada num 512×1024 dá mipmap no WebGL1 sem perder
  // resolução vertical, e o mipmap é o que impede a textura de cintilar em 44×40, onde ela cai 14×.
  const TEX_L = 512, TEX_A = 1024;
  const DENS_L = 94, DENS_A = 128; // mapa de densidade em 1/5 da imagem: basta para semear
  let arte = null; // { tela (512²), dens (Float32Array), cdf, total }

  function prepararArte() {
    if (arte) return arte;
    const img = B.chamaImagem();
    if (!img || !img.complete || !img.naturalWidth) return null;
    const tela = document.createElement('canvas');
    tela.width = TEX_L;
    tela.height = TEX_A;
    tela.getContext('2d').drawImage(img, 0, 0, TEX_L, TEX_A);

    const m = document.createElement('canvas');
    m.width = DENS_L;
    m.height = DENS_A;
    const mc = m.getContext('2d');
    mc.drawImage(img, 0, 0, DENS_L, DENS_A);
    const px = mc.getImageData(0, 0, DENS_L, DENS_A).data;
    const dens = new Float32Array(DENS_L * DENS_A);
    const cdf = new Float32Array(DENS_L * DENS_A);
    const c = window.OmniChama;
    let total = 0;
    for (let i = 0; i < dens.length; i++) {
      const a = px[i * 4 + 3] / 255;
      // dentro do anel a arte é poço escuro (o fantasma azul ali é só o halo do sigilo): fio que nasce
      // ou entra ali vira risco solto no meio do glifo, então para os fios aquilo não é chama
      const rx = (((i % DENS_L) + 0.5) / DENS_L) * c.largura - c.cx;
      const ry = ((Math.floor(i / DENS_L) + 0.5) / DENS_A) * c.altura - c.cy;
      const dentroDoAnel = Math.hypot(rx, ry) < 1.08 * c.R;
      // a poeira de fundo do recorte tem alfa baixíssimo; abaixo de 0,08 não é chama
      dens[i] = a < 0.08 || dentroDoAnel ? 0 : a;
      // semeia mais onde a chama é densa e brilhante (as fitas), quase nada nas franjas
      const brilho = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 765;
      total += dens[i] * dens[i] * (0.4 + brilho);
      cdf[i] = total;
    }
    arte = { tela, dens, cdf, total };
    return arte;
  }

  // densidade da arte num ponto em unidades do sigilo (x, y em R a partir do centro do anel)
  function densidade(x, y) {
    const c = window.OmniChama;
    const ix = Math.floor(((c.cx + x * c.R) / c.largura) * DENS_L);
    const iy = Math.floor(((c.cy + y * c.R) / c.altura) * DENS_A);
    if (ix < 0 || iy < 0 || ix >= DENS_L || iy >= DENS_A) return 0;
    return arte.dens[iy * DENS_L + ix];
  }

  // sorteia um ponto da chama proporcional ao mapa (busca binária na distribuição acumulada)
  function semear(saida) {
    const c = window.OmniChama;
    const alvo = Math.random() * arte.total;
    let lo = 0, hi = arte.cdf.length - 1;
    while (lo < hi) {
      const meio = (lo + hi) >> 1;
      if (arte.cdf[meio] < alvo) lo = meio + 1; else hi = meio;
    }
    const ix = (lo % DENS_L) + Math.random();
    const iy = Math.floor(lo / DENS_L) + Math.random();
    saida.x = ((ix / DENS_L) * c.largura - c.cx) / c.R;
    saida.y = ((iy / DENS_A) * c.altura - c.cy) / c.R;
    return saida;
  }

  // ---------- WebGL compartilhado ----------
  const VERT = 'attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }';
  const FRAG = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uRes;      // tamanho do palco em px físicos
uniform vec4 uCaixa;    // x, y, largura, altura da imagem da chama em px físicos (origem no topo)
uniform vec2 uCentro;   // centro do anel em uv da imagem
uniform vec2 uEmR;      // largura e altura da imagem medidas em R (uv → unidades do sigilo)
uniform float uT;       // relógio próprio (acelera com a energia)
uniform float uE;       // energia 0..1

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vruido(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec2 curl(vec2 p){
  float e = 0.06;
  float a = vruido(p + vec2(0.0, e)), b = vruido(p - vec2(0.0, e));
  float c = vruido(p + vec2(e, 0.0)), d = vruido(p - vec2(e, 0.0));
  return vec2(a - b, -(c - d)) / (2.0 * e);
}
// q (unidades do sigilo, y para baixo) → uv da imagem
vec2 paraUv(vec2 q){ return uCentro + q / uEmR; }
vec4 amostra(vec2 q){
  vec2 uv = paraUv(q);
  vec2 dentro = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  // viés de mip negativo: o trilinear sozinho amacia demais as fitas finas na lupa
  return texture2D(uTex, uv, -0.6) * dentro.x * dentro.y;
}
void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 uv = (px - uCaixa.xy) / uCaixa.zw;
  vec2 q = (uv - uCentro) * uEmR;
  // mais energia, chama mais alta: acima do anel a amostra vem de mais perto dele (estica as línguas)
  q.y += max(0.0, -q.y - 0.4) * 0.13 * uE;
  // warp viajante: o campo de deslocamento corre para cima (o tempo entra somado em y), então as fitas
  // ondulam com ondas que sobem. Uma amostra só, sem misturar cópias deslocadas: "flow map" de duas
  // fases foi testado e dobrava as fitas finas, deixando a arte borrada perto de R.
  vec2 w = curl(q * 1.1 + vec2(0.0, uT * 0.55)) * (0.06 + 0.03 * uE)
         + curl(q * 2.4 + vec2(5.3, uT * 1.2)) * (0.022 + 0.014 * uE);
  vec4 c = amostra(q + w);
  // ondas de luz subindo pelas fitas (o padrão anda para y menor = para cima)
  float onda = vruido(q * vec2(1.6, 1.1) + vec2(0.0, uT * 0.9));
  c.rgb *= 0.78 + 0.5 * onda * (0.8 + 0.4 * uE);
  // as bordas brilhantes da arte puxam para o branco-azulado, mais com energia
  float lum = dot(c.rgb, vec3(0.3, 0.5, 0.2));
  c.rgb += vec3(0.62, 0.78, 1.0) * smoothstep(0.30, 0.85, lum) * (0.18 + 0.30 * uE);
  c.rgb *= 0.92 + 0.28 * uE;
  float a = clamp(max(c.a, max(c.r, max(c.g, c.b))), 0.0, 1.0);
  gl_FragColor = vec4(min(c.rgb, vec3(a)), a);
}`;

  const gpu = { gl: null, tela: null, prog: null, tex: null, u: null, falhou: false, perdido: false, texPronta: false };

  function compilar(gl, tipo, fonte) {
    const s = gl.createShader(tipo);
    gl.shaderSource(s, fonte);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error('shader: ' + gl.getShaderInfoLog(s));
    }
    return s;
  }

  // recursos que somem junto com o contexto: recriados também no 'webglcontextrestored'
  function montarRecursos() {
    const gl = gpu.gl;
    const prog = gl.createProgram();
    gl.attachShader(prog, compilar(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compilar(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.bindAttribLocation(prog, 0, 'a');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error('link: ' + gl.getProgramInfoLog(prog));
    }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    // um triângulo que cobre o viewport inteiro
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gpu.prog = prog;
    gpu.u = {};
    for (const n of ['uTex', 'uRes', 'uCaixa', 'uCentro', 'uEmR', 'uT', 'uE']) gpu.u[n] = gl.getUniformLocation(prog, n);
    gpu.tex = gl.createTexture();
    gpu.texPronta = false;
  }

  function iniciarGpu() {
    if (gpu.gl || gpu.falhou) return;
    try {
      const tela = document.createElement('canvas');
      tela.width = 64;
      tela.height = 64;
      const gl = tela.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
      if (!gl) { gpu.falhou = true; return; }
      tela.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gpu.perdido = true; gpu.texPronta = false; });
      tela.addEventListener('webglcontextrestored', () => {
        try { montarRecursos(); gpu.perdido = false; } catch (err) { gpu.falhou = true; }
      });
      gpu.gl = gl;
      gpu.tela = tela;
      montarRecursos();
    } catch (e) {
      // sem WebGL (ou shader recusado): fica no caminho 2D, sem quebrar a página
      gpu.falhou = true;
      gpu.gl = null;
    }
  }

  function subirTextura() {
    const gl = gpu.gl;
    gl.bindTexture(gl.TEXTURE_2D, gpu.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, arte.tela);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gpu.texPronta = true;
  }

  // desenha a base viva no canto inferior esquerdo do canvas compartilhado e copia para ctx.
  // Devolve false se não deu (aí quem chama usa o caminho 2D).
  function baseGpu(ctx, g, k, tempo, e) {
    iniciarGpu();
    if (!gpu.gl || gpu.falhou || gpu.perdido) return false;
    const gl = gpu.gl;
    if (gl.isContextLost()) { gpu.perdido = true; return false; }
    if (!gpu.texPronta) subirTextura();
    const cw = ctx.canvas.width, ch = ctx.canvas.height;
    // o canvas compartilhado só cresce: redimensionar a cada palco realocaria o buffer 3× por quadro
    if (gpu.tela.width < cw || gpu.tela.height < ch) {
      gpu.tela.width = Math.max(gpu.tela.width, cw);
      gpu.tela.height = Math.max(gpu.tela.height, ch);
    }
    const c = window.OmniChama;
    const b = B.chamaCaixa(g);
    gl.viewport(0, 0, cw, ch);
    gl.useProgram(gpu.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.tex);
    gl.uniform1i(gpu.u.uTex, 0);
    gl.uniform2f(gpu.u.uRes, cw, ch);
    gl.uniform4f(gpu.u.uCaixa, b.x * k, b.y * k, b.w * k, b.h * k);
    gl.uniform2f(gpu.u.uCentro, c.cx / c.largura, c.cy / c.altura);
    gl.uniform2f(gpu.u.uEmR, c.largura / c.R, c.altura / c.R);
    gl.uniform1f(gpu.u.uT, tempo);
    gl.uniform1f(gpu.u.uE, e);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // o viewport está embaixo à esquerda; na imagem do canvas isso são as últimas ch linhas
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(gpu.tela, 0, gpu.tela.height - ch, cw, ch, 0, 0, cw, ch);
    ctx.restore();
    return true;
  }

  // caminho 2D: a arte parada, respirando por escala a partir da ponta de baixo (onde a chama nasce)
  function base2d(ctx, g, tempo, e) {
    const img = B.chamaImagem();
    const pontaY = g.cy + 3.6 * g.R;
    const sy = 1 + 0.025 * Math.sin(tempo * 1.7) + 0.07 * e;
    const sx = 1 + 0.018 * Math.sin(tempo * 1.3 + 1.1) + 0.03 * e;
    ctx.save();
    ctx.translate(g.cx, pontaY);
    ctx.scale(sx, sy);
    ctx.translate(-g.cx, -pontaY);
    B.desenharChama(ctx, img, g, 0.95 + 0.2 * e);
    ctx.restore();
  }

  const variante = {
    id: 'h',
    custo: [],
    nome: 'H · Arte + filamentos vivos',
    ideia: 'A chama da própria arte escorrendo devagar para cima, com fios finos branco-azulados nascendo nas fitas dela, subindo em redemoinho e sumindo, e faíscas piscando.',
    criar({ ctx, W, H }) {
      const k = ctx.canvas.width / W; // px físico por px lógico (zoom × dpr)
      // 0 em tamanho real com dpr 1, 1 na lupa: o quanto dá para mostrar de detalhe fino
      const miudo = Math.max(0, Math.min(1, (k - 1) / 3));
      // rastro dos fios em px físicos: cada quadro esmaece um pouco e recebe os traços novos
      const rastro = document.createElement('canvas');
      rastro.width = ctx.canvas.width;
      rastro.height = ctx.canvas.height;
      const rc = rastro.getContext('2d');
      rc.lineCap = 'round';

      const fios = [];
      const faiscas = [];
      const v = { x: 0, y: 0 };
      const segs = new Float32Array(5 * 160); // x0, y0, x1, y1, alfa por fio (teto de nFios)
      // custo medido por palco (média móvel em ms), lido de fora por quem mede a bancada
      const custo = { k, ms: 0, quadros: 0 };
      variante.custo.push(custo);
      let tempo = Math.random() * 50; // cada palco começa num ponto do fluxo, sem sincronia de fábrica
      let esmaecer = 0;

      function novoFio(f, adiantar) {
        semear(f);
        f.dur = 1.2 + Math.random() * 1.4;
        f.vida = adiantar ? Math.random() * f.dur : 0;
        f.claro = 0.55 + Math.random() * 0.45;
        f.giro = 0.7 + Math.random() * 0.6; // uns enrolam mais que outros
        return f;
      }
      function novaFaisca(s, adiantar) {
        semear(s);
        s.dur = 1.2 + Math.random() * 2.2;
        s.vida = adiantar ? Math.random() * s.dur : 0;
        s.fase = Math.random() * TAU;
        s.freq = 5 + Math.random() * 9;
        s.tam = Math.random() < 0.18 ? 1.6 : 1;
        return s;
      }

      return {
        quadro(dt, agora, p) {
          const t0 = performance.now();
          desenhar(dt, p);
          const ms = performance.now() - t0;
          custo.quadros++;
          custo.ms += (ms - custo.ms) * (custo.quadros < 10 ? 0.5 : 0.05);
        },
      };

      function desenhar(dt, p) {
        const g = B.encaixe(W, H, p.escala);
        const e = Math.max(0, Math.min(1, p.energia));
        const s = dt / 1000;
        ctx.clearRect(0, 0, W, H);
        const pronta = prepararArte();

        // relógio próprio: com energia o fluxo inteiro anda mais rápido, sem saltar de fase
        if (!p.reduzido) tempo = (tempo + s * (1 + 0.9 * e)) % 3600;
        const tBase = p.reduzido ? 7.3 : tempo;

        // 1. base: a arte, viva
        if (pronta) {
          if (!baseGpu(ctx, g, k, tBase, e)) base2d(ctx, g, tBase, e);
        }

        // 2. fios e faíscas (só com o mapa de densidade pronto)
        if (pronta) {
          const dens = Math.max(0, p.densidade);
          const nFios = Math.min(160, Math.round((32 + 30 * e) * dens));
          const nFaiscas = Math.round((18 + 22 * e) * dens);
          while (fios.length < nFios) fios.push(novoFio({}, true));
          fios.length = Math.min(fios.length, nFios);
          while (faiscas.length < nFaiscas) faiscas.push(novaFaisca({}, true));
          faiscas.length = Math.min(faiscas.length, nFaiscas);

          // esmaece o rastro em passos de ≥ 33 ms: com passo menor o arredondamento de 8 bits deixa
          // um resíduo que nunca some (fantasma cinza acumulando)
          if (!p.reduzido) {
            esmaecer += s;
            if (esmaecer >= 0.033) {
              const tau = 0.6 - 0.15 * e;
              rc.globalCompositeOperation = 'destination-out';
              rc.fillStyle = `rgba(0,0,0,${(1 - Math.exp(-esmaecer / tau)).toFixed(3)})`;
              rc.fillRect(0, 0, rastro.width, rastro.height);
              esmaecer = 0;
            }
          }

          // o giro tem que vencer a subida, senão o rastro sai reto como chuva; as fitas da arte
          // são S, não riscos
          const sobe = 0.55 + 0.5 * e;      // R por segundo
          const gira = 1.3 + 0.9 * e;
          const kR = g.R * k;               // px físicos por R
          const ox = g.cx * k, oy = g.cy * k;
          // um fio da arte é borda branca com corpo azul: halo largo na cor + miolo fino claro.
          // Só o miolo lia como risco cinza; com o halo vira luz.
          const fino = Math.max(0.7, Math.min(1.1, 0.2 * k));
          rc.globalCompositeOperation = 'lighter';
          if (!p.reduzido) {
            let n = 0;
            for (const f of fios) {
              curl(f.x * 1.6, f.y * 1.6, tempo, v);
              // espalha para fora embaixo do anel e fecha em cima: segue o losango da arte
              const lado = f.y > 0.3 ? 0.22 * f.x : -0.12 * f.x;
              const nx = f.x + (v.x * gira * f.giro + lado) * s;
              const ny = f.y + (v.y * gira * f.giro - sobe) * s;
              const d = densidade(nx, ny);
              // fora da chama o fio morre depressa: é o alfa da arte que desenha a silhueta
              f.vida += s * (d < 0.1 ? 4 : 1);
              if (f.vida >= f.dur) { novoFio(f, false); continue; }
              const a = Math.sin((Math.PI * f.vida) / f.dur) * Math.min(1, d * 2.2) * f.claro * (0.6 + 0.35 * e);
              if (a > 0.04) {
                segs[n++] = ox + f.x * kR; segs[n++] = oy + f.y * kR;
                segs[n++] = ox + nx * kR; segs[n++] = oy + ny * kR;
                segs[n++] = a;
              }
              f.x = nx;
              f.y = ny;
            }
            // traça em 4 faixas de alfa, um path por faixa: 8 strokes por quadro em vez de 2 por fio
            const tracar = (larg, estilo, ganho) => {
              rc.lineWidth = larg;
              rc.strokeStyle = estilo;
              for (let faixa = 0; faixa < 4; faixa++) {
                rc.beginPath();
                for (let i = 0; i < n; i += 5) {
                  if (Math.min(3, Math.floor(segs[i + 4] * 4)) !== faixa) continue;
                  rc.moveTo(segs[i], segs[i + 1]);
                  rc.lineTo(segs[i + 2], segs[i + 3]);
                }
                rc.globalAlpha = Math.min(1, ((faixa + 0.6) / 4) * ganho);
                rc.stroke();
              }
            };
            // em tamanho real cada fio cobre uma fatia grande do ícone: halo mais estreito e tudo
            // mais fraco, senão vira chuvisco branco por cima da arte
            tracar(fino * (1.6 + 1.4 * miudo), p.cor, 0.32 * (0.55 + 0.45 * miudo));
            tracar(fino, B.clarear(p.cor, 0.7), 0.6 + 0.4 * miudo);
          }
          rc.globalAlpha = 1;
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalCompositeOperation = 'lighter';
          ctx.drawImage(rastro, 0, 0);

          // faíscas: poeira da arte, subindo devagar e piscando
          ctx.fillStyle = B.clarear(p.cor, 0.88);
          const lado = Math.max(1, 0.22 * k);
          for (const f of faiscas) {
            if (!p.reduzido) {
              f.vida += s;
              if (f.vida >= f.dur) novaFaisca(f, false);
              f.y -= s * (0.18 + 0.35 * e);
            }
            const pisca = Math.pow(0.5 + 0.5 * Math.sin(tBase * f.freq + f.fase), 5);
            const a = pisca * Math.sin((Math.PI * f.vida) / f.dur) * (0.55 + 0.45 * e) * (0.6 + 0.4 * miudo);
            if (a < 0.03) continue;
            const t = lado * f.tam;
            ctx.globalAlpha = Math.min(1, a);
            ctx.fillRect(ox + f.x * kR - t / 2, oy + f.y * kR - t / 2, t, t);
          }
          ctx.restore();
        }

        // 3. o sigilo vetorial por cima, com o miolo bem branco como o traço da arte
        B.sigilo(ctx, g, { cor: p.cor, brilho: 0.8 + 0.25 * e, miolo: B.clarear(p.cor, 0.9) });
      }
    },
  };
  B.registrar(variante);
})();
