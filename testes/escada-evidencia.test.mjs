// EN5.15 · Escada única de evidência e classes de falha (r34/r35: 81, 84, 87 e 96.1; AC04, AC20,
// AC42). Corrigido nesta entrega: Q10 a Q12 (classes de falha, P7 do 02), Q20 (proporção) e Q23 (sem
// alerta redundante, sem perder achado). Rodada 2 (AC42): Q7 (interrompido é retomada), Q8 (subagente em
// curso é em andamento), Q9 (teste nomeado no critério), Q13 (portão de parada declarado), Q16 (orçamento
// de estratégias) e Q24 (auditor do Desktop fora do caminho ativo). Tudo em casa temporária, com dados fictícios.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  CLASSES_EFEITO,
  CLASSES_FALHA,
  CLASSE_DO_ACHADO,
  DEGRAUS,
  REGRA_CLASSES,
  VEREDITOS,
  classeDaFalhaDeComponente,
  causaDeExecucaoDemonstrada,
  classeDaFalhaOperacional,
  classificarEfeito,
  classificarFalha,
  documentoDaEscada,
  ehClasseFalha,
  licaoPermitida,
  vereditoDaEscada
} from '../runtime/fundacao/escada-evidencia.mjs'
import { ESTADOS } from '../runtime/fundacao/estados.mjs'
import { pastaDoBanco, registrarDegradacao } from '../runtime/casa/banco.mjs'
import {
  abrirTurnoAuditoria,
  auditarParada,
  caminhoDaAuditoriaAutocorrecao,
  lerAuditoriaAutocorrecao,
  registrarAcaoAuditoria,
  registrarDelegacaoAuditoria
} from '../runtime/auditoria-autocorrecao.mjs'
import { classificarAchadoTurnoAuditoria } from '../runtime/auditoria-sistema.mjs'
import {
  bloquearAutomacaoFalha,
  confirmarInicioAutomacaoFalha,
  diagnosticarAutomacaoFalhas,
  lerAutomacaoFalhas,
  prepararDespachoAutomaticoFalha,
  sincronizarAutomacaoFalhas
} from '../runtime/automacao-falhas.mjs'
import { varrerAtividadesDoDia } from '../runtime/varredura-diaria.mjs'
import { CONTRATO_PORTA_DELEGACAO, receberEventoDelegacao } from '../runtime/porta-delegacao.mjs'
import { observarFerramenta } from '../runtime/observador.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { avisoDeDegradacao, saidaDaParada, tratarHook } from '../runtime/hook-contexto.mjs'
import { EVIDENCE_BOUNDARY_RULE } from '../dist/application/build-turn-context/build-hook-context.js'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { caminhoDoRegistroProjetos, registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { gravarTranscritoSubagente } from './fixtures/transcrito-subagente.mjs'

const lerJson = async (...partes) => JSON.parse(await readFile(new URL(`../${partes.join('/')}`, import.meta.url), 'utf8'))
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''

async function comRaiz(executar, prefixo = 'omni-en515-') {
  const raiz = await mkdtemp(join(tmpdir(), prefixo))
  try {
    return await executar(raiz)
  } finally {
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

// Casa isolada também no processo (o hook resolve a casa pelo ambiente em alguns caminhos).
async function comCasa(executar) {
  return comRaiz(async (raiz) => {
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
    }
  })
}

// ---------------------------------------------------------------------------------------------
// 81 e 96.1 · a escada única

test('paridade: contratos/fundacao/escada-evidencia.json é exatamente o contrato do módulo puro', async () => {
  assert.deepEqual(await lerJson('contratos', 'fundacao', 'escada-evidencia.json'), JSON.parse(JSON.stringify(documentoDaEscada())))
})

test('81: quatro degraus, um eixo de autoridade à parte; os degraus 1 e 3 são os estados relatado e verificado da fundação', () => {
  assert.deepEqual(DEGRAUS.map((item) => item.degrau), [1, 2, 3, 4])
  assert.equal(DEGRAUS[0].estado, 'relatado')
  assert.equal(DEGRAUS[2].estado, 'verificado')
  // a máquina de estados única já diz que relatado é o degrau 1 e verificado o degrau 3
  assert.match(ESTADOS.relatado.dono, /degrau 1/)
  assert.match(ESTADOS.verificado.dono, /degrau 3/)
  assert.deepEqual([...VEREDITOS], ['verificado', 'nao-verificado', 'incerto', 'falhou'])
})

test('81: veredito sem atalho; aprovação do dono não comprova efeito', () => {
  assert.equal(vereditoDaEscada({ degrau: 1 }), 'nao-verificado', 'autorrelato só abre a verificação')
  assert.equal(vereditoDaEscada({ degrau: 1, efeitoExterno: true }), 'incerto', 'efeito externo sem prova é incerto')
  assert.equal(vereditoDaEscada({ degrau: 2, criterioPrevio: true, leituraConfere: true }), 'nao-verificado', 'estado do job não é prova')
  assert.equal(vereditoDaEscada({ degrau: 3, leituraConfere: true }), 'nao-verificado', 'leitura sem critério declarado antes não verifica')
  assert.equal(vereditoDaEscada({ degrau: 3, criterioPrevio: true, leituraConfere: true }), 'verificado')
  assert.equal(vereditoDaEscada({ degrau: 3, criterioPrevio: true, leituraConfere: true, contradito: true }), 'falhou')
  assert.equal(vereditoDaEscada({ degrau: 1, aprovacaoDoDono: true }), 'nao-verificado', 'a aprovação decide se podia, não se aconteceu')
})

test('96.1: as seis classes mapeadas a degrau e veredito da escada', () => {
  assert.deepEqual(Object.keys(CLASSES_EFEITO), ['comprovada', 'util-nao-testada', 'oportunidade-insuficiente', 'sem-efeito', 'regressao', 'revogada-ou-substituida'])
  assert.deepEqual(CLASSES_EFEITO.comprovada, { degrau: 4, veredito: 'verificado' })
  assert.deepEqual(CLASSES_EFEITO['util-nao-testada'], { degrau: 3, veredito: 'nao-verificado' })
  assert.deepEqual(CLASSES_EFEITO['oportunidade-insuficiente'], { degrau: 3, veredito: 'nao-verificado' })
  assert.deepEqual(CLASSES_EFEITO['sem-efeito'], { degrau: 4, veredito: 'falhou' })
  assert.deepEqual(CLASSES_EFEITO.regressao, { degrau: 4, veredito: 'falhou' })
  assert.deepEqual(CLASSES_EFEITO['revogada-ou-substituida'], { degrau: null, veredito: null })
})

test('96.1: classificação do efeito com critério prévio, oportunidade e janela de carregamento', () => {
  const base = { carregada: true, criterioPrevio: true, oportunidades: 3 }
  assert.equal(classificarEfeito({ ...base, carregada: false, resultado: 'melhorou' }).motivo, 'fora-da-janela', 'não carregada não entra na janela (V23)')
  assert.equal(classificarEfeito({ ...base, criterioPrevio: false, resultado: 'melhorou' }).classe, 'util-nao-testada', 'sem critério fixado antes não há prova')
  assert.equal(classificarEfeito({ ...base, oportunidades: 1, resultado: 'piorou' }).classe, 'oportunidade-insuficiente', 'falha isolada não prova regressão')
  assert.equal(classificarEfeito({ ...base, resultado: 'melhorou' }).classe, 'comprovada')
  assert.equal(classificarEfeito({ ...base, resultado: 'parcial' }).parcial, true, 'redução sem eliminação é efeito parcial')
  assert.equal(classificarEfeito({ ...base, resultado: 'igual' }).classe, 'sem-efeito')
  assert.equal(classificarEfeito({ ...base, resultado: 'piorou' }).classe, 'regressao')
  assert.equal(classificarEfeito({ ...base, revogada: true, resultado: 'melhorou' }).classe, 'revogada-ou-substituida')
  assert.equal(classificarEfeito({ ...base, resultado: 'piorou' }).veredito, 'falhou')
})

// ---------------------------------------------------------------------------------------------
// 84 · as seis classes de falha

test('84: seis classes de falha; ferramenta, contexto e diagnóstico não geram lição de comportamento', () => {
  assert.deepEqual(Object.keys(CLASSES_FALHA), ['ferramenta', 'contexto', 'execucao', 'diagnostico', 'validacao', 'comportamento'])
  assert.deepEqual(Object.keys(CLASSES_FALHA).filter(licaoPermitida), ['execucao', 'validacao', 'comportamento'])
  assert.equal(ehClasseFalha('toString'), false, 'chave herdada não vira classe')
  assert.equal(classeDaFalhaOperacional('toString'), 'diagnostico')
  assert.equal(licaoPermitida('constructor'), false)
})

test('Q10: permissão negada e tempo esgotado são classe ferramenta (ambiente), sem lição; correção do dono é comportamento', () => {
  for (const operacional of ['timeout', 'permission', 'dependency', 'environment']) {
    assert.equal(classeDaFalhaOperacional(operacional), 'ferramenta', operacional)
    assert.equal(classificarFalha({ origem: 'teste', failureClass: operacional }).geraLicao, false, operacional)
  }
  assert.equal(classeDaFalhaOperacional('logic'), 'comportamento')
  // r3: tool-error genérico sem causa demonstrada é diagnóstico (regra v2)
  assert.equal(classeDaFalhaOperacional('tool-error'), 'diagnostico')
  assert.equal(classeDaFalhaOperacional('unknown'), 'diagnostico')
})

test('Q12: a classe de componente sai do tipo e do código do erro; a falha classificada não leva a mensagem crua', () => {
  const comCodigo = (code, mensagem = 'x') => Object.assign(new Error(mensagem), { code })
  assert.equal(classeDaFalhaDeComponente(comCodigo('SQLITE_BUSY')), 'ferramenta')
  assert.equal(classeDaFalhaDeComponente(comCodigo('OMNI_REGISTRO_FALHAS_TRAVA_OCUPADA')), 'ferramenta')
  assert.equal(classeDaFalhaDeComponente(comCodigo('OMNI_BANCO_COM_CONEXAO')), 'ferramenta')
  assert.equal(classeDaFalhaDeComponente(comCodigo('ERR_SQLITE_ERROR', 'database is locked')), 'ferramenta')
  assert.equal(classeDaFalhaDeComponente({ message: 'Error/ETIMEDOUT' }), 'ferramenta')
  assert.equal(classeDaFalhaDeComponente(comCodigo('OMNI_PROJETOS_FORA_DO_CONTRATO')), 'contexto')
  assert.equal(classeDaFalhaDeComponente(comCodigo('OMNI_FALHAS_CONTRATO_FUTURO')), 'contexto')
  assert.equal(classeDaFalhaDeComponente(comCodigo('ENOENT')), 'contexto')
  let quebra
  try { JSON.parse('{"segredo-ficticio": ') } catch (erro) { quebra = erro }
  assert.equal(classeDaFalhaDeComponente(quebra), 'contexto')
  assert.equal(classeDaFalhaDeComponente(new TypeError('x is not a function')), 'execucao')
  assert.equal(classeDaFalhaDeComponente(new Error('falha sem codigo')), 'execucao')

  const classificada = classificarFalha({ origem: 'hook', componente: 'percepcao-projeto', erro: comCodigo('OMNI_PROJETOS_FORA_DO_CONTRATO', 'C:/casa/privada/projetos.json fora do contrato v1') })
  assert.equal(classificada.classe, 'contexto')
  assert.equal(classificada.regra, REGRA_CLASSES)
  assert.deepEqual(classificada.contexto, { origem: 'hook', componente: 'percepcao-projeto' })
  assert.equal(classificada.evidencia.causa, 'Error/OMNI_PROJETOS_FORA_DO_CONTRATO')
  assert.doesNotMatch(JSON.stringify(classificada), /privada|projetos\.json|fora do contrato v1/)
})

test('achados da auditoria: classe do 84 e degrau da escada; trabalho em curso e continuidade ficam sem classe', () => {
  assert.deepEqual(CLASSE_DO_ACHADO['mutation-without-readback'], { classe: 'validacao', degrau: 3 })
  assert.deepEqual(CLASSE_DO_ACHADO['completion-claim-without-evidence'], { classe: 'validacao', degrau: 1 })
  assert.equal(CLASSE_DO_ACHADO['delegation-still-running'].classe, null)
  assert.equal(CLASSE_DO_ACHADO['turn-interrupted-recovery'].classe, null)
  for (const { classe } of Object.values(CLASSE_DO_ACHADO)) assert.ok(classe === null || ehClasseFalha(classe), String(classe))
})

// ---------------------------------------------------------------------------------------------
// Q10 · tempo esgotado repetido não vira lição; falha de execução continua virando

const falhaDeFerramenta = (indice, error, command = 'npm run sincronizar') => ({
  hook_event_name: 'PostToolUseFailure',
  session_id: 's-en515-q10',
  tool_use_id: `q10-${indice}`,
  tool_name: 'Bash',
  tool_input: { command },
  cwd: 'C:\\projeto-ficticio',
  error
})

test('Q10: tempo esgotado repetido fica como padrão contado (classe ferramenta), sem candidata de procedimento', () => comRaiz(async (casa) => {
  let ultimo
  for (let indice = 1; indice <= 3; indice += 1) ultimo = await observarFerramenta(casa, falhaDeFerramenta(indice, 'Command timed out after 120000ms'))
  assert.equal(ultimo.failure.result, 'candidate', 'o padrão continua contado')
  assert.equal(ultimo.failureCause.classe, 'ferramenta')
  assert.equal(ultimo.failureCause.geraLicao, false)
  assert.equal(ultimo.improvement, null, 'tempo esgotado não vira lição de comportamento')
  assert.equal((await lerCicloOperacional(casa)).improvementCandidates.length, 0)
}))

test('Q10 controle: a mesma repetição com a causa de execução demonstrada na saída segue virando candidata', () => comRaiz(async (casa) => {
  let ultimo
  for (let indice = 1; indice <= 3; indice += 1) ultimo = await observarFerramenta(casa, falhaDeFerramenta(indice, 'Exit code 1\nAssertionError [ERR_ASSERTION]: esperado 2, obtido 3'))
  assert.equal(ultimo.failureCause.classe, 'execucao')
  assert.notEqual(ultimo.improvement, null)
  assert.equal((await lerCicloOperacional(casa)).improvementCandidates.length, 1)
}))

// ---------------------------------------------------------------------------------------------
// Q11 · subagente comum sem job pendente não degrada

test('Q11: subagente comum sem despacho pendente não deixa o contexto degradado', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-en515-q11-comum'
  // P9: o pai é sessão ativada, senão o subagente nem recebe texto e o teste não provaria nada.
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const { transcriptPath } = await gravarTranscritoSubagente(raiz, { sessionId: session_id, agentId: 'subagente-comum', prompt: 'Revise a ortografia do README.' })
  const comum = await tratarHook({ hook_event_name: 'SubagentStart', session_id, transcript_path: transcriptPath, agent_id: 'subagente-comum', agent_type: 'Explore', cwd: raiz }, env)
  assert.doesNotMatch(contextoDe(comum), /ESTADO DE CONTEXTO: DEGRADADO/, 'subagente comum não é falha')
  const semId = await tratarHook({ hook_event_name: 'SubagentStart', session_id, agent_type: 'Explore', cwd: raiz }, env)
  assert.doesNotMatch(contextoDe(semId), /ESTADO DE CONTEXTO: DEGRADADO/, 'sem agent_id e sem despacho pendente também não')
  assert.equal(contextoDe(comum), EVIDENCE_BOUNDARY_RULE)
  assert.equal(contextoDe(semId), EVIDENCE_BOUNDARY_RULE)
}))

