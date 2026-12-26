// EN5.3 · O turno recebe 0 missão e 0 continuidade de outro projeto (AC30; C1 e C4 do 03; RV4).
// Função pura de escopo no runtime: hoje build-turn-context.ts escolhe a sessão viva mais recente de
// QUALQUER projeto (:509-511). A costura no TS é do integrador; aqui só a regra e a prova.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import { escoparContinuidadeDoTurno } from '../runtime/percepcao/escopo.mjs'

const digital = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')

const SESSOES = [
  { id: 'session-a1', sessionFingerprint: digital('sessao-a1'), projectId: 'projeto-alfa', objective: 'fechar o relatório de Alfa', state: 'active', updatedAt: '2026-12-25T10:00:00.000Z' },
  { id: 'session-a2', sessionFingerprint: digital('sessao-a2'), projectId: 'projeto-alfa', objective: 'revisar Alfa', state: 'active', updatedAt: '2026-12-25T09:00:00.000Z' },
  { id: 'session-b1', sessionFingerprint: digital('sessao-b1'), projectId: 'projeto-beta', objective: 'migrar Beta', state: 'active', updatedAt: '2026-12-25T11:00:00.000Z' },
  { id: 'session-x', sessionFingerprint: digital('sessao-x'), objective: 'sessão antiga sem projeto', state: 'active', updatedAt: '2026-12-25T11:30:00.000Z' }
]
const MISSOES = [
  { id: 'mission-a', objective: 'missão de Alfa', payload: { sessionId: 'session-a2' } },
  { id: 'mission-b', objective: 'missão de Beta', payload: { sessionId: 'session-b1' } },
  { id: 'mission-solta', objective: 'missão sem sessão conhecida', payload: { sessionId: 'session-que-nao-existe' } },
  { id: 'mission-beta-direta', objective: 'missão marcada com o projeto', payload: { projectId: 'projeto-beta' } }
]

test('C4: no turno de Alfa entra só o que é de Alfa; Beta, sem projeto e solta ficam de fora com motivo', () => {
  const r = escoparContinuidadeDoTurno({ sessoes: SESSOES, missoes: MISSOES }, { sessaoAtual: 'sessao-a1', projetoAtual: 'projeto-alfa' })
  assert.deepEqual(r.sessoes.map((s) => s.id), ['session-a1', 'session-a2'])
  assert.deepEqual(r.missoes.map((m) => m.id), ['mission-a'])
  assert.deepEqual(r.excluidas, [
    { tipo: 'sessao', id: 'session-b1', motivo: 'outro-projeto' },
    { tipo: 'sessao', id: 'session-x', motivo: 'projeto-desconhecido' },
    { tipo: 'missao', id: 'mission-b', motivo: 'outro-projeto' },
    { tipo: 'missao', id: 'mission-solta', motivo: 'projeto-desconhecido' },
    { tipo: 'missao', id: 'mission-beta-direta', motivo: 'outro-projeto' }
  ])
  // a mais recente de todas (session-x, 11:30) é exatamente a que o TS escolheria hoje
  assert.ok(!r.sessoes.some((s) => s.projectId !== 'projeto-alfa' && s.sessionFingerprint !== digital('sessao-a1')))
})

test('projeto do turno desconhecido ou ambíguo: só a própria sessão, nunca a recência global', () => {
  const r = escoparContinuidadeDoTurno({ sessoes: SESSOES, missoes: MISSOES }, { sessaoAtual: 'sessao-x', projetoAtual: null })
  assert.deepEqual(r.sessoes.map((s) => s.id), ['session-x'])
  assert.deepEqual(r.missoes, [])
  const nada = escoparContinuidadeDoTurno({ sessoes: SESSOES, missoes: MISSOES }, {})
  assert.deepEqual(nada.sessoes, [])
  assert.deepEqual(nada.missoes, [])
})
