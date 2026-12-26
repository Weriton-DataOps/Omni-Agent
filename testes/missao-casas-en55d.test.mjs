// EN5.5d · Missões duráveis: reabertura, duas casas, backup e restauração (bloco 05: K10, K20, K25; portões G4 e
// G5; AC09, AC27, AC32). Tudo em pasta temporária, nada da casa real: duas casas são duas pastas com dois
// omni.db e nomes de máquina injetados (maquina-a, maquina-b); a frase-mestra e o scrypt rápido são de teste;
// nenhuma concessão real, nenhum servidor, nenhum DP4 nem B2. Regras provadas aqui:
// - K10: a escrita nova do ciclo sobre missão terminal não reabre e vira anotação (uma vez); reabrir é intenção
//   distinta: na loja só pelo contrato de estados (origem autorizada, autorização, geração seguinte), e de fora
//   só pelo avaliador único (sem comando do dono para a missão é recusado e nada muda); a geração nova cerca o
//   escritor antigo. O comentário da ponte em demanda terminal (AC09) já é anotação desde a EN1.3
//   (actions-ponte-rick.test.mjs e actions-rotas.test.mjs, na suíte-alvo).
// - K20: o estado das missões viaja pelo pacote cifrado da EN4.5 sem substituir o banco da outra casa; une-se
//   pela história (IDs dos eventos), nunca pelo relógio; divergência offline vira conflito explícito; a resolução
//   do dono sobe a geração acima das duas casas e o escritor superado é recusado nas duas; a revogação dada numa
//   casa só para o efeito coberto na outra quando o frescor vence (offline), e vale na chegada do pacote; leitura
//   e trabalho independente seguem.
// - K25: backup pela foto da EN4.6 com recibo de hash; restauração tudo ou nada, conferida por retrato dentro
//   da transação; pacote adulterado recusado; falha no meio não deixa estado misto.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ORIGEM_INDETERMINADA, ORIGEM_ROTINA, decidirAutoridade, lerRegistroAutoridade, maquinaAtual, montarConsulta, origemDoDono,
  registrarComandoDoDono, revogarAutoridade
} from '../runtime/autoridade-efeito.mjs'
import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import * as loja from '../runtime/casa/loja-operacao.mjs'
import * as pacote from '../runtime/casa/pacote-casa.mjs'
import * as ciclo from '../runtime/missao-ciclo-de-vida.mjs'
import { JANELA_LARGA, concessaoDeTeste, gravarConcessoes } from './autoridade-fixture.mjs'

// O módulo do backup entrou na EN5.5d: sem ele, o teste cai na asserção (exigir), não no import.
const backup = await import('../runtime/casa/backup-missoes.mjs').catch(() => ({}))

// O banco de cada casa de teste mora em <casa>\casa (o env de cada casa aponta para lá).
delete process.env.OMNI_CASA_BANCO

const FRASE = 'frase-mestra de teste das duas casas'
const RAPIDO = Object.freeze({ N: 2 ** 14, r: 8, p: 1 })
const PROJETO = 'projeto-k'
const sha256 = (conteudo) => createHash('sha256').update(conteudo).digest('hex')
const exigir = (modulo, nome) => assert.equal(typeof modulo[nome], 'function', `${nome} não existe`)

const missao = (id, { sessionId, generation = 1, lease = null, state = 'in-progress', updatedAt, createdAt = '2026-12-01T10:00:00.000Z', currentStep = null, objective = 'missão das duas casas' }) => ({
  id,
  objective,
  state,
  priority: 70,
  payload: {
    sessionId, projectId: PROJETO, currentStep, openTasks: [], nextAction: null, dueAt: null, scheduledAt: null, lastMovementAt: updatedAt,
    generation, lease: lease ? { sessionId: lease, acquiredAt: updatedAt } : null
  },
  createdAt,
  updatedAt,
  closedAt: ['completed', 'cancelled'].includes(state) ? updatedAt : null
})

const linha = (db, id) => {
  const l = db.prepare('SELECT * FROM missoes WHERE id = ?').get(id)
  return l ? { ...l, corpo: JSON.parse(l.corpo) } : null
}
const eventos = (db, id) => db.prepare('SELECT id, tipo, corpo FROM missao_eventos WHERE missao_id = ? ORDER BY em, id').all(id)
  .map((e) => ({ id: e.id, tipo: e.tipo, corpo: JSON.parse(e.corpo) }))

function comCasa(uso) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-en55d-'))
  const env = { ...process.env, OMNI_HOME: casa, OMNI_CASA_BANCO: join(casa, 'casa') }
  const banco = (trabalho) => comBancoDaCasa(casa, 'omni', trabalho, env)
  return Promise.resolve()
    .then(() => uso({ casa, env, banco }))
    .finally(() => rmSync(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }))
}

function comDuasCasas(uso) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-en55d-casas-'))
  const casa = (nome, maquina) => {
    const raiz = join(pasta, nome)
    const env = { ...process.env, OMNI_HOME: raiz, OMNI_CASA_BANCO: join(raiz, 'casa') }
    return { casa: raiz, maquina, env, banco: (trabalho) => comBancoDaCasa(raiz, 'omni', trabalho, env) }
  }
  let n = 0
  const levar = async (de, para) => {
    n += 1
    const arquivo = join(pasta, `ida-${n}.omnicasa`)
    await pacote.exportarPacoteCifrado(de.casa, arquivo, { frase: FRASE, parametros: RAPIDO, env: de.env, maquina: de.maquina, omni: '9.9.9' })
    return { arquivo, recibo: await pacote.receberMissoesDoPacoteCifrado(para.casa, arquivo, { frase: FRASE, env: para.env, maquina: para.maquina }) }
  }
  return Promise.resolve()
    .then(() => uso({ pasta, a: casa('casa-a', 'maquina-a'), b: casa('casa-b', 'maquina-b'), levar }))
    .finally(() => rmSync(pasta, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }))
}

// ---------------------------------------------------------------------------------------------------------
// K10 · reabertura

