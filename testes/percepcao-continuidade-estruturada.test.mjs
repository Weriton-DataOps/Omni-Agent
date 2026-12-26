// EN5.3 · C4 da continuidade estruturada (AC30; C4 do 03). Checkpoints e backlog moram na casa
// (runs/structured-context.json) e voltavam ao turno pela sobreposição de palavras e pela recência de
// TODOS os projetos: um checkpoint de Beta entrava no turno de Alfa e ainda forçava a rota deep.
// Regra provada aqui, pelo hook (UserPromptSubmit até o texto composto), em casa temporária:
// - na origem, o checkpoint e a descoberta guardam o projeto do registro (ID estável) e, quando vier, a
//   digital da sessão; nada de escopo inferido por palavra;
// - elegível = da própria sessão ou do projeto do turno resolvido pelo registro; a sobreposição só ordena
//   DENTRO do elegível; o backlog idem;
// - legado sem vínculo não entra no turno de ninguém (nem sem projeto resolvido): continua listado em
//   `checkpoints`/`backlog`, nunca injetado por recência;
// - turno sem projeto resolvido: só a própria sessão; comparação entre projetos: só o projeto do turno
//   (a porta de percepção resolve um projeto por turno; o par rotulado fica para o EN de roteamento).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { tratarHook } from '../runtime/hook-contexto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { lerPersistenciaContexto, registrarCheckpoint, registrarDescoberta } from '../runtime/persistencia-contexto.mjs'

const CLI = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url))

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const rotaDe = (saida) => saida?.hookSpecificOutput?.omniMetadata?.memory?.route ?? null

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en53c-'))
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

async function registrarDoisProjetos(casa, raiz) {
  const maquina = maquinaDoContrato()
  const dirs = { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta'), gama: join(raiz, 'gama') }
  await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina, caminho: dirs.alfa }] })
  await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina, caminho: dirs.beta }] })
  return dirs
}

const tarefa = (objetivo) => ({
  objective: objetivo,
  scope: ['trabalho do projeto'],
  nonGoals: ['interface nova'],
  requirements: ['preservar o contrato'],
  successCriteria: ['teste verde'],
  definitionOfDone: ['prova lida'],
  knownConstraints: ['sem conversa bruta']
})

async function checkpoint(casa, { objetivo, resumo, pendencia, at, vinculo }) {
  const registrado = await registrarCheckpoint(casa, {
    runId: `run-${objetivo}`,
    task: tarefa(objetivo),
    state: { summary: resumo, decisions: ['seguir o plano combinado'], openTasks: [pendencia], eventRefs: [], artifactRefs: [], memoryRefs: [] }
  }, { at, ...(vinculo ? { vinculo } : {}) })
  return registrado.checkpoint
}

async function ativar(env, session_id, cwd) {
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd }, env)
}

async function perguntar(env, session_id, cwd, prompt) {
  return tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, { contextOnly: true })
}

const ALFA = { projectId: 'projeto-alfa' }
const BETA = { projectId: 'projeto-beta' }

