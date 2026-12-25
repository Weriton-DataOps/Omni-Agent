import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm as removerFixture } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  adaptarFimSubagenteClaude,
  adaptarInicioSubagenteClaude,
  contextoAutomacaoFalhasClaude,
  registrarAcaoSubagenteClaude
} from '../runtime/adaptador-claude-delegacao.mjs'
import {
  abrirTurnoAuditoria,
  registrarAcaoAuditoria,
  registrarDelegacaoAuditoria
} from '../runtime/auditoria-autocorrecao.mjs'
import {
  concluirAutomacaoFalha,
  lerAutomacaoFalhas,
  registrarRelatoAutomacaoFalha,
  sincronizarAutomacaoFalhas
} from '../runtime/automacao-falhas.mjs'
import { lerCicloOperacional, verificarEFecharDelegacaoFalha } from '../runtime/ciclo-operacional.mjs'
import {
  analisarPadraoFalha,
  avaliarPadraoFalha,
  lerFalhas,
  registrarFalha,
  testarCorrecaoFalha,
  vinculoVerificacaoFalha
} from '../runtime/falhas.mjs'
import { APLICACAO } from '../runtime/fundacao/estados.mjs'
import { CONTRATO_PORTA_DELEGACAO, receberEventoDelegacao } from '../runtime/porta-delegacao.mjs'
import { decidirRetornoDelegado } from '../runtime/retorno-delegado.mjs'
import { projetarDelegacao } from '../runtime/leitura-delegacoes.mjs'
import { abrirBanco } from '../runtime/casa/banco.mjs'
import { MIGRACOES_ACTIONS } from '../runtime/casa/esquemas.mjs'
import { importarActions } from '../runtime/actions/importar.mjs'
import { assumirExecucao, atualizarExecucao, criarExecucao } from '../runtime/actions/execucoes.mjs'
import {
  briefingDoContexto,
  gravarTranscritoSubagente,
  transcritoDaSessao,
  transcritoDoSubagente
} from './fixtures/transcrito-subagente.mjs'

// Suíte única do EN3.1 (r34 X1 a X3, X6, X9 a X11, X16, X18, Q1 a Q4, Q6, Q21, Q22 e RT5): o retorno
// delegado só fecha com a evidência do destino e da geração certa, nos três caminhos. Falhas: a
// conclusão do executor é degrau 1; a leitura do Omni verifica e encerra a delegação e só então o
// job conclui. Actions: de concluída não se sai por relato, entrega tardia ou disputa. Melhorias:
// o relato só acha o job pela delegação corrente. X3 com despacho pendente e X18 de ponta a ponta moram em
// inicio-delegacao-correlacao.test.mjs e automacao-falhas.test.mjs; aqui ficam as regras.