test('K10: escrita nova do ciclo sobre missão terminal não reabre: vira anotação uma vez, sem mexer no estado, no lease nem no relógio', () => comCasa(({ banco }) => {
  const id = 'mission-k10-anota'
  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-k10', generation: 2, lease: 'sessao-k10', updatedAt: '2026-12-10T10:00:00.000Z', currentStep: 'passo 1' })]))
  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-k10', generation: 2, state: 'completed', updatedAt: '2026-12-11T10:00:00.000Z', currentStep: 'passo final' })]))
  const terminal = banco((db) => linha(db, id))
  const eventosAntes = banco((db) => eventos(db, id)).map((e) => e.id)

  const escrita = missao(id, { sessionId: 'sessao-k10', generation: 2, lease: 'sessao-k10', updatedAt: '2026-12-12T10:00:00.000Z', currentStep: 'passo depois do fim' })
  assert.deepEqual(banco((db) => loja.gravarMissoes(db, [escrita])), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 })
  const depois = banco((db) => linha(db, id))
  assert.equal(depois.estado, 'completed', 'a escrita nova reabriu a missão terminal')
  assert.equal(depois.fechada_em, terminal.fechada_em)
  assert.equal(depois.atualizado_em, terminal.atualizado_em, 'a anotação mexeu no relógio do trabalho')
  assert.equal(depois.corpo.currentStep, 'passo final', 'a escrita sobre terminal trocou os campos vivos')
  assert.equal(depois.corpo.lease, null)
  assert.equal(depois.versao, terminal.versao + 1, 'a anotação sobe só a versão')
  const anotacoes = depois.corpo.annotations ?? []
  assert.equal(anotacoes.length, 1, 'a escrita nova sobre terminal precisa virar anotação')
  assert.deepEqual({ kind: anotacoes[0].kind, reason: anotacoes[0].reason, sessionId: anotacoes[0].sessionId, writtenState: anotacoes[0].writtenState, storedState: anotacoes[0].storedState, campo: anotacoes[0].fields.currentStep },
    { kind: 'escrita-sobre-terminal', reason: 'terminal-nao-regride', sessionId: 'sessao-k10', writtenState: 'in-progress', storedState: 'completed', campo: 'passo depois do fim' })
  assert.deepEqual(banco((db) => eventos(db, id)).map((e) => e.id), eventosAntes, 'a anotação não é evento nem transição')

  // A mesma cópia reenviada no turno seguinte (relógio novo, mesmo conteúdo) não anota de novo.
  banco((db) => loja.gravarMissoes(db, [{ ...escrita, updatedAt: '2026-12-13T10:00:00.000Z' }]))
  // A cópia antiga (anterior ao fim) também não.
  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-k10', generation: 2, updatedAt: '2026-12-10T12:00:00.000Z', currentStep: 'cópia velha' })]))
  const final = banco((db) => linha(db, id))
  assert.equal(final.corpo.annotations.length, 1, 'a mesma escrita anotou duas vezes ou a cópia velha anotou')
  assert.equal(final.estado, 'completed')
}))

test('K10: reabrir na loja só pelo contrato de estados: origem autorizada, autorização e geração seguinte; sem isso recusa sem escrever; a geração nova cerca o escritor antigo', () => comCasa(({ banco }) => {
  exigir(loja, 'reabrirMissao')
  const id = 'mission-k10-reabre'
  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-velha', generation: 2, lease: 'sessao-velha', updatedAt: '2026-12-10T10:00:00.000Z', currentStep: 'passo 1' })]))
  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-velha', generation: 2, state: 'completed', updatedAt: '2026-12-11T10:00:00.000Z', currentStep: 'passo final' })]))
  const terminal = banco((db) => linha(db, id))
  const base = { missionId: id, responsavel: 'weriton', motivo: 'faltou o anexo do relatório', versaoBase: terminal.versao }
  const pedir = (extra) => banco((db) => loja.reabrirMissao(db, { ...base, ...extra }))
  assert.deepEqual(pedir({ origem: 'dono-sessao', autorizacao: 'consulta-x' }), { ok: false, motivo: 'reabertura-sem-origem-autorizada' })
  assert.deepEqual(pedir({ origem: 'portao', autorizacao: null }), { ok: false, motivo: 'reabertura-sem-autorizacao' })
  assert.deepEqual(pedir({ origem: 'portao', autorizacao: 'consulta-x', motivo: '' }), { ok: false, motivo: 'sem-motivo' })
  assert.equal(pedir({ origem: 'portao', autorizacao: 'consulta-x', versaoBase: terminal.versao - 1 }).motivo, 'conflito-de-versao')
  assert.deepEqual(banco((db) => linha(db, id)), terminal, 'a reabertura recusada escreveu')

  const reaberta = pedir({ origem: 'portao', autorizacao: 'consulta-x' })
  assert.equal(reaberta.ok, true)
  assert.equal(reaberta.estado, 'open')
  assert.equal(reaberta.geracao, 3, 'a reabertura precisa abrir a geração seguinte')
  assert.deepEqual({ kind: reaberta.transicao.kind, by: reaberta.transicao.by, reason: reaberta.transicao.reason, de: reaberta.transicao.fromState, origem: reaberta.transicao.origin, autorizacao: reaberta.transicao.authorization },
    { kind: 'reopened', by: 'weriton', reason: 'faltou o anexo do relatório', de: 'completed', origem: 'portao', autorizacao: 'consulta-x' })
  const aberta = banco((db) => linha(db, id))
  assert.deepEqual([aberta.estado, aberta.fechada_em, aberta.corpo.generation, aberta.corpo.lease], ['open', null, 3, null])
  assert.equal(aberta.corpo.transitions.at(-1).kind, 'reopened')
  assert.equal(banco((db) => eventos(db, id)).at(-1).corpo.transition.kind, 'reopened', 'a reabertura não deixou evento')
  // Reabrir de novo o que já está aberto é recusado pelo contrato.
  assert.deepEqual(pedir({ origem: 'portao', autorizacao: 'consulta-y', versaoBase: aberta.versao }), { ok: false, motivo: 'reabertura-so-de-terminal' })

  // O escritor da geração antiga não grava por cima da reaberta: vira conflito explícito.
  const velho = banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-velha', generation: 2, lease: 'sessao-velha', updatedAt: '2026-12-20T10:00:00.000Z', currentStep: 'passo da sessão velha' })]))
  assert.deepEqual(velho, { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 1 })
  const cercada = banco((db) => linha(db, id))
  assert.deepEqual([cercada.estado, cercada.corpo.generation, cercada.corpo.currentStep], ['open', 3, 'passo final'])
  assert.equal(cercada.corpo.conflicts.at(-1).generation, 2)
}))

const janelaViva = () => ({ de: new Date(Date.now() - 3_600_000).toISOString(), ate: new Date(Date.now() + 3_600_000).toISOString() })

