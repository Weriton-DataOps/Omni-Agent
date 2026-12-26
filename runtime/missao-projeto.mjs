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
const terminal = (linha) => objeto(linha) && TERMINAL.has(estadoCanonico('missao', linha.state))

// EN5.5 (rodada 3, b): o leitor do banco responde { ok: true, linha } (linha em qualquer estado, ou null
// quando não existe) ou { ok: false } quando o banco não respondeu. Exceção conta como banco fora.
function lerDoBanco(recuperar, pedido) {
  try {
    const resposta = recuperar(pedido)
    if (objeto(resposta) && resposta.ok === true) return { ok: true, linha: objeto(resposta.linha) ? resposta.linha : null }
  } catch {
    // banco fora: quem chama conserva o que tem
  }
  return { ok: false, linha: null }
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

// EN5.5 (rodada 3, a): outra sessão tomou a missão no banco (adoção): a geração gravada passou da que a
// sessão conhece, ou o lease é de outra sessão. A sessão não a retoma e não a sobrescreve.
function tomadaPorOutra(linha, sessionId, geracaoLocal) {
  const dono = linha?.payload?.lease?.sessionId
  const geracao = linha?.payload?.generation
  return (Number.isSafeInteger(geracao) && geracaoValida(geracaoLocal) && geracao > geracaoLocal) ||
    (typeof dono === 'string' && dono !== '' && dono !== sessionId)
}

/**
 * EN5.5 (B; rodada 3, a e b): o que fazer na volta a um projeto. Sempre confere o banco pelo ID:
 * - missão terminal no banco, ou tomada por outra sessão: não retoma nem reabre; o projeto ganha missão
 *   nova, com ID que não colide com o terminal/tomado;
 * - estacionado inteiro: retoma do estacionamento (banco fora não impede: os campos estão aqui, e a loja
 *   recusa a gravação se outra sessão tiver tomado a missão no meio);
 * - identidade leve: retoma com os campos da linha ativa; banco fora deixa a recuperação PENDENTE (ID e
 *   geração conservados, campos a ler de novo, nada gravado por cima);
 * - nada estacionado: a missão ativa DELA para o projeto no banco (sessão gravada antes da identidade
 *   leve), senão missão nova.
 */
function decidirRetomada(session, projectId, guardado, recuperar) {
  if (guardado) {
    const { ok, linha } = lerDoBanco(recuperar, { missionId: guardado.missionId, sessionId: session.id, projectId })
    if (ok && linha && (terminal(linha) || tomadaPorOutra(linha, session.id, guardado.generation))) return { tipo: 'nova', evitar: guardado.missionId }
    if (guardado.leve !== true) return { tipo: 'retomar', ...guardado }
    if (!ok) return { tipo: 'pendente', missionId: guardado.missionId, generation: guardado.generation, startedAt: guardado.startedAt }
    const valida = ativa(linha) && linha.id === guardado.missionId
    return {
      tipo: 'retomar',
      missionId: guardado.missionId,
      generation: Math.max(geracaoValida(guardado.generation) ? guardado.generation : 1, valida && geracaoValida(linha.payload?.generation) ? linha.payload.generation : 1),
      ...(valida ? camposDaLinha(linha) : {}),
      startedAt: typeof guardado.startedAt === 'string' ? guardado.startedAt : (valida ? linha.createdAt : null)
    }
  }
  const { ok, linha } = lerDoBanco(recuperar, { missionId: null, sessionId: session.id, projectId })
  if (!ok || !ativa(linha) || linha.payload?.sessionId !== session.id || linha.payload?.projectId !== projectId || tomadaPorOutra(linha, session.id, null)) return { tipo: 'nova', evitar: null }
  return { tipo: 'retomar', missionId: linha.id, generation: geracaoValida(linha.payload?.generation) ? linha.payload.generation : 1, ...camposDaLinha(linha), startedAt: linha.createdAt }
}

const camposVazios = () => ({ objective: null, currentStep: null, nextAction: null, dueAt: null, scheduledAt: null, openTasks: [] })

/**
 * Aplica ao registro da sessão (mutável, dentro da trava do ciclo) o projeto resolvido do evento.
 * Devolve { acao, estacionado, missionId, generation }:
 * - 'mantida': sem projeto resolvido ou mesmo projeto (só completa a identidade legada);
 * - 'ganhou-projeto': sessão sem projeto ganha o primeiro, com estado vivo e missão de antes;
 * - 'nova': projeto sem missão retomável; o anterior foi estacionado e os campos vivos zerados;
 * - 'retomada': projeto estacionado (inteiro, leve ou só no banco) volta com o mesmo ID e a geração
 *   seguinte;
 * - 'pendente': identidade leve com o banco fora; ID e geração seguinte, campos a recuperar
 *   (`recoveryPending`; ver recuperarPendente).
 * EN5.5 (B): `recuperar({ missionId, sessionId, projectId })` lê a missão no banco e `guardar(missao)` grava
 * a estacionada antes de ela perder os campos pesados. Os dois são injetados pelo ciclo; aqui a regra
 * continua pura.
 */
export function trocarProjetoDaSessao(session, projectId, at, { recuperar = () => ({ ok: true, linha: null }), guardar = () => false } = {}) {
  completarIdentidade(session)
  if (!projectId || session.projectId === projectId) return { acao: 'mantida', estacionado: null, missionId: session.missionId, generation: session.generation }
  if (!session.projectId) {
    session.projectId = projectId
    return { acao: 'ganhou-projeto', estacionado: null, missionId: session.missionId, generation: session.generation }
  }
  const anterior = session.projectId
  const estacionados = { ...estacionamento(session) }
  const estacionada = {
    missionId: session.missionId,
    generation: session.generation,
    ...Object.fromEntries(CAMPOS_VIVOS.map((campo) => [campo, campo === 'openTasks' ? [...(session.openTasks ?? [])] : (session[campo] ?? null)])),
    state: session.state,
    startedAt: session.missionStartedAt,
    parkedAt: at
  }
  // EN5.5 (rodada 3, b): com a recuperação pendente, os campos da sessão estão vazios e não representam a
  // missão; ela estaciona só com a identidade (a linha durável fica como está).
  estacionados[anterior] = session.recoveryPending?.missionId === session.missionId ? identidadeLeve(estacionada) : estacionada
  delete session.recoveryPending
  const guardado = objeto(estacionados[projectId]) ? estacionados[projectId] : null
  delete estacionados[projectId]
  const decisao = decidirRetomada(session, projectId, guardado, recuperar)
  if (decisao.tipo === 'retomar' || decisao.tipo === 'pendente') {
    Object.assign(session, camposVazios())
    for (const campo of CAMPOS_VIVOS) if (decisao[campo] !== undefined) session[campo] = campo === 'openTasks' ? [...(decisao.openTasks ?? [])] : decisao[campo]
    session.missionId = decisao.missionId
    session.generation = (geracaoValida(decisao.generation) ? decisao.generation : 1) + 1
    session.missionStartedAt = typeof decisao.startedAt === 'string' ? decisao.startedAt : at
    if (decisao.tipo === 'pendente') session.recoveryPending = { missionId: decisao.missionId, since: at }
  } else {
    Object.assign(session, camposVazios())
    const id = idDaMissaoDoProjeto(session.id, projectId)
    session.missionId = decisao.evitar ? `${id}-${sha256(`${decisao.evitar}|${at}`).slice(0, 8)}` : id
    session.generation = 1
    session.missionStartedAt = at
  }
  session.lease = { sessionId: session.id, acquiredAt: at }
  session.projectId = projectId
  session.parkedProjects = podarEstacionamento(session, estacionados, guardar)
  const acao = decisao.tipo === 'retomar' ? 'retomada' : decisao.tipo
  return { acao, estacionado: anterior, missionId: session.missionId, generation: session.generation }
}

/**
 * EN5.5 (rodada 3, b): nova leitura da recuperação pendente (o ciclo chama a cada evento da sessão enquanto
 * ela existir). Banco fora: continua pendente. Linha ativa e da sessão: os campos voltam (o que a sessão
 * já preencheu no meio fica; pendências somadas) e a pendência acaba. Terminal ou tomada por outra sessão:
 * missão nova, sem reabrir nada. Sem linha: não há o que recuperar. Devolve o resultado ou null.
 */
export function recuperarPendente(session, at, { recuperar = () => ({ ok: false }) } = {}) {
  const pendente = session?.recoveryPending
  if (!objeto(pendente) || pendente.missionId !== session.missionId) {
    if (session && 'recoveryPending' in session) delete session.recoveryPending
    return null
  }
  const { ok, linha } = lerDoBanco(recuperar, { missionId: pendente.missionId, sessionId: session.id, projectId: session.projectId })
  if (!ok) return { resultado: 'pendente' }
  delete session.recoveryPending
  if (linha && (terminal(linha) || tomadaPorOutra(linha, session.id, session.generation - 1))) {
    session.missionId = `${idDaMissaoDoProjeto(session.id, session.projectId)}-${sha256(`${pendente.missionId}|${at}`).slice(0, 8)}`
    session.generation = 1
    session.missionStartedAt = at
    return { resultado: 'nova' }
  }
  if (!ativa(linha)) return { resultado: 'sem-linha' }
  const doBanco = camposDaLinha(linha)
  for (const campo of CAMPOS_VIVOS) {
    if (campo === 'openTasks') session.openTasks = [...new Set([...doBanco.openTasks, ...(Array.isArray(session.openTasks) ? session.openTasks : [])])]
    else if (session[campo] === null || session[campo] === undefined) session[campo] = doBanco[campo]
  }
  if (geracaoValida(linha.payload?.generation) && linha.payload.generation >= session.generation) session.generation = linha.payload.generation + 1
  return { resultado: 'recuperada' }
}

// EN5.5 (C, K1 "retomável por pedido explícito"): o prompt do dono cita o ID exato de uma missão
// (`mission-...`, token inteiro, nunca nome nem palavra parecida). Só o token exato conta.
// EN5.5 (rodada 3, c): citar é CONSULTA (a missão do mesmo projeto entra no turno como contexto pedido,
// sem lease, sem geração, sem mudar a sessão). Transferir é só o comando estruturado: o pedido COMEÇA com
// o verbo de retomada seguido do ID exato (`retomar mission-...` ou `retome mission-...`), sem palavra
// antes. "não retome mission-X" ou a citação no meio do texto continuam consulta.
const RE_CITACAO_DE_MISSAO = /(?<![A-Za-z0-9-])mission-[A-Za-z0-9-]{1,160}(?![A-Za-z0-9-])/gu
const RE_COMANDO_RETOMADA = /^\s*(?:retomar|retome)\s+(mission-[A-Za-z0-9-]{1,160})(?![A-Za-z0-9-])/iu
const LIMITE_CITACOES = 3

export function citacoesDeMissao(texto) {
  if (typeof texto !== 'string' || !texto) return []
  return [...new Set(texto.match(RE_CITACAO_DE_MISSAO) ?? [])].slice(0, LIMITE_CITACOES)
}

export function comandoDeRetomada(texto) {
  if (typeof texto !== 'string' || !texto) return null
  return texto.match(RE_COMANDO_RETOMADA)?.[1] ?? null
}

/**
 * EN5.5 (C; rodada 3, a): sessão sem missão própria no projeto do turno (objetivo vazio) adota a missão
 * pedida pelo comando de retomada, se ela for do MESMO projeto (C4). O lease é adquirido ANTES na fonte
 * canônica (`adquirir`: transação no omni.db, compare-and-set na versão, na geração e no lease lidos; só
 * com lease livre). Só depois de o banco gravar, a sessão local muda: mesmo ID, a geração e o lease que o
 * banco gravou, campos da linha. Banco fora, recusa ou lease vivo: a sessão não adota e nada muda nela (a
 * citação segue como consulta no turno). A sessão que já tem objetivo não troca de missão.
 * Devolve { missionId, generation } ou null.
 */
export function adotarMissaoPedida(session, missionId, projectId, at, { recuperar = () => ({ ok: false }), adquirir = () => ({ ok: false }) } = {}) {
  if (!projectId || session.projectId !== projectId || session.objective || typeof missionId !== 'string' || missionId === session.missionId) return null
  const { ok, linha } = lerDoBanco(recuperar, { missionId, sessionId: null, projectId })
  if (!ok || !ativa(linha) || linha.id !== missionId || linha.payload?.projectId !== projectId) return null
  let adquirida = null
  try {
    adquirida = adquirir({ missionId, projectId, sessionId: session.id, lido: linha, at })
  } catch {
    adquirida = null
  }
  if (adquirida?.ok !== true || !ativa(adquirida.missao)) return null
  const gravada = adquirida.missao
  Object.assign(session, camposDaLinha(gravada))
  session.missionId = missionId
  session.generation = gravada.payload.generation
  session.lease = gravada.payload.lease
  session.missionStartedAt = typeof gravada.createdAt === 'string' ? gravada.createdAt : at
  return { missionId, generation: session.generation }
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
