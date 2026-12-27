// EN5.11 r2 · duas lacunas do A2 apontadas na revisão de cfe50d2 (plano r35, linhas 494-499; 09, seção 98, A2:
// "lição ativada automaticamente nasce com escopo (projeto ou missão, quando houver), validade, evidência de
// origem e recibo vetável"). Casas descartáveis em diretório temporário; nada da casa real.
// 1) Escopo: ausência de identidade não prova lição global. O contexto do produtor (o projeto que a porta de
//    percepção resolveu pelo registro) viaja na candidata; escopo ambíguo fica fora da recuperação; global só
//    quando demonstrado (o voto do dono sobre a persona, cuja continuidade não tem projeto).
// 2) Recibo antes do efeito: nenhuma lição nova entra em recuperação sem recibo vetável; falha do ledger deixa a
//    lição pendente (não confirmada) até o recibo existir; dois fluxos concorrentes não duplicam o recibo.
// 3) Validade: o padrão de 90 dias fica, documentado, e a política é parâmetro.
// Só identidades que o chamador real tem: IDs do registro de projetos (registrarProjeto) e a persona ativa.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { aprenderMelhoria, VALIDADE_DA_LICAO_MS } from '../runtime/aprendizado-resultados.mjs'
import { ativarAprendizadosOperacionais } from '../runtime/automacao-melhorias.mjs'
import { lerDegradacoes } from '../runtime/casa/degradacoes.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { caminhoDosRecibos, lerRecibos, marcarRevertido, vetarRecibo } from '../runtime/recibos-evolucao.mjs'
import { reverterRecibo } from '../runtime/reversao-recibos.mjs'

const DIA_MS = 24 * 60 * 60 * 1000
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''

async function apagar(caminho) {
  try {
    await rm(caminho, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  } catch {
    // Sobra pasta temporária; a asserção que importa já falou.
  }
}

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en511r2-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA, OMNI_CASA_BANCO: process.env.OMNI_CASA_BANCO }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  delete process.env.OMNI_CASA_BANCO
  try {
    return await executar({ raiz, env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await apagar(raiz)
  }
}

// Dois projetos no registro da casa, como o dono os cadastra. O ID vem do registro, não do teste.
async function registrarDoisProjetos(casa, raiz) {
  const maquina = maquinaDoContrato()
  const dirs = { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta'), solto: join(raiz, 'pasta-sem-registro') }
  const alfa = await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina, caminho: dirs.alfa }] })
  const beta = await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina, caminho: dirs.beta }] })
  return { dirs, ids: { alfa: alfa.projeto?.id ?? alfa.id, beta: beta.projeto?.id ?? beta.id } }
}

async function turno(env, session_id, cwd, prompt, opcoes) {
  return tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
}

async function sessaoComPedido(env, session_id, cwd, prompt) {
  await turno(env, session_id, cwd, '/omni:omni')
  return turno(env, session_id, cwd, prompt)
}

// A correção do dono que o observador reconhece (task-not-started) e o enunciado fixo que ela propõe.
const CORRECAO_DO_DONO = 'Voce nao rodou a conferencia do relatorio de novo, tive que insistir.'
const LICAO_DA_CORRECAO = 'Lição operacional observada: Depois de preparar uma tarefa, iniciar o executor'
const CONSULTA_DA_CORRECAO = 'como iniciar o executor, observar o estado e retornar a evidencia da conclusao da tarefa?'
const ENUNCIADO_DA_CORRECAO = 'Depois de preparar uma tarefa, iniciar o executor, observar o estado e retornar a evidencia da conclusao.'

const ehLicao = (item) => item.text.startsWith('Lição operacional observada') && item.source === 'runtime-attributed-learning-v1'
const licoesConfirmadas = (memoria, trecho) => memoria.confirmed.filter((item) => ehLicao(item) && item.text.includes(trecho))
const licoesPendentes = (memoria, trecho) => memoria.candidates.filter((item) => ehLicao(item) && item.text.includes(trecho))
const recibosDe = (store, memoryId) => store.receipts.filter((item) => item.kind === 'memory-confirm' && item.revert?.ref === memoryId)

// --- 1 · Escopo ---------------------------------------------------------------------------------------

