// EN5.5c · Ciclo de vida das missões duráveis (bloco 05: K6, K7, K15, K16, K24; portão G5, AC32; K16 e K24
// também AC04; K6 também AC23 e AC14). Tudo em casa temporária, nada da casa real. Regras provadas aqui:
// - K6: um processo novo sobre o mesmo omni.db (reinício simulado) traz só a missão da sessão no projeto, o
//   checkpoint dela e a decisão vigente pelo ID; o efeito com a consulta do turno antigo é recusado; com a
//   reconsulta ele executa; a decisão revogada entre o desligamento e a retomada bloqueia o efeito;
// - K7: pausa só com motivo e responsável; pausada não volta a andar pela sincronização, pela volta ao projeto
//   nem pelo turno do hook; a retomada é explícita (comando da sessão ou CLI do dono), com quem e quando, e a
//   posse nova segue a 5.5b (geração + 1, lease por compare-and-set);
// - K15: espera com qual dependência ou decisão e quando reavaliar; resolvida não é pedida de novo; a pulsação
//   atualiza o progresso sem entrar no histórico; passar do prazo não cria job, lembrete nem execução;
// - K16: omni.db ou ciclo local fora: o turno recebe estado incerto com o que falta; o último visto nunca vira
//   "Objetivo vivo"; a retomada e o reconciliador dizem o que falta e não inventam listas;
// - K24: o dono vê candidatas, incertas, conflitos, vínculos e perdidas pela CLI (só leitura); reconciliar exige
//   responsável e motivo, grava a transição com versão-base e a versão velha vira conflito explícito.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { consultarAvaliador, origemDoDono, registrarComandoDoDono, revogarAutoridade } from '../runtime/autoridade-efeito.mjs'
import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import {
  gravarMissoes,
  lerMissao,
  listarParaReconciliacao,
  pausarMissao,
  pulsarMissao,
  reconciliarMissao,
  registrarEspera,
  resolverEspera,
  retomarMissaoPausada
} from '../runtime/casa/loja-operacao.mjs'
import { caminhoDoCiclo, lerCicloOperacional, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lerReconciliacao, retomarAposReinicio, transicionarMissao } from '../runtime/missao-ciclo-de-vida.mjs'
import { FALTA_CICLO_LOCAL, FALTA_OMNI_DB } from '../runtime/missao-projeto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { registrarCheckpoint } from '../runtime/persistencia-contexto.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const RAIZ = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(RAIZ, 'runtime', 'cli.mjs')
const digitalDe = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const linhaDoObjetivoVivo = (texto) => (texto.match(/Objetivo vivo: "[^"]*"/u) ?? [''])[0]

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en55c-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  for (const chave of ['OMNI_CASA_BANCO', 'OMNI_CASA_SEM_SQLITE', 'OMNI_FRONTEIRA_WHATSAPP']) delete env[chave]
  const chaves = ['OMNI_HOME', 'CLAUDE_PLUGIN_DATA', 'OMNI_CASA_BANCO', 'OMNI_FRONTEIRA_WHATSAPP', 'OMNI_CASA_SEM_SQLITE']
  const anteriores = Object.fromEntries(chaves.map((chave) => [chave, process.env[chave]]))
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  for (const chave of ['OMNI_CASA_BANCO', 'OMNI_FRONTEIRA_WHATSAPP', 'OMNI_CASA_SEM_SQLITE']) delete process.env[chave]
  try {
    return await executar({ raiz, env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

// Banco descartável só para os testes da loja.
function comBanco(uso) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-en55c-loja-'))
  try {
    return comBancoDaCasa(casa, 'omni', uso, {})
  } finally {
    rmSync(casa, { recursive: true, force: true })
  }
}

async function registrarProjetos(casa, raiz) {
  const maquina = maquinaDoContrato()
  const dirs = { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta') }
  await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina, caminho: dirs.alfa }] })
  await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina, caminho: dirs.beta }] })
  return dirs
}

const turno = (env, session_id, cwd, prompt, opcoes) => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
const ativar = (env, session_id, cwd) => turno(env, session_id, cwd, '/omni:omni')
const perguntar = (env, session_id, cwd, prompt) => turno(env, session_id, cwd, prompt, { contextOnly: true })

async function sessaoDe(casa, session_id) {
  const { sessions } = await lerCicloOperacional(casa)
  return sessions.find((s) => s.sessionFingerprint === digitalDe(session_id)) ?? null
}

// Chamadas que podem lançar viram falha por asserção (regra da mutação: morte por exceção não conta).
async function semLancar(rotulo, executar) {
  try {
    return await executar()
  } catch (erro) {
    assert.fail(`${rotulo} lançou: ${erro?.stack ?? erro}`)
  }
}

const sincronizar = (casa, rotulo = 'sincronização') => semLancar(rotulo, () => sincronizarMissoesDuraveis(casa))

function linhaDaMissao(casa, id) {
  const linha = comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT id, objetivo, estado, corpo, fechada_em, atualizado_em, versao FROM missoes WHERE id = ?').get(id), {})
  return linha ? { ...linha, corpo: JSON.parse(linha.corpo) } : null
}

const eventosDaMissao = (casa, id) => comBancoDaCasa(casa, 'omni', (db) =>
  db.prepare('SELECT tipo, corpo, em FROM missao_eventos WHERE missao_id = ? ORDER BY em, id').all(id).map((linha) => ({ tipo: linha.tipo, corpo: JSON.parse(linha.corpo), em: linha.em })), {})

const versaoDe = (casa, id) => linhaDaMissao(casa, id)?.versao

// Mexe no ciclo como um gravador faria (rename do arquivo inteiro).
async function editarSessaoNoCiclo(casa, session_id, mudar) {
  const caminho = caminhoDoCiclo(casa)
  const ciclo = JSON.parse(await readFile(caminho, 'utf8'))
  const sessao = ciclo.sessions.find((s) => s.sessionFingerprint === digitalDe(session_id))
  assert.ok(sessao, 'a sessão precisa existir no ciclo')
  mudar(sessao)
  await writeFile(`${caminho}.teste`, `${JSON.stringify(ciclo, null, 2)}\n`, 'utf8')
  await rename(`${caminho}.teste`, caminho)
}

async function missaoNoProjeto(env, casa, dirs, session_id, marca) {
  await ativar(env, session_id, dirs.alfa)
  await turno(env, session_id, dirs.alfa, `Meu objetivo é fechar o relatório ${marca} da diretoria.`)
  await sincronizar(casa, `sincronização de ${session_id}`)
  const sessao = await sessaoDe(casa, session_id)
  assert.match(linhaDaMissao(casa, sessao.missionId)?.objetivo ?? '', new RegExp(marca), 'controle: a missão foi gravada no omni.db')
  return sessao
}

