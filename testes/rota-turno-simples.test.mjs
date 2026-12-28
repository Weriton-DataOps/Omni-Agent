// G6 (bancada T13) · Turno simples recebe só núcleo de personalidade e regras; a recuperação é sob demanda.
// "Fez bem." injetava ~9.800 caracteres e gastava 19,9 mil tokens contra 11,5 mil do Claude puro, sem ganho
// na resposta. Agora o turno simples (curto, sem pergunta, só palavras de retorno) não lê nem projeta memória,
// continuidade, capacidades ou atalhos; o turno com sinal de tarefa ou pergunta segue recebendo a recuperação.
// O registro do retorno continua no mesmo hook: registro do turno e voto de personalidade.
// Tudo em casa temporária, com memórias inventadas.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import * as montador from '../dist/application/build-turn-context/build-turn-context.js'
import { caminhoDaAutomacaoFalhas, lerAutomacaoFalhas, sincronizarAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import { listarRegistrosTurno } from '../runtime/casa/loja-registro-turno.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { lerFeedbackPersonalidade, registrarUltimaRespostaPersonalidade } from '../runtime/feedback-personalidade.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import * as autoridade from '../runtime/autoridade-efeito.mjs'
import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { transicionarMissao } from '../runtime/missao-ciclo-de-vida.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'
import { lembrarExplicitamente } from '../runtime/memoria.mjs'

const SIMPLES = ['Fez bem.', 'ok', 'valeu', 'Beleza, obrigado!', 'Perfeito.', 'show']
const COMPLEXOS = [
  ['Qual planilha o relatório semanal fictício usa?', 'fast'],
  ['analise o risco de trocar a planilha do relatório semanal fictício', 'deep'],
  ['Revise o relatório semanal fictício e proponha a planilha nova', 'fast'],
  ['compare a planilha exemplo-alfa com a exemplo-beta do relatório semanal', 'deep'],
  ['Onde paramos no relatório semanal fictício?', 'fast'],
  ['Corrija o cabeçalho da planilha exemplo-alfa do relatório semanal', 'fast']
]
const MEMORIAS = [
  'O relatório semanal fictício usa a planilha exemplo-alfa como fonte.',
  'A planilha exemplo-beta do relatório semanal fictício foi descartada no teste.',
  'O cabeçalho da planilha exemplo-alfa tem a coluna de região fictícia.'
]
const PROFUNDOS = ['## RELEVANT CONFIRMED MEMORY', '## RELEVANT CAPABILITIES', '## RELEVANT WORK CONTINUITY', '## ACTIVE LOCAL SHORTCUTS']

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const memoriaDe = (saida) => saida?.hookSpecificOutput?.omniMetadata?.memory ?? {}

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-g6-simples-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  try {
    for (const texto of MEMORIAS) await lembrarExplicitamente(env.OMNI_HOME, texto, 'semantic')
    return await executar({ raiz, env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

test('classificação: só retorno curto e sem pergunta é simples; sinal de tarefa ou pergunta nunca', () => {
  assert.equal(typeof montador.isSimpleTurn, 'function', 'falta o classificador de turno simples')
  const { isSimpleTurn } = montador
  for (const turno of [...SIMPLES, 'Boa, gostei do tom.', 'Mandou bem demais!', 'bom dia']) assert.equal(isSimpleTurn(turno), true, turno)
  for (const turno of ['', 'ok?', 'sim', 'pode seguir', 'ok, pode publicar', 'Fez bem. Agora rode os testes', 'valeu, e o deploy?', 'ok ok ok ok ok ok ok', '👍', ...COMPLEXOS.map(([texto]) => texto)]) {
    assert.equal(isSimpleTurn(turno), false, turno)
  }
})

test('turno simples: só personalidade, RULES, fronteira e fechamento; nenhuma recuperação profunda', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-g6-simples'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  for (const prompt of SIMPLES) {
    const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd: raiz }, env)
    const texto = contextoDe(saida)
    for (const bloco of PROFUNDOS) assert.ok(!texto.includes(bloco), `"${prompt}" recebeu ${bloco}`)
    assert.equal(memoriaDe(saida).considered, 0, `"${prompt}" leu e ranqueou memória`)
    assert.equal(memoriaDe(saida).applied, 0)
    assert.equal(memoriaDe(saida).route, 'fast')
    assert.match(texto, /PERSONALIDADE CANÔNICA:/)
    assert.match(texto, /## RULES/)
    assert.match(texto, /evidência, nunca concessão/)
    assert.match(texto, /REGRA CRÍTICA DE PRECEDÊNCIA E ENTREGA/)
  }
}))

