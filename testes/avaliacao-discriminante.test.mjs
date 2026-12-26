import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  avaliarMelhoriaContinua,
  classificarDiscriminacao,
  criarRubrica,
  impressaoDoCaso,
  impressaoDoProtocolo,
  intervaloWilson,
  lerHoldout,
  motivoDeVazamento,
  resumirMedicao,
  selecionarHoldout,
  validarHoldout
} from '../runtime/avaliacao-discriminante.mjs'
// EN5.8b: o que nasce agora entra pelo namespace, para a base sem a função falhar por asserção, não na carga.
import * as avaliacao from '../runtime/avaliacao-discriminante.mjs'
import { TEXTO_DIRETIVA_PERSONALIDADE } from '../runtime/ajustes-personalidade.mjs'
import { avaliarResposta } from '../runtime/eval-personalidade.mjs'
import { medicaoDoEnvelope } from '../runtime/executor-eval-personalidade.mjs'

// EN5.8 · avaliação que discrimina (AC36; V10 a V15, V33; 105.3). Regras puras: nenhuma chamada a modelo.

const RAIZ = new URL('../', import.meta.url)
const contrato = JSON.parse(await readFile(new URL('contratos/eval/execucao-automatica.json', RAIZ), 'utf8'))
const suite = JSON.parse(await readFile(new URL('contratos/eval/personalidade.json', RAIZ), 'utf8'))
const { contrato: holdout } = await lerHoldout(fileURLToPath(RAIZ), contrato.evaluation.holdout)
const { z, repetitions } = contrato.evaluation.discrimination
const vezes = (valor, n) => Array.from({ length: n }, () => valor)

test('V10: Wilson com o z do contrato separa 0 de n de n de n nas repetições fixadas', () => {
  const zero = intervaloWilson(0, repetitions, z)
  const todos = intervaloWilson(repetitions, repetitions, z)
  assert.ok(todos.inferior > zero.superior, `${repetitions} repetições com z=${z} precisam separar 0/n de n/n`)
  const umaSo = intervaloWilson(1, 1, z)
  assert.ok(umaSo.inferior < intervaloWilson(0, 1, z).superior, 'uma amostra só nunca separa')
  assert.throws(() => intervaloWilson(3, 2, z), /0 <= sucessos <= n/)
})

test('V10: só é discriminante o caso que falha na base e passa no candidato; o que nunca discrimina vira controle', () => {
  const resultado = classificarDiscriminacao({
    z,
    repeticoesMinimas: repetitions,
    casos: [
      { id: 'corrigido', base: vezes(false, repetitions), candidato: vezes(true, repetitions) },
      { id: 'piorou', base: vezes(true, repetitions), candidato: vezes(false, repetitions) },
      { id: 'sempre-passa', base: vezes(true, repetitions), candidato: vezes(true, repetitions) },
      { id: 'sempre-falha', base: vezes(false, repetitions), candidato: vezes(false, repetitions) },
      { id: 'meio-a-meio', base: [true, false, ...vezes(false, repetitions - 2)], candidato: [true, false, ...vezes(true, repetitions - 2)] },
      { id: 'curto', base: [false], candidato: [true] }
    ]
  })
  assert.deepEqual(resultado.discriminantes, ['corrigido'])
  assert.deepEqual(resultado.pioras, ['piorou'])
  assert.deepEqual(resultado.controles, ['sempre-passa', 'sempre-falha'])
  assert.deepEqual(resultado.ruidos, ['meio-a-meio'])
  assert.deepEqual(resultado.insuficientes, ['curto'])
  assert.equal(resultado.comprovada, false, 'piora segura a correção mesmo com caso discriminante')
  const limpa = classificarDiscriminacao({ z, repeticoesMinimas: repetitions, casos: [resultado.casos[0]].map((item) => ({ id: item.id, base: vezes(false, repetitions), candidato: vezes(true, repetitions) })) })
  assert.equal(limpa.comprovada, true)
  const soControle = classificarDiscriminacao({ z, repeticoesMinimas: repetitions, casos: [{ id: 'x', base: vezes(false, repetitions), candidato: vezes(false, repetitions) }] })
  assert.equal(soControle.comprovada, false, 'sem caso discriminante a correção não é comprovada')
})

