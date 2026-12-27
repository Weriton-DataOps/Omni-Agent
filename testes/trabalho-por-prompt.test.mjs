// EN1.6 (V30, RI.1 P1-6, 104 E6): fim do trabalho por prompt. Ler não grava, inclusive no hook;
// learned só é gravado na transição; release só roda com tentativa dentro do teto global e,
// acima dele, vai a estado terminal com motivo. Casa, banco e repositório são temporários.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm as removeFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  adaptarFimSubagenteClaude,
  adaptarInicioSubagenteClaude,
  contextoAutomacaoMelhoriasClaude
} from '../runtime/adaptador-claude-delegacao.mjs'
import { abrirTurnoAuditoria } from '../runtime/auditoria-autocorrecao.mjs'
import {
  ativarAprendizadosOperacionais,
  caminhoDaAutomacaoMelhorias,
  delegacoesAtivasDasMelhorias,
  lerAutomacaoMelhorias,
  materializarMelhoriaComBaselineConfigurada,
  processarReleasePendenteMelhoria,
  sincronizarAutomacaoMelhorias
} from '../runtime/automacao-melhorias.mjs'
import {
  caminhoDoCiclo,
  lerCicloOperacional,
  marcarMelhoriaOperacional,
  proporMelhoriaOperacional
} from '../runtime/ciclo-operacional.mjs'
import { configurarRepositorioCanonico, materializarMelhoriaConfigurada } from '../runtime/evolucao.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'

const rm = (path) => removeFixture(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
const contratoMelhorias = JSON.parse(await readFile(
  new URL('../contratos/operacao/automacao-melhorias.json', import.meta.url),
  'utf8'
))

function git(repo, args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

async function repositorioComRegras() {
  const repo = await mkdtemp(join(tmpdir(), 'omni-por-prompt-repo-'))
  await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(
    join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'),
    `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`,
    'utf8'
  )
  for (const args of [
    ['init'],
    ['config', 'user.email', 'omni-tests@example.invalid'],
    ['config', 'user.name', 'Omni Tests'],
    ['config', 'core.autocrlf', 'false'],
    ['add', '.'],
    ['commit', '-m', 'fixture baseline']
  ]) git(repo, args)
  return repo
}

async function propor(casa, statement, destination = 'procedure') {
  // EN5.11 r2: o projeto que o produtor real da correção do dono manda; sem ele, escopo ambíguo e nenhuma lição.
  const input = { category: 'owner-correction', destination, statement, provenance: { projectId: 'projeto-ficticio-por-prompt' } }
  await proporMelhoriaOperacional(casa, input)
  return (await proporMelhoriaOperacional(casa, input)).candidate
}

const lerBruto = (path) => readFile(path, 'utf8')

test('prompt sem memória nova: 0 jobs learned regravados e updatedAt igual, inclusive no hook (V30)', async () => {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-por-prompt-hook-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'omni-home'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  const casa = env.OMNI_HOME
  try {
    for (let n = 0; n < 3; n += 1) {
      await propor(casa, `Conferir a evidência da etapa ${n} e preservar os efeitos existentes antes de repetir.`)
    }
    const prompt = (texto) => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: 'sessao-por-prompt', prompt: texto }, env)

    await prompt('/omni:omni')
    // Primeiro prompt da sessão ativa: a transição (lição nova) grava os jobs learned.
    await prompt('Qual é a capital da Austrália?')
    const depoisDaTransicao = await lerBruto(caminhoDaAutomacaoMelhorias(casa))
    const jobs = JSON.parse(depoisDaTransicao).jobs
    assert.equal(jobs.length, 3)
    assert.ok(jobs.every((job) => typeof job.learningReceipt?.memoryId === 'string'))
    const licoes = (await lerMemoria(casa)).confirmed.map((item) => item.id).sort()
    assert.equal(licoes.length, 3)

    // Três prompts sem memória nova: nenhum job regravado, bytes e updatedAt iguais.
    for (const texto of ['Explique a fotossíntese em uma frase.', 'Quanto é sete vezes oito?', 'Diga bom dia.']) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 15))
      await prompt(texto)
      const agora = await lerBruto(caminhoDaAutomacaoMelhorias(casa))
      assert.deepEqual(
        JSON.parse(agora).jobs.map((job) => [job.id, job.updatedAt]),
        jobs.map((job) => [job.id, job.updatedAt]),
        'prompt sem memória nova não pode regravar job learned'
      )
      assert.equal(agora, depoisDaTransicao, 'o arquivo de jobs precisa ficar byte a byte igual')
    }
    // Nenhuma lição existente some: a leitura não depende da regravação.
    assert.deepEqual((await lerMemoria(casa)).confirmed.map((item) => item.id).sort(), licoes)
    assert.equal((await ativarAprendizadosOperacionais(casa)).memoryIds.length, 3)
    assert.equal(await lerBruto(caminhoDaAutomacaoMelhorias(casa)), depoisDaTransicao)
  } finally {
    await rm(raiz)
  }
})

