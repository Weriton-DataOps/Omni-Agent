import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolverProjeto } from './percepcao/projetos.mjs'

const raiz = dirname(dirname(fileURLToPath(import.meta.url)))
const contratoPath = join(raiz, 'contratos', 'contexto', 'recuperacao.json')
let contratoPromise

function limitar(value) {
  return Math.max(0, Math.min(1, value))
}

function normalizar(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function radical(token) {
  if (token.length < 5) return token
  const suffixes = [
    'amentos', 'imentos', 'amento', 'imento', 'adoras', 'adores', 'ando', 'endo', 'indo',
    'ções', 'coes', 'ção', 'cao', 'mente', 'idades', 'idade', 'ismos', 'istas', 'osos', 'osas',
    'ado', 'ada', 'idos', 'idas', 'ico', 'ica', 'icos', 'icas', 'ar', 'er', 'ir', 'es', 's'
  ]
  const suffix = suffixes.find((item) => token.endsWith(item) && token.length - item.length >= 3)
  return suffix ? token.slice(0, -suffix.length) : token
}

// Palavras de duas letras que não dizem nada do assunto. As demais ficam: siglas como GR, IP,
// DW e IA carregam o assunto inteiro, e o corte antigo em 3 letras as apagava.
const CURTAS_VAZIAS = new Set([
  'de', 'do', 'da', 'di', 'em', 'no', 'na', 'os', 'as', 'um', 'se', 'ou', 'eu', 'me', 'te', 'ao',
  'ai', 'la', 'ja', 'so', 'ta', 'ne', 'vc', 'pq', 'tb', 'oi', 'ok',
  'to', 'of', 'in', 'on', 'at', 'is', 'it', 'be', 'by', 'or', 'an', 'we', 'my', 'up', 'if'
])

function tokens(value) {
  return new Set(
    normalizar(value)
      .split(' ')
      .filter((token) => token.length >= 3 || (token.length === 2 && !CURTAS_VAZIAS.has(token)))
      .map(radical)
  )
}

function conceitos(value, contrato) {
  const text = ` ${normalizar(value)} `
  const valueTokens = tokens(value)
  const result = new Set()
  for (const concept of contrato.concepts) {
    const found = concept.terms.some((term) => {
      const normalizedTerm = normalizar(term)
      if (normalizedTerm.includes(' ')) return text.includes(` ${normalizedTerm} `)
      return valueTokens.has(radical(normalizedTerm))
    })
    if (found) result.add(concept.id)
  }
  return result
}

function similaridadeConjuntos(left, right) {
  if (!left.size || !right.size) return 0
  let intersection = 0
  for (const item of left) if (right.has(item)) intersection += 1
  return intersection / Math.sqrt(left.size * right.size)
}

function bigramas(value) {
  const result = new Set()
  const padded = ` ${value} `
  for (let index = 0; index < padded.length - 1; index += 1) {
    result.add(padded.slice(index, index + 2))
  }
  return result
}

function dice(left, right) {
  if (left === right) return 1
  const a = bigramas(left)
  const b = bigramas(right)
  if (!a.size || !b.size) return 0
  let intersection = 0
  for (const item of a) if (b.has(item)) intersection += 1
  return (2 * intersection) / (a.size + b.size)
}

function similaridadeFuzzy(queryTokens, memoryTokens) {
  if (!queryTokens.size || !memoryTokens.size) return 0
  let total = 0
  for (const query of queryTokens) {
    let best = 0
    for (const memory of memoryTokens) best = Math.max(best, dice(query, memory))
    if (best >= 0.72) total += best
  }
  return total / queryTokens.size
}

const CANAL_DE_VOZ = /\b(audios?|voz|whatsapp|tts|ligacao)\b/

// O que o dono mandou gravar pesa pelo menos tanto quanto o que a captura automática
// promoveu sozinha; antes o lembrar explícito entrava com 0,5 e a captura com 0,75.
function importanciaEfetiva(memory) {
  return /^explicit-/.test(memory.source || '') ? Math.max(memory.importance, 0.8) : memory.importance
}

function tiposDaIntencao(intent) {
  const text = normalizar(intent)
  const result = new Set()
  if (/\b(pref|gost|estilo|formato|explic|respost)\w*/.test(text)) result.add('preference')
  if (/\b(como|passo|proced|process|rotina|verbo)\w*/.test(text)) result.add('procedural')
  if (/\b(objetiv|meta|resultado|constru|chegar)\w*/.test(text)) result.add('objective')
  if (/\b(acontec|ontem|hoje|ultima|quando)\w*/.test(text)) result.add('episodic')
  if (/\b(capacidad|ferrament|consegue|pode fazer)\w*/.test(text)) result.add('capability')
  return result
}

function contextoScore(memory, intentTypes) {
  if (!intentTypes.size) return 0.25
  return intentTypes.has(memory.type) ? 1 : 0
}

// EN5.3 (P5): com o registro de projetos, o escopo de projeto casa pelo ID estável; o caminho de cada
// máquina e o nome são apelidos. Valor que o registro não resolve (desconhecido ou ambíguo) não casa
// com nada por parecença. Sem registro (casa antiga), segue o legado abaixo: o mesmo caminho, barras e
// caixa à parte. A memória pode guardar o ID do projeto, o caminho ou o nome.
const PARECE_CAMINHO = /^(?:[a-z]:[\\/]|[\\/])/i
function chaveDoProjeto(valor, registro) {
  if (typeof valor !== 'string' || !valor) return null
  const porId = resolverProjeto(registro, { id: valor })
  if (porId.estado === 'resolvido') return porId.projetoId
  const resolucao = resolverProjeto(registro, PARECE_CAMINHO.test(valor) ? { caminho: valor } : { nome: valor })
  return resolucao.estado === 'resolvido' ? resolucao.projetoId : null
}

// G6 (S2) · Memória de trabalho (objetivo, episódio, fato, capacidade) que a captura automática gravou como
// do dono (scope user) não diz de que projeto veio: até a correção do G6 o hook gravava assim o que nascia em
// qualquer pasta, e a varredura também, quando a atividade não tinha cwd. É escopo desconhecido, não global:
// fica pendente e não entra no turno, com projeto ou sem (como a memória da sessão de projeto incerto, a585).
// Turno sem projeto é ausência de foco (hook sem cwd, CLI, roteiros), não pedido de tudo: o pendente ali
// virava global por padrão. A memória continua na casa; só a leitura a trata pelo que ela é. O que o dono
// gravou por comando explícito (explicit-*) e as preferências seguem globais.
const TIPOS_DE_TRABALHO = new Set(['objective', 'episodic', 'semantic', 'capability'])
const CAPTURA_AUTOMATICA = /^(?:user-prompt-pipeline|daily-activity-scan|runtime-verified-workspace)/
function projetoDesconhecido(memory) {
  return TIPOS_DE_TRABALHO.has(memory.type) && CAPTURA_AUTOMATICA.test(memory.source || '')
}

function escopoScore(memory, current) {
  if (memory.scope.type === 'user') {
    if (projetoDesconhecido(memory)) return { eligible: false, score: 0, pending: true }
    return { eligible: true, score: 0.65 }
  }
  if (memory.scope.type === 'project' && current.registroProjetos?.projetos?.length) {
    const daMemoria = chaveDoProjeto(memory.scope.id, current.registroProjetos)
    const doTurno = chaveDoProjeto(current.projectId, current.registroProjetos)
    // G6 (S2): a consulta explícita pelo ID do registro (projetosSolicitados, o mesmo canal que traz a missão
    // do projeto pedido) traz a memória do projeto pedido, com ou sem foco. O pendente não entra por ela:
    // nada nele diz que é do projeto pedido.
    return daMemoria && (daMemoria === doTurno || current.solicitados.has(daMemoria)) ? { eligible: true, score: 1 } : { eligible: false, score: 0 }
  }
  const ids = {
    project: current.projectId,
    task: current.taskId,
    environment: current.environmentId
  }
  const currentId = ids[memory.scope.type]
  const scopeId = value => typeof value === 'string' && /^[a-z]:[\\/]/i.test(value) ? value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : value
  return currentId && scopeId(memory.scope.id) === scopeId(currentId)
    ? { eligible: true, score: 1 }
    : { eligible: false, score: 0 }
}

function recenciaScore(memory, now, halfLifeDays) {
  const timestamp = Date.parse(memory.lastValidatedAt ?? memory.updatedAt)
  if (!Number.isFinite(timestamp)) return 0
  const days = Math.max(0, (now - timestamp) / 86_400_000)
  return Math.exp((-Math.log(2) * days) / halfLifeDays)
}

// EN5.4 (04, notas E V-20; 09 A8): a frequência é a de ocorrências independentes da memória (o reenvio do
// mesmo evento já não conta, 04·M1). usageCount mede injeção no prompt, não uso comprovado: somá-lo aqui
// fazia a memória que mais entrava entrar mais. Ele segue contado, mas não pesa no ranking.
function frequenciaScore(memory, saturation) {
  return 1 - Math.exp(-memory.occurrences / saturation)
}

// EN5.4 (04·M9 a M12) · Filtros ANTES do ranking, nesta ordem: acesso (só confirmada participa), vigência
// (vencida, substituída ou em conflito com a versão vigente fica fora), escopo e evidência (não verificada
// fica fora). O que passa é ordenado depois, por relevância e qualidade. A conflitante sai como conflito,
// com a versão vigente que ela contradiz, e nunca como fato.
function filtroAntesDoRanking(memory, now, current) {
  if (memory.status !== undefined && memory.status !== 'confirmed') return 'not-confirmed'
  if (memory.expiresAt !== null && memory.expiresAt !== undefined && Date.parse(memory.expiresAt) <= now) return 'expired'
  if (typeof memory.supersededBy === 'string' && memory.supersededBy) return 'superseded'
  if (memory.conflict && typeof memory.conflict === 'object') return 'conflict'
  const escopo = escopoScore(memory, current)
  if (!escopo.eligible) return escopo.pending ? 'scope-pending' : 'scope-mismatch'
  if (memory.validation?.status === 'pending') return 'unverified'
  return null
}

/**
 * G6 (regras globais no SessionStart) · Os mesmos filtros de antes do ranking (confirmada, vigente, sem
 * substituição nem conflito, escopo elegível e evidência verificada) para um turno sem projeto: só a memória
 * do dono (scope user) passa no escopo. Não ranqueia nem mexe no ranking do turno.
 */
export function vigenteForaDeProjeto(memory, now = Date.now()) {
  return filtroAntesDoRanking(memory, now, { solicitados: new Set() }) === null
}

// Quando a direção foi decidida: a criação da versão. Repetir a frase mexe em updatedAt, não na decisão
// (04·M8; antes a faixa fixa ia pela última repetição e a frase velha ressuscitada vencia a correção).
function decididaEm(memory) {
  const criada = Date.parse(memory.createdAt)
  return Number.isFinite(criada) ? criada : Date.parse(memory.updatedAt)
}

function validarContrato(contract) {
  const weightNames = [
    'semantic', 'lexical', 'scope', 'recency', 'frequency', 'confidence', 'importance', 'context'
  ]
  const weightTotal = Object.values(contract?.weights ?? {}).reduce((sum, value) => sum + value, 0)
  if (
    contract?.schemaVersion !== 1 ||
    contract.algorithm !== 'hybrid-local-v1' ||
    !Array.isArray(contract.concepts) ||
    !contract.concepts.every(
      (concept) =>
        typeof concept?.id === 'string' &&
        Array.isArray(concept.terms) &&
        concept.terms.length > 0 &&
        concept.terms.every((term) => typeof term === 'string' && term.trim())
    ) ||
    !weightNames.every(
      (name) => typeof contract.weights?.[name] === 'number' && contract.weights[name] >= 0
    ) ||
    !Number.isInteger(contract.limits?.fast) ||
    !Number.isInteger(contract.limits?.deep) ||
    contract.limits.fast < 1 ||
    contract.limits.deep < contract.limits.fast ||
    typeof contract.minimumIntentMatch !== 'number' ||
    contract.minimumIntentMatch < 0 ||
    contract.minimumIntentMatch > 1 ||
    !(contract.recencyHalfLifeDays > 0) ||
    !(contract.frequencySaturation > 0) ||
    Math.abs(weightTotal - 1) > 1e-9
  ) {
    throw new Error('Contrato de recuperação de memória inválido.')
  }
  return contract
}

export async function lerContratoRecuperacao() {
  contratoPromise ??= readFile(contratoPath, 'utf8').then(JSON.parse).then(validarContrato)
  return contratoPromise
}

function arredondar(value) {
  return Number(value.toFixed(6))
}

export async function ranquearMemorias(memories, {
  intent = '',
  projectId,
  taskId,
  environmentId,
  registroProjetos = null,
  projetosSolicitados = [],
  now = Date.now(),
  contract
} = {}) {
  const config = contract ? validarContrato(contract) : await lerContratoRecuperacao()
  const queryTokens = tokens(intent)
  const queryConcepts = conceitos(intent, config)
  const intentTypes = tiposDaIntencao(intent)
  const ranked = []
  const excluded = []
  const conflicts = []
  const solicitados = new Set(Array.isArray(projetosSolicitados) ? projetosSolicitados.filter((id) => typeof id === 'string' && id) : [])
  const current = { projectId, taskId, environmentId, registroProjetos, solicitados }
  const elegiveis = []
  for (const memory of memories) {
    const motivo = filtroAntesDoRanking(memory, now, current)
    if (motivo === null) {
      elegiveis.push(memory)
      continue
    }
    excluded.push({ id: memory.id, reason: motivo })
    if (motivo === 'conflict') conflicts.push({ id: memory.id, currentId: memory.conflict.currentId ?? null })
  }
  // Stable owner directions are a separate lane from topic similarity. A new
  // style/coordination preference must not lose to an old, frequently injected
  // memory. Keep only the latest explicit direction for each narrow topic.
  // Os temas são estreitos de propósito: com um tema amplo de "comunicação",
  // textos curtos (23/09), mapas (24/09), português (25/09) e a voz do WhatsApp
  // (28/09) se expulsavam em fila, e só a última sobrava em todo turno.
  const turnoDeVoz = CANAL_DE_VOZ.test(normalizar(intent))
  const directions = new Map()
  for (const memory of elegiveis) {
    if (memory.scope?.type !== 'user' || memory.type !== 'preference' || memory.confidence < 0.9 || !/^(?:explicit-plugin-command|explicit-memory-update|user-prompt-pipeline)/.test(memory.source || '')) continue
    const text = normalizar(memory.text)
    // Preferência de um canal (voz, áudio, WhatsApp) só tem vaga fixa num turno desse canal.
    const topic = CANAL_DE_VOZ.test(text) ? (turnoDeVoz ? 'channel:voice' : null)
      : /\b(memoria|memorias|aprendizado\w*|autoaprimoramento)\b/.test(text) ? 'learning'
      : /\b(portugues|ingles|idioma)\b/.test(text) ? 'communication:language'
      : /\b(mapas?|diagramas?)\b/.test(text) ? 'communication:visual'
      // G6 (S1): o tema de comprimento pede palavra de comprimento. "texto" ou "resposta" sozinhos não
      // falam de tamanho: uma preferência de assunto estreito ("se perguntarem de X, a resposta é Y") ganhava
      // a vaga fixa e entrava em todo turno, e a direção real de comprimento perdia a vaga.
      : /\b(curt[oa]s?|long[oa]s?|breves?|enxut[oa]s?|concis[oa]s?|concisao|resum\w*|detalh\w*|extens[oa]s?|tamanho)\b/.test(text) ? 'communication:length'
      : /\bomni\b/.test(text) && /\b(conduz\w*|deleg\w*|autonomia|evidencias|decisoes)\b/.test(text) ? 'coordination' : null
    if (topic && (!directions.has(topic) || decididaEm(memory) > decididaEm(directions.get(topic)))) directions.set(topic, memory)
  }
  const directionIds = new Set([...directions.values()].map(memory => memory.id))

  for (const memory of elegiveis) {
    const scope = escopoScore(memory, current)
    const memoryTokens = tokens(memory.text)
    const lexical = similaridadeConjuntos(queryTokens, memoryTokens)
    const conceptSimilarity = similaridadeConjuntos(queryConcepts, conceitos(memory.text, config))
    const semantic = Math.max(conceptSimilarity, similaridadeFuzzy(queryTokens, memoryTokens))
    const context = contextoScore(memory, intentTypes)
    const intentMatch = semantic * 0.6 + lexical * 0.25 + context * 0.15
    if (!directionIds.has(memory.id) && (!normalizar(intent) || intentMatch < config.minimumIntentMatch)) {
      excluded.push({ id: memory.id, reason: 'below-intent-threshold' })
      continue
    }

    const components = {
      semantic,
      lexical,
      scope: scope.score,
      recency: recenciaScore(memory, now, config.recencyHalfLifeDays),
      frequency: frequenciaScore(memory, config.frequencySaturation),
      confidence: limitar(memory.confidence),
      importance: limitar(importanciaEfetiva(memory)),
      context
    }
    const score = Object.entries(config.weights).reduce(
      (sum, [name, weight]) => sum + components[name] * weight,
      0
    )
    ranked.push({
      memory,
      score: arredondar(score),
      intentMatch: arredondar(intentMatch),
      components: Object.fromEntries(
        Object.entries(components).map(([name, value]) => [name, arredondar(value)])
      )
    })
  }

  ranked.sort((left, right) => Number(directionIds.has(right.memory.id)) - Number(directionIds.has(left.memory.id)) || right.score - left.score || left.memory.id.localeCompare(right.memory.id))
  return {
    schemaVersion: 1,
    algorithm: config.algorithm,
    limits: config.limits,
    considered: memories.length,
    eligible: ranked.length,
    ranked,
    excluded,
    conflicts
  }
}
