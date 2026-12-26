// Costuras do EN2.1 com vizinhos que não são dele (lição do G1: toda costura cruzada tem teste
// cruzado com nome). Aqui o comportamento de hoje fica preso, sem mexer no código dono:
//  - EN2.1 × EN3.8: a release pela varredura (hook Stop) sem concessão recebe `awaiting-authority` e
//    o job de melhoria cai no ramo genérico de hoje (tentativa gasta, espera, teto). A varredura não
//    reinjeta briefing (métrica do EN1.9: reinjeção repetida = 0) nem reabre o job.
//  - EN2.1 × porta de delegação: a autocorreção permanente antiga (D5 pendente) é consultada no
//    despacho e o "negar" fica gravado no retorno; o despacho segue, a falha fechada é no efeito.
//  - EN2.1 × eval de personalidade: a release sem autoridade (`awaiting-authority`) entra no
//    reagendamento de promoção de hoje, sem repetir a rodada paga e sem recibo de publicação.
// Tudo em casa, repositório e git temporários.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm as removerFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { contextoProximaAutomacaoClaude } from '../runtime/adaptador-claude-delegacao.mjs'
import {
  lerAutomacaoMelhorias,
  materializarMelhoriaComBaselineConfigurada,
  prepararDespachoAutomaticoMelhoria,
  processarReleasePendenteMelhoria
} from '../runtime/automacao-melhorias.mjs'
import { caminhoRegistroAutoridade } from '../runtime/autoridade-efeito.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { compatibilidadeNaPropriaRaiz } from '../runtime/compatibilidade-raiz.mjs'
import { configurarRepositorioCanonico } from '../runtime/evolucao.mjs'
import { processarFilaEvalPersonalidade } from '../runtime/executor-eval-personalidade.mjs'
import { tratarHookVarredura } from '../runtime/hook-varredura.mjs'
import { criarSolicitacaoDelegacao } from '../runtime/porta-delegacao.mjs'
import { prepararReleaseAutonomaOperacional } from '../runtime/release-autonoma.mjs'

// O Windows segura arquivo de fixture por um instante depois das gravações assíncronas.
const rm = (caminho, opcoes) => removerFixture(caminho, { ...opcoes, maxRetries: 8, retryDelay: 25 })
const sha256 = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const ID_DA_CONSULTA = /^consulta-[0-9a-f-]{36}$/
const ARTEFATO = 'contratos/operacao/regras-aprendidas.json'

function git(repo, args) {
  const resultado = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(resultado.status, 0, resultado.stderr || resultado.stdout)
  return resultado.stdout
}

function inicializarGit(repo) {
  for (const args of [
    ['init'],
    ['config', 'user.email', 'omni-tests@example.invalid'],
    ['config', 'user.name', 'Omni Tests'],
    ['config', 'core.autocrlf', 'false'],
    ['add', '.'],
    ['commit', '-m', 'fixture baseline']
  ]) git(repo, args)
}

// A mesma regra portátil do teste de automacao-melhorias (:263): materializada, esperando release.
async function regraEsperandoRelease() {
  const casa = await mkdtemp(join(tmpdir(), 'omni-costura-varredura-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-costura-varredura-repo-'))
  await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(join(repo, ...ARTEFATO.split('/')), `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`, 'utf8')
  inicializarGit(repo)
  await configurarRepositorioCanonico(casa, repo)
  const entrada = {
    category: 'operational-learning',
    destination: 'operational-rule',
    statement: 'Retomar automaticamente a correcao reversivel quando a causa concreta desaparecer.'
  }
  await proporMelhoriaOperacional(casa, entrada, { at: '2031-01-01T00:00:00.000Z' })
  const pronta = await proporMelhoriaOperacional(casa, entrada, { at: '2031-01-01T00:01:00.000Z' })
  const materializada = await materializarMelhoriaComBaselineConfigurada(casa, pronta.candidate.id, {
    at: '2031-01-01T00:02:00.000Z'
  })
  assert.equal(materializada.result, 'materialized-pending-release')
  return { casa, repo }
}

