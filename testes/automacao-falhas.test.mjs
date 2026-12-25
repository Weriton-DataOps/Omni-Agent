import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { abrirTurnoAuditoria, registrarAcaoAuditoria } from '../runtime/auditoria-autocorrecao.mjs'
import {
  bloquearAutomacaoFalha,
  lerAutomacaoFalhas,
  diagnosticarAutomacaoFalhas,
  caminhoDaAutomacaoFalhas,
  concluirAutomacaoFalha,
  prepararDespachoAutomaticoFalha,
  reivindicarAutomacaoFalha,
  sincronizarAutomacaoFalhas
} from '../runtime/automacao-falhas.mjs'
import {
  adaptarFimSubagenteClaude,
  adaptarInicioSubagenteClaude,
  contextoAutomacaoFalhasClaude,
  contextoProximaAutomacaoClaude,
  linhaDeVinculoDelegacao,
  registrarEntregaClaude
} from '../runtime/adaptador-claude-delegacao.mjs'
import { briefingDoContexto, gravarTranscritoSubagente } from './fixtures/transcrito-subagente.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import {
  analisarPadraoFalha,
  avaliarPadraoFalha,
  lerFalhas,
  registrarFalha,
  testarCorrecaoFalha as testarCorrecaoFalhaReal,
  vinculoVerificacaoFalha
} from '../runtime/falhas.mjs'

let startSequence = 0
// Sessão do despacho de cada job: a verificação do executor fica no livro da sessão dele (EN3.1).
const sessaoDoJob = new Map()

test('v4 migra com backup sem perder tentativas e consulta nao migra em disco', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'v4-preserved')
    const store = await sincronizarAutomacaoFalhas(casa)
    store.schemaVersion = 4
    store.jobs[0].attempts = 6
    const path = caminhoDaAutomacaoFalhas(casa)
    const raw = JSON.stringify(store)
    await writeFile(path, raw)
    assert.equal((await lerAutomacaoFalhas(casa)).schemaVersion, 6)
    assert.equal(await readFile(path, 'utf8'), raw)
    const migrated = await sincronizarAutomacaoFalhas(casa)
    assert.equal(migrated.schemaVersion, 6)
    assert.equal(migrated.jobs[0].attempts, 6)
    assert.equal(migrated.jobs[0].id, store.jobs[0].id)
    assert.equal(await readFile(`${path}.v4.backup`, 'utf8'), raw)
  } finally { await rm(casa, { recursive: true, force: true }) }
})

test('bloqueio legado opaco vira diagnostico de leitura uma vez sem apagar tentativas', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'opaque-authority')
    const store = await sincronizarAutomacaoFalhas(casa)
    Object.assign(store.jobs[0], { state: 'needs-owner', authorityFingerprint: 'a'.repeat(64),
      reasonClass: 'owner-authority', requiredEffectFingerprint: 'b'.repeat(64),
      targetFingerprint: 'c'.repeat(64), attempts: 6 })
    const path = caminhoDaAutomacaoFalhas(casa)
    await writeFile(path, JSON.stringify(store))
    const before = await readFile(path, 'utf8')
    const diagnosis = await diagnosticarAutomacaoFalhas(casa)
    assert.equal(diagnosis.needsOwner, 0)
    assert.equal(diagnosis.unsubstantiatedOwnerClaims, 1)
    assert.equal(await readFile(path, 'utf8'), before)
    await lerAutomacaoFalhas(casa)
    assert.equal(await readFile(path, 'utf8'), before)
    const reopened = await sincronizarAutomacaoFalhas(casa)
    assert.equal(reopened.jobs[0].state, 'queued')
    assert.equal(reopened.jobs[0].attempts, 6)
    assert.equal(reopened.jobs[0].diagnosisOnly, true)
    assert.equal(reopened.jobs[0].authorityFingerprint, null)
    assert.equal(reopened.jobs[0].legacyAuthorityClaim.requiredEffectFingerprint, 'b'.repeat(64))
    const twice = await sincronizarAutomacaoFalhas(casa)
    assert.equal(twice.jobs.length, 1)
    assert.equal(twice.jobs[0].nextAttemptAt, reopened.jobs[0].nextAttemptAt)
    const started = await iniciarTrabalhoReal(casa, null)
    assert.match(started.prompt, /diagnóstico local somente leitura/)
    assert.equal(started.job.attempts, 7)
    const retry = await bloquearAutomacaoFalha(casa, started.job.id, 'evidencia ainda incompleta', {
      kind: 'retryable', evidenceId: 'read-evidence-local', strategy: 'buscar log vinculado ao job' })
    assert.equal(retry.job.state, 'queued')
    assert.ok(Date.parse(retry.job.nextAttemptAt) > Date.parse(retry.job.updatedAt))
    assert.equal(retry.job.reasonClass, 'retryable')
    assert.equal((await diagnosticarAutomacaoFalhas(casa)).needsOwner, 0)
  } finally { await rm(casa, { recursive: true, force: true }) }
})

