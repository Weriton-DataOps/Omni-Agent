// EN5.5c · Ciclo de vida das missões duráveis (bloco 05: K6, K7, K15, K16, K24; portão G5, AC32).
// Aqui moram os dois consumidores que faltavam ao ciclo de vida, fora do caminho quente do hook:
// - K6, retomada depois de desligamento, reinício ou compactação: um processo novo (ou um contexto novo
//   sobre o mesmo omni.db) traz SÓ a missão do projeto e da sessão, o checkpoint dela e a decisão vigente
//   pelo ID (o comando do dono no registro de autoridade, nunca o texto). A decisão é evidência, nunca
//   concessão: antes do primeiro efeito a autoridade é consultada de novo nos três momentos; a consulta do
//   turno antigo (despacho ou decisão herdada) é recusada sem efeito; a revogação entre o desligamento e a
//   retomada nega o efeito.
// - K24, reconciliação manual: o dono vê o que se sabe e o que falta (candidatas a encerramento do K1,
//   conflitos, sessões vinculadas, missões perdidas, pausas, esperas e incertas) e a decisão dele vira
//   transição com responsável, motivo e versão-base (loja-operacao.mjs). Nada encerra por data ou silêncio.
// K16 vale aqui também: fonte que não responde aparece em `faltando` e o estado fica 'incerto'; a lista que
// dependia dela vem null (desconhecida), nunca vazia nem inventada.
import { createHash } from 'node:crypto'

import {
  ORIGEM_INDETERMINADA, executarEfeitoComAutoridade, lerRegistroAutoridade, maquinaAtual, origemDoDono, reciboDeAutoridade
} from './autoridade-efeito.mjs'
import { comBancoDaCasa, registrarDegradacao } from './casa/banco.mjs'
import {
  lerMissao,
  listarParaReconciliacao,
  pausarMissao,
  pulsarMissao,
  reabrirMissao,
  reconciliarMissao,
  registrarEspera,
  resolverConflitoEntreCasas,
  resolverEspera,
  retomarMissaoPausada
} from './casa/loja-operacao.mjs'
import { lerCicloOperacionalSemGravar } from './ciclo-operacional.mjs'
import { FALTA_CICLO_LOCAL, FALTA_OMNI_DB, identidadeDaMissaoViva } from './missao-projeto.mjs'
import { lerPersistenciaContexto } from './persistencia-contexto.mjs'

export const FALTA_CHECKPOINTS = 'persistência estruturada: checkpoints da sessão'
export const FALTA_REGISTRO_AUTORIDADE = 'registro de autoridade: decisão vigente da missão'

const sha256 = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const objeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor)
const texto = (valor) => (typeof valor === 'string' && valor ? valor : null)
const TERMINAIS = new Set(['completed', 'cancelled'])

async function lerCicloLocal(casa, faltando) {
  try {
    return (await lerCicloOperacionalSemGravar(casa)).store
  } catch (erro) {
    registrarDegradacao(casa, 'missoes.ciclo-de-vida.ciclo-local', erro)
    faltando.push(FALTA_CICLO_LOCAL)
    return null
  }
}

// A missão da sessão para o projeto pedido: a viva (projeto igual, sem projeto pedido ou sessão sem projeto)
// ou a estacionada daquele projeto. Nunca a de outra sessão nem a mais recente do projeto.
function focoDaSessao(sessao, projectId) {
  if (!sessao) return null
  if (projectId === null || !sessao.projectId || sessao.projectId === projectId) {
    const { missionId, generation } = identidadeDaMissaoViva(sessao)
    return { missionId, generation, viva: true }
  }
  const estacionada = sessao.parkedProjects?.[projectId]
  if (!texto(estacionada?.missionId)) return null
  return { missionId: estacionada.missionId, generation: Number.isSafeInteger(estacionada.generation) ? estacionada.generation : 1, viva: false }
}

function revogado(registro, comando) {
  return (registro.revogacoes ?? []).some((revogacao) => revogacao.alvo?.tipo === 'comando' && revogacao.alvo.id === comando.id && revogacao.alvo.geracao === comando.geracao)
}

