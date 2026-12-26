import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import { acquireLocalFileLock } from '../dist/adapters/local-json/node-local-file-lock.js'
import { arquivoDoBanco, comBancoDaCasa, registrarDegradacao, sha256, sqliteDisponivel } from './casa/banco.mjs'
import {
  ARQUIVO_MEMORIA,
  ingerirMemoria,
  lerMemoriaDoBanco,
  salvarMemoria,
  shaDaMemoriaNoBanco,
  textoDaMemoria
} from './casa/loja-memoria.mjs'
import { escreverAtomico, lerSeExistir, situacaoDaProjecao } from './casa/projecao.mjs'

export const MEMORY_SCHEMA_VERSION = 4
export const MEMORY_GC_POLICY_VERSION = 1

const MAX_CANDIDATES = 100
const MEMORY_TYPES = new Set(['preference', 'episodic', 'semantic', 'procedural', 'objective', 'capability'])
const SCOPE_TYPES = new Set(['user', 'project', 'task', 'environment'])
const VALIDATION_STATUS = new Set(['pending', 'validated', 'confirmed'])
const ARCHIVE_ACTIONS = new Set([
  'expired',
  'stale-candidate',
  'capacity',
  'discarded',
  'obsolete',
  'updated',
  'consolidated'
])
const GC_CONTRACT = new URL('../contratos/memoria/garbage-collection.json', import.meta.url)

function memoriaVazia(agora = new Date().toISOString()) {
  return {
    schemaVersion: MEMORY_SCHEMA_VERSION,
    store: {
      id: 'omni-local-memory',
      createdAt: agora,
      updatedAt: agora,
      lastMigrationAt: null,
      lastMaintenanceAt: null
    },
    confirmed: [],
    candidates: [],
    archive: []
  }
}

export function casaDoOmni(env = process.env) {
  if (env.OMNI_HOME) return resolve(env.OMNI_HOME)
  if (env.APPDATA) return join(env.APPDATA, 'omni')
  return join(homedir(), '.omni')
}

export function caminhoDaMemoria(casa) {
  if (!isAbsolute(casa)) throw new Error('A casa da memória precisa ser um caminho absoluto.')
  return join(casa, 'memory', 'memory.json')
}

function normalizar(texto) {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function pareceConterSegredo(texto) {
  const formatos = [
    /\bsk-(?:ant-)?[a-z0-9_-]{20,}\b/i,
    /\bgh[pousr]_[a-z0-9]{20,}\b/i,
    /\bAKIA[A-Z0-9]{16}\b/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
    /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b/i,
    /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:]+:[^\s@]+@/i
  ]
  if (formatos.some((padrao) => padrao.test(texto))) return true
  return /\b(?:senha|password|token|secret|api[_ -]?key|chave)\b\s*(?:é|e|:|=)\s*["']?[^\s,;"']{12,}/i.test(texto)
}

function registroValido(item, status) {
  const scopeValid =
    item?.scope &&
    SCOPE_TYPES.has(item.scope.type) &&
    (item.scope.type === 'user' || (typeof item.scope.id === 'string' && item.scope.id.length > 0))
  const projectValid =
    item?.scope?.type === 'project'
      ? item.projectId === item.scope.id
      : item?.projectId === null
  const dateOrNull = (value) => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)))
  return Boolean(
    item &&
      typeof item === 'object' &&
      typeof item.id === 'string' &&
      typeof item.text === 'string' &&
      item.text.length > 0 &&
      MEMORY_TYPES.has(item.type) &&
      item.status === status &&
      scopeValid &&
      projectValid &&
      typeof item.confidence === 'number' &&
      item.confidence >= 0 &&
      item.confidence <= 1 &&
      typeof item.importance === 'number' &&
      item.importance >= 0 &&
      item.importance <= 1 &&
      Number.isInteger(item.occurrences) &&
      item.occurrences >= 1 &&
      item.validation &&
      VALIDATION_STATUS.has(item.validation.status) &&
      Array.isArray(item.validation.reasons) &&
      item.validation.reasons.every((reason) => typeof reason === 'string') &&
      Array.isArray(item.evidence) &&
      item.evidence.length > 0 &&
      item.evidence.every(
        (evidence) =>
          typeof evidence?.kind === 'string' &&
          typeof evidence.recordedAt === 'string' &&
          Number.isFinite(Date.parse(evidence.recordedAt))
      ) &&
      typeof item.createdAt === 'string' &&
      Number.isFinite(Date.parse(item.createdAt)) &&
      typeof item.updatedAt === 'string' &&
      Number.isFinite(Date.parse(item.updatedAt)) &&
      dateOrNull(item.lastValidatedAt) &&
      Number.isInteger(item.usageCount) &&
      item.usageCount >= 0 &&
      dateOrNull(item.expiresAt)
  )
}

function registroArquivadoValido(item) {
  return Boolean(
    item &&
      typeof item.id === 'string' &&
      item.id.startsWith('arc-') &&
      typeof item.memoryId === 'string' &&
      item.memoryId.startsWith('mem-') &&
      ARCHIVE_ACTIONS.has(item.action) &&
      typeof item.reason === 'string' &&
      item.reason.length > 0 &&
      typeof item.archivedAt === 'string' &&
      Number.isFinite(Date.parse(item.archivedAt)) &&
      (item.replacementId === null ||
        (typeof item.replacementId === 'string' && item.replacementId.startsWith('mem-'))) &&
      (registroValido(item.snapshot, 'confirmed') || registroValido(item.snapshot, 'candidate'))
  )
}

