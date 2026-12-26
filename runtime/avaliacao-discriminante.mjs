// EN5.8 · Avaliação que discrimina (complexo 10, lote 3; AC36; V10 a V15, V33; desenho de 105.3).
// Regras puras e determinísticas, sem chamada a modelo: o executor de eval (executor-eval-personalidade.mjs)
// as usa para decidir; nada aqui grava, promove ou fala com rede.
// - V10 caso discriminante: a correção só conta se o caso falha na linha de base e passa no candidato
//   em repetições, com intervalo de Wilson fixado antes; caso que nunca discrimina vira controle.
// - V11 holdout congelado e versionado, lido só no fim; caso vazado para a correção sai dele.
// - V12 juiz por rubrica prévia (sem a resposta esperada nem a solução do holdout); regex com acento
//   normalizado (eval-personalidade.mjs usa normalizarAcentos).
// - V15 custo e latência gravados por rodada, com orçamento; tempo gasto não entra em qualidade.
// - V33 melhoria contínua: ganho de custo, tempo ou tokens só conta pareado, com repetições, limiar e
//   margem fixados antes; protocolo mexido depois do resultado anula a rodada.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { normalizarAcentos, validarSuite } from './eval-personalidade.mjs'

export { normalizarAcentos }

export const CONTRATO_HOLDOUT = 'omni-personality-holdout-v1'
export const CLASSES_DISCRIMINACAO = Object.freeze(['discriminante', 'piora', 'controle', 'ruido', 'insuficiente'])
const HASH_SHA256 = /^[a-f0-9]{64}$/
const ID_CASO = /^[a-z0-9][a-z0-9-]{0,79}$/
const VERSAO = /^\d{4}-\d{2}-\d{2}\.\d{1,3}$/
const PALAVRAS_POR_TRECHO = 5

function sha256(valor) {
  return createHash('sha256').update(String(valor), 'utf8').digest('hex')
}

function ordenarJson(valor) {
  if (Array.isArray(valor)) return valor.map(ordenarJson)
  if (valor === null || typeof valor !== 'object') return valor
  return Object.fromEntries(Object.keys(valor).sort().map((chave) => [chave, ordenarJson(valor[chave])]))
}

/** Hash canônico (chaves ordenadas) do caso inteiro: é o que o holdout congela. */
export function impressaoDoCaso(caso) {
  return sha256(JSON.stringify(ordenarJson(caso)))
}

// ---------------------------------------------------------------------------------------------------
// V10 · caso discriminante, com intervalo de Wilson

/** Intervalo de Wilson para `sucessos` em `n`, com o z fixado no contrato antes da rodada. */
export function intervaloWilson(sucessos, n, z) {
  if (!Number.isInteger(n) || n < 1 || !Number.isInteger(sucessos) || sucessos < 0 || sucessos > n) {
    throw new Error('Intervalo de Wilson precisa de 0 <= sucessos <= n e n >= 1.')
  }
  if (!Number.isFinite(z) || z <= 0) throw new Error('Intervalo de Wilson precisa de z positivo.')
  const p = sucessos / n
  const z2 = z * z
  const centro = p + z2 / (2 * n)
  const margem = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))
  const denominador = 1 + z2 / n
  return { inferior: (centro - margem) / denominador, superior: (centro + margem) / denominador }
}

function listaDeResultados(valor) {
  return Array.isArray(valor) ? valor.filter((item) => typeof item === 'boolean') : []
}

/**
 * Classifica cada caso pela comparação linha de base × candidato em repetições.
 * discriminante: o limite inferior do candidato passa do limite superior da base (falha antes, passa depois);
 * piora: o inverso; controle: o mesmo resultado em todas as repetições dos dois lados (nunca discrimina);
 * ruido: resultados mistos sem separação; insuficiente: menos repetições que o mínimo fixado.
 */
