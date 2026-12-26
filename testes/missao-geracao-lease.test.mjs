// EN5.5 · Missão com ID estável, projeto, geração e lease; retomada por projeto e sessão (NM06, NM60, L4;
// mestre §5). Defeito da revisão: a missão durável era uma por sessão (`mission-<uuid>`), e a sessão que
// mudava o cwd de Alfa para Beta tinha o estado de Alfa zerado; a sincronização seguinte reescrevia a
// mesma linha do omni.db com o objetivo de Beta e a missão de Alfa sumia do SQLite. Regras provadas aqui,
// pelo hook (UserPromptSubmit até o texto composto) em casa temporária, com o registro de projetos:
// - Alfa → Beta → Alfa preserva duas missões reais (objetivo, decisões, pendências, próximo passo,
//   prazo); a troca de cwd não conclui, não cancela e não reconcilia nada; a volta é retomada (mesmo ID,
//   geração 2, lease da sessão);
// - foco (caso b, portão do G5): com duas missões e checkpoints do mesmo projeto, o turno da sessão traz
//   os DELA, não os mais recentes nem os de mais palavras em comum; sem missão própria, nenhuma missão viva
//   entra sozinha (K1) e o checkpoint segue a regra do 03;
// - o estacionamento é limitado nos campos pesados; a identidade de todo projeto visitado fica e o que sai
//   segue ativo no banco, de onde volta na retomada (Trama B);
// - estado terminal não regride na loja;
// - K1: missão dormente (mais de 30 dias sem movimento) não entra sozinha; K5: SessionEnd não conclui;
//   K9: a sincronização não encerra (sincronizacao-missoes-duraveis.test.mjs); Trama A: a seleção por ID e
//   projeto vem antes do teto; Trama C (rodada 3): citar o ID é consulta; só o comando de retomada no início do
//   pedido transfere, com lease adquirido no omni.db por compare-and-set.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { gravarMissoes } from '../runtime/casa/loja-operacao.mjs'
import { caminhoDoCiclo, lerCicloOperacional, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { LIMITE_PROJETOS_ESTACIONADOS } from '../runtime/missao-projeto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { registrarCheckpoint } from '../runtime/persistencia-contexto.mjs'
import { missaoDaSessao, sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const digitalDe = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en55-missao-'))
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
  const dirs = { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta') }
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

async function checkpoint(casa, { objetivo, resumo, decisao = 'seguir o plano combinado', pendencia, at, vinculo }) {
  const registrado = await registrarCheckpoint(casa, {
    runId: `run-${digitalDe(objetivo).slice(0, 12)}`,
    task: tarefa(objetivo),
    state: { summary: resumo, decisions: [decisao], openTasks: [pendencia], eventRefs: [], artifactRefs: [], memoryRefs: [] }
  }, { at, vinculo })
  return registrado.checkpoint
}

const turno = (env, session_id, cwd, prompt, opcoes) => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
const ativar = (env, session_id, cwd) => turno(env, session_id, cwd, '/omni:omni')
const perguntar = (env, session_id, cwd, prompt) => turno(env, session_id, cwd, prompt, { contextOnly: true })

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
  const linha = comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT id, objetivo, estado, corpo, fechada_em FROM missoes WHERE id = ?').get(id), {})
  return linha ? { ...linha, corpo: JSON.parse(linha.corpo) } : null
}

const eventosDaMissao = (casa, id) => comBancoDaCasa(casa, 'omni', (db) =>
  db.prepare('SELECT tipo FROM missao_eventos WHERE missao_id = ? ORDER BY em').all(id).map((linha) => linha.tipo), {})

// Pendência viva: o hook de hoje não extrai pendência do pedido (openTasks do ciclo não tem gravador no
// turno), então o teste a põe no ciclo como um gravador poria, por rename do arquivo inteiro.
async function porPendenciaNoCiclo(casa, session_id, pendencia) {
  const caminho = caminhoDoCiclo(casa)
  const ciclo = JSON.parse(await readFile(caminho, 'utf8'))
  const sessao = ciclo.sessions.find((s) => s.sessionFingerprint === digitalDe(session_id))
  assert.ok(sessao, 'a sessão precisa existir no ciclo antes da pendência')
  sessao.openTasks = [pendencia]
  await writeFile(`${caminho}.teste`, `${JSON.stringify(ciclo, null, 2)}\n`, 'utf8')
  await rename(`${caminho}.teste`, caminho)
}

const ESTADOS_ATIVOS = new Set(['open', 'in-progress', 'blocked'])
const linhaDoObjetivoVivo = (texto) => (texto.match(/Objetivo vivo: "[^"]*"/u) ?? [''])[0]
const linhaDoObjetivoAtivo = (texto) => (texto.match(/Objetivo ativo: "[^"]*"/u) ?? [''])[0]

test('Alfa → Beta → Alfa: duas missões reais no omni.db, sem encerrar nada; a volta retoma Alfa com o mesmo ID, geração 2 e lease', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await checkpoint(casa, {
      objetivo: 'fechar o relatório MARCA-CKPT-ALFA',
      resumo: 'relatório em revisão',
      decisao: 'DEC-ALFA manter o layout antigo do relatório',
      pendencia: 'PEND-CKPT-ALFA revisar o relatório',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-muda' }
    })
    await ativar(env, 'sessao-muda', dirs.alfa)
    await turno(env, 'sessao-muda', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-ALFA da diretoria. Próximo passo: revisar a planilha ACAO-ALFA até 15/03/2030.')
    await porPendenciaNoCiclo(casa, 'sessao-muda', 'PEND-VIVA-ALFA conferir os anexos')
    const emAlfa = await sessaoDe(casa, 'sessao-muda')
    const idAlfa = `mission-${emAlfa.id.replace(/^session-/, '')}`
    const idBeta = `${idAlfa}-${digitalDe('projeto-beta').slice(0, 12)}`
    assert.equal(emAlfa.missionId, idAlfa, 'a primeira missão da sessão guarda o id de sempre (sem duplicar a linha do banco)')
    await semLancar('sincronização em Alfa', () => sincronizarMissoesDuraveis(casa))
    const alfaAntes = linhaDaMissao(casa, idAlfa)
    assert.match(alfaAntes?.objetivo ?? '', /OBJ-ALFA/, 'controle: a missão de Alfa foi ao banco')
    assert.equal(alfaAntes.corpo.generation, 1)
    assert.equal(alfaAntes.corpo.lease?.sessionId, emAlfa.id, 'controle: a missão viva carrega o lease da sessão')

    // Troca para Beta: Alfa estaciona; Beta ganha linha própria.
    await turno(env, 'sessao-muda', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-BETA para o servidor novo.')
    await semLancar('sincronização em Beta', () => sincronizarMissoesDuraveis(casa))
    const alfaEstacionada = linhaDaMissao(casa, idAlfa)
    assert.match(alfaEstacionada?.objetivo ?? '', /OBJ-ALFA/, 'a missão de Alfa foi reescrita pela de Beta: o objetivo de Alfa sumiu do omni.db')
    assert.ok(ESTADOS_ATIVOS.has(alfaEstacionada.estado), `a troca de cwd tirou Alfa do estado ativo: ${alfaEstacionada.estado}`)
    assert.equal(alfaEstacionada.fechada_em, null)
    assert.match(alfaEstacionada.corpo.nextAction ?? '', /ACAO-ALFA/, 'a próxima ação de Alfa sumiu da missão estacionada')
    assert.match(alfaEstacionada.corpo.dueAt ?? '', /^2030-03-1[45]T/, 'o prazo de Alfa sumiu da missão estacionada')
    assert.deepEqual(alfaEstacionada.corpo.openTasks, ['PEND-VIVA-ALFA conferir os anexos'], 'a pendência de Alfa sumiu da missão estacionada')
    assert.equal(alfaEstacionada.corpo.projectId, 'projeto-alfa')
    assert.equal(alfaEstacionada.corpo.lease, null, 'a missão estacionada precisa soltar o lease')
    assert.equal(alfaEstacionada.corpo.generation, 1)
    const beta = linhaDaMissao(casa, idBeta)
    assert.ok(beta, `Beta precisa de linha própria (${idBeta})`)
    assert.match(beta.objetivo, /OBJ-BETA/)
    assert.doesNotMatch(beta.objetivo, /OBJ-ALFA/)
    assert.equal(beta.corpo.projectId, 'projeto-beta')
    assert.equal(beta.corpo.generation, 1)
    assert.equal(beta.corpo.lease?.sessionId, emAlfa.id, 'a missão viva de Beta carrega o lease da sessão')
    const contextoBeta = contextoDe(await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos?'))
    assert.match(contextoBeta, /OBJ-BETA/, 'o objetivo de Beta precisa entrar no turno de Beta')
    assert.doesNotMatch(contextoBeta, /OBJ-ALFA|MARCA-CKPT-ALFA|DEC-ALFA/, 'Alfa vazou no turno de Beta')

    // Volta para Alfa: retomada.
    await turno(env, 'sessao-muda', dirs.alfa, 'onde paramos?')
    const deVolta = await sessaoDe(casa, 'sessao-muda')
    assert.equal(deVolta.missionId, idAlfa, 'a volta a Alfa precisa retomar o mesmo ID')
    assert.equal(deVolta.generation, 2, 'a retomada precisa abrir a geração seguinte')
    assert.match(deVolta.objective ?? '', /OBJ-ALFA/, 'a volta a Alfa precisa restaurar o objetivo de Alfa')
    await semLancar('sincronização de volta em Alfa', () => sincronizarMissoesDuraveis(casa))
    const alfaRetomada = linhaDaMissao(casa, idAlfa)
    assert.match(alfaRetomada?.objetivo ?? '', /OBJ-ALFA/)
    assert.equal(alfaRetomada.corpo.generation, 2, 'a missão retomada precisa ir ao banco com a geração 2')
    assert.equal(alfaRetomada.corpo.lease?.sessionId, deVolta.id, 'a missão retomada precisa ter o lease da sessão')
    assert.match(alfaRetomada.corpo.nextAction ?? '', /ACAO-ALFA/)
    assert.match(alfaRetomada.corpo.dueAt ?? '', /^2030-03-1[45]T/)
    assert.deepEqual(alfaRetomada.corpo.openTasks, ['PEND-VIVA-ALFA conferir os anexos'])
    assert.ok(ESTADOS_ATIVOS.has(alfaRetomada.estado))
    const betaDepois = linhaDaMissao(casa, idBeta)
    assert.match(betaDepois?.objetivo ?? '', /OBJ-BETA/, 'a missão de Beta não pode sumir na volta a Alfa')
    assert.ok(ESTADOS_ATIVOS.has(betaDepois.estado), `a volta a Alfa tirou Beta do estado ativo: ${betaDepois.estado}`)
    assert.equal(betaDepois.corpo.lease, null, 'Beta estacionada solta o lease')
    for (const id of [idAlfa, idBeta]) {
      const fechos = eventosDaMissao(casa, id).filter((tipo) => ['completed', 'cancelled', 'reconciled'].includes(tipo))
      assert.deepEqual(fechos, [], `a troca de cwd deixou evento de encerramento em ${id}`)
    }

    const contextoAlfa = contextoDe(await perguntar(env, 'sessao-muda', dirs.alfa, 'onde paramos?'))
    assert.match(linhaDoObjetivoVivo(contextoAlfa), /OBJ-ALFA/, 'o objetivo retomado de Alfa precisa entrar no turno de Alfa')
    assert.doesNotMatch(contextoAlfa, /OBJ-BETA/, 'Beta vazou no turno de Alfa')
    assert.match(contextoAlfa, /DEC-ALFA/, 'a decisão do checkpoint de Alfa precisa voltar no turno de Alfa')
    const contextoBetaDepois = contextoDe(await perguntar(env, 'sessao-muda', dirs.beta, 'onde paramos?'))
    assert.doesNotMatch(contextoBetaDepois, /DEC-ALFA|MARCA-CKPT-ALFA/, 'o checkpoint de Alfa apareceu no turno de Beta')
  })
})

test('foco (caso b): com duas sessões no mesmo projeto, o turno de S1 traz a missão e o checkpoint de S1, não os de S2 (mais recentes e com mais palavras em comum); K1: S3 sem missão própria NÃO recebe a missão viva de S2 (só o checkpoint, regra do 03)', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-s1', dirs.alfa)
    await turno(env, 'sessao-s1', dirs.alfa, 'Meu objetivo é fechar o relatório FOCO-S1-MISSAO da diretoria.')
    await checkpoint(casa, {
      objetivo: 'fechar o relatório FOCO-S1-CKPT',
      resumo: 'relatório em revisão',
      pendencia: 'revisar o relatório',
      at: '2026-12-20T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-s1' }
    })
    await ativar(env, 'sessao-s2', dirs.alfa)
    await turno(env, 'sessao-s2', dirs.alfa, 'Meu objetivo é migrar faturamento servidor planilha FOCO-S2-MISSAO.')
    await checkpoint(casa, {
      objetivo: 'migrar faturamento servidor planilha FOCO-S2-CKPT',
      resumo: 'faturamento servidor planilha em migração',
      pendencia: 'conferir faturamento servidor planilha',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-s2' }
    })
    await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
    const pedido = 'onde paramos com o faturamento do servidor e a planilha?'

    const s1 = contextoDe(await perguntar(env, 'sessao-s1', dirs.alfa, pedido))
    assert.match(linhaDoObjetivoVivo(s1), /FOCO-S1-MISSAO/, `foco: a missão viva de S1 precisa vencer a de S2 no turno de S1 (veio: ${linhaDoObjetivoVivo(s1) || 'nada'})`)
    assert.match(linhaDoObjetivoAtivo(s1), /FOCO-S1-CKPT/, `foco: o checkpoint de S1 precisa vencer o de S2 no turno de S1 (veio: ${linhaDoObjetivoAtivo(s1) || 'nada'})`)
    assert.doesNotMatch(s1, /FOCO-S2-CKPT/, 'o checkpoint de S2 entrou no turno de S1')

    // EN5.5 (K1): S3 é nova em Alfa e não tem missão nem checkpoint. Antes recebia a missão viva mais recente
    // do projeto (a de S2); agora só a missão em foco entra sozinha, e a de outra sessão não é dela. O
    // checkpoint segue a regra do 03 (sem checkpoint próprio, vale o mais recente do projeto).
    await ativar(env, 'sessao-s3', dirs.alfa)
    const s3 = contextoDe(await perguntar(env, 'sessao-s3', dirs.alfa, pedido))
    assert.doesNotMatch(s3, /Objetivo vivo: "[^"]*FOCO-S2-MISSAO/u, `K1: a missão viva de S2 entrou sozinha no turno de S3 (veio: ${linhaDoObjetivoVivo(s3) || 'nada'})`)
    assert.doesNotMatch(s3, /Objetivo vivo: "[^"]*FOCO-S1-MISSAO/u, 'K1: a missão viva de S1 entrou sozinha no turno de S3')
    assert.match(linhaDoObjetivoAtivo(s3), /FOCO-S2-CKPT/, `controle: sem checkpoint próprio, S3 recebe o de hoje (veio: ${linhaDoObjetivoAtivo(s3) || 'nada'})`)
  })
})

