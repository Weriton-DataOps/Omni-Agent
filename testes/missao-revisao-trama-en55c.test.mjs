// EN5.5c · Escopo adicional da revisão da Trama sobre o PR 65 (base 4f139cb). Quatro defeitos, cada um com
// teste que falha na base e passa depois, em casa temporária (nada da casa real):
// - (a) K18/K21: o pedido de trabalho escrito como pergunta ("pode revisar o PR?") cria missão pelo hook; a
//   pergunta de status continua sem criar; a tarefa sem pontuação cria;
// - (b) comparação entre projetos pelo hook real: citar o ID do registro não basta; negação ("não consulte
//   projeto-beta") e mera citação não trazem o outro projeto; o pedido explícito de consulta ou comparação traz;
// - (c) K4: com 20 vínculos (o limite), o 21º entra, o mais antigo sai e a linha é gravada (versão + 1);
// - (d) K8: o conflito grava a versão-base real (a versão da linha lida antes da escrita recusada) e declara
//   desconhecida a versão que o escritor tinha lido, sem inventar.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { LIMITE_HISTORICO_DA_MISSAO, adquirirLeaseDaMissao, gravarMissoes, lerMissao, vincularSessaoAMissao } from '../runtime/casa/loja-operacao.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const digitalDe = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en55c-trama-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  delete env.OMNI_FRONTEIRA_WHATSAPP
  const chaves = ['OMNI_HOME', 'CLAUDE_PLUGIN_DATA', 'OMNI_CASA_BANCO', 'OMNI_FRONTEIRA_WHATSAPP', 'OMNI_CASA_SEM_SQLITE']
  const anteriores = Object.fromEntries(chaves.map((chave) => [chave, process.env[chave]]))
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  for (const chave of ['OMNI_CASA_BANCO', 'OMNI_FRONTEIRA_WHATSAPP', 'OMNI_CASA_SEM_SQLITE']) delete process.env[chave]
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

function comBanco(uso) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-en55c-trama-loja-'))
  try {
    return comBancoDaCasa(casa, 'omni', uso, {})
  } finally {
    rmSync(casa, { recursive: true, force: true })
  }
}

async function registrarProjetos(casa, raiz) {
  const maquina = maquinaDoContrato()
  const dirs = { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta') }
  await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina, caminho: dirs.alfa }] })
  await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina, caminho: dirs.beta }] })
  return dirs
}

const turno = (env, session_id, cwd, prompt, opcoes) => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
const ativar = (env, session_id, cwd) => turno(env, session_id, cwd, '/omni:omni')
const perguntar = (env, session_id, cwd, prompt) => turno(env, session_id, cwd, prompt, { contextOnly: true })

async function sessaoDe(casa, session_id) {
  const { sessions } = await lerCicloOperacional(casa)
  return sessions.find((s) => s.sessionFingerprint === digitalDe(session_id)) ?? null
}

const linhasDaSessao = (casa, sessionId) => comBancoDaCasa(casa, 'omni', (db) => db.prepare(`SELECT id, objetivo FROM missoes
  WHERE json_extract(corpo, '$.sessionId') = ? ORDER BY id`).all(sessionId).map((linha) => ({ ...linha })), {})

const missao = (extra = {}) => ({
  id: 'mission-trama',
  objective: 'fechar o relatório da diretoria',
  state: 'in-progress',
  priority: 70,
  payload: { sessionId: 'session-s', projectId: 'projeto-alfa', currentStep: 'passo 1', nextAction: 'revisar a planilha', openTasks: ['conferir os anexos'], generation: 1, lease: null },
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  closedAt: null,
  ...extra
})
const corpoDe = (db, id) => JSON.parse(db.prepare('SELECT corpo FROM missoes WHERE id = ?').get(id).corpo)
const versaoDe = (db, id) => db.prepare('SELECT versao FROM missoes WHERE id = ?').get(id).versao

// ---------------------------------------------------------------------------------------------------
// (a) K18/K21: pedido de trabalho em forma de pergunta