test('escopo pelo caminho real: licao da correcao do dono em Alfa tem escopo de Alfa e nao e recuperada em Beta', { timeout: 120_000 }, () => comCasa(async ({ raiz, env, casa }) => {
  const { dirs, ids } = await registrarDoisProjetos(casa, raiz)
  assert.match(ids.alfa, /^projeto-/, 'o ID é o do registro')
  await sessaoComPedido(env, 'sessao-alfa-1', dirs.alfa, CORRECAO_DO_DONO)
  await sessaoComPedido(env, 'sessao-alfa-2', dirs.alfa, CORRECAO_DO_DONO)
  const candidata = (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.statement === ENUNCIADO_DA_CORRECAO)
  assert.equal(candidata?.status, 'ready', 'duas correções do dono deixam a candidata pronta')
  const [licao] = licoesConfirmadas(await lerMemoria(casa), ENUNCIADO_DA_CORRECAO.slice(0, 40))
  assert.ok(licao, 'a lição de Alfa é aprendida')
  assert.deepEqual(licao.scope, { type: 'project', id: ids.alfa }, 'o escopo é o projeto que o produtor resolveu (antes: user, global)')
  assert.equal(licao.validation.reasons.includes('lesson-scope:user-no-project-in-candidate'), false, 'ausência de identidade não vira escopo do dono')
  // Recuperação: no turno de Beta a lição de Alfa não entra; no turno de Alfa entra.
  await turno(env, 'sessao-beta-1', dirs.beta, '/omni:omni')
  const emBeta = contextoDe(await turno(env, 'sessao-beta-1', dirs.beta, CONSULTA_DA_CORRECAO, { contextOnly: true }))
  assert.ok(emBeta.length > 0, 'o turno de Beta entrega contexto')
  assert.equal(emBeta.includes(LICAO_DA_CORRECAO), false, 'a lição de Alfa vazou para o turno de Beta')
  await turno(env, 'sessao-alfa-3', dirs.alfa, '/omni:omni')
  const emAlfa = contextoDe(await turno(env, 'sessao-alfa-3', dirs.alfa, CONSULTA_DA_CORRECAO, { contextOnly: true }))
  assert.ok(emAlfa.includes(LICAO_DA_CORRECAO), 'a lição de Alfa é recuperada no turno de Alfa')
}))

// Cada cenário numa casa própria: a correção do dono tem enunciado fixo, então duas ocorrências na mesma casa
// somam na mesma candidata.
const CENARIOS_AMBIGUOS = Object.freeze([
  ['Alfa e Beta', ['alfa', 'beta']],
  ['pasta sem registro, duas vezes', ['solto', 'solto']],
  ['Alfa e pasta sem registro', ['alfa', 'solto']]
])

for (const [nome, pastas] of CENARIOS_AMBIGUOS) {
  test(`escopo ambiguo fica fora da recuperacao: ${nome}`, { timeout: 120_000 }, () => comCasa(async ({ raiz, env, casa }) => {
    const { dirs } = await registrarDoisProjetos(casa, raiz)
    for (const [indice, pasta] of pastas.entries()) await sessaoComPedido(env, `sessao-${pasta}-${indice}`, dirs[pasta], CORRECAO_DO_DONO)
    const memoria = await lerMemoria(casa)
    assert.deepEqual(licoesConfirmadas(memoria, ENUNCIADO_DA_CORRECAO.slice(0, 40)).map((item) => item.scope), [],
      `${nome}: escopo não demonstrado, nenhuma lição confirmada (antes: uma, global)`)
    assert.equal(licoesPendentes(memoria, ENUNCIADO_DA_CORRECAO.slice(0, 40)).length, 0, 'nem pendente com escopo inventado')
    const candidata = (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.statement === ENUNCIADO_DA_CORRECAO)
    assert.equal(candidata.status, 'ready', 'a candidata segue no ciclo, à espera de identidade')
    const ativacao = await ativarAprendizadosOperacionais(casa)
    assert.deepEqual(ativacao.memoryIds, [], 'a ativação seguinte também não anuncia lição ambígua')
    const texto = contextoDe(await turno(env, `sessao-${pastas[0]}-0`, dirs[pastas[0]], CONSULTA_DA_CORRECAO, { contextOnly: true }))
    assert.equal(texto.includes(LICAO_DA_CORRECAO), false, 'a lição ambígua não é recuperada')
  }))
}