async function iniciarTrabalhoReal(casa, id, { at } = {}) {
  startSequence += 1
  const sessionId = `failure-worker-${startSequence}-${id}`
  const agentId = `subagent-${startSequence}`
  await abrirTurnoAuditoria(casa, {
    session_id: sessionId,
    prompt: 'Inicie o executor real da validação de falha.'
  }, { at })
  const dispatch = await prepararDespachoAutomaticoFalha(casa, {
    sessionId
  }, { at })
  assert.equal(dispatch.result, 'dispatch-required')
  await registrarEntregaClaude(casa, dispatch.request, { at })
  // Payload do host, sem delegation_id. A correlação vem do executor: o briefing que ele recebeu
  // traz a linha de vínculo no prompt, lida do transcrito dele (alternativa do X17).
  const { transcriptPath } = await gravarTranscritoSubagente(casa, {
    sessionId,
    agentId,
    prompt: [linhaDeVinculoDelegacao(dispatch.request.delegationId), dispatch.prompt].join('\n')
  })
  const adapter = await adaptarInicioSubagenteClaude(casa, {
    hook_event_name: 'SubagentStart',
    session_id: sessionId,
    transcript_path: transcriptPath,
    agent_id: agentId,
    agent_type: 'background-subagent',
    cwd: casa
  }, { at })
  assert.equal(adapter.correlationSource, 'subagent-prompt-binding')
  const started = adapter.automation
  assert.equal(started.result, 'started')
  if (id) assert.equal(started.job.patternId, id)
  sessaoDoJob.set(started.job.id, sessionId)
  return { ...started, prompt: dispatch.prompt, delegation: dispatch.delegation, sessionId, agentId, transcriptPath }
}

async function testarCorrecaoFalha(casa, id, input, options = {}) {
  const automation = await sincronizarAutomacaoFalhas(casa)
  let job = automation.jobs.find((item) => item.patternId === id && ['queued', 'running'].includes(item.state))
  if (job?.state === 'queued') {
    job = (await iniciarTrabalhoReal(casa, id, options)).job
  }
  const pattern = (await lerFalhas(casa)).patterns.find((item) => item.id === id)
  const bindingMarker = vinculoVerificacaoFalha(pattern, job?.id)
  const execution = input.evidenceId ?? input.auditActionId
  const actionRecordedAt = input.actionRecordedAt ?? '2099-01-01T00:00:00.000Z'
  const sessionId = sessaoDoJob.get(job?.id) ?? `failure-automation-${execution}`
  const toolUseId = `tool-${execution}`
  await abrirTurnoAuditoria(casa, {
    session_id: sessionId,
    prompt: 'Verifique a correção da falha automatizada.'
  }, { at: new Date(Date.parse(actionRecordedAt) - 1_000).toISOString() })
  const recorded = await registrarAcaoAuditoria(casa, {
    hook_event_name: 'PostToolUse',
    session_id: sessionId,
    tool_use_id: toolUseId,
    tool_name: 'Bash',
    tool_input: {
      command: `${input.strategy ?? 'node --test testes/automacao-falhas.test.mjs'} # omni-failure-binding:${bindingMarker}`
    },
    cwd: 'C:\\projetos\\teste'
  }, { at: actionRecordedAt })
  return testarCorrecaoFalhaReal(casa, id, {
    auditActionId: recorded.action.id,
    automationJobId: job?.id,
    criterion: input.criterion ?? input.outcome,
    generation: input.generation
  })
}

async function home() {
  return mkdtemp(join(tmpdir(), 'omni-failure-automation-'))
}

async function candidate(casa, suffix = 'base') {
  const failure = {
    agent: 'omni',
    action: 'executar Bash',
    failureClass: 'permission',
    signature: `permissao negada ${suffix}`
  }
  await registrarFalha(casa, { ...failure, evidenceId: `${suffix}-run-1` })
  await registrarFalha(casa, { ...failure, evidenceId: `${suffix}-run-2` })
  return registrarFalha(casa, { ...failure, evidenceId: `${suffix}-run-3` })
}

