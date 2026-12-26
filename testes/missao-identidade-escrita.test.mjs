// EN5.5b · Identidade e escrita das missões (plano r34/r35, bloco 05: K3, K4, K8, K18, K21, K22; comparação
// explícita entre projetos pelo hook; perda do lease) e o escopo adicional da Trama sobre 8ccb99a: a volta a
// um projeto adquire o lease na fonte canônica (compare-and-set) antes de a sessão local assumir geração e
// lease, e a loja só aceita geração superior de quem é dono da linha. Regras provadas aqui, em casa
// temporária (nada da casa real):
// - loja: geração superior de outro escritor é recusada; escrita recusada com mudança nunca aceita vira
//   conflito explícito (sem perda calada, sem tocar nos campos vivos, no lease nem no relógio); a cópia
//   antiga igual ao que já foi aceito não vira conflito; vínculo, conflitos e versões do objetivo
//   sobrevivem à gravação inteira do dono; objetivo novo vira versão com motivo; vínculo não dá escrita;
// - volta a projeto: intercalada com adoção, dois retornos antes da varredura, escritor antigo com geração
//   maior e recuperação concorrente terminam com uma só posse e nenhum campo perdido;
// - item 7: quem perdeu o lease para de gravar na missão adotada, registra a perda e o que não tinha
//   sincronizado vira conflito na linha; abre missão própria;
// - K3: com duas missões da sessão no mesmo projeto, a referência explícita (ID exato) decide o foco do
//   turno; sem ela, a regra de sempre;
// - K18/K21: pergunta, observação do host e conversa de outro agente não criam missão; reenvio não duplica;
//   pedidos parecidos em sessões diferentes continuam separados;
// - comparação entre projetos pelo hook: só o ID exato do registro na fala do dono; consulta, sem lease.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { adquirirLeaseDaMissao, gravarMissoes, lerMissao, vincularSessaoAMissao } from '../runtime/casa/loja-operacao.mjs'
import { caminhoDoCiclo, lerCicloOperacional, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { LIMITE_PROJETOS_ESTACIONADOS, recuperarPendente } from '../runtime/missao-projeto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const digitalDe = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const linhaDoObjetivoVivo = (texto) => (texto.match(/Objetivo vivo: "[^"]*"/u) ?? [''])[0]

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en55b-'))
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

// Banco descartável só para os testes da loja.
function comBanco(uso) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-en55b-loja-'))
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

async function semLancar(rotulo, executar) {
  try {
    return await executar()
  } catch (erro) {
    assert.fail(`${rotulo} lançou: ${erro?.stack ?? erro}`)
  }
}

const sincronizar = (casa, rotulo = 'sincronização') => semLancar(rotulo, () => sincronizarMissoesDuraveis(casa))

function linhaDaMissao(casa, id) {
  const linha = comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT id, objetivo, estado, corpo, atualizado_em, versao FROM missoes WHERE id = ?').get(id), {})
  return linha ? { ...linha, corpo: JSON.parse(linha.corpo) } : null
}

const linhasDaSessao = (casa, sessionId) => comBancoDaCasa(casa, 'omni', (db) => db.prepare(`SELECT id, objetivo FROM missoes
  WHERE json_extract(corpo, '$.sessionId') = ? ORDER BY id`).all(sessionId).map((linha) => ({ ...linha })), {})

const linhasComObjetivo = (casa, padrao) => comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT id FROM missoes WHERE objetivo LIKE ? ORDER BY id')
  .all(`%${padrao}%`).map((linha) => linha.id), {})

// Mexe no ciclo como um gravador faria (rename do arquivo inteiro).
async function editarSessaoNoCiclo(casa, session_id, mudar) {
  const caminho = caminhoDoCiclo(casa)
  const ciclo = JSON.parse(await readFile(caminho, 'utf8'))
  const sessao = ciclo.sessions.find((s) => s.sessionFingerprint === digitalDe(session_id))
  assert.ok(sessao, 'a sessão precisa existir no ciclo')
  mudar(sessao)
  await writeFile(`${caminho}.teste`, `${JSON.stringify(ciclo, null, 2)}\n`, 'utf8')
  await rename(`${caminho}.teste`, caminho)
}

// A dona trabalha em Alfa, sincroniza, fecha a sessão (K5: lease livre) e sincroniza de novo.
async function missaoComLeaseLivre(env, casa, dirs, session_id, marca) {
  await ativar(env, session_id, dirs.alfa)
  await turno(env, session_id, dirs.alfa, `Meu objetivo é fechar o relatório ${marca} da diretoria. Próximo passo: revisar a planilha ACAO-${marca} até 15/03/2030.`)
  await editarSessaoNoCiclo(casa, session_id, (s) => { s.openTasks = [`PEND-${marca} conferir os anexos`] })
  await sincronizar(casa, 'sincronização da dona')
  await semLancar('SessionEnd', () => tratarHook({ hook_event_name: 'SessionEnd', session_id, cwd: dirs.alfa, reason: 'logout' }, env))
  await sincronizar(casa, 'sincronização do fechamento')
  const dona = await sessaoDe(casa, session_id)
  assert.equal(linhaDaMissao(casa, dona.missionId)?.corpo?.lease, null, 'controle: a missão da sessão fechada tem lease livre')
  return dona
}

