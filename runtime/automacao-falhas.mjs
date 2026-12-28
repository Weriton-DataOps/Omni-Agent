import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { geracaoPadraoFalha, lerFalhas } from './falhas.mjs'
import { pareceConterSegredo } from './memoria.mjs'
import {
  ADIAMENTO_NEGADA_NO_EFEITO, criarSolicitacaoDelegacao, ERRO_DELEGACAO_NEGADA_NO_EFEITO, ERRO_DELEGACAO_SEM_TURNO_AUDITADO
} from './porta-delegacao.mjs'
import {
  atualizarDelegacao,
  lerCicloOperacional,
  lerCicloOperacionalSemGravar,
  pedirCancelamentoDelegacao,
  verificarEFecharDelegacaoFalha
} from './ciclo-operacional.mjs'
import { cancelamentosSemLeituraDeVolta } from './leitura-delegacoes.mjs'
import { decidirCancelamentoDelegado, decidirRetornoDelegado } from './retorno-delegado.mjs'
import { lerAuditoriaAutocorrecao, resolverTurnoAtivoAuditoria } from './auditoria-autocorrecao.mjs'
import { carregarTextoDoEstado, gravarTextoDoEstado, textoDoEstadoSeAtual } from './estados.mjs'

// v6 (EN1.1, X18): geração do despacho, contagem de briefings e o estado start-unconfirmed.
export const FAILURE_AUTOMATION_SCHEMA_VERSION = 6

const raiz = dirname(dirname(fileURLToPath(import.meta.url)))
const POLICY_PATH = new URL('../contratos/aprendizado/falhas.json', import.meta.url)
// start-unconfirmed: o teto de gerações sem início se esgotou. É estado incerto e explícito,
// terminal na geração da evidência: não recebe briefing nem destinatário (X18).
// strategy-budget-exhausted (EN5.15, Q16; 85): o orçamento de estratégias distintas do job acabou. Terminal
// na geração da evidência, com motivo; nova evidência abre geração e orçamento novos.
const STRATEGY_BUDGET_STATE = 'strategy-budget-exhausted'
const STATES = new Set(['queued', 'running', 'needs-owner', 'completed', 'superseded', 'start-unconfirmed', STRATEGY_BUDGET_STATE])
const DISPATCH_STATES = new Set(['not-requested', 'requested'])
const REASON_CLASSES = new Set([
  null, 'retryable', 'owner-authority', 'legacy-unverified', 'lease-expired', 'dispatch-ceiling', 'strategy-budget'
])
const TERMINAL_DELEGATION_STATES = new Set(['closed', 'failed', 'cancelled', 'archived'])
const HASH = /^[a-f0-9]{64}$/

function now(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function safeText(value, label, minimum = 2, maximum = 500) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (text.length < minimum || text.length > maximum) {
    throw new Error(`${label} precisa ter entre ${minimum} e ${maximum} caracteres.`)
  }
  if (pareceConterSegredo(text)) throw new Error(`${label} parece conter segredo.`)
  return text
}

async function policy() {
  const value = JSON.parse(await readFile(POLICY_PATH, 'utf8'))
  const automation = value?.automaticCandidateValidation
  if (
    value?.schemaVersion !== 3 ||
    value?.policy !== 'failure-learning-v3' ||
    value?.verifiedFixTests?.source !== 'audit-self-correction' ||
    value?.verifiedFixTests?.requireDistinctActions !== true ||
    value?.verifiedFixTests?.requireDistinctExecutions !== true ||
    value?.verifiedFixTests?.requireConsistentStrategy !== true ||
    value?.verifiedFixTests?.requireConsistentCriterion !== true ||
    value?.verifiedFixTests?.requireAutomationJob !== true ||
    value?.verifiedFixTests?.requirePatternBinding !== true ||
    value?.verifiedFixTests?.requireHypothesisBinding !== true ||
    value?.verifiedFixTests?.requireDispatchBeforeVerification !== true ||
    value?.verifiedFixTests?.requireExplicitCommandBinding !== true ||
    value?.verifiedFixTests?.requireActionFamilyBinding !== true ||
    automation?.enabled !== true ||
    automation?.executorCapability !== 'failure-validation' ||
    automation?.transport !== 'adapter-owned' ||
    automation?.requiresOwnerPrompt !== false ||
    automation?.dispatchGuarantee !== 'required-until-started-event' ||
    automation?.realStartEventRequired !== true ||
    automation?.startEvidence !== 'neutral-delegation-started' ||
    automation?.stopGateRequiresStart !== true ||
    automation?.retryableFailureDisposition !== 'requeue-different-strategy' ||
    automation?.terminalBlockedState !== false ||
    automation?.ownerDecisionOnlyForConcreteAuthorityExpansion !== true ||
    automation?.dispatchIdempotencyKey !== 'dispatch-generation' ||
    automation?.dispatchCeilingState !== 'start-unconfirmed' ||
    automation?.strategyBudgetState !== STRATEGY_BUDGET_STATE ||
    !Number.isInteger(automation.maximumStrategiesPerJob) ||
    automation.maximumStrategiesPerJob < 1 ||
    !Number.isInteger(automation.maximumBriefingsPerDispatchGeneration) ||
    automation.maximumBriefingsPerDispatchGeneration < 1 ||
    !Number.isInteger(automation.maximumUnstartedDispatchGenerations) ||
    automation.maximumUnstartedDispatchGenerations < 1 ||
    !Number.isInteger(value.minimumSuccessfulFixTests) ||
    value.minimumSuccessfulFixTests < 2 ||
    !Number.isInteger(automation.dispatchTimeoutMinutes) ||
    automation.dispatchTimeoutMinutes < 1 ||
    !Number.isInteger(automation.leaseMinutes) ||
    automation.leaseMinutes < 5 ||
    !Number.isInteger(automation.maximumConcurrentJobs) ||
    automation.maximumConcurrentJobs < 1 ||
    !Array.isArray(automation.excludedActions) ||
    !Array.isArray(automation.ownerAuthorizationRequiredFor) ||
    !Array.isArray(automation.ownerAuthorityEffects) ||
    automation.ownerAuthorityEffects.length === 0
  ) throw new Error('Automação de falhas fora do contrato proativo v4.')
  return { ...automation, minimumSuccessfulFixTests: value.minimumSuccessfulFixTests }
}

function emptyStore(at = now()) {
  return {
    schemaVersion: FAILURE_AUTOMATION_SCHEMA_VERSION,
    store: { id: 'omni-local-failure-automation', createdAt: at, updatedAt: at },
    jobs: []
  }
}

function clearDispatch(job, { preserveAuthority = false } = {}) {
  // Uma geração do despacho vale enquanto a delegação vinculada vive. Ao soltar o vínculo a
  // geração avança: a chave de idempotência seguinte nunca reencontra a delegação terminal (X18).
  if (job.delegationId !== null) {
    job.dispatchGeneration += 1
    job.dispatchBriefings = 0
  }
  job.dispatchState = 'not-requested'
  job.dispatchRequestedAt = null
  job.dispatchExpiresAt = null
  job.dispatchSessionFingerprint = null
  job.delegationId = null
  if (!preserveAuthority) job.authorityFingerprint = null
  job.startedAt = null
  job.leaseUntil = null
  job.executorFingerprint = null
  job.stopBlocksIssued = 0
  // Conclusão pedida pelo executor (degrau 1) vale só para o vínculo desta geração (EN3.1).
  job.evidenceFingerprint = null
}

async function terminalizarDelegacaoVinculada(casa, delegationId, {
  state,
  reason,
  at
}) {
  if (delegationId === null) return { result: 'not-bound', delegation: null }
  const cycle = await lerCicloOperacional(casa)
  const delegation = cycle.delegations.find((item) => item.id === delegationId) ?? null
  if (!delegation) return { result: 'not-found', delegation: null }
  if (TERMINAL_DELEGATION_STATES.has(delegation.state) || delegation.state === 'verified') {
    return { result: 'already-terminal', delegation }
  }
  // Cancelar é pedir (X11): o que já começou fica com o pedido marcado até o host confirmar o fim;
  // nunca começou ou já esperava fecha direto. Com o pedido feito, nada mais muda o estado aqui,
  // nem o lease vencido da reconciliação: só o término confirmado pelo host, no adaptador.
  if (state === 'cancelled' || delegation.cancellationRequest) {
    const decisao = decidirCancelamentoDelegado({
      delegacao: delegation,
      evento: { gatilho: 'cancelamento', origem: 'omni', motivo: reason }
    })
    if (decisao.gravar === 'cancellation-request') {
      return pedirCancelamentoDelegacao(casa, delegationId, {
        reason,
        evidence: `failure-automation-cancel-request:${delegationId}:${reason}`
      }, { at })
    }
    if (decisao.gravar !== 'cancelled') return { result: decisao.motivo, delegation }
  }
  // 'archived' é o pedido de encerrar sem prova do retorno (EN3.1, X6, X9): relatada fica "não
  // verificado"; em execução fica aguardando a leitura de volta, nunca "falhou" só por falta de
  // evidência. Quem decide é o aplicador do contrato de estados.
  if (state === 'archived' && ['reported', 'running'].includes(delegation.state)) {
    const decisao = decidirRetornoDelegado({
      delegacao: delegation,
      delegacaoCorrente: delegation.id,
      evento: { gatilho: delegation.state === 'reported' ? 'falta-de-prova' : 'bloqueio', origem: 'omni', motivo: reason }
    })
    if (decisao.decisao !== 'aplicar') return { result: decisao.motivo, delegation }
    return atualizarDelegacao(casa, delegationId, decisao.para, {
      reason,
      evidence: `failure-automation-terminal:${delegationId}:${decisao.para}:${reason}`
    }, { at })
  }
  const targetState = state === 'archived' ? 'cancelled' : state
  return atualizarDelegacao(casa, delegationId, targetState, {
    reason,
    evidence: `failure-automation-terminal:${delegationId}:${targetState}:${reason}`
  }, { at })
}

