// EN5.3 · Escopo do turno (AC30; C1 e C4 do 03; RV4). Função pura: das sessões vivas e das missões,
// o turno recebe só o que é da própria sessão ou do projeto do turno resolvido pelo registro. Item sem
// projeto conhecido não entra por recência; projeto do turno desconhecido ou ambíguo deixa só a própria
// sessão. Hoje build-turn-context.ts (:509-511) pega a sessão viva mais recente de QUALQUER projeto.
import { sha256 } from './privacidade.mjs'

/**
 * { sessoes, missoes } do ciclo/banco; { sessaoAtual (id cru do host), projetoAtual (ID do registro ou
 * null) } → { sessoes, missoes, excluidas: [{ tipo, id, motivo }] }. A missão herda o projeto da sessão
 * a que pertence (payload.sessionId) ou declara o próprio (payload.projectId).
 */
export function escoparContinuidadeDoTurno({ sessoes = [], missoes = [] } = {}, { sessaoAtual = null, projetoAtual = null } = {}) {
  const digitalDaSessao = typeof sessaoAtual === 'string' && sessaoAtual ? sha256(sessaoAtual) : null
  const projeto = typeof projetoAtual === 'string' && projetoAtual ? projetoAtual : null
  const excluidas = []
  const decidir = (tipo, item, projetoDoItem, daSessao) => {
    if (daSessao) return true
    if (projeto && projetoDoItem === projeto) return true
    excluidas.push({ tipo, id: item?.id ?? null, motivo: projetoDoItem ? 'outro-projeto' : 'projeto-desconhecido' })
    return false
  }
  const porId = new Map()
  const sessoesDoTurno = []
  for (const sessao of sessoes) {
    const projetoDaSessao = typeof sessao?.projectId === 'string' && sessao.projectId ? sessao.projectId : null
    porId.set(sessao?.id, { projeto: projetoDaSessao, daSessao: digitalDaSessao !== null && sessao?.sessionFingerprint === digitalDaSessao })
    if (decidir('sessao', sessao, projetoDaSessao, porId.get(sessao?.id).daSessao)) sessoesDoTurno.push(sessao)
  }
  const missoesDoTurno = []
  for (const missao of missoes) {
    const dona = porId.get(missao?.payload?.sessionId)
    const declarado = typeof missao?.payload?.projectId === 'string' && missao.payload.projectId ? missao.payload.projectId : null
    if (decidir('missao', missao, declarado ?? dona?.projeto ?? null, Boolean(dona?.daSessao))) missoesDoTurno.push(missao)
  }
  return { sessoes: sessoesDoTurno, missoes: missoesDoTurno, excluidas }
}

/**
 * EN5.3 (C4) · A mesma regra para a continuidade estruturada (checkpoints e backlog da casa).
 * { checkpoints, backlog } da persistência; { sessaoAtual, projetoAtual } como acima →
 * { checkpoints, backlog, excluidas }. Elegível = gravado pela própria sessão (sessionFingerprint) ou
 * vinculado ao projeto do turno resolvido (projectId, ID do registro). A sobreposição de palavras e a
 * recência só ordenam DEPOIS, dentro do elegível (build-turn-context.ts). Legado sem vínculo não entra:
 * sem projeto conhecido, entrar seria escolher pela recência ou pela palavra, que é a mistura do C4.
 */
export function escoparContextoEstruturado({ checkpoints = [], backlog = [] } = {}, { sessaoAtual = null, projetoAtual = null } = {}) {
  const digitalDaSessao = typeof sessaoAtual === 'string' && sessaoAtual ? sha256(sessaoAtual) : null
  const projeto = typeof projetoAtual === 'string' && projetoAtual ? projetoAtual : null
  const excluidas = []
  const elegivel = (tipo) => (item) => {
    if (digitalDaSessao !== null && item?.sessionFingerprint === digitalDaSessao) return true
    const projetoDoItem = typeof item?.projectId === 'string' && item.projectId ? item.projectId : null
    if (projeto && projetoDoItem === projeto) return true
    excluidas.push({ tipo, id: item?.id ?? null, motivo: projetoDoItem ? 'outro-projeto' : (item?.sessionFingerprint ? 'outra-sessao' : 'legado-sem-vinculo') })
    return false
  }
  return {
    checkpoints: (Array.isArray(checkpoints) ? checkpoints : []).filter(elegivel('checkpoint')),
    backlog: (Array.isArray(backlog) ? backlog : []).filter(elegivel('descoberta')),
    excluidas
  }
}
