'use strict';

// Rascunho rápido feito pelo Omni enquanto F, G e H são desenhadas: a textura da chama da arte num
// shader de "flow map" de duas fases. Cada pixel amostra a textura um pouco abaixo de onde está, ao
// longo de um fluxo que sobe e serpenteia; duas cópias defasadas em meio ciclo se revezam (onda
// triangular), então a chama sobe sem fim sem esticar nem acumular deriva. A base, colada no sigilo,
// quase não mexe; as pontas das línguas dançam.
(() => {
  const VERT = `attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }`;
  const FRAG = `
precision mediump float;
uniform sampler2D tex;
uniform vec4 vp;      // viewport em px físicos: x, y (de baixo), largura, altura
uniform vec4 caixa;   // onde a imagem da chama cai, em fração do palco: x, y (de cima), largura, altura
uniform vec2 anel;    // centro do anel em uv da imagem
uniform float t, energia;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float ruido(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int k = 0; k < 4; k++) { s += a * ruido(p); p *= 2.03; a *= 0.5; }
  return s;
}

vec4 amostra(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec4(0.0);
  return texture2D(tex, uv);
}

void main() {
  vec2 palco = (gl_FragCoord.xy - vp.xy) / vp.zw;
  palco.y = 1.0 - palco.y;
  vec2 uv = (palco - caixa.xy) / caixa.zw;

  // longe do anel mexe mais; a imagem é mais alta que larga, então corrige o aspecto na distância
  vec2 d = (uv - anel) * vec2(caixa.z / caixa.w, 1.0);
  float solto = smoothstep(0.10, 0.42, length(d));

  // fluxo: sobe (amostra embaixo) e serpenteia de lado com um ruído que também sobe
  float vel = 0.10 + 0.12 * energia;
  vec2 q = uv * vec2(4.0, 3.0) + vec2(0.0, t * vel * 3.0);
  float lado = fbm(q) - 0.5;
  vec2 fluxo = vec2(lado * 0.9, 1.0) * (0.035 + 0.045 * energia) * (0.25 + 0.75 * solto);

  float ciclo = t * (0.30 + 0.35 * energia);
  float f1 = fract(ciclo), f2 = fract(ciclo + 0.5);
  float mistura = abs(1.0 - 2.0 * f1);
  vec4 c1 = amostra(uv + fluxo * f1);
  vec4 c2 = amostra(uv + fluxo * f2);
  vec4 c = mix(c1, c2, mistura);

  // cintilação: o brilho respira em manchas que sobem
  float brilho = 0.80 + 0.45 * fbm(uv * 7.0 + vec2(0.0, t * 0.8)) + 0.25 * energia;
  float a = c.a * brilho;
  gl_FragColor = vec4(c.rgb * a, a);
}`;

  // um contexto WebGL só, para todos os palcos desta variante
  let gl = null;
  let tela = null;
  let prog = null;
  let textura = null;
  let loc = null;
  let falhou = false;

  function preparar(img) {
    if (gl || falhou) return !!gl;
    if (!img || !img.complete || !img.naturalWidth) return false;
    tela = document.createElement('canvas');
    gl = tela.getContext('webgl', { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) { falhou = true; return false; }
    const shader = (tipo, fonte) => {
      const s = gl.createShader(tipo);
      gl.shaderSource(s, fonte);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    textura = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, textura);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    loc = {};
    for (const n of ['vp', 'caixa', 'anel', 't', 'energia']) loc[n] = gl.getUniformLocation(prog, n);
    return true;
  }

  OmniBancada.registrar({
    id: 'x',
    nome: 'X · rascunho rápido (Omni)',
    ideia: 'A textura da chama da arte num flow map de duas fases: as línguas sobem e serpenteiam sem fim; o pé, colado no sigilo, quase não mexe.',
    criar({ ctx, W, H }) {
      const img = OmniBancada.chamaImagem();
      return {
        quadro(dt, agora, p) {
          const g = OmniBancada.encaixe(W, H, p.escala);
          ctx.clearRect(0, 0, W, H);
          if (p.reduzido || !preparar(img)) {
            OmniBancada.desenharChama(ctx, img, g);
          } else {
            const w = ctx.canvas.width;
            const h = ctx.canvas.height;
            // a tela do WebGL só cresce; cada palco usa o canto de cima à esquerda dela
            if (tela.width < w || tela.height < h) {
              tela.width = Math.max(tela.width, w);
              tela.height = Math.max(tela.height, h);
            }
            const y0 = tela.height - h;
            gl.viewport(0, y0, w, h);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            const b = OmniBancada.chamaCaixa(g);
            const c = window.OmniChama;
            gl.uniform4f(loc.vp, 0, y0, w, h);
            gl.uniform4f(loc.caixa, b.x / W, b.y / H, b.w / W, b.h / H);
            gl.uniform2f(loc.anel, c.cx / c.largura, c.cy / c.altura);
            gl.uniform1f(loc.t, agora / 1000);
            gl.uniform1f(loc.energia, p.energia);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalCompositeOperation = 'lighter';
            ctx.drawImage(tela, 0, 0, w, h, 0, 0, w, h);
            ctx.restore();
          }
          OmniBancada.sigilo(ctx, g, { cor: p.cor, brilho: 0.8 });
        },
      };
    },
  });
})();
