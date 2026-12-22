// A ilha e o Actions nativo (22/12/2026). O Actions é módulo do Omni: a janela dele mora na ilha
// (apps/omni-ilha/actions/), fala pelo canal actions:api só com as rotas /v1/actions/* da casa, e o card lê
// o resumo da casa. Nada disso passa por agente: com o Oracle ausente, abre e lê igual.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

import { criarActions } from '../runtime/actions/rotas.mjs'
import { criarApiOmni } from '../runtime/casa/api-omni.mjs'
import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { listarServidores } from '../runtime/casa/loja-nucleo.mjs'
import { chamar as chamarHttp } from './fixtures/chamar-api.mjs'

const require = createRequire(import.meta.url)
const ILHA = resolve(import.meta.dirname, '..', 'apps', 'omni-ilha')
const { criarActionsApi, LIMITE_CORPO } = require(join(ILHA, 'actions-api.js'))
const AGORA = Date.parse('2026-12-22T10:00:00-03:00')

function chamarAnotado(resposta = { status: 200, corpo: { ok: true } }) {
  const pedidos = []
  const chamar = async (metodo, rota, corpo) => { pedidos.push({ metodo, rota, corpo }); return typeof resposta === 'function' ? resposta(metodo, rota, corpo) : resposta }
  return { chamar, pedidos }
}

test('o porteiro do actions:api só deixa passar rotas do Actions, métodos da tela e corpo objeto pequeno', async () => {
  const { chamar, pedidos } = chamarAnotado()
  const api = criarActionsApi({ chamar })
  const recusas = [
    [null, 'o pedido precisa ser um objeto'],
    [{ metodo: 'DELETE', rota: '/v1/actions/pontos/x' }, 'método não aceito'],
    [{ metodo: 'GET', rota: '/v1/saude' }, 'esta janela só fala com o Actions'],
    [{ metodo: 'POST', rota: '/v1/agentes/oraculo/chamar', corpo: {} }, 'esta janela só fala com o Actions'],
    [{ metodo: 'GET', rota: '/v1/actions' }, 'esta janela só fala com o Actions'],
    [{ metodo: 'GET', rota: '/v1/actions/../saude' }, 'rota fora do formato'],
    [{ metodo: 'GET', rota: '/v1/actions//resumo' }, 'rota fora do formato'],
    [{ metodo: 'GET', rota: '/v1/actions/pontos\\x' }, 'rota fora do formato'],
    [{ metodo: 'POST', rota: '/v1/actions/itens', corpo: [1] }, 'o corpo precisa ser um objeto JSON'],
    [{ metodo: 'POST', rota: '/v1/actions/itens', corpo: 'texto' }, 'o corpo precisa ser um objeto JSON'],
    [{ metodo: 'POST', rota: '/v1/actions/itens', corpo: { x: 'a'.repeat(LIMITE_CORPO) } }, `corpo acima de ${LIMITE_CORPO} bytes`]
  ]
  for (const [entrada, erro] of recusas) {
    assert.deepEqual(await api.pedir(entrada), { status: 0, corpo: { ok: false, erro } }, JSON.stringify(entrada)?.slice(0, 80))
  }
  assert.deepEqual(pedidos, [], 'nada recusado chega à casa')

  assert.deepEqual(await api.pedir({ metodo: 'GET', rota: '/v1/actions/pontos?x=1', corpo: null }), { status: 200, corpo: { ok: true } })
  assert.deepEqual(await api.pedir({ metodo: 'POST', rota: '/v1/actions/pontos/ideia/visto', corpo: {} }), { status: 200, corpo: { ok: true } })
  assert.deepEqual(pedidos, [
    { metodo: 'GET', rota: '/v1/actions/pontos?x=1', corpo: undefined },
    { metodo: 'POST', rota: '/v1/actions/pontos/ideia/visto', corpo: {} }
  ], 'a casa recebe o pedido como veio, sem agente no meio')
})

test('o resumo do card nunca diz "ausente": é o resumo, ou o motivo de a casa não ter respondido', async () => {
  assert.deepEqual(await criarActionsApi(chamarAnotado({ status: 200, corpo: { total: 3, praVoce: 1 } })).resumo(), { total: 3, praVoce: 1 })
  assert.deepEqual(await criarActionsApi(chamarAnotado({ status: 0, corpo: { ok: false, erro: 'a casa ainda não subiu' } })).resumo(), { ok: false, erro: 'a casa ainda não subiu' })
  assert.deepEqual(await criarActionsApi(chamarAnotado({ status: 503, corpo: { ok: false, erro: 'banco travado' } })).resumo(), { ok: false, erro: 'banco travado' })
  assert.deepEqual(await criarActionsApi(chamarAnotado({ status: 500, corpo: null })).resumo(), { ok: false, erro: 'o Actions não respondeu' })
  const quebra = criarActionsApi({ chamar: async () => { throw new Error('caiu') } })
  assert.deepEqual(await quebra.resumo(), { ok: false, erro: 'a casa falhou ao atender o Actions' })
})

