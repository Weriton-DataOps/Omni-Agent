import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm as removerFixture } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { abrirTurnoAuditoria, lerAuditoriaAutocorrecao, registrarAcaoAuditoria } from '../runtime/auditoria-autocorrecao.mjs'
import {
  lerAutomacaoFalhas,
  prepararDespachoAutomaticoFalha,
  sincronizarAutomacaoFalhas
} from '../runtime/automacao-falhas.mjs'
import {
  adaptarFimSubagenteClaude,
  adaptarInicioSubagenteClaude,
  contextoProximaAutomacaoClaude,
  linhaDeVinculoDelegacao,
  registrarEntregaClaude
} from '../runtime/adaptador-claude-delegacao.mjs'
import * as cicloOperacional from '../runtime/ciclo-operacional.mjs'
import { confirmarTerminacaoDelegacao, lerCicloOperacional, pedirCancelamentoDelegacao } from '../runtime/ciclo-operacional.mjs'
import {
  analisarPadraoFalha,
  avaliarPadraoFalha,
  lerFalhas,
  registrarFalha,
  testarCorrecaoFalha,
  vinculoVerificacaoFalha
} from '../runtime/falhas.mjs'
import {
  APLICACAO,
  CANCELAMENTO_EM_DOIS_TEMPOS,
  ESTADOS,
  PERFIS,
  TERMINAIS,
  decidirTransicao,
  transicaoPermitida
} from '../runtime/fundacao/estados.mjs'
import { cancelamentosSemLeituraDeVolta, projetarDelegacao } from '../runtime/leitura-delegacoes.mjs'
import { CONTRATO_PORTA_DELEGACAO, criarSolicitacaoDelegacao, receberEventoDelegacao } from '../runtime/porta-delegacao.mjs'
import { TERMINACAO_PELO_HOST, decidirCancelamentoDelegado, estadoNoCancelamento } from '../runtime/retorno-delegado.mjs'
import { gravarTranscritoSubagente } from './fixtures/transcrito-subagente.mjs'

// X11 (r35 76 e 78; EN3.1, a parte da máquina de estados): cancelar marca o store e não para o
// subagente real, por isso o cancelamento tem dois tempos. Pedido (store) e término confirmado por
// evento do host; sem ele, "cancelamento pedido". Mesmo confirmado, efeito externo e processo filho
// seguem incertos até a leitura de volta. O transporte do host (parar o subagente pela porta) e a
// leitura de volta do efeito são da EN5.6: o último teste prova a leitura de volta (o transporte segue fora).

