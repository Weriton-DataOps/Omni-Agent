import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { after } from 'node:test'

import { compatibilidadeNaPropriaRaiz } from '../runtime/compatibilidade-raiz.mjs'
import { tratarHookVarredura } from '../runtime/hook-varredura.mjs'
import { varrerAtividadesDoDia } from '../runtime/varredura-diaria.mjs'
import {
  caminhoDaTelemetriaAutocorrecao,
  caminhoDaTelemetriaAutocorrecaoV3,
  lerTelemetriaAutocorrecao
} from '../runtime/telemetria-autocorrecao.mjs'

// Casa temporária: a telemetria agora é a real e grava nela (EN3.4).
const CASA = mkdtempSync(join(tmpdir(), 'omni-hook-varredura-'))
after(() => rmSync(CASA, { recursive: true, force: true }))
const ORDER = [
  'daily-scan',
  'system-audit',
  'personality-eval',
  'operational-release',
  'durable-missions',
  'operational-learning'
]

function dependencies({ failures = new Map(), calls = [], casa = CASA } = {}) {
  const execute = (stage) => async (...args) => {
    calls.push({ stage, args })
    if (failures.has(stage)) throw new Error(failures.get(stage))
    return { result: `${stage}-ok`, detail: `resultado interno ${stage}` }
  }
  return {
    casaDoOmni: () => casa,
    withMaintenanceLock: async (_casa, operation) => operation(),
    // EN1.7: hook na raiz certa (a carregada é a instalada); a divergência tem teste próprio.
    compatibilidade: compatibilidadeNaPropriaRaiz(),
    varrerAtividadesDoDia: execute('daily-scan'),
    auditarSaudeSistema: execute('system-audit'),
    processarFilaEvalPersonalidade: execute('personality-eval'),
    processarReleasePendenteMelhoria: execute('operational-release'),
    sincronizarMissoesDuraveis: execute('durable-missions'),
    sincronizarAprendizadoOperacional: execute('operational-learning')
    // EN3.4 (F07 invertido): sem dublê da telemetria; registrarTelemetriaAutocorrecao é a real.
  }
}

test('falha na varredura nao impede auditoria, eval ou release no mesmo ciclo', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'omni-hook-varredura-real-'))
  try {
    const calls = []
    const result = await tratarHookVarredura(
      { hook_event_name: 'SessionStart' },
      {},
      dependencies({ failures: new Map([['daily-scan', 'SEGREDO-DA-VARREDURA']]), calls, casa })
    )

    assert.deepEqual(calls.map((item) => item.stage), ORDER)
    assert.equal(result.stages[0].status, 'rejected')
    assert.equal(result.stages.filter((item) => item.status === 'fulfilled').length, 5)
    assert.equal(result.suppressOutput, true)
    assert.equal(result.maintenance, 'completed')
    assert.equal(result.telemetry, 'persisted')
    // A telemetria real guardou a rodada inteira, com as 6 etapas na ordem do hook.
    const manutencao = (await lerTelemetriaAutocorrecao(casa)).runs.filter((run) => run.profile === 'maintenance')
    assert.equal(manutencao.length, 1)
    assert.deepEqual(manutencao[0].stages.map((item) => item.stage), ORDER)
    assert.equal(manutencao[0].status, 'degraded')
    assert.equal(manutencao[0].completedStages, 5)
    assert.equal(manutencao[0].failedStages, 1)
    // Vai para o arquivo v3; o v2, que a raiz 0.44.2 também lê, não recebe etapa que ela não conhece.
    assert.equal(existsSync(caminhoDaTelemetriaAutocorrecao(casa)), false)
    const v3 = readFileSync(caminhoDaTelemetriaAutocorrecaoV3(casa), 'utf8')
    assert.equal(JSON.parse(v3).schemaVersion, 3)
    assert.doesNotMatch(v3, /SEGREDO-DA-VARREDURA/)
  } finally {
    rmSync(casa, { recursive: true, force: true })
  }
})

