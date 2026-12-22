'use strict';

// Núcleo da bancada: o registro das variantes e o sigilo vetorial canônico.
//
// O sigilo foi medido no omni-512.png (Overcore Studio\apps\omni-pessoal\recursos) e reescrito em
// vetor, em unidades do raio externo do anel (R). Em 32 px o PNG vira borrão porque a chama pintada
// come o traço; em vetor, anel, núcleo e lâmina ficam nítidos em qualquer tamanho, e a chama passa a
// ser só a viva, desenhada por cada variante.
//
//   haste    de cy − 1,62R até cy − R (encosta no topo do anel)
//   anel     raio R, aberto embaixo (±23° em torno do fundo), por onde a lâmina sai
//   núcleo   círculo de raio 0,26R com ponto no centro
//   lâmina   de cy + 0,26R até cy + 3,08R, afinando até a ponta
//
// Contrato de uma variante (arquivo em variantes/):
//   OmniBancada.registrar({
//     id: 'b', nome: 'Nome curto', ideia: 'uma frase sobre o conceito',
//     criar({ ctx, W, H, sigiloPng }) {           // ctx já escalado: desenhe em px lógicos W×H
//       return { quadro(dt, agora, p) { ... } };   // limpa e desenha um quadro inteiro
//     },
//   });
//   p = { energia 0..1 (já suavizada; 1 = hover), densidade 0..2, escala 0.6..1.3, cor '#rrggbb',
//         reduzido (prefers-reduced-motion: sem movimento, só o quadro parado) }
(() => {
  const variantes = [];

  function registrar(v) { variantes.push(v); }

  // '#5fb4cc' → { r, g, b }, e um rgba() pronto.
  function rgb(hex) {
    const n = parseInt(String(hex).replace('#', ''), 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function rgba(hex, a) {
    const c = rgb(hex);
    return `rgba(${c.r},${c.g},${c.b},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  }
  // Mistura a cor com branco (t = 0 nada, 1 branco): o miolo quente de uma chama azul é quase branco.
  function clarear(hex, t) {
    const c = rgb(hex);
    const m = (v) => Math.round(v + (255 - v) * t);
    return `rgb(${m(c.r)},${m(c.g)},${m(c.b)})`;
  }

  // Geometria do sigilo para um centro de anel (cx, cy) e raio R.
  function geometria(cx, cy, R) {
    return {
      cx, cy, R,
      haste: { x: cx, y0: cy - 1.62 * R, y1: cy - R },
      anel: { abertura: (23 * Math.PI) / 180 },
      nucleo: { r: 0.26 * R },
      lamina: { y0: cy + 0.26 * R, y1: cy + 3.08 * R, largura: 0.11 * R },
      caixa: { x0: cx - R, x1: cx + R, y0: cy - 1.62 * R, y1: cy + 3.08 * R },
    };
  }

  // Onde pôr o sigilo dentro de W×H: o meio da caixa do glifo (4,7R de altura × 2R de largura) cai
  // no meio de W×H. A caixa vai de cy − 1,62R a cy + 3,08R, então o meio dela é cy + 0,73R.
  function encaixe(W, H, escala = 1, folga = 0.1) {
    const R = (H * (1 - 2 * folga) * escala) / 4.7;
    return geometria(W / 2, H / 2 - 0.73 * R, R);
  }

  // Desenha o sigilo vetorial. traco = espessura em px (mín. 1,1 para não sumir em 32 px).
  // brilho 0..1 = halo; nucleoCor = cor do miolo (quase branco por padrão).
  function sigilo(ctx, g, o = {}) {
    const cor = o.cor || '#2f6bff';
    const traco = Math.max(1.1, o.traco || 0.09 * g.R);
    const brilho = o.brilho == null ? 0.6 : o.brilho;
    const miolo = o.miolo || clarear(cor, 0.72);
    const alfa = o.alfa == null ? 1 : o.alfa;
    const { cx, cy, R } = g;

    ctx.save();
    ctx.globalAlpha *= alfa;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const tracar = (larg, estilo) => {
      ctx.strokeStyle = estilo;
      ctx.lineWidth = larg;
      // haste
      ctx.beginPath();
      ctx.moveTo(cx, g.haste.y0);
      ctx.lineTo(cx, g.haste.y1);
      ctx.stroke();
      // anel aberto embaixo: canvas mede ângulo a partir de +x no sentido horário; o fundo é π/2
      ctx.beginPath();
      ctx.arc(cx, cy, R, Math.PI / 2 + g.anel.abertura, Math.PI / 2 - g.anel.abertura + Math.PI * 2);
      ctx.stroke();
      // núcleo
      ctx.beginPath();
      ctx.arc(cx, cy, g.nucleo.r, 0, Math.PI * 2);
      ctx.stroke();
    };
    const lamina = (estilo, extra) => {
      const w = Math.max(traco, g.lamina.largura) + extra;
      ctx.fillStyle = estilo;
      ctx.beginPath();
      ctx.moveTo(cx - w / 2, g.lamina.y0);
      ctx.lineTo(cx + w / 2, g.lamina.y0);
      ctx.lineTo(cx + extra * 0.25, g.lamina.y1);
      ctx.lineTo(cx - extra * 0.25, g.lamina.y1);
      ctx.closePath();
      ctx.fill();
    };

    // halo: o mesmo traço, largo e transparente, somado (dá o neon sem blur caro)
    if (brilho > 0) {
      ctx.globalCompositeOperation = 'lighter';
      tracar(traco * 4.2, rgba(cor, 0.10 * brilho));
      tracar(traco * 2.4, rgba(cor, 0.22 * brilho));
      lamina(rgba(cor, 0.16 * brilho), traco * 2);
      ctx.globalCompositeOperation = 'source-over';
    }
    // corpo na cor, miolo claro por cima (traço de neon: borda colorida, centro branco-azulado)
    tracar(traco, cor);
    lamina(cor, 0);
    tracar(Math.max(0.6, traco * 0.45), miolo);
    lamina(miolo, -Math.max(traco, g.lamina.largura) * 0.5);
    // ponto central
    ctx.fillStyle = miolo;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(0.7, traco * 0.55), 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // A chama da arte (window.OmniChama, de chama/chama-omni-dados.js) como <img> pronta. É data: URI,
  // então pode ir para canvas e para textura WebGL sem contaminar, mesmo em file://.
  let chamaImg = null;
  function chamaImagem() {
    if (!chamaImg && window.OmniChama) {
      chamaImg = new Image();
      chamaImg.src = window.OmniChama.src;
    }
    return chamaImg;
  }
  // Onde a imagem da chama cai para o sigilo de geometria g: escala pelo R do anel e casa o centro.
  // Devolve { x, y, w, h, k } em px lógicos (k = px lógico por px da imagem).
  function chamaCaixa(g) {
    const c = window.OmniChama;
    const k = g.R / c.R;
    return { x: g.cx - c.cx * k, y: g.cy - c.cy * k, w: c.largura * k, h: c.altura * k, k };
  }
  function desenharChama(ctx, img, g, alfa = 1) {
    if (!img || !img.complete || !img.naturalWidth) return;
    const b = chamaCaixa(g);
    ctx.save();
    ctx.globalAlpha *= alfa;
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(img, b.x, b.y, b.w, b.h);
    ctx.restore();
  }

  window.OmniBancada = {
    registrar, variantes, rgb, rgba, clarear, geometria, encaixe, sigilo,
    chamaImagem, chamaCaixa, desenharChama,
  };
})();
