// EN5.5 (NM06, NM60, L4) · Missão com ID estável, projeto, geração e lease. Antes, a missão durável era
// uma só por sessão (`mission-<uuid da sessão>`): a sessão que mudava o cwd de Alfa para Beta zerava o
// estado vivo de Alfa e a sincronização seguinte reescrevia a mesma linha do omni.db com o objetivo de
// Beta, e a missão de Alfa sumia do SQLite. Regra aplicada aqui, em funções puras (o ciclo e a
// sincronização só as chamam):
// - a missão viva da sessão tem `missionId`, `generation` (inteiro >= 1) e `lease` ({ sessionId,
//   acquiredAt }); a sessão legada, sem missionId, fica com o id de hoje (`mission-<uuid>`) e a geração 1,
//   para não duplicar a linha que o banco já tem;
// - trocar de projeto conhecido ESTACIONA o estado vivo do anterior em `parkedProjects[projeto]`, sem
//   lease; voltar a um projeto estacionado é RETOMADA (mesmo ID, geração + 1, lease novo); projeto novo
//   ganha `mission-<uuid>-<sha256(projeto) 12 hex>`, determinístico e estável, com geração 1;
// - a troca de cwd nunca conclui nem cancela missão: a estacionada vai ao banco com o estado que tinha
//   (em andamento ou bloqueada);
// - estado terminal não regride (contratos/fundacao/estados.json, invariante terminal): missão concluída
//   ou cancelada no banco não volta a ativa por uma gravação mais nova.
import { createHash } from 'node:crypto'

import { TERMINAIS, estadoCanonico } from './fundacao/estados.mjs'

// EN5.5: o estacionamento mora no arquivo do ciclo, lido no caminho quente de todo turno. Passou do
// limite, o estacionado há mais tempo perde os campos pesados (objetivo, passo, próxima ação, prazo,
// pendências) e fica só com a identidade. Sair do estacionamento não encerra a missão no banco: ela segue
// ativa lá, e a sincronização nunca encerra missão (K9).
// EN5.5 (revisão da Trama, B): a identidade (ID, geração, estado, início) de TODO projeto já visitado fica
// no estacionamento, sem limite (é pequena); os campos pesados só saem depois que o banco confirma a
// missão gravada (`guardar`), e voltam do banco na retomada (`recuperar`). Assim a volta a um projeto
// descartado retoma o mesmo ID (inclusive o legado) com a geração seguinte, sem depender da varredura.
export const LIMITE_PROJETOS_ESTACIONADOS = 8

// EN5.5 (K1, K9): missão sem movimento há mais que isto, contado do relógio de quem pergunta, é dormente.
// Dormente não entra sozinha no turno e vira candidata a encerramento com motivo; nunca é encerrada por
// data.
export const DIAS_PARA_DORMENTE = 30
const MS_POR_DIA = 86_400_000

const CAMPOS_VIVOS = ['objective', 'currentStep', 'nextAction', 'dueAt', 'scheduledAt', 'openTasks']
const ESTADOS_ATIVOS = new Set(['open', 'in-progress', 'blocked'])

const sha256 = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const objeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor)

function instante(valor) {
  if (valor instanceof Date) return valor.getTime()
  if (typeof valor === 'number') return valor
  return typeof valor === 'string' ? Date.parse(valor) : Number.NaN
}

// EN5.5 (K1): o último movimento da missão da loja (payload.lastMovementAt) ou da sessão local
// (lastMovementAt); sem ele, a última gravação (updatedAt).
export function marcoDeMovimento(item) {
  const candidatos = [item?.payload?.lastMovementAt, item?.lastMovementAt, item?.updatedAt]
  return candidatos.find((valor) => typeof valor === 'string' && Number.isFinite(Date.parse(valor))) ?? null
}

/**
 * EN5.5 (K1): função pura. Dormente = sem movimento há MAIS de DIAS_PARA_DORMENTE dias em relação a
 * `agora` (ms, Date ou ISO). Sem data de movimento legível a missão é incerta e conta como dormente:
 * incerta também não entra sozinha. Relógio ilegível não decide nada (false).
 */
export function dormente(item, agora) {
  const referencia = instante(agora)
  if (!Number.isFinite(referencia)) return false
  const marco = marcoDeMovimento(item)
  if (marco === null) return true
  return referencia - Date.parse(marco) > DIAS_PARA_DORMENTE * MS_POR_DIA
}

