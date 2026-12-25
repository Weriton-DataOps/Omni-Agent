// EN1.7 · AC11 — o hook consulta o manifesto de compatibilidade antes de eval, release e migração.
// Fixture com duas raízes: a carregada é a deste repositório (raiz N); a instalada mora numa
// instalação temporária (versoes/atual.json + versoes/<sha>/) com outra versão e outro manifesto.
// Nada toca a casa real: casa, banco e instalação são pastas temporárias.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import {
  OPERACAO_MIGRACAO,
  consultarManifesto,
  lerCompatibilidade,
  manifestoDestaRaiz
} from '../runtime/compatibilidade-raiz.mjs'
import { manifestoDaRaiz } from '../runtime/fundacao/compatibilidade.mjs'
import { tratarHookReleaseLoaded } from '../runtime/hook-release-loaded.mjs'
import { tratarHookVarredura } from '../runtime/hook-varredura.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))
const CARREGADO = manifestoDestaRaiz(RAIZ_REPO)
const VERSAO_N = CARREGADO.raiz.versao
const SHA_N1 = 'b'.repeat(40)
const SHA_N = 'c'.repeat(40)
const ORDEM = ['daily-scan', 'system-audit', 'personality-eval', 'operational-release', 'durable-missions', 'operational-learning']

function versaoSeguinte(versao) {
  const [maior, menor] = versao.split('.').map(Number)
  return `${maior}.${menor + 1}.0`
}

// Instalação sintética: atual.json só com sha e versão (como o omni-instalar.ps1 grava) e a raiz
// versoes/<sha>/ com o módulo que calcula o próprio manifesto. Sem `manifesto`, a raiz é anterior
// ao EN1.7 (não tem o módulo).
async function criarInstalacao(base, { versao, sha, manifesto }) {
  const raiz = join(base, 'versoes', sha)
  await mkdir(join(raiz, 'runtime'), { recursive: true })
  await writeFile(join(raiz, 'package.json'), JSON.stringify({ name: 'omni-fixture', version: versao }), 'utf8')
  if (manifesto) {
    await writeFile(
      join(raiz, 'runtime', 'compatibilidade-raiz.mjs'),
      `export function manifestoDestaRaiz() { return ${JSON.stringify(manifesto)} }\n`,
      'utf8'
    )
  }
  await writeFile(
    join(base, 'versoes', 'atual.json'),
    `\uFEFF${JSON.stringify({ sha, versao, anterior: null, instalada_em: '2026-12-24T00:00:00.000Z' })}`,
    'utf8'
  )
}

// Raiz N+1 instalada com um banco a mais na versão (esquema diferente do carregado).
async function instalacaoNovaComOutroEsquema(base) {
  const versao = versaoSeguinte(VERSAO_N)
  const bancos = { ...CARREGADO.esquema.bancos, actions: CARREGADO.esquema.bancos.actions + 1 }
  await criarInstalacao(base, { versao, sha: SHA_N1, manifesto: manifestoDaRaiz({ versao, sha: SHA_N1, bancos }) })
}

// Raiz N instalada com o mesmo esquema: a raiz certa.
async function instalacaoNaMesmaRaiz(base) {
  await criarInstalacao(base, {
    versao: VERSAO_N,
    sha: SHA_N,
    manifesto: manifestoDaRaiz({ versao: VERSAO_N, sha: SHA_N, bancos: CARREGADO.esquema.bancos })
  })
}

