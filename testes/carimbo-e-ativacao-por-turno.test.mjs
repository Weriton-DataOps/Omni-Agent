// C2 e C30 da revisão top-down 5.0 (camada 0), trazidos para testes/ e adaptados ao main integrado.
//
// C2 · <omni-runtime-carregado> saía em todo SessionStart e todo UserPromptSubmit: sem portão de ativação,
//      repetido sem mudança e fora do orçamento (SessionStart(compact) somava 9.399 + 737 = 10.136 para
//      9.900). O certo: só em sessão ativada; uma vez enquanto versão, integridade e raiz não mudarem; de
//      novo na mudança real; nunca no SessionStart (o compositor já usa o orçamento ali); o readback da
//      sessão (runtime/loaded-sessions/<sha>.json) e o handshake da release continuam gravados.
// C30 · a ativação do Omni (~8.865 caracteres) saía três vezes no mesmo turno quando chegavam
//      UserPromptSubmit, UserPromptExpansion e PreToolUse(Skill) do mesmo prompt. O certo: uma vez por
//      prompt (o `prompt_id` que o host manda em todo evento), em qualquer ordem, sem perder o caminho em
//      que só o PreToolUse(Skill) chega (skill chamada pelo modelo, sem prompt do dono).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { DEFAULT_INLINE_CONTEXT_BUDGET } from '../dist/core/context/context-block.js'
import { listarRegistrosTurno } from '../runtime/casa/loja-registro-turno.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { tratarHookReleaseLoaded } from '../runtime/hook-release-loaded.mjs'
import { registrarRecibo } from '../runtime/recibos-evolucao.mjs'
import { transcritoDaSessao } from './fixtures/transcrito-subagente.mjs'

const sha = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const CARIMBO = /<omni-runtime-carregado>/u
const ATIVACAO = /O Omni acaba de ser ativado nesta sessão\./u

