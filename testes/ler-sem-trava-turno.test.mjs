// EN3.2 · Ler não grava no caminho quente do UserPromptSubmit (revisão do #43, item 3: latência perto do
// limite de 10 s do host). Com a trava do ciclo ocupada, o turno esperava três vezes a mesma trava em
// fila (observador, aprendizado e contexto da memória, cerca de 2 s cada) e chegava a 8,6 s numa cópia
// da casa e a 9,8 s em uso real. Dois desses só LEEM o ciclo: o contexto do turno e o aprendizado
// operacional. Aqui eles leem sem a trava (o gravador troca o arquivo inteiro por rename, então a
// leitura vê o ciclo anterior ou o novo) e sem regravar; quem grava continua esperando e falha fechado
// com o código estável. A trava fica segurada o teste inteiro: quem a tomasse lançaria.
//
// EN5.4 r5 · A trava do ciclo (OMNI_CICLO_TRAVA_OCUPADA no árbitro de automações). lerCicloOperacional
// também tomava a trava de escrita só para ler, e o árbitro lê o ciclo 3 a 4 vezes por evento do hook:
// com a CPU disputada, a fila passava dos 2 s da trava. Agora só toma a trava o leitor cuja migração de
// legado muda o conteúdo (o "leitor que regrava"), e ele relê o ciclo dentro dela.
//
// A trava sintética é a de um gravador vivo. A regra de lock velho de travar() remove a trava com mais
// de 10 s pelo mtime, e o gravador real não renova o mtime; por isso o teste controla a idade dela
// (travaViva: mtime agora) logo antes de cada asserção que depende dela estar ocupada. Sem isso, uma
// máquina lenta nas etapas anteriores envelhecia a trava no meio da espera do gravador, travar() a
// removia e o gravador gravava ("Missing expected rejection", 13,3 s contra 5,1 s normais).
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { contextoProximaAutomacaoClaude } from '../runtime/adaptador-claude-delegacao.mjs'
import { ativarAprendizadosOperacionais } from '../runtime/automacao-melhorias.mjs'
import { caminhoDoCiclo, lerCicloOperacional, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { montarContexto } from '../runtime/contexto.mjs'

const trava = (casa) => join(casa, 'runs', 'operational-cycle.lock')

async function travaViva(casa) {
  const agora = new Date()
  await utimes(trava(casa), agora, agora)
}

const LEGADO_EM = '2026-08-27T12:00:00.000Z'
// Ciclo com uma delegação legada fechada: a leitura a migra para archived, o conteúdo muda e quem lê
// precisa regravar.
function cicloLegado(eventos = []) {
  return `${JSON.stringify({
    schemaVersion: 1,
    store: { id: 'omni-local-operational-cycle', createdAt: LEGADO_EM, updatedAt: LEGADO_EM },
    sessions: [],
    delegations: [{
      id: 'delegation-legacy-closed',
      sessionFingerprint: 'a'.repeat(64),
      target: 'executor legado',
      promptSummary: 'Prompt legado',
      promptFingerprint: 'b'.repeat(64),
      state: 'closed',
      visiblePromptConfirmed: true,
      evidenceFingerprint: 'c'.repeat(64),
      resultSummary: 'Resultado legado',
      createdAt: LEGADO_EM,
      updatedAt: LEGADO_EM
    }],
    events: eventos,
    improvementCandidates: []
  }, null, 2)}\n`
}

test('com a trava do ciclo ocupada, o contexto do turno e o aprendizado leem sem esperar nem regravar; o gravador segue falhando fechado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-ler-sem-trava-'))
  try {
    await observarEvento(casa, { eventType: 'tool-success', sessionId: 'sessao-ler-sem-trava', evidenceId: 'evento-antes-da-trava', summary: 'antes da trava' })
    const ciclo = join(casa, 'runs', 'operational-cycle.json')
    const bytesAntes = await readFile(ciclo, 'utf8')
    const mtimeAntes = (await stat(ciclo)).mtimeMs
    await writeFile(trava(casa), 'gravador sintetico\n', { flag: 'wx' })

    let contexto = null
    await assert.doesNotReject(async () => {
      contexto = await montarContexto(casa, { intent: 'Onde paramos e qual é o próximo passo?' })
    }, 'o contexto do turno lê o ciclo sem a trava')
    assert.equal(typeof contexto?.routing?.selected, 'string', 'a projeção da memória saiu')
    let aprendizado = null
    await assert.doesNotReject(async () => {
      aprendizado = await ativarAprendizadosOperacionais(casa)
    }, 'o aprendizado lê as candidatas sem a trava')
    assert.deepEqual(aprendizado, { result: 'idle', memoryIds: [] })

    // EN5.4 r5: o leitor do ciclo em dia também não toma a trava (esta linha afirmava que ele a tomava e
    // falhava com ela ocupada: era o fixador do defeito). Quem toma a trava (o gravador, aqui, e o leitor
    // que regrava, no teste do ciclo legado abaixo) espera a trava inteira e falha fechado.
    await travaViva(casa)
    let lido = null
    await assert.doesNotReject(async () => {
      lido = await lerCicloOperacional(casa)
    }, 'o leitor do ciclo em dia não toma a trava de escrita')
    assert.deepEqual(lido.events.map((item) => item.summary), ['antes da trava'])
    await travaViva(casa)
    await assert.rejects(
      observarEvento(casa, { eventType: 'tool-success', sessionId: 'sessao-ler-sem-trava', evidenceId: 'evento-com-a-trava' }),
      { code: 'OMNI_CICLO_TRAVA_OCUPADA' }
    )
    assert.equal(await readFile(ciclo, 'utf8'), bytesAntes, 'ler não regravou o ciclo')
    assert.equal((await stat(ciclo)).mtimeMs, mtimeAntes)
  } finally {
    await rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})