async function clearDispatchAfterTerminal(casa, job, {
  state = 'cancelled',
  reason,
  at,
  preserveAuthority = false
}) {
  const delegationId = job.delegationId
  if (delegationId !== null) {
    await terminalizarDelegacaoVinculada(casa, delegationId, { state, reason, at })
  }
  clearDispatch(job, { preserveAuthority })
}

// Fecha a geração do despacho sem início confirmado (expiração, teto de briefing ou vínculo com
// delegação terminal). O job volta à fila sem destinatário; esgotado o teto de gerações sem
// início, fica em start-unconfirmed com motivo, sem novo briefing (X18).
async function fecharGeracaoSemInicio(casa, job, contract, { reason, at }) {
  await clearDispatchAfterTerminal(casa, job, { state: 'cancelled', reason, at })
  job.unstartedDispatchGenerations += 1
  job.updatedAt = at
  if (job.unstartedDispatchGenerations < contract.maximumUnstartedDispatchGenerations) {
    return { terminal: false }
  }
  job.state = 'start-unconfirmed'
  job.reasonClass = 'dispatch-ceiling'
  job.reasonFingerprint = hash(`dispatch-ceiling:${job.id}:${job.unstartedDispatchGenerations}`)
  job.requiredEffectFingerprint = null
  job.targetFingerprint = null
  job.nextAttemptAt = null
  return { terminal: true }
}

function camposDoDespachoV6(job) {
  return {
    ...job,
    dispatchGeneration: Number.isInteger(job.dispatchGeneration) && job.dispatchGeneration >= 1
      ? job.dispatchGeneration
      : 1,
    dispatchBriefings: Number.isInteger(job.dispatchBriefings) && job.dispatchBriefings >= 0
      ? job.dispatchBriefings
      : 0,
    unstartedDispatchGenerations:
      Number.isInteger(job.unstartedDispatchGenerations) && job.unstartedDispatchGenerations >= 0
        ? job.unstartedDispatchGenerations
        : 0
  }
}

function migrateToV6(store) {
  return {
    ...store,
    schemaVersion: FAILURE_AUTOMATION_SCHEMA_VERSION,
    jobs: (Array.isArray(store.jobs) ? store.jobs : []).map(camposDoDespachoV6)
  }
}

function migrateLegacy(store) {
  const migrated = structuredClone(store)
  migrated.schemaVersion = FAILURE_AUTOMATION_SCHEMA_VERSION
  migrated.jobs = (Array.isArray(migrated.jobs) ? migrated.jobs : []).map((legacy) => {
    const legacyState = legacy.state
    const legacyAttempts = Number.isInteger(legacy.attempts) && legacy.attempts >= 0 ? legacy.attempts : 0
    const terminal = ['completed', 'superseded'].includes(legacyState)
    return {
      ...legacy,
      state: terminal ? legacyState : 'queued',
      attempts: terminal ? legacyAttempts : 0,
      legacyAttempts,
      dispatchState: 'not-requested',
      dispatchRequestedAt: null,
      dispatchExpiresAt: null,
      dispatchSessionFingerprint: null,
      delegationId: null,
      authorityFingerprint: null,
      startedAt: null,
      leaseUntil: null,
      executorFingerprint: null,
      evidenceFingerprint: legacy.evidenceFingerprint ?? null,
      reasonFingerprint: legacy.reasonFingerprint ?? null,
      reasonClass: terminal ? null : (legacyState === 'blocked' || legacyAttempts > 0 ? 'legacy-unverified' : null),
      requiredEffectFingerprint: null,
      targetFingerprint: null,
      nextAttemptAt: null,
      strategyFingerprints: [],
      stopBlocksIssued: 0,
      queuedAt: legacy.queuedAt ?? legacy.updatedAt ?? migrated.store?.createdAt ?? now(),
      updatedAt: legacy.updatedAt ?? migrated.store?.updatedAt ?? now()
    }
  })
  return migrateToV6(migrated)
}

async function backupBeforeMigration(path, raw, version) {
  const backup = `${path}.v${version}.backup`
  try {
    await writeFile(backup, raw, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
}

export function caminhoDaAutomacaoFalhas(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa da automação de falhas precisa ser absoluta.')
  return join(casa, 'learning', 'failure-automation.json')
}

function dateOrNull(value) {
  return value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)))
}

function fingerprintOrNull(value) {
  return value === null || (typeof value === 'string' && HASH.test(value))
}

function identifierOrNull(value) {
  return value === null || (typeof value === 'string' && value.length >= 3 && value.length <= 500)
}

function validJob(job) {
  const base = Boolean(
    job &&
      typeof job.id === 'string' && job.id.startsWith('failure-job-') &&
      typeof job.patternId === 'string' && job.patternId.startsWith('failure-pattern-') &&
      HASH.test(job.generationFingerprint ?? '') &&
      STATES.has(job.state) &&
      DISPATCH_STATES.has(job.dispatchState) &&
      dateOrNull(job.dispatchRequestedAt) &&
      dateOrNull(job.dispatchExpiresAt) &&
      fingerprintOrNull(job.dispatchSessionFingerprint) &&
      identifierOrNull(job.delegationId) &&
      fingerprintOrNull(job.authorityFingerprint) &&
      Number.isInteger(job.attempts) && job.attempts >= 0 &&
      Number.isInteger(job.legacyAttempts) && job.legacyAttempts >= 0 &&
      dateOrNull(job.startedAt) &&
      dateOrNull(job.leaseUntil) &&
      fingerprintOrNull(job.executorFingerprint) &&
      fingerprintOrNull(job.evidenceFingerprint) &&
      fingerprintOrNull(job.reasonFingerprint) &&
      REASON_CLASSES.has(job.reasonClass) &&
      fingerprintOrNull(job.requiredEffectFingerprint) &&
      fingerprintOrNull(job.targetFingerprint) &&
      dateOrNull(job.nextAttemptAt) &&
      Array.isArray(job.strategyFingerprints) &&
      job.strategyFingerprints.every((item) => HASH.test(item)) &&
      new Set(job.strategyFingerprints).size === job.strategyFingerprints.length &&
      Number.isInteger(job.stopBlocksIssued) && job.stopBlocksIssued >= 0 &&
      Number.isInteger(job.dispatchGeneration) && job.dispatchGeneration >= 1 &&
      Number.isInteger(job.dispatchBriefings) && job.dispatchBriefings >= 0 &&
      Number.isInteger(job.unstartedDispatchGenerations) && job.unstartedDispatchGenerations >= 0 &&
      Number.isFinite(Date.parse(job.queuedAt)) &&
      Number.isFinite(Date.parse(job.updatedAt))
  )
  if (!base) return false
  if (job.state === 'queued') {
    if (job.startedAt !== null || job.leaseUntil !== null || job.executorFingerprint !== null) return false
    if (job.dispatchState === 'requested') {
      return job.dispatchRequestedAt !== null && job.dispatchExpiresAt !== null &&
        job.dispatchSessionFingerprint !== null && job.delegationId !== null && job.authorityFingerprint !== null
    }
    return job.dispatchRequestedAt === null && job.dispatchExpiresAt === null &&
      job.dispatchSessionFingerprint === null && job.delegationId === null && job.authorityFingerprint === null
  }
  if (job.state === 'running') {
    return job.dispatchState === 'requested' && job.dispatchRequestedAt !== null &&
      job.dispatchExpiresAt === null && job.dispatchSessionFingerprint !== null &&
      job.delegationId !== null && job.authorityFingerprint !== null &&
      job.attempts >= 1 && job.startedAt !== null && job.leaseUntil !== null &&
      job.executorFingerprint !== null
  }
  if (job.state === 'needs-owner') {
    return job.dispatchState === 'not-requested' && job.dispatchRequestedAt === null &&
      job.dispatchExpiresAt === null && job.dispatchSessionFingerprint === null &&
      job.delegationId === null && job.authorityFingerprint !== null &&
      job.startedAt === null && job.leaseUntil === null && job.executorFingerprint === null &&
      job.reasonClass === 'owner-authority' && job.requiredEffectFingerprint !== null &&
      job.targetFingerprint !== null
  }
  if (job.state === STRATEGY_BUDGET_STATE) {
    return job.dispatchState === 'not-requested' && job.dispatchRequestedAt === null &&
      job.dispatchExpiresAt === null && job.dispatchSessionFingerprint === null &&
      job.delegationId === null && job.startedAt === null && job.leaseUntil === null &&
      job.executorFingerprint === null && job.reasonClass === 'strategy-budget' &&
      job.reasonFingerprint !== null && job.nextAttemptAt === null && job.strategyFingerprints.length >= 1
  }
  if (job.state === 'start-unconfirmed') {
    return job.dispatchState === 'not-requested' && job.dispatchRequestedAt === null &&
      job.dispatchExpiresAt === null && job.dispatchSessionFingerprint === null &&
      job.delegationId === null && job.startedAt === null && job.leaseUntil === null &&
      job.executorFingerprint === null && job.reasonClass === 'dispatch-ceiling' &&
      job.reasonFingerprint !== null && job.unstartedDispatchGenerations >= 1
  }
  return true
}

