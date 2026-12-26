import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  lerCicloOperacional,
  marcarMelhoriaOperacional,
  proporMelhoriaOperacional
} from '../runtime/ciclo-operacional.mjs'
import {
  configurarRepositorioCanonico,
  materializarMelhoriaConfigurada
} from '../runtime/evolucao.mjs'
import {
  caminhoDoEstadoReleaseAutonoma,
  capturarBaselineReleaseOperacional,
  identidadePublicacaoOperacional,
  prepararReleaseAutonomaOperacional,
  prepararReleaseAutonomaPersonalidade
} from '../runtime/release-autonoma.mjs'
import * as entidades from '../runtime/registro-entidades.mjs'
import { comandoDePublicacao, concederPreparoDaRotina } from './autoridade-fixture.mjs'

// Forma antiga (EN1.5): a autorização declarada pelo próprio chamador. Desde o EN2.1 (P0-1) é o
// envelope do solicitante e nunca concede; fica aqui só para provar a negação.
function autorizacaoDeclarada(identidade, overrides = {}) {
  return {
    publicar: true,
    classe: 'C',
    ...overrides,
    autorizacao: {
      tipo: 'autorizacao-vinculada',
      canal: 'sessao-pc-do-dono',
      identidade,
      concedidaEm: '2026-08-29T10:09:00.000Z',
      ...(overrides.autorizacao ?? {})
    }
  }
}

async function identidadeDaCandidata(casa, candidateId, baseline) {
  const candidate = (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === candidateId)
  return identidadePublicacaoOperacional(candidate, baseline)
}

// Classe C (106.1; EN2.1): o comando do dono registrado na casa para esta candidata, citado pelo pedido.
async function classeC(casa, candidateId, baseline, opcoes = {}) {
  return comandoDePublicacao(casa, {
    caminho: 'operacional',
    identidade: await identidadeDaCandidata(casa, candidateId, baseline),
    ...opcoes
  })
}

const BASE_COMMIT = 'a'.repeat(40)
const RELEASE_COMMIT = 'b'.repeat(40)
const BRANCH = createHash('sha256').update('main').digest('hex')
const REMOTE_REF = createHash('sha256').update('refs/heads/main').digest('hex')
const ARTIFACT = 'contratos/operacao/regras-aprendidas.json'
const TYPESCRIPT_SOURCE = 'src/core/example/improvement.ts'
const TYPESCRIPT_EMIT = 'dist/core/example/improvement.js'
const METADATA = [
  '.claude-plugin/plugin.json',
  'contratos/atualizacao/integridade.json',
  'contratos/atualizacao/releases.json',
  'package.json'
]

// EN2.1: a rotina só prepara (B1) com concessão vigente no registro; a fixture concede por padrão.
async function fixture({ concessao = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'omni-operational-release-'))
  const casa = await mkdtemp(join(tmpdir(), 'omni-operational-release-home-'))
  if (concessao) await concederPreparoDaRotina(casa, { caminhos: ['operacional'] })
  for (const directory of [
    '.git', '.claude-plugin', 'contratos/atualizacao', 'contratos/operacao',
    'dist', 'hooks', 'runtime', 'scripts', 'skills'
  ]) await mkdir(join(root, directory), { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'omni-agent', version: '0.21.2' }))
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'omni', version: '0.21.2' }))
  await writeFile(join(root, 'contratos', 'atualizacao', 'integridade.json'), JSON.stringify({
    schemaVersion: 1,
    contract: 'omni-release-integrity-v1',
    identity: {
      version: '0.21.2',
      releaseFingerprint: '1'.repeat(64),
      releaseAuditScopeStartedAt: '2026-08-28T00:00:00.000Z'
    }
  }))
  await writeFile(join(root, 'contratos', 'atualizacao', 'releases.json'), JSON.stringify({
    schemaVersion: 1,
    releases: [{ version: '0.21.2', changes: ['anterior'] }]
  }))
  await writeFile(join(root, ...ARTIFACT.split('/')), JSON.stringify({
    schemaVersion: 1,
    contract: 'omni-learned-rules-v1',
    rules: []
  }))
  await writeFile(join(root, 'runtime', 'placeholder.mjs'), 'export default true\n')
  await configurarRepositorioCanonico(casa, root)
  const first = await proporMelhoriaOperacional(casa, {
    category: 'owner-correction',
    destination: 'operational-rule',
    statement: 'Ao detectar a mesma falha, corrigir, testar e confirmar o efeito instalado.'
  }, { at: '2026-08-29T10:00:00.000Z' })
  await proporMelhoriaOperacional(casa, {
    category: 'owner-correction',
    destination: 'operational-rule',
    statement: 'Ao detectar a mesma falha, corrigir, testar e confirmar o efeito instalado.'
  }, { at: '2026-08-29T10:01:00.000Z' })
  return { root, casa, candidateId: first.candidate.id }
}

