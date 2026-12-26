// EN5.3 · C4, caso (a) da revisão da Trama: a sessão que muda o cwd do projeto Alfa para o projeto Beta.
// Antes, um checkpoint explícito de Alfa gravado pela própria sessão (e a sessão viva e a missão dela)
// entrava no turno de Beta só porque a digital da sessão batia. Regra provada aqui, pelo hook
// (UserPromptSubmit até o texto composto), em casa temporária:
// - projeto do turno conhecido e item com projeto conhecido diferente: fora, mesmo sendo da própria sessão;
// - item da própria sessão sem projeto e turno sem projeto conhecido: a sessão decide, como antes;
// - citar o nome ou o apelido de Alfa no pedido NÃO traz Alfa: nada é derivado do texto livre (detectar
//   intenção de comparar é roteamento, EN5.5);
// - comparação solicitada só pelo canal explícito: montarContexto com options.projetosSolicitados (IDs do
//   registro); ID fora do registro, vazio ou lista malformada é ignorado, sem erro.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { lerCicloOperacional, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { montarContexto } from '../runtime/contexto.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { lerRegistroProjetos, registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { registrarCheckpoint } from '../runtime/persistencia-contexto.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const digitalDe = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const rotaDe = (saida) => saida?.hookSpecificOutput?.omniMetadata?.memory?.route ?? null

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en53c-foco-'))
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

// Alfa e Beta com cwd distintos; gama fica fora do registro (turno sem projeto conhecido).
async function registrarDoisProjetos(casa, raiz) {
  const maquina = maquinaDoContrato()
  const dirs = { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta'), gama: join(raiz, 'gama') }
  await registrarProjeto(casa, { nome: 'Alfa', nomes: ['Painel Azul'], caminhos: [{ maquina, caminho: dirs.alfa }] })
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
  }, { at, vinculo })
  return registrado.checkpoint
}

async function turno(env, session_id, cwd, prompt, opcoes) {
  return tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
}

const ativar = (env, session_id, cwd) => turno(env, session_id, cwd, '/omni:omni')
const perguntar = (env, session_id, cwd, prompt) => turno(env, session_id, cwd, prompt, { contextOnly: true })

function conferirTurnoComposto(saida, rotulo) {
  assert.match(contextoDe(saida), /PERSONALIDADE CANÔNICA:/, `${rotulo}: o turno precisa entregar contexto composto (ausência não pode ser vazia)`)
}

test('caso (a): checkpoint de Alfa gravado pela própria sessão não entra no turno de Beta; sem projeto conhecido, a sessão decide como antes', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, {
      objetivo: 'fechar o relatório MARCA-CKPT-ALFA',
      resumo: 'relatório em revisão',
      pendencia: 'revisar o relatório',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-muda' }
    })
    await ativar(env, 'sessao-muda', dirs.alfa)

    const emAlfa = await perguntar(env, 'sessao-muda', dirs.alfa, 'onde paramos?')
    assert.match(contextoDe(emAlfa), /MARCA-CKPT-ALFA/, 'controle: no cwd de Alfa o checkpoint da própria sessão entra')

    const emBeta = await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos?')
    conferirTurnoComposto(emBeta, 'turno de Beta')
    assert.doesNotMatch(contextoDe(emBeta), /MARCA-CKPT-ALFA/, 'caso (a): checkpoint de Alfa entrou no turno de Beta só porque a sessão é a mesma')
    assert.equal(rotaDe(emBeta), 'fast', 'caso (a): checkpoint de Alfa forçou a rota deep no turno de Beta')

    const semProjeto = await perguntar(env, 'sessao-muda', dirs.gama, 'onde paramos?')
    assert.match(contextoDe(semProjeto), /MARCA-CKPT-ALFA/, 'turno sem projeto conhecido: a própria sessão decide, como antes')
  })
})

