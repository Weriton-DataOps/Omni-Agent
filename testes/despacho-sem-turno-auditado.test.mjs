// N1 (revisão top-down da EN5.15, camada 0): com candidata de falha pendente e sem turno auditado
// ativo, o PostToolUse saía DEGRADADO com a persona inteira em toda chamada de ferramenta, porque o
// despacho automático batia na porta de delegação e o erro escapava. O despacho agora consulta o turno
// antes e adia; a porta continua recusando delegação sem turno. Tudo em casa temporária, dados fictícios.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  abrirTurnoAuditoria,
  auditarParada,
  caminhoDaAuditoriaAutocorrecao,
  resolverTurnoAtivoAuditoria
} from '../runtime/auditoria-autocorrecao.mjs'
import { ADIAMENTO_SEM_TURNO_AUDITADO, lerAutomacaoFalhas, prepararDespachoAutomaticoFalha } from '../runtime/automacao-falhas.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { criarSolicitacaoDelegacao } from '../runtime/porta-delegacao.mjs'
// Namespace: na base sem a constante o arquivo ainda carrega e o teste fica vermelho pela asserção.
import * as portaDelegacao from '../runtime/porta-delegacao.mjs'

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

// N1b (janela residual): a consulta prévia vê o turno ativo e o turno fecha antes da leitura da própria
// porta. A intercalação é explícita: a costura `aposConsultaDeTurno` roda entre as duas leituras e fecha
// o turno pela parada auditada. Sem sleep e sem relógio. Produção nunca passa a costura.
const fecharTurnoNaJanela = (casa, sessionId, registro) => async () => {
  registro.chamadas += 1
  const parada = await auditarParada(casa, { session_id: sessionId, last_assistant_message: 'Pronto.' })
  registro.paradas.push(parada.result)
}

const erroComoResultado = (erro) => ({ result: `erro: ${erro.message}`, code: erro.code ?? null })

test('N1b: candidata nova, turno fechado entre a consulta prévia e a porta, adia estruturado sem tocar candidata nem delegação, e o próximo turno despacha uma vez', () => comCasa(async (ctx) => {
  const { casa } = ctx
  const sessionId = 'sessao-n1b-candidata'
  await sessaoComCandidata(ctx, sessionId)
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Como funciona um buraco negro?' })
  assert.equal((await resolverTurnoAtivoAuditoria(casa, sessionId)).result, 'active', 'pré-condição: a consulta prévia vai ver o turno ativo')

  const registro = { chamadas: 0, paradas: [] }
  const adiado = await prepararDespachoAutomaticoFalha(casa, { sessionId }, {
    aposConsultaDeTurno: fecharTurnoNaJanela(casa, sessionId, registro)
  }).catch(erroComoResultado)
  assert.equal(registro.chamadas, 1, 'a costura rodou uma vez, entre a consulta prévia e a porta')
  assert.deepEqual(registro.paradas, ['verified'], 'a parada fechou o turno dentro da janela')
  assert.equal((await resolverTurnoAtivoAuditoria(casa, sessionId)).result, 'active-turn-not-found')

  // Mesmo formato do adiamento da consulta prévia: é o que o adaptador reconhece, logo o hook sai sem
  // DEGRADADO e sem persona (a rota do hook com esse formato está provada no primeiro teste N1).
  assert.equal(adiado.result, 'deferred', 'a recusa da porta sem turno vira adiamento, não erro')
  assert.equal(adiado.reason, ADIAMENTO_SEM_TURNO_AUDITADO)
  assert.equal(adiado.request, null)
  assert.equal(adiado.delegation, null)
  assert.equal(adiado.prompt, null)
  assert.ok(adiado.job, 'o adiamento devolve a candidata que espera')

  assert.equal((await lerCicloOperacional(casa)).delegations.length, 0, 'nenhuma delegação criada, logo nenhum evento')
  const jobs = (await lerAutomacaoFalhas(casa)).jobs
  assert.equal(jobs.length, 1)
  const [job] = jobs
  assert.equal(job.id, adiado.job.id)
  assert.equal(job.state, 'queued', 'a candidata continua pendente')
  assert.equal(job.dispatchState, 'not-requested', 'adiar não marca como despachado')
  assert.equal(job.delegationId, null, 'sem vínculo inventado')
  assert.equal(job.dispatchRequestedAt, null)
  assert.equal(job.dispatchSessionFingerprint, null)
  assert.equal(job.dispatchBriefings, 0, 'zero briefing')
  assert.equal(job.dispatchGeneration, adiado.job.dispatchGeneration, 'a geração não avança')
  assert.equal(job.attempts, 0, 'zero avanço')

  // Próximo turno auditado válido: a mesma candidata sai, uma vez só.
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'corrija falhas locais recorrentes' })
  const despacho = await prepararDespachoAutomaticoFalha(casa, { sessionId })
  assert.equal(despacho.result, 'dispatch-required')
  assert.equal(despacho.job.id, job.id)
  const repetido = await prepararDespachoAutomaticoFalha(casa, { sessionId })
  assert.notEqual(repetido.result, 'dispatch-required', 'sem mudança de estado o briefing não volta')
  const delegacoes = (await lerCicloOperacional(casa)).delegations
  assert.equal(delegacoes.length, 1, 'um despacho único')
  const depois = (await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === job.id)
  assert.equal(depois.dispatchState, 'requested')
  assert.equal(depois.delegationId, delegacoes[0].id)
  assert.equal(depois.dispatchBriefings, 1)
}))