const rm = (path) => removerFixture(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
const sha = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex')
const instante = (base, segundos) => new Date(Date.parse(base) + segundos * 1_000).toISOString()

function eventos(raiz, sessionId, agentId) {
  const base = {
    session_id: sessionId,
    transcript_path: transcritoDaSessao(raiz, sessionId),
    agent_id: agentId,
    agent_type: 'general-purpose',
    cwd: raiz
  }
  return {
    base,
    inicio: { ...base, hook_event_name: 'SubagentStart' },
    ferramenta: (id, command = 'git status --short') => ({
      ...base,
      hook_event_name: 'PostToolUse',
      tool_use_id: id,
      tool_name: 'Bash',
      tool_input: { command }
    }),
    fim: (mensagem) => ({
      ...base,
      hook_event_name: 'SubagentStop',
      agent_transcript_path: transcritoDoSubagente(raiz, sessionId, agentId),
      last_assistant_message: mensagem
    })
  }
}

// Despacho de falha e executor real correlacionado pelo briefing (início na primeira ferramenta).
async function trabalhoDeFalha(casa, sufixo, inicio) {
  for (let indice = 1; indice <= 3; indice += 1) {
    await registrarFalha(casa, {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'tool-error',
      signature: `falha sintetica ${sufixo}`,
      evidenceId: `${sufixo}-run-${indice}`
    })
  }
  const sessionId = `sessao-${sufixo}`
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Continue o trabalho do turno atual.' }, { at: inicio })
  const context = await contextoAutomacaoFalhasClaude(casa, { sessionId, at: instante(inicio, 1) })
  assert.match(context ?? '', /failure-dispatch-briefing/u)
  const agentId = `executor-${sufixo}`
  await gravarTranscritoSubagente(casa, { sessionId, agentId, prompt: briefingDoContexto(context) })
  const ev = eventos(casa, sessionId, agentId)
  const primeira = await registrarAcaoSubagenteClaude(casa, ev.ferramenta(`${agentId}-leitura`), { at: instante(inicio, 5) })
  assert.equal(primeira.start.result, 'running')
  const job = (await lerAutomacaoFalhas(casa)).jobs[0]
  assert.equal(job.state, 'running')
  return { sessionId, agentId, ev, job, delegationId: job.delegationId }
}

// Análise, duas verificações reais do executor (PostToolUse dele, no livro da sessão) e eval.
async function provarCorrecao(casa, trabalho, inicio, { sessaoDaVerificacao = null } = {}) {
  const generation = trabalho.job.generationFingerprint
  const analysis = await analisarPadraoFalha(casa, trabalho.job.patternId, {
    generation,
    rootCause: 'o comando sintetico usava uma pasta sem permissao',
    hypothesis: 'a pasta temporaria permitida elimina a falha sintetica'
  })
  const binding = vinculoVerificacaoFalha(analysis.pattern, trabalho.job.id)
  const acoes = []
  for (let indice = 1; indice <= 2; indice += 1) {
    const comando = `node --test teste-sintetico.mjs # omni-failure-binding:${binding}`
    const at = instante(inicio, 60 * indice)
    let action
    if (sessaoDaVerificacao) {
      await abrirTurnoAuditoria(casa, { session_id: sessaoDaVerificacao, prompt: 'Verifique a correcao sintetica.' }, { at: instante(at, -1) })
      action = (await registrarAcaoAuditoria(casa, {
        hook_event_name: 'PostToolUse',
        session_id: sessaoDaVerificacao,
        tool_use_id: `${trabalho.agentId}-fora-${indice}`,
        tool_name: 'Bash',
        tool_input: { command: comando },
        cwd: casa
      }, { at })).action
    } else {
      const registrada = await registrarAcaoSubagenteClaude(casa, trabalho.ev.ferramenta(`${trabalho.agentId}-verificacao-${indice}`, comando), { at })
      assert.equal(registrada.delegationId, trabalho.delegationId)
      action = registrada.action
    }
    const fix = await testarCorrecaoFalha(casa, trabalho.job.patternId, {
      auditActionId: action.id,
      automationJobId: trabalho.job.id,
      criterion: 'processo sintetico termina com codigo zero',
      generation
    })
    assert.ok(['recorded', 'ready-for-eval'].includes(fix.result) || fix.pattern?.fixTests?.length > 0, fix.result)
    acoes.push(action.id)
  }
  assert.equal((await avaliarPadraoFalha(casa, trabalho.job.patternId, { generation })).result, 'passed')
  return acoes
}

// Relato gravado pela porta sem o fechamento do job: queda depois do relato ou hook de uma raiz que
// não fecha o retorno.
async function relatarSemFechar(casa, trabalho, at) {
  const audit = await registrarDelegacaoAuditoria(casa, trabalho.ev.fim('Relato antes da queda.'), 'reported', { at })
  await receberEventoDelegacao(casa, {
    schemaVersion: 1,
    contract: CONTRATO_PORTA_DELEGACAO,
    messageType: 'event',
    eventId: `claude-reported-queda-${trabalho.agentId}`,
    delegationId: trabalho.delegationId,
    kind: 'reported',
    occurredAt: at,
    executorRef: trabalho.agentId,
    summary: 'Relato sintetico antes da queda.',
    evidenceRefs: [{ kind: 'report', ref: `claude-agent-report:${trabalho.agentId}` }]
  }, { reportAudit: { actionId: audit.action.id, evidenceId: audit.evidence.id }, at })
}

async function delegacao(casa, id) {
  return (await lerCicloOperacional(casa)).delegations.find((item) => item.id === id)
}

const historico = (item) => item.transitionHistory.map((transicao) => `${transicao.to}:${transicao.kind}`)
const projecaoDe = (item) => { const { projetado, motivo } = projetarDelegacao(item); return `${projetado}|${motivo}` }

test('aplicador registrado no contrato de estados: retorno-delegado-por-geracao', async () => {
  const aplicador = APLICACAO['retorno-delegado-por-geracao']
  assert.deepEqual({ ...aplicador }, { en: 'EN3.1', modulo: 'runtime/retorno-delegado.mjs', exportacao: 'decidirRetornoDelegado' })
  const modulo = await import(new URL(`../${aplicador.modulo}`, import.meta.url))
  assert.equal(modulo[aplicador.exportacao], decidirRetornoDelegado)
  const contrato = JSON.parse(readFileSync(new URL('../contratos/fundacao/estados.json', import.meta.url), 'utf8'))
  assert.deepEqual(contrato.aplicacao['retorno-delegado-por-geracao'], { ...aplicador })
})

test('Q6, Q22 e X6 na regra: verificar e encerrar é do Omni; falta de prova é não verificado; contradição exige prova; geração antiga anota', () => {
  const relatada = { id: 'delegacao-corrente', state: 'reported' }
  const decidir = (delegacaoAtual, evento, corrente = 'delegacao-corrente', geracao = 2) =>
    decidirRetornoDelegado({ delegacao: delegacaoAtual, delegacaoCorrente: corrente, geracao, evento })
  assert.deepEqual({ ...decidir(relatada, { gatilho: 'verificacao', origem: 'omni', evidencia: 'audit-evidence-x' }) },
    { decisao: 'aplicar', motivo: 'transicao-permitida', para: 'verified' })
  assert.equal(decidir(relatada, { gatilho: 'verificacao', origem: 'executor', evidencia: 'audit-evidence-x' }).motivo, 'origem-nao-autorizada:verificacao')
  assert.equal(decidir(relatada, { gatilho: 'verificacao', origem: 'omni' }).motivo, 'falta-evidencia')
  assert.deepEqual({ ...decidir({ id: 'delegacao-corrente', state: 'verified' }, { gatilho: 'encerramento', origem: 'omni' }) },
    { decisao: 'aplicar', motivo: 'transicao-permitida', para: 'closed' })
  // Nota sozinha não conclui: de relatada não se vai direto a concluída.
  assert.equal(decidir(relatada, { gatilho: 'encerramento', origem: 'omni' }).motivo, 'transicao-nao-permitida')
  assert.deepEqual({ ...decidir(relatada, { gatilho: 'falta-de-prova', origem: 'omni', motivo: 'sem readback' }) },
    { decisao: 'aplicar', motivo: 'transicao-permitida', para: 'archived' })
  assert.deepEqual({ ...decidir(relatada, { gatilho: 'contradicao', origem: 'omni', evidencia: 'eval-reprovado' }) },
    { decisao: 'aplicar', motivo: 'transicao-permitida', para: 'failed' })
  assert.equal(decidir(relatada, { gatilho: 'contradicao', origem: 'omni' }).motivo, 'falta-evidencia')
  // Em execução, falta de prova não vira falha: aguarda a leitura de volta (X9).
  const emExecucao = { id: 'delegacao-corrente', state: 'running' }
  assert.equal(decidir(emExecucao, { gatilho: 'contradicao', origem: 'omni', evidencia: 'x' }).motivo, 'transicao-nao-permitida')
  assert.deepEqual({ ...decidir(emExecucao, { gatilho: 'bloqueio', origem: 'omni', motivo: 'lease vencido sem relato' }) },
    { decisao: 'aplicar', motivo: 'transicao-permitida', para: 'blocked' })
  // Q22: a delegação que não é a corrente do trabalho é geração antiga e só anota.
  assert.deepEqual({ ...decidir(relatada, { gatilho: 'verificacao', origem: 'omni', evidencia: 'x' }, 'delegacao-nova', 3) },
    { decisao: 'anotar', motivo: 'evento-de-geracao-antiga', para: null })
  assert.equal(decidir(relatada, { gatilho: 'verificacao', origem: 'omni', evidencia: 'x' }, null, 1).motivo, 'evento-de-geracao-antiga')
  // Terminal não regride.
  assert.equal(decidir({ id: 'delegacao-corrente', state: 'closed' }, { gatilho: 'relato', origem: 'executor' }).motivo, 'terminal-nao-regride')
})

test('X1: executor pede a conclusão, relata e o Omni verifica: relatada, verificada, encerrada; job concluído depois', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x1-'))
  try {
    const inicio = '2099-06-01T10:00:00.000Z'
    const trabalho = await trabalhoDeFalha(casa, 'x1', inicio)
    const acoes = await provarCorrecao(casa, trabalho, inicio)
    const pedido = await concluirAutomacaoFalha(casa, trabalho.job.id, 'evidencia-sintetica-x1', { at: instante(inicio, 200) })
    assert.deepEqual([pedido.result, pedido.delegation, pedido.job.state], ['completion-requested', 'awaiting-report', 'running'])
    assert.equal((await delegacao(casa, trabalho.delegationId)).state, 'running')

    const fim = await adaptarFimSubagenteClaude(casa, trabalho.ev.fim('Correcao validada duas vezes.'), { at: instante(inicio, 210) })
    assert.equal(fim.result, 'reported')
    assert.equal(fim.automation.result, 'completed')
    const fechada = await delegacao(casa, trabalho.delegationId)
    assert.deepEqual(historico(fechada).slice(-4), [
      'running:correlated-start',
      'reported:explicit-transition',
      'verified:audit-verified-transition',
      'closed:explicit-transition'
    ])
    assert.equal(fechada.finalOutcome, 'verified')
    assert.equal(fechada.verificationAuditActionId, acoes.at(-1))
    // Costura com a leitura derivada (EN3.2): o fechamento verificado lê como concluída.
    assert.equal(projetarDelegacao(fechada).projetado, 'concluida')
    // Vínculo preservado: a delegação encerrada continua apontando o executor real.
    assert.equal(fechada.agentFingerprint, sha(trabalho.agentId))
    const job = (await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === trabalho.job.id)
    assert.equal(job.state, 'completed')
    assert.equal(job.evidenceFingerprint, sha('evidencia-sintetica-x1'))
    assert.ok(Date.parse(job.updatedAt) >= Date.parse(fechada.updatedAt))
  } finally {
    await rm(casa)
  }
})