test('K10: o pedido explícito de reabrir passa pelo avaliador: sem autoridade é recusado e nada muda; com o comando do dono reabre com geração nova e a consulta como autorização', () => comCasa(async ({ casa, banco }) => {
  exigir(ciclo, 'reabrirMissaoComAutoridade')
  const id = 'mission-k10-avaliador'
  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-k10a', generation: 2, state: 'completed', updatedAt: '2026-12-11T10:00:00.000Z' })]))
  const terminal = banco((db) => linha(db, id))
  const pedido = (origem) => ({ missionId: id, versaoBase: terminal.versao, responsavel: 'weriton', motivo: 'reabrir para o anexo', origem })

  const semComando = await ciclo.reabrirMissaoComAutoridade(casa, pedido(origemDoDono('sessao-pc-do-dono')))
  assert.deepEqual([semComando.ok, semComando.motivo, semComando.negadoPor], [false, 'sem-autoridade', 'sem-concessao-registrada'])
  assert.deepEqual(banco((db) => linha(db, id)), terminal, 'sem autoridade a missão mudou')

  await registrarComandoDoDono(casa, {
    missao: { id, geracao: 2 }, classes: ['B1'], alvos: [{ recurso: ciclo.RECURSO_DAS_MISSOES, operacoes: [ciclo.OPERACAO_REABRIR_MISSAO], ambiente: 'casa' }],
    janela: janelaViva(), canal: 'sessao-pc-do-dono', evidencia: { algoritmo: 'sha256', valor: 'e'.repeat(64) }, maquina: maquinaAtual()
  })
  const indeterminada = await ciclo.reabrirMissaoComAutoridade(casa, pedido({ ...ORIGEM_INDETERMINADA }))
  assert.deepEqual([indeterminada.ok, indeterminada.negadoPor], [false, 'origem-indeterminada'])
  assert.deepEqual(banco((db) => linha(db, id)), terminal, 'origem indeterminada reabriu')

  const reaberta = await ciclo.reabrirMissaoComAutoridade(casa, pedido(origemDoDono('sessao-pc-do-dono')))
  assert.equal(reaberta.ok, true, `reabertura autorizada recusada: ${JSON.stringify(reaberta)}`)
  assert.equal(reaberta.geracao, 3)
  assert.equal(reaberta.estadoDoEfeito, 'aplicado')
  assert.equal(reaberta.transicao.origin, 'portao')
  assert.equal(reaberta.transicao.authorization, reaberta.autoridade.consultaPreEfeito, 'a autorização gravada precisa ser a consulta que permitiu imediatamente antes')
  const aberta = banco((db) => linha(db, id))
  assert.deepEqual([aberta.estado, aberta.corpo.generation, aberta.corpo.transitions.at(-1).reason], ['open', 3, 'reabrir para o anexo'])
}))

// ---------------------------------------------------------------------------------------------------------
// K20 · duas casas

test('K20: a missão de A chega a B pelo pacote cifrado da EN4.5 sem substituir o banco de B; o trabalho offline de B fica; recibo com sha256 e máquina; repetir não muda nada', () => comDuasCasas(async ({ a, b, levar }) => {
  exigir(pacote, 'receberMissoesDoPacoteCifrado')
  a.banco((db) => loja.gravarMissoes(db, [missao('mission-k20-de-a', { sessionId: 'sessao-a', updatedAt: '2026-12-20T10:00:00.000Z', currentStep: 'passo de A' })], { maquina: a.maquina }))
  b.banco((db) => loja.gravarMissoes(db, [missao('mission-k20-de-b', { sessionId: 'sessao-b', updatedAt: '2026-12-20T11:00:00.000Z', currentStep: 'passo de B' })], { maquina: b.maquina }))
  const deB = b.banco((db) => linha(db, 'mission-k20-de-b'))

  const { arquivo, recibo } = await levar(a, b)
  assert.deepEqual(recibo.contagens, { novas: 1, avancadas: 0, superadas: 0, iguais: 0, mescladas: 0, conflitos: 0, recusadas: 0 })
  assert.equal(recibo.pacote.sha256, sha256(readFileSync(arquivo)))
  assert.equal(recibo.pacote.maquina, 'maquina-a')
  assert.deepEqual(b.banco((db) => linha(db, 'mission-k20-de-b')), deB, 'a recepção substituiu ou mexeu na missão que B fez offline')
  assert.equal(b.banco((db) => linha(db, 'mission-k20-de-a')).corpo.currentStep, 'passo de A')
  assert.deepEqual(b.banco((db) => eventos(db, 'mission-k20-de-a')).map((e) => e.id), a.banco((db) => eventos(db, 'mission-k20-de-a')).map((e) => e.id), 'os eventos da missão não viajaram')
  const importacao = b.banco((db) => db.prepare(`SELECT tipo, fonte_sha256 FROM _importacoes WHERE tipo = 'missoes-entre-casas'`).all())
  assert.deepEqual(importacao.map((item) => ({ ...item })), [{ tipo: 'missoes-entre-casas', fonte_sha256: recibo.pacote.sha256 }])

  const deNovo = await pacote.receberMissoesDoPacoteCifrado(b.casa, arquivo, { frase: FRASE, env: b.env, maquina: b.maquina })
  assert.equal(deNovo.contagens.iguais, 1, 'o mesmo pacote de novo precisa ser igual')
}))

// A e B com a mesma missão; cada casa adquire o lease e trabalha offline. A grava com o relógio muito à frente.
async function divergir({ a, b, levar }, id) {
  a.banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-a', updatedAt: '2026-12-20T10:00:00.000Z', currentStep: 'passo 1' })], { maquina: a.maquina }))
  await levar(a, b)
  a.banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-a', updatedAt: '2026-12-21T10:00:00.000Z', currentStep: 'passo 2' })], { maquina: a.maquina }))
  const sucessora = await levar(a, b)
  const adquirir = (c, sessionId, at) => c.banco((db) => loja.adquirirLeaseDaMissao(db, { missionId: id, projectId: PROJETO, sessionId, lido: loja.lerMissao(db, { missionId: id }), at, maquina: c.maquina }))
  assert.equal(adquirir(b, 'sessao-b', '2026-12-26T01:00:00.000Z').ok, true)
  assert.equal(adquirir(a, 'sessao-a2', '2026-12-26T02:00:00.000Z').ok, true)
  b.banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-b', generation: 2, lease: 'sessao-b', updatedAt: '2026-12-26T03:00:00.000Z', currentStep: 'passo B' })], { maquina: b.maquina }))
  a.banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-a2', generation: 2, lease: 'sessao-a2', updatedAt: '2030-01-01T00:00:00.000Z', currentStep: 'passo A' })], { maquina: a.maquina }))
  return { sucessora }
}

