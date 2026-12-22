'use strict';
// Banco de diagnóstico: renderiza instantes do roteiro de uma cópia do vira.html (janela escondida).
//   electron.exe dbg.js <pagina.html> <pasta_saida> <tam> <t1,t2,...>
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const [pagina, saida, tam, ts] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  try {
    const n = Number(tam);
    const j = new BrowserWindow({ width: n, height: n, useContentSize: true, show: false, paintWhenInitiallyHidden: true, webPreferences: { backgroundThrottling: false } });
    await j.loadFile(path.resolve(pagina), { search: `gravar&tam=${n}&dpr=1` });
    for (let i = 0; i < 400; i++) { if (await j.webContents.executeJavaScript('!!window.omniPronto || !!document.querySelector(".erro")')) break; await dormir(50); }
    const erro = await j.webContents.executeJavaScript('(document.querySelector(".erro")||{}).textContent||""');
    if (erro) throw new Error(erro);
    fs.mkdirSync(saida, { recursive: true });
    for (const t of ts.split(',')) {
      await j.webContents.executeJavaScript(`window.omniRender(${t})`);
      await dormir(30);
      const img = await j.webContents.capturePage();
      fs.writeFileSync(path.join(saida, `t${t}.png`), img.toPNG());
    }
    console.log('dbg ok');
  } catch (e) { console.error('FALHA', e && e.stack || e); process.exitCode = 1; }
  app.quit();
});
