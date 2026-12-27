import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { montarContexto } from '../runtime/contexto.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'
import { processarExperiencia } from '../runtime/pipeline-memoria.mjs'
import { ranquearMemorias } from '../runtime/recuperacao.mjs'

// G6 (defeitos S1 e S2 da 0.47.0, reproduzidos na cópia da casa com os prompts reais do transcrito).
// S1: a preferência de assunto específico ("ainda não está no Manual", governança no kit de dados) ganhava a
// vaga fixa de comprimento da via expressa só por conter "resposta" e entrava em todo turno.
// S2: objetivo e fato de outro projeto, gravados pela captura automática como do dono (scope user), entravam
// nos turnos do Omni; o hook gravava assim tudo o que nascia em qualquer pasta.

const NOW = Date.parse('2026-12-27T12:00:00.000Z')
const OMNI = 'C:\\Users\\wp.santos\\Documents\\Omni'
const REENGENHARIA = 'c:\\Users\\wp.santos\\Documents\\Reengenharia_station_growth'
const TEXTO_MANUAL = 'Se ele perguntar, a resposta é "ainda não está no Manual; - não quero esperar perguntar, só se formor falar de governaça no kit de dados'

function memory(id, text, overrides = {}) {
  return {
    id,
    type: 'semantic',
    scope: { type: 'user' },
    projectId: null,
    text,
    status: 'confirmed',
    confidence: 0.95,
    importance: 0.75,
    occurrences: 1,
    usageCount: 0,
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    lastValidatedAt: '2026-12-01T12:00:00.000Z',
    expiresAt: null,
    ...overrides
  }
}

const preferencia = { type: 'preference', source: 'user-prompt-pipeline-v2' }

function memoriasDoCaso() {
  return [
    // A direção real de comprimento, mais antiga, e a preferência de assunto específico, mais nova.
    memory('mem-curtos', 'Prefiro textos curtos e direcionados à resolução da tarefa, mas longos quando forem necessários.', {
      ...preferencia, createdAt: '2026-09-23T11:31:27.414Z'
    }),
    memory('mem-manual', TEXTO_MANUAL, { ...preferencia, createdAt: '2026-12-09T14:26:13.478Z' }),
    // Memórias de dois projetos: as do Reengenharia como a casa as tem (scope user, captura automática).
    memory('mem-reeng-caminho', `Projeto Reengenharia_station_growth: ${REENGENHARIA}`, { source: 'runtime-verified-workspace', confidence: 1, importance: 0.9 }),
    memory('mem-reeng-objetivo', 'o objetivo é fazer o casamento do que é atendido no station com o que é lançado no esolution', {
      type: 'objective', source: 'user-prompt-pipeline-v2'
    }),
    memory('mem-omni-objetivo', 'o objetivo do projeto é que a memória do Omni entre só no turno do projeto certo', {
      type: 'objective', source: 'daily-activity-scan-v1', scope: { type: 'project', id: OMNI }, projectId: OMNI
    }),
    // Fato que o dono gravou por comando explícito continua do dono.
    memory('mem-explicita', 'O Omni é o ponto único de autorização entre os projetos e as sessões.', { source: 'explicit-plugin-command' })
  ]
}

const ids = (resultado) => resultado.ranked.map((entrada) => entrada.memory.id)
const motivo = (resultado, id) => resultado.excluded.find((item) => item.id === id)?.reason

test('G6 S1: preferência de assunto específico não entra em turno sem relação; a direção de comprimento volta à vaga', async () => {
  const resultado = await ranquearMemorias(memoriasDoCaso(), {
    intent: 'qual o status da missão e a latência do hook agora?',
    projectId: OMNI,
    now: NOW
  })
  assert.ok(!ids(resultado).includes('mem-manual'), 'a preferência do Manual entrou num turno sem relação')
  assert.equal(motivo(resultado, 'mem-manual'), 'below-intent-threshold')
  assert.ok(ids(resultado).includes('mem-curtos'), 'a direção real de comprimento perdeu a vaga fixa')
})