/**
 * K6: retomada depois de desligamento, reinício ou compactação, por um processo novo sobre o mesmo omni.db.
 * Só lê. Devolve { estado: 'confirmado' | 'incerto', faltando, retomadaEm, sessao, missao, checkpoint,
 * decisao, decisoesRevogadas, autoridade }. `missao` é a da própria sessão no projeto (linha do omni.db; sem
 * linha, a cópia local com fonte 'ciclo-local'); terminal, tomada por outra sessão ou de outro projeto não
 * vem (motivo em `missaoAusente`). Pausada vem marcada (`pausada`), sem retomar. `decisao` é o comando do
 * dono vigente para a missão (ID e geração), só referência; `autoridade` lembra que o efeito reconsulta.
 */
export async function retomarAposReinicio(casa, { sessionId, projectId = null } = {}) {
  if (!texto(sessionId)) return { estado: 'incerto', faltando: ['sessao: o ID da sessão a retomar'], missao: null, checkpoint: null, decisao: null, decisoesRevogadas: [] }
  const retomadaEm = new Date().toISOString()
  const faltando = []
  const projeto = texto(projectId)
  const ciclo = await lerCicloLocal(casa, faltando)
  const sessoes = Array.isArray(ciclo?.sessions) ? ciclo.sessions : []
  const sessao = sessoes.find((item) => item?.sessionFingerprint === sha256(sessionId)) ?? null
  const foco = focoDaSessao(sessao, projeto)
  let missao = null
  let missaoAusente = sessao ? null : (ciclo ? 'sessao-desconhecida' : null)
  if (foco) {
    try {
      const linha = comBancoDaCasa(casa, 'omni', (db) => lerMissao(db, { missionId: foco.missionId }))
      if (!linha) {
        missao = foco.viva && texto(sessao.objective)
          ? { id: foco.missionId, generation: foco.generation, objective: sessao.objective, state: sessao.state, currentStep: sessao.currentStep ?? null, version: null, fonte: 'ciclo-local', pausada: null, espera: null }
          : null
        if (!missao) missaoAusente = 'sem-missao-com-objetivo'
      } else if (TERMINAIS.has(linha.state)) {
        missaoAusente = 'terminal'
      } else if (projeto !== null && linha.payload?.projectId !== projeto) {
        missaoAusente = 'outro-projeto'
      } else if (texto(linha.payload?.lease?.sessionId) && linha.payload.lease.sessionId !== sessao.id) {
        missaoAusente = 'tomada-por-outra-sessao'
      } else if (Number.isSafeInteger(linha.payload?.generation) && linha.payload.generation > foco.generation) {
        missaoAusente = 'tomada-por-outra-sessao'
      } else {
        missao = {
          id: linha.id,
          generation: Number.isSafeInteger(linha.payload?.generation) ? linha.payload.generation : foco.generation,
          objective: linha.objective,
          state: linha.state,
          currentStep: linha.payload?.currentStep ?? null,
          version: linha.version,
          fonte: 'omni.db',
          pausada: objeto(linha.payload?.pause) ? linha.payload.pause : null,
          espera: objeto(linha.payload?.waiting) ? linha.payload.waiting : null
        }
      }
    } catch (erro) {
      registrarDegradacao(casa, 'missoes.retomada', erro)
      faltando.push(FALTA_OMNI_DB)
    }
  }
  let checkpoint = null
  try {
    const store = await lerPersistenciaContexto(casa)
    const daSessao = store.checkpoints
      .filter((item) => item.sessionFingerprint === sha256(sessionId) && (projeto === null || item.projectId === projeto))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .at(-1)
    if (daSessao) checkpoint = { id: daSessao.id, createdAt: daSessao.createdAt, objective: daSessao.task.objective, summary: daSessao.state.summary, decisions: [...daSessao.state.decisions], openTasks: [...daSessao.state.openTasks] }
  } catch (erro) {
    registrarDegradacao(casa, 'missoes.retomada-checkpoint', erro)
    faltando.push(FALTA_CHECKPOINTS)
  }
  let decisao = null
  const decisoesRevogadas = []
  if (missao) {
    try {
      const registro = await lerRegistroAutoridade(casa)
      const daMissao = registro.comandos.filter((comando) => comando.missao?.id === missao.id && comando.missao?.geracao === missao.generation)
      for (const comando of daMissao.filter((item) => revogado(registro, item))) decisoesRevogadas.push({ id: comando.id, geracao: comando.geracao })
      const vigente = daMissao.filter((item) => !revogado(registro, item)).sort((a, b) => String(a.registradoEm).localeCompare(String(b.registradoEm))).at(-1)
      if (vigente) decisao = { id: vigente.id, geracao: vigente.geracao, missao: { id: vigente.missao.id, geracao: vigente.missao.geracao } }
    } catch (erro) {
      registrarDegradacao(casa, 'missoes.retomada-autoridade', erro)
      faltando.push(FALTA_REGISTRO_AUTORIDADE)
    }
  }
  return {
    estado: faltando.length > 0 ? 'incerto' : 'confirmado',
    faltando,
    retomadaEm,
    sessao: sessao ? { id: sessao.id, projectId: sessao.projectId ?? null } : null,
    missao,
    ...(missaoAusente ? { missaoAusente } : {}),
    checkpoint,
    decisao,
    decisoesRevogadas,
    autoridade: 'reconsultar-antes-do-primeiro-efeito'
  }
}