test('X2: relato antes da conclusão: o pedido de conclusão depois fecha igual ao X1', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x2-'))
  try {
    const inicio = '2099-06-02T10:00:00.000Z'
    const trabalho = await trabalhoDeFalha(casa, 'x2', inicio)
    await provarCorrecao(casa, trabalho, inicio)
    const fim = await adaptarFimSubagenteClaude(casa, trabalho.ev.fim('Validei e terminei.'), { at: instante(inicio, 200) })
    assert.deepEqual([fim.result, fim.automation.result], ['reported', 'awaiting-completion'])
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].state, 'running')
    // Sem o pedido de conclusão do executor (degrau 1), a sincronização não fecha nada.
    await sincronizarAutomacaoFalhas(casa, { at: instante(inicio, 205) })
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].state, 'running')
    assert.equal((await delegacao(casa, trabalho.delegationId)).state, 'reported')
    const concluido = await concluirAutomacaoFalha(casa, trabalho.job.id, 'evidencia-sintetica-x2', { at: instante(inicio, 210) })
    assert.deepEqual([concluido.result, concluido.delegation, concluido.job.state], ['completed', 'closed', 'completed'])
    assert.deepEqual(historico(await delegacao(casa, trabalho.delegationId)).slice(-3).map((item) => item.split(':')[0]),
      ['reported', 'verified', 'closed'])
  } finally {
    await rm(casa)
  }
})

