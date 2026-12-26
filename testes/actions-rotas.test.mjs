// As rotas do Actions, nativas do Omni (22/12/2026): a tabela pura que a API da casa, as mãos e o carteiro
// usam, cada um com o seu escopo. As guardas valem igual para as três bocas: rota e método (404 / 405),
// escopo (403), corpo objeto (400), e a campainha só toca depois do banco, sem desfazer a escrita.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ESTADOS } from '../runtime/actions/execucoes.mjs'
import { ESCOPOS, criarActions, tabelaDeRotas } from '../runtime/actions/rotas.mjs'
import {
  TERMINAIS_DO_ACTIONS, assentarAtualizacoes, atualizacoesPendentes, mesmoDestino, situacaoDaAtualizacao
} from '../runtime/actions/vinculo-atualizacao.mjs'
import { TERMINAIS, estadoCanonico } from '../runtime/fundacao/estados.mjs'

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

// EN5.3 RT7 (caso #15): até aqui o nome de projeto que a lista não tem era zerado em silêncio
// (execucoes.mjs, criarExecucao). Agora a execução nasce sem projeto, ESPERA, e guarda a pendência com o
// nome exato; nome que casa com dois projetos fica ambíguo; o cadastrado sai no nome canônico.
test('EN5.3 RT7: projeto não cadastrado vira pendência explícita com o nome exato, nunca descarte silencioso', (t) => {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-actions-rt7-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  writeFileSync(join(raiz, 'pontos', 'ideia.md'), PONTO)
  const projeto = (nome) => `## ${nome}\n**Pasta:** —\n**Fase:** construção\n**Plano de origem:** —\n**Ideias ligadas:** —\n**Entregas:**\n- [ ] tela — 30/12/2026\n`
  writeFileSync(join(raiz, 'projetos.md'), `# Projetos\n\n${projeto('Projeto Alfa')}\n${projeto('Duplo')}\n${projeto('DUPLO')}`)
  const env = { ...process.env, OMNI_CASA_BANCO: join(pasta, 'banco') }
  const actions = criarActions({ casa: pasta, env, raiz, relogio: () => AGORA, maquina: 'teste', aoDespachar: () => {} })
  actions.reconciliar()
  const criar = (projetoDito) => {
    const r = actions.atender('POST', '/v1/actions/execucoes', { instrucao: '[rick] issue #15 — u\nsintético', titulo: '#15 — sintético', projeto: projetoDito }, 'ponte')
    assert.equal(r.status, 200, JSON.stringify(r.corpo))
    return actions.atender('GET', `/v1/actions/execucoes/${r.corpo.dados}`, undefined, 'tela').corpo
  }
  const squad = criar('Projeto Fantasma')
  assert.equal(squad.projeto, '', 'sem projeto ela espera')
  assert.deepEqual(squad.projetoPendente, { nome: 'Projeto Fantasma', estado: 'desconhecido-pendente' })
  const duplo = criar('duplo')
  assert.equal(duplo.projeto, '')
  assert.deepEqual(duplo.projetoPendente, { nome: 'duplo', estado: 'ambiguo-pendente' })
  const certo = criar('projeto alfa')
  assert.equal(certo.projeto, 'Projeto Alfa')
  assert.equal(certo.projetoPendente, undefined)
  // pela tela, sem ponto, o projeto desconhecido é recusado dizendo qual nome não casou
  const tela = actions.atender('POST', '/v1/actions/execucoes', { instrucao: 'fazer x', projeto: 'Projeto Fantasma' }, 'tela')
  assert.equal(tela.status, 422)
  assert.match(tela.corpo.erro, /projeto `Projeto Fantasma` não cadastrado/)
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

  // o carteiro reserva, entrega e carimba com o vínculo que leu; o estado não se mexe, e a caixa esvazia
  assert.deepEqual(ex.eventos[indice].vinculo, { nome: 'omni-1' }, 'prometida à sessão que está no trabalho')
  const vinculo = { evento: indice, geracao: 1, destino: { nome: 'omni-1' }, sessao: 'omni-1' }
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-entregue`, vinculo, 'visita').status, 409, 'carimbo só sobre reserva')
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-tentada`, vinculo, 'visita').status, 200)
  assert.deepEqual(pendentes(), [], 'reservada sai da caixa')
  const marcada = actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-entregue`, vinculo, 'visita')
  assert.equal(marcada.status, 200, JSON.stringify(marcada.corpo))
  assert.equal(marcada.corpo.dados.estado, 'bloqueada')
  assert.equal(ler().eventos[indice].entregueA, 'omni-1')
  assert.deepEqual(pendentes(), [])
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-entregue`, vinculo, 'visita').status, 409, 'carimbo é uma vez só')
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-entregue`, vinculo, 'ponte').status, 403)
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/atualizacao-tentada`, vinculo, 'ponte').status, 403)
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
  // Inversão documentada (revisão do #43): antes, o relato sem geração valia como corrente mesmo depois
  // da reabertura, e era assim que este passo concluía a geração 2. Agora o relato sem geração, depois de
  // uma reabertura, não diz a que geração pertence: anota como incerto e o estado não se mexe. O recibo
  // da sessão diz a geração do pedido (o montarPedido a escreve em cada comando).
  const semGeracao = actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'concluida', nota: 'feito de novo' }, 'visita')
  assert.equal(semGeracao.corpo.dados.estado, 'andando', 'relato sem geração depois da reabertura não conclui')
  assert.equal(ler().eventos.at(-1).motivo, 'relato-sem-geracao-apos-reabertura')
  assert.equal(ler().eventos.at(-1).incerto, true)
  actions.atender('POST', `/v1/actions/execucoes/${id}/estado`, { estado: 'concluida', nota: 'feito de novo', geracao: 2 }, 'visita')
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto: 'refaz com o número novo' }, 'tela').status, 200)
  ex = ler()
  assert.equal(ex.estado, 'na fila')
  assert.equal(ex.geracao, 3)
  assert.equal(ex.eventos.at(-1).reabertura, true)
  assert.equal(ex.eventos.at(-1).resposta, 'refaz com o número novo')
})