function validateStore(store, path) {
  if (
    store?.schemaVersion !== FAILURE_AUTOMATION_SCHEMA_VERSION ||
    store.store?.id !== 'omni-local-failure-automation' ||
    !Number.isFinite(Date.parse(store.store?.createdAt)) ||
    !Number.isFinite(Date.parse(store.store?.updatedAt)) ||
    !Array.isArray(store.jobs) ||
    !store.jobs.every(validJob)
  ) throw Object.assign(new Error(`Automação de falhas fora do contrato v5: ${path}`), {
    code: store?.schemaVersion > FAILURE_AUTOMATION_SCHEMA_VERSION ? 'OMNI_FALHAS_CONTRATO_FUTURO' : 'OMNI_FALHAS_FORA_DO_CONTRATO'
  })
}

// EN5.4 r5: no Windows um lock recem-liberado ainda segurado por outro handle (antivirus, exclusao
// pendente) devolve EPERM ou EACCES ao abrir com wx. E contencao, como EEXIST (falhas.mjs, r4).
const CONTENCAO_DA_TRAVA = new Set(['EEXIST', 'EPERM', 'EACCES'])

async function lock(casa) {
  const directory = join(casa, 'learning')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'failure-automation.lock')
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const handle = await open(path, 'wx')
      return async () => {
        await handle.close()
        await unlink(path).catch(() => undefined)
      }
    } catch (error) {
      if (!CONTENCAO_DA_TRAVA.has(error?.code)) throw error
      const age = Date.now() - (await stat(path).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs
      if (age > 120_000) await unlink(path).catch(() => undefined)
      await new Promise((resolveWait) => setTimeout(resolveWait, 50))
    }
  }
  throw Object.assign(new Error('A automação de falhas está ocupada por outra escrita.'), {
    code: 'OMNI_FALHAS_TRAVA_OCUPADA'
  })
}

// Carga sob a trava (lock), pela ponte do omni.db; lerAutomacaoFalhas segue no arquivo (desvio 8).
async function load(casa) {
  const path = caminhoDaAutomacaoFalhas(casa)
  const raw = carregarTextoDoEstado(casa, 'learning/failure-automation.json', {
    versao: FAILURE_AUTOMATION_SCHEMA_VERSION,
    validar: (doc) => validateStore(doc, path)
  })
  if (raw === null) return emptyStore()
  let store = JSON.parse(raw)
  const versaoNoDisco = store.schemaVersion
  if (store.schemaVersion > FAILURE_AUTOMATION_SCHEMA_VERSION) {
    throw Object.assign(new Error(`Automação de falhas v${store.schemaVersion} é mais nova que este plugin.`), {
      code: 'OMNI_FALHAS_CONTRATO_FUTURO'
    })
  }
  if ([1, 2, 3].includes(store.schemaVersion)) {
    await backupBeforeMigration(path, raw, store.schemaVersion)
    store = migrateLegacy(store)
  }
  if ([4, 5].includes(store.schemaVersion)) {
    // Version boundary prevents an old hook from dispatching a diagnostic job
    // with the pre-v5 execute envelope (v4) or with the per-attempt dispatch key
    // that reused the cancelled delegation (v5, X18). Attempts/bindings stay intact;
    // a v5 binding with the old key is closed and redispatched by generation.
    await backupBeforeMigration(path, raw, store.schemaVersion)
    store = migrateToV6(store)
  }
  validateStore(store, path)
  // Store migrado na carga não ganha snapshot: o primeiro save leva a versão nova ao disco. Projeção
  // fora de sincronia com o banco (arquivo editado fora dele, ou sem banco) também não: o primeiro save
  // regrava banco e arquivo juntos, e a assinatura do atalho volta a ler o estado.
  const emSincronia = textoDoEstadoSeAtual(casa, 'learning/failure-automation.json') !== null
  if (versaoNoDisco === FAILURE_AUTOMATION_SCHEMA_VERSION && emSincronia) CARREGADO.set(store, semRelogio(store))
  return store
}

// Ler não grava (V30, EN1.6), como o alterar() das melhorias: o save compara com o conteúdo carregado
// (ou o último gravado), sem o relógio do store, e não regrava quando só o relógio mudaria.
const CARREGADO = new WeakMap()
function semRelogio(store) {
  return JSON.stringify({ ...store, store: { ...store.store, updatedAt: null } })
}

// Status is a projection, never a queue synchronizer or a migration writer.
export async function lerAutomacaoFalhas(casa) {
  const path = caminhoDaAutomacaoFalhas(casa)
  try {
    let store = JSON.parse(await readFile(path, 'utf8'))
    if ([1, 2, 3].includes(store.schemaVersion)) store = migrateLegacy(store)
    if ([4, 5].includes(store.schemaVersion)) store = migrateToV6(store)
    validateStore(store, path)
    return store
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyStore()
    throw error
  }
}

// Assinatura do store para o atalho do árbitro (PostToolUse). Só existe em estado QUIETO, onde a
// decisão não depende do relógio nem da sessão: nenhum job queued ou running (prazos de lease,
// expiração do despacho, nextAttemptAt e turno auditado só pesam para eles) e nenhuma delegação de
// validação solta e viva no ciclo (a reconciliação a encerra pela idade). needs-owner entra com o
// recibo de autoridade, que a sincronização relê. O carimbo store.updatedAt, que toda sincronização
// regrava, fica fora do resumo. null = caminho completo.
export async function assinaturaQuietaAutomacaoFalhas(casa, delegations) {
  const texto = textoDoEstadoSeAtual(casa, 'learning/failure-automation.json')
  if (texto === null) return null
  const store = JSON.parse(texto)
  if (store?.schemaVersion !== FAILURE_AUTOMATION_SCHEMA_VERSION || !Array.isArray(store.jobs)) return null
  if (store.jobs.some((job) => job.state === 'queued' || job.state === 'running')) return null
  const contract = await policy()
  const bound = new Set(store.jobs.map((job) => job.delegationId).filter(Boolean))
  if (delegations.some((item) => item.target === contract.executorCapability && !bound.has(item.id) &&
    !TERMINAL_DELEGATION_STATES.has(item.state) && item.state !== 'verified')) return null
  const recibos = await Promise.all(store.jobs.filter((job) => job.state === 'needs-owner').map(async (job) => {
    // 0.47.7: o conteúdo do recibo (pequeno), não o carimbo: recibo trocado com o mesmo tamanho e o
    // mesmo mtime muda a assinatura; apagado (revogado) vira null.
    const recibo = await readFile(authorityReceiptPath(casa, job.id), 'utf8').catch(() => null)
    return [job.id, recibo === null ? null : hash(recibo)]
  }))
  const politica = await stat(POLICY_PATH)
  delete store.store.updatedAt
  return { resumo: hash(JSON.stringify(store)), recibos, politica: [politica.mtimeMs, politica.size] }
}

function authorityReceiptPath(casa, id) {
  return join(casa, 'runtime', 'failure-authority', `${hash(id)}.json`)
}

async function lerPedidoAutoridade(casa, job) {
  try {
    const value = JSON.parse(await readFile(authorityReceiptPath(casa, job.id), 'utf8'))
    const contract = await policy()
    if (value.jobId !== job.id || value.authorityFingerprint !== job.authorityFingerprint ||
        !contract.ownerAuthorityEffects.includes(value.effect) ||
        hash(value.effect) !== job.requiredEffectFingerprint || hash(value.target) !== job.targetFingerprint ||
        hash(value.reason) !== job.reasonFingerprint ||
        typeof value.evidenceId !== 'string' || !value.evidenceId.startsWith('audit-evidence-') ||
        safeText(value.boundary, 'Limite de autoridade', 10, 500) !== value.boundary) return null
    return value
  } catch { return null }
}

export async function diagnosticarAutomacaoFalhas(casa, store) {
  const current = store ?? await lerAutomacaoFalhas(casa)
  const pending = []
  const visible = ['needs-owner', 'queued', 'running', 'start-unconfirmed', STRATEGY_BUDGET_STATE]
  for (const job of current.jobs.filter(item => visible.includes(item.state))) {
    const request = job.state === 'needs-owner' ? await lerPedidoAutoridade(casa, job) : null
    pending.push({ jobId: job.id, patternId: job.patternId, state: job.state, attempts: job.attempts,
      dispatchState: job.dispatchState, nextAttemptAt: job.nextAttemptAt,
      dispatchGeneration: job.dispatchGeneration,
      unstartedDispatchGenerations: job.unstartedDispatchGenerations,
      disposition: job.state === 'needs-owner'
        ? request ? 'concrete-authority-request' : 'diagnosis-required-not-proven-authority'
        : job.state === 'start-unconfirmed' ? 'start-unconfirmed'
          : job.state === STRATEGY_BUDGET_STATE ? STRATEGY_BUDGET_STATE
          : job.diagnosisOnly ? 'read-only-diagnosis' : job.state,
      authorityRequest: request })
  }
  return { readOnly: true, needsOwner: pending.filter(item => item.authorityRequest).length,
    unsubstantiatedOwnerClaims: pending.filter(item => item.disposition === 'diagnosis-required-not-proven-authority').length,
    pending }
}

// Escrita pela ponte: banco, arquivo e base na mesma transação.
async function save(casa, store) {
  const path = caminhoDaAutomacaoFalhas(casa)
  const conteudo = semRelogio(store)
  if (CARREGADO.get(store) === conteudo) return
  store.store.updatedAt = now()
  validateStore(store, path)
  gravarTextoDoEstado(casa, 'learning/failure-automation.json', `${JSON.stringify(store, null, 2)}\n`)
  // Depois de gravar, a referência é o gravado: um segundo save no mesmo fluxo que volte ao conteúdo
  // carregado ainda grava (o disco já tem o intermediário).
  CARREGADO.set(store, conteudo)
}

