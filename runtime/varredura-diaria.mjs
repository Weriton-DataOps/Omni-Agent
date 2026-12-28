import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import { lerAtalhos, registrarObservacaoAtalho } from './atalhos.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional } from './ciclo-operacional.mjs'
import { lerFalhas } from './falhas.mjs'
import { lerMemoria, pareceConterSegredo, registrarMemoriaAnalisada } from './memoria.mjs'
import { assinaturaDiagnosticaFalha, observarFerramenta, observarPrompt, textoEhNaoDono } from './observador.mjs'
import { analisarExperiencias, ocorrenciaDoPrompt } from './pipeline-memoria.mjs'
import { materializarMelhoriaComBaselineConfigurada } from './automacao-melhorias.mjs'
import { fingerprintObjetivo } from './passe.mjs'
import { motivoDaMigracaoRecusada, registrarDegradacao } from './casa/banco.mjs'
import { reconciliarDocumentosMd } from './documentos-md.mjs'
import { reconciliarEstados } from './estados.mjs'

// EN5.12 · RF.2 (AC37; V36): v3 cobre por intervalo. O cursor é por arquivo e por offset, sem data;
// o que fica de fora vira lacuna registrada e o resultado diz completo, parcial, sem trabalho novo ou
// indisponível. Completo nunca convive com lacuna.
export const DAILY_SCAN_SCHEMA_VERSION = 3
export const COVERAGE_METHOD = 'interval-v1'
export const RESULTADOS_DA_COBERTURA = Object.freeze(['completed', 'partial', 'no-new-work', 'unavailable'])
const SOURCE = 'claude-code-jsonl'
const CONTRACT_PATH = new URL('../contratos/aprendizado/varredura-diaria.json', import.meta.url)

function agora(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function dataLocal(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function validarData(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) throw new Error('A data precisa usar YYYY-MM-DD.')
  const parsed = new Date(`${value}T12:00:00`)
  if (Number.isNaN(parsed.getTime()) || dataLocal(parsed) !== value) throw new Error('Data de varredura invalida.')
  return value
}

// Fronteiras do dia na hora local da máquina (a mesma de dataLocal).
function inicioDoDiaLocal(date) {
  return new Date(`${date}T00:00:00`)
}

function fimDoDiaLocal(date) {
  return new Date(`${date}T23:59:59.999`)
}

function textoSeguro(value, maximum = 1000) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (!text || pareceConterSegredo(text)) return null
  return text.slice(0, maximum)
}

async function contrato() {
  const value = JSON.parse(await readFile(CONTRACT_PATH, 'utf8'))
  if (
    value?.schemaVersion !== 1 ||
    value.contract !== 'omni-daily-activity-scan-v1' ||
    !Number.isInteger(value.automaticIntervalMinutes) ||
    !Number.isInteger(value.maximumFilesPerScan) ||
    !Number.isInteger(value.maximumBytesPerScan) ||
    !Number.isInteger(value.settleMinutes) ||
    value.coverage?.method !== COVERAGE_METHOD ||
    value.coverage.storeSchemaVersion !== DAILY_SCAN_SCHEMA_VERSION ||
    value.coverage.completedNeverWithGaps !== true ||
    JSON.stringify(value.coverage.results) !== JSON.stringify(RESULTADOS_DA_COBERTURA) ||
    !Array.isArray(value.coverage.gapReasons) ||
    !Number.isInteger(value.coverage.historicalRecovery?.maximumBytesPerScan) ||
    value.coverage.historicalRecovery.maximumBytesPerScan <= 0 ||
    value.coverage.historicalRecovery.completedWhileUnreconciled !== false ||
    JSON.stringify(value.coverage.historicalRecovery.states) !== JSON.stringify(ESTADOS_DO_HISTORICO) ||
    JSON.stringify(value.coverage.gapPersistence?.states) !== JSON.stringify(ESTADOS_DA_LACUNA) ||
    value.requestedWorkflow?.publishOnlyPortableArtifacts !== true ||
    value.requestedWorkflow?.requireGreenGatesBeforeCommit !== true ||
    value.requestedWorkflow?.requireOriginMainConfirmation !== true ||
    value.localMaterialization?.attemptReadyCandidates !== true ||
    value.localMaterialization?.effectiveOnlyAfter !== 'loaded-verified' ||
    value.localMaterialization?.countsAsRelease !== false ||
    value.localMaterialization?.countsAsPublication !== false ||
    !Array.isArray(value.localMaterialization?.reportedResults) ||
    !Array.isArray(value.report?.requiredSections) ||
    !value.report.requiredSections.includes('eligible-for-publication') ||
    !value.report.requiredSections.includes('actually-published') ||
    value.privacy?.storeRawConversation !== false ||
    value.privacy?.storeRawToolResults !== false
  ) throw new Error('Contrato da varredura diaria fora da versao 1.')
  return value
}

export function caminhoDaVarredura(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa da varredura precisa ser absoluta.')
  return join(casa, 'learning', 'daily-scan.json')
}

export function caminhoDaCoberturaAoVivo(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa da cobertura ao vivo precisa ser absoluta.')
  return join(casa, 'learning', 'live-coverage.json')
}

// Registro de cobertura do store v3. `floor` é o piso declarado do escopo (antes dele nada vira
// atividade, e isso é contado em cada varredura); `sources` guarda, por fonte, até onde está coberto,
// o atraso e desde quando está fora; `openGaps` são as lacunas abertas, retomadas na próxima.
// EN5.12b: lacuna de arquivo que some da listagem ou fica sem acesso continua aberta, com estado e
// data, até ser resolvida ou ir para `archivedGaps` com motivo. `historical` é a recuperação do
// trecho herdado do v2 (antes do offset herdado), por fonte e por arquivo: enquanto não reconcilia,
// a cobertura histórica é não comprovada e nada diz completo.
function coberturaDoIntervaloVazia() {
  return { method: COVERAGE_METHOD, floor: null, migratedFrom: null, sources: [], openGaps: [], archivedGaps: [], historical: [] }
}

export const ESTADOS_DA_LACUNA = Object.freeze(['aberta', 'fonte-ausente', 'inacessivel'])
// EN5.12c: três estados finais e estáveis (não reprocessam): `reconciliado` (relido de fato, sem
// linha ilegível), `reconciliado-com-ressalva` (relido, mas com linha ilegível: o conteúdo dela não
// tem prova) e `arquivado` (irrecuperável, com motivo). Só `reconciliado` prova cobertura.
export const ESTADOS_DO_HISTORICO = Object.freeze(['pendente', 'em-recuperacao', 'reconciliado', 'reconciliado-com-ressalva', 'arquivado', 'fonte-ausente', 'inacessivel'])
export const SITUACOES_DO_HISTORICO = Object.freeze(['nao-se-aplica', 'nao-comprovada', 'reconciliada', 'reconciliada-com-ressalva'])
const ESTADOS_FINAIS_DO_HISTORICO = new Set(['reconciliado', 'reconciliado-com-ressalva', 'arquivado'])
// Comprovada: nada herdado, ou tudo relido de fato. Ressalva encerra a pendência sem provar.
const SITUACOES_COMPROVADAS = new Set(['nao-se-aplica', 'reconciliada'])

function chaveDoHistorico(pathFingerprint) {
  return hash(`${SOURCE}|historico|${pathFingerprint}`)
}

// Trecho herdado de cada arquivo: [0, offset herdado). O replay relê de `next` até `until` e só
// processa a evidência que ainda não foi processada.
function recuperacaoHistorica(cursores, origin, at) {
  const files = (Array.isArray(cursores) ? cursores : [])
    .filter((item) => /^[a-f0-9]{64}$/.test(item?.pathFingerprint ?? '') && Number.isInteger(item?.offset) && item.offset > 0)
    .map((item) => ({
      key: chaveDoHistorico(item.pathFingerprint),
      pathFingerprint: item.pathFingerprint,
      next: 0,
      until: item.offset,
      state: 'pendente',
      stateSince: at,
      detail: null,
      invalidLines: 0,
      handedOverAt: null,
      lastScanId: null
    }))
  return {
    source: SOURCE,
    status: files.length ? 'nao-comprovada' : 'nao-se-aplica',
    origin,
    since: at,
    reconciledAt: files.length ? null : at,
    files
  }
}

function situacaoDoHistorico(entry) {
  if (!entry || (!entry.files.length && entry.status === 'nao-se-aplica')) return 'nao-se-aplica'
  if (!entry.files.every((file) => ESTADOS_FINAIS_DO_HISTORICO.has(file.state))) return 'nao-comprovada'
  return entry.files.every((file) => file.state === 'reconciliado') ? 'reconciliada' : 'reconciliada-com-ressalva'
}

function vazio(at = agora()) {
  return {
    schemaVersion: DAILY_SCAN_SCHEMA_VERSION,
    store: { id: 'omni-local-daily-scan', createdAt: at, updatedAt: at },
    lastAutomaticCheckAt: null,
    activatedSessionFingerprints: [],
    fileCursors: [],
    capturedLiveEvidence: [],
    processedEvidence: [],
    coverage: coberturaDoIntervaloVazia(),
    scans: []
  }
}

function migrarV1(store) {
  return {
    ...structuredClone(store),
    schemaVersion: 2,
    activatedSessionFingerprints: [],
    fileCursors: []
  }
}

function inicioValido(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return null
  const inicio = inicioDoDiaLocal(date)
  return Number.isFinite(inicio.getTime()) && dataLocal(inicio) === date ? inicio : null
}

