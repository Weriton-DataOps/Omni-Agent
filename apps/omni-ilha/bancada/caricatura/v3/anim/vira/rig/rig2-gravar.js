'use strict';
// Gravador e medidor do rig 2.5D do Omni, sempre com janela escondida.
//   electron.exe rig2-gravar.js gravar <pasta_quadros> [segundos=9] [fps=30] [tam=768]
//   electron.exe rig2-gravar.js poses <pasta> <tam> <graus,graus,...>   (uma foto por ângulo fixo, t=2 s)
//   electron.exe rig2-gravar.js vira <pasta> <tam>                       (testa window.omniVira: foto antes/depois)
//   electron.exe rig2-gravar.js medir <saida.json> [segundos=20] [finish=0|1]   (offscreen 400x400 a 60 fps, como o b2-gravar)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const [modo, saida, a1, a2, a3] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pagina = path.join(__dirname, 'rig2.html');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.on('window-all-closed', () => {});

async function espera(janela) {
  for (let i = 0; i < 200; i++) {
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
async function foto(janela) {   // pixels do próprio canvas, sem passar pelo compositor
  const url = await janela.webContents.executeJavaScript("document.getElementById('tela').toDataURL('image/png')");
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}const gpuJs = "(()=>{const g=document.createElement('canvas').getContext('webgl2');const e=g&&g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'?'})()";

app.whenReady().then(async () => {
  try {
    if (modo === 'gravar') {
      const seg = Number(a1 || 12), fps = Number(a2 || 30), tam = Number(a3 || 768);
      const { janela, erros } = await abre(tam, `gravar&tam=${tam}&dpr=1`);
      fs.mkdirSync(saida, { recursive: true });
      const n = Math.round(seg * fps);
      // o quadro sai do próprio canvas (preserveDrawingBuffer), logo depois do omniRender daquele t: nunca uma imagem velha
      // do compositor (o capturePage devolveu o #181 de novo no lugar do #182 na r1). E confere: quadro igual ao anterior
      // é refeito; se repetir mesmo assim, a gravação falha em vez de entregar tranco.
      // grava a SEGUNDA volta do roteiro (t = DUR + i/fps): o estado das molas no fim da volta é o mesmo do começo,
      // então o último quadro emenda no primeiro sem pulo quando o vídeo repete.
      const DUR = await janela.webContents.executeJavaScript('window.omniDuracao');
      let anterior = null, refeitos = 0;
      for (let i = 0; i < n; i++) {
        let png = null;
        for (let tent = 0; tent < 4; tent++) {
          const url = await janela.webContents.executeJavaScript(
            `(window.omniRender(${(DUR + i / fps).toFixed(5)}), document.getElementById('tela').toDataURL('image/png'))`);
          png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
          const h = crypto.createHash('sha1').update(png).digest('hex');
          if (h !== anterior) { anterior = h; break; }
          refeitos++; png = null;
          await janela.webContents.executeJavaScript('window.omniRender(-1)');   // zera o estado e refaz desde 0
        }
        if (!png) throw new Error('quadro ' + (i + 1) + ' repetido igual ao anterior');
        fs.writeFileSync(path.join(saida, String(i + 1).padStart(4, '0') + '.png'), png);
      }
      console.log(JSON.stringify({ quadros: n, refeitos, todosDiferentes: true, gpu: await janela.webContents.executeJavaScript(gpuJs), erros }));
    } else if (modo === 'poses') {
      const tam = Number(a1 || 512);
      fs.mkdirSync(saida, { recursive: true });
      for (const g of String(a2).split(',')) {
        const [gy, gp] = g.split('/'); const { janela } = await abre(tam, `gravar&tam=${tam}&dpr=1&ang=${gy}&pit=${gp || 0}${a3 ? '&' + a3 : ''}`);
        await janela.webContents.executeJavaScript('window.omniRender(2)');
        await dormir(30);
        fs.writeFileSync(path.join(saida, `pose_${g.replace('/', '_')}.png`), await foto(janela));
        janela.destroy();
      }
      console.log('poses ok');
    } else if (modo === 'tempos') {   // fotos do roteiro em instantes escolhidos: tempos <pasta> <tam> <t,t,...> [busca extra]
      const tam = Number(a1 || 512);
      fs.mkdirSync(saida, { recursive: true });
      const { janela } = await abre(tam, `gravar&tam=${tam}&dpr=1${a3 ? '&' + a3 : ''}`);
      for (const t of String(a2).split(',')) {
        await janela.webContents.executeJavaScript(`window.omniRender(${Number(t)})`);
        fs.writeFileSync(path.join(saida, `t_${t}.png`), await foto(janela));
      }
      console.log('tempos ok');
    } else if (modo === 'vira') {
      const tam = Number(a1 || 512);
      fs.mkdirSync(saida, { recursive: true });
      const { janela, erros } = await abre(tam, `gravar&tam=${tam}&dpr=1`);
      const r = await janela.webContents.executeJavaScript('[window.omniVira(-90), window.omniRender(0.5), window.omniRender(3.0)]');
      await dormir(30);
      fs.writeFileSync(path.join(saida, 'vira_-max.png'), await foto(janela));
      const r2 = await janela.webContents.executeJavaScript('[window.omniVira(15), window.omniRender(5.0)]');
      await dormir(30);
      fs.writeFileSync(path.join(saida, 'vira_15.png'), await foto(janela));
      const r3 = await janela.webContents.executeJavaScript('[window.omniOlha(20, 40), window.omniRender(7.0), window.omniEstado()]');
      await dormir(30);
      fs.writeFileSync(path.join(saida, 'olha_20_40.png'), await foto(janela));
      const r4 = await janela.webContents.executeJavaScript('[window.omniVira(-10), window.omniRender(9.0), window.omniEstado()]');
      fs.writeFileSync(path.join(saida, 'vira_-10_mantem.png'), await foto(janela));
      console.log(JSON.stringify({ r, r2, r3, r4, erros }));
    } else if (modo === 'gpu') {
      // electron.exe rig2-gravar.js gpu <saida.json> [tam=400]: omniRender + readPixels de 1 px (obriga a GPU a terminar)
      const tam = Number(a1 || 400);
      const { janela, erros } = await abre(tam, `gravar&tam=${tam}&dpr=1`);
      const r = await janela.webContents.executeJavaScript(`(() => {
        const cv = document.querySelector('canvas'); const gl = cv.getContext('webgl2'); const px = new Uint8Array(4);
        const um = (t) => { window.omniRender(t); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
        for (let i = 0; i < 30; i++) um(i / 30);
        const ms = []; const n = Math.round(window.omniDuracao * 30);
        for (let i = 0; i < n; i++) { const a = performance.now(); um(window.omniDuracao + i / 30); ms.push(performance.now() - a); }
        const o = ms.slice().sort((x, y) => x - y);
        return { tam: cv.width + 'x' + cv.height, quadros: ms.length, msMedia: ms.reduce((s, x) => s + x, 0) / ms.length, msP95: o[Math.floor(o.length * 0.95)], msMax: o[o.length - 1] };
      })()`);
      r.gpu = await janela.webContents.executeJavaScript(gpuJs);
      r.leitura = 'ms por quadro do roteiro inteiro (inclui o giro de 360), com readPixels forçando a GPU a terminar: tempo de GPU + ida e volta; orçamento a 60 fps = 16,7 ms';
      r.erros = erros;
      fs.writeFileSync(saida, JSON.stringify(r, null, 2));
      console.log(JSON.stringify(r));
    } else if (modo === 'medir') {      const seg = Number(a1 || 20), finish = a2 === '1';
      const { janela, erros } = await abre(400, `medir&tam=400&fps=60&dpr=1${finish ? '&finish' : ''}`, true);
      await dormir(1500);
      const base = await janela.webContents.executeJavaScript('window.omniMedidas().length');
      const pidRender = janela.webContents.getOSProcessId();
      const amostras = [];
      const acum = (m) => Object.fromEntries(m.map((p) => [p.pid, { tipo: p.type, s: p.cpu.cumulativeCPUUsage || 0 }]));
      const ini = acum(app.getAppMetrics());
      const t0 = Date.now();
      while (Date.now() - t0 < seg * 1000) {
        await dormir(1000);
        const m = app.getAppMetrics();
        amostras.push(m.map((p) => ({ pid: p.pid, tipo: p.type, cpu: p.cpu.percentCPUUsage, memKB: p.memory.workingSetSize, privKB: p.memory.privateBytes })));
      }
      const fim = acum(app.getAppMetrics());
      const parede = (Date.now() - t0) / 1000;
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
      const r2 = (x) => Math.round(x * 1000) / 1000;
      const res = {
        maquina: 'GTX 1650 + i5-10500H (notebook do Weriton)',
        gpuRelatada: await janela.webContents.executeJavaScript(gpuJs),
        janela: '400x400 escondida (show:false), DPR 1, offscreen:true + setFrameRate(60), laço requestAnimationFrame, roteiro rodando (cabeça girando)',
        segundos: seg,
        modo: finish ? 'com gl.finish() dentro da medida (inclui a GPU terminar o quadro)' : 'sem gl.finish (custo de CPU para emitir o quadro; GPU assíncrona)',
        quadros: ms.length,
        fpsMedido: r2(ms.length / seg),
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
        observacao: 'mesmo método do b2-gravar.js medir: cumulativeCPUUsage / relógio (100 = um núcleo lógico; o i5-10500H tem 12).',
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
