// G5 · Continuidade isolada por sessão e missão (EN5.5 foco por projeto, EN5.3c sessão viva; K1).
// Defeito observado na casa real (27/12/2026): uma sessão de prova (claude -p, B) no mesmo projeto do Omni
// mandou "chame a ferramenta Skill com skill omni:omni duas vezes seguidas, ..." e o turno seguinte da sessão
// de trabalho (A, com missão própria ativa) recebeu em RELEVANT WORK CONTINUITY "Objetivo vivo: <o prompt de
// B>" e "Passo atual: Pedido recebido (115 caracteres)". O turno de A projetou a missão mais recente da casa
// (a de B) como se fosse a dele. Causa daquele turno: a sessão A rodava a raiz 0.45.1 (o carimbo do hook
// dizia "versão 0.45.1"), cujo carregador listava todas as missões ativas da casa e o compositor pegava a
// mais recente. Na base f947d7d o carregador já escopa por sessão e projeto (EN5.3, EN5.5), mas sobrava um
// caminho: sem item em foco, o pedido explícito de projeto deixa entrar missões de outras sessões e o
// compositor promove a mais recente a Objetivo vivo.
// Regras provadas aqui, pelo hook (UserPromptSubmit até o texto composto) em casa temporária:
// - o pedido de outra sessão do mesmo projeto, mais recente, nunca vira Objetivo vivo nem Passo atual do
//   turno de A, com ou sem registro de projetos, com a linha de B no omni.db ou só no ciclo local;
// - sem missão própria em foco (pausada ou encerrada pelo dono), a consulta explícita do projeto (o próprio
//   ou outro) não promove a missão de outra sessão a Objetivo vivo nem Passo atual de A; com o omni.db fora e
//   a missão própria dormente, o pedido de B também não entra como último visto;
// - guardas da continuidade legítima: a mesma sessão retomada (SessionStart resume), a retomada depois da
//   compactação (SessionStart compact) e a missão de A retomada pelo dono noutra sessão pelo comando de
//   retomada continuam trazendo o objetivo de A.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { pausarMissao, reconciliarMissao } from '../runtime/casa/loja-operacao.mjs'
import { caminhoDoCiclo, lerCicloOperacional, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const digitalDe = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const linhaDoObjetivoVivo = (texto) => (texto.match(/Objetivo vivo: "[^"]*"/u) ?? [''])[0]
const linhaDoPassoAtual = (texto) => (texto.match(/Passo atual: "[^"]*"/u) ?? [''])[0]

// O pedido literal da sessão de prova do defeito real (115 caracteres).
const PEDIDO_DE_PROVA = 'chame a ferramenta Skill com skill omni:omni duas vezes seguidas, uma depois da outra, e depois responda apenas: ok'
const VAZOU_PROVA = /chame a ferramenta Skill/u
const PASSO_DA_PROVA = `Pedido recebido (${PEDIDO_DE_PROVA.length} caracteres)`

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-g5-continuidade-'))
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

// Com registro: o cwd resolve para projeto-omni. Sem registro: o cwd não resolve (como na casa real hoje).
async function pastaDoProjeto(casa, raiz, { comRegistro }) {
  const dir = join(raiz, 'Omni')
  await mkdir(dir, { recursive: true })
  if (comRegistro) await registrarProjeto(casa, { nome: 'Omni', caminhos: [{ maquina: maquinaDoContrato(), caminho: dir }] })
  return dir
}

const turno = (env, session_id, cwd, prompt, opcoes) => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
const ativar = (env, session_id, cwd) => turno(env, session_id, cwd, '/omni:omni')

async function sessaoDe(casa, session_id) {
  const { sessions } = await lerCicloOperacional(casa)
  return sessions.find((s) => s.sessionFingerprint === digitalDe(session_id)) ?? null
}

// Chamadas que podem lançar viram falha por asserção (regra da mutação: morte por exceção não conta).
async function semLancar(rotulo, executar) {
  try {
    return await executar()
  } catch (erro) {
    assert.fail(`${rotulo} lançou: ${erro?.stack ?? erro}`)
  }
}

function linhaDaMissao(casa, id) {
  const linha = comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT id, objetivo, estado, corpo, atualizado_em FROM missoes WHERE id = ?').get(id), {})
  return linha ? { ...linha, corpo: JSON.parse(linha.corpo) } : null
}

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// A com missão própria; depois B, no mesmo projeto, manda o pedido de prova (o mais recente da casa).
async function montarCenario({ env, casa, cwd, sincronizar }) {
  await ativar(env, 'sessao-a-trabalho', cwd)
  await turno(env, 'sessao-a-trabalho', cwd, 'Meu objetivo é fechar a entrega OBJ-A-MISSAO do portão do G5.')
  if (sincronizar) await semLancar('sincronização de A', () => sincronizarMissoesDuraveis(casa))
  await esperar(15)
  await ativar(env, 'sessao-b-prova', cwd)
  await turno(env, 'sessao-b-prova', cwd, PEDIDO_DE_PROVA)
  await semLancar('Stop de B', () => observarEvento(casa, { eventType: 'stop', sessionId: 'sessao-b-prova', summary: 'Resposta concluida (2 caracteres)' }))
  if (sincronizar) await semLancar('sincronização de B', () => sincronizarMissoesDuraveis(casa))
  const a = await sessaoDe(casa, 'sessao-a-trabalho')
  const b = await sessaoDe(casa, 'sessao-b-prova')
  assert.match(a?.objective ?? '', /OBJ-A-MISSAO/, 'controle: A tem missão própria')
  assert.equal(b?.objective, PEDIDO_DE_PROVA, 'controle: o pedido de prova virou o objetivo da sessão B')
  assert.equal(b?.currentStep, PASSO_DA_PROVA, 'controle: o passo de B é o pedido de prova')
  assert.ok(Date.parse(b.updatedAt) > Date.parse(a.updatedAt), 'controle: B é a sessão mais recente da casa')
  if (sincronizar) {
    assert.equal(linhaDaMissao(casa, b.missionId)?.objetivo, PEDIDO_DE_PROVA, 'controle: a missão de B está no omni.db')
    assert.match(linhaDaMissao(casa, a.missionId)?.objetivo ?? '', /OBJ-A-MISSAO/, 'controle: a missão de A está no omni.db')
  }
  return { a, b }
}

function semVazamento(texto, quem) {
  assert.match(linhaDoObjetivoVivo(texto), /OBJ-A-MISSAO/, `${quem}: o turno de A precisa projetar a missão de A como Objetivo vivo (veio: ${linhaDoObjetivoVivo(texto) || 'nada'})`)
  assert.doesNotMatch(linhaDoObjetivoVivo(texto), VAZOU_PROVA, `${quem}: o pedido da sessão de prova B virou Objetivo vivo de A`)
  assert.doesNotMatch(texto, VAZOU_PROVA, `${quem}: o pedido da sessão de prova B entrou no turno de A`)
  assert.notEqual(linhaDoPassoAtual(texto), `Passo atual: "${PASSO_DA_PROVA}"`, `${quem}: o passo da sessão de prova B virou Passo atual de A`)
}

for (const { comRegistro, sincronizar } of [
  { comRegistro: false, sincronizar: true },
  { comRegistro: false, sincronizar: false },
  { comRegistro: true, sincronizar: true },
  { comRegistro: true, sincronizar: false }
]) {
  const rotulo = `${comRegistro ? 'com registro' : 'sem registro'}, ${sincronizar ? 'missões no omni.db' : 'só o ciclo local'}`
  test(`defeito observado (${rotulo}): o pedido de uma sessão de prova do mesmo projeto não vira Objetivo vivo nem Passo atual da sessão A`, async () => {
    await comCasa(async ({ raiz, env, casa }) => {
      const cwd = await pastaDoProjeto(casa, raiz, { comRegistro })
      await montarCenario({ env, casa, cwd, sincronizar })
      // O próximo turno de A, completo (observa o pedido e depois monta o contexto), como na casa real.
      const proximo = contextoDe(await turno(env, 'sessao-a-trabalho', cwd, 'onde paramos no objetivo?'))
      semVazamento(proximo, 'próximo turno de A')
      // Controle do outro lado: a sessão B continua vendo o que é dela, e só o dela.
      const deB = contextoDe(await turno(env, 'sessao-b-prova', cwd, 'onde paramos no objetivo?', { contextOnly: true }))
      assert.match(linhaDoObjetivoVivo(deB), VAZOU_PROVA, `controle: a sessão B segue com o próprio objetivo (veio: ${linhaDoObjetivoVivo(deB) || 'nada'})`)
      assert.doesNotMatch(deB, /OBJ-A-MISSAO/, 'a missão de A entrou no turno de B')
    })
  })
}

test('guarda: a mesma sessão retomada (SessionStart resume) e retomada depois da compactação (SessionStart compact) segue com a missão de A, mesmo com B mais recente', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const cwd = await pastaDoProjeto(casa, raiz, { comRegistro: true })
    const { a } = await montarCenario({ env, casa, cwd, sincronizar: true })
    for (const source of ['resume', 'compact']) {
      await semLancar(`SessionStart ${source}`, () => tratarHook({ hook_event_name: 'SessionStart', session_id: 'sessao-a-trabalho', source, cwd }, env))
      const retomada = contextoDe(await turno(env, 'sessao-a-trabalho', cwd, 'onde paramos no objetivo?'))
      semVazamento(retomada, `retomada (${source})`)
      const depois = await sessaoDe(casa, 'sessao-a-trabalho')
      assert.equal(depois.id, a.id, `a retomada (${source}) trocou a sessão de A`)
      assert.equal(depois.missionId, a.missionId, `a retomada (${source}) trocou a missão de A`)
    }
    // Sem registro também: a sessão é a mesma pelo id do host.
    const semRegistro = contextoDe(await turno(env, 'sessao-a-trabalho', cwd, 'qual era o objetivo mesmo?', { contextOnly: true }))
    semVazamento(semRegistro, 'turno seguinte de A')
  })
})

