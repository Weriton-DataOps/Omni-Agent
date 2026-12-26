// EN5.4 (04·M6) · Memória só da sessão. O que o dono declara como valendo só para esta sessão fica no
// escopo dela e nunca vira memória durável: não entra no omni.db, nem no memory.json, nem na projeção,
// nem no arquivo morto. Mora num arquivo efêmero por sessão (memory/sessoes/<chave>.json), que vence
// em 24 h e é podado na escrita seguinte; a chave é o sha256 do ID da sessão, nunca o ID cru.
// O turno da mesma sessão a recebe como escopo de tarefa (scope.type 'task', id = chave da sessão): outra
// sessão não tem a chave e não a vê. Revisão r3: cada item leva o projeto (projectId do registro) em que
// foi dito; o turno da mesma sessão noutro projeto não o recebe. projectId null = global da sessão (vale em
// qualquer projeto dela); scopePending = projeto incerto (registro indisponível ou citação ambígua), que
// não entra em turno nenhum. Duas escritas simultâneas na mesma sessão: a última vence (o hook
// processa um prompt por vez por sessão; perder uma frase efêmera não fere a memória durável).
import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { escreverAtomico, lerSeExistir } from './casa/projecao.mjs'
import { pareceConterSegredo, resumoSeguro } from './memoria.mjs'

export const CONTRATO_MEMORIA_DE_SESSAO = 'omni-memoria-sessao-v1'
export const VALIDADE_DA_SESSAO_MS = 24 * 60 * 60 * 1000
const MAXIMO_DE_ITENS = 50
const TIPOS = new Set(['preference', 'episodic', 'semantic', 'procedural', 'objective', 'capability'])

/** Chave da sessão: 'sessao-' + 32 hex do sha256 do ID. Sem ID de sessão não há escopo de sessão: null. */
export function chaveDaSessao(sessionId) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!id) return null
  return `sessao-${createHash('sha256').update(`sessao:${id}`, 'utf8').digest('hex').slice(0, 32)}`
}

function pasta(casa) {
  return join(casa, 'memory', 'sessoes')
}

function normalizar(texto) {
  return String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

function lerArquivo(caminho, chave, agora) {
  let dados
  try {
    dados = JSON.parse(lerSeExistir(caminho) ?? 'null')
  } catch {
    return []
  }
  if (!dados || dados.contract !== CONTRATO_MEMORIA_DE_SESSAO || dados.chave !== chave || !Array.isArray(dados.itens)) return []
  return dados.itens.filter((item) => item && typeof item.text === 'string' && Date.parse(item.expiresAt) > agora)
}

function podarVencidas(casa, agora) {
  try {
    for (const nome of readdirSync(pasta(casa))) {
      if (!/^sessao-[a-f0-9]{32}\.json$/.test(nome)) continue
      const caminho = join(pasta(casa), nome)
      if (agora - statSync(caminho).mtimeMs > VALIDADE_DA_SESSAO_MS) rmSync(caminho, { force: true })
    }
  } catch {
    // Poda é faxina: falhar aqui não impede guardar a frase desta sessão.
  }
}

/**
 * Guarda na sessão as unidades analisadas ({ text, type, reason }) e devolve os registros guardados.
 * Segredo é recusado aqui também; dado pessoal e conversa crua passam pelo mesmo resumo seguro da
 * memória durável (04·M13). Sem chave de sessão, nada é guardado.
 */
export function guardarNaSessao(casa, sessionId, unidades = [], { agora = Date.now() } = {}) {
  const chave = chaveDaSessao(sessionId)
  if (!chave) return { result: 'transient', chave: null, memories: [] }
  const caminho = join(pasta(casa), `${chave}.json`)
  const itens = lerArquivo(caminho, chave, agora)
  const quando = new Date(agora).toISOString()
  const expiresAt = new Date(agora + VALIDADE_DA_SESSAO_MS).toISOString()
  const guardadas = []
  for (const unidade of unidades) {
    const bruto = typeof unidade?.text === 'string' ? unidade.text.trim() : ''
    if (!bruto || pareceConterSegredo(bruto)) continue
    const { texto, motivos } = resumoSeguro(bruto)
    const projectId = typeof unidade.projectId === 'string' && unidade.projectId ? unidade.projectId : null
    const pendente = unidade.escopoPendente === true
    const global = !pendente && projectId === null && unidade.escopoGlobal === true
    const existente = itens.find((item) => normalizar(item.text) === normalizar(texto) && (item.projectId ?? null) === projectId && Boolean(item.scopePending) === pendente && Boolean(item.scopeGlobal) === global)
    if (existente) {
      existente.updatedAt = quando
      existente.expiresAt = expiresAt
      guardadas.push(existente)
      continue
    }
    const item = {
      id: `ses-${randomUUID()}`,
      type: TIPOS.has(unidade.type) ? unidade.type : 'semantic',
      scope: { type: 'task', id: chave },
      text: texto,
      source: 'session-scoped-memory',
      status: 'confirmed',
      confidence: 0.9,
      importance: 0.7,
      occurrences: 1,
      projectId,
      ...(pendente ? { scopePending: true } : {}),
      ...(global ? { scopeGlobal: true } : {}),
      validation: { status: 'confirmed', reasons: ['session-scope', unidade.reason ?? 'session-declaration', ...motivos] },
      evidence: [{ kind: 'session-declaration', recordedAt: quando }],
      createdAt: quando,
      updatedAt: quando,
      lastValidatedAt: quando,
      usageCount: 0,
      expiresAt
    }
    itens.push(item)
    guardadas.push(item)
  }
  podarVencidas(casa, agora)
  if (guardadas.length) {
    escreverAtomico(caminho, `${JSON.stringify({ contract: CONTRATO_MEMORIA_DE_SESSAO, chave, itens: itens.slice(-MAXIMO_DE_ITENS) }, null, 2)}\n`)
  }
  return { result: guardadas.length ? 'session-scoped' : 'transient', chave, memories: guardadas }
}

/**
 * Os registros vigentes da sessão (escopo de tarefa = chave da sessão) que valem no projeto do turno
 * (projetoAtual, ID do registro ou null): os globais explícitos da sessão (scopeGlobal) e os do próprio
 * projeto; sem projeto (projectId null) só em turno sem projeto; os de escopo pendente ficam de fora.
 */
export function lerMemoriaDaSessao(casa, sessionId, { agora = Date.now(), projetoAtual = null } = {}) {
  const chave = chaveDaSessao(sessionId)
  if (!chave) return []
  return lerArquivo(join(pasta(casa), `${chave}.json`), chave, agora)
    .filter((item) => !item.scopePending && (item.scopeGlobal === true || (item.projectId ?? null) === projetoAtual))
}
