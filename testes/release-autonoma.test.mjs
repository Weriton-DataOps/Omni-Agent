import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  caminhoDoEstadoReleaseAutonoma,
  confirmarReleasesCarregadas,
  confirmarRuntimeCarregado,
  criarAdaptadorRepositorioGit,
  descreverPreparacaoMelhoriaOperacional,
  identidadePublicacaoPersonalidade,
  instalarEConfirmarPadrao,
  prepararReleaseAutonomaPersonalidade
} from '../runtime/release-autonoma.mjs'
import * as releaseAutonomaModulo from '../runtime/release-autonoma.mjs'
import * as publicacaoModulo from '../runtime/publicacao.mjs'
import * as avaliadorFundacao from '../runtime/fundacao/avaliador.mjs'

const { decidirPublicacao, lerContratoPublicacao } = publicacaoModulo
import { calcularFingerprintPayload } from '../runtime/integridade-release.mjs'
import { tratarHookReleaseLoaded } from '../runtime/hook-release-loaded.mjs'
import { proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { registrarEfeitoVetadoDaEntidade } from '../runtime/registro-entidades.mjs'
import { compatibilidadeNaPropriaRaiz, criarConferente } from '../runtime/compatibilidade-raiz.mjs'
import { comConferenciaNaTrava } from '../runtime/conferencia-raiz.mjs'
import { manifestoDaRaiz } from '../runtime/fundacao/compatibilidade.mjs'
import { revogarAutoridade } from '../runtime/autoridade-efeito.mjs'
import {
  MISSAO_DE_TESTE,
  comandoDePublicacao,
  concederPreparoDaRotina,
  revogarComando
} from './autoridade-fixture.mjs'

const COMMIT = 'a'.repeat(40)
const BRANCH = createHash('sha256').update('main').digest('hex')
const REMOTE_REF = createHash('sha256').update('refs/heads/main').digest('hex')
const SOURCE_PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

test('descricao pre-gates da melhoria operacional nao antecipa instalacao nem readback', () => {
  const fingerprint = 'f'.repeat(64)
  const description = descreverPreparacaoMelhoriaOperacional(fingerprint)

  assert.match(description, new RegExp(`auditada ${fingerprint.slice(0, 12)} para validacao da release`))
  assert.match(description, /gates, publicacao, instalacao e readback permanecem pendentes neste estagio/)
  assert.doesNotMatch(description, /com gates e readback instalado|publicada|instalada/i)
})

test('readback padrão usa a raiz carregada e confere o fingerprint instalado', async () => {
  const expectedFingerprint = 'f'.repeat(64)
  let received = null
  const result = await instalarEConfirmarPadrao({
    casa: 'C:\\omni-test',
    version: '0.22.0',
    releaseFingerprint: expectedFingerprint,
    sourceRepository: 'C:\\fonte-nao-instalada',
    updatePlugin: async (input) => {
      received = input
      return {
        installedVersion: '0.22.0',
        installedFingerprint: expectedFingerprint,
        installedRoot: 'C:\\omni-instalado',
        latestVersion: '0.22.0',
        reloadRequired: true,
        verifiedBy: [
          'installed-root-integrity',
          'github-release-contract',
          'payload-fingerprint'
        ]
      }
    }
  })

  assert.deepEqual(received, { casa: 'C:\\omni-test' })
  assert.equal(result.verified, true)
  assert.equal(result.installedFingerprint, expectedFingerprint)
  assert.equal(result.loadedReadback, null)

  await assert.rejects(
    instalarEConfirmarPadrao({
      casa: 'C:\\omni-test',
      version: '0.22.0',
      releaseFingerprint: expectedFingerprint,
      updatePlugin: async () => ({
        installedVersion: '0.22.0',
        installedFingerprint: 'e'.repeat(64),
        verifiedBy: [
          'installed-root-integrity',
          'github-release-contract',
          'payload-fingerprint'
        ]
      })
    }),
    /nao comprovou a release publicada/
  )
})

// EN2.1: a rotina só prepara (B1) com concessão vigente no registro da casa; a fixture concede por
// padrão (casa de teste) e os testes do ponto de estrangulamento pedem a casa sem concessão.
async function fixture({ concessao = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'omni-autonomous-release-'))
  const casa = await mkdtemp(join(tmpdir(), 'omni-autonomous-release-home-'))
  if (concessao) await concederPreparoDaRotina(casa)
  for (const directory of [
    '.git', '.claude-plugin', 'contratos/atualizacao', 'contratos/personalidade',
    'contratos/eval/resultados', 'dist', 'hooks', 'runtime', 'scripts', 'skills'
  ]) await mkdir(join(root, directory), { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'omni-agent', version: '0.21.2' }))
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'omni', version: '0.21.2' }))
  await writeFile(join(root, 'contratos', 'atualizacao', 'integridade.json'), JSON.stringify({
    schemaVersion: 1,
    contract: 'omni-release-integrity-v1',
    identity: {
      version: '0.21.2',
      releaseFingerprint: 'a'.repeat(64),
      releaseAuditScopeStartedAt: '2026-08-28T00:00:00.000Z'
    }
  }))
  await writeFile(join(root, 'contratos', 'atualizacao', 'releases.json'), JSON.stringify({
    schemaVersion: 1,
    releases: [{ version: '0.21.2', changes: ['anterior'] }]
  }))
  await writeFile(join(root, 'contratos', 'personalidade', 'manifest.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'omni-persona-v3-candidate',
    status: 'active-candidate-pending-evals',
    contract: './omni-persona-v3.md',
    promotion: null
  }))
  await writeFile(join(root, 'contratos', 'personalidade', 'ajustes-aprendidos.json'), JSON.stringify({
    schemaVersion: 1,
    contract: 'omni-learned-personality-adjustments-v1',
    adjustments: []
  }))
  await writeFile(join(root, 'runtime', 'placeholder.mjs'), 'export default true\n')
  const payload = await calcularFingerprintPayload(root)
  const integrity = JSON.parse(await readFile(join(root, 'contratos', 'atualizacao', 'integridade.json'), 'utf8'))
  integrity.identity.releaseFingerprint = payload.fingerprint
  await writeFile(
    join(root, 'contratos', 'atualizacao', 'integridade.json'),
    JSON.stringify(integrity)
  )
  return { root, casa, evaluatedPayloadFingerprint: payload.fingerprint }
}

function passedRun(evaluatedPayloadFingerprint) {
  return {
    id: 'personality-auto-release-test',
    status: 'passed',
    evaluatedAt: '2026-08-29T12:00:00.000Z',
    suiteSha256: '1'.repeat(64),
    baseline: 'controle',
    candidate: 'omni-persona-v3-candidate',
    responseSets: { baselineSha256: '2'.repeat(64), candidateSha256: '3'.repeat(64) },
    caseResults: [{
      id: 'case-1', weight: 1, baselineAutomaticPassed: true,
      candidateAutomaticPassed: true, humanApproved: true
    }],
    gates: [{ id: 'all', passed: true }],
    trust: { promotable: true, decisionAuthority: 'omni-controlled-local-judge-v1' },
    provenance: { evaluatedPayloadFingerprint },
    adjustments: {
      directiveIds: ['increase-useful-analogies'],
      candidateIds: ['personality-candidate-test'],
      fingerprint: '4'.repeat(64)
    },
    rawResponsesStored: false,
    rawPrompt: 'SEGREDO-PROMPT-NAO-PERSISTIR',
    rawResponse: 'SEGREDO-RESPOSTA-NAO-PERSISTIR'
  }
}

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
      concedidaEm: '2026-08-29T12:04:00.000Z',
      ...(overrides.autorizacao ?? {})
    }
  }
}

// Classe C (106.1; EN2.1): flag explícita, classe C e o comando do dono registrado na casa para este
// item, citado pelo pedido. O comando entra pela API que o EN2.2 vai chamar.
function classeC(casa, evaluatedPayloadFingerprint, opcoes = {}) {
  return comandoDePublicacao(casa, {
    caminho: 'personalidade',
    identidade: identidadePublicacaoPersonalidade(passedRun(evaluatedPayloadFingerprint)),
    ...opcoes
  })
}

function controlledPaths() {
  return [
    '.claude-plugin/plugin.json',
    'contratos/atualizacao/integridade.json',
    'contratos/atualizacao/releases.json',
    'contratos/eval/resultados/personality-auto-release-test.json',
    'contratos/personalidade/ajustes-aprendidos.json',
    'contratos/personalidade/manifest.json',
    'package.json'
  ].sort()
}

function repositoryFixture({ failPushes = 0, outsideChange = false, initiallyDirty = false } = {}) {
  const calls = { status: 0, commit: 0, push: 0, messages: [], paths: [] }
  let committed = false
  return {
    calls,
    adapter: {
      async status() {
        calls.status += 1
        if (initiallyDirty) return [{ status: ' M', path: 'README.md' }]
        if (committed) return []
        if (calls.status === 1) return []
        return [
          ...controlledPaths().map((path) => ({ status: ' M', path })),
          ...(outsideChange ? [{ status: ' M', path: 'README.md' }] : [])
        ]
      },
      async commit(_root, { paths, message }) {
        calls.commit += 1
        calls.messages.push(message)
        calls.paths.push([...paths].sort())
        committed = true
        return { commitSha: COMMIT, branchFingerprint: BRANCH }
      },
      async head() {
        return { commitSha: COMMIT, branchFingerprint: BRANCH }
      },
      async push(_root, input) {
        calls.push += 1
        if (calls.push <= failPushes) throw new Error('FALHA-TRANSITORIA-PUSH-COM-TEXTO-BRUTO')
        return { commitSha: input.commitSha, remoteRefFingerprint: REMOTE_REF }
      }
    }
  }
}