test('foco confere o projeto: o checkpoint da própria sessão SEM projeto não fica em foco no turno de Alfa; vale o mais recente de Alfa', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-s1', dirs.alfa)
    await checkpoint(casa, {
      objetivo: 'organizar as notas FOCO-S1-SEMPROJ',
      resumo: 'notas em ordem',
      pendencia: 'arquivar as notas',
      at: '2026-12-20T10:00:00.000Z',
      vinculo: { sessionId: 'sessao-s1' }
    })
    await checkpoint(casa, {
      objetivo: 'fechar o balanço FOCO-S2-ALFA',
      resumo: 'balanço em revisão',
      pendencia: 'revisar o balanço',
      at: '2026-12-22T10:00:00.000Z',
      vinculo: { projectId: 'projeto-alfa', sessionId: 'sessao-s2' }
    })
    const s1 = contextoDe(await perguntar(env, 'sessao-s1', dirs.alfa, 'onde paramos?'))
    assert.match(linhaDoObjetivoAtivo(s1), /FOCO-S2-ALFA/, `o checkpoint de S1 sem projeto ficou em foco no turno de Alfa (veio: ${linhaDoObjetivoAtivo(s1) || 'nada'})`)
  })
})

// EN5.5 (B): o limite passou a valer só para os campos pesados. O estacionado há mais tempo fica com a
// identidade (ID, geração), sem objetivo nem pendências, que estão no banco.
test('estacionamento limitado: depois de passar por mais projetos que o limite, o mais antigo perde só os campos pesados, segue ativo no banco e nada é encerrado', async () => {
  await comCasa(async ({ casa }) => {
    const total = LIMITE_PROJETOS_ESTACIONADOS + 2
    const projetos = Array.from({ length: total }, (_, i) => `projeto-p${String(i).padStart(2, '0')}`)
    const ids = []
    for (const [i, projectId] of projetos.entries()) {
      const at = new Date(Date.UTC(2026, 11, 1, 10, i)).toISOString()
      await semLancar(`evento em ${projectId}`, () => observarEvento(casa, {
        eventType: 'user-prompt', sessionId: 'sessao-viajante', summary: `passo em ${projectId}`,
        objective: `cuidar do ${projectId} OBJ-${i}`, projectId, projectState: 'resolvido', evidenceId: `ev-${i}`
      }, { at }))
      ids.push((await sessaoDe(casa, 'sessao-viajante')).missionId)
      await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa, { agora: '2026-12-02T00:00:00.000Z' }))
    }
    const sessao = await sessaoDe(casa, 'sessao-viajante')
    const inteiros = Object.entries(sessao.parkedProjects).filter(([, item]) => item.leve !== true)
    assert.equal(inteiros.length, LIMITE_PROJETOS_ESTACIONADOS, 'o estacionamento inteiro passou do limite')
    assert.equal(sessao.parkedProjects[projetos[0]]?.leve, true, 'o estacionado há mais tempo precisa ficar só com a identidade')
    assert.equal(sessao.parkedProjects[projetos[0]]?.missionId, ids[0], 'a identidade do descartado precisa guardar o ID')
    assert.equal(sessao.parkedProjects[projetos[0]]?.objective, undefined, 'o descartado não pode levar os campos pesados no arquivo do ciclo')
    assert.equal(new Set(ids).size, total, 'cada projeto precisa de missão com ID próprio')
    const sync = await semLancar('sincronização final', () => sincronizarMissoesDuraveis(casa, { agora: '2026-12-02T00:00:00.000Z' }))
    assert.equal(sync.candidatas, 0, 'o estacionamento virou candidata a encerramento')
    for (const [i, id] of ids.entries()) {
      const linha = linhaDaMissao(casa, id)
      assert.ok(linha && ESTADOS_ATIVOS.has(linha.estado), `a missão de ${projetos[i]} saiu do estado ativo: ${linha?.estado}`)
      assert.match(linha.objetivo, new RegExp(`OBJ-${i}$`))
      assert.deepEqual(eventosDaMissao(casa, id).filter((tipo) => ['completed', 'cancelled', 'reconciled'].includes(tipo)), [])
    }
  })
})

