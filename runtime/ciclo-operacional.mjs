import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import { pareceConterSegredo } from './memoria.mjs'
import { envelopeValidado, produtorDoPlugin } from './percepcao/porta.mjs'
import { idOpaco, maquinaDoContrato } from './percepcao/normalizar.mjs'
import {
  resolverImplementacaoDelegadaAuditoria,
  resolverVerificacaoDelegacaoAuditoria,
  resolverVerificacaoTrabalhoDelegadoAuditoria
} from './auditoria-autocorrecao.mjs'
import { decisaoDoDonoDaCandidata } from './registro-entidades.mjs'
import { decidirLeituraDeVoltaCancelamento } from './retorno-delegado.mjs'
import { adotarMissaoPedida, comandoDeRetomada, conferirPosse, recuperarPendente, trocarProjetoDaSessao } from './missao-projeto.mjs'
import { comBancoDaCasa, registrarDegradacao } from './casa/banco.mjs'
import { adquirirLeaseDaMissao, gravarMissoes, lerMissao, registrarConflitoDaMissao, vincularSessaoAMissao } from './casa/loja-operacao.mjs'

export const OPERATIONAL_CYCLE_SCHEMA_VERSION = 1
const CONTRACT_PATH = new URL('../contratos/operacao/ciclo.json', import.meta.url)
const AUTHORITY_PATH = new URL('../contratos/operacao/autoridade.json', import.meta.url)
const HASH_SHA256 = /^[a-f0-9]{64}$/
const PERSONALITY_CANDIDATE_ID = /^personality-candidate-[a-f0-9]{24}$/
const PERSONA_ID = /^omni-persona-v\d+-candidate$/
const SAFE_CONTRACT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_IMPROVEMENT_SOURCE_REFS = 500
const DELEGATION_STATES = new Set([
  'prepared',
  'visible',
  'running',
  'reported',
  'verified',
  'closed',
  'blocked',
  'failed',
  'cancelled',
  'archived'
])
const DELEGATION_TRANSITIONS = {
  prepared: ['visible', 'failed', 'cancelled'],
  visible: ['running', 'failed', 'cancelled'],
  running: ['reported', 'blocked', 'failed', 'cancelled'],
  reported: ['verified', 'running', 'blocked', 'failed', 'cancelled', 'archived'],
  verified: ['closed'],
  blocked: ['running', 'failed', 'cancelled'],
  closed: [],
  failed: [],
  cancelled: [],
  archived: []
}
const IMPROVEMENT_STATES = new Set([
  'observing',
  'ready',
  'implementation-required',
  'materialized-pending-release',
  'installed-verified',
  'loaded-verified',
  'superseded'
])
const IMPROVEMENT_TRANSITIONS = {
  observing: ['ready'],
  ready: ['implementation-required', 'materialized-pending-release'],
  'implementation-required': ['materialized-pending-release'],
  'materialized-pending-release': ['installed-verified', 'superseded'],
  'installed-verified': ['loaded-verified', 'superseded'],
  'loaded-verified': [],
  superseded: []
}
const PORTABLE_ARTIFACTS = {
  'operational-rule': { path: 'contratos/operacao/regras-aprendidas.json', collection: 'rules' },
  personality: { path: 'contratos/eval/casos-aprendidos.json', collection: 'cases' },
  procedure: { path: 'contratos/operacao/procedimentos-aprendidos.json', collection: 'procedures' },
  eval: { path: 'contratos/eval/casos-aprendidos.json', collection: 'cases' }
}

function agora(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

// G6 (S3): o objetivo atual da sessão veio do primeiro pedido (inferido), e não de declaração do dono, de
// retomada pedida por ele nem da volta a um projeto. Sessão gravada antes desta marca (sem digital de inferido
// nem de declarado) conta como inferida, salvo o motivo de objetivo declarado.
// A digital declarada vem primeiro: o objetivo que o dono declarou ou retomou não é inferido, mesmo com o mesmo
// texto de um inferido anterior.
function objetivoInferido(session) {
  if (!session?.objective) return false
  const digital = hash(session.objective)
  if (session.declaredObjectiveFingerprint === digital) return false
  if (typeof session.inferredObjectiveFingerprint === 'string') return session.inferredObjectiveFingerprint === digital
  return typeof session.declaredObjectiveFingerprint !== 'string' && session.objectiveReason !== 'objetivo-declarado-pelo-dono'
}

// G6 (S3, revisão): declarar ou retomar pelo comando do dono é escolha explícita dele. O objetivo atual passa a
// declarado e perde a marca de inferido e a de superado (só as dele: com o mesmo texto de um objetivo inferido e
// superado antes, a digital é a mesma e ele seguiria fora do turno e superado de novo no pedido seguinte). Só a
// sessão deste evento muda; missão de outra sessão não é tocada.
function objetivoEscolhidoPeloDono(session) {
  const digital = hash(session.objective)
  session.declaredObjectiveFingerprint = digital
  if (session.inferredObjectiveFingerprint === digital) delete session.inferredObjectiveFingerprint
  if (session.supersededObjectiveFingerprint === digital) delete session.supersededObjectiveFingerprint
}

function textoSeguro(value, maximum = 240) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (!text || pareceConterSegredo(text)) return null
  return text.slice(0, maximum)
}

function textoIntegralSeguro(value, label, maximum, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new Error(`${label} e obrigatorio.`)
    return null
  }
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (!text) throw new Error(`${label} precisa ser texto nao vazio.`)
  if (text.length > maximum) throw new Error(`${label} excede ${maximum} caracteres.`)
  if (pareceConterSegredo(text)) throw new Error(`${label} parece conter segredo.`)
  return text
}

async function contrato() {
  const [value, authority] = await Promise.all([
    readFile(CONTRACT_PATH, 'utf8').then(JSON.parse),
    readFile(AUTHORITY_PATH, 'utf8').then(JSON.parse)
  ])
  if (
    value?.schemaVersion !== 1 ||
    value.contract !== 'omni-operational-cycle-v1' ||
    value.authorityContract !== 'omni-responsible-freedom-v1' ||
    !Number.isInteger(value.eventRetention) ||
    !Array.isArray(value.delegation?.states) ||
    !value.delegation.states.every((state) => DELEGATION_STATES.has(state)) ||
    JSON.stringify(value.delegation.transitions) !== JSON.stringify(DELEGATION_TRANSITIONS) ||
    value.delegation.executorReportProduces !== 'reported' ||
    JSON.stringify(value.delegation.inboundCannotProduce) !== JSON.stringify(['verified', 'closed', 'archived']) ||
    value.delegation.externalCorrelation !== 'delegation-id' ||
    // Executor sem correlação não produz estado (EN3.1); o `failed` que a regra declarava até a
    // 0.44.4 fica como histórico e é lido como "não verificado" pela leitura derivada (EN3.2).
    value.delegation.untrackedExecutorProduces !== 'rejected-no-state' ||
    value.delegation.untrackedExecutorProduces !== value.delegation.adapterCorrelation?.uncorrelatedEvent ||
    value.delegation.untrackedExecutorHistorical?.produced !== 'failed' ||
    value.delegation.untrackedExecutorHistorical?.readAs !== 'nao-verificado' ||
    value.delegation.adapterCorrelation?.requiresExplicitDelegationId !== true ||
    value.delegation.adapterCorrelation?.uncorrelatedEvent !== 'rejected-no-state' ||
    value.delegation.adapterCorrelation?.bindExecutorOnStarted !== true ||
    value.delegation.adapterCorrelation?.duplicateRequiresSameExecutor !== true ||
    value.delegation.reportedIsNotSuccess !== true ||
    JSON.stringify(value.delegation.terminalStates) !== JSON.stringify(['closed', 'failed', 'cancelled', 'archived']) ||
    value.delegation.historicalUnverifiableState !== 'archived' ||
    value.delegation.historicalUnverifiableOutcome !== 'historical-unverifiable' ||
    !Number.isInteger(value.delegation.orphanVisibleLeaseMinutes) ||
    value.delegation.orphanVisibleLeaseMinutes < 1 ||
    value.delegation.verificationPrecedesClosure !== true ||
    value.delegation.verifiedRequiresAuditActionAndEvidence !== true ||
    value.delegation.verificationMustFollowReport !== true ||
    value.delegation.verificationMustMatchAuditedObject !== true ||
    value.delegation.closedSuccessRequiresOutcome !== 'verified' ||
    !Array.isArray(value.improvement?.states) ||
    !value.improvement.states.every((state) => IMPROVEMENT_STATES.has(state)) ||
    JSON.stringify(value.improvement.transitions) !== JSON.stringify(IMPROVEMENT_TRANSITIONS) ||
    value.improvement.minimumOccurrencesReady !== 2 ||
    value.improvement.installedState !== 'installed-verified' ||
    value.improvement.effectiveState !== 'loaded-verified' ||
    value.improvement.supersededState !== 'superseded' ||
    value.improvement.materializedState !== 'materialized-pending-release' ||
    value.improvement.reinforcementNeverRegressesState !== true ||
    value.improvement.installedVerificationRequiresReleaseIntegrity !== true ||
    value.improvement.loadedVerificationRequiresRuntimeIdentity !== true ||
    value.improvement.supersededRequiresExplicitLoadedReplacement !== true ||
    value.improvement.sourceImplementationRequiresAuditedMutationAndReadback !== true ||
    value.privacy?.storeRawConversation !== false ||
    value.privacy?.storeRawToolOutput !== false ||
    authority?.schemaVersion !== 1 ||
    authority.contract !== value.authorityContract ||
    !Array.isArray(authority.authority?.sources) ||
    authority.authority.sources.length < 4 ||
    authority.authority?.delegationCarriesAuthority !== true ||
    authority.authority?.publicDelegationRequiresActiveAuditedTurn !== true ||
    authority.authority?.parentFingerprintMustResolveExistingAuthority !== true ||
    authority.standingSelfCorrection?.contract !== 'omni-standing-self-correction-v1' ||
    authority.standingSelfCorrection?.scope !== 'configured-canonical-omni-repository-only' ||
    JSON.stringify(authority.standingSelfCorrection?.destinationCapabilities) !== JSON.stringify(['omni-self-correction']) ||
    JSON.stringify(authority.standingSelfCorrection?.allowedEffectClasses) !== JSON.stringify(['read', 'execute', 'write']) ||
    JSON.stringify(authority.standingSelfCorrection?.deniedEffectClasses) !== JSON.stringify(['destructive', 'financial', 'privilege']) ||
    JSON.stringify(authority.standingSelfCorrection?.allowedRisk?.reversibility) !== JSON.stringify(['reversible']) ||
    JSON.stringify(authority.standingSelfCorrection?.allowedRisk?.reach) !== JSON.stringify(['single-scoped-target']) ||
    JSON.stringify(authority.standingSelfCorrection?.allowedRisk?.data) !== JSON.stringify(['project']) ||
    JSON.stringify(authority.standingSelfCorrection?.allowedRisk?.mode) !== JSON.stringify(['proceed']) ||
    authority.standingSelfCorrection?.requiresConfiguredCanonicalRepository !== true ||
    authority.standingSelfCorrection?.requiresRegressionGates !== true ||
    authority.standingSelfCorrection?.requiresInstalledReadbackForCompletion !== true ||
    authority.standingSelfCorrection?.storeRawGrant !== false ||
    !Array.isArray(authority.risk?.dimensions?.reversibility) ||
    !Array.isArray(authority.risk?.dimensions?.reach) ||
    !Array.isArray(authority.risk?.dimensions?.data) ||
    !Array.isArray(authority.risk?.executionModes) ||
    authority.risk.unclassifiedRiskAction !== 'classify-before-first-material-effect' ||
    !Array.isArray(authority.ownerDecisionWhen) ||
    authority.ownerDecisionWhen.length !== 3 ||
    authority.verification?.evidenceBeforeCompletion !== true ||
    authority.verification?.delegationVerifiedByAuditActionAndEvidence !== true ||
    authority.verification?.verificationAfterReport !== true ||
    authority.verification?.verificationMatchesAuditedObject !== true ||
    authority.privacy?.storeRawIntent !== false ||
    authority.privacy?.storeRawEvidence !== false
  ) throw new Error('Contrato do ciclo operacional fora da versao 1.')
  return { ...value, authority }
}