// Casa temporária com todas as raízes que os hooks resolvem: nada encosta na casa real.
async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-c2c30-'))
  const pastas = { OMNI_HOME: 'casa', CLAUDE_PLUGIN_DATA: 'plugin-data', OMNI_INSTALACAO: 'instalacao', APPDATA: 'appdata', LOCALAPPDATA: 'localappdata', USERPROFILE: 'home', HOME: 'home', OMNI_CHECKOUT: 'checkout' }
  const env = { ...process.env }
  for (const k of ['OMNI_CASA_BANCO', 'OMNI_CASA_SEM_SQLITE', 'OMNI_API', 'OMNI_API_TOKEN', 'OMNI_ACTIONS', 'OMNI_FRONTEIRA_WHATSAPP', 'OVERCORE_URL', 'OVERCORE_LOCAL_TOKEN']) delete env[k]
  for (const [k, d] of Object.entries(pastas)) { env[k] = join(raiz, d); await mkdir(env[k], { recursive: true }) }
  const cwd = join(raiz, 'proj-a'); await mkdir(cwd, { recursive: true })
  const anteriores = Object.fromEntries(Object.keys(pastas).map((k) => [k, process.env[k]]))
  Object.assign(process.env, Object.fromEntries(Object.keys(pastas).map((k) => [k, env[k]])))
  try {
    return await executar({ raiz, env, casa: env.OMNI_HOME, cwd })
  } finally {
    for (const [k, v] of Object.entries(anteriores)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

const base = (ctx, sid, promptId) => ({ session_id: sid, cwd: ctx.cwd, transcript_path: transcritoDaSessao(ctx.raiz, sid), permission_mode: 'default', ...(promptId ? { prompt_id: promptId } : {}) })
const ups = (ctx, sid, prompt, promptId) => ({ ...base(ctx, sid, promptId), hook_event_name: 'UserPromptSubmit', prompt })
const expansao = (ctx, sid, promptId) => ({ ...base(ctx, sid, promptId), hook_event_name: 'UserPromptExpansion', expansion_type: 'slash_command', command_name: 'omni:omni', command_args: '', prompt: '/omni:omni' })
const skill = (ctx, sid, promptId, n = 1) => ({ ...base(ctx, sid, promptId), hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_use_id: `skill-${n}`, tool_input: { skill: 'omni:omni' } })
const ativar = (ctx, sid) => tratarHook(ups(ctx, sid, '/omni:omni'), ctx.env)

// ------------------------------------------------------------------------------------------------ C2

const releaseUps = (ctx, sid, prompt, deps) => tratarHookReleaseLoaded(ups(ctx, sid, prompt), ctx.env, deps)
const releaseInicio = (ctx, sid, deps, source = 'startup') => tratarHookReleaseLoaded({ ...base(ctx, sid), hook_event_name: 'SessionStart', source }, ctx.env, deps)

for (const [rotulo, prompt] of [['simples', 'liste os arquivos desta pasta'], ['profundo', 'analise o risco do campo do formulario de cadastro e compare as opcoes']]) {
  test(`C2 · sessão desativada, prompt ${rotulo}: o UserPromptSubmit não recebe o carimbo do runtime`, async () => {
    await comCasa(async (ctx) => {
      const sid = `sessao-c2-desativada-${rotulo}`
      await releaseInicio(ctx, sid)
      const texto = contextoDe(await releaseUps(ctx, sid, prompt))
      assert.doesNotMatch(texto, CARIMBO, `C2: sessão sem /omni:omni recebeu ${texto.length} caracteres de carimbo no prompt ${rotulo}`)
    })
  })

  test(`C2 · sessão ativada, prompt ${rotulo}: versão, integridade e raiz sem mudança não repetem o carimbo`, async () => {
    await comCasa(async (ctx) => {
      const sid = `sessao-c2-repete-${rotulo}`
      await releaseInicio(ctx, sid)
      await ativar(ctx, sid)
      await releaseUps(ctx, sid, '/omni:omni')
      const primeiro = contextoDe(await releaseUps(ctx, sid, prompt))
      const segundo = contextoDe(await releaseUps(ctx, sid, prompt))
      const vezes = [primeiro, segundo].filter((t) => CARIMBO.test(t)).length
      assert.equal(vezes, 0, `C2: o carimbo saiu em ${vezes} de 2 prompts ${rotulo} sem mudança de versão, integridade ou raiz (${primeiro.length} caracteres cada)`)
    })
  })
}

test('C2 · sessão ativada: o prompt da ativação traz o carimbo uma vez (o carimbo não some)', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c2-primeiro'
    await releaseInicio(ctx, sid)
    // Na ordem do hooks.json o hook-release-loaded roda antes do hook-contexto: no prompt da ativação a
    // sessão ainda não tem o marcador, e o comando digitado é que conta como ativação.
    const naAtivacao = contextoDe(await releaseUps(ctx, sid, '/omni:omni'))
    await ativar(ctx, sid)
    const depois = contextoDe(await releaseUps(ctx, sid, 'liste os arquivos desta pasta'))
    assert.match(naAtivacao, CARIMBO, 'o primeiro evento da sessão ativada precisa trazer o carimbo')
    assert.doesNotMatch(depois, CARIMBO)
  })
})

test('C2 · mudança real de versão: o carimbo é emitido de novo, com a versão nova', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c2-versao'
    await releaseInicio(ctx, sid)
    await ativar(ctx, sid)
    await releaseUps(ctx, sid, '/omni:omni')
    const nova = { observationDeps: { verify: async () => ({ releaseVersion: '9.9.9', status: 'verified', fingerprint: 'b'.repeat(64) }) } }
    const texto = contextoDe(await releaseUps(ctx, sid, 'liste os arquivos desta pasta', nova))
    assert.match(texto, CARIMBO, 'mudança real de versão precisa reemitir o carimbo')
    assert.match(texto, /versão 9\.9\.9/u)
  })
})

