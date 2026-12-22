'use strict';
// Gravador das reacoes do Omni (copia do expr-gravar.js), sempre com janela escondida (show:false).
//   electron.exe reacoes-gravar.js gravar <pasta_quadros> [segundos=12] [fps=30] [tam=720] [busca_extra] [pagina.html]   (+ estado.json por quadro)
//   electron.exe reacoes-gravar.js poses <pasta> <tam> <yaw:pit,yaw:pit,...> [extra]          (pose parada, t=2 s)
//   electron.exe reacoes-gravar.js medir <saida.json> [segundos=20] [finish=0|1]             (400x400 offscreen a 60 fps)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const [modo, saida, a1, a2, a3, a4, a5] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pagina = modo === 'gravar' && a5 ? path.resolve(a5) : path.join(__dirname, 'reacoes.html');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.on('window-all-closed', () => {});

async function espera(janela) {
  for (let i = 0; i < 300; i++) {
    if (await janela.webContents.executeJavaScript('!!window.omniPronto || !!document.querySelector(".erro")')) break;
    await dormir(50);
  }
  const erro = await janela.webContents.executeJavaScript('(document.querySelector(".erro")||{}).textContent||""');
  if (erro) throw new Error('erro na página: ' + erro);
}
async function abre(tam, busca, off) {
  const janela = new BrowserWindow({ width: tam, height: tam, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false, offscreen: !!off } });
  const erros = [];
  janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
  if (off) { janela.webContents.setFrameRate(60); janela.webContents.on('paint', () => {}); }
  await janela.loadFile(pagina, { search: busca });
  await espera(janela);
  return { janela, erros };
}
async function foto(janela) {
  const url = await janela.webContents.executeJavaScript("document.getElementById('tela').toDataURL('image/png')");
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}
const gpuJs = "(()=>{const g=document.createElement('canvas').getContext('webgl2');const e=g&&g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'?'})()";

app.whenReady().then(async () => {
  try {
    if (modo === 'gravar') {
      const seg = Number(a1 || 12), fps = Number(a2 || 30), tam = Number(a3 || 720);
      const { janela, erros } = await abre(tam, `gravar&tam=${tam}&dpr=1${a4 && a4 !== "-" ? "&" + a4 : ""}`);
      fs.mkdirSync(saida, { recursive: true });
      const n = Math.round(seg * fps);
      const estados = [];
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
        estados.push(Object.assign({ q: i + 1, t: +(i / fps).toFixed(4) }, await janela.webContents.executeJavaScript('window.omniEstado()')));
        fs.writeFileSync(path.join(saida, String(i + 1).padStart(4, '0') + '.png'), png);
      }
      fs.writeFileSync(path.join(saida, 'estado.json'), JSON.stringify(estados));
      console.log(JSON.stringify({ quadros: n, refeitos, gpu: await janela.webContents.executeJavaScript(gpuJs), erros }));
    } else if (modo === 'poses') {
      const tam = Number(a1 || 512);
      fs.mkdirSync(saida, { recursive: true });
      for (const par of String(a2).split(',')) {
        const [y, p] = par.split(':');
        const { janela, erros } = await abre(tam, `gravar&tam=${tam}&dpr=1&yaw=${y}&pit=${p || 0}${a3 ? '&' + a3 : ''}`);
        await janela.webContents.executeJavaScript('window.omniRender(2)');
        await dormir(30);
        fs.writeFileSync(path.join(saida, `pose_${y}_${p || 0}.png`), await foto(janela));
        if (erros.length) console.log('erros', erros);
        janela.destroy();
      }
      console.log('poses ok');
    } else if (modo === 'medir') {
      const seg = Number(a1 || 20), finish = a2 === '1';
      const { janela, erros } = await abre(400, `medir&tam=400&fps=60&dpr=1${finish ? '&finish' : ''}`, true);
      await dormir(1500);
      const base = await janela.webContents.executeJavaScript('window.omniMedidas().length');
      const t0 = Date.now();
      while (Date.now() - t0 < seg * 1000) await dormir(500);
      const ms = (await janela.webContents.executeJavaScript('window.omniMedidas()')).slice(base);
      const ord = ms.slice().sort((x, y) => x - y);
      const media = ms.reduce((s, x) => s + x, 0) / Math.max(1, ms.length);
      const r3 = (x) => Math.round(x * 1000) / 1000;
      const res = {
        gpuRelatada: await janela.webContents.executeJavaScript(gpuJs),
        janela: '400x400 escondida, DPR 1, offscreen + setFrameRate(60), laco requestAnimationFrame, roteiro rodando',
        modo: finish ? 'com gl.finish() (inclui a GPU terminar o quadro)' : 'sem gl.finish (custo de CPU para emitir)',
        segundos: seg, quadros: ms.length, fps: r3(ms.length / seg),
        msPorQuadro: { media: r3(media), p95: r3(ord[Math.floor(ord.length * 0.95)] || 0), max: r3(ord[ord.length - 1] || 0) },
        erros,
      };
      fs.writeFileSync(saida, JSON.stringify(res, null, 2));
      console.log(JSON.stringify(res));
    }
  } catch (e) {
    console.error('FALHA', e && e.stack || e);
    process.exitCode = 1;
  }
  app.quit();
});