// ── EN1.3, revisão do PR #39: a atualização em voo vale para a geração e o destino em que nasceu ──────────
const S1 = { nome: 'omni-1', sessionId: 's-1' }
const S2 = { nome: 'omni-2', sessionId: 's-2' }
function comAtualizacao(t) {
  const base = execucaoDaPonte(t)
  const { actions, id, ler, passar } = base
  const visita = (rota, corpo) => actions.atender('POST', `/v1/actions/execucoes/${id}/${rota}`, corpo, 'visita')
  assert.equal(visita('assumir', { sessao: 'omni-1' }).status, 200)
  assert.equal(visita('estado', { estado: 'enviada', nota: 'entregue a omni-1', destino: S1 }).status, 200)
  passar(1000)
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto: 'Trama · use o número novo', geracao: 1 }, 'ponte').status, 200)
  const indice = ler().eventos.findIndex((e) => e.atualizacao)
  assert.ok(indice > 0)
  return { ...base, visita, indice, vinculoG1: { evento: indice, geracao: 1, destino: S1, sessao: 'omni-1' } }
}

test('EN1.3 vínculo: a regra pura bate com o contrato do G0 e trata o documento antigo, gravado antes do vínculo', () => {
  const terminaisNoContrato = ESTADOS.filter((e) => TERMINAIS.includes(estadoCanonico('actions', e)))
  assert.deepEqual([...TERMINAIS_DO_ACTIONS].sort(), terminaisNoContrato.sort())
  // gravado pela versão anterior: evento sem vínculo e sem geração, execução já na geração 2 em voo
  const legado = {
    estado: 'enviada', geracao: 2, destino: S2,
    eventos: [{ estado: 'enviada', nota: 'x' }, { estado: 'enviada', atualizacao: 'Trama · velho', nota: 'atualização pela ponte' }]
  }
  assert.equal(situacaoDaAtualizacao(legado, legado.eventos[1]), 'geracao-encerrada')
  assert.deepEqual(atualizacoesPendentes(legado), [])
  assert.equal(assentarAtualizacoes(legado, 7), 1)
  assert.deepEqual([legado.eventos[1].anotacao, legado.eventos[1].motivo, legado.eventos[1].encerradaEm], [true, 'geracao-encerrada', 7])
  // na fila, sem destino: espera quem assumir (a reserva é que fixa o destino)
  const naFila = { estado: 'na fila', destino: null, eventos: [{ atualizacao: 'Trama · x', geracao: 1 }] }
  assert.deepEqual(atualizacoesPendentes(naFila), [])
  assert.deepEqual(atualizacoesPendentes({ ...naFila, estado: 'enviada', destino: S1 }).map((p) => p.indice), [0])
  assert.equal(mesmoDestino({ nome: 'a', sessionId: 'x' }, { nome: 'b', sessionId: 'x' }), true)
  assert.equal(mesmoDestino({ nome: 'a', sessionId: 'x' }, { nome: 'a', sessionId: 'y' }), false)
  assert.equal(mesmoDestino({ nome: 'a' }, { nome: 'a', sessionId: 'y' }), true)
  assert.equal(mesmoDestino(null, S1), false)
})