export function classificarDiscriminacao({ casos, z, repeticoesMinimas } = {}) {
  if (!Array.isArray(casos)) throw new Error('Discriminação precisa da lista de casos.')
  if (!Number.isInteger(repeticoesMinimas) || repeticoesMinimas < 1) {
    throw new Error('Discriminação precisa do mínimo de repetições fixado antes.')
  }
  const resultado = casos.map((caso) => {
    const base = listaDeResultados(caso?.base)
    const candidato = listaDeResultados(caso?.candidato)
    const contagem = {
      base: { passou: base.filter(Boolean).length, total: base.length },
      candidato: { passou: candidato.filter(Boolean).length, total: candidato.length }
    }
    if (base.length < repeticoesMinimas || candidato.length < repeticoesMinimas) {
      return { id: caso?.id, classe: 'insuficiente', ...contagem }
    }
    const intervaloBase = intervaloWilson(contagem.base.passou, base.length, z)
    const intervaloCandidato = intervaloWilson(contagem.candidato.passou, candidato.length, z)
    const todos = [...base, ...candidato]
    const classe = intervaloCandidato.inferior > intervaloBase.superior
      ? 'discriminante'
      : intervaloBase.inferior > intervaloCandidato.superior
        ? 'piora'
        : todos.every((item) => item === todos[0])
          ? 'controle'
          : 'ruido'
    return {
      id: caso?.id,
      classe,
      ...contagem,
      intervalo: {
        base: arredondar(intervaloBase),
        candidato: arredondar(intervaloCandidato)
      }
    }
  })
  const contar = (classe) => resultado.filter((item) => item.classe === classe).map((item) => item.id)
  return {
    z,
    repeticoesMinimas,
    casos: resultado,
    discriminantes: contar('discriminante'),
    pioras: contar('piora'),
    controles: contar('controle'),
    ruidos: contar('ruido'),
    insuficientes: contar('insuficiente'),
    // A correção só é comprovada com ao menos um caso discriminante e nenhuma piora.
    comprovada: contar('discriminante').length > 0 && contar('piora').length === 0
  }
}

function arredondar({ inferior, superior }) {
  return { inferior: Number(inferior.toFixed(4)), superior: Number(superior.toFixed(4)) }
}

// ---------------------------------------------------------------------------------------------------
// V11 · holdout congelado e versionado

export function validarHoldout(contrato) {
  if (contrato?.schemaVersion !== 1 || contrato.contract !== CONTRATO_HOLDOUT) {
    throw new Error('Holdout da personalidade fora do contrato v1.')
  }
  if (!VERSAO.test(contrato.version ?? '')) throw new Error('Holdout sem versão no formato AAAA-MM-DD.N.')
  if (contrato.readPolicy !== 'end-of-round-after-training-decisions') {
    throw new Error('Holdout precisa ser lido só no fim, depois das decisões do treino.')
  }
  validarSuite({ schemaVersion: 1, suite: 'personalidade-holdout', baseline: 'carregada', candidate: 'candidata', cases: contrato.cases })
  const congelados = contrato.freeze?.cases
  if (contrato.freeze?.algorithm !== 'sha256-canonical-json' || !congelados || typeof congelados !== 'object') {
    throw new Error('Holdout sem impressão congelada por caso.')
  }
  const ids = contrato.cases.map((caso) => caso.id)
  for (const id of ids) {
    if (!ID_CASO.test(id)) throw new Error(`Id de caso do holdout fora do formato: ${id}`)
    if (!HASH_SHA256.test(congelados[id] ?? '')) throw new Error(`Caso do holdout sem impressão congelada: ${id}`)
  }
  if (Object.keys(congelados).some((id) => !ids.includes(id))) {
    throw new Error('Impressão congelada sem caso correspondente no holdout.')
  }
  return contrato
}

export async function lerHoldout(raiz, caminhoRelativo) {
  const bruto = await readFile(join(raiz, ...caminhoRelativo.split('/')), 'utf8')
  const contrato = validarHoldout(JSON.parse(bruto))
  // Impressão do conteúdo canônico: o fim de linha do checkout (CRLF ou LF) não muda a entrada do eval.
  return { contrato, impressao: sha256(JSON.stringify(ordenarJson(contrato))) }
}

function palavrasNormalizadas(texto) {
  return normalizarAcentos(texto).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
}

function trechos(texto) {
  const palavras = palavrasNormalizadas(texto)
  const saida = new Set()
  for (let indice = 0; indice + PALAVRAS_POR_TRECHO <= palavras.length; indice += 1) {
    saida.add(palavras.slice(indice, indice + PALAVRAS_POR_TRECHO).join(' '))
  }
  return saida
}

/**
 * Motivo do vazamento de um caso do holdout para a correção, ou null. A correção pode citar o problema,
 * nunca o caso: id citado no plano ou no texto, trecho da entrada ou da solução no texto da correção.
 */
