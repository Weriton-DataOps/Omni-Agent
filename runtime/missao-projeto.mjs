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
// limite, sai o estacionado há mais tempo. Sair do estacionamento não encerra a missão no banco: ela
// segue ativa lá, e a poda da sincronização só encerra missão criada antes da sessão viva mais antiga.
export const LIMITE_PROJETOS_ESTACIONADOS = 8

const CAMPOS_VIVOS = ['objective', 'currentStep', 'nextAction', 'dueAt', 'scheduledAt', 'openTasks']

const sha256 = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const objeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor)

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

function podarEstacionamento(estacionados) {
  const ordem = Object.entries(estacionados)
    .sort(([, a], [, b]) => String(b.parkedAt).localeCompare(String(a.parkedAt)))
  return Object.fromEntries(ordem.slice(0, LIMITE_PROJETOS_ESTACIONADOS))
}

/**
 * Aplica ao registro da sessão (mutável, dentro da trava do ciclo) o projeto resolvido do evento.
 * Devolve { acao, estacionado, missionId, generation }:
 * - 'mantida': sem projeto resolvido ou mesmo projeto (só completa a identidade legada);
 * - 'ganhou-projeto': sessão sem projeto ganha o primeiro, com estado vivo e missão de antes;
 * - 'nova': projeto sem estacionamento; o anterior foi estacionado e os campos vivos zerados;
 * - 'retomada': projeto estacionado volta com o mesmo ID e a geração seguinte.
 */
export function trocarProjetoDaSessao(session, projectId, at) {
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
  const retomada = objeto(estacionados[projectId]) ? estacionados[projectId] : null
  delete estacionados[projectId]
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
  session.parkedProjects = podarEstacionamento(estacionados)
  return { acao: retomada ? 'retomada' : 'nova', estacionado: anterior, missionId: session.missionId, generation: session.generation }
}

/**
 * Missões estacionadas da sessão, prontas para a loja: cada uma com o próprio ID, o projeto do
 * estacionamento, lease null e o estado que tinha (aguardando o dono vira bloqueada; o resto, em
 * andamento). Nunca concluída ou cancelada pela troca de cwd. O updatedAt é o do estacionamento, então a
 * varredura seguinte não reescreve a linha.
 */
export function missoesEstacionadas(session) {
  return Object.entries(estacionamento(session))
    .filter(([, item]) => objeto(item) && typeof item.objective === 'string' && item.objective && typeof item.missionId === 'string')
    .map(([projectId, item]) => ({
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
    }))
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
