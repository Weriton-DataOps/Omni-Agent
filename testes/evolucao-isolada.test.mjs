// EN3.5 (AC21, P1-7): a manutenção materializa a evolução num ramo isolado com commit local, nunca no
// checkout de trabalho do dono e nunca com push. Fixtures em casa, repositório e git temporários:
//  - checkout limpo continua limpo (HEAD, índice, status e bytes do artefato) depois da manutenção;
//  - o artefato existe no ramo refs/heads/omni/evolucao com a impressão gravada no registro (EN3.3);
//  - o portão de repositório limpo não ganha exceção (nem na materialização, nem na release);
//  - árvore isolada que vaza: a materialização se desliga e o job fica em preparado até o dono religar;
//  - costuras com a release (artefato ausente, HEAD que avançou) sem ler a árvore de trabalho.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm as removerFixture, writeFile } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  lerAutomacaoMelhorias,
  materializarMelhoriaComBaselineConfigurada,
  processarReleasePendenteMelhoria
} from '../runtime/automacao-melhorias.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import {
  configurarRepositorioCanonico,
  lerRepositorioCanonico,
  materializarMelhoriaIsolada
} from '../runtime/evolucao.mjs'
import { executarGit, RAMO_EVOLUCAO } from '../runtime/ramo-isolado.mjs'
import { entidadeDaCandidata } from '../runtime/registro-entidades.mjs'
import { prepararReleaseAutonomaOperacional } from '../runtime/release-autonoma.mjs'
import { concederPreparoDaRotina } from './autoridade-fixture.mjs'

// O Windows segura arquivo de fixture por um instante depois das gravações assíncronas.
const rm = (caminho, opcoes) => removerFixture(caminho, { ...opcoes, maxRetries: 8, retryDelay: 25 })
const sha256 = (valor) => createHash('sha256').update(valor).digest('hex')
const ARTEFATO = 'contratos/operacao/regras-aprendidas.json'
const PREPARADO = 'prepared-awaiting-owner'

function git(repo, args) {
  const resultado = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(resultado.status, 0, resultado.stderr || resultado.stdout)
  return resultado.stdout
}

function gitTalvez(repo, args) {
  return spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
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

// O que a manutenção nunca pode mudar no checkout do dono (o mesmo critério da fotografia do módulo,
// medido aqui por fora, com o git do teste): HEAD, ramo, status completo, índice e bytes do artefato.
async function fotografia(repo) {
  return {
    head: git(repo, ['rev-parse', 'HEAD']).trim(),
    ramo: git(repo, ['symbolic-ref', 'HEAD']).trim(),
    status: git(repo, ['status', '--porcelain', '--untracked-files=all']).trim(),
    indice: sha256(git(repo, ['ls-files', '--stage'])),
    artefato: sha256(await readFile(join(repo, ...ARTEFATO.split('/'))))
  }
}

async function regraPronta({ concessao = true, statement = 'Retomar a correcao reversivel quando a causa concreta desaparecer.' } = {}) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-evolucao-isolada-home-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-evolucao-isolada-repo-'))
  await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(join(repo, ...ARTEFATO.split('/')), `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`, 'utf8')
  await writeFile(join(repo, 'README.md'), 'baseline\n', 'utf8')
  inicializarGit(repo)
  await configurarRepositorioCanonico(casa, repo)
  if (concessao) await concederPreparoDaRotina(casa)
  const entrada = { category: 'isolated-evolution', destination: 'operational-rule', statement }
  await proporMelhoriaOperacional(casa, entrada, { at: '2031-01-01T00:00:00.000Z' })
  const pronta = await proporMelhoriaOperacional(casa, entrada, { at: '2031-01-01T00:01:00.000Z' })
  assert.equal(pronta.candidate.status, 'ready')
  return { casa, repo, candidateId: pronta.candidate.id }
}

async function candidata(casa, id) {
  return (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === id)
}

const caminhoDaChave = (casa) => join(casa, 'runs', 'evolution-isolation.json')

