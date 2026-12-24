import { createHash } from 'node:crypto'

import { registrarAcaoAuditoria, registrarDelegacaoAuditoria } from './auditoria-autocorrecao.mjs'
import {
  confirmarInicioAutomacaoFalha,
  devolverBriefingNaoEntregueFalha,
  lerAutomacaoFalhas,
  localizarDespachoAtivoAutomacaoFalha,
  prepararDespachoAutomaticoFalha
} from './automacao-falhas.mjs'
import {
  adiarDespachoAutomaticoMelhoria,
  confirmarInicioAutomacaoMelhoria,
  lerAutomacaoMelhorias,
  localizarDespachoAtivoAutomacaoMelhoria,
  prepararDespachoAutomaticoMelhoria,
  registrarRelatoAutomacaoMelhoria
} from './automacao-melhorias.mjs'
import { lerCicloOperacional, observarEvento } from './ciclo-operacional.mjs'
import {
  CONTRATO_PORTA_DELEGACAO,
  receberEventoDelegacao
} from './porta-delegacao.mjs'

const TERMINAL_DELEGATION_STATES = new Set(['verified', 'closed', 'failed', 'cancelled', 'archived'])

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function agora(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function texto(value, maximum = 500) {
  const result = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return result ? result.slice(0, maximum) : null
}

function evento({ delegationId, kind, executorRef = null, summary, evidenceRefs, eventKey, at }) {
  return {
    schemaVersion: 1,
    contract: CONTRATO_PORTA_DELEGACAO,
    messageType: 'event',
    eventId: `claude-${kind}-${hash(eventKey).slice(0, 32)}`,
    delegationId,
    kind,
    occurredAt: agora(at),
    executorRef,
    summary,
    evidenceRefs
  }
}

function referenciasDeInicio(input, delegation, executorRef) {
  const refs = [{ kind: 'execution', ref: `claude-agent-start:${executorRef}` }]
  if (delegation.authorityEnvelope.risk.mode !== 'prepare-and-proceed') return refs

  const checkpoint = texto(input?.checkpoint_ref ?? input?.checkpointRef, 240)
  const rollback = texto(input?.rollback_ref ?? input?.rollbackRef, 240)
  const compensation = texto(input?.compensation_ref ?? input?.compensationRef, 240)
  if (checkpoint && (rollback || compensation)) {
    refs.push({ kind: 'checkpoint', ref: checkpoint })
    refs.push(rollback
      ? { kind: 'rollback', ref: rollback }
      : { kind: 'compensation', ref: compensation })
    return refs
  }

  // Delegacoes antigas nao declaravam classes de efeito. Nesse caso, o unico
  // efeito verificavel neste ponto e abrir o executor isolado: o estado
  // preparado e o checkpoint, e interromper o executor e a compensacao. Uma
  // solicitacao neutra com efeitos declarados continua obrigada a fornecer
  // referencias materiais do alvo; o adaptador nao as inventa.
  if (delegation.authorityEnvelope.effectFingerprints.length === 0) {
    refs.push({ kind: 'checkpoint', ref: `claude-pre-start:${delegation.id}` })
    refs.push({ kind: 'compensation', ref: `claude-stop-executor:${executorRef}` })
    return refs
  }
  throw new Error('Inicio Claude exige checkpoint e rollback ou compensacao explicitos para efeitos declarados.')
}

export function enriquecerEventoFerramentaClaude(input) {
  const toolName = texto(input?.tool_name, 80)
  const operationClass = /^(?:Agent|TaskStop)$/i.test(toolName ?? '')
    ? 'delegation-control'
    : null
  return operationClass ? { ...input, omni_operation_class: operationClass } : input
}

export async function registrarEntregaClaude(casa, request, { source = 'claude-visible-output', at } = {}) {
  const safeSource = texto(source, 160) ?? 'claude-visible-output'
  return receberEventoDelegacao(casa, evento({
    delegationId: request.delegationId,
    kind: 'delivered',
    summary: 'O adaptador Claude tornou o briefing visivel no canal de destino.',
    evidenceRefs: [{ kind: 'delivery', ref: `${safeSource}:${request.delegationId}` }],
    eventKey: `${request.delegationId}:${safeSource}`,
    at
  }))
}

// A entrega só é verdade depois da montagem do turno: o compositor pode deixar o briefing
// de fora inteiro (EN1.2). Por isso o preparo devolve o texto e a entrega separados; quem
// monta o turno chama `confirmar` só se o bloco entrou e `devolver` se ele saiu.
async function prepararContextoFalhasClaude(
  casa,
  {
    sessionId = 'session-unknown',
    hookEventName = 'UserPromptSubmit',
    at,
    ownerAddressedOnly = false,
    briefingAfterStateChange = false
  } = {}
) {
  const dispatch = await prepararDespachoAutomaticoFalha(
    casa,
    { sessionId, ownerAddressedOnly, briefingAfterStateChange },
    { at }
  )
  if (dispatch.result !== 'dispatch-required') return null
  const context = [
    `[failure-dispatch-required] AUTOMAÇÃO DE FALHAS: o trabalho ${dispatch.job.id} continua obrigatório até o adaptador registrar um início real.`,
    'TRABALHO DE FUNDO: não mencione este job, sua fila ou sua autorização na resposta ao proprietário, salvo se a mensagem atual pedir por ele ou se ele bloquear causalmente o pedido atual.',
    `Delegação explícita: ${dispatch.request.delegationId}. O briefing está visível abaixo.`,
    `O runtime registrou \`dispatch-required\` (geração ${dispatch.job.dispatchGeneration} do despacho); attempts continua em ${dispatch.job.attempts === 0 ? 'zero' : dispatch.job.attempts} e isso não alega execução.`,
    'O adaptador interno deve iniciar agora um subagente em segundo plano com o briefing integral abaixo, sem repassar esta etapa nem pedir nova autorização ao proprietário:',
    '<failure-dispatch-briefing>',
    dispatch.prompt,
    '</failure-dispatch-briefing>'
  ].join('\n')
  return {
    context,
    entrega: {
      confirmar: () => registrarEntregaClaude(casa, dispatch.request, {
        source: `hook-additional-context:${hookEventName}`,
        at
      }),
      // Briefing que não entrou no turno não conta no teto da geração (X18).
      devolver: () => devolverBriefingNaoEntregueFalha(casa, {
        sessionId,
        delegationId: dispatch.request.delegationId,
        dispatchGeneration: dispatch.job.dispatchGeneration
      }, { at })
    }
  }
}

async function entregarAgora(preparado) {
  if (!preparado) return null
  await preparado.entrega.confirmar()
  return preparado.context
}

export async function contextoAutomacaoFalhasClaude(casa, options = {}) {
  return entregarAgora(await prepararContextoFalhasClaude(casa, options))
}

async function prepararContextoMelhoriasClaude(
  casa,
  { sessionId = 'session-unknown', hookEventName = 'UserPromptSubmit', at } = {}
) {
  const dispatch = await prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at })
  if (dispatch.result !== 'dispatch-required') return null
  const context = [
    `[implementation-dispatch-required] AUTOCORRECAO OPERACIONAL: o trabalho ${dispatch.job.id} permanece aberto ate patch, testes, recibo auditado e release instalada.`,
    'TRABALHO DE FUNDO: não mencione este job, sua fila ou sua autorização na resposta ao proprietário, salvo se a mensagem atual pedir por ele ou se ele bloquear causalmente o pedido atual.',
    `Delegacao explicita: ${dispatch.request.delegationId}. O briefing integral esta visivel abaixo.`,
    'O adaptador interno deve iniciar agora um subagente em segundo plano. A autoridade permanente cobre somente correcao reversivel no repositorio canonico do Omni; esta etapa nao deve ser repassada nem pedir nova aprovacao ao proprietario.',
    '<operational-improvement-dispatch-briefing>',
    dispatch.prompt,
    '</operational-improvement-dispatch-briefing>'
  ].join('\n')
  return {
    context,
    entrega: {
      confirmar: () => registrarEntregaClaude(casa, dispatch.request, {
        source: `hook-additional-context:${hookEventName}:operational-improvement`,
        at
      }),
      // A melhoria não conta briefings: a delegação segue `prepared` até a entrega real.
      devolver: async () => ({ result: 'ignored', job: dispatch.job })
    }
  }
}