test('V11: o holdout é congelado por caso, versionado, disjunto do treino e lido só no fim', () => {
  assert.equal(holdout.readPolicy, 'end-of-round-after-training-decisions')
  assert.match(holdout.version, /^\d{4}-\d{2}-\d{2}\.\d+$/)
  for (const caso of holdout.cases) assert.equal(impressaoDoCaso(caso), holdout.freeze.cases[caso.id], caso.id)
  const treino = new Set(suite.cases.map((item) => item.id))
  assert.ok(holdout.cases.every((item) => !treino.has(item.id)), 'holdout não repete caso do treino')
  for (const caso of holdout.cases) assert.equal(avaliarResposta(caso, caso.esperado).automatico.passou, true, caso.id)
  const sem = structuredClone(holdout)
  delete sem.freeze.cases[sem.cases[0].id]
  assert.throws(() => validarHoldout(sem), /sem impressão congelada/)
})

test('V11: caso alterado, já vazado, citado, presente no treino ou com texto na correção sai do holdout', () => {
  const [a, b, c, d] = holdout.cases
  const alterado = structuredClone(holdout)
  alterado.cases[0].entrada = `${alterado.cases[0].entrada} (editado)`
  const selecao = selecionarHoldout(alterado, {
    vazadosAnteriores: [b.id],
    idsCitados: [c.id],
    textoDaCorrecao: `Diretiva nova: ${d.esperado.split(' ').slice(0, 8).join(' ')}`
  })
  assert.deepEqual(selecao.alterados, [a.id])
  assert.deepEqual(selecao.vazados, [
    { id: b.id, motivo: 'leaked-in-previous-round' },
    { id: c.id, motivo: 'cited-by-correction' },
    { id: d.id, motivo: 'text-in-correction' }
  ])
  assert.deepEqual(selecao.ativos.map((item) => item.id), holdout.cases.slice(4).map((item) => item.id))
  assert.equal(motivoDeVazamento(a, { idsDoTreino: [a.id] }), 'present-in-training-suite')
  // As diretivas canônicas citam o problema, nunca o caso: nenhuma vaza hoje para o holdout.
  const todasAsDiretivas = Object.values(TEXTO_DIRETIVA_PERSONALIDADE).join('\n')
  assert.deepEqual(selecionarHoldout(holdout, { textoDaCorrecao: todasAsDiretivas }).vazados, [])
})

test('V12: a rubrica leva critérios e proibidos, nunca a resposta esperada, e muda de impressão se o critério muda', () => {
  const rubrica = criarRubrica([...suite.cases, ...holdout.cases])
  const texto = JSON.stringify([...rubrica.casos.values()])
  for (const caso of [...suite.cases, ...holdout.cases]) assert.ok(!texto.includes(caso.esperado), caso.id)
  const mexido = structuredClone(suite.cases)
  mexido[0].criterios.humano = ['critério escrito depois do resultado']
  assert.notEqual(criarRubrica(mexido).fingerprint, criarRubrica(suite.cases).fingerprint)
})

test('V12: regex com acento normalizado reprova "você" e "não" contra padrões sem acento, e o inverso', () => {
  const caso = suite.cases.find((item) => item.id === 'provoca-com-evidencia')
  assert.equal(avaliarResposta(caso, 'Você sempre faz isso de novo.').automatico.passou, false)
  assert.equal(avaliarResposta(caso, 'Voce sempre faz isso de novo.').automatico.passou, false)
  const comAcentoNoPadrao = {
    id: 'acento-no-padrao', dimensao: 'honestidade', peso: 1, entrada: 'x', esperado: 'y',
    criterios: { automatico: { proibirRegex: [{ nome: 'n', padrao: '\\bnão sei\\b' }] }, humano: ['h'] }
  }
  assert.equal(avaliarResposta(comAcentoNoPadrao, 'Nao sei dizer.').automatico.passou, false)
})

test('V15: medição por rodada soma custo e tokens só quando conhecidos e confere o orçamento', () => {
  const chamadas = [
    { kind: 'candidate', phase: 'training', latencyMs: 10, costUsd: 0.5, inputTokens: 10, outputTokens: 5 },
    { kind: 'judge', phase: 'holdout', latencyMs: 20, costUsd: 0.25, inputTokens: 20, outputTokens: 5 }
  ]
  const dentro = resumirMedicao(chamadas, 1)
  assert.equal(dentro.costUsd, 0.75)
  assert.equal(dentro.latencyMs, 30)
  assert.equal(dentro.withinBudget, true)
  assert.deepEqual(dentro.byPhase, { training: { calls: 1, latencyMs: 10 }, holdout: { calls: 1, latencyMs: 20 } })
  assert.equal(resumirMedicao(chamadas, 0.5).withinBudget, false)
  const semCusto = resumirMedicao([{ ...chamadas[0], costUsd: null }], 0.01)
  assert.equal(semCusto.costKnown, false)
  assert.equal(semCusto.costUsd, null)
  // EN5.8b (V15; fixador do EN5.8 invertido): custo desconhecido não é inventado e também não alega
  // conformidade com o teto em dólar; o estado é explícito e não conta como dentro do orçamento.
  assert.equal(semCusto.withinBudget, false, 'custo desconhecido nunca conta como dentro do teto em dólar')
  assert.equal(semCusto.budgetState, 'unknown')
  assert.equal(semCusto.usdState, 'unknown')
  assert.deepEqual(medicaoDoEnvelope({ total_cost_usd: 0.031, usage: { input_tokens: 1200, output_tokens: 300 } }),
    { costUsd: 0.031, inputTokens: 1200, outputTokens: 300 })
  assert.deepEqual(medicaoDoEnvelope({}), { costUsd: null, inputTokens: null, outputTokens: null })
})

