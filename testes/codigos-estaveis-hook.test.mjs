import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm as removerFixture, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import {
  caminhoDaAutomacaoFalhas,
  lerAutomacaoFalhas,
  sincronizarAutomacaoFalhas
} from '../runtime/automacao-falhas.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { lerFalhas, registrarFalha } from '../runtime/falhas.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'

// Códigos estáveis no caminho do árbitro e do observador de prompt (anexo do EN3.4; uso real de
// 25/12: "arbitro-automacoes: Error" num UserPromptSubmit de 7,1 s e, às 03:02Z,
// "aprendizado-operacional: Error" e "observador-prompt-operacional: Error" num de 9,8 s). Trava
// ocupada e store fora do contrato chegam ao aviso do turno como Nome/CODIGO, nunca com o texto do
// erro; a espera e o fail-closed não mudam.

const rm = (path) => removerFixture(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
const TEXTO_DO_ERRO = /ocupad[oa] por outra escrita|mais nov[oa] que este plugin|fora do contrato/u
const ERRO_SEM_CODIGO = (componente) => new RegExp(`${componente}: [A-Za-z]*Error(?!/OMNI_)`, 'u')

async function sessaoAtiva(prefixo) {
  const raiz = await mkdtemp(join(tmpdir(), prefixo))
  const env = { OMNI_HOME: join(raiz, 'omni-home'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  const sessionId = 'sessao-codigos-estaveis'
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt: '/omni:omni', cwd: raiz }, env)
  return { raiz, env, casa: env.OMNI_HOME, sessionId }
}

function texto(saida) {
  return saida?.hookSpecificOutput?.additionalContext ?? ''
}

async function ocupar(caminho) {
  await mkdir(dirname(caminho), { recursive: true })
  await writeFile(caminho, 'ocupada por outro processo sintetico\n', { flag: 'wx' })
}

function ferramentaDoDono(ambiente, numero) {
  return {
    hook_event_name: 'PostToolUse',
    session_id: ambiente.sessionId,
    tool_use_id: `ferramenta-do-dono-${numero}`,
    tool_name: 'Read',
    tool_input: { file_path: join(ambiente.raiz, 'leia-me-sintetico.txt') },
    tool_response: { ok: true },
    cwd: ambiente.raiz
  }
}

function pedido(ambiente, prompt) {
  return { hook_event_name: 'UserPromptSubmit', session_id: ambiente.sessionId, prompt, cwd: ambiente.raiz }
}

async function candidatoFalha(casa) {
  for (let indice = 1; indice <= 3; indice += 1) {
    await registrarFalha(casa, {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'tool-error',
      signature: 'falha sintetica dos codigos estaveis',
      evidenceId: `codigos-run-${indice}`
    })
  }
  await sincronizarAutomacaoFalhas(casa)
}

test('árbitro: trava do registro de falhas ocupada chega ao aviso com o código e nada é despachado até a trava sair', async () => {
  const ambiente = await sessaoAtiva('omni-codigo-arbitro-registro-')
  const trava = join(ambiente.casa, 'learning', 'failures.lock')
  try {
    // O despacho exige turno auditado do dono, como na continuação de fila real.
    await tratarHook(pedido(ambiente, 'execute os testes locais sinteticos e corrija as falhas'), ambiente.env)
    await candidatoFalha(ambiente.casa)
    const antes = (await lerAutomacaoFalhas(ambiente.casa)).jobs[0]
    assert.equal(antes.state, 'queued')

    await ocupar(trava)
    const travado = await tratarHook(ferramentaDoDono(ambiente, 1), ambiente.env)
    assert.match(texto(travado), /arbitro-automacoes: Error\/OMNI_REGISTRO_FALHAS_TRAVA_OCUPADA/u)
    assert.doesNotMatch(texto(travado), TEXTO_DO_ERRO)
    assert.doesNotMatch(texto(travado), /failure-dispatch-required/u)
    const parado = (await lerAutomacaoFalhas(ambiente.casa)).jobs[0]
    assert.equal(parado.dispatchState, antes.dispatchState)
    assert.equal(parado.dispatchGeneration, antes.dispatchGeneration)

    // Fail-closed sem perda: com a trava livre, a continuação de fila despacha o mesmo job.
    await unlink(trava)
    const livre = await tratarHook(ferramentaDoDono(ambiente, 2), ambiente.env)
    assert.match(texto(livre), /failure-dispatch-required/u)
    assert.doesNotMatch(texto(livre), /arbitro-automacoes:/u)
  } finally {
    await unlink(trava).catch(() => undefined)
    await rm(ambiente.raiz)
  }
})

test('árbitro: trava da automação de falhas ocupada e store dela em contrato futuro chegam ao aviso com o código', async () => {
  const ambiente = await sessaoAtiva('omni-codigo-arbitro-automacao-')
  const trava = join(ambiente.casa, 'learning', 'failure-automation.lock')
  try {
    await ocupar(trava)
    const travado = await tratarHook(ferramentaDoDono(ambiente, 1), ambiente.env)
    assert.match(texto(travado), /arbitro-automacoes: Error\/OMNI_FALHAS_TRAVA_OCUPADA/u)
    assert.doesNotMatch(texto(travado), TEXTO_DO_ERRO)
    await unlink(trava)

    const caminho = caminhoDaAutomacaoFalhas(ambiente.casa)
    const futuro = `${JSON.stringify({ schemaVersion: 99, jobs: [] }, null, 2)}\n`
    await mkdir(dirname(caminho), { recursive: true })
    await writeFile(caminho, futuro, 'utf8')
    const recusado = await tratarHook(ferramentaDoDono(ambiente, 2), ambiente.env)
    assert.match(texto(recusado), /arbitro-automacoes: Error\/OMNI_FALHAS_CONTRATO_FUTURO/u)
    assert.doesNotMatch(texto(recusado), TEXTO_DO_ERRO)
    assert.equal(await readFile(caminho, 'utf8'), futuro)
  } finally {
    await unlink(trava).catch(() => undefined)
    await rm(ambiente.raiz)
  }
})

test('observador de prompt: a trava do ciclo ocupada chega ao campo da observação com o código; o aprendizado e o contexto só leem e não esperam a trava', async () => {
  const ambiente = await sessaoAtiva('omni-codigo-observador-ciclo-')
  const trava = join(ambiente.casa, 'runs', 'operational-cycle.lock')
  try {
    await ocupar(trava)
    const saida = await tratarHook(pedido(ambiente, 'Revise o resumo sintetico do dia.'), ambiente.env)
    assert.match(texto(saida), /observador-prompt-operacional: Error\/OMNI_CICLO_TRAVA_OCUPADA/u)
    assert.doesNotMatch(texto(saida), ERRO_SEM_CODIGO('observador-prompt-operacional'))
    assert.doesNotMatch(texto(saida), TEXTO_DO_ERRO)
    // Ler não grava (EN3.2; revisão do #43, latência perto do limite de 10 s): o aprendizado e o contexto
    // da memória só leem o ciclo e não esperam a trava; o observador (grava) segue degradando com o código.
    // O árbitro também só lê o ciclo desde o EN5.4 r5 e não espera a trava do gravador. O código do
    // aprendizado segue provado com a trava do store de melhorias.
    assert.doesNotMatch(texto(saida), /aprendizado-operacional:/u)
    assert.doesNotMatch(texto(saida), /contexto-memoria:/u)
  } finally {
    await unlink(trava).catch(() => undefined)
    await rm(ambiente.raiz)
  }
})

test('observador de prompt: correção do dono com o registro de falhas ocupado chega ao campo com o código', async () => {
  const ambiente = await sessaoAtiva('omni-codigo-observador-registro-')
  const trava = join(ambiente.casa, 'learning', 'failures.lock')
  try {
    await ocupar(trava)
    // Casa com a correção learning-not-recorded: o observador chama registrarFalha dentro do try.
    const saida = await tratarHook(pedido(ambiente, 'Voce nao aprendeu com a correcao sintetica de ontem.'), ambiente.env)
    assert.match(texto(saida), /observador-prompt-operacional: Error\/OMNI_REGISTRO_FALHAS_TRAVA_OCUPADA/u)
    assert.doesNotMatch(texto(saida), ERRO_SEM_CODIGO('observador-prompt-operacional'))
    assert.doesNotMatch(texto(saida), TEXTO_DO_ERRO)
  } finally {
    await unlink(trava).catch(() => undefined)
    await rm(ambiente.raiz)
  }
})

test('observador de prompt: a trava do store de melhorias ocupada chega ao campo da observação com o código, como no aprendizado', async () => {
  const ambiente = await sessaoAtiva('omni-codigo-observador-melhorias-')
  const trava = join(ambiente.casa, 'runs', 'operational-improvement-automation.lock')
  try {
    // EN5.11 r2: a pasta do turno está no registro, então o produtor manda o projeto e a lição tem escopo
    // (sem ele, a lição ficaria fora e o store de melhorias nem seria tocado).
    await registrarProjeto(ambiente.casa, { nome: 'Codigos Estaveis', caminhos: [{ maquina: maquinaDoContrato(), caminho: ambiente.raiz }] })
    // Primeira correção task-not-started (destino procedure): a candidata fica observando.
    const primeira = await tratarHook(pedido(ambiente, 'Voce nao rodou o teste sintetico de ontem.'), ambiente.env)
    assert.doesNotMatch(texto(primeira), /observador-prompt-operacional:|aprendizado-operacional:/u)
    await ocupar(trava)
    // A segunda deixa a candidata pronta; aprender a lição grava no store de melhorias, ocupado.
    const saida = await tratarHook(pedido(ambiente, 'De novo: voce nao rodou o teste sintetico combinado.'), ambiente.env)
    assert.match(texto(saida), /observador-prompt-operacional: Error\/OMNI_MELHORIAS_TRAVA_OCUPADA/u)
    assert.match(texto(saida), /aprendizado-operacional: Error\/OMNI_MELHORIAS_TRAVA_OCUPADA/u)
    assert.doesNotMatch(texto(saida), ERRO_SEM_CODIGO('observador-prompt-operacional'))
    assert.doesNotMatch(texto(saida), ERRO_SEM_CODIGO('aprendizado-operacional'))
    assert.doesNotMatch(texto(saida), TEXTO_DO_ERRO)
  } finally {
    await unlink(trava).catch(() => undefined)
    await rm(ambiente.raiz)
  }
})

test('stores do caminho do árbitro lançam com código próprio, sem encurtar a espera da trava', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-codigos-stores-'))
  try {
    const trava = join(casa, 'learning', 'failures.lock')
    await ocupar(trava)
    const inicio = Date.now()
    await assert.rejects(lerFalhas(casa), { code: 'OMNI_REGISTRO_FALHAS_TRAVA_OCUPADA' })
    assert.ok(Date.now() - inicio >= 1_500, 'a espera da trava do registro de falhas não pode encolher')
    await unlink(trava)

    await mkdir(join(casa, 'runs'), { recursive: true })
    const ciclo = join(casa, 'runs', 'operational-cycle.json')
    await writeFile(ciclo, `${JSON.stringify({ schemaVersion: 99, delegations: [], events: [], improvementCandidates: [] })}\n`)
    await assert.rejects(lerCicloOperacional(casa), { code: 'OMNI_CICLO_CONTRATO_FUTURO' })
    await writeFile(ciclo, `${JSON.stringify({ schemaVersion: 1, store: { id: 'outro' }, delegations: [], events: [], improvementCandidates: [] })}\n`)
    await assert.rejects(lerCicloOperacional(casa), { code: 'OMNI_CICLO_FORA_DO_CONTRATO' })

    const automacao = caminhoDaAutomacaoFalhas(casa)
    await mkdir(dirname(automacao), { recursive: true })
    await writeFile(automacao, `${JSON.stringify({ schemaVersion: 99, jobs: [] })}\n`)
    await assert.rejects(lerAutomacaoFalhas(casa), { code: 'OMNI_FALHAS_CONTRATO_FUTURO' })
    await writeFile(automacao, `${JSON.stringify({ schemaVersion: 6, store: { id: 'outro' }, jobs: [] })}\n`)
    await assert.rejects(lerAutomacaoFalhas(casa), { code: 'OMNI_FALHAS_FORA_DO_CONTRATO' })
  } finally {
    await rm(casa)
  }
})