function repositoryFixture({
  outside = false,
  dirtyBaseline = false,
  failPushes = 0,
  initialArtifacts = [ARTIFACT],
  finalArtifacts = initialArtifacts
} = {}) {
  let statusCalls = 0
  let committed = false
  const calls = { commit: 0, push: 0, paths: [], messages: [] }
  return {
    calls,
    adapter: {
      async status() {
        statusCalls += 1
        if (committed) return []
        if (statusCalls === 1) return dirtyBaseline ? [{ status: ' M', path: 'README.md' }] : []
        if (statusCalls === 2) {
          return [
            ...initialArtifacts.map((path) => ({ status: ' M', path })),
            ...(outside ? [{ status: ' M', path: 'README.md' }] : [])
          ]
        }
        return [...finalArtifacts, ...METADATA].map((path) => ({ status: ' M', path }))
      },
      async head() {
        return { commitSha: committed ? RELEASE_COMMIT : BASE_COMMIT, branchFingerprint: BRANCH }
      },
      async commit(_root, { paths, message }) {
        committed = true
        calls.commit += 1
        calls.paths.push([...paths].sort())
        calls.messages.push(message)
        return { commitSha: RELEASE_COMMIT, branchFingerprint: BRANCH }
      },
      async push(_root, input) {
        calls.push += 1
        if (calls.push <= failPushes) throw new Error('falha transitoria com texto que nao deve persistir')
        return { commitSha: input.commitSha, remoteRefFingerprint: REMOTE_REF }
      }
    }
  }
}

async function prepararCandidata(casa, candidateId) {
  const result = await materializarMelhoriaConfigurada(casa, candidateId)
  assert.equal(result.result, 'materialized-pending-release')
  return result.candidate
}

function implementationReceipt() {
  return {
    sessionFingerprint: '1'.repeat(64),
    mutationActionId: 'audit-action-mutation',
    mutationEvidenceId: 'audit-evidence-mutation',
    mutationActionFingerprint: '2'.repeat(64),
    mutationEvidenceFingerprint: '3'.repeat(64),
    verificationActionId: 'audit-action-verification',
    verificationEvidenceId: 'audit-evidence-verification',
    verificationActionFingerprint: '4'.repeat(64),
    verificationEvidenceFingerprint: '5'.repeat(64),
    targetFingerprint: '6'.repeat(64),
    verifiedAt: '2026-08-29T10:05:00.000Z'
  }
}

function gates() {
  return async () => ({
    ok: true,
    checks: [
      { ok: true, command: 'npm run check', outputFingerprint: '2'.repeat(64) },
      { ok: true, command: 'npm test', outputFingerprint: '3'.repeat(64) },
      { ok: true, command: 'release gate', outputFingerprint: '4'.repeat(64) }
    ]
  })
}

function instalarComRaizInstalada(installedRoot, calls = { count: 0 }) {
  return async ({ version, releaseFingerprint }) => {
    calls.count += 1
    return {
      verified: true,
      installedVersion: version,
      installedFingerprint: releaseFingerprint,
      installedRoot,
      verificationFingerprint: '6'.repeat(64),
      loadedReadback: {
        verified: true,
        root: installedRoot,
        version,
        fingerprint: releaseFingerprint,
        verificationFingerprint: '7'.repeat(64),
        verifiedAt: '2026-08-29T10:10:00.000Z'
      }
    }
  }
}

async function cleanup(...paths) {
  await Promise.all(paths.map((path) => rm(path, { recursive: true, force: true })))
}

test('baseline operacional nasce somente de repositorio canonico limpo e guarda apenas fingerprints', async () => {
  for (const dirty of [false, true]) {
    const { root, casa } = await fixture()
    const git = repositoryFixture({ dirtyBaseline: dirty })
    try {
      const result = await capturarBaselineReleaseOperacional({
        casa, sourceRepository: root, repository: git.adapter, at: '2026-08-29T10:02:00.000Z'
      })
      if (dirty) {
        assert.equal(result.result, 'repository-not-clean')
        assert.equal(result.baseline, null)
      } else {
        assert.equal(result.result, 'captured')
        assert.equal(result.baseline.commitSha, BASE_COMMIT)
        assert.equal(result.baseline.branchFingerprint, BRANCH)
        assert.match(result.baseline.repositoryFingerprint, /^[a-f0-9]{64}$/)
        assert.match(result.baseline.statusFingerprint, /^[a-f0-9]{64}$/)
        assert.doesNotMatch(JSON.stringify(result.baseline), new RegExp(root.replaceAll('\\', '\\\\')))
      }
    } finally {
      await cleanup(root, casa)
    }
  }
})

