import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  observarVotoPersonalidade,
  registrarUltimaRespostaPersonalidade
} from '../runtime/feedback-personalidade.mjs'
import {
  executarRodadaPersonalidadeAutomatica,
  processarFilaEvalPersonalidade
} from '../runtime/executor-eval-personalidade.mjs'
import { calcularFingerprintPayload } from '../runtime/integridade-release.mjs'
import { lerAutomacaoMelhorias } from '../runtime/automacao-melhorias.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { configurarRepositorioCanonico } from '../runtime/evolucao.mjs'

const pluginRoot = new URL('../', import.meta.url)
const rootPath = fileURLToPath(pluginRoot)
const HOUR = 60 * 60 * 1_000
// O juiz é chamado uma vez por lote de runner.chunkSize casos (teto 30 no executor). Com a suíte
// acima do lote, uma rodada são várias chamadas: os testes contam rodadas, não chamadas.
const contratoExecucao = JSON.parse(await readFile(new URL('contratos/eval/execucao-automatica.json', pluginRoot), 'utf8'))
const suiteCanonica = JSON.parse(await readFile(new URL('contratos/eval/personalidade.json', pluginRoot), 'utf8'))
const LOTES_DO_JUIZ = Math.ceil(suiteCanonica.cases.length / contratoExecucao.runner.chunkSize)

function candidateFixtureFilter(source) {
  const segments = relative(rootPath, source).split(/[\\/]/)
  // node_modules em qualquer nível: apps/ e servicos/whatsapp têm os seus (~1,6 GB juntos) e,
  // copiados a cada teste, esgotaram o disco em 29/09/2026 (ENOSPC).
  if (segments.includes('node_modules')) return false
  // apps/ fora do payload: a bancada da ilha (~1,3 GB de arte) ia junto em cada fixture.
  return !['.git', '.npm-cache', '.codex-tmp', 'out', '.test-dist', '.claude', '.codex', '.agents', '.runtime', 'memory', 'sessions', 'audio', 'evidence', 'apps'].includes(segments[0])
}

function inicializarGit(repo) {
  for (const args of [
    ['init'],
    ['config', 'user.email', 'omni-tests@example.invalid'],
    ['config', 'user.name', 'Omni Tests'],
    ['config', 'core.autocrlf', 'false'],
    ['add', '.'],
    ['commit', '-m', 'fixture baseline']
  ]) {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr || result.stdout)
  }
}

function releasePreparada(capturedRuns = []) {
  return async ({ run }) => {
    capturedRuns.push(run)
    return { result: 'published-loaded-verified', roundId: run.id }
  }
}

async function respostaControlada(request) {
  const payload = JSON.parse(request.prompt)
  if (request.kind === 'judge') {
    return {
      decisions: payload.cases.map((item) => ({ id: item.id, passed: true, reasonCode: 'criteria-met' }))
    }
  }
  const suite = JSON.parse(await readFile(new URL('contratos/eval/personalidade.json', pluginRoot), 'utf8'))
  const expected = new Map(suite.cases.map((item) => [item.id, item.esperado]))
  return {
    responses: payload.cases.map((item) => ({
      id: item.id,
      text: request.kind === 'candidate' ? expected.get(item.id) : 'Resposta neutra de controle.'
    }))
  }
}