// Piso do v2 migrado: o primeiro dia que a v2 varreu. Sem varredura gravada mas com cursores, o dia
// em que o estado nasceu. Sem nada, fica para a primeira varredura v3 definir.
function pisoDoV2(store) {
  const inicios = (Array.isArray(store.scans) ? store.scans : [])
    .map((scan) => inicioValido(scan?.date))
    .filter(Boolean)
    .sort((a, b) => a - b)
  if (inicios.length) return inicios[0].toISOString()
  const criado = Date.parse(store.store?.createdAt)
  if (Array.isArray(store.fileCursors) && store.fileCursors.length && Number.isFinite(criado)) {
    return inicioDoDiaLocal(dataLocal(new Date(criado))).toISOString()
  }
  return null
}

// v2 → v3: o cursor perde a data e fica só o offset por arquivo; a cobertura nova começa nele. O
// trecho antes do offset herdado NÃO conta como coberto: foi ali que a v2 passou por cima de linhas
// de outro dia. Ele vira recuperação histórica pendente (replay idempotente) e, até reconciliar, a
// cobertura histórica é não comprovada. As varreduras gravadas ficam como estão.
function migrarV2(store, at) {
  const { fileCursors, ...resto } = structuredClone(store)
  const cursores = (Array.isArray(fileCursors) ? fileCursors : []).map((item) => ({
    pathFingerprint: item?.pathFingerprint,
    offset: item?.offset,
    size: item?.size
  }))
  return {
    ...resto,
    schemaVersion: DAILY_SCAN_SCHEMA_VERSION,
    fileCursors: cursores,
    coverage: {
      ...coberturaDoIntervaloVazia(),
      floor: pisoDoV2(store),
      migratedFrom: { schemaVersion: 2, at },
      historical: [recuperacaoHistorica(cursores, 'v2-offsets', at)]
    }
  }
}

// v3 gravado antes do EN5.12b: as lacunas ganham estado, a lista de arquivadas passa a existir e um
// v3 que veio do v2 sem registro histórico relê do começo até o cursor atual (superconjunto do trecho
// herdado; a evidência processada impede duplicar).
function normalizarCobertura(store, at) {
  const coverage = store.coverage
  if (!coverage || typeof coverage !== 'object') return
  if (!Array.isArray(coverage.archivedGaps)) coverage.archivedGaps = []
  if (Array.isArray(coverage.openGaps)) {
    coverage.openGaps = coverage.openGaps.map((gap) => ({
      ...gap,
      state: gap?.state ?? 'aberta',
      stateSince: gap?.stateSince ?? gap?.firstSeenAt ?? at
    }))
  }
  if (!Array.isArray(coverage.historical)) {
    coverage.historical = coverage.migratedFrom?.schemaVersion === 2
      ? [recuperacaoHistorica(store.fileCursors, 'v3-sem-registro-historico', at)]
      : []
  }
}

function cursorValido(item) {
  return /^[a-f0-9]{64}$/.test(item?.pathFingerprint ?? '') &&
    Number.isInteger(item?.offset) && item.offset >= 0 &&
    Number.isInteger(item?.size) && item.size >= 0
}

// Cursor fora do formato não derruba a varredura: sai da lista e o arquivo volta ao último intervalo
// gravado (resolverCursor). Devolve quantos saíram.
function descartarCursoresInvalidos(store) {
  if (!Array.isArray(store.fileCursors)) return 0
  const validos = store.fileCursors.filter(cursorValido)
  const descartados = store.fileCursors.length - validos.length
  store.fileCursors = validos
  return descartados
}

// Leitura de um estado mais novo que este código (POLITICA.estadoMaisNovoQueOCodigo:
// ler-degradado-sem-gravar): só as listas que os leitores usam, nunca gravada.
function leituraDegradada(raw) {
  const lista = (value) => (Array.isArray(value) ? value : [])
  return {
    schemaVersion: raw?.schemaVersion ?? null,
    store: raw?.store ?? null,
    lastAutomaticCheckAt: raw?.lastAutomaticCheckAt ?? null,
    activatedSessionFingerprints: lista(raw?.activatedSessionFingerprints),
    fileCursors: lista(raw?.fileCursors),
    capturedLiveEvidence: lista(raw?.capturedLiveEvidence),
    processedEvidence: lista(raw?.processedEvidence),
    coverage: raw?.coverage ?? null,
    scans: lista(raw?.scans)
  }
}

async function backupAntesDaMigracao(path, raw, version) {
  const backup = `${path}.v${version}.backup`
  try {
    await writeFile(backup, raw, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
}

function validarStore(store, path) {
  if (
    store?.schemaVersion !== DAILY_SCAN_SCHEMA_VERSION ||
    store.store?.id !== 'omni-local-daily-scan' ||
    !Number.isFinite(Date.parse(store.store?.createdAt)) ||
    !Number.isFinite(Date.parse(store.store?.updatedAt)) ||
    !(store.lastAutomaticCheckAt === null || Number.isFinite(Date.parse(store.lastAutomaticCheckAt))) ||
    !Array.isArray(store.activatedSessionFingerprints) ||
    !store.activatedSessionFingerprints.every((item) => /^[a-f0-9]{64}$/.test(item)) ||
    !Array.isArray(store.fileCursors) ||
    !store.fileCursors.every(cursorValido) ||
    !Array.isArray(store.capturedLiveEvidence) ||
    !store.capturedLiveEvidence.every((item) => /^[a-f0-9]{64}$/.test(item)) ||
    !Array.isArray(store.processedEvidence) ||
    !store.processedEvidence.every((item) => /^[a-f0-9]{64}$/.test(item)) ||
    store.coverage?.method !== COVERAGE_METHOD ||
    !(store.coverage.floor === null || Number.isFinite(Date.parse(store.coverage.floor))) ||
    !Array.isArray(store.coverage.sources) ||
    !Array.isArray(store.coverage.openGaps) ||
    !store.coverage.openGaps.every((gap) => ESTADOS_DA_LACUNA.includes(gap?.state)) ||
    !Array.isArray(store.coverage.archivedGaps) ||
    !Array.isArray(store.coverage.historical) ||
    !store.coverage.historical.every((entry) =>
      SITUACOES_DO_HISTORICO.includes(entry?.status) &&
      Array.isArray(entry.files) &&
      entry.files.every((file) =>
        /^[a-f0-9]{64}$/.test(file?.pathFingerprint ?? '') &&
        Number.isInteger(file.next) && Number.isInteger(file.until) && file.next >= 0 && file.next <= file.until &&
        ESTADOS_DO_HISTORICO.includes(file.state))) ||
    !Array.isArray(store.scans)
  ) throw new Error(`Estado da varredura diaria fora do contrato v${DAILY_SCAN_SCHEMA_VERSION}: ${path}`)
}

async function travar(casa) {
  const directory = join(casa, 'learning')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'daily-scan.lock')
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const handle = await open(path, 'wx')
      return async () => {
        await handle.close()
        await unlink(path).catch(() => undefined)
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const age = Date.now() - (await stat(path).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs
      if (age > 120_000) await unlink(path).catch(() => undefined)
      await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    }
  }
  throw new Error('A varredura diaria ja esta em execucao.')
}

// Devolve { store, discardedCursors, degraded }. `degraded` não nulo quer dizer leitura explícita e
// só de leitura: quem chama não grava. Dois casos: estado mais novo que o código (lê sem gravar, em
// vez de lançar) e migração recusada (raiz carregada divergente da instalada, EN1.7): o v1/v2 da
// raiz instalada fica intacto, sem backup nem conversão no disco.
async function carregar(casa) {
  const path = caminhoDaVarredura(casa)
  let raw
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { store: vazio(), discardedCursors: 0, degraded: null }
    throw error
  }
  let store = JSON.parse(raw)
  const noDisco = store?.schemaVersion
  if (noDisco > DAILY_SCAN_SCHEMA_VERSION) {
    return {
      store: leituraDegradada(store),
      discardedCursors: 0,
      degraded: { reason: 'estado-mais-novo-que-o-codigo', readOnly: true, schemaVersion: noDisco }
    }
  }
  const recusa = noDisco < DAILY_SCAN_SCHEMA_VERSION ? motivoDaMigracaoRecusada() : null
  if (store.schemaVersion === 1) {
    if (!recusa) await backupAntesDaMigracao(path, raw, 1)
    store = migrarV1(store)
  }
  if (store.schemaVersion === 2) {
    if (!recusa && noDisco === 2) await backupAntesDaMigracao(path, raw, 2)
    store = migrarV2(store, agora())
  }
  const discardedCursors = descartarCursoresInvalidos(store)
  normalizarCobertura(store, agora())
  validarStore(store, path)
  return {
    store,
    discardedCursors,
    degraded: recusa ? { reason: 'migracao-recusada', readOnly: true, schemaVersion: noDisco, motivo: recusa } : null
  }
}

async function salvar(casa, store) {
  const path = caminhoDaVarredura(casa)
  const temporary = `${path}.${process.pid}.novo`
  store.store.updatedAt = agora()
  validarStore(store, path)
  await mkdir(join(casa, 'learning'), { recursive: true })
  await writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}

function coberturaVazia(at = agora()) {
  return {
    schemaVersion: 1,
    store: { id: 'omni-local-live-coverage', createdAt: at, updatedAt: at },
    fingerprints: []
  }
}

function validarCobertura(store, path) {
  if (
    store?.schemaVersion !== 1 ||
    store.store?.id !== 'omni-local-live-coverage' ||
    !Number.isFinite(Date.parse(store.store?.createdAt)) ||
    !Number.isFinite(Date.parse(store.store?.updatedAt)) ||
    !Array.isArray(store.fingerprints) ||
    !store.fingerprints.every((item) => /^[a-f0-9]{64}$/.test(item))
  ) throw new Error(`Estado da cobertura ao vivo fora do contrato v1: ${path}`)
}

async function carregarCobertura(casa) {
  const path = caminhoDaCoberturaAoVivo(casa)
  try {
    const store = JSON.parse(await readFile(path, 'utf8'))
    validarCobertura(store, path)
    return store
  } catch (error) {
    if (error?.code === 'ENOENT') return coberturaVazia()
    throw error
  }
}

