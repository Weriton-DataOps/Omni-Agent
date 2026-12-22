'use strict';

// G · Chama procedural: a chama da arte do Omni recriada do zero num shader, sem textura.
//
// Por que procedural: a imagem da arte, animada, só consegue se deformar; aqui a chama nasce a cada
// quadro, nunca repete, fica nítida em qualquer tamanho e a energia muda de verdade a altura, a
// velocidade e o brilho, em vez de só acelerar um vídeo.
//
// Como ela fica com a cara da arte (medido no chama-omni.png, em unidades do raio R do anel):
//   silhueta   losango torto: mais largo um pouco abaixo do centro do anel (±2R), sobe em línguas
//              até ~2,7R acima do centro e afina numa ponta junto da ponta da lâmina (3,1R abaixo)
//   miolo      escuro entre o núcleo e o anel (0,4R a 0,65R), claro colado nos traços do sigilo
//   fitas      a arte é fumaça de plasma: fitas finas que acompanham o contorno do losango e se
//              enrolam. Isso sai de curvas de nível de um campo "distância ao contorno + ruído com
//              domain warping": as curvas correm paralelas à borda e o warp as enrola. O ruído é
//              advectado para cima, então as ondas sobem pelas fitas como na fumaça.
//   cor        corpo azul royal saturado, bordas das fitas ciano-brancas, branco só no pico
//   poeira     faíscas finas que sobem devagar e piscam
//
// Um contexto WebGL só para a página inteira (o Chrome derruba os mais antigos depois de ~16): cada
// palco desenha no canto do canvas compartilhado e copia para o seu 2D. Sem WebGL, ou se o contexto
// cair, a variante desenha a chama da arte parada com respiração e faíscas em 2D, sem quebrar.
(() => {
  const B = window.OmniBancada;

  const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const FRAG = `
#extension GL_OES_standard_derivatives : enable
precision highp float;
uniform vec2 uRes;      // tamanho do palco em px físicos
uniform vec2 uCentro;   // centro do anel em px físicos (y para baixo)
uniform float uR;       // raio do anel em px físicos
uniform float uFase;    // tempo já multiplicado pela velocidade (acumulado no JS, sem salto na energia)
uniform float uTempo;   // tempo de relógio, para o pisca das faíscas
uniform float uEnergia;
uniform float uDens;
uniform vec3 uCor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float ruido(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// fbm de 4 oitavas com rotação entre elas (tira o jeito de grade do ruído de valor)
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    s += a * ruido(p);
    p = rot * p * 2.03 + 17.1;
    a *= 0.5;
  }
  return s;
}

float segmento(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
// distância ao traço do sigilo (unidades de R): haste, anel aberto embaixo, núcleo, lâmina
float sigilo(vec2 q) {
  float d = segmento(q, vec2(0.0, -1.62), vec2(0.0, -1.0));
  float r = length(q);
  // ângulo medido a partir do fundo (+y): o anel não existe a menos de 23° dele
  float ang = abs(atan(q.x, q.y));
  float aber = 0.4014;
  float dAnel = ang > aber ? abs(r - 1.0)
              : length(vec2(abs(q.x), q.y) - vec2(sin(aber), cos(aber)));
  d = min(d, dAnel);
  d = min(d, abs(r - 0.26));
  d = min(d, segmento(q, vec2(0.0, 0.26), vec2(0.0, 3.08)));
  return d;
}

// meia-largura do losango em cada altura v (unidades de R, y para baixo). Topo arredondado
// (as línguas), base reta afinando até a ponta da lâmina.
float meiaLargura(float v, float topo) {
  float meio = 0.1;
  if (v < meio) {
    float t = clamp((meio - v) / topo, 0.0, 1.0);
    return 2.05 * pow(1.0 - t, 0.75);
  }
  float t = clamp((v - meio) / 3.1, 0.0, 1.0);
  return 2.05 * pow(1.0 - t, 1.15);
}

// ruído liso (2 oitavas): é o que enrola as fitas sem serrilhar; o fbm de 4 fica só para a textura
float liso(vec2 p) { return ruido(p) * 0.65 + ruido(p * 2.1 + 7.3) * 0.35; }

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 q = (px - uCentro) / uR;          // unidades de R, y para baixo
  float e = uEnergia;

  // fluxo: tudo sobe (amostrar mais abaixo conforme a fase anda) e o warp gira devagar, então as
  // fitas sobem e também mudam de forma, em vez de só deslizar
  vec2 fl = vec2(0.0, uFase);
  float tw = uFase * 0.5;
  vec2 a1 = vec2(liso(q * 1.15 + fl * 0.8 + vec2(1.7, 9.2) + tw),
                 liso(q * 1.15 + fl * 0.8 + vec2(8.3, 2.8) - tw)) - 0.5;
  vec2 q1 = q + a1 * (1.0 + 0.35 * e);
  vec2 a2 = vec2(liso(q1 * 2.3 + fl * 1.2 + vec2(4.1, 0.3)),
                 liso(q1 * 2.3 + fl * 1.2 + vec2(0.7, 6.6))) - 0.5;
  vec2 qw = q1 + a2 * 0.38;              // dois níveis de warp: o segundo dobra a fita sobre si
  float n = fbm(qw * 2.2 + fl * 1.3);

  // losango: distância normalizada ao eixo (0 no eixo, 1 na borda). A silhueta usa só metade do
  // warp (lóbulos na borda sem empurrar o losango inteiro para um lado); a mordida do ruído é maior
  // no alto, onde as línguas sobem
  float topo = 2.8 + 0.6 * e;
  vec2 qs = mix(q, qw, 0.55);
  float dd = abs(qs.x) / max(meiaLargura(qs.y, topo), 0.02);
  float alto = smoothstep(0.4, -2.0, q.y);
  float borda = dd + (n - 0.47) * (0.25 + 0.5 * alto);
  float env = 1.0 - smoothstep(0.8, 1.06, borda);
  env *= 1.0 - smoothstep(2.95, 3.25, q.y);          // nada abaixo da ponta da lâmina

  float r = length(q);
  // miolo escuro entre núcleo e anel (a arte é quase preta ali); junto do núcleo volta a clarear
  float miolo = mix(0.1, 1.0, smoothstep(0.5, 0.92, r)) + 0.35 * (1.0 - smoothstep(0.16, 0.4, r));

  // névoa: corpo azul do losango, mais forte junto do anel e caindo para fora
  float perfil = 0.3 + 0.7 * exp(-max(r - 1.0, 0.0) * 1.2);
  float nevoa = env * miolo * perfil * (0.3 + 0.9 * n);

  // fitas: curvas de nível do losango TODO deformado pelo warp. Correm paralelas à borda, como na
  // arte, e o warp em dois níveis as enrola. Dentro de cada fita, estrias finas (3× a frequência).
  float ddw = abs(qw.x) / max(meiaLargura(qw.y, topo), 0.02);
  float campo = ddw * 6.0 + liso(qw * 3.1 - fl * 0.5 + 9.0) * 0.9;
  float c = abs(fract(campo) - 0.5);                 // 0 no meio da fita
  float fw = max(fwidth(campo), 1e-4);
  float lw = max(0.04, fw * 0.9);                    // nunca mais fina que ~1 px
  float linha = (1.0 - smoothstep(0.0, lw, c)) * min(1.0, 0.07 / lw);  // pequena: vira névoa
  float c2 = abs(fract(campo * 3.0 + 0.5) - 0.5);
  float lw2 = max(0.06, fw * 3.0 * 0.9);
  float estria = (1.0 - smoothstep(0.0, lw2, c2)) * min(1.0, 0.08 / lw2);
  float fita = 1.0 - smoothstep(0.05, 0.4, c);       // o corpo translúcido da fita
  // as fitas aparecem e somem ao longo do comprimento (fumaça, não contorno de mapa)
  float trecho = smoothstep(0.28, 0.6, liso(qw * 1.7 + fl * 0.7 + 31.0));
  float aro = smoothstep(0.35, 0.95, borda);         // a borda de fora é a mais acesa
  float onde = env * smoothstep(0.55, 1.05, r) * trecho;
  float fios = (linha * (0.45 + 0.75 * aro) + estria * 0.3 * fita) * onde;
  float corpoFita = fita * onde * (0.6 + 0.4 * aro);

  // halo do sigilo: o branco colado no traço que a arte tem, curto para o miolo do anel ficar escuro
  float ds = sigilo(q);
  float halo = (exp(-ds * ds / 0.008) * 0.35 + exp(-ds / 0.16) * 0.12) * (0.85 + 0.3 * n);

  // poeira: uma faísca por célula, subindo e piscando. Três camadas: poucas faíscas maiores e muita
  // poeira fina e fraca, que é o que dá o céu estrelado de dentro da chama da arte. A célula nunca
  // fica menor que ~4 px: em tamanho real a poeira vira poucos pontos, não granulado.
  float faisca = 0.0;
  for (int k = 0; k < 3; k++) {
    float fk = float(k);
    float esc = min(6.0 + 6.0 * fk, uR / (4.0 + 1.5 * fk));
    vec2 g = (q + vec2(0.0, uFase * (0.5 + 0.2 * fk))) * esc;
    vec2 id = floor(g);
    float h = hash(id + fk * 7.7);
    float limiar = 1.0 - clamp(uDens * (0.16 + 0.1 * fk + 0.2 * e), 0.0, 0.95);
    if (h > limiar) {
      vec2 o = vec2(hash(id + 3.1), hash(id + 5.9)) * 0.8 + 0.1;
      float dpx = length(g - id - o) / esc * uR;      // distância em px físicos
      float pisca = 0.5 + 0.5 * sin(uTempo * (2.0 + 4.0 * h) + h * 40.0);
      faisca += exp(-dpx * dpx / 0.22) * pisca * (k == 0 ? 0.9 : 0.4);
    }
  }
  faisca *= smoothstep(0.25, 0.6, env) * (0.35 + 0.65 * miolo);

  float brilho = 0.85 + 0.45 * e;
  vec3 profundo = uCor * vec3(0.10, 0.22, 0.55);
  vec3 royal = uCor;
  vec3 borda3 = mix(uCor, vec3(0.80, 0.92, 1.0), 0.7);

  vec3 col = profundo * nevoa * 0.9
           + royal * pow(nevoa, 1.6) * 0.35
           + royal * corpoFita * 0.3
           + borda3 * fios * 1.25
           + mix(royal, vec3(0.85, 0.93, 1.0), 0.5) * halo
           + mix(royal, vec3(0.85, 0.93, 1.0), 0.6) * faisca;
  col *= brilho;
  col = col / (1.0 + max(col.b - 1.0, 0.0) * 0.6);   // satura no azul e passa para branco, sem estourar
  col = min(col, vec3(1.0));
  float a = max(col.r, max(col.g, col.b));
  gl_FragColor = vec4(col, a);
}`;

  // ---- WebGL compartilhado ------------------------------------------------------------------------
  const gl3 = { cv: null, gl: null, prog: null, loc: null, perdido: false, falhou: false };

  function compilar(gl, tipo, fonte) {
    const s = gl.createShader(tipo);
    gl.shaderSource(s, fonte);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  }

  function montarPrograma() {
    const gl = gl3.gl;
    gl.getExtension('OES_standard_derivatives');
    const prog = gl.createProgram();
    gl.attachShader(prog, compilar(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compilar(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(prog);
    const loc = {};
    for (const u of ['uRes', 'uCentro', 'uR', 'uFase', 'uTempo', 'uEnergia', 'uDens', 'uCor']) {
      loc[u] = gl.getUniformLocation(prog, u);
    }
    gl3.prog = prog;
    gl3.loc = loc;
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
  }

  // Devolve o gl pronto, ou null (sem WebGL, contexto perdido, shader recusado): aí entra o 2D.
  function obterGL() {
    if (gl3.falhou) return null;
    if (gl3.gl) return gl3.perdido ? null : gl3.gl;
    try {
      const cv = document.createElement('canvas');
      cv.width = 64;
      cv.height = 64;
      const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false,
        preserveDrawingBuffer: false, depth: false, stencil: false });
      if (!gl) { gl3.falhou = true; return null; }
      cv.addEventListener('webglcontextlost', (ev) => { ev.preventDefault(); gl3.perdido = true; });
      cv.addEventListener('webglcontextrestored', () => {
        try { montarPrograma(); gl3.perdido = false; } catch (e) { gl3.falhou = true; }
      });
      gl3.cv = cv;
      gl3.gl = gl;
      montarPrograma();
      return gl;
    } catch (e) {
      // sem WebGL é caso previsto (cai no 2D calado); shader recusado é defeito, e o 2D o esconderia
      console.error('G · chama procedural: shader recusado, desenhando em 2D:', e && e.message);
      gl3.falhou = true;
      return null;
    }
  }

  // ---- fallback 2D: a arte parada respirando, com faíscas subindo --------------------------------
  function criarFallback(ctx, W, H) {
    const img = B.chamaImagem();
    const faiscas = Array.from({ length: 18 }, () => ({ x: Math.random(), y: Math.random(), f: Math.random() * 6.28 }));
    return (t, p, g) => {
      const resp = 0.85 + 0.15 * Math.sin(t * 1.6) + 0.2 * p.energia;
      ctx.save();
      ctx.translate(g.cx, g.cy);
      ctx.scale(1, 1 + 0.03 * Math.sin(t * 1.1) + 0.06 * p.energia);
      ctx.translate(-g.cx, -g.cy);
      B.desenharChama(ctx, img, g, Math.min(1, resp));
      ctx.restore();
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const s of faiscas) {
        const y = ((s.y - t * (0.05 + 0.08 * p.energia)) % 1 + 1) % 1;
        const x = g.cx + (s.x - 0.5) * 3.2 * g.R * (1 - Math.abs(y - 0.45));
        const yy = g.cy - 2.4 * g.R + y * 5.2 * g.R;
        ctx.fillStyle = B.rgba('#cfe3ff', 0.35 + 0.35 * Math.sin(t * 3 + s.f));
        ctx.fillRect(x, yy, 0.5, 0.5);
      }
      ctx.restore();
    };
  }

  B.registrar({
    id: 'g',
    nome: 'G · Chama procedural',
    ideia: 'A chama da arte refeita do zero num shader: fitas de plasma que correm pelo losango e sobem, nascidas a cada quadro, sem textura.',
    criar({ ctx, W, H }) {
      let fase = 0;
      let relogio = 0;
      let fallback = null;
      return {
        quadro(dt, agora, p) {
          const e = p.energia;
          const passo = p.reduzido ? 0 : dt / 1000;
          // velocidade de subida em R por segundo: calma em repouso, viva no hover
          fase += passo * (0.22 + 0.4 * e);
          relogio += passo;
          const g = B.encaixe(W, H, p.escala);
          const cw = ctx.canvas.width;
          const ch = ctx.canvas.height;
          const k = cw / W; // px físicos por px lógico
          const gl = obterGL();

          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, cw, ch);
          ctx.restore();

          if (gl) {
            const cv = gl3.cv;
            if (cv.width < cw || cv.height < ch) {
              cv.width = Math.max(cv.width, cw);
              cv.height = Math.max(cv.height, ch);
            }
            gl.viewport(0, 0, cw, ch);
            gl.clear(gl.COLOR_BUFFER_BIT);
            const L = gl3.loc;
            const c = B.rgb(p.cor);
            gl.uniform2f(L.uRes, cw, ch);
            gl.uniform2f(L.uCentro, g.cx * k, g.cy * k);
            gl.uniform1f(L.uR, g.R * k);
            gl.uniform1f(L.uFase, fase + 0.9);
            gl.uniform1f(L.uTempo, relogio + 1.3);
            gl.uniform1f(L.uEnergia, e);
            gl.uniform1f(L.uDens, p.densidade);
            gl.uniform3f(L.uCor, c.r / 255, c.g / 255, c.b / 255);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalCompositeOperation = 'lighter';
            // o palco ocupa o canto de baixo do buffer GL (origem do GL é embaixo)
            ctx.drawImage(cv, 0, cv.height - ch, cw, ch, 0, 0, cw, ch);
            ctx.restore();
          } else {
            if (!fallback) fallback = criarFallback(ctx, W, H);
            fallback(relogio, p, g);
          }

          B.sigilo(ctx, g, { cor: p.cor, brilho: 0.85 + 0.3 * e, miolo: B.clarear(p.cor, 0.85) });
        },
      };
    },
  });
})();