export function idDaMissaoLegada(sessionId) {
  return `mission-${String(sessionId).replace(/^session-/, '')}`
}

export function idDaMissaoDoProjeto(sessionId, projectId) {
  return `${idDaMissaoLegada(sessionId)}-${sha256(projectId).slice(0, 12)}`
}

function geracaoValida(valor) {
  return Number.isSafeInteger(valor) && valor >= 1
}

function leaseValido(valor) {
  return objeto(valor) && typeof valor.sessionId === 'string' && typeof valor.acquiredAt === 'string'
}

// Identidade da missão viva da sessão. A sessão legada (gravada antes da EN5.5) ganha o id de hoje, a
// geração 1 e o lease desde o início da sessão: é a mesma missão que o banco já guarda.
export function identidadeDaMissaoViva(session) {
  return {
    missionId: typeof session?.missionId === 'string' && session.missionId ? session.missionId : idDaMissaoLegada(session.id),
    generation: geracaoValida(session?.generation) ? session.generation : 1,
    lease: leaseValido(session?.lease) ? session.lease : { sessionId: session.id, acquiredAt: session.startedAt },
    startedAt: typeof session?.missionStartedAt === 'string' ? session.missionStartedAt : session.startedAt
  }
}

function completarIdentidade(session) {
  const identidade = identidadeDaMissaoViva(session)
  session.missionId = identidade.missionId
  session.generation = identidade.generation
  session.lease = identidade.lease
  session.missionStartedAt = identidade.startedAt
}

function estacionamento(session) {
  return objeto(session.parkedProjects) ? session.parkedProjects : {}
}

// EN5.5 (B): identidade sem os campos pesados. Fica no estacionamento sem limite.
function identidadeLeve(item) {
  return {
    leve: true,
    missionId: item.missionId,
    generation: geracaoValida(item.generation) ? item.generation : 1,
    state: item.state ?? null,
    startedAt: typeof item.startedAt === 'string' ? item.startedAt : null,
    parkedAt: item.parkedAt
  }
}

// EN5.5 (B): até o limite, o estacionado fica inteiro; além dele, perde os campos pesados só depois que
// `guardar` (o banco) confirma a missão gravada. Banco fora do ar: fica inteiro, passando do limite, porque
// perder o objetivo e as pendências é pior que um arquivo um pouco maior. Estacionado sem objetivo não tem
// missão na loja nem nada a perder: vira identidade direto.
function podarEstacionamento(session, estacionados, guardar) {
  const ordem = Object.entries(estacionados)
    .sort(([, a], [, b]) => String(b.parkedAt).localeCompare(String(a.parkedAt)))
  let inteiros = 0
  return Object.fromEntries(ordem.map(([projectId, item]) => {
    if (!objeto(item) || item.leve === true) return [projectId, item]
    inteiros += 1
    if (inteiros <= LIMITE_PROJETOS_ESTACIONADOS) return [projectId, item]
    const missao = missaoEstacionada(session, projectId, item)
    let guardada = false
    try {
      guardada = missao === null || guardar(missao) === true
    } catch {
      guardada = false
    }
    return [projectId, guardada ? identidadeLeve(item) : item]
  }))
}

const ativa = (linha) => objeto(linha) && typeof linha.id === 'string' && ESTADOS_ATIVOS.has(linha.state)

function lerDoBanco(recuperar, pedido) {
  try {
    return recuperar(pedido) ?? null
  } catch {
    return null
  }
}

function camposDaLinha(linha) {
  const corpo = objeto(linha?.payload) ? linha.payload : {}
  return {
    objective: typeof linha?.objective === 'string' ? linha.objective : null,
    currentStep: corpo.currentStep ?? null,
    nextAction: corpo.nextAction ?? null,
    dueAt: corpo.dueAt ?? null,
    scheduledAt: corpo.scheduledAt ?? null,
    openTasks: Array.isArray(corpo.openTasks) ? [...corpo.openTasks] : []
  }
}

