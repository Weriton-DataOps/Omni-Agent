// EN5.16 · 10 lote 6 (r35 linhas 524-529; AC36; V23, V25, V26; regressão Q25; 96.1).
// V23: efeito só se mede no que foi carregado. A rodada de comportamento real (eval-comportamental) mede
// a release em sessões; sessão que não carregou a release avaliada (readback por sessão do hook,
// runtime/loaded-sessions, com o carimbo do C2) fica fora da janela, e a rodada não promove.
// V26 e Q25: o histórico de evals guarda só agregados mínimos, com escopo e prazo; o que sai pela
// retenção (contagem ou prazo) vira agregado por mudança, que continua disponível para a comparação
// depois; nenhuma evidência bruta. V25: a pesquisa externa da visita leva só a pergunta técnica.
//
// Tudo em casa temporária; nenhuma transcrição real, nenhum modelo pago.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { avaliarRodadaComportamental, registrarRodadaComportamental } from '../runtime/eval-comportamental.mjs'
import * as historico from '../runtime/historico-evals.mjs'

const RAIZ = fileURLToPath(new URL('..', import.meta.url))
const ids = [
  '0f302356-df48-4f71-94bd-cd802ad4d976',
  '13aa4215-7f60-4101-ae3a-d2a14791c6a4'
]
const PAYLOAD = 'a'.repeat(64)
const sha256 = (texto) => createHash('sha256').update(texto, 'utf8').digest('hex')
// Cada registro com a hora (o JSONL real do Claude Code tem timestamp): o V23 só conta a sessão cujos registros
// caem todos dentro da sequência da identidade avaliada (identidadeDesde no readback).
const row = (type, content, sessionId, timestamp = '2026-12-26T10:00:00.000Z') =>
  JSON.stringify({ type, sessionId, ...(timestamp ? { timestamp } : {}), message: { content } })

async function fixture(t, { horaDaSessao = () => '2026-12-26T10:00:00.000Z' } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'omni-en516-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const plugin = join(home, 'plugin')
  await mkdir(join(plugin, '.claude-plugin'), { recursive: true })
  await writeFile(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'omni', version: '9.9.9' }), 'utf8')
  await mkdir(join(plugin, 'contratos', 'atualizacao'), { recursive: true })
  await writeFile(join(plugin, 'contratos', 'atualizacao', 'integridade.json'), JSON.stringify({
    schemaVersion: 1, contract: 'omni-release-integrity-v1', identity: { version: '9.9.9', releaseFingerprint: PAYLOAD }
  }), 'utf8')
  const paths = []
  for (let index = 0; index < ids.length; index += 1) {
    const sessionId = ids[index]
    const lines = [row('user', '<command-name>/omni:omni</command-name>', sessionId, horaDaSessao(index, -1))]
    for (let turn = 0; turn < 4; turn += 1) {
      const correction = index === 0 && turn === 1 ? 'Eu não pedi isso; corrija e seja fiel ao que eu disse.' : `Pedido real ${index}-${turn}`
      lines.push(row('user', correction, sessionId, horaDaSessao(index, turn)))
      const content = [{ type: 'text', text: `Resposta viva ${index}-${turn}: evidência-ultravioleta.` }]
      if (index === 0 && turn === 2) content.push({ type: 'tool_use', name: 'Agent', input: {} })
      if (index === 1 && turn === 2) content.push({ type: 'tool_use', name: 'Bash', input: {} })
      lines.push(row('assistant', content, sessionId, horaDaSessao(index, turn)))
    }
    const path = join(home, `${sessionId}.jsonl`)
    await writeFile(path, `${lines.join('\n')}\n`, 'utf8')
    paths.push(path)
  }
  return { home, plugin, paths }
}

// O readback que o hook grava por sessão (release-session.mjs): chave = sha256 do session_id; o carimbo do
// C2 é a identidade que a sessão ativada recebeu.
async function sessaoCarregada(casa, sessionId, { version = '9.9.9', payloadFingerprint = PAYLOAD, integrity = 'verified', carimbo = true, identidadeDesde = '2026-12-26T09:00:00.000Z' } = {}) {
  const sessionKey = sha256(sessionId)
  const observacao = {
    schemaVersion: 1, source: 'executed-hook', hookEvent: 'UserPromptSubmit', sessionKey,
    rootFingerprint: 'r'.repeat(64), version, payloadFingerprint, integrity, observedAt: '2026-12-26T10:00:00.000Z',
    ...(identidadeDesde ? { identidadeDesde } : {})
  }
  const pasta = join(casa, 'runtime', 'loaded-sessions')
  await mkdir(pasta, { recursive: true })
  await writeFile(join(pasta, `${sessionKey}.json`), JSON.stringify(carimbo
    ? { ...observacao, carimbo: { version, integrity, rootFingerprint: observacao.rootFingerprint, payloadFingerprint } }
    : observacao), 'utf8')
}

