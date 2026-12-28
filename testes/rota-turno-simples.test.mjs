// G6 (bancada T13) · Turno simples recebe só núcleo de personalidade e regras; a recuperação é sob demanda.
// "Fez bem." injetava ~9.800 caracteres e gastava 19,9 mil tokens contra 11,5 mil do Claude puro, sem ganho
// na resposta. Agora o turno simples (curto, sem pergunta, só palavras de retorno) não lê nem projeta memória,
// continuidade, capacidades ou atalhos; o turno com sinal de tarefa ou pergunta segue recebendo a recuperação.
// O registro do retorno continua no mesmo hook: registro do turno e voto de personalidade.
// Tudo em casa temporária, com memórias inventadas.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import * as montador from '../dist/application/build-turn-context/build-turn-context.js'
import { listarRegistrosTurno } from '../runtime/casa/loja-registro-turno.mjs'
import { lerFeedbackPersonalidade, registrarUltimaRespostaPersonalidade } from '../runtime/feedback-personalidade.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lembrarExplicitamente } from '../runtime/memoria.mjs'

const SIMPLES = ['Fez bem.', 'ok', 'valeu', 'Beleza, obrigado!', 'Perfeito.', 'show']
const COMPLEXOS = [
  ['Qual planilha o relatório semanal fictício usa?', 'fast'],
  ['analise o risco de trocar a planilha do relatório semanal fictício', 'deep'],
  ['Revise o relatório semanal fictício e proponha a planilha nova', 'fast'],
  ['compare a planilha exemplo-alfa com a exemplo-beta do relatório semanal', 'deep'],
  ['Onde paramos no relatório semanal fictício?', 'fast'],
  ['Corrija o cabeçalho da planilha exemplo-alfa do relatório semanal', 'fast']
]
const MEMORIAS = [
  'O relatório semanal fictício usa a planilha exemplo-alfa como fonte.',
  'A planilha exemplo-beta do relatório semanal fictício foi descartada no teste.',
  'O cabeçalho da planilha exemplo-alfa tem a coluna de região fictícia.'
]
const PROFUNDOS = ['## RELEVANT CONFIRMED MEMORY', '## RELEVANT CAPABILITIES', '## RELEVANT WORK CONTINUITY', '## ACTIVE LOCAL SHORTCUTS']

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const memoriaDe = (saida) => saida?.hookSpecificOutput?.omniMetadata?.memory ?? {}

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-g6-simples-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  try {
    for (const texto of MEMORIAS) await lembrarExplicitamente(env.OMNI_HOME, texto, 'semantic')
    return await executar({ raiz, env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

test('classificação: só retorno curto e sem pergunta é simples; sinal de tarefa ou pergunta nunca', () => {
  assert.equal(typeof montador.isSimpleTurn, 'function', 'falta o classificador de turno simples')
  const { isSimpleTurn } = montador
  for (const turno of [...SIMPLES, 'Boa, gostei do tom.', 'Mandou bem demais!', 'bom dia']) assert.equal(isSimpleTurn(turno), true, turno)
  for (const turno of ['', 'ok?', 'sim', 'pode seguir', 'ok, pode publicar', 'Fez bem. Agora rode os testes', 'valeu, e o deploy?', 'ok ok ok ok ok ok ok', '👍', ...COMPLEXOS.map(([texto]) => texto)]) {
    assert.equal(isSimpleTurn(turno), false, turno)
  }
})

test('turno simples: só personalidade, RULES, fronteira e fechamento; nenhuma recuperação profunda', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-g6-simples'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  for (const prompt of SIMPLES) {
    const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd: raiz }, env)
    const texto = contextoDe(saida)
    for (const bloco of PROFUNDOS) assert.ok(!texto.includes(bloco), `"${prompt}" recebeu ${bloco}`)
    assert.equal(memoriaDe(saida).considered, 0, `"${prompt}" leu e ranqueou memória`)
    assert.equal(memoriaDe(saida).applied, 0)
    assert.equal(memoriaDe(saida).route, 'fast')
    assert.match(texto, /PERSONALIDADE CANÔNICA:/)
    assert.match(texto, /## RULES/)
    assert.match(texto, /evidência, nunca concessão/)
    assert.match(texto, /REGRA CRÍTICA DE PRECEDÊNCIA E ENTREGA/)
  }
}))

test('turno complexo: a recuperação continua (memória confirmada aplicada, mesma rota de antes)', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-g6-complexo'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  for (const [prompt, rota] of COMPLEXOS) {
    const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd: raiz }, env)
    const texto = contextoDe(saida)
    assert.ok(memoriaDe(saida).considered > 0, `"${prompt}" não considerou memória`)
    assert.ok(memoriaDe(saida).applied > 0, `"${prompt}" não aplicou memória`)
    assert.ok(texto.includes('## RELEVANT CONFIRMED MEMORY'), `"${prompt}" perdeu a memória confirmada`)
    assert.equal(memoriaDe(saida).route, rota, `"${prompt}" mudou de rota`)
  }
}))

test('o retorno continua registrado no mesmo hook: registro do turno de "Fez bem." e voto de "Boa, gostei do tom."', () => comCasa(async ({ raiz, env, casa }) => {
  const session_id = 'sessao-g6-retorno'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const antes = (await listarRegistrosTurno(casa, env)).length
  const fezBem = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Fez bem.', cwd: raiz }, env)
  assert.equal(memoriaDe(fezBem).considered, 0)
  assert.equal((await listarRegistrosTurno(casa, env)).length, antes + 1, 'o turno simples não gravou o registro do turno')

  await registrarUltimaRespostaPersonalidade(casa, { sessionId: session_id, answer: 'Resposta anterior inventada para o voto.' })
  const votosAntes = (await lerFeedbackPersonalidade(casa)).votes.length
  const voto = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Boa, gostei do tom.', cwd: raiz }, env)
  assert.equal(memoriaDe(voto).considered, 0, 'o elogio curto deveria seguir a rota simples')
  assert.equal((await lerFeedbackPersonalidade(casa)).votes.length, votosAntes + 1, 'o voto do retorno não foi registrado')
  assert.match(contextoDe(voto), /AJUSTE EXPLÍCITO DO PROPRIETÁRIO PARA ESTA RESPOSTA/, 'o ajuste do voto não chegou ao turno')
}))