const missao = (extra = {}) => ({
  id: 'mission-k7',
  objective: 'fechar o relatório da diretoria',
  state: 'in-progress',
  priority: 70,
  payload: { sessionId: 'session-s', projectId: 'projeto-alfa', currentStep: 'passo 1', nextAction: 'revisar a planilha', openTasks: ['conferir os anexos'], generation: 1, lease: { sessionId: 'session-s', acquiredAt: '2026-12-01T10:00:00.000Z' }, lastMovementAt: '2026-12-01T10:00:00.000Z' },
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  closedAt: null,
  ...extra
})
const corpoDe = (db, id) => JSON.parse(db.prepare('SELECT corpo FROM missoes WHERE id = ?').get(id).corpo)
const linhaCrua = (db, id) => ({ ...db.prepare('SELECT objetivo, estado, fechada_em, atualizado_em, versao FROM missoes WHERE id = ?').get(id) })
const eventosCrus = (db, id) => db.prepare('SELECT tipo, corpo, em FROM missao_eventos WHERE missao_id = ? ORDER BY em, id').all(id).map((linha) => ({ tipo: linha.tipo, corpo: JSON.parse(linha.corpo), em: linha.em }))

// ---------------------------------------------------------------------------------------------------
// K7 · pausa com motivo; retomada explícita e registrada

test('K7: pausar sem motivo, sem responsável ou sem versão-base é recusado sem escrever; com motivo a pausa grava quem e quando, solta o lease, bloqueia e deixa evento', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    const v = lerMissao(db, { missionId: 'mission-k7' }).version
    const antes = linhaCrua(db, 'mission-k7')
    assert.deepEqual(pausarMissao(db, { missionId: 'mission-k7', responsavel: 'weriton', versaoBase: v }), { ok: false, motivo: 'sem-motivo' }, 'pausa sem motivo aceita')
    assert.deepEqual(pausarMissao(db, { missionId: 'mission-k7', responsavel: 'weriton', motivo: '  ', versaoBase: v }), { ok: false, motivo: 'sem-motivo' }, 'pausa com motivo vazio aceita')
    assert.deepEqual(pausarMissao(db, { missionId: 'mission-k7', motivo: 'esperar a diretoria', versaoBase: v }), { ok: false, motivo: 'sem-responsavel' }, 'pausa sem responsável aceita')
    assert.deepEqual(pausarMissao(db, { missionId: 'mission-k7', responsavel: 'weriton', motivo: 'esperar a diretoria' }), { ok: false, motivo: 'sem-versao-base' }, 'pausa sem versão-base aceita')
    assert.deepEqual(linhaCrua(db, 'mission-k7'), antes, 'a recusa escreveu na linha')
    assert.equal(eventosCrus(db, 'mission-k7').length, 1, 'a recusa deixou evento')

    const r = pausarMissao(db, { missionId: 'mission-k7', responsavel: 'weriton', motivo: 'esperar a diretoria decidir', versaoBase: v, at: '2026-12-02T09:00:00.000Z' })
    assert.equal(r.ok, true, `a pausa com motivo foi recusada: ${JSON.stringify(r)}`)
    const corpo = corpoDe(db, 'mission-k7')
    assert.deepEqual(corpo.pause, { reason: 'esperar a diretoria decidir', by: 'weriton', at: '2026-12-02T09:00:00.000Z' })
    assert.equal(corpo.lease, null, 'a pausada ficou com lease')
    assert.equal(corpo.generation, 1, 'a pausa mexeu na geração')
    assert.equal(linhaCrua(db, 'mission-k7').estado, 'blocked')
    assert.equal(linhaCrua(db, 'mission-k7').versao, v + 1)
    const evento = eventosCrus(db, 'mission-k7').at(-1)
    assert.equal(evento.tipo, 'blocked')
    assert.deepEqual([evento.corpo.transition.kind, evento.corpo.transition.by, evento.corpo.transition.reason, evento.corpo.transition.baseVersion], ['paused', 'weriton', 'esperar a diretoria decidir', v])
    assert.equal(pausarMissao(db, { missionId: 'mission-k7', responsavel: 'weriton', motivo: 'de novo', versaoBase: v + 1 }).motivo, 'ja-pausada')

    // A gravação inteira da antiga dona (mesma geração, lease dela na cópia) não tira a pausa nem escreve:
    // a mudança vira conflito explícito e a linha segue pausada e bloqueada.
    const pausadaAntes = linhaCrua(db, 'mission-k7')
    const daDona = gravarMissoes(db, [missao({ payload: { ...missao().payload, nextAction: 'ACAO-DEPOIS-DA-PAUSA' }, updatedAt: '2026-12-02T10:00:00.000Z' })])
    assert.equal(daDona.aplicadas, 0, 'a gravação da antiga dona escreveu na missão pausada')
    const depoisDaGravacao = corpoDe(db, 'mission-k7')
    assert.ok(objetoComPausa(depoisDaGravacao), 'a gravação da antiga dona tirou a pausa')
    assert.equal(depoisDaGravacao.nextAction, 'revisar a planilha', 'a gravação mexeu no campo vivo da pausada')
    assert.equal(linhaCrua(db, 'mission-k7').estado, 'blocked', 'a gravação tirou a pausada do bloqueio')
    assert.equal(linhaCrua(db, 'mission-k7').atualizado_em, pausadaAntes.atualizado_em, 'a gravação mexeu no relógio da pausada')
  })
})
const objetoComPausa = (corpo) => corpo?.pause !== null && typeof corpo?.pause === 'object'