test('G6 S1: no turno do assunto a preferência entra pelo assunto, dentro das vagas da deep', async () => {
  const resultado = await ranquearMemorias(memoriasDoCaso(), {
    intent: 'como fica a governança no kit de dados? o que respondo se perguntarem do Manual?',
    projectId: OMNI,
    now: NOW
  })
  const posicao = ids(resultado).indexOf('mem-manual')
  assert.ok(posicao >= 0 && posicao < resultado.limits.deep, `posição ${posicao}`)
  assert.ok(resultado.ranked[posicao].intentMatch >= 0.1)
})

test('G6 S2: memória de outro projeto gravada como do dono não entra no turno do Omni; a do Omni e a explícita entram', async () => {
  const resultado = await ranquearMemorias(memoriasDoCaso(), {
    intent: 'qual o objetivo do projeto e onde fica a pasta do projeto? o Omni é o ponto único de autorização?',
    projectId: OMNI,
    now: NOW
  })
  for (const id of ['mem-reeng-caminho', 'mem-reeng-objetivo']) {
    assert.ok(!ids(resultado).includes(id), `${id} entrou no turno do Omni`)
    assert.equal(motivo(resultado, id), 'scope-pending')
  }
  assert.ok(ids(resultado).includes('mem-omni-objetivo'))
  assert.ok(ids(resultado).includes('mem-explicita'))
})

test('G6 S2: escopo desconhecido só vale em turno sem projeto', async () => {
  const resultado = await ranquearMemorias(memoriasDoCaso(), {
    intent: 'qual o objetivo do casamento do station com o esolution?',
    now: NOW
  })
  assert.ok(ids(resultado).includes('mem-reeng-objetivo'))
})

test('G6 S2: o hook grava objetivo no projeto da pasta do turno e preferência segue do dono', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g6-escopo-'))
  try {
    const objetivo = 'O objetivo é fazer o casamento do que é atendido no station com o que é lançado no esolution.'
    const preferenciaDoDono = 'Prefiro respostas curtas e diretas em todos os projetos.'
    await processarExperiencia(casa, objetivo, { cwd: REENGENHARIA, sessionId: 'sessao-g6' })
    await processarExperiencia(casa, preferenciaDoDono, { cwd: REENGENHARIA, sessionId: 'sessao-g6' })
    const memoria = await lerMemoria(casa)
    const gravado = (texto) => memoria.confirmed.find((item) => item.text === texto)
    assert.deepEqual(gravado(objetivo)?.scope, { type: 'project', id: REENGENHARIA })
    assert.deepEqual(gravado(preferenciaDoDono)?.scope, { type: 'user' })

    // Ponta a ponta: o objetivo gravado na pasta do Reengenharia não chega ao turno do Omni, e chega ao dele.
    const pedido = 'qual é o objetivo do casamento do station com o esolution?'
    const textoDaMemoria = (contexto) => JSON.stringify(contexto.projections)
    const noOmni = await montarContexto(casa, { intent: pedido, projectId: OMNI, environmentId: OMNI })
    const noReengenharia = await montarContexto(casa, { intent: pedido, projectId: REENGENHARIA, environmentId: REENGENHARIA })
    assert.ok(!textoDaMemoria(noOmni).includes('casamento'), 'o objetivo do Reengenharia entrou no turno do Omni')
    assert.ok(textoDaMemoria(noReengenharia).includes('casamento'), 'o objetivo sumiu do turno do próprio projeto')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('G6 S2: sem pasta no turno, o objetivo segue sem projeto, como antes', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g6-escopo-'))
  try {
    const objetivo = 'O objetivo é publicar o relatório semanal toda segunda de manhã.'
    await processarExperiencia(casa, objetivo, { sessionId: 'sessao-g6' })
    const memoria = await lerMemoria(casa)
    assert.deepEqual(memoria.confirmed.find((item) => item.text === objetivo)?.scope, { type: 'user' })
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