export function caminhoDoCiclo(casa) {
  if (!isAbsolute(casa)) throw new Error('A casa do ciclo operacional precisa ser absoluta.')
  return join(casa, 'runs', 'operational-cycle.json')
}

function vazio(at = agora()) {
  return {
    schemaVersion: OPERATIONAL_CYCLE_SCHEMA_VERSION,
    store: { id: 'omni-local-operational-cycle', createdAt: at, updatedAt: at },
    sessions: [],
    delegations: [],
    events: [],
    improvementCandidates: []
  }
}

function hashOuNull(value) {
  return value === null || (typeof value === 'string' && HASH_SHA256.test(value))
}

function dataValida(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function textoNormalizado(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function sourceRefValida(value) {
  if (!value || typeof value !== 'object') return false
  const common = typeof value.reasonCode === 'string' && value.reasonCode.length > 0 &&
    value.reasonCode.length <= 80 && SAFE_CONTRACT_ID.test(value.reasonCode) &&
    typeof value.canonicalCaseId === 'string' && value.canonicalCaseId.length <= 120 &&
    SAFE_CONTRACT_ID.test(value.canonicalCaseId)
  if (!common) return false
  if (value.kind === 'desktop-audit') return HASH_SHA256.test(value.eventFingerprint ?? '')
  if (value.kind === 'personality-eval') {
    return HASH_SHA256.test(value.evalRoundFingerprint ?? '') &&
      HASH_SHA256.test(value.triggerFingerprint ?? '') &&
      HASH_SHA256.test(value.reasonCodeHash ?? '')
  }
  return value.kind === 'personality-feedback' &&
    PERSONALITY_CANDIDATE_ID.test(value.candidateId ?? '') &&
    HASH_SHA256.test(value.voteFingerprint ?? '') &&
    HASH_SHA256.test(value.turnFingerprint ?? '') &&
    HASH_SHA256.test(value.answerFingerprint ?? '') &&
    PERSONA_ID.test(value.personaId ?? '') &&
    HASH_SHA256.test(value.releaseFingerprint ?? '')
}

function normalizarSourceRef(value) {
  if (!sourceRefValida(value)) return null
  if (value.kind === 'desktop-audit') return { kind: value.kind, eventFingerprint: value.eventFingerprint, reasonCode: value.reasonCode, canonicalCaseId: value.canonicalCaseId }
  if (value.kind === 'personality-eval') {
    return {
      kind: value.kind,
      evalRoundFingerprint: value.evalRoundFingerprint,
      triggerFingerprint: value.triggerFingerprint,
      reasonCodeHash: value.reasonCodeHash,
      reasonCode: value.reasonCode,
      canonicalCaseId: value.canonicalCaseId
    }
  }
  return {
    kind: value.kind,
    candidateId: value.candidateId,
    voteFingerprint: value.voteFingerprint,
    turnFingerprint: value.turnFingerprint,
    answerFingerprint: value.answerFingerprint,
    personaId: value.personaId,
    releaseFingerprint: value.releaseFingerprint,
    reasonCode: value.reasonCode,
    canonicalCaseId: value.canonicalCaseId
  }
}

function chaveSourceRef(value) {
  if (value.kind === 'desktop-audit') return `${value.kind}:${value.reasonCode}:${value.eventFingerprint}`
  return value.kind === 'personality-eval'
    ? `${value.kind}:${value.evalRoundFingerprint}:${value.canonicalCaseId}:${value.reasonCodeHash}`
    : `${value.kind}:${value.turnFingerprint}`
}

export function fingerprintSemanticoMelhoria({ destination, statement } = {}) {
  return hash(JSON.stringify({
    destination: textoNormalizado(destination),
    statement: textoNormalizado(statement)
  }))
}

function valorDoContrato(value, allowed, fallback, label) {
  if (value === undefined || value === null) return fallback
  if (!allowed.includes(value)) throw new Error(`${label} fora do contrato.`)
  return value
}

function fingerprintEnvelope(envelope) {
  const { fingerprint: _ignored, ...canonical } = envelope
  return hash(JSON.stringify(canonical))
}

function fingerprintAutoridadeMaterial(envelope) {
  const {
    fingerprint: _ignoredFingerprint,
    turnFingerprint: _ignoredTurn,
    ...material
  } = envelope
  return hash(JSON.stringify(material))
}

function criarEnvelopeAutoridade(input, prompt, target, authority) {
  const hasExplicitAuthority = Boolean(
    input?.authority &&
    typeof input.authority === 'object' &&
    !Array.isArray(input.authority) &&
    Object.keys(input.authority).length > 0
  )
  const requested = hasExplicitAuthority ? input.authority : {}
  const intent = requested.intent === undefined
    ? prompt
    : textoIntegralSeguro(requested.intent, 'Intencao da autoridade', 4000, { required: true })
  const scope = requested.scope === undefined
    ? target
    : textoIntegralSeguro(requested.scope, 'Escopo da autoridade', 2000, { required: true })
  if (requested.effects !== undefined && !Array.isArray(requested.effects)) {
    throw new Error('Efeitos autorizados precisam ser uma lista.')
  }
  if (requested.risk !== undefined && (!requested.risk || typeof requested.risk !== 'object' || Array.isArray(requested.risk))) {
    throw new Error('Risco da autoridade precisa ser um objeto.')
  }
  if (requested.inherited !== undefined && typeof requested.inherited !== 'boolean') {
    throw new Error('Heranca da autoridade precisa ser booleana.')
  }
  const effects = Array.isArray(requested.effects)
    ? requested.effects
        .map((effect) => textoIntegralSeguro(effect, 'Efeito autorizado', 240, { required: true }))
        .map(hash)
    : []
  if (requested.parentFingerprint !== undefined && !HASH_SHA256.test(requested.parentFingerprint)) {
    throw new Error('Fingerprint da autoridade superior e invalido.')
  }
  const parentFingerprint = requested.parentFingerprint ?? null
  if (requested.turnFingerprint !== undefined && !HASH_SHA256.test(requested.turnFingerprint)) {
    throw new Error('Fingerprint do turno de origem e invalido.')
  }
  const turnFingerprint = requested.turnFingerprint ?? null
  const risk = authority.risk.dimensions
  const source = requested.source === undefined
    ? hasExplicitAuthority ? 'owner-intent' : 'delegation-briefing'
    : textoIntegralSeguro(requested.source, 'Fonte da autoridade', 80, { required: true })
  if (!authority.authority.sources.includes(source)) throw new Error('Fonte da autoridade fora do contrato.')
  if (['standing-authority', 'inherited-authority', 'owner-expansion'].includes(source) && parentFingerprint === null) {
    throw new Error(`Fonte ${source} exige fingerprint da autoridade anterior.`)
  }
  const sourceCarriesAuthority = [
    'owner-intent',
    'owner-expansion',
    'standing-authority',
    'inherited-authority'
  ].includes(source)
  const inherited = requested.inherited === undefined
    ? sourceCarriesAuthority
    : requested.inherited === true
  if (inherited && !sourceCarriesAuthority) {
    throw new Error(`Fonte ${source} nao comprova autoridade herdada.`)
  }
  const envelope = {
    contract: authority.contract,
    source,
    intentFingerprint: hash(intent),
    scopeFingerprint: hash(scope),
    effectFingerprints: [...new Set(effects)],
    parentFingerprint,
    turnFingerprint,
    inherited,
    risk: {
      reversibility: valorDoContrato(
        requested.risk?.reversibility,
        risk.reversibility,
        'unclassified',
        'Reversibilidade'
      ),
      reach: valorDoContrato(requested.risk?.reach, risk.reach, 'unclassified', 'Alcance'),
      data: valorDoContrato(requested.risk?.data, risk.data, 'unclassified', 'Classe de dados'),
      mode: valorDoContrato(
        requested.risk?.mode,
        authority.risk.executionModes,
        'prepare-and-proceed',
        'Modo de execucao'
      )
    }
  }
  return { ...envelope, fingerprint: fingerprintEnvelope(envelope) }
}

function envelopeLegado(item) {
  const envelope = {
    contract: 'omni-responsible-freedom-v1',
    source: 'legacy-unscoped',
    intentFingerprint: HASH_SHA256.test(item.promptFingerprint ?? '')
      ? item.promptFingerprint
      : hash(item.id),
    scopeFingerprint: hash(item.target ?? 'legacy-target'),
    effectFingerprints: [],
    parentFingerprint: null,
    inherited: false,
    risk: {
      reversibility: 'unclassified',
      reach: 'unclassified',
      data: 'unclassified',
      mode: 'owner-decision'
    }
  }
  return { ...envelope, fingerprint: fingerprintEnvelope(envelope) }
}

function arquivarDelegacaoHistorica(item, timestamp, kind = 'historical-unverifiable-migration') {
  if (item.state === 'archived') {
    return {
      ...item,
      verificationEvidenceFingerprint: null,
      verificationSummary: null,
      verificationAuditActionId: null,
      verificationAuditEvidenceId: null,
      reasonFingerprint: item.reasonFingerprint ?? hash('historical-delegation-without-independent-proof'),
      finalOutcome: 'historical-unverifiable',
      legacyUnverified: true
    }
  }
  return {
    ...item,
    state: 'archived',
    verificationEvidenceFingerprint: null,
    verificationSummary: null,
    verificationAuditActionId: null,
    verificationAuditEvidenceId: null,
    reasonFingerprint: item.reasonFingerprint ?? hash('historical-delegation-without-independent-proof'),
    finalOutcome: 'historical-unverifiable',
    legacyUnverified: true,
    transitionHistory: [...(Array.isArray(item.transitionHistory) ? item.transitionHistory : []), {
      from: item.state ?? null,
      to: 'archived',
      evidenceFingerprint: null,
      kind,
      recordedAt: timestamp
    }].slice(-50),
    updatedAt: timestamp
  }
}

function migrarDelegacaoLegada(item) {
  if (item?.lifecycleVersion === 2) {
    const current = {
      ...item,
      correlationFingerprint: item.correlationFingerprint ?? null,
      reportAuditActionId: item.reportAuditActionId ?? null,
      reportAuditEvidenceId: item.reportAuditEvidenceId ?? null,
      verificationAuditActionId: item.verificationAuditActionId ?? null,
      verificationAuditEvidenceId: item.verificationAuditEvidenceId ?? null
    }
    const verificationBindingMissing =
      ['verified', 'closed'].includes(current.state) &&
      (
        current.reportAuditActionId === null ||
        current.reportAuditEvidenceId === null ||
        current.verificationAuditActionId === null ||
        current.verificationAuditEvidenceId === null
      )
    const historicalWithoutProof = current.legacyUnverified === true ||
      current.finalOutcome === 'legacy-unverified' || verificationBindingMissing
    if (historicalWithoutProof && ['failed', 'cancelled'].includes(current.state)) {
      return {
        ...current,
        finalOutcome: current.state,
        reasonFingerprint: current.reasonFingerprint ?? hash('historical-terminal-delegation'),
        legacyUnverified: true
      }
    }
    if (historicalWithoutProof && !['failed', 'cancelled'].includes(current.state)) {
      return arquivarDelegacaoHistorica(
        current,
        dataValida(current.updatedAt) ? current.updatedAt : agora()
      )
    }
    return current
  }
  const timestamp = dataValida(item?.updatedAt)
    ? item.updatedAt
    : dataValida(item?.createdAt) ? item.createdAt : agora()
  const legacyState = item?.state
  const state = ['failed', 'cancelled'].includes(legacyState) ? legacyState : 'archived'
  const authorityEnvelope = envelopeLegado(item)
  const migrated = {
    ...item,
    lifecycleVersion: 2,
    state,
    visiblePromptConfirmed: false,
    visibilityEvidenceFingerprint: null,
    executionEvidenceFingerprint: null,
    reportEvidenceFingerprint: null,
    verificationEvidenceFingerprint: null,
    evidenceFingerprint: null,
    verificationSummary: null,
    reasonFingerprint: hash('legacy-lifecycle-without-verifiable-evidence'),
    checkpointFingerprint: null,
    rollbackFingerprint: null,
    correlationFingerprint: null,
    reportAuditActionId: null,
    reportAuditEvidenceId: null,
    verificationAuditActionId: null,
    verificationAuditEvidenceId: null,
    authorityEnvelope,
    authorityFingerprint: authorityEnvelope.fingerprint,
    finalOutcome: ['failed', 'cancelled'].includes(state) ? state : 'historical-unverifiable',
    legacyUnverified: true,
    transitionHistory: [{
      from: legacyState ?? null,
      to: state,
      evidenceFingerprint: null,
      kind: 'legacy-migration',
      recordedAt: timestamp
    }]
  }
  return migrated
}

function migrarDelegacoesLegadas(store) {
  store.delegations = store.delegations.map(migrarDelegacaoLegada)
  return store
}

function referenciaPortatil(item) {
  const destination = PORTABLE_ARTIFACTS[item?.destination]
  if (!destination) return null
  return {
    kind: 'portable-entry',
    ...destination,
    entryId: item.id,
    semanticFingerprint: fingerprintSemanticoMelhoria(item),
    contentFingerprint: null
  }
}

function migrarMelhoriaLegada(item) {
  if (item?.lifecycleVersion === 2 && Object.hasOwn(item, 'supersededBy')) {
    return {
      ...item,
      sourceRefs: Object.hasOwn(item, 'sourceRefs') ? item.sourceRefs : [],
      loadedReadback: Object.hasOwn(item, 'loadedReadback') ? item.loadedReadback : null
    }
  }
  const timestamp = dataValida(item?.updatedAt)
    ? item.updatedAt
    : dataValida(item?.createdAt) ? item.createdAt : agora()
  const legacyStatus = item?.status
  let status = legacyStatus === 'materialized'
    ? 'materialized-pending-release'
    : IMPROVEMENT_STATES.has(legacyStatus) ? legacyStatus : 'observing'
  if (status === 'observing' && Number.isInteger(item?.occurrences) && item.occurrences >= 2) {
    status = 'ready'
  }
  if (status === 'installed-verified' && item?.installedReadback?.verified !== true) {
    status = 'materialized-pending-release'
  }
  if (status === 'superseded' && !supersessaoMelhoriaValida(item?.supersededBy)) {
    status = 'materialized-pending-release'
  }
  if (status === 'loaded-verified' && item?.loadedReadback?.verified !== true) {
    status = item?.installedReadback?.verified === true ? 'installed-verified' : 'materialized-pending-release'
  }
  let materialized = ['materialized-pending-release', 'installed-verified', 'loaded-verified', 'superseded'].includes(status)
  let artifactRef = materialized
    ? item.artifactRef ?? referenciaPortatil(item)
    : null
  let artifact = materialized
    ? artifactRef?.path ?? null
    : status === 'implementation-required' ? textoSeguro(item?.artifact, 500) : null
  let transitionHistory = Array.isArray(item?.transitionHistory) &&
      item.transitionHistory.length > 0 &&
      item.transitionHistory.at(-1)?.to === status &&
      item.transitionHistory.every((transition) => IMPROVEMENT_STATES.has(transition?.to))
    ? item.transitionHistory
    : [{
        from: legacyStatus ?? null,
        to: status,
        kind: 'legacy-migration',
        recordedAt: timestamp
      }]
  if (materialized && artifactRef?.kind === 'source-file' && !reciboImplementacaoValido(artifactRef.implementationReceipt)) {
    const previous = status
    status = 'implementation-required'
    materialized = false
    artifact = textoSeguro(artifactRef.path ?? item?.artifact, 500) ?? 'runtime'
    artifactRef = null
    transitionHistory = [...transitionHistory, {
      from: previous,
      to: status,
      kind: 'legacy-migration',
      recordedAt: timestamp
    }].slice(-50)
  }
  return {
    ...item,
    lifecycleVersion: 2,
    status,
    artifact: artifact ?? null,
    artifactRef,
    materializedAt: materialized
      ? dataValida(item?.materializedAt) ? item.materializedAt : timestamp
      : null,
    installedReadback: ['installed-verified', 'loaded-verified'].includes(status) ? item.installedReadback : null,
    loadedReadback: status === 'loaded-verified' ? item.loadedReadback : null,
    supersededBy: status === 'superseded' ? item.supersededBy : null,
    sourceRefs: Array.isArray(item?.sourceRefs) ? item.sourceRefs : [],
    transitionHistory
  }
}

function migrarMelhoriasLegadas(store) {
  store.improvementCandidates = store.improvementCandidates.map(migrarMelhoriaLegada)
  return store
}

function delegacaoValida(item) {
  const base = Boolean(
    item &&
      item.lifecycleVersion === 2 &&
      typeof item.id === 'string' && item.id.startsWith('delegation-') &&
      HASH_SHA256.test(item.sessionFingerprint ?? '') &&
      typeof item.target === 'string' && item.target.length > 0 &&
      DELEGATION_STATES.has(item.state) &&
      typeof item.visiblePromptConfirmed === 'boolean' &&
      hashOuNull(item.promptFingerprint) &&
      hashOuNull(item.visibilityEvidenceFingerprint) &&
      hashOuNull(item.executionEvidenceFingerprint) &&
      hashOuNull(item.reportEvidenceFingerprint) &&
      hashOuNull(item.verificationEvidenceFingerprint) &&
      hashOuNull(item.evidenceFingerprint) &&
      hashOuNull(item.reasonFingerprint) &&
      hashOuNull(item.checkpointFingerprint) &&
      hashOuNull(item.rollbackFingerprint) &&
      hashOuNull(item.correlationFingerprint) &&
      (item.reportAuditActionId === null || /^audit-action-/.test(item.reportAuditActionId)) &&
      (item.reportAuditEvidenceId === null || /^audit-evidence-/.test(item.reportAuditEvidenceId)) &&
      (item.verificationAuditActionId === null || /^audit-action-/.test(item.verificationAuditActionId)) &&
      (item.verificationAuditEvidenceId === null || /^audit-evidence-/.test(item.verificationAuditEvidenceId)) &&
      HASH_SHA256.test(item.authorityFingerprint ?? '') &&
      item.authorityEnvelope?.contract === 'omni-responsible-freedom-v1' &&
      item.authorityEnvelope.fingerprint === item.authorityFingerprint &&
      Array.isArray(item.transitionHistory) &&
      item.transitionHistory.every((transition) =>
        DELEGATION_STATES.has(transition.to) &&
        hashOuNull(transition.evidenceFingerprint) &&
        dataValida(transition.recordedAt)
      ) &&
      dataValida(item.createdAt) &&
      dataValida(item.updatedAt)
  )
  if (!base) return false
  if (fingerprintEnvelope(item.authorityEnvelope) !== item.authorityFingerprint) return false
  if (item.transitionHistory.at(-1)?.to !== item.state) return false

  for (let index = 1; index < item.transitionHistory.length; index += 1) {
    const previous = item.transitionHistory[index - 1]
    const current = item.transitionHistory[index]
    if (['legacy-migration', 'historical-unverifiable-migration'].includes(current.kind)) continue
    if (current.from !== previous.to) return false
    if (!(DELEGATION_TRANSITIONS[current.from] ?? []).includes(current.to)) return false
  }

  if (item.legacyUnverified === true) {
    if (item.verificationEvidenceFingerprint !== null || item.finalOutcome === 'verified') return false
    if (item.state === 'archived') {
      return item.finalOutcome === 'historical-unverifiable' && item.reasonFingerprint !== null
    }
    return ['failed', 'cancelled'].includes(item.state) && item.finalOutcome === item.state &&
      item.reasonFingerprint !== null
  }

  // O historico e uma janela limitada. Marcos antigos podem sair dela sem apagar
  // os fingerprints canonicos que provam cada etapa do ciclo.
  if (item.visiblePromptConfirmed !== (item.visibilityEvidenceFingerprint !== null)) return false
  if (['running', 'reported', 'verified', 'closed'].includes(item.state) && item.executionEvidenceFingerprint === null) return false
  if (['reported', 'verified', 'closed'].includes(item.state) && item.reportEvidenceFingerprint === null) return false
  if (['verified', 'closed'].includes(item.state) && item.verificationEvidenceFingerprint === null) return false
  if (
    ['verified', 'closed'].includes(item.state) &&
    (
      item.reportAuditActionId === null ||
      item.reportAuditEvidenceId === null ||
      item.verificationAuditActionId === null ||
      item.verificationAuditEvidenceId === null
    )
  ) return false
  if (item.reportEvidenceFingerprint !== null && item.reportEvidenceFingerprint === item.verificationEvidenceFingerprint) {
    return false
  }
  if (item.state === 'closed' && item.finalOutcome !== 'verified') return false
  if (item.state === 'archived' && item.finalOutcome !== 'historical-unverifiable') return false
  if (['failed', 'cancelled'].includes(item.state) && item.finalOutcome !== item.state) return false
  if (['blocked', 'failed', 'cancelled'].includes(item.state) && item.reasonFingerprint === null) return false
  return true
}

function caminhoPortatilValido(value) {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 500 &&
    !isAbsolute(value) &&
    !value.split(/[\\/]/).includes('..') &&
    !value.includes('\\')
}

function referenciaMelhoriaValida(value) {
  const base = Boolean(
    value &&
    ['portable-entry', 'source-file'].includes(value.kind) &&
    caminhoPortatilValido(value.path) &&
    HASH_SHA256.test(value.semanticFingerprint ?? '')
  )
  if (!base) return false
  if (value.kind === 'portable-entry') {
    return typeof value.collection === 'string' && value.collection.length > 0 && value.collection.length <= 80 &&
      typeof value.entryId === 'string' && value.entryId.startsWith('improvement-') &&
      value.contentFingerprint === null
  }
  return value.collection === null && value.entryId === null &&
    HASH_SHA256.test(value.contentFingerprint ?? '') &&
    reciboImplementacaoValido(value.implementationReceipt)
}

function reciboImplementacaoValido(value) {
  return Boolean(
    value &&
    HASH_SHA256.test(value.sessionFingerprint ?? '') &&
    typeof value.mutationActionId === 'string' && value.mutationActionId.startsWith('audit-action-') &&
    typeof value.mutationEvidenceId === 'string' && value.mutationEvidenceId.startsWith('audit-evidence-') &&
    HASH_SHA256.test(value.mutationActionFingerprint ?? '') &&
    HASH_SHA256.test(value.mutationEvidenceFingerprint ?? '') &&
    typeof value.verificationActionId === 'string' && value.verificationActionId.startsWith('audit-action-') &&
    typeof value.verificationEvidenceId === 'string' && value.verificationEvidenceId.startsWith('audit-evidence-') &&
    HASH_SHA256.test(value.verificationActionFingerprint ?? '') &&
    HASH_SHA256.test(value.verificationEvidenceFingerprint ?? '') &&
    HASH_SHA256.test(value.targetFingerprint ?? '') &&
    dataValida(value.verifiedAt)
  )
}

function readbackMelhoriaValido(value) {
  return Boolean(
    value &&
    value.verified === true &&
    typeof value.version === 'string' && value.version.length > 0 && value.version.length <= 80 &&
    HASH_SHA256.test(value.payloadFingerprint ?? '') &&
    HASH_SHA256.test(value.artifactFingerprint ?? '') &&
    dataValida(value.verifiedAt)
  )
}

function readbackCarregadoMelhoriaValido(value) {
  return Boolean(
    value &&
    value.verified === true &&
    isAbsolute(value.root ?? '') &&
    typeof value.version === 'string' && value.version.length > 0 && value.version.length <= 80 &&
    HASH_SHA256.test(value.payloadFingerprint ?? '') &&
    HASH_SHA256.test(value.artifactFingerprint ?? '') &&
    HASH_SHA256.test(value.verificationFingerprint ?? '') &&
    dataValida(value.verifiedAt)
  )
}

function supersessaoMelhoriaValida(value) {
  return Boolean(
    value &&
    value.proof === 'explicit-merged-candidate' &&
    typeof value.replacementCandidateId === 'string' && value.replacementCandidateId.startsWith('improvement-') &&
    typeof value.canonicalEntryId === 'string' && value.canonicalEntryId.startsWith('improvement-') &&
    caminhoPortatilValido(value.path) &&
    typeof value.collection === 'string' && value.collection.length > 0 && value.collection.length <= 80 &&
    HASH_SHA256.test(value.semanticFingerprint ?? '') &&
    HASH_SHA256.test(value.artifactFingerprint ?? '') &&
    typeof value.version === 'string' && value.version.length > 0 && value.version.length <= 80 &&
    HASH_SHA256.test(value.payloadFingerprint ?? '') &&
    dataValida(value.verifiedAt)
  )
}

function melhoriaValida(item) {
  const base = Boolean(
    item &&
    item.lifecycleVersion === 2 &&
    typeof item.id === 'string' && item.id.startsWith('improvement-') &&
    HASH_SHA256.test(item.fingerprint ?? '') &&
    typeof item.category === 'string' && item.category.length > 0 && item.category.length <= 80 &&
    typeof item.destination === 'string' && item.destination.length > 0 && item.destination.length <= 80 &&
    typeof item.statement === 'string' && item.statement.length > 0 && item.statement.length <= 500 &&
    Array.isArray(item.sourceRefs) &&
    item.sourceRefs.length <= MAX_IMPROVEMENT_SOURCE_REFS &&
    item.sourceRefs.every(sourceRefValida) &&
    new Set(item.sourceRefs.map(chaveSourceRef)).size === item.sourceRefs.length &&
    IMPROVEMENT_STATES.has(item.status) &&
    Number.isInteger(item.occurrences) && item.occurrences >= 1 &&
    (item.artifact === null || (typeof item.artifact === 'string' && item.artifact.length <= 500)) &&
    (item.artifactRef === null || referenciaMelhoriaValida(item.artifactRef)) &&
    (item.materializedAt === null || dataValida(item.materializedAt)) &&
    (item.installedReadback === null || readbackMelhoriaValido(item.installedReadback)) &&
    (item.loadedReadback === null || readbackCarregadoMelhoriaValido(item.loadedReadback)) &&
    (item.supersededBy === null || supersessaoMelhoriaValida(item.supersededBy)) &&
    Array.isArray(item.transitionHistory) && item.transitionHistory.length > 0 &&
    item.transitionHistory.every((transition) =>
      IMPROVEMENT_STATES.has(transition.to) &&
      dataValida(transition.recordedAt)
    ) &&
    dataValida(item.createdAt) &&
    dataValida(item.updatedAt)
  )
  if (!base || item.transitionHistory.at(-1)?.to !== item.status) return false
  if (item.status === 'observing' && item.occurrences >= 2) return false
  if (item.status === 'ready' && item.occurrences < 2) return false
  if (['observing', 'ready'].includes(item.status)) {
    return item.artifact === null && item.artifactRef === null && item.materializedAt === null &&
      item.installedReadback === null && item.supersededBy === null
      && item.loadedReadback === null
  }
  if (item.status === 'implementation-required') {
    return typeof item.artifact === 'string' && item.artifact.length > 0 &&
      item.artifactRef === null && item.materializedAt === null && item.installedReadback === null &&
      item.loadedReadback === null && item.supersededBy === null
  }
  if (!referenciaMelhoriaValida(item.artifactRef) || item.artifact !== item.artifactRef.path || !dataValida(item.materializedAt)) {
    return false
  }
  if (item.status === 'materialized-pending-release') {
    return item.installedReadback === null && item.loadedReadback === null && item.supersededBy === null
  }
  if (item.status === 'installed-verified') {
    return readbackMelhoriaValido(item.installedReadback) && item.loadedReadback === null && item.supersededBy === null
  }
  if (item.status === 'loaded-verified') {
    return readbackMelhoriaValido(item.installedReadback) &&
      readbackCarregadoMelhoriaValido(item.loadedReadback) &&
      item.loadedReadback.version === item.installedReadback.version &&
      item.loadedReadback.payloadFingerprint === item.installedReadback.payloadFingerprint &&
      item.loadedReadback.artifactFingerprint === item.installedReadback.artifactFingerprint &&
      item.supersededBy === null
  }
  return item.artifactRef.kind === 'portable-entry' &&
    item.installedReadback === null &&
    item.loadedReadback === null &&
    supersessaoMelhoriaValida(item.supersededBy) &&
    item.artifactRef.semanticFingerprint === fingerprintSemanticoMelhoria(item) &&
    item.supersededBy.replacementCandidateId !== item.id &&
    item.supersededBy.canonicalEntryId === item.artifactRef.entryId &&
    item.supersededBy.path === item.artifactRef.path &&
    item.supersededBy.collection === item.artifactRef.collection &&
    item.supersededBy.semanticFingerprint !== item.artifactRef.semanticFingerprint
}

function valido(store, path) {
  if (
    store?.schemaVersion !== 1 ||
    store.store?.id !== 'omni-local-operational-cycle' ||
    !dataValida(store.store.createdAt) ||
    !dataValida(store.store.updatedAt) ||
    !Array.isArray(store.sessions) ||
    !Array.isArray(store.delegations) ||
    !store.delegations.every(delegacaoValida) ||
    !Array.isArray(store.events) ||
    !Array.isArray(store.improvementCandidates) ||
    !store.improvementCandidates.every(melhoriaValida)
  ) throw Object.assign(new Error(`Ciclo operacional fora do contrato v1: ${path}`), {
    code: 'OMNI_CICLO_FORA_DO_CONTRATO'
  })
}

async function travar(casa) {
  const directory = join(casa, 'runs')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'operational-cycle.lock')
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const handle = await open(path, 'wx')
      return async () => {
        await handle.close()
        await unlink(path).catch(() => undefined)
      }
    } catch (error) {
      // On Windows a simultaneous close/unlink can surface as EPERM instead of
      // EEXIST. It is contention on this exact lock path, not a permission grant;
      // retry it under the same bounded lease protocol.
      if (!['EEXIST', 'EPERM'].includes(error?.code)) throw error
      const age = Date.now() - (await stat(path).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs
      if (age > 10_000) await unlink(path).catch(() => undefined)
      await new Promise((resolveWait) => setTimeout(resolveWait, 50))
    }
  }
  throw Object.assign(new Error('O ciclo operacional esta ocupado por outra escrita.'), {
    code: 'OMNI_CICLO_TRAVA_OCUPADA'
  })
}