export async function contextoAutomacaoMelhoriasClaude(casa, options = {}) {
  return entregarAgora(await prepararContextoMelhoriasClaude(casa, options))
}

// entregaAposMontagem: o chamador monta o turno e decide a entrega pelo bloco que entrou.
// O resultado traz `entrega` ({ confirmar, devolver }) e o `delivered` não é gravado aqui.
// Sem a opção, a entrega é gravada no preparo, como antes (chamadores e testes antigos).
export async function contextoProximaAutomacaoClaude(
  casa,
  {
    sessionId = 'session-unknown',
    hookEventName = 'UserPromptSubmit',
    at,
    onlyIfIdle = false,
    interactiveOwnerSession = false,
    entregaAposMontagem = false
  } = {}
) {
  const resolver = async (preparado) => {
    if (!preparado) return { context: null, entrega: null }
    if (entregaAposMontagem) return { context: preparado.context, entrega: preparado.entrega }
    return { context: await entregarAgora(preparado), entrega: null }
  }
  const contextoFalha = async (options) => resolver(await prepararContextoFalhasClaude(casa, options))
  const contextoMelhoria = async (options) => resolver(await prepararContextoMelhoriasClaude(casa, options))
  const [activeFailure, activeImprovement] = await Promise.all([
    localizarDespachoAtivoAutomacaoFalha(casa, { sessionId }, { at }),
    localizarDespachoAtivoAutomacaoMelhoria(casa, { sessionId })
  ])
  const [failures, improvements] = await Promise.all([lerAutomacaoFalhas(casa), lerAutomacaoMelhorias(casa)])
  if (failures.jobs.some(job => job.state === 'running') || improvements.jobs.some(job => job.state === 'running')) {
    return { kind: 'executor-running', context: null }
  }
  // Portão de sessão viva, afinado por estado E por momento. Durante o turno interativo do dono o
  // loop NÃO convida o nascimento de executor de fundo novo: candidato pronto (queued/dispatch-ready)
  // spawnaria a fase pesada (suíte com processos + mutação no repositório canônico), estourando
  // janela de console e sujando a árvore no meio do trabalho ao vivo — foi o flood da
  // apresentação (13/10). Esse fica para o contexto ocioso/não-interativo.
  //
  // DUAS exceções, ambas por NÃO spawnarem fase pesada na frente do dono:
  // 1. onlyIfIdle (PostToolUse de ferramenta primária que DEU CERTO) é o ponto de CONTINUAÇÃO DE
  //    FILA projetado — a ferramenta passou, a sessão progride, pega o próximo job. É o lugar
  //    histórico do despacho (por isso o caminho PostToolUse já liga onlyIfIdle). O que precisa ser
  //    contido é o prompt vivo do dono (UserPromptSubmit) e o candidato recém-nascido de uma FALHA
  //    no turno vivo (PostToolUseFailure, onlyIfIdle=false) — não esta continuação controlada.
  // 2. o JOB A DESPACHAR é endereçado ao dono e não spawna fase pesada: diagnosisOnly (diagnóstico
  //    local somente leitura; o needs-owner de reivindicação legada sem recibo é rebaixado a este
  //    na sincronização). O portão olha esse job e o destinatário (a sessão), nunca a fila inteira:
  //    um job alheio parado em needs-owner não abre o turno do dono para outro job (X18, P0-3).
  //    needs-owner nunca é despachado, então não tem o que abrir.
  // Candidato queued cru (diagnosisOnly=false), fora do ponto ocioso, segue adiado.
  const portaoInterativo = interactiveOwnerSession && !onlyIfIdle
  const pendenteForaDoPortao = activeFailure.job
    ? activeFailure.job.diagnosisOnly !== true
    : Boolean(activeImprovement.job)
  if (portaoInterativo && pendenteForaDoPortao) {
    return { kind: 'deferred-interactive-session', context: null }
  }
  const ownerAddressedOnly = portaoInterativo
  if (onlyIfIdle && (activeFailure.job || activeImprovement.job)) return { kind: 'already-dispatched', context: null }
  if (activeFailure.job && activeImprovement.job) {
    const deferred = await adiarDespachoAutomaticoMelhoria(casa, {
      sessionId,
      reason: 'arbitragem sequencial priorizou a automacao de falha; melhoria retorna a fila'
    }, { at })
    if (deferred.result !== 'deferred') {
      return { kind: 'ambiguous-pending', context: null }
    }
    // A arbitragem mudou o estado da sessão (a melhoria saiu): o briefing da falha volta uma vez,
    // agora sem ambiguidade de vínculo. Sem essa mudança o teto da geração vale (Q18).
    const failure = await contextoFalha({
      sessionId, hookEventName, at, ownerAddressedOnly, briefingAfterStateChange: true
    })
    return { kind: 'failure', ...failure, deferredImprovementJobId: deferred.job.id }
  }
  if (activeFailure.job) {
    const failure = await contextoFalha({ sessionId, hookEventName, at, ownerAddressedOnly })
    return { kind: 'failure', ...failure }
  }
  if (activeImprovement.job) {
    return { kind: 'improvement-pending', context: null }
  }
  const failure = await contextoFalha({ sessionId, hookEventName, at, ownerAddressedOnly })
  if (failure.context) return { kind: 'failure', ...failure }
  if (portaoInterativo) return { kind: 'deferred-interactive-session', context: null }
  const improvement = await contextoMelhoria({ sessionId, hookEventName, at })
  return improvement.context ? { kind: 'improvement', ...improvement } : { kind: null, context: null }
}