test('X6 e Q6: sem verificação da geração no livro da sessão o retorno fica não verificado, nunca concluído nem falhou', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x6-'))
  try {
    const inicio = '2099-06-03T10:00:00.000Z'
    const trabalho = await trabalhoDeFalha(casa, 'x6', inicio)
    // As verificações existem, mas fora do livro da sessão do executor: não são prova do destino.
    await provarCorrecao(casa, trabalho, inicio, { sessaoDaVerificacao: 'outra-sessao-x6' })
    await adaptarFimSubagenteClaude(casa, trabalho.ev.fim('Terminei.'), { at: instante(inicio, 200) })
    const pedido = await concluirAutomacaoFalha(casa, trabalho.job.id, 'evidencia-sintetica-x6', { at: instante(inicio, 210) })
    assert.deepEqual([pedido.result, pedido.delegation, pedido.job.state], ['completion-requested', 'unverified', 'running'])
    assert.equal((await delegacao(casa, trabalho.delegationId)).state, 'reported')
    // Fim do lease (60 min): a delegação fica não verificado; o job volta e a avaliação já
    // comprovada o encerra fora deste despacho.
    const depois = await sincronizarAutomacaoFalhas(casa, { at: instante(inicio, 5 + 3_601) })
    const sem = await delegacao(casa, trabalho.delegationId)
    assert.equal(sem.state, 'archived')
    assert.equal(sem.finalOutcome, 'historical-unverifiable')
    assert.equal(projetarDelegacao(sem).projetado, 'nao-verificado')
    assert.equal(sem.verificationAuditActionId, null)
    assert.equal(depois.jobs.find((item) => item.id === trabalho.job.id).state, 'completed')
    assert.equal((await lerCicloOperacional(casa)).delegations.filter((item) => item.state === 'closed' || item.state === 'failed').length, 0)
  } finally {
    await rm(casa)
  }
})