// EN5.4 r5 (trava do ciclo): o ciclo é lido de uma vez só e de forma síncrona. Assim nenhum leitor
// deste processo deixa o arquivo aberto entre voltas do laço de eventos (no Windows, o rename do
// gravador falha com EPERM enquanto houver leitor com o arquivo aberto), e quem segura a trava não
// espera idas e voltas pelo threadpool. `bruto` é o texto lido, para saber se a migração mudou algo.
function carregar(casa) {
  const path = caminhoDoCiclo(casa)
  let bruto
  try {
    bruto = readFileSync(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { store: vazio(), initialized: true, bruto: null }
    throw error
  }
  const store = migrarMelhoriasLegadas(migrarDelegacoesLegadas(JSON.parse(bruto)))
  if (store.schemaVersion > OPERATIONAL_CYCLE_SCHEMA_VERSION) {
    throw Object.assign(new Error(`Ciclo operacional v${store.schemaVersion} e mais novo que este plugin.`), {
      code: 'OMNI_CICLO_CONTRATO_FUTURO'
    })
  }
  valido(store, path)
  return { store, initialized: false, bruto }
}

// A migração de legado, feita em memória, mudou o conteúdo lido: só aí a leitura precisa regravar.
function migracaoMudouOCiclo({ store, bruto }) {
  return bruto !== null && JSON.stringify(store) !== JSON.stringify(JSON.parse(bruto))
}

const CONTENCAO_NO_RENAME = new Set(['EPERM', 'EBUSY', 'EACCES'])
// O mesmo teto de escreverAtomico (casa/projecao.mjs) e do LocalJsonStore.
const ESPERA_MAXIMA_DO_RENAME_MS = 2_000

// Escrita atômica: temporário e rename. Quem lê o ciclo sem a trava (contexto do turno, árbitro,
// registro de entidades) pode estar com o arquivo aberto, e no Windows o rename falha com EPERM até
// ele fechar. O gravador espera o leitor soltar por pouco tempo, sem bloquear o laço de eventos,
// porque o leitor pode estar neste mesmo processo.
async function salvar(casa, store) {
  const path = caminhoDoCiclo(casa)
  const temporary = `${path}.${process.pid}.novo`
  store.store.updatedAt = agora()
  valido(store, path)
  writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  const limite = Date.now() + ESPERA_MAXIMA_DO_RENAME_MS
  for (;;) {
    try {
      renameSync(temporary, path)
      return
    } catch (error) {
      if (!CONTENCAO_NO_RENAME.has(error?.code) || Date.now() >= limite) throw error
      await new Promise((resolveWait) => setTimeout(resolveWait, 15))
    }
  }
}

async function alterar(casa, mutate) {
  // O contrato é arquivo do plugin, não estado da casa: é lido antes de tomar a trava.
  const policy = await contrato()
  const release = await travar(casa)
  try {
    const loaded = carregar(casa)
    const result = await mutate(loaded.store, policy)
    await salvar(casa, loaded.store)
    return result
  } finally {
    await release()
  }
}

// Ler não grava (V30, EN1.6): só persiste quando a migração de legado muda o conteúdo lido.
// Leitura que nunca grava (EN3.2; G3 "ler não grava"): migra só em memória e valida, sem travar,
// sem regravar e sem criar o arquivo. lerCicloOperacional, abaixo, regrava quando a migração muda.
export async function lerCicloOperacionalSemGravar(casa) {
  const { store } = carregar(casa)
  return { fonte: caminhoDoCiclo(casa), store }
}

// Ler não toma a trava de escrita (EN5.4 r5). O gravador troca o arquivo inteiro por rename, então a
// leitura sem trava vê o ciclo anterior ou o novo, como lerCicloOperacionalSemGravar. Tomar a trava só
// para ler punha o árbitro de automações (3 a 4 leituras por evento do hook, uma delas segurando a
// trava das falhas) na fila dos gravadores: com a CPU disputada, a fila passava dos 2 s da trava e o
// turno saía DEGRADADO com OMNI_CICLO_TRAVA_OCUPADA. Só a leitura cuja migração de legado muda o
// conteúdo toma a trava, e relê o ciclo dentro dela: o gravador pode ter trocado o arquivo enquanto
// ela esperava, e regravar o que foi lido fora apagaria essa escrita.
export async function lerCicloOperacional(casa) {
  const lido = carregar(casa)
  if (!migracaoMudouOCiclo(lido)) return lido.store
  const release = await travar(casa)
  try {
    const atual = carregar(casa)
    if (migracaoMudouOCiclo(atual)) await salvar(casa, atual.store)
    return atual.store
  } finally {
    await release()
  }
}

// EN5.3 (AC30): o tipo do envelope pelo eventType do ciclo; o que não é fala, ferramenta, parada nem
// delegação é evento do sistema.
function tipoDoEnvelope(eventType) {
  if (eventType === 'user-prompt') return 'fala'
  if (/^tool[-_]/.test(eventType)) return 'ferramenta'
  if (eventType === 'stop') return 'parada'
  if (/^(?:subagent|delegation)[-_]/.test(eventType)) return 'delegacao'
  return 'sistema'
}

// EN5.3: o envelope v2 do evento. A porta de percepção decide origem, projeto e identidade e os passa
// prontos; quem grava direto (legado) sai com autor desconhecido e projeto não consultado: o ciclo
// nunca adivinha projeto pelo cwd. Envelope fora do contrato não derruba a gravação: o evento fica com o
// motivo da rejeição (P1).
function envelopeDoEvento(input, eventType, evidenceFingerprint, recordedAt) {
  const projeto = idOpaco(input?.projectId)
  const projetoEstado = projeto && input?.projectState === 'resolvido'
    ? 'resolvido'
    : (['ambiguo-pendente', 'desconhecido-pendente'].includes(input?.projectState) ? input.projectState : 'nao-consultado')
  const toolUseId = idOpaco(input?.toolUseId)
  return envelopeValidado({
    id: idOpaco(input?.envelopeId) ?? `${input?.channel ?? 'claude-code'}:evidencia:${evidenceFingerprint}`,
    identidade: ['nativa', 'ocorrencia', 'incerta'].includes(input?.identity) ? input.identity : (input?.evidenceId ? 'ocorrencia' : 'incerta'),
    canal: input?.channel ?? 'claude-code',
    tipo: tipoDoEnvelope(eventType),
    maquina: input?.machine ?? maquinaDoContrato(),
    sessao: idOpaco(input?.sessionId),
    projeto: projetoEstado === 'resolvido' ? projeto : null,
    projetoEstado,
    produtor: produtorDoPlugin('runtime/ciclo-operacional.mjs'),
    refs: toolUseId ? [{ tipo: 'tool-use', valor: toolUseId }] : [],
    registradoEm: recordedAt,
    autor: input?.author ?? { tipo: 'desconhecido', fronteira: null },
    involucro: input?.wrapper ?? null,
    digital: typeof input?.digest === 'string' ? input.digest : null
  })
}

// O id do envelope não entra: o evento já o carrega como evidenceFingerprint (hash do evidenceId, que
// é o id do envelope quando vem da porta). Nulos ficam de fora.
function percepcaoCompacta(envelope) {
  return {
    maquina: envelope.maquina,
    versao: envelope.produtor.versao,
    projetoEstado: envelope.projetoEstado,
    ...(envelope.projeto ? { projeto: envelope.projeto } : {}),
    identidade: envelope.identidade,
    autor: envelope.autor.tipo,
    ...(envelope.involucro ? { involucro: envelope.involucro } : {})
  }
}

// EN5.5 (B, C): o banco das missões, para a regra pura de missao-projeto.mjs. Só é aberto quando a sessão
// volta a um projeto que não está inteiro no estacionamento, quando um estacionado passa do limite ou
// quando o dono pede para retomar uma missão pelo ID (e, com a recuperação pendente, a cada evento da
// sessão até o banco responder): nunca em todo evento. Lido dentro da trava do ciclo, para a
// decisão e a gravação do ciclo verem o mesmo estado; ninguém segura o banco esperando a trava do ciclo
// (a sincronização lê o ciclo e solta a trava antes de abrir o banco), então a ordem é sempre ciclo →
// banco. Banco fora do ar: anota e responde { ok: false } (rodada 3, b: a regra conserva o que tem).
function missoesDoBanco(casa) {
  return {
    recuperar: (pedido) => {
      try {
        return { ok: true, linha: comBancoDaCasa(casa, 'omni', (db) => lerMissao(db, pedido)) }
      } catch (erro) {
        registrarDegradacao(casa, 'missoes.recuperar', erro)
        return { ok: false }
      }
    },
    // EN5.5 (rodada 3, a): o lease da adoção é adquirido no omni.db (transação com compare-and-set).
    adquirir: (pedido) => {
      try {
        return comBancoDaCasa(casa, 'omni', (db) => adquirirLeaseDaMissao(db, pedido))
      } catch (erro) {
        registrarDegradacao(casa, 'missoes.adquirir-lease', erro)
        return { ok: false, motivo: 'banco-fora' }
      }
    },
    guardar: (missao) => {
      try {
        const gravacao = comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, [missao]))
        return gravacao.aplicadas + gravacao.duplicadas === 1
      } catch (erro) {
        registrarDegradacao(casa, 'missoes.guardar-estacionada', erro)
        return false
      }
    },
    // EN5.5b (K8, perda do lease): campos locais divergentes viram conflito explícito na linha alheia.
    conflito: (pedido) => {
      try {
        return comBancoDaCasa(casa, 'omni', (db) => registrarConflitoDaMissao(db, pedido))
      } catch (erro) {
        registrarDegradacao(casa, 'missoes.registrar-conflito', erro)
        return { ok: false }
      }
    },
    // EN5.5b (K4): vínculo da sessão à missão, sem lease.
    vincular: (pedido) => {
      try {
        return comBancoDaCasa(casa, 'omni', (db) => vincularSessaoAMissao(db, pedido))
      } catch (erro) {
        registrarDegradacao(casa, 'missoes.vincular-sessao', erro)
        return { ok: false }
      }
    }
  }
}

