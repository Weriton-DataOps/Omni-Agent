// EN4.1 · Manifesto aplicado (r35; AC24, P1-1, Q17, V21). O EN1.7 consulta o manifesto no início do
// hook; aqui a conferência se repete dentro da trava de cada efeito (etapa, migração, confirmação da
// release na volta) e o aviso Q17 sai uma vez por sessão, separado do bloqueio V21.
// Fixture com duas raízes: a carregada é a deste repositório (raiz N); a instalada mora numa instalação
// temporária (versoes/atual.json + versoes/<sha>/). Nada toca a casa real: tudo em pastas temporárias.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { arquivoDoBanco, comBanco, comBancoDaCasa, migrarBancosDaCasa } from '../runtime/casa/banco.mjs'
import { BANCOS } from '../runtime/casa/esquemas.mjs'
import { criarConferente, lerCompatibilidade, manifestoDestaRaiz } from '../runtime/compatibilidade-raiz.mjs'
import { comConferenciaNaTrava } from '../runtime/conferencia-raiz.mjs'
import { manifestoDaRaiz } from '../runtime/fundacao/compatibilidade.mjs'
import { tratarHookReleaseLoaded } from '../runtime/hook-release-loaded.mjs'
import { tratarHookVarredura } from '../runtime/hook-varredura.mjs'
import { caminhoDoEstadoReleaseAutonoma, confirmarReleasesCarregadas } from '../runtime/release-autonoma.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))
const CARREGADO = manifestoDestaRaiz(RAIZ_REPO)
const VERSAO_N = CARREGADO.raiz.versao
const SHA_N1 = 'b'.repeat(40)
const SHA_N = 'c'.repeat(40)
const AVISO_Q17 = /e a instalada é/
const NAO_SEGURAS = ['system-audit', 'personality-eval', 'operational-release', 'durable-missions', 'operational-learning']

function versaoSeguinte(versao) {
  const [maior, menor] = versao.split('.').map(Number)
  return `${maior}.${menor + 1}.0`
}

async function criarInstalacao(base, { versao, sha, manifesto }) {
  const raiz = join(base, 'versoes', sha)
  await mkdir(join(raiz, 'runtime'), { recursive: true })
  await writeFile(join(raiz, 'package.json'), JSON.stringify({ name: 'omni-fixture', version: versao }), 'utf8')
  await writeFile(
    join(raiz, 'runtime', 'compatibilidade-raiz.mjs'),
    `export function manifestoDestaRaiz() { return ${JSON.stringify(manifesto)} }\n`,
    'utf8'
  )
  await writeFile(
    join(base, 'versoes', 'atual.json'),
    `\uFEFF${JSON.stringify({ sha, versao, anterior: null, instalada_em: '2026-12-25T00:00:00.000Z' })}`,
    'utf8'
  )
}

// Raiz N+1 instalada com outro esquema: é a "instalação nova" que chega no meio da operação.
async function instalacaoNovaComOutroEsquema(base) {
  const versao = versaoSeguinte(VERSAO_N)
  const bancos = { ...CARREGADO.esquema.bancos, actions: CARREGADO.esquema.bancos.actions + 1 }
  await criarInstalacao(base, { versao, sha: SHA_N1, manifesto: manifestoDaRaiz({ versao, sha: SHA_N1, bancos }) })
}

async function instalacaoNaMesmaRaiz(base) {
  await criarInstalacao(base, {
    versao: VERSAO_N,
    sha: SHA_N,
    manifesto: manifestoDaRaiz({ versao: VERSAO_N, sha: SHA_N, bancos: CARREGADO.esquema.bancos })
  })
}

function etapas(rodadas, { dailyScan = null } = {}) {
  const etapa = (id) => async () => {
    rodadas.push(id)
    if (id === 'daily-scan' && dailyScan) await dailyScan()
    return { ok: true }
  }
  return {
    withMaintenanceLock: (_casa, operacao) => operacao(),
    varrerAtividadesDoDia: etapa('daily-scan'),
    auditarSaudeSistema: etapa('system-audit'),
    processarFilaEvalPersonalidade: etapa('personality-eval'),
    processarReleasePendenteMelhoria: etapa('operational-release'),
    sincronizarMissoesDuraveis: etapa('durable-missions'),
    sincronizarAprendizadoOperacional: etapa('operational-learning'),
    registrarTelemetriaAutocorrecao: async () => undefined
  }
}

async function comPastas(trabalho) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en41-'))
  const casa = join(raiz, 'casa')
  const base = join(raiz, 'instalacao')
  await mkdir(casa, { recursive: true })
  await mkdir(join(base, 'versoes'), { recursive: true })
  try {
    return await trabalho({ casa, base, banco: join(raiz, 'banco') })
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
}

const verify = async () => ({ releaseVersion: VERSAO_N, fingerprint: 'a'.repeat(64), status: 'verified' })

