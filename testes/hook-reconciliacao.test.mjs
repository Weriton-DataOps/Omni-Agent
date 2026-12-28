import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  executarReconciliacaoOperacional,
  tratarHookReconciliacao
} from '../runtime/hook-reconciliacao.mjs'
import { caminhoDaTelemetriaAutocorrecao } from '../runtime/telemetria-autocorrecao.mjs'
import { ClaudeActivationStore } from '../dist/adapters/claude/activation-store.js'

const CASA = 'C:\\omni-reconciliation-test'

function dependencies({ failure = null, calls = [], telemetryFailure = false } = {}) {
  return {
    casaDoOmni: () => CASA,
    // Os testes de etapa partem de sessão ativada; o portão de ativação (P7) tem testes próprios abaixo.
    sessaoAtivada: async () => true,
    withReconciliationLock: async (_casa, operation) => operation(),
    sincronizarAutomacaoFalhas: async () => {
      calls.push('failure-automation')
      if (failure === 'failure-automation') throw new Error('raw failure')
      return { jobs: [{ state: 'running', delegationId: 'delegation-active' }] }
    },
    lerAutomacaoMelhorias: async () => ({
      jobs: [{ state: 'awaiting-release', delegationId: 'delegation-improvement' }]
    }),
    reconciliarDelegacoesOperacionais: async (_casa, input) => {
      calls.push(['delegation-reconciliation', input])
      return { result: 'reconciled' }
    },
    reconciliarTurnosPendentesAuditoria: async (_casa, input) => {
      calls.push(['historical-turn-reconciliation', input.hook_event_name])
      return { result: 'reconciled' }
    },
    registrarTelemetriaAutocorrecao: async (_casa, input) => {
      assert.equal(input.profile, 'reconciliation')
      if (telemetryFailure) throw new Error('raw telemetry failure')
      return { status: 'healthy' }
    }
  }
}

test('SessionStart reconcilia delegacoes e turnos antes do trabalho normal', async () => {
  const calls = []
  const result = await tratarHookReconciliacao(
    { hook_event_name: 'SessionStart', session_id: 'session-1' },
    {},
    dependencies({ calls })
  )
  assert.equal(result.telemetry, 'persisted')
  assert.deepEqual(result.stages.map((item) => item.status), ['fulfilled', 'fulfilled', 'fulfilled'])
  assert.deepEqual(calls[1], [
    'delegation-reconciliation',
    { activeDelegationIds: ['delegation-active', 'delegation-improvement'] }
  ])
  assert.deepEqual(calls[2], ['historical-turn-reconciliation', 'SessionStart'])
})

test('falha da fila nao arquiva delegacao com binding desconhecido e nao impede turnos', async () => {
  const calls = []
  const result = await tratarHookReconciliacao(
    { hook_event_name: 'Stop', session_id: 'session-1' },
    {},
    dependencies({ failure: 'failure-automation', calls })
  )
  assert.deepEqual(result.stages.map((item) => item.status), ['rejected', 'rejected', 'fulfilled'])
  assert.equal(calls.some((item) => Array.isArray(item) && item[0] === 'delegation-reconciliation'), false)
  assert.deepEqual(calls.at(-1), ['historical-turn-reconciliation', 'Stop'])
  assert.equal(result.hookSpecificOutput, undefined)
  assert.equal(result.suppressOutput, true)
})

test('falha da telemetria fica silenciosa e retorna apenas fingerprint seguro', async () => {
  const result = await tratarHookReconciliacao(
    { hook_event_name: 'SessionStart', session_id: 'session-1' },
    {},
    dependencies({ telemetryFailure: true })
  )
  assert.equal(result.telemetry, 'rejected')
  assert.match(result.telemetryErrorFingerprint, /^[a-f0-9]{64}$/)
  assert.equal(result.hookSpecificOutput, undefined)
  assert.equal(result.suppressOutput, true)
  assert.equal(JSON.stringify(result).includes('raw telemetry failure'), false)
})

