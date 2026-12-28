// G6 · P8 (C10 da revisão, S02.4) · De onde o turno tira o projeto, no estado que a produção tem hoje.
// Nada em produção escreve percepcao/projetos.json (registrarProjeto, registrarApelidoProjeto e
// anotarProjetoPendente só têm chamador em testes). Então o turno real roda com a casa SEM registro:
// - o projeto do turno é o cwd que o host entrega no UserPromptSubmit (hook-contexto: projetoDoTurno ?? cwd);
// - a memória de trabalho nasce no projeto da pasta (pipeline-memoria: escopo { project, cwd }) e a leitura
//   casa pelo mesmo caminho (recuperacao: ramo sem registro);
// - a continuidade (sessões e missões) fica na própria sessão, porque o escopo C4 só aceita ID do registro.
// Os testes provam o positivo (a pasta resolve o próprio projeto) e o negativo (projeto alheio não vira
// escopo: nem pela pasta, nem pelo ID citado na fala, nem pela sessão de outra pasta), e que o turno não
// cria o registro (nenhum escritor novo no caminho do turno). Tudo em casa temporária, dado sintético.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lembrarExplicitamente, lerMemoria } from '../runtime/memoria.mjs'
import { caminhoDoRegistroProjetos } from '../runtime/percepcao/projetos.mjs'

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-c10-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA, OMNI_CASA_BANCO: process.env.OMNI_CASA_BANCO }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  delete process.env.OMNI_CASA_BANCO
  try {
    return await executar({ raiz, env, casa: env.OMNI_HOME, dirs: { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta') } })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

const turno = (env, session_id, cwd, prompt, opcoes) => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)

async function semearDuasPastas({ env, casa, dirs }) {
  // Memória gravada pelo dono no projeto de cada pasta (o caminho é o ID, como o hook grava sem registro).
  await lembrarExplicitamente(casa, 'O relatório de Alfa usa o modelo azul marcadormemoriaalfa.', 'semantic', { type: 'project', id: dirs.alfa })
  await lembrarExplicitamente(casa, 'O relatório de Beta usa o modelo verde marcadormemoriabeta.', 'semantic', { type: 'project', id: dirs.beta })
  // Objetivo capturado pelo próprio hook em cada pasta: a escrita usa o cwd do turno como projeto.
  await turno(env, 'sessao-alfa', dirs.alfa, '/omni:omni')
  await turno(env, 'sessao-alfa', dirs.alfa, 'O objetivo é fechar o relatório marcadorobjetivoalfa da diretoria até sexta.')
  await turno(env, 'sessao-beta', dirs.beta, '/omni:omni')
  await turno(env, 'sessao-beta', dirs.beta, 'O objetivo é migrar o faturamento marcadorobjetivobeta para o servidor novo.')
}

test('C10 positivo: sem registro de projetos, o projeto do turno é a pasta do host; a memória da pasta entra e o turno não cria o registro', async () => {
  await comCasa(async (ambiente) => {
    const { env, casa, dirs } = ambiente
    await semearDuasPastas(ambiente)
    const doObjetivo = (await lerMemoria(casa)).confirmed.find((item) => item.text.includes('marcadorobjetivoalfa'))
    assert.deepEqual(doObjetivo?.scope, { type: 'project', id: dirs.alfa }, 'controle: o hook grava o objetivo no projeto da pasta do turno')

    const texto = contextoDe(await turno(env, 'sessao-alfa', dirs.alfa, 'qual o modelo do relatório e o objetivo do relatório da diretoria?', { contextOnly: true }))
    assert.ok(texto.length > 0, 'o turno de Alfa precisa entregar contexto')
    assert.match(texto, /marcadormemoriaalfa/, 'a memória do projeto da pasta não entrou no turno da própria pasta')
    assert.match(texto, /marcadorobjetivoalfa/, 'o objetivo gravado na pasta não voltou no turno da própria pasta')
    assert.equal(existsSync(caminhoDoRegistroProjetos(casa)), false, 'o caminho do turno escreveu o registro de projetos')
  })
})

test('C10 negativo: projeto alheio não vira escopo, nem pela pasta, nem pelo ID citado na fala, nem pela sessão de outra pasta', async () => {
  await comCasa(async (ambiente) => {
    const { env, casa, dirs } = ambiente
    await semearDuasPastas(ambiente)
    const pedidos = [
      'qual o modelo do relatório e o objetivo do relatório da diretoria?',
      // O ID tem o formato do registro, mas o registro não existe: a citação não traz nada.
      'consulte projeto-alfa: qual o modelo do relatório e o objetivo do relatório da diretoria?'
    ]
    for (const pedido of pedidos) {
      const texto = contextoDe(await turno(env, 'sessao-beta', dirs.beta, pedido, { contextOnly: true }))
      assert.ok(texto.length > 0, 'o turno de Beta precisa entregar contexto')
      assert.doesNotMatch(texto, /marcadormemoriaalfa|marcadorobjetivoalfa/, `projeto de outra pasta entrou no turno de Beta: ${pedido}`)
      assert.match(texto, /marcadormemoriabeta/, 'a memória da própria pasta saiu do turno de Beta')
    }
    assert.equal(existsSync(caminhoDoRegistroProjetos(casa)), false, 'o caminho do turno escreveu o registro de projetos')
  })
})