export async function observarEvento(casa, input, { at } = {}) {
  const eventType = textoSeguro(input?.eventType, 60)
  if (!eventType) return { result: 'ignored', reason: 'event-type' }
  const recordedAt = agora(at)
  const sessionFingerprint = hash(input?.sessionId || 'session-unknown')
  const evidenceFingerprint = hash(input?.evidenceId || `${eventType}:${sessionFingerprint}:${recordedAt}`)
  const summary = textoSeguro(input?.summary)
  const envelope = envelopeDoEvento(input, eventType, evidenceFingerprint, recordedAt)
  const projectId = envelope.ok && envelope.envelope.projetoEstado === 'resolvido' ? envelope.envelope.projeto : null
  return alterar(casa, (store, policy) => {
    if (store.events.some((item) => item.evidenceFingerprint === evidenceFingerprint)) {
      return { result: 'duplicate', event: null }
    }
    const event = {
      id: `event-${randomUUID()}`,
      eventType,
      sessionFingerprint,
      evidenceFingerprint,
      // EN5.3 (P2, P12): a cobertura da varredura segue pelo conteúdo, separada da identidade do evento
      ...(input?.coverageId ? { coverageFingerprint: hash(input.coverageId) } : {}),
      status: textoSeguro(input?.status, 40) ?? 'observed',
      toolName: textoSeguro(input?.toolName, 100),
      summary,
      durationMs: Number.isFinite(input?.durationMs) && input.durationMs >= 0 ? Math.round(input.durationMs) : null,
      recordedAt,
      // EN5.3: o que a percepção decidiu fica no evento em forma compacta (o envelope inteiro triplicava
      // o arquivo, lido e regravado no caminho quente); o envelope completo volta a quem grava
      percepcao: envelope.ok ? percepcaoCompacta(envelope.envelope) : null,
      ...(envelope.ok ? {} : { envelopeRejection: envelope.erros.slice(0, 10) })
    }
    store.events = [...store.events, event].slice(-policy.eventRetention)
    const existing = store.sessions.find((item) => item.sessionFingerprint === sessionFingerprint)
    // EN5.3 (C4): a sessão guarda o projeto resolvido pelo registro (nunca o caminho como identidade) e
    // segue o ÚLTIMO resolvido. Sem projeto, ganha o resolvido. Ao trocar de projeto (cwd de Alfa para
    // Beta), o estado vivo do anterior sai do registro vivo para Alfa não vazar em Beta. Envelope ambíguo
    // ou desconhecido não traz projectId, então não mexe em nada.
    // EN5.5 (NM06): sair do registro vivo é ESTACIONAR, não apagar. O estado de Alfa vai para
    // parkedProjects com a missão (ID e geração) e sem lease; voltar a Alfa retoma o mesmo ID com a geração
    // seguinte; projeto novo ganha missão própria (runtime/missao-projeto.mjs).
    // EN5.5 (B): projeto que saiu do estacionamento inteiro volta pelo banco (missoesDoBanco).
    // EN5.5b: a volta a projeto adquire o lease no omni.db antes de a sessão assumir geração e lease.
    const banco = missoesDoBanco(casa)
    const troca = existing ? trocarProjetoDaSessao(existing, projectId, recordedAt, banco) : null
    const session = existing ?? {
      id: `session-${randomUUID()}`,
      sessionFingerprint,
      projectId,
      cwdFingerprint: hash(input?.cwd || ''),
      objective: null,
      currentStep: null,
      openTasks: [],
      dueAt: null,
      nextAction: null,
      lastMovementAt: recordedAt,
      state: 'active',
      startedAt: recordedAt,
      updatedAt: recordedAt
    }
    // EN5.5: sessão nova nasce com a missão viva (id de hoje, geração 1, lease desde o início).
    if (!existing) trocarProjetoDaSessao(session, projectId, recordedAt, banco)
    session.updatedAt = recordedAt
    session.lastMovementAt = recordedAt
    // EN5.5 (rodada 3, b): volta a projeto leve com o banco fora deixou a recuperação pendente; cada evento
    // da sessão tenta de novo, antes do objetivo do pedido.
    if (existing && session.recoveryPending) recuperarPendente(session, recordedAt, banco)
    // EN5.5b (item 7): no pedido do dono, a sessão que segue no mesmo projeto confere a posse da missão viva
    // no omni.db; se outra sessão a adotou, ela para de gravar e executar sobre ela e abre missão própria.
    if (eventType === 'user-prompt' && existing && (troca?.acao === 'mantida' || troca?.acao === 'ganhou-projeto')) conferirPosse(session, recordedAt, banco)
    // EN5.5 (C): o dono pediu, pelo comando de retomada, uma missão ativa do projeto do turno; a sessão sem
    // missão própria a adota se o banco lhe der o lease. Antes do objetivo do pedido, que manda.
    if (eventType === 'user-prompt') {
      // EN5.5 (rodada 3, c): só o comando estruturado transfere; o ID é conferido de novo aqui.
      const pedida = typeof input?.missionResumeRequest === 'string' ? comandoDeRetomada(`retomar ${input.missionResumeRequest}`) : null
      // G6 (S3): a missão retomada pelo comando do dono é escolha explícita dele: o objetivo dela conta como
      // declarado (nem o próprio comando de retomada nem os pedidos seguintes o superam).
      if (pedida && adotarMissaoPedida(session, pedida, projectId, recordedAt, banco) && session.objective) objetivoEscolhidoPeloDono(session)
    }
    // EN5.5b: a aquisição no banco pode ter gravado um instante posterior ao do evento (relógio do banco à
    // frente); a sessão não grava com instante anterior ao da própria posse, senão a varredura seria
    // descartada como velha.
    if (typeof session.lease?.acquiredAt === 'string' && session.lease.acquiredAt > session.updatedAt) {
      session.updatedAt = session.lease.acquiredAt
      session.lastMovementAt = session.lease.acquiredAt
    }
    if (eventType === 'user-prompt' && summary) {
      session.currentStep = summary
      // Objetivo explicito ("meu objetivo e...") sempre manda. Sem ele, o
      // primeiro pedido real da sessao vira o objetivo e nao e sobrescrito
      // pelos pedidos seguintes; assim toda sessao com trabalho ganha alvo.
      // EN5.5b (K22): objetivo declarado que troca o anterior vai com motivo; a loja guarda a versão anterior.
      const objective = textoSeguro(input?.objective, 240)
      if (objective && session.objective && session.objective !== objective) session.objectiveReason = 'objetivo-declarado-pelo-dono'
      if (objective) {
        session.objective = objective
        objetivoEscolhidoPeloDono(session)
      } else if (!session.recoveryPending) {
        // EN5.5 (rodada 3, b): com a recuperação pendente, o primeiro pedido não vira objetivo: o objetivo é o
        // da missão que vai voltar do banco.
        const fallback = textoSeguro(input?.objectiveFallback, 240)
        if (fallback && !session.objective) {
          session.objective = fallback
          session.inferredObjectiveFingerprint = hash(fallback)
        }
        // G6 (S3): o objetivo inferido (o primeiro pedido, sem objetivo declarado) continua sendo a identidade da
        // missão, mas um pedido de trabalho mais novo do dono o SUPERA: o turno deixa de mostrá-lo como
        // "Objetivo vivo" (contexto.mjs). A marca é a digital do objetivo superado, então some sozinha quando o
        // objetivo muda (troca de projeto, retomada, objetivo declarado). Só o inferido é superado.
        else if (fallback && fallback !== session.objective && objetivoInferido(session)) {
          session.supersededObjectiveFingerprint = hash(session.objective)
        }
      }
      // Prazo e proxima acao alimentam o eixo de tempo das missoes.
      const dueAt = typeof input?.dueAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(input.dueAt) && !Number.isNaN(Date.parse(input.dueAt))
        ? new Date(input.dueAt).toISOString()
        : null
      if (dueAt) session.dueAt = dueAt
      const nextAction = textoSeguro(input?.nextAction, 240)
      if (nextAction) session.nextAction = nextAction
    }
    if (eventType === 'stop') session.state = 'waiting-user'
    // EN5.5 (K5): fechar a sessão não conclui a missão. O estado de antes do fechamento fica na sessão
    // (só na transição para fechada; um segundo session-end não o apaga) e a sincronização grava a missão
    // nesse estado, sem lease e sem closedAt (sincronizacao-missoes-duraveis.mjs).
    if (eventType === 'session-end') {
      if (session.state !== 'closed') session.stateBeforeClose = session.state
      session.state = 'closed'
    }
    if (!existing) store.sessions = [...store.sessions, session].slice(-policy.sessionRetention)
    return { result: 'recorded', event, session, envelope: envelope.envelope }
  })
}