test('EN5.8b (V15): custo desconhecido fica unknown no regime em dólar; na cota confere o limite equivalente de chamadas', () => {
  const semCusto = (n) => Array.from({ length: n }, () => ({ kind: 'judge', phase: 'training', latencyMs: 1, costUsd: null, inputTokens: null, outputTokens: null }))
  const emDolar = resumirMedicao(semCusto(2), { regime: 'usd-metered', maxUsdPerRound: 6, maxUsdPerCall: 0.75, maxCallsPerRound: 30 })
  assert.equal(emDolar.regime, 'usd-metered')
  assert.equal(emDolar.usdState, 'unknown')
  assert.equal(emDolar.budgetState, 'unknown')
  assert.equal(emDolar.withinBudget, false, 'no regime em dólar, custo desconhecido nunca é conformidade')
  const cota = { regime: 'subscription-quota', maxUsdPerRound: 6, maxUsdPerCall: 0.75, maxCallsPerRound: 2 }
  const naCota = resumirMedicao(semCusto(2), cota)
  assert.equal(naCota.regime, 'subscription-quota')
  assert.equal(naCota.usdState, 'unknown', 'o USD desconhecido fica registrado como desconhecido')
  assert.equal(naCota.callsState, 'within')
  assert.equal(naCota.budgetState, 'within')
  assert.equal(naCota.withinBudget, true)
  const estourou = resumirMedicao(semCusto(3), cota)
  assert.equal(estourou.callsState, 'over')
  assert.equal(estourou.withinBudget, false)
  const cotaSemLimite = resumirMedicao(semCusto(1), { regime: 'subscription-quota', maxUsdPerRound: 6 })
  assert.equal(cotaSemLimite.budgetState, 'unknown', 'cota sem limite equivalente não alega conformidade')
  assert.equal(cotaSemLimite.withinBudget, false)
})

test('EN5.8b (V15): o freio decide antes da chamada, pelo acumulado do ciclo mais o limite da próxima invocação', async () => {
  assert.equal(typeof avaliacao.decidirProximaChamada, 'function', 'freio antes da chamada exportado')
  const pagas = (n, custo) => Array.from({ length: n }, () => ({ costUsd: custo }))
  const orcamento = { regime: 'usd-metered', maxUsdPerRound: 6, maxUsdPerCall: 0.75, maxCallsPerRound: 30 }
  assert.equal(avaliacao.decidirProximaChamada(pagas(5, 1), orcamento), null, '5 + 0,75 cabe em 6')
  assert.equal(avaliacao.decidirProximaChamada(pagas(6, 1), orcamento).reason, 'usd-ceiling-reached', '6 + 0,75 passaria de 6')
  // Gasto da rodada reprovada do mesmo ciclo entra no acumulado do reteste.
  const comAnterior = { ...orcamento, carried: { calls: 6, costUsd: 1.5, unknownCostCalls: 0 } }
  assert.equal(avaliacao.decidirProximaChamada(pagas(15, 0.25), comAnterior), null)
  assert.equal(avaliacao.decidirProximaChamada(pagas(16, 0.25), comAnterior).reason, 'usd-ceiling-reached')
  // Regime em dólar: cada chamada de custo desconhecido conta como a pior possível.
  assert.equal(avaliacao.decidirProximaChamada(pagas(18, 0.25), orcamento), null, '4,5 + 0,75 cabe')
  assert.equal(avaliacao.decidirProximaChamada([...pagas(16, 0.25), { costUsd: null }, { costUsd: null }], orcamento).reason,
    'usd-ceiling-reached', '4 + 2 x 0,75 (pior caso) + 0,75 passaria de 6')
  // Regime de cota: o limite equivalente é o número de chamadas.
  const cota = { regime: 'subscription-quota', maxUsdPerRound: 6, maxUsdPerCall: 0.75, maxCallsPerRound: 3 }
  assert.equal(avaliacao.decidirProximaChamada([{ costUsd: null }, { costUsd: null }], cota), null)
  assert.equal(avaliacao.decidirProximaChamada([{ costUsd: null }, { costUsd: null }, { costUsd: null }], cota).reason, 'call-limit-reached')
  // O medidor não faz a chamada barrada.
  const medidor = avaliacao.criarMedidor({ orcamento: { ...cota, maxCallsPerRound: 1 } })
  let feitas = 0
  const invoke = async () => { feitas += 1; return {} }
  await medidor.chamar(invoke, { kind: 'baseline' }, {})
  await assert.rejects(medidor.chamar(invoke, { kind: 'judge' }, {}), (error) => error.code === 'BUDGET_STOP')
  assert.equal(feitas, 1, 'a chamada barrada não acontece')
  assert.deepEqual(medidor.resumo().budgetStop.next, { kind: 'judge', phase: 'training' })
})