function storeValido(store) {
  return Boolean(
    store &&
      store.id === 'omni-local-memory' &&
      typeof store.createdAt === 'string' &&
      typeof store.updatedAt === 'string' &&
      (store.lastMigrationAt === null ||
        (typeof store.lastMigrationAt === 'string' && Number.isFinite(Date.parse(store.lastMigrationAt)))) &&
      (store.lastMaintenanceAt === null ||
        (typeof store.lastMaintenanceAt === 'string' && Number.isFinite(Date.parse(store.lastMaintenanceAt))))
  )
}

function validarMemoria(memoria, arquivo) {
  if (
    memoria?.schemaVersion !== MEMORY_SCHEMA_VERSION ||
    !storeValido(memoria.store) ||
    !Array.isArray(memoria.confirmed) ||
    !Array.isArray(memoria.candidates) ||
    !Array.isArray(memoria.archive) ||
    !memoria.confirmed.every((item) => registroValido(item, 'confirmed')) ||
    !memoria.candidates.every((item) => registroValido(item, 'candidate')) ||
    !memoria.archive.every(registroArquivadoValido)
  ) {
    throw new Error(`Memória fora do contrato v${MEMORY_SCHEMA_VERSION}: ${arquivo}`)
  }
}

function primeiroRegistro(memoria, fallback) {
  const timestamps = [...memoria.confirmed, ...memoria.candidates]
    .map((item) => item.createdAt)
    .filter((value) => Number.isFinite(Date.parse(value)))
    .sort()
  return timestamps[0] ?? fallback
}

function importanciaPadrao(type) {
  if (type === 'procedural' || type === 'objective') return 0.8
  if (type === 'preference' || type === 'capability') return 0.7
  return 0.5
}

function enriquecerRegistroV3(item) {
  return {
    ...item,
    projectId: item.scope?.type === 'project' ? (item.scope.id ?? null) : null,
    importance: importanciaPadrao(item.type),
    occurrences: 1,
    validation: {
      status: item.status === 'confirmed' ? 'confirmed' : 'validated',
      reasons: ['migrated-to-v3']
    }
  }
}

function migrarMemoria(memoria, arquivo, agora = new Date().toISOString()) {
  if (!memoria || typeof memoria !== 'object') throw new Error(`Memória inválida: ${arquivo}`)
  if (memoria.schemaVersion > MEMORY_SCHEMA_VERSION) {
    throw new Error(`Memória v${memoria.schemaVersion} é mais nova que este plugin.`)
  }

  let atual = memoria
  const origem = atual.schemaVersion

  if (atual.schemaVersion === 1) {
    if (!Array.isArray(atual.confirmed) || !Array.isArray(atual.candidates)) {
      throw new Error(`Memória v1 incompleta: ${arquivo}`)
    }
    atual = {
      schemaVersion: 2,
      store: {
        id: 'omni-local-memory',
        createdAt: primeiroRegistro(atual, agora),
        updatedAt: agora,
        lastMigrationAt: agora
      },
      confirmed: atual.confirmed,
      candidates: atual.candidates
    }
  }

  if (atual.schemaVersion === 2) {
    atual = {
      ...atual,
      schemaVersion: 3,
      store: { ...atual.store, updatedAt: agora, lastMigrationAt: agora },
      confirmed: atual.confirmed.map(enriquecerRegistroV3),
      candidates: atual.candidates.map(enriquecerRegistroV3)
    }
  }

  if (atual.schemaVersion === 3) {
    atual = {
      ...atual,
      schemaVersion: 4,
      store: {
        ...atual.store,
        updatedAt: agora,
        lastMigrationAt: agora,
        lastMaintenanceAt: null
      },
      archive: []
    }
  }

  validarMemoria(atual, arquivo)
  return { memory: atual, migratedFrom: origem < MEMORY_SCHEMA_VERSION ? origem : null }
}

async function lerPoliticaManutencao() {
  const policy = JSON.parse(await readFile(GC_CONTRACT, 'utf8'))
  if (
    policy?.schemaVersion !== MEMORY_GC_POLICY_VERSION ||
    policy.policy !== 'memory-gc-safe-v1' ||
    !Number.isFinite(policy.automaticIntervalHours) ||
    policy.automaticIntervalHours <= 0 ||
    policy.automatic?.archiveExpired !== true ||
    policy.confirmedMemory?.neverArchiveWithoutExplicitExpiryOrOwnerDecision !== true ||
    policy.archive?.preserveFullSnapshot !== true ||
    policy.archive?.automaticPermanentDeletion !== false ||
    policy.semanticConsolidation?.automaticMerge !== false
  ) {
    throw new Error('Política de manutenção da memória fora do contrato seguro v1.')
  }
  return policy
}

function chaveDeEscopo(item) {
  return `${item.scope.type}:${item.scope.id ?? ''}`
}

function arquivar(memoria, item, action, reason, archivedAt, replacementId = null) {
  memoria.archive.push({
    id: `arc-${randomUUID()}`,
    memoryId: item.id,
    action,
    reason,
    archivedAt,
    replacementId,
    snapshot: structuredClone(item)
  })
}

function retirarAtiva(memoria, id) {
  memoria.confirmed = memoria.confirmed.filter((item) => item.id !== id)
  memoria.candidates = memoria.candidates.filter((item) => item.id !== id)
}