test('K7: pausada não é retomada automaticamente: a sincronização não a tira da pausa, o turno do hook não a põe em foco nem por consulta, a sessão que a carregava deixa de gravar nela e a volta ao projeto não a retoma', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    const dona = await missaoNoProjeto(env, casa, dirs, 'sessao-k7', 'OBJ-K7')
    const id = dona.missionId
    const pausa = transicionarMissao(casa, 'pausar', { missionId: id, responsavel: 'weriton', motivo: 'esperar a diretoria decidir o escopo', versaoBase: versaoDe(casa, id) })
    assert.equal(pausa.ok, true, `controle: a pausa pela casa falhou: ${JSON.stringify(pausa)}`)
    const eventosDaPausa = eventosDaMissao(casa, id).length

    // Turno do hook: nem em foco, nem pela citação do ID (contextOnly não passa pelo observador).
    const emFoco = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-k7', dirs.alfa, 'onde paramos com o relatório OBJ-K7?')))
    assert.doesNotMatch(emFoco, /OBJ-K7/, `o turno pôs a pausada em foco (veio: ${emFoco})`)
    const citada = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-k7', dirs.alfa, `onde paramos com a ${id}?`)))
    assert.doesNotMatch(citada, /OBJ-K7/, `a citação do ID trouxe a pausada como objetivo vivo (veio: ${citada})`)

    // Sincronização com a sessão ainda carregando a missão viva no ciclo local: não tira a pausa.
    await sincronizar(casa, 'sincronização depois da pausa')
    const depois = linhaDaMissao(casa, id)
    assert.equal(depois.estado, 'blocked', 'a sincronização tirou a pausada de bloqueada')
    assert.equal(depois.corpo.pause?.reason, 'esperar a diretoria decidir o escopo', 'a sincronização apagou a pausa')
    assert.equal(depois.corpo.lease, null, 'a sincronização devolveu o lease à pausada')
    assert.deepEqual(eventosDaMissao(casa, id).slice(eventosDaPausa).filter((e) => ['resumed', 'updated'].includes(e.tipo)), [], 'a sincronização retomou a pausada (evento de retomada ou atualização)')

    // A sessão que a carregava, no pedido seguinte, deixa a pausada e abre missão própria.
    await turno(env, 'sessao-k7', dirs.alfa, 'anotei mais uma coisa do relatório')
    const propria = await sessaoDe(casa, 'sessao-k7')
    assert.notEqual(propria.missionId, id, 'a sessão seguiu gravando na missão pausada')
    assert.deepEqual([propria.lostMissions?.at(-1)?.missionId, propria.lostMissions?.at(-1)?.paused], [id, true], 'a saída da pausada não ficou registrada na sessão')

    // Volta ao projeto: a viajante pausada em Alfa enquanto estava em Beta não é retomada na volta.
    const viaja = await missaoNoProjeto(env, casa, dirs, 'sessao-k7-viaja', 'OBJ-K7V')
    await turno(env, 'sessao-k7-viaja', dirs.beta, 'Meu objetivo é migrar o cadastro OBJ-K7V-BETA para o servidor novo.')
    await sincronizar(casa, 'sincronização da viagem')
    assert.equal(transicionarMissao(casa, 'pausar', { missionId: viaja.missionId, responsavel: 'weriton', motivo: 'congelar até o orçamento', versaoBase: versaoDe(casa, viaja.missionId) }).ok, true, 'controle: pausa da viajante')
    await turno(env, 'sessao-k7-viaja', dirs.alfa, 'voltando ao relatório')
    const deVolta = await sessaoDe(casa, 'sessao-k7-viaja')
    assert.notEqual(deVolta.missionId, viaja.missionId, 'a volta ao projeto retomou a missão pausada')
    const pausadaNaVolta = linhaDaMissao(casa, viaja.missionId)
    assert.deepEqual([pausadaNaVolta.estado, pausadaNaVolta.corpo.lease, pausadaNaVolta.corpo.generation, Boolean(pausadaNaVolta.corpo.pause)], ['blocked', null, 1, true], 'a volta ao projeto mexeu na pausada')
  })
})

test('K7: a retomada é explícita e registrada: pela CLI do dono tira a pausa com quem e quando, sem lease; pelo comando retomar da sessão adquire com geração + 1 e lease (5.5b)', async () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    pausarMissao(db, { missionId: 'mission-k7', responsavel: 'weriton', motivo: 'esperar', versaoBase: lerMissao(db, { missionId: 'mission-k7' }).version, at: '2026-12-02T09:00:00.000Z' })
    const v = lerMissao(db, { missionId: 'mission-k7' }).version
    assert.equal(retomarMissaoPausada(db, { missionId: 'mission-k7', versaoBase: v }).motivo, 'sem-responsavel', 'retomada sem responsável aceita')
    const r = retomarMissaoPausada(db, { missionId: 'mission-k7', responsavel: 'weriton', versaoBase: v, at: '2026-12-03T08:00:00.000Z' })
    assert.equal(r.ok, true, JSON.stringify(r))
    const corpo = corpoDe(db, 'mission-k7')
    assert.equal(corpo.pause, undefined, 'a retomada não tirou a pausa')
    assert.deepEqual([corpo.lease, corpo.generation], [null, 1], 'a retomada pela CLI deu lease ou subiu a geração')
    assert.equal(linhaCrua(db, 'mission-k7').estado, 'in-progress')
    const evento = eventosCrus(db, 'mission-k7').at(-1)
    assert.deepEqual([evento.tipo, evento.corpo.transition.kind, evento.corpo.transition.by, evento.em], ['resumed', 'resumed', 'weriton', '2026-12-03T08:00:00.000Z'], 'a retomada não registrou quem e quando')
  })
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    const dona = await missaoNoProjeto(env, casa, dirs, 'sessao-k7-dona', 'OBJ-K7R')
    const id = dona.missionId
    assert.equal(transicionarMissao(casa, 'pausar', { missionId: id, responsavel: 'weriton', motivo: 'congelar', versaoBase: versaoDe(casa, id) }).ok, true)
    const geracao = linhaDaMissao(casa, id).corpo.generation
    await ativar(env, 'sessao-k7-pede', dirs.alfa)
    await turno(env, 'sessao-k7-pede', dirs.alfa, `retome ${id}`)
    const pede = await sessaoDe(casa, 'sessao-k7-pede')
    assert.equal(pede.missionId, id, 'o comando retomar do dono não retomou a pausada')
    assert.equal(pede.generation, geracao + 1, 'a retomada não subiu a geração (5.5b)')
    const linha = linhaDaMissao(casa, id)
    assert.equal(linha.corpo.pause, undefined, 'o comando retomou sem tirar a pausa')
    assert.deepEqual([linha.estado, linha.corpo.lease?.sessionId, linha.corpo.generation], ['in-progress', pede.id, geracao + 1], 'lease e geração não seguiram a 5.5b')
    const retomada = eventosDaMissao(casa, id).filter((e) => e.tipo === 'resumed').at(-1)
    assert.ok(retomada, 'a retomada não deixou evento')
    assert.deepEqual([retomada.corpo.transitions?.at(-1)?.kind, retomada.corpo.transitions?.at(-1)?.by, retomada.corpo.transitions?.at(-1)?.pausedReason], ['resumed', pede.id, 'congelar'], 'o evento não diz quem retomou')
    assert.ok(Number.isFinite(Date.parse(retomada.em)), 'o evento não diz quando')
  })
})

// ---------------------------------------------------------------------------------------------------
// K15 · espera explícita e pulsação

