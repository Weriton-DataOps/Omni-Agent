// EN5.3 · O turno recebe 0 missão e 0 continuidade de outro projeto (AC30; C1 e C4 do 03; RV4).
// Função pura de escopo no runtime: hoje build-turn-context.ts escolhe a sessão viva mais recente de
// QUALQUER projeto (:509-511). A costura no TS é do integrador; aqui só a regra e a prova.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import { escoparContextoEstruturado, escoparContinuidadeDoTurno } from '../runtime/percepcao/escopo.mjs'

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

// EN5.3c (caso a da revisão da Trama): a sessão que mudou o cwd de Alfa para Beta. Projeto conhecido
// divergente prevalece sobre a própria sessão, com motivo estável; salvo projeto solicitado no turno.
const SESSAO_MUDA = [{ id: 'session-m', sessionFingerprint: digital('sessao-muda'), projectId: 'projeto-alfa', objective: 'Alfa', state: 'active', updatedAt: '2026-12-25T10:00:00.000Z' }]
const MISSOES_MUDA = [
  { id: 'mission-m', objective: 'missão herdada de Alfa', payload: { sessionId: 'session-m' } },
  { id: 'mission-m-beta', objective: 'missão da sessão declarada em Beta', payload: { sessionId: 'session-m', projectId: 'projeto-beta' } }
]

test('caso (a), ciclo: no turno de Beta, sessão e missão da própria sessão com projeto Alfa saem com motivo estável; solicitado Alfa, entram', () => {
  const r = escoparContinuidadeDoTurno({ sessoes: SESSAO_MUDA, missoes: MISSOES_MUDA }, { sessaoAtual: 'sessao-muda', projetoAtual: 'projeto-beta' })
  assert.deepEqual(r.sessoes.map((s) => s.id), [], 'caso (a): a sessão de Alfa entrou no turno de Beta pela digital')
  assert.deepEqual(r.missoes.map((m) => m.id), ['mission-m-beta'])
  assert.deepEqual(r.excluidas, [
    { tipo: 'sessao', id: 'session-m', motivo: 'outro-projeto-mesma-sessao' },
    { tipo: 'missao', id: 'mission-m', motivo: 'outro-projeto-mesma-sessao' }
  ])
  const comparando = escoparContinuidadeDoTurno({ sessoes: SESSAO_MUDA, missoes: MISSOES_MUDA }, { sessaoAtual: 'sessao-muda', projetoAtual: 'projeto-beta', projetosSolicitados: ['projeto-alfa'] })
  assert.deepEqual(comparando.sessoes.map((s) => s.id), ['session-m'], 'comparação solicitada: Alfa pedido no turno precisa entrar')
  assert.deepEqual(comparando.missoes.map((m) => m.id), ['mission-m', 'mission-m-beta'])
  assert.deepEqual(comparando.excluidas, [])
  const semProjeto = escoparContinuidadeDoTurno({ sessoes: SESSAO_MUDA, missoes: MISSOES_MUDA }, { sessaoAtual: 'sessao-muda', projetoAtual: null })
  assert.deepEqual(semProjeto.sessoes.map((s) => s.id), ['session-m'], 'turno sem projeto conhecido: a sessão decide, como antes')
  assert.deepEqual(semProjeto.missoes.map((m) => m.id), ['mission-m', 'mission-m-beta'])
})

test('caso (a), estruturado: checkpoint e descoberta de Alfa da própria sessão saem do turno de Beta com motivo estável; sem projeto, entram; solicitado, entram', () => {
  const propria = digital('sessao-muda')
  const loja = {
    checkpoints: [
      { id: 'c-alfa', projectId: 'projeto-alfa', sessionFingerprint: propria },
      { id: 'c-sessao', sessionFingerprint: propria },
      { id: 'c-alfa-outra', projectId: 'projeto-alfa', sessionFingerprint: digital('sessao-outra') },
      { id: 'c-beta', projectId: 'projeto-beta', sessionFingerprint: digital('sessao-outra') }
    ],
    backlog: [{ id: 'd-alfa', projectId: 'projeto-alfa', sessionFingerprint: propria }]
  }
  const r = escoparContextoEstruturado(loja, { sessaoAtual: 'sessao-muda', projetoAtual: 'projeto-beta' })
  assert.deepEqual(r.checkpoints.map((c) => c.id), ['c-sessao', 'c-beta'], 'caso (a): o checkpoint de Alfa entrou no turno de Beta pela digital da sessão')
  assert.deepEqual(r.backlog, [])
  assert.deepEqual(r.excluidas, [
    { tipo: 'checkpoint', id: 'c-alfa', motivo: 'outro-projeto-mesma-sessao' },
    { tipo: 'checkpoint', id: 'c-alfa-outra', motivo: 'outro-projeto' },
    { tipo: 'descoberta', id: 'd-alfa', motivo: 'outro-projeto-mesma-sessao' }
  ])
  const comparando = escoparContextoEstruturado(loja, { sessaoAtual: 'sessao-muda', projetoAtual: 'projeto-beta', projetosSolicitados: ['projeto-alfa'] })
  assert.deepEqual(comparando.checkpoints.map((c) => c.id), ['c-alfa', 'c-sessao', 'c-alfa-outra', 'c-beta'], 'comparação solicitada: Alfa pedido no turno precisa entrar')
  assert.deepEqual(comparando.backlog.map((d) => d.id), ['d-alfa'])
  const semProjeto = escoparContextoEstruturado(loja, { sessaoAtual: 'sessao-muda', projetoAtual: null })
  assert.deepEqual(semProjeto.checkpoints.map((c) => c.id), ['c-alfa', 'c-sessao'], 'turno sem projeto conhecido: a sessão decide, como antes')
})