test('K20: a sucessora entra; divergência offline vira conflito explícito entre casas: o relógio não decide e nada local muda', () => comDuasCasas(async (casas) => {
  exigir(pacote, 'receberMissoesDoPacoteCifrado')
  const { a, b, levar } = casas
  const id = 'mission-k20-diverge'
  const { sucessora } = await divergir(casas, id)
  assert.equal(sucessora.recibo.contagens.avancadas, 1, 'a história de B contida na de A: a de A é sucessora e entra')
  assert.equal(b.banco((db) => linha(db, id)).corpo.generation, 2)
  const antes = b.banco((db) => linha(db, id))

  const { recibo } = await levar(a, b)
  assert.deepEqual(recibo.porMissao, [{ id, resultado: 'conflitos' }])
  const depois = b.banco((db) => linha(db, id))
  assert.deepEqual([depois.estado, depois.atualizado_em, depois.corpo.currentStep, depois.corpo.lease?.sessionId, depois.corpo.generation],
    [antes.estado, antes.atualizado_em, 'passo B', 'sessao-b', 2], 'o relógio à frente de A decidiu ou a divergência mexeu no estado local')
  assert.equal(depois.versao, antes.versao + 1)
  const conflito = depois.corpo.conflicts.find((item) => item.kind === 'entre-casas')
  assert.ok(conflito, 'a divergência offline precisa virar conflito explícito')
  assert.deepEqual({ maquina: conflito.machine, geracao: conflito.received.generation, lease: conflito.received.lease, campo: conflito.fields.currentStep, local: conflito.storedLease, so: conflito.eventsOnlyInPackage.length },
    { maquina: 'maquina-a', geracao: 2, lease: 'sessao-a2', campo: 'passo A', local: 'sessao-b', so: 2 })
  // O dono vê o conflito no reconciliador (K24).
  const reconciliacao = b.banco((db) => loja.listarParaReconciliacao(db, { agora: '2026-12-27T00:00:00.000Z' }))
  assert.deepEqual(reconciliacao.conflitos.map((item) => item.id), [id])
  // O mesmo pacote de novo não repete o conflito.
  await levar(a, b)
  assert.equal(b.banco((db) => linha(db, id)).corpo.conflicts.filter((item) => item.kind === 'entre-casas').length, 1)
}))

test('K20: a resolução explícita do dono sobe a geração acima das duas casas; o escritor de geração superada é recusado nas duas; a volta converge e a posse nova nasce só pela aquisição', () => comDuasCasas(async (casas) => {
  exigir(loja, 'resolverConflitoEntreCasas')
  const { a, b, levar } = casas
  const id = 'mission-k20-resolve'
  await divergir(casas, id)
  await levar(a, b)
  const comConflito = b.banco((db) => linha(db, id))
  const conflito = (comConflito.corpo.conflicts ?? []).find((item) => item.kind === 'entre-casas')
  assert.ok(conflito, 'a divergência offline precisa virar conflito entre casas antes da resolução')
  const base = { missionId: id, conflitoId: conflito.id, responsavel: 'weriton', motivo: 'vale o que A fez', versaoBase: comConflito.versao, maquina: b.maquina }
  assert.deepEqual(b.banco((db) => loja.resolverConflitoEntreCasas(db, { ...base, escolha: 'qualquer' })).motivo, 'escolha-desconhecida')
  assert.equal(b.banco((db) => loja.resolverConflitoEntreCasas(db, { ...base, responsavel: '' })).motivo, 'sem-responsavel')
  const resolvido = b.banco((db) => loja.resolverConflitoEntreCasas(db, { ...base, escolha: 'recebida' }))
  assert.equal(resolvido.ok, true)
  const emB = b.banco((db) => linha(db, id))
  assert.deepEqual([emB.corpo.currentStep, emB.corpo.generation, emB.corpo.lease, emB.corpo.conflicts], ['passo A', 3, null, undefined])
  assert.deepEqual([emB.corpo.resolvedConflicts.at(-1).choice, emB.corpo.transitions.at(-1).kind], ['recebida', 'offline-conflict-resolved'])

  // A sessão de B, com a geração 2, é recusada (cerco), e o que ela trazia vira conflito.
  const velhaB = b.banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-b', generation: 2, lease: 'sessao-b', updatedAt: '2030-06-01T00:00:00.000Z', currentStep: 'passo B2' })], { maquina: b.maquina }))
  assert.deepEqual([velhaB.aplicadas, velhaB.conflitos], [0, 1])
  assert.equal(b.banco((db) => linha(db, id)).corpo.currentStep, 'passo A')

  // A volta: a história de A está contida na de B, então a resolvida entra em A.
  const { recibo } = await levar(b, a)
  assert.deepEqual(recibo.porMissao, [{ id, resultado: 'avancadas' }])
  const emA = a.banco((db) => linha(db, id))
  assert.deepEqual([emA.corpo.currentStep, emA.corpo.generation, emA.corpo.lease], ['passo A', 3, null])
  const velhaA = a.banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-a2', generation: 2, lease: 'sessao-a2', updatedAt: '2030-06-02T00:00:00.000Z', currentStep: 'passo A2' })], { maquina: a.maquina }))
  assert.deepEqual([velhaA.aplicadas, velhaA.conflitos], [0, 1], 'o escritor superado de A gravou por cima')
  const nova = a.banco((db) => loja.adquirirLeaseDaMissao(db, { missionId: id, projectId: PROJETO, sessionId: 'sessao-a3', lido: loja.lerMissao(db, { missionId: id }), maquina: a.maquina }))
  assert.deepEqual([nova.ok, nova.missao.payload.generation], [true, 4])
}))

test('K20: o conflito registrado em B, levado a A antes da decisão, não passa a versão de B por cima da de A: vem espelhado com o mesmo ID; decidir em A resolve nas duas e a volta converge', () => comDuasCasas(async (casas) => {
  exigir(loja, 'resolverConflitoEntreCasas')
  const { a, b, levar } = casas
  const id = 'mission-k20-espelho'
  await divergir(casas, id)
  await levar(a, b)
  const emB = b.banco((db) => linha(db, id))
  const deB = (emB.corpo.conflicts ?? []).find((item) => item.kind === 'entre-casas')
  assert.ok(deB, 'controle: B registrou a divergência')

  const { recibo } = await levar(b, a)
  assert.deepEqual(recibo.porMissao, [{ id, resultado: 'conflitos' }], 'a versão de B, ainda sem decisão, passou por cima da de A')
  const emA = a.banco((db) => linha(db, id))
  assert.deepEqual([emA.corpo.currentStep, emA.corpo.lease?.sessionId], ['passo A', 'sessao-a2'], 'A perdeu a própria versão sem decisão do dono')
  const espelho = (emA.corpo.conflicts ?? []).find((item) => item.id === deB.id)
  assert.ok(espelho, 'o conflito precisa chegar a A com o mesmo ID')
  assert.deepEqual([espelho.machine, espelho.received.fields.currentStep, espelho.received.lease], ['maquina-b', 'passo B', 'sessao-b'])

  const r = a.banco((db) => loja.resolverConflitoEntreCasas(db, { missionId: id, conflitoId: deB.id, escolha: 'local', responsavel: 'weriton', motivo: 'vale o que A fez', versaoBase: emA.versao, maquina: a.maquina }))
  assert.equal(r.ok, true)
  const volta = await levar(a, b)
  assert.deepEqual(volta.recibo.porMissao, [{ id, resultado: 'avancadas' }])
  const final = b.banco((db) => linha(db, id))
  assert.deepEqual([final.corpo.currentStep, final.corpo.generation, final.corpo.conflicts], ['passo A', 3, undefined], 'a decisão tomada em A não resolveu em B')
}))

