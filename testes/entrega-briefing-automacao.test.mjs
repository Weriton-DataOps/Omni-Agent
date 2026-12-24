import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm as removeFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { contextoProximaAutomacaoClaude } from '../runtime/adaptador-claude-delegacao.mjs'
import { lerAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import { lerAutomacaoMelhorias } from '../runtime/automacao-melhorias.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { configurarRepositorioCanonico, materializarMelhoriaConfigurada } from '../runtime/evolucao.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'

// O evento `delivered` diz que o briefing ficou visível no canal de destino. Depois do EN1.2
// o compositor pode tirar o briefing de automação inteiro do turno; então a entrega só pode ser
// gravada depois da montagem e só se o bloco entrou no texto final.

const rm = (path, options) => removeFixture(path, { ...options, maxRetries: 8, retryDelay: 25 })

// Correções explícitas do proprietário viram um bloco obrigatório do turno. Cinco rotas ocupam
// mais de mil caracteres, o bastante para o briefing de falha (cerca de 4,6 mil) não caber
// ao lado das obrigatórias; um prompt neutro deixa espaço para ele.
const PROMPT_SEM_ESPACO = [
  'a instrução não apareceu na sessão de destino',
  'tive que insistir',
  'deveria ter passado para o executor',
  'nem deu bola',
  'o omni não aprendeu'
].join('; ')
const PROMPT_COM_ESPACO = 'continue o trabalho de fundo pendente'

async function ambiente(prefixo) {
  const raiz = await mkdtemp(join(tmpdir(), prefixo))
  return {
    raiz,
    env: { ...process.env, OMNI_HOME: join(raiz, 'home'), CLAUDE_PLUGIN_DATA: join(raiz, 'data') }
  }
}

async function ativar(env, sessionId) {
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt: '/omni:omni' }, env)
}

async function candidatoFalha(casa) {
  for (let i = 0; i < 3; i += 1) {
    await registrarFalha(casa, {
      agent: 'omni',
      action: 'executar teste sintetico',
      failureClass: 'tool-error',
      signature: 'falha sintetica de teste',
      evidenceId: `entrega-sintetica-${i}`
    })
  }
}

// Turno de automação não interativo: mesmo session_id do dono, etiquetado com agent_id.
function turnoDeAutomacao(sessionId, prompt) {
  return {
    hook_event_name: 'UserPromptSubmit',
    session_id: sessionId,
    prompt,
    agent_id: 'automacao-sintetica',
    agent_type: 'automation'
  }
}

function texto(saida) {
  return saida.hookSpecificOutput?.additionalContext ?? ''
}

function entregas(delegacao) {
  return (delegacao?.transitionHistory ?? []).filter((item) => item.to === 'visible').length
}

async function delegacao(casa, id) {
  return (await lerCicloOperacional(casa)).delegations.find((item) => item.id === id) ?? null
}

