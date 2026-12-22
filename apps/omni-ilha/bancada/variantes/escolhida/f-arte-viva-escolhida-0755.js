'use strict';

// F · A arte, viva: a chama é a PRÓPRIA textura da arte (OmniBancada.chamaImagem()), não um desenho
// que imita a arte. O que anima é por onde o shader lê a textura, não a pintura:
//
//   1. ondas que sobem   um ruído que rola para cima empurra cada linha da textura para o lado; como o
//                        ruído sobe, as dobras sobem pela chama (é o que separa fogo de gelatina: a
//                        forma não treme no lugar, a onda viaja para cima).
//   2. flow map          o detalhe fino (filamentos, poeira) é lido de um ponto mais abaixo que desce
//                        com a fase, em duas fases defasadas de meio ciclo misturadas por onda
//                        triangular. Parece subir para sempre, sem acumular deriva nem esticar.
//   3. altura            as línguas acima do anel esticam um pouco para cima, respirando; em energia 1
//                        ficam mais altas.
//   4. luz               cintilação por ruído que sobe, respiro do halo junto ao traço (o centro branco
//                        da arte) e faíscas que piscam e sobem dentro da silhueta.
//
// A amplitude cresce com a distância ao traço do sigilo: junto ao anel e à lâmina a chama quase não
// mexe (é ali que a arte é mais densa e o sigilo pousa), nas pontas das línguas ela dança.
//
// WebGL: um contexto só para a página inteira (o Chrome limita ~16), desenhado no tamanho físico do
// palco e copiado com drawImage em 'lighter'. Se o WebGL não existir ou cair, vai para o caminho 2D:
// a mesma imagem fatiada em faixas que balançam, mais faíscas, sem quebrar a bancada.
(() => {
  const B = window.OmniBancada;
  // matiz do azul da arte (#2f6bff ≈ #014bff ≈ 222,7°): a cor da bancada gira a textura a partir dele
  const MATIZ_ARTE = 222.7;
  // ?fsemgl=1 força o caminho 2D, para conferir o fallback na captura
  const SEM_GL = new URLSearchParams(location.search).get('fsemgl') === '1';

  const VERT = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

  // Coordenadas: p em px da imagem da chama (y para baixo), q em unidades do raio do anel a partir
  // do centro do anel. A textura vem pré-multiplicada (filtragem e mipmap corretos na borda do alfa).
  const FRAG = `
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_res;     // tamanho do viewport em px físicos
uniform vec3 u_map;     // px da imagem = px físico (de cima) * x + (y, z)
uniform vec2 u_img;     // tamanho da imagem em px
uniform vec3 u_anel;    // cx, cy, R do anel em px da imagem
uniform float u_s;      // px físicos por px lógico (1 na ilha, 5 na lupa, ×dpr)
uniform float u_t;
uniform float u_e;      // energia 0..1
uniform float u_dens;   // densidade 0..2
uniform float u_matiz;  // giro de matiz em radianos (0 com a cor padrão)

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float ruido(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * ruido(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
  return s / 0.875;
}
// lê a chama num ponto q (unidades de R); fora da imagem é escuro
vec4 chama(vec2 q, float vies) {
  vec2 uv = (u_anel.xy + q * u_anel.z) / u_img;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture2D(u_tex, uv, vies);
}
vec3 girarMatiz(vec3 c, float a) {
  // rotação em torno do eixo cinza (Rodrigues); conserva a luminância aproximada
  vec3 k = vec3(0.57735);
  float co = cos(a), si = sin(a);
  return c * co + cross(k, c) * si + k * dot(k, c) * (1.0 - co);
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  vec2 p = frag * u_map.x + u_map.yz;
  vec2 q = (p - u_anel.xy) / u_anel.z;
  float e = u_e, t = u_t;

  // distância ao esqueleto do sigilo (anel + haste/lâmina), em R
  float dAnel = abs(length(q) - 1.0);
  float fora = max(0.0, max(-1.62 - q.y, q.y - 3.08));
  float dLinha = length(vec2(q.x, fora));
  float d = min(dAnel, dLinha);
  float w = smoothstep(0.06, 1.15, d);          // 0 junto ao traço, 1 nas pontas das línguas

  // 3. altura: acima do anel a chama é lida mais perto do centro, então estica para cima
  float acima = smoothstep(0.3, -1.6, q.y);
  float alto = mix(1.0, 1.13, e) + 0.035 * sin(t * mix(1.1, 2.0, e)) * w;
  vec2 qs = q;
  qs.y = mix(q.y, q.y / alto, acima);

  // 1. ondas que sobem: ruído rolando para cima empurra para o lado (e um pouco na vertical)
  float vel = mix(0.7, 1.2, e);
  vec2 nq = vec2(q.x * 1.25, q.y * 1.5 + t * vel * 1.5);
  float nx = fbm(nq) - 0.5;
  float ny = fbm(nq + vec2(5.2, 1.3)) - 0.5;
  float amp = w * mix(1.2, 1.6, e);
  qs += vec2(nx * 0.36, ny * 0.12) * amp;

  // 2. flow map de duas fases: o detalhe sobe; cada fase volta ao zero quando o peso dela é zero
  float T = mix(1.25, 0.8, e);
  float f0 = fract(t / T);
  float f1 = fract(t / T + 0.5);
  vec2 fluxo = vec2(nx * 0.12, -0.17) * w * mix(1.0, 1.3, e);
  vec4 c0 = chama(qs - fluxo * f0, -0.6);
  vec4 c1 = chama(qs - fluxo * f1, -0.6);
  vec4 col = mix(c0, c1, abs(1.0 - 2.0 * f0));

  // 4. luz: cintilação que sobe, respiro do halo junto ao traço
  float fl = fbm(vec2(q.x * 2.3, q.y * 2.3 + t * vel * 2.6) + 3.1);
  float ganho = mix(1.0, 1.28, e) * (0.72 + 0.56 * fl);
  float respiro = 0.5 + 0.5 * sin(t * mix(1.3, 2.4, e));
  ganho *= 1.0 + (0.16 + 0.22 * e) * respiro * (1.0 - smoothstep(0.0, 0.4, d));
  vec3 rgb = girarMatiz(col.rgb, u_matiz) * ganho;

  // faíscas: grade em px da imagem que sobe; cada célula tem uma estrela que pisca
  float cel = 30.0;
  vec2 g = p / cel + vec2(0.0, t * mix(0.45, 1.1, e));
  vec2 id = floor(g);
  float h = hash(id);
  float dens = u_dens * mix(0.16, 0.34, e);
  if (h < dens) {
    vec2 ponto = vec2(0.2 + 0.6 * hash(id + 3.7), 0.2 + 0.6 * hash(id + 9.1));
    ponto.x += 0.12 * sin(t * 1.7 + h * 50.0);
    vec2 dd = (fract(g) - ponto) * cel / u_map.x;             // em px físicos
    float sigma = max(0.55, 0.2 * u_s);
    float pisca = pow(0.5 + 0.5 * sin(t * (2.0 + 5.0 * hash(id + 7.0)) + h * 40.0), 5.0);
    float mascara = smoothstep(0.12, 0.45, chama(q, 3.0).a);    // só dentro da silhueta borrada
    float f = exp(-dot(dd, dd) / (2.0 * sigma * sigma)) * pisca * mascara * mix(0.9, 1.3, e);
    // em tamanho real a estrela é 1 px: cheia, vira pixel morto; meia, vira poeira
    f *= mix(0.42, 1.0, smoothstep(1.2, 3.5, u_s));
    rgb += vec3(0.72, 0.86, 1.0) * f;
  }

  // o que passa de 1 vira branco azulado, como o miolo da arte
  float m = max(rgb.r, max(rgb.g, rgb.b));
  rgb = mix(rgb, vec3(m * 0.86, m * 0.93, m), smoothstep(0.8, 1.6, m) * 0.45);
  rgb = clamp(rgb, 0.0, 1.0);
  float a = clamp(max(col.a, max(rgb.r, max(rgb.g, rgb.b))), 0.0, 1.0);
  gl_FragColor = vec4(rgb, a);
}`;

  // ---- o contexto WebGL compartilhado -------------------------------------------------------------
  const GL = { cv: null, gl: null, prog: null, tex: null, u: {}, falhou: SEM_GL, perdido: false, img: null };

  function compilar(gl, tipo, fonte) {
    const sh = gl.createShader(tipo);
    gl.shaderSource(sh, fonte);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('shader F: ' + gl.getShaderInfoLog(sh));
    return sh;
  }

  function montarPrograma() {
    const gl = GL.gl;
    const prog = gl.createProgram();
    gl.attachShader(prog, compilar(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compilar(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('programa F: ' + gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    // um triângulo que cobre o viewport inteiro
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['u_tex', 'u_res', 'u_map', 'u_img', 'u_anel', 'u_s', 'u_t', 'u_e', 'u_dens', 'u_matiz']) {
      GL.u[n] = gl.getUniformLocation(prog, n);
    }
    gl.uniform1i(GL.u.u_tex, 0);
    gl.disable(gl.BLEND);
    GL.prog = prog;
    GL.tex = null;
  }

  function iniciarGL() {
    if (GL.gl || GL.falhou) return;
    try {
      GL.cv = document.createElement('canvas');
      GL.cv.width = 64;
      GL.cv.height = 64;
      const op = { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false, depth: false, stencil: false };
      GL.gl = GL.cv.getContext('webgl', op) || GL.cv.getContext('experimental-webgl', op);
      if (!GL.gl) { GL.falhou = true; return; }
      GL.cv.addEventListener('webglcontextlost', (ev) => { ev.preventDefault(); GL.perdido = true; GL.prog = null; GL.tex = null; });
      GL.cv.addEventListener('webglcontextrestored', () => {
        GL.perdido = false;
        try { montarPrograma(); } catch (e) { GL.falhou = true; console.warn(e); }
      });
      montarPrograma();
    } catch (e) {
      console.warn(e);
      GL.falhou = true;
    }
  }

  // Sobe a imagem da chama numa textura potência de 2 (WebGL1 só faz mipmap assim), pré-multiplicada.
  // O mipmap é o que impede a textura de 469×640 de cintilar em serrilhado ao virar 34×46 px na ilha.
  function garantirTextura(img) {
    if (GL.tex) return true;
    if (!img || !img.complete || !img.naturalWidth) return false;
    const gl = GL.gl;
    const pot = document.createElement('canvas');
    pot.width = 512;
    pot.height = 1024;
    pot.getContext('2d').drawImage(img, 0, 0, pot.width, pot.height);
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pot);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    GL.tex = tex;
    return true;
  }

  function matizDe(hex) {
    const { r, g, b } = B.rgb(hex);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
    if (!c) return MATIZ_ARTE;
    let h;
    if (mx === r) h = ((g - b) / c) % 6;
    else if (mx === g) h = (b - r) / c + 2;
    else h = (r - g) / c + 4;
    return (h * 60 + 360) % 360;
  }

  // Desenha a chama viva no ctx do palco (px físicos); devolve false se o WebGL não pôde.
  function chamaGL(ctx, W, img, g, t, p) {
    if (GL.falhou || GL.perdido) return false;
    iniciarGL();
    if (!GL.gl || !GL.prog || GL.gl.isContextLost()) return false;
    if (!garantirTextura(img)) return true; // imagem ainda carregando: sem chama neste quadro
    const gl = GL.gl;
    const w = ctx.canvas.width, h = ctx.canvas.height;
    // o canvas compartilhado só cresce: trocar de tamanho a cada palco realocaria o buffer
    if (GL.cv.width < w || GL.cv.height < h) {
      GL.cv.width = Math.max(GL.cv.width, w);
      GL.cv.height = Math.max(GL.cv.height, h);
    }
    const s = w / W;
    const caixa = B.chamaCaixa(g);
    const c = window.OmniChama;
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(GL.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, GL.tex);
    gl.uniform2f(GL.u.u_res, w, h);
    gl.uniform3f(GL.u.u_map, 1 / (s * caixa.k), -caixa.x / caixa.k, -caixa.y / caixa.k);
    gl.uniform2f(GL.u.u_img, c.largura, c.altura);
    gl.uniform3f(GL.u.u_anel, c.cx, c.cy, c.R);
    gl.uniform1f(GL.u.u_s, s);
    gl.uniform1f(GL.u.u_t, t);
    gl.uniform1f(GL.u.u_e, p.energia);
    gl.uniform1f(GL.u.u_dens, p.densidade);
    let giro = matizDe(p.cor) - MATIZ_ARTE;
    if (giro > 180) giro -= 360;
    if (giro < -180) giro += 360;
    gl.uniform1f(GL.u.u_matiz, (giro * Math.PI) / 180);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // o viewport fica no canto de baixo do canvas compartilhado (origem do GL é embaixo)
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(GL.cv, 0, GL.cv.height - h, w, h, 0, 0, w, h);
    ctx.restore();
    return true;
  }

  // ---- caminho 2D (sem WebGL) ---------------------------------------------------------------------
  // A imagem em faixas horizontais que balançam com uma onda que sobe; amplitude cresce longe do anel.
  function chama2D(ctx, img, g, t, p, faiscas, dt) {
    if (!img || !img.complete || !img.naturalWidth) return;
    const c = window.OmniChama;
    const b = B.chamaCaixa(g);
    const e = p.energia;
    const faixas = 22;
    const fh = c.altura / faixas;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.92 + 0.12 * e + 0.06 * Math.sin(t * 1.9);
    for (let i = 0; i < faixas; i++) {
      const sy = i * fh;
      const dy = Math.abs(sy + fh / 2 - c.cy) / c.R;     // distância vertical ao anel, em R
      const w = Math.min(1, Math.max(0, (dy - 0.4) / 1.6)) * 0.6 + 0.4;
      const dx = Math.sin(t * (1.6 + 1.4 * e) + i * 0.55) * (0.05 + 0.05 * e) * c.R * w;
      ctx.drawImage(img, 0, sy, c.largura, fh + 1, b.x + dx * b.k, b.y + sy * b.k, b.w, (fh + 1) * b.k);
    }
    ctx.restore();
    // faíscas que sobem dentro do losango
    const R = g.R;
    const alvo = Math.round(p.densidade * (4 + 6 * e));
    while (faiscas.length < alvo) {
      faiscas.push({ x: g.cx + (Math.random() - 0.5) * 2.4 * R, y: g.cy + (Math.random() * 3.2 - 1.2) * R, v: 0.4 + Math.random() * 0.6, f: Math.random() * 6 });
    }
    faiscas.length = Math.min(faiscas.length, alvo);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const f of faiscas) {
      f.y -= f.v * R * (0.5 + e) * (dt / 1000);
      if (f.y < g.cy - 2.9 * R) { f.y = g.cy + (Math.random() * 2 - 0.5) * R; f.x = g.cx + (Math.random() - 0.5) * 2.4 * R; }
      const a = Math.pow(0.5 + 0.5 * Math.sin(t * 4 + f.f), 4);
      ctx.fillStyle = `rgba(190,220,255,${(a * 0.9).toFixed(3)})`;
      ctx.fillRect(f.x - 0.35, f.y - 0.35, 0.7, 0.7);
    }
    ctx.restore();
  }

  B.registrar({
    id: 'f',
    nome: 'F · A arte, viva',
    ideia: 'A própria chama da arte, lida por um shader: ondas sobem pelas línguas, o filamento corre para cima e as faíscas piscam; junto ao traço ela fica quieta.',
    criar({ ctx, W, H }) {
      const img = B.chamaImagem();
      const faiscas = [];
      return {
        quadro(dt, agora, p) {
          const g = B.encaixe(W, H, p.escala);
          // reduzido: um instante fixo, escolhido por ser um quadro bonito (línguas altas, halo aceso)
          const t = p.reduzido ? 3.4 : agora / 1000;
          ctx.clearRect(0, 0, W, H);
          if (!chamaGL(ctx, W, img, g, t, p)) chama2D(ctx, img, g, t, p, faiscas, p.reduzido ? 0 : dt);
          // sigilo com miolo quase branco: casa com o centro branco do traço na arte
          B.sigilo(ctx, g, { cor: p.cor, brilho: 0.75 + 0.35 * p.energia, miolo: B.clarear(p.cor, 0.9) });
        },
      };
    },
  });
})();
