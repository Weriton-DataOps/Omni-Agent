import { decidirTransicao, estadoCanonico } from './fundacao/estados.mjs'

// Aplicador da regra `retorno-delegado-por-geracao` do contrato de estados (EN3.1; r34 Q22, X1,
// X6, X9). O retorno de uma execução delegada só muda a delegação da geração corrente do
// trabalho: a delegação que deixou de ser a do trabalho é geração antiga e o evento dela vira
// anotação. O relato e a conclusão pedida pelo executor são o degrau 1 (relatado); só a leitura
// do Omni leva a verificado e, daí, a concluída. Falta de prova é "não verificado", contradição
// provada é "falhou", e o executor que some no lease fica aguardando a leitura de volta, nunca
// "falhou" só por falta de evidência. Nunca lança e nunca grava: quem grava é o consumidor.

// Gatilho do contrato → estado canônico de destino → estado gravado hoje no ciclo operacional.
const DESTINO_CANONICO = Object.freeze({
  relato: 'relatado',
  verificacao: 'verificado',
  encerramento: 'concluida',
  'falta-de-prova': 'nao-verificado',
  contradicao: 'falhou',
  bloqueio: 'aguardando'
})
const ESTADO_GRAVADO = Object.freeze({
  relatado: 'reported',
  verificado: 'verified',
  concluida: 'closed',
  'nao-verificado': 'archived',
  falhou: 'failed',
  aguardando: 'blocked'
})

function geracaoValida(valor) {
  return Number.isSafeInteger(valor) && valor >= 1 ? valor : 1
}

/**
 * delegacao: registro do ciclo operacional; delegacaoCorrente: id da delegação vinculada hoje ao
 * trabalho (null se o trabalho já soltou o vínculo); geracao: geração corrente do despacho do
 * trabalho; evento: { gatilho, origem, evidencia?, motivo? }.
 * Devolve { decisao: aplicar | anotar | recusar, motivo, para } com `para` no estado gravado.
 */
export function decidirRetornoDelegado({ delegacao, delegacaoCorrente = null, geracao = 1, evento } = {}) {
  const estado = estadoCanonico('delegacao', delegacao?.state)
  const destino = DESTINO_CANONICO[evento?.gatilho]
  if (!estado || !destino) return Object.freeze({ decisao: 'recusar', motivo: 'fora-do-contrato', para: null })
  const corrente = typeof delegacaoCorrente === 'string' && delegacao.id === delegacaoCorrente
  // A geração de uma delegação é a do despacho que a criou; a que não é a corrente é anterior.
  const atual = corrente ? geracaoValida(geracao) : Math.max(2, geracaoValida(geracao))
  const veredito = decidirTransicao(
    { perfil: 'delegacao', estado, geracao: atual },
    {
      para: destino,
      gatilho: evento.gatilho,
      origem: evento.origem,
      geracao: corrente ? atual : atual - 1,
      evidencia: evento.evidencia,
      motivo: evento.motivo
    }
  )
  return Object.freeze({
    decisao: veredito.decisao,
    motivo: veredito.motivo,
    para: veredito.decisao === 'aplicar' ? ESTADO_GRAVADO[destino] : null
  })
}

// Aplicador da regra `cancelamento-em-dois-tempos` (EN3.1; r35 X11 e 76). Cancelar uma delegação
// em execução marca o store e não para o subagente real: o ciclo legado não ganha estado novo (a
// raiz anterior não o leria), o pedido fica no registro vivo (`cancellationRequest`) e o estado
// gravado continua `running`. Só o fim do executor vindo do host grava `cancelled`, com a marca
// `host-confirmed-termination`, que é "cancelamento incerto": término confirmado não prova
// ausência de efeito externo nem de processo filho. A leitura derivada (EN3.2) mostra os dois.
// TODO EN5.6 (aplicacao['cancelamento-pelo-host']): parar o subagente real pela porta e ler de
// volta o efeito e os processos filhos; só essa leitura leva "cancelamento incerto" a "cancelada"
// (sem efeito) ou a "aguardando" (efeito achado). Até lá o X11 não está completo.
export const TERMINACAO_PELO_HOST = 'host-confirmed-termination'

function pedidoDeCancelamento(delegacao) {
  const pedido = delegacao?.cancellationRequest
  return Boolean(pedido) && typeof pedido === 'object' && typeof pedido.requestedAt === 'string'
}

/** Estado canônico de uma delegação gravada, lido com o pedido e a marca do término do host. */
export function estadoNoCancelamento(delegacao) {
  const gravado = delegacao?.state
  if (gravado === 'running' && pedidoDeCancelamento(delegacao)) return 'cancelamento-pedido'
  if (gravado === 'cancelled') {
    const historico = Array.isArray(delegacao.transitionHistory) ? delegacao.transitionHistory : []
    if (historico.at(-1)?.kind === TERMINACAO_PELO_HOST) return 'cancelamento-incerto'
  }
  return estadoCanonico('delegacao', gravado)
}

// Destino canônico → o que o consumidor grava no ciclo legado.
const GRAVACAO_DO_CANCELAMENTO = Object.freeze({
  cancelada: 'cancelled',
  'cancelamento-pedido': 'cancellation-request',
  'cancelamento-incerto': 'host-confirmed-termination'
})

/**
 * delegacao: registro do ciclo operacional; evento: { gatilho: cancelamento | terminacao-confirmada,
 * origem, motivo?, evidencia? }. Devolve { decisao, motivo, de, para, gravar } com `de` e `para`
 * no contrato e `gravar` no ciclo legado: `cancelled` (nunca começou ou já esperava),
 * `cancellation-request` (marca o pedido, estado igual) ou `host-confirmed-termination`.
 */
export function decidirCancelamentoDelegado({ delegacao, evento } = {}) {
  const de = estadoNoCancelamento(delegacao)
  const gatilho = evento?.gatilho
  if (!de || !['cancelamento', 'terminacao-confirmada'].includes(gatilho)) {
    return Object.freeze({ decisao: 'recusar', motivo: 'fora-do-contrato', de: de ?? null, para: null, gravar: null })
  }
  const destino = gatilho === 'terminacao-confirmada'
    ? 'cancelamento-incerto'
    : de === 'em-execucao' ? 'cancelamento-pedido' : 'cancelada'
  // Uma delegação nunca é reaproveitada entre gerações do despacho (X18): a geração dela é 1.
  const veredito = decidirTransicao(
    { perfil: 'delegacao', estado: de, geracao: 1 },
    { para: destino, gatilho, origem: evento.origem, geracao: 1, evidencia: evento.evidencia, motivo: evento.motivo }
  )
  const aplicar = veredito.decisao === 'aplicar'
  return Object.freeze({
    decisao: veredito.decisao,
    motivo: veredito.motivo,
    de,
    para: aplicar ? destino : null,
    gravar: aplicar ? GRAVACAO_DO_CANCELAMENTO[destino] : null
  })
}