// Caminho residual da base f947d7d: sem item em foco (a missão própria pausada pelo dono, K7, ou encerrada),
// o pedido explícito do projeto (o próprio ou outro, pelo ID do registro) deixa entrar missões de outras
// sessões, e o compositor promove a mais recente a Objetivo vivo e Passo atual do turno de A.
async function semFocoComConsulta({ raiz, env, casa }, tirarDoFoco) {
  const cwd = await pastaDoProjeto(casa, raiz, { comRegistro: true })
  const beta = join(raiz, 'Beta')
  await mkdir(beta, { recursive: true })
  await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina: maquinaDoContrato(), caminho: beta }] })
  await ativar(env, 'sessao-c-beta', beta)
  await turno(env, 'sessao-c-beta', beta, 'Meu objetivo é migrar o faturamento OBJ-C-BETA para o servidor novo.')
  const { a } = await montarCenario({ env, casa, cwd, sincronizar: true })
  await semLancar('sincronização de C', () => sincronizarMissoesDuraveis(casa))
  // Controle com foco: a missão própria é o Objetivo vivo e Beta entra só como consulta, sem posse.
  const comFoco = contextoDe(await turno(env, 'sessao-a-trabalho', cwd, 'compare com projeto-beta: onde paramos no objetivo?', { contextOnly: true }))
  assert.match(linhaDoObjetivoVivo(comFoco), /OBJ-A-MISSAO/, `controle: com foco, a missão de A é o Objetivo vivo (veio: ${linhaDoObjetivoVivo(comFoco) || 'nada'})`)
  assert.match(comFoco, /Projeto pedido \(consulta, sem posse\): "[^"]*OBJ-C-BETA/u, 'controle: com foco, Beta entra como consulta')
  const versao = comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT versao FROM missoes WHERE id = ?').get(a.missionId).versao, {})
  const saida = comBancoDaCasa(casa, 'omni', (db) => tirarDoFoco(db, { missionId: a.missionId, responsavel: 'weriton', motivo: 'esperar a diretoria decidir', versaoBase: versao }), {})
  assert.equal(saida?.ok, true, `controle: a missão de A saiu do foco pelo dono (${JSON.stringify(saida)})`)
  const semFoco = contextoDe(await turno(env, 'sessao-a-trabalho', cwd, 'onde paramos no objetivo?', { contextOnly: true }))
  assert.equal(linhaDoObjetivoVivo(semFoco), '', 'controle: sem pedido, nada entra como Objetivo vivo')
  return { cwd }
}