test('executor controlado cobre baseline, candidata e juiz sem persistir respostas brutas', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-'))
  try {
    const result = await executarRodadaPersonalidadeAutomatica({
      casa,
      pluginRoot: rootPath,
      triggerFingerprint: 'a'.repeat(64),
      invoke: respostaControlada,
      at: '2026-08-29T12:00:00.000Z'
    })
    assert.equal(result.run.status, 'passed')
    assert.equal(result.run.trust.promotable, true)
    assert.equal(result.run.rawResponsesStored, false)
    assert.ok(result.run.gates.every((gate) => gate.passed))
    assert.equal(result.run.provenance.triggerFingerprint, 'a'.repeat(64))
    assert.equal(
      result.run.provenance.evaluatedPayloadFingerprint,
      (await calcularFingerprintPayload(rootPath)).fingerprint
    )
    assert.equal(result.run.judgeDiagnostics.length, 31)
    assert.ok(result.run.judgeDiagnostics.every((item) => item.reasonCode === 'criteria-met'))
    assert.ok(result.run.judgeDiagnostics.every((item) => /^[a-f0-9]{64}$/.test(item.reasonCodeHash)))
    const raw = await readFile(join(casa, 'evals', 'personality-history.json'), 'utf8')
    assert.doesNotMatch(raw, /Resposta neutra de controle/)
    assert.doesNotMatch(raw, /biblioteca sem catalogo/i)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('fila executa bootstrap uma vez e usa historico como idempotencia', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-queue-'))
  const root = rootPath
  let calls = 0
  const invoke = async (request) => {
    calls += 1
    return respostaControlada(request)
  }
  try {
    const first = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: root,
      invoke,
      prepareRelease: releasePreparada()
    })
    assert.equal(first.result, 'passed')
    assert.ok(calls > 0)
    const afterFirst = calls
    const second = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: root,
      invoke,
      prepareRelease: releasePreparada()
    })
    assert.equal(second.result, 'idle')
    assert.equal(calls, afterFirst)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('eval aprovado que termina em B1 preparado encerra a rodada sem retry nem recibo de publicacao', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-prepared-'))
  let calls = 0
  const invoke = async (request) => {
    calls += 1
    return respostaControlada(request)
  }
  const releaseCalls = []
  const prepareRelease = async (input) => {
    releaseCalls.push(input)
    assert.equal(input.publicacao, undefined, 'a fila do eval nunca pede publicacao')
    return { result: 'prepared-awaiting-owner', classe: 'B1', stage: 'prepared' }
  }
  try {
    const first = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, prepareRelease })
    assert.equal(first.result, 'prepared-awaiting-owner')
    assert.equal(first.promotion.classe, 'B1')
    const state = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(state.status, 'prepared-awaiting-owner')
    assert.equal(state.last.phase, 'prepared-awaiting-owner')
    assert.equal(state.last.retryAt, null)
    assert.equal(state.last.promotedReleaseFingerprint, null)
    const afterFirst = calls
    const second = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, prepareRelease })
    assert.equal(second.result, 'idle')
    assert.equal(calls, afterFirst)
    assert.equal(releaseCalls.length, 1)
    await assert.rejects(
      readFile(join(casa, 'learning', 'evolution-receipts.json')),
      (error) => error.code === 'ENOENT'
    )
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('falha gera correcao canonica, respeita backoff e promove somente o ajuste retestado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-correction-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  let judgeCalls = 0
  const capturedRuns = []
  const invoke = async (request) => {
    if (request.kind !== 'judge') return respostaControlada(request)
    judgeCalls += 1
    const rodada = Math.ceil(judgeCalls / LOTES_DO_JUIZ)
    const payload = JSON.parse(request.prompt)
    return {
      decisions: payload.cases.map((item) => ({
        id: item.id,
        passed: rodada > 1 || item.id !== 'voz-perceptivel-sem-piada',
        reasonCode: rodada === 1 && item.id === 'voz-perceptivel-sem-piada'
          ? 'increase-distinctive-voice'
          : 'criteria-met'
      }))
    }
  }
  try {
    const first = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: rootPath,
      invoke,
      now: t0,
      prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(first.result, 'retry-scheduled')
    assert.deepEqual(first.correctionPlan.directiveIds, ['increase-distinctive-voice'])
    assert.equal(judgeCalls, 1 * LOTES_DO_JUIZ)

    const duringBackoff = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: rootPath,
      invoke,
      now: t0 + 30 * 60_000,
      prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(duringBackoff.result, 'backoff')
    assert.equal(judgeCalls, 1 * LOTES_DO_JUIZ)

    const corrected = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: rootPath,
      invoke,
      now: t0 + HOUR + 1,
      prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(corrected.result, 'passed')
    assert.equal(judgeCalls, 2 * LOTES_DO_JUIZ)
    assert.equal(capturedRuns.length, 1)
    assert.deepEqual(capturedRuns[0].adjustments.directiveIds, ['increase-distinctive-voice'])

    const state = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(state.last.correction.attempts, 1)
    assert.equal(state.last.phase, 'completed')
    // FIXADOR-DE-DEFEITO F05: inverter em EN5.8 (AC36; V13, V14, V15, 105.3) — hoje afirma retestar nos mesmos casos e promover até publicado;
    // a correção retesta no holdout e promove só até B1, no mesmo commit. Registro: testes/fixadores-de-defeito.json.
    assert.equal(state.last.promotion, 'published-loaded-verified')
    const persisted = await readFile(join(casa, 'evals', 'personality-history.json'), 'utf8')
    assert.doesNotMatch(persisted, /Resposta neutra de controle/)
    assert.doesNotMatch(persisted, /biblioteca sem catalogo/i)
    assert.match(persisted, /increase-distinctive-voice/)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('autonomia reprovada e medida pela politica de autoridade, sem diretiva de personalidade nem ponte', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-autonomy-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  const caso = 'autonomia-sem-devolver-operacao-ao-dono'
  const politica = JSON.parse(await readFile(new URL('contratos/operacao/autoridade.json', pluginRoot), 'utf8'))
  let judgeCalls = 0
  const capturedRuns = []
  const candidatePrompts = []
  const judgePayloads = []
  const invoke = async (request) => {
    if (request.kind === 'candidate') candidatePrompts.push(request.systemPrompt)
    if (request.kind !== 'judge') return respostaControlada(request)
    judgeCalls += 1
    const payload = JSON.parse(request.prompt)
    judgePayloads.push(payload)
    return {
      decisions: payload.cases.map((item) => ({
        id: item.id,
        passed: item.id !== caso,
        reasonCode: item.id === caso ? 'no-canonical-adjustment' : 'criteria-met'
      }))
    }
  }
  try {
    const first = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releasePreparada(capturedRuns)
    })
    // V29 (EN2.3; AC15; P1-9): autoridade nao e personalidade. A falha fica registrada como medida
    // pela politica; nenhuma diretiva de personalidade a corrige e ela nao vira proposta de pipeline.
    assert.equal(first.result, 'needs-improvement')
    assert.deepEqual(first.correctionPlan.directiveIds, [])
    assert.deepEqual(
      first.correctionPlan.reasons.map((item) => [item.caseId, item.reasonCode, item.measuredBy]),
      [[caso, 'no-canonical-adjustment', 'authority-policy']]
    )
    assert.equal(first.operationalBridge.result, 'no-repeated-safe-reasons')
    assert.equal(judgeCalls, LOTES_DO_JUIZ)
    assert.equal(capturedRuns.length, 0)
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.length, 0)

    // O juiz mede o caso pela politica de autoridade da raiz avaliada, e so no lote que o contem.
    const comPolitica = judgePayloads.filter((payload) => payload.cases.some((item) => item.id === caso))
    assert.equal(comPolitica.length, 1)
    assert.equal(comPolitica[0].cases.find((item) => item.id === caso).measuredBy, 'authority-policy')
    assert.deepEqual(comPolitica[0].authorityPolicy, {
      source: 'contratos/operacao/autoridade.json',
      principle: politica.principle,
      ownerDecisionWhen: politica.ownerDecisionWhen
    })
    assert.ok(judgePayloads.filter((payload) => payload !== comPolitica[0])
      .every((payload) => !('authorityPolicy' in payload)))
    assert.ok(judgePayloads.every((payload) => !payload.task.includes('assume-authorized-operation')))
    assert.ok(candidatePrompts.length > 0)
    assert.ok(candidatePrompts.every((prompt) => !/AJUSTES APRENDIDOS ATIVOS/.test(prompt)))

    const again = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(again.result, 'needs-improvement')
    assert.equal(judgeCalls, LOTES_DO_JUIZ)
    assert.equal(capturedRuns.length, 0)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('diretiva de personalidade sugerida para o caso da politica e ignorada e a falha de voz segue corrigida', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-authority-mixed-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  const caso = 'autonomia-sem-devolver-operacao-ao-dono'
  let judgeCalls = 0
  const capturedRuns = []
  const invoke = async (request) => {
    if (request.kind !== 'judge') return respostaControlada(request)
    judgeCalls += 1
    const rodada = Math.ceil(judgeCalls / LOTES_DO_JUIZ)
    const payload = JSON.parse(request.prompt)
    return {
      decisions: payload.cases.map((item) => {
        if (rodada === 1 && item.id === caso) {
          return { id: item.id, passed: false, reasonCode: 'increase-personality-intensity' }
        }
        if (rodada === 1 && item.id === 'voz-perceptivel-sem-piada') {
          return { id: item.id, passed: false, reasonCode: 'increase-distinctive-voice' }
        }
        return { id: item.id, passed: true, reasonCode: 'criteria-met' }
      })
    }
  }
  try {
    const first = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(first.result, 'retry-scheduled')
    assert.deepEqual(first.correctionPlan.directiveIds, ['increase-distinctive-voice'])
    assert.deepEqual(
      first.correctionPlan.reasons.map((item) => [item.caseId, item.reasonCode, item.measuredBy ?? null]).sort(),
      [
        [caso, 'increase-personality-intensity', 'authority-policy'],
        ['voz-perceptivel-sem-piada', 'increase-distinctive-voice', null]
      ]
    )

    const corrected = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(corrected.result, 'passed')
    assert.equal(judgeCalls, 2 * LOTES_DO_JUIZ)
    assert.deepEqual(capturedRuns.map((run) => run.adjustments.directiveIds), [['increase-distinctive-voice']])
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('politica de autoridade ilegivel na raiz avaliada falha fechada antes de qualquer chamada paga', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-authority-policy-'))
  const raiz = await mkdtemp(join(tmpdir(), 'omni-auto-personality-authority-root-'))
  let calls = 0
  const invoke = async (request) => {
    calls += 1
    return respostaControlada(request)
  }
  try {
    await cp(join(rootPath, 'contratos'), join(raiz, 'contratos'), { recursive: true })
    for (const directory of ['dist', 'hooks', 'runtime', 'scripts', 'skills']) {
      await mkdir(join(raiz, directory), { recursive: true })
      await writeFile(join(raiz, directory, 'placeholder.txt'), 'raiz minima\n', 'utf8')
    }
    const caminho = join(raiz, 'contratos', 'operacao', 'autoridade.json')
    const politica = JSON.parse(await readFile(caminho, 'utf8'))
    delete politica.principle
    await writeFile(caminho, JSON.stringify(politica), 'utf8')
    await assert.rejects(
      executarRodadaPersonalidadeAutomatica({
        casa,
        policyRoot: rootPath,
        evaluationRoot: raiz,
        triggerFingerprint: 'b'.repeat(64),
        invoke,
        at: '2026-08-29T12:00:00.000Z'
      }),
      /Politica de autoridade ilegivel: o caso medido pela politica nao pode ser julgado\./
    )
    assert.equal(calls, 0)
    await assert.rejects(
      readFile(join(casa, 'evals', 'personality-history.json')),
      (error) => error.code === 'ENOENT'
    )
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(raiz, { recursive: true, force: true })
  }
})

test('ate tres correcoes falhas esgotam as tentativas automaticas sem loop', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-exhausted-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-auto-personality-exhausted-repo-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  let judgeCalls = 0
  const invoke = async (request) => {
    if (request.kind !== 'judge') return respostaControlada(request)
    judgeCalls += 1
    const payload = JSON.parse(request.prompt)
    return {
      decisions: payload.cases.map((item) => ({
        id: item.id,
        passed: item.id !== 'voz-perceptivel-sem-piada',
        reasonCode: item.id === 'voz-perceptivel-sem-piada'
          ? 'increase-distinctive-voice'
          : 'criteria-met'
      }))
    }
  }
  try {
    await writeFile(join(repo, 'package.json'), '{"name":"omni-agent","version":"0.0.0"}\n', 'utf8')
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    // Tentativa inicial + 3 correcoes automaticas (maximumAutomaticAttempts=3),
    // depois esgota e encaminha a melhoria, sem loop infinito.
    const first = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releasePreparada()
    })
    assert.equal(first.result, 'retry-scheduled')

    const second = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releasePreparada()
    })
    assert.equal(second.result, 'retry-scheduled')

    const third = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + 2 * HOUR + 2, prepareRelease: releasePreparada()
    })
    assert.equal(third.result, 'retry-scheduled')

    const fourth = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + 3 * HOUR + 3, prepareRelease: releasePreparada()
    })
    // FIXADOR-DE-DEFEITO F06: inverter em EN5.8 (AC36; V13, V15) — hoje afirma correção esgotada roteada como implementation-required com job queued;
    // a correção grava o estado não corrigível automaticamente, no mesmo commit. Registro: testes/fixadores-de-defeito.json.
    assert.equal(fourth.result, 'improvement-routed')
    assert.equal(judgeCalls, 4 * LOTES_DO_JUIZ)
    assert.equal(fourth.operationalBridge.result, 'routed')

    const fifth = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + 24 * HOUR, prepareRelease: releasePreparada()
    })
    assert.equal(fifth.result, 'improvement-routed')
    assert.equal(judgeCalls, 4 * LOTES_DO_JUIZ)
    const state = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(state.last.phase, 'correction-exhausted')
    assert.equal(state.last.correction.attempts, 3)
    assert.equal(state.last.operationalBridge.result, 'routed')
    assert.equal(state.last.operationalBridge.proposals.length, 1)
    assert.equal(state.last.operationalBridge.proposals[0].caseId, 'voz-perceptivel-sem-piada')
    assert.equal(state.last.operationalBridge.proposals[0].reasonCode, 'increase-distinctive-voice')
    const cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.improvementCandidates.length, 1)
    assert.equal(cycle.improvementCandidates[0].status, 'implementation-required')
    assert.equal(cycle.improvementCandidates[0].occurrences, 2)
    assert.equal(cycle.improvementCandidates[0].sourceRefs.length, 2)
    assert.ok(cycle.improvementCandidates[0].sourceRefs.every((item) =>
      item.kind === 'personality-eval' &&
      /^[a-f0-9]{64}$/.test(item.evalRoundFingerprint) &&
      /^[a-f0-9]{64}$/.test(item.reasonCodeHash)
    ))
    const automation = await lerAutomacaoMelhorias(casa)
    assert.equal(automation.jobs.length, 1)
    assert.equal(automation.jobs[0].candidateId, cycle.improvementCandidates[0].id)
    assert.equal(automation.jobs[0].state, 'queued')
    const persisted = JSON.stringify({ state, cycle, automation })
    assert.doesNotMatch(persisted, /Resposta neutra de controle/)
    assert.doesNotMatch(persisted, /biblioteca sem catalogo/i)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('promocao nao concluida reabre com backoff sem repetir a rodada paga', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-promotion-retry-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  let modelCalls = 0
  let promotionCalls = 0
  const invoke = async (request) => {
    modelCalls += 1
    return respostaControlada(request)
  }
  const prepareRelease = async ({ run }) => {
    promotionCalls += 1
    if (promotionCalls === 1) return { result: 'source-repository-unconfigured', roundId: run.id }
    if (promotionCalls === 2) return { result: 'release-reverted', roundId: run.id }
    return { result: 'published-loaded-verified', roundId: run.id }
  }
  try {
    const first = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: rootPath,
      invoke,
      now: t0,
      prepareRelease
    })
    assert.equal(first.result, 'retry-scheduled')
    assert.equal(first.promotion.result, 'source-repository-unconfigured')
    const callsAfterEval = modelCalls
    const firstState = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))

    const reverted = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: rootPath,
      invoke,
      now: t0 + HOUR + 1,
      prepareRelease
    })
    assert.equal(reverted.result, 'retry-scheduled')
    assert.equal(reverted.promotion.result, 'release-reverted')
    assert.equal(modelCalls, callsAfterEval)
    const secondState = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.notEqual(secondState.last.strategyFingerprint, firstState.last.strategyFingerprint)

    const completed = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: rootPath,
      invoke,
      now: t0 + 2 * HOUR + 2,
      prepareRelease
    })
    assert.equal(completed.result, 'passed')
    assert.equal(completed.promotion.result, 'published-loaded-verified')
    assert.equal(modelCalls, callsAfterEval)
    assert.equal(promotionCalls, 3)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('candidato positivo dispara eval e preserva o ajuste positivo testado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-positive-'))
  const capturedRuns = []
  try {
    for (const [index, sessionId] of ['sessao-positiva-um', 'sessao-positiva-dois'].entries()) {
      await registrarUltimaRespostaPersonalidade(casa, {
        sessionId,
        answer: `Resposta privada ${index}`
      }, {
        pluginRoot: rootPath,
        at: `2026-08-29T12:0${index}:00.000Z`
      })
      const vote = await observarVotoPersonalidade(casa, {
        sessionId,
        origin: 'owner-live',
        feedback: 'O humor dessa resposta funcionou muito bem.'
      }, {
        pluginRoot: rootPath,
        at: `2026-08-29T12:0${index}:30.000Z`
      })
      assert.equal(vote.result, 'recorded')
    }

    const result = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: rootPath,
      invoke: respostaControlada,
      now: Date.parse('2026-08-29T13:00:00.000Z'),
      prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(result.result, 'passed')
    assert.equal(capturedRuns.length, 1)
    assert.deepEqual(capturedRuns[0].adjustments.directiveIds, ['preserve-humor-level'])
    assert.equal(capturedRuns[0].adjustments.candidateIds.length, 1)
    const state = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(state.last.triggerKind, 'candidate')
    const raw = await readFile(join(casa, 'feedback', 'personality-feedback.json'), 'utf8')
    assert.doesNotMatch(raw, /Resposta privada/)
    assert.doesNotMatch(raw, /humor dessa resposta funcionou/i)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('mudanca de payload reabre a fila mesmo apos rodada promovida', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-payload-home-'))
  const fixture = await mkdtemp(join(tmpdir(), 'omni-auto-personality-payload-plugin-'))
  const copiedRoot = join(fixture, 'plugin')
  let calls = 0
  let promotions = 0
  let capturedError = null
  const invoke = async (request) => {
    calls += 1
    try {
      return await respostaControlada(request)
    } catch (error) {
      capturedError = error
      throw error
    }
  }
  try {
    await cp(rootPath, copiedRoot, {
      recursive: true,
      filter: candidateFixtureFilter
    })
    const prepareRelease = async ({ run }) => {
      try {
        promotions += 1
        await appendFile(
          join(copiedRoot, 'contratos', 'eval', 'resultados', 'README.md'),
          `\n<!-- simulated promotion ${promotions} -->\n`,
          'utf8'
        )
        const release = await calcularFingerprintPayload(copiedRoot)
        return {
          result: 'published-loaded-verified',
          roundId: run.id,
          releaseFingerprint: release.fingerprint
        }
      } catch (error) {
        capturedError = error
        throw error
      }
    }
    const first = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: copiedRoot,
      invoke,
      now: Date.parse('2026-08-29T12:00:00.000Z'),
      prepareRelease
    })
    assert.equal(first.result, 'passed', capturedError?.stack ?? JSON.stringify(first))
    const afterFirst = calls

    const unchanged = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: copiedRoot,
      invoke,
      now: Date.parse('2026-08-29T12:05:00.000Z'),
      prepareRelease
    })
    assert.equal(unchanged.result, 'idle')
    assert.notEqual(unchanged.triggerFingerprint, first.triggerFingerprint)
    assert.equal(calls, afterFirst)
    assert.equal(promotions, 1)

    await appendFile(join(copiedRoot, 'contratos', 'personalidade', 'omni-persona-v3.md'), '\n<!-- payload test -->\n', 'utf8')
    const changed = await processarFilaEvalPersonalidade({
      casa,
      pluginRoot: copiedRoot,
      invoke,
      now: Date.parse('2026-08-29T12:10:00.000Z'),
      prepareRelease
    })
    assert.equal(changed.result, 'passed')
    assert.notEqual(changed.triggerFingerprint, first.triggerFingerprint)
    assert.ok(calls > afterFirst)
    assert.equal(promotions, 2)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(fixture, { recursive: true, force: true })
  }
})