test('(a) K18/K21: o pedido de trabalho em forma de pergunta cria missão pelo hook; a pergunta de status não cria; a tarefa sem pontuação cria', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)

    await ativar(env, 'sessao-status', dirs.alfa)
    await turno(env, 'sessao-status', dirs.alfa, 'já terminou o relatório OBJ-STATUS da diretoria?')
    await turno(env, 'sessao-status', dirs.alfa, 'o build OBJ-STATUS vai passar hoje?')
    await turno(env, 'sessao-status', dirs.alfa, 'onde paramos com o relatório OBJ-STATUS?')
    await sincronizarMissoesDuraveis(casa)
    const status = await sessaoDe(casa, 'sessao-status')
    assert.equal(status.objective, null, `a pergunta de status virou objetivo: ${status.objective}`)
    assert.deepEqual(linhasDaSessao(casa, status.id), [], 'a pergunta de status criou missão')

    await ativar(env, 'sessao-pedido-pergunta', dirs.alfa)
    await turno(env, 'sessao-pedido-pergunta', dirs.alfa, 'pode revisar o PR OBJ-PERGUNTA com os comentários do time?')
    await sincronizarMissoesDuraveis(casa)
    const pergunta = await sessaoDe(casa, 'sessao-pedido-pergunta')
    assert.match(pergunta.objective ?? '', /OBJ-PERGUNTA/, `o pedido de trabalho escrito como pergunta não virou objetivo (veio: ${pergunta.objective})`)
    const linhas = linhasDaSessao(casa, pergunta.id)
    assert.equal(linhas.length, 1, `o pedido em forma de pergunta não criou missão: ${JSON.stringify(linhas)}`)
    assert.match(linhas[0].objetivo, /OBJ-PERGUNTA/)

    await ativar(env, 'sessao-sem-ponto', dirs.alfa)
    await turno(env, 'sessao-sem-ponto', dirs.alfa, 'revisar o PR OBJ-SEM-PONTO com os comentários do time')
    await sincronizarMissoesDuraveis(casa)
    const semPonto = await sessaoDe(casa, 'sessao-sem-ponto')
    assert.match(semPonto.objective ?? '', /OBJ-SEM-PONTO/, 'a tarefa sem pontuação deixou de criar missão')
    assert.equal(linhasDaSessao(casa, semPonto.id).length, 1)
  })
})

// ---------------------------------------------------------------------------------------------------
// (b) comparação entre projetos: só com intenção explícita

test('(b) hook real: negação e mera citação do ID não trazem outro projeto ao turno; o pedido explícito de consulta ou comparação traz', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    await ativar(env, 'sessao-neg-beta', dirs.beta)
    await turno(env, 'sessao-neg-beta', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-NEG-BETA para o servidor novo.')
    await sincronizarMissoesDuraveis(casa)
    await ativar(env, 'sessao-neg', dirs.alfa)
    await turno(env, 'sessao-neg', dirs.alfa, 'Meu objetivo é fechar o faturamento OBJ-NEG-ALFA da diretoria.')

    const negada = contextoDe(await turno(env, 'sessao-neg', dirs.alfa, 'não consulte projeto-beta: onde paramos com o faturamento?'))
    assert.doesNotMatch(negada, /OBJ-NEG-BETA/, 'a negação do pedido trouxe Beta ao turno de Alfa')
    const negadaNaComparacao = contextoDe(await perguntar(env, 'sessao-neg', dirs.alfa, 'compare com o histórico de Alfa e não com projeto-beta: onde paramos?'))
    assert.doesNotMatch(negadaNaComparacao, /OBJ-NEG-BETA/, 'a comparação negada trouxe Beta ao turno')
    const citada = contextoDe(await turno(env, 'sessao-neg', dirs.alfa, 'Anotei que o projeto-beta é o do faturamento novo.'))
    assert.doesNotMatch(citada, /OBJ-NEG-BETA/, 'a mera citação do ID trouxe Beta ao turno')

    const comparacao = contextoDe(await perguntar(env, 'sessao-neg', dirs.alfa, 'compare com projeto-beta: onde paramos com o faturamento?'))
    assert.match(comparacao, /Projeto pedido \(consulta, sem posse\): "[^"]*OBJ-NEG-BETA/, 'controle: o pedido explícito de comparação precisa trazer Beta')
    const consulta = contextoDe(await perguntar(env, 'sessao-neg', dirs.alfa, 'veja projeto-beta e me diga onde paramos com o faturamento.'))
    assert.match(consulta, /OBJ-NEG-BETA/, 'o pedido explícito de consulta precisa trazer Beta')
    const depois = await sessaoDe(casa, 'sessao-neg')
    assert.equal(depois.projectId, 'projeto-alfa', 'a consulta mudou o projeto da sessão')
  })
})

// ---------------------------------------------------------------------------------------------------
// (c) K4: o 21º vínculo