test('C2 · mudança real de raiz ou de integridade: o carimbo é emitido de novo', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c2-raiz-integridade'
    const verificada = { observationDeps: { verify: async () => ({ releaseVersion: '1.0.0', status: 'verified', fingerprint: 'a'.repeat(64) }) } }
    await releaseInicio(ctx, sid, verificada)
    await ativar(ctx, sid)
    assert.match(contextoDe(await releaseUps(ctx, sid, '/omni:omni', verificada)), CARIMBO)
    assert.doesNotMatch(contextoDe(await releaseUps(ctx, sid, 'oi', verificada)), CARIMBO)
    const outraRaiz = { ...verificada, pluginRoot: join(ctx.raiz, 'outra-raiz') }
    assert.match(contextoDe(await releaseUps(ctx, sid, 'oi', outraRaiz)), CARIMBO, 'outra raiz executada reemite')
    assert.doesNotMatch(contextoDe(await releaseUps(ctx, sid, 'oi', outraRaiz)), CARIMBO)
    const derivada = { pluginRoot: outraRaiz.pluginRoot, observationDeps: { verify: async () => ({ releaseVersion: '1.0.0', status: 'drifted', fingerprint: 'a'.repeat(64) }) } }
    const texto = contextoDe(await releaseUps(ctx, sid, 'oi', derivada))
    assert.match(texto, CARIMBO, 'integridade verified → drifted reemite')
    assert.match(texto, /integridade drifted/u)
  })
})

test('C2 · o readback da sessão e a auditoria da release continuam gravados', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c2-readback'
    const inicio = await releaseInicio(ctx, sid)
    assert.equal(typeof inicio.handshake, 'string', 'o SessionStart continua devolvendo o resultado do handshake da release')
    await ativar(ctx, sid)
    await releaseUps(ctx, sid, 'liste os arquivos desta pasta')
    const caminho = join(ctx.casa, 'runtime', 'loaded-sessions', `${sha(sid)}.json`)
    const readback = JSON.parse(await readFile(caminho, 'utf8'))
    assert.equal(readback.source, 'executed-hook')
    assert.equal(readback.hookEvent, 'UserPromptSubmit', 'o prompt continua atualizando o readback da sessão')
    assert.ok(readback.version && readback.integrity && readback.observedAt, 'versão, integridade e instante continuam no readback')
    assert.ok(readback.guardiao && typeof readback.guardiao === 'object', 'o campo do guardião gravado no SessionStart é preservado')
  })
})

test('C2 · sessão desativada: o readback continua gravado mesmo sem carimbo', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c2-readback-desativada'
    await releaseInicio(ctx, sid)
    const saida = await releaseUps(ctx, sid, 'liste os arquivos desta pasta')
    assert.equal(saida.loadedPlugin?.sessionKey, sha(sid), 'a observação segura roda e sai em loadedPlugin')
    const readback = JSON.parse(await readFile(join(ctx.casa, 'runtime', 'loaded-sessions', `${sha(sid)}.json`), 'utf8'))
    assert.equal(readback.hookEvent, 'UserPromptSubmit')
  })
})

test('C2 · orçamento: a emissão de todos os hooks do mesmo evento cabe em 9.900 caracteres', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c2-orcamento'
    await ativar(ctx, sid)
    const compactar = { ...base(ctx, sid), hook_event_name: 'SessionStart', source: 'compact' }
    // Mede o SessionStart(compact) sem radar e semeia um recibo que faz o radar caber no limite do próprio
    // compositor (9.400): é o maior texto que o hook-contexto entrega neste evento.
    const semRadar = contextoDe(await tratarHook(compactar, ctx.env)).length
    const cabecalho = 'O Omni evoluiu sozinho desde a última vez (1 mudança); cada uma é reversível:'.length
    const resto = 9_400 - semRadar - 2 - cabecalho - 1 - '- [personality]  — vete com "tira receipt-00000000-0000-0000-0000-000000000000"'.length
    assert.ok(resto > 20, `semente: sem espaço para o radar (${semRadar} caracteres sem ele)`)
    await registrarRecibo(ctx.casa, { kind: 'personality', summary: `ajuste sintetico de voz ${'x'.repeat(Math.min(560, resto - 25))}`, reason: 'semente da camada 0', revert: { strategy: 'personality-supersede', ref: 'ref-sintetica' } })
    const contexto = contextoDe(await tratarHook(compactar, ctx.env))
    const carimbo = contextoDe(await tratarHookReleaseLoaded(compactar, ctx.env))
    const total = contexto.length + carimbo.length
    assert.ok(contexto.length <= DEFAULT_INLINE_CONTEXT_BUDGET, 'controle: o compositor sozinho respeita o orçamento')
    assert.ok(total <= DEFAULT_INLINE_CONTEXT_BUDGET, `C2: SessionStart(compact) somou ${total} caracteres (${contexto.length} do hook-contexto + ${carimbo.length} do hook-release-loaded) para um orçamento de ${DEFAULT_INLINE_CONTEXT_BUDGET}`)
  })
})