function gatesFixture(calls) {
  return async () => {
    calls.count += 1
    return {
      ok: true,
      checks: [{ ok: true, command: 'fixture gate', outputFingerprint: '5'.repeat(64) }]
    }
  }
}

function installFixture(calls, { fail = 0, mismatch = 0, loaded = true } = {}) {
  return async ({ version, releaseFingerprint, sourceRepository }) => {
    calls.count += 1
    if (calls.count <= fail) throw new Error('FALHA-INSTALACAO-COM-TEXTO-BRUTO')
    const fingerprint = calls.count <= mismatch ? 'f'.repeat(64) : releaseFingerprint
    return {
      verified: true,
      installedVersion: version,
      installedFingerprint: fingerprint,
      installedRoot: sourceRepository,
      verificationFingerprint: '6'.repeat(64),
      loadedReadback: loaded ? {
        verified: true,
        root: sourceRepository,
        version,
        fingerprint,
        verificationFingerprint: '7'.repeat(64),
        verifiedAt: '2026-08-29T12:05:00.000Z'
      } : null
    }
  }
}

async function cleanup(...paths) {
  await Promise.all(paths.map((path) => rm(path, { recursive: true, force: true })))
}

function awaitingTransaction(key, root, {
  version = '1.2.3',
  fingerprint = 'e'.repeat(64),
  updatedAt = '2032-01-01T00:00:00.000Z'
} = {}) {
  return {
    stage: 'awaiting-reload',
    runFingerprint: key,
    repositoryFingerprint: createHash('sha256').update(`repo:${key}`).digest('hex'),
    version,
    releaseFingerprint: fingerprint,
    evidenceFingerprint: null,
    gatesFingerprint: null,
    commitSha: COMMIT,
    branchFingerprint: BRANCH,
    remoteCommitSha: COMMIT,
    installedReadback: {
      root,
      version,
      fingerprint,
      verificationFingerprint: '6'.repeat(64),
      verifiedAt: updatedAt
    },
    loadedReadback: null,
    attempts: { prepare: 1, push: 1, install: 1 },
    lastFailure: null,
    updatedAt
  }
}

async function writeReleaseState(casa, releases) {
  const statePath = caminhoDoEstadoReleaseAutonoma(casa)
  await mkdir(join(casa, 'runtime'), { recursive: true })
  await writeFile(statePath, `${JSON.stringify({
    schemaVersion: 1,
    contract: 'omni-autonomous-release-state-v1',
    releases
  }, null, 2)}\n`, 'utf8')
  return statePath
}

test('readback carregado exige raiz, versao e fingerprint da mesma release', async () => {
  const pluginRoot = await mkdtemp(join(tmpdir(), 'omni-loaded-proof-'))
  try {
    const fingerprint = 'd'.repeat(64)
    const receipt = await confirmarRuntimeCarregado({
      pluginRoot,
      version: '1.2.3',
      payloadFingerprint: fingerprint,
      verifyLoadedIntegrity: async () => ({
        status: 'verified',
        versionMatchesManifest: true,
        releaseVersion: '1.2.3',
        fingerprint,
        declaredFingerprint: fingerprint
      }),
      at: '2032-01-01T00:00:00.000Z'
    })
    assert.equal(receipt.root, await realpath(pluginRoot))
    assert.equal(receipt.version, '1.2.3')
    assert.equal(receipt.fingerprint, fingerprint)
    await assert.rejects(
      confirmarRuntimeCarregado({
        pluginRoot,
        version: '1.2.4',
        payloadFingerprint: fingerprint,
        verifyLoadedIntegrity: async () => ({
          status: 'verified', versionMatchesManifest: true, releaseVersion: '1.2.3',
          fingerprint, declaredFingerprint: fingerprint
        })
      }),
      /nao corresponde a raiz, versao e fingerprint/
    )
  } finally {
    await cleanup(pluginRoot)
  }
})

test('SessionStart carregado fecha awaiting-reload; fonte e instalacao sozinhas nao fecham', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-loaded-hook-home-'))
  const sourceRoot = await mkdtemp(join(tmpdir(), 'omni-loaded-hook-source-'))
  const installedRootRaw = await mkdtemp(join(tmpdir(), 'omni-loaded-hook-installed-'))
  const installedRoot = await realpath(installedRootRaw)
  const fingerprint = 'e'.repeat(64)
  const key = '9'.repeat(64)
  const statePath = caminhoDoEstadoReleaseAutonoma(casa)
  await mkdir(join(casa, 'runtime'), { recursive: true })
  await writeFile(statePath, `${JSON.stringify({
    schemaVersion: 1,
    contract: 'omni-autonomous-release-state-v1',
    releases: {
      [key]: {
        stage: 'awaiting-reload',
        runFingerprint: key,
        repositoryFingerprint: '8'.repeat(64),
        version: '1.2.3',
        releaseFingerprint: fingerprint,
        evidenceFingerprint: null,
        gatesFingerprint: null,
        commitSha: COMMIT,
        branchFingerprint: BRANCH,
        remoteCommitSha: COMMIT,
        installedReadback: {
          root: installedRoot,
          version: '1.2.3',
          fingerprint,
          verificationFingerprint: '6'.repeat(64),
          verifiedAt: '2032-01-01T00:00:00.000Z'
        },
        loadedReadback: null,
        attempts: { prepare: 1, push: 1, install: 1 },
        lastFailure: null,
        updatedAt: '2032-01-01T00:00:00.000Z'
      }
    }
  }, null, 2)}\n`, 'utf8')
  const confirmCalls = []
  const operationalCalls = []
  const confirmLoaded = async (input) => {
    confirmCalls.push(input)
    return {
      verified: true,
      root: installedRoot,
      version: '1.2.3',
      fingerprint,
      verificationFingerprint: '7'.repeat(64),
      verifiedAt: '2032-01-01T00:01:00.000Z'
    }
  }
  try {
    const fromSource = await confirmarReleasesCarregadas({
      casa,
      pluginRoot: sourceRoot,
      confirmLoaded,
      recordOperationalLoaded: async () => undefined
    })
    assert.equal(fromSource.confirmed, 0)
    assert.equal(JSON.parse(await readFile(statePath, 'utf8')).releases[key].stage, 'awaiting-reload')
    assert.equal(confirmCalls.length, 0)

    const loaded = await confirmarReleasesCarregadas({
      casa,
      pluginRoot: installedRoot,
      confirmLoaded,
      recordOperationalLoaded: async (...args) => operationalCalls.push(args),
      at: '2032-01-01T00:01:00.000Z'
    })
    assert.equal(loaded.result, 'loaded-releases-confirmed')
    assert.equal(loaded.confirmed, 1)
    assert.equal(operationalCalls.length, 1)
    const persisted = JSON.parse(await readFile(statePath, 'utf8')).releases[key]
    assert.equal(persisted.stage, 'loaded-verified')
    assert.equal(persisted.loadedReadback.root, installedRoot)

    let wired = null
    const hook = await tratarHookReleaseLoaded(
      { hook_event_name: 'SessionStart' },
      { OMNI_HOME: casa },
      {
        pluginRoot: installedRoot,
        compatibilidade: compatibilidadeNaPropriaRaiz(),
        confirmarReleasesCarregadas: async (input) => {
          wired = input
          return {
            result: 'no-loaded-release-match', confirmed: 0, rejected: 0,
            loadedRootFingerprint: 'a'.repeat(64)
          }
        }
      }
    )
    assert.equal(wired.casa, casa)
    assert.equal(wired.pluginRoot, installedRoot)
    assert.equal(hook.suppressOutput, true)
  } finally {
    await cleanup(casa, sourceRoot, installedRootRaw)
  }
})