test('(c) K4: com a lista de vínculos cheia, o vínculo novo entra, o mais antigo sai e a linha é gravada (versão + 1)', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    for (let indice = 1; corpoDe(db, 'mission-trama').linkedSessions.length < LIMITE_HISTORICO_DA_MISSAO; indice += 1) {
      const sessionId = `session-v${String(indice).padStart(2, '0')}`
      assert.equal(vincularSessaoAMissao(db, { missionId: 'mission-trama', projectId: 'projeto-alfa', sessionId, at: `2026-12-01T10:${String(indice).padStart(2, '0')}:00.000Z` }).ok, true)
    }
    const cheia = corpoDe(db, 'mission-trama').linkedSessions
    assert.equal(cheia.length, LIMITE_HISTORICO_DA_MISSAO, 'controle: a lista chegou ao limite')
    const maisAntiga = cheia[0].sessionId
    const versaoAntes = versaoDe(db, 'mission-trama')

    const novo = vincularSessaoAMissao(db, { missionId: 'mission-trama', projectId: 'projeto-alfa', sessionId: 'session-nova', at: '2026-12-01T11:00:00.000Z' })
    assert.equal(novo.ok, true)
    const gravada = corpoDe(db, 'mission-trama').linkedSessions.map((item) => item.sessionId)
    assert.ok(gravada.includes('session-nova'), `o vínculo novo não foi gravado com a lista cheia: ${gravada.join(', ')}`)
    assert.ok(!gravada.includes(maisAntiga), 'o vínculo mais antigo precisa sair')
    assert.equal(gravada.length, LIMITE_HISTORICO_DA_MISSAO)
    assert.equal(versaoDe(db, 'mission-trama'), versaoAntes + 1, 'o vínculo novo precisa subir a versão da linha')

    // repetir o mesmo vínculo não grava de novo
    assert.equal(vincularSessaoAMissao(db, { missionId: 'mission-trama', projectId: 'projeto-alfa', sessionId: 'session-nova' }).ok, true)
    assert.equal(versaoDe(db, 'mission-trama'), versaoAntes + 1, 'o vínculo repetido subiu a versão')
  })
})

// ---------------------------------------------------------------------------------------------------
// (d) K8: versão-base real no conflito

test('(d) K8: o conflito grava a versão-base real (a da linha lida antes da escrita recusada) e declara desconhecida a versão lida pelo escritor', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    const lida = lerMissao(db, { missionId: 'mission-trama' })
    assert.equal(adquirirLeaseDaMissao(db, { missionId: 'mission-trama', projectId: 'projeto-alfa', sessionId: 'session-t', lido: lida, at: '2026-12-01T10:10:00.000Z' }).ok, true)
    // muda a linha mais uma vez (vínculo) para a versão-base não coincidir com a da leitura do escritor
    vincularSessaoAMissao(db, { missionId: 'mission-trama', projectId: 'projeto-alfa', sessionId: 'session-v', at: '2026-12-01T10:12:00.000Z' })
    const versaoReal = versaoDe(db, 'mission-trama')
    const aceitaDoEscritor = db.prepare(`SELECT max(em) AS em FROM missao_eventos WHERE missao_id = ? AND json_extract(corpo, '$.sessionId') = ?`).get('mission-trama', 'session-s').em

    const atrasada = missao({ payload: { ...missao().payload, nextAction: 'ACAO-NAO-SINCRONIZADA' }, updatedAt: '2026-12-01T10:05:00.000Z' })
    assert.equal(gravarMissoes(db, [atrasada]).conflitos, 1, 'controle: a escrita atrasada vira conflito')
    const conflito = corpoDe(db, 'mission-trama').conflicts.at(-1)
    assert.equal(conflito.baseVersion, versaoReal, `a versão-base gravada não é a versão real da linha (gravada: ${conflito.baseVersion}, real: ${versaoReal})`)
    assert.equal(versaoDe(db, 'mission-trama'), conflito.baseVersion + 1, 'a gravação do conflito precisa partir da versão-base')
    assert.ok(Object.hasOwn(conflito, 'writerBaseVersion') && conflito.writerBaseVersion === null, 'a versão lida pelo escritor não viaja: precisa ficar declarada desconhecida (null)')
    assert.equal(conflito.writerBaseAt, aceitaDoEscritor, 'o instante da última gravação aceita do escritor precisa ser o dos eventos')
  })
})