test('estado terminal não regride: missão concluída no banco não volta a ativa nem troca de terminal por gravação mais nova', async () => {
  await comCasa(async ({ casa }) => {
    const base = { id: 'mission-terminal', objective: 'missão que terminou', priority: 70, payload: {}, createdAt: '2026-12-01T10:00:00.000Z' }
    const gravar = (missao) => comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, [{ ...base, ...missao }], { maquina: 'maquina-teste' }), {})
    assert.deepEqual(gravar({ state: 'completed', updatedAt: '2026-12-02T10:00:00.000Z', closedAt: '2026-12-02T10:00:00.000Z' }), { aplicadas: 1, duplicadas: 0, invalidas: 0, conflitos: 0 })
    assert.deepEqual(gravar({ state: 'in-progress', updatedAt: '2026-12-03T10:00:00.000Z', closedAt: null }), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 }, 'gravação mais nova e ativa reabriu a missão concluída')
    assert.deepEqual(gravar({ state: 'cancelled', updatedAt: '2026-12-04T10:00:00.000Z', closedAt: '2026-12-04T10:00:00.000Z' }), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 }, 'gravação mais nova trocou o terminal')
    const linha = linhaDaMissao(casa, 'mission-terminal')
    assert.equal(linha.estado, 'completed', 'o estado terminal no banco regrediu')
    assert.equal(linha.fechada_em, '2026-12-02T10:00:00.000Z')
    assert.deepEqual(eventosDaMissao(casa, 'mission-terminal'), ['completed'], 'a gravação recusada não pode deixar evento')
    // A mesma missão terminal com payload mais novo e o mesmo estado continua aceita.
    assert.deepEqual(gravar({ state: 'completed', payload: { nota: 'fecho conferido' }, updatedAt: '2026-12-05T10:00:00.000Z', closedAt: '2026-12-05T10:00:00.000Z' }), { aplicadas: 1, duplicadas: 0, invalidas: 0, conflitos: 0 })
  })
})

test('retomada imediata (foco sem esperar a varredura): de volta a Alfa, a missão da própria sessão vence a mais recente de outra sessão; EN5.5b: a volta já adquire o lease no banco, sem esperar a varredura', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-volta', dirs.alfa)
    await turno(env, 'sessao-volta', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-VOLTA-ALFA da diretoria.')
    await semLancar('sincronização em Alfa', () => sincronizarMissoesDuraveis(casa))
    await turno(env, 'sessao-volta', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-VOLTA-BETA para o servidor novo.')
    await semLancar('sincronização em Beta', () => sincronizarMissoesDuraveis(casa))
    // Outra sessão trabalha em Alfa depois: a missão dela é a mais recente do projeto e tem o lease dela.
    await ativar(env, 'sessao-outra', dirs.alfa)
    await turno(env, 'sessao-outra', dirs.alfa, 'Meu objetivo é revisar o orçamento OBJ-OUTRA-ALFA do trimestre.')
    await semLancar('sincronização da outra sessão', () => sincronizarMissoesDuraveis(casa))
    const sessao = await sessaoDe(casa, 'sessao-volta')
    const idAlfa = `mission-${sessao.id.replace(/^session-/, '')}`
    assert.equal(linhaDaMissao(casa, idAlfa)?.corpo?.lease, null, 'controle: no banco, Alfa estacionada está sem lease')
    assert.equal(sessao.projectId, 'projeto-beta', 'controle: a sessão ainda está em Beta no ciclo local')

    // 1) Primeiro turno de volta: o contexto é montado antes de o evento chegar ao ciclo (sessão ainda em Beta).
    const primeiro = contextoDe(await perguntar(env, 'sessao-volta', dirs.alfa, 'onde paramos?'))
    assert.match(linhaDoObjetivoVivo(primeiro), /OBJ-VOLTA-ALFA/, `primeiro turno de volta: a missão estacionada da própria sessão precisa vencer (veio: ${linhaDoObjetivoVivo(primeiro)})`)

    // 2) Sessão já de volta no ciclo, varredura ainda não rodou. EN5.5b: a volta adquiriu o lease no omni.db
    // (compare-and-set) antes de a sessão local assumir geração e lease.
    await turno(env, 'sessao-volta', dirs.alfa, 'onde paramos?')
    const naVolta = linhaDaMissao(casa, idAlfa)
    assert.equal(naVolta?.corpo?.lease?.sessionId, sessao.id, 'EN5.5b: a volta a Alfa não adquiriu o lease no banco antes da varredura')
    assert.equal(naVolta.corpo.generation, 2, 'EN5.5b: a geração da volta precisa estar no banco, não só no ciclo local')
    assert.equal((await sessaoDe(casa, 'sessao-volta')).generation, 2, 'a sessão local precisa ter a geração que o banco gravou')
    const segundo = contextoDe(await perguntar(env, 'sessao-volta', dirs.alfa, 'onde paramos?'))
    assert.match(linhaDoObjetivoVivo(segundo), /OBJ-VOLTA-ALFA/, `antes da varredura: a missão retomada da própria sessão precisa vencer (veio: ${linhaDoObjetivoVivo(segundo)})`)

    // Controle: para a outra sessão, a missão dela continua sendo a do foco.
    const daOutra = contextoDe(await perguntar(env, 'sessao-outra', dirs.alfa, 'onde paramos?'))
    assert.match(linhaDoObjetivoVivo(daOutra), /OBJ-OUTRA-ALFA/, `controle: a outra sessão precisa receber a missão dela (veio: ${linhaDoObjetivoVivo(daOutra)})`)
  })
})

