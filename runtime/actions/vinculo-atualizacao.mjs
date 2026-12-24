// O vínculo da atualização em voo (EN1.3, revisão do PR #39). Comentário numa execução em voo vira um
// evento `atualizacao` para a sessão que está no trabalho. O evento só vale para a GERAÇÃO em que nasceu e
// para o DESTINO a que foi prometido: a atualização da geração 1 nunca chega à sessão da geração 2, nunca
// dispara trabalho numa execução terminal e nunca é carimbada como entregue a outra sessão.
//
// Módulo puro, sem banco e sem a fundação: quem guarda é o servidor (execucoes.mjs, que decide e grava); o
// carteiro (runtime/casa) lê a mesma regra só para não pedir o que o servidor vai recusar.
//
// O ciclo de um evento:
//   pendente ──reserva (tentada)──► tentada ──carimbo──► entregue
//      │                              │
//      └─ geração, terminal ou destino mudou ──► anotação histórica (`anotacao`, `motivo`, `encerradaEm`)
// A reserva é gravada ANTES do envio: entrega feita com carimbo perdido nunca volta à caixa (no máximo uma vez).

// Os estados terminais do Actions no contrato do G0 (concluida e falhou; `cancelada` não existe aqui). O teste
// do contrato (actions-rotas.test.mjs) confere esta lista contra a máquina de estados do G0.
export const TERMINAIS_DO_ACTIONS = Object.freeze(['concluida', 'falhou'])
export const MOTIVOS_DE_ENCERRAMENTO = Object.freeze(['geracao-encerrada', 'execucao-terminal', 'destino-mudou'])

const geracaoValida = (g) => Number.isSafeInteger(g) && g >= 1
export const geracaoDaExecucao = (ex) => (geracaoValida(ex?.geracao) ? ex.geracao : 1)
export const geracaoDoEvento = (ev) => (geracaoValida(ev?.geracao) ? ev.geracao : 1)

// Quem é o destino: o sessionId quando há, e o nome. Nome é rótulo e muda; o sessionId não.
export function identidadeDoDestino(d) {
  if (!d || typeof d !== 'object') return null
  const sessionId = typeof d.sessionId === 'string' && d.sessionId ? d.sessionId : ''
  const nome = typeof d.nome === 'string' ? d.nome : ''
  if (!sessionId && !nome) return null
  return { ...(sessionId ? { sessionId } : {}), nome }
}

export function mesmoDestino(a, b) {
  const x = identidadeDoDestino(a)
  const y = identidadeDoDestino(b)
  if (!x || !y) return false
  if (x.sessionId && y.sessionId) return x.sessionId === y.sessionId
  return Boolean(x.nome) && x.nome === y.nome
}

export const ehAtualizacao = (ev) => typeof ev?.atualizacao === 'string' && ev.atualizacao !== ''

// Onde o evento está no ciclo, lido contra o documento ATUAL da execução:
// 'entregue' | 'encerrada' (já anotada) | um dos MOTIVOS_DE_ENCERRAMENTO | 'tentada' | 'pendente' | null
export function situacaoDaAtualizacao(ex, ev) {
  if (!ehAtualizacao(ev)) return null
  if (ev.entregueEm) return 'entregue'
  if (ev.anotacao) return 'encerrada'
  if (geracaoDoEvento(ev) !== geracaoDaExecucao(ex)) return 'geracao-encerrada'
  if (TERMINAIS_DO_ACTIONS.includes(ex?.estado)) return 'execucao-terminal'
  if (ev.vinculo && ex?.destino && !mesmoDestino(ev.vinculo, ex.destino)) return 'destino-mudou'
  if (ev.tentadaEm) return 'tentada'
  return 'pendente'
}

// O que o carteiro pode levar agora: pendente, numa execução que já tem a quem entregar.
export const atualizacoesPendentes = (ex) => (ex?.eventos ?? [])
  .map((ev, indice) => ({ ev, indice }))
  .filter(({ ev }) => situacaoDaAtualizacao(ex, ev) === 'pendente' && identidadeDoDestino(ex?.destino) !== null)

// Assenta o documento depois de qualquer escrita (servidor): o evento que perdeu o vínculo vira anotação
// histórica com o motivo, sem perder o texto; o vínculo sem sessionId ganha o da mesma sessão pelo nome.
// Devolve quantos eventos mudaram.
export function assentarAtualizacoes(ex, agora) {
  let mudou = 0
  for (const ev of ex?.eventos ?? []) {
    const s = situacaoDaAtualizacao(ex, ev)
    if (MOTIVOS_DE_ENCERRAMENTO.includes(s)) {
      ev.anotacao = true
      ev.motivo = s
      ev.encerradaEm = agora
      mudou++
    } else if ((s === 'pendente' || s === 'tentada') && ev.vinculo && !ev.vinculo.sessionId) {
      const atual = identidadeDoDestino(ex.destino)
      if (atual?.sessionId && atual.nome === ev.vinculo.nome) { ev.vinculo = atual; mudou++ }
    }
  }
  return mudou
}