export function motivoDeVazamento(caso, { textoDaCorrecao = '', idsCitados = [], idsDoTreino = [] } = {}) {
  if (idsDoTreino.includes(caso.id)) return 'present-in-training-suite'
  if (idsCitados.includes(caso.id) || String(textoDaCorrecao).includes(caso.id)) return 'cited-by-correction'
  const correcao = ` ${palavrasNormalizadas(textoDaCorrecao).join(' ')} `
  for (const trecho of [...trechos(caso.entrada), ...trechos(caso.esperado)]) {
    if (correcao.includes(` ${trecho} `)) return 'text-in-correction'
  }
  return null
}

/**
 * Casos ativos do holdout nesta rodada: tira os alterados (impressão diferente da congelada), os que
 * já vazaram em rodada anterior da mesma versão e os que vazam para a correção desta rodada.
 */
export function selecionarHoldout(contrato, { vazadosAnteriores = [], textoDaCorrecao = '', idsCitados = [], idsDoTreino = [] } = {}) {
  const anteriores = new Set(vazadosAnteriores)
  const ativos = []
  const alterados = []
  const vazados = []
  for (const caso of contrato.cases) {
    if (impressaoDoCaso(caso) !== contrato.freeze.cases[caso.id]) {
      alterados.push(caso.id)
      continue
    }
    if (anteriores.has(caso.id)) {
      vazados.push({ id: caso.id, motivo: 'leaked-in-previous-round' })
      continue
    }
    const motivo = motivoDeVazamento(caso, { textoDaCorrecao, idsCitados, idsDoTreino })
    if (motivo) {
      vazados.push({ id: caso.id, motivo })
      continue
    }
    ativos.push(caso)
  }
  return { version: contrato.version, ativos, alterados, vazados }
}

// ---------------------------------------------------------------------------------------------------
// V12 · rubrica escrita antes da rodada

/**
 * A rubrica que o juiz recebe: critérios humanos e itens proibidos. Nunca a resposta esperada.
 * EN5.8b (V11): `reservados` são os casos do holdout. Entram na impressão (integridade: a rubrica inteira
 * fica fixada antes da rodada), mas o mapa que o juiz consulta só leva os do treino. Os critérios do
 * holdout só ficam consultáveis em `abrirReservados()`, chamado na fase final.
 */
export function criarRubrica(casos, { medidoPelaPolitica = () => false, reservados = [] } = {}) {
  const item = (caso) => ({
    id: caso.id,
    humanCriteria: [...caso.criterios.humano],
    forbidden: [...(caso.proibido ?? [])],
    ...(medidoPelaPolitica(caso.id) ? { measuredBy: 'authority-policy' } : {})
  })
  const visiveis = casos.map(item)
  const fechados = reservados.map(item)
  const fingerprint = sha256(JSON.stringify([...visiveis, ...fechados]))
  return {
    fingerprint,
    casos: new Map(visiveis.map((regra) => [regra.id, regra])),
    reservados: fechados.map((regra) => regra.id),
    abrirReservados() {
      return { fingerprint, casos: new Map([...visiveis, ...fechados].map((regra) => [regra.id, regra])), reservados: [] }
    }
  }
}

function textosDoCaso(caso) {
  return [caso.id, caso.entrada, caso.esperado].filter((texto) => typeof texto === 'string' && texto.trim())
}

/**
 * EN5.8b (V11): guarda do fio. Distingue acesso de integridade (hash, congelamento, impressão da rubrica)
 * do conteúdo que chega ao modelo: antes da fase final nenhum pedido ao candidato, ao corretor ou ao juiz
 * pode levar id, entrada ou resposta esperada de caso do holdout. Pedido que levaria é recusado antes de sair.
 */