const missao = (extra = {}) => ({
  id: 'mission-k8',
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
const linhaCrua = (db, id) => ({ ...db.prepare('SELECT objetivo, atualizado_em, versao FROM missoes WHERE id = ?').get(id) })

// ---------------------------------------------------------------------------------------------------
// Loja

test('loja (Trama, escopo adicional): geração SUPERIOR de outro escritor é recusada e vira conflito; a do dono passa; linha sem dono (legado) aceita', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    const lida = lerMissao(db, { missionId: 'mission-k8' })
    assert.equal(adquirirLeaseDaMissao(db, { missionId: 'mission-k8', projectId: 'projeto-alfa', sessionId: 'session-t', lido: lida, at: '2026-12-01T10:10:00.000Z' }).ok, true, 'controle: T adquiriu')
    const antigo = gravarMissoes(db, [missao({ objective: 'reescrever tudo pelo escritor antigo', payload: { ...missao().payload, generation: 5, lease: { sessionId: 'session-s', acquiredAt: '2026-12-01T10:20:00.000Z' } }, updatedAt: '2026-12-01T10:20:00.000Z' })])
    assert.deepEqual(antigo, { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 1 }, 'a loja aceitou geração maior de quem não é dono da linha')
    const depois = corpoDe(db, 'mission-k8')
    assert.equal(linhaCrua(db, 'mission-k8').objetivo, 'fechar o relatório da diretoria', 'o escritor antigo sobrescreveu o objetivo')
    assert.equal(depois.generation, 2)
    assert.equal(depois.lease.sessionId, 'session-t')
    assert.equal(depois.conflicts.at(-1).fields.objective, 'reescrever tudo pelo escritor antigo', 'o objetivo recusado precisa ficar no conflito')
    const doDono = gravarMissoes(db, [missao({ payload: { ...depois, sessionId: 'session-t', generation: 3, currentStep: 'passo do dono' }, updatedAt: '2026-12-01T10:30:00.000Z' })])
    assert.equal(doDono.aplicadas, 1, 'controle: o dono do lease grava geração superior')

    gravarMissoes(db, [missao({ id: 'mission-legado', payload: { currentStep: 'sem dono', generation: 1 } })])
    assert.equal(gravarMissoes(db, [missao({ id: 'mission-legado', payload: { sessionId: 'session-qualquer', generation: 2 }, updatedAt: '2026-12-01T11:00:00.000Z' })]).aplicadas, 1,
      'linha sem dono (legado): geração maior continua aceita')
  })
})

test('K8: a escrita de quem perdeu a missão, feita antes da adoção e enviada depois, vira conflito com os campos divergentes; repetir não duplica; a cópia igual ao já aceito não é conflito; nada vivo muda', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    const lida = lerMissao(db, { missionId: 'mission-k8' })
    adquirirLeaseDaMissao(db, { missionId: 'mission-k8', projectId: 'projeto-alfa', sessionId: 'session-t', lido: lida, at: '2026-12-01T10:10:00.000Z' })
    const antes = linhaCrua(db, 'mission-k8')
    // S mudou a próxima ação às 10:05 e só sincronizou depois da adoção.
    const atrasada = missao({ payload: { ...missao().payload, nextAction: 'ACAO-NAO-SINCRONIZADA', openTasks: ['conferir os anexos', 'PEND-NOVA'] }, updatedAt: '2026-12-01T10:05:00.000Z' })
    assert.deepEqual(gravarMissoes(db, [atrasada]), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 1 }, 'a escrita atrasada de quem perdeu a missão sumiu calada')
    const corpo = corpoDe(db, 'mission-k8')
    assert.equal(corpo.conflicts.length, 1)
    assert.deepEqual(corpo.conflicts[0].fields, { nextAction: 'ACAO-NAO-SINCRONIZADA', openTasks: ['conferir os anexos', 'PEND-NOVA'] }, 'o conflito precisa trazer só os campos divergentes')
    assert.equal(corpo.conflicts[0].sessionId, 'session-s')
    assert.equal(corpo.conflicts[0].storedLease, 'session-t')
    assert.equal(corpo.nextAction, 'revisar a planilha', 'o conflito mexeu no campo vivo')
    assert.equal(corpo.lease.sessionId, 'session-t', 'o conflito mexeu no lease')
    const depois = linhaCrua(db, 'mission-k8')
    assert.equal(depois.atualizado_em, antes.atualizado_em, 'o conflito mexeu no relógio do trabalho')
    assert.equal(depois.versao, antes.versao + 1, 'o conflito precisa subir a versão da linha')
    assert.deepEqual(gravarMissoes(db, [atrasada]), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 }, 'a mesma escrita repetida duplicou o conflito')
    // Cópia estacionada antiga, igual à última gravação aceita de S: não é conflito.
    assert.deepEqual(gravarMissoes(db, [missao()]), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 }, 'a cópia igual ao já aceito virou conflito falso')
    assert.equal(corpoDe(db, 'mission-k8').conflicts.length, 1)
    // Versão-base: o adotante muda a próxima ação; a cópia antiga de S difere da linha, mas é exatamente o
    // que a loja já aceitou de S (não é mudança nova de S). Não vira conflito.
    const doAdotante = gravarMissoes(db, [missao({ payload: { ...corpoDe(db, 'mission-k8'), sessionId: 'session-t', nextAction: 'ACAO-DO-ADOTANTE' }, updatedAt: '2026-12-01T10:20:00.000Z' })])
    assert.equal(doAdotante.aplicadas, 1, 'controle: o adotante grava')
    assert.deepEqual(gravarMissoes(db, [missao()]), { aplicadas: 0, duplicadas: 1, invalidas: 0, conflitos: 0 }, 'a cópia antiga de S, igual à versão-base dele, virou conflito falso')
    assert.equal(corpoDe(db, 'mission-k8').conflicts.length, 1)
  })
})

