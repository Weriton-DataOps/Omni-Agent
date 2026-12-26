// Missões e livro de aprendizado operacional no omni.db (v4, plano 1 da F2). Substitui o broker do
// Postgres 5433 com as mesmas regras:
// - missão só muda com versão mais nova (atualizado_em maior) e cada mudança deixa um evento de id
//   natural (md5 de id + atualizado_em);
// - achado não regride (ultimo_visto_em), e o evento é idempotente pelo id que o sincronizador
//   já calcula.
// Tudo síncrono, dentro de transacao(): o hook não segura a trava esperando nada externo.

import { createHash } from 'node:crypto'

import { decidirTransicao, estadoCanonico } from '../fundacao/estados.mjs'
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

// EN5.5c (K7, K15, K24): chaves que só a loja grava (transições do dono e do ciclo de vida): pausa, espera,
// esperas resolvidas, progresso da pulsação, histórico de transições, conflitos resolvidos e a decisão de
// manter. A gravação inteira do ciclo não as conhece: não as apaga nem as declara (uma sessão não se dá pausa
// nem resolve espera por gravação).
// EN5.5d (K10): as anotações (escrita sobre terminal) também são só da loja.
const CAMPOS_DA_LOJA = ['pause', 'waiting', 'resolvedWaits', 'progress', 'transitions', 'resolvedConflicts', 'keptBy', 'annotations']
const pausada = (corpo) => objeto(corpo?.pause)
const emEspera = (corpo) => objeto(corpo?.waiting)

// EN5.5b (K22): o objetivo trocado numa gravação aceita vira versão nova; o anterior fica no histórico com o
// motivo que o escritor declarou (objectiveReason) e quem trocou. Nada é sobrescrito calado.
function corpoMesclado(atual, n) {
  const gravado = corpoDe(atual.corpo)
  const novo = corpoDe(n.corpo)
  const corpo = { ...novo }
  for (const campo of CAMPOS_DA_LOJA) {
    if (gravado[campo] !== undefined) corpo[campo] = gravado[campo]
    else delete corpo[campo]
  }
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
  return anexarConflito(p, n.id, atual, { sessionId, generation: geracaoDe(novo), campos: camposDoCorpo(n.objetivo, novo), em: n.atualizadoEm, baseDoEscritorEm: base })
}

// EN5.5c (revisão da Trama, d): a versão-base do conflito é real e verificável: `baseVersion` é a versão da
// linha lida na mesma transação, imediatamente antes da escrita recusada (a gravação do conflito a leva a
// baseVersion + 1). A versão que o escritor tinha lido não viaja na gravação do ciclo; dela só se sabe o
// instante da última gravação aceita dele (`writerBaseAt`, pelos eventos) ou nada: aí fica null, desconhecida
// por declaração (`writerBaseVersion: null`), nunca inventada.
function anexarConflito(p, missionId, atual, { sessionId, generation, campos, em, baseDoEscritorEm = null }) {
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
  const conflito = {
    id, sessionId, generation: generation ?? null, storedGeneration: geracaoDe(gravado), storedLease: textoOuNull(gravado.lease?.sessionId), at: em, fields: divergentes,
    baseVersion: atual.versao, writerBaseVersion: null, writerBaseAt: baseDoEscritorEm
  }
  const corpo = JSON.stringify({ ...gravado, conflicts: ultimos([...conflitos, conflito]) })
  return Number(p.soCorpo.run(corpo, missionId, atual.versao).changes) === 1
}

/**
 * EN5.5d (K10; AC32, AC09): a escrita NOVA do ciclo sobre missão terminal não reabre: vira ANOTAÇÃO no corpo
 * da linha (annotations), pelo mesmo contrato de estados único das execuções do Actions (decidirTransicao:
 * terminal com gatilho que não é reabertura só anota). Estado, fechada_em, campos vivos, lease e atualizado_em
 * ficam; só a versão sobe. "Nova": mais recente que a linha (a cópia antiga não anota) e atribuível a uma
 * sessão (sem sessionId segue só recusada, como no conflito). Idempotente pelo conteúdo (missão, escritor,
 * geração, estado escrito e campos divergentes): a mesma cópia ativa reenviada a cada turno anota uma vez.
 * Reabrir é só reabrirMissao: intenção distinta, autorizada, com transição e geração nova.
 */
function anotarEscritaEmTerminal(p, atual, n) {
  const novo = corpoDe(n.corpo)
  const sessionId = textoOuNull(novo.sessionId)
  if (!sessionId || n.atualizadoEm <= atual.atualizado_em) return false
  const gravado = corpoDe(atual.corpo)
  const geracao = geracaoDe(gravado) ?? 1
  const veredito = decidirTransicao({ perfil: 'missao', estado: estadoCanonico('missao', atual.estado), geracao },
    { para: estadoCanonico('missao', n.estado), gatilho: 'resposta', origem: 'omni', geracao: geracaoDe(novo) ?? geracao })
  if (veredito.decisao !== 'anotar') return false
  const vigentes = camposDoCorpo(atual.objetivo, gravado)
  const campos = camposDoCorpo(n.objetivo, novo)
  const divergentes = Object.fromEntries(CAMPOS_DE_CONFLITO.filter((campo) => !mesmoValor(campos[campo], vigentes[campo])).map((campo) => [campo, campos[campo]]))
  const id = md5(`${n.id}|${sessionId}|${geracaoDe(novo) ?? ''}|${n.estado}|${JSON.stringify(divergentes)}`).slice(0, 24)
  const anotacoes = listaDe(gravado.annotations)
  if (anotacoes.some((item) => item.id === id)) return false
  const anotacao = {
    id, kind: 'escrita-sobre-terminal', reason: veredito.motivo, sessionId, generation: geracaoDe(novo), storedGeneration: geracaoDe(gravado),
    storedState: atual.estado, writtenState: n.estado, at: n.atualizadoEm, fields: divergentes, baseVersion: atual.versao
  }
  return Number(p.soCorpo.run(JSON.stringify({ ...gravado, annotations: ultimos([...anotacoes, anotacao]) }), n.id, atual.versao).changes) === 1
}

