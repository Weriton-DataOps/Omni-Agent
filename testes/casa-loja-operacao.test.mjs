import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import {
  MOTIVO_FORA_DO_CICLO,
  adquirirLeaseDaMissao,
  lerMissao,
  MOTIVO_PARADA,
  TETO_MISSOES_DO_TURNO,
  gravarAchados,
  gravarMissoes,
  importarDoPostgres,
  listarCandidatasAEncerramento,
  listarMissoesDoTurno,
  verificarImportacao
} from '../runtime/casa/loja-operacao.mjs'

const MAQ = 'maquina-teste'
const h = (texto) => createHash('sha256').update(texto).digest('hex')
const md5 = (texto) => createHash('md5').update(texto).digest('hex')

// Casa temporária com o banco dentro dela; env vazio para nenhum OMNI_CASA_BANCO desviar o banco.
function comCasa(uso) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-loja-operacao-'))
  try {
    return comBancoDaCasa(casa, 'omni', uso, {})
  } finally {
    rmSync(casa, { recursive: true, force: true })
  }
}

function missao(extra = {}) {
  return {
    id: 'mission-a1',
    objective: 'fechar a F2',
    state: 'in-progress',
    priority: 70,
    payload: { sessionId: 'session-a1', currentStep: 'plano 1' },
    createdAt: '2026-11-09T10:00:00.000Z',
    updatedAt: '2026-11-09T11:00:00.000Z',
    closedAt: null,
    ...extra
  }
}

function achado(extra = {}) {
  return {
    eventId: `learning-event-${'a'.repeat(32)}`,
    findingId: 'improvement-x1',
    candidateFingerprint: h('cand'),
    category: 'routing',
    destination: 'procedure',
    state: 'observing',
    occurrences: 2,
    statementFingerprint: h('enunciado'),
    sourceFingerprint: h('fonte'),
    artifactFingerprint: null,
    releaseVersion: '0.26.2',
    observedAt: '2026-11-09T11:00:00.000Z',
    ...extra
  }
}

const eventosDe = (db, id) => db.prepare('SELECT id, tipo FROM missao_eventos WHERE missao_id = ? ORDER BY em').all(id).map((linha) => ({ ...linha }))
const linhaMissao = (db, id) => ({ ...db.prepare('SELECT estado, versao, atualizado_em, fechada_em FROM missoes WHERE id = ?').get(id) })

test('v4 do omni.db: quatro tabelas e o vínculo entre estado fechado e fechada_em', () => {
  comCasa((db) => {
    assert.ok(db.prepare('SELECT 1 FROM _migracoes WHERE versao = 4').get(), 'v4 aplicada')
    for (const tabela of ['missoes', 'missao_eventos', 'aprendizado_achados', 'aprendizado_eventos']) {
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabela), tabela)
    }
    assert.throws(() => db.prepare(`INSERT INTO missoes (id, objetivo, estado, prioridade, corpo, fechada_em, origem_maquina, criado_em, atualizado_em)
      VALUES ('mission-z', 'xyz', 'completed', 1, '{}', NULL, 'm', 't', 't')`).run(), /CHECK/)
  })
})

test('gravarMissoes: insere com evento, duplicata não mexe, mais nova atualiza, mais velha é ignorada', () => {
  comCasa((db) => {
    assert.deepEqual(gravarMissoes(db, [missao()], { maquina: MAQ }), { aplicadas: 1, duplicadas: 0, invalidas: 0, conflitos: 0 })
    assert.deepEqual(eventosDe(db, 'mission-a1'), [{ id: `mission-event-${md5('mission-a1' + '2026-11-09T11:00:00.000Z')}`, tipo: 'resumed' }])
    assert.equal(linhaMissao(db, 'mission-a1').versao, 1)

    assert.deepEqual(gravarMissoes(db, [missao()], { maquina: MAQ }), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 })
    assert.equal(linhaMissao(db, 'mission-a1').versao, 1)
    assert.equal(eventosDe(db, 'mission-a1').length, 1)

    const fechada = missao({ state: 'completed', updatedAt: '2026-11-09T12:00:00.000Z', closedAt: '2026-11-09T12:00:00.000Z' })
    assert.deepEqual(gravarMissoes(db, [fechada], { maquina: MAQ }), { aplicadas: 1, duplicadas: 0, invalidas: 0, conflitos: 0 })
    assert.deepEqual(linhaMissao(db, 'mission-a1'), { estado: 'completed', versao: 2, atualizado_em: '2026-11-09T12:00:00.000Z', fechada_em: '2026-11-09T12:00:00.000Z' })
    assert.deepEqual(eventosDe(db, 'mission-a1').map((e) => e.tipo), ['resumed', 'completed'])

    assert.deepEqual(gravarMissoes(db, [missao({ updatedAt: '2026-11-09T10:30:00.000Z' })], { maquina: MAQ }), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 })
    assert.equal(linhaMissao(db, 'mission-a1').estado, 'completed')
  })
})

