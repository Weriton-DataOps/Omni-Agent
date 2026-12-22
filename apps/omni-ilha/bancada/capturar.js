'use strict';

// Tira PNGs da bancada sem abrir janela na tela, para quem desenha conseguir ver o resultado.
// Fumaça é movimento: com quadros > 1, tira uma sequência espaçada no tempo (saida-1.png, saida-2.png…)
// para comparar e provar que ela anda, e não só que existe.
// Uso (o Electron do omni-desktop, com ELECTRON_RUN_AS_NODE limpo):
//   electron.exe capturar.js <saida.png> [consulta] [espera_ms] [quadros] [intervalo_ms]
//   ex.: electron.exe capturar.js C:\tmp\b.png "so=b&energia=1" 2500 3 350
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [saida, consulta = '', espera = '2500', quadros = '1', intervalo = '350'] = args;
if (!saida) {
  console.error('uso: capturar.js <saida.png> [consulta] [espera_ms] [quadros] [intervalo_ms]');
  process.exit(2);
}
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const janela = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false },
  });
  const erros = [];
  janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 3) erros.push(msg); });
  // PAGINA=casca.html fotografa a bancada da casca em vez da das chamas
  await janela.loadFile(path.join(__dirname, process.env.PAGINA || 'index.html'), { search: consulta });
  await dormir(Number(espera));
  // altura real da página, para não cortar a grade
  const altura = await janela.webContents.executeJavaScript('document.documentElement.scrollHeight');
  janela.setContentSize(1440, Math.min(5000, Math.max(300, altura)));
  await dormir(300);
  const n = Math.max(1, Number(quadros));
  const arquivos = [];
  for (let i = 1; i <= n; i++) {
    const imagem = await janela.webContents.capturePage();
    const alvo = n === 1 ? path.resolve(saida) : path.resolve(saida).replace(/\.png$/i, `-${i}.png`);
    fs.writeFileSync(alvo, imagem.toPNG());
    arquivos.push(alvo);
    if (i < n) await dormir(Number(intervalo));
  }
  const erroNaPagina = await janela.webContents.executeJavaScript(
    "[...document.querySelectorAll('.erro')].map(e => e.textContent).join(' | ')");
  console.log(JSON.stringify({ arquivos, erros, erroNaPagina }));
  app.quit();
});
