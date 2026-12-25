import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lerAuditoriaAutocorrecao } from '../runtime/auditoria-autocorrecao.mjs'
import { lerAutomacaoFalhas, sincronizarAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import {
  briefingDoContexto,
  gravarTranscritoSubagente,
  transcritoDaSessao
} from './fixtures/transcrito-subagente.mjs'

// Regressao do caminho real (25/09/2026): o Claude Code nao manda delegation_id
// no SubagentStart, e as ferramentas do executor precisam entrar no ledger. No
// 0.24.5 o ramo nao existia: 0 de 56 chamadas foram gravadas.
// EN3.1 (25/12, caso C): o vinculo nao vem mais da unica pendencia da sessao. So o
// executor que recebeu o briefing (linha de vinculo no proprio prompt) confirma o
// inicio, na primeira ferramenta, quando o host ja criou o transcrito dele.

async function padraoCandidato(casa) {
  const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'tool-error', signature: 'hook recusou cd encadeado' }
  for (const run of [1, 2, 3]) await registrarFalha(casa, { ...falha, evidenceId: `hook-real-run-${run}` })
  await sincronizarAutomacaoFalhas(casa)
}

const ferramenta = (sessionId, transcriptPath, agentId, id, command) => ({
  hook_event_name: 'PostToolUse',
  session_id: sessionId,
  transcript_path: transcriptPath,
  agent_id: agentId,
  agent_type: 'general-purpose',
  tool_use_id: id,
  tool_name: 'Bash',
  tool_input: { command },
  tool_response: { stdout: 'ok', stderr: '', interrupted: false },
  cwd: 'C:\\repo'
})

async function acoesDeFerramenta(casa) {
  const store = await lerAuditoriaAutocorrecao(casa)
  return store.turns.flatMap((turn) => turn.actions ?? []).filter((action) => action.effect !== 'delegation')
}

test('executor despachado pelo job de falha grava suas ferramentas no ledger pelo hook real', async () => {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-subagente-hook-real-'))
  const env = { OMNI_HOME: join(raiz, 'omni-home'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  const casa = env.OMNI_HOME
  const session_id = 'sessao-primaria-hook-real'
  const transcriptPath = transcritoDaSessao(raiz, session_id)
  try {
    await padraoCandidato(casa)
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    // O pedido de despacho chega como turno NÃO-interativo (campos de agente), que é como a
    // automação de fundo requisita a fase pesada na vida real. Um candidato queued cru não nasce
    // no turno vivo do dono — adiá-lo ali é o que evita o flood de processos no turno interativo.
    const turno = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Teste o token antes de substituir.', cwd: raiz, agent_id: 'automacao-ociosa', agent_type: 'background-subagent' }, env)
    assert.match(JSON.stringify(turno), /failure-dispatch-required/)
    const antes = (await acoesDeFerramenta(casa)).length

    // SubagentStart como o Claude Code manda: sem delegation_id e antes de o transcrito do
    // subagente existir. Sem correlação positiva o job não muda de ninguém (caso C).
    const inicio = await tratarHook({ hook_event_name: 'SubagentStart', session_id, transcript_path: transcriptPath, agent_id: 'agente-real-1', agent_type: 'general-purpose', cwd: raiz }, env)
    assert.match(JSON.stringify(inicio), /Escreva em português/)
    const pendente = (await lerAutomacaoFalhas(casa)).jobs.at(-1)
    assert.equal(pendente.state, 'queued')
    assert.equal(pendente.dispatchState, 'requested')
    assert.equal(pendente.attempts, 0)
    assert.equal(pendente.executorFingerprint, null)
    assert.equal(pendente.leaseUntil, null)

    // O host cria os transcritos: o executor real recebeu o briefing; o alheio, outro pedido.
    await gravarTranscritoSubagente(raiz, {
      sessionId: session_id,
      agentId: 'agente-real-1',
      prompt: briefingDoContexto(turno.hookSpecificOutput.additionalContext)
    })
    await gravarTranscritoSubagente(raiz, {
      sessionId: session_id,
      agentId: 'agente-intruso',
      prompt: 'Revise a ortografia do arquivo de exemplo.'
    })

    // Controle: o alheio usa ferramenta com o despacho ainda pendente e continua fora do ledger.
    await tratarHook(ferramenta(session_id, transcriptPath, 'agente-intruso', 'sub-tool-x', 'node --test verificacao.test.mjs'), env)
    assert.equal((await lerAutomacaoFalhas(casa)).jobs.at(-1).state, 'queued')

    await tratarHook(ferramenta(session_id, transcriptPath, 'agente-real-1', 'sub-tool-1', 'node --test verificacao.test.mjs'), env)
    const iniciado = (await lerAutomacaoFalhas(casa)).jobs.at(-1)
    assert.equal(iniciado.state, 'running')
    assert.equal(iniciado.attempts, 1)
    await tratarHook(ferramenta(session_id, transcriptPath, 'agente-real-1', 'sub-tool-2', 'node --test verificacao.test.mjs'), env)

    const depois = await acoesDeFerramenta(casa)
    assert.equal(depois.length - antes, 2)
    assert.deepEqual(depois.slice(antes).map((action) => action.toolName), ['Bash', 'Bash'])
    assert.equal((await lerAutomacaoFalhas(casa)).jobs.at(-1).attempts, 1)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})