test('K15: a espera registra qual dependência ou decisão e quando reavaliar; sem isso é recusada; a gravação do ciclo não a tira; resolvida não é pedida de novo', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    const v = () => lerMissao(db, { missionId: 'mission-k7' }).version
    const base = { missionId: 'mission-k7', responsavel: 'weriton', reavaliarEm: '2030-01-10T12:00:00.000Z' }
    assert.equal(registrarEspera(db, { ...base, versaoBase: v() }).motivo, 'sem-dependencia-ou-decisao', 'espera sem dependência nem decisão aceita')
    assert.equal(registrarEspera(db, { ...base, dependencia: 'acesso ao servidor', decisao: 'fornecedor', versaoBase: v() }).motivo, 'sem-dependencia-ou-decisao', 'espera ambígua aceita')
    assert.equal(registrarEspera(db, { ...base, decisao: 'qual fornecedor de nuvem', reavaliarEm: 'amanhã', versaoBase: v() }).motivo, 'sem-reavaliacao', 'espera sem data de reavaliação aceita')
    const r = registrarEspera(db, { ...base, decisao: 'qual fornecedor de nuvem', versaoBase: v(), at: '2026-12-02T10:00:00.000Z' })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.deepEqual(corpoDe(db, 'mission-k7').waiting, { kind: 'decisao', ref: 'qual fornecedor de nuvem', reevaluateAt: '2030-01-10T12:00:00.000Z', since: '2026-12-02T10:00:00.000Z', by: 'weriton' })
    assert.equal(linhaCrua(db, 'mission-k7').estado, 'blocked')
    // A sessão dona segue gravando (o ciclo manda em andamento): a espera fica e a missão segue bloqueada.
    gravarMissoes(db, [missao({ payload: { ...missao().payload, currentStep: 'passo 2' }, updatedAt: '2026-12-02T11:00:00.000Z' })])
    assert.equal(corpoDe(db, 'mission-k7').currentStep, 'passo 2', 'controle: a gravação do dono entrou')
    assert.equal(linhaCrua(db, 'mission-k7').estado, 'blocked', 'a gravação do ciclo tirou a missão da espera')
    assert.equal(corpoDe(db, 'mission-k7').waiting?.ref, 'qual fornecedor de nuvem', 'a gravação do ciclo apagou a espera')

    assert.equal(resolverEspera(db, { missionId: 'mission-k7', responsavel: 'weriton', versaoBase: v() }).motivo, 'sem-resolucao', 'resolução vazia aceita')
    const resolvida = resolverEspera(db, { missionId: 'mission-k7', responsavel: 'weriton', resolucao: 'fica com o fornecedor atual', versaoBase: v() })
    assert.equal(resolvida.ok, true, JSON.stringify(resolvida))
    assert.equal(corpoDe(db, 'mission-k7').waiting, undefined)
    assert.equal(linhaCrua(db, 'mission-k7').estado, 'in-progress')
    const denovo = registrarEspera(db, { ...base, decisao: 'qual fornecedor de nuvem', versaoBase: v() })
    assert.deepEqual([denovo.ok, denovo.motivo, denovo.resolucao?.resolution], [false, 'ja-resolvida', 'fica com o fornecedor atual'], 'a decisão já resolvida foi pedida de novo')
    assert.equal(corpoDe(db, 'mission-k7').waiting, undefined, 'a decisão resolvida voltou a ficar em espera')
  })
})

test('K15: no turno, a espera aparece com a decisão e a data de reavaliação; resolvida, sai do turno', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    const dona = await missaoNoProjeto(env, casa, dirs, 'sessao-k15', 'OBJ-K15')
    const id = dona.missionId
    const espera = transicionarMissao(casa, 'esperar', { missionId: id, responsavel: 'weriton', decisao: 'qual fornecedor OBJ-K15', reavaliarEm: '2030-02-01T12:00:00.000Z', versaoBase: versaoDe(casa, id) })
    assert.equal(espera.ok, true, JSON.stringify(espera))
    const comEspera = contextoDe(await perguntar(env, 'sessao-k15', dirs.alfa, 'onde paramos com o relatório OBJ-K15?'))
    assert.match(comEspera, /Em espera \(decisão\): "qual fornecedor OBJ-K15"; reavaliar a partir de 2030-02-01/, 'a espera não chegou ao turno')
    assert.equal(transicionarMissao(casa, 'resolver-espera', { missionId: id, responsavel: 'weriton', resolucao: 'fica o fornecedor atual', versaoBase: versaoDe(casa, id) }).ok, true)
    const resolvida = contextoDe(await perguntar(env, 'sessao-k15', dirs.alfa, 'onde paramos com o relatório OBJ-K15?'))
    assert.match(linhaDoObjetivoVivo(resolvida), /OBJ-K15/, 'controle: a missão segue no turno')
    assert.doesNotMatch(resolvida, /Em espera/, 'a espera resolvida continuou no turno')
  })
})

test('K15: a pulsação atualiza o progresso sem entrar no histórico: nenhum evento, nenhuma transição, nenhuma versão do objetivo, relógio intacto; só o dono pulsa e a gravação seguinte não apaga o progresso', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    const eventos = eventosCrus(db, 'mission-k7').length
    const antes = linhaCrua(db, 'mission-k7')
    assert.equal(pulsarMissao(db, { missionId: 'mission-k7', sessionId: 'session-outra', progresso: '40% das planilhas' }).motivo, 'sem-posse', 'quem não é dono pulsou')
    const r = pulsarMissao(db, { missionId: 'mission-k7', sessionId: 'session-s', progresso: '40% das planilhas', at: '2026-12-01T10:30:00.000Z' })
    assert.equal(r.ok, true, JSON.stringify(r))
    const corpo = corpoDe(db, 'mission-k7')
    assert.deepEqual(corpo.progress, { note: '40% das planilhas', at: '2026-12-01T10:30:00.000Z', by: 'session-s' })
    assert.equal(eventosCrus(db, 'mission-k7').length, eventos, 'a pulsação entrou no histórico (evento novo)')
    assert.equal(corpo.transitions, undefined, 'a pulsação virou transição')
    assert.equal(corpo.objectiveVersion, undefined, 'a pulsação criou versão do objetivo')
    const depois = linhaCrua(db, 'mission-k7')
    assert.deepEqual([depois.atualizado_em, depois.estado, depois.objetivo], [antes.atualizado_em, antes.estado, antes.objetivo], 'a pulsação mexeu no relógio, no estado ou no objetivo')
    assert.equal(depois.versao, antes.versao + 1, 'a pulsação precisa subir a versão da linha (compare-and-set de quem vem depois)')
    gravarMissoes(db, [missao({ payload: { ...missao().payload, currentStep: 'passo 3' }, updatedAt: '2026-12-01T11:00:00.000Z' })])
    assert.equal(corpoDe(db, 'mission-k7').progress?.note, '40% das planilhas', 'a gravação inteira do dono apagou o progresso')
  })
})

