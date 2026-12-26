import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm as removerFixture, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  adaptarFimSubagenteClaude,
  adaptarInicioSubagenteClaude,
  caminhoDoTranscritoDoSubagente,
  contextoAutomacaoFalhasClaude,
  contextoProximaAutomacaoClaude,
  registrarAcaoSubagenteClaude
} from '../runtime/adaptador-claude-delegacao.mjs'
import { abrirTurnoAuditoria, lerAuditoriaAutocorrecao } from '../runtime/auditoria-autocorrecao.mjs'
import {
  caminhoDaAutomacaoFalhas,
  confirmarInicioAutomacaoFalha,
  lerAutomacaoFalhas,
  sincronizarAutomacaoFalhas
} from '../runtime/automacao-falhas.mjs'
import {
  caminhoDaAutomacaoMelhorias,
  lerAutomacaoMelhorias,
  sincronizarAutomacaoMelhorias
} from '../runtime/automacao-melhorias.mjs'
import {
  atualizarDelegacao,
  lerCicloOperacional,
  observarEvento,
  proporMelhoriaOperacional
} from '../runtime/ciclo-operacional.mjs'
import { configurarRepositorioCanonico, materializarMelhoriaConfigurada } from '../runtime/evolucao.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { CONTRATO_PORTA_DELEGACAO, receberEventoDelegacao } from '../runtime/porta-delegacao.mjs'
import {
  briefingDoContexto,
  gravarTranscritoSubagente,
  transcritoDaSessao,
  transcritoDoSubagente
} from './fixtures/transcrito-subagente.mjs'

// Início de delegação só com correlação positiva vinda do destino (EN3.1, achado de uso real
// de 25/12): o SubagentStart sem delegation_id amarrava qualquer subagente da sessão ao único
// despacho pendente (running, attempts, lease, executor e o teto do EN1.1 zerado). Agora o
// executor prova que recebeu o briefing: o bloco canônico (linha de vínculo, abertura do
// briefing e, na falha, `Trabalho: <job>`) no próprio prompt, lido do transcrito dele. Sem essa
// prova nada muda no job nem na delegação.