for (const [rotulo, tirarDoFoco] of [
  ['pausada pelo dono (K7)', (db, pedido) => pausarMissao(db, pedido)],
  ['encerrada pelo dono', (db, pedido) => reconciliarMissao(db, { ...pedido, acao: 'encerrar' })]
]) {
  test(`sem missão em foco (${rotulo}): a consulta explícita do projeto não promove a missão de outra sessão a Objetivo vivo nem Passo atual de A`, async () => {
    await comCasa(async (ctx) => {
      const { cwd } = await semFocoComConsulta(ctx, tirarDoFoco)
      const proprio = contextoDe(await turno(ctx.env, 'sessao-a-trabalho', cwd, 'consulte projeto-omni: onde paramos no objetivo?', { contextOnly: true }))
      assert.doesNotMatch(linhaDoObjetivoVivo(proprio), VAZOU_PROVA, `o pedido da sessão de prova B virou Objetivo vivo de A pela consulta do próprio projeto (veio: ${linhaDoObjetivoVivo(proprio)})`)
      assert.notEqual(linhaDoPassoAtual(proprio), `Passo atual: "${PASSO_DA_PROVA}"`, 'o passo da sessão de prova B virou Passo atual de A pela consulta do próprio projeto')
      assert.equal(linhaDoObjetivoVivo(proprio), '', `sem missão em foco, nenhuma missão alheia é Objetivo vivo de A (veio: ${linhaDoObjetivoVivo(proprio)})`)
      const outro = contextoDe(await turno(ctx.env, 'sessao-a-trabalho', cwd, 'compare com projeto-beta: onde paramos no objetivo?', { contextOnly: true }))
      assert.doesNotMatch(linhaDoObjetivoVivo(outro), /OBJ-C-BETA/, `a missão da sessão C (Beta) virou Objetivo vivo de A pela comparação (veio: ${linhaDoObjetivoVivo(outro)})`)
      assert.doesNotMatch(linhaDoPassoAtual(outro), /Pedido recebido/u, `o passo da sessão C (Beta) virou Passo atual de A (veio: ${linhaDoPassoAtual(outro)})`)
      assert.match(outro, /Projeto pedido \(consulta, sem posse\): "[^"]*OBJ-C-BETA/u, 'a comparação explícita precisa seguir trazendo Beta como consulta, sem posse')
    })
  })
}