test('X9, X10 e Q22: executor some sem relato: aguarda a leitura de volta; relato tardio e geração antiga só anotam', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x9-'))
  try {
    const inicio = '2099-06-04T10:00:00.000Z'
    const trabalho = await trabalhoDeFalha(casa, 'x9', inicio)
    const vencido = await sincronizarAutomacaoFalhas(casa, { at: instante(inicio, 5 + 3_601) })
    const job = vencido.jobs.find((item) => item.id === trabalho.job.id)
    assert.deepEqual([job.state, job.reasonClass, job.delegationId], ['queued', 'lease-expired', null])
    const aguardando = await delegacao(casa, trabalho.delegationId)
    assert.equal(aguardando.state, 'blocked')
    assert.equal(aguardando.finalOutcome, null)
    // Início correlacionado: a leitura derivada mostra aguardando, não não verificado.
    assert.equal(projecaoDe(aguardando), 'aguardando|estado-gravado')

    // O executor antigo volta e relata depois do lease: anotação, sem relato nem efeito no job.
    const tardio = await adaptarFimSubagenteClaude(casa, trabalho.ev.fim('Terminei atrasado.'), { at: instante(inicio, 3_700) })
      .catch((error) => ({ result: `erro: ${error.message}` }))
    assert.equal(tardio.result, 'ignored-stale')
    assert.equal((await delegacao(casa, trabalho.delegationId)).reportAuditActionId, null)
    assert.deepEqual(await registrarRelatoAutomacaoFalha(casa, { delegationId: trabalho.delegationId }, { at: instante(inicio, 3_701) }),
      { result: 'ignored', job: null })
    const aindaNaFila = (await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === trabalho.job.id)
    assert.equal(aindaNaFila.state, 'queued')
    assert.equal(aindaNaFila.attempts, 1)
  } finally {
    await rm(casa)
  }
})

test('X16: queda entre a delegação encerrada e a gravação do job retoma sem repetir verificação', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x16-'))
  try {
    const inicio = '2099-06-05T10:00:00.000Z'
    const trabalho = await trabalhoDeFalha(casa, 'x16', inicio)
    const acoes = await provarCorrecao(casa, trabalho, inicio)
    assert.equal((await concluirAutomacaoFalha(casa, trabalho.job.id, 'evidencia-sintetica-x16', { at: instante(inicio, 200) })).result,
      'completion-requested')
    // O relato chega e o ciclo encerra a delegação; o processo cai antes de gravar o job.
    await relatarSemFechar(casa, trabalho, instante(inicio, 210))
    const inicioDaGeracao = [...(await delegacao(casa, trabalho.delegationId)).transitionHistory].reverse()
      .find((item) => item.to === 'running').recordedAt
    const fixTest = (await lerFalhas(casa)).patterns[0].fixTests.find((item) => item.auditActionId === acoes.at(-1))
    // Geração certa: verificação gravada antes do início da delegação não prova o retorno dela.
    assert.equal((await verificarEFecharDelegacaoFalha(casa, trabalho.delegationId, {
      verificationActionId: fixTest.auditActionId,
      verificationEvidenceId: fixTest.auditEvidenceId,
      notBefore: instante(inicio, 10_000)
    }, { at: instante(inicio, 211) })).result, 'unverified')
    assert.equal((await delegacao(casa, trabalho.delegationId)).state, 'reported')
    assert.equal((await verificarEFecharDelegacaoFalha(casa, trabalho.delegationId, {
      verificationActionId: fixTest.auditActionId,
      verificationEvidenceId: fixTest.auditEvidenceId,
      notBefore: inicioDaGeracao
    }, { at: instante(inicio, 211) })).result, 'closed')
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].state, 'running')

    const retomada = await sincronizarAutomacaoFalhas(casa, { at: instante(inicio, 300) })
    assert.equal(retomada.jobs.find((item) => item.id === trabalho.job.id).state, 'completed')
    await sincronizarAutomacaoFalhas(casa, { at: instante(inicio, 301) })
    const fechada = await delegacao(casa, trabalho.delegationId)
    assert.equal(fechada.transitionHistory.filter((item) => item.to === 'verified').length, 1)
    assert.equal(fechada.transitionHistory.filter((item) => item.to === 'closed').length, 1)
  } finally {
    await rm(casa)
  }
})

