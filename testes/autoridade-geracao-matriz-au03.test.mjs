// AU-03 (c) · Matriz do caminho real com a consulta por geração. Cinco caminhos (tela, ponte, comentário em
// voo, automação de falhas e de melhorias) × três estados da autoridade (comando ou concessão vigente da
// geração, geração revogada, reaberta sem gesto) × dois padrões da política do efeito: `registro` (o de
// produção) e `sempre`, trocado SÓ no processo filho que roda os cenários (fixtures/padrao-sempre-hooks.mjs).
// Para cada célula: entregou?, o que ficou gravado (consulta, pedido, recibo, delegação, job) e adiou?.
//
// O que fica provado:
//  - em `registro` nada deixa de ser entregue; só o gravado muda com a revogação (tela, ponte e comentário
//    pela geração da missão; melhorias pela concessão de rotina; falhas seguem inertes: a porta leva a
//    geração de despacho);
//  - em `sempre` o carteiro só entrega com o comando vigente da geração; a revogada e a reaberta sem gesto
//    ficam bloqueadas; o comentário em voo da geração revogada fica segurado com um recibo só em três
//    voltas; falhas e melhorias negadas viram adiamento (o erro não escapa do árbitro do hook).
// Casas, depósito, banco e repositório temporários; sessão falsa e entrega espiã; nada toca a casa real.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const RAIZ = fileURLToPath(new URL('..', import.meta.url))
const ADIOU = 'deferred-authority-denied-at-effect'

function rodarCenarios(padrao) {
  const env = { ...process.env }
  for (const fora of ['OMNI_CASA_BANCO', 'OMNI_HOME', 'OMNI_ACTIONS']) delete env[fora]
  const args = [...(padrao === 'sempre' ? ['--import', './testes/fixtures/padrao-sempre-hooks.mjs'] : []), 'testes/fixtures/au03-matriz-cenarios.mjs']
  const r = spawnSync(process.execPath, args, { cwd: RAIZ, env, encoding: 'utf8', windowsHide: true, timeout: 300_000, maxBuffer: 16 * 1024 * 1024 })
  assert.equal(r.status, 0, `os cenários (${padrao}) não rodaram: ${r.stderr || r.error?.message}`)
  return JSON.parse(r.stdout.trim().split('\n').at(-1))
}

const linha = (momento, origem, resultado) => `${momento}:missao:${origem}:${resultado}`
// célula do despacho do Actions (tela e ponte)
function despacho({ origem, resultado, sempre, geracao = 1 }) {
  const permitido = resultado.startsWith('permitir')
  if (!sempre) {
    return { entregou: true, estado: 'enviada', gravado: [linha('despacho', origem, resultado)], noPedido: [resultado], recibos: [`assumido: entregue a actions-1 · autoridade consulta-X ${resultado}`], geracao }
  }
  return permitido
    ? { entregou: true, estado: 'enviada', gravado: [linha('despacho', origem, resultado), linha('antes-do-efeito', origem, resultado)], noPedido: [resultado], recibos: [`assumido: entregue a actions-1 · autoridade consulta-X ${resultado}`], geracao }
    : { entregou: false, estado: 'bloqueada', gravado: [linha('despacho', origem, resultado), linha('antes-do-efeito', origem, resultado)], noPedido: [], recibos: [`recusado: antes do efeito: consulta consulta-X ${resultado}`], geracao }
}
const comentario = (resultado, geracao, extra = {}) => ({
  entregou: true, estado: 'enviada', gravado: [linha('despacho', 'delegado', resultado)], noPedido: [resultado],
  recibos: [`assumido: atualização entregue a actions-1 · autoridade consulta-X ${resultado}`], geracao, comentario: 'entregue', ...extra
})
const falhas = (adiou) => ({
  entregou: !adiou, kind: adiou ? ADIOU : 'failure', erro: null, adiou, delegacao: adiou ? 'prepared' : 'visible', gravado: ['delegado:negar/fora-do-escopo']
})
const melhorias = (resultado, adiou) => ({
  entregou: !adiou, kind: adiou ? ADIOU : 'improvement', erro: null, adiou, delegacao: adiou ? 'prepared' : 'visible', gravado: [`rotina:${resultado}`],
  job: adiou ? { estado: 'queued', adiamentoNoJob: true } : { estado: 'dispatch-required', adiamentoNoJob: false }
})

function resumo(celulas) {
  return Object.entries(celulas).map(([nome, c]) =>
    `${nome}: entregou=${c.entregou} adiou=${Boolean(c.adiou || c.estado === 'bloqueada' || c.comentario === 'pendente')} gravado=${JSON.stringify(c.gravado)}${c.recibos ? ` recibos=${c.recibos.length}` : ''}`)
}

