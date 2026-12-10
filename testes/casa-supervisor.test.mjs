import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { criarSupervisor, esperaDoBackoff, partirComando } from '../runtime/casa/supervisor.mjs'
import { ate } from './fixtures/chamar-api.mjs'

const RAIZ = resolve(import.meta.dirname, '..')
const FALSO = 'node testes/fixtures/agente-falso.mjs'
const API = { url: 'http://127.0.0.1:9/v1', token: 'token-de-teste' }
const daquiA = (ms) => new Promise((resolver) => setTimeout(resolver, ms))
const sha = (texto) => createHash('sha256').update(texto, 'utf8').digest('hex')

function preparar(t, modo, { agente = {}, opcoes = {} } = {}) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-supervisor-'))
  const registro = join(pasta, 'registro.jsonl')
  const logs = []
  const supervisor = criarSupervisor({
    agentes: [{ agente: 'falso', raiz: RAIZ, comando: FALSO, divergente: false, ...agente }],
    omniApi: API,
    env: { ...process.env, AGENTE_FALSO_MODO: modo, AGENTE_FALSO_REGISTRO: registro },
    log: (linha) => logs.push(linha),
    baseMs: 40, tetoMs: 160, subidaMs: 5_000, paradaMs: 3_000,
    ...opcoes
  })
  t.after(async () => {
    await supervisor.parar()
    try { rmSync(pasta, { recursive: true, force: true }) } catch { /* sobra temporária */ }
  })
  const subidas = () => (existsSync(registro) ? readFileSync(registro, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  return { supervisor, subidas, logs, unico: () => supervisor.estado()[0] }
}

test('backoff dobra até o teto e o comando troca node pelo executável atual', () => {
  assert.deepEqual([1, 2, 3, 4, 9].map((n) => esperaDoBackoff(n, 40, 160)), [40, 80, 160, 160, 160])
  assert.deepEqual(partirComando('node executor/a.mjs', 'NODE'), { programa: 'NODE', argumentos: ['executor/a.mjs'] })
  assert.deepEqual(partirComando('  python   vigia.py ', 'NODE'), { programa: 'python', argumentos: ['vigia.py'] })
  assert.throws(() => partirComando('   '), TypeError)
})

test('sobe, lê a porta da 1ª linha, passa a API por env e para quando pedem', async (t) => {
  const { supervisor, subidas, unico } = preparar(t, 'no-ar')
  supervisor.iniciar()
  await ate(() => unico().estado === 'no-ar')
  const no = unico()
  assert.ok(Number.isInteger(no.porta) && no.porta > 0)
  assert.ok(Number.isInteger(no.pid))
  const [subida] = subidas()
  assert.deepEqual(subida.argv, ['servir', '--porta', '0'])
  assert.equal(subida.api, API.url)
  assert.equal(subida.token, true)
  assert.equal(subida.ponte, null, 'sem ambiente extra, nada de vigia da ponte no filho')
  assert.equal(subida.tokenPonte, null)
  assert.equal(resolve(subida.cwd).toLowerCase(), RAIZ.toLowerCase())
  await supervisor.parar()
  assert.equal(unico().estado, 'parado')
  assert.equal(unico().pid, null)
})

test('aoMudar avisa quando o agente entra no ar e quando sai dele; erro dele vira log', async (t) => {
  const vistos = []
  const { supervisor, logs, unico } = preparar(t, 'no-ar', {
    opcoes: { aoMudar: () => { vistos.push(unico().estado); if (vistos.length === 1) throw new Error('disco cheio') } }
  })
  supervisor.iniciar()
  await ate(() => vistos.length === 1)
  assert.deepEqual(vistos, ['no-ar'])
  assert.ok(logs.some((l) => /aoMudar: disco cheio/.test(l)), logs.join('\n'))
  process.kill(unico().pid)
  await ate(() => vistos.length >= 2)
  assert.equal(vistos[1], 'esperando', 'a queda avisa depois de sair do ar')
  await ate(() => vistos.length >= 3)
  assert.equal(vistos[2], 'no-ar', 'a volta avisa de novo')
  await supervisor.parar()
  assert.deepEqual(vistos.slice(3), ['parado'], 'parar também tira do ar')
})

test('quem nunca entra no ar não chama o aoMudar', async (t) => {
  let vezes = 0
  const { supervisor, unico } = preparar(t, 'uso', { opcoes: { aoMudar: () => { vezes += 1 } } })
  supervisor.iniciar()
  await ate(() => unico().estado === 'recusado')
  await daquiA(200)
  assert.equal(vezes, 0)
})

test('saída 2 é recusa permanente: uma subida só', async (t) => {
  const { supervisor, subidas, unico } = preparar(t, 'uso')
  supervisor.iniciar()
  await ate(() => unico().estado === 'recusado')
  assert.match(unico().erro, /saída 2/)
  await daquiA(400)
  assert.equal(subidas().length, 1)
})

test('recusa:true na 1ª linha é permanente e traz o erro do agente', async (t) => {
  const { supervisor, subidas, unico } = preparar(t, 'recusa')
  supervisor.iniciar()
  await ate(() => unico().estado === 'recusado')
  assert.equal(unico().erro, 'sem credencial da api')
  await daquiA(400)
  assert.equal(subidas().length, 1)
})

test('queda volta com espera dobrada, e parar corta o ciclo', async (t) => {
  const { supervisor, subidas, logs, unico } = preparar(t, 'cai')
  supervisor.iniciar()
  await ate(() => subidas().length >= 3)
  assert.ok(unico().falhas >= 2)
  assert.ok(logs.some((l) => /nova tentativa em 80 ms/.test(l)), logs.join('\n'))
  assert.ok(logs.some((l) => /caiu de propósito/.test(l)), 'o stderr do agente vai para o log')
  await supervisor.parar()
  const depois = subidas().length
  supervisor.iniciar() // supervisor parado não ressuscita: quem quiser de novo cria outro
  await daquiA(400)
  assert.equal(subidas().length, depois)
  assert.equal(unico().estado, 'parado')
})

test('sem a 1ª linha no prazo, mata e tenta de novo', async (t) => {
  const { supervisor, subidas, logs } = preparar(t, 'mudo', { opcoes: { subidaMs: 300 } })
  supervisor.iniciar()
  await ate(() => subidas().length >= 2)
  assert.ok(logs.some((l) => /sem a 1ª linha no prazo/.test(l)), logs.join('\n'))
})

test('manifesto divergente não sobe', async (t) => {
  const { supervisor, subidas, unico } = preparar(t, 'no-ar', { agente: { divergente: true } })
  supervisor.iniciar()
  await daquiA(300)
  assert.equal(unico().estado, 'manifesto-divergente')
  assert.equal(subidas().length, 0)
})

// A vigia da ponte (0.38.0): o ambiente extra é pedido por agente, a cada subida, e entra no filho
// antes da API do Omni — ninguém troca OMNI_API nem OMNI_API_TOKEN por ali.
const SEGREDO = 'token-da-ponte-que-nunca-aparece-em-log'

test('o ambiente extra do agente entra no filho e não pisa na API do Omni', async (t) => {
  const pedidos = []
  const { supervisor, subidas, unico } = preparar(t, 'no-ar', {
    opcoes: {
      ambiente: (agente) => {
        pedidos.push(agente)
        return { PONTE_VIGIA: 'ligar', ORACULO_TOKEN: SEGREDO, OMNI_API: 'http://127.0.0.1:1/v1', OMNI_API_TOKEN: 'token-trocado' }
      }
    }
  })
  supervisor.iniciar()
  await ate(() => unico().estado === 'no-ar')
  assert.deepEqual(pedidos, ['falso'], 'o extra é pedido pelo nome do agente')
  const [subida] = subidas()
  assert.equal(subida.ponte, 'ligar')
  assert.equal(subida.tokenPonte, sha(SEGREDO), 'o valor chega inteiro ao filho')
  assert.equal(subida.api, API.url, 'o extra não troca a API do Omni')
  assert.equal(subida.tokenApi, sha(API.token), 'nem o token dos agentes')
})

test('o ambiente extra é pedido de novo em cada subida e o que falha não derruba o agente', async (t) => {
  let vezes = 0
  const { supervisor, subidas, logs } = preparar(t, 'cai', {
    opcoes: {
      // Segredo rodado entre subidas: quem guardasse o da primeira entregaria o velho na terceira.
      ambiente: () => { vezes += 1; if (vezes === 1) throw new Error('cofre fechado'); return { PONTE_VIGIA: 'ligar', ORACULO_TOKEN: `${SEGREDO}-${vezes}` } }
    }
  })
  supervisor.iniciar()
  await ate(() => subidas().length >= 3)
  assert.ok(vezes >= 3, 'cada subida pede o ambiente outra vez')
  assert.equal(subidas()[0].ponte, null, 'a 1ª subiu sem o extra, não recusada')
  assert.equal(subidas()[1].ponte, 'ligar')
  assert.equal(subidas()[1].tokenPonte, sha(`${SEGREDO}-2`))
  assert.equal(subidas()[2].tokenPonte, sha(`${SEGREDO}-3`), 'a subida de agora usa o segredo de agora')
  assert.ok(logs.some((l) => /falso: ambiente extra: cofre fechado/.test(l)), logs.join('\n'))
  assert.ok(!logs.join('\n').includes(SEGREDO), 'o valor do token nunca vai ao log')
})

test('ambiente extra que devolve nada mantém o filho igual ao de sempre', async (t) => {
  const { supervisor, subidas, unico } = preparar(t, 'no-ar', { opcoes: { ambiente: () => null } })
  supervisor.iniciar()
  await ate(() => unico().estado === 'no-ar')
  const [subida] = subidas()
  assert.equal(subida.ponte, null)
  assert.equal(subida.api, API.url)
})

test('comando que não existe é recusa permanente', async (t) => {
  const { supervisor, unico } = preparar(t, 'no-ar', { agente: { comando: 'programa-que-nao-existe-omni x.mjs' } })
  supervisor.iniciar()
  await ate(() => unico().estado === 'recusado')
  assert.match(unico().erro, /não encontrado/)
})