function consolidarDuplicatasExatas(memoria, agora) {
  const groups = new Map()
  for (const item of [...memoria.confirmed, ...memoria.candidates]) {
    const key = `${chaveDeEscopo(item)}:${item.type}:${normalizar(item.text)}`
    groups.set(key, [...(groups.get(key) ?? []), item])
  }

  const actions = []
  for (const items of groups.values()) {
    if (items.length < 2) continue
    const ordered = [...items].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'confirmed' ? -1 : 1
      return Date.parse(a.createdAt) - Date.parse(b.createdAt)
    })
    const keeper = ordered[0]
    for (const duplicate of ordered.slice(1)) {
      keeper.occurrences += duplicate.occurrences
      keeper.usageCount += duplicate.usageCount
      keeper.confidence = Math.max(keeper.confidence, duplicate.confidence)
      keeper.importance = Math.max(keeper.importance, duplicate.importance)
      keeper.updatedAt = [keeper.updatedAt, duplicate.updatedAt].sort().at(-1)
      keeper.evidence = [...keeper.evidence, ...duplicate.evidence]
        .sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt))
        .slice(-20)
      arquivar(memoria, duplicate, 'consolidated', 'exact-active-duplicate', agora, keeper.id)
      retirarAtiva(memoria, duplicate.id)
      actions.push({ memoryId: duplicate.id, action: 'consolidated', replacementId: keeper.id })
    }
  }
  return actions
}

function tokens(text) {
  return new Set(normalizar(text).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((token) => token.length > 2))
}

function similaridade(a, b) {
  const left = tokens(a)
  const right = tokens(b)
  if (!left.size || !right.size) return 0
  const intersection = [...left].filter((token) => right.has(token)).length
  const union = new Set([...left, ...right]).size
  return intersection / union
}

function detectarPropostasConsolidacao(memoria, policy) {
  const active = [...memoria.confirmed, ...memoria.candidates]
  const proposals = []
  for (let left = 0; left < active.length; left += 1) {
    for (let right = left + 1; right < active.length; right += 1) {
      const a = active[left]
      const b = active[right]
      if (a.type !== b.type || chaveDeEscopo(a) !== chaveDeEscopo(b)) continue
      if (normalizar(a.text) === normalizar(b.text)) continue
      const score = similaridade(a.text, b.text)
      if (score < policy.semanticConsolidation.similarityThreshold) continue
      proposals.push({
        memoryIds: [a.id, b.id],
        type: a.type,
        scope: a.scope,
        similarity: Math.round(score * 1000) / 1000,
        occurrences: a.occurrences + b.occurrences,
        requiresOwnerDecision: true
      })
    }
  }
  return proposals
    .sort((a, b) => b.similarity - a.similarity || b.occurrences - a.occurrences)
    .slice(0, policy.semanticConsolidation.maximumProposals)
}

function aplicarManutencaoAutomatica(memoria, policy, agora) {
  const nowMs = Date.parse(agora)
  const actions = []
  const active = [...memoria.confirmed, ...memoria.candidates]

  for (const item of active) {
    if (policy.automatic.archiveExpired && item.expiresAt !== null && Date.parse(item.expiresAt) <= nowMs) {
      arquivar(memoria, item, 'expired', 'explicit-expiration-reached', agora)
      retirarAtiva(memoria, item.id)
      actions.push({ memoryId: item.id, action: 'expired', replacementId: null })
    }
  }

  const stale = policy.automatic.staleCandidates
  if (stale.enabled) {
    const minimumAgeMs = stale.minimumAgeDays * 24 * 60 * 60 * 1000
    for (const item of [...memoria.candidates]) {
      if (
        nowMs - Date.parse(item.updatedAt) >= minimumAgeMs &&
        item.occurrences <= stale.maximumOccurrences &&
        item.importance <= stale.maximumImportance
      ) {
        arquivar(memoria, item, 'stale-candidate', 'old-low-signal-candidate', agora)
        retirarAtiva(memoria, item.id)
        actions.push({ memoryId: item.id, action: 'stale-candidate', replacementId: null })
      }
    }
  }

  if (policy.automatic.consolidateExactDuplicates) {
    actions.push(...consolidarDuplicatasExatas(memoria, agora))
  }
  return actions
}

function manutencaoVencida(memoria, policy, agora) {
  if (memoria.store.lastMaintenanceAt === null) return true
  const intervalMs = policy.automaticIntervalHours * 60 * 60 * 1000
  return Date.parse(agora) - Date.parse(memoria.store.lastMaintenanceAt) >= intervalMs
}

// Casa em SQLite (F1, §3.2 do desenho): o banco omni.db é a fonte da memória e memory.json é a
// projeção dele, reconciliada por hash a cada carga. Sem node:sqlite (Electron, Node antigo,
// OMNI_CASA_SEM_SQLITE=1) ou com o banco fora do ar, a memória segue só no arquivo, como sempre
// foi, e a falha do banco vai para degradacoes.jsonl; na volta, o banco ingere o arquivo.
//
// Invariante: toda carga e gravação de memória, desta versão e das anteriores, acontece dentro de
// memory.lock. Por isso a ingestão não confere de novo o hash do banco dentro da transação:
// ninguém mexe na memória entre a leitura do arquivo e a gravação.

function carimbo() {
  return new Date().toISOString().replace(/[^0-9]/g, '')
}

function carregamento(memory, result, { migratedFrom = null, migrationBackup = null, changed = false } = {}) {
  return { memory, result, migratedFrom, migrationBackup, changed }
}

// Interpreta o arquivo sem decidir nada: o erro volta junto, e quem decide é a reconciliação.
function interpretarMemoria(fonte, arquivo) {
  let bruta
  try {
    bruta = JSON.parse(fonte)
    return migrarMemoria(bruta, arquivo)
  } catch (erro) {
    return { erro, futura: bruta?.schemaVersion > MEMORY_SCHEMA_VERSION }
  }
}