const rm = (path) => removerFixture(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
const sha = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex')
const ERRO_SEM_CODIGO = /adaptador-claude-delegacao-inicio: [A-Za-z]*Error(?!\/OMNI_)/u

async function candidatoFalha(casa, sufixo) {
  for (let indice = 1; indice <= 3; indice += 1) {
    await registrarFalha(casa, {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'tool-error',
      signature: `falha sintetica ${sufixo}`,
      evidenceId: `${sufixo}-run-${indice}`
    })
  }
}

// Despacho de falha entregue na sessão, como o turno de automação faz.
async function despachoFalha(casa, sessionId, at) {
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Continue o trabalho do turno atual.' }, { at })
  const context = await contextoAutomacaoFalhasClaude(casa, { sessionId, at })
  assert.match(context ?? '', /failure-dispatch-required/u)
  return { context, job: (await lerAutomacaoFalhas(casa)).jobs[0] }
}

function eventos(raiz, sessionId, agentId) {
  const base = {
    session_id: sessionId,
    transcript_path: transcritoDaSessao(raiz, sessionId),
    agent_id: agentId,
    agent_type: 'general-purpose',
    cwd: raiz
  }
  return {
    inicio: { ...base, hook_event_name: 'SubagentStart' },
    ferramenta: (numero) => ({
      ...base,
      hook_event_name: 'PostToolUse',
      tool_use_id: `${agentId}-ferramenta-${numero}`,
      tool_name: 'Read',
      tool_input: { file_path: join(raiz, 'leia-me-sintetico.txt') },
      tool_response: { ok: true }
    }),
    fim: (mensagem) => ({
      ...base,
      hook_event_name: 'SubagentStop',
      agent_transcript_path: transcritoDoSubagente(raiz, sessionId, agentId),
      last_assistant_message: mensagem
    })
  }
}

async function delegacao(casa, id) {
  return (await lerCicloOperacional(casa)).delegations.find((item) => item.id === id) ?? null
}

async function acoesDoExecutor(casa, agentId, toolUseIds = []) {
  const alvos = new Set([sha(`agent:${agentId}`), ...toolUseIds.map(sha)])
  const store = await lerAuditoriaAutocorrecao(casa)
  return store.turns.flatMap((turn) => turn.actions ?? []).filter((action) => alvos.has(action.toolUseFingerprint))
}

function assertJobIntacto(depois, antes) {
  assert.equal(depois.state, 'queued')
  assert.equal(depois.dispatchState, 'requested')
  assert.equal(depois.attempts, antes.attempts)
  assert.equal(depois.leaseUntil, null)
  assert.equal(depois.startedAt, null)
  assert.equal(depois.executorFingerprint, null)
  assert.equal(depois.unstartedDispatchGenerations, antes.unstartedDispatchGenerations)
  assert.equal(depois.dispatchGeneration, antes.dispatchGeneration)
  assert.equal(depois.delegationId, antes.delegationId)
}

function git(repo, args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

async function despachoMelhoria(casa, repo, sessionId) {
  await mkdir(join(repo, 'runtime'), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 1\n', 'utf8')
  for (const args of [
    ['init'],
    ['config', 'user.email', 'omni-tests@example.invalid'],
    ['config', 'user.name', 'Omni Tests'],
    ['config', 'core.autocrlf', 'false'],
    ['add', '.'],
    ['commit', '-m', 'fixture baseline']
  ]) git(repo, args)
  await configurarRepositorioCanonico(casa, repo)
  const input = {
    category: 'runtime-self-correction',
    destination: 'runtime-fix',
    statement: 'Evitar repetir uma estrategia que ja falhou no runtime.'
  }
  await proporMelhoriaOperacional(casa, input, { at: '2026-08-29T10:00:00.000Z' })
  const ready = await proporMelhoriaOperacional(casa, input, { at: '2026-08-29T10:01:00.000Z' })
  assert.equal((await materializarMelhoriaConfigurada(casa, ready.candidate.id)).result, 'implementation-required')
  const arbitragem = await contextoProximaAutomacaoClaude(casa, { sessionId })
  assert.equal(arbitragem.kind, 'improvement')
  const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
  assert.equal(job.state, 'dispatch-required')
  return { context: arbitragem.context, job }
}

test('o caminho do transcrito do subagente vem do host e recusa ids fora do formato', () => {
  const raiz = join(tmpdir(), 'omni-caminho-sintetico')
  const mae = transcritoDaSessao(raiz, 'sessao-a')
  assert.equal(
    caminhoDoTranscritoDoSubagente({ session_id: 'sessao-a', agent_id: 'agente-1', transcript_path: mae }),
    join(raiz, 'projeto-claude', 'sessao-a', 'subagents', 'agent-agente-1.jsonl')
  )
  const direto = transcritoDoSubagente(raiz, 'sessao-a', 'agente-1')
  assert.equal(caminhoDoTranscritoDoSubagente({ session_id: 'sessao-a', agent_id: 'agente-1', agent_transcript_path: direto }), direto)
  // Transcrito de outra sessão, id com separador de caminho ou caminho relativo: sem prova.
  assert.equal(caminhoDoTranscritoDoSubagente({ session_id: 'sessao-a', agent_id: 'agente-1', transcript_path: transcritoDaSessao(raiz, 'sessao-b') }), null)
  assert.equal(caminhoDoTranscritoDoSubagente({ session_id: 'sessao-a', agent_id: '..\\fora', transcript_path: mae }), null)
  assert.equal(caminhoDoTranscritoDoSubagente({ session_id: 'sessao-a', agent_id: 'agente-1', transcript_path: 'sessao-a.jsonl' }), null)
})

test('(a) despacho de falha pendente e subagente sem o briefing: nada muda no job nem na delegação', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-alheio-'))
  try {
    await candidatoFalha(casa, 'alheio')
    const sessionId = 'sessao-com-despacho'
    const { context, job } = await despachoFalha(casa, sessionId, '2099-03-01T10:00:00.000Z')
    // Formato fixo da linha de vínculo, primeira linha do bloco do briefing.
    assert.match(context, new RegExp(`<failure-dispatch-briefing>\\n\\[omni-vinculo\\] ${job.delegationId}\\n`, 'u'))
    const storeAntes = await readFile(caminhoDaAutomacaoFalhas(casa), 'utf8')
    const delegacaoAntes = JSON.stringify(await delegacao(casa, job.delegationId))
    const alheio = eventos(casa, sessionId, 'subagente-alheio')

    // O host dispara o SubagentStart antes de criar o transcrito do subagente.
    const inicio = await adaptarInicioSubagenteClaude(casa, alheio.inicio, { at: '2099-03-01T10:00:05.000Z' })
    assert.equal(inicio.result, 'start-deferred')
    assert.equal(inicio.automation, null)

    // O transcrito aparece: outro pedido, que até cita o trabalho, mas sem o vínculo.
    await gravarTranscritoSubagente(casa, {
      sessionId,
      agentId: 'subagente-alheio',
      prompt: `Resuma o andamento do ${job.id} sem executar nada.`
    })
    const acao = await registrarAcaoSubagenteClaude(casa, alheio.ferramenta(1), { at: '2099-03-01T10:00:06.000Z' })
    assert.deepEqual([acao.result, acao.action, acao.delegationId], ['uncorrelated', null, null])
    const fim = await adaptarFimSubagenteClaude(casa, alheio.fim('Resumo entregue.'), { at: '2099-03-01T10:00:07.000Z' })
    assert.deepEqual([fim.result, fim.delegation], ['uncorrelated', null])
    // Início repetido com o transcrito já no disco também não amarra.
    const tardio = await adaptarInicioSubagenteClaude(casa, alheio.inicio, { at: '2099-03-01T10:00:08.000Z' })
    assert.equal(tardio.result, 'uncorrelated')

    assert.equal(await readFile(caminhoDaAutomacaoFalhas(casa), 'utf8'), storeAntes, 'o store de falhas mudou sem correlação')
    assertJobIntacto((await lerAutomacaoFalhas(casa)).jobs[0], job)
    assert.equal(JSON.stringify(await delegacao(casa, job.delegationId)), delegacaoAntes, 'a delegação mudou sem correlação')
    assert.deepEqual(await acoesDoExecutor(casa, 'subagente-alheio', ['subagente-alheio-ferramenta-1']), [])
  } finally {
    await rm(casa)
  }
})

test('(a) linha de vínculo sem o id do trabalho, ou de outra delegação, não é correlação', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-vinculo-parcial-'))
  try {
    await candidatoFalha(casa, 'parcial')
    const sessionId = 'sessao-vinculo-parcial'
    const { context, job } = await despachoFalha(casa, sessionId, '2099-03-02T10:00:00.000Z')
    const casos = [
      { agentId: 'so-vinculo', prompt: `[omni-vinculo] ${job.delegationId}\nInvestigue por que esta delegação existe.` },
      { agentId: 'vinculo-alheio', prompt: `[omni-vinculo] delegation-00000000-0000-4000-8000-000000000000\nTrabalho: ${job.id}` },
      { agentId: 'ids-sem-etiqueta', prompt: `${job.delegationId}\nTrabalho: ${job.id}` },
      // O arquivo é do agente, mas o conteúdo é de outro: o briefing inteiro não prova nada e
      // conta como prova ainda não disponível (nada é gravado).
      { agentId: 'transcrito-trocado', agenteDoConteudo: 'outro-agente', prompt: briefingDoContexto(context), noInicio: 'start-deferred' }
    ]
    for (const caso of casos) {
      await gravarTranscritoSubagente(casa, { sessionId, agentId: caso.agentId, prompt: caso.prompt, agenteDoConteudo: caso.agenteDoConteudo })
      const evento = eventos(casa, sessionId, caso.agentId)
      const inicio = await adaptarInicioSubagenteClaude(casa, evento.inicio, { at: '2099-03-02T10:00:05.000Z' })
      assert.equal(inicio.result, caso.noInicio ?? 'uncorrelated', caso.agentId)
      const acao = await registrarAcaoSubagenteClaude(casa, evento.ferramenta(1), { at: '2099-03-02T10:00:06.000Z' })
      assert.equal(acao.result, 'uncorrelated', caso.agentId)
    }
    assertJobIntacto((await lerAutomacaoFalhas(casa)).jobs[0], job)
    assert.equal((await delegacao(casa, job.delegationId)).agentFingerprint, null)
  } finally {
    await rm(casa)
  }
})

// Borda da revisão de 25/12 (PR #41): quem só cita a etiqueta e os ids numa frase, numa lista ou
// em linhas soltas não recebeu o briefing. O vínculo vale só no bloco canônico que o adaptador
// entrega: a linha `[omni-vinculo] <delegação>` sozinha, a abertura fixa do briefing logo abaixo
// e, no briefing de falha, a linha própria `Trabalho: <job>` em seguida.
test('(a) citação do vínculo e dos ids fora do bloco canônico não inicia: frase, crase, lista, linhas soltas, citação e outra sessão', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-citacao-'))
  try {
    await candidatoFalha(casa, 'citacao')
    const sessionId = 'sessao-citacao'
    const { context, job } = await despachoFalha(casa, sessionId, '2099-03-09T10:00:00.000Z')
    const vinculo = `[omni-vinculo] ${job.delegationId}`
    const bloco = briefingDoContexto(context)
    // O bloco canônico que o host entrega ao executor real.
    assert.ok(bloco.startsWith(`${vinculo}\nVocê é o executor temporário de validação de falhas do Omni. `))
    assert.ok(bloco.includes(`\n\nTrabalho: ${job.id}\n`))
    const storeAntes = await readFile(caminhoDaAutomacaoFalhas(casa), 'utf8')
    const abertura = bloco.split('\n')[1]
    const recuado = (texto) => texto.split('\n').map((linha) => (linha ? `    ${linha}` : linha)).join('\n')
    const casos = [
      { agentId: 'auditor-frase', prompt: `Audite o despacho: a linha ${vinculo} apareceu no turno e o trabalho ${job.id} não iniciou. Não execute nada.` },
      { agentId: 'auditor-crase', prompt: `Por que \`${vinculo}\` não confirmou o início do \`${job.id}\`? Só leia os stores.` },
      { agentId: 'auditor-lista', prompt: `Itens citados no relatório de ontem:\n- ${vinculo}\n- Trabalho: ${job.id}\nConfira se batem com o store.` },
      { agentId: 'auditor-linhas-soltas', prompt: `${vinculo}\nTrabalho: ${job.id}\nInvestigue o atraso do início sem executar o briefing.` },
      { agentId: 'auditor-citacao', prompt: `Trecho do turno, só para análise:\n> ${vinculo}\n> ${abertura}\n>\n> Trabalho: ${job.id}` },
      // Cada peça do bloco é exigida: a abertura logo abaixo do vínculo, o Trabalho deste
      // despacho, a linha de vínculo inteira e sem recuo (bloco de código no markdown).
      { agentId: 'auditor-vinculo-e-trabalho', prompt: `${vinculo}\nAudite este despacho sem executar nada.\nTrabalho: ${job.id}` },
      { agentId: 'auditor-trabalho-alheio', prompt: `${vinculo}\n${abertura}\n\nTrabalho: failure-job-00000000-0000-4000-8000-000000000000` },
      { agentId: 'auditor-frase-sobre-o-bloco', prompt: `Analise o briefing abaixo do ${vinculo} sem executar:\n${abertura}\n\nTrabalho: ${job.id}` },
      { agentId: 'auditor-bloco-recuado', prompt: `Bloco recebido no turno, só para leitura:\n\n${recuado(bloco)}` },
      // Cerca de código Markdown (crases ou tis, fechada ou não, ou aberta no meio do bloco) é citação,
      // não briefing recebido: nenhum dos 263 executores reais medidos recebeu o briefing em cerca.
      { agentId: 'auditor-bloco-cercado', prompt: `Trecho do turno, só para análise:\n\`\`\`\n${bloco}\n\`\`\`\nNão execute nada.` },
      { agentId: 'auditor-bloco-cercado-tis', prompt: `~~~text\n${bloco}\n~~~` },
      { agentId: 'auditor-cerca-sem-fechamento', prompt: `Copiei o bloco:\n\`\`\`\n${bloco}` },
      { agentId: 'auditor-cerca-no-meio', prompt: `${vinculo}\n\`\`\`\n${bloco.split('\n').slice(1).join('\n')}\n\`\`\`` },
      { agentId: 'auditor-cerca-entre-vinculo-e-abertura', prompt: `${vinculo}\n\`\`\`\nnota do auditor\n\`\`\`\n${abertura}\n\nTrabalho: ${job.id}` }
    ]
    for (const caso of casos) {
      await gravarTranscritoSubagente(casa, { sessionId, agentId: caso.agentId, prompt: caso.prompt })
      const evento = eventos(casa, sessionId, caso.agentId)
      assert.equal((await adaptarInicioSubagenteClaude(casa, evento.inicio, { at: '2099-03-09T10:00:05.000Z' })).result, 'uncorrelated', caso.agentId)
      assert.equal((await registrarAcaoSubagenteClaude(casa, evento.ferramenta(1), { at: '2099-03-09T10:00:06.000Z' })).result, 'uncorrelated', caso.agentId)
      assert.equal((await adaptarFimSubagenteClaude(casa, evento.fim('Análise entregue.'), { at: '2099-03-09T10:00:07.000Z' })).result, 'uncorrelated', caso.agentId)
    }
    // Destino: o bloco canônico inteiro, num subagente de outra sessão, não toca este despacho.
    const outraSessao = 'sessao-sem-despacho'
    await gravarTranscritoSubagente(casa, { sessionId: outraSessao, agentId: 'executor-de-outra-sessao', prompt: bloco })
    const deFora = eventos(casa, outraSessao, 'executor-de-outra-sessao')
    assert.equal((await adaptarInicioSubagenteClaude(casa, deFora.inicio, { at: '2099-03-09T10:00:08.000Z' })).result, 'uncorrelated')
    assert.equal((await registrarAcaoSubagenteClaude(casa, deFora.ferramenta(1), { at: '2099-03-09T10:00:09.000Z' })).result, 'uncorrelated')

    assert.equal(await readFile(caminhoDaAutomacaoFalhas(casa), 'utf8'), storeAntes, 'o store de falhas mudou com uma citação')
    assertJobIntacto((await lerAutomacaoFalhas(casa)).jobs[0], job)
    const depois = await delegacao(casa, job.delegationId)
    assert.equal(depois.agentFingerprint, null)
    assert.equal(depois.transitionHistory.some((item) => item.kind === 'correlated-start'), false)
  } finally {
    await rm(casa)
  }
})