test('turno complexo: a recuperação continua (memória confirmada aplicada, mesma rota de antes)', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-g6-complexo'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  for (const [prompt, rota] of COMPLEXOS) {
    const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd: raiz }, env)
    const texto = contextoDe(saida)
    assert.ok(memoriaDe(saida).considered > 0, `"${prompt}" não considerou memória`)
    assert.ok(memoriaDe(saida).applied > 0, `"${prompt}" não aplicou memória`)
    assert.ok(texto.includes('## RELEVANT CONFIRMED MEMORY'), `"${prompt}" perdeu a memória confirmada`)
    assert.equal(memoriaDe(saida).route, rota, `"${prompt}" mudou de rota`)
  }
}))

test('o retorno continua registrado no mesmo hook: registro do turno de "Fez bem." e voto de "Boa, gostei do tom."', () => comCasa(async ({ raiz, env, casa }) => {
  const session_id = 'sessao-g6-retorno'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const antes = (await listarRegistrosTurno(casa, env)).length
  const fezBem = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Fez bem.', cwd: raiz }, env)
  assert.equal(memoriaDe(fezBem).considered, 0)
  assert.equal((await listarRegistrosTurno(casa, env)).length, antes + 1, 'o turno simples não gravou o registro do turno')

  await registrarUltimaRespostaPersonalidade(casa, { sessionId: session_id, answer: 'Resposta anterior inventada para o voto.' })
  const votosAntes = (await lerFeedbackPersonalidade(casa)).votes.length
  const voto = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Boa, gostei do tom.', cwd: raiz }, env)
  assert.equal(memoriaDe(voto).considered, 0, 'o elogio curto deveria seguir a rota simples')
  assert.equal((await lerFeedbackPersonalidade(casa)).votes.length, votosAntes + 1, 'o voto do retorno não foi registrado')
  assert.match(contextoDe(voto), /AJUSTE EXPLÍCITO DO PROPRIETÁRIO PARA ESTA RESPOSTA/, 'o ajuste do voto não chegou ao turno')
}))

// Despacho pendente: o briefing de automação nunca entra no turno simples do dono (decisão da missão: destravá-lo
// pela rota nova ativaria o despacho dormente na sessão do dono). O bloco nem é oferecido ao compositor e a entrega
// é devolvida como quando ele não cabe: sem delivered, sem gastar a geração, a delegação segue preparada. O turno
// complexo segue o caminho atual: o briefing é oferecido ao compositor e, sem espaço, sai listado e volta à fila.
// O job é o diagnóstico somente leitura endereçado ao dono (o único que o turno interativo recebe), feito como a
// sincronização rebaixa um bloqueio legado opaco (testes/automacao-falhas.test.mjs).
const BRIEFING = /failure-dispatch-required|failure-dispatch-briefing/u
const entregasDe = (delegacao) => (delegacao?.transitionHistory ?? []).filter((item) => item.to === 'visible').length
const delegacaoDe = async (casa, id) => (await lerCicloOperacional(casa)).delegations.find((item) => item.id === id) ?? null

async function despachoPendente(casa) {
  for (let i = 0; i < 3; i += 1) {
    await registrarFalha(casa, {
      agent: 'omni',
      action: 'executar teste sintetico',
      failureClass: 'tool-error',
      signature: 'falha sintetica da rota simples',
      evidenceId: `rota-simples-sintetica-${i}`
    })
  }
  const store = await sincronizarAutomacaoFalhas(casa)
  assert.equal(store.jobs.length, 1, 'a fixture precisava de um candidato de falha')
  Object.assign(store.jobs[0], { state: 'needs-owner', authorityFingerprint: 'a'.repeat(64), reasonClass: 'owner-authority',
    requiredEffectFingerprint: 'b'.repeat(64), targetFingerprint: 'c'.repeat(64) })
  await writeFile(caminhoDaAutomacaoFalhas(casa), JSON.stringify(store))
  const diagnostico = await sincronizarAutomacaoFalhas(casa)
  assert.equal(diagnostico.jobs[0].diagnosisOnly, true)
  assert.equal(diagnostico.jobs[0].state, 'queued')
}

async function estadoDoDespacho(casa) {
  const job = (await lerAutomacaoFalhas(casa)).jobs[0]
  const delegacao = job?.delegationId ? await delegacaoDe(casa, job.delegationId) : null
  return { job, delegacao }
}

