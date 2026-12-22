// A vigia da ponte do Rick sob o `servir` do Omni (módulo Actions nativo; porte do teste do Oracle, lote 2,
// item 6). Nenhum teste aqui cria processo de verdade — o spawn é de mentira, e o relógio também, então a
// escada de backoff inteira roda em milissegundos. O que se prova: ela não liga sozinha, não sobe meia
// (token), só mata o filho que ela criou, não passa ao filho token que não é do escopo dele e não vaza
// token em log. A fiação com o servir de verdade está em testes/actions-servir.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import {
  ESPERAS_MS, GRACA_MS, SAUDAVEL_MS, SCRIPT, VARIAVEIS_FORA, ambienteDoFilho, vigiaDaPonte
} from '../runtime/actions/ponte/vigia.mjs'

const TOKEN = 'token-da-ponte-de-mentira'
const TOKEN_TELA = 'token-da-tela-de-mentira'
const TOKEN_OMNI = 'token-do-omni-de-mentira'
const TOKEN_ORACULO = 'token-velho-do-oraculo'

const AMBIENTE = {
  ACTIONS_TOKEN_TELA: TOKEN_TELA,
  OMNI_API: 'http://127.0.0.1:7777/v1',
  OMNI_API_TOKEN: TOKEN_OMNI,
  ORACULO_API: 'http://127.0.0.1:1/v1',
  ORACULO_TOKEN: TOKEN_ORACULO,
  PONTE_REPO: 'Weriton-DataOps/Actions',
  PATH: '/usr/bin'
}

// um filho de mentira: EventEmitter com os canos e um `morrer` para o teste puxar o tapete
function filhoFalso(pid) {
  const f = new EventEmitter()
  f.pid = pid
  f.stdout = new EventEmitter()
  f.stderr = new EventEmitter()
  f.sinais = []
  f.kill = (s = 'SIGTERM') => { f.sinais.push(s); return true }
  f.morrer = (codigo = 1, sinal = null) => f.emit('exit', codigo, sinal)
  return f
}

// a bancada: spawn de mentira, relógio na mão e o log recolhido
function bancada({ env = AMBIENTE, porta = 7310 } = {}) {
  const b = { criados: [], linhas: [], prazos: [], tempo: 0 }
  const criar = (exe, args, opcoes) => {
    const f = filhoFalso(1000 + b.criados.length)
    b.criados.push({ exe, args, opcoes, filho: f })
    return f
  }
  const agenda = (fn, ms) => { const t = { fn, ms, vivo: true }; b.prazos.push(t); return t }
  const cancela = (t) => { if (t) t.vivo = false }
  b.ultimo = () => b.criados.at(-1).filho
  b.correr = () => {
    const pendentes = b.prazos.filter((t) => t.vivo)
    b.prazos = []
    for (const t of pendentes) t.fn()
    return pendentes
  }
  b.esperas = () => b.prazos.filter((t) => t.vivo).map((t) => t.ms)
  b.vigia = vigiaDaPonte({ ligada: true, token: TOKEN, env, porta, criar, agenda, cancela, log: (l) => b.linhas.push(l), agora: () => b.tempo })
  return b
}

test('a vigia não liga sozinha: sem a chave ligada, nenhum processo nasce', () => {
  for (const ligada of [undefined, false, 0, '', null]) {
    const criados = []
    const v = vigiaDaPonte({ ligada, token: TOKEN, env: AMBIENTE, porta: 7310, criar: (...a) => { criados.push(a); return filhoFalso(1) } })
    assert.equal(v, null, `ligada=${JSON.stringify(ligada)} devia ficar desligada`)
    assert.deepEqual(criados, [], 'desligada não cria processo nenhum')
  }
  // a variável do Oracle de antes não liga nada aqui: quem decide é a chave da casa, lida pelo servir
  assert.equal(vigiaDaPonte({ env: { ...AMBIENTE, PONTE_VIGIA: 'ligar' }, token: TOKEN, porta: 7310, criar: () => { throw new Error('não') } }), null)
})