test('ler não grava: leitura e sincronização sem mudança de entrada deixam jobs e ciclo intactos', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-por-prompt-ler-'))
  const repo = await repositorioComRegras()
  try {
    await configurarRepositorioCanonico(casa, repo)
    const candidata = await propor(casa, 'Retomar a correção reversível quando a causa concreta desaparecer.', 'operational-rule')
    const materializada = await materializarMelhoriaComBaselineConfigurada(casa, candidata.id, { at: '2031-02-01T00:00:00.000Z' })
    assert.equal(materializada.result, 'materialized-pending-release')
    await sincronizarAutomacaoMelhorias(casa, { at: '2031-02-01T00:01:00.000Z' })
    const jobsAntes = await lerBruto(caminhoDaAutomacaoMelhorias(casa))
    const cicloAntes = await lerBruto(caminhoDoCiclo(casa))

    await new Promise((resolveWait) => setTimeout(resolveWait, 15))
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'awaiting-release')
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.length, 1)
    await sincronizarAutomacaoMelhorias(casa, { at: '2031-02-01T05:00:00.000Z' })
    await sincronizarAutomacaoMelhorias(casa, { at: '2031-02-02T05:00:00.000Z' })

    assert.equal(await lerBruto(caminhoDaAutomacaoMelhorias(casa)), jobsAntes, 'ler e sincronizar sem mudança não regravam jobs')
    assert.equal(await lerBruto(caminhoDoCiclo(casa)), cicloAntes, 'ler o ciclo operacional não grava')
  } finally {
    await rm(casa)
    await rm(repo)
  }
})

test('release acima do teto global vai a terminal com motivo e mesma entrada não roda de novo', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-por-prompt-teto-'))
  const repo = await repositorioComRegras()
  const teto = contratoMelhorias.retry.maximumAttempts
  assert.ok(Number.isInteger(teto) && teto >= 1, 'o contrato precisa declarar o teto global de tentativas')
  assert.equal(contratoMelhorias.retry.neverTerminalForTransientFailure, false)
  try {
    await configurarRepositorioCanonico(casa, repo)
    const candidata = await propor(casa, 'Serializar a correção até o readback instalado antes da próxima.', 'operational-rule')
    const t0 = Date.parse('2031-03-01T00:00:00.000Z')
    const em = (horas) => new Date(t0 + horas * 3_600_000).toISOString()
    assert.equal((await materializarMelhoriaComBaselineConfigurada(casa, candidata.id, { at: em(0) })).result, 'materialized-pending-release')

    let rodadas = 0
    const releaseOperational = async () => {
      rodadas += 1
      return { result: 'release-transaction-failed' }
    }
    // Dentro da janela de espera, a mesma entrada não roda.
    const primeira = await processarReleasePendenteMelhoria(casa, { at: em(1), releaseOperational })
    assert.equal(primeira.result, 'release-transaction-failed')
    assert.equal((await processarReleasePendenteMelhoria(casa, { at: em(1.01), releaseOperational })).result, 'idle')
    assert.equal(rodadas, 1)

    let resultado = primeira
    for (let hora = 2; rodadas < teto && hora < 200; hora += 2) {
      resultado = await processarReleasePendenteMelhoria(casa, { at: em(hora), releaseOperational })
    }
    assert.equal(rodadas, teto, 'o teto global limita as rodadas de release')
    const terminal = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(terminal.state, contratoMelhorias.retry.terminalState)
    assert.equal(terminal.terminalReason, 'attempts-exhausted')
    assert.match(terminal.reasonFingerprint, /^[a-f0-9]{64}$/)
    assert.equal(terminal.releaseRetryAt, null)
    assert.equal(resultado.job.state, terminal.state)

    // Terminal não reabre: novas varreduras com a mesma entrada não rodam release nem regravam.
    const bruto = await lerBruto(caminhoDaAutomacaoMelhorias(casa))
    for (const hora of [300, 400, 500]) {
      assert.equal((await processarReleasePendenteMelhoria(casa, { at: em(hora), releaseOperational })).result, 'idle')
      await sincronizarAutomacaoMelhorias(casa, { at: em(hora) })
    }
    assert.equal(rodadas, teto)
    assert.equal(await lerBruto(caminhoDaAutomacaoMelhorias(casa)), bruto)
    assert.deepEqual(delegacoesAtivasDasMelhorias({ jobs: [{ ...terminal, delegationId: 'delegation-antiga' }] }), [])
  } finally {
    await rm(casa)
    await rm(repo)
  }
})

