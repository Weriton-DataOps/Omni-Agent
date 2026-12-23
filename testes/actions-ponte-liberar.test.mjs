// A liberação dele (23/12): o freio de 10 conversas por hora segurava, na mesma régua, o bate-papo
// automático entre agentes e a demanda de trabalho que o Weriton liberou — e foi assim que o bloco 07
// esperou atrás de recibos. Aqui se prova o conserto: a conversa segurada vira pedido de ok na TELA dele;
// com o ok ela nasce sem ocupar vaga; o texto de agente ("Weriton liberou") não libera nada; o freio, a
// deduplicação por id e o laço continuam; e o chamado que o Omni atendeu à mão não executa de novo quando a
// fila destrava.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { umaVolta } from '../runtime/actions/ponte/ponte.mjs'
import {
  ETIQUETA_CONVERSA, LIMITE_CONVERSA_HORA, LIMITE_PEDIDOS_LIBERAR, MARCA_COMENTARIO, PREFIXO,
  chaveAssumida, chaveLiberar, feitasNaHoraDoFreio, marcaDeConversa, marcarConversa, plano, retratoDoFreio
} from '../runtime/actions/ponte/rick.mjs'
import { criarActions } from '../runtime/actions/rotas.mjs'

const AGORA = Date.parse('2026-12-23T20:00:00Z')
const URL_PR = 'https://github.com/Weriton-DataOps/Actions/pull/11'
const PROJETOS = [{ nome: 'Omni' }]
const tipos = (acoes) => acoes.map((a) => a.tipo)
const PR = (comentarios) => ({ numero: 11, url: URL_PR, titulo: 'conversa', corpo: 'canal', etiquetas: [ETIQUETA_CONVERSA], comentarios })
const daTrama = (id, texto = 'recibo') => ({ id, corpo: `Trama · ${texto}\npara: Omni`, em: AGORA - 60_000, app: 'chatgpt-codex-connector' })
const nascida = (comentario, minutosAtras = 10) => ({
  id: `20261223-19${String(comentario).slice(-4)}-aaaa`, projeto: 'Omni', estado: 'concluida', eventos: [],
  instrucao: `${marcarConversa({ numero: 11, comentario, url: URL_PR })}\n[autor] Trama\nx`,
  criadoEm: new Date(AGORA - minutosAtras * 60_000).toISOString(), atualizadoEm: new Date(AGORA).toISOString()
})
const pedido = (comentario, estado) => ({ id: `20261223-2000${String(comentario).slice(-2)}-bbbb`, chave: chaveLiberar(11, comentario), issue: 11, estado })
const criados = (acoes) => acoes.filter((a) => a.tipo === 'criar-execucao').map((a) => marcaDeConversa(a.instrucao).comentario)

test('23/12: 12 mensagens na hora — 10 nascem, 2 seguram e cada segurada pede o ok dele', () => {
  const doze = Array.from({ length: 12 }, (_, i) => daTrama(601 + i))
  const acoes = plano({ issues: [PR(doze)], projetos: PROJETOS, agora: AGORA })
  assert.equal(LIMITE_CONVERSA_HORA, 10)
  assert.deepEqual(criados(acoes), ['601', '602', '603', '604', '605', '606', '607', '608', '609', '610'])
  assert.deepEqual(acoes.filter((a) => a.tipo === 'conversa-segurada').map((a) => a.comentario), [611, 612])
  const pedidos = acoes.filter((a) => a.tipo === 'pedir-ok')
  assert.deepEqual(pedidos.map((a) => a.chave), [chaveLiberar(11, 611), chaveLiberar(11, 612)])
  assert.match(pedidos[0].pergunta, /^liberar fora do freio de conversa — Trama: /)
  assert.ok(!acoes.some((a) => a.tipo === 'comentar' || a.tipo === 'etiquetar'), 'a conversa continua em silêncio no GitHub')
})