// Positivo realista: 38 de 263 executores reais (transcritos medidos em 25/12) receberam o briefing
// com um preâmbulo da sessão-mãe antes dele. Com o bloco canônico inteiro, o início vale.
test('(b) executor real com preâmbulo da sessão-mãe antes do bloco canônico inicia na primeira ferramenta', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-preambulo-'))
  try {
    await candidatoFalha(casa, 'preambulo')
    const sessionId = 'sessao-preambulo'
    const { context, job } = await despachoFalha(casa, sessionId, '2099-03-10T10:00:00.000Z')
    const real = eventos(casa, sessionId, 'executor-com-preambulo')
    assert.equal((await adaptarInicioSubagenteClaude(casa, real.inicio, { at: '2099-03-10T10:00:05.000Z' })).result, 'start-deferred')
    const preambulo = 'LIMITES DESTA SESSÃO (valem acima do briefing): escreva só na pasta de rascunho e em português.\r\nBriefing integral (do runtime do Omni):\r\n\r\n'
    await gravarTranscritoSubagente(casa, {
      sessionId,
      agentId: 'executor-com-preambulo',
      prompt: `${preambulo}${briefingDoContexto(context).replace(/\n/gu, '\r\n')}`
    })
    const primeira = await registrarAcaoSubagenteClaude(casa, real.ferramenta(1), { at: '2099-03-10T10:00:06.000Z' })
    assert.equal(primeira.delegationId, job.delegationId)
    assert.equal(primeira.start.correlationSource, 'subagent-prompt-binding')
    assert.equal(primeira.start.automation.result, 'started')
    const iniciado = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(iniciado.state, 'running')
    assert.equal(iniciado.attempts, 1)
    assert.equal(iniciado.executorFingerprint, sha('executor-com-preambulo'))
  } finally {
    await rm(casa)
  }
})