test('K4, K22: vínculo, conflitos e versões do objetivo sobrevivem à gravação inteira do dono; objetivo novo vira versão com motivo; vínculo não dá escrita nem mexe no relógio', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao()])
    const antes = linhaCrua(db, 'mission-k8')
    assert.equal(vincularSessaoAMissao(db, { missionId: 'mission-k8', projectId: 'projeto-alfa', sessionId: 'session-v', at: '2026-12-01T10:30:00.000Z' }).ok, true)
    assert.equal(vincularSessaoAMissao(db, { missionId: 'mission-k8', projectId: 'projeto-beta', sessionId: 'session-w' }).ok, false, 'vínculo de outro projeto aceito')
    const vinculada = linhaCrua(db, 'mission-k8')
    assert.equal(vinculada.atualizado_em, antes.atualizado_em, 'o vínculo mexeu no relógio do trabalho')
    // Vínculo não dá escrita: a sessão vinculada, com a mesma geração, é recusada.
    assert.equal(gravarMissoes(db, [missao({ objective: 'escrita da vinculada', payload: { ...missao().payload, sessionId: 'session-v' }, updatedAt: '2026-12-01T10:40:00.000Z' })]).aplicadas, 0, 'a sessão vinculada gravou sem lease')
    assert.ok(corpoDe(db, 'mission-k8').conflicts?.length >= 1, 'controle: a escrita recusada da vinculada virou conflito')
    // O dono grava o registro inteiro (sem as chaves da loja) e troca o objetivo com motivo.
    const doDono = gravarMissoes(db, [missao({ objective: 'fechar o balanço do trimestre', payload: { ...missao().payload, objectiveReason: 'objetivo-declarado-pelo-dono' }, updatedAt: '2026-12-01T11:00:00.000Z' })])
    assert.equal(doDono.aplicadas, 1)
    const corpo = corpoDe(db, 'mission-k8')
    assert.ok((corpo.linkedSessions ?? []).some((item) => item.sessionId === 'session-v'), 'a gravação inteira do dono apagou o vínculo da outra sessão')
    assert.ok((corpo.linkedSessions ?? []).some((item) => item.sessionId === 'session-s'), 'o dono não ficou entre as vinculadas')
    assert.ok(corpo.conflicts?.length >= 1, 'a gravação inteira do dono apagou o conflito registrado')
    assert.equal(linhaCrua(db, 'mission-k8').objetivo, 'fechar o balanço do trimestre')
    assert.equal(corpo.objectiveVersion, 2, 'objetivo novo sem versão nova')
    assert.deepEqual(corpo.objectiveVersions, [{ version: 1, objective: 'fechar o relatório da diretoria', replacedAt: '2026-12-01T11:00:00.000Z', reason: 'objetivo-declarado-pelo-dono', by: 'session-s' }],
      'o objetivo anterior precisa ficar como versão, com motivo e autor')
    gravarMissoes(db, [missao({ objective: 'fechar o balanço do trimestre', payload: { ...missao().payload, currentStep: 'passo 2' }, updatedAt: '2026-12-01T11:10:00.000Z' })])
    assert.equal(corpoDe(db, 'mission-k8').objectiveVersions.length, 1, 'gravação sem troca de objetivo criou versão')
    assert.equal(corpoDe(db, 'mission-k8').objectiveVersion, 2)
  })
})

// ---------------------------------------------------------------------------------------------------
// Volta a projeto com aquisição na fonte canônica (escopo adicional da Trama)

