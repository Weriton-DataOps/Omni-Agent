// Revisão do #43 (costura do Actions com o EN1.3/EN3.1): o recibo da sessão executora diz a geração do
// pedido. Ponta a ponta, sem servidor falso: o carteiro de verdade despacha no actions.db da casa, o
// pedido que ele monta traz os comandos de recibo, o comando é rodado pelas mãos (o CLI, no processo) e o
// servidor decide. Casos: reabertura pela tela, retorno atrasado da geração anterior, retorno atrasado do
// destino que já não é o da execução, recibo legado sem geração e geração futura. O fluxo do dono pela
// tela segue sem geração. A consulta ao avaliador no despacho leva a geração real da execução.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { criarActions } from '../runtime/actions/rotas.mjs'
import { criarCarteiro } from '../runtime/casa/carteiro.mjs'
import { rodarMaos } from '../runtime/maos-actions.mjs'

const AGORA = Date.parse('2026-12-25T02:00:00-03:00')
const MAOS = 'C:\\raiz\\runtime\\maos-actions.mjs'
const PONTO = `# Ideia boa

**Status:** aberto
**Aberto em:** 01/11/2026
**Estágio:** em teste

## Histórico

- 01/11/2026 — aberto
`

function saidaEmTexto() {
  let s = ''
  return { write: (p) => { s += p; return true }, json: () => JSON.parse(s), lido: () => s }
}

function casaDeTeste(t) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-recibo-geracao-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const deposito = join(pasta, 'Actions')
  mkdirSync(join(deposito, 'pontos'), { recursive: true })
  writeFileSync(join(deposito, 'pontos', 'ideia.md'), PONTO)
  const env = { ...process.env, OMNI_HOME: pasta, OMNI_CASA_BANCO: join(pasta, 'banco'), OMNI_ACTIONS: deposito }
  for (const fora of ['ORACULO_TOKEN', 'ORACULO_API', 'OMNI_VISITA_SECO']) delete env[fora]
  const actions = criarActions({ casa: pasta, env, raiz: deposito, relogio: () => AGORA, maquina: 'teste' })
  actions.reconciliar()

  // as sessões vivas mudam no meio: a reaberta vai a outra sessão (destino novo)
  let vivas = [{ nome: 'actions-1', sessionId: 's-1', pid: 11, cwd: deposito, status: 'idle', startedAt: 1 }]
  const pedidos = []
  const consultas = []
  // ganchos da entrega: a sessão que some depois de gravado o pedido e o mensageiro que falha
  let aoGravar = () => {}
  let entregar = async () => ({ ok: true })
  const carteiro = criarCarteiro({
    chamar: async (_agente, metodo, rota, corpo, opcoes = {}) => actions.atender(metodo, rota, corpo, opcoes.papel),
    agentes: () => ['casa'],
    sessoes: () => vivas,
    entregar: (...a) => entregar(...a),
    gravarPedido: (id, texto, n) => { pedidos.push(texto); aoGravar(); return `P:\\${id}-${n}.md` },
    marcar: () => {},
    maos: MAOS,
    pastaActions: deposito,
    consultarAutoridade: async (pedido) => { consultas.push(structuredClone(pedido)); return null }
  })

  // o CLI das mãos, no processo, no mesmo actions.db; sem servir no ar vale a raiz do ambiente
  const maos = async (argv) => {
    const saida = saidaEmTexto()
    const codigo = await rodarMaos(argv, { env, saida, casa: pasta, vivo: () => false, relogio: () => AGORA })
    return { codigo, corpo: saida.json() }
  }
  // o comando de recibo exatamente como o pedido o entrega, com a nota no lugar do marcador
  const comandoDoPedido = (texto, estado, nota) => {
    const linha = texto.split('\n').find((l) => l.includes(`--estado ${estado} `))
    assert.ok(linha, `o pedido não traz o comando de ${estado}`)
    const m = new RegExp(`node "${MAOS.replace(/\\/g, '\\\\')}" (execucao \\S+(?: --geracao \\d+)?) --estado ${estado} --nota "`).exec(linha)
    assert.ok(m, linha)
    return [...m[1].split(' '), '--estado', estado, '--nota', nota]
  }
  const ler = (id) => actions.atender('GET', `/v1/actions/execucoes/${id}`, undefined, 'tela').corpo
  const tela = (id, rota, corpo) => actions.atender('POST', `/v1/actions/execucoes/${id}/${rota}`, corpo, 'tela')
  return {
    actions, carteiro, pedidos, consultas, maos, comandoDoPedido, ler, tela, deposito,
    trocarSessoes: (s) => { vivas = s },
    depoisDeGravar: (f) => { aoGravar = f },
    mensageiro: (f) => { entregar = f }
  }
}

