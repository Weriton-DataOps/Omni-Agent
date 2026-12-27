import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { montarContexto } from '../runtime/contexto.mjs'
import { lembrarExplicitamente, lerMemoria } from '../runtime/memoria.mjs'
import { ranquearMemorias } from '../runtime/recuperacao.mjs'
import { incluirProjeto, registroVazio } from '../runtime/percepcao/projetos.mjs'

const NOW = Date.parse('2026-08-25T12:00:00.000Z')

test('diretriz atual de comunicação vence hábito antigo frequente sem puxar preferências alheias', async () => {
  const shared = { type: 'preference', source: 'user-prompt-pipeline-v2', confidence: 0.95 }
  const result = await ranquearMemorias([
    memory('mem-antiga', 'Prefiro respostas curtas sempre.', { ...shared, usageCount: 900, updatedAt: '2026-08-20T00:00:00Z' }),
    memory('mem-atual', 'Prefiro textos curtos, mas longos quando importantes ou solicitados.', { ...shared, updatedAt: '2026-08-25T00:00:00Z' }),
    memory('mem-cafe', 'Prefiro café sem açúcar.', { ...shared, usageCount: 900 })
  ], { intent: 'Qual o resultado da tarefa?', now: NOW })
  assert.equal(result.ranked[0].memory.id, 'mem-atual')
  assert.ok(!result.ranked.some(item => item.memory.id === 'mem-cafe'))
})

test('diretrizes de comunicação distintas coexistem e a voz do canal fica fora do turno de texto', async () => {
  // Reprodução sintética da fila de 23–28/09: cada preferência nova expulsava a anterior.
  const direcao = { type: 'preference', source: 'explicit-plugin-command', confidence: 1 }
  const memorias = [
    memory('mem-curtos', 'Prefiro textos curtos e diretos, longos só quando necessário.', { ...direcao, updatedAt: '2026-08-21T00:00:00Z' }),
    memory('mem-mapas', 'Prefiro mapas antes de textos longos.', { ...direcao, updatedAt: '2026-08-22T00:00:00Z' }),
    memory('mem-idioma', 'Prefiro que tudo na tela venha em português: respostas e descrições.', { ...direcao, updatedAt: '2026-08-23T00:00:00Z' }),
    memory('mem-voz', 'Prefiro a voz aguda nos áudios do WhatsApp, jeito de conversa e nunca de quem lê um texto.', { ...direcao, updatedAt: '2026-08-24T00:00:00Z' })
  ]
  const texto = await ranquearMemorias(memorias, { intent: 'Qual o resultado da tarefa?', now: NOW })
  const ids = texto.ranked.map(entry => entry.memory.id)
  for (const id of ['mem-curtos', 'mem-mapas', 'mem-idioma']) assert.ok(ids.slice(0, 3).includes(id), `${id} perdeu a vaga fixa`)
  assert.ok(!ids.slice(0, 3).includes('mem-voz'))

  const voz = await ranquearMemorias(memorias, { intent: 'me responde em áudio no WhatsApp', now: NOW })
  assert.ok(voz.ranked.slice(0, 4).some(entry => entry.memory.id === 'mem-voz'))
})

test('sigla de duas letras conta como assunto', async () => {
  // Só a sigla separa as duas; sem ela, o desempate por id poria a do Saturno na frente.
  const result = await ranquearMemorias([
    memory('mem-xy', 'O Postgres do XY só aceita conexão da rede interna.'),
    memory('mem-saturno', 'O Postgres do Saturno só aceita conexão da rede interna.')
  ], { intent: 'o postgres do xy aceita conexão de fora?', now: NOW })
  assert.equal(result.ranked[0].memory.id, 'mem-xy')
})