test('gravarMissoes: datas em outro formato viram ISO com Z antes de comparar', () => {
  comCasa((db) => {
    gravarMissoes(db, [missao({ updatedAt: '2026-11-09T08:00:00-03:00' })], { maquina: MAQ })
    assert.equal(linhaMissao(db, 'mission-a1').atualizado_em, '2026-11-09T11:00:00.000Z')
    assert.deepEqual(gravarMissoes(db, [missao()], { maquina: MAQ }), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 })
  })
})

test('gravarMissoes: missão inválida conta e não derruba o lote', () => {
  comCasa((db) => {
    const lote = [missao({ id: 'tarefa-1' }), missao({ id: 'mission-b', objective: 'xy' }), missao({ id: 'mission-c', state: 'completed', closedAt: null }), missao({ id: 'mission-d' })]
    assert.deepEqual(gravarMissoes(db, lote, { maquina: MAQ }), { aplicadas: 1, duplicadas: 0, invalidas: 3, conflitos: 0 })
  })
})

// EN5.5 (revisão da Trama, A): listarMissoesAtivas (20 globais antes do escopo) saiu; o turno escolhe por
// ID e projeto antes do teto.
test('listarMissoesDoTurno: só ativas do projeto pedido, por prioridade e depois pela mais recente, no formato do broker', () => {
  comCasa((db) => {
    const doProjeto = { sessionId: 'session-a1', currentStep: 'plano 1', projectId: 'projeto-x' }
    gravarMissoes(db, [
      missao({ id: 'mission-baixa', priority: 10, payload: doProjeto }),
      missao({ id: 'mission-velha', updatedAt: '2026-11-09T10:30:00.000Z', payload: doProjeto }),
      missao({ id: 'mission-nova', payload: doProjeto }),
      missao({ id: 'mission-feita', state: 'completed', closedAt: '2026-11-09T11:00:00.000Z', payload: doProjeto }),
      missao({ id: 'mission-parada', state: 'blocked', priority: 90, payload: doProjeto }),
      missao({ id: 'mission-outro', priority: 100, payload: { ...doProjeto, projectId: 'projeto-y' } })
    ], { maquina: MAQ })
    const ativas = listarMissoesDoTurno(db, { projetos: ['projeto-x'] })
    assert.deepEqual(ativas.map((m) => m.id), ['mission-parada', 'mission-nova', 'mission-velha', 'mission-baixa'])
    assert.deepEqual(ativas[1], {
      id: 'mission-nova', objective: 'fechar a F2', state: 'in-progress', priority: 70,
      payload: { ...doProjeto, linkedSessions: [{ sessionId: 'session-a1', linkedAt: '2026-11-09T11:00:00.000Z' }] },
      createdAt: '2026-11-09T10:00:00.000Z', updatedAt: '2026-11-09T11:00:00.000Z', closedAt: null
    })
    assert.equal(listarMissoesDoTurno(db, { projetos: ['projeto-x'], limite: 2 }).length, 2)
    assert.deepEqual(listarMissoesDoTurno(db, {}), [], 'sem ID nem projeto, nada é devolvido (nunca as globais)')
  })
})