test('K15: passar do prazo ou da data de reavaliação não cria job, lembrete nem execução: sincronização e turno não mudam a missão nem criam despacho ou delegação', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    await ativar(env, 'sessao-k15-prazo', dirs.alfa)
    await turno(env, 'sessao-k15-prazo', dirs.alfa, 'Meu objetivo é entregar o balanço OBJ-K15P da diretoria.')
    const sessao = await sessaoDe(casa, 'sessao-k15-prazo')
    await semLancar('prazo vencido no ciclo', () => observarEvento(casa, { eventType: 'user-prompt', sessionId: 'sessao-k15-prazo', summary: 'prazo', projectId: sessao.projectId, projectState: 'resolvido', dueAt: '2020-01-15T12:00:00.000Z', nextAction: 'mandar o balanço', evidenceId: 'ev-k15-prazo' }))
    await sincronizar(casa, 'sincronização com o prazo vencido')
    const id = sessao.missionId
    assert.equal(linhaDaMissao(casa, id)?.corpo?.dueAt, '2020-01-15T12:00:00.000Z', 'controle: o prazo vencido está na missão')
    assert.equal(transicionarMissao(casa, 'esperar', { missionId: id, responsavel: 'weriton', dependencia: 'acesso ao ERP OBJ-K15P', reavaliarEm: '2020-02-01T12:00:00.000Z', versaoBase: versaoDe(casa, id) }).ok, true, 'controle: espera com reavaliação vencida')
    const eventos = eventosDaMissao(casa, id).length
    const { delegations: delegacoesAntes } = await lerCicloOperacional(casa)
    const despachos = () => comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT count(*) AS n FROM despachos').get().n, {})
    const despachosAntes = despachos()

    await sincronizar(casa, 'primeira sincronização depois do prazo')
    await perguntar(env, 'sessao-k15-prazo', dirs.alfa, 'onde paramos com o balanço OBJ-K15P?')
    await sincronizar(casa, 'segunda sincronização depois do prazo')

    const linha = linhaDaMissao(casa, id)
    assert.equal(linha.estado, 'blocked', 'o prazo vencido mexeu no estado da missão')
    assert.equal(linha.corpo.waiting?.ref, 'acesso ao ERP OBJ-K15P', 'a reavaliação vencida resolveu a espera sozinha')
    assert.equal(eventosDaMissao(casa, id).length, eventos, 'o prazo vencido criou evento na missão')
    assert.equal(despachos(), despachosAntes, 'o prazo vencido criou despacho (job)')
    assert.equal((await lerCicloOperacional(casa)).delegations.length, delegacoesAntes.length, 'o prazo vencido criou delegação (execução)')
  })
})

// ---------------------------------------------------------------------------------------------------
// K16 · fonte indisponível vira estado incerto

async function comBancoDesligado(executar) {
  const antes = process.env.OMNI_CASA_SEM_SQLITE
  process.env.OMNI_CASA_SEM_SQLITE = '1'
  try {
    return await executar()
  } finally {
    if (antes === undefined) delete process.env.OMNI_CASA_SEM_SQLITE
    else process.env.OMNI_CASA_SEM_SQLITE = antes
  }
}

test('K16: com o omni.db fora, o turno recebe estado incerto com o que falta; a cópia local é último visto não confirmado, nunca Objetivo vivo; com o banco de volta, volta o atual', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    await missaoNoProjeto(env, casa, dirs, 'sessao-k16', 'OBJ-K16')
    const fora = contextoDe(await comBancoDesligado(() => perguntar(env, 'sessao-k16', dirs.alfa, 'onde paramos com o relatório OBJ-K16?')))
    assert.match(fora, /Missões em estado incerto: a fonte não respondeu\./, 'o turno com o banco fora não disse que o estado é incerto')
    assert.ok(fora.includes(`Falta: ${FALTA_OMNI_DB}`), 'o turno com o banco fora não disse o que falta')
    assert.doesNotMatch(linhaDoObjetivoVivo(fora), /OBJ-K16/, 'o último visto foi apresentado como Objetivo vivo com o banco fora')
    assert.match(fora, /Último objetivo visto \(não confirmado\): "[^"]*OBJ-K16/, 'o último visto não veio marcado como não confirmado')
    const deVolta = contextoDe(await perguntar(env, 'sessao-k16', dirs.alfa, 'onde paramos com o relatório OBJ-K16?'))
    assert.match(linhaDoObjetivoVivo(deVolta), /OBJ-K16/, 'controle: com o banco de volta a missão é a atual')
    assert.doesNotMatch(deVolta, /estado incerto/, 'com o banco de volta o turno seguiu incerto')
  })
})

test('K16: com o ciclo local ilegível, o turno diz o que falta em vez de perder a continuidade calado; retomada e reconciliador com a fonte fora dizem o que falta e não inventam', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    const dona = await missaoNoProjeto(env, casa, dirs, 'sessao-k16b', 'OBJ-K16B')
    const retomadaFora = await comBancoDesligado(() => semLancar('retomada com o banco fora', () => retomarAposReinicio(casa, { sessionId: 'sessao-k16b', projectId: dona.projectId })))
    assert.deepEqual([retomadaFora.estado, retomadaFora.faltando.includes(FALTA_OMNI_DB), retomadaFora.missao], ['incerto', true, null], 'a retomada com o banco fora inventou a missão ou não disse o que falta')
    const reconciliacaoFora = await comBancoDesligado(() => semLancar('reconciliação com o banco fora', () => lerReconciliacao(casa)))
    assert.deepEqual([reconciliacaoFora.estado, reconciliacaoFora.faltando, reconciliacaoFora.candidatas, reconciliacaoFora.conflitos], ['incerto', [FALTA_OMNI_DB], null, null], 'o reconciliador com o banco fora apresentou listas vazias como se fossem o atual')

    const caminho = caminhoDoCiclo(casa)
    const original = await readFile(caminho, 'utf8')
    await writeFile(caminho, '{ ciclo ilegível', 'utf8')
    try {
      const texto = contextoDe(await perguntar(env, 'sessao-k16b', dirs.alfa, 'onde paramos com o relatório OBJ-K16B?'))
      assert.match(texto, /Missões em estado incerto/, 'o ciclo local ilegível não virou estado incerto no turno')
      assert.ok(texto.includes(FALTA_CICLO_LOCAL), 'o turno não disse que falta o ciclo local')
      assert.doesNotMatch(linhaDoObjetivoVivo(texto), /OBJ-K16B/, 'com o ciclo local ilegível o turno inventou o objetivo vivo')
    } finally {
      await writeFile(caminho, original, 'utf8')
    }
  })
})

// ---------------------------------------------------------------------------------------------------
// K6 · desligamento, reinício e compactação

const OPERACAO_K6 = 'efeito.de-teste-k6'
const RECURSO_K6 = 'recurso-de-teste-k6'
const janelaViva = () => ({ de: new Date(Date.now() - 3_600_000).toISOString(), ate: new Date(Date.now() + 3_600_000).toISOString() })
const pedidoK6 = (alvo) => ({
  momento: 'despacho',
  efeito: { classe: 'B1', operacao: OPERACAO_K6, fronteiras: [] },
  alvo: { recurso: RECURSO_K6, ambiente: 'casa', maquina: maquinaDoContrato() },
  origem: origemDoDono('sessao-pc-do-dono'),
  geracao: { tipo: 'missao', id: alvo.id, geracao: alvo.geracao }
})