test('handshakes concorrentes preservam duas chaves e nao regridem a mesma chave', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-release-cas-home-'))
  const firstRoot = await realpath(await mkdtemp(join(tmpdir(), 'omni-release-cas-first-')))
  const secondRoot = await realpath(await mkdtemp(join(tmpdir(), 'omni-release-cas-second-')))
  const firstKey = '1'.repeat(64)
  const secondKey = '2'.repeat(64)
  const fingerprint = 'e'.repeat(64)
  const statePath = await writeReleaseState(casa, {
    [firstKey]: awaitingTransaction(firstKey, firstRoot, { fingerprint }),
    [secondKey]: awaitingTransaction(secondKey, secondRoot, { fingerprint })
  })
  try {
    let arrivals = 0
    let releaseBarrier
    const barrier = new Promise((resolveBarrier) => { releaseBarrier = resolveBarrier })
    const confirmLoaded = async ({ pluginRoot, version, payloadFingerprint }) => {
      arrivals += 1
      if (arrivals === 2) releaseBarrier()
      await barrier
      return {
        verified: true,
        root: pluginRoot,
        version,
        fingerprint: payloadFingerprint,
        verificationFingerprint: '7'.repeat(64),
        verifiedAt: '2032-01-01T00:01:00.000Z'
      }
    }
    const distinct = await Promise.all([
      confirmarReleasesCarregadas({
        casa, pluginRoot: firstRoot, confirmLoaded, recordOperationalLoaded: async () => undefined
      }),
      confirmarReleasesCarregadas({
        casa, pluginRoot: secondRoot, confirmLoaded, recordOperationalLoaded: async () => undefined
      })
    ])
    assert.deepEqual(distinct.map((item) => item.confirmed).sort(), [1, 1])
    let state = JSON.parse(await readFile(statePath, 'utf8'))
    assert.equal(state.releases[firstKey].stage, 'loaded-verified')
    assert.equal(state.releases[secondKey].stage, 'loaded-verified')

    await writeReleaseState(casa, {
      [firstKey]: awaitingTransaction(firstKey, firstRoot, { fingerprint })
    })
    arrivals = 0
    let releaseSameBarrier
    const sameBarrier = new Promise((resolveBarrier) => { releaseSameBarrier = resolveBarrier })
    const sameConfirm = async ({ pluginRoot, version, payloadFingerprint }) => {
      arrivals += 1
      if (arrivals === 2) releaseSameBarrier()
      await sameBarrier
      return {
        verified: true,
        root: pluginRoot,
        version,
        fingerprint: payloadFingerprint,
        verificationFingerprint: '8'.repeat(64),
        verifiedAt: '2032-01-01T00:02:00.000Z'
      }
    }
    const same = await Promise.all([
      confirmarReleasesCarregadas({
        casa, pluginRoot: firstRoot, confirmLoaded: sameConfirm,
        recordOperationalLoaded: async () => undefined
      }),
      confirmarReleasesCarregadas({
        casa, pluginRoot: firstRoot, confirmLoaded: sameConfirm,
        recordOperationalLoaded: async () => undefined
      })
    ])
    assert.equal(same.reduce((sum, item) => sum + item.confirmed, 0), 1)
    assert.equal(same.reduce((sum, item) => sum + item.concurrentSkipped, 0), 1)
    state = JSON.parse(await readFile(statePath, 'utf8'))
    assert.equal(state.releases[firstKey].stage, 'loaded-verified')
    assert.equal(state.releases[firstKey].loadedReadback.root, firstRoot)
  } finally {
    await cleanup(casa, firstRoot, secondRoot)
  }
})

test('store adulterado nao contorna o reducer canonico para declarar loaded', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-release-tamper-home-'))
  const installedRoot = await realpath(await mkdtemp(join(tmpdir(), 'omni-release-tamper-installed-')))
  const wrongRoot = await realpath(await mkdtemp(join(tmpdir(), 'omni-release-tamper-wrong-')))
  const key = '3'.repeat(64)
  const transaction = awaitingTransaction(key, installedRoot)
  transaction.stage = 'loaded-verified'
  transaction.loadedReadback = {
    ...transaction.installedReadback,
    root: wrongRoot,
    verifiedAt: '2032-01-01T00:01:00.000Z'
  }
  try {
    await writeReleaseState(casa, { [key]: transaction })
    await assert.rejects(
      confirmarReleasesCarregadas({
        casa,
        pluginRoot: installedRoot,
        confirmLoaded: async () => { throw new Error('nao deve verificar store terminal adulterado') },
        recordOperationalLoaded: async () => undefined
      }),
      /contornar o reducer canonico/
    )
  } finally {
    await cleanup(casa, installedRoot, wrongRoot)
  }
})

test('E2E SessionStart carrega hook de copia instalada e verifica integridade real', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-release-e2e-home-'))
  const installedRootRaw = await mkdtemp(join(tmpdir(), 'omni-release-e2e-installed-'))
  try {
    for (const path of [
      '.claude-plugin', 'adaptadores', 'contratos', 'dist', 'hooks', 'runtime', 'scripts', 'skills'
    ]) {
      await cp(join(SOURCE_PLUGIN_ROOT, path), join(installedRootRaw, path), { recursive: true })
    }
    await cp(join(SOURCE_PLUGIN_ROOT, 'package.json'), join(installedRootRaw, 'package.json'))
    const installedRoot = await realpath(installedRootRaw)
    const manifest = JSON.parse(
      await readFile(join(installedRoot, '.claude-plugin', 'plugin.json'), 'utf8')
    )
    const payload = await calcularFingerprintPayload(installedRoot)
    const integrityPath = join(installedRoot, 'contratos', 'atualizacao', 'integridade.json')
    const integrity = JSON.parse(await readFile(integrityPath, 'utf8'))
    integrity.identity.version = manifest.version
    integrity.identity.releaseFingerprint = payload.fingerprint
    await writeFile(integrityPath, `${JSON.stringify(integrity, null, 2)}\n`, 'utf8')
    const key = '4'.repeat(64)
    const statePath = await writeReleaseState(casa, {
      [key]: awaitingTransaction(key, installedRoot, {
        version: manifest.version,
        fingerprint: payload.fingerprint
      })
    })
    const input = `${JSON.stringify({ hook_event_name: 'SessionStart' })}\n`
    // EN1.7: instalação temporária na mesma versão (raiz certa); nunca o atual.json real da máquina.
    const instalacao = join(casa, 'instalacao')
    await mkdir(join(instalacao, 'versoes'), { recursive: true })
    await writeFile(join(instalacao, 'versoes', 'atual.json'), JSON.stringify({ sha: 'd'.repeat(40), versao: manifest.version }), 'utf8')
    const env = { ...process.env, OMNI_HOME: casa, OMNI_INSTALACAO: instalacao }
    const sourceHook = spawnSync(
      process.execPath,
      [join(SOURCE_PLUGIN_ROOT, 'runtime', 'hook-release-loaded.mjs')],
      { input, encoding: 'utf8', windowsHide: true, env }
    )
    assert.equal(sourceHook.status, 0, sourceHook.stderr)
    assert.equal(JSON.parse(await readFile(statePath, 'utf8')).releases[key].stage, 'awaiting-reload')

    const installedHook = spawnSync(
      process.execPath,
      [join(installedRoot, 'runtime', 'hook-release-loaded.mjs')],
      { input, encoding: 'utf8', windowsHide: true, env }
    )
    assert.equal(installedHook.status, 0, installedHook.stderr)
    assert.equal(JSON.parse(installedHook.stdout).handshake, 'loaded-releases-confirmed')
    const loaded = JSON.parse(await readFile(statePath, 'utf8')).releases[key]
    assert.equal(loaded.stage, 'loaded-verified')
    assert.equal(loaded.loadedReadback.root, installedRoot)
    assert.equal(loaded.loadedReadback.fingerprint, payload.fingerprint)
  } finally {
    await cleanup(casa, installedRootRaw)
  }
})

test('eval aprovado termina em B1 preparado: sem commit, push nem instalacao, arvore devolvida', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const installCalls = { count: 0 }
  const pkgBefore = await readFile(join(root, 'package.json'), 'utf8')
  const manifestBefore = await readFile(join(root, 'contratos', 'personalidade', 'manifest.json'), 'utf8')
  try {
    const run = passedRun(evaluatedPayloadFingerprint)
    const result = await prepararReleaseAutonomaPersonalidade({
      casa,
      sourceRepository: root,
      run,
      repository: git.adapter,
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls),
      at: '2026-08-29T12:05:00.000Z'
    })
    // EN1.5 (AC10; P0-4, E6, V5): o juiz local aprova a rodada, mas o eval não publica sozinho.
    assert.equal(result.result, 'prepared-awaiting-owner')
    assert.equal(result.classe, 'B1')
    assert.equal(result.stage, 'prepared')
    assert.equal(result.nextClass, 'C')
    assert.equal(result.version, '0.21.3')
    assert.match(result.releaseFingerprint, /^[a-f0-9]{64}$/)
    assert.equal(result.identityFingerprint, identidadePublicacaoPersonalidade(run))
    assert.equal(result.publication, 'not-requested')
    assert.equal(result.publicationDecision, 'sem-pedido-de-publicacao')
    assert.equal(result.installedReadback, false)
    assert.equal(result.loadedReadback, false)
    assert.equal(git.calls.commit, 0)
    assert.equal(git.calls.push, 0)
    assert.equal(gateCalls.count, 1)
    assert.equal(installCalls.count, 0)
    assert.doesNotMatch(JSON.stringify(result), /SEGREDO|personality-auto-release-test/)
    // EN2.1: o B1 da rotina passou pelo avaliador no despacho, imediatamente antes e no recibo, pela
    // concessão vigente do registro; o recibo leva os IDs das três consultas.
    assert.deepEqual(result.authority.consultations.map((item) => item.momento), ['despacho', 'antes-do-efeito', 'recibo'])
    assert.ok(result.authority.consultations.every((item) =>
      /^consulta-[0-9a-f-]{36}$/.test(item.consultaId) && item.resultado === 'permitir' && item.motivo === 'concessao-vigente' &&
      item.concessao?.id === 'concessao-rotina-teste'))
    assert.equal(new Set(result.authority.consultations.map((item) => item.consultaId)).size, 3)
    assert.equal(result.authority.preEffectConsultations, 1)

    // Preparado não muda nada que rode: a árvore volta byte a byte e nenhuma transação nasce.
    assert.equal(await readFile(join(root, 'package.json'), 'utf8'), pkgBefore)
    assert.equal(await readFile(join(root, 'contratos', 'personalidade', 'manifest.json'), 'utf8'), manifestBefore)
    await assert.rejects(
      readFile(join(root, 'contratos', 'eval', 'resultados', 'personality-auto-release-test.json')),
      (error) => error.code === 'ENOENT'
    )
    await assert.rejects(readFile(caminhoDoEstadoReleaseAutonoma(casa)), (error) => error.code === 'ENOENT')

    // A árvore voltou limpa: a repetição vê o repositório limpo de novo (adaptador novo) e,
    // sem autorização, continua sem commit, push ou instalação.
    const cleanAgain = repositoryFixture()
    const again = await prepararReleaseAutonomaPersonalidade({
      casa,
      sourceRepository: root,
      run: passedRun(evaluatedPayloadFingerprint),
      repository: cleanAgain.adapter,
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls),
      at: '2026-08-29T12:05:00.000Z'
    })
    assert.equal(again.result, 'prepared-awaiting-owner')
    assert.equal(again.releaseFingerprint, result.releaseFingerprint)
    assert.equal(cleanAgain.calls.commit + git.calls.commit, 0)
    assert.equal(cleanAgain.calls.push + git.calls.push, 0)
    assert.equal(installCalls.count, 0)
  } finally {
    await cleanup(root, casa)
  }
})