test('#43 recibo com geração, ponta a ponta: pedido, CLI e servidor com reabertura, retorno atrasado, destino errado e legado incerto', async (t) => {
  const c = casaDeTeste(t)
  const criada = c.actions.atender('POST', '/v1/actions/execucoes', { slug: 'ideia', instrucao: 'arrumar a gaveta' }, 'tela')
  assert.equal(criada.status, 200, JSON.stringify(criada.corpo))
  const id = criada.corpo.dados

  // geração 1: o carteiro despacha; o pedido traz a geração em cada comando de recibo
  await c.carteiro.tocar('casa')
  assert.equal(c.pedidos.length, 1, 'um pedido entregue')
  const pedido1 = c.pedidos[0]
  for (const estado of ['andando', 'concluida', 'bloqueada', 'falhou']) {
    assert.match(pedido1, new RegExp(`execucao ${id} --geracao 1 --estado ${estado} `), `o comando de ${estado} leva a geração`)
  }
  assert.equal(c.consultas.length, 1)
  assert.deepEqual(c.consultas[0].geracao, { tipo: 'missao', id: `actions-${id}`, geracao: 1 }, 'a consulta do despacho leva a missão com a geração real (AU-03 c)')
  assert.equal(c.ler(id).estado, 'enviada')
  assert.equal(c.ler(id).destino?.nome, 'actions-1')

  // a sessão da geração 1 conclui pelo comando do próprio pedido
  const concluiu = await c.maos(c.comandoDoPedido(pedido1, 'concluida', 'feito na geração 1'))
  assert.equal(concluiu.codigo, 0, JSON.stringify(concluiu.corpo))
  assert.equal(c.ler(id).estado, 'concluida')

  // o dono reabre pela tela, sem geração nenhuma: o fluxo dele vale e abre a geração 2
  assert.equal(c.tela(id, 'reenviar', {}).status, 200)
  assert.equal(c.ler(id).geracao, 2)
  assert.equal(c.ler(id).estado, 'na fila')

  // a geração 2 vai a outra sessão: actions-1 fechou, actions-2 é o destino novo
  c.trocarSessoes([{ nome: 'actions-2', sessionId: 's-2', pid: 12, cwd: c.deposito, status: 'idle', startedAt: 1 }])
  await c.carteiro.tocar('casa')
  assert.equal(c.pedidos.length, 2, 'a reaberta é outro pedido')
  const pedido2 = c.pedidos[1]
  assert.match(pedido2, new RegExp(`execucao ${id} --geracao 2 --estado concluida `))
  assert.deepEqual(c.consultas.at(-1).geracao, { tipo: 'missao', id: `actions-${id}`, geracao: 2 }, 'a reaberta consulta com a geração 2, não com a 1 fixa')
  assert.equal(c.ler(id).estado, 'enviada')
  assert.equal(c.ler(id).destino?.nome, 'actions-2')
  // o relato do próprio carteiro diz a geração que ele leu: a identidade inteira do destino novo (que o
  // vínculo da atualização em voo compara) é gravada, não anotada como incerta
  assert.equal(c.ler(id).destino?.sessionId, 's-2', 'o carteiro gravou a identidade do destino da geração 2')
  assert.equal(c.ler(id).eventos.filter((e) => e.incerto).length, 0, 'nenhum relato do carteiro virou incerto')

  const antes = c.ler(id).eventos.length
  // retorno atrasado da geração 1, do destino que já não é o da execução: só anota
  const atrasado = await c.maos(c.comandoDoPedido(pedido1, 'falhou', 'retorno tardio de actions-1'))
  assert.equal(atrasado.codigo, 0, 'a anotação não é erro para quem relata')
  // recibo legado, de pedido montado antes do vínculo: depois da reabertura é incerto, não geração nova
  const legado = await c.maos(['execucao', id, '--estado', 'concluida', '--nota', 'legado sem geracao'])
  assert.equal(legado.codigo, 0)
  // geração que ainda não existe: recusada
  const futura = await c.maos(['execucao', id, '--geracao', '3', '--estado', 'concluida', '--nota', 'do futuro'])
  assert.equal(futura.codigo, 1, 'geração futura é recusada pelo servidor')
  assert.match(futura.corpo.erro, /geração futura/u)
  // geração torta no CLI: recusada antes de chegar ao servidor
  const torta = await c.maos(['execucao', id, '--geracao', '2x', '--estado', 'concluida', '--nota', 'torta'])
  assert.equal(torta.codigo, 1)
  assert.match(torta.corpo.erro, /--geracao/u)

  const depois = c.ler(id)
  assert.equal(depois.estado, 'enviada', 'nenhum dos relatos de fora da geração mexeu no estado')
  assert.equal(depois.destino?.nome, 'actions-2')
  assert.equal(depois.geracao, 2)
  const novos = depois.eventos.slice(antes)
  assert.deepEqual(novos.map((e) => [e.anotacao === true, e.motivo, e.incerto === true, e.geracao]), [
    [true, 'evento-de-geracao-antiga', false, 2],
    [true, 'relato-sem-geracao-apos-reabertura', true, 2]
  ])
  assert.match(novos[0].nota, /relato da geração 1 anotado/u)
  assert.match(novos[1].nota, /legado sem geracao/u)

  // o recibo da geração corrente, pelo comando do pedido 2, conclui
  const certo = await c.maos(c.comandoDoPedido(pedido2, 'concluida', 'feito na geração 2'))
  assert.equal(certo.codigo, 0)
  assert.equal(c.ler(id).estado, 'concluida')

  // o dono responde pela tela à concluída: reabre na geração 3, sem dizer geração
  assert.equal(c.tela(id, 'responder', { texto: 'faltou a etiqueta' }).status, 200)
  assert.equal(c.ler(id).geracao, 3)
  assert.equal(c.ler(id).estado, 'na fila')
  // um recibo tardio da geração 2 não conclui a geração 3, nem pelo comando do pedido dela
  const tardio2 = await c.maos(c.comandoDoPedido(pedido2, 'concluida', 'eco da geração 2'))
  assert.equal(tardio2.codigo, 0)
  assert.equal(c.ler(id).estado, 'na fila', 'a geração 3 segue na fila')

  // sem sessão viva na geração 3: o relato de espera do carteiro diz a geração que ele leu e vale
  c.trocarSessoes([])
  await c.carteiro.tocar('casa')
  assert.equal(c.ler(id).estado, 'sem sessão', 'o relato de espera da geração 3 foi gravado')
  assert.equal(c.ler(id).eventos.filter((e) => e.incerto).length, 1, 'só o recibo legado ficou incerto')
})