test('K20: resolver ficando com o local também sobe a geração e guarda a escolha', () => comDuasCasas(async (casas) => {
  exigir(loja, 'resolverConflitoEntreCasas')
  const { a, b, levar } = casas
  const id = 'mission-k20-local'
  await divergir(casas, id)
  await levar(a, b)
  const comConflito = b.banco((db) => linha(db, id))
  const conflito = (comConflito.corpo.conflicts ?? []).find((item) => item.kind === 'entre-casas')
  assert.ok(conflito, 'a divergência offline precisa virar conflito entre casas antes da resolução')
  const r = b.banco((db) => loja.resolverConflitoEntreCasas(db, { missionId: id, conflitoId: conflito.id, escolha: 'local', responsavel: 'weriton', motivo: 'vale o que B fez', versaoBase: comConflito.versao }))
  assert.equal(r.ok, true)
  const emB = b.banco((db) => linha(db, id))
  assert.deepEqual([emB.corpo.currentStep, emB.corpo.generation, emB.corpo.resolvedConflicts.at(-1).choice], ['passo B', 3, 'local'])
}))

test('K20: na união, a "sucessora" com geração menor ou que tira do terminal sem geração nova é recusada (cerco), sem escrever', () => comCasa(({ banco }) => {
  exigir(loja, 'unirMissoesRecebidas')
  const id = 'mission-k20-cerco'
  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-c', generation: 3, updatedAt: '2026-12-20T10:00:00.000Z', currentStep: 'passo 3' })]))
  const local = banco((db) => db.prepare('SELECT * FROM missoes WHERE id = ?').get(id))
  const seus = banco((db) => db.prepare('SELECT * FROM missao_eventos WHERE missao_id = ?').all(id)).map((e) => ({ ...e }))
  const extra = { id: 'mission-event-forjado-k20', missao_id: id, tipo: 'updated', corpo: '{}', em: '2026-12-21T10:00:00.000Z', origem_maquina: 'maquina-a' }
  const corpoLocal = JSON.parse(local.corpo)
  const menor = { ...local, corpo: JSON.stringify({ ...corpoLocal, generation: 2, currentStep: 'passo forjado' }), atualizado_em: '2026-12-21T10:00:00.000Z' }
  const antes = banco((db) => linha(db, id))
  const r = banco((db) => loja.unirMissoesRecebidas(db, { missoes: [menor], eventos: [...seus, extra], origem: { maquina: 'maquina-a' } }))
  assert.deepEqual(r.porMissao, [{ id, resultado: 'recusadas' }], 'a sucessora de geração menor entrou')
  assert.deepEqual(banco((db) => linha(db, id)), antes)

  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-c', generation: 3, state: 'completed', updatedAt: '2026-12-22T10:00:00.000Z' })]))
  const terminal = banco((db) => db.prepare('SELECT * FROM missoes WHERE id = ?').get(id))
  const todos = banco((db) => db.prepare('SELECT * FROM missao_eventos WHERE missao_id = ?').all(id)).map((e) => ({ ...e }))
  const reaberta = { ...terminal, estado: 'in-progress', fechada_em: null, corpo: JSON.stringify({ ...JSON.parse(terminal.corpo), currentStep: 'reaberta sem geração' }), atualizado_em: '2026-12-23T10:00:00.000Z' }
  const r2 = banco((db) => loja.unirMissoesRecebidas(db, { missoes: [reaberta], eventos: [...todos, { ...extra, id: 'mission-event-forjado-k20-2', em: '2026-12-23T10:00:00.000Z' }], origem: { maquina: 'maquina-a' } }))
  assert.deepEqual(r2.porMissao, [{ id, resultado: 'recusadas' }], 'a recebida tirou a missão do terminal sem geração nova')
  assert.equal(banco((db) => linha(db, id)).estado, 'completed')
}))

const ALVO = Object.freeze({ recurso: 'omni:casa-de-teste', operacoes: ['arquivo.escrever'], ambiente: 'teste' })
const FRESCOR = '2027-01-10T00:00:00.000Z'
const consultaDaRotina = (maquina, classe = 'B1') => montarConsulta({
  momento: 'antes-do-efeito',
  efeito: { classe, operacao: classe === 'leitura' ? 'missao.ler' : 'arquivo.escrever', fronteiras: [] },
  alvo: { recurso: ALVO.recurso, ambiente: ALVO.ambiente, maquina },
  origem: ORIGEM_ROTINA,
  geracao: null,
  concessaoCitada: null
})
const decidir = (registro, maquina, instante, classe) => {
  const { decisao } = decidirAutoridade(registro, consultaDaRotina(maquina, classe), new Date(instante))
  return [decisao.resultado, decisao.motivo]
}