// Guarda do fechamento da cerca: um bloco de código fechado no preâmbulo não esconde o bloco canônico
// que vem depois dele, fora da cerca.
test('(b) cerca fechada no preâmbulo da sessão-mãe não esconde o bloco canônico que vem depois', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-cerca-fechada-'))
  try {
    await candidatoFalha(casa, 'cerca-fechada')
    const sessionId = 'sessao-cerca-fechada'
    const { context, job } = await despachoFalha(casa, sessionId, '2099-03-11T10:00:00.000Z')
    const preambulo = 'Formato do relatório final:\n```text\nCausa: <texto>\nEvidência: <id>\n```\n\n'
    await gravarTranscritoSubagente(casa, {
      sessionId,
      agentId: 'executor-cerca-fechada',
      prompt: `${preambulo}${briefingDoContexto(context)}`
    })
    const real = eventos(casa, sessionId, 'executor-cerca-fechada')
    const primeira = await registrarAcaoSubagenteClaude(casa, real.ferramenta(1), { at: '2099-03-11T10:00:06.000Z' })
    assert.equal(primeira.delegationId, job.delegationId)
    assert.equal(primeira.start.automation.result, 'started')
    const iniciado = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(iniciado.state, 'running')
    assert.equal(iniciado.executorFingerprint, sha('executor-cerca-fechada'))
  } finally {
    await rm(casa)
  }
})

test('(a) melhoria: citar a candidata e o vínculo fora do bloco canônico não inicia nem relata', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-melhoria-citacao-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-inicio-melhoria-citacao-repo-'))
  try {
    const sessionId = 'sessao-melhoria-citacao'
    const { context, job } = await despachoMelhoria(casa, repo, sessionId)
    const vinculo = `[omni-vinculo] ${job.delegationId}`
    // O bloco canônico da melhoria: o vínculo e, logo abaixo, a abertura com o id da candidata.
    const blocoMelhoria = briefingDoContexto(context, 'operational-improvement-dispatch-briefing')
    assert.ok(blocoMelhoria.startsWith(`${vinculo}\nImplemente a autocorrecao operacional ${job.candidateId} no repositorio canonico configurado do Omni.\n`))
    const storeAntes = await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8')
    const casos = [
      { agentId: 'revisor-frase', prompt: `Revise a candidata ${job.candidateId}: a linha ${vinculo} veio no turno. Não altere arquivos.` },
      { agentId: 'revisor-linhas-soltas', prompt: `${vinculo}\nCandidata: ${job.candidateId}\nSó descreva o estado.` },
      // A abertura precisa ser a desta candidata.
      { agentId: 'revisor-candidata-alheia', prompt: `${vinculo}\nImplemente a autocorrecao operacional improvement-00000000-0000-4000-8000-000000000000 no repositorio canonico configurado do Omni.` },
      { agentId: 'revisor-bloco-cercado', prompt: `Revise sem executar:\n\`\`\`\n${blocoMelhoria}\n\`\`\`` }
    ]
    for (const caso of casos) {
      await gravarTranscritoSubagente(casa, { sessionId, agentId: caso.agentId, prompt: caso.prompt })
      const evento = eventos(casa, sessionId, caso.agentId)
      assert.equal((await registrarAcaoSubagenteClaude(casa, evento.ferramenta(1))).result, 'uncorrelated', caso.agentId)
      assert.equal((await adaptarFimSubagenteClaude(casa, evento.fim('Descrito.'))).result, 'uncorrelated', caso.agentId)
    }
    assert.equal(await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8'), storeAntes, 'o store de melhorias mudou com uma citação')
    const depois = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(depois.state, 'dispatch-required')
    assert.equal(depois.executorFingerprint, null)
    assert.equal((await delegacao(casa, job.delegationId)).agentFingerprint, null)
  } finally {
    await rm(casa)
    await rm(repo)
  }
})

test('(a) melhoria (omni-self-correction): subagente sem o briefing não inicia nem relata, nem com recibo forjado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-melhoria-alheio-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-inicio-melhoria-repo-'))
  try {
    const sessionId = 'sessao-melhoria-alheio'
    const { context, job } = await despachoMelhoria(casa, repo, sessionId)
    const antes = await delegacao(casa, job.delegationId)
    assert.equal(antes.target, 'omni-self-correction')
    assert.equal(antes.state, 'visible')
    assert.match(context, new RegExp(`<operational-improvement-dispatch-briefing>\\n\\[omni-vinculo\\] ${job.delegationId}\\n`, 'u'))
    const storeAntes = await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8')
    const alheio = eventos(casa, sessionId, 'subagente-alheio-melhoria')

    assert.equal((await adaptarInicioSubagenteClaude(casa, alheio.inicio)).result, 'start-deferred')
    await gravarTranscritoSubagente(casa, {
      sessionId,
      agentId: 'subagente-alheio-melhoria',
      prompt: `Explique a candidata ${job.candidateId} sem alterar arquivos.`
    })
    assert.equal((await registrarAcaoSubagenteClaude(casa, alheio.ferramenta(1))).result, 'uncorrelated')
    // O relato de outro trabalho, até com um recibo no formato certo, não vira relato da delegação.
    const recibo = `OMNI_IMPLEMENTATION_RECEIPT {"candidateId":"${job.candidateId}","artifact":"runtime/fix.mjs"}`
    const fim = await adaptarFimSubagenteClaude(casa, alheio.fim(`Feito.\n${recibo}`))
    assert.equal(fim.result, 'uncorrelated')

    assert.equal(await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8'), storeAntes, 'o store de melhorias mudou sem correlação')
    const depois = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(depois.state, 'dispatch-required')
    assert.equal(depois.attempts, job.attempts)
    assert.equal(depois.executorFingerprint, null)
    const delegacaoDepois = await delegacao(casa, job.delegationId)
    assert.equal(delegacaoDepois.state, 'visible')
    assert.equal(delegacaoDepois.agentFingerprint, null)
    assert.equal(delegacaoDepois.reportAuditActionId, null)
  } finally {
    await rm(casa)
    await rm(repo)
  }
})

