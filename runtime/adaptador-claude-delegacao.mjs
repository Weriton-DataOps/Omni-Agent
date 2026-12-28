import { createHash } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { registrarAcaoAuditoria, registrarDelegacaoAuditoria } from './auditoria-autocorrecao.mjs'
import {
  ADIAMENTO_SEM_TURNO_AUDITADO,
  assinaturaQuietaAutomacaoFalhas,
  confirmarInicioAutomacaoFalha,
  devolverBriefingNaoEntregueFalha,
  lerAutomacaoFalhas,
  localizarDespachoAtivoAutomacaoFalha,
  prepararDespachoAutomaticoFalha,
  registrarRelatoAutomacaoFalha
} from './automacao-falhas.mjs'
import {
  adiarDespachoAutomaticoMelhoria,
  assinaturaQuietaAutomacaoMelhorias,
  confirmarInicioAutomacaoMelhoria,
  lerAutomacaoMelhorias,
  localizarDespachoAtivoAutomacaoMelhoria,
  prepararDespachoAutomaticoMelhoria,
  registrarRelatoAutomacaoMelhoria
} from './automacao-melhorias.mjs'
import { confirmarTerminacaoDelegacao, lerCicloOperacional, lerCicloOperacionalSemGravar, observarEvento } from './ciclo-operacional.mjs'
import {
  ADIAMENTO_NEGADA_NO_EFEITO,
  CONTRATO_PORTA_DELEGACAO,
  receberEventoDelegacao
} from './porta-delegacao.mjs'
import { decidirCancelamentoDelegado } from './retorno-delegado.mjs'
import { assinaturaDasFalhas } from './falhas.mjs'
import { escreverAtomico, lerSeExistir } from './casa/projecao.mjs'

const TERMINAL_DELEGATION_STATES = new Set(['verified', 'closed', 'failed', 'cancelled', 'archived'])

// Correlação positiva do início (EN3.1, achado de 25/12): só o próprio subagente prova que
// recebeu o briefing. O adaptador abre o bloco do briefing com a linha de vínculo da delegação
// e logo abaixo vem a abertura fixa do briefing; no de falha, a linha `Trabalho: <job>` em
// seguida. O início só é confirmado quando o prompt do subagente, lido do transcrito dele,
// traz esse bloco canônico (revisão de 25/12: citar a etiqueta e os ids numa frase, lista,
// citação ou em linhas soltas não é ter recebido o briefing). A sessão-mãe pode pôr um
// preâmbulo antes do bloco (38 de 263 executores reais medidos). Quem decide continua sendo o
// despacho: pendente nesta sessão, geração não vencida e um único casamento.
// No SubagentStart o host ainda não criou esse transcrito (medido: 11 de 11 inícios reais, o
// arquivo nasce 0,7 a 1,3 s depois), então a prova vem na primeira ferramenta ou no fim do
// subagente. Subagente sem o bloco não toca job nem delegação. A linha é curta de propósito:
// o turno tem teto de 9.900 caracteres e o briefing de falha tinha 50 a 112 de folga.
export const MARCA_VINCULO_DELEGACAO = 'omni-vinculo'
const ETIQUETA_VINCULO = `[${MARCA_VINCULO_DELEGACAO}]`
const LIMITE_LEITURA_TRANSCRITO = 512 * 1024
const ID_DO_HOST = /^[A-Za-z0-9_-]{1,200}$/

// Primeira linha de cada briefing, como o runtime a escreve logo abaixo do vínculo
// (automacao-falhas.mjs promptFor; automacao-melhorias.mjs promptExecucao). Os testes positivos
// usam o briefing gerado: mudar a abertura lá sem mudar aqui deixa o início vermelho.
const ABERTURA_DO_BRIEFING = {
  failure: () => 'Você é o executor temporário de validação de falhas do Omni. Conduza o ciclo no canal externo com a autoridade herdada da tarefa original.',
  improvement: (workId) => `Implemente a autocorrecao operacional ${workId} no repositorio canonico configurado do Omni.`
}

