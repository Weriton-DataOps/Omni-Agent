import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { observarRuntimeCarregado } from '../runtime/release-session.mjs'
import { tratarHookReleaseLoaded } from '../runtime/hook-release-loaded.mjs'
import { manifestoDestaRaiz } from '../runtime/compatibilidade-raiz.mjs'
import { manifestoDaRaiz } from '../runtime/fundacao/compatibilidade.mjs'

test('readback por sessão identifica o hook executado, inclusive retomada sem transação de release', async () => {
  const home=await mkdtemp(join(tmpdir(),'omni-loaded-session-'))
  const root=join(home,'plugin-old')
  const input={hook_event_name:'UserPromptSubmit',session_id:'owner-session-one'}
  try {
    const verify=async () => ({releaseVersion:'0.24.1',fingerprint:'a'.repeat(64),status:'verified'})
    const output=await tratarHookReleaseLoaded(input,{}, {casaDoOmni:()=>home,pluginRoot:root,observationDeps:{verify}})
    assert.equal(output.loadedPlugin.version,'0.24.1','Instalação mais nova não altera a raiz observada')
    assert.match(output.hookSpecificOutput.additionalContext,/omni-runtime-carregado/)
    const file=join(home,'runtime','loaded-sessions',output.loadedPlugin.sessionKey+'.json')
    assert.equal(JSON.parse(await readFile(file,'utf8')).version,'0.24.1')
    const reloaded=await observarRuntimeCarregado(input,home,join(home,'plugin-new'),{verify:async()=>({releaseVersion:'0.24.3',fingerprint:'b'.repeat(64),status:'verified'})})
    assert.equal(JSON.parse(await readFile(file,'utf8')).version,'0.24.3')
    assert.notEqual(reloaded.rootFingerprint,output.loadedPlugin.rootFingerprint)
    const drifted=await observarRuntimeCarregado(input,home,root,{verify:async()=>({releaseVersion:'0.24.3',status:'drifted'})})
    assert.equal(drifted.integrity,'drifted')
    assert.equal(await observarRuntimeCarregado({...input,hook_event_name:'PostToolUse'},home,root),null)
    assert.equal(await observarRuntimeCarregado({...input,session_id:undefined},home,root),null)
  } finally {await rm(home,{recursive:true,force:true})}
})

// EN4.1 (AC24; Q17, P1-1): a versão carregada diverge da instalada. O aviso sai uma vez por sessão e a
// observação segura roda sempre; a confirmação da release (incompatível) segue recusada (V21).
test('Q17: versão instalada diferente da carregada vira aviso único por sessão sem bloquear a observação segura', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omni-loaded-session-q17-'))
  const raizRepo = fileURLToPath(new URL('..', import.meta.url))
  const carregado = manifestoDestaRaiz(raizRepo)
  const [maior, menor] = carregado.raiz.versao.split('.').map(Number)
  const versao = `${maior}.${menor + 1}.0`
  const sha = 'b'.repeat(40)
  const compatibilidade = { carregado, atual: { versao, sha, manifesto: manifestoDaRaiz({ versao, sha, bancos: carregado.esquema.bancos }) } }
  let confirmacoes = 0
  const deps = {
    casaDoOmni: () => home,
    pluginRoot: join(home, 'plugin-carregado'),
    compatibilidade,
    observationDeps: { verify: async () => ({ releaseVersion: carregado.raiz.versao, fingerprint: 'a'.repeat(64), status: 'verified' }) },
    confirmarReleasesCarregadas: async () => { confirmacoes += 1; return { result: 'no-loaded-release-match', confirmed: 0, rejected: 0 } }
  }
  try {
    const partida = { hook_event_name: 'SessionStart', session_id: 'owner-session-q17' }
    const primeira = await tratarHookReleaseLoaded(partida, {}, deps)
    const prompt = await tratarHookReleaseLoaded({ ...partida, hook_event_name: 'UserPromptSubmit' }, {}, deps)
    const retomada = await tratarHookReleaseLoaded(partida, {}, deps)
    assert.match(primeira.systemMessage, new RegExp(`raiz ${carregado.raiz.versao} e a instalada é ${versao}`))
    assert.equal(primeira.compatibilidade?.aviso?.q17, 'emitido')
    assert.equal(prompt.systemMessage, undefined)
    assert.equal(retomada.systemMessage, undefined, 'o mesmo aviso não se repete na sessão')
    assert.equal(retomada.compatibilidade?.aviso?.q17, 'ja-emitido-na-sessao')
    for (const saida of [primeira, prompt, retomada]) assert.equal(saida.loadedPlugin.version, carregado.raiz.versao, 'a observação segura roda')
    assert.equal(retomada.handshake, 'recusado-pela-compatibilidade')
    assert.equal(confirmacoes, 0)
    const outra = await tratarHookReleaseLoaded({ ...partida, session_id: 'owner-session-q17-outra' }, {}, deps)
    assert.equal(outra.compatibilidade?.aviso?.q17, 'emitido')
  } finally { await rm(home, { recursive: true, force: true }) }
})