function evidenciaObrigatoria(input, state) {
  const reasonState = ['blocked', 'failed', 'cancelled', 'archived'].includes(state)
  const reason = reasonState
    ? textoIntegralSeguro(input?.reason ?? input?.summary, `Motivo do estado ${state}`, 2000, { required: true })
    : null
  if (reasonState && !reason) throw new Error(`Estado ${state} exige motivo seguro.`)
  const evidence = input?.evidence === undefined
    ? reason
    : textoIntegralSeguro(input.evidence, `Evidencia do estado ${state}`, 2000, { required: true })
  if (!evidence) throw new Error(`Estado ${state} exige evidencia explicita.`)
  return { evidenceFingerprint: hash(evidence), reason }
}

function registrarPreparacaoMaterial(item, input) {
  const checkpoint = textoIntegralSeguro(input?.checkpoint, 'Checkpoint', 2000)
  const rollback = textoIntegralSeguro(input?.rollback, 'Rollback ou compensacao', 2000)
  if (checkpoint) item.checkpointFingerprint = hash(checkpoint)
  if (rollback) item.rollbackFingerprint = hash(rollback)
}

function recusarOutroExecutor(item, input) {
  const executorRef = textoIntegralSeguro(input?.executorRef, 'Identificador do executor', 500)
  if (executorRef && item.agentFingerprint !== null && item.agentFingerprint !== hash(executorRef)) {
    throw Object.assign(new Error('Delegacao ja esta vinculada a outro executor.'), {
      code: 'OMNI_DELEGACAO_OUTRO_EXECUTOR'
    })
  }
}

