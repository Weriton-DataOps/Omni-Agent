// EN5.11 · régua das lições (plano r35, linhas 494-499; critérios do 09 na seção 98: A1 a A4, A27 a A29; L1 a L3)
// e o parcial M6 da EN5.4 (04, seção 48). Casas descartáveis em diretório temporário e fixtures fictícias;
// nada da casa real. As asserções invertem as reproduções L1 a L3 do bloco 09, que descreviam o defeito.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { referenciaDaLicao } from '../runtime/aprendizado-resultados.mjs'
import { ativarAprendizadosOperacionais } from '../runtime/automacao-melhorias.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { observarVotoPersonalidade, registrarUltimaRespostaPersonalidade, resumirFeedbackPersonalidade } from '../runtime/feedback-personalidade.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { caminhoDaMemoria, lembrarExplicitamente, lerMemoria, marcarMemoriaObsoleta } from '../runtime/memoria.mjs'
import { lerRecibos, marcarRevertido, vetarRecibo } from '../runtime/recibos-evolucao.mjs'
import { reverterRecibo } from '../runtime/reversao-recibos.mjs'
import { renderPersistentPersonalityDirection, renderTurnPersonalityAdjustment } from '../dist/core/personality/personality.js'

const DIA_MS = 24 * 60 * 60 * 1000

async function apagar(caminho) {
  try {
    await rm(caminho, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  } catch {
    // Sobra pasta temporária; a asserção que importa já falou.
  }
}

async function comCasa(executar) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en511-'))
  try {
    return await executar(casa)
  } finally {
    await apagar(casa)
  }
}

// Mesmo enunciado que observador.mjs propõe quando a resposta do PRÓPRIO assistente tem menos de 90
// caracteres: heurística sobre a própria resposta, sem nenhuma evidência externa (L1).
const AUTODIAGNOSTICO = Object.freeze({
  category: 'conversation-eval',
  destination: 'personality',
  statement: 'Dar respostas concisas com presenca, contexto e uma imagem mental natural quando isso ajudar.'
})
// Correção do dono (origem externa ao assistente): a lição que pode ser ativada sozinha (A2).
const CORRECAO = Object.freeze({
  category: 'owner-correction',
  destination: 'procedure',
  statement: 'Conferir o estado instalado por leitura de volta antes de anunciar a entrega (fixture EN5.11 regua).'
})
const ehLicao = (item) => item.text.startsWith('Lição operacional observada') && item.source === 'runtime-attributed-learning-v1'
const licoesAtivas = (memoria) => memoria.confirmed.filter(ehLicao)
const licoesCandidatas = (memoria) => memoria.candidates.filter(ehLicao)
const recibosDaMemoria = (store, memoryId) => (store.receipts ?? []).filter((item) => item.subjectId === memoryId)

// EN5.11 r2: o produtor real da correção do dono (observarPrompt) manda o projeto que a porta de percepção
// resolveu pelo registro; a fixture manda o mesmo formato. A heurística própria (observarParada) não manda.
const PROJETO_DO_PRODUTOR = 'projeto-ficticio-en511'
async function sinal(casa, entrada, vezes = 1) {
  const comOrigem = entrada.category === 'owner-correction' ? { ...entrada, provenance: { projectId: PROJETO_DO_PRODUTOR } } : entrada
  let resultado
  for (let i = 0; i < vezes; i += 1) resultado = await proporMelhoriaOperacional(casa, comOrigem)
  return resultado.candidate
}

// --- A1 · L1 invertido ------------------------------------------------------------------------------

test('A1 (L1 invertido): heuristica sobre a propria resposta fica hipotese com origem self-heuristic e nunca confirma', () => comCasa(async (casa) => {
  const candidata = await sinal(casa, AUTODIAGNOSTICO, 2)
  assert.equal(candidata.status, 'ready', 'a candidata do 10 segue pronta: o que muda é a memória')
  const ativacao = await ativarAprendizadosOperacionais(casa)
  assert.deepEqual(ativacao.memoryIds, [], 'nenhuma lição é anunciada como aprendida')
  let memoria = await lerMemoria(casa)
  assert.equal(licoesAtivas(memoria).length, 0, 'heurística própria nunca vira memória confirmada (antes: 1 confirmada, global, 0,85)')
  const [hipotese] = licoesCandidatas(memoria)
  assert.ok(hipotese, 'fica registrada como hipótese')
  assert.equal(hipotese.origin, 'self-heuristic', 'com a origem declarada')
  assert.equal(hipotese.validation.status, 'pending', 'pendente de evidência externa')
  assert.ok(hipotese.validation.reasons.includes('requires-external-evidence'))
  assert.notEqual(hipotese.expiresAt, null, 'a hipótese também tem validade')
  // Mais repetição do mesmo sinal e mais prompts não confirmam nem inflam (A1 + A28).
  await sinal(casa, AUTODIAGNOSTICO, 1)
  await ativarAprendizadosOperacionais(casa)
  await ativarAprendizadosOperacionais(casa)
  memoria = await lerMemoria(casa)
  assert.equal(licoesAtivas(memoria).length, 0, 'a terceira ocorrência não confirma')
  assert.equal(licoesCandidatas(memoria).length, 1, 'continua uma hipótese só')
  assert.equal(licoesCandidatas(memoria)[0].occurrences, 1, 'reprocessar não infla a ocorrência')
  assert.equal((await lerRecibos(casa)).receipts.filter((item) => item.kind === 'memory-confirm').length, 0,
    'nada foi confirmado, então nenhum recibo de confirmação')
}))