test('X16 e X9: relato gravado sem o fechamento (queda ou raiz que não fecha): a leitura de volta vem antes do retry e fecha uma vez', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x16b-'))
  try {
    const inicio = '2099-06-07T10:00:00.000Z'
    const trabalho = await trabalhoDeFalha(casa, 'x16b', inicio)
    const acoes = await provarCorrecao(casa, trabalho, inicio)
    assert.equal((await concluirAutomacaoFalha(casa, trabalho.job.id, 'evidencia-sintetica-x16b', { at: instante(inicio, 200) })).result,
      'completion-requested')
    await relatarSemFechar(casa, trabalho, instante(inicio, 210))
    assert.equal((await delegacao(casa, trabalho.delegationId)).state, 'reported')
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].state, 'running')
    // Fim do lease: o livro da sessão é lido antes de recolocar o trabalho na fila.
    const lida = await sincronizarAutomacaoFalhas(casa, { at: instante(inicio, 5 + 3_601) })
    const job = lida.jobs.find((item) => item.id === trabalho.job.id)
    assert.deepEqual([job.state, job.attempts, job.evidenceFingerprint], ['completed', 1, sha('evidencia-sintetica-x16b')])
    const fechada = await delegacao(casa, trabalho.delegationId)
    assert.deepEqual([fechada.state, fechada.finalOutcome, fechada.verificationAuditActionId], ['closed', 'verified', acoes.at(-1)])
    await sincronizarAutomacaoFalhas(casa, { at: instante(inicio, 3_700) })
    assert.equal((await delegacao(casa, trabalho.delegationId)).transitionHistory.filter((item) => item.to === 'verified').length, 1)
  } finally {
    await rm(casa)
  }
})

test('X3: com o trabalho em execução, subagente alheio não inicia, não relata nem conclui a delegação', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-x3-'))
  try {
    const inicio = '2099-06-06T10:00:00.000Z'
    const trabalho = await trabalhoDeFalha(casa, 'x3', inicio)
    await provarCorrecao(casa, trabalho, inicio)
    const alheio = eventos(casa, trabalho.sessionId, 'subagente-alheio-x3')
    assert.equal((await adaptarInicioSubagenteClaude(casa, alheio.inicio, { at: instante(inicio, 150) })).result, 'uncorrelated')
    await gravarTranscritoSubagente(casa, { sessionId: trabalho.sessionId, agentId: 'subagente-alheio-x3', prompt: 'Resuma os testes do projeto.' })
    assert.equal((await adaptarFimSubagenteClaude(casa, alheio.fim('Tudo concluido.'), { at: instante(inicio, 160) })).result, 'uncorrelated')
    const corrente = await delegacao(casa, trabalho.delegationId)
    assert.equal(corrente.state, 'running')
    assert.equal(projecaoDe(corrente), 'em-execucao|estado-gravado')
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].state, 'running')
  } finally {
    await rm(casa)
  }
})

function comActions(uso) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-en31-actions-'))
  const raiz = join(pasta, 'Actions')
  let db
  try {
    mkdirSync(join(raiz, 'pontos'), { recursive: true })
    writeFileSync(join(raiz, 'projetos.md'), '# Projetos\n\n## Omni\n**Pasta:** —\n**Fase:** construção\n**Plano de origem:** —\n**Ideias ligadas:** —\n**Entregas:**\n- [ ] base — 30/12/2026\n')
    const agora = new Date(2026, 11, 20, 9, 0).getTime()
    db = abrirBanco(join(pasta, 'actions.db'), MIGRACOES_ACTIONS)
    importarActions(db, { raiz, agora, maquina: 'teste' })
    const op = (ator, minutos = 0) => ({ ator, raiz, agora: agora + minutos * 60_000, maquina: 'teste' })
    return uso({ db, op })
  } finally {
    db?.close()
    rmSync(pasta, { recursive: true, force: true })
  }
}