// ---------------------------------------------------------------------------------------------------
// EN5.5 · K1, K5, K9 do plano 05 e a revisão da Trama no #63 (A, B, C).

const DIA_MS = 86_400_000

// Envelhece a sessão no ciclo (último movimento e última gravação) como o tempo faria, por rename do
// arquivo inteiro. Datas relativas ao relógio de agora: o teste não envelhece.
async function envelhecerSessao(casa, session_id, dias) {
  const caminho = caminhoDoCiclo(casa)
  const ciclo = JSON.parse(await readFile(caminho, 'utf8'))
  const sessao = ciclo.sessions.find((s) => s.sessionFingerprint === digitalDe(session_id))
  assert.ok(sessao, 'a sessão precisa existir no ciclo antes de envelhecer')
  const quando = new Date(Date.now() - dias * DIA_MS).toISOString()
  sessao.lastMovementAt = quando
  sessao.updatedAt = quando
  await writeFile(`${caminho}.teste`, `${JSON.stringify(ciclo, null, 2)}\n`, 'utf8')
  await rename(`${caminho}.teste`, caminho)
  return quando
}

test('K1: a missão da própria sessão, em foco, sem movimento há mais de 30 dias não entra sozinha no turno; com 29 dias entra', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-dorme', dirs.alfa)
    await turno(env, 'sessao-dorme', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-DORME da diretoria.')
    const pedido = 'onde paramos com o relatório da diretoria?'
    const casos = [[31, false], [30 + 1 / 24, false], [29, true]]
    for (const [dias, entra] of casos) {
      const quando = await envelhecerSessao(casa, 'sessao-dorme', dias)
      const sync = await semLancar(`sincronização com ${dias} dias`, () => sincronizarMissoesDuraveis(casa))
      assert.equal(sync.aplicadas, 1, `controle: a missão envelhecida (${dias} dias) precisa chegar ao banco`)
      const sessao = await sessaoDe(casa, 'sessao-dorme')
      assert.equal(linhaDaMissao(casa, sessao.missionId)?.corpo?.lastMovementAt, quando, 'controle: o banco guarda o último movimento')
      const vivo = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-dorme', dirs.alfa, pedido)))
      if (entra) assert.match(vivo, /OBJ-DORME/, `com ${dias} dias sem movimento a missão em foco precisa entrar (veio: ${vivo || 'nada'})`)
      else assert.doesNotMatch(vivo, /OBJ-DORME/, `K1: missão parada há ${dias} dias entrou sozinha no turno`)
    }
    // A sessão parada volta a trabalhar: o ciclo local anda no turno, o banco só na varredura. Sem varredura no
    // meio, a missão viva da própria sessão já não é dormente (o movimento mais recente vale).
    // Sessão própria: a de cima já gravou no banco uma versão mais nova (29 dias), e a de 31 seria recusada.
    await ativar(env, 'sessao-volta-dorme', dirs.alfa)
    await turno(env, 'sessao-volta-dorme', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-DORME da diretoria.')
    const velho = await envelhecerSessao(casa, 'sessao-volta-dorme', 31)
    const syncVelha = await semLancar('sincronização da sessão parada', () => sincronizarMissoesDuraveis(casa))
    assert.ok(syncVelha.aplicadas >= 1, 'controle: a missão parada há 31 dias chegou ao banco')
    await turno(env, 'sessao-volta-dorme', dirs.alfa, 'voltei, vamos continuar o relatório da diretoria')
    const deVolta = await sessaoDe(casa, 'sessao-volta-dorme')
    assert.equal(linhaDaMissao(casa, deVolta.missionId)?.corpo?.lastMovementAt, velho, 'controle: a varredura ainda não levou o movimento novo ao banco')
    assert.notEqual(deVolta.lastMovementAt, velho, 'controle: o turno moveu a sessão no ciclo local')
    const voltou = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-volta-dorme', dirs.alfa, pedido)))
    assert.match(voltou, /OBJ-DORME/, `K1: a sessão voltou a trabalhar e a missão dela seguiu dormente até a varredura (veio: ${voltou || 'nada'})`)
  })
})

test('K5: SessionEnd não conclui a missão; ela segue em andamento (ou bloqueada, se aguardava o dono), sem fechada_em, sem lease e sem evento completed', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    const fim = (session_id, reason) => semLancar(`SessionEnd de ${session_id}`, () => tratarHook({ hook_event_name: 'SessionEnd', session_id, cwd: dirs.alfa, reason }, env))
    // Em andamento: fecha e sincroniza; a linha tinha o lease da sessão antes do fechamento.
    await ativar(env, 'sessao-fecha', dirs.alfa)
    await turno(env, 'sessao-fecha', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-K5 da diretoria.')
    await semLancar('sincronização antes do fim', () => sincronizarMissoesDuraveis(casa))
    const aberta = await sessaoDe(casa, 'sessao-fecha')
    assert.equal(linhaDaMissao(casa, aberta.missionId)?.corpo?.lease?.sessionId, aberta.id, 'controle: antes do fim a missão tem o lease da sessão')
    await fim('sessao-fecha', 'logout')
    assert.equal((await sessaoDe(casa, 'sessao-fecha')).state, 'closed', 'controle: o SessionEnd chegou ao ciclo')
    const sync = await semLancar('sincronização depois do fim', () => sincronizarMissoesDuraveis(casa))
    assert.equal(sync.invalidas, 0, 'a missão da sessão fechada saiu inválida para a loja')
    const fechada = linhaDaMissao(casa, aberta.missionId)
    assert.equal(fechada?.estado, 'in-progress', `K5: fechar a sessão mudou a missão para ${fechada?.estado}`)
    assert.equal(fechada.fechada_em, null, 'K5: fechar a sessão preencheu fechada_em')
    assert.equal(fechada.corpo.lease, null, 'a sessão fechada precisa soltar o lease')
    assert.deepEqual(eventosDaMissao(casa, aberta.missionId).filter((tipo) => ['completed', 'cancelled', 'reconciled'].includes(tipo)), [], 'K5: fechar a sessão deixou evento de encerramento')

    // Aguardando o dono (Stop) e depois fechada, duas vezes: bloqueada.
    await ativar(env, 'sessao-espera', dirs.alfa)
    await turno(env, 'sessao-espera', dirs.alfa, 'Meu objetivo é migrar o faturamento OBJ-K5-ESPERA para o servidor novo.')
    await semLancar('Stop', () => observarEvento(casa, { eventType: 'stop', sessionId: 'sessao-espera', summary: 'parada' }))
    await fim('sessao-espera', 'logout')
    await fim('sessao-espera', 'other')
    const espera = await sessaoDe(casa, 'sessao-espera')
    assert.equal(espera.stateBeforeClose, 'waiting-user', 'o segundo SessionEnd apagou o estado de antes do fechamento')
    await semLancar('sincronização da espera', () => sincronizarMissoesDuraveis(casa))
    const bloqueada = linhaDaMissao(casa, espera.missionId)
    assert.equal(bloqueada?.estado, 'blocked', `K5: a missão que aguardava o dono foi gravada como ${bloqueada?.estado}`)
    assert.equal(bloqueada.fechada_em, null)
    assert.equal(bloqueada.corpo.lease, null)
    assert.deepEqual(eventosDaMissao(casa, espera.missionId).filter((tipo) => ['completed', 'cancelled', 'reconciled'].includes(tipo)), [])

    // Sessão legada já fechada, sem o estado de antes: em andamento.
    const legada = missaoDaSessao({ ...espera, stateBeforeClose: undefined })
    assert.equal(legada.state, 'in-progress', 'a sessão legada fechada precisa ir como em andamento')
    assert.equal(legada.closedAt, null)
    assert.equal(legada.payload.lease, null)
  })
})

