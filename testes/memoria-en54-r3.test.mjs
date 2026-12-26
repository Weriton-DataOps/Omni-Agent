// EN5.4 rodada 3 · revisão do PR 67: (1) M1 com a identidade do evento do host (prompt_id) e deduplicação
// conservadora declarada quando ela falta; (2) M6 com a memória só da sessão presa ao projeto em que foi
// dita, mantendo a preferência global da sessão; (3) M5 com o registro de projetos indisponível sem
// autoconfirmar escopo incerto. Casas descartáveis em diretório temporário; projetos Alfa, Beta e Aurora
// inventados. Os testes usam só a API que já existia na base (hook, processarExperiencia, montarContexto)
// para ficarem vermelhos por asserção, e não por import, na base 095441d.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { montarContexto } from '../runtime/contexto.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'
import * as pipeline from '../runtime/pipeline-memoria.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { caminhoDoRegistroProjetos, incluirProjeto, registrarProjeto, registroVazio } from '../runtime/percepcao/projetos.mjs'

const AT = '2026-08-25T00:00:00.000Z'
const { processarExperiencia } = pipeline

async function apagar(caminho) {
  try {
    await rm(caminho, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  } catch {
    // Sobra pasta temporária; a asserção que importa já falou.
  }
}

async function comCasaDoHook(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en54r3-hook-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  try {
    return await executar({ raiz, env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await apagar(raiz)
  }
}

const ativas = (memoria) => [...memoria.confirmed, ...memoria.candidates]
const FATO = 'Aprendi que o painel de vendas atualiza às nove da manhã.'

// --- (1) M1: identidade do evento -----------------------------------------------------------------

test('r3 (1) M1: dois pedidos iguais com prompt_id distintos na mesma sessao contam dois', async () => {
  await comCasaDoHook(async ({ casa, env, raiz }) => {
    const session_id = 'sessao-en54r3-m1a'
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt_id: 'prompt-evento-1', prompt: FATO, cwd: raiz }, env)
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt_id: 'prompt-evento-2', prompt: FATO, cwd: raiz }, env)
    const gravada = ativas(await lerMemoria(casa)).find((item) => item.text === FATO)
    assert.equal(gravada.occurrences, 2, 'dois eventos independentes são duas ocorrências')
    assert.equal(gravada.occurrenceDeduplication, 'event', 'a contagem é por evento')
  })
})

test('r3 (1) M1: o replay do mesmo prompt_id conta um', async () => {
  await comCasaDoHook(async ({ casa, env, raiz }) => {
    const session_id = 'sessao-en54r3-m1b'
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    for (let vez = 0; vez < 2; vez += 1) {
      await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt_id: 'prompt-evento-1', prompt: FATO, cwd: raiz }, env)
    }
    const gravada = ativas(await lerMemoria(casa)).find((item) => item.text === FATO)
    assert.equal(gravada.occurrences, 1, 'o mesmo evento reenviado não soma')
  })
})

test('r3 (1) M1: sem prompt_id, o registro diz que a deduplicacao e conservadora', async () => {
  await comCasaDoHook(async ({ casa, env, raiz }) => {
    const session_id = 'sessao-en54r3-m1c'
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: FATO, cwd: raiz }, env)
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: FATO, cwd: raiz }, env)
    const gravada = ativas(await lerMemoria(casa)).find((item) => item.text === FATO)
    assert.equal(gravada.occurrenceDeduplication, 'conservative', 'sem identidade de evento a contagem é um piso, não a frequência exata')
    assert.equal(gravada.evidence.at(-1).deduplication, 'conservative')
    assert.equal(gravada.occurrences, 1, 'conservadora: o mesmo texto na mesma sessão conta um')
  })
})

test('r3 (1) M1: o evento com id e a releitura sem id do mesmo texto nao contam em dobro', async () => {
  assert.equal(typeof pipeline.ocorrenciaDoPrompt, 'function', 'falta ocorrenciaDoPrompt (identidade do evento)')
  const casa = await mkdtemp(join(tmpdir(), 'omni-en54r3-'))
  try {
    const comId = pipeline.ocorrenciaDoPrompt('sessao-x', FATO, 'prompt-evento-1')
    const semId = pipeline.ocorrenciaDoPrompt('sessao-x', FATO)
    assert.equal(comId.deduplicacao, 'evento')
    assert.equal(semId.deduplicacao, 'conservadora')
    await processarExperiencia(casa, FATO, { ocorrencia: comId })
    await processarExperiencia(casa, FATO, { ocorrencia: semId })
    const gravada = ativas(await lerMemoria(casa)).find((item) => item.text === FATO)
    assert.equal(gravada.occurrences, 1)
    assert.equal(gravada.occurrenceDeduplication, 'event', 'a releitura descartada não muda a contagem')
  } finally {
    await apagar(casa)
  }
})