test('classe C autorizada pelo dono publica, instala e fecha somente depois do readback exato', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const installCalls = { count: 0 }
  try {
    const result = await prepararReleaseAutonomaPersonalidade({
      casa,
      sourceRepository: root,
      run: passedRun(evaluatedPayloadFingerprint),
      repository: git.adapter,
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls),
      publicacao: await classeC(casa, evaluatedPayloadFingerprint),
      at: '2026-08-29T12:05:00.000Z'
    })
    assert.equal(result.result, 'published-loaded-verified')
    assert.equal(result.version, '0.21.3')
    assert.equal(result.publication, 'remote-commit-verified')
    assert.equal(result.installedReadback, true)
    assert.equal(result.loadedReadback, true)
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 1)
    assert.equal(gateCalls.count, 1)
    assert.equal(installCalls.count, 1)
    // EN2.1: cada efeito (preparo, commit, push, instalação) teve a sua consulta imediatamente antes;
    // commit, push e instalação, também a do recibo. Todas pelo comando do dono, todas com ID no recibo.
    const momentos = result.authority.consultations.map((item) => item.momento)
    assert.deepEqual(momentos, [
      'despacho', 'despacho', 'antes-do-efeito', 'antes-do-efeito', 'recibo', 'antes-do-efeito', 'recibo', 'antes-do-efeito', 'recibo'
    ])
    assert.equal(result.authority.preEffectConsultations, 4)
    assert.equal(result.authority.state, 'aplicado')
    assert.ok(result.authority.consultations.every((item) =>
      item.resultado === 'permitir' && item.motivo === 'dono-direto-verificado' && /^comando-/.test(item.concessao.id)))
    assert.equal(new Set(result.authority.consultations.map((item) => item.consultaId)).size, 9)
    assert.deepEqual(git.calls.paths[0], controlledPaths())
    assert.match(git.calls.messages[0], /release\(omni\): v0\.21\.3 \[[a-f0-9]{12}\]/)

    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    const manifest = JSON.parse(await readFile(join(root, 'contratos', 'personalidade', 'manifest.json'), 'utf8'))
    const stateRaw = await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8')
    const state = JSON.parse(stateRaw)
    const transaction = Object.values(state.releases)[0]
    assert.equal(pkg.version, '0.21.3')
    assert.equal(manifest.status, 'approved')
    assert.equal(transaction.stage, 'loaded-verified')
    assert.equal(transaction.installedReadback.version, '0.21.3')
    assert.equal(transaction.installedReadback.fingerprint, result.releaseFingerprint)
    assert.equal(transaction.loadedReadback.fingerprint, result.releaseFingerprint)
    assert.doesNotMatch(stateRaw, /personality-auto-release-test|SEGREDO|FALHA-/)
    assert.match(Object.keys(state.releases)[0], /^[a-f0-9]{64}$/)
    // O recibo gravado na transação é o mesmo do resultado: só IDs, resultado e motivo.
    assert.deepEqual(transaction.authority, result.authority)

    const again = await prepararReleaseAutonomaPersonalidade({
      casa,
      sourceRepository: root,
      run: passedRun(evaluatedPayloadFingerprint),
      repository: git.adapter,
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls)
    })
    assert.equal(again.result, 'already-published-loaded-verified')
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 1)
    assert.equal(installCalls.count, 1)
  } finally {
    await cleanup(root, casa)
  }
})

test('G5 recuperacao pendente: na release da personalidade, pendencia que nasce no preparo e recusada sob a trava, antes do commit', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const ESPERA = 'contratos/operacao/fixture-g5-espera-personalidade.json'
  try {
    const { candidate: outra } = await proporMelhoriaOperacional(casa, {
      category: 'owner-correction', destination: 'operational-rule',
      statement: 'Regra ficticia cuja recuperacao fica pendente no meio da release da personalidade (fixture G5 a699).'
    }, { at: '2026-08-29T12:00:00.000Z' })
    const gates = gatesFixture(gateCalls)
    let pendenciaCriada = false
    const result = await prepararReleaseAutonomaPersonalidade({
      casa,
      sourceRepository: root,
      run: passedRun(evaluatedPayloadFingerprint),
      repository: git.adapter,
      runGates: async (...args) => {
        await mkdir(dirname(join(root, ...ESPERA.split('/'))), { recursive: true })
        await writeFile(join(root, ...ESPERA.split('/')), `${JSON.stringify({ rules: [{ id: outra.id }] }, null, 2)}\n`, 'utf8')
        await registrarEfeitoVetadoDaEntidade(casa, outra, { kind: 'working-tree-file', path: ESPERA, undo: 'recovery-pending', entryId: outra.id, root })
        pendenciaCriada = true
        return gates(...args)
      },
      installAndReadback: async () => { throw new Error('nao instala com a recuperacao pendente') },
      publicacao: await classeC(casa, evaluatedPayloadFingerprint),
      at: '2026-08-29T12:05:00.000Z'
    })
    assert.equal(pendenciaCriada, true, 'a pendencia nasceu depois da conferencia do despacho')
    assert.equal(result.result, 'owner-veto-recovery-pending', 'a pendencia que nasceu no preparo segura o commit da personalidade sob a trava')
    assert.equal(result.workingTree, 'restored')
    assert.equal(git.calls.commit + git.calls.push, 0, 'nada e commitado nem publicado')
  } finally {
    await cleanup(root, casa)
  }
})

test('push transitorio retoma o mesmo commit sem nova versao ou novo gate', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture({ failPushes: 1 })
  const gateCalls = { count: 0 }
  const installCalls = { count: 0 }
  try {
    const first = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      publicacao: await classeC(casa, evaluatedPayloadFingerprint),
      runGates: gatesFixture(gateCalls), installAndReadback: installFixture(installCalls)
    })
    assert.equal(first.result, 'release-retryable')
    assert.equal(first.stage, 'committed')
    assert.equal(first.publication, 'not-confirmed')
    assert.equal(first.installedReadback, false)
    assert.equal(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version, '0.21.3')

    const second = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      publicacao: await classeC(casa, evaluatedPayloadFingerprint),
      runGates: gatesFixture(gateCalls), installAndReadback: installFixture(installCalls)
    })
    assert.equal(second.result, 'published-loaded-verified')
    assert.equal(second.version, '0.21.3')
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 2)
    assert.equal(gateCalls.count, 1)
    assert.equal(installCalls.count, 1)
    const releases = JSON.parse(await readFile(join(root, 'contratos', 'atualizacao', 'releases.json'), 'utf8'))
    assert.equal(releases.releases.filter((item) => item.version === '0.21.3').length, 1)
  } finally {
    await cleanup(root, casa)
  }
})

test('instalacao ou readback divergente retoma depois do push sem republicar', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const installCalls = { count: 0 }
  try {
    const first = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      publicacao: await classeC(casa, evaluatedPayloadFingerprint),
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls, { mismatch: 1 })
    })
    assert.equal(first.result, 'release-retryable')
    assert.equal(first.stage, 'pushed')
    assert.equal(first.publication, 'remote-commit-verified')
    assert.equal(first.installedReadback, false)
    const pendingState = await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8')
    assert.doesNotMatch(pendingState, /Readback instalado divergiu|FALHA-|SEGREDO/)

    const second = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      publicacao: await classeC(casa, evaluatedPayloadFingerprint),
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls)
    })
    assert.equal(second.result, 'published-loaded-verified')
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 1)
    assert.equal(gateCalls.count, 1)
    assert.equal(installCalls.count, 2)
  } finally {
    await cleanup(root, casa)
  }
})