test('listarMissoesDoTurno: o ID pedido vem antes do teto, mesmo com mais de 20 ativas de outros projetos, mais novas e de prioridade maior', () => {
  comCasa((db) => {
    gravarMissoes(db, [
      missao({ id: 'mission-propria', priority: 10, updatedAt: '2026-11-01T00:00:00.000Z', payload: { sessionId: 'session-a1', projectId: 'projeto-x' } }),
      missao({ id: 'mission-sem-id', priority: 10, updatedAt: '2026-11-02T00:00:00.000Z', payload: { sessionId: 'session-a1', projectId: 'projeto-x' } }),
      ...Array.from({ length: 25 }, (_, i) => missao({ id: `mission-alheia-${i}`, priority: 99, payload: { sessionId: 'session-b', projectId: 'projeto-y' } }))
    ], { maquina: MAQ })
    assert.deepEqual(listarMissoesDoTurno(db, { ids: ['mission-propria'] }).map((m) => m.id), ['mission-propria'])
    assert.deepEqual(listarMissoesDoTurno(db, { sessionId: 'session-a1', projectId: 'projeto-x' }).map((m) => m.id), ['mission-sem-id', 'mission-propria'],
      'a missão da sessão no projeto precisa vir pelo corpo (json_extract), sem as alheias')
    assert.equal(listarMissoesDoTurno(db, { ids: ['mission-propria'], projetos: ['projeto-y'] })[0].id, 'mission-propria', 'o ID pedido precisa vir antes das de prioridade maior')
    assert.equal(listarMissoesDoTurno(db, { projetos: ['projeto-y'] }).length, TETO_MISSOES_DO_TURNO, 'o teto continua valendo')
  })
})

// EN5.5 (K9): a poda não encerra mais nada; a missão que antes era cancelada vira candidata com motivo.
test('listarCandidatasAEncerramento: a ativa fora do ciclo não é cancelada nem ganha evento reconciled; é listada com o motivo', () => {
  comCasa((db) => {
    const agora = '2026-11-09T13:00:00.000Z'
    gravarMissoes(db, [
      missao({ id: 'mission-podada', createdAt: '2026-10-01T00:00:00.000Z' }),
      missao({ id: 'mission-viva', createdAt: '2026-10-01T00:00:00.000Z' }),
      missao({ id: 'mission-recente', createdAt: '2026-11-09T09:00:00.000Z' }),
      missao({ id: 'mission-parada', createdAt: '2026-11-09T09:00:00.000Z', payload: { lastMovementAt: '2026-10-09T12:59:00.000Z' } }),
      missao({ id: 'mission-quase', createdAt: '2026-11-09T09:00:00.000Z', payload: { lastMovementAt: '2026-10-10T13:01:00.000Z' } })
    ], { maquina: MAQ })
    const antes = ['mission-podada', 'mission-viva', 'mission-recente', 'mission-parada', 'mission-quase'].map((id) => [linhaMissao(db, id), eventosDe(db, id)])
    let candidatas
    try {
      candidatas = listarCandidatasAEncerramento(db, { idsVivos: ['mission-viva', 'mission-parada', 'mission-quase'], maisAntiga: '2026-11-01T00:00:00.000Z', agora })
    } catch (erro) {
      assert.fail(`listarCandidatasAEncerramento lançou: ${erro?.stack ?? erro}`)
    }
    assert.deepEqual(candidatas, [
      { id: 'mission-parada', motivo: MOTIVO_PARADA, desde: '2026-10-09T12:59:00.000Z' },
      { id: 'mission-podada', motivo: MOTIVO_FORA_DO_CICLO, desde: '2026-11-09T11:00:00.000Z' }
    ], 'a podada sai com fora-do-ciclo-local; a de 31 dias sem movimento, com parada-ha-mais-de-30-dias; a de 29 dias e a recente não saem')
    assert.equal(MOTIVO_FORA_DO_CICLO, 'fora-do-ciclo-local')
    assert.equal(MOTIVO_PARADA, 'parada-ha-mais-de-30-dias')
    const depois = ['mission-podada', 'mission-viva', 'mission-recente', 'mission-parada', 'mission-quase'].map((id) => [linhaMissao(db, id), eventosDe(db, id)])
    assert.deepEqual(depois, antes, 'listar candidatas não pode escrever nada (estado, versão, fechada_em ou evento)')
    assert.equal(linhaMissao(db, 'mission-podada').estado, 'in-progress', 'a poda cancelou a missão')
    assert.ok(!eventosDe(db, 'mission-podada').some((e) => e.tipo === 'reconciled'), 'a poda deixou evento reconciled')
  })
})