async function guardarBackupDeMigracao(arquivo, fonte, migratedFrom) {
  if (migratedFrom === null) return null
  const backup = `${arquivo}.before-v${migratedFrom}-to-v${MEMORY_SCHEMA_VERSION}.${carimbo()}.backup`
  await writeFile(backup, fonte, { encoding: 'utf8', flag: 'wx' })
  return backup
}

// Só o arquivo, exatamente como antes do banco existir.
async function deArquivo(arquivo, fonte, lida) {
  if (fonte === null) return carregamento(memoriaVazia(), 'initialized', { changed: true })
  if (lida.erro) throw lida.erro
  const migrationBackup = await guardarBackupDeMigracao(arquivo, fonte, lida.migratedFrom)
  return carregamento(lida.memory, lida.migratedFrom === null ? 'ready' : 'migrated', {
    migratedFrom: lida.migratedFrom,
    migrationBackup,
    changed: lida.migratedFrom !== null
  })
}

// Projeção que não sai fica defasada no disco e a próxima carga reescreve; o banco já tem tudo.
function projetar(casa, arquivo, texto) {
  try {
    escreverAtomico(arquivo, texto)
  } catch (erro) {
    registrarDegradacao(casa, 'memoria.projetar', erro)
  }
}

async function carregarSemTrava(casa) {
  const arquivo = caminhoDaMemoria(casa)
  const fonte = lerSeExistir(arquivo)
  const lida = fonte === null ? null : interpretarMemoria(fonte, arquivo)
  if (!sqliteDisponivel()) return deArquivo(arquivo, fonte, lida)

  const fonteSha = fonte === null ? null : sha256(fonte)
  let estado
  try {
    estado = comBancoDaCasa(casa, 'omni', (db) => {
      const shaNoBanco = shaDaMemoriaNoBanco(db)
      const situacao = situacaoDaProjecao(db, ARQUIVO_MEMORIA, fonteSha, shaNoBanco)
      const vence = situacao === 'defasada' || situacao === 'sem-arquivo' || (situacao === 'externa' && lida.erro)
      return { situacao, bancoVazio: shaNoBanco === null, doBanco: vence ? lerMemoriaDoBanco(db) : null }
    })
  } catch (erro) {
    registrarDegradacao(casa, 'memoria.carregar', erro)
    return deArquivo(arquivo, fonte, lida)
  }

  if (estado.situacao === 'vazio') return carregamento(memoriaVazia(), 'initialized', { changed: true })
  if (estado.situacao === 'atual') {
    // Mesmo texto que o banco guarda: se não interpreta, o banco também está além deste plugin.
    if (lida.erro) throw lida.erro
    return carregamento(lida.memory, 'ready')
  }
  if (estado.situacao === 'externa' && lida.erro && (estado.bancoVazio || lida.futura)) {
    // Sem versão boa no banco, ou com arquivo de plugin mais novo: nada aqui pode decidir por ele.
    throw lida.erro
  }

  if (estado.situacao !== 'externa' || lida.erro) {
    // O banco vence. Memória do banco que este plugin não entende (versão mais nova) é erro, nunca
    // degradação: reescrever a projeção com ela apagaria o que o plugin novo gravou.
    const { memory } = migrarMemoria(estado.doBanco, arquivoDoBanco(casa, 'omni'))
    if (lida?.erro) {
      // Arquivo quebrado com banco bom: a cópia quebrada fica ao lado, para ninguém perder a edição.
      await writeFile(`${arquivo}.invalida.${carimbo()}`, fonte, { encoding: 'utf8', flag: 'wx' })
      registrarDegradacao(casa, 'memoria.arquivo-invalido', lida.erro)
    }
    projetar(casa, arquivo, textoDaMemoria(memory))
    return carregamento(memory, 'ready')
  }

  // Externa e válida: o arquivo traz o que o banco ainda não viu e é ingerido.
  const migrationBackup = await guardarBackupDeMigracao(arquivo, fonte, lida.migratedFrom)
  const opcoes = { migratedFrom: lida.migratedFrom, migrationBackup, changed: lida.migratedFrom !== null }
  const result = lida.migratedFrom === null ? 'ready' : 'migrated'
  const texto = textoDaMemoria(lida.memory)
  try {
    comBancoDaCasa(casa, 'omni', (db) => ingerirMemoria(db, lida.memory, { texto, fonteSha }))
  } catch (erro) {
    registrarDegradacao(casa, 'memoria.ingerir', erro)
    return carregamento(lida.memory, result, opcoes)
  }
  if (texto !== fonte) projetar(casa, arquivo, texto)
  return carregamento(lida.memory, result, opcoes)
}

// Escritores do mesmo processo fazem fila antes da trava de arquivo. A gravação abre o omni.db de
// forma síncrona e, sem fila, a vez de cada um consumia o prazo de 2 s dos outros com o loop
// parado. Entre processos, a trava de arquivo segue igual, com o mesmo prazo.
const filasDaTrava = new Map()

async function adquirirTrava(casa) {
  const trava = join(casa, 'memory', 'memory.lock')
  const anterior = filasDaTrava.get(trava) ?? Promise.resolve()
  let soltarVez
  const vez = new Promise((resolve) => { soltarVez = resolve })
  const cauda = anterior.then(() => vez)
  filasDaTrava.set(trava, cauda)
  const sairDaFila = () => {
    soltarVez()
    if (filasDaTrava.get(trava) === cauda) filasDaTrava.delete(trava)
  }
  await anterior
  let lock
  try {
    lock = await acquireLocalFileLock(trava, {
      acquisitionTimeoutMs: 2_000,
      retryDelayMs: 50,
      staleLockMs: 10_000,
      heartbeatMs: 2_500,
      timeoutMessage: 'A memória está ocupada por outra escrita.'
    })
  } catch (erro) {
    sairDaFila()
    throw erro
  }
  return async () => {
    try {
      await lock.release()
    } finally {
      sairDaFila()
    }
  }
}

