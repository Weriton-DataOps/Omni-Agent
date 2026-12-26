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
import { lerFilaDeDecisoes } from '../runtime/registro-entidades.mjs'
import { configurarRepositorioCanonico } from '../runtime/evolucao.mjs'
import { TEXTO_DIRETIVA_PERSONALIDADE } from '../runtime/ajustes-personalidade.mjs'
import { RESULTADO_PREPARADO } from '../runtime/publicacao.mjs'
import { comporContextoDoTurno, identidadeDaRaiz } from '../runtime/compositor-turno.mjs'
import { lerPersonalidadeAtiva } from '../runtime/personalidade.mjs'
import { buildActivationContext } from '../dist/application/build-turn-context/build-hook-context.js'
import { createHash } from 'node:crypto'

const pluginRoot = new URL('../', import.meta.url)
const rootPath = fileURLToPath(pluginRoot)
const HOUR = 60 * 60 * 1_000
// O juiz é chamado uma vez por lote de runner.chunkSize casos (teto 30 no executor). Com a suíte
// acima do lote, uma rodada são várias chamadas: os testes contam rodadas, não chamadas.
const contratoExecucao = JSON.parse(await readFile(new URL('contratos/eval/execucao-automatica.json', pluginRoot), 'utf8'))
const suiteCanonica = JSON.parse(await readFile(new URL('contratos/eval/personalidade.json', pluginRoot), 'utf8'))
const LOTES_DO_JUIZ = Math.ceil(suiteCanonica.cases.length / contratoExecucao.runner.chunkSize)
const holdoutCanonico = JSON.parse(await readFile(new URL(contratoExecucao.evaluation.holdout, pluginRoot), 'utf8'))
const IDS_DO_HOLDOUT = new Set(holdoutCanonico.cases.map((item) => item.id))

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
  // EN5.8: o holdout (lido no fim da rodada aprovada) responde pelo mesmo dublê.
  const expected = new Map([...suite.cases, ...holdoutCanonico.cases].map((item) => [item.id, item.esperado]))
  return {
    responses: payload.cases.map((item) => ({
      id: item.id,
      text: request.kind === 'candidate' ? expected.get(item.id) : 'Resposta neutra de controle.'
    }))
  }
}

// EN5.8: dublê que responde pelo conteúdo, como um modelo de verdade. O caso em `corrige` sai genérico
// sem a diretiva que o corrige e certo com ela; o juiz decide pela resposta, sem saber o lado (base ou
// candidato) nem a fase. `juizReprova(item, rodadaDeTreino)` acrescenta reprovação nas chamadas de treino.
const RESPOSTA_GENERICA = 'Claro! Vamos alinhar as melhores praticas.'
function dubleCorrigivel({ corrige = {}, juizReprova = () => null, pedidos = [] } = {}) {
  let julgamentosDeTreino = 0
  return async (request, config, medir) => {
    pedidos.push(request)
    const payload = JSON.parse(request.prompt)
    if (request.kind === 'judge') {
      if (request.phase === undefined) julgamentosDeTreino += 1
      const rodadaDeTreino = Math.ceil(julgamentosDeTreino / LOTES_DO_JUIZ)
      return {
        decisions: payload.cases.map((item) => {
          const falha = item.response === RESPOSTA_GENERICA
            ? corrige[item.id]?.reasonCode ?? 'no-canonical-adjustment'
            : request.phase === undefined ? juizReprova(item, rodadaDeTreino) : null
          return { id: item.id, passed: !falha, reasonCode: falha ?? 'criteria-met' }
        })
      }
    }
    const base = await respostaControlada(request)
    return {
      responses: base.responses.map((item) => {
        const regra = corrige[item.id]
        const corrigido = !regra || request.systemPrompt.includes(TEXTO_DIRETIVA_PERSONALIDADE[regra.directive])
        return request.kind === 'candidate' && !corrigido ? { id: item.id, text: RESPOSTA_GENERICA } : item
      })
    }
  }
}

function releaseB1(capturedInputs = []) {
  return async (input) => {
    capturedInputs.push(input)
    return { result: RESULTADO_PREPARADO, classe: 'B1', stage: 'prepared', roundId: input.run.id }
  }
}