test('caso (a): sessão viva e missão da sessão, de Alfa, não entram no turno de Beta (ciclo local e omni.db); sem projeto conhecido, entram', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-muda', dirs.alfa)
    await turno(env, 'sessao-muda', dirs.alfa, 'Precisamos fechar o relatório marcadormissaoalfa da diretoria.')

    // Ciclo local (sem missão no banco): a sessão guardou o projeto Alfa, o primeiro resolvido.
    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.alfa, 'onde paramos?')), /marcadormissaoalfa/, 'controle: no cwd de Alfa a sessão viva entra')
    const localBeta = await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos?')
    conferirTurnoComposto(localBeta, 'turno de Beta, ciclo local')
    assert.doesNotMatch(contextoDe(localBeta), /marcadormissaoalfa/, 'caso (a): a sessão viva de Alfa entrou no turno de Beta pelo ciclo local')
    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.gama, 'onde paramos?')), /marcadormissaoalfa/, 'turno sem projeto conhecido: a sessão viva da própria sessão entra, como antes')
    assert.doesNotMatch(contextoDe(await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos no Alfa?')), /marcadormissaoalfa/, 'citar Alfa no texto do turno de Beta trouxe a sessão viva de Alfa: o texto livre não é canal de comparação')

    // Missão no omni.db: pertence à sessão (payload.sessionId), herda Alfa.
    await sincronizarMissoesDuraveis(casa)
    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.alfa, 'onde paramos?')), /marcadormissaoalfa/, 'controle: no cwd de Alfa a missão da sessão entra')
    const bancoBeta = await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos?')
    conferirTurnoComposto(bancoBeta, 'turno de Beta, missões do banco')
    assert.doesNotMatch(contextoDe(bancoBeta), /marcadormissaoalfa/, 'caso (a): a missão da sessão, de Alfa, entrou no turno de Beta')
    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.gama, 'onde paramos?')), /marcadormissaoalfa/, 'turno sem projeto conhecido: a missão da própria sessão entra, como antes')
    assert.doesNotMatch(contextoDe(await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos no Alfa?')), /marcadormissaoalfa/, 'citar Alfa no texto do turno de Beta trouxe a missão de Alfa: o texto livre não é canal de comparação')
  })
})

test('caso (a): no turno de Beta, o checkpoint da própria sessão SEM projeto continua entrando e o de Alfa, mais recente, sai', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, {
      objetivo: 'organizar as notas MARCA-CKPT-SESSAO',
      resumo: 'notas em ordem',
      pendencia: 'arquivar as notas',
      at: '2026-12-20T10:00:00.000Z',
      vinculo: { sessionId: 'sessao-muda' }
    })
    await checkpoint(casa, {
      objetivo: 'fechar o relatório MARCA-CKPT-ALFA',
      resumo: 'relatório em revisão',
      pendencia: 'revisar o relatório',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-muda' }
    })
    await ativar(env, 'sessao-muda', dirs.alfa)

    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.alfa, 'onde paramos?')), /MARCA-CKPT-ALFA/, 'controle: em Alfa vale o mais recente, o de Alfa')
    const emBeta = contextoDe(await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos?'))
    assert.doesNotMatch(emBeta, /MARCA-CKPT-ALFA/, 'caso (a): o checkpoint de Alfa da própria sessão venceu pela recência no turno de Beta')
    assert.match(emBeta, /MARCA-CKPT-SESSAO/, 'o checkpoint da própria sessão sem projeto continua sendo a continuidade do turno de Beta')
  })
})

test('sem derivação do texto: o turno de Beta que CITA Alfa pelo nome ou apelido continua sem o checkpoint de Alfa da própria sessão', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, {
      objetivo: 'fechar o relatório MARCA-CKPT-ALFA',
      resumo: 'relatório em revisão',
      pendencia: 'revisar o relatório',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-muda' }
    })
    await ativar(env, 'sessao-muda', dirs.alfa)

    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.alfa, 'compare com o Alfa: onde paramos nos relatórios?')), /MARCA-CKPT-ALFA/, 'controle: no cwd de Alfa o mesmo pedido traz o checkpoint')
    const peloNome = await perguntar(env, 'sessao-muda', dirs.beta, 'compare com o Alfa: onde paramos nos relatórios?')
    conferirTurnoComposto(peloNome, 'turno de Beta que cita Alfa')
    assert.doesNotMatch(contextoDe(peloNome), /MARCA-CKPT-ALFA/, 'citar Alfa pelo nome no turno de Beta trouxe o checkpoint de Alfa: o texto livre não é canal de comparação')
    const peloApelido = await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos no painel azul?')
    assert.doesNotMatch(contextoDe(peloApelido), /MARCA-CKPT-ALFA/, 'citar o apelido de Alfa no turno de Beta trouxe o checkpoint de Alfa: o texto livre não é canal de comparação')
  })
})