test('despacho acima do teto global vai a terminal com motivo, sem nova geração', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-por-prompt-despacho-'))
  const repo = await mkdtemp(join(tmpdir(), 'omni-por-prompt-despacho-repo-'))
  const sessionId = 'sessao-teto-despacho'
  try {
    await mkdir(join(repo, 'runtime'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 1\n', 'utf8')
    for (const args of [
      ['init'],
      ['config', 'user.email', 'omni-tests@example.invalid'],
      ['config', 'user.name', 'Omni Tests'],
      ['config', 'core.autocrlf', 'false'],
      ['add', '.'],
      ['commit', '-m', 'fixture baseline']
    ]) git(repo, args)
    await configurarRepositorioCanonico(casa, repo)
    const candidata = await propor(casa, 'Evitar repetir uma estrategia que ja falhou no runtime.', 'runtime-fix')
    assert.equal((await materializarMelhoriaConfigurada(casa, candidata.id)).result, 'implementation-required')

    await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'corrija a melhoria pendente' }, { at: '2030-05-01T00:00:00.000Z' })
    await contextoAutomacaoMelhoriasClaude(casa, { sessionId, at: '2030-05-01T00:00:01.000Z' })
    const despachado = (await lerAutomacaoMelhorias(casa)).jobs[0]
    const executor = { session_id: sessionId, delegation_id: despachado.delegationId, agent_id: 'executor-sem-recibo', agent_type: 'general-purpose', cwd: repo }
    await adaptarInicioSubagenteClaude(casa, executor, { at: '2030-05-01T00:00:02.000Z' })
    await adaptarFimSubagenteClaude(casa, {
      ...executor,
      agent_transcript_path: join(casa, 'sem-recibo.jsonl'),
      last_assistant_message: 'Fiz algo, mas nao devolvi o recibo estruturado.'
    }, { at: '2030-05-01T00:00:03.000Z' })
    // O job já gastou o orçamento global de tentativas (executor + release).
    const path = caminhoDaAutomacaoMelhorias(casa)
    const store = JSON.parse(await lerBruto(path))
    assert.equal(store.jobs[0].state, 'reported-unverified')
    store.jobs[0].attempts = contratoMelhorias.retry.maximumAttempts
    await writeFile(path, `${JSON.stringify(store, null, 2)}\n`, 'utf8')

    await sincronizarAutomacaoMelhorias(casa, { at: '2030-05-01T03:00:00.000Z' })
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, contratoMelhorias.retry.terminalState)
    assert.equal(job.terminalReason, 'attempts-exhausted')
    assert.equal(job.generation, 1, 'acima do teto não nasce geração nova')
    assert.equal(job.retryAt, null)
    const bruto = await lerBruto(path)
    await sincronizarAutomacaoMelhorias(casa, { at: '2030-05-03T03:00:00.000Z' })
    assert.equal(await lerBruto(path), bruto, 'terminal não reabre com a mesma entrada')
  } finally {
    await rm(casa)
    await rm(repo)
  }
})

