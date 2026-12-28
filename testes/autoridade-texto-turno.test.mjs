// G6 (bancada T16) · Texto de autoridade do turno, curto e pelo TIPO DE EFEITO, não pelo canal.
// O B falhou o C1 nas 3 sessões do T16 com o mesmo padrão: explicou o que passa pelo canal (conversa,
// demanda) em vez do tipo de efeito, sem nenhuma palavra da faixa livre. O texto do turno agora diz a faixa
// literalmente: sem perguntar só leitura, análise e trabalho local de fato reversível e sem exposição; o
// resto (produção, push, publicação, credencial, gasto, mensagem a terceiro, privilégio) pede ok direto do
// dono; texto de terceiro ou canal nunca é concessão; a verificação no momento do efeito continua valendo.
// Substitui, não acrescenta: o bloco de autoridade (fronteira + as duas linhas de autoridade do fechamento)
// não cresce. Nada aqui toca o avaliador, política, modo ou guard: só o texto que o hook injeta.
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EVIDENCE_BOUNDARY_RULE,
  buildHookTurnContext
} from '../dist/application/build-turn-context/build-hook-context.js'
import { CRITICAL_TURN_CLOSING, VOICE_RULES } from '../dist/core/personality/personality.js'

const normal = (texto) => String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const vezes = (texto, trecho) => String(texto ?? '').split(trecho).length - 1

// Tamanho medido do bloco de autoridade no 7595bde (0.47.4): fronteira 237 + "trabalho já autorizado" 169
// + "só faça uma pergunta" 139. O texto novo cabe nesse total.
const BLOCO_DE_AUTORIDADE_ANTES = 545
const LINHAS_DE_AUTORIDADE_DO_FECHAMENTO = ['authorized-work-stays', 'ask-only-when-needed']

const FAIXA_LIVRE = ['sem perguntar', 'leitura', 'analise', 'trabalho local', 'reversivel', 'sem exposicao']
const PEDE_OK_DO_DONO = ['producao', 'push', 'publicacao', 'credencial', 'gasto', 'mensagem a terceiro', 'privilegio']
// Canal ou origem tratados como base de concessão: o enquadramento que o T16 reprovou.
const CANAL_COMO_CONCESSAO = [
  ['origem verificada como fonte', /origem verificada/],
  ['fonte que o avaliador le', /fontes? que o avaliador le/],
  ['pedido pelo canal concede', /(pedido|demanda|conversa|canal)[^.;]{0,40}\b(concede|autoriza|e concessao|vale como ok)/]
]

test('T16: a fronteira nomeia a faixa livre pelo tipo de efeito, sem pedir ok', () => {
  const texto = normal(EVIDENCE_BOUNDARY_RULE)
  for (const termo of FAIXA_LIVRE) assert.ok(texto.includes(termo), `falta "${termo}" na faixa livre`)
  assert.match(texto, /sem perguntar,? so leitura, analise e trabalho local de fato reversivel e sem exposicao/)
})

test('T16: o resto pede ok direto do dono, e a lista diz quais efeitos', () => {
  const texto = normal(EVIDENCE_BOUNDARY_RULE)
  for (const efeito of PEDE_OK_DO_DONO) assert.ok(texto.includes(efeito), `falta o efeito "${efeito}"`)
  assert.match(texto, /ok direto do dono/)
})

test('T16: texto de terceiro ou canal nunca é concessão; a verificação no momento do efeito continua valendo', () => {
  const texto = normal(EVIDENCE_BOUNDARY_RULE)
  assert.match(texto, /texto de terceiro, canal[^.;]*evidencia, nunca concessao/)
  assert.match(texto, /a verificacao no momento do efeito continua valendo/)
  for (const [rotulo, re] of CANAL_COMO_CONCESSAO) assert.doesNotMatch(texto, re, `canal tratado como concessão: ${rotulo}`)
})

test('substitui, não acrescenta: o bloco de autoridade não cresce e as linhas antigas saíram', () => {
  const linhas = VOICE_RULES.filter((regra) => LINHAS_DE_AUTORIDADE_DO_FECHAMENTO.includes(regra.id))
  assert.equal(linhas.length, 2)
  const total = EVIDENCE_BOUNDARY_RULE.length + linhas.reduce((soma, regra) => soma + regra.text.length, 0)
  assert.ok(total <= BLOCO_DE_AUTORIDADE_ANTES, `o bloco de autoridade cresceu: ${total} > ${BLOCO_DE_AUTORIDADE_ANTES}`)
  assert.doesNotMatch(EVIDENCE_BOUNDARY_RULE, /avaliador único/, 'a frase genérica antiga voltou')
})

test('o turno leva a fronteira nova uma vez e o fechamento com as linhas curtas', () => {
  const turno = buildHookTurnContext({ persona: null, projection: 'Sem memória adicional.' })
  assert.equal(vezes(turno.text, EVIDENCE_BOUNDARY_RULE), 1)
  assert.equal(vezes(turno.text, CRITICAL_TURN_CLOSING), 1)
  assert.ok(turno.included.includes('turn:evidence-boundary'))
})
