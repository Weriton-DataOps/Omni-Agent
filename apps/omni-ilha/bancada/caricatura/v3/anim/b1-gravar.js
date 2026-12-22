'use strict';
// b1-gravar.js — grava o b1.html quadro a quadro numa janela que nunca aparece, em tempo exato.
// Uso (Electron do omni-desktop, ELECTRON_RUN_AS_NODE fora do ambiente):
//   electron.exe b1-gravar.js <pasta_saida> [segundos=8] [fps=30] [tam=512] [tempos=t1,t2,...]
// Com "tempos", grava só aqueles instantes (para a tira de quadros); sem, grava o vídeo inteiro.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--') && !a.endsWith('.js'));
const [saida, segundos = '8', fps = '30', tam = '512', tempos = '', extra = ''] = args; // extra: ex. "fixo&estado=erro"
if (!saida) { console.error('uso: b1-gravar.js <pasta_saida> [segundos] [fps] [tam] [tempos]'); process.exit(2); }
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const T = Number(tam);
  const janela = new BrowserWindow({
    width: T, height: T, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false },
  });
  const erros = [];
  janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
  await janela.loadFile(path.join(__dirname, 'b1.html'), { search: `gravar&tam=${T}${extra ? '&' + extra : ''}` });
  for (let k = 0; k < 100; k++) {
    if (await janela.webContents.executeJavaScript('document.body.dataset.pronto === "1"')) break;
    await dormir(20);
  }
  const pasta = path.resolve(saida);
  fs.mkdirSync(pasta, { recursive: true });
  const lista = tempos
    ? tempos.split(',').map(Number)
    : Array.from({ length: Math.round(Number(segundos) * Number(fps)) }, (_, i) => i / Number(fps));
  const t0 = Date.now();
  for (let i = 0; i < lista.length; i++) {
    const url = await janela.webContents.executeJavaScript(`(window.omniAte(${lista[i].toFixed(6)}), window.omniQuadroPNG())`);
    const nome = tempos ? `t${lista[i].toFixed(2)}.png` : String(i + 1).padStart(4, '0') + '.png';
    fs.writeFileSync(path.join(pasta, nome), Buffer.from(url.split(',')[1], 'base64'));
  }
  console.log(JSON.stringify({ quadros: lista.length, segundosGravando: (Date.now() - t0) / 1000, erros }));
  janela.destroy();
  app.exit(0);
});