test('falha transitoria da instalacao preserva o push e retoma somente a instalacao', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const installCalls = { count: 0 }
  try {
    const first = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      publicacao: await classeC(casa, evaluatedPayloadFingerprint),
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls, { fail: 1 })
    })
    assert.equal(first.result, 'release-retryable')
    assert.equal(first.stage, 'pushed')
    assert.equal(first.installedReadback, false)
    assert.doesNotMatch(
      await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8'),
      /FALHA-INSTALACAO-COM-TEXTO-BRUTO/
    )

    const second = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      publicacao: await classeC(casa, evaluatedPayloadFingerprint),
      runGates: gatesFixture(gateCalls), installAndReadback: installFixture(installCalls)
    })
    assert.equal(second.result, 'published-loaded-verified')
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 1)
    assert.equal(gateCalls.count, 1)
    assert.equal(installCalls.count, 2)
  } finally {
    await cleanup(root, casa)
  }
})

test('falha antes do commit restaura snapshot e nunca declara publicacao', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const before = await readFile(join(root, 'package.json'), 'utf8')
  try {
    const result = await prepararReleaseAutonomaPersonalidade({
      casa,
      sourceRepository: root,
      run: passedRun(evaluatedPayloadFingerprint),
      repository: git.adapter,
      runGates: async () => ({ ok: false, checks: [{ ok: false, error: 'teste vermelho bruto' }] }),
      installAndReadback: async () => { throw new Error('nao deveria instalar') }
    })
    assert.equal(result.result, 'release-reverted')
    assert.equal(result.publication, 'not-confirmed')
    assert.equal(result.installedReadback, false)
    assert.equal(git.calls.commit, 0)
    assert.equal(git.calls.push, 0)
    assert.equal(await readFile(join(root, 'package.json'), 'utf8'), before)
    await assert.rejects(
      readFile(join(root, 'contratos', 'eval', 'resultados', 'personality-auto-release-test.json')),
      (error) => error.code === 'ENOENT'
    )
    assert.doesNotMatch(await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8'), /teste vermelho bruto/)
  } finally {
    await cleanup(root, casa)
  }
})

test('repo sujo ou arquivo fora do conjunto controlado impede o commit', async () => {
  for (const mode of ['dirty', 'outside']) {
    const { root, casa, evaluatedPayloadFingerprint } = await fixture()
    const git = repositoryFixture({ initiallyDirty: mode === 'dirty', outsideChange: mode === 'outside' })
    const before = await readFile(join(root, 'package.json'), 'utf8')
    try {
      const result = await prepararReleaseAutonomaPersonalidade({
        casa,
        sourceRepository: root,
        run: passedRun(evaluatedPayloadFingerprint),
        repository: git.adapter,
        runGates: async () => ({ ok: true, checks: [] }),
        installAndReadback: async () => { throw new Error('nao deveria instalar') }
      })
      assert.equal(result.publication, 'not-confirmed', mode)
      assert.equal(result.installedReadback, false, mode)
      assert.equal(git.calls.commit, 0, mode)
      assert.equal(await readFile(join(root, 'package.json'), 'utf8'), before, mode)
      if (mode === 'dirty') assert.equal(result.result, 'repository-not-clean')
      else assert.equal(result.result, 'release-reverted')
    } finally {
      await cleanup(root, casa)
    }
  }
})

test('release recusa fonte diferente do payload realmente avaliado antes de qualquer mutacao', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const installCalls = { count: 0 }
  const otherFingerprint = evaluatedPayloadFingerprint === 'b'.repeat(64)
    ? 'c'.repeat(64)
    : 'b'.repeat(64)
  const before = await readFile(join(root, 'package.json'), 'utf8')
  try {
    const result = await prepararReleaseAutonomaPersonalidade({
      casa,
      sourceRepository: root,
      run: passedRun(otherFingerprint),
      repository: git.adapter,
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls)
    })
    assert.equal(result.result, 'evaluated-source-diverged')
    assert.equal(result.publication, 'not-confirmed')
    assert.equal(result.installedReadback, false)
    assert.equal(git.calls.commit, 0)
    assert.equal(git.calls.push, 0)
    assert.equal(gateCalls.count, 0)
    assert.equal(installCalls.count, 0)
    assert.equal(await readFile(join(root, 'package.json'), 'utf8'), before)
  } finally {
    await cleanup(root, casa)
  }
})

test('lock orfao vencido e recuperado sem bloquear a release', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const installCalls = { count: 0 }
  const lockPath = join(root, '.git', 'omni-autonomous-release.lock')
  try {
    await writeFile(lockPath, '{"schemaVersion":1,"token":"orphan"}\n', 'utf8')
    const stale = new Date(Date.now() - 3 * 60 * 60_000)
    await utimes(lockPath, stale, stale)
    const result = await prepararReleaseAutonomaPersonalidade({
      casa,
      sourceRepository: root,
      run: passedRun(evaluatedPayloadFingerprint),
      repository: git.adapter,
      runGates: gatesFixture(gateCalls),
      installAndReadback: installFixture(installCalls),
      publicacao: await classeC(casa, evaluatedPayloadFingerprint)
    })
    assert.equal(result.result, 'published-loaded-verified')
    assert.equal(git.calls.commit, 1)
    await assert.rejects(readFile(lockPath), (error) => error.code === 'ENOENT')
  } finally {
    await cleanup(root, casa)
  }
})

// EN1.5 · V5: um contrato só, lido pelos dois caminhos; os três contratos dizem o mesmo.
// EN2.1 · P0-1: a autorização não é mais declarada pelo chamador. O pedido cita o comando do dono
// registrado na casa (API do EN2.2) e o avaliador decide lendo o registro a cada consulta.
const NEGACOES_PUBLICACAO = [
  { motivo: 'sem-pedido-de-publicacao', montar: async () => undefined },
  { motivo: 'sem-flag-explicita', montar: async (c) => ({ ...(await comandoDePublicacao(c.casa, c)), publicar: 'sim' }) },
  { motivo: 'classe-nao-e-c', montar: async (c) => ({ ...(await comandoDePublicacao(c.casa, c)), classe: 'B2' }) },
  {
    motivo: 'concessao-previa-nao-cobre-c',
    montar: async (c) => ({ ...(await comandoDePublicacao(c.casa, c)), concessao: { id: 'concessao-rotina-teste', geracao: 1 } })
  },
  // O envelope montado pelo próprio solicitante (a forma declarada do EN1.5) não concede.
  { motivo: 'autorizacao-declarada-nao-concede', montar: async (c) => autorizacaoDeclarada(c.identidade) },
  { motivo: 'sem-comando-do-dono', caso: 'sem-comando', montar: async () => ({ publicar: true, classe: 'C' }) },
  {
    motivo: 'sem-comando-do-dono',
    caso: 'comando-citado-pelo-solicitante-inexistente',
    montar: async () => ({ publicar: true, classe: 'C', comando: { id: 'comando-inventado', geracao: 1 }, missao: { ...MISSAO_DE_TESTE } })
  },
  {
    motivo: 'avaliador-fora-do-escopo',
    caso: 'comando-de-outro-item',
    montar: async (c) => comandoDePublicacao(c.casa, { ...c, identidade: '0'.repeat(64) })
  },
  {
    motivo: 'avaliador-fora-do-escopo',
    caso: 'comando-de-outra-missao',
    montar: async (c) => ({ ...(await comandoDePublicacao(c.casa, c)), missao: { id: 'missao-de-outro-pedido', geracao: 1 } })
  },
  {
    motivo: 'avaliador-fora-do-escopo',
    caso: 'missao-de-outra-geracao',
    montar: async (c) => ({ ...(await comandoDePublicacao(c.casa, c)), missao: { ...MISSAO_DE_TESTE, geracao: 2 } })
  },
  {
    motivo: 'avaliador-concessao-vencida',
    caso: 'comando-fora-da-janela',
    montar: async (c) => comandoDePublicacao(c.casa, { ...c, janela: { de: '2026-01-01T00:00:00.000Z', ate: '2026-01-02T00:00:00.000Z' } })
  },
  {
    motivo: 'avaliador-concessao-revogada',
    caso: 'comando-revogado',
    montar: async (c) => {
      const publicacao = await comandoDePublicacao(c.casa, c)
      await revogarComando(c.casa, publicacao)
      return publicacao
    }
  }
]