test('C2 · depois da compactação o carimbo volta no primeiro prompt, não no SessionStart(compact)', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c2-pos-compactacao'
    await releaseInicio(ctx, sid)
    await ativar(ctx, sid)
    await releaseUps(ctx, sid, '/omni:omni')
    const compactado = contextoDe(await releaseInicio(ctx, sid, undefined, 'compact'))
    const proximo = contextoDe(await releaseUps(ctx, sid, 'liste os arquivos desta pasta'))
    const seguinte = contextoDe(await releaseUps(ctx, sid, 'liste os arquivos desta pasta'))
    assert.doesNotMatch(compactado, CARIMBO, `C2: SessionStart(compact) trouxe ${compactado.length} caracteres de carimbo`)
    assert.match(proximo, CARIMBO, 'a compactação apaga o carimbo do contexto: o primeiro prompt depois dela o traz de volta')
    assert.doesNotMatch(seguinte, CARIMBO)
  })
})

// ------------------------------------------------------------------------------------------------ C30

async function emissoes(ctx, eventos) {
  const textos = []
  for (const evento of eventos) textos.push(contextoDe(await tratarHook(evento, ctx.env)))
  return textos
}
const comAtivacao = (textos) => textos.filter((t) => ATIVACAO.test(t)).length

test('C30 · ativação digitada: UserPromptSubmit, UserPromptExpansion e PreToolUse(Skill) do mesmo prompt emitem a ativação uma vez', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c30-atx'
    const textos = await emissoes(ctx, [ups(ctx, sid, '/omni:omni', 'p-1'), expansao(ctx, sid, 'p-1'), skill(ctx, sid, 'p-1')])
    assert.equal(ATIVACAO.test(textos[0]), true, 'o UserPromptSubmit da ativação continua emitindo')
    assert.equal(comAtivacao(textos), 1, `C30: ativação emitida em ${comAtivacao(textos)} de 3 eventos do mesmo prompt (${textos.map((t) => t.length).join(' + ')} caracteres)`)
    const registros = listarRegistrosTurno(ctx.casa, ctx.env, { sessao: sid })
    assert.equal(registros.length, 1, 'um registro por turno para a ativação do prompt')
    assert.equal(registros[0].contexto.hash, sha(textos[0]), 'o registro é do contexto entregue')
  })
})

test('C30 · ordem invertida: a expansão antes do UserPromptSubmit do mesmo prompt emite a ativação uma vez', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c30-ordem'
    const textos = await emissoes(ctx, [expansao(ctx, sid, 'p-1'), ups(ctx, sid, '/omni:omni', 'p-1'), skill(ctx, sid, 'p-1')])
    assert.equal(ATIVACAO.test(textos[0]), true, 'o primeiro evento do prompt emite')
    assert.equal(comAtivacao(textos), 1, `C30: ativação emitida em ${comAtivacao(textos)} de 3 eventos do mesmo prompt`)
  })
})

test('C30 · skill chamada pelo modelo duas vezes no mesmo prompt: a ativação sai só na primeira', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c30-skill-dupla'
    const textos = await emissoes(ctx, [skill(ctx, sid, 'p-1', 1), skill(ctx, sid, 'p-1', 2)])
    assert.equal(ATIVACAO.test(textos[0]), true)
    assert.equal(comAtivacao(textos), 1, `C30: ativação emitida em ${comAtivacao(textos)} de 2 chamadas da Skill no mesmo prompt`)
  })
})

