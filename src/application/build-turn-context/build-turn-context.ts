import {
  projectContext,
  type ProjectedItem,
  type ProjectionBudgetPolicy,
  type ProjectionCategory,
  type ProjectionPathPolicy
} from '../../core/context/project-context.js'
import { personalityId, parsePersonalitySnapshot } from '../../core/personality/personality.js'
import type {
  ContextRetrievalQuery,
  TurnContextSources
} from '../../ports/turn-context-sources.js'

interface BuildTurnContextOptions {
  readonly intent?: string
  readonly projectId?: string
  readonly taskId?: string
  readonly environmentId?: string
  // EN5.3 (C4): a sessão do host do turno; o carregador do ciclo escopa a continuidade por ela e pelo projeto.
  readonly sessionId?: string
}

interface MemoryRecord {
  readonly id: string
  readonly type: string
  readonly confidence: number
  readonly text: string
}

interface RankedMemory {
  readonly memory: MemoryRecord
  readonly score: number
  readonly intentMatch: unknown
  readonly components: unknown
}

interface RetrievalResult {
  readonly schemaVersion: unknown
  readonly algorithm: unknown
  readonly considered: unknown
  readonly eligible: unknown
  readonly excluded: unknown
  readonly limits: { readonly fast: number; readonly deep: number }
  readonly ranked: readonly RankedMemory[]
}

interface Capability {
  readonly name: string
  readonly description: string
  readonly whenToUse: readonly string[]
  readonly inputs: readonly string[]
}

interface StructuredCheckpoint {
  readonly id: string
  readonly createdAt: string
  // EN5.5 (foco): checkpoint da própria sessão no projeto do turno, marcado por loadStructuredContext.
  readonly focused: boolean
  readonly task: { readonly objective: string; readonly scope: readonly string[] }
  readonly state: {
    readonly summary: string
    readonly decisions: readonly string[]
    readonly openTasks: readonly string[]
  }
}

interface BacklogEntry {
  readonly id: string
  readonly recordedAt: string
  readonly decision: string
  readonly title: string
  readonly reason: string
}

interface StructuredContext {
  readonly checkpoints: readonly StructuredCheckpoint[]
  readonly backlog: readonly BacklogEntry[]
}

interface LiveSession {
  readonly id: string
  readonly state: string
  readonly updatedAt: string
  readonly objective: string | null
  readonly currentStep: string | null
  // EN5.5 (foco): missão viva da própria sessão no projeto do turno, marcada por loadOperationalCycle.
  readonly focused: boolean
  // EN5.5b (comparação explícita): item de outro projeto pedido pelo ID do registro; entra como consulta.
  readonly requested: boolean
  // EN5.5c (K16): último visto (cópia local) com a fonte das missões fora; nunca apresentado como atual.
  readonly uncertain: boolean
  // EN5.5c (K15): espera explícita gravada na missão (qual dependência ou decisão e quando reavaliar).
  readonly waiting: WaitingState | null
}

interface WaitingState {
  readonly kind: 'decisao' | 'dependencia'
  readonly ref: string
  readonly reevaluateAt: string | null
}

// EN5.5c (K16): estado da fonte das missões neste turno; incerto traz a lista do que falta.
interface MissionSource {
  readonly uncertain: boolean
  readonly missing: readonly string[]
}

interface Shortcut {
  readonly id: string
  readonly status: string
  readonly goal: string
  readonly shortcutSteps: readonly string[]
}

interface LearnedInstruction {
  readonly id: string
  readonly text: string
  readonly status: string | null
  readonly summary: string | null
}

const CONTINUITY_PATTERN = /\b(onde paramos|pend[eê]ncia|pendente|decis[aã]o|decidimos|objetivo|pr[oó]ximo passo|esquecendo|perdi o fio|retomar|retomada|alinhad|backlog|descoberta|estado do trabalho|contexto do projeto)\b/iu
const DEEP_PATTERN = /\b(analise|analisar|investigue|investigar|compare|comparar|planeje|planejar|arquitetura|contradi[cç][aã]o|risco|complex|por que|diagn[oó]stico|estrat[eé]gia)\b/iu
const PROJECTION_CATEGORIES = ['mandatory', 'highPriority', 'relevant', 'optional'] as const

