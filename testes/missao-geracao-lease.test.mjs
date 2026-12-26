// EN5.5 · Missão com ID estável, projeto, geração e lease; retomada por projeto e sessão (NM06, NM60, L4;
// mestre §5). Defeito da revisão: a missão durável era uma por sessão (`mission-<uuid>`), e a sessão que
// mudava o cwd de Alfa para Beta tinha o estado de Alfa zerado; a sincronização seguinte reescrevia a
// mesma linha do omni.db com o objetivo de Beta e a missão de Alfa sumia do SQLite. Regras provadas aqui,
// pelo hook (UserPromptSubmit até o texto composto) em casa temporária, com o registro de projetos:
// - Alfa → Beta → Alfa preserva duas missões reais (objetivo, decisões, pendências, próximo passo,
//   prazo); a troca de cwd não conclui, não cancela e não reconcilia nada; a volta é retomada (mesmo ID,
//   geração 2, lease da sessão);
// - foco (caso b, portão do G5): com duas missões e checkpoints do mesmo projeto, o turno da sessão traz
//   os DELA, não os mais recentes nem os de mais palavras em comum; sem missão própria, vale o de hoje;
// - o estacionamento é limitado e o que sai dele segue ativo no banco;
// - estado terminal não regride na loja.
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
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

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

test('foco (caso b): com duas sessões no mesmo projeto, o turno de S1 traz a missão e o checkpoint de S1, não os de S2 (mais recentes e com mais palavras em comum); S3 sem missão própria recebe o mais recente', async () => {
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

    // Controle: S3 é nova em Alfa e não tem missão nem checkpoint: vale o de hoje (o mais recente do projeto).
    await ativar(env, 'sessao-s3', dirs.alfa)
    const s3 = contextoDe(await perguntar(env, 'sessao-s3', dirs.alfa, pedido))
    assert.match(linhaDoObjetivoVivo(s3), /FOCO-S2-MISSAO/, `controle: sem missão própria, S3 recebe a mais recente do projeto (veio: ${linhaDoObjetivoVivo(s3) || 'nada'})`)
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

test('estacionamento limitado: depois de passar por mais projetos que o limite, o descartado segue ativo no banco e nada é encerrado', async () => {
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
      await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
    }
    const sessao = await sessaoDe(casa, 'sessao-viajante')
    assert.equal(Object.keys(sessao.parkedProjects).length, LIMITE_PROJETOS_ESTACIONADOS, 'o estacionamento passou do limite')
    assert.ok(!(projetos[0] in sessao.parkedProjects), 'o estacionado há mais tempo precisa sair primeiro')
    assert.equal(new Set(ids).size, total, 'cada projeto precisa de missão com ID próprio')
    const sync = await semLancar('sincronização final', () => sincronizarMissoesDuraveis(casa))
    assert.equal(sync.encerradas, 0, 'a sincronização encerrou missão por causa do estacionamento')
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
    assert.deepEqual(gravar({ state: 'completed', updatedAt: '2026-12-02T10:00:00.000Z', closedAt: '2026-12-02T10:00:00.000Z' }), { aplicadas: 1, duplicadas: 0, invalidas: 0 })
    assert.deepEqual(gravar({ state: 'in-progress', updatedAt: '2026-12-03T10:00:00.000Z', closedAt: null }), { aplicadas: 0, duplicadas: 1, invalidas: 0 }, 'gravação mais nova e ativa reabriu a missão concluída')
    assert.deepEqual(gravar({ state: 'cancelled', updatedAt: '2026-12-04T10:00:00.000Z', closedAt: '2026-12-04T10:00:00.000Z' }), { aplicadas: 0, duplicadas: 1, invalidas: 0 }, 'gravação mais nova trocou o terminal')
    const linha = linhaDaMissao(casa, 'mission-terminal')
    assert.equal(linha.estado, 'completed', 'o estado terminal no banco regrediu')
    assert.equal(linha.fechada_em, '2026-12-02T10:00:00.000Z')
    assert.deepEqual(eventosDaMissao(casa, 'mission-terminal'), ['completed'], 'a gravação recusada não pode deixar evento')
    // A mesma missão terminal com payload mais novo e o mesmo estado continua aceita.
    assert.deepEqual(gravar({ state: 'completed', payload: { nota: 'fecho conferido' }, updatedAt: '2026-12-05T10:00:00.000Z', closedAt: '2026-12-05T10:00:00.000Z' }), { aplicadas: 1, duplicadas: 0, invalidas: 0 })
  })
})

test('retomada imediata (foco sem esperar a varredura): de volta a Alfa, a missão da própria sessão vence a mais recente de outra sessão, mesmo com o banco ainda sem o lease da volta', async () => {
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

    // 2) Sessão já de volta no ciclo, varredura ainda não rodou: o banco segue com Alfa sem lease.
    await turno(env, 'sessao-volta', dirs.alfa, 'onde paramos?')
    assert.equal(linhaDaMissao(casa, idAlfa)?.corpo?.lease, null, 'controle: a varredura ainda não gravou o lease da volta')
    const segundo = contextoDe(await perguntar(env, 'sessao-volta', dirs.alfa, 'onde paramos?'))
    assert.match(linhaDoObjetivoVivo(segundo), /OBJ-VOLTA-ALFA/, `antes da varredura: a missão retomada da própria sessão precisa vencer (veio: ${linhaDoObjetivoVivo(segundo)})`)

    // Controle: para a outra sessão, a missão dela continua sendo a do foco.
    const daOutra = contextoDe(await perguntar(env, 'sessao-outra', dirs.alfa, 'onde paramos?'))
    assert.match(linhaDoObjetivoVivo(daOutra), /OBJ-OUTRA-ALFA/, `controle: a outra sessão precisa receber a missão dela (veio: ${linhaDoObjetivoVivo(daOutra)})`)
  })
})