test('listarCandidatasAEncerramento: ciclo vazio (máquina nova) não toca em nada nem prova poda', () => {
  comCasa((db) => {
    gravarMissoes(db, [missao({ createdAt: '2026-10-01T00:00:00.000Z' })], { maquina: MAQ })
    assert.deepEqual(listarCandidatasAEncerramento(db, { idsVivos: [], maisAntiga: null, agora: '2026-11-09T13:00:00.000Z' }), [])
    assert.deepEqual(linhaMissao(db, 'mission-a1'), { estado: 'in-progress', versao: 1, atualizado_em: '2026-11-09T11:00:00.000Z', fechada_em: null })
  })
})

test('geração não regride na loja: gravação mais nova com geração menor que a gravada é recusada, sem evento', () => {
  comCasa((db) => {
    assert.deepEqual(gravarMissoes(db, [missao({ payload: { generation: 2 }, updatedAt: '2026-11-09T11:00:00.000Z' })], { maquina: MAQ }), { aplicadas: 1, duplicadas: 0, invalidas: 0, conflitos: 0 })
    assert.deepEqual(gravarMissoes(db, [missao({ objective: 'sessão que perdeu o lease', payload: { generation: 1 }, updatedAt: '2026-11-09T12:00:00.000Z' })], { maquina: MAQ }), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 },
      'a sessão de geração antiga sobrescreveu a missão adotada')
    assert.deepEqual(gravarMissoes(db, [missao({ payload: { generation: 2 }, updatedAt: '2026-11-09T12:30:00.000Z' })], { maquina: MAQ }), { aplicadas: 1, duplicadas: 0, invalidas: 0, conflitos: 0 }, 'controle: a mesma geração mais nova continua aceita')
    assert.equal(eventosDe(db, 'mission-a1').length, 2, 'a gravação recusada não pode deixar evento')
  })
})

test('gravarAchados: registra, duplica pelo eventId, avança com o mais novo e não regride com o mais velho', () => {
  comCasa((db) => {
    const linha = () => ({ ...db.prepare('SELECT estado, ocorrencias, versao, primeiro_visto_em, ultimo_visto_em FROM aprendizado_achados WHERE id = ?').get('improvement-x1') })
    const eventos = () => db.prepare('SELECT COUNT(*) AS n FROM aprendizado_eventos').get().n

    assert.deepEqual(gravarAchados(db, [achado()], { maquina: MAQ }), { registrados: 1, duplicados: 0, invalidos: 0 })
    assert.deepEqual(gravarAchados(db, [achado()], { maquina: MAQ }), { registrados: 0, duplicados: 1, invalidos: 0 })
    assert.equal(eventos(), 1)

    gravarAchados(db, [achado({ eventId: `learning-event-${'b'.repeat(32)}`, state: 'ready', occurrences: 3, observedAt: '2026-11-09T12:00:00.000Z' })], { maquina: MAQ })
    assert.deepEqual(linha(), { estado: 'ready', ocorrencias: 3, versao: 2, primeiro_visto_em: '2026-11-09T11:00:00.000Z', ultimo_visto_em: '2026-11-09T12:00:00.000Z' })

    assert.deepEqual(gravarAchados(db, [achado({ eventId: `learning-event-${'c'.repeat(32)}`, state: 'observing', observedAt: '2026-11-09T10:00:00.000Z' })], { maquina: MAQ }), { registrados: 1, duplicados: 0, invalidos: 0 })
    assert.equal(eventos(), 3)
    assert.deepEqual(linha(), { estado: 'ready', ocorrencias: 3, versao: 2, primeiro_visto_em: '2026-11-09T11:00:00.000Z', ultimo_visto_em: '2026-11-09T12:00:00.000Z' })
  })
})

test('gravarAchados: achado inválido conta e não derruba o lote', () => {
  comCasa((db) => {
    const lote = [achado({ eventId: 'learning-event-xyz' }), achado({ destination: 'qualquer' }), achado({ occurrences: 0 }), achado({ releaseVersion: 'v1' }), achado()]
    assert.deepEqual(gravarAchados(db, lote, { maquina: MAQ }), { registrados: 1, duplicados: 0, invalidos: 4 })
  })
})

