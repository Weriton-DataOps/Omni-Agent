'use strict';
// Gravador e medidor do Omni C360, sempre com janela escondida (show:false, paintWhenInitiallyHidden).
//   electron.exe c360-gravar.js gravar <pasta_quadros> [segundos=9.5] [fps=30] [tam=768]
//      quadro a quadro em tempo exato (window.omniRender(t)), PNG por quadro
//   electron.exe c360-gravar.js poses <pasta> <tam> <yaw1,yaw2,...> [t=2]
//      poses paradas (window.omniPose) para inspeção, um PNG por ângulo
//   electron.exe c360-gravar.js medir <saida.json> [segundos=20] [finish=0|1] [esc=1]
//      tempo real a 60 fps numa janela 400x400 offscreen escondida, roteiro em laço (pior caso: girando)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [modo, saida, a1, a2, a3, a4] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pagina = path.join(__dirname, 'c360.html');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

async function espera(janela) {
  for (let i = 0; i < 200; i++) {
    const ok = await janela.webContents.executeJavaScript('!!window.omniPronto || !!document.querySelector(".erro")');
    if (ok) break;
    await dormir(50);
  }
  const erro = await janela.webContents.executeJavaScript('(document.querySelector(".erro")||{}).textContent||""');
  if (erro) throw new Error('erro na página: ' + erro);
}
// espera o compositor pegar o quadro novo (2 rAF, com teto de tempo) antes de capturar
const QUADRO = (js) => `new Promise((r) => { ${js}; let n = 0; const f = () => (++n >= 2 ? r(1) : requestAnimationFrame(f)); requestAnimationFrame(f); setTimeout(() => r(0), 3000); })`;
let atrasos = 0;   // quadros em que o compositor não respondeu a tempo (deve ficar 0)
const GPU = "(()=>{const g=document.createElement('canvas').getContext('webgl2');const e=g&&g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'?'})()";
function janelaEscondida(tam, extra = {}) {
  return new BrowserWindow({ width: tam, height: tam, useContentSize: true, show: false, paintWhenInitiallyHidden: true, frame: false,
    webPreferences: { backgroundThrottling: false, ...extra } });
}

