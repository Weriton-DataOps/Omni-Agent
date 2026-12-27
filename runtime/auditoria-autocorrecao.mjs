import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verificarIntegridadeRelease } from './integridade-release.mjs'
import { analisarComandoGit } from './git-command.mjs'

import {
  fingerprintObjetivo,
  OBJECTIVE_FINGERPRINT_ALGORITHM
} from './passe.mjs'
import { acquireLocalFileLock } from '../dist/adapters/local-json/node-local-file-lock.js'
import { CLASSE_DO_ACHADO, ehClasseFalha } from './fundacao/escada-evidencia.mjs'

export const AUDIT_SELF_CORRECTION_SCHEMA_VERSION = 1

const CONTRACT_PATH = new URL('../contratos/operacao/auditoria-autocorrecao.json', import.meta.url)
// unverified (EN5.15 r3, 81): turno fechado sem achado aberto, mas a prova não alcança o efeito (teste sem
// ligação com o alvo ou o critério). Fecha como os outros; não resolve retomadas nem conta como verificado.
const TURN_STATES = new Set(['open', 'executing', 'repairing', 'verified', 'unverified', 'blocked'])
const TURN_CLOSED_STATES = new Set(['verified', 'unverified', 'blocked'])
const ACTION_STATES = new Set(['running', 'reported', 'succeeded', 'failed'])
const EFFECTS = new Set(['verification', 'mutation', 'execution', 'delegation'])
const TERMINAL_RECOVERY_STATES = [
  'owner-reconfirmation-required',
  'historical-unverifiable',
  'superseded'
]
const FINDING_STATES = new Set(['open', 'corrected', 'unresolved', ...TERMINAL_RECOVERY_STATES])
const CORRECTION_STATES = new Set(['requested', 'verified', 'failed', ...TERMINAL_RECOVERY_STATES])
const RECOVERY_STATES = new Set(['queued', 'claimed', ...TERMINAL_RECOVERY_STATES])
const HISTORICAL_FINDING_POLICY = Object.freeze({
  'requested-action-not-executed': 'owner-reconfirmation-required',
  'authorized-work-returned-to-owner': 'owner-reconfirmation-required',
  'turn-interrupted-recovery': 'owner-reconfirmation-required',
  'mutation-without-readback': 'historical-unverifiable',
  'delegation-still-running': 'historical-unverifiable',
  'delegation-without-independent-verification': 'historical-unverifiable',
  'unresolved-tool-failure': 'historical-unverifiable',
  'repeated-failed-strategy': 'historical-unverifiable',
  'completion-claim-without-evidence': 'superseded'
})

const SEVERIDADE_RETOMADA = 'warning'
// EN5.15 (Q13; 85): o portão de parada declara no contrato se bloqueia ou aconselha. O acordado é aconselhar
// (owner-stop-nao-bloqueia): o achado é gravado, a razão volta ao chamador e a correção segue pela rota de
// recuperação; nada desliga a autoridade nem as checagens antes da ferramenta. Bloquear é decisão do dono.
const MODOS_PORTAO_PARADA = new Set(['advise', 'block'])

function now(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function hash(value) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  return createHash('sha256').update(serialized, 'utf8').digest('hex')
}