test('comparação explícita: montarContexto com projetosSolicitados=[Alfa] no turno de Beta traz o checkpoint de Alfa; ID fora do registro, vazio ou lista malformada é ignorado sem erro', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    // Sessão viva de Alfa no ciclo (outra sessão): prova que o pedido explícito chega também ao ciclo.
    await ativar(env, 'sessao-alfa', dirs.alfa)
    await turno(env, 'sessao-alfa', dirs.alfa, 'Precisamos fechar o relatório marcadorcicloalfa da diretoria.')
    await checkpoint(casa, {
      objetivo: 'fechar o relatório MARCA-CKPT-ALFA',
      resumo: 'relatório em revisão',
      pendencia: 'revisar o relatório',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-alfa' }
    })
    // Projeto com ID no formato do contrato, mas fora do registro: só a validação contra o registro o barra.
    await checkpoint(casa, {
      objetivo: 'organizar o arquivo MARCA-CKPT-FORA-DO-REGISTRO',
      resumo: 'arquivo em ordem',
      pendencia: 'conferir o arquivo',
      at: '2026-12-21T10:00:00.000Z',
      vinculo: { projectId: 'projeto-fantasma', sessionId: 'sessao-fantasma' }
    })
    const registroProjetos = await lerRegistroProjetos(casa)
    const turnoDeBeta = (projetosSolicitados) => montarContexto(casa, {
      intent: 'onde paramos?', projectId: 'projeto-beta', sessionId: 'sessao-beta', registroProjetos,
      ...(projetosSolicitados === undefined ? {} : { projetosSolicitados })
    }).then((contexto) => JSON.stringify(contexto))

    assert.doesNotMatch(await turnoDeBeta(undefined), /MARCA-CKPT-ALFA|MARCA-CKPT-FORA-DO-REGISTRO|marcadorcicloalfa/, 'controle: sem pedido explícito, nada de fora entra no turno de Beta')
    const explicito = await turnoDeBeta(['projeto-alfa'])
    assert.match(explicito, /MARCA-CKPT-ALFA/, 'comparação explícita: Alfa pedido por ID precisa entrar no turno de Beta')
    assert.match(explicito, /marcadorcicloalfa/, 'comparação explícita: a sessão viva de Alfa pedida por ID precisa entrar no turno de Beta (ciclo)')
    assert.doesNotMatch(await turnoDeBeta(['projeto-fantasma']), /MARCA-CKPT-FORA-DO-REGISTRO/, 'ID fora do registro precisa ser ignorado')
    assert.doesNotMatch(await turnoDeBeta(['']), /MARCA-CKPT-ALFA|MARCA-CKPT-FORA-DO-REGISTRO/, 'ID vazio precisa ser ignorado')
    assert.doesNotMatch(await turnoDeBeta('projeto-alfa'), /MARCA-CKPT-ALFA/, 'lista malformada (texto solto) precisa ser ignorada')
    assert.doesNotMatch(await turnoDeBeta([null, 42, { id: 'projeto-alfa' }]), /MARCA-CKPT-ALFA/, 'itens que não são texto precisam ser ignorados')
  })
})

// EN5.3c · o projeto da sessão segue o último projeto RESOLVIDO. Ordem real no hook: no UserPromptSubmit
// (fora do contextOnly) o observador grava o evento do turno ANTES de montar o contexto, então o turno que
// muda de cwd já vê a sessão no projeto novo, com o estado vivo do anterior zerado.
const projetoDaSessao = async (casa, session_id) => {
  const { sessions } = await lerCicloOperacional(casa)
  return sessions.find((s) => s.sessionFingerprint === digitalDe(session_id)) ?? null
}

test('sessão que muda de Alfa para Beta: o objetivo de Alfa não vem a Beta e o objetivo declarado em Beta entra no turno seguinte de Beta', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-muda', dirs.alfa)
    await turno(env, 'sessao-muda', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-ALFA da diretoria.')
    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.alfa, 'onde paramos?')), /OBJ-ALFA/, 'controle: no cwd de Alfa o objetivo da sessão entra')

    const primeiroEmBeta = await turno(env, 'sessao-muda', dirs.beta, 'onde paramos?')
    conferirTurnoComposto(primeiroEmBeta, 'primeiro turno em Beta')
    assert.doesNotMatch(contextoDe(primeiroEmBeta), /OBJ-ALFA/, 'caso (a): o objetivo de Alfa veio ao turno de Beta pelo registro da sessão')

    await turno(env, 'sessao-muda', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-BETA para o servidor novo.')
    const seguinte = await turno(env, 'sessao-muda', dirs.beta, 'onde paramos?')
    assert.match(contextoDe(seguinte), /OBJ-BETA/, 'regressão: o objetivo que a sessão declarou em Beta sumiu do turno seguinte de Beta (sessão congelada em Alfa)')
    assert.doesNotMatch(contextoDe(seguinte), /OBJ-ALFA/)
  })
})