function generation(pattern) {
  return geracaoPadraoFalha(pattern)
}

function eligible(pattern, contract) {
  return ['candidate', 'analyzed', 'testing', 'ready-for-eval'].includes(pattern.status) &&
    !contract.excludedActions.some((action) => pattern.action.toLowerCase() === action.toLowerCase())
}

function newJob(pattern, generationFingerprint, timestamp) {
  return {
    id: `failure-job-${randomUUID()}`,
    patternId: pattern.id,
    generationFingerprint,
    state: 'queued',
    attempts: 0,
    legacyAttempts: 0,
    dispatchState: 'not-requested',
    dispatchRequestedAt: null,
    dispatchExpiresAt: null,
    dispatchSessionFingerprint: null,
    delegationId: null,
    authorityFingerprint: null,
    startedAt: null,
    leaseUntil: null,
    executorFingerprint: null,
    evidenceFingerprint: null,
    reasonFingerprint: null,
    reasonClass: null,
    requiredEffectFingerprint: null,
    targetFingerprint: null,
    nextAttemptAt: null,
    strategyFingerprints: [],
    stopBlocksIssued: 0,
    dispatchGeneration: 1,
    dispatchBriefings: 0,
    unstartedDispatchGenerations: 0,
    queuedAt: timestamp,
    updatedAt: timestamp
  }
}

// A chave de idempotência é a geração do despacho (05, K20), que avança quando a geração fecha.
// A chave antiga, por tentativa real, não andava sem início e reaproveitava a delegação cancelada.
function dispatchIdempotencyKey(job) {
  return `failure-dispatch:${job.id}:generation-${job.dispatchGeneration}`
}

function correlationFingerprintFor(job) {
  return hash(dispatchIdempotencyKey(job))
}

async function reconciliarBindingsDelegacoesFalha(casa, store, contract, timestamp) {
  const cycle = await lerCicloOperacional(casa)
  const bound = new Set(store.jobs.map((job) => job.delegationId).filter(Boolean))
  const managed = cycle.delegations.filter((item) => item.target === contract.executorCapability)
  let reattached = 0
  let terminalized = 0

  for (const delegation of managed) {
    if (bound.has(delegation.id) || TERMINAL_DELEGATION_STATES.has(delegation.state) || delegation.state === 'verified') {
      continue
    }
    const recoverable = ['prepared', 'visible'].includes(delegation.state)
      ? store.jobs.find((job) =>
          job.state === 'queued' && job.dispatchState === 'not-requested' &&
          delegation.correlationFingerprint === correlationFingerprintFor(job)
        ) ?? null
      : null
    const dispatchExpiresAt = new Date(
      Date.parse(delegation.createdAt) + contract.dispatchTimeoutMinutes * 60_000
    ).toISOString()
    if (recoverable && Date.parse(dispatchExpiresAt) > Date.parse(timestamp)) {
      recoverable.dispatchState = 'requested'
      recoverable.dispatchRequestedAt = delegation.createdAt
      recoverable.dispatchExpiresAt = dispatchExpiresAt
      recoverable.dispatchSessionFingerprint = delegation.sessionFingerprint
      recoverable.delegationId = delegation.id
      recoverable.authorityFingerprint = delegation.authorityFingerprint
      recoverable.startedAt = null
      recoverable.leaseUntil = null
      recoverable.executorFingerprint = null
      recoverable.stopBlocksIssued = 0
      recoverable.updatedAt = timestamp
      bound.add(delegation.id)
      reattached += 1
      continue
    }

    const ageMs = Date.parse(timestamp) - Date.parse(delegation.updatedAt)
    const dispatchLeaseMs = contract.dispatchTimeoutMinutes * 60_000
    const executionLeaseMs = contract.leaseMinutes * 60_000
    let terminal = null
    if (['prepared', 'visible'].includes(delegation.state) && ageMs >= dispatchLeaseMs) {
      terminal = {
        state: 'cancelled',
        reason: 'Despacho de validacao expirou sem binding ativo recuperavel.'
      }
    } else if (delegation.state === 'running' && ageMs >= executionLeaseMs) {
      terminal = {
        state: 'failed',
        reason: 'Executor de validacao perdeu o binding ativo durante o lease.'
      }
    } else if (delegation.state === 'reported' && ageMs >= executionLeaseMs) {
      terminal = {
        state: 'archived',
        reason: 'Relato historico sem prova independente compativel para verificacao.'
      }
    } else if (delegation.state === 'blocked' && ageMs >= executionLeaseMs) {
      terminal = {
        state: 'cancelled',
        reason: 'Delegacao bloqueada sem job ativo ao fim do lease operacional.'
      }
    }
    if (terminal) {
      await terminalizarDelegacaoVinculada(casa, delegation.id, { ...terminal, at: timestamp })
      terminalized += 1
    }
  }
  return { reattached, terminalized }
}

export async function sincronizarAutomacaoFalhas(casa, { at } = {}) {
  const [failures, contract] = await Promise.all([lerFalhas(casa), policy()])
  const timestamp = now(at)
  const release = await lock(casa)
  try {
    const store = await load(casa)
    for (const job of store.jobs) {
      if (job.state === 'needs-owner' && !await lerPedidoAutoridade(casa, job)) {
        // Hash-only legacy records cannot justify a permission request. Reopen only
        // local diagnosis, never the unknown historical effect. Preserve attempts.
        job.legacyAuthorityClaim = { authorityFingerprint: job.authorityFingerprint,
          requiredEffectFingerprint: job.requiredEffectFingerprint, targetFingerprint: job.targetFingerprint,
          reasonFingerprint: job.reasonFingerprint, updatedAt: job.updatedAt }
        job.state = 'queued'
        clearDispatch(job)
        job.diagnosisOnly = true
        job.reasonClass = 'legacy-unverified'
        job.requiredEffectFingerprint = null
        job.targetFingerprint = null
        job.nextAttemptAt = timestamp
        job.updatedAt = timestamp
      }
      if (job.state === 'running' && job.evidenceFingerprint !== null &&
        await retomarRetornoDelegado(casa, job, failures, contract, timestamp)) {
        // Conclusão já pedida pelo executor e o processo caiu depois do relato ou da delegação
        // encerrada, antes de gravar o job (X16), ou o relato veio por uma raiz que não fecha: a
        // mesma leitura do Omni retoma do último estado gravado, antes de qualquer nova tentativa
        // (X9), sem repetir efeito nem verificação.
        continue
      }
      if (job.state === 'running' && Date.parse(job.leaseUntil) <= Date.parse(timestamp)) {
        job.state = 'queued'
        await clearDispatchAfterTerminal(casa, job, {
          state: 'archived',
          reason: 'Lease do executor expirou sem retorno verificado; estado incerto ate leitura de volta.',
          at: timestamp
        })
        job.reasonClass = 'lease-expired'
        job.reasonFingerprint = hash(`lease-expired:${job.id}:${job.attempts}`)
        job.nextAttemptAt = timestamp
        job.updatedAt = timestamp
      } else if (
        job.state === 'queued' && job.dispatchState === 'requested' &&
        Date.parse(job.dispatchExpiresAt) <= Date.parse(timestamp)
      ) {
        await fecharGeracaoSemInicio(casa, job, contract, {
          reason: 'Despacho expirou sem inicio confirmado; a geracao do despacho avanca.',
          at: timestamp
        })
      }
    }

    const patternsById = new Map(failures.patterns.map((pattern) => [pattern.id, pattern]))
    for (const job of store.jobs.filter((item) => ['queued', 'running', 'needs-owner'].includes(item.state))) {
      const pattern = patternsById.get(job.patternId)
      if (!pattern) {
        job.state = 'superseded'
        await clearDispatchAfterTerminal(casa, job, {
          state: 'cancelled',
          reason: 'Job substituido porque o padrao de falha deixou de existir.',
          at: timestamp
        })
        job.updatedAt = timestamp
        continue
      }
      if (pattern.status === 'evaluated') {
        // A avaliação pronta não pode fingir que o executor terminou. Um job em
        // execução só fecha por concluirAutomacaoFalha, com evidência própria.
        if (job.state === 'running') continue
        job.state = 'completed'
        await clearDispatchAfterTerminal(casa, job, {
          state: 'cancelled',
          reason: 'Job encerrado por avaliacao ja comprovada fora deste despacho.',
          at: timestamp
        })
        job.evidenceFingerprint = hash(
          `evaluation:${pattern.id}:${job.generationFingerprint}:${pattern.evaluation?.evaluatedAt ?? 'unknown'}`
        )
        job.reasonFingerprint = null
        job.reasonClass = null
        job.requiredEffectFingerprint = null
        job.targetFingerprint = null
        job.updatedAt = timestamp
        continue
      }
      if (!eligible(pattern, contract) || job.generationFingerprint !== generation(pattern)) {
        job.state = 'superseded'
        await clearDispatchAfterTerminal(casa, job, {
          state: 'cancelled',
          reason: 'Job substituido por geracao ou elegibilidade mais recente.',
          at: timestamp
        })
        job.updatedAt = timestamp
      }
    }

    for (const pattern of failures.patterns) {
      if (pattern.status === 'evaluated' || !eligible(pattern, contract)) continue
      const generationFingerprint = generation(pattern)
      const sameGeneration = store.jobs.filter(
        (item) => item.patternId === pattern.id && item.generationFingerprint === generationFingerprint
      )
      const active = sameGeneration.filter((item) => ['queued', 'running', 'needs-owner'].includes(item.state))
      if (active.length > 1) {
        const keeper = active.find((item) => item.state === 'running') ??
          active.find((item) => item.state === 'needs-owner') ?? active[0]
        for (const duplicate of active) {
          if (duplicate.id === keeper.id) continue
          duplicate.state = 'superseded'
          await clearDispatchAfterTerminal(casa, duplicate, {
            state: 'cancelled',
            reason: 'Job duplicado foi substituido pelo binding canonico.',
            at: timestamp
          })
          duplicate.updatedAt = timestamp
        }
      }
      if (sameGeneration.some((item) => item.state !== 'superseded')) continue
      store.jobs.push(newJob(pattern, generationFingerprint, timestamp))
    }

    await reconciliarBindingsDelegacoesFalha(casa, store, contract, timestamp)

    const activeJobs = store.jobs.filter((item) => ['queued', 'running', 'needs-owner'].includes(item.state))
    const terminalJobs = store.jobs.filter((item) => !['queued', 'running', 'needs-owner'].includes(item.state)).slice(-200)
    store.jobs = [...terminalJobs, ...activeJobs.filter((item) => !terminalJobs.some((terminal) => terminal.id === item.id))]
    await save(casa, store)
    return store
  } finally {
    await release()
  }
}