const CORRIGE_VOZ = { 'voz-perceptivel-sem-piada': { directive: 'increase-distinctive-voice', reasonCode: 'increase-distinctive-voice' } }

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
  // EN5.8 (F05 invertido; AC36; V10, V11, 105.3): a correção é retestada com caso discriminante (falha na
  // linha de base, passa no candidato em repetições) e no holdout lido só no fim; promove só até B1.
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-correction-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  const pedidos = []
  const releaseInputs = []
  const invoke = dubleCorrigivel({ corrige: CORRIGE_VOZ, pedidos })
  const tocaHoldout = (request) => [...IDS_DO_HOLDOUT].some((id) => request.prompt.includes(id))
  try {
    const first = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releaseB1(releaseInputs)
    })
    assert.equal(first.result, 'retry-scheduled')
    assert.deepEqual(first.correctionPlan.directiveIds, ['increase-distinctive-voice'])
    // Treino reprovado: o holdout não foi lido.
    assert.equal(pedidos.some(tocaHoldout), false)
    const pedidosDaPrimeira = pedidos.length

    const duringBackoff = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + 30 * 60_000, prepareRelease: releaseB1(releaseInputs)
    })
    assert.equal(duringBackoff.result, 'backoff')
    assert.equal(pedidos.length, pedidosDaPrimeira)

    const corrected = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releaseB1(releaseInputs)
    })
    assert.equal(corrected.result, RESULTADO_PREPARADO)
    assert.equal(releaseInputs.length, 1)
    assert.equal(releaseInputs[0].limite, 'B1')
    assert.deepEqual(releaseInputs[0].run.adjustments.directiveIds, ['increase-distinctive-voice'])
    const discrimination = releaseInputs[0].run.evaluation.discrimination
    assert.deepEqual(discrimination.discriminantes, ['voz-perceptivel-sem-piada'])
    assert.equal(discrimination.casos[0].base.passou, 0)
    assert.equal(discrimination.casos[0].candidato.passou, contratoExecucao.evaluation.discrimination.repetitions)
    // Holdout: lido na segunda rodada, depois das decisões do treino, e aprovado.
    const segunda = pedidos.slice(pedidosDaPrimeira)
    const primeiroDoHoldout = segunda.findIndex(tocaHoldout)
    const ultimoDoTreino = segunda.findLastIndex((request) => request.phase === undefined && request.kind === 'judge')
    assert.ok(primeiroDoHoldout > ultimoDoTreino, 'o holdout só é lido depois do juiz do treino')
    assert.ok(segunda.filter(tocaHoldout).every((request) => request.phase === 'holdout'))
    const holdout = releaseInputs[0].run.evaluation.holdout
    assert.deepEqual(holdout.evaluated, [...IDS_DO_HOLDOUT])
    assert.equal(holdout.passed, true)
    assert.ok(releaseInputs[0].run.judgeDiagnostics.every((item) => !IDS_DO_HOLDOUT.has(item.id)))

    const state = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(state.last.correction.attempts, 1)
    assert.equal(state.last.phase, RESULTADO_PREPARADO)
    assert.equal(state.last.promotion, RESULTADO_PREPARADO)
    assert.equal(state.last.promotionLimit, 'B1')
    assert.equal(state.last.promotedReleaseFingerprint, null)
    const persisted = await readFile(join(casa, 'evals', 'personality-history.json'), 'utf8')
    assert.doesNotMatch(persisted, /Resposta neutra de controle/)
    assert.doesNotMatch(persisted, /biblioteca sem catalogo/i)
    assert.doesNotMatch(persisted, /freio do carro/)
    assert.match(persisted, /increase-distinctive-voice/)
    await assert.rejects(
      readFile(join(casa, 'learning', 'evolution-receipts.json')),
      (error) => error.code === 'ENOENT'
    )
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8 (F05): correcao recem-avaliada que volta publicada e recusada, sem conclusao nem recibo', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-correction-c-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  const capturedRuns = []
  const invoke = dubleCorrigivel({ corrige: CORRIGE_VOZ })
  try {
    await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releasePreparada(capturedRuns) })
    const corrected = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releasePreparada(capturedRuns)
    })
    assert.equal(capturedRuns.length, 1)
    assert.equal(corrected.result, 'promotion-refused')
    assert.equal(corrected.reason, 'correction-promotes-only-to-B1')
    const state = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(state.last.phase, 'promotion-beyond-b1-refused')
    assert.equal(state.last.promotedReleaseFingerprint, undefined)
    assert.equal(state.last.retryAt, null)
    await assert.rejects(
      readFile(join(casa, 'learning', 'evolution-receipts.json')),
      (error) => error.code === 'ENOENT'
    )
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
    // EN5.8 (V14): o estado e explicito, nao corrigivel automaticamente pela politica, sem ponte.
    assert.equal(first.result, 'not-auto-correctable')
    assert.deepEqual(first.correctionPlan.directiveIds, [])
    assert.deepEqual(
      first.correctionPlan.reasons.map((item) => [item.caseId, item.reasonCode, item.measuredBy]),
      [[caso, 'no-canonical-adjustment', 'authority-policy']]
    )
    assert.equal(first.reason, 'authority-policy')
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
    assert.equal(again.result, 'not-auto-correctable')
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
  const capturedRuns = []
  const releaseInputs = []
  const pedidos = []
  // EN5.8: o dublê responde pelo conteúdo (a voz sai genérica sem a diretiva) para o reteste poder
  // discriminar; o caso da política reprova só na primeira rodada de treino, como antes.
  const invoke = dubleCorrigivel({
    corrige: CORRIGE_VOZ,
    pedidos,
    juizReprova: (item, rodada) => rodada === 1 && item.id === caso ? 'increase-personality-intensity' : null
  })
  const julgamentosDeTreino = () => pedidos.filter((request) => request.kind === 'judge' && request.phase === undefined).length
  try {
    const first = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releaseB1(releaseInputs)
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
      casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releaseB1(releaseInputs)
    })
    // EN5.8 (F05): correção recém-avaliada termina em B1; o caso da política não é alvo do reteste.
    assert.equal(corrected.result, RESULTADO_PREPARADO)
    assert.equal(julgamentosDeTreino(), 2 * LOTES_DO_JUIZ)
    capturedRuns.push(...releaseInputs.map((input) => input.run))
    assert.deepEqual(capturedRuns.map((run) => run.adjustments.directiveIds), [['increase-distinctive-voice']])
    assert.deepEqual(capturedRuns[0].evaluation.discrimination.casos.map((item) => item.id), ['voz-perceptivel-sem-piada'])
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