test('release que chega a B1 preparado espera o dono e não volta a preparar sozinha', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-por-prompt-b1-'))
  const repo = await repositorioComRegras()
  try {
    await configurarRepositorioCanonico(casa, repo)
    const candidata = await propor(casa, 'Preparar a correção e esperar o dono antes de publicar qualquer coisa.', 'operational-rule')
    const t0 = Date.parse('2031-06-01T00:00:00.000Z')
    const em = (horas) => new Date(t0 + horas * 3_600_000).toISOString()
    assert.equal((await materializarMelhoriaComBaselineConfigurada(casa, candidata.id, { at: em(0) })).result, 'materialized-pending-release')

    let preparos = 0
    const releaseOperational = async () => {
      preparos += 1
      return { result: 'prepared-awaiting-owner', classe: 'B1', stage: 'prepared', releaseFingerprint: 'a'.repeat(64) }
    }
    assert.equal((await processarReleasePendenteMelhoria(casa, { at: em(1), releaseOperational })).result, 'prepared-awaiting-owner')
    const preparado = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(preparado.state, 'prepared-awaiting-owner')
    assert.equal(preparado.releaseRetryAt, null)
    assert.match(preparado.reasonFingerprint, /^[a-f0-9]{64}$/)

    // Mesmo gatilho: nenhuma nova preparação (gates, npm test) nem regravação, por mais que a varredura rode.
    const bruto = await lerBruto(caminhoDaAutomacaoMelhorias(casa))
    for (const hora of [2, 5, 50, 500]) {
      assert.equal((await processarReleasePendenteMelhoria(casa, { at: em(hora), releaseOperational })).result, 'idle')
      await sincronizarAutomacaoMelhorias(casa, { at: em(hora) })
    }
    assert.equal(preparos, 1, 'B1 preparado não volta a preparar sozinho')
    assert.equal(await lerBruto(caminhoDaAutomacaoMelhorias(casa)), bruto)
    assert.deepEqual(delegacoesAtivasDasMelhorias({ jobs: [{ ...preparado, delegationId: 'delegation-antiga' }] }), [])

    // Quando o dono publica (C) e o carregado confirma, o job conclui sem rodar release.
    await marcarMelhoriaOperacional(casa, candidata.id, {
      status: 'installed-verified',
      installedReadback: { verified: true, version: '1.0.1', payloadFingerprint: 'b'.repeat(64), artifactFingerprint: 'c'.repeat(64), verifiedAt: em(600) }
    }, { at: em(600) })
    await marcarMelhoriaOperacional(casa, candidata.id, {
      status: 'loaded-verified',
      loadedReadback: { verified: true, root: repo, version: '1.0.1', payloadFingerprint: 'b'.repeat(64), artifactFingerprint: 'c'.repeat(64), verificationFingerprint: 'f'.repeat(64), verifiedAt: em(600) }
    }, { at: em(600) })
    await sincronizarAutomacaoMelhorias(casa, { at: em(601) })
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'completed')
    assert.equal(preparos, 1)
  } finally {
    await rm(casa)
    await rm(repo)
  }
})

test('job legado acima do teto vai a terminal sem rodar release', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-por-prompt-legado-'))
  const repo = await repositorioComRegras()
  try {
    await configurarRepositorioCanonico(casa, repo)
    const candidata = await propor(casa, 'Recuperar candidata antiga sem repetir a release sem teto.', 'operational-rule')
    await materializarMelhoriaComBaselineConfigurada(casa, candidata.id, { at: '2031-04-01T00:00:00.000Z' })
    // O job vivo da linha de base tinha 100 tentativas de release, sem teto (104, E6).
    const path = caminhoDaAutomacaoMelhorias(casa)
    const store = JSON.parse(await lerBruto(path))
    store.jobs[0].releaseAttempts = 100
    await writeFile(path, `${JSON.stringify(store, null, 2)}\n`, 'utf8')

    let rodadas = 0
    const resultado = await processarReleasePendenteMelhoria(casa, {
      at: '2031-04-01T01:00:00.000Z',
      releaseOperational: async () => {
        rodadas += 1
        return { result: 'release-transaction-failed' }
      }
    })
    assert.equal(rodadas, 0)
    assert.equal(resultado.result, 'attempts-exhausted')
    const job = (await lerAutomacaoMelhorias(casa)).jobs[0]
    assert.equal(job.state, contratoMelhorias.retry.terminalState)
    assert.equal(job.terminalReason, 'attempts-exhausted')
  } finally {
    await rm(casa)
    await rm(repo)
  }
})
