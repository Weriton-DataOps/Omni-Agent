import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  atualizarDelegacao,
  lerCicloOperacional,
  lerCicloOperacionalSemGravar,
  renovarLeaseDelegacaoPendente,
  verificarEFecharDelegacaoImplementacao
} from './ciclo-operacional.mjs'
import {
  lerRepositorioCanonico,
  materializarMelhoriaIsolada,
  portaoDecisaoDoDono,
  registrarImplementacaoOperacional,
  registrarReadbackOperacionalCarregado,
  registrarReadbackOperacionalInstalado
} from './evolucao.mjs'
import { RESULTADO_RECUSADO } from './conferencia-raiz.mjs'
import { lerChaveIsolamento } from './ramo-isolado.mjs'
import {
  MOTIVO_RECUPERACAO_PENDENTE,
  decisaoDoDonoDaCandidata,
  leitorDecisoesDoDono,
  marcarArtefatoAusente,
  registrarLicoesDasEntidades
} from './registro-entidades.mjs'
import { verificarIntegridadeRelease } from './integridade-release.mjs'
import { ADIAMENTO_NEGADA_NO_EFEITO, criarSolicitacaoDelegacao, ERRO_DELEGACAO_NEGADA_NO_EFEITO } from './porta-delegacao.mjs'
import { cancelamentosSemLeituraDeVolta } from './leitura-delegacoes.mjs'
import { aprenderMelhoria, enunciadoDaLicao, referenciaDaLicao, VALIDADE_DA_LICAO_MS } from './aprendizado-resultados.mjs'
import { confirmarAprendizadoComRecibo, retirarAprendizadoAtribuido } from './memoria.mjs'
import { lerRecibos, registrarRecibo } from './recibos-evolucao.mjs'
import { registrarDegradacao } from './casa/banco.mjs'
import {
  capturarBaselineReleaseOperacional,
  confirmarRuntimeCarregado,
  prepararReleaseAutonomaOperacional,
  recapturarBaselineReleaseIsolada,
  recuperarBaselineReleaseOperacionalLegado,
  verificarArtefatoDaCandidata
} from './release-autonoma.mjs'

const CONTRACT_PATH = new URL('../contratos/operacao/automacao-melhorias.json', import.meta.url)
// v2 é a cerca da raiz antiga (G1, EN1.9/EN1.10): o código até a 0.44.1 exige schemaVersion === 1 e
// lança sem gravar, então deixa de ler e de escrever este estado (laço de release do R-G1-04 e
// regravação dos learned a cada prompt). O conteúdo do v1 e do v2 é o mesmo; só a versão muda.
// v3 (EN3.8) é a mesma cerca contra a 0.44.2: ela exige v2 (ou v1) e lança "mais nova que este
// plugin" sem gravar, então não volta a converter job em learned nem a girar o legado sem terminal.
// Os estados novos (awaiting-materialization e unrecoverable) só existem no v3.
const SCHEMA_VERSION = 3
const VERSOES_LEGADAS = new Set([1, 2])
const STATES = new Set([
  'baseline-captured',
  'queued',
  'dispatch-required',
  'running',
  'reported-unverified',
  'awaiting-release',
  'awaiting-materialization',
  'completed',
  'learned',
  'exhausted',
  'unrecoverable',
  'prepared-awaiting-owner'
])
// Estado terminal do teto global (V30, EN1.6): não reabre com a mesma entrada.
const TERMINAL_STATE = 'exhausted'
const TERMINAL_REASON = 'attempts-exhausted'
// Release preparada em B1 (EN1.5, 106.1) espera o dono: o laço automático não prepara de novo
// (gates e suíte) com o mesmo gatilho; só conclui quando o carregado confirma a publicação.
const PREPARED_STATE = 'prepared-awaiting-owner'
// V4 (EN3.8): item que não consegue andar vai a terminal com motivo e libera a fila; sem retry cego.
const UNRECOVERABLE_STATE = 'unrecoverable'
const MOTIVOS_IRRECUPERAVEIS = new Set([
  'legacy-baseline-unprovable',
  'artifact-missing',
  'candidate-not-awaiting-release'
])
// V3 (EN3.8): a lição (09) já gravada não consome o job; o artefato (10) espera a materialização.
// 'learned' fica só para o legado: o código novo nunca grava esse estado.
const AWAITING_MATERIALIZATION_STATE = 'awaiting-materialization'
const LEGACY_LEARNED_STATE = 'learned'
const SEM_REABERTURA = new Set([TERMINAL_STATE, PREPARED_STATE, UNRECOVERABLE_STATE])
const HASH = /^[a-f0-9]{64}$/
const PORTABLE_ARTIFACT = /^(?:adaptadores|contratos|dist|hooks|runtime|scripts|skills)\/[A-Za-z0-9._/-]+$/
const GIT_SHA = /^[a-f0-9]{40,64}$/
const BASELINE_CONTRACT = 'omni-operational-release-baseline-v1'
const RAIZ_CARREGADA = fileURLToPath(new URL('../', import.meta.url))
const SERIAL_PIPELINE_STATES = new Set([
  'baseline-captured',
  'queued',
  'dispatch-required',
  'running',
  'reported-unverified',
  'awaiting-release'
])
// Baseline recuperado: o legado (só o artefato auditado na árvore) e o isolado (EN3.5: artefato
// verificado no ramo isolado e checkout sem mudança nenhuma).
const BASELINE_RECUPERADO = new Set(['recovered-single-audited-artifact', 'recaptured-isolated-artifact'])
const TERMINAL_OR_COMPLETED_DELEGATION_STATES = new Set([
  'verified',
  'closed',
  'failed',
  'cancelled',
  'archived'
])

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function agora(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function dataValida(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

async function contrato() {
  const value = JSON.parse(await readFile(CONTRACT_PATH, 'utf8'))
  if (
    value?.schemaVersion !== 1 ||
    value.contract !== 'omni-operational-improvement-automation-v1' ||
    !Array.isArray(value.states) ||
    value.states.some((item) => !STATES.has(item)) ||
    value.retry?.baseSeconds !== 600 ||
    value.retry?.maximumSeconds !== 3600 ||
    value.retry?.neverTerminalForTransientFailure !== false ||
    !Number.isInteger(value.retry?.maximumAttempts) || value.retry.maximumAttempts < 1 ||
    value.retry?.terminalState !== TERMINAL_STATE ||
    value.retry?.requiresDifferentDelegationGeneration !== true ||
    value.execution?.authorityMode !== 'standing-self-correction' ||
    value.execution?.destinationCapability !== 'omni-self-correction' ||
    value.execution?.sourceRepository !== 'configured-canonical-omni-repository-only' ||
    value.execution?.dispatchThrough !== 'omni-neutral-delegation-v1' ||
    value.execution?.requiresRealStartedEvent !== true ||
    value.execution?.requiresCleanGitBaselineBeforeDispatch !== true ||
    value.execution?.baselineContract !== BASELINE_CONTRACT ||
    value.execution?.repositorySerialization !== 'one-candidate-until-loaded-or-superseded' ||
    value.execution?.legacyBaselineRecovery?.loadedReadbackFirst !== true ||
    value.execution?.legacyBaselineRecovery?.recoverOnlySingleAuditedArtifact !== true ||
    value.execution?.legacyBaselineRecovery?.unprovableDisposition !== 'terminal-unrecoverable-with-reason' ||
    value.execution?.baselineDivergence !== 'recapture-only-when-single-audited-artifact-remains' ||
    value.execution?.isolatedBaselineDivergence !== 'recapture-when-isolated-artifact-verified-and-checkout-clean' ||
    value.execution?.artifactPresenceBeforeRelease !== 'missing-artifact-is-terminal-with-annotation' ||
    value.terminal?.unrecoverableState !== UNRECOVERABLE_STATE ||
    JSON.stringify([...(value.terminal?.unrecoverableReasons ?? [])].sort()) !== JSON.stringify([...MOTIVOS_IRRECUPERAVEIS].sort()) ||
    value.terminal?.reopen !== 'never-with-same-input' ||
    value.learning?.lessonDoesNotConsumeJob !== true ||
    value.learning?.awaitingMaterializationState !== AWAITING_MATERIALIZATION_STATE ||
    value.execution?.implementationReceiptMarker !== 'OMNI_IMPLEMENTATION_RECEIPT' ||
    value.execution?.requiresAuditedMutationAndReadback !== true ||
    value.execution?.requiresRegressionGates !== true ||
    value.execution?.releaseThrough !== 'omni-autonomous-operational-release' ||
    value.execution?.releaseRetryForward !== true ||
    value.execution?.completionState !== 'loaded-verified' ||
    Object.values(value.privacy ?? {}).some((item) => item !== false)
  ) throw new Error('Contrato de automacao de melhorias fora da versao 1.')
  return value
}

function vazio(at = agora()) {
  return {
    schemaVersion: SCHEMA_VERSION,
    store: { id: 'omni-local-operational-improvement-automation', createdAt: at, updatedAt: at },
    jobs: []
  }
}

function reciboDeLicaoValido(recibo) {
  return typeof recibo?.memoryId === 'string' && recibo.memoryId.length > 0 &&
    HASH.test(recibo.candidateFingerprint ?? '') && dataValida(recibo.recordedAt)
}

function jobValido(job) {
  return Boolean(
    job &&
    typeof job.id === 'string' && job.id.startsWith('improvement-job-') &&
    typeof job.candidateId === 'string' && job.candidateId.startsWith('improvement-') &&
    HASH.test(job.candidateFingerprint ?? '') &&
    HASH.test(job.targetFingerprint ?? '') &&
    STATES.has(job.state) &&
    (job.state !== LEGACY_LEARNED_STATE || reciboDeLicaoValido(job.learningReceipt)) &&
    // V3: o recibo da lição pode acompanhar qualquer estado, mas quando existe tem de ser íntegro.
    (job.learningReceipt === undefined || job.learningReceipt === null || reciboDeLicaoValido(job.learningReceipt)) &&
    (job.state !== TERMINAL_STATE || (job.terminalReason === TERMINAL_REASON && HASH.test(job.reasonFingerprint ?? ''))) &&
    (job.state !== UNRECOVERABLE_STATE ||
      (MOTIVOS_IRRECUPERAVEIS.has(job.terminalReason) && HASH.test(job.reasonFingerprint ?? ''))) &&
    (job.state !== PREPARED_STATE || HASH.test(job.reasonFingerprint ?? '')) &&
    Number.isInteger(job.generation) && job.generation >= 1 &&
    Number.isInteger(job.attempts) && job.attempts >= 0 &&
    (job.delegationId === null || /^delegation-/.test(job.delegationId)) &&
    (job.dispatchSessionFingerprint === null || HASH.test(job.dispatchSessionFingerprint)) &&
    (job.executorFingerprint === null || HASH.test(job.executorFingerprint)) &&
    (job.reasonFingerprint === null || HASH.test(job.reasonFingerprint)) &&
    (job.retryAt === null || dataValida(job.retryAt)) &&
    (job.baselineRepositoryFingerprint === null || HASH.test(job.baselineRepositoryFingerprint)) &&
    (job.baselineCommitSha === null || GIT_SHA.test(job.baselineCommitSha)) &&
    (job.baselineBranchFingerprint === null || HASH.test(job.baselineBranchFingerprint)) &&
    (job.baselineStatusFingerprint === null || HASH.test(job.baselineStatusFingerprint)) &&
    (job.baselineCapturedAt === null || dataValida(job.baselineCapturedAt)) &&
    (job.artifactFingerprint === null || HASH.test(job.artifactFingerprint)) &&
    (job.implementationReceiptFingerprint === null || HASH.test(job.implementationReceiptFingerprint)) &&
    Number.isInteger(job.releaseAttempts) && job.releaseAttempts >= 0 &&
    (job.releaseRetryAt === null || dataValida(job.releaseRetryAt)) &&
    dataValida(job.createdAt) && dataValida(job.updatedAt)
  )
}

function validarStore(store, path) {
  if (
    store?.schemaVersion !== SCHEMA_VERSION ||
    store.store?.id !== 'omni-local-operational-improvement-automation' ||
    !dataValida(store.store?.createdAt) ||
    !dataValida(store.store?.updatedAt) ||
    !Array.isArray(store.jobs) ||
    !store.jobs.every(jobValido)
  ) throw new Error(`Automacao de melhorias fora do contrato v${SCHEMA_VERSION}: ${path}`)
}

// Delegação de job que ainda espera despacho não está viva: se a sessão que ia despachar morreu,
// só o lease de órfã (contratos/operacao/ciclo.json) a encerra, e o job volta para a fila numa
// nova geração. Contá-la como ativa segurou uma delegação em visible de 24/09 a 29/09/2026.
export function delegacoesAtivasDasMelhorias(store) {
  return (store?.jobs ?? [])
    .filter((job) => !['completed', 'dispatch-required', ...SEM_REABERTURA].includes(job.state))
    .map((job) => job.delegationId)
    .filter(Boolean)
}

export function caminhoDaAutomacaoMelhorias(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  return join(casa, 'runs', 'operational-improvement-automation.json')
}

// EN5.4 r5: no Windows um lock recem-liberado ainda segurado por outro handle (antivirus, exclusao
// pendente) devolve EPERM ou EACCES ao abrir com wx. E contencao, como EEXIST (falhas.mjs, r4).
const CONTENCAO_DA_TRAVA = new Set(['EEXIST', 'EPERM', 'EACCES'])

async function adquirirTrava(casa) {
  const path = join(casa, 'runs', 'operational-improvement-automation.lock')
  await mkdir(dirname(path), { recursive: true })
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const handle = await open(path, 'wx')
      return async () => {
        await handle.close()
        await unlink(path).catch(() => undefined)
      }
    } catch (error) {
      if (!CONTENCAO_DA_TRAVA.has(error?.code)) throw error
      const info = await stat(path).catch(() => null)
      if (info && Date.now() - info.mtimeMs > 120_000) await unlink(path).catch(() => undefined)
      await new Promise((resolveWait) => setTimeout(resolveWait, 25))
    }
  }
  throw Object.assign(new Error('Automacao de melhorias ocupada por outra escrita.'), {
    code: 'OMNI_MELHORIAS_TRAVA_OCUPADA'
  })
}