// Banco primeiro, projeção depois. Falhou só o banco: o arquivo leva a versão e o banco ingere na
// volta. Falhou só a projeção: o banco já tem tudo e a próxima carga reescreve o arquivo. Erro
// para quem chamou só quando nenhum dos dois guardou.
async function gravar(casa, memoria) {
  const arquivo = caminhoDaMemoria(casa)
  memoria.store.updatedAt = new Date().toISOString()
  validarMemoria(memoria, arquivo)
  const texto = textoDaMemoria(memoria)
  if (!sqliteDisponivel()) {
    escreverAtomico(arquivo, texto)
    return
  }
  let falhaDoBanco = null
  try {
    comBancoDaCasa(casa, 'omni', (db) => salvarMemoria(db, memoria, texto))
  } catch (erro) {
    falhaDoBanco = erro
    registrarDegradacao(casa, 'memoria.gravar', erro)
  }
  try {
    escreverAtomico(arquivo, texto)
  } catch (erro) {
    if (falhaDoBanco !== null) throw erro
    registrarDegradacao(casa, 'memoria.projetar', erro)
  }
}

export async function prepararMemoria(casa) {
  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const agora = new Date().toISOString()
    const policy = await lerPoliticaManutencao()
    const maintenanceDue = manutencaoVencida(carregada.memory, policy, agora)
    const actions = maintenanceDue
      ? aplicarManutencaoAutomatica(carregada.memory, policy, agora)
      : []
    if (maintenanceDue) carregada.memory.store.lastMaintenanceAt = agora
    if (carregada.changed || maintenanceDue) await gravar(casa, carregada.memory)
    return {
      result: carregada.result,
      migratedFrom: carregada.migratedFrom,
      migrationBackupCreated: carregada.migrationBackup !== null,
      schemaVersion: carregada.memory.schemaVersion,
      maintenance: {
        policy: policy.policy,
        ran: maintenanceDue,
        actions
      },
      memory: carregada.memory
    }
  } finally {
    await liberar()
  }
}

export async function lerMemoria(casa) {
  return (await prepararMemoria(casa)).memory
}

export async function executarManutencaoMemoria(casa, { dryRun = false, now } = {}) {
  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const policy = await lerPoliticaManutencao()
    const agora = now ? new Date(now).toISOString() : new Date().toISOString()
    const working = dryRun ? structuredClone(carregada.memory) : carregada.memory
    const actions = aplicarManutencaoAutomatica(working, policy, agora)
    const consolidationProposals = detectarPropostasConsolidacao(working, policy)
    if (!dryRun) {
      working.store.lastMaintenanceAt = agora
      await gravar(casa, working)
    }
    return {
      result: dryRun ? 'simulated' : 'maintained',
      policy: policy.policy,
      actions,
      consolidationProposals,
      counts: {
        confirmed: working.confirmed.length,
        candidates: working.candidates.length,
        archived: working.archive.length
      },
      permanentDeletions: 0
    }
  } finally {
    await liberar()
  }
}

export async function registrarUsoMemorias(casa, ids) {
  const wanted = new Set(ids)
  if (!wanted.size) return { result: 'unchanged', updated: 0 }
  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    let updated = 0
    for (const memory of carregada.memory.confirmed) {
      if (!wanted.has(memory.id)) continue
      memory.usageCount += 1
      updated += 1
    }
    if (updated > 0 || carregada.changed) await gravar(casa, carregada.memory)
    return { result: updated > 0 ? 'updated' : 'unchanged', updated }
  } finally {
    await liberar()
  }
}

function abrirEspacoParaCandidata(memoria, agora) {
  if (memoria.candidates.length < MAX_CANDIDATES) return null
  const selected = [...memoria.candidates].sort(
    (a, b) =>
      a.importance - b.importance ||
      a.occurrences - b.occurrences ||
      Date.parse(a.updatedAt) - Date.parse(b.updatedAt)
  )[0]
  arquivar(memoria, selected, 'capacity', 'candidate-active-capacity-reached', agora)
  retirarAtiva(memoria, selected.id)
  return selected.id
}

// Contraevidência (recibo-com-veto, 10/10/2026): uma memória que o dono já descartou ou marcou
// obsoleta no passado não deve voltar a se autoconfirmar sozinha só porque reapareceu. Comparar
// por escopo+texto normalizado contra o arquivo garante que o veto do dono continua pesando.
function temContraevidencia(memoria, item) {
  const chave = `${item.scope.type}:${item.scope.id ?? ''}:${normalizar(item.text)}`
  return memoria.archive.some((registro) => {
    if (registro.action !== 'discarded' && registro.action !== 'obsolete') return false
    const snapshot = registro.snapshot
    if (!snapshot || typeof snapshot.text !== 'string') return false
    return `${snapshot.scope?.type}:${snapshot.scope?.id ?? ''}:${normalizar(snapshot.text)}` === chave
  })
}