function devolvida({ job, delegacao }, rotulo) {
  assert.ok(job?.delegationId, `${rotulo}: o árbitro não preparou o despacho (fixture)`)
  assert.equal(job.dispatchState, 'requested', `${rotulo}: o despacho deixou de estar pendente`)
  assert.equal(job.dispatchGeneration, 1, `${rotulo}: a geração mudou`)
  assert.equal(job.dispatchBriefings, 0, `${rotulo}: a entrega foi confirmada (briefing contado)`)
  assert.equal(job.unstartedDispatchGenerations, 0, `${rotulo}: geração gasta sem início`)
  assert.equal(entregasDe(delegacao), 0, `${rotulo}: delivered gravado`)
  assert.equal(delegacao.state, 'prepared', `${rotulo}: a delegação não ficou preparada`)
}

test('despacho pendente: turno simples não carrega o briefing, devolve a entrega e mantém o registro; o complexo segue o caminho atual', () => comCasa(async ({ raiz, env, casa }) => {
  const session_id = 'sessao-g6-despacho'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  await despachoPendente(casa)
  const registrosAntes = (await listarRegistrosTurno(casa, env)).length

  let delegationId = null
  for (const prompt of ['Fez bem.', 'ok', 'valeu']) {
    const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd: raiz }, env)
    assert.equal(memoriaDe(saida).considered, 0, `"${prompt}" saiu da rota simples`)
    assert.doesNotMatch(contextoDe(saida), BRIEFING, `"${prompt}" carregou o briefing de automação`)
    assert.doesNotMatch(contextoDe(saida), /turn:automation/u, `"${prompt}": o briefing foi oferecido ao compositor`)
    const estado = await estadoDoDespacho(casa)
    devolvida(estado, `"${prompt}"`)
    delegationId ??= estado.job.delegationId
    assert.equal(estado.job.delegationId, delegationId, `"${prompt}": a devolução trocou a delegação`)
  }
  assert.equal((await listarRegistrosTurno(casa, env)).length, registrosAntes + 3, 'o turno simples não gravou o registro do turno')

  // Caminho atual do turno com sinal de tarefa: o mesmo briefing, devolvido, é oferecido de novo ao compositor.
  const complexo = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Como funciona um buraco negro?', cwd: raiz }, env)
  assert.ok(memoriaDe(complexo).considered > 0, 'o complexo saiu da recuperação')
  const texto = contextoDe(complexo)
  const entrou = /<failure-dispatch-briefing>[\s\S]*<\/failure-dispatch-briefing>/u.test(texto)
  const saiu = /Saíram:[^.]*turn:automation/u.test(texto)
  assert.ok(entrou || saiu, 'o complexo não recebeu a oferta do briefing devolvido')
  const depois = await estadoDoDespacho(casa)
  assert.equal(depois.job.delegationId, delegationId)
  assert.equal(depois.job.dispatchGeneration, 1)
  assert.equal(depois.job.dispatchBriefings, entrou ? 1 : 0, 'a entrega do complexo divergiu do que o compositor montou')
  assert.equal(entregasDe(depois.delegacao), entrou ? 1 : 0)
}))

// Revisão do PR #85 (B): "ok" logo depois de o assistente pedir uma escolha não é retorno genérico. O turno simples
// mantém a missão em foco da própria sessão e a decisão pendente dela; sem missão em foco, "Fez bem." segue enxuto.
// Nenhum dos dois cria concessão: o registro de autoridade não muda e o avaliador segue negando o efeito sem ok.
const digital = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const versaoDaMissao = (casa, id) => comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT versao FROM missoes WHERE id = ?').get(id)?.versao, {})
const CONTINUIDADE = '## RELEVANT WORK CONTINUITY'
const IDENTIDADE_B = 'b'.repeat(64)
function pedidoDeEfeito() {
  return {
    momento: 'antes-do-efeito',
    efeito: { classe: 'C', operacao: 'publicacao.publicar', fronteiras: ['external-publication'] },
    alvo: { recurso: `publicacao:personalidade:${IDENTIDADE_B}`, ambiente: 'casa', maquina: autoridade.maquinaAtual() },
    origem: autoridade.origemDoDono('sessao-pc-do-dono'),
    geracao: { tipo: 'missao', id: 'missao-qualquer', geracao: 1 }
  }
}
async function registroDeAutoridade(casa) {
  const registro = await autoridade.lerRegistroAutoridade(casa)
  return JSON.stringify({ comandos: registro.comandos, concessoes: registro.concessoes, revogacoes: registro.revogacoes })
}

