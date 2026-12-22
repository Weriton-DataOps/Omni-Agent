'use strict';

// O alvo: a chama da arte original (chama/chama-omni-dados.js), parada, com o sigilo vetorial por
// cima, alinhada pelo anel. Não é candidata; é contra o que as candidatas são julgadas.
OmniBancada.registrar({
  id: 'r',
  nome: 'R · a arte, parada (alvo)',
  ideia: 'A chama da arte do Omni, sem animação, com o sigilo vetorial no lugar do pintado. É isto que tem que se mexer.',
  criar({ ctx, W, H }) {
    const chama = OmniBancada.chamaImagem();
    return {
      quadro(dt, agora, p) {
        const g = OmniBancada.encaixe(W, H, p.escala);
        ctx.clearRect(0, 0, W, H);
        OmniBancada.desenharChama(ctx, chama, g);
        OmniBancada.sigilo(ctx, g, { cor: p.cor, brilho: 0.8 });
      },
    };
  },
});
