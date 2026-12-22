// A mão do Omni no Overcore (scripts/omni-overcore.mjs, 22/10): descritor local, token só no cabeçalho,
// detalhe desembrulhado, retomar/cancelar só pela rota que a própria execução oferece.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const TOKEN = 'token-de-teste-0123456789abcdef'
const MAO = fileURLToPath(new URL('../scripts/omni-overcore.mjs', import.meta.url))
const BLOQUEADA = {
  executionId: 'task-bloq', title: 'mudar alfa', kind: 'repository-change', state: 'blocked', terminal: false, needsAnswer: true,
  block: { question: 'branch já existe', answer: { resume: 'POST /v1/tasks/task-bloq/resume', replace: null, cancel: 'POST /v1/tasks/task-bloq/cancel' } },
}
const FEITA = { executionId: 'task-feita', title: 'x', state: 'succeeded', terminal: true, needsAnswer: false, block: null }
const MALICIOSA = { executionId: 'task-mal', state: 'blocked', terminal: false, needsAnswer: true, block: { answer: { resume: 'POST /v1/admin/apagar-tudo' } } }

let servidor; let porta; let local; const pedidos = []
test.before(async () => {
  servidor = createServer((req, res) => {
    pedidos.push({ metodo: req.method, url: req.url, auth: req.headers.authorization })
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401); res.end('{"error":"unauthorized"}'); return }
    const responder = (s, c) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(c)) }
    if (req.url.startsWith('/v1/executions?')) return responder(200, { viewVersion: 1, executions: [BLOQUEADA, FEITA] })
    const m = /^\/v1\/executions\/([^/?]+)$/.exec(req.url)
    if (m) { const e = [BLOQUEADA, FEITA, MALICIOSA].find((x) => x.executionId === m[1]); return e ? responder(200, { viewVersion: 1, observedAt: 'x', execution: e }) : responder(404, { error: 'not-found' }) }
    if (/^\/v1\/tasks\/task-bloq\/(resume|cancel)$/.test(req.url) && req.method === 'POST') return responder(202, { accepted: true })
    responder(404, { error: 'not-found' })
  })
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r))
  porta = servidor.address().port
  local = mkdtempSync(join(tmpdir(), 'overcore-mao-'))
  mkdirSync(join(local, 'Overcore'))
  writeFileSync(join(local, 'Overcore', 'runtime.json'), JSON.stringify({ schemaVersion: 1, pid: process.pid, host: '127.0.0.1', port: porta, startedAt: 'agora' }))
  writeFileSync(join(local, 'Overcore', 'client-private.json'), JSON.stringify({ schemaVersion: 1, localToken: TOKEN }))
})
test.after(() => { servidor.close(); rmSync(local, { recursive: true, force: true }) })

const mao = (...args) => new Promise((resolve) => {
  const env = { ...process.env, LOCALAPPDATA: local }
  delete env.OVERCORE_LOCAL_TOKEN
  execFile(process.execPath, [MAO, ...args], { env, windowsHide: true }, (_e, stdout) => resolve({ bruto: stdout, json: JSON.parse(stdout) }))
})

test('lista: fala com o loopback do descritor, com o token só no cabeçalho', async () => {
  const r = await mao('execucoes')
  assert.equal(r.json.ok, true)
  assert.deepEqual(r.json.executions.map((e) => e.executionId), ['task-bloq', 'task-feita'])
  assert.ok(!r.bruto.includes(TOKEN), 'o token nunca sai na saída')
  assert.equal(pedidos.at(-1).auth, `Bearer ${TOKEN}`)
})

test('detalhe: desembrulha { execution }', async () => {
  const r = await mao('detalhe', 'task-feita')
  assert.equal(r.json.execucao.executionId, 'task-feita')
  assert.equal((await mao('detalhe', 'task-nao-existe')).json.erro, 'execução não encontrada')
})

test('retomar/cancelar: só a rota que a execução oferece; terminada recusa; rota estranha recusa', async () => {
  assert.equal((await mao('retomar', 'task-bloq')).json.ok, true)
  assert.equal(pedidos.at(-1).url, '/v1/tasks/task-bloq/resume')
  assert.equal((await mao('cancelar', 'task-bloq')).json.ok, true)
  assert.match((await mao('retomar', 'task-feita')).json.erro, /não oferece retomar/)
  assert.match((await mao('cancelar', 'task-feita')).json.erro, /já terminou/)
  const antes = pedidos.length
  assert.match((await mao('retomar', 'task-mal')).json.erro, /rota inesperada/)
  assert.ok(!pedidos.slice(antes).some((p) => p.url.includes('admin')), 'a rota estranha nunca foi chamada')
  assert.match((await mao('detalhe', '../x')).json.erro, /id inválido/)
})

test('desligado: runtime.json de processo morto vira "desligado", sem chamar nada', async () => {
  writeFileSync(join(local, 'Overcore', 'runtime.json'), JSON.stringify({ host: '127.0.0.1', port: porta, pid: 999999, startedAt: 'ontem' }))
  const antes = pedidos.length
  const r = await mao('execucoes')
  assert.equal(r.json.desligado, true)
  assert.equal(pedidos.length, antes)
  writeFileSync(join(local, 'Overcore', 'runtime.json'), JSON.stringify({ host: '127.0.0.1', port: porta, pid: process.pid, startedAt: 'agora' }))
})
