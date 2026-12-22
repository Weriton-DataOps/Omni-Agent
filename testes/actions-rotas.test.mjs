// As rotas do Actions, nativas do Omni (22/12/2026): a tabela pura que a API da casa, as mãos e o carteiro
// usam, cada um com o seu escopo. As guardas valem igual para as três bocas: rota e método (404 / 405),
// escopo (403), corpo objeto (400), e a campainha só toca depois do banco, sem desfazer a escrita.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ESCOPOS, criarActions, tabelaDeRotas } from '../runtime/actions/rotas.mjs'

const AGORA = Date.parse('2026-12-22T10:00:00-03:00')
const PONTO = '# Ideia\n\n**Status:** aberto\n**Aberto em:** 01/11/2026\n**Estágio:** em teste\n**Pra você:** olhar\n\n## Histórico\n\n- 01/11/2026 — aberto\n'

function preparar(t, extra = {}) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-actions-rotas-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  writeFileSync(join(raiz, 'pontos', 'ideia.md'), PONTO)
  const env = { ...process.env, OMNI_CASA_BANCO: join(pasta, 'banco') }
  const despachos = []
  const actions = criarActions({ casa: pasta, env, raiz, relogio: () => AGORA, maquina: 'teste', aoDespachar: (id) => despachos.push(id), ...extra })
  actions.reconciliar()
  return { actions, despachos }
}

test('os três escopos e toda rota com pelo menos um deles; escrita nunca é de qualquer um', () => {
  assert.deepEqual(ESCOPOS, ['tela', 'visita', 'ponte'])
  const rotas = tabelaDeRotas()
  assert.ok(rotas.length >= 25, `${rotas.length} rotas`)
  for (const r of rotas) {
    assert.match(r.padrao, /^\^\/v1\/actions\//, r.padrao)
    assert.ok(r.escopos.length > 0)
    if (r.metodo !== 'GET') assert.ok(!r.escopos.includes('qualquer'), `${r.metodo} ${r.padrao}`)
  }
  // a fila de projetos e a gravação de conversas e resumos são só da ponte
  const so = (metodo, padrao) => rotas.find((r) => r.metodo === metodo && r.padrao === padrao)?.escopos
  assert.deepEqual(so('GET', '^/v1/actions/projetos$'), ['ponte'])
  assert.deepEqual(so('POST', '^/v1/actions/conversas$'), ['ponte'])
  assert.deepEqual(so('POST', '^/v1/actions/resumos$'), ['ponte'])
})

test('guardas: 404, 405 com os permitidos, 403 por escopo, escopo desconhecido e corpo que não é objeto', (t) => {
  const { actions } = preparar(t)
  assert.deepEqual(actions.atender('GET', '/v1/actions/nada', undefined, 'tela'), { status: 404, corpo: { ok: false, erro: 'rota desconhecida' } })
  const metodo = actions.atender('DELETE', '/v1/actions/pontos/ideia', undefined, 'tela')
  assert.equal(metodo.status, 405)
  assert.deepEqual(metodo.permitidos.sort(), ['GET', 'PATCH'])
  assert.deepEqual(actions.atender('PATCH', '/v1/actions/pontos/ideia', { acao: 'historico', texto: 'x' }, 'tela'), { status: 403, corpo: { ok: false, erro: 'rota só para o escopo visita' } })
  assert.deepEqual(actions.atender('POST', '/v1/actions/pontos/ideia/visto', {}, 'ponte'), { status: 403, corpo: { ok: false, erro: 'rota só para o escopo tela' } })
  assert.deepEqual(actions.atender('GET', '/v1/actions/projetos', undefined, 'tela'), { status: 403, corpo: { ok: false, erro: 'rota só para o escopo ponte' } })
  assert.deepEqual(actions.atender('GET', '/v1/actions/resumo', undefined, 'agentes'), { status: 403, corpo: { ok: false, erro: 'escopo desconhecido' } })
  assert.deepEqual(actions.atender('POST', '/v1/actions/pontos/ideia/visto', [1], 'tela'), { status: 400, corpo: { ok: false, erro: 'o corpo tem de ser um objeto JSON' } })
  assert.equal(actions.atender('GET', '/v1/actions/pontos/nao-existe', undefined, 'tela').status, 404)
})

test('a campainha toca depois do banco e a falha dela não desfaz a execução', (t) => {
  const { actions, despachos } = preparar(t)
  const criada = actions.atender('POST', '/v1/actions/execucoes', { slug: 'ideia', instrucao: 'arrumar' }, 'tela')
  assert.equal(criada.status, 200)
  assert.deepEqual(despachos, [criada.corpo.dados])
  // execução importada pela ponte (retrato) não toca
  const retrato = actions.atender('POST', '/v1/actions/execucoes', { slug: 'ideia', instrucao: 'retrato', estado: 'andando' }, 'ponte')
  assert.equal(retrato.status, 200, JSON.stringify(retrato.corpo))
  assert.equal(despachos.length, 1)
  assert.deepEqual(actions.atender('POST', '/v1/actions/execucoes', { slug: 'ideia', instrucao: 'x', estado: 'concluida' }, 'tela'), { status: 400, corpo: { ok: false, erro: 'estado: só a ponte importa execução' } })

  const surda = preparar(t, { aoDespachar: () => { throw new Error('carteiro fora') } })
  const r = surda.actions.atender('POST', '/v1/actions/execucoes', { slug: 'ideia', instrucao: 'arrumar' }, 'tela')
  assert.equal(r.status, 200)
  assert.equal(surda.actions.atender('GET', `/v1/actions/execucoes/${r.corpo.dados}`, undefined, 'tela').status, 200, 'a execução ficou')
})

test('banco indisponível vira 503 e não derruba quem chamou', (t) => {
  const { actions } = preparar(t)
  const ocupado = criarActions({
    casa: 'x', raiz: actions.raiz,
    comBanco: () => { const e = new Error('database is locked'); e.errcode = 5; throw e }
  })
  assert.deepEqual(ocupado.atender('GET', '/v1/actions/resumo', undefined, 'tela'), { status: 503, corpo: { ok: false, erro: 'banco ocupado; tente de novo' } })
})