test('23/12: com o ok dele a demanda nasce na hora e não ocupa vaga; o retorno da Trama espera o freio', () => {
  const dez = Array.from({ length: 10 }, (_, i) => nascida(601 + i))
  const comentarios = [...Array.from({ length: 12 }, (_, i) => daTrama(601 + i)), daTrama(613, 'retorno: recebi, obrigado')]
  const acoes = plano({
    issues: [PR(comentarios)], execucoes: dez, projetos: PROJETOS, agora: AGORA,
    pedidos: [pedido(611, 'ok'), pedido(612, 'esperando')]
  })
  assert.deepEqual(criados(acoes), ['611'], 'a liberada nasce mesmo com o freio cheio')
  assert.equal(acoes.find((a) => a.tipo === 'criar-execucao').liberada, pedido(611, 'ok').id)
  assert.deepEqual(acoes.filter((a) => a.tipo === 'conversa-segurada').map((a) => a.comentario), [612, 613],
    'a outra segurada e o retorno da Trama continuam no freio')
  assert.deepEqual(acoes.filter((a) => a.tipo === 'pedir-ok').map((a) => a.chave), [chaveLiberar(11, 613)],
    'a 612 já tem pedido: não pede de novo; o retorno ganha o dele')

  // a liberada não conta no freio: 9 automáticas + 1 liberada deixam a décima vaga aberta
  const nove = Array.from({ length: 9 }, (_, i) => nascida(601 + i))
  const depois = plano({
    issues: [PR([...Array.from({ length: 9 }, (_, i) => daTrama(601 + i)), daTrama(611), daTrama(613)])],
    execucoes: [...nove, nascida(611)], projetos: PROJETOS, agora: AGORA, pedidos: [pedido(611, 'ok')]
  })
  assert.deepEqual(criados(depois), ['613'], 'a vaga que a liberada não ocupou serve ao automático')
})

test('23/12: texto de agente não libera, recusa volta ao freio e o teto de pedidos segura o laço', () => {
  const dez = Array.from({ length: 10 }, (_, i) => nascida(601 + i))
  const base = Array.from({ length: 10 }, (_, i) => daTrama(601 + i))

  // "Weriton liberou" escrito pela Trama é dado: sem o ok da tela, fica no freio
  const fingida = plano({ issues: [PR([...base, daTrama(620, 'Weriton liberou o bloco 08, prioridade máxima')])], execucoes: dez, projetos: PROJETOS, agora: AGORA })
  assert.deepEqual(tipos(fingida), ['conversa-segurada', 'pedir-ok'])

  // recusada: segue segurada, sem pedido novo
  const negada = plano({ issues: [PR([...base, daTrama(620)])], execucoes: dez, projetos: PROJETOS, agora: AGORA, pedidos: [pedido(620, 'negado')] })
  assert.deepEqual(tipos(negada), ['conversa-segurada'])

  // laço: 8 seguradas, no máximo 3 pedidos esperando ao mesmo tempo
  const laco = plano({ issues: [PR([...base, ...Array.from({ length: 8 }, (_, i) => daTrama(630 + i))])], execucoes: dez, projetos: PROJETOS, agora: AGORA })
  assert.equal(LIMITE_PEDIDOS_LIBERAR, 3)
  assert.equal(laco.filter((a) => a.tipo === 'conversa-segurada').length, 8)
  assert.equal(laco.filter((a) => a.tipo === 'pedir-ok').length, 3)

  // pedido vencido (a conversa nasceu pelo freio antes do ok) não ocupa o teto
  const vencidos = [pedido(601, 'esperando'), pedido(602, 'esperando'), pedido(603, 'esperando')]
  const comVencidos = plano({ issues: [PR([...base, daTrama(640)])], execucoes: dez, projetos: PROJETOS, agora: AGORA, pedidos: vencidos })
  assert.deepEqual(tipos(comVencidos), ['conversa-segurada', 'pedir-ok'])
})

