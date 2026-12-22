// Mãos do Actions, nativas do Omni (22/12/2026). A visita e a sessão executora mexem no depósito e devolvem
// o estado por aqui. Desde que o Actions virou módulo do Omni, as mãos rodam as rotas no próprio processo,
// no actions.db da casa: sem Oracle instalado, sem servir no ar e sem token. As cercas continuam aqui:
// escopo visita dito pelas mãos, cota de propostas, visita a seco desligada e raiz conferida com o servir.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { listarServidores } from '../runtime/casa/loja-nucleo.mjs'
import { criarActions } from '../runtime/actions/rotas.mjs'
import { arquivoServir, rodarMaos } from '../runtime/maos-actions.mjs'

const MAOS = resolve(import.meta.dirname, '..', 'runtime', 'maos-actions.mjs')
const AGORA = Date.parse('2026-12-22T10:00:00-03:00')

const PONTO = `# Ideia boa

**Status:** aberto
**Aberto em:** 01/11/2026
**Estágio:** em teste
**Pra você:** olhar o resultado

## Histórico

- 01/11/2026 — aberto
`

function texto() {
  let s = ''
  return { write: (p) => { s += p; return true }, lido: () => s, json: () => JSON.parse(s) }
}

// Uma casa de teste sem agente nenhum registrado: o Oracle não existe aqui.
function preparar(t) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-maos-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const deposito = join(pasta, 'Actions')
  mkdirSync(join(deposito, 'pontos'), { recursive: true })
  for (const slug of ['ideia', 'outra', 'terceira']) writeFileSync(join(deposito, 'pontos', `${slug}.md`), PONTO)
  const casa = pasta
  const env = { ...process.env, OMNI_HOME: pasta, OMNI_CASA_BANCO: join(pasta, 'banco'), OMNI_ACTIONS: deposito }
  for (const fora of ['ORACULO_TOKEN', 'ORACULO_API', 'OMNI_VISITA_SECO']) delete env[fora]
  const actions = criarActions({ casa, env, raiz: deposito, relogio: () => AGORA })
  actions.reconciliar()
  const maos = async (argv, extra = {}) => {
    const saida = texto()
    const codigo = await rodarMaos(argv, { env: extra.env ?? env, saida, casa, vivo: extra.vivo ?? (() => false), relogio: () => AGORA })
    return { codigo, corpo: saida.json(), bruto: saida.lido() }
  }
  return { pasta, casa, env, deposito, actions, maos, disco: (rel) => readFileSync(join(deposito, rel), 'utf8') }
}

test('sem Oracle instalado: o nucleo.db não tem agente nenhum e a mesa sai do actions.db da casa', async (t) => {
  const c = preparar(t)
  assert.deepEqual(comBancoDaCasa(c.casa, 'nucleo', (db) => listarServidores(db), c.env), [], 'nenhum agente registrado')
  const r = await c.maos(['mesa'])
  assert.equal(r.codigo, 0, r.bruto)
  assert.equal(r.corpo.ok, true)
  assert.ok(r.corpo.cota, 'a cota de propostas vem junto')
  assert.ok(existsSync(join(c.env.OMNI_CASA_BANCO, 'actions.db')))
  assert.equal(existsSync(arquivoServir(c.casa, c.env)), false, 'nem servir no ar')
})

test('campo, histórico e ponto: escrevem pelo escopo visita e projetam no disco', async (t) => {
  const c = preparar(t)
  const campo = await c.maos(['campo', 'ideia', 'Estágio', 'semente'])
  assert.equal(campo.codigo, 0, campo.bruto)
  assert.equal(campo.corpo.ponto.slug, 'ideia')
  const hist = await c.maos(['historico', 'ideia', 'a visita olhou'])
  assert.equal(hist.codigo, 0, hist.bruto)
  const disco = c.disco(join('pontos', 'ideia.md'))
  assert.match(disco, /\*\*Estágio:\*\* semente/)
  assert.match(disco, /— a visita olhou/)
  const ponto = await c.maos(['ponto', 'ideia'])
  assert.equal(ponto.codigo, 0)
  assert.equal(ponto.corpo.ponto.slug, 'ideia')
  const nada = await c.maos(['ponto', 'nao-existe'])
  assert.deepEqual({ codigo: nada.codigo, corpo: nada.corpo }, { codigo: 1, corpo: { ok: false, erro: 'ponto não encontrado' } })
  const vazio = await c.maos(['historico', 'ideia', '   '])
  assert.deepEqual(vazio.corpo, { ok: false, erro: 'texto vazio' })
})