const recusado = (motivo) => ({ estado: 'recusado', motivo, efeitoExecutado: false, resultado: null, readback: null, consultas: { despacho: null, antesDoEfeito: null, recibo: null } })

/**
 * K6: o primeiro efeito depois da retomada. A autoridade nunca é herdada do turno antigo: `despacho` ou
 * `decisaoHerdada` (a consulta ou a decisão de antes do desligamento) recusam sem efeito; retomada incerta,
 * sem missão, pausada ou pedido de outra missão também. Senão o efeito passa pelo avaliador único nos três
 * momentos (executarEfeitoComAutoridade, sem consulta de fora), pela missão e geração retomadas: a revogação
 * gravada entre o desligamento e a retomada nega antes do efeito.
 */
export async function executarEfeitoNaRetomada(casa, retomada, { pedido, efeito, readback, despacho = null, decisaoHerdada = null } = {}) {
  if (despacho !== null || decisaoHerdada !== null) return recusado('autoridade-herdada-do-turno-antigo')
  if (!objeto(retomada) || retomada.estado !== 'confirmado') return recusado('retomada-incerta')
  if (!objeto(retomada.missao)) return recusado('sem-missao-retomada')
  if (objeto(retomada.missao.pausada)) return recusado('missao-pausada')
  const geracao = { tipo: 'missao', id: retomada.missao.id, geracao: retomada.missao.generation }
  const declarada = objeto(pedido) ? pedido.geracao : null
  if (declarada != null && (declarada.tipo !== 'missao' || declarada.id !== geracao.id || declarada.geracao !== geracao.geracao)) return recusado('outra-missao')
  const execucao = await executarEfeitoComAutoridade(casa, { pedido: { ...(objeto(pedido) ? pedido : {}), geracao }, efeito, readback })
  return { ...execucao, retomada: { missionId: geracao.id, generation: geracao.geracao, retomadaEm: retomada.retomadaEm } }
}

/**
 * K24 (com K1, K4, K8, K16): a leitura do reconciliador, só leitura. Junta o omni.db (candidatas, conflitos,
 * vínculos, pausas, esperas e incertas da loja) e o ciclo local (missões perdidas por sessão, recuperações
 * pendentes). Fonte fora: entra em `faltando`, o estado é 'incerto' e as listas dela vêm null.
 */