test('licao realmente global: o voto do dono sobre a persona vira licao do dono, recuperada em qualquer projeto', { timeout: 120_000 }, () => comCasa(async ({ raiz, env, casa }) => {
  const { dirs } = await registrarDoisProjetos(casa, raiz)
  const RESPOSTA = 'Segue o resumo do fechamento: os tres relatorios conferem com a base e o painel foi atualizado com os numeros do dia, sem pendencias abertas.'
  const VOTO = 'Esse tom ficou seco demais.'
  // Dois votos do dono em respostas diferentes, um em cada projeto (Stop grava a resposta, o prompt vota nela).
  for (const [sessao, cwd] of [['sessao-alfa-voto', dirs.alfa], ['sessao-beta-voto', dirs.beta]]) {
    await turno(env, sessao, cwd, '/omni:omni')
    await tratarHook({ hook_event_name: 'Stop', session_id: sessao, cwd, last_assistant_message: `${RESPOSTA} (${sessao})` }, env)
    await turno(env, sessao, cwd, VOTO)
  }
  const ENUNCIADO_TOM = 'Dar mais calor e presenca ao tom seco'
  const candidata = (await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.statement.startsWith(ENUNCIADO_TOM))
  assert.equal(candidata?.status, 'ready', 'dois votos do dono deixam a candidata da persona pronta')
  const [licao] = licoesConfirmadas(await lerMemoria(casa), ENUNCIADO_TOM)
  assert.ok(licao, 'a lição da persona é aprendida, apesar de os votos virem de projetos diferentes')
  assert.deepEqual(licao.scope, { type: 'user' }, 'a persona não tem projeto: a lição é do dono')
  const consulta = 'como deixar o tom menos seco, com mais calor e presenca na resposta?'
  for (const [sessao, cwd] of [['sessao-beta-2', dirs.beta], ['sessao-solta', dirs.solto]]) {
    await turno(env, sessao, cwd, '/omni:omni')
    const texto = contextoDe(await turno(env, sessao, cwd, consulta, { contextOnly: true }))
    assert.ok(texto.includes(`Lição operacional observada: ${ENUNCIADO_TOM}`), `a lição global é recuperada em ${sessao}`)
  }
}))

// --- 2 · Recibo antes do efeito ---------------------------------------------------------------------------

// Ledger de recibos indisponível para escrita: a trava dele é uma pasta, que nenhum escritor consegue abrir nem
// varrer como trava morta (registrarRecibo esgota as 40 tentativas e lança). A leitura segue funcionando.
async function derrubarLedger(casa) {
  await mkdir(join(join(caminhoDosRecibos(casa), '..'), 'evolution-receipts.lock'), { recursive: true })
}
async function religarLedger(casa) {
  await rm(join(join(caminhoDosRecibos(casa), '..'), 'evolution-receipts.lock'), { recursive: true, force: true })
}

test('recibo antes do efeito pelo caminho real: ledger fora deixa a licao pendente e fora do turno; volta com o recibo', { timeout: 180_000 }, () => comCasa(async ({ raiz, env, casa }) => {
  const { dirs } = await registrarDoisProjetos(casa, raiz)
  await derrubarLedger(casa)
  await sessaoComPedido(env, 'sessao-alfa-1', dirs.alfa, CORRECAO_DO_DONO)
  await sessaoComPedido(env, 'sessao-alfa-2', dirs.alfa, CORRECAO_DO_DONO)
  let memoria = await lerMemoria(casa)
  assert.equal(licoesConfirmadas(memoria, ENUNCIADO_DA_CORRECAO.slice(0, 40)).length, 0,
    'sem recibo, a lição não pode estar confirmada (antes: confirmada sem recibo)')
  const [pendente] = licoesPendentes(memoria, ENUNCIADO_DA_CORRECAO.slice(0, 40))
  assert.ok(pendente, 'a lição fica registrada como pendente')
  assert.equal(pendente.validation.status, 'pending')
  assert.ok(pendente.validation.reasons.includes('awaiting-veto-receipt'), 'com o motivo: espera o recibo vetável')
  assert.equal(recibosDe(await lerRecibos(casa), pendente.id).length, 0, 'e de fato não há recibo')
  const degradacoes = await lerDegradacoes(casa)
  assert.ok(degradacoes.operacoes.some((item) => item.operacao === 'aprendizado.recibo-licao'), 'a falha do ledger fica nas degradações')
  const semRecibo = await ativarAprendizadosOperacionais(casa)
  assert.deepEqual(semRecibo.memoryIds, [], 'sem recibo, a ativação não anuncia a lição como aprendida')
  assert.equal(licoesConfirmadas(await lerMemoria(casa), ENUNCIADO_DA_CORRECAO.slice(0, 40)).length, 0, 'nem a ativação direta confirma')
  const fora = contextoDe(await turno(env, 'sessao-alfa-2', dirs.alfa, CONSULTA_DA_CORRECAO, { contextOnly: true }))
  assert.equal(fora.includes(LICAO_DA_CORRECAO), false, 'a lição sem recibo não entra no turno')
  // O ledger volta: o prompt seguinte grava o recibo e só então confirma.
  await religarLedger(casa)
  await turno(env, 'sessao-alfa-2', dirs.alfa, 'seguimos com o fechamento do relatorio')
  memoria = await lerMemoria(casa)
  const [confirmada] = licoesConfirmadas(memoria, ENUNCIADO_DA_CORRECAO.slice(0, 40))
  assert.ok(confirmada, 'com o recibo, a lição é confirmada')
  assert.equal(confirmada.id, pendente.id, 'a mesma lição, sem outro ID')
  const recibos = recibosDe(await lerRecibos(casa), confirmada.id)
  assert.equal(recibos.length, 1, 'um recibo vetável')
  assert.ok(confirmada.validation.reasons.includes(`veto-receipt:${recibos[0].id}`), 'a confirmação cita o recibo')
  assert.equal(confirmada.validation.reasons.includes('awaiting-veto-receipt'), false)
  const dentro = contextoDe(await turno(env, 'sessao-alfa-2', dirs.alfa, CONSULTA_DA_CORRECAO, { contextOnly: true }))
  assert.ok(dentro.includes(LICAO_DA_CORRECAO), 'só agora a lição entra no turno')
}))

