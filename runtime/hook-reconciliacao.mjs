import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ClaudeActivationStore } from '../dist/adapters/claude/activation-store.js'
import { casaDoOmni } from './memoria.mjs'
import { acquireLocalFileLock } from '../dist/adapters/local-json/node-local-file-lock.js'

// P7 (C9): os módulos da reconciliação (auditoria, automações, ciclo e telemetria) só carregam depois do
// portão de ativação. Sessão comum da máquina não paga a importação deles nem abre arquivo da casa.
// As etapas: sincronizarAutomacaoFalhas, lerAutomacaoMelhorias, delegacoesAtivasDasMelhorias,
// reconciliarDelegacoesOperacionais, reconciliarTurnosPendentesAuditoria e registrarTelemetriaAutocorrecao.
let modulosDaReconciliacao = null
function carregarReconciliacao() {
  modulosDaReconciliacao ??= Promise.all([
    import('./auditoria-autocorrecao.mjs'),
    import('./automacao-falhas.mjs'),
    import('./automacao-melhorias.mjs'),
    import('./ciclo-operacional.mjs'),
    import('./telemetria-autocorrecao.mjs')
  ]).then(([auditoria, falhas, melhorias, ciclo, telemetria]) => ({
    reconciliarTurnosPendentesAuditoria: auditoria.reconciliarTurnosPendentesAuditoria,
    sincronizarAutomacaoFalhas: falhas.sincronizarAutomacaoFalhas,
    delegacoesAtivasDasMelhorias: melhorias.delegacoesAtivasDasMelhorias,
    lerAutomacaoMelhorias: melhorias.lerAutomacaoMelhorias,
    reconciliarDelegacoesOperacionais: ciclo.reconciliarDelegacoesOperacionais,
    registrarTelemetriaAutocorrecao: telemetria.registrarTelemetriaAutocorrecao
  }))
  return modulosDaReconciliacao
}