function aplicarTransicao(item, state, input, policy, timestamp) {
  if (!policy.delegation.states.includes(state)) {
    throw new Error(`Estado de delegacao invalido: ${state}`)
  }
  if (item.state === state) {
    // Dois inícios que leram `visible` juntos: o segundo executor não vira duplicata do primeiro.
    if (state === 'running') recusarOutroExecutor(item, input)
    return { result: 'duplicate', delegation: item }
  }
  const allowed = policy.delegation.transitions[item.state] ?? []
  if (!allowed.includes(state)) {
    throw new Error(`Transicao de delegacao invalida: ${item.state} -> ${state}`)
  }
  // O relato só vale do executor que iniciou a delegação (EN3.1): outro executor é recusado antes
  // de qualquer gravação, como o segundo início.
  if (state === 'reported') recusarOutroExecutor(item, input)

  let evidenceFingerprint = null
  let reason = null
  if (state === 'verified') {
    if (input?.evidence !== undefined) {
      throw new Error('Estado verified nao aceita evidencia textual; use acao e evidencia verificadas da auditoria.')
    }
    if (input?.auditProof?.result !== 'verified') {
      throw new Error('Estado verified exige acao e evidencia reais da auditoria.')
    }
    evidenceFingerprint = input.auditProof.verificationEvidence.fingerprint
  } else if (policy.delegation.evidenceRequiredFor.includes(state)) {
    ({ evidenceFingerprint, reason } = evidenciaObrigatoria(input, state))
  }
  const summary = ['reported', 'verified'].includes(state)
    ? textoSeguro(input?.summary, 500)
    : null
  if (['reported', 'verified'].includes(state) && !summary) {
    throw new Error(`Estado ${state} exige resumo seguro.`)
  }

  const previous = item.state
  registrarPreparacaoMaterial(item, input)
  if (state === 'visible') {
    item.visiblePromptConfirmed = true
    item.visibilityEvidenceFingerprint = evidenceFingerprint
  }
  if (state === 'running') {
    recusarOutroExecutor(item, input)
    const executorRef = textoIntegralSeguro(input?.executorRef, 'Identificador do executor', 500)
    if (executorRef) item.agentFingerprint = hash(executorRef)
    item.executionEvidenceFingerprint = evidenceFingerprint
    item.reasonFingerprint = null
  }
  if (state === 'reported') {
    item.reportEvidenceFingerprint = evidenceFingerprint
    item.evidenceFingerprint = evidenceFingerprint
    item.resultSummary = summary
    item.reportAuditActionId = input?.auditActionId ?? null
    item.reportAuditEvidenceId = input?.auditEvidenceId ?? null
  }
  if (state === 'verified') {
    if (evidenceFingerprint === item.reportEvidenceFingerprint) {
      throw new Error('Verificacao exige evidencia independente do relato do executor.')
    }
    item.verificationEvidenceFingerprint = evidenceFingerprint
    item.verificationSummary = summary
    item.verificationAuditActionId = input.auditProof.verificationAction.id
    item.verificationAuditEvidenceId = input.auditProof.verificationEvidence.id
    item.legacyUnverified = false
  }
  if (['blocked', 'failed', 'cancelled', 'archived'].includes(state)) {
    item.reasonFingerprint = hash(reason)
  }
  if (state === 'closed') item.finalOutcome = 'verified'
  if (state === 'failed' || state === 'cancelled') item.finalOutcome = state
  if (state === 'archived') {
    item.finalOutcome = 'historical-unverifiable'
    item.legacyUnverified = true
    item.verificationEvidenceFingerprint = null
    item.verificationSummary = null
    item.verificationAuditActionId = null
    item.verificationAuditEvidenceId = null
  }

  item.state = state
  item.updatedAt = timestamp
  // `correlated-start`: o início veio com correlação positiva do executor (EN3.1). Valor novo
  // no campo livre `kind`, que o validador não enumera; a raiz anterior lê e regrava igual.
  // `host-confirmed-termination`: o cancelamento pedido teve o término confirmado pelo host (X11).
  item.transitionHistory = [...item.transitionHistory, {
    from: previous,
    to: state,
    evidenceFingerprint,
    kind: state === 'verified'
      ? 'audit-verified-transition'
      : state === 'running' && input?.correlatedStart === true
        ? 'correlated-start'
        : state === 'cancelled' && input?.hostConfirmedTermination === true
          ? 'host-confirmed-termination'
          : 'explicit-transition',
    recordedAt: timestamp
  }].slice(-50)
  return { result: state, delegation: item }
}

function delegacaoPreparada(input, prompt, target, timestamp, policy) {
  const authorityEnvelope = criarEnvelopeAutoridade(input, prompt, target, policy.authority)
  const promptFingerprint = hash(prompt)
  return {
    lifecycleVersion: 2,
    id: `delegation-${randomUUID()}`,
    sessionFingerprint: hash(input?.sessionId || 'session-unknown'),
    agentFingerprint: null,
    target,
    promptSummary: `Prompt de delegacao preparado (${prompt.length} caracteres)`,
    promptFingerprint,
    state: 'prepared',
    visiblePromptConfirmed: false,
    visibilityEvidenceFingerprint: null,
    executionEvidenceFingerprint: null,
    reportEvidenceFingerprint: null,
    verificationEvidenceFingerprint: null,
    evidenceFingerprint: null,
    reasonFingerprint: null,
    checkpointFingerprint: null,
    rollbackFingerprint: null,
    correlationFingerprint: input?.idempotencyKey
      ? hash(textoIntegralSeguro(input.idempotencyKey, 'Chave de idempotencia', 500, { required: true }))
      : null,
    reportAuditActionId: null,
    reportAuditEvidenceId: null,
    verificationAuditActionId: null,
    verificationAuditEvidenceId: null,
    authorityEnvelope,
    authorityFingerprint: authorityEnvelope.fingerprint,
    resultSummary: null,
    verificationSummary: null,
    finalOutcome: null,
    legacyUnverified: false,
    transitionHistory: [{
      from: null,
      to: 'prepared',
      evidenceFingerprint: promptFingerprint,
      kind: 'briefing-prepared',
      recordedAt: timestamp
    }],
    createdAt: timestamp,
    updatedAt: timestamp
  }
}

function fingerprintAutoridadePermanente(policy) {
  return hash(JSON.stringify(policy.authority.standingSelfCorrection))
}

export async function resolverAutoridadePermanenteAutocorrecao({
  destinationCapability,
  effectClasses,
  risk
} = {}) {
  const policy = await contrato()
  const grant = policy.authority.standingSelfCorrection
  if (!grant.destinationCapabilities.includes(destinationCapability)) {
    throw new Error('Capacidade fora da autoridade permanente de autocorrecao.')
  }
  if (!Array.isArray(effectClasses) || effectClasses.some((item) => !grant.allowedEffectClasses.includes(item))) {
    throw new Error('Efeito fora da autoridade permanente de autocorrecao.')
  }
  for (const field of ['reversibility', 'reach', 'data', 'mode']) {
    if (!grant.allowedRisk[field].includes(risk?.[field])) {
      throw new Error('Risco fora da autoridade permanente de autocorrecao.')
    }
  }
  return {
    source: 'standing-authority',
    parentFingerprint: fingerprintAutoridadePermanente(policy),
    scope: grant.scope
  }
}

function validarAutoridadePai(store, input, policy) {
  const parentFingerprint = input?.authority?.parentFingerprint ?? null
  if (parentFingerprint === null) return
  if (input?.authority?.source === 'standing-authority') {
    const grant = policy.authority.standingSelfCorrection
    if (
      parentFingerprint !== fingerprintAutoridadePermanente(policy) ||
      !grant.destinationCapabilities.includes(input.target) ||
      !Array.isArray(input.authority.effects) ||
      input.authority.effects.some((item) => !grant.allowedEffectClasses.includes(item)) ||
      !['reversibility', 'reach', 'data', 'mode'].every((field) =>
        grant.allowedRisk[field].includes(input.authority.risk?.[field])
      )
    ) throw new Error('Envelope excede a autoridade permanente de autocorrecao.')
    return
  }
  const parent = store.delegations.find((candidate) =>
    candidate.authorityFingerprint === parentFingerprint &&
    candidate.legacyUnverified !== true &&
    candidate.authorityEnvelope?.inherited === true
  )
  if (!parent) {
    throw new Error('Fingerprint pai nao resolve uma autoridade herdavel existente neste ciclo.')
  }
}

function conflitoDeIdempotencia(item, proposed) {
  return item.promptFingerprint !== proposed.promptFingerprint ||
    item.target !== proposed.target ||
    fingerprintAutoridadeMaterial(item.authorityEnvelope) !==
      fingerprintAutoridadeMaterial(proposed.authorityEnvelope)
}

export async function prepararDelegacao(casa, input, { at } = {}) {
  const prompt = textoIntegralSeguro(input?.prompt, 'Prompt da delegacao', 12_000, { required: true })
  const target = textoIntegralSeguro(input?.target, 'Destino da delegacao', 500, { required: true })
  const timestamp = agora(at)
  return alterar(casa, (store, policy) => {
    validarAutoridadePai(store, input, policy)
    const item = delegacaoPreparada(input, prompt, target, timestamp, policy)
    store.delegations = [...store.delegations, item].slice(-policy.delegationRetention)
    return { result: 'prepared', delegation: item }
  })
}

export async function prepararDelegacaoIdempotente(casa, input, { at } = {}) {
  const prompt = textoIntegralSeguro(input?.prompt, 'Prompt da delegacao', 12_000, { required: true })
  const target = textoIntegralSeguro(input?.target, 'Destino da delegacao', 500, { required: true })
  const idempotencyKey = textoIntegralSeguro(
    input?.idempotencyKey,
    'Chave de idempotencia',
    500,
    { required: true }
  )
  const timestamp = agora(at)
  return alterar(casa, (store, policy) => {
    validarAutoridadePai(store, input, policy)
    const proposed = delegacaoPreparada({ ...input, idempotencyKey }, prompt, target, timestamp, policy)
    const item = store.delegations.find((candidate) =>
      candidate.sessionFingerprint === proposed.sessionFingerprint &&
      candidate.correlationFingerprint === proposed.correlationFingerprint &&
      candidate.legacyUnverified !== true
    )
    if (item && conflitoDeIdempotencia(item, proposed)) {
      throw new Error('Chave de idempotencia conflita com briefing, alvo ou autoridade material diferente.')
    }
    if (item) return { result: 'duplicate', delegation: item, created: false }
    store.delegations = [...store.delegations, proposed].slice(-policy.delegationRetention)
    return { result: 'prepared', delegation: proposed, created: true }
  })
}