test('meia-vigia não existe: pedida sem o token dela, ou sem a porta aberta, ela estoura', () => {
  const nunca = () => { throw new Error('não devia ter criado processo') }
  for (const token of [undefined, '', 'curto', 'com espaço no meio']) {
    assert.throws(() => vigiaDaPonte({ ligada: true, token, env: AMBIENTE, porta: 7310, criar: nunca }), /token/, `token ${token}`)
  }
  for (const porta of [undefined, 0, -1, '7310', 1.5, NaN]) {
    assert.throws(() => vigiaDaPonte({ ligada: true, token: TOKEN, env: AMBIENTE, porta, criar: nunca }), /porta/, `porta ${porta}`)
  }
})

test('o filho é a ponte com --ligar, na porta que o servir abriu, e sem token que não é dele', () => {
  const b = bancada({ porta: 7311 })
  assert.equal(b.criados.length, 1)
  const { exe, args, opcoes } = b.criados[0]
  assert.equal(exe, process.execPath)
  assert.deepEqual(args, [SCRIPT, 'vigiar', '--ligar'], 'quem passa o --ligar é a vigia; à mão ele continua obrigatório')
  assert.match(SCRIPT, /runtime[\\/]actions[\\/]ponte[\\/]ponte\.mjs$/)
  assert.deepEqual(opcoes.stdio, ['ignore', 'pipe', 'pipe'], 'o filho não tem stdin: a parada é por sinal')
  assert.equal(opcoes.windowsHide, true)

  assert.equal(opcoes.env.ACTIONS_API, 'http://127.0.0.1:7311/v1', 'a porta de verdade, não a que pediram')
  assert.equal(opcoes.env.ACTIONS_TOKEN, TOKEN)
  assert.equal(opcoes.env.PONTE_REPO, 'Weriton-DataOps/Actions')
  assert.equal(opcoes.env.PATH, '/usr/bin', 'o resto do ambiente vai: o `gh` precisa do PATH')
  assert.deepEqual(VARIAVEIS_FORA, ['ACTIONS_TOKEN_TELA', 'OMNI_API_TOKEN', 'ORACULO_TOKEN', 'ORACULO_TOKEN_TELA', 'ORACULO_API'])
  for (const v of VARIAVEIS_FORA) assert.equal(v in opcoes.env, false, `${v} não é da ponte`)
  assert.equal(JSON.stringify(opcoes.env).includes(TOKEN_TELA), false, 'o token da tela não vai para a ponte: o ok não é dela')
  assert.equal(JSON.stringify(opcoes.env).includes(TOKEN_OMNI), false)
  assert.equal(JSON.stringify(opcoes.env).includes(TOKEN_ORACULO), false)

  assert.deepEqual(ambienteDoFilho({ A: '1', ACTIONS_TOKEN_TELA: 'x' }, 9, 'tok-da-ponte'),
    { A: '1', ACTIONS_API: 'http://127.0.0.1:9/v1', ACTIONS_TOKEN: 'tok-da-ponte' })
})

test('a voz do filho vai para o log do servir, cortada, e sem token', () => {
  const b = bancada()
  b.ultimo().stdout.emit('data', `{"ok":true,"vigia":"de pé"}\n\n{"em":"agora","acoes":[]}\n`)
  b.ultimo().stderr.emit('data', `erro com o ${TOKEN} dentro\n`)
  b.ultimo().stdout.emit('data', `${'x'.repeat(900)}\n`)
  assert.deepEqual(b.linhas.slice(0, 3).map((l) => l.slice(0, 20)), [
    'ponte: vigia de pé (', 'ponte: {"ok":true,"v', 'ponte: {"em":"agora"'
  ])
  const longa = b.linhas.at(-1)
  assert.equal(longa.length, 'ponte: '.length + 300, 'linha de 900 não entope o log')
  // o token vaza se o FILHO o imprimir — a vigia não o imprime, e é só isso que ela controla
  assert.ok(b.linhas.some((l) => l.includes(TOKEN)) === true, 'o que o filho escreve, a vigia repassa')
  assert.equal(b.linhas.filter((l) => l.includes(TOKEN)).length, 1, 'e a vigia não acrescenta nenhuma cópia do token')
})

