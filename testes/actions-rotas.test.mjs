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

// ── EN1.3: comentário não muda estado; reabrir só pela tela, com geração nova (r34 CF2, CF3, Q4, Q22, #15) ──
const ISSUE_15 = 'https://exemplo.invalid/Actions/issues/15'
function execucaoDaPonte(t) {
  let agora = AGORA
  const relogio = () => agora
  const { actions, despachos } = preparar(t, { relogio })
  const passar = (ms) => { agora += ms }
  const criada = actions.atender('POST', '/v1/actions/execucoes', { instrucao: `[rick] issue #15 — ${ISSUE_15}\n[autor] Trama\nsintético`, titulo: '#15 — sintético' }, 'ponte')
  assert.equal(criada.status, 200, JSON.stringify(criada.corpo))
  const id = criada.corpo.dados
  const ler = () => actions.atender('GET', `/v1/actions/execucoes/${id}`, undefined, 'tela').corpo
  const pendentes = () => actions.atender('GET', '/v1/actions/execucoes?estado=pendente', undefined, 'visita').corpo.execucoes.map((e) => e.id)
  return { actions, despachos, id, ler, pendentes, passar }
}

test('EN1.3 #15: comentário numa execução em voo vira atualização da mesma geração, sem voltar à fila, e o relato da sessão não a apaga', (t) => {
  const { actions, despachos, id, ler, pendentes, passar } = execucaoDaPonte(t)
  passar(1000)
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/assumir`, { sessao: 'omni-1' }, 'visita').status, 200)
  passar(1000)
  despachos.length = 0
  const r = actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto: 'Trama · atenção, isto é de outro projeto', geracao: 1 }, 'ponte')
  assert.equal(r.status, 200, JSON.stringify(r.corpo))
  let ex = ler()
  assert.equal(ex.estado, 'enviada', 'a execução em voo não volta à fila')
  const ev = ex.eventos.at(-1)
  assert.equal(ev.estado, 'enviada')
  assert.equal(ev.atualizacao, 'Trama · atenção, isto é de outro projeto')
  assert.equal(ev.geracao, 1)
  assert.equal(ev.resposta, undefined, 'não é resposta de fila: o carteiro de sempre não a leva')
  assert.deepEqual(despachos, [id], 'a campainha toca para o carteiro levar a atualização')
  assert.deepEqual(pendentes(), [id], 'fora da fila, mas na caixa do carteiro')

  // a sessão grava `bloqueada` 10 s depois (molde #15): o estado é dela, a atualização continua pendente
  passar(10_000)
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'bloqueada', nota: 'trabalho de outro projeto' }, 'visita').status, 200)
  ex = ler()
  assert.equal(ex.estado, 'bloqueada')
  assert.deepEqual(pendentes(), [id], 'o relato da sessão não apagou a atualização pendente')
  const indice = ex.eventos.findIndex((e) => e.atualizacao)

  // o carteiro entrega e carimba; o estado não se mexe, e a caixa esvazia
  const marcada = actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-entregue`, { evento: indice, sessao: 'omni-1' }, 'visita')
  assert.equal(marcada.status, 200, JSON.stringify(marcada.corpo))
  assert.equal(marcada.corpo.dados.estado, 'bloqueada')
  assert.equal(ler().eventos[indice].entregueA, 'omni-1')
  assert.deepEqual(pendentes(), [])
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-entregue`, { evento: indice, sessao: 'omni-1' }, 'visita').status, 409, 'carimbo é uma vez só')
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-entregue`, { evento: indice, sessao: 'omni-1' }, 'ponte').status, 403)
})