test('Trama A: com mais de 20 missões ativas de outros projetos, mais novas e de prioridade maior, a missão própria mais antiga entra como Objetivo vivo', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-antiga', dirs.alfa)
    await turno(env, 'sessao-antiga', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-A-PROPRIA da diretoria.')
    await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
    // A versão mais nova da missão própria só existe no banco (como se outra máquina a gravasse): se o turno
    // a mostra, leu do banco; se o banco não a devolver, a sessão local entra no lugar com o texto antigo.
    const propria = await sessaoDe(casa, 'sessao-antiga')
    const linhaPropria = linhaDaMissao(casa, propria.missionId)
    const umMinutoDepois = new Date(Date.parse(linhaPropria.corpo.lastMovementAt) + 60_000).toISOString()
    comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, [{
      id: propria.missionId, objective: 'fechar o relatório OBJ-A-SO-NO-BANCO da diretoria', state: 'in-progress', priority: 10,
      payload: { ...linhaPropria.corpo, lastMovementAt: umMinutoDepois }, createdAt: propria.missionStartedAt, updatedAt: umMinutoDepois, closedAt: null
    }]), {})
    const agora = new Date(Date.parse(umMinutoDepois) + 60_000).toISOString()
    const alheias = Array.from({ length: 25 }, (_, i) => ({
      id: `mission-alheia-${i}`, objective: `cuidar do faturamento OBJ-ALHEIA-${i}`, state: 'in-progress', priority: 99,
      payload: { sessionId: `session-alheia-${i}`, projectId: 'projeto-beta', lastMovementAt: agora },
      createdAt: agora, updatedAt: agora, closedAt: null
    }))
    assert.equal(comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, alheias), {}).aplicadas, 25, 'controle: as alheias foram gravadas')
    const vivo = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-antiga', dirs.alfa, 'onde paramos com o relatório?')))
    assert.match(vivo, /OBJ-A-SO-NO-BANCO/, `a missão própria do banco sumiu atrás das 20 globais (veio: ${vivo || 'nada'})`)
  })
})

test('Trama A: banco só com missões de outro projeto e sessão local nova com objetivo: o objetivo local entra', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    const agora = new Date().toISOString()
    comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, [{
      id: 'mission-so-beta', objective: 'migrar o faturamento OBJ-SO-BETA', state: 'in-progress', priority: 90,
      payload: { sessionId: 'session-beta', projectId: 'projeto-beta', lastMovementAt: agora }, createdAt: agora, updatedAt: agora, closedAt: null
    }]), {})
    await ativar(env, 'sessao-local', dirs.alfa)
    await turno(env, 'sessao-local', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-A-LOCAL da diretoria.')
    const vivo = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-local', dirs.alfa, 'onde paramos com o relatório?')))
    assert.match(vivo, /OBJ-A-LOCAL/, `o banco com missões de outro projeto engoliu a sessão local nova (veio: ${vivo || 'nada'})`)
  })
})

test('Trama B: Alfa, mais de 8 projetos e Alfa de novo, sem varredura no meio: Alfa volta com o mesmo ID legado, geração seguinte, próxima ação, prazo e pendências', async () => {
  await comCasa(async ({ casa }) => {
    const evento = (i, projectId, extra = {}) => semLancar(`evento ${i} em ${projectId}`, () => observarEvento(casa, {
      eventType: 'user-prompt', sessionId: 'sessao-volta-longe', summary: `passo ${i}`, projectId, projectState: 'resolvido', evidenceId: `ev-longe-${i}`, ...extra
    }, { at: new Date(Date.now() - (100 - i) * 60_000).toISOString() }))
    await evento(0, 'projeto-alfa', { objective: 'fechar o relatório OBJ-B-ALFA', nextAction: 'revisar a planilha ACAO-B-ALFA', dueAt: '2030-03-15T12:00:00.000Z' })
    await porPendenciaNoCiclo(casa, 'sessao-volta-longe', 'PEND-B-ALFA conferir os anexos')
    const emAlfa = await sessaoDe(casa, 'sessao-volta-longe')
    const idLegado = `mission-${emAlfa.id.replace(/^session-/, '')}`
    assert.equal(emAlfa.missionId, idLegado, 'controle: Alfa é o primeiro projeto e tem o ID legado')
    const outros = Array.from({ length: LIMITE_PROJETOS_ESTACIONADOS + 1 }, (_, i) => `projeto-q${String(i).padStart(2, '0')}`)
    for (const [i, projectId] of outros.entries()) await evento(i + 1, projectId, { objective: `cuidar do ${projectId}` })
    const longe = await sessaoDe(casa, 'sessao-volta-longe')
    assert.notEqual(longe.parkedProjects['projeto-alfa']?.objective, 'fechar o relatório OBJ-B-ALFA', 'controle: Alfa precisa ter saído do estacionamento inteiro')

    await evento(50, 'projeto-alfa')
    const deVolta = await sessaoDe(casa, 'sessao-volta-longe')
    assert.equal(deVolta.missionId, idLegado, `a volta a Alfa ganhou outro ID: ${deVolta.missionId}`)
    assert.equal(deVolta.generation, 2, 'a volta a Alfa precisa abrir a geração seguinte')
    assert.equal(deVolta.objective, 'fechar o relatório OBJ-B-ALFA', 'o objetivo de Alfa não voltou')
    assert.equal(deVolta.nextAction, 'revisar a planilha ACAO-B-ALFA', 'a próxima ação de Alfa não voltou')
    assert.equal(deVolta.dueAt, '2030-03-15T12:00:00.000Z', 'o prazo de Alfa não voltou')
    assert.deepEqual(deVolta.openTasks, ['PEND-B-ALFA conferir os anexos'], 'as pendências de Alfa não voltaram')
    await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
    const linha = linhaDaMissao(casa, idLegado)
    assert.equal(linha?.estado, 'in-progress', `Alfa precisa seguir em andamento no banco: ${linha?.estado}`)
    assert.equal(linha.corpo.generation, 2)
    assert.equal(linha.corpo.lease?.sessionId, deVolta.id)

    // Sessão gravada antes da identidade leve (estacionamento sem Alfa): a volta procura no banco a missão
    // ativa DELA para o projeto, pela sessão e pelo projeto do corpo.
    await evento(60, 'projeto-q00')
    const caminho = caminhoDoCiclo(casa)
    const ciclo = JSON.parse(await readFile(caminho, 'utf8'))
    delete ciclo.sessions.find((s) => s.sessionFingerprint === digitalDe('sessao-volta-longe')).parkedProjects['projeto-alfa']
    await writeFile(`${caminho}.teste`, `${JSON.stringify(ciclo, null, 2)}\n`, 'utf8')
    await rename(`${caminho}.teste`, caminho)
    await evento(61, 'projeto-alfa')
    const pelaSessao = await sessaoDe(casa, 'sessao-volta-longe')
    assert.equal(pelaSessao.missionId, idLegado, `sem a identidade local, a volta não achou no banco a missão da sessão: ${pelaSessao.missionId}`)
    assert.equal(pelaSessao.generation, 3)
    assert.equal(pelaSessao.objective, 'fechar o relatório OBJ-B-ALFA')
    assert.deepEqual(pelaSessao.openTasks, ['PEND-B-ALFA conferir os anexos'])
  })
})