test('turno sem sessão no ciclo pede outro projeto pelo ID: a sessão viva do projeto pedido entra como consulta, nunca como Objetivo vivo', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const cwd = await pastaDoProjeto(casa, raiz, { comRegistro: true })
    const beta = join(raiz, 'Beta')
    await mkdir(beta, { recursive: true })
    await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina: maquinaDoContrato(), caminho: beta }] })
    await ativar(env, 'sessao-c-beta', beta)
    await turno(env, 'sessao-c-beta', beta, 'Meu objetivo é migrar o faturamento OBJ-C-BETA para o servidor novo.')
    for (const variante of ['ciclo', 'ciclo com relógio adiantado', 'banco']) {
      if (variante === 'banco') await semLancar('sincronização de C', () => sincronizarMissoesDuraveis(casa))
      if (variante === 'ciclo com relógio adiantado') {
        // O instante da sessão C à frente do relógio do turno (o código já prevê o relógio do banco à frente):
        // a recência sozinha não pode decidir o que é Objetivo vivo.
        const caminho = caminhoDoCiclo(casa)
        const ciclo = JSON.parse(await readFile(caminho, 'utf8'))
        const c = ciclo.sessions.find((s) => s.sessionFingerprint === digitalDe('sessao-c-beta'))
        c.lastMovementAt = c.updatedAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
        await writeFile(`${caminho}.teste`, `${JSON.stringify(ciclo, null, 2)}\n`, 'utf8')
        await rename(`${caminho}.teste`, caminho)
      }
      // A sessão nova só foi ativada (a ativação não passa pelo observador) e pergunta em contextOnly: não há
      // item dela no ciclo nem no banco.
      const sessao = `sessao-nova-${variante.replace(/\s+/gu, '-')}`
      await ativar(env, sessao, cwd)
      assert.equal(await sessaoDe(casa, sessao), null, 'controle: a sessão nova não tem item no ciclo')
      const texto = contextoDe(await turno(env, sessao, cwd, 'compare com projeto-beta: onde paramos no objetivo?', { contextOnly: true }))
      assert.doesNotMatch(linhaDoObjetivoVivo(texto), /OBJ-C-BETA/, `a missão da sessão C (Beta) virou Objetivo vivo de uma sessão nova de Omni (${variante}; veio: ${linhaDoObjetivoVivo(texto)})`)
      assert.match(texto, /Projeto pedido \(consulta, sem posse\): "[^"]*OBJ-C-BETA/u, `a comparação explícita precisa trazer Beta como consulta (${variante})`)
    }
  })
})

