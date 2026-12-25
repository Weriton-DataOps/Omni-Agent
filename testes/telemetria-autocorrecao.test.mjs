import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import {
  caminhoDaTelemetriaAutocorrecao,
  caminhoDaTelemetriaAutocorrecaoV3,
  lerTelemetriaAutocorrecao,
  registrarTelemetriaAutocorrecao
} from '../runtime/telemetria-autocorrecao.mjs'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const RECONCILIATION = [
  'failure-automation',
  'delegation-reconciliation',
  'historical-turn-reconciliation'
]
// Contrato v2 (o da raiz 0.44.2 e do arquivo que ela lê): manutenção com 4 etapas.
const MAINTENANCE_V2 = [
  'daily-scan',
  'system-audit',
  'personality-eval',
  'operational-release'
]
// Contrato v3 (EN3.4): as 6 etapas que o hook de varredura executa, na ordem dele.
const MAINTENANCE = [
  ...MAINTENANCE_V2,
  'durable-missions',
  'operational-learning'
]

function stage(stageId, status = 'fulfilled') {
  return status === 'fulfilled'
    ? { stage: stageId, status, resultFingerprint: HASH_A }
    : { stage: stageId, status, errorFingerprint: HASH_B }
}

function stages(ids, rejected = []) {
  return ids.map((stageId) => stage(stageId, rejected.includes(stageId) ? 'rejected' : 'fulfilled'))
}

function privacy() {
  return {
    rawConversationStored: false,
    rawToolDataStored: false,
    rawPathsStored: false,
    rawErrorsStored: false
  }
}

async function writeStore(casa, value) {
  const path = caminhoDaTelemetriaAutocorrecao(casa)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  return path
}

