'use strict';
// juiz2-medir.js — mede b2 atual e as variantes de cabelo (e uma página vazia de base) sob a MESMA condição, uma de cada vez.
// Janela show:false + offscreen:true + setFrameRate(60), 400x400, DPR 1, aceleração de hardware ligada.
// Cenários: "repouso" (estado normal, sem mouse) e "ativo" (mouse em oito por sendInputEvent + estados em ciclo).
// CPU = delta do cumulativeCPUUsage de cada processo / tempo de relógio (100 = um núcleo lógico).
// Uso: electron.exe juiz-medir.js <saida.json> [rodadas=2] [segRepouso=15] [segAtivo=20]
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--') && !a.endsWith('.js') && a !== '.');
const SAIDA = args[0] || path.join(__dirname, 'juiz-custo.json');
const RODADAS = +(args[1] || 2), SEG_REP = +(args[2] || 15), SEG_ATV = +(args[3] || 20);
const BASE = 'C:/Users/wp.santos/Documents/Omni/apps/omni-ilha/bancada/caricatura/v3/anim';
const PAGINAS = [BASE + '/juiz-vazio.html', BASE + '/b2.html', BASE + '/cabelo/a-fluxo/a-fluxo.html', BASE + '/cabelo/b-rastro/b-rastro.html', BASE + '/cabelo/c-linguas/c-linguas.html', BASE + '/cabelo/d-mechas/d-mechas.html'];
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function fotoCpu() {
  const m = app.getAppMetrics();
  return { t: performance.now(), por: Object.fromEntries(m.map((p) => [p.pid, { tipo: p.type, s: p.cpu.cumulativeCPUUsage || 0, ws: p.memory.workingSetSize / 1024, priv: (p.memory.privateBytes || 0) / 1024 }])) };
}
function deltaCpu(a, b, pidRender) {
  const seg = (b.t - a.t) / 1000, r = { render: 0, gpu: 0, browser: 0, outros: 0 };
  for (const [pid, x] of Object.entries(b.por)) {
    const s0 = a.por[pid] ? a.por[pid].s : 0;
    const pct = (x.s - s0) / seg * 100;
    if (+pid === pidRender) r.render += pct;
    else if (x.tipo === 'GPU') r.gpu += pct;
    else if (x.tipo === 'Browser') r.browser += pct;
    else if (x.tipo !== 'Tab') r.outros += pct;  // outra aba (não deve existir) fica de fora
  }
  for (const k of Object.keys(r)) r[k] = +r[k].toFixed(2);
  r.total = +(r.render + r.gpu + r.browser + r.outros).toFixed(2);
  return r;
}

async function cenario(j, pidRender, ativo, seg) {
  await j.webContents.executeJavaScript(`window.omniEstado && window.omniEstado('normal')`);
  let quadros = 0; const conta = () => { quadros++; };
  j.webContents.on('paint', conta);
  const a = fotoCpu(); const t0 = Date.now();
  const nomes = ['normal', 'pensando', 'falando', 'erro'];
  let ultimoEstado = 'normal';
  while (Date.now() - t0 < seg * 1000) {
    const t = (Date.now() - t0) / 1000;
    if (ativo) {
      const x = Math.round(200 + 170 * Math.sin(t * 1.3)), y = Math.round(200 + 90 * Math.sin(t * 2.6));
      j.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      const e = nomes[Math.floor(t / 5) % 4];
      if (e !== ultimoEstado) { ultimoEstado = e; await j.webContents.executeJavaScript(`window.omniEstado('${e}')`); }
    }
    await dormir(16);
  }
  const b = fotoCpu();
  j.webContents.removeListener('paint', conta);
  const rend = b.por[pidRender] || {};
  const gpuP = Object.values(b.por).find((p) => p.tipo === 'GPU') || {};
  return { segundos: seg, quadrosPintados: quadros, fps: +(quadros / ((b.t - a.t) / 1000)).toFixed(1), cpuPctDeUmNucleo: deltaCpu(a, b, pidRender),
    memMB: { renderWS: +(rend.ws || 0).toFixed(1), renderPrivado: +(rend.priv || 0).toFixed(1), gpuWS: +(gpuP.ws || 0).toFixed(1) } };
}

async function medePagina(nome) {
  const j = new BrowserWindow({ width: 400, height: 400, useContentSize: true, show: false,
    webPreferences: { backgroundThrottling: false, offscreen: true } });
  j.webContents.setFrameRate(60);
  const erros = [];
  j.webContents.on('console-message', (_e, nivel, msg) => { if (nivel >= 2) erros.push(msg); });
  await j.loadFile(path.isAbsolute(nome) ? nome : path.join(__dirname, nome));
  const pidRender = j.webContents.getOSProcessId();
  await dormir(3000); // aquecimento
  const repouso = await cenario(j, pidRender, false, SEG_REP);
  const ativo = await cenario(j, pidRender, true, SEG_ATV);
  j.destroy();
  await dormir(1500);
  return { pagina: path.basename(nome), repouso, ativo, erros: erros.slice(0, 5) };
}

app.commandLine.appendSwitch('force_high_performance_gpu');
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    const rodadas = [];
    for (let r = 0; r < RODADAS; r++) {
      const ordem = r % 2 ? PAGINAS.slice().reverse() : PAGINAS; // alterna a ordem para não favorecer ninguém
      const res = [];
      for (const p of ordem) { const x = await medePagina(p); res.push(x); console.log('PAGINA ' + JSON.stringify(x)); }
      rodadas.push(res);
    }
    const saida = {
      o_que: 'medição uniforme: juiz-vazio, b2 atual e as 4 variantes de cabelo, uma página por vez, mesma janela e roteiro, ordem alternada',
      maquina: { cpu: os.cpus()[0].model.trim(), nucleosLogicos: os.cpus().length, gpu: 'NVIDIA GeForce GTX 1650', electron: process.versions.electron },
      condicao: `show:false + offscreen:true + setFrameRate(60), 400x400, DPR 1; aquecimento 3 s; repouso ${SEG_REP} s (normal, sem mouse); ativo ${SEG_ATV} s (mouse em oito 60 Hz por sendInputEvent, estados normal/pensando/falando/erro 5 s cada)`,
      leitura: 'cpuPctDeUmNucleo = delta cumulativeCPUUsage / relógio; 100 = um núcleo lógico (a máquina tem 12). juiz-vazio.html dá o custo fixo do offscreen (cópia de cada quadro para a CPU), que se desconta dos outros.',
      rodadas,
    };
    fs.writeFileSync(SAIDA, JSON.stringify(saida, null, 2));
    app.exit(0);
  } catch (e) { console.error(e); app.exit(1); }
});
