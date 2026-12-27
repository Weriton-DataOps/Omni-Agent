// Ledger de recibos de autoevolução do Omni (recibo-com-veto).
//
// Modelo único de evolução decidido pelo proprietário em 10/10/2026: todo o
// pipeline de self-improvement (confirmação de memória, incorporação de regra/
// procedimento/eval, admissão de capacidade, promoção de personalidade) age
// sozinho depois dos gates técnicos e, em vez de pedir aprovação prévia,
// registra aqui um recibo visível e reversível. O proprietário vê no radar e
// veta com uma palavra; o veto aciona a reversão própria de cada tipo.
//
// Este módulo é só o ledger: grava, lê, resume para o radar e marca veto. A
// execução concreta da reversão (git revert, des-confirmar memória, supersede
// de personalidade) é responsabilidade de quem registrou, guiada por `revert`.

import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import { carregarTextoDoEstado, gravarTextoDoEstado } from './estados.mjs'

export const RECIBOS_SCHEMA_VERSION = 1
// EN5.10 (V8, V19): a retenção por contagem vale só para recibos ativos. Veto e revertido são decisão
// do dono e nunca saem do ledger por contagem: sem eles, a melhoria vetada voltaria por ocorrência nova.
export const RETENCAO_MAXIMA = 200
const ENTIDADE = /^entity-[a-f0-9]{40}$/

export const TIPOS_RECIBO = Object.freeze([
  'memory-confirm',
  'operational-rule',
  'procedure',
  'eval',
  'capability',
  'personality'
])

export const ESTRATEGIAS_REVERSAO = Object.freeze([
  'git-revert',
  'contract-revert',
  'memory-unconfirm',
  'personality-supersede',
  'capability-remove'
])

const STATUS = Object.freeze(['active', 'vetoed', 'reverted'])

export function caminhoDosRecibos(casa) {
  if (!isAbsolute(casa ?? '')) {
    throw new Error('A casa do Omni precisa usar caminho absoluto para os recibos de evolução.')
  }
  return join(casa, 'learning', 'evolution-receipts.json')
}

function agora(at) {
  const quando = at ? new Date(at) : new Date()
  if (Number.isNaN(quando.getTime())) throw new Error('Carimbo de tempo inválido para o recibo.')
  return quando.toISOString()
}

function storeVazio(at) {
  const carimbo = agora(at)
  return {
    schemaVersion: RECIBOS_SCHEMA_VERSION,
    store: { id: 'omni-evolution-receipts', createdAt: carimbo, updatedAt: carimbo },
    receipts: []
  }
}

function textoCurto(valor, rotulo, max = 600) {
  if (typeof valor !== 'string' || !valor.trim()) throw new Error(`${rotulo} é obrigatório no recibo.`)
  const limpo = valor.trim()
  if (limpo.length > max) throw new Error(`${rotulo} excede ${max} caracteres.`)
  return limpo
}

function reversaoValida(revert) {
  if (!revert || typeof revert !== 'object') throw new Error('O recibo precisa declarar como reverter.')
  if (!ESTRATEGIAS_REVERSAO.includes(revert.strategy)) {
    throw new Error(`Estratégia de reversão desconhecida: ${revert.strategy}.`)
  }
  const ref = textoCurto(revert.ref, 'A referência de reversão', 400)
  return { strategy: revert.strategy, ref }
}

function reciboValido(item) {
  return item &&
    typeof item.id === 'string' &&
    TIPOS_RECIBO.includes(item.kind) &&
    typeof item.summary === 'string' &&
    typeof item.at === 'string' &&
    STATUS.includes(item.status) &&
    item.revert && ESTRATEGIAS_REVERSAO.includes(item.revert.strategy)
}

function validarStore(store, caminho) {
  if (store?.schemaVersion !== RECIBOS_SCHEMA_VERSION || !Array.isArray(store?.receipts)) {
    throw new Error(`Ledger de recibos inválido em ${caminho}.`)
  }
  // Quarentena por registro: um recibo corrompido é descartado, nunca derruba o ledger inteiro.
  store.receipts = store.receipts.filter(reciboValido)
  return store
}

