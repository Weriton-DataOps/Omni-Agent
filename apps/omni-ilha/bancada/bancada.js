'use strict';

// Monta um cartão por variante registrada e roda um laço só para todas. Cada cartão tem três palcos
// (ilha no papel de parede escuro, no claro, e a lupa 5×); cada palco tem a sua instância da variante,
// porque o estado de partícula é por canvas.
//
// Parâmetros na URL (usados pelo capturar.js): ?so=b,c  ?energia=1  ?mira=1  ?densidade=1.4  ?escala=0.9
(() => {
  const B = window.OmniBancada;
  const url = new URLSearchParams(location.search);
  const W = 44;
  const H = 40;
  const LUPA = 5;
  const reduzido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const entrada = (id) => document.getElementById(id);
  const controles = ['energia', 'densidade', 'escala'];
  for (const id of controles) if (url.has(id)) entrada(id).value = url.get(id);
  if (url.has('cor')) entrada('cor').value = '#' + url.get('cor').replace('#', '');
  if (url.get('mira') === '1') entrada('mira').checked = true;
  const mostrarSaida = () => {
    for (const id of controles) entrada(id).nextElementSibling.textContent = Number(entrada(id).value).toFixed(2);
    document.body.classList.toggle('mira', entrada('mira').checked);
  };
  document.querySelector('.controles').addEventListener('input', mostrarSaida);
  mostrarSaida();

  const sigiloPng = new Image();
  sigiloPng.src = '../omni-sigilo.png';

  const so = url.get('so') ? url.get('so').split(',') : null;
  const grade = entrada('grade');
  const palcos = [];

  function palco(container, zoom) {
    const cv = document.createElement('canvas');
    container.appendChild(cv);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(W * zoom * dpr);
    cv.height = Math.round(H * zoom * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, 0, 0);
    return ctx;
  }

  for (const v of B.variantes) {
    if (so && !so.includes(v.id)) continue;
    const cartao = document.createElement('section');
    cartao.className = 'cartao';
    cartao.innerHTML = `<h2>${v.nome}<small>${v.id}</small></h2><p>${v.ideia}</p>
      <div class="cena">
        <div class="tela"><div class="ilha"></div><span class="rotulo">tamanho real</span></div>
        <div class="tela clara"><div class="ilha"></div><span class="rotulo">tamanho real</span></div>
        <div class="lupa"><span class="mira"></span></div>
      </div>`;
    grade.appendChild(cartao);
    const estado = { hover: false, energia: 0, erro: null };
    cartao.addEventListener('mouseenter', () => { estado.hover = true; });
    cartao.addEventListener('mouseleave', () => { estado.hover = false; });
    const alvos = [
      [cartao.querySelectorAll('.ilha')[0], 1],
      [cartao.querySelectorAll('.ilha')[1], 1],
      [cartao.querySelector('.lupa'), LUPA],
    ];
    for (const [container, zoom] of alvos) {
      const ctx = palco(container, zoom);
      let inst = null;
      try { inst = v.criar({ ctx, W, H, sigiloPng }); } catch (e) { estado.erro = e; }
      palcos.push({ v, ctx, inst, estado, cartao });
    }
  }

  function mostrarErro(p, e) {
    if (p.estado.erroMostrado) return;
    p.estado.erroMostrado = true;
    const el = document.createElement('div');
    el.className = 'erro';
    el.textContent = `erro: ${e && e.message ? e.message : e}`;
    p.cartao.appendChild(el);
    console.error(p.v.id, e);
  }

  let ultimo = performance.now();
  function laco(agora) {
    const dt = Math.min(50, agora - ultimo);
    ultimo = agora;
    const global = Number(entrada('energia').value);
    const base = {
      densidade: Number(entrada('densidade').value),
      escala: Number(entrada('escala').value),
      cor: entrada('cor').value,
      reduzido,
    };
    const vistos = new Set();
    for (const p of palcos) {
      if (!vistos.has(p.estado)) {
        vistos.add(p.estado);
        const alvo = Math.max(global, p.estado.hover ? 1 : 0);
        p.estado.energia += (alvo - p.estado.energia) * 0.08;
      }
      if (p.estado.erro) { mostrarErro(p, p.estado.erro); continue; }
      if (!p.inst) continue;
      try {
        p.inst.quadro(dt, agora, { ...base, energia: p.estado.energia });
      } catch (e) {
        p.estado.erro = e;
      }
    }
    requestAnimationFrame(laco);
  }
  // a energia da URL entra já assentada, para a captura não pegar a transição
  if (url.has('energia')) for (const p of palcos) p.estado.energia = Number(url.get('energia'));
  requestAnimationFrame(laco);
})();