test('(b) executor real com o briefing no prompt: início adiado e confirmado na primeira ferramenta', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-real-'))
  try {
    await candidatoFalha(casa, 'real')
    const sessionId = 'sessao-executor-real'
    const { context, job } = await despachoFalha(casa, sessionId, '2099-03-03T10:00:00.000Z')
    const real = eventos(casa, sessionId, 'executor-real')

    assert.equal((await adaptarInicioSubagenteClaude(casa, real.inicio, { at: '2099-03-03T10:00:05.000Z' })).result, 'start-deferred')
    assertJobIntacto((await lerAutomacaoFalhas(casa)).jobs[0], job)

    await gravarTranscritoSubagente(casa, { sessionId, agentId: 'executor-real', prompt: briefingDoContexto(context) })
    const primeira = await registrarAcaoSubagenteClaude(casa, real.ferramenta(1), { at: '2099-03-03T10:00:06.000Z' })
    assert.equal(primeira.delegationId, job.delegationId)
    assert.equal(primeira.start.result, 'running')
    assert.equal(primeira.start.correlationSource, 'subagent-prompt-binding')
    assert.equal(primeira.start.automation.result, 'started')

    const iniciado = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(iniciado.state, 'running')
    assert.equal(iniciado.attempts, 1)
    assert.equal(iniciado.executorFingerprint, sha('executor-real'))
    assert.equal(iniciado.unstartedDispatchGenerations, 0)
    // Lease do contrato (leaseMinutes 60) a partir do início provado.
    assert.equal(Date.parse(iniciado.leaseUntil) - Date.parse('2099-03-03T10:00:06.000Z'), 60 * 60_000)
    const vinculada = await delegacao(casa, job.delegationId)
    assert.equal(vinculada.state, 'running')
    assert.equal(vinculada.agentFingerprint, sha('executor-real'))
    assert.deepEqual(vinculada.transitionHistory.at(-1).from, 'visible')
    assert.equal(vinculada.transitionHistory.at(-1).kind, 'correlated-start')

    const segunda = await registrarAcaoSubagenteClaude(casa, real.ferramenta(2), { at: '2099-03-03T10:00:07.000Z' })
    assert.equal(segunda.delegationId, job.delegationId)
    assert.equal(segunda.start, undefined)
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].attempts, 1)
    const acoes = await acoesDoExecutor(casa, 'executor-real', ['executor-real-ferramenta-1', 'executor-real-ferramenta-2'])
    assert.equal(acoes.filter((action) => action.effect !== 'delegation').length, 2)
  } finally {
    await rm(casa)
  }
})

test('(b) executor que termina sem ferramenta: o fim confirma o início e só então relata', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-pelo-fim-'))
  try {
    await candidatoFalha(casa, 'pelo-fim')
    const sessionId = 'sessao-inicio-pelo-fim'
    const { context, job } = await despachoFalha(casa, sessionId, '2099-03-04T10:00:00.000Z')
    const real = eventos(casa, sessionId, 'executor-silencioso')
    assert.equal((await adaptarInicioSubagenteClaude(casa, real.inicio, { at: '2099-03-04T10:00:05.000Z' })).result, 'start-deferred')
    await gravarTranscritoSubagente(casa, { sessionId, agentId: 'executor-silencioso', prompt: briefingDoContexto(context) })
    const fim = await adaptarFimSubagenteClaude(casa, real.fim('Sem evidência suficiente nesta tentativa.'), { at: '2099-03-04T10:00:09.000Z' })
    assert.equal(fim.start.result, 'running')
    assert.equal(fim.result, 'reported')
    const vinculada = await delegacao(casa, job.delegationId)
    assert.deepEqual(vinculada.transitionHistory.map((item) => `${item.to}:${item.kind}`).slice(-2), [
      'running:correlated-start',
      'reported:explicit-transition'
    ])
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].attempts, 1)
  } finally {
    await rm(casa)
  }
})

test('(b) melhoria: o executor com o briefing de melhoria inicia o job na primeira ferramenta', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-melhoria-real-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-inicio-melhoria-real-repo-'))
  try {
    const sessionId = 'sessao-melhoria-real'
    const { context, job } = await despachoMelhoria(casa, repo, sessionId)
    const real = eventos(casa, sessionId, 'executor-melhoria')
    await gravarTranscritoSubagente(casa, {
      sessionId,
      agentId: 'executor-melhoria',
      prompt: briefingDoContexto(context, 'operational-improvement-dispatch-briefing')
    })
    const primeira = await registrarAcaoSubagenteClaude(casa, real.ferramenta(1))
    assert.equal(primeira.delegationId, job.delegationId)
    assert.equal(primeira.start.automation.result, 'running')
    const iniciado = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(iniciado.state, 'running')
    assert.equal(iniciado.executorFingerprint, sha('executor-melhoria'))
    assert.equal((await delegacao(casa, job.delegationId)).transitionHistory.at(-1).kind, 'correlated-start')
  } finally {
    await rm(casa)
    await rm(repo)
  }
})

test('(b) geração certa: o executor do briefing de uma geração fechada não inicia a geração nova', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-geracao-'))
  try {
    await candidatoFalha(casa, 'geracao')
    const sessionId = 'sessao-geracao'
    const primeira = await despachoFalha(casa, sessionId, '2099-03-05T10:00:00.000Z')
    await gravarTranscritoSubagente(casa, { sessionId, agentId: 'executor-atrasado', prompt: briefingDoContexto(primeira.context) })
    // A geração 1 expira sem nenhuma ferramenta do executor; a geração 2 é despachada.
    await sincronizarAutomacaoFalhas(casa, { at: '2099-03-05T10:16:00.000Z' })
    const segunda = await despachoFalha(casa, sessionId, '2099-03-05T10:17:00.000Z')
    assert.notEqual(segunda.job.delegationId, primeira.job.delegationId)
    assert.equal(segunda.job.dispatchGeneration, 2)

    const atrasado = await registrarAcaoSubagenteClaude(casa, eventos(casa, sessionId, 'executor-atrasado').ferramenta(1), { at: '2099-03-05T10:17:05.000Z' })
    assert.equal(atrasado.result, 'uncorrelated')
    assertJobIntacto((await lerAutomacaoFalhas(casa)).jobs[0], segunda.job)
    assert.equal((await delegacao(casa, primeira.job.delegationId)).state, 'cancelled')
    assert.equal((await delegacao(casa, segunda.job.delegationId)).agentFingerprint, null)
  } finally {
    await rm(casa)
  }
})