function promptFor(job, pattern) {
  const operator = join(raiz, 'scripts', 'omni.ps1')
  const previousStrategies = job.strategyFingerprints.length === 0
    ? 'nenhuma estratégia anterior registrada'
    : `${job.strategyFingerprints.length} estratégia(s) anterior(es) já falharam; use uma estratégia materialmente diferente`
  return [
    'Você é o executor temporário de validação de falhas do Omni. Conduza o ciclo no canal externo com a autoridade herdada da tarefa original.',
    '',
    `Trabalho: ${job.id}`,
    `Padrão: ${pattern.id}`,
    `Geração da evidência: ${job.generationFingerprint}`,
    `Tentativa real esperada: ${job.attempts + 1}`,
    `Histórico seguro: ${previousStrategies}.`,
    job.diagnosisOnly
      ? 'Modo desta tentativa: diagnóstico local somente leitura. Recupere evidências e tente verificações locais de leitura; não repita o efeito histórico desconhecido. Limite a busca à evidência vinculada. Se faltar autorização real, anexe ação, alvo, limite e evidência. Falta de evidência ou timeout é falha técnica, não autorização. Preserve o histórico de tentativas.'
      : 'Execute a validação dentro do envelope recebido.',
    `Ação: ${pattern.action}`,
    `Classe: ${pattern.failureClass}`,
    `Ocorrências distintas: ${pattern.occurrences}`,
    `Operador canônico: powershell -NoProfile -ExecutionPolicy Bypass -File "${operator}"`,
    '',
    'Somente `started` do adaptador confirma início. Nos comandos abaixo, <padrao>, <job> e <geracao> são os IDs acima.',
    'Objetivo obrigatório:',
    'Separe sucesso funcional (saída correta e exit 0) de latência. Preserve tempos medidos; dois sucessos não provam estabilidade da rede. SLO exige critério prévio e avaliação própria; não ajuste o limiar depois para aprovar.',
    '1. Recupere evidência nas sessões JSONL e projeto vinculado; hash não comprova causa raiz.',
    '2. Determine causa raiz e hipótese verificável; registre com `falha-analisar <padrao> --geracao <geracao> --causa <texto> --hipotese <texto>`.',
    '3. Rode `falha-evidencias <padrao> --job <job>` e copie `bindingMarker`. Acrescente `# <bindingMarker>` aos comandos. Execute a mesma estratégia duas vezes de verdade, em execuções independentes, com critério determinístico; ação sem esse marcador não pertence a este trabalho.',
    '4. Releia `falha-evidencias` após cada execução. Registre `falha-testar <padrao> --job <job> --geracao <geracao> --acao-auditoria <id> --evidencia-auditoria <id> --criterio <mesmo-criterio>`; use apenas IDs auditados vinculados.',
    '5. Se os dois testes forem bem-sucedidos e consistentes, rode `falha-avaliar <padrao> --geracao <geracao>` para gerar o eval e a proposta avaliável.',
    '6. Conclua: `falha-automacao-concluir <job> --execucao <evidencia>`. Falha técnica: `falha-automacao-bloquear <job> --tipo retryable --motivo <texto> --evidencia <id> --estrategia <texto>`. Expansão real: mesmo comando com --tipo owner-authority e campos abaixo.',
    '',
    'Autoridade e controle de efeito:',
    '- O envelope de autoridade é o objetivo, o alvo, o escopo material e os efeitos explicitamente autorizados na tarefa original. Passos instrumentais proporcionais dentro desse envelope já estão autorizados.',
    '- Falha de ferramenta, permissão já concedida que não funcionou ou estratégia insuficiente não pede o proprietário: registre evidência e reagende com outra estratégia.',
    '- Somente uma nova classe concreta de efeito fora do envelope pode entrar em needs-owner: informe --efeito, --alvo, --limite (qual autoridade falta) e --evidencia (audit-evidence real desta tentativa). O diagnóstico apresenta esses detalhes ao proprietário; hashes isolados não são justificativa.',
    '- Antes de alterar estado, registre o estado inicial e um checkpoint verificável; escolha uma via reversível e prepare rollback proporcional ao efeito.',
    '- Depois de cada alteração, verifique o resultado real e anexe evidência da execução e, quando usado, da reversão.',
    '- Registre no store somente resumo seguro e identificadores; a evidência local protegida preserva os detalhes necessários.',
    '',
    'Entregue ao Omni: causa comprovada, hipótese, os dois IDs de ação/evidência verificados, eval e proposta criada, nova tentativa agendada ou expansão concreta de autoridade.'
  ].join('\n')
}

// Compatibilidade de leitura: este comando não constitui prova de execução.
// Somente confirmarInicioAutomacaoFalha, após um evento neutro `started`, muda queued -> running.
export async function reivindicarAutomacaoFalha(casa, input, { at } = {}) {
  safeText(input?.executorId, 'Identificador do executor', 3, 240)
  const requestedJobId = input?.jobId === undefined
    ? null
    : safeText(input.jobId, 'Identificador do trabalho', 3, 240)
  const store = await sincronizarAutomacaoFalhas(casa, { at })
  const job = store.jobs.find((item) =>
    (requestedJobId === null || item.id === requestedJobId) && ['queued', 'running'].includes(item.state)
  ) ?? null
  if (!job) return { result: 'empty', job: null, prompt: null }
  return { result: job.state === 'running' ? 'already-started' : 'start-event-required', job, prompt: null }
}

function solicitacaoDaFalha(job, pattern, sessionId, contract) {
  return {
    sessionId,
    idempotencyKey: dispatchIdempotencyKey(job),
    destinationCapability: contract.executorCapability,
    brief: {
      objective: `Validar com evidencia o padrao de falha ${pattern.id}.`,
      scope: [
        'recuperar evidencia local vinculada ao padrao',
        'determinar causa raiz e hipotese verificavel',
        'executar duas verificacoes independentes e consistentes',
        'registrar eval e proposta somente quando os gates passarem'
      ],
      constraints: [
        'preservar privacidade e nao persistir conversa bruta',
        'usar somente a autoridade material herdada do pedido',
        'reagendar falha tecnica com estrategia materialmente diferente'
      ],
      successCriteria: [
        'causa raiz sustentada por evidencia',
        'dois testes reais vinculados ao mesmo criterio',
        'eval e proposta rastreaveis ou bloqueio concreto de autoridade'
      ]
    },
    effectClasses: job.diagnosisOnly ? ['read'] : ['read', 'execute'],
    risk: {
      reversibility: 'reversible',
      reach: 'local-isolated',
      data: 'personal',
      mode: 'proceed'
    }
  }
}

function delegacaoViva(delegation) {
  return Boolean(delegation) && ['prepared', 'visible'].includes(delegation.state)
}

// ownerAddressedOnly: o portão do turno interativo do dono olha o job a despachar, nunca a fila
// inteira. Só job endereçado ao dono e sem fase pesada (diagnóstico somente leitura) passa (X18).
function passaNoPortao(job, { ownerAddressedOnly = false } = {}) {
  return !ownerAddressedOnly || job.diagnosisOnly === true
}

// N1 (revisão top-down, camada 0): a porta de delegação recusa, e continua recusando, delegação
// sem turno auditado ativo do Omni. Quem despacha consulta antes, com a mesma leitura da porta, e
// adia: nada de delegação, briefing contado, job marcado nem evento. A candidata fica como estava
// e volta no próximo turno auditado. Antes, o despacho batia na porta, o erro escapava (o filtro
// do catch nunca casou com a mensagem real) e todo PostToolUse saía DEGRADADO com a persona.
export const ADIAMENTO_SEM_TURNO_AUDITADO = 'audited-turn-required'

async function temTurnoAuditadoAtivo(casa, sessionId) {
  return (await resolverTurnoAtivoAuditoria(casa, sessionId)).result === 'active'
}

function adiadoSemTurnoAuditado(job) {
  return { result: 'deferred', reason: ADIAMENTO_SEM_TURNO_AUDITADO, job, prompt: null, request: null, delegation: null }
}

// N1b: o turno pode fechar entre a consulta acima e a leitura da própria porta. A porta recusa com
// um code estável e só esse code vira o mesmo adiamento; qualquer outro erro sobe como antes. Nunca
// pelo texto da mensagem.
function recusaSemTurnoAuditado(error) {
  return error?.code === ERRO_DELEGACAO_SEM_TURNO_AUDITADO
}

