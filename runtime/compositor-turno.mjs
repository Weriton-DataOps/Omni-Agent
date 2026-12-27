// EN5.1 · Costura do compositor único com a casa (AC29, AC03; critérios 1 e 11 do 01).
// - identidadeDoTurno: o que o compositor não inventa (evento, sessão, máquina, raiz carregada). A raiz
//   vem do contrato de integridade da própria raiz (versão e releaseFingerprint), lido uma vez por
//   processo e só nos eventos que gravam registro: a rota tranquila do PostToolUse nunca chega aqui.
// - gravarRegistroDoTurno: grava no omni.db (v6) sem nunca lançar; falha vira degradação anotada e o
//   turno segue com o contexto já composto.
// - comporContextoDoTurno: a mesma montagem que o hook usa, para o eval (EN5.8) chamar no lugar do prompt
//   de sistema próprio: mesmo montador, mesma versão, hash do contexto e hash por bloco.
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildHookTurnContext } from '../dist/application/build-turn-context/build-hook-context.js'
import { maquinaAtual, registrarDegradacao } from './casa/banco.mjs'
import { existeRegistroTurno, gravarRegistroTurno } from './casa/loja-registro-turno.mjs'
import { lerIdentidadeDaRaiz } from './identidade-raiz.mjs'
import { lerPersonalidadeAtiva } from './personalidade.mjs'

const raizDoPlugin = dirname(dirname(fileURLToPath(import.meta.url)))
const SEM_ESPACO = /^\S{1,300}$/
const SEGMENTO = /^[a-z0-9][a-z0-9-]{0,60}$/

/** { version, fingerprint } da raiz, do contrato de integridade dela. Uma leitura por processo. */
export async function identidadeDaRaiz(raiz = raizDoPlugin) {
  // a mesma leitura em cache do produtor do envelope (EN5.3): uma por processo, nao uma por consumidor
  const { version, fingerprint } = lerIdentidadeDaRaiz(raiz)
  return { version, fingerprint }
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

// C30: a ativação chega por até três eventos do mesmo prompt (UserPromptSubmit, UserPromptExpansion e
// PreToolUse da Skill), em qualquer ordem. O registro por turno de quem entregou primeiro, com o
// `prompt_id` do host no id do evento, é a prova de "já emitida neste prompt". Sem prompt_id não há turno
// para comparar e nada é suprimido; a consulta que falha também não suprime (a ativação sai).
export const EVENTOS_DA_ATIVACAO = Object.freeze({
  UserPromptSubmit: 'user-prompt-activation',
  UserPromptExpansion: 'prompt-expansion-activation',
  PreToolUse: 'skill-activation'
})

/** O `prompt_id` que o host manda em todo evento do mesmo prompt, ou null. */
export function promptDoHost(input) {
  const id = input?.prompt_id
  return typeof id === 'string' && SEM_ESPACO.test(id) ? id : null
}

/**
 * Chave da ativação no registro por turno: sessão e prompt do host. O evento_id é UNIQUE na casa inteira;
 * com o prompt sozinho, o mesmo tipo de evento e o mesmo prompt_id em outra sessão seria recusado e a
 * sessão ficaria sem registro (e repetiria a ativação). A consulta e a gravação usam esta mesma chave.
 */
export function idDaAtivacao(sessao, promptId) {
  if (typeof sessao !== 'string' || !SEM_ESPACO.test(sessao) || !promptId) return null
  return `${sessao}:${promptId}`
}

/** A ativação já foi entregue neste prompt desta sessão (por qualquer um dos três eventos)? Nunca lança. */
export function ativacaoJaEmitidaNoPrompt(casa, promptId, sessao, env = process.env) {
  const chave = idDaAtivacao(sessao, promptId)
  if (!chave) return false
  try {
    return existeRegistroTurno(casa, Object.values(EVENTOS_DA_ATIVACAO).map((evento) => `claude-code:${evento}:${chave}`.slice(0, 300)), sessao, env)
  } catch {
    return false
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