test('AU-03 (c) matriz · padrão registro: nada deixa de ser entregue; a revogação e a reaberta sem gesto mudam só o gravado (falhas seguem inertes)', (t) => {
  const { padrao, celulas } = rodarCenarios('registro')
  assert.equal(padrao, 'registro', 'o padrão de produção não mudou')
  for (const l of resumo(celulas)) t.diagnostic(l)
  assert.deepEqual(Object.entries(celulas).filter(([, c]) => !c.entregou).map(([nome]) => nome), [], 'registro: nenhuma célula deixa de entregar')
  assert.deepEqual(celulas, {
    'tela/vigente': despacho({ origem: 'direto', resultado: 'permitir/dono-direto-verificado' }),
    'ponte/vigente': despacho({ origem: 'delegado', resultado: 'permitir/concessao-vigente' }),
    'comentario/vigente': comentario('permitir/concessao-vigente', 1),
    'falhas/vigente': falhas(false),
    'melhorias/vigente': melhorias('permitir/concessao-vigente', false),
    'tela/revogada': despacho({ origem: 'direto', resultado: 'negar/concessao-revogada' }),
    'ponte/revogada': despacho({ origem: 'delegado', resultado: 'negar/concessao-revogada' }),
    'comentario/revogada': comentario('negar/concessao-revogada', 1),
    'falhas/revogada': falhas(false),
    'melhorias/revogada': melhorias('negar/concessao-revogada', false),
    'tela/reaberta': despacho({ origem: 'direto', resultado: 'negar/fora-do-escopo', geracao: 2 }),
    'ponte/reaberta': despacho({ origem: 'delegado', resultado: 'negar/fora-do-escopo', geracao: 2 }),
    'comentario/reaberta': comentario('negar/fora-do-escopo', 2),
    'falhas/reaberta': falhas(false),
    'melhorias/reaberta': melhorias('negar/concessao-revogada', false)
  }, 'registro: entrega tudo e grava a consulta da geração (o comentário "o dono liberou" não promove nada)')
})

test('AU-03 (c) matriz · padrão sempre (só neste processo de teste): só o comando vigente da geração entrega; revogada e reaberta sem gesto param; o comentário segurado tem um recibo só; falhas e melhorias negadas adiam sem escapar do hook', (t) => {
  const { padrao, celulas } = rodarCenarios('sempre')
  assert.equal(padrao, 'sempre', 'o padrão foi trocado só no processo dos cenários')
  for (const l of resumo(celulas)) t.diagnostic(l)
  const revogadaEmVoo = linha('despacho', 'delegado', 'negar/concessao-revogada')
  const antesEmVoo = linha('antes-do-efeito', 'delegado', 'negar/concessao-revogada')
  assert.deepEqual(celulas, {
    'tela/vigente': despacho({ origem: 'direto', resultado: 'permitir/dono-direto-verificado', sempre: true }),
    'ponte/vigente': despacho({ origem: 'delegado', resultado: 'permitir/concessao-vigente', sempre: true }),
    'comentario/vigente': comentario('permitir/concessao-vigente', 1, {
      gravado: [linha('despacho', 'delegado', 'permitir/concessao-vigente'), linha('antes-do-efeito', 'delegado', 'permitir/concessao-vigente')]
    }),
    // a porta das falhas leva a geração de despacho: nem o comando vigente casa, e `sempre` adia
    'falhas/vigente': falhas(true),
    'melhorias/vigente': melhorias('permitir/concessao-vigente', false),
    'tela/revogada': despacho({ origem: 'direto', resultado: 'negar/concessao-revogada', sempre: true }),
    'ponte/revogada': despacho({ origem: 'delegado', resultado: 'negar/concessao-revogada', sempre: true }),
    // revogada com a execução em voo: três voltas, a consulta a cada volta, um recibo só, nada reservado
    'comentario/revogada': {
      entregou: false, estado: 'enviada', gravado: [revogadaEmVoo, antesEmVoo, revogadaEmVoo, antesEmVoo, revogadaEmVoo, antesEmVoo], noPedido: [],
      recibos: ['recusado: atualização segurada antes do efeito: consulta consulta-X negar/concessao-revogada'], geracao: 1, comentario: 'pendente'
    },
    'falhas/revogada': falhas(true),
    'melhorias/revogada': melhorias('negar/concessao-revogada', true),
    'tela/reaberta': despacho({ origem: 'direto', resultado: 'negar/fora-do-escopo', sempre: true, geracao: 2 }),
    'ponte/reaberta': despacho({ origem: 'delegado', resultado: 'negar/fora-do-escopo', sempre: true, geracao: 2 }),
    // a geração 2 não saiu (bloqueada): o comentário dela é anotação no servidor e nem chega ao carteiro
    'comentario/reaberta': { entregou: false, estado: 'bloqueada', gravado: [], noPedido: [], recibos: [], geracao: 2, comentario: 'anotacao' },
    'falhas/reaberta': falhas(true),
    'melhorias/reaberta': melhorias('negar/concessao-revogada', true)
  }, 'sempre: só o gesto vigente da geração abre; negada fica gravada e adiada')
})