test('classe C autorizada: melhoria operacional publica apenas artefato auditado e metadados, instala e confirma a candidata', async () => {
  const { root, casa, candidateId } = await fixture()
  const git = repositoryFixture()
  try {
    const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
    const candidate = await prepararCandidata(casa, candidateId)
    const installCalls = { count: 0 }
    const result = await prepararReleaseAutonomaOperacional({
      casa,
      candidateId,
      baseline: captured.baseline,
      sourceRepository: root,
      allowedArtifacts: [candidate.artifactRef],
      repository: git.adapter,
      runGates: gates(),
      installAndReadback: instalarComRaizInstalada(root, installCalls),
      publicacao: await classeC(casa, candidateId, captured.baseline),
      at: '2026-08-29T10:10:00.000Z'
    })
    assert.equal(result.result, 'published-loaded-verified')
    assert.equal(result.version, '0.21.3')
    assert.equal(result.publication, 'remote-commit-verified')
    assert.equal(result.installedReadback, true)
    assert.equal(result.loadedReadback, true)
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 1)
    assert.equal(installCalls.count, 1)
    assert.deepEqual(git.calls.paths[0], [ARTIFACT, ...METADATA].sort())
    assert.match(git.calls.messages[0], /v0\.21\.3 operational \[[a-f0-9]{12}\]/)
    const cycle = await lerCicloOperacional(casa)
    assert.equal(cycle.improvementCandidates.find((item) => item.id === candidateId).status, 'loaded-verified')

    const rawState = await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8')
    assert.doesNotMatch(rawState, new RegExp(candidateId))
    assert.doesNotMatch(rawState, /regras-aprendidas|falha transitoria/)
    assert.match(Object.keys(JSON.parse(rawState).releases)[0], /^[a-f0-9]{64}$/)

    const again = await prepararReleaseAutonomaOperacional({
      casa, candidateId, baseline: captured.baseline, repository: git.adapter,
      runGates: gates(), installAndReadback: async () => { throw new Error('nao deve repetir') }
    })
    assert.equal(again.result, 'already-published-loaded-verified')
    assert.equal(git.calls.commit, 1)
  } finally {
    await cleanup(root, casa)
  }
})

test('caminho operacional: sem classe C autorizada termina em B1, sem commit, push nem instalacao', async () => {
  const comando = (casa, identidade) => comandoDePublicacao(casa, { caminho: 'operacional', identidade })
  const negacoes = [
    ['sem-pedido-de-publicacao', async () => undefined],
    ['sem-flag-explicita', async (casa, id) => ({ ...(await comando(casa, id)), publicar: 'sim' })],
    ['classe-nao-e-c', async (casa, id) => ({ ...(await comando(casa, id)), classe: 'B2' })],
    ['concessao-previa-nao-cobre-c', async (casa, id) => ({ ...(await comando(casa, id)), concessao: { id: 'concessao-rotina-teste', geracao: 1 } })],
    ['autorizacao-declarada-nao-concede', async (_casa, id) => autorizacaoDeclarada(id, { autorizacao: { canal: 'agendador' } })],
    ['sem-comando-do-dono', async () => ({ publicar: true, classe: 'C' })],
    ['avaliador-fora-do-escopo', async (casa) => comando(casa, '0'.repeat(64))]
  ]
  for (const [motivo, montar] of negacoes) {
    const { root, casa, candidateId } = await fixture()
    const git = repositoryFixture()
    try {
      const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
      await prepararCandidata(casa, candidateId)
      const metadataBefore = await Promise.all(METADATA.map((path) => readFile(join(root, ...path.split('/')), 'utf8')))
      const artifactBefore = await readFile(join(root, ...ARTIFACT.split('/')), 'utf8')
      const identidade = await identidadeDaCandidata(casa, candidateId, captured.baseline)
      const installCalls = { count: 0 }
      let gateCalls = 0
      const result = await prepararReleaseAutonomaOperacional({
        casa,
        candidateId,
        baseline: captured.baseline,
        repository: git.adapter,
        runGates: async () => { gateCalls += 1; return { ok: true, checks: [] } },
        installAndReadback: instalarComRaizInstalada(root, installCalls),
        publicacao: await montar(casa, identidade),
        at: '2026-08-29T10:10:00.000Z'
      })
      assert.equal(result.result, 'prepared-awaiting-owner', motivo)
      assert.equal(result.classe, 'B1', motivo)
      assert.equal(result.nextClass, 'C', motivo)
      assert.equal(result.publicationDecision, motivo)
      assert.equal(result.identityFingerprint, identidade, motivo)
      assert.equal(result.version, '0.21.3', motivo)
      assert.equal(result.publication, 'not-requested', motivo)
      assert.equal(git.calls.commit, 0, motivo)
      assert.equal(git.calls.push, 0, motivo)
      assert.equal(installCalls.count, 0, motivo)
      assert.equal(gateCalls, 1, motivo)
      // Metadados voltam como estavam; o artefato materializado (já fora do git) segue lá.
      assert.deepEqual(
        await Promise.all(METADATA.map((path) => readFile(join(root, ...path.split('/')), 'utf8'))),
        metadataBefore,
        motivo
      )
      assert.equal(await readFile(join(root, ...ARTIFACT.split('/')), 'utf8'), artifactBefore, motivo)
      const candidate = (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === candidateId)
      assert.equal(candidate.status, 'materialized-pending-release', motivo)
      await assert.rejects(readFile(caminhoDoEstadoReleaseAutonoma(casa)), (error) => error.code === 'ENOENT')
    } finally {
      await cleanup(root, casa)
    }
  }
})