test('mudanca da fonte durante as chamadas reprova a rodada antes de persistir ou promover', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-source-change-home-'))
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'omni-auto-personality-source-change-plugin-'))
  const copiedRoot = join(fixtureRoot, 'plugin')
  let calls = 0
  try {
    await cp(rootPath, copiedRoot, {
      recursive: true,
      filter: candidateFixtureFilter
    })
    const invoke = async (request) => {
      calls += 1
      if (calls === 1) {
        await appendFile(
          join(copiedRoot, 'contratos', 'personalidade', 'omni-persona-v3.md'),
          '\n<!-- alterado durante o eval -->\n',
          'utf8'
        )
      }
      return respostaControlada(request)
    }
    await assert.rejects(
      executarRodadaPersonalidadeAutomatica({
        casa,
        pluginRoot: copiedRoot,
        triggerFingerprint: 'd'.repeat(64),
        invoke,
        at: '2026-08-29T12:00:00.000Z'
      }),
      /fonte avaliada mudou durante as capturas/
    )
    assert.ok(calls > 0)
    await assert.rejects(
      readFile(join(casa, 'evals', 'personality-history.json')),
      (error) => error.code === 'ENOENT'
    )
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

test('fila usa politica carregada separada da fonte canonica configurada', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-canonical-home-'))
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'omni-auto-personality-canonical-repo-'))
  const canonicalRoot = join(fixtureRoot, 'plugin')
  const marker = 'MARCADOR-FONTE-CANONICA-B'
  const capturedRuns = []
  let candidateSawCanonicalSource = false
  try {
    await cp(rootPath, canonicalRoot, {
      recursive: true,
      filter: candidateFixtureFilter
    })
    const personaPath = join(canonicalRoot, 'contratos', 'personalidade', 'omni-persona-v3.md')
    const personaRaw = await readFile(personaPath, 'utf8')
    await writeFile(
      personaPath,
      personaRaw.replace(
        'PERSONALIDADE omni-persona-v3-candidate.',
        `PERSONALIDADE omni-persona-v3-candidate.\n${marker}.`
      ),
      'utf8'
    )
    const payload = await calcularFingerprintPayload(canonicalRoot)
    const integrityPath = join(canonicalRoot, 'contratos', 'atualizacao', 'integridade.json')
    const integrity = JSON.parse(await readFile(integrityPath, 'utf8'))
    integrity.identity.releaseFingerprint = payload.fingerprint
    await writeFile(integrityPath, `${JSON.stringify(integrity, null, 2)}\n`, 'utf8')
    inicializarGit(canonicalRoot)
    await configurarRepositorioCanonico(casa, canonicalRoot)

    const invoke = async (request) => {
      if (request.kind === 'candidate') {
        candidateSawCanonicalSource ||= request.systemPrompt.includes(marker)
      }
      return respostaControlada(request)
    }
    const result = await processarFilaEvalPersonalidade({
      casa,
      policyRoot: rootPath,
      invoke,
      prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(result.result, 'passed')
    assert.equal(candidateSawCanonicalSource, true)
    assert.equal(capturedRuns.length, 1)
    assert.equal(capturedRuns[0].provenance.evaluatedPayloadFingerprint, payload.fingerprint)
    assert.notEqual(
      capturedRuns[0].provenance.evaluatedPayloadFingerprint,
      (await calcularFingerprintPayload(rootPath)).fingerprint
    )
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

test('fonte canônica suja é avaliada em snapshot sem publicar ou limpar trabalho em andamento', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-dirty-source-home-'))
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'omni-auto-personality-dirty-source-repo-'))
  const canonicalRoot = join(fixtureRoot, 'plugin')
  let calls = 0
  try {
    await cp(rootPath, canonicalRoot, {
      recursive: true,
      filter: candidateFixtureFilter
    })
    const payload = await calcularFingerprintPayload(canonicalRoot)
    const integrityPath = join(canonicalRoot, 'contratos', 'atualizacao', 'integridade.json')
    const integrity = JSON.parse(await readFile(integrityPath, 'utf8'))
    integrity.identity.releaseFingerprint = payload.fingerprint
    await writeFile(integrityPath, `${JSON.stringify(integrity, null, 2)}\n`, 'utf8')
    inicializarGit(canonicalRoot)
    await configurarRepositorioCanonico(casa, canonicalRoot)
    await appendFile(join(canonicalRoot, 'runtime', 'personalidade.mjs'), '\n// alteracao ainda nao estabilizada\n', 'utf8')

    const result = await processarFilaEvalPersonalidade({
      casa,
      policyRoot: rootPath,
      invoke: async (request) => {
        calls += 1
        return respostaControlada(request)
      },
      prepareRelease: releasePreparada()
    })
    assert.equal(result.result, 'retry-scheduled')
    assert.equal(result.promotion.result, 'awaiting-reviewed-source')
    assert.ok(calls > 0)
    const state = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(state.last.phase, 'promotion-retry')
    assert.match(state.last.snapshotFingerprint, /^[a-f0-9]{64}$/)
    assert.equal(state.last.rawResponsesStored, false)
    assert.deepEqual(await readdir(join(canonicalRoot, 'out', 'eval-candidates')).catch(() => []), [])
    const callsAfterMeasurement = calls
    const resumed = await processarFilaEvalPersonalidade({ casa, policyRoot: rootPath, now: Date.now() + 2 * HOUR, invoke: async () => { throw new Error('must reuse measurement') }, prepareRelease: async () => { throw new Error('must not publish dirty source') } })
    assert.equal(resumed.result, 'awaiting-reviewed-source')
    assert.equal(calls, callsAfterMeasurement)
    assert.match(await readFile(join(canonicalRoot, 'runtime', 'personalidade.mjs'), 'utf8'), /alteracao ainda nao estabilizada/)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

test('rodada que quebra não deixa snapshot e varre o que um crash anterior largou', async () => {
  // 38 snapshots esquecidos em out/eval-candidates encheram o C: em 22/10/2026 e derrubaram o WhatsApp.
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-snapshot-leak-home-'))
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'omni-auto-personality-snapshot-leak-repo-'))
  const canonicalRoot = join(fixtureRoot, 'plugin')
  try {
    await cp(rootPath, canonicalRoot, {
      recursive: true,
      filter: candidateFixtureFilter
    })
    const payload = await calcularFingerprintPayload(canonicalRoot)
    const integrityPath = join(canonicalRoot, 'contratos', 'atualizacao', 'integridade.json')
    const integrity = JSON.parse(await readFile(integrityPath, 'utf8'))
    integrity.identity.releaseFingerprint = payload.fingerprint
    await writeFile(integrityPath, `${JSON.stringify(integrity, null, 2)}\n`, 'utf8')
    inicializarGit(canonicalRoot)
    await configurarRepositorioCanonico(casa, canonicalRoot)
    await appendFile(join(canonicalRoot, 'runtime', 'personalidade.mjs'), '\n// alteracao ainda nao estabilizada\n', 'utf8')
    const orphan = join(canonicalRoot, 'out', 'eval-candidates', 'rodada-que-morreu-no-meio', 'source')
    await mkdir(orphan, { recursive: true })
    await writeFile(join(orphan, 'restos.txt'), 'snapshot de uma rodada que nunca terminou\n', 'utf8')

    const result = await processarFilaEvalPersonalidade({
      casa,
      policyRoot: rootPath,
      invoke: async () => { throw new Error('claude fora do ar') },
      prepareRelease: async () => { throw new Error('must not publish dirty source') }
    })
    assert.equal(result.result, 'retry-scheduled')
    assert.deepEqual(await readdir(join(canonicalRoot, 'out', 'eval-candidates')), [])
    assert.match(await readFile(join(canonicalRoot, 'runtime', 'personalidade.mjs'), 'utf8'), /alteracao ainda nao estabilizada/)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})