test('#43 recibo legado sem geração continua valendo na geração 1, que só tem uma geração', async (t) => {
  const c = casaDeTeste(t)
  const id = c.actions.atender('POST', '/v1/actions/execucoes', { slug: 'ideia', instrucao: 'outra gaveta' }, 'tela').corpo.dados
  await c.carteiro.tocar('casa')
  assert.equal(c.ler(id).estado, 'enviada')
  const r = await c.maos(['execucao', id, '--estado', 'andando', '--nota', 'pedido antigo, sem geracao'])
  assert.equal(r.codigo, 0)
  assert.equal(c.ler(id).estado, 'andando', 'na geração 1 o legado é inequívoco')
  assert.equal(c.ler(id).eventos.filter((e) => e.incerto).length, 0)
})

test('#43 relatos do carteiro numa reaberta dizem a geração: sessão que some antes de receber e entrega que falha', async (t) => {
  const c = casaDeTeste(t)
  const id = c.actions.atender('POST', '/v1/actions/execucoes', { slug: 'ideia', instrucao: 'terceira gaveta' }, 'tela').corpo.dados
  await c.carteiro.tocar('casa')
  assert.equal((await c.maos(c.comandoDoPedido(c.pedidos[0], 'concluida', 'feito'))).codigo, 0)
  assert.equal(c.tela(id, 'reenviar', {}).status, 200)
  assert.equal(c.ler(id).geracao, 2)

  // a sessão some depois de gravado o pedido: o relato de espera da geração 2 vale
  c.depoisDeGravar(() => c.trocarSessoes([]))
  await c.carteiro.tocar('casa')
  assert.equal(c.ler(id).estado, 'sem sessão', 'a sessão que sumiu antes de receber foi relatada na geração 2')

  // ela volta, mas o mensageiro falha: o relato de falha da entrega na geração 2 vale
  c.depoisDeGravar(() => {})
  c.trocarSessoes([{ nome: 'actions-3', sessionId: 's-3', pid: 13, cwd: c.deposito, status: 'idle', startedAt: 1 }])
  c.mensageiro(async () => ({ ok: false, motivo: 'a sessão recusou o arquivo' }))
  assert.equal(c.tela(id, 'reenviar', {}).status, 200)
  assert.equal(c.ler(id).geracao, 2, 'reenviar o que não é terminal não abre geração')
  await c.carteiro.tocar('casa')
  assert.equal(c.ler(id).estado, 'falhou', 'a entrega que falhou foi relatada na geração 2')
  assert.equal(c.ler(id).eventos.filter((e) => e.incerto).length, 0, 'nenhum relato do carteiro virou incerto')
})