const rm = (path) => removerFixture(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
const atual = (estado, perfil = 'delegacao') => ({ perfil, estado, geracao: 1 })
const evento = (gatilho, para, extra = {}) => ({ gatilho, para, origem: 'omni', geracao: 1, ...extra })

test('contrato v2: em execução vira cancelamento pedido, nunca cancelada direto; o que não começou fecha direto', () => {
  assert.equal(transicaoPermitida('em-execucao', 'cancelada', 'cancelamento'), false)
  assert.deepEqual(decidirTransicao(atual('em-execucao'), evento('cancelamento', 'cancelada', { motivo: 'job substituido' })),
    { decisao: 'recusar', motivo: 'transicao-nao-permitida' })
  assert.deepEqual(decidirTransicao(atual('em-execucao'), evento('cancelamento', 'cancelamento-pedido', { motivo: 'job substituido' })),
    { decisao: 'aplicar', motivo: 'transicao-permitida' })
  assert.equal(decidirTransicao(atual('em-execucao'), evento('cancelamento', 'cancelamento-pedido')).motivo, 'falta-motivo')
  assert.equal(decidirTransicao(atual('em-execucao'), { ...evento('cancelamento', 'cancelamento-pedido', { motivo: 'x' }), origem: 'executor' }).motivo,
    'origem-nao-autorizada:cancelamento')
  // Nunca começou ou já esperava: sem executor vivo, a decisão com motivo fecha.
  for (const de of ['na-fila', 'aguardando', 'pausada']) {
    const perfil = de === 'pausada' ? 'missao' : 'delegacao'
    assert.equal(decidirTransicao(atual(de, perfil), evento('cancelamento', 'cancelada', { motivo: 'decisao' })).decisao, 'aplicar', de)
  }
  for (const perfil of ['missao', 'execucao-actions', 'delegacao', 'job', 'item-evolucao']) {
    assert.ok(PERFIS[perfil].includes('cancelamento-pedido') && PERFIS[perfil].includes('cancelamento-incerto'), perfil)
  }
  assert.deepEqual(TERMINAIS, ['concluida', 'cancelada', 'falhou'])
  assert.equal(ESTADOS['cancelamento-pedido'].validade, 'ate-terminacao-do-host')
  assert.equal(ESTADOS['cancelamento-incerto'].validade, 'ate-readback')
})

test('contrato v2: com o pedido feito, só o término do host com evidência anda; relato e bloqueio do executor viram anotação', () => {
  const pedido = atual('cancelamento-pedido')
  const anota = { decisao: 'anotar', motivo: CANCELAMENTO_EM_DOIS_TEMPOS.motivoDaAnotacao }
  assert.deepEqual(decidirTransicao(pedido, { ...evento('relato', 'relatado'), origem: 'executor' }), anota)
  assert.deepEqual(decidirTransicao(pedido, { ...evento('bloqueio', 'aguardando', { motivo: 'travou' }), origem: 'executor' }), anota)
  assert.deepEqual(decidirTransicao(pedido, evento('cancelamento', 'cancelada', { motivo: 'de novo' })), anota)
  assert.deepEqual(decidirTransicao(pedido, evento('verificacao', 'verificado', { evidencia: 'leitura' })), anota)
  // O executor dizendo que parou não é o host; o host sem evidência também não basta.
  const termino = { gatilho: 'terminacao-confirmada', para: 'cancelamento-incerto', geracao: 1 }
  assert.equal(decidirTransicao(pedido, { ...termino, origem: 'executor', evidencia: 'parei' }).motivo, 'origem-nao-autorizada:terminacao-confirmada')
  assert.equal(decidirTransicao(pedido, { ...termino, origem: 'omni', evidencia: 'parei' }).motivo, 'origem-nao-autorizada:terminacao-confirmada')
  assert.equal(decidirTransicao(pedido, { ...termino, origem: 'host' }).motivo, 'falta-evidencia')
  assert.equal(decidirTransicao(pedido, { ...termino, origem: 'host', evidencia: 'subagent-stop-1' }).decisao, 'aplicar')
  assert.equal(decidirTransicao(pedido, { ...termino, para: 'cancelada', origem: 'host', evidencia: 'subagent-stop-1' }).motivo, 'transicao-nao-permitida')
  // Origem indeterminada continua sem autoridade, mesmo para anotar.
  assert.equal(decidirTransicao(pedido, { ...evento('relato', 'relatado'), origem: 'indeterminada' }).motivo, 'origem-indeterminada-sem-autoridade')
})

test('contrato v2: término confirmado é incerto, não terminal; cancelada só pela leitura de volta sem efeito', () => {
  const incerto = atual('cancelamento-incerto')
  assert.equal(ESTADOS['cancelamento-incerto'].terminal, false)
  assert.equal(decidirTransicao(incerto, evento('readback-sem-efeito', 'cancelada', { evidencia: 'leitura-sem-efeito' })).decisao, 'aplicar')
  assert.equal(decidirTransicao(incerto, evento('readback-sem-efeito', 'cancelada')).motivo, 'falta-evidencia')
  assert.equal(decidirTransicao(incerto, { ...evento('readback-sem-efeito', 'cancelada', { evidencia: 'x' }), origem: 'executor' }).motivo,
    'origem-nao-autorizada:readback-sem-efeito')
  // Efeito achado na leitura de volta: decisão com motivo, nunca "cancelada" nem "concluída".
  assert.equal(decidirTransicao(incerto, evento('bloqueio', 'aguardando', { motivo: 'arquivo alterado pelo executor' })).decisao, 'aplicar')
  assert.equal(decidirTransicao(incerto, evento('readback-sem-efeito', 'na-fila', { evidencia: 'x' })).motivo, 'transicao-nao-permitida')
  assert.equal(decidirTransicao(incerto, evento('encerramento', 'concluida')).motivo, 'transicao-nao-permitida')
  assert.equal(decidirTransicao(incerto, evento('cancelamento', 'cancelada', { motivo: 'fecha logo' })).motivo, 'transicao-nao-permitida')
})

const vivo = (extra = {}) => ({
  id: 'delegation-x11-viva',
  state: 'running',
  agentFingerprint: 'a'.repeat(64),
  transitionHistory: [
    { from: null, to: 'prepared', kind: 'briefing-prepared' },
    { from: 'prepared', to: 'visible', kind: 'explicit-transition' },
    { from: 'visible', to: 'running', kind: 'correlated-start' }
  ],
  ...extra
})
const comPedido = (extra = {}) => vivo({ cancellationRequest: { requestedAt: '2026-12-25T06:00:00.000Z', reasonFingerprint: 'b'.repeat(64), evidenceFingerprint: 'c'.repeat(64) }, ...extra })
const terminada = () => ({
  ...vivo(),
  state: 'cancelled',
  transitionHistory: [...vivo().transitionHistory, { from: 'running', to: 'cancelled', kind: TERMINACAO_PELO_HOST }]
})

test('aplicador EN3.1: o que gravar no ciclo legado para cada pedido, sem estado novo no ciclo', () => {
  const cancelar = { gatilho: 'cancelamento', origem: 'omni', motivo: 'job substituido' }
  const decidir = (delegacao, ev = cancelar) => {
    const { decisao, motivo, de, para, gravar } = decidirCancelamentoDelegado({ delegacao, evento: ev })
    return `${decisao}|${motivo}|${de}>${para}|${gravar}`
  }
  assert.equal(decidir(vivo()), 'aplicar|transicao-permitida|em-execucao>cancelamento-pedido|cancellation-request')
  assert.equal(decidir(comPedido()), `anotar|${CANCELAMENTO_EM_DOIS_TEMPOS.motivoDaAnotacao}|cancelamento-pedido>null|null`)
  assert.equal(decidir(comPedido(), { gatilho: 'terminacao-confirmada', origem: 'host', evidencia: 'claude-subagent-stop:x' }),
    'aplicar|transicao-permitida|cancelamento-pedido>cancelamento-incerto|host-confirmed-termination')
  assert.equal(decidir(comPedido(), { gatilho: 'terminacao-confirmada', origem: 'executor', evidencia: 'parei' }),
    'recusar|origem-nao-autorizada:terminacao-confirmada|cancelamento-pedido>null|null')
  // Fim do executor sem pedido é o fim normal: não é término de cancelamento.
  assert.equal(decidir(vivo(), { gatilho: 'terminacao-confirmada', origem: 'host', evidencia: 'stop' }),
    'recusar|transicao-nao-permitida|em-execucao>null|null')
  assert.equal(decidir({ ...vivo(), state: 'prepared' }), 'aplicar|transicao-permitida|na-fila>cancelada|cancelled')
  assert.equal(decidir({ ...vivo(), state: 'blocked' }), 'aplicar|transicao-permitida|aguardando>cancelada|cancelled')
  // Relatada não vira "cancelada": o efeito do relato fica para a verificação ou o arquivamento.
  assert.equal(decidir({ ...vivo(), state: 'reported' }), 'recusar|transicao-nao-permitida|relatado>null|null')
  assert.equal(decidir({ ...vivo(), state: 'cancelled' }), 'anotar|terminal-nao-regride|cancelada>null|null')
  assert.equal(decidir(terminada()), 'recusar|transicao-nao-permitida|cancelamento-incerto>null|null')
  assert.equal(decidir(vivo(), { gatilho: 'relato', origem: 'executor' }), 'recusar|fora-do-contrato|em-execucao>null|null')
  assert.equal(estadoNoCancelamento(comPedido({ cancellationRequest: 'texto' })), 'em-execucao')
  const aplicador = APLICACAO['cancelamento-em-dois-tempos']
  assert.deepEqual({ ...aplicador }, { en: 'EN3.1', modulo: 'runtime/retorno-delegado.mjs', exportacao: 'decidirCancelamentoDelegado' })
  const contrato = JSON.parse(readFileSync(new URL('../contratos/fundacao/estados.json', import.meta.url), 'utf8'))
  assert.deepEqual(contrato.aplicacao['cancelamento-em-dois-tempos'], { ...aplicador })
  assert.deepEqual(contrato.cancelamentoEmDoisTempos, { ...CANCELAMENTO_EM_DOIS_TEMPOS })
})

test('leitura derivada: pedido e término do host aparecem; cancelada com executor provado e sem término é pedido', () => {
  const ler = (item) => { const { projetado, motivo } = projetarDelegacao(item); return `${projetado}|${motivo}` }
  assert.equal(ler(comPedido()), 'cancelamento-pedido|cancelamento-pedido:aguarda-o-host')
  assert.equal(ler(terminada()), 'cancelamento-incerto|terminacao-confirmada:efeito-incerto')
  // Antes do X11: o store marcava cancelada com o executor provado de pé e ninguém confirmava o fim.
  const antiga = { ...vivo(), state: 'cancelled', transitionHistory: [...vivo().transitionHistory, { from: 'running', to: 'cancelled', kind: 'explicit-transition' }] }
  assert.equal(ler(antiga), 'cancelamento-pedido|cancelada-em-execucao-sem-terminacao-do-host')
  // Sem início provado não há executor a esperar: a leitura da EN3.2 fica.
  const semCorrelacao = { ...antiga, transitionHistory: antiga.transitionHistory.map((item) => item.to === 'running' ? { ...item, kind: 'explicit-transition' } : item) }
  assert.equal(ler(semCorrelacao), 'cancelada|estado-gravado')
  const naoComecou = { ...vivo(), state: 'cancelled', transitionHistory: [vivo().transitionHistory[0], { from: 'prepared', to: 'cancelled', kind: 'explicit-transition' }] }
  assert.equal(ler(naoComecou), 'cancelada|estado-gravado')
  for (const item of [comPedido(), terminada(), antiga]) assert.ok(PERFIS.delegacao.includes(projetarDelegacao(item).projetado))
})

// Caminho real: job de falha substituído com o executor de pé (o padrão foi avaliado e uma
// ocorrência nova abriu outro ciclo). A delegação fica com o pedido; o lease não a derruba; o fim
// de outro executor é recusado; o fim do executor dela, vindo do host, é o término confirmado.
let sequencia = 0
async function iniciarJobReal(casa) {
  sequencia += 1
  const sessionId = `x11-sessao-${sequencia}`
  const agentId = `x11-executor-${sequencia}`
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Inicie o executor real da validação.' })
  const dispatch = await prepararDespachoAutomaticoFalha(casa, { sessionId })
  assert.equal(dispatch.result, 'dispatch-required')
  await registrarEntregaClaude(casa, dispatch.request)
  const { transcriptPath, agentTranscriptPath } = await gravarTranscritoSubagente(casa, {
    sessionId,
    agentId,
    prompt: [linhaDeVinculoDelegacao(dispatch.request.delegationId), dispatch.prompt].join('\n')
  })
  const inicio = await adaptarInicioSubagenteClaude(casa, {
    hook_event_name: 'SubagentStart', session_id: sessionId, transcript_path: transcriptPath,
    agent_id: agentId, agent_type: 'background-subagent', cwd: casa
  })
  assert.equal(inicio.correlationSource, 'subagent-prompt-binding')
  assert.equal(inicio.automation.result, 'started')
  return { job: inicio.automation.job, delegationId: dispatch.request.delegationId, sessionId, agentId, transcriptPath, agentTranscriptPath }
}

async function avaliarComDoisTestes(casa, patternId, job, sessionId) {
  const generation = job.generationFingerprint
  await analisarPadraoFalha(casa, patternId, {
    generation,
    rootCause: 'o comando escolhia uma pasta sem permissao de escrita',
    hypothesis: 'usar a pasta temporaria permitida elimina a falha'
  })
  const pattern = (await lerFalhas(casa)).patterns.find((item) => item.id === patternId)
  for (let indice = 1; indice <= 2; indice += 1) {
    const recordedAt = `2099-01-01T00:0${indice}:00.000Z`
    await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Verifique a correção.' },
      { at: new Date(Date.parse(recordedAt) - 1_000).toISOString() })
    const acao = await registrarAcaoAuditoria(casa, {
      hook_event_name: 'PostToolUse', session_id: sessionId, tool_use_id: `x11-tool-${sequencia}-${indice}`, tool_name: 'Bash',
      tool_input: { command: `node --test testes/x11.test.mjs # omni-failure-binding:${vinculoVerificacaoFalha(pattern, job.id)}` },
      cwd: 'C:\\projetos\\teste'
    }, { at: recordedAt })
    await testarCorrecaoFalha(casa, patternId, {
      auditActionId: acao.action.id, automationJobId: job.id, criterion: 'processo termina com codigo zero', generation
    })
  }
  await avaliarPadraoFalha(casa, patternId, { generation })
}

