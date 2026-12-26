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

// EN5.5c (K16): o que falta quando a fonte não responde; o turno, a retomada e o reconciliador dizem isto,
// nunca inventam o estado nem apresentam o último visto como atual.
// Curtas: entram no aviso do turno, que cabe na cota de alta prioridade da rota fast.
export const FALTA_OMNI_DB = 'omni.db das missões'
export const FALTA_CICLO_LOCAL = 'ciclo local da sessão'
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

// EN5.5b: a aquisição do lease na fonte canônica (adquirirLeaseDaMissao, compare-and-set), injetada pelo
// ciclo. Exceção conta como banco fora.
function adquirirNoBanco(adquirir, pedido) {
  try {
    const resposta = adquirir(pedido)
    if (objeto(resposta) && resposta.ok === true && ativa(resposta.missao)) return { ok: true, missao: resposta.missao }
    return { ok: false, motivo: typeof resposta?.motivo === 'string' ? resposta.motivo : 'recusada' }
  } catch {
    return { ok: false, motivo: 'banco-fora' }
  }
}

const geracaoDaLinha = (linha) => (geracaoValida(linha?.payload?.generation) ? linha.payload.generation : 1)
const camposDoGuardado = (guardado) => Object.fromEntries(CAMPOS_VIVOS.map((campo) => [campo, campo === 'openTasks' ? [...(guardado.openTasks ?? [])] : (guardado[campo] ?? null)]))

// Campos locais da sessão para a loja registrar como conflito (só os que divergem da linha ficam lá).
const camposLocais = (fonte) => Object.fromEntries(CAMPOS_VIVOS.map((campo) => [campo, campo === 'openTasks' ? [...(Array.isArray(fonte?.openTasks) ? fonte.openTasks : [])] : (fonte?.[campo] ?? null)]))

function registrarConflitoLocal(conflito, { missionId, sessionId, generation, campos, at }) {
  try {
    conflito({ missionId, sessionId, generation, campos, at })
  } catch {
    // banco fora: o conflito não fica registrado, mas nada é gravado por cima da missão alheia
  }
}

/**
 * EN5.5 (B; rodada 3, a e b) e EN5.5b (escopo adicional da Trama): o que fazer na volta a um projeto. Sempre
 * confere o banco pelo ID e, antes de a sessão local assumir geração e lease, ADQUIRE o lease na fonte
 * canônica pelo mesmo compare-and-set da adoção (adquirirLeaseDaMissao). Antes, a volta subia a geração só
 * no ciclo local, com o lease ainda null no SQLite: outra sessão adotava na janela e o escritor antigo
 * gravava geração maior por cima. Agora:
 * - missão terminal no banco, ou tomada por outra sessão (geração maior ou lease vivo alheio): não retoma
 *   nem reabre; o projeto ganha missão nova, com ID que não colide; os campos locais divergentes de um
 *   estacionado inteiro viram conflito explícito na linha alheia (`perdida`);
 * - linha ativa, livre ou da própria sessão: adquire; com a posse gravada, retoma com a geração e o lease
 *   que o banco gravou (campos do estacionado inteiro, senão os da linha); recusa por lease vivo ou outro
 *   projeto: missão nova (como acima); linha mudou entre a leitura e a aquisição: lê e tenta de novo uma vez,
 *   depois fica pendente;
 * - sem linha no banco (a missão nunca chegou lá): ninguém pode tê-la adotado; retoma localmente com a
 *   geração seguinte e a primeira varredura a insere como dona;
 * - banco fora (na leitura ou na aquisição): PENDENTE. A sessão conserva a identidade e os campos do
 *   estacionado inteiro (nada se perde), mas não assume posse durável: a geração não sobe, a varredura não
 *   grava a missão viva (recoveryPending) e cada evento tenta adquirir de novo (recuperarPendente);
 * - nada estacionado: a missão ativa DELA para o projeto no banco (sessão gravada antes da identidade leve),
 *   pelo mesmo caminho de aquisição; senão missão nova.
 * Devolve a geração FINAL (a que a sessão passa a ter).
 */
