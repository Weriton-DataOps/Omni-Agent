import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { consultarManifesto, criarConferente, lerCompatibilidade, saidaDaCompatibilidade } from './compatibilidade-raiz.mjs'
import { comConferenciaNaTrava } from './conferencia-raiz.mjs'
import { casaDoOmni } from './memoria.mjs'
import { confirmarReleasesCarregadas } from './release-autonoma.mjs'
import { observarRuntimeCarregado, contextoRuntimeCarregado } from './release-session.mjs'

const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CONFIRMAR_RELEASES = 'release-loaded.confirmar-releases'

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

export async function tratarHookReleaseLoaded(input, env = process.env, deps = {}) {
  if (!['SessionStart', 'UserPromptSubmit'].includes(input?.hook_event_name)) return { suppressOutput: true }
  const casa = (deps.casaDoOmni ?? casaDoOmni)(env)
  const loaded = await observarRuntimeCarregado(input, casa, deps.pluginRoot ?? PLUGIN_ROOT, deps.observationDeps)
  const identity = loaded ? { loadedPlugin: loaded, hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: contextoRuntimeCarregado(loaded) } } : {}
  if (input.hook_event_name === 'UserPromptSubmit') return { suppressOutput: true, ...identity }
  // EN1.7: confirmar release é incompatível fora da raiz instalada; recusa com aviso, nunca reinicia.
  const compatibilidade = deps.compatibilidade ?? await lerCompatibilidade(env, { raizCarregada: deps.pluginRoot ?? PLUGIN_ROOT })
  const manifesto = consultarManifesto(compatibilidade, [CONFIRMAR_RELEASES])
  // EN4.1: a confirmação (a volta da release) confere de novo dentro da trava do estado; o aviso Q17
  // sai uma vez por sessão.
  const conferente = criarConferente(compatibilidade, { env })
  const sessao = { casa, sessionId: input.session_id }
  if (!manifesto.pode(CONFIRMAR_RELEASES)) {
    return {
      suppressOutput: true,
      ...identity,
      handshake: 'recusado-pela-compatibilidade',
      confirmed: 0,
      ...await saidaDaCompatibilidade(manifesto, conferente, sessao)
    }
  }
  const result = await comConferenciaNaTrava(conferente, CONFIRMAR_RELEASES, () => (deps.confirmarReleasesCarregadas ?? confirmarReleasesCarregadas)({
    casa,
    pluginRoot: deps.pluginRoot ?? PLUGIN_ROOT,
    at: deps.at
  }))
  return {
    suppressOutput: true,
    ...identity,
    handshake: result.result,
    confirmed: result.confirmed,
    evidenceFingerprint: hash(JSON.stringify({
      result: result.result,
      confirmed: result.confirmed,
      rejected: result.rejected,
      loadedRootFingerprint: result.loadedRootFingerprint
    })),
    ...await saidaDaCompatibilidade(manifesto, conferente, sessao)
  }
}

async function entradaPadrao() {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  return raw.trim() ? JSON.parse(raw) : {}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.stdout.write(`${JSON.stringify(await tratarHookReleaseLoaded(await entradaPadrao()))}\n`)
  } catch (error) {
    process.stderr.write(`Handshake carregado do Omni: ${hash(`${error?.name ?? 'Error'}:${error?.code ?? 'no-code'}`)}\n`)
    process.stdout.write(`${JSON.stringify({ suppressOutput: true })}\n`)
  }
}