// AU-03: com a política do efeito ligada, a porta nega imediatamente antes do efeito com outro code
// estável. Vira adiamento como o do turno: a candidata fica como estava, a delegação segue preparada
// (sem efeito) e a próxima tentativa consulta de novo. O adiamento leva as consultas da porta.
function recusaNoEfeito(error) {
  return error?.code === ERRO_DELEGACAO_NEGADA_NO_EFEITO
}

function adiadoNegadaNoEfeito(job, error) {
  return {
    result: 'deferred',
    reason: ADIAMENTO_NEGADA_NO_EFEITO,
    job,
    prompt: null,
    request: null,
    delegation: null,
    delegationId: error.delegationId ?? null,
    authority: error.autoridade ?? null
  }
}

// aposConsultaDeTurno: costura de teste, inerte em produção (nenhum chamador a passa). Roda entre a
// consulta prévia do turno e a leitura da porta, para intercalar as duas leituras sem relógio.
export async function prepararDespachoAutomaticoFalha(casa, input, { at, aposConsultaDeTurno } = {}) {
  const sessionId = safeText(input?.sessionId, 'Identificador da sessao', 3, 500)
  const gate = { ownerAddressedOnly: input?.ownerAddressedOnly === true }
  const timestamp = now(at)

  await sincronizarAutomacaoFalhas(casa, { at: timestamp })
  const [failures, contract] = await Promise.all([lerFalhas(casa), policy()])
  const sessionFingerprint = hash(sessionId)
  const release = await lock(casa)
  try {
    const store = await load(casa)
    const pending = store.jobs.find((item) =>
      item.state === 'queued' && item.dispatchState === 'requested' &&
      item.dispatchSessionFingerprint === sessionFingerprint
    )
    if (pending) {
      const pattern = failures.patterns.find((item) => item.id === pending.patternId)
      if (!pattern) {
        await clearDispatchAfterTerminal(casa, pending, {
          state: 'cancelled',
          reason: 'Despacho perdeu o padrao de falha antes do inicio.',
          at: timestamp
        })
        pending.updatedAt = timestamp
      } else {
        if (!passaNoPortao(pending, gate)) {
          return { result: 'deferred', job: pending, prompt: null, request: null, delegation: null }
        }
        // Leitura de volta antes de reinjetar: delegação terminal, ausente ou de chave antiga
        // nunca volta ao turno. A geração fecha sem início e o job segue para geração nova.
        const bound = (await lerCicloOperacional(casa)).delegations
          .find((item) => item.id === pending.delegationId) ?? null
        const stale = !delegacaoViva(bound) || bound.correlationFingerprint !== correlationFingerprintFor(pending)
        if (stale) {
          const closed = await fecharGeracaoSemInicio(casa, pending, contract, {
            reason: 'Despacho sem inicio confirmado: delegacao vinculada terminal ou de chave antiga.',
            at: timestamp
          })
          if (closed.terminal) {
            await save(casa, store)
            return { result: 'start-unconfirmed', job: pending, prompt: null, request: null, delegation: null }
          }
        } else if (
          pending.dispatchBriefings >= contract.maximumBriefingsPerDispatchGeneration &&
          input?.briefingAfterStateChange !== true
        ) {
          // Teto de reinjeção: o mesmo briefing não volta sem mudança de estado (Q18). O vínculo
          // segue vivo até a expiração, para que um início tardio ainda correlacione; a expiração
          // fecha a geração e o job volta à fila sem destinatário.
          return { result: 'briefing-ceiling', job: pending, prompt: null, request: null, delegation: null }
        } else {
          if (!await temTurnoAuditadoAtivo(casa, sessionId)) {
            await save(casa, store)
            return adiadoSemTurnoAuditado(pending)
          }
          if (typeof aposConsultaDeTurno === 'function') await aposConsultaDeTurno()
          let neutral
          try {
            neutral = await criarSolicitacaoDelegacao(
              casa,
              solicitacaoDaFalha(pending, pattern, sessionId, contract),
              { at: timestamp }
            )
          } catch (error) {
            if (recusaNoEfeito(error)) {
              await save(casa, store)
              return adiadoNegadaNoEfeito(pending, error)
            }
            if (!recusaSemTurnoAuditado(error)) throw error
            await save(casa, store)
            return adiadoSemTurnoAuditado(pending)
          }
          pending.dispatchBriefings += 1
          pending.updatedAt = timestamp
          await save(casa, store)
          return {
            result: 'dispatch-required',
            job: pending,
            prompt: promptFor(pending, pattern),
            request: neutral.request,
            delegation: neutral.delegation,
            delegationResult: neutral.result
          }
        }
      }
    }

    if (store.jobs.some((item) => item.state === 'queued' && item.dispatchState === 'requested')) {
      await save(casa, store)
      return { result: 'busy', job: null, prompt: null, delegation: null }
    }
    if (store.jobs.filter((item) => item.state === 'running').length >= contract.maximumConcurrentJobs) {
      await save(casa, store)
      return { result: 'busy', job: null, prompt: null, delegation: null }
    }
    // X11 (revisão do #43): o job substituído sai de `running`, mas o executor dele pode seguir de pé
    // (pedido sem término do host) ou ter deixado efeito incerto (término confirmado). Até a leitura
    // de volta (EN5.6), a delegação ocupa a vaga: outro executor seria execução concorrente, ou o mesmo
    // efeito repetido por cima. Fecha a fila (fail-closed) e diz quem a segura.
    const semLeituraDeVolta = cancelamentosSemLeituraDeVolta((await lerCicloOperacionalSemGravar(casa)).store)
    if (store.jobs.filter((item) => item.state === 'running').length + semLeituraDeVolta.length >=
      contract.maximumConcurrentJobs) {
      await save(casa, store)
      return {
        result: 'busy',
        reason: 'cancellation-without-readback',
        blockingDelegations: semLeituraDeVolta.map((item) => item.id),
        job: null,
        prompt: null,
        delegation: null
      }
    }

    let job = null
    let pattern = null
    for (const candidate of store.jobs.filter((item) =>
      item.state === 'queued' && item.dispatchState === 'not-requested' &&
      (item.nextAttemptAt === null || Date.parse(item.nextAttemptAt) <= Date.parse(timestamp))
    )) {
      const current = failures.patterns.find((item) => item.id === candidate.patternId)
      if (!current || !eligible(current, contract) || generation(current) !== candidate.generationFingerprint) {
        candidate.state = 'superseded'
        await clearDispatchAfterTerminal(casa, candidate, {
          state: 'cancelled',
          reason: 'Job substituido durante a selecao do proximo despacho.',
          at: timestamp
        })
        candidate.updatedAt = timestamp
        continue
      }
      if (!passaNoPortao(candidate, gate)) continue
      job = candidate
      pattern = current
      break
    }
    if (!job) {
      await save(casa, store)
      return { result: gate.ownerAddressedOnly ? 'deferred' : 'empty', job: null, prompt: null, delegation: null }
    }
    // Consulta antes da porta: sem turno auditado, a candidata selecionada fica intacta (só a
    // limpeza de substituídos acima é gravada) e o despacho espera o próximo turno auditado.
    if (!await temTurnoAuditadoAtivo(casa, sessionId)) {
      await save(casa, store)
      return adiadoSemTurnoAuditado(job)
    }
    if (typeof aposConsultaDeTurno === 'function') await aposConsultaDeTurno()

    let neutral
    const geracaoAntes = job.dispatchGeneration
    const briefingsAntes = job.dispatchBriefings
    // Uma delegação por geração. Se a chave da geração já pertence a uma delegação que não está
    // viva (store restaurado, chave reaproveitada), a geração avança: terminal nunca é reusada.
    for (let guard = 0; ; guard += 1) {
      try {
        neutral = await criarSolicitacaoDelegacao(
          casa,
          solicitacaoDaFalha(job, pattern, sessionId, contract),
          { at: timestamp }
        )
      } catch (error) {
        if (!recusaSemTurnoAuditado(error) && !recusaNoEfeito(error)) throw error
        // Adiar deixa a candidata como estava: a geração não avança por causa da recusa.
        job.dispatchGeneration = geracaoAntes
        job.dispatchBriefings = briefingsAntes
        await save(casa, store)
        return recusaNoEfeito(error) ? adiadoNegadaNoEfeito(job, error) : adiadoSemTurnoAuditado(job)
      }
      if (delegacaoViva(neutral.delegation)) break
      if (guard >= 8) throw new Error('Despacho de falha sem geracao livre para delegacao nova.')
      job.dispatchGeneration += 1
      job.dispatchBriefings = 0
    }
    const prompt = promptFor(job, pattern)

    job.state = 'queued'
    job.dispatchState = 'requested'
    job.dispatchRequestedAt = timestamp
    job.dispatchExpiresAt = new Date(Date.parse(timestamp) + contract.dispatchTimeoutMinutes * 60_000).toISOString()
    job.dispatchSessionFingerprint = sessionFingerprint
    job.delegationId = neutral.request.delegationId
    job.authorityFingerprint = neutral.request.authority.ref
    job.startedAt = null
    job.leaseUntil = null
    job.executorFingerprint = null
    job.nextAttemptAt = null
    job.stopBlocksIssued = 0
    job.dispatchBriefings = 1
    job.updatedAt = timestamp
    await save(casa, store)
    return {
      result: 'dispatch-required',
      job,
      prompt,
      request: neutral.request,
      delegation: neutral.delegation,
      delegationResult: neutral.result
    }
  } finally {
    await release()
  }
}

