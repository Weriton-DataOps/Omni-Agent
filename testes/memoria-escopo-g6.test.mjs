import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { montarContexto } from '../runtime/contexto.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { lerRegistroProjetos, registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { processarExperiencia } from '../runtime/pipeline-memoria.mjs'
import { ranquearMemorias } from '../runtime/recuperacao.mjs'

// G6 (defeitos S1 e S2 da 0.47.0), com dados sintéticos da mesma forma dos que reproduziram o defeito.
// S1: uma preferência de assunto específico (o que responder sobre um tema estreito) ganhava a vaga fixa de
// comprimento da via expressa só por conter "resposta" e entrava em todo turno.
// S2: objetivo e fato de outro projeto, gravados pela captura automática como do dono (scope user), entravam
// nos turnos de qualquer projeto; o hook gravava assim tudo o que nascia em qualquer pasta.

const NOW = Date.parse('2026-12-27T12:00:00.000Z')
const ALFA = 'C:\\casa\\projeto-alfa'
const BETA = 'C:\\casa\\projeto-beta'
// Preferência de assunto específico: tem "resposta" e nenhuma palavra de tamanho.
const TEXTO_ASSUNTO = 'Sobre o catálogo de peças, a resposta padrão é que ele segue em revisão; só trate disso quando o assunto for o inventário do depósito.'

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
    memory('mem-curtos', 'Prefiro respostas curtas e objetivas, com mais detalhe só quando a tarefa pedir.', {
      ...preferencia, createdAt: '2026-09-01T10:00:00.000Z'
    }),
    memory('mem-assunto', TEXTO_ASSUNTO, { ...preferencia, createdAt: '2026-12-01T10:00:00.000Z' }),
    // Memórias de dois projetos: as do Beta como a casa as tinha (scope user, captura automática).
    memory('mem-beta-caminho', `Projeto projeto-beta: ${BETA}`, { source: 'runtime-verified-workspace', confidence: 1, importance: 0.9 }),
    memory('mem-beta-objetivo', 'o objetivo é conciliar os pedidos do balcão com as notas do sistema fiscal', {
      type: 'objective', source: 'user-prompt-pipeline-v2'
    }),
    memory('mem-alfa-objetivo', 'o objetivo do projeto é que a memória do agente entre só no turno do projeto certo', {
      type: 'objective', source: 'daily-activity-scan-v1', scope: { type: 'project', id: ALFA }, projectId: ALFA
    }),
    // Fato que o dono gravou por comando explícito continua do dono.
    memory('mem-explicita', 'O agente é o ponto único de autorização entre os projetos e as sessões.', { source: 'explicit-plugin-command' })
  ]
}

const ids = (resultado) => resultado.ranked.map((entrada) => entrada.memory.id)
const motivo = (resultado, id) => resultado.excluded.find((item) => item.id === id)?.reason

test('G6 S1: preferência de assunto específico não entra em turno sem relação; a direção de comprimento volta à vaga', async () => {
  const resultado = await ranquearMemorias(memoriasDoCaso(), {
    intent: 'qual o status da missão e a latência do hook agora?',
    projectId: ALFA,
    now: NOW
  })
  assert.ok(!ids(resultado).includes('mem-assunto'), 'a preferência de assunto específico entrou num turno sem relação')
  assert.equal(motivo(resultado, 'mem-assunto'), 'below-intent-threshold')
  assert.ok(ids(resultado).includes('mem-curtos'), 'a direção real de comprimento perdeu a vaga fixa')
})

test('G6 S1: no turno do assunto a preferência entra pelo assunto, dentro das vagas da deep', async () => {
  const resultado = await ranquearMemorias(memoriasDoCaso(), {
    intent: 'como fica o inventário do depósito? o que respondo se perguntarem do catálogo de peças?',
    projectId: ALFA,
    now: NOW
  })
  const posicao = ids(resultado).indexOf('mem-assunto')
  assert.ok(posicao >= 0 && posicao < resultado.limits.deep, `posição ${posicao}`)
  assert.ok(resultado.ranked[posicao].intentMatch >= 0.1)
})

test('G6 S2: memória de outro projeto gravada como do dono não entra no turno do Alfa; a do Alfa e a explícita entram', async () => {
  const resultado = await ranquearMemorias(memoriasDoCaso(), {
    intent: 'qual o objetivo do projeto e onde fica a pasta do projeto? o agente é o ponto único de autorização?',
    projectId: ALFA,
    now: NOW
  })
  for (const id of ['mem-beta-caminho', 'mem-beta-objetivo']) {
    assert.ok(!ids(resultado).includes(id), `${id} entrou no turno do Alfa`)
    assert.equal(motivo(resultado, id), 'scope-pending')
  }
  assert.ok(ids(resultado).includes('mem-alfa-objetivo'))
  assert.ok(ids(resultado).includes('mem-explicita'))
})

