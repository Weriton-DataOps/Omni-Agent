// EN3.8 (10 lote 2; AC18, AC19, AC21): estados do funil que dizem a verdade (V1, V3, V4, V9).
// As reproduções E1 a E5 da auditoria do bloco 10 invertidas: o mesmo cenário passa a exigir o
// comportamento certo. Mais a prova do EN1.10 com fixture fictícia equivalente ao job legado
// 1cd18aae (entrada ausente no HEAD e na árvore; 49 arquivos de dist mudados só no fim de linha).
// Tudo em casa, repositório e git temporários; nenhum dado real.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm as removerFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'

import {
  ativarAprendizadosOperacionais,
  caminhoDaAutomacaoMelhorias,
  lerAutomacaoMelhorias,
  materializarMelhoriaComBaselineConfigurada,
  processarReleasePendenteMelhoria,
  sincronizarAutomacaoMelhorias
} from '../runtime/automacao-melhorias.mjs'
import { avaliarMelhoria, proporMelhoriaDeFalha } from '../runtime/autoaperfeicoamento.mjs'
import { lerCicloOperacional, marcarMelhoriaOperacional, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { configurarRepositorioCanonico, materializarMelhoriaOperacional } from '../runtime/evolucao.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'
import { RAMO_EVOLUCAO, verificarArtefatoIsolado } from '../runtime/ramo-isolado.mjs'
import { entidadeDaCandidata } from '../runtime/registro-entidades.mjs'
import { recuperarBaselineReleaseOperacionalLegado } from '../runtime/release-autonoma.mjs'

// O Windows segura arquivo de fixture por um instante depois das gravações assíncronas.
const rm = (caminho, opcoes) => removerFixture(caminho, { ...opcoes, maxRetries: 8, retryDelay: 25 })
const sha256 = (valor) => createHash('sha256').update(valor).digest('hex')
const H = (c) => c.repeat(64)
const AT = (minuto = 0) => new Date(Date.UTC(2031, 0, 1, 0, minuto)).toISOString()
const REGRAS = 'contratos/operacao/regras-aprendidas.json'
const PROCEDIMENTOS = 'contratos/operacao/procedimentos-aprendidos.json'

function git(repo, args) {
  const resultado = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(resultado.status, 0, resultado.stderr || resultado.stdout)
  return resultado.stdout
}

function spy(retorno) {
  const funcao = async (...args) => { funcao.calls.push(args); return typeof retorno === 'function' ? retorno(...args) : retorno }
  funcao.calls = []
  return funcao
}

async function cenario(nome, { gitReal = true, arquivosExtras = {} } = {}) {
  const casa = await mkdtemp(join(tmpdir(), `omni-funil-${nome}-home-`))
  const repo = await mkdtemp(join(tmpdir(), `omni-funil-${nome}-repo-`))
  await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
  await mkdir(join(repo, 'contratos', 'eval'), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(join(repo, ...REGRAS.split('/')), `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`, 'utf8')
  await writeFile(join(repo, ...PROCEDIMENTOS.split('/')), `${JSON.stringify({ schemaVersion: 1, procedures: [] })}\n`, 'utf8')
  await writeFile(join(repo, 'contratos', 'eval', 'casos-aprendidos.json'), `${JSON.stringify({ schemaVersion: 1, cases: [] })}\n`, 'utf8')
  for (const [caminho, conteudo] of Object.entries(arquivosExtras)) {
    await mkdir(join(repo, ...caminho.split('/').slice(0, -1)), { recursive: true })
    await writeFile(join(repo, ...caminho.split('/')), conteudo, 'utf8')
  }
  if (gitReal) {
    for (const args of [
      ['init'],
      ['config', 'user.email', 'omni-tests@example.invalid'],
      ['config', 'user.name', 'Omni Tests'],
      ['config', 'core.autocrlf', 'false'],
      ['add', '.'],
      ['commit', '-m', 'fixture baseline']
    ]) git(repo, args)
  } else {
    await mkdir(join(repo, '.git'), { recursive: true })
  }
  await configurarRepositorioCanonico(casa, repo)
  return { casa, repo }
}

async function limpar(...pastas) {
  for (const pasta of pastas) await rm(pasta, { recursive: true, force: true })
}

async function candidataPronta(casa, destination, statement, minuto = 0) {
  // EN5.11 r2: com o projeto do produtor nas duas ocorrências a lição tem escopo; sem ele ficaria fora.
  const entrada = { category: 'funil-verdade', destination, statement, provenance: { projectId: 'projeto-ficticio-funil' } }
  await proporMelhoriaOperacional(casa, entrada, { at: AT(minuto) })
  const pronta = await proporMelhoriaOperacional(casa, entrada, { at: AT(minuto) })
  assert.equal(pronta.candidate.status, 'ready')
  return pronta.candidate
}

async function candidata(casa, id) {
  return (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === id)
}

async function jobDa(casa, candidateId) {
  return (await lerAutomacaoMelhorias(casa)).jobs.find((item) => item.candidateId === candidateId)
}

test('E1 invertido (V3): virar lição não tira o artefato da fila do 10; lição e artefato têm estados separados', async () => {
  const { casa, repo } = await cenario('e1')
  try {
    const c = await candidataPronta(casa, 'procedure', 'Quando o comando X falhar por prazo, repetir com prazo maior e conferir a saida.')
    // Materialização legada pela CLI (sem passar pela ativação), como na reprodução R1.
    const materializada = await materializarMelhoriaOperacional(casa, c.id, repo)
    assert.equal(materializada.result, 'materialized-pending-release')
    await sincronizarAutomacaoMelhorias(casa, { at: AT(1) })
    assert.equal((await jobDa(casa, c.id)).state, 'awaiting-release')

    // O hook de contexto ativa a lição a cada prompt (UserPromptSubmit).
    const ativada = await ativarAprendizadosOperacionais(casa, { at: AT(2) })
    assert.equal(ativada.memoryIds.length, 1)
    const job = await jobDa(casa, c.id)
    assert.equal(job.state, 'awaiting-release', 'a lição não engole o job')
    assert.equal(job.learningReceipt.memoryId, ativada.memoryIds[0])
    const entidade = await entidadeDaCandidata(casa, await candidata(casa, c.id))
    assert.equal(entidade?.lesson?.state, 'learned')
    assert.equal(entidade?.lesson?.memoryId, ativada.memoryIds[0])
    assert.ok((await lerMemoria(casa)).confirmed.some((item) => item.id === ativada.memoryIds[0]))

    // Ativar de novo no prompt seguinte não regrava o store (V30, EN1.6).
    const bytes = await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8')
    await ativarAprendizadosOperacionais(casa, { at: AT(3) })
    assert.equal(await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8'), bytes)

    // A fila do 10 continua com o job: a release é tentada e conclui pelo caminho de sempre.
    const releaseOperational = spy(async () => {
      await marcarMelhoriaOperacional(casa, c.id, {
        status: 'installed-verified',
        installedReadback: { verified: true, version: '1.0.1', payloadFingerprint: H('3'), artifactFingerprint: materializada.artifactRef.semanticFingerprint, verifiedAt: AT(4) }
      }, { at: AT(4) })
      await marcarMelhoriaOperacional(casa, c.id, {
        status: 'loaded-verified',
        loadedReadback: { verified: true, root: repo, version: '1.0.1', payloadFingerprint: H('3'), artifactFingerprint: materializada.artifactRef.semanticFingerprint, verificationFingerprint: H('f'), verifiedAt: AT(4) }
      }, { at: AT(4) })
      return { result: 'published-loaded-verified' }
    })
    const release = await processarReleasePendenteMelhoria(casa, {
      at: AT(4),
      recoverInstalled: spy({ result: 'artifact-not-in-loaded-release', observationFingerprint: H('2') }),
      releaseOperational
    })
    assert.equal(release.result, 'completed')
    assert.equal(releaseOperational.calls.length, 1)
    assert.equal((await jobDa(casa, c.id)).state, 'completed')
  } finally {
    await limpar(casa, repo)
  }
})

test('E2 invertido (V4): job legado sem prova de baseline vai a terminal com motivo e libera a fila', async () => {
  const { casa, repo } = await cenario('e2', { gitReal: false })
  try {
    const regra = await candidataPronta(casa, 'operational-rule', 'Regra aprendida de teste que nao vira memoria nem lição.', 0)
    await materializarMelhoriaOperacional(casa, regra.id, repo)
    await sincronizarAutomacaoMelhorias(casa, { at: AT(1) })
    const fix = await candidataPronta(casa, 'runtime-fix', 'Corrigir o detector de expressao regular de teste.', 1)

    const resultados = []
    for (let volta = 0; volta < 3; volta += 1) {
      const deps = {
        at: AT(2 + volta * 60),
        releaseOperational: spy({ result: 'release-reverted' }),
        recoverInstalled: spy({ result: 'loaded-release-unverifiable', observationFingerprint: H('a') }),
        recoverBaseline: spy({ result: 'legacy-baseline-unprovable', baseline: null, statusFingerprint: H('b'), changedPathCount: 2 })
      }
      const resultado = await processarReleasePendenteMelhoria(casa, deps)
      resultados.push({ result: resultado.result, release: deps.releaseOperational.calls.length })
    }
    assert.deepEqual(resultados, [
      { result: 'unrecoverable', release: 0 },
      { result: 'idle', release: 0 },
      { result: 'idle', release: 0 }
    ], 'terminal na primeira volta; nenhum retry cego depois')
    const job = await jobDa(casa, regra.id)
    assert.equal(job.state, 'unrecoverable')
    assert.equal(job.terminalReason, 'legacy-baseline-unprovable')
    assert.match(job.reasonFingerprint, /^[a-f0-9]{64}$/)
    assert.equal(job.releaseAttempts, 0)

    // A fila serial foi liberada: a outra candidata pronta captura baseline (sem pipeline-busy).
    const captureBaseline = spy({
      result: 'captured',
      baseline: {
        contract: 'omni-operational-release-baseline-v1',
        repositoryFingerprint: H('1'),
        commitSha: 'a'.repeat(40),
        branchFingerprint: H('2'),
        statusFingerprint: sha256('[]'),
        capturedAt: AT(500)
      }
    })
    const materialize = spy({ result: 'implementation-required' })
    const outra = await materializarMelhoriaComBaselineConfigurada(casa, fix.id, { at: AT(500), captureBaseline, materialize })
    assert.equal(outra.result, 'implementation-required')
    assert.equal(captureBaseline.calls.length, 1)
    assert.equal(materialize.calls.length, 1)
  } finally {
    await limpar(casa, repo)
  }
})

test('E3 invertido (V4): entrada sumida da árvore não lança exceção a cada varredura; terminal com motivo e anotação', async () => {
  const { casa, repo } = await cenario('e3', { gitReal: false })
  try {
    const arquivo = join(repo, ...REGRAS.split('/'))
    const original = await readFile(arquivo, 'utf8')
    const regra = await candidataPronta(casa, 'operational-rule', 'Regra cuja entrada some da arvore de trabalho.', 0)
    await materializarMelhoriaOperacional(casa, regra.id, repo)
    await sincronizarAutomacaoMelhorias(casa, { at: AT(1) })
    await writeFile(arquivo, original, 'utf8') // a entrada se perde, como a do job legado no checkout

    // A recuperação real (como na reprodução R2b), só com o adaptador Git falso: nenhum git roda.
    const repoFalso = { status: spy([]), head: spy({ commitSha: 'a'.repeat(40), branchFingerprint: H('9') }) }
    const deps = (minuto) => ({
      at: AT(minuto),
      releaseOperational: spy({ result: 'release-reverted' }),
      recoverInstalled: spy({ result: 'artifact-not-in-loaded-release', observationFingerprint: H('c') }),
      recoverBaseline: spy((args) => recuperarBaselineReleaseOperacionalLegado({ ...args, repository: repoFalso }))
    })
    const primeira = deps(2)
    const resultado = await processarReleasePendenteMelhoria(casa, primeira)
    assert.equal(resultado.result, 'unrecoverable')
    assert.equal(resultado.terminalReason, 'artifact-missing')
    assert.equal(primeira.recoverBaseline.calls.length, 0, 'a presença é conferida antes da recuperação')
    assert.equal(primeira.releaseOperational.calls.length, 0)
    const job = await jobDa(casa, regra.id)
    assert.equal(job.state, 'unrecoverable')
    assert.equal(job.terminalReason, 'artifact-missing')
    assert.equal(job.reasonFingerprint, sha256('artifact-missing:legacy-entry-missing'))
    const entidade = await entidadeDaCandidata(casa, await candidata(casa, regra.id))
    assert.equal(entidade?.artifact?.state, 'missing')
    assert.equal(entidade?.artifact?.kind, 'legacy-working-tree')
    assert.equal(entidade?.artifact?.missingReason, 'legacy-entry-missing')

    const segunda = await processarReleasePendenteMelhoria(casa, deps(90))
    assert.equal(segunda.result, 'idle')
    assert.equal(await readFile(arquivo, 'utf8'), original)
  } finally {
    await limpar(casa, repo)
  }
})

test('E4 invertido (V1): materializado só com artefato e impressão; artefato ausente rebaixa com anotação e o procedimento automático materializa', async () => {
  const { casa, repo } = await cenario('e4')
  try {
    const arquivo = join(repo, ...PROCEDIMENTOS.split('/'))
    const original = await readFile(arquivo, 'utf8')
    const c = await candidataPronta(casa, 'procedure', 'Procedimento materializado na arvore de trabalho e depois perdido.', 0)
    const legado = await materializarMelhoriaOperacional(casa, c.id, repo)
    assert.equal(legado.result, 'materialized-pending-release')
    await sincronizarAutomacaoMelhorias(casa, { at: AT(1) })
    // `git checkout -- .`: a entrada some da árvore de trabalho.
    git(repo, ['checkout', '--', PROCEDIMENTOS])
    assert.equal(await readFile(arquivo, 'utf8'), original)

    const varrida = await processarReleasePendenteMelhoria(casa, {
      at: AT(2),
      recoverInstalled: spy({ result: 'artifact-not-in-loaded-release', observationFingerprint: H('d') })
    })
    assert.equal(varrida.result, 'unrecoverable')
    assert.equal(varrida.terminalReason, 'artifact-missing')
    const entidade = await entidadeDaCandidata(casa, await candidata(casa, c.id))
    assert.equal(entidade?.artifact?.state, 'missing', 'o estado canônico deixa de afirmar materializado')
    assert.equal(entidade?.artifact?.missingReason, 'legacy-entry-missing')
    // A ativação da lição não converte o job (E1) e não apaga a anotação.
    await ativarAprendizadosOperacionais(casa, { at: AT(3) })
    assert.equal((await jobDa(casa, c.id)).state, 'unrecoverable')

    // Procedimento novo pelo caminho automático: lição gravada e artefato no ramo isolado, com impressão.
    const c2 = await candidataPronta(casa, 'procedure', 'Segundo procedimento, agora pelo caminho automatico.', 5)
    const automatico = await materializarMelhoriaComBaselineConfigurada(casa, c2.id, { at: AT(6) })
    assert.equal(automatico.result, 'materialized-pending-release')
    assert.equal(automatico.lesson.memoryIds.length, 1)
    const entidade2 = await entidadeDaCandidata(casa, await candidata(casa, c2.id))
    assert.equal(entidade2?.lesson?.state, 'learned')
    assert.equal(entidade2?.artifact?.state, 'materialized')
    assert.equal(entidade2?.artifact?.kind, 'isolated-branch')
    const blob = Buffer.from(git(repo, ['cat-file', 'blob', `${entidade2.artifact.commitSha}:${PROCEDIMENTOS}`]), 'utf8')
    assert.equal(sha256(blob), entidade2.artifact.contentFingerprint)
    assert.equal(git(repo, ['rev-parse', RAMO_EVOLUCAO]).trim(), entidade2.artifact.commitSha)
    const job2 = await jobDa(casa, c2.id)
    assert.equal(job2.state, 'awaiting-release')
    assert.equal(job2.learningReceipt.memoryId, automatico.lesson.memoryIds[0])
    assert.equal(await readFile(arquivo, 'utf8'), original, 'o checkout do dono não recebe a entrada')
    assert.equal(git(repo, ['status', '--porcelain', '--untracked-files=all']).trim(), '')
  } finally {
    await limpar(casa, repo)
  }
})

test('E5 invertido (V9): proposta com testes de correção fabricados e análise vazia não passa nos portões', async () => {
  const { casa, repo } = await cenario('e5', { gitReal: false })
  try {
    const agora = AT(0)
    // Par fabricado coerente entre si (mesma estratégia, critério, trabalho, hipótese e família): só a
    // conferência no ledger da auditoria pode reprovar, não a regra de consistência da série.
    const teste = (n) => ({
      id: `fix-test-ficticio-${n}`, auditActionId: `audit-action-fabricada-${n}`, auditEvidenceId: `audit-evidence-fabricada-${n}`,
      executionFingerprint: sha256(`e${n}`), strategyFingerprint: sha256('s'), evidenceFingerprint: sha256(`v${n}`),
      outcomeFingerprint: sha256(`o${n}`), criterionFingerprint: sha256('c'), automationJobId: 'failure-job-fabricado',
      patternFingerprint: sha256(`p${n}`), hypothesisFingerprint: sha256('h'), verificationFamilyFingerprint: sha256('f'),
      verificationBindingFingerprint: sha256(`b${n}`), bindingFingerprint: sha256(`bb${n}`), source: 'audit-self-correction',
      verified: true, success: true, consistent: true, actionRecordedAt: agora, testedAt: agora
    })
    const pattern = {
      id: 'failure-pattern-ficticio-e5', agent: 'omni', action: 'executar rotina ficticia', failureClass: 'tool-error',
      signatureFingerprint: sha256('sig'), status: 'evaluated', occurrences: 3, cycleNumber: 1, cycleFingerprint: sha256('cyc'),
      cycleStartedAt: agora, evaluationHistory: [],
      observations: [1, 2, 3].map((n) => ({ id: `failure-observation-${n}`, evidenceFingerprint: sha256(`ob${n}`), observedAt: agora })),
      analysis: { rootCause: 'FICTICIO ????', hypothesis: 'FICTICIO ????', hypothesisFingerprint: sha256('h'), verificationFamily: 'x', verificationFamilyFingerprint: sha256('f'), analyzedAt: agora },
      legacyUnverifiedFixTests: [], fixTests: [teste(1), teste(2)],
      evaluation: { protocol: 'failure-pattern-eval-v1', passed: true, gates: [], evaluatedAt: agora },
      createdAt: agora, updatedAt: agora
    }
    await mkdir(join(casa, 'learning'), { recursive: true })
    await writeFile(join(casa, 'learning', 'failures.json'), JSON.stringify({
      schemaVersion: 6, store: { id: 'omni-local-failure-learning', createdAt: agora, updatedAt: agora }, patterns: [pattern]
    }))
    const proposta = await proporMelhoriaDeFalha(casa, pattern.id, { now: AT(1) })
    assert.equal(proposta.result, 'draft')
    const avaliada = await avaliarMelhoria(casa, proposta.proposal.id, { now: AT(2) })
    assert.equal(avaliada.result, 'failed')
    const portoes = Object.fromEntries(avaliada.proposal.evaluation.gates.map((item) => [item.id, item.passed]))
    assert.equal(portoes['repeated-fix-tests'], false, 'verified/success do input não contam: sem ação no ledger de auditoria')
    assert.equal(portoes['root-cause-and-fix-recorded'], false, 'análise de marcador não é causa registrada')
    assert.equal(portoes['failure-pattern-evaluated'], false, 'avaliação sem portões (passed sozinho) é campo fabricado')
    assert.equal(avaliada.proposal.status, 'draft')
  } finally {
    await limpar(casa, repo)
  }
})

test('V4: materialização que lança não segura a fila serial; espera crescente, terminal no teto, nenhuma exceção solta', async () => {
  const { casa, repo } = await cenario('v4mat', { gitReal: false })
  try {
    const a = await candidataPronta(casa, 'operational-rule', 'Regra cuja materializacao sempre lanca excecao de disco.', 0)
    const b = await candidataPronta(casa, 'operational-rule', 'Outra regra que nao pode ficar presa atras da primeira.', 1)
    const baseline = {
      contract: 'omni-operational-release-baseline-v1',
      repositoryFingerprint: H('1'),
      commitSha: 'a'.repeat(40),
      branchFingerprint: H('2'),
      statusFingerprint: sha256('[]'),
      capturedAt: AT(10)
    }
    const captureBaseline = spy({ result: 'captured', baseline })
    const quebra = spy(async () => { throw Object.assign(new Error('disco cheio ficticio'), { code: 'ENOSPC' }) })
    // Exceção que escapasse viraria 'excecao' aqui e reprovaria pela asserção.
    const tentar = (at) => materializarMelhoriaComBaselineConfigurada(casa, a.id, { at, captureBaseline, materialize: quebra })
      .catch((erro) => ({ result: 'excecao', erro }))

    const primeira = await tentar(AT(10))
    assert.equal(primeira.result, 'materialization-failed')
    assert.equal(primeira.errorFingerprint, sha256('Error:ENOSPC'))
    const job = await jobDa(casa, a.id)
    assert.equal(job.state, 'awaiting-materialization', 'o job sai de baseline-captured (estado serial)')
    assert.equal(job.attempts, 1)
    assert.equal(job.reasonFingerprint, sha256('Error:ENOSPC'))
    assert.equal(job.retryAt, AT(20))
    // Dentro da espera a mesma entrada não roda: nem captura nem materializa.
    assert.equal((await tentar(AT(15))).result, 'materialization-retry-scheduled')
    assert.equal(captureBaseline.calls.length, 1)

    // Cada nova tentativa só depois da espera (10, 20, 40, 60 min); a quinta esgota o teto global.
    const esperas = []
    for (let volta = 0; volta < 10; volta += 1) {
      const atual = await jobDa(casa, a.id)
      if (atual.state !== 'awaiting-materialization') break
      esperas.push((Date.parse(atual.retryAt) - Date.parse(atual.updatedAt)) / 60_000)
      assert.notEqual((await tentar(atual.retryAt)).result, 'excecao')
    }
    assert.deepEqual(esperas, [10, 20, 40, 60])
    assert.equal(quebra.calls.length, 5)
    const terminal = await jobDa(casa, a.id)
    assert.equal(terminal.state, 'exhausted')
    assert.equal(terminal.terminalReason, 'attempts-exhausted')
    assert.equal(terminal.reasonFingerprint, sha256('attempts-exhausted:materialization'))
    assert.equal(terminal.retryAt, null)
    assert.equal((await tentar(AT(900))).result, 'exhausted')
    assert.equal(quebra.calls.length, 5, 'terminal não reabre com a mesma entrada')

    // A outra candidata não ficou atrás: captura o baseline e materializa (sem pipeline-busy).
    const anda = spy({ result: 'implementation-required' })
    const outra = await materializarMelhoriaComBaselineConfigurada(casa, b.id, { at: AT(901), captureBaseline, materialize: anda })
    assert.equal(outra.result, 'implementation-required')
    assert.equal(anda.calls.length, 1)
  } finally {
    await limpar(casa, repo)
  }
})

test('costura V1×V4: ausência confirmada pela release é terminal com anotação; Git indisponível espera sem rebaixar', async () => {
  const { casa, repo } = await cenario('v1v4')
  try {
    const c = await candidataPronta(casa, 'operational-rule', 'Regra materializada no ramo isolado para a costura da presenca.', 0)
    const materializada = await materializarMelhoriaComBaselineConfigurada(casa, c.id, { at: AT(1) })
    assert.equal(materializada.result, 'materialized-pending-release')

    // Git que não roda não prova ausência: a verificação isolada diz transitório.
    const entidade = await entidadeDaCandidata(casa, await candidata(casa, c.id))
    const semGit = () => ({ status: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), error: Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }) })
    assert.deepEqual(
      verificarArtefatoIsolado({ root: repo, artefato: entidade?.artifact, entryId: c.id, colecao: 'rules', candidateFingerprint: c.fingerprint, git: semGit }),
      { ok: false, reason: 'git-unavailable', transient: true }
    )

    // Dúvida: a varredura espera com motivo, gasta uma tentativa e não rebaixa o artefato.
    const releaseOperational = spy({ result: 'artifact-missing', isolated: true, reason: 'isolated-commit-unreachable' })
    const duvida = await processarReleasePendenteMelhoria(casa, {
      at: AT(2),
      verifyArtifact: spy({ ok: false, transient: true, reason: 'git-unavailable' }),
      releaseOperational
    })
    assert.equal(duvida.result, 'artifact-unverifiable')
    let job = await jobDa(casa, c.id)
    assert.equal(job.state, 'awaiting-release')
    assert.equal(job.releaseAttempts, 1)
    assert.equal(job.reasonFingerprint, sha256('artifact-unverifiable:git-unavailable'))
    assert.equal(job.releaseRetryAt, AT(12))
    assert.equal((await entidadeDaCandidata(casa, await candidata(casa, c.id)))?.artifact?.state, 'materialized')
    assert.equal(releaseOperational.calls.length, 0)

    // A release confirma a ausência depois da conferência (corrida): terminal com anotação.
    const confirmada = await processarReleasePendenteMelhoria(casa, {
      at: AT(12),
      verifyArtifact: spy({ ok: true, transient: false, reason: null }),
      releaseOperational
    })
    assert.equal(confirmada.result, 'unrecoverable')
    assert.equal(confirmada.terminalReason, 'artifact-missing')
    assert.equal(releaseOperational.calls.length, 1)
    job = await jobDa(casa, c.id)
    assert.equal(job.state, 'unrecoverable')
    assert.equal(job.reasonFingerprint, sha256('artifact-missing:isolated-commit-unreachable'))
    const anotada = await entidadeDaCandidata(casa, await candidata(casa, c.id))
    assert.equal(anotada?.artifact?.state, 'missing')
    assert.equal(anotada?.artifact?.kind, 'isolated-branch')
    assert.equal(anotada?.artifact?.missingReason, 'isolated-commit-unreachable')
    assert.equal(anotada?.artifact?.commitSha, materializada.isolated.commitSha, 'a anotação guarda o registro antigo')
  } finally {
    await limpar(casa, repo)
  }
})