test('C4 estruturado (a): pergunta simples em Alfa não traz checkpoint nem backlog de Beta e não vira deep por ele', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, {
      objetivo: 'migrar o faturamento MARCA-PROJETO-B para o servidor novo',
      resumo: 'faturamento do servidor antigo exportado',
      pendencia: 'virar o DNS do servidor do faturamento',
      at: '2026-12-20T10:00:00.000Z',
      vinculo: BETA
    })
    // Alfa tem a própria retomada: com ela a rota é deep e o backlog aparece (o backlog só sai na deep).
    await checkpoint(casa, {
      objetivo: 'fechar o relatório MARCA-PROJETO-A',
      resumo: 'relatório em revisão',
      pendencia: 'revisar o relatório',
      at: '2026-12-18T10:00:00.000Z',
      vinculo: ALFA
    })
    await registrarDescoberta(casa, { title: 'cache do faturamento MARCA-BACKLOG-B', reason: 'fora do escopo atual', source: 'conversa' }, { at: '2026-12-21T10:00:00.000Z', vinculo: BETA })
    await registrarDescoberta(casa, { title: 'índice do relatório MARCA-BACKLOG-A', reason: 'fora do escopo atual', source: 'conversa' }, { at: '2026-12-19T10:00:00.000Z', vinculo: ALFA })
    await ativar(env, 'sessao-alfa', dirs.alfa)

    const simples = await perguntar(env, 'sessao-alfa', dirs.alfa, 'qual servidor do faturamento usamos?')
    assert.doesNotMatch(contextoDe(simples), /MARCA-PROJETO-B/, 'C4: checkpoint de Beta entrou no turno de Alfa pela sobreposição de palavras')
    assert.equal(rotaDe(simples), 'fast', 'C4: checkpoint de Beta forçou a rota deep no turno de Alfa')

    const backlog = await perguntar(env, 'sessao-alfa', dirs.alfa, 'o que ficou no backlog?')
    const texto = contextoDe(backlog)
    assert.doesNotMatch(texto, /MARCA-BACKLOG-B/, 'C4: descoberta de Beta entrou no backlog do turno de Alfa')
    assert.doesNotMatch(texto, /MARCA-PROJETO-B/, 'C4: checkpoint de Beta entrou no turno de Alfa pela retomada')
    assert.match(texto, /MARCA-PROJETO-A/, 'a retomada do próprio projeto é continuidade legítima')
    assert.match(texto, /MARCA-BACKLOG-A/, 'a descoberta do próprio projeto é backlog legítimo do turno')
  })
})

test('C4 estruturado (b): dois checkpoints em Alfa: a sobreposição e a recência escolhem DENTRO de Alfa, nunca o de Beta', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, {
      objetivo: 'fechar o relatório da diretoria MARCA-A-RELATORIO',
      resumo: 'relatório da diretoria com gráficos revisados',
      pendencia: 'conferir os gráficos do relatório',
      at: '2026-12-18T10:00:00.000Z',
      vinculo: ALFA
    })
    await checkpoint(casa, {
      objetivo: 'ajustar a planilha de custos MARCA-A-RECENTE',
      resumo: 'planilha de custos com a coluna nova',
      pendencia: 'validar a coluna nova',
      at: '2026-12-19T10:00:00.000Z',
      vinculo: ALFA
    })
    await checkpoint(casa, {
      objetivo: 'refazer o relatório da diretoria com gráficos MARCA-PROJETO-B',
      resumo: 'relatório da diretoria com gráficos e tabelas revisados',
      pendencia: 'conferir os gráficos do relatório da diretoria',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: BETA
    })
    await ativar(env, 'sessao-alfa', dirs.alfa)

    const porAssunto = contextoDe(await perguntar(env, 'sessao-alfa', dirs.alfa, 'onde paramos nos gráficos e tabelas do relatório da diretoria?'))
    assert.doesNotMatch(porAssunto, /MARCA-PROJETO-B/, 'C4: a sobreposição maior tornou elegível o checkpoint de Beta')
    assert.match(porAssunto, /MARCA-A-RELATORIO/, 'a sobreposição precisa escolher o checkpoint certo dentro de Alfa')
    assert.doesNotMatch(porAssunto, /MARCA-A-RECENTE/, 'um checkpoint por turno: o de menor sobreposição não entra junto')

    const porRecencia = contextoDe(await perguntar(env, 'sessao-alfa', dirs.alfa, 'onde paramos?'))
    assert.doesNotMatch(porRecencia, /MARCA-PROJETO-B/, 'C4: a recência global trouxe o checkpoint de Beta')
    assert.match(porRecencia, /MARCA-A-RECENTE/, 'sem sobreposição, vale o mais recente DENTRO de Alfa')
  })
})