// P9 (C1): o subagente comum recebe só a fronteira, mesmo com despacho pendente; o sinal do início sem
// vínculo (classe contexto) sai do texto do subagente e fica em degradacoes.jsonl.
async function degradacoesDaCasa(env) {
  try {
    return (await readFile(join(pastaDoBanco(env.OMNI_HOME, env), 'degradacoes.jsonl'), 'utf8'))
      .split('\n').filter(Boolean).map((linha) => JSON.parse(linha))
  } catch (erro) {
    if (erro?.code === 'ENOENT') return []
    throw erro
  }
}

test('Q11 controle: com despacho pendente na sessão, o início sem vínculo registra a classe contexto e o subagente recebe só a fronteira', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-en515-q11-pendente'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: 'permissao negada ficticia en515' }
  for (let indice = 1; indice <= 3; indice += 1) await registrarFalha(env.OMNI_HOME, { ...falha, evidenceId: `en515-q11-${indice}` })
  // contexto não interativo despacha a candidata (o mesmo caminho do teste do hook)
  const despacho = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'continue o trabalho', agent_id: 'automacao-ociosa', agent_type: 'background-subagent', cwd: raiz }, env)
  assert.match(contextoDe(despacho), /failure-dispatch-required/i, 'o despacho precisa estar pendente para o controle valer')
  const { transcriptPath } = await gravarTranscritoSubagente(raiz, { sessionId: session_id, agentId: 'subagente-alheio', prompt: 'Revise a ortografia do README.' })
  const alheio = await tratarHook({ hook_event_name: 'SubagentStart', session_id, transcript_path: transcriptPath, agent_id: 'subagente-alheio', agent_type: 'Explore', cwd: raiz }, env)
  assert.equal(contextoDe(alheio), EVIDENCE_BOUNDARY_RULE)
  const sinal = (await degradacoesDaCasa(env)).filter((linha) => linha.operacao === 'hook.adaptador-claude-delegacao-inicio')
  assert.equal(sinal.length, 1)
  assert.equal(sinal[0].classe, 'contexto')
  assert.match(sinal[0].erro, /^inicio nao correlacionado a uma delegacao viva \(uncorrelated\)/)
}))

