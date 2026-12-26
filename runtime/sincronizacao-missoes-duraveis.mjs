import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { comBancoDaCasa } from './casa/banco.mjs'
import { gravarMissoes, listarCandidatasAEncerramento } from './casa/loja-operacao.mjs'
import { lerCicloOperacional } from './ciclo-operacional.mjs'
import { identidadeDaMissaoViva, idsEstacionados, missoesEstacionadas } from './missao-projeto.mjs'

// EN5.5 (K5): fechar a sessão não conclui a missão. Antes, 'closed' virava 'completed' com closedAt: a
// missão "concluía" só porque a janela fechou. Agora a missão segue no estado de antes do fechamento
// (stateBeforeClose, guardado pelo ciclo na primeira vez que a sessão fecha): aguardando o dono vira
// bloqueada; o resto, em andamento. Sessão legada já fechada sem esse campo: não há como saber se
// aguardava o dono, e em andamento é o estado ativo neutro (o mesmo que a missão estacionada usa), então
// ela vai como em andamento.
function state(session) {
  const vivo = session.state === 'closed' ? session.stateBeforeClose : session.state
  return vivo === 'waiting-user' ? 'blocked' : 'in-progress'
}

// EN5.5: o ID é o da missão viva da sessão (sessão legada: mission-<uuid>, o de sempre).
export function idDaMissao(session) { return identidadeDaMissaoViva(session).missionId }

export function missaoDaSessao(session) {
  const identidade = identidadeDaMissaoViva(session)
  return {
    id: identidade.missionId,
    objective: session.objective,
    state: state(session),
    priority: 70,
    // EN5.3 (C4): o projeto vai declarado no corpo; o escopo do turno usa o declarado antes do herdado.
    // EN5.5 (NM60): geração e lease vão no corpo; sessão encerrada solta o lease (K5: e não fecha a missão).
    // EN5.5b (K22): o motivo da última troca de objetivo vai junto; a loja guarda a versão anterior com ele.
    payload: { sessionId: session.id, projectId: session.projectId ?? null, currentStep: session.currentStep, openTasks: session.openTasks, nextAction: session.nextAction ?? null, dueAt: session.dueAt ?? null, scheduledAt: session.scheduledAt ?? null, lastMovementAt: session.lastMovementAt ?? session.updatedAt, generation: identidade.generation, lease: session.state === 'closed' ? null : identidade.lease, ...(typeof session.objectiveReason === 'string' ? { objectiveReason: session.objectiveReason } : {}) },
    createdAt: identidade.startedAt,
    updatedAt: session.updatedAt,
    closedAt: null
  }
}

// EN5.5 (C): duas sessões com o mesmo ID (a nova adotou a missão citada) mandam só a de geração maior;
// empate, a gravação mais nova. A da sessão que perdeu o lease nem chega à loja.
function umaPorId(missoes) {
  const porId = new Map()
  for (const missao of missoes) {
    const atual = porId.get(missao.id)
    const geracao = missao.payload?.generation ?? 1
    const geracaoAtual = atual?.payload?.generation ?? 1
    if (!atual || geracao > geracaoAtual || (geracao === geracaoAtual && String(missao.updatedAt) > String(atual.updatedAt))) porId.set(missao.id, missao)
  }
  return [...porId.values()]
}

// EN5.5 (K9): a lista de candidatas a encerramento existe fora do retorno, em runs/, trocada inteira por
// rename (quem lê vê a anterior ou a nova, nunca meia).
export function caminhoDasCandidatas(casa) {
  return join(casa, 'runs', 'mission-closure-candidates.json')
}

async function gravarCandidatas(casa, candidatas, agora) {
  const caminho = caminhoDasCandidatas(casa)
  const temporario = `${caminho}.${process.pid}.${randomUUID()}.novo`
  await mkdir(join(casa, 'runs'), { recursive: true })
  try {
    await writeFile(temporario, `${JSON.stringify({ schemaVersion: 1, generatedAt: agora, total: candidatas.length, candidatas }, null, 2)}\n`, 'utf8')
    await rename(temporario, caminho)
  } catch (erro) {
    await rm(temporario, { force: true }).catch(() => undefined)
    throw erro
  }
}

/**
 * O ciclo local (runs/operational-cycle.json) é o cache de trabalho; o omni.db guarda o histórico
 * das missões. EN5.5: grava a missão viva e cada estacionada com objetivo, cada uma com o próprio ID.
 * EN5.5 (K9): a sincronização não encerra nada. A missão de sessão que a retenção local podou, ou parada
 * há mais de 30 dias, vira candidata a encerramento com motivo (contagem em `candidatas`, lista em
 * runs/mission-closure-candidates.json); a missão segue ativa no banco até o dono decidir.
 */
export async function sincronizarMissoesDuraveis(casa, { agora = new Date().toISOString() } = {}) {
  const cycle = await lerCicloOperacional(casa)
  const sessions = cycle.sessions ?? []
  // EN5.5 (rodada 3, b): sessão com a recuperação pendente não grava a missão viva: os campos dela ainda não
  // voltaram do banco e a gravação apagaria a linha durável.
  const missoes = umaPorId(sessions.flatMap((session) => [...(session.objective && !session.recoveryPending ? [missaoDaSessao(session)] : []), ...missoesEstacionadas(session)]))
  const inicios = sessions.map((session) => session.startedAt).filter((valor) => typeof valor === 'string').sort()
  const idsVivos = sessions.flatMap((session) => [idDaMissao(session), ...idsEstacionados(session)])
  const { gravadas, candidatas } = comBancoDaCasa(casa, 'omni', (db) => ({
    gravadas: gravarMissoes(db, missoes),
    candidatas: listarCandidatasAEncerramento(db, { idsVivos, maisAntiga: inicios[0] ?? null, agora })
  }))
  await gravarCandidatas(casa, candidatas, agora)
  // EN5.5b (K8): gravadas.conflitos conta as escritas recusadas por posse que viraram conflito explícito.
  return { result: 'synced', missions: missoes.length, ...gravadas, candidatas: candidatas.length }
}