async function delegacaoDoInicio(casa, input) {
  const explicit = texto(input?.delegation_id ?? input?.delegationId, 500)
  if (explicit) return { delegationId: explicit, automationJob: null, source: 'explicit-hook-field' }
  const [failure, improvement] = await Promise.all([
    localizarDespachoAtivoAutomacaoFalha(casa, { sessionId: input?.session_id }),
    localizarDespachoAtivoAutomacaoMelhoria(casa, { sessionId: input?.session_id })
  ])
  const pending = [
    failure.job?.delegationId ? { job: failure.job, source: 'failure-job-binding' } : null,
    improvement.job?.delegationId ? { job: improvement.job, source: 'improvement-job-binding' } : null
  ].filter(Boolean)
  if (pending.length === 0) return { delegationId: null, automationJob: null, source: null }
  if (pending.length > 1) {
    return { delegationId: null, automationJob: null, source: 'ambiguous-automation-binding' }
  }
  return {
    delegationId: pending[0].job.delegationId,
    automationJob: pending[0].job,
    source: pending[0].source
  }
}

export async function adaptarInicioSubagenteClaude(casa, input, { at } = {}) {
  const executorRef = texto(input?.agent_id, 500)
  if (!executorRef) return { result: 'ignored', delegation: null, automation: null }
  const binding = await delegacaoDoInicio(casa, input)
  if (!binding.delegationId) {
    await observarEvento(casa, {
      eventType: 'delegation-start-uncorrelated',
      sessionId: input?.session_id,
      evidenceId: `claude-uncorrelated-start:${executorRef}`,
      cwd: input?.cwd,
      status: 'rejected',
      summary: 'Executor iniciou sem delegationId ou binding explicito do adaptador.'
    }, { at })
    return { result: 'uncorrelated', delegation: null, automation: null }
  }

  const cycle = await lerCicloOperacional(casa)
  const delegation = cycle.delegations.find((item) => item.id === binding.delegationId)
  if (!delegation) throw new Error('Delegacao Claude sem correlacao no ciclo operacional.')
  if (delegation.sessionFingerprint !== hash(input?.session_id ?? 'session-unknown')) {
    throw new Error('Inicio Claude nao corresponde a delegacao da sessao atual.')
  }
  if (TERMINAL_DELEGATION_STATES.has(delegation.state)) {
    return {
      result: 'ignored-stale',
      delegation,
      audit: null,
      automation: null,
      correlationSource: binding.source
    }
  }

  const transition = await receberEventoDelegacao(casa, evento({
    delegationId: binding.delegationId,
    kind: 'started',
    executorRef,
    summary: 'O adaptador Claude confirmou o inicio real do executor.',
    evidenceRefs: referenciasDeInicio(input, delegation, executorRef),
    eventKey: `${binding.delegationId}:${executorRef}:start`,
    at
  }))
  const audit = await registrarDelegacaoAuditoria(casa, input, 'running', { at })
  const [failureAutomation, improvementAutomation] = await Promise.all([
    confirmarInicioAutomacaoFalha(casa, {
      sessionId: input?.session_id,
      delegationId: binding.delegationId,
      executorId: executorRef
    }, { at }),
    confirmarInicioAutomacaoMelhoria(casa, {
      sessionId: input?.session_id,
      delegationId: binding.delegationId,
      executorId: executorRef
    }, { at })
  ])
  const automation = failureAutomation.result !== 'ignored'
    ? failureAutomation
    : improvementAutomation
  await observarEvento(casa, {
    eventType: 'delegation-start',
    sessionId: input?.session_id,
    evidenceId: `claude-start:${binding.delegationId}:${executorRef}`,
    cwd: input?.cwd,
    status: transition.result,
    summary: `Executor ${texto(input?.agent_type, 80) ?? 'externo'} iniciado`
  }, { at })
  return { ...transition, audit, automation, correlationSource: binding.source }
}