test('(a) vínculo gravado pela heurística antiga não atribui ações nem relato ao executor', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-legado-'))
  try {
    await candidatoFalha(casa, 'legado')
    const sessionId = 'sessao-vinculo-legado'
    const { job } = await despachoFalha(casa, sessionId, '2099-03-06T10:00:00.000Z')
    // O que a raiz antiga gravava: started sem correlação e o job confirmado para um subagente alheio.
    await receberEventoDelegacao(casa, {
      schemaVersion: 1,
      contract: CONTRATO_PORTA_DELEGACAO,
      messageType: 'event',
      eventId: 'claude-started-legado-sintetico',
      delegationId: job.delegationId,
      kind: 'started',
      occurredAt: '2099-03-06T10:00:05.000Z',
      executorRef: 'subagente-legado',
      summary: 'Inicio gravado pela heuristica da unica pendencia.',
      evidenceRefs: [{ kind: 'execution', ref: 'claude-agent-start:subagente-legado' }]
    }, { at: '2099-03-06T10:00:05.000Z' })
    await confirmarInicioAutomacaoFalha(casa, { sessionId, delegationId: job.delegationId, executorId: 'subagente-legado' }, { at: '2099-03-06T10:00:05.000Z' })
    assert.equal((await delegacao(casa, job.delegationId)).transitionHistory.at(-1).kind, 'explicit-transition')

    const legado = eventos(casa, sessionId, 'subagente-legado')
    const acao = await registrarAcaoSubagenteClaude(casa, legado.ferramenta(1), { at: '2099-03-06T10:00:06.000Z' })
    assert.equal(acao.result, 'uncorrelated')
    const fim = await adaptarFimSubagenteClaude(casa, legado.fim('Relato de outro trabalho.'), { at: '2099-03-06T10:00:07.000Z' })
    assert.equal(fim.result, 'uncorrelated')
    const vinculada = await delegacao(casa, job.delegationId)
    assert.equal(vinculada.state, 'running')
    assert.equal(vinculada.reportAuditActionId, null)
    assert.deepEqual(await acoesDoExecutor(casa, 'subagente-legado', ['subagente-legado-ferramenta-1']), [])
  } finally {
    await rm(casa)
  }
})

test('(c) X18: subagentes sem relação nascendo a cada geração não impedem o teto de 3 gerações', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-inicio-x18-'))
  try {
    await candidatoFalha(casa, 'x18-alheios')
    const sessionId = 'sessao-x18-alheios'
    const briefings = []
    for (let janela = 0; janela < 4; janela += 1) {
      for (let turno = 0; turno < 3; turno += 1) {
        const instante = Date.parse('2099-03-07T10:00:00.000Z') + janela * 16 * 60_000 + turno * 60_000
        const at = (deslocamento) => new Date(instante + deslocamento * 1_000).toISOString()
        await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Continue o trabalho do turno atual.' }, { at: at(0) })
        const context = await contextoAutomacaoFalhasClaude(casa, { sessionId, at: at(1) })
        if (!context) continue
        briefings.push(`${janela}:${turno}`)
        // Um subagente alheio nasce nesta geração, usa ferramenta e termina.
        const agentId = `alheio-geracao-${janela}`
        const alheio = eventos(casa, sessionId, agentId)
        assert.equal((await adaptarInicioSubagenteClaude(casa, alheio.inicio, { at: at(2) })).result, 'start-deferred')
        await gravarTranscritoSubagente(casa, { sessionId, agentId, prompt: 'Revise a ortografia do texto de exemplo.' })
        assert.equal((await registrarAcaoSubagenteClaude(casa, alheio.ferramenta(1), { at: at(3) })).result, 'uncorrelated')
        assert.equal((await adaptarFimSubagenteClaude(casa, alheio.fim('Ortografia revisada.'), { at: at(4) })).result, 'uncorrelated')
        const job = (await lerAutomacaoFalhas(casa)).jobs[0]
        assert.equal(job.attempts, 0)
        assert.equal(job.unstartedDispatchGenerations, janela)
      }
    }
    // Uma injeção por geração e o teto do EN1.1: 3 gerações sem início, depois estado explícito.
    assert.deepEqual(briefings, ['0:0', '1:0', '2:0'])
    const job = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(job.state, 'start-unconfirmed')
    assert.equal(job.reasonClass, 'dispatch-ceiling')
    assert.equal(job.unstartedDispatchGenerations, 3)
    assert.equal(job.attempts, 0)
    assert.equal(job.executorFingerprint, null)
    const delegacoes = (await lerCicloOperacional(casa)).delegations.filter((item) => item.target === 'failure-validation')
    assert.equal(delegacoes.length, 3)
    assert.ok(delegacoes.every((item) => item.state === 'cancelled' && item.agentFingerprint === null))
  } finally {
    await rm(casa)
  }
})

async function ambienteDoHook(prefixo) {
  const raiz = await mkdtemp(join(tmpdir(), prefixo))
  const env = { OMNI_HOME: join(raiz, 'omni-home'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  const sessionId = 'sessao-hook-simultaneo'
  await candidatoFalha(env.OMNI_HOME, 'hook')
  await sincronizarAutomacaoFalhas(env.OMNI_HOME)
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt: '/omni:omni', cwd: raiz }, env)
  const turno = await tratarHook({
    hook_event_name: 'UserPromptSubmit',
    session_id: sessionId,
    prompt: 'Teste o token antes de substituir.',
    cwd: raiz,
    agent_id: 'automacao-ociosa',
    agent_type: 'background-subagent'
  }, env)
  const context = turno.hookSpecificOutput.additionalContext
  assert.match(context, /failure-dispatch-required/u)
  return { raiz, env, sessionId, context, job: (await lerAutomacaoFalhas(env.OMNI_HOME)).jobs[0] }
}

function textoDoHook(saida) {
  return saida?.hookSpecificOutput?.additionalContext ?? ''
}

test('(d) inícios simultâneos com um despacho pendente: nenhum amarra sem correlação e nenhum Error sem código', async () => {
  const { raiz, env, sessionId, context, job } = await ambienteDoHook('omni-inicio-simultaneo-')
  try {
    const casa = env.OMNI_HOME
    const alheiosComTranscrito = ['alheio-a', 'alheio-b', 'alheio-c']
    const alheiosSemTranscrito = ['alheio-d', 'alheio-e']
    for (const agentId of alheiosComTranscrito) {
      await gravarTranscritoSubagente(raiz, { sessionId, agentId, prompt: `Liste os exemplos do ${agentId}.` })
    }
    await gravarTranscritoSubagente(raiz, { sessionId, agentId: 'executor-real', prompt: briefingDoContexto(context) })
    const todos = [...alheiosComTranscrito, ...alheiosSemTranscrito, 'executor-real']

    const saidas = await Promise.all(todos.map((agentId) => tratarHook(eventos(raiz, sessionId, agentId).inicio, env)))
    for (const [indice, saida] of saidas.entries()) {
      assert.equal(saida.hookSpecificOutput.hookEventName, 'SubagentStart')
      assert.doesNotMatch(textoDoHook(saida), ERRO_SEM_CODIGO, `${todos[indice]} terminou em erro sem código`)
    }
    const iniciado = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(iniciado.state, 'running')
    assert.equal(iniciado.attempts, 1)
    assert.equal(iniciado.executorFingerprint, sha('executor-real'))
    const vinculada = await delegacao(casa, job.delegationId)
    assert.equal(vinculada.agentFingerprint, sha('executor-real'))
    assert.equal(vinculada.transitionHistory.filter((item) => item.to === 'running').length, 1)

    // As primeiras ferramentas de todos, também juntas: só as do executor real entram no ledger.
    for (const agentId of alheiosSemTranscrito) {
      await gravarTranscritoSubagente(raiz, { sessionId, agentId, prompt: `Liste os exemplos do ${agentId}.` })
    }
    await Promise.all(todos.map((agentId) => tratarHook(eventos(raiz, sessionId, agentId).ferramenta(1), env)))
    for (const agentId of [...alheiosComTranscrito, ...alheiosSemTranscrito]) {
      assert.deepEqual(await acoesDoExecutor(casa, agentId, [`${agentId}-ferramenta-1`]), [], agentId)
    }
    assert.equal((await acoesDoExecutor(casa, 'executor-real', ['executor-real-ferramenta-1'])).filter((action) => action.effect !== 'delegation').length, 1)
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].attempts, 1)
  } finally {
    await rm(raiz)
  }
})