test('lock compartilhado impede duas reconciliacoes concorrentes do mesmo estado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-reconciliation-lock-'))
  let active = 0
  let maximumActive = 0
  const deps = {
    sincronizarAutomacaoFalhas: async () => {
      active += 1
      maximumActive = Math.max(maximumActive, active)
      await new Promise((resolve) => setTimeout(resolve, 40))
      active -= 1
      return { jobs: [] }
    },
    lerAutomacaoMelhorias: async () => ({ jobs: [] }),
    reconciliarDelegacoesOperacionais: async () => ({ result: 'unchanged' }),
    reconciliarTurnosPendentesAuditoria: async () => ({ result: 'unchanged' })
  }
  try {
    await Promise.all([
      executarReconciliacaoOperacional(casa, { hook_event_name: 'SessionStart' }, deps),
      executarReconciliacaoOperacional(casa, { hook_event_name: 'Stop' }, deps)
    ])
    assert.equal(maximumActive, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('telemetria real: a reconciliacao grava no arquivo v2 e o contrato futuro sai com codigo, sem gravar', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-reconciliation-telemetry-'))
  const { registrarTelemetriaAutocorrecao: _duble, ...semDuble } = dependencies()
  const deps = { ...semDuble, casaDoOmni: () => casa }
  try {
    const gravado = await tratarHookReconciliacao({ hook_event_name: 'SessionStart', session_id: 'session-1' }, {}, deps)
    assert.equal(gravado.telemetry, 'persisted')
    const caminho = caminhoDaTelemetriaAutocorrecao(casa)
    const v2 = JSON.parse(await readFile(caminho, 'utf8'))
    assert.equal(v2.schemaVersion, 2)
    assert.deepEqual(v2.runs.map((item) => `${item.profile}:${item.status}`), ['reconciliation:healthy'])

    const futuro = `${JSON.stringify({ schemaVersion: 3, raw: 'de uma raiz mais nova' })}\n`
    await writeFile(caminho, futuro, 'utf8')
    const recusado = await tratarHookReconciliacao({ hook_event_name: 'Stop', session_id: 'session-1' }, {}, deps)
    assert.equal(recusado.telemetry, 'rejected')
    assert.equal(recusado.telemetryErrorCode, 'OMNI_TELEMETRIA_CONTRATO_FUTURO')
    assert.equal(await readFile(caminho, 'utf8'), futuro)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// P7 (C9): portão de ativação. Sessão comum da máquina não reconcilia, não grava nada e não abre o
// banco; sessão ativada reconcilia como antes; o escopo de cwd aceito (caminho das sessões headless
// numa pasta ativada) e a retomada confirmada pelo transcrito continuam reconciliando no SessionStart.

async function arquivosDa(pasta) {
  try {
    return (await readdir(pasta, { recursive: true, withFileTypes: true }))
      .filter((item) => item.isFile())
      .map((item) => join(item.parentPath ?? item.path, item.name))
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

function etapasEspias(calls) {
  return {
    withReconciliationLock: async (_casa, operation) => operation(),
    sincronizarAutomacaoFalhas: async () => { calls.push('failure-automation'); return { jobs: [] } },
    lerAutomacaoMelhorias: async () => ({ jobs: [] }),
    reconciliarDelegacoesOperacionais: async () => { calls.push('delegation-reconciliation'); return { result: 'unchanged' } },
    reconciliarTurnosPendentesAuditoria: async () => { calls.push('historical-turn-reconciliation'); return { result: 'unchanged' } },
    registrarTelemetriaAutocorrecao: async () => { calls.push('telemetry'); return { status: 'healthy' } }
  }
}

async function comCasaFicticia(corpo) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-reconciliation-gate-'))
  const casa = join(raiz, 'casa-omni')
  await mkdir(casa, { recursive: true })
  try {
    await corpo({ raiz, casa, env: { CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') } })
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
}

test('P7: sessao comum nao ativada nao reconcilia, nao grava nada e nao abre o banco (modulos reais)', () => comCasaFicticia(async ({ raiz, casa, env }) => {
  for (const hook_event_name of ['SessionStart', 'Stop']) {
    const resultado = await tratarHookReconciliacao(
      { hook_event_name, source: 'startup', session_id: 'sessao-comum-p7', cwd: raiz },
      env,
      { casaDoOmni: () => casa }
    )
    assert.deepEqual(resultado, { suppressOutput: true, reconciliation: 'skipped-inactive-session' })
  }
  assert.deepEqual(await arquivosDa(raiz), [], 'nenhum arquivo na casa: nem trava, nem telemetria, nem omni.db')
}))

test('P7: sessao comum nao ativada nao chama nenhuma etapa da reconciliacao', () => comCasaFicticia(async ({ raiz, casa, env }) => {
  const calls = []
  await tratarHookReconciliacao({ hook_event_name: 'Stop', session_id: 'sessao-comum-p7-espia', cwd: raiz }, env, { casaDoOmni: () => casa, ...etapasEspias(calls) })
  assert.deepEqual(calls, [])
}))

test('P7: sessao ativada reconcilia como antes, com as tres etapas e a telemetria (modulos reais)', () => comCasaFicticia(async ({ raiz, casa, env }) => {
  const entrada = { hook_event_name: 'UserPromptSubmit', session_id: 'sessao-ativada-p7', prompt: '/omni:omni', cwd: raiz }
  await new ClaudeActivationStore(casa, env).activate(entrada)
  const resultado = await tratarHookReconciliacao({ hook_event_name: 'Stop', session_id: 'sessao-ativada-p7', cwd: raiz }, env, { casaDoOmni: () => casa })
  assert.equal(resultado.telemetry, 'persisted')
  assert.deepEqual(resultado.stages.map((item) => `${item.stage}:${item.status}`), [
    'failure-automation:fulfilled',
    'delegation-reconciliation:fulfilled',
    'historical-turn-reconciliation:fulfilled'
  ])
  const telemetria = JSON.parse(await readFile(caminhoDaTelemetriaAutocorrecao(casa), 'utf8'))
  assert.deepEqual(telemetria.runs.map((item) => item.profile), ['reconciliation'])
}))

test('P7: caminho legitimo preservado, SessionStart numa pasta com escopo aceito reconcilia antes do marcador da sessao', () => comCasaFicticia(async ({ raiz, casa, env }) => {
  const pasta = join(raiz, 'pasta-ativada')
  await new ClaudeActivationStore(casa, env).activate(
    { hook_event_name: 'UserPromptSubmit', session_id: 'sessao-que-aceitou-o-escopo', prompt: '/omni:omni', cwd: pasta },
    { persistScope: true }
  )
  const calls = []
  const resultado = await tratarHookReconciliacao(
    { hook_event_name: 'SessionStart', source: 'startup', session_id: 'sessao-headless-nova', cwd: pasta },
    env,
    { casaDoOmni: () => casa, ...etapasEspias(calls) }
  )
  assert.equal(resultado.telemetry, 'persisted')
  assert.deepEqual(calls, ['failure-automation', 'delegation-reconciliation', 'historical-turn-reconciliation', 'telemetry'])
  const outraPasta = []
  await tratarHookReconciliacao(
    { hook_event_name: 'SessionStart', source: 'startup', session_id: 'sessao-outra-pasta', cwd: join(raiz, 'pasta-comum') },
    env,
    { casaDoOmni: () => casa, ...etapasEspias(outraPasta) }
  )
  assert.deepEqual(outraPasta, [], 'o escopo vale só para a pasta aceita')
}))

test('P7: retomada confirmada pelo transcrito reconcilia no SessionStart, como a recuperacao do hook-contexto', () => comCasaFicticia(async ({ raiz, casa, env }) => {
  const session_id = 'sessao-retomada-p7'
  const transcript_path = join(raiz, `${session_id}.jsonl`)
  await writeFile(transcript_path, `${JSON.stringify({
    type: 'user',
    message: { role: 'user', content: '<command-message>omni:omni</command-message>\n<command-name>/omni:omni</command-name>' },
    origin: { kind: 'human' },
    isSidechain: false,
    sessionId: session_id
  })}\n`, 'utf8')
  const calls = []
  await tratarHookReconciliacao({ hook_event_name: 'SessionStart', source: 'resume', session_id, transcript_path, cwd: raiz }, env, { casaDoOmni: () => casa, ...etapasEspias(calls) })
  assert.equal(calls.length, 4)
  const semRetomada = []
  await tratarHookReconciliacao({ hook_event_name: 'SessionStart', source: 'startup', session_id, transcript_path, cwd: raiz }, env, { casaDoOmni: () => casa, ...etapasEspias(semRetomada) })
  assert.deepEqual(semRetomada, [], 'o transcrito só recupera na retomada ou compactação')
}))