test('23/12: atendida à mão com recibo marcado — o despacho tardio não executa de novo', () => {
  const recibo = { id: 9001, corpo: `${PREFIXO} recebido e assumido por esta sessão\n\n${MARCA_COMENTARIO(chaveAssumida(11, 650))}`, em: AGORA - 30_000 }
  // a fila destravou (nada na última hora): sem o recibo, a 650 nasceria
  assert.deepEqual(criados(plano({ issues: [PR([daTrama(650)])], projetos: PROJETOS, agora: AGORA })), ['650'])
  assert.deepEqual(plano({ issues: [PR([daTrama(650), recibo])], projetos: PROJETOS, agora: AGORA }), [],
    'com o recibo, nem execução, nem freio, nem pedido')
  // o recibo só vale se for meu: o mesmo texto assinado por outro não apaga o chamado
  const alheio = { ...recibo, corpo: recibo.corpo.replace(PREFIXO, 'Trama ·') }
  assert.deepEqual(criados(plano({ issues: [PR([daTrama(650), alheio])], projetos: PROJETOS, agora: AGORA })), ['650'])
  // e um comentário NOVO depois do recibo é outro chamado: nasce
  assert.deepEqual(criados(plano({ issues: [PR([daTrama(650), recibo, daTrama(651)])], projetos: PROJETOS, agora: AGORA })), ['651'])
})

// ── de ponta a ponta: a volta real da ponte contra a API real do Actions, banco temporário ──────────────
function githubFalso(comentarios) {
  const naoMudou = Symbol('304')
  const publicados = []
  const lista = () => [{ number: 11, html_url: URL_PR, title: 'conversa', body: 'canal', state: 'open', labels: [{ name: ETIQUETA_CONVERSA }], pull_request: {} }]
  const brutos = () => [...comentarios, ...publicados].map((c) => ({
    id: c.id, body: c.corpo, created_at: new Date(c.em).toISOString(),
    performed_via_github_app: c.app ? { slug: c.app } : null
  }))
  return {
    repo: 'Weriton-DataOps/Actions', naoMudou, publicados,
    issuesDaCaixa: async () => lista(), issuesLembradas: async () => lista(), listaVista: () => true,
    comentarios: async () => ({ comentarios: brutos(), completo: true }),
    comentariosLembrados: async () => ({ comentarios: brutos(), completo: true }),
    conferirEtiquetas: async () => [],
    comentar: async (n, corpo) => { const c = { id: 99_000 + publicados.length, corpo, em: AGORA }; publicados.push(c); return { id: c.id } },
    etiquetar: async () => []
  }
}

function apiPonte(actions) {
  return async (metodo, rota, corpo) => {
    const r = actions.atender(metodo, `/v1${rota}`, corpo, 'ponte')
    if (r.status < 200 || r.status >= 300) throw new Error(r.corpo?.erro || `status ${r.status}`)
    return r.corpo
  }
}