test('telemetria em contrato futuro: a rodada nao grava, o arquivo fica intacto e o hook diz o codigo', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'omni-hook-varredura-futuro-'))
  try {
    const caminho = caminhoDaTelemetriaAutocorrecaoV3(casa)
    mkdirSync(dirname(caminho), { recursive: true })
    const futuro = `${JSON.stringify({ schemaVersion: 4, runs: ['rodada de uma raiz mais nova'] })}\n`
    writeFileSync(caminho, futuro)

    const result = await tratarHookVarredura({ hook_event_name: 'Stop' }, {}, dependencies({ casa }))
    assert.equal(result.suppressOutput, true)
    assert.equal(result.maintenance, 'completed-degraded')
    assert.equal(result.telemetry, 'rejected')
    assert.equal(result.telemetryErrorCode, 'OMNI_TELEMETRIA_CONTRATO_FUTURO')
    assert.match(result.telemetryErrorFingerprint, /^[a-f0-9]{64}$/)
    assert.deepEqual(result.stages.map((item) => item.stage), ORDER)
    assert.equal(readFileSync(caminho, 'utf8'), futuro)
    assert.deepEqual(readdirSync(dirname(caminho)).filter((nome) => nome.includes('quarantine')), [])

    // Código que não é do Omni não sai em claro: fica só a impressão.
    const alheio = await tratarHookVarredura({ hook_event_name: 'Stop' }, {}, {
      ...dependencies({ casa }),
      registrarTelemetriaAutocorrecao: async () => { throw Object.assign(new Error('caminho privado'), { code: 'EPERM' }) }
    })
    assert.equal(alheio.telemetry, 'rejected')
    assert.equal(Object.hasOwn(alheio, 'telemetryErrorCode'), false)
  } finally {
    rmSync(casa, { recursive: true, force: true })
  }
})

test('falha no eval ainda executa a release operacional', async () => {
  const calls = []
  const result = await tratarHookVarredura(
    { hook_event_name: 'Stop' },
    {},
    dependencies({ failures: new Map([['personality-eval', 'RESPOSTA-BRUTA-DO-EVAL']]), calls })
  )

  assert.deepEqual(calls.map((item) => item.stage), ORDER)
  assert.equal(result.stages[2].status, 'rejected')
  assert.equal(result.stages[3].status, 'fulfilled')
  assert.equal(calls.filter((item) => item.stage === 'operational-release').length, 1)
})

test('multiplas falhas ficam somente em fingerprints e nunca vazam texto bruto', async () => {
  const secrets = [
    'TOKEN-SUPER-SECRETO-123',
    'CONVERSA-BRUTA-NAO-PERSISTIR',
    'CAMINHO-PRIVADO-DO-USUARIO'
  ]
  const failures = new Map([
    ['daily-scan', secrets[0]],
    ['system-audit', secrets[1]],
    ['operational-release', secrets[2]]
  ])
  const result = await tratarHookVarredura(
    { hook_event_name: 'SessionStart' },
    {},
    dependencies({ failures })
  )
  const raw = JSON.stringify(result)

  for (const secret of secrets) assert.doesNotMatch(raw, new RegExp(secret))
  const rejected = result.stages.filter((item) => item.status === 'rejected')
  assert.equal(rejected.length, 3)
  assert.ok(rejected.every((item) => /^[a-f0-9]{64}$/.test(item.errorFingerprint)))
  assert.ok(rejected.every((item) => !Object.hasOwn(item, 'error')))
})

test('caminho feliz preserva ordem e evita reconciliacao duplicada na auditoria', async () => {
  const calls = []
  const result = await tratarHookVarredura(
    { hook_event_name: 'Stop' },
    { OMNI_HOME: CASA },
    dependencies({ calls })
  )

  assert.deepEqual(calls.map((item) => item.stage), ORDER)
  assert.equal(new Set(calls.map((item) => item.stage)).size, ORDER.length)
  assert.deepEqual(calls[0].args, [CASA, { automatic: true }])
  assert.deepEqual(calls[1].args, [CASA, { repair: true, reconcile: false }])
  assert.deepEqual(calls[2].args, [{ casa: CASA }])
  assert.deepEqual(calls[3].args, [CASA])
  assert.deepEqual(calls[4].args, [CASA])
  assert.deepEqual(calls[5].args, [CASA])
  assert.ok(result.stages.every((item) => item.status === 'fulfilled'))
  assert.ok(result.stages.every((item) => /^[a-f0-9]{64}$/.test(item.resultFingerprint)))
})

test('os syncs duraveis rodam off-turn, depois da release, com casa e isolados entre si', async () => {
  // Estes dois saíram do caminho quente do UserPromptSubmit (N+1 ao broker/PG). O teste
  // fica vermelho se alguém: (a) remover uma stage, (b) religá-la antes da release,
  // (c) passar algo diferente de [CASA], ou (d) deixar uma falha de uma contaminar a outra.
  const calls = []
  const result = await tratarHookVarredura(
    { hook_event_name: 'Stop' },
    {},
    dependencies({ failures: new Map([['durable-missions', 'LEDGER-BRUTO-NAO-VAZAR']]), calls })
  )

  const sequencia = calls.map((item) => item.stage)
  const posRelease = sequencia.indexOf('operational-release')
  const posMissoes = sequencia.indexOf('durable-missions')
  const posAprendizado = sequencia.indexOf('operational-learning')

  assert.ok(posMissoes > posRelease, 'durable-missions tem de vir depois da release')
  assert.ok(posAprendizado > posMissoes, 'operational-learning tem de vir depois de durable-missions')
  assert.deepEqual(calls[posMissoes].args, [CASA])
  assert.deepEqual(calls[posAprendizado].args, [CASA])

  const missoes = result.stages.find((item) => item.stage === 'durable-missions')
  const aprendizado = result.stages.find((item) => item.stage === 'operational-learning')
  assert.equal(missoes.status, 'rejected')
  assert.equal(aprendizado.status, 'fulfilled')
  assert.doesNotMatch(JSON.stringify(result), /LEDGER-BRUTO-NAO-VAZAR/)
})

