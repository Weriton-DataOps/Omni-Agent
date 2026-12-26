// N1 (revisão top-down da EN5.15, camada 0): com candidata de falha pendente e sem turno auditado
// ativo, o PostToolUse saía DEGRADADO com a persona inteira em toda chamada de ferramenta, porque o
// despacho automático batia na porta de delegação e o erro escapava. O despacho agora consulta o turno
// antes e adia; a porta continua recusando delegação sem turno. Tudo em casa temporária, dados fictícios.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { abrirTurnoAuditoria, auditarParada, resolverTurnoAtivoAuditoria } from '../runtime/auditoria-autocorrecao.mjs'
import { lerAutomacaoFalhas, prepararDespachoAutomaticoFalha } from '../runtime/automacao-falhas.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { criarSolicitacaoDelegacao } from '../runtime/porta-delegacao.mjs'

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const PERSONA_OU_AUTONOMIA = /personalidade|assistente genérico|não transfira manutenção|pergunta contextual/i

// Casa isolada também no processo (o hook resolve a casa pelo ambiente em alguns caminhos).
async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-n1-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA, OMNI_CASA_BANCO: process.env.OMNI_CASA_BANCO }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  delete process.env.OMNI_CASA_BANCO
  try {
    return await executar({ raiz, env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

// Sessão ativada pelo /omni:omni (que não abre turno auditado) e três falhas iguais: a candidata.
async function sessaoComCandidata({ raiz, env, casa }, session_id) {
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: `permissao negada ficticia ${session_id}` }
  for (let indice = 1; indice <= 3; indice += 1) await registrarFalha(casa, { ...falha, evidenceId: `${session_id}-${indice}` })
}

const leitura = (raiz, session_id, indice) => ({
  hook_event_name: 'PostToolUse',
  session_id,
  tool_use_id: `${session_id}-leitura-${indice}`,
  tool_name: 'Read',
  tool_input: { file_path: join(raiz, 'leia-me-ficticio.txt') },
  tool_response: { ok: true },
  cwd: raiz
})

test('N1: sem turno auditado, o PostToolUse com candidata pendente adia o despacho sem DEGRADADO, persona, delegação nem job despachado', () => comCasa(async (ctx) => {
  const { raiz, env, casa } = ctx
  const session_id = 'sessao-n1-sem-turno'
  await sessaoComCandidata(ctx, session_id)
  assert.equal((await resolverTurnoAtivoAuditoria(casa, session_id)).result, 'active-turn-not-found', 'pré-condição: nenhum turno auditado ativo')

  // A revisão viu o defeito em 5 de 5 chamadas: as cinco precisam sair limpas.
  for (let indice = 1; indice <= 5; indice += 1) {
    const texto = contextoDe(await tratarHook(leitura(raiz, session_id, indice), env))
    assert.doesNotMatch(texto, /DEGRADADO/, `chamada ${indice}: sem turno o despacho adia, não degrada`)
    assert.doesNotMatch(texto, PERSONA_OU_AUTONOMIA, `chamada ${indice}: adiamento não injeta persona`)
    assert.doesNotMatch(texto, /failure-dispatch-required/, `chamada ${indice}: sem briefing de despacho`)
    assert.equal(texto, '', `chamada ${indice}: a rota tranquila sai vazia`)
  }

  const ciclo = await lerCicloOperacional(casa)
  assert.equal(ciclo.delegations.length, 0, 'nenhuma delegação criada, logo nenhum evento inventado')
  const jobs = (await lerAutomacaoFalhas(casa)).jobs
  assert.equal(jobs.length, 1, 'a candidata virou um único job')
  const [job] = jobs
  assert.equal(job.state, 'queued', 'a candidata continua pendente')
  assert.equal(job.dispatchState, 'not-requested', 'adiar não marca como despachado')
  assert.equal(job.delegationId, null)
  assert.equal(job.dispatchRequestedAt, null)
  assert.equal(job.dispatchBriefings, 0, 'nenhum briefing contado')
  assert.equal(job.attempts, 0)

  // A candidata espera o próximo turno auditado, e nele é despachada.
  await abrirTurnoAuditoria(casa, { session_id, prompt: 'corrija falhas locais recorrentes' })
  const despacho = contextoDe(await tratarHook(leitura(raiz, session_id, 6), env))
  assert.match(despacho, /failure-dispatch-required/, 'com o turno auditado, a mesma candidata sai')
  assert.doesNotMatch(despacho, /DEGRADADO/)
  const depois = (await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === job.id)
  assert.equal(depois.dispatchState, 'requested')
  assert.ok(depois.delegationId)
}))

test('N1 guarda: com turno auditado ativo, a mesma candidata é despachada pelo PostToolUse como antes', () => comCasa(async (ctx) => {
  const { raiz, env, casa } = ctx
  const session_id = 'sessao-n1-com-turno'
  await sessaoComCandidata(ctx, session_id)
  await abrirTurnoAuditoria(casa, { session_id, prompt: 'corrija falhas locais recorrentes' })
  assert.equal((await resolverTurnoAtivoAuditoria(casa, session_id)).result, 'active', 'pré-condição: turno auditado ativo')

  const texto = contextoDe(await tratarHook(leitura(raiz, session_id, 1), env))
  assert.match(texto, /failure-dispatch-required/, 'o despacho válido continua acontecendo')
  assert.doesNotMatch(texto, /DEGRADADO/)
  const [job] = (await lerAutomacaoFalhas(casa)).jobs
  assert.equal(job.state, 'queued')
  assert.equal(job.dispatchState, 'requested')
  assert.equal(job.dispatchBriefings, 1)
  const delegacao = (await lerCicloOperacional(casa)).delegations.find((item) => item.id === job.delegationId)
  assert.ok(delegacao, 'a delegação do despacho existe')
  assert.match(texto, new RegExp(`Delegação explícita: ${job.delegationId}`))
}))

test('N1 guarda: a porta de delegação continua recusando delegação sem turno auditado quando chamada direto', () => comCasa(async ({ casa }) => {
  const sessionId = 'sessao-n1-porta'
  assert.equal((await resolverTurnoAtivoAuditoria(casa, sessionId)).result, 'active-turn-not-found')
  await assert.rejects(
    criarSolicitacaoDelegacao(casa, {
      sessionId,
      idempotencyKey: 'n1-porta-ficticia',
      destinationCapability: 'executor-ficticio',
      brief: {
        objective: 'Validar com evidencia um padrao ficticio.',
        scope: ['ler evidencia local ficticia'],
        constraints: ['nao persistir conversa bruta'],
        successCriteria: ['causa sustentada por evidencia']
      },
      effectClasses: ['read'],
      risk: { reversibility: 'reversible', reach: 'local-isolated', data: 'personal', mode: 'proceed' }
    }),
    /Delegacao exige turno auditado ativo do Omni\./
  )
  assert.equal((await lerCicloOperacional(casa)).delegations.length, 0, 'a recusa não deixa delegação para trás')
}))

test('N1: rebriefing de job já pendente, com o turno auditado fechado, adia sem contar briefing nem tocar a delegação', () => comCasa(async (ctx) => {
  const { casa } = ctx
  const sessionId = 'sessao-n1-rebriefing'
  await sessaoComCandidata(ctx, sessionId)
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Como funciona um buraco negro?' })
  const primeiro = await prepararDespachoAutomaticoFalha(casa, { sessionId })
  assert.equal(primeiro.result, 'dispatch-required', 'pré-condição: o despacho saiu com o turno aberto')
  const parada = await auditarParada(casa, { session_id: sessionId, last_assistant_message: 'Pronto.' })
  assert.equal(parada.result, 'verified', 'pré-condição: a parada fechou o turno')
  assert.equal((await resolverTurnoAtivoAuditoria(casa, sessionId)).result, 'active-turn-not-found')
  const delegacoesAntes = JSON.stringify((await lerCicloOperacional(casa)).delegations)

  // Erro da porta vira resultado para a asserção dizer o que veio no lugar do adiamento.
  const segundo = await prepararDespachoAutomaticoFalha(casa, { sessionId, briefingAfterStateChange: true })
    .catch((erro) => ({ result: `erro: ${erro.message}` }))
  assert.equal(segundo.result, 'deferred', 'sem turno o rebriefing espera')
  assert.equal(segundo.reason, 'audited-turn-required')
  assert.equal(segundo.request, null)
  const job = (await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === primeiro.job.id)
  assert.equal(job.dispatchBriefings, 1, 'adiar não conta briefing')
  assert.equal(job.delegationId, primeiro.delegation.id, 'o vínculo segue o mesmo')
  assert.equal(JSON.stringify((await lerCicloOperacional(casa)).delegations), delegacoesAntes, 'nenhuma delegação tocada')
}))
