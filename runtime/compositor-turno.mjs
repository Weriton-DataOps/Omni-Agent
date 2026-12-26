// EN5.1 · Costura do compositor único com a casa (AC29, AC03; critérios 1 e 11 do 01).
// - identidadeDoTurno: o que o compositor não inventa (evento, sessão, máquina, raiz carregada). A raiz
//   vem do contrato de integridade da própria raiz (versão e releaseFingerprint), lido uma vez por
//   processo e só nos eventos que gravam registro: a rota tranquila do PostToolUse nunca chega aqui.
// - gravarRegistroDoTurno: grava no omni.db (v6) sem nunca lançar; falha vira degradação anotada e o
//   turno segue com o contexto já composto.
// - comporContextoDoTurno: a mesma montagem que o hook usa, para o eval (EN5.8) chamar no lugar do prompt
//   de sistema próprio: mesmo montador, mesma versão, hash do contexto e hash por bloco.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildHookTurnContext } from '../dist/application/build-turn-context/build-hook-context.js'
import { maquinaAtual, registrarDegradacao } from './casa/banco.mjs'
import { gravarRegistroTurno } from './casa/loja-registro-turno.mjs'
import { lerPersonalidadeAtiva } from './personalidade.mjs'

const raizDoPlugin = dirname(dirname(fileURLToPath(import.meta.url)))
const SEM_ESPACO = /^\S{1,300}$/
const SEGMENTO = /^[a-z0-9][a-z0-9-]{0,60}$/

const identidadesDaRaiz = new Map()

/** { version, fingerprint } da raiz, do contrato de integridade dela. Uma leitura por processo. */
export async function identidadeDaRaiz(raiz = raizDoPlugin) {
  if (!identidadesDaRaiz.has(raiz)) {
    identidadesDaRaiz.set(raiz, readFile(join(raiz, 'contratos', 'atualizacao', 'integridade.json'), 'utf8').then((texto) => {
      const identidade = JSON.parse(texto)?.identity ?? {}
      return { version: identidade.version, fingerprint: identidade.releaseFingerprint }
    }))
  }
  try {
    return await identidadesDaRaiz.get(raiz)
  } catch (erro) {
    identidadesDaRaiz.delete(raiz)
    throw erro
  }
}

/**
 * Identidade do evento para o registro por turno. `evento` é o tipo do host em kebab (user-prompt,
 * session-start-compact...); `idDoEvento`, quando há (o turno da auditoria), correlaciona o registro com
 * ele; sem isso, um UUID novo: o mesmo pedido repetido é outro turno.
 */
export async function identidadeDoTurno({ evento, sessao = null, idDoEvento = null, raiz = raizDoPlugin, agora = new Date() }) {
  if (!SEGMENTO.test(String(evento))) throw new Error(`evento fora do formato: ${evento}`)
  const sufixo = typeof idDoEvento === 'string' && SEM_ESPACO.test(idDoEvento) ? idDoEvento : randomUUID()
  return {
    eventId: `claude-code:${evento}:${sufixo}`.slice(0, 300),
    session: typeof sessao === 'string' && SEM_ESPACO.test(sessao) ? sessao : null,
    machine: maquinaAtual(),
    root: await identidadeDaRaiz(raiz),
    recordedAt: agora.toISOString()
  }
}

/** Identidade ou null; a falha (contrato de integridade ilegível) vira degradação e o turno segue. */
export async function identidadeDoTurnoOuNada(casa, opcoes, env = process.env) {
  try {
    return await identidadeDoTurno(opcoes)
  } catch (erro) {
    registrarDegradacao(casa, 'registro-turno.identidade', erro, env)
    return null
  }
}

/** Grava o registro do turno. Nunca lança: { gravado: true } ou { gravado: false } com a degradação anotada. */
export function gravarRegistroDoTurno(casa, registro, env = process.env) {
  if (!registro) return { gravado: false, motivo: 'sem-registro' }
  try {
    gravarRegistroTurno(casa, registro, env)
    return { gravado: true }
  } catch (erro) {
    registrarDegradacao(casa, 'registro-turno.gravar', erro, env)
    return { gravado: false, motivo: 'falha-na-gravacao' }
  }
}

/** Memórias que a rota escolhida aplicou, no formato de item do registro (sem conteúdo). */
export function memoriasAplicadas(contexto, rota) {
  if (!rota) return []
  const aplicadas = contexto?.retrieval?.applied?.[rota]
  if (!Array.isArray(aplicadas)) return []
  return aplicadas
    .filter((item) => typeof item?.id === 'string' && typeof item?.version === 'string')
    .map((item) => ({ id: item.id, type: 'memoria', version: item.version, block: 'projection:relevant-confirmed-memory', reason: `rota:${rota}` }))
}

/**
 * Costura do EN5.8: o eval monta o contexto com o mesmo compositor do hook. Recebe as mesmas entradas
 * de buildHookTurnContext (projeção, semente da galeria, direção persistente...) e devolve o texto, o
 * hash do contexto composto e o hash por bloco, para comparar bloco a bloco com o turno real.
 */
export async function comporContextoDoTurno({ pluginRoot = raizDoPlugin, persona, ...entrada } = {}) {
  const personaCarregada = persona === undefined ? await lerPersonalidadeAtiva({ pluginRoot }) : persona
  const montado = buildHookTurnContext({ projection: '', ...entrada, persona: personaCarregada })
  return { text: montado.text, contextHash: montado.contextHash, blockHashes: montado.blockHashes, included: montado.included, omitted: montado.omitted, compacted: montado.compacted }
}