test('o que o dono mandou gravar pesa pelo menos tanto quanto a captura automática', async () => {
  // G6 (S2): a captura automática grava o fato no projeto da pasta do turno; com escopo user ele seria escopo
  // pendente e ficaria fora de qualquer turno (recuperacao.mjs), e a comparação de peso não teria o que comparar.
  const pasta = 'C:\\casa\\projeto-alfa'
  const result = await ranquearMemorias([
    memory('mem-explicita', 'o plugin precisa de teste', { source: 'explicit-plugin-command', importance: 0.5 }),
    memory('mem-capturada', 'o plugin precisa de teste', { source: 'user-prompt-pipeline-v2', importance: 0.75, scope: { type: 'project', id: pasta }, projectId: pasta })
  ], { intent: 'teste do plugin', projectId: pasta, now: NOW })
  assert.deepEqual(result.ranked.map(entry => entry.memory.id).sort(), ['mem-capturada', 'mem-explicita'], 'as duas memórias precisam estar no turno para comparar o peso')
  const importancia = Object.fromEntries(result.ranked.map(entry => [entry.memory.id, entry.components.importance]))
  assert.ok(importancia['mem-explicita'] >= importancia['mem-capturada'])
})

function memory(id, text, overrides = {}) {
  return {
    id,
    type: 'semantic',
    scope: { type: 'user' },
    projectId: null,
    text,
    status: 'confirmed',
    confidence: 0.8,
    importance: 0.6,
    occurrences: 1,
    usageCount: 0,
    updatedAt: '2026-08-24T12:00:00.000Z',
    lastValidatedAt: '2026-08-24T12:00:00.000Z',
    expiresAt: null,
    ...overrides
  }
}

test('conceitos locais ligam mapa a diagrama sem chamada externa', async () => {
  const result = await ranquearMemorias(
    [memory('mem-diagrama', 'prefiro diagramas para visualizar escolhas', { type: 'preference' })],
    { intent: 'mostre um mapa do plano', now: NOW }
  )
  assert.equal(result.algorithm, 'hybrid-local-v1')
  assert.equal(result.ranked[0].memory.id, 'mem-diagrama')
  assert.ok(result.ranked[0].components.semantic > 0)
})

test('metadados fortes não promovem memória sem relação com a intenção', async () => {
  const result = await ranquearMemorias(
    [
      memory('mem-irrelevante', 'o café preferido é sem açúcar', {
        confidence: 1,
        importance: 1,
        occurrences: 20,
        usageCount: 30
      })
    ],
    { intent: 'como validar o plugin?', now: NOW }
  )
  assert.equal(result.ranked.length, 0)
  assert.deepEqual(result.excluded, [
    { id: 'mem-irrelevante', reason: 'below-intent-threshold' }
  ])
})

test('escopo de projeto diferente é excluído antes do ranking', async () => {
  const result = await ranquearMemorias(
    [
      memory('mem-projeto-certo', 'o projeto usa mapas', {
        scope: { type: 'project', id: 'omni' },
        projectId: 'omni'
      }),
      memory('mem-projeto-errado', 'o projeto usa mapas', {
        scope: { type: 'project', id: 'outro' },
        projectId: 'outro'
      })
    ],
    { intent: 'mapa do projeto', projectId: 'omni', now: NOW }
  )
  assert.deepEqual(result.ranked.map((entry) => entry.memory.id), ['mem-projeto-certo'])
  assert.deepEqual(result.excluded, [
    { id: 'mem-projeto-errado', reason: 'scope-mismatch' }
  ])
})