// Lê o store e diz se o disco ainda está numa versão legada (para a escrita migrar com backup).
async function lerComOrigem(casa) {
  const path = caminhoDaAutomacaoMelhorias(casa)
  let bruto
  try {
    bruto = await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { store: vazio(), bruto: null, legada: null }
    throw error
  }
  const store = JSON.parse(bruto)
  if (Number.isInteger(store?.schemaVersion) && store.schemaVersion > SCHEMA_VERSION) {
    throw new Error(`Automacao de melhorias v${store.schemaVersion} é mais nova que este plugin.`)
  }
  const legada = VERSOES_LEGADAS.has(store?.schemaVersion) ? store.schemaVersion : null
  if (legada !== null) store.schemaVersion = SCHEMA_VERSION
  return { store: normalizarEValidar(store, path), bruto, legada }
}

async function backupAntesDaMigracao(path, bruto, versao) {
  try {
    await writeFile(`${path}.v${versao}.backup`, bruto, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
}

async function ler(casa) {
  return (await lerComOrigem(casa)).store
}

function normalizarEValidar(store, path) {
  store.jobs = (store.jobs ?? []).map((job) => ({
    ...job,
    baselineRepositoryFingerprint: job.baselineRepositoryFingerprint ?? null,
    baselineCommitSha: job.baselineCommitSha ?? null,
    baselineBranchFingerprint: job.baselineBranchFingerprint ?? null,
    baselineStatusFingerprint: job.baselineStatusFingerprint ?? null,
    baselineCapturedAt: job.baselineCapturedAt ?? null,
    artifactFingerprint: job.artifactFingerprint ?? null,
    implementationReceiptFingerprint: job.implementationReceiptFingerprint ?? null,
    releaseAttempts: job.releaseAttempts ?? 0,
    releaseRetryAt: job.releaseRetryAt ?? null
  }))
  validarStore(store, path)
  return store
}

async function alterar(casa, mutate) {
  const policy = await contrato()
  const release = await adquirirTrava(casa)
  try {
    const { store, bruto, legada } = await lerComOrigem(casa)
    const path = caminhoDaAutomacaoMelhorias(casa)
    const antes = JSON.stringify(store)
    const result = await mutate(store, policy)
    // Ler não grava (V30, EN1.6): sem mudança de conteúdo, nada é regravado nem carimbado.
    // A exceção é o disco ainda em versão legada: a primeira escrita levanta a cerca (v2).
    if (JSON.stringify(store) === antes && legada === null) return result
    if (legada !== null) await backupAntesDaMigracao(path, bruto, legada)
    store.store.updatedAt = agora()
    validarStore(store, path)
    const temporary = `${path}.${process.pid}.${randomUUID()}.novo`
    await writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
    await rename(temporary, path)
    return result
  } finally {
    await release()
  }
}

// Leitura pura: a escrita atômica (rename) garante arquivo inteiro sem trava (V30, EN1.6).
export async function lerAutomacaoMelhorias(casa) {
  return ler(casa)
}

// Assinatura do store para o atalho do árbitro (PostToolUse). Só existe em estado QUIETO: nenhum job
// fora dos terminais sem reabertura com retryAt ou releaseRetryAt marcado (o único relógio da
// sincronização e do despacho). Leva o texto inteiro (ler não grava, V30), o contrato e o repositório
// canônico exatamente como o despacho o lê. null = caminho completo.
export async function assinaturaQuietaAutomacaoMelhorias(casa) {
  let texto = null
  try {
    texto = await readFile(caminhoDaAutomacaoMelhorias(casa), 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (texto !== null) {
    const store = JSON.parse(texto)
    if (!Array.isArray(store?.jobs)) return null
    if (store.jobs.some((job) => !SEM_REABERTURA.has(job.state) && (job.retryAt || job.releaseRetryAt))) return null
  }
  const [contratoAtual, repositorio] = await Promise.all([stat(CONTRACT_PATH), lerRepositorioCanonico(casa)])
  return {
    texto: texto === null ? null : hash(texto),
    contrato: [contratoAtual.mtimeMs, contratoAtual.size],
    repositorio: [repositorio.status, repositorio.sourceRepository]
  }
}

function tetoAtingido(job, policy) {
  return job.attempts + job.releaseAttempts >= policy.retry.maximumAttempts
}

function esgotar(job, fase) {
  job.state = TERMINAL_STATE
  job.terminalReason = TERMINAL_REASON
  job.reasonFingerprint = hash(`${TERMINAL_REASON}:${fase}`)
  job.retryAt = null
  job.releaseRetryAt = null
}

function proximoRetry(job, policy, timestamp) {
  const delay = Math.min(
    policy.retry.maximumSeconds,
    policy.retry.baseSeconds * (2 ** Math.min(3, Math.max(0, job.generation - 1)))
  )
  return new Date(Date.parse(timestamp) + delay * 1000).toISOString()
}

export async function sincronizarAutomacaoMelhorias(casa, { at } = {}) {
  const timestamp = agora(at)
  const cycle = await lerCicloOperacional(casa)
  const candidates = new Map((cycle.improvementCandidates ?? []).map((item) => [item.id, item]))
  const delegations = new Map((cycle.delegations ?? []).map((item) => [item.id, item]))
  return alterar(casa, (store, policy) => {
    for (const candidate of candidates.values()) {
      if (!['implementation-required', 'materialized-pending-release', 'installed-verified'].includes(candidate.status)) continue
      if (!store.jobs.some((item) => item.candidateId === candidate.id && item.state !== 'completed')) {
        store.jobs.push({
          id: `improvement-job-${randomUUID()}`,
          candidateId: candidate.id,
          candidateFingerprint: candidate.fingerprint,
          targetFingerprint: hash(candidate.artifact),
          state: candidate.status === 'implementation-required' ? 'queued' : 'awaiting-release',
          generation: 1,
          attempts: 0,
          delegationId: null,
          dispatchSessionFingerprint: null,
          executorFingerprint: null,
          reasonFingerprint: null,
          retryAt: null,
          baselineRepositoryFingerprint: null,
          baselineCommitSha: null,
          baselineBranchFingerprint: null,
          baselineStatusFingerprint: null,
          baselineCapturedAt: null,
          artifactFingerprint: null,
          implementationReceiptFingerprint: null,
          releaseAttempts: 0,
          releaseRetryAt: null,
          createdAt: timestamp,
          updatedAt: timestamp
        })
      }
    }

    for (const job of store.jobs) {
      const candidate = candidates.get(job.candidateId)
      if (!candidate) continue
      // Knowledge activation is independent of publishing executable artifacts.
      if (job.state === 'learned' && job.learningReceipt?.candidateFingerprint === candidate.fingerprint) continue
      // Terminal e B1 preparado não reabrem com a mesma entrada; só registram a conclusão observada.
      if (SEM_REABERTURA.has(job.state) && !['loaded-verified', 'superseded'].includes(candidate.status)) continue
      const antes = JSON.stringify(job)
      if (candidate.status === 'loaded-verified' || candidate.status === 'superseded') {
        job.state = 'completed'
        job.retryAt = null
        job.releaseRetryAt = null
        job.reasonFingerprint = null
      } else if (['materialized-pending-release', 'installed-verified'].includes(candidate.status)) {
        job.state = 'awaiting-release'
        job.retryAt = null
        job.artifactFingerprint = candidate.artifactRef?.contentFingerprint ??
          candidate.artifactRef?.semanticFingerprint ?? null
        job.implementationReceiptFingerprint = candidate.artifactRef?.implementationReceipt
          ? hash(JSON.stringify(candidate.artifactRef.implementationReceipt))
          : null
      } else if (candidate.status === 'implementation-required' &&
        ['baseline-captured', AWAITING_MATERIALIZATION_STATE].includes(job.state)) {
        // Job que esperava a materialização e cuja candidata passou a exigir implementação vai à
        // fila do despacho (que captura o próprio baseline); não fica esperando o que já andou.
        job.state = 'queued'
        job.retryAt = null
      } else if (candidate.status === 'implementation-required' && job.delegationId) {
        const delegation = delegations.get(job.delegationId)
        if (delegation?.state === 'running') job.state = 'running'
        if (delegation?.state === 'reported' && job.state !== 'reported-unverified') {
          job.state = 'reported-unverified'
          job.retryAt = proximoRetry(job, policy, timestamp)
          job.reasonFingerprint = hash('reported-without-verified-implementation-receipt')
        }
        if (['blocked', 'failed', 'cancelled'].includes(delegation?.state)) {
          if (job.retryAt === null) job.retryAt = proximoRetry(job, policy, timestamp)
          job.reasonFingerprint = hash(`delegation-${delegation.state}`)
        }
        if (
          job.retryAt &&
          Date.parse(job.retryAt) <= Date.parse(timestamp) &&
          ['reported-unverified', 'blocked', 'failed', 'cancelled'].includes(
            delegation?.state === 'reported' ? job.state : delegation?.state
          )
        ) {
          // Teto global (V30, EN1.6): acima dele o job vai a terminal com motivo, sem nova geração.
          if (tetoAtingido(job, policy)) {
            esgotar(job, 'dispatch')
          } else {
            job.state = 'queued'
            job.generation += 1
            job.delegationId = null
            job.dispatchSessionFingerprint = null
            job.executorFingerprint = null
            job.retryAt = null
          }
        }
      }
      if (JSON.stringify(job) !== antes) job.updatedAt = timestamp
    }
    return store
  })
}

// EN3.5: resultados da materialização isolada que deixam o job em preparado, esperando o dono:
// vazamento no checkout (a materialização isolada se desliga), chave desligada e entidade ambígua.
// EN5.10c: a decisão do dono que chega com o job já na série (inclusive com o efeito em voo, desfeito)
// também tira o job da fila serial, sem nova tentativa: quem decidiu foi o dono.
const MATERIALIZACAO_AGUARDA_DONO = new Set([
  'isolated-tree-leaked',
  'isolated-materialization-disabled',
  'ambiguous-entity',
  'owner-decision'
])
// Preparado que a chave do isolamento explica: com a chave religada pelo dono, a causa deixou de
// valer e o job retoma a materialização. Entidade ambígua não retoma sozinha: espera o dono (V2).
const PREPARADO_RETOMAVEL = new Set(['isolated-tree-leaked', 'isolated-materialization-disabled']
  .map((motivo) => hash(`${PREPARED_STATE}:${motivo}`)))
// Resultados em que a materialização andou: o artefato foi para o ramo isolado (MPR) ou a candidata
// passou a exigir implementação (despacho). Qualquer outro resultado deixa o job esperando de novo.
const MATERIALIZACAO_ANDOU = new Set(['materialized-pending-release', 'implementation-required'])

function proximaEspera(policy, tentativas, timestamp) {
  const delay = Math.min(
    policy.retry.maximumSeconds,
    policy.retry.baseSeconds * (2 ** Math.min(3, Math.max(0, tentativas - 1)))
  )
  return new Date(Date.parse(timestamp) + delay * 1000).toISOString()
}

export async function materializarMelhoriaComBaselineConfigurada(casa, candidateId, {
  at,
  captureBaseline = capturarBaselineReleaseOperacional,
  materialize = materializarMelhoriaIsolada,
  aoEfetuar
} = {}) {
  const timestamp = agora(at)
  const cycle = await lerCicloOperacional(casa)
  const candidate = cycle.improvementCandidates.find((item) =>
    item.id === candidateId && item.status === 'ready'
  )
  if (!candidate) return { result: 'not-ready', candidateId }
  // V3 (EN3.8): a lição (09) é gravada e o artefato (10) segue para a materialização; uma não
  // consome a outra. O recibo da lição vai junto em toda resposta daqui em diante.
  const learned = await ativarAprendizadosOperacionais(casa, { candidateId, at: timestamp })
  const lesson = learned.memoryIds.length ? { memoryIds: learned.memoryIds } : null
  const responder = (resposta) => (lesson ? { ...resposta, lesson } : resposta)
  // EN5.10 (V8): o portão do dono vem antes do baseline e do job: candidata vetada (inclusive só no
  // ledger) não prende a fila serial nem dispara captura. A lição acima é fluxo próprio (EN5.11).
  const bloqueio = await portaoDecisaoDoDono(casa, candidate)
  if (bloqueio) return responder(bloqueio)
  // Árvore isolada que vazou desliga a materialização até o dono corrigir: nada é capturado.
  if (materialize === materializarMelhoriaIsolada) {
    const chave = await lerChaveIsolamento(casa)
    if (chave.state !== 'enabled') {
      return responder({ result: 'isolated-materialization-disabled', candidateId, reason: chave.reason })
    }
  }
  const automation = await lerAutomacaoMelhorias(casa)
  // Terminal e preparado não reabrem com a mesma entrada (SEM_REABERTURA): nada é capturado de novo.
  const existente = automation.jobs.find((item) => item.candidateId === candidateId && item.state !== 'completed')
  if (existente && SEM_REABERTURA.has(existente.state) && !PREPARADO_RETOMAVEL.has(existente.reasonFingerprint)) {
    return responder({ result: existente.state, candidateId, jobFingerprint: hash(existente.id) })
  }
  // Passivo (EN5.14 grava o destino dele): job legado em learned não é reaberto nem regravado aqui.
  if (existente?.state === LEGACY_LEARNED_STATE) {
    return responder({ result: 'legacy-learned', candidateId, jobFingerprint: hash(existente.id) })
  }
  if (existente?.state === AWAITING_MATERIALIZATION_STATE && existente.retryAt &&
    Date.parse(existente.retryAt) > Date.parse(timestamp)) {
    return responder({ result: 'materialization-retry-scheduled', candidateId, retryAt: existente.retryAt, jobFingerprint: hash(existente.id) })
  }
  const pipelineOwner = automation.jobs
    .filter((item) => item.candidateId !== candidateId && SERIAL_PIPELINE_STATES.has(item.state))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))[0]
  if (pipelineOwner) {
    return responder({
      result: 'pipeline-busy',
      candidateId,
      ownerJobFingerprint: hash(pipelineOwner.id)
    })
  }
  const configuration = await lerRepositorioCanonico(casa)
  if (configuration.status !== 'configured') return responder({ result: 'unconfigured', candidateId })
  const captured = await captureBaseline({
    casa,
    sourceRepository: configuration.sourceRepository,
    at: timestamp
  })
  if (captured.result !== 'captured') return responder({ ...captured, candidateId })
  const preso = await alterar(casa, (store) => {
    let job = store.jobs.find((item) => item.candidateId === candidateId && item.state !== 'completed')
    if (job && SEM_REABERTURA.has(job.state)) {
      // Corrida com outra escrita: só o preparado retomável reabre, e volta ao início da série.
      if (!PREPARADO_RETOMAVEL.has(job.reasonFingerprint)) return { job, bloqueado: true }
      job.state = 'baseline-captured'
      job.retryAt = null
      job.releaseRetryAt = null
    }
    if (job?.state === LEGACY_LEARNED_STATE) return { job, bloqueado: true }
    if (job?.state === AWAITING_MATERIALIZATION_STATE) {
      // A lição já gravada fica no job (learningReceipt); o artefato entra na série a partir daqui.
      job.state = 'baseline-captured'
      job.retryAt = null
    }
    if (!job) {
      job = novoJob(candidate, 'baseline-captured', timestamp)
      store.jobs.push(job)
    }
    if (job.candidateFingerprint !== candidate.fingerprint) {
      throw new Error('Baseline pertence a outra geracao da candidata operacional.')
    }
    job.baselineRepositoryFingerprint = captured.baseline.repositoryFingerprint
    job.baselineCommitSha = captured.baseline.commitSha
    job.baselineBranchFingerprint = captured.baseline.branchFingerprint
    job.baselineStatusFingerprint = captured.baseline.statusFingerprint
    job.baselineCapturedAt = captured.baseline.capturedAt
    job.reasonFingerprint = null
    job.updatedAt = timestamp
    return { job, bloqueado: false }
  })
  if (preso.bloqueado) {
    const resultado = preso.job.state === LEGACY_LEARNED_STATE ? 'legacy-learned' : preso.job.state
    return responder({ result: resultado, candidateId, jobFingerprint: hash(preso.job.id) })
  }
  let result
  try {
    result = await materialize(casa, candidateId, {
      baseline: captured.baseline,
      at: timestamp,
      ...(aoEfetuar ? { aoEfetuar } : {})
    })
  } catch (error) {
    result = {
      result: 'materialization-failed',
      candidateId,
      errorFingerprint: hash(`${error?.name ?? 'Error'}:${error?.code ?? 'unknown'}`)
    }
  }
  if (MATERIALIZACAO_AGUARDA_DONO.has(result?.result)) {
    // Não fica em baseline-captured (estado serial): o job sai da fila em preparado, com motivo.
    await alterar(casa, (store) => {
      const job = store.jobs.find((item) => item.candidateId === candidateId && item.state === 'baseline-captured')
      if (!job) return null
      job.state = PREPARED_STATE
      job.reasonFingerprint = hash(`${PREPARED_STATE}:${result.result}${result.effect ? `:${result.effect}` : ''}`)
      job.retryAt = null
      job.releaseRetryAt = null
      job.updatedAt = timestamp
      return job
    })
  } else if (!MATERIALIZACAO_ANDOU.has(result?.result)) {
    // V4 (EN3.8): materialização que não anda (exceção ou recusa) não segura a fila serial em
    // baseline-captured. O job volta a esperar a materialização com espera crescente; no teto
    // global vai a terminal com motivo. Nenhuma exceção sai daqui sem tratamento.
    await alterar(casa, (store, policy) => {
      const job = store.jobs.find((item) => item.candidateId === candidateId && item.state === 'baseline-captured')
      if (!job) return null
      job.attempts += 1
      if (tetoAtingido(job, policy)) {
        esgotar(job, 'materialization')
      } else {
        job.state = AWAITING_MATERIALIZATION_STATE
        job.reasonFingerprint = HASH.test(result?.errorFingerprint ?? '')
          ? result.errorFingerprint
          : hash(`materialization:${result?.result ?? 'sem-resultado'}`)
        job.retryAt = proximaEspera(policy, job.attempts, timestamp)
      }
      job.updatedAt = timestamp
      return job
    })
  }
  await sincronizarAutomacaoMelhorias(casa, { at: timestamp })
  return responder(result)
}

function novoJob(candidate, state, timestamp) {
  return {
    id: `improvement-job-${randomUUID()}`,
    candidateId: candidate.id,
    candidateFingerprint: candidate.fingerprint,
    targetFingerprint: hash(candidate.destination),
    state,
    generation: 1,
    attempts: 0,
    delegationId: null,
    dispatchSessionFingerprint: null,
    executorFingerprint: null,
    reasonFingerprint: null,
    retryAt: null,
    baselineRepositoryFingerprint: null,
    baselineCommitSha: null,
    baselineBranchFingerprint: null,
    baselineStatusFingerprint: null,
    baselineCapturedAt: null,
    artifactFingerprint: null,
    implementationReceiptFingerprint: null,
    releaseAttempts: 0,
    releaseRetryAt: null,
    createdAt: timestamp,
    updatedAt: timestamp
  }
}

/**
 * EN5.11 (09·A2) · Recibo vetável da lição (recibo-com-veto): um por memória, com a reversão memory-unconfirm,
 * que marca a lição obsoleta, e o veto passa a segurar (registrarAprendizado). Só a lição da régua (com origem
 * declarada) ganha recibo; a memória do dono e a lição legada não.
 * EN5.11 r2 · Recibo ANTES do efeito: a lição nova nasce pendente (fora da recuperação) e só é confirmada depois
 * que o recibo ativo existe no ledger. O ledger é lido uma vez por ativação (sem trava, só se houver lição da
 * régua); o recibo que falta é gravado com `unico`, conferido sob a trava, e dois fluxos concorrentes ficam com
 * o mesmo. Falha do ledger (ou da confirmação) vai às degradações e a lição fica pendente, indisponível, até a
 * próxima ativação conseguir o recibo. Recibo vetado ou revertido nunca confirma a lição. Uma falha do ledger
 * vale para o resto da ativação: as lições seguintes ficam pendentes sem nova espera da trava (o hook tem 10 s).
 * Devolve true quando a lição pode ser tratada como aprendida.
 */
async function reciboAntesDaLicao(casa, candidate, receipt, ledger, aoAtivar) {
  if (!receipt?.origin) return !receipt?.pending
  if (ledger.indisponivel) return false
  let recibo
  try {
    ledger.snapshot ??= (await lerRecibos(casa)).receipts
    recibo = ledger.snapshot.find((item) => item.kind === 'memory-confirm' &&
      item.revert?.strategy === 'memory-unconfirm' && item.revert?.ref === receipt.memoryId)
    if (!recibo) {
      recibo = await registrarRecibo(casa, {
        kind: 'memory-confirm',
        summary: `Aprendi sozinho uma lição operacional: "${String(candidate.statement ?? '').slice(0, 180)}"`,
        reason: `Candidata ${candidate.id} com ${candidate.occurrences} ocorrências, origem ${receipt.origin}; ` +
          `vale até ${receipt.expiresAt ?? 'sem data'}. O veto tira a lição de uso e ela não volta sozinha.`,
        subjectId: receipt.memoryId,
        revert: { strategy: 'memory-unconfirm', ref: receipt.memoryId }
      }, { unico: true })
      ledger.snapshot.push(recibo)
    }
  } catch (erro) {
    ledger.indisponivel = true
    registrarDegradacao(casa, 'aprendizado.recibo-licao', erro)
    return false
  }
  if (recibo.status !== 'active') return false
  if (!receipt.pending) return true
  // O veto do recibo que chega entre o recibo e a confirmação (veto e reversão memory-unconfirm) tira a lição
  // pendente; a confirmação não acha o que confirmar e a lição não é anunciada.
  if (aoAtivar) await aoAtivar({ stage: 'after-receipt', candidate, receipt, recibo })
  try {
    const confirmacao = await confirmarAprendizadoComRecibo(casa, receipt.memoryId, recibo.id)
    return ['confirmed', 'already-confirmed'].includes(confirmacao.result)
  } catch (erro) {
    registrarDegradacao(casa, 'aprendizado.recibo-licao', erro)
    return false
  }
}

/** Persist useful knowledge now, without a Git release or another owner approval.
 * Never call a learned procedure a loaded code fix. Existing artifacts/audits stay intact.
 * V3 (EN3.8): virar lição (09) não tira o artefato da fila do 10. O recibo da lição é anexado ao
 * job sem trocar o estado dele; candidata pronta sem job ganha um job esperando a materialização.
 * O registro canônico (EN3.3) guarda a lição separada do artefato.
 * EN5.11: a lição segue a mesma decisão do dono do portão do artefato (registro e ledger), relida fresca por
 * candidata imediatamente antes e depois do efeito (a lição na memória) e de novo depois do job e do registro
 * da lição. Candidata vetada não liga lição; a lição que ela já tinha, ou que gravou com o veto em voo, sai de
 * uso pela referência exata da lição (só a gravada pelo runtime), e o job criado para ela é retirado. Sem
 * conseguir ler a decisão, nada mais é ligado e a lição em voo sai. Falha da retirada nunca é engolida: vai às
 * degradações da casa e a ativação lança no fim, sem anunciar a lição como aprendida (as outras candidatas
 * seguem). Janela residual: o veto que chega depois da última releitura é retirado na próxima ativação (a cada
 * prompt), pela mesma referência.
 */
export async function ativarAprendizadosOperacionais(casa, {
  candidateId,
  at,
  aoAtivar,
  retirarLicao = retirarAprendizadoAtribuido,
  validadeLicaoMs = VALIDADE_DA_LICAO_MS
} = {}) {
  // Ler não grava (EN3.2): as candidatas só são lidas aqui, a cada UserPromptSubmit. A trava do ciclo fica
  // para quem grava; um gravador ocupado não soma espera ao turno (limite de 10 s do host).
  const { store: cycle } = await lerCicloOperacionalSemGravar(casa)
  const timestamp = agora(at)
  const receipts = []
  const falhasDeRetirada = []
  const jaDecididas = []
  let naoVerificada = false
  const SEM_LEITURA = Symbol('owner-decision-unreadable')
  const decisaoFresca = (candidate) => decisaoDoDonoDaCandidata(casa, candidate).catch(() => SEM_LEITURA)
  const retirar = async (candidatas, reason) => {
    if (!candidatas.length) return
    try {
      await retirarLicao(casa, { references: candidatas.map(referenciaDaLicao), reason })
    } catch (erro) {
      registrarDegradacao(casa, 'aprendizado.retirada-licao-vetada', erro)
      falhasDeRetirada.push(...candidatas.map((candidate) => candidate.id))
    }
  }
  // A fotografia (uma leitura do registro por ativação, só se houver candidata) filtra; a releitura fresca,
  // imediatamente antes do efeito, fica para as candidatas que de fato gravam lição (custo do hook por prompt).
  let fotografia = null
  const ledger = { snapshot: null, indisponivel: false }
  for (const candidate of cycle.improvementCandidates) {
    if (candidateId && candidate.id !== candidateId) continue
    let antes
    try {
      fotografia ??= await leitorDecisoesDoDono(casa)
      antes = await fotografia(candidate)
    } catch {
      antes = SEM_LEITURA
    }
    if (!antes && enunciadoDaLicao(candidate)) antes = await decisaoFresca(candidate)
    if (antes === SEM_LEITURA) {
      naoVerificada = true
      break
    }
    if (antes) {
      jaDecididas.push(candidate)
      continue
    }
    if (aoAtivar) await aoAtivar({ stage: 'before-effect', candidate })
    const receipt = await aprenderMelhoria(casa, candidate, { validadeMs: validadeLicaoMs })
    if (!receipt) continue
    // EN5.11 r2: recibo antes do efeito. Sem o recibo, a lição fica pendente (fora da recuperação) e não é
    // anunciada; a próxima ativação tenta de novo.
    if (!await reciboAntesDaLicao(casa, candidate, receipt, ledger, aoAtivar)) continue
    if (aoAtivar) await aoAtivar({ stage: 'after-effect', candidate, receipt })
    // Rechecagem compensatória: o veto (ou a decisão ilegível) que chegou com o efeito em voo tira a lição.
    const depois = await decisaoFresca(candidate)
    if (depois) {
      await retirar([candidate], depois === SEM_LEITURA ? 'owner-decision-unverified' : 'owner-decision-during-effect')
      if (depois === SEM_LEITURA) {
        naoVerificada = true
        break
      }
      continue
    }
    receipts.push({ candidate, receipt })
  }
  await retirar(jaDecididas, 'owner-decision-of-entity')
  let vetadasNoFim = []
  if (receipts.length) {
    // Só a transição grava (V30, EN1.6): job com o mesmo recibo não é regravado a cada prompt. Job
    // existente nunca muda de estado aqui; MPR e instalada sem job ganham o job pela sincronização.
    const mesmoRecibo = (job, receipt) => job?.learningReceipt?.memoryId === receipt.memoryId &&
      job.learningReceipt?.candidateFingerprint === receipt.candidateFingerprint
    const precisaGravar = (job, candidate, receipt) => job ? !mesmoRecibo(job, receipt) : candidate.status === 'ready'
    const jobVivo = (jobs, candidate) => jobs.find((item) => item.candidateId === candidate.id && item.state !== 'completed')
    // O que esta ativação mudou em cada job, para desfazer só o próprio se o dono vetar depois.
    const proprios = new Map()
    const atual = await ler(casa)
    const transicoes = receipts.filter(({ candidate, receipt }) => precisaGravar(jobVivo(atual.jobs, candidate), candidate, receipt))
    if (transicoes.length) await alterar(casa, (store) => {
      for (const { candidate, receipt } of transicoes) {
        let job = jobVivo(store.jobs, candidate)
        if (!precisaGravar(job, candidate, receipt)) continue
        const criado = !job
        if (criado) {
          job = novoJob(candidate, AWAITING_MATERIALIZATION_STATE, timestamp)
          store.jobs.push(job)
        }
        proprios.set(candidate.id, { jobId: job.id, criado, reciboAnterior: job.learningReceipt ?? null })
        job.learningReceipt = {
          memoryId: receipt.memoryId,
          candidateFingerprint: receipt.candidateFingerprint,
          recordedAt: timestamp
        }
        job.updatedAt = timestamp
      }
    })
    await registrarLicoesDasEntidades(casa, receipts, { at: timestamp })
    if (aoAtivar) await aoAtivar({ stage: 'after-record' })
    // Releitura depois do job e do registro: o veto que chegou nesse meio tira a lição e o job próprio.
    for (const item of receipts) {
      if (await decisaoFresca(item.candidate)) vetadasNoFim.push(item)
    }
    if (vetadasNoFim.length) {
      await retirar(vetadasNoFim.map((item) => item.candidate), 'owner-decision-during-effect')
      const comJob = vetadasNoFim.filter(({ candidate }) => proprios.has(candidate.id))
      if (comJob.length) await alterar(casa, (store) => {
        for (const { candidate, receipt } of comJob) {
          const { jobId, criado, reciboAnterior } = proprios.get(candidate.id)
          const job = store.jobs.find((item) => item.id === jobId)
          // Job que outro já mudou depois daqui (outro recibo) não é deste efeito: fica como está.
          if (!job || job.learningReceipt?.memoryId !== receipt.memoryId) continue
          if (criado && job.state === AWAITING_MATERIALIZATION_STATE) {
            store.jobs = store.jobs.filter((item) => item.id !== jobId)
            continue
          }
          if (reciboAnterior) job.learningReceipt = reciboAnterior
          else delete job.learningReceipt
          job.updatedAt = timestamp
        }
      })
    }
  }
  if (falhasDeRetirada.length) {
    const erro = new Error(`A retirada da lição vetada falhou (${[...new Set(falhasDeRetirada)].join(', ')}): ` +
      'a lição não é tratada como aprendida e a próxima ativação tenta de novo.')
    erro.code = 'lesson-retirement-failed'
    throw erro
  }
  const memoryIds = receipts.filter((item) => !vetadasNoFim.includes(item)).map((item) => item.receipt.memoryId)
  if (naoVerificada) return { result: 'owner-decision-unverified', memoryIds }
  if (!memoryIds.length) return { result: 'idle', memoryIds: [] }
  return { result: 'learned', memoryIds }
}

function promptExecucao(candidate, marker) {
  return [
    `Implemente a autocorrecao operacional ${candidate.id} no repositorio canonico configurado do Omni.`,
    `Objetivo aprendido: ${candidate.statement}`,
    'Inclusive em propostas antigas: sucesso funcional nao certifica latencia. Preserve as medicoes; valide SLO separadamente antes de prometer prazo ou estabilidade de rede.',
    `Alvo inicial: ${candidate.artifact}. Localize o menor arquivo correto dentro desse limite.`,
    'Antes de alterar, registre checkpoint recuperavel. Nao expanda objetivo, privilegio, segredo, custo ou alvo.',
    'Implemente a menor mudanca reversivel, rode teste focal, suite completa e leia novamente o artefato alterado.',
    'Nao publique nem instale nesta delegacao; a release autonoma so assume depois do recibo auditado.',
    `Na ultima linha, devolva ${marker} {"candidateId":"${candidate.id}","artifact":"caminho/portatil/do/arquivo"}`
  ].join('\n')
}

// AU-03: com a política do efeito ligada, a porta nega imediatamente antes do efeito (code estável) e a
// delegação segue preparada, sem efeito. O erro não sobe ao hook: vira adiamento registrado no job, como o
// do baseline recusado (motivo e retryAt; sem rodar git status a cada hook até lá). O job segue `queued`
// e a próxima tentativa, depois do retryAt, consulta de novo.
async function adiarNegadaNoEfeito(casa, job, error, policy, at) {
  const motivo = error.autoridade?.antesDoEfeito?.motivo ?? 'sem-consulta-legivel'
  const adiado = await alterar(casa, (latest) => {
    const current = latest.jobs.find((item) => item.id === job.id)
    if (current && current.state === 'queued' && current.generation === job.generation) {
      current.reasonFingerprint = hash(`${ADIAMENTO_NEGADA_NO_EFEITO}:${motivo}`)
      current.retryAt = new Date(Date.parse(agora(at)) + policy.retry.baseSeconds * 1000).toISOString()
      current.updatedAt = agora(at)
    }
    return current
  })
  return {
    result: 'deferred',
    reason: ADIAMENTO_NEGADA_NO_EFEITO,
    job: adiado ?? null,
    request: null,
    prompt: null,
    delegationId: error.delegationId ?? null,
    authority: error.autoridade ?? null
  }
}

export async function prepararDespachoAutomaticoMelhoria(casa, {
  sessionId = 'session-unknown'
} = {}, { at } = {}) {
  const policy = await contrato()
  await sincronizarAutomacaoMelhorias(casa, { at })
  const configuration = await lerRepositorioCanonico(casa)
  if (configuration.status !== 'configured') return { result: 'source-repository-unconfigured', job: null }
  const store = await lerAutomacaoMelhorias(casa)
  const pipeline = store.jobs
    .filter((item) => SERIAL_PIPELINE_STATES.has(item.state))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
  const job = pipeline[0]
  if (!job) return { result: 'idle', job: null }
  if (job.state !== 'queued') return { result: 'pipeline-busy', job: null }
  // Baseline recusado espera o retryAt sem rodar git status nem regravar o job a cada hook (V30).
  // Toda via que devolve o job à fila zera o retryAt; o despacho também.
  if (job.retryAt !== null && Date.parse(job.retryAt) > Date.parse(agora(at))) {
    return { result: 'baseline-waiting', job: null, retryAt: job.retryAt }
  }
  const cycle = await lerCicloOperacional(casa)
  // X11 (revisão do #43): cancelamento sem leitura de volta ainda ocupa a vaga de execução, como no
  // despacho de falhas. Antes do baseline, que já grava no store do job.
  const semLeituraDeVolta = cancelamentosSemLeituraDeVolta(cycle)
  if (semLeituraDeVolta.length > 0) {
    return {
      result: 'pipeline-busy',
      reason: 'cancellation-without-readback',
      blockingDelegations: semLeituraDeVolta.map((item) => item.id),
      job: null
    }
  }
  const candidate = cycle.improvementCandidates.find((item) =>
    item.id === job.candidateId && item.status === 'implementation-required'
  )
  if (!candidate) return { result: 'stale', job: null }
  const captured = await capturarBaselineReleaseOperacional({
    casa,
    sourceRepository: configuration.sourceRepository,
    at
  })
  if (captured.result !== 'captured') {
    await alterar(casa, (latest) => {
      const current = latest.jobs.find((item) => item.id === job.id)
      if (current) {
        current.reasonFingerprint = hash(`baseline:${captured.result}:${captured.statusFingerprint ?? 'none'}`)
        current.retryAt = new Date(Date.parse(agora(at)) + policy.retry.baseSeconds * 1000).toISOString()
        current.updatedAt = agora(at)
      }
      return current
    })
    return { result: captured.result, job: null }
  }
  await alterar(casa, (latest) => {
    const current = latest.jobs.find((item) => item.id === job.id)
    if (!current || current.state !== 'queued') throw new Error('Trabalho mudou durante a captura do baseline.')
    current.baselineRepositoryFingerprint = captured.baseline.repositoryFingerprint
    current.baselineCommitSha = captured.baseline.commitSha
    current.baselineBranchFingerprint = captured.baseline.branchFingerprint
    current.baselineStatusFingerprint = captured.baseline.statusFingerprint
    current.baselineCapturedAt = captured.baseline.capturedAt
    current.updatedAt = agora(at)
    return current
  })
  const prompt = promptExecucao(candidate, policy.execution.implementationReceiptMarker)
  const dispatch = await criarSolicitacaoDelegacao(casa, {
    sessionId,
    idempotencyKey: `operational-improvement:${candidate.id}:${job.generation}`,
    destinationCapability: policy.execution.destinationCapability,
    authorityMode: policy.execution.authorityMode,
    brief: {
      objective: `Implementar autocorrecao operacional ${candidate.id}`,
      scope: [`candidate:${candidate.id}`, `target-fingerprint:${job.targetFingerprint}`],
      constraints: [
        'somente repositorio canonico configurado do Omni',
        'mudanca reversivel sem segredos privilegios custos ou expansao de objetivo',
        'publicacao e instalacao ficam para o ciclo de release'
      ],
      successCriteria: [
        'mutacao auditada no menor artefato correto',
        'readback posterior do mesmo artefato',
        'testes focais e suite completa verdes',
        'recibo estruturado com caminho portatil'
      ]
    },
    effectClasses: ['read', 'execute', 'write'],
    risk: {
      reversibility: 'reversible',
      reach: 'single-scoped-target',
      data: 'project',
      mode: 'proceed'
    }
  }, { at }).catch((error) => {
    if (error?.code !== ERRO_DELEGACAO_NEGADA_NO_EFEITO) throw error
    return { negadaNoEfeito: error }
  })
  if (dispatch.negadaNoEfeito) return adiarNegadaNoEfeito(casa, job, dispatch.negadaNoEfeito, policy, at)
  const lease = await renovarLeaseDelegacaoPendente(casa, dispatch.request.delegationId, { at })
  if (
    lease.result === 'not-found' ||
    TERMINAL_OR_COMPLETED_DELEGATION_STATES.has(lease.delegation?.state)
  ) {
    const retry = await alterar(casa, (latest) => {
      const current = latest.jobs.find((item) => item.id === job.id)
      if (!current || current.state !== 'queued' || current.generation !== job.generation) {
        throw new Error('Trabalho mudou antes do reagendamento de uma delegacao terminal.')
      }
      current.generation += 1
      current.delegationId = null
      current.dispatchSessionFingerprint = null
      current.executorFingerprint = null
      current.reasonFingerprint = hash(
        `delegation-before-binding:${lease.delegation?.state ?? lease.result}`
      )
      current.retryAt = null
      current.updatedAt = agora(at)
      return current
    })
    return {
      result: 'delegation-retry-scheduled',
      job: retry,
      request: null,
      prompt: null,
      rejectedDelegationId: dispatch.request.delegationId
    }
  }
  const updated = await alterar(casa, (latest) => {
    const current = latest.jobs.find((item) => item.id === job.id)
    if (!current || current.state !== 'queued' || current.generation !== job.generation) {
      throw new Error('Trabalho de melhoria mudou antes do despacho.')
    }
    current.state = 'dispatch-required'
    current.delegationId = dispatch.request.delegationId
    current.dispatchSessionFingerprint = hash(sessionId)
    current.reasonFingerprint = null
    current.retryAt = null
    current.updatedAt = agora(at)
    return current
  })
  return { result: 'dispatch-required', job: updated, request: dispatch.request, prompt }
}

export async function localizarDespachoAtivoAutomacaoMelhoria(casa, { sessionId } = {}) {
  await sincronizarAutomacaoMelhorias(casa)
  const store = await lerAutomacaoMelhorias(casa)
  const sessionFingerprint = hash(sessionId ?? 'session-unknown')
  const jobs = store.jobs.filter((item) =>
    item.state === 'dispatch-required' && item.dispatchSessionFingerprint === sessionFingerprint
  )
  return jobs.length === 1 ? { result: 'found', job: jobs[0] } : { result: jobs.length ? 'ambiguous' : 'idle', job: null }
}

export async function adiarDespachoAutomaticoMelhoria(casa, {
  sessionId,
  reason = 'arbitragem priorizou outra automacao ja pronta'
} = {}, { at } = {}) {
  const active = await localizarDespachoAtivoAutomacaoMelhoria(casa, { sessionId })
  if (!active.job) return { result: active.result, job: null }
  const cycle = await lerCicloOperacional(casa)
  const delegation = cycle.delegations.find((item) => item.id === active.job.delegationId)
  if (!delegation || !['prepared', 'visible'].includes(delegation.state)) {
    return { result: 'already-started-or-advanced', job: active.job }
  }
  await atualizarDelegacao(casa, delegation.id, 'cancelled', {
    reason,
    evidence: `arbiter-deferred:${active.job.id}:${delegation.id}`
  }, { at })
  const deferred = await alterar(casa, (store) => {
    const current = store.jobs.find((item) => item.id === active.job.id)
    if (!current || current.state !== 'dispatch-required' || current.delegationId !== delegation.id) {
      return null
    }
    current.state = 'queued'
    current.generation += 1
    current.delegationId = null
    current.dispatchSessionFingerprint = null
    current.executorFingerprint = null
    current.reasonFingerprint = hash(reason)
    current.retryAt = null
    current.updatedAt = agora(at)
    return current
  })
  return deferred ? { result: 'deferred', job: deferred, delegationId: delegation.id } : {
    result: 'state-changed',
    job: null,
    delegationId: delegation.id
  }
}

export async function confirmarInicioAutomacaoMelhoria(casa, {
  sessionId,
  delegationId,
  executorId
} = {}, { at } = {}) {
  if (!delegationId || !executorId) return { result: 'ignored', job: null }
  return alterar(casa, (store) => {
    const job = store.jobs.find((item) =>
      item.delegationId === delegationId &&
      item.dispatchSessionFingerprint === hash(sessionId ?? 'session-unknown')
    )
    if (!job) return { result: 'ignored', job: null }
    const executorFingerprint = hash(executorId)
    if (job.executorFingerprint && job.executorFingerprint !== executorFingerprint) {
      throw new Error('Trabalho de melhoria ja esta vinculado a outro executor.')
    }
    if (job.state === 'running') return { result: 'duplicate', job }
    if (job.state !== 'dispatch-required') return { result: 'ignored', job }
    job.state = 'running'
    job.executorFingerprint = executorFingerprint
    job.attempts += 1
    job.updatedAt = agora(at)
    return { result: 'running', job }
  })
}

function reciboDaMensagem(value, marker) {
  const text = typeof value === 'string' ? value : ''
  const match = new RegExp(`${marker}\\s+(\\{[^\\r\\n]{1,1000}\\})`).exec(text)
  if (!match) return null
  try {
    const receipt = JSON.parse(match[1])
    const artifact = String(receipt?.artifact ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
    if (
      typeof receipt?.candidateId !== 'string' ||
      !PORTABLE_ARTIFACT.test(artifact) ||
      artifact.split('/').includes('..')
    ) return null
    return { candidateId: receipt.candidateId, artifact }
  } catch {
    return null
  }
}

export async function registrarRelatoAutomacaoMelhoria(casa, {
  delegationId,
  lastAssistantMessage
} = {}, { at } = {}) {
  const policy = await contrato()
  const store = await lerAutomacaoMelhorias(casa)
  const job = store.jobs.find((item) => item.delegationId === delegationId)
  if (!job) return { result: 'ignored', job: null }
  const receipt = reciboDaMensagem(lastAssistantMessage, policy.execution.implementationReceiptMarker)
  if (!receipt || receipt.candidateId !== job.candidateId) {
    const deferred = await alterar(casa, (latest, currentPolicy) => {
      const current = latest.jobs.find((item) => item.id === job.id)
      current.state = 'reported-unverified'
      current.reasonFingerprint = hash('missing-or-invalid-implementation-receipt')
      current.retryAt = proximoRetry(current, currentPolicy, agora(at))
      current.updatedAt = agora(at)
      return current
    })
    return { result: 'receipt-required', job: deferred }
  }
  try {
    const configuration = await lerRepositorioCanonico(casa)
    if (configuration.status !== 'configured') throw new Error('Repositorio canonico nao configurado.')
    const implementation = await registrarImplementacaoOperacional(
      casa,
      job.candidateId,
      configuration.sourceRepository,
      receipt.artifact,
      { now: at }
    )
    const auditReceipt = implementation.artifactRef?.implementationReceipt
    const requiredAt = [...(implementation.candidate?.transitionHistory ?? [])]
      .reverse()
      .find((item) => item.to === 'implementation-required')?.recordedAt
    await verificarEFecharDelegacaoImplementacao(casa, delegationId, {
      implementationReceipt: auditReceipt,
      targetFingerprints: auditReceipt?.targetFingerprint ? [auditReceipt.targetFingerprint] : [],
      notBefore: requiredAt
    }, { at })
    await sincronizarAutomacaoMelhorias(casa, { at })
    const latest = await lerAutomacaoMelhorias(casa)
    return {
      result: implementation.result,
      job: latest.jobs.find((item) => item.id === job.id),
      candidateId: job.candidateId
    }
  } catch (error) {
    const deferred = await alterar(casa, (latest, currentPolicy) => {
      const current = latest.jobs.find((item) => item.id === job.id)
      current.state = 'reported-unverified'
      current.reasonFingerprint = hash(`${error?.name ?? 'Error'}:${error?.code ?? 'unverified'}`)
      current.retryAt = proximoRetry(current, currentPolicy, agora(at))
      current.updatedAt = agora(at)
      return current
    })
    return { result: 'implementation-unverified', job: deferred }
  }
}

function baselineDoJob(job) {
  if (
    !HASH.test(job?.baselineRepositoryFingerprint ?? '') ||
    !GIT_SHA.test(job?.baselineCommitSha ?? '') ||
    !HASH.test(job?.baselineBranchFingerprint ?? '') ||
    !HASH.test(job?.baselineStatusFingerprint ?? '') ||
    !dataValida(job?.baselineCapturedAt)
  ) return null
  return {
    contract: BASELINE_CONTRACT,
    repositoryFingerprint: job.baselineRepositoryFingerprint,
    commitSha: job.baselineCommitSha,
    branchFingerprint: job.baselineBranchFingerprint,
    statusFingerprint: job.baselineStatusFingerprint,
    capturedAt: job.baselineCapturedAt
  }
}

function proximoRetryRelease(job, policy, timestamp) {
  const delay = Math.min(
    policy.retry.maximumSeconds,
    policy.retry.baseSeconds * (2 ** Math.min(3, Math.max(0, job.releaseAttempts - 1)))
  )
  return new Date(Date.parse(timestamp) + delay * 1000).toISOString()
}

async function tentarReadbackDaReleaseCarregada({ casa, candidateId, pluginRoot = RAIZ_CARREGADA, at }) {
  let integrity
  try {
    integrity = await verificarIntegridadeRelease(pluginRoot)
  } catch (error) {
    return {
      result: 'loaded-release-unverifiable',
      observationFingerprint: hash(`${error?.name ?? 'Error'}:${error?.code ?? 'unknown'}`)
    }
  }
  const observationFingerprint = hash(JSON.stringify({
    status: integrity.status,
    version: integrity.releaseVersion,
    fingerprint: integrity.fingerprint,
    declaredFingerprint: integrity.declaredFingerprint,
    versionMatchesManifest: integrity.versionMatchesManifest
  }))
  if (
    integrity.status !== 'verified' ||
    integrity.versionMatchesManifest !== true ||
    !HASH.test(integrity.fingerprint ?? '')
  ) return { result: 'loaded-release-unverifiable', observationFingerprint }
  const loadedReadback = await confirmarRuntimeCarregado({
    pluginRoot,
    version: integrity.releaseVersion,
    payloadFingerprint: integrity.fingerprint,
    at
  })
  await registrarReadbackOperacionalInstalado(casa, {
    pluginRoot: loadedReadback.root,
    version: loadedReadback.version,
    payloadFingerprint: loadedReadback.fingerprint,
    now: at
  })
  await registrarReadbackOperacionalCarregado(casa, {
    pluginRoot: loadedReadback.root,
    version: loadedReadback.version,
    payloadFingerprint: loadedReadback.fingerprint,
    verificationFingerprint: loadedReadback.verificationFingerprint,
    now: at
  })
  const cycle = await lerCicloOperacional(casa)
  const candidate = cycle.improvementCandidates.find((item) => item.id === candidateId)
  return {
    result: ['loaded-verified', 'superseded'].includes(candidate?.status)
      ? 'loaded-readback-verified'
      : 'artifact-not-in-loaded-release',
    observationFingerprint
  }
}

async function persistirBaselineRecuperado(casa, jobId, baseline, timestamp, reason = null) {
  return alterar(casa, (store) => {
    const current = store.jobs.find((item) => item.id === jobId)
    if (!current) return null
    current.baselineRepositoryFingerprint = baseline.repositoryFingerprint
    current.baselineCommitSha = baseline.commitSha
    current.baselineBranchFingerprint = baseline.branchFingerprint
    current.baselineStatusFingerprint = baseline.statusFingerprint
    current.baselineCapturedAt = baseline.capturedAt
    current.reasonFingerprint = reason ? hash(reason) : null
    current.releaseRetryAt = null
    current.updatedAt = timestamp
    return current
  })
}

// V4 (EN3.8): terminal com motivo que libera a fila serial. Não reabre com a mesma entrada; só a
// conclusão observada (loaded-verified ou superseded) o leva a completed, pela sincronização.
async function terminarIrrecuperavel(casa, jobId, motivo, reasonFingerprint, timestamp) {
  return alterar(casa, (latest) => {
    const current = latest.jobs.find((item) => item.id === jobId)
    if (!current || current.state !== 'awaiting-release') return current ?? null
    current.state = UNRECOVERABLE_STATE
    current.terminalReason = motivo
    current.reasonFingerprint = reasonFingerprint
    current.retryAt = null
    current.releaseRetryAt = null
    current.updatedAt = timestamp
    return current
  })
}

// Falha que não prova nada (Git ou disco indisponível, exceção na recuperação): nova tentativa com
// espera crescente, contada no teto global; no teto, terminal com motivo.
async function adiarRelease(casa, jobId, reasonFingerprint, timestamp) {
  return alterar(casa, (latest, policy) => {
    const current = latest.jobs.find((item) => item.id === jobId)
    if (!current || current.state !== 'awaiting-release') return current ?? null
    current.releaseAttempts += 1
    if (tetoAtingido(current, policy)) {
      esgotar(current, 'release')
    } else {
      current.reasonFingerprint = reasonFingerprint
      current.releaseRetryAt = proximoRetryRelease(current, policy, timestamp)
    }
    current.updatedAt = timestamp
    return current
  })
}

// V1 (EN3.8): artefato ausente rebaixa o estado canônico (registro de entidades) com anotação e o
// job vai a terminal com motivo. Sem a anotação gravada, não há terminal: tenta de novo com espera.
async function terminarPorArtefatoAusente(casa, jobId, candidate, motivo, timestamp) {
  try {
    await marcarArtefatoAusente(casa, candidate, { motivo, at: timestamp })
  } catch (error) {
    const errorFingerprint = hash(`artifact-annotation:${error?.name ?? 'Error'}:${error?.code ?? 'unknown'}`)
    const adiado = await adiarRelease(casa, jobId, errorFingerprint, timestamp)
    return { result: 'artifact-annotation-failed', artifactReason: motivo, errorFingerprint, job: adiado }
  }
  const terminal = await terminarIrrecuperavel(casa, jobId, 'artifact-missing', hash(`artifact-missing:${motivo}`), timestamp)
  return { result: UNRECOVERABLE_STATE, terminalReason: 'artifact-missing', artifactReason: motivo, job: terminal }
}

const impressaoDoErro = (error) => hash(`${error?.name ?? 'Error'}:${error?.code ?? 'unknown'}`)

export async function processarReleasePendenteMelhoria(casa, {
  at,
  releaseOperational = prepararReleaseAutonomaOperacional,
  recoverInstalled = tentarReadbackDaReleaseCarregada,
  recoverBaseline = recuperarBaselineReleaseOperacionalLegado,
  recaptureIsolated = recapturarBaselineReleaseIsolada,
  verifyArtifact = verificarArtefatoDaCandidata
} = {}) {
  const timestamp = agora(at)
  await sincronizarAutomacaoMelhorias(casa, { at: timestamp })
  const store = await lerAutomacaoMelhorias(casa)
  const jobs = store.jobs
    .filter((item) =>
      item.state === 'awaiting-release' &&
      (item.releaseRetryAt === null || Date.parse(item.releaseRetryAt) <= Date.parse(timestamp))
    )
    .sort((left, right) => {
      const baselineOrder = Number(Boolean(baselineDoJob(right))) - Number(Boolean(baselineDoJob(left)))
      return baselineOrder || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
    })
  const job = jobs[0]
  if (!job) return { result: 'idle', job: null }
  // Teto global (V30, EN1.6): job que já gastou as tentativas, inclusive o legado sem teto
  // (100 tentativas na linha de base), vai a terminal com motivo sem nova rodada de release.
  if (tetoAtingido(job, await contrato())) {
    const exhausted = await alterar(casa, (latest) => {
      const current = latest.jobs.find((item) => item.id === job.id)
      if (!current || current.state !== 'awaiting-release') return current ?? null
      esgotar(current, 'release')
      current.updatedAt = timestamp
      return current
    })
    return { result: TERMINAL_REASON, job: exhausted }
  }
  let baseline = baselineDoJob(job)
  let loaded = null
  if (!baseline) {
    // `recoverInstalled` permanece como nome de injecao legado, mas a prova
    // exigida aqui ja e exclusivamente a do runtime efetivamente carregado.
    loaded = await recoverInstalled({ casa, candidateId: job.candidateId, at: timestamp })
    await sincronizarAutomacaoMelhorias(casa, { at: timestamp })
    const afterReadback = await lerAutomacaoMelhorias(casa)
    const readbackJob = afterReadback.jobs.find((item) => item.id === job.id)
    if (readbackJob?.state === 'completed') {
      return { result: 'completed-from-loaded-readback', recoveryResult: loaded.result, job: readbackJob }
    }
  }
  // Sem repositório configurado nada anda (nem a materialização): espera sem gastar tentativa.
  const configuration = await lerRepositorioCanonico(casa)
  if (configuration.status !== 'configured') return { result: 'source-repository-unconfigured', job }
  const cycle = await lerCicloOperacional(casa)
  const candidate = cycle.improvementCandidates.find((item) =>
    item.id === job.candidateId && ['materialized-pending-release', 'installed-verified'].includes(item.status)
  )
  if (!candidate?.artifactRef) {
    // V4: candidata que sumiu ou saiu da release não segura a fila com 'stale' a cada varredura.
    const terminal = await terminarIrrecuperavel(casa, job.id, 'candidate-not-awaiting-release', hash('candidate-not-awaiting-release'), timestamp)
    return { result: UNRECOVERABLE_STATE, terminalReason: 'candidate-not-awaiting-release', job: terminal }
  }
  if (candidate.status === 'materialized-pending-release') {
    // V1 (EN3.8): a presença do artefato (commit isolado ou entrada na árvore) é conferida antes de
    // qualquer recuperação ou release. Ausência provada é terminal com anotação; dúvida espera.
    let presenca
    try {
      presenca = await verifyArtifact({ casa, candidate, sourceRepository: configuration.sourceRepository })
    } catch (error) {
      presenca = { ok: false, transient: true, reason: 'artifact-check-exception', errorFingerprint: impressaoDoErro(error) }
    }
    if (presenca?.ok !== true && presenca?.transient !== true) {
      return terminarPorArtefatoAusente(casa, job.id, candidate, presenca?.reason ?? 'artifact-missing', timestamp)
    }
    if (presenca?.ok !== true) {
      const motivo = presenca.errorFingerprint ?? hash(`artifact-unverifiable:${presenca.reason ?? 'sem-motivo'}`)
      const adiado = await adiarRelease(casa, job.id, motivo, timestamp)
      return { result: 'artifact-unverifiable', artifactReason: presenca.reason ?? null, job: adiado }
    }
  }
  if (!baseline) {
    let recovered
    try {
      recovered = await recoverBaseline({
        casa,
        candidateId: job.candidateId,
        sourceRepository: configuration.sourceRepository,
        at: timestamp
      })
    } catch (error) {
      const errorFingerprint = impressaoDoErro(error)
      const adiado = await adiarRelease(casa, job.id, errorFingerprint, timestamp)
      return { result: 'baseline-recovery-exception', errorFingerprint, job: adiado }
    }
    if (recovered?.result === 'recovered-single-audited-artifact' && recovered.baseline) {
      await persistirBaselineRecuperado(casa, job.id, recovered.baseline, timestamp, 'legacy-baseline-recovered')
      baseline = recovered.baseline
    } else {
      // V4 (EN3.8): sem prova do baseline, o job legado não anda nunca com a mesma entrada; antes
      // ficava classificado e voltava a cada varredura, segurando a fila serial. Agora é terminal.
      const motivo = recovered?.result === 'candidate-not-awaiting-release'
        ? 'candidate-not-awaiting-release'
        : 'legacy-baseline-unprovable'
      const reasonFingerprint = hash(JSON.stringify({
        class: motivo,
        loadedObservation: loaded.observationFingerprint ?? hash(loaded.result),
        baselineObservation: recovered?.observationFingerprint ?? recovered?.statusFingerprint ?? hash(recovered?.result)
      }))
      const terminal = await terminarIrrecuperavel(casa, job.id, motivo, reasonFingerprint, timestamp)
      return {
        result: UNRECOVERABLE_STATE,
        terminalReason: motivo,
        loadedReadbackResult: loaded.result,
        baselineRecoveryResult: recovered?.result ?? null,
        baselineRecoveryObservation: {
          changedPathCount: recovered?.changedPathCount ?? null,
          auditedArtifactIsOnlyChange: recovered?.auditedArtifactIsOnlyChange ?? null,
          observedPathFingerprint: recovered?.observedPathFingerprint ?? null,
          auditedPathFingerprint: recovered?.auditedPathFingerprint ?? null
        },
        job: terminal
      }
    }
  }

  let release
  try {
    release = await releaseOperational({
      casa,
      candidateId: candidate.id,
      baseline,
      sourceRepository: configuration.sourceRepository,
      allowedArtifacts: [candidate.artifactRef],
      at: timestamp
    })
  } catch (error) {
    release = {
      result: 'release-exception',
      errorFingerprint: hash(`${error?.name ?? 'Error'}:${error?.code ?? 'unknown'}`)
    }
  }
  if (release.result === 'baseline-diverged') {
    // A recuperação legada lê a árvore de trabalho; o artefato isolado (EN3.5) nunca está lá: a
    // recaptura dele confere o commit isolado e exige o checkout limpo (o mesmo portão, sem exceção).
    // Quem diz onde o artefato mora é a própria release (`isolated`), lida do registro de entidades.
    const recoveryInput = {
      casa,
      candidateId: candidate.id,
      sourceRepository: configuration.sourceRepository,
      at: timestamp
    }
    let recovered
    try {
      recovered = release.isolated === true
        ? await recaptureIsolated(recoveryInput)
        : await recoverBaseline(recoveryInput)
    } catch (error) {
      // A exceção da recuperação entra como mais uma tentativa de release (V4): nada sai sem tratamento.
      recovered = { result: 'baseline-recovery-exception', baseline: null, errorFingerprint: impressaoDoErro(error) }
    }
    if (BASELINE_RECUPERADO.has(recovered?.result) && recovered.baseline) {
      const recaptured = await persistirBaselineRecuperado(
        casa,
        job.id,
        recovered.baseline,
        timestamp,
        release.isolated === true ? 'isolated-baseline-recaptured' : 'baseline-diverged-recaptured'
      )
      return {
        result: 'baseline-recaptured',
        releaseResult: release.result,
        recoveryResult: recovered.result,
        job: recaptured
      }
    }
  }
  if (release.result === 'artifact-missing') {
    // A release confirmou a ausência (corrida depois da conferência de presença): mesmo terminal.
    return terminarPorArtefatoAusente(casa, job.id, candidate, release.reason ?? 'artifact-missing', timestamp)
  }
  if (release.result === RESULTADO_RECUSADO) {
    // EN4.1: a raiz instalada mudou no meio e a trava da release recusou. Não é falha da release: sem
    // tentativa gasta nem espera, a próxima varredura na raiz certa retoma.
    return { result: release.result, releaseResult: release.result, job }
  }
  if (release.result === MOTIVO_RECUPERACAO_PENDENTE) {
    // G5 (revisão do EN5.10c): a entrada de um efeito vetado segue no repositório canônico. Não é falha da
    // release: sem tentativa gasta nem espera (o teto não leva o job a terminal); resolvida, a varredura retoma.
    return { result: release.result, releaseResult: release.result, reason: release.reason ?? null, recovery: release.recovery ?? null, job }
  }
  await sincronizarAutomacaoMelhorias(casa, { at: timestamp })
  const currentCycle = await lerCicloOperacional(casa)
  const currentCandidate = currentCycle.improvementCandidates.find((item) => item.id === candidate.id)
  const successful = ['published-loaded-verified', 'already-published-loaded-verified'].includes(release.result) &&
    currentCandidate?.status === 'loaded-verified'
  const updated = await alterar(casa, (latest, policy) => {
    const current = latest.jobs.find((item) => item.id === job.id)
    current.releaseAttempts += 1
    if (successful) {
      current.state = 'completed'
      current.releaseRetryAt = null
      current.reasonFingerprint = null
    } else if (release.result === PREPARED_STATE) {
      current.state = PREPARED_STATE
      current.reasonFingerprint = hash(`${PREPARED_STATE}:${release.releaseFingerprint ??
        release.isolatedArtifact?.contentFingerprint ?? 'sem-impressao'}`)
      current.retryAt = null
      current.releaseRetryAt = null
    } else if (tetoAtingido(current, policy)) {
      esgotar(current, 'release')
    } else {
      current.state = 'awaiting-release'
      current.reasonFingerprint = HASH.test(release.errorFingerprint ?? '')
        ? release.errorFingerprint
        : hash(`operational-release:${release.result}`)
      current.releaseRetryAt = proximoRetryRelease(current, policy, timestamp)
    }
    current.updatedAt = timestamp
    return current
  })
  return {
    result: successful ? 'completed' : release.result,
    releaseResult: release.result,
    job: updated
  }
}

export async function exigirInicioDespachoMelhoriaAntesDaParada(casa, {
  sessionId,
  stopHookActive = false
} = {}) {
  const pending = await localizarDespachoAtivoAutomacaoMelhoria(casa, { sessionId })
  if (!pending.job) return { result: pending.result, decision: null, reason: null, job: null }
  const cycle = await lerCicloOperacional(casa)
  const delegation = cycle.delegations.find((item) => item.id === pending.job.delegationId)
  if (!delegation || !['prepared', 'visible'].includes(delegation.state)) {
    return { result: 'started-or-advanced', decision: null, reason: null, job: pending.job }
  }
  if (stopHookActive) {
    return { result: 'pending-recursion', decision: null, reason: null, job: pending.job }
  }
  return {
    result: 'implementation-dispatch-not-started',
    decision: 'block',
    reason: [
      `implementation-dispatch-not-started: ${pending.job.id}.`,
      `O adaptador interno deve iniciar o executor em segundo plano com a delegacao ${pending.job.delegationId}.`,
      'A solicitacao visivel nao equivale a inicio real; preserve o briefing e continue sem pedir nova aprovacao.'
    ].join(' '),
    job: pending.job
  }
}