// --- A2 ---------------------------------------------------------------------------------------------

test('A2: licao ativada nasce com escopo, validade, origem e recibo vetavel; o recibo sai so na transicao', () => comCasa(async (casa) => {
  const candidata = await sinal(casa, CORRECAO, 2)
  const antes = Date.now()
  const ativacao = await ativarAprendizadosOperacionais(casa)
  assert.equal(ativacao.memoryIds.length, 1)
  const [licao] = licoesAtivas(await lerMemoria(casa))
  assert.equal(licao.id, ativacao.memoryIds[0])
  // Escopo (EN5.11 r2, invertido): o projeto que o produtor demonstrou; antes, user por falta de projeto.
  assert.deepEqual(licao.scope, { type: 'project', id: PROJETO_DO_PRODUTOR })
  assert.ok(licao.validation.reasons.includes('lesson-scope:project-of-producer'), 'o motivo do escopo fica escrito')
  // Validade: obrigatória e finita (antes: expiresAt null).
  assert.notEqual(licao.expiresAt, null, 'a lição nasce com validade')
  const validade = Date.parse(licao.expiresAt) - Date.parse(licao.createdAt)
  assert.ok(validade > 80 * DIA_MS && validade <= 90 * DIA_MS + 60_000, `validade de 90 dias (${validade} ms)`)
  assert.ok(Date.parse(licao.createdAt) >= antes - 60_000)
  // Origem: externa ao assistente, com a evidência que a liga à candidata.
  assert.equal(licao.origin, 'owner-signal')
  assert.ok(licao.evidence.some((item) => item.reference === referenciaDaLicao(candidata)), 'evidência de origem pela referência da lição')
  assert.ok(licao.validation.reasons.includes(`candidate:${candidata.id}`))
  assert.ok(licao.validation.reasons.includes(`category:${CORRECAO.category}`))
  // Recibo vetável (antes: 0 recibos).
  let recibos = recibosDaMemoria(await lerRecibos(casa), licao.id)
  assert.equal(recibos.length, 1, 'um recibo da lição')
  assert.equal(recibos[0].kind, 'memory-confirm')
  assert.equal(recibos[0].status, 'active')
  assert.deepEqual(recibos[0].revert, { strategy: 'memory-unconfirm', ref: licao.id })
  // Só a transição grava: o prompt seguinte não duplica o recibo nem renova a validade.
  await ativarAprendizadosOperacionais(casa)
  await ativarAprendizadosOperacionais(casa)
  recibos = recibosDaMemoria(await lerRecibos(casa), licao.id)
  assert.equal(recibos.length, 1, 'o recibo não se repete a cada prompt')
  assert.equal(licoesAtivas(await lerMemoria(casa))[0].expiresAt, licao.expiresAt, 'ativar de novo não renova a validade')
}))

// --- A3 · L2 invertido, A28 e A27 ---------------------------------------------------------------------

test('A3 (L2 invertido): licao marcada obsoleta pelo dono nao volta com sinal novo nem no prompt seguinte', () => comCasa(async (casa) => {
  await sinal(casa, CORRECAO, 2)
  await ativarAprendizadosOperacionais(casa)
  const [antes] = licoesAtivas(await lerMemoria(casa))
  assert.ok(antes)
  await marcarMemoriaObsoleta(casa, antes.id, 'explicit-owner-obsolete')
  assert.equal(licoesAtivas(await lerMemoria(casa)).length, 0)
  // Chega mais um sinal igual e vem o prompt seguinte (antes: a lição voltava com outro ID).
  const reforcada = await sinal(casa, CORRECAO, 1)
  assert.equal(reforcada.occurrences, 3, 'a evidência nova fica na proposta do ciclo')
  const ativacao = await ativarAprendizadosOperacionais(casa)
  assert.deepEqual(ativacao.memoryIds, [], 'nada é anunciado como aprendido')
  const memoria = await lerMemoria(casa)
  assert.equal(licoesAtivas(memoria).length, 0, 'o veto segura: a lição não volta')
  assert.equal(licoesCandidatas(memoria).length, 0, 'e não renasce como memória com outro ID')
  assert.equal(memoria.archive.filter((item) => item.memoryId === antes.id && item.action === 'obsolete').length, 1, 'o veto fica no histórico')
}))