test('N1b: rebriefing de job pendente, turno fechado entre a consulta prévia e a porta, adia sem contar briefing nem tocar o vínculo', () => comCasa(async (ctx) => {
  const { casa } = ctx
  const sessionId = 'sessao-n1b-rebriefing'
  await sessaoComCandidata(ctx, sessionId)
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Como funciona um buraco negro?' })
  const primeiro = await prepararDespachoAutomaticoFalha(casa, { sessionId })
  assert.equal(primeiro.result, 'dispatch-required', 'pré-condição: o despacho saiu com o turno aberto')
  assert.equal((await resolverTurnoAtivoAuditoria(casa, sessionId)).result, 'active', 'pré-condição: o turno segue aberto')
  const delegacoesAntes = JSON.stringify((await lerCicloOperacional(casa)).delegations)
  const jobAntes = JSON.stringify((await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === primeiro.job.id))

  const registro = { chamadas: 0, paradas: [] }
  const adiado = await prepararDespachoAutomaticoFalha(casa, { sessionId, briefingAfterStateChange: true }, {
    aposConsultaDeTurno: fecharTurnoNaJanela(casa, sessionId, registro)
  }).catch(erroComoResultado)
  assert.equal(registro.chamadas, 1, 'a costura rodou uma vez, entre a consulta prévia e a porta')
  assert.deepEqual(registro.paradas, ['verified'])
  assert.equal(adiado.result, 'deferred', 'a recusa da porta sem turno vira adiamento, não erro')
  assert.equal(adiado.reason, ADIAMENTO_SEM_TURNO_AUDITADO)
  assert.equal(adiado.request, null)
  assert.equal(adiado.delegation, null)
  const job = (await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === primeiro.job.id)
  assert.equal(JSON.stringify(job), jobAntes, 'job intacto: briefing, vínculo, geração e expiração')
  assert.equal(JSON.stringify((await lerCicloOperacional(casa)).delegations), delegacoesAntes, 'nenhuma delegação tocada')

  // Próximo turno auditado: o rebriefing sai pela mesma delegação, sem delegação nova.
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'corrija falhas locais recorrentes' })
  const despacho = await prepararDespachoAutomaticoFalha(casa, { sessionId, briefingAfterStateChange: true })
  assert.equal(despacho.result, 'dispatch-required')
  assert.equal(despacho.delegation.id, primeiro.delegation.id)
  assert.equal((await lerCicloOperacional(casa)).delegations.length, 1, 'um despacho único')
}))