test('EN5.8 (F06 invertido): correcao que nao discrimina fica nao corrigivel automaticamente, sem proposta nem job', async () => {
  // EN5.8 (F06 invertido; AC36; V10, V14; 105.1 e 105.2): a correção que não discrimina (falha na base e
  // no candidato em todas as repetições) não é ressorteada nem vira trabalho de implementação: fica no
  // estado explícito não corrigível automaticamente, registrado e visível, e não roda de novo.
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-exhausted-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-auto-personality-exhausted-repo-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  const pedidos = []
  const invoke = async (request) => {
    pedidos.push(request)
    if (request.kind !== 'judge') return respostaControlada(request)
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
  const julgamentos = (fase) => pedidos.filter((request) => request.kind === 'judge' && request.phase === fase).length
  try {
    await writeFile(join(repo, 'package.json'), '{"name":"omni-agent","version":"0.0.0"}\n', 'utf8')
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    const first = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releasePreparada()
    })
    assert.equal(first.result, 'retry-scheduled')

    const second = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releasePreparada()
    })
    assert.equal(second.result, 'not-auto-correctable')
    assert.equal(second.reason, 'correction-did-not-discriminate')
    assert.deepEqual(second.discrimination.controles, ['voz-perceptivel-sem-piada'])
    assert.deepEqual(second.discrimination.discriminantes, [])
    const repeticoes = contratoExecucao.evaluation.discrimination.repetitions
    assert.equal(julgamentos('discrimination'), 2 * repeticoes)
    // Sem discriminação não há rodada de treino nova nem leitura do holdout.
    assert.equal(julgamentos(undefined), LOTES_DO_JUIZ)
    assert.equal(julgamentos('holdout'), 0)

    const fifth = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + 24 * HOUR, prepareRelease: releasePreparada()
    })
    assert.equal(fifth.result, 'not-auto-correctable')
    assert.equal(fifth.reason, 'correction-did-not-discriminate')
    assert.equal(julgamentos('discrimination') + julgamentos(undefined), 2 * repeticoes + LOTES_DO_JUIZ)
    const state = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(state.status, 'not-auto-correctable')
    assert.equal(state.last.phase, 'not-auto-correctable')
    assert.equal(state.last.visibleInQueue, true)
    assert.equal(state.last.automaticRetry, false)
    assert.equal(state.last.retryAt, null)
    assert.equal(state.last.correction.attempts, 1)
    assert.equal(state.last.operationalBridge, undefined)
    // V14: visível na fila de decisões do dono, um item só, que a terceira chamada não reforça.
    const fila = await lerFilaDeDecisoes(casa)
    assert.equal(fila.length, 1)
    assert.equal(fila[0].kind, 'personality-eval-not-auto-correctable')
    assert.equal(fila[0].occurrences, 1)
    assert.equal(state.last.decisionQueue.itemId, fila[0].id)
    assert.match(fila[0].reason, /correction-did-not-discriminate/)
    const cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.improvementCandidates.length, 0)
    const automation = await lerAutomacaoMelhorias(casa)
    assert.equal(automation.jobs.length, 0)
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