test('A3 pelo recibo: vetar o recibo da licao (memory-unconfirm) segura nas ativacoes seguintes', () => comCasa(async (casa) => {
  await sinal(casa, CORRECAO, 2)
  await ativarAprendizadosOperacionais(casa)
  const [licao] = licoesAtivas(await lerMemoria(casa))
  const [recibo] = recibosDaMemoria(await lerRecibos(casa), licao.id)
  assert.ok(recibo, 'a lição tem recibo para vetar')
  // O mesmo caminho do comando recibo-vetar: veto, reversão da estratégia e fechamento.
  const veto = await vetarRecibo(casa, recibo.id)
  assert.equal(veto.result, 'vetoed')
  const reversao = await reverterRecibo(casa, veto.recibo, {})
  assert.equal(reversao.reverted, true)
  await marcarRevertido(casa, recibo.id)
  await sinal(casa, CORRECAO, 1)
  await ativarAprendizadosOperacionais(casa)
  await ativarAprendizadosOperacionais(casa)
  assert.equal(licoesAtivas(await lerMemoria(casa)).length, 0, 'a lição vetada pelo recibo não volta')
  const ativos = (await lerRecibos(casa)).receipts.filter((item) => item.status === 'active' && item.kind === 'memory-confirm')
  assert.equal(ativos.length, 0, 'nenhum recibo novo de confirmação')
}))

test('A28: replay depois do veto (varios prompts, sem sinal novo) nao reativa nem infla', () => comCasa(async (casa) => {
  await sinal(casa, CORRECAO, 2)
  await ativarAprendizadosOperacionais(casa)
  const [licao] = licoesAtivas(await lerMemoria(casa))
  await marcarMemoriaObsoleta(casa, licao.id, 'explicit-owner-obsolete')
  for (let i = 0; i < 3; i += 1) await ativarAprendizadosOperacionais(casa)
  const memoria = await lerMemoria(casa)
  assert.equal(licoesAtivas(memoria).length + licoesCandidatas(memoria).length, 0, 'o reprocessamento não reativa')
  const daLicao = memoria.archive.filter((item) => item.snapshot?.text === licao.text)
  assert.equal(daLicao.length, 1, 'nenhum registro novo no arquivo: só o veto')
  const candidata = (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.statement === CORRECAO.statement)
  assert.equal(candidata.occurrences, 2, 'ativar não soma ocorrência na proposta')
}))

test('A27: so a decisao expressa do dono reativa a licao vetada; o historico do veto fica', () => comCasa(async (casa) => {
  await sinal(casa, CORRECAO, 2)
  await ativarAprendizadosOperacionais(casa)
  const [licao] = licoesAtivas(await lerMemoria(casa))
  await marcarMemoriaObsoleta(casa, licao.id, 'explicit-owner-obsolete')
  await sinal(casa, CORRECAO, 1)
  await ativarAprendizadosOperacionais(casa)
  // Até aqui o veto segura (A3). O dono decide, de propósito, guardar de novo o mesmo procedimento.
  // EN5.11 r2: o dono guarda no escopo da lição (o do projeto que o produtor demonstrou).
  const doDono = await lembrarExplicitamente(casa, licao.text, 'procedural', licao.scope)
  assert.equal(doDono.result, 'confirmed')
  assert.equal(doDono.memory.source, 'explicit-plugin-command', 'quem reativou foi o comando expresso do dono')
  const ativacao = await ativarAprendizadosOperacionais(casa)
  const memoria = await lerMemoria(casa)
  const ativas = memoria.confirmed.filter((item) => item.text === licao.text)
  assert.equal(ativas.length, 1, 'uma lição vigente, a do dono')
  assert.equal(ativas[0].id, doDono.memory.id)
  assert.deepEqual(ativacao.memoryIds, [doDono.memory.id], 'a ativação cai na memória do dono, sem duplicar')
  assert.ok(memoria.archive.some((item) => item.memoryId === licao.id && item.action === 'obsolete'), 'o histórico do veto fica')
}))

// --- A4 · L3 parte 2 (e parte 1); A29 ---------------------------------------------------------------

const PERSONA = Object.freeze({ personaId: 'omni-persona-v3-candidate', releaseFingerprint: 'a'.repeat(64) })
const responder = (casa, sessionId) => registrarUltimaRespostaPersonalidade(casa, { sessionId, answer: `Resposta ${sessionId}`, ...PERSONA })
const votar = (casa, sessionId, feedback) => observarVotoPersonalidade(casa, { sessionId, origin: 'owner-live', feedback })
const ORDEM_PERMANENTE = 'Sua resposta ficou seca e generica. Mude a entrega e guarde isso como melhoria permanente.'
const ELOGIO = 'Agora sim, essa resposta ficou otima, esse tom funcionou.'

