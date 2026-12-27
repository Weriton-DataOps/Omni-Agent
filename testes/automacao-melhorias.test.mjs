import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm as removeFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// Windows can briefly hold fixture files after asynchronous ledger flushes.
const rm = (path, options) => removeFixture(path, { ...options, maxRetries: 8, retryDelay: 25 })

import {
  adaptarFimSubagenteClaude,
  adaptarInicioSubagenteClaude,
  contextoAutomacaoFalhasClaude,
  contextoAutomacaoMelhoriasClaude,
  contextoProximaAutomacaoClaude
} from '../runtime/adaptador-claude-delegacao.mjs'
import {
  caminhoDaAutomacaoMelhorias,
  delegacoesAtivasDasMelhorias,
  exigirInicioDespachoMelhoriaAntesDaParada,
  lerAutomacaoMelhorias,
  materializarMelhoriaComBaselineConfigurada,
  prepararDespachoAutomaticoMelhoria,
  processarReleasePendenteMelhoria,
  sincronizarAutomacaoMelhorias
} from '../runtime/automacao-melhorias.mjs'
import {
  abrirTurnoAuditoria,
  registrarAcaoAuditoria
} from '../runtime/auditoria-autocorrecao.mjs'
import {
  atualizarDelegacao,
  lerCicloOperacional,
  marcarMelhoriaOperacional,
  pedirCancelamentoDelegacao,
  prepararDelegacao,
  proporMelhoriaOperacional,
  reconciliarDelegacoesOperacionais
} from '../runtime/ciclo-operacional.mjs'
import {
  configurarRepositorioCanonico,
  materializarMelhoriaConfigurada
} from '../runtime/evolucao.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { criarSolicitacaoDelegacao } from '../runtime/porta-delegacao.mjs'

async function marcarMelhoriaCarregada(casa, candidateId, {
  root,
  version,
  payloadFingerprint,
  artifactFingerprint,
  verifiedAt
}) {
  await marcarMelhoriaOperacional(casa, candidateId, {
    status: 'installed-verified',
    installedReadback: { verified: true, version, payloadFingerprint, artifactFingerprint, verifiedAt }
  }, { at: verifiedAt })
  return marcarMelhoriaOperacional(casa, candidateId, {
    status: 'loaded-verified',
    loadedReadback: {
      verified: true,
      root,
      version,
      payloadFingerprint,
      artifactFingerprint,
      verificationFingerprint: 'f'.repeat(64),
      verifiedAt
    }
  }, { at: verifiedAt })
}