// O compositor deixou o briefing de fora do turno (EN1.2): ninguém o viu, então ele não
// conta no teto de briefings da geração. Só a geração e a delegação que o prepararam são
// tocadas; o vínculo, a expiração e a geração ficam como estão (X18).
export async function devolverBriefingNaoEntregueFalha(casa, input, { at } = {}) {
  const sessionId = safeText(input?.sessionId, 'Identificador da sessao', 3, 500)
  const delegationId = safeText(input?.delegationId, 'Identificador da delegacao', 3, 500)
  const dispatchGeneration = input?.dispatchGeneration
  const timestamp = now(at)
  const sessionFingerprint = hash(sessionId)
  const release = await lock(casa)
  try {
    const store = await load(casa)
    const job = store.jobs.find((item) =>
      item.state === 'queued' && item.dispatchState === 'requested' &&
      item.dispatchSessionFingerprint === sessionFingerprint &&
      item.delegationId === delegationId &&
      item.dispatchGeneration === dispatchGeneration
    )
    if (!job || job.dispatchBriefings < 1) return { result: 'ignored', job: job ?? null }
    job.dispatchBriefings -= 1
    job.updatedAt = timestamp
    await save(casa, store)
    return { result: 'returned', job }
  } finally {
    await release()
  }
}

export async function confirmarInicioAutomacaoFalha(casa, input, { at } = {}) {
  const sessionId = safeText(input?.sessionId, 'Identificador da sessao', 3, 500)
  const delegationId = safeText(input?.delegationId, 'Identificador da delegacao', 3, 500)
  const executorId = safeText(input?.executorId ?? input?.agentId, 'Identificador do executor', 3, 500)
  const timestamp = now(at)
  await sincronizarAutomacaoFalhas(casa, { at: timestamp })
  const contract = await policy()
  const sessionFingerprint = hash(sessionId)
  const executorFingerprint = hash(executorId)
  const release = await lock(casa)
  try {
    const store = await load(casa)
    const alreadyStarted = store.jobs.find((item) =>
      item.state === 'running' && item.dispatchSessionFingerprint === sessionFingerprint &&
      item.delegationId === delegationId && item.executorFingerprint === executorFingerprint
    )
    if (alreadyStarted) return { result: 'already-started', job: alreadyStarted }

    const job = store.jobs.find((item) =>
      item.state === 'queued' && item.dispatchState === 'requested' &&
      item.dispatchSessionFingerprint === sessionFingerprint && item.delegationId === delegationId
    )
    if (!job || Date.parse(job.dispatchExpiresAt) <= Date.parse(timestamp)) return { result: 'ignored', job: null }
    if (store.jobs.filter((item) => item.state === 'running').length >= contract.maximumConcurrentJobs) {
      return { result: 'busy', job: null }
    }
    job.state = 'running'
    job.attempts += 1
    job.unstartedDispatchGenerations = 0
    job.startedAt = timestamp
    job.executorFingerprint = executorFingerprint
    job.leaseUntil = new Date(Date.parse(timestamp) + contract.leaseMinutes * 60_000).toISOString()
    job.dispatchExpiresAt = null
    job.nextAttemptAt = null
    job.stopBlocksIssued = 0
    job.updatedAt = timestamp
    await save(casa, store)
    return { result: 'started', job }
  } finally {
    await release()
  }
}

export async function localizarDespachoAtivoAutomacaoFalha(casa, input, { at } = {}) {
  const sessionId = safeText(input?.sessionId, 'Identificador da sessao', 3, 500)
  const sessionFingerprint = hash(sessionId)
  const store = await sincronizarAutomacaoFalhas(casa, { at })
  const matches = store.jobs.filter((item) =>
    item.state === 'queued' &&
    item.dispatchState === 'requested' &&
    item.dispatchSessionFingerprint === sessionFingerprint &&
    item.delegationId !== null
  )
  if (matches.length > 1) {
    throw new Error('Mais de um despacho de falha ativo para a mesma sessao.')
  }
  return { result: matches.length === 1 ? 'found' : 'empty', job: matches[0] ?? null }
}

export async function exigirInicioDespachoAntesDaParada(casa, input, { at } = {}) {
  const sessionId = safeText(input?.sessionId, 'Identificador da sessao', 3, 500)
  const timestamp = now(at)
  const sessionFingerprint = hash(sessionId)
  const release = await lock(casa)
  try {
    const store = await load(casa)
    const job = store.jobs.find((item) =>
      item.state === 'queued' && item.dispatchState === 'requested' &&
      item.dispatchSessionFingerprint === sessionFingerprint
    )
    if (!job) return { result: 'clear', decision: null, reason: null, job: null }
    if (input?.stopHookActive === true || job.stopBlocksIssued >= 1) {
      return { result: 'pending-recursion', decision: null, reason: null, job }
    }
    job.stopBlocksIssued += 1
    job.updatedAt = timestamp
    await save(casa, store)
    return {
      result: 'start-required',
      decision: 'block',
      reason: [
        '[failure-dispatch-not-started] A automação proativa ainda não recebeu prova real de início.',
        `Trabalho: ${job.id}.`,
        `Delegação: ${job.delegationId}.`,
        'O adaptador interno deve iniciar agora o executor; somente o evento neutro `started` libera este gate.'
      ].join(' '),
      job
    }
  } finally {
    await release()
  }
}

async function complete(casa, id, evidenceId, { at } = {}) {
  const safe = safeText(evidenceId, 'Identificador da evidência', 3, 500)
  const timestamp = now(at)
  const [failures, contract] = await Promise.all([lerFalhas(casa), policy()])
  const release = await lock(casa)
  try {
    const store = await load(casa)
    const job = store.jobs.find((item) => item.id === id)
    if (!job) return { result: 'not-found', job: null }
    const pattern = failures.patterns.find((item) => item.id === job.patternId)
    if (!pattern || generation(pattern) !== job.generationFingerprint) {
      job.state = 'superseded'
      await clearDispatchAfterTerminal(casa, job, {
        state: 'cancelled',
        reason: 'Geracao de evidencia substituida durante a execucao.',
        at: timestamp
      })
      job.reasonFingerprint = hash('geracao de evidencia substituida durante a execucao')
      job.updatedAt = timestamp
      await save(casa, store)
      return { result: 'stale-generation', job }
    }
    if (!avaliacaoComprovada(pattern, job, contract)) return { result: 'not-evaluated', requiredStatus: 'evaluated', job }
    if (job.state === 'completed' && job.evidenceFingerprint === null) {
      job.evidenceFingerprint = hash(safe)
      job.reasonFingerprint = null
      job.reasonClass = null
      job.updatedAt = timestamp
      await save(casa, store)
      return { result: 'completed', job }
    }
    if (job.state !== 'running') return { result: 'not-running', job }
    // A conclusão do executor é degrau 1: fica registrada no job e só fecha com a leitura do
    // Omni sobre a delegação desta geração (EN3.1, X1, Q22). Pedida antes do relato, fecha no
    // relato; pedida depois, fecha aqui.
    job.evidenceFingerprint = hash(safe)
    job.updatedAt = timestamp
    const fechamento = await fecharRetornoDelegado(casa, job, pattern, { at: timestamp })
    if (fechamento.result === 'closed') concluirJob(job, job.evidenceFingerprint, timestamp)
    await save(casa, store)
    return {
      result: fechamento.result === 'closed' ? 'completed' : 'completion-requested',
      delegation: fechamento.result,
      job
    }
  } finally {
    await release()
  }
}

// Mesmo critério de prova de complete(): o padrão avaliado e aprovado com testes de correção
// distintos, consistentes e deste job.
function avaliacaoComprovada(pattern, job, contract) {
  const successfulTests = pattern.fixTests.filter((item) =>
    item.verified && item.success && item.consistent && item.automationJobId === job.id &&
    item.hypothesisFingerprint === pattern.analysis?.hypothesisFingerprint
  )
  const distinctActions = new Set(successfulTests.map((item) => item.auditActionId)).size
  const distinctExecutions = new Set(successfulTests.map((item) => item.executionFingerprint)).size
  const consistentStrategies = new Set(successfulTests.map((item) => item.strategyFingerprint)).size <= 1
  const consistentCriteria = new Set(successfulTests.map((item) => item.criterionFingerprint)).size <= 1
  return pattern.status === 'evaluated' && pattern.evaluation?.passed === true &&
    distinctActions >= contract.minimumSuccessfulFixTests && distinctExecutions >= contract.minimumSuccessfulFixTests &&
    consistentStrategies && consistentCriteria
}

function concluirJob(job, evidenceFingerprint, timestamp) {
  job.state = 'completed'
  clearDispatch(job)
  job.evidenceFingerprint = evidenceFingerprint
  job.reasonFingerprint = null
  job.reasonClass = null
  job.requiredEffectFingerprint = null
  job.targetFingerprint = null
  job.updatedAt = timestamp
}

// Leitura de volta na sincronização: só para o job cuja conclusão o executor já pediu nesta geração.
async function retomarRetornoDelegado(casa, job, failures, contract, timestamp) {
  const pattern = failures.patterns.find((item) => item.id === job.patternId)
  if (!pattern || generation(pattern) !== job.generationFingerprint) return false
  const fechamento = await fecharRetornoDelegado(casa, job, pattern, { at: timestamp })
  if (fechamento.result === 'contradiction') {
    job.evidenceFingerprint = null
    job.updatedAt = timestamp
    return false
  }
  if (fechamento.result !== 'closed' || !avaliacaoComprovada(pattern, job, contract)) return false
  concluirJob(job, job.evidenceFingerprint, timestamp)
  return true
}