async function cenarioK6(env, casa, raiz) {
  const dirs = await registrarProjetos(casa, raiz)
  await missaoNoProjeto(env, casa, dirs, 'sessao-k6-outra', 'OBJ-K6-OUTRA')
  const dona = await missaoNoProjeto(env, casa, dirs, 'sessao-k6', 'OBJ-K6')
  const projeto = dona.projectId
  const tarefa = (objetivo) => ({ objective: objetivo, scope: ['relatório'], nonGoals: ['interface'], requirements: ['contrato'], successCriteria: ['teste verde'], definitionOfDone: ['prova lida'], knownConstraints: ['sem conversa bruta'] })
  const checkpoint = (await registrarCheckpoint(casa, {
    runId: 'run-k6',
    task: tarefa('fechar o relatório OBJ-K6 da diretoria'),
    state: { summary: 'planilhas conferidas; falta o anexo OBJ-K6', decisions: ['seguir o plano'], openTasks: ['anexo'], eventRefs: [], artifactRefs: [], memoryRefs: [] }
  }, { vinculo: { projectId: projeto, sessionId: 'sessao-k6' } })).checkpoint
  await registrarCheckpoint(casa, {
    runId: 'run-k6-outra',
    task: tarefa('outra missão OBJ-K6-OUTRA'),
    state: { summary: 'checkpoint da outra sessão', decisions: [], openTasks: [], eventRefs: [], artifactRefs: [], memoryRefs: [] }
  }, { vinculo: { projectId: projeto, sessionId: 'sessao-k6-outra' } })
  const missaoDona = { id: dona.missionId, geracao: linhaDaMissao(casa, dona.missionId).corpo.generation }
  const comando = await registrarComandoDoDono(casa, {
    missao: missaoDona, classes: ['B1'], alvos: [{ recurso: RECURSO_K6, operacoes: [OPERACAO_K6], ambiente: 'casa' }],
    janela: janelaViva(), canal: 'sessao-pc-do-dono', evidencia: { algoritmo: 'sha256', valor: 'e'.repeat(64) }
  })
  // O turno antigo, antes do desligamento: a consulta do despacho permitiu.
  const despachoAntigo = await consultarAvaliador(casa, pedidoK6(missaoDona))
  assert.equal(despachoAntigo.decisao.resultado, 'permitir', 'controle: o comando do dono permitia antes do desligamento')
  return { dirs, dona, projeto, checkpoint, comando, despachoAntigo, missaoDona }
}

// Reinício simulado: processo novo, sem nada em memória do anterior, sobre a mesma casa e o mesmo omni.db.
function processoNovo(env, { sessionId, projectId, despacho, pedido, marcas }) {
  const modulo = pathToFileURL(join(RAIZ, 'runtime', 'missao-ciclo-de-vida.mjs')).href
  const script = `
import { writeFileSync } from 'node:fs'
const { retomarAposReinicio, executarEfeitoNaRetomada } = await import(${JSON.stringify(modulo)})
const casa = process.env.OMNI_HOME
const retomada = await retomarAposReinicio(casa, { sessionId: ${JSON.stringify(sessionId)}, projectId: ${JSON.stringify(projectId)} })
const pedido = ${JSON.stringify(pedido)}
const herdado = await executarEfeitoNaRetomada(casa, retomada, { pedido, despacho: ${JSON.stringify(despacho)}, efeito: async () => { writeFileSync(${JSON.stringify(marcas.herdado)}, 'x'); return 'feito' } })
const fresco = await executarEfeitoNaRetomada(casa, retomada, { pedido, efeito: async () => { writeFileSync(${JSON.stringify(marcas.fresco)}, 'x'); return 'feito' } })
process.stdout.write(JSON.stringify({ pid: process.pid, retomada, herdado, fresco }))
`
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env, windowsHide: true })
  assert.equal(run.status, 0, `o processo novo falhou: ${run.stderr}`)
  return JSON.parse(run.stdout)
}

test('K6: reinício (processo novo sobre o mesmo omni.db) traz só a missão da sessão no projeto, o checkpoint e a decisão vigente por ID; o efeito com a consulta do turno antigo é recusado; com a reconsulta executa', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const c = await cenarioK6(env, casa, raiz)
    const marcas = { herdado: join(raiz, 'efeito-herdado'), fresco: join(raiz, 'efeito-fresco') }
    const r = processoNovo(env, { sessionId: 'sessao-k6', projectId: c.projeto, despacho: c.despachoAntigo, pedido: pedidoK6(c.missaoDona), marcas })
    assert.notEqual(r.pid, process.pid, 'controle: a retomada rodou em outro processo')
    assert.equal(r.retomada.estado, 'confirmado', `a retomada ficou incerta: ${JSON.stringify(r.retomada.faltando)}`)
    assert.equal(r.retomada.missao?.id, c.dona.missionId, 'a retomada não trouxe a missão da própria sessão')
    assert.match(r.retomada.missao.objective, /OBJ-K6 da/, 'a retomada trouxe outra missão')
    assert.doesNotMatch(JSON.stringify(r.retomada), /OBJ-K6-OUTRA/, 'a retomada trouxe a missão ou o checkpoint de outra sessão')
    assert.equal(r.retomada.checkpoint?.id, c.checkpoint.id, 'a retomada não trouxe o checkpoint da sessão')
    assert.deepEqual(r.retomada.decisao, { id: c.comando.id, geracao: c.comando.geracao, missao: c.missaoDona }, 'a retomada não trouxe a decisão vigente pelo ID')
    assert.equal(r.retomada.autoridade, 'reconsultar-antes-do-primeiro-efeito')

    assert.deepEqual([r.herdado.estado, r.herdado.motivo, r.herdado.efeitoExecutado], ['recusado', 'autoridade-herdada-do-turno-antigo', false], 'o efeito com a consulta do turno antigo não foi recusado')
    assert.equal(existsSync(marcas.herdado), false, 'o efeito com autoridade herdada executou')
    assert.deepEqual([r.fresco.estado, r.fresco.efeitoExecutado], ['aplicado', true], `o efeito com a reconsulta não executou: ${r.fresco.motivo}`)
    assert.ok(existsSync(marcas.fresco), 'controle: o efeito reconsultado escreveu a marca')
    const antes = r.fresco.consultas.antesDoEfeito
    assert.notEqual(antes.consultaId, c.despachoAntigo.decisao.consultaId, 'o efeito usou a consulta do turno antigo')
    assert.notEqual(r.fresco.consultas.despacho.consultaId, c.despachoAntigo.decisao.consultaId, 'o despacho do turno antigo foi herdado')
    assert.ok(Date.parse(antes.avaliadoEm) >= Date.parse(r.retomada.retomadaEm), 'a consulta antes do efeito é anterior à retomada')
  })
})

