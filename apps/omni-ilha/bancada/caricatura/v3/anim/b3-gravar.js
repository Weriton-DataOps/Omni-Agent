'use strict';

// b3-gravar.js — Electron escondido que grava o b3.html quadro a quadro (tempo exato) e mede o custo ao vivo.
// Uso (Electron do omni-desktop, sem ELECTRON_RUN_AS_NODE):
//   electron.exe b3-gravar.js gravar <pasta_quadros> [ponta=meio|tinta] [segundos=8] [fps=30] [tam=512]
//   electron.exe b3-gravar.js medir <saida.json> [ponta] [segundos=20]
// Janela sempre show:false. O processo sai sozinho no fim; nada é morto por nome.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const [modo, saida, ponta = 'meio', a4, a5, a6] = process.argv.slice(2).filter((a) => !a.startsWith('--') && !a.endsWith('.js') && a !== '.');
const PAGINA = path.join(__dirname, 'b3.html');
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const sm = (x) => x * x * (3 - 2 * x);

// mouse simulado: entra pela esquerda no s 3, passa rápido para a direita, para perto, volta rápido, sai no 5,2
const CHAVES = [[3.0, 20, 150], [3.55, 385, 120], [4.2, 320, 215], [4.6, 55, 265], [5.0, 120, 305], [5.2, 130, 310]];
function mouseEm(t) {
  if (t < CHAVES[0][0] || t > CHAVES[CHAVES.length - 1][0]) return { ativo: false };
  for (let i = 1; i < CHAVES.length; i++) {
    if (t <= CHAVES[i][0]) {
      const [ta, xa, ya] = CHAVES[i - 1], [tb, xb, yb] = CHAVES[i];
      const u = sm((t - ta) / (tb - ta));
      return { ativo: true, x: xa + (xb - xa) * u, y: ya + (yb - ya) * u };
    }
  }
  return { ativo: false };
}

function janela(lado) {
  return new BrowserWindow({
    width: lado, height: lado + 40, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false },
  });
}

async function gravar() {
  const segundos = +(a4 || 8), fps = +(a5 || 30), tam = +(a6 || 512);
  fs.mkdirSync(saida, { recursive: true });
  const j = janela(tam);
  const erros = [];
  j.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
  await j.loadFile(PAGINA, { search: `gravar=1&tam=${tam}&ponta=${ponta}` });
  for (let k = 0; k < 100 && !(await j.webContents.executeJavaScript('document.body.dataset.pronto === "1"')); k++) await dormir(20);
  const n = Math.round(segundos * fps);
  let maxFum = 0;
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    const estado = t >= 6 ? 'falando' : 'normal';
    const vivos = await j.webContents.executeJavaScript(`window.omniRender(${t.toFixed(5)}, ${JSON.stringify(mouseEm(t))}, '${estado}')`);
    maxFum = Math.max(maxFum, vivos);
    const url = await j.webContents.executeJavaScript('window.omniPNG()');
    fs.writeFileSync(path.join(saida, String(i).padStart(4, '0') + '.png'), Buffer.from(url.split(',')[1], 'base64'));
  }
  j.destroy();
  console.log('RESULTADO ' + JSON.stringify({ modo: 'gravar', ponta, quadros: n, maxFumacaViva: maxFum, erros }));
}

async function medir() {
  const segundos = +(a4 || 20);
  const j = janela(400);
  const erros = [];
  j.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
  await j.loadFile(PAGINA, { search: `medir=${segundos}&tam=400&ponta=${ponta}` });
  const pidRender = j.webContents.getOSProcessId();
  const amostras = [];
  app.getAppMetrics();                                   // a primeira leitura de CPU zera a base
  const inicio = Date.now();
  let r = null;
  while (!r) {
    await dormir(1000);
    const m = app.getAppMetrics();
    const rend = m.find((x) => x.pid === pidRender);
    const gpu = m.find((x) => x.type === 'GPU');
    if (Date.now() - inicio > 1500 && rend) {
      amostras.push({
        cpuRender: rend.cpu.percentCPUUsage, memRenderMB: rend.memory.workingSetSize / 1024,
        privRenderMB: (rend.memory.privateBytes || 0) / 1024,
        cpuGpu: gpu ? gpu.cpu.percentCPUUsage : null, memGpuMB: gpu ? gpu.memory.workingSetSize / 1024 : null,
      });
    }
    r = await j.webContents.executeJavaScript('window.omniMedida || null');
    if (Date.now() - inicio > (segundos + 30) * 1000) break;
  }
  const media = (k) => { const v = amostras.map((a) => a[k]).filter((x) => x != null); return v.length ? +(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2) : null; };
  const max = (k) => { const v = amostras.map((a) => a[k]).filter((x) => x != null); return v.length ? +Math.max(...v).toFixed(1) : null; };
  // percentCPUUsage do Electron é relativo a UM núcleo lógico; o i5-10500H tem 12
  const nucleos = os.cpus().length;
  const res = {
    peca: 'b3.html (B3 bold ink comic, canvas 2D procedural)', ponta,
    maquina: { gpu: 'NVIDIA GeForce GTX 1650', cpu: os.cpus()[0].model.trim(), nucleosLogicos: nucleos, electron: process.versions.electron },
    condicao: `janela Electron escondida 400x400 (show:false, backgroundThrottling:false), ${segundos} s, alvo 60 fps, mouse sintético em oito e os 4 estados (5 s cada)`,
    desenho: r,
    processoRender: {
      // medido em 19/10: no Windows o valor já sai normalizado pela máquina toda (bate com ms×fps); ×núcleos = 1 núcleo
      percentCPUUsage_bruto_medio: media('cpuRender'), percentCPUUsage_bruto_max: max('cpuRender'),
      cpuPctMedio_maquinaToda: media('cpuRender'),
      cpuPctMedio_1nucleo_estimado: media('cpuRender') != null ? +(media('cpuRender') * nucleos).toFixed(1) : null,
      memoriaMB_workingSet: media('memRenderMB'), memoriaMB_privada: media('privRenderMB'),
    },
    processoGPU: { cpuPctMedio_1nucleo: media('cpuGpu'), memoriaMB_workingSet: media('memGpuMB'), nota: 'processo GPU do Chromium é compartilhado; aqui só esta janela usa' },
    amostras: amostras.length, erros,
  };
  fs.writeFileSync(saida, JSON.stringify(res, null, 2));
  j.destroy();
  console.log('RESULTADO ' + JSON.stringify(res));
}

app.commandLine.appendSwitch('force_high_performance_gpu');
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    if (modo === 'gravar') await gravar();
    else if (modo === 'medir') await medir();
    else { console.error('uso: b3-gravar.js gravar|medir <saida> [ponta] ...'); app.exit(2); return; }
    app.exit(0);
  } catch (e) { console.error(e); app.exit(1); }
});
