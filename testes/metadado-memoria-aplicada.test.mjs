// 0.47.7: omniMetadata.memory.applied/appliedIds contam só a memória que entrou no texto final, pela
// mesma lista do registro do turno (natureza contexto-entregue). O que a rota recuperou fica em
// retrieved/retrievedIds. No turno de automação não interativo com despacho (0.47.6) o recuperável não
// entra no texto; antes o metadado ainda contava a memória recuperada como aplicada.
// Tudo em casa temporária, com memórias inventadas.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { sincronizarAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import { listarRegistrosTurno } from '../runtime/casa/loja-registro-turno.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lembrarExplicitamente } from '../runtime/memoria.mjs'

const MEMORIAS = [
  'O token de teste fictício é substituído só depois de validado no ambiente de exemplo.',
  'Antes de substituir o token fictício, rode o teste de token do ambiente de exemplo.',
  'O teste do token fictício usa a credencial de exemplo-alfa, nunca a real.'
]

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const memoriaDe = (saida) => saida?.hookSpecificOutput?.omniMetadata?.memory ?? {}
const entreguesNoRegistro = (registro) => registro.injetados
  .filter((item) => item.tipo === 'memoria' && item.natureza === 'contexto-entregue')
  .map((item) => item.id)

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-metadado-memoria-'))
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

async function candidataDeFalha(casa) {
  const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'tool-error', signature: 'hook recusou cd encadeado' }
  for (const run of [1, 2, 3]) await registrarFalha(casa, { ...falha, evidenceId: `metadado-run-${run}` })
  await sincronizarAutomacaoFalhas(casa)
}

test('turno de automação com despacho: memória recuperada e fora do texto não conta como aplicada', () => comCasa(async ({ raiz, env, casa }) => {
  const session_id = 'sessao-metadado-automacao'
  await candidataDeFalha(casa)
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const saida = await tratarHook({
    hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Teste o token antes de substituir.', cwd: raiz,
    agent_id: 'automacao-ociosa', agent_type: 'background-subagent'
  }, env)
  const texto = contextoDe(saida)
  assert.match(texto, /<failure-dispatch-briefing>[\s\S]*<\/failure-dispatch-briefing>/u, 'a fixture precisa do despacho')
  assert.ok(memoriaDe(saida).retrieved > 0, 'a fixture precisa de memória recuperada pela rota')
  assert.doesNotMatch(texto, /## RELEVANT CONFIRMED MEMORY/u)
  assert.equal(memoriaDe(saida).applied, 0, 'memória fora do texto contada como aplicada')
  assert.deepEqual(memoriaDe(saida).appliedIds, [])
  const registro = (await listarRegistrosTurno(casa, env)).at(-1)
  assert.deepEqual(entreguesNoRegistro(registro), memoriaDe(saida).appliedIds, 'metadado e registro do turno divergem')
}))

test('turno interativo: applied é a memória que entrou no texto e concorda com o registro do turno', () => comCasa(async ({ raiz, env, casa }) => {
  const session_id = 'sessao-metadado-dono'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Qual teste roda antes de substituir o token fictício?', cwd: raiz }, env)
  const texto = contextoDe(saida)
  const memoria = memoriaDe(saida)
  assert.ok(memoria.applied > 0, 'a fixture precisa de memória no texto')
  assert.match(texto, /## RELEVANT CONFIRMED MEMORY/u)
  // Sem corte, tudo o que a rota recuperou entrou: applied e retrieved coincidem, como antes.
  assert.deepEqual(memoria.appliedIds, memoria.retrievedIds)
  assert.equal(memoria.applied, memoria.appliedIds.length)
  const registro = (await listarRegistrosTurno(casa, env)).at(-1)
  assert.deepEqual(entreguesNoRegistro(registro), memoria.appliedIds, 'metadado e registro do turno divergem')
}))