test('C4 estruturado (c): checkpoint legado sem vínculo não entra no turno de nenhum projeto, nem sem projeto resolvido, e segue listado', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    const legado = await checkpoint(casa, {
      objetivo: 'fechar o relatório da diretoria MARCA-LEGADO',
      resumo: 'relatório da diretoria quase pronto',
      pendencia: 'conferir o relatório da diretoria',
      at: '2026-12-23T10:00:00.000Z'
    })
    await registrarDescoberta(casa, { title: 'descoberta antiga MARCA-BACKLOG-LEGADO', reason: 'sem projeto conhecido', source: 'conversa' }, { at: '2026-12-23T11:00:00.000Z' })
    assert.equal(legado.projectId, undefined, 'o legado do teste precisa nascer sem vínculo')
    // Controle positivo: Alfa tem retomada e backlog próprios, então a rota é deep e o backlog é renderizado.
    await checkpoint(casa, { objetivo: 'organizar a planilha MARCA-PROJETO-A', resumo: 'planilha em revisão', pendencia: 'revisar a planilha', at: '2026-12-10T10:00:00.000Z', vinculo: ALFA })
    await registrarDescoberta(casa, { title: 'índice da planilha MARCA-BACKLOG-A', reason: 'fora do escopo atual', source: 'conversa' }, { at: '2026-12-10T11:00:00.000Z', vinculo: ALFA })
    await ativar(env, 'sessao-alfa', dirs.alfa)
    await ativar(env, 'sessao-gama', dirs.gama)

    const emAlfa = await perguntar(env, 'sessao-alfa', dirs.alfa, 'onde paramos no relatório da diretoria? o que ficou no backlog?')
    assert.doesNotMatch(contextoDe(emAlfa), /MARCA-LEGADO/, 'legado sem vínculo entrou no turno de Alfa')
    assert.doesNotMatch(contextoDe(emAlfa), /MARCA-BACKLOG-LEGADO/, 'descoberta legada sem vínculo entrou no turno de Alfa')
    assert.match(contextoDe(emAlfa), /MARCA-PROJETO-A/, 'controle: a retomada de Alfa entra')
    assert.match(contextoDe(emAlfa), /MARCA-BACKLOG-A/, 'controle: o backlog de Alfa é renderizado neste turno')

    const semProjeto = await perguntar(env, 'sessao-gama', dirs.gama, 'onde paramos no relatório da diretoria?')
    assert.doesNotMatch(contextoDe(semProjeto), /MARCA-LEGADO/, 'legado sem vínculo entrou no turno sem projeto resolvido')
    assert.equal(rotaDe(semProjeto), 'fast', 'legado sem vínculo forçou a rota deep')

    const loja = await lerPersistenciaContexto(casa)
    assert.ok(loja.checkpoints.some((item) => item.id === legado.id), 'o legado some do turno, não da casa')
  })
})

test('C4 estruturado (d): retomada ambígua sem projeto resolvido não pega Alfa nem Beta pela recência; só a própria sessão', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, { objetivo: 'fechar o relatório MARCA-PROJETO-A', resumo: 'relatório em revisão', pendencia: 'revisar o relatório', at: '2026-12-20T10:00:00.000Z', vinculo: ALFA })
    await checkpoint(casa, { objetivo: 'migrar o faturamento MARCA-PROJETO-B', resumo: 'faturamento exportado', pendencia: 'virar o DNS', at: '2026-12-21T10:00:00.000Z', vinculo: BETA })
    await ativar(env, 'sessao-gama', dirs.gama)

    const ambigua = await perguntar(env, 'sessao-gama', dirs.gama, 'onde paramos?')
    assert.doesNotMatch(contextoDe(ambigua), /MARCA-PROJETO-A|MARCA-PROJETO-B/, 'retomada sem projeto resolvido pegou checkpoint de um projeto pela recência')
    assert.equal(rotaDe(ambigua), 'fast', 'retomada sem projeto resolvido virou deep por checkpoint alheio')

    await checkpoint(casa, { objetivo: 'organizar as notas MARCA-PROPRIA-SESSAO', resumo: 'notas em ordem', pendencia: 'arquivar as notas', at: '2026-12-19T10:00:00.000Z', vinculo: { sessionId: 'sessao-gama' } })
    const propria = contextoDe(await perguntar(env, 'sessao-gama', dirs.gama, 'onde paramos?'))
    assert.match(propria, /MARCA-PROPRIA-SESSAO/, 'o checkpoint da própria sessão é a continuidade do turno sem projeto')
    assert.doesNotMatch(propria, /MARCA-PROJETO-A|MARCA-PROJETO-B/)
  })
})