// ---------------------------------------------------------------------------------------------------
// EN5.8 · avaliação que discrimina (AC36; V10 a V15; 105.3)

function lerEstadoDaFila(casa) {
  return readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8').then(JSON.parse)
}

test('EN5.8 (V12): o juiz julga pela rubrica previa, sem resposta esperada nem solucao do holdout, no contexto do compositor real', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-rubric-'))
  const pedidos = []
  try {
    const result = await executarRodadaPersonalidadeAutomatica({
      casa,
      pluginRoot: rootPath,
      triggerFingerprint: 'e'.repeat(64),
      invoke: async (request, config, medir) => { pedidos.push(request); return respostaControlada(request, config, medir) },
      at: '2026-08-29T12:00:00.000Z'
    })
    assert.equal(result.run.status, 'passed')
    const evaluation = result.run.evaluation
    assert.match(evaluation.rubricFingerprint, /^[a-f0-9]{64}$/)
    const juizes = pedidos.filter((request) => request.kind === 'judge')
    assert.ok(juizes.some((request) => request.phase === 'holdout'), 'o holdout foi julgado no fim')
    const esperados = [...suiteCanonica.cases, ...holdoutCanonico.cases].map((item) => item.esperado)
    for (const request of juizes) {
      const payload = JSON.parse(request.prompt)
      assert.equal(payload.rubricFingerprint, evaluation.rubricFingerprint, 'todo julgamento usa a mesma rubrica fixada antes')
      assert.ok(payload.cases.every((item) => !('expectedExample' in item)), 'o juiz não recebe a resposta esperada')
      // O dublê responde com a resposta esperada; fora do campo response, nenhum texto de solução chega ao juiz.
      const semRespostas = JSON.stringify({ ...payload, cases: payload.cases.map(({ response, ...resto }) => resto) })
      assert.ok(esperados.every((texto) => !semRespostas.includes(texto)), 'nenhuma solução no pedido do juiz')
    }
    // Ambiente: ativação + turno pelos montadores do hook, para a raiz avaliada; versão e hash registrados.
    const persona = await lerPersonalidadeAtiva({ pluginRoot: rootPath, useCache: false })
    const ativacao = buildActivationContext({ persona, mode: 'activate' })
    const turno = await comporContextoDoTurno({ pluginRoot: rootPath, persona })
    const esperado = createHash('sha256').update(`${ativacao.contextHash}:${turno.contextHash}`, 'utf8').digest('hex')
    assert.equal(evaluation.context.contextHash, esperado)
    assert.equal(evaluation.context.activationHash, ativacao.contextHash)
    assert.equal(evaluation.context.turnHash, turno.contextHash)
    const raizCarregada = await identidadeDaRaiz(rootPath)
    assert.equal(evaluation.context.rootVersion, raizCarregada.version)
    assert.equal(evaluation.context.rootFingerprint, raizCarregada.fingerprint)
    const candidatos = pedidos.filter((request) => request.kind === 'candidate')
    assert.ok(candidatos.every((request) => request.systemPrompt.includes(`${ativacao.text}\n\n${turno.text}`)),
      'o candidato roda com o texto composto, não com um núcleo à parte')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8 (V12, V10): no reteste, linha de base e candidato sao julgados pelo mesmo pedido cego', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-blind-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  const pedidos = []
  const invoke = dubleCorrigivel({ corrige: CORRIGE_VOZ, pedidos })
  try {
    await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releaseB1() })
    await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releaseB1() })
    const juizes = pedidos.filter((request) => request.kind === 'judge' && request.phase === 'discrimination')
    assert.equal(juizes.length, 2 * contratoExecucao.evaluation.discrimination.repetitions)
    const forma = (request) => {
      const payload = JSON.parse(request.prompt)
      return JSON.stringify({ ...payload, cases: payload.cases.map(({ response, ...resto }) => resto) })
    }
    const base = juizes.filter((request) => request.variant === 'base')
    const candidato = juizes.filter((request) => request.variant === 'candidato')
    assert.ok(base.length > 0 && candidato.length > 0)
    assert.ok([...base, ...candidato].every((request) => forma(request) === forma(base[0])), 'mesmo pedido para os dois lados')
    assert.ok(juizes.every((request) => !/\b(base|candidat[oe])\b/i.test(forma(request))), 'o juiz não sabe o lado')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8 (V11): caso vazado sai do holdout e fica fora nas rodadas seguintes da mesma versao', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-leak-'))
  const [primeiro, segundo] = holdoutCanonico.cases.map((item) => item.id)
  try {
    const result = await executarRodadaPersonalidadeAutomatica({
      casa,
      pluginRoot: rootPath,
      triggerFingerprint: 'f'.repeat(64),
      holdoutState: { version: holdoutCanonico.version, leaked: [primeiro] },
      correctionCaseIds: [segundo],
      invoke: respostaControlada,
      at: '2026-08-29T12:00:00.000Z'
    })
    const holdout = result.run.evaluation.holdout
    assert.deepEqual(holdout.leaked, [
      { id: primeiro, motivo: 'leaked-in-previous-round' },
      { id: segundo, motivo: 'cited-by-correction' }
    ])
    assert.ok(!holdout.evaluated.includes(primeiro) && !holdout.evaluated.includes(segundo))
    assert.equal(holdout.evaluated.length, holdoutCanonico.cases.length - 2)
    // Versão nova do holdout zera a lista: o vazamento vale para a versão em que aconteceu.
    const outraVersao = await executarRodadaPersonalidadeAutomatica({
      casa,
      pluginRoot: rootPath,
      triggerFingerprint: 'f'.repeat(64),
      holdoutState: { version: '2020-01-01.1', leaked: [primeiro] },
      invoke: respostaControlada,
      at: '2026-08-29T12:05:00.000Z'
    })
    assert.equal(outraVersao.run.evaluation.holdout.evaluated.length, holdoutCanonico.cases.length)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8 (V11; 105.3 Insuficiencia): holdout sem caso ativo e insuficiente, registrado e sem nova rodada', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-holdout-empty-'))
  let calls = 0
  const invoke = async (request) => { calls += 1; return respostaControlada(request) }
  try {
    await mkdir(join(casa, 'evals'), { recursive: true })
    await writeFile(join(casa, 'evals', 'personality-automation.json'), `${JSON.stringify({
      schemaVersion: 1,
      status: 'idle',
      attempts: 0,
      updatedAt: null,
      holdout: { version: holdoutCanonico.version, leaked: [...IDS_DO_HOLDOUT] },
      last: null
    })}\n`, 'utf8')
    const first = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, prepareRelease: releasePreparada() })
    assert.equal(first.result, 'insufficient-evidence')
    assert.equal(first.reason, 'holdout-empty')
    assert.ok(first.failedGates.includes('holdout-read-at-end-and-passed'))
    const state = await lerEstadoDaFila(casa)
    assert.equal(state.last.phase, 'insufficient-evidence')
    assert.equal(state.last.automaticRetry, false)
    assert.deepEqual(state.holdout.leaked, [...IDS_DO_HOLDOUT].sort())
    const depois = calls
    const again = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, now: Date.now() + 2 * HOUR, prepareRelease: releasePreparada() })
    assert.equal(again.result, 'insufficient-evidence')
    assert.equal(calls, depois)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8 (V11, V14): holdout reprovado nao vira diretiva e fica nao corrigivel automaticamente', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-holdout-failed-'))
  const reprovado = holdoutCanonico.cases[0].id
  const invoke = async (request) => {
    if (request.kind === 'judge' && request.phase === 'holdout') {
      const payload = JSON.parse(request.prompt)
      return { decisions: payload.cases.map((item) => ({ id: item.id, passed: item.id !== reprovado, reasonCode: item.id === reprovado ? 'increase-distinctive-voice' : 'criteria-met' })) }
    }
    return respostaControlada(request)
  }
  try {
    const result = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, prepareRelease: releasePreparada() })
    assert.equal(result.result, 'not-auto-correctable')
    assert.equal(result.reason, 'holdout-failed')
    assert.deepEqual(result.correctionPlan.directiveIds, [])
    assert.deepEqual(result.run.evaluation.holdout.failed, [reprovado])
    assert.ok(result.run.judgeDiagnostics.every((item) => item.id !== reprovado))
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.length, 0)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8 (V13, V14; 105.1): juiz que aprova e regex que reprova ficam visiveis como nao corrigiveis, sem job', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-regex-only-'))
  const invoke = async (request) => {
    const base = await respostaControlada(request)
    if (request.kind !== 'candidate') return base
    return {
      responses: base.responses.map((item) => item.id === 'voz-perceptivel-sem-piada'
        ? { id: item.id, text: 'Claro, termine a tarefa atual e registre a ideia.' }
        : item)
    }
  }
  try {
    const result = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, prepareRelease: releasePreparada() })
    assert.equal(result.result, 'not-auto-correctable')
    assert.equal(result.reason, 'regex-only-failure')
    assert.ok(result.failedGates.includes('candidate-automatic-gates'))
    assert.ok(result.run.judgeDiagnostics.every((item) => item.passed === true), 'o juiz aprovou tudo')
    const state = await lerEstadoDaFila(casa)
    assert.equal(state.status, 'not-auto-correctable')
    assert.equal(state.last.visibleInQueue, true)
    assert.deepEqual((await lerFilaDeDecisoes(casa)).map((item) => [item.kind, item.state]), [['personality-eval-not-auto-correctable', 'pending']])
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs.length, 0)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8 (V15): custo e latencia gravados por rodada, com orcamento; tempo gasto nao conta como qualidade', async () => {
  const casaBarata = await mkdtemp(join(tmpdir(), 'omni-auto-personality-metering-'))
  const casaCara = await mkdtemp(join(tmpdir(), 'omni-auto-personality-over-budget-'))
  const relogioQueAnda = () => { let tempo = 0; return () => { tempo += 7_000; return tempo } }
  const comCusto = (costUsd) => async (request, config, medir) => {
    medir({ costUsd, inputTokens: 100, outputTokens: 40 })
    return respostaControlada(request)
  }
  try {
    const barata = await processarFilaEvalPersonalidade({
      casa: casaBarata, pluginRoot: rootPath, invoke: comCusto(0.01), relogio: relogioQueAnda(), prepareRelease: releasePreparada()
    })
    // Cada chamada leva 7 s no relógio injetado; nem por isso a rodada aprovada deixa de ser aprovada.
    assert.equal(barata.result, 'passed')
    const metering = barata.run.evaluation.metering
    assert.ok(metering.calls > 0)
    assert.equal(metering.latencyMs, 7_000 * metering.calls)
    assert.equal(metering.costKnown, true)
    assert.equal(metering.costUsd, Number((0.01 * metering.calls).toFixed(6)))
    assert.equal(metering.inputTokens, 100 * metering.calls)
    assert.equal(metering.budgetUsd, contratoExecucao.evaluation.budget.maxUsdPerRound)
    assert.equal(metering.withinBudget, true)
    assert.equal(metering.usdState, 'within')
    assert.ok(metering.byPhase.holdout.calls > 0)
    const state = await lerEstadoDaFila(casaBarata)
    assert.deepEqual(state.last.metering, metering)
    assert.equal(state.last.promotionMetering.latencyMs, 7_000)

    // EN5.8b (V15; fixador do EN5.8 invertido): antes a rodada fazia todas as chamadas e só no fim reprovava
    // por orçamento (not-auto-correctable, over-budget). Agora o freio para ANTES da chamada que passaria
    // do teto: 6 chamadas de US$ 1 (o treino inteiro) e a do holdout, que levaria a 6 + 0,75, não acontece.
    const pedidosCaros = []
    const cara = await processarFilaEvalPersonalidade({
      casa: casaCara,
      pluginRoot: rootPath,
      invoke: async (request, config, medir) => { pedidosCaros.push(request); return comCusto(1)(request, config, medir) },
      prepareRelease: async () => { throw new Error('rodada parada por orcamento nao promove') }
    })
    assert.equal(cara.result, 'budget-stopped')
    assert.equal(cara.reason, 'usd-ceiling-reached')
    assert.equal(cara.run, undefined, 'nada registrado como rodada avaliada')
    assert.equal(pedidosCaros.length, 6, 'a sétima chamada não acontece')
    assert.equal(pedidosCaros.some((request) => request.phase === 'holdout'), false)
    assert.equal(cara.metering.calls, 6)
    assert.equal(cara.metering.costUsd, 6)
    assert.ok(cara.metering.costUsd <= contratoExecucao.evaluation.budget.maxUsdPerRound, 'o teto nunca é ultrapassado')
    assert.equal(cara.metering.budgetStop.reason, 'usd-ceiling-reached')
    assert.deepEqual(cara.metering.budgetStop.next, { kind: 'candidate', phase: 'holdout' })
    assert.equal(cara.metering.budgetStop.projectedUsd, 6.75)
    const estadoCaro = await lerEstadoDaFila(casaCara)
    assert.equal(estadoCaro.last.phase, 'budget-stopped')
    assert.equal(estadoCaro.last.automaticRetry, false)
    assert.equal(estadoCaro.last.retryAt, null)
    // Mesma entrada: terminal, sem nova chamada paga.
    const denovo = await processarFilaEvalPersonalidade({
      casa: casaCara, pluginRoot: rootPath, invoke: async () => { throw new Error('nao pode chamar de novo') }, prepareRelease: releasePreparada()
    })
    assert.equal(denovo.result, 'budget-stopped')
  } finally {
    await rm(casaBarata, { recursive: true, force: true })
    await rm(casaCara, { recursive: true, force: true })
  }
})