// Acao de ferramenta de um executor delegado. So entra no ledger quando o
// executor ja foi vinculado a uma delegacao viva desta sessao pelo evento
// `started`; executor sem correlacao continua invisivel ao ledger.
export async function registrarAcaoSubagenteClaude(casa, input, { at } = {}) {
  const executorRef = texto(input?.agent_id, 500)
  if (!executorRef) return { result: 'ignored', action: null, delegationId: null }
  const cycle = await lerCicloOperacional(casa)
  const agentFingerprint = hash(executorRef)
  const sessionFingerprint = hash(input?.session_id ?? 'session-unknown')
  const delegation = cycle.delegations.find((item) =>
    item.agentFingerprint === agentFingerprint &&
    item.sessionFingerprint === sessionFingerprint &&
    !TERMINAL_DELEGATION_STATES.has(item.state)
  )
  if (!delegation) return { result: 'uncorrelated', action: null, delegationId: null }
  const registered = await registrarAcaoAuditoria(casa, input, { at })
  return { ...registered, delegationId: delegation.id }
}

async function delegacaoDoFim(casa, input) {
  const explicit = texto(input?.delegation_id ?? input?.delegationId, 500)
  if (explicit) return explicit
  const executorRef = texto(input?.agent_id, 500)
  if (!executorRef) return null
  const cycle = await lerCicloOperacional(casa)
  const fingerprint = hash(executorRef)
  const sessionFingerprint = hash(input?.session_id ?? 'session-unknown')
  return cycle.delegations.find((item) =>
    item.agentFingerprint === fingerprint && item.sessionFingerprint === sessionFingerprint
  )?.id ?? null
}