// Uma volta do hook Stop pela função real da varredura. Só a etapa da release é a real (com o
// instante desta volta e um espião em volta da release real); as outras etapas ficam fora da costura.
async function varrer(casa, at, liberadas) {
  const voltas = []
  const fora = async () => ({ result: 'fora-da-costura' })
  const saida = await tratarHookVarredura({ hook_event_name: 'Stop' }, { OMNI_HOME: casa }, {
    casaDoOmni: () => casa,
    withMaintenanceLock: async (_casa, operacao) => operacao(),
    compatibilidade: compatibilidadeNaPropriaRaiz(),
    varrerAtividadesDoDia: fora,
    auditarSaudeSistema: fora,
    processarFilaEvalPersonalidade: fora,
    processarReleasePendenteMelhoria: async (c) => {
      const volta = await processarReleasePendenteMelhoria(c, {
        at,
        releaseOperational: async (args) => {
          const release = await prepararReleaseAutonomaOperacional(args)
          liberadas.push(release)
          return release
        }
      })
      voltas.push(volta)
      return volta
    },
    sincronizarMissoesDuraveis: fora,
    sincronizarAprendizadoOperacional: fora,
    registrarTelemetriaAutocorrecao: async () => ({ status: 'healthy' })
  })
  assert.equal(saida.stages.find((item) => item.stage === 'operational-release')?.status, 'fulfilled')
  assert.equal(voltas.length, 1)
  return { saida, volta: voltas[0] }
}

// O que o turno seguinte do dono receberia: o UserPromptSubmit monta pelo contextoProximaAutomacaoClaude.
async function briefingDoTurno(casa, at) {
  const proxima = await contextoProximaAutomacaoClaude(casa, { sessionId: 'sessao-da-costura', at })
  const despacho = await prepararDespachoAutomaticoMelhoria(casa, { sessionId: 'sessao-da-costura' }, { at })
  const ciclo = await lerCicloOperacional(casa)
  return { contexto: proxima.context, despacho: despacho.result, delegacoes: ciclo.delegations.length }
}

const mais = (instante, segundos) => new Date(Date.parse(instante) + segundos * 1000).toISOString()