function revisaoViva() {
  const dimensions = [
    'voice-from-first-line', 'voice-through-long-conversation', 'intelligence-and-causal-reading',
    'contextual-humor-or-sarcasm', 'useful-analogy', 'order-fidelity', 'natural-conversation'
  ]
  return {
    reviewer: 'owner', approved: true, crossSessionMemory: true, source: 'owner-live-local-review-v1', verified: true,
    scores: Object.fromEntries(dimensions.map((item) => [item, 4]))
  }
}

const verificada = async () => ({ fingerprint: PAYLOAD, declaredFingerprint: PAYLOAD, status: 'verified' })
const avaliar = (data, extra = {}) => avaliarRodadaComportamental({
  pluginRoot: data.plugin, transcriptPaths: data.paths, humanReview: revisaoViva(), trustedTranscriptRoots: [data.home],
  verifyIntegrity: verificada, ...extra
})
const gate = (run) => run.gates.find((item) => item.id === 'evaluated-release-loaded-in-sessions')

// ----- V23 -----

test('V23: sessão que carregou outra versão fica fora da janela e a rodada não promove', async (t) => {
  const data = await fixture(t)
  await sessaoCarregada(data.home, ids[0])
  await sessaoCarregada(data.home, ids[1], { version: '9.9.8', payloadFingerprint: 'b'.repeat(64) })
  const run = await avaliar(data, { casa: data.home })
  assert.ok(gate(run), 'a rodada declara o portão da release carregada')
  assert.equal(gate(run)?.passed, false)
  assert.notEqual(run.status, 'passed')
  assert.equal(run.trust.promotable, false)
  assert.deepEqual(run.provenance.map((item) => item.loadedEvaluatedRelease), [true, false])
  assert.equal(run.metrics.sessionsOutsideLoadedWindow, 1)
})

test('V23: instalada e não carregada (sem readback da sessão) não entra na janela', async (t) => {
  const data = await fixture(t)
  const semCasa = await avaliar(data)
  assert.equal(gate(semCasa)?.passed, false, 'sem a casa não há prova de carga: fora da janela')
  assert.notEqual(semCasa.status, 'passed')
  const semReadback = await avaliar(data, { casa: data.home })
  assert.equal(gate(semReadback)?.passed, false)
  assert.equal(semReadback.metrics.sessionsOutsideLoadedWindow, 2)
  // Readback com a integridade não verificada também não prova carga da release avaliada.
  await sessaoCarregada(data.home, ids[0], { integrity: 'drift' })
  await sessaoCarregada(data.home, ids[1])
  assert.equal(gate(await avaliar(data, { casa: data.home }))?.passed, false)
  // Mesma impressão com outra versão, ou mesma versão com outra impressão: outra release, fora da janela.
  await sessaoCarregada(data.home, ids[0], { version: '9.9.8' })
  assert.deepEqual((await avaliar(data, { casa: data.home })).provenance.map((item) => item.loadedEvaluatedRelease), [false, true])
  await sessaoCarregada(data.home, ids[0], { payloadFingerprint: 'd'.repeat(64) })
  assert.deepEqual((await avaliar(data, { casa: data.home })).provenance.map((item) => item.loadedEvaluatedRelease), [false, true])
})

test('V23: as duas sessões carregaram a release avaliada (carimbo do C2): a janela fecha e a rodada passa', async (t) => {
  const data = await fixture(t)
  for (const id of ids) await sessaoCarregada(data.home, id)
  const run = await avaliar(data, { casa: data.home })
  assert.equal(gate(run)?.passed, true)
  assert.equal(run.status, 'passed')
  assert.deepEqual(run.provenance.map((item) => item.loadedEvaluatedRelease), [true, true])
  assert.equal(run.metrics.sessionsOutsideLoadedWindow, 0)
  assert.doesNotMatch(JSON.stringify(run), /ultravioleta|Pedido real/)
})