test('EN1.3 P0-2: "Trama · obrigado, ok" numa concluída é anotação; o estado não muda e nada vai à fila', (t) => {
  const { actions, despachos, id, ler, pendentes, passar } = execucaoDaPonte(t)
  actions.atender('POST', `/v1/actions/execucoes/${id}/assumir`, { sessao: 'omni-1' }, 'visita')
  actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'concluida', nota: 'feito' }, 'visita')
  for (const texto of ['Trama · obrigado, ok', 'Trama · pode refazer agora']) {
    passar(1000)
    despachos.length = 0
    assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto, geracao: 1 }, 'ponte').status, 200)
    const ex = ler()
    assert.equal(ex.estado, 'concluida', `"${texto}" não reabre`)
    assert.equal(ex.eventos.at(-1).anotacao, true)
    assert.equal(ex.eventos.at(-1).motivo, 'gatilho-so-anota')
    assert.equal(ex.eventos.at(-1).resposta, undefined)
    assert.deepEqual(despachos, [])
    assert.deepEqual(pendentes(), [])
  }
  // bloqueada sem palavra de portão e falhou: a mesma regra (CF3)
  for (const estado of ['bloqueada', 'falhou']) {
    const outra = execucaoDaPonte(t)
    outra.actions.atender('POST', `/v1/actions/execucoes/${outra.id}/assumir`, { sessao: 'omni-1' }, 'visita')
    outra.actions.atender('POST', `/v1/actions/execucoes/${outra.id}/estado`, { estado, nota: 'trabalho de outro projeto' }, 'visita')
    assert.equal(outra.actions.atender('POST', `/v1/actions/execucoes/${outra.id}/responder`, { texto: 'Trama · atenção, isto é do Squad' }, 'ponte').status, 200)
    assert.equal(outra.ler().estado, estado, `${estado}: comentário não destrava`)
    assert.equal(outra.ler().eventos.at(-1).anotacao, true)
  }
})

test('EN1.3 Q22: reabrir só pela tela, com a geração seguinte; comentário e relato da geração antiga só anotam', (t) => {
  const { actions, despachos, id, ler, passar } = execucaoDaPonte(t)
  actions.atender('POST', `/v1/actions/execucoes/${id}/assumir`, { sessao: 'omni-1' }, 'visita')
  actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'concluida', nota: 'feito' }, 'visita')
  passar(1000)
  despachos.length = 0
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/reenviar`, {}, 'tela').status, 200)
  let ex = ler()
  assert.equal(ex.estado, 'na fila')
  assert.equal(ex.geracao, 2, 'reenvio de terminal abre a geração seguinte')
  assert.equal(ex.eventos.at(-1).geracao, 2)
  assert.deepEqual(despachos, [id])

  // o comentário que a ponte viu na geração 1 chega depois: anota, não vira atualização da geração 2
  passar(1000)
  actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto: 'Trama · obrigado, ok', geracao: 1 }, 'ponte')
  ex = ler()
  assert.equal(ex.estado, 'na fila')
  assert.equal(ex.eventos.at(-1).anotacao, true)
  assert.equal(ex.eventos.at(-1).motivo, 'evento-de-geracao-antiga')

  // relato tardio da geração 1 não muda a 2; geração futura é recusada
  const tardio = actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'falhou', nota: 'relato velho', geracao: 1 }, 'visita')
  assert.equal(tardio.status, 200)
  assert.equal(tardio.corpo.dados.estado, 'na fila')
  assert.equal(ler().eventos.at(-1).motivo, 'evento-de-geracao-antiga')
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'andando', geracao: 3 }, 'visita').status, 409)
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'andando', geracao: 2 }, 'visita').corpo.dados.estado, 'andando')

  // a resposta dele pela tela numa concluída também reabre, com a geração seguinte
  actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'concluida', nota: 'feito de novo' }, 'visita')
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto: 'refaz com o número novo' }, 'tela').status, 200)
  ex = ler()
  assert.equal(ex.estado, 'na fila')
  assert.equal(ex.geracao, 3)
  assert.equal(ex.eventos.at(-1).reabertura, true)
  assert.equal(ex.eventos.at(-1).resposta, 'refaz com o número novo')
})