// EN5.3 (P5): o caminho deixou de ser a identidade do projeto. Pelo registro, a memória gravada no
// caminho de um PC entra no turno aberto no caminho de outro PC do mesmo projeto; o homônimo de pasta
// (outro projeto) continua excluído. Antes, a comparação de caminhos excluía a memória legítima.
test('escopo de projeto pelo registro: caminho de outro PC entra, homônimo de pasta fica excluído', async () => {
  let registro = registroVazio()
  registro = incluirProjeto(registro, { nome: 'Projeto Alfa', caminhos: [
    { maquina: 'pc-um', caminho: 'C:\\Projetos\\Alfa' },
    { maquina: 'pc-dois', caminho: '/home/dev/alfa' }
  ] }, { at: '2026-08-25T00:00:00.000Z' }).registro
  registro = incluirProjeto(registro, { nome: 'Projeto Beta', caminhos: [{ maquina: 'pc-um', caminho: 'D:\\Projetos\\Alfa' }] }, { at: '2026-08-25T00:00:00.000Z' }).registro
  const memorias = [
    memory('mem-certo', 'o projeto usa mapas', { scope: { type: 'project', id: 'C:\\Projetos\\Alfa\\' } }),
    memory('mem-por-id', 'o projeto usa mapas e trilhas', { scope: { type: 'project', id: 'projeto-projeto-alfa' } }),
    memory('mem-homonimo', 'o projeto usa mapas', { scope: { type: 'project', id: 'D:\\Projetos\\Alfa' } })
  ]
  const result = await ranquearMemorias(memorias, { intent: 'mapa do projeto', projectId: '/home/dev/alfa/src', registroProjetos: registro, now: NOW })
  assert.deepEqual(result.ranked.map(entry => entry.memory.id).sort(), ['mem-certo', 'mem-por-id'])
  assert.deepEqual(result.excluded, [{ id: 'mem-homonimo', reason: 'scope-mismatch' }])

  // turno num caminho que o registro não conhece: nada de projeto entra por parecença de caminho
  const desconhecido = await ranquearMemorias(memorias, { intent: 'mapa do projeto', projectId: 'C:\\Projetos\\Alfa-copia', registroProjetos: registro, now: NOW })
  assert.deepEqual(desconhecido.ranked, [])

  // sem registro (casa antiga), o comportamento legado segue: mesmo caminho, barras e caixa à parte
  const legado = await ranquearMemorias(memorias.slice(0, 1).concat(memorias[2]), { intent: 'mapa do projeto', projectId: 'c:/projetos/alfa', now: NOW })
  assert.deepEqual(legado.ranked.map(entry => entry.memory.id), ['mem-certo'])
})

test('recência, frequência, confiança e importância participam da ordem', async () => {
  const result = await ranquearMemorias(
    [
      memory('mem-fraca', 'o plugin precisa de teste', {
        confidence: 0.4,
        importance: 0.3,
        occurrences: 1,
        updatedAt: '2025-01-01T00:00:00.000Z',
        lastValidatedAt: '2025-01-01T00:00:00.000Z'
      }),
      memory('mem-forte', 'o plugin precisa de teste', {
        confidence: 1,
        importance: 0.9,
        occurrences: 8,
        usageCount: 4
      })
    ],
    { intent: 'teste do plugin', now: NOW }
  )
  assert.deepEqual(result.ranked.map((entry) => entry.memory.id), ['mem-forte', 'mem-fraca'])
  assert.ok(result.ranked[0].score > result.ranked[1].score)
})

test('fast é subconjunto do mesmo ranking deep e uso selecionado é contado', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omni-retrieval-'))
  try {
    const saved = await lembrarExplicitamente(
      home,
      'prefiro diagramas para visualizar escolhas',
      'preference'
    )
    const context = await montarContexto(home, { intent: 'mostre um mapa do plano' })
    const fast = context.retrieval.selected.fast.map((entry) => entry.id)
    const deep = context.retrieval.selected.deep.map((entry) => entry.id)
    assert.equal(context.schemaVersion, 4)
    assert.ok(fast.every((id) => deep.includes(id)))
    assert.equal(deep[0], saved.memory.id)
    assert.equal(JSON.stringify(context.retrieval).includes(saved.memory.text), false)

    const stored = await lerMemoria(home)
    assert.equal(stored.confirmed.find((item) => item.id === saved.memory.id).usageCount, 1)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
