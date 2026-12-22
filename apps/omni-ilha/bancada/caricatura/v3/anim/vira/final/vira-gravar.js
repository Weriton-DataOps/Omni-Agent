'use strict';
// Gravador e medidor do vira.html, sempre com janela escondida (show:false).
//   electron.exe vira-gravar.js gravar <pasta_quadros> [segundos=10] [fps=30] [tam=768]
//   electron.exe vira-gravar.js fotos <pasta> <tam> <ang1,ang2,...>      poses paradas (?ang=)
//   electron.exe vira-gravar.js medir <saida.json> [segundos=15] [finish=0|1]
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [modo, saida, a1, a2, a3] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pagina = path.join(__dirname, 'vira.html');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

async function espera(janela) {
  for (let i = 0; i < 400; i++) {
    const ok = await janela.webContents.executeJavaScript('!!window.omniPronto || !!document.querySelector(".erro")');
    if (ok) break;
    await dormir(50);
  }
  const erro = await janela.webContents.executeJavaScript('(document.querySelector(".erro")||{}).textContent||""');
  if (erro) throw new Error('erro na página: ' + erro);
}
function janelaEscondida(tam, extra = {}) {
  return new BrowserWindow({ width: tam, height: tam, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false, ...extra } });
}

app.whenReady().then(async () => {
  const erros = [];
  try {
    if (modo === 'gravar') {
      const seg = Number(a1 || 10), fps = Number(a2 || 30), tam = Number(a3 || 768);
      const janela = janelaEscondida(tam);
      janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
      await janela.loadFile(pagina, { search: `gravar&tam=${tam}&dpr=1` });
      await espera(janela);
      fs.mkdirSync(saida, { recursive: true });
      const n = Math.round(seg * fps);
      for (let i = 0; i < n; i++) {
        await janela.webContents.executeJavaScript(`window.omniRender(${(i / fps).toFixed(5)})`);
        await dormir(10);
        const img = await janela.webContents.capturePage();
        fs.writeFileSync(path.join(saida, String(i + 1).padStart(4, '0') + '.png'), img.toPNG());
      }
      console.log(JSON.stringify({ quadros: n, erros }));
    } else if (modo === 'fotos') {
      const tam = Number(a1 || 512);
      fs.mkdirSync(saida, { recursive: true });
      const janela = janelaEscondida(tam);
      for (const g of String(a2).split(',')) {
        await janela.loadFile(pagina, { search: `gravar&tam=${tam}&dpr=1&ang=${g}` });
        await espera(janela);
        let img;
        for (let k = 0; k < 20; k++) {   // a captura logo depois de recarregar pode vir vazia: repete até ter o quadro
          await janela.webContents.executeJavaScript('window.omniRender(2)');
          await dormir(80);
          img = await janela.webContents.capturePage();
          const b = img.toBitmap();
          let soma = 0; for (let i = 0; i < b.length; i += 4 * 97) soma += b[i] + b[i + 1] + b[i + 2];
          if (soma > 0) break;
        }
        fs.writeFileSync(path.join(saida, `ang${g}.png`), img.toPNG());
      }
      console.log('fotos ok');
    } else if (modo === 'medir') {
      const seg = Number(a1 || 15), finish = a2 === '1';
      const janela = janelaEscondida(400, { offscreen: true });
      janela.webContents.setFrameRate(60); janela.webContents.on('paint', () => {});
      janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
      await janela.loadFile(pagina, { search: `medir&tam=400&fps=60&dpr=1${finish ? '&finish' : ''}` });
      await espera(janela);
      await dormir(1500);
      const base = await janela.webContents.executeJavaScript('window.omniMedidas().length');
      const pidRender = janela.webContents.getOSProcessId();
      const acum = (m) => Object.fromEntries(m.map((p) => [p.pid, { tipo: p.type, s: p.cpu.cumulativeCPUUsage || 0, mem: p.memory.workingSetSize }]));
      const ini = acum(app.getAppMetrics());
      const t0 = Date.now();
      await dormir(seg * 1000);
      const fim = acum(app.getAppMetrics());
      const parede = (Date.now() - t0) / 1000;
      const nucleo = {};
      for (const [pid, f] of Object.entries(fim)) {
        if (!ini[pid]) continue;
        nucleo[Number(pid) === pidRender ? 'render' : f.tipo] = Math.round(((f.s - ini[pid].s) / parede) * 100 * 10) / 10;
      }
      const ms = (await janela.webContents.executeJavaScript('window.omniMedidas()')).slice(base);
      const ord = ms.slice().sort((x, y) => x - y);
      const r2 = (x) => Math.round(x * 1000) / 1000;
      const gpu = await janela.webContents.executeJavaScript(
        "(()=>{const g=document.createElement('canvas').getContext('webgl2');const e=g&&g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'?'})()");
      const res = {
        gpu, janela: '400x400 escondida offscreen, DPR 1, 60 fps pedidos', segundos: seg,
        modo: finish ? 'com gl.finish (inclui a GPU terminar o quadro)' : 'sem gl.finish (CPU para emitir o quadro)',
        quadros: ms.length, fpsMedido: r2(ms.length / parede),
        desenhoMs: { media: r2(ms.reduce((s, x) => s + x, 0) / Math.max(1, ms.length)), p95: r2(ord[Math.floor(ord.length * 0.95)] || 0), max: r2(ord[ord.length - 1] || 0) },
        cpuPctDeUmNucleo: nucleo,
        memoriaRenderMB: r2((fim[pidRender] || {}).mem / 1024 || 0),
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
