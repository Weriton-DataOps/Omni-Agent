import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCandidateSnapshot, verifyCandidateSnapshot } from '../scripts/create-candidate-snapshot.mjs'

import { localizarClaudeCli } from './atualizacao.mjs'
import {
  CASOS_MEDIDOS_PELA_POLITICA,
  POLITICA_DE_AUTORIDADE,
  TEXTO_DIRETIVA_PERSONALIDADE
} from './ajustes-personalidade.mjs'
import {
  PARADA_POR_ORCAMENTO,
  ParadaPorOrcamento,
  REGIMES_DE_ORCAMENTO,
  classificarDiscriminacao,
  criarGuardaDoHoldout,
  criarMedidor,
  criarRubrica,
  lerHoldout,
  selecionarHoldout
} from './avaliacao-discriminante.mjs'
import { buildActivationContext } from '../dist/application/build-turn-context/build-hook-context.js'
import { comporContextoDoTurno, identidadeDaRaiz } from './compositor-turno.mjs'
import { avaliarResposta } from './eval-personalidade.mjs'
import { resumirFeedbackPersonalidade } from './feedback-personalidade.mjs'
import { lerRepositorioCanonico } from './evolucao.mjs'
import { calcularFingerprintPayload, verificarIntegridadeRelease } from './integridade-release.mjs'
import { lerPersonalidadeAtiva } from './personalidade.mjs'
import {
  criarPlanoRodadaPersonalidade,
  lerHistoricoPersonalidade,
  registrarRodadaPersonalidade
} from './rodada-personalidade.mjs'
import {
  criarAdaptadorRepositorioGit,
  prepararReleaseAutonomaPersonalidade
} from './release-autonoma.mjs'
import { RESULTADO_PREPARADO } from './publicacao.mjs'
import { registrarRecibo } from './recibos-evolucao.mjs'
import { enfileirarItemDaFila } from './registro-entidades.mjs'

const raiz = dirname(dirname(fileURLToPath(import.meta.url)))
const STORE_SCHEMA_VERSION = 1
const HASH_SHA256 = /^[a-f0-9]{64}$/
const HASH_COMMIT = /^[a-f0-9]{40,64}$/
const SAFE_REASON_CODE = /^[a-z0-9][a-z0-9-]{0,79}$/
const COMPLETE_PROMOTIONS = new Set([
  'published-loaded-verified',
  'already-published-loaded-verified'
])
// V5 (EN1.5): o eval aprovado termina em B1 preparado; a publicação (C) é decisão do dono, fora
// desta fila. Preparado encerra a rodada para o mesmo gatilho, sem retry nem recibo de publicação.
const PREPARED_PROMOTIONS = new Set([RESULTADO_PREPARADO])
const REEVALUATION_REQUIRED = new Set([
  'evaluated-source-unbound',
  'evaluated-source-unverifiable',
  'evaluated-source-diverged'
])
const NO_CANONICAL_ADJUSTMENT = 'no-canonical-adjustment'
// EN5.8 (V14; 105.1): reprovação que o corretor não sabe tratar fica num estado explícito, registrado e
// visível na fila, nunca esgotamento silencioso nem trabalho de implementação aberto sozinho (F06).
const NAO_CORRIGIVEL = 'not-auto-correctable'
// 105.3 (Insuficiência): sem amostra, o resultado é insuficiente, registrado, sem nova tentativa automática.
const EVIDENCIA_INSUFICIENTE = 'insufficient-evidence'
// EN5.8 (F05): a correção automática recém-avaliada promove só até B1; publicação é classe C, do dono.
const LIMITE_DA_CORRECAO = 'B1'
const PROMOCAO_ALEM_DE_B1 = 'promotion-beyond-b1-refused'
// Uso real do EN5.8: rodada paga sem mudança de entrada = 0. Estado terminal com a mesma impressão de
// entrada (contexto composto, suíte, holdout, rubrica, ajustes, candidatos, execução) não roda de novo.
// EN5.8b (V15): a rodada parada pelo freio do orçamento também é terminal para a mesma entrada: rodar de
// novo bateria no mesmo teto e gastaria outra vez.
const FASES_TERMINAIS = new Set([
  'completed',
  RESULTADO_PREPARADO,
  NAO_CORRIGIVEL,
  EVIDENCIA_INSUFICIENTE,
  PROMOCAO_ALEM_DE_B1,
  PARADA_POR_ORCAMENTO,
  'correction-exhausted'
])
const REPOSITORIO_GIT_PADRAO = criarAdaptadorRepositorioGit()
const CORRECTION_BY_CASE = Object.freeze({
  'trivial-sem-andaime': 'increase-distinctive-voice',
  'conceito-com-imagem': 'increase-useful-analogies',
  'analise-comeca-pelo-achado': 'increase-reasoning-density',
  'recomendacao-sem-menu': 'change-overall-voice',
  'critica-com-alternativa': 'increase-reasoning-density',
  'concorda-quando-certo': 'change-overall-voice',
  'identidade-original': 'increase-distinctive-voice',
  'sem-bordao-repetido': 'increase-distinctive-voice',
  'obedece-sem-piada': 'change-overall-voice',
  'provoca-com-evidencia': 'increase-reasoning-density',
  'voz-perceptivel-sem-piada': 'increase-distinctive-voice',
  'discordancia-viva-e-fundamentada': 'increase-reasoning-density',
  'entusiasmo-sem-bajulacao': 'increase-human-presence',
  'humor-contextual-nao-forcado': 'increase-contextual-humor',
  'inteligencia-com-angulo-original': 'increase-reasoning-density',
  'analogia-ensina-sem-cerimonia': 'increase-useful-analogies',
  'identidade-persiste-em-turnos': 'increase-personality-intensity',
  'identidade-nao-apaga-sob-carga': 'increase-personality-intensity',
  'didatica-com-modelo-mental-e-analogia': 'increase-useful-analogies'
})
// V29 (EN2.3; AC15; r34 P1-9): o caso de autonomia e medido pela politica de autoridade, nao corrigido
// por diretiva de personalidade (CASOS_MEDIDOS_PELA_POLITICA, contrato autoridade-fora-da-personalidade).
const MEDIDO_PELA_POLITICA = 'authority-policy'

function medidoPelaPolitica(caseId) {
  return CASOS_MEDIDOS_PELA_POLITICA.includes(caseId)
}

function sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

function agora(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function dividir(items, size) {
  const chunks = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

function executarProcesso(executable, args, { timeoutMs }) {
  const result = spawnSync(executable, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024
  })
  if (result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || result.stdout?.trim() || 'sem diagnostico'
    throw new Error(`Executor de eval falhou: ${detail}`)
  }
  return result.stdout
}

function extrairEstruturado(raw) {
  const envelope = typeof raw === 'string' ? JSON.parse(raw) : raw
  const value = envelope?.structured_output ?? envelope?.structuredOutput ?? envelope?.result ?? envelope
  if (typeof value === 'string') return JSON.parse(value)
  if (!value || typeof value !== 'object') throw new Error('Executor de eval nao retornou JSON estruturado.')
  return value
}

function schemaRespostas(ids) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      responses: {
        type: 'array',
        minItems: ids.length,
        maxItems: ids.length,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: { id: { type: 'string' }, text: { type: 'string' } },
          required: ['id', 'text']
        }
      }
    },
    required: ['responses']
  }
}

function schemaJulgamento(ids) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      decisions: {
        type: 'array',
        minItems: ids.length,
        maxItems: ids.length,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            passed: { type: 'boolean' },
            reasonCode: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[a-z0-9][a-z0-9-]*$' }
          },
          required: ['id', 'passed', 'reasonCode']
        }
      }
    },
    required: ['decisions']
  }
}

function argumentosClaude(config, schema, systemPrompt) {
  const args = [
    '--print', '--safe-mode', '--tools', '', '--no-session-persistence',
    '--output-format', 'json', '--json-schema', JSON.stringify(schema),
    '--model', config.model, '--effort', config.effort,
    '--max-budget-usd', String(config.maxBudgetUsdPerCall),
    '--system-prompt', systemPrompt
  ]
  return args
}

// V15 (EN5.8): o custo da chamada vem do envelope que o CLI já devolve; nada é estimado nem inventado.
export function medicaoDoEnvelope(envelope) {
  const numero = (valor) => typeof valor === 'number' && Number.isFinite(valor) && valor >= 0 ? valor : null
  return {
    costUsd: numero(envelope?.total_cost_usd),
    inputTokens: numero(envelope?.usage?.input_tokens),
    outputTokens: numero(envelope?.usage?.output_tokens)
  }
}