test('A4 (L3 parte 2): diretiva explicita permanente e elogios depois: sem par mude/preserve; conflito resolvido e sinalizado', () => comCasa(async (casa) => {
  await responder(casa, 'neg-explicita')
  await votar(casa, 'neg-explicita', ORDEM_PERMANENTE)
  let ultimo
  for (const s of ['pos-1', 'pos-2', 'pos-3']) {
    await responder(casa, s)
    ultimo = await votar(casa, s, ELOGIO)
  }
  const resumo = await resumirFeedbackPersonalidade(casa)
  const diretivas = resumo.persistentAdjustment.directives
  // Parte 1: a diretiva explícita do dono fica (elogio posterior não revoga ordem do dono).
  assert.ok(diretivas.includes('change-overall-voice'), 'a diretiva explícita permanece')
  // Parte 2: nunca saem ordens opostas da mesma dimensão sem resolução.
  assert.equal(diretivas.includes('preserve-overall-voice'), false, 'o par mude/preserve não sai junto')
  assert.deepEqual(resumo.persistentAdjustment.resolvedConflicts, [{
    dimension: 'overall',
    kept: 'change-overall-voice',
    dropped: 'preserve-overall-voice',
    rule: 'explicit-owner-directive-prevails'
  }], 'a resolução fica sinalizada, com a regra de autoridade')
  const texto = renderPersistentPersonalityDirection(resumo) ?? ''
  // EN5.2 (L3 parte 3): a ordem sai na redação permanente do dicionário único, sem o texto de turno
  // ("mude claramente a entrega anterior", que a base afirmava aqui). Registro: testes/fixadores-de-defeito.json.
  assert.match(texto, /Mude a voz geral de forma perceptivel/)
  assert.doesNotMatch(texto, /entrega anterior/, 'texto de turno fora da regra permanente')
  assert.doesNotMatch(texto, /preserve a voz que acabou de funcionar|Preserve a entrega geral aprovada/, 'o bloco persistente não manda mudar e preservar ao mesmo tempo')
  // O elogio vale no escopo dele: o turno seguinte ao elogio.
  const turno = renderTurnPersonalityAdjustment({ adjustment: ultimo.adjustment, persistentAdjustment: resumo.persistentAdjustment }) ?? ''
  assert.match(turno, /preserve a voz que acabou de funcionar/, 'a aprovação segue valendo para a resposta seguinte')
}))

test('A29 (regressao): um elogio pontual nao revoga a diretiva permanente nem cria direcao nova', () => comCasa(async (casa) => {
  await responder(casa, 'neg-explicita')
  await votar(casa, 'neg-explicita', ORDEM_PERMANENTE)
  await responder(casa, 'pos-1')
  await votar(casa, 'pos-1', ELOGIO)
  const resumo = await resumirFeedbackPersonalidade(casa)
  assert.ok(resumo.persistentAdjustment.directives.includes('change-overall-voice'))
  assert.equal(resumo.persistentAdjustment.directives.includes('preserve-overall-voice'), false, 'um elogio não vira direção')
}))

// --- M6 (EN5.4) pelo caminho real do hook ------------------------------------------------------------

const FORMAS_DE_SESSAO = Object.freeze([
  'Só nesta sessão, prefiro respostas em inglês.',
  'Por enquanto, prefiro respostas em inglês.',
  'Neste chat, prefiro respostas em inglês.',
  'Até eu avisar, quero que você responda em inglês.',
  'Prefiro respostas em inglês durante esta conversa.'
])

async function comCasaDoHook(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en511-hook-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  try {
    return await executar({ env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await apagar(raiz)
  }
}

test('M6 no hook: as cinco formas da fixture ficam so na sessao, com 0 persistencia, sem o sinal estruturado', async () => {
  await comCasaDoHook(async ({ env, casa }) => {
    const session_id = 'sessao-en511-m6'
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' }, env)
    for (const prompt of FORMAS_DE_SESSAO) {
      await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt }, env)
    }
    const memoria = await lerMemoria(casa)
    const duraveis = [...memoria.confirmed, ...memoria.candidates, ...memoria.archive.map((item) => item.snapshot)]
      .filter((item) => /ingl[eê]s/i.test(item?.text ?? ''))
    assert.deepEqual(duraveis.map((item) => item.text), [], '0 memória durável em todas as formas (antes: 4 de 5 confirmadas)')
    const projecao = await readFile(caminhoDaMemoria(casa), 'utf8').catch(() => '')
    assert.equal(/ingl[eê]s/i.test(projecao), false, 'a projeção não traz a frase da sessão')
  })
})