test('release TypeScript controla exatamente fonte auditada e emit deterministico', async () => {
  const { root, casa, candidateId } = await fixture()
  const git = repositoryFixture({
    initialArtifacts: [TYPESCRIPT_SOURCE, TYPESCRIPT_EMIT],
    finalArtifacts: [TYPESCRIPT_SOURCE, TYPESCRIPT_EMIT]
  })
  try {
    const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
    const cycle = await lerCicloOperacional(casa)
    const ready = cycle.improvementCandidates.find((item) => item.id === candidateId)
    assert.equal(ready.status, 'ready')
    await marcarMelhoriaOperacional(casa, candidateId, {
      status: 'implementation-required',
      artifact: TYPESCRIPT_SOURCE
    }, { at: '2026-08-29T10:03:00.000Z' })
    await mkdir(join(root, 'src', 'core', 'example'), { recursive: true })
    await mkdir(join(root, 'dist', 'core', 'example'), { recursive: true })
    const sourceRaw = 'export const operationalImprovement: string = \'verified\'\n'
    await writeFile(join(root, ...TYPESCRIPT_SOURCE.split('/')), sourceRaw, 'utf8')
    await writeFile(
      join(root, ...TYPESCRIPT_EMIT.split('/')),
      'export const operationalImprovement = \'verified\';\n',
      'utf8'
    )
    const materialized = await marcarMelhoriaOperacional(casa, candidateId, {
      status: 'materialized-pending-release',
      artifactRef: {
        kind: 'source-file',
        path: TYPESCRIPT_SOURCE,
        collection: null,
        entryId: null,
        semanticFingerprint: ready.fingerprint,
        contentFingerprint: createHash('sha256').update(sourceRaw).digest('hex'),
        implementationReceipt: implementationReceipt()
      }
    }, { at: '2026-08-29T10:06:00.000Z' })
    assert.equal(materialized.result, 'materialized-pending-release')

    const result = await prepararReleaseAutonomaOperacional({
      casa,
      candidateId,
      baseline: captured.baseline,
      sourceRepository: root,
      allowedArtifacts: [TYPESCRIPT_SOURCE],
      repository: git.adapter,
      runGates: gates(),
      installAndReadback: instalarComRaizInstalada(root),
      publicacao: await classeC(casa, candidateId, captured.baseline),
      at: '2026-08-29T10:10:00.000Z'
    })
    assert.equal(result.result, 'published-loaded-verified')
    assert.deepEqual(
      git.calls.paths[0],
      [TYPESCRIPT_SOURCE, TYPESCRIPT_EMIT, ...METADATA].sort()
    )
    const loaded = (await lerCicloOperacional(casa)).improvementCandidates
      .find((item) => item.id === candidateId)
    assert.equal(loaded.status, 'loaded-verified')
    assert.match(loaded.loadedReadback.artifactFingerprint, /^[a-f0-9]{64}$/)
  } finally {
    await cleanup(root, casa)
  }
})