// ---------------------------------------------------------------------------------------------
// Q12 · componente do hook falha: aviso e registro com a classe da causa

test('Q12: falha de componente no turno real leva a classe da causa ao aviso e ao registro, sem texto sensível', () => comCasa(async ({ raiz, env, casa }) => {
  const maquina = maquinaDoContrato()
  const alfa = join(raiz, 'alfa')
  await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina, caminho: alfa }] })
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: 'sessao-en515-q12', prompt: '/omni:omni', cwd: alfa }, env)
  await writeFile(caminhoDoRegistroProjetos(casa), JSON.stringify({ schemaVersion: 1, contract: 'outro-contrato', projetos: [], pendentes: [] }), 'utf8')
  const texto = contextoDe(await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: 'sessao-en515-q12', prompt: 'Como funciona um buraco negro?', cwd: alfa }, env))
  assert.match(texto, /percepcao-projeto: Error\/OMNI_PROJETOS_FORA_DO_CONTRATO \(classe contexto\)/)
  const componentes = /Componentes que falharam neste evento: (.*?) Não invente/.exec(texto)?.[1] ?? ''
  assert.ok(componentes.length > 0, 'o aviso precisa listar os componentes')
  for (const parte of componentes.split(' | ')) assert.match(parte, /\(classe (ferramenta|contexto|execucao|diagnostico|validacao|comportamento)\)$/, `componente sem classe no aviso: ${parte}`)
  const arquivo = join(pastaDoBanco(casa, env), 'degradacoes.jsonl')
  assert.ok(existsSync(arquivo))
  const linha = readFileSync(arquivo, 'utf8').trim().split('\n').map((item) => JSON.parse(item)).find((item) => item.operacao === 'hook.percepcao-projeto')
  assert.ok(linha, 'faltou a linha do componente')
  assert.equal(linha.classe, 'contexto')
  assert.equal(linha.regraClasse, REGRA_CLASSES)
  assert.doesNotMatch(JSON.stringify(linha), /fora do contrato v1|projetos\.json|omni-en515-/i)
}))