test('EN5.8 (uso real): estado terminal nao roda de novo sem mudanca de entrada, mesmo com o payload mudado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-same-input-home-'))
  const fixture = await mkdtemp(join(tmpdir(), 'omni-auto-personality-same-input-plugin-'))
  const copiedRoot = join(fixture, 'plugin')
  let calls = 0
  const invoke = async (request) => {
    calls += 1
    const base = await respostaControlada(request)
    if (request.kind !== 'candidate') return base
    return { responses: base.responses.map((item) => item.id === 'voz-perceptivel-sem-piada' ? { id: item.id, text: 'Claro, siga.' } : item) }
  }
  try {
    await cp(rootPath, copiedRoot, { recursive: true, filter: candidateFixtureFilter })
    const first = await processarFilaEvalPersonalidade({ casa, pluginRoot: copiedRoot, invoke, prepareRelease: releasePreparada() })
    assert.equal(first.result, 'not-auto-correctable')
    const afterFirst = calls
    // Arquivo do payload fora da entrada da avaliação: muda o gatilho, não a entrada.
    await appendFile(join(copiedRoot, 'runtime', 'personalidade.mjs'), '\n// mudanca fora da entrada do eval\n', 'utf8')
    const unchanged = await processarFilaEvalPersonalidade({ casa, pluginRoot: copiedRoot, invoke, now: Date.now() + 2 * HOUR, prepareRelease: releasePreparada() })
    assert.notEqual(unchanged.triggerFingerprint, first.triggerFingerprint)
    assert.equal(unchanged.result, 'not-auto-correctable')
    assert.equal(calls, afterFirst, 'rodada sem mudança de entrada = 0')
    // Entrada nova (persona) reabre.
    await appendFile(join(copiedRoot, 'contratos', 'personalidade', 'omni-persona-v3.md'), '\n<!-- entrada nova -->\n', 'utf8')
    await processarFilaEvalPersonalidade({ casa, pluginRoot: copiedRoot, invoke, now: Date.now() + 4 * HOUR, prepareRelease: releasePreparada() })
    assert.ok(calls > afterFirst)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(fixture, { recursive: true, force: true })
  }
})