async function registrar(casa, entrada) {
  const text = entrada.text.trim()
  if (!text) return { result: 'ignored', memory: null }
  if (pareceConterSegredo(text)) {
    return { result: 'refused', memory: null, reason: 'possible-secret' }
  }

  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const memoria = carregada.memory
    const key = `${entrada.scope.type}:${entrada.scope.id ?? ''}:${normalizar(text)}`
    const existente = [...memoria.confirmed, ...memoria.candidates].find(
      (item) => `${item.scope.type}:${item.scope.id ?? ''}:${normalizar(item.text)}` === key
    )
    if (existente) {
      if (entrada.evidenceRef && existente.evidence.some(item => item.reference === entrada.evidenceRef)) {
        return { result: 'already-recorded', memory: existente }
      }
      const agora = new Date().toISOString()
      existente.occurrences += 1
      existente.updatedAt = agora
      existente.confidence = Math.min(1, Math.max(existente.confidence, entrada.confidence) + 0.03)
      existente.importance = Math.max(existente.importance, entrada.importance ?? 0.5)
      existente.evidence = [
        ...existente.evidence,
        { kind: entrada.evidenceKind, recordedAt: agora, ...(entrada.evidenceRef ? { reference: entrada.evidenceRef } : {}) }
      ].slice(-20)

      if (entrada.status === 'confirmed' && existente.status === 'candidate') {
        memoria.candidates = memoria.candidates.filter((item) => item.id !== existente.id)
        existente.status = 'confirmed'
        existente.confidence = 1
        existente.lastValidatedAt = agora
        existente.validation = {
          status: 'confirmed',
          reasons: [...existente.validation.reasons, 'explicit-owner-confirmation']
        }
        memoria.confirmed = [...memoria.confirmed, existente]
        await gravar(casa, memoria)
        return { result: 'confirmed', memory: existente }
      }

      // Autoconfirmação por evidência repetida (recibo-com-veto, 10/10/2026): um candidato do
      // pipeline que reaparece (>= 2 ocorrências) sem contraevidência passa a confirmado e, assim,
      // a ser injetado no modelo. Antes só o comando explícito do dono confirmava um candidato;
      // agora o pipeline confirma sozinho e o chamador registra um recibo que o dono vê e pode vetar.
      if (
        entrada.autoConfirmOnReinforce === true &&
        existente.status === 'candidate' &&
        existente.occurrences >= 2 &&
        !temContraevidencia(memoria, existente)
      ) {
        memoria.candidates = memoria.candidates.filter((item) => item.id !== existente.id)
        existente.status = 'confirmed'
        existente.confidence = Math.max(0.9, existente.confidence)
        existente.lastValidatedAt = agora
        existente.validation = {
          status: 'confirmed',
          reasons: [...existente.validation.reasons, 'auto-confirmed-sufficient-evidence']
        }
        memoria.confirmed = [...memoria.confirmed, existente]
        await gravar(casa, memoria)
        return { result: 'auto-confirmed', memory: existente }
      }

      await gravar(casa, memoria)
      return { result: 'reinforced', memory: existente }
    }

    const agora = new Date().toISOString()
    const item = {
      id: `mem-${randomUUID()}`,
      type: entrada.type,
      scope: entrada.scope,
      text,
      source: entrada.source,
      status: entrada.status,
      confidence: entrada.confidence,
      importance: entrada.importance ?? importanciaPadrao(entrada.type),
      occurrences: 1,
      projectId: entrada.scope.type === 'project' ? (entrada.scope.id ?? null) : null,
      validation: entrada.validation ?? {
        status: entrada.status === 'confirmed' ? 'confirmed' : 'validated',
        reasons: []
      },
      evidence: [{ kind: entrada.evidenceKind, recordedAt: agora, ...(entrada.evidenceRef ? { reference: entrada.evidenceRef } : {}) }],
      createdAt: agora,
      updatedAt: agora,
      lastValidatedAt: entrada.status === 'confirmed' ? agora : null,
      usageCount: 0,
      expiresAt: entrada.expiresAt ?? null
    }
    if (item.status === 'confirmed') {
      memoria.confirmed = [...memoria.confirmed, item]
    } else {
      abrirEspacoParaCandidata(memoria, agora)
      memoria.candidates = [...memoria.candidates, item]
    }
    await gravar(casa, memoria)
    return { result: item.status, memory: item }
  } finally {
    await liberar()
  }
}

export function lembrarExplicitamente(casa, text, type = 'semantic', scope = { type: 'user' }) {
  return registrar(casa, {
    text,
    type,
    scope,
    source: 'explicit-plugin-command',
    status: 'confirmed',
    confidence: 1,
    // Pedido explícito do dono não pode pesar menos que a captura automática (0,75–0,8).
    importance: Math.max(importanciaPadrao(type), 0.8),
    validation: { status: 'confirmed', reasons: ['explicit-owner-request'] },
    evidenceKind: 'explicit-request'
  })
}

/**
 * Records a small, verified operational fact without treating a raw
 * conversation as durable memory.  This is intentionally narrower than the
 * owner-facing memory pipeline: callers may use it only after the runtime has
 * observed the fact itself (for example, an existing workspace successfully
 * opened by Omni).  It lets later turns act on verified context instead of
 * repeatedly asking the owner for the same route.
 */
export function registrarFatoOperacional(casa, text, {
  type = 'semantic',
  scope = { type: 'user' },
  source = 'runtime-verified-fact',
  importance = 0.82
} = {}) {
  if (!MEMORY_TYPES.has(type)) throw new Error('Tipo de fato operacional invÃ¡lido.')
  if (!String(source).startsWith('runtime-')) throw new Error('Fonte de fato operacional invÃ¡lida.')
  return registrar(casa, {
    text,
    type,
    scope,
    source,
    status: 'confirmed',
    confidence: 0.98,
    importance,
    validation: { status: 'confirmed', reasons: ['runtime-verified-fact'] },
    evidenceKind: 'runtime-verification'
  })
}