test('Q12: toda linha nova do registro de degradação leva classe; classe inventada ou herdada é ignorada', () => comRaiz(async (casa) => {
  registrarDegradacao(casa, 'memoria.carregar', Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }), {})
  registrarDegradacao(casa, 'estado.gravar', Object.assign(new Error('qualquer'), { classe: 'toString' }), {})
  registrarDegradacao(casa, 'hook.teste', { code: null, message: 'TypeError', classe: 'comportamento' }, {})
  const linhas = readFileSync(join(pastaDoBanco(casa, {}), 'degradacoes.jsonl'), 'utf8').trim().split('\n').map((item) => JSON.parse(item))
  assert.deepEqual(linhas.map(({ operacao, classe, regraClasse }) => [operacao, classe, regraClasse]), [
    ['memoria.carregar', 'ferramenta', REGRA_CLASSES],
    ['estado.gravar', 'execucao', REGRA_CLASSES],
    ['hook.teste', 'comportamento', REGRA_CLASSES]
  ])
}))

// ---------------------------------------------------------------------------------------------
// Q20 · ação simples e reversível não abre achado

const prompt = (session_id, value) => ({ session_id, prompt: value })
const ferramenta = (session_id, { id, name = 'Read', input = { file_path: 'arquivo.md' }, failed = false }) => ({
  hook_event_name: failed ? 'PostToolUseFailure' : 'PostToolUse',
  session_id,
  tool_use_id: id,
  tool_name: name,
  tool_input: input
})
const edicao = (session, id, arquivo = 'calc.mjs') => ferramenta(session, { id, name: 'Edit', input: { file_path: arquivo, old_string: 'a', new_string: 'b' } })
const testeNode = (session, id) => ferramenta(session, { id, name: 'Bash', input: { command: 'node --test calc.test.mjs' } })

async function parar(casa, session, resposta = 'Ajuste aplicado e teste verde.') {
  return auditarParada(casa, { session_id: session, last_assistant_message: resposta })
}

test('Q20 (r3): edição local seguida de teste sem ligação ao alvo fecha não verificada, sem achado; o teste do próprio arquivo editado verifica', () => comRaiz(async (casa) => {
  const session = 'en515-q20-edicao'
  await abrirTurnoAuditoria(casa, prompt(session, 'corrija o arquivo calc.mjs'))
  await registrarAcaoAuditoria(casa, edicao(session, 'edit-1'))
  await registrarAcaoAuditoria(casa, testeNode(session, 'teste-1'))
  const resultado = await parar(casa, session)
  assert.deepEqual(resultado.turn.findings.map((item) => item.code), [], 'teste depois da edição não abre achado')
  assert.equal(resultado.result, 'unverified', 'calc.test.mjs não observa calc.mjs pelo caminho: não verificado')
  assert.equal(resultado.decision, null)
  assert.equal(resultado.turn.state, 'unverified')

  const ligado = 'en515-q20-ligado'
  await abrirTurnoAuditoria(casa, prompt(ligado, 'corrija o teste calc.test.mjs'))
  await registrarAcaoAuditoria(casa, edicao(ligado, 'edit-l', 'calc.test.mjs'))
  await registrarAcaoAuditoria(casa, testeNode(ligado, 'teste-l'))
  const verificado = await parar(casa, ligado)
  assert.deepEqual(verificado.turn.findings.map((item) => item.code), [])
  assert.equal(verificado.result, 'verified', 'o teste rodado é o arquivo editado')
}))

test('Q20 controles: duas edições com teste alheio ficam não verificadas; o teste antes da edição segue pedindo a leitura do mesmo objeto', () => comRaiz(async (casa) => {
  const duas = 'en515-q20-duas'
  await abrirTurnoAuditoria(casa, prompt(duas, 'corrija o arquivo calc.mjs'))
  await registrarAcaoAuditoria(casa, edicao(duas, 'edit-a'))
  await registrarAcaoAuditoria(casa, edicao(duas, 'edit-b', 'outro.mjs'))
  await registrarAcaoAuditoria(casa, testeNode(duas, 'teste-a'))
  const duasParada = await parar(casa, duas)
  assert.deepEqual(duasParada.turn.findings.map((item) => item.code), [], 'r3: teste sem ligação é não verificado, sem achado automático')
  assert.equal(duasParada.result, 'unverified', 'duas edições com um teste alheio não verificam')

  const antes = 'en515-q20-antes'
  await abrirTurnoAuditoria(casa, prompt(antes, 'corrija o arquivo calc.mjs'))
  await registrarAcaoAuditoria(casa, testeNode(antes, 'teste-b'))
  await registrarAcaoAuditoria(casa, edicao(antes, 'edit-c'))
  assert.ok((await parar(casa, antes)).turn.findings.some((item) => item.code === 'mutation-without-readback'), 'teste antes da edição não prova a edição')
}))

test('Q20: só leituras num pedido de inspeção sem alvo nomeado não abrem achado; com alvo nomeado e lido outro, abre', () => comRaiz(async (casa) => {
  const leitura = 'en515-q20-leitura'
  await abrirTurnoAuditoria(casa, prompt(leitura, 'verifique o estado atual'))
  await registrarAcaoAuditoria(casa, ferramenta(leitura, { id: 'read-1' }))
  await registrarAcaoAuditoria(casa, ferramenta(leitura, { id: 'grep-1', name: 'Grep', input: { pattern: 'x' } }))
  const simples = await parar(casa, leitura, 'Estado conferido.')
  assert.deepEqual(simples.turn.findings.map((item) => item.code), [])

  const comAlvo = 'en515-q20-alvo'
  await abrirTurnoAuditoria(casa, prompt(comAlvo, 'verifique o arquivo config.json'))
  await registrarAcaoAuditoria(casa, ferramenta(comAlvo, { id: 'read-2', input: { file_path: 'outro.md' } }))
  assert.ok((await parar(casa, comAlvo, 'Conferido.')).turn.findings.some((item) => item.code === 'requested-action-not-executed'), 'achado real não some')

  const mudanca = 'en515-q20-mudanca'
  await abrirTurnoAuditoria(casa, prompt(mudanca, 'corrija o estado atual'))
  await registrarAcaoAuditoria(casa, ferramenta(mudanca, { id: 'read-3' }))
  assert.ok((await parar(casa, mudanca, 'Olhei.')).turn.findings.some((item) => item.code === 'requested-action-not-executed'), 'pedido de mudança só com leitura segue achado')
}))

// ---------------------------------------------------------------------------------------------
// Q23 · uma obrigação por causa; nenhum achado perdido