// A mesma entrada que observarPrompt manda quando a porta resolve o projeto (provenance.projectId do registro).
async function candidataDoProdutor(casa, projectId, statement) {
  let resultado
  for (let i = 0; i < 2; i += 1) {
    resultado = await proporMelhoriaOperacional(casa, { category: 'owner-correction', destination: 'procedure', statement, provenance: { projectId } })
  }
  return resultado.candidate
}

test('ledger fora com tres licoes novas: todas pendentes, nenhuma anunciada, e uma espera da trava so por ativacao', { timeout: 60_000 }, () => comCasa(async ({ raiz, casa }) => {
  const { ids } = await registrarDoisProjetos(casa, raiz)
  const enunciados = [1, 2, 3].map((n) => `Conferir a leitura de volta da etapa ${n} antes de anunciar a entrega (ledger fora).`)
  for (const statement of enunciados) await candidataDoProdutor(casa, ids.alfa, statement)
  await derrubarLedger(casa)
  try {
    const ativacao = await ativarAprendizadosOperacionais(casa)
    assert.deepEqual(ativacao.memoryIds, [], 'nenhuma lição sem recibo é anunciada')
    const memoria = await lerMemoria(casa)
    for (const statement of enunciados) {
      assert.equal(licoesConfirmadas(memoria, statement.slice(0, 50)).length, 0, 'nenhuma confirmada sem recibo')
      assert.equal(licoesPendentes(memoria, statement.slice(0, 50)).length, 1, 'cada uma fica pendente')
    }
    const falha = (await lerDegradacoes(casa)).operacoes.find((item) => item.operacao === 'aprendizado.recibo-licao')
    assert.equal(falha?.total, 1, 'a primeira falha do ledger vale para o resto da ativação (o hook tem 10 s)')
  } finally {
    await religarLedger(casa)
  }
  const depois = await ativarAprendizadosOperacionais(casa)
  assert.equal(depois.memoryIds.length, 3, 'com o ledger de volta, as três ganham recibo e são confirmadas')
  assert.equal((await lerRecibos(casa)).receipts.filter((item) => item.kind === 'memory-confirm').length, 3)
}))

test('veto do recibo entre o recibo e a confirmacao segura: a licao pendente sai e nao e anunciada nem volta', { timeout: 60_000 }, () => comCasa(async ({ raiz, casa }) => {
  const { ids } = await registrarDoisProjetos(casa, raiz)
  const statement = 'Conferir a leitura de volta antes de anunciar a entrega (veto entre recibo e confirmacao).'
  await candidataDoProdutor(casa, ids.alfa, statement)
  let vetou = null
  const ativacao = await ativarAprendizadosOperacionais(casa, {
    aoAtivar: async ({ stage, recibo }) => {
      if (stage !== 'after-receipt' || vetou) return
      // O mesmo caminho do comando recibo-vetar: veto, reversão da estratégia (memory-unconfirm) e fechamento.
      const veto = await vetarRecibo(casa, recibo.id)
      const reversao = await reverterRecibo(casa, veto.recibo, {})
      await marcarRevertido(casa, recibo.id)
      vetou = reversao
    }
  })
  assert.ok(vetou?.reverted, 'o veto chegou entre o recibo e a confirmação e a reversão rodou')
  assert.deepEqual(ativacao.memoryIds, [], 'a lição vetada antes de valer não é anunciada')
  let memoria = await lerMemoria(casa)
  assert.equal(licoesConfirmadas(memoria, statement.slice(0, 50)).length, 0, 'nem confirmada')
  assert.equal(licoesPendentes(memoria, statement.slice(0, 50)).length, 0, 'nem pendente')
  await ativarAprendizadosOperacionais(casa)
  memoria = await lerMemoria(casa)
  assert.equal(licoesConfirmadas(memoria, statement.slice(0, 50)).length + licoesPendentes(memoria, statement.slice(0, 50)).length, 0,
    'a ativação seguinte não a traz de volta (o veto segura)')
}))

