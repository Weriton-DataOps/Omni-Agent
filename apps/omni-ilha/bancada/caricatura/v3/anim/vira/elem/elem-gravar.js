'use strict';
// Gravador do Omni por elementos, sempre com janela escondida (show:false). Mesmo método do rig-gravar.js do rig-cola.
//   electron.exe elem-gravar.js gravar <pasta_quadros> [segundos=30.4] [fps=30] [tam=768]
//   electron.exe elem-gravar.js poses <pasta> <tam> <yaw[:pitch],...> [extra]   (uma foto por pose fixa, t=2 s; pose_<yaw>p<pitch>.png)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const [modo, saida, a1, a2, a3] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pagina = path.join(__dirname, 'elem.html');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.on('window-all-closed', () => {});

async function espera(janela) {
  for (let i = 0; i < 400; i++) {
    if (await janela.webContents.executeJavaScript('!!window.omniPronto || !!document.querySelector(".erro")')) break;
    await dormir(50);
  }
  const erro = await janela.webContents.executeJavaScript('(document.querySelector(".erro")||{}).textContent||""');
  if (erro) throw new Error('erro na página: ' + erro);
}
async function abre(tam, busca) {
  const janela = new BrowserWindow({ width: tam, height: tam, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false } });
  const erros = [];
  janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2 && !/Security Warning/.test(msg)) erros.push(msg); });
  await janela.loadFile(pagina, { search: busca });
  await espera(janela);
  return { janela, erros };
}
async function foto(janela) {   // pixels do próprio canvas, sem passar pelo compositor
  const url = await janela.webContents.executeJavaScript("document.getElementById('tela').toDataURL('image/png')");
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

app.whenReady().then(async () => {
  try {
    if (modo === 'gravar') {
      const seg = Number(a1 || 30.4), fps = Number(a2 || 30), tam = Number(a3 || 768);
      const { janela, erros } = await abre(tam, `gravar&tam=${tam}&dpr=1`);
      fs.mkdirSync(saida, { recursive: true });
      const n = Math.round(seg * fps);
      let anterior = null, refeitos = 0;
      for (let i = 0; i < n; i++) {
        let png = null;
        for (let tent = 0; tent < 4; tent++) {
          const url = await janela.webContents.executeJavaScript(
            `(window.omniRender(${(i / fps).toFixed(5)}), document.getElementById('tela').toDataURL('image/png'))`);
          png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
          const h = crypto.createHash('sha1').update(png).digest('hex');
          if (h !== anterior) { anterior = h; break; }
          refeitos++; png = null;
          await janela.webContents.executeJavaScript('window.omniRender(-1)');
        }
        if (!png) throw new Error('quadro ' + (i + 1) + ' repetido igual ao anterior');
        fs.writeFileSync(path.join(saida, String(i + 1).padStart(4, '0') + '.png'), png);
      }
      console.log(JSON.stringify({ quadros: n, refeitos, erros }));
    } else if (modo === 'medir') {   // medir <ignorado> [quadros=300] [tam=768] [extra]: ms por quadro com gl.finish
      const nq = Number(a1 || 300), tam = Number(a2 || 768);
      const { janela, erros } = await abre(tam, `gravar&medir&finish&tam=${tam}&dpr=1${a3 ? '&' + a3 : ''}`);
      const ms = await janela.webContents.executeJavaScript(
        `(() => { for (let i = 0; i < ${nq}; i++) window.omniRender(i / 60); return window.omniMedidas(); })()`);
      const gpu = await janela.webContents.executeJavaScript(
        "(() => { const g = document.createElement('canvas').getContext('webgl2', { powerPreference: 'low-power' }); const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?'; })()");
      erros.unshift(gpu);
      const ord = ms.slice(30).sort((x, y) => x - y);
      const med = ord[Math.floor(ord.length / 2)], p95 = ord[Math.floor(ord.length * 0.95)];
      console.log(JSON.stringify({ quadros: ms.length, medianaMs: +med.toFixed(2), p95Ms: +p95.toFixed(2), fpsEstimado: Math.round(1000 / med), erros }));
    } else if (modo === 'poses') {
      const tam = Number(a1 || 512);
      fs.mkdirSync(saida, { recursive: true });
      const { janela, erros } = await abre(tam, `gravar&tam=${tam}&dpr=1`);
      janela.destroy();
      for (const g of String(a2).split(',')) {
        const [yaw, pit = '0'] = g.split(':');
        const { janela, erros: e2 } = await abre(tam, `gravar&tam=${tam}&dpr=1&ang=${yaw}&pit=${pit}${a3 ? '&' + a3 : ''}`);
        erros.push(...e2);
        await janela.webContents.executeJavaScript('window.omniRender(2)');
        await dormir(30);
        fs.writeFileSync(path.join(saida, `pose_${yaw}p${pit}.png`), await foto(janela));
        janela.destroy();
      }
      console.log(JSON.stringify({ poses: 'ok', erros }));
    }
  } catch (e) {
    console.error('FALHA', e && e.stack || e);
    process.exitCode = 1;
  }
  app.quit();
});