// P7 (C9): portão de ativação, o mesmo conceito do hook-contexto (só leitura, nunca grava marcador).
// Sessão ativada = marcador da sessão (gravado pelo /omni:omni ou pela ativação recuperada). No
// SessionStart, que roda em paralelo ao hook-contexto e pode chegar antes de ele regravar o marcador,
// valem também as duas recuperações que ele faz: o transcrito que confirma a ativação na retomada ou
// compactação e o escopo de cwd já aceito pelo dono (cwd-opt-in). Esse escopo é o caminho legítimo das
// sessões headless (tarefas, ponte do Actions) abertas numa pasta ativada: elas seguem reconciliando.
// Sessão sem ativação não produz job, delegação nem turno de auditoria (tudo isso nasce só em sessão
// ativada); o sincronismo global das automações também roda na varredura e no `omni audit`. Falha ao
// ler o marcador conta como não ativada, como no hook-release-loaded.
export async function sessaoAtivadaParaReconciliacao(input, casa, env = process.env, store = new ClaudeActivationStore(casa, env)) {
  try {
    if ((await store.isSessionActive(input)).ativa === true) return true
    if (input?.hook_event_name !== 'SessionStart') return false
    if ((input.source === 'resume' || input.source === 'compact') && await store.transcriptConfirmsActivation(input)) return true
    return (await store.isScopeActive(input)).ativa === true
  } catch {
    return false
  }
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function fingerprintResult(value) {
  try {
    return hash(JSON.stringify(value ?? null))
  } catch {
    return hash(`unserializable:${typeof value}`)
  }
}

function fingerprintError(error) {
  return hash(`${error instanceof Error ? error.name : typeof error}:${error?.code ?? 'no-code'}`)
}

// Código estável do Omni sai em claro (só o código, nunca a mensagem), para a recusa da telemetria
// dizer a causa sem expor texto bruto.
function telemetryCode(error) {
  return typeof error?.code === 'string' && /^OMNI_[A-Z0-9_]{1,60}$/.test(error.code)
    ? { telemetryErrorCode: error.code }
    : {}
}

function activeDelegationIds(failureAutomation, improvementAutomation, delegacoesAtivasDasMelhorias) {
  return [...new Set([
    ...(failureAutomation?.jobs ?? [])
      .filter((job) => !['completed', 'superseded'].includes(job.state))
      .map((job) => job.delegationId),
    ...delegacoesAtivasDasMelhorias(improvementAutomation)
  ].filter(Boolean))]
}

// Dublê injetado vence; o que faltar vem dos módulos reais, carregados só quando alguém precisa.
async function etapa(deps, nome) {
  return deps[nome] ?? (await carregarReconciliacao())[nome]
}

async function withReconciliationLock(casa, operation) {
  const held = await acquireLocalFileLock(join(casa, 'runs', 'self-repair-reconciliation.lock'), {
    acquisitionTimeoutMs: 15_000,
    retryDelayMs: 25,
    staleLockMs: 60_000,
    heartbeatMs: 10_000,
    timeoutMessage: 'A reconciliacao operacional do Omni esta ocupada por outra execucao.'
  })
  try {
    return await operation()
  } finally {
    await held.release()
  }
}

async function executeReconciliation(casa, input, deps) {
  const outcomes = []
  let failureAutomation = null

  try {
    failureAutomation = await (await etapa(deps, 'sincronizarAutomacaoFalhas'))(casa)
    outcomes.push({
      stage: 'failure-automation',
      status: 'fulfilled',
      resultFingerprint: fingerprintResult(failureAutomation)
    })
  } catch (error) {
    outcomes.push({
      stage: 'failure-automation',
      status: 'rejected',
      errorFingerprint: fingerprintError(error)
    })
  }

  if (failureAutomation === null) {
    outcomes.push({
      stage: 'delegation-reconciliation',
      status: 'rejected',
      errorFingerprint: hash('dependency-unavailable:failure-automation')
    })
  } else {
    try {
      const improvementAutomation = await (await etapa(deps, 'lerAutomacaoMelhorias'))(casa)
      const result = await (await etapa(deps, 'reconciliarDelegacoesOperacionais'))(casa, {
        activeDelegationIds: activeDelegationIds(failureAutomation, improvementAutomation, await etapa(deps, 'delegacoesAtivasDasMelhorias'))
      })
      outcomes.push({
        stage: 'delegation-reconciliation',
        status: 'fulfilled',
        resultFingerprint: fingerprintResult(result)
      })
    } catch (error) {
      outcomes.push({
        stage: 'delegation-reconciliation',
        status: 'rejected',
        errorFingerprint: fingerprintError(error)
      })
    }
  }

  try {
    const result = await (await etapa(deps, 'reconciliarTurnosPendentesAuditoria'))(casa, input)
    outcomes.push({
      stage: 'historical-turn-reconciliation',
      status: 'fulfilled',
      resultFingerprint: fingerprintResult(result)
    })
  } catch (error) {
    outcomes.push({
      stage: 'historical-turn-reconciliation',
      status: 'rejected',
      errorFingerprint: fingerprintError(error)
    })
  }

  return outcomes
}

export async function executarReconciliacaoOperacional(casa, input = {}, deps = {}) {
  const withinLock = deps.withReconciliationLock ?? withReconciliationLock
  return withinLock(casa, () => executeReconciliation(casa, input, deps))
}

export async function tratarHookReconciliacao(input, env = process.env, deps = {}) {
  if (!['SessionStart', 'Stop'].includes(input?.hook_event_name)) return { suppressOutput: true }
  const casa = (deps.casaDoOmni ?? casaDoOmni)(env)
  // P7 (C9): sessão não ativada sai aqui, antes da trava, dos módulos e de qualquer arquivo da casa.
  if (!await (deps.sessaoAtivada ?? sessaoAtivadaParaReconciliacao)(input, casa, env)) {
    return { suppressOutput: true, reconciliation: 'skipped-inactive-session' }
  }
  let outcomes
  try {
    outcomes = await executarReconciliacaoOperacional(casa, input, deps)
  } catch (error) {
    const errorFingerprint = fingerprintError(error)
    outcomes = [
      'failure-automation',
      'delegation-reconciliation',
      'historical-turn-reconciliation'
    ].map((stage) => ({ stage, status: 'rejected', errorFingerprint }))
  }

  try {
    await (await etapa(deps, 'registrarTelemetriaAutocorrecao'))(casa, {
      profile: 'reconciliation',
      event: input.hook_event_name,
      stages: outcomes
    })
    return {
      suppressOutput: true,
      telemetry: 'persisted',
      stages: outcomes
    }
  } catch (error) {
    const telemetryErrorFingerprint = fingerprintError(error)
    return {
      suppressOutput: true,
      telemetry: 'rejected',
      telemetryErrorFingerprint,
      ...telemetryCode(error),
      stages: outcomes
    }
  }
}

async function standardInput() {
  let content = ''
  for await (const chunk of process.stdin) content += chunk
  return content.trim() ? JSON.parse(content) : {}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.stdout.write(`${JSON.stringify(await tratarHookReconciliacao(await standardInput()))}\n`)
  } catch (error) {
    process.stderr.write(`Reconciliacao do Omni: ${fingerprintError(error)}\n`)
    process.stdout.write(`${JSON.stringify({ suppressOutput: true })}\n`)
  }
}