test('Q23: falha não resolvida que é a estratégia repetida vira uma obrigação só; os dois achados seguem gravados, com classe e degrau', () => comRaiz(async (casa) => {
  const session = 'en515-q23'
  const mesmo = { command: 'comando-ficticio --check' }
  await abrirTurnoAuditoria(casa, prompt(session, 'execute a verificação necessária'))
  await registrarAcaoAuditoria(casa, ferramenta(session, { id: 'bash-1', name: 'Bash', input: mesmo, failed: true }))
  await registrarAcaoAuditoria(casa, ferramenta(session, { id: 'bash-2', name: 'Bash', input: mesmo, failed: true }))
  const resultado = await parar(casa, session, 'Não consegui.')
  assert.equal(resultado.decision, 'advise')
  const linhas = resultado.reason.split('\n').filter((linha) => linha.startsWith('- obrigação interna'))
  assert.equal(linhas.filter((linha) => /unresolved-tool-failure|repeated-failed-strategy/.test(linha)).length, 1, `alerta redundante para a mesma causa:\n${resultado.reason}`)
  assert.match(resultado.reason, /\[unresolved-tool-failure \+ repeated-failed-strategy\]/)
  const porCodigo = Object.fromEntries(resultado.turn.findings.map((item) => [item.code, item]))
  assert.ok(porCodigo['unresolved-tool-failure'] && porCodigo['repeated-failed-strategy'], 'nenhum achado real perdido')
  assert.deepEqual([porCodigo['unresolved-tool-failure'].failureClass, porCodigo['unresolved-tool-failure'].evidenceRung], ['diagnostico', 2], 'r3: falha de ferramenta sem causa demonstrada é diagnóstico')
  assert.deepEqual([porCodigo['repeated-failed-strategy'].failureClass, porCodigo['repeated-failed-strategy'].evidenceRung], ['comportamento', null])
  // a leitura de volta do store aceita os campos novos
  const store = await lerAuditoriaAutocorrecao(casa)
  assert.ok(store.turns.some((turno) => turno.findings.some((item) => item.failureClass === 'diagnostico')))
}))

test('Q23: o aviso de degradação mostra a mesma causa uma vez; causas diferentes do mesmo componente continuam', () => {
  const aviso = avisoDeDegradacao([
    { nome: 'arbitro-automacoes', mensagem: 'Error/OMNI_FALHAS_TRAVA_OCUPADA', classe: 'ferramenta' },
    { nome: 'arbitro-automacoes', mensagem: 'Error/OMNI_FALHAS_TRAVA_OCUPADA', classe: 'ferramenta' },
    { nome: 'arbitro-automacoes', mensagem: 'TypeError', classe: 'execucao' },
    { nome: 'ativacao', mensagem: 'Error' }
  ])
  assert.equal(aviso.match(/OMNI_FALHAS_TRAVA_OCUPADA/g).length, 1, aviso)
  assert.match(aviso, /arbitro-automacoes: TypeError \(classe execucao\)/)
  assert.match(aviso, /ativacao: Error \(classe execucao\)/, 'falha sem classe ganha a da regra')
})

test('histórico: achado gravado sem classe continua válido; classe fora das seis recusa o store', () => comRaiz(async (casa) => {
  const session = 'en515-historico'
  await abrirTurnoAuditoria(casa, prompt(session, 'corrija o arquivo calc.mjs'))
  await registrarAcaoAuditoria(casa, edicao(session, 'edit-h'))
  await registrarAcaoAuditoria(casa, edicao(session, 'edit-h2', 'outro.mjs'))
  await parar(casa, session)
  const caminho = caminhoDaAuditoriaAutocorrecao(casa)
  const store = JSON.parse(await readFile(caminho, 'utf8'))
  const achado = store.turns.at(-1).findings[0]
  delete achado.failureClass
  delete achado.evidenceRung
  await writeFile(caminho, JSON.stringify(store), 'utf8')
  await lerAuditoriaAutocorrecao(casa)
  achado.failureClass = 'inventada'
  await writeFile(caminho, JSON.stringify(store), 'utf8')
  await assert.rejects(() => lerAuditoriaAutocorrecao(casa), /fora do contrato v1/)
}))

// ---------------------------------------------------------------------------------------------
// Rodada 2 (AC42): Q7, Q8, Q9, Q13, Q16 e Q24

test('Q7: turno interrompido é retomada, não falha: aviso sem classe; o sistema conta como em andamento, não como dívida', () => comRaiz(async (casa) => {
  const session = 'en515-q7'
  await abrirTurnoAuditoria(casa, prompt(session, 'execute o build do pacote'))
  await abrirTurnoAuditoria(casa, prompt(session, 'na verdade, rode também a checagem'))
  const store = await lerAuditoriaAutocorrecao(casa)
  const interrompido = store.turns[0].findings.find((item) => item.code === 'turn-interrupted-recovery')
  assert.ok(interrompido, 'a retomada continua registrada')
  assert.equal(interrompido.severity, 'warning')
  assert.equal(interrompido.failureClass, null)
  assert.equal(interrompido.evidenceRung, null)
  assert.equal(interrompido.state, 'open')
  assert.equal(classificarAchadoTurnoAuditoria(interrompido, store.turns[0]), 'awaiting-proof')
  // controle: achado de severidade error aberto, no mesmo turno vivo, segue dívida acionável
  assert.equal(classificarAchadoTurnoAuditoria({ ...interrompido, severity: 'error' }, store.turns[0]), 'actionable-debt')
  // histórico: o registro antigo com severidade error continua legível, sem regravação
  const caminho = caminhoDaAuditoriaAutocorrecao(casa)
  const bruto = JSON.parse(await readFile(caminho, 'utf8'))
  bruto.turns[0].findings.find((item) => item.code === 'turn-interrupted-recovery').severity = 'error'
  await writeFile(caminho, JSON.stringify(bruto), 'utf8')
  const relido = await lerAuditoriaAutocorrecao(casa)
  assert.equal(relido.turns[0].findings.find((item) => item.code === 'turn-interrupted-recovery').severity, 'error')
}))

const subagente = (session_id, casa) => ({ session_id, agent_id: 'agente-en515', agent_type: 'general-purpose', agent_transcript_path: join(casa, 'agente-en515.jsonl'), cwd: casa })

test('Q8: subagente em segundo plano no Stop é em andamento: sem achado, sem severidade, turno não verificado', () => comRaiz(async (casa) => {
  const session = 'en515-q8'
  await abrirTurnoAuditoria(casa, prompt(session, 'delegue a inspeção do pacote e confira o resultado'))
  await registrarDelegacaoAuditoria(casa, subagente(session, casa), 'running')
  const parada = await parar(casa, session, 'O agente está trabalhando.')
  assert.equal(parada.result, 'in-progress')
  assert.equal(parada.decision, null)
  assert.deepEqual(parada.turn.findings.map((item) => item.code), [])
  assert.equal(parada.turn.state, 'executing')
  assert.equal(parada.turn.closedAt, null)
  // controle: terminado o subagente, a auditoria normal volta (falta a conferência independente)
  await registrarDelegacaoAuditoria(casa, subagente(session, casa), 'reported')
  const depois = await parar(casa, session, 'O agente concluiu.')
  assert.equal(depois.decision, 'advise')
  assert.ok(depois.turn.findings.some((item) => item.code === 'delegation-without-independent-verification'))
  assert.equal(depois.turn.findings.some((item) => item.code === 'delegation-still-running'), false)
}))

