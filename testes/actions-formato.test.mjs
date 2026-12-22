import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  resumir, lerVeredito, lerPotencial, lerHistorico, lerProjetosTexto, SLUG
} from '../runtime/actions/formato.mjs'

const AGORA = new Date(2026, 10, 5, 9, 0).getTime()

const PONTO = `# Ponto de teste

**Status:** em teste — algo
**Aberto em:** 01/11/2026
**Origem:** Weriton
**Estágio:** semente
**Prazo do veredito:** 03/11/2026
**Potencial:** ▲▲▲ — promete
**Projeto ligado:** Omni

## Contexto

texto

## Histórico

- 01/11/2026 — aberto
  com continuação
- 02/11/2026 (visita 7h) — conferido
  - sub-item
`

test('formato: resumo do ponto, ▲▲▲ em semente cai para ▲▲, prazo vencido', () => {
  const r = resumir('ponto-de-teste', PONTO, 0, AGORA)
  assert.equal(r.titulo, 'Ponto de teste')
  assert.equal(r.status, 'em teste — algo')
  assert.equal(r.estagio, 'semente')
  assert.deepEqual(r.potencial, { nivel: 2, motivo: 'promete', rebaixado: true })
  assert.equal(r.vencido, true)
  assert.equal(r.diasParaPrazo, -2)
  assert.equal(r.idadeDias, 4)
  assert.equal(r.ilegivel, false)
  assert.deepEqual(r.ultimo, { data: '02/11/2026', texto: 'conferido' })
})

test('formato: ponto sem "Aberto em" é ilegível', () => {
  assert.equal(resumir('x', '# X\n', 0, AGORA).ilegivel, true)
})

test('formato: as quatro formas de veredito e a desconhecida', () => {
  assert.deepEqual(lerVeredito('arquivado — sem uso'), { tipo: 'arquivado', motivo: 'sem uso' })
  assert.deepEqual(lerVeredito('dormente até 01/12/2026 — depois'), { tipo: 'dormente', ate: '01/12/2026', motivo: 'depois' })
  assert.deepEqual(lerVeredito('vira projeto — vale'), { tipo: 'projeto', motivo: 'vale' })
  assert.deepEqual(lerVeredito('entra em Omni — cabe lá'), { tipo: 'entra', projeto: 'Omni', motivo: 'cabe lá' })
  assert.deepEqual(lerVeredito('talvez'), { tipo: 'outro', motivo: 'talvez' })
  assert.equal(lerVeredito(''), null)
})

test('formato: veredito dormente vencido volta a pedir decisão', () => {
  const t = PONTO.replace('**Projeto ligado:** Omni', '**Projeto ligado:** Omni\n**Veredito:** dormente até 04/11/2026 — espera')
  const r = resumir('p', t, 0, AGORA)
  assert.equal(r.estagio, 'veredito')
  assert.equal(r.vencido, true)
})

test('formato: potencial sem ▲ é nível 0', () => {
  assert.deepEqual(lerPotencial('', 'semente'), { nivel: 0, motivo: '', rebaixado: false })
})

test('formato: histórico em blocos, com continuação e sub-itens', () => {
  const h = lerHistorico(PONTO)
  assert.equal(h.length, 2)
  assert.deepEqual(h[0], { ordem: 1, data: '01/11/2026', texto: '- 01/11/2026 — aberto\n  com continuação' })
  assert.equal(h[1].data, '02/11/2026')
  assert.equal(h[1].texto, '- 02/11/2026 (visita 7h) — conferido\n  - sub-item')
})

test('formato: projetos.md em blocos, entregas e proposto pelo Omni', () => {
  const texto = `# Projetos

## Alfa
**Pasta:** —
**Fase:** construção
**Dor do momento:** prazo
**Plano de origem:** —
**Ideias ligadas:** ponto-a (vira projeto), ponto-b
**Entregas:**
- [x] base — 01/11/2026
- [ ] tela — 10/11/2026
- [ ] extra (proposto pelo Omni)
`
  const { projetos } = lerProjetosTexto(texto, { arquivo: 'C:\\A\\projetos.md', raiz: 'C:\\A', agora: AGORA })
  assert.equal(projetos.length, 1)
  const p = projetos[0]
  assert.equal(p.nome, 'Alfa')
  assert.deepEqual(p.ideias, ['ponto-a', 'ponto-b'])
  assert.equal(p.itens.length, 3)
  assert.equal(p.itens[2].proposto, true)
  assert.equal(p.proximo.titulo, 'tela')
  assert.equal(p.proximo.dias, 5)
})
