import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { gravarMissoes } from '../runtime/casa/loja-operacao.mjs'
import { lerCicloOperacional, observarEvento, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { montarContexto } from '../runtime/contexto.mjs'
import { sincronizarAprendizadoOperacional } from '../runtime/sincronizacao-aprendizado-operacional.mjs'
import { caminhoDasCandidatas, sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

// Casa temporária; o banco mora em <casa>\casa (env sem OMNI_CASA_BANCO).
async function comCasa(uso) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-sync-missoes-'))
  const antes = process.env.OMNI_CASA_BANCO
  delete process.env.OMNI_CASA_BANCO
  try {
    return await uso(casa)
  } finally {
    if (antes !== undefined) process.env.OMNI_CASA_BANCO = antes
    await rm(casa, { recursive: true, force: true })
  }
}

const missoesNoBanco = (casa) => comBancoDaCasa(casa, 'omni', (db) =>
  db.prepare('SELECT id, objetivo, estado FROM missoes ORDER BY id').all().map((linha) => ({ ...linha })), {})
const eventosNoBanco = (casa, id) => comBancoDaCasa(casa, 'omni', (db) =>
  db.prepare('SELECT tipo FROM missao_eventos WHERE missao_id = ? ORDER BY em').all(id).map((linha) => linha.tipo), {})
const fechadaEm = (casa, id) => comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT fechada_em FROM missoes WHERE id = ?').get(id)?.fechada_em, {})

test('missões do ciclo local vão para o omni.db e o contexto lê de volta as ativas', async () => {
  await comCasa(async (casa) => {
    await observarEvento(casa, { eventType: 'user-prompt', sessionId: 'sessao-1', summary: 'plano 1 da F2', objective: 'fechar a F2 do Omni' }, { at: '2026-11-09T12:00:00.000Z' })
    const ciclo = await lerCicloOperacional(casa)
    const id = `mission-${ciclo.sessions[0].id.replace(/^session-/, '')}`

    const r = await sincronizarMissoesDuraveis(casa)
    assert.equal(r.result, 'synced')
    assert.equal(r.missions, 1)
    assert.deepEqual(missoesNoBanco(casa), [{ id, objetivo: 'fechar a F2 do Omni', estado: 'in-progress' }])

    const segunda = await sincronizarMissoesDuraveis(casa)
    assert.equal(segunda.duplicadas, 1)

    // Só o banco conhece esta missão, e ela é a mais recente: se o contexto a mostra, leu do banco.
    // EN5.3: a missão pertence à sessão viva (payload.sessionId) e o turno é dessa sessão; sem vínculo, não
    // entra por recência (o negativo abaixo prova que o escopo vale também para o que vem do banco).
    // EN5.5 (foco): a missão da própria sessão ordena antes da recência, então a prova de leitura do banco é a
    // MESMA missão (mesmo ID) numa versão mais nova que só o banco tem (como se outra máquina a atualizasse).
    comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, [{
      id, objective: 'objetivo que só o banco conhece', state: 'in-progress', priority: 70,
      // EN5.5 (rodada 3, a): mesma geração e mesmo escritor; corpo sem geração sobre linha com geração é recusado.
      payload: { sessionId: ciclo.sessions[0].id, generation: 1 },
      createdAt: '2026-11-09T12:30:00.000Z', updatedAt: '2026-11-09T13:00:00.000Z', closedAt: null
    }]), {})
    // EN5.5 (K1): o turno usa o relógio do cenário (11/2026); com o relógio de hoje a missão estaria dormente.
    const contexto = await montarContexto(casa, { intent: 'qual o objetivo agora?', sessionId: 'sessao-1', agora: '2026-11-09T14:00:00.000Z' })
    assert.ok(JSON.stringify(contexto).includes('objetivo que só o banco conhece'), 'a missão ativa do banco chega ao contexto')
    const semSessao = await montarContexto(casa, { intent: 'qual o objetivo agora?', agora: '2026-11-09T14:00:00.000Z' })
    assert.ok(!JSON.stringify(semSessao).includes('objetivo que só o banco conhece'), 'sem sessão nem projeto, a missão não entra por recência')
  })
})