test('K6: decisão revogada entre o desligamento e a retomada não vem como vigente e bloqueia o efeito', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const c = await cenarioK6(env, casa, raiz)
    // Desligamento; o dono revoga; o processo novo retoma.
    await revogarAutoridade(casa, { alvo: { tipo: 'comando', id: c.comando.id, geracao: c.comando.geracao }, canal: 'sessao-pc-do-dono', motivo: 'dono-revogou-no-teste' })
    const marcas = { herdado: join(raiz, 'efeito-herdado'), fresco: join(raiz, 'efeito-fresco') }
    const r = processoNovo(env, { sessionId: 'sessao-k6', projectId: c.projeto, despacho: c.despachoAntigo, pedido: pedidoK6(c.missaoDona), marcas })
    assert.equal(r.retomada.missao?.id, c.dona.missionId, 'controle: a missão foi retomada')
    assert.equal(r.retomada.decisao, null, 'a decisão revogada veio como vigente')
    assert.deepEqual(r.retomada.decisoesRevogadas, [{ id: c.comando.id, geracao: c.comando.geracao }], 'a revogação não apareceu na retomada')
    assert.deepEqual([r.fresco.estado, r.fresco.efeitoExecutado, r.fresco.motivo], ['preparado', false, 'concessao-revogada'], 'a decisão revogada deixou o efeito passar')
    assert.equal(existsSync(marcas.fresco), false, 'o efeito executou com a decisão revogada')
    assert.equal(existsSync(marcas.herdado), false, 'o efeito herdado executou com a decisão revogada')
  })
})

// ---------------------------------------------------------------------------------------------------
// K24 · reconciliação manual de missão incerta

const DIA = 86_400_000

test('K24: reconciliar exige responsável e motivo; a transição grava versão-base, quem e por quê; versão velha vira conflito explícito; encerrar a candidata é transição do dono, nunca por data', () => {
  comBanco((db) => {
    const agora = new Date().toISOString()
    const parada = new Date(Date.now() - 40 * DIA).toISOString()
    gravarMissoes(db, [
      missao({ id: 'mission-k24-parada', payload: { ...missao().payload, lastMovementAt: parada }, createdAt: parada, updatedAt: parada }),
      missao({ id: 'mission-k24-manter', payload: { ...missao().payload, lastMovementAt: parada }, createdAt: parada, updatedAt: parada })
    ])
    const lista = listarParaReconciliacao(db, { agora })
    const candidata = lista.candidatas.find((item) => item.id === 'mission-k24-parada')
    assert.ok(candidata, 'a missão parada não apareceu como candidata para o dono')
    assert.deepEqual([candidata.motivo, candidata.versao, candidata.falta.includes('decisao-do-dono-encerrar-ou-manter')], ['parada-ha-mais-de-30-dias', 1, true], 'a candidata não diz o motivo, a versão ou o que falta')
    assert.equal(linhaCrua(db, 'mission-k24-parada').estado, 'in-progress', 'ler a lista encerrou a missão')

    const antes = linhaCrua(db, 'mission-k24-parada')
    const sem = { missionId: 'mission-k24-parada', acao: 'encerrar', versaoBase: 1 }
    assert.equal(reconciliarMissao(db, { ...sem, responsavel: 'weriton' }).motivo, 'sem-motivo', 'reconciliação sem motivo aceita')
    assert.equal(reconciliarMissao(db, { ...sem, motivo: 'trabalho abandonado' }).motivo, 'sem-responsavel', 'reconciliação sem responsável aceita')
    assert.deepEqual(linhaCrua(db, 'mission-k24-parada'), antes, 'a recusa escreveu na linha')

    const velha = reconciliarMissao(db, { ...sem, responsavel: 'weriton', motivo: 'trabalho abandonado', versaoBase: 7 })
    assert.deepEqual([velha.ok, velha.motivo, velha.versaoBase, velha.versaoAtual], [false, 'conflito-de-versao', 7, 1], 'a versão-base errada não virou conflito explícito')
    const r = reconciliarMissao(db, { ...sem, responsavel: 'weriton', motivo: 'trabalho abandonado', at: agora })
    assert.equal(r.ok, true, JSON.stringify(r))
    const depois = linhaCrua(db, 'mission-k24-parada')
    assert.deepEqual([depois.estado, depois.versao, Boolean(depois.fechada_em)], ['cancelled', 2, true], 'encerrar não cancelou com fechada_em e versão nova')
    const transicao = corpoDe(db, 'mission-k24-parada').transitions.at(-1)
    assert.deepEqual([transicao.kind, transicao.by, transicao.reason, transicao.baseVersion], ['closed-by-owner', 'weriton', 'trabalho abandonado', 1], 'a transição não guardou quem, por quê e a versão-base')
    const evento = eventosCrus(db, 'mission-k24-parada').at(-1)
    assert.deepEqual([evento.tipo, evento.corpo.transition.by, evento.corpo.transition.reason], ['cancelled', 'weriton', 'trabalho abandonado'])
    assert.equal(reconciliarMissao(db, { ...sem, responsavel: 'outro', motivo: 'repetir com a versão lida antes' }).motivo, 'conflito-de-versao', 'a segunda decisão com a versão velha passou')
    assert.ok(!listarParaReconciliacao(db, { agora }).candidatas.some((item) => item.id === 'mission-k24-parada'), 'a encerrada seguiu na lista de candidatas')

    const mantida = reconciliarMissao(db, { missionId: 'mission-k24-manter', acao: 'manter', responsavel: 'weriton', motivo: 'segue no próximo trimestre', versaoBase: 1, at: agora })
    assert.equal(mantida.ok, true, JSON.stringify(mantida))
    assert.equal(linhaCrua(db, 'mission-k24-manter').estado, 'in-progress')
    assert.ok(!listarParaReconciliacao(db, { agora }).candidatas.some((item) => item.id === 'mission-k24-manter'), 'a mantida pelo dono seguiu candidata')
    assert.equal(eventosCrus(db, 'mission-k24-manter').at(-1).tipo, 'reconciled')
  })
})