test('K20: revogação em A com B offline: em B o efeito coberto para quando o frescor vence; leitura e trabalho independente seguem; com o pacote, a revogação vale na chegada sem tocar nas missões de B', () => comDuasCasas(async ({ a, b, levar }) => {
  exigir(pacote, 'receberMissoesDoPacoteCifrado')
  await gravarConcessoes(a.casa, [concessaoDeTeste({
    id: 'concessao-de-a', maquina: 'maquina-a', outrasMaquinas: [{ maquina: 'maquina-b', frescorAte: FRESCOR }], alvos: [{ ...ALVO, operacoes: [...ALVO.operacoes] }], validade: JANELA_LARGA
  })])
  a.banco((db) => loja.gravarMissoes(db, [missao('mission-k20-concessao', { sessionId: 'sessao-a', updatedAt: '2026-12-20T10:00:00.000Z' })], { maquina: a.maquina }))
  await levar(a, b)
  await revogarAutoridade(a.casa, { alvo: { tipo: 'concessao', id: 'concessao-de-a', geracao: 1 }, canal: 'sessao-pc-do-dono', motivo: 'dono-revogou-em-a' })

  // B offline: não sabe da revogação; o efeito coberto vale só até o frescor.
  const offline = await lerRegistroAutoridade(b.casa)
  assert.deepEqual(decidir(offline, 'maquina-b', '2027-01-09T23:59:59.999Z'), ['permitir', 'concessao-vigente'])
  assert.deepEqual(decidir(offline, 'maquina-b', FRESCOR), ['negar', 'frescor-vencido'])
  assert.deepEqual(decidir(offline, 'maquina-b', '2027-03-01T00:00:00.000Z', 'leitura'), ['permitir', 'leitura-sem-efeito'], 'a leitura parou junto')
  // Trabalho independente em B segue (missão própria, sem a concessão).
  const independente = b.banco((db) => loja.gravarMissoes(db, [missao('mission-k20-independente', { sessionId: 'sessao-b', updatedAt: '2026-12-22T10:00:00.000Z', currentStep: 'trabalho de B' })], { maquina: b.maquina }))
  assert.equal(independente.aplicadas, 1)

  // O pacote chega: a revogação vale já, antes do frescor; as missões de B ficam.
  const { recibo } = await levar(a, b)
  assert.equal(recibo.autoridade.revogacoes, 1)
  const online = await lerRegistroAutoridade(b.casa)
  assert.deepEqual(decidir(online, 'maquina-b', '2027-01-01T00:00:00.000Z'), ['negar', 'concessao-revogada'], 'a revogação de A não valeu em B na chegada do pacote')
  assert.equal(b.banco((db) => linha(db, 'mission-k20-independente'))?.corpo.currentStep, 'trabalho de B', 'a chegada do pacote apagou ou trocou o trabalho de B')
}))

// ---------------------------------------------------------------------------------------------------------
// K25 · backup e restauração

function semearMissoes(banco) {
  banco((db) => loja.gravarMissoes(db, [
    missao('mission-k25-ativa', { sessionId: 'sessao-k25', updatedAt: '2026-12-20T10:00:00.000Z', currentStep: 'passo 1' }),
    missao('mission-k25-feita', { sessionId: 'sessao-k25', state: 'completed', updatedAt: '2026-12-20T11:00:00.000Z' })
  ]))
  banco((db) => loja.vincularSessaoAMissao(db, { missionId: 'mission-k25-ativa', projectId: PROJETO, sessionId: 'sessao-vinculada', at: '2026-12-20T12:00:00.000Z' }))
  const versao = banco((db) => loja.lerMissao(db, { missionId: 'mission-k25-ativa' })).version
  assert.equal(banco((db) => loja.pausarMissao(db, { missionId: 'mission-k25-ativa', responsavel: 'weriton', motivo: 'esperar a diretoria', versaoBase: versao, at: '2026-12-21T10:00:00.000Z' })).ok, true)
  const pausada = banco((db) => loja.lerMissao(db, { missionId: 'mission-k25-ativa' })).version
  assert.equal(banco((db) => loja.retomarMissaoPausada(db, { missionId: 'mission-k25-ativa', responsavel: 'weriton', versaoBase: pausada, at: '2026-12-22T10:00:00.000Z' })).ok, true)
}

const tudo = (db) => ({
  missoes: db.prepare('SELECT * FROM missoes ORDER BY id').all().map((l) => ({ ...l })),
  eventos: db.prepare('SELECT * FROM missao_eventos ORDER BY id').all().map((l) => ({ ...l }))
})

test('K25: backup pela foto e restauração com recibo de hash: transições, vínculos e eventos voltam íntegros, também numa casa nova', () => comCasa(async ({ casa, env, banco }) => {
  exigir(backup, 'fazerBackupDasMissoes')
  exigir(backup, 'restaurarMissoes')
  semearMissoes(banco)
  const original = banco(tudo)
  const arquivo = join(casa, 'missoes.backup.json')
  const feito = backup.fazerBackupDasMissoes(casa, arquivo, { env })
  const gravado = JSON.parse(readFileSync(arquivo, 'utf8'))
  assert.equal(feito.sha256, gravado.sha256)
  assert.deepEqual(feito.tabelas.missoes, banco((db) => pacote.retratoDaTabela(db, 'missoes')))
  assert.deepEqual(feito.tabelas.missao_eventos, banco((db) => pacote.retratoDaTabela(db, 'missao_eventos')))
  assert.throws(() => backup.fazerBackupDasMissoes(casa, arquivo, { env }), { code: 'saida-existe' })

  // Depois do backup a casa muda: missão nova, transição nova.
  banco((db) => loja.gravarMissoes(db, [missao('mission-k25-depois', { sessionId: 'sessao-k25', updatedAt: '2026-12-23T10:00:00.000Z' })]))
  const versao = banco((db) => loja.lerMissao(db, { missionId: 'mission-k25-ativa' })).version
  banco((db) => loja.reconciliarMissao(db, { missionId: 'mission-k25-ativa', acao: 'encerrar', responsavel: 'weriton', motivo: 'encerrada depois do backup', versaoBase: versao }))

  const recibo = backup.restaurarMissoes(casa, arquivo, { env })
  assert.equal(recibo.restaurado, true)
  assert.equal(recibo.sha256, feito.sha256, 'o recibo precisa trazer o hash do backup restaurado')
  assert.deepEqual(recibo.tabelas, { missoes: feito.tabelas.missoes, missao_eventos: feito.tabelas.missao_eventos })
  assert.ok(recibo.antes && existsSync(recibo.antes), 'o estado de antes da restauração precisa ficar num backup datado')
  assert.deepEqual(banco(tudo), original, 'a restauração não devolveu as missões e os eventos do backup')
  const ativa = banco((db) => linha(db, 'mission-k25-ativa'))
  assert.deepEqual(ativa.corpo.transitions.map((t) => t.kind), ['paused', 'resumed'])
  assert.deepEqual(ativa.corpo.linkedSessions.map((v) => v.sessionId), ['sessao-k25', 'sessao-vinculada'])
  const importacao = banco((db) => db.prepare(`SELECT fonte_sha256 FROM _importacoes WHERE tipo = 'missoes-restauracao'`).all())
  assert.deepEqual(importacao.map((l) => l.fonte_sha256), [feito.sha256])

  // Numa casa nova (outra pasta, outro omni.db) o mesmo backup volta igual.
  await comCasa(({ casa: outra, env: envOutra, banco: bancoOutra }) => {
    bancoOutra(() => null)
    const r = backup.restaurarMissoes(outra, arquivo, { env: envOutra })
    assert.equal(r.sha256, feito.sha256)
    assert.deepEqual(bancoOutra(tudo), original)
  })
}))