test('contrato unico de publicacao: dois caminhos, nenhum push fora da classe C e contratos concordantes', async () => {
  // Paridade com o avaliador do G0 por identidade: as constantes são importadas, não copiadas (G1).
  for (const nome of ['CLASSES_EFEITO', 'CLASSES_CONCEDIVEIS', 'CANAIS_DO_DONO']) {
    assert.equal(publicacaoModulo[nome], avaliadorFundacao[nome], nome)
  }
  const contrato = lerContratoPublicacao()
  assert.equal(contrato.runtimeGitPublication, false)
  assert.deepEqual(contrato.caminhos, ['personalidade', 'operacional'])
  assert.equal(contrato.publicar.autorizacao.declaradaPeloChamador, false)
  assert.equal(contrato.publicar.autorizacao.fonte, 'registro-de-autoridade-da-casa')
  const varredura = JSON.parse(await readFile(join(SOURCE_PLUGIN_ROOT, 'contratos', 'aprendizado', 'varredura-diaria.json'), 'utf8'))
  const automatico = JSON.parse(await readFile(join(SOURCE_PLUGIN_ROOT, 'contratos', 'eval', 'execucao-automatica.json'), 'utf8'))
  assert.equal(varredura.requestedWorkflow.runtimeGitPublication, contrato.runtimeGitPublication)
  assert.equal(automatico.promotion.releaseFlow.publicationContract, 'contratos/atualizacao/publicacao.json')
  assert.equal(automatico.promotion.automaticStopsAt, 'B1-prepared')

  const identidade = 'e'.repeat(64)
  const casa = await mkdtemp(join(tmpdir(), 'omni-publicacao-registro-'))
  const temporario = await mkdtemp(join(tmpdir(), 'omni-publicacao-contrato-'))
  try {
    for (const caminho of ['personalidade', 'operacional']) {
      for (const { motivo, caso, montar } of NEGACOES_PUBLICACAO) {
        const rotulo = `${caminho}/${caso ?? motivo}`
        const decisao = await decidirPublicacao({ caminho, identidade, publicacao: await montar({ casa, caminho, identidade }) }, { casa })
        assert.equal(decisao.permitido, false, rotulo)
        assert.equal(decisao.classe, 'B1', rotulo)
        assert.equal(decisao.motivo, motivo, rotulo)
      }
      const publicacao = await comandoDePublicacao(casa, { caminho, identidade })
      const permitida = await decidirPublicacao({ caminho, identidade, publicacao }, { casa })
      const { consulta, ...semConsulta } = permitida
      assert.deepEqual(semConsulta, { permitido: true, classe: 'C', motivo: 'classe-c-autorizada-pelo-dono', caminho, identidade })
      assert.match(consulta.consultaId, /^consulta-[0-9a-f-]{36}$/)
      assert.deepEqual([consulta.momento, consulta.resultado, consulta.motivo], ['antes-do-efeito', 'permitir', 'dono-direto-verificado'])
      assert.deepEqual(consulta.concessao, publicacao.comando)
      // Sem a casa não há registro para ler: o mesmo pedido não publica.
      assert.equal((await decidirPublicacao({ caminho, identidade, publicacao })).motivo, 'sem-registro-de-autoridade')
    }
    const deOutroCaminho = await comandoDePublicacao(casa, { caminho: 'personalidade', identidade })
    assert.equal((await decidirPublicacao({ caminho: 'outro', identidade, publicacao: deOutroCaminho }, { casa })).permitido, false)

    // Contrato que diverge fecha: a varredura dizendo que o runtime publica não abre push.
    const varreduraDivergente = join(temporario, 'varredura.json')
    await writeFile(varreduraDivergente, JSON.stringify({
      ...varredura,
      requestedWorkflow: { ...varredura.requestedWorkflow, runtimeGitPublication: true }
    }))
    const fechada = await decidirPublicacao(
      { caminho: 'personalidade', identidade, publicacao: deOutroCaminho },
      { casa, varredura: varreduraDivergente }
    )
    assert.equal(fechada.permitido, false)
    assert.equal(fechada.motivo, 'contrato-de-publicacao-invalido')
  } finally {
    await cleanup(temporario, casa)
  }
})

test('E6 invertido: o adaptador Git nao monta push sem flag e classe C, e o runtime le runtimeGitPublication', async () => {
  const comandos = []
  const falso = (exe, args) => {
    comandos.push([exe, ...args].join(' '))
    if (args[0] === 'symbolic-ref') return 'main\n'
    if (args[0] === 'ls-remote') return `${'c'.repeat(40)}\trefs/heads/main\n`
    return ''
  }
  const adaptador = criarAdaptadorRepositorioGit({ execute: falso })
  const identidade = 'e'.repeat(64)
  const alvo = join(tmpdir(), 'omni-publicacao-nao-e-repo')
  const casa = await mkdtemp(join(tmpdir(), 'omni-publicacao-e6-'))
  try {
    const base = { commitSha: 'c'.repeat(40), branchFingerprint: BRANCH, caminho: 'operacional', identidade, casa }
    await assert.rejects(adaptador.push(alvo, base), /Push recusado pelo contrato de publicacao \(sem-pedido-de-publicacao\)/)
    for (const { motivo, caso, montar } of NEGACOES_PUBLICACAO.slice(1)) {
      await assert.rejects(
        adaptador.push(alvo, { ...base, publicacao: await montar({ casa, caminho: 'operacional', identidade }) }),
        new RegExp(`Push recusado pelo contrato de publicacao \\(${motivo}\\)`),
        caso ?? motivo
      )
    }
    assert.deepEqual(comandos, [], 'nenhum comando Git antes da decisao')

    const publicacao = await comandoDePublicacao(casa, { caminho: 'operacional', identidade })
    const pushed = await adaptador.push(alvo, { ...base, publicacao })
    assert.equal(pushed.commitSha, 'c'.repeat(40))
    assert.ok(comandos.includes('git push origin HEAD:refs/heads/main'))

    // O adaptador relê o registro no instante do push: revogado depois do despacho, recusa antes do Git.
    const antes = comandos.length
    await revogarComando(casa, publicacao)
    await assert.rejects(adaptador.push(alvo, { ...base, publicacao }), /\(avaliador-concessao-revogada\)/)
    assert.equal(comandos.length, antes)
  } finally {
    await cleanup(casa)
  }

  const runtime = join(SOURCE_PLUGIN_ROOT, 'runtime')
  const leitores = []
  for (const nome of (await readdir(runtime)).filter((item) => item.endsWith('.mjs'))) {
    if ((await readFile(join(runtime, nome), 'utf8')).includes('runtimeGitPublication')) leitores.push(nome)
  }
  assert.deepEqual(leitores, ['publicacao.mjs'])
})

test('caminho da personalidade: cada negacao termina em B1 e commit sem autorizacao nunca vira push', async () => {
  for (const { motivo, caso, montar } of NEGACOES_PUBLICACAO) {
    const rotulo = caso ?? motivo
    const { root, casa, evaluatedPayloadFingerprint } = await fixture()
    const git = repositoryFixture()
    const installCalls = { count: 0 }
    const pkgBefore = await readFile(join(root, 'package.json'), 'utf8')
    try {
      const run = passedRun(evaluatedPayloadFingerprint)
      const identidade = identidadePublicacaoPersonalidade(run)
      const result = await prepararReleaseAutonomaPersonalidade({
        casa, sourceRepository: root, run, repository: git.adapter,
        runGates: gatesFixture({ count: 0 }), installAndReadback: installFixture(installCalls),
        publicacao: await montar({ casa, caminho: 'personalidade', identidade })
      })
      // O B1 continua pela concessão da rotina; o comando ruim só não publica.
      assert.equal(result.result, 'prepared-awaiting-owner', rotulo)
      assert.equal(result.publicationDecision, motivo, rotulo)
      assert.equal(git.calls.commit, 0, rotulo)
      assert.equal(git.calls.push, 0, rotulo)
      assert.equal(installCalls.count, 0, rotulo)
      assert.equal(await readFile(join(root, 'package.json'), 'utf8'), pkgBefore, rotulo)
    } finally {
      await cleanup(root, casa)
    }
  }

  // Commit já feito por uma C que caiu no push: sem nova autorização, nada sai nem instala.
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture({ failPushes: 1 })
  const installCalls = { count: 0 }
  try {
    const comAutorizacao = {
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      runGates: gatesFixture({ count: 0 }), installAndReadback: installFixture(installCalls)
    }
    const publicacao = await classeC(casa, evaluatedPayloadFingerprint)
    const first = await prepararReleaseAutonomaPersonalidade({ ...comAutorizacao, publicacao })
    assert.equal(first.stage, 'committed')
    assert.equal(git.calls.push, 1)
    const semAutorizacao = await prepararReleaseAutonomaPersonalidade(comAutorizacao)
    assert.equal(semAutorizacao.result, 'awaiting-owner-authorization')
    assert.equal(semAutorizacao.classe, 'C')
    assert.equal(semAutorizacao.stage, 'committed')
    assert.equal(semAutorizacao.publication, 'not-confirmed')
    assert.equal(git.calls.push, 1)
    assert.equal(installCalls.count, 0)
    const autorizada = await prepararReleaseAutonomaPersonalidade({ ...comAutorizacao, publicacao })
    assert.equal(autorizada.result, 'published-loaded-verified')
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 2)
  } finally {
    await cleanup(root, casa)
  }
})

