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
  assert.equal(semCusto.withinBudget, true, 'custo desconhecido não é inventado nem estoura')
  assert.deepEqual(medicaoDoEnvelope({ total_cost_usd: 0.031, usage: { input_tokens: 1200, output_tokens: 300 } }),
    { costUsd: 0.031, inputTokens: 1200, outputTokens: 300 })
  assert.deepEqual(medicaoDoEnvelope({}), { costUsd: null, inputTokens: null, outputTokens: null })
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