test('costura EN2.1×EN3.8: release pela varredura sem concessão cai no ramo genérico, esgota no teto, não reabre e não reinjeta briefing', async () => {
  const { casa, repo } = await regraEsperandoRelease()
  const liberadas = []
  let reinjecoes = 0
  try {
    const inicial = (await lerAutomacaoMelhorias(casa)).jobs
    assert.equal(inicial.length, 1)
    assert.equal(inicial[0].state, 'awaiting-release')
    assert.equal(inicial[0].attempts, 0)
    assert.equal(inicial[0].releaseAttempts, 0)
    const cabeca = git(repo, ['rev-parse', 'HEAD']).trim()

    // Espera de hoje no ramo genérico (EN3.8): 600 s, 1200 s, 2400 s e o teto de 3600 s.
    const esperas = [600, 1200, 2400, 3600]
    const ids = new Set()
    let at = '2031-01-01T00:03:00.000Z'
    for (let volta = 1; volta <= 5; volta += 1) {
      const { saida, volta: resultado } = await varrer(casa, at, liberadas)
      // A varredura nunca fala no turno: nada de contexto adicional, só fingerprints.
      assert.equal(saida.suppressOutput, true)
      assert.equal(saida.hookSpecificOutput, undefined)
      assert.doesNotMatch(JSON.stringify(saida), /additionalContext|implementation-dispatch-required|briefing/i)

      // A release real negou no despacho, sem escrever nada: é a consulta da rotina, com ID.
      const release = liberadas.at(-1)
      assert.equal(liberadas.length, volta)
      assert.equal(release.result, 'awaiting-authority')
      assert.equal(release.stage, 'awaiting-authority')
      assert.equal(release.workingTree, 'untouched')
      assert.equal(release.authorityDecision, 'sem-concessao-registrada')
      assert.equal(release.authority.state, 'preparado')
      assert.equal(release.authority.preEffectConsultations, 0, 'negada no despacho: não houve efeito a consultar')
      assert.equal(release.authority.consultations.length, 1)
      const [consulta] = release.authority.consultations
      assert.match(consulta.consultaId, ID_DA_CONSULTA)
      assert.equal(consulta.momento, 'despacho')
      assert.equal(consulta.resultado, 'negar')
      assert.equal(consulta.motivo, 'sem-concessao-registrada')
      assert.equal(consulta.instanteDeclarado, at, 'o instante da varredura só é registrado')
      ids.add(consulta.consultaId)

      // O ramo genérico de hoje (não é do EN2.1 mudar): tentativa gasta, espera crescente, teto.
      assert.equal(resultado.releaseResult, 'awaiting-authority')
      assert.equal(resultado.result, 'awaiting-authority')
      const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
      assert.equal(job.releaseAttempts, volta)
      assert.equal(job.attempts, 0)
      if (volta < 5) {
        assert.equal(job.state, 'awaiting-release')
        assert.equal(job.reasonFingerprint, sha256('operational-release:awaiting-authority'))
        assert.equal((Date.parse(job.releaseRetryAt) - Date.parse(at)) / 1000, esperas[volta - 1])
      } else {
        assert.equal(job.state, 'exhausted')
        assert.equal(job.terminalReason, 'attempts-exhausted')
        assert.equal(job.reasonFingerprint, sha256('attempts-exhausted:release'))
        assert.equal(job.releaseRetryAt, null)
      }

      // O turno seguinte não recebe briefing nem delegação nova (EN1.9: reinjeção = 0).
      const turno = await briefingDoTurno(casa, at)
      if (turno.contexto !== null) reinjecoes += 1
      assert.equal(turno.contexto, null)
      assert.equal(turno.despacho, volta < 5 ? 'pipeline-busy' : 'idle')
      assert.equal(turno.delegacoes, 0)

      if (volta === 1) {
        // Antes da hora marcada a varredura não tenta de novo (nem consulta).
        const cedo = await varrer(casa, mais(job.releaseRetryAt, -1), liberadas)
        assert.equal(cedo.volta.result, 'idle')
        assert.equal(liberadas.length, 1)
        assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].releaseAttempts, 1)
      }
      if (volta < 5) at = mais(job.releaseRetryAt, 1)
    }
    assert.equal(ids.size, 5, 'cada volta consulta de novo, com ID próprio')

    // Depois do teto: a varredura fica ociosa, o job não reabre e nada é reinjetado.
    const depois = mais(at, 7200)
    const ociosa = await varrer(casa, depois, liberadas)
    assert.equal(ociosa.volta.result, 'idle')
    assert.equal(liberadas.length, 5)
    const jobs = (await lerAutomacaoMelhorias(casa)).jobs
    assert.equal(jobs.length, 1, 'reabertura = 0')
    assert.equal(jobs[0].state, 'exhausted')
    const turno = await briefingDoTurno(casa, depois)
    if (turno.contexto !== null) reinjecoes += 1
    assert.equal(turno.despacho, 'idle')
    assert.equal(reinjecoes, 0, 'EN1.9: reinjeção repetida = 0')

    // Consultar não grava: o registro nem existe. EN3.5: a materialização foi para o ramo isolado,
    // então o checkout do dono segue limpo e o único commit novo é o do ramo omni/evolucao.
    await assert.rejects(readFile(caminhoRegistroAutoridade(casa)), { code: 'ENOENT' })
    assert.equal(git(repo, ['rev-parse', 'HEAD']).trim(), cabeca, 'commit = 0')
    assert.equal(git(repo, ['rev-list', '--count', 'HEAD']).trim(), '1')
    assert.equal(git(repo, ['status', '--porcelain', '--untracked-files=all']).trim(), '')
    assert.equal(git(repo, ['rev-parse', 'refs/heads/omni/evolucao^']).trim(), cabeca)
    assert.equal(git(repo, ['rev-list', '--count', 'refs/heads/omni/evolucao']).trim(), '2')
    assert.match(git(repo, ['show', `refs/heads/omni/evolucao:${ARTEFATO}`]), /"rules": \[\s*\{/)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

// A mesma solicitação do despacho de melhoria (automacao-melhorias.test.mjs:124).
function solicitacaoDaAutocorrecao(sessionId, chave) {
  return {
    sessionId,
    idempotencyKey: `operational-improvement:${chave}:1`,
    destinationCapability: 'omni-self-correction',
    authorityMode: 'standing-self-correction',
    brief: {
      objective: `Implementar autocorrecao operacional ${chave}`,
      scope: [`candidate:${chave}`, `target-fingerprint:${'c'.repeat(64)}`],
      constraints: [
        'somente repositorio canonico configurado do Omni',
        'mudanca reversivel sem segredos privilegios custos ou expansao de objetivo',
        'publicacao e instalacao ficam para o ciclo de release'
      ],
      successCriteria: [
        'mutacao auditada no menor artefato correto',
        'readback posterior do mesmo artefato',
        'testes focais e suite completa verdes',
        'recibo estruturado com caminho portatil'
      ]
    },
    effectClasses: ['read', 'execute', 'write'],
    risk: { reversibility: 'reversible', reach: 'single-scoped-target', data: 'project', mode: 'proceed' }
  }
}

test('costura EN2.1×porta de delegação: a autocorreção permanente antiga é consultada no despacho, o negar fica gravado e o despacho segue (D5)', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-costura-porta-'))
  try {
    const at = '2031-01-01T00:00:00.000Z'
    const primeira = await criarSolicitacaoDelegacao(casa, solicitacaoDaAutocorrecao('sessao-costura', 'cand-costura'), { at })
    // O comportamento de hoje fica (D5 pendente: nada de criar, ampliar ou extinguir).
    assert.equal(primeira.result, 'prepared')
    assert.equal(primeira.dispatchRequired, true)
    assert.equal(primeira.delegation.state, 'prepared')
    assert.equal(primeira.delegation.authorityEnvelope.source, 'standing-authority')
    // A consulta do despacho: rotina, reconhecida como a autorização antiga, e negada.
    assert.equal(primeira.authority.enforcement, 'record-at-dispatch-fail-closed-at-effect')
    assert.equal(primeira.authority.recognizedSource, 'autorizacao-permanente-antiga-aguarda-decisao-d5')
    const consulta = primeira.authority.dispatchConsultation
    assert.match(consulta.consultaId, ID_DA_CONSULTA)
    assert.equal(consulta.momento, 'despacho')
    assert.equal(consulta.resultado, 'negar')
    assert.equal(consulta.motivo, 'sem-concessao-registrada')
    assert.equal(consulta.concessao, null)
    assert.equal(consulta.instanteDeclarado, at)

    // A mesma chave volta a mesma delegação, com uma consulta nova (o recibo de cada despacho).
    const repetida = await criarSolicitacaoDelegacao(casa, solicitacaoDaAutocorrecao('sessao-costura', 'cand-costura'), { at })
    assert.equal(repetida.result, 'duplicate')
    assert.equal(repetida.delegation.id, primeira.delegation.id)
    assert.notEqual(repetida.authority.dispatchConsultation.consultaId, consulta.consultaId)
    assert.equal(repetida.authority.dispatchConsultation.resultado, 'negar')

    // Consultar não grava concessão nem registro.
    await assert.rejects(readFile(caminhoRegistroAutoridade(casa)), { code: 'ENOENT' })
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

const RAIZ = fileURLToPath(new URL('../', import.meta.url))
const HORA = 60 * 60 * 1000

// O modelo controlado do executor-eval-personalidade.test.mjs: a candidata responde o esperado e o juiz aprova.
async function respostaControlada(request) {
  const payload = JSON.parse(request.prompt)
  if (request.kind === 'judge') {
    return { decisions: payload.cases.map((item) => ({ id: item.id, passed: true, reasonCode: 'criteria-met' })) }
  }
  const suite = JSON.parse(await readFile(join(RAIZ, 'contratos', 'eval', 'personalidade.json'), 'utf8'))
  // EN5.8: o holdout, lido no fim da rodada aprovada, responde pelo mesmo dublê.
  const holdout = JSON.parse(await readFile(join(RAIZ, 'contratos', 'eval', 'holdout-personalidade.json'), 'utf8'))
  const esperado = new Map([...suite.cases, ...holdout.cases].map((item) => [item.id, item.esperado]))
  return {
    responses: payload.cases.map((item) => ({
      id: item.id,
      text: request.kind === 'candidate' ? esperado.get(item.id) : 'Resposta neutra de controle.'
    }))
  }
}

test('costura EN2.1×eval de personalidade: release sem autoridade reagenda a promoção, sem repetir a rodada paga nem gravar recibo', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-costura-eval-'))
  const t0 = Date.parse('2026-08-29T12:00:00.000Z')
  let chamadasDoModelo = 0
  const pedidos = []
  const invoke = async (request) => {
    chamadasDoModelo += 1
    return respostaControlada(request)
  }
  // A forma que a release real devolve sem concessão no registro (release-autonoma.test.mjs, EN2.1).
  const prepareRelease = async (entrada) => {
    pedidos.push(entrada)
    assert.equal(entrada.publicacao, undefined, 'a fila do eval nunca pede publicação')
    return {
      result: 'awaiting-authority',
      classe: 'B1',
      stage: 'awaiting-authority',
      publication: 'not-requested',
      authorityDecision: 'sem-concessao-registrada',
      workingTree: 'untouched'
    }
  }
  try {
    const primeira = await processarFilaEvalPersonalidade({ casa, pluginRoot: RAIZ, invoke, now: t0, prepareRelease })
    assert.equal(primeira.result, 'retry-scheduled')
    assert.equal(primeira.promotion.result, 'awaiting-authority')
    const estado = JSON.parse(await readFile(join(casa, 'evals', 'personality-automation.json'), 'utf8'))
    assert.equal(estado.status, 'retry-scheduled')
    assert.equal(estado.last.phase, 'promotion-retry')
    assert.equal(estado.last.promotion, 'awaiting-authority')
    assert.equal(estado.last.promotedReleaseFingerprint, null)
    const depoisDoEval = chamadasDoModelo
    assert.ok(depoisDoEval > 0)

    // Passado o backoff, a promoção consulta de novo pela release; a rodada paga não se repete.
    const segunda = await processarFilaEvalPersonalidade({ casa, pluginRoot: RAIZ, invoke, now: t0 + HORA + 1, prepareRelease })
    assert.equal(segunda.result, 'retry-scheduled')
    assert.equal(segunda.promotion.result, 'awaiting-authority')
    assert.equal(chamadasDoModelo, depoisDoEval)
    assert.equal(pedidos.length, 2)
    await assert.rejects(readFile(join(casa, 'learning', 'evolution-receipts.json')), { code: 'ENOENT' })
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