test('EN1.3 vínculo (1): atualização da geração 1 pendente não chega à geração 2 reaberta para outro destino; fica anotada com motivo', (t) => {
  const { actions, id, ler, pendentes, passar, visita, indice, vinculoG1 } = comAtualizacao(t)
  assert.deepEqual(pendentes(), [id], 'antes: pendente da geração 1')
  assert.deepEqual(ler().eventos[indice].vinculo, S1)
  passar(1000)
  assert.equal(visita('estado', { estado: 'concluida', nota: 'feito' }).status, 200)
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/reenviar`, {}, 'tela').status, 200)
  assert.equal(visita('assumir', { sessao: 'omni-2' }).status, 200)
  assert.equal(visita('estado', { estado: 'enviada', nota: 'entregue a omni-2', destino: S2 }).status, 200)
  const ex = ler()
  assert.equal(ex.geracao, 2)
  assert.deepEqual(pendentes(), [], 'a geração 2 em voo não herda a atualização da 1')
  const ev = ex.eventos[indice]
  assert.equal(ev.anotacao, true, 'vira anotação histórica')
  assert.ok(['execucao-terminal', 'geracao-encerrada'].includes(ev.motivo), ev.motivo)
  assert.equal(ev.atualizacao, 'Trama · use o número novo', 'o texto fica no histórico')
  assert.equal(ev.entregueEm, undefined)
  // nem pelo vínculo velho, nem com o vínculo novo: o evento não é da geração 2
  assert.equal(visita('atualizacao-tentada', vinculoG1).status, 409)
  assert.equal(visita('atualizacao-tentada', { ...vinculoG1, geracao: 2, destino: S2, sessao: 'omni-2' }).status, 409)
  assert.equal(visita('atualizacao-entregue', { ...vinculoG1, geracao: 2, destino: S2, sessao: 'omni-2' }).status, 409)
  assert.equal(ler().eventos[indice].entregueEm, undefined)
})

test('EN1.3 vínculo (3): execução terminal sem reabertura: a atualização pendente nunca é entregue e fica anotada', (t) => {
  for (const terminal of ['concluida', 'falhou']) {
    const { id, ler, pendentes, visita, indice, vinculoG1 } = comAtualizacao(t)
    assert.equal(visita('estado', { estado: terminal, nota: 'fim' }).status, 200)
    assert.deepEqual(pendentes(), [], `${terminal}: fora da caixa do carteiro`)
    const ev = ler().eventos[indice]
    assert.equal(ev.anotacao, true)
    assert.equal(ev.motivo, 'execucao-terminal')
    assert.equal(visita('atualizacao-tentada', vinculoG1).status, 409, `${terminal}: reserva recusada`)
    assert.equal(ler().estado, terminal)
    assert.equal(ler().eventos[indice].tentadaEm, undefined)
  }
})

test('EN1.3 vínculo (4): geração ou destino que mudam entre a leitura e a reserva ou o carimbo dão 409 e nada é marcado', (t) => {
  // destino trocado na mesma geração, depois da reserva: o carimbo recusa
  const a = comAtualizacao(t)
  assert.equal(a.visita('atualizacao-tentada', a.vinculoG1).status, 200)
  assert.equal(a.visita('estado', { estado: 'enviada', nota: 'entregue a omni-2', destino: S2 }).status, 200)
  const recusado = a.visita('atualizacao-entregue', a.vinculoG1)
  assert.equal(recusado.status, 409, JSON.stringify(recusado.corpo))
  let ev = a.ler().eventos[a.indice]
  assert.equal(ev.entregueEm, undefined, 'não marca como entregue ao destino errado')
  assert.equal(ev.motivo, 'destino-mudou')
  assert.equal(a.visita('atualizacao-entregue', { ...a.vinculoG1, destino: S2, sessao: 'omni-2' }).status, 409, 'nem dizendo o destino novo')

  // geração trocada depois da reserva: o carimbo recusa
  const b = comAtualizacao(t)
  assert.equal(b.visita('atualizacao-tentada', b.vinculoG1).status, 200)
  b.visita('estado', { estado: 'concluida', nota: 'feito' })
  b.actions.atender('POST', `/v1/actions/execucoes/${b.id}/reenviar`, {}, 'tela')
  assert.equal(b.visita('atualizacao-entregue', b.vinculoG1).status, 409)
  assert.equal(b.ler().eventos[b.indice].entregueEm, undefined)

  // destino trocado entre a leitura e a reserva: a reserva recusa, nada sai
  const c = comAtualizacao(t)
  c.visita('estado', { estado: 'andando', nota: 'outra sessão', destino: S2 })
  assert.equal(c.visita('atualizacao-tentada', c.vinculoG1).status, 409)
  ev = c.ler().eventos[c.indice]
  assert.equal(ev.tentadaEm, undefined)
  assert.equal(ev.anotacao, true)
})

test('EN1.3 vínculo: comentário com a execução na fila não é prometido a ninguém; quem assume e reserva fixa o destino', (t) => {
  const { actions, id, ler, pendentes } = execucaoDaPonte(t)
  const visita = (rota, corpo) => actions.atender('POST', `/v1/actions/execucoes/${id}/${rota}`, corpo, 'visita')
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto: 'Trama · mais um detalhe', geracao: 1 }, 'ponte').status, 200)
  const indice = ler().eventos.findIndex((e) => e.atualizacao)
  assert.equal(ler().eventos[indice].vinculo, undefined)
  visita('assumir', { sessao: 'omni-1' })
  visita('estado', { estado: 'enviada', nota: 'entregue a omni-1', destino: S1 })
  assert.deepEqual(pendentes(), [id])
  const lido = { evento: indice, geracao: 1, destino: S1, sessao: 'omni-1' }
  assert.equal(visita('atualizacao-tentada', { ...lido, destino: S2, sessao: 'omni-2' }).status, 409, 'destino que não é o da execução')
  assert.equal(visita('atualizacao-tentada', lido).status, 200)
  assert.deepEqual(ler().eventos[indice].vinculo, S1)
})

test('EN1.3 vínculo (2, 5): atualização da geração em voo sai uma vez; reserva sem carimbo não volta à caixa; desfazer só a reserva da mesma sessão', (t) => {
  const { id, ler, pendentes, visita, indice, vinculoG1 } = comAtualizacao(t)
  assert.deepEqual(pendentes(), [id])
  assert.equal(visita('atualizacao-tentada', vinculoG1).status, 200)
  assert.equal(visita('atualizacao-tentada', vinculoG1).status, 409, 'reserva é uma vez só')
  assert.deepEqual(pendentes(), [], 'carimbo perdido não reentrega: a reserva segura')
  assert.equal(visita('atualizacao-tentada', { ...vinculoG1, sessao: 'outra', desfazer: true }).status, 409)
  assert.equal(visita('atualizacao-tentada', { ...vinculoG1, desfazer: true }).status, 200, 'o envio que não saiu devolve à caixa')
  assert.deepEqual(pendentes(), [id])
  assert.equal(visita('atualizacao-tentada', vinculoG1).status, 200)
  // vínculo que não é o lido de verdade (outra geração, outro destino): recusa, e a reserva continua
  assert.equal(visita('atualizacao-entregue', { ...vinculoG1, geracao: 2 }).status, 409)
  assert.equal(visita('atualizacao-entregue', { ...vinculoG1, destino: S2, sessao: 'omni-2' }).status, 409)
  assert.equal(ler().eventos[indice].entregueEm, undefined)
  assert.equal(visita('atualizacao-entregue', vinculoG1).status, 200)
  assert.equal(ler().eventos[indice].entregueA, 'omni-1')
  assert.equal(ler().estado, 'enviada')
  // nome trocado no meio da entrega: o sessionId é o mesmo, e o carimbo aceita
  const outra = comAtualizacao(t)
  assert.equal(outra.visita('atualizacao-tentada', outra.vinculoG1).status, 200)
  assert.equal(outra.visita('atualizacao-entregue', { ...outra.vinculoG1, destino: { ...S1, nome: 'omni-1b' }, sessao: 'omni-1b' }).status, 200)
})
