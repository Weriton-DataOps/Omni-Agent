import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import { acquireLocalFileLock } from '../dist/adapters/local-json/node-local-file-lock.js'
import {
  SELF_REPAIR_PROFILES,
  SELF_REPAIR_PROFILES_V2,
  summarizeSelfRepairRun
} from '../dist/core/repair/self-repair-run.js'

const LEGACY_SCHEMA_VERSION = 1
const MAXIMUM_RUNS = 100
const STORE_ID = 'omni-local-self-repair-telemetry'
const EVENTS = new Set(['SessionStart', 'Stop'])
const HASH = /^[a-f0-9]{64}$/
const RUN_ID = /^self-repair-run-[a-z0-9-]{8,80}$/

// Arquivo de telemetria com contrato mais novo que esta raiz: a leitura segue com o resto e um aviso,
// e nada é gravado (nem quarentena, nem substituição); o registro lança com este código sem gravar.
export const TELEMETRIA_CONTRATO_FUTURO = 'OMNI_TELEMETRIA_CONTRATO_FUTURO'
export const TELEMETRIA_TRAVA_OCUPADA = 'OMNI_TELEMETRIA_TRAVA_OCUPADA'

function contrato(schemaVersion, arquivo, profiles, { legacyRuns }) {
  return Object.freeze({
    schemaVersion,
    arquivo,
    profiles,
    names: new Set(Object.keys(profiles)),
    stages: new Set(Object.values(profiles).flat()),
    legacyRuns
  })
}

// v2: o arquivo que a raiz 0.44.2 também lê e grava, com a manutenção de 4 etapas. Ela põe em
// quarentena e substitui o arquivo inteiro diante de etapa que não conhece ou de schema mais novo;
// por isso ele segue v2 e só recebe os perfis cujas etapas o v3 não mudou (a reconciliação).
const V2 = contrato(2, 'self-repair-runs.json', SELF_REPAIR_PROFILES_V2, { legacyRuns: true })
// v3 (EN3.4): arquivo próprio para os perfis que mudaram, hoje a manutenção com as 6 etapas que o
// hook de varredura executa. A raiz antiga não o lê.
const V3 = contrato(3, 'self-repair-runs-v3.json', SELF_REPAIR_PROFILES, { legacyRuns: false })

function mesmasEtapas(a, b) {
  return Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && a.every((stage, index) => stage === b[index])
}

function contratoDoPerfil(profile) {
  if (!V3.names.has(profile)) return null
  return mesmasEtapas(V2.profiles[profile], V3.profiles[profile]) ? V2 : V3
}