// EN5.5 (B): volta a projeto que não está inteiro no estacionamento. Com a identidade leve, o ID e a
// geração vêm dela (o legado `mission-<uuid>` continua o mesmo) e os campos vêm da linha ativa do banco
// com esse ID. Sem identidade (sessão gravada antes desta regra, cujo estacionamento já foi podado), a
// sessão procura no banco a missão ativa DELA para o projeto (payload.sessionId e payload.projectId).
// Nada no banco e nada leve: projeto novo, como antes.
function retomadaForaDoEstacionamento(session, projectId, leve, recuperar) {
  const linha = lerDoBanco(recuperar, { missionId: leve?.missionId ?? null, sessionId: session.id, projectId })
  const valida = ativa(linha) && (leve ? linha.id === leve.missionId : linha.payload?.sessionId === session.id && linha.payload?.projectId === projectId)
  if (!valida && !leve) return null
  return {
    missionId: leve?.missionId ?? linha.id,
    generation: Math.max(geracaoValida(leve?.generation) ? leve.generation : 1, geracaoValida(linha?.payload?.generation) && valida ? linha.payload.generation : 1),
    ...(valida ? camposDaLinha(linha) : {}),
    startedAt: typeof leve?.startedAt === 'string' ? leve.startedAt : (valida ? linha.createdAt : null)
  }
}

/**
 * Aplica ao registro da sessão (mutável, dentro da trava do ciclo) o projeto resolvido do evento.
 * Devolve { acao, estacionado, missionId, generation }:
 * - 'mantida': sem projeto resolvido ou mesmo projeto (só completa a identidade legada);
 * - 'ganhou-projeto': sessão sem projeto ganha o primeiro, com estado vivo e missão de antes;
 * - 'nova': projeto sem estacionamento nem missão da sessão no banco; o anterior foi estacionado e os
 *   campos vivos zerados;
 * - 'retomada': projeto estacionado (inteiro, leve ou só no banco) volta com o mesmo ID e a geração
 *   seguinte.
 * EN5.5 (B): `recuperar({ missionId, sessionId, projectId })` lê a missão ativa no banco (por ID, ou pela
 * sessão e pelo projeto) e `guardar(missao)` grava a estacionada antes de ela perder os campos pesados.
 * Os dois são injetados pelo ciclo; aqui a regra continua pura.
 */
export function trocarProjetoDaSessao(session, projectId, at, { recuperar = () => null, guardar = () => false } = {}) {
  completarIdentidade(session)
  if (!projectId || session.projectId === projectId) return { acao: 'mantida', estacionado: null, missionId: session.missionId, generation: session.generation }
  if (!session.projectId) {
    session.projectId = projectId
    return { acao: 'ganhou-projeto', estacionado: null, missionId: session.missionId, generation: session.generation }
  }
  const anterior = session.projectId
  const estacionados = { ...estacionamento(session) }
  estacionados[anterior] = {
    missionId: session.missionId,
    generation: session.generation,
    ...Object.fromEntries(CAMPOS_VIVOS.map((campo) => [campo, campo === 'openTasks' ? [...(session.openTasks ?? [])] : (session[campo] ?? null)])),
    state: session.state,
    startedAt: session.missionStartedAt,
    parkedAt: at
  }
  const guardado = objeto(estacionados[projectId]) ? estacionados[projectId] : null
  delete estacionados[projectId]
  const retomada = guardado && guardado.leve !== true
    ? guardado
    : retomadaForaDoEstacionamento(session, projectId, guardado, recuperar)
  if (retomada) {
    for (const campo of CAMPOS_VIVOS) session[campo] = campo === 'openTasks' ? [...(retomada.openTasks ?? [])] : (retomada[campo] ?? null)
    session.missionId = retomada.missionId
    session.generation = (geracaoValida(retomada.generation) ? retomada.generation : 1) + 1
    session.missionStartedAt = typeof retomada.startedAt === 'string' ? retomada.startedAt : at
  } else {
    Object.assign(session, { objective: null, currentStep: null, nextAction: null, dueAt: null, scheduledAt: null, openTasks: [] })
    session.missionId = idDaMissaoDoProjeto(session.id, projectId)
    session.generation = 1
    session.missionStartedAt = at
  }
  session.lease = { sessionId: session.id, acquiredAt: at }
  session.projectId = projectId
  session.parkedProjects = podarEstacionamento(session, estacionados, guardar)
  return { acao: retomada ? 'retomada' : 'nova', estacionado: anterior, missionId: session.missionId, generation: session.generation }
}

// EN5.5 (C, K1 "retomável por pedido explícito"): o prompt do dono cita o ID exato de uma missão
// (`mission-...`, token inteiro, nunca nome nem palavra parecida). Só o token exato conta.
const RE_CITACAO_DE_MISSAO = /(?<![A-Za-z0-9-])mission-[A-Za-z0-9-]{1,160}(?![A-Za-z0-9-])/gu
const LIMITE_CITACOES = 3

