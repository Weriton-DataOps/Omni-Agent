// EN5.5d · Revisão da Trama sobre o PR 70: o outro projeto só entra no turno com intenção realmente explícita do
// dono. Pelo hook real (tratarHook em processo), em casa temporária com o registro de projetos:
// - trecho citado é dado, não pedido: fala entre aspas, fala atribuída a terceiro (com ou sem aspas, com rótulo de
//   quem fala) e bloco citado não trazem Beta, mesmo com o verbo de consulta e o ID exato;
// - negação que se refere ao pedido anula, inclusive na oração seguinte ("Não.", "Esqueça.", "não faça isso") e
//   logo depois do ID;
// - a pergunta de estado sobre o projeto atual (com ou sem o ID dele) não traz Beta nem a missão de outra sessão;
// - controles: o pedido próprio e explícito continua trazendo Beta, também com aspas em outro trecho.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { tratarHook } from '../runtime/hook-contexto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en55d-citacao-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  for (const chave of ['OMNI_CASA_BANCO', 'OMNI_CASA_SEM_SQLITE', 'OMNI_FRONTEIRA_WHATSAPP']) delete env[chave]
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

const turno = (env, session_id, cwd, prompt, opcoes) => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
const perguntar = (env, session_id, cwd, prompt) => turno(env, session_id, cwd, prompt, { contextOnly: true }).then(contextoDe)

// Alfa e Beta registrados; Beta com missão OBJ-CIT-BETA; Alfa com a missão da sessão do dono (OBJ-CIT-ALFA) e a de
// OUTRA sessão (OBJ-CIT-ALFA-OUTRA).
async function cenario(env, casa, raiz) {
  const maquina = maquinaDoContrato()
  const dirs = { alfa: join(raiz, 'alfa'), beta: join(raiz, 'beta') }
  await registrarProjeto(casa, { nome: 'Alfa', caminhos: [{ maquina, caminho: dirs.alfa }] })
  await registrarProjeto(casa, { nome: 'Beta', caminhos: [{ maquina, caminho: dirs.beta }] })
  const missao = async (sessao, cwd, objetivo) => {
    await turno(env, sessao, cwd, '/omni:omni')
    await turno(env, sessao, cwd, `Meu objetivo é ${objetivo}.`)
  }
  await missao('sessao-cit-beta', dirs.beta, 'migrar o faturamento OBJ-CIT-BETA para o servidor novo')
  await missao('sessao-cit-outra', dirs.alfa, 'revisar o contrato OBJ-CIT-ALFA-OUTRA do fornecedor')
  await missao('sessao-cit', dirs.alfa, 'fechar o faturamento OBJ-CIT-ALFA da diretoria')
  await sincronizarMissoesDuraveis(casa)
  return dirs
}

test('revisão do PR 70 (hook real): fala citada, atribuída a terceiro ou em bloco citado não traz outro projeto; o pedido próprio traz', () => comCasa(async ({ raiz, env, casa }) => {
  const dirs = await cenario(env, casa, raiz)
  const naoTraz = async (prompt, motivo) => {
    const contexto = await perguntar(env, 'sessao-cit', dirs.alfa, prompt)
    assert.doesNotMatch(contexto, /OBJ-CIT-BETA/, `${motivo}: ${prompt}`)
  }
  await naoTraz('Ele disse: "consulte projeto-beta". Onde paramos com o faturamento?', 'a fala entre aspas de terceiro trouxe Beta')
  await naoTraz('O cliente escreveu “compare com projeto-beta” no e-mail; onde paramos?', 'a fala entre aspas curvas trouxe Beta')
  await naoTraz('O Rick pediu para consultar projeto-beta, mas onde paramos com o faturamento?', 'a fala atribuída sem aspas trouxe Beta')
  await naoTraz('Rick: veja projeto-beta e me diga o estado.', 'a fala com rótulo de quem fala trouxe Beta')
  await naoTraz('> veja projeto-beta e me diga onde paramos\nisso estava no canal; onde paramos com o faturamento?', 'o bloco citado trouxe Beta')
  await naoTraz('Copiei a mensagem: "veja projeto-beta e compare', 'as aspas abertas e não fechadas trouxeram Beta')

  // Controles: o pedido próprio e explícito traz, inclusive com aspas noutro trecho.
  const proprio = await perguntar(env, 'sessao-cit', dirs.alfa, 'veja projeto-beta e me diga se o "faturamento novo" está pronto.')
  assert.match(proprio, /Projeto pedido \(consulta, sem posse\): "[^"]*OBJ-CIT-BETA/, 'controle: o pedido próprio e explícito precisa trazer Beta')
  assert.match(await perguntar(env, 'sessao-cit', dirs.alfa, 'compare com projeto-beta: onde paramos com o faturamento?'), /OBJ-CIT-BETA/)
}))

test('revisão do PR 70 (hook real): negação que se refere ao pedido anula, também na oração seguinte e logo depois do ID; outro pedido depois da negação vale', () => comCasa(async ({ raiz, env, casa }) => {
  const dirs = await cenario(env, casa, raiz)
  const naoTraz = async (prompt, motivo) => {
    const contexto = await perguntar(env, 'sessao-cit', dirs.alfa, prompt)
    assert.doesNotMatch(contexto, /OBJ-CIT-BETA/, `${motivo}: ${prompt}`)
  }
  await naoTraz('Consulte projeto-beta. Não.', 'o "Não." da oração seguinte não anulou o pedido')
  await naoTraz('Veja projeto-beta. Na verdade não faça isso, só me diga onde paramos.', 'a negação que retoma o pedido ("isso") não anulou')
  await naoTraz('Compare com projeto-beta. Esqueça, fica só em Alfa.', 'a retratação na oração seguinte não anulou')
  await naoTraz('veja projeto-beta, não, melhor não.', 'a negação logo depois do ID não anulou')
  // Negar e depois pedir de novo, explicitamente, vale (o último pedido é do dono).
  const depois = await perguntar(env, 'sessao-cit', dirs.alfa, 'Não consulte nada agora. Veja projeto-beta e me diga onde paramos.')
  assert.match(depois, /OBJ-CIT-BETA/, 'controle: o pedido explícito depois da negação precisa valer')
}))

test('revisão do PR 70 (hook real): a pergunta de estado sobre o projeto atual não traz Beta nem a missão de outra sessão', () => comCasa(async ({ raiz, env, casa }) => {
  const dirs = await cenario(env, casa, raiz)
  for (const prompt of ['qual o estado do projeto-alfa?', 'onde paramos?', 'como está o projeto-alfa agora?']) {
    const contexto = await perguntar(env, 'sessao-cit', dirs.alfa, prompt)
    assert.match(contexto, /OBJ-CIT-ALFA da diretoria/, `controle: a missão em foco da sessão precisa estar no turno (${prompt})`)
    assert.doesNotMatch(contexto, /OBJ-CIT-BETA/, `a pergunta sobre o projeto atual trouxe Beta (${prompt})`)
    assert.doesNotMatch(contexto, /OBJ-CIT-ALFA-OUTRA/, `a pergunta sobre o projeto atual trouxe a missão de outra sessão (${prompt})`)
  }
}))
