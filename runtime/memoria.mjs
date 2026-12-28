import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'

import { acquireLocalFileLock } from '../dist/adapters/local-json/node-local-file-lock.js'
import {
  arquivoDoBanco,
  ativarConexaoPorProcesso,
  carregarSqlite,
  comBancoDaCasa,
  conexaoPorProcessoAtiva,
  fotografarBanco,
  pastaDoBanco,
  registrarDegradacao,
  sha256,
  sqliteDisponivel
} from './casa/banco.mjs'
import {
  ARQUIVO_MEMORIA,
  idsDeLapidesDaMemoria,
  ingerirMemoria,
  lerEsqueletoDaMemoria,
  lerMemoriaDoBanco,
  restaurarMemoriaNoBanco,
  salvarMemoria,
  shaDaMemoriaNoBanco,
  textoDaMemoria
} from './casa/loja-memoria.mjs'
import { escreverAtomico, lerSeExistir, situacaoDaProjecao } from './casa/projecao.mjs'
import { normalizarCaminho, resolverProjeto } from './percepcao/projetos.mjs'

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

// EN5.4 (04 §45, M1) · Confirmação por tipo, nunca uma regra universal de duas ocorrências. Só preferência
// se reforça por ocorrências independentes até confirmar; fato repetido sem fonte segue não verificado,
// procedimento exige resultado com evidência, e os demais tipos pedem confirmação explícita.
const CONFIRMA_POR_REPETICAO = new Set(['preference'])

// EN5.4 (04 §45) · Identidade: unitId é a unidade de conhecimento (estável através das versões), id é a
// versão e evidence[].occurrence é a ocorrência (sessão + evento). Registro anterior a isto não tem
// unitId: a unidade dele é o próprio id.
export function unidadeDaMemoria(item) {
  return typeof item?.unitId === 'string' && item.unitId ? item.unitId : item?.id ?? null
}

function novaUnidade() {
  return `unit-${randomUUID()}`
}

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
  if (/\b(?:senha|password|token|secret|api[_ -]?key|chave)\b\s*(?:é|e|:|=)\s*["']?[^\s,;"']{12,}/i.test(texto)) return true
  // EN5.4 (04·M13): "a senha do painel é X" — até três palavras entre o nome do segredo e o valor.
  return /\b(?:senha|password|token|secret|api[_ -]?key|chave)\b(?:\s+[\p{L}\p{N}_.-]+){1,3}?\s*(?:é|:|=)\s*["']?[^\s,;"']{12,}/iu.test(texto)
}

// EN5.4 (04·M13) · Dado pessoal sai do texto antes de virar memória: e-mail, CPF, CNPJ e telefone viram
// marcadores. O telefone exige formato de telefone (parênteses no DDD, +país, ou DDD-número com hífen) ou
// uma sequência solta de 10 a 11 dígitos; datas, versões, IPs e caminhos não casam.
const DADOS_PESSOAIS = [
  [/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, '[e-mail]'],
  [/(?<![\d./-])\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?![\d./-])/g, '[documento]'],
  [/(?<![\d./-])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\d./-])/g, '[documento]'],
  [/(?:\+\d{2}\s?)?\(\d{2}\)\s?9?\d{4}[\s-]?\d{4}(?![\d])/g, '[telefone]'],
  [/\+\d{2}\s?\d{2}\s?9?\d{4}[\s-]?\d{4}(?![\d])/g, '[telefone]'],
  [/(?<![\d./:\\-])\d{2}\s9?\d{4}-\d{4}(?![\d./-])/g, '[telefone]'],
  [/(?<![\w./:\\-])\d{10,11}(?![\w./\\-])/g, '[telefone]']
]