test('single-flight agrega evento concorrente sem iniciar uma segunda manutencao', async () => {
  const result = await tratarHookVarredura(
    { hook_event_name: 'SessionStart' },
    {},
    {
      casaDoOmni: () => CASA,
      withMaintenanceLock: async () => {
        const error = new Error('busy')
        error.name = 'LocalJsonLockTimeoutError'
        throw error
      },
      varrerAtividadesDoDia: () => { throw new Error('nao deveria executar') }
    }
  )
  assert.deepEqual(result, { suppressOutput: true, maintenance: 'coalesced-in-flight' })
})

test('falha de manutencao no Stop fica em telemetria e nunca prolonga a conversa', async () => {
  const result = await tratarHookVarredura(
    { hook_event_name: 'Stop' },
    {},
    {
      ...dependencies(),
      registrarTelemetriaAutocorrecao: async () => { throw new Error('telemetry unavailable') }
    }
  )
  assert.equal(result.telemetry, 'rejected')
  assert.equal(result.suppressOutput, true)
  assert.equal(result.hookSpecificOutput, undefined)
})

// EN5.12 [G4]: com a raiz carregada divergente da instalada, a migração é recusada; a varredura real
// não converte o estado v2 que a raiz instalada ainda lê e diz "indisponível" na etapa.
test('raiz divergente: a varredura real nao migra o estado v2 da raiz instalada e diz indisponivel', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'omni-hook-varredura-g4-'))
  const projects = mkdtempSync(join(tmpdir(), 'omni-hook-varredura-g4-projetos-'))
  try {
    const caminho = join(casa, 'learning', 'daily-scan.json')
    mkdirSync(dirname(caminho), { recursive: true })
    const at = '2026-09-09T10:00:00.000Z'
    const raw = `${JSON.stringify({
      schemaVersion: 2,
      store: { id: 'omni-local-daily-scan', createdAt: at, updatedAt: at },
      lastAutomaticCheckAt: null,
      activatedSessionFingerprints: [],
      fileCursors: [],
      capturedLiveEvidence: [],
      processedEvidence: [],
      scans: []
    }, null, 2)}\n`
    writeFileSync(caminho, raw)
    const { carregado } = compatibilidadeNaPropriaRaiz()
    const result = await tratarHookVarredura({ hook_event_name: 'Stop' }, {}, {
      ...dependencies({ casa }),
      compatibilidade: { carregado, atual: { versao: '0.0.1', sha: null }, identidade: null },
      varrerAtividadesDoDia: (c, opcoes) => varrerAtividadesDoDia(c, { ...opcoes, projectsRoot: projects })
    })
    const etapa = result.stages.find((item) => item.stage === 'daily-scan')
    assert.equal(etapa?.status, 'fulfilled')
    assert.equal(etapa.coverage, 'unavailable', 'a etapa nao disse que a cobertura ficou indisponivel')
    assert.equal(readFileSync(caminho, 'utf8'), raw)
    assert.equal(existsSync(`${caminho}.v2.backup`), false)
  } finally {
    rmSync(casa, { recursive: true, force: true })
    rmSync(projects, { recursive: true, force: true })
  }
})

test('evento alheio nao resolve casa nem executa qualquer etapa', async () => {
  let calls = 0
  const forbidden = () => {
    calls += 1
    throw new Error('nao deveria executar')
  }
  const result = await tratarHookVarredura(
    { hook_event_name: 'UserPromptSubmit' },
    {},
    {
      casaDoOmni: forbidden,
      withMaintenanceLock: forbidden,
      varrerAtividadesDoDia: forbidden,
      auditarSaudeSistema: forbidden,
      processarFilaEvalPersonalidade: forbidden,
      processarReleasePendenteMelhoria: forbidden,
      registrarTelemetriaAutocorrecao: forbidden
    }
  )

  assert.equal(calls, 0)
  assert.deepEqual(result, { suppressOutput: true })
})