test('Trama: dois retornos locais antes da varredura: cada volta adquire no banco; uma só posse, adoção alheia recusada no meio, nenhum campo perdido', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    await ativar(env, 'sessao-2r', dirs.alfa)
    await turno(env, 'sessao-2r', dirs.alfa, 'Meu objetivo é fechar o relatório OBJ-2R da diretoria. Próximo passo: revisar a planilha ACAO-2R até 15/03/2030.')
    await editarSessaoNoCiclo(casa, 'sessao-2r', (s) => { s.openTasks = ['PEND-2R conferir os anexos'] })
    await sincronizar(casa)
    const id = (await sessaoDe(casa, 'sessao-2r')).missionId
    await turno(env, 'sessao-2r', dirs.beta, 'Meu objetivo é migrar o cadastro OBJ-2R-BETA para o servidor novo.')
    await turno(env, 'sessao-2r', dirs.alfa, 'voltando ao relatório agora')
    const primeira = linhaDaMissao(casa, id)
    assert.equal(primeira?.corpo?.generation, 2, 'a primeira volta não gravou a geração no banco')
    // Outra sessão tenta adotar entre as duas voltas: lease vivo da dona, recusa.
    await ativar(env, 'sessao-2r-intrusa', dirs.alfa)
    await turno(env, 'sessao-2r-intrusa', dirs.alfa, `retome ${id}`)
    assert.notEqual((await sessaoDe(casa, 'sessao-2r-intrusa')).missionId, id, 'a intrusa adotou entre as duas voltas')
    await turno(env, 'sessao-2r', dirs.beta, 'de volta ao cadastro do servidor')
    await turno(env, 'sessao-2r', dirs.alfa, 'voltando de novo ao relatório')
    const sessao = await sessaoDe(casa, 'sessao-2r')
    const segunda = linhaDaMissao(casa, id)
    assert.equal(sessao.missionId, id)
    assert.equal(segunda?.corpo?.generation, 3, 'a segunda volta não adquiriu no banco')
    assert.equal(sessao.generation, 3, 'a sessão local divergiu da geração do banco')
    assert.equal(segunda.corpo.lease?.sessionId, sessao.id)
    await sincronizar(casa, 'sincronização final')
    const final = linhaDaMissao(casa, id)
    assert.equal(final.corpo.generation, 3)
    assert.equal(final.corpo.lease?.sessionId, sessao.id)
    assert.match(final.objetivo, /OBJ-2R da diretoria/)
    assert.match(final.corpo.nextAction ?? '', /ACAO-2R/)
    assert.deepEqual(final.corpo.openTasks, ['PEND-2R conferir os anexos'], 'as pendências se perderam nas voltas')
    assert.equal(final.corpo.conflicts, undefined, 'as voltas da própria dona geraram conflito falso')
  })
})

test('Trama: escritor antigo com geração superior (ciclo de versão anterior) não grava por cima da missão adotada', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    await ativar(env, 'sessao-velha', dirs.alfa)
    await turno(env, 'sessao-velha', dirs.alfa, 'Meu objetivo é fechar o inventário OBJ-VELHA do almoxarifado.')
    const velha = await sessaoDe(casa, 'sessao-velha')
    await turno(env, 'sessao-velha', dirs.beta, 'Meu objetivo é migrar o cadastro OBJ-VELHA-BETA para o servidor novo.')
    await sincronizar(casa)
    await ativar(env, 'sessao-nova', dirs.alfa)
    await turno(env, 'sessao-nova', dirs.alfa, `retome ${velha.missionId}`)
    const nova = await sessaoDe(casa, 'sessao-nova')
    assert.equal(nova.missionId, velha.missionId, 'controle: a missão estacionada foi adotada')
    // Ciclo de uma versão anterior: a estacionada subiu de geração só no arquivo local e mudou o objetivo.
    await editarSessaoNoCiclo(casa, 'sessao-velha', (s) => {
      const alfa = s.parkedProjects['projeto-alfa']
      alfa.generation = 7
      alfa.objective = 'OBJ-VELHA-SOBRESCRITA pelo escritor antigo'
      alfa.parkedAt = new Date(Date.now() + 60_000).toISOString()
    })
    const sincronizacao = await sincronizar(casa, 'sincronização do escritor antigo')
    const linha = linhaDaMissao(casa, velha.missionId)
    assert.match(linha?.objetivo ?? '', /OBJ-VELHA do almoxarifado/, `o escritor antigo gravou geração maior por cima da adotada: ${linha?.objetivo}`)
    assert.equal(linha.corpo.generation, 2)
    assert.equal(linha.corpo.lease?.sessionId, nova.id)
    assert.equal(sincronizacao.conflitos, 1, 'a escrita recusada do escritor antigo não virou conflito explícito')
    assert.match(linha.corpo.conflicts?.at(-1)?.fields?.objective ?? '', /SOBRESCRITA/)
  })
})

test('Trama: recuperação concorrente: a pendente lê a linha livre, outra sessão adquire antes do compare-and-set; a pendente não assume, e na leitura seguinte abre missão própria', () => {
  comBanco((db) => {
    gravarMissoes(db, [missao({ id: 'mission-rc' })])
    const banco = (outra) => ({
      recuperar: () => {
        const linha = lerMissao(db, { missionId: 'mission-rc' })
        if (outra) adquirirLeaseDaMissao(db, { missionId: 'mission-rc', projectId: 'projeto-alfa', sessionId: 'session-t', lido: linha, at: '2026-12-01T10:10:00.000Z' })
        return { ok: true, linha }
      },
      adquirir: (pedido) => adquirirLeaseDaMissao(db, pedido),
      conflito: () => undefined
    })
    const pendente = {
      id: 'session-s', projectId: 'projeto-alfa', missionId: 'mission-rc', generation: 1, objective: null, currentStep: null,
      nextAction: 'ACAO-DURANTE-A-PENDENCIA', dueAt: null, scheduledAt: null, openTasks: [], lease: { sessionId: 'session-s', acquiredAt: '2026-12-01T10:00:00.000Z' },
      recoveryPending: { missionId: 'mission-rc', since: '2026-12-01T10:01:00.000Z' }
    }
    const primeira = recuperarPendente(pendente, '2026-12-01T10:09:00.000Z', banco(true))
    assert.deepEqual(primeira, { resultado: 'pendente' }, 'a pendente assumiu a missão que outra sessão adquiriu no meio')
    assert.equal(pendente.generation, 1)
    const linha = lerMissao(db, { missionId: 'mission-rc' })
    assert.equal(linha.payload.lease.sessionId, 'session-t', 'uma só posse: a de quem adquiriu')
    assert.equal(linha.payload.generation, 2)
    assert.equal(recuperarPendente(pendente, '2026-12-01T10:12:00.000Z', banco(false))?.resultado, 'nova')
    assert.notEqual(pendente.missionId, 'mission-rc', 'a pendente seguiu com o ID da missão alheia')
    assert.equal(pendente.nextAction, 'ACAO-DURANTE-A-PENDENCIA', 'o que a sessão fez durante a pendência se perdeu')
    assert.equal(pendente.lostMissions?.at(-1)?.missionId, 'mission-rc')
    assert.equal(lerMissao(db, { missionId: 'mission-rc' }).payload.lease.sessionId, 'session-t')
  })
})

