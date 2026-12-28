// Ler não grava (V30, EN1.6) nos dois laços do PostToolUse: o despacho da melhoria com o repositório
// canônico sujo e a sincronização das falhas sem mudança não regravam o estado só para carimbar o
// relógio. O despacho da melhoria espera o retryAt antes de rodar o git status de novo.
import assert from 'node:assert/strict'
import childProcess, { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { mkdir, mkdtemp, readFile, rm as removeFixture, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { abrirTurnoAuditoria } from '../runtime/auditoria-autocorrecao.mjs'
import {
  caminhoDaAutomacaoFalhas,
  prepararDespachoAutomaticoFalha,
  sincronizarAutomacaoFalhas
} from '../runtime/automacao-falhas.mjs'
import {
  adiarDespachoAutomaticoMelhoria,
  caminhoDaAutomacaoMelhorias,
  lerAutomacaoMelhorias,
  prepararDespachoAutomaticoMelhoria,
  sincronizarAutomacaoMelhorias
} from '../runtime/automacao-melhorias.mjs'
import { comBancoDaCasa, sha256, sqliteDisponivel } from '../runtime/casa/banco.mjs'
import { shaDoEstado } from '../runtime/casa/loja-estados.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { configurarRepositorioCanonico, materializarMelhoriaConfigurada } from '../runtime/evolucao.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'

// Windows can briefly hold fixture files after asynchronous ledger flushes.
const rm = (path, options) => removeFixture(path, { ...options, maxRetries: 8, retryDelay: 25 })
const esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms))
const BANCO = sqliteDisponivel(process.env)
const RAIZ = resolve(import.meta.dirname, '..')

// Espia git e gravações do processo: troca os builtins e propaga aos imports nomeados (mesmo molde
// de travas-contencao.test.mjs). Só conta; o git e o disco reais seguem rodando.
async function espiando(executar) {
  const originais = {
    spawnSync: childProcess.spawnSync,
    renameSync: fs.renameSync,
    rename: fs.promises.rename
  }
  const git = []
  const gravacoes = []
  childProcess.spawnSync = (executavel, args, ...resto) => {
    if (executavel === 'git') git.push(args)
    return originais.spawnSync(executavel, args, ...resto)
  }
  fs.renameSync = (de, para, ...resto) => {
    gravacoes.push(basename(String(para)))
    return originais.renameSync(de, para, ...resto)
  }
  fs.promises.rename = (de, para, ...resto) => {
    gravacoes.push(basename(String(para)))
    return originais.rename(de, para, ...resto)
  }
  syncBuiltinESMExports()
  try {
    const resultado = await executar()
    return { resultado, git, gravacoes }
  } finally {
    childProcess.spawnSync = originais.spawnSync
    fs.renameSync = originais.renameSync
    fs.promises.rename = originais.rename
    syncBuiltinESMExports()
  }
}

// Processo novo sobre a mesma casa: importa o módulo do zero (sem WeakMap nem cache do pai), espia o
// git do filho do mesmo jeito e devolve um resumo em JSON.
const CODIGO_FILHO = `
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
const [modulo, funcao, argumentos] = process.argv.slice(1)
const original = cp.spawnSync
let git = 0
cp.spawnSync = (executavel, ...resto) => { if (executavel === 'git') git += 1; return original(executavel, ...resto) }
syncBuiltinESMExports()
const alvo = await import(modulo)
const r = await alvo[funcao](...JSON.parse(argumentos))
process.stdout.write(JSON.stringify({ result: r?.result ?? null, jobs: r?.jobs?.length ?? null, git }))
`
function processoNovo(modulo, funcao, argumentos) {
  return new Promise((resolver, rejeitar) => {
    const filho = spawn(process.execPath, [
      '--input-type=module', '-e', CODIGO_FILHO,
      pathToFileURL(join(RAIZ, 'runtime', modulo)).href, funcao, JSON.stringify(argumentos)
    ], { cwd: RAIZ, env: process.env, windowsHide: true })
    let saida = ''
    let erro = ''
    filho.stdout.on('data', (parte) => { saida += parte })
    filho.stderr.on('data', (parte) => { erro += parte })
    filho.on('error', rejeitar)
    filho.on('close', (codigo) => {
      if (codigo !== 0) rejeitar(new Error(`processo novo saiu com ${codigo}: ${erro}`))
      else resolver(JSON.parse(saida))
    })
  })
}