test('com a trava do ciclo ocupada por um gravador, o árbitro de automações lê o ciclo sem esperar a trava; com ela livre, segue funcionando', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-arbitro-sem-trava-'))
  try {
    await observarEvento(casa, { eventType: 'tool-success', sessionId: 'sessao-arbitro', evidenceId: 'evento-antes-da-trava', summary: 'antes da trava' })
    const bytesAntes = await readFile(caminhoDoCiclo(casa), 'utf8')
    await writeFile(trava(casa), 'gravador sintetico\n', { flag: 'wx' })

    // O turno do dono (UserPromptSubmit) e a continuação de fila (PostToolUse): o árbitro só lê o ciclo.
    await travaViva(casa)
    let arbitragem = null
    await assert.doesNotReject(async () => {
      arbitragem = await contextoProximaAutomacaoClaude(casa, {
        sessionId: 'sessao-arbitro', hookEventName: 'UserPromptSubmit', interactiveOwnerSession: true, entregaAposMontagem: true
      })
    }, 'o árbitro lê o ciclo sem esperar a trava do gravador')
    assert.equal(arbitragem.context, null)
    await travaViva(casa)
    await assert.doesNotReject(async () => {
      arbitragem = await contextoProximaAutomacaoClaude(casa, {
        sessionId: 'sessao-arbitro', hookEventName: 'PostToolUse', onlyIfIdle: true, interactiveOwnerSession: true, entregaAposMontagem: true
      })
    }, 'a continuação de fila também lê sem esperar')
    assert.equal(arbitragem.context, null)
    assert.equal(await readFile(caminhoDoCiclo(casa), 'utf8'), bytesAntes, 'o árbitro não regravou o ciclo')

    // trava livre: o árbitro e o gravador seguem funcionando, e o gravador solta a trava
    await unlink(trava(casa))
    assert.equal((await contextoProximaAutomacaoClaude(casa, {
      sessionId: 'sessao-arbitro', hookEventName: 'PostToolUse', onlyIfIdle: true, interactiveOwnerSession: true, entregaAposMontagem: true
    })).context, null)
    await observarEvento(casa, { eventType: 'tool-success', sessionId: 'sessao-arbitro', evidenceId: 'evento-depois-da-trava', summary: 'depois da trava' })
    assert.deepEqual((await lerCicloOperacional(casa)).events.map((item) => item.summary), ['antes da trava', 'depois da trava'])
    await assert.rejects(stat(trava(casa)), { code: 'ENOENT' }, 'o gravador soltou a trava')
  } finally {
    await rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})

test('o leitor que regrava (ciclo legado) ainda toma a trava: falha fechado com ela ocupada e regrava migrado com ela livre', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-leitor-regrava-'))
  try {
    await mkdir(join(casa, 'runs'), { recursive: true })
    await writeFile(caminhoDoCiclo(casa), cicloLegado(), 'utf8')
    const bytesAntes = await readFile(caminhoDoCiclo(casa), 'utf8')
    await writeFile(trava(casa), 'gravador sintetico\n', { flag: 'wx' })
    await travaViva(casa)
    await assert.rejects(lerCicloOperacional(casa), { code: 'OMNI_CICLO_TRAVA_OCUPADA' })
    assert.equal(await readFile(caminhoDoCiclo(casa), 'utf8'), bytesAntes, 'sem a trava, nada foi regravado')

    await unlink(trava(casa))
    assert.equal((await lerCicloOperacional(casa)).delegations[0].state, 'archived')
    const noDisco = JSON.parse(await readFile(caminhoDoCiclo(casa), 'utf8'))
    assert.equal(noDisco.delegations[0].state, 'archived', 'com a trava livre, a migração foi regravada')
  } finally {
    await rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})

test('o leitor que regrava relê o ciclo dentro da trava e não apaga o que o gravador escreveu enquanto ele esperava', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-leitor-rele-'))
  try {
    await mkdir(join(casa, 'runs'), { recursive: true })
    await writeFile(caminhoDoCiclo(casa), cicloLegado(), 'utf8')
    await writeFile(trava(casa), 'gravador sintetico\n', { flag: 'wx' })
    await travaViva(casa)
    // O leitor começa com a trava ocupada e fica esperando por ela.
    const pendente = lerCicloOperacional(casa)
    pendente.catch(() => undefined)
    // O gravador, dono da trava, troca o ciclo (ainda legado) por um com um evento novo e solta a trava.
    const temporario = `${caminhoDoCiclo(casa)}.gravador`
    await writeFile(temporario, cicloLegado([{ id: 'event-escrito-pelo-gravador', eventType: 'tool-success', summary: 'escrito com a trava' }]), 'utf8')
    await rename(temporario, caminhoDoCiclo(casa))
    await unlink(trava(casa))

    const lido = await pendente
    assert.deepEqual(lido.events.map((item) => item.id), ['event-escrito-pelo-gravador'])
    const noDisco = JSON.parse(await readFile(caminhoDoCiclo(casa), 'utf8'))
    assert.deepEqual(noDisco.events.map((item) => item.id), ['event-escrito-pelo-gravador'], 'a regravação partiu do ciclo lido dentro da trava')
    assert.equal(noDisco.delegations[0].state, 'archived')
  } finally {
    await rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})