// ---------------------------------------------------------------------------------------------------
// EN5.5 · rodada 3 (revisão da Trama no 04e6d9d): lease atômico no omni.db, terminal e banco fora, consulta
// diferente de transferência. A Trama C da rodada anterior (adoção por citação em qualquer lugar do texto,
// com lease vivo) foi substituída por estes.

// Sessão dona de uma missão de Alfa, com campos, sincronizada e fechada (K5: lease null = lease livre).
async function missaoDeAlfaComLeaseLivre(env, casa, dirs, session_id, marca) {
  await ativar(env, session_id, dirs.alfa)
  await turno(env, session_id, dirs.alfa, `Meu objetivo é fechar o relatório ${marca} da diretoria. Próximo passo: revisar a planilha ACAO-${marca} até 15/03/2030.`)
  await porPendenciaNoCiclo(casa, session_id, `PEND-${marca} conferir os anexos`)
  await semLancar('sincronização da dona', () => sincronizarMissoesDuraveis(casa))
  await semLancar(`SessionEnd de ${session_id}`, () => tratarHook({ hook_event_name: 'SessionEnd', session_id, cwd: dirs.alfa, reason: 'logout' }, env))
  await semLancar('sincronização do fechamento', () => sincronizarMissoesDuraveis(casa))
  const dona = await sessaoDe(casa, session_id)
  assert.equal(linhaDaMissao(casa, dona.missionId)?.corpo?.lease, null, 'controle: a missão da sessão fechada tem lease livre')
  return dona
}

test('rodada 3 (a): dois adotantes antes da varredura: o primeiro adquire o lease no banco; o segundo fica sem lease e sem geração; a antiga não retoma nem sobrescreve', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    const dona = await missaoDeAlfaComLeaseLivre(env, casa, dirs, 'sessao-r3-dona', 'OBJ-R3A')
    const id = dona.missionId

    await ativar(env, 'sessao-r3-um', dirs.alfa)
    await ativar(env, 'sessao-r3-dois', dirs.alfa)
    await turno(env, 'sessao-r3-um', dirs.alfa, `retome ${id}`)
    await turno(env, 'sessao-r3-dois', dirs.alfa, `retome ${id}`)
    const um = await sessaoDe(casa, 'sessao-r3-um')
    const dois = await sessaoDe(casa, 'sessao-r3-dois')
    assert.equal(um.missionId, id, 'o primeiro adotante não adotou')
    assert.equal(um.generation, 2)
    assert.equal(um.lease?.sessionId, um.id)
    assert.deepEqual(um.openTasks, ['PEND-OBJ-R3A conferir os anexos'], 'as pendências da missão adotada não vieram')
    const noBanco = linhaDaMissao(casa, id)
    assert.equal(noBanco?.corpo?.generation, 2, 'a adoção precisa gravar a geração no banco antes da varredura')
    assert.equal(noBanco.corpo.lease?.sessionId, um.id, 'a adoção precisa gravar o lease no banco antes da varredura')
    assert.notEqual(dois.missionId, id, 'o segundo adotante tomou a missão com o lease vivo do primeiro')
    assert.equal(dois.generation, 1, 'o segundo adotante ficou com geração local da missão alheia')
    assert.equal(dois.lease?.sessionId, dois.id, 'o segundo adotante ficou com lease alheio')
    assert.doesNotMatch(dois.objective ?? '', /OBJ-R3A/, 'o segundo adotante recebeu os campos da missão')

    // A dona antiga volta a trabalhar (sessão retomada): não retoma a missão adotada e não sobrescreve.
    await turno(env, 'sessao-r3-dona', dirs.alfa, 'Meu objetivo é reescrever o relatório OBJ-R3A-SOBRESCRITA inteiro.')
    await semLancar('sincronização depois dos dois', () => sincronizarMissoesDuraveis(casa))
    const depois = linhaDaMissao(casa, id)
    assert.match(depois?.objetivo ?? '', /OBJ-R3A da diretoria/, `a sessão antiga ou o segundo adotante sobrescreveu a missão: ${depois?.objetivo}`)
    assert.equal(depois.corpo.generation, 2)
    assert.equal(depois.corpo.lease?.sessionId, um.id)
    const daDona = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-r3-dona', dirs.alfa, 'onde paramos com o relatório?')))
    assert.doesNotMatch(daDona, /OBJ-R3A da diretoria/, `a sessão antiga ainda pôs a missão adotada em foco (veio: ${daDona})`)
    // EN5.5b (item 7): a sessão antiga, ao conferir a posse no pedido, abriu missão própria; o objetivo que o
    // dono declarou nela vai para a missão nova, nunca para a adotada.
    const donaDepois = await sessaoDe(casa, 'sessao-r3-dona')
    assert.notEqual(donaDepois.missionId, id, 'a sessão que perdeu o lease seguiu com o ID da missão adotada')
    assert.equal(donaDepois.lostMissions?.at(-1)?.missionId, id, 'a perda do lease não ficou registrada na sessão')
    assert.match(linhaDaMissao(casa, donaDepois.missionId)?.objetivo ?? '', /OBJ-R3A-SOBRESCRITA/, 'o objetivo declarado depois da perda precisa ir para a missão própria')

    // Dona que estacionou (lease null) e outra sessão adotou: na volta a Alfa, a dona não a retoma.
    await ativar(env, 'sessao-r3-viaja', dirs.alfa)
    await turno(env, 'sessao-r3-viaja', dirs.alfa, 'Meu objetivo é fechar o balanço OBJ-R3V do trimestre.')
    const viaja = await sessaoDe(casa, 'sessao-r3-viaja')
    await turno(env, 'sessao-r3-viaja', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-R3V-BETA para o servidor novo.')
    await semLancar('sincronização da viagem', () => sincronizarMissoesDuraveis(casa))
    assert.equal(linhaDaMissao(casa, viaja.missionId)?.corpo?.lease, null, 'controle: a estacionada tem lease livre')
    await ativar(env, 'sessao-r3-tres', dirs.alfa)
    await turno(env, 'sessao-r3-tres', dirs.alfa, `retome ${viaja.missionId}`)
    assert.equal((await sessaoDe(casa, 'sessao-r3-tres')).missionId, viaja.missionId, 'controle: a missão estacionada foi adotada')
    await turno(env, 'sessao-r3-viaja', dirs.alfa, 'onde paramos?')
    const deVolta = await sessaoDe(casa, 'sessao-r3-viaja')
    assert.notEqual(deVolta.missionId, viaja.missionId, 'a dona retomou na volta a missão adotada por outra')
    assert.doesNotMatch(deVolta.objective ?? '', /OBJ-R3V do/, 'a dona trouxe de volta os campos da missão adotada por outra')
    await semLancar('sincronização da volta', () => sincronizarMissoesDuraveis(casa))
    assert.equal(linhaDaMissao(casa, viaja.missionId)?.corpo?.lease?.sessionId, (await sessaoDe(casa, 'sessao-r3-tres')).id, 'a volta da dona tomou o lease de volta')
  })
})