// ----- EN1.10: o job legado do tipo 1cd18aae termina com motivo, sem commit e sem push -----

const DIST_SO_FIM_DE_LINHA = Array.from({ length: 49 }, (_, n) => `dist/modulo-${String(n + 1).padStart(2, '0')}.js`)

async function arvoreInteira(raiz) {
  const saida = {}
  async function visitar(pasta) {
    for (const item of await readdir(pasta, { withFileTypes: true })) {
      if (item.name === '.git') continue
      const caminho = join(pasta, item.name)
      if (item.isDirectory()) await visitar(caminho)
      else saida[relative(raiz, caminho).split('\\').join('/')] = sha256(await readFile(caminho))
    }
  }
  await visitar(raiz)
  return saida
}

async function fotografiaCompleta(repo, remoto) {
  return {
    head: git(repo, ['rev-parse', 'HEAD']).trim(),
    commits: git(repo, ['rev-list', '--count', '--all']).trim(),
    refs: git(repo, ['for-each-ref', '--format=%(refname) %(objectname)']).trim(),
    // Sem trim no começo: o porcelain começa com espaço (" M") e ele faz parte da linha.
    status: git(repo, ['status', '--porcelain', '--untracked-files=all']).trimEnd(),
    indice: sha256(git(repo, ['ls-files', '--stage'])),
    arvore: await arvoreInteira(repo),
    remoto: git(remoto, ['for-each-ref', '--format=%(refname) %(objectname)']).trim()
  }
}

