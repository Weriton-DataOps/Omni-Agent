import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { PassThrough } from 'node:stream'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { garantirTokensDoAgente } from '../runtime/casa/credenciais-agente.mjs'
import { definirChave } from '../runtime/casa/loja-chaves.mjs'
import { registrarAgente } from '../runtime/casa/loja-nucleo.mjs'
import { arquivoServir } from '../runtime/maos-actions.mjs'
import { criarGravadorDePedidos, rodarServir } from '../runtime/servir.mjs'
import { ate, chamar } from './fixtures/chamar-api.mjs'

const RAIZ = resolve(import.meta.dirname, '..')
const SERVIR = join(RAIZ, 'runtime', 'servir.mjs')
const TOKEN = 'token-de-teste-servir'
const VERSAO = JSON.parse(readFileSync(join(RAIZ, '.claude-plugin', 'plugin.json'), 'utf8')).version

function pastaTemporaria(t) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-servir-'))
  t.after(() => { try { rmSync(pasta, { recursive: true, force: true }) } catch { /* sobra temporária */ } })
  return { pasta, env: { ...process.env, OMNI_HOME: pasta, OMNI_CASA_BANCO: join(pasta, 'banco'), OMNI_API_TOKEN: TOKEN } }
}

function subirServir(t, env, args = ['--porta', '0']) {
  const filho = spawn(process.execPath, [SERVIR, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let saida = ''
  let erros = ''
  filho.stdout.setEncoding('utf8').on('data', (p) => { saida += p })
  filho.stderr.setEncoding('utf8').on('data', (p) => { erros += p })
  const fim = new Promise((resolver) => filho.on('close', (codigo) => resolver(codigo)))
  t.after(async () => {
    if (filho.exitCode === null) filho.stdin.end()
    const prazo = setTimeout(() => filho.kill(), 5_000)
    await fim
    clearTimeout(prazo)
  })
  const primeira = async () => {
    await ate(() => saida.includes('\n'), 10_000)
    return JSON.parse(saida.slice(0, saida.indexOf('\n')))
  }
  return { filho, fim, primeira, erros: () => erros }
}

test('sobe, anuncia a porta só na 1ª linha, serve a saúde e sai 0 quando o stdin fecha', async (t) => {
  const { pasta, env } = pastaTemporaria(t)
  const s = subirServir(t, env)
  const linha = await s.primeira()
  assert.equal(linha.ok, true)
  assert.ok(Number.isInteger(linha.porta) && linha.porta > 0)
  const saude = await chamar(linha.porta, 'GET', '/v1/saude', { token: TOKEN })
  assert.equal(saude.status, 200)
  assert.equal(saude.corpo.versao, VERSAO)
  assert.deepEqual(saude.corpo.agentes, [])
  assert.equal((await chamar(linha.porta, 'GET', '/v1/saude')).status, 401)
  // Sem agente nenhum, o servir.json já existe: as mãos sabem que o servir está de pé.
  const arquivo = arquivoServir(pasta, env)
  assert.ok(existsSync(arquivo), 'o servir.json nasce junto com a API')
  assert.deepEqual(JSON.parse(readFileSync(arquivo, 'utf8')), { pid: s.filho.pid, porta: linha.porta, actions: join(env.OMNI_CASA_BANCO, 'Actions'), agentes: [] })
  // O Actions é nativo: sem agente nenhum instalado (Oracle inclusive), a ilha já lê e escreve nele.
  const resumo = await chamar(linha.porta, 'GET', '/v1/actions/resumo', { token: TOKEN })
  assert.equal(resumo.status, 200, resumo.texto)
  const criada = await chamar(linha.porta, 'POST', '/v1/actions/execucoes', { token: TOKEN, corpo: { instrucao: 'arrumar a gaveta' } })
  // depósito vazio: quem responde é o domínio do Actions (a regra da execução), não um 404/503 de agente ausente
  assert.deepEqual({ status: criada.status, corpo: criada.corpo }, { status: 422, corpo: { ok: false, erro: 'a execução precisa de um ponto ou de um projeto' } })
  assert.ok(existsSync(join(pasta, 'banco', 'actions.db')), 'o actions.db nasce na casa')
  s.filho.stdin.end()
  assert.equal(await s.fim, 0)
  assert.match(s.erros(), /stdin fechou/)
  assert.equal(existsSync(arquivo), false)
})

test('--porta inválida sai 2 com a linha de erro', async (t) => {
  const { env } = pastaTemporaria(t)
  for (const args of [['--porta', 'abc'], ['--porta', '70000'], [], ['--porta', '0', '--outra', 'x']]) {
    const s = subirServir(t, env, args)
    assert.equal(await s.fim, 2, args.join(' '))
    assert.equal((await s.primeira()).ok, false)
  }
})

test('token fora do formato sai 2', async (t) => {
  const { env } = pastaTemporaria(t)
  const s = subirServir(t, { ...env, OMNI_API_TOKEN: 'com espaço' })
  assert.equal(await s.fim, 2)
})

test('porta ocupada sai 1 com recusa:true', async (t) => {
  const { env } = pastaTemporaria(t)
  const ocupante = createServer()
  await new Promise((resolver) => ocupante.listen(0, '127.0.0.1', resolver))
  t.after(() => new Promise((resolver) => ocupante.close(resolver)))
  const s = subirServir(t, env, ['--porta', String(ocupante.address().port)])
  assert.equal(await s.fim, 1)
  const linha = await s.primeira()
  assert.equal(linha.ok, false)
  assert.equal(linha.recusa, true)
})

test('um servir por casa: o segundo recusa com saída 1 e o primeiro segue servindo', async (t) => {
  const { pasta, env } = pastaTemporaria(t)
  const primeiro = subirServir(t, env)
  const linha = await primeiro.primeira()
  assert.equal(linha.ok, true)
  const segundo = subirServir(t, env)
  const recusa = await segundo.primeira()
  assert.equal(recusa.ok, false)
  assert.equal(recusa.recusa, true)
  assert.match(recusa.erro, /já há um servir/)
  assert.equal(await segundo.fim, 1)
  assert.equal((await chamar(linha.porta, 'GET', '/v1/saude', { token: TOKEN })).status, 200)
  // A recusa não apaga nem reescreve o servir.json do primeiro.
  assert.equal(JSON.parse(readFileSync(arquivoServir(pasta, env), 'utf8')).pid, primeiro.filho.pid)
})

test('servir.json órfão, de pid morto, não impede o servir de subir', async (t) => {
  const { pasta, env } = pastaTemporaria(t)
  const morto = spawn(process.execPath, ['-e', '0'], { windowsHide: true })
  await new Promise((resolver) => morto.on('close', resolver))
  const arquivo = arquivoServir(pasta, env)
  mkdirSync(dirname(arquivo), { recursive: true })
  writeFileSync(arquivo, JSON.stringify({ pid: morto.pid, porta: 1, agentes: [] }))
  const s = subirServir(t, env)
  const linha = await s.primeira()
  assert.equal(linha.ok, true)
  assert.equal(JSON.parse(readFileSync(arquivo, 'utf8')).pid, s.filho.pid)
})

test('supervisiona o agente do nucleo.db e o agente toca a campainha pela API', async (t) => {
  const { pasta, env } = pastaTemporaria(t)
  const manifesto = {
    agente: 'falso', versao: '0.0.1', banco: null, requer: { node: '>=24' },
    executor: { comando: 'node testes/fixtures/agente-falso.mjs', modos: ['servir'] }, tarefas: [], credenciais: []
  }
  comBancoDaCasa(pasta, 'nucleo', (db) => registrarAgente(db, JSON.stringify(manifesto), { raiz: RAIZ }), env)
  const execucao = '20261109-120000-abcd'
  const s = subirServir(t, { ...env, AGENTE_FALSO_MODO: 'no-ar', AGENTE_FALSO_CAMPAINHA: execucao })
  const { porta } = await s.primeira()
  let agentes = []
  await ate(async () => {
    agentes = (await chamar(porta, 'GET', '/v1/saude', { token: TOKEN })).corpo.agentes
    return agentes[0]?.estado === 'no-ar'
  }, 15_000)
  assert.equal(agentes[0].agente, 'falso')
  const lista = await chamar(porta, 'GET', '/v1/despachos', { token: TOKEN })
  assert.deepEqual(lista.corpo.despachos.map((d) => d.id), [`falso/${execucao}`])
  assert.match(s.erros(), /falso: campainha 202/)
  s.filho.stdin.end()
  assert.equal(await s.fim, 0)
})

// --- T9: o servir liga o chamar, o carteiro e o servir.json (no mesmo processo, ponte falsa) ---

const EXECUCAO = '20261109-120000-abcd'
const sha = (texto) => createHash('sha256').update(texto, 'utf8').digest('hex')

function ponteFalsa() {
  const prefixo = Buffer.from('FALSO:')
  const xor = (bytes) => { const s = Buffer.from(bytes); for (let i = 0; i < s.length; i++) s[i] ^= 0x5a; return s }
  return {
    selar: (valores) => valores.map((v) => Buffer.concat([prefixo, xor(v)])),
    abrir: (blobs) => blobs.map((b) => ({ ok: true, valor: xor(Buffer.from(b).subarray(prefixo.length)) }))
  }
}

const ROTAS_ACTIONS = [
  { metodo: 'GET', padrao: '^/v1/actions/execucoes$', escopo: 'qualquer' },
  { metodo: 'POST', padrao: '^/v1/actions/execucoes$', escopo: 'tela' },
  { metodo: 'GET', padrao: '^/v1/actions/execucoes/[A-Za-z0-9-]+$', escopo: 'qualquer' },
  { metodo: 'POST', padrao: '^/v1/actions/execucoes/[A-Za-z0-9-]+/assumir$', escopo: 'visita' },
  { metodo: 'POST', padrao: '^/v1/actions/execucoes/[A-Za-z0-9-]+/estado$', escopo: 'qualquer' },
  { metodo: 'GET', padrao: '^/v1/actions/mesa$', escopo: 'qualquer' }
]

async function servirComActions(t, extra = {}) {
  const { pasta, env } = pastaTemporaria(t)
  const http = join(pasta, 'http.jsonl')
  const ponte = ponteFalsa()
  const manifesto = {
    agente: 'falso', versao: '0.0.1', banco: null, requer: { node: '>=24' },
    executor: { comando: 'node testes/fixtures/agente-falso.mjs', modos: ['servir'] }, tarefas: [], credenciais: [],
    interface: { modulo: 'tela.html', api: 'http://127.0.0.1:{porta}/v1', rotas: ROTAS_ACTIONS }
  }
  comBancoDaCasa(pasta, 'nucleo', (db) => registrarAgente(db, JSON.stringify(manifesto), { raiz: RAIZ }), env)
  const shas = comBancoDaCasa(pasta, 'cofre', (db) => garantirTokensDoAgente(db, ponte, 'falso'), env)
  const ambiente = { ...env, OMNI_CARTEIRO: 'seco', AGENTE_FALSO_MODO: 'actions', AGENTE_FALSO_HTTP: http, ...extra }
  const entrada = new PassThrough()
  let saida = ''
  let erros = ''
  const coletor = (anexar) => ({ write: (p) => { anexar(String(p)); return true } })
  // A mesa do falso tem raiz no cwd dele (RAIZ): a sessão aberta ali é o destino do Actions.
  const sessoes = () => [{ nome: 'sessao-do-teste', cwd: RAIZ, status: 'idle', startedAt: 1 }]
  const fim = rodarServir(['--porta', '0'], {
    env: ambiente, saida: coletor((p) => { saida += p }), erro: coletor((p) => { erros += p }), entrada, ponte, sessoes
  })
  t.after(async () => { entrada.end(); await fim })
  await ate(() => saida.includes('\n'), 10_000)
  const { porta } = JSON.parse(saida.slice(0, saida.indexOf('\n')))
  await ate(async () => (await chamar(porta, 'GET', '/v1/saude', { token: TOKEN })).corpo.agentes[0]?.estado === 'no-ar', 15_000)
  const anotado = () => (existsSync(http) ? readFileSync(http, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const usos = (motivo) => comBancoDaCasa(pasta, 'cofre', (db) => db.prepare('SELECT COUNT(*) AS n FROM usos WHERE motivo = ?').get(motivo).n, env)
  const parar = async () => { entrada.end(); return fim }
  return { pasta, env: ambiente, porta, shas, anotado, usos, parar, erros: () => erros }
}

test('o agente sobe com o token dos agentes: a saúde abre, o chamar dá 403; o servir.json mostra a porta e some ao sair', async (t) => {
  const c = await servirComActions(t)
  const inicio = c.anotado().find((l) => l.inicio)?.inicio
  assert.ok(inicio, 'o falso anotou o que o token dele alcança')
  assert.notEqual(inicio.token, sha(TOKEN), 'o agente não recebe o token da ilha')
  assert.equal(inicio.saude, 200)
  assert.equal(inicio.chamar, 403)

  const arquivo = arquivoServir(c.pasta, c.env)
  const servir = JSON.parse(readFileSync(arquivo, 'utf8'))
  assert.equal(servir.pid, process.pid)
  assert.equal(servir.porta, c.porta)
  assert.equal(servir.actions, join(c.env.OMNI_CASA_BANCO, 'Actions'), 'casa de teste: o depósito fica ao lado dos bancos, nunca no Documentos do dono')
  const saude = await chamar(c.porta, 'GET', '/v1/saude', { token: TOKEN })
  assert.deepEqual(servir.agentes, [{ agente: 'falso', porta: saude.corpo.agentes[0].porta }])
  assert.ok(!readFileSync(arquivo, 'utf8').includes(TOKEN), 'sem token no servir.json')

  // Plano 4b: a ilha lê os painéis instalados com o estado do supervisor, sem a porta do agente.
  const telas = await chamar(c.porta, 'GET', '/v1/agentes', { token: TOKEN })
  assert.equal(telas.status, 200)
  assert.deepEqual(telas.corpo.agentes, [{
    agente: 'falso', versao: '0.0.1', raiz: RAIZ, modulo: 'tela.html', preload: null, painel: null, divergente: false, estado: 'no-ar'
  }])
  assert.ok(!JSON.stringify(telas.corpo).includes(String(saude.corpo.agentes[0].porta)), 'a porta do agente não vai à ilha')

  assert.equal(await c.parar(), 0)
  assert.equal(existsSync(arquivo), false, 'o servir.json some ao sair')
})

test('a ilha lê a fila pelo chamar com o token tela, aberto do cofre uma vez só', async (t) => {
  const c = await servirComActions(t)
  for (let i = 0; i < 2; i++) {
    const r = await chamar(c.porta, 'POST', '/v1/agentes/falso/chamar', { token: TOKEN, corpo: { metodo: 'GET', rota: '/v1/actions/execucoes' } })
    assert.equal(r.status, 200)
    assert.deepEqual(r.corpo, { status: 200, corpo: { execucoes: [] } })
  }
  const lidas = c.anotado().filter((l) => l.metodo === 'GET' && l.rota === '/v1/actions/execucoes')
  assert.equal(lidas.length, 2)
  assert.deepEqual(lidas.map((l) => l.token), [c.shas.tela, c.shas.tela])
  assert.equal(c.usos('chamar do servir (tela)'), 1, 'o token tela sai do cofre uma vez e fica na memória')
})

test('a campainha faz o carteiro assumir com o token visita e gravar o pedido; no modo seco não entrega e o recibo fica assumido', async (t) => {
  const c = await servirComActions(t)
  const criada = await chamar(c.porta, 'POST', '/v1/agentes/falso/chamar', { token: TOKEN, corpo: { metodo: 'POST', rota: '/v1/actions/execucoes', corpo: { instrucao: 'arrumar a gaveta' } } })
  assert.equal(criada.corpo.status, 200)
  let recibos = []
  await ate(async () => {
    recibos = (await chamar(c.porta, 'GET', '/v1/despachos?estado=assumido', { token: TOKEN })).corpo.despachos
    return recibos.length === 1
  }, 15_000)
  assert.equal(recibos[0].id, `falso/${EXECUCAO}`)
  assert.equal(c.anotado().find((l) => 'campainha' in l)?.campainha, 202)

  const assumir = c.anotado().find((l) => l.rota === `/v1/actions/execucoes/${EXECUCAO}/assumir`)
  assert.equal(assumir?.token, c.shas.visita, 'o carteiro assume com o token visita')
  const pedidos = join(c.pasta, 'actions', 'pedidos')
  assert.ok(existsSync(pedidos), 'os pedidos moram em <OMNI_HOME>/actions/pedidos')
  const arquivos = readdirSync(pedidos)
  assert.equal(arquivos.length, 1)
  const texto = readFileSync(join(pedidos, arquivos[0]), 'utf8')
  assert.match(texto, /arrumar a gaveta/)
  assert.ok(texto.includes(join(RAIZ, 'runtime', 'maos-actions.mjs')), 'o pedido manda devolver pelas mãos do Omni')
  assert.match(c.erros(), /seco/, 'o modo seco se anuncia no log')
  const ex = await chamar(c.porta, 'POST', '/v1/agentes/falso/chamar', { token: TOKEN, corpo: { metodo: 'GET', rota: `/v1/actions/execucoes/${EXECUCAO}` } })
  assert.equal(ex.corpo.corpo.estado, 'enviada')
  assert.equal(ex.corpo.corpo.destino.nome, 'sessao-do-teste')
})

test('agente que entra no ar com fila parada: o carteiro assume sem campainha e sem esperar a varredura', async (t) => {
  const parada = '20261109-080000-fila'
  const c = await servirComActions(t, { AGENTE_FALSO_FILA: parada })
  let recibos = []
  await ate(async () => {
    recibos = (await chamar(c.porta, 'GET', '/v1/despachos?estado=assumido', { token: TOKEN })).corpo.despachos
    return recibos.length === 1
  }, 15_000)
  assert.equal(recibos[0].id, `falso/${parada}`)
  assert.equal(c.anotado().some((l) => 'campainha' in l), false)
})

// A fila nativa: sem agente nenhum, a execução criada pela ilha toca a campainha do Actions e o carteiro a
// assume no próprio processo (escopo visita, sem token, sem HTTP), com o depósito como destino.
test('fila nativa do Actions: a execução da ilha é assumida pelo carteiro sem agente nenhum no ar', async (t) => {
  const { pasta, env } = pastaTemporaria(t)
  const deposito = join(pasta, 'Actions')
  mkdirSync(join(deposito, 'pontos'), { recursive: true })
  writeFileSync(join(deposito, 'pontos', 'ideia.md'), '# Ideia\n\n**Status:** aberto\n**Aberto em:** 01/11/2026\n**Estágio:** em teste\n\n## Histórico\n\n- 01/11/2026 — aberto\n')
  const ambiente = { ...env, OMNI_ACTIONS: deposito, OMNI_CARTEIRO: 'seco' }
  const entrada = new PassThrough()
  let saida = ''
  let erros = ''
  const coletor = (anexar) => ({ write: (p) => { anexar(String(p)); return true } })
  const fim = rodarServir(['--porta', '0'], {
    env: ambiente, saida: coletor((p) => { saida += p }), erro: coletor((p) => { erros += p }), entrada,
    sessoes: () => [{ nome: 'sessao-do-deposito', cwd: deposito, status: 'idle', startedAt: 1 }], vigiar: () => null
  })
  t.after(async () => { entrada.end(); await fim })
  await ate(() => saida.includes('\n'), 10_000)
  const { porta } = JSON.parse(saida.slice(0, saida.indexOf('\n')))
  assert.match(erros, /Actions reconciliado em .*: 1 ingeridos/, erros)

  const criada = await chamar(porta, 'POST', '/v1/actions/execucoes', { token: TOKEN, corpo: { slug: 'ideia', instrucao: 'arrumar a gaveta' } })
  assert.equal(criada.status, 200, criada.texto)
  const id = criada.corpo.dados
  let recibos = []
  await ate(async () => {
    recibos = (await chamar(porta, 'GET', '/v1/despachos?estado=assumido', { token: TOKEN })).corpo.despachos
    return recibos.length === 1
  }, 15_000)
  assert.equal(recibos[0].id, `actions/${id}`)
  const ex = await chamar(porta, 'GET', `/v1/actions/execucoes/${id}`, { token: TOKEN })
  assert.equal(ex.corpo.estado, 'enviada')
  assert.equal(ex.corpo.destino.nome, 'sessao-do-deposito')
  const pedidos = readdirSync(join(pasta, 'actions', 'pedidos'))
  assert.equal(pedidos.length, 1)
  assert.match(readFileSync(join(pasta, 'actions', 'pedidos', pedidos[0]), 'utf8'), /arrumar a gaveta/)
  entrada.end()
  assert.equal(await fim, 0)
})

test('o pedido vira arquivo só com id que não sai da pasta', async (t) => {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-pedidos-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const gravar = criarGravadorDePedidos(join(pasta, 'pedidos'))
  const arquivo = await gravar('20261109-120000-abcd', 'texto', 2)
  assert.equal(arquivo, join(pasta, 'pedidos', '20261109-120000-abcd-2.md'))
  assert.equal(readFileSync(arquivo, 'utf8'), 'texto')
  for (const id of ['../fora', 'a/b', 'a\\b', 'c:x', '.oculto', 'a..b']) {
    await assert.rejects(gravar(id, 'x', 0), /fora do formato/, id)
  }
  assert.deepEqual(readdirSync(join(pasta, 'pedidos')), ['20261109-120000-abcd-2.md'])
})

// --- 22/12: o Actions é nativo do Omni. A vigia da ponte do GitHub é filha DESTE servir (a chave da casa
// `ponte-vigia` liga), com um token do escopo ponte que nasce no servir e morre com ele: nada de cofre, e
// nenhum agente (o Oracle inclusive) recebe PONTE_VIGIA. Vigia que não sobe vira degradação: a ponte não
// derruba o servir. O `vigiar` aqui é falso (o de verdade abre um processo com o gh). ---

function vigiaFalsa() {
  const chamadas = []
  let paradas = 0
  const vigiar = (opcoes) => {
    chamadas.push(opcoes)
    return opcoes.ligada ? { parar: async () => { paradas += 1 } } : null
  }
  return { vigiar, chamadas, paradas: () => paradas }
}

async function servirComOraculo(t, { ligada = false, vigiar } = {}) {
  const { pasta, env } = pastaTemporaria(t)
  const registro = join(pasta, 'subidas.jsonl')
  const ponte = ponteFalsa()
  const manifesto = {
    agente: 'oraculo', versao: '0.0.1', banco: null, requer: { node: '>=24' },
    executor: { comando: 'node testes/fixtures/agente-falso.mjs', modos: ['servir'] }, tarefas: [], credenciais: []
  }
  comBancoDaCasa(pasta, 'nucleo', (db) => {
    registrarAgente(db, JSON.stringify(manifesto), { raiz: RAIZ })
    if (ligada) definirChave(db, 'ponte-vigia', true)
  }, env)
  // PONTE_VIGIA no ambiente do próprio servir: nem assim o filho do oraculo a herda.
  const ambiente = { ...env, AGENTE_FALSO_MODO: 'no-ar', AGENTE_FALSO_REGISTRO: registro, PONTE_VIGIA: 'ligar' }
  const entrada = new PassThrough()
  let saida = ''
  let erros = ''
  const coletor = (anexar) => ({ write: (p) => { anexar(String(p)); return true } })
  const fim = rodarServir(['--porta', '0'], {
    env: ambiente, saida: coletor((p) => { saida += p }), erro: coletor((p) => { erros += p }), entrada, ponte, vigiar
  })
  t.after(async () => { entrada.end(); await fim })
  await ate(() => saida.includes('\n'), 10_000)
  const { porta } = JSON.parse(saida.slice(0, saida.indexOf('\n')))
  await ate(async () => (await chamar(porta, 'GET', '/v1/saude', { token: TOKEN })).corpo.agentes[0]?.estado === 'no-ar', 15_000)
  const subidas = () => (existsSync(registro) ? readFileSync(registro, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const usos = () => comBancoDaCasa(pasta, 'cofre', (db) => db.prepare('SELECT COUNT(*) AS n FROM usos').get().n, env)
  const degradacoes = () => {
    const arquivo = join(pasta, 'banco', 'degradacoes.jsonl')
    return existsSync(arquivo) ? readFileSync(arquivo, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  }
  return { pasta, env: ambiente, porta, subidas, usos, degradacoes, erros: () => erros, parar: async () => { entrada.end(); return fim } }
}

test('chave desligada: a vigia nativa recebe ligada=false, o oraculo sobe sem PONTE_VIGIA e o cofre não é aberto', async (t) => {
  const v = vigiaFalsa()
  const c = await servirComOraculo(t, { vigiar: v.vigiar })
  await ate(() => v.chamadas.length === 1)
  assert.equal(v.chamadas[0].ligada, false)
  const [subida] = c.subidas()
  assert.equal(subida.ponte, null, 'o oraculo não recebe a vigia')
  assert.equal(subida.tokenPonte, null)
  assert.equal(c.usos(), 0, 'a ponte nativa não abre o cofre')
  assert.deepEqual(c.degradacoes(), [], 'desligada de propósito não é degradação')
  assert.match(c.erros(), /vigia da ponte do Actions desligada/)
  assert.equal(await c.parar(), 0)
  assert.equal(v.paradas(), 0)
})

test('chave ligada: a vigia nativa recebe o token do escopo ponte e a porta real; o token só fala com o Actions e nunca vai ao log', async (t) => {
  const v = vigiaFalsa()
  const c = await servirComOraculo(t, { ligada: true, vigiar: v.vigiar })
  await ate(() => v.chamadas.length === 1)
  const { ligada, token, porta, env } = v.chamadas[0]
  assert.equal(ligada, true)
  assert.equal(porta, c.porta, 'a vigia fala com a porta que o servir abriu')
  assert.equal(env.OMNI_CASA_BANCO, c.env.OMNI_CASA_BANCO)
  assert.match(token, /^[\x21-\x7e]{32,}$/)
  assert.notEqual(token, TOKEN)
  const resumos = await chamar(c.porta, 'GET', '/v1/actions/resumos', { token })
  assert.equal(resumos.status, 200, 'o token da ponte abre a fila de resumos do Actions')
  assert.equal((await chamar(c.porta, 'POST', '/v1/actions/pontos/qualquer/visto', { token, corpo: {} })).status, 403, 'escrita só da tela')
  assert.equal((await chamar(c.porta, 'GET', '/v1/saude', { token })).status, 403, 'fora do Actions, nada')
  const [subida] = c.subidas()
  assert.equal(subida.ponte, null, 'o oraculo nunca recebe PONTE_VIGIA')
  assert.equal(c.usos(), 0, 'o token da ponte não sai do cofre')
  assert.ok(!c.erros().includes(token), 'o valor do token nunca vai ao log')
  assert.match(c.erros(), /vigia da ponte do Actions de pé/)
  assert.equal(await c.parar(), 0)
  assert.equal(v.paradas(), 1, 'o desligamento para a vigia')
})

test('vigia que não sobe vira degradação servir.ponte-vigia e o servir segue de pé', async (t) => {
  const c = await servirComOraculo(t, { ligada: true, vigiar: () => { throw Object.assign(new Error('gh ausente'), { code: 'gh-ausente' }) } })
  await ate(() => c.degradacoes().length === 1)
  assert.deepEqual(c.degradacoes().map((d) => d.operacao), ['servir.ponte-vigia'])
  const saude = await chamar(c.porta, 'GET', '/v1/saude', { token: TOKEN })
  assert.equal(saude.status, 200)
  assert.equal(saude.corpo.agentes[0].estado, 'no-ar', 'a falta da ponte não derruba o servir')
  assert.match(c.erros(), /sem vigia da ponte \(gh-ausente\)/)
  assert.equal(await c.parar(), 0)
})