test('EN3.5: manutenção com checkout limpo deixa o checkout limpo e o artefato no ramo isolado com impressão', async () => {
  const { casa, repo, candidateId } = await regraPronta({ concessao: false })
  try {
    const antes = await fotografia(repo)
    assert.equal(antes.status, '')

    const materializada = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, {
      at: '2031-01-01T00:02:00.000Z'
    })
    assert.equal(materializada.result, 'materialized-pending-release')
    assert.equal(materializada.checkout, 'untouched')
    assert.equal(materializada.isolated.branch, RAMO_EVOLUCAO)
    assert.equal(materializada.isolated.reused, false)
    assert.deepEqual(await fotografia(repo), antes, 'materializar não muda o checkout do dono')

    // O commit isolado: filho do baseline limpo, só o artefato mudou, autoria da rotina.
    const commit = materializada.isolated.commitSha
    assert.equal(git(repo, ['rev-parse', RAMO_EVOLUCAO]).trim(), commit)
    assert.equal(git(repo, ['rev-parse', `${commit}^`]).trim(), antes.head)
    assert.equal(git(repo, ['diff', '--name-only', antes.head, commit]).trim(), ARTEFATO)
    assert.equal(git(repo, ['log', '-1', '--format=%an <%ae>', commit]).trim(),
      'Omni evolucao isolada <omni-evolucao@localhost.invalid>')

    // V1: a impressão do conteúdo do ramo é a mesma do registro de entidades e do retorno.
    const blob = Buffer.from(git(repo, ['cat-file', 'blob', `${commit}:${ARTEFATO}`]), 'utf8')
    const ciclo = await candidata(casa, candidateId)
    const entidade = await entidadeDaCandidata(casa, ciclo)
    assert.equal(entidade.artifact.state, 'materialized')
    assert.equal(entidade.artifact.kind, 'isolated-branch')
    assert.equal(entidade.artifact.commitSha, commit)
    assert.equal(entidade.artifact.baseCommitSha, antes.head)
    assert.equal(entidade.artifact.contentFingerprint, sha256(blob))
    assert.equal(materializada.isolated.contentFingerprint, sha256(blob))
    const regra = JSON.parse(blob.toString('utf8')).rules.find((item) => item.id === candidateId)
    assert.equal(regra.evidence.fingerprint, ciclo.fingerprint)
    assert.equal(entidade.artifact.entryFingerprint, sha256(JSON.stringify(regra)))
    assert.equal(ciclo.status, 'materialized-pending-release')
    assert.equal(ciclo.artifactRef.path, ARTEFATO)
    assert.equal(ciclo.artifactRef.contentFingerprint, null)
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'awaiting-release')
    assert.equal(job.baselineCommitSha, antes.head)

    // Release sem concessão: espera autoridade, sem tocar nada (o ramo genérico segue igual).
    const semConcessao = await processarReleasePendenteMelhoria(casa, { at: '2031-01-01T00:03:00.000Z' })
    assert.equal(semConcessao.result, 'awaiting-authority')
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'awaiting-release')
    assert.deepEqual(await fotografia(repo), antes)

    // Com B1 concedido: preparado, esperando o dono integrar o ramo isolado.
    await concederPreparoDaRotina(casa)
    const preparada = await processarReleasePendenteMelhoria(casa, { at: '2031-01-01T00:14:00.000Z' })
    assert.equal(preparada.result, PREPARADO)
    const final = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(final.state, PREPARADO)
    assert.equal(final.reasonFingerprint, sha256(`${PREPARADO}:${sha256(blob)}`))
    assert.equal(final.releaseAttempts, 2)

    // Uso real (métrica do EN3.5): arquivos novos no checkout vindos da manutenção = 0; sem push.
    assert.deepEqual(await fotografia(repo), antes, 'checkout devolvido como estava')
    assert.equal(git(repo, ['ls-files', '--others']).trim(), '')
    assert.equal(git(repo, ['rev-list', '--count', 'HEAD']).trim(), '1', 'commit no ramo do dono = 0')
    assert.equal(git(repo, ['remote']).trim(), '', 'nenhum remoto: push = 0')
    assert.equal(git(repo, ['for-each-ref', '--format=%(refname)', 'refs/remotes']).trim(), '')
    assert.deepEqual(
      git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads']).trim().split('\n').sort(),
      [antes.ramo, RAMO_EVOLUCAO].sort()
    )
    assert.equal(git(repo, ['rev-parse', RAMO_EVOLUCAO]).trim(), commit, 'a release não move o ramo isolado')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('EN3.5: o portão de repositório limpo não ganha exceção, nem na materialização nem na release isolada', async () => {
  const { casa, repo, candidateId } = await regraPronta()
  try {
    // Checkout sujo (arquivo não rastreado do dono): não materializa, não cria ramo, não cria job.
    await writeFile(join(repo, 'rascunho-do-dono.txt'), 'trabalho em andamento\n', 'utf8')
    const sujo = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, { at: '2031-01-01T00:02:00.000Z' })
    assert.equal(sujo.result, 'repository-not-clean')
    assert.equal(gitTalvez(repo, ['rev-parse', '--verify', '-q', RAMO_EVOLUCAO]).status, 1)
    assert.equal((await candidata(casa, candidateId)).status, 'ready')
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs.length, 0)
    assert.equal(await readFile(join(repo, 'rascunho-do-dono.txt'), 'utf8'), 'trabalho em andamento\n')

    // Checkout limpo: materializa; o dono suja depois e a release isolada também recusa.
    await rm(join(repo, 'rascunho-do-dono.txt'), { force: true })
    const limpa = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, { at: '2031-01-01T00:03:00.000Z' })
    assert.equal(limpa.result, 'materialized-pending-release')
    await writeFile(join(repo, 'README.md'), 'mudanca do dono\n', 'utf8')
    const antes = await fotografia(repo)
    const release = await processarReleasePendenteMelhoria(casa, { at: '2031-01-01T00:04:00.000Z' })
    assert.equal(release.result, 'uncontrolled-repository-changes')
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, 'awaiting-release')
    assert.equal(job.reasonFingerprint, sha256('uncontrolled-repository-changes:isolated-release-requires-clean-checkout'))
    assert.deepEqual(await fotografia(repo), antes, 'a mudança do dono fica como ele deixou')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('EN3.5: árvore isolada que vaza desliga a materialização; o job fica preparado até o dono religar', async () => {
  const { casa, repo, candidateId } = await regraPronta()
  try {
    const antes = await fotografia(repo)
    // Um git que vaza: ao montar o commit isolado, também escreve no checkout do dono.
    const gitQueVaza = (root, args, opcoes) => {
      const resultado = executarGit(root, args, opcoes)
      if (args[0] === 'commit-tree') writeFileSync(join(root, 'vazou.txt'), 'escrita fora do ramo isolado\n')
      return resultado
    }
    const vazada = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, {
      at: '2031-01-01T00:02:00.000Z',
      materialize: (c, id, opcoes) => materializarMelhoriaIsolada(c, id, { ...opcoes, git: gitQueVaza })
    })
    assert.equal(vazada.result, 'isolated-tree-leaked')
    assert.deepEqual(vazada.changed, ['statusFingerprint'])
    // A ref isolada foi desfeita, a chave desligou e nada foi afirmado como materializado.
    assert.equal(gitTalvez(repo, ['rev-parse', '--verify', '-q', RAMO_EVOLUCAO]).status, 1)
    const chave = JSON.parse(await readFile(caminhoDaChave(casa), 'utf8'))
    assert.equal(chave.state, 'disabled')
    assert.equal(chave.reason, 'isolated-tree-leaked')
    assert.deepEqual(chave.changed, ['statusFingerprint'])
    const ciclo = await candidata(casa, candidateId)
    assert.equal(ciclo.status, 'ready')
    assert.equal((await entidadeDaCandidata(casa, ciclo)).artifact, null)
    const preparado = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(preparado.state, PREPARADO)
    assert.equal(preparado.reasonFingerprint, sha256(`${PREPARADO}:isolated-tree-leaked`))

    // Desligada: nem o baseline é capturado, e o job não é regravado.
    let capturas = 0
    const desligada = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, {
      at: '2031-01-01T00:03:00.000Z',
      captureBaseline: async () => { capturas += 1; return { result: 'capture-should-not-run', baseline: null } }
    })
    assert.equal(desligada.result, 'isolated-materialization-disabled')
    assert.equal(desligada.reason, 'isolated-tree-leaked')
    assert.equal(capturas, 0)
    assert.deepEqual((await lerAutomacaoMelhorias(casa)).jobs[0], preparado)

    // O dono corrige a causa e religa (remove a chave): a materialização retoma no ramo isolado.
    await rm(join(repo, 'vazou.txt'), { force: true })
    await rm(caminhoDaChave(casa), { force: true })
    assert.deepEqual(await fotografia(repo), antes)
    const retomada = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, { at: '2031-01-01T00:04:00.000Z' })
    assert.equal(retomada.result, 'materialized-pending-release')
    assert.equal(git(repo, ['rev-parse', RAMO_EVOLUCAO]).trim(), retomada.isolated.commitSha)
    const jobs = (await lerAutomacaoMelhorias(casa)).jobs
    assert.equal(jobs.length, 1, 'o mesmo job retoma; nenhum job novo')
    assert.equal(jobs[0].state, 'awaiting-release')
    assert.deepEqual(await fotografia(repo), antes)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('EN3.5: entidade ambígua fica preparada e não reabre sozinha; nada é fundido por texto', async () => {
  const { casa, repo, candidateId } = await regraPronta()
  try {
    // Outra regra com o mesmo texto e outro ID já está no artefato do dono (V2: não funde por texto).
    const ciclo = await candidata(casa, candidateId)
    const caminho = join(repo, ...ARTEFATO.split('/'))
    const documento = JSON.parse(await readFile(caminho, 'utf8'))
    documento.rules.push({
      id: 'regra-antiga-do-dono',
      category: 'isolated-evolution',
      destination: 'operational-rule',
      text: ciclo.statement,
      evidence: { occurrences: 2, fingerprint: 'a'.repeat(64) },
      status: 'active',
      learnedAt: '2030-01-01T00:00:00.000Z'
    })
    await writeFile(caminho, `${JSON.stringify(documento)}\n`, 'utf8')
    git(repo, ['commit', '-am', 'regra antiga do dono'])
    const antes = await fotografia(repo)

    const ambigua = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, { at: '2031-01-01T00:02:00.000Z' })
    assert.equal(ambigua.result, 'ambiguous-entity')
    assert.equal(gitTalvez(repo, ['rev-parse', '--verify', '-q', RAMO_EVOLUCAO]).status, 1)
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, PREPARADO)
    assert.equal(job.reasonFingerprint, sha256(`${PREPARADO}:ambiguous-entity`))

    // Sem reabertura cega: a volta seguinte não captura baseline nem regrava o job.
    let capturas = 0
    const deNovo = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, {
      at: '2031-01-01T00:03:00.000Z',
      captureBaseline: async () => { capturas += 1; return { result: 'capture-should-not-run', baseline: null } }
    })
    assert.equal(deNovo.result, PREPARADO)
    assert.equal(capturas, 0)
    assert.deepEqual((await lerAutomacaoMelhorias(casa)).jobs[0], job)
    assert.deepEqual(await fotografia(repo), antes)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('costura EN3.5×release: artefato isolado ausente não passa por materializado (V1) e o checkout fica intocado', async () => {
  const { casa, repo, candidateId } = await regraPronta()
  try {
    const materializada = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, { at: '2031-01-01T00:02:00.000Z' })
    assert.equal(materializada.result, 'materialized-pending-release')
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    // Alguém apagou o ramo isolado: o commit existe, mas não é alcançável nem pelo ramo nem pelo HEAD.
    git(repo, ['update-ref', '-d', RAMO_EVOLUCAO])
    const antes = await fotografia(repo)
    const configuracao = await lerRepositorioCanonico(casa)
    assert.equal(configuracao.status, 'configured')
    const release = await prepararReleaseAutonomaOperacional({
      casa,
      candidateId,
      sourceRepository: configuracao.sourceRepository,
      baseline: {
        contract: 'omni-operational-release-baseline-v1',
        repositoryFingerprint: job.baselineRepositoryFingerprint,
        commitSha: job.baselineCommitSha,
        branchFingerprint: job.baselineBranchFingerprint,
        statusFingerprint: job.baselineStatusFingerprint,
        capturedAt: job.baselineCapturedAt
      },
      at: '2031-01-01T00:03:00.000Z'
    })
    assert.equal(release.result, 'artifact-missing')
    assert.equal(release.isolated, true)
    assert.equal(release.reason, 'isolated-commit-unreachable')
    assert.equal(release.workingTree, 'untouched')
    assert.deepEqual(await fotografia(repo), antes)
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('costura EN3.5×recuperação de baseline: HEAD do dono avançou, recaptura isolada sem ler a árvore de trabalho', async () => {
  const { casa, repo, candidateId } = await regraPronta()
  try {
    const materializada = await materializarMelhoriaComBaselineConfigurada(casa, candidateId, { at: '2031-01-01T00:02:00.000Z' })
    assert.equal(materializada.result, 'materialized-pending-release')
    const baselineAntigo = (await lerAutomacaoMelhorias(casa)).jobs[0].baselineCommitSha

    // O dono commita outra coisa: o HEAD avança e o checkout volta limpo.
    await writeFile(join(repo, 'historia.txt'), 'commit do dono\n', 'utf8')
    git(repo, ['add', 'historia.txt'])
    git(repo, ['commit', '-m', 'commit do dono'])
    const novoHead = git(repo, ['rev-parse', 'HEAD']).trim()
    assert.notEqual(novoHead, baselineAntigo)
    const antes = await fotografia(repo)

    // A recuperação legada lê a árvore de trabalho (lá o artefato isolado não está): não pode ser chamada.
    let legado = 0
    const recapturada = await processarReleasePendenteMelhoria(casa, {
      at: '2031-01-01T00:03:00.000Z',
      recoverBaseline: async () => { legado += 1; return { result: 'legacy-should-not-run', baseline: null } }
    })
    assert.equal(recapturada.result, 'baseline-recaptured')
    assert.equal(recapturada.releaseResult, 'baseline-diverged')
    assert.equal(recapturada.recoveryResult, 'recaptured-isolated-artifact')
    assert.equal(legado, 0)
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.baselineCommitSha, novoHead)
    assert.equal(job.state, 'awaiting-release')
    assert.equal(job.reasonFingerprint, sha256('isolated-baseline-recaptured'))

    // Volta seguinte: o mesmo commit isolado, agora com o baseline novo, termina em preparado.
    const preparada = await processarReleasePendenteMelhoria(casa, { at: '2031-01-01T00:04:00.000Z' })
    assert.equal(preparada.result, PREPARADO)
    assert.equal(git(repo, ['rev-parse', RAMO_EVOLUCAO]).trim(), materializada.isolated.commitSha)
    assert.deepEqual(await fotografia(repo), antes)

    // Par: HEAD avançou e o checkout está sujo: sem recaptura (portão limpo intacto), espera com motivo.
    const outra = await regraPronta({ statement: 'Outra regra para o par sujo da recaptura isolada.' })
    try {
      const segunda = await materializarMelhoriaComBaselineConfigurada(outra.casa, outra.candidateId, { at: '2031-01-01T00:02:00.000Z' })
      assert.equal(segunda.result, 'materialized-pending-release')
      await writeFile(join(outra.repo, 'historia.txt'), 'commit do dono\n', 'utf8')
      git(outra.repo, ['add', 'historia.txt'])
      git(outra.repo, ['commit', '-m', 'commit do dono'])
      await writeFile(join(outra.repo, 'README.md'), 'sujo depois do commit\n', 'utf8')
      const suja = await processarReleasePendenteMelhoria(outra.casa, { at: '2031-01-01T00:03:00.000Z' })
      assert.equal(suja.result, 'baseline-diverged')
      const jobSujo = (await lerAutomacaoMelhorias(outra.casa)).jobs[0]
      assert.equal(jobSujo.state, 'awaiting-release')
      assert.equal(jobSujo.reasonFingerprint, sha256('baseline-diverged:baseline-head-diverged'))
      assert.equal(jobSujo.releaseAttempts, 1)
      assert.equal(await readFile(join(outra.repo, 'README.md'), 'utf8'), 'sujo depois do commit\n')
    } finally {
      await rm(outra.casa, { recursive: true, force: true })
      await rm(outra.repo, { recursive: true, force: true })
    }
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})