async function jobLegadoComoO1cd18aae({ entradaPresente }) {
  const arquivos = Object.fromEntries(DIST_SO_FIM_DE_LINHA.map((caminho, n) => [caminho, `export const modulo${n + 1} = ${n + 1}\nexport default modulo${n + 1}\n`]))
  const { casa, repo } = await cenario('en110', { arquivosExtras: arquivos })
  const remoto = await mkdtemp(join(tmpdir(), 'omni-funil-en110-remoto-'))
  git(remoto, ['clone', '--bare', '-q', repo, '.'])
  git(repo, ['remote', 'add', 'origin', remoto])
  const regra = await candidataPronta(casa, 'operational-rule', 'Regra ficticia equivalente a do job legado sem baseline.', 0)
  // A raiz antiga materializou na árvore de trabalho, sem baseline (job legado).
  await materializarMelhoriaOperacional(casa, regra.id, repo)
  await sincronizarAutomacaoMelhorias(casa, { at: AT(1) })
  const job = await jobDa(casa, regra.id)
  assert.equal(job.state, 'awaiting-release')
  assert.equal(job.baselineCommitSha, null)
  // Variante fiel: a entrada não está no HEAD nem na árvore. Variante F03: está na árvore, com outras mudanças.
  if (!entradaPresente) git(repo, ['checkout', '--', REGRAS])
  for (const caminho of DIST_SO_FIM_DE_LINHA) {
    const conteudo = await readFile(join(repo, ...caminho.split('/')), 'utf8')
    await writeFile(join(repo, ...caminho.split('/')), conteudo.replace(/\n/g, '\r\n'), 'utf8')
  }
  await mkdir(join(repo, 'docs', 'auditorias'), { recursive: true })
  await writeFile(join(repo, 'docs', 'auditorias', 'rascunho-a.html'), '<p>rascunho ficticio</p>\n', 'utf8')
  await writeFile(join(repo, 'docs', 'auditorias', 'rascunho-b.html'), '<p>rascunho ficticio</p>\n', 'utf8')
  return { casa, repo, remoto, regra }
}

