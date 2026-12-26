// EN5.3 · costuras da percepção no turno real (AC30; C4 do 03; P5, P7 do 02). Tudo em casa temporária.
// O registro de projetos, o escopo da continuidade e a recuperação por ID estável já existiam como
// módulos puros; aqui a prova é pelo hook, do UserPromptSubmit ao texto composto:
// - C4: com dois projetos registrados, o contexto do turno de Alfa não traz sessão, missão nem memória de Beta;
//   EN5.5 (K1): nem a missão viva de outra sessão de Alfa, que deixou de entrar sozinha;
// - projeto do turno desconhecido: só a própria sessão, nunca a recência global;
// - P7: a falha de um componente do hook vira linha em degradacoes.jsonl, com classe e código, sem conteúdo;
// - custo: o PostToolUse tranquilo não lê percepcao/projetos.json; o turno lê o registro uma vez só.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { pastaDoBanco } from '../runtime/casa/banco.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lembrarExplicitamente } from '../runtime/memoria.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { caminhoDoRegistroProjetos, registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const HOOK_CLI = fileURLToPath(new URL('../runtime/hook-contexto.mjs', import.meta.url))
const PRELOAD = pathToFileURL(fileURLToPath(new URL('./fixtures/contador-es-preload.mjs', import.meta.url))).href
const REGISTRO = /[\\/]percepcao[\\/]projetos\.json$/i

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en53b-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA, OMNI_CASA_BANCO: process.env.OMNI_CASA_BANCO }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  delete process.env.OMNI_CASA_BANCO
  try {
    return await executar({ raiz, env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

let contadorDeEventos = 0
function hookNoProcesso(input, env, raiz) {
  contadorDeEventos += 1
  const saidaEventos = join(raiz, `es-${contadorDeEventos}.json`)
  const r = spawnSync(process.execPath, ['--import', PRELOAD, HOOK_CLI], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...env, SONDA_SAIDA: saidaEventos },
    windowsHide: true
  })
  assert.equal(r.status, 0, r.stderr)
  const es = JSON.parse(readFileSync(saidaEventos, 'utf8'))
  return {
    stdout: r.stdout.trim(),
    saida: JSON.parse(r.stdout || '{}'),
    leituras: es.filter((e) => e.tipo === 'leitura' && !e.caminho.startsWith('file:'))
  }
}

async function registrarDoisProjetos(casa, raiz) {
  const maquina = maquinaDoContrato()
  const dirs = { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta'), gama: join(raiz, 'gama'), delta: join(raiz, 'delta') }
  await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina, caminho: dirs.alfa }] })
  await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina, caminho: dirs.beta }] })
  return dirs
}

async function turno(env, session_id, cwd, prompt, opcoes) {
  return tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
}

async function sessaoComPedido(env, session_id, cwd, prompt) {
  await turno(env, session_id, cwd, '/omni:omni')
  return turno(env, session_id, cwd, prompt)
}

test('C4 no turno real: com dois projetos registrados, o contexto de Alfa não traz sessão, missão nem memória de Beta', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    // A memória guarda o caminho de cada projeto (como o legado guardava); o registro casa pelo ID estável.
    await lembrarExplicitamente(casa, 'O relatório de Alfa usa o modelo azul marcadormemoriaalfa.', 'semantic', { type: 'project', id: dirs.alfa })
    await lembrarExplicitamente(casa, 'O relatório de Beta usa o modelo verde marcadormemoriabeta.', 'semantic', { type: 'project', id: dirs.beta })
    await sessaoComPedido(env, 'sessao-alfa-1', dirs.alfa, 'Precisamos fechar o relatório marcadoralfa da diretoria.')
    await sessaoComPedido(env, 'sessao-beta-1', dirs.beta, 'Precisamos migrar o faturamento marcadorbeta para o servidor novo.')

    // Ciclo local (sem missão no banco): Beta é a sessão viva mais recente de todas.
    await turno(env, 'sessao-alfa-2', dirs.alfa, '/omni:omni')
    const local = contextoDe(await turno(env, 'sessao-alfa-2', dirs.alfa, 'onde paramos no relatório?', { contextOnly: true }))
    assert.ok(local.length > 0, 'o turno de Alfa precisa entregar contexto')
    assert.doesNotMatch(local, /marcadorbeta|marcadormemoriabeta/, 'C4: o ciclo local levou continuidade de Beta ao turno de Alfa')
    // EN5.5 (K1): a sessão irmã de Alfa (mesmo projeto, outra sessão) deixou de entrar sozinha; antes era
    // continuidade legítima pelo projeto resolvido. Só a missão em foco (a da própria sessão) entra sozinha.
    assert.doesNotMatch(local, /Objetivo vivo: "[^"]*marcadoralfa/u, 'K1: a missão viva da sessão irmã de Alfa entrou sozinha no turno')
    assert.match(local, /marcadormemoriaalfa/, 'a memória de Alfa guardada pelo caminho casa pelo ID do registro')

    // Missões no omni.db: a de Beta é ativa e mais recente que a de Alfa.
    await sincronizarMissoesDuraveis(casa)
    const saida = await turno(env, 'sessao-alfa-2', dirs.alfa, 'onde paramos no relatório?')
    const texto = contextoDe(saida)
    assert.doesNotMatch(texto, /marcadorbeta|marcadormemoriabeta/, 'C4: missão ou memória de Beta entrou no turno de Alfa')
    assert.doesNotMatch(texto, /Objetivo vivo: "[^"]*marcadoralfa/u, 'K1: a missão da sessão irmã de Alfa entrou sozinha pelo projeto resolvido')
    assert.match(texto, /marcadormemoriaalfa/)
    assert.equal(saida.hookSpecificOutput.omniMetadata.degraded, false, 'o turno de Alfa não pode sair degradado')
  })
})