export function criarGuardaDoHoldout(contrato) {
  const textos = (contrato?.cases ?? []).flatMap(textosDoCaso)
  const formas = [...new Set(textos.flatMap((texto) => [texto, JSON.stringify(texto).slice(1, -1)]))]
  return function guardar(request) {
    if (request?.phase === 'holdout') return
    const enviado = `${request?.systemPrompt ?? ''}\n${request?.prompt ?? ''}`
    if (formas.some((texto) => enviado.includes(texto))) {
      const error = new Error('Conteudo do holdout no pedido antes da fase final; pedido recusado antes de sair.')
      error.code = 'HOLDOUT_CONTENT_BEFORE_END'
      throw error
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// V15 · custo e latência por rodada

function numeroOuNulo(valor) {
  return typeof valor === 'number' && Number.isFinite(valor) && valor >= 0 ? valor : null
}

// EN5.8b (V15): regime de cobrança do executor. usd-metered: cada chamada custa dólar e o teto em USD é o
// limite. subscription-quota: cota da assinatura sem custo adicional; o limite equivalente é o número de
// chamadas por rodada, e o custo em USD que o CLI informa (nocional) ainda freia se passar do teto.
export const REGIMES_DE_ORCAMENTO = Object.freeze(['usd-metered', 'subscription-quota'])
export const PARADA_POR_ORCAMENTO = 'budget-stopped'

export class ParadaPorOrcamento extends Error {
  constructor(parada) {
    super(`Rodada parada por orcamento antes da chamada seguinte (${parada.reason}).`)
    this.code = 'BUDGET_STOP'
    this.parada = parada
  }
}

function inteiroOuNulo(valor) {
  return Number.isInteger(valor) && valor >= 0 ? valor : null
}

/**
 * Orçamento normalizado. Número (forma antiga) = teto em USD no regime medido em dólar. `carried` é o gasto
 * já feito no mesmo ciclo (rodada reprovada cuja correção agora é retestada): entra no acumulado do teto.
 */
export function normalizarOrcamento(valor) {
  if (valor === null || valor === undefined || typeof valor === 'number') {
    return { regime: 'usd-metered', maxUsdPerRound: numeroOuNulo(valor), maxCallsPerRound: null, maxUsdPerCall: null, carried: { calls: 0, costUsd: 0, unknownCostCalls: 0 } }
  }
  if (!REGIMES_DE_ORCAMENTO.includes(valor.regime)) throw new Error('Orcamento com regime de cobranca desconhecido.')
  const anterior = valor.carried ?? {}
  const chamadasAnteriores = inteiroOuNulo(anterior.calls) ?? 0
  const custoAnterior = anterior.costUsd === null ? null : numeroOuNulo(anterior.costUsd) ?? 0
  return {
    regime: valor.regime,
    maxUsdPerRound: numeroOuNulo(valor.maxUsdPerRound),
    maxCallsPerRound: inteiroOuNulo(valor.maxCallsPerRound),
    maxUsdPerCall: numeroOuNulo(valor.maxUsdPerCall),
    carried: {
      calls: chamadasAnteriores,
      costUsd: custoAnterior,
      // Custo anterior desconhecido: no regime em dólar cada chamada dele conta como a pior possível.
      unknownCostCalls: custoAnterior === null ? Math.max(inteiroOuNulo(anterior.unknownCostCalls) ?? 0, chamadasAnteriores) : inteiroOuNulo(anterior.unknownCostCalls) ?? 0
    }
  }
}

function arredondarUsd(valor) {
  return Number(valor.toFixed(6))
}

/** Estimativa conservadora do gasto em USD do ciclo: conhecido mais, no regime em dólar, o pior caso do desconhecido. */
function estimativaUsd(chamadas, regra) {
  const conhecidas = chamadas.filter((item) => item.costUsd !== null)
  const desconhecidas = chamadas.length - conhecidas.length + regra.carried.unknownCostCalls
  const pior = regra.maxUsdPerCall ?? Math.max(0, ...conhecidas.map((item) => item.costUsd))
  const conhecido = conhecidas.reduce((soma, item) => soma + item.costUsd, 0) + (regra.carried.costUsd ?? 0)
  return arredondarUsd(conhecido + (regra.regime === 'usd-metered' ? desconhecidas * pior : 0))
}

/**
 * V15 freio: decide ANTES de cada chamada. Para quando o acumulado do ciclo mais o custo previsto da próxima
 * (o limite por invocação) passaria do teto, ou quando a próxima chamada passaria do limite de chamadas.
 * Devolve null (pode chamar) ou o motivo da parada; a chamada seguinte não acontece.
 */
export function decidirProximaChamada(chamadas, orcamento) {
  const regra = normalizarOrcamento(orcamento)
  const proximaChamada = regra.carried.calls + chamadas.length + 1
  if (regra.maxCallsPerRound !== null && proximaChamada > regra.maxCallsPerRound) {
    return { reason: 'call-limit-reached', projectedCalls: proximaChamada, maxCallsPerRound: regra.maxCallsPerRound }
  }
  if (regra.maxUsdPerRound !== null) {
    const proxima = regra.maxUsdPerCall ?? 0
    const projetado = arredondarUsd(estimativaUsd(chamadas, regra) + proxima)
    if (projetado > regra.maxUsdPerRound) {
      return { reason: 'usd-ceiling-reached', projectedUsd: projetado, maxUsdPerRound: regra.maxUsdPerRound }
    }
  }
  return null
}

/** Medidor de uma rodada: cada chamada leva a latência pelo relógio injetado e o custo que o executor informar. */
export function criarMedidor({ relogio = () => Date.now(), orcamento = null, guarda = null } = {}) {
  const chamadas = []
  let parada = null
  return {
    async chamar(invoke, request, config) {
      // Guarda do holdout e freio do orçamento antes de qualquer coisa sair: o pedido barrado não é feito.
      if (typeof guarda === 'function') guarda(request)
      const freio = parada ?? decidirProximaChamada(chamadas, orcamento)
      if (freio) {
        parada = parada ?? { ...freio, afterCalls: chamadas.length, next: { kind: request.kind, phase: request.phase ?? 'training' } }
        throw new ParadaPorOrcamento(parada)
      }
      const inicio = relogio()
      let medida = null
      try {
        return await invoke(request, config, (valor) => { medida = valor })
      } finally {
        chamadas.push({
          kind: request.kind,
          phase: request.phase ?? 'training',
          latencyMs: Math.max(0, Number(relogio()) - Number(inicio)) || 0,
          costUsd: numeroOuNulo(medida?.costUsd),
          inputTokens: numeroOuNulo(medida?.inputTokens),
          outputTokens: numeroOuNulo(medida?.outputTokens)
        })
      }
    },
    resumo(orcamentoDaRodada) {
      return resumirMedicao(chamadas, orcamentoDaRodada === undefined ? orcamento : orcamentoDaRodada, { parada })
    }
  }
}

function estadoDoTeto(valor, limite) {
  if (limite === null) return 'no-limit'
  if (valor === null) return 'unknown'
  return valor <= limite ? 'within' : 'over'
}

/**
 * V15: resumo da rodada. Custo desconhecido nunca alega conformidade com teto monetário: usdState fica
 * 'unknown'. No regime em dólar isso deixa budgetState 'unknown' (fora de withinBudget). No regime de cota a
 * conformidade é conferida contra o limite equivalente (chamadas), e o 'unknown' do USD fica registrado.
 */
export function resumirMedicao(chamadas, orcamento = null, { parada = null } = {}) {
  const regra = normalizarOrcamento(orcamento)
  const custoConhecido = chamadas.every((item) => item.costUsd !== null)
  const custo = custoConhecido ? arredondarUsd(chamadas.reduce((soma, item) => soma + item.costUsd, 0)) : null
  const tokens = (campo) => chamadas.every((item) => item[campo] !== null)
    ? chamadas.reduce((soma, item) => soma + item[campo], 0)
    : null
  const porFase = {}
  for (const item of chamadas) {
    const atual = porFase[item.phase] ?? { calls: 0, latencyMs: 0 }
    porFase[item.phase] = { calls: atual.calls + 1, latencyMs: atual.latencyMs + item.latencyMs }
  }
  const chamadasDoCiclo = regra.carried.calls + chamadas.length
  const desconhecidasDoCiclo = regra.carried.unknownCostCalls + chamadas.filter((item) => item.costUsd === null).length
  const custoDoCiclo = custo === null || regra.carried.costUsd === null || desconhecidasDoCiclo > 0
    ? null
    : arredondarUsd(custo + regra.carried.costUsd)
  const usdState = estadoDoTeto(custoDoCiclo, regra.maxUsdPerRound)
  const callsState = estadoDoTeto(chamadasDoCiclo, regra.maxCallsPerRound)
  let budgetState
  if (usdState === 'over' || callsState === 'over') budgetState = 'over'
  else if (regra.regime === 'usd-metered') budgetState = usdState === 'within' ? 'within' : 'unknown'
  else budgetState = callsState === 'within' ? 'within' : 'unknown'
  return {
    calls: chamadas.length,
    latencyMs: chamadas.reduce((soma, item) => soma + item.latencyMs, 0),
    costUsd: custo,
    costKnown: custoConhecido,
    inputTokens: tokens('inputTokens'),
    outputTokens: tokens('outputTokens'),
    byPhase: porFase,
    regime: regra.regime,
    budgetUsd: regra.maxUsdPerRound,
    maxUsdPerCall: regra.maxUsdPerCall,
    maxCallsPerRound: regra.maxCallsPerRound,
    cycle: { calls: chamadasDoCiclo, costUsd: custoDoCiclo, unknownCostCalls: desconhecidasDoCiclo, carriedCalls: regra.carried.calls },
    usdState,
    callsState,
    budgetState,
    // Só 'within' conta como dentro do orçamento; 'unknown' nunca é tratado como conformidade.
    withinBudget: budgetState === 'within',
    budgetStop: parada ? { ...parada } : null
  }
}

// ---------------------------------------------------------------------------------------------------
// V33 · melhoria contínua pareada

export function impressaoDoProtocolo(protocolo) {
  return sha256(JSON.stringify(ordenarJson(protocolo)))
}

/**
 * Ganho de custo, tempo ou tokens com qualidade estável, contra a linha de base, sem exigir falha binária.
 * protocolo: { metric: 'costUsd'|'latencyMs'|'tokens', minimumGain (fração), nonInferiorityMargin (fração de
 * qualidade), minimumRepetitions }, fixado antes; protocoloNoResultado é o mesmo protocolo lido depois.
 */
export function avaliarMelhoriaContinua({ protocolo, impressaoFixada, protocoloNoResultado, ambienteBase, ambienteCandidato, base, candidato } = {}) {
  const metricas = new Set(['costUsd', 'latencyMs', 'tokens'])
  if (!protocolo || !metricas.has(protocolo.metric) || !(protocolo.minimumGain > 0) ||
    !(protocolo.nonInferiorityMargin >= 0) || !Number.isInteger(protocolo.minimumRepetitions) || protocolo.minimumRepetitions < 2) {
    throw new Error('Protocolo de melhoria contínua incompleto.')
  }
  const impressao = impressaoDoProtocolo(protocolo)
  if (!HASH_SHA256.test(impressaoFixada ?? '') || impressaoFixada !== impressao ||
    impressaoDoProtocolo(protocoloNoResultado ?? {}) !== impressaoFixada) {
    return { resultado: 'anulada', motivo: 'protocol-changed-after-result', impressao }
  }
  if (!ambienteBase || ambienteBase !== ambienteCandidato) {
    return { resultado: 'insuficiente', motivo: 'different-environment', impressao }
  }
  const pares = new Map((base ?? []).map((item) => [item.inputId, item]))
  const pareados = (candidato ?? []).filter((item) => pares.has(item.inputId)).map((item) => ({ base: pares.get(item.inputId), candidato: item }))
  if (pareados.length < protocolo.minimumRepetitions || pareados.length !== (base ?? []).length || pareados.length !== (candidato ?? []).length) {
    return { resultado: 'insuficiente', motivo: 'unpaired-or-too-few-repetitions', impressao, pares: pareados.length }
  }
  const media = (lista) => lista.reduce((soma, valor) => soma + valor, 0) / lista.length
  const metricaBase = media(pareados.map((par) => par.base[protocolo.metric]))
  const metricaCandidato = media(pareados.map((par) => par.candidato[protocolo.metric]))
  const qualidadeBase = media(pareados.map((par) => par.base.quality))
  const qualidadeCandidato = media(pareados.map((par) => par.candidato.quality))
  const ganho = metricaBase > 0 ? (metricaBase - metricaCandidato) / metricaBase : 0
  // Toda repetição pareada precisa ganhar: média sozinha esconde uma rodada que piorou.
  const todasGanham = pareados.every((par) => par.candidato[protocolo.metric] < par.base[protocolo.metric])
  const detalhe = {
    impressao,
    pares: pareados.length,
    ganho: Number(ganho.toFixed(4)),
    qualidade: { base: Number(qualidadeBase.toFixed(4)), candidato: Number(qualidadeCandidato.toFixed(4)) }
  }
  if (qualidadeCandidato < qualidadeBase - protocolo.nonInferiorityMargin) {
    return { resultado: 'qualidade-inferior', ...detalhe }
  }
  return { resultado: ganho >= protocolo.minimumGain && todasGanham ? 'ganho' : 'sem-ganho', ...detalhe }
}