test('ponta a ponta sem Oracle: a ilha lê e escreve no Actions da casa com o token dela, sem agente nenhum', async (t) => {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-ilha-actions-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  writeFileSync(join(raiz, 'pontos', 'ideia.md'), '# Ideia\n\n**Status:** aberto\n**Aberto em:** 01/11/2026\n**Estágio:** em teste\n**Pra você:** olhar\n\n## Histórico\n\n- 01/11/2026 — aberto\n')
  const env = { ...process.env, OMNI_CASA_BANCO: join(pasta, 'banco'), OMNI_ACTIONS: raiz }
  const actions = criarActions({ casa: pasta, env, raiz, relogio: () => AGORA, maquina: 'teste' })
  actions.reconciliar()
  assert.deepEqual(comBancoDaCasa(pasta, 'nucleo', (db) => listarServidores(db), env), [], 'nenhum agente instalado')
  const token = randomBytes(32).toString('base64url')
  const servidor = criarApiOmni({ casa: pasta, env, token, actions, versao: 'teste', agentes: () => [] })
  await new Promise((pronto) => servidor.listen(0, '127.0.0.1', pronto))
  t.after(() => new Promise((fim) => { servidor.closeAllConnections(); servidor.close(() => fim()) }))
  const porta = servidor.address().port
  // o casa.chamar da ilha: método, rota e corpo, com o token da ilha
  const api = criarActionsApi({ chamar: (metodo, rota, corpo) => chamarHttp(porta, metodo, rota, { token, corpo }) })

  const resumo = await api.resumo()
  assert.equal(resumo.ok, undefined, JSON.stringify(resumo))
  assert.equal(resumo.total, 1)
  const pontos = await api.pedir({ metodo: 'GET', rota: '/v1/actions/pontos' })
  assert.equal(pontos.status, 200)
  const visto = await api.pedir({ metodo: 'POST', rota: '/v1/actions/pontos/ideia/visto', corpo: {} })
  assert.deepEqual({ status: visto.status, ok: visto.corpo.ok }, { status: 200, ok: true })
  assert.doesNotMatch(readFileSync(join(raiz, 'pontos', 'ideia.md'), 'utf8'), /\*\*Pra você:\*\*/, 'o "já olhei" chegou ao depósito')
  const visita = await api.pedir({ metodo: 'PATCH', rota: '/v1/actions/pontos/ideia', corpo: { acao: 'historico', texto: 'x' } })
  assert.equal(visita.status, 403, 'o token da ilha é tela: escrita da visita não abre')
})

// O preload roda num contexto de mentira: o que importa é o canal e o que vai nele.
function carregarPreload() {
  const codigo = readFileSync(join(ILHA, 'actions', 'actions-preload.js'), 'utf8')
  const expostos = {}
  const enviados = []
  const electron = {
    contextBridge: { exposeInMainWorld: (nome, api) => { expostos[nome] = api } },
    ipcRenderer: { invoke: async (canal, dados) => { enviados.push({ canal, dados }); return { status: 200, corpo: { ok: true, dados: null } } }, on: () => {} }
  }
  vm.runInNewContext(codigo, { require: (m) => { assert.equal(m, 'electron'); return electron }, encodeURIComponent, String, Number, Error, JSON })
  return { expostos, enviados }
}

test('o preload da janela do Actions fala só pelo actions:api, sem nomear agente, e não expõe o Oracle', async () => {
  const { expostos, enviados } = carregarPreload()
  assert.deepEqual(Object.keys(expostos), ['actions'], 'só window.actions; nada de window.oraculo')
  await expostos.actions.mesa()
  await expostos.actions.visto('ideia')
  // o vm tem outro Object: compara pelo JSON
  assert.deepEqual(JSON.parse(JSON.stringify(enviados)), [
    { canal: 'actions:api', dados: { metodo: 'GET', rota: '/v1/actions/mesa', corpo: null } },
    { canal: 'actions:api', dados: { metodo: 'POST', rota: '/v1/actions/pontos/ideia/visto', corpo: {} } }
  ])
})

test('o main abre a janela do Actions da própria pasta da ilha, e o card não manda instalar o Oracle', () => {
  const main = readFileSync(join(ILHA, 'main.js'), 'utf8')
  assert.match(main, /const PASTA_ACTIONS = path\.join\(__dirname, 'actions'\);/)
  assert.match(main, /preload: path\.join\(PASTA_ACTIONS, 'actions-preload\.js'\)/)
  assert.match(main, /loadFile\(path\.join\(PASTA_ACTIONS, 'actions\.html'\)\)/)
  assert.match(main, /if \(!podeNavegar\(url, PASTA_ACTIONS\)\) ev\.preventDefault\(\)/, 'a janela só navega dentro de actions/')
  assert.match(main, /ipcMain\.handle\('actions:resumo', .*actionsApi\.resumo\(\)/)
  assert.doesNotMatch(main, /abrirAgente\('oraculo', /, 'o Actions não abre mais dentro do painel do Oracle')
  assert.doesNotMatch(main, /paineis\.resumo\('oraculo', '\/v1\/actions/)
  const renderer = readFileSync(join(ILHA, 'renderer.js'), 'utf8')
  const card = renderer.slice(renderer.indexOf('async function atualizarActions'), renderer.indexOf('// ── card Oracle'))
  assert.doesNotMatch(card, /'[^'\n]*Oracle[^'\n]*'/, 'nenhum texto do card do Actions fala do Oracle')
  assert.doesNotMatch(card, /INSTALAR|ausente/)
  const clique = renderer.slice(renderer.indexOf('tocar(cardActions'), renderer.indexOf('tocar(cardOracle'))
  assert.doesNotMatch(clique, /instalarDoCard/, 'clicar no Actions nunca instala o Oracle')
})
