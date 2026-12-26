// Missões e livro de aprendizado operacional no omni.db (v4, plano 1 da F2). Substitui o broker do
// Postgres 5433 com as mesmas regras:
// - missão só muda com versão mais nova (atualizado_em maior) e cada mudança deixa um evento de id
//   natural (md5 de id + atualizado_em);
// - achado não regride (ultimo_visto_em), e o evento é idempotente pelo id que o sincronizador
//   já calcula.
// Tudo síncrono, dentro de transacao(): o hook não segura a trava esperando nada externo.

import { createHash } from 'node:crypto'

import { dormente, marcoDeMovimento, regrideTerminal } from '../missao-projeto.mjs'
import { agoraIso, maquinaAtual, transacao, uuidv7 } from './banco.mjs'

const ESTADOS_MISSAO = new Set(['open', 'in-progress', 'blocked', 'completed', 'cancelled'])
const ESTADOS_ATIVOS = ['open', 'in-progress', 'blocked']
const FECHADOS = new Set(['completed', 'cancelled'])
const TIPOS_EVENTO_MISSAO = new Set(['created', 'updated', 'blocked', 'resumed', 'completed', 'cancelled', 'reconciled'])
const DESTINOS = new Set(['operational-rule', 'procedure', 'routing', 'hook', 'runtime-fix', 'personality', 'eval', 'capability'])
const ESTADOS_ACHADO = new Set(['observing', 'ready', 'implementation-required', 'materialized-pending-release', 'installed-verified', 'loaded-verified', 'superseded'])

const RE_MISSAO = /^mission-[a-zA-Z0-9-]{1,160}$/u
const RE_EVENTO_MISSAO = /^mission-event-[a-zA-Z0-9-]{1,160}$/u
const RE_ACHADO = /^improvement-[a-zA-Z0-9-]{1,160}$/u
const RE_EVENTO_ACHADO = /^learning-event-[a-f0-9]{24,64}$/u
const RE_CATEGORIA = /^[a-z][a-z0-9-]{1,79}$/u
const RE_IMPRESSAO = /^[a-f0-9]{64}$/u
const RE_RELEASE = /^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.-]+)?$/u

const md5 = (texto) => createHash('md5').update(texto, 'utf8').digest('hex')

// ISO UTC com milissegundos e Z, ou null se não for data.
function iso(valor) {
  if (typeof valor !== 'string' || !valor) return null
  const ms = Date.parse(valor)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

const objeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor)

// Mesmo CASE do broker: o tipo do evento sai do estado novo.
function tipoDoEvento(estado) {
  if (estado === 'completed' || estado === 'cancelled' || estado === 'blocked') return estado
  return estado === 'in-progress' ? 'resumed' : 'updated'
}

export function normalizarMissao(m) {
  if (!objeto(m) || typeof m.id !== 'string' || !RE_MISSAO.test(m.id)) return null
  if (typeof m.objective !== 'string' || m.objective.length < 3 || m.objective.length > 800) return null
  if (!ESTADOS_MISSAO.has(m.state)) return null
  if (!Number.isInteger(m.priority) || m.priority < 0 || m.priority > 100) return null
  const payload = m.payload ?? {}
  if (!objeto(payload)) return null
  const criadoEm = iso(m.createdAt)
  const atualizadoEm = iso(m.updatedAt)
  if (!criadoEm || !atualizadoEm) return null
  const fechadaEm = m.closedAt == null ? null : iso(m.closedAt)
  if (m.closedAt != null && !fechadaEm) return null
  if (FECHADOS.has(m.state) !== (fechadaEm !== null)) return null
  return { id: m.id, objetivo: m.objective, estado: m.state, prioridade: m.priority, corpo: JSON.stringify(payload), criadoEm, atualizadoEm, fechadaEm }
}