test('Trama: pendente e outra adotando pelo hook do ciclo: banco fora na volta, outra sessão adota com o banco de volta; a pendente abre missão própria e a adotada fica inteira', async () => {
  await comCasa(async ({ casa }) => {
    const evento = (sessionId, i, projectId, extra = {}) => semLancar(`evento ${i}`, () => observarEvento(casa, {
      eventType: 'user-prompt', sessionId, summary: `passo ${i}`, projectId, projectState: 'resolvido', evidenceId: `ev-${sessionId}-${i}`, ...extra
    }, { at: new Date(Date.now() - (200 - i) * 60_000).toISOString() }))
    await evento('sessao-pc', 0, 'projeto-alfa', { objective: 'fechar o relatório OBJ-PC', nextAction: 'revisar a planilha ACAO-PC' })
    await editarSessaoNoCiclo(casa, 'sessao-pc', (s) => { s.openTasks = ['PEND-PC conferir os anexos'] })
    const id = (await sessaoDe(casa, 'sessao-pc')).missionId
    for (let i = 1; i <= LIMITE_PROJETOS_ESTACIONADOS + 1; i += 1) await evento('sessao-pc', i, `projeto-p${String(i).padStart(2, '0')}`, { objective: `cuidar do projeto ${i}` })
    assert.equal((await sessaoDe(casa, 'sessao-pc')).parkedProjects['projeto-alfa']?.leve, true, 'controle: Alfa só com a identidade')
    const antes = process.env.OMNI_CASA_SEM_SQLITE
    process.env.OMNI_CASA_SEM_SQLITE = '1'
    try {
      await evento('sessao-pc', 50, 'projeto-alfa', { nextAction: 'ACAO-NA-QUEDA do banco' })
    } finally {
      if (antes === undefined) delete process.env.OMNI_CASA_SEM_SQLITE
      else process.env.OMNI_CASA_SEM_SQLITE = antes
    }
    const pendente = await sessaoDe(casa, 'sessao-pc')
    assert.equal(pendente.recoveryPending?.missionId, id, 'controle: a volta ficou pendente com o banco fora')
    assert.equal(pendente.generation, 1, 'a pendência subiu a geração local sem a fonte canônica')
    await evento('sessao-adota', 60, 'projeto-alfa', { missionResumeRequest: id })
    assert.equal((await sessaoDe(casa, 'sessao-adota')).missionId, id, 'controle: a outra sessão adotou com o banco de volta')
    await evento('sessao-pc', 61, 'projeto-alfa')
    const depois = await sessaoDe(casa, 'sessao-pc')
    assert.notEqual(depois.missionId, id, 'a pendente assumiu a missão adotada por outra')
    assert.equal(depois.recoveryPending, undefined)
    assert.equal(depois.nextAction, 'ACAO-NA-QUEDA do banco', 'o que a pendente fez na queda se perdeu')
    await sincronizar(casa, 'sincronização final')
    const linha = linhaDaMissao(casa, id)
    assert.equal(linha.corpo.lease?.sessionId, (await sessaoDe(casa, 'sessao-adota')).id, 'uma só posse: a da adotante')
    assert.equal(linha.objetivo, 'fechar o relatório OBJ-PC')
    assert.match(linha.corpo.nextAction ?? '', /ACAO-PC/)
    assert.deepEqual(linha.corpo.openTasks, ['PEND-PC conferir os anexos'])
  })
})

