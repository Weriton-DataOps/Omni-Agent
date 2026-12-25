import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { consultarManifesto, criarConferente, lerCompatibilidade, saidaDaCompatibilidade } from './compatibilidade-raiz.mjs'
import { comConferenciaNaTrava } from './conferencia-raiz.mjs'
import { casaDoOmni } from './memoria.mjs'
import { lerReadbackGuardiao, raizesDoGuardiao } from './readback-guardiao.mjs'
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
  const raizCarregada = deps.pluginRoot ?? PLUGIN_ROOT
  const partida = input.hook_event_name === 'SessionStart'
  // EN1.7: confirmar release é incompatível fora da raiz instalada; recusa com aviso, nunca reinicia.
  // EN4.3: lida antes da observação para o readback do guardião saber a raiz instalada sem reler o atual.json.
  const compatibilidade = partida ? deps.compatibilidade ?? await lerCompatibilidade(env, { raizCarregada }) : null
  // EN4.3 (V20): só o SessionStart lê os artefatos de guarda, e só se a sessão for observada. O resultado
  // vai para o campo `guardiao` do readback da sessão; nenhum texto novo entra no contexto.
  const guardiao = partida
    ? () => lerReadbackGuardiao(raizesDoGuardiao(env, raizCarregada, compatibilidade), deps.guardiaoDeps)
    : undefined
  const loaded = await observarRuntimeCarregado(input, casa, raizCarregada, { guardiao, ...deps.observationDeps })
  // O `guardiao` fica só no arquivo da sessão: a saída do hook continua a mesma de antes.
  const { guardiao: _gravadoNaSessao, ...observado } = loaded ?? {}
  const identity = loaded ? { loadedPlugin: observado, hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: contextoRuntimeCarregado(loaded) } } : {}
  if (input.hook_event_name === 'UserPromptSubmit') return { suppressOutput: true, ...identity }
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