export function proporLicao(casa, text, scope = { type: 'user' }) {
  return registrar(casa, {
    text,
    type: 'procedural',
    scope,
    source: 'plugin-lesson',
    status: 'candidate',
    confidence: 0.6,
    importance: 0.8,
    validation: { status: 'validated', reasons: ['explicit-lesson-proposal'] },
    evidenceKind: 'lesson-proposal'
  })
}

export function registrarCandidataAnalisada(casa, analise) {
  return registrar(casa, {
    text: analise.text,
    type: analise.type,
    scope: analise.scope,
    source: analise.source,
    status: 'candidate',
    confidence: analise.confidence,
    importance: analise.importance,
    validation: { status: 'validated', reasons: analise.validationReasons },
    evidenceKind: analise.evidenceKind
  })
}

export function registrarMemoriaAnalisada(casa, analise) {
  const confirmada = analise.autoConfirm === true
  return registrar(casa, {
    text: analise.text,
    type: analise.type,
    scope: analise.scope,
    source: analise.source,
    status: confirmada ? 'confirmed' : 'candidate',
    confidence: confirmada ? Math.max(0.95, analise.confidence) : analise.confidence,
    importance: analise.importance,
    validation: {
      status: confirmada ? 'confirmed' : 'validated',
      reasons: analise.validationReasons
    },
    evidenceKind: analise.evidenceKind,
    // Candidato do pipeline pode se autoconfirmar ao reaparecer (>= 2 ocorrências) sem
    // contraevidência; o recibo-com-veto deixa isso visível e reversível para o dono.
    autoConfirmOnReinforce: true
  })
}

/** Validated, attributed learning is usable immediately; it never grants authority. */
export function registrarAprendizado(casa, { text, type = 'procedural', scope, reference, reasons, expiresAt = null }) {
  if (!/^[a-f0-9]{64}$/.test(reference || '') || !Array.isArray(reasons) || !reasons.length) throw new Error('Aprendizado sem proveniencia.')
  if (!['procedural', 'episodic', 'semantic'].includes(type) || !scope || !SCOPE_TYPES.has(scope.type)) throw new Error('Escopo de aprendizado invalido.')
  return registrar(casa, {
    text, type, scope, source: 'runtime-attributed-learning-v1', status: 'confirmed',
    confidence: 0.85, importance: 0.82, expiresAt,
    validation: { status: 'confirmed', reasons: ['automatic-useful-learning', 'not-an-authority-grant', ...reasons] },
    evidenceKind: 'attributed-learning', evidenceRef: reference
  })
}

export async function decidirCandidata(casa, id, decision) {
  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const memoria = carregada.memory
    const candidata = memoria.candidates.find((item) => item.id === id)
    if (!candidata) {
      if (carregada.changed) await gravar(casa, memoria)
      return { result: 'not-found', memory: null }
    }
    memoria.candidates = memoria.candidates.filter((item) => item.id !== id)
    if (decision === 'confirm') {
      const agora = new Date().toISOString()
      const confirmada = {
        ...candidata,
        status: 'confirmed',
        confidence: Math.max(0.9, candidata.confidence),
        updatedAt: agora,
        lastValidatedAt: agora,
        validation: {
          status: 'confirmed',
          reasons: [...candidata.validation.reasons, 'human-confirmation']
        },
        evidence: [...candidata.evidence, { kind: 'human-confirmation', recordedAt: agora }]
      }
      memoria.confirmed = [...memoria.confirmed, confirmada]
      await gravar(casa, memoria)
      return { result: 'confirmed', memory: confirmada }
    }
    const agora = new Date().toISOString()
    arquivar(memoria, candidata, 'discarded', 'explicit-owner-discard', agora)
    await gravar(casa, memoria)
    return { result: 'discarded', memory: candidata, archived: true }
  } finally {
    await liberar()
  }
}

export async function atualizarMemoria(casa, id, text) {
  const normalizedText = typeof text === 'string' ? text.trim() : ''
  if (!normalizedText) throw new Error('Informe o novo texto da memória.')
  if (normalizedText.length > 800) throw new Error('O novo texto da memória excede 800 caracteres.')
  if (pareceConterSegredo(normalizedText)) throw new Error('O novo texto parece conter segredo.')

  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const memoria = carregada.memory
    const previous = [...memoria.confirmed, ...memoria.candidates].find((item) => item.id === id)
    if (!previous) return { result: 'not-found', memory: null }
    const agora = new Date().toISOString()
    const replacement = {
      ...previous,
      id: `mem-${randomUUID()}`,
      text: normalizedText,
      source: 'explicit-memory-update',
      confidence: previous.status === 'confirmed' ? 1 : previous.confidence,
      occurrences: 1,
      validation: {
        status: previous.status === 'confirmed' ? 'confirmed' : 'validated',
        reasons: [...previous.validation.reasons, 'explicit-owner-update']
      },
      evidence: [{ kind: 'explicit-owner-update', recordedAt: agora }],
      createdAt: agora,
      updatedAt: agora,
      lastValidatedAt: previous.status === 'confirmed' ? agora : previous.lastValidatedAt,
      usageCount: 0,
      expiresAt: previous.expiresAt
    }
    arquivar(memoria, previous, 'updated', 'explicit-owner-update', agora, replacement.id)
    retirarAtiva(memoria, previous.id)
    if (replacement.status === 'confirmed') memoria.confirmed.push(replacement)
    else {
      abrirEspacoParaCandidata(memoria, agora)
      memoria.candidates.push(replacement)
    }
    await gravar(casa, memoria)
    return { result: 'updated', previousId: previous.id, memory: replacement }
  } finally {
    await liberar()
  }
}