// Fala de conversa: "[hora] Nome: texto", "Nome: texto" ou "- Nome: texto" no começo da linha. Conversa
// crua = 3 ou mais falas, de 2 ou mais falantes, com algum falante que volta (diálogo, não lista de itens).
const FALA = /^\s*(?:\[[^\]\n]{1,40}\]\s*)?(?:-\s*)?([\p{L}][\p{L}\p{N} ._'-]{0,30}?):\s+(\S.*)$/u
const LIMITE_DO_RESUMO = 240

function conversaCrua(texto) {
  const falas = texto.split(/\r?\n/).map((linha) => linha.match(FALA)).filter(Boolean)
  if (falas.length < 3) return null
  const falantes = falas.map((fala) => fala[1].trim().toLowerCase())
  const distintos = new Set(falantes)
  if (distintos.size < 2 || distintos.size === falantes.length) return null
  return { falas: falas.length, falantes: distintos.size, primeira: falas[0][2].trim() }
}

/**
 * EN5.4 (04·M13) · O texto que vira memória, sem dado pessoal e sem conversa crua: a conversa colada vira
 * um resumo (contagem de falas e falantes e o começo da primeira fala, sem nomes), e o dado pessoal vira
 * marcador. Devolve { texto, motivos } — motivos vazios quando nada mudou. Segredo não passa por aqui:
 * quem chama recusa antes (pareceConterSegredo).
 */
export function resumoSeguro(bruto) {
  let texto = String(bruto ?? '').trim()
  const motivos = []
  const conversa = conversaCrua(texto)
  if (conversa) {
    const trecho = conversa.primeira.replace(/\s+/g, ' ')
    texto = `Resumo de conversa (${conversa.falas} falas, ${conversa.falantes} participantes): ${trecho}`
    if (texto.length > LIMITE_DO_RESUMO) texto = `${texto.slice(0, LIMITE_DO_RESUMO - 1).trimEnd()}…`
    motivos.push('raw-conversation-summarized')
  }
  let redigido = texto
  for (const [padrao, marcador] of DADOS_PESSOAIS) redigido = redigido.replace(padrao, marcador)
  if (redigido !== texto) motivos.push('personal-data-redacted')
  return { texto: redigido, motivos }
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
// Invariante: toda carga que pode gravar (reescrever a projeção, ingerir, migrar, manter) e toda gravação
// de memória, desta versão e das anteriores, acontecem dentro de memory.lock. Por isso a ingestão não
// confere de novo o hash do banco dentro da transação: ninguém mexe na memória entre a leitura do arquivo
// e a gravação. A única carga fora da trava é a leitura da memória em dia (lerEmDiaSemTrava), que não
// grava nada e, na menor dúvida, devolve null e cede ao caminho com trava.

function carimbo() {
  return new Date().toISOString().replace(/[^0-9]/g, '')
}

function carregamento(memory, result, { migratedFrom = null, migrationBackup = null, changed = false, reconciliacao = null, backupDoBanco = null } = {}) {
  return { memory, result, migratedFrom, migrationBackup, changed, reconciliacao, backupDoBanco }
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

const RAIAS_DA_MEMORIA = ['confirmed', 'candidates', 'archive']
const instanteDoRegistro = (item) => item?.updatedAt ?? item?.archivedAt ?? ''

/**
 * EN5.4 (04·M15, §46 Reconciliação) · JSON externo (hash nunca visto) entra em quarentena e é mesclado
 * registro a registro contra o banco; ele não substitui o banco. Regras, por id de registro:
 *   - novo (o banco nunca teve): entra; é para isso que a ingestão existe (plugin antigo, banco fora do ar);
 *   - igual ao do banco: nada muda;
 *   - diferente: só vale se o arquivo parte da versão corrente do banco ou de depois dela (store.updatedAt
 *     do arquivo >= o do banco) e o registro do arquivo não é mais velho que o do banco; senão é conflito:
 *     o banco fica e a versão do arquivo vai para a quarentena;
 *   - lápide do banco que o arquivo traz de volta: nunca ressuscita sozinha (quarentena);
 *   - ausente do arquivo: fica (0 lápide por ausência). Só sai do ativo se o arquivo traz o registro de
 *     arquivamento dele (o merge explícito) e parte da versão corrente.
 * Data, contagem e hash não dão autoridade ao arquivo: no máximo deixam de bloquear a mudança unilateral.
 */
export function mesclarMemoriaExterna(banco, externa, lapides = new Set()) {
  const relatorio = { novas: 0, aplicadas: [], retiradas: [], conflitos: [], lapidesMantidas: [], ausentesMantidas: 0 }
  if (!banco) {
    relatorio.novas = RAIAS_DA_MEMORIA.reduce((soma, raia) => soma + (externa[raia]?.length ?? 0), 0)
    return { memoria: externa, relatorio, quarentena: [] }
  }
  const baseCorrente = String(externa.store?.updatedAt ?? '') >= String(banco.store?.updatedAt ?? '')
  const doBanco = new Map()
  for (const raia of RAIAS_DA_MEMORIA) for (const item of banco[raia] ?? []) doBanco.set(item.id, { raia, item })
  const ativaNoBanco = (id) => doBanco.has(id) && doBanco.get(id).raia !== 'archive'
  const arquivadasNoArquivo = new Set((externa.archive ?? []).map((registro) => registro.memoryId))
  const saida = Object.fromEntries(RAIAS_DA_MEMORIA.map((raia) => [raia, []]))
  const quarentena = []
  const vistos = new Set()
  const separar = (motivo, raia, item, lista) => {
    lista.push(item.id)
    quarentena.push({ motivo, raia, id: item.id, item })
  }
  for (const raia of RAIAS_DA_MEMORIA) {
    for (const item of externa[raia] ?? []) {
      if (vistos.has(item.id)) continue
      vistos.add(item.id)
      const atual = doBanco.get(item.id)
      if (!atual) {
        if (lapides.has(item.id)) separar('lapide', raia, item, relatorio.lapidesMantidas)
        else if (raia === 'archive' && !baseCorrente && ativaNoBanco(item.memoryId)) separar('conflito', raia, item, relatorio.conflitos)
        else {
          saida[raia].push(item)
          relatorio.novas += 1
        }
        continue
      }
      if (atual.raia === raia && JSON.stringify(atual.item) === JSON.stringify(item)) {
        saida[raia].push(atual.item)
        continue
      }
      if (baseCorrente && instanteDoRegistro(item) >= instanteDoRegistro(atual.item)) {
        saida[raia].push(item)
        relatorio.aplicadas.push(item.id)
        continue
      }
      saida[atual.raia].push(atual.item)
      separar('conflito', raia, item, relatorio.conflitos)
    }
  }
  for (const [id, { raia, item }] of doBanco) {
    if (vistos.has(id)) continue
    if (baseCorrente && raia !== 'archive' && arquivadasNoArquivo.has(id)) {
      relatorio.retiradas.push(id)
      continue
    }
    saida[raia].push(item)
    relatorio.ausentesMantidas += 1
  }
  const esqueleto = baseCorrente ? externa : banco
  const memoria = {}
  for (const [chave, valor] of Object.entries(esqueleto)) memoria[chave] = RAIAS_DA_MEMORIA.includes(chave) ? saida[chave] : valor
  return { memoria, relatorio, quarentena }
}

const resumoDoRelatorio = (relatorio) => ({
  novas: relatorio.novas,
  aplicadas: relatorio.aplicadas.length,
  retiradas: relatorio.retiradas.length,
  conflitos: relatorio.conflitos.length,
  lapidesMantidas: relatorio.lapidesMantidas.length,
  ausentesMantidas: relatorio.ausentesMantidas
})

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
      // EN5.4 (M15): a externa válida é mesclada contra o banco, então ele é lido também nesse caso.
      const mescla = situacao === 'externa' && !lida.erro && shaNoBanco !== null
      return {
        situacao,
        bancoVazio: shaNoBanco === null,
        doBanco: vence || mescla ? lerMemoriaDoBanco(db) : null,
        lapides: mescla ? idsDeLapidesDaMemoria(db) : new Set()
      }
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

  // Externa e válida: em quarentena, mesclada registro a registro contra o banco (EN5.4, M15). O que é
  // novo entra; divergência que não parte da versão corrente fica no banco e a cópia vai para o lado.
  const migrationBackup = await guardarBackupDeMigracao(arquivo, fonte, lida.migratedFrom)
  const result = lida.migratedFrom === null ? 'ready' : 'migrated'
  const doBanco = estado.bancoVazio ? null : migrarMemoria(estado.doBanco, arquivoDoBanco(casa, 'omni')).memory
  const { memoria, relatorio, quarentena } = mesclarMemoriaExterna(doBanco, lida.memory, estado.lapides)
  validarMemoria(memoria, arquivo)
  const resumo = resumoDoRelatorio(relatorio)
  const opcoes = { migratedFrom: lida.migratedFrom, migrationBackup, changed: lida.migratedFrom !== null, reconciliacao: resumo }
  if (quarentena.length) {
    await writeFile(`${arquivo}.quarentena.${carimbo()}.${randomUUID().slice(0, 8)}`, `${JSON.stringify({
      schemaVersion: 1, fonteSha256: fonteSha, relatorio: resumo, registros: quarentena
    }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    registrarDegradacao(casa, 'memoria.quarentena', new Error(
      `Cópia externa da memória divergente: ${resumo.conflitos} conflito(s) e ${resumo.lapidesMantidas} lápide(s) ficaram em quarentena; o banco foi mantido.`))
  }
  // Mudança em registro que o banco já tinha passa antes por uma foto consistente do banco, com recibo de
  // hash (EN5.4, M16): a mescla é reversível pela restauração, não só pela transação.
  if (doBanco && (relatorio.aplicadas.length || relatorio.retiradas.length)) {
    try {
      opcoes.backupDoBanco = fotografarMemoria(casa, { motivo: 'antes-da-mescla' }).recibo.arquivo
    } catch (erro) {
      registrarDegradacao(casa, 'memoria.backup', erro)
      return carregamento(doBanco, 'ready', { ...opcoes, changed: false })
    }
  }
  const texto = textoDaMemoria(memoria)
  try {
    comBancoDaCasa(casa, 'omni', (db) => ingerirMemoria(db, memoria, { texto, fonteSha, relatorio: resumo }))
  } catch (erro) {
    registrarDegradacao(casa, 'memoria.ingerir', erro)
    return carregamento(memoria, result, opcoes)
  }
  if (texto !== fonte) projetar(casa, arquivo, texto)
  return carregamento(memoria, result, opcoes)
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
  // Uma conexão com o omni.db para a seção crítica inteira: a carga e a gravação usam a mesma, em vez de
  // abrir, conferir o esquema e fechar (com checkpoint do WAL) duas vezes com a trava na mão. Ela fecha
  // depois de soltar a trava, porque o checkpoint do fechamento é do SQLite e não precisa de memory.lock;
  // antes de a fila do processo andar, para o próximo daqui não herdar uma conexão que vai fechar. Quem já
  // ligou a conexão por processo (o executável do hook) segue com a dele, que não é desligada aqui.
  const desligarConexao = conexaoPorProcessoAtiva() ? null : ativarConexaoPorProcesso()
  return async () => {
    try {
      await lock.release()
    } finally {
      try {
        if (desligarConexao) desligarConexao()
      } finally {
        sairDaFila()
      }
    }
  }
}

// Leitura da memória em dia sem a trava de escrita (o UserPromptSubmit lê a cada turno). Só vale quando
// o arquivo é exatamente a versão corrente do banco, interpreta sem migração e a manutenção não venceu:
// aí não há nada a gravar. O gravador comita no banco antes de trocar o arquivo por rename, então ler o
// hash do banco e depois o arquivo dá par igual (a versão confirmada no instante da leitura do banco, que
// o arquivo ainda espelha) ou par diferente.
// Qualquer outra situação (diferente, externa, sem arquivo, banco fora do ar, sem node:sqlite, migração,
// manutenção vencida) devolve null e a carga segue pelo caminho com trava, que decide e grava.
// Versão e manutenção são decididas pelo esqueleto que o banco guarda (o mesmo store do texto corrente),
// antes de ler o arquivo: quando a resposta já é "vai pela trava", o turno não lê memory.json duas vezes.
async function lerEmDiaSemTrava(casa) {
  if (!sqliteDisponivel()) return null
  let banco
  try {
    banco = comBancoDaCasa(casa, 'omni', (db) => ({ sha: shaDaMemoriaNoBanco(db), esqueleto: lerEsqueletoDaMemoria(db) }))
  } catch {
    return null
  }
  if (banco.sha === null || banco.esqueleto?.schemaVersion !== MEMORY_SCHEMA_VERSION) return null
  const policy = await lerPoliticaManutencao()
  if (manutencaoVencida(banco.esqueleto, policy, new Date().toISOString())) return null
  const arquivo = caminhoDaMemoria(casa)
  const fonte = lerSeExistir(arquivo)
  if (fonte === null || sha256(fonte) !== banco.sha) return null
  const lida = interpretarMemoria(fonte, arquivo)
  if (lida.erro || lida.migratedFrom !== null) return null
  return {
    result: 'ready',
    migratedFrom: null,
    migrationBackupCreated: false,
    reconciliation: null,
    databaseBackup: null,
    schemaVersion: lida.memory.schemaVersion,
    maintenance: { policy: policy.policy, ran: false, actions: [] },
    memory: lida.memory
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
  const emDia = await lerEmDiaSemTrava(casa)
  if (emDia) return emDia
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
      reconciliation: carregada.reconciliacao,
      databaseBackup: carregada.backupDoBanco,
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

/**
 * G6 (regras globais no SessionStart) · Leitura pura da memória: sem trava, sem migração, sem manutenção, sem
 * reconciliação, sem projeção e sem registro de uso. O banco abre somente leitura (nada de pragma de escrita
 * nem de migração; banco ausente não é criado). Banco e arquivo divergentes: vale o banco, que é a fonte; sem
 * banco, o arquivo. Esquema de outra versão ou arquivo ilegível devolvem null: quem chama segue sem a memória.
 */
export function lerMemoriaSemGravar(casa, env = process.env) {
  const arquivo = caminhoDaMemoria(casa)
  const fonte = lerSeExistir(arquivo)
  const banco = arquivoDoBanco(casa, 'omni', env)
  if (sqliteDisponivel(env) && existsSync(banco)) {
    const { DatabaseSync } = carregarSqlite(env)
    const db = new DatabaseSync(banco, { readOnly: true })
    try {
      const sha = shaDaMemoriaNoBanco(db)
      if (sha !== null && (fonte === null || sha256(fonte) !== sha)) {
        const doBanco = lerMemoriaDoBanco(db)
        return doBanco?.schemaVersion === MEMORY_SCHEMA_VERSION ? doBanco : null
      }
    } finally {
      db.close()
    }
  }
  if (fonte === null) return null
  const lida = interpretarMemoria(fonte, arquivo)
  return lida.erro || lida.migratedFrom !== null ? null : lida.memory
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
  // EN5.4 (M2): a frase de uma versão já substituída é conflito com a vigente, nunca confirmação.
  if (item.conflict) return true
  const chave = `${item.scope.type}:${item.scope.id ?? ''}:${normalizar(item.text)}`
  return memoria.archive.some((registro) => {
    if (registro.action !== 'discarded' && registro.action !== 'obsolete') return false
    const snapshot = registro.snapshot
    if (!snapshot || typeof snapshot.text !== 'string') return false
    return `${snapshot.scope?.type}:${snapshot.scope?.id ?? ''}:${normalizar(snapshot.text)}` === chave
  })
}

const chaveDaMemoria = (item) => `${item.scope?.type}:${item.scope?.id ?? ''}:${normalizar(String(item.text ?? ''))}`

/**
 * EN5.4 (04·M2) · Se a frase é a de uma versão que o dono já substituiu (arquivo morto com action
 * 'updated'), devolve a versão vigente que a substitui, seguindo o vínculo até uma ativa com outro texto.
 * Reverter de propósito é atualização explícita (atualizarMemoria), não a frase velha de novo.
 */
function versaoVigenteQueSubstitui(memoria, chave) {
  const ativas = new Map([...memoria.confirmed, ...memoria.candidates].map((item) => [item.id, item]))
  const substituicao = new Map()
  for (const registro of memoria.archive) {
    if (registro.action === 'updated' && registro.replacementId) substituicao.set(registro.memoryId, registro.replacementId)
  }
  for (const registro of memoria.archive) {
    if (registro.action !== 'updated' || !registro.snapshot || chaveDaMemoria(registro.snapshot) !== chave) continue
    const vistos = new Set()
    for (let id = registro.replacementId; id && !vistos.has(id); id = substituicao.get(id)) {
      vistos.add(id)
      const vigente = ativas.get(id)
      if (vigente) {
        if (!vigente.conflict && chaveDaMemoria(vigente) !== chave) return vigente
        break
      }
    }
  }
  return null
}

// EN5.4 (04·M1, revisão r3) · Ocorrência da entrada: { id, textual, porEvento }. occurrence vem de
// ocorrenciaDoPrompt (com ou sem identidade de evento); occurrenceId é a forma antiga, só textual.
function ocorrenciaDaEntrada(entrada) {
  const dada = entrada.occurrence
  if (dada && typeof dada.id === 'string' && dada.id) {
    return { id: dada.id, textual: typeof dada.textual === 'string' && dada.textual ? dada.textual : dada.id, porEvento: dada.deduplicacao === 'evento' }
  }
  if (typeof entrada.occurrenceId === 'string' && entrada.occurrenceId) return { id: entrada.occurrenceId, textual: entrada.occurrenceId, porEvento: false }
  return null
}

// Mesma ocorrência: o mesmo ID; ou, quando um dos dois lados não tem identidade de evento, o mesmo texto
// na mesma sessão (conservadora: na dúvida, é o mesmo evento e não conta de novo).
function mesmaOcorrencia(evidencia, ocorrencia) {
  if (typeof evidencia?.occurrence !== 'string') return false
  if (evidencia.occurrence === ocorrencia.id) return true
  const daEvidenciaPorEvento = evidencia.deduplication === 'event'
  if (daEvidenciaPorEvento && ocorrencia.porEvento) return false
  const textual = evidencia.textOccurrence ?? (daEvidenciaPorEvento ? null : evidencia.occurrence)
  return textual === ocorrencia.textual
}

// A memória diz como as ocorrências foram contadas: 'event' só quando toda ocorrência tem a identidade do
// evento; qualquer uma sem ela torna a contagem conservadora (um piso, não a frequência exata).
function marcarDeduplicacao(item) {
  const comOcorrencia = item.evidence.filter((evidencia) => typeof evidencia?.occurrence === 'string')
  if (!comOcorrencia.length) return
  item.occurrenceDeduplication = comOcorrencia.every((evidencia) => evidencia.deduplication === 'event') ? 'event' : 'conservative'
}

async function registrar(casa, entrada) {
  const bruto = entrada.text.trim()
  if (!bruto) return { result: 'ignored', memory: null }
  if (pareceConterSegredo(bruto)) {
    return { result: 'refused', memory: null, reason: 'possible-secret' }
  }
  // EN5.4 (04·M13): a memória guarda o resumo seguro, nunca a conversa crua nem o dado pessoal.
  const { texto: text, motivos: motivosDoResumo } = resumoSeguro(bruto)
  // EN5.4 (M1): ID de ocorrência, distinto do hash do texto. O mesmo evento reenviado (hook e varredura
  // sobre o mesmo prompt, replay) é idempotente: não soma ocorrência nem confirma. Com a identidade do
  // evento dada pelo host, dois pedidos iguais e independentes contam dois; sem ela, a deduplicação é
  // conservadora (mesmo texto na mesma sessão = um) e o registro diz isso (revisão r3).
  const ocorrencia = ocorrenciaDaEntrada(entrada)
  const evidencia = (recordedAt) => ({
    kind: entrada.evidenceKind,
    recordedAt,
    ...(entrada.evidenceRef ? { reference: entrada.evidenceRef } : {}),
    ...(ocorrencia ? {
      occurrence: ocorrencia.id,
      deduplication: ocorrencia.porEvento ? 'event' : 'conservative',
      ...(ocorrencia.porEvento ? { textOccurrence: ocorrencia.textual } : {})
    } : {})
  })

  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const memoria = carregada.memory
    const key = `${entrada.scope.type}:${entrada.scope.id ?? ''}:${normalizar(text)}`
    const existente = [...memoria.confirmed, ...memoria.candidates].find((item) => chaveDaMemoria(item) === key)
    if (existente) {
      if (
        (entrada.evidenceRef && existente.evidence.some(item => item.reference === entrada.evidenceRef)) ||
        (ocorrencia && existente.evidence.some((item) => mesmaOcorrencia(item, ocorrencia)))
      ) {
        return { result: 'already-recorded', memory: existente }
      }
      const agora = new Date().toISOString()
      existente.occurrences += 1
      existente.updatedAt = agora
      existente.confidence = Math.min(1, Math.max(existente.confidence, entrada.confidence) + 0.03)
      existente.importance = Math.max(existente.importance, entrada.importance ?? 0.5)
      existente.evidence = [...existente.evidence, evidencia(agora)].slice(-20)
      marcarDeduplicacao(existente)

      if (existente.conflict) {
        // Conflito reforçado continua conflito: nem declaração explícita nem repetição o confirmam.
        await gravar(casa, memoria)
        return { result: 'conflict', memory: existente, currentId: existente.conflict.currentId ?? null }
      }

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
      // EN5.4 (M1): só o tipo cuja política aceita ocorrências independentes se confirma por repetição.
      if (
        entrada.autoConfirmOnReinforce === true &&
        CONFIRMA_POR_REPETICAO.has(existente.type) &&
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

    // EN5.11 (09·A3, A28): para o aprendizado atribuído, o veto do dono no arquivo (descartada ou obsoleta,
    // mesmo escopo e texto) segura o registro novo; nada é gravado e nenhuma ocorrência é somada.
    if (entrada.vetoSegura === true && temContraevidencia(memoria, { scope: entrada.scope, text })) {
      return { result: 'owner-veto-holds', memory: null }
    }
    const agora = new Date().toISOString()
    const vigente = versaoVigenteQueSubstitui(memoria, key)
    const item = {
      id: `mem-${randomUUID()}`,
      unitId: vigente ? unidadeDaMemoria(vigente) : novaUnidade(),
      ...(vigente ? {} : { version: 1 }),
      type: entrada.type,
      scope: entrada.scope,
      text,
      source: entrada.source,
      ...(entrada.origin ? { origin: entrada.origin } : {}),
      status: vigente ? 'candidate' : entrada.status,
      confidence: entrada.confidence,
      importance: entrada.importance ?? importanciaPadrao(entrada.type),
      occurrences: 1,
      projectId: entrada.scope.type === 'project' ? (entrada.scope.id ?? null) : null,
      validation: vigente
        ? { status: 'pending', reasons: [...(entrada.validation?.reasons ?? []), ...motivosDoResumo, 'conflict-with-current-version'] }
        : {
          status: entrada.validation?.status ?? (entrada.status === 'confirmed' ? 'confirmed' : 'validated'),
          reasons: [...(entrada.validation?.reasons ?? []), ...motivosDoResumo]
        },
      evidence: [evidencia(agora)],
      createdAt: agora,
      updatedAt: agora,
      lastValidatedAt: !vigente && entrada.status === 'confirmed' ? agora : null,
      usageCount: 0,
      expiresAt: entrada.expiresAt ?? null,
      // EN5.4 (M2, M9): a frase antiga que volta depois da correção é conflito sinalizado com a versão
      // vigente, nunca uma confirmação; a vigente segue intocada.
      ...(vigente ? { conflict: { currentId: vigente.id, unitId: unidadeDaMemoria(vigente), reason: 'superseded-version-reappeared', detectedAt: agora } } : {})
    }
    marcarDeduplicacao(item)
    if (vigente) {
      abrirEspacoParaCandidata(memoria, agora)
      memoria.candidates = [...memoria.candidates, item]
      await gravar(casa, memoria)
      return { result: 'conflict', memory: item, currentId: vigente.id }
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
  // EN5.4 (M10): fonte não verificada (a varredura que relê transcrições, documento de terceiro) nunca
  // confirma, nem na primeira vez nem por repetição: fica "não verificada" (pending) até uma fonte do dono.
  const naoVerificada = analise.unverifiedSource === true
  const confirmada = analise.autoConfirm === true && !naoVerificada
  return registrar(casa, {
    text: analise.text,
    type: analise.type,
    scope: analise.scope,
    source: analise.source,
    status: confirmada ? 'confirmed' : 'candidate',
    confidence: confirmada ? Math.max(0.95, analise.confidence) : analise.confidence,
    importance: analise.importance,
    validation: {
      status: confirmada ? 'confirmed' : naoVerificada ? 'pending' : 'validated',
      reasons: [...(analise.validationReasons ?? []), ...(naoVerificada ? ['external-source-unverified'] : [])]
    },
    evidenceKind: analise.evidenceKind,
    occurrenceId: analise.occurrenceId ?? null,
    occurrence: analise.occurrence ?? null,
    // Candidato do pipeline pode se autoconfirmar ao reaparecer (>= 2 ocorrências independentes) sem
    // contraevidência, se o tipo permite; o recibo-com-veto deixa isso visível e reversível para o dono.
    autoConfirmOnReinforce: !naoVerificada
  })
}

// EN5.11 (09·A1, A2) · Origem do aprendizado atribuído. self-heuristic = o Omni julgando a própria resposta:
// nunca confirma sem evidência externa ao assistente, só fica como hipótese (candidata pendente).
export const ORIGENS_DE_APRENDIZADO = Object.freeze(['self-heuristic', 'owner-signal', 'tool-evidence', 'verified-procedure', 'runtime-observation'])

/**
 * Validated, attributed learning is usable immediately; it never grants authority.
 * EN5.11 (09·A3, A28): o veto do dono segura. A frase que o dono já descartou ou marcou obsoleta no mesmo
 * escopo não volta por aqui, nem com ocorrência nova nem por reprocessamento: a evidência nova fica na
 * proposta (a candidata do ciclo) e só uma decisão expressa do dono (comando explícito) a reativa.
 */
export function registrarAprendizado(casa, { text, type = 'procedural', scope, reference, reasons, expiresAt = null, origin = null, hypothesis = false, aguardaRecibo = false }) {
  if (!/^[a-f0-9]{64}$/.test(reference || '') || !Array.isArray(reasons) || !reasons.length) throw new Error('Aprendizado sem proveniencia.')
  if (!['procedural', 'episodic', 'semantic'].includes(type) || !scope || !SCOPE_TYPES.has(scope.type)) throw new Error('Escopo de aprendizado invalido.')
  if (origin !== null && !ORIGENS_DE_APRENDIZADO.includes(origin)) throw new Error('Origem de aprendizado invalida.')
  if (origin === 'self-heuristic' && hypothesis !== true) throw new Error('Heuristica propria nao confirma aprendizado.')
  // EN5.11 r2 (09·A2): recibo antes do efeito. A lição que espera o recibo vetável nasce pendente (fora da
  // recuperação, que só lê confirmada) e só confirmarAprendizadoComRecibo a confirma, com o recibo na mão.
  const pendente = hypothesis || aguardaRecibo === true
  return registrar(casa, {
    text, type, scope, source: 'runtime-attributed-learning-v1',
    status: pendente ? 'candidate' : 'confirmed',
    confidence: hypothesis ? 0.5 : 0.85, importance: 0.82, expiresAt,
    ...(origin ? { origin } : {}),
    validation: hypothesis
      ? { status: 'pending', reasons: ['self-heuristic-hypothesis', 'requires-external-evidence', 'not-an-authority-grant', ...reasons] }
      : pendente
        ? { status: 'pending', reasons: [AGUARDA_RECIBO, 'automatic-useful-learning', 'not-an-authority-grant', ...reasons] }
        : { status: 'confirmed', reasons: ['automatic-useful-learning', 'not-an-authority-grant', ...reasons] },
    evidenceKind: 'attributed-learning', evidenceRef: reference,
    vetoSegura: true
  })
}

/** Motivo da lição atribuída que espera o recibo vetável para valer (EN5.11 r2). */
export const AGUARDA_RECIBO = 'awaiting-veto-receipt'
const RECIBO_DA_MEMORIA = /^receipt-[A-Za-z0-9-]{1,80}$/

/**
 * EN5.11 r2 (09·A2) · Confirma a lição atribuída pendente só com o recibo vetável já gravado (o id dele fica no
 * motivo da validação). Não confirma memória de outra fonte, a que não espera recibo, nem a que o dono já
 * descartou ou marcou obsoleta no mesmo escopo e texto (o veto segura). Idempotente: a já confirmada volta
 * como 'already-confirmed'. Falha de trava ou gravação lança: quem chama mantém a lição pendente.
 */
export async function confirmarAprendizadoComRecibo(casa, memoryId, receiptId) {
  if (typeof memoryId !== 'string' || !memoryId || !RECIBO_DA_MEMORIA.test(receiptId ?? '')) {
    throw new Error('Confirmacao de aprendizado sem memoria ou recibo verificavel.')
  }
  const liberar = await adquirirTrava(casa)
  try {
    const carregada = await carregarSemTrava(casa)
    const memoria = carregada.memory
    const confirmada = memoria.confirmed.find((item) => item.id === memoryId)
    if (confirmada) return { result: 'already-confirmed', memory: confirmada }
    const item = memoria.candidates.find((memory) => memory.id === memoryId)
    if (!item || item.source !== 'runtime-attributed-learning-v1' || !(item.validation?.reasons ?? []).includes(AGUARDA_RECIBO)) {
      return { result: item ? 'not-awaiting-receipt' : 'not-found', memory: null }
    }
    if (temContraevidencia(memoria, item)) return { result: 'owner-veto-holds', memory: null }
    const agora = new Date().toISOString()
    memoria.candidates = memoria.candidates.filter((memory) => memory.id !== memoryId)
    item.status = 'confirmed'
    item.updatedAt = agora
    item.lastValidatedAt = agora
    item.validation = {
      status: 'confirmed',
      reasons: [...item.validation.reasons.filter((motivo) => motivo !== AGUARDA_RECIBO), `veto-receipt:${receiptId}`]
    }
    memoria.confirmed = [...memoria.confirmed, item]
    await gravar(casa, memoria)
    return { result: 'confirmed', memory: item }
  } finally {
    await liberar()
  }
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
    const resumido = resumoSeguro(normalizedText)
    // EN5.4 (04 §45): a nova versão mantém a unidade, sobe a versão e aponta a que ela substitui.
    const { conflict: _conflitoAnterior, ...anterior } = previous
    const replacement = {
      ...anterior,
      id: `mem-${randomUUID()}`,
      unitId: unidadeDaMemoria(previous),
      version: (Number.isInteger(previous.version) ? previous.version : 1) + 1,
      supersedes: previous.id,
      text: resumido.texto,
      source: 'explicit-memory-update',
      confidence: previous.status === 'confirmed' ? 1 : previous.confidence,
      occurrences: 1,
      validation: {
        status: previous.status === 'confirmed' ? 'confirmed' : 'validated',
        reasons: [...previous.validation.reasons, 'explicit-owner-update', ...resumido.motivos]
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

// EN5.4 (04·M23) · Lápide intencional: descarte do dono e obsolescência (inclusive por privacidade). Essas
// nunca voltam, nem pelo caminho de propósito; as demais versões arquivadas (substituída, vencida, podada
// por capacidade ou por candidata parada, consolidada) podem voltar quando o dono pede.
const LAPIDES_INTENCIONAIS = new Set(['discarded', 'obsolete'])

function erroDaMemoria(code, mensagem) {
  return Object.assign(new Error(mensagem), { code })
}

/**
 * EN5.4 (04·M4, M23) · Reversão intencional: a versão arquivada `archiveId` volta de propósito como uma
 * versão nova da mesma unidade, com vínculo (supersedes = a vigente que ela substitui, restoredFrom = o
 * registro do arquivo) e histórico (a vigente vai para o arquivo como 'updated'). A frase antiga que tinha
 * reaparecido como conflito é consolidada na versão restaurada. Lápide intencional recusa com
 * OMNI_MEMORIA_LAPIDE_INTENCIONAL; segredo no instantâneo recusa com OMNI_MEMORIA_SEGREDO.
 */
export async function recuperarVersaoArquivada(casa, archiveId) {
  if (typeof archiveId !== 'string' || !archiveId.startsWith('arc-')) throw new Error('Informe o ID do registro arquivado (arc-...).')
  const liberar = await adquirirTrava(casa)
  try {
    const memoria = (await carregarSemTrava(casa)).memory
    const registro = memoria.archive.find((item) => item.id === archiveId)
    if (!registro) return { result: 'not-found', memory: null }
    if (LAPIDES_INTENCIONAIS.has(registro.action)) {
      throw erroDaMemoria('OMNI_MEMORIA_LAPIDE_INTENCIONAL', `O registro ${archiveId} é lápide intencional (${registro.action}) e não volta.`)
    }
    const instantaneo = registro.snapshot
    if (pareceConterSegredo(instantaneo.text)) throw erroDaMemoria('OMNI_MEMORIA_SEGREDO', 'A versão arquivada parece conter segredo.')
    const ativas = [...memoria.confirmed, ...memoria.candidates]
    const chave = chaveDaMemoria(instantaneo)
    const unidade = unidadeDaMemoria(instantaneo)
    const jaVigente = ativas.find((item) => chaveDaMemoria(item) === chave && !item.conflict)
    if (jaVigente) return { result: 'already-current', memory: jaVigente }
    const vigente = ativas.find((item) => unidadeDaMemoria(item) === unidade && !item.conflict) ?? null
    const versoes = [...ativas, ...memoria.archive.map((item) => item.snapshot)]
      .filter((item) => unidadeDaMemoria(item) === unidade)
      .map((item) => (Number.isInteger(item.version) ? item.version : 1))
    const agora = new Date().toISOString()
    const { conflict: _conflito, supersededBy: _substituida, restoredFrom: _restaurada, ...base } = instantaneo
    const restaurada = {
      ...base,
      id: `mem-${randomUUID()}`,
      unitId: unidade,
      version: Math.max(1, ...versoes) + 1,
      supersedes: vigente?.id ?? instantaneo.id,
      restoredFrom: archiveId,
      source: 'explicit-memory-restore',
      status: 'confirmed',
      confidence: 1,
      occurrences: 1,
      validation: { status: 'confirmed', reasons: [...instantaneo.validation.reasons, 'explicit-owner-restore'] },
      evidence: [{ kind: 'explicit-owner-restore', recordedAt: agora, reference: archiveId }],
      createdAt: agora,
      updatedAt: agora,
      lastValidatedAt: agora,
      usageCount: 0,
      expiresAt: instantaneo.expiresAt && Date.parse(instantaneo.expiresAt) <= Date.now() ? null : instantaneo.expiresAt ?? null
    }
    if (vigente) {
      arquivar(memoria, vigente, 'updated', 'explicit-owner-restore', agora, restaurada.id)
      retirarAtiva(memoria, vigente.id)
    }
    const consolidadas = ativas.filter((item) => item.conflict && chaveDaMemoria(item) === chave)
    for (const item of consolidadas) {
      arquivar(memoria, item, 'consolidated', 'explicit-owner-restore', agora, restaurada.id)
      retirarAtiva(memoria, item.id)
    }
    memoria.confirmed.push(restaurada)
    await gravar(casa, memoria)
    return { result: 'restored', memory: restaurada, previousId: vigente?.id ?? null, consolidated: consolidadas.map((item) => item.id) }
  } finally {
    await liberar()
  }
}

function idDeProjetoDoRegistro(registro, valor) {
  return resolverProjeto(registro, { id: valor }).estado === 'resolvido'
}

function consultaDoNomeAntigo(valor) {
  const caminho = normalizarCaminho(valor)
  return caminho && (/^[a-z]:\//.test(caminho) || caminho.startsWith('/')) ? { caminho: valor } : { nome: valor }
}

/**
 * EN5.4 (04·M7) · As memórias de projeto gravadas com o nome (ou o caminho) no lugar do ID ganham o ID do
 * registro de projetos, com evidência de como foi resolvido. Nome ambíguo ou desconhecido fica como está e
 * listado em pendentes; nunca se escolhe por parecença. Se o ID novo colidir com uma memória que já existe
 * (mesmo escopo e mesmo texto), as duas ficam como estão e a colisão é listada: 0 fusão.
 * Sem aplicar, só relata. Ao aplicar com algo a mudar, tira antes a foto do omni.db (fotografarMemoria);
 * sem a foto, nada muda.
 */
export async function mapearProjetosDaMemoria(casa, registro, { aplicar = false } = {}) {
  const liberar = await adquirirTrava(casa)
  try {
    const memoria = (await carregarSemTrava(casa)).memory
    const ativas = [...memoria.confirmed, ...memoria.candidates]
    const chaves = new Set(ativas.map(chaveDaMemoria))
    const mapeadas = []
    const pendentes = []
    for (const item of ativas) {
      if (item.scope?.type !== 'project' || idDeProjetoDoRegistro(registro, item.scope.id)) continue
      const consulta = consultaDoNomeAntigo(item.scope.id)
      const resolucao = resolverProjeto(registro, consulta)
      if (resolucao.estado !== 'resolvido') {
        pendentes.push({ id: item.id, valor: item.scope.id, estado: resolucao.estado, candidatos: resolucao.candidatos })
        continue
      }
      const chaveNova = chaveDaMemoria({ ...item, scope: { type: 'project', id: resolucao.projetoId } })
      if (chaves.has(chaveNova)) {
        pendentes.push({ id: item.id, valor: item.scope.id, estado: 'colisao', candidatos: [resolucao.projetoId] })
        continue
      }
      chaves.add(chaveNova)
      mapeadas.push({ item, de: item.scope.id, para: resolucao.projetoId, via: resolucao.via })
    }
    const relatorio = {
      mapeadas: mapeadas.map(({ item, de, para, via }) => ({ id: item.id, de, para, via })),
      pendentes
    }
    if (!aplicar || mapeadas.length === 0) return { result: aplicar ? 'unchanged' : 'dry-run', ...relatorio, backup: null }
    const backup = fotografarMemoria(casa, { motivo: 'antes-do-mapeamento-de-projetos' }).recibo.arquivo
    const agora = new Date().toISOString()
    for (const { item, de, para, via } of mapeadas) {
      item.scope = { type: 'project', id: para }
      item.projectId = para
      item.updatedAt = agora
      item.evidence = [...item.evidence, { kind: 'project-id-mapping', recordedAt: agora, reference: `${via}:${de}` }].slice(-20)
      item.validation = { ...item.validation, reasons: [...item.validation.reasons, 'project-id-mapped'] }
    }
    await gravar(casa, memoria)
    return { result: 'mapped', ...relatorio, backup }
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
      unitId: novaUnidade(),
      version: 1,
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

// EN5.4 (04·M16, M22) · Backup e restauração da memória pelo pacote consistente do omni.db.
const PASTA_DE_BACKUPS = 'backups-memoria'
const BACKUPS_GUARDADOS = 10
const TIPO_DO_RECIBO = 'omni-memoria-backup'

function erroDeRestauracao(code, mensagem) {
  const erro = new Error(mensagem)
  erro.code = code
  return erro
}

/**
 * Foto consistente do omni.db pela API do SQLite (VACUUM INTO, conferida por integrity_check: um arquivo
 * só, sem -wal) e recibo com o sha256 dela ao lado (<foto>.recibo.json). Guarda as 10 mais novas.
 * Devolve { arquivo, recibo }. Não toma a trava da memória: quem chama decide (a mescla já a tem).
 */
export function fotografarMemoria(casa, { motivo = 'manual' } = {}) {
  const pasta = join(pastaDoBanco(casa), PASTA_DE_BACKUPS)
  const rotulo = String(motivo).replace(/[^a-z0-9-]/gi, '-').slice(0, 40) || 'manual'
  const nome = `omni-${carimbo()}-${randomUUID().slice(0, 8)}-${rotulo}.db`
  const destino = join(pasta, nome)
  fotografarBanco(arquivoDoBanco(casa, 'omni'), destino)
  const bytes = readFileSync(destino)
  const recibo = {
    schemaVersion: 1,
    tipo: TIPO_DO_RECIBO,
    arquivo: nome,
    sha256: sha256(bytes),
    bytes: bytes.length,
    metodo: 'sqlite-vacuum-into',
    motivo: rotulo,
    feitoEm: new Date().toISOString()
  }
  escreverAtomico(`${destino}.recibo.json`, `${JSON.stringify(recibo, null, 2)}\n`)
  podarBackups(pasta)
  return { arquivo: destino, recibo }
}

function podarBackups(pasta) {
  try {
    const fotos = readdirSync(pasta).filter((nome) => /^omni-.*\.db$/.test(nome))
      .map((nome) => ({ nome, em: statSync(join(pasta, nome)).mtimeMs }))
      .sort((a, b) => b.em - a.em || b.nome.localeCompare(a.nome))
    for (const { nome } of fotos.slice(BACKUPS_GUARDADOS)) {
      rmSync(join(pasta, nome), { force: true })
      rmSync(join(pasta, `${nome}.recibo.json`), { force: true })
    }
  } catch {
    // Poda é faxina: falhar aqui não pode derrubar o backup que acabou de sair.
  }
}

/**
 * Confere o pacote antes de qualquer restauração e devolve a memória dele. Recusa, sem tocar em nada:
 * pacote sem recibo, recibo de outro tipo ou com hash diferente do arquivo, e a cópia crua de um banco
 * aberto em WAL (cabeçalho em modo WAL ou -wal ao lado: o que estava só no -wal não está ali), e o banco
 * que não passa no integrity_check ou não traz memória.
 */
export function conferirPacoteDeMemoria(pacote) {
  const caminho = resolve(pacote)
  const textoDoRecibo = lerSeExistir(`${caminho}.recibo.json`)
  if (textoDoRecibo === null) throw erroDeRestauracao('OMNI_MEMORIA_PACOTE_SEM_RECIBO', `O pacote ${basename(caminho)} não tem recibo de hash; só a foto consistente com recibo restaura.`)
  let recibo
  try {
    recibo = JSON.parse(textoDoRecibo)
  } catch {
    throw erroDeRestauracao('OMNI_MEMORIA_PACOTE_SEM_RECIBO', `O recibo de ${basename(caminho)} não é JSON.`)
  }
  const bytes = readFileSync(caminho)
  if (recibo?.tipo !== TIPO_DO_RECIBO || recibo.arquivo !== basename(caminho) || recibo.sha256 !== sha256(bytes) || recibo.bytes !== bytes.length) {
    throw erroDeRestauracao('OMNI_MEMORIA_PACOTE_HASH', `O pacote ${basename(caminho)} não confere com o recibo de hash.`)
  }
  if (bytes.length < 100 || bytes[18] !== 1 || bytes[19] !== 1 || existsSync(`${caminho}-wal`)) {
    throw erroDeRestauracao('OMNI_MEMORIA_COPIA_CRUA', `O pacote ${basename(caminho)} é cópia crua de banco em WAL; só a foto consistente restaura.`)
  }
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(caminho, { readOnly: true })
  let doPacote
  try {
    const integridade = db.prepare('PRAGMA integrity_check').all().map((linha) => Object.values(linha)[0]).join('; ')
    if (integridade !== 'ok') throw erroDeRestauracao('OMNI_MEMORIA_PACOTE_CORROMPIDO', `O pacote ${basename(caminho)} não passa no integrity_check.`)
    doPacote = lerMemoriaDoBanco(db)
  } finally {
    db.close()
  }
  if (!doPacote) throw erroDeRestauracao('OMNI_MEMORIA_PACOTE_VAZIO', `O pacote ${basename(caminho)} não traz memória.`)
  return { memoria: migrarMemoria(doPacote, caminho).memory, recibo, caminho }
}

/**
 * Restauração explícita da memória a partir do pacote conferido, numa transação só (banco e recibo da
 * restauração juntos; falha no meio desfaz tudo e a projeção não muda), depois a projeção. Só a memória é
 * restaurada: as outras tabelas do omni.db ficam como estão. Antes, uma foto do estado atual, para a
 * própria restauração ter volta. Devolve { result: 'restored', backupAntes, contagens }.
 */
export async function restaurarMemoria(casa, pacote) {
  const { memoria, recibo, caminho } = conferirPacoteDeMemoria(pacote)
  const liberar = await adquirirTrava(casa)
  try {
    const backupAntes = fotografarMemoria(casa, { motivo: 'antes-da-restauracao' }).recibo.arquivo
    const texto = textoDaMemoria(memoria)
    const gravada = comBancoDaCasa(casa, 'omni', (db) => restaurarMemoriaNoBanco(db, memoria, {
      texto, fonte: basename(caminho), fonteSha: recibo.sha256
    }))
    projetar(casa, caminhoDaMemoria(casa), texto)
    return { result: 'restored', backupAntes, contagens: gravada.contagens }
  } finally {
    await liberar()
  }
}