test('Trama: volta a um estacionado inteiro que outra sessão adotou: a sessão não assume, abre missão própria, e a mudança local não sincronizada do estacionado vira conflito na adotada', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    await ativar(env, 'sessao-vr', dirs.alfa)
    await turno(env, 'sessao-vr', dirs.alfa, 'Meu objetivo é fechar o inventário OBJ-VR do almoxarifado. Próximo passo: contar o estoque ACAO-VR até 15/03/2030.')
    const id = (await sessaoDe(casa, 'sessao-vr')).missionId
    await turno(env, 'sessao-vr', dirs.beta, 'Meu objetivo é migrar o cadastro OBJ-VR-BETA para o servidor novo.')
    await sincronizar(casa)
    await editarSessaoNoCiclo(casa, 'sessao-vr', (s) => { s.parkedProjects['projeto-alfa'].nextAction = 'ACAO-VR-NAO-SINCRONIZADA' })
    await ativar(env, 'sessao-vr-adota', dirs.alfa)
    await turno(env, 'sessao-vr-adota', dirs.alfa, `retome ${id}`)
    const adota = await sessaoDe(casa, 'sessao-vr-adota')
    assert.equal(adota.missionId, id, 'controle: a estacionada foi adotada')
    await turno(env, 'sessao-vr', dirs.alfa, 'voltando ao inventário agora')
    const volta = await sessaoDe(casa, 'sessao-vr')
    assert.notEqual(volta.missionId, id, 'a volta assumiu a missão adotada por outra')
    assert.equal(volta.lostMissions?.at(-1)?.missionId, id, 'a perda na volta não ficou registrada')
    const linha = linhaDaMissao(casa, id)
    assert.ok((linha.corpo.conflicts ?? []).some((c) => c.fields?.nextAction === 'ACAO-VR-NAO-SINCRONIZADA'), 'a mudança não sincronizada do estacionado sumiu calada na volta recusada')
    assert.match(linha.corpo.nextAction ?? '', /ACAO-VR /, 'a volta recusada gravou por cima do campo vivo da adotada')
    assert.equal(linha.corpo.lease?.sessionId, adota.id)
    assert.equal(linha.corpo.generation, 2)
  })
})

test('Trama: banco fora na volta a um estacionado inteiro: a sessão conserva os campos mas não assume posse durável (geração parada, nada gravado); com o banco de volta, adquire no banco e segue inteira', async () => {
  await comCasa(async ({ casa }) => {
    const evento = (i, projectId, extra = {}) => semLancar(`evento ${i}`, () => observarEvento(casa, {
      eventType: 'user-prompt', sessionId: 'sessao-bf', summary: `passo ${i}`, projectId, projectState: 'resolvido', evidenceId: `ev-bf-${i}`, ...extra
    }, { at: new Date(Date.now() - (100 - i) * 60_000).toISOString() }))
    await evento(0, 'projeto-alfa', { objective: 'fechar o relatório OBJ-BF', nextAction: 'revisar a planilha ACAO-BF' })
    await editarSessaoNoCiclo(casa, 'sessao-bf', (s) => { s.openTasks = ['PEND-BF conferir os anexos'] })
    const id = (await sessaoDe(casa, 'sessao-bf')).missionId
    await evento(1, 'projeto-beta', { objective: 'cuidar do projeto beta' })
    await sincronizar(casa)
    const duravel = linhaDaMissao(casa, id)
    assert.equal(duravel?.corpo?.lease, null, 'controle: estacionada com lease livre')
    const antes = process.env.OMNI_CASA_SEM_SQLITE
    process.env.OMNI_CASA_SEM_SQLITE = '1'
    try {
      await evento(2, 'projeto-alfa')
    } finally {
      if (antes === undefined) delete process.env.OMNI_CASA_SEM_SQLITE
      else process.env.OMNI_CASA_SEM_SQLITE = antes
    }
    const pendente = await sessaoDe(casa, 'sessao-bf')
    assert.equal(pendente.recoveryPending?.missionId, id, 'banco fora na volta: a sessão assumiu a posse só no ciclo local')
    assert.equal(pendente.generation, 1, 'banco fora na volta: a geração subiu sem a fonte canônica')
    assert.equal(pendente.objective, 'fechar o relatório OBJ-BF', 'banco fora na volta: os campos do estacionado se perderam')
    assert.deepEqual(pendente.openTasks, ['PEND-BF conferir os anexos'])
    await sincronizar(casa, 'sincronização antes da nova leitura')
    assert.deepEqual(linhaDaMissao(casa, id), duravel, 'a linha durável mudou enquanto a posse estava pendente')
    await evento(3, 'projeto-alfa')
    const recuperada = await sessaoDe(casa, 'sessao-bf')
    assert.equal(recuperada.recoveryPending, undefined)
    assert.equal(recuperada.generation, 2)
    const naRecuperacao = linhaDaMissao(casa, id)
    assert.equal(naRecuperacao.corpo.lease?.sessionId, recuperada.id, 'a recuperação não adquiriu o lease no banco')
    assert.equal(naRecuperacao.corpo.generation, 2)
    await sincronizar(casa, 'sincronização final')
    const final = linhaDaMissao(casa, id)
    assert.equal(final.objetivo, 'fechar o relatório OBJ-BF')
    assert.match(final.corpo.nextAction ?? '', /ACAO-BF/)
    assert.deepEqual(final.corpo.openTasks, ['PEND-BF conferir os anexos'])
  })
})

// ---------------------------------------------------------------------------------------------------
// Item 7 (perda do lease) e K3 (foco pela referência explícita)