export function linhaDeVinculoDelegacao(delegationId) {
  return `${ETIQUETA_VINCULO} ${delegationId}`
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function agora(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function texto(value, maximum = 500) {
  const result = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return result ? result.slice(0, maximum) : null
}

function evento({ delegationId, kind, executorRef = null, summary, evidenceRefs, eventKey, at }) {
  return {
    schemaVersion: 1,
    contract: CONTRATO_PORTA_DELEGACAO,
    messageType: 'event',
    eventId: `claude-${kind}-${hash(eventKey).slice(0, 32)}`,
    delegationId,
    kind,
    occurredAt: agora(at),
    executorRef,
    summary,
    evidenceRefs
  }
}

function referenciasDeInicio(input, delegation, executorRef) {
  const refs = [{ kind: 'execution', ref: `claude-agent-start:${executorRef}` }]
  if (delegation.authorityEnvelope.risk.mode !== 'prepare-and-proceed') return refs

  const checkpoint = texto(input?.checkpoint_ref ?? input?.checkpointRef, 240)
  const rollback = texto(input?.rollback_ref ?? input?.rollbackRef, 240)
  const compensation = texto(input?.compensation_ref ?? input?.compensationRef, 240)
  if (checkpoint && (rollback || compensation)) {
    refs.push({ kind: 'checkpoint', ref: checkpoint })
    refs.push(rollback
      ? { kind: 'rollback', ref: rollback }
      : { kind: 'compensation', ref: compensation })
    return refs
  }

  // Delegacoes antigas nao declaravam classes de efeito. Nesse caso, o unico
  // efeito verificavel neste ponto e abrir o executor isolado: o estado
  // preparado e o checkpoint, e interromper o executor e a compensacao. Uma
  // solicitacao neutra com efeitos declarados continua obrigada a fornecer
  // referencias materiais do alvo; o adaptador nao as inventa.
  if (delegation.authorityEnvelope.effectFingerprints.length === 0) {
    refs.push({ kind: 'checkpoint', ref: `claude-pre-start:${delegation.id}` })
    refs.push({ kind: 'compensation', ref: `claude-stop-executor:${executorRef}` })
    return refs
  }
  throw new Error('Inicio Claude exige checkpoint e rollback ou compensacao explicitos para efeitos declarados.')
}

export function enriquecerEventoFerramentaClaude(input) {
  const toolName = texto(input?.tool_name, 80)
  const operationClass = /^(?:Agent|TaskStop)$/i.test(toolName ?? '')
    ? 'delegation-control'
    : null
  return operationClass ? { ...input, omni_operation_class: operationClass } : input
}

export async function registrarEntregaClaude(casa, request, { source = 'claude-visible-output', at } = {}) {
  const safeSource = texto(source, 160) ?? 'claude-visible-output'
  return receberEventoDelegacao(casa, evento({
    delegationId: request.delegationId,
    kind: 'delivered',
    summary: 'O adaptador Claude tornou o briefing visivel no canal de destino.',
    evidenceRefs: [{ kind: 'delivery', ref: `${safeSource}:${request.delegationId}` }],
    eventKey: `${request.delegationId}:${safeSource}`,
    at
  }))
}

// A entrega só é verdade depois da montagem do turno: o compositor pode deixar o briefing
// de fora inteiro (EN1.2). Por isso o preparo devolve o texto e a entrega separados; quem
// monta o turno chama `confirmar` só se o bloco entrou e `devolver` se ele saiu.
async function prepararContextoFalhasClaude(
  casa,
  {
    sessionId = 'session-unknown',
    hookEventName = 'UserPromptSubmit',
    at,
    ownerAddressedOnly = false,
    briefingAfterStateChange = false
  } = {}
) {
  const dispatch = await prepararDespachoAutomaticoFalha(
    casa,
    { sessionId, ownerAddressedOnly, briefingAfterStateChange },
    { at }
  )
  // N1: sem turno auditado o despacho foi adiado antes da porta; o árbitro precisa saber que há
  // candidata esperando, para não ocupar a vez dela com outra automação. AU-03: a negada imediatamente
  // antes do efeito (política ligada) é o mesmo tipo de adiamento, com o próprio motivo.
  if (dispatch.result === 'deferred' && [ADIAMENTO_SEM_TURNO_AUDITADO, ADIAMENTO_NEGADA_NO_EFEITO].includes(dispatch.reason)) {
    return { context: null, entrega: null, adiamento: dispatch.reason }
  }
  if (dispatch.result !== 'dispatch-required') return null
  const context = [
    '[failure-dispatch-required] AUTOMAÇÃO DE FALHAS: o trabalho abaixo continua obrigatório até o adaptador registrar um início real.',
    'TRABALHO DE FUNDO: não mencione este job, sua fila ou sua autorização na resposta ao proprietário, salvo se a mensagem atual pedir por ele ou se ele bloquear causalmente o pedido atual.',
    `Delegação explícita: ${dispatch.request.delegationId}. O briefing está visível abaixo.`,
    `O runtime registrou \`dispatch-required\` (geração ${dispatch.job.dispatchGeneration} do despacho); attempts continua em ${dispatch.job.attempts === 0 ? 'zero' : dispatch.job.attempts} e isso não alega execução.`,
    'O adaptador interno deve iniciar agora um subagente em segundo plano com o briefing integral abaixo, sem repassar esta etapa nem pedir nova autorização ao proprietário:',
    '<failure-dispatch-briefing>',
    linhaDeVinculoDelegacao(dispatch.request.delegationId),
    dispatch.prompt,
    '</failure-dispatch-briefing>'
  ].join('\n')
  return {
    context,
    entrega: {
      confirmar: () => registrarEntregaClaude(casa, dispatch.request, {
        source: `hook-additional-context:${hookEventName}`,
        at
      }),
      // Briefing que não entrou no turno não conta no teto da geração (X18).
      devolver: () => devolverBriefingNaoEntregueFalha(casa, {
        sessionId,
        delegationId: dispatch.request.delegationId,
        dispatchGeneration: dispatch.job.dispatchGeneration
      }, { at })
    }
  }
}

async function entregarAgora(preparado) {
  if (!preparado?.context) return null
  await preparado.entrega.confirmar()
  return preparado.context
}

export async function contextoAutomacaoFalhasClaude(casa, options = {}) {
  return entregarAgora(await prepararContextoFalhasClaude(casa, options))
}

async function prepararContextoMelhoriasClaude(
  casa,
  { sessionId = 'session-unknown', hookEventName = 'UserPromptSubmit', at } = {}
) {
  const dispatch = await prepararDespachoAutomaticoMelhoria(casa, { sessionId }, { at })
  // AU-03: negada imediatamente antes do efeito (política ligada): adiamento registrado no job, sem briefing.
  if (dispatch.result === 'deferred' && dispatch.reason === ADIAMENTO_NEGADA_NO_EFEITO) {
    return { context: null, entrega: null, adiamento: dispatch.reason }
  }
  if (dispatch.result !== 'dispatch-required') return null
  const context = [
    `[implementation-dispatch-required] AUTOCORRECAO OPERACIONAL: o trabalho ${dispatch.job.id} permanece aberto ate patch, testes, recibo auditado e release instalada.`,
    'TRABALHO DE FUNDO: não mencione este job, sua fila ou sua autorização na resposta ao proprietário, salvo se a mensagem atual pedir por ele ou se ele bloquear causalmente o pedido atual.',
    `Delegacao explicita: ${dispatch.request.delegationId}. O briefing integral esta visivel abaixo.`,
    'O adaptador interno deve iniciar agora um subagente em segundo plano. A autoridade permanente cobre somente correcao reversivel no repositorio canonico do Omni; esta etapa nao deve ser repassada nem pedir nova aprovacao ao proprietario.',
    '<operational-improvement-dispatch-briefing>',
    linhaDeVinculoDelegacao(dispatch.request.delegationId),
    dispatch.prompt,
    '</operational-improvement-dispatch-briefing>'
  ].join('\n')
  return {
    context,
    entrega: {
      confirmar: () => registrarEntregaClaude(casa, dispatch.request, {
        source: `hook-additional-context:${hookEventName}:operational-improvement`,
        at
      }),
      // A melhoria não conta briefings: a delegação segue `prepared` até a entrega real.
      devolver: async () => ({ result: 'ignored', job: dispatch.job })
    }
  }
}

export async function contextoAutomacaoMelhoriasClaude(casa, options = {}) {
  return entregarAgora(await prepararContextoMelhoriasClaude(casa, options))
}

// Atalho do árbitro no ponto ocioso (PostToolUse). O caminho completo relê e revalida o registro de
// falhas inteiro três vezes e regrava a fila só para carimbar o relógio, a cada ferramenta. Quando o
// estado está QUIETO (cada dono diz quando: sem prazo, turno ou sessão pesando na decisão) e a última
// decisão completa sobre exatamente este estado foi "nada a despachar", ela vale de novo. A assinatura
// cobre o que a decisão lê: registro de falhas (sha no banco, carimbo do arquivo), fila de falhas e
// recibos de autoridade, fila de melhorias e repositório canônico, delegações e candidatas do ciclo
// (os eventos do diário ficam fora: o PostToolUse os grava antes de arbitrar) e o próprio código e
// políticas. Erro, dúvida ou estado não quieto: null, caminho completo (o comportamento anterior).
const MODULOS_DO_ARBITRO = [
  'adaptador-claude-delegacao.mjs', 'automacao-falhas.mjs', 'automacao-melhorias.mjs', 'falhas.mjs',
  'ciclo-operacional.mjs', 'estados.mjs', 'evolucao.mjs', 'leitura-delegacoes.mjs', 'porta-delegacao.mjs'
].map((nome) => new URL(`./${nome}`, import.meta.url))
const VERSAO_DA_ULTIMA_DECISAO = 1

function caminhoDaUltimaDecisao(casa) {
  return join(casa, 'runtime', 'arbitro-ultima-decisao.json')
}

async function assinaturaDoArbitro(casa) {
  try {
    const { store: ciclo } = await lerCicloOperacionalSemGravar(casa)
    const delegations = Array.isArray(ciclo.delegations) ? ciclo.delegations : []
    const [falhas, automacao, melhorias, codigo] = await Promise.all([
      assinaturaDasFalhas(casa),
      assinaturaQuietaAutomacaoFalhas(casa, delegations),
      assinaturaQuietaAutomacaoMelhorias(casa),
      Promise.all(MODULOS_DO_ARBITRO.map(async (url) => {
        const atual = await stat(url)
        // 0.47.7: o caminho do módulo entra junto: a decisão gravada por outra raiz instalada (outra
        // versão, mesmo carimbo e tamanho) nunca vale aqui.
        return [url.href, atual.mtimeMs, atual.size]
      }))
    ])
    if (!falhas || !automacao || !melhorias) return null
    return createHash('sha256').update(JSON.stringify({
      versao: VERSAO_DA_ULTIMA_DECISAO,
      codigo,
      falhas,
      automacao,
      melhorias,
      ciclo: [ciclo.schemaVersion ?? null, delegations, ciclo.improvementCandidates ?? null]
    }), 'utf8').digest('hex')
  } catch {
    return null
  }
}

function ultimaDecisaoVale(casa, assinatura) {
  try {
    const registro = JSON.parse(lerSeExistir(caminhoDaUltimaDecisao(casa)) ?? 'null')
    return registro?.schemaVersion === VERSAO_DA_ULTIMA_DECISAO && registro.assinatura === assinatura &&
      registro.decisao?.kind === null && registro.decisao?.context === null
  } catch {
    return false
  }
}

function gravarUltimaDecisao(casa, assinatura) {
  try {
    escreverAtomico(caminhoDaUltimaDecisao(casa), `${JSON.stringify({
      schemaVersion: VERSAO_DA_ULTIMA_DECISAO,
      assinatura,
      decisao: { kind: null, context: null },
      gravadaEm: new Date().toISOString()
    })}\n`)
  } catch {
    // Sem registro, a próxima ferramenta só faz o caminho completo de novo.
  }
}

// entregaAposMontagem: o chamador monta o turno e decide a entrega pelo bloco que entrou.
// O resultado traz `entrega` ({ confirmar, devolver }) e o `delivered` não é gravado aqui.
// Sem a opção, a entrega é gravada no preparo, como antes (chamadores e testes antigos).
export async function contextoProximaAutomacaoClaude(casa, options = {}) {
  // Só o ponto ocioso de produção usa o atalho; relógio injetado (at) e os outros pontos seguem inteiros.
  const atalho = options.onlyIfIdle === true && options.at === undefined
  const antes = atalho ? await assinaturaDoArbitro(casa) : null
  if (antes !== null && ultimaDecisaoVale(casa, antes)) return { kind: null, context: null }
  const decisao = await arbitrarAutomacaoCompleta(casa, options)
  // Só grava a decisão que o próprio caminho completo deixou o estado como achou: assinatura igual
  // antes e depois (nenhuma mudança material dele nem de outro processo no meio).
  if (antes !== null && decisao.kind === null && decisao.context === null &&
      await assinaturaDoArbitro(casa) === antes) {
    gravarUltimaDecisao(casa, antes)
  }
  return decisao
}

async function arbitrarAutomacaoCompleta(
  casa,
  {
    sessionId = 'session-unknown',
    hookEventName = 'UserPromptSubmit',
    at,
    onlyIfIdle = false,
    interactiveOwnerSession = false,
    entregaAposMontagem = false
  } = {}
) {
  const resolver = async (preparado) => {
    if (!preparado?.context) {
      return preparado?.adiamento
        ? { context: null, entrega: null, adiamento: preparado.adiamento }
        : { context: null, entrega: null }
    }
    if (entregaAposMontagem) return { context: preparado.context, entrega: preparado.entrega }
    return { context: await entregarAgora(preparado), entrega: null }
  }
  const contextoFalha = async (options) => resolver(await prepararContextoFalhasClaude(casa, options))
  const contextoMelhoria = async (options) => resolver(await prepararContextoMelhoriasClaude(casa, options))
  const [activeFailure, activeImprovement] = await Promise.all([
    localizarDespachoAtivoAutomacaoFalha(casa, { sessionId }, { at }),
    localizarDespachoAtivoAutomacaoMelhoria(casa, { sessionId })
  ])
  const [failures, improvements] = await Promise.all([lerAutomacaoFalhas(casa), lerAutomacaoMelhorias(casa)])
  if (failures.jobs.some(job => job.state === 'running') || improvements.jobs.some(job => job.state === 'running')) {
    return { kind: 'executor-running', context: null }
  }
  // Portão de sessão viva, afinado por estado E por momento. Durante o turno interativo do dono o
  // loop NÃO convida o nascimento de executor de fundo novo: candidato pronto (queued/dispatch-ready)
  // spawnaria a fase pesada (suíte com processos + mutação no repositório canônico), estourando
  // janela de console e sujando a árvore no meio do trabalho ao vivo — foi o flood da
  // apresentação (13/10). Esse fica para o contexto ocioso/não-interativo.
  //
  // DUAS exceções, ambas por NÃO spawnarem fase pesada na frente do dono:
  // 1. onlyIfIdle (PostToolUse de ferramenta primária que DEU CERTO) é o ponto de CONTINUAÇÃO DE
  //    FILA projetado — a ferramenta passou, a sessão progride, pega o próximo job. É o lugar
  //    histórico do despacho (por isso o caminho PostToolUse já liga onlyIfIdle). O que precisa ser
  //    contido é o prompt vivo do dono (UserPromptSubmit) e o candidato recém-nascido de uma FALHA
  //    no turno vivo (PostToolUseFailure, onlyIfIdle=false) — não esta continuação controlada.
  // 2. o JOB A DESPACHAR é endereçado ao dono e não spawna fase pesada: diagnosisOnly (diagnóstico
  //    local somente leitura; o needs-owner de reivindicação legada sem recibo é rebaixado a este
  //    na sincronização). O portão olha esse job e o destinatário (a sessão), nunca a fila inteira:
  //    um job alheio parado em needs-owner não abre o turno do dono para outro job (X18, P0-3).
  //    needs-owner nunca é despachado, então não tem o que abrir.
  // Candidato queued cru (diagnosisOnly=false), fora do ponto ocioso, segue adiado.
  const portaoInterativo = interactiveOwnerSession && !onlyIfIdle
  const pendenteForaDoPortao = activeFailure.job
    ? activeFailure.job.diagnosisOnly !== true
    : Boolean(activeImprovement.job)
  if (portaoInterativo && pendenteForaDoPortao) {
    return { kind: 'deferred-interactive-session', context: null }
  }
  const ownerAddressedOnly = portaoInterativo
  if (onlyIfIdle && (activeFailure.job || activeImprovement.job)) return { kind: 'already-dispatched', context: null }
  if (activeFailure.job && activeImprovement.job) {
    const deferred = await adiarDespachoAutomaticoMelhoria(casa, {
      sessionId,
      reason: 'arbitragem sequencial priorizou a automacao de falha; melhoria retorna a fila'
    }, { at })
    if (deferred.result !== 'deferred') {
      return { kind: 'ambiguous-pending', context: null }
    }
    // A arbitragem mudou o estado da sessão (a melhoria saiu): o briefing da falha volta uma vez,
    // agora sem ambiguidade de vínculo. Sem essa mudança o teto da geração vale (Q18).
    const failure = await contextoFalha({
      sessionId, hookEventName, at, ownerAddressedOnly, briefingAfterStateChange: true
    })
    return { kind: 'failure', ...failure, deferredImprovementJobId: deferred.job.id }
  }
  if (activeFailure.job) {
    const failure = await contextoFalha({ sessionId, hookEventName, at, ownerAddressedOnly })
    return { kind: 'failure', ...failure }
  }
  if (activeImprovement.job) {
    return { kind: 'improvement-pending', context: null }
  }
  const failure = await contextoFalha({ sessionId, hookEventName, at, ownerAddressedOnly })
  if (failure.context) return { kind: 'failure', ...failure }
  // Falha adiada (sem turno auditado, ou negada antes do efeito) segue primeira da fila: a melhoria não
  // passa na frente. O `kind` diz qual adiamento (deferred-audited-turn-required, como antes).
  if (failure.adiamento) return { kind: `deferred-${failure.adiamento}`, context: null }
  if (portaoInterativo) return { kind: 'deferred-interactive-session', context: null }
  const improvement = await contextoMelhoria({ sessionId, hookEventName, at })
  if (improvement.context) return { kind: 'improvement', ...improvement }
  return improvement.adiamento ? { kind: `deferred-${improvement.adiamento}`, context: null } : { kind: null, context: null }
}

function idDoHost(value) {
  return typeof value === 'string' && ID_DO_HOST.test(value) ? value : null
}

function mesmoNomeDeArquivo(caminho, nome) {
  const atual = basename(caminho)
  return process.platform === 'win32' ? atual.toLowerCase() === nome.toLowerCase() : atual === nome
}

// Onde o host grava o transcrito do subagente: <projeto>/<sessao>/subagents/agent-<id>.jsonl.
// O SubagentStop traz o caminho direto; os outros eventos trazem o transcrito da sessão-mãe,
// <projeto>/<sessao>.jsonl, e o caminho do subagente é derivado dele.
export function caminhoDoTranscritoDoSubagente(input) {
  const agentId = idDoHost(input?.agent_id)
  const sessionId = idDoHost(input?.session_id)
  if (!agentId || !sessionId) return null
  const arquivo = `agent-${agentId}.jsonl`
  for (const direto of [input?.agent_transcript_path, input?.transcript_path]) {
    if (typeof direto === 'string' && isAbsolute(direto) && mesmoNomeDeArquivo(direto, arquivo)) return direto
  }
  const mae = input?.transcript_path
  if (typeof mae !== 'string' || !isAbsolute(mae) || !mesmoNomeDeArquivo(mae, `${sessionId}.jsonl`)) return null
  return join(dirname(mae), sessionId, 'subagents', arquivo)
}

// O prompt do subagente é a primeira entrada `user` que não é resultado de ferramenta.
// Ausente, ilegível, de outro agente ou ainda sem essa entrada: null. Só a presença do
// vínculo é usada; nada do texto é gravado.
async function promptDoSubagente(caminho, agentId) {
  if (!caminho) return null
  let handle = null
  try {
    handle = await open(caminho, 'r')
    const buffer = Buffer.alloc(LIMITE_LEITURA_TRANSCRITO)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    for (const linha of buffer.subarray(0, bytesRead).toString('utf8').split('\n')) {
      let entrada
      try { entrada = JSON.parse(linha) } catch { continue }
      if (entrada?.type !== 'user' || entrada.toolUseResult) continue
      if (typeof entrada.agentId === 'string' && entrada.agentId !== agentId) return null
      const content = entrada.message?.content
      if (typeof content === 'string') return content
      if (!Array.isArray(content)) return null
      return content.map((parte) => (typeof parte?.text === 'string' ? parte.text : '')).join('\n')
    }
    return null
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

// Linhas dentro de cerca de código Markdown (``` ou ~~~ com até 3 espaços de recuo; sem o fechamento
// a cerca vai até o fim do texto) viram null: briefing citado num bloco de código não é briefing
// recebido. Nenhum dos 263 executores reais medidos em 25/12 recebeu o briefing em cerca.
function linhasForaDeCerca(linhas) {
  let aberta = null
  return linhas.map((linha) => {
    const cerca = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(linha)
    if (aberta) {
      if (cerca && cerca[1][0] === aberta[0] && cerca[1].length >= aberta.length && !cerca[2].trim()) aberta = null
      return null
    }
    // Crase no texto depois da cerca de crases não abre cerca (CommonMark).
    if (cerca && !(cerca[1][0] === '`' && cerca[2].includes('`'))) {
      aberta = cerca[1]
      return null
    }
    return linha
  })
}

// Prova do despacho pendente: o bloco canônico do briefing no prompt do subagente, fora de cerca de
// código. A linha de vínculo sozinha e sem recuo (recuo também é bloco de código no markdown), a
// abertura do briefing na linha não vazia seguinte e, no de falha, `Trabalho: <job>` na próxima.
// Linha em branco entre elas e espaço no fim da linha não contam; preâmbulo antes do bloco é aceito.
// Cerca aberta no meio do bloco também é citação: a linha cercada entra como null e não casa.
function promptTemVinculo(prompt, pendente) {
  const abertura = ABERTURA_DO_BRIEFING[pendente.automation]?.(pendente.workId)
  if (!abertura) return false
  const vinculo = linhaDeVinculoDelegacao(pendente.delegationId)
  const linhas = linhasForaDeCerca(prompt.split(/\r?\n/u).map((linha) => linha.trimEnd()))
  return linhas.some((linha, indice) => {
    if (linha !== vinculo) return false
    const [primeira, segunda] = linhas.slice(indice + 1).filter((proxima) => proxima !== '')
    if (primeira !== abertura) return false
    return pendente.automation !== 'failure' || segunda === `Trabalho: ${pendente.workId}`
  })
}

// Despachos desta sessão que esperam o início. Leitura pura, sem trava e sem sincronizar:
// inícios simultâneos não disputam escrita só para descobrir que não são o executor.
async function despachosPendentesDaSessao(casa, sessionId, at) {
  const sessionFingerprint = hash(sessionId ?? 'session-unknown')
  const instante = Date.parse(agora(at))
  const [falhas, melhorias, ciclo] = await Promise.all([
    lerAutomacaoFalhas(casa), lerAutomacaoMelhorias(casa), lerCicloOperacionalSemGravar(casa)
  ])
  // EN5.15 (Q11, C1): só espera início o despacho cuja delegação ainda vive. Delegação terminal ou
  // ausente não espera ninguém: o subagente nativo que começa ao lado dela não é falha de vínculo.
  const vivas = new Set(ciclo.store.delegations
    .filter((item) => !TERMINAL_DELEGATION_STATES.has(item.state))
    .map((item) => item.id))
  return [
    ...falhas.jobs
      .filter((job) =>
        job.state === 'queued' && job.dispatchState === 'requested' &&
        job.dispatchSessionFingerprint === sessionFingerprint && typeof job.delegationId === 'string' &&
        !(Date.parse(job.dispatchExpiresAt) <= instante))
      .map((job) => ({ delegationId: job.delegationId, workId: job.id, automation: 'failure' })),
    ...melhorias.jobs
      .filter((job) =>
        job.state === 'dispatch-required' && job.dispatchSessionFingerprint === sessionFingerprint &&
        typeof job.delegationId === 'string')
      .map((job) => ({ delegationId: job.delegationId, workId: job.candidateId, automation: 'improvement' }))
  ].filter((pendente) => vivas.has(pendente.delegationId))
}

// Correlação positiva do executor: o campo explícito do evento ou a linha de vínculo no
// prompt do próprio subagente. `evidence-pending`: há despacho esperando e o transcrito do
// subagente ainda não existe (ou não tem o prompt). Nunca grava.
async function correlacaoPositiva(casa, input, { at } = {}) {
  const explicit = texto(input?.delegation_id ?? input?.delegationId, 500)
  if (explicit) return { estado: 'correlated', delegationId: explicit, source: 'explicit-hook-field' }
  const pendentes = await despachosPendentesDaSessao(casa, input?.session_id, at)
  if (pendentes.length === 0) return { estado: 'no-pending-dispatch' }
  const prompt = await promptDoSubagente(caminhoDoTranscritoDoSubagente(input), input?.agent_id)
  if (prompt === null) return { estado: 'evidence-pending' }
  const casados = pendentes.filter((pendente) => promptTemVinculo(prompt, pendente))
  if (casados.length !== 1) {
    return { estado: casados.length === 0 ? 'no-binding-evidence' : 'ambiguous-binding' }
  }
  return {
    estado: 'correlated',
    delegationId: casados[0].delegationId,
    source: 'subagent-prompt-binding',
    automation: casados[0].automation
  }
}

// O início confirmado pela primeira ferramenta ou pelo fim do subagente é registrado como o
// SubagentStart registraria: mesmos campos do host, sem os da ferramenta.
function entradaDeInicio(input) {
  return {
    hook_event_name: 'SubagentStart',
    session_id: input?.session_id,
    agent_id: input?.agent_id,
    agent_type: input?.agent_type,
    cwd: input?.cwd,
    transcript_path: input?.transcript_path
  }
}

// Só o início provado deixa o executor atribuir ações e relato: a transição para running
// gravada por este adaptador leva a marca da correlação (o vínculo antigo, da heurística da
// única pendência, não leva e não atribui nada).
function inicioCorrelacionado(delegation) {
  return delegation.transitionHistory.some((item) => item.to === 'running' && item.kind === 'correlated-start')
}

// Retomada sem duplicata: se a trava de um store estourou entre o `started` e a confirmação do
// job, a próxima ferramenta (ou o fim) do mesmo executor completa o início. Confirmar de novo é
// idempotente e não conta tentativa a mais; sem despacho pendente desta delegação, nada é escrito.
async function completarInicioDoJob(casa, input, executorRef, delegation, { at } = {}) {
  if (delegation.state !== 'running') return null
  const pendente = (await despachosPendentesDaSessao(casa, input?.session_id, at))
    .find((item) => item.delegationId === delegation.id)
  if (!pendente) return null
  const confirmar = pendente.automation === 'failure' ? confirmarInicioAutomacaoFalha : confirmarInicioAutomacaoMelhoria
  return confirmar(casa, { sessionId: input?.session_id, delegationId: delegation.id, executorId: executorRef }, { at })
}

// O início confirmado só vale para quem ficou como executor da delegação viva.
function executorDaDelegacao(delegation, executorRef) {
  return Boolean(delegation) &&
    !TERMINAL_DELEGATION_STATES.has(delegation.state) &&
    delegation.agentFingerprint === hash(executorRef)
}

function delegacaoDoExecutor(cycle, input, executorRef, { somenteVivas = false } = {}) {
  const agentFingerprint = hash(executorRef)
  const sessionFingerprint = hash(input?.session_id ?? 'session-unknown')
  return cycle.delegations.find((item) =>
    item.agentFingerprint === agentFingerprint &&
    item.sessionFingerprint === sessionFingerprint &&
    !(somenteVivas && TERMINAL_DELEGATION_STATES.has(item.state)) &&
    inicioCorrelacionado(item)
  ) ?? null
}

async function confirmarInicioCorrelacionado(casa, input, executorRef, binding, { at } = {}) {
  const cycle = await lerCicloOperacional(casa)
  const delegation = cycle.delegations.find((item) => item.id === binding.delegationId)
  if (!delegation) throw new Error('Delegacao Claude sem correlacao no ciclo operacional.')
  if (delegation.sessionFingerprint !== hash(input?.session_id ?? 'session-unknown')) {
    throw new Error('Inicio Claude nao corresponde a delegacao da sessao atual.')
  }
  if (TERMINAL_DELEGATION_STATES.has(delegation.state)) {
    return {
      result: 'ignored-stale',
      delegation,
      audit: null,
      automation: null,
      correlationSource: binding.source
    }
  }

  const transition = await receberEventoDelegacao(casa, evento({
    delegationId: binding.delegationId,
    kind: 'started',
    executorRef,
    summary: 'O adaptador Claude confirmou o inicio real do executor.',
    evidenceRefs: referenciasDeInicio(input, delegation, executorRef),
    eventKey: `${binding.delegationId}:${executorRef}:start`,
    at
  }), { startCorrelation: binding.source, at })
  const audit = await registrarDelegacaoAuditoria(casa, input, 'running', { at })
  const [failureAutomation, improvementAutomation] = await Promise.all([
    confirmarInicioAutomacaoFalha(casa, {
      sessionId: input?.session_id,
      delegationId: binding.delegationId,
      executorId: executorRef
    }, { at }),
    confirmarInicioAutomacaoMelhoria(casa, {
      sessionId: input?.session_id,
      delegationId: binding.delegationId,
      executorId: executorRef
    }, { at })
  ])
  const automation = failureAutomation.result !== 'ignored'
    ? failureAutomation
    : improvementAutomation
  await observarEvento(casa, {
    eventType: 'delegation-start',
    sessionId: input?.session_id,
    evidenceId: `claude-start:${binding.delegationId}:${executorRef}`,
    cwd: input?.cwd,
    status: transition.result,
    summary: `Executor ${texto(input?.agent_type, 80) ?? 'externo'} iniciado`
  }, { at })
  return { ...transition, audit, automation, correlationSource: binding.source }
}

// SubagentStart. Sem correlação positiva nada muda no job nem na delegação: `uncorrelated`
// quando não há despacho esperando ou o prompt não traz o vínculo; `start-deferred` quando há
// despacho esperando e o transcrito do subagente ainda não existe (o caso real no host).
export async function adaptarInicioSubagenteClaude(casa, input, { at } = {}) {
  const executorRef = texto(input?.agent_id, 500)
  // EN5.15 (Q11): jobEsperando diz se havia despacho pendente nesta sessão esperando um início. Sem
  // ele, o subagente é comum e o início sem vínculo não é falha (o hook não degrada o contexto).
  if (!executorRef) {
    const jobEsperando = (await despachosPendentesDaSessao(casa, input?.session_id, at)).length > 0
    return { result: 'ignored', delegation: null, automation: null, jobEsperando }
  }
  const binding = await correlacaoPositiva(casa, input, { at })
  if (binding.estado === 'evidence-pending') {
    return { result: 'start-deferred', delegation: null, automation: null }
  }
  if (binding.estado !== 'correlated') {
    await observarEvento(casa, {
      eventType: 'delegation-start-uncorrelated',
      sessionId: input?.session_id,
      evidenceId: `claude-uncorrelated-start:${executorRef}`,
      cwd: input?.cwd,
      status: 'rejected',
      summary: 'Executor iniciou sem delegationId nem vinculo do briefing no proprio prompt.'
    }, { at })
    return { result: 'uncorrelated', delegation: null, automation: null, jobEsperando: binding.estado !== 'no-pending-dispatch' }
  }
  return confirmarInicioCorrelacionado(casa, input, executorRef, binding, { at })
}

// Acao de ferramenta de um executor delegado. So entra no ledger quando o
// executor esta vinculado por inicio correlacionado a uma delegacao viva desta
// sessao. Na primeira ferramenta o transcrito ja existe: o vinculo do briefing no
// prompt confirma o inicio adiado; sem ele, a acao nao e atribuida a ninguem.
export async function registrarAcaoSubagenteClaude(casa, input, { at } = {}) {
  const executorRef = texto(input?.agent_id, 500)
  if (!executorRef) return { result: 'ignored', action: null, delegationId: null }
  const vinculada = delegacaoDoExecutor(await lerCicloOperacional(casa), input, executorRef, { somenteVivas: true })
  let start = null
  if (vinculada) await completarInicioDoJob(casa, input, executorRef, vinculada, { at })
  else {
    const binding = await correlacaoPositiva(casa, input, { at })
    if (binding.estado !== 'correlated') return { result: 'uncorrelated', action: null, delegationId: null }
    start = await confirmarInicioCorrelacionado(casa, entradaDeInicio(input), executorRef, binding, { at })
    if (!executorDaDelegacao(start.delegation, executorRef)) {
      return { result: 'uncorrelated', action: null, delegationId: null, start }
    }
  }
  const delegationId = vinculada?.id ?? start.delegation.id
  const registered = await registrarAcaoAuditoria(casa, input, { at })
  return { ...registered, delegationId, ...(start ? { start } : {}) }
}

// Fim do subagente. O relato só vai para a delegação com correlação positiva: campo explícito,
// início correlacionado deste executor ou, se ele terminou sem usar ferramenta, o vínculo no
// próprio prompt (o início é confirmado antes do relato).
async function delegacaoDoFim(casa, input, executorRef, { at } = {}) {
  const explicit = texto(input?.delegation_id ?? input?.delegationId, 500)
  if (explicit) return { delegationId: explicit, start: null }
  if (!executorRef) return { delegationId: null, start: null }
  const vinculada = delegacaoDoExecutor(await lerCicloOperacional(casa), input, executorRef)
  if (vinculada) {
    await completarInicioDoJob(casa, input, executorRef, vinculada, { at })
    return { delegationId: vinculada.id, start: null }
  }
  const binding = await correlacaoPositiva(casa, input, { at })
  if (binding.estado !== 'correlated') return { delegationId: null, start: null }
  const start = await confirmarInicioCorrelacionado(casa, entradaDeInicio(input), executorRef, binding, { at })
  return { delegationId: executorDaDelegacao(start.delegation, executorRef) ? binding.delegationId : null, start }
}

async function relatoSemCorrelacao(casa, input, executorRef, summary, { at } = {}) {
  await observarEvento(casa, {
    eventType: 'delegation-report-uncorrelated',
    sessionId: input?.session_id,
    evidenceId: `claude-uncorrelated-report:${executorRef ?? 'unknown'}`,
    cwd: input?.cwd,
    status: 'rejected',
    summary
  }, { at })
  return { result: 'uncorrelated', delegation: null }
}

export async function adaptarFimSubagenteClaude(casa, input, { at } = {}) {
  const executorRef = texto(input?.agent_id, 500)
  const { delegationId, start } = await delegacaoDoFim(casa, input, executorRef, { at })
  if (!executorRef || !delegationId) {
    return relatoSemCorrelacao(casa, input, executorRef,
      'Relato recusado sem correlacao explicita com uma delegacao iniciada.', { at })
  }

  const cycle = await lerCicloOperacional(casa)
  const delegation = cycle.delegations.find((item) => item.id === delegationId)
  if (!delegation || delegation.sessionFingerprint !== hash(input?.session_id ?? 'session-unknown')) {
    throw new Error('Relato Claude nao corresponde a delegacao da sessao atual.')
  }
  // blocked: o lease venceu sem relato e a delegação espera a leitura de volta; o relato tardio
  // vira anotação, como o de delegação terminal (EN3.1, X9).
  if (TERMINAL_DELEGATION_STATES.has(delegation.state) || delegation.state === 'blocked') {
    return { result: 'ignored-stale', delegation, audit: null, automation: null }
  }
  // O campo explícito aponta a delegação, mas não prova o executor: o relato só vale de quem a
  // iniciou, conferido antes de gravar auditoria e relato (EN3.1).
  if (delegation.agentFingerprint !== hash(executorRef)) {
    return relatoSemCorrelacao(casa, input, executorRef,
      'Relato recusado: o executor nao e o que iniciou a delegacao.', { at })
  }
  // X11: com o cancelamento pedido, este fim do executor vindo do host é o término confirmado. O
  // relato dele não vira relato: o efeito fica incerto até a leitura de volta (EN5.6).
  if (delegation.cancellationRequest) {
    const hostEvent = `claude-subagent-stop:${executorRef}`
    const decisao = decidirCancelamentoDelegado({
      delegacao: delegation,
      evento: { gatilho: 'terminacao-confirmada', origem: 'host', evidencia: hostEvent }
    })
    if (decisao.gravar !== 'host-confirmed-termination') {
      return { result: decisao.motivo, delegation, audit: null, automation: null }
    }
    const terminacao = await confirmarTerminacaoDelegacao(casa, delegationId, { executorRef, hostEvent }, { at })
    await observarEvento(casa, {
      eventType: 'delegation-termination-confirmed',
      sessionId: input?.session_id,
      evidenceId: `claude-termination:${delegationId}:${executorRef}`,
      cwd: input?.cwd,
      status: terminacao.result,
      summary: 'Termino do executor confirmado pelo host depois do pedido de cancelamento'
    }, { at })
    return { ...terminacao, audit: null, automation: null }
  }

  const audit = await registrarDelegacaoAuditoria(casa, input, 'reported', { at })
  if (!audit.action?.id || !audit.evidence?.id) {
    return { result: 'audit-binding-required', delegation: null, audit }
  }
  const rawSummary = texto(input?.last_assistant_message, 1000)
  const transition = await receberEventoDelegacao(casa, evento({
    delegationId,
    kind: 'reported',
    executorRef,
    summary: `Relato do executor recebido (${rawSummary?.length ?? 0} caracteres).`,
    evidenceRefs: [{
      kind: 'report',
      ref: texto(input?.agent_transcript_path, 240) ?? `claude-agent-report:${executorRef}`
    }],
    eventKey: `${delegationId}:${executorRef}:report:${input?.agent_transcript_path ?? ''}`,
    at
  }), {
    reportAudit: {
      actionId: audit.action.id,
      evidenceId: audit.evidence.id
    },
    at
  })
  const improvement = await registrarRelatoAutomacaoMelhoria(casa, {
    delegationId,
    lastAssistantMessage: input?.last_assistant_message
  }, { at })
  const automation = improvement.result !== 'ignored'
    ? improvement
    : await registrarRelatoAutomacaoFalha(casa, { delegationId }, { at })
  await observarEvento(casa, {
    eventType: 'delegation-report',
    sessionId: input?.session_id,
    evidenceId: `claude-report:${delegationId}:${executorRef}`,
    cwd: input?.cwd,
    status: transition.result,
    summary: `Relato do executor recebido (${rawSummary?.length ?? 0} caracteres)`
  }, { at })
  return { ...transition, audit, automation, ...(start ? { start } : {}) }
}