const delegacaoNoCiclo = async (casa, id) => (await lerCicloOperacional(casa)).delegations.find((item) => item.id === id)

test('caminho real: job substituído com executor vivo pede o cancelamento; só o fim vindo do host o confirma', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x11-'))
  try {
    const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: 'permissao negada x11' }
    for (const n of [1, 2, 3]) await registrarFalha(casa, { ...falha, evidenceId: `x11-run-${n}` })
    const patternId = (await lerFalhas(casa)).patterns[0].id
    const trabalho = await iniciarJobReal(casa)
    await avaliarComDoisTestes(casa, patternId, trabalho.job, trabalho.sessionId)
    assert.equal((await sincronizarAutomacaoFalhas(casa)).jobs.find((item) => item.id === trabalho.job.id).state, 'running')

    // Ocorrência nova depois da avaliação abre outro ciclo: o job vivo é substituído.
    await registrarFalha(casa, { ...falha, evidenceId: 'x11-run-4' })
    const depois = await sincronizarAutomacaoFalhas(casa)
    assert.equal(depois.jobs.find((item) => item.id === trabalho.job.id).state, 'superseded')
    const pedida = await delegacaoNoCiclo(casa, trabalho.delegationId)
    assert.equal(pedida.state, 'running', 'o store não diz que acabou: o executor real segue de pé')
    assert.equal(typeof pedida.cancellationRequest?.requestedAt, 'string')
    assert.notEqual(pedida.finalOutcome, 'cancelled')
    assert.equal(projetarDelegacao(pedida).projetado, 'cancelamento-pedido')

    // Lease vencido não troca o pedido por "falhou": sem a confirmação do host, fica pedido.
    const umDiaDepois = new Date(Date.now() + 24 * 60 * 60_000).toISOString()
    await sincronizarAutomacaoFalhas(casa, { at: umDiaDepois })
    const aposLease = await delegacaoNoCiclo(casa, trabalho.delegationId)
    assert.equal(aposLease.state, 'running', 'o lease derrubou o pedido sem o término do host')
    assert.equal(projetarDelegacao(aposLease).projetado, 'cancelamento-pedido')
    // Pedir de novo não muda nada.
    assert.equal((await pedirCancelamentoDelegacao(casa, trabalho.delegationId, { reason: 'de novo' })).result, 'duplicate')

    // Fim de outro executor que aponta a delegação: recusado antes de gravar qualquer coisa.
    const alheio = await adaptarFimSubagenteClaude(casa, {
      hook_event_name: 'SubagentStop', session_id: trabalho.sessionId, transcript_path: trabalho.transcriptPath,
      agent_id: 'x11-executor-alheio', delegation_id: trabalho.delegationId, last_assistant_message: 'Parei.'
    })
    assert.equal(alheio.result, 'uncorrelated')
    assert.equal((await delegacaoNoCiclo(casa, trabalho.delegationId)).state, 'running')
    await assert.rejects(
      confirmarTerminacaoDelegacao(casa, trabalho.delegationId, { executorRef: 'x11-executor-alheio', hostEvent: 'stop-alheio' }),
      { code: 'OMNI_DELEGACAO_OUTRO_EXECUTOR' }
    )

    const relatosAntes = (await lerAuditoriaAutocorrecao(casa)).turns.flatMap((turno) => turno.evidence)
      .filter((item) => item.kind === 'delegation-report').length
    const fim = await adaptarFimSubagenteClaude(casa, {
      hook_event_name: 'SubagentStop', session_id: trabalho.sessionId, transcript_path: trabalho.transcriptPath,
      agent_id: trabalho.agentId, agent_transcript_path: trabalho.agentTranscriptPath,
      last_assistant_message: 'Terminei a validação antes de saber do cancelamento.'
    })
    assert.equal(fim.result, 'cancelled')
    const confirmada = await delegacaoNoCiclo(casa, trabalho.delegationId)
    assert.deepEqual(confirmada.transitionHistory.slice(-2).map((item) => `${item.from}>${item.to}:${item.kind}`),
      ['visible>running:correlated-start', `running>cancelled:${TERMINACAO_PELO_HOST}`])
    assert.equal(projetarDelegacao(confirmada).projetado, 'cancelamento-incerto', 'término confirmado não prova ausência de efeito')
    assert.equal(confirmada.reportEvidenceFingerprint, null, 'o relato do executor cancelado não virou relato')
    const relatosDepois = (await lerAuditoriaAutocorrecao(casa)).turns.flatMap((turno) => turno.evidence)
      .filter((item) => item.kind === 'delegation-report').length
    assert.equal(relatosDepois, relatosAntes, 'nenhum relato auditado foi gravado para a delegação cancelada')
    const eventos = (await lerCicloOperacional(casa)).events.filter((item) => item.eventType === 'delegation-termination-confirmed')
    assert.equal(eventos.length, 1)

    // O mesmo fim chegando de novo é tardio: terminal não regride.
    const repetido = await adaptarFimSubagenteClaude(casa, {
      hook_event_name: 'SubagentStop', session_id: trabalho.sessionId, transcript_path: trabalho.transcriptPath,
      agent_id: trabalho.agentId, agent_transcript_path: trabalho.agentTranscriptPath, last_assistant_message: 'De novo.'
    })
    assert.equal(repetido.result, 'ignored-stale')
    assert.equal((await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === trabalho.job.id).state, 'superseded')
  } finally {
    await rm(casa)
  }
})