test('C30 · só o PreToolUse(Skill) chega (skill chamada pelo modelo, sem prompt do dono): a ativação sai, também num prompt novo', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c30-so-skill'
    const [primeira] = await emissoes(ctx, [skill(ctx, sid, 'p-1')])
    assert.match(primeira, ATIVACAO, 'sessão desativada: a Skill chamada pelo modelo ativa e emite')
    // Prompt seguinte do dono, sem /omni:omni; no meio dele o modelo chama a Skill de novo.
    const [turno, novaSkill] = await emissoes(ctx, [ups(ctx, sid, 'continue a análise', 'p-2'), skill(ctx, sid, 'p-2')])
    assert.doesNotMatch(turno, ATIVACAO)
    assert.match(novaSkill, ATIVACAO, 'o PreToolUse(Skill) de outro prompt não pode ser engolido pela deduplicação')
  })
})

test('C30 · /omni:omni digitado de novo num prompt novo reemite a ativação', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c30-reativa'
    const textos = await emissoes(ctx, [ups(ctx, sid, '/omni:omni', 'p-1'), ups(ctx, sid, '/omni:omni', 'p-2')])
    assert.equal(comAtivacao(textos), 2)
  })
})

test('C30 · host sem prompt_id: a ativação continua saindo em cada evento (sem deduplicar no escuro)', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c30-sem-prompt-id'
    const textos = await emissoes(ctx, [ups(ctx, sid, '/omni:omni'), expansao(ctx, sid), skill(ctx, sid)])
    assert.equal(comAtivacao(textos), 3, 'sem identificador do prompt não há como saber o turno: nada é suprimido')
  })
})

test('C30 · escopo da sessão: outra sessão com o mesmo prompt_id não suprime a ativação desta', async () => {
  await comCasa(async (ctx) => {
    const promptId = 'prompt-repetido-entre-sessoes'
    const textosA = await emissoes(ctx, [ups(ctx, 'sessao-c30-escopo-a', '/omni:omni', promptId)])
    assert.equal(comAtivacao(textosA), 1, 'a primeira sessão recebe a ativação')
    const textosB = await emissoes(ctx, [skill(ctx, 'sessao-c30-escopo-b', promptId)])
    assert.equal(comAtivacao(textosB), 1, 'o registro de outra sessão não prova que esta já recebeu a ativação')
  })
})

test('C30 · escopo da sessão: dentro da mesma sessão o prompt_id repetido continua deduplicando', async () => {
  await comCasa(async (ctx) => {
    const sid = 'sessao-c30-escopo-mesma'
    const promptId = 'prompt-da-mesma-sessao'
    const textos = await emissoes(ctx, [ups(ctx, sid, '/omni:omni', promptId), skill(ctx, sid, promptId)])
    assert.equal(comAtivacao(textos), 1, 'o escopo por sessão não desliga a deduplicação do próprio prompt')
  })
})

test('C30 · mesmo tipo e mesmo prompt_id em duas sessões: cada sessão grava o próprio registro e recebe a ativação uma vez', async () => {
  await comCasa(async (ctx) => {
    const promptId = 'prompt-igual-mesmo-tipo'
    const [sidA, sidB] = ['sessao-c30-chave-a', 'sessao-c30-chave-b']
    const textosA = await emissoes(ctx, [ups(ctx, sidA, '/omni:omni', promptId)])
    const textosB = await emissoes(ctx, [ups(ctx, sidB, '/omni:omni', promptId), skill(ctx, sidB, promptId)])
    assert.equal(comAtivacao(textosA), 1, 'a sessão A recebe a ativação uma vez')
    assert.equal(comAtivacao(textosB), 1, 'a sessão B recebe a ativação uma vez: o registro dela não pode colidir com o da A')
    const ativacaoDe = (sid) => listarRegistrosTurno(ctx.casa, ctx.env, { sessao: sid }).filter((r) => /activation/u.test(r.eventoId))
    assert.equal(ativacaoDe(sidA).length, 1, 'um registro de ativação na sessão A')
    assert.equal(ativacaoDe(sidB).length, 1, 'um registro de ativação na sessão B, sem recusa do UNIQUE')
  })
})
