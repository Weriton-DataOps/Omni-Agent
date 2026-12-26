// EN5.3 · Porta única de percepção (AC30; P1, P4, P12, P15 do 02; C15 do 03). Um detector de origem
// para todos os invólucros; classificação e saída antecipada ANTES de qualquer leitura do registro de
// projetos (exigência de custo do hook); envelope v2 com origem, projeto, sessão e identidade da
// ocorrência que não é sessão + hash do texto. Fixtures sintéticas.
import assert from 'node:assert/strict'
import test from 'node:test'

import { validarEnvelopeV2 } from '../runtime/fundacao/envelope.mjs'
import { detectarOrigem, textoEhNaoDono } from '../runtime/percepcao/origem.mjs'
import { perceber } from '../runtime/percepcao/porta.mjs'
import { incluirProjeto, registroVazio } from '../runtime/percepcao/projetos.mjs'

const AT = '2026-12-25T12:00:00.000Z'
const RAIZ = 'c'.repeat(64)
const PRODUTOR = { componente: 'runtime/percepcao/porta.mjs', versao: '0.45.1', raiz: RAIZ }
const FALA = 'você recusou fazer o que era seu'

const REGISTRO = incluirProjeto(registroVazio(), {
  nome: 'Projeto Alfa',
  caminhos: [{ maquina: 'pc-teste', caminho: 'C:\\Trabalho\\Alfa' }]
}, { at: AT }).registro

function espiaoDoRegistro() {
  const espiao = { leituras: 0 }
  espiao.obterRegistro = async () => { espiao.leituras += 1; return REGISTRO }
  return espiao
}

const opcoes = (espiao, extra = {}) => ({ obterRegistro: espiao.obterRegistro, maquina: 'pc-teste', produtor: PRODUTOR, agora: AT, ...extra })

test('P4/P15: um detector, seis origens; invólucro nunca vira fala do dono e sem fronteira o autor é desconhecido', () => {
  const harness = detectarOrigem({ texto: `<system-reminder>${FALA}</system-reminder>`, fronteira: 'claude-code-prompt' })
  assert.equal(harness.autor.tipo, 'automacao')
  assert.equal(harness.involucro, 'harness:system-reminder')
  assert.equal(harness.fala, null)

  const ide = detectarOrigem({ texto: '<ide_opened_file>O dono abriu C:\\Outro\\x.mjs</ide_opened_file>', fronteira: 'claude-code-prompt' })
  assert.equal(ide.autor.tipo, 'automacao', 'ide_opened_file sozinho não é o dono falando (C15)')
  assert.equal(ide.involucro, 'ide:ide_opened_file')
  assert.equal(ide.fala, null)

  const ideComFala = detectarOrigem({ texto: `<ide_opened_file>abriu x.mjs</ide_opened_file> ${FALA}`, fronteira: 'claude-code-prompt' })
  assert.equal(ideComFala.autor.tipo, 'dono')
  assert.equal(ideComFala.fala, FALA, 'o invólucro do IDE sai; o que o dono escreveu fica')
  assert.deepEqual(ideComFala.involucrosIde, ['ide_opened_file'])

  const whatsapp = detectarOrigem({ texto: `[WhatsApp · Fulano] ${FALA}`, fronteira: 'claude-code-prompt' })
  assert.equal(whatsapp.canal, 'whatsapp')
  assert.equal(whatsapp.autor.tipo, 'desconhecido', 'prefixo no texto não é fronteira verificada do telefone')
  assert.equal(whatsapp.fala, null)
  const whatsappVerificado = detectarOrigem({ texto: `[WhatsApp · Fulano] ${FALA}`, fronteiraWhatsapp: 'whatsapp-telefone-conferido' })
  assert.deepEqual(whatsappVerificado.autor, { tipo: 'dono', fronteira: 'whatsapp-telefone-conferido' })

  const outraSessao = detectarOrigem({ texto: `<cross-session-message from="s2">${FALA}</cross-session-message>`, fronteira: 'claude-code-prompt' })
  assert.equal(outraSessao.autor.tipo, 'agente')

  const automacao = detectarOrigem({ texto: FALA, agentId: 'agente-1', fronteira: 'claude-code-prompt' })
  assert.deepEqual(automacao.autor, { tipo: 'agente', fronteira: 'agent-id' })

  const pc = detectarOrigem({ texto: FALA, fronteira: 'claude-code-prompt' })
  assert.deepEqual(pc.autor, { tipo: 'dono', fronteira: 'claude-code-prompt' })
  assert.equal(pc.fala, FALA)
  assert.equal(detectarOrigem({ texto: FALA }).autor.tipo, 'desconhecido', 'sem fronteira, desconhecido, nunca dono')

  assert.equal(textoEhNaoDono('<ide_opened_file>abriu</ide_opened_file>'), true)
  assert.equal(textoEhNaoDono(`[WhatsApp · Fulano] ${FALA}`), true)
  assert.equal(textoEhNaoDono(FALA), false)
})