test('omni.db fora (K16): a missão dormente de A volta pelo pedido explícito do dono (K1, guarda) e uma sessão nova sem item no ciclo não recebe o pedido de B nem como último visto', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const cwd = await pastaDoProjeto(casa, raiz, { comRegistro: true })
    await montarCenario({ env, casa, cwd, sincronizar: false })
    // A fica parada há 31 dias (dormente) no ciclo local; B segue viva.
    const caminho = caminhoDoCiclo(casa)
    const ciclo = JSON.parse(await readFile(caminho, 'utf8'))
    const a = ciclo.sessions.find((s) => s.sessionFingerprint === digitalDe('sessao-a-trabalho'))
    a.lastMovementAt = a.updatedAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString()
    await writeFile(`${caminho}.teste`, `${JSON.stringify(ciclo, null, 2)}\n`, 'utf8')
    await rename(`${caminho}.teste`, caminho)
    await ativar(env, 'sessao-d-nova', cwd)
    assert.equal(await sessaoDe(casa, 'sessao-d-nova'), null, 'controle: a sessão nova não tem item no ciclo')
    const passoDaProva = new RegExp(PASSO_DA_PROVA.replace(/[()]/g, '\\$&'), 'u')
    const antes = process.env.OMNI_CASA_SEM_SQLITE
    process.env.OMNI_CASA_SEM_SQLITE = '1'
    try {
      const deA = contextoDe(await turno({ ...env, OMNI_CASA_SEM_SQLITE: '1' }, 'sessao-a-trabalho', cwd, 'consulte projeto-omni: onde paramos no objetivo?', { contextOnly: true }))
      assert.match(deA, /omni\.db das missões/u, 'controle: o turno diz que a fonte das missões está fora (K16)')
      assert.match(deA, /Último objetivo visto \(não confirmado\): "[^"]*OBJ-A-MISSAO/u, 'guarda K1: a missão dormente de A pedida explicitamente pelo dono precisa voltar (como último visto, com o banco fora)')
      assert.doesNotMatch(deA, VAZOU_PROVA, 'com o banco fora, o pedido da sessão de prova B entrou no turno de A')
      // O pedido força a rota deep: na fast, o corte do orçamento da highPriority pode esconder a linha.
      const deD = contextoDe(await turno({ ...env, OMNI_CASA_SEM_SQLITE: '1' }, 'sessao-d-nova', cwd, 'consulte projeto-omni e analise: onde paramos no objetivo?', { contextOnly: true }))
      assert.match(deD, /omni\.db das missões/u, 'controle: o turno da sessão nova diz que a fonte das missões está fora (K16)')
      assert.doesNotMatch(deD, VAZOU_PROVA, 'com o banco fora, o pedido da sessão de prova B entrou no turno de uma sessão nova (como último visto)')
      assert.doesNotMatch(deD, passoDaProva, 'com o banco fora, o passo da sessão de prova B entrou no turno de uma sessão nova')
    } finally {
      if (antes === undefined) delete process.env.OMNI_CASA_SEM_SQLITE
      else process.env.OMNI_CASA_SEM_SQLITE = antes
    }
  })
})

test('guarda: a missão de A, fechada, retomada pelo dono noutra sessão com o comando de retomada, entra como Objetivo vivo dessa sessão; o pedido de B não', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const cwd = await pastaDoProjeto(casa, raiz, { comRegistro: true })
    const { a } = await montarCenario({ env, casa, cwd, sincronizar: true })
    await semLancar('SessionEnd de A', () => tratarHook({ hook_event_name: 'SessionEnd', session_id: 'sessao-a-trabalho', cwd, reason: 'logout' }, env))
    await semLancar('sincronização do fechamento', () => sincronizarMissoesDuraveis(casa))
    assert.equal(linhaDaMissao(casa, a.missionId)?.corpo?.lease, null, 'controle: a missão de A fechada tem lease livre')
    await ativar(env, 'sessao-c-dono', cwd)
    await turno(env, 'sessao-c-dono', cwd, `retome ${a.missionId}`)
    const c = await sessaoDe(casa, 'sessao-c-dono')
    assert.equal(c?.missionId, a.missionId, 'controle: o comando de retomada adotou a missão de A')
    const retomada = contextoDe(await turno(env, 'sessao-c-dono', cwd, 'onde paramos no objetivo?'))
    semVazamento(retomada, 'missão de A retomada pelo dono')
  })
})