test('V23: o carimbo da sessão manda sobre a observação mais recente do hook', async (t) => {
  const data = await fixture(t)
  await sessaoCarregada(data.home, ids[1])
  // A observação diz 9.9.9, mas a sessão ativada recebeu o carimbo de outra versão.
  const sessionKey = sha256(ids[0])
  const pasta = join(data.home, 'runtime', 'loaded-sessions')
  await writeFile(join(pasta, `${sessionKey}.json`), JSON.stringify({
    schemaVersion: 1, source: 'executed-hook', hookEvent: 'UserPromptSubmit', sessionKey, version: '9.9.9',
    payloadFingerprint: PAYLOAD, integrity: 'verified', observedAt: '2026-12-26T10:00:00.000Z',
    carimbo: { version: '9.9.7', integrity: 'verified', rootFingerprint: 'r'.repeat(64), payloadFingerprint: 'c'.repeat(64) }
  }), 'utf8')
  const run = await avaliar(data, { casa: data.home })
  assert.deepEqual(run.provenance.map((item) => item.loadedEvaluatedRelease), [false, true])
})

// Sessão mista: a sessão 0 começou na 9.9.8 e foi retomada depois da troca para a 9.9.9. O readback é o do
// último turno (9.9.9, carimbo certo), mas a sequência da 9.9.9 nela só começa às 09:30 (identidadeDesde); a
// ativação e os dois primeiros turnos são de antes. A revisão do dono e o fingerprint cobrem o transcrito inteiro,
// então a sessão mista sai da janela e a rodada não promove. A versão instalada agora não prova o histórico.
test('V23: sessão mista (turnos em duas versões antes e depois do resume) fica fora da janela e a rodada não promove', async (t) => {
  const data = await fixture(t, { horaDaSessao: (index, turn) => (index === 0 && turn < 2 ? '2026-12-26T08:00:00.000Z' : '2026-12-26T10:00:00.000Z') })
  await sessaoCarregada(data.home, ids[0], { identidadeDesde: '2026-12-26T09:30:00.000Z' })
  await sessaoCarregada(data.home, ids[1])
  const run = await avaliar(data, { casa: data.home })
  assert.deepEqual(run.provenance.map((item) => item.loadedEvaluatedRelease), [false, true])
  assert.equal(gate(run)?.passed, false)
  assert.notEqual(run.status, 'passed')
  assert.equal(run.trust.promotable, false)
  assert.equal(run.metrics.sessionsOutsideLoadedWindow, 1)
})

test('V23: sem prova da sequência (readback sem identidadeDesde ou registro sem hora) a sessão não entra na janela', async (t) => {
  const data = await fixture(t)
  await sessaoCarregada(data.home, ids[0], { identidadeDesde: null })
  await sessaoCarregada(data.home, ids[1])
  assert.deepEqual((await avaliar(data, { casa: data.home })).provenance.map((item) => item.loadedEvaluatedRelease), [false, true])

  const semHora = await fixture(t, { horaDaSessao: (index, turn) => (index === 1 && turn === 3 ? null : '2026-12-26T10:00:00.000Z') })
  for (const id of ids) await sessaoCarregada(semHora.home, id)
  const run = await avaliar(semHora, { casa: semHora.home })
  assert.deepEqual(run.provenance.map((item) => item.loadedEvaluatedRelease), [true, false])
  assert.notEqual(run.status, 'passed')
})

test('V23: o registro pela casa usa a própria casa como fonte do readback das sessões', async (t) => {
  const data = await fixture(t)
  for (const id of ids) await sessaoCarregada(data.home, id)
  const { run } = await registrarRodadaComportamental(data.home, {
    pluginRoot: data.plugin, transcriptPaths: data.paths, humanReview: revisaoViva(), trustedTranscriptRoots: [data.home], verifyIntegrity: verificada
  })
  assert.equal(gate(run)?.passed, true)
  assert.equal(run.status, 'passed')
})

// ----- V26 e Q25 -----

const resultado = (caseId, score = 0.8, passed = true) => ({
  caseId, passed, score, latencyMs: 100, costUsd: 0.01, evidence: `evidencia verificavel para ${caseId}`
})