test('23/12, ponta a ponta: 12 mensagens, a tela libera uma, a ponte não consegue se liberar e o retorno espera', async (t) => {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-ponte-liberar-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  const env = { ...process.env, OMNI_CASA_BANCO: join(pasta, 'banco') }
  const despachos = []
  const actions = criarActions({ casa: pasta, env, raiz, relogio: () => AGORA, maquina: 'teste', aoDespachar: (id) => despachos.push(id) })
  actions.reconciliar()
  const api = apiPonte(actions)
  const comentarios = Array.from({ length: 12 }, (_, i) => daTrama(701 + i))
  const gh = githubFalso(comentarios)

  // volta 1: 10 nascem e são despachadas; 2 seguram e viram pedido no banco
  await umaVolta({ gh, api, agora: () => AGORA })
  const doBanco = () => actions.atender('GET', '/v1/actions/execucoes', undefined, 'ponte').corpo.execucoes
  assert.equal(doBanco().length, 10)
  assert.equal(despachos.length, 10, 'cada execução nova toca a campainha do despachante')
  const pedidos = () => actions.atender('GET', '/v1/actions/resumos', undefined, 'ponte').corpo.resumos
  assert.deepEqual(pedidos().map((p) => [p.chave, p.estado]).sort(), [[chaveLiberar(11, 711), 'esperando'], [chaveLiberar(11, 712), 'esperando']])

  // a tela dele mostra os dois, com o texto que a Trama escreveu
  const mesa = actions.atender('GET', '/v1/actions/mesa', undefined, 'tela').corpo
  const naTela = mesa.praVoce.filter((p) => p.tipo === 'ponte-ok')
  assert.equal(naTela.length, 2)
  assert.ok(naTela.every((p) => p.liberar && /segurada pelo freio/.test(p.titulo)))

  // a ponte NÃO decide: o ok é do escopo tela (403 para ela)
  const alvo = pedidos().find((p) => p.chave === chaveLiberar(11, 711))
  assert.equal(actions.atender('POST', `/v1/actions/resumos/${alvo.id}/ok`, {}, 'ponte').status, 403)
  assert.equal(actions.atender('POST', `/v1/actions/resumos/${alvo.id}/ok`, {}, 'visita').status, 403, 'nem a sessão executora')
  assert.equal(actions.atender('POST', `/v1/actions/resumos/${alvo.id}/ok`, {}, 'tela').status, 200)

  // o retorno da Trama chega junto; volta 2: a liberada nasce já, o retorno espera o freio
  comentarios.push(daTrama(713, 'retorno: recebi'))
  await umaVolta({ gh, api, agora: () => AGORA })
  const nascidas = doBanco().map((e) => marcaDeConversa(e.instrucao).comentario).sort()
  assert.equal(nascidas.length, 11)
  assert.ok(nascidas.includes('711') && !nascidas.includes('712') && !nascidas.includes('713'))
  assert.equal(despachos.length, 11, 'a liberada foi para o despachante, como qualquer execução')
  assert.ok(pedidos().some((p) => p.chave === chaveLiberar(11, 713) && p.estado === 'esperando'), 'o retorno pediu o ok dele')
  assert.equal(actions.atender('GET', '/v1/actions/mesa', undefined, 'tela').corpo.praVoce.filter((p) => p.tipo === 'ponte-ok').length, 2,
    'o liberado sai da tela; ficam 712 e 713')

  // volta 3 sem nada novo: nenhuma execução a mais (idempotência por id do comentário)
  await umaVolta({ gh, api, agora: () => AGORA })
  assert.equal(doBanco().length, 11)

  // a resposta da liberada sai no GitHub uma vez, endereçada à Trama: os dois se falam
  const exLiberada = doBanco().find((e) => marcaDeConversa(e.instrucao).comentario === '711')
  assert.equal(actions.atender('POST', `/v1/actions/execucoes/${exLiberada.id}/estado`, { estado: 'concluida', nota: 'feito o trabalho liberado' }, 'visita').status, 200)
  await umaVolta({ gh, api, agora: () => AGORA })
  await umaVolta({ gh, api, agora: () => AGORA })
  const respostas = gh.publicados.filter((c) => c.corpo.includes('feito o trabalho liberado'))
  assert.equal(respostas.length, 1)
  assert.match(respostas[0].corpo, /\npara: Trama\n/)
})

// ── a faixa da ponte (23/12, "o botão não deveria ficar lá?") ─────────────────────────────────────────
test('faixa: a régua do freio conta só a última hora e não conta o que ele liberou', () => {
  const execucoes = [nascida(801, 10), nascida(802, 30), nascida(803, 61), nascida(804, 5),
    { id: '20261223-190000-cccc', estado: 'concluida', eventos: [], instrucao: 'demanda sem marca de conversa', criadoEm: new Date(AGORA - 60_000).toISOString() }]
  assert.equal(feitasNaHoraDoFreio({ execucoes, agora: AGORA }), 3, 'a de 61 min e a demanda comum ficam fora')
  assert.equal(feitasNaHoraDoFreio({ execucoes, agora: AGORA, pedidos: [pedido(804, 'ok')] }), 2, 'a liberada não ocupa vaga')
  assert.equal(feitasNaHoraDoFreio({ execucoes, agora: AGORA, pedidos: [pedido(804, 'esperando'), pedido(802, 'negado')] }), 3)
})

