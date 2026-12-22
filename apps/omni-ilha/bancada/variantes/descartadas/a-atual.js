'use strict';

// A régua: a ilha de 13/10 (fumaca.js) com o PNG do sigilo e os fios em bolinha, só que centralizada.
// Fica na bancada para comparar; não é candidata.
OmniBancada.registrar({
  id: 'a',
  nome: 'A · como está hoje',
  ideia: 'PNG com a chama pintada + bolinhas de fumaça subindo. Agora centralizado; o resto igual a 13/10.',
  criar({ ctx, W, H, sigiloPng }) {
    const PI2 = Math.PI * 2;
    const fios = [];
    let acumulado = 0;
    return {
      quadro(dt, agora, p) {
        const lado = Math.min(W, H) * 0.92 * p.escala;
        const sx = (W - lado) / 2;
        const sy = (H - lado) / 2;
        const baseX = W / 2;
        const baseY = sy + lado * 0.42;
        ctx.clearRect(0, 0, W, H);
        if (!p.reduzido) {
          acumulado += dt;
          const intervalo = (120 - p.energia * 70) / Math.max(0.2, p.densidade);
          while (acumulado >= intervalo) {
            acumulado -= intervalo;
            fios.push({
              x: baseX + (Math.random() - 0.5) * lado * 0.3, y: baseY + (Math.random() - 0.5) * 4,
              vy: -(0.018 + Math.random() * 0.03), fase: Math.random() * PI2,
              giro: 0.004 + Math.random() * 0.006, amp: 2 + Math.random() * 3,
              vida: 0, max: 900 + Math.random() * 900, raio: 1.4 + Math.random() * 1.8,
            });
          }
          ctx.globalCompositeOperation = 'lighter';
          for (let i = fios.length - 1; i >= 0; i--) {
            const f = fios[i];
            f.vida += dt;
            const t = f.vida / f.max;
            if (t >= 1) { fios.splice(i, 1); continue; }
            const y = f.y + f.vy * f.vida;
            const x = f.x + Math.sin(f.fase + f.vida * f.giro) * f.amp * t;
            const a = Math.sin(t * Math.PI) * (0.10 + p.energia * 0.15);
            const raio = f.raio * (1 + t * 2.4);
            const g = ctx.createRadialGradient(x, y, 0, x, y, raio);
            g.addColorStop(0, OmniBancada.rgba(p.cor, a));
            g.addColorStop(1, OmniBancada.rgba(p.cor, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(x, y, raio, 0, PI2);
            ctx.fill();
          }
          ctx.globalCompositeOperation = 'source-over';
        }
        if (sigiloPng.complete && sigiloPng.naturalWidth) {
          const respiro = 0.5 - 0.5 * Math.cos((agora / 1900) * PI2);
          ctx.globalAlpha = 0.88 + 0.12 * respiro;
          ctx.drawImage(sigiloPng, sx, sy, lado, lado);
          ctx.globalAlpha = 1;
        }
      },
    };
  },
});