function emVoo(db, op) {
  const ex = criarExecucao(db, op('ponte'), { projeto: 'Omni', titulo: 'Demanda sintetica', instrucao: 'arruma o exemplo sintetico' })
  return assumirExecucao(db, op('visita', 1), ex.id, 'sessao-sintetica')
}

test('Q1, Q2 e Q3: depois de concluída, entrega tardia, falha tardia e falta de sessão viram anotação', () => {
  comActions(({ db, op }) => {
    const ex = emVoo(db, op)
    const concluida = atualizarExecucao(db, op('visita', 2), ex.id, { estado: 'concluida', nota: 'feito e verificado' })
    assert.equal(concluida.estado, 'concluida')
    const eventosAntes = concluida.eventos.length
    for (const [minuto, estado] of [[3, 'enviada'], [4, 'falhou'], [5, 'sem sessão'], [6, 'na fila'], [7, 'andando']]) {
      const depois = atualizarExecucao(db, op('visita', minuto), ex.id, { estado, nota: `tardio ${estado}` })
      assert.equal(depois.estado, 'concluida', estado)
      const ultimo = depois.eventos.at(-1)
      assert.deepEqual([ultimo.anotacao, ultimo.motivo, ultimo.estado], [true, 'terminal-nao-regride', 'concluida'], estado)
      assert.equal(depois.esperandoSessao, undefined)
    }
    const final = atualizarExecucao(db, op('ponte', 8), ex.id, { estado: 'bloqueada' })
    assert.equal(final.estado, 'concluida')
    assert.equal(final.eventos.length, eventosAntes + 6)
  })
})

test('Q4: de concluída não sai por relato; reenvio pela tela abre a geração seguinte', () => {
  comActions(({ db, op }) => {
    const ex = emVoo(db, op)
    atualizarExecucao(db, op('visita', 2), ex.id, { estado: 'falhou', nota: 'a sessao relatou falha' })
    const naoReabre = atualizarExecucao(db, op('visita', 3), ex.id, { estado: 'na fila' })
    assert.equal(naoReabre.estado, 'falhou')
    assert.equal(naoReabre.geracao ?? 1, 1)
    const reaberta = atualizarExecucao(db, op('tela', 4), ex.id, { estado: 'na fila', nota: 'reenviada pela tela' })
    assert.equal(reaberta.estado, 'na fila')
    assert.equal(reaberta.geracao, 2)
  })
})

test('Q21: conclusão e registro de entrega da mesma geração em qualquer ordem: vence a conclusão, a outra anota', () => {
  for (const ordem of [['enviada', 'concluida'], ['concluida', 'enviada']]) {
    comActions(({ db, op }) => {
      const ex = emVoo(db, op)
      let ultimo
      for (const [indice, estado] of ordem.entries()) ultimo = atualizarExecucao(db, op('visita', 2 + indice), ex.id, { estado })
      assert.equal(ultimo.estado, 'concluida', ordem.join('>'))
      const anotacoes = ultimo.eventos.filter((item) => item.anotacao)
      assert.equal(anotacoes.length, ordem[0] === 'concluida' ? 1 : 0, ordem.join('>'))
    })
  }
})

test('Q22 e RT5 no Actions: relato de geração antiga anota; reinício da ponte com a demanda já entregue não duplica', () => {
  comActions(({ db, op }) => {
    const ex = emVoo(db, op)
    atualizarExecucao(db, op('visita', 2), ex.id, { estado: 'concluida' })
    const reaberta = atualizarExecucao(db, op('tela', 3), ex.id, { estado: 'na fila' })
    assert.equal(reaberta.geracao, 2)
    const antigo = atualizarExecucao(db, op('visita', 4), ex.id, { estado: 'concluida', geracao: 1 })
    assert.equal(antigo.estado, 'na fila')
    assert.equal(antigo.eventos.at(-1).motivo, 'evento-de-geracao-antiga')
    const entregue = assumirExecucao(db, op('visita', 5), ex.id, 'sessao-sintetica')
    assert.equal(entregue.estado, 'enviada')
    // A ponte reinicia e tenta entregar de novo pelo mesmo ID: recusa, sem segunda entrega.
    assert.throws(() => assumirExecucao(db, op('visita', 6), ex.id, 'sessao-sintetica'), /não está na fila/u)
    const atual = atualizarExecucao(db, op('visita', 7), ex.id, { estado: 'andando' })
    assert.equal(atual.eventos.filter((item) => /^assumida por /u.test(item.nota ?? '')).length, 2)
  })
})