function decidirRetomada(session, projectId, guardado, { recuperar, adquirir }, at) {
  const pendente = (linha) => ({
    tipo: 'pendente',
    missionId: guardado?.missionId ?? linha.id,
    generation: guardado ? (geracaoValida(guardado.generation) ? guardado.generation : 1) : geracaoDaLinha(linha),
    ...(guardado && guardado.leve !== true ? camposDoGuardado(guardado) : {}),
    startedAt: typeof guardado?.startedAt === 'string' ? guardado.startedAt : (linha?.createdAt ?? null)
  })
  let ultima = null
  for (let tentativa = 0; tentativa < 2; tentativa += 1) {
    const { ok, linha } = lerDoBanco(recuperar, { missionId: guardado?.missionId ?? null, sessionId: session.id, projectId })
    ultima = linha
    if (guardado) {
      if (!ok) return pendente(null)
      if (linha && (terminal(linha) || tomadaPorOutra(linha, session.id, guardado.generation))) return { tipo: 'nova', evitar: guardado.missionId, perdida: terminal(linha) ? null : linha }
      if (!linha) {
        return {
          tipo: 'retomar',
          missionId: guardado.missionId,
          generation: (geracaoValida(guardado.generation) ? guardado.generation : 1) + 1,
          ...(guardado.leve !== true ? camposDoGuardado(guardado) : {}),
          startedAt: typeof guardado.startedAt === 'string' ? guardado.startedAt : null
        }
      }
    } else if (!ok || !ativa(linha) || linha.payload?.sessionId !== session.id || linha.payload?.projectId !== projectId || tomadaPorOutra(linha, session.id, null)) {
      return { tipo: 'nova', evitar: null }
    }
    const adquirida = adquirirNoBanco(adquirir, { missionId: linha.id, projectId, sessionId: session.id, lido: linha, at })
    if (adquirida.ok) {
      const gravada = adquirida.missao
      const campos = guardado && guardado.leve !== true ? camposDoGuardado(guardado) : camposDaLinha(gravada)
      return {
        tipo: 'retomar',
        missionId: linha.id,
        generation: geracaoDaLinha(gravada),
        lease: leaseValido(gravada.payload?.lease) ? gravada.payload.lease : null,
        ...campos,
        startedAt: typeof guardado?.startedAt === 'string' ? guardado.startedAt : (gravada.createdAt ?? linha.createdAt)
      }
    }
    if (adquirida.motivo === 'banco-fora') return pendente(linha)
    if (adquirida.motivo === 'mudou-desde-a-leitura') continue
    return { tipo: 'nova', evitar: linha.id, perdida: linha }
  }
  // Duas corridas seguidas entre a leitura e a aquisição: não assume nada; a próxima leitura decide.
  return pendente(ultima)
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
 * EN5.5b: `adquirir(pedido)` adquire o lease no omni.db (compare-and-set) antes de a sessão retomar uma
 * missão que já está no banco; `conflito(pedido)` registra na linha alheia os campos locais divergentes
 * quando a missão foi tomada por outra sessão.
 */
export function trocarProjetoDaSessao(session, projectId, at, { recuperar = () => ({ ok: true, linha: null }), guardar = () => false, adquirir = () => ({ ok: false, motivo: 'banco-fora' }), conflito = () => undefined } = {}) {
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
  // EN5.5b: a pendência com a cópia do estacionado inteiro (copia) tem campos válidos e estaciona inteira.
  estacionados[anterior] = session.recoveryPending?.missionId === session.missionId && session.recoveryPending.copia !== true ? identidadeLeve(estacionada) : estacionada
  delete session.recoveryPending
  const guardado = objeto(estacionados[projectId]) ? estacionados[projectId] : null
  delete estacionados[projectId]
  const decisao = decidirRetomada(session, projectId, guardado, { recuperar, adquirir }, at)
  delete session.objectiveReason
  if (decisao.tipo === 'retomar' || decisao.tipo === 'pendente') {
    Object.assign(session, camposVazios())
    for (const campo of CAMPOS_VIVOS) if (decisao[campo] !== undefined) session[campo] = campo === 'openTasks' ? [...(decisao.openTasks ?? [])] : decisao[campo]
    session.missionId = decisao.missionId
    // EN5.5b: a geração é a que o banco gravou na aquisição (ou a seguinte, sem linha); pendente não sobe.
    session.generation = geracaoValida(decisao.generation) ? decisao.generation : 1
    session.missionStartedAt = typeof decisao.startedAt === 'string' ? decisao.startedAt : at
    if (decisao.tipo === 'pendente') session.recoveryPending = { missionId: decisao.missionId, since: at, ...(decisao.objective !== undefined ? { copia: true } : {}) }
  } else {
    if (decisao.perdida && guardado && guardado.leve !== true) {
      registrarConflitoLocal(conflito, { missionId: guardado.missionId, sessionId: session.id, generation: guardado.generation, campos: camposLocais(guardado), at })
    }
    if (decisao.perdida) marcarPerdida(session, decisao.perdida, at)
    Object.assign(session, camposVazios())
    const id = idDaMissaoDoProjeto(session.id, projectId)
    session.missionId = decisao.evitar ? `${id}-${sha256(`${decisao.evitar}|${at}`).slice(0, 8)}` : id
    session.generation = 1
    session.missionStartedAt = at
  }
  session.lease = decisao.lease ?? { sessionId: session.id, acquiredAt: at }
  session.projectId = projectId
  session.parkedProjects = podarEstacionamento(session, estacionados, guardar)
  const acao = decisao.tipo === 'retomar' ? 'retomada' : decisao.tipo
  return { acao, estacionado: anterior, missionId: session.missionId, generation: session.generation }
}

// EN5.5b (perda do lease): a sessão guarda, explícito, que perdeu a missão e para quem (as últimas 10).
const LIMITE_MISSOES_PERDIDAS = 10
// EN5.5c (K7): pausada pelo dono não tem detentor; fica `paused: true` e o reconciliador (K24) a mostra assim.
const pausadaNaLinha = (linha) => objeto(linha?.payload?.pause)
function marcarPerdida(session, linha, at) {
  const anteriores = Array.isArray(session.lostMissions) ? session.lostMissions.filter(objeto) : []
  const pausadaPeloDono = pausadaNaLinha(linha)
  const detentor = pausadaPeloDono ? null : (linha?.payload?.lease?.sessionId ?? linha?.payload?.sessionId ?? null)
  session.lostMissions = [...anteriores, { missionId: linha.id, generation: geracaoDaLinha(linha), holder: typeof detentor === 'string' ? detentor : null, at, ...(pausadaPeloDono ? { paused: true } : {}) }].slice(-LIMITE_MISSOES_PERDIDAS)
}

// Missão nova com ID próprio para a sessão que perdeu a anterior: determinística pela missão perdida e pela
// geração dela (reprocessar o mesmo evento não cria duas), sem campos (explicitamente sem objetivo até um
// pedido de trabalho do dono) e com geração 1.
function abrirMissaoPropria(session, perdida, at, { limpar = true } = {}) {
  const base = session.projectId ? idDaMissaoDoProjeto(session.id, session.projectId) : idDaMissaoLegada(session.id)
  if (limpar) Object.assign(session, camposVazios())
  delete session.objectiveReason
  session.missionId = `${base}-${sha256(`${perdida.missionId}|${perdida.generation}`).slice(0, 8)}`
  session.generation = 1
  session.lease = { sessionId: session.id, acquiredAt: at }
  session.missionStartedAt = at
}

/**
 * EN5.5 (rodada 3, b) e EN5.5b: nova leitura da recuperação pendente (o ciclo chama a cada evento da sessão
 * enquanto ela existir). Banco fora, ou linha que mudou entre a leitura e a aquisição: continua pendente.
 * Linha ativa, livre ou da sessão: ADQUIRE o lease no banco (compare-and-set) e só então os campos voltam (o
 * que a sessão já preencheu no meio fica; pendências somadas), com a geração e o lease que o banco gravou.
 * Terminal, tomada por outra sessão ou lease vivo alheio: missão nova, sem reabrir nada; os campos locais
 * divergentes viram conflito explícito na linha alheia. Sem linha: ninguém pode tê-la adotado; a sessão
 * assume localmente com a geração seguinte. Devolve o resultado ou null.
 */
export function recuperarPendente(session, at, { recuperar = () => ({ ok: false }), adquirir = () => ({ ok: false, motivo: 'banco-fora' }), conflito = () => undefined } = {}) {
  const pendente = session?.recoveryPending
  if (!objeto(pendente) || pendente.missionId !== session.missionId) {
    if (session && 'recoveryPending' in session) delete session.recoveryPending
    return null
  }
  const { ok, linha } = lerDoBanco(recuperar, { missionId: pendente.missionId, sessionId: session.id, projectId: session.projectId })
  if (!ok) return { resultado: 'pendente' }
  // Pendente de identidade leve: os campos da sessão são só o que ela preencheu durante a pendência (trabalho
  // dela) e seguem com a missão nova. Pendente com a cópia do estacionado inteiro (`copia`): os campos são da
  // missão alheia; os divergentes viram conflito na linha e a missão nova começa vazia.
  const perder = (alheia) => {
    delete session.recoveryPending
    if (!terminal(alheia)) marcarPerdida(session, alheia, at)
    if (pendente.copia === true && !terminal(alheia)) {
      registrarConflitoLocal(conflito, { missionId: pendente.missionId, sessionId: session.id, generation: session.generation, campos: camposLocais(session), at })
    }
    abrirMissaoPropria(session, { missionId: pendente.missionId, generation: geracaoDaLinha(alheia) }, at, { limpar: pendente.copia === true })
    return { resultado: 'nova' }
  }
  if (linha && (terminal(linha) || tomadaPorOutra(linha, session.id, session.generation))) return perder(linha)
  if (!ativa(linha)) {
    delete session.recoveryPending
    session.generation = (geracaoValida(session.generation) ? session.generation : 1) + 1
    session.lease = { sessionId: session.id, acquiredAt: at }
    return { resultado: 'sem-linha' }
  }
  const adquirida = adquirirNoBanco(adquirir, { missionId: linha.id, projectId: session.projectId, sessionId: session.id, lido: linha, at })
  if (!adquirida.ok) {
    if (adquirida.motivo === 'banco-fora' || adquirida.motivo === 'mudou-desde-a-leitura') return { resultado: 'pendente' }
    return perder(linha)
  }
  delete session.recoveryPending
  const gravada = adquirida.missao
  const doBanco = camposDaLinha(gravada)
  for (const campo of CAMPOS_VIVOS) {
    if (campo === 'openTasks') session.openTasks = [...new Set([...doBanco.openTasks, ...(Array.isArray(session.openTasks) ? session.openTasks : [])])]
    else if (session[campo] === null || session[campo] === undefined) session[campo] = doBanco[campo]
  }
  session.generation = geracaoDaLinha(gravada)
  if (leaseValido(gravada.payload?.lease)) session.lease = gravada.payload.lease
  return { resultado: 'recuperada' }
}

/**
 * EN5.5b (item 7, perda do lease): no início de cada pedido do dono, a sessão com missão gravável confere a
 * posse na fonte canônica pelo ID. Outra sessão a adotou (geração maior ou lease vivo alheio): a sessão
 * deixa de gravar e de executar sobre ela; os campos locais divergentes (o que ela ainda não tinha
 * sincronizado) viram conflito explícito na linha alheia, a perda fica registrada (lostMissions) e ela abre
 * missão nova com ID próprio, sem campos (explicitamente sem missão até um pedido de trabalho). Banco fora:
 * nada muda (a loja recusa a gravação alheia de qualquer jeito). Terminal fica com a regra da rodada 3 (b).
 * Devolve { resultado: 'perdida', missionId, novaMissionId } ou null.
 */
// EN5.5c (K7): a missão pausada pelo dono também sai da sessão no pedido seguinte: ela deixa de gravar e de
// executar sobre a pausada (o que não tinha sincronizado vira conflito na linha) e abre missão própria.
export function conferirPosse(session, at, { recuperar = () => ({ ok: false }), conflito = () => undefined } = {}) {
  if (!session?.objective || session.recoveryPending || typeof session.missionId !== 'string') return null
  const { ok, linha } = lerDoBanco(recuperar, { missionId: session.missionId, sessionId: session.id, projectId: session.projectId ?? null })
  if (!ok || !linha || linha.id !== session.missionId || terminal(linha)) return null
  if (!tomadaPorOutra(linha, session.id, session.generation) && !pausadaNaLinha(linha)) return null
  const missionId = session.missionId
  registrarConflitoLocal(conflito, { missionId, sessionId: session.id, generation: session.generation, campos: camposLocais(session), at })
  marcarPerdida(session, linha, at)
  abrirMissaoPropria(session, { missionId, generation: geracaoDaLinha(linha) }, at)
  return { resultado: 'perdida', missionId, novaMissionId: session.missionId }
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
 * EN5.5b (K4): recusa por lease VIVO de outra sessão vira VÍNCULO (`vincular`, no omni.db): a sessão fica na
 * lista de sessões da missão, sem lease e sem escrita (vínculo não dá escrita), e guarda o ID em
 * linkedMissions. A missão segue com um só ID e uma só posse.
 */
const LIMITE_MISSOES_VINCULADAS = 10
export function adotarMissaoPedida(session, missionId, projectId, at, { recuperar = () => ({ ok: false }), adquirir = () => ({ ok: false }), vincular = () => ({ ok: false }) } = {}) {
  if (!projectId || session.projectId !== projectId || session.objective || typeof missionId !== 'string' || missionId === session.missionId) return null
  const { ok, linha } = lerDoBanco(recuperar, { missionId, sessionId: null, projectId })
  if (!ok || !ativa(linha) || linha.id !== missionId || linha.payload?.projectId !== projectId) return null
  // EN5.5c (K7): o comando de retomada do dono é a retomada explícita: só ele tira a pausa (a loja registra
  // quem, a sessão, e quando).
  const adquirida = adquirirNoBanco(adquirir, { missionId, projectId, sessionId: session.id, lido: linha, explicita: { responsavel: session.id }, at })
  if (!adquirida.ok) {
    if (adquirida.motivo === 'lease-vivo') {
      let vinculo = null
      try {
        vinculo = vincular({ missionId, projectId, sessionId: session.id, at })
      } catch {
        vinculo = null
      }
      if (vinculo?.ok === true) {
        const anteriores = Array.isArray(session.linkedMissions) ? session.linkedMissions.filter((id) => typeof id === 'string' && id !== missionId) : []
        session.linkedMissions = [...anteriores, missionId].slice(-LIMITE_MISSOES_VINCULADAS)
      }
    }
    return null
  }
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