test('C4 estruturado (e): comparação pedida entre Alfa e Beta no turno de Alfa leva só Alfa; o par rotulado fica para o EN de roteamento', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, { objetivo: 'fechar o relatório de Alfa MARCA-PROJETO-A', resumo: 'relatório de Alfa em revisão', pendencia: 'revisar o relatório', at: '2026-12-20T10:00:00.000Z', vinculo: ALFA })
    await checkpoint(casa, { objetivo: 'fechar o faturamento de Beta MARCA-PROJETO-B', resumo: 'faturamento de Beta comparado com Alfa', pendencia: 'comparar o faturamento de Beta', at: '2026-12-21T10:00:00.000Z', vinculo: BETA })
    await ativar(env, 'sessao-alfa', dirs.alfa)

    const saida = await perguntar(env, 'sessao-alfa', dirs.alfa, 'compare o relatório de Alfa com o faturamento de Beta')
    const texto = contextoDe(saida)
    assert.doesNotMatch(texto, /MARCA-PROJETO-B/, 'a comparação pedida misturou o checkpoint de Beta sem rótulo no turno de Alfa')
    assert.match(texto, /MARCA-PROJETO-A/, 'o projeto do turno continua com a sua continuidade')
    assert.equal(rotaDe(saida), 'deep', 'a comparação é análise explícita: deep pelo pedido, não pelo checkpoint alheio')
  })
})

test('C4 estruturado na origem: a CLI vincula checkpoint e descoberta ao projeto do registro pelo cwd, e recusa projeto inexistente', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await mkdir(dirs.alfa, { recursive: true })
    await mkdir(dirs.gama, { recursive: true })
    const entrada = join(raiz, 'checkpoint.json')
    await writeFile(entrada, JSON.stringify({
      runId: 'run-cli-origem',
      task: tarefa('registrar pela CLI'),
      state: { summary: 'checkpoint pela CLI', decisions: [], openTasks: [], eventRefs: [], artifactRefs: [], memoryRefs: [] }
    }), 'utf8')
    const cli = (cwd, args) => spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8', windowsHide: true })

    const emAlfa = cli(dirs.alfa, ['checkpoint-registrar', '--arquivo', entrada, '--sessao', 'sessao-cli'])
    assert.equal(emAlfa.status, 0, emAlfa.stderr)
    const gravado = JSON.parse(emAlfa.stdout).persistence.checkpoint
    assert.equal(gravado.projectId, 'projeto-alfa', 'o checkpoint registrado no cwd de Alfa precisa guardar o ID do registro')
    assert.match(gravado.sessionFingerprint ?? '', /^[a-f0-9]{64}$/, 'a sessão entra só como digital')
    assert.doesNotMatch(JSON.stringify(gravado), /sessao-cli|[\\/]alfa/, 'nem o id cru da sessão nem o caminho viram identidade')

    const semProjeto = cli(dirs.gama, ['checkpoint-registrar', '--arquivo', entrada])
    assert.equal(semProjeto.status, 0, semProjeto.stderr)
    assert.equal(JSON.parse(semProjeto.stdout).persistence.checkpoint.projectId, undefined, 'cwd fora do registro não inventa projeto')

    const descoberta = cli(dirs.alfa, ['descoberta-registrar', '--titulo', 'pela CLI', '--motivo', 'fora do escopo', '--origem', 'conversa'])
    assert.equal(descoberta.status, 0, descoberta.stderr)
    assert.equal(JSON.parse(descoberta.stdout).persistence.discovery.projectId, 'projeto-alfa', 'a descoberta registrada no cwd de Alfa precisa guardar o ID do registro')

    const inexistente = cli(dirs.alfa, ['checkpoint-registrar', '--arquivo', entrada, '--projeto', 'projeto-inexistente'])
    assert.notEqual(inexistente.status, 0, 'projeto explícito fora do registro precisa ser recusado, não gravado sem vínculo')
    const recusa = JSON.parse(inexistente.stdout)
    assert.equal(recusa.ok, false)
    assert.match(recusa.error, /projeto-inexistente/)
    const loja = await lerPersistenciaContexto(casa)
    assert.equal(loja.checkpoints.length, 2, 'a recusa não pode gravar o checkpoint')
  })
})