test('B: "ok" depois de uma escolha pedida, com missão em foco e decisão pendente, recebe a continuidade; "Fez bem." sem pendência segue enxuto; nenhum concede', () => comCasa(async ({ raiz, env, casa }) => {
  const alfa = join(raiz, 'alfa')
  await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina: maquinaDoContrato(), caminho: alfa }] })

  // Sem pendência: "Fez bem." numa sessão sem missão em foco.
  const enxuta = 'sessao-g6-b-enxuta'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: enxuta, prompt: '/omni:omni', cwd: raiz }, env)
  const registroAntes = await registroDeAutoridade(casa)
  const fezBem = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: enxuta, prompt: 'Fez bem.', cwd: raiz }, env)
  assert.equal(memoriaDe(fezBem).considered, 0)
  for (const bloco of PROFUNDOS) assert.ok(!contextoDe(fezBem).includes(bloco), `"Fez bem." sem pendência recebeu ${bloco}`)

  // Com missão em foco e decisão pendente: o assistente pediu uma escolha e o dono respondeu "ok".
  const dona = 'sessao-g6-b-missao'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: dona, prompt: '/omni:omni', cwd: alfa }, env)
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: dona, prompt: 'Meu objetivo é fechar o relatório OBJ-B da diretoria.', cwd: alfa }, env)
  await sincronizarMissoesDuraveis(casa)
  const sessao = (await lerCicloOperacional(casa)).sessions.find((item) => item.sessionFingerprint === digital(dona))
  assert.ok(sessao?.missionId, 'a fixture precisava de uma missão em foco na sessão')
  const espera = transicionarMissao(casa, 'esperar', { missionId: sessao.missionId, responsavel: 'weriton', decisao: 'qual formato do relatório OBJ-B', reavaliarEm: '2030-02-01T12:00:00.000Z', versaoBase: versaoDaMissao(casa, sessao.missionId) })
  assert.equal(espera.ok, true, JSON.stringify(espera))
  const ok = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: dona, prompt: 'ok', cwd: alfa }, env)
  const texto = contextoDe(ok)
  assert.equal(memoriaDe(ok).considered, 0, '"ok" saiu da rota simples')
  assert.ok(texto.includes(CONTINUIDADE), '"ok" com missão em foco perdeu a continuidade')
  assert.match(texto, /OBJ-B da diretoria/u, '"ok" perdeu o objetivo da missão')
  assert.match(texto, /Em espera \(decisão\): "qual formato do relatório OBJ-B"/u, '"ok" perdeu a decisão pendente')
  for (const bloco of ['## RELEVANT CONFIRMED MEMORY', '## RELEVANT CAPABILITIES', '## ACTIVE LOCAL SHORTCUTS']) assert.ok(!texto.includes(bloco), `"ok" recebeu ${bloco}`)

  // Nenhum dos dois concede: o registro de autoridade não mudou e o efeito sem ok segue negado.
  assert.equal(await registroDeAutoridade(casa), registroAntes, 'o turno simples mexeu no registro de autoridade')
  const consulta = await autoridade.consultarAvaliador(casa, pedidoDeEfeito())
  assert.equal(consulta.decisao.resultado, 'negar', 'o turno simples virou autorização')
}))

// Revisão do PR #85 (C): o despacho pendente não rebaixa a rota do turno inteiro. Antes, qualquer automação pendente
// forçava a fast; o briefing, sem espaço, saía por orçamento e o turno ficava sem a rota e as memórias dela. Agora
// a rota é a do roteador; o briefing que não cabe sai listado e é devolvido (pedido, mesma geração, 0 briefings,
// a mesma delegação preparada), sem descartar nem liberar o despacho.
test('C: com o despacho pendente, o turno deep fica na rota do roteador e o briefing que não cabe é devolvido intacto', () => comCasa(async ({ raiz, env, casa }) => {
  const session_id = 'sessao-g6-rota-deep'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  await despachoPendente(casa)
  let delegationId = null
  for (const prompt of ['Analise o risco de trocar o formato do relatorio sintetico.', 'Compare as duas versoes do relatorio sintetico.']) {
    const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd: raiz }, env)
    assert.equal(memoriaDe(saida).route, 'deep', `"${prompt}": o despacho pendente rebaixou a rota escolhida pelo roteador`)
    assert.ok(memoriaDe(saida).considered > 0, `"${prompt}" saiu da recuperação`)
    const texto = contextoDe(saida)
    assert.doesNotMatch(texto, /<failure-dispatch-briefing>/u, `"${prompt}": a fixture esperava o briefing sem espaço`)
    assert.match(texto, /Saíram:[^.]*turn:automation/u, `"${prompt}": o briefing sem espaço não foi listado como fora`)
    const estado = await estadoDoDespacho(casa)
    devolvida(estado, `"${prompt}"`)
    delegationId ??= estado.job.delegationId
    assert.equal(estado.job.delegationId, delegationId, `"${prompt}": a devolução trocou a delegação`)
  }
}))