test('EN5.5b (antes rodada 3 a, corrida residual): intercalar volta e adoção: a volta adquire o lease no banco antes da varredura; a adoção seguinte é recusada, vira vínculo sem escrita, e há uma só posse', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-r3-corre', dirs.alfa)
    await turno(env, 'sessao-r3-corre', dirs.alfa, 'Meu objetivo é fechar o inventário OBJ-R3C do almoxarifado.')
    const corre = await sessaoDe(casa, 'sessao-r3-corre')
    await turno(env, 'sessao-r3-corre', dirs.beta, 'Meu objetivo é migrar o cadastro OBJ-R3C-BETA para o servidor novo.')
    await semLancar('sincronização da viagem', () => sincronizarMissoesDuraveis(casa))
    assert.equal(linhaDaMissao(casa, corre.missionId)?.corpo?.lease, null, 'controle: a estacionada tem lease livre no banco')
    // Volta a Alfa sem varredura: antes, a geração 2 e o lease existiam só no ciclo local (a janela da corrida).
    await turno(env, 'sessao-r3-corre', dirs.alfa, 'voltando ao inventário')
    const deVolta = await sessaoDe(casa, 'sessao-r3-corre')
    assert.equal(deVolta.missionId, corre.missionId, 'controle: a volta retomou a missão de Alfa')
    assert.equal(deVolta.generation, 2)
    const naVolta = linhaDaMissao(casa, corre.missionId)
    assert.equal(naVolta?.corpo?.generation, 2, 'a volta não gravou a geração no banco: a janela da corrida segue aberta')
    assert.equal(naVolta.corpo.lease?.sessionId, deVolta.id, 'a volta não adquiriu o lease no banco antes da varredura')
    await ativar(env, 'sessao-r3-ganha', dirs.alfa)
    await turno(env, 'sessao-r3-ganha', dirs.alfa, `retome ${corre.missionId}`)
    const ganha = await sessaoDe(casa, 'sessao-r3-ganha')
    assert.notEqual(ganha.missionId, corre.missionId, 'a outra sessão adotou a missão cujo lease a dona acabou de adquirir: posse dupla')
    const depoisDaAdocao = linhaDaMissao(casa, corre.missionId)
    assert.equal(depoisDaAdocao?.corpo?.lease?.sessionId, deVolta.id, 'a adoção recusada mexeu no lease')
    assert.equal(depoisDaAdocao.corpo.generation, 2, 'a adoção recusada mexeu na geração')
    // K4: a adoção recusada por lease vivo vira vínculo: a sessão entra na lista, sem lease e sem escrita.
    const vinculadas = (depoisDaAdocao.corpo.linkedSessions ?? []).map((item) => item.sessionId)
    assert.ok(vinculadas.includes(ganha.id), `K4: a sessão que pediu a missão com lease vivo não ficou vinculada (vinculadas: ${vinculadas.join(', ')})`)
    assert.ok(vinculadas.includes(deVolta.id), 'K4: a dona do lease não está entre as sessões vinculadas')
    assert.deepEqual(ganha.linkedMissions, [corre.missionId], 'K4: o vínculo não ficou na sessão local')
    const daDona = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-r3-corre', dirs.alfa, 'onde paramos com o inventário?')))
    assert.match(daDona, /OBJ-R3C do/, `a dona, com o lease, perdeu a missão do turno (veio: ${daDona || 'nada'})`)
    await semLancar('sincronização depois da corrida', () => sincronizarMissoesDuraveis(casa))
    const depois = linhaDaMissao(casa, corre.missionId)
    assert.equal(depois?.corpo?.lease?.sessionId, deVolta.id, 'a varredura trocou o dono do lease')
    assert.match(depois?.objetivo ?? '', /OBJ-R3C do/)
    assert.ok((depois.corpo.linkedSessions ?? []).some((item) => item.sessionId === ganha.id), 'K4: a gravação inteira da dona apagou o vínculo da outra sessão')
  })
})

test('rodada 3 (a): lease vivo não é tomado sem entrega; o comando vira só consulta', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-r3-viva', dirs.alfa)
    await turno(env, 'sessao-r3-viva', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-R3VIVA da diretoria.')
    await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
    const viva = await sessaoDe(casa, 'sessao-r3-viva')
    await ativar(env, 'sessao-r3-quer', dirs.alfa)
    await turno(env, 'sessao-r3-quer', dirs.alfa, `retome ${viva.missionId}`)
    const quer = await sessaoDe(casa, 'sessao-r3-quer')
    assert.notEqual(quer.missionId, viva.missionId, 'a missão com lease vivo foi tomada sem entrega')
    assert.equal(linhaDaMissao(casa, viva.missionId)?.corpo?.lease?.sessionId, viva.id, 'o lease vivo mudou de dono')
    assert.equal(linhaDaMissao(casa, viva.missionId)?.corpo?.generation, 1)
    const consulta = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-r3-quer', dirs.alfa, `onde paramos com a ${viva.missionId}?`)))
    assert.match(consulta, /OBJ-R3VIVA/, `a missão citada precisa entrar como consulta (veio: ${consulta || 'nada'})`)
  })
})

test('rodada 3 (c): citar é consulta; só o comando no início transfere: negação e citação no meio não adotam; o comando adota com lease livre; outro projeto e ID parecido não', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    const dona = await missaoDeAlfaComLeaseLivre(env, casa, dirs, 'sessao-r3c-dona', 'OBJ-R3C')
    const id = dona.missionId
    await ativar(env, 'sessao-r3c-beta', dirs.beta)
    await turno(env, 'sessao-r3c-beta', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-R3C-BETA para o servidor novo.')
    await semLancar('sincronização de Beta', () => sincronizarMissoesDuraveis(casa))
    const idBeta = (await sessaoDe(casa, 'sessao-r3c-beta')).missionId
    const intacta = () => {
      const linha = linhaDaMissao(casa, id)
      assert.equal(linha?.corpo?.generation, 1, 'a citação mudou a geração no banco')
      assert.equal(linha.corpo.lease, null, 'a citação tomou o lease no banco')
    }

    await ativar(env, 'sessao-r3c-nega', dirs.alfa)
    await turno(env, 'sessao-r3c-nega', dirs.alfa, `não retome ${id}`)
    const nega = await sessaoDe(casa, 'sessao-r3c-nega')
    assert.notEqual(nega.missionId, id, '"não retome" adotou a missão')
    assert.equal(nega.generation, 1)
    intacta()

    await ativar(env, 'sessao-r3c-meio', dirs.alfa)
    await turno(env, 'sessao-r3c-meio', dirs.alfa, `quero saber como está a ${id} antes de seguir`)
    const meio = await sessaoDe(casa, 'sessao-r3c-meio')
    assert.notEqual(meio.missionId, id, 'a citação no meio do texto adotou a missão')
    intacta()
    const consulta = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-r3c-meio', dirs.alfa, `onde paramos com a ${id}?`)))
    assert.match(consulta, /OBJ-R3C da diretoria/, `a citação precisa entrar como consulta no turno (veio: ${consulta || 'nada'})`)
    assert.equal((await sessaoDe(casa, 'sessao-r3c-meio')).missionId, meio.missionId, 'a consulta mudou a sessão')
    intacta()

    await ativar(env, 'sessao-r3c-quase', dirs.alfa)
    await turno(env, 'sessao-r3c-quase', dirs.alfa, `retome ${id}0`)
    assert.notEqual((await sessaoDe(casa, 'sessao-r3c-quase')).missionId, id, 'ID parecido adotou a missão')
    await ativar(env, 'sessao-r3c-outro', dirs.alfa)
    await turno(env, 'sessao-r3c-outro', dirs.alfa, `retome ${idBeta}`)
    assert.notEqual((await sessaoDe(casa, 'sessao-r3c-outro')).missionId, idBeta, 'C4: a missão de Beta foi adotada numa sessão de Alfa')
    assert.doesNotMatch(contextoDe(await perguntar(env, 'sessao-r3c-outro', dirs.alfa, `onde paramos com a ${idBeta}?`)), /OBJ-R3C-BETA/, 'C4: a missão de Beta entrou como consulta no turno de Alfa')
    intacta()

    await ativar(env, 'sessao-r3c-cmd', dirs.alfa)
    await turno(env, 'sessao-r3c-cmd', dirs.alfa, `retome ${id}`)
    const cmd = await sessaoDe(casa, 'sessao-r3c-cmd')
    assert.equal(cmd.missionId, id, 'o comando no início do pedido não adotou a missão de lease livre')
    assert.equal(cmd.generation, 2)
    assert.match(cmd.objective ?? '', /OBJ-R3C/)
    assert.match(cmd.nextAction ?? '', /ACAO-OBJ-R3C/)
    assert.match(cmd.dueAt ?? '', /^2030-03-1[45]T/)
    assert.equal(linhaDaMissao(casa, id)?.corpo?.lease?.sessionId, cmd.id)
  })
})