function barreira(estagio) {
  let liberar
  const ambos = new Promise((resolver) => { liberar = resolver })
  let chegaram = 0
  return async ({ stage }) => {
    if (stage !== estagio) return
    chegaram += 1
    if (chegaram === 2) liberar()
    await ambos
  }
}

for (const estagio of ['before-effect', 'after-record']) {
  test(`dois fluxos concorrentes (encontro em ${estagio}) gravam um recibo so e uma licao so`, { timeout: 60_000 }, () => comCasa(async ({ raiz, casa }) => {
    const { ids } = await registrarDoisProjetos(casa, raiz)
    const statement = `Conferir o estado instalado por leitura de volta antes de anunciar a entrega (concorrencia ${estagio}).`
    const candidata = await candidataDoProdutor(casa, ids.alfa, statement)
    assert.equal(candidata.status, 'ready')
    const encontro = barreira(estagio)
    const [um, dois] = await Promise.all([
      ativarAprendizadosOperacionais(casa, { aoAtivar: encontro }),
      ativarAprendizadosOperacionais(casa, { aoAtivar: encontro })
    ])
    const memoria = await lerMemoria(casa)
    const licoes = licoesConfirmadas(memoria, statement.slice(0, 50))
    assert.equal(licoes.length, 1, 'uma lição só')
    const recibos = (await lerRecibos(casa)).receipts.filter((item) => item.kind === 'memory-confirm')
    assert.equal(recibos.length, 1, `um recibo só (${recibos.length})`)
    assert.equal(recibos[0].revert.ref, licoes[0].id)
    assert.deepEqual([...new Set([...um.memoryIds, ...dois.memoryIds])], [licoes[0].id], 'os dois fluxos falam da mesma lição')
  }))
}

// --- 3 · Validade ----------------------------------------------------------------------------------------

test('validade: padrao documentado de 90 dias e politica por parametro; valor invalido recusado', () => comCasa(async ({ raiz, casa }) => {
  const { ids } = await registrarDoisProjetos(casa, raiz)
  assert.equal(VALIDADE_DA_LICAO_MS, 90 * DIA_MS, 'o padrão não muda')
  const padrao = await candidataDoProdutor(casa, ids.alfa, 'Conferir a leitura de volta antes de anunciar a entrega (validade padrao).')
  await ativarAprendizadosOperacionais(casa)
  const [comPadrao] = licoesConfirmadas(await lerMemoria(casa), '(validade padrao)')
  const dias = (item) => (Date.parse(item.expiresAt) - Date.parse(item.createdAt)) / DIA_MS
  assert.ok(Math.abs(dias(comPadrao) - 90) < 0.01, `padrão de 90 dias (${dias(comPadrao)})`)
  assert.ok(padrao)
  await candidataDoProdutor(casa, ids.alfa, 'Conferir a leitura de volta antes de anunciar a entrega (validade curta).')
  await ativarAprendizadosOperacionais(casa, { validadeLicaoMs: 30 * DIA_MS })
  const [curta] = licoesConfirmadas(await lerMemoria(casa), '(validade curta)')
  assert.ok(curta, 'a lição com política própria é aprendida')
  assert.ok(Math.abs(dias(curta) - 30) < 0.01, `a política vem do parâmetro (${dias(curta)})`)
  const invalida = await candidataDoProdutor(casa, ids.alfa, 'Conferir a leitura de volta antes de anunciar a entrega (validade invalida).')
  for (const validadeMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(aprenderMelhoria(casa, invalida, { validadeMs }), /validade/i, `validade ${validadeMs} recusada`)
  }
  assert.equal(licoesConfirmadas(await lerMemoria(casa), '(validade invalida)').length, 0, 'nada gravado com validade inválida')
}))