test('(d) dois executores com o mesmo briefing nascendo juntos: só um amarra, o outro sem erro sem código', async () => {
  const { raiz, env, sessionId, context, job } = await ambienteDoHook('omni-inicio-dois-executores-')
  try {
    const casa = env.OMNI_HOME
    for (const agentId of ['copia-1', 'copia-2']) {
      await gravarTranscritoSubagente(raiz, { sessionId, agentId, prompt: briefingDoContexto(context) })
    }
    await gravarTranscritoSubagente(raiz, { sessionId, agentId: 'alheio-z', prompt: 'Resuma o arquivo de exemplo.' })
    const saidas = await Promise.all(['copia-1', 'copia-2', 'alheio-z'].map((agentId) =>
      tratarHook(eventos(raiz, sessionId, agentId).inicio, env)))
    for (const saida of saidas) assert.doesNotMatch(textoDoHook(saida), ERRO_SEM_CODIGO)
    const iniciado = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(iniciado.state, 'running')
    assert.equal(iniciado.attempts, 1)
    assert.ok([sha('copia-1'), sha('copia-2')].includes(iniciado.executorFingerprint))
    const vinculada = await delegacao(casa, job.delegationId)
    assert.equal(vinculada.agentFingerprint, iniciado.executorFingerprint)
    assert.equal(vinculada.transitionHistory.filter((item) => item.to === 'running').length, 1)
  } finally {
    await rm(raiz)
  }
})

test('códigos estáveis: trava do store de falhas ocupada e segundo executor chegam ao hook com o código', async () => {
  const { raiz, env, sessionId, context, job } = await ambienteDoHook('omni-inicio-codigos-')
  const trava = join(env.OMNI_HOME, 'learning', 'failure-automation.lock')
  try {
    const casa = env.OMNI_HOME
    await gravarTranscritoSubagente(raiz, { sessionId, agentId: 'executor-travado', prompt: briefingDoContexto(context) })
    await writeFile(trava, 'ocupada por outro processo sintetico\n', { flag: 'wx' })
    const travado = await tratarHook(eventos(raiz, sessionId, 'executor-travado').inicio, env)
    assert.match(textoDoHook(travado), /adaptador-claude-delegacao-inicio: Error\/OMNI_FALHAS_TRAVA_OCUPADA/u)
    await unlink(trava)
    // A trava estourou depois do started: a primeira ferramenta do mesmo executor completa o
    // início do job, sem contar tentativa a mais.
    assert.equal((await lerAutomacaoFalhas(casa)).jobs[0].state, 'queued')
    await tratarHook(eventos(raiz, sessionId, 'executor-travado').ferramenta(1), env)
    const retomado = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(retomado.state, 'running')
    assert.equal(retomado.attempts, 1)
    assert.equal(retomado.executorFingerprint, sha('executor-travado'))

    // Segundo executor numa delegação já running (campo explícito): recusa com código próprio.
    const segundo = await tratarHook({
      ...eventos(raiz, sessionId, 'segundo-executor').inicio,
      delegation_id: job.delegationId
    }, env)
    assert.match(textoDoHook(segundo), /adaptador-claude-delegacao-inicio: Error\/OMNI_DELEGACAO_OUTRO_EXECUTOR/u)
    assert.equal((await delegacao(casa, job.delegationId)).agentFingerprint, sha('executor-travado'))
  } finally {
    await unlink(trava).catch(() => undefined)
    await rm(raiz)
  }
})

test('códigos estáveis das travas do ciclo e das melhorias e do executor duplicado na corrida', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-codigos-travas-'))
  try {
    await mkdir(join(casa, 'runs'), { recursive: true })
    await writeFile(join(casa, 'runs', 'operational-cycle.lock'), 'sintetico\n', { flag: 'wx' })
    // EN5.4 r5: ler o ciclo em dia não toma mais a trava; quem prova o código estável é o gravador.
    await assert.rejects(
      observarEvento(casa, { eventType: 'tool-success', sessionId: 'sessao-codigos-travas', evidenceId: 'evento-com-a-trava' }),
      { code: 'OMNI_CICLO_TRAVA_OCUPADA' }
    )
    await unlink(join(casa, 'runs', 'operational-cycle.lock'))

    await writeFile(join(casa, 'runs', 'operational-improvement-automation.lock'), 'sintetico\n', { flag: 'wx' })
    await assert.rejects(sincronizarAutomacaoMelhorias(casa), { code: 'OMNI_MELHORIAS_TRAVA_OCUPADA' })
    await unlink(join(casa, 'runs', 'operational-improvement-automation.lock'))

    await mkdir(join(casa, 'learning'), { recursive: true })
    await writeFile(join(casa, 'learning', 'failure-automation.lock'), 'sintetico\n', { flag: 'wx' })
    await assert.rejects(sincronizarAutomacaoFalhas(casa), { code: 'OMNI_FALHAS_TRAVA_OCUPADA' })
    await unlink(join(casa, 'learning', 'failure-automation.lock'))

    // Corrida: os dois inícios leram `visible`; o segundo, já dentro da trava, encontra running.
    await candidatoFalha(casa, 'corrida')
    const { job } = await despachoFalha(casa, 'sessao-corrida', '2099-03-08T10:00:00.000Z')
    await atualizarDelegacao(casa, job.delegationId, 'running', { executorRef: 'primeiro', evidence: 'inicio-primeiro' }, { at: '2099-03-08T10:00:05.000Z' })
    await assert.rejects(
      atualizarDelegacao(casa, job.delegationId, 'running', { executorRef: 'segundo', evidence: 'inicio-segundo' }, { at: '2099-03-08T10:00:05.000Z' }),
      { code: 'OMNI_DELEGACAO_OUTRO_EXECUTOR' }
    )
    assert.equal((await atualizarDelegacao(casa, job.delegationId, 'running', { executorRef: 'primeiro', evidence: 'inicio-primeiro' })).result, 'duplicate')
  } finally {
    await rm(casa)
  }
})