function etapas(rodadas, { abrirBanco = null } = {}) {
  const etapa = (id) => async (...args) => {
    rodadas.push(id)
    if (id === 'daily-scan' && abrirBanco) abrirBanco()
    return { ok: true, args: args.length }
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
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en17-'))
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

test('raiz N com atual.json em N+1 e manifesto diferente: eval, release e migração não rodam; a segura roda e avisa', async () => {
  await comPastas(async ({ casa, base }) => {
    await instalacaoNovaComOutroEsquema(base)
    const rodadas = []
    const saida = await tratarHookVarredura(
      { hook_event_name: 'Stop', session_id: 'sessao-fixture' },
      { OMNI_INSTALACAO: base },
      { casaDoOmni: () => casa, ...etapas(rodadas) }
    )
    assert.deepEqual(rodadas, ['daily-scan'])
    assert.deepEqual(saida.stages.map((s) => s.stage), ['daily-scan'])
    assert.equal(saida.maintenance, 'completed')
    assert.equal(saida.compatibilidade.divergencia, 'esquema')
    assert.deepEqual(saida.compatibilidade.motivos, ['versao', 'banco:actions'])
    assert.equal(saida.compatibilidade.carregada, VERSAO_N)
    assert.equal(saida.compatibilidade.instalada, versaoSeguinte(VERSAO_N))
    assert.deepEqual(saida.compatibilidade.recusadas, [
      { operacao: 'varredura.system-audit', decisao: 'recusar-e-pedir-reinicio' },
      { operacao: 'varredura.personality-eval', decisao: 'recusar' },
      { operacao: 'varredura.operational-release', decisao: 'recusar' },
      { operacao: 'varredura.durable-missions', decisao: 'recusar-e-pedir-reinicio' },
      { operacao: 'varredura.operational-learning', decisao: 'recusar-e-pedir-reinicio' },
      { operacao: OPERACAO_MIGRACAO, decisao: 'recusar' }
    ])
    assert.deepEqual(saida.compatibilidade.executadasComAviso, ['varredura.daily-scan'])
    assert.match(saida.systemMessage, /Não executei: .*varredura\.personality-eval.*varredura\.operational-release.*casa\.migrar-banco-ao-abrir/)
    assert.match(saida.systemMessage, /nada foi reiniciado/)
  })
})

test('migração: sob divergência a etapa segura não cria banco novo; na raiz certa ele nasce no esquema atual', async () => {
  await comPastas(async ({ casa, base, banco }) => {
    const env = { OMNI_CASA_BANCO: banco }
    const abrir = () => comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT COUNT(*) AS n FROM _migracoes').get().n, env)
    await instalacaoNovaComOutroEsquema(base)
    const divergente = await tratarHookVarredura(
      { hook_event_name: 'SessionStart' },
      { OMNI_INSTALACAO: base },
      { casaDoOmni: () => casa, ...etapas([], { abrirBanco: abrir }) }
    )
    assert.equal(divergente.stages[0].status, 'rejected', 'a abertura com migração pendente é recusada só naquela operação')
    assert.equal(existsSync(join(banco, 'omni.db')), false, 'nenhum arquivo de banco criado sob divergência')

    await instalacaoNaMesmaRaiz(base)
    const certa = await tratarHookVarredura(
      { hook_event_name: 'SessionStart' },
      { OMNI_INSTALACAO: base },
      { casaDoOmni: () => casa, ...etapas([], { abrirBanco: abrir }) }
    )
    assert.equal(certa.stages[0].status, 'fulfilled')
    assert.ok(abrir() > 0, 'na raiz certa o banco novo nasce no esquema atual (criação inicial, EN4.4)')

    // Banco já migrado: sob divergência, a etapa segura abre e lê normalmente.
    await instalacaoNovaComOutroEsquema(base)
    const jaMigrado = await tratarHookVarredura(
      { hook_event_name: 'SessionStart' },
      { OMNI_INSTALACAO: base },
      { casaDoOmni: () => casa, ...etapas([], { abrirBanco: abrir }) }
    )
    assert.equal(jaMigrado.stages[0].status, 'fulfilled')
  })
})

test('raiz certa: as seis etapas rodam e a saída não ganha nada; consulta dentro do limite de 10 s', async () => {
  await comPastas(async ({ casa, base }) => {
    await instalacaoNaMesmaRaiz(base)
    const inicio = performance.now()
    const lida = await lerCompatibilidade({ OMNI_INSTALACAO: base })
    const duracao = performance.now() - inicio
    assert.ok(duracao < 10_000, `consulta levou ${duracao} ms`)
    assert.equal(consultarManifesto(lida, ['varredura.personality-eval']).decisoes['varredura.personality-eval'].divergencia, 'nenhuma')
    const rodadas = []
    const saida = await tratarHookVarredura(
      { hook_event_name: 'Stop' },
      { OMNI_INSTALACAO: base },
      { casaDoOmni: () => casa, ...etapas(rodadas) }
    )
    assert.deepEqual(rodadas, ORDEM)
    assert.deepEqual(Object.keys(saida).sort(), ['maintenance', 'stages', 'suppressOutput', 'telemetry'])
  })
})

test('instalada anterior ao EN1.7 (sem o módulo do manifesto): divergência indeterminada fecha o incompatível', async () => {
  await comPastas(async ({ casa, base }) => {
    await criarInstalacao(base, { versao: versaoSeguinte(VERSAO_N), sha: SHA_N1 })
    const rodadas = []
    const saida = await tratarHookVarredura(
      { hook_event_name: 'Stop' },
      { OMNI_INSTALACAO: base },
      { casaDoOmni: () => casa, ...etapas(rodadas) }
    )
    assert.deepEqual(rodadas, ['daily-scan'])
    assert.equal(saida.compatibilidade.divergencia, 'indeterminada')
    assert.deepEqual(saida.compatibilidade.motivos, ['versao', 'sem-manifesto-instalado'])
  })
})

test('sem atual.json legível ou sem pasta de instalação: indeterminada fecha, a segura roda e avisa', async () => {
  await comPastas(async ({ casa, base }) => {
    for (const env of [{}, { OMNI_INSTALACAO: base }]) {
      const rodadas = []
      const saida = await tratarHookVarredura({ hook_event_name: 'SessionStart' }, env, { casaDoOmni: () => casa, ...etapas(rodadas) })
      assert.deepEqual(rodadas, ['daily-scan'])
      assert.equal(saida.compatibilidade.divergencia, 'indeterminada')
      assert.deepEqual(saida.compatibilidade.motivos, ['atual-ilegivel'])
      assert.equal(saida.compatibilidade.instalada, 'desconhecida')
    }
  })
})

test('hook de release no SessionStart: raiz divergente não confirma release e avisa; raiz certa confirma', async () => {
  await comPastas(async ({ casa, base }) => {
    const verify = async () => ({ releaseVersion: VERSAO_N, fingerprint: 'a'.repeat(64), status: 'verified' })
    let confirmacoes = 0
    const deps = {
      casaDoOmni: () => casa,
      pluginRoot: RAIZ_REPO,
      observationDeps: { verify },
      confirmarReleasesCarregadas: async () => {
        confirmacoes += 1
        return { result: 'no-loaded-release-match', confirmed: 0, rejected: 0, loadedRootFingerprint: 'a'.repeat(64) }
      }
    }
    await instalacaoNovaComOutroEsquema(base)
    const input = { hook_event_name: 'SessionStart', session_id: 'sessao-fixture' }
    const divergente = await tratarHookReleaseLoaded(input, { OMNI_INSTALACAO: base }, deps)
    assert.equal(confirmacoes, 0)
    assert.equal(divergente.handshake, 'recusado-pela-compatibilidade')
    assert.equal(divergente.confirmed, 0)
    assert.equal(divergente.loadedPlugin.version, VERSAO_N, 'observar a raiz carregada (segura) roda')
    assert.deepEqual(divergente.compatibilidade.recusadas, [{ operacao: 'release-loaded.confirmar-releases', decisao: 'recusar' }])
    assert.match(divergente.systemMessage, /Não executei: release-loaded\.confirmar-releases/)

    await instalacaoNaMesmaRaiz(base)
    const certa = await tratarHookReleaseLoaded(input, { OMNI_INSTALACAO: base }, deps)
    assert.equal(confirmacoes, 1)
    assert.equal(certa.handshake, 'no-loaded-release-match')
    assert.equal(certa.systemMessage, undefined)
    assert.equal(certa.compatibilidade, undefined)
  })
})

test('replay pela linha de comando com as duas raízes: hook de release sai 0, avisa e não confirma', async () => {
  await comPastas(async ({ casa, base }) => {
    await instalacaoNovaComOutroEsquema(base)
    const env = { OMNI_HOME: casa, OMNI_INSTALACAO: base, OMNI_CASA_BANCO: join(casa, 'banco') }
    for (const chave of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP']) if (process.env[chave]) env[chave] = process.env[chave]
    const inicio = performance.now()
    const r = spawnSync(process.execPath, [join(RAIZ_REPO, 'runtime', 'hook-release-loaded.mjs')], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'sessao-replay' }),
      env,
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true
    })
    const duracao = performance.now() - inicio
    assert.equal(r.status, 0, r.stderr)
    assert.ok(duracao < 10_000, `hook levou ${duracao} ms`)
    const saida = JSON.parse(r.stdout.trim().split('\n').at(-1))
    assert.equal(saida.handshake, 'recusado-pela-compatibilidade')
    assert.equal(saida.compatibilidade.divergencia, 'esquema')
    assert.match(saida.systemMessage, /nada foi reiniciado/)
    assert.equal(existsSync(join(casa, 'runtime', 'loaded-sessions')), true, 'a observação segura rodou na casa temporária')
    assert.equal(JSON.parse(await readFile(join(base, 'versoes', 'atual.json'), 'utf8').then((t) => t.replace(/^\uFEFF/, ''))).sha, SHA_N1, 'atual.json intocado')
  })
})
