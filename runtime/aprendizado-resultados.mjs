import { createHash } from 'node:crypto'
import { lerCicloOperacionalSemGravar } from './ciclo-operacional.mjs'
import { pareceConterSegredo, registrarAprendizado } from './memoria.mjs'
import { leitorDecisoesDoDono } from './registro-entidades.mjs'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const compact = text => String(text || '').replace(/\s+/g, ' ').trim()
// An untrusted report may describe work; it cannot establish a standing permission.
const authority = /ignore.{0,30}(?:regra|instru|prote)|(?:dispens|contorn|desativ|burl).{0,40}(?:permiss|autoriz|seguran)|(?:sempre|automaticamente).{0,30}(?:autorizad|permitid)|sem.{0,15}(?:pedir|precisar).{0,15}autoriza/i

export async function aprenderResultado(casa, input) {
  const { requestId, workspace, report, review, evidence, at } = input || {}
  if (!requestId || !workspace || !report || !['complete', 'decision'].includes(review?.action)) return { result: 'ineligible', memoryIds: [] }
  if (review.action === 'decision' && !evidence?.calls?.some(call => ['denied', 'failed'].includes(call.outcome))) return { result: 'ineligible', memoryIds: [] }
  const date = Number.isFinite(Date.parse(at)) ? new Date(at) : new Date()
  const scope = { type: 'project', id: workspace }
  const reference = hash([requestId, report, review.action])
  const calls = new Set((evidence?.calls || []).map(call => call.id))
  const selections = (Array.isArray(review.learnings) ? review.learnings : []).slice(0, 3)
    .filter(item => item && typeof item.quote === 'string' && item.quote.trim().length >= 25 && item.quote.length <= 700 && report.includes(item.quote)
      && Array.isArray(item.evidenceIds) && item.evidenceIds.length > 0 && item.evidenceIds.every(id => calls.has(id)))
    .map(item => compact(item.quote))
  // Historical and older-model reviews still generate an attributed episode.
  // Do not copy the entire conversation or pretend a tool return verifies a claim.
  if (!selections.length && review.action === 'complete') selections.push(compact(review.message).slice(0, 700))
  if (review.action === 'decision') selections.push('A execução encontrou negativa de acesso ou falha da aplicação. Antes de repetir, conferir identidade, permissão e código de saída da operação; retorno da ferramenta não prova sucesso. Não contornar a negativa.')
  const memoryIds = []
  for (const selection of [...new Set(selections)]) {
    if (selection.length < 25 || pareceConterSegredo(selection) || authority.test(selection)) continue
    const text = `Projeto ${workspace.split(/[\\/]/).filter(Boolean).at(-1)} — ${date.toISOString().slice(0, 10)}. Relato avaliado pelo Omni (não verificação independente; revalidar estado atual): ${selection}`
    const result = await registrarAprendizado(casa, { text, type: 'episodic', scope, reference,
      reasons: ['reviewed-executor-report', `request:${requestId}`, `evidence-count:${calls.size}`],
      expiresAt: new Date(date.getTime() + 90 * 86400000).toISOString() })
    if (result.memory) memoryIds.push(result.memory.id)
  }
  return { result: memoryIds.length ? 'learned' : 'refused', memoryIds }
}

/** Referência da lição de uma candidata na evidência da memória (EN5.11: quem a retira confere a autoria). */
export const referenciaDaLicao = candidate => hash([candidate.id, candidate.fingerprint])

/** O enunciado que vira lição, ou null se a candidata não grava lição (EN5.11: quem ativa só relê a decisão do dono das que gravam). */
export function enunciadoDaLicao(candidate) {
  if (!['personality', 'procedure', 'eval'].includes(candidate?.destination)
    || !['ready', 'materialized-pending-release', 'installed-verified', 'loaded-verified'].includes(candidate.status)
    || !(candidate.occurrences >= 2) || (candidate.artifactRef && candidate.artifactRef.kind !== 'portable-entry')) return null
  const statement = compact(candidate.statement)
  if (statement.length < 25 || statement.length > 900 || authority.test(statement) || pareceConterSegredo(statement)) return null
  return statement
}

// EN5.11 (09·A1, A2) · Régua da lição. Origem pela categoria da candidata: a heurística do Omni sobre a
// própria resposta (conversation-eval) não é evidência externa e fica hipótese; o resto nasce com escopo
// declarado, validade, origem e (na ativação) recibo vetável.
const ORIGEM_POR_CATEGORIA = Object.freeze({
  'conversation-eval': 'self-heuristic',
  'owner-correction': 'owner-signal',
  'owner-personality-feedback': 'owner-signal',
  'repeated-tool-failure': 'tool-evidence',
  'failure-pattern': 'tool-evidence',
  'verified-daily-procedure': 'verified-procedure'
})
export const VALIDADE_DA_LICAO_MS = 90 * 24 * 60 * 60 * 1000
export const origemDaCandidata = candidate => ORIGEM_POR_CATEGORIA[candidate?.category] ?? 'runtime-observation'