function now(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function validDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function validPrivacy(value) {
  return value?.rawConversationStored === false &&
    value?.rawToolDataStored === false &&
    value?.rawPathsStored === false &&
    value?.rawErrorsStored === false
}

function privacy() {
  return {
    rawConversationStored: false,
    rawToolDataStored: false,
    rawPathsStored: false,
    rawErrorsStored: false
  }
}

function validStagePayload(item, c, { allowLegacyUnknown = false } = {}) {
  const known = c.stages.has(item?.stage) || (allowLegacyUnknown && item?.stage === 'legacy-unknown')
  return Boolean(
    item &&
    known &&
    ['fulfilled', 'rejected'].includes(item.status) &&
    (
      item.status === 'fulfilled'
        ? HASH.test(item.resultFingerprint ?? '') && item.errorFingerprint === undefined
        : HASH.test(item.errorFingerprint ?? '') && item.resultFingerprint === undefined
    )
  )
}

function normalizedStage(item, c, { legacy = false } = {}) {
  const stage = c.stages.has(item.stage) ? item.stage : legacy ? 'legacy-unknown' : item.stage
  return item.status === 'fulfilled'
    ? { stage, status: 'fulfilled', resultFingerprint: item.resultFingerprint }
    : { stage, status: 'rejected', errorFingerprint: item.errorFingerprint }
}

function normalizeProfileRun(run, c) {
  if (
    !RUN_ID.test(run?.id ?? '') ||
    !c.names.has(run?.profile) ||
    !EVENTS.has(run?.event) ||
    !validDate(run?.executedAt) ||
    !Array.isArray(run?.stages) ||
    !run.stages.every((item) => validStagePayload(item, c)) ||
    !validPrivacy(run?.privacy)
  ) throw new Error(`Rodada classificada de autocorrecao fora do contrato v${c.schemaVersion}.`)

  const summary = summarizeSelfRepairRun(
    run.profile,
    run.stages.map(({ stage, status }) => ({ stage, status })),
    c.profiles
  )
  const byStage = new Map(run.stages.map((item) => [item.stage, item]))
  const stages = c.profiles[run.profile].map((stage) => normalizedStage(byStage.get(stage), c))
  return {
    id: run.id,
    profile: summary.profile,
    event: run.event,
    executedAt: run.executedAt,
    status: summary.status,
    completedStages: summary.completedStages,
    failedStages: summary.failedStages,
    stages,
    privacy: privacy()
  }
}

function normalizeLegacyRun(run, c) {
  if (
    !RUN_ID.test(run?.id ?? '') ||
    run?.profile !== 'legacy-unclassified' ||
    !EVENTS.has(run?.event) ||
    !validDate(run?.executedAt) ||
    !Array.isArray(run?.stages) ||
    !run.stages.every((item) => validStagePayload(item, c, { allowLegacyUnknown: true })) ||
    !validPrivacy(run?.privacy)
  ) throw new Error(`Rodada legada de autocorrecao fora do contrato v${c.schemaVersion}.`)

  const stages = run.stages.map((item) => normalizedStage(item, c, { legacy: true }))
  const completedStages = stages.filter((item) => item.status === 'fulfilled').length
  const failedStages = stages.length - completedStages
  return {
    id: run.id,
    profile: 'legacy-unclassified',
    event: run.event,
    executedAt: run.executedAt,
    status: 'legacy-unclassified',
    completedStages,
    failedStages,
    stages,
    migration: {
      sourceSchemaVersion: LEGACY_SCHEMA_VERSION,
      reason: 'profile-unclassifiable'
    },
    privacy: privacy()
  }
}

function emptyStore(c, at = now()) {
  return {
    schemaVersion: c.schemaVersion,
    store: { id: STORE_ID, createdAt: at, updatedAt: at },
    runs: [],
    ...(c.legacyRuns ? { legacyRuns: [] } : {})
  }
}

function normalizeStore(value, c, at = now()) {
  if (
    value?.schemaVersion !== c.schemaVersion ||
    value.store?.id !== STORE_ID ||
    !validDate(value.store?.createdAt) ||
    !validDate(value.store?.updatedAt) ||
    !Array.isArray(value.runs) ||
    (c.legacyRuns ? !Array.isArray(value.legacyRuns) : value.legacyRuns !== undefined)
  ) throw new Error(`Telemetria de autocorrecao fora do contrato v${c.schemaVersion}.`)

  const normalized = {
    schemaVersion: c.schemaVersion,
    store: {
      id: STORE_ID,
      createdAt: value.store.createdAt,
      updatedAt: value.store.updatedAt
    },
    runs: value.runs.slice(-MAXIMUM_RUNS).map((run) => normalizeProfileRun(run, c)),
    ...(c.legacyRuns
      ? { legacyRuns: value.legacyRuns.slice(-MAXIMUM_RUNS).map((run) => normalizeLegacyRun(run, c)) }
      : {})
  }
  const changed = JSON.stringify(normalized) !== JSON.stringify(value)
  if (changed) normalized.store.updatedAt = at
  return { store: normalized, changed }
}

function validV1Stage(item) {
  return Boolean(
    item &&
    typeof item.stage === 'string' &&
    ['fulfilled', 'rejected'].includes(item.status) &&
    (item.status !== 'fulfilled' || HASH.test(item.resultFingerprint ?? '')) &&
    (item.status !== 'rejected' || HASH.test(item.errorFingerprint ?? ''))
  )
}

function validV1Run(run) {
  return Boolean(
    typeof run?.id === 'string' && run.id.startsWith('self-repair-run-') &&
    EVENTS.has(run.event) &&
    validDate(run.executedAt) &&
    ['healthy', 'degraded'].includes(run.status) &&
    Number.isInteger(run.completedStages) && run.completedStages >= 0 &&
    Number.isInteger(run.failedStages) && run.failedStages >= 0 &&
    Array.isArray(run.stages) && run.stages.every(validV1Stage) &&
    validPrivacy(run.privacy)
  )
}

function safeMigratedRunId(value) {
  return RUN_ID.test(value ?? '')
    ? value
    : `self-repair-run-legacy-${hash(value).slice(0, 24)}`
}

// O v1 migra para o arquivo v2, com o contrato que a raiz antiga também aplica.
function inferProfile(stages) {
  if (!Array.isArray(stages)) return null
  const ids = stages.map((item) => item.stage)
  if (ids.some((id) => !V2.stages.has(id)) || new Set(ids).size !== ids.length) return null
  for (const [profile, expected] of Object.entries(V2.profiles)) {
    if (ids.length === expected.length && expected.every((stage) => ids.includes(stage))) return profile
  }
  return null
}

function migrateV1Run(run) {
  const profile = inferProfile(run.stages)
  const migrated = {
    id: safeMigratedRunId(run.id),
    profile: profile ?? 'legacy-unclassified',
    event: run.event,
    executedAt: run.executedAt,
    stages: run.stages.map((item) => normalizedStage(item, V2, { legacy: profile === null })),
    privacy: privacy()
  }
  return profile === null
    ? normalizeLegacyRun(migrated, V2)
    : normalizeProfileRun(migrated, V2)
}

function migrateV1Store(value, at = now()) {
  if (
    value?.schemaVersion !== LEGACY_SCHEMA_VERSION ||
    value.store?.id !== STORE_ID ||
    !validDate(value.store?.createdAt) ||
    !validDate(value.store?.updatedAt) ||
    !Array.isArray(value.runs) ||
    !value.runs.every(validV1Run)
  ) throw new Error('Telemetria legada de autocorrecao fora do contrato v1.')

  const classified = []
  const legacy = []
  for (const run of value.runs) {
    const migrated = migrateV1Run(run)
    if (migrated.profile === 'legacy-unclassified') legacy.push(migrated)
    else classified.push(migrated)
  }
  return {
    schemaVersion: V2.schemaVersion,
    store: {
      id: STORE_ID,
      createdAt: value.store.createdAt,
      updatedAt: at
    },
    runs: classified.slice(-MAXIMUM_RUNS),
    legacyRuns: legacy.slice(-MAXIMUM_RUNS)
  }
}

function caminho(casa, c) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  return join(casa, 'audits', c.arquivo)
}

