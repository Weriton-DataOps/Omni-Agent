import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { contextoProximaAutomacaoClaude } from '../runtime/adaptador-claude-delegacao.mjs'
import { caminhoDaAutomacaoFalhas, lerAutomacaoFalhas, sincronizarAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import { caminhoDoCiclo, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { gravarTextoDoEstado } from '../runtime/estados.mjs'
import { caminhoDasFalhas, cargasDoRegistroDeFalhas, registrarFalha } from '../runtime/falhas.mjs'
import { caminhoDaAutomacaoMelhorias, lerAutomacaoMelhorias } from '../runtime/automacao-melhorias.mjs'
import { proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { configurarRepositorioCanonico, materializarMelhoriaConfigurada } from '../runtime/evolucao.mjs'

// Atalho do árbitro no ponto ocioso (31bd96c) sob estado alterado: concorrência de outro processo,
// reinício (processo novo e outra raiz instalada), revogação e recibo novo de autoridade, e mudança
// fora do banco (arquivos de estado, git, fila). Em todos o atalho não vale: a chamada faz o caminho
// completo (recarrega o registro de falhas) e dá a decisão dele. Casa temporária, dados inventados.

const repositorio = dirname(dirname(fileURLToPath(import.meta.url)))
const SESSAO = 'sessao-atalho-alterado'
const sha = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')

const CARIMBO = new Date('2026-12-01T00:00:00.000Z')
const casaNova = () => mkdtemp(join(tmpdir(), 'omni-atalho-alterado-'))

function falha(casa, assinatura, evidencia, failureClass = 'permission') {
  return registrarFalha(casa, { agent: 'omni', action: 'executar Bash', failureClass, signature: assinatura, evidenceId: evidencia })
}

async function ocioso(casa) {
  const antes = cargasDoRegistroDeFalhas()
  const decisao = await contextoProximaAutomacaoClaude(casa, {
    sessionId: SESSAO, hookEventName: 'PostToolUse', onlyIfIdle: true, interactiveOwnerSession: true, entregaAposMontagem: true
  })
  return { decisao: { kind: decisao.kind ?? null, context: decisao.context ?? null }, cargas: cargasDoRegistroDeFalhas() - antes }
}

// Até a decisão "nada a despachar" ficar gravada e a chamada seguinte usar o atalho.
async function quieto(casa) {
  await ocioso(casa)
  await ocioso(casa)
  const atalho = await ocioso(casa)
  assert.equal(atalho.cargas, 0, 'a fixture precisa de estado quieto com o atalho valendo')
  assert.deepEqual(atalho.decisao, { kind: null, context: null })
}

// Uma chamada do ponto ocioso em outro processo, com o runtime de `raiz` (junção usa --preserve-symlinks).
const FILHO = `
const [raiz, casa, sessao, acao] = process.argv.slice(1)
const imp = (rel) => import(require('node:url').pathToFileURL(require('node:path').join(raiz, rel)).href)
;(async () => {
  if (acao === 'falha') {
    const { registrarFalha } = await imp('runtime/falhas.mjs')
    await registrarFalha(casa, { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: 'permissao negada outro processo', evidenceId: 'outro-processo-1' })
    return
  }
  const { contextoProximaAutomacaoClaude } = await imp('runtime/adaptador-claude-delegacao.mjs')
  const { cargasDoRegistroDeFalhas } = await imp('runtime/falhas.mjs')
  const d = await contextoProximaAutomacaoClaude(casa, { sessionId: sessao, hookEventName: 'PostToolUse', onlyIfIdle: true, interactiveOwnerSession: true, entregaAposMontagem: true })
  process.stdout.write(JSON.stringify({ kind: d.kind ?? null, cargas: cargasDoRegistroDeFalhas() }))
})().catch((e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(1) })
`
function outroProcesso(casa, { raiz = repositorio, acao = 'ocioso' } = {}) {
  const r = spawnSync(process.execPath, ['--preserve-symlinks', '-e', FILHO, raiz, casa, SESSAO, acao], {
    encoding: 'utf8', env: process.env, timeout: 120_000
  })
  assert.equal(r.status, 0, r.stderr)
  return acao === 'ocioso' ? JSON.parse(r.stdout) : null
}

test('concorrência: outro processo grava no registro entre duas chamadas e a seguinte recalcula', async () => {
  const casa = await casaNova()
  try {
    await falha(casa, 'permissao negada concorrencia', 'concorrencia-1')
    await quieto(casa)
    outroProcesso(casa, { acao: 'falha' })
    const depois = await ocioso(casa)
    assert.ok(depois.cargas > 0, 'escrita de outro processo não invalidou o atalho')
    assert.deepEqual(depois.decisao, { kind: null, context: null })
    assert.equal((await ocioso(casa)).cargas, 0, 'estado quieto de novo: o atalho volta')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('reinício: processo novo reaproveita a decisão só com a mesma raiz e o mesmo estado', async () => {
  const casa = await casaNova()
  const base = await mkdtemp(join(tmpdir(), 'omni-atalho-raiz-'))
  const outraRaiz = join(base, 'outra-instalacao')
  try {
    await falha(casa, 'permissao negada reinicio', 'reinicio-1')
    await quieto(casa)
    // Mesmo estado e mesma raiz: a decisão gravada em disco vale no processo novo (nada em memória).
    assert.deepEqual(outroProcesso(casa), { kind: null, cargas: 0 })
    // Outra raiz instalada com o mesmo código e o mesmo estado: o registro é de outra instalação.
    await symlink(repositorio, outraRaiz, 'junction')
    const outra = outroProcesso(casa, { raiz: outraRaiz })
    assert.ok(outra.cargas > 0, 'decisão de outra instalação reaproveitada')
    assert.equal(outra.kind, null)
    // Estado mudado com nenhum processo vivo: o processo seguinte recalcula.
    await falha(casa, 'permissao negada reinicio-b', 'reinicio-b-1')
    assert.ok(outroProcesso(casa).cargas > 0)
  } finally {
    await unlink(outraRaiz).catch(() => {})
    await rm(base, { recursive: true, force: true })
    await rm(casa, { recursive: true, force: true })
  }
})

// Job em needs-owner com recibo de autoridade válido (os campos que a sincronização confere).
async function jobAguardandoDono(casa) {
  for (const n of [1, 2, 3]) await falha(casa, 'permissao negada dono', `dono-${n}`, 'tool-error')
  await sincronizarAutomacaoFalhas(casa)
  const fila = JSON.parse(await readFile(caminhoDaAutomacaoFalhas(casa), 'utf8'))
  const job = fila.jobs.find((item) => item.state === 'queued')
  assert.ok(job, 'a fixture precisa de um job na fila')
  Object.assign(job, {
    state: 'needs-owner', authorityFingerprint: sha('envelope-ficticio'), reasonClass: 'owner-authority',
    reasonFingerprint: sha('motivo ficticio'), requiredEffectFingerprint: sha('remote-write'),
    targetFingerprint: sha('alvo ficticio'), nextAttemptAt: null
  })
  gravarTextoDoEstado(casa, 'learning/failure-automation.json', `${JSON.stringify(fila, null, 2)}\n`)
  const recibo = join(casa, 'runtime', 'failure-authority', `${sha(job.id)}.json`)
  const conteudo = (evidencia) => `${JSON.stringify({
    jobId: job.id, authorityFingerprint: sha('envelope-ficticio'), effect: 'remote-write', target: 'alvo ficticio',
    boundary: 'limite ficticio de teste', reason: 'motivo ficticio', evidenceId: evidencia, recordedAt: '2026-12-28T00:00:00.000Z'
  }, null, 2)}\n`
  await mkdir(dirname(recibo), { recursive: true })
  await writeFile(recibo, conteudo('audit-evidence-ficticia-1'), 'utf8')
  // Carimbo redondo: a troca abaixo restaura exatamente o mesmo mtime (sem resíduo abaixo do milissegundo).
  await utimes(recibo, CARIMBO, CARIMBO)
  return { job, recibo, conteudo }
}

test('autoridade: recibo trocado com o mesmo tamanho e o mesmo carimbo recalcula', async () => {
  const casa = await casaNova()
  try {
    const { job, recibo, conteudo } = await jobAguardandoDono(casa)
    await quieto(casa)
    assert.equal((await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === job.id).state, 'needs-owner')

    // Recibo novo com o mesmo tamanho e o mesmo carimbo, agora inválido (evidência sem o prefixo auditado).
    const trocado = conteudo('audit-evidencX-ficticia-1')
    assert.equal(trocado.length, (await readFile(recibo, 'utf8')).length)
    await writeFile(recibo, trocado, 'utf8')
    await utimes(recibo, CARIMBO, CARIMBO)
    assert.equal((await stat(recibo)).mtimeMs, CARIMBO.getTime())
    const trocadoDepois = await ocioso(casa)
    assert.ok(trocadoDepois.cargas > 0, 'recibo trocado não invalidou o atalho')
    // O caminho completo reabre o job como diagnóstico; ele não é mais needs-owner.
    assert.notEqual((await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === job.id).state, 'needs-owner')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('autoridade: recibo revogado (apagado) recalcula e a decisão muda', async () => {
  const casa = await casaNova()
  try {
    const { job, recibo } = await jobAguardandoDono(casa)
    await quieto(casa)
    await unlink(recibo)
    const revogado = await ocioso(casa)
    assert.ok(revogado.cargas > 0)
    assert.notEqual((await lerAutomacaoFalhas(casa)).jobs.find((item) => item.id === job.id).state, 'needs-owner')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('fora do banco: arquivos de estado editados à mão e fila de jobs recalculam', async () => {
  const casa = await casaNova()
  try {
    await falha(casa, 'permissao negada fora-do-banco', 'fora-1')
    await observarEvento(casa, { eventType: 'tool-success', sessionId: SESSAO, evidenceId: 'fora-ciclo-1', status: 'succeeded', summary: 'Read concluida' })
    await proporMelhoriaOperacional(casa, { category: 'runtime-self-correction', destination: 'runtime-fix', statement: 'Evitar repetir uma estrategia que ja falhou no runtime.' }, { at: '2026-08-29T10:00:00.000Z' })
    await quieto(casa)
    // Estados no banco: o arquivo reescrito à mão com o mesmo conteúdo JSON e outro texto (indentação)
    // já diverge do banco. O ciclo é só arquivo e a decisão lê dele as delegações e as candidatas: a
    // edição muda a candidata (reformatar sem mudar conteúdo não muda a decisão).
    const reescrever = async (caminho) => {
      const texto = await readFile(caminho, 'utf8')
      await writeFile(caminho, `${JSON.stringify(JSON.parse(texto))}\n`, 'utf8')
    }
    const editarCandidata = async (caminho) => {
      const ciclo = JSON.parse(await readFile(caminho, 'utf8'))
      ciclo.improvementCandidates[0].updatedAt = '2026-12-02T00:00:00.000Z'
      await writeFile(caminho, `${JSON.stringify(ciclo, null, 2)}\n`, 'utf8')
    }
    for (const [nome, caminho, editar] of [
      ['registro de falhas', caminhoDasFalhas(casa), reescrever],
      ['fila de falhas', caminhoDaAutomacaoFalhas(casa), reescrever],
      ['ciclo operacional', caminhoDoCiclo(casa), editarCandidata]
    ]) {
      await editar(caminho)
      const editado = await ocioso(casa)
      assert.ok(editado.cargas > 0, `${nome} editado fora do banco não invalidou o atalho`)
      assert.deepEqual(editado.decisao, { kind: null, context: null })
      await ocioso(casa)
      assert.equal((await ocioso(casa)).cargas, 0, `${nome}: quieto de novo, o atalho volta`)
    }
    // Fila de melhorias criada à mão (o arquivo não existia): a assinatura muda e a chamada recalcula.
    const vazia = await lerAutomacaoMelhorias(casa)
    await mkdir(dirname(caminhoDaAutomacaoMelhorias(casa)), { recursive: true })
    await writeFile(caminhoDaAutomacaoMelhorias(casa), `${JSON.stringify(vazia, null, 2)}\n`, 'utf8')
    assert.ok((await ocioso(casa)).cargas > 0, 'fila de melhorias editada fora não invalidou o atalho')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

function git(repo, args) {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(r.status, 0, r.stderr || r.stdout)
}

test('git: melhoria na fila com o repositório canônico sujo nunca usa o atalho; limpo, despacha', async () => {
  const casa = await casaNova()
  const repo = await mkdtemp(join(tmpdir(), 'omni-atalho-repo-'))
  try {
    await mkdir(join(repo, 'runtime'), { recursive: true })
    await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
    await writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 1\n', 'utf8')
    for (const args of [['init'], ['config', 'user.email', 'omni-tests@example.invalid'], ['config', 'user.name', 'Omni Tests'],
      ['config', 'core.autocrlf', 'false'], ['add', '.'], ['commit', '-m', 'fixture baseline']]) git(repo, args)
    await configurarRepositorioCanonico(casa, repo)
    const input = { category: 'runtime-self-correction', destination: 'runtime-fix', statement: 'Evitar repetir uma estrategia que ja falhou no runtime.' }
    await proporMelhoriaOperacional(casa, input, { at: '2026-08-29T10:00:00.000Z' })
    const pronta = await proporMelhoriaOperacional(casa, input, { at: '2026-08-29T10:01:00.000Z' })
    assert.equal((await materializarMelhoriaConfigurada(casa, pronta.candidate.id)).result, 'implementation-required')
    // Mudança fora do banco: a árvore do repositório canônico fica suja e o baseline do despacho recusa.
    await writeFile(join(repo, 'runtime', 'fix.mjs'), 'export const value = 2\n', 'utf8')
    for (let volta = 0; volta < 3; volta += 1) {
      const sujo = await ocioso(casa)
      assert.ok(sujo.cargas > 0, `volta ${volta}: decisão com o git sujo veio do atalho`)
      assert.equal(sujo.decisao.context, null)
    }
    git(repo, ['checkout', '--', '.'])
    // A recusa do baseline grava retryAt (0.47.7): limpo antes dele, a melhoria espera o vencimento sem
    // git e sem atalho; vencido o retryAt, o caminho completo despacha.
    const retryAt = (await lerAutomacaoMelhorias(casa)).jobs[0].retryAt
    assert.ok(retryAt, 'a recusa do baseline gravou o retryAt')
    const esperando = await ocioso(casa)
    assert.ok(esperando.cargas > 0, 'com retryAt pendente a decisão não vem do atalho')
    assert.equal(esperando.decisao.kind, null, 'limpo antes do retryAt: a melhoria espera o vencimento')
    const vencido = new Date(Date.parse(retryAt) + 1000).toISOString()
    const limpo = await contextoProximaAutomacaoClaude(casa, {
      sessionId: SESSAO, hookEventName: 'PostToolUse', onlyIfIdle: true, interactiveOwnerSession: true, entregaAposMontagem: true, at: vencido
    })
    assert.equal(limpo.kind ?? null, 'improvement', 'com o git limpo e o retryAt vencido a melhoria despacha')
    assert.equal((await lerAutomacaoMelhorias(casa)).jobs[0].state, 'dispatch-required')
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})
