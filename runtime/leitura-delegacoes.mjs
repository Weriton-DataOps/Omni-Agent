import { createHash } from 'node:crypto'

import { lerCicloOperacionalSemGravar } from './ciclo-operacional.mjs'
import { estadoCanonico } from './fundacao/estados.mjs'
import { TERMINACAO_PELO_HOST, estadoNoCancelamento } from './retorno-delegado.mjs'

// Aplicador da regra `delegacao-por-evidencia` do contrato de estados (EN3.2; r34 RI.5 ★07 e 71,
// 81, 87). Leitura derivada: projeta cada delegação gravada no estado que a evidência registrada
// sustenta, sem regravar nada. "Falhou" sem prova de falha é "não verificado", nem sucesso nem
// fracasso; início sem correlação positiva do destino não sustenta "em execução" nem "relatado".
// Fonte: runs/operational-cycle.json, lido sem trava e sem gravação (a migração fica em memória).

const sha = (texto) => createHash('sha256').update(texto, 'utf8').digest('hex')
const motivo = (texto, projetado, classe) => [sha(texto), Object.freeze({ projetado, motivo: classe })]

// O registro guarda só o hash do motivo. Textos gravados pelos caminhos da 0.44.2 e de hoje.
const MOTIVOS_DE_FALHA = new Map([
  // complete() da 0.44.2: job autodeclarado concluído e ninguém verificou (71: as 170 de 180).
  motivo('Job comprovado, mas a delegacao nao possui verificacao independente compativel.', 'nao-verificado', 'falha-sem-prova:job-autodeclarado'),
  // Prazo vencido sem retorno é incerto, não fracasso comprovado (X9, 81).
  motivo('Lease do executor expirou antes da conclusao verificavel.', 'nao-verificado', 'falha-sem-prova:prazo-vencido'),
  motivo('Executor de validacao perdeu o binding ativo durante o lease.', 'nao-verificado', 'falha-sem-prova:executor-sumiu'),
  motivo('SubagentStop sem evidencia verificavel do relato.', 'nao-verificado', 'falha-sem-prova:relato-sem-evidencia'),
  // O próprio executor declarou a tentativa falha e pediu outra estratégia.
  motivo('Tentativa falhou e foi reagendada com estrategia diferente.', 'falhou', 'motivo-registrado:tentativa-reagendada')
])

const COM_EXECUCAO = new Set(['running', 'reported', 'blocked'])

function inicioCorrelacionado(delegacao) {
  const historico = Array.isArray(delegacao?.transitionHistory) ? delegacao.transitionHistory : []
  const inicio = [...historico].reverse().find((item) => item?.to === 'running')
  return inicio?.kind === 'correlated-start'
}

// Cancelada direto de "em execução", com executor provado e sem término do host: antes do X11 o
// store marcava e o subagente seguia; a leitura é a do pedido que nunca teve confirmação.
function canceladaComExecutorVivo(delegacao) {
  const historico = Array.isArray(delegacao?.transitionHistory) ? delegacao.transitionHistory : []
  const ultima = historico.at(-1)
  return ultima?.to === 'cancelled' && ultima.from === 'running' && ultima.kind === 'explicit-transition' &&
    inicioCorrelacionado(delegacao)
}

// Devolve { id, gravado, projetado, motivo }; projetado é um estado do perfil `delegacao` do
// contrato, ou null quando o estado gravado está fora dele.
export function projetarDelegacao(delegacao) {
  const id = typeof delegacao?.id === 'string' ? delegacao.id : null
  const gravado = typeof delegacao?.state === 'string' ? delegacao.state : null
  const resultado = (projetado, classe) => Object.freeze({ id, gravado, projetado, motivo: classe })
  const legado = estadoCanonico('delegacao', gravado)
  if (!legado) return resultado(null, 'fora-do-contrato')
  // X11 (EN3.1): o pedido de cancelamento e o término confirmado pelo host, como gravados.
  const noCancelamento = estadoNoCancelamento(delegacao)
  if (noCancelamento === 'cancelamento-pedido') return resultado(noCancelamento, 'cancelamento-pedido:aguarda-o-host')
  if (noCancelamento === 'cancelamento-incerto') return resultado(noCancelamento, 'terminacao-confirmada:efeito-incerto')
  // EN5.6: a leitura de volta do Omni depois do término do host fecha o incerto.
  if (noCancelamento === 'cancelada' && delegacao.transitionHistory?.at?.(-1)?.kind === TERMINACAO_PELO_HOST) {
    return resultado(noCancelamento, 'leitura-de-volta:sem-efeito')
  }
  if (gravado === 'cancelled' && noCancelamento === 'aguardando') return resultado(noCancelamento, 'leitura-de-volta:efeito-achado')
  if (gravado === 'cancelled' && canceladaComExecutorVivo(delegacao)) {
    return resultado('cancelamento-pedido', 'cancelada-em-execucao-sem-terminacao-do-host')
  }
  if (gravado === 'failed') {
    const conhecido = MOTIVOS_DE_FALHA.get(delegacao.reasonFingerprint)
    return conhecido ? resultado(conhecido.projetado, conhecido.motivo) : resultado('falhou', 'motivo-registrado')
  }
  if (gravado === 'closed' && delegacao.finalOutcome !== 'verified') {
    return resultado('nao-verificado', 'encerrada-sem-verificacao')
  }
  if (COM_EXECUCAO.has(gravado) && !inicioCorrelacionado(delegacao)) {
    return resultado('nao-verificado', 'inicio-sem-correlacao')
  }
  return resultado(legado, 'estado-gravado')
}

// Cancelamento sem leitura de volta (X11, revisão do #43): o pedido ainda sem término do host, ou o
// término confirmado com o efeito incerto. O executor pode seguir de pé e o efeito pode ter
// acontecido; até a leitura de volta (EN5.6) fechar em "cancelada", a vaga de execução segue
// ocupada e nenhum consumidor repete o efeito por cima. Função pura sobre o store lido.
const SEM_LEITURA_DE_VOLTA = new Set(['cancelamento-pedido', 'cancelamento-incerto'])

// DOD-OP05, opção B (decisão do dono, 27/12): o pedido sem executor provado (início só pela CLI) não
// segura a vaga. Nenhum evento do host chega a esse executor; prender a fila por um término que nunca
// chega seria o OP06 de novo. O término confirmado pelo host segura sempre: o host viu o executor.
export function cancelamentosSemLeituraDeVolta(store) {
  const delegacoes = Array.isArray(store?.delegations) ? store.delegations : []
  return Object.freeze(delegacoes
    .map((delegacao) => ({ delegacao, projecao: projetarDelegacao(delegacao) }))
    .filter(({ delegacao, projecao }) => SEM_LEITURA_DE_VOLTA.has(projecao.projetado) &&
      (projecao.projetado !== 'cancelamento-pedido' || inicioCorrelacionado(delegacao)))
    .map(({ projecao }) => projecao))
}

const contar = (lista, chave) => Object.freeze(lista.reduce((acc, item) => {
  const valor = String(item[chave])
  acc[valor] = (acc[valor] ?? 0) + 1
  return acc
}, {}))

export async function lerDelegacoesProjetadas(casa) {
  const { fonte, store } = await lerCicloOperacionalSemGravar(casa)
  const delegacoes = Object.freeze(store.delegations.map(projetarDelegacao))
  return Object.freeze({
    fonte,
    total: delegacoes.length,
    porEstado: contar(delegacoes, 'projetado'),
    porMotivo: contar(delegacoes, 'motivo'),
    delegacoes
  })
}