// Trava no molde das falhas (desvio 15): open com wx, 40 tentativas a cada 50 ms; trava com mais
// de 10 s é de escrita morta. O caminho sai de caminhoDosRecibos, que recusa casa relativa antes
// de criar pasta.
async function adquirirTrava(casa) {
  const pasta = dirname(caminhoDosRecibos(casa))
  await mkdir(pasta, { recursive: true })
  const caminhoDaTrava = join(pasta, 'evolution-receipts.lock')
  for (let tentativa = 0; tentativa < 40; tentativa += 1) {
    try {
      const handle = await open(caminhoDaTrava, 'wx')
      return async () => {
        await handle.close()
        await unlink(caminhoDaTrava).catch(() => undefined)
      }
    } catch (erro) {
      if (erro?.code !== 'EEXIST') throw erro
      const idade = Date.now() - (await stat(caminhoDaTrava).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs
      if (idade > 10_000) await unlink(caminhoDaTrava).catch(() => undefined)
      await new Promise((resolver) => setTimeout(resolver, 50))
    }
  }
  throw new Error('Os recibos de evolução estão ocupados por outra escrita.')
}

// Carga dos escritores, sob a trava, pela ponte do omni.db. lerRecibos segue no arquivo (desvio 8).
function carregarSobTrava(casa) {
  const caminho = caminhoDosRecibos(casa)
  const texto = carregarTextoDoEstado(casa, 'learning/evolution-receipts.json', {
    versao: RECIBOS_SCHEMA_VERSION,
    validar: (doc) => validarStore(doc, caminho)
  })
  return texto === null ? storeVazio() : validarStore(JSON.parse(texto), caminho)
}

/** Retenção: os RETENCAO_MAXIMA ativos mais recentes e todo veto ou revertido, na ordem original. */
export function aplicarRetencao(receipts) {
  const ativos = receipts.filter((item) => item.status === 'active')
  if (ativos.length <= RETENCAO_MAXIMA) return receipts
  const despejados = new Set(ativos.slice(0, ativos.length - RETENCAO_MAXIMA))
  return receipts.filter((item) => !despejados.has(item))
}

function gravar(casa, store, at) {
  store.store.updatedAt = agora(at)
  store.receipts = aplicarRetencao(store.receipts)
  gravarTextoDoEstado(casa, 'learning/evolution-receipts.json', `${JSON.stringify(store, null, 2)}\n`)
  return store
}

export async function lerRecibos(casa) {
  const caminho = caminhoDosRecibos(casa)
  try {
    return validarStore(JSON.parse(await readFile(caminho, 'utf8')), caminho)
  } catch (erro) {
    if (erro?.code === 'ENOENT') return storeVazio()
    throw erro
  }
}

/**
 * Grava um recibo. EN5.11 r2: com `unico`, o recibo é um por alvo de reversão (mesmo tipo, estratégia e ref),
 * conferido sob a trava do ledger: dois fluxos concorrentes que pedem o mesmo recibo recebem o mesmo, e o
 * existente volta como está (inclusive vetado ou revertido; quem chama confere o status).
 */
export async function registrarRecibo(casa, entrada, { at, unico = false } = {}) {
  const recibo = {
    id: `receipt-${randomUUID()}`,
    kind: TIPOS_RECIBO.includes(entrada?.kind) ? entrada.kind : (() => {
      throw new Error(`Tipo de recibo desconhecido: ${entrada?.kind}.`)
    })(),
    summary: textoCurto(entrada?.summary, 'O resumo do recibo'),
    reason: textoCurto(entrada?.reason, 'O motivo do recibo'),
    subjectId: typeof entrada?.subjectId === 'string' ? entrada.subjectId.slice(0, 200) : null,
    // EN5.10 (V8): a entidade de melhoria viaja no próprio recibo; o veto importado por outra máquina
    // continua apontando para a mesma chave. Campo aditivo: a raiz antiga o preserva ao regravar.
    ...(ENTIDADE.test(entrada?.entityId ?? '') ? { entityId: entrada.entityId } : {}),
    revert: reversaoValida(entrada?.revert),
    status: 'active',
    at: agora(at),
    vetoedAt: null
  }
  const release = await adquirirTrava(casa)
  try {
    const store = carregarSobTrava(casa)
    if (unico) {
      const existente = store.receipts.find((item) => item.kind === recibo.kind &&
        item.revert?.strategy === recibo.revert.strategy && item.revert?.ref === recibo.revert.ref)
      if (existente) return existente
    }
    store.receipts.push(recibo)
    gravar(casa, store, at)
  } finally {
    await release()
  }
  return recibo
}

// EN5.10 (V8): o veto liga a entidade de melhoria do recibo (registro-entidades.mjs). A carga é
// preguiçosa para não pesar o hook, que importa este módulo só para o radar. Idempotente: vetar de novo
// (ou marcar revertido) refaz a ligação que tenha falhado antes. A falha da ligação não desfaz o veto
// do ledger: volta no resultado, para quem chamou ver que o veto ainda não segura a entidade.
async function ligarVetoAEntidade(casa, recibo, at) {
  if (!recibo.entityId && !/^(?:improvement|proposal)-/.test(recibo.subjectId ?? '')) {
    return { result: 'not-improvement', entityId: null }
  }
  try {
    const { vetarEntidadeDoRecibo } = await import('./registro-entidades.mjs')
    return await vetarEntidadeDoRecibo(casa, recibo, { at })
  } catch (erro) {
    return { result: 'failed', entityId: recibo.entityId ?? null, error: erro?.code ?? erro?.name ?? 'Error' }
  }
}

export async function vetarRecibo(casa, id, { at } = {}) {
  const release = await adquirirTrava(casa)
  let saida
  try {
    const store = carregarSobTrava(casa)
    const recibo = store.receipts.find((item) => item.id === id)
    if (!recibo) return { result: 'not-found', id }
    // Revertido já passou pelo veto: vetar de novo não o rebaixa para vetoed.
    if (recibo.status !== 'active') {
      saida = { result: 'already-vetoed', recibo }
    } else {
      recibo.status = 'vetoed'
      recibo.vetoedAt = agora(at)
      gravar(casa, store, at)
      // O chamador executa a reversão real guiado por recibo.revert e marca 'reverted' depois.
      saida = { result: 'vetoed', recibo }
    }
  } finally {
    await release()
  }
  return { ...saida, entidade: await ligarVetoAEntidade(casa, saida.recibo, at) }
}

export async function marcarRevertido(casa, id, { at } = {}) {
  const release = await adquirirTrava(casa)
  let saida
  try {
    const store = carregarSobTrava(casa)
    const recibo = store.receipts.find((item) => item.id === id)
    if (!recibo) return { result: 'not-found', id }
    recibo.status = 'reverted'
    if (!recibo.vetoedAt) recibo.vetoedAt = agora(at)
    gravar(casa, store, at)
    saida = { result: 'reverted', recibo }
  } finally {
    await release()
  }
  return { ...saida, entidade: await ligarVetoAEntidade(casa, saida.recibo, at) }
}

// EN4.5 · Vetos entre máquinas: o veto só cresce. Ordem do status: active < vetoed < reverted; na união
// cada recibo fica no status mais adiantado dos dois lados, e o recibo vetado que só um lado tem entra
// inteiro. Puras: quem importa o pacote da casa grava o resultado (pacote-casa.mjs).
const ORDEM_DO_STATUS = Object.freeze(['active', 'vetoed', 'reverted'])

/** Recibos válidos com veto (vetoed ou reverted) de um ledger já lido. */
export function recibosVetados(store) {
  const receipts = Array.isArray(store?.receipts) ? store.receipts : []
  return receipts.filter((item) => reciboValido(item) && item.status !== 'active').map((item) => structuredClone(item))
}

/**
 * Une ao ledger os vetos que a casa já tinha. Devolve { store, mudou, faltando }: `faltando` lista os IDs
 * vetados que, depois da união, ainda não estão vetados no ledger (vazio quando a união fechou). Ledger
 * ausente (null) vira um vazio, se houver veto a unir; ledger de outra versão lança.
 */
export function unirVetos(store, vetados, { at } = {}) {
  if (vetados.length === 0) return { store, mudou: false, faltando: [] }
  if (store !== null && store?.schemaVersion !== RECIBOS_SCHEMA_VERSION) {
    throw new Error('Ledger de recibos em outra versão: a união dos vetos não grava por cima.')
  }
  const proximo = store === null ? storeVazio(at) : structuredClone(store)
  if (!Array.isArray(proximo.receipts)) throw new Error('Ledger de recibos sem a lista de recibos.')
  let mudou = false
  for (const veto of vetados) {
    const i = proximo.receipts.findIndex((item) => item?.id === veto.id)
    if (i === -1) {
      proximo.receipts.push(structuredClone(veto))
      mudou = true
    } else if (ORDEM_DO_STATUS.indexOf(veto.status) > ORDEM_DO_STATUS.indexOf(proximo.receipts[i].status)) {
      proximo.receipts[i] = { ...proximo.receipts[i], status: veto.status, vetoedAt: proximo.receipts[i].vetoedAt ?? veto.vetoedAt ?? null }
      mudou = true
    }
  }
  if (mudou && proximo.store && typeof proximo.store === 'object') proximo.store.updatedAt = agora(at)
  const faltando = vetados
    .filter((veto) => {
      const item = proximo.receipts.find((r) => r?.id === veto.id)
      return !item || ORDEM_DO_STATUS.indexOf(item.status) < ORDEM_DO_STATUS.indexOf(veto.status)
    })
    .map((veto) => veto.id)
  return { store: proximo, mudou, faltando }
}

export async function recibosAtivos(casa) {
  return (await lerRecibos(casa)).receipts.filter((item) => item.status === 'active')
}

// Bloco compacto para o radar do proprietário no hook. Sem segredo, só resumo e o id do veto.
export function resumoParaRadar(receipts, { limite = 8 } = {}) {
  const ativos = (receipts ?? []).filter((item) => item?.status === 'active')
  if (ativos.length === 0) return null
  const recentes = ativos.slice(-limite)
  const linhas = recentes.map((item) => `- [${item.kind}] ${item.summary} — vete com "tira ${item.id}"`)
  const extra = ativos.length > recentes.length ? `\n(+${ativos.length - recentes.length} outros)` : ''
  return [
    `O Omni evoluiu sozinho desde a última vez (${ativos.length} ${ativos.length === 1 ? 'mudança' : 'mudanças'}); cada uma é reversível:`,
    ...linhas
  ].join('\n') + extra
}