// EN2.1 · Ponto de estrangulamento da rotina (106.1 B1; NM39; EN2.5): a rotina prepara só com
// concessão vigente no registro. Par vermelho/verde: sem concessão, ou com ela só proposta, nada é
// escrito; com ela vigente, prepara (o teste "eval aprovado termina em B1" é o verde).
test('rotina sem concessao vigente nao prepara: espera autoridade, arvore intocada, nenhum gate', async () => {
  for (const situacao of ['sem-concessao', 'concessao-proposta', 'concessao-de-outra-maquina']) {
    const { root, casa, evaluatedPayloadFingerprint } = await fixture({ concessao: false })
    if (situacao === 'concessao-proposta') await concederPreparoDaRotina(casa, { estado: 'proposta' })
    if (situacao === 'concessao-de-outra-maquina') await concederPreparoDaRotina(casa, { maquina: 'outra-maquina-de-teste' })
    const git = repositoryFixture()
    const gateCalls = { count: 0 }
    const installCalls = { count: 0 }
    const pkgBefore = await readFile(join(root, 'package.json'), 'utf8')
    try {
      const result = await prepararReleaseAutonomaPersonalidade({
        casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
        runGates: gatesFixture(gateCalls), installAndReadback: installFixture(installCalls),
        at: '2026-08-29T12:05:00.000Z'
      })
      assert.equal(result.result, 'awaiting-authority', situacao)
      assert.equal(result.classe, 'B1', situacao)
      assert.equal(result.workingTree, 'untouched', situacao)
      assert.equal(result.authorityDecision, situacao === 'concessao-de-outra-maquina' ? 'fora-do-escopo' : 'sem-concessao-registrada', situacao)
      assert.deepEqual(result.authority.consultations.map((item) => [item.momento, item.resultado]), [['despacho', 'negar']], situacao)
      assert.equal(gateCalls.count, 0, situacao)
      assert.equal(git.calls.commit + git.calls.push + installCalls.count, 0, situacao)
      assert.equal(await readFile(join(root, 'package.json'), 'utf8'), pkgBefore, situacao)
      await assert.rejects(readFile(caminhoDoEstadoReleaseAutonoma(casa)), (error) => error.code === 'ENOENT')
    } finally {
      await cleanup(root, casa)
    }
  }
})

test('revogada entre o despacho e o efeito: a concessao da rotina caida antes do preparo nao escreve nada', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const pkgBefore = await readFile(join(root, 'package.json'), 'utf8')
  try {
    const result = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint),
      repository: {
        ...git.adapter,
        async status(...args) {
          // Entre o despacho e o efeito (a leitura do status vem depois do despacho e antes do
          // preparo), o dono revoga a concessão da rotina.
          await revogarAutoridade(casa, {
            alvo: { tipo: 'concessao', id: 'concessao-rotina-teste', geracao: 1 },
            canal: 'sessao-pc-do-dono',
            motivo: 'dono-revogou-no-teste'
          })
          return git.adapter.status(...args)
        }
      },
      runGates: gatesFixture(gateCalls), installAndReadback: installFixture({ count: 0 })
    })
    assert.equal(result.result, 'awaiting-authority')
    assert.equal(result.authorityDecision, 'concessao-revogada')
    assert.deepEqual(result.authority.consultations.map((item) => [item.momento, item.resultado]), [
      ['despacho', 'permitir'], ['antes-do-efeito', 'negar']
    ])
    assert.equal(gateCalls.count, 0)
    assert.equal(git.calls.commit, 0)
    assert.equal(await readFile(join(root, 'package.json'), 'utf8'), pkgBefore)
  } finally {
    await cleanup(root, casa)
  }
})

test('revogada entre o despacho e o commit: C volta a preparado, sem commit, push nem instalacao', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const installCalls = { count: 0 }
  const pkgBefore = await readFile(join(root, 'package.json'), 'utf8')
  try {
    const publicacao = await classeC(casa, evaluatedPayloadFingerprint)
    const result = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      // Os gates rodam depois do despacho e antes do commit: o dono revoga nesse intervalo.
      runGates: async (...args) => {
        await revogarComando(casa, publicacao)
        return gatesFixture({ count: 0 })(...args)
      },
      installAndReadback: installFixture(installCalls),
      publicacao
    })
    assert.equal(result.result, 'prepared-awaiting-owner')
    assert.equal(result.publicationDecision, 'avaliador-concessao-revogada')
    assert.equal(result.authority.state, 'preparado')
    assert.equal(git.calls.commit, 0)
    assert.equal(git.calls.push, 0)
    assert.equal(installCalls.count, 0)
    assert.equal(await readFile(join(root, 'package.json'), 'utf8'), pkgBefore)
    const despacho = result.authority.consultations[0]
    assert.deepEqual([despacho.momento, despacho.resultado, despacho.motivo], ['despacho', 'permitir', 'dono-direto-verificado'])
    assert.ok(result.authority.consultations.some((item) =>
      item.momento === 'antes-do-efeito' && item.resultado === 'negar' && item.motivo === 'concessao-revogada'))
  } finally {
    await cleanup(root, casa)
  }
})

test('revogada com o commit em curso: incerta, com a leitura de volta no ramo local, e nada sai', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const installCalls = { count: 0 }
  try {
    const publicacao = await classeC(casa, evaluatedPayloadFingerprint)
    const commitOriginal = git.adapter.commit
    git.adapter.commit = async (...args) => {
      const feito = await commitOriginal(...args)
      await revogarComando(casa, publicacao)
      return feito
    }
    const result = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      runGates: gatesFixture({ count: 0 }), installAndReadback: installFixture(installCalls), publicacao
    })
    assert.equal(result.result, 'authority-revoked-in-flight')
    assert.equal(result.stage, 'committed')
    assert.deepEqual(result.readback, { destination: 'local-branch', commitSha: COMMIT })
    assert.equal(result.authority.state, 'incerta')
    assert.equal(git.calls.commit, 1)
    assert.equal(git.calls.push, 0)
    assert.equal(installCalls.count, 0)
  } finally {
    await cleanup(root, casa)
  }
})

test('revogada com o push em curso: incerta, com a leitura de volta no ref remoto, e nada instala', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const installCalls = { count: 0 }
  try {
    const publicacao = await classeC(casa, evaluatedPayloadFingerprint)
    const pushOriginal = git.adapter.push
    git.adapter.push = async (...args) => {
      const pushed = await pushOriginal(...args)
      await revogarComando(casa, publicacao)
      return pushed
    }
    const comuns = {
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      runGates: gatesFixture({ count: 0 }), installAndReadback: installFixture(installCalls), publicacao
    }
    const result = await prepararReleaseAutonomaPersonalidade(comuns)
    assert.equal(result.result, 'authority-revoked-in-flight')
    assert.equal(result.stage, 'pushed')
    assert.equal(result.publication, 'remote-commit-verified')
    assert.deepEqual(result.readback, { destination: 'remote-ref', remoteCommitSha: COMMIT, remoteRefFingerprint: REMOTE_REF })
    assert.equal(result.publicationDecision, 'avaliador-concessao-revogada')
    assert.equal(result.authority.state, 'incerta')
    assert.deepEqual(result.authority.consultations.at(-1), {
      ...result.authority.consultations.at(-1), momento: 'recibo', resultado: 'negar', motivo: 'concessao-revogada'
    })
    assert.equal(git.calls.push, 1)
    assert.equal(installCalls.count, 0)
    const gravada = Object.values(JSON.parse(await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8')).releases)[0]
    assert.equal(gravada.stage, 'pushed')
    assert.equal(gravada.authority.state, 'incerta')

    // A próxima rodada com o mesmo pedido revogado não instala: espera o dono.
    const depois = await prepararReleaseAutonomaPersonalidade(comuns)
    assert.equal(depois.result, 'awaiting-owner-authorization')
    assert.equal(depois.publicationDecision, 'avaliador-concessao-revogada')
    assert.equal(installCalls.count, 0)
    assert.equal(git.calls.push, 1)
  } finally {
    await cleanup(root, casa)
  }
})

test('revogada com a instalacao em curso: incerta, com a leitura de volta na raiz instalada', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const installCalls = { count: 0 }
  try {
    const publicacao = await classeC(casa, evaluatedPayloadFingerprint)
    const instalar = installFixture(installCalls)
    const result = await prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      runGates: gatesFixture({ count: 0 }),
      installAndReadback: async (...args) => {
        const lido = await instalar(...args)
        await revogarComando(casa, publicacao)
        return lido
      },
      publicacao
    })
    assert.equal(result.result, 'authority-revoked-in-flight')
    assert.equal(result.stage, 'installed-verified')
    assert.equal(result.readback.destination, 'installed-root')
    assert.equal(result.readback.installedReadback.fingerprint, result.releaseFingerprint)
    assert.equal(result.readback.installedReadback.version, '0.21.3')
    assert.equal(result.installedReadback, true)
    assert.equal(result.loadedReadback, false)
    assert.equal(result.authority.state, 'incerta')
    assert.equal(installCalls.count, 1)
    const gravada = Object.values(JSON.parse(await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8')).releases)[0]
    assert.equal(gravada.stage, 'installed-verified')
    assert.equal(gravada.authority.state, 'incerta')
    assert.doesNotMatch(JSON.stringify(gravada.authority), /SEGREDO|personality-auto-release-test/)
  } finally {
    await cleanup(root, casa)
  }
})

// EN4.1 · manifesto aplicado dentro da trava da release (r35; V21). O conferente nasce na conferência
// inicial do hook; a release confere de novo, com a trava na mão, antes de cada efeito.
async function instalacaoFixture() {
  const base = await mkdtemp(join(tmpdir(), 'omni-en41-instalacao-'))
  const instalar = async (versao, sha) => {
    await mkdir(join(base, 'versoes'), { recursive: true })
    await writeFile(join(base, 'versoes', 'atual.json'), JSON.stringify({ sha, versao }), 'utf8')
  }
  return { base, instalar, env: { OMNI_INSTALACAO: base } }
}