// EN5.5 (K9): antes, a missão ativa fora do ciclo e criada antes da sessão mais antiga era cancelada com
// evento reconciled (1.198 cancelamentos por poda). Agora nada é encerrado por silêncio, idade ou poda: ela
// segue ativa e vira candidata com motivo, na contagem do retorno e no arquivo da casa. Datas relativas ao
// relógio passado à sincronização, para o teste não envelhecer.
test('K9: a sincronização não encerra a missão podada nem a parada; as duas viram candidatas com motivo, no retorno e no arquivo', async () => {
  await comCasa(async (casa) => {
    const agoraMs = Date.now()
    const antes = (dias) => new Date(agoraMs - dias * 86_400_000).toISOString()
    const agora = new Date(agoraMs).toISOString()
    await observarEvento(casa, { eventType: 'user-prompt', sessionId: 'sessao-parada', summary: 'passo', objective: 'objetivo parado há 31 dias' }, { at: antes(31) })
    await observarEvento(casa, { eventType: 'user-prompt', sessionId: 'sessao-viva', summary: 'passo', objective: 'objetivo vivo' }, { at: antes(1 / 24) })
    const ciclo = await lerCicloOperacional(casa)
    const idDe = (inicio) => `mission-${ciclo.sessions.find((s) => s.startedAt === inicio).id.replace(/^session-/, '')}`
    const idParada = idDe(antes(31))
    const idViva = idDe(antes(1 / 24))
    comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, [{
      id: 'mission-fantasma', objective: 'missão que o arquivo já podou', state: 'in-progress', priority: 70, payload: {},
      createdAt: antes(40), updatedAt: antes(2), closedAt: null
    }]), {})

    let r
    try {
      r = await sincronizarMissoesDuraveis(casa, { agora })
    } catch (erro) {
      assert.fail(`a sincronização lançou: ${erro?.stack ?? erro}`)
    }
    assert.equal(r.candidatas, 2, 'a podada e a parada precisam ser contadas como candidatas')
    assert.equal(r.encerradas, undefined, 'a sincronização não encerra mais nada')
    const fantasma = missoesNoBanco(casa).find((m) => m.id === 'mission-fantasma')
    assert.equal(fantasma.estado, 'in-progress', 'a poda cancelou a missão fora do ciclo')
    assert.equal(missoesNoBanco(casa).find((m) => m.id === idParada)?.estado, 'in-progress', 'a missão parada foi encerrada por idade')
    for (const id of ['mission-fantasma', idParada, idViva]) {
      assert.deepEqual(eventosNoBanco(casa, id).filter((tipo) => ['completed', 'cancelled', 'reconciled'].includes(tipo)), [], `evento de encerramento em ${id}`)
      assert.equal(fechadaEm(casa, id), null, `fechada_em preenchido em ${id}`)
    }
    let arquivo
    try {
      arquivo = JSON.parse(await readFile(caminhoDasCandidatas(casa), 'utf8'))
    } catch (erro) {
      assert.fail(`a lista de candidatas não existe fora do retorno: ${erro?.message ?? erro}`)
    }
    assert.equal(arquivo.total, 2)
    assert.deepEqual(arquivo.candidatas.find((c) => c.id === 'mission-fantasma'), { id: 'mission-fantasma', motivo: 'fora-do-ciclo-local', desde: antes(2) }, 'a podada precisa aparecer com o motivo fora-do-ciclo-local')
    assert.deepEqual(arquivo.candidatas.find((c) => c.id === idParada), { id: idParada, motivo: 'parada-ha-mais-de-30-dias', desde: antes(31) }, 'a parada do ciclo precisa aparecer com o motivo parada-ha-mais-de-30-dias')
    assert.ok(!arquivo.candidatas.some((c) => c.id === idViva), 'a missão viva não é candidata')
  })
})

test('aprendizado: ciclo sem candidatos devolve empty e não abre o banco à toa', async () => {
  await comCasa(async (casa) => {
    assert.deepEqual(await sincronizarAprendizadoOperacional(casa), { result: 'empty', findings: 0 })
  })
})

test('aprendizado: candidato do ciclo vira achado no omni.db, só com impressões', async () => {
  await comCasa(async (casa) => {
    const statement = 'Conferir evidência da etapa e preservar efeitos existentes antes de repetir a execução.'
    const { candidate } = await proporMelhoriaOperacional(casa, { category: 'owner-correction', destination: 'procedure', statement })
    const r = await sincronizarAprendizadoOperacional(casa)
    assert.equal(r.result, 'synced')
    assert.equal(r.registrados, 1)
    const linha = comBancoDaCasa(casa, 'omni', (db) => ({ ...db.prepare('SELECT * FROM aprendizado_achados WHERE id = ?').get(candidate.id) }), {})
    assert.equal(linha.destino, 'procedure')
    assert.ok(!JSON.stringify(linha).includes(statement), 'o enunciado não entra no banco, só a impressão')
    assert.equal((await sincronizarAprendizadoOperacional(casa)).duplicados, 1)
  })
})