test('telemetria v2 persiste perfil exato e somente fingerprints', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-telemetry-'))
  try {
    const run = await registrarTelemetriaAutocorrecao(casa, {
      profile: 'reconciliation',
      event: 'SessionStart',
      at: '2026-08-31T20:00:00.000Z',
      stages: stages(RECONCILIATION, ['historical-turn-reconciliation']).reverse()
    })
    assert.equal(run.profile, 'reconciliation')
    assert.equal(run.status, 'degraded')
    assert.equal(run.completedStages, 2)
    assert.equal(run.failedStages, 1)
    assert.deepEqual(run.stages.map((item) => item.stage), RECONCILIATION)

    const store = await lerTelemetriaAutocorrecao(casa)
    assert.equal(store.schemaVersion, 2)
    assert.equal(store.runs.length, 1)
    assert.equal(store.legacyRuns.length, 0)
    assert.equal(store.runs[0].stages[2].errorFingerprint, HASH_B)
    const raw = await readFile(caminhoDaTelemetriaAutocorrecao(casa), 'utf8')
    assert.equal(raw.includes('erro bruto que nao pode persistir'), false)
    assert.equal(raw.includes(casa), false)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('registro recusa perfil com etapa ausente, extra ou duplicada', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-strict-'))
  try {
    await assert.rejects(registrarTelemetriaAutocorrecao(casa, {
      profile: 'reconciliation',
      event: 'Stop',
      stages: stages(RECONCILIATION.slice(1))
    }), /sem etapas obrigatorias/)

    await assert.rejects(registrarTelemetriaAutocorrecao(casa, {
      profile: 'reconciliation',
      event: 'Stop',
      stages: [...stages(RECONCILIATION), stage('daily-scan')]
    }), /nao pertence ao perfil/)

    await assert.rejects(registrarTelemetriaAutocorrecao(casa, {
      profile: 'maintenance',
      event: 'Stop',
      stages: [...stages(MAINTENANCE), stage('system-audit')]
    }), /duplicada/)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('migração v1 classifica conjuntos exatos e isola legado sem mascarar perfis', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-migration-'))
  const timestamp = '2026-08-31T20:00:00.000Z'
  try {
    const path = await writeStore(casa, {
      schemaVersion: 1,
      store: {
        id: 'omni-local-self-repair-telemetry',
        createdAt: timestamp,
        updatedAt: timestamp
      },
      runs: [
        {
          id: 'self-repair-run-classified1',
          event: 'SessionStart',
          executedAt: timestamp,
          status: 'healthy',
          completedStages: 99,
          failedStages: 0,
          stages: stages(RECONCILIATION, ['failure-automation']).reverse(),
          privacy: privacy()
        },
        {
          id: 'self-repair-run-maintenance1',
          event: 'Stop',
          executedAt: timestamp,
          status: 'degraded',
          completedStages: 0,
          failedStages: 99,
          stages: stages(MAINTENANCE_V2),
          privacy: privacy()
        },
        {
          id: 'self-repair-run-oldseven01',
          event: 'Stop',
          executedAt: timestamp,
          status: 'healthy',
          completedStages: 7,
          failedStages: 0,
          stages: stages([...RECONCILIATION, ...MAINTENANCE_V2]),
          privacy: privacy()
        },
        {
          id: 'self-repair-run-unclassified1',
          event: 'Stop',
          executedAt: timestamp,
          status: 'healthy',
          completedStages: 2,
          failedStages: 0,
          stages: [
            stage('segredo-bruto-no-id-da-etapa'),
            stage('system-audit', 'rejected')
          ],
          privacy: privacy()
        }
      ]
    })

    const migrated = await lerTelemetriaAutocorrecao(casa)
    assert.equal(migrated.schemaVersion, 2)
    assert.equal(migrated.runs.length, 2)
    assert.equal(migrated.runs[0].profile, 'reconciliation')
    assert.equal(migrated.runs[0].status, 'degraded')
    assert.equal(migrated.runs[0].completedStages, 2)
    assert.equal(migrated.runs[0].failedStages, 1)
    assert.equal(migrated.runs[1].profile, 'maintenance')
    assert.equal(migrated.runs[1].status, 'healthy')
    assert.equal(migrated.runs[1].completedStages, 4)
    assert.equal(migrated.runs[1].failedStages, 0)
    assert.equal(migrated.legacyRuns.length, 2)
    assert.equal(migrated.legacyRuns[0].profile, 'legacy-unclassified')
    assert.equal(migrated.legacyRuns[0].status, 'legacy-unclassified')
    assert.equal(migrated.legacyRuns[0].stages.length, 7)
    assert.deepEqual(
      migrated.legacyRuns[1].stages.map((item) => item.stage),
      ['legacy-unknown', 'system-audit']
    )
    assert.equal(migrated.legacyRuns[1].completedStages, 1)
    assert.equal(migrated.legacyRuns[1].failedStages, 1)
    const raw = await readFile(path, 'utf8')
    assert.equal(raw.includes('segredo-bruto-no-id-da-etapa'), false)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('status e contagens de v2 são recalculados e persistidos a partir das etapas', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-derived-'))
  const timestamp = '2026-08-31T20:00:00.000Z'
  try {
    const path = await writeStore(casa, {
      schemaVersion: 2,
      store: {
        id: 'omni-local-self-repair-telemetry',
        createdAt: timestamp,
        updatedAt: timestamp
      },
      runs: [{
        id: 'self-repair-run-derived01',
        profile: 'reconciliation',
        event: 'Stop',
        executedAt: timestamp,
        status: 'healthy',
        completedStages: 88,
        failedStages: 0,
        stages: stages(RECONCILIATION, ['delegation-reconciliation']),
        privacy: privacy()
      }],
      legacyRuns: []
    })

    const store = await lerTelemetriaAutocorrecao(casa)
    assert.equal(store.runs[0].status, 'degraded')
    assert.equal(store.runs[0].completedStages, 2)
    assert.equal(store.runs[0].failedStages, 1)
    const persisted = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(persisted.runs[0].status, 'degraded')
    assert.equal(persisted.runs[0].completedStages, 2)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('JSON inválido é quarentenado no mesmo diretório e substituído sob leitura', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-invalid-'))
  try {
    const path = await writeStore(casa, '{ "schemaVersion": 2, "segredo": "NAO-COPIAR" ')
    const store = await lerTelemetriaAutocorrecao(casa)
    assert.equal(store.schemaVersion, 2)
    assert.deepEqual(store.runs, [])
    assert.deepEqual(store.legacyRuns, [])

    const replacement = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(replacement.schemaVersion, 2)
    assert.equal(JSON.stringify(replacement).includes('NAO-COPIAR'), false)
    const entries = await readdir(dirname(path))
    assert.equal(entries.some((name) => name.startsWith('self-repair-runs.json.quarantine-invalid-json-')), true)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// EN3.4 (r35 l.374; NM21): schema futuro deixou de ser quarentenado; ver o teste do contrato futuro.
test('conjunto v2 inválido é quarentenado sem envenenar leituras', async () => {
  for (const scenario of [
    {
      name: 'invalid-v2',
      value: {
        schemaVersion: 2,
        store: {
          id: 'omni-local-self-repair-telemetry',
          createdAt: '2026-08-31T20:00:00.000Z',
          updatedAt: '2026-08-31T20:00:00.000Z'
        },
        runs: [{
          id: 'self-repair-run-missing01',
          profile: 'reconciliation',
          event: 'Stop',
          executedAt: '2026-08-31T20:00:00.000Z',
          status: 'healthy',
          completedStages: 2,
          failedStages: 0,
          stages: stages(RECONCILIATION.slice(1)),
          privacy: privacy()
        }],
        legacyRuns: []
      }
    }
  ]) {
    const casa = await mkdtemp(join(tmpdir(), `omni-self-repair-${scenario.name}-`))
    try {
      const path = await writeStore(casa, scenario.value)
      const first = await lerTelemetriaAutocorrecao(casa)
      const second = await lerTelemetriaAutocorrecao(casa)
      assert.equal(first.schemaVersion, 2)
      assert.deepEqual(first.runs, [])
      assert.deepEqual(second, first)
      const entries = await readdir(dirname(path))
      assert.equal(entries.some((name) => name.startsWith(`self-repair-runs.json.quarantine-${scenario.name}-`)), true)
    } finally {
      await rm(casa, { recursive: true, force: true })
    }
  }
})

function sha(texto) {
  return createHash('sha256').update(texto).digest('hex')
}

async function escreverEm(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const texto = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`
  await writeFile(path, texto, 'utf8')
  return texto
}

async function quarentenas(casa) {
  return (await readdir(join(casa, 'audits'))).filter((name) => name.includes('quarantine'))
}

async function jsonOuNulo(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

test('manutenção com as 6 etapas grava no arquivo v3; a reconciliação segue no v2 que a raiz antiga lê', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-v3-'))
  try {
    await registrarTelemetriaAutocorrecao(casa, {
      profile: 'reconciliation', event: 'SessionStart', at: '2026-12-25T01:00:00.000Z', stages: stages(RECONCILIATION)
    })
    const run = await registrarTelemetriaAutocorrecao(casa, {
      profile: 'maintenance',
      event: 'SessionStart',
      at: '2026-12-25T01:00:01.000Z',
      stages: stages(MAINTENANCE, ['durable-missions']).reverse()
    })
    await registrarTelemetriaAutocorrecao(casa, {
      profile: 'reconciliation', event: 'Stop', at: '2026-12-25T01:00:02.000Z', stages: stages(RECONCILIATION)
    })
    assert.equal(run.status, 'degraded')
    assert.equal(run.completedStages, 5)
    assert.equal(run.failedStages, 1)
    assert.deepEqual(run.stages.map((item) => item.stage), MAINTENANCE)

    const v2 = await jsonOuNulo(caminhoDaTelemetriaAutocorrecao(casa))
    assert.equal(v2?.schemaVersion, 2)
    assert.deepEqual(v2?.runs.map((item) => item.profile), ['reconciliation', 'reconciliation'])
    const v3 = await jsonOuNulo(caminhoDaTelemetriaAutocorrecaoV3(casa))
    assert.equal(v3?.schemaVersion, 3)
    assert.equal(Object.hasOwn(v3 ?? {}, 'legacyRuns'), false)
    assert.deepEqual(v3?.runs.map((item) => item.profile), ['maintenance'])

    const vista = await lerTelemetriaAutocorrecao(casa)
    assert.deepEqual(
      vista.runs.map((item) => `${item.profile}:${item.event}`),
      ['reconciliation:SessionStart', 'maintenance:SessionStart', 'reconciliation:Stop']
    )
    assert.equal(Object.hasOwn(vista, 'aviso'), false)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('manutenção com só as 4 etapas do contrato antigo é recusada antes de tocar a casa', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-quatro-'))
  try {
    await assert.rejects(registrarTelemetriaAutocorrecao(casa, {
      profile: 'maintenance',
      event: 'Stop',
      stages: stages(MAINTENANCE_V2)
    }), /sem etapas obrigatorias: durable-missions, operational-learning/)
    assert.deepEqual(await readdir(casa), [])
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('rodada de 4 etapas já gravada no v2 continua legível e sobrevive à escrita da raiz nova', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-v2-antigo-'))
  const timestamp = '2026-08-31T20:00:00.000Z'
  try {
    const path = caminhoDaTelemetriaAutocorrecao(casa)
    await escreverEm(path, {
      schemaVersion: 2,
      store: { id: 'omni-local-self-repair-telemetry', createdAt: timestamp, updatedAt: timestamp },
      runs: [{
        id: 'self-repair-run-maintenance-v2',
        profile: 'maintenance',
        event: 'Stop',
        executedAt: timestamp,
        status: 'healthy',
        completedStages: 4,
        failedStages: 0,
        stages: stages(MAINTENANCE_V2),
        privacy: privacy()
      }],
      legacyRuns: []
    })
    await registrarTelemetriaAutocorrecao(casa, {
      profile: 'reconciliation', event: 'Stop', at: '2026-09-01T20:00:00.000Z', stages: stages(RECONCILIATION)
    })
    const v2 = JSON.parse(await readFile(path, 'utf8'))
    assert.deepEqual(v2.runs.map((item) => `${item.profile}:${item.stages.length}`), ['maintenance:4', 'reconciliation:3'])
    assert.deepEqual(await quarentenas(casa), [])
    const vista = await lerTelemetriaAutocorrecao(casa)
    assert.deepEqual(vista.runs.map((item) => item.id), ['self-repair-run-maintenance-v2', v2.runs[1].id])
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('contrato futuro em qualquer arquivo: lê o resto com aviso, não grava nem põe em quarentena, registro lança com código', async () => {
  for (const cenario of [
    { arquivo: caminhoDaTelemetriaAutocorrecao, futuro: 3, recusado: 'reconciliation', aceito: 'maintenance' },
    { arquivo: caminhoDaTelemetriaAutocorrecaoV3, futuro: 4, recusado: 'maintenance', aceito: 'reconciliation' }
  ]) {
    const casa = await mkdtemp(join(tmpdir(), `omni-self-repair-futuro-${cenario.futuro}-`))
    try {
      const path = cenario.arquivo(casa)
      const texto = await escreverEm(path, { schemaVersion: cenario.futuro, raw: 'RODADA-DE-RAIZ-MAIS-NOVA' })
      const etapas = { reconciliation: RECONCILIATION, maintenance: MAINTENANCE }

      await assert.rejects(registrarTelemetriaAutocorrecao(casa, {
        profile: cenario.recusado, event: 'Stop', stages: stages(etapas[cenario.recusado])
      }), { code: 'OMNI_TELEMETRIA_CONTRATO_FUTURO' })
      const aceito = await registrarTelemetriaAutocorrecao(casa, {
        profile: cenario.aceito, event: 'Stop', stages: stages(etapas[cenario.aceito])
      })

      const vista = await lerTelemetriaAutocorrecao(casa)
      assert.equal(vista.aviso, 'OMNI_TELEMETRIA_CONTRATO_FUTURO')
      assert.deepEqual(vista.runs.map((item) => item.id), [aceito.id])
      assert.equal(sha(await readFile(path, 'utf8')), sha(texto))
      assert.deepEqual(await quarentenas(casa), [])
    } finally {
      await rm(casa, { recursive: true, force: true })
    }
  }
})

test('arquivo v3 inválido é quarentenado no mesmo diretório e o v2 fica intocado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-v3-invalido-'))
  try {
    await registrarTelemetriaAutocorrecao(casa, {
      profile: 'reconciliation', event: 'Stop', at: '2026-12-25T01:00:00.000Z', stages: stages(RECONCILIATION)
    })
    const v2 = await readFile(caminhoDaTelemetriaAutocorrecao(casa), 'utf8')
    await escreverEm(caminhoDaTelemetriaAutocorrecaoV3(casa), {
      schemaVersion: 3,
      store: { id: 'omni-local-self-repair-telemetry', createdAt: '2026-12-25T01:00:00.000Z', updatedAt: '2026-12-25T01:00:00.000Z' },
      runs: [{
        id: 'self-repair-run-maintenance-quatro',
        profile: 'maintenance',
        event: 'Stop',
        executedAt: '2026-12-25T01:00:00.000Z',
        stages: stages(MAINTENANCE_V2),
        privacy: privacy()
      }]
    })
    const vista = await lerTelemetriaAutocorrecao(casa)
    assert.deepEqual(vista.runs.map((item) => item.profile), ['reconciliation'])
    assert.deepEqual((await quarentenas(casa)).map((name) => name.split('.quarantine-')[1].slice(0, 'invalid-v3'.length)), ['invalid-v3'])
    assert.equal(await readFile(caminhoDaTelemetriaAutocorrecao(casa), 'utf8'), v2)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('trava da telemetria ocupada: leitura só de leitura com aviso de contrato futuro e registro com código próprio', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-self-repair-trava-'))
  try {
    const texto = await escreverEm(caminhoDaTelemetriaAutocorrecaoV3(casa), { schemaVersion: 4 })
    await escreverEm(join(casa, 'audits', 'self-repair-runs.lock'), '{"token":"outro","pid":1,"acquiredAt":"2026-12-25T01:00:00.000Z"}\n')
    const vista = await lerTelemetriaAutocorrecao(casa)
    assert.equal(vista.aviso, 'OMNI_TELEMETRIA_CONTRATO_FUTURO')
    assert.deepEqual(vista.runs, [])
    await assert.rejects(registrarTelemetriaAutocorrecao(casa, {
      profile: 'reconciliation', event: 'Stop', stages: stages(RECONCILIATION)
    }), { name: 'LocalJsonLockTimeoutError', code: 'OMNI_TELEMETRIA_TRAVA_OCUPADA' })
    assert.equal(await readFile(caminhoDaTelemetriaAutocorrecaoV3(casa), 'utf8'), texto)
    assert.equal((await readdir(join(casa, 'audits'))).includes('self-repair-runs.json'), false)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