test('Q8: alegar conclusão com o subagente ainda rodando continua achado (a delegação em curso conta)', () => comRaiz(async (casa) => {
  const session = 'en515-q8-alegacao'
  await abrirTurnoAuditoria(casa, prompt(session, 'execute a etapa do pacote e delegue a revisão'))
  await registrarAcaoAuditoria(casa, ferramenta(session, { id: 'exec-1', name: 'Bash', input: { command: 'comando-ficticio --gerar' } }))
  await registrarDelegacaoAuditoria(casa, subagente(session, casa), 'running')
  const parada = await parar(casa, session, 'Pronto, concluído.')
  assert.equal(parada.decision, 'advise')
  assert.ok(parada.turn.findings.some((item) => item.code === 'completion-claim-without-evidence'))
}))

test('Q9: o teste que o critério nomeia conta como leitura de volta das edições locais; o critério grava só a impressão', () => comRaiz(async (casa) => {
  const session = 'en515-q9'
  await abrirTurnoAuditoria(casa, prompt(session, 'corrija calc.mjs e util.mjs até o calc.test.mjs passar'))
  await registrarAcaoAuditoria(casa, edicao(session, 'edit-1'))
  await registrarAcaoAuditoria(casa, edicao(session, 'edit-2', 'util.mjs'))
  await registrarAcaoAuditoria(casa, testeNode(session, 'teste-1'))
  const resultado = await parar(casa, session)
  assert.deepEqual(resultado.turn.findings.map((item) => item.code), [], 'duas edições com o teste do critério fecham')
  assert.equal(resultado.result, 'verified')
  assert.equal(resultado.turn.requestCriterionFingerprints.length, 1)
  const bruto = await readFile(caminhoDaAuditoriaAutocorrecao(casa), 'utf8')
  assert.equal(bruto.includes('calc.test'), false, 'nome do teste não vai cru para o registro')
}))

test('Q9 controles: outro teste não supre o critério (não verificado, sem achado); mutação por comando pede leitura no destino', () => comRaiz(async (casa) => {
  const outro = 'en515-q9-outro'
  await abrirTurnoAuditoria(casa, prompt(outro, 'corrija calc.mjs até o calc.test.mjs passar'))
  await registrarAcaoAuditoria(casa, edicao(outro, 'edit-o'))
  await registrarAcaoAuditoria(casa, ferramenta(outro, { id: 'teste-o', name: 'Bash', input: { command: 'node --test outro.test.mjs' } }))
  const outroParada = await parar(casa, outro)
  assert.deepEqual(outroParada.turn.findings.map((item) => item.code), [], 'r3: sem achado automático')
  assert.equal(outroParada.result, 'unverified', 'teste fora do critério não observa o critério')

  const externo = 'en515-q9-externo'
  await abrirTurnoAuditoria(casa, prompt(externo, 'apague o build e rode o calc.test.mjs'))
  await registrarAcaoAuditoria(casa, ferramenta(externo, { id: 'rm-1', name: 'Bash', input: { command: 'Remove-Item build.log' } }))
  await registrarAcaoAuditoria(casa, testeNode(externo, 'teste-e'))
  assert.ok((await parar(casa, externo)).turn.findings.some((item) => item.code === 'mutation-without-readback'), 'efeito por comando não se prova pelo teste')
}))

test('Q13: o contrato declara aconselhar; o registro conta conselho, não bloqueio', async () => {
  const politica = await lerJson('contratos', 'operacao', 'auditoria-autocorrecao.json')
  assert.equal(politica.stopGate.mode, 'advise')
  assert.equal(politica.stopGate.maximumAdvicesPerTurn, 1)
  await comRaiz(async (casa) => {
    const session = 'en515-q13'
    await abrirTurnoAuditoria(casa, prompt(session, 'corrija o arquivo calc.mjs'))
    await registrarAcaoAuditoria(casa, edicao(session, 'edit-1'))
    await registrarAcaoAuditoria(casa, edicao(session, 'edit-2', 'outro.mjs'))
    const resultado = await parar(casa, session)
    assert.equal(resultado.result, 'repair-required')
    assert.equal(resultado.decision, 'advise')
    assert.match(resultado.reason, /obrigação interna/)
    assert.equal(resultado.turn.stopAdvicesIssued, 1)
    assert.equal(resultado.turn.stopBlocksIssued, 0)
    const segunda = await parar(casa, session)
    assert.equal(segunda.result, 'repair-deferred', 'um conselho por turno; depois segue recuperável')
  })
})

test('Q13: o hook só segura a parada quando a auditoria decidiu bloquear no Stop; aconselhar sai vazio', () => {
  const vazio = { suppressOutput: true }
  const bloqueio = { status: 'fulfilled', value: { decision: 'block', reason: 'obrigação interna' } }
  assert.deepEqual(saidaDaParada({ hook_event_name: 'Stop' }, bloqueio), { decision: 'block', reason: 'obrigação interna' })
  assert.deepEqual(saidaDaParada({ hook_event_name: 'StopFailure' }, bloqueio), vazio)
  assert.deepEqual(saidaDaParada({ hook_event_name: 'Stop' }, { status: 'fulfilled', value: { decision: 'advise', reason: 'obrigação interna' } }), vazio)
  assert.deepEqual(saidaDaParada({ hook_event_name: 'Stop' }, { status: 'fulfilled', value: { decision: 'in-progress', reason: null } }), vazio)
  assert.deepEqual(saidaDaParada({ hook_event_name: 'Stop' }, { status: 'rejected', reason: new Error('x') }), vazio)
})

test('Q13: no turno real o Stop com achado não bloqueia e o registro diz aconselhado', () => comCasa(async ({ raiz, env, casa }) => {
  const session_id = 'en515-q13-hook'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'corrija o arquivo calc.mjs', cwd: raiz }, env)
  await tratarHook({ ...edicao(session_id, 'edit-h1'), cwd: raiz }, env)
  await tratarHook({ ...edicao(session_id, 'edit-h2', 'outro.mjs'), cwd: raiz }, env)
  const saida = await tratarHook({ hook_event_name: 'Stop', session_id, last_assistant_message: 'Pronto, corrigi.' }, env)
  assert.notEqual(saida.decision, 'block')
  const turno = (await lerAuditoriaAutocorrecao(casa)).turns.at(-1)
  assert.equal(turno.stopAdvicesIssued, 1)
  assert.equal(turno.stopBlocksIssued, 0)
}))

async function candidataDeFalha(casa) {
  const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'logic', signature: 'divergencia ficticia en515' }
  for (let indice = 1; indice <= 3; indice += 1) await registrarFalha(casa, { ...falha, evidenceId: `en515-q16-run-${indice}` })
}