function preparadasDeMissao(db) {
  return {
    atual: db.prepare('SELECT atualizado_em, versao, estado, corpo, objetivo FROM missoes WHERE id = ?'),
    // EN5.5b (K8): a última gravação aceita deste escritor (a versão-base dele), pelos eventos da missão.
    baseDoEscritor: db.prepare(`SELECT max(em) AS em FROM missao_eventos WHERE missao_id = ?
      AND CASE WHEN json_valid(corpo) THEN json_extract(corpo, '$.sessionId') END = ?`),
    soCorpo: db.prepare('UPDATE missoes SET corpo = ?, versao = versao + 1 WHERE id = ? AND versao = ?'),
    inserir: db.prepare(`INSERT INTO missoes (id, objetivo, estado, prioridade, corpo, fechada_em, origem_maquina, criado_em, atualizado_em, versao)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    atualizar: db.prepare(`UPDATE missoes SET objetivo = ?, estado = ?, prioridade = ?, corpo = ?, fechada_em = ?, atualizado_em = ?,
      versao = versao + 1, apagado_em = NULL WHERE id = ?`),
    evento: db.prepare(`INSERT OR IGNORE INTO missao_eventos (id, missao_id, tipo, corpo, em, origem_maquina) VALUES (?, ?, ?, ?, ?, ?)`)
  }
}

// Grava uma missão normalizada. Devolve 'aplicada' ou 'duplicada'. versaoInicial só serve à
// importação, que preserva a versão do PG; comEvento=false também (o dump traz os eventos).
// EN5.5 (estado terminal não regride): missão concluída ou cancelada no banco não volta a ativa nem troca
// de terminal por uma gravação mais nova; conta como duplicada e não deixa evento.
// EN5.5 (C): a geração não regride. A sessão que perdeu o lease (outra sessão adotou a missão pelo ID,
// com geração + 1) segue com a geração antiga no ciclo local; a gravação dela é recusada como duplicada,
// sem evento, mesmo mais nova.
// EN5.5 (rodada 3, a): mais duas recusas, para o empate não virar posse dupla.
// - Geração igual e escritor diferente do dono: o dono é o lease gravado ou, sem lease (estacionada,
//   sessão fechada), a sessão que gravou por último (payload.sessionId). Assim duas sessões com a mesma
//   geração não se sobrescrevem; a própria sessão continua estacionando, fechando e voltando.
// - Corpo sem geração sobre linha que já tem geração (escritor legado ou importação não apaga a geração).
// Linha gravada sem geração nem dono (legado, importação) segue sem estas regras.
const geracaoDe = (corpo) => (Number.isSafeInteger(corpo?.generation) && corpo.generation >= 1 ? corpo.generation : null)
const textoOuNull = (valor) => (typeof valor === 'string' && valor ? valor : null)
const donoDe = (corpo) => textoOuNull(corpo?.lease?.sessionId) ?? textoOuNull(corpo?.sessionId)

// EN5.5b (escopo adicional da Trama sobre 8ccb99a): geração SUPERIOR também só do dono gravado na linha (o
// lease ou, sem lease, quem gravou por último). Antes, qualquer escritor com geração maior passava, e a volta
// a um projeto subia a geração só no ciclo local: o escritor antigo gravava por cima da missão adotada. A
// posse nova nasce só pela aquisição na fonte canônica (adquirirLeaseDaMissao), nunca por uma gravação.
function recusaPorGeracao(atual, n) {
  const gravado = corpoDe(atual.corpo)
  const novo = corpoDe(n.corpo)
  const gravada = geracaoDe(gravado)
  const nova = geracaoDe(novo)
  if (gravada === null) return false
  if (nova === null || nova < gravada) return true
  const dono = donoDe(gravado)
  return dono !== null && textoOuNull(novo.sessionId) !== dono
}

// EN5.5b (K4, K8, K22): chaves que a loja mantém no corpo e que o escritor do ciclo não conhece. A gravação
// inteira do ciclo não as apaga (atualização por campo): sessões vinculadas, conflitos registrados e as
// versões anteriores do objetivo.
export const LIMITE_HISTORICO_DA_MISSAO = 20
const CAMPOS_DE_CONFLITO = ['objective', 'currentStep', 'nextAction', 'dueAt', 'scheduledAt', 'openTasks']

const listaDe = (valor) => (Array.isArray(valor) ? valor.filter(objeto) : [])
const ultimos = (itens) => itens.slice(-LIMITE_HISTORICO_DA_MISSAO)

function vincular(lista, sessionId, em) {
  const vinculadas = listaDe(lista)
  if (!textoOuNull(sessionId) || vinculadas.some((item) => item.sessionId === sessionId)) return vinculadas
  return ultimos([...vinculadas, { sessionId, linkedAt: em }])
}

// EN5.5b (K22): o objetivo trocado numa gravação aceita vira versão nova; o anterior fica no histórico com o
// motivo que o escritor declarou (objectiveReason) e quem trocou. Nada é sobrescrito calado.
function corpoMesclado(atual, n) {
  const gravado = corpoDe(atual.corpo)
  const novo = corpoDe(n.corpo)
  const corpo = { ...novo }
  corpo.linkedSessions = vincular(gravado.linkedSessions, novo.sessionId, n.atualizadoEm)
  for (const item of listaDe(novo.linkedSessions)) corpo.linkedSessions = vincular(corpo.linkedSessions, item.sessionId, item.linkedAt ?? n.atualizadoEm)
  if (listaDe(gravado.conflicts).length > 0) corpo.conflicts = listaDe(gravado.conflicts)
  else delete corpo.conflicts
  const versoes = listaDe(gravado.objectiveVersions)
  const versaoAtual = Number.isSafeInteger(gravado.objectiveVersion) && gravado.objectiveVersion >= 1 ? gravado.objectiveVersion : 1
  if (typeof atual.objetivo === 'string' && atual.objetivo !== n.objetivo) {
    corpo.objectiveVersions = ultimos([...versoes, {
      version: versaoAtual,
      objective: atual.objetivo,
      replacedAt: n.atualizadoEm,
      reason: textoOuNull(novo.objectiveReason) ?? 'sem-motivo-declarado',
      by: textoOuNull(novo.sessionId)
    }])
    corpo.objectiveVersion = versaoAtual + 1
  } else if (versoes.length > 0) {
    corpo.objectiveVersions = versoes
    corpo.objectiveVersion = versaoAtual
  } else {
    // Objetivo nunca trocado: versão 1 implícita, sem chave no corpo.
    delete corpo.objectiveVersions
    delete corpo.objectiveVersion
  }
  return JSON.stringify(corpo)
}

function camposDoCorpo(objetivo, corpo) {
  return {
    objective: objetivo,
    currentStep: corpo.currentStep ?? null,
    nextAction: corpo.nextAction ?? null,
    dueAt: corpo.dueAt ?? null,
    scheduledAt: corpo.scheduledAt ?? null,
    openTasks: Array.isArray(corpo.openTasks) ? corpo.openTasks : []
  }
}

const mesmoValor = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * EN5.5b (K8): a escrita recusada por posse (geração ou dono) que traz mudança que a loja nunca aceitou vira
 * CONFLITO EXPLÍCITO no corpo da linha, com os campos divergentes, o escritor, a geração dele e a gravada.
 * Não muda o estado, os campos vivos, o lease nem o atualizado_em (o relógio do trabalho); só a versão sobe.
 * "Mudança nunca aceita": a escrita é mais nova que a última gravação aceita do mesmo escritor (a versão-base
 * dele, pelos eventos). A cópia estacionada antiga, igual ao que já foi aceito, não é conflito. Escritor sem
 * sessionId não é atribuível e segue só recusado. Idempotente pelo id (missão, escritor, geração e campos).
 */
function registrarConflito(p, atual, n) {
  const novo = corpoDe(n.corpo)
  const sessionId = textoOuNull(novo.sessionId)
  if (!sessionId) return false
  const base = p.baseDoEscritor.get(n.id, sessionId)?.em ?? null
  if (base !== null && n.atualizadoEm <= base) return false
  return anexarConflito(p, n.id, atual, { sessionId, generation: geracaoDe(novo), campos: camposDoCorpo(n.objetivo, novo), em: n.atualizadoEm })
}

function anexarConflito(p, missionId, atual, { sessionId, generation, campos, em }) {
  const gravado = corpoDe(atual.corpo)
  const vigentes = camposDoCorpo(atual.objetivo, gravado)
  const divergentes = Object.fromEntries(CAMPOS_DE_CONFLITO
    .filter((campo) => campos[campo] !== undefined && !mesmoValor(campos[campo], vigentes[campo]) && !(campo === 'openTasks' && campos[campo].length === 0))
    .map((campo) => [campo, campos[campo]]))
  if (Object.keys(divergentes).length === 0) return false
  // Identidade pelo conteúdo: a varredura e a conferência de posse que veem a mesma perda geram um só conflito.
  const id = md5(`${missionId}|${sessionId}|${generation ?? ''}|${JSON.stringify(divergentes)}`).slice(0, 24)
  const conflitos = listaDe(gravado.conflicts)
  if (conflitos.some((item) => item.id === id)) return false
  const conflito = { id, sessionId, generation: generation ?? null, storedGeneration: geracaoDe(gravado), storedLease: textoOuNull(gravado.lease?.sessionId), at: em, fields: divergentes }
  const corpo = JSON.stringify({ ...gravado, conflicts: ultimos([...conflitos, conflito]) })
  return Number(p.soCorpo.run(corpo, missionId, atual.versao).changes) === 1
}

function gravarUmaMissao(p, n, maquina, { versaoInicial = 1, comEvento = true } = {}) {
  const atual = p.atual.get(n.id)
  if (atual && regrideTerminal(atual.estado, n.estado)) return 'duplicada'
  // EN5.5b (K8): a posse vem antes do relógio. A escrita de quem perdeu a missão, feita antes da adoção e
  // enviada depois, tem instante anterior ao da linha; pela regra do relógio ela sumia calada.
  if (atual && recusaPorGeracao(atual, n)) return registrarConflito(p, atual, n) ? 'conflito' : 'duplicada'
  if (atual && atual.atualizado_em >= n.atualizadoEm) return 'duplicada'
  // A importação do PG (comEvento=false) preserva o corpo do dump como sempre.
  const corpo = comEvento ? corpoMesclado(atual ?? { corpo: '{}', objetivo: null }, n) : n.corpo
  if (atual) p.atualizar.run(n.objetivo, n.estado, n.prioridade, corpo, n.fechadaEm, n.atualizadoEm, n.id)
  else p.inserir.run(n.id, n.objetivo, n.estado, n.prioridade, corpo, n.fechadaEm, maquina, n.criadoEm, n.atualizadoEm, versaoInicial)
  if (comEvento) p.evento.run(`mission-event-${md5(n.id + n.atualizadoEm)}`, n.id, tipoDoEvento(n.estado), corpo, n.atualizadoEm, maquina)
  return 'aplicada'
}

// EN5.5b (K8): `conflitos` conta as escritas recusadas por posse que viraram conflito explícito na linha
// (também contadas em duplicadas, porque não foram aplicadas).
export function gravarMissoes(db, missoes, { maquina = maquinaAtual() } = {}) {
  const contagem = { aplicadas: 0, duplicadas: 0, invalidas: 0, conflitos: 0 }
  transacao(db, () => {
    const p = preparadasDeMissao(db)
    for (const m of missoes) {
      const n = normalizarMissao(m)
      if (!n) { contagem.invalidas += 1; continue }
      const resultado = gravarUmaMissao(p, n, maquina)
      contagem[resultado === 'aplicada' ? 'aplicadas' : 'duplicadas'] += 1
      if (resultado === 'conflito') contagem.conflitos += 1
    }
  })
  return contagem
}

/**
 * EN5.5b (K8, perda do lease): a sessão que perdeu a missão para outra (ou cuja retomada foi recusada) entrega
 * aqui os campos locais que divergem da linha; viram conflito explícito, sem tocar nos campos vivos, no lease
 * nem no relógio. Devolve { ok, registrado }.
 */
export function registrarConflitoDaMissao(db, { missionId, sessionId, generation = null, campos = {}, at = agoraIso() }) {
  return transacao(db, () => {
    const p = preparadasDeMissao(db)
    const atual = p.atual.get(missionId)
    if (!atual || !textoOuNull(sessionId)) return { ok: false, registrado: false }
    return { ok: true, registrado: anexarConflito(p, missionId, atual, { sessionId, generation, campos, em: iso(at) ?? agoraIso() }) }
  })
}

/**
 * EN5.5b (K4): vincula a sessão à missão (mesmo projeto, ativa), SEM lease e sem escrita nos campos: o vínculo
 * registra que a sessão trabalha com a missão por referência explícita; só o dono do lease grava. Não muda o
 * atualizado_em (o relógio do trabalho), senão a próxima gravação do dono seria descartada como velha.
 */
export function vincularSessaoAMissao(db, { missionId, projectId, sessionId, at = agoraIso() }) {
  return transacao(db, () => {
    const linha = db.prepare('SELECT estado, corpo, versao FROM missoes WHERE id = ? AND apagado_em IS NULL').get(missionId)
    if (!linha || !ESTADOS_ATIVOS.includes(linha.estado)) return { ok: false, motivo: 'inexistente-ou-terminal' }
    const corpo = corpoDe(linha.corpo)
    if (corpo.projectId !== projectId) return { ok: false, motivo: 'outro-projeto' }
    const vinculadas = vincular(corpo.linkedSessions, sessionId, iso(at) ?? agoraIso())
    if (vinculadas.length === listaDe(corpo.linkedSessions).length) return { ok: true, vinculadas }
    const troca = db.prepare('UPDATE missoes SET corpo = ?, versao = versao + 1 WHERE id = ? AND versao = ?').run(JSON.stringify({ ...corpo, linkedSessions: vinculadas }), missionId, linha.versao)
    return Number(troca.changes) === 1 ? { ok: true, vinculadas } : { ok: false, motivo: 'mudou-desde-a-leitura' }
  })
}

function corpoDe(texto) {
  try {
    const corpo = JSON.parse(texto)
    return objeto(corpo) ? corpo : {}
  } catch {
    return {}
  }
}

// Mesmo formato do list-active do broker.
const daLinhaDeMissao = (l) => ({ id: l.id, objective: l.objetivo, state: l.estado, priority: l.prioridade, payload: corpoDe(l.corpo), createdAt: l.criado_em, updatedAt: l.atualizado_em, closedAt: null })

const SQL_ATIVAS = `apagado_em IS NULL AND estado IN (${ESTADOS_ATIVOS.map((estado) => `'${estado}'`).join(', ')})`
// O corpo é JSON gravado por JSON.stringify; uma linha ilegível não derruba a consulta (CASE + json_valid).
const campoDoCorpo = (campo) => `CASE WHEN json_valid(corpo) THEN json_extract(corpo, '$.${campo}') END`

// EN5.5 (revisão da Trama, A): teto do que a consulta do turno devolve. A seleção vem ANTES do teto.
export const TETO_MISSOES_DO_TURNO = 20

const textos = (lista) => (Array.isArray(lista) ? [...new Set(lista.filter((item) => typeof item === 'string' && item))] : [])

/**
 * EN5.5 (revisão da Trama, A): missões ativas do turno, escolhidas no banco ANTES do teto. Antes, o turno
 * pegava as 20 ativas GLOBAIS (prioridade, depois data) e só depois escopava: com mais de 20 missões de
 * outros projetos, a missão própria mais antiga sumia. Entram: os IDs pedidos (a missão em foco, viva ou
 * estacionada), a missão da própria sessão no projeto do turno (payload.sessionId e payload.projectId, para
 * a sessão cujo estacionamento local já não tem o ID) e as dos projetos pedidos explicitamente. O ID pedido
 * vem primeiro; o resto, por prioridade e data. O projeto mora no corpo (JSON): json_extract sem índice de
 * expressão, que pediria migração do esquema; o filtro corre sobre as ativas do índice missoes_ativas.
 */
export function listarMissoesDoTurno(db, { ids = [], sessionId = null, projectId = null, projetos = [], limite = TETO_MISSOES_DO_TURNO } = {}) {
  const pedidos = JSON.stringify(textos(ids))
  const solicitados = JSON.stringify(textos(projetos))
  const sessao = typeof sessionId === 'string' && sessionId && typeof projectId === 'string' && projectId ? [sessionId, projectId] : [null, null]
  return db.prepare(`SELECT id, objetivo, estado, prioridade, corpo, criado_em, atualizado_em FROM missoes
    WHERE ${SQL_ATIVAS} AND (
      id IN (SELECT value FROM json_each(?))
      OR (? IS NOT NULL AND ${campoDoCorpo('sessionId')} = ? AND ${campoDoCorpo('projectId')} = ?)
      OR ${campoDoCorpo('projectId')} IN (SELECT value FROM json_each(?)))
    ORDER BY (id IN (SELECT value FROM json_each(?))) DESC, prioridade DESC, atualizado_em DESC LIMIT ?`)
    .all(pedidos, sessao[0], sessao[0], sessao[1], solicitados, pedidos, limite)
    .map(daLinhaDeMissao)
}

/**
 * EN5.5 (B, C; rodada 3, b): a missão pelo ID, em QUALQUER estado (o chamador precisa saber se ela é
 * terminal para não retomá-la nem reabri-la), ou, sem ID, a ativa mais recente da sessão no projeto. Vem
 * com `version` (a versão da linha), que a adoção usa no compare-and-set. Lida pelo ciclo só quando a
 * sessão volta a um projeto do estacionamento ou pede para retomar uma missão.
 */
export function lerMissao(db, { missionId = null, sessionId = null, projectId = null } = {}) {
  const colunas = 'id, objetivo, estado, prioridade, corpo, criado_em, atualizado_em, versao'
  const comVersao = (linha) => (linha ? { ...daLinhaDeMissao(linha), version: linha.versao } : null)
  if (typeof missionId === 'string' && missionId) {
    return comVersao(db.prepare(`SELECT ${colunas} FROM missoes WHERE id = ? AND apagado_em IS NULL`).get(missionId))
  }
  if (typeof sessionId !== 'string' || !sessionId || typeof projectId !== 'string' || !projectId) return null
  return comVersao(db.prepare(`SELECT ${colunas} FROM missoes
    WHERE ${SQL_ATIVAS} AND ${campoDoCorpo('sessionId')} = ? AND ${campoDoCorpo('projectId')} = ?
    ORDER BY atualizado_em DESC LIMIT 1`).get(sessionId, projectId))
}

// EN5.5 (rodada 3, b): dos IDs pedidos, os que o banco guarda como terminais. O turno não injeta pela cópia
// local uma missão que o banco já concluiu ou cancelou (listarMissoesDoTurno só devolve ativas).
export function idsTerminais(db, ids) {
  const pedidos = textos(ids)
  if (pedidos.length === 0) return []
  return db.prepare(`SELECT id FROM missoes WHERE apagado_em IS NULL AND estado IN ('completed', 'cancelled')
    AND id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(JSON.stringify(pedidos)).map((linha) => linha.id)
}

/**
 * EN5.5 (rodada 3, a): lease livre = lease null (estacionada, ou sessão fechada pelo K5) ou missão dormente
 * pelo K1 (a expiração da sessão que morreu sem SessionEnd). Lease da própria sessão também serve. Corpo
 * sem a chave lease (legado de antes da EN5.5) não prova que o dono soltou: só a dormência o libera.
 */
export function leaseLivre(missao, sessionId, agora) {
  const corpo = objeto(missao?.payload) ? missao.payload : {}
  if (Object.hasOwn(corpo, 'lease') && corpo.lease === null) return true
  if (textoOuNull(corpo.lease?.sessionId) !== null && corpo.lease.sessionId === sessionId) return true
  return dormente(missao, agora)
}

/**
 * EN5.5b: o mesmo caminho serve à adoção pelo comando E à volta da própria sessão a um projeto (retomada do
 * estacionamento ou da recuperação pendente): nenhuma sessão assume geração e lease só no ciclo local.
 * EN5.5 (rodada 3, a): adquire o lease da missão na fonte canônica, numa transação (BEGIN IMMEDIATE), com
 * compare-and-set na versão, na geração e no dono do lease LIDOS antes (`lido`, da lerMissao). Só depois
 * de gravar aqui a sessão local muda. Recusa (sem escrever nada) quando a linha não existe ou é terminal,
 * é de outro projeto, mudou desde a leitura ou tem lease vivo. Grava: geração + 1, lease e escritor da
 * sessão, último movimento, versão + 1 e o evento 'resumed'. Devolve { ok, missao } ou { ok: false, motivo }.
 */
export function adquirirLeaseDaMissao(db, { missionId, projectId, sessionId, lido, at = agoraIso(), maquina = maquinaAtual() }) {
  return transacao(db, () => {
    const linha = db.prepare('SELECT id, objetivo, estado, prioridade, corpo, criado_em, atualizado_em, versao FROM missoes WHERE id = ? AND apagado_em IS NULL').get(missionId)
    if (!linha || !ESTADOS_ATIVOS.includes(linha.estado)) return { ok: false, motivo: 'inexistente-ou-terminal' }
    const missao = daLinhaDeMissao(linha)
    const corpo = missao.payload
    if (corpo.projectId !== projectId) return { ok: false, motivo: 'outro-projeto' }
    const geracao = geracaoDe(corpo)
    if (linha.versao !== lido?.version || geracao !== geracaoDe(lido?.payload) || textoOuNull(corpo.lease?.sessionId) !== textoOuNull(lido?.payload?.lease?.sessionId)) {
      return { ok: false, motivo: 'mudou-desde-a-leitura' }
    }
    if (!leaseLivre(missao, sessionId, at)) return { ok: false, motivo: 'lease-vivo' }
    const quando = iso(at) > linha.atualizado_em ? iso(at) : new Date(Date.parse(linha.atualizado_em) + 1).toISOString()
    // EN5.5b (K4): quem adquire o lease fica também entre as sessões vinculadas.
    const novoCorpo = JSON.stringify({ ...corpo, sessionId, generation: (geracao ?? 1) + 1, lease: { sessionId, acquiredAt: quando }, lastMovementAt: quando, linkedSessions: vincular(corpo.linkedSessions, sessionId, quando) })
    const troca = db.prepare('UPDATE missoes SET corpo = ?, atualizado_em = ?, versao = versao + 1 WHERE id = ? AND versao = ?').run(novoCorpo, quando, missionId, linha.versao)
    if (Number(troca.changes) !== 1) return { ok: false, motivo: 'mudou-desde-a-leitura' }
    db.prepare('INSERT OR IGNORE INTO missao_eventos (id, missao_id, tipo, corpo, em, origem_maquina) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`mission-event-${md5(missionId + quando)}`, missionId, 'resumed', novoCorpo, quando, maquina)
    return { ok: true, missao: { ...missao, payload: JSON.parse(novoCorpo), updatedAt: quando, version: linha.versao + 1 } }
  })
}

// EN5.5 (K9): motivos estáveis da lista de candidatas a encerramento.
export const MOTIVO_FORA_DO_CICLO = 'fora-do-ciclo-local'
export const MOTIVO_PARADA = 'parada-ha-mais-de-30-dias'

/**
 * EN5.5 (K9): só LISTA, nunca escreve. Antes, a sincronização cancelava (evento reconciled) a missão ativa
 * fora do ciclo local e criada antes da sessão viva mais antiga: 1.198 cancelamentos por poda. Agora
 * nenhuma missão é encerrada por silêncio, idade ou poda; quem encerra é o dono, com motivo. Cada
 * candidata sai uma vez, { id, motivo, desde } (desde = último movimento):
 * - parada há mais de DIAS_PARA_DORMENTE dias (missao-projeto.mjs, `dormente`): MOTIVO_PARADA;
 * - senão, fora do ciclo local e criada antes da sessão mais antiga que sobrou: MOTIVO_FORA_DO_CICLO.
 *   Ciclo vazio (máquina nova) não prova poda de nada, então não lista ninguém por esse motivo.
 */
export function listarCandidatasAEncerramento(db, { idsVivos = [], maisAntiga = null, agora = agoraIso() } = {}) {
  const vivos = new Set(Array.isArray(idsVivos) ? idsVivos : [])
  const limite = vivos.size > 0 ? iso(maisAntiga) : null
  const candidatas = []
  for (const l of db.prepare(`SELECT id, corpo, criado_em, atualizado_em FROM missoes WHERE ${SQL_ATIVAS} ORDER BY id`).all()) {
    const missao = { payload: corpoDe(l.corpo), updatedAt: l.atualizado_em }
    const desde = marcoDeMovimento(missao)
    if (dormente(missao, agora)) candidatas.push({ id: l.id, motivo: MOTIVO_PARADA, desde })
    else if (limite !== null && !vivos.has(l.id) && l.criado_em < limite) candidatas.push({ id: l.id, motivo: MOTIVO_FORA_DO_CICLO, desde })
  }
  return candidatas
}

export function normalizarAchado(a) {
  if (!objeto(a)) return null
  if (typeof a.eventId !== 'string' || !RE_EVENTO_ACHADO.test(a.eventId)) return null
  if (typeof a.findingId !== 'string' || !RE_ACHADO.test(a.findingId)) return null
  if (typeof a.candidateFingerprint !== 'string' || !RE_IMPRESSAO.test(a.candidateFingerprint)) return null
  if (typeof a.category !== 'string' || !RE_CATEGORIA.test(a.category)) return null
  if (!DESTINOS.has(a.destination) || !ESTADOS_ACHADO.has(a.state)) return null
  if (!Number.isSafeInteger(a.occurrences) || a.occurrences < 1 || a.occurrences > 1_000_000) return null
  if (typeof a.statementFingerprint !== 'string' || !RE_IMPRESSAO.test(a.statementFingerprint)) return null
  if (typeof a.sourceFingerprint !== 'string' || !RE_IMPRESSAO.test(a.sourceFingerprint)) return null
  const artefato = a.artifactFingerprint ?? null
  if (artefato !== null && (typeof artefato !== 'string' || !RE_IMPRESSAO.test(artefato))) return null
  const release = a.releaseVersion ?? null
  if (release !== null && (typeof release !== 'string' || !RE_RELEASE.test(release))) return null
  const vistoEm = iso(a.observedAt)
  if (!vistoEm) return null
  return {
    eventoId: a.eventId, id: a.findingId, candidato: a.candidateFingerprint, categoria: a.category, destino: a.destination,
    estado: a.state, ocorrencias: a.occurrences, enunciado: a.statementFingerprint, fonte: a.sourceFingerprint,
    artefato, release, vistoEm
  }
}

function preparadasDeAchado(db) {
  return {
    eventoExiste: db.prepare('SELECT 1 FROM aprendizado_eventos WHERE id = ?'),
    atual: db.prepare('SELECT ultimo_visto_em FROM aprendizado_achados WHERE id = ?'),
    inserir: db.prepare(`INSERT INTO aprendizado_achados (id, impressao_candidato, categoria, destino, estado, ocorrencias, impressao_enunciado,
      impressao_fonte, impressao_artefato, versao_release, primeiro_visto_em, ultimo_visto_em, origem_maquina, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    atualizar: db.prepare(`UPDATE aprendizado_achados SET impressao_candidato = ?, categoria = ?, destino = ?, estado = ?, ocorrencias = ?,
      impressao_enunciado = ?, impressao_fonte = ?, impressao_artefato = ?, versao_release = ?, ultimo_visto_em = ?, atualizado_em = ?,
      versao = versao + 1, apagado_em = NULL WHERE id = ?`),
    evento: db.prepare(`INSERT OR IGNORE INTO aprendizado_eventos (id, achado_id, estado, ocorrencias, impressao_fonte, impressao_artefato,
      versao_release, em, origem_maquina) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  }
}

// Replica learning.record_improvement_finding: evento conhecido é duplicado; senão o achado
// avança só se o evento não for mais velho que o último visto, e o evento entra sempre.
export function gravarAchados(db, achados, { maquina = maquinaAtual(), agora = agoraIso() } = {}) {
  const contagem = { registrados: 0, duplicados: 0, invalidos: 0 }
  transacao(db, () => {
    const p = preparadasDeAchado(db)
    for (const a of achados) {
      const n = normalizarAchado(a)
      if (!n) { contagem.invalidos += 1; continue }
      if (p.eventoExiste.get(n.eventoId)) { contagem.duplicados += 1; continue }
      const atual = p.atual.get(n.id)
      if (!atual) {
        p.inserir.run(n.id, n.candidato, n.categoria, n.destino, n.estado, n.ocorrencias, n.enunciado, n.fonte, n.artefato, n.release, n.vistoEm, n.vistoEm, maquina, agora, agora)
      } else if (atual.ultimo_visto_em <= n.vistoEm) {
        p.atualizar.run(n.candidato, n.categoria, n.destino, n.estado, n.ocorrencias, n.enunciado, n.fonte, n.artefato, n.release, n.vistoEm, agora, n.id)
      }
      p.evento.run(n.eventoId, n.id, n.estado, n.ocorrencias, n.fonte, n.artefato, n.release, n.vistoEm, maquina)
      contagem.registrados += 1
    }
  })
  return contagem
}

const lista = (valor) => (Array.isArray(valor) ? valor : [])

// Importa o dump JSON do 5433 (scripts/omni-exportar-5433.ps1). Idempotente: missão e achado só
// entram se forem mais novos que o que já está aqui; eventos entram pelo id do PG, sem gerar
// evento novo. Devolve só o que entrou de fato.
export function importarDoPostgres(db, dump, { fonte, fonteSha256, maquina = maquinaAtual(), agora = agoraIso() }) {
  const r = { missoes: 0, missaoEventos: 0, achados: 0, achadoEventos: 0, invalidas: 0 }
  transacao(db, () => {
    const pm = preparadasDeMissao(db)
    for (const m of lista(dump.missoes)) {
      const n = normalizarMissao(m)
      if (!n) { r.invalidas += 1; continue }
      const versao = Number.isSafeInteger(m.version) && m.version >= 1 ? m.version : 1
      if (gravarUmaMissao(pm, n, maquina, { versaoInicial: versao, comEvento: false }) === 'aplicada') r.missoes += 1
    }
    for (const e of lista(dump.missaoEventos)) {
      const em = iso(e?.observedAt)
      if (typeof e?.id !== 'string' || !RE_EVENTO_MISSAO.test(e.id) || !TIPOS_EVENTO_MISSAO.has(e.kind) || !em) { r.invalidas += 1; continue }
      r.missaoEventos += Number(pm.evento.run(e.id, e.missionId, e.kind, JSON.stringify(e.payload ?? {}), em, maquina).changes)
    }
    const pa = preparadasDeAchado(db)
    for (const a of lista(dump.achados)) {
      const n = normalizarAchado({ ...a, eventId: `learning-event-${'0'.repeat(32)}`, observedAt: a?.lastObservedAt })
      const primeiro = iso(a?.firstObservedAt)
      if (!n || !primeiro || primeiro > n.vistoEm) { r.invalidas += 1; continue }
      const atual = pa.atual.get(n.id)
      if (atual && atual.ultimo_visto_em >= n.vistoEm) continue
      if (atual) pa.atualizar.run(n.candidato, n.categoria, n.destino, n.estado, n.ocorrencias, n.enunciado, n.fonte, n.artefato, n.release, n.vistoEm, agora, n.id)
      else pa.inserir.run(n.id, n.candidato, n.categoria, n.destino, n.estado, n.ocorrencias, n.enunciado, n.fonte, n.artefato, n.release, primeiro, n.vistoEm, maquina, agora, agora)
      r.achados += 1
    }
    for (const e of lista(dump.achadoEventos)) {
      const em = iso(e?.observedAt)
      if (typeof e?.eventId !== 'string' || !RE_EVENTO_ACHADO.test(e.eventId) || !ESTADOS_ACHADO.has(e.state) || !em) { r.invalidas += 1; continue }
      r.achadoEventos += Number(pa.evento.run(e.eventId, e.findingId, e.state, e.occurrences, e.sourceFingerprint, e.artifactFingerprint ?? null, e.releaseVersion ?? null, em, maquina).changes)
    }
    db.prepare('INSERT INTO _importacoes (id, tipo, fonte, fonte_sha256, contagens, origem_maquina, feita_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(uuidv7(), 'postgres-5433', String(fonte ?? ''), String(fonteSha256 ?? ''), JSON.stringify(r), maquina, agora)
  })
  return r
}

// Prova da importação: todo id do dump está aqui e nada aqui é mais velho que o dump.
export function verificarImportacao(db, dump) {
  const conferir = (itens, idDe, consulta, quandoDe, coluna) => {
    const buscar = db.prepare(consulta)
    const t = { esperadas: itens.length, faltando: 0, atrasadas: 0 }
    for (const item of itens) {
      const linha = buscar.get(idDe(item))
      if (!linha) { t.faltando += 1; continue }
      if (coluna && linha[coluna] < iso(quandoDe(item))) t.atrasadas += 1
    }
    return t
  }
  const tabelas = {
    missoes: conferir(lista(dump.missoes), (m) => m.id, 'SELECT atualizado_em FROM missoes WHERE id = ?', (m) => m.updatedAt, 'atualizado_em'),
    missaoEventos: conferir(lista(dump.missaoEventos), (e) => e.id, 'SELECT 1 AS x FROM missao_eventos WHERE id = ?'),
    achados: conferir(lista(dump.achados), (a) => a.findingId, 'SELECT ultimo_visto_em FROM aprendizado_achados WHERE id = ?', (a) => a.lastObservedAt, 'ultimo_visto_em'),
    achadoEventos: conferir(lista(dump.achadoEventos), (e) => e.eventId, 'SELECT 1 AS x FROM aprendizado_eventos WHERE id = ?')
  }
  const memoria = db.prepare('SELECT 1 FROM memorias WHERE id = ?')
  const memoriasSoNoPostgres = lista(dump.memorias).filter((id) => !memoria.get(id)).length
  const ok = Object.values(tabelas).every((t) => t.faltando === 0 && t.atrasadas === 0)
  return { ok, tabelas, memoriasSoNoPostgres }
}