test('K25: pacote adulterado é recusado antes de tocar no banco; com o hash refeito, a conferência por retrato dentro da transação recusa e nada muda', () => comCasa(({ casa, env, banco }) => {
  exigir(backup, 'restaurarMissoes')
  semearMissoes(banco)
  const arquivo = join(casa, 'missoes.backup.json')
  backup.fazerBackupDasMissoes(casa, arquivo, { env })
  banco((db) => loja.gravarMissoes(db, [missao('mission-k25-depois', { sessionId: 'sessao-k25', updatedAt: '2026-12-23T10:00:00.000Z' })]))
  const antes = banco(tudo)
  const conteudo = JSON.parse(readFileSync(arquivo, 'utf8'))
  conteudo.linhas.missoes[0].objetivo = 'objetivo trocado por fora do Omni'
  const adulterado = join(casa, 'adulterado.json')
  writeFileSync(adulterado, JSON.stringify(conteudo))
  assert.throws(() => backup.restaurarMissoes(casa, adulterado, { env }), { code: 'pacote-adulterado' })
  assert.deepEqual(banco(tudo), antes, 'o pacote adulterado mexeu no banco')

  const { sha256: _velho, ...resto } = conteudo
  const refeito = join(casa, 'refeito.json')
  writeFileSync(refeito, JSON.stringify({ ...resto, sha256: sha256(JSON.stringify(resto)) }))
  assert.throws(() => backup.restaurarMissoes(casa, refeito, { env }), { code: 'restauracao-divergente' })
  assert.deepEqual(banco(tudo), antes, 'a restauração divergente deixou estado misto')
}))

test('K25: falha no meio da restauração não deixa estado misto: nada muda, nem recibo, nem backup do antes', () => comCasa(({ casa, env, banco }) => {
  exigir(backup, 'restaurarMissoes')
  semearMissoes(banco)
  const arquivo = join(casa, 'missoes.backup.json')
  backup.fazerBackupDasMissoes(casa, arquivo, { env })
  banco((db) => loja.gravarMissoes(db, [missao('mission-k25-depois', { sessionId: 'sessao-k25', updatedAt: '2026-12-23T10:00:00.000Z' })]))
  const antes = banco(tudo)
  const importacoes = () => banco((db) => db.prepare(`SELECT count(*) AS n FROM _importacoes`).get().n)
  const contagem = importacoes()
  let vistos = 0
  assert.throws(() => backup.restaurarMissoes(casa, arquivo, {
    env,
    aoPasso: (passo) => {
      vistos += 1
      if (passo === 'linhas-gravadas') throw new Error('pane simulada no meio da restauração')
    }
  }), /pane simulada/)
  assert.equal(vistos, 1, 'o ponto de observação não rodou')
  assert.deepEqual(banco(tudo), antes, 'a falha no meio deixou estado misto')
  assert.equal(importacoes(), contagem)
  const sobras = readdirSync(env.OMNI_CASA_BANCO).filter((nome) => nome.startsWith('missoes-antes-de-restaurar-'))
  assert.deepEqual(sobras, [], 'o backup do antes ficou sem restauração')
}))

// ---------------------------------------------------------------------------------------------------------
// Parciais fechados da EN5.5d: a reabertura pela linha de comando (missao-reabrir, ao lado de
// missoes-reconciliacao e missao-reconciliar) e o conflito entre casas em missão terminal no reconciliador.

const CLI = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url))

function cli(env, args) {
  const run = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, windowsHide: true })
  let saida = null
  try { saida = JSON.parse(run.stdout) } catch { saida = null }
  assert.ok(saida, `a CLI não devolveu JSON: ${run.stdout} ${run.stderr}`)
  return { status: run.status, saida }
}

const comandoDeReabrir = (casa, missionId, geracao) => registrarComandoDoDono(casa, {
  missao: { id: missionId, geracao }, classes: ['B1'], alvos: [{ recurso: ciclo.RECURSO_DAS_MISSOES, operacoes: [ciclo.OPERACAO_REABRIR_MISSAO], ambiente: 'casa' }],
  janela: janelaViva(), canal: 'sessao-pc-do-dono', evidencia: { algoritmo: 'sha256', valor: 'c'.repeat(64) }, maquina: maquinaAtual()
})

test('K10 pela CLI: missao-reabrir passa pelo avaliador único; sem autoridade recusa com código 1 e nada muda; com o comando do dono citado reabre na geração g+1, com lease zerado e a consulta gravada como autorização', () => comCasa(async ({ casa, env, banco }) => {
  const id = 'mission-k10-cli'
  banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-k10c', generation: 4, state: 'completed', updatedAt: '2026-12-11T10:00:00.000Z' })]))
  // O lease que sobrou na linha terminal (como um escritor antigo deixaria): a reabertura precisa zerá-lo.
  banco((db) => db.prepare(`UPDATE missoes SET corpo = json_set(corpo, '$.lease', json('{"sessionId":"sessao-k10c","acquiredAt":"2026-12-11T09:00:00.000Z"}')) WHERE id = ?`).run(id))
  const terminal = banco((db) => linha(db, id))
  assert.deepEqual([terminal.estado, terminal.corpo.generation, terminal.corpo.lease?.sessionId], ['completed', 4, 'sessao-k10c'], 'controle: terminal na geração 4 com lease')
  const pedir = (...extra) => cli(env, ['missao-reabrir', '--missao', id, '--responsavel', 'weriton', '--motivo', 'faltou o anexo do relatório', '--versao-base', String(terminal.versao), ...extra])
  const recusa = (r) => [r.status, r.saida.ok, r.saida.motivo, r.saida.negadoPor]

  // Registro vazio: recusa. Depois, com o comando desta missão já no registro, a CLI não o pega sozinha: sem comando
  // citado a origem é indeterminada; o citado que não existe, idem; o comando do dono de outra missão é fora do escopo.
  assert.deepEqual(recusa(pedir()), [1, false, 'sem-autoridade', 'origem-indeterminada'], 'a CLI reabriu sem autoridade')
  const deOutra = await comandoDeReabrir(casa, 'mission-k10-outra', 4)
  const comando = await comandoDeReabrir(casa, id, 4)
  assert.deepEqual(recusa(pedir()), [1, false, 'sem-autoridade', 'origem-indeterminada'], 'a CLI reabriu sem comando citado')
  assert.deepEqual(recusa(pedir('--comando', 'comando-que-nao-existe')), [1, false, 'sem-autoridade', 'origem-indeterminada'], 'comando inexistente concedeu')
  assert.deepEqual(recusa(pedir('--comando', deOutra.id)), [1, false, 'sem-autoridade', 'fora-do-escopo'], 'o comando de outra missão concedeu a reabertura desta')
  assert.deepEqual(banco((db) => linha(db, id)), terminal, 'sem autoridade a CLI mudou a missão')

  const reaberta = pedir('--comando', comando.id)
  assert.equal(reaberta.status, 0, JSON.stringify(reaberta.saida))
  assert.deepEqual([reaberta.saida.ok, reaberta.saida.estado, reaberta.saida.geracao, reaberta.saida.estadoDoEfeito], [true, 'open', 5, 'aplicado'], JSON.stringify(reaberta.saida))
  const consulta = reaberta.saida.autoridade?.consultaPreEfeito
  assert.match(String(consulta), /^consulta-/, 'a reabertura não trouxe a consulta imediatamente antes do efeito')
  const aberta = banco((db) => linha(db, id))
  assert.deepEqual([aberta.estado, aberta.fechada_em, aberta.corpo.generation, aberta.corpo.lease, aberta.versao], ['open', null, 5, null, terminal.versao + 1],
    'a reabertura precisa abrir a geração g+1 com o lease zerado')
  const t = aberta.corpo.transitions.at(-1)
  assert.deepEqual([t.kind, t.by, t.reason, t.origin, t.authorization, t.previousGeneration], ['reopened', 'weriton', 'faltou o anexo do relatório', 'portao', consulta, 4],
    'a transição não gravou a consulta do avaliador como autorização')
  // A mesma decisão com a versão lida antes é conflito e não escreve.
  const velha = pedir('--comando', comando.id)
  assert.deepEqual([velha.status, velha.saida.motivo], [1, 'conflito-de-versao'])
  assert.deepEqual(banco((db) => linha(db, id)), aberta)
}))