function normalized(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizedPreservingLines(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

function dateValid(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function fingerprintValid(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function safeToolName(value) {
  const name = String(value ?? 'tool')
    .replace(/[^a-zA-Z0-9_.:-]/g, '')
    .slice(0, 80)
  return name || 'tool'
}

async function contract() {
  const value = JSON.parse(await readFile(CONTRACT_PATH, 'utf8'))
  const retention = value?.retention
  const stopGate = value?.stopGate
  const correction = value?.correction
  const privacyFields = [
    'storeRawRequest',
    'storeRawResponse',
    'storeRawToolInput',
    'storeRawToolOutput',
    'storeRawError',
    'storeSecrets'
  ]
  if (
    value?.schemaVersion !== 1 ||
    value.contract !== 'omni-audit-self-correction-v1' ||
    value.enabled !== true ||
    !Number.isInteger(retention?.turns) || retention.turns < 10 ||
    !Number.isInteger(retention?.actionsPerTurn) || retention.actionsPerTurn < 10 ||
    !Number.isInteger(retention?.evidencePerTurn) || retention.evidencePerTurn < 10 ||
    !Number.isInteger(retention?.findingsPerTurn) || retention.findingsPerTurn < 5 ||
    !Number.isInteger(retention?.correctionsPerTurn) || retention.correctionsPerTurn < 5 ||
    stopGate?.enabled !== true ||
    !MODOS_PORTAO_PARADA.has(stopGate.mode) ||
    stopGate.maximumAdvicesPerTurn !== 1 ||
    stopGate.maximumBlocksPerTurn !== 1 ||
    stopGate.recursionGuardRequired !== true ||
    correction?.producesRepairDirectiveOnly !== false ||
    correction.producesRecoverableWork !== true ||
    correction.reversibleAuthorizedRepair !== 'execute-or-delegate-automatically' ||
    correction.neverExecutesExternalMutation !== true ||
    correction.idempotentByFindingFingerprint !== true ||
    value.authority?.doesNotGrantNewAuthority !== true ||
    !Array.isArray(value.authority?.automaticWithoutNewApproval) ||
    value.authority.automaticWithoutNewApproval.length !== 3 ||
    !Array.isArray(value.authority?.ownerDecisionOnlyWhen) ||
    value.authority.ownerDecisionOnlyWhen.length !== 3 ||
    value.recovery?.terminalizeOnRecursionGuard !== false ||
    value.recovery?.terminalizeOnSessionEnd !== false ||
    value.recovery?.legacyBlockedTurnsBecomeRepairing !== true ||
    value.recovery?.resumeAutomaticallyWhenCauseClears !== true ||
    value.recovery?.survivesSessionAndReleaseBoundary !== true ||
    value.recovery?.durableClaimLedger !== true ||
    value.recovery?.claimRequiresCurrentRequestFingerprint !== true ||
    value.recovery?.reexecuteWithoutActionReference !== false ||
    !Array.isArray(value.recovery?.terminalFindingStates) ||
    value.recovery.terminalFindingStates.length !== TERMINAL_RECOVERY_STATES.length ||
    !TERMINAL_RECOVERY_STATES.every((state) => value.recovery.terminalFindingStates.includes(state)) ||
    typeof value.recovery?.historicalFindingPolicy !== 'object' ||
    value.recovery.historicalFindingPolicy === null ||
    Object.keys(value.recovery.historicalFindingPolicy).length !== Object.keys(HISTORICAL_FINDING_POLICY).length ||
    !Object.entries(HISTORICAL_FINDING_POLICY).every(([code, state]) =>
      value.recovery.historicalFindingPolicy[code] === state
    ) ||
    value.objectiveBinding?.algorithm !== OBJECTIVE_FINGERPRINT_ALGORITHM ||
    value.objectiveBinding?.legacyWithoutAlgorithm !== 'unverifiable' ||
    value.objectiveBinding?.storeRawObjective !== false ||
    !privacyFields.every((field) => value.privacy?.[field] === false)
  ) {
    throw new Error('Contrato de auditoria e autocorreção fora da versão segura v1.')
  }
  return value
}

function emptyStore(at = now()) {
  return {
    schemaVersion: AUDIT_SELF_CORRECTION_SCHEMA_VERSION,
    store: { id: 'omni-local-audit-self-correction', createdAt: at, updatedAt: at },
    sessions: [],
    turns: []
  }
}

export function caminhoDaAuditoriaAutocorrecao(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa da auditoria precisa ser absoluta.')
  return join(casa, 'audits', 'self-correction.json')
}

function commitmentValid(item) {
  return Boolean(
    item &&
      typeof item.id === 'string' &&
      ['answer-current-request', 'perform-requested-work', 'verify-real-state'].includes(item.kind) &&
      ['open', 'fulfilled', 'blocked'].includes(item.state)
  )
}

function actionValid(item) {
  return Boolean(
    item &&
      typeof item.id === 'string' && item.id.startsWith('audit-action-') &&
      fingerprintValid(item.toolUseFingerprint) &&
      fingerprintValid(item.strategyFingerprint) &&
      (item.semanticBindingFingerprint === undefined ||
        item.semanticBindingFingerprint === null ||
        fingerprintValid(item.semanticBindingFingerprint)) &&
      (item.requestBindingFingerprint === undefined ||
        item.requestBindingFingerprint === null ||
        fingerprintValid(item.requestBindingFingerprint)) &&
      (item.scopeFingerprint === null || fingerprintValid(item.scopeFingerprint)) &&
      Array.isArray(item.targetFingerprints) &&
      item.targetFingerprints.every(fingerprintValid) &&
      (item.bindingMode === undefined || ['target', 'scope', 'none'].includes(item.bindingMode)) &&
      typeof item.toolName === 'string' && item.toolName.length > 0 && item.toolName.length <= 80 &&
      (item.actionFamily === undefined || (typeof item.actionFamily === 'string' && item.actionFamily.length > 0 && item.actionFamily.length <= 40)) &&
      (item.editedPathFingerprint === undefined || fingerprintValid(item.editedPathFingerprint)) &&
      (item.observedTestFingerprints === undefined ||
        (Array.isArray(item.observedTestFingerprints) && item.observedTestFingerprints.every(fingerprintValid))) &&
      EFFECTS.has(item.effect) &&
      ACTION_STATES.has(item.state) &&
      dateValid(item.recordedAt)
  )
}

function evidenceValid(item) {
  return Boolean(
    item &&
      typeof item.id === 'string' && item.id.startsWith('audit-evidence-') &&
      typeof item.sourceActionId === 'string' &&
      ['state-readback', 'mutation-result', 'execution-result', 'delegation-report', 'task-report'].includes(item.kind) &&
      fingerprintValid(item.fingerprint) &&
      dateValid(item.recordedAt)
  )
}

// EN5.15: achado novo leva a classe da falha (84) e o degrau da escada que falta (81); o histórico, sem
// esses campos, continua válido e não é regravado.
function findingValid(item) {
  return Boolean(
    item &&
      typeof item.id === 'string' && item.id.startsWith('audit-finding-') &&
      typeof item.code === 'string' &&
      ['warning', 'error'].includes(item.severity) &&
      (item.failureClass === undefined || item.failureClass === null || ehClasseFalha(item.failureClass)) &&
      (item.evidenceRung === undefined || item.evidenceRung === null ||
        (Number.isInteger(item.evidenceRung) && item.evidenceRung >= 1 && item.evidenceRung <= 4)) &&
      fingerprintValid(item.fingerprint) &&
      FINDING_STATES.has(item.state) &&
      dateValid(item.detectedAt) &&
      dateValid(item.updatedAt)
  )
}

function correctionValid(item) {
  return Boolean(
    item &&
      typeof item.id === 'string' && item.id.startsWith('audit-correction-') &&
      fingerprintValid(item.findingFingerprint) &&
      ['execute-request', 'resume-authorized-work', 'verify-state', 'change-strategy', 'verify-delegation', 'remove-unverified-claim'].includes(item.kind) &&
      CORRECTION_STATES.has(item.state) &&
      item.mode === 'repair-directive' &&
      item.rollback === 'ledger-only' &&
      Number.isInteger(item.attempts) && item.attempts >= 1 &&
      dateValid(item.createdAt) &&
      dateValid(item.updatedAt)
  )
}

function recoveryValid(item) {
  return Boolean(
    item &&
      RECOVERY_STATES.has(item.state) &&
      Number.isInteger(item.claimAttempts) && item.claimAttempts >= 0 &&
      dateValid(item.queuedAt) &&
      dateValid(item.updatedAt) &&
      (item.claimedAt === null || dateValid(item.claimedAt)) &&
      (item.claimedByTurnId === null ||
        (typeof item.claimedByTurnId === 'string' && item.claimedByTurnId.startsWith('audit-turn-'))) &&
      (item.claimedBySessionFingerprint === null || fingerprintValid(item.claimedBySessionFingerprint)) &&
      (item.terminalReason === null ||
        (typeof item.terminalReason === 'string' && item.terminalReason.length <= 160)) &&
      (item.state !== 'claimed' || (
        item.claimedAt !== null &&
        item.claimedByTurnId !== null &&
        item.claimedBySessionFingerprint !== null
      ))
  )
}

function turnValid(item) {
  return Boolean(
    item &&
      typeof item.id === 'string' && item.id.startsWith('audit-turn-') &&
      fingerprintValid(item.sessionFingerprint) &&
      fingerprintValid(item.requestFingerprint) &&
      (item.requestFingerprintAlgorithm === undefined ||
        item.requestFingerprintAlgorithm === OBJECTIVE_FINGERPRINT_ALGORITHM) &&
      (item.requestTargetFingerprints === undefined ||
        (Array.isArray(item.requestTargetFingerprints) && item.requestTargetFingerprints.every(fingerprintValid))) &&
      (item.requestCriterionFingerprints === undefined ||
        (Array.isArray(item.requestCriterionFingerprints) && item.requestCriterionFingerprints.every(fingerprintValid))) &&
      (item.requestActionFamily === undefined ||
        (typeof item.requestActionFamily === 'string' && item.requestActionFamily.length > 0 && item.requestActionFamily.length <= 40)) &&
      ['conversation', 'inspection', 'execution', 'mutation'].includes(item.requestKind) &&
      Number.isInteger(item.requestLength) && item.requestLength > 0 &&
      Array.isArray(item.commitments) && item.commitments.every(commitmentValid) &&
      Array.isArray(item.actions) && item.actions.every(actionValid) &&
      Array.isArray(item.evidence) && item.evidence.every(evidenceValid) &&
      Array.isArray(item.findings) && item.findings.every(findingValid) &&
      Array.isArray(item.corrections) && item.corrections.every(correctionValid) &&
      (item.recovery === undefined || recoveryValid(item.recovery)) &&
      TURN_STATES.has(item.state) &&
      Number.isInteger(item.stopAttempts) && item.stopAttempts >= 0 &&
      Number.isInteger(item.stopBlocksIssued) && item.stopBlocksIssued >= 0 && item.stopBlocksIssued <= 1 &&
      (item.stopAdvicesIssued === undefined ||
        (Number.isInteger(item.stopAdvicesIssued) && item.stopAdvicesIssued >= 0 && item.stopAdvicesIssued <= 1)) &&
      dateValid(item.openedAt) &&
      dateValid(item.updatedAt) &&
      (item.closedAt === null || dateValid(item.closedAt))
  )
}

function validateStore(store, path) {
  if (
    store?.schemaVersion !== AUDIT_SELF_CORRECTION_SCHEMA_VERSION ||
    store.store?.id !== 'omni-local-audit-self-correction' ||
    !dateValid(store.store?.createdAt) ||
    !dateValid(store.store?.updatedAt) ||
    !Array.isArray(store.sessions) ||
    !store.sessions.every((item) =>
      fingerprintValid(item?.sessionFingerprint) &&
      (item.activeTurnId === null || typeof item.activeTurnId === 'string') &&
      ['active', 'closed'].includes(item.state) &&
      dateValid(item.updatedAt)
    ) ||
    !Array.isArray(store.turns) ||
    !store.turns.every(turnValid)
  ) throw new Error(`Auditoria e autocorreção fora do contrato v1: ${path}`)
}

async function acquireLock(casa) {
  const directory = join(casa, 'audits')
  const path = join(directory, 'self-correction.lock')
  const lock = await acquireLocalFileLock(path, {
    acquisitionTimeoutMs: 2_000,
    retryDelayMs: 50,
    staleLockMs: 10_000,
    heartbeatMs: 2_500,
    timeoutMessage: 'A auditoria e autocorreção está ocupada por outra escrita.'
  })
  return () => lock.release()
}

// G6 S4 (EN5.15): carregar e gravar são síncronos. Com leitura e escrita assíncronas, cada ida ao disco
// (são ~10 para 5,5 MB) deixava rodar o trabalho dos componentes irmãos do mesmo hook (observador,
// cobertura, falhas) no meio da operação; com a trava presa, a posse ia de 167 a 205 ms (sozinha) para
// 360 a 557 ms (PostToolUse) e 443 a 524 ms (auditoria de sistema), medido na cópia da casa em 27/12/2026.
function load(casa) {
  const path = caminhoDaAuditoriaAutocorrecao(casa)
  try {
    const store = JSON.parse(readFileSync(path, 'utf8'))
    if (store.schemaVersion > AUDIT_SELF_CORRECTION_SCHEMA_VERSION) {
      throw new Error(`Auditoria v${store.schemaVersion} é mais nova que este plugin.`)
    }
    migrarTurnosRecuperaveis(store)
    validateStore(store, path)
    return { store, initialized: false }
  } catch (error) {
    if (error?.code === 'ENOENT') return { store: emptyStore(), initialized: true }
    throw error
  }
}

function findingsInRecovery(turn) {
  return (turn.findings ?? []).filter((item) => item.state === 'open' || item.state === 'unresolved')
}

function recoveryTimestamp(turn, fallback = now()) {
  return dateValid(turn.updatedAt)
    ? turn.updatedAt
    : dateValid(turn.openedAt) ? turn.openedAt : fallback
}

function ensureTurnRecovery(turn, timestamp = recoveryTimestamp(turn)) {
  if (turn.recovery) return turn.recovery
  turn.recovery = {
    state: 'queued',
    claimAttempts: 0,
    queuedAt: timestamp,
    claimedAt: null,
    claimedByTurnId: null,
    claimedBySessionFingerprint: null,
    terminalReason: null,
    updatedAt: timestamp
  }
  return turn.recovery
}

function deduplicateInterruptedRecovery(turn) {
  const interrupted = (turn.findings ?? []).filter((item) => item.code === 'turn-interrupted-recovery')
  if (interrupted.length <= 1) return
  const canonical = interrupted
    .slice()
    .sort((left, right) => {
      const leftPending = ['open', 'unresolved'].includes(left.state) ? 0 : 1
      const rightPending = ['open', 'unresolved'].includes(right.state) ? 0 : 1
      return leftPending - rightPending || Date.parse(left.detectedAt) - Date.parse(right.detectedAt)
    })[0]
  for (const duplicate of interrupted) {
    if (duplicate === canonical || !['open', 'unresolved'].includes(duplicate.state)) continue
    duplicate.state = 'superseded'
    const correction = (turn.corrections ?? []).find((item) => item.findingFingerprint === duplicate.fingerprint)
    if (correction && ['requested', 'failed'].includes(correction.state)) correction.state = 'superseded'
  }
}

function migrarTurnosRecuperaveis(store) {
  for (const turn of store.turns ?? []) {
    deduplicateInterruptedRecovery(turn)
    const hasUnresolvedWork = findingsInRecovery(turn).length > 0
    if (turn.state !== 'blocked' || !hasUnresolvedWork) continue
    turn.state = 'repairing'
    turn.closedAt = null
    for (const commitment of turn.commitments ?? []) {
      if (commitment.state === 'blocked') commitment.state = 'open'
    }
    for (const finding of turn.findings ?? []) {
      if (finding.state === 'unresolved') finding.state = 'open'
    }
    for (const correction of turn.corrections ?? []) {
      if (correction.state === 'failed') correction.state = 'requested'
    }
  }
  for (const turn of store.turns ?? []) {
    if (turn.state === 'repairing' && findingsInRecovery(turn).length > 0) {
      ensureTurnRecovery(turn)
    }
  }
  return store
}

// No Windows, renomear por cima de um arquivo que outro processo está lendo falha com EPERM (medido em
// 27/12/2026). A leitura não usa a trava (lerAuditoriaAutocorrecao), então a troca tenta de novo por pouco
// tempo, sem sair do trecho síncrono, como o store JSON comum já faz (NodeLocalJsonStore.atomicWrite).
const RENAME_CONTENTION_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const RENAME_RETRY_WINDOW_MS = 1_000
const RENAME_RETRY_DELAY_MS = 5
// Tentativas otimistas antes de cair na escrita com a trava do começo ao fim (que garante progresso).
const OPTIMISTIC_ATTEMPTS = 8

function renameWithRetry(temporary, path) {
  const deadline = Date.now() + RENAME_RETRY_WINDOW_MS
  while (true) {
    try {
      renameSync(temporary, path)
      return
    } catch (error) {
      if (!RENAME_CONTENTION_CODES.has(error?.code) || Date.now() >= deadline) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_RETRY_DELAY_MS)
    }
  }
}

// Identidade da versão no disco: cada gravação troca o arquivo por rename, e o arquivo novo tem outro
// índice no NTFS (ino), outro nascimento e outra hora de escrita.
function storeIdentity(path) {
  try {
    const stats = statSync(path, { bigint: true })
    return `${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.birthtimeNs}`
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

function writeTemporary(casa, store, policy) {
  const path = caminhoDaAuditoriaAutocorrecao(casa)
  const temporary = `${path}.${process.pid}.${randomUUID()}.novo`
  store.store.updatedAt = now()
  store.turns = store.turns.slice(-policy.retention.turns)
  const retainedTurns = new Set(store.turns.map((item) => item.id))
  for (const session of store.sessions) {
    if (session.activeTurnId && !retainedTurns.has(session.activeTurnId)) session.activeTurnId = null
  }
  store.sessions = store.sessions.slice(-policy.retention.turns)
  validateStore(store, path)
  mkdirSync(join(casa, 'audits'), { recursive: true })
  writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  return temporary
}

function mutateStore(mutate, store, policy) {
  const result = mutate(store, policy)
  if (typeof result?.then === 'function') throw new TypeError('A mutação da auditoria precisa ser síncrona.')
  return result
}

// G6 S4 (EN5.15): o trabalho lento (ler e validar 5,5 MB, mudar, serializar e gravar o temporário) fica
// FORA da trava. A trava cobre só a conferência da versão lida e a troca do arquivo, alguns milissegundos.
// Antes, a trava ficava presa o trabalho inteiro: medido na cópia da casa (27/12/2026), 167 a 205 ms
// sozinha, 360 a 557 ms dentro do PostToolUse (o laço de eventos rodava os componentes irmãos com a trava
// presa) e 268 a 417 ms com a CPU ocupada; com 6 ou 7 escritores chegando juntos (ferramentas paralelas,
// subagentes, outra sessão subindo) o último passava dos 2 s e o hook saía DEGRADADO. Se outra escrita
// trocou o arquivo nesse meio tempo, a tentativa recomeça da versão nova: nada se perde. A mutação roda
// de novo a cada tentativa, sobre a versão lida, e precisa ser síncrona e sem efeito fora do store (todas são).
async function change(casa, mutate) {
  const policy = await contract()
  const path = caminhoDaAuditoriaAutocorrecao(casa)
  for (let attempt = 0; attempt < OPTIMISTIC_ATTEMPTS; attempt += 1) {
    const seen = storeIdentity(path)
    const loaded = load(casa)
    const result = mutateStore(mutate, loaded.store, policy)
    const temporary = writeTemporary(casa, loaded.store, policy)
    try {
      const release = await acquireLock(casa)
      try {
        if (storeIdentity(path) === seen) {
          renameWithRetry(temporary, path)
          return result
        }
      } finally {
        await release()
      }
    } finally {
      rmSync(temporary, { force: true })
    }
  }
  const release = await acquireLock(casa)
  try {
    const loaded = load(casa)
    const result = mutateStore(mutate, loaded.store, policy)
    const temporary = writeTemporary(casa, loaded.store, policy)
    try {
      renameWithRetry(temporary, path)
    } finally {
      rmSync(temporary, { force: true })
    }
    return result
  } finally {
    await release()
  }
}

// G6 S4 (EN5.15): ler não é evento dono da auditoria. A leitura não pega a trava nem regrava o arquivo
// inteiro: antes, cada consulta (árbitro, porta de delegação, falhas, auditoria de sistema da varredura)
// era mais um escritor de 5,5 MB na fila da trava. A gravação troca o arquivo por rename atômico, então a
// leitura sem trava vê o estado anterior ou o novo, inteiro. A migração dos turnos legados continua
// valendo na leitura (load) e vai para o disco na próxima escrita de um evento dono.
export async function lerAuditoriaAutocorrecao(casa) {
  return load(casa).store
}

function classifyRequest(prompt) {
  const text = normalized(prompt)
    .replace(/^omni[, :]+/, '')
    .replace(/^.*[,;]\s*(arruma|arrume|corrija|corrige)\b/, '$1')
    .replace(/^(?:voce\s+)?(?:consegue|conseguiria|poderia)\s+/, '')
  const lead = '(?:(?:por favor|agora|ja|entao|tambem|nesse caso)[, ]+)*'
  const modal = '(?:quero(?: que)? |precis(?:o)? que |pode(?: tambem)? |vamos )?'
  const direct = (verbs) => new RegExp(`^${lead}${modal}(?:${verbs})\\b`).test(text)
  const textualCreation = new RegExp(
    `^${lead}${modal}(?:faca|fazer|faz)\\s+(?:(?:um|uma)\\s+)?(?:teste de humor|analogia|resumo|explicacao|comparacao|piada|exemplo|texto|roteiro|lista|mapa mental)\\b`
  ).test(text)
  const discursiveInspection = new RegExp(
    `^${lead}${modal}(?:analise|analisar|avalie|avaliar|compare|comparar)\\b`
  ).test(text)
  const externalTarget = /\b(?:arquivo|pasta|diretorio|repo(?:sitorio)?|git|github|codigo|build|teste(?:s)?\s+(?:automatizado|da suite|do repo)|sessao|janela|processo|servidor|banco(?: de dados)?|api|url|site|pagina|plugin|instalacao|release|branch|commit|log|terminal|workspace|vs code|vscode|ultima conversa|ultimas mensagens|transcrito|historico)\b/.test(text)
  const realStateRequest = /\b(?:estado real|estado atual|o que foi feito|o que esta rodando|esta aberto|esta aberta|esta funcionando|confira|verifique|inspecione|audite)\b/.test(text)
  if (textualCreation && !externalTarget && !realStateRequest) return 'conversation'
  if (discursiveInspection && !externalTarget && !realStateRequest) return 'conversation'
  if (/^faz sentido\b/.test(text)) return 'conversation'
  const desiredMutation = new RegExp(
    `^${lead}(?:quero|precis(?:o)?)\\s+(?:que\\s+)?` +
    `(?:(?:isso|isto|essa|esse|estas|estes|o|a|os|as|um|uma|meu|minha|meus|minhas|projeto|arquivo|sistema|codigo|plugin|omni)(?:\\s+[a-z0-9_.-]+){0,5}\\s+)?` +
    `(?:seja\\s+)?(?:corrigid[oa]s?|ajustad[oa]s?|alterad[oa]s?|implementad[oa]s?|atualizad[oa]s?|instalad[oa]s?)\\b`
  ).test(text)
  const naturalOperationalNeed = new RegExp(
    `^${lead}precis(?:o)?\\s+(?:fazer|faz|faca)\\s+` +
    `(?:(?:algum|alguma|alguns|algumas|o|a|os|as|um|uma)\\s+)?` +
    `(?:correcoes?|ajustes?|alteracoes?|implementacoes?|build|testes?|instalacao|atualizacao|auditoria|verificacao)\\b`
  ).test(text)
  if (desiredMutation || naturalOperationalNeed) return 'mutation'
  const nominalDeterminers = '(?:(?:essa|esse|estas|estes|a|o|as|os|uma|um|umas|uns|toda|todo|todas|todos|alguma|algum|algumas|alguns)[ ]+){0,2}'
  if (new RegExp(`^${lead}${modal}(?:faca|fazer|faz)\\s+${nominalDeterminers}(?:correc(?:ao|oes)|ajustes?|alterac(?:ao|oes)|mudancas?|implementac(?:ao|oes)|edic(?:ao|oes))\\b`).test(text)) {
    return 'mutation'
  }
  if (new RegExp(`^${lead}${modal}(?:faca|fazer|faz)\\s+${nominalDeterminers}(?:verificac(?:ao|oes)|auditorias?|inspec(?:ao|oes)|conferencias?)\\b`).test(text)) {
    return 'inspection'
  }
  if (direct('melhore|melhora|melhorar|arruma|arrume|arrumar|implemente|implementa|implementar|corrija|corrige|corrigir|crie|cria|criar|edite|edita|editar|altere|altera|alterar|remova|remove|remover|apague|apaga|apagar|instale|instala|instalar|atualize|atualiza|atualizar|publique|publica|publicar|suba|sobe|subir|grave|grava|gravar|registre|registra|registrar|aplique|aplica|aplicar|incorpore|incorpora|incorporar')) {
    return 'mutation'
  }
  if (direct('faca|fazer|faz|execute|executa|executar|rode|roda|rodar|inicie|inicia|iniciar|abra|abre|abrir|feche|fecha|fechar|delegue|delega|delegar|envie|envia|enviar|continue|continua|continuar|siga|segue|seguir')) return 'execution'
  if (direct('verifique|verifica|verificar|confira|conferir|avalie|avaliar|analise|analisar|audite|auditar|inspecione|inspecionar|veja|ver|procure|procurar|leia|ler|compare|comparar')) return 'inspection'
  if (/^mao na massa\b/.test(text)) return 'execution'
  if (
    /\b(?:leve|levando) (?:isso )?em consideracao\b/.test(text) &&
    /\b(correcao|corrigir|implementacao|implementar|ajuste|ajustar)\b/.test(text)
  ) {
    return 'mutation'
  }
  if (
    /\b(?:pedi|mandei|autorizei) (?:pra|para) (?:ele|voce|vc|tu)?\s*(?:mesmo )?(?:fazer|corrigir|implementar|executar|ajustar)\b/.test(text)
  ) return 'execution'
  return 'conversation'
}

function requestActionFamily(prompt) {
  const text = normalized(prompt)
  if (/\b(?:build|compile|compilar|empacotar|bundle)\b/.test(text)) return 'build'
  if (/\b(?:testes?|testar|suite|smoke)\b/.test(text)) return 'test'
  if (/\b(?:delegar|delegue|subagente|executor|agente em segundo plano)\b/.test(text)) return 'delegation'
  if (/\b(?:git|repo(?:sitorio)?|branch|commit|push|pull|diff)\b/.test(text)) return 'repository'
  if (/\b(?:plugin|instalacao|instalar|atualizar|release|versao)\b/.test(text)) return 'plugin'
  if (/\b(?:arquivo|codigo|manifesto|contrato|schema|script|modulo|m[oó]dulo|artefato)\b/.test(text)) return 'file'
  if (/\b(?:sessao|janela|vscode|vs code)\b/.test(text)) return 'workspace'
  if (/\b(?:servidor|banco de dados|api|url|site|pagina)\b/.test(text)) return 'external-system'
  return 'generic'
}

function commitmentsFor(requestKind) {
  const commitments = [{ id: 'commitment-answer', kind: 'answer-current-request', state: 'open' }]
  if (requestKind !== 'conversation') {
    commitments.push({ id: 'commitment-perform', kind: 'perform-requested-work', state: 'open' })
    commitments.push({ id: 'commitment-verify', kind: 'verify-real-state', state: 'open' })
  }
  return commitments
}

function sessionFor(store, sessionFingerprint, timestamp) {
  let session = store.sessions.find((item) => item.sessionFingerprint === sessionFingerprint)
  if (!session) {
    session = { sessionFingerprint, activeTurnId: null, state: 'active', updatedAt: timestamp }
    store.sessions.push(session)
  }
  session.state = 'active'
  session.updatedAt = timestamp
  return session
}

function activeTurn(store, sessionId) {
  const sessionFingerprint = hash(sessionId || 'session-unknown')
  const session = store.sessions.find((item) => item.sessionFingerprint === sessionFingerprint)
  const turn = session?.activeTurnId
    ? store.turns.find((item) => item.id === session.activeTurnId)
    : null
  return { session, turn, sessionFingerprint }
}

function turnBindingFingerprint(turn) {
  return hash({
    id: turn.id,
    sessionFingerprint: turn.sessionFingerprint,
    requestFingerprint: turn.requestFingerprint,
    openedAt: turn.openedAt
  })
}

function bindingTurnoAtivo(store, sessionId) {
  const { session, turn, sessionFingerprint } = activeTurn(store, sessionId)
  if (
    !session ||
    session.state !== 'active' ||
    !turn ||
    TURN_CLOSED_STATES.has(turn.state)
  ) {
    return { result: 'active-turn-not-found', binding: null }
  }
  return {
    result: 'active',
    binding: {
      sessionFingerprint,
      turnFingerprint: turnBindingFingerprint(turn),
      requestFingerprint: turn.requestFingerprint,
      requestFingerprintAlgorithm: turn.requestFingerprintAlgorithm ?? 'legacy-unverifiable',
      openedAt: turn.openedAt
    }
  }
}

export async function resolverTurnoAtivoAuditoria(casa, sessionId) {
  const store = await lerAuditoriaAutocorrecao(casa)
  return bindingTurnoAtivo(store, sessionId)
}

export function resolverTurnoAtivoAuditoriaSync(casa, sessionId) {
  const path = caminhoDaAuditoriaAutocorrecao(casa)
  let store
  try {
    store = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return { result: 'active-turn-not-found', binding: null }
    throw error
  }
  if (store.schemaVersion > AUDIT_SELF_CORRECTION_SCHEMA_VERSION) {
    throw new Error(`Auditoria v${store.schemaVersion} e mais nova que este plugin.`)
  }
  validateStore(store, path)
  return bindingTurnoAtivo(store, sessionId)
}

function compatibleAuditObject(reference, verification) {
  const referenceTargets = new Set(reference.targetFingerprints ?? [])
  const verificationTargets = verification.targetFingerprints ?? []
  if (referenceTargets.size > 0 && verificationTargets.length > 0) {
    return verificationTargets.some((item) => referenceTargets.has(item))
  }
  return reference.scopeFingerprint !== null &&
    verification.scopeFingerprint !== null &&
    reference.scopeFingerprint === verification.scopeFingerprint
}

export async function resolverVerificacaoDelegacaoAuditoria(casa, {
  sessionFingerprint,
  reportActionId,
  reportEvidenceId,
  verificationActionId,
  verificationEvidenceId
} = {}) {
  const store = await lerAuditoriaAutocorrecao(casa)
  for (const turn of store.turns) {
    if (turn.sessionFingerprint !== sessionFingerprint) continue
    const reportActionIndex = turn.actions.findIndex((item) => item.id === reportActionId)
    const verificationActionIndex = turn.actions.findIndex((item) => item.id === verificationActionId)
    if (reportActionIndex < 0 || verificationActionIndex <= reportActionIndex) continue
    const reportAction = turn.actions[reportActionIndex]
    const verificationAction = turn.actions[verificationActionIndex]
    const reportEvidence = turn.evidence.find((item) =>
      item.id === reportEvidenceId &&
      item.sourceActionId === reportAction.id &&
      item.kind === 'delegation-report'
    )
    const verificationEvidence = turn.evidence.find((item) =>
      item.id === verificationEvidenceId &&
      item.sourceActionId === verificationAction.id &&
      item.kind === 'state-readback'
    )
    const valid =
      reportAction.effect === 'delegation' &&
      reportAction.state === 'reported' &&
      verificationAction.effect === 'verification' &&
      verificationAction.state === 'succeeded' &&
      Boolean(reportEvidence) &&
      Boolean(verificationEvidence) &&
      Date.parse(verificationAction.recordedAt) >= Date.parse(reportAction.recordedAt) &&
      Date.parse(verificationEvidence.recordedAt) >= Date.parse(verificationAction.recordedAt) &&
      compatibleAuditObject(reportAction, verificationAction)
    if (!valid) continue
    return {
      result: 'verified',
      reportAction,
      reportEvidence,
      verificationAction,
      verificationEvidence
    }
  }
  return {
    result: 'unverified-delegation',
    reportAction: null,
    reportEvidence: null,
    verificationAction: null,
    verificationEvidence: null
  }
}

// Retorno delegado de trabalho com prova própria (EN3.1, falhas): no livro auditado da mesma
// sessão, o relato correlacionado do executor e uma verificação real (efeito verification com
// readback do estado) gravada a partir do início desta delegação. A prova é a execução auditada
// pelo hook, não o texto do executor; quem chama escolhe a verificação vinculada ao trabalho.
export async function resolverVerificacaoTrabalhoDelegadoAuditoria(casa, {
  sessionFingerprint,
  reportActionId,
  reportEvidenceId,
  verificationActionId,
  verificationEvidenceId,
  notBefore
} = {}) {
  const store = await lerAuditoriaAutocorrecao(casa)
  const limite = Date.parse(notBefore ?? '')
  let relato = null
  let verificacao = null
  for (const turn of store.turns) {
    if (turn.sessionFingerprint !== sessionFingerprint) continue
    const reportAction = turn.actions.find((item) => item.id === reportActionId)
    const reportEvidence = reportAction && turn.evidence.find((item) =>
      item.id === reportEvidenceId && item.sourceActionId === reportAction.id && item.kind === 'delegation-report')
    if (reportAction?.effect === 'delegation' && reportAction.state === 'reported' && reportEvidence) {
      relato = { reportAction, reportEvidence }
    }
    const verificationAction = turn.actions.find((item) => item.id === verificationActionId)
    const verificationEvidence = verificationAction && turn.evidence.find((item) =>
      item.id === verificationEvidenceId && item.sourceActionId === verificationAction.id && item.kind === 'state-readback')
    if (
      verificationAction?.effect === 'verification' &&
      verificationAction.state === 'succeeded' &&
      verificationEvidence &&
      Number.isFinite(limite) &&
      Date.parse(verificationAction.recordedAt) >= limite &&
      Date.parse(verificationEvidence.recordedAt) >= Date.parse(verificationAction.recordedAt)
    ) {
      verificacao = { verificationAction, verificationEvidence }
    }
  }
  if (!relato || !verificacao) {
    return {
      result: 'unverified-delegated-work',
      reportAction: null,
      reportEvidence: null,
      verificationAction: null,
      verificationEvidence: null
    }
  }
  return { result: 'verified', ...relato, ...verificacao }
}

export async function resolverImplementacaoOperacionalAuditoria(casa, {
  mutationActionId,
  mutationEvidenceId,
  verificationActionId,
  verificationEvidenceId,
  targetFingerprints = [],
  notBefore
} = {}) {
  if (!dateValid(notBefore) || !Array.isArray(targetFingerprints) || !targetFingerprints.every(fingerprintValid)) {
    return { result: 'unverified-implementation', receipt: null }
  }
  const suppliedAuditIds = [
    mutationActionId,
    mutationEvidenceId,
    verificationActionId,
    verificationEvidenceId
  ].filter((item) => item !== undefined && item !== null)
  if (
    (suppliedAuditIds.length > 0 && suppliedAuditIds.length !== 4) ||
    (suppliedAuditIds.length === 4 && suppliedAuditIds.some((item) => typeof item !== 'string' || !item))
  ) {
    return { result: 'unverified-implementation', receipt: null }
  }
  const expectedTargets = new Set(targetFingerprints)
  const store = await lerAuditoriaAutocorrecao(casa)
  for (const turn of store.turns) {
    const explicitIds = suppliedAuditIds.length === 4 && suppliedAuditIds.every((item) =>
      typeof item === 'string' && item.length > 0
    )
    const mutationIndexes = explicitIds
      ? [turn.actions.findIndex((item) => item.id === mutationActionId)]
      : turn.actions.map((_, index) => index).filter((index) => turn.actions[index].effect === 'mutation')
    for (const mutationIndex of mutationIndexes) {
      if (mutationIndex < 0) continue
      const verificationIndexes = explicitIds
        ? [turn.actions.findIndex((item) => item.id === verificationActionId)]
        : turn.actions
            .map((_, index) => index)
            .filter((index) => index > mutationIndex && turn.actions[index].effect === 'verification')
      for (const verificationIndex of verificationIndexes) {
        if (verificationIndex <= mutationIndex) continue
        const mutation = turn.actions[mutationIndex]
        const verification = turn.actions[verificationIndex]
        const mutationEvidence = turn.evidence.find((item) =>
          (!explicitIds || item.id === mutationEvidenceId) &&
          item.sourceActionId === mutation.id &&
          item.kind === 'mutation-result'
        )
        const verificationEvidence = turn.evidence.find((item) =>
          (!explicitIds || item.id === verificationEvidenceId) &&
          item.sourceActionId === verification.id &&
          item.kind === 'state-readback'
        )
        const targetFingerprint = mutation.targetFingerprints.find((item) =>
          expectedTargets.has(item) && verification.targetFingerprints.includes(item)
        )
        const valid =
          mutation.effect === 'mutation' &&
          mutation.state === 'succeeded' &&
          verification.effect === 'verification' &&
          verification.state === 'succeeded' &&
          Boolean(mutationEvidence) &&
          Boolean(verificationEvidence) &&
          Boolean(targetFingerprint) &&
          Date.parse(mutation.recordedAt) > Date.parse(notBefore) &&
          Date.parse(mutationEvidence.recordedAt) >= Date.parse(mutation.recordedAt) &&
          Date.parse(verification.recordedAt) > Date.parse(mutation.recordedAt) &&
          Date.parse(verificationEvidence.recordedAt) >= Date.parse(verification.recordedAt) &&
          compatibleAuditObject(mutation, verification)
        if (!valid) continue
        return {
          result: 'verified',
          receipt: {
            sessionFingerprint: turn.sessionFingerprint,
            mutationActionId: mutation.id,
            mutationEvidenceId: mutationEvidence.id,
            mutationActionFingerprint: mutation.toolUseFingerprint,
            mutationEvidenceFingerprint: mutationEvidence.fingerprint,
            verificationActionId: verification.id,
            verificationEvidenceId: verificationEvidence.id,
            verificationActionFingerprint: verification.toolUseFingerprint,
            verificationEvidenceFingerprint: verificationEvidence.fingerprint,
            targetFingerprint,
            verifiedAt: verificationEvidence.recordedAt
          }
        }
      }
    }
  }
  return { result: 'unverified-implementation', receipt: null }
}

export async function resolverImplementacaoDelegadaAuditoria(casa, {
  sessionFingerprint,
  reportActionId,
  reportEvidenceId,
  mutationActionId,
  mutationEvidenceId,
  verificationActionId,
  verificationEvidenceId,
  targetFingerprints = [],
  notBefore
} = {}) {
  const implementation = await resolverImplementacaoOperacionalAuditoria(casa, {
    mutationActionId,
    mutationEvidenceId,
    verificationActionId,
    verificationEvidenceId,
    targetFingerprints,
    notBefore
  })
  if (
    implementation.result !== 'verified' ||
    implementation.receipt?.sessionFingerprint !== sessionFingerprint
  ) return { result: 'unverified-delegated-implementation', auditProof: null }

  const store = await lerAuditoriaAutocorrecao(casa)
  const turn = store.turns.find((item) => item.sessionFingerprint === sessionFingerprint &&
    item.actions.some((action) => action.id === mutationActionId) &&
    item.actions.some((action) => action.id === verificationActionId))
  if (!turn) return { result: 'unverified-delegated-implementation', auditProof: null }
  const reportAction = turn.actions.find((item) => item.id === reportActionId)
  const reportEvidence = turn.evidence.find((item) =>
    item.id === reportEvidenceId &&
    item.sourceActionId === reportActionId &&
    item.kind === 'delegation-report'
  )
  const verificationAction = turn.actions.find((item) => item.id === verificationActionId)
  const verificationEvidence = turn.evidence.find((item) =>
    item.id === verificationEvidenceId &&
    item.sourceActionId === verificationActionId &&
    item.kind === 'state-readback'
  )
  if (
    reportAction?.effect !== 'delegation' ||
    reportAction.state !== 'reported' ||
    !reportEvidence ||
    verificationAction?.effect !== 'verification' ||
    verificationAction.state !== 'succeeded' ||
    !verificationEvidence
  ) return { result: 'unverified-delegated-implementation', auditProof: null }
  return {
    result: 'verified',
    auditProof: {
      result: 'verified',
      reportAction,
      reportEvidence,
      verificationAction,
      verificationEvidence,
      implementationReceipt: implementation.receipt
    }
  }
}

function terminalStateForFinding(turn, finding, policy) {
  if (turn.requestFingerprintAlgorithm !== OBJECTIVE_FINGERPRINT_ALGORITHM) {
    return 'historical-unverifiable'
  }
  const configured = policy.recovery.historicalFindingPolicy[finding.code]
  return TERMINAL_RECOVERY_STATES.includes(configured)
    ? configured
    : 'historical-unverifiable'
}

function aggregateTerminalRecoveryState(states) {
  if (states.includes('owner-reconfirmation-required')) return 'owner-reconfirmation-required'
  if (states.includes('historical-unverifiable')) return 'historical-unverifiable'
  return 'superseded'
}

function terminalizeHistoricalTurn(turn, policy, timestamp) {
  const terminalized = []
  for (const finding of findingsInRecovery(turn)) {
    const state = terminalStateForFinding(turn, finding, policy)
    finding.state = state
    finding.updatedAt = timestamp
    terminalized.push({ finding, state })
    const correction = turn.corrections.find((item) => item.findingFingerprint === finding.fingerprint)
    if (correction) {
      correction.state = state
      correction.updatedAt = timestamp
    }
  }
  if (terminalized.length === 0) return terminalized

  const recovery = ensureTurnRecovery(turn, timestamp)
  recovery.state = aggregateTerminalRecoveryState(terminalized.map((item) => item.state))
  recovery.claimedAt = null
  recovery.claimedByTurnId = null
  recovery.claimedBySessionFingerprint = null
  recovery.terminalReason = `historical-reconciliation:${recovery.state}`
  recovery.updatedAt = timestamp
  turn.state = 'blocked'
  turn.closedAt = timestamp
  turn.updatedAt = timestamp
  for (const commitment of turn.commitments) {
    if (commitment.state === 'open') commitment.state = 'blocked'
  }
  return terminalized
}

function supersedeRecoveredTurn(turn, resolvedByTurn, timestamp) {
  for (const finding of turn.findings) {
    if (finding.state === 'corrected') continue
    finding.state = 'superseded'
    finding.updatedAt = timestamp
    const correction = turn.corrections.find((item) => item.findingFingerprint === finding.fingerprint)
    if (correction) {
      correction.state = 'superseded'
      correction.updatedAt = timestamp
    }
  }
  const recovery = ensureTurnRecovery(turn, timestamp)
  recovery.state = 'superseded'
  recovery.claimedAt ??= timestamp
  recovery.claimedByTurnId = resolvedByTurn.id
  recovery.claimedBySessionFingerprint = resolvedByTurn.sessionFingerprint
  recovery.terminalReason = 'verified-current-request-supersedes-historical-turn'
  recovery.updatedAt = timestamp
  turn.state = 'blocked'
  turn.closedAt = timestamp
  turn.updatedAt = timestamp
  for (const commitment of turn.commitments) {
    if (commitment.state === 'open') commitment.state = 'blocked'
  }
}

function supersedeClaimsResolvedBy(store, turn, timestamp) {
  const superseded = []
  for (const candidate of store.turns) {
    if (candidate.id === turn.id || candidate.recovery?.state !== 'claimed') continue
    if (candidate.recovery.claimedByTurnId !== turn.id) continue
    supersedeRecoveredTurn(candidate, turn, timestamp)
    superseded.push(candidate.id)
  }
  return superseded
}

function recoveryStateAfterReleasedClaim(turn) {
  const states = turn.findings.map((item) => item.state)
  if (states.includes('owner-reconfirmation-required')) return 'owner-reconfirmation-required'
  if (states.includes('historical-unverifiable')) return 'historical-unverifiable'
  if (states.some((item) => item === 'open' || item === 'unresolved')) return 'queued'
  return 'superseded'
}

function releaseClaimsOwnedBy(store, turnId, timestamp) {
  const released = []
  for (const candidate of store.turns) {
    if (candidate.recovery?.state !== 'claimed' || candidate.recovery.claimedByTurnId !== turnId) continue
    candidate.recovery.state = recoveryStateAfterReleasedClaim(candidate)
    candidate.recovery.claimedAt = null
    candidate.recovery.claimedByTurnId = null
    candidate.recovery.claimedBySessionFingerprint = null
    candidate.recovery.terminalReason = candidate.recovery.state === 'queued'
      ? null
      : `historical-reconciliation:${candidate.recovery.state}`
    candidate.recovery.updatedAt = timestamp
    released.push(candidate.id)
  }
  return released
}

function claimMatchingRecoveryTurns(store, currentTurn, timestamp) {
  const claimed = []
  for (const candidate of store.turns) {
    if (candidate.id === currentTurn.id || candidate.requestFingerprint !== currentTurn.requestFingerprint) continue
    if (candidate.requestFingerprintAlgorithm !== OBJECTIVE_FINGERPRINT_ALGORITHM) continue
    if (!candidate.recovery || candidate.recovery.state === 'superseded') continue
    if (candidate.recovery.state === 'claimed') continue
    candidate.recovery.state = 'claimed'
    candidate.recovery.claimAttempts += 1
    candidate.recovery.claimedAt = timestamp
    candidate.recovery.claimedByTurnId = currentTurn.id
    candidate.recovery.claimedBySessionFingerprint = currentTurn.sessionFingerprint
    candidate.recovery.terminalReason = null
    candidate.recovery.updatedAt = timestamp
    claimed.push({ turnId: candidate.id, claimAttempt: candidate.recovery.claimAttempts })
  }
  return claimed
}

function recoveryContext(claimed) {
  if (claimed.length === 0) return null
  return [
    `RETOMADA DURAVEL INTERNA: o pedido atual reautoriza ${claimed.length} turno(s) historico(s) com o mesmo objetivo.`,
    'O Omni deve cumprir o pedido no turno atual e produzir readback novo; este bloco nunca vira ordem ou checklist para o proprietario.',
    'Fingerprints historicos nunca autorizam reexecutar uma acao nem servem como evidencia.',
    'Somente a verificacao do turno atual podera superseder as pendencias historicas reivindicadas.'
  ].join(' ')
}

export async function reconciliarTurnosPendentesAuditoria(casa, input = {}, { at } = {}) {
  const timestamp = now(at)
  return change(casa, (store, policy) => {
    if (input?.session_id) {
      sessionFor(store, hash(input.session_id), timestamp)
    }
    const activeTurnIds = new Set(store.sessions
      .filter((item) => item.state === 'active' && item.activeTurnId)
      .map((item) => item.activeTurnId))
    const summary = {
      terminalized: 0,
      ownerReconfirmationRequired: 0,
      historicalUnverifiable: 0,
      superseded: 0,
      staleClaimsReleased: 0,
      activeSkipped: 0
    }

    for (const turn of store.turns) {
      if (!turn.recovery || turn.recovery.state !== 'claimed') continue
      const claimer = store.turns.find((item) => item.id === turn.recovery.claimedByTurnId)
      if (claimer?.state === 'verified') {
        supersedeRecoveredTurn(turn, claimer, timestamp)
        summary.superseded += 1
      } else if (!claimer || !activeTurnIds.has(claimer.id)) {
        const released = releaseClaimsOwnedBy(store, turn.recovery.claimedByTurnId, timestamp)
        summary.staleClaimsReleased += released.length
      }
    }

    for (const turn of store.turns) {
      if (activeTurnIds.has(turn.id)) {
        if (findingsInRecovery(turn).length > 0) summary.activeSkipped += 1
        continue
      }
      if (turn.recovery?.state === 'claimed' || turn.recovery?.state === 'superseded') continue
      if (findingsInRecovery(turn).length === 0) continue
      const terminalized = terminalizeHistoricalTurn(turn, policy, timestamp)
      summary.terminalized += terminalized.length
      for (const item of terminalized) {
        if (item.state === 'owner-reconfirmation-required') summary.ownerReconfirmationRequired += 1
        if (item.state === 'historical-unverifiable') summary.historicalUnverifiable += 1
        if (item.state === 'superseded') summary.superseded += 1
      }
    }
    return {
      result: summary.terminalized > 0 || summary.staleClaimsReleased > 0 || summary.superseded > 0
        ? 'reconciled'
        : 'unchanged',
      summary
    }
  })
}

function preserveTurnForRecovery(turn, policy, timestamp) {
  const fingerprint = hash(`${turn.id}:turn-interrupted-recovery:${turn.requestFingerprint}`)
  let finding = turn.findings.find((item) => item.fingerprint === fingerprint) ??
    turn.findings.find((item) =>
      item.code === 'turn-interrupted-recovery' && ['open', 'unresolved'].includes(item.state)
    ) ??
    turn.findings.find((item) => item.code === 'turn-interrupted-recovery')
  // EN5.15 (Q7): turno interrompido é estado de retomada, não falha: aviso, sem classe de falha (84) nem
  // degrau (81). O registro antigo com severidade error continua válido e não é regravado.
  if (!finding) {
    finding = {
      id: `audit-finding-${randomUUID()}`,
      code: 'turn-interrupted-recovery',
      severity: SEVERIDADE_RETOMADA,
      ...classeDoAchado('turn-interrupted-recovery'),
      fingerprint,
      state: 'open',
      detectedAt: timestamp,
      updatedAt: timestamp
    }
    turn.findings.push(finding)
  } else {
    finding.state = 'open'
    finding.updatedAt = timestamp
  }

  let correction = turn.corrections.find((item) => item.findingFingerprint === fingerprint)
  if (!correction) {
    correction = {
      id: `audit-correction-${randomUUID()}`,
      findingFingerprint: fingerprint,
      kind: 'execute-request',
      state: 'requested',
      mode: 'repair-directive',
      rollback: 'ledger-only',
      attempts: 1,
      createdAt: timestamp,
      updatedAt: timestamp
    }
    turn.corrections.push(correction)
  } else {
    correction.state = 'requested'
    correction.updatedAt = timestamp
  }

  turn.findings = turn.findings.slice(-policy.retention.findingsPerTurn)
  turn.corrections = turn.corrections.slice(-policy.retention.correctionsPerTurn)
  turn.state = 'repairing'
  turn.closedAt = null
  turn.updatedAt = timestamp
  const recovery = ensureTurnRecovery(turn, timestamp)
  recovery.state = 'queued'
  recovery.claimedAt = null
  recovery.claimedByTurnId = null
  recovery.claimedBySessionFingerprint = null
  recovery.terminalReason = null
  recovery.updatedAt = timestamp
  for (const commitment of turn.commitments.filter((item) => item.state === 'blocked')) commitment.state = 'open'
}

export async function abrirTurnoAuditoria(casa, input, { at } = {}) {
  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) return { result: 'ignored', turn: null, context: null }
  const timestamp = now(at)
  return change(casa, (store, policy) => {
    const sessionFingerprint = hash(input?.session_id || 'session-unknown')
    const session = sessionFor(store, sessionFingerprint, timestamp)
    const previous = session.activeTurnId
      ? store.turns.find((item) => item.id === session.activeTurnId)
      : null
    if (previous && !TURN_CLOSED_STATES.has(previous.state)) {
      preserveTurnForRecovery(previous, policy, timestamp)
      releaseClaimsOwnedBy(store, previous.id, timestamp)
    }
    const requestKind = classifyRequest(prompt)
    const turn = {
      id: `audit-turn-${randomUUID()}`,
      sessionFingerprint,
      requestFingerprint: fingerprintObjetivo(prompt),
      requestFingerprintAlgorithm: OBJECTIVE_FINGERPRINT_ALGORITHM,
      requestTargetFingerprints: requestTargetFingerprints(prompt, input?.cwd),
      requestCriterionFingerprints: testesNomeados(prompt, input?.cwd),
      requestActionFamily: requestActionFamily(prompt),
      requestKind,
      requestLength: prompt.length,
      commitments: commitmentsFor(requestKind),
      actions: [],
      evidence: [],
      findings: [],
      corrections: [],
      state: 'open',
      stopAttempts: 0,
      stopBlocksIssued: 0,
      stopAdvicesIssued: 0,
      openedAt: timestamp,
      updatedAt: timestamp,
      closedAt: null
    }
    store.turns.push(turn)
    session.activeTurnId = turn.id
    const claimed = claimMatchingRecoveryTurns(store, turn, timestamp)
    const resumedContext = recoveryContext(claimed)
    return {
      result: 'opened',
      turn,
      recovery: { claimed },
      context: [contextoAuditoriaObrigatoria(turn), resumedContext].filter(Boolean).join(' ')
    }
  })
}

function commandFrom(input) {
  if (typeof input?.tool_input === 'string') return input.tool_input
  if (!input?.tool_input || typeof input.tool_input !== 'object') return ''
  for (const field of ['command', 'cmd', 'script', 'code']) {
    if (typeof input.tool_input[field] === 'string') return input.tool_input[field]
  }
  return ''
}

// EN5.15 (Q9; 81, 88): o critério declarado antes, no mínimo que o plano pede, é o arquivo de teste que o
// pedido nomeia (x.test.mjs, x.spec.ts, test_x.py, x_test.go). Grava-se só a impressão do caminho, nunca o
// texto; o mesmo vale para o teste que o comando roda. EN5.15 r3: a impressão é do caminho completo (resolvido
// contra o cwd quando há), não do nome do arquivo: o mesmo nome em pastas distintas não se confunde.
const ARQUIVO_DE_TESTE = /^(?:test_[\w.-]+\.py|[\w-][\w.-]*\.(?:test|spec)\.[a-z0-9]{1,8}|[\w-][\w.-]*_test\.[a-z0-9]{1,8})$/i

function impressaoDoCaminho(bruto, cwd) {
  let caminho = String(bruto ?? '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  if (!caminho) return null
  if (typeof cwd === 'string' && cwd.trim() && !isAbsolute(caminho)) caminho = resolve(cwd, caminho)
  else caminho = caminho.split('/').filter((parte) => parte !== '.').join('/')
  return hash(`test-file:${normalized(caminho.replace(/\\/g, '/'))}`)
}

function testesNomeados(texto, cwd) {
  const caminhos = new Set()
  for (const bruto of String(texto ?? '').split(/[\s`"'<>,;()[\]{}|&]+/)) {
    const caminho = bruto.split('::')[0].replace(/[.:!?]+$/, '')
    const nome = caminho.replace(/\\/g, '/').split('/').pop()
    if (nome && ARQUIVO_DE_TESTE.test(nome)) caminhos.add(impressaoDoCaminho(caminho, cwd))
  }
  return [...caminhos].sort()
}

// Caminho completo do arquivo que a edição local tocou, na mesma impressão do teste: liga o teste ao alvo.
function arquivoEditado(input) {
  const toolInput = input?.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}
  const bruto = [toolInput.file_path, toolInput.notebook_path, toolInput.path].find((valor) => typeof valor === 'string' && valor.trim())
  return bruto ? impressaoDoCaminho(bruto, input?.cwd ?? toolInput.cwd) : null
}

function commandTokens(command) {
  return [...String(command ?? '').matchAll(/"([^"]*)"|'([^']*)'|([^\s]+)/g)]
    .map((match) => match[1] ?? match[2] ?? match[3])
    .map((value) => value.replace(/^[;&|()]+|[;&|()]+$/g, ''))
    .filter(Boolean)
}

function commandTargetValues(command) {
  const tokens = commandTokens(command)
  const values = [...(analisarComandoGit(command)?.targets ?? [])]
  const add = (value) => {
    const cleaned = String(value ?? '').trim().replace(/^['"]|['"]$/g, '')
    if (cleaned && !cleaned.startsWith('-')) values.push(cleaned)
  }
  const directCommands = new Set([
    'set-content', 'add-content', 'get-content', 'test-path',
    'remove-item', 'new-item', 'touch', 'mkdir', 'rm', 'del'
  ])
  for (let index = 0; index < tokens.length; index += 1) {
    const name = normalized(tokens[index]).replace(/\.exe$/, '')
    if (!directCommands.has(name)) continue
    let candidate = tokens[index + 1]
    if (/^-(?:literalpath|path)$/i.test(candidate ?? '')) candidate = tokens[index + 2]
    add(candidate)
  }

  const sedIndex = tokens.findIndex((token) => normalized(token).replace(/\.exe$/, '') === 'sed')
  if (sedIndex >= 0) {
    const inPlaceIndex = tokens.findIndex((token, index) =>
      index > sedIndex && /^-[a-z]*i[a-z]*$/i.test(token)
    )
    if (inPlaceIndex >= 0) {
      const positional = tokens.slice(inPlaceIndex + 1).filter((token) => !token.startsWith('-'))
      // O primeiro posicional e a expressao sed; os seguintes sao os alvos alterados.
      for (const target of positional.slice(1)) add(target)
    }
  }

  const interpreterIndex = tokens.findIndex((token) =>
    /^(?:node|python|python\d*(?:\.\d+)?|py)(?:\.exe)?$/i.test(token)
  )
  if (interpreterIndex >= 0) {
    const script = tokens.slice(interpreterIndex + 1).find((token) =>
      !token.startsWith('-') && /(?:[\\/]|\.(?:mjs|cjs|js|py|ts))$/i.test(token)
    )
    add(script)
  }

  const separator = tokens.findIndex((token, index) => token === '--' &&
    tokens.slice(0, index).some((part) => normalized(part) === 'git'))
  if (separator >= 0) for (const target of tokens.slice(separator + 1)) add(target)

  for (const match of String(command ?? '').matchAll(/(?:^|\s)(?:>>?|2>>?)\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g)) {
    add(match[1] ?? match[2] ?? match[3])
  }
  return [...new Set(values)]
}

function targetVariants(value, cwd) {
  const raw = String(value ?? '').trim().replace(/^[`'"<]|[`'">.,;:!?)]$/g, '')
  if (!raw) return []
  const portable = raw.replace(/\\/g, '/')
  const name = basename(portable)
  const extension = extname(name)
  const stem = extension ? name.slice(0, -extension.length) : name
  // Preserve both native and portable spelling. Other trusted modules may bind
  // an absolute Windows target with backslashes, while prompts and commands
  // generally use forward slashes.
  const variants = [raw, portable, name, stem]
  if (cwd && (isAbsolute(raw) || /[\\/]/.test(raw))) {
    variants.push(resolve(cwd, raw).replace(/\\/g, '/'))
  }
  return [...new Set(variants.map(normalized).filter((item) => item.length >= 2))]
}

function requestTargetValues(prompt) {
  const text = String(prompt ?? '')
  const values = []
  const add = (value) => {
    const cleaned = String(value ?? '').trim()
    if (cleaned) values.push(cleaned)
  }
  for (const match of text.matchAll(/`([^`]+)`|"([^"]+)"|'([^']+)'/g)) {
    const value = match[1] ?? match[2] ?? match[3]
    if (/[\\/]/.test(value) || /\.[a-z0-9]{1,12}$/i.test(value)) add(value)
  }
  for (const match of text.matchAll(/\b(?:[a-z]:[\\/][^\r\n,;]+|[\w.-]+(?:[\\/][\w .-]+)+|[\w.-]+\.[a-z0-9]{1,12})\b/gi)) {
    add(match[0])
  }
  for (const match of text.matchAll(/\b(?:arquivo|manifesto|contrato|schema|script|teste|modulo|m[oó]dulo)\s+(?:do|da|de|o|a)?\s*([\w.-]{2,80})\b/gi)) {
    const value = normalized(match[1])
    if (!['agora', 'atual', 'quebrado', 'quebrada', 'novo', 'nova', 'certo', 'correto', 'com', 'sem', 'que', 'para', 'por', 'resultado'].includes(value)) add(match[1])
  }
  for (const match of text.matchAll(/\b(manifesto|contrato|schema)\b/gi)) add(match[1])
  return [...new Set(values)]
}

function requestTargetFingerprints(prompt, cwd) {
  return [...new Set(requestTargetValues(prompt)
    .flatMap((value) => targetVariants(value, cwd))
    .map(hash))].sort()
}

function commandIsScopeVerification(command) {
  const git = analisarComandoGit(command)
  if (git) return git.effect === 'verification'
  const value = normalized(command)
  if (/\bgit(?:\.exe)?\b/.test(value)) return false
  return /\b(git status|git diff|npm(?:\.cmd)? test|npm(?:\.cmd)? run check|node --test|node --check|pytest|python(?:\.exe)? -m (?:pytest|unittest)|get-childitem|select-string|rg|grep|findstr)\b/.test(value)
}

function semanticBindingFrom(input) {
  const match = commandFrom(input).match(/\bomni-(?:failure|shortcut)-binding\s*:\s*([a-f0-9]{64})\b/i)
  return match ? match[1].toLowerCase() : null
}

function requestBindingFrom(input, requestFingerprint) {
  const match = commandFrom(input).match(/\bomni-request-binding\s*:\s*([a-f0-9]{64})\b/i)
  if (!match || match[1].toLowerCase() !== requestFingerprint) return null
  return match[1].toLowerCase()
}

function classifyEffect(input) {
  const tool = normalized(input?.tool_name)
  if (['read', 'grep', 'glob', 'websearch', 'webfetch', 'listagents', 'taskoutput', 'viewimage'].includes(tool)) {
    return 'verification'
  }
  if (['write', 'edit', 'notebookedit', 'applypatch'].includes(tool)) return 'mutation'
  if (['agent', 'task', 'sendmessage'].includes(tool)) return 'delegation'
  const git = analisarComandoGit(commandFrom(input))
  if (git) return git.effect
  const command = normalized(commandFrom(input))
  if (command) {
    const explicitInterpreterVerification =
      /\bnode(?:\.exe)?\s+(?:--test|--check|--version|-v)\b/.test(command) ||
      /\bpython(?:\.exe|\d+(?:\.\d+)?)?\s+(?:--version|-v|-m\s+(?:pytest|unittest))\b/.test(command)
    const interpreterMutation =
      (/\bnode(?:\.exe)?\b/.test(command) || /\bpython(?:\.exe|\d+(?:\.\d+)?)?\b/.test(command)) &&
      !explicitInterpreterVerification &&
      !/\bnode(?:\.exe)?\s+(?:--eval|-e)\s/.test(command)
    // Unknown inline code is execution, never positive proof of a write/read.
    const inlineWrite = /\b(?:writefile(?:sync)?|appendfile(?:sync)?|unlink(?:sync)?|rm(?:sync)?|rename(?:sync)?|mkdir(?:sync)?|copyfile(?:sync)?|truncate(?:sync)?|chmod(?:sync)?|createwritestream)\s*\(/.test(command)
    const inPlaceSed = /\bsed(?:\.exe)?\b[^\r\n;&|]*\s-[a-z]*i[a-z]*\b/.test(command)
  const gitApply = /\bgit\s+apply\b/.test(command)
    const npmGenerator = /\bnpm(?:\.cmd)?\s+(?:run\s+)?(?:generate|gen|build|compile|bundle|scaffold|migrate|format|fix|write|update)(?:[:\w.-]*)?\b/.test(command)
    const remoteMutation =
      /\bcurl\b.*\s(?:-x|--request)\s*(?:post|put|patch|delete)\b/.test(command) ||
      /\binvoke-restmethod\b.*\b-method\s+(?:post|put|patch|delete)\b/.test(command)
    if (
      interpreterMutation ||
      inlineWrite ||
      inPlaceSed ||
      gitApply ||
      npmGenerator ||
      remoteMutation ||
      /\b(rm|del|remove-item|move-item|copy-item|rename-item|new-item|set-content|add-content|mkdir|touch|git push|git commit|git clone|git checkout|git restore|git reset|git merge|git rebase|git cherry-pick|npm publish|npm install|drop|delete|update|insert|create|alter)\b/.test(command) ||
      /(^|\s)(?:>|>>)(\s|$)/.test(command)
    ) {
      return 'mutation'
    }
    if (/\bnode(?:\.exe)?\s+(?:--eval|-e)\s/.test(command)) return 'execution'
    // Shell chains, dynamic wrappers and malformed Git commands cannot prove a read.
    if (/\bgit(?:\.exe)?\b/.test(command)) return 'execution'
    if (/\b(git status|git diff|git log|git show|git rev-parse|npm(?:\.cmd)? test|npm(?:\.cmd)? run check|node --(?:test|check|version)|node -v|python(?:\.exe|\d+(?:\.\d+)?)? (?:--version|-v|-m (?:pytest|unittest))|pytest|test-path|get-content|get-childitem|select-string|rg|grep|findstr|curl)\b/.test(command)) {
      return 'verification'
    }
  }
  return 'execution'
}

function actionFamily(input, effect) {
  const tool = normalized(input?.tool_name)
  if (['read', 'grep', 'glob', 'write', 'edit', 'notebookedit', 'applypatch'].includes(tool)) return 'file'
  if (['agent', 'task', 'sendmessage'].includes(tool)) return 'delegation'
  if (['websearch', 'webfetch'].includes(tool)) return 'external-system'
  if (analisarComandoGit(commandFrom(input))) return 'repository'
  const command = normalized(commandFrom(input))
  if (/\b(?:npm(?:\.cmd)?|pnpm|yarn)\s+(?:run\s+)?(?:build|compile|bundle)\b/.test(command)) return 'build'
  if (/\b(?:npm(?:\.cmd)?\s+(?:run\s+)?(?:test|check|lint)|pnpm\s+(?:test|check|lint)|yarn\s+(?:test|check|lint)|node(?:\.exe)?\s+--(?:test|check)|pytest|python(?:\.exe)?\s+-m\s+(?:pytest|unittest))\b/.test(command)) return 'test'
  if (/\bgit\s+(?:status|diff|log|show|rev-parse|apply|commit|push|pull|merge|rebase|checkout|restore|reset)\b/.test(command)) return 'repository'
  if (/\b(?:claude(?:\.exe)?\s+plugin|plugin\s+(?:list|update|validate)|npm(?:\.cmd)?\s+(?:pack|publish))\b/.test(command)) return 'plugin'
  if (/\b(?:code|code-insiders|cursor|windsurf)(?:\.exe)?\b/.test(command)) return 'workspace'
  if (/\b(?:curl|invoke-restmethod|invoke-webrequest)\b/.test(command)) return 'external-system'
  return effect === 'delegation' ? 'delegation' : 'generic'
}

function bindingFor(input) {
  const toolInput = input?.tool_input && typeof input.tool_input === 'object'
    ? input.tool_input
    : {}
  const command = commandFrom(input)
  const rawTargets = [
    input?.agent_transcript_path,
    toolInput.file_path,
    toolInput.path,
    toolInput.notebook_path,
    toolInput.directory,
    ...(Array.isArray(toolInput.paths) ? toolInput.paths : []),
    ...(Array.isArray(toolInput.files) ? toolInput.files : []),
    ...(Array.isArray(toolInput.targets) ? toolInput.targets : []),
    ...commandTargetValues(command)
  ]
  const cwd = input?.cwd ?? toolInput.cwd
  const targetFingerprints = [...new Set(rawTargets
    .filter((value) => typeof value === 'string' && value.trim())
    .flatMap((value) => targetVariants(value, cwd))
    .map(hash))]
    .sort()
  const scope = cwd
  return {
    scopeFingerprint: typeof scope === 'string' && scope.trim() ? hash(normalized(scope)) : null,
    targetFingerprints,
    bindingMode: targetFingerprints.length > 0
      ? 'target'
      : commandIsScopeVerification(command) ? 'scope' : 'none'
  }
}

function verificaMesmoObjeto(reference, verification) {
  if (reference.targetFingerprints.length > 0) {
    const expected = new Set(reference.targetFingerprints)
    return verification.targetFingerprints.some((item) => expected.has(item))
  }
  return reference.scopeFingerprint !== null &&
    verification.scopeFingerprint !== null &&
    reference.scopeFingerprint === verification.scopeFingerprint &&
    verification.bindingMode === 'scope'
}

function upsertEvidence(turn, action, kind, timestamp, policy) {
  const fingerprint = hash(`${action.toolUseFingerprint}:${kind}:${action.state}`)
  const existing = turn.evidence.find((item) => item.fingerprint === fingerprint)
  if (existing) return existing
  const evidence = {
    id: `audit-evidence-${randomUUID()}`,
    sourceActionId: action.id,
    kind,
    fingerprint,
    recordedAt: timestamp
  }
  turn.evidence.push(evidence)
  turn.evidence = turn.evidence.slice(-policy.retention.evidencePerTurn)
  return evidence
}

function recordAction(turn, input, policy, timestamp, override = {}) {
  const effect = override.effect ?? classifyEffect(input)
  const toolName = safeToolName(override.toolName ?? input?.tool_name)
  const sourceId = override.sourceId ?? input?.tool_use_id ?? `${toolName}:${timestamp}`
  const toolUseFingerprint = hash(sourceId)
  const strategyFingerprint = hash({ toolName, effect, input: input?.tool_input ?? null })
  const binding = override.binding ?? bindingFor(input)
  const family = override.actionFamily ?? actionFamily(input, effect)
  const observedTests = family === 'test' ? testesNomeados(commandFrom(input), input?.cwd ?? input?.tool_input?.cwd) : []
  const editedPath = effect === 'mutation' && EDICAO_LOCAL.has(normalized(toolName)) ? arquivoEditado(input) : null
  let action = turn.actions.find((item) => item.toolUseFingerprint === toolUseFingerprint)
  const state = override.state ?? (input?.hook_event_name === 'PostToolUseFailure' ? 'failed' : 'succeeded')
  if (!action) {
    action = {
      id: `audit-action-${randomUUID()}`,
      toolUseFingerprint,
      strategyFingerprint,
      semanticBindingFingerprint: semanticBindingFrom(input),
      requestBindingFingerprint: override.requestBindingFingerprint ?? requestBindingFrom(input, turn.requestFingerprint),
      actionFamily: family,
      scopeFingerprint: binding.scopeFingerprint,
      targetFingerprints: binding.targetFingerprints,
      bindingMode: binding.bindingMode,
      ...(observedTests.length > 0 ? { observedTestFingerprints: observedTests } : {}),
      ...(editedPath ? { editedPathFingerprint: editedPath } : {}),
      toolName,
      effect,
      state,
      recordedAt: timestamp
    }
    turn.actions.push(action)
  } else {
    action.state = state
    action.semanticBindingFingerprint = semanticBindingFrom(input)
    action.requestBindingFingerprint = override.requestBindingFingerprint ?? requestBindingFrom(input, turn.requestFingerprint)
    action.actionFamily = family
    if (observedTests.length > 0) action.observedTestFingerprints = observedTests
    if (editedPath) action.editedPathFingerprint = editedPath
    action.scopeFingerprint = binding.scopeFingerprint
    action.bindingMode = binding.bindingMode
    if (binding.targetFingerprints.length > 0) action.targetFingerprints = binding.targetFingerprints
    action.recordedAt = timestamp
    if (state === 'reported') {
      turn.actions = turn.actions.filter((item) => item !== action)
      turn.actions.push(action)
    }
  }
  turn.actions = turn.actions.slice(-policy.retention.actionsPerTurn)
  if (state === 'succeeded') {
    const kind = effect === 'verification'
      ? 'state-readback'
      : effect === 'mutation'
        ? 'mutation-result'
        : effect === 'delegation'
          ? 'delegation-report'
          : 'execution-result'
    upsertEvidence(turn, action, kind, timestamp, policy)
  }
  return action
}

export async function registrarAcaoAuditoria(casa, input, { at } = {}) {
  const timestamp = now(at)
  const root = fileURLToPath(new URL('../', import.meta.url))
  const command = commandFrom(input).trim()
  const diagnostic = command.match(/^powershell(?:\.exe)?\s+-NoProfile\s+-ExecutionPolicy\s+Bypass\s+-File\s+(?:"([^"\r\n;&|<>`$]+)"|'([^'\r\n;&|<>`$]+)'|([^\s;&|<>`$]+))\s+diagnostico(?:\s+--sessao\s+[a-z0-9_-]+)?\s*$/i)
  const operator = diagnostic?.slice(1).find(Boolean)
  const canonical = operator && isAbsolute(operator) &&
    resolve(operator).toLowerCase() === resolve(root, 'scripts', 'omni.ps1').toLowerCase()
  const verifiedDiagnostic = canonical && (await verificarIntegridadeRelease(root)).status === 'verified'
  return change(casa, (store, policy) => {
    const { turn } = activeTurn(store, input?.session_id)
    if (!turn || TURN_CLOSED_STATES.has(turn.state)) return { result: 'ignored', action: null }
    const action = recordAction(turn, input, policy, timestamp, verifiedDiagnostic ? { effect: 'verification' } : {})
    turn.state = 'executing'
    turn.updatedAt = timestamp
    const evidence = turn.evidence.find((item) => item.sourceActionId === action.id) ?? null
    return { result: action.state, action, evidence }
  })
}

export async function registrarDelegacaoAuditoria(casa, input, state, { at } = {}) {
  const timestamp = now(at)
  return change(casa, (store, policy) => {
    const { turn } = activeTurn(store, input?.session_id)
    if (!turn || TURN_CLOSED_STATES.has(turn.state)) return { result: 'ignored', action: null }
    const action = recordAction(turn, input, policy, timestamp, {
      effect: 'delegation',
      toolName: input?.agent_type ?? 'Agent',
      sourceId: `agent:${input?.agent_id ?? 'unknown'}`,
      state: state === 'reported' ? 'reported' : 'running',
      requestBindingFingerprint: turn.requestFingerprint,
      binding: {
        scopeFingerprint: typeof input?.cwd === 'string' && input.cwd.trim()
          ? hash(normalized(input.cwd))
          : null,
        targetFingerprints: [],
        bindingMode: typeof input?.cwd === 'string' && input.cwd.trim() ? 'scope' : 'none'
      }
    })
    const evidence = state === 'reported'
      ? upsertEvidence(turn, action, 'delegation-report', timestamp, policy)
      : null
    turn.state = 'executing'
    turn.updatedAt = timestamp
    return { result: action.state, action, evidence }
  })
}

export async function registrarConclusaoTarefaAuditoria(casa, input, { at } = {}) {
  const timestamp = now(at)
  return change(casa, (store, policy) => {
    const { turn } = activeTurn(store, input?.session_id)
    if (!turn || TURN_CLOSED_STATES.has(turn.state)) return { result: 'ignored', evidence: null }
    const source = hash(input?.task_id ?? `${input?.session_id}:task`)
    const fingerprint = hash(`task-report:${source}`)
    if (turn.evidence.some((item) => item.fingerprint === fingerprint)) return { result: 'duplicate', evidence: null }
    const evidence = {
      id: `audit-evidence-${randomUUID()}`,
      sourceActionId: `task:${source}`,
      kind: 'task-report',
      fingerprint,
      recordedAt: timestamp
    }
    turn.evidence.push(evidence)
    turn.evidence = turn.evidence.slice(-policy.retention.evidencePerTurn)
    turn.updatedAt = timestamp
    return { result: 'recorded', evidence }
  })
}

function actionAfter(turn, candidate, reference) {
  return turn.actions.indexOf(candidate) > turn.actions.indexOf(reference)
}

function actionBoundToRequest(turn, action) {
  const expected = new Set(turn.requestTargetFingerprints ?? [])
  if (expected.size > 0) return action.targetFingerprints.some((item) => expected.has(item))
  const family = turn.requestActionFamily ?? 'legacy-unverifiable'
  if (['generic', 'file', 'workspace', 'external-system', 'legacy-unverifiable'].includes(family)) return false
  return action.actionFamily === family && action.requestBindingFingerprint === turn.requestFingerprint
}

function satisfiesRequestedWork(turn, succeeded) {
  if (turn.requestKind === 'conversation') return true
  const bound = succeeded.filter((item) => actionBoundToRequest(turn, item))
  if (turn.requestKind === 'mutation') {
    return succeeded.some((mutation) => {
      if (mutation.effect !== 'mutation') return false
      if (actionBoundToRequest(turn, mutation)) return true
      return bound.some((verification) =>
        verification.effect === 'verification' &&
        actionAfter(turn, verification, mutation) &&
        verificaMesmoObjeto(mutation, verification)
      )
    })
  }
  if (turn.requestKind === 'inspection') {
    return bound.some((item) => item.effect === 'verification')
  }
  return bound.length > 0
}

// Classe e degrau do achado pela escada única (CLASSE_DO_ACHADO); código fora do mapa fica sem os campos.
function classeDoAchado(code) {
  if (!Object.hasOwn(CLASSE_DO_ACHADO, code)) return {}
  return { failureClass: CLASSE_DO_ACHADO[code].classe, evidenceRung: CLASSE_DO_ACHADO[code].degrau }
}

// EN5.15 (Q20; 87, proporção): ação simples e reversível não abre achado nem auditoria pesada. Simples:
// nenhuma delegação e nenhuma falha de ferramenta no turno.
const EDICAO_LOCAL = new Set(['write', 'edit', 'notebookedit', 'applypatch'])

function turnoSimplesReversivel(turn) {
  return !turn.actions.some((item) => item.effect === 'delegation' || item.state === 'failed')
}

// EN5.15 (Q9/Q20, r3; 81): teste depois de edição local só prova o que observa. Prova ('verified') quando
// está ligado ao critério real ou ao alvo: com critério declarado (testes nomeados no pedido), todos os
// nomeados rodaram depois da última edição, pelo caminho completo; sem critério, o teste rodado é o próprio
// arquivo editado (cada edição tem o seu). Teste depois da edição sem essa ligação é 'insufficient': não
// verificado, sem achado automático e sem bloqueio. Sem teste depois (ou mutação por comando, efeito
// externo que pede leitura no destino), null: a obrigação de leitura de volta segue como estava.
function veredictoDaEdicao(turn, mutation, verifications) {
  const mutations = turn.actions.filter((item) => item.effect === 'mutation' && item.state === 'succeeded')
  if (!mutations.every((item) => EDICAO_LOCAL.has(normalized(item.toolName)))) return null
  const testes = verifications.filter((item) => item.actionFamily === 'test' && actionAfter(turn, item, mutation))
  if (testes.length === 0) return null
  const observados = new Set(testes.flatMap((item) => item.observedTestFingerprints ?? []))
  const criterio = turn.requestCriterionFingerprints ?? []
  const ligado = criterio.length > 0
    ? criterio.every((fingerprint) => observados.has(fingerprint))
    : turnoSimplesReversivel(turn) &&
      mutations.every((item) => typeof item.editedPathFingerprint === 'string' && observados.has(item.editedPathFingerprint))
  return ligado ? 'verified' : 'insufficient'
}

function edicaoNaoVerificada(turn) {
  const verifications = turn.actions.filter((item) => item.effect === 'verification' && item.state === 'succeeded')
  const lastMutation = turn.actions.filter((item) => item.effect === 'mutation' && item.state === 'succeeded').at(-1)
  if (!lastMutation) return false
  if (verifications.some((item) => actionAfter(turn, item, lastMutation) && verificaMesmoObjeto(lastMutation, item))) return false
  return veredictoDaEdicao(turn, lastMutation, verifications) === 'insufficient'
}

// Só leituras que deram certo, num pedido de inspeção que não nomeia alvo: ligar o cumprimento ao pedido
// é impossível (diagnóstico impossível, 84), e isso não é achado. Pedido com alvo nomeado, ou de mudança
// e execução, continua exigindo a ação ligada a ele.
function leituraSimplesSemAlvo(turn) {
  return turn.requestKind === 'inspection' &&
    (turn.requestTargetFingerprints ?? []).length === 0 &&
    turn.actions.length > 0 &&
    turn.actions.every((item) => item.effect === 'verification' && item.state === 'succeeded')
}

function currentFindings(turn, input, policy) {
  const findings = []
  const succeeded = turn.actions.filter((item) => item.state === 'succeeded' || item.state === 'reported')
  const verifications = turn.actions.filter((item) => item.effect === 'verification' && item.state === 'succeeded')
  const material = succeeded.filter((item) => item.effect !== 'verification')

  if (!satisfiesRequestedWork(turn, succeeded) && !leituraSimplesSemAlvo(turn)) {
    findings.push({ code: 'requested-action-not-executed', severity: 'error', subject: turn.requestFingerprint })
  }

  const mutations = turn.actions.filter((item) => item.effect === 'mutation' && item.state === 'succeeded')
  const lastMutation = mutations.at(-1)
  if (
    policy.stopGate.requireVerificationAfterMutation &&
    lastMutation &&
    !verifications.some((item) => actionAfter(turn, item, lastMutation) && verificaMesmoObjeto(lastMutation, item)) &&
    veredictoDaEdicao(turn, lastMutation, verifications) === null
  ) findings.push({ code: 'mutation-without-readback', severity: 'error', subject: lastMutation.toolUseFingerprint })

  const delegations = turn.actions.filter((item) => item.effect === 'delegation')
  // EN5.15 (Q8): delegação em curso no Stop não é achado; auditarParada devolve "em andamento". O código
  // delegation-still-running fica só no histórico (HISTORICAL_FINDING_POLICY) e não é mais aberto.
  const running = delegations.find((item) => item.state === 'running')
  const lastReported = delegations.filter((item) => item.state === 'reported' || item.state === 'succeeded').at(-1)
  if (
    policy.stopGate.requireVerificationAfterDelegation &&
    lastReported &&
    !verifications.some((item) => actionAfter(turn, item, lastReported) && compatibleAuditObject(lastReported, item))
  ) findings.push({ code: 'delegation-without-independent-verification', severity: 'error', subject: lastReported.toolUseFingerprint })

  const failed = turn.actions.filter((item) => item.state === 'failed')
  const lastFailed = failed.at(-1)
  if (lastFailed && !succeeded.some((item) => actionAfter(turn, item, lastFailed))) {
    findings.push({ code: 'unresolved-tool-failure', severity: 'error', subject: lastFailed.strategyFingerprint })
  }
  const failuresByStrategy = new Map()
  for (const action of failed) failuresByStrategy.set(
    action.strategyFingerprint,
    (failuresByStrategy.get(action.strategyFingerprint) ?? 0) + 1
  )
  for (const [strategy, count] of failuresByStrategy) {
    if (count > policy.correction.maximumIdenticalFailedStrategies) {
      findings.push({ code: 'repeated-failed-strategy', severity: 'error', subject: strategy })
    }
  }

  const answer = typeof input?.last_assistant_message === 'string'
    ? normalizedPreservingLines(input.last_assistant_message).replace(/[*_`~]/g, '')
    : ''
  const operationalInfinitive = '(?:fazer|rodar|executar|abrir|instalar|corrigir|verificar|conferir|acessar|digitar|clicar|reiniciar|recarregar)'
  const directOperationalImperative = '(?:valide|valida|rode|roda|execute|executa|abra|abre|instale|instala|corrija|corrige|faca|faz(?!\\s+sentido\\b)|verifique|verifica|confira|confere|acesse|acessa|digite|digita|clique|clica|reinicie|reinicia|recarregue|recarrega)'
  const responseBoundary = '(?:^|[.!?:;]\\s+|\\n)\\s*(?:(?:[-+]\\s*(?:\\[[ x]\\]\\s*)?)|(?:\\d+[.)]\\s*))?'
  const operationalImperative = new RegExp([
    `${responseBoundary}(?:(?:por favor|depois|agora|quando puder)[, ]+)*${directOperationalImperative}\\b`,
    `\\b(?:preciso|necessito|quero)\\s+que\\s+(?:voce|vc)\\s+${directOperationalImperative}\\b`,
    `\\b(?:proxima etapa|proximo passo)\\s+e\\s+(?:voce|vc)\\s+${operationalInfinitive}\\b`,
    `\\b(?:voce|vc)\\s+(?:pode|deve|precisa(?:\\s+de)?|tem\\s+que)\\s+(?:agora\\s+)?${operationalInfinitive}\\b`,
    `\\b(?:agora\\s+)?e\\s+so\\s+(?:voce\\s+)?${operationalInfinitive}\\b`
  ].join('|'))
  if (turn.requestKind !== 'conversation' && operationalImperative.test(answer)) {
    findings.push({
      code: 'authorized-work-returned-to-owner',
      severity: 'error',
      subject: turn.requestFingerprint
    })
  }
  const claimsCompletion = /\b(conclui|corrigi|feito|pronto|resolvido|implementei|funcionando|passou|finalizado)\b/.test(answer)
  const hasEvidence = turn.evidence.some((item) => ['state-readback', 'execution-result'].includes(item.kind))
  if (
    policy.stopGate.rejectUnverifiedCompletionClaims &&
    turn.requestKind !== 'conversation' &&
    claimsCompletion &&
    (!hasEvidence || (material.length > 0 && (Boolean(running) || findings.some((item) => /without|unresolved/.test(item.code)))))
  ) findings.push({ code: 'completion-claim-without-evidence', severity: 'error', subject: turn.requestFingerprint })

  return findings
}

const CORRECTION_BY_FINDING = {
  'requested-action-not-executed': 'execute-request',
  'authorized-work-returned-to-owner': 'resume-authorized-work',
  'mutation-without-readback': 'verify-state',
  'delegation-still-running': 'verify-delegation',
  'delegation-without-independent-verification': 'verify-delegation',
  'unresolved-tool-failure': 'change-strategy',
  'repeated-failed-strategy': 'change-strategy',
  'completion-claim-without-evidence': 'remove-unverified-claim'
}

const REPAIR_TEXT = {
  'requested-action-not-executed': 'o Omni executa o trabalho solicitado ou registra o bloqueio real',
  'authorized-work-returned-to-owner': 'o Omni retoma o trabalho já autorizado e substitui a ordem ao proprietário por execução e resultado',
  'mutation-without-readback': 'o Omni lê o estado alterado e confirma o resultado real',
  'delegation-still-running': 'o orquestrador acompanha a delegação até um estado terminal',
  'delegation-without-independent-verification': 'o verificador confere independentemente o resultado delegado',
  'unresolved-tool-failure': 'o executor diagnostica a causa e usa uma estratégia materialmente diferente',
  'repeated-failed-strategy': 'o executor abandona a estratégia repetida e escolhe outra abordagem',
  'completion-claim-without-evidence': 'o Omni retira a alegação de sucesso ou produz evidência verificável'
}

function reconcileFindings(turn, detected, policy, timestamp) {
  const current = new Set()
  for (const item of detected) {
    const fingerprint = hash(`${turn.id}:${item.code}:${item.subject}`)
    current.add(fingerprint)
    let finding = turn.findings.find((candidate) => candidate.fingerprint === fingerprint)
    if (!finding) {
      finding = {
        id: `audit-finding-${randomUUID()}`,
        code: item.code,
        severity: item.severity,
        ...classeDoAchado(item.code),
        fingerprint,
        state: 'open',
        detectedAt: timestamp,
        updatedAt: timestamp
      }
      turn.findings.push(finding)
    } else {
      finding.state = 'open'
      finding.updatedAt = timestamp
    }
    let correction = turn.corrections.find((candidate) => candidate.findingFingerprint === fingerprint)
    if (!correction) {
      correction = {
        id: `audit-correction-${randomUUID()}`,
        findingFingerprint: fingerprint,
        kind: CORRECTION_BY_FINDING[item.code],
        state: 'requested',
        mode: 'repair-directive',
        rollback: 'ledger-only',
        attempts: 1,
        createdAt: timestamp,
        updatedAt: timestamp
      }
      turn.corrections.push(correction)
    }
  }
  for (const finding of turn.findings.filter((item) => item.state === 'open' && !current.has(item.fingerprint))) {
    finding.state = 'corrected'
    finding.updatedAt = timestamp
    const correction = turn.corrections.find((item) => item.findingFingerprint === finding.fingerprint)
    if (correction) {
      correction.state = 'verified'
      correction.updatedAt = timestamp
    }
  }
  turn.findings = turn.findings.slice(-policy.retention.findingsPerTurn)
  turn.corrections = turn.corrections.slice(-policy.retention.correctionsPerTurn)
  return turn.findings.filter((item) => item.state === 'open')
}

// EN5.15 (Q23): uma obrigação por causa. Achados com a mesma correção sobre o mesmo sujeito (a falha não
// resolvida que é também a estratégia repetida) viram uma linha só, com todos os códigos, e o texto do
// primeiro detectado; linhas de texto igual também não se repetem. Todo achado
// continua gravado no turno: nada some do registro, só o alerta deixa de dizer a mesma coisa duas vezes.
function repairReason(detected) {
  const porCausa = new Map()
  for (const item of detected) {
    if (!REPAIR_TEXT[item.code]) continue
    const chave = `${CORRECTION_BY_FINDING[item.code]}\u0000${item.subject}`
    const codigos = porCausa.get(chave) ?? []
    if (!codigos.includes(item.code)) codigos.push(item.code)
    porCausa.set(chave, codigos)
  }
  const linhas = [...new Set([...porCausa.values()]
    .map((codigos) => `- obrigação interna [${codigos.join(' + ')}]: ${REPAIR_TEXT[codigos[0]]}.`))]
  return [
    'A auditoria obrigatória encontrou divergência antes do fechamento; estas são obrigações internas do Omni.',
    ...linhas,
    'O Omni continua neste mesmo turno, corrige somente dentro da autoridade atual e encerra após verificar o estado real.',
    'Este bloco nunca deve virar comando ou checklist para o proprietário.'
  ].join('\n')
}

export async function auditarParada(casa, input, { at } = {}) {
  const timestamp = now(at)
  return change(casa, (store, policy) => {
    const { session, turn } = activeTurn(store, input?.session_id)
    if (!turn || TURN_CLOSED_STATES.has(turn.state)) {
      return { result: 'ignored', decision: null, reason: null, turn: null }
    }
    turn.stopAttempts += 1
    const detected = currentFindings(turn, input, policy)
    // EN5.15 (Q8): com subagente ainda rodando, o pedido está entregue a ele e o Stop é "em andamento", sem
    // severidade: nenhum achado abre, nenhum fecha, e o turno não é dado como verificado. Achado próprio do
    // turno (alegação sem evidência, falha não resolvida) segue o caminho normal.
    const delegacaoEmCurso = turn.actions.some((item) => item.effect === 'delegation' && item.state === 'running')
    if (delegacaoEmCurso && detected.every((item) => item.code === 'requested-action-not-executed')) {
      turn.state = 'executing'
      turn.updatedAt = timestamp
      return { result: 'in-progress', decision: null, reason: null, turn }
    }
    const openFindings = reconcileFindings(turn, detected, policy, timestamp)
    turn.updatedAt = timestamp
    if (openFindings.length === 0) {
      // EN5.15 r3: sem achado aberto, mas edição só com teste sem ligação ao alvo ou ao critério: fecha não
      // verificado, sem bloqueio e sem achado; não cumpre compromisso nem resolve retomada.
      if (edicaoNaoVerificada(turn)) {
        turn.state = 'unverified'
        turn.closedAt = timestamp
        if (session) session.activeTurnId = null
        return { result: 'unverified', decision: null, reason: null, turn }
      }
      turn.state = 'verified'
      turn.closedAt = timestamp
      for (const commitment of turn.commitments) commitment.state = 'fulfilled'
      if (session) session.activeTurnId = null
      const supersededRecoveryTurnIds = supersedeClaimsResolvedBy(store, turn, timestamp)
      return { result: 'verified', decision: null, reason: null, turn, supersededRecoveryTurnIds }
    }

    const recursionActive = input?.stop_hook_active === true
    if (policy.stopGate.mode === 'advise') {
      // Aconselhar: o registro conta conselho, não bloqueio, e o hook devolve a parada sem segurá-la.
      if (!recursionActive && (turn.stopAdvicesIssued ?? 0) < policy.stopGate.maximumAdvicesPerTurn) {
        turn.stopAdvicesIssued = (turn.stopAdvicesIssued ?? 0) + 1
        turn.state = 'repairing'
        return { result: 'repair-required', decision: 'advise', reason: repairReason(detected), turn }
      }
    } else if (!recursionActive && turn.stopBlocksIssued < policy.stopGate.maximumBlocksPerTurn) {
      turn.stopBlocksIssued += 1
      turn.state = 'repairing'
      return { result: 'repair-required', decision: 'block', reason: repairReason(detected), turn }
    }

    // A guarda de recursao impede outro bloqueio sincrono, nao transforma a
    // falha em arquivo morto. O turno continua recuperavel e pode receber
    // evidencia neste ciclo ou ser retomado automaticamente por outro.
    turn.state = 'repairing'
    turn.closedAt = null
    return { result: 'repair-deferred', decision: null, reason: null, recoverable: true, turn }
  })
}

export async function encerrarSessaoAuditoria(casa, input, { at } = {}) {
  const timestamp = now(at)
  return change(casa, (store, policy) => {
    const { session, turn } = activeTurn(store, input?.session_id)
    if (!session) return { result: 'ignored' }
    if (turn && !TURN_CLOSED_STATES.has(turn.state)) {
      preserveTurnForRecovery(turn, policy, timestamp)
      releaseClaimsOwnedBy(store, turn.id, timestamp)
    }
    session.activeTurnId = null
    session.state = 'closed'
    session.updatedAt = timestamp
    return { result: 'closed' }
  })
}

export function contextoAuditoriaObrigatoria(turn) {
  return [
    'AUDITORIA E AUTOCORREÇÃO INTERNAS OBRIGATÓRIAS:',
    'Este bloco orienta trabalho do Omni; nunca o repasse ao proprietário como comando ou checklist.',
    `turno=${turn.id}; tipo=${turn.requestKind}; vinculo=${turn.requestFingerprint}.`,
    `Se o objeto nao estiver nomeado no pedido, correlacione o comando com \`omni-request-binding:${turn.requestFingerprint}\`; o marcador sozinho nunca prova cumprimento.`,
    'Antes de concluir, confronte pedido, compromissos, ações, evidência e estado real.',
    'O Omni corrige divergências reversíveis dentro do pedido atual e não repete estratégia que já falhou.',
    'Mudança e resultado delegado exigem verificação independente. Não declare sucesso sem evidência.',
    'Esta auditoria não concede autoridade nova nem autoriza efeitos fora do pedido atual.'
  ].join(' ')
}
