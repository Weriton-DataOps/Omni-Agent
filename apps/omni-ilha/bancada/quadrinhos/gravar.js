'use strict';

// Grava cada expressão quadro a quadro, sem janela na tela, em tempo exato (não depende do relógio).
// Uso (Electron do omni-desktop, com ELECTRON_RUN_AS_NODE limpo):
//   electron.exe gravar.js <pasta_saida> [lib] [segundos] [fps] [expr1,expr2,...]
// Sai <pasta_saida>/<expr>/0001.png ...; o ffmpeg transforma em GIF/MP4 depois.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [saida, lib = 'neon', segundos = '3.2', fps = '20', lista = ''] = args;
if (!saida) {
  console.error('uso: gravar.js <pasta_saida> [lib] [segundos] [fps] [expr1,expr2,...]');
  process.exit(2);
}
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const janela = new BrowserWindow({
    width: 884, height: 960, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false },
  });
  const erros = [];
  janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 3) erros.push(msg); });
  const pagina = path.join(__dirname, 'quadrinhos.html');

  await janela.loadFile(pagina, { search: `lib=${lib}&grande&t=0` });
  await dormir(800);
  const nomes = lista ? lista.split(',') : await janela.webContents.executeJavaScript(
    "[...document.querySelectorAll('#botoes button')].map(b => b.textContent)");

  const feitos = [];
  for (const nome of nomes) {
    await janela.loadFile(pagina, { search: `lib=${lib}&grande&rotulo&t=0&expr=${encodeURIComponent(nome)}` });
    await dormir(700);
    const pasta = path.join(path.resolve(saida), nome);
    fs.mkdirSync(pasta, { recursive: true });
    const n = Math.round(Number(segundos) * Number(fps));
    for (let i = 0; i < n; i++) {
      await janela.webContents.executeJavaScript(`window.omniRender(${(i / Number(fps)).toFixed(4)})`);
      await dormir(15);
      const imagem = await janela.webContents.capturePage();
      fs.writeFileSync(path.join(pasta, String(i + 1).padStart(4, '0') + '.png'), imagem.toPNG());
    }
    const erroNaPagina = await janela.webContents.executeJavaScript(
      "[...document.querySelectorAll('.erro')].map(e => e.textContent).join(' | ')");
    feitos.push({ nome, quadros: n, erroNaPagina });
  }
  console.log(JSON.stringify({ feitos, erros }));
  app.quit();
});