test('Q16: orçamento de estratégias por job; a falha que o esgota deixa o job terminal com motivo, sem nova tentativa', () => comRaiz(async (casa) => {
  const sessionId = 'en515-q16'
  const politica = await lerJson('contratos', 'aprendizado', 'falhas.json')
  const orcamento = politica.automaticCandidateValidation.maximumStrategiesPerJob
  assert.equal(orcamento, 4)
  assert.equal(politica.automaticCandidateValidation.strategyBudgetState, 'strategy-budget-exhausted')
  await candidataDeFalha(casa)
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'corrija falhas locais recorrentes' })
  const base = Date.now()
  const resultados = []
  let ultimo = null
  for (let ciclo = 1; ciclo <= orcamento; ciclo += 1) {
    const at = new Date(base + ciclo * 30 * 60_000).toISOString()
    const prep = await prepararDespachoAutomaticoFalha(casa, { sessionId }, { at })
    assert.equal(prep.result, 'dispatch-required', `ciclo ${ciclo}: ${resultados.join(', ')}`)
    await confirmarInicioAutomacaoFalha(casa, { sessionId, delegationId: prep.delegation.id, executorId: `exec-${ciclo}` }, { at })
    ultimo = await bloquearAutomacaoFalha(casa, prep.job.id, `tentativa ficticia ${ciclo}`, {
      kind: 'retryable', evidenceId: `evid-${ciclo}`, strategy: `estrategia-${ciclo}`, at
    })
    resultados.push(ultimo.result)
  }
  assert.deepEqual(resultados, ['retry-scheduled', 'retry-scheduled', 'retry-scheduled', 'strategy-budget-exhausted'])
  assert.equal(ultimo.job.state, 'strategy-budget-exhausted')
  assert.equal(ultimo.job.reasonClass, 'strategy-budget')
  assert.match(ultimo.job.reasonFingerprint, /^[a-f0-9]{64}$/)
  assert.equal(ultimo.job.nextAttemptAt, null)
  assert.equal(ultimo.job.delegationId, null)
  assert.equal(ultimo.job.strategyFingerprints.length, orcamento)
  const muitoDepois = new Date(base + 3 * 86_400_000).toISOString()
  const depois = await prepararDespachoAutomaticoFalha(casa, { sessionId }, { at: muitoDepois })
  assert.notEqual(depois.result, 'dispatch-required', 'esgotado o orçamento, nenhuma nova tentativa na mesma geração')
  const store = await sincronizarAutomacaoFalhas(casa, { at: muitoDepois })
  assert.equal(store.jobs.length, 1, 'a mesma geração não abre job novo')
  const diagnostico = await diagnosticarAutomacaoFalhas(casa)
  assert.ok(diagnostico.pending.some((item) => item.disposition === 'strategy-budget-exhausted'), 'terminal visível no diagnóstico')
}))

// G6 P12 (S08.5): o módulo legado (runtime/auditoria-desktop.mjs) saiu; nada o chamava. A fixture tem um
// despacho falho, o que o auditor antigo transformaria em candidato; a varredura não transforma.
test('Q24: a varredura diária não audita o Desktop; o arquivo de conversas da casa não vira candidato', () => comRaiz(async (raiz) => {
  const casa = join(raiz, 'home')
  const projetos = join(raiz, 'projects')
  await mkdir(join(casa, 'desktop'), { recursive: true })
  await mkdir(projetos, { recursive: true })
  const conversas = [{ id: 'conversa-ficticia', coordinationTurns: [{ id: 'turno-ficticio', state: 'failed' }], editorRequests: [] }]
  await writeFile(join(casa, 'desktop', 'conversations.json'), JSON.stringify({ version: 1, conversations: conversas }), 'utf8')
  const resultado = await varrerAtividadesDoDia(casa, { date: '2026-08-26', projectsRoot: projetos, now: new Date('2026-08-26T22:00:00-03:00') })
  assert.equal(Object.hasOwn(resultado.scan, 'desktopAudit'), false)
  const ciclo = await lerCicloOperacional(casa)
  assert.equal(ciclo.improvementCandidates.filter((item) => item.category === 'desktop-audit').length, 0)
}))

// ---------------------------------------------------------------------------------------------
// Rodada 3 (revisão da Trama): Q11/C1 (subagente nativo neutro), Q9/Q20 (prova ligada ao alvo ou ao
// critério) e 84 (tool-error sem causa demonstrada é diagnóstico)

const PERSONA_OU_AUTONOMIA = /personalidade|assistente genérico|não transfira manutenção|pergunta contextual/i

async function despachoPendente(raiz, env, session_id) {
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: `permissao negada ficticia ${session_id}` }
  for (let indice = 1; indice <= 3; indice += 1) await registrarFalha(env.OMNI_HOME, { ...falha, evidenceId: `${session_id}-${indice}` })
  const despacho = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'continue o trabalho', agent_id: 'automacao-ociosa', agent_type: 'background-subagent', cwd: raiz }, env)
  assert.match(contextoDe(despacho), /failure-dispatch-required/i, 'o despacho precisa estar pendente')
  const job = (await lerAutomacaoFalhas(env.OMNI_HOME)).jobs.find((item) => item.dispatchState === 'requested')
  assert.ok(job?.delegationId, 'job com delegação pendente')
  return job
}

async function iniciarNativo(raiz, env, session_id, agentId) {
  const { transcriptPath } = await gravarTranscritoSubagente(raiz, { sessionId: session_id, agentId, prompt: 'Revise a ortografia do README.' })
  return tratarHook({ hook_event_name: 'SubagentStart', session_id, transcript_path: transcriptPath, agent_id: agentId, agent_type: 'Explore', cwd: raiz }, env)
}

test('C1: subagente nativo ao lado de despacho cuja delegação já terminou não recebe alerta de degradação', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-en515-c1-terminal'
  const job = await despachoPendente(raiz, env, session_id)
  await receberEventoDelegacao(env.OMNI_HOME, {
    schemaVersion: 1,
    contract: CONTRATO_PORTA_DELEGACAO,
    messageType: 'event',
    eventId: 'en515-c1-falhou',
    delegationId: job.delegationId,
    kind: 'failed',
    occurredAt: new Date().toISOString(),
    executorRef: null,
    summary: 'Entrega ficticia falhou antes do inicio.',
    evidenceRefs: [{ kind: 'execution', ref: 'en515-c1-entrega-falhou' }]
  })
  const nativo = await iniciarNativo(raiz, env, session_id, 'subagente-nativo-c1')
  assert.doesNotMatch(contextoDe(nativo), /ESTADO DE CONTEXTO: DEGRADADO/, 'delegação terminal não espera início')
  assert.doesNotMatch(contextoDe(nativo), PERSONA_OU_AUTONOMIA)
}))

test('C1: o texto injetado no subagente nativo comum de sessão ativada é só a fronteira de autoridade', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-en515-c1-neutro'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
  const texto = contextoDe(await iniciarNativo(raiz, env, session_id, 'subagente-nativo-neutro'))
  assert.equal(texto, EVIDENCE_BOUNDARY_RULE)
  assert.doesNotMatch(texto, /ESTADO DE CONTEXTO: DEGRADADO/)
  assert.doesNotMatch(texto, PERSONA_OU_AUTONOMIA)
  assert.doesNotMatch(texto, /\bOmni\b/, 'nenhuma identidade do pai no subagente')
}))