test('Q17: na mesma sessão o aviso de divergência sai uma vez só e nunca bloqueia a operação segura', async () => {
  await comPastas(async ({ casa, base }) => {
    await instalacaoNovaComOutroEsquema(base)
    const env = { OMNI_INSTALACAO: base }
    const rodadas = []
    let confirmacoes = 0
    const varredura = { casaDoOmni: () => casa, ...etapas(rodadas) }
    const release = {
      casaDoOmni: () => casa,
      pluginRoot: RAIZ_REPO,
      observationDeps: { verify },
      confirmarReleasesCarregadas: async () => {
        confirmacoes += 1
        return { result: 'no-loaded-release-match', confirmed: 0, rejected: 0, loadedRootFingerprint: 'a'.repeat(64) }
      }
    }
    const partida = { hook_event_name: 'SessionStart', session_id: 'sessao-q17' }
    const parada = { hook_event_name: 'Stop', session_id: 'sessao-q17' }
    const saidas = [
      await tratarHookReleaseLoaded(partida, env, release),
      await tratarHookVarredura(partida, env, varredura),
      await tratarHookVarredura(parada, env, varredura),
      await tratarHookVarredura(parada, env, varredura)
    ]
    assert.equal(saidas.filter((s) => AVISO_Q17.test(s.systemMessage ?? '')).length, 1, 'avisos Q17 por sessão = 1')
    assert.deepEqual(rodadas, ['daily-scan', 'daily-scan', 'daily-scan'], 'a etapa segura roda em todas as chamadas')
    assert.equal(confirmacoes, 0, 'V21 segue bloqueando a confirmação de release')
    // A varredura do SessionStart ainda conta o que ela mesma não executou (V21), sem repetir o Q17.
    assert.match(saidas[1].systemMessage, /varredura\.personality-eval/)
    assert.doesNotMatch(saidas[1].systemMessage, AVISO_Q17)
    // Nas paradas seguintes nada é novo: sem aviso, mas o bloqueio continua e fica no bloco estruturado.
    for (const saida of saidas.slice(2)) {
      assert.equal(saida.systemMessage, undefined)
      assert.equal(saida.compatibilidade?.aviso?.q17, 'ja-emitido-na-sessao')
      assert.deepEqual(saida.compatibilidade.recusadas.map((r) => r.operacao), [
        ...NAO_SEGURAS.map((id) => `varredura.${id}`), 'casa.migrar-banco-ao-abrir'
      ])
    }
    const outra = await tratarHookVarredura({ hook_event_name: 'Stop', session_id: 'sessao-outra' }, env, varredura)
    assert.match(outra.systemMessage, AVISO_Q17, 'outra sessão recebe o próprio aviso')
  })
})

test('V21: hook numa raiz antiga não migra banco, mesmo aberto fora da varredura', async () => {
  await comPastas(async ({ casa, base, banco }) => {
    await instalacaoNovaComOutroEsquema(base)
    const env = { OMNI_INSTALACAO: base, OMNI_CASA_BANCO: banco }
    const conferente = criarConferente(await lerCompatibilidade(env), { env })
    // A etapa é segura, mas abrir banco novo aplicaria migração: a migração é incompatível.
    assert.throws(
      () => comConferenciaNaTrava(conferente, 'varredura.daily-scan', () => comBancoDaCasa(casa, 'omni', () => 1, env)),
      (erro) => erro.code === 'OMNI_COMPATIBILIDADE_RECUSADA'
    )
    assert.equal(existsSync(join(banco, 'omni.db')), false, 'nenhum arquivo de banco criado')
    assert.deepEqual(conferente.recusas.map((r) => [r.operacao, r.motivo]), [['casa.migrar-banco-ao-abrir', 'raiz-divergente']])
  })
})

test('troca de raiz entre a conferência inicial e a etapa: pega dentro da trava, nada incompatível roda', async () => {
  await comPastas(async ({ casa, base, banco }) => {
    await instalacaoNaMesmaRaiz(base)
    const env = { OMNI_INSTALACAO: base, OMNI_CASA_BANCO: banco }
    const rodadas = []
    // A primeira etapa roda na raiz certa; durante ela, outra sessão instala a N+1 e a etapa ainda tenta
    // abrir um banco novo (migração).
    const dailyScan = async () => {
      await instalacaoNovaComOutroEsquema(base)
      comBancoDaCasa(casa, 'omni', () => 1, env)
    }
    const saida = await tratarHookVarredura(
      { hook_event_name: 'Stop', session_id: 'sessao-troca' },
      env,
      { casaDoOmni: () => casa, ...etapas(rodadas, { dailyScan }) }
    )
    assert.deepEqual(rodadas, ['daily-scan'], 'nenhuma etapa incompatível ou que exige reinício roda depois da troca')
    assert.equal(saida.stages[0].status, 'rejected', 'a migração dentro da etapa segura é recusada')
    assert.equal(existsSync(join(banco, 'omni.db')), false)
    assert.deepEqual(saida.compatibilidade.recusadasNaTrava.map((r) => [r.operacao, r.momento]), [
      ['casa.migrar-banco-ao-abrir', 'antes-da-migracao'],
      ...NAO_SEGURAS.map((id) => [`varredura.${id}`, 'antes-da-etapa'])
    ])
    assert.ok(saida.compatibilidade.recusadasNaTrava.every((r) => r.motivo === 'raiz-trocada'))
    assert.match(saida.systemMessage, /mudou durante a operação/)
    assert.match(saida.systemMessage, /nada foi reiniciado/)
  })
})