// G6 (bancada T13): turno simples ("Fez bem.", "ok", "valeu") é só retorno ao Omni, sem sinal de tarefa.
// Ele leva núcleo de personalidade, RULES e, se houver, a missão em foco da sessão com a decisão pendente;
// memória, checkpoints, capacidades e atalhos ficam para o turno que pede contexto, e nem são lidos. Lista fechada e curta: qualquer palavra fora dela, pergunta ou mais de
// seis palavras segue a rota de sempre. O registro do retorno (prompt, voto, auditoria, registro do turno) é
// do hook e não passa por aqui.
const SIMPLE_TURN_WORDS: ReadonlySet<string> = new Set([
  'ok', 'okay', 'blz', 'beleza', 'valeu', 'vlw', 'obrigado', 'obrigada', 'obg', 'brigado', 'brigada',
  'show', 'top', 'massa', 'perfeito', 'perfeita', 'otimo', 'otima', 'excelente', 'legal', 'bacana', 'boa',
  'bom', 'bem', 'muito', 'fez', 'mandou', 'ficou', 'gostei', 'adorei', 'parabens', 'joia', 'tranquilo',
  'certo', 'entendi', 'demais', 'sucesso', 'maravilha', 'de', 'bola', 'e', 'do', 'da', 'o', 'a', 'esse',
  'essa', 'tom', 'jeito', 'estilo', 'resposta', 'oi', 'ola', 'dia', 'tarde', 'noite'
])
const SIMPLE_TURN_MAX_WORDS = 6

export function isSimpleTurn(intent: string): boolean {
  if (intent.includes('?')) return false
  const words = normalize(intent).replace(/[^a-z0-9\s]/gu, ' ').split(/\s+/u).filter(Boolean)
  return words.length > 0 && words.length <= SIMPLE_TURN_MAX_WORDS && words.every((word) => SIMPLE_TURN_WORDS.has(word))
}

function object(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} precisa ser um objeto.`)
  }
  return value as Readonly<Record<string, unknown>>
}

function array(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} precisa ser uma lista.`)
  return value
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new TypeError(`${label} precisa ser texto.`)
  return value
}

function nonEmptyText(value: unknown, label: string): string {
  const result = text(value, label)
  if (!result.trim()) throw new TypeError(`${label} não pode estar vazio.`)
  return result
}