test('release operacional recusa mudanca alheia e teste sem vinculo auditavel', async () => {
  for (const mode of ['outside', 'extra-test']) {
    const { root, casa, candidateId } = await fixture()
    const git = repositoryFixture({ outside: mode === 'outside' })
    try {
      const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
      const candidate = await prepararCandidata(casa, candidateId)
      if (mode === 'extra-test') {
        await assert.rejects(
          prepararReleaseAutonomaOperacional({
            casa,
            candidateId,
            baseline: captured.baseline,
            repository: git.adapter,
            allowedArtifacts: [candidate.artifactRef, 'runtime/teste-nao-vinculado.test.mjs']
          }),
          /artefato extra nao possui vinculo seguro/
        )
      } else {
        const result = await prepararReleaseAutonomaOperacional({
          casa, candidateId, baseline: captured.baseline, repository: git.adapter
        })
        assert.equal(result.result, 'uncontrolled-repository-changes')
        assert.equal(result.publication, 'not-confirmed')
      }
      assert.equal(git.calls.commit, 0)
      assert.equal(git.calls.push, 0)
    } finally {
      await cleanup(root, casa)
    }
  }
})

test('gate vermelho restaura metadados sem apagar o artefato materializado', async () => {
  const { root, casa, candidateId } = await fixture()
  const git = repositoryFixture()
  try {
    const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
    await prepararCandidata(casa, candidateId)
    const artifactBefore = await readFile(join(root, ...ARTIFACT.split('/')), 'utf8')
    const result = await prepararReleaseAutonomaOperacional({
      casa,
      candidateId,
      baseline: captured.baseline,
      repository: git.adapter,
      runGates: async () => ({ ok: false, checks: [{ ok: false, error: 'saida bruta privada' }] })
    })
    assert.equal(result.result, 'release-reverted')
    assert.equal(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version, '0.21.2')
    assert.equal(await readFile(join(root, ...ARTIFACT.split('/')), 'utf8'), artifactBefore)
    assert.doesNotMatch(await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8'), /saida bruta privada/)
  } finally {
    await cleanup(root, casa)
  }
})

test('push transitorio retoma o mesmo commit sem novo bump ou novo gate', async () => {
  const { root, casa, candidateId } = await fixture()
  const git = repositoryFixture({ failPushes: 1 })
  let gateCalls = 0
  try {
    const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
    await prepararCandidata(casa, candidateId)
    const runGates = async () => {
      gateCalls += 1
      return { ok: true, checks: [] }
    }
    const publicacao = await classeC(casa, candidateId, captured.baseline)
    const first = await prepararReleaseAutonomaOperacional({
      casa, candidateId, baseline: captured.baseline, repository: git.adapter, runGates, publicacao,
      installAndReadback: async () => { throw new Error('nao instala antes do push') }
    })
    assert.equal(first.result, 'release-retryable')
    assert.equal(first.stage, 'committed')
    const second = await prepararReleaseAutonomaOperacional({
      casa, candidateId, baseline: captured.baseline, repository: git.adapter, runGates, publicacao,
      installAndReadback: instalarComRaizInstalada(root)
    })
    assert.equal(second.result, 'published-loaded-verified')
    assert.equal(second.version, '0.21.3')
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 2)
    assert.equal(gateCalls, 1)
  } finally {
    await cleanup(root, casa)
  }
})

// EN2.1 · Ponto de estrangulamento da automação de melhorias (a esteira da autocorreção permanente
// antiga, standingSelfCorrection): sem concessão vigente no registro, a rotina não escreve na árvore.
// Par vermelho/verde: o verde é o "caminho operacional: sem classe C autorizada termina em B1" acima.
test('rotina operacional sem concessao vigente espera autoridade: nada escrito, nenhum gate, nenhum estado', async () => {
  const { root, casa, candidateId } = await fixture({ concessao: false })
  const git = repositoryFixture()
  try {
    const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
    await prepararCandidata(casa, candidateId)
    const metadataBefore = await Promise.all(METADATA.map((path) => readFile(join(root, ...path.split('/')), 'utf8')))
    let gateCalls = 0
    const result = await prepararReleaseAutonomaOperacional({
      casa,
      candidateId,
      baseline: captured.baseline,
      repository: git.adapter,
      runGates: async () => { gateCalls += 1; return { ok: true, checks: [] } },
      installAndReadback: async () => { throw new Error('nao instala sem autoridade') },
      at: '2026-08-29T10:10:00.000Z'
    })
    assert.equal(result.result, 'awaiting-authority')
    assert.equal(result.classe, 'B1')
    assert.equal(result.authorityDecision, 'sem-concessao-registrada')
    assert.equal(result.workingTree, 'untouched')
    assert.deepEqual(result.authority.consultations.map((item) => [item.momento, item.resultado, item.motivo]), [
      ['despacho', 'negar', 'sem-concessao-registrada']
    ])
    assert.equal(gateCalls, 0)
    assert.equal(git.calls.commit + git.calls.push, 0)
    assert.deepEqual(
      await Promise.all(METADATA.map((path) => readFile(join(root, ...path.split('/')), 'utf8'))),
      metadataBefore
    )
    const candidate = (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === candidateId)
    assert.equal(candidate.status, 'materialized-pending-release')
    await assert.rejects(readFile(caminhoDoEstadoReleaseAutonoma(casa)), (error) => error.code === 'ENOENT')
  } finally {
    await cleanup(root, casa)
  }
})