export async function prepararDelegacaoVisivelIdempotente(casa, input, { at } = {}) {
  const prompt = textoIntegralSeguro(input?.prompt, 'Prompt da delegacao', 12_000, { required: true })
  const target = textoIntegralSeguro(input?.target, 'Destino da delegacao', 500, { required: true })
  const idempotencyKey = textoIntegralSeguro(
    input?.idempotencyKey,
    'Chave de idempotencia',
    500,
    { required: true }
  )
  const visibilityEvidence = textoIntegralSeguro(
    input?.visibilityEvidence,
    'Evidencia de visibilidade',
    2000,
    { required: true }
  )
  const timestamp = agora(at)
  return alterar(casa, (store, policy) => {
    validarAutoridadePai(store, input, policy)

    const proposed = delegacaoPreparada({ ...input, idempotencyKey }, prompt, target, timestamp, policy)
    let item = store.delegations.find((candidate) =>
      ['prepared', 'visible'].includes(candidate.state) &&
      candidate.sessionFingerprint === proposed.sessionFingerprint &&
      candidate.correlationFingerprint === proposed.correlationFingerprint &&
      candidate.legacyUnverified !== true
    )
    let created = false
    if (item && conflitoDeIdempotencia(item, proposed)) {
      throw new Error('Chave de idempotencia conflita com briefing, alvo ou autoridade material diferente.')
    }
    if (!item) {
      item = proposed
      store.delegations = [...store.delegations, item].slice(-policy.delegationRetention)
      created = true
    }
    if (item.state === 'visible') {
      return { result: 'duplicate', delegation: item, created }
    }
    const transition = aplicarTransicao(item, 'visible', {
      evidence: visibilityEvidence
    }, policy, timestamp)
    return { ...transition, created }
  })
}

export async function atualizarDelegacao(casa, id, state, input = {}, { at } = {}) {
  const timestamp = agora(at)
  return alterar(casa, async (store, policy) => {
    const item = store.delegations.find((candidate) => candidate.id === id)
    if (!item) throw new Error(`Delegacao inexistente: ${id}`)
    if (state !== 'verified') return aplicarTransicao(item, state, input, policy, timestamp)
    if (item.state !== 'reported') return aplicarTransicao(item, state, input, policy, timestamp)
    const auditActionId = textoIntegralSeguro(
      input?.auditActionId,
      'Acao de verificacao da auditoria',
      240,
      { required: true }
    )
    const auditEvidenceId = textoIntegralSeguro(
      input?.auditEvidenceId,
      'Evidencia de verificacao da auditoria',
      240,
      { required: true }
    )
    if (item.reportAuditActionId === null || item.reportAuditEvidenceId === null) {
      throw new Error('Delegacao sem relato vinculado a acao e evidencia reais da auditoria.')
    }
    const auditProof = await resolverVerificacaoDelegacaoAuditoria(casa, {
      sessionFingerprint: item.sessionFingerprint,
      reportActionId: item.reportAuditActionId,
      reportEvidenceId: item.reportAuditEvidenceId,
      verificationActionId: auditActionId,
      verificationEvidenceId: auditEvidenceId
    })
    if (auditProof.result !== 'verified') {
      throw new Error('Verificacao da delegacao nao e posterior ao relato, independente e do mesmo objeto auditado.')
    }
    return aplicarTransicao(item, state, { ...input, auditProof }, policy, timestamp)
  })
}

export async function renovarLeaseDelegacaoPendente(casa, id, { at } = {}) {
  const delegationId = textoIntegralSeguro(
    id,
    'Identificador da delegacao para renovacao',
    500,
    { required: true }
  )
  if (!delegationId.startsWith('delegation-')) {
    throw new Error('Identificador da delegacao para renovacao fora do contrato.')
  }
  const timestamp = agora(at)
  return alterar(casa, (store) => {
    const item = store.delegations.find((candidate) => candidate.id === delegationId) ?? null
    if (item === null) {
      return { result: 'not-found', delegation: null, renewed: false }
    }
    if (!['prepared', 'visible'].includes(item.state)) {
      return { result: 'not-pending', delegation: item, renewed: false }
    }
    if (Date.parse(timestamp) < Date.parse(item.updatedAt)) {
      return { result: 'stale-renewal', delegation: item, renewed: false }
    }
    item.updatedAt = timestamp
    return { result: 'renewed', delegation: item, renewed: true }
  })
}

export async function reconciliarDelegacoesOperacionais(casa, {
  activeDelegationIds = [],
  at
} = {}) {
  if (!Array.isArray(activeDelegationIds)) {
    throw new Error('Bindings ativos de delegacao precisam ser uma lista.')
  }
  const active = new Set(activeDelegationIds.map((id) => {
    const safe = textoIntegralSeguro(id, 'Identificador da delegacao ativa', 500, { required: true })
    if (!safe.startsWith('delegation-')) throw new Error('Identificador da delegacao ativa fora do contrato.')
    return safe
  }))
  const timestamp = agora(at)
  const timestampMs = Date.parse(timestamp)
  return alterar(casa, (store, policy) => {
    const result = {
      archived: store.delegations.filter((item) => item.state === 'archived').length,
      cancelled: 0,
      preservedActive: 0,
      unchanged: 0
    }
    const leaseMs = policy.delegation.orphanVisibleLeaseMinutes * 60_000
    for (const item of store.delegations) {
      if (!['prepared', 'visible'].includes(item.state)) {
        result.unchanged += 1
        continue
      }
      if (active.has(item.id)) {
        result.preservedActive += 1
        continue
      }
      if (timestampMs - Date.parse(item.updatedAt) < leaseMs) {
        result.unchanged += 1
        continue
      }
      aplicarTransicao(item, 'cancelled', {
        reason: 'Delegacao sem binding ativo apos o lease operacional.',
        evidence: `orphan-delegation-lease:${item.id}:${item.updatedAt}`
      }, policy, timestamp)
      result.cancelled += 1
    }
    return { result: result.cancelled > 0 || result.archived > 0 ? 'reconciled' : 'unchanged', ...result }
  })
}

// Cancelamento em dois tempos (EN3.1; r35 X11). Quem decide é `decidirCancelamentoDelegado`; estas
// duas funções só gravam o que ele decidiu. O pedido fica no registro vivo e o estado continua
// `running`: o executor real segue de pé até o host confirmar o término. O campo é novo e livre
// (o validador não o enumera e a migração o preserva); a raiz anterior lê e regrava igual.
export async function pedirCancelamentoDelegacao(casa, id, { reason, evidence } = {}, { at } = {}) {
  const motivo = textoIntegralSeguro(reason, 'Motivo do cancelamento', 2000, { required: true })
  const evidencia = evidence === undefined
    ? motivo
    : textoIntegralSeguro(evidence, 'Evidencia do cancelamento', 2000, { required: true })
  const timestamp = agora(at)
  return alterar(casa, (store) => {
    const item = store.delegations.find((candidate) => candidate.id === id) ?? null
    if (!item) return { result: 'not-found', delegation: null }
    if (item.state !== 'running') return { result: 'not-running', delegation: item }
    if (item.cancellationRequest) return { result: 'duplicate', delegation: item }
    item.cancellationRequest = {
      requestedAt: timestamp,
      reasonFingerprint: hash(motivo),
      evidenceFingerprint: hash(evidencia)
    }
    return { result: 'cancellation-requested', delegation: item }
  })
}

// O fim do executor vindo do host (SubagentStop) depois do pedido: grava `cancelled` com a marca
// do término confirmado. O efeito externo continua incerto até a leitura de volta (EN5.6).
export async function confirmarTerminacaoDelegacao(casa, id, { executorRef, hostEvent } = {}, { at } = {}) {
  const executor = textoIntegralSeguro(executorRef, 'Executor do termino', 500, { required: true })
  const evento = textoIntegralSeguro(hostEvent, 'Evento do host', 2000, { required: true })
  const timestamp = agora(at)
  return alterar(casa, (store, policy) => {
    const item = store.delegations.find((candidate) => candidate.id === id) ?? null
    if (!item) return { result: 'not-found', delegation: null }
    if (item.state !== 'running' || !item.cancellationRequest) {
      return { result: 'no-cancellation-request', delegation: item }
    }
    if (item.agentFingerprint === null || item.agentFingerprint !== hash(executor)) {
      throw Object.assign(new Error('Termino confirmado pertence a outro executor da delegacao.'), {
        code: 'OMNI_DELEGACAO_OUTRO_EXECUTOR'
      })
    }
    return aplicarTransicao(item, 'cancelled', {
      reason: 'Termino confirmado pelo host depois do pedido de cancelamento; efeito externo e processos filhos incertos ate a leitura de volta.',
      evidence: evento,
      hostConfirmedTermination: true
    }, policy, timestamp)
  })
}

// Leitura de volta do cancelamento (EN5.6, aplicacao['cancelamento-pelo-host']): depois do término
// confirmado pelo host, o Omni leu o efeito externo e os processos filhos. Quem decide é
// `decidirLeituraDeVoltaCancelamento`, chamado aqui sob a trava sobre o registro atual. O ciclo
// legado não ganha transição (`cancelled` segue terminal e a raiz anterior lê e regrava igual): a
// leitura fica no campo livre `cancellationReadback`, como o pedido. Sem efeito exige evidência;
// efeito achado exige motivo. Gravada, a delegação deixa de segurar a vaga de execução.
export async function registrarLeituraDeVoltaCancelamento(casa, id, { outcome, evidence, reason } = {}, { at } = {}) {
  const gatilho = { 'no-effect': 'readback-sem-efeito', 'effect-found': 'bloqueio' }[outcome]
  if (!gatilho) throw new Error('Leitura de volta do cancelamento exige no-effect ou effect-found.')
  const evidencia = textoIntegralSeguro(evidence, 'Evidencia da leitura de volta', 2000)
  const motivo = textoIntegralSeguro(reason, 'Motivo da leitura de volta', 2000)
  const timestamp = agora(at)
  return alterar(casa, (store) => {
    const item = store.delegations.find((candidate) => candidate.id === id) ?? null
    if (!item) return { result: 'not-found', delegation: null }
    const decisao = decidirLeituraDeVoltaCancelamento({
      delegacao: item,
      evento: { gatilho, origem: 'omni', evidencia: evidencia || undefined, motivo: motivo || undefined }
    })
    if (decisao.motivo === 'leitura-de-volta-ja-gravada') return { result: 'duplicate', delegation: item }
    if (decisao.gravar !== outcome) return { result: decisao.motivo, delegation: item }
    item.cancellationReadback = {
      readAt: timestamp,
      outcome,
      evidenceFingerprint: evidencia ? hash(evidencia) : null,
      reasonFingerprint: motivo ? hash(motivo) : null
    }
    item.updatedAt = timestamp
    return { result: decisao.para, delegation: item }
  })
}

export async function verificarEFecharDelegacaoImplementacao(casa, id, {
  implementationReceipt,
  targetFingerprints,
  notBefore
} = {}, { at } = {}) {
  const timestamp = agora(at)
  return alterar(casa, async (store, policy) => {
    const item = store.delegations.find((candidate) => candidate.id === id)
    if (!item) throw new Error(`Delegacao inexistente: ${id}`)
    if (item.state === 'closed' && item.finalOutcome === 'verified') {
      return { result: 'duplicate', delegation: item }
    }
    if (item.state !== 'reported') {
      throw new Error('Implementacao auditada so fecha delegacao depois do relato correlacionado.')
    }
    if (!implementationReceipt || !Array.isArray(targetFingerprints) || targetFingerprints.length < 1) {
      throw new Error('Fechamento da implementacao exige recibo e alvo auditados.')
    }
    const proof = await resolverImplementacaoDelegadaAuditoria(casa, {
      sessionFingerprint: item.sessionFingerprint,
      reportActionId: item.reportAuditActionId,
      reportEvidenceId: item.reportAuditEvidenceId,
      mutationActionId: implementationReceipt.mutationActionId,
      mutationEvidenceId: implementationReceipt.mutationEvidenceId,
      verificationActionId: implementationReceipt.verificationActionId,
      verificationEvidenceId: implementationReceipt.verificationEvidenceId,
      targetFingerprints,
      notBefore
    })
    if (proof.result !== 'verified') {
      throw new Error('Delegacao nao possui implementacao e readback revalidados no mesmo turno auditado.')
    }
    aplicarTransicao(item, 'verified', {
      auditProof: proof.auditProof,
      summary: 'Implementacao operacional confirmada por mutacao e readback auditados.'
    }, policy, timestamp)
    return aplicarTransicao(item, 'closed', {}, policy, timestamp)
  })
}

