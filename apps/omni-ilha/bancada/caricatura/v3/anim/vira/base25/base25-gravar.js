'use strict';
// Gravador da virada 2.5D, sempre com janela escondida.
//   electron.exe base25-gravar.js gravar <pasta_quadros> [segundos=10] [fps=30] [tam=768]
//   electron.exe base25-gravar.js poses <pasta> <tam> <graus,graus,...>   (uma foto por ângulo fixo, t=2 s)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [modo, saida, a1, a2, a3] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pagina = path.join(__dirname, 'base25.html');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.on('window-all-closed', () => {}); // entre uma pose e outra não há janela: não encerrar

async function abre(tam, extra) {
  const janela = new BrowserWindow({ width: tam, height: tam, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false } });
  const erros = [];
  janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
  await janela.loadFile(pagina, { search: `gravar&tam=${tam}&dpr=1${extra || ''}` });
  for (let i = 0; i < 200; i++) {
    if (await janela.webContents.executeJavaScript('!!window.omniPronto || !!document.querySelector(".erro")')) break;
    await dormir(50);
  }
  const erro = await janela.webContents.executeJavaScript('(document.querySelector(".erro")||{}).textContent||""');
  if (erro) throw new Error('erro na página: ' + erro);
  return { janela, erros };
}

app.whenReady().then(async () => {
  try {
    if (modo === 'gravar') {
      const seg = Number(a1 || 10), fps = Number(a2 || 30), tam = Number(a3 || 768);
      const { janela, erros } = await abre(tam);
      fs.mkdirSync(saida, { recursive: true });
      const n = Math.round(seg * fps);
      for (let i = 0; i < n; i++) {
        await janela.webContents.executeJavaScript(`window.omniRender(${(i / fps).toFixed(5)})`);
        await dormir(10);
        fs.writeFileSync(path.join(saida, String(i + 1).padStart(4, '0') + '.png'), (await janela.webContents.capturePage()).toPNG());
      }
      console.log(JSON.stringify({ quadros: n, erros }));
    } else if (modo === 'poses') {
      const tam = Number(a1 || 512);
      fs.mkdirSync(saida, { recursive: true });
      for (const g of String(a2).split(',')) {
        const { janela } = await abre(tam, `&ang=${g}`);
        await janela.webContents.executeJavaScript('window.omniRender(2)');
        await dormir(30);
        fs.writeFileSync(path.join(saida, `pose_${g}.png`), (await janela.webContents.capturePage()).toPNG());
        janela.destroy();
      }
      console.log('poses ok');
    }
  } catch (e) {
    console.error('FALHA', e && e.stack || e);
    process.exitCode = 1;
  }
  app.quit();
});