function number(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} precisa ser número finito.`)
  return value
}

function integer(value: unknown, label: string): number {
  const result = number(value, label)
  if (!Number.isSafeInteger(result) || result < 0) throw new TypeError(`${label} precisa ser inteiro não negativo.`)
  return result
}

function stringArray(value: unknown, label: string): readonly string[] {
  return array(value, label).map((item, index) => text(item, `${label}[${index}]`))
}

function normalize(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
}

function tokens(value: string): ReadonlySet<string> {
  return new Set(normalize(value).match(/[a-z0-9]{3,}/gu) ?? [])
}

function textOverlap(intent: string, searchable: string): number {
  const intentTokens = tokens(intent)
  const searchableTokens = tokens(searchable)
  return [...intentTokens].filter((token) => searchableTokens.has(token)).length
}

function parseBudgetPolicy(value: unknown): ProjectionBudgetPolicy {
  const root = object(value, 'Política de orçamento')
  const paths = object(root.paths, 'Política de orçamento.paths')
  const parsePath = (name: 'fast' | 'deep'): ProjectionPathPolicy => {
    const path = object(paths[name], `Política de orçamento.paths.${name}`)
    const categories = object(path.categories, `Política de orçamento.paths.${name}.categories`)
    return {
      totalCharacters: integer(path.totalCharacters, `${name}.totalCharacters`),
      capabilityLimit: integer(path.capabilityLimit, `${name}.capabilityLimit`),
      categories: Object.fromEntries(PROJECTION_CATEGORIES.map((category) => [
        category,
        integer(categories[category], `${name}.categories.${category}`)
      ])) as Record<ProjectionCategory, number>
    }
  }
  const order = stringArray(root.order, 'Política de orçamento.order')
  if (order.length !== PROJECTION_CATEGORIES.length || new Set(order).size !== PROJECTION_CATEGORIES.length ||
    order.some((item) => !(PROJECTION_CATEGORIES as readonly string[]).includes(item))) {
    throw new TypeError('Política de orçamento possui ordem de categorias inválida.')
  }
  return {
    policy: nonEmptyText(root.policy, 'Política de orçamento.policy'),
    order: order as readonly ProjectionCategory[],
    paths: { fast: parsePath('fast'), deep: parsePath('deep') }
  }
}

function parseCapabilities(value: unknown): readonly Capability[] {
  const root = object(value, 'Catálogo de capacidades')
  return array(root.capabilities, 'Catálogo de capacidades.capabilities').map((raw, index) => {
    const item = object(raw, `capabilities[${index}]`)
    return {
      name: nonEmptyText(item.name, `capabilities[${index}].name`),
      description: nonEmptyText(item.description, `capabilities[${index}].description`),
      whenToUse: item.when_to_use === undefined ? [] : stringArray(item.when_to_use, `capabilities[${index}].when_to_use`),
      inputs: item.inputs === undefined ? [] : stringArray(item.inputs, `capabilities[${index}].inputs`)
    }
  })
}

function parseArchitecture(value: unknown): { readonly role: string; readonly rules: readonly string[] } {
  const root = object(value, 'Contrato arquitetural')
  if (root.contract !== 'omni-core-invariants-v1') throw new TypeError('Contrato arquitetural do papel do Omni é inválido.')
  const identity = object(root.identity, 'Contrato arquitetural.identity')
  const role = object(root.operationalRole, 'Contrato arquitetural.operationalRole')
  const rules = stringArray(role.promptRules, 'Contrato arquitetural.operationalRole.promptRules')
  if (rules.length === 0) throw new TypeError('Contrato arquitetural não possui regras operacionais.')
  return {
    role: nonEmptyText(identity.operationalRole, 'Contrato arquitetural.identity.operationalRole'),
    rules
  }
}

function parseStructuredContext(value: unknown): StructuredContext {
  const root = object(value, 'Contexto estruturado')
  const checkpoints = array(root.checkpoints, 'Contexto estruturado.checkpoints').map((raw, index) => {
    const item = object(raw, `checkpoints[${index}]`)
    const task = object(item.task, `checkpoints[${index}].task`)
    const state = object(item.state, `checkpoints[${index}].state`)
    return {
      id: nonEmptyText(item.id, `checkpoints[${index}].id`),
      createdAt: nonEmptyText(item.createdAt, `checkpoints[${index}].createdAt`),
      focused: item.focused === true,
      task: {
        objective: text(task.objective, `checkpoints[${index}].task.objective`),
        scope: stringArray(task.scope, `checkpoints[${index}].task.scope`)
      },
      state: {
        summary: text(state.summary, `checkpoints[${index}].state.summary`),
        decisions: stringArray(state.decisions, `checkpoints[${index}].state.decisions`),
        openTasks: stringArray(state.openTasks, `checkpoints[${index}].state.openTasks`)
      }
    }
  })
  const backlog = array(root.backlog, 'Contexto estruturado.backlog').map((raw, index) => {
    const item = object(raw, `backlog[${index}]`)
    return {
      id: nonEmptyText(item.id, `backlog[${index}].id`),
      recordedAt: nonEmptyText(item.recordedAt, `backlog[${index}].recordedAt`),
      decision: text(item.decision, `backlog[${index}].decision`),
      title: text(item.title, `backlog[${index}].title`),
      reason: text(item.reason, `backlog[${index}].reason`)
    }
  })
  return { checkpoints, backlog }
}

function parseLiveSessions(value: unknown): readonly LiveSession[] {
  const root = object(value, 'Ciclo operacional')
  return array(root.sessions, 'Ciclo operacional.sessions').map((raw, index) => {
    const item = object(raw, `sessions[${index}]`)
    return {
      id: nonEmptyText(item.id, `sessions[${index}].id`),
      state: nonEmptyText(item.state, `sessions[${index}].state`),
      updatedAt: nonEmptyText(item.updatedAt, `sessions[${index}].updatedAt`),
      objective: typeof item.objective === 'string' ? item.objective : null,
      currentStep: typeof item.currentStep === 'string' ? item.currentStep : null,
      focused: item.focused === true,
      requested: item.requested === true,
      uncertain: item.uncertain === true,
      waiting: parseWaiting(item.waiting)
    }
  })
}

function parseWaiting(value: unknown): WaitingState | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const item = value as Readonly<Record<string, unknown>>
  if (typeof item.ref !== 'string' || !item.ref.trim()) return null
  return {
    kind: item.kind === 'decisao' ? 'decisao' : 'dependencia',
    ref: item.ref,
    reevaluateAt: typeof item.reevaluateAt === 'string' ? item.reevaluateAt : null
  }
}

function parseMissionSource(value: unknown): MissionSource {
  const root = object(value, 'Ciclo operacional')
  const source = root.missionSource
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return { uncertain: false, missing: [] }
  const item = source as Readonly<Record<string, unknown>>
  const missing = Array.isArray(item.missing) ? item.missing.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '') : []
  return { uncertain: item.state === 'uncertain', missing }
}

// EN5.5c (K15): a espera vai como fato do trabalho; a data só informa quando reavaliar, não dispara nada.
function waitingText(waiting: WaitingState): string {
  const what = waiting.kind === 'decisao' ? 'decisão' : 'dependência'
  const when = waiting.reevaluateAt ? `; reavaliar a partir de ${waiting.reevaluateAt.slice(0, 10)}` : ''
  return `Em espera (${what}): ${JSON.stringify(waiting.ref)}${when}.`
}

// EN5.5c (K16): curto o bastante para a cota de alta prioridade da fast; sempre o primeiro da continuidade.
function uncertainSourceText(source: MissionSource): string {
  const missing = source.missing.length > 0 ? source.missing.join('; ') : 'fonte das missões'
  return `Missões em estado incerto: a fonte não respondeu. Falta: ${missing}. O que segue é o último visto, não o atual.`
}

// EN5.5b: até duas missões de projeto pedido explicitamente entram por turno, como consulta.
const REQUESTED_PROJECT_LIMIT = 2

// EN5.5 (foco): o item em foco vem antes; o resto segue a ordem de hoje.
function focusFirst(left: { readonly focused: boolean }, right: { readonly focused: boolean }): number {
  return Number(right.focused) - Number(left.focused)
}

function parseMemoryStore(value: unknown): readonly unknown[] {
  return array(object(value, 'Memória').confirmed, 'Memória.confirmed')
}

function parseMemory(value: unknown, label: string): MemoryRecord {
  const item = object(value, label)
  return {
    id: nonEmptyText(item.id, `${label}.id`),
    type: nonEmptyText(item.type, `${label}.type`),
    confidence: number(item.confidence, `${label}.confidence`),
    text: text(item.text, `${label}.text`)
  }
}

function parseRetrieval(value: unknown): RetrievalResult {
  const root = object(value, 'Resultado da recuperação')
  const limits = object(root.limits, 'Resultado da recuperação.limits')
  return {
    schemaVersion: root.schemaVersion,
    algorithm: root.algorithm,
    considered: root.considered,
    eligible: root.eligible,
    excluded: root.excluded,
    limits: {
      fast: integer(limits.fast, 'Resultado da recuperação.limits.fast'),
      deep: integer(limits.deep, 'Resultado da recuperação.limits.deep')
    },
    ranked: array(root.ranked, 'Resultado da recuperação.ranked').map((raw, index) => {
      const item = object(raw, `ranked[${index}]`)
      return {
        memory: parseMemory(item.memory, `ranked[${index}].memory`),
        score: number(item.score, `ranked[${index}].score`),
        intentMatch: item.intentMatch,
        components: item.components
      }
    })
  }
}

function parseShortcut(value: unknown, label: string): Shortcut {
  const item = object(value, label)
  return {
    id: nonEmptyText(item.id, `${label}.id`),
    status: text(item.status, `${label}.status`),
    goal: text(item.goal, `${label}.goal`),
    shortcutSteps: stringArray(item.shortcutSteps, `${label}.shortcutSteps`)
  }
}

function parseInstructions(value: unknown, collection: 'rules' | 'procedures'): readonly LearnedInstruction[] {
  const root = object(value, `Contrato de ${collection}`)
  return array(root[collection], `Contrato de ${collection}.${collection}`).map((raw, index) => {
    const item = object(raw, `${collection}[${index}]`)
    return {
      id: typeof item.id === 'string' ? item.id : String(index),
      text: text(item.text, `${collection}[${index}].text`),
      status: typeof item.status === 'string' ? item.status : null,
      summary: typeof item.summary === 'string' ? item.summary : null
    }
  })
}

function deduplicateInstructions(items: readonly ProjectedItem[]): readonly ProjectedItem[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = normalize(item.text).replace(/\s+/gu, ' ').trim()
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function selectLearnedProcedures(
  procedures: readonly LearnedInstruction[],
  intent: string,
  limit = 2
): readonly LearnedInstruction[] {
  return procedures
    .map((item, index) => ({ item, index, score: textOverlap(intent, item.summary ?? item.text) }))
    .filter(({ item, score }) => item.status === 'active' && score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, limit)
    .map(({ item }) => item)
}

// EN5.3 (C4): `store` já chega escopado por loadStructuredContext (própria sessão ou projeto do turno
// resolvido pelo registro). A sobreposição de palavras e a recência só ORDENAM dentro desse conjunto;
// nunca tornam elegível um checkpoint ou uma descoberta de outro projeto.
function selectContinuity(store: StructuredContext, intent: string): {
  fast: ProjectedItem[]
  deep: ProjectedItem[]
  readonly checkpointId: string | null
  readonly backlogItems: number
} {
  const wantsContinuity = CONTINUITY_PATTERN.test(intent)
  const checkpoints = store.checkpoints
    .map((checkpoint) => ({
      checkpoint,
      overlap: textOverlap(intent, [
        checkpoint.task.objective,
        ...checkpoint.task.scope,
        checkpoint.state.summary,
        ...checkpoint.state.decisions,
        ...checkpoint.state.openTasks
      ].join(' '))
    }))
    .filter((entry) => wantsContinuity || entry.overlap >= 2)
    // EN5.5 (foco): o checkpoint em foco ordena primeiro, mas não fura o filtro acima.
    .sort((left, right) =>
      focusFirst(left.checkpoint, right.checkpoint) ||
      right.overlap - left.overlap || Date.parse(right.checkpoint.createdAt) - Date.parse(left.checkpoint.createdAt)
    )
  const selected = checkpoints[0]?.checkpoint ?? null
  const fast: ProjectedItem[] = selected ? [
    { id: `state:${selected.id}:objective`, text: `Objetivo ativo: ${JSON.stringify(selected.task.objective)}` },
    { id: `state:${selected.id}:summary`, text: `Estado resumido: ${JSON.stringify(selected.state.summary)}` },
    ...selected.state.openTasks.slice(0, 1).map((item, index) => ({
      id: `state:${selected.id}:open:${index}`,
      text: `Pendência: ${JSON.stringify(item)}`
    }))
  ] : []
  const deep: ProjectedItem[] = selected ? [
    ...fast,
    ...selected.state.decisions.slice(0, 4).map((item, index) => ({
      id: `state:${selected.id}:decision:${index}`,
      text: `Decisão tomada: ${JSON.stringify(item)}`
    })),
    ...selected.state.openTasks.slice(1, 6).map((item, index) => ({
      id: `state:${selected.id}:open:${index + 1}`,
      text: `Pendência: ${JSON.stringify(item)}`
    }))
  ] : []
  const wantsBacklog = /\b(backlog|descoberta|fora do escopo|o que ficou|pend[eê]ncia|esquecendo)\b/iu.test(intent)
  const backlog = wantsBacklog
    ? [...store.backlog].sort((left, right) => Date.parse(right.recordedAt) - Date.parse(left.recordedAt)).slice(0, 3)
    : []
  return {
    fast,
    deep: [...deep, ...backlog.map((item) => ({
      id: `backlog:${item.id}`,
      text: `Descoberta ${item.decision}: ${JSON.stringify(item.title)} — ${JSON.stringify(item.reason)}`
    }))],
    checkpointId: selected?.id ?? null,
    backlogItems: backlog.length
  }
}

function decideRoute(intent: string, checkpointId: string | null, simple: boolean): { selected: 'fast' | 'deep'; reason: string } {
  if (simple) return { selected: 'fast', reason: 'simple-turn' }
  if (checkpointId) return { selected: 'deep', reason: 'structured-work-continuity' }
  if (DEEP_PATTERN.test(intent)) return { selected: 'deep', reason: 'explicit-analysis-or-complexity' }
  if (tokens(intent).size > 24) return { selected: 'deep', reason: 'long-multi-signal-request' }
  return { selected: 'fast', reason: 'direct-conversation' }
}

function selectCapabilities(catalog: readonly Capability[], intent: string, limit: number): readonly ProjectedItem[] {
  const intentTokens = tokens(intent)
  return catalog
    .map((capability) => {
      const searchable = [capability.name, capability.description, ...capability.whenToUse, ...capability.inputs].join(' ')
      const capabilityTokens = tokens(searchable)
      const matches = [...intentTokens].filter((token) => capabilityTokens.has(token)).length
      const score = matches / Math.max(1, intentTokens.size)
      return { capability, score: capability.name === 'conversation' ? Math.max(score, 0.01) : score }
    })
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.capability.name.localeCompare(right.capability.name))
    .slice(0, limit)
    .map(({ capability }) => ({
      id: `capability:${capability.name}`,
      text: `${capability.name}: ${capability.description}`
    }))
}

function projectedMemory(entry: RankedMemory): ProjectedItem {
  return {
    id: entry.memory.id,
    text: `[${entry.memory.type}; relevance=${entry.score.toFixed(3)}; confidence=${entry.memory.confidence.toFixed(2)}] ${JSON.stringify(entry.memory.text.slice(0, 320))}`
  }
}

// EN5.1: a versão é o hash curto do texto que a projeção levou (como memoria_meta.texto_sha256 no banco):
// o registro por turno identifica o que entrou sem guardar o conteúdo e sem reler a memória.
function diagnostic(entry: RankedMemory, shortHash: (value: string) => string): Readonly<Record<string, unknown>> {
  return {
    id: entry.memory.id,
    version: `t-${shortHash(entry.memory.text)}`,
    score: entry.score,
    intentMatch: entry.intentMatch,
    components: entry.components
  }
}

function queryFrom(options: BuildTurnContextOptions, intent: string): ContextRetrievalQuery {
  return {
    intent,
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
    ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
    ...(options.environmentId === undefined ? {} : { environmentId: options.environmentId })
  }
}

export function createBuildTurnContext(sources: TurnContextSources) {
  return async function buildTurnContext(home: string, options: BuildTurnContextOptions = {}) {
    const intent = options.intent ?? ''
    const simple = isSimpleTurn(intent)
    const [
      rawMemory,
      rawCatalog,
      rawPersonality,
      rawBudget,
      rawArchitecture,
      rawStructuredContext,
      rawOperationalCycle,
      rawShortcutStore,
      rawLearnedRules,
      rawLearnedProcedures
    ] = await Promise.all([
      simple ? { confirmed: [] } : sources.loadMemory(home),
      sources.loadCapabilityCatalog(),
      sources.loadPersonality(),
      sources.loadBudgetPolicy(),
      sources.loadArchitecture(),
      simple ? { checkpoints: [], backlog: [] } : sources.loadStructuredContext(home, options),
      sources.loadOperationalCycle(home, options),
      simple ? null : sources.loadShortcuts(home),
      sources.loadLearnedRules(),
      sources.loadLearnedProcedures()
    ])
    const confirmed = parseMemoryStore(rawMemory)
    const catalog = parseCapabilities(rawCatalog)
    const personality = parsePersonalitySnapshot(rawPersonality)
    const policy = parseBudgetPolicy(rawBudget)
    const architecture = parseArchitecture(rawArchitecture)
    const structuredContext = parseStructuredContext(rawStructuredContext)
    const liveSessions = parseLiveSessions(rawOperationalCycle)
    const missionSource = parseMissionSource(rawOperationalCycle)
    const learnedRules = parseInstructions(rawLearnedRules, 'rules')
    const learnedProcedures = parseInstructions(rawLearnedProcedures, 'procedures')
    const query = queryFrom(options, intent)
    const retrieval = parseRetrieval(await sources.rankMemories(confirmed, query))
    const selectedFast = retrieval.ranked.slice(0, retrieval.limits.fast)
    const selectedDeep = retrieval.ranked.slice(0, retrieval.limits.deep)
    const relevantShortcuts = (simple ? [] : sources.selectShortcuts(rawShortcutStore, intent, {
      ...query,
      limit: 3
    })).map((item, index) => parseShortcut(item, `shortcuts[${index}]`))
    const shortcutItems: ProjectedItem[] = relevantShortcuts.map((item) => ({
      id: `shortcut:${item.id}`,
      text: `Atalho local ${item.status} para ${JSON.stringify(item.goal)}: ${item.shortcutSteps.join(' > ')}.`
    }))
    const fastShortcuts = shortcutItems.slice(0, 1)
    const activeLearnedRules: ProjectedItem[] = learnedRules
      .filter((item) => item.status === null || item.status === 'active')
      .map((item) => ({ id: `learned-rule:${item.id}`, text: item.text }))
    const relevantProcedures = selectLearnedProcedures(learnedProcedures, intent)
    // CX-03: a cota das obrigatórias admite na ordem desta lista e pula, inteiro e com aviso, o item que não
    // cabe. Prioridade: os 7 invariantes; depois o procedimento relevante ao pedido (na forma resumida do
    // contrato, quando houver); depois a regra aprendida geral; por último a regra genérica de relevância.
    const rules = deduplicateInstructions([
      // EN5.1: a regra de voz saiu da RULES (critério 4 do 01: uma regra, uma vez). Ela mora em VOICE_RULES
      // (core/personality) e entra uma vez por turno no fechamento crítico do compositor do hook.
      // EN2.2: a fronteira entre evidência e concessão saiu da RULES e virou bloco obrigatório do hook,
      // fora da cota das obrigatórias: EVIDENCE_BOUNDARY_RULE em build-hook-context.ts.
      ...architecture.rules.map((item, index) => ({ id: `operational-role:${index}`, text: item })),
      ...relevantProcedures.map((item) => ({ id: `learned-procedure:${item.id}`, text: item.summary ?? item.text })),
      ...activeLearnedRules,
      { id: 'relevance', text: 'Concentre nomes, assuntos e componentes no que ajuda o pedido atual.' }
    ])
    const continuity = selectContinuity(structuredContext, intent)
    // EN5.3 (C4): loadOperationalCycle recebeu a sessão e o projeto do turno e devolveu só as sessões do
    // escopo (a própria e as do projeto resolvido pelo registro). A continuidade viva é a mais recente
    // ENTRE ELAS, nunca a mais recente de qualquer projeto.
    // EN5.5 (foco): a missão em foco (a viva da própria sessão no projeto do turno) vem antes da recência.
    const scopedLiveSessions = liveSessions.filter((item) => item.state !== 'closed')
    const liveSession = [...scopedLiveSessions]
      .sort((left, right) => focusFirst(left, right) || Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0]
    // Revisão do PR #85 (B): o turno simples ("ok" logo depois de uma escolha pedida) mantém a missão em foco da
    // própria sessão quando ela tem decisão pendente registrada; sem pendência, segue enxuto (o objetivo inferido do
    // próprio "ok" não conta). É contexto, nunca concessão.
    const simpleKeepsLive = simple && liveSession?.focused === true && liveSession.waiting !== null
    const keepsLive = simple ? simpleKeepsLive : CONTINUITY_PATTERN.test(intent) || textOverlap(intent, liveSession?.objective ?? '') > 0
    if (liveSession?.objective && keepsLive) {
      // EN5.5c (K16): com a fonte fora, o item local é o último visto, não confirmado; nunca "Objetivo vivo".
      const liveItems: ProjectedItem[] = [
        liveSession.uncertain
          ? { id: `live:${liveSession.id}:objective`, text: `Último objetivo visto (não confirmado): ${JSON.stringify(liveSession.objective)}` }
          : { id: `live:${liveSession.id}:objective`, text: `Objetivo vivo: ${JSON.stringify(liveSession.objective)}` },
        ...(liveSession.waiting ? [{ id: `live:${liveSession.id}:waiting`, text: waitingText(liveSession.waiting) }] : []),
        ...(liveSession.currentStep
          ? [{ id: `live:${liveSession.id}:step`, text: liveSession.uncertain ? `Último passo visto (não confirmado): ${JSON.stringify(liveSession.currentStep)}` : `Passo atual: ${JSON.stringify(liveSession.currentStep)}` }]
          : [])
      ]
      continuity.fast = [...liveItems.slice(0, liveSession.waiting ? 2 : 1), ...continuity.fast]
      continuity.deep = [...liveItems, ...continuity.deep]
    } else if (!simple && !liveSession?.objective && !missionSource.uncertain && CONTINUITY_PATTERN.test(intent)) {
      // G6 (S3): o dono pede continuidade e não há objetivo vivo (sem missão própria em foco, ou o objetivo
      // inferido dela já foi superado): o turno diz que não há, em vez de deixar o modelo presumir um. Com a
      // fonte fora, quem fala é o aviso do incerto (não dá para afirmar que não há).
      const none: ProjectedItem = { id: 'live:none', text: 'Sem objetivo vivo nesta sessão (nenhuma missão própria em foco com objetivo atual): não presuma um objetivo.' }
      continuity.fast = [none, ...continuity.fast]
      continuity.deep = [none, ...continuity.deep]
    }
    // EN5.5c (K16): a fonte das missões não respondeu: o turno diz o que falta antes de qualquer item da missão.
    if (missionSource.uncertain && (!simple || simpleKeepsLive)) {
      const notice: ProjectedItem = { id: 'live:mission-source:uncertain', text: uncertainSourceText(missionSource) }
      continuity.fast = [notice, ...continuity.fast]
      continuity.deep = [notice, ...continuity.deep]
    }
    // EN5.5b (comparação explícita entre projetos): o dono citou o ID de outro projeto do registro; a missão
    // viva dele entra como consulta, depois da missão em foco, sem tomar o foco nem conceder posse.
    const requestedItems: ProjectedItem[] = scopedLiveSessions
      .filter((item) => item.requested && item !== liveSession && item.objective)
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      .slice(0, REQUESTED_PROJECT_LIMIT)
      .map((item) => ({ id: `requested:${item.id}:objective`, text: `Projeto pedido (consulta, sem posse): ${JSON.stringify(item.objective)}` }))
    if (requestedItems.length > 0) {
      const afterLive = (items: readonly ProjectedItem[]): ProjectedItem[] => {
        const liveCount = items.findIndex((item) => !item.id.startsWith('live:'))
        const cut = liveCount === -1 ? items.length : liveCount
        return [...items.slice(0, cut), ...requestedItems, ...items.slice(cut)]
      }
      continuity.fast = afterLive(continuity.fast)
      continuity.deep = afterLive(continuity.deep)
    }
    const routing = decideRoute(intent, continuity.checkpointId, simple)
    const deepCapabilities = simple ? [] : selectCapabilities(catalog, intent, policy.paths.deep.capabilityLimit)
    const fastCapabilityIds = new Set(deepCapabilities.slice(0, policy.paths.fast.capabilityLimit).map((item) => item.id))
    const fastCapabilities = deepCapabilities.filter((item) => fastCapabilityIds.has(item.id))
    const deepMemories = selectedDeep.map(projectedMemory)
    const fastMemories = selectedFast.map(projectedMemory)
    const canonical = {
      persona: personalityId(personality),
      role: architecture.role,
      rules,
      continuity: continuity.deep,
      capabilities: deepCapabilities,
      shortcuts: shortcutItems,
      memories: deepMemories
    }
    // A fast é recorte da deep, por construção: o empacotamento pula o item que não cabe e segue
    // para os menores, então, sem este filtro, a fast podia levar um item curto que a deep, com mais
    // espaço gasto antes, deixou de fora (EN2.2: a RULES mudou de tamanho e expôs o caso).
    const deepProjection = projectContext({ path: 'deep', policy, rules, continuity: continuity.deep, capabilities: deepCapabilities, shortcuts: shortcutItems, memories: deepMemories, signature: sources.shortHash })
    const inDeep = (items: readonly ProjectedItem[]): ProjectedItem[] => items.filter((item) => deepProjection.selected.includes(item.id))
    const projections = {
      // CX-03: a obrigatória que a deep já cortou também entra no aviso da fast, que nunca a recebe.
      fast: projectContext({ path: 'fast', policy, rules: inDeep(rules), mandatoryOmitted: rules.filter((item) => !deepProjection.selected.includes(item.id)).map((item) => item.id), continuity: inDeep(continuity.fast), capabilities: inDeep(fastCapabilities), shortcuts: inDeep(fastShortcuts), memories: inDeep(fastMemories), signature: sources.shortHash }),
      deep: deepProjection
    }
    const applied = {
      fast: selectedFast.filter(entry => projections.fast.selected.includes(entry.memory.id)),
      deep: selectedDeep.filter(entry => projections.deep.selected.includes(entry.memory.id))
    }
    // Count only the memories actually delivered, not the larger hypothetical
    // deep ranking. Otherwise frequency becomes a self-reinforcing false signal.
    const withVersion = (entry: RankedMemory) => diagnostic(entry, sources.shortHash)
    await sources.recordMemoryUsage(home, applied[routing.selected].map((entry) => entry.memory.id))
    await sources.recordShortcutUsage(home, relevantShortcuts.map((item) => item.id))
    return {
      schemaVersion: 4,
      generatedAt: sources.now().toISOString(),
      canonicalSignature: sources.shortHash(JSON.stringify(canonical)),
      persona: personalityId(personality),
      sources: [
        { name: 'personality', items: 1 },
        { name: 'operational-role', items: architecture.rules.length },
        { name: 'learned-operational-rules', items: activeLearnedRules.length },
        { name: 'learned-procedures', items: relevantProcedures.length },
        { name: 'live-operational-state', items: liveSession ? 1 : 0 },
        { name: 'structured-state', items: continuity.checkpointId ? 1 : 0 },
        { name: 'backlog', items: continuity.backlogItems },
        { name: 'capabilities', items: deepCapabilities.length },
        { name: 'active-local-shortcuts', items: shortcutItems.length },
        { name: 'confirmed-memory', items: selectedDeep.length }
      ],
      routing,
      continuity: { checkpointId: continuity.checkpointId, backlogItems: continuity.backlogItems },
      retrieval: {
        schemaVersion: retrieval.schemaVersion,
        algorithm: retrieval.algorithm,
        considered: retrieval.considered,
        eligible: retrieval.eligible,
        excluded: retrieval.excluded,
        applied: { fast: applied.fast.map(withVersion), deep: applied.deep.map(withVersion) },
        selected: {
          fast: selectedFast.map(withVersion),
          deep: selectedDeep.map(withVersion)
        }
      },
      projections
    }
  }
}