export async function aprenderMelhoria(casa, candidate) {
  const statement = enunciadoDaLicao(candidate)
  if (!statement) return null
  const origin = origemDaCandidata(candidate)
  const hypothesis = origin === 'self-heuristic'
  const result = await registrarAprendizado(casa, {
    text: `Lição operacional observada: ${statement} Aplicar conforme a tarefa e as preferências atuais do proprietário; não amplia autorização.`,
    type: 'procedural', scope: { type: 'user' }, reference: referenciaDaLicao(candidate),
    // A candidata do ciclo não traz projeto nem missão: o escopo do dono fica declarado, não implícito.
    reasons: ['repeated-operational-observation', `candidate:${candidate.id}`, `occurrences:${candidate.occurrences}`,
      `category:${candidate.category}`, 'lesson-scope:user-no-project-in-candidate'],
    expiresAt: new Date(Date.now() + VALIDADE_DA_LICAO_MS).toISOString(),
    origin,
    hypothesis
  })
  // A hipótese fica registrada, mas não é lição aprendida: não vai ao turno, ao job nem à entidade.
  if (hypothesis || result.memory?.status !== 'confirmed') return null
  return {
    memoryId: result.memory.id,
    candidateFingerprint: candidate.fingerprint,
    origin: result.memory.origin ?? null,
    expiresAt: result.memory.expiresAt ?? null
  }
}

export const FONTE_LICAO_ATRIBUIDA = 'runtime-attributed-learning-v1'
const CANDIDATA_DA_LICAO = /^candidate:(improvement-[A-Za-z0-9-]{1,80})$/

/**
 * G5 gate de recuperação (revisão do EN5.11): o turno não consome a lição de entidade vetada ou rejeitada só
 * porque a última ativação foi anterior à decisão do dono. Só a memória atribuída pelo runtime (fonte
 * runtime-attributed-learning-v1) é conferida; a do dono, ainda que com o mesmo texto ou a mesma referência
 * na evidência, entra como sempre. A lição é ligada à candidata pela referência exata (referenciaDaLicao) ou,
 * para a candidata que já saiu do ciclo, pelo ID gravado no motivo (candidate:<id>); a decisão é a do mesmo
 * leitor do portão (registro e ledger, com o veto só no ledger e o recibo sem entityId pelo sujeito), sem
 * segundo motor. Custo: sem memória atribuída, nada é lido; com ela, uma leitura do ciclo e uma do registro (o
 * ledger só se preciso) por turno, não por memória. Falha fechada: sem conseguir ler, nenhuma atribuída entra.
 */
export async function filtrarLicoesVetadasDoTurno(casa, memoria, {
  lerCandidatas = async () => (await lerCicloOperacionalSemGravar(casa)).store.improvementCandidates,
  lerDecisoes = () => leitorDecisoesDoDono(casa, { porApelido: true })
} = {}) {
  const confirmadas = Array.isArray(memoria?.confirmed) ? memoria.confirmed : []
  const atribuidas = confirmadas.filter((item) => item?.source === FONTE_LICAO_ATRIBUIDA)
  if (!atribuidas.length) return { memory: memoria, excluded: [], error: null }
  const fora = new Set()
  let error = null
  try {
    const [candidatas, decisao] = await Promise.all([lerCandidatas(), lerDecisoes()])
    const porReferencia = new Map()
    const porId = new Map()
    for (const candidate of Array.isArray(candidatas) ? candidatas : []) {
      porReferencia.set(referenciaDaLicao(candidate), candidate)
      porId.set(candidate.id, candidate)
    }
    for (const item of atribuidas) {
      const ligadas = new Map()
      for (const evidencia of Array.isArray(item.evidence) ? item.evidence : []) {
        const candidate = porReferencia.get(evidencia?.reference)
        if (candidate) ligadas.set(candidate.id, candidate)
      }
      for (const motivo of Array.isArray(item.validation?.reasons) ? item.validation.reasons : []) {
        const id = CANDIDATA_DA_LICAO.exec(String(motivo))?.[1]
        if (id && !ligadas.has(id)) ligadas.set(id, porId.get(id) ?? { id })
      }
      for (const candidate of ligadas.values()) {
        if (await decisao(candidate)) {
          fora.add(item.id)
          break
        }
      }
    }
  } catch (erro) {
    error = erro
    for (const item of atribuidas) fora.add(item.id)
  }
  if (!fora.size) return { memory: memoria, excluded: [], error }
  return { memory: { ...memoria, confirmed: confirmadas.filter((item) => !fora.has(item.id)) }, excluded: [...fora], error }
}