test('candidata cria um unico trabalho e somente evento started confirma inicio', async () => {
  const casa = await home()
  try {
    const failure = await candidate(casa)
    const first = await sincronizarAutomacaoFalhas(casa)
    const second = await sincronizarAutomacaoFalhas(casa)
    assert.equal(first.jobs.length, 1)
    assert.equal(second.jobs.length, 1)
    assert.equal(second.jobs[0].patternId, failure.pattern.id)
    assert.equal(second.jobs[0].state, 'queued')

    const legacy = await reivindicarAutomacaoFalha(casa, { executorId: 'executor-background-1' })
    assert.equal(legacy.result, 'start-event-required')
    assert.equal(legacy.job.state, 'queued')
    assert.equal(legacy.job.attempts, 0)

    const started = await iniciarTrabalhoReal(casa, failure.pattern.id)
    assert.equal(started.job.state, 'running')
    assert.equal(started.job.dispatchState, 'requested')
    assert.equal(started.job.attempts, 1)
    assert.ok(Number.isFinite(Date.parse(started.job.dispatchRequestedAt)))
    assert.match(started.prompt, /executor temporário.*canal externo/i)
    assert.match(started.prompt, /duas vezes de verdade/i)
    assert.match(started.prompt, /falha-evidencias/i)
    assert.match(started.prompt, /--job/i)
    assert.match(started.prompt, /bindingMarker/)
    assert.match(started.prompt, /ação sem esse marcador não pertence/i)
    assert.match(started.prompt, /--acao-auditoria.*--evidencia-auditoria/i)
    assert.doesNotMatch(started.prompt, /--resultado|--falhou/i)
    assert.match(started.prompt, /autoridade herdada da tarefa original/i)
    assert.match(started.prompt, /envelope de autoridade.*objetivo.*alvo.*escopo material.*efeitos/i)
    assert.match(started.prompt, /checkpoint verificável/i)
    assert.match(started.prompt, /rollback proporcional/i)
    assert.match(started.prompt, /verifique o resultado real.*evidência/i)
    assert.doesNotMatch(started.prompt, /não faça commit|exigem autorização do proprietário/i)
    assert.match(started.prompt, new RegExp(failure.pattern.id))

    const duplicate = await reivindicarAutomacaoFalha(casa, { executorId: 'executor-background-2' })
    assert.equal(duplicate.result, 'already-started')
    assert.equal(duplicate.job.attempts, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('trabalho não pode concluir antes da análise, dois testes e eval', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'sem-eval')
    const started = await iniciarTrabalhoReal(casa, null)
    const result = await concluirAutomacaoFalha(casa, started.job.id, 'evidencia-inventada')
    assert.equal(result.result, 'not-evaluated')
    assert.equal(result.job.state, 'running')
    assert.equal(result.job.evidenceFingerprint, null)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('novas ocorrencias do mesmo ciclo reforcam o padrao sem multiplicar trabalhos', async () => {
  const casa = await home()
  try {
    const failure = await candidate(casa, 'stable-cycle')
    const first = await sincronizarAutomacaoFalhas(casa)
    const generation = first.jobs[0].generationFingerprint

    for (let index = 4; index <= 20; index += 1) {
      await registrarFalha(casa, {
        agent: 'omni',
        action: 'executar Bash',
        failureClass: 'permission',
        signature: 'permissao negada stable-cycle',
        evidenceId: `stable-cycle-run-${index}`
      })
      await sincronizarAutomacaoFalhas(casa)
    }

    const store = await sincronizarAutomacaoFalhas(casa)
    const pattern = (await lerFalhas(casa)).patterns.find((item) => item.id === failure.pattern.id)
    assert.equal(pattern.occurrences, 20)
    assert.equal(pattern.cycleFingerprint, generation)
    assert.equal(store.jobs.filter((item) => item.patternId === pattern.id && item.state === 'queued').length, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('store de automacao v1 migra com backup sem perder trabalhos', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'migration')
    await sincronizarAutomacaoFalhas(casa)
    const path = caminhoDaAutomacaoFalhas(casa)
    const v1 = JSON.parse(await readFile(path, 'utf8'))
    v1.schemaVersion = 1
    const raw = `${JSON.stringify(v1, null, 2)}\n`
    await writeFile(path, raw, 'utf8')

    const migrated = await sincronizarAutomacaoFalhas(casa)
    assert.equal(migrated.schemaVersion, 6)
    assert.equal(migrated.jobs.length, 1)
    assert.equal(migrated.jobs[0].legacyAttempts, 0)
    assert.equal(await readFile(`${path}.v1.backup`, 'utf8'), raw)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('lease expirado e falha tecnica recolocam o mesmo trabalho na fila', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'lease')
    const started = await iniciarTrabalhoReal(casa, null, { at: '2026-08-27T01:00:00.000Z' })
    assert.equal(started.job.attempts, 1)
    const expired = await sincronizarAutomacaoFalhas(casa, { at: '2026-08-27T02:01:00.000Z' })
    assert.equal(expired.jobs[0].state, 'queued')
    assert.equal(expired.jobs[0].reasonClass, 'lease-expired')
    assert.equal(expired.jobs[0].delegationId, null)
    const expiredDelegation = (await lerCicloOperacional(casa)).delegations.find(
      (item) => item.id === started.delegation.id
    )
    // X9 (EN3.1): o executor sumiu sem relato; a delegação fica aguardando a leitura de volta,
    // nunca "falhou" só por falta de evidência.
    assert.equal(expiredDelegation.state, 'blocked')
    assert.equal(expiredDelegation.finalOutcome, null)

    const restarted = await iniciarTrabalhoReal(casa, null, { at: '2026-08-27T02:02:00.000Z' })
    assert.equal(restarted.job.attempts, 2)
    const retry = await bloquearAutomacaoFalha(
      casa,
      restarted.job.id,
      'a primeira estratégia não encontrou a evidência',
      {
        kind: 'retryable',
        evidenceId: 'audit-evidence-lease-retry',
        strategy: 'buscar somente pelo caminho antigo',
        at: '2026-08-27T02:03:00.000Z'
      }
    )
    assert.equal(retry.result, 'retry-scheduled')
    const stable = await sincronizarAutomacaoFalhas(casa, { at: '2026-08-27T02:04:00.000Z' })
    assert.equal(stable.jobs.length, 1)
    assert.equal(stable.jobs[0].state, 'queued')
    assert.equal(stable.jobs[0].reasonClass, 'retryable')
    assert.equal(stable.jobs[0].reasonFingerprint.length, 64)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('binding visible perdido e reatado antes do timeout; expirado fecha a geração e redespacha com delegação nova', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'reattach-visible')
    const sessionId = 'failure-visible-reattach'
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'Prepare o despacho recuperável da validação.'
    }, { at: '2099-01-01T10:00:00.000Z' })
    const dispatch = await prepararDespachoAutomaticoFalha(casa, {
      sessionId
    }, { at: '2099-01-01T10:00:01.000Z' })
    assert.equal(dispatch.result, 'dispatch-required')
    await registrarEntregaClaude(casa, dispatch.request, { at: '2099-01-01T10:00:02.000Z' })

    const path = caminhoDaAutomacaoFalhas(casa)
    const interrupted = JSON.parse(await readFile(path, 'utf8'))
    const job = interrupted.jobs[0]
    job.dispatchState = 'not-requested'
    job.dispatchRequestedAt = null
    job.dispatchExpiresAt = null
    job.dispatchSessionFingerprint = null
    job.delegationId = null
    job.authorityFingerprint = null
    await writeFile(path, `${JSON.stringify(interrupted, null, 2)}\n`, 'utf8')

    const reattached = await sincronizarAutomacaoFalhas(casa, { at: '2099-01-01T10:05:00.000Z' })
    assert.equal(reattached.jobs[0].dispatchState, 'requested')
    assert.equal(reattached.jobs[0].delegationId, dispatch.request.delegationId)
    assert.equal(
      (await lerCicloOperacional(casa)).delegations.find((item) => item.id === dispatch.request.delegationId).state,
      'visible'
    )

    // Expirou sem início: a geração fecha "sem início confirmado" e avança; o job volta à fila
    // sem destinatário (X18, P0-3, K20).
    const expired = await sincronizarAutomacaoFalhas(casa, { at: '2099-01-01T10:16:00.000Z' })
    assert.equal(expired.jobs[0].state, 'queued')
    assert.equal(expired.jobs[0].dispatchState, 'not-requested')
    assert.equal(expired.jobs[0].delegationId, null)
    assert.equal(expired.jobs[0].dispatchSessionFingerprint, null)
    assert.equal(expired.jobs[0].dispatchGeneration, 2)
    assert.equal(expired.jobs[0].unstartedDispatchGenerations, 1)
    assert.equal(expired.jobs[0].attempts, 0)
    const terminal = (await lerCicloOperacional(casa)).delegations.find(
      (item) => item.id === dispatch.request.delegationId
    )
    assert.equal(terminal.state, 'cancelled')
    assert.equal(terminal.finalOutcome, 'cancelled')

    // Redespacho na mesma sessão: delegação nova, e o início do host (sem delegation_id)
    // correlaciona com ela pelo vínculo no prompt do executor, sem ignored-stale.
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'Prepare de novo o despacho da validação.'
    }, { at: '2099-01-01T10:17:00.000Z' })
    const again = await prepararDespachoAutomaticoFalha(casa, { sessionId }, { at: '2099-01-01T10:17:01.000Z' })
    assert.equal(again.result, 'dispatch-required')
    assert.notEqual(again.request.delegationId, dispatch.request.delegationId)
    assert.equal(again.delegation.state, 'prepared')
    await registrarEntregaClaude(casa, again.request, { at: '2099-01-01T10:17:02.000Z' })
    const { transcriptPath } = await gravarTranscritoSubagente(casa, {
      sessionId,
      agentId: 'reattach-visible-agent',
      prompt: [linhaDeVinculoDelegacao(again.request.delegationId), again.prompt].join('\n')
    })
    const start = await adaptarInicioSubagenteClaude(casa, {
      hook_event_name: 'SubagentStart',
      session_id: sessionId,
      transcript_path: transcriptPath,
      agent_id: 'reattach-visible-agent',
      agent_type: 'general-purpose',
      cwd: casa
    }, { at: '2099-01-01T10:17:03.000Z' })
    assert.equal(start.result, 'running')
    assert.equal(start.correlationSource, 'subagent-prompt-binding')
    assert.equal(start.automation.result, 'started')
    assert.equal(start.automation.job.delegationId, again.request.delegationId)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('dois resultados reais diferentes passam quando verificam o mesmo criterio', async () => {
  const casa = await home()
  try {
    const failure = await candidate(casa, 'criterion')
    await analisarPadraoFalha(casa, failure.pattern.id, {
      rootCause: 'o processo usava uma pasta sem permissao de escrita',
      hypothesis: 'usar a pasta temporaria permitida elimina a falha'
    })
    const first = await testarCorrecaoFalha(casa, failure.pattern.id, {
      evidenceId: 'criterion-test-run-1',
      criterion: 'processo termina com codigo zero e cria o artefato esperado',
      outcome: 'codigo zero; artefato criado em temp-run-1',
      success: true
    })
    const second = await testarCorrecaoFalha(casa, failure.pattern.id, {
      evidenceId: 'criterion-test-run-2',
      criterion: 'processo termina com codigo zero e cria o artefato esperado',
      outcome: 'codigo zero; artefato criado em temp-run-2',
      success: true
    })
    assert.equal(first.result, 'testing')
    assert.equal(second.result, 'ready-for-eval')
    assert.notEqual(
      second.pattern.fixTests[0].outcomeFingerprint,
      second.pattern.fixTests[1].outcomeFingerprint
    )
    assert.equal(
      second.pattern.fixTests[0].criterionFingerprint,
      second.pattern.fixTests[1].criterionFingerprint
    )
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('falhas do proprio executor ficam fora da fila automatica', async () => {
  const casa = await home()
  try {
    const failure = {
      agent: 'omni',
      action: 'executar delegation-control',
      failureClass: 'tool-error',
      signature: 'executor em segundo plano falhou'
    }
    for (let index = 1; index <= 3; index += 1) {
      await registrarFalha(casa, { ...failure, evidenceId: `agent-run-${index}` })
    }
    const store = await sincronizarAutomacaoFalhas(casa)
    assert.equal(store.jobs.length, 0)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('eval concluido nao rouba do subagente o fechamento com evidencia', async () => {
  const casa = await home()
  try {
    const failure = await candidate(casa, 'closing-race')
    const started = await iniciarTrabalhoReal(casa, failure.pattern.id)
    const generation = started.job.generationFingerprint
    await analisarPadraoFalha(casa, failure.pattern.id, {
      generation,
      rootCause: 'o comando escolhia uma pasta sem permissao de escrita',
      hypothesis: 'usar a pasta temporaria permitida elimina a falha'
    })
    for (let index = 1; index <= 2; index += 1) {
      await testarCorrecaoFalha(casa, failure.pattern.id, {
        generation,
        evidenceId: `closing-race-test-${index}`,
        criterion: 'processo termina com codigo zero',
        outcome: `execucao ${index} terminou com codigo zero`,
        success: true
      })
    }
    await avaliarPadraoFalha(casa, failure.pattern.id, { generation })
    const synchronized = await sincronizarAutomacaoFalhas(casa)
    assert.equal(synchronized.jobs[0].state, 'running')
    assert.equal(synchronized.jobs[0].evidenceFingerprint, null)

    // F10 invertido no EN3.1 (X1, P1-10): a conclusão do executor é degrau 1 e fica registrada; o
    // job só conclui depois da delegação relatada, verificada pela leitura do Omni e encerrada.
    const requested = await concluirAutomacaoFalha(casa, started.job.id, 'closing-race-evidence-id')
    assert.equal(requested.result, 'completion-requested')
    assert.equal(requested.delegation, 'awaiting-report')
    assert.equal(requested.job.state, 'running')
    assert.equal(
      (await lerCicloOperacional(casa)).delegations.find((item) => item.id === started.delegation.id).state,
      'running'
    )
    const stop = await adaptarFimSubagenteClaude(casa, {
      hook_event_name: 'SubagentStop',
      session_id: started.sessionId,
      transcript_path: started.transcriptPath,
      agent_id: started.agentId,
      agent_transcript_path: join(casa, 'projeto-claude', started.sessionId, 'subagents', `agent-${started.agentId}.jsonl`),
      last_assistant_message: 'Causa comprovada e dois testes verificados.'
    })
    assert.equal(stop.result, 'reported')
    assert.equal(stop.automation.result, 'completed')
    const closed = (await lerCicloOperacional(casa)).delegations.find((item) => item.id === started.delegation.id)
    assert.deepEqual(closed.transitionHistory.slice(-3).map((item) => item.to), ['reported', 'verified', 'closed'])
    assert.equal(closed.finalOutcome, 'verified')
    const completed = (await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === started.job.id)
    assert.equal(completed.state, 'completed')
    assert.equal(completed.evidenceFingerprint, createHash('sha256').update('closing-race-evidence-id', 'utf8').digest('hex'))
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('fechamento tardio só repara job avaliado sem fingerprint', async () => {
  const casa = await home()
  try {
    const failure = await candidate(casa, 'late-close')
    const started = await iniciarTrabalhoReal(casa, failure.pattern.id)
    const generation = started.job.generationFingerprint
    await analisarPadraoFalha(casa, failure.pattern.id, {
      generation,
      rootCause: 'o executor usava um alvo sem a permissão necessária',
      hypothesis: 'usar o alvo permitido elimina a falha'
    })
    for (let index = 1; index <= 2; index += 1) {
      await testarCorrecaoFalha(casa, failure.pattern.id, {
        generation,
        evidenceId: `late-close-test-${index}`,
        criterion: 'a execução termina com código zero',
        outcome: `execução ${index} terminou com código zero`,
        success: true
      })
    }
    await avaliarPadraoFalha(casa, failure.pattern.id, { generation })
    const path = caminhoDaAutomacaoFalhas(casa)
    const store = JSON.parse(await readFile(path, 'utf8'))
    store.jobs[0].state = 'completed'
    store.jobs[0].leaseUntil = null
    store.jobs[0].evidenceFingerprint = null
    await writeFile(path, `${JSON.stringify(store, null, 2)}\n`, 'utf8')

    const repaired = await concluirAutomacaoFalha(
      casa,
      started.job.id,
      'late-closing-evidence-id'
    )
    assert.equal(repaired.result, 'completed')
    assert.match(repaired.job.evidenceFingerprint, /^[a-f0-9]{64}$/)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// X18 (r34 bloco 07; P0-3; AC07; EN1.1): o laço do despacho de falha. A chave de idempotência é a
// geração do despacho, que avança quando a geração fecha sem início; delegação terminal nunca é
// reaproveitada; o portão olha o job a despachar; o briefing tem teto por geração e, esgotado o
// teto de gerações sem início, o job fica num estado explícito, sem novo briefing.
const X18_FAILURE_CAPABILITY = 'failure-validation'

async function abrirTurno(casa, sessionId, at) {
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Continue o trabalho do turno atual.' }, { at })
}

function sha(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

test('X18: despacho expirado redespacha na mesma sessão com delegação nova e o início correlaciona', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'x18-redispatch')
    const sessionId = 'x18-same-session'
    await abrirTurno(casa, sessionId, '2099-01-01T10:00:00.000Z')
    const first = await contextoAutomacaoFalhasClaude(casa, { sessionId, at: '2099-01-01T10:00:01.000Z' })
    assert.match(first, /failure-dispatch-required/)
    const firstDelegationId = (await lerAutomacaoFalhas(casa)).jobs[0].delegationId
    assert.ok(firstDelegationId)

    // Sem SubagentStart em 15 min: a geração fecha sem início confirmado.
    const expired = await sincronizarAutomacaoFalhas(casa, { at: '2099-01-01T10:16:00.000Z' })
    assert.equal(expired.jobs[0].state, 'queued')
    assert.equal(expired.jobs[0].dispatchState, 'not-requested')
    assert.equal(expired.jobs[0].delegationId, null)
    assert.equal(expired.jobs[0].attempts, 0)
    const cancelled = (await lerCicloOperacional(casa)).delegations.find((item) => item.id === firstDelegationId)
    assert.equal(cancelled.state, 'cancelled')

    // Redespacho na MESMA sessão: geração nova, delegação nova, nunca a cancelada.
    await abrirTurno(casa, sessionId, '2099-01-01T10:17:00.000Z')
    const second = await contextoAutomacaoFalhasClaude(casa, { sessionId, at: '2099-01-01T10:17:01.000Z' })
    assert.match(second ?? '', /failure-dispatch-required/)
    const redispatched = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.notEqual(redispatched.delegationId, firstDelegationId,
      'o redespacho reaproveitou a delegação cancelada (chave por tentativa que não anda)')
    assert.doesNotMatch(second, new RegExp(firstDelegationId))
    const cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.delegations.find((item) => item.id === redispatched.delegationId).state, 'visible')
    assert.equal(cycle.delegations.filter((item) => item.target === X18_FAILURE_CAPABILITY).length, 2)

    // Início com o payload real do host (sem delegation_id): correlaciona pelo vínculo que o
    // executor recebeu no briefing desta geração.
    const { transcriptPath } = await gravarTranscritoSubagente(casa, {
      sessionId,
      agentId: 'x18-agent-1',
      prompt: briefingDoContexto(second)
    })
    const start = await adaptarInicioSubagenteClaude(casa, {
      hook_event_name: 'SubagentStart',
      session_id: sessionId,
      transcript_path: transcriptPath,
      agent_id: 'x18-agent-1',
      agent_type: 'general-purpose',
      cwd: casa
    }, { at: '2099-01-01T10:17:05.000Z' })
    assert.notEqual(start.result, 'ignored-stale')
    assert.equal(start.result, 'running')
    assert.equal(start.correlationSource, 'subagent-prompt-binding')
    assert.equal(start.automation.result, 'started')
    assert.equal(start.automation.job.attempts, 1)
    assert.equal(start.automation.job.dispatchGeneration, 2)
    assert.equal(start.automation.job.unstartedDispatchGenerations, 0)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('X18: job needs-owner legado não abre o portão do turno interativo para outro job', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'x18-legacy-owner')
    const store = await sincronizarAutomacaoFalhas(casa)
    const legacy = store.jobs[0]
    const receipt = {
      jobId: legacy.id,
      authorityFingerprint: 'a'.repeat(64),
      effect: 'remote-write',
      target: 'destino remoto sintetico',
      boundary: 'escrita remota fora do envelope herdado',
      reason: 'a validacao exige escrita remota nao autorizada',
      evidenceId: 'audit-evidence-x18-legacy',
      recordedAt: '2026-09-30T12:00:00.000Z'
    }
    Object.assign(legacy, {
      state: 'needs-owner',
      authorityFingerprint: receipt.authorityFingerprint,
      reasonClass: 'owner-authority',
      reasonFingerprint: sha(receipt.reason),
      requiredEffectFingerprint: sha(receipt.effect),
      targetFingerprint: sha(receipt.target)
    })
    await writeFile(caminhoDaAutomacaoFalhas(casa), `${JSON.stringify(store, null, 2)}\n`, 'utf8')
    const receiptPath = join(casa, 'runtime', 'failure-authority', `${sha(legacy.id)}.json`)
    await mkdir(join(casa, 'runtime', 'failure-authority'), { recursive: true })
    await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8')

    await candidate(casa, 'x18-other-job')
    const synced = await sincronizarAutomacaoFalhas(casa)
    assert.equal(synced.jobs.find((item) => item.id === legacy.id).state, 'needs-owner')
    assert.equal(synced.jobs.filter((item) => item.state === 'queued').length, 1)
    assert.equal((await diagnosticarAutomacaoFalhas(casa)).needsOwner, 1)

    const sessionId = 'x18-owner-live-session'
    await abrirTurno(casa, sessionId, '2099-01-01T11:00:00.000Z')
    const gated = await contextoProximaAutomacaoClaude(casa, {
      sessionId,
      hookEventName: 'UserPromptSubmit',
      interactiveOwnerSession: true,
      at: '2099-01-01T11:00:01.000Z'
    })
    assert.equal(gated.kind, 'deferred-interactive-session',
      'o job needs-owner alheio abriu o portão e o turno do dono despachou outro job')
    assert.equal(gated.context, null)
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 0)

    // Fora do turno interativo o mesmo estado despacha o job pronto, e só ele.
    const idle = await contextoProximaAutomacaoClaude(casa, {
      sessionId,
      hookEventName: 'UserPromptSubmit',
      at: '2099-01-01T11:00:02.000Z'
    })
    assert.equal(idle.kind, 'failure')
    const after = await lerAutomacaoFalhas(casa)
    assert.equal(after.jobs.find((item) => item.id === legacy.id).state, 'needs-owner')
    assert.equal(after.jobs.find((item) => item.id !== legacy.id).dispatchState, 'requested')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('X18: briefing com teto por geração e estado explícito quando as gerações sem início se esgotam', async () => {
  const casa = await home()
  try {
    await candidate(casa, 'x18-ceiling')
    const sessionId = 'x18-ceiling-session'
    const briefings = []
    // Três turnos por janela de despacho (15 min), quatro janelas, nenhum início real.
    for (let window = 0; window < 4; window += 1) {
      for (let turn = 0; turn < 3; turn += 1) {
        const at = new Date(Date.parse('2099-01-02T10:00:00.000Z') + window * 16 * 60_000 + turn * 60_000).toISOString()
        await abrirTurno(casa, sessionId, at)
        const context = await contextoAutomacaoFalhasClaude(casa, {
          sessionId,
          at: new Date(Date.parse(at) + 1_000).toISOString()
        })
        if (context) briefings.push({ window, turn, delegationId: context.match(/Delegação explícita: (\S+)\./)?.[1] ?? null })
        if (window === 0 && turn > 0) {
          // Reinjeção suprimida, mas o vínculo segue vivo: um início tardio ainda correlaciona.
          const bound = (await lerAutomacaoFalhas(casa)).jobs[0]
          assert.equal(bound.dispatchState, 'requested')
          assert.equal(bound.delegationId, briefings[0]?.delegationId)
        }
      }
    }
    // Teto do contrato: 1 briefing por geração, 3 gerações sem início; então para.
    assert.ok(briefings.length <= 3, `briefing reinjetado ${briefings.length} vezes em 12 turnos sem início`)
    assert.equal(briefings.length, 3)
    assert.deepEqual(briefings.map((item) => `${item.window}:${item.turn}`), ['0:0', '1:0', '2:0'])
    assert.equal(new Set(briefings.map((item) => item.delegationId)).size, 3)

    const job = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(job.state, 'start-unconfirmed')
    assert.equal(job.reasonClass, 'dispatch-ceiling')
    assert.match(job.reasonFingerprint, /^[a-f0-9]{64}$/)
    assert.equal(job.dispatchState, 'not-requested')
    assert.equal(job.delegationId, null)
    assert.equal(job.dispatchSessionFingerprint, null)
    assert.equal(job.attempts, 0)
    assert.equal(job.unstartedDispatchGenerations, 3)

    const cycle = await lerCicloOperacional(casa)
    const delegations = cycle.delegations.filter((item) => item.target === X18_FAILURE_CAPABILITY)
    assert.equal(delegations.length, 3)
    assert.ok(delegations.every((item) => item.state === 'cancelled'))

    const diagnosis = await diagnosticarAutomacaoFalhas(casa)
    const visible = diagnosis.pending.find((item) => item.jobId === job.id)
    assert.equal(visible.state, 'start-unconfirmed')
    assert.equal(visible.disposition, 'start-unconfirmed')

    // Terminal na geração da evidência: sincronizar de novo não reabre nem cria job duplicado.
    const again = await sincronizarAutomacaoFalhas(casa, { at: '2099-01-02T12:00:00.000Z' })
    assert.equal(again.jobs.length, 1)
    assert.equal(again.jobs[0].state, 'start-unconfirmed')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