export async function adaptarFimSubagenteClaude(casa, input, { at } = {}) {
  const executorRef = texto(input?.agent_id, 500)
  const delegationId = await delegacaoDoFim(casa, input)
  if (!executorRef || !delegationId) {
    await observarEvento(casa, {
      eventType: 'delegation-report-uncorrelated',
      sessionId: input?.session_id,
      evidenceId: `claude-uncorrelated-report:${executorRef ?? 'unknown'}`,
      cwd: input?.cwd,
      status: 'rejected',
      summary: 'Relato recusado sem correlacao explicita com uma delegacao iniciada.'
    }, { at })
    return { result: 'uncorrelated', delegation: null }
  }

  const cycle = await lerCicloOperacional(casa)
  const delegation = cycle.delegations.find((item) => item.id === delegationId)
  if (!delegation || delegation.sessionFingerprint !== hash(input?.session_id ?? 'session-unknown')) {
    throw new Error('Relato Claude nao corresponde a delegacao da sessao atual.')
  }
  if (TERMINAL_DELEGATION_STATES.has(delegation.state)) {
    return { result: 'ignored-stale', delegation, audit: null, automation: null }
  }

  const audit = await registrarDelegacaoAuditoria(casa, input, 'reported', { at })
  if (!audit.action?.id || !audit.evidence?.id) {
    return { result: 'audit-binding-required', delegation: null, audit }
  }
  const rawSummary = texto(input?.last_assistant_message, 1000)
  const transition = await receberEventoDelegacao(casa, evento({
    delegationId,
    kind: 'reported',
    executorRef,
    summary: `Relato do executor recebido (${rawSummary?.length ?? 0} caracteres).`,
    evidenceRefs: [{
      kind: 'report',
      ref: texto(input?.agent_transcript_path, 240) ?? `claude-agent-report:${executorRef}`
    }],
    eventKey: `${delegationId}:${executorRef}:report:${input?.agent_transcript_path ?? ''}`,
    at
  }), {
    reportAudit: {
      actionId: audit.action.id,
      evidenceId: audit.evidence.id
    },
    at
  })
  const automation = await registrarRelatoAutomacaoMelhoria(casa, {
    delegationId,
    lastAssistantMessage: input?.last_assistant_message
  }, { at })
  await observarEvento(casa, {
    eventType: 'delegation-report',
    sessionId: input?.session_id,
    evidenceId: `claude-report:${delegationId}:${executorRef}`,
    cwd: input?.cwd,
    status: transition.result,
    summary: `Relato do executor recebido (${rawSummary?.length ?? 0} caracteres)`
  }, { at })
  return { ...transition, audit, automation }
}