export async function lerReconciliacao(casa, { agora = new Date().toISOString() } = {}) {
  const faltando = []
  const ciclo = await lerCicloLocal(casa, faltando)
  const sessoes = Array.isArray(ciclo?.sessions) ? ciclo.sessions : []
  const idsVivos = sessoes.flatMap((sessao) => [identidadeDaMissaoViva(sessao).missionId, ...Object.values(objeto(sessao.parkedProjects) ? sessao.parkedProjects : {}).map((item) => item?.missionId).filter(texto)])
  const maisAntiga = sessoes.map((sessao) => sessao.startedAt).filter(texto).sort()[0] ?? null
  let banco = null
  try {
    // Ciclo local fora: sem a lista de vivas, a regra fora-do-ciclo não lista ninguém (não prova poda).
    banco = comBancoDaCasa(casa, 'omni', (db) => listarParaReconciliacao(db, { idsVivos: ciclo ? idsVivos : [], maisAntiga, agora }))
  } catch (erro) {
    registrarDegradacao(casa, 'missoes.reconciliacao', erro)
    faltando.push(FALTA_OMNI_DB)
  }
  const perdidas = ciclo ? sessoes.flatMap((sessao) => (Array.isArray(sessao.lostMissions) ? sessao.lostMissions : []).filter(objeto).map((item) => ({
    sessao: sessao.id,
    missionId: item.missionId,
    geracao: item.generation ?? null,
    detentor: item.holder ?? null,
    pausada: item.paused === true,
    em: item.at ?? null,
    falta: item.paused === true ? ['retomada-explicita-do-dono'] : ['confirmacao-de-quem-ficou-com-a-missao']
  }))) : null
  const pendentes = ciclo ? sessoes.filter((sessao) => objeto(sessao.recoveryPending)).map((sessao) => ({
    sessao: sessao.id,
    missionId: sessao.recoveryPending.missionId,
    desde: sessao.recoveryPending.since ?? null,
    motivo: 'recuperacao-pendente',
    falta: ['leitura-do-omni.db-para-recuperar-a-missao']
  })) : null
  const vinculadasNaSessao = ciclo ? sessoes.filter((sessao) => Array.isArray(sessao.linkedMissions) && sessao.linkedMissions.length > 0)
    .map((sessao) => ({ sessao: sessao.id, missoes: [...sessao.linkedMissions] })) : null
  return {
    estado: faltando.length > 0 ? 'incerto' : 'confirmado',
    faltando,
    geradoEm: agora,
    candidatas: banco?.candidatas ?? null,
    conflitos: banco?.conflitos ?? null,
    vinculos: banco?.vinculos ?? null,
    pausadas: banco?.pausadas ?? null,
    esperas: banco?.esperas ?? null,
    incertas: banco && pendentes ? [...banco.incertas, ...pendentes] : (banco?.incertas ?? pendentes ?? null),
    perdidas,
    recuperacoesPendentes: pendentes,
    vinculadasNaSessao
  }
}

const TRANSICOES = Object.freeze({
  reconciliar: reconciliarMissao,
  pausar: pausarMissao,
  retomar: retomarMissaoPausada,
  esperar: registrarEspera,
  'resolver-espera': resolverEspera,
  pulsar: pulsarMissao,
  // EN5.5d (K20): a resolução explícita do conflito entre casas, pelo dono.
  'resolver-entre-casas': resolverConflitoEntreCasas
})

/**
 * As transições do dono pela CLI (e por quem mais chamar): abre o omni.db da casa e entrega à loja, que valida
 * responsável, motivo e versão-base. Banco fora: recusa com o que falta, sem escrever em outro lugar.
 */
export function transicionarMissao(casa, tipo, entrada = {}) {
  const transicao = TRANSICOES[tipo]
  if (!transicao) return { ok: false, motivo: 'transicao-desconhecida', transicoes: Object.keys(TRANSICOES) }
  try {
    return comBancoDaCasa(casa, 'omni', (db) => transicao(db, entrada))
  } catch (erro) {
    registrarDegradacao(casa, `missoes.transicao.${tipo}`, erro)
    return { ok: false, motivo: 'fonte-indisponivel', faltando: [FALTA_OMNI_DB] }
  }
}

// EN5.5d (K10): reabrir uma missão é efeito B1 sobre as missões desta casa, autorizado pelo comando do dono para
// a missão na geração terminal (o que reabre). Origem no contrato de estados: o portão (o avaliador único).
export const OPERACAO_REABRIR_MISSAO = 'missao.reabrir'
export const RECURSO_DAS_MISSOES = 'omni:missoes'
export const ORIGEM_DA_REABERTURA = 'portao'