test('o que nunca começou fecha direto: despacho expirado sem início cancela a delegação na mesma escrita', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x11-sem-inicio-'))
  try {
    const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: 'permissao negada x11 sem inicio' }
    for (const n of [1, 2, 3]) await registrarFalha(casa, { ...falha, evidenceId: `x11-si-${n}` })
    await sincronizarAutomacaoFalhas(casa)
    const sessionId = 'x11-sessao-sem-inicio'
    await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Despache.' })
    const dispatch = await prepararDespachoAutomaticoFalha(casa, { sessionId })
    assert.equal(dispatch.result, 'dispatch-required')
    await sincronizarAutomacaoFalhas(casa, { at: new Date(Date.now() + 60 * 60_000).toISOString() })
    const fechada = await delegacaoNoCiclo(casa, dispatch.request.delegationId)
    assert.equal(fechada.state, 'cancelled')
    assert.equal(fechada.cancellationRequest, undefined)
    assert.equal(projetarDelegacao(fechada).projetado, 'cancelada')
  } finally {
    await rm(casa)
  }
})

// Fronteira do legado até a EN5.6 (revisão do #43): o `cancelled` que o SubagentStop grava no ciclo é
// término confirmado com efeito incerto, não fim limpo. Nenhum consumidor repete o efeito nem abre
// outra execução por cima sem a leitura de volta. O host não é dado como interrompido: o executor
// antigo segue de pé até o fim dele chegar, e depois disso só a leitura de volta (EN5.6, o último
// teste) devolve a vaga.
test('fronteira até a EN5.6: cancelamento sem leitura de volta segura a vaga; nada repete o efeito nem roda por cima', async () => {
  const pura = (item) => cancelamentosSemLeituraDeVolta({ delegations: [item] }).map((d) => `${d.projetado}|${d.motivo}`)
  assert.deepEqual(pura(comPedido()), ['cancelamento-pedido|cancelamento-pedido:aguarda-o-host'])
  assert.deepEqual(pura(terminada()), ['cancelamento-incerto|terminacao-confirmada:efeito-incerto'])
  const antiga = { ...vivo(), state: 'cancelled', transitionHistory: [...vivo().transitionHistory, { from: 'running', to: 'cancelled', kind: 'explicit-transition' }] }
  assert.deepEqual(pura(antiga), ['cancelamento-pedido|cancelada-em-execucao-sem-terminacao-do-host'])
  // O que nunca começou não segura nada, e o executor vivo sem pedido já ocupa a vaga como job em execução.
  const naoComecou = { ...vivo(), state: 'cancelled', transitionHistory: [vivo().transitionHistory[0], { from: 'prepared', to: 'cancelled', kind: 'explicit-transition' }] }
  assert.deepEqual(pura(naoComecou), [])
  assert.deepEqual(pura(vivo()), [])
  assert.deepEqual(cancelamentosSemLeituraDeVolta({}), [])

  const casa = await mkdtemp(join(tmpdir(), 'omni-x11-fronteira-'))
  try {
    const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: 'permissao negada x11 fronteira' }
    for (const n of [1, 2, 3]) await registrarFalha(casa, { ...falha, evidenceId: `x11-fr-${n}` })
    const patternId = (await lerFalhas(casa)).patterns[0].id
    const trabalho = await iniciarJobReal(casa)
    await avaliarComDoisTestes(casa, patternId, trabalho.job, trabalho.sessionId)
    await registrarFalha(casa, { ...falha, evidenceId: 'x11-fr-4' })
    const jobs = (await sincronizarAutomacaoFalhas(casa)).jobs
    assert.equal(jobs.find((item) => item.id === trabalho.job.id).state, 'superseded')
    const novo = jobs.find((item) => item.patternId === patternId && item.id !== trabalho.job.id)
    assert.equal(novo?.state, 'queued', 'a ocorrência nova abriu outro job do mesmo padrão, pronto para despachar')
    const delegacoesAntes = (await lerCicloOperacional(casa)).delegations.map((item) => item.id)
    const esperado = { result: 'busy', reason: 'cancellation-without-readback', blockingDelegations: [trabalho.delegationId] }
    const despachar = async (sessionId) => {
      await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Siga com a fila.' })
      const { result, reason, blockingDelegations } = await prepararDespachoAutomaticoFalha(casa, { sessionId })
      return { result, reason, blockingDelegations }
    }

    // 1. Pedido sem término do host: o executor antigo segue de pé e a vaga é dele.
    assert.equal(projetarDelegacao(await delegacaoNoCiclo(casa, trabalho.delegationId)).projetado, 'cancelamento-pedido')
    assert.deepEqual(await despachar('x11-fr-com-pedido'), esperado)

    // 2. O host confirma o fim: o ciclo grava `cancelled` (legado) e o efeito segue incerto.
    const fimDoHost = {
      hook_event_name: 'SubagentStop', session_id: trabalho.sessionId, transcript_path: trabalho.transcriptPath,
      agent_id: trabalho.agentId, agent_transcript_path: trabalho.agentTranscriptPath, last_assistant_message: 'Terminei.'
    }
    assert.equal((await adaptarFimSubagenteClaude(casa, fimDoHost)).result, 'cancelled')
    const gravada = await delegacaoNoCiclo(casa, trabalho.delegationId)
    assert.equal(gravada.state, 'cancelled')
    assert.equal(projetarDelegacao(gravada).projetado, 'cancelamento-incerto')
    assert.deepEqual(await despachar('x11-fr-com-efeito-incerto'), esperado)

    // O árbitro do hook, no ponto ocioso do PostToolUse, também não convida executor.
    await abrirTurnoAuditoria(casa, { session_id: 'x11-fr-arbitro', prompt: 'Siga com a fila.' })
    const arbitro = await contextoProximaAutomacaoClaude(casa, {
      sessionId: 'x11-fr-arbitro', hookEventName: 'PostToolUse', onlyIfIdle: true, entregaAposMontagem: true
    })
    assert.equal(arbitro.context, null)

    // Nada repetiu o efeito nem abriu execução: o job novo não foi pedido, nenhuma delegação nasceu,
    // o substituído segue terminal e o mesmo fim chegando de novo é tardio.
    const depois = (await lerAutomacaoFalhas(casa)).jobs
    const novoDepois = depois.find((item) => item.id === novo.id)
    assert.deepEqual({ state: novoDepois.state, dispatchState: novoDepois.dispatchState, delegationId: novoDepois.delegationId ?? null },
      { state: 'queued', dispatchState: 'not-requested', delegationId: null })
    assert.equal(depois.find((item) => item.id === trabalho.job.id).state, 'superseded')
    assert.deepEqual((await lerCicloOperacional(casa)).delegations.map((item) => item.id), delegacoesAntes)
    assert.equal((await adaptarFimSubagenteClaude(casa, { ...fimDoHost, last_assistant_message: 'De novo.' })).result, 'ignored-stale')
  } finally {
    await rm(casa)
  }
})