function gravarUmaMissao(p, n0, maquina, { versaoInicial = 1, comEvento = true } = {}) {
  const atual = p.atual.get(n0.id)
  // EN5.5d (K10): a importação do PG (comEvento=false) não anota; o ciclo anota a escrita nova (conta como duplicada).
  if (atual && regrideTerminal(atual.estado, n0.estado)) return comEvento && anotarEscritaEmTerminal(p, atual, n0) ? 'anotada' : 'duplicada'
  // EN5.5c (K7): missão pausada não volta a andar por gravação do ciclo nem da sincronização; só a retomada
  // explícita tira a pausa. O que a sessão mudou depois da pausa vira conflito explícito, nunca perda calada.
  if (atual && pausada(corpoDe(atual.corpo))) return registrarConflito(p, atual, n0) ? 'conflito' : 'duplicada'
  // EN5.5b (K8): a posse vem antes do relógio. A escrita de quem perdeu a missão, feita antes da adoção e
  // enviada depois, tem instante anterior ao da linha; pela regra do relógio ela sumia calada.
  if (atual && recusaPorGeracao(atual, n0)) return registrarConflito(p, atual, n0) ? 'conflito' : 'duplicada'
  if (atual && atual.atualizado_em >= n0.atualizadoEm) return 'duplicada'
  // EN5.5c (K15): com a espera registrada, a gravação do ciclo não tira a missão de bloqueada; só resolverEspera.
  const n = atual && emEspera(corpoDe(atual.corpo)) && ESTADOS_ATIVOS.includes(n0.estado) ? { ...n0, estado: 'blocked' } : n0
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
    // EN5.5c (revisão da Trama, c): já vinculada é pela presença do ID, nunca pelo comprimento. Com a lista
    // cheia (LIMITE_HISTORICO_DA_MISSAO), o vínculo novo expulsa o mais antigo e o comprimento fica igual: a
    // comparação antiga devolvia ok sem gravar e o 21º vínculo sumia.
    if (!textoOuNull(sessionId) || listaDe(corpo.linkedSessions).some((item) => item.sessionId === sessionId)) return { ok: true, vinculadas: listaDe(corpo.linkedSessions) }
    const vinculadas = vincular(corpo.linkedSessions, sessionId, iso(at) ?? agoraIso())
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
// EN5.5c (K7): `explicita` ({ responsavel }) é a retomada pedida pelo dono (o comando `retomar mission-...`):
// só ela adquire uma missão pausada, tira a pausa e registra quem e quando no histórico e no evento. Sem ela,
// a pausa recusa a aquisição (motivo 'pausada'): a volta a projeto, a recuperação pendente e a adoção sem
// pedido nunca retomam a pausada sozinhas. Geração + 1 e lease seguem a regra da 5.5b (compare-and-set).
export function adquirirLeaseDaMissao(db, { missionId, projectId, sessionId, lido, explicita = null, at = agoraIso(), maquina = maquinaAtual() }) {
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
    const retomaPausa = pausada(corpo)
    if (retomaPausa && !objeto(explicita)) return { ok: false, motivo: 'pausada' }
    if (!leaseLivre(missao, sessionId, at)) return { ok: false, motivo: 'lease-vivo' }
    const quando = iso(at) > linha.atualizado_em ? iso(at) : new Date(Date.parse(linha.atualizado_em) + 1).toISOString()
    // EN5.5b (K4): quem adquire o lease fica também entre as sessões vinculadas.
    const base = { ...corpo, sessionId, generation: (geracao ?? 1) + 1, lease: { sessionId, acquiredAt: quando }, lastMovementAt: quando, linkedSessions: vincular(corpo.linkedSessions, sessionId, quando) }
    if (retomaPausa) {
      delete base.pause
      base.transitions = ultimos([...listaDe(corpo.transitions), { kind: 'resumed', by: textoOuNull(explicita.responsavel) ?? sessionId, reason: 'retomada-explicita-pelo-comando', pausedReason: textoOuNull(corpo.pause.reason), at: quando, baseVersion: linha.versao }])
    }
    const estado = retomaPausa ? (emEspera(corpo) ? 'blocked' : 'in-progress') : linha.estado
    const novoCorpo = JSON.stringify(base)
    const troca = db.prepare('UPDATE missoes SET estado = ?, corpo = ?, atualizado_em = ?, versao = versao + 1 WHERE id = ? AND versao = ?').run(estado, novoCorpo, quando, missionId, linha.versao)
    if (Number(troca.changes) !== 1) return { ok: false, motivo: 'mudou-desde-a-leitura' }
    db.prepare('INSERT OR IGNORE INTO missao_eventos (id, missao_id, tipo, corpo, em, origem_maquina) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`mission-event-${md5(missionId + quando)}`, missionId, 'resumed', novoCorpo, quando, maquina)
    return { ok: true, missao: { ...missao, state: estado, payload: JSON.parse(novoCorpo), updatedAt: quando, version: linha.versao + 1 } }
  })
}

// ---------------------------------------------------------------------------------------------------------
// EN5.5c · ciclo de vida das missões (K7, K15, K24). Toda transição do dono exige responsável e motivo, parte
// da versão-base lida (compare-and-set na versão da linha: mudou desde a leitura vira conflito explícito, sem
// escrever), deixa a transição no histórico do corpo (transitions) e um evento com quem, por quê e quando.
// Nenhuma transição acontece por data, silêncio ou poda (K9): só por chamada explícita.
// ---------------------------------------------------------------------------------------------------------

export const ACOES_DE_RECONCILIACAO = Object.freeze(['encerrar', 'manter', 'resolver-conflitos', 'liberar-lease'])

function textoDoDono(valor, minimo, maximo) {
  if (typeof valor !== 'string') return null
  const texto = valor.trim()
  return texto.length >= minimo && texto.length <= maximo ? texto : null
}

const versaoBaseValida = (valor) => Number.isSafeInteger(valor) && valor >= 1