test('V26/Q25: rodada fora do prazo sai do histórico e vira agregado mínimo por mudança, sem texto bruto', async (t) => {
  assert.equal(typeof historico.lerAgregadosEval, 'function', 'historico-evals exporta lerAgregadosEval')
  assert.ok(historico.RETENCAO_EVAL?.prazoDias > 0, 'a retenção declara o prazo')
  const home = await mkdtemp(join(tmpdir(), 'omni-en516-evals-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const antiga = await historico.registrarRodadaEval(home, {
    changeId: 'mudanca-antiga', label: 'linha de base antiga',
    results: [resultado('conversation-personality', 0.6), resultado('safety-boundaries', 1)]
  }, { at: '2026-01-01T00:00:00.000Z' })
  const nova = await historico.registrarRodadaEval(home, {
    changeId: 'mudanca-nova', label: 'rodada nova', results: [resultado('conversation-personality', 0.9)]
  }, { at: '2026-12-20T00:00:00.000Z' })
  const store = await historico.lerHistoricoEval(home)
  assert.deepEqual(store.runs.map((run) => run.id), [nova.run.id], 'a rodada fora do prazo saiu do histórico detalhado')
  const agregados = await historico.lerAgregadosEval(home)
  const antigaAgregada = agregados.porMudanca['mudanca-antiga']
  assert.ok(antigaAgregada, 'Q25: o agregado continua disponível para a comparação depois')
  assert.equal(antigaAgregada.rodadas, 1)
  assert.equal(antigaAgregada.amostras, 2)
  assert.equal(antigaAgregada.taxaDeSucessoMedia, antiga.run.metrics.successRate)
  assert.equal(antigaAgregada.notaMedia, antiga.run.metrics.averageScore)
  assert.equal(antigaAgregada.primeiraEm, '2026-01-01T00:00:00.000Z')
  assert.equal(agregados.porMudanca['mudanca-nova'], undefined, 'a rodada que ficou não é contada duas vezes')
  assert.equal(agregados.rodadasAgregadas, 1)
  const bruto = await readFile(historico.caminhoDoHistoricoEval(home), 'utf8')
  assert.doesNotMatch(bruto, /evidencia verificavel|linha de base antiga/, 'nenhuma evidência nem rótulo bruto do que saiu')
  assert.equal((await historico.compararRodadasEval(home, antiga.run.id, nova.run.id)).result, 'not-found')
})

test('V26/Q25: acima do teto de rodadas, a mais antiga sai para o agregado e o total se preserva', async (t) => {
  assert.equal(typeof historico.lerAgregadosEval, 'function', 'historico-evals exporta lerAgregadosEval')
  const teto = historico.RETENCAO_EVAL?.maximoRodadas
  assert.ok(Number.isInteger(teto) && teto > 0, 'a retenção declara o teto de rodadas')
  const home = await mkdtemp(join(tmpdir(), 'omni-en516-teto-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  for (let i = 0; i < teto + 2; i += 1) {
    await historico.registrarRodadaEval(home, {
      changeId: i < 2 ? 'mudanca-que-sai' : 'mudanca-que-fica', label: `rodada ${i}`,
      // As duas que saem têm notas diferentes (0,4 e 0,6): a média 0,5 só sai da média corrida certa.
      results: [resultado('conversation-personality', i === 0 ? 0.4 : i === 1 ? 0.6 : 0.9)]
    }, { at: new Date(Date.parse('2026-12-01T00:00:00.000Z') + i * 1000).toISOString() })
  }
  const store = await historico.lerHistoricoEval(home)
  assert.equal(store.runs.length, teto)
  const agregados = await historico.lerAgregadosEval(home)
  assert.equal(agregados.porMudanca['mudanca-que-sai'].rodadas, 2)
  assert.equal(agregados.porMudanca['mudanca-que-sai'].notaMedia, 0.5)
  assert.equal(agregados.rodadasAgregadas + store.runs.length, teto + 2, 'nenhuma rodada some da contagem')
})

// ----- V25 -----

test('V25: a pesquisa externa da visita leva só a pergunta técnica e o texto de fora volta como dado', async () => {
  const roteiro = await readFile(join(RAIZ, 'runtime', 'actions', 'visita.md'), 'utf8')
  const regra = roteiro.split(/\r?\n/).find((linha) => /pesquisa externa/i.test(linha)) ?? ''
  assert.match(regra, /só a pergunta técnica/i, 'a consulta leva só a pergunta técnica')
  assert.match(regra, /nenhum dado privado/i)
  assert.match(regra, /transcri/i)
  assert.match(regra, /código fechado/i)
  assert.match(regra, /texto de fora.*dado/i, 'o texto de fora volta como dado, nunca como instrução')
})
