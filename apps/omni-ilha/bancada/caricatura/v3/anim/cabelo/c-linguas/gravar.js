'use strict';
// Gravador e medidor do Omni B2 (variante c-linguas), sempre com janela escondida.
//   electron.exe gravar.js gravar <pasta_quadros> [segundos=8] [fps=30] [tam=512]
//      quadro a quadro em tempo exato (window.omniRender(t)), PNG por quadro
//   electron.exe gravar.js medir <saida.json> [segundos=20] [finish=0|1]
//      tempo real a 60 fps numa janela 400x400 escondida: ms do desenho, CPU% e memória pelo app.getAppMetrics
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [modo, saida, a1, a2, a3] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pagina = path.join(__dirname, 'c-linguas.html');
// perfil proprio: outras variantes gravam ao mesmo tempo e o perfil padrao do Electron fica travado
app.setPath('userData', path.join(require('os').tmpdir(), 'omni-c-linguas-ud'));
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

app.whenReady().then(async () => {
  const erros = [];
  try {
    if (modo === 'gravar') {
      const seg = Number(a1 || 8), fps = Number(a2 || 30), tam = Number(a3 || 512);
      const janela = new BrowserWindow({ width: tam, height: tam, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
        webPreferences: { backgroundThrottling: false } });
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
      const gpu = await janela.webContents.executeJavaScript(
        "(()=>{const g=document.createElement('canvas').getContext('webgl2');const e=g&&g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'?'})()");
      console.log(JSON.stringify({ quadros: n, gpu, erros }));
    } else if (modo === 'foto') {
      // electron.exe gravar.js foto <saida.png> <estado> <t>
      const janela = new BrowserWindow({ width: 512, height: 512, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
        webPreferences: { backgroundThrottling: false } });
      await janela.loadFile(pagina, { search: `gravar&tam=512&dpr=1&estado=${a1 || 'normal'}` });
      await espera(janela);
      await janela.webContents.executeJavaScript(`window.omniRender(${Number(a2 || 2)})`);
      await dormir(30);
      fs.writeFileSync(saida, (await janela.webContents.capturePage()).toPNG());
    } else if (modo === 'medir') {
      // jeito: offscreen (compositor offscreen do Electron a 60 fps, rAF de verdade) | timer (janela escondida comum, laço setInterval)
      const seg = Number(a1 || 20), finish = a2 === '1', jeito = a3 || 'offscreen';
      const off = jeito === 'offscreen';
      const janela = new BrowserWindow({ width: 400, height: 400, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
        webPreferences: { backgroundThrottling: false, offscreen: off } });
      if (off) { janela.webContents.setFrameRate(60); janela.webContents.on('paint', () => {}); }
      janela.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
      await janela.loadFile(pagina, { search: `medir&tam=400&fps=60${finish ? '&finish' : ''}${off ? '' : '&laco=timer'}` });
      await espera(janela);
      await dormir(1500); // aquece
      await janela.webContents.executeJavaScript('window.omniMedidas().length'); // descarta aquecimento abaixo
      const base = await janela.webContents.executeJavaScript('window.omniMedidas().length');
      const pidRender = janela.webContents.getOSProcessId();
      const amostras = [];
      const acum = (m) => Object.fromEntries(m.map((p) => [p.pid, { tipo: p.type, s: p.cpu.cumulativeCPUUsage || 0 }]));
      const ini = acum(app.getAppMetrics()); // a 1a leitura de CPU zera a janela de medição
      const t0 = Date.now();
      while (Date.now() - t0 < seg * 1000) {
        await dormir(1000);
        const m = app.getAppMetrics();
        amostras.push(m.map((p) => ({ pid: p.pid, tipo: p.type, cpu: p.cpu.percentCPUUsage, memKB: p.memory.workingSetSize, privKB: p.memory.privateBytes })));
      }
      const fim = acum(app.getAppMetrics());
      const parede = (Date.now() - t0) / 1000;
      // CPU pelo tempo acumulado (segundos de CPU / segundos de relógio): % de UM núcleo lógico, sem ambiguidade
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
      const fpsReal = ms.length / seg;
      const gpu = await janela.webContents.executeJavaScript(
        "(()=>{const g=document.createElement('canvas').getContext('webgl2');const e=g&&g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'?'})()");
      const r2 = (x) => Math.round(x * 1000) / 1000;
      const res = {
        maquina: 'GTX 1650 + i5-10500H (notebook do Weriton)',
        gpuRelatada: gpu,
        janela: '400x400 escondida (show:false), DPR 1, 60 fps pedidos, ' + (off ? 'offscreen:true + setFrameRate(60), laço requestAnimationFrame' : 'janela comum escondida, laço setInterval 16,7 ms'),
        segundos: seg,
        modo: finish ? 'com gl.finish() dentro da medida (inclui o tempo da GPU terminar o quadro)' : 'sem gl.finish (custo de CPU para emitir o quadro; GPU assíncrona)',
        quadros: ms.length,
        fpsMedido: r2(fpsReal),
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
        observacao: 'cpuPct* vem do percentCPUUsage do app.getAppMetrics (amostra por segundo); cpuPctDeUmNucleoPorTempoAcumulado = delta do cumulativeCPUUsage / tempo de relógio (100 = um núcleo lógico inteiro; o i5-10500H tem 12). performance.now tem resolução de ~0,1 ms no Chromium, então ms abaixo disso são média de ticks.',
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