test('briefing de falha que não coube no turno não grava delivered nem gasta a geração', async () => {
  const { raiz, env } = await ambiente('omni-entrega-falha-omitida-')
  const sessionId = 'entrega-falha-omitida'
  try {
    await ativar(env, sessionId)
    await candidatoFalha(env.OMNI_HOME)

    const turno = texto(await tratarHook(turnoDeAutomacao(sessionId, PROMPT_SEM_ESPACO), env))
    assert.match(turno, /Saíram:[^.]*turn:automation/u, 'a fixture precisava tirar o briefing do turno')
    assert.doesNotMatch(turno, /failure-dispatch-briefing/u)

    const job = (await lerAutomacaoFalhas(env.OMNI_HOME)).jobs[0]
    assert.ok(job.delegationId)
    const vinculada = await delegacao(env.OMNI_HOME, job.delegationId)
    assert.equal(entregas(vinculada), 0, 'delivered gravado para um briefing que saiu do turno')
    assert.equal(vinculada.state, 'prepared')
    assert.equal(vinculada.visiblePromptConfirmed, false)

    assert.equal(job.state, 'queued')
    assert.equal(job.dispatchState, 'requested', 'o despacho deixou de estar pendente')
    assert.equal(job.dispatchGeneration, 1)
    assert.equal(job.unstartedDispatchGenerations, 0)
    assert.equal(job.dispatchBriefings, 0, 'o briefing que ninguém viu foi contado no teto da geração')

    // Com espaço no turno seguinte o mesmo briefing volta, na mesma geração e delegação,
    // e só então a entrega é gravada, uma vez.
    const seguinte = texto(await tratarHook(turnoDeAutomacao(sessionId, PROMPT_COM_ESPACO), env))
    assert.match(seguinte, /<failure-dispatch-briefing>[\s\S]*<\/failure-dispatch-briefing>/u,
      'o briefing devolvido não voltou no turno com espaço')
    const depois = (await lerAutomacaoFalhas(env.OMNI_HOME)).jobs[0]
    assert.equal(depois.delegationId, job.delegationId)
    assert.equal(depois.dispatchGeneration, 1)
    assert.equal(depois.dispatchBriefings, 1)
    assert.equal(depois.unstartedDispatchGenerations, 0)
    const entregue = await delegacao(env.OMNI_HOME, job.delegationId)
    assert.equal(entregue.state, 'visible')
    assert.equal(entregas(entregue), 1)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('briefing de falha que entra inteiro no turno grava delivered uma vez, como antes', async () => {
  const { raiz, env } = await ambiente('omni-entrega-falha-inteira-')
  const sessionId = 'entrega-falha-inteira'
  try {
    await ativar(env, sessionId)
    await candidatoFalha(env.OMNI_HOME)

    const turno = texto(await tratarHook(turnoDeAutomacao(sessionId, PROMPT_COM_ESPACO), env))
    assert.match(turno, /<failure-dispatch-briefing>[\s\S]*<\/failure-dispatch-briefing>/u,
      'a fixture precisava de espaço para o briefing inteiro')
    assert.doesNotMatch(turno, /Saíram:[^.]*turn:automation/u)

    const job = (await lerAutomacaoFalhas(env.OMNI_HOME)).jobs[0]
    assert.equal(job.dispatchState, 'requested')
    assert.equal(job.dispatchBriefings, 1)
    const entregue = await delegacao(env.OMNI_HOME, job.delegationId)
    assert.equal(entregue.state, 'visible')
    assert.equal(entregas(entregue), 1)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('briefing de falha no PostToolUse da sessão principal entra e grava delivered uma vez', async () => {
  const { raiz, env } = await ambiente('omni-entrega-falha-ferramenta-')
  const sessionId = 'entrega-falha-ferramenta'
  try {
    await ativar(env, sessionId)
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt: PROMPT_COM_ESPACO }, env)
    await candidatoFalha(env.OMNI_HOME)

    const saida = texto(await tratarHook({
      hook_event_name: 'PostToolUse',
      session_id: sessionId,
      tool_name: 'Read',
      tool_use_id: 'entrega-ferramenta-1',
      tool_input: { file_path: 'sintetico.txt' }
    }, env))
    assert.match(saida, /failure-dispatch-required/u)

    const job = (await lerAutomacaoFalhas(env.OMNI_HOME)).jobs[0]
    const entregue = await delegacao(env.OMNI_HOME, job.delegationId)
    assert.equal(entregue.state, 'visible')
    assert.equal(entregas(entregue), 1)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

function git(repo, args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

async function candidatoMelhoria(casa, repo) {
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
}

test('melhoria passa pelo mesmo ponto: com entrega após a montagem, delivered só na confirmação', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-entrega-melhoria-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-entrega-melhoria-repo-'))
  const sessionId = 'entrega-melhoria'
  try {
    await candidatoMelhoria(casa, repo)

    const arbitragem = await contextoProximaAutomacaoClaude(casa, { sessionId, entregaAposMontagem: true })
    assert.equal(arbitragem.kind, 'improvement')
    assert.match(arbitragem.context, /implementation-dispatch-required/u)

    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'dispatch-required')
    const preparada = await delegacao(casa, job.delegationId)
    assert.equal(entregas(preparada), 0, 'delivered gravado antes de o turno ser montado')
    assert.equal(preparada.state, 'prepared')

    // Bloco fora do turno: nada de entrega; o job segue com o despacho pendente.
    await arbitragem.entrega.devolver()
    assert.equal(entregas(await delegacao(casa, job.delegationId)), 0)
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'dispatch-required')

    // Bloco no turno: a confirmação grava a entrega uma vez, e repetir não duplica.
    await arbitragem.entrega.confirmar()
    await arbitragem.entrega.confirmar()
    const entregue = await delegacao(casa, job.delegationId)
    assert.equal(entregue.state, 'visible')
    assert.equal(entregas(entregue), 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})