test('custo: PostToolUse tranquilo e invólucro não dono saem sem ler o registro; a fala do dono lê uma vez', async () => {
  const tranquilo = espiaoDoRegistro()
  const ferramenta = await perceber({ hook_event_name: 'PostToolUse', session_id: 's1', tool_use_id: 'toolu_01A', cwd: 'C:\\Trabalho\\Alfa' }, opcoes(tranquilo))
  assert.equal(tranquilo.leituras, 0, 'PostToolUse tranquilo não precisa de projeto')
  assert.equal(ferramenta.ok, true, JSON.stringify(ferramenta.erros))
  assert.equal(ferramenta.envelope.projetoEstado, 'nao-consultado')
  assert.equal(ferramenta.envelope.tipo, 'ferramenta')

  const involucro = espiaoDoRegistro()
  const harness = await perceber({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: `<task-notification>${FALA}</task-notification>`, cwd: 'C:\\Trabalho\\Alfa' }, opcoes(involucro))
  assert.equal(involucro.leituras, 0, 'invólucro não dono não precisa de projeto')
  assert.equal(harness.envelope.autor.tipo, 'automacao')

  const dono = espiaoDoRegistro()
  const fala = await perceber({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: FALA, cwd: 'C:\\Trabalho\\Alfa\\runtime' }, opcoes(dono))
  assert.equal(dono.leituras, 1)
  assert.equal(fala.ok, true, JSON.stringify(fala.erros))
  assert.equal(fala.envelope.projeto, 'projeto-projeto-alfa')
  assert.equal(fala.envelope.projetoEstado, 'resolvido')
  assert.equal(fala.envelope.sessao, 's1')
  assert.deepEqual(fala.envelope.autor, { tipo: 'dono', fronteira: 'claude-code-prompt' })
  assert.deepEqual(validarEnvelopeV2(fala.envelope), { ok: true, erros: [] })

  const falhou = espiaoDoRegistro()
  await perceber({ hook_event_name: 'PostToolUseFailure', session_id: 's1', tool_use_id: 'toolu_01B', cwd: 'C:\\Trabalho\\Alfa' }, opcoes(falhou))
  assert.equal(falhou.leituras, 1, 'falha de ferramenta precisa do projeto')
})

test('caminho desconhecido: o envelope sai sem projeto e com a pendência explícita, nunca adivinhada', async () => {
  const espiao = espiaoDoRegistro()
  const r = await perceber({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: FALA, cwd: 'C:\\Trabalho\\Squad' }, opcoes(espiao))
  assert.equal(r.ok, true, JSON.stringify(r.erros))
  assert.equal(r.envelope.projeto, null)
  assert.equal(r.envelope.projetoEstado, 'desconhecido-pendente')
  assert.equal(r.projeto.estado, 'desconhecido-pendente')
})

test('P12/P2: falas iguais na mesma sessão são duas ocorrências; o mesmo id nativo reentregue é uma só', async () => {
  const espiao = espiaoDoRegistro()
  const prompt = { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: FALA, cwd: 'C:\\Trabalho\\Alfa' }
  const primeira = await perceber(prompt, opcoes(espiao))
  const segunda = await perceber(prompt, opcoes(espiao))
  assert.notEqual(primeira.envelope.id, segunda.envelope.id, 'mesma frase, ocorrências distintas')
  assert.equal(primeira.envelope.digital, segunda.envelope.digital, 'a semelhança de conteúdo fica na digital')
  assert.equal(primeira.envelope.identidade, 'incerta', 'sem id nativo nem ocorrência, a identidade é declarada incerta')

  const comOcorrencia = { ...prompt, ocorrencia: 'linha-42' }
  assert.equal((await perceber(comOcorrencia, opcoes(espiao))).envelope.id, (await perceber(comOcorrencia, opcoes(espiao))).envelope.id)

  const ferramenta = { hook_event_name: 'PostToolUse', session_id: 's1', tool_use_id: 'toolu_01A' }
  const a = await perceber(ferramenta, opcoes(espiao))
  const b = await perceber(ferramenta, opcoes(espiao))
  assert.equal(a.envelope.id, b.envelope.id, 'o mesmo hook reenviado é o mesmo evento')
  assert.equal(a.envelope.identidade, 'nativa')
  assert.deepEqual(a.envelope.refs, [{ tipo: 'tool-use', valor: 'toolu_01A' }])
})

test('P1: envelope fora do contrato é rejeitado com motivo, sem lançar', async () => {
  const espiao = espiaoDoRegistro()
  const r = await perceber({ hook_event_name: 'PostToolUse', session_id: 's1', tool_use_id: 'toolu_01A' }, opcoes(espiao, { maquina: 'PC Casa/1' }))
  assert.equal(r.ok, false)
  assert.deepEqual(r.erros, ['envelope.maquina: formato inválido'])
  assert.equal(r.envelope, null)
})
