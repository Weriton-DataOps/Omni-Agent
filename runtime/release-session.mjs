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
    integrity: integrity.status, observedAt: new Date().toISOString()
  }
  // EN4.3 (V20): quem lê o guardião é o SessionStart (deps.guardiao); o prompt seguinte só carrega o
  // campo `guardiao` já gravado na sessão, sem reler os artefatos de guarda.
  if (typeof deps.guardiao === 'function') observation.guardiao = await lerGuardiao(deps.guardiao)
  const store = deps.store ?? new NodeLocalJsonStore()
  const path = join(casa, 'runtime', 'loaded-sessions', `${observation.sessionKey}.json`)
  if (observation.guardiao || typeof store.update !== 'function') {
    await store.write(path, observation)
    return observation
  }
  try {
    return await store.update(path, (anterior) => anterior?.guardiao && typeof anterior.guardiao === 'object'
      ? { ...observation, guardiao: anterior.guardiao }
      : observation)
  } catch {
    // Readback anterior ilegível: a observação nova vale sozinha, como antes do EN4.3.
    await store.write(path, observation)
    return observation
  }
}

export function contextoRuntimeCarregado(observation) {
  return `<omni-runtime-carregado>Hook deste turno: versão ${observation.version ?? 'desconhecida'}; integridade ${observation.integrity}; observado ${observation.observedAt}. Esta é a raiz executada pelo hook, não apenas a instalação ou um operador manual. Readback: runtime/loaded-sessions/${observation.sessionKey}.json. Consulta operacional: powershell -NoProfile -ExecutionPolicy Bypass -File CAMINHO_ABSOLUTO_DO_PLUGIN/scripts/omni.ps1 diagnostico --sessao ID_ATUAL (somente leitura, sem pipeline node -e). Diferencie operator de loadedSession e tarefa histórica de capacidade atual. needs-owner só é solicitação comprovada com authorityRequest; diagnosis-required-not-proven-authority pede diagnóstico, não autorização genérica.</omni-runtime-carregado>`
}