test('troca de raiz com a migração já dentro da trava do banco: a migração pendente não roda', async () => {
  await comPastas(async ({ casa, base, banco }) => {
    await instalacaoNaMesmaRaiz(base)
    const env = { OMNI_INSTALACAO: base, OMNI_CASA_BANCO: banco }
    const arquivo = arquivoDoBanco(casa, 'omni', env)
    const contar = (db) => db.prepare('SELECT COUNT(*) AS n FROM _migracoes').get().n
    // Banco existente com só a primeira migração. EN4.4: abrir não migra (abre só para leitura); a
    // migração explícita confere de novo dentro da transação e é recusada ali.
    assert.equal(comBanco(arquivo, BANCOS.omni.migracoes.slice(0, 1), contar, env), 1)
    const conferente = criarConferente(await lerCompatibilidade(env), { env })
    await instalacaoNovaComOutroEsquema(base)
    assert.equal(
      comConferenciaNaTrava(conferente, 'varredura.daily-scan', () => comBancoDaCasa(casa, 'omni', contar, env)),
      1,
      'a abertura lê sem migrar'
    )
    assert.throws(
      () => comConferenciaNaTrava(conferente, 'varredura.daily-scan', () => migrarBancosDaCasa({ pastaBanco: banco, bancos: { omni: BANCOS.omni }, env, backup: false })),
      (erro) => erro.code === 'OMNI_COMPATIBILIDADE_RECUSADA'
    )
    assert.equal(comBanco(arquivo, [], contar, env), 1, 'nenhuma migração nova aplicada')
    assert.deepEqual(conferente.recusas.map((r) => [r.momento, r.motivo]), [['antes-da-migracao', 'raiz-trocada']])
  })
})

test('na volta: troca de raiz entre a leitura e a confirmação da release carregada é pega dentro da trava do estado', async () => {
  await comPastas(async ({ casa, base }) => {
    await instalacaoNaMesmaRaiz(base)
    const env = { OMNI_INSTALACAO: base }
    const raizCarregada = await realpath(RAIZ_REPO)
    const fingerprint = 'e'.repeat(64)
    const chave = '9'.repeat(64)
    const estado = caminhoDoEstadoReleaseAutonoma(casa)
    await mkdir(join(casa, 'runtime'), { recursive: true })
    await writeFile(estado, `${JSON.stringify({
      schemaVersion: 1,
      contract: 'omni-autonomous-release-state-v1',
      releases: {
        [chave]: {
          stage: 'awaiting-reload',
          runFingerprint: chave,
          repositoryFingerprint: '8'.repeat(64),
          version: '1.2.3',
          releaseFingerprint: fingerprint,
          evidenceFingerprint: null,
          gatesFingerprint: null,
          commitSha: 'a'.repeat(40),
          branchFingerprint: 'd'.repeat(64),
          remoteCommitSha: 'a'.repeat(40),
          installedReadback: { root: raizCarregada, version: '1.2.3', fingerprint, verificationFingerprint: '6'.repeat(64), verifiedAt: '2032-01-01T00:00:00.000Z' },
          loadedReadback: null,
          attempts: { prepare: 1, push: 1, install: 1 },
          lastFailure: null,
          updatedAt: '2032-01-01T00:00:00.000Z'
        }
      }
    }, null, 2)}\n`, 'utf8')
    let operacionais = 0
    const saida = await tratarHookReleaseLoaded({ hook_event_name: 'SessionStart', session_id: 'sessao-volta' }, env, {
      casaDoOmni: () => casa,
      pluginRoot: RAIZ_REPO,
      observationDeps: { verify },
      confirmarReleasesCarregadas: (entrada) => confirmarReleasesCarregadas({
        ...entrada,
        // A leitura de volta acontece fora da trava do estado; a instalação nova chega nesse intervalo.
        confirmLoaded: async () => {
          await instalacaoNovaComOutroEsquema(base)
          return { verified: true, root: raizCarregada, version: '1.2.3', fingerprint, verificationFingerprint: '7'.repeat(64), verifiedAt: '2032-01-01T00:01:00.000Z' }
        },
        recordOperationalLoaded: async () => { operacionais += 1 }
      })
    })
    assert.equal(saida.handshake, 'recusado-pela-compatibilidade')
    assert.equal(saida.confirmed, 0)
    assert.equal(operacionais, 0)
    assert.equal(JSON.parse(await readFile(estado, 'utf8')).releases[chave].stage, 'awaiting-reload', 'estado da release intocado')
    assert.deepEqual(saida.compatibilidade.recusadasNaTrava.map((r) => [r.operacao, r.momento, r.motivo]), [
      ['release-loaded.confirmar-releases', 'antes-de-confirmar-carregada', 'raiz-trocada']
    ])
  })
})