test('C1 (P9): com job esperando início, o subagente comum recebe só a fronteira; o alerta (componente e classe) vai ao registro', () => comCasa(async ({ raiz, env }) => {
  const session_id = 'sessao-en515-c1-esperando'
  await despachoPendente(raiz, env, session_id)
  const texto = contextoDe(await iniciarNativo(raiz, env, session_id, 'subagente-alheio-c1'))
  assert.equal(texto, EVIDENCE_BOUNDARY_RULE)
  assert.doesNotMatch(texto, /ESTADO DE CONTEXTO: DEGRADADO/)
  assert.doesNotMatch(texto, PERSONA_OU_AUTONOMIA)
  const sinal = (await degradacoesDaCasa(env)).filter((linha) => linha.operacao === 'hook.adaptador-claude-delegacao-inicio')
  assert.deepEqual(sinal.map((linha) => linha.classe), ['contexto'])
}))

test('Q9 (r3): o mesmo nome de teste em pastas distintas não supre o critério', () => comRaiz(async (casa) => {
  const session = 'en515-r3-pastas'
  await abrirTurnoAuditoria(casa, prompt(session, 'corrija calc.mjs até testes/a/calc.test.mjs passar'))
  await registrarAcaoAuditoria(casa, edicao(session, 'edit-p'))
  await registrarAcaoAuditoria(casa, ferramenta(session, { id: 'teste-p', name: 'Bash', input: { command: 'node --test testes/b/calc.test.mjs' } }))
  const resultado = await parar(casa, session)
  assert.equal(resultado.result, 'unverified', 'testes/b/calc.test.mjs não é testes/a/calc.test.mjs')
  assert.deepEqual(resultado.turn.findings.map((item) => item.code), [])
  assert.equal(resultado.decision, null)

  const certo = 'en515-r3-pastas-certo'
  await abrirTurnoAuditoria(casa, prompt(certo, 'corrija calc.mjs até testes/a/calc.test.mjs passar'))
  await registrarAcaoAuditoria(casa, edicao(certo, 'edit-c'))
  await registrarAcaoAuditoria(casa, ferramenta(certo, { id: 'teste-c', name: 'Bash', input: { command: 'node --test ./testes/a/calc.test.mjs' } }))
  assert.equal((await parar(casa, certo)).result, 'verified', 'o caminho completo do critério confere')
}))

test('Q20 (r3): sem critério, teste alheio depois da edição não verifica; fica não verificado, sem achado', () => comRaiz(async (casa) => {
  const session = 'en515-r3-alheio'
  await abrirTurnoAuditoria(casa, prompt(session, 'corrija o arquivo a/util.mjs'))
  await registrarAcaoAuditoria(casa, edicao(session, 'edit-u', 'a/util.mjs'))
  await registrarAcaoAuditoria(casa, ferramenta(session, { id: 'teste-u', name: 'Bash', input: { command: 'node --test b/outro.test.mjs' } }))
  const resultado = await parar(casa, session)
  assert.equal(resultado.result, 'unverified')
  assert.deepEqual(resultado.turn.findings.map((item) => item.code), [])
  assert.equal(resultado.turn.state, 'unverified')
  assert.equal(resultado.turn.stopAdvicesIssued, 0, 'sem conselho nem bloqueio')
}))

test('Q9 (r3): com vários testes nomeados, rodar só um não verifica; rodar todos verifica', () => comRaiz(async (casa) => {
  const pedido = 'corrija calc.mjs até testes/a.test.mjs e testes/b.test.mjs passarem'
  const um = 'en515-r3-varios-um'
  await abrirTurnoAuditoria(casa, prompt(um, pedido))
  await registrarAcaoAuditoria(casa, edicao(um, 'edit-v1'))
  await registrarAcaoAuditoria(casa, ferramenta(um, { id: 'teste-v1', name: 'Bash', input: { command: 'node --test testes/a.test.mjs' } }))
  const parcial = await parar(casa, um)
  assert.equal(parcial.result, 'unverified', 'só um dos nomeados rodou')
  assert.deepEqual(parcial.turn.findings.map((item) => item.code), [])

  const todos = 'en515-r3-varios-todos'
  await abrirTurnoAuditoria(casa, prompt(todos, pedido))
  await registrarAcaoAuditoria(casa, edicao(todos, 'edit-v2'))
  await registrarAcaoAuditoria(casa, ferramenta(todos, { id: 'teste-v2a', name: 'Bash', input: { command: 'node --test testes/a.test.mjs' } }))
  await registrarAcaoAuditoria(casa, ferramenta(todos, { id: 'teste-v2b', name: 'Bash', input: { command: 'node --test testes/b.test.mjs' } }))
  assert.equal((await parar(casa, todos)).result, 'verified')
}))

test('84 (r3): tool-error sem causa demonstrada fica diagnóstico pendente, não gera lição e o contador sobe', () => comRaiz(async (casa) => {
  let ultimo
  for (let indice = 1; indice <= 3; indice += 1) ultimo = await observarFerramenta(casa, falhaDeFerramenta(indice, 'Exit code 1'))
  assert.equal(ultimo.failure.result, 'candidate', 'o padrão continua contado')
  assert.equal(ultimo.failure.pattern.occurrences, 3)
  assert.equal(ultimo.failureCause.classe, 'diagnostico')
  assert.equal(ultimo.failureCause.geraLicao, false)
  assert.equal(ultimo.failureCause.regra, 'classes-falha-v2')
  assert.equal(ultimo.improvement, null, 'sem causa demonstrada não há lição')
  assert.equal((await lerCicloOperacional(casa)).improvementCandidates.length, 0)
  const quarto = await observarFerramenta(casa, falhaDeFerramenta(4, 'Exit code 1'))
  assert.equal(quarto.failure.pattern.occurrences, 4, 'o contador segue subindo')
}))

test('84 (r3): a causa de execução só é demonstrada pela própria saída (asserção, teste reprovado, erro de linguagem ou compilação)', () => {
  assert.equal(causaDeExecucaoDemonstrada('Exit code 1'), false)
  assert.equal(causaDeExecucaoDemonstrada('Error: comando falhou'), false)
  assert.equal(causaDeExecucaoDemonstrada(null), false)
  assert.equal(causaDeExecucaoDemonstrada('Exit code 1\nAssertionError [ERR_ASSERTION]: x'), true)
  assert.equal(causaDeExecucaoDemonstrada('ok 1 - a\nnot ok 2 - b'), true)
  assert.equal(causaDeExecucaoDemonstrada('src/a.ts(3,1): error TS2345: tipo'), true)
  assert.equal(classificarFalha({ origem: 'teste', failureClass: 'tool-error' }).classe, 'diagnostico')
})