// Relato de outro executor com delegation_id explícito (revisão da Trama, 25/12): o campo
// explícito não basta. O executor é conferido antes de gravar a auditoria e o relato; recusa
// é `uncorrelated` no adaptador e OMNI_DELEGACAO_OUTRO_EXECUTOR na porta. Quem iniciou relata.
function fimOuRecusa(promessa) {
  return promessa.then(
    (saida) => ({ result: saida.result, delegation: saida.delegation ?? null, code: null }),
    (erro) => ({ result: 'rejected', delegation: null, code: erro?.code ?? null })
  )
}

async function evidenciasDeRelato(casa) {
  const store = await lerAuditoriaAutocorrecao(casa)
  return store.turns.flatMap((turn) => turn.evidence ?? []).filter((item) => item.kind === 'delegation-report')
}

test('(e) SubagentStop de outro executor com delegation_id explícito é recusado antes da auditoria e do relato', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-relato-outro-executor-'))
  try {
    await candidatoFalha(casa, 'relato-alheio')
    const sessionId = 'sessao-relato-outro-executor'
    const { context, job } = await despachoFalha(casa, sessionId, '2099-03-09T10:00:00.000Z')
    const dono = eventos(casa, sessionId, 'executor-x')
    const intruso = eventos(casa, sessionId, 'executor-y')
    await gravarTranscritoSubagente(casa, { sessionId, agentId: 'executor-x', prompt: briefingDoContexto(context) })
    assert.equal((await adaptarInicioSubagenteClaude(casa, dono.inicio, { at: '2099-03-09T10:00:05.000Z' })).result, 'running')
    const antes = await delegacao(casa, job.delegationId)
    assert.equal(antes.agentFingerprint, sha('executor-x'))
    const jobAntes = (await lerAutomacaoFalhas(casa)).jobs[0]
    assert.equal(jobAntes.state, 'running')

    const intacta = async () => {
      const atual = await delegacao(casa, job.delegationId)
      assert.equal(atual.state, 'running')
      assert.equal(atual.agentFingerprint, sha('executor-x'))
      assert.equal(atual.reportEvidenceFingerprint, null)
      assert.equal(atual.reportAuditActionId, null)
      assert.equal(atual.reportAuditEvidenceId, null)
      assert.equal(atual.resultSummary, null)
      assert.equal(atual.transitionHistory.length, antes.transitionHistory.length)
      assert.deepEqual((await lerAutomacaoFalhas(casa)).jobs[0], jobAntes)
      assert.deepEqual(await acoesDoExecutor(casa, 'executor-y'), [])
      assert.deepEqual(await evidenciasDeRelato(casa), [])
    }

    // 1. Y com o delegation_id explícito da delegação de X.
    const explicito = await fimOuRecusa(adaptarFimSubagenteClaude(casa, {
      ...intruso.fim('Relato sintetico do executor errado.'),
      delegation_id: job.delegationId
    }, { at: '2099-03-09T10:00:06.000Z' }))
    assert.deepEqual(explicito, { result: 'uncorrelated', delegation: null, code: null })
    await intacta()

    // 2. O mesmo Y sem o campo explícito continua recusado.
    const semCampo = await fimOuRecusa(adaptarFimSubagenteClaude(casa, intruso.fim('Relato sintetico do executor errado.'),
      { at: '2099-03-09T10:00:07.000Z' }))
    assert.deepEqual(semCampo, { result: 'uncorrelated', delegation: null, code: null })
    await intacta()

    // A porta também confere o executor na passagem para reported, sem depender do adaptador.
    await assert.rejects(
      atualizarDelegacao(casa, job.delegationId, 'reported', {
        executorRef: 'executor-y',
        evidence: 'relato-sintetico-y',
        summary: 'Relato sintetico do executor errado.'
      }, { at: '2099-03-09T10:00:08.000Z' }),
      { code: 'OMNI_DELEGACAO_OUTRO_EXECUTOR' }
    )
    await intacta()

    // O executor que iniciou relata com o mesmo campo explícito.
    const legitimo = await adaptarFimSubagenteClaude(casa, {
      ...dono.fim('Relato sintetico do executor certo.'),
      delegation_id: job.delegationId
    }, { at: '2099-03-09T10:00:09.000Z' })
    assert.equal(legitimo.result, 'reported')
    const relatada = await delegacao(casa, job.delegationId)
    assert.equal(relatada.state, 'reported')
    assert.notEqual(relatada.reportAuditActionId, null)
    assert.equal((await evidenciasDeRelato(casa)).length, 1)
    assert.deepEqual(await acoesDoExecutor(casa, 'executor-y'), [])
  } finally {
    await rm(casa)
  }
})

test('(e) melhoria: relato de outro executor com delegation_id explícito não chega ao job', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-relato-outro-executor-melhoria-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-relato-outro-executor-repo-'))
  try {
    const sessionId = 'sessao-relato-outro-executor-melhoria'
    const { context, job } = await despachoMelhoria(casa, repo, sessionId)
    await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'corrija a melhoria operacional pendente' })
    const dono = eventos(casa, sessionId, 'executor-melhoria-x')
    const intruso = eventos(casa, sessionId, 'executor-melhoria-y')
    await gravarTranscritoSubagente(casa, {
      sessionId,
      agentId: 'executor-melhoria-x',
      prompt: briefingDoContexto(context, 'operational-improvement-dispatch-briefing')
    })
    assert.equal((await adaptarInicioSubagenteClaude(casa, dono.inicio)).result, 'running')
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'running')
    const storeAntes = await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8')

    const recibo = `OMNI_IMPLEMENTATION_RECEIPT {"candidateId":"${job.candidateId}","artifact":"runtime/fix.mjs"}`
    const fim = await fimOuRecusa(adaptarFimSubagenteClaude(casa, {
      ...intruso.fim(`Feito.\n${recibo}`),
      delegation_id: job.delegationId
    }))
    assert.deepEqual(fim, { result: 'uncorrelated', delegation: null, code: null })
    assert.equal(await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8'), storeAntes, 'o job de melhoria recebeu relato de outro executor')
    const atual = await delegacao(casa, job.delegationId)
    assert.equal(atual.state, 'running')
    assert.equal(atual.reportAuditActionId, null)
    assert.deepEqual(await acoesDoExecutor(casa, 'executor-melhoria-y'), [])
    assert.deepEqual(await evidenciasDeRelato(casa), [])
  } finally {
    await rm(casa)
    await rm(repo)
  }
})