app.whenReady().then(async () => {
  const erros = [];
  try {
    if (modo === 'gravar') {
      const seg = Number(a1 || 9.5), fps = Number(a2 || 30), tam = Number(a3 || 768);
      const janela = janelaEscondida(tam);
      janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
      await janela.loadFile(pagina, { search: `gravar&tam=${tam}&dpr=1` });
      await espera(janela);
      fs.mkdirSync(saida, { recursive: true });
      const n = Math.round(seg * fps);
      const t0 = Date.now();
      for (let i = 0; i < n; i++) {
        if (!(await janela.webContents.executeJavaScript(QUADRO(`window.omniRender(${(i / fps).toFixed(5)})`)))) atrasos++;
        const img = await janela.webContents.capturePage();
        fs.writeFileSync(path.join(saida, String(i + 1).padStart(4, '0') + '.png'), img.toPNG());
      }
      const gpu = await janela.webContents.executeJavaScript(GPU);
      console.log(JSON.stringify({ quadros: n, segundos: (Date.now() - t0) / 1000, gpu, atrasos, erros }));
    } else if (modo === 'poses') {
      const tam = Number(a1 || 512), yaws = String(a2 || '0').split(',').map((v) => v.split(':').map(Number)), t = Number(a3 || 2);
      const janela = janelaEscondida(tam);
      janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
      await janela.loadFile(pagina, { search: `gravar&tam=${tam}&dpr=1` });
      await espera(janela);
      fs.mkdirSync(saida, { recursive: true });
      await janela.webContents.executeJavaScript(`window.omniRender(${t})`);
      for (const y of yaws) {
        if (!(await janela.webContents.executeJavaScript(QUADRO(`window.omniPose(${y[0]}, ${y[1] || 0}, 0)`)))) atrasos++;
        await dormir(30);
        const nome = (y[0] < 0 ? 'm' : 'p') + String(Math.abs(y[0])).padStart(3, '0') + (y[1] ? (y[1] < 0 ? 'b' : 'c') + String(Math.abs(y[1])).padStart(2, '0') : '') + '.png';
        fs.writeFileSync(path.join(saida, nome), (await janela.webContents.capturePage()).toPNG());
      }
      console.log(JSON.stringify({ poses: yaws.length, atrasos, erros }));
    } else if (modo === 'gpu') {
      // electron.exe c360-gravar.js gpu <saida.json> [tam=400]
      // tempo de GPU por quadro: omniRender + readPixels de 1 px (obriga a GPU a terminar), 300 quadros do roteiro
      const tam = Number(a1 || 400);
      const janela = janelaEscondida(tam);
      await janela.loadFile(pagina, { search: `gravar&tam=${tam}&dpr=1` });
      await espera(janela);
      const r = await janela.webContents.executeJavaScript(`(() => {
        const cv = document.querySelector('canvas'); const gl = cv.getContext('webgl2'); const px = new Uint8Array(4);
        const um = (t) => { window.omniRender(t); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
        for (let i = 0; i < 30; i++) um(i / 30);
        const ms = [];
        for (let i = 0; i < 285; i++) { const a = performance.now(); um(i / 30); ms.push(performance.now() - a); }
        const o = ms.slice().sort((x, y) => x - y);
        return { tam: cv.width + 'x' + cv.height, quadros: ms.length, msMedia: ms.reduce((s, x) => s + x, 0) / ms.length, msP95: o[Math.floor(o.length * 0.95)], msMax: o[o.length - 1] };
      })()`);
      r.gpu = await janela.webContents.executeJavaScript(GPU);
      r.leitura = 'ms por quadro do roteiro inteiro (inclui as viradas), com readPixels forçando a GPU a terminar: é o tempo de GPU + ida e volta; orçamento a 60 fps = 16,7 ms';
      fs.writeFileSync(saida, JSON.stringify(r, null, 2));
      console.log(JSON.stringify(r));
    } else if (modo === 'medir') {
      const seg = Number(a1 || 20), finish = a2 === '1', esc = Number(a3 || 1);
      const janela = janelaEscondida(400, { offscreen: true });
      janela.webContents.setFrameRate(60); janela.webContents.on('paint', () => {});
      janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
      await janela.loadFile(pagina, { search: `medir&tam=400&fps=60&dpr=1&esc=${esc}${finish ? '&finish' : ''}` });
      await espera(janela);
      await dormir(1500); // aquece
      const base = await janela.webContents.executeJavaScript('window.omniMedidas().length');
      const pidRender = janela.webContents.getOSProcessId();
      const amostras = [];
      const acum = (m) => Object.fromEntries(m.map((p) => [p.pid, { tipo: p.type, s: p.cpu.cumulativeCPUUsage || 0 }]));
      const ini = acum(app.getAppMetrics());
      const t0 = Date.now();
      while (Date.now() - t0 < seg * 1000) {
        await dormir(1000);
        const m = app.getAppMetrics();
        amostras.push(m.map((p) => ({ pid: p.pid, tipo: p.type, cpu: p.cpu.percentCPUUsage, memKB: p.memory.workingSetSize, privKB: p.memory.privateBytes })));
      }
      const fim = acum(app.getAppMetrics());
      const parede = (Date.now() - t0) / 1000;
      const nucleo = {};
      for (const [pid, f] of Object.entries(fim)) {
        if (!ini[pid]) continue;
        const nome = Number(pid) === pidRender ? 'render' : f.tipo;
        nucleo[nome] = Math.round(((f.s - ini[pid].s) / parede) * 100 * 1000) / 1000;
      }
      const ms = (await janela.webContents.executeJavaScript('window.omniMedidas()')).slice(base);
      const ord = ms.slice().sort((x, y) => x - y);
      const media = (v) => v.reduce((s, x) => s + x, 0) / Math.max(1, v.length);
      const porTipo = (tipo, filtro) => amostras.map((a) => a.filter((p) => p.tipo === tipo && (!filtro || filtro(p))));
      const render = porTipo('Tab', (p) => p.pid === pidRender).map((l) => l[0]).filter(Boolean);
      const gpuP = porTipo('GPU').map((l) => l[0]).filter(Boolean);
      const browser = porTipo('Browser').map((l) => l[0]).filter(Boolean);
      const gpu = await janela.webContents.executeJavaScript(GPU);
      const r2 = (x) => Math.round(x * 1000) / 1000;
      const res = {
        maquina: 'GTX 1650 + i5-10500H (notebook do Weriton)',
        gpuRelatada: gpu,
        janela: '400x400 escondida (show:false), offscreen:true + setFrameRate(60), DPR 1, laço requestAnimationFrame, roteiro de virada em laço',
        resolucaoInterna: Math.round(400 * esc) + 'x' + Math.round(400 * esc),
        segundos: seg,
        modo: finish ? 'com gl.finish() dentro da medida (inclui o tempo da GPU terminar o quadro)' : 'sem gl.finish (custo de CPU para emitir o quadro; GPU assíncrona)',
        quadros: ms.length,
        fpsMedido: r2(ms.length / parede),
        desenhoMs: { media: r2(media(ms)), p95: r2(ord[Math.floor(ord.length * 0.95)] || 0), max: r2(ord[ord.length - 1] || 0) },
        cpuPctRender: { media: r2(media(render.map((p) => p.cpu))), max: r2(Math.max(...render.map((p) => p.cpu))) },
        cpuPctGpuProcesso: { media: r2(media(gpuP.map((p) => p.cpu))) },
        cpuPctBrowser: { media: r2(media(browser.map((p) => p.cpu))) },
        cpuPctDeUmNucleoPorTempoAcumulado: nucleo,
        memoriaMB: {
          renderWorkingSet: r2(media(render.map((p) => p.memKB)) / 1024),
          renderPrivado: r2(media(render.map((p) => p.privKB)) / 1024),
          gpuProcessoWorkingSet: r2(media(gpuP.map((p) => p.memKB)) / 1024),
        },
        observacao: 'cpuPctDeUmNucleoPorTempoAcumulado = delta do cumulativeCPUUsage / tempo de relógio (100 = um núcleo lógico inteiro; o i5-10500H tem 12). Com finish, desenhoMs ~ tempo de GPU por quadro (orçamento de 16,7 ms a 60 fps).',
        erros,
      };
      fs.writeFileSync(saida, JSON.stringify(res, null, 2));
      console.log(JSON.stringify(res));
    }
  } catch (e) {
    console.error('FALHA', e && e.stack || e, erros);
    process.exitCode = 1;
  }
  app.quit();
});