test('sessão que muda de Alfa para Beta: próxima ação e prazo declarados em Alfa não seguem no registro da sessão em Beta', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-prazo', dirs.alfa)
    await turno(env, 'sessao-prazo', dirs.alfa, 'Meu objetivo é fechar o relatório de Alfa. Próximo passo: revisar a planilha ACAO-ALFA até 15/03/2030.')
    const emAlfa = await projetoDaSessao(casa, 'sessao-prazo')
    assert.match(emAlfa?.nextAction ?? '', /ACAO-ALFA/, 'controle: em Alfa a próxima ação foi gravada')
    assert.ok(emAlfa?.dueAt, 'controle: em Alfa o prazo foi gravado')

    await turno(env, 'sessao-prazo', dirs.beta, 'onde paramos?')
    const emBeta = await projetoDaSessao(casa, 'sessao-prazo')
    assert.equal(emBeta?.projectId, 'projeto-beta')
    assert.equal(emBeta?.nextAction ?? null, null, 'a próxima ação de Alfa seguiu no registro da sessão em Beta')
    assert.equal(emBeta?.dueAt ?? null, null, 'o prazo de Alfa seguiu no registro da sessão em Beta')
  })
})

test('volta para Alfa: o checkpoint explícito de Alfa volta a entrar e o estado vivo de Beta não vem junto', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, {
      objetivo: 'fechar o relatório MARCA-CKPT-ALFA',
      resumo: 'relatório em revisão',
      pendencia: 'revisar o relatório',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-muda' }
    })
    await ativar(env, 'sessao-muda', dirs.alfa)
    await turno(env, 'sessao-muda', dirs.beta, 'Precisamos migrar o faturamento OBJ-BETA para o servidor novo.')
    assert.doesNotMatch(contextoDe(await turno(env, 'sessao-muda', dirs.beta, 'onde paramos?')), /MARCA-CKPT-ALFA/, 'caso (a): checkpoint de Alfa entrou no turno de Beta')

    const deVolta = contextoDe(await turno(env, 'sessao-muda', dirs.alfa, 'onde paramos?'))
    assert.match(deVolta, /MARCA-CKPT-ALFA/, 'de volta a Alfa, o checkpoint explícito de Alfa precisa voltar a entrar')
    assert.doesNotMatch(deVolta, /OBJ-BETA/, 'de volta a Alfa, o estado vivo de Beta veio junto pelo registro da sessão')
  })
})

test('turno com projeto desconhecido (hook) ou ambíguo (evento) não troca o projeto da sessão nem zera o estado; o resolvido troca', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-muda', dirs.beta)
    await turno(env, 'sessao-muda', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-BETA para o servidor novo.')

    await turno(env, 'sessao-muda', dirs.gama, 'onde paramos?')
    // Ambíguo não sai do hook por caminho (o registro recusa o mesmo caminho em dois projetos): vai pelo evento.
    await observarEvento(casa, { eventType: 'user-prompt', sessionId: 'sessao-muda', summary: 'pedido ambíguo', projectId: 'projeto-alfa', projectState: 'ambiguo-pendente' })
    const depois = await projetoDaSessao(casa, 'sessao-muda')
    assert.equal(depois.projectId, 'projeto-beta', 'projeto desconhecido ou ambíguo trocou o projeto da sessão')
    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos?')), /OBJ-BETA/, 'projeto desconhecido ou ambíguo zerou o estado vivo da sessão')

    await turno(env, 'sessao-muda', dirs.alfa, 'onde paramos?')
    const emAlfa = await projetoDaSessao(casa, 'sessao-muda')
    assert.equal(emAlfa.projectId, 'projeto-alfa', 'o projeto resolvido precisa trocar o projeto da sessão')
    assert.doesNotMatch(String(emAlfa.objective), /OBJ-BETA/, 'a troca para Alfa precisa zerar o objetivo de Beta')
  })
})

test('missão durável declara o projeto: a missão de Alfa sincronizada antes da troca não entra em Beta; a de Beta, sincronizada depois, entra', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-muda', dirs.alfa)
    await turno(env, 'sessao-muda', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-ALFA da diretoria.')
    await sincronizarMissoesDuraveis(casa)
    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.alfa, 'onde paramos?')), /OBJ-ALFA/, 'controle: a missão de Alfa entra no turno de Alfa')

    // A sessão já está em Beta no ciclo, mas o banco ainda tem a missão de Alfa (sincronização é assíncrona).
    const emBeta = await turno(env, 'sessao-muda', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-BETA para o servidor novo.')
    conferirTurnoComposto(emBeta, 'turno de Beta com a missão de Alfa no banco')
    assert.doesNotMatch(contextoDe(emBeta), /OBJ-ALFA/, 'caso (a): a missão de Alfa, sincronizada antes da troca, entrou no turno de Beta')

    await sincronizarMissoesDuraveis(casa)
    assert.match(contextoDe(await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos?')), /OBJ-BETA/, 'regressão: a missão da sessão em Beta, sincronizada depois da troca, não entrou no turno de Beta')
  })
})