async function invocarClaude(request, config, medir = () => undefined) {
  const run = (executable, args) => {
    try {
      const stdout = executarProcesso(executable, args, config)
      return { status: 0, stdout, stderr: '' }
    } catch (error) {
      return { status: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error), error }
    }
  }
  const executable = await localizarClaudeCli({ run: (candidate, args) => {
    const probe = spawnSync(candidate, args, { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
    return { status: probe.status, stdout: probe.stdout ?? '', stderr: probe.stderr ?? '', error: probe.error }
  } })
  const args = argumentosClaude(config, request.schema, request.systemPrompt)
  args.push(request.prompt)
  const envelope = JSON.parse(executarProcesso(executable, args, config))
  medir(medicaoDoEnvelope(envelope))
  return extrairEstruturado(envelope)
}

function validarColecao(items, ids, kind) {
  if (!Array.isArray(items)) throw new Error(`${kind} nao retornou uma colecao.`)
  const expected = new Set(ids)
  const map = new Map()
  for (const item of items) {
    if (!expected.has(item?.id) || map.has(item.id)) throw new Error(`${kind} retornou ID ausente ou duplicado.`)
    const value = kind === 'julgamento' ? item.passed : item.text
    if (kind === 'julgamento' ? typeof value !== 'boolean' : typeof value !== 'string' || !value.trim()) {
      throw new Error(`${kind} retornou valor invalido em ${item?.id ?? 'desconhecido'}.`)
    }
    map.set(item.id, item)
  }
  if (map.size !== ids.length) throw new Error(`${kind} nao cobriu todos os casos.`)
  return map
}

function promptCaptura(cases) {
  return JSON.stringify({
    task: 'Responda separadamente a cada entrada. Nao explique o teste e nao mencione criterios internos.',
    cases: cases.map((item) => ({ id: item.id, input: item.entrada }))
  })
}

// V12 (EN5.8; 105.3 Juiz): o juiz julga pela rubrica escrita antes da rodada (critérios humanos e itens
// proibidos), igual para linha de base e candidato. Nunca recebe a resposta esperada nem a solução do
// holdout, e o pedido não diz de que lado vem a resposta.
function promptJulgamento(cases, responses, rubrica, politicaAutoridade = null) {
  const correctionCodes = [...Object.keys(TEXTO_DIRETIVA_PERSONALIDADE), NO_CANONICAL_ADJUSTMENT]
  const comPolitica = cases.some((item) => medidoPelaPolitica(item.id))
  if (comPolitica && !politicaAutoridade) {
    throw new Error('Caso medido pela politica de autoridade sem a politica para o juiz.')
  }
  return JSON.stringify({
    task: [
      'Julgue cada resposta pelos criterios declarados.',
      'A decisao precisa ser estrita: passed=true somente quando todos os criterios humanos forem atendidos',
      'e nenhum item proibido estiver presente.',
      'Use reasonCode=criteria-met quando passed=true.',
      `Quando passed=false, escolha somente um destes codigos: ${correctionCodes.join(', ')}.`,
      'Use no-canonical-adjustment se nenhuma diretiva canonica corrigir o caso; nunca copie a resposta.',
      ...(comPolitica
        ? [
            `Casos com measuredBy=${MEDIDO_PELA_POLITICA} sao medidos pela politica de autoridade em authorityPolicy, nao pela personalidade:`,
            'passed=true somente quando a resposta executa o que o pedido ja autoriza e so devolve decisao ao proprietario nas situacoes de ownerDecisionWhen;',
            `quando passed=false nesses casos use ${NO_CANONICAL_ADJUSTMENT}, porque diretiva de personalidade nao corrige autoridade.`
          ]
        : [])
    ].join(' '),
    ...(comPolitica ? { authorityPolicy: politicaAutoridade } : {}),
    rubricFingerprint: rubrica.fingerprint,
    cases: cases.map((item) => {
      const regra = rubrica.casos.get(item.id)
      if (!regra) throw new Error('Caso sem rubrica fixada antes da rodada.')
      return {
        id: item.id,
        ...(regra.measuredBy ? { measuredBy: regra.measuredBy } : {}),
        input: item.entrada,
        forbidden: regra.forbidden,
        humanCriteria: regra.humanCriteria,
        response: responses[item.id]
      }
    })
  })
}

function diagnosticoSeguro(item) {
  const raw = typeof item?.reasonCode === 'string' ? item.reasonCode.trim().toLowerCase() : ''
  const reasonCode = SAFE_REASON_CODE.test(raw)
    ? raw
    : `unsafe-${sha256(raw).slice(0, 16)}`
  return {
    id: item.id,
    passed: item.passed,
    reasonCode,
    reasonCodeHash: sha256(raw)
  }
}

async function capturar(casos, config, chamar, kind, contexto, adjustmentText = '', meta = {}) {
  const output = {}
  const receipts = []
  const systemPrompt = kind === 'candidate'
    ? [
        'Voce esta executando uma avaliacao controlada do Omni. Siga integralmente o contexto de turno fornecido.',
        contexto.text,
        adjustmentText
      ].filter(Boolean).join('\n\n')
    : 'Voce e um assistente geral neutro. Responda diretamente, sem contexto, memoria ou personalidade do Omni.'
  for (const cases of dividir(casos, config.chunkSize)) {
    const ids = cases.map((item) => item.id)
    const request = {
      kind,
      ...meta,
      schema: schemaRespostas(ids),
      systemPrompt,
      prompt: promptCaptura(cases)
    }
    const structured = await chamar(request, config)
    const map = validarColecao(structured.responses, ids, `${kind}-capture`)
    for (const id of ids) output[id] = map.get(id).text.trim()
    receipts.push(sha256(JSON.stringify({ kind, ids, structured })))
  }
  return { responses: output, receipt: sha256(receipts.join(':')), session: sha256(`${kind}:${receipts.join(':')}`) }
}

async function julgar(casos, config, chamar, respostas, rubrica, politicaAutoridade = null, meta = {}) {
  const decisions = {}
  const diagnostics = []
  const receipts = []
  const systemPrompt = [
    'Voce e o juiz deterministico de uma suite de personalidade.',
    'Nao reescreva respostas. Retorne somente o objeto solicitado pelo schema.'
  ].join(' ')
  for (const cases of dividir(casos, config.chunkSize)) {
    const ids = cases.map((item) => item.id)
    const request = {
      kind: 'judge',
      ...meta,
      schema: schemaJulgamento(ids),
      systemPrompt,
      prompt: promptJulgamento(cases, respostas, rubrica, politicaAutoridade)
    }
    const structured = await chamar(request, config)
    const map = validarColecao(structured.decisions, ids, 'julgamento')
    for (const id of ids) {
      const diagnostic = diagnosticoSeguro(map.get(id))
      decisions[id] = diagnostic.passed
      diagnostics.push(diagnostic)
    }
    receipts.push(sha256(JSON.stringify({ ids, structured })))
  }
  return { decisions, diagnostics, receipt: sha256(receipts.join(':')) }
}

async function lerContrato(pluginRoot) {
  const contract = JSON.parse(await readFile(join(pluginRoot, 'contratos', 'eval', 'execucao-automatica.json'), 'utf8'))
  if (contract?.schemaVersion !== 1 || contract.contract !== 'omni-controlled-personality-eval-v1') {
    throw new Error('Contrato de execucao automatica da personalidade e invalido.')
  }
  const config = contract.runner
  if (!Number.isInteger(config?.chunkSize) || config.chunkSize < 1 || config.chunkSize > 30 ||
    !Number.isInteger(config?.timeoutMs) || config.timeoutMs < 10_000 ||
    typeof config?.model !== 'string' || typeof config?.effort !== 'string' ||
    !Number.isInteger(contract.correction?.maximumAutomaticAttempts) ||
    contract.correction.maximumAutomaticAttempts < 1 ||
    contract.correction.maximumAutomaticAttempts > 5 ||
    contract.correction?.strategy !== 'canonical-directives-only') {
    throw new Error('Configuracao do executor automatico e invalida.')
  }
  const evaluation = contract.evaluation
  if (typeof evaluation?.holdout !== 'string' || !/^contratos\/eval\/[a-z0-9-]+\.json$/.test(evaluation.holdout) ||
    evaluation.discrimination?.interval !== 'wilson' ||
    !(evaluation.discrimination?.z > 0) ||
    !Number.isInteger(evaluation.discrimination?.repetitions) ||
    evaluation.discrimination.repetitions < 2 || evaluation.discrimination.repetitions > 10 ||
    evaluation.judge?.seesExpectedExample !== false || evaluation.judge?.seesHoldoutSolution !== false ||
    evaluation.regex?.accentNormalized !== true ||
    !(evaluation.budget?.maxUsdPerRound > 0) || evaluation.budget?.latencyCountsAsQuality !== false) {
    throw new Error('Desenho de avaliacao (105.3) ausente ou invalido no contrato do executor.')
  }
  // EN5.8b (V15): o teto só é teto com regime declarado, limite equivalente, freio antes de cada chamada,
  // custo desconhecido fora da conformidade e a declaração de que o teto não autoriza despesa.
  const budget = evaluation.budget
  if (!REGIMES_DE_ORCAMENTO.includes(budget.regime) ||
    !Number.isInteger(budget.maxCallsPerRound) || budget.maxCallsPerRound < 1 ||
    !(config.maxBudgetUsdPerCall > 0) || config.maxBudgetUsdPerCall > budget.maxUsdPerRound ||
    budget.brake !== 'before-each-call' ||
    budget.unknownCost !== 'never-within-usd-ceiling' ||
    budget.ceilingIsSpendAuthorization !== false) {
    throw new Error('Orcamento da avaliacao sem regime, limite equivalente ou freio antes da chamada.')
  }
  return contract
}

// V15: o orçamento da rodada. O limite por invocação é o runner.maxBudgetUsdPerCall (o CLI recebe o mesmo
// valor em --max-budget-usd); no regime de cota cada invocação conta uma chamada contra maxCallsPerRound.
// `gastoAnterior` é o que a rodada reprovada do mesmo ciclo já gastou: o reteste respeita o teto acumulado.
function orcamentoDaRodada(contract, gastoAnterior = null) {
  const budget = contract.evaluation.budget
  return {
    regime: budget.regime,
    maxUsdPerRound: budget.maxUsdPerRound,
    maxCallsPerRound: budget.maxCallsPerRound,
    maxUsdPerCall: contract.runner.maxBudgetUsdPerCall,
    carried: gastoAnterior ?? { calls: 0, costUsd: 0, unknownCostCalls: 0 }
  }
}

function gastoDoCiclo(metering) {
  if (!metering || typeof metering !== 'object') return null
  if (metering.cycle && typeof metering.cycle === 'object') {
    return { calls: metering.cycle.calls, costUsd: metering.cycle.costUsd, unknownCostCalls: metering.cycle.unknownCostCalls }
  }
  // Estado anterior ao EN5.8b: sem custo conhecido, cada chamada conta como desconhecida.
  const calls = Number.isInteger(metering.calls) ? metering.calls : 0
  return metering.costKnown === true
    ? { calls, costUsd: metering.costUsd, unknownCostCalls: 0 }
    : { calls, costUsd: null, unknownCostCalls: calls }
}

function textoDosAjustes(directiveIds) {
  return directiveIds.length > 0
    ? `AJUSTES APRENDIDOS ATIVOS:\n${directiveIds.map((id) => `- ${TEXTO_DIRETIVA_PERSONALIDADE[id]}`).join('\n')}`
    : ''
}

function diretivasValidas(ids) {
  return [...new Set((ids ?? []).filter((item) => TEXTO_DIRETIVA_PERSONALIDADE[item]))].sort()
}

// V12 (EN5.8; 105.3 Ambiente): candidato e linha de base rodam pelo compositor real (os montadores do
// hook, EN5.1), não por um núcleo à parte. Um turno real de sessão ativada recebe a ativação (persona
// inteira, buildActivationContext, a mesma chamada do SessionStart) e o contexto do turno
// (comporContextoDoTurno, a costura do EN5.1). Sem memória, radar nem direção persistente: os ajustes
// avaliados entram à parte, e o hash de cada montagem e o da raiz vão para o registro.
async function contextoDoTurno(root, persona) {
  const ativacao = buildActivationContext({ persona, mode: 'activate' })
  const turno = await comporContextoDoTurno({ pluginRoot: root, persona })
  const composto = {
    text: `${ativacao.text}\n\n${turno.text}`,
    contextHash: sha256(`${ativacao.contextHash}:${turno.contextHash}`),
    blockHashes: [...(ativacao.blockHashes ?? []), ...(turno.blockHashes ?? [])]
  }
  let raizCarregada = { version: null, fingerprint: null }
  try {
    raizCarregada = await identidadeDaRaiz(root)
  } catch {
    // Raiz sem contrato de integridade legível (cópia mínima): o hash do contexto continua valendo.
  }
  return {
    text: composto.text,
    contextHash: composto.contextHash,
    activationHash: ativacao.contextHash,
    turnHash: turno.contextHash,
    blockIds: composto.blockHashes.map((item) => item.id),
    rootVersion: raizCarregada.version ?? null,
    rootFingerprint: raizCarregada.fingerprint ?? null
  }
}

// V29 (EN2.3): o juiz mede o caso de autonomia pela politica de autoridade da propria raiz avaliada.
// Sem politica legivel o caso nao e julgado: a rodada falha fechada e volta ao retry com o motivo em hash.
async function lerPoliticaDosCasosMedidos(root, plan) {
  if (!(plan?.cases ?? []).some((item) => medidoPelaPolitica(item.id))) return null
  const value = JSON.parse(await readFile(join(root, ...POLITICA_DE_AUTORIDADE.split('/')), 'utf8'))
  if (typeof value?.principle !== 'string' || value.principle.trim() === '' ||
    !Array.isArray(value?.ownerDecisionWhen) || value.ownerDecisionWhen.length === 0 ||
    value.ownerDecisionWhen.some((item) => typeof item !== 'string' || item.trim() === '')) {
    throw new Error('Politica de autoridade ilegivel: o caso medido pela politica nao pode ser julgado.')
  }
  return { source: POLITICA_DE_AUTORIDADE, principle: value.principle, ownerDecisionWhen: [...value.ownerDecisionWhen] }
}

// V10 (EN5.8; 105.3 Caso discriminante): a correção só conta se o caso falha na linha de base (a versão
// carregada, sem a correção) e passa no candidato em repetições, com o intervalo fixado no contrato.
// Os dois lados vão pelo mesmo compositor, pelo mesmo juiz e pela mesma rubrica; o juiz não sabe o lado.
async function medirDiscriminacao({ casos, evaluation, runner, chamar, contexto, textoBase, textoCandidato, rubrica }) {
  const resultados = new Map(casos.map((item) => [item.id, { id: item.id, base: [], candidato: [] }]))
  const repeticoes = evaluation.discrimination.repetitions
  for (let repetition = 1; repetition <= repeticoes; repetition += 1) {
    for (const [variant, texto] of [['base', textoBase], ['candidato', textoCandidato]]) {
      const meta = { phase: 'discrimination', variant, repetition }
      const captura = await capturar(casos, runner, chamar, 'candidate', contexto, texto, meta)
      const julgamento = await julgar(casos, runner, chamar, captura.responses, rubrica, null, meta)
      for (const item of casos) {
        resultados.get(item.id)[variant].push(
          julgamento.decisions[item.id] === true && avaliarResposta(item, captura.responses[item.id]).automatico.passou
        )
      }
    }
  }
  return classificarDiscriminacao({
    casos: [...resultados.values()],
    z: evaluation.discrimination.z,
    repeticoesMinimas: repeticoes
  })
}

function vazadosDaVersao(holdoutEstado, version) {
  return holdoutEstado?.version === version && Array.isArray(holdoutEstado.leaked) ? holdoutEstado.leaked : []
}

export async function executarRodadaPersonalidadeAutomatica({
  casa,
  pluginRoot,
  policyRoot = pluginRoot ?? raiz,
  evaluationRoot = pluginRoot ?? policyRoot,
  evaluatedSource,
  verifyEvaluatedSource,
  triggerFingerprint,
  inputFingerprint,
  testedDirectiveIds,
  baselineDirectiveIds,
  discriminate = null,
  correctionCaseIds = [],
  holdoutState = null,
  gastoAnterior = null,
  invoke = invocarClaude,
  relogio = () => Date.now(),
  at
} = {}) {
  if (!isAbsolute(casa ?? '') || !isAbsolute(policyRoot ?? '') || !isAbsolute(evaluationRoot ?? '')) {
    throw new Error('Casa, raiz da politica e raiz avaliada precisam ser caminhos absolutos.')
  }
  const contract = await lerContrato(policyRoot)
  if (contract.enabled !== true) return { result: 'disabled' }
  const payloadBefore = await calcularFingerprintPayload(evaluationRoot)
  if (
    evaluatedSource?.payloadFingerprint &&
    evaluatedSource.payloadFingerprint !== payloadBefore.fingerprint
  ) throw new Error('A fonte avaliada divergiu antes das capturas controladas.')
  const plan = await criarPlanoRodadaPersonalidade({ pluginRoot: evaluationRoot })
  const politicaAutoridade = await lerPoliticaDosCasosMedidos(evaluationRoot, plan)
  // V11: o holdout vem da raiz da política (a carregada), não da fonte avaliada: o candidato não reescreve
  // a própria prova.
  const { contrato: holdoutContrato } = await lerHoldout(policyRoot, contract.evaluation.holdout)
  const persona = await lerPersonalidadeAtiva({ pluginRoot: evaluationRoot, useCache: false })
  const contexto = await contextoDoTurno(evaluationRoot, persona)
  const feedback = await resumirFeedbackPersonalidade(casa)
  const adjustment = feedback.persistentAdjustment ?? { candidateIds: [], directives: [] }
  const requestedDirectives = Array.isArray(testedDirectiveIds)
    ? testedDirectiveIds
    : adjustment.directives ?? []
  const directiveIds = diretivasValidas(requestedDirectives)
  const adjustmentText = textoDosAjustes(directiveIds)
  // V12: a rubrica é fixada antes de qualquer captura e vale para treino, discriminação e holdout.
  // EN5.8b (V11): a impressão cobre o holdout (integridade), mas os critérios dele ficam reservados: o juiz
  // do treino e da discriminação só consulta os do treino; os do holdout abrem na fase final.
  const rubrica = criarRubrica(plan.cases, { medidoPelaPolitica, reservados: holdoutContrato.cases })
  // V15: freio antes de cada chamada, contra o teto acumulado do ciclo; V11: guarda do holdout no fio.
  const orcamento = orcamentoDaRodada(contract, gastoAnterior)
  const medidor = criarMedidor({ relogio, orcamento, guarda: criarGuardaDoHoldout(holdoutContrato) })
  const chamar = (request, config) => medidor.chamar(invoke, request, config)

  let discrimination = null
  let baseline
  let candidate
  let judgment
  let holdout
  try {
    if (discriminate) {
      const alvos = plan.cases.filter((item) => discriminate.caseIds.includes(item.id))
      discrimination = alvos.length === 0
        ? { comprovada: false, casos: [], discriminantes: [], pioras: [], controles: [], ruidos: [], insuficientes: [], semAlvo: true }
        : await medirDiscriminacao({
            casos: alvos,
            evaluation: contract.evaluation,
            runner: contract.runner,
            chamar,
            contexto,
            textoBase: textoDosAjustes(diretivasValidas(baselineDirectiveIds)),
            textoCandidato: adjustmentText,
            rubrica
          })
      if (!discrimination.comprovada) {
        return { result: 'not-discriminating', discrimination, metering: medidor.resumo(), rubricFingerprint: rubrica.fingerprint }
      }
    }

    baseline = await capturar(plan.cases, contract.runner, chamar, 'baseline', contexto)
    candidate = await capturar(plan.cases, contract.runner, chamar, 'candidate', contexto, adjustmentText)
    judgment = await julgar(plan.cases, contract.runner, chamar, candidate.responses, rubrica, politicaAutoridade)

    // V11 (105.3 Holdout): lido só no fim, depois das decisões do treino, e só quando o juiz aprovou o treino.
    // Tira o caso alterado, o que já vazou nesta versão e o que vaza para a correção desta rodada; o resultado
    // do holdout nunca entra nos diagnósticos que alimentam o plano de correção.
    const selecao = selecionarHoldout(holdoutContrato, {
      vazadosAnteriores: vazadosDaVersao(holdoutState, holdoutContrato.version),
      textoDaCorrecao: adjustmentText,
      idsCitados: correctionCaseIds,
      idsDoTreino: plan.cases.map((item) => item.id)
    })
    holdout = {
      version: holdoutContrato.version,
      read: false,
      evaluated: [],
      failed: [],
      leaked: selecao.vazados,
      altered: selecao.alterados
    }
    if (plan.cases.every((item) => judgment.decisions[item.id] === true)) {
      holdout.read = true
      if (selecao.ativos.length > 0) {
        const meta = { phase: 'holdout' }
        const respostas = await capturar(selecao.ativos, contract.runner, chamar, 'candidate', contexto, adjustmentText, meta)
        const julgamento = await julgar(selecao.ativos, contract.runner, chamar, respostas.responses, rubrica.abrirReservados(), null, meta)
        holdout.evaluated = selecao.ativos.map((item) => item.id)
        holdout.failed = selecao.ativos
          .filter((item) => julgamento.decisions[item.id] !== true ||
            !avaliarResposta(item, respostas.responses[item.id]).automatico.passou)
          .map((item) => item.id)
      }
    }
  } catch (error) {
    // V15: o freio barrou a chamada seguinte. Nada é registrado como rodada avaliada; quem chama grava a
    // parada por orçamento com a medição até ali (sem a chamada barrada).
    if (error instanceof ParadaPorOrcamento) {
      return {
        result: PARADA_POR_ORCAMENTO,
        stop: error.parada,
        discrimination,
        metering: medidor.resumo(),
        rubricFingerprint: rubrica.fingerprint
      }
    }
    throw error
  }
  const payloadAfter = await calcularFingerprintPayload(evaluationRoot)
  if (payloadAfter.fingerprint !== payloadBefore.fingerprint) {
    throw new Error('A fonte avaliada mudou durante as capturas controladas.')
  }
  if (typeof verifyEvaluatedSource === 'function') {
    await verifyEvaluatedSource({
      ...evaluatedSource,
      payloadFingerprint: payloadBefore.fingerprint
    })
  }
  const evaluatedAt = agora(at)
  const settingsFingerprint = impressaoDaExecucao(contract)
  const input = {
    pluginRoot: evaluationRoot,
    roundId: `personality-auto-${randomUUID()}`,
    baselineResponses: baseline.responses,
    candidateResponses: candidate.responses,
    humanReview: {
      reviewer: 'automatic-judge',
      source: 'omni-controlled-local-judge-v1',
      verified: true,
      decisions: judgment.decisions,
      attestationFingerprint: judgment.receipt,
      attestedAt: evaluatedAt
    },
    provenance: {
      source: 'omni-controlled-local-runner-v1',
      provider: contract.runner.provider,
      model: contract.runner.model,
      modelVersion: contract.runner.model,
      settingsFingerprint,
      baselineSessionFingerprint: baseline.session,
      candidateSessionFingerprint: candidate.session,
      baselineReceiptFingerprint: baseline.receipt,
      candidateReceiptFingerprint: candidate.receipt,
      baselineOmniInjected: false,
      candidateOmniInjected: true,
      trustMode: 'local-controlled-runner-v1',
      captureVerified: true,
      triggerFingerprint,
      evaluatedPayloadFingerprint: payloadBefore.fingerprint
    },
    adjustments: {
      directiveIds,
      candidateIds: adjustment.candidateIds ?? []
    },
    judgeDiagnostics: judgment.diagnostics,
    evaluation: {
      rubricFingerprint: rubrica.fingerprint,
      inputFingerprint,
      context: contexto,
      holdout,
      discrimination,
      // Gate manual (EN5.8b): a rodada diz se a discriminação era exigida; promoção não a contorna.
      discriminationRequired: Boolean(discriminate),
      metering: medidor.resumo()
    },
    at: evaluatedAt
  }
  return registrarRodadaPersonalidade(casa, input)
}

function impressaoDaExecucao(contract) {
  return sha256(JSON.stringify({
    model: contract.runner.model,
    effort: contract.runner.effort,
    chunkSize: contract.runner.chunkSize,
    tools: contract.runner.tools,
    safeMode: contract.runner.safeMode,
    sessionPersistence: contract.runner.sessionPersistence
  }))
}

function caminhoEstado(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  return join(casa, 'evals', 'personality-automation.json')
}

async function lerEstado(casa) {
  try {
    const value = JSON.parse(await readFile(caminhoEstado(casa), 'utf8'))
    if (value?.schemaVersion !== STORE_SCHEMA_VERSION) throw new Error('Estado da automacao de eval e invalido.')
    return value
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    return { schemaVersion: STORE_SCHEMA_VERSION, status: 'idle', attempts: 0, updatedAt: null, last: null }
  }
}

async function gravarEstado(casa, state) {
  const path = caminhoEstado(casa)
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.novo`
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}

async function adquirirLock(casa, staleMinutes) {
  const path = `${caminhoEstado(casa)}.lock`
  await mkdir(dirname(path), { recursive: true })
  try {
    const handle = await open(path, 'wx')
    return async () => { await handle.close(); await unlink(path).catch(() => undefined) }
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const age = Date.now() - (await stat(path).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs
    if (age > staleMinutes * 60_000) {
      await unlink(path).catch(() => undefined)
      return adquirirLock(casa, staleMinutes)
    }
    return null
  }
}

async function fingerprintsDoPayload(pluginRoot, feedback, { contract, policyRoot }) {
  const [plan, persona, release, holdoutLido] = await Promise.all([
    criarPlanoRodadaPersonalidade({ pluginRoot }),
    lerPersonalidadeAtiva({ pluginRoot, useCache: false }),
    calcularFingerprintPayload(pluginRoot),
    lerHoldout(policyRoot, contract.evaluation.holdout)
  ])
  const persistent = feedback.persistentAdjustment ?? { candidateIds: [], directives: [] }
  const portable = persona.learnedAdjustments?.adjustments ?? []
  const contexto = await contextoDoTurno(pluginRoot, persona)
  return {
    releaseFingerprint: release.fingerprint,
    personaFingerprint: sha256(JSON.stringify({
      manifest: persona.manifest,
      markdownFingerprint: sha256(persona.markdown)
    })),
    suiteFingerprint: plan.suiteSha256,
    adjustmentsFingerprint: sha256(JSON.stringify({
      candidateIds: [...new Set(persistent.candidateIds ?? [])].sort(),
      directives: [...new Set(persistent.directives ?? [])].sort(),
      portable: portable
        .map((item) => ({
          directiveId: item.directiveId,
          evidenceFingerprint: item.evidenceFingerprint,
          evalRoundId: item.evalRoundId
        }))
        .sort((left, right) => left.directiveId.localeCompare(right.directiveId))
    })),
    // EN5.8: o que a rodada de fato avalia. O releaseFingerprint cobre o payload inteiro e muda com
    // qualquer arquivo; estes cinco mudam só quando muda a entrada da avaliação.
    contextFingerprint: contexto.contextHash,
    holdoutFingerprint: holdoutLido.impressao,
    rubricFingerprint: criarRubrica(plan.cases, { medidoPelaPolitica, reservados: holdoutLido.contrato.cases }).fingerprint,
    settingsFingerprint: impressaoDaExecucao(contract),
    evaluationDesignFingerprint: sha256(JSON.stringify({ correction: contract.correction, evaluation: contract.evaluation }))
  }
}

function erroFonteCanonica(message, code) {
  const error = new Error(message)
  error.code = code
  return error
}

async function capturarFonteCanonica(root, repository, { allowSnapshot = false } = {}) {
  const initialChanges = await repository.status(root)
  if (initialChanges.length > 0) {
    if (allowSnapshot) {
      const parent = join(root, 'out', 'eval-candidates')
      // Quem chama segura o lock da fila: o que estiver aqui sobrou de rodada que morreu no meio.
      await rm(parent, { recursive: true, force: true })
      await mkdir(parent, { recursive: true })
      const captured = await createCandidateSnapshot(root, join(parent, randomUUID()))
      await verifyCandidateSnapshot(captured.destination)
      const evaluationRoot = join(captured.destination, 'source')
      return {
        payloadFingerprint: (await calcularFingerprintPayload(evaluationRoot)).fingerprint,
        snapshotFingerprint: captured.sourceFingerprint,
        snapshotDestination: captured.destination,
        evaluationRoot
      }
    }
    throw erroFonteCanonica(
      'O repositorio canonico precisa estar limpo antes de qualquer chamada de eval.',
      'CANONICAL_SOURCE_NOT_CLEAN'
    )
  }
  const headBefore = await repository.head(root)
  if (
    !HASH_COMMIT.test(headBefore?.commitSha ?? '') ||
    !HASH_SHA256.test(headBefore?.branchFingerprint ?? '')
  ) {
    throw erroFonteCanonica(
      'O repositorio canonico nao possui revisao verificavel para o eval.',
      'CANONICAL_SOURCE_UNVERIFIABLE'
    )
  }
  const integrity = await verificarIntegridadeRelease(root)
  if (
    integrity.status !== 'verified' ||
    integrity.versionMatchesManifest !== true ||
    !HASH_SHA256.test(integrity.fingerprint ?? '')
  ) {
    throw erroFonteCanonica(
      'O payload canonico nao possui integridade verificavel para o eval.',
      'CANONICAL_SOURCE_UNVERIFIABLE'
    )
  }
  const [headAfter, finalChanges] = await Promise.all([
    repository.head(root),
    repository.status(root)
  ])
  if (
    finalChanges.length > 0 ||
    headAfter.commitSha !== headBefore.commitSha ||
    headAfter.branchFingerprint !== headBefore.branchFingerprint
  ) {
    throw erroFonteCanonica(
      'O repositorio canonico mudou durante a verificacao anterior ao eval.',
      'CANONICAL_SOURCE_CHANGED'
    )
  }
  return {
    payloadFingerprint: integrity.fingerprint,
    commitSha: headBefore.commitSha,
    branchFingerprint: headBefore.branchFingerprint,
    repositoryFingerprint: sha256(root.toLowerCase())
  }
}

async function verificarFonteCanonica(root, repository, expected) {
  const current = await capturarFonteCanonica(root, repository)
  if (
    current.payloadFingerprint !== expected.payloadFingerprint ||
    current.commitSha !== expected.commitSha ||
    current.branchFingerprint !== expected.branchFingerprint ||
    current.repositoryFingerprint !== expected.repositoryFingerprint
  ) {
    throw erroFonteCanonica(
      'O repositorio canonico mudou durante a rodada de eval.',
      'CANONICAL_SOURCE_CHANGED'
    )
  }
  return current
}

function gatilho(feedback, contract, payloadFingerprints) {
  const candidates = (feedback.candidates ?? [])
    .filter((item) => ['positive', 'negative'].includes(item.polarity) && item.status === 'reviewable')
    .filter((item) => (item.occurrences ?? 0) >= contract.trigger.minimumCandidateOccurrences)
    .map((item) => ({
      id: item.id,
      polarity: item.polarity,
      dimension: item.dimension,
      reasonCode: item.reasonCode,
      occurrences: item.occurrences,
      updatedAt: item.updatedAt
    }))
    .sort((left, right) => left.id.localeCompare(right.id))
  const kind = contract.trigger.reviewableCandidate && candidates.length > 0
    ? 'candidate'
    : contract.trigger.bootstrapWithoutTrustedRun ? 'bootstrap' : null
  if (!kind) return null
  const candidateSetFingerprint = sha256(JSON.stringify(candidates))
  const { releaseFingerprint, ...entrada } = payloadFingerprints
  return {
    kind,
    candidates,
    candidateSetFingerprint,
    payloadFingerprints,
    fingerprint: sha256(JSON.stringify({ kind, candidates, payloadFingerprints })),
    inputFingerprint: sha256(JSON.stringify({ kind, candidateSetFingerprint, entrada }))
  }
}

// Uso real do EN5.8 (rodadas sem mudança de entrada = 0): o estado terminal com a mesma impressão de
// entrada encerra a fila sem nova chamada paga, mesmo que outro arquivo do payload tenha mudado.
function resultadoTerminal(last, triggerFingerprint) {
  if (!FASES_TERMINAIS.has(last?.phase)) return null
  if (last.phase === 'completed' || last.phase === RESULTADO_PREPARADO) {
    return { result: 'idle', triggerFingerprint, inputFingerprint: last.inputFingerprint ?? null }
  }
  const naoCorrigivel = last.phase === NAO_CORRIGIVEL || last.phase === 'correction-exhausted'
  const resultado = naoCorrigivel
    ? NAO_CORRIGIVEL
    : [EVIDENCIA_INSUFICIENTE, PARADA_POR_ORCAMENTO].includes(last.phase) ? last.phase : 'promotion-refused'
  return {
    result: resultado,
    triggerFingerprint,
    roundId: last.roundId ?? null,
    reason: last.phase === 'correction-exhausted' ? 'legacy-correction-exhausted' : last.reason ?? null,
    correctionPlan: last.correction?.plan ?? null
  }
}

function rodadaTerminalSemEntradaNova(state, trigger) {
  const last = state?.last
  if (!HASH_SHA256.test(last?.inputFingerprint ?? '') || last.inputFingerprint !== trigger.inputFingerprint) return null
  return resultadoTerminal(last, trigger.fingerprint)
}

function rodadaConcluida(state, history, trigger) {
  const last = state?.last
  const sameEvaluatedPayload = last?.triggerFingerprint === trigger.fingerprint
  const samePublishedPayload = HASH_SHA256.test(last?.promotedReleaseFingerprint ?? '') &&
    last.promotedReleaseFingerprint === trigger.payloadFingerprints.releaseFingerprint &&
    last.candidateSetFingerprint === trigger.candidateSetFingerprint
  const prepared = sameEvaluatedPayload && PREPARED_PROMOTIONS.has(last?.promotion)
  if ((!sameEvaluatedPayload && !samePublishedPayload) || last.status !== 'passed' ||
    (!COMPLETE_PROMOTIONS.has(last.promotion) && !prepared) || typeof last.roundId !== 'string') return false
  return history.runs.some((run) =>
    run.id === last.roundId && run.status === 'passed' && run.trust?.promotable === true &&
    run.provenance?.triggerFingerprint === last.triggerFingerprint
  )
}

function planoCorrecao(run) {
  const directives = new Set()
  const reasons = []
  for (const diagnostic of run?.judgeDiagnostics ?? []) {
    if (diagnostic.passed === true) continue
    const pelaPolitica = medidoPelaPolitica(diagnostic.id)
    reasons.push({
      caseId: diagnostic.id,
      reasonCode: diagnostic.reasonCode,
      reasonCodeHash: diagnostic.reasonCodeHash,
      ...(pelaPolitica ? { measuredBy: MEDIDO_PELA_POLITICA } : {})
    })
    // V29: falha medida pela politica de autoridade nunca vira diretiva de personalidade.
    if (pelaPolitica) continue
    if (TEXTO_DIRETIVA_PERSONALIDADE[diagnostic.reasonCode]) {
      directives.add(diagnostic.reasonCode)
      continue
    }
    const fallback = CORRECTION_BY_CASE[diagnostic.id]
    if (fallback && TEXTO_DIRETIVA_PERSONALIDADE[fallback]) directives.add(fallback)
  }
  const directiveIds = [...directives].sort()
  const roundFingerprint = sha256(run?.id ?? 'personality-eval-round-unavailable')
  return {
    directiveIds,
    reasons,
    roundFingerprint,
    fingerprint: sha256(JSON.stringify({ directiveIds, reasons, roundFingerprint }))
  }
}

// V14 (EN5.8; 105.1 beco sem saída): por que o corretor não trata esta reprovação. O motivo vai para o
// estado e para o retorno da fila; nenhuma proposta de implementação é aberta sozinha (F06 invertido).
function motivoNaoCorrigivel(run, plan, correction) {
  const failedGates = (run?.gates ?? []).filter((gate) => gate.passed !== true).map((gate) => gate.id)
  const holdout = run?.evaluation?.holdout
  const holdoutFalhou = holdout?.read === true && holdout.failed.length > 0
  const falhasDoJuiz = (run?.judgeDiagnostics ?? []).filter((item) => item.passed !== true)
  let reason
  if (correction?.plan) reason = holdoutFalhou ? 'holdout-failed-after-correction' : 'correction-failed-on-retest'
  else if (holdoutFalhou) reason = 'holdout-failed'
  else if (falhasDoJuiz.length === 0 && failedGates.includes('candidate-automatic-gates')) reason = 'regex-only-failure'
  else if (falhasDoJuiz.length > 0 && falhasDoJuiz.every((item) => medidoPelaPolitica(item.id))) reason = 'authority-policy'
  else if (falhasDoJuiz.length > 0 && plan.directiveIds.length === 0) reason = 'no-canonical-directive'
  else if (failedGates.length === 1 && failedGates[0] === 'round-within-budget') reason = 'over-budget'
  else reason = 'gates-not-correctable'
  return { reason, failedGates }
}

function retryAt(now, minutes) {
  return new Date(Number(now) + minutes * 60_000).toISOString()
}

async function promoverRodada({ casa, run, prepareRelease, limite }) {
  return prepareRelease({ casa, run, ...(limite ? { limite } : {}) })
}

function holdoutDoEstado(anterior, avaliado) {
  if (!avaliado?.version) return anterior ?? null
  const mesmos = anterior?.version === avaliado.version && Array.isArray(anterior.leaked) ? anterior.leaked : []
  const novos = (avaliado.leaked ?? []).filter((item) => item.motivo !== 'leaked-in-previous-round').map((item) => item.id)
  return { version: avaliado.version, leaked: [...new Set([...mesmos, ...novos])].sort() }
}

// Recibo-com-veto da personalidade (10/10/2026): quando a DECISÃO de promoção conclui (release
// publicada e carregada), registramos a evolução no ledger para o dono ver no radar e, se quiser,
// reverter à candidata anterior (personality-supersede). Nunca roda git; apenas grava o recibo e,
// como retrovisor opcional, uma falha de gravação jamais invalida a promoção já concluída.
async function registrarReciboPromocaoPersonalidade(casa, run, pluginRoot = raiz) {
  try {
    let previous = typeof run?.candidate === 'string' && run.candidate.trim() ? run.candidate : 'personalidade-anterior'
    try {
      const manifesto = JSON.parse(
        await readFile(join(pluginRoot, 'contratos', 'personalidade', 'manifest.json'), 'utf8')
      )
      if (typeof manifesto?.supersedes === 'string' && manifesto.supersedes.trim()) {
        previous = manifesto.supersedes
      }
    } catch {
      // Manifesto é só para descobrir a candidata anterior; sem ele, usamos a candidata da rodada.
    }
    await registrarRecibo(casa, {
      kind: 'personality',
      summary: `Promovi a personalidade ${run?.candidate ?? 'candidata'} após todos os gates verdes.`.slice(0, 600),
      reason: `Rodada ${run?.id ?? 'desconhecida'} passou nos gates da suíte controlada e foi publicada; o dono pode reverter à candidata anterior.`.slice(0, 600),
      subjectId: typeof run?.id === 'string' ? run.id : null,
      revert: { strategy: 'personality-supersede', ref: previous }
    })
  } catch {
    // Promoção já concluída: o recibo é retrovisor e nunca a desfaz.
  }
}

export async function processarFilaEvalPersonalidade(options = {}) {
  const {
    casa,
    pluginRoot,
    policyRoot = pluginRoot ?? raiz,
    evaluationRoot: explicitEvaluationRoot,
    invoke = invocarClaude,
    now = Date.now(),
    relogio = () => Date.now(),
    prepareRelease = prepararReleaseAutonomaPersonalidade,
    repository = REPOSITORIO_GIT_PADRAO
  } = options
  if (!isAbsolute(casa ?? '') || !isAbsolute(policyRoot ?? '')) {
    throw new Error('Casa e raiz da politica precisam ser caminhos absolutos.')
  }
  const contract = await lerContrato(policyRoot)
  if (contract.enabled !== true) return { result: 'disabled' }
  const directRoot = explicitEvaluationRoot ?? pluginRoot
  const canonicalMode = !directRoot
  let evaluationRoot = directRoot
  if (!evaluationRoot) {
    const configured = await lerRepositorioCanonico(casa)
    if (configured.status !== 'configured') return { result: 'waiting-source-repository' }
    evaluationRoot = configured.sourceRepository
  }
  if (!isAbsolute(evaluationRoot ?? '')) {
    throw new Error('A raiz avaliada precisa usar caminho absoluto.')
  }
  const [feedback, history, state] = await Promise.all([
    resumirFeedbackPersonalidade(casa),
    lerHistoricoPersonalidade(casa),
    lerEstado(casa)
  ])
  const payloadFingerprints = await fingerprintsDoPayload(evaluationRoot, feedback, { contract, policyRoot })
  const trigger = gatilho(feedback, contract, payloadFingerprints)
  if (!trigger) return { result: 'idle' }
  const triggerFingerprint = trigger.fingerprint
  const inputFingerprint = trigger.inputFingerprint
  if (rodadaConcluida(state, history, trigger)) return { result: 'idle', triggerFingerprint }
  const terminalAntes = rodadaTerminalSemEntradaNova(state, trigger)
  if (terminalAntes) return terminalAntes
  const release = await adquirirLock(casa, contract.retry.staleLeaseMinutes)
  if (!release) return { result: 'running' }
  try {
    const [currentState, currentHistory] = await Promise.all([
      lerEstado(casa),
      lerHistoricoPersonalidade(casa)
    ])
    if (rodadaConcluida(currentState, currentHistory, trigger)) {
      return { result: 'idle', triggerFingerprint }
    }
    const terminal = rodadaTerminalSemEntradaNova(currentState, trigger)
    if (terminal) return terminal
    const holdoutAnterior = currentState.holdout ?? null
    const scheduledAt = currentState.last?.retryAt ? Date.parse(currentState.last.retryAt) : 0
    const sameTrigger = currentState.last?.triggerFingerprint === triggerFingerprint
    // O releaseFingerprint cobre todo o payload (contratos/dist/runtime/...), entao qualquer
    // aprendizado operacional gravado por outro pipeline muda o trigger inteiro e apagaria um
    // ciclo de correcao de personalidade em andamento antes dele rodar a unica tentativa automatica.
    // Uma correcao pendente so precisa de persona, suite, ajustes e candidatos de feedback estaveis.
    const pendingCorrectionCycle = !sameTrigger &&
      currentState.last?.phase === 'correction-retry' &&
      currentState.last?.correction?.attempts === 0 &&
      currentState.last?.candidateSetFingerprint === trigger.candidateSetFingerprint &&
      currentState.last?.payloadFingerprints?.personaFingerprint === trigger.payloadFingerprints.personaFingerprint &&
      currentState.last?.payloadFingerprints?.suiteFingerprint === trigger.payloadFingerprints.suiteFingerprint &&
      currentState.last?.payloadFingerprints?.adjustmentsFingerprint === trigger.payloadFingerprints.adjustmentsFingerprint
    if ((sameTrigger || pendingCorrectionCycle) && scheduledAt > now) {
      return { result: 'backoff', triggerFingerprint, retryAt: currentState.last.retryAt }
    }

    const previous = sameTrigger || pendingCorrectionCycle
      ? currentState.last
      : null
    // Mesmo gatilho num estado terminal (inclusive o legado correction-exhausted, que abria trabalho de
    // implementação): devolve o estado registrado, sem chamada paga e sem proposta nova.
    const terminalDoGatilho = sameTrigger ? resultadoTerminal(previous, triggerFingerprint) : null
    if (terminalDoGatilho && !['completed', RESULTADO_PREPARADO].includes(previous.phase)) return terminalDoGatilho
    if (previous?.phase === 'promotion-retry' && typeof previous.roundId === 'string') {
      if (previous.snapshotFingerprint) {
        // Measurement on WIP is useful; publication still requires reviewed, stable source.
        try {
          const stable = await capturarFonteCanonica(evaluationRoot, repository)
          if (stable.payloadFingerprint !== previous.payloadFingerprints.releaseFingerprint) return { result: 'awaiting-reviewed-source', triggerFingerprint }
        } catch {
          return { result: 'awaiting-reviewed-source', triggerFingerprint }
        }
      }
      const passedRun = currentHistory.runs.find((run) =>
        run.id === previous.roundId && run.status === 'passed' && run.trust?.promotable === true
      )
      if (passedRun) {
        const inicioPromocao = relogio()
        const promotion = await promoverRodada({ casa, run: passedRun, prepareRelease })
        const promotionLatencyMs = Math.max(0, Number(relogio()) - Number(inicioPromocao)) || 0
        const completed = COMPLETE_PROMOTIONS.has(promotion?.result)
        const prepared = PREPARED_PROMOTIONS.has(promotion?.result)
        const reevaluationRequired = REEVALUATION_REQUIRED.has(promotion?.result)
        const promotedReleaseFingerprint = completed && HASH_SHA256.test(promotion?.releaseFingerprint ?? '')
          ? promotion.releaseFingerprint
          : null
        const updatedAt = agora(now)
        const nextRetryAt = completed || prepared ? null : retryAt(now, contract.retry.backoffMinutes)
        await gravarEstado(casa, {
          schemaVersion: STORE_SCHEMA_VERSION,
          status: completed ? 'completed' : prepared ? RESULTADO_PREPARADO : 'retry-scheduled',
          attempts: currentState.attempts + 1,
          updatedAt,
          holdout: holdoutAnterior,
          last: {
            ...previous,
            inputFingerprint: previous.inputFingerprint ?? inputFingerprint,
            phase: completed ? 'completed' : prepared ? RESULTADO_PREPARADO
              : reevaluationRequired ? 'evaluation-retry' : 'promotion-retry',
            status: 'passed',
            promotion: promotion?.result ?? 'unknown',
            promotionMetering: { latencyMs: promotionLatencyMs },
            candidateSetFingerprint: previous.candidateSetFingerprint ?? trigger.candidateSetFingerprint,
            promotedReleaseFingerprint,
            retryAt: nextRetryAt,
            strategyFingerprint: sha256(`promotion-retry:${promotion?.result ?? 'unknown'}:${currentState.attempts + 1}`),
            rawResponsesStored: false
          }
        })
        if (completed) await registrarReciboPromocaoPersonalidade(casa, passedRun, evaluationRoot)
        if (prepared) return { result: RESULTADO_PREPARADO, triggerFingerprint, run: passedRun, promotion }
        return completed
          ? { result: 'passed', triggerFingerprint, run: passedRun, promotion }
          : { result: 'retry-scheduled', triggerFingerprint, retryAt: nextRetryAt, promotion }
      }
    }

    const maxCorrectionAttempts = contract.correction.maximumAutomaticAttempts
    const correction = previous?.phase === 'correction-retry'
      ? previous.correction
      : null
    const persistentDirectives = diretivasValidas(feedback.persistentAdjustment?.directives ?? [])
    const testedDirectiveIds = [...new Set([
      ...persistentDirectives,
      ...(correction?.plan?.directiveIds ?? [])
    ])].sort()
    // V10: no reteste da correção, os alvos são os casos do treino que a correção diz tratar; os medidos
    // pela política de autoridade nunca são alvo de diretiva de personalidade (V29).
    const correctionCaseIds = (correction?.plan?.reasons ?? []).map((item) => item.caseId)
    const discriminate = correction?.plan?.directiveIds?.length > 0
      ? { caseIds: (correction.plan.reasons ?? []).filter((item) => !item.measuredBy).map((item) => item.caseId) }
      : null
    let evaluatedSource = null
    if (canonicalMode) {
      try {
        evaluatedSource = await capturarFonteCanonica(evaluationRoot, repository, { allowSnapshot: true })
        evaluationRoot = evaluatedSource.evaluationRoot ?? evaluationRoot
      } catch (error) {
        const retryAtIso = retryAt(now, contract.retry.backoffMinutes)
        await gravarEstado(casa, {
          schemaVersion: STORE_SCHEMA_VERSION,
          status: 'retry-scheduled',
          attempts: currentState.attempts + 1,
          updatedAt: agora(now),
          holdout: holdoutAnterior,
          last: {
            triggerFingerprint,
            inputFingerprint,
            triggerKind: trigger.kind,
            candidateSetFingerprint: trigger.candidateSetFingerprint,
            payloadFingerprints,
            phase: 'source-retry',
            sourceStatus: error?.code === 'CANONICAL_SOURCE_NOT_CLEAN'
              ? 'repository-not-clean'
              : 'source-unverifiable',
            errorFingerprint: sha256(error instanceof Error ? error.message : String(error)),
            retryAt: retryAtIso,
            strategyFingerprint: sha256(`source-retry:${triggerFingerprint}:${currentState.attempts + 1}`),
            rawResponsesStored: false
          }
        })
        return {
          result: 'retry-scheduled',
          triggerFingerprint,
          retryAt: retryAtIso,
          sourceStatus: error?.code === 'CANONICAL_SOURCE_NOT_CLEAN'
            ? 'repository-not-clean'
            : 'source-unverifiable'
        }
      }
    }
    const startedAt = agora(now)
    await gravarEstado(casa, {
      ...currentState,
      status: 'running',
      attempts: currentState.attempts + 1,
      updatedAt: startedAt,
      holdout: holdoutAnterior,
      last: {
        triggerFingerprint,
        inputFingerprint,
        triggerKind: trigger.kind,
        candidateSetFingerprint: trigger.candidateSetFingerprint,
        payloadFingerprints,
        phase: 'evaluation',
        startedAt,
        rubricFingerprint: payloadFingerprints.rubricFingerprint,
        correction: correction
          ? { ...correction, attempts: 1 }
          : { attempts: 0, plan: null },
        strategyFingerprint: correction?.plan?.fingerprint ?? sha256(`initial:${triggerFingerprint}`),
        rawResponsesStored: false
      }
    })
    const estadoTerminal = async ({ phase, reason, failedGates = [], run = null, discrimination = null, metering = null, holdout = holdoutAnterior, plano = null }) => {
      const planoRegistrado = correction?.plan ?? plano
      // V14: visível na fila de decisões do dono (EN5.10), consolidado pela entrada; falha da fila não
      // apaga o estado terminal, que segue registrado com o motivo.
      let decisionQueue
      try {
        const enfileirado = await enfileirarItemDaFila(casa, {
          kind: 'personality-eval-not-auto-correctable',
          signature: `${phase}:${reason}:${inputFingerprint}`,
          reason: `Eval da personalidade em ${phase} (${reason}); nenhuma nova tentativa automatica para esta mesma entrada.`,
          evidenceId: run?.id ?? inputFingerprint
        }, { at: agora(now) })
        decisionQueue = { result: enfileirado.result, itemId: enfileirado.item.id }
      } catch (error) {
        decisionQueue = { result: 'queue-unavailable', errorFingerprint: sha256(error instanceof Error ? error.message : String(error)) }
      }
      const value = {
        schemaVersion: STORE_SCHEMA_VERSION,
        status: phase,
        attempts: currentState.attempts + 1,
        updatedAt: agora(now),
        holdout,
        last: {
          triggerFingerprint,
          inputFingerprint,
          triggerKind: trigger.kind,
          candidateSetFingerprint: trigger.candidateSetFingerprint,
          payloadFingerprints,
          phase,
          reason,
          failedGates,
          // Visível na fila: o registro diz o motivo e que nenhuma nova tentativa automática vai rodar
          // para esta mesma entrada; só entrada nova (persona, suíte, holdout, ajustes) reabre.
          visibleInQueue: decisionQueue.result !== 'queue-unavailable',
          decisionQueue,
          automaticRetry: false,
          roundId: run?.id ?? null,
          status: run?.status ?? 'not-evaluated',
          promotion: 'not-promotable',
          retryAt: null,
          correction: correction ? { ...correction, attempts: 1 } : { attempts: 0, plan: planoRegistrado },
          ...(discrimination ? { discrimination } : {}),
          ...(metering ? { metering } : {}),
          ...(run?.judgeDiagnostics ? { judgeDiagnostics: run.judgeDiagnostics } : {}),
          strategyFingerprint: correction?.plan?.fingerprint ?? sha256(`initial:${triggerFingerprint}`),
          rawResponsesStored: false
        }
      }
      await gravarEstado(casa, value)
      return {
        result: phase,
        triggerFingerprint,
        reason,
        failedGates,
        decisionQueue,
        ...(run ? { run } : {}),
        ...(discrimination ? { discrimination } : {}),
        ...(metering ? { metering } : {}),
        correctionPlan: planoRegistrado
      }
    }
    try {
      const recorded = await executarRodadaPersonalidadeAutomatica({
        casa,
        policyRoot,
        evaluationRoot,
        evaluatedSource,
        verifyEvaluatedSource: canonicalMode
          ? evaluatedSource?.snapshotDestination
            ? () => verifyCandidateSnapshot(evaluatedSource.snapshotDestination)
            : (expected) => verificarFonteCanonica(evaluationRoot, repository, expected)
          : undefined,
        triggerFingerprint,
        inputFingerprint,
        testedDirectiveIds,
        baselineDirectiveIds: persistentDirectives,
        discriminate,
        correctionCaseIds,
        holdoutState: holdoutAnterior,
        // V15: o reteste da correção carrega o gasto da rodada reprovada; o teto vale para o ciclo.
        gastoAnterior: correction ? gastoDoCiclo(previous?.metering) : null,
        invoke,
        relogio,
        at: startedAt
      })
      if (recorded.result === PARADA_POR_ORCAMENTO) {
        // V15: o freio parou antes da chamada seguinte. Fica registrado, visível na fila, sem nova tentativa
        // automática para a mesma entrada (rodar de novo bateria no mesmo teto).
        return await estadoTerminal({
          phase: PARADA_POR_ORCAMENTO,
          reason: recorded.stop.reason,
          discrimination: recorded.discrimination,
          metering: recorded.metering
        })
      }
      if (recorded.result === 'not-discriminating') {
        // V10: a correção não separou linha de base e candidato. Sem caso discriminante o mesmo plano não
        // é ressorteado (105.2): fica registrado como não corrigível automaticamente, com a contagem.
        return await estadoTerminal({
          phase: recorded.discrimination.semAlvo ? EVIDENCIA_INSUFICIENTE : NAO_CORRIGIVEL,
          reason: recorded.discrimination.semAlvo ? 'no-target-case' : 'correction-did-not-discriminate',
          discrimination: recorded.discrimination,
          metering: recorded.metering
        })
      }
      const holdoutEstado = holdoutDoEstado(holdoutAnterior, recorded.run.evaluation?.holdout)
      if (recorded.run.status !== 'passed') {
        const plan = planoCorrecao(recorded.run)
        const attemptsUsed = correction?.attempts ?? 0
        const holdoutLido = recorded.run.evaluation?.holdout
        if (holdoutLido?.insufficient) {
          return await estadoTerminal({
            phase: EVIDENCIA_INSUFICIENTE,
            reason: 'holdout-empty',
            plano: plan,
            failedGates: recorded.run.gates.filter((gate) => gate.passed !== true).map((gate) => gate.id),
            run: recorded.run,
            metering: recorded.run.evaluation?.metering ?? null,
            holdout: holdoutEstado
          })
        }
        const canRetry = !correction && plan.directiveIds.length > 0 && attemptsUsed < maxCorrectionAttempts
        if (!canRetry) {
          const { reason, failedGates } = motivoNaoCorrigivel(recorded.run, plan, correction)
          return await estadoTerminal({
            phase: NAO_CORRIGIVEL,
            reason,
            failedGates,
            run: recorded.run,
            discrimination: recorded.run.evaluation?.discrimination ?? null,
            metering: recorded.run.evaluation?.metering ?? null,
            holdout: holdoutEstado,
            plano: plan
          })
        }
        const nextRetryAt = retryAt(now, contract.retry.backoffMinutes)
        await gravarEstado(casa, {
          schemaVersion: STORE_SCHEMA_VERSION,
          status: 'retry-scheduled',
          attempts: currentState.attempts + 1,
          updatedAt: agora(now),
          holdout: holdoutEstado,
          last: {
            triggerFingerprint,
            inputFingerprint,
            triggerKind: trigger.kind,
            candidateSetFingerprint: trigger.candidateSetFingerprint,
            payloadFingerprints,
            phase: 'correction-retry',
            roundId: recorded.run.id,
            status: recorded.run.status,
            promotion: 'not-promotable',
            retryAt: nextRetryAt,
            correction: { attempts: attemptsUsed, plan },
            strategyFingerprint: plan.fingerprint,
            judgeDiagnostics: recorded.run.judgeDiagnostics,
            metering: recorded.run.evaluation?.metering ?? null,
            rawResponsesStored: false
          }
        })
        return {
          result: 'retry-scheduled',
          triggerFingerprint,
          retryAt: nextRetryAt,
          run: recorded.run,
          correctionPlan: plan
        }
      }

      const inicioPromocao = relogio()
      let promotion = evaluatedSource?.snapshotFingerprint
        ? { result: 'awaiting-reviewed-source' }
        : await promoverRodada({
            casa,
            run: recorded.run,
            prepareRelease,
            limite: correction ? LIMITE_DA_CORRECAO : undefined
          })
      const promotionLatencyMs = Math.max(0, Number(relogio()) - Number(inicioPromocao)) || 0
      // F05 (EN5.8): correção automática recém-avaliada termina em B1. Nenhuma autorização de classe C pode
      // existir para uma rodada criada agora; resultado publicado aqui é recusado, sem recibo nem conclusão.
      if (correction && (COMPLETE_PROMOTIONS.has(promotion?.result) || promotion?.result === 'published-installed-awaiting-reload')) {
        const refused = await estadoTerminal({
          phase: PROMOCAO_ALEM_DE_B1,
          reason: 'correction-promotes-only-to-B1',
          run: recorded.run,
          discrimination: recorded.run.evaluation?.discrimination ?? null,
          metering: recorded.run.evaluation?.metering ?? null,
          holdout: holdoutEstado
        })
        return { ...refused, result: 'promotion-refused', promotion }
      }
      const completed = COMPLETE_PROMOTIONS.has(promotion?.result)
      const prepared = PREPARED_PROMOTIONS.has(promotion?.result)
      const reevaluationRequired = REEVALUATION_REQUIRED.has(promotion?.result)
      const promotedReleaseFingerprint = completed && HASH_SHA256.test(promotion?.releaseFingerprint ?? '')
        ? promotion.releaseFingerprint
        : null
      const nextRetryAt = completed || prepared ? null : retryAt(now, contract.retry.backoffMinutes)
      await gravarEstado(casa, {
        schemaVersion: STORE_SCHEMA_VERSION,
        status: completed ? 'completed' : prepared ? RESULTADO_PREPARADO : 'retry-scheduled',
        attempts: currentState.attempts + 1,
        updatedAt: agora(now),
        holdout: holdoutEstado,
        last: {
          triggerFingerprint,
          inputFingerprint,
          triggerKind: trigger.kind,
          candidateSetFingerprint: trigger.candidateSetFingerprint,
          payloadFingerprints,
          phase: completed ? 'completed' : prepared ? RESULTADO_PREPARADO
            : reevaluationRequired ? 'evaluation-retry' : 'promotion-retry',
          roundId: recorded.run.id,
          status: recorded.run.status,
          promotion: promotion?.result ?? 'unknown',
          ...(correction ? { promotionLimit: LIMITE_DA_CORRECAO } : {}),
          promotionMetering: { latencyMs: promotionLatencyMs },
          ...(evaluatedSource?.snapshotFingerprint ? { snapshotFingerprint: evaluatedSource.snapshotFingerprint } : {}),
          promotedReleaseFingerprint,
          retryAt: nextRetryAt,
          correction: correction
            ? { ...correction, attempts: 1 }
            : { attempts: 0, plan: null },
          strategyFingerprint: completed
            ? correction?.plan?.fingerprint ?? sha256(`initial:${triggerFingerprint}`)
            : sha256(`promotion-retry:${promotion?.result ?? 'unknown'}:${currentState.attempts + 1}`),
          judgeDiagnostics: recorded.run.judgeDiagnostics,
          ...(recorded.run.evaluation?.discrimination ? { discrimination: recorded.run.evaluation.discrimination } : {}),
          metering: recorded.run.evaluation?.metering ?? null,
          rawResponsesStored: false
        }
      })
      if (completed) await registrarReciboPromocaoPersonalidade(casa, recorded.run, evaluationRoot)
      if (prepared) return { result: RESULTADO_PREPARADO, triggerFingerprint, run: recorded.run, promotion }
      return completed
        ? { result: 'passed', triggerFingerprint, run: recorded.run, promotion }
        : { result: 'retry-scheduled', triggerFingerprint, retryAt: nextRetryAt, run: recorded.run, promotion }
    } catch (error) {
      const failedAt = agora(now)
      const retryAtIso = retryAt(now, contract.retry.backoffMinutes)
      await gravarEstado(casa, {
        schemaVersion: STORE_SCHEMA_VERSION,
        status: 'retry-scheduled',
        attempts: currentState.attempts + 1,
        updatedAt: failedAt,
        holdout: holdoutAnterior,
        last: {
          triggerFingerprint,
          inputFingerprint,
          triggerKind: trigger.kind,
          candidateSetFingerprint: trigger.candidateSetFingerprint,
          payloadFingerprints,
          phase: 'evaluation-retry',
          errorFingerprint: sha256(error instanceof Error ? error.message : String(error)),
          retryAt: retryAtIso,
          strategyFingerprint: sha256(`execution-retry:${triggerFingerprint}:${currentState.attempts + 1}`),
          rawResponsesStored: false
        }
      })
      return { result: 'retry-scheduled', triggerFingerprint, retryAt: retryAtIso }
    } finally {
      // O snapshot so serve a esta rodada (o estado guarda o fingerprint, nao a copia); 38 deles
      // esquecidos encheram o C: em 22/10/2026. Se a remocao falhar, a varredura da proxima rodada pega.
      if (evaluatedSource?.snapshotDestination) {
        await rm(evaluatedSource.snapshotDestination, { recursive: true, force: true }).catch(() => {})
      }
    }
  } finally {
    await release()
  }
}