// Revisão do G6: escopo desconhecido não vira global por padrão. Turno sem projeto é ausência de foco (hook sem
// cwd, CLI, roteiros) ou registro que não resolveu, e não pedido de tudo.
test('G6 S2: turno sem foco não recebe memória pendente de nenhuma origem; o global do dono segue', async () => {
  const memorias = [
    ...memoriasDoCaso(),
    // Segunda origem do pendente: a varredura diária, sem cwd na atividade, gravou um episódio do Alfa como do dono.
    memory('mem-alfa-episodio', 'ontem o empacotamento do painel de estoque quebrou no passo de assinar o instalador', {
      type: 'episodic', source: 'daily-activity-scan-v1'
    })
  ]
  const intent = 'qual o objetivo de conciliar os pedidos do balcão com o sistema fiscal, onde fica a pasta do projeto-beta e o que quebrou ontem no empacotamento do painel de estoque? o agente é o ponto único de autorização?'
  for (const consulta of [{ intent, now: NOW }, { intent, now: NOW, registroProjetos: null, projectId: undefined }]) {
    const resultado = await ranquearMemorias(memorias, consulta)
    for (const id of ['mem-beta-objetivo', 'mem-beta-caminho', 'mem-alfa-episodio']) {
      assert.ok(!ids(resultado).includes(id), `${id} (escopo pendente) entrou num turno sem foco`)
      assert.equal(motivo(resultado, id), 'scope-pending')
    }
    assert.ok(ids(resultado).includes('mem-explicita'), 'o fato gravado pelo dono por comando explícito saiu do turno')
  }
})

test('G6 S2: consulta explícita pelo ID do registro traz a memória do projeto pedido, sem foco; o pendente continua fora', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g6-escopo-'))
  try {
    const maquina = maquinaDoContrato()
    await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina, caminho: ALFA }] })
    await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina, caminho: BETA }] })
    const doBeta = 'O objetivo é conciliar os pedidos do balcão com as notas do sistema fiscal.'
    const doAlfa = 'O objetivo é conciliar os pedidos do balcão com o estoque do painel de vendas.'
    const pendente = 'O objetivo é conciliar os pedidos do balcão com a planilha de comissões.'
    await processarExperiencia(casa, doBeta, { cwd: BETA, sessionId: 'sessao-g6' })
    await processarExperiencia(casa, doAlfa, { cwd: ALFA, sessionId: 'sessao-g6' })
    await processarExperiencia(casa, pendente, { sessionId: 'sessao-g6' })
    const registroProjetos = await lerRegistroProjetos(casa)
    const beta = registroProjetos.projetos.find((projeto) => projeto.nome === 'Beta')?.id
    assert.ok(beta, 'controle: o Beta está no registro')
    const pedido = `consulte ${beta}: qual é o objetivo de conciliar os pedidos do balcão?`
    const texto = (contexto) => JSON.stringify(contexto.projections)
    const consulta = await montarContexto(casa, { intent: pedido, registroProjetos, projetosSolicitados: [beta] })
    assert.ok(texto(consulta).includes('sistema fiscal'), 'a memória do projeto pedido pelo ID do registro não entrou na consulta')
    assert.ok(!texto(consulta).includes('painel de vendas'), 'a memória de um projeto não pedido entrou na consulta')
    assert.ok(!texto(consulta).includes('planilha de comissões'), 'a memória de escopo pendente entrou na consulta')
    // Sem a consulta explícita, o mesmo turno sem foco não recebe nenhuma das três.
    const semConsulta = await montarContexto(casa, { intent: pedido, registroProjetos })
    for (const trecho of ['sistema fiscal', 'painel de vendas', 'planilha de comissões']) {
      assert.ok(!texto(semConsulta).includes(trecho), `"${trecho}" entrou no turno sem foco e sem consulta`)
    }
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('G6 S2: o hook grava objetivo no projeto da pasta do turno e preferência segue do dono', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g6-escopo-'))
  try {
    const objetivo = 'O objetivo é conciliar os pedidos do balcão com as notas do sistema fiscal.'
    const preferenciaDoDono = 'Prefiro respostas curtas e diretas em todos os projetos.'
    await processarExperiencia(casa, objetivo, { cwd: BETA, sessionId: 'sessao-g6' })
    await processarExperiencia(casa, preferenciaDoDono, { cwd: BETA, sessionId: 'sessao-g6' })
    const memoria = await lerMemoria(casa)
    const gravado = (texto) => memoria.confirmed.find((item) => item.text === texto)
    assert.deepEqual(gravado(objetivo)?.scope, { type: 'project', id: BETA })
    assert.deepEqual(gravado(preferenciaDoDono)?.scope, { type: 'user' })

    // Ponta a ponta: o objetivo gravado na pasta do Beta não chega ao turno do Alfa, e chega ao dele.
    const pedido = 'qual é o objetivo de conciliar os pedidos do balcão com o sistema fiscal?'
    const textoDaMemoria = (contexto) => JSON.stringify(contexto.projections)
    const noAlfa = await montarContexto(casa, { intent: pedido, projectId: ALFA, environmentId: ALFA })
    const noBeta = await montarContexto(casa, { intent: pedido, projectId: BETA, environmentId: BETA })
    assert.ok(!textoDaMemoria(noAlfa).includes('conciliar'), 'o objetivo do Beta entrou no turno do Alfa')
    assert.ok(textoDaMemoria(noBeta).includes('conciliar'), 'o objetivo sumiu do turno do próprio projeto')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('G6 S2: sem pasta no turno, o objetivo segue sem projeto, como antes, e não entra no turno sem foco', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g6-escopo-'))
  try {
    const objetivo = 'O objetivo é publicar o relatório semanal toda segunda de manhã.'
    await processarExperiencia(casa, objetivo, { sessionId: 'sessao-g6' })
    const memoria = await lerMemoria(casa)
    assert.deepEqual(memoria.confirmed.find((item) => item.text === objetivo)?.scope, { type: 'user' })
    // Ponta a ponta: o turno sem pasta (ausência de foco) não recebe o objetivo de escopo pendente.
    const contexto = await montarContexto(casa, { intent: 'qual o objetivo de publicar o relatório semanal?' })
    assert.ok(!JSON.stringify(contexto.projections).includes('relatório semanal'), 'o objetivo de escopo pendente entrou no turno sem foco')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