export function caminhoDaTelemetriaAutocorrecao(casa) {
  return caminho(casa, V2)
}

export function caminhoDaTelemetriaAutocorrecaoV3(casa) {
  return caminho(casa, V3)
}

async function persist(path, store) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${randomUUID()}.novo`
  let handle
  try {
    handle = await open(temporary, 'wx', 0o600)
    await handle.writeFile(`${JSON.stringify(store, null, 2)}\n`, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    await rename(temporary, path)
  } catch (error) {
    await handle?.close().catch(() => undefined)
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

async function quarantineAndReplace(path, c, reason, at = now()) {
  await mkdir(dirname(path), { recursive: true })
  const safeTimestamp = at.replace(/[:.]/g, '-')
  const quarantine = `${path}.quarantine-${reason}-${safeTimestamp}-${randomUUID()}`
  try {
    await rename(path, quarantine)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const replacement = emptyStore(c, at)
  await persist(path, replacement)
  return replacement
}

function quarantineReason(value, error, c) {
  if (c.legacyRuns && value?.schemaVersion === LEGACY_SCHEMA_VERSION) return 'invalid-v1'
  if (value?.schemaVersion === c.schemaVersion) return `invalid-v${c.schemaVersion}`
  return error instanceof SyntaxError ? 'invalid-json' : 'unsupported-schema'
}

function contratoFuturo(value, c) {
  return typeof value?.schemaVersion === 'number' && value.schemaVersion > c.schemaVersion
}

function erroContratoFuturo(c) {
  return Object.assign(
    new Error(`Telemetria de autocorrecao com contrato mais novo que o v${c.schemaVersion} desta raiz; nada foi gravado.`),
    { code: TELEMETRIA_CONTRATO_FUTURO }
  )
}

async function loadUnderLock(casa, c, { at = now() } = {}) {
  const path = caminho(casa, c)
  let raw
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyStore(c, at)
    throw error
  }

  let value
  try {
    value = JSON.parse(raw)
  } catch (error) {
    return quarantineAndReplace(path, c, quarantineReason(null, error, c), at)
  }

  if (contratoFuturo(value, c)) throw erroContratoFuturo(c)
  if (c.legacyRuns && value?.schemaVersion === LEGACY_SCHEMA_VERSION) {
    let migrated
    try {
      migrated = migrateV1Store(value, at)
    } catch (error) {
      return quarantineAndReplace(path, c, quarantineReason(value, error, c), at)
    }
    await persist(path, migrated)
    return migrated
  }
  if (value?.schemaVersion === c.schemaVersion) {
    let normalized
    try {
      normalized = normalizeStore(value, c, at)
    } catch (error) {
      return quarantineAndReplace(path, c, quarantineReason(value, error, c), at)
    }
    if (normalized.changed) await persist(path, normalized.store)
    return normalized.store
  }
  return quarantineAndReplace(path, c, quarantineReason(value, undefined, c), at)
}

async function lerArquivo(casa, c) {
  try {
    return { store: await loadUnderLock(casa, c) }
  } catch (error) {
    if (error?.code === TELEMETRIA_CONTRATO_FUTURO) return { store: emptyStore(c), aviso: TELEMETRIA_CONTRATO_FUTURO }
    throw error
  }
}

async function safeReadOnlySnapshot(casa, c, at = now()) {
  const path = caminho(casa, c)
  try {
    const value = JSON.parse(await readFile(path, 'utf8'))
    if (contratoFuturo(value, c)) return { store: emptyStore(c, at), aviso: TELEMETRIA_CONTRATO_FUTURO }
    if (c.legacyRuns && value?.schemaVersion === LEGACY_SCHEMA_VERSION) return { store: migrateV1Store(value, at) }
    if (value?.schemaVersion === c.schemaVersion) return { store: normalizeStore(value, c, at).store }
    return { store: emptyStore(c, at) }
  } catch {
    return { store: emptyStore(c, at) }
  }
}

// A leitura devolve a forma do v2 (schemaVersion, store, legacyRuns) com as rodadas dos dois
// arquivos juntas, em ordem de execução; o aviso diz que um deles ficou de fora por ser mais novo.
function vistaUnica(v2, v3) {
  const runs = [...v2.store.runs, ...v3.store.runs]
    .map((run, ordem) => ({ run, ordem }))
    .sort((a, b) => Date.parse(a.run.executedAt) - Date.parse(b.run.executedAt) || a.ordem - b.ordem)
    .map(({ run }) => run)
  const aviso = v2.aviso ?? v3.aviso
  return { ...v2.store, runs, ...(aviso ? { aviso } : {}) }
}

async function lock(casa) {
  const path = join(casa, 'audits', 'self-repair-runs.lock')
  try {
    return await acquireLocalFileLock(path, {
      acquisitionTimeoutMs: 2_000,
      retryDelayMs: 25,
      staleLockMs: 30_000,
      heartbeatMs: 5_000,
      timeoutMessage: 'A telemetria de autocorrecao esta ocupada por outra escrita.'
    })
  } catch (error) {
    if (error?.name === 'LocalJsonLockTimeoutError' && error.code === undefined) error.code = TELEMETRIA_TRAVA_OCUPADA
    throw error
  }
}

export async function lerTelemetriaAutocorrecao(casa) {
  let held
  try {
    held = await lock(casa)
  } catch (error) {
    if (error?.name === 'LocalJsonLockTimeoutError') {
      const at = now()
      return vistaUnica(await safeReadOnlySnapshot(casa, V2, at), await safeReadOnlySnapshot(casa, V3, at))
    }
    throw error
  }
  try {
    return vistaUnica(await lerArquivo(casa, V2), await lerArquivo(casa, V3))
  } finally {
    await held.release()
  }
}

export async function registrarTelemetriaAutocorrecao(casa, {
  profile,
  event,
  stages,
  at
} = {}) {
  const c = contratoDoPerfil(profile)
  if (!c) throw new Error('Perfil de autocorrecao fora do contrato.')
  if (!EVENTS.has(event)) throw new Error('Evento de autocorrecao fora do contrato.')
  if (!Array.isArray(stages)) throw new Error('Etapas de autocorrecao precisam ser uma lista.')
  const timestamp = now(at)
  const run = normalizeProfileRun({
    id: `self-repair-run-${randomUUID()}`,
    profile,
    event,
    executedAt: timestamp,
    stages,
    privacy: privacy()
  }, c)
  const held = await lock(casa)
  try {
    const path = caminho(casa, c)
    const store = await loadUnderLock(casa, c, { at: timestamp })
    store.runs.push(run)
    store.runs = store.runs.slice(-MAXIMUM_RUNS)
    store.store.updatedAt = timestamp
    const normalized = normalizeStore(store, c, timestamp).store
    await persist(path, normalized)
    return run
  } finally {
    await held.release()
  }
}