// ===== G5 (revisão do EN5.10c): a recuperação pendente segura a release até ser resolvida =====
// O dono edita o arquivo com o efeito do Omni em voo e veta: nada é regravado e a entrada do Omni fica no
// arquivo do checkout (recovery-pending). Uma release publica a árvore: com a entrada vetada lá, não sai.

const REGRA_VETADA_EM_VOO = Object.freeze({
  category: 'owner-correction',
  destination: 'operational-rule',
  statement: 'Regra ficticia vetada com o efeito em voo, que fica no arquivo (fixture G5).'
})

async function recuperacaoPendenteNoArquivo(casa, root) {
  await proporMelhoriaOperacional(casa, REGRA_VETADA_EM_VOO, { at: '2026-08-29T10:03:00.000Z' })
  const { candidate } = await proporMelhoriaOperacional(casa, REGRA_VETADA_EM_VOO, { at: '2026-08-29T10:03:30.000Z' })
  const caminho = join(root, ...ARTIFACT.split('/'))
  const resultado = await materializarMelhoriaConfigurada(casa, candidate.id, {
    aoEfetuar: async () => {
      const documento = JSON.parse(await readFile(caminho, 'utf8'))
      documento.rules.push({ id: 'regra-do-dono-g5', destination: 'operational-rule', text: 'Regra escrita a mao pelo dono (fixture G5).', status: 'active' })
      await writeFile(caminho, `${JSON.stringify(documento, null, 2)}\n`, 'utf8')
      await entidades.vetarEntidadeDoRecibo(casa, { id: 'receipt-0c0c0c0c-0000-4000-8000-00000000c0a5', subjectId: candidate.id })
    }
  })
  assert.equal(resultado.undo, 'recovery-pending', 'a fixture deixa a recuperação pendente')
  assert.ok(JSON.parse(await readFile(caminho, 'utf8')).rules.some((item) => item.id === candidate.id), 'a entrada vetada do Omni ficou no arquivo')
  return candidate
}

async function donoTiraAEntradaDoOmni(root, candidate) {
  const caminho = join(root, ...ARTIFACT.split('/'))
  const documento = JSON.parse(await readFile(caminho, 'utf8'))
  documento.rules = documento.rules.filter((item) => item.id !== candidate.id)
  await writeFile(caminho, `${JSON.stringify(documento, null, 2)}\n`, 'utf8')
}

test('G5 recuperacao pendente: a release operacional recusa com owner-veto-recovery-pending e segue depois de resolvida', async () => {
  const { root, casa, candidateId } = await fixture()
  const git = repositoryFixture()
  try {
    const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
    const candidate = await prepararCandidata(casa, candidateId)
    const vetada = await recuperacaoPendenteNoArquivo(casa, root)
    const metadataBefore = await Promise.all(METADATA.map((path) => readFile(join(root, ...path.split('/')), 'utf8')))
    let gateCalls = 0
    const pedido = {
      casa,
      candidateId,
      baseline: captured.baseline,
      allowedArtifacts: [candidate.artifactRef],
      repository: git.adapter,
      runGates: async (...args) => { gateCalls += 1; return gates()(...args) },
      installAndReadback: async () => { throw new Error('nao instala com a recuperacao pendente') },
      at: '2026-08-29T10:10:00.000Z'
    }
    const recusada = await prepararReleaseAutonomaOperacional(pedido)
    assert.equal(recusada.result, 'owner-veto-recovery-pending', 'a release recusa e nomeia o motivo estável')
    assert.equal(recusada.reason, 'owner-veto-recovery-pending')
    assert.deepEqual(recusada.recovery?.pending?.map((item) => [item.path, item.entryId]), [[ARTIFACT, vetada.id]], 'a recusa nomeia o caminho e a entrada pendentes')
    assert.equal(gateCalls, 0, 'nenhum gate roda')
    assert.equal(git.calls.commit + git.calls.push, 0, 'nada é commitado nem publicado')
    assert.deepEqual(await Promise.all(METADATA.map((path) => readFile(join(root, ...path.split('/')), 'utf8'))), metadataBefore, 'nenhum metadado de versão muda')
    await assert.rejects(readFile(caminhoDoEstadoReleaseAutonoma(casa)), (error) => error.code === 'ENOENT')
    // Ainda pendente (a entrada continua lá): a segunda tentativa também recusa.
    assert.equal((await prepararReleaseAutonomaOperacional(pedido)).result, 'owner-veto-recovery-pending')

    await donoTiraAEntradaDoOmni(root, vetada)
    const segue = await prepararReleaseAutonomaOperacional(pedido)
    assert.equal(segue.result, 'prepared-awaiting-owner', 'resolvida a recuperação, a release segue o caminho de sempre (B1)')
    assert.equal(gateCalls, 1)
    const entidade = await entidades.entidadeDaCandidata(casa, vetada)
    assert.equal(entidade.effectVeto.undo, 'recovery-resolved', 'a recuperação fica anotada como resolvida no registro da entidade')
    assert.equal(entidade.effectVeto.entryId, vetada.id)
    assert.match(entidade.effectVeto.resolvedAt ?? '', /^\d{4}-\d{2}-\d{2}T/)
  } finally {
    await cleanup(root, casa)
  }
})