test('item 7 e K3: quem perdeu o lease abre missão própria, e o que não tinha sincronizado vira conflito na adotada; com duas missões da sessão em Alfa, o ID citado decide o foco do turno, e sem citação vale a própria', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    const dona = await missaoComLeaseLivre(env, casa, dirs, 'sessao-k3', 'OBJ-K3-A')
    const id = dona.missionId
    // Mudança local da dona depois da última varredura (não sincronizada).
    await editarSessaoNoCiclo(casa, 'sessao-k3', (s) => { s.openTasks = [...s.openTasks, 'PEND-K3-NAO-SINCRONIZADA'] })
    await ativar(env, 'sessao-k3-adota', dirs.alfa)
    await turno(env, 'sessao-k3-adota', dirs.alfa, `retome ${id}`)
    const adota = await sessaoDe(casa, 'sessao-k3-adota')
    assert.equal(adota.missionId, id, 'controle: a missão foi adotada')

    await turno(env, 'sessao-k3', dirs.alfa, 'Meu objetivo é revisar o orçamento OBJ-K3-B do trimestre.')
    const perdeu = await sessaoDe(casa, 'sessao-k3')
    assert.notEqual(perdeu.missionId, id, 'item 7: a sessão que perdeu o lease seguiu com a missão adotada')
    assert.equal(perdeu.lostMissions?.at(-1)?.missionId, id, 'item 7: a perda não ficou explícita na sessão')
    assert.equal(perdeu.lostMissions.at(-1).holder, adota.id)
    assert.match(perdeu.objective ?? '', /OBJ-K3-B/)
    const adotada = linhaDaMissao(casa, id)
    assert.ok((adotada.corpo.conflicts ?? []).some((c) => (c.fields?.openTasks ?? []).includes('PEND-K3-NAO-SINCRONIZADA')), 'K8: a pendência não sincronizada de quem perdeu sumiu calada')
    assert.deepEqual(adotada.corpo.openTasks, ['PEND-OBJ-K3-A conferir os anexos'], 'a perda gravou por cima dos campos da adotada')
    await sincronizar(casa, 'sincronização depois da perda')
    assert.match(linhaDaMissao(casa, id)?.objetivo ?? '', /OBJ-K3-A da diretoria/, 'a sessão que perdeu sobrescreveu o objetivo da adotada')
    assert.ok((linhaDaMissao(casa, id).corpo.conflicts ?? []).length >= 1, 'a gravação da adotante apagou o conflito')
    assert.match(linhaDaMissao(casa, perdeu.missionId)?.objetivo ?? '', /OBJ-K3-B/, 'a missão própria nova não foi para o banco')

    // K3: duas missões da sessão em Alfa (a própria nova e a vinculada que ela perdeu).
    const semCitacao = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-k3', dirs.alfa, 'onde paramos com o orçamento e o relatório?')))
    assert.match(semCitacao, /OBJ-K3-B/, `sem referência, o foco é a missão própria (veio: ${semCitacao || 'nada'})`)
    const comCitacao = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-k3', dirs.alfa, `onde paramos com a ${id}?`)))
    assert.match(comCitacao, /OBJ-K3-A/, `K3: o ID citado precisa decidir o foco do turno (veio: ${comCitacao || 'nada'})`)
    const deNovo = linhaDoObjetivoVivo(contextoDe(await perguntar(env, 'sessao-k3', dirs.alfa, 'onde paramos com o orçamento e o relatório?')))
    assert.match(deNovo, /OBJ-K3-B/, `K3: o foco pela citação vale só no turno (veio: ${deNovo || 'nada'})`)
    const depois = linhaDaMissao(casa, id)
    assert.equal(depois.corpo.lease?.sessionId, adota.id, 'a citação transferiu o lease')
    assert.equal(depois.corpo.generation, 2, 'a citação mudou a geração')
  })
})

// ---------------------------------------------------------------------------------------------------
// K18, K21: criação

test('K18, K21: pergunta, observação do host e conversa de outro agente não criam missão; o pedido de trabalho cria uma; reenvio não duplica; pedidos parecidos em outra sessão continuam separados', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    await ativar(env, 'sessao-k21', dirs.alfa)
    await turno(env, 'sessao-k21', dirs.alfa, 'o que é um lease de missão no Omni?')
    await turno(env, 'sessao-k21', dirs.alfa, 'onde paramos com o relatório da diretoria?')
    await semLancar('PostToolUse', () => tratarHook({ hook_event_name: 'PostToolUse', session_id: 'sessao-k21', cwd: dirs.alfa, tool_name: 'Edit', tool_use_id: 'toolu-k21-1', tool_input: { file_path: 'relatorio.md' }, tool_response: { ok: true } }, env))
    await turno(env, 'sessao-k21', dirs.alfa, '<ide_opened_file>O usuário abriu o arquivo relatorio-da-diretoria.md no editor.</ide_opened_file>')
    await turno(env, 'sessao-k21', dirs.alfa, '<teammate-message>fechar o relatório da diretoria até sexta, por favor</teammate-message>')
    await turno(env, 'sessao-k21', dirs.alfa, '[WhatsApp · 5511999990000] fechar o relatório da diretoria até sexta')
    await sincronizar(casa)
    const sessao = await sessaoDe(casa, 'sessao-k21')
    assert.equal(sessao.objective, null, `pergunta, observação ou conversa de terceiro virou objetivo: ${sessao.objective}`)
    assert.deepEqual(linhasDaSessao(casa, sessao.id), [], 'pergunta, observação do host ou conversa criou missão')

    await turno(env, 'sessao-k21', dirs.alfa, 'Fechar o relatório OBJ-K21 da diretoria com os anexos novos.')
    await sincronizar(casa)
    await turno(env, 'sessao-k21', dirs.alfa, 'Fechar o relatório OBJ-K21 da diretoria com os anexos novos.')
    await semLancar('reenvio com o mesmo id de ocorrência', () => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: 'sessao-k21', prompt: 'Fechar o relatório OBJ-K21 da diretoria com os anexos novos.', cwd: dirs.alfa, prompt_id: 'prompt-k21-fixo' }, env))
    await semLancar('reenvio com o mesmo id de ocorrência (2)', () => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: 'sessao-k21', prompt: 'Fechar o relatório OBJ-K21 da diretoria com os anexos novos.', cwd: dirs.alfa, prompt_id: 'prompt-k21-fixo' }, env))
    await sincronizar(casa)
    await sincronizar(casa)
    const linhas = linhasDaSessao(casa, sessao.id)
    assert.equal(linhas.length, 1, `o reenvio duplicou a missão: ${JSON.stringify(linhas)}`)
    assert.match(linhas[0].objetivo, /OBJ-K21/)

    await ativar(env, 'sessao-k21-parecida', dirs.alfa)
    await turno(env, 'sessao-k21-parecida', dirs.alfa, 'Fechar o relatório OBJ-K21 da diretoria com os anexos novos.')
    await sincronizar(casa)
    const ids = linhasComObjetivo(casa, 'OBJ-K21')
    assert.equal(ids.length, 2, `pedidos parecidos em sessões diferentes precisam continuar separados: ${ids.join(', ')}`)
    assert.ok(ids.includes(linhas[0].id))
  })
})