// --- (2) M6: memória da sessão presa ao projeto ----------------------------------------------------

function registroAlfaBeta() {
  let registro = registroVazio()
  registro = incluirProjeto(registro, { nome: 'Projeto Alfa', caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Projetos\\Alfa' }] }, { at: AT }).registro
  registro = incluirProjeto(registro, { nome: 'Projeto Beta', caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Projetos\\Beta' }] }, { at: AT }).registro
  return registro
}

const DA_SESSAO = 'Só nesta sessão, prefiro respostas em inglês.'
const PERGUNTA = 'devo dar as respostas em inglês?'
// O turno recebe o ID do registro quando o cwd resolve (hook-contexto: projectId = projetoDoTurno ?? cwd).
const ALFA = 'projeto-projeto-alfa'
const BETA = 'projeto-projeto-beta'
const daSessaoNoTurno = async (casa, sessionId, projectId, registroProjetos) =>
  (await montarContexto(casa, { intent: PERGUNTA, sessionId, projectId, registroProjetos })).retrieval.selected.deep.filter((e) => e.id.startsWith('ses-')).map((e) => e.id)

test('r3 (2) M6: preferencia temporaria dita em Alfa nao aparece quando a mesma sessao muda para Beta', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en54r3-'))
  const registro = registroAlfaBeta()
  const sessionId = 'sessao-en54r3-m6a'
  try {
    const r = await processarExperiencia(casa, DA_SESSAO, { sessionId, registroProjetos: registro, cwd: 'C:\\Projetos\\Alfa', maquina: 'pc-um' })
    assert.equal(r.result, 'session-scoped')
    assert.equal((await daSessaoNoTurno(casa, sessionId, ALFA, registro)).length, 1, 'em Alfa ela entra')
    assert.deepEqual(await daSessaoNoTurno(casa, sessionId, BETA, registro), [], 'em Beta, a exclusiva de Alfa não entra')
  } finally {
    await apagar(casa)
  }
})

test('r3 (2) M6: a preferencia global da sessao vale em qualquer projeto daquela sessao, e so nela', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en54r3-'))
  const registro = registroAlfaBeta()
  const sessionId = 'sessao-en54r3-m6b'
  try {
    await processarExperiencia(casa, DA_SESSAO, { sessionId, registroProjetos: registro, cwd: 'C:\\Projetos\\Alfa', maquina: 'pc-um', globalNaSessao: true })
    assert.equal((await daSessaoNoTurno(casa, sessionId, BETA, registro)).length, 1, 'a global da sessão vale em Beta')
    assert.deepEqual(await daSessaoNoTurno(casa, 'outra-sessao', BETA, registro), [], 'e não vaza para outra sessão')
  } finally {
    await apagar(casa)
  }
})

// r4 (a585): a r3 tratava pasta não cadastrada como global da sessão. Projeto incerto não é preferência
// global explícita: fica pendente e não entra em Alfa nem em Beta; só o globalNaSessao vale em todos.
const foraDeAlfaEBeta = async (casa, sessionId, registro) => {
  assert.deepEqual(await daSessaoNoTurno(casa, sessionId, BETA, registro), [], 'não aparece em Beta como global')
  assert.deepEqual(await daSessaoNoTurno(casa, sessionId, ALFA, registro), [], 'nem em Alfa')
}

test('r4 (2) M6/a585: dita em pasta nao cadastrada, a memoria da sessao fica pendente, nunca global', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en54r3-'))
  const registro = registroAlfaBeta()
  const sessionId = 'sessao-en54r3-m6c'
  try {
    const r = await processarExperiencia(casa, DA_SESSAO, { sessionId, registroProjetos: registro, cwd: 'C:\\Outra\\Pasta', maquina: 'pc-um' })
    assert.equal(r.sessionMemories.length, 1)
    assert.equal(r.sessionMemories[0].scopePending, true)
    await foraDeAlfaEBeta(casa, sessionId, registro)
  } finally {
    await apagar(casa)
  }
})

test('r4 (2) M6/a585: dita em pasta ambigua entre dois projetos, fica pendente e nao entra em Beta', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en54r3-'))
  let registro = registroAlfaBeta()
  registro = incluirProjeto(registro, { nome: 'Projeto Gama', caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Projetos\\Comum' }] }, { at: AT }).registro
  registro = incluirProjeto(registro, { nome: 'Projeto Delta', caminhos: [{ maquina: 'pc-dois', caminho: 'C:\\Projetos\\Comum' }] }, { at: AT }).registro
  const sessionId = 'sessao-en54r4-ambigua'
  try {
    const r = await processarExperiencia(casa, DA_SESSAO, { sessionId, registroProjetos: registro, cwd: 'C:\\Projetos\\Comum' })
    assert.equal(r.sessionMemories[0].scopePending, true)
    await foraDeAlfaEBeta(casa, sessionId, registro)
  } finally {
    await apagar(casa)
  }
})

// Turno sem cwd (canal sem pasta) não tem pergunta de projeto: a memória fica sem projeto, entra no turno
// sem projeto da mesma sessão e nunca vale em Alfa ou Beta.
test('r4 (2) M6/a585: sem cwd no turno, a memoria da sessao fica sem projeto e nao entra em Alfa nem Beta', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en54r3-'))
  const registro = registroAlfaBeta()
  const sessionId = 'sessao-en54r4-semcwd'
  try {
    const r = await processarExperiencia(casa, DA_SESSAO, { sessionId, registroProjetos: registro, maquina: 'pc-um' })
    assert.equal(r.sessionMemories[0].scopePending, undefined)
    assert.equal(r.sessionMemories[0].scopeGlobal, undefined)
    assert.equal((await daSessaoNoTurno(casa, sessionId, undefined, registro)).length, 1, 'entra no turno sem projeto')
    await foraDeAlfaEBeta(casa, sessionId, registro)
  } finally {
    await apagar(casa)
  }
})

test('r4 (2) M6/a585: global explicito da sessao continua valido mesmo com a pasta incerta', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en54r3-'))
  const registro = registroAlfaBeta()
  const sessionId = 'sessao-en54r4-global'
  try {
    await processarExperiencia(casa, DA_SESSAO, { sessionId, registroProjetos: registro, cwd: 'C:\\Outra\\Pasta', maquina: 'pc-um', globalNaSessao: true })
    assert.equal((await daSessaoNoTurno(casa, sessionId, BETA, registro)).length, 1, 'global explícito vale em Beta')
    assert.equal((await daSessaoNoTurno(casa, sessionId, ALFA, registro)).length, 1, 'e em Alfa')
  } finally {
    await apagar(casa)
  }
})