test('queda religa com backoff, e filho que viveu volta ao começo da escada', () => {
  const b = bancada()
  const escada = []
  for (let i = 0; i < 7; i += 1) {
    b.ultimo().morrer(1)
    escada.push(b.esperas()[0])
    b.tempo += 1
    b.correr()
  }
  assert.deepEqual(escada, [2_000, 5_000, 15_000, 30_000, 60_000, 60_000, 60_000], 'a escada para no último degrau')
  assert.deepEqual(ESPERAS_MS, [2_000, 5_000, 15_000, 30_000, 60_000])
  assert.equal(b.criados.length, 8, 'cada degrau subiu um filho novo')
  assert.ok(b.linhas.some((l) => /a vigia caiu \(código 1\); religa em 2s/.test(l)))

  // um filho que ficou de pé o tempo do saudável: a próxima queda volta a 2s
  b.tempo += SAUDAVEL_MS
  b.ultimo().morrer(null, 'SIGSEGV')
  assert.deepEqual(b.esperas(), [2_000])
  assert.ok(b.linhas.some((l) => /sinal SIGSEGV/.test(l)))
  assert.equal(b.vigia.passo(), 1)
})

test('cai com o servir: parar mata o filho, e depois dele nada religa', async () => {
  const b = bancada()
  const primeiro = b.ultimo()
  assert.equal(b.vigia.pid(), primeiro.pid)
  const parando = b.vigia.parar()
  assert.deepEqual(primeiro.sinais, ['SIGTERM'], 'ordem graciosa primeiro')
  assert.deepEqual(b.esperas(), [GRACA_MS], 'e o SIGKILL marcado para a graça')
  primeiro.morrer(0, 'SIGTERM')
  await parando
  assert.equal(b.criados.length, 1, 'a morte pedida não religa nada')
  assert.deepEqual(b.esperas(), [], 'o prazo do SIGKILL foi cancelado')
  assert.equal(b.vigia.pid(), null)
  await b.vigia.parar()

  // filho teimoso: a graça vence e vem o SIGKILL
  const c = bancada()
  const teimoso = c.ultimo()
  c.vigia.parar()
  c.correr()
  assert.deepEqual(teimoso.sinais, ['SIGTERM', 'SIGKILL'])

  // parada com o religamento já marcado: o prazo morre e nenhum filho novo nasce
  const d = bancada()
  d.ultimo().morrer(1)
  assert.deepEqual(d.esperas(), [2_000])
  await d.vigia.parar()
  assert.deepEqual(d.esperas(), [])
  d.correr()
  assert.equal(d.criados.length, 1)
})

test('só o filho dela morre: o sinal vai no objeto do spawn, nunca num nome de processo', () => {
  const b = bancada()
  const primeiro = b.ultimo()
  b.ultimo().morrer(1)
  b.correr()
  const segundo = b.ultimo()
  assert.notEqual(primeiro.pid, segundo.pid)
  b.vigia.parar()
  assert.deepEqual(primeiro.sinais, [], 'o filho que já morreu não leva sinal nenhum')
  assert.deepEqual(segundo.sinais, ['SIGTERM'], 'o sinal é só para o filho vivo')
  const comandos = b.criados.map((c) => `${c.exe} ${c.args.join(' ')}`)
  assert.equal(comandos.some((c) => /taskkill|pkill|killall/i.test(c)), false, 'matar node em massa, nunca')
})

test('o filho que não nasce não derruba o servir: o erro do spawn vira log', () => {
  const b = bancada()
  b.ultimo().emit('error', Object.assign(new Error('x'), { code: 'ENOENT' }))
  assert.ok(b.linhas.some((l) => /a vigia não subiu \(ENOENT\)/.test(l)))
})