// EN5.6 (DOD-OP06): a leitura de volta do Omni, depois do término confirmado pelo host, leva o
// incerto a "cancelada" (sem efeito, com evidência) ou a "aguardando" (efeito achado, com motivo), e
// só então a vaga volta. Parar o subagente real pela porta segue fora: o pedido espera o fim dele.
test('cancelamento pelo host: a leitura de volta fecha o incerto e devolve a vaga', async () => {
  const aplicador = APLICACAO['cancelamento-pelo-host']
  assert.equal(aplicador.en, 'EN5.6')
  assert.ok(typeof aplicador.modulo === 'string' && typeof aplicador.exportacao === 'string',
    'EN5.6/X11: nenhum consumidor para o subagente real nem lê de volta o efeito do cancelamento')
  const contrato = JSON.parse(readFileSync(new URL('../contratos/fundacao/estados.json', import.meta.url), 'utf8'))
  assert.deepEqual(contrato.aplicacao['cancelamento-pelo-host'], { ...aplicador })
  const modulo = await import(new URL(`../${aplicador.modulo}`, import.meta.url))
  const decidir = modulo[aplicador.exportacao]
  assert.equal(typeof decidir, 'function')

  // Puro: só o incerto é lido de volta, só pelo Omni, sem efeito com evidência e efeito com motivo.
  const ler = (delegacao, ev) => {
    const { decisao, motivo, de, para, gravar } = decidir({ delegacao, evento: ev })
    return `${decisao}|${motivo}|${de}>${para}|${gravar}`
  }
  const semEfeito = { gatilho: 'readback-sem-efeito', origem: 'omni', evidencia: 'arvore e processos lidos' }
  const achado = { gatilho: 'bloqueio', origem: 'omni', motivo: 'arquivo alterado pelo executor' }
  assert.equal(ler(terminada(), semEfeito), 'aplicar|transicao-permitida|cancelamento-incerto>cancelada|no-effect')
  assert.equal(ler(terminada(), achado), 'aplicar|transicao-permitida|cancelamento-incerto>aguardando|effect-found')
  assert.equal(ler(terminada(), { ...semEfeito, evidencia: undefined }), 'recusar|falta-evidencia|cancelamento-incerto>null|null')
  assert.equal(ler(terminada(), { ...achado, motivo: undefined }), 'recusar|falta-motivo|cancelamento-incerto>null|null')
  assert.equal(ler(terminada(), { ...semEfeito, origem: 'executor' }), 'recusar|origem-nao-autorizada:readback-sem-efeito|cancelamento-incerto>null|null')
  assert.equal(ler(terminada(), { ...semEfeito, origem: 'host' }), 'recusar|origem-nao-autorizada:readback-sem-efeito|cancelamento-incerto>null|null')
  // O pedido ainda sem término do host não é lido de volta: o executor pode estar de pé.
  assert.equal(ler(comPedido(), semEfeito), 'recusar|transicao-nao-permitida|cancelamento-pedido>null|null')
  assert.equal(ler(vivo(), semEfeito), 'recusar|transicao-nao-permitida|em-execucao>null|null')
  assert.equal(ler(terminada(), { gatilho: 'relato', origem: 'omni' }), 'recusar|fora-do-contrato|cancelamento-incerto>null|null')
  const lida = (outcome) => ({ ...terminada(), cancellationReadback: { readAt: '2026-12-25T07:00:00.000Z', outcome, evidenceFingerprint: null, reasonFingerprint: null } })
  assert.equal(ler(lida('no-effect'), semEfeito), 'anotar|leitura-de-volta-ja-gravada|cancelada>null|null')
  assert.equal(ler(lida('effect-found'), semEfeito), 'anotar|leitura-de-volta-ja-gravada|aguardando>null|null')
  assert.deepEqual([lida('no-effect'), lida('effect-found')].map((item) => `${projetarDelegacao(item).projetado}|${projetarDelegacao(item).motivo}`),
    ['cancelada|leitura-de-volta:sem-efeito', 'aguardando|leitura-de-volta:efeito-achado'])
  assert.deepEqual(cancelamentosSemLeituraDeVolta({ delegations: [lida('no-effect'), lida('effect-found')] }), [])

  // Caminho real: job substituído com o executor de pé, término do host, vaga presa, leitura de volta.
  const { registrarLeituraDeVoltaCancelamento } = cicloOperacional
  assert.equal(typeof registrarLeituraDeVoltaCancelamento, 'function', 'EN5.6/X11: ninguém grava a leitura de volta')
  const casa = await mkdtemp(join(tmpdir(), 'omni-x11-readback-'))
  try {
    const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: 'permissao negada x11 readback' }
    for (const n of [1, 2, 3]) await registrarFalha(casa, { ...falha, evidenceId: `x11-rb-${n}` })
    const patternId = (await lerFalhas(casa)).patterns[0].id
    const trabalho = await iniciarJobReal(casa)
    await avaliarComDoisTestes(casa, patternId, trabalho.job, trabalho.sessionId)
    await registrarFalha(casa, { ...falha, evidenceId: 'x11-rb-4' })
    await sincronizarAutomacaoFalhas(casa)
    const despachar = async (sessionId) => {
      await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Siga com a fila.' })
      return prepararDespachoAutomaticoFalha(casa, { sessionId })
    }

    // Sem o término do host não há leitura de volta: o executor pode estar de pé.
    assert.equal((await registrarLeituraDeVoltaCancelamento(casa, trabalho.delegationId,
      { outcome: 'no-effect', evidence: 'cedo demais' })).result, 'transicao-nao-permitida')
    assert.equal((await adaptarFimSubagenteClaude(casa, {
      hook_event_name: 'SubagentStop', session_id: trabalho.sessionId, transcript_path: trabalho.transcriptPath,
      agent_id: trabalho.agentId, agent_transcript_path: trabalho.agentTranscriptPath, last_assistant_message: 'Terminei.'
    })).result, 'cancelled')
    assert.equal((await despachar('x11-rb-antes')).reason, 'cancellation-without-readback')

    // Sem evidência é recusado e nada muda; a vaga segue presa.
    assert.equal((await registrarLeituraDeVoltaCancelamento(casa, trabalho.delegationId, { outcome: 'no-effect' })).result,
      'falta-evidencia')
    assert.equal((await delegacaoNoCiclo(casa, trabalho.delegationId)).cancellationReadback, undefined)

    // A leitura de volta pelo comando do Omni (CLI real, casa temporária) fecha em "cancelada".
    const run = spawnSync(process.execPath, [
      fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url)),
      'delegacao-leitura-de-volta', trabalho.delegationId, 'sem-efeito', '--evidencia', 'arvore limpa e sem processo filho'
    ], { encoding: 'utf8', env: { ...process.env, OMNI_HOME: casa }, windowsHide: true })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(JSON.parse(run.stdout).result, 'cancelada')
    const fechada = await delegacaoNoCiclo(casa, trabalho.delegationId)
    assert.equal(fechada.state, 'cancelled', 'o ciclo legado não ganha transição')
    assert.equal(fechada.cancellationReadback.outcome, 'no-effect')
    assert.match(fechada.cancellationReadback.evidenceFingerprint, /^[a-f0-9]{64}$/)
    assert.deepEqual({ ...projetarDelegacao(fechada) }, { id: trabalho.delegationId, gravado: 'cancelled', projetado: 'cancelada', motivo: 'leitura-de-volta:sem-efeito' })
    assert.equal((await registrarLeituraDeVoltaCancelamento(casa, trabalho.delegationId,
      { outcome: 'effect-found', reason: 'tarde' })).result, 'duplicate')

    // A vaga volta: o job novo do mesmo padrão é despachado.
    const depois = await despachar('x11-rb-depois')
    assert.equal(depois.result, 'dispatch-required')
    assert.equal(depois.job.patternId, patternId)
    assert.notEqual(depois.request.delegationId, trabalho.delegationId)
  } finally {
    await rm(casa)
  }
})