test('G5 recuperacao pendente: a release da personalidade tambem recusa ate a resolucao', async () => {
  const { root, casa } = await fixture()
  try {
    const vetada = await recuperacaoPendenteNoArquivo(casa, root)
    let statusCalls = 0
    const pedido = {
      casa,
      run: { id: 'rodada-ficticia-g5', status: 'passed', trust: { promotable: true } },
      sourceRepository: root,
      repository: { async status() { statusCalls += 1; return [{ status: ' M', path: ARTIFACT }] } },
      runGates: async () => { throw new Error('nao roda gate com a recuperacao pendente') },
      at: '2026-08-29T10:10:00.000Z'
    }
    const recusada = await prepararReleaseAutonomaPersonalidade(pedido)
    assert.equal(recusada.result, 'owner-veto-recovery-pending', 'a release da personalidade publica a árvore: recusa com o motivo estável')
    assert.equal(statusCalls, 0, 'recusa antes de olhar o repositório')
    await donoTiraAEntradaDoOmni(root, vetada)
    const segue = await prepararReleaseAutonomaPersonalidade(pedido)
    assert.equal(segue.result, 'repository-not-clean', 'resolvida a recuperação, segue para os portões de sempre')
  } finally {
    await cleanup(root, casa)
  }
})

test('G5 recuperacao pendente: conferida a partir de outro repositorio, a ausencia do arquivo la nao resolve a pendencia', async () => {
  const { root, casa } = await fixture()
  const outro = await mkdtemp(join(tmpdir(), 'omni-operational-release-outro-'))
  try {
    const vetada = await recuperacaoPendenteNoArquivo(casa, root)
    const anotada = await entidades.entidadeDaCandidata(casa, vetada)
    assert.equal(anotada.effectVeto.undo, 'recovery-pending')
    const conferida = await entidades.conferirRecuperacoesPendentes(casa, { root: outro, at: '2026-08-29T10:09:00.000Z' })
    assert.equal(conferida.result, 'recovery-pending', 'o arquivo ausente em outro repositorio nao prova que o dono tirou a entrada')
    await mkdir(join(outro, '.git'), { recursive: true })
    let statusCalls = 0
    const pedido = {
      casa,
      run: { id: 'rodada-ficticia-g5-outro-repositorio', status: 'passed', trust: { promotable: true } },
      sourceRepository: outro,
      repository: { async status() { statusCalls += 1; return [] } },
      runGates: async () => { throw new Error('nao roda gate com a recuperacao pendente em outro repositorio') },
      at: '2026-08-29T10:10:00.000Z'
    }
    const recusada = await prepararReleaseAutonomaPersonalidade(pedido)
    assert.equal(recusada.result, 'owner-veto-recovery-pending', 'o arquivo ausente em outro repositorio nao prova que o dono tirou a entrada')
    assert.equal(statusCalls, 0)
    const depois = await entidades.entidadeDaCandidata(casa, vetada)
    assert.equal(depois.effectVeto.undo, 'recovery-pending', 'a pendencia nao vira recovery-resolved por leitura em outro repositorio')
    // No repositorio onde a entrada foi escrita, a resolucao segue valendo.
    await donoTiraAEntradaDoOmni(root, vetada)
    const segue = await prepararReleaseAutonomaPersonalidade({ ...pedido, sourceRepository: root, repository: { async status() { return [{ status: ' M', path: ARTIFACT }] } } })
    assert.equal(segue.result, 'repository-not-clean', 'no repositorio de origem, sem a entrada, a recuperacao resolve')
    assert.equal((await entidades.entidadeDaCandidata(casa, vetada)).effectVeto.undo, 'recovery-resolved')
  } finally {
    await cleanup(root, casa, outro)
  }
})