// A divergência offline com B já terminal: B encerra a missão antes de receber o trabalho de A.
async function divergirComTerminal(casas, id) {
  const { a, b, levar } = casas
  await divergir(casas, id)
  b.banco((db) => loja.gravarMissoes(db, [missao(id, { sessionId: 'sessao-b', generation: 2, state: 'completed', updatedAt: '2026-12-26T04:00:00.000Z', currentStep: 'passo B final' })], { maquina: b.maquina }))
  assert.equal(b.banco((db) => linha(db, id)).estado, 'completed', 'controle: B encerrou offline')
  await levar(a, b)
}

test('K20 no reconciliador: missão terminal com conflito entre casas pendente aparece marcada terminal-com-conflito e exige reabrir; resolver continua recusando', () => comDuasCasas(async (casas) => {
  const { b } = casas
  const id = 'mission-k20-terminal'
  await divergirComTerminal(casas, id)
  const comConflito = b.banco((db) => linha(db, id))
  const conflito = (comConflito.corpo.conflicts ?? []).find((item) => item.kind === 'entre-casas')
  assert.deepEqual([comConflito.estado, Boolean(conflito)], ['completed', true], 'controle: terminal com conflito entre casas pendente')

  const lista = b.banco((db) => loja.listarParaReconciliacao(db, { agora: '2026-12-27T00:00:00.000Z' }))
  const item = lista.conflitos.find((c) => c.id === id)
  assert.ok(item, 'a missão terminal com conflito entre casas não chegou ao dono')
  assert.deepEqual([item.estado, item.marca, item.exigeReabrir, item.versao], ['completed', 'terminal-com-conflito', true, comConflito.versao])
  assert.ok(item.falta.includes('reabertura-autorizada-antes-de-resolver'), `a terminal não diz que exige reabrir: ${JSON.stringify(item.falta)}`)
  assert.ok(item.conflitos.some((c) => c.id === conflito.id && c.kind === 'entre-casas'), 'o conflito entre casas não veio com a terminal')

  const r = b.banco((db) => loja.resolverConflitoEntreCasas(db, { missionId: id, conflitoId: conflito.id, escolha: 'local', responsavel: 'weriton', motivo: 'vale o que B fez', versaoBase: comConflito.versao, maquina: b.maquina }))
  assert.deepEqual([r.ok, r.motivo], [false, 'terminal'], 'resolver passou a aceitar conflito em missão terminal')
  assert.deepEqual(b.banco((db) => linha(db, id)), comConflito, 'a recusa escreveu')
}))

test('K20 no reconciliador (guarda): ativa com conflito entre casas segue listada como antes; terminal sem conflito e terminal só com conflito da própria casa não aparecem', () => comDuasCasas(async (casas) => {
  const { a, b, levar } = casas
  const ativa = 'mission-k20-guarda-ativa'
  await divergir(casas, ativa)
  await levar(a, b)
  b.banco((db) => loja.gravarMissoes(db, [missao('mission-k20-guarda-fim', { sessionId: 'sessao-g', state: 'completed', updatedAt: '2026-12-20T10:00:00.000Z' })], { maquina: b.maquina }))
  // Terminal com conflito só da própria casa (K8): não é o caso entre casas e não entra.
  b.banco((db) => loja.gravarMissoes(db, [missao('mission-k20-guarda-k8', { sessionId: 'sessao-k8', state: 'completed', updatedAt: '2026-12-20T10:00:00.000Z' })], { maquina: b.maquina }))
  b.banco((db) => db.prepare(`UPDATE missoes SET corpo = json_set(corpo, '$.conflicts', json('[{"kind":"generation","generation":1,"fields":{"currentStep":"x"}}]')) WHERE id = ?`).run('mission-k20-guarda-k8'))

  const lista = b.banco((db) => loja.listarParaReconciliacao(db, { agora: '2026-12-27T00:00:00.000Z' }))
  assert.deepEqual(lista.conflitos.map((c) => c.id), [ativa], 'a lista de conflitos mudou para a ativa ou passou a trazer terminal sem conflito entre casas')
  const item = lista.conflitos[0]
  assert.deepEqual(Object.keys(item).sort(), ['conflitos', 'estado', 'falta', 'geracao', 'id', 'lease', 'objetivo', 'projeto', 'ultimoMovimento', 'versao'], 'a ativa com conflito ganhou ou perdeu campos')
  assert.deepEqual(item.falta, ['decisao-do-dono-sobre-os-campos-divergentes'])
  assert.ok(lista.incertas.some((c) => c.id === ativa && c.motivo === 'conflito-nao-resolvido'), 'a ativa com conflito saiu das incertas')
  for (const nome of ['candidatas', 'conflitos', 'vinculos', 'pausadas', 'esperas', 'incertas']) {
    for (const fora of ['mission-k20-guarda-fim', 'mission-k20-guarda-k8']) {
      assert.ok(!lista[nome].some((c) => c.id === fora), `${fora} apareceu em ${nome}`)
    }
  }
}))