test('a cota de propostas de veredito vale nas mãos: a terceira do dia é recusada', async (t) => {
  const c = preparar(t)
  const torta = await c.maos(['propor-veredito', 'ideia', 'qualquer coisa'])
  assert.equal(torta.codigo, 1, 'fora do formato não gasta cota')
  assert.equal((await c.maos(['propor-veredito', 'ideia', 'arquivar — perdeu do acaso'])).codigo, 0)
  assert.equal((await c.maos(['propor-veredito', 'outra', 'vira projeto — ganhou do acaso'])).codigo, 0)
  const terceira = await c.maos(['propor-veredito', 'terceira', 'arquivar — mais uma'])
  assert.deepEqual({ codigo: terceira.codigo, corpo: terceira.corpo }, { codigo: 1, corpo: { ok: false, erro: 'cota de hoje esgotada: 2 propostas por dia' } })
})

test('a sessão executora devolve o estado da execução pelas mãos, sem token', async (t) => {
  const c = preparar(t)
  const criada = c.actions.atender('POST', '/v1/actions/execucoes', { slug: 'ideia', instrucao: 'arrumar a gaveta' }, 'tela')
  assert.equal(criada.status, 200, JSON.stringify(criada.corpo))
  const id = criada.corpo.dados
  assert.equal(c.actions.atender('POST', `/v1/actions/execucoes/${id}/assumir`, { sessao: 'sessao-1' }, 'visita').status, 200)
  const r = await c.maos(['execucao', id, '--estado', 'concluida', '--nota', 'feito'])
  assert.equal(r.codigo, 0, r.bruto)
  assert.deepEqual(r.corpo, { ok: true, id, estado: 'concluida' })
  const torto = await c.maos(['execucao', id, '--estado', 'enviada'])
  assert.deepEqual(torto.corpo, { ok: false, erro: '--estado andando|concluida|bloqueada|falhou' })
})

test('comando do WhatsApp aponta o script dele e comando desconhecido é recusado', async (t) => {
  const c = preparar(t)
  const zap = await c.maos(['avisar', 'oi'])
  assert.equal(zap.codigo, 1)
  assert.match(zap.corpo.erro, /scripts\/omni-actions\.mjs do Omni/)
  const outro = await c.maos(['apagar-tudo'])
  assert.match(outro.corpo.erro, /comando desconhecido/)
})

test('visita a seco: as mãos recusam sem abrir o banco', async (t) => {
  const c = preparar(t)
  rmSync(c.env.OMNI_CASA_BANCO, { recursive: true, force: true })
  const r = await c.maos(['historico', 'ideia', 'não pode'], { env: { ...c.env, OMNI_VISITA_SECO: '1' } })
  assert.equal(r.codigo, 1)
  assert.match(r.corpo.erro, /visita a seco/)
  assert.equal(existsSync(join(c.env.OMNI_CASA_BANCO, 'actions.db')), false, 'nem o banco nasce')
  assert.doesNotMatch(c.disco(join('pontos', 'ideia.md')), /não pode/)
})

test('raiz divergente do servir no ar: recusa antes de ler ou gravar; pid morto ou servir.json ilegível não travam', async (t) => {
  const c = preparar(t)
  const arquivo = arquivoServir(c.casa, c.env)
  mkdirSync(join(arquivo, '..'), { recursive: true })
  writeFileSync(arquivo, JSON.stringify({ pid: 4242, porta: 1, actions: join(c.pasta, 'OutroActions'), agentes: [] }))
  const recusa = await c.maos(['historico', 'ideia', 'iria pro lugar errado'], { vivo: () => true })
  assert.equal(recusa.codigo, 1)
  assert.match(recusa.corpo.erro, /a raiz do Actions não é a sua/)
  assert.doesNotMatch(c.disco(join('pontos', 'ideia.md')), /lugar errado/)

  const morto = await c.maos(['mesa'], { vivo: () => false })
  assert.equal(morto.codigo, 0, 'servir.json de pid morto é sobra')
  writeFileSync(arquivo, '{ quebrado')
  assert.equal((await c.maos(['mesa'], { vivo: () => true })).codigo, 0, 'ilegível não trava')
  writeFileSync(arquivo, JSON.stringify({ pid: 4242, porta: 1, actions: c.deposito, agentes: [] }))
  assert.equal((await c.maos(['mesa'], { vivo: () => true })).codigo, 0, 'a mesma raiz passa')
})

test('a linha de comando roda com o Node atual e sai com JSON, sem Oracle e sem servir', (t) => {
  const c = preparar(t)
  const r = spawnSync(process.execPath, [MAOS, 'ponto', 'ideia'], { env: c.env, encoding: 'utf8', windowsHide: true })
  assert.equal(r.status, 0, r.stderr || r.stdout)
  assert.equal(JSON.parse(r.stdout).ponto.slug, 'ideia')
  const ruim = spawnSync(process.execPath, [MAOS, 'ponto', 'nao-existe'], { env: c.env, encoding: 'utf8', windowsHide: true })
  assert.equal(ruim.status, 1)
  assert.deepEqual(JSON.parse(ruim.stdout), { ok: false, erro: 'ponto não encontrado' })
})