test('G5 recuperacao pendente: pendencia que nasce com a release em preparo (depois do despacho) e recusada sob a trava, antes do commit', async () => {
  const { root, casa, candidateId } = await fixture()
  const git = repositoryFixture()
  const ESPERA = 'contratos/operacao/fixture-g5-espera.json'
  try {
    const captured = await capturarBaselineReleaseOperacional({ casa, repository: git.adapter })
    const candidate = await prepararCandidata(casa, candidateId)
    const metadataBefore = await Promise.all(METADATA.map((path) => readFile(join(root, ...path.split('/')), 'utf8')))
    const { candidate: outra } = await proporMelhoriaOperacional(casa, {
      category: 'owner-correction', destination: 'operational-rule',
      statement: 'Regra ficticia cuja recuperacao fica pendente no meio da release (fixture G5 a699).'
    }, { at: '2026-08-29T10:05:00.000Z' })
    let pendenciaCriada = false
    const runGates = async (...args) => {
      // Outro processo: veto com o efeito em voo deixa a entrada dele no checkout enquanto esta release prepara.
      await writeFile(join(root, ...ESPERA.split('/')), `${JSON.stringify({ rules: [{ id: outra.id, text: 'entrada do Omni pendente' }] }, null, 2)}\n`, 'utf8')
      await entidades.registrarEfeitoVetadoDaEntidade(casa, outra, { kind: 'working-tree-file', path: ESPERA, undo: 'recovery-pending', entryId: outra.id, root })
      pendenciaCriada = true
      return gates()(...args)
    }
    const result = await prepararReleaseAutonomaOperacional({
      casa,
      candidateId,
      baseline: captured.baseline,
      sourceRepository: root,
      allowedArtifacts: [candidate.artifactRef],
      repository: git.adapter,
      runGates,
      installAndReadback: async () => { throw new Error('nao instala com a recuperacao pendente') },
      publicacao: await classeC(casa, candidateId, captured.baseline),
      at: '2026-08-29T10:10:00.000Z'
    })
    assert.equal(pendenciaCriada, true, 'a pendencia nasceu depois da conferencia do despacho')
    assert.equal(result.result, 'owner-veto-recovery-pending', 'a pendencia que nasceu no preparo segura o commit sob a trava')
    assert.deepEqual(result.recovery?.pending?.map((item) => [item.path, item.entryId]), [[ESPERA, outra.id]])
    assert.equal(result.workingTree, 'restored')
    assert.equal(git.calls.commit + git.calls.push, 0, 'nada e commitado nem publicado')
    assert.deepEqual(await Promise.all(METADATA.map((path) => readFile(join(root, ...path.split('/')), 'utf8'))), metadataBefore, 'os metadados de versao voltam ao que eram')
  } finally {
    await cleanup(root, casa)
  }
})

test('G5 recuperacao pendente: sem conseguir ler o registro de entidades, a release recusa (falha fechada)', async () => {
  const { root, casa } = await fixture()
  try {
    await mkdir(join(casa, 'learning'), { recursive: true })
    await writeFile(entidades.caminhoDoRegistroEntidades(casa), '{ registro quebrado (fixture G5)', 'utf8')
    let statusCalls = 0
    const recusada = await prepararReleaseAutonomaPersonalidade({
      casa,
      run: { id: 'rodada-ficticia-g5-ilegivel', status: 'passed', trust: { promotable: true } },
      sourceRepository: root,
      repository: { async status() { statusCalls += 1; return [] } },
      runGates: async () => { throw new Error('nao roda gate sem conferir a recuperacao') },
      at: '2026-08-29T10:10:00.000Z'
    })
    assert.equal(recusada.result, 'owner-veto-recovery-pending', 'sem ler o registro, a release não segue')
    assert.equal(recusada.reason, 'owner-veto-recovery-unverified', 'o motivo diz que a recuperação não pôde ser conferida')
    assert.equal(statusCalls, 0)
  } finally {
    await cleanup(root, casa)
  }
})