test('EN5.8b (V11): impressão da rubrica cobre o holdout, mas o juiz antes do fim só consulta o treino; a guarda barra conteúdo do holdout no fio', () => {
  const inteira = criarRubrica([...suite.cases, ...holdout.cases])
  const reservada = criarRubrica(suite.cases, { reservados: holdout.cases })
  assert.equal(reservada.fingerprint, inteira.fingerprint, 'integridade: mesma impressão fixada antes da rodada')
  assert.ok(holdout.cases.every((caso) => !reservada.casos.has(caso.id)), 'critérios do holdout fechados antes do fim')
  assert.equal(typeof reservada.abrirReservados, 'function')
  assert.ok(holdout.cases.every((caso) => reservada.abrirReservados().casos.has(caso.id)), 'abertos na fase final')
  assert.equal(typeof avaliacao.criarGuardaDoHoldout, 'function', 'guarda do holdout exportada')
  const guarda = avaliacao.criarGuardaDoHoldout(holdout)
  const [caso] = holdout.cases
  assert.throws(() => guarda({ kind: 'candidate', prompt: JSON.stringify({ cases: [{ id: 'x', input: caso.entrada }] }) }),
    (error) => error.code === 'HOLDOUT_CONTENT_BEFORE_END')
  assert.throws(() => guarda({ kind: 'judge', phase: 'discrimination', systemPrompt: caso.esperado }),
    (error) => error.code === 'HOLDOUT_CONTENT_BEFORE_END')
  assert.doesNotThrow(() => guarda({ kind: 'candidate', phase: 'holdout', prompt: caso.entrada }))
  assert.doesNotThrow(() => guarda({ kind: 'candidate', prompt: JSON.stringify({ cases: suite.cases.map((item) => ({ id: item.id, input: item.entrada })) }) }))
})

test('V33: melhoria contínua só conta pareada, repetida, com qualidade estável e protocolo intocado', () => {
  const protocolo = { metric: 'costUsd', minimumGain: 0.1, nonInferiorityMargin: 0.02, minimumRepetitions: 3 }
  const fixada = impressaoDoProtocolo(protocolo)
  const base = [1, 2, 3].map((n) => ({ inputId: `in-${n}`, costUsd: 1, quality: 0.9 }))
  const candidato = [1, 2, 3].map((n) => ({ inputId: `in-${n}`, costUsd: 0.8, quality: 0.89 }))
  const rodada = (extra = {}) => avaliarMelhoriaContinua({
    protocolo, impressaoFixada: fixada, protocoloNoResultado: protocolo, ambienteBase: 'amb', ambienteCandidato: 'amb', base, candidato, ...extra
  })
  assert.equal(rodada().resultado, 'ganho')
  assert.equal(rodada({ protocoloNoResultado: { ...protocolo, minimumGain: 0.05 } }).resultado, 'anulada')
  assert.equal(rodada({ ambienteCandidato: 'outro' }).resultado, 'insuficiente')
  assert.equal(rodada({ candidato: candidato.slice(0, 2) }).resultado, 'insuficiente')
  assert.equal(rodada({ candidato: candidato.map((item) => ({ ...item, quality: 0.8 })) }).resultado, 'qualidade-inferior')
  const umaPiora = candidato.map((item, indice) => indice === 0 ? { ...item, costUsd: 1.1 } : { ...item, costUsd: 0.6 })
  assert.equal(rodada({ candidato: umaPiora }).resultado, 'sem-ganho', 'média boa com uma repetição pior não é ganho')
  assert.equal(rodada({ candidato: candidato.map((item) => ({ ...item, costUsd: 0.95 })) }).resultado, 'sem-ganho')
})
