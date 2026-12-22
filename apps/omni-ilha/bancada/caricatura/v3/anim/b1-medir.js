'use strict';
// b1-medir.js — mede o custo real do b1.html: janela escondida 400x400, rAF a 60 fps, 20 s,
// com o roteiro (mouse passando + estado falando) em laço. Aceleração de hardware LIGADA (como na ilha).
// Uso: electron.exe b1-medir.js <saida.json> [segundos=20]
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--') && !a.endsWith('.js'));
const [saida, segundos = '20', extra = ''] = args; // extra: ex. "fps=30"
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const j = new BrowserWindow({
    width: 400, height: 400, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
    // janela comum escondida não compõe quadro (rAF cai para 1 fps); offscreen + setFrameRate mantém 60 fps sem aparecer
    webPreferences: { backgroundThrottling: false, offscreen: true },
  });
  let pinturas = 0;
  j.webContents.on('paint', () => { pinturas++; });
  j.webContents.setFrameRate(60);
  await j.loadFile(path.join(__dirname, 'b1.html'), { search: 'medir' + (extra ? '&' + extra : '') });
  await dormir(1500); // aquece
  const pidRender = j.webContents.getOSProcessId();
  const pidGpu = (app.getAppMetrics().find((x) => x.type === 'GPU') || {}).pid; // e zera a janela de CPU
  // conferência independente: tempo de CPU acumulado que o próprio Windows conta para cada processo
  const tempoCpu = (pid) => {
    if (!pid) return null;
    try {
      return Number(require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-Command',
        `(Get-Process -Id ${pid}).TotalProcessorTime.TotalMilliseconds`], { encoding: 'utf-8' }).trim().replace(',', '.'));
    } catch { return null; }
  };
  const cpu0 = { r: tempoCpu(pidRender), g: tempoCpu(pidGpu), t: Date.now() };
  await j.webContents.executeJavaScript('window.omniZeraMedidas()');
  const amostras = [];
  const n = Number(segundos);
  for (let s = 0; s < n; s++) {
    await dormir(1000);
    const m = app.getAppMetrics();
    const r = m.find((x) => x.pid === pidRender);
    const gpu = m.find((x) => x.type === 'GPU');
    amostras.push({
      cpuRender: r ? r.cpu.percentCPUUsage : null,
      memRenderMB: r ? r.memory.workingSetSize / 1024 : null,
      cpuGpuProc: gpu ? gpu.cpu.percentCPUUsage : null,
      memGpuMB: gpu ? gpu.memory.workingSetSize / 1024 : null,
      cpuTodos: m.reduce((a, x) => a + x.cpu.percentCPUUsage, 0),
    });
  }
  const pag = await j.webContents.executeJavaScript('window.omniMedidas()');
  const cpu1 = { r: tempoCpu(pidRender), g: tempoCpu(pidGpu), t: Date.now() };
  const pctNucleo = (a, b) => (a == null || b == null ? null : (100 * (b - a)) / (cpu1.t - cpu0.t));
  const media = (k) => { const v = amostras.map((a) => a[k]).filter((x) => x != null); return v.reduce((a, b) => a + b, 0) / (v.length || 1); };
  const r2 = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
  const nucleos = os.cpus().length;
  const resultado = {
    o_que: 'b1.html (flat vector, canvas 2D procedural) — custo em tempo real, janela Electron escondida 400x400',
    maquina: { gpu: 'NVIDIA GTX 1650', cpu: 'Intel i5-10500H (6 núcleos / 12 threads)', cpuRelatada: os.cpus()[0].model, threads: nucleos,
      electron: process.versions.electron, chrome: process.versions.chrome },
    condicoes: { segundos: n, alvoFps: 60, aceleracaoHardware: true, dpr: 1, janela: 'show:false, offscreen:true, setFrameRate(60)',
      pinturasPorSegundo: Math.round(pinturas / (n + 1.5)), roteiro: 'mouse passando (3-5 s) e falando (6-8 s), em laço de 8 s',
      observacao: 'outros protótipos (b2/b3) podiam estar rodando na mesma máquina durante a medida' },
    quadro: {
      fpsReal: r2(pag.fps, 1), quadros: pag.quadros,
      msDesenhoMedio: r2(pag.msDesenhoMedio, 3), msDesenhoP95: r2(pag.msDesenhoP95, 3),
      msSimulacaoMaisDesenhoMedio: r2(pag.msTotalMedio, 3), msSimulacaoMaisDesenhoP95: r2(pag.msTotalP95, 3),
      msPior: r2(pag.msTotalMax, 3), particulasNoFim: pag.particulasAgora,
      nota: 'performance.now em volta do passo+desenho no JS; o raster do canvas acontece depois, no processo da GPU (vai no CPU% abaixo)',
    },
    cpu: {
      nota: 'getAppMetrics (Electron) já divide pelo número de threads: é % da máquina inteira. A conferência do Windows dá % de UM núcleo.',
      appMetrics_renderPctDaMaquina: r2(media('cpuRender'), 2),
      appMetrics_processoGpuPctDaMaquina: r2(media('cpuGpuProc'), 2),
      appMetrics_todosProcessosPctDaMaquina: r2(media('cpuTodos'), 2),
      windows_renderPctDeUmNucleo: r2(pctNucleo(cpu0.r, cpu1.r), 1),
      windows_processoGpuPctDeUmNucleo: r2(pctNucleo(cpu0.g, cpu1.g), 1),
      windows_renderPctDaMaquina: r2(pctNucleo(cpu0.r, cpu1.r) / nucleos, 2),
    },
    memoria: { renderMB: r2(media('memRenderMB'), 1), processoGpuMB: r2(media('memGpuMB'), 1) },
    amostras: amostras.map((a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v == null ? null : r2(v, 1)]))),
  };
  fs.writeFileSync(path.resolve(saida), JSON.stringify(resultado, null, 2));
  console.log(JSON.stringify({ quadro: resultado.quadro, cpu: resultado.cpu, memoria: resultado.memoria }));
  j.destroy();
  app.exit(0);
});
