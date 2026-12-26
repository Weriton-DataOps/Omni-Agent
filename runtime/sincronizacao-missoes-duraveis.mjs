import { comBancoDaCasa } from './casa/banco.mjs'
import { encerrarMissoesPodadas, gravarMissoes } from './casa/loja-operacao.mjs'
import { lerCicloOperacional } from './ciclo-operacional.mjs'
import { identidadeDaMissaoViva, idsEstacionados, missoesEstacionadas } from './missao-projeto.mjs'

function state(value) { return value === 'closed' ? 'completed' : value === 'waiting-user' ? 'blocked' : 'in-progress' }

// EN5.5: o ID é o da missão viva da sessão (sessão legada: mission-<uuid>, o de sempre).
export function idDaMissao(session) { return identidadeDaMissaoViva(session).missionId }

export function missaoDaSessao(session) {
  const identidade = identidadeDaMissaoViva(session)
  return {
    id: identidade.missionId,
    objective: session.objective,
    state: state(session.state),
    priority: 70,
    // EN5.3 (C4): o projeto vai declarado no corpo; o escopo do turno usa o declarado antes do herdado.
    // EN5.5 (NM60): geração e lease vão no corpo; sessão encerrada solta o lease.
    payload: { sessionId: session.id, projectId: session.projectId ?? null, currentStep: session.currentStep, openTasks: session.openTasks, nextAction: session.nextAction ?? null, dueAt: session.dueAt ?? null, scheduledAt: session.scheduledAt ?? null, lastMovementAt: session.lastMovementAt ?? session.updatedAt, generation: identidade.generation, lease: session.state === 'closed' ? null : identidade.lease },
    createdAt: identidade.startedAt,
    updatedAt: session.updatedAt,
    closedAt: session.state === 'closed' ? session.updatedAt : null
  }
}

/**
 * O ciclo local (runs/operational-cycle.json) é o cache de trabalho; o omni.db guarda o histórico
 * das missões. A retenção local poda sessões por ordem de chegada; a missão de uma sessão podada
 * que ficou ativa no banco é encerrada aqui, para não virar fantasma no contexto.
 * EN5.5: grava a missão viva e cada estacionada com objetivo, cada uma com o próprio ID; as estacionadas
 * contam como vivas para a poda, então a troca de cwd nunca encerra missão.
 */
export async function sincronizarMissoesDuraveis(casa) {
  const cycle = await lerCicloOperacional(casa)
  const sessions = cycle.sessions ?? []
  const missoes = sessions.flatMap((session) => [...(session.objective ? [missaoDaSessao(session)] : []), ...missoesEstacionadas(session)])
  const inicios = sessions.map((session) => session.startedAt).filter((valor) => typeof valor === 'string').sort()
  const idsVivos = sessions.flatMap((session) => [idDaMissao(session), ...idsEstacionados(session)])
  return comBancoDaCasa(casa, 'omni', (db) => {
    const gravadas = gravarMissoes(db, missoes)
    const { encerradas } = encerrarMissoesPodadas(db, { idsVivos, maisAntiga: inicios[0] ?? null })
    return { result: 'synced', missions: missoes.length, ...gravadas, encerradas }
  })
}