// Validação comum, antes de abrir a transação: responsável, motivo e versão-base. Devolve a recusa ou null.
function recusaDoDono({ responsavel, motivo, versaoBase }, { exigeMotivo = true } = {}) {
  if (!textoDoDono(responsavel, 1, 160)) return { ok: false, motivo: 'sem-responsavel' }
  if (exigeMotivo && !textoDoDono(motivo, 3, 400)) return { ok: false, motivo: 'sem-motivo' }
  if (!versaoBaseValida(versaoBase)) return { ok: false, motivo: 'sem-versao-base' }
  return null
}

const instanteDepois = (atualizadoEm, at) => (iso(at) && iso(at) > atualizadoEm ? iso(at) : new Date(Date.parse(atualizadoEm) + 1).toISOString())

/**
 * Executa uma transição do dono numa transação (BEGIN IMMEDIATE). `aplicar({ linha, corpo, quando })` devolve
 * a recusa ({ ok: false, motivo }) ou { estado, corpo, tipo, kind }. A versão lida tem de ser a versão-base
 * (senão 'conflito-de-versao', com as duas versões); terminal não transita, salvo `doTerminal` (EN5.5d: a
 * reabertura, que o contrato de estados decide em `aplicar`). `mudanca.transicao` acrescenta campos ao registro
 * da transição; `mudanca.objetivo` troca o objetivo (resolução de conflito entre casas).
 */