export async function marcarMemoriaObsoleta(casa, id, reason = 'explicit-owner-obsolete') {
  const normalizedReason = typeof reason === 'string' ? reason.trim() : ''
  if (!normalizedReason) throw new Error('Informe a razão da obsolescência.')
  if (normalizedReason.length > 240) throw new Error('A razão da obsolescência excede 240 caracteres.')
  if (pareceConterSegredo(normalizedReason)) throw new Error('A razão parece conter segredo.')
  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const memoria = carregada.memory
    const item = [...memoria.confirmed, ...memoria.candidates].find((memory) => memory.id === id)
    if (!item) return { result: 'not-found', memory: null }
    const agora = new Date().toISOString()
    arquivar(memoria, item, 'obsolete', normalizedReason, agora)
    retirarAtiva(memoria, item.id)
    await gravar(casa, memoria)
    return { result: 'obsolete', memory: item, archived: true }
  } finally {
    await liberar()
  }
}

/**
 * EN5.11: tira de uso só o aprendizado que o próprio runtime gravou (fonte atribuída, com a referência dele
 * na evidência). Memória do dono que coincidiu com o texto, ou de outra fonte, nunca é retirada por aqui.
 * A lição é achada pela referência (references: uma ou várias, numa trava só), com ou sem o id: a entidade
 * pode não ter anotado o lessonMemoryId. memoryId, quando vem, é só conferido: se for de outra fonte, not-own.
 * Falha de trava ou de gravação lança: quem chama não pode tratar a lição como retirada.
 */
export async function retirarAprendizadoAtribuido(casa, { memoryId = null, reference, references, reason } = {}) {
  const referencias = [...new Set(references ?? [reference])]
  if ((memoryId !== null && (typeof memoryId !== 'string' || !memoryId)) || !referencias.length ||
    referencias.some((item) => !/^[a-f0-9]{64}$/.test(item || ''))) {
    throw new Error('Retirada de aprendizado sem referência verificável.')
  }
  const propria = (item) => item.source === 'runtime-attributed-learning-v1' &&
    (item.evidence ?? []).some((evidencia) => referencias.includes(evidencia?.reference))
  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const memoria = carregada.memory
    const ativas = [...memoria.confirmed, ...memoria.candidates]
    const proprias = ativas.filter(propria)
    if (!proprias.length) {
      const indicada = memoryId ? ativas.find((item) => item.id === memoryId) : null
      return { result: indicada ? 'not-own' : 'not-found', memory: null, retired: [] }
    }
    const agora = new Date().toISOString()
    for (const item of proprias) {
      arquivar(memoria, item, 'obsolete', reason, agora)
      retirarAtiva(memoria, item.id)
    }
    await gravar(casa, memoria)
    return { result: 'retired', memory: proprias[0], retired: proprias.map((item) => item.id), archived: true }
  } finally {
    await liberar()
  }
}

export async function consolidarMemorias(casa, ids, text, type = 'semantic') {
  const uniqueIds = [...new Set(Array.isArray(ids) ? ids : [])]
  const normalizedText = typeof text === 'string' ? text.trim() : ''
  if (uniqueIds.length < 2) throw new Error('A consolidação exige ao menos dois IDs distintos.')
  if (!normalizedText) throw new Error('Informe o texto canônico da consolidação.')
  if (normalizedText.length > 800) throw new Error('O texto consolidado excede 800 caracteres.')
  if (!['semantic', 'procedural'].includes(type)) {
    throw new Error('Consolidação só pode gerar memória semantic ou procedural.')
  }
  if (pareceConterSegredo(normalizedText)) throw new Error('O texto consolidado parece conter segredo.')

  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const memoria = carregada.memory
    const active = [...memoria.confirmed, ...memoria.candidates]
    const sources = uniqueIds.map((id) => active.find((item) => item.id === id)).filter(Boolean)
    if (sources.length !== uniqueIds.length) return { result: 'not-found', memory: null }
    const scopeKey = chaveDeEscopo(sources[0])
    if (!sources.every((item) => chaveDeEscopo(item) === scopeKey)) {
      throw new Error('Memórias de escopos diferentes não podem ser consolidadas.')
    }

    const agora = new Date().toISOString()
    const scope = structuredClone(sources[0].scope)
    const consolidated = {
      id: `mem-${randomUUID()}`,
      type,
      scope,
      projectId: scope.type === 'project' ? scope.id : null,
      text: normalizedText,
      source: 'explicit-memory-consolidation',
      status: 'confirmed',
      confidence: 1,
      importance: Math.max(...sources.map((item) => item.importance)),
      occurrences: sources.reduce((sum, item) => sum + item.occurrences, 0),
      validation: { status: 'confirmed', reasons: ['explicit-owner-consolidation'] },
      evidence: [{ kind: 'explicit-owner-consolidation', recordedAt: agora }],
      createdAt: agora,
      updatedAt: agora,
      lastValidatedAt: agora,
      usageCount: sources.reduce((sum, item) => sum + item.usageCount, 0),
      expiresAt: null
    }
    for (const source of sources) {
      arquivar(memoria, source, 'consolidated', 'explicit-owner-consolidation', agora, consolidated.id)
      retirarAtiva(memoria, source.id)
    }
    memoria.confirmed.push(consolidated)
    await gravar(casa, memoria)
    return { result: 'consolidated', sourceIds: uniqueIds, memory: consolidated }
  } finally {
    await liberar()
  }
}