export function citacoesDeMissao(texto) {
  if (typeof texto !== 'string' || !texto) return []
  return [...new Set(texto.match(RE_CITACAO_DE_MISSAO) ?? [])].slice(0, LIMITE_CITACOES)
}

/**
 * EN5.5 (C): sessão sem missão própria no projeto do turno (objetivo vazio) adota a missão ativa citada
 * pelo ID, se ela for do MESMO projeto (C4: missão de outro projeto citada não é adotada). Adotar é
 * retomar: mesmo ID, geração + 1, lease da sessão que adota, campos restaurados da linha do banco. A
 * sessão que já tem objetivo não troca de missão por citação (não perde o próprio trabalho).
 * A sessão antiga perde o lease: a loja recusa gravação com geração menor que a gravada
 * (loja-operacao.mjs) e o turno dela deixa de pôr a missão em foco (contexto.mjs).
 * Devolve { missionId, generation } ou null.
 */
export function adotarMissaoCitada(session, citacoes, projectId, at, { recuperar = () => null } = {}) {
  if (!projectId || session.projectId !== projectId || session.objective || !Array.isArray(citacoes)) return null
  for (const id of citacoes) {
    if (typeof id !== 'string' || id === session.missionId) continue
    const linha = lerDoBanco(recuperar, { missionId: id, sessionId: null, projectId })
    if (!ativa(linha) || linha.id !== id || linha.payload?.projectId !== projectId) continue
    Object.assign(session, camposDaLinha(linha))
    session.missionId = id
    session.generation = (geracaoValida(linha.payload?.generation) ? linha.payload.generation : 1) + 1
    session.lease = { sessionId: session.id, acquiredAt: at }
    session.missionStartedAt = typeof linha.createdAt === 'string' ? linha.createdAt : at
    return { missionId: id, generation: session.generation }
  }
  return null
}

// Uma estacionada inteira, pronta para a loja (ou null sem objetivo).
function missaoEstacionada(session, projectId, item) {
  if (!objeto(item) || typeof item.objective !== 'string' || !item.objective || typeof item.missionId !== 'string') return null
  return {
    id: item.missionId,
    objective: item.objective,
    state: item.state === 'waiting-user' ? 'blocked' : 'in-progress',
    priority: 70,
    payload: {
      sessionId: session.id,
      projectId,
      currentStep: item.currentStep ?? null,
      openTasks: Array.isArray(item.openTasks) ? item.openTasks : [],
      nextAction: item.nextAction ?? null,
      dueAt: item.dueAt ?? null,
      scheduledAt: item.scheduledAt ?? null,
      lastMovementAt: item.parkedAt,
      generation: geracaoValida(item.generation) ? item.generation : 1,
      lease: null,
      parkedAt: item.parkedAt
    },
    createdAt: typeof item.startedAt === 'string' ? item.startedAt : item.parkedAt,
    updatedAt: item.parkedAt,
    closedAt: null
  }
}

/**
 * Missões estacionadas da sessão, prontas para a loja: cada uma com o próprio ID, o projeto do
 * estacionamento, lease null e o estado que tinha (aguardando o dono vira bloqueada; o resto, em
 * andamento). Nunca concluída ou cancelada pela troca de cwd. O updatedAt é o do estacionamento, então a
 * varredura seguinte não reescreve a linha. A identidade leve (B) não vai: a linha dela já está no banco.
 */
export function missoesEstacionadas(session) {
  return Object.entries(estacionamento(session))
    .map(([projectId, item]) => missaoEstacionada(session, projectId, item))
    .filter((missao) => missao !== null)
}

export function idsEstacionados(session) {
  return Object.values(estacionamento(session)).map((item) => item?.missionId).filter((id) => typeof id === 'string' && id)
}

const TERMINAL = new Set(TERMINAIS)

// Estado da loja (open, in-progress, blocked, completed, cancelled) lido pelo mapa canônico do contrato
// de estados (legado.missao). Terminal no banco e estado novo diferente (ativo ou outro terminal): a
// gravação é recusada. Reabrir é trabalho novo, com ID ou geração nova, nunca uma gravação mais recente.
export function regrideTerminal(estadoAtual, estadoNovo) {
  const atual = estadoCanonico('missao', estadoAtual)
  return TERMINAL.has(atual) && estadoCanonico('missao', estadoNovo) !== atual
}