function inicializarGit(repo) {
  for (const args of [
    ['init'],
    ['config', 'user.email', 'omni-tests@example.invalid'],
    ['config', 'user.name', 'Omni Tests'],
    ['config', 'core.autocrlf', 'false'],
    ['add', '.'],
    ['commit', '-m', 'fixture baseline']
  ]) {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr || result.stdout)
  }
}

async function melhoriaNaFila() {
  const casa = await mkdtemp(join(tmpdir(), 'omni-jobs-sem-regravar-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-jobs-sem-regravar-repo-'))
  await mkdir(join(repo, 'runtime'), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 1\n', 'utf8')
  inicializarGit(repo)
  await configurarRepositorioCanonico(casa, repo)
  const input = {
    category: 'runtime-self-correction',
    destination: 'runtime-fix',
    statement: 'Evitar repetir uma estrategia que ja falhou no runtime.'
  }
  await proporMelhoriaOperacional(casa, input, { at: '2026-08-29T10:00:00.000Z' })
  const ready = await proporMelhoriaOperacional(casa, input, { at: '2026-08-29T10:01:00.000Z' })
  const required = await materializarMelhoriaConfigurada(casa, ready.candidate.id)
  assert.equal(required.result, 'implementation-required')
  await sincronizarAutomacaoMelhorias(casa, { at: '2026-08-29T10:02:00.000Z' })
  const [job] = (await lerAutomacaoMelhorias(casa)).jobs
  assert.equal(job.state, 'queued')
  assert.equal(job.retryAt, null)
  return { casa, repo, job }
}

const sujar = (repo) => writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 99\n', 'utf8')
const limpar = (repo) => writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 1\n', 'utf8')
const statusDoGit = (chamadas) => chamadas.filter((args) => args[0] === 'status')
const NOME_MELHORIAS = 'operational-improvement-automation.json'
const NOME_FALHAS = 'failure-automation.json'
const contar = (gravacoes, nome) => gravacoes.filter((item) => item === nome).length

test('melhoria com repositorio sujo espera o retryAt sem rodar git nem regravar, volta a tentar depois e despacha quando limpa', async () => {
  const { casa, repo, job: original } = await melhoriaNaFila()
  const sessionId = 'sessao-jobs-sem-regravar'
  const arquivo = caminhoDaAutomacaoMelhorias(casa)
  try {
    await sujar(repo)

    // Primeira tentativa: roda o git status, recusa pelo repositório sujo e agenda a próxima (uma gravação).
    const primeira = await espiando(() =>
      prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:03:00.000Z' }))
    assert.equal(primeira.resultado.result, 'repository-not-clean')
    assert.equal(statusDoGit(primeira.git).length, 1, 'a primeira tentativa consulta o git')
    assert.equal(contar(primeira.gravacoes, NOME_MELHORIAS), 1, 'a recusa grava o retryAt uma vez')
    let job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.retryAt, '2026-08-29T10:13:00.000Z', 'o baseline sujo agenda a próxima tentativa em retry.baseSeconds')

    // (a) Antes do retryAt: nada de git, nada de regravação.
    const antes = await readFile(arquivo, 'utf8')
    for (const at of ['2026-08-29T10:04:00.000Z', '2026-08-29T10:08:00.000Z', '2026-08-29T10:12:59.999Z']) {
      const espera = await espiando(() => prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at }))
      assert.equal(espera.resultado.result, 'baseline-waiting', `em ${at} o despacho espera o retryAt`)
      assert.equal(espera.resultado.job, null)
      assert.deepEqual(espera.git, [], `em ${at} o despacho não roda git antes do retryAt`)
      assert.equal(contar(espera.gravacoes, NOME_MELHORIAS), 0, `em ${at} nenhuma gravação do job`)
      assert.equal(await readFile(arquivo, 'utf8'), antes, `em ${at} o arquivo do job não foi regravado`)
    }

    // (b) Depois do retryAt: volta a tentar, recusa de novo e reagenda.
    const segunda = await espiando(() =>
      prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:13:01.000Z' }))
    assert.equal(segunda.resultado.result, 'repository-not-clean')
    assert.equal(statusDoGit(segunda.git).length, 1, 'passado o retryAt, o git status roda de novo')
    job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.retryAt, '2026-08-29T10:23:01.000Z')

    // (f) Nenhuma perda: mesmo job, na fila, mesma geração e tentativas, sem delegação.
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs.length, 1)
    assert.equal(job.id, original.id)
    assert.equal(job.state, 'queued')
    assert.equal(job.generation, original.generation)
    assert.equal(job.attempts, original.attempts)
    assert.equal(job.delegationId, null)

    // Limpo ANTES do retryAt: a espera é deliberada e vai até o retryAt (no máximo retry.baseSeconds);
    // a limpeza não é detectada antes, porque detectá-la exigiria o próprio git status que se poupa.
    await limpar(repo)
    const limpoCedo = await espiando(() =>
      prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:20:00.000Z' }))
    assert.equal(limpoCedo.resultado.result, 'baseline-waiting')
    assert.deepEqual(limpoCedo.git, [])

    // (c) Passado o retryAt: despacha e zera o retryAt.
    const despacho = await espiando(() =>
      prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:23:02.000Z' }))
    assert.equal(despacho.resultado.result, 'dispatch-required')
    assert.ok(statusDoGit(despacho.git).length >= 1)
    job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.id, original.id)
    assert.equal(job.state, 'dispatch-required')
    assert.equal(job.retryAt, null, 'o despacho zera o retryAt')
    assert.equal(job.generation, original.generation)
    assert.equal(job.delegationId, despacho.resultado.request.delegationId)
    assert.match(job.baselineCommitSha, /^[a-f0-9]{40,64}$/)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('melhoria com repositorio limpo despacha na primeira tentativa, sem retryAt no caminho', async () => {
  const { casa, repo, job: original } = await melhoriaNaFila()
  try {
    const despacho = await prepararDespachoAutomaticoMelhoria(casa, { sessionId: 'sessao-limpa' }, {
      at: '2026-08-29T10:03:00.000Z'
    })
    assert.equal(despacho.result, 'dispatch-required')
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.id, original.id)
    assert.equal(job.state, 'dispatch-required')
    assert.equal(job.retryAt, null)
    assert.equal(job.generation, original.generation)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('geracao nova por via legitima (adiamento do arbitro) espera o baseline e retoma com a mesma geracao', async () => {
  const { casa, repo, job: original } = await melhoriaNaFila()
  const sessionId = 'sessao-adiada'
  try {
    const primeiro = await prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:03:00.000Z' })
    assert.equal(primeiro.result, 'dispatch-required')
    const adiado = await adiarDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:03:30.000Z' })
    assert.equal(adiado.result, 'deferred')
    assert.equal(adiado.job.state, 'queued')
    assert.equal(adiado.job.generation, original.generation + 1)
    assert.equal(adiado.job.retryAt, null, 'a via legítima que devolve à fila zera o retryAt')

    await sujar(repo)
    const sujo = await prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:04:00.000Z' })
    assert.equal(sujo.result, 'repository-not-clean')
    await limpar(repo)
    const espera = await espiando(() =>
      prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:10:00.000Z' }))
    assert.equal(espera.resultado.result, 'baseline-waiting')
    assert.deepEqual(espera.git, [])

    const retomado = await prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at: '2026-08-29T10:14:01.000Z' })
    assert.equal(retomado.result, 'dispatch-required')
    assert.notEqual(retomado.request.delegationId, primeiro.request.delegationId)
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.id, original.id)
    assert.equal(job.generation, original.generation + 1, 'a geração do adiamento não se perde na espera')
    assert.equal(job.retryAt, null)
    assert.equal(job.state, 'dispatch-required')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('melhoria: chamadas simultaneas nao duplicam despacho nem corrompem o arquivo', async () => {
  const { casa, repo, job: original } = await melhoriaNaFila()
  const arquivo = caminhoDaAutomacaoMelhorias(casa)
  try {
    // Sujo, ao mesmo tempo: as duas recusam, o arquivo segue íntegro e a espera vale depois.
    await sujar(repo)
    const sujas = await Promise.allSettled([
      prepararDespachoAutomaticoMelhoria(casa, { sessionId: 'sessao-a' }, { at: '2026-08-29T10:03:00.000Z' }),
      prepararDespachoAutomaticoMelhoria(casa, { sessionId: 'sessao-b' }, { at: '2026-08-29T10:03:00.000Z' })
    ])
    for (const item of sujas) {
      assert.equal(item.status, 'fulfilled', item.reason?.stack)
      assert.ok(['repository-not-clean', 'baseline-waiting'].includes(item.value.result), item.value.result)
    }
    let job = JSON.parse(await readFile(arquivo, 'utf8')).jobs[0]
    assert.equal(job.retryAt, '2026-08-29T10:13:00.000Z')
    assert.equal(job.generation, original.generation)

    // Limpo, depois do retryAt, ao mesmo tempo: uma única delegação e um único despacho.
    await limpar(repo)
    const limpas = await Promise.allSettled([
      prepararDespachoAutomaticoMelhoria(casa, { sessionId: 'sessao-a' }, { at: '2026-08-29T10:13:01.000Z' }),
      prepararDespachoAutomaticoMelhoria(casa, { sessionId: 'sessao-b' }, { at: '2026-08-29T10:13:01.000Z' })
    ])
    const despachos = limpas.filter((item) => item.status === 'fulfilled' && item.value.result === 'dispatch-required')
    assert.equal(despachos.length, 1, JSON.stringify(limpas.map((item) => item.value?.result ?? String(item.reason))))
    const cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.delegations.length, 1, 'nenhuma delegação duplicada')
    const store = JSON.parse(await readFile(arquivo, 'utf8'))
    assert.equal(store.jobs.length, 1)
    job = store.jobs[0]
    assert.equal(job.id, original.id)
    assert.equal(job.state, 'dispatch-required')
    assert.equal(job.delegationId, cycle.delegations[0].id)
    assert.equal(job.retryAt, null)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('melhoria: depois de reiniciar o processo, o retryAt gravado segue respeitado e vence no prazo', async () => {
  const { casa, repo } = await melhoriaNaFila()
  const arquivo = caminhoDaAutomacaoMelhorias(casa)
  try {
    await sujar(repo)
    const primeira = await prepararDespachoAutomaticoMelhoria(casa, { sessionId: 'sessao-reinicio' }, { at: '2026-08-29T10:03:00.000Z' })
    assert.equal(primeira.result, 'repository-not-clean')
    const antes = await readFile(arquivo, 'utf8')

    const novo = await processoNovo('automacao-melhorias.mjs', 'prepararDespachoAutomaticoMelhoria',
      [casa, { sessionId: 'sessao-reinicio' }, { at: '2026-08-29T10:05:00.000Z' }])
    assert.deepEqual(novo, { result: 'baseline-waiting', jobs: null, git: 0 }, 'o processo novo respeita o retryAt gravado')
    assert.equal(await readFile(arquivo, 'utf8'), antes)

    await limpar(repo)
    const vencido = await processoNovo('automacao-melhorias.mjs', 'prepararDespachoAutomaticoMelhoria',
      [casa, { sessionId: 'sessao-reinicio' }, { at: '2026-08-29T10:13:01.000Z' }])
    assert.equal(vencido.result, 'dispatch-required')
    assert.ok(vencido.git >= 1)
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'dispatch-required')
    assert.equal(job.retryAt, null)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

async function falhaCandidata(casa, sufixo) {
  const failure = {
    agent: 'omni',
    action: 'executar Bash',
    failureClass: 'permission',
    signature: `permissao negada ${sufixo}`
  }
  for (let indice = 1; indice <= 3; indice += 1) {
    await registrarFalha(casa, { ...failure, evidenceId: `${sufixo}-run-${indice}` })
  }
}

const noBanco = (casa) => BANCO
  ? comBancoDaCasa(casa, 'omni', (db) => shaDoEstado(db, 'learning/failure-automation.json'), process.env)
  : null
const identidade = (store) => store.jobs.map((job) => ({
  id: job.id,
  patternId: job.patternId,
  state: job.state,
  attempts: job.attempts,
  generationFingerprint: job.generationFingerprint,
  dispatchState: job.dispatchState,
  dispatchGeneration: job.dispatchGeneration,
  unstartedDispatchGenerations: job.unstartedDispatchGenerations,
  delegationId: job.delegationId
}))

test('sincronizar falhas sem mudanca nao grava arquivo nem banco; com mudanca real grava uma vez', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-jobs-sem-regravar-falhas-'))
  const arquivo = caminhoDaAutomacaoFalhas(casa)
  try {
    await falhaCandidata(casa, 'primeira')
    const criado = await sincronizarAutomacaoFalhas(casa)
    assert.equal(criado.jobs.length, 1)
    const texto = await readFile(arquivo, 'utf8')
    const sha = noBanco(casa)
    if (BANCO) assert.equal(sha, sha256(texto), 'a criação do job passou pelo banco')

    // (d) Sem mudança: o relógio andou (store.updatedAt mudaria), mas nada é regravado.
    for (let volta = 1; volta <= 3; volta += 1) {
      await esperar(15)
      const { resultado: store, gravacoes } = await espiando(() => sincronizarAutomacaoFalhas(casa))
      assert.equal(contar(gravacoes, NOME_FALHAS), 0, `volta ${volta}: nenhuma gravação`)
      assert.equal(await readFile(arquivo, 'utf8'), texto, `volta ${volta}: o arquivo não foi regravado`)
      if (BANCO) assert.equal(noBanco(casa), sha, `volta ${volta}: o banco não foi regravado`)
      assert.deepEqual(identidade(store), identidade(criado), `volta ${volta}: nenhum job mudou`)
    }

    // (e) Mudança real: padrão novo vira job novo, gravado uma vez no arquivo e no banco.
    await falhaCandidata(casa, 'segunda')
    await esperar(15)
    const { resultado: mudou, gravacoes } = await espiando(() => sincronizarAutomacaoFalhas(casa))
    assert.equal(contar(gravacoes, NOME_FALHAS), 1, 'a mudança real grava uma vez')
    assert.equal(mudou.jobs.length, 2)
    const novo = await readFile(arquivo, 'utf8')
    assert.notEqual(novo, texto)
    const noDisco = JSON.parse(novo)
    assert.deepEqual(identidade(noDisco), identidade(mudou))
    assert.deepEqual(identidade(noDisco)[0], identidade(criado)[0], 'o job anterior segue igual')
    if (BANCO) assert.equal(noBanco(casa), sha256(novo), 'a mudança real foi ao banco')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('sincronizar falhas depois do despacho nao devolve o job a fila nem perde a geracao', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-jobs-sem-regravar-despacho-'))
  const arquivo = caminhoDaAutomacaoFalhas(casa)
  const sessionId = 'sessao-falha-sem-regravar'
  try {
    await falhaCandidata(casa, 'despachada')
    await sincronizarAutomacaoFalhas(casa)
    await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Valide a falha repetida.' })
    const dispatch = await prepararDespachoAutomaticoFalha(casa, { sessionId })
    assert.equal(dispatch.result, 'dispatch-required')
    const despachado = JSON.parse(await readFile(arquivo, 'utf8'))
    assert.equal(despachado.jobs[0].dispatchState, 'requested')

    // (f) Sincronizações seguidas preservam o que o despacho gravou: nada some nem volta atrás.
    for (let volta = 1; volta <= 3; volta += 1) {
      await esperar(15)
      const store = await sincronizarAutomacaoFalhas(casa)
      const noDisco = JSON.parse(await readFile(arquivo, 'utf8'))
      assert.deepEqual(identidade(store), identidade(despachado), `volta ${volta}: o retorno preserva o despacho`)
      assert.deepEqual(identidade(noDisco), identidade(despachado), `volta ${volta}: o disco preserva o despacho`)
    }
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('13 jobs em start-unconfirmed: sincronizacoes seguidas nao criam geracao, nao rearmam e nao gravam', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-jobs-sem-regravar-13-'))
  const arquivo = caminhoDaAutomacaoFalhas(casa)
  try {
    for (let indice = 1; indice <= 13; indice += 1) await falhaCandidata(casa, `teto-${indice}`)
    const fila = await sincronizarAutomacaoFalhas(casa)
    assert.equal(fila.jobs.length, 13)
    // Fixture do teto de gerações sem início (X18): o mesmo formato que fecharGeracaoSemInicio deixa.
    for (const job of fila.jobs) {
      Object.assign(job, {
        state: 'start-unconfirmed',
        reasonClass: 'dispatch-ceiling',
        reasonFingerprint: sha256(`dispatch-ceiling:${job.id}:3`),
        unstartedDispatchGenerations: 3,
        dispatchGeneration: 4,
        requiredEffectFingerprint: null,
        targetFingerprint: null,
        nextAttemptAt: null
      })
    }
    await writeFile(arquivo, `${JSON.stringify(fila, null, 2)}\n`, 'utf8')
    // A primeira carga reconcilia a edição externa com o banco; dali em diante é o laço do PostToolUse.
    await sincronizarAutomacaoFalhas(casa)
    const texto = await readFile(arquivo, 'utf8')
    const sha = noBanco(casa)
    const base = identidade(JSON.parse(texto))
    assert.equal(base.length, 13)
    assert.ok(base.every((job) => job.state === 'start-unconfirmed'))

    for (let volta = 1; volta <= 5; volta += 1) {
      await esperar(15)
      const { resultado: store, gravacoes } = await espiando(() => sincronizarAutomacaoFalhas(casa))
      assert.equal(contar(gravacoes, NOME_FALHAS), 0, `volta ${volta}: nenhuma gravação`)
      assert.equal(await readFile(arquivo, 'utf8'), texto, `volta ${volta}: arquivo intacto`)
      if (BANCO) assert.equal(noBanco(casa), sha, `volta ${volta}: banco intacto`)
      assert.deepEqual(identidade(store), base, `volta ${volta}: nenhuma geração nova nem job rearmado`)
    }
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('falhas: store migrado na carga e gravado mesmo sem outra mudanca', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-jobs-sem-regravar-migracao-'))
  const arquivo = caminhoDaAutomacaoFalhas(casa)
  try {
    await falhaCandidata(casa, 'migrada')
    const store = await sincronizarAutomacaoFalhas(casa)
    store.schemaVersion = 4
    await writeFile(arquivo, JSON.stringify(store))
    const migrado = await sincronizarAutomacaoFalhas(casa)
    assert.equal(migrado.schemaVersion, 6)
    assert.equal(JSON.parse(await readFile(arquivo, 'utf8')).schemaVersion, 6,
      'a migração vai ao disco: o snapshot não pode fazer o save pular a versão nova')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('falhas: sincronizacoes simultaneas, no processo e em dois processos, nao duplicam job nem perdem escrita', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-jobs-sem-regravar-concorrencia-'))
  const arquivo = caminhoDaAutomacaoFalhas(casa)
  try {
    await falhaCandidata(casa, 'base')
    await sincronizarAutomacaoFalhas(casa)

    await falhaCandidata(casa, 'simultanea')
    const [a, b] = await Promise.all([sincronizarAutomacaoFalhas(casa), sincronizarAutomacaoFalhas(casa)])
    assert.equal(a.jobs.length, 2)
    assert.equal(b.jobs.length, 2)
    let noDisco = JSON.parse(await readFile(arquivo, 'utf8'))
    assert.deepEqual(identidade(noDisco), identidade(b))
    assert.equal(new Set(noDisco.jobs.map((job) => job.patternId)).size, 2, 'um job por padrão')

    await falhaCandidata(casa, 'dois-processos')
    const filhos = await Promise.all([
      processoNovo('automacao-falhas.mjs', 'sincronizarAutomacaoFalhas', [casa]),
      processoNovo('automacao-falhas.mjs', 'sincronizarAutomacaoFalhas', [casa])
    ])
    assert.deepEqual(filhos.map((item) => item.jobs), [3, 3])
    const texto = await readFile(arquivo, 'utf8')
    noDisco = JSON.parse(texto)
    assert.equal(noDisco.jobs.length, 3)
    assert.equal(new Set(noDisco.jobs.map((job) => job.patternId)).size, 3, 'um job por padrão')
    if (BANCO) assert.equal(noBanco(casa), sha256(texto), 'arquivo e banco coerentes')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('falhas: processo novo grava a primeira mudanca real e nao grava sem mudanca', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-jobs-sem-regravar-reinicio-'))
  const arquivo = caminhoDaAutomacaoFalhas(casa)
  try {
    await falhaCandidata(casa, 'antes')
    await sincronizarAutomacaoFalhas(casa)
    const texto = await readFile(arquivo, 'utf8')

    await esperar(15)
    const semMudanca = await processoNovo('automacao-falhas.mjs', 'sincronizarAutomacaoFalhas', [casa])
    assert.equal(semMudanca.jobs, 1)
    assert.equal(await readFile(arquivo, 'utf8'), texto, 'o processo novo não regrava sem mudança')

    await falhaCandidata(casa, 'depois')
    const comMudanca = await processoNovo('automacao-falhas.mjs', 'sincronizarAutomacaoFalhas', [casa])
    assert.equal(comMudanca.jobs, 2)
    const novo = await readFile(arquivo, 'utf8')
    assert.equal(JSON.parse(novo).jobs.length, 2, 'a primeira mudança real depois do reinício foi gravada')
    if (BANCO) assert.equal(noBanco(casa), sha256(novo))
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