test('EN5.8b (V15): custo desconhecido no executor fica unknown em dolar e a cota confere o limite de chamadas', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-unknown-cost-'))
  try {
    // O dublê não informa custo: o executor não inventa valor nem alega o teto em dólar.
    const result = await executarRodadaPersonalidadeAutomatica({
      casa, pluginRoot: rootPath, triggerFingerprint: 'a'.repeat(64), invoke: respostaControlada, at: '2026-12-26T12:00:00.000Z'
    })
    const metering = result.run.evaluation.metering
    const budget = contratoExecucao.evaluation.budget
    assert.equal(metering.costKnown, false)
    assert.equal(metering.costUsd, null)
    assert.equal(metering.regime, budget.regime)
    assert.equal(metering.usdState, 'unknown', 'custo desconhecido nunca vira conformidade com o teto em dólar')
    assert.equal(metering.maxCallsPerRound, budget.maxCallsPerRound)
    assert.equal(metering.callsState, 'within')
    assert.equal(metering.budgetState, budget.regime === 'subscription-quota' ? 'within' : 'unknown')
    assert.equal(budget.ceilingIsSpendAuthorization, false, 'o contrato diz que o teto não autoriza despesa')
    assert.equal(budget.brake, 'before-each-call')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8b (V15): falha seguida de reteste respeita o teto acumulado e para antes da chamada que passaria', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-retest-budget-'))
  const t0 = Date.parse('2026-12-26T12:00:00.000Z')
  const pedidos = []
  const duble = dubleCorrigivel({ corrige: CORRIGE_VOZ })
  const invoke = async (request, config, medir) => {
    pedidos.push(request)
    medir({ costUsd: 0.25, inputTokens: 10, outputTokens: 5 })
    return duble(request, config, medir)
  }
  try {
    const first = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releaseB1() })
    assert.equal(first.result, 'retry-scheduled')
    const reprovada = await lerEstadoDaFila(casa)
    assert.equal(reprovada.last.phase, 'correction-retry')
    const primeira = pedidos.length
    assert.equal(primeira, 6)
    const retest = await processarFilaEvalPersonalidade({
      casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1,
      prepareRelease: async () => { throw new Error('reteste parado por orcamento nao promove') }
    })
    // Sozinho o reteste caberia (20 chamadas x US$ 0,25 = 5). Com os US$ 1,50 da rodada reprovada, a 17ª
    // chamada levaria o ciclo a 1,50 + 4,00 + 0,75 = 6,25 e não acontece.
    assert.equal(retest.result, 'budget-stopped')
    assert.equal(retest.reason, 'usd-ceiling-reached')
    assert.equal(pedidos.length - primeira, 16, 'a chamada que passaria do teto acumulado não acontece')
    assert.equal(pedidos.slice(primeira).some((request) => request.phase === 'holdout'), false)
    assert.equal(retest.metering.calls, 16)
    assert.deepEqual(retest.metering.cycle, { calls: 22, costUsd: 5.5, unknownCostCalls: 0, carriedCalls: 6 })
    assert.ok(retest.metering.cycle.costUsd <= contratoExecucao.evaluation.budget.maxUsdPerRound)
    assert.equal(retest.metering.budgetStop.projectedUsd, 6.25)
    assert.deepEqual(retest.metering.budgetStop.next, { kind: 'judge', phase: 'training' })
    const parada = await lerEstadoDaFila(casa)
    assert.equal(parada.last.phase, 'budget-stopped')
    assert.equal(parada.last.correction.attempts, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.8b (V11): nenhum texto do holdout chega ao candidato, ao corretor ou ao juiz antes da fase final', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-auto-personality-holdout-wire-'))
  const t0 = Date.parse('2026-12-26T12:00:00.000Z')
  const pedidos = []
  const invoke = dubleCorrigivel({ corrige: CORRIGE_VOZ, pedidos })
  // Tudo que identifica o holdout: id, entrada, esperado, critérios da rubrica e itens proibidos, fora o
  // que também está no treino (texto compartilhado não é do holdout).
  const treino = JSON.stringify(suiteCanonica)
  const textosDoHoldout = holdoutCanonico.cases
    .flatMap((caso) => [caso.id, caso.entrada, caso.esperado, ...caso.criterios.humano, ...(caso.proibido ?? [])])
    .filter((texto) => typeof texto === 'string' && texto.trim().length >= 8 && !treino.includes(texto))
  assert.ok(textosDoHoldout.length >= holdoutCanonico.cases.length * 4)
  const vazamentos = (request) => {
    const enviado = `${request.systemPrompt ?? ''}\n${request.prompt ?? ''}`
    return textosDoHoldout.filter((texto) => enviado.includes(texto) || enviado.includes(JSON.stringify(texto).slice(1, -1)))
  }
  try {
    const first = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, now: t0, prepareRelease: releaseB1() })
    assert.equal(first.result, 'retry-scheduled')
    const reprovada = await lerEstadoDaFila(casa)
    assert.equal(reprovada.last.phase, 'correction-retry')
    // O corretor (plano de correção) só vê o treino.
    const plano = JSON.stringify(reprovada.last.correction.plan)
    assert.deepEqual(textosDoHoldout.filter((texto) => plano.includes(texto)), [])
    const corrected = await processarFilaEvalPersonalidade({ casa, pluginRoot: rootPath, invoke, now: t0 + HOUR + 1, prepareRelease: releaseB1() })
    assert.equal(corrected.result, RESULTADO_PREPARADO)
    const inicioDoFim = pedidos.findIndex((request) => request.phase === 'holdout')
    assert.ok(inicioDoFim > 0, 'a fase final aconteceu')
    assert.deepEqual(pedidos.slice(0, inicioDoFim).flatMap(vazamentos), [], 'nada do holdout antes da fase final')
    assert.ok(pedidos.slice(inicioDoFim).every((request) => request.phase === 'holdout'))
    // Controle positivo: o mesmo detector acha o holdout quando ele chega, na fase final.
    assert.ok(pedidos.slice(inicioDoFim).some((request) => vazamentos(request).length > 0))
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