// DOD-OP05: `delegacao-estado <id> cancelled` (porta neutra) sobre execução com executor provado
// gravava `cancelled` direto: terminal sem término do host, a leitura derivada dizia "cancelamento
// pedido" para sempre e a leitura de volta não tinha o que ler. Agora é o pedido do X11.
test('porta neutra: cancelled sobre execução com executor provado é pedido; o host confirma e a leitura de volta fecha', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x11-porta-'))
  try {
    await abrirTurnoAuditoria(casa, { session_id: 'x11-porta', prompt: 'Delegue a correção do componente.' })
    const preparada = await criarSolicitacaoDelegacao(casa, {
      sessionId: 'x11-porta', idempotencyKey: 'x11-porta-1', destinationCapability: 'executor-x11',
      brief: { objective: 'Corrigir o componente', scope: ['capacidade:executor-x11'], constraints: [], successCriteria: ['evidencia'] },
      effectClasses: ['execute'], risk: { reversibility: 'reversible', reach: 'local-isolated', data: 'project', mode: 'proceed' }
    })
    await registrarEntregaClaude(casa, preparada.request, { source: 'cli-json-output' })
    const id = preparada.delegation.id
    await receberEventoDelegacao(casa, {
      schemaVersion: 1, contract: CONTRATO_PORTA_DELEGACAO, messageType: 'event', eventId: 'x11-porta-inicio',
      delegationId: id, kind: 'started', occurredAt: '2026-12-25T06:00:00.000Z', executorRef: 'x11-porta-executor',
      summary: 'Inicio correlacionado', evidenceRefs: [{ kind: 'execution', ref: 'x11-porta-inicio' }]
    }, { startCorrelation: 'subagent-prompt-binding' })

    const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url))
    const cancelar = (evento) => {
      const run = spawnSync(process.execPath, [cli, 'delegacao-estado', id, 'cancelled', '--evento', evento, '--resumo', 'job substituido'],
        { encoding: 'utf8', env: { ...process.env, OMNI_HOME: casa }, windowsHide: true })
      assert.equal(run.status, 0, run.stderr)
      return JSON.parse(run.stdout)
    }
    const pedido = cancelar('x11-porta-cancelar-1')
    assert.equal(pedido.result, 'cancellation-requested')
    const pedida = await delegacaoNoCiclo(casa, id)
    assert.equal(pedida.state, 'running', 'a porta não diz que acabou: o executor provado segue de pé')
    assert.equal(typeof pedida.cancellationRequest?.requestedAt, 'string')
    assert.equal(projetarDelegacao(pedida).projetado, 'cancelamento-pedido')
    assert.deepEqual(cancelamentosSemLeituraDeVolta({ delegations: [pedida] }).map((item) => item.id), [id])
    // Pedir de novo vira anotação; nada muda.
    assert.equal(cancelar('x11-porta-cancelar-2').result, CANCELAMENTO_EM_DOIS_TEMPOS.motivoDaAnotacao)
    assert.deepEqual((await delegacaoNoCiclo(casa, id)).cancellationRequest, pedida.cancellationRequest)

    // O host confirma o término do executor provado e a leitura de volta do Omni fecha.
    assert.equal((await confirmarTerminacaoDelegacao(casa, id, { executorRef: 'x11-porta-executor', hostEvent: 'stop-x11-porta' })).result,
      'cancelled')
    assert.equal(projetarDelegacao(await delegacaoNoCiclo(casa, id)).projetado, 'cancelamento-incerto')
    assert.equal((await cicloOperacional.registrarLeituraDeVoltaCancelamento(casa, id,
      { outcome: 'effect-found', reason: 'arquivo alterado pelo executor' })).result, 'aguardando')
    const lida = await delegacaoNoCiclo(casa, id)
    assert.equal(projetarDelegacao(lida).projetado, 'aguardando')
    assert.deepEqual(cancelamentosSemLeituraDeVolta({ delegations: [lida] }), [])
  } finally {
    await rm(casa)
  }
})