// Retorno delegado de falhas (EN3.1, r34 X1 e Q22): relatada -> verificada -> encerrada na mesma
// escrita, quando a leitura do Omni acha no livro auditado da sessao o relato correlacionado do
// executor e uma verificacao real (readback do estado) gravada durante esta delegacao. A conclusao
// pedida pelo executor e degrau 1 e nao chega aqui sozinha. Sem relato: awaiting-report; prova que
// nao confere: unverified. Nos dois casos nada muda; o consumidor decide o que fica registrado.
export async function verificarEFecharDelegacaoFalha(casa, id, {
  verificationActionId,
  verificationEvidenceId,
  notBefore
} = {}, { at } = {}) {
  const timestamp = agora(at)
  return alterar(casa, async (store, policy) => {
    const item = store.delegations.find((candidate) => candidate.id === id)
    if (!item) return { result: 'not-found', delegation: null }
    if (item.state === 'closed' && item.finalOutcome === 'verified') {
      return { result: 'duplicate', delegation: item }
    }
    if (item.state !== 'reported') return { result: 'awaiting-report', delegation: item }
    if (item.reportAuditActionId === null || item.reportAuditEvidenceId === null) {
      return { result: 'unverified', delegation: item }
    }
    const proof = await resolverVerificacaoTrabalhoDelegadoAuditoria(casa, {
      sessionFingerprint: item.sessionFingerprint,
      reportActionId: item.reportAuditActionId,
      reportEvidenceId: item.reportAuditEvidenceId,
      verificationActionId,
      verificationEvidenceId,
      notBefore
    })
    if (proof.result !== 'verified') return { result: 'unverified', delegation: item }
    aplicarTransicao(item, 'verified', {
      auditProof: proof,
      summary: 'Retorno delegado confirmado pela leitura do Omni da verificacao auditada desta geracao.'
    }, policy, timestamp)
    aplicarTransicao(item, 'closed', {}, policy, timestamp)
    return { result: 'closed', delegation: item }
  })
}

// EN5.11 r2 (09·A2, escopo) · De onde vieram as ocorrências da candidata. Só conta o ID do registro de
// projetos (formato do contrato omni-percepcao-projetos-v1) que o próprio produtor resolveu pela porta de
// percepção; ocorrência sem ele, ou anterior a este campo, é não identificada. A candidata segue agregando
// pelo enunciado: quem decide o escopo da lição é aprenderMelhoria, que só dá projeto a um projeto único sem
// ocorrência não identificada. Campo aditivo e opcional, como patternId: a raiz antiga o preserva.
const ID_PROJETO_DO_REGISTRO = /^projeto-[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/
function projetoDaProveniencia(provenance) {
  if (provenance === undefined || provenance === null || provenance.projectId === undefined || provenance.projectId === null) return null
  if (!ID_PROJETO_DO_REGISTRO.test(String(provenance.projectId))) {
    throw new Error('Projeto de origem da melhoria fora do contrato do registro.')
  }
  return provenance.projectId
}
function somarProveniencia(atual, projectId, ocorrenciasAnteriores) {
  const base = atual && Array.isArray(atual.projectIds) && Number.isInteger(atual.unidentified)
    ? atual
    : { projectIds: [], unidentified: ocorrenciasAnteriores }
  if (!projectId) return { projectIds: [...base.projectIds], unidentified: base.unidentified + 1 }
  // Limite de 20: com mais de um projeto o escopo já é ambíguo, e o corte mantém isso.
  return { projectIds: [...new Set([...base.projectIds, projectId])].slice(-20), unidentified: base.unidentified }
}

export async function proporMelhoriaOperacional(casa, input, { at } = {}) {
  const category = textoSeguro(input?.category, 80)
  const destination = textoSeguro(input?.destination, 80)
  const statement = textoSeguro(input?.statement, 500)
  if (!category || !destination || !statement) return { result: 'ignored', candidate: null }
  const sourceRef = input?.sourceRef === undefined || input?.sourceRef === null
    ? null
    : normalizarSourceRef(input.sourceRef)
  if (input?.sourceRef !== undefined && input?.sourceRef !== null && !sourceRef) {
    throw new Error('Referencia de origem da melhoria fora do contrato.')
  }
  // EN3.3 (V2): a candidata nascida de falha grava o padrão de origem. Campo aditivo e opcional: a
  // raiz antiga não o valida e o preserva ao regravar (migrarMelhoriaLegada espalha o item).
  const patternId = input?.patternId === undefined || input?.patternId === null ? null : input.patternId
  if (patternId !== null && !/^failure-pattern-[A-Za-z0-9-]{1,80}$/.test(String(patternId))) {
    throw new Error('Padrao de falha de origem da melhoria fora do contrato.')
  }
  const projetoDoProdutor = projetoDaProveniencia(input?.provenance)
  // EN5.10 (V8): decisão do dono (veto ou rejeição) segura a melhoria pela entidade: ocorrência nova não
  // reforça e a candidata despejada pelo slice da retenção não renasce. Sem conferir, nada é proposto.
  let decisaoDoDono
  try {
    decisaoDoDono = await decisaoDoDonoDaCandidata(casa, { category, destination, statement, patternId })
  } catch {
    return { result: 'owner-decision-unverified', candidate: null }
  }
  if (decisaoDoDono) {
    return { result: 'owner-decision', candidate: null, entityId: decisaoDoDono.entityId, decision: decisaoDoDono }
  }
  const timestamp = agora(at)
  const fingerprint = hash(`${category}:${destination}:${statement.toLowerCase()}`)
  return alterar(casa, (store, policy) => {
    const existing = store.improvementCandidates.find((item) => item.fingerprint === fingerprint)
    if (existing) {
      if (sourceRef && existing.sourceRefs.some((item) => chaveSourceRef(item) === chaveSourceRef(sourceRef))) {
        return { result: 'duplicate-evidence', candidate: existing }
      }
      if (sourceRef) existing.sourceRefs = [...existing.sourceRefs, sourceRef].slice(-MAX_IMPROVEMENT_SOURCE_REFS)
      existing.scopeProvenance = somarProveniencia(existing.scopeProvenance, projetoDoProdutor, existing.occurrences)
      existing.occurrences += 1
      if (existing.status === 'observing' && existing.occurrences >= policy.improvement.minimumOccurrencesReady) {
        existing.transitionHistory.push({
          from: 'observing',
          to: 'ready',
          kind: 'evidence-threshold',
          recordedAt: timestamp
        })
        existing.status = 'ready'
      }
      existing.updatedAt = timestamp
      return { result: 'reinforced', candidate: existing }
    }
    const candidate = {
      lifecycleVersion: 2,
      id: `improvement-${randomUUID()}`,
      fingerprint,
      category,
      destination,
      statement,
      ...(patternId !== null ? { patternId } : {}),
      sourceRefs: sourceRef ? [sourceRef] : [],
      scopeProvenance: somarProveniencia(null, projetoDoProdutor, 0),
      status: 'observing',
      occurrences: 1,
      artifact: null,
      artifactRef: null,
      materializedAt: null,
      installedReadback: null,
      loadedReadback: null,
      supersededBy: null,
      transitionHistory: [{
        from: null,
        to: 'observing',
        kind: 'candidate-created',
        recordedAt: timestamp
      }],
      createdAt: timestamp,
      updatedAt: timestamp
    }
    store.improvementCandidates = [...store.improvementCandidates, candidate].slice(-policy.improvementRetention)
    return { result: 'observing', candidate }
  })
}

export async function marcarMelhoriaOperacional(casa, id, input = {}, { at } = {}) {
  const timestamp = agora(at)
  return alterar(casa, (store) => {
    const candidate = store.improvementCandidates.find((item) => item.id === id)
    if (!candidate) throw new Error(`Melhoria operacional inexistente: ${id}`)
    const next = input.status ?? candidate.status
    if (!IMPROVEMENT_STATES.has(next)) throw new Error(`Estado de melhoria operacional invalido: ${next}`)
    if (next !== candidate.status && !(IMPROVEMENT_TRANSITIONS[candidate.status] ?? []).includes(next)) {
      throw new Error(`Transicao de melhoria operacional invalida: ${candidate.status} -> ${next}`)
    }
    if (next === 'implementation-required') {
      const target = textoSeguro(input.artifact, 500)
      if (!target) throw new Error('Implementacao requerida precisa indicar o alvo de codigo.')
      candidate.artifact = target
      candidate.artifactRef = null
      candidate.materializedAt = null
      candidate.installedReadback = null
      candidate.loadedReadback = null
      candidate.supersededBy = null
    }
    if (next === 'materialized-pending-release') {
      const reference = input.artifactRef ?? candidate.artifactRef
      if (!referenciaMelhoriaValida(reference)) {
        throw new Error('Materializacao operacional exige referencia portatil verificavel.')
      }
      candidate.artifact = reference.path
      candidate.artifactRef = { ...reference }
      candidate.materializedAt = candidate.materializedAt ?? timestamp
      candidate.installedReadback = null
      candidate.loadedReadback = null
      candidate.supersededBy = null
    }
    if (next === 'installed-verified') {
      const readback = input.installedReadback
      if (!readbackMelhoriaValido(readback)) {
        throw new Error('Estado installed-verified exige readback integro da release instalada.')
      }
      candidate.installedReadback = { ...readback }
      candidate.loadedReadback = null
      candidate.supersededBy = null
    }
    if (next === 'loaded-verified') {
      const readback = input.loadedReadback
      if (
        !readbackCarregadoMelhoriaValido(readback) ||
        !readbackMelhoriaValido(candidate.installedReadback) ||
        readback.version !== candidate.installedReadback.version ||
        readback.payloadFingerprint !== candidate.installedReadback.payloadFingerprint ||
        readback.artifactFingerprint !== candidate.installedReadback.artifactFingerprint
      ) {
        throw new Error('Estado loaded-verified exige raiz, versao, payload e artefato do runtime carregado.')
      }
      candidate.loadedReadback = { ...readback }
      candidate.supersededBy = null
    }
    if (next === 'superseded') {
      const supersededBy = input.supersededBy
      if (
        candidate.artifactRef?.kind !== 'portable-entry' ||
        !supersessaoMelhoriaValida(supersededBy) ||
        supersededBy.replacementCandidateId === candidate.id ||
        supersededBy.canonicalEntryId !== candidate.artifactRef.entryId ||
        supersededBy.path !== candidate.artifactRef.path ||
        supersededBy.collection !== candidate.artifactRef.collection ||
        candidate.artifactRef.semanticFingerprint !== fingerprintSemanticoMelhoria(candidate) ||
        supersededBy.semanticFingerprint === candidate.artifactRef.semanticFingerprint
      ) {
        throw new Error('Estado superseded exige substituicao explicita por entrada instalada semanticamente distinta.')
      }
      candidate.installedReadback = null
      candidate.loadedReadback = null
      candidate.supersededBy = { ...supersededBy }
    }
    if (next !== candidate.status) {
      candidate.transitionHistory = [...candidate.transitionHistory, {
        from: candidate.status,
        to: next,
        kind: next === 'superseded'
          ? 'loaded-semantic-supersession'
          : next === 'loaded-verified' ? 'loaded-release-readback' : 'state-transition',
        recordedAt: timestamp
      }].slice(-50)
      candidate.status = next
    }
    candidate.updatedAt = timestamp
    return { result: candidate.status, candidate }
  })
}
