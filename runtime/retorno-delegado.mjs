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