test('projeto do turno desconhecido: fica só a própria sessão, nunca a recência global', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await sessaoComPedido(env, 'sessao-gama', dirs.gama, 'Preparar o relatório marcadorgama da diretoria.')
    await sessaoComPedido(env, 'sessao-delta', dirs.delta, 'Revisar o contrato marcadordelta com o fornecedor.')
    await sessaoComPedido(env, 'sessao-beta', dirs.beta, 'Precisamos migrar o faturamento marcadorbeta para o servidor novo.')

    const local = contextoDe(await turno(env, 'sessao-gama', dirs.gama, 'onde paramos?', { contextOnly: true }))
    assert.doesNotMatch(local, /marcadordelta|marcadorbeta/, 'projeto desconhecido levou sessão alheia pela recência')
    assert.match(local, /marcadorgama/, 'a própria sessão é a continuidade do turno sem projeto')

    await sincronizarMissoesDuraveis(casa)
    const texto = contextoDe(await turno(env, 'sessao-gama', dirs.gama, 'onde paramos?'))
    assert.doesNotMatch(texto, /marcadordelta|marcadorbeta/, 'projeto desconhecido levou missão alheia pela recência')
    assert.match(texto, /marcadorgama/, 'a missão da própria sessão entra')
  })
})

test('P7: a falha de um componente do hook vira linha em degradacoes.jsonl, com classe e código, sem o conteúdo', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await turno(env, 'sessao-p7', dirs.alfa, '/omni:omni')
    // Registro fora do contrato: a mensagem do erro traz o caminho da casa; o log não pode trazer.
    const caminho = caminhoDoRegistroProjetos(casa)
    await writeFile(caminho, JSON.stringify({ schemaVersion: 1, contract: 'outro-contrato', projetos: [], pendentes: [] }), 'utf8')
    const saida = await turno(env, 'sessao-p7', dirs.alfa, 'Como funciona um buraco negro?')
    const texto = contextoDe(saida)
    assert.match(texto, /PERSONALIDADE CANÔNICA:/, 'a falha do registro derrubou o turno')
    assert.match(texto, /ESTADO DE CONTEXTO: DEGRADADO/, 'a falha do registro precisa degradar o turno')
    assert.equal(saida.hookSpecificOutput.omniMetadata.degraded, true)
    const arquivo = join(pastaDoBanco(casa, env), 'degradacoes.jsonl')
    assert.ok(existsSync(arquivo), 'nenhuma degradação anotada')
    const linhas = readFileSync(arquivo, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.operacao.startsWith('hook.'))
    assert.ok(linhas.length >= 1, 'a falha do componente do hook não foi anotada')
    const doRegistro = linhas.find((l) => l.operacao === 'hook.percepcao-projeto')
    assert.ok(doRegistro, `faltou a linha do componente: ${JSON.stringify(linhas)}`)
    assert.equal(doRegistro.codigo, 'OMNI_PROJETOS_FORA_DO_CONTRATO')
    for (const linha of linhas) {
      const bruto = JSON.stringify(linha)
      assert.doesNotMatch(bruto, /fora do contrato v1|projetos\.json|omni-en53b-/i, `conteúdo do erro no log: ${bruto}`)
      assert.match(linha.erro, /^[A-Za-z][A-Za-z0-9_-]*(?:\/[A-Z0-9_-]+)?$/, `o log leva só classe e código: ${bruto}`)
    }
  })
})

test('custo: o PostToolUse tranquilo não lê percepcao/projetos.json; o turno lê o registro uma vez, depois do portão', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    const session_id = 'sessao-en53b-custo'
    hookNoProcesso({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: dirs.alfa }, env, raiz)
    const comTurno = hookNoProcesso({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'onde paramos no relatório?', cwd: dirs.alfa }, env, raiz)
    assert.ok(contextoDe(comTurno.saida).length > 0)
    assert.equal(comTurno.leituras.filter((l) => REGISTRO.test(l.caminho)).length, 1, 'o turno lê o registro de projetos uma vez por processo')
    const vazio = hookNoProcesso({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '   ', cwd: dirs.alfa }, env, raiz)
    assert.equal(vazio.stdout, '{"suppressOutput":true}')
    assert.deepEqual(vazio.leituras.filter((l) => REGISTRO.test(l.caminho)), [], 'o prompt vazio leu o registro antes do portão')
    for (let n = 1; n <= 2; n += 1) {
      const medida = hookNoProcesso({ hook_event_name: 'PostToolUse', session_id, tool_use_id: `en53b-t${n}`, tool_name: 'Read', tool_input: { file_path: join(raiz, 'x.txt') }, tool_response: 'ok', cwd: dirs.alfa }, env, raiz)
      assert.equal(medida.stdout, '{"suppressOutput":true}')
      assert.deepEqual(medida.leituras.filter((l) => REGISTRO.test(l.caminho)), [], 'o PostToolUse tranquilo leu o registro de projetos')
    }
  })
})