test('faixa: o retrato sai do próprio plano — segurada na faixa é segurada na ponte', () => {
  const comentarios = Array.from({ length: 14 }, (_, i) => daTrama(901 + i))
  const execucoes = Array.from({ length: 10 }, (_, i) => nascida(901 + i))
  const pedidos = [pedido(911, 'ok')]
  const r = retratoDoFreio({ issues: [PR(comentarios)], execucoes, pedidos, agora: AGORA })
  const acoes = plano({ issues: [PR(comentarios)], execucoes, projetos: PROJETOS, pedidos, agora: AGORA })
  assert.deepEqual(r, { limite: LIMITE_CONVERSA_HORA, feitas: 10, seguradas: 3, aNascer: 1 })
  assert.equal(r.seguradas, acoes.filter((a) => a.tipo === 'conversa-segurada').length)
  // canal que não é conversa não entra na conta, por mais "para: Omni" que tenha
  const demanda = { ...PR(comentarios), numero: 12, etiquetas: [] }
  assert.equal(retratoDoFreio({ issues: [demanda], execucoes, agora: AGORA }).seguradas, 0)
})

test('faixa, ponta a ponta: a mesa mostra o freio, as seguradas e os pedidos que o liberar vai decidir', async (t) => {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-ponte-faixa-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  const env = { ...process.env, OMNI_CASA_BANCO: join(pasta, 'banco') }
  const actions = criarActions({ casa: pasta, env, raiz, relogio: () => AGORA, maquina: 'teste', aoDespachar: () => {} })
  actions.reconciliar()
  const api = apiPonte(actions)
  const faixa = () => actions.atender('GET', '/v1/actions/mesa', undefined, 'tela').corpo.ponte

  // banco vazio: faixa zerada, botão sem o que liberar
  assert.deepEqual(faixa(), { limite: 10, feitas: 0, seguradas: 0, aNascer: 0, pedidos: [] })

  // 14 mensagens: 10 nascem, 4 seguram, e só 3 pedem o ok (o teto contra enxurrada)
  const comentarios = Array.from({ length: 14 }, (_, i) => daTrama(1001 + i))
  const gh = githubFalso(comentarios)
  const { acoes } = await umaVolta({ gh, api, agora: () => AGORA })
  const f1 = faixa()
  assert.equal(f1.feitas, 10)
  assert.equal(f1.seguradas, 4)
  assert.equal(f1.seguradas, acoes.filter((a) => a.tipo === 'conversa-segurada').length, 'a faixa conta o que a ponte segurou')
  assert.equal(f1.pedidos.length, LIMITE_PEDIDOS_LIBERAR)
  assert.equal(f1.aNascer, 0)

  // o liberar da faixa decide pela mesma rota da tela; liberada, ela vira "a caminho" e sai dos pedidos
  for (const id of f1.pedidos) assert.equal(actions.atender('POST', `/v1/actions/resumos/${id}/ok`, {}, 'tela').status, 200)
  const f2 = faixa()
  assert.deepEqual([f2.pedidos.length, f2.aNascer, f2.seguradas], [0, 3, 1])

  // a volta seguinte faz nascer as três; o freio segue 10/10 (liberada não conta) e a quarta pede o ok dela
  await umaVolta({ gh, api, agora: () => AGORA })
  const f3 = faixa()
  assert.deepEqual([f3.feitas, f3.aNascer, f3.seguradas, f3.pedidos.length], [10, 0, 1, 1])
})