test('EN4.1 V21: release no contexto de um hook em raiz antiga recusa dentro da trava antes de preparar', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const git = repositoryFixture()
  const gateCalls = { count: 0 }
  const installCalls = { count: 0 }
  const pkgBefore = await readFile(join(root, 'package.json'), 'utf8')
  try {
    const { carregado } = compatibilidadeNaPropriaRaiz(SOURCE_PLUGIN_ROOT)
    const sha = 'b'.repeat(40)
    const atual = { versao: '99.0.0', sha, manifesto: manifestoDaRaiz({ versao: '99.0.0', sha, bancos: carregado.esquema.bancos }) }
    const conferente = criarConferente({ carregado, atual }, { env: {} })
    const publicacao = await classeC(casa, evaluatedPayloadFingerprint)
    const result = await comConferenciaNaTrava(conferente, 'varredura.personality-eval', () => prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      runGates: gatesFixture(gateCalls), installAndReadback: installFixture(installCalls), publicacao
    }))
    assert.equal(result.result, 'recusado-pela-compatibilidade')
    assert.deepEqual([result.compatibilidade.momento, result.compatibilidade.decisao, result.compatibilidade.motivo],
      ['antes-do-preparo', 'recusar', 'raiz-divergente'])
    assert.deepEqual([git.calls.status, git.calls.commit, git.calls.push, gateCalls.count, installCalls.count], [0, 0, 0, 0, 0])
    assert.equal(await readFile(join(root, 'package.json'), 'utf8'), pkgBefore)
    assert.equal(existsSync(caminhoDoEstadoReleaseAutonoma(casa)), false, 'nenhum estado de release gravado')
  } finally {
    await cleanup(root, casa)
  }
})

test('EN4.1: troca de raiz entre a conferência e o commit é pega dentro da trava; a árvore volta e nada é gravado', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const { base, instalar, env } = await instalacaoFixture()
  const git = repositoryFixture()
  const installCalls = { count: 0 }
  const pkgBefore = await readFile(join(root, 'package.json'), 'utf8')
  try {
    await instalar('0.45.1', 'c'.repeat(40))
    const conferente = criarConferente(compatibilidadeNaPropriaRaiz(SOURCE_PLUGIN_ROOT), { env })
    const publicacao = await classeC(casa, evaluatedPayloadFingerprint)
    const result = await comConferenciaNaTrava(conferente, 'varredura.personality-eval', () => prepararReleaseAutonomaPersonalidade({
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      // Os gates rodam com a trava da release na mão; outra sessão instala a raiz nova nesse intervalo.
      runGates: async (...args) => {
        await instalar('99.0.0', 'b'.repeat(40))
        return gatesFixture({ count: 0 })(...args)
      },
      installAndReadback: installFixture(installCalls),
      publicacao
    }))
    assert.equal(result.result, 'recusado-pela-compatibilidade')
    assert.deepEqual([result.compatibilidade.momento, result.compatibilidade.motivo], ['antes-do-commit', 'raiz-trocada'])
    assert.equal(result.workingTree, 'restored')
    assert.deepEqual([git.calls.commit, git.calls.push, installCalls.count], [0, 0, 0])
    assert.equal(await readFile(join(root, 'package.json'), 'utf8'), pkgBefore, 'a árvore volta ao que era')
    assert.equal(existsSync(caminhoDoEstadoReleaseAutonoma(casa)), false, 'nenhum estado de release gravado')
  } finally {
    await cleanup(root, casa, base)
  }
})

test('EN4.1: troca de raiz entre o commit e o push: nada sai, a transação fica committed para a raiz certa retomar', async () => {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture()
  const { base, instalar, env } = await instalacaoFixture()
  const git = repositoryFixture()
  const installCalls = { count: 0 }
  try {
    await instalar('0.45.1', 'c'.repeat(40))
    const conferente = criarConferente(compatibilidadeNaPropriaRaiz(SOURCE_PLUGIN_ROOT), { env })
    const publicacao = await classeC(casa, evaluatedPayloadFingerprint)
    const commitOriginal = git.adapter.commit
    git.adapter.commit = async (...args) => {
      const feito = await commitOriginal(...args)
      await instalar('99.0.0', 'b'.repeat(40))
      return feito
    }
    const pedido = {
      casa, sourceRepository: root, run: passedRun(evaluatedPayloadFingerprint), repository: git.adapter,
      runGates: gatesFixture({ count: 0 }), installAndReadback: installFixture(installCalls), publicacao
    }
    const result = await comConferenciaNaTrava(conferente, 'varredura.personality-eval', () => prepararReleaseAutonomaPersonalidade(pedido))
    assert.equal(result.result, 'recusado-pela-compatibilidade')
    assert.deepEqual([result.compatibilidade.momento, result.compatibilidade.motivo], ['antes-do-push', 'raiz-trocada'])
    assert.equal(result.stage, 'committed')
    assert.deepEqual([git.calls.commit, git.calls.push, installCalls.count], [1, 0, 0])
    const gravada = Object.values(JSON.parse(await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8')).releases)[0]
    assert.equal(gravada.stage, 'committed')
    // A sessão na raiz certa (sem conferente divergente) retoma do commit, sem novo commit.
    const retomada = await prepararReleaseAutonomaPersonalidade(pedido)
    assert.equal(retomada.result, 'published-loaded-verified')
    assert.deepEqual([git.calls.commit, git.calls.push, installCalls.count], [1, 1, 1])
  } finally {
    await cleanup(root, casa, base)
  }
})

// DOD-RL06: o contrato manda rodar check, test e release-gate antes do commit (gatesBeforeCommit) e a
// release autônoma rodava só check e test; ninguém lia o campo. Os gates padrão agora são os do contrato,
// na ordem dele, lidos da raiz que vai ser publicada; nome desconhecido ou contrato ilegível reprova sem
// rodar nada. O executor do gate é dublê: nenhum npm roda aqui.
test('gates padrao antes do commit sao os do contrato gatesBeforeCommit, na ordem, e nome desconhecido reprova sem rodar', async () => {
  const { gatesPadrao } = releaseAutonomaModulo
  assert.equal(typeof gatesPadrao, 'function', 'DOD-RL06: a release autonoma nao expõe os gates do contrato')
  const chamadas = []
  const executar = (falha = null) => (executable, args, root) => {
    chamadas.push(args.join(' '))
    const ok = args.join(' ') !== falha
    return { ok, command: [executable, ...args].join(' '), outputFingerprint: 'f'.repeat(64), ...(ok ? {} : { error: 'vermelho' }) }
  }
  const raizReal = dirname(dirname(fileURLToPath(import.meta.url)))
  const contrato = JSON.parse(await readFile(join(raizReal, 'contratos', 'eval', 'execucao-automatica.json'), 'utf8'))
  assert.deepEqual(contrato.promotion.releaseFlow.gatesBeforeCommit, ['npm-run-check', 'npm-test', 'release-gate'])
  const real = await gatesPadrao(raizReal, { executar: executar() })
  assert.deepEqual(chamadas, ['run check', 'test', 'run release:gate'])
  assert.equal(real.ok, true)
  assert.equal(real.checks.length, 3)
  // O script que o nome release-gate aponta existe no package.json da raiz.
  const pacote = JSON.parse(await readFile(join(raizReal, 'package.json'), 'utf8'))
  assert.equal(pacote.scripts['release:gate'], 'node runtime/release-gate.mjs')

  // O release-gate vermelho reprova a release, como os outros.
  chamadas.length = 0
  assert.equal((await gatesPadrao(raizReal, { executar: executar('run release:gate') })).ok, false)
  assert.deepEqual(chamadas, ['run check', 'test', 'run release:gate'])

  const raiz = await mkdtemp(join(tmpdir(), 'omni-rl06-'))
  try {
    // Contrato com a ordem trocada: roda na ordem dele.
    await mkdir(join(raiz, 'contratos', 'eval'), { recursive: true })
    const gravar = (gates) => writeFile(join(raiz, 'contratos', 'eval', 'execucao-automatica.json'),
      JSON.stringify({ promotion: { releaseFlow: { gatesBeforeCommit: gates } } }))
    await gravar(['release-gate', 'npm-test'])
    chamadas.length = 0
    assert.equal((await gatesPadrao(raiz, { executar: executar() })).ok, true)
    assert.deepEqual(chamadas, ['run release:gate', 'test'])
    // Nome sem comando conhecido, lista vazia ou contrato ausente: reprova e nada roda.
    for (const gates of [['npm-run-check', 'gate-inventado'], []]) {
      await gravar(gates)
      chamadas.length = 0
      const recusa = await gatesPadrao(raiz, { executar: executar() })
      assert.equal(recusa.ok, false, JSON.stringify(gates))
      assert.deepEqual(chamadas, [], JSON.stringify(gates))
    }
    await rm(join(raiz, 'contratos'), { recursive: true, force: true })
    assert.equal((await gatesPadrao(raiz, { executar: executar() })).ok, false)
    assert.deepEqual(chamadas, [])
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})
