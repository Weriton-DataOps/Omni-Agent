import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { contextoProximaAutomacaoClaude } from '../runtime/adaptador-claude-delegacao.mjs'
import { caminhoDaAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import { caminhoDoCiclo } from '../runtime/ciclo-operacional.mjs'
import { gravarTextoDoEstado } from '../runtime/estados.mjs'
import { cargasDoRegistroDeFalhas, registrarFalha } from '../runtime/falhas.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'

// Atalho do árbitro no ponto ocioso (PostToolUse): com o estado quieto e inalterado, a decisão
// "nada a despachar" vale de novo sem reler e revalidar o registro de falhas; qualquer mudança,
// registro estragado ou estado não quieto volta ao caminho completo, com a decisão de hoje.

const SESSAO = 'sessao-atalho-ocioso-1'

async function casaNova() {
  return mkdtemp(join(tmpdir(), 'omni-atalho-arbitro-'))
}

function falha(casa, assinatura, evidencia) {
  return registrarFalha(casa, {
    agent: 'omni',
    action: 'executar Bash',
    failureClass: 'permission',
    signature: assinatura,
    evidenceId: evidencia
  })
}

// Uma chamada do ponto ocioso, como o PostToolUse do hook faz, com as cargas completas que custou.
async function ocioso(casa, extra = {}) {
  const antes = cargasDoRegistroDeFalhas()
  const decisao = await contextoProximaAutomacaoClaude(casa, {
    sessionId: SESSAO,
    hookEventName: 'PostToolUse',
    onlyIfIdle: true,
    interactiveOwnerSession: true,
    entregaAposMontagem: true,
    ...extra
  })
  return { decisao, cargas: cargasDoRegistroDeFalhas() - antes }
}

// Até a decisão ficar gravada: a primeira chamada cria a fila (estado ainda sem assinatura) e a
// segunda decide sobre o estado que não mudou mais e o grava.
async function aquecer(casa) {
  await falha(casa, 'permissao negada atalho-base', 'atalho-base-1')
  await ocioso(casa)
  await ocioso(casa)
}

const caminhoDaUltima = (casa) => join(casa, 'runtime', 'arbitro-ultima-decisao.json')

test('estado inalterado: a chamada seguinte não relê nem revalida e dá a mesma decisão', async () => {
  const casa = await casaNova()
  try {
    await falha(casa, 'permissao negada atalho-inalterado', 'atalho-inalterado-1')
    await ocioso(casa)
    const completa = await ocioso(casa)
    assert.ok(completa.cargas > 0, 'a decisão gravada vem de um caminho completo')
    assert.deepEqual(completa.decisao, { kind: null, context: null })
    for (let volta = 0; volta < 3; volta += 1) {
      const atalho = await ocioso(casa)
      assert.equal(atalho.cargas, 0, `volta ${volta}: o registro de falhas não foi recarregado`)
      assert.deepEqual(atalho.decisao, completa.decisao)
    }
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('falha nova, candidata e resolução recalculam e a decisão muda como no caminho completo', async () => {
  const casa = await casaNova()
  try {
    await aquecer(casa)
    assert.equal((await ocioso(casa)).cargas, 0)

    // Falha nova (padrão ainda observando): recalcula; nada a despachar, como antes.
    await falha(casa, 'permissao negada atalho-nova', 'atalho-nova-1')
    const nova = await ocioso(casa)
    assert.ok(nova.cargas > 0, 'falha nova recalcula')
    assert.deepEqual(nova.decisao, { kind: null, context: null })
    assert.equal((await ocioso(casa)).cargas, 0)

    // Candidata: o job nasce na fila e, sem turno auditado, o despacho espera. A decisão muda.
    await falha(casa, 'permissao negada atalho-candidata', 'atalho-candidata-1')
    await falha(casa, 'permissao negada atalho-candidata', 'atalho-candidata-2')
    const ultimaObservacao = await ocioso(casa)
    assert.ok(ultimaObservacao.cargas > 0)
    await falha(casa, 'permissao negada atalho-candidata', 'atalho-candidata-3')
    const candidata = await ocioso(casa)
    assert.ok(candidata.cargas > 0, 'candidata recalcula')
    assert.equal(candidata.decisao.kind, 'deferred-audited-turn-required')
    assert.equal(candidata.decisao.context, null)
    // O caminho completo de hoje (relógio injetado desliga o atalho) dá a mesma decisão.
    const completa = await ocioso(casa, { at: new Date().toISOString() })
    assert.equal(completa.decisao.kind, candidata.decisao.kind)
    // Job na fila não é estado quieto: nenhuma chamada usa o atalho enquanto ele espera.
    for (let volta = 0; volta < 2; volta += 1) {
      const espera = await ocioso(casa)
      assert.ok(espera.cargas > 0, `volta ${volta}: fila com job recalcula sempre`)
      assert.equal(espera.decisao.kind, 'deferred-audited-turn-required')
    }

    // Resolução: o job sai da fila. Recalcula, volta a nada a despachar e só então o atalho volta.
    const fila = JSON.parse(await readFile(caminhoDaAutomacaoFalhas(casa), 'utf8'))
    for (const job of fila.jobs.filter((item) => item.state === 'queued')) {
      job.state = 'completed'
      job.evidenceFingerprint = createHash('sha256').update(`resolvido:${job.id}`).digest('hex')
      job.nextAttemptAt = null
    }
    gravarTextoDoEstado(casa, 'learning/failure-automation.json', `${JSON.stringify(fila, null, 2)}\n`)
    const resolvida = await ocioso(casa)
    assert.ok(resolvida.cargas > 0, 'resolução recalcula')
    assert.deepEqual(resolvida.decisao, { kind: null, context: null })
    const depois = await ocioso(casa)
    assert.equal(depois.cargas, 0)
    assert.deepEqual(depois.decisao, resolvida.decisao)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('registro da última decisão corrompido, ausente ou de outro estado cai no caminho completo', async () => {
  const casa = await casaNova()
  try {
    await aquecer(casa)
    const referencia = await ocioso(casa)
    assert.equal(referencia.cargas, 0)

    await writeFile(caminhoDaUltima(casa), '{corrompido')
    const corrompido = await ocioso(casa)
    assert.ok(corrompido.cargas > 0)
    assert.deepEqual(corrompido.decisao, referencia.decisao)
    assert.equal((await ocioso(casa)).cargas, 0, 'o caminho completo regravou o registro')

    const registro = JSON.parse(await readFile(caminhoDaUltima(casa), 'utf8'))
    await writeFile(caminhoDaUltima(casa), JSON.stringify({ ...registro, assinatura: 'f'.repeat(64) }))
    const alheio = await ocioso(casa)
    assert.ok(alheio.cargas > 0)
    assert.deepEqual(alheio.decisao, referencia.decisao)

    await writeFile(caminhoDaUltima(casa), JSON.stringify({ ...registro, schemaVersion: 99 }))
    assert.ok((await ocioso(casa)).cargas > 0)

    await rm(caminhoDaUltima(casa), { force: true })
    const ausente = await ocioso(casa)
    assert.ok(ausente.cargas > 0)
    assert.deepEqual(ausente.decisao, referencia.decisao)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('job na fila esperando o relógio nunca é estado quieto: vencido o prazo, a decisão muda', async () => {
  const casa = await casaNova()
  try {
    for (const evidencia of ['relogio-1', 'relogio-2', 'relogio-3']) {
      await falha(casa, 'permissao negada atalho-relogio', `atalho-${evidencia}`)
    }
    await ocioso(casa)
    // O job nasce na fila; a próxima tentativa fica para daqui a pouco, como no reagendamento.
    const fila = JSON.parse(await readFile(caminhoDaAutomacaoFalhas(casa), 'utf8'))
    const queued = fila.jobs.filter((item) => item.state === 'queued')
    assert.equal(queued.length, 1)
    const vence = Date.now() + 1500
    queued[0].nextAttemptAt = new Date(vence).toISOString()
    gravarTextoDoEstado(casa, 'learning/failure-automation.json', `${JSON.stringify(fila, null, 2)}\n`)
    // Antes do prazo nada a despachar, e o caminho completo roda toda vez (sem atalho gravado).
    for (let volta = 0; volta < 2; volta += 1) {
      const antes = await ocioso(casa)
      assert.deepEqual(antes.decisao, { kind: null, context: null })
      assert.ok(antes.cargas > 0, `volta ${volta}: job esperando o relógio não usa o atalho`)
    }
    await new Promise((resolver) => setTimeout(resolver, Math.max(0, vence - Date.now()) + 200))
    const vencido = await ocioso(casa)
    assert.ok(vencido.cargas > 0)
    assert.equal(vencido.decisao.kind, 'deferred-audited-turn-required')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('fora do ponto ocioso de produção o atalho não vale: relógio injetado e prompt do dono', async () => {
  const casa = await casaNova()
  try {
    await aquecer(casa)
    assert.equal((await ocioso(casa)).cargas, 0)
    assert.ok((await ocioso(casa, { at: new Date().toISOString() })).cargas > 0)
    assert.ok((await ocioso(casa, { onlyIfIdle: false, hookEventName: 'UserPromptSubmit' })).cargas > 0)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('PostToolUse grava o diário em toda chamada, com ou sem atalho', async () => {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-atalho-hook-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'omni-home'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  const casa = env.OMNI_HOME
  const session_id = 'sessao-atalho-diario-1'
  const eventosDeFerramenta = async () => JSON.parse(await readFile(caminhoDoCiclo(casa), 'utf8'))
    .events.filter((item) => item.eventType === 'tool-success').length
  try {
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    await falha(casa, 'permissao negada atalho-diario', 'atalho-diario-1')
    const cargasPorChamada = []
    for (let volta = 1; volta <= 5; volta += 1) {
      const antes = cargasDoRegistroDeFalhas()
      const saida = await tratarHook({
        hook_event_name: 'PostToolUse',
        session_id,
        tool_use_id: `tool-atalho-diario-${volta}`,
        tool_name: 'Read',
        tool_input: { file_path: join(raiz, 'exemplo.txt') },
        tool_response: 'ok',
        cwd: raiz
      }, env)
      cargasPorChamada.push(cargasDoRegistroDeFalhas() - antes)
      assert.deepEqual(saida, { suppressOutput: true })
      assert.equal(await eventosDeFerramenta(), volta, `volta ${volta}: o diário registrou a ferramenta`)
    }
    assert.ok(cargasPorChamada[0] > 0)
    assert.deepEqual(cargasPorChamada.slice(2), [0, 0, 0], 'as chamadas com estado quieto usaram o atalho')
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})