async function salvarCobertura(casa, store) {
  const path = caminhoDaCoberturaAoVivo(casa)
  const temporary = `${path}.${process.pid}.${randomUUID()}.novo`
  store.store.updatedAt = agora()
  validarCobertura(store, path)
  await mkdir(join(casa, 'learning'), { recursive: true })
  await writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}

function diretorioDaFilaDeCobertura(casa) {
  return join(casa, 'learning', 'live-coverage-pending')
}

async function enfileirarCobertura(casa, fingerprints) {
  const directory = diretorioDaFilaDeCobertura(casa)
  await mkdir(directory, { recursive: true })
  const results = await Promise.all(fingerprints.map(async (fingerprint) => {
    try {
      // O nome contem apenas o SHA-256. Nenhum prompt, resultado ou identificador bruto e persistido.
      await writeFile(join(directory, `${fingerprint}.pending`), '', { flag: 'wx' })
      return true
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      return false
    }
  }))
  return results.filter(Boolean).length
}

async function listarCoberturaPendente(casa) {
  try {
    const entries = await readdir(diretorioDaFilaDeCobertura(casa), { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.pending$/.test(entry.name))
      .map((entry) => entry.name.slice(0, 64))
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

async function tentarTravarCobertura(casa) {
  const directory = join(casa, 'learning')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'live-coverage.lock')
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(path, 'wx')
      return async () => {
        await handle.close()
        await unlink(path).catch(() => undefined)
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const age = Date.now() - (await stat(path).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs
      if (age <= 15_000) return null
      await unlink(path).catch(() => undefined)
    }
  }
  return null
}

async function compactarCoberturaPendente(casa) {
  const release = await tentarTravarCobertura(casa)
  if (!release) return { result: 'queued', added: 0 }
  try {
    const [store, pending] = await Promise.all([
      carregarCobertura(casa),
      listarCoberturaPendente(casa)
    ])
    const known = new Set(store.fingerprints)
    const before = known.size
    for (const fingerprint of pending) known.add(fingerprint)
    store.fingerprints = [...known]
    await salvarCobertura(casa, store)
    await Promise.all(pending.map((fingerprint) =>
      unlink(join(diretorioDaFilaDeCobertura(casa), `${fingerprint}.pending`)).catch(() => undefined)
    ))
    return { result: known.size > before ? 'recorded' : 'duplicate', added: known.size - before }
  } finally {
    await release()
  }
}

async function lerCoberturaAoVivo(casa) {
  const [store, pending] = await Promise.all([
    carregarCobertura(casa),
    listarCoberturaPendente(casa)
  ])
  return [...new Set([...store.fingerprints, ...pending])]
}

export async function lerEstadoVarredura(casa) {
  const release = await travar(casa)
  try {
    const { store, degraded } = await carregar(casa)
    // EN5.12b: a consulta separa cobertura nova, fim comprovado e recuperação histórica.
    if (degraded) return { ...store, degraded, coverageSummary: resumoDaCobertura(store) }
    await salvar(casa, store)
    return { ...store, coverageSummary: resumoDaCobertura(store) }
  } finally {
    await release()
  }
}

export async function registrarCoberturaAoVivo(casa, { sessionId, prompt, toolUseId } = {}) {
  const fingerprints = []
  if (typeof prompt === 'string' && prompt.trim()) {
    fingerprints.push(hash(`prompt:${sessionId}:${hash(prompt.trim())}`))
  }
  if (typeof toolUseId === 'string' && toolUseId) fingerprints.push(hash(toolUseId))
  if (!fingerprints.length) return { result: 'ignored', added: 0 }
  try {
    const queued = await enfileirarCobertura(casa, fingerprints)
    const compacted = await compactarCoberturaPendente(casa)
    return {
      result: compacted.result,
      added: compacted.result === 'queued' ? queued : compacted.added
    }
  } catch {
    // Cobertura e telemetria auxiliar: uma falha local nunca pode derrubar UserPromptSubmit.
    return { result: 'unavailable', added: 0 }
  }
}

// O cursor só pode estar no começo do arquivo, logo depois de um fim de linha ou no tamanho que o
// arquivo tinha quando foi gravado (última linha sem quebra, já lida).
async function emFronteira(path, offset, recordedSize = -1) {
  if (offset === 0 || offset === recordedSize) return true
  let handle
  try {
    handle = await open(path, 'r')
    const byte = Buffer.alloc(1)
    const { bytesRead } = await handle.read(byte, 0, 1, offset - 1)
    return bytesRead === 1 && byte[0] === 0x0a
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

// Último intervalo gravado de cada arquivo, nas varreduras guardadas (a mais recente vence).
function ultimosIntervalos(scans) {
  const intervalos = new Map()
  for (const scan of Array.isArray(scans) ? scans : []) {
    for (const item of Array.isArray(scan?.coverage?.intervals) ? scan.coverage.intervals : []) {
      if (/^[a-f0-9]{64}$/.test(item?.pathFingerprint ?? '') && Number.isInteger(item?.from) && item.from >= 0) {
        intervalos.set(item.pathFingerprint, item)
      }
    }
  }
  return intervalos
}

// Cursor por arquivo, sem data. Arquivo menor que o cursor foi trocado: relê do começo. Cursor fora
// da fronteira de linha (corrompido) ou ausente com intervalo gravado: volta ao começo do último
// intervalo gravado e relê; a evidência processada impede duplicar.
async function resolverCursor(file, cursors, intervalos) {
  const pathFingerprint = hash(file.path.toLowerCase())
  const previous = cursors.get(pathFingerprint)
  if (previous) {
    if (previous.offset > file.size) return { pathFingerprint, start: 0 }
    if (await emFronteira(file.path, previous.offset, previous.size)) return { pathFingerprint, start: previous.offset }
  }
  const ultimo = intervalos.get(pathFingerprint)
  if (!previous && !ultimo) return { pathFingerprint, start: 0 }
  const start = ultimo && ultimo.from <= file.size && await emFronteira(file.path, ultimo.from) ? ultimo.from : 0
  return {
    pathFingerprint,
    start,
    recovered: { pathFingerprint, reason: previous ? 'fora-da-fronteira' : 'cursor-ausente', start }
  }
}

function negado(error) {
  return error?.code === 'EACCES' || error?.code === 'EPERM'
}

// Lista os .jsonl e decide quanto de cada um esta varredura lê. Nada fica de fora em silêncio:
// arquivo além do limite de quantidade, bytes além do orçamento e pasta sem acesso viram lacuna com
// motivo. Raiz ausente ou sem acesso: a fonte está indisponível.
async function listarJsonl(root, limits, cursors, intervalos) {
  const candidates = []
  const gaps = []
  // EN5.12b: o que a listagem viu (pastas e arquivos) e o que negou acesso, por impressão digital.
  // Lacuna aberta de algo que não aparece aqui não some: fica com estado (registrarLacunas).
  const seen = new Set()
  const denied = new Set()
  let unavailable = null
  async function visit(directory, isRoot = false) {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
      seen.add(hash(directory.toLowerCase()))
    } catch (error) {
      if (isRoot && (error?.code === 'ENOENT' || error?.code === 'ENOTDIR')) {
        unavailable = { reason: 'fonte-ausente' }
        return
      }
      if (isRoot && negado(error)) {
        unavailable = { reason: 'fonte-sem-acesso' }
        return
      }
      if (error?.code === 'ENOENT') return
      if (negado(error)) {
        denied.add(hash(directory.toLowerCase()))
        gaps.push({ reason: 'sem-acesso', pathFingerprint: hash(directory.toLowerCase()), unreadBytes: null })
        return
      }
      throw error
    }
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'tool-results') await visit(path)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      let info
      try {
        info = await stat(path)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        if (negado(error)) {
          denied.add(hash(path.toLowerCase()))
          gaps.push({ reason: 'sem-acesso', pathFingerprint: hash(path.toLowerCase()), unreadBytes: null })
          continue
        }
        throw error
      }
      seen.add(hash(path.toLowerCase()))
      candidates.push({ path, size: info.size, modifiedAt: info.mtime.toISOString() })
    }
  }
  await visit(root, true)
  if (unavailable) return { files: [], totalBytes: 0, gaps: [], unavailable, recovered: [], seen, denied, byFingerprint: new Map() }
  candidates.sort((left, right) => Date.parse(right.modifiedAt) - Date.parse(left.modifiedAt))
  const byFingerprint = new Map(candidates.map((file) => [hash(file.path.toLowerCase()), file]))
  const files = []
  const recovered = []
  let totalBytes = 0
  for (const file of candidates) {
    const cursor = await resolverCursor(file, cursors, intervalos)
    if (cursor.recovered) recovered.push(cursor.recovered)
    const unreadBytes = file.size - cursor.start
    if (unreadBytes === 0) continue
    const base = { pathFingerprint: cursor.pathFingerprint }
    if (files.length >= limits.maximumFilesPerScan) {
      gaps.push({ reason: 'limite-de-arquivos', ...base, unreadBytes })
      continue
    }
    const remaining = limits.maximumBytesPerScan - totalBytes
    if (remaining <= 0) {
      gaps.push({ reason: 'limite-de-bytes', ...base, unreadBytes })
      continue
    }
    // Arquivo maior que o orçamento que resta é lido até ele (só linhas inteiras) e o resto é lacuna.
    const allotted = Math.min(unreadBytes, remaining)
    files.push({
      ...file,
      ...base,
      start: cursor.start,
      readEnd: cursor.start + allotted,
      partial: allotted < unreadBytes,
      unreadBytes
    })
    totalBytes += allotted
    if (allotted < unreadBytes) gaps.push({ reason: 'limite-de-bytes', ...base, unreadBytes: unreadBytes - allotted })
  }
  return { files, totalBytes, gaps, unavailable: null, recovered, seen, denied, byFingerprint }
}

// Linhas de [start, end). A última linha sem quebra sai com terminated: false.
async function* linhasJsonl(path, start = 0, end = undefined) {
  if (end !== undefined && end <= start) return
  const stream = createReadStream(path, end === undefined ? { start } : { start, end: end - 1 })
  let pending = Buffer.alloc(0)
  let pendingStart = start
  let nextOffset = start
  for await (const chunkValue of stream) {
    const chunk = Buffer.isBuffer(chunkValue) ? chunkValue : Buffer.from(chunkValue)
    if (pending.length === 0) pendingStart = nextOffset
    nextOffset += chunk.length
    const buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk
    let lineStart = 0
    for (let index = 0; index < buffer.length; index += 1) {
      if (buffer[index] !== 0x0a) continue
      let line = buffer.subarray(lineStart, index)
      if (line.at(-1) === 0x0d) line = line.subarray(0, -1)
      yield {
        text: line.toString('utf8'),
        startOffset: pendingStart + lineStart,
        endOffset: pendingStart + index + 1,
        terminated: true
      }
      lineStart = index + 1
    }
    pending = buffer.subarray(lineStart)
    pendingStart += lineStart
  }
  if (pending.length) {
    yield { text: pending.toString('utf8'), startOffset: pendingStart, endOffset: nextOffset, terminated: false }
  }
}

function conteudos(message) {
  if (typeof message?.content === 'string') return [{ type: 'text', text: message.content }]
  return Array.isArray(message?.content) ? message.content : []
}

function timestampDaLinha(record, fallback) {
  const value = record?.timestamp
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : fallback
}

function ativaOmni(text) {
  return /<command-name>\/(?:omni:)?omni<\/command-name>|<command-message>(?:omni:)?omni<\/command-message>/i.test(text ?? '')
}

function registroEhSubagente(record, file) {
  if (/(?:^|[\\/])subagents(?:[\\/]|$)/i.test(String(file ?? ''))) return true
  const scopes = [record, record?.message, record?.metadata, record?.message?.metadata, record?.context]
    .filter((item) => item && typeof item === 'object')
  const verdadeiro = (value) => value === true || String(value ?? '').toLowerCase() === 'true'
  const preenchido = (value) => value !== undefined && value !== null && String(value).trim() !== ''
  for (const scope of scopes) {
    if (
      verdadeiro(scope.isSidechain) ||
      verdadeiro(scope.is_sidechain) ||
      verdadeiro(scope.sidechain) ||
      preenchido(scope.agentId) ||
      preenchido(scope.agent_id) ||
      preenchido(scope.sourceAgentId) ||
      preenchido(scope.source_agent_id) ||
      preenchido(scope.parentAgentId) ||
      preenchido(scope.parent_agent_id) ||
      preenchido(scope.teammateId) ||
      preenchido(scope.teammate_id) ||
      /^(?:subagent|sidechain|teammate)$/i.test(String(scope.source ?? scope.origin ?? '').trim())
    ) return true
  }
  return /^(?:subagent|sidechain|teammate-message|agent-message)$/i.test(String(record?.type ?? ''))
}

function origemDoPrompt(record, content, file) {
  const value = String(content?.text ?? '').trim()
  if (
    registroEhSubagente(record, file) ||
    record?.isMeta === true ||
    record?.message?.isMeta === true ||
    textoEhNaoDono(value)
  ) return 'non-owner'
  return 'owner-transcript'
}

function novaAtividade(record, content, file, lineNumber, startOffset = 0) {
  const prompt = textoSeguro(content.text, 4000)
  if (!prompt || prompt.startsWith('<')) return null
  const origin = origemDoPrompt(record, content, file)
  if (origin !== 'owner-transcript') return null
  const sessionId = record.sessionId ?? record.session_id
  const evidence = hash(`${sessionId ?? file}:${record.uuid ?? lineNumber}:user`)
  return {
    evidence,
    origin,
    startOffset,
    sessionId: String(sessionId ?? hash(file)),
    // EN5.4 (04·M1, r3): identidade do evento na transcrição, a mesma do prompt_id do hook quando existe.
    promptId: textoSeguro(record.promptId ?? record.prompt_id, 300),
    cwd: textoSeguro(record.cwd, 500),
    prompt,
    projectId: textoSeguro(record.cwd, 500),
    tools: [],
    toolById: new Map(),
    toolFamilyById: new Map(),
    failures: [],
    finalAnswerLength: 0,
    startedAt: timestampDaLinha(record, new Date().toISOString()),
    updatedAt: timestampDaLinha(record, new Date().toISOString()),
    complete: false
  }
}

function aplicarLinha(activity, record) {
  if (!activity) return
  activity.updatedAt = timestampDaLinha(record, activity.updatedAt)
  for (const content of conteudos(record.message)) {
    if (record.message?.role === 'assistant' && content.type === 'tool_use') {
      const name = textoSeguro(content.name, 100) ?? 'Tool'
      activity.tools.push({ name, id: content.id ?? null })
      if (content.id) {
        activity.toolById.set(content.id, name)
        const diagnostic = assinaturaDiagnosticaFalha({
          tool_name: name,
          tool_input: content.input,
          cwd: activity.cwd,
          error: 'execution failed'
        })
        activity.toolFamilyById.set(
          content.id,
          diagnostic.match(/(?:^|\|)family=([^|]+)/)?.[1] ?? `${name.toLowerCase()}:input-unavailable`
        )
      }
    }
    if (record.message?.role === 'user' && content.type === 'tool_result' && content.is_error === true) {
      const raw = typeof content.content === 'string' ? content.content : JSON.stringify(content.content ?? '')
      activity.failures.push({
        toolUseId: content.tool_use_id ?? hash(`${activity.evidence}:${activity.failures.length}`),
        toolName: activity.toolById.get(content.tool_use_id) ?? 'Tool',
        toolInputFamily: activity.toolFamilyById.get(content.tool_use_id) ?? null,
        error: textoSeguro(raw.split(/\r?\n/)[0], 300) ?? 'falha registrada sem conteudo bruto'
      })
    }
    if (record.message?.role === 'assistant' && content.type === 'text') {
      const answer = textoSeguro(content.text, 4000)
      if (answer) activity.finalAnswerLength = answer.length
    }
  }
}

function instanteDaLinha(record) {
  const value = record?.timestamp
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function chaveDoIntervalo(pathFingerprint, from, to) {
  return hash(`${SOURCE}|${pathFingerprint}|${from}|${to}|${COVERAGE_METHOD}`)
}

// Lê cada arquivo do cursor em diante, qualquer que seja a data da linha. Para na primeira linha
// depois do corte (o cursor fica antes dela, para a varredura do dia dela). Linha anterior ao piso do
// escopo não vira atividade e é contada. Atividade aberta no fim do que foi lido recua o cursor até o
// pedido; linha inválida já terminada vira lacuna e segura o cursor nela.
// `holdOnInvalid: false` (só no replay do trecho herdado): linha inválida é contada por arquivo e não
// segura o offset; ali não há o que recuperar dela, e segurar travaria o replay para sempre.
async function extrairAtividades(files, { cutMs, floorMs, settleMinutes, now, initialActivated = [], holdOnInvalid = true }) {
  const activities = []
  const activatedSessions = new Set(initialActivated)
  const cursorUpdates = []
  const intervals = []
  const gaps = []
  const pending = []
  const fileResults = []
  let parsedLines = 0
  let invalidLines = 0
  let beforeFloor = 0
  const settledBefore = now.getTime() - settleMinutes * 60_000
  for (const file of files) {
    const current = new Map()
    let lineNumber = 0
    let invalidOffset = null
    let corruptOffset = null
    let stopOffset = null
    let stopKey = null
    let stopIsPrompt = false
    let lastInstant = null
    const fileInvalidOffsets = []
    for await (const line of linhasJsonl(file.path, file.start, file.readEnd)) {
      lineNumber += 1
      // Leitura cortada pelo orçamento: a linha pela metade fica para a próxima varredura.
      if (file.partial && !line.terminated) {
        stopOffset = line.startOffset
        break
      }
      if (!line.text.trim()) continue
      let record
      try {
        record = JSON.parse(line.text)
      } catch {
        invalidLines += 1
        fileInvalidOffsets.push(line.startOffset)
        invalidOffset = invalidOffset === null ? line.startOffset : Math.min(invalidOffset, line.startOffset)
        if (line.terminated && corruptOffset === null) corruptOffset = line.startOffset
        continue
      }
      const own = instanteDaLinha(record)
      const instant = own ?? lastInstant
      const sessionId = String(record.sessionId ?? record.session_id ?? hash(file.path))
      const activityKey = `${file.path}:${sessionId}`
      const userTexts = conteudos(record.message).filter(
        (content) => record.message?.role === 'user' && content.type === 'text' && typeof content.text === 'string'
      )
      if (instant !== null && instant > cutMs) {
        stopOffset = line.startOffset
        stopKey = activityKey
        stopIsPrompt = userTexts.some((content) => !ativaOmni(content.text))
        break
      }
      parsedLines += 1
      if (own !== null) lastInstant = own
      const inScope = floorMs === null || instant === null || instant >= floorMs
      for (const content of userTexts) {
        if (ativaOmni(content.text)) {
          if (!registroEhSubagente(record, file.path)) activatedSessions.add(hash(sessionId))
          continue
        }
        const activity = novaAtividade(record, content, file.path, lineNumber, line.startOffset)
        if (!activity) continue
        if (!inScope) {
          beforeFloor += 1
          continue
        }
        const previous = current.get(activityKey)
        if (previous) {
          previous.complete = previous.finalAnswerLength > 0
          if (previous.complete) activities.push(previous)
        }
        current.set(activityKey, activity)
      }
      if (!inScope) continue
      aplicarLinha(current.get(activityKey), record)
    }
    let safeOffset = stopOffset ?? file.readEnd
    for (const [key, activity] of current) {
      if (file.partial) activity.complete = false
      else if (stopOffset !== null && key === stopKey) {
        // A linha depois do corte é um pedido novo: esta atividade terminou antes do corte.
        // É continuação (ferramenta, resposta): a atividade ainda não acabou.
        activity.complete = stopIsPrompt && activity.finalAnswerLength > 0
      } else {
        activity.complete = activity.finalAnswerLength > 0 && Date.parse(activity.updatedAt) <= settledBefore
      }
      if (activity.complete) activities.push(activity)
      else {
        safeOffset = Math.min(safeOffset, activity.startOffset)
        pending.push(activity)
      }
    }
    if (holdOnInvalid && invalidOffset !== null) safeOffset = Math.min(safeOffset, invalidOffset)
    if (corruptOffset !== null) {
      gaps.push({ reason: 'linha-invalida', pathFingerprint: file.pathFingerprint, unreadBytes: file.size - corruptOffset })
    }
    cursorUpdates.push({ pathFingerprint: file.pathFingerprint, offset: safeOffset, size: file.size })
    fileResults.push({ pathFingerprint: file.pathFingerprint, offset: safeOffset, invalidOffsets: fileInvalidOffsets })
    if (safeOffset > file.start) {
      intervals.push({
        key: chaveDoIntervalo(file.pathFingerprint, file.start, safeOffset),
        pathFingerprint: file.pathFingerprint,
        from: file.start,
        to: safeOffset
      })
    }
  }
  const activated = activities.filter((activity) => activatedSessions.has(hash(activity.sessionId)))
  // O cursor recua por toda atividade aberta; o fim coberto recua junto, ativada ou não.
  return {
    activities: activated,
    completedActivities: activities,
    fileResults,
    parsedLines,
    invalidLines,
    activatedSessions: activatedSessions.size,
    activatedSessionFingerprints: [...activatedSessions],
    cursorUpdates,
    intervals,
    gaps,
    pendingActivities: pending.length,
    pendingSince: pending.reduce(
      (oldest, activity) => Math.min(oldest, Date.parse(activity.startedAt)),
      Number.POSITIVE_INFINITY
    ),
    beforeFloor
  }
}

function entradaAtalho(activity) {
  const tools = activity.tools
    .map(({ name, id }) => ({
      name: name.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 80),
      id: typeof id === 'string' && id ? id : null
    }))
    .filter(({ name }) => Boolean(name))
  if (!tools.length || activity.failures.length || activity.finalAnswerLength === 0) return null
  const names = tools.map(({ name }) => name)
  const unique = names.filter((name, index) => names.indexOf(name) === index).slice(0, 12)
  const toolSet = new Set(unique.map((name) => name.toLowerCase()))
  const hasAny = (...names) => names.some((name) => toolSet.has(name.toLowerCase()))
  const delegatedAndObserved = hasAny('Agent') ||
    (hasAny('SendMessage') && hasAny('ListAgents', 'TaskOutput', 'TaskUpdate'))
  const family = delegatedAndObserved
    ? 'delegar e acompanhar uma execucao'
    : hasAny('Write', 'Edit') && hasAny('Bash', 'PowerShell')
      ? 'alterar e verificar artefatos'
      : hasAny('Read', 'Grep', 'Glob') && hasAny('Bash', 'PowerShell')
        ? 'investigar e verificar artefatos'
        : null
  if (!family) return null
  return {
    goal: family,
    baselineSteps: ['interpretar o objetivo', ...unique, 'verificar o resultado', 'reportar'],
    shortcutSteps: [...unique, 'verificar o resultado', 'reportar'],
    sessionId: activity.sessionId,
    verificationExecutionIds: tools.map(({ id }) => id).filter(Boolean).reverse(),
    scope: { type: 'user' }
  }
}

function coberturaDoCiclo(cycle, capturedLiveEvidence = []) {
  return new Set([
    ...cycle.events.map((event) => event.evidenceFingerprint),
    // EN5.3 (P12): a identidade do prompt ao vivo virou a da ocorrência; a cobertura segue pelo conteúdo
    ...cycle.events.map((event) => event.coverageFingerprint).filter(Boolean),
    ...capturedLiveEvidence
  ])
}

function promptFoiCapturado(cobertura, activity) {
  return cobertura.has(hash(`prompt:${activity.sessionId}:${hash(activity.prompt)}`))
}

function ferramentaFoiCapturada(cobertura, toolUseId) {
  return cobertura.has(hash(toolUseId))
}

function normalizarMemoria(value) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function memoriaJaCapturadaNoDia(memory, analysis, scope, activityDate) {
  return [...memory.confirmed, ...memory.candidates].some((item) =>
    item.type === analysis.type &&
    item.scope?.type === scope.type &&
    (item.scope?.id ?? null) === (scope.id ?? null) &&
    normalizarMemoria(item.text) === normalizarMemoria(analysis.text) &&
    item.evidence.some((evidence) =>
      evidence.kind === 'daily-scan-evidence' && dataLocal(evidence.recordedAt) === activityDate
    )
  )
}

// O placar da varredura não cancela o jogo: os quatro leitores assentam juntos (nenhum fica
// rodando depois que a trava sai) e, se algum rejeitar, cada falha vira degradação anotada e o
// placar fica null. O estado da varredura é salvo do mesmo jeito; sem isso, uma memória ocupada
// por outro processo no fim da passada jogava fora cursores e evidências já processadas.
// O placar é lido pelo relógio da varredura, não pelo de parede: numa varredura
// retroativa a leitura dos atalhos faz a manutenção por inatividade, e com o
// relógio de parede ela arquivava o atalho que esta mesma varredura aprendeu —
// o placar então dizia zero e o aprendizado ia para o arquivo no mesmo passo.
async function contadores(casa, now) {
  const leituras = await Promise.allSettled([
    lerMemoria(casa),
    lerFalhas(casa),
    lerAtalhos(casa, { now }),
    lerCicloOperacional(casa)
  ])
  const falhas = leituras.filter((leitura) => leitura.status === 'rejected')
  for (const falha of falhas) registrarDegradacao(casa, 'contadores.varredura', falha.reason)
  if (falhas.length > 0) return null
  const [memory, failures, shortcuts, cycle] = leituras.map((leitura) => leitura.value)
  return {
    memory: { confirmed: memory.confirmed.length, candidates: memory.candidates.length },
    failures: failures.patterns.length,
    shortcuts: shortcuts.shortcuts.length,
    operationalImprovements: cycle.improvementCandidates.length
  }
}

// Diferença entre os dois placares; sem um dos lados não existe diferença honesta para contar.
function mudancas(before, after) {
  if (before === null || after === null) return null
  return {
    confirmedMemories: after.memory.confirmed - before.memory.confirmed,
    candidateMemories: after.memory.candidates - before.memory.candidates,
    failurePatterns: after.failures - before.failures,
    shortcuts: after.shortcuts - before.shortcuts,
    operationalImprovements: after.operationalImprovements - before.operationalImprovements
  }
}

async function processarAtividade(casa, activity, cobertura) {
  const results = {
    memories: 0,
    failures: 0,
    shortcuts: 0,
    improvements: 0,
    gapsRecovered: 0,
    materializations: []
  }
  const recordMaterialization = (metadata, materialization) => {
    if (!materialization) return
    results.materializations.push({
      candidateId: metadata?.candidateId ?? materialization.candidateId ?? materialization.candidate?.id ?? null,
      destination: metadata?.destination ?? materialization.destination ?? materialization.candidate?.destination ?? null,
      candidateStatus: metadata?.candidateStatus ?? materialization.candidate?.status ?? null,
      result: materialization.result
    })
  }
  const promptCaptured = promptFoiCapturado(cobertura, activity)
  if (!promptCaptured) {
    const analyses = analisarExperiencias(activity.prompt)
    for (const analysis of analyses.filter((item) => item.result === 'validated')) {
      const useProject = activity.projectId && ['objective', 'episodic', 'semantic', 'capability'].includes(analysis.type)
      const scope = useProject ? { type: 'project', id: activity.projectId } : { type: 'user' }
      const memory = await lerMemoria(casa)
      if (memoriaJaCapturadaNoDia(memory, analysis, scope, dataLocal(activity.startedAt))) continue
      // EN5.4 (M1, M10): a varredura relê a transcrição; é fonte não verificada e nunca confirma. O ID de
      // ocorrência é o mesmo do hook para o mesmo prompt, então o evento que o hook já gravou não soma.
      const stored = await registrarMemoriaAnalisada(casa, {
        ...analysis,
        scope,
        source: 'daily-activity-scan-v1',
        evidenceKind: 'daily-scan-evidence',
        unverifiedSource: true,
        occurrence: ocorrenciaDoPrompt(activity.sessionId, activity.prompt, activity.promptId)
      })
      if (stored.memory) results.memories += 1
    }

    const promptObservation = await observarPrompt(casa, {
      session_id: activity.sessionId,
      cwd: activity.cwd,
      prompt: activity.prompt,
      origin: activity.origin
    })
    results.failures += promptObservation.corrections.length
    results.improvements += promptObservation.corrections.length
    for (const correction of promptObservation.corrections) {
      recordMaterialization(correction, correction.materialization)
    }
    results.gapsRecovered += 1
  }

  for (const failure of activity.failures) {
    if (ferramentaFoiCapturada(cobertura, failure.toolUseId)) continue
    const observed = await observarFerramenta(casa, {
      hook_event_name: 'PostToolUseFailure',
      session_id: activity.sessionId,
      cwd: activity.cwd,
      tool_use_id: failure.toolUseId,
      tool_name: failure.toolName,
      tool_input_family: failure.toolInputFamily,
      error: failure.error
    })
    if (observed.failure?.pattern) results.failures += 1
    recordMaterialization(observed, observed.materialization)
    results.gapsRecovered += 1
  }

  const shortcutInput = entradaAtalho(activity)
  if (shortcutInput) {
    let learned = null
    for (const executionId of shortcutInput.verificationExecutionIds) {
      const candidate = await registrarObservacaoAtalho(casa, {
        goal: shortcutInput.goal,
        baselineSteps: shortcutInput.baselineSteps,
        shortcutSteps: shortcutInput.shortcutSteps,
        sessionId: shortcutInput.sessionId,
        executionId,
        scope: shortcutInput.scope
      }, {
        // A varredura deriva o atalho do mesmo pedido que originou a ação. O
        // hash do pedido liga essa prova histórica ao turno real sem guardar a
        // conversa nem aceitar uma ação genérica de outra solicitação.
        sourceRequestFingerprint: fingerprintObjetivo(activity.prompt)
      })
      if (candidate.result === 'unverified-action') continue
      learned = candidate
      break
    }
    if (!learned) return results
    if (learned.shortcut) results.shortcuts += 1
    if (learned.result === 'validated') {
      const improvement = await proporMelhoriaOperacional(casa, {
        category: 'verified-daily-procedure',
        destination: 'procedure',
        statement: `Consolidar o procedimento verificado para: ${shortcutInput.goal}`
      })
      if (improvement.candidate) results.improvements += 1
      if (improvement.candidate?.status === 'ready') {
        const materialization = await materializarMelhoriaComBaselineConfigurada(casa, improvement.candidate.id)
        recordMaterialization({
          candidateId: improvement.candidate.id,
          destination: improvement.candidate.destination,
          candidateStatus: materialization.candidate?.status ?? improvement.candidate.status
        }, materialization)
      }
    }
  }
  return results
}

// Quem chama só pode baixar os limites do contrato, nunca subir (diagnóstico e testes).
function limitesEfetivos(policy, limits = {}) {
  const menor = (doContrato, pedido) => (Number.isInteger(pedido) && pedido > 0 ? Math.min(doContrato, pedido) : doContrato)
  return {
    maximumFilesPerScan: menor(policy.maximumFilesPerScan, limits?.maximumFilesPerScan),
    maximumBytesPerScan: menor(policy.maximumBytesPerScan, limits?.maximumBytesPerScan),
    maximumHistoricalBytesPerScan: menor(policy.coverage.historicalRecovery.maximumBytesPerScan, limits?.maximumHistoricalBytesPerScan)
  }
}

// Completo exige: fonte disponível, nenhuma lacuna (vista agora ou herdada de antes) e, quando há
// trecho herdado, a recuperação histórica reconciliada.
function resultadoDaCobertura(listed, gaps, { historicalPending = false, bytes = listed.totalBytes } = {}) {
  if (listed.unavailable) return 'unavailable'
  if (gaps.length || historicalPending) return 'partial'
  if (bytes === 0) return 'no-new-work'
  return 'completed'
}

function atividadesPorDia(activities) {
  const porDia = {}
  for (const activity of activities) {
    const day = dataLocal(activity.startedAt)
    porDia[day] = (porDia[day] ?? 0) + 1
  }
  return Object.fromEntries(Object.entries(porDia).sort(([a], [b]) => a.localeCompare(b)))
}

function estadoDaFonteFora(listed) {
  return listed.unavailable?.reason === 'fonte-sem-acesso' ? 'inacessivel' : 'fonte-ausente'
}

function mudarEstado(item, state, at, detail = null) {
  if (item.state !== state) {
    item.state = state
    item.stateSince = at
  }
  item.detail = detail
}

// Decide quanto do trecho herdado esta varredura relê, com o que sobrou do orçamento da varredura e
// nunca além do teto histórico do contrato. O que não cabe fica pendente (não é lido no hook). Arquivo
// que sumiu, ficou sem acesso ou encolheu abaixo do trecho herdado não reconcilia: fica com estado.
function planejarRecuperacao(entry, listed, budget, floorMs, at) {
  const segments = []
  const deferred = []
  let bytes = 0
  if (!entry || entry.status === 'nao-se-aplica') return { segments, deferred, bytes }
  let bytesLeft = budget.bytes
  let filesLeft = budget.files
  const ordem = (file) => {
    const candidate = listed.byFingerprint.get(file.pathFingerprint)
    return candidate ? -Date.parse(candidate.modifiedAt) : Number.POSITIVE_INFINITY
  }
  const abertos = entry.files.filter((file) => !ESTADOS_FINAIS_DO_HISTORICO.has(file.state)).sort((a, b) => ordem(a) - ordem(b))
  for (const file of abertos) {
    if (listed.unavailable) {
      mudarEstado(file, estadoDaFonteFora(listed), at, listed.unavailable.reason)
      continue
    }
    if (listed.denied.has(file.pathFingerprint)) {
      mudarEstado(file, 'inacessivel', at, 'sem-acesso')
      continue
    }
    const candidate = listed.byFingerprint.get(file.pathFingerprint)
    if (!candidate) {
      mudarEstado(file, 'fonte-ausente', at, 'fora-da-listagem')
      continue
    }
    if (candidate.size < file.until) {
      mudarEstado(file, 'fonte-ausente', at, 'arquivo-menor-que-o-trecho-herdado')
      continue
    }
    // EN5.12c: mtime não é prova. Arquivo parado desde antes do piso também é relido; o piso é aplicado
    // linha a linha (beforeFloor), pelo instante de cada registro.
    const unreadBytes = file.until - file.next
    const aguardando = file.next > 0 ? 'em-recuperacao' : 'pendente'
    if (unreadBytes === 0) {
      mudarEstado(file, 'reconciliado', at)
      continue
    }
    if (filesLeft <= 0 || bytesLeft <= 0) {
      deferred.push({ reason: filesLeft <= 0 ? 'limite-de-arquivos' : 'limite-de-bytes', pathFingerprint: file.pathFingerprint, unreadBytes })
      mudarEstado(file, aguardando, at)
      continue
    }
    const allotted = Math.min(unreadBytes, bytesLeft)
    segments.push({
      path: candidate.path,
      size: candidate.size,
      modifiedAt: candidate.modifiedAt,
      pathFingerprint: file.pathFingerprint,
      start: file.next,
      readEnd: file.next + allotted,
      partial: allotted < unreadBytes,
      unreadBytes,
      historical: file
    })
    bytesLeft -= allotted
    filesLeft -= 1
    bytes += allotted
    if (allotted < unreadBytes) {
      deferred.push({ reason: 'limite-de-bytes', pathFingerprint: file.pathFingerprint, unreadBytes: unreadBytes - allotted })
    }
  }
  return { segments, deferred, bytes }
}

// Fecha o que o replay leu. Fatia cortada pelo orçamento: o próximo replay retoma do offset seguro
// (linha inteira; atividade aberta recua até o pedido). Fatia que chegou ao offset herdado: o arquivo
// reconcilia; atividade aberta na fronteira (pedido antes, resposta depois) passa à cobertura nova,
// cujo cursor recua até o pedido; a evidência processada impede duplicar.
function concluirRecuperacao(entry, segments, fileResults, cursors, scanId, at) {
  const porArquivo = new Map(fileResults.map((item) => [item.pathFingerprint, item]))
  const intervals = []
  let handedOver = 0
  for (const segment of segments) {
    const file = segment.historical
    const lido = porArquivo.get(segment.pathFingerprint)
    const offset = lido?.offset ?? segment.start
    const limite = segment.partial ? Math.max(file.next, offset) : file.until
    file.invalidLines += (lido?.invalidOffsets ?? []).filter((item) => item < limite).length
    file.lastScanId = scanId
    if (offset > segment.start) intervals.push({ pathFingerprint: segment.pathFingerprint, from: segment.start, to: offset })
    if (segment.partial) {
      file.next = Math.max(file.next, offset)
      mudarEstado(file, file.next > 0 ? 'em-recuperacao' : 'pendente', at)
      continue
    }
    if (offset < file.until) {
      const cursor = cursors.get(segment.pathFingerprint)
      if (!cursor || cursor.offset > offset) {
        cursors.set(segment.pathFingerprint, { pathFingerprint: segment.pathFingerprint, offset, size: segment.size })
      }
      file.handedOverAt = offset
      handedOver += 1
    }
    file.next = file.until
    if (file.invalidLines > 0) mudarEstado(file, 'reconciliado-com-ressalva', at, 'linhas-invalidas')
    else mudarEstado(file, 'reconciliado', at, offset < file.until ? 'atividade-aberta-passou-a-cobertura-nova' : null)
  }
  if (entry && entry.status !== 'nao-se-aplica') {
    entry.status = situacaoDoHistorico(entry)
    entry.reconciledAt = entry.status !== 'nao-comprovada' ? entry.reconciledAt ?? at : null
  }
  return { intervals, handedOver }
}

// Lacunas abertas: as vistas nesta varredura e, das anteriores, as que não puderam ser conferidas.
// Lacuna de arquivo (ou pasta) que sumiu da listagem ou ficou sem acesso não some: fica com estado e
// data. Só sai quando o arquivo volta à listagem sem a lacuna (resolvida) ou quando é arquivada.
function registrarLacunas(store, observadas, listed, at) {
  const conhecidas = new Map(store.coverage.openGaps.map((gap) => [gap?.key, gap]))
  const abertas = observadas.map((gap) => {
    const key = hash(`${SOURCE}|${gap.reason}|${gap.pathFingerprint ?? ''}`)
    const anterior = conhecidas.get(key)
    return {
      key,
      source: SOURCE,
      ...gap,
      state: 'aberta',
      stateSince: anterior?.state === 'aberta' ? anterior.stateSince : at,
      firstSeenAt: anterior?.firstSeenAt ?? at,
      lastSeenAt: at
    }
  })
  const vistas = new Set(abertas.map((gap) => gap.key))
  const carried = []
  const resolved = []
  for (const gap of store.coverage.openGaps) {
    if (!gap || vistas.has(gap.key)) continue
    const fp = gap.pathFingerprint ?? null
    let state = null
    if (fp !== null) {
      if (listed.unavailable) state = estadoDaFonteFora(listed)
      else if (listed.denied.has(fp)) state = 'inacessivel'
      else if (!listed.seen.has(fp)) state = 'fonte-ausente'
    }
    if (state === null) {
      resolved.push({ key: gap.key, reason: gap.reason, pathFingerprint: fp, state: gap.state, firstSeenAt: gap.firstSeenAt, resolvedAt: at })
      continue
    }
    carried.push({ ...gap, state, stateSince: gap.state === state ? gap.stateSince : at, lastCheckedAt: at })
  }
  store.coverage.openGaps = [...abertas, ...carried]
  return { carried, resolved }
}

// Atualiza, por fonte, o fim coberto comprovado (só avança com resultado sem lacuna e com o histórico
// reconciliado), o fim da cobertura nova (o que a v3 leu desde o cursor, sem lacuna), os dois atrasos,
// a situação do histórico e a indisponibilidade (desde a primeira falta).
function registrarCobertura(store, { result, newResult, scanId, coveredUntilRun, newCoveredUntilRun, historicalCoverage, listed, now }) {
  const at = now.toISOString()
  let source = store.coverage.sources.find((item) => item?.source === SOURCE)
  if (!source) {
    source = { source: SOURCE, coveredUntil: null, lagMs: null, lastResult: null, lastScanId: null, unavailableSince: null, unavailableReason: null }
    store.coverage.sources.push(source)
  }
  if (result === 'unavailable') {
    source.unavailableSince ??= at
    source.unavailableReason = listed.unavailable.reason
  } else {
    source.unavailableSince = null
    source.unavailableReason = null
  }
  const avancar = (anteriorIso, run) => {
    const anterior = Date.parse(anteriorIso ?? '')
    return new Date(Number.isFinite(anterior) ? Math.max(anterior, run) : run).toISOString()
  }
  if (coveredUntilRun !== null) source.coveredUntil = avancar(source.coveredUntil, coveredUntilRun)
  if (newCoveredUntilRun !== null) source.newCoveredUntil = avancar(source.newCoveredUntil, newCoveredUntilRun)
  source.newCoveredUntil ??= null
  source.lastResult = result
  source.lastNewResult = newResult
  source.historicalCoverage = historicalCoverage
  source.lastScanId = scanId
  source.lagMs = source.coveredUntil ? Math.max(0, now.getTime() - Date.parse(source.coveredUntil)) : null
  source.newLagMs = source.newCoveredUntil ? Math.max(0, now.getTime() - Date.parse(source.newCoveredUntil)) : null
  return source
}

function contarPor(lista, campo) {
  const contagem = {}
  for (const item of lista) contagem[item?.[campo]] = (contagem[item?.[campo]] ?? 0) + 1
  return contagem
}

// Leitura para consulta (lerEstadoVarredura, cli estado/varreduras): separa o fim coberto
// comprovado, a cobertura nova e a recuperação histórica. Sem texto bruto nem caminho.
export function resumoDaCobertura(store) {
  const coverage = store?.coverage
  if (!coverage || typeof coverage !== 'object') return null
  const source = (Array.isArray(coverage.sources) ? coverage.sources : []).find((item) => item?.source === SOURCE) ?? null
  const entry = (Array.isArray(coverage.historical) ? coverage.historical : []).find((item) => item?.source === SOURCE) ?? null
  const files = Array.isArray(entry?.files) ? entry.files : []
  const abertos = files.filter((file) => !ESTADOS_FINAIS_DO_HISTORICO.has(file?.state))
  const gaps = Array.isArray(coverage.openGaps) ? coverage.openGaps : []
  const status = entry ? situacaoDoHistorico(entry) : 'nao-se-aplica'
  const proven = SITUACOES_COMPROVADAS.has(status)
  const comLinhaInvalida = files.filter((file) => (file?.invalidLines ?? 0) > 0)
  return {
    source: SOURCE,
    // EN5.12c: o fim coberto só aparece como comprovado quando o histórico está comprovado. Sem isso
    // (pendente, com ressalva, ou v3 legado com fronteira anterior ao replay), ele sai como alegado.
    provenCoverage: {
      proven,
      coveredUntil: proven ? source?.coveredUntil ?? null : null,
      lagMs: proven ? source?.lagMs ?? null : null,
      claimedCoveredUntil: source?.coveredUntil ?? null,
      lastResult: source?.lastResult ?? null
    },
    newCoverage: {
      coveredUntil: source?.newCoveredUntil ?? null,
      lagMs: source?.newLagMs ?? null,
      lastResult: source?.lastNewResult ?? null
    },
    historicalRecovery: {
      status,
      proven,
      reservation: {
        archivedFiles: files.filter((file) => file?.state === 'arquivado').length,
        filesWithInvalidLines: comLinhaInvalida.length,
        invalidLines: comLinhaInvalida.reduce((total, file) => total + file.invalidLines, 0)
      },
      origin: entry?.origin ?? null,
      since: entry?.since ?? null,
      reconciledAt: entry?.reconciledAt ?? null,
      files: files.length,
      pendingFiles: abertos.length,
      pendingBytes: abertos.reduce((total, file) => total + Math.max(0, (file.until ?? 0) - (file.next ?? 0)), 0),
      byState: contarPor(files, 'state')
    },
    openGaps: { total: gaps.length, byState: contarPor(gaps, 'state'), byReason: contarPor(gaps, 'reason') },
    archivedGaps: Array.isArray(coverage.archivedGaps) ? coverage.archivedGaps.length : 0
  }
}

const MAXIMO_DE_ARQUIVADAS = 1000

// Saída explícita de uma lacuna aberta (ou de um arquivo do trecho herdado que não reconcilia): vai
// para `archivedGaps` com motivo e data, nunca some calada. Sem motivo não arquiva.
export async function arquivarLacunaDaVarredura(casa, { key, motivo, now = new Date() } = {}) {
  if (!/^[a-f0-9]{64}$/.test(key ?? '')) throw new Error('A chave da lacuna precisa ser um SHA-256.')
  const archiveReason = textoSeguro(motivo, 300)
  if (!archiveReason) throw new Error('Arquivar uma lacuna exige um motivo (sem segredo).')
  const release = await travar(casa)
  try {
    const { store, degraded } = await carregar(casa)
    if (degraded) return { result: 'unavailable', reason: degraded.reason }
    const archivedAt = agora(now)
    const coverage = store.coverage
    let archived = null
    const gap = coverage.openGaps.find((item) => item?.key === key)
    if (gap) {
      coverage.openGaps = coverage.openGaps.filter((item) => item !== gap)
      archived = { kind: 'lacuna', ...gap, archivedAt, archiveReason }
    } else {
      for (const entry of coverage.historical) {
        const file = entry.files.find((item) => item?.key === key && item.state !== 'arquivado')
        if (!file) continue
        // EN5.12c: arquivar encerra a pendência com justificativa, não prova cobertura. O arquivo fica
        // na lista, em estado final `arquivado`, e a situação vira reconciliada-com-ressalva.
        archived = { kind: 'historico', source: entry.source, ...file, archivedAt, archiveReason }
        file.stateBeforeArchive = file.state
        file.archivedAt = archivedAt
        file.archiveReason = archiveReason
        mudarEstado(file, 'arquivado', archivedAt, 'irrecuperavel')
        entry.status = situacaoDoHistorico(entry)
        entry.reconciledAt = entry.status !== 'nao-comprovada' ? entry.reconciledAt ?? archivedAt : null
        break
      }
    }
    if (!archived) return { result: 'not-found' }
    coverage.archivedGaps = [...coverage.archivedGaps, archived].slice(-MAXIMO_DE_ARQUIVADAS)
    await salvar(casa, store)
    return { result: 'archived', archived }
  } finally {
    await release()
  }
}

export async function varrerAtividadesDoDia(casa, {
  date = dataLocal(),
  projectsRoot = join(homedir(), '.claude', 'projects'),
  force = false,
  automatic = false,
  now = new Date(),
  limits = {}
} = {}) {
  const targetDate = validarData(date)
  const root = resolve(projectsRoot)
  const policy = await contrato()
  const release = await travar(casa)
  try {
    const { store, discardedCursors, degraded } = await carregar(casa)
    // Leitura explícita e degradada: nada é varrido nem gravado (cursor e estado da raiz instalada
    // ficam como estão). A próxima execução na raiz certa cobre desde o cursor.
    if (degraded) {
      return { result: 'unavailable', date: targetDate, reason: degraded.reason, storeSchemaVersion: degraded.schemaVersion }
    }
    if (automatic && !force && store.lastAutomaticCheckAt) {
      const elapsed = now.getTime() - Date.parse(store.lastAutomaticCheckAt)
      if (elapsed < policy.automaticIntervalMinutes * 60_000) {
        return { result: 'not-due', date: targetDate, nextCheckInMinutes: Math.ceil((policy.automaticIntervalMinutes * 60_000 - elapsed) / 60_000) }
      }
    }
    if (automatic) store.lastAutomaticCheckAt = now.toISOString()
    // Corte: o fim do dia pedido, nunca depois de agora. Piso: definido uma vez (primeiro dia varrido
    // ou primeiro dia que a v2 varreu) e registrado em cada varredura.
    const cutMs = Math.min(now.getTime(), fimDoDiaLocal(targetDate).getTime())
    if (store.coverage.floor === null) store.coverage.floor = inicioDoDiaLocal(targetDate).toISOString()
    const floorMs = Date.parse(store.coverage.floor)
    const before = await contadores(casa, now)
    // EN5.15 (Q24): o auditor do Desktop saiu do caminho ativo. O Desktop foi aposentado na 0.36.0 e a
    // fonte está parada; o módulo legado do auditor saiu no G6 (P12, sem chamador) e os candidatos já
    // gravados (sourceRef desktop-audit) continuam legíveis no ciclo, sem regravação.
    const cycle = await lerCicloOperacional(casa)
    const activated = new Set([
      ...store.activatedSessionFingerprints,
      ...cycle.sessions.map((session) => session.sessionFingerprint)
    ])
    const cursors = new Map(store.fileCursors.map((item) => [item.pathFingerprint, item]))
    const effective = limitesEfetivos(policy, limits)
    const listed = await listarJsonl(root, effective, cursors, ultimosIntervalos(store.scans))
    const at = now.toISOString()
    const scanId = `daily-scan-${randomUUID()}`
    // EN5.12b: o trecho herdado do v2 é relido com o que sobra do orçamento da cobertura nova, até o
    // teto histórico do contrato. O corte do replay é agora: tudo ali já foi escrito.
    const historicalEntry = store.coverage.historical.find((item) => item?.source === SOURCE) ?? null
    const plano = planejarRecuperacao(historicalEntry, listed, {
      bytes: Math.min(effective.maximumHistoricalBytesPerScan, effective.maximumBytesPerScan - listed.totalBytes),
      files: effective.maximumFilesPerScan - listed.files.length
    }, floorMs, at)
    const historico = await extrairAtividades(plano.segments, {
      cutMs: now.getTime(),
      floorMs,
      settleMinutes: policy.settleMinutes,
      now,
      initialActivated: activated,
      holdOnInvalid: false
    })
    const extracted = await extrairAtividades(listed.files, {
      cutMs,
      floorMs,
      settleMinutes: policy.settleMinutes,
      now,
      initialActivated: historico.activatedSessionFingerprints
    })
    // A ativação vale nos dois trechos: sessão ativada no herdado vale no novo e vice-versa.
    const ativadas = new Set(extracted.activatedSessionFingerprints)
    const ativada = (activity) => ativadas.has(hash(activity.sessionId))
    const newActivities = extracted.completedActivities.filter(ativada)
    const historicalActivities = historico.completedActivities.filter(ativada)
    const processed = new Set(store.processedEvidence)
    const pendingByEvidence = new Map()
    const historicalEvidence = new Set()
    for (const [activity, deHistorico] of [
      ...newActivities.map((item) => [item, false]),
      ...historicalActivities.map((item) => [item, true])
    ]) {
      if (!processed.has(activity.evidence) && !pendingByEvidence.has(activity.evidence)) {
        pendingByEvidence.set(activity.evidence, activity)
        if (deHistorico) historicalEvidence.add(activity.evidence)
      }
    }
    const pending = [...pendingByEvidence.values()]
    const liveCoverage = await lerCoberturaAoVivo(casa)
    const coverage = coberturaDoCiclo(cycle, [...store.capturedLiveEvidence, ...liveCoverage])
    const observationTotals = {
      memories: 0,
      failures: 0,
      shortcuts: 0,
      improvements: 0,
      gapsRecovered: 0,
      materializations: []
    }
    for (const activity of pending) {
      const result = await processarAtividade(casa, activity, coverage)
      for (const key of ['memories', 'failures', 'shortcuts', 'improvements', 'gapsRecovered']) {
        observationTotals[key] += result[key]
      }
      observationTotals.materializations.push(...result.materializations)
      processed.add(activity.evidence)
    }
    store.processedEvidence = [...processed].slice(-policy.maximumProcessedEvidence)
    store.activatedSessionFingerprints = extracted.activatedSessionFingerprints.slice(-policy.maximumProcessedEvidence)
    // O cursor avança no mesmo arquivo e na mesma escrita atômica do resultado (salvar abaixo).
    for (const cursor of extracted.cursorUpdates) cursors.set(cursor.pathFingerprint, cursor)
    // Depois do cursor novo: atividade aberta na fronteira do trecho herdado recua o cursor até o pedido.
    const recuperacao = concluirRecuperacao(historicalEntry, plano.segments, historico.fileResults, cursors, scanId, at)
    store.fileCursors = [...cursors.values()].slice(-policy.maximumProcessedEvidence)
    const gaps = [...listed.gaps, ...extracted.gaps]
    const observadas = listed.unavailable
      ? [{ reason: listed.unavailable.reason, pathFingerprint: null, unreadBytes: null }]
      : gaps
    const { carried, resolved } = registrarLacunas(store, observadas, listed, at)
    const historicalCoverage = historicalEntry ? situacaoDoHistorico(historicalEntry) : 'nao-se-aplica'
    const newResult = resultadoDaCobertura(listed, [...gaps, ...carried])
    const result = resultadoDaCobertura(listed, [...gaps, ...carried], {
      historicalPending: historicalCoverage === 'nao-comprovada',
      bytes: listed.totalBytes + plano.bytes
    })
    const semLacuna = (value) => value === 'completed' || value === 'no-new-work'
    const coveredUntilRun = semLacuna(result)
      ? Math.min(cutMs, extracted.pendingSince, historico.pendingSince)
      : null
    const newCoveredUntilRun = semLacuna(newResult) ? Math.min(cutMs, extracted.pendingSince) : null
    const source = registrarCobertura(store, { result, newResult, scanId, coveredUntilRun, newCoveredUntilRun, historicalCoverage, listed, now })
    const after = await contadores(casa, now)
    const materializationByResult = {}
    for (const item of observationTotals.materializations) {
      materializationByResult[item.result] = (materializationByResult[item.result] ?? 0) + 1
    }
    const observations = {
      memories: observationTotals.memories,
      failures: observationTotals.failures,
      shortcuts: observationTotals.shortcuts,
      improvements: observationTotals.improvements,
      gapsRecovered: observationTotals.gapsRecovered,
      materializations: {
        attempted: observationTotals.materializations.length,
        byResult: materializationByResult,
        candidates: observationTotals.materializations
      }
    }
    const activitiesFound = newActivities.length + historicalActivities.length
    const scan = {
      id: scanId,
      date: targetDate,
      source: SOURCE,
      result,
      files: listed.files.length,
      bytes: listed.totalBytes,
      parsedLines: extracted.parsedLines,
      invalidLines: extracted.invalidLines,
      activatedSessions: extracted.activatedSessions,
      activitiesFound,
      activitiesProcessed: pending.length,
      activitiesAlreadyKnown: activitiesFound - pending.length,
      observations,
      before,
      after,
      changes: mudancas(before, after),
      // V36: por execução e por fonte, o escopo (corte e piso), o intervalo lido de cada arquivo, as
      // lacunas com motivo, a indisponibilidade, o fim coberto e o atraso. Sem texto bruto.
      // EN5.12b: `newResult`/`newCoveredUntil` são só a cobertura nova; `historical` é o replay do
      // trecho herdado; `persistedGaps` são lacunas anteriores que não puderam ser conferidas.
      coverage: {
        method: COVERAGE_METHOD,
        cut: new Date(cutMs).toISOString(),
        floor: store.coverage.floor,
        coveredUntil: coveredUntilRun === null ? null : new Date(coveredUntilRun).toISOString(),
        lagMs: source.lagMs,
        newResult,
        newCoveredUntil: newCoveredUntilRun === null ? null : new Date(newCoveredUntilRun).toISOString(),
        intervals: extracted.intervals,
        gaps,
        persistedGaps: carried,
        resolvedGaps: resolved,
        unavailable: listed.unavailable,
        recoveredCursors: listed.recovered,
        discardedCursors,
        pendingActivities: extracted.pendingActivities,
        beforeFloor: extracted.beforeFloor,
        activitiesByDay: atividadesPorDia(newActivities),
        historical: {
          status: historicalCoverage,
          origin: historicalEntry?.origin ?? null,
          files: plano.segments.length,
          bytes: plano.bytes,
          intervals: recuperacao.intervals,
          deferred: plano.deferred,
          handedOver: recuperacao.handedOver,
          parsedLines: historico.parsedLines,
          invalidLines: historico.invalidLines,
          beforeFloor: historico.beforeFloor,
          activitiesFound: historicalActivities.length,
          activitiesProcessed: historicalEvidence.size,
          activitiesByDay: atividadesPorDia(historicalActivities.filter((item) => historicalEvidence.has(item.evidence))),
          byState: contarPor(historicalEntry?.files ?? [], 'state')
        }
      },
      rawConversationStored: false,
      completedAt: now.toISOString()
    }
    store.scans = [...store.scans, scan].slice(-policy.maximumScanHistory)
    await salvar(casa, store)
    // Os .md da memória do Claude Code entram no omni.db depois do estado da varredura salvo:
    // falha aqui vira degradação anotada e nunca desfaz a varredura (plano 2 da F1). A pasta é a
    // da casa, não a projectsRoot: a origem dos JSONL pode ser outra (diagnóstico, --origem) e
    // não pode redirecionar a projeção.
    let documentos
    try {
      documentos = await reconciliarDocumentosMd(casa)
    } catch (erro) {
      registrarDegradacao(casa, 'documentos.varredura', erro)
      documentos = { resultado: 'degradada' }
    }
    // Os estados de learning/ e feedback/ entram no omni.db depois dos documentos (plano 3 da F1):
    // a varredura importa os p2 que nenhum dono carregou e acompanha os dois espelhos. Sem
    // try/catch: reconciliarEstados degrada cada estado no próprio try e não rejeita.
    const estados = await reconciliarEstados(casa)
    return { result, scan, documentos, estados }
  } finally {
    await release()
  }
}