test('K24: conflitos, vínculos e lease sem sinal aparecem para o dono com o que falta; resolver os conflitos é transição com responsável e motivo', () => {
  comBanco((db) => {
    // Relógio do cenário: 50 dias depois do último movimento da missão (o lease da adotante ficou sem sinal).
    const agora = '2027-01-20T00:00:00.000Z'
    gravarMissoes(db, [missao({ payload: { ...missao().payload, lease: null } })])
    // Outra sessão adotou (lease + geração 2, com a dona e mais uma vinculada); o escritor antigo manda uma mudança.
    db.prepare(`UPDATE missoes SET corpo = json_set(corpo, '$.generation', 2,
      '$.lease', json('{"sessionId":"session-t","acquiredAt":"2026-12-01T10:05:00.000Z"}'),
      '$.linkedSessions', json('[{"sessionId":"session-t","linkedAt":"2026-12-01T10:05:00.000Z"},{"sessionId":"session-v","linkedAt":"2026-12-01T10:06:00.000Z"}]')) WHERE id = 'mission-k7'`).run()
    const conflito = gravarMissoes(db, [missao({ objective: 'reescrever pelo escritor antigo', payload: { ...missao().payload, generation: 1 }, updatedAt: '2026-12-01T10:20:00.000Z' })])
    assert.equal(conflito.conflitos, 1, 'controle: a escrita recusada virou conflito')
    const lista = listarParaReconciliacao(db, { agora })
    const comConflito = lista.conflitos.find((item) => item.id === 'mission-k7')
    assert.ok(comConflito, 'o conflito da linha não chegou ao dono')
    assert.equal(comConflito.conflitos[0].fields.objective, 'reescrever pelo escritor antigo')
    assert.ok(lista.incertas.some((item) => item.id === 'mission-k7' && item.motivo === 'conflito-nao-resolvido'), 'a missão com conflito não aparece como incerta')
    assert.deepEqual(lista.vinculos.find((item) => item.id === 'mission-k7')?.sessoesVinculadas.map((item) => item.sessionId), ['session-v'], 'as sessões vinculadas não chegaram ao dono')
    assert.ok(lista.incertas.some((item) => item.id === 'mission-k7' && item.motivo === 'lease-sem-sinal'), 'o lease de sessão sem sinal há 30 dias não aparece como incerto')

    const v = lerMissao(db, { missionId: 'mission-k7' }).version
    assert.equal(reconciliarMissao(db, { missionId: 'mission-k7', acao: 'resolver-conflitos', responsavel: 'weriton', versaoBase: v }).motivo, 'sem-motivo')
    const r = reconciliarMissao(db, { missionId: 'mission-k7', acao: 'resolver-conflitos', responsavel: 'weriton', motivo: 'vale o objetivo da adotante', versaoBase: v })
    assert.equal(r.ok, true, JSON.stringify(r))
    const corpo = corpoDe(db, 'mission-k7')
    assert.equal(corpo.conflicts, undefined, 'os conflitos resolvidos seguiram na linha')
    assert.deepEqual([corpo.resolvedConflicts[0].resolvedBy, corpo.resolvedConflicts[0].resolution], ['weriton', 'vale o objetivo da adotante'])
    assert.equal(linhaCrua(db, 'mission-k7').objetivo, 'fechar o relatório da diretoria', 'resolver os conflitos trocou o objetivo vivo')
    assert.ok(!listarParaReconciliacao(db, { agora }).conflitos.some((item) => item.id === 'mission-k7'), 'o conflito resolvido seguiu na lista')
  })
})

function cli(env, args) {
  const run = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, windowsHide: true })
  let saida = null
  try { saida = JSON.parse(run.stdout) } catch { saida = null }
  assert.ok(saida, `a CLI não devolveu JSON: ${run.stdout} ${run.stderr}`)
  return { status: run.status, saida }
}

test('K24: pela CLI o dono lê candidatas, incertas, conflitos, vínculos e perdidas sem escrever nada, e reconcilia só com responsável e motivo; versão velha é conflito', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    const dona = await missaoNoProjeto(env, casa, dirs, 'sessao-k24', 'OBJ-K24')
    const antiga = new Date(Date.now() - 45 * DIA).toISOString()
    comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, [{
      id: 'mission-k24-fantasma', objective: 'missão parada que ninguém carrega', state: 'in-progress', priority: 70,
      payload: { projectId: dona.projectId, lastMovementAt: antiga }, createdAt: antiga, updatedAt: antiga, closedAt: null
    }]), {})
    await editarSessaoNoCiclo(casa, 'sessao-k24', (s) => { s.lostMissions = [{ missionId: 'mission-k24-perdida', generation: 2, holder: 'session-outra', at: antiga }] })
    const fotografia = () => comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT id, versao, estado FROM missoes ORDER BY id').all().map((linha) => ({ ...linha })), {})
    const antes = fotografia()

    const leitura = cli(env, ['missoes-reconciliacao'])
    assert.equal(leitura.status, 0, JSON.stringify(leitura.saida))
    const rec = leitura.saida.reconciliacao
    assert.equal(rec.estado, 'confirmado', JSON.stringify(rec.faltando))
    const fantasma = rec.candidatas.find((item) => item.id === 'mission-k24-fantasma')
    assert.deepEqual([fantasma?.motivo, fantasma?.versao, fantasma?.objetivo], ['parada-ha-mais-de-30-dias', 1, 'missão parada que ninguém carrega'], 'a candidata não chegou pela CLI com o que se sabe')
    assert.ok(Array.isArray(fantasma.falta) && fantasma.falta.length > 0, 'a candidata não diz o que falta')
    assert.deepEqual(rec.perdidas.map((item) => [item.missionId, item.detentor]), [['mission-k24-perdida', 'session-outra']], 'as missões perdidas da sessão não chegaram ao dono')
    for (const lista of ['conflitos', 'vinculos', 'incertas', 'pausadas', 'esperas']) assert.ok(Array.isArray(rec[lista]), `a lista ${lista} não veio`)
    assert.deepEqual(fotografia(), antes, 'a leitura do reconciliador escreveu no banco')

    const semMotivo = cli(env, ['missao-reconciliar', '--missao', 'mission-k24-fantasma', '--acao', 'encerrar', '--responsavel', 'weriton', '--versao-base', '1'])
    assert.deepEqual([semMotivo.status, semMotivo.saida.ok, semMotivo.saida.motivo], [1, false, 'sem-motivo'], 'a CLI encerrou sem motivo')
    const semResponsavel = cli(env, ['missao-reconciliar', '--missao', 'mission-k24-fantasma', '--acao', 'encerrar', '--motivo', 'ninguém carrega', '--versao-base', '1'])
    assert.deepEqual([semResponsavel.status, semResponsavel.saida.motivo], [1, 'sem-responsavel'], 'a CLI encerrou sem responsável')
    assert.deepEqual(fotografia(), antes, 'a recusa da CLI escreveu no banco')

    const ok = cli(env, ['missao-reconciliar', '--missao', 'mission-k24-fantasma', '--acao', 'encerrar', '--responsavel', 'weriton', '--motivo', 'ninguém carrega esta missão', '--versao-base', '1'])
    assert.deepEqual([ok.status, ok.saida.ok, ok.saida.estado, ok.saida.transicao?.by, ok.saida.transicao?.baseVersion], [0, true, 'cancelled', 'weriton', 1], JSON.stringify(ok.saida))
    const velha = cli(env, ['missao-reconciliar', '--missao', 'mission-k24-fantasma', '--acao', 'manter', '--responsavel', 'weriton', '--motivo', 'decidi com a versão lida antes', '--versao-base', '1'])
    assert.deepEqual([velha.status, velha.saida.motivo, velha.saida.versaoAtual], [1, 'conflito-de-versao', 2], 'a decisão com a versão velha não virou conflito explícito')
    assert.equal(linhaDaMissao(casa, dona.missionId)?.estado, 'in-progress', 'a reconciliação mexeu em outra missão')
  })
})