test('rodada 3 (b): missão terminal no SQLite com ciclo ativo não entra no turno pela cópia local, e a volta ao projeto não a retoma nem reabre', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarDoisProjetos(casa, raiz)
    await ativar(env, 'sessao-r3-fim', dirs.alfa)
    await turno(env, 'sessao-r3-fim', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-R3T da diretoria.')
    await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
    const sessao = await sessaoDe(casa, 'sessao-r3-fim')
    const linha = linhaDaMissao(casa, sessao.missionId)
    const concluidaEm = new Date(Date.parse(linha.corpo.lastMovementAt) + 60_000).toISOString()
    const conclusao = comBancoDaCasa(casa, 'omni', (db) => gravarMissoes(db, [{
      id: sessao.missionId, objective: linha.objetivo, state: 'completed', priority: 70, payload: { ...linha.corpo, lease: null },
      createdAt: sessao.missionStartedAt, updatedAt: concluidaEm, closedAt: concluidaEm
    }]), {})
    assert.equal(conclusao.aplicadas, 1, 'controle: o dono concluiu a missão no banco')
    const antes = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-r3-fim', dirs.alfa, 'onde paramos com o relatório?')))
    assert.doesNotMatch(antes, /OBJ-R3T/, `a missão concluída no banco entrou pela cópia local do ciclo (veio: ${antes})`)

    await turno(env, 'sessao-r3-fim', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-R3T-BETA para o servidor novo.')
    await turno(env, 'sessao-r3-fim', dirs.alfa, 'onde paramos?')
    const deVolta = await sessaoDe(casa, 'sessao-r3-fim')
    assert.notEqual(deVolta.missionId, sessao.missionId, 'a volta a Alfa retomou a missão concluída')
    assert.doesNotMatch(deVolta.objective ?? '', /OBJ-R3T da/, 'a volta a Alfa trouxe os campos da missão concluída')
    await semLancar('sincronização da volta', () => sincronizarMissoesDuraveis(casa))
    const depois = linhaDaMissao(casa, sessao.missionId)
    assert.equal(depois?.estado, 'completed', `a missão concluída foi reaberta: ${depois?.estado}`)
    assert.equal(depois.fechada_em, concluidaEm)
    const turnoDepois = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-r3-fim', dirs.alfa, 'onde paramos com o relatório?')))
    assert.doesNotMatch(turnoDepois, /OBJ-R3T da/, 'a missão concluída voltou ao turno depois da volta')
  })
})

test('rodada 3 (b): banco fora na volta a projeto leve: identidade conservada, nada gravado por cima; com o banco de volta, a missão é recuperada inteira', async () => {
  await comCasa(async ({ casa }) => {
    const evento = (i, projectId, extra = {}) => semLancar(`evento ${i} em ${projectId}`, () => observarEvento(casa, {
      eventType: 'user-prompt', sessionId: 'sessao-r3-fora', summary: `passo ${i}`, projectId, projectState: 'resolvido', evidenceId: `ev-fora-${i}`, ...extra
    }, { at: new Date(Date.now() - (100 - i) * 60_000).toISOString() }))
    await evento(0, 'projeto-alfa', { objective: 'fechar o relatório OBJ-R3F', nextAction: 'revisar a planilha ACAO-R3F', dueAt: '2030-03-15T12:00:00.000Z' })
    await porPendenciaNoCiclo(casa, 'sessao-r3-fora', 'PEND-R3F conferir os anexos')
    const id = (await sessaoDe(casa, 'sessao-r3-fora')).missionId
    for (let i = 1; i <= LIMITE_PROJETOS_ESTACIONADOS + 1; i += 1) await evento(i, `projeto-f${String(i).padStart(2, '0')}`, { objective: `cuidar do projeto ${i}` })
    assert.equal((await sessaoDe(casa, 'sessao-r3-fora')).parkedProjects['projeto-alfa']?.leve, true, 'controle: Alfa ficou só com a identidade')
    const duravel = linhaDaMissao(casa, id)
    assert.match(duravel?.objetivo ?? '', /OBJ-R3F/, 'controle: a missão de Alfa está no banco')

    const antes = process.env.OMNI_CASA_SEM_SQLITE
    process.env.OMNI_CASA_SEM_SQLITE = '1'
    try {
      await evento(50, 'projeto-alfa')
      await evento(51, 'projeto-alfa', { objectiveFallback: 'pedido no meio da queda do banco' })
    } finally {
      if (antes === undefined) delete process.env.OMNI_CASA_SEM_SQLITE
      else process.env.OMNI_CASA_SEM_SQLITE = antes
    }
    const pendente = await sessaoDe(casa, 'sessao-r3-fora')
    assert.equal(pendente.missionId, id, 'o banco fora fez a volta perder a identidade de Alfa')
    assert.equal(pendente.recoveryPending?.missionId, id, 'a recuperação precisa ficar pendente com o banco fora')
    assert.equal(pendente.objective, null, 'o pedido no meio da queda virou objetivo por cima da missão a recuperar')
    await semLancar('sincronização com o banco de volta, antes da nova leitura', () => sincronizarMissoesDuraveis(casa))
    assert.deepEqual(linhaDaMissao(casa, id), duravel, 'a linha durável mudou enquanto a recuperação estava pendente')

    await evento(52, 'projeto-alfa')
    const recuperada = await sessaoDe(casa, 'sessao-r3-fora')
    assert.equal(recuperada.recoveryPending, undefined, 'a nova leitura não encerrou a pendência')
    assert.equal(recuperada.missionId, id)
    assert.equal(recuperada.objective, 'fechar o relatório OBJ-R3F', 'o objetivo não voltou depois do banco')
    assert.equal(recuperada.nextAction, 'revisar a planilha ACAO-R3F')
    assert.equal(recuperada.dueAt, '2030-03-15T12:00:00.000Z')
    assert.deepEqual(recuperada.openTasks, ['PEND-R3F conferir os anexos'])
    assert.equal(recuperada.generation, 2)
    await semLancar('sincronização final', () => sincronizarMissoesDuraveis(casa))
    const final = linhaDaMissao(casa, id)
    assert.match(final?.objetivo ?? '', /OBJ-R3F/)
    assert.deepEqual(final.corpo.openTasks, ['PEND-R3F conferir os anexos'])
    assert.equal(final.corpo.generation, 2)
  })
})