// ---------------------------------------------------------------------------------------------------
// Comparação explícita entre projetos pelo hook

test('comparação entre projetos pelo hook: só o ID exato do registro na fala do dono traz Beta ao turno de Alfa; nome, ID desconhecido e texto de não dono não; é consulta, sem lease nem troca de projeto', async () => {
  await comCasa(async ({ raiz, env, casa }) => {
    const dirs = await registrarProjetos(casa, raiz)
    await ativar(env, 'sessao-cmp-beta', dirs.beta)
    await turno(env, 'sessao-cmp-beta', dirs.beta, 'Meu objetivo é migrar o faturamento OBJ-CMP-BETA para o servidor novo.')
    await sincronizar(casa)
    const beta = await sessaoDe(casa, 'sessao-cmp-beta')
    const linhaBeta = linhaDaMissao(casa, beta.missionId)
    await ativar(env, 'sessao-cmp', dirs.alfa)
    await turno(env, 'sessao-cmp', dirs.alfa, 'Meu objetivo é fechar o faturamento OBJ-CMP-ALFA da diretoria.')
    const antes = await sessaoDe(casa, 'sessao-cmp')

    const semPedido = contextoDe(await perguntar(env, 'sessao-cmp', dirs.alfa, 'onde paramos com o faturamento?'))
    assert.doesNotMatch(semPedido, /OBJ-CMP-BETA/, 'C4: Beta entrou no turno de Alfa sem pedido')
    const porNome = contextoDe(await perguntar(env, 'sessao-cmp', dirs.alfa, 'compare com o Beta: onde paramos com o faturamento?'))
    assert.doesNotMatch(porNome, /OBJ-CMP-BETA/, 'o nome do projeto trouxe Beta ao turno (só o ID exato vale)')
    const desconhecido = contextoDe(await perguntar(env, 'sessao-cmp', dirs.alfa, 'compare com projeto-gama: onde paramos com o faturamento?'))
    assert.doesNotMatch(desconhecido, /OBJ-CMP-BETA/)
    const naoDono = contextoDe(await perguntar(env, 'sessao-cmp', dirs.alfa, '[WhatsApp · 5511999990000] compare com projeto-beta: onde paramos com o faturamento?'))
    assert.doesNotMatch(naoDono, /OBJ-CMP-BETA/, 'texto de não dono pediu outro projeto')
    const pedido = contextoDe(await turno(env, 'sessao-cmp', dirs.alfa, 'compare com projeto-beta: onde paramos com o faturamento?'))
    assert.match(pedido, /Projeto pedido \(consulta, sem posse\): "[^"]*OBJ-CMP-BETA/, 'o ID exato do registro na fala do dono precisa trazer Beta ao turno pelo hook, como consulta')
    assert.match(linhaDoObjetivoVivo(pedido), /OBJ-CMP-ALFA/, 'a comparação tirou do foco a missão própria de Alfa')

    const depois = await sessaoDe(casa, 'sessao-cmp')
    assert.equal(depois.projectId, 'projeto-alfa', 'a comparação mudou o projeto da sessão')
    assert.equal(depois.missionId, antes.missionId, 'a comparação trocou a missão da sessão')
    await sincronizar(casa)
    const linhaBetaDepois = linhaDaMissao(casa, beta.missionId)
    assert.equal(linhaBetaDepois.corpo.lease?.sessionId, linhaBeta.corpo.lease?.sessionId, 'a comparação transferiu o lease de Beta')
    assert.equal(linhaBetaDepois.corpo.generation, linhaBeta.corpo.generation, 'a comparação mudou a geração de Beta')
  })
})