// Retorno delegado da geração corrente (EN3.1). Relatada e com verificação auditada desta
// delegação (teste de correção do job gravado depois do início dela): verificada e encerrada.
// Em execução: espera o relato. Avaliação reprovada: contradição provada, "falhou". Sem prova:
// nada muda aqui; no fim do lease a delegação fica "não verificado".
async function fecharRetornoDelegado(casa, job, pattern, { at }) {
  const cycle = await lerCicloOperacional(casa)
  const delegation = cycle.delegations.find((item) => item.id === job.delegationId) ?? null
  if (!delegation) return { result: 'delegation-missing', delegation: null }
  if (delegation.state === 'closed' && delegation.finalOutcome === 'verified') return { result: 'closed', delegation }
  if (delegation.state === 'running') return { result: 'awaiting-report', delegation }
  if (delegation.state !== 'reported') return { result: 'delegation-not-current', delegation }
  const contexto = { delegacao: delegation, delegacaoCorrente: job.delegationId, geracao: job.dispatchGeneration }
  if (pattern.evaluation?.passed === false) {
    const evidencia = `failure-evaluation:${pattern.id}:${pattern.evaluation.evaluatedAt ?? 'unknown'}`
    const decisao = decidirRetornoDelegado({ ...contexto, evento: { gatilho: 'contradicao', origem: 'omni', evidencia } })
    if (decisao.decisao !== 'aplicar') return { result: 'unverified', delegation }
    const falhou = await atualizarDelegacao(casa, delegation.id, decisao.para, {
      reason: 'A avaliacao do padrao reprovou o retorno relatado pelo executor.',
      evidence: evidencia
    }, { at })
    return { result: 'contradiction', delegation: falhou.delegation }
  }
  const inicio = [...delegation.transitionHistory].reverse().find((item) => item.to === 'running')?.recordedAt
  const prova = inicio
    ? [...pattern.fixTests].reverse().find((item) =>
        item.verified && item.success && item.consistent && item.automationJobId === job.id &&
        Date.parse(item.actionRecordedAt) >= Date.parse(inicio))
    : null
  if (!prova) return { result: 'unverified', delegation }
  const decisao = decidirRetornoDelegado({
    ...contexto,
    evento: { gatilho: 'verificacao', origem: 'omni', evidencia: prova.auditEvidenceId }
  })
  if (decisao.decisao !== 'aplicar') return { result: 'unverified', delegation }
  const fechado = await verificarEFecharDelegacaoFalha(casa, delegation.id, {
    verificationActionId: prova.auditActionId,
    verificationEvidenceId: prova.auditEvidenceId,
    notBefore: inicio
  }, { at })
  return {
    result: ['closed', 'duplicate'].includes(fechado.result) ? 'closed' : fechado.result,
    delegation: fechado.delegation
  }
}

// Relato correlacionado do executor (SubagentStop). Fecha o retorno se a conclusão já foi pedida
// nesta geração; relato de delegação que não é a corrente do job não acha job (Q22).
export async function registrarRelatoAutomacaoFalha(casa, { delegationId } = {}, { at } = {}) {
  if (typeof delegationId !== 'string' || delegationId.length === 0) return { result: 'ignored', job: null }
  const timestamp = now(at)
  const [failures, contract] = await Promise.all([lerFalhas(casa), policy()])
  const release = await lock(casa)
  try {
    const store = await load(casa)
    const job = store.jobs.find((item) => item.state === 'running' && item.delegationId === delegationId)
    if (!job) return { result: 'ignored', job: null }
    if (job.evidenceFingerprint === null) return { result: 'awaiting-completion', job }
    const pattern = failures.patterns.find((item) => item.id === job.patternId)
    if (!pattern || generation(pattern) !== job.generationFingerprint) return { result: 'stale-generation', job }
    const fechamento = await fecharRetornoDelegado(casa, job, pattern, { at: timestamp })
    if (fechamento.result === 'contradiction') {
      job.evidenceFingerprint = null
      job.updatedAt = timestamp
      await save(casa, store)
      return { result: 'contradiction', job }
    }
    if (fechamento.result !== 'closed' || !avaliacaoComprovada(pattern, job, contract)) {
      return { result: fechamento.result === 'closed' ? 'not-evaluated' : fechamento.result, job }
    }
    concluirJob(job, job.evidenceFingerprint, timestamp)
    await save(casa, store)
    return { result: 'completed', job }
  } finally {
    await release()
  }
}

export function concluirAutomacaoFalha(casa, id, evidenceId, options) {
  return complete(casa, id, evidenceId, options)
}

export async function bloquearAutomacaoFalha(casa, id, reason, options = {}) {
  const safeReason = safeText(reason, 'Motivo seguro', 3, 500)
  const kind = options.kind ?? 'retryable'
  if (!['retryable', 'owner-authority'].includes(kind)) {
    throw new Error('Tipo de interrupção inválido; use retryable ou owner-authority.')
  }
  const timestamp = now(options.at)
  await sincronizarAutomacaoFalhas(casa, { at: timestamp })
  const contract = await policy()
  const release = await lock(casa)
  try {
    const store = await load(casa)
    const job = store.jobs.find((item) => item.id === id)
    if (!job) return { result: 'not-found', job: null }
    if (job.state !== 'running') return { result: 'not-running', job }
    if (kind === 'retryable') {
      const evidenceId = safeText(options.evidenceId, 'Evidência da tentativa', 3, 500)
      const strategy = safeText(options.strategy, 'Estratégia tentada', 3, 500)
      const strategyFingerprint = hash(strategy)
      if (job.strategyFingerprints.includes(strategyFingerprint)) return { result: 'strategy-repeated', job }
      // EN5.15 (Q16; 85): teto por estratégia (a mesma não se repete) e orçamento de estratégias distintas
      // por job, do contrato. Esgotado, o job fica terminal com motivo, sem nova tentativa nem destinatário.
      if (job.strategyFingerprints.length + 1 >= contract.maximumStrategiesPerJob) {
        job.state = STRATEGY_BUDGET_STATE
        await clearDispatchAfterTerminal(casa, job, {
          state: 'failed',
          reason: 'Tentativa falhou e o orcamento de estrategias do job se esgotou.',
          at: timestamp
        })
        job.reasonClass = 'strategy-budget'
        job.reasonFingerprint = hash(`strategy-budget:${safeReason}|${evidenceId}`)
        job.requiredEffectFingerprint = null
        job.targetFingerprint = null
        job.nextAttemptAt = null
        job.strategyFingerprints.push(strategyFingerprint)
        job.updatedAt = timestamp
        await save(casa, store)
        return { result: STRATEGY_BUDGET_STATE, job }
      }
      job.state = 'queued'
      await clearDispatchAfterTerminal(casa, job, {
        state: 'failed',
        reason: 'Tentativa falhou e foi reagendada com estrategia diferente.',
        at: timestamp
      })
      job.reasonClass = 'retryable'
      job.reasonFingerprint = hash(`${safeReason}|${evidenceId}`)
      job.requiredEffectFingerprint = null
      job.targetFingerprint = null
      // Backoff limits expensive retry loops; exhaustion never becomes permission.
      const delayMs = job.attempts < 3 ? 0 : Math.min(86_400_000, 300_000 * 2 ** Math.min(9, job.attempts - 3))
      job.nextAttemptAt = new Date(Date.parse(timestamp) + delayMs).toISOString()
      job.strategyFingerprints.push(strategyFingerprint)
      job.updatedAt = timestamp
      await save(casa, store)
      return { result: 'retry-scheduled', job }
    }

    const effect = safeText(options.effect, 'Efeito que exige autoridade', 3, 80)
    const target = safeText(options.target, 'Alvo concreto da expansão', 3, 500)
    if (!contract.ownerAuthorityEffects.includes(effect)) throw new Error(`Efeito fora da taxonomia de autoridade: ${effect}`)
    if (job.authorityFingerprint === null) throw new Error('Expansão de autoridade sem envelope de origem verificável.')
    const boundary = safeText(options.boundary, 'Limite concreto de autoridade', 10, 500)
    const evidenceId = safeText(options.evidenceId, 'Evidência real do limite', 3, 240)
    const audit = await lerAuditoriaAutocorrecao(casa)
    const evidence = audit.turns.flatMap(turn => turn.evidence).find(item => item.id === evidenceId)
    if (!evidence || Date.parse(evidence.recordedAt) < Date.parse(job.startedAt)) {
      throw new Error('Expansão de autoridade exige evidência auditada desta tentativa.')
    }
    const receipt = { jobId: job.id, authorityFingerprint: job.authorityFingerprint,
      effect, target, boundary, reason: safeReason, evidenceId, recordedAt: timestamp }
    // Private local details do not enter the portable learning store or Git.
    const receiptPath = authorityReceiptPath(casa, job.id)
    await mkdir(dirname(receiptPath), { recursive: true })
    await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    job.state = 'needs-owner'
    await clearDispatchAfterTerminal(casa, job, {
      state: 'cancelled',
      reason: 'Execucao interrompida por expansao material de autoridade.',
      at: timestamp,
      preserveAuthority: true
    })
    job.reasonClass = 'owner-authority'
    job.reasonFingerprint = hash(safeReason)
    job.requiredEffectFingerprint = hash(effect)
    job.targetFingerprint = hash(target)
    job.nextAttemptAt = null
    job.updatedAt = timestamp
    await save(casa, store)
    return { result: 'needs-owner', job }
  } finally {
    await release()
  }
}
