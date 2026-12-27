import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { NodeLocalJsonStore } from '../dist/adapters/local-json/node-local-json-store.js'
import { isPrimaryClaudeScope } from '../dist/adapters/claude/host-input.js'
import { verificarIntegridadeRelease } from './integridade-release.mjs'
import { readbackDeFalha } from './readback-guardiao.mjs'

// EN4.3: o readback do guardião é só leitura e nunca derruba a observação; falha vira aviso.
async function lerGuardiao(ler) {
  try {
    const resultado = await ler()
    return resultado && typeof resultado === 'object' ? resultado : readbackDeFalha()
  } catch {
    return readbackDeFalha()
  }
}

// C2: o carimbo textual sai só em sessão ativada, no primeiro prompt dela ou na mudança real de versão,
// integridade ou raiz executada. A marca do que já foi emitido mora no próprio readback da sessão
// (campo `carimbo`); o SessionStart regrava o readback sem ela e nunca emite (o compositor já usa o
// orçamento ali), então o primeiro prompt depois da compactação ou da retomada traz o carimbo de volta.
const CAMPOS_DO_CARIMBO = ['version', 'integrity', 'rootFingerprint', 'payloadFingerprint']

function identidadeDoCarimbo(observation) {
  return Object.fromEntries(CAMPOS_DO_CARIMBO.map((campo) => [campo, observation[campo] ?? null]))
}

function mesmoCarimbo(anterior, observation) {
  return Boolean(anterior) && typeof anterior === 'object' &&
    CAMPOS_DO_CARIMBO.every((campo) => anterior[campo] === (observation[campo] ?? null))
}

// V23 (sessão mista): o readback guarda só a observação mais recente, então ele diz desde quando a sessão segue
// na mesma identidade (versão, integridade, raiz e payload): identidadeDesde é a hora da primeira observação da
// sequência contínua atual. Mesma identidade mantém o início; qualquer troca, ou readback anterior ausente ou
// ilegível, recomeça na observação de agora. Quem mede efeito só conta o que veio depois.
function identidadeDesde(anterior, observation) {
  const mesma = Boolean(anterior) && typeof anterior === 'object' && typeof anterior.identidadeDesde === 'string' &&
    CAMPOS_DO_CARIMBO.every((campo) => anterior[campo] === (observation[campo] ?? null))
  return mesma ? anterior.identidadeDesde : observation.observedAt
}

function decidirCarimbo(anterior, observation, sessaoAtiva) {
  const ativaNoPrompt = observation.hookEvent === 'UserPromptSubmit' && sessaoAtiva === true
  const emitir = ativaNoPrompt && !mesmoCarimbo(anterior?.carimbo, observation)
  const carimbo = emitir ? identidadeDoCarimbo(observation) : ativaNoPrompt ? anterior.carimbo : null
  return { emitir, carimbo }
}

export async function observarRuntimeCarregado(input, casa, pluginRoot, deps = {}) {
  if (!['SessionStart', 'UserPromptSubmit'].includes(input?.hook_event_name) ||
      !isPrimaryClaudeScope(input) || typeof input.session_id !== 'string' || !input.session_id) return null
  const digest = value => createHash('sha256').update(value, 'utf8').digest('hex')
  const integrity = await (deps.verify ?? verificarIntegridadeRelease)(pluginRoot)
  const observation = {
    schemaVersion: 1, source: 'executed-hook', hookEvent: input.hook_event_name,
    sessionKey: digest(input.session_id), rootFingerprint: digest(pluginRoot),
    version: integrity.releaseVersion ?? integrity.manifestVersion ?? null,
    payloadFingerprint: integrity.fingerprint ?? null,
    integrity: integrity.status, observedAt: (deps.agora?.() ?? new Date()).toISOString()
  }
  // EN4.3 (V20): quem lê o guardião é o SessionStart (deps.guardiao); o prompt seguinte só carrega o
  // campo `guardiao` já gravado na sessão, sem reler os artefatos de guarda.
  if (typeof deps.guardiao === 'function') observation.guardiao = await lerGuardiao(deps.guardiao)
  const store = deps.store ?? new NodeLocalJsonStore()
  const path = join(casa, 'runtime', 'loaded-sessions', `${observation.sessionKey}.json`)
  // Sem o readback anterior (SessionStart ou store sem update) não há marca para comparar: o prompt de
  // sessão ativada emite e grava a marca; o SessionStart nunca emite.
  const semAnterior = async () => {
    const { emitir, carimbo } = decidirCarimbo(null, observation, deps.sessaoAtiva)
    // A marca do carimbo não vem do anterior, mas o início da sequência da identidade vem, se ele for legível.
    let anterior = null
    try {
      anterior = typeof store.read === 'function' ? await store.read(path) : null
    } catch {
      anterior = null
    }
    const gravar = { ...observation, identidadeDesde: identidadeDesde(anterior, observation) }
    await store.write(path, carimbo ? { ...gravar, carimbo } : gravar)
    return { ...observation, emitirCarimbo: emitir }
  }
  if (observation.guardiao || typeof store.update !== 'function') return semAnterior()
  try {
    let emitirCarimbo = false
    const gravado = await store.update(path, (anterior) => {
      const { emitir, carimbo } = decidirCarimbo(anterior, observation, deps.sessaoAtiva)
      emitirCarimbo = emitir
      return {
        ...observation,
        identidadeDesde: identidadeDesde(anterior, observation),
        ...(anterior?.guardiao && typeof anterior.guardiao === 'object' ? { guardiao: anterior.guardiao } : {}),
        ...(carimbo ? { carimbo } : {})
      }
    })
    return { ...gravado, emitirCarimbo }
  } catch {
    // Readback anterior ilegível: a observação nova vale sozinha, como antes do EN4.3.
    return semAnterior()
  }
}

export function contextoRuntimeCarregado(observation) {
  return `<omni-runtime-carregado>Hook deste turno: versão ${observation.version ?? 'desconhecida'}; integridade ${observation.integrity}; observado ${observation.observedAt}. Esta é a raiz executada pelo hook, não apenas a instalação ou um operador manual. Readback: runtime/loaded-sessions/${observation.sessionKey}.json. Consulta operacional: powershell -NoProfile -ExecutionPolicy Bypass -File CAMINHO_ABSOLUTO_DO_PLUGIN/scripts/omni.ps1 diagnostico --sessao ID_ATUAL (somente leitura, sem pipeline node -e). Diferencie operator de loadedSession e tarefa histórica de capacidade atual. needs-owner só é solicitação comprovada com authorityRequest; diagnosis-required-not-proven-authority pede diagnóstico, não autorização genérica.</omni-runtime-carregado>`
}