/**
 * EN5.5d (K10; AC32, AC09): o pedido explícito de reabrir passa pelo avaliador único nos três momentos
 * (executarEfeitoComAutoridade): sem autoridade (sem comando do dono para a missão na geração terminal, origem
 * indeterminada, revogada, fora da janela) é recusado e nada muda. Com ela, a loja grava a transição 'reopened'
 * com geração nova, motivo, responsável e, como autorização, o ID da consulta que permitiu imediatamente antes.
 * A versão-base é conferida antes de consultar (mudou desde a leitura: recusa sem consulta) e de novo na transação.
 */
export async function reabrirMissaoComAutoridade(casa, { missionId, versaoBase, responsavel, motivo, origem, concessaoCitada = null, maquina = maquinaAtual(), at } = {}) {
  let linha
  try {
    linha = comBancoDaCasa(casa, 'omni', (db) => lerMissao(db, { missionId }))
  } catch (erro) {
    registrarDegradacao(casa, 'missoes.reabrir', erro)
    return { ok: false, motivo: 'fonte-indisponivel', faltando: [FALTA_OMNI_DB] }
  }
  if (!linha) return { ok: false, motivo: 'inexistente' }
  if (linha.version !== versaoBase) return { ok: false, motivo: 'conflito-de-versao', versaoBase, versaoAtual: linha.version }
  if (!TERMINAIS.has(linha.state)) return { ok: false, motivo: 'reabertura-so-de-terminal', estado: linha.state }
  const geracao = Number.isSafeInteger(linha.payload?.generation) && linha.payload.generation >= 1 ? linha.payload.generation : 1
  const pedido = {
    efeito: { classe: 'B1', operacao: OPERACAO_REABRIR_MISSAO, fronteiras: [] },
    alvo: { recurso: RECURSO_DAS_MISSOES, ambiente: 'casa', maquina },
    origem,
    geracao: { tipo: 'missao', id: missionId, geracao },
    ...(concessaoCitada ? { concessaoCitada } : {})
  }
  const execucao = await executarEfeitoComAutoridade(casa, {
    pedido,
    at,
    efeito: ({ consulta }) => comBancoDaCasa(casa, 'omni', (db) => reabrirMissao(db, {
      missionId, responsavel, motivo, versaoBase, origem: ORIGEM_DA_REABERTURA, autorizacao: consulta.consultaId, at
    })),
    readback: () => comBancoDaCasa(casa, 'omni', (db) => lerMissao(db, { missionId }))
  })
  const autoridade = reciboDeAutoridade(execucao)
  if (!execucao.efeitoExecutado) return { ok: false, motivo: 'sem-autoridade', negadoPor: execucao.motivo, autoridade }
  return { ...execucao.resultado, autoridade, estadoDoEfeito: execucao.estado }
}

/**
 * EN5.5d (K10): a reabertura pedida pela linha de comando (missao-reabrir). Quem roda a CLI não prova de onde
 * veio: a origem é a do comando do dono citado (--comando), lida do registro de autoridade pelo canal em que foi
 * registrado, nunca a que o pedido diz de si. Sem comando citado, com o citado inexistente ou com o registro
 * ilegível, a origem é indeterminada. Em todos os casos o pedido vai ao avaliador único pela
 * reabrirMissaoComAutoridade, que julga só o comando citado: é ele quem recusa ou permite.
 */
export async function reabrirMissaoPeloComandoCitado(casa, { missionId, versaoBase, responsavel, motivo, comando = null, geracaoDoComando = null, maquina = maquinaAtual(), at } = {}) {
  let citado = null
  if (texto(comando)) {
    try {
      const { comandos } = await lerRegistroAutoridade(casa)
      citado = comandos.filter((item) => item.id === comando && (geracaoDoComando === null || item.geracao === geracaoDoComando))
        .sort((x, y) => y.geracao - x.geracao)[0] ?? null
    } catch (erro) {
      registrarDegradacao(casa, 'missoes.reabrir.registro-de-autoridade', erro)
      citado = null
    }
  }
  const origem = citado ? origemDoDono(citado.canal) : { ...ORIGEM_INDETERMINADA }
  const concessaoCitada = citado ? { id: citado.id, geracao: citado.geracao } : null
  return reabrirMissaoComAutoridade(casa, { missionId, versaoBase, responsavel, motivo, origem, concessaoCitada, maquina, at })
}