// AC2: só o code da porta sem turno vira adiamento. Outro erro da porta, sem code ou com outro code,
// continua subindo. A costura troca o store da auditoria na janela para a porta falhar por outro motivo.
const CENARIOS_DE_OUTRO_ERRO = [
  {
    nome: 'sem code (store de auditoria de versão futura)',
    quebrar: async (caminho) => {
      const store = JSON.parse(await readFile(caminho, 'utf8'))
      await writeFile(caminho, JSON.stringify({ ...store, schemaVersion: 999 }), 'utf8')
    },
    esperado: /Auditoria v999/,
    code: undefined
  },
  {
    nome: 'com outro code (store de auditoria virou pasta)',
    quebrar: async (caminho) => {
      await rm(caminho, { force: true })
      await mkdir(caminho)
    },
    esperado: (erro) => typeof erro.code === 'string' && erro.code !== 'OMNI_DELEGACAO_SEM_TURNO_AUDITADO',
    code: 'string'
  }
]

for (const cenario of CENARIOS_DE_OUTRO_ERRO) {
  test(`N1b guarda: outro erro da porta ${cenario.nome} sobe e não vira adiamento, na candidata nova e no rebriefing`, () => comCasa(async (ctx) => {
    const { casa } = ctx
    const sessionId = `sessao-n1b-outro-erro-${cenario.code ?? 'sem'}`
    await sessaoComCandidata(ctx, sessionId)
    await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Como funciona um buraco negro?' })
    const caminho = caminhoDaAuditoriaAutocorrecao(casa)
    const original = await readFile(caminho, 'utf8')
    let chamadas = 0
    const quebrarNaJanela = async () => {
      chamadas += 1
      await cenario.quebrar(caminho)
    }

    await assert.rejects(
      prepararDespachoAutomaticoFalha(casa, { sessionId }, { aposConsultaDeTurno: quebrarNaJanela }),
      (erro) => {
        if (cenario.code === undefined) assert.equal(erro.code, undefined)
        return typeof cenario.esperado === 'function' ? cenario.esperado(erro) : cenario.esperado.test(erro.message)
      },
      'candidata nova: o erro sobe'
    )
    assert.equal(chamadas, 1, 'a costura rodou na janela')
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 0)

    // Store restaurado: o despacho sai, e o rebriefing do job pendente passa pela mesma guarda.
    await rm(caminho, { recursive: true, force: true })
    await writeFile(caminho, original, 'utf8')
    const primeiro = await prepararDespachoAutomaticoFalha(casa, { sessionId })
    assert.equal(primeiro.result, 'dispatch-required', 'pré-condição do rebriefing')
    await assert.rejects(
      prepararDespachoAutomaticoFalha(casa, { sessionId, briefingAfterStateChange: true }, { aposConsultaDeTurno: quebrarNaJanela }),
      (erro) => typeof cenario.esperado === 'function' ? cenario.esperado(erro) : cenario.esperado.test(erro.message),
      'rebriefing: o erro sobe'
    )
    assert.equal(chamadas, 2)
  }))
}

test('N1b: a porta sem turno auditado recusa com o mesmo texto e um code estável exportado', () => comCasa(async ({ casa }) => {
  const sessionId = 'sessao-n1b-code'
  assert.equal(portaDelegacao.ERRO_DELEGACAO_SEM_TURNO_AUDITADO, 'OMNI_DELEGACAO_SEM_TURNO_AUDITADO', 'constante exportada')
  const erro = await criarSolicitacaoDelegacao(casa, {
    sessionId,
    idempotencyKey: 'n1b-code-ficticia',
    destinationCapability: 'executor-ficticio',
    brief: {
      objective: 'Validar com evidencia um padrao ficticio.',
      scope: ['ler evidencia local ficticia'],
      constraints: ['nao persistir conversa bruta'],
      successCriteria: ['causa sustentada por evidencia']
    },
    effectClasses: ['read'],
    risk: { reversibility: 'reversible', reach: 'local-isolated', data: 'personal', mode: 'proceed' }
  }).then(() => null, (falha) => falha)
  assert.ok(erro instanceof Error, 'a porta recusa')
  assert.equal(erro.message, 'Delegacao exige turno auditado ativo do Omni.', 'o texto não muda')
  assert.equal(erro.code, 'OMNI_DELEGACAO_SEM_TURNO_AUDITADO')
  assert.equal((await lerCicloOperacional(casa)).delegations.length, 0)
}))