// DOD-OP05, opção B (decisão do dono, 27/12): com início só pela CLI não há executor provado nem término
// do host que o confirme. O cancelled sobre running vira pedido mesmo assim (o store não diz que acabou),
// mas esse pedido não segura a vaga: prender a fila por um término que nunca chega seria o OP06 de novo.
test('porta neutra, opção B: cancelled sobre execução iniciada só pela CLI é pedido e não segura a vaga', async () => {
  const semCorrelacao = comPedido({ transitionHistory: vivo().transitionHistory.map((item) => item.to === 'running' ? { ...item, kind: 'explicit-transition' } : item) })
  assert.equal(projetarDelegacao(semCorrelacao).projetado, 'cancelamento-pedido')
  assert.deepEqual(cancelamentosSemLeituraDeVolta({ delegations: [semCorrelacao] }), [])
  assert.deepEqual(cancelamentosSemLeituraDeVolta({ delegations: [comPedido(), semCorrelacao] }).map((item) => item.id), [comPedido().id])

  const casa = await mkdtemp(join(tmpdir(), 'omni-x11-porta-cli-'))
  try {
    await abrirTurnoAuditoria(casa, { session_id: 'x11-porta-cli', prompt: 'Delegue a correção do componente.' })
    const preparada = await criarSolicitacaoDelegacao(casa, {
      sessionId: 'x11-porta-cli', idempotencyKey: 'x11-porta-cli-1', destinationCapability: 'executor-x11',
      brief: { objective: 'Corrigir o componente', scope: ['capacidade:executor-x11'], constraints: [], successCriteria: ['evidencia'] },
      effectClasses: ['execute'], risk: { reversibility: 'reversible', reach: 'local-isolated', data: 'project', mode: 'proceed' }
    })
    await registrarEntregaClaude(casa, preparada.request, { source: 'cli-json-output' })
    const id = preparada.delegation.id
    const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url))
    const executar = (...args) => {
      const run = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, OMNI_HOME: casa }, windowsHide: true })
      assert.equal(run.status, 0, run.stderr)
      return JSON.parse(run.stdout)
    }
    assert.equal(executar('delegacao-estado', id, 'running', '--executor', 'x11-cli-executor', '--evidencia', 'inicio-cli').delegation.state, 'running')
    const pedido = executar('delegacao-estado', id, 'cancelled', '--evento', 'x11-porta-cli-cancelar', '--resumo', 'job substituido')
    assert.equal(pedido.result, 'cancellation-requested', 'a porta gravou cancelled direto sobre o executor que pode estar de pé')
    const pedida = await delegacaoNoCiclo(casa, id)
    assert.equal(pedida.state, 'running')
    assert.equal(projetarDelegacao(pedida).projetado, 'cancelamento-pedido')
    assert.deepEqual(cancelamentosSemLeituraDeVolta(await lerCicloOperacional(casa)), [], 'pedido sem executor provado não segura a vaga')
  } finally {
    await rm(casa)
  }
})