for (const variante of [
  { nome: 'fiel (entrada ausente no HEAD e na árvore)', entradaPresente: false, motivo: 'artifact-missing', recuperacao: 0 },
  { nome: 'F03 (entrada presente com outras mudanças)', entradaPresente: true, motivo: 'legacy-baseline-unprovable', recuperacao: 1 }
]) {
  test(`EN1.10 ${variante.nome}: terminal com motivo, zero commit, zero push, checkout devolvido como estava`, async () => {
    const { casa, repo, remoto, regra } = await jobLegadoComoO1cd18aae(variante)
    try {
      const antes = await fotografiaCompleta(repo, remoto)
      assert.equal(antes.status.split('\n').filter((linha) => linha.startsWith(' M dist/')).length, 49)
      const releaseOperational = spy({ result: 'nao-deveria-ser-chamada' })
      let recuperacoes = 0
      const entrada = {
        at: AT(2),
        recoverInstalled: spy({ result: 'artifact-not-in-loaded-release', observationFingerprint: H('e') }),
        // A recuperação real, com o git real do repositório temporário.
        recoverBaseline: async (args) => { recuperacoes += 1; return recuperarBaselineReleaseOperacionalLegado(args) },
        releaseOperational
      }
      const primeira = await processarReleasePendenteMelhoria(casa, entrada)
      assert.equal(primeira.result, 'unrecoverable')
      assert.equal(primeira.terminalReason, variante.motivo)
      assert.equal(recuperacoes, variante.recuperacao)
      assert.equal(releaseOperational.calls.length, 0)
      const job = await jobDa(casa, regra.id)
      assert.equal(job.state, 'unrecoverable')
      assert.equal(job.terminalReason, variante.motivo)
      assert.match(job.reasonFingerprint, /^[a-f0-9]{64}$/)
      // Sem retry cego: a varredura seguinte fica ociosa, sem exceção.
      const segunda = await processarReleasePendenteMelhoria(casa, { ...entrada, at: AT(120) })
      assert.equal(segunda.result, 'idle')
      // Zero commit, zero push, nenhum ramo isolado e o checkout byte a byte como estava.
      assert.deepEqual(await fotografiaCompleta(repo, remoto), antes)
      assert.equal(spawnSync('git', ['rev-parse', '--verify', '-q', RAMO_EVOLUCAO], { cwd: repo, windowsHide: true }).status, 1)
    } finally {
      await limpar(casa, repo, remoto)
    }
  })
}