async function fixture() {
  const casa = await mkdtemp(join(tmpdir(), 'omni-improvement-automation-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-improvement-automation-repo-'))
  await mkdir(join(repo, 'runtime'), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 1\n', 'utf8')
  inicializarGit(repo)
  await configurarRepositorioCanonico(casa, repo)
  const input = {
    category: 'runtime-self-correction',
    destination: 'runtime-fix',
    statement: 'Evitar repetir uma estrategia que ja falhou no runtime.'
  }
  await proporMelhoriaOperacional(casa, input, { at: '2026-08-29T10:00:00.000Z' })
  const ready = await proporMelhoriaOperacional(casa, input, { at: '2026-08-29T10:01:00.000Z' })
  const required = await materializarMelhoriaConfigurada(casa, ready.candidate.id)
  assert.equal(required.result, 'implementation-required')
  return { casa, repo, candidateId: ready.candidate.id }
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

// EN3.5: o artefato aprendido mora no ramo isolado; a release do dono o integra (avanço rápido).
function integrarRamoIsolado(repo) {
  const result = spawnSync('git', ['merge', '--ff-only', 'refs/heads/omni/evolucao'], {
    cwd: repo,
    encoding: 'utf8',
    windowsHide: true
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

function statusGit(repo) {
  const result = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: repo,
    encoding: 'utf8',
    windowsHide: true
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout.trim()
}

// O caminho legado (artefato na árvore de trabalho) segue no código para os jobs de raízes antigas
// e para a CLI; os testes da recuperação legada o pedem de forma explícita.
const materializarNaArvoreDeTrabalho = (casa, candidateId) => materializarMelhoriaConfigurada(casa, candidateId)

function tool(sessionId, id, name, filePath) {
  return {
    hook_event_name: 'PostToolUse',
    session_id: sessionId,
    tool_use_id: id,
    tool_name: name,
    tool_input: { file_path: filePath },
    cwd: filePath.replace(/[\\/][^\\/]+$/, '')
  }
}

function solicitacaoDespachoMelhoria(candidateId, targetFingerprint, generation, sessionId) {
  return {
    sessionId,
    idempotencyKey: `operational-improvement:${candidateId}:${generation}`,
    destinationCapability: 'omni-self-correction',
    authorityMode: 'standing-self-correction',
    brief: {
      objective: `Implementar autocorrecao operacional ${candidateId}`,
      scope: [`candidate:${candidateId}`, `target-fingerprint:${targetFingerprint}`],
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
    risk: {
      reversibility: 'reversible',
      reach: 'single-scoped-target',
      data: 'project',
      mode: 'proceed'
    }
  }
}

test('candidata implementation-required vira despacho neutro com autoridade limitada e store hash-only', async () => {
  const { casa, repo, candidateId } = await fixture()
  const sessionId = 'improvement-dispatch-session'
  try {
    await sincronizarAutomacaoMelhorias(casa)
    const queued = await lerAutomacaoMelhorias(casa)
    assert.equal(queued.jobs.length, 1)
    assert.equal(queued.jobs[0].state, 'queued')

    const context = await contextoAutomacaoMelhoriasClaude(casa, { sessionId })
    assert.match(context, /implementation-dispatch-required/i)
    assert.match(context, new RegExp(candidateId))
    assert.match(context, /OMNI_IMPLEMENTATION_RECEIPT/)

    const cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.delegations.length, 1)
    assert.equal(cycle.delegations[0].state, 'visible')
    assert.equal(cycle.delegations[0].target, 'omni-self-correction')
    assert.equal(cycle.delegations[0].authorityEnvelope.source, 'standing-authority')
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'dispatch-required')
    assert.equal(job.attempts, 0)
    assert.match(job.baselineRepositoryFingerprint, /^[a-f0-9]{64}$/)
    assert.match(job.baselineCommitSha, /^[a-f0-9]{40,64}$/)
    assert.match(job.baselineBranchFingerprint, /^[a-f0-9]{64}$/)
    assert.match(job.baselineStatusFingerprint, /^[a-f0-9]{64}$/)

    const gate = await exigirInicioDespachoMelhoriaAntesDaParada(casa, { sessionId })
    assert.equal(gate.decision, 'block')
    assert.match(gate.reason, new RegExp(job.delegationId))

    const raw = await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8')
    assert.doesNotMatch(raw, /Evitar repetir|runtime\/fix\.mjs/)
    assert.doesNotMatch(raw, new RegExp(repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('reconciliacao anterior ao binding recusa terminal, avanca geracao e reagenda internamente', async () => {
  const { casa, repo, candidateId } = await fixture()
  const sessionId = 'terminal-before-improvement-binding'
  try {
    await sincronizarAutomacaoMelhorias(casa, { at: '2026-08-29T10:02:00.000Z' })
    const queued = (await lerAutomacaoMelhorias(casa)).jobs[0]
    const orphan = await criarSolicitacaoDelegacao(
      casa,
      solicitacaoDespachoMelhoria(candidateId, queued.targetFingerprint, queued.generation, sessionId),
      { at: '2026-08-29T10:03:00.000Z' }
    )
    assert.equal(orphan.delegation.state, 'prepared')

    const reconciled = await reconciliarDelegacoesOperacionais(casa, {
      activeDelegationIds: [],
      at: '2026-08-29T11:04:00.000Z'
    })
    assert.equal(reconciled.cancelled, 1)

    const retry = await prepararDespachoAutomaticoMelhoria(casa, { sessionId }, {
      at: '2026-08-29T11:04:01.000Z'
    })
    assert.equal(retry.result, 'delegation-retry-scheduled')
    assert.equal(retry.request, null)
    assert.equal(retry.rejectedDelegationId, orphan.request.delegationId)
    let job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'queued')
    assert.equal(job.generation, 2)
    assert.equal(job.delegationId, null)
    assert.match(job.reasonFingerprint, /^[a-f0-9]{64}$/)
    let cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.delegations[0].state, 'cancelled')

    const recovered = await prepararDespachoAutomaticoMelhoria(casa, { sessionId }, {
      at: '2026-08-29T11:04:02.000Z'
    })
    assert.equal(recovered.result, 'dispatch-required')
    assert.notEqual(recovered.request.delegationId, orphan.request.delegationId)
    job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.generation, 2)
    assert.equal(job.delegationId, recovered.request.delegationId)
    cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.delegations.find((item) => item.id === recovered.request.delegationId).state, 'prepared')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('repositorio sujo impede o despacho antes de qualquer executor', async () => {
  const { casa, repo } = await fixture()
  const sessionId = 'dirty-baseline-session'
  try {
    await writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 99\n', 'utf8')
    const context = await contextoAutomacaoMelhoriasClaude(casa, { sessionId })
    assert.equal(context, null)
    const cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.delegations.length, 0)
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'queued')
    assert.equal(job.baselineCommitSha, null)
    assert.match(job.reasonFingerprint, /^[a-f0-9]{64}$/)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('regra portatil captura baseline antes de materializar e conclui pela mesma release', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-portable-improvement-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-portable-improvement-repo-'))
  try {
    await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(
      join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'),
      `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`,
      'utf8'
    )
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    const input = {
      category: 'operational-learning',
      destination: 'operational-rule',
      statement: 'Retomar automaticamente a correcao reversivel quando a causa concreta desaparecer.'
    }
    await proporMelhoriaOperacional(casa, input, { at: '2031-01-01T00:00:00.000Z' })
    const ready = await proporMelhoriaOperacional(casa, input, { at: '2031-01-01T00:01:00.000Z' })

    const materialized = await materializarMelhoriaComBaselineConfigurada(casa, ready.candidate.id, {
      at: '2031-01-01T00:02:00.000Z'
    })
    assert.equal(materialized.result, 'materialized-pending-release')
    const pending = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(pending.state, 'awaiting-release')
    assert.match(pending.baselineCommitSha, /^[a-f0-9]{40,64}$/)
    const candidate = (await lerCicloOperacional(casa)).improvementCandidates.find((item) =>
      item.id === ready.candidate.id
    )
    assert.equal(candidate.artifactRef.path, 'contratos/operacao/regras-aprendidas.json')

    const released = await processarReleasePendenteMelhoria(casa, {
      at: '2031-01-01T00:03:00.000Z',
      releaseOperational: async ({ baseline, allowedArtifacts }) => {
        assert.equal(baseline.commitSha, pending.baselineCommitSha)
        assert.deepEqual(allowedArtifacts, [candidate.artifactRef])
        await marcarMelhoriaCarregada(casa, candidate.id, {
          root: repo,
          version: '1.0.1',
          payloadFingerprint: 'd'.repeat(64),
          artifactFingerprint: 'e'.repeat(64),
          verifiedAt: '2031-01-01T00:03:00.000Z'
        })
        return { result: 'published-loaded-verified' }
      }
    })
    assert.equal(released.result, 'completed', JSON.stringify(released))
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'completed')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('pipeline serializa duas regras prontas ate a primeira release ficar instalada', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-serialized-improvement-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-serialized-improvement-repo-'))
  try {
    await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(
      join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'),
      `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`,
      'utf8'
    )
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    const ready = []
    for (const statement of [
      'Serializar a primeira correcao ate o readback instalado.',
      'Iniciar a segunda correcao somente com o repositorio novamente limpo.'
    ]) {
      const input = { category: 'pipeline-serialization', destination: 'operational-rule', statement }
      await proporMelhoriaOperacional(casa, input)
      ready.push((await proporMelhoriaOperacional(casa, input)).candidate)
    }

    const first = await materializarMelhoriaComBaselineConfigurada(casa, ready[0].id)
    assert.equal(first.result, 'materialized-pending-release')
    // FIXADOR-DE-DEFEITO F04: inverter em EN5.6 (AC33; E2, X5, 66.1) — hoje afirma pipeline-busy já no preparo da candidata independente;
    // a correção deixa o preparo seguir no mesmo commit; a serialização da release, abaixo, é válida. Registro: testes/fixadores-de-defeito.json.
    const secondBlocked = await materializarMelhoriaComBaselineConfigurada(casa, ready[1].id)
    assert.equal(secondBlocked.result, 'pipeline-busy')
    assert.match(secondBlocked.ownerJobFingerprint, /^[a-f0-9]{64}$/)
    assert.equal(
      (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === ready[1].id).status,
      'ready'
    )

    // EN3.5: a manutenção materializou no ramo isolado; o checkout segue limpo até o dono integrar.
    assert.equal(statusGit(repo), '')
    const released = await processarReleasePendenteMelhoria(casa, {
      releaseOperational: async () => {
        integrarRamoIsolado(repo)
        await marcarMelhoriaCarregada(casa, ready[0].id, {
          root: repo,
          version: '1.0.1',
          payloadFingerprint: '1'.repeat(64),
          artifactFingerprint: first.candidate.artifactRef.semanticFingerprint,
          verifiedAt: '2031-01-01T00:03:00.000Z'
        })
        return { result: 'published-loaded-verified' }
      }
    })
    assert.equal(released.result, 'completed')
    const second = await materializarMelhoriaComBaselineConfigurada(casa, ready[1].id)
    assert.equal(second.result, 'materialized-pending-release')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('job legado sem baseline recupera somente o artefato auditado e conclui release', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-legacy-baseline-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-legacy-baseline-repo-'))
  try {
    await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(
      join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'),
      `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`,
      'utf8'
    )
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    const input = {
      category: 'legacy-recovery',
      destination: 'operational-rule',
      statement: 'Recuperar candidata antiga sem inventar um baseline anterior.'
    }
    await proporMelhoriaOperacional(casa, input)
    const ready = await proporMelhoriaOperacional(casa, input)
    const materialized = await materializarMelhoriaConfigurada(casa, ready.candidate.id)
    assert.equal(materialized.result, 'materialized-pending-release')
    await sincronizarAutomacaoMelhorias(casa)
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].baselineCommitSha, null)

    const released = await processarReleasePendenteMelhoria(casa, {
      recoverInstalled: async () => ({
        result: 'artifact-not-in-loaded-release',
        observationFingerprint: '2'.repeat(64)
      }),
      releaseOperational: async ({ baseline, allowedArtifacts }) => {
        assert.match(baseline.commitSha, /^[a-f0-9]{40,64}$/)
        assert.deepEqual(allowedArtifacts, [materialized.candidate.artifactRef])
        await marcarMelhoriaCarregada(casa, ready.candidate.id, {
          root: repo,
          version: '1.0.1',
          payloadFingerprint: '3'.repeat(64),
          artifactFingerprint: materialized.candidate.artifactRef.semanticFingerprint,
          verifiedAt: '2031-01-01T00:03:00.000Z'
        })
        return { result: 'published-loaded-verified' }
      }
    })
    assert.equal(released.result, 'completed', JSON.stringify(released))
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'completed')
    assert.match(job.baselineCommitSha, /^[a-f0-9]{40,64}$/)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('job legado sem prova de prebaseline vai a terminal com motivo, sem retry cego, e libera a fila', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-unrecoverable-baseline-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-unrecoverable-baseline-repo-'))
  try {
    await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(
      join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'),
      `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`,
      'utf8'
    )
    await writeFile(join(repo, 'README.md'), 'baseline\n', 'utf8')
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    const input = {
      category: 'legacy-unrecoverable',
      destination: 'operational-rule',
      statement: 'Nao alegar baseline quando ha mudanca alheia no repositorio.'
    }
    await proporMelhoriaOperacional(casa, input)
    const ready = await proporMelhoriaOperacional(casa, input)
    await materializarMelhoriaConfigurada(casa, ready.candidate.id)
    await writeFile(join(repo, 'README.md'), 'mudanca alheia\n', 'utf8')
    await sincronizarAutomacaoMelhorias(casa)
    let releaseCalls = 0
    const inputProcess = {
      recoverInstalled: async () => ({
        result: 'artifact-not-in-loaded-release',
        observationFingerprint: '4'.repeat(64)
      }),
      releaseOperational: async () => { releaseCalls += 1; throw new Error('nao deve publicar') }
    }
    const first = await processarReleasePendenteMelhoria(casa, inputProcess)
    const second = await processarReleasePendenteMelhoria(casa, inputProcess)
    // EN3.8 (V4, E2): sem prova do baseline o item não anda com a mesma entrada; vai a terminal com
    // motivo na primeira volta e a varredura seguinte não o tenta de novo.
    assert.equal(first.result, 'unrecoverable')
    assert.equal(first.terminalReason, 'legacy-baseline-unprovable')
    assert.equal(first.baselineRecoveryResult, 'legacy-baseline-unprovable')
    assert.equal(first.baselineRecoveryObservation.changedPathCount, 2)
    assert.equal(second.result, 'idle')
    assert.equal(releaseCalls, 0)
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'unrecoverable')
    assert.equal(job.terminalReason, 'legacy-baseline-unprovable')
    assert.equal(job.releaseAttempts, 0)
    assert.equal(job.releaseRetryAt, null)
    assert.match(job.reasonFingerprint, /^[a-f0-9]{64}$/)

    // A fila serial foi liberada: outra candidata pronta chega ao portão do repositório limpo (que
    // recusa por causa da mudança alheia, como deve), e não para em pipeline-busy atrás do terminal.
    const outra = {
      category: 'legacy-unrecoverable',
      destination: 'operational-rule',
      statement: 'Segunda regra que precisa da fila serial livre depois do terminal.'
    }
    await proporMelhoriaOperacional(casa, outra)
    const pronta = await proporMelhoriaOperacional(casa, outra)
    const liberada = await materializarMelhoriaComBaselineConfigurada(casa, pronta.candidate.id)
    assert.equal(liberada.result, 'repository-not-clean')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('baseline divergente recaptura o novo HEAD quando resta somente o artefato auditado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-recapture-baseline-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-recapture-baseline-repo-'))
  try {
    await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(
      join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'),
      `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`,
      'utf8'
    )
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    const input = {
      category: 'baseline-forward-recovery',
      destination: 'operational-rule',
      statement: 'Recapturar o baseline quando outro commit seguro avancou o HEAD.'
    }
    await proporMelhoriaOperacional(casa, input)
    const ready = await proporMelhoriaOperacional(casa, input)
    // Recuperação legada: o artefato na árvore de trabalho. O par isolado está em evolucao-isolada.test.mjs.
    await materializarMelhoriaComBaselineConfigurada(casa, ready.candidate.id, {
      materialize: materializarNaArvoreDeTrabalho
    })
    const oldBaseline = (await lerAutomacaoMelhorias(casa)).jobs[0].baselineCommitSha

    await writeFile(join(repo, 'history.txt'), 'commit concorrente controlado\n', 'utf8')
    for (const args of [['add', 'history.txt'], ['commit', '-m', 'advance unrelated baseline']]) {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
      assert.equal(result.status, 0, result.stderr || result.stdout)
    }
    const newHead = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true
    }).stdout.trim()
    assert.notEqual(newHead, oldBaseline)

    const recaptured = await processarReleasePendenteMelhoria(casa, {
      releaseOperational: async () => ({ result: 'baseline-diverged' })
    })
    assert.equal(recaptured.result, 'baseline-recaptured')
    assert.equal(recaptured.recoveryResult, 'recovered-single-audited-artifact')
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].baselineCommitSha, newHead)

    const candidate = (await lerCicloOperacional(casa)).improvementCandidates.find((item) =>
      item.id === ready.candidate.id
    )
    const completed = await processarReleasePendenteMelhoria(casa, {
      releaseOperational: async ({ baseline }) => {
        assert.equal(baseline.commitSha, newHead)
        await marcarMelhoriaCarregada(casa, candidate.id, {
          root: repo,
          version: '1.0.1',
          payloadFingerprint: '5'.repeat(64),
          artifactFingerprint: candidate.artifactRef.semanticFingerprint,
          verifiedAt: '2031-01-01T00:03:00.000Z'
        })
        return { result: 'published-loaded-verified' }
      }
    })
    assert.equal(completed.result, 'completed')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

// EN4.1: a raiz instalada mudou no meio e a trava da release recusou. Não é falha da release: o job
// não gasta tentativa nem ganha espera, e a próxima varredura na raiz certa retoma.
test('release recusada dentro da trava pela compatibilidade nao gasta tentativa nem agenda espera', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en41-melhoria-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-en41-melhoria-repo-'))
  try {
    await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(
      join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'),
      `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`,
      'utf8'
    )
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    const input = {
      category: 'compatibility-refusal',
      destination: 'operational-rule',
      statement: 'Release recusada pela troca de raiz espera a sessao na raiz certa.'
    }
    await proporMelhoriaOperacional(casa, input)
    const ready = await proporMelhoriaOperacional(casa, input)
    await materializarMelhoriaComBaselineConfigurada(casa, ready.candidate.id, {
      materialize: materializarNaArvoreDeTrabalho
    })
    const antes = (await lerAutomacaoMelhorias(casa)).jobs[0]
    const recusada = await processarReleasePendenteMelhoria(casa, {
      releaseOperational: async () => ({ result: 'recusado-pela-compatibilidade', compatibilidade: { momento: 'antes-do-commit' } })
    })
    assert.equal(recusada.result, 'recusado-pela-compatibilidade')
    const depois = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(depois.state, 'awaiting-release')
    assert.equal(depois.releaseAttempts, antes.releaseAttempts, 'nenhuma tentativa gasta')
    assert.equal(depois.releaseRetryAt, antes.releaseRetryAt, 'nenhuma espera agendada')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

// G5 (revisão do EN5.10c): a release recusada pela recuperação pendente do veto espera a resolução sem gastar
// tentativa nem agendar espera: o teto não pode levar o job a terminal enquanto o dono não resolve.
test('G5 recuperacao pendente: release recusada por owner-veto-recovery-pending nao gasta tentativa nem agenda espera', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g5-melhoria-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-g5-melhoria-repo-'))
  try {
    await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(
      join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'),
      `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`,
      'utf8'
    )
    inicializarGit(repo)
    await configurarRepositorioCanonico(casa, repo)
    const input = {
      category: 'owner-correction',
      destination: 'operational-rule',
      statement: 'Release recusada pela recuperacao pendente do veto espera o dono resolver (fixture G5).'
    }
    await proporMelhoriaOperacional(casa, input)
    const ready = await proporMelhoriaOperacional(casa, input)
    await materializarMelhoriaComBaselineConfigurada(casa, ready.candidate.id, {
      materialize: materializarNaArvoreDeTrabalho
    })
    const antes = (await lerAutomacaoMelhorias(casa)).jobs[0]
    const recusada = await processarReleasePendenteMelhoria(casa, {
      releaseOperational: async () => ({
        result: 'owner-veto-recovery-pending',
        reason: 'owner-veto-recovery-pending',
        recovery: { verified: true, pending: [{ path: 'contratos/operacao/regras-aprendidas.json', entryId: 'improvement-ficticia' }] }
      })
    })
    assert.equal(recusada.result, 'owner-veto-recovery-pending')
    const depois = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(depois.state, 'awaiting-release', 'o job continua esperando a release')
    assert.equal(depois.releaseAttempts, antes.releaseAttempts, 'nenhuma tentativa gasta com a recuperação pendente')
    assert.equal(depois.releaseRetryAt, antes.releaseRetryAt, 'nenhuma espera agendada')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('arbitro expoe uma unica fila por hook e deixa a melhoria para o ciclo seguinte', async () => {
  const { casa, repo } = await fixture()
  const sessionId = 'automation-arbiter-session'
  try {
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'corrija as falhas e melhorias pendentes sem misturar os executores'
    })
    const failure = {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'permission',
      signature: 'permission denied no gate local'
    }
    for (let index = 1; index <= 3; index += 1) {
      await registrarFalha(casa, { ...failure, evidenceId: `arbiter-failure-${index}` })
    }

    const first = await contextoProximaAutomacaoClaude(casa, { sessionId })
    assert.equal(first.kind, 'failure')
    assert.match(first.context, /failure-dispatch-required/i)
    assert.doesNotMatch(first.context, /implementation-dispatch-required/i)
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 1)
    const waitingImprovement = (await lerAutomacaoMelhorias(casa)).jobs
    assert.equal(waitingImprovement.length, 1)
    assert.equal(waitingImprovement[0].state, 'queued')
    assert.equal(waitingImprovement[0].delegationId, null)

    const delegationId = (await lerCicloOperacional(casa)).delegations[0].id
    const started = await adaptarInicioSubagenteClaude(casa, {
      hook_event_name: 'SubagentStart',
      session_id: sessionId,
      delegation_id: delegationId,
      agent_id: 'failure-arbiter-executor',
      agent_type: 'general-purpose',
      cwd: repo
    })
    assert.equal(started.result, 'running')

    const second = await contextoProximaAutomacaoClaude(casa, { sessionId })
    assert.equal(second.kind, 'executor-running')
    assert.equal(second.context, null)
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('segundo job de fonte nao abre enquanto o primeiro executor ainda esta ativo', async () => {
  const { casa, repo } = await fixture()
  const sessionId = 'serialized-source-dispatch-session'
  try {
    const secondInput = {
      category: 'runtime-self-correction-second',
      destination: 'runtime-fix',
      statement: 'Corrigir uma segunda falha somente depois da primeira release instalada.'
    }
    await proporMelhoriaOperacional(casa, secondInput)
    const secondReady = await proporMelhoriaOperacional(casa, secondInput)
    await materializarMelhoriaConfigurada(casa, secondReady.candidate.id)
    await sincronizarAutomacaoMelhorias(casa)
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs.length, 2)

    const firstContext = await contextoAutomacaoMelhoriasClaude(casa, { sessionId })
    assert.match(firstContext, /implementation-dispatch-required/i)
    const firstJob = (await lerAutomacaoMelhorias(casa)).jobs.find((item) => item.state === 'dispatch-required')
    await adaptarInicioSubagenteClaude(casa, {
      hook_event_name: 'SubagentStart',
      session_id: sessionId,
      delegation_id: firstJob.delegationId,
      agent_id: 'serialized-first-executor',
      agent_type: 'general-purpose',
      cwd: repo
    })

    const secondContext = await contextoProximaAutomacaoClaude(casa, { sessionId })
    assert.equal(secondContext.context, null)
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 1)
    const jobs = await lerAutomacaoMelhorias(casa)
    assert.equal(jobs.jobs.filter((item) => item.state === 'running').length, 1)
    assert.equal(jobs.jobs.filter((item) => item.state === 'queued').length, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('falha nova nao atropela melhoria ja exposta no PostToolUseFailure', async () => {
  const { casa, repo } = await fixture()
  const sessionId = 'automation-existing-improvement-session'
  try {
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'execute a autocorrecao operacional e preserve a fila unica'
    })
    const visible = await contextoAutomacaoMelhoriasClaude(casa, { sessionId })
    assert.match(visible, /implementation-dispatch-required/i)
    const improvementDelegation = (await lerCicloOperacional(casa)).delegations[0]

    const failure = {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'permission',
      signature: 'permission denied durante o gate focal'
    }
    for (let index = 1; index <= 3; index += 1) {
      await registrarFalha(casa, { ...failure, evidenceId: `existing-improvement-failure-${index}` })
    }
    const arbitration = await contextoProximaAutomacaoClaude(casa, {
      sessionId,
      hookEventName: 'PostToolUseFailure'
    })
    assert.equal(arbitration.kind, 'improvement-pending')
    assert.equal(arbitration.context, null)
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 1)

    await adaptarInicioSubagenteClaude(casa, {
      hook_event_name: 'SubagentStart',
      session_id: sessionId,
      delegation_id: improvementDelegation.id,
      agent_id: 'improvement-first-executor',
      agent_type: 'general-purpose',
      cwd: repo
    })
    const next = await contextoProximaAutomacaoClaude(casa, { sessionId })
    assert.equal(next.kind, 'executor-running')
    assert.equal(next.context, null)
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('portão de sessão viva adia o despacho autônomo e não faz nascer executor', async () => {
  const { casa, repo } = await fixture()
  const sessionId = 'automation-interactive-owner-gate-session'
  try {
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'durante a sessao viva do dono o loop nao faz nascer executor de fundo'
    })
    const failure = {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'permission',
      signature: 'permission denied durante a sessao viva do dono'
    }
    for (let index = 1; index <= 3; index += 1) {
      await registrarFalha(casa, { ...failure, evidenceId: `interactive-owner-gate-${index}` })
    }
    // Sem o portão este estado despacharia (kind 'failure', cria delegação + briefing e
    // faz nascer o executor de fundo que roda a suíte). Com interactiveOwnerSession o loop
    // adia: nada nasce no meio do turno do dono. O teste da linha ~700 fixa o caminho
    // não-portado (default false) continuando a despachar — este fixa o portado.
    const gated = await contextoProximaAutomacaoClaude(casa, {
      sessionId,
      hookEventName: 'PostToolUseFailure',
      interactiveOwnerSession: true
    })
    assert.equal(gated.kind, 'deferred-interactive-session')
    assert.equal(gated.context, null)
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 0)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('arbitro recupera dois despachos legados simultaneos e adia a melhoria com trilha auditavel', async () => {
  const { casa, repo } = await fixture()
  const sessionId = 'automation-legacy-double-dispatch-session'
  try {
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'recupere os dois despachos antigos sem vincular o executor ao briefing errado'
    })
    const improvementContext = await contextoAutomacaoMelhoriasClaude(casa, { sessionId })
    assert.match(improvementContext, /implementation-dispatch-required/i)
    const improvementJobBefore = (await lerAutomacaoMelhorias(casa)).jobs[0]

    const failure = {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'permission',
      signature: 'permission denied em despacho legado concorrente'
    }
    for (let index = 1; index <= 3; index += 1) {
      await registrarFalha(casa, { ...failure, evidenceId: `legacy-double-${index}` })
    }
    const failureContext = await contextoAutomacaoFalhasClaude(casa, { sessionId })
    assert.match(failureContext, /failure-dispatch-required/i)
    assert.equal((await lerCicloOperacional(casa)).delegations.filter((item) => item.state === 'visible').length, 2)

    const arbitration = await contextoProximaAutomacaoClaude(casa, { sessionId })
    assert.equal(arbitration.kind, 'failure')
    assert.match(arbitration.context, /failure-dispatch-required/i)
    assert.equal(arbitration.deferredImprovementJobId, improvementJobBefore.id)

    const improvementJobAfter = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(improvementJobAfter.state, 'queued')
    assert.equal(improvementJobAfter.generation, improvementJobBefore.generation + 1)
    assert.equal(improvementJobAfter.delegationId, null)
    assert.match(improvementJobAfter.reasonFingerprint, /^[a-f0-9]{64}$/)
    const cycle = await lerCicloOperacional(casa)
    const deferred = cycle.delegations.find((item) => item.id === improvementJobBefore.delegationId)
    assert.equal(deferred.state, 'cancelled')
    assert.equal(deferred.finalOutcome, 'cancelled')
    assert.match(deferred.reasonFingerprint, /^[a-f0-9]{64}$/)
    assert.equal(cycle.delegations.filter((item) => item.state === 'visible').length, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('inicio real, mutacao, readback e recibo avancam para release sem alegar conclusao instalada', async () => {
  const { casa, repo, candidateId } = await fixture()
  const sessionId = 'improvement-execution-session'
  const agentId = 'improvement-executor-1'
  const artifact = join(repo, 'runtime', 'fix.mjs')
  try {
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'execute a autocorrecao pendente do Omni e verifique o resultado'
    }, { at: '2030-01-01T00:00:00.000Z' })
    await contextoAutomacaoMelhoriasClaude(casa, { sessionId, at: '2030-01-01T00:00:01.000Z' })
    const dispatched = (await lerAutomacaoMelhorias(casa)).jobs[0]
    const started = await adaptarInicioSubagenteClaude(casa, {
      hook_event_name: 'SubagentStart',
      session_id: sessionId,
      delegation_id: dispatched.delegationId,
      agent_id: agentId,
      agent_type: 'general-purpose',
      cwd: repo
    }, { at: '2030-01-01T00:00:02.000Z' })
    assert.equal(started.result, 'running')
    assert.equal(started.automation.result, 'running')
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].attempts, 1)

    await writeFile(artifact, 'export const value = 2\n', 'utf8')
    await registrarAcaoAuditoria(
      casa,
      tool(sessionId, 'implementation-write', 'Write', artifact),
      { at: '2030-01-01T00:00:03.000Z' }
    )
    await registrarAcaoAuditoria(
      casa,
      tool(sessionId, 'implementation-readback', 'Read', artifact),
      { at: '2030-01-01T00:00:04.000Z' }
    )

    const reported = await adaptarFimSubagenteClaude(casa, {
      hook_event_name: 'SubagentStop',
      session_id: sessionId,
      delegation_id: dispatched.delegationId,
      agent_id: agentId,
      agent_type: 'general-purpose',
      agent_transcript_path: join(casa, 'agent-transcript.jsonl'),
      cwd: repo,
      last_assistant_message: [
        'Patch e readback realizados; gates retornaram verdes.',
        `OMNI_IMPLEMENTATION_RECEIPT {"candidateId":"${candidateId}","artifact":"runtime/fix.mjs"}`
      ].join('\n')
    }, { at: '2030-01-01T00:00:05.000Z' })
    assert.equal(reported.result, 'reported')
    assert.equal(reported.automation.result, 'materialized-pending-release')

    const cycle = await lerCicloOperacional(casa)
    const candidate = cycle.improvementCandidates.find((item) => item.id === candidateId)
    assert.equal(candidate.status, 'materialized-pending-release')
    assert.equal(candidate.artifactRef.path, 'runtime/fix.mjs')
    assert.match(candidate.artifactRef.contentFingerprint, /^[a-f0-9]{64}$/)
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'awaiting-release')
    assert.notEqual(job.state, 'completed')
    const delegation = cycle.delegations.find((item) => item.id === job.delegationId)
    assert.equal(delegation.state, 'closed')
    assert.equal(delegation.finalOutcome, 'verified')
    assert.match(delegation.verificationAuditActionId, /^audit-action-/)
    assert.match(delegation.verificationAuditEvidenceId, /^audit-evidence-/)

    const deferredRelease = await processarReleasePendenteMelhoria(casa, {
      at: '2030-01-01T00:00:06.000Z',
      releaseOperational: async (input) => {
        assert.equal(input.candidateId, candidateId)
        assert.equal(input.baseline.contract, 'omni-operational-release-baseline-v1')
        assert.deepEqual(input.allowedArtifacts, [candidate.artifactRef])
        return { result: 'release-retryable', errorFingerprint: 'b'.repeat(64) }
      }
    })
    assert.equal(deferredRelease.result, 'release-retryable')
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'awaiting-release')
    assert.ok((await lerAutomacaoMelhorias(casa)).jobs[0].releaseRetryAt)

    const released = await processarReleasePendenteMelhoria(casa, {
      at: '2030-01-01T00:11:00.000Z',
      releaseOperational: async (input) => {
        assert.equal(input.candidateId, candidateId)
        await marcarMelhoriaCarregada(casa, candidateId, {
          root: repo,
          version: '1.0.1',
          payloadFingerprint: 'a'.repeat(64),
          artifactFingerprint: candidate.artifactRef.contentFingerprint,
          verifiedAt: '2030-01-01T00:11:00.000Z'
        })
        return { result: 'published-loaded-verified' }
      }
    })
    assert.equal(released.result, 'completed')
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'completed')
    assert.equal(
      (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === candidateId).status,
      'loaded-verified'
    )
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('relato sem recibo nao morre: agenda nova geracao para reteste', async () => {
  const { casa, repo } = await fixture()
  const sessionId = 'improvement-retry-session'
  try {
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'corrija a melhoria operacional pendente'
    }, { at: '2030-01-01T00:00:00.000Z' })
    await contextoAutomacaoMelhoriasClaude(casa, { sessionId, at: '2030-01-01T00:00:01.000Z' })
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    await adaptarInicioSubagenteClaude(casa, {
      session_id: sessionId,
      delegation_id: job.delegationId,
      agent_id: 'executor-sem-recibo',
      agent_type: 'general-purpose',
      cwd: repo
    }, { at: '2030-01-01T00:00:02.000Z' })
    const result = await adaptarFimSubagenteClaude(casa, {
      session_id: sessionId,
      delegation_id: job.delegationId,
      agent_id: 'executor-sem-recibo',
      agent_type: 'general-purpose',
      agent_transcript_path: join(casa, 'sem-recibo.jsonl'),
      cwd: repo,
      last_assistant_message: 'Fiz algo, mas nao devolvi o recibo estruturado.'
    }, { at: '2030-01-01T00:00:03.000Z' })
    assert.equal(result.automation.result, 'receipt-required')
    const deferred = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(deferred.state, 'reported-unverified')
    assert.ok(Number.isFinite(Date.parse(deferred.retryAt)))

    await sincronizarAutomacaoMelhorias(casa, { at: '2030-01-01T01:01:00.000Z' })
    const retried = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(retried.state, 'queued')
    assert.equal(retried.generation, 2)
    assert.equal(retried.delegationId, null)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('recibo forjado sem mutacao e readback auditados nao promove a candidata', async () => {
  const { casa, repo, candidateId } = await fixture()
  const sessionId = 'improvement-forged-receipt-session'
  try {
    await abrirTurnoAuditoria(casa, {
      session_id: sessionId,
      prompt: 'corrija e verifique a melhoria operacional pendente'
    }, { at: '2030-01-02T00:00:00.000Z' })
    await contextoAutomacaoMelhoriasClaude(casa, { sessionId, at: '2030-01-02T00:00:01.000Z' })
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    await adaptarInicioSubagenteClaude(casa, {
      session_id: sessionId,
      delegation_id: job.delegationId,
      agent_id: 'executor-recibo-forjado',
      agent_type: 'general-purpose',
      cwd: repo
    }, { at: '2030-01-02T00:00:02.000Z' })
    const result = await adaptarFimSubagenteClaude(casa, {
      session_id: sessionId,
      delegation_id: job.delegationId,
      agent_id: 'executor-recibo-forjado',
      agent_type: 'general-purpose',
      agent_transcript_path: join(casa, 'recibo-forjado.jsonl'),
      cwd: repo,
      last_assistant_message: `OMNI_IMPLEMENTATION_RECEIPT {"candidateId":"${candidateId}","artifact":"runtime/fix.mjs"}`
    }, { at: '2030-01-02T00:00:03.000Z' })
    assert.equal(result.automation.result, 'implementation-unverified')
    const cycle = await lerCicloOperacional(casa)
    assert.equal(
      cycle.improvementCandidates.find((item) => item.id === candidateId).status,
      'implementation-required'
    )
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'reported-unverified')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('job que so espera despacho nao segura a delegacao alem do lease de orfa', async () => {
  // 24/09–29/09/2026: a sessao que ia despachar morreu e a delegacao ficou em visible cinco dias.
  const casa = await mkdtemp(join(tmpdir(), 'omni-melhoria-orfa-'))
  try {
    const preparada = await prepararDelegacao(casa, {
      target: 'executor-melhoria',
      prompt: 'Implemente a melhoria operacional.',
      sessionId: 'sessao-que-morreu'
    }, { at: '2026-09-24T17:11:55.000Z' })
    await atualizarDelegacao(casa, preparada.delegation.id, 'visible', {
      evidence: 'visible-melhoria-sem-despacho'
    }, { at: '2026-09-24T17:11:56.000Z' })
    const store = { jobs: [
      { state: 'dispatch-required', delegationId: preparada.delegation.id },
      { state: 'running', delegationId: 'delegation-rodando' },
      { state: 'reported-unverified', delegationId: 'delegation-relatada' },
      { state: 'completed', delegationId: 'delegation-fechada' },
      { state: 'queued', delegationId: null }
    ] }
    const ativas = delegacoesAtivasDasMelhorias(store)
    assert.deepEqual(ativas, ['delegation-rodando', 'delegation-relatada'])

    const reconciliada = await reconciliarDelegacoesOperacionais(casa, {
      activeDelegationIds: ativas,
      at: '2026-09-24T18:13:00.000Z'
    })
    assert.equal(reconciliada.cancelled, 1)
    const ciclo = await lerCicloOperacional(casa)
    assert.equal(ciclo.delegations.find((item) => item.id === preparada.delegation.id).state, 'cancelled')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// X11 até a EN5.6 (revisão do #43): um executor de pé com o cancelamento pedido e sem término do host
// ainda ocupa a vaga de execução. A melhoria pronta espera: não captura baseline nem abre delegação.
test('X11 até a EN5.6: com cancelamento sem leitura de volta, a melhoria pronta não despacha por cima nem captura baseline', async () => {
  const { casa, repo } = await fixture()
  try {
    await sincronizarAutomacaoMelhorias(casa, { at: '2026-08-29T10:02:00.000Z' })
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'queued')
    const antigo = await prepararDelegacao(casa, {
      target: 'executor-validacao-falha',
      prompt: 'Valide o padrao de falha.',
      sessionId: 'sessao-do-executor-antigo'
    }, { at: '2026-08-29T10:02:10.000Z' })
    await atualizarDelegacao(casa, antigo.delegation.id, 'visible', { evidence: 'visivel-executor-antigo' }, { at: '2026-08-29T10:02:11.000Z' })
    // O executor de pé é o provado (início correlacionado): pela opção B do DOD-OP05, o pedido sobre um
    // início sem correlação não segura a vaga (testes/cancelamento-dois-tempos.test.mjs).
    await atualizarDelegacao(casa, antigo.delegation.id, 'running', { evidence: 'inicio-executor-antigo', correlatedStart: true }, { at: '2026-08-29T10:02:12.000Z' })
    const pedido = await pedirCancelamentoDelegacao(casa, antigo.delegation.id, { reason: 'job substituido' }, { at: '2026-08-29T10:02:13.000Z' })
    assert.equal(pedido.result, 'cancellation-requested')

    const segurada = await prepararDespachoAutomaticoMelhoria(casa, { sessionId: 'sessao-da-melhoria' }, { at: '2026-08-29T10:03:00.000Z' })
    assert.deepEqual({ result: segurada.result, reason: segurada.reason, blockingDelegations: segurada.blockingDelegations },
      { result: 'pipeline-busy', reason: 'cancellation-without-readback', blockingDelegations: [antigo.delegation.id] })
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'queued')
    assert.equal(job.baselineCommitSha ?? null, null, 'o baseline não foi capturado por cima do executor de pé')
    assert.deepEqual((await lerCicloOperacional(casa)).delegations.map((item) => item.id), [antigo.delegation.id])
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

// N1 (revisão top-down da EN5.15): sem turno auditado a falha é adiada antes da porta de delegação; o
// árbitro segura a vez dela e a melhoria, que não precisa de turno, não passa na frente.
test('N1: árbitro sem turno auditado adia a falha e não deixa a melhoria passar na frente', async () => {
  const { casa, repo } = await fixture()
  const sessionId = 'automation-n1-sem-turno-session'
  const outra = 'automation-n1-controle-session'
  try {
    const idle = { hookEventName: 'PostToolUse', onlyIfIdle: true, interactiveOwnerSession: true, entregaAposMontagem: true }
    const failure = {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'permission',
      signature: 'permission denied sem turno auditado'
    }
    for (let index = 1; index <= 3; index += 1) {
      await registrarFalha(casa, { ...failure, evidenceId: `n1-sem-turno-${index}` })
    }

    const adiada = await contextoProximaAutomacaoClaude(casa, { sessionId, ...idle })
      .catch((erro) => ({ kind: `erro: ${erro.message}`, context: null }))
    assert.equal(adiada.kind, 'deferred-audited-turn-required')
    assert.equal(adiada.context, null)
    assert.equal((await lerCicloOperacional(casa)).delegations.length, 0, 'nem falha nem melhoria despachadas')
    const melhoria = (await lerAutomacaoMelhorias(casa)).jobs
    assert.ok(melhoria.every((item) => item.delegationId === null), 'a melhoria segue esperando a vez')

    // Controle: com o turno auditado, a mesma falha sai primeiro, como no árbitro de sempre.
    await abrirTurnoAuditoria(casa, { session_id: outra, prompt: 'corrija as falhas pendentes' })
    const despachada = await contextoProximaAutomacaoClaude(casa, { sessionId: outra, ...idle })
    assert.equal(despachada.kind, 'failure')
    assert.match(despachada.context, /failure-dispatch-required/i)
    assert.doesNotMatch(despachada.context, /implementation-dispatch-required/i)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})