function transicaoDoDono(db, { missionId, responsavel, motivo, versaoBase, at, maquina }, aplicar, { doTerminal = false } = {}) {
  return transacao(db, () => {
    const linha = db.prepare('SELECT id, objetivo, estado, prioridade, corpo, criado_em, atualizado_em, versao FROM missoes WHERE id = ? AND apagado_em IS NULL').get(missionId)
    if (!linha) return { ok: false, motivo: 'inexistente' }
    if (linha.versao !== versaoBase) return { ok: false, motivo: 'conflito-de-versao', versaoBase, versaoAtual: linha.versao }
    if (!doTerminal && !ESTADOS_ATIVOS.includes(linha.estado)) return { ok: false, motivo: 'terminal', estado: linha.estado }
    const corpo = corpoDe(linha.corpo)
    const quando = instanteDepois(linha.atualizado_em, at)
    const mudanca = aplicar({ linha, corpo, quando })
    if (mudanca.ok === false) return mudanca
    const estado = mudanca.estado ?? linha.estado
    const transicao = { kind: mudanca.kind, by: textoDoDono(responsavel, 1, 160), reason: textoDoDono(motivo, 1, 400), at: quando, baseVersion: versaoBase, ...(mudanca.transicao ?? {}) }
    const novoCorpo = { ...mudanca.corpo, transitions: ultimos([...listaDe(corpo.transitions), transicao]) }
    const fechadaEm = FECHADOS.has(estado) ? quando : null
    const objetivo = typeof mudanca.objetivo === 'string' && mudanca.objetivo.length >= 3 ? mudanca.objetivo : linha.objetivo
    const troca = db.prepare('UPDATE missoes SET objetivo = ?, estado = ?, corpo = ?, fechada_em = ?, atualizado_em = ?, versao = versao + 1 WHERE id = ? AND versao = ?')
      .run(objetivo, estado, JSON.stringify(novoCorpo), fechadaEm, quando, missionId, versaoBase)
    if (Number(troca.changes) !== 1) return { ok: false, motivo: 'conflito-de-versao', versaoBase, versaoAtual: null }
    // O corpo do evento não leva o sessionId do escritor do ciclo: a transição do dono não é versão-base de sessão.
    db.prepare('INSERT OR IGNORE INTO missao_eventos (id, missao_id, tipo, corpo, em, origem_maquina) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`mission-event-${md5(`${missionId}|${mudanca.kind}|${quando}`)}`, missionId, mudanca.tipo, JSON.stringify({ transition: transicao, state: estado, version: versaoBase + 1, generation: geracaoDe(novoCorpo) }), quando, maquina)
    return { ok: true, missionId, estado, versao: versaoBase + 1, geracao: geracaoDe(novoCorpo), transicao }
  })
}

/**
 * K7: pausa com motivo. Sem motivo ou sem responsável é recusada sem escrever. A missão fica bloqueada, sem
 * lease (ninguém a carrega enquanto pausada), com { reason, by, at } no corpo; geração intacta. Daí em diante
 * nem a gravação do ciclo, nem a volta a projeto, nem a recuperação pendente a retomam (só a retomada explícita).
 */
export function pausarMissao(db, { missionId, responsavel, motivo, versaoBase, at = agoraIso(), maquina = maquinaAtual() } = {}) {
  const recusa = recusaDoDono({ responsavel, motivo, versaoBase })
  if (recusa) return recusa
  return transicaoDoDono(db, { missionId, responsavel, motivo, versaoBase, at, maquina }, ({ corpo, quando }) => {
    if (pausada(corpo)) return { ok: false, motivo: 'ja-pausada', pausa: corpo.pause }
    return { kind: 'paused', tipo: 'blocked', estado: 'blocked', corpo: { ...corpo, lease: null, pause: { reason: textoDoDono(motivo, 3, 400), by: textoDoDono(responsavel, 1, 160), at: quando } } }
  })
}

/**
 * K7: retomada explícita pela CLI do dono: tira a pausa e registra quem e quando (histórico e evento 'resumed').
 * Não dá lease nem sobe a geração: a posse nova nasce só pela aquisição de uma sessão (adquirirLeaseDaMissao,
 * geração + 1), como na 5.5b. A sessão que pedir `retomar mission-...` retoma e adquire numa transação só.
 */
export function retomarMissaoPausada(db, { missionId, responsavel, motivo = 'retomada-explicita-pelo-dono', versaoBase, at = agoraIso(), maquina = maquinaAtual() } = {}) {
  const recusa = recusaDoDono({ responsavel, motivo, versaoBase })
  if (recusa) return recusa
  return transicaoDoDono(db, { missionId, responsavel, motivo, versaoBase, at, maquina }, ({ corpo }) => {
    if (!pausada(corpo)) return { ok: false, motivo: 'nao-pausada' }
    const { pause: _pausa, ...sem } = corpo
    return { kind: 'resumed', tipo: 'resumed', estado: emEspera(corpo) ? 'blocked' : 'in-progress', corpo: sem }
  })
}

/**
 * K15: espera explícita. Registra QUAL dependência ou decisão (uma das duas, texto) e QUANDO reavaliar (data
 * ISO). A missão fica bloqueada até resolverEspera; a data só informa: passar dela não cria lembrete, job nem
 * execução (nada aqui agenda). A mesma dependência ou decisão já resolvida não volta a ser pedida: recusa com
 * a resolução que já existe.
 */
export function registrarEspera(db, { missionId, responsavel, dependencia = null, decisao = null, reavaliarEm, versaoBase, at = agoraIso(), maquina = maquinaAtual() } = {}) {
  const recusa = recusaDoDono({ responsavel, motivo: null, versaoBase }, { exigeMotivo: false })
  if (recusa) return recusa
  const dep = textoDoDono(dependencia, 3, 240)
  const dec = textoDoDono(decisao, 3, 240)
  if ((dep === null) === (dec === null)) return { ok: false, motivo: 'sem-dependencia-ou-decisao' }
  const reavaliar = iso(reavaliarEm)
  if (!reavaliar) return { ok: false, motivo: 'sem-reavaliacao' }
  const kind = dep !== null ? 'dependencia' : 'decisao'
  const ref = dep ?? dec
  return transicaoDoDono(db, { missionId, responsavel, motivo: `espera por ${kind}: ${ref}`, versaoBase, at, maquina }, ({ corpo, quando }) => {
    const resolvida = listaDe(corpo.resolvedWaits).find((item) => item.kind === kind && item.ref === ref)
    if (resolvida) return { ok: false, motivo: 'ja-resolvida', resolucao: resolvida }
    if (emEspera(corpo)) return { ok: false, motivo: 'ja-em-espera', espera: corpo.waiting }
    return { kind: 'waiting', tipo: 'blocked', estado: 'blocked', corpo: { ...corpo, waiting: { kind, ref, reevaluateAt: reavaliar, since: quando, by: textoDoDono(responsavel, 1, 160) } } }
  })
}

/** K15: resolve a espera com a resolução (texto) e quem resolveu; fica em resolvedWaits e não é pedida de novo. */
export function resolverEspera(db, { missionId, responsavel, resolucao, versaoBase, at = agoraIso(), maquina = maquinaAtual() } = {}) {
  const recusa = recusaDoDono({ responsavel, motivo: resolucao, versaoBase })
  if (recusa) return recusa.motivo === 'sem-motivo' ? { ok: false, motivo: 'sem-resolucao' } : recusa
  return transicaoDoDono(db, { missionId, responsavel, motivo: resolucao, versaoBase, at, maquina }, ({ corpo, quando }) => {
    if (!emEspera(corpo)) return { ok: false, motivo: 'sem-espera' }
    const { waiting: espera, ...sem } = corpo
    const resolvida = { ...espera, resolution: textoDoDono(resolucao, 3, 400), resolvedAt: quando, resolvedBy: textoDoDono(responsavel, 1, 160) }
    return { kind: 'wait-resolved', tipo: 'updated', estado: pausada(corpo) ? 'blocked' : 'in-progress', corpo: { ...sem, resolvedWaits: ultimos([...listaDe(corpo.resolvedWaits), resolvida]) } }
  })
}

/**
 * K15: pulsação. Só o dono gravado na linha (o lease ou, sem lease, quem gravou por último) atualiza o
 * progresso ({ note, at, by }) no corpo. Não entra no histórico: sem evento, sem transição, sem versão nova
 * do objetivo e sem mexer no atualizado_em (o relógio do trabalho); só a versão da linha sobe (compare-and-set
 * de quem escreve depois). Pausada não pulsa.
 */
export function pulsarMissao(db, { missionId, sessionId, progresso, at = agoraIso() } = {}) {
  const nota = textoDoDono(progresso, 1, 240)
  if (!nota) return { ok: false, motivo: 'sem-progresso' }
  if (!textoOuNull(sessionId)) return { ok: false, motivo: 'sem-sessao' }
  return transacao(db, () => {
    const p = preparadasDeMissao(db)
    const linha = p.atual.get(missionId)
    if (!linha || !ESTADOS_ATIVOS.includes(linha.estado)) return { ok: false, motivo: 'inexistente-ou-terminal' }
    const corpo = corpoDe(linha.corpo)
    if (pausada(corpo)) return { ok: false, motivo: 'pausada' }
    if (donoDe(corpo) !== sessionId) return { ok: false, motivo: 'sem-posse' }
    const novo = JSON.stringify({ ...corpo, progress: { note: nota, at: iso(at) ?? agoraIso(), by: sessionId } })
    if (Number(p.soCorpo.run(novo, missionId, linha.versao).changes) !== 1) return { ok: false, motivo: 'mudou-desde-a-leitura' }
    return { ok: true, versao: linha.versao + 1 }
  })
}

/**
 * K24: reconciliação manual pelo dono, sempre com responsável, motivo e versão-base. Ações:
 * - 'encerrar': cancela (candidata a encerramento ou incerta); a única forma de encerrar por decisão, nunca
 *   por data nem por silêncio (K9);
 * - 'manter': o dono decide que segue ativa; conta como movimento (sai da lista de paradas) e marca keptBy
 *   (sai da lista de fora do ciclo);
 * - 'resolver-conflitos': os conflitos da linha vão para resolvedConflicts com quem e por quê;
 * - 'liberar-lease': solta o lease de sessão sem sinal (geração intacta; a próxima posse adquire com + 1).
 */
export function reconciliarMissao(db, { missionId, acao, responsavel, motivo, versaoBase, at = agoraIso(), maquina = maquinaAtual() } = {}) {
  const recusa = recusaDoDono({ responsavel, motivo, versaoBase })
  if (recusa) return recusa
  if (!ACOES_DE_RECONCILIACAO.includes(acao)) return { ok: false, motivo: 'acao-desconhecida', acoes: [...ACOES_DE_RECONCILIACAO] }
  const quem = textoDoDono(responsavel, 1, 160)
  const porque = textoDoDono(motivo, 3, 400)
  return transicaoDoDono(db, { missionId, responsavel, motivo, versaoBase, at, maquina }, ({ corpo, quando }) => {
    if (acao === 'encerrar') return { kind: 'closed-by-owner', tipo: 'cancelled', estado: 'cancelled', corpo: { ...corpo, lease: null } }
    if (acao === 'manter') return { kind: 'kept-by-owner', tipo: 'reconciled', estado: undefined, corpo: { ...corpo, lastMovementAt: quando, keptBy: { by: quem, reason: porque, at: quando } } }
    if (acao === 'resolver-conflitos') {
      const conflitos = listaDe(corpo.conflicts)
      if (conflitos.length === 0) return { ok: false, motivo: 'sem-conflitos' }
      const { conflicts: _conflitos, ...sem } = corpo
      return { kind: 'conflicts-resolved', tipo: 'reconciled', estado: undefined, corpo: { ...sem, resolvedConflicts: ultimos([...listaDe(corpo.resolvedConflicts), ...conflitos.map((item) => ({ ...item, resolvedBy: quem, resolvedAt: quando, resolution: porque }))]) } }
    }
    if (!textoOuNull(corpo.lease?.sessionId)) return { ok: false, motivo: 'sem-lease' }
    return { kind: 'lease-released', tipo: 'reconciled', estado: undefined, corpo: { ...corpo, lease: null } }
  })
}

/**
 * EN5.5d (K10; AC32, AC09): reabertura é intenção distinta, nunca uma gravação mais nova. Só de estado terminal,
 * com responsável, motivo e versão-base, e só se o contrato de estados único aceitar (decidirTransicao, gatilho
 * reabertura: origem autorizada, autorização registrada e geração seguinte). Grava a transição 'reopened' com
 * de onde veio, a origem, a autorização e a geração nova; a missão volta 'open', sem lease e sem fechada_em, com
 * geração + 1: quem escrevia com a geração antiga fica cercado (recusaPorGeracao) e a posse nova nasce só pela
 * aquisição (adquirirLeaseDaMissao). Quem chama de fora passa pelo avaliador (reabrirMissaoComAutoridade, que
 * grava como autorização o ID da consulta que permitiu).
 */
export function reabrirMissao(db, { missionId, responsavel, motivo, versaoBase, origem = null, autorizacao = null, at = agoraIso(), maquina = maquinaAtual() } = {}) {
  const recusa = recusaDoDono({ responsavel, motivo, versaoBase })
  if (recusa) return recusa
  return transicaoDoDono(db, { missionId, responsavel, motivo, versaoBase, at, maquina }, ({ linha, corpo }) => {
    const geracao = geracaoDe(corpo) ?? 1
    const veredito = decidirTransicao({ perfil: 'missao', estado: estadoCanonico('missao', linha.estado), geracao },
      { para: 'na-fila', gatilho: 'reabertura', origem, autorizacao, geracao, geracaoNova: geracao + 1 })
    if (veredito.decisao !== 'aplicar') return { ok: false, motivo: veredito.motivo }
    return {
      kind: 'reopened', tipo: 'updated', estado: 'open',
      corpo: { ...corpo, generation: geracao + 1, lease: null },
      transicao: { fromState: linha.estado, generation: geracao + 1, previousGeneration: geracao, origin: origem, authorization: autorizacao }
    }
  }, { doTerminal: true })
}

/**
 * EN5.5d (K20; AC27, AC32): resolução explícita do conflito entre casas (offline), pelo dono, com responsável,
 * motivo e versão-base. `escolha`: 'local' fica com o que esta casa tem; 'recebida' aplica os campos e o estado
 * que a outra casa tinha (guardados no conflito). Nas duas, a geração vai a max(local, recebida) + 1 e o lease
 * fica livre: o token novo é maior que tudo o que qualquer das duas casas emitiu, então o escritor antigo de
 * qualquer lado é recusado (cerco por geração). O conflito vai para resolvedConflicts com a escolha. Terminal
 * não se resolve aqui (o terminal só sai pela reabertura autorizada).
 */
export function resolverConflitoEntreCasas(db, { missionId, conflitoId, escolha, responsavel, motivo, versaoBase, at = agoraIso(), maquina = maquinaAtual() } = {}) {
  const recusa = recusaDoDono({ responsavel, motivo, versaoBase })
  if (recusa) return recusa
  if (!['local', 'recebida'].includes(escolha)) return { ok: false, motivo: 'escolha-desconhecida', escolhas: ['local', 'recebida'] }
  const quem = textoDoDono(responsavel, 1, 160)
  const porque = textoDoDono(motivo, 3, 400)
  return transicaoDoDono(db, { missionId, responsavel, motivo, versaoBase, at, maquina }, ({ corpo, quando }) => {
    const conflitos = listaDe(corpo.conflicts)
    const conflito = conflitos.find((item) => item.id === conflitoId && item.kind === 'entre-casas')
    if (!conflito) return { ok: false, motivo: 'sem-conflito-entre-casas' }
    const recebida = objeto(conflito.received) ? conflito.received : {}
    const geracao = Math.max(geracaoDe(corpo) ?? 1, geracaoDe(recebida) ?? 1) + 1
    const resolvido = { ...conflito, resolvedBy: quem, resolvedAt: quando, resolution: porque, choice: escolha }
    const base = {
      ...corpo,
      conflicts: conflitos.filter((item) => item.id !== conflitoId),
      resolvedConflicts: ultimos([...listaDe(corpo.resolvedConflicts), resolvido]),
      generation: geracao,
      lease: null
    }
    if (base.conflicts.length === 0) delete base.conflicts
    const transicao = { choice: escolha, conflictId: conflitoId, generation: geracao, fromMachine: textoOuNull(conflito.machine) }
    if (escolha === 'local') return { kind: 'offline-conflict-resolved', tipo: 'reconciled', estado: undefined, corpo: base, transicao }
    const campos = objeto(recebida.fields) ? recebida.fields : {}
    for (const campo of CAMPOS_DE_CONFLITO.filter((item) => item !== 'objective' && Object.hasOwn(campos, item))) base[campo] = campos[campo]
    // A pausa e a espera desta casa só saem pela retomada e pela resolução explícitas: com elas, ativo vira bloqueada.
    const ativa = ESTADOS_ATIVOS.includes(recebida.state)
    const estado = ativa && (pausada(corpo) || emEspera(corpo)) ? 'blocked' : (ativa || FECHADOS.has(recebida.state) ? recebida.state : undefined)
    return { kind: 'offline-conflict-resolved', tipo: 'reconciled', estado, objetivo: textoOuNull(campos.objective), corpo: base, transicao }
  })
}

// ---------------------------------------------------------------------------------------------------------
// EN5.5d · duas casas (K20; AC27, AC32). A missão que viaja no pacote da casa (EN4.5) não substitui a linha
// da outra casa: une-se a ela pela HISTÓRIA, nunca pelo relógio. A história de uma missão é o conjunto dos IDs
// dos eventos dela (toda mudança de estado, campo, lease ou geração deixa evento; o que muda sem evento são só
// listas que crescem: sessões vinculadas, conflitos e anotações, unidas por ID). Por missão:
// - só no pacote: entra inteira, com os eventos ('nova');
// - história local contida na recebida e maior: a recebida é sucessora e entra ('avancada'), com cerco por
//   geração (a recebida nunca tem geração menor) e terminal que só volta a ativo com geração maior (reabertura);
// - história recebida contida na local: a local já é sucessora ('superada'); só as listas se unem;
// - mesmas histórias: só as listas se unem ('igual' ou 'mesclada');
// - histórias divergentes (as duas casas mexeram offline): CONFLITO EXPLÍCITO entre casas na linha local, com o
//   estado, os campos, a geração e o lease da outra casa e os eventos que só ela tem; nada local muda, os
//   eventos recebidos entram (a divergência fica vista uma vez) e a escolha é do dono (resolverConflitoEntreCasas).
// Tudo numa transação; o recibo (contagens, máquina e sha256 do pacote) entra em _importacoes na mesma transação.
// ---------------------------------------------------------------------------------------------------------

const COLUNAS_MISSAO = ['id', 'objetivo', 'estado', 'prioridade', 'corpo', 'fechada_em', 'origem_maquina', 'criado_em', 'atualizado_em', 'versao', 'apagado_em']
const COLUNAS_EVENTO = ['id', 'missao_id', 'tipo', 'corpo', 'em', 'origem_maquina']

function unirPorChave(a, b, chave) {
  const vistos = new Set(a.map((item) => item[chave]))
  return ultimos([...a, ...b.filter((item) => !vistos.has(item[chave]))])
}

// As listas que crescem sem evento, unidas por ID; conflito já resolvido (resolvedConflicts) não volta.
function unirListas(alvo, outro) {
  const corpo = { ...alvo }
  const vinculadas = unirPorChave(listaDe(alvo.linkedSessions), listaDe(outro.linkedSessions), 'sessionId')
  if (vinculadas.length > 0) corpo.linkedSessions = vinculadas
  const resolvidos = new Set(listaDe(alvo.resolvedConflicts).map((item) => item.id))
  const conflitos = unirPorChave(listaDe(alvo.conflicts), listaDe(outro.conflicts), 'id').filter((item) => !resolvidos.has(item.id))
  if (conflitos.length > 0) corpo.conflicts = conflitos
  else delete corpo.conflicts
  const anotacoes = unirPorChave(listaDe(alvo.annotations), listaDe(outro.annotations), 'id')
  if (anotacoes.length > 0) corpo.annotations = anotacoes
  return corpo
}

const contem = (maior, menor) => [...menor].every((id) => maior.has(id))

function conflitoEntreCasas(missionId, local, recebida, soNoPacote, origem) {
  const corpoLocal = corpoDe(local.corpo)
  const corpoRecebido = corpoDe(recebida.corpo)
  const vigentes = camposDoCorpo(local.objetivo, corpoLocal)
  const campos = camposDoCorpo(recebida.objetivo, corpoRecebido)
  const divergentes = Object.fromEntries(CAMPOS_DE_CONFLITO.filter((campo) => !mesmoValor(campos[campo], vigentes[campo])).map((campo) => [campo, campos[campo]]))
  return {
    id: md5(`${missionId}|entre-casas|${origem.maquina ?? ''}|${soNoPacote.join(',')}`).slice(0, 24),
    kind: 'entre-casas',
    machine: origem.maquina ?? null,
    sessionId: textoOuNull(corpoRecebido.sessionId),
    generation: geracaoDe(corpoRecebido),
    storedGeneration: geracaoDe(corpoLocal),
    storedLease: textoOuNull(corpoLocal.lease?.sessionId),
    at: recebida.atualizado_em,
    fields: divergentes,
    baseVersion: local.versao,
    writerBaseVersion: null,
    eventsOnlyInPackage: soNoPacote,
    received: { state: recebida.estado, generation: geracaoDe(corpoRecebido), lease: textoOuNull(corpoRecebido.lease?.sessionId), updatedAt: recebida.atualizado_em, fields: campos },
    package: origem.sha256 ?? null
  }
}

/**
 * Une as missões recebidas de outra casa (linhas e eventos crus do omni.db do pacote) ao omni.db desta casa,
 * pelas regras acima. Devolve { contagens, porMissao: [{ id, resultado }] }. `recibo` ({ fonte, fonteSha256 })
 * grava a importação em _importacoes na mesma transação.
 */
export function unirMissoesRecebidas(db, { missoes = [], eventos = [], origem = {}, recibo = null, maquina = maquinaAtual(), agora = agoraIso() } = {}) {
  const contagens = { novas: 0, avancadas: 0, superadas: 0, iguais: 0, mescladas: 0, conflitos: 0, recusadas: 0 }
  const porMissao = []
  transacao(db, () => {
    const atual = db.prepare(`SELECT ${COLUNAS_MISSAO.join(', ')} FROM missoes WHERE id = ?`)
    const idsDosEventos = db.prepare('SELECT id FROM missao_eventos WHERE missao_id = ?')
    const inserir = db.prepare(`INSERT INTO missoes (${COLUNAS_MISSAO.join(', ')}) VALUES (${COLUNAS_MISSAO.map(() => '?').join(', ')})`)
    const avancar = db.prepare(`UPDATE missoes SET objetivo = ?, estado = ?, prioridade = ?, corpo = ?, fechada_em = ?, atualizado_em = ?, apagado_em = ?,
      versao = versao + 1 WHERE id = ? AND versao = ?`)
    const soCorpo = db.prepare('UPDATE missoes SET corpo = ?, versao = versao + 1 WHERE id = ? AND versao = ?')
    const evento = db.prepare(`INSERT OR IGNORE INTO missao_eventos (${COLUNAS_EVENTO.join(', ')}) VALUES (${COLUNAS_EVENTO.map(() => '?').join(', ')})`)
    const eventosPorMissao = new Map()
    for (const e of eventos) {
      if (!objeto(e) || typeof e.missao_id !== 'string') continue
      if (!eventosPorMissao.has(e.missao_id)) eventosPorMissao.set(e.missao_id, [])
      eventosPorMissao.get(e.missao_id).push(e)
    }
    const trocar = (linha, corpo) => Number(soCorpo.run(JSON.stringify(corpo), linha.id, linha.versao).changes) === 1
    const marcar = (id, resultado) => { contagens[resultado] += 1; porMissao.push({ id, resultado }) }
    for (const recebida of missoes) {
      if (!objeto(recebida) || typeof recebida.id !== 'string' || !RE_MISSAO.test(recebida.id)) { contagens.recusadas += 1; continue }
      const id = recebida.id
      const seus = eventosPorMissao.get(id) ?? []
      const entrarEventos = () => { for (const e of seus) evento.run(...COLUNAS_EVENTO.map((coluna) => e[coluna])) }
      const local = atual.get(id)
      if (!local) {
        inserir.run(...COLUNAS_MISSAO.map((coluna) => recebida[coluna]))
        entrarEventos()
        marcar(id, 'novas')
        continue
      }
      const historiaLocal = new Set(idsDosEventos.all(id).map((linha) => linha.id))
      const historiaRecebida = new Set(seus.map((e) => e.id))
      const corpoLocal = corpoDe(local.corpo)
      const corpoRecebido = corpoDe(recebida.corpo)
      const mesmaHistoria = historiaLocal.size === historiaRecebida.size && contem(historiaLocal, historiaRecebida)
      if (!mesmaHistoria && contem(historiaRecebida, historiaLocal)) {
        // A recebida é sucessora. Cerco: geração menor nunca entra; terminal só volta a ativo com geração maior.
        const geracaoLocal = geracaoDe(corpoLocal) ?? 1
        const geracaoRecebida = geracaoDe(corpoRecebido) ?? 1
        const reabreSemGeracao = FECHADOS.has(local.estado) && !FECHADOS.has(recebida.estado) && geracaoRecebida <= geracaoLocal
        if (geracaoRecebida < geracaoLocal || reabreSemGeracao) { marcar(id, 'recusadas'); continue }
        // A outra casa registrou a divergência com ESTA casa e o dono ainda não decidiu: a versão de lá não passa por
        // cima da daqui. O conflito vem espelhado (mesmo ID, do ponto de vista daqui); decidir em qualquer das duas
        // casas resolve nas duas (o ID resolvido não volta na união).
        const resolvidosAqui = new Set(listaDe(corpoLocal.resolvedConflicts).map((item) => item.id))
        const sobreEstaCasa = listaDe(corpoRecebido.conflicts).filter((item) => item.kind === 'entre-casas' && item.machine === maquina && !resolvidosAqui.has(item.id))
        if (sobreEstaCasa.length > 0) {
          const soNoPacote = [...historiaRecebida].filter((e) => !historiaLocal.has(e)).sort()
          const espelhos = sobreEstaCasa.map((item) => ({ ...conflitoEntreCasas(id, local, recebida, soNoPacote, origem), id: item.id }))
          trocar(local, unirListas({ ...corpoLocal, conflicts: unirPorChave(listaDe(corpoLocal.conflicts), espelhos, 'id') }, corpoRecebido))
          entrarEventos()
          marcar(id, 'conflitos')
          continue
        }
        const corpo = unirListas(corpoRecebido, corpoLocal)
        avancar.run(recebida.objetivo, recebida.estado, recebida.prioridade, JSON.stringify(corpo), recebida.fechada_em, recebida.atualizado_em, recebida.apagado_em, id, local.versao)
        entrarEventos()
        marcar(id, 'avancadas')
        continue
      }
      if (mesmaHistoria || contem(historiaLocal, historiaRecebida)) {
        const corpo = unirListas(corpoLocal, corpoRecebido)
        const mudou = !mesmoValor(corpo, corpoLocal)
        if (mudou) trocar(local, corpo)
        marcar(id, mesmaHistoria ? (mudou ? 'mescladas' : 'iguais') : 'superadas')
        continue
      }
      // Divergência offline: conflito explícito, nada local muda; os eventos recebidos entram (vistos uma vez).
      const soNoPacote = [...historiaRecebida].filter((e) => !historiaLocal.has(e)).sort()
      const conflito = conflitoEntreCasas(id, local, recebida, soNoPacote, origem)
      const corpo = unirListas(corpoLocal, corpoRecebido)
      if (!listaDe(corpo.conflicts).some((item) => item.id === conflito.id)) corpo.conflicts = ultimos([...listaDe(corpo.conflicts), conflito])
      trocar(local, corpo)
      entrarEventos()
      marcar(id, 'conflitos')
    }
    if (recibo) {
      db.prepare('INSERT INTO _importacoes (id, tipo, fonte, fonte_sha256, contagens, origem_maquina, feita_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(uuidv7(), 'missoes-entre-casas', String(recibo.fonte ?? ''), String(recibo.fonteSha256 ?? ''), JSON.stringify({ ...contagens, origem: origem.maquina ?? null }), maquina, agora)
    }
  })
  return { contagens, porMissao }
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
    // EN5.5c (K24): a decisão do dono de manter (reconciliarMissao 'manter') tira a missão desta lista.
    else if (limite !== null && !vivos.has(l.id) && l.criado_em < limite && !objeto(missao.payload.keptBy)) candidatas.push({ id: l.id, motivo: MOTIVO_FORA_DO_CICLO, desde })
  }
  return candidatas
}

/**
 * EN5.5c (K24, K1): o consumidor das listas que a 5.5b grava sem leitor. Só LÊ. Para cada missão ativa que
 * pede o dono, o que se sabe (ID, objetivo, estado, versão para a versão-base, geração, lease, projeto,
 * último movimento) e o que falta para decidir. Listas:
 * - candidatas: as de listarCandidatasAEncerramento (K1/K9), com o motivo;
 * - conflitos: os conflitos explícitos gravados na linha (K8), com os campos divergentes;
 * - vinculos: sessões vinculadas além da dona (K4);
 * - pausadas e esperas: o motivo da pausa; a dependência ou decisão e a data de reavaliação (só informa);
 * - incertas: lease de sessão sem sinal há mais de 30 dias (dormente) e linhas com conflito não resolvido.
 * Terminais só entram em `conflitos`, e só com conflito entre casas pendente (marca 'terminal-com-conflito').
 */
export function listarParaReconciliacao(db, { idsVivos = [], maisAntiga = null, agora = agoraIso() } = {}) {
  const linhas = db.prepare(`SELECT id, objetivo, estado, corpo, criado_em, atualizado_em, versao FROM missoes WHERE ${SQL_ATIVAS} ORDER BY id`).all()
  const sabido = (l, corpo) => ({
    id: l.id,
    objetivo: l.objetivo,
    estado: l.estado,
    versao: l.versao,
    geracao: geracaoDe(corpo),
    lease: textoOuNull(corpo.lease?.sessionId),
    projeto: textoOuNull(corpo.projectId),
    ultimoMovimento: marcoDeMovimento({ payload: corpo, updatedAt: l.atualizado_em })
  })
  const porId = new Map(linhas.map((l) => [l.id, { l, corpo: corpoDe(l.corpo) }]))
  const FALTA_CANDIDATA = {
    [MOTIVO_PARADA]: ['movimento-recente-da-missao', 'decisao-do-dono-encerrar-ou-manter'],
    [MOTIVO_FORA_DO_CICLO]: ['sessao-viva-que-carregue-a-missao', 'decisao-do-dono-encerrar-ou-manter']
  }
  const candidatas = listarCandidatasAEncerramento(db, { idsVivos, maisAntiga, agora }).map((c) => {
    const { l, corpo } = porId.get(c.id)
    return { ...sabido(l, corpo), motivo: c.motivo, desde: c.desde, falta: FALTA_CANDIDATA[c.motivo] }
  })
  const conflitos = []
  const vinculos = []
  const pausadas = []
  const esperas = []
  const incertas = []
  for (const { l, corpo } of porId.values()) {
    const base = sabido(l, corpo)
    const lista = listaDe(corpo.conflicts)
    if (lista.length > 0) {
      conflitos.push({ ...base, conflitos: lista, falta: ['decisao-do-dono-sobre-os-campos-divergentes'] })
      incertas.push({ ...base, motivo: 'conflito-nao-resolvido', falta: ['qual-versao-dos-campos-vale'] })
    }
    const outras = listaDe(corpo.linkedSessions).filter((item) => item.sessionId !== base.lease)
    if (outras.length > 0) vinculos.push({ ...base, sessoesVinculadas: outras, falta: [] })
    if (pausada(corpo)) pausadas.push({ ...base, pausa: corpo.pause, falta: ['retomada-explicita-do-dono'] })
    if (emEspera(corpo)) esperas.push({ ...base, espera: corpo.waiting, falta: [corpo.waiting.kind === 'decisao' ? 'decisao-pendente' : 'dependencia-pendente'] })
    if (base.lease !== null && dormente({ payload: corpo, updatedAt: l.atualizado_em }, agora)) {
      incertas.push({ ...base, motivo: 'lease-sem-sinal', falta: ['sinal-da-sessao-dona-do-lease', 'decisao-do-dono-liberar-lease-ou-encerrar'] })
    }
  }
  // EN5.5d (K20 com K10): a missão terminal com conflito entre casas pendente também chega ao dono, marcada
  // 'terminal-com-conflito': resolverConflitoEntreCasas recusa terminal, então ela exige a reabertura autorizada
  // (reabrirMissaoComAutoridade) antes da resolução. Terminal sem conflito entre casas não entra.
  const terminais = db.prepare(`SELECT id, objetivo, estado, corpo, criado_em, atualizado_em, versao FROM missoes
    WHERE apagado_em IS NULL AND estado IN (${[...FECHADOS].map((estado) => `'${estado}'`).join(', ')}) AND instr(corpo, '"entre-casas"') > 0 ORDER BY id`).all()
  for (const l of terminais) {
    const corpo = corpoDe(l.corpo)
    const lista = listaDe(corpo.conflicts)
    if (!lista.some((item) => item.kind === 'entre-casas')) continue
    conflitos.push({
      ...sabido(l, corpo),
      conflitos: lista,
      marca: 'terminal-com-conflito',
      exigeReabrir: true,
      falta: ['reabertura-autorizada-antes-de-resolver', 'decisao-do-dono-sobre-os-campos-divergentes']
    })
  }
  return { candidatas, conflitos, vinculos, pausadas, esperas, incertas }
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
  // EN5.4 (04·M20): memória do dump que falta aqui reprova a verificação. Antes o ok olhava só missões e
  // achados e dava verde com memória faltando. A verificação só lê: nada é reimportado.
  const ok = Object.values(tabelas).every((t) => t.faltando === 0 && t.atrasadas === 0) && memoriasSoNoPostgres === 0
  return { ok, tabelas, memoriasSoNoPostgres }
}