// --- (3) M5: registro de projetos indisponível ------------------------------------------------------

const lerQueFalha = async () => {
  throw Object.assign(new Error('registro ilegível'), { code: 'OMNI_REGISTRO_ILEGIVEL' })
}

test('r3 (3) M5: com o registro indisponivel, a frase que cita projeto fica candidata com motivo, nunca confirmada global', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en54r3-'))
  try {
    const r = await processarExperiencia(casa, 'No projeto Aurora, prefiro que os relatórios usem só números absolutos.', { lerRegistroProjetos: lerQueFalha })
    assert.equal(r.memory.status, 'candidate', 'escopo incerto não se autoconfirma')
    assert.ok(r.memory.validation.reasons.includes('project-registry-unavailable'), 'o motivo fica na validação')
    const fato = await processarExperiencia(casa, 'O banco do Aurora usa postgres na versão 16.', { lerRegistroProjetos: lerQueFalha })
    assert.equal(fato.memory.status, 'candidate', 'o fato de projeto também espera o registro')
    assert.equal((await lerMemoria(casa)).confirmed.length, 0, '0 confirmada em escopo errado ou global')
  } finally {
    await apagar(casa)
  }
})

test('r3 (3) M5 no hook: projetos.json ilegivel nao autoconfirma e a memoria da sessao fica de fora de todo turno', async () => {
  await comCasaDoHook(async ({ casa, env, raiz }) => {
    const alfa = join(raiz, 'alfa')
    await mkdir(alfa, { recursive: true })
    await registrarProjeto(casa, { nome: 'Projeto Aurora', caminhos: [{ maquina: maquinaDoContrato(), caminho: alfa }] }, { at: AT })
    const session_id = 'sessao-en54r3-m5'
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: alfa }, env)
    await writeFile(caminhoDoRegistroProjetos(casa), '{ isto não é json', 'utf8')
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'No projeto Aurora, prefiro que os relatórios usem só números absolutos.', cwd: alfa }, env)
    const gravada = ativas(await lerMemoria(casa)).find((item) => /números absolutos/.test(item.text))
    assert.equal(gravada.status, 'candidate')
    assert.ok(gravada.validation.reasons.includes('project-registry-unavailable'))
    const r = await processarExperiencia(casa, DA_SESSAO, { sessionId: session_id, lerRegistroProjetos: lerQueFalha, cwd: alfa })
    assert.equal(r.sessionMemories[0].scopePending, true, 'projeto incerto fica pendente')
    assert.deepEqual(await daSessaoNoTurno(casa, session_id, null, null), [], 'pendente não entra em turno nenhum')
  })
})