function dump() {
  return {
    missoes: [
      { ...missao({ id: 'mission-pg1', state: 'completed', closedAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-10-30T00:00:00.000Z' }), version: 4 },
      { ...missao({ id: 'mission-pg2', updatedAt: '2026-11-02T00:00:00.000Z', createdAt: '2026-11-02T00:00:00.000Z' }), version: 1 }
    ],
    missaoEventos: [
      { id: 'mission-event-1', missionId: 'mission-pg1', kind: 'created', observedAt: '2026-10-30T00:00:00.000Z', payload: {} },
      { id: 'mission-event-2', missionId: 'mission-pg1', kind: 'completed', observedAt: '2026-11-01T00:00:00.000Z', payload: {} },
      { id: 'mission-event-3', missionId: 'mission-pg2', kind: 'resumed', observedAt: '2026-11-02T00:00:00.000Z', payload: {} }
    ],
    achados: [{
      findingId: 'improvement-pg', candidateFingerprint: h('c'), category: 'routing', destination: 'hook', state: 'ready', occurrences: 5,
      statementFingerprint: h('s'), sourceFingerprint: h('f'), artifactFingerprint: null, releaseVersion: null,
      firstObservedAt: '2026-10-01T00:00:00.000Z', lastObservedAt: '2026-11-01T00:00:00.000Z'
    }],
    achadoEventos: [{
      eventId: `learning-event-${'d'.repeat(32)}`, findingId: 'improvement-pg', observedAt: '2026-11-01T00:00:00.000Z', state: 'ready', occurrences: 5,
      sourceFingerprint: h('f'), artifactFingerprint: null, releaseVersion: null
    }],
    memorias: ['mem-1', 'mem-2']
  }
}

test('importarDoPostgres: 1ª vez traz tudo e registra a importação; 2ª vez não traz nada', () => {
  comCasa((db) => {
    const primeira = importarDoPostgres(db, dump(), { fonte: 'dump.json', fonteSha256: h('dump'), maquina: MAQ })
    assert.deepEqual(primeira, { missoes: 2, missaoEventos: 3, achados: 1, achadoEventos: 1, invalidas: 0 })
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM _importacoes WHERE tipo = 'postgres-5433'").get().n, 1)
    assert.equal(linhaMissao(db, 'mission-pg1').versao, 4)
    assert.deepEqual(eventosDe(db, 'mission-pg1').map((e) => e.id), ['mission-event-1', 'mission-event-2'])

    const segunda = importarDoPostgres(db, dump(), { fonte: 'dump.json', fonteSha256: h('dump'), maquina: MAQ })
    assert.deepEqual(segunda, { missoes: 0, missaoEventos: 0, achados: 0, achadoEventos: 0, invalidas: 0 })
  })
})

test('importarDoPostgres: missão local mais nova não é sobrescrita pelo dump', () => {
  comCasa((db) => {
    gravarMissoes(db, [missao({ id: 'mission-pg2', updatedAt: '2026-11-05T00:00:00.000Z', createdAt: '2026-11-02T00:00:00.000Z' })], { maquina: MAQ })
    importarDoPostgres(db, dump(), { fonte: 'dump.json', fonteSha256: h('dump'), maquina: MAQ })
    assert.equal(linhaMissao(db, 'mission-pg2').atualizado_em, '2026-11-05T00:00:00.000Z')
  })
})

// EN5.4 (04·M20): fixador invertido neste commit. Antes afirmava ok verde com uma memória do dump faltando
// (memoriasSoNoPostgres = 1, ok = true); agora a memória faltando reprova a verificação, sem reimportar, e o
// verde só volta quando a memória está aqui.
test('verificarImportacao: zero faltando depois de importar; memoria faltando reprova; apagar uma linha acusa', () => {
  comCasa((db) => {
    db.prepare(`INSERT INTO memorias (id, raia, ordem, corpo, origem_maquina, criado_em, atualizado_em) VALUES ('mem-1', 'confirmed', 0, '{}', 'm', 't', 't')`).run()
    importarDoPostgres(db, dump(), { fonte: 'dump.json', fonteSha256: h('dump'), maquina: MAQ })
    const faltando = verificarImportacao(db, dump())
    assert.equal(faltando.memoriasSoNoPostgres, 1)
    assert.equal(faltando.ok, false, 'memória do dump faltando não dá verde')
    assert.equal(db.prepare('SELECT count(*) AS n FROM memorias').get().n, 1, 'a verificação não reimporta')

    db.prepare(`INSERT INTO memorias (id, raia, ordem, corpo, origem_maquina, criado_em, atualizado_em) VALUES ('mem-2', 'confirmed', 1, '{}', 'm', 't', 't')`).run()
    const ok = verificarImportacao(db, dump())
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.tabelas.missoes, { esperadas: 2, faltando: 0, atrasadas: 0 })
    assert.deepEqual(ok.tabelas.missaoEventos, { esperadas: 3, faltando: 0, atrasadas: 0 })
    assert.deepEqual(ok.tabelas.achados, { esperadas: 1, faltando: 0, atrasadas: 0 })
    assert.deepEqual(ok.tabelas.achadoEventos, { esperadas: 1, faltando: 0, atrasadas: 0 })
    assert.equal(ok.memoriasSoNoPostgres, 0)

    db.prepare("DELETE FROM missao_eventos WHERE id = 'mission-event-3'").run()
    db.prepare("UPDATE aprendizado_achados SET ultimo_visto_em = '2026-10-15T00:00:00.000Z' WHERE id = 'improvement-pg'").run()
    const ruim = verificarImportacao(db, dump())
    assert.equal(ruim.ok, false)
    assert.equal(ruim.tabelas.missaoEventos.faltando, 1)
    assert.equal(ruim.tabelas.achados.atrasadas, 1)
  })
})

// EN5.5 (rodada 3, a): empate de geração não vira posse dupla, e escritor sem geração não apaga a geração.
test('loja: geração igual com escritor diferente do dono é recusada; corpo sem geração sobre linha com geração também; o dono segue gravando', () => {
  comCasa((db) => {
    const dono = { sessionId: 'session-dono', generation: 2, lease: { sessionId: 'session-dono', acquiredAt: '2026-11-09T11:00:00.000Z' } }
    assert.equal(gravarMissoes(db, [missao({ payload: dono, updatedAt: '2026-11-09T11:00:00.000Z' })], { maquina: MAQ }).aplicadas, 1)
    assert.deepEqual(gravarMissoes(db, [missao({ objective: 'empate de outra sessão', payload: { sessionId: 'session-outra', generation: 2, lease: { sessionId: 'session-outra', acquiredAt: '2026-11-09T12:00:00.000Z' } }, updatedAt: '2026-11-09T12:00:00.000Z' })], { maquina: MAQ }),
      { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 1 }, 'a loja aceitou geração igual de outro dono (ou não registrou o conflito)')
    assert.deepEqual(gravarMissoes(db, [missao({ objective: 'escritor legado sem geração', payload: { sessionId: 'session-dono' }, updatedAt: '2026-11-09T12:10:00.000Z' })], { maquina: MAQ }),
      { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 1 }, 'a loja aceitou corpo sem geração sobre linha com geração (ou não registrou o conflito)')
    assert.deepEqual(gravarMissoes(db, [missao({ payload: { ...dono, lease: null }, updatedAt: '2026-11-09T12:20:00.000Z' })], { maquina: MAQ }),
      { aplicadas: 1, duplicadas: 0, invalidas: 0, conflitos: 0 }, 'controle: o dono estaciona com a mesma geração')
    assert.deepEqual(gravarMissoes(db, [missao({ objective: 'empate depois de estacionada', payload: { sessionId: 'session-outra', generation: 2, lease: null }, updatedAt: '2026-11-09T12:30:00.000Z' })], { maquina: MAQ }),
      { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 1 }, 'estacionada: o dono é quem gravou por último, não qualquer sessão com a mesma geração')
    assert.equal(db.prepare('SELECT objetivo FROM missoes WHERE id = ?').get('mission-a1').objetivo, 'fechar a F2')
  })
})

test('adquirirLeaseDaMissao: compare-and-set na leitura; lease vivo, outro projeto e terminal são recusados sem escrever; lease livre grava geração + 1 e o lease', () => {
  comCasa((db) => {
    const agora = '2026-11-09T13:00:00.000Z'
    const corpo = { sessionId: 'session-velha', projectId: 'projeto-x', generation: 1, lease: null, lastMovementAt: '2026-11-09T11:00:00.000Z' }
    gravarMissoes(db, [
      missao({ id: 'mission-livre', payload: corpo }),
      missao({ id: 'mission-viva', payload: { ...corpo, lease: { sessionId: 'session-velha', acquiredAt: '2026-11-09T11:00:00.000Z' } } }),
      missao({ id: 'mission-feita', state: 'completed', closedAt: '2026-11-09T11:00:00.000Z', payload: corpo })
    ], { maquina: MAQ })
    const pedir = (missionId, lido, sessionId = 'session-nova', projectId = 'projeto-x') => {
      try {
        return adquirirLeaseDaMissao(db, { missionId, projectId, sessionId, lido, at: agora, maquina: MAQ })
      } catch (erro) {
        return assert.fail(`adquirirLeaseDaMissao lançou: ${erro?.stack ?? erro}`)
      }
    }
    const intacta = (id) => ({ ...db.prepare('SELECT versao, corpo, atualizado_em FROM missoes WHERE id = ?').get(id) })
    const lidaLivre = lerMissao(db, { missionId: 'mission-livre' })
    assert.equal(lidaLivre.version, 1, 'controle: a leitura traz a versão')
    const antesDaViva = intacta('mission-viva')
    assert.deepEqual(pedir('mission-viva', lerMissao(db, { missionId: 'mission-viva' })), { ok: false, motivo: 'lease-vivo' })
    assert.deepEqual(intacta('mission-viva'), antesDaViva, 'a recusa por lease vivo escreveu no banco')
    assert.deepEqual(pedir('mission-livre', lidaLivre, 'session-nova', 'projeto-y'), { ok: false, motivo: 'outro-projeto' })
    assert.deepEqual(pedir('mission-feita', lerMissao(db, { missionId: 'mission-feita' })), { ok: false, motivo: 'inexistente-ou-terminal' })

    const primeiro = pedir('mission-livre', lidaLivre, 'session-um')
    assert.equal(primeiro.ok, true, `o lease livre precisa ser adquirido: ${primeiro.motivo}`)
    assert.equal(primeiro.missao.payload.generation, 2)
    assert.deepEqual(primeiro.missao.payload.lease, { sessionId: 'session-um', acquiredAt: agora })
    const depoisDoPrimeiro = intacta('mission-livre')
    // O segundo leu ANTES do primeiro gravar (mesma leitura): o compare-and-set recusa.
    assert.deepEqual(pedir('mission-livre', lidaLivre, 'session-dois'), { ok: false, motivo: 'mudou-desde-a-leitura' }, 'a adoção com leitura velha venceu sem compare-and-set')
    assert.deepEqual(intacta('mission-livre'), depoisDoPrimeiro, 'a recusa do compare-and-set escreveu no banco')
    assert.deepEqual(JSON.parse(depoisDoPrimeiro.corpo).lease, { sessionId: 'session-um', acquiredAt: agora })
    assert.deepEqual(eventosDe(db, 'mission-livre').map((e) => e.tipo), ['resumed', 'resumed'], 'a aquisição deixa um evento resumed')
    // O primeiro estaciona (lease null de novo, geração 2). A leitura velha (geração 1) continua recusada: o lease
    // está livre, mas a decisão foi tomada sobre outra versão da linha.
    gravarMissoes(db, [missao({ id: 'mission-livre', payload: { ...JSON.parse(depoisDoPrimeiro.corpo), sessionId: 'session-um', lease: null }, updatedAt: '2026-11-09T13:30:00.000Z' })], { maquina: MAQ })
    assert.equal(JSON.parse(intacta('mission-livre').corpo).lease, null, 'controle: o primeiro estacionou')
    assert.equal(pedir('mission-livre', lidaLivre, 'session-dois').ok, false, 'a leitura velha adquiriu o lease livre sem compare-and-set')
    assert.equal(pedir('mission-livre', lerMissao(db, { missionId: 'mission-livre' }), 'session-dois').missao?.payload?.generation, 3, 'controle: com a leitura nova, a aquisição vale')
    // Dormente pelo K1 é lease livre (expiração da sessão que morreu sem SessionEnd).
    const dormida = { ...corpo, lease: { sessionId: 'session-morta', acquiredAt: '2026-10-01T00:00:00.000Z' }, lastMovementAt: '2026-10-01T00:00:00.000Z' }
    gravarMissoes(db, [missao({ id: 'mission-dormida', payload: dormida, updatedAt: '2026-10-01T00:00:00.000Z' })], { maquina: MAQ })
    assert.equal(pedir('mission-dormida', lerMissao(db, { missionId: 'mission-dormida' })).ok, true, 'missão dormente tem lease livre')
  })
})
