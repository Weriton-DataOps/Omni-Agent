import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
    // C2: sessão não ativada não recebe o carimbo (o readback abaixo segue gravado); o comando de ativação recebe.
    assert.equal(output.hookSpecificOutput,undefined)
    const ativando=await tratarHookReleaseLoaded({...input,session_id:'owner-session-two',prompt:'/omni:omni'},{}, {casaDoOmni:()=>home,pluginRoot:root,observationDeps:{verify}})
    assert.match(ativando.hookSpecificOutput.additionalContext,/omni-runtime-carregado/)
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

// EN4.3 (r35; V20): o SessionStart grava o readback por raiz dos artefatos de guarda na sessão carregada,
// sem texto novo no contexto. O prompt seguinte carrega o campo adiante sem reler nada. Home, checkout,
// instalação e cache são falsos; o guardião global falso tem conteúdo neutro.
test('o PreToolUse vivo continua o mesmo até o dono trocar: o SessionStart grava o guardião no readback da sessão sem texto novo', async () => {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-loaded-session-guardiao-'))
  const raizRepo = fileURLToPath(new URL('..', import.meta.url))
  const sha = 'c'.repeat(40)
  const casa = join(raiz, 'casa')
  const homeFalso = join(raiz, 'home')
  const base = join(raiz, 'instalacao')
  const instalada = join(base, 'versoes', sha)
  const cache = join(raiz, 'cache')
  const global = join(homeFalso, '.claude', 'hooks', 'omni-guardiao.mjs')
  const conteudoGlobal = '// fake\n'
  for (const [caminho, conteudo] of [
    [global, conteudoGlobal],
    [join(instalada, 'runtime', 'guardiao.mjs'), "export const VERSAO_GUARDIAO = '9.9.9'\n// fake\n"],
    [join(instalada, 'scripts', 'omni-trava-guarda.mjs'), '// fake trava\n'],
    [join(raiz, 'checkout', 'scripts', 'omni-trava-guarda.mjs'), '// fake trava\n']
  ]) { await mkdir(join(caminho, '..'), { recursive: true }); await writeFile(caminho, conteudo, 'utf8') }
  const carregado = manifestoDestaRaiz(raizRepo)
  const lidos = []
  const deps = {
    casaDoOmni: () => casa,
    pluginRoot: cache,
    compatibilidade: { carregado, atual: { versao: carregado.raiz.versao, sha, manifesto: carregado }, identidade: { versao: carregado.raiz.versao, sha } },
    observationDeps: { verify: async () => ({ releaseVersion: carregado.raiz.versao, fingerprint: 'a'.repeat(64), status: 'verified' }) },
    guardiaoDeps: { lerArquivo: (caminho, ...resto) => { lidos.push(caminho); return readFile(caminho, ...resto) } },
    confirmarReleasesCarregadas: async () => ({ result: 'no-loaded-release-match', confirmed: 0, rejected: 0 })
  }
  const env = { USERPROFILE: homeFalso, OMNI_INSTALACAO: base, OMNI_CHECKOUT: join(raiz, 'checkout') }
  try {
    const partida = { hook_event_name: 'SessionStart', session_id: 'owner-session-guardiao' }
    const saida = await tratarHookReleaseLoaded(partida, env, deps)
    const arquivo = join(casa, 'runtime', 'loaded-sessions', `${saida.loadedPlugin.sessionKey}.json`)
    const gravado = JSON.parse(await readFile(arquivo, 'utf8'))
    assert.equal(gravado.guardiao?.estado, 'divergente')
    assert.deepEqual(gravado.guardiao.divergencias, ['guardiao-global-x-versionado-instalado', 'cache-x-instalada:guardiao-versionado', 'cache-x-instalada:trava-guarda'])
    assert.equal(gravado.guardiao.preparado, true)
    assert.equal(gravado.guardiao.ativo, false)
    assert.equal(gravado.guardiao.trocaBloqueada, 'equivalencia-nao-provada')
    assert.ok(lidos.length <= 6, `leituras no SessionStart: ${lidos.length}`)
    assert.doesNotMatch(saida.hookSpecificOutput?.additionalContext ?? '', /guardi/i, 'nenhum texto novo no contexto')
    assert.equal(await readFile(global, 'utf8'), conteudoGlobal, 'o guardião vivo fica igual')
    lidos.length = 0
    const prompt = await tratarHookReleaseLoaded({ ...partida, hook_event_name: 'UserPromptSubmit' }, env, deps)
    assert.equal(lidos.length, 0, 'o prompt não relê os artefatos de guarda')
    assert.doesNotMatch(prompt.hookSpecificOutput?.additionalContext ?? '', /guardi/i)
    const depoisDoPrompt = JSON.parse(await readFile(arquivo, 'utf8'))
    assert.equal(depoisDoPrompt.hookEvent, 'UserPromptSubmit')
    assert.deepEqual(depoisDoPrompt.guardiao, gravado.guardiao, 'o readback do guardião segue na sessão')
    assert.equal(await readFile(global, 'utf8'), conteudoGlobal)
  } finally { await rm(raiz, { recursive: true, force: true }) }
})
// V23 (sessão mista): identidadeDesde marca o início da sequência contínua da mesma identidade (versão,
// integridade, raiz e payload) na sessão. O SessionStart da retomada (com o guardião) não a reinicia se a
// identidade for a mesma; troca de versão ou de raiz reinicia. Relógio injetado, sem sleep.
test('V23 · identidadeDesde: a mesma identidade mantém o início; troca de versão ou de raiz reinicia, inclusive no SessionStart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omni-loaded-session-desde-'))
  const raiz = join(home, 'plugin')
  const sessao = { session_id: 'owner-session-desde' }
  const versao = (v, fp) => async () => ({ releaseVersion: v, fingerprint: fp.repeat(64), status: 'verified' })
  const hora = (minuto) => () => new Date(Date.UTC(2026, 11, 26, 10, minuto))
  const iso = (minuto) => hora(minuto)().toISOString()
  try {
    const um = await observarRuntimeCarregado({ ...sessao, hook_event_name: 'SessionStart' }, home, raiz, { verify: versao('1.0.0', 'a'), agora: hora(1) })
    const arquivo = join(home, 'runtime', 'loaded-sessions', `${um.sessionKey}.json`)
    const desde = async () => JSON.parse(await readFile(arquivo, 'utf8')).identidadeDesde
    assert.equal(await desde(), iso(1), 'a primeira observação abre a sequência')
    await observarRuntimeCarregado({ ...sessao, hook_event_name: 'UserPromptSubmit' }, home, raiz, { verify: versao('1.0.0', 'a'), agora: hora(2) })
    assert.equal(await desde(), iso(1), 'mesma identidade: o início fica')
    const guardiao = async () => ({ estado: 'igual' })
    await observarRuntimeCarregado({ ...sessao, hook_event_name: 'SessionStart' }, home, raiz, { verify: versao('1.0.0', 'a'), agora: hora(3), guardiao })
    assert.equal(await desde(), iso(1), 'o SessionStart da retomada, na mesma identidade, não reinicia')
    await observarRuntimeCarregado({ ...sessao, hook_event_name: 'SessionStart' }, home, raiz, { verify: versao('1.1.0', 'b'), agora: hora(4), guardiao })
    assert.equal(await desde(), iso(4), 'retomada já na versão nova: a sequência recomeça')
    await observarRuntimeCarregado({ ...sessao, hook_event_name: 'UserPromptSubmit' }, home, raiz, { verify: versao('1.1.0', 'b'), agora: hora(5) })
    assert.equal(await desde(), iso(4))
    await observarRuntimeCarregado({ ...sessao, hook_event_name: 'UserPromptSubmit' }, home, join(home, 'outra-raiz'), { verify: versao('1.1.0', 'b'), agora: hora(6) })
    assert.equal(await desde(), iso(6), 'mesma versão em outra raiz é outra identidade')
  } finally { await rm(home, { recursive: true, force: true }) }
})
