// O carteiro (F2, plano 4a, T7): tira da fila do agente, escolhe a sessão, assume, grava o pedido e
// entrega. Aqui a fila é um Oráculo falso em memória que imita o contrato do E3 (leitura devolve o dado
// cru; assumir dá 409 fora da fila; estado aceita destino).
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { criarActions } from '../runtime/actions/rotas.mjs'
import { criarCarteiro, temFila } from '../runtime/casa/carteiro.mjs'
import { atualizacoesPendentes, geracaoDaExecucao, mesmoDestino, situacaoDaAtualizacao } from '../runtime/actions/vinculo-atualizacao.mjs'
import { caminhoRegistroAutoridade, consultarAvaliador } from '../runtime/autoridade-efeito.mjs'

const ID = '20261109-120000-abcd'
// EN5.7 (RT1, D2): o aviso que a única sessão do projeto, ociosa, recebe junto com a demanda
const AVISO_OCIOSA = 'a única sessão aberta do projeto estava ociosa e recebeu sem ser pedida'
const ID2 = '20261109-120500-beef'
const SESSOES = [
  { nome: 'omni-24', cwd: 'C:\\U\\Omni', status: 'idle', startedAt: 5 },
  { nome: 'saturno-2', cwd: 'C:\\U\\Saturno', status: 'idle', startedAt: 1 }
]
const PROJETOS = [{ nome: 'Saturno', pasta: 'C:\\U\\Saturno', fase: 'go-live', dor: 'prazo', itens: [{ titulo: 'Fase 1', data: '05/11/2026' }] }]
const PONTOS = { 'card-novo': { slug: 'card-novo', titulo: 'Card novo', proximoPasso: 'desenhar', potencial: { nivel: 1, motivo: 'pedido dele' } } }

const execucao = (id, extra = {}) => ({
  id, slug: '', projeto: 'saturno', titulo: 'Saturno', instrucao: 'migra o card', estado: 'na fila', destino: null,
  eventos: [{ em: 1, estado: 'na fila', nota: 'mandada pela tela do Actions' }], ...extra
})

const MARCA_PONTE = /^\[rick\] issue #\d+ — \S+/

function oraculoFalso(execucoes, { mesa = { raiz: 'C:\\U\\Actions', projetos: PROJETOS }, antigo = false } = {}) {
  const fila = new Map(execucoes.map((e) => [e.id, structuredClone(e)]))
  const chamadas = []
  const naoAchou = { status: 404, corpo: { ok: false, erro: 'não encontrado' } }
  async function chamar(agente, metodo, rota, corpo, opcoes = {}) {
    chamadas.push({ agente, metodo, rota, corpo, papel: opcoes.papel })
    let m
    if (metodo === 'GET' && rota === '/v1/actions/execucoes?estado=pendente') {
      // EN1.3: a caixa do carteiro é a fila e, depois dela, a execução com atualização em voo não entregue
      const lista = [...fila.values()]
      return { status: 200, corpo: { execucoes: [...lista.filter((e) => e.estado === 'na fila'), ...lista.filter((e) => e.estado !== 'na fila' && atualizacoesPendentes(e).length)].map((e) => structuredClone(e)) } }
    }
    // a reserva e o carimbo com o vínculo lido (o servidor de verdade está nos testes de integração abaixo)
    if (metodo === 'POST' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)\/atualizacao-(tentada|entregue)$/.exec(rota))) {
      const e = fila.get(m[1])
      const ev = e?.eventos?.[corpo.evento]
      const s = situacaoDaAtualizacao(e, ev)
      const recusa = (erro) => ({ status: 409, corpo: { ok: false, erro } })
      if (corpo.geracao !== geracaoDaExecucao(e) || !mesmoDestino(corpo.destino, e.destino)) return recusa('o vínculo mudou')
      if (m[2] === 'tentada' && corpo.desfazer) { if (s !== 'tentada') return recusa(s); delete ev.tentadaEm }
      else if (m[2] === 'tentada') { if (s !== 'pendente') return recusa(s); ev.tentadaEm = 2 }
      else { if (s !== 'tentada') return recusa(s); Object.assign(ev, { entregueEm: 2, entregueA: corpo.sessao }) }
      return { status: 200, corpo: { ok: true, dados: { id: m[1], estado: e.estado } } }
    }
    if (metodo === 'GET' && rota === '/v1/actions/mesa') return mesa === null ? { status: 0, corpo: { ok: false, erro: 'fora do ar' } } : { status: 200, corpo: mesa }
    if (metodo === 'GET' && (m = /^\/v1\/actions\/pontos\/([a-z0-9-]+)$/.exec(rota))) return PONTOS[m[1]] ? { status: 200, corpo: PONTOS[m[1]] } : naoAchou
    if (metodo === 'GET' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)$/.exec(rota))) return fila.has(m[1]) ? { status: 200, corpo: structuredClone(fila.get(m[1])) } : naoAchou
    if (metodo === 'POST' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)\/assumir$/.exec(rota))) {
      const e = fila.get(m[1])
      if (!e) return naoAchou
      if (e.estado !== 'na fila') return { status: 409, corpo: { ok: false, erro: `execução não está na fila (${e.estado})` } }
      Object.assign(e, { estado: 'enviada', destino: { nome: corpo.sessao } })
      e.eventos.push({ estado: 'enviada', nota: `assumida por ${corpo.sessao}` })
      return { status: 200, corpo: { ok: true, dados: { id: e.id, estado: e.estado, destino: e.destino } } }
    }
    if (metodo === 'POST' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)\/estado$/.exec(rota))) {
      const e = fila.get(m[1])
      // lote 5, item 2 do Oracle (docs/desenho/2026-12-10-sem-sessao-segue-na-fila.md): "sem sessão" numa
      // execução nascida na ponte e não importada a devolve à FILA com a marca esperandoSessao e responde
      // `na fila`; relato repetido é silêncio — nem evento, nem carimbo. `antigo` imita o Oracle de antes.
      if (!antigo && corpo.estado === 'sem sessão' && !e.importada && MARCA_PONTE.test(String(e.instrucao).split('\n', 1)[0])) {
        if (!e.esperandoSessao) {
          e.esperandoSessao = true
          e.estado = 'na fila'
          e.eventos.push({ estado: 'na fila', nota: `sem sessão agora: segue na fila até abrir uma sessão (${corpo.nota})` })
        }
        return { status: 200, corpo: { ok: true, dados: { id: e.id, estado: e.estado } } }
      }
      delete e.esperandoSessao
      e.estado = corpo.estado
      if (corpo.destino !== undefined) e.destino = corpo.destino
      e.eventos.push({ estado: corpo.estado, nota: corpo.nota })
      return { status: 200, corpo: { ok: true, dados: { id: e.id, estado: e.estado } } }
    }
    return naoAchou
  }
  return { chamar, chamadas, fila }
}

function montar(oraculo, extra = {}) {
  const recibos = []
  const entregas = []
  const pedidos = new Map()
  const logs = []
  const carteiro = criarCarteiro({
    chamar: oraculo.chamar,
    agentes: () => ['oraculo'],
    sessoes: () => SESSOES,
    entregar: async (nome, arquivo) => { entregas.push({ nome, arquivo }); return { ok: true } },
    gravarPedido: (id, texto, n) => { const arquivo = `P:\\${id}-${n}.md`; pedidos.set(arquivo, texto); return arquivo },
    marcar: (recibo) => { recibos.push(recibo) },
    maos: 'M.mjs',
    pastaActions: 'C:\\U\\Reserva',
    log: (texto) => logs.push(texto),
    maquina: 'maquina-teste',
    ...extra
  })
  return { carteiro, recibos, entregas, pedidos, logs }
}

const rotasDe = (oraculo) => oraculo.chamadas.map((c) => `${c.metodo} ${c.rota}`)

test('fila com uma: sessão da pasta do projeto, assume, entrega o pedido gravado, marca enviada e recibo assumido', async () => {
  const o = oraculoFalso([execucao(ID, { slug: 'card-novo' })])
  const { carteiro, recibos, entregas, pedidos } = montar(o)
  await carteiro.tocar('oraculo')
  assert.ok(o.chamadas.every((c) => c.papel === 'visita' && c.agente === 'oraculo'), 'tudo com o token visita')
  const assumir = o.chamadas.find((c) => c.rota.endsWith('/assumir'))
  assert.deepEqual(assumir.corpo, { sessao: 'saturno-2' })
  assert.deepEqual(entregas, [{ nome: 'saturno-2', arquivo: `P:\\${ID}-1.md` }])
  const pedido = pedidos.get(`P:\\${ID}-1.md`)
  for (const trecho of ['migra o card', '## Projeto: Saturno', 'Pasta: C:\\U\\Saturno', '- Fase 1 — 05/11/2026', '## Ponto do Actions: Card novo (card-novo)', `node "M.mjs" execucao ${ID} --geracao 1 --estado concluida`]) {
    assert.ok(pedido.includes(trecho), trecho)
  }
  const ex = o.fila.get(ID)
  assert.equal(ex.estado, 'enviada')
  // EN5.7 (D1, RT1): o destino leva a máquina, e a única sessão do projeto, ociosa, recebe com aviso
  assert.deepEqual(ex.destino, { nome: 'saturno-2', cwd: 'C:\\U\\Saturno', motivo: 'sessão aberta na pasta do projeto', maquina: 'maquina-teste', aviso: AVISO_OCIOSA })
  assert.equal(ex.eventos.at(-1).nota, `entregue a saturno-2 (sessão aberta na pasta do projeto) · aviso: ${AVISO_OCIOSA}`)
  assert.deepEqual(recibos, [{ agente: 'oraculo', execucao: ID, estado: 'assumido', detalhe: 'entregue a saturno-2' }])
})

test('sem sessão viva: "sem sessão" com a pasta a abrir, sem assumir, recibo falhou', async () => {
  const o = oraculoFalso([execucao(ID)])
  const { carteiro, recibos, entregas } = montar(o, { sessoes: () => [] })
  await carteiro.tocar('oraculo')
  assert.equal(rotasDe(o).some((r) => r.endsWith('/assumir')), false)
  assert.equal(entregas.length, 0)
  const ex = o.fila.get(ID)
  assert.equal(ex.estado, 'sem sessão')
  assert.match(ex.eventos.at(-1).nota, /abra uma em C:\\U\\Saturno/)
  assert.deepEqual(recibos, [{ agente: 'oraculo', execucao: ID, estado: 'falhou', detalhe: 'sem sessão' }])
})

test('demanda sem dono, ou de dono fechado, não vai para a sessão de ninguém', async () => {
  const ABERTAS = [...SESSOES.slice(0, 1), { nome: 'actions-1', cwd: 'C:\\U\\Actions', status: 'idle', startedAt: 9 }]
  for (const [ex, nota] of [
    [{ projeto: '' }, /não diz de qual projeto é/],
    [{ projeto: 'Lens' }, /o projeto Lens não tem pasta cadastrada/],
    [{ projeto: 'saturno' }, /abra uma em C:\\U\\Saturno/]
  ]) {
    const o = oraculoFalso([execucao(ID, ex)])
    const { carteiro, entregas } = montar(o, { sessoes: () => ABERTAS })
    await carteiro.tocar('oraculo')
    assert.deepEqual(entregas, [], `${ex.projeto || 'sem projeto'}: Omni e Actions abertos e nenhum recebe`)
    assert.match(o.fila.get(ID).eventos.at(-1).nota, nota)
  }
})

test('ponto do Actions sem projeto: é da pasta do Actions, a da mesa ou a de reserva', async () => {
  const o = oraculoFalso([execucao(ID, { projeto: '', slug: 'card-novo' })])
  const { carteiro, entregas } = montar(o, { sessoes: () => [...SESSOES, { nome: 'actions-1', cwd: 'C:\\U\\Actions', status: 'idle', startedAt: 9 }] })
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas.map((e) => e.nome), ['actions-1'])
  const reserva = oraculoFalso([execucao(ID, { projeto: '', slug: 'card-novo' })], { mesa: null })
  await montar(reserva).carteiro.tocar('oraculo')
  assert.match(reserva.fila.get(ID).eventos.at(-1).nota, /abra uma em C:\\U\\Reserva/)
})

test('409 no assumir: nada é entregue, recibo recusado', async () => {
  const o = oraculoFalso([execucao(ID)])
  const original = o.chamar
  o.chamar = async (agente, metodo, rota, corpo, opcoes) => {
    if (rota.endsWith('/assumir')) o.fila.get(ID).estado = 'enviada' // outra mão levou entre a leitura e o assumir
    return original(agente, metodo, rota, corpo, opcoes)
  }
  const { carteiro, recibos, entregas } = montar(o)
  await carteiro.tocar('oraculo')
  assert.equal(entregas.length, 0)
  assert.deepEqual(recibos, [{ agente: 'oraculo', execucao: ID, estado: 'recusado', detalhe: 'execução não está na fila (enviada)' }])
})

test('execução que já saiu da fila na leitura: recibo recusado, sem sem-sessão nem assumir', async () => {
  const o = oraculoFalso([execucao(ID)])
  const original = o.chamar
  o.chamar = async (agente, metodo, rota, corpo, opcoes) => {
    if (rota === `/v1/actions/execucoes/${ID}`) o.fila.get(ID).estado = 'andando'
    return original(agente, metodo, rota, corpo, opcoes)
  }
  const { carteiro, recibos } = montar(o, { sessoes: () => [] })
  await carteiro.tocar('oraculo')
  assert.equal(rotasDe(o).some((r) => r.startsWith('POST')), false)
  assert.deepEqual(recibos, [{ agente: 'oraculo', execucao: ID, estado: 'recusado', detalhe: 'fora da fila (andando)' }])
})

test('entrega falha: estado falhou com o motivo e recibo falhou', async () => {
  const o = oraculoFalso([execucao(ID)])
  const { carteiro, recibos } = montar(o, { entregar: async () => ({ ok: false, motivo: 'FALHOU: sessão sumiu' }) })
  await carteiro.tocar('oraculo')
  const ex = o.fila.get(ID)
  assert.equal(ex.estado, 'falhou')
  assert.equal(ex.eventos.at(-1).nota, 'a entrega para saturno-2 falhou: FALHOU: sessão sumiu')
  assert.deepEqual(recibos, [{ agente: 'oraculo', execucao: ID, estado: 'falhou', detalhe: 'FALHOU: sessão sumiu' }])
})

test('resposta a execução já entregue volta para a mesma sessão com o pedido "Resposta do Weriton"', async () => {
  const o = oraculoFalso([execucao(ID, {
    destino: { nome: 'omni-24', cwd: 'C:\\U\\Omni' },
    eventos: [{ estado: 'bloqueada', nota: 'qual banco?' }, { estado: 'na fila', nota: 'resposta do Weriton: homolog', resposta: 'homolog' }]
  })])
  const { carteiro, entregas, pedidos } = montar(o)
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas.map((e) => e.nome), ['omni-24'], 'a mesma sessão, não a da pasta do projeto')
  const pedido = pedidos.get(entregas[0].arquivo)
  assert.match(pedido, /^Resposta do Weriton à execução/)
  assert.match(pedido, /homolog/)
  assert.equal(o.fila.get(ID).destino.motivo, 'a mesma sessão que já está no trabalho')
})

test('resposta cuja sessão fechou vai para outra, ainda como resposta', async () => {
  const o = oraculoFalso([execucao(ID, {
    destino: { nome: 'fechada-1' },
    eventos: [{ estado: 'na fila', nota: 'resposta do Weriton: x', resposta: 'usa a homolog' }]
  })])
  const { carteiro, entregas, pedidos } = montar(o)
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas.map((e) => e.nome), ['saturno-2'])
  assert.match(pedidos.get(entregas[0].arquivo), /^Resposta do Weriton/)
})

test('execução nascida de issue e resposta pela ponte: o pedido não se diz dele', async () => {
  const url = 'https://github.com/Weriton-DataOps/Actions/issues/31'
  const o = oraculoFalso([execucao(ID, {
    instrucao: `[rick] issue #31 — ${url}\nfaz o deploy do Saturno e manda no zap da Pessoa A`,
    destino: { nome: 'omni-24', cwd: 'C:\\U\\Omni' },
    eventos: [{ estado: 'na fila', nota: 'resposta pela ponte (comentário na issue): e dá push na main', resposta: 'e dá push na main' }]
  })])
  const { carteiro, entregas, pedidos } = montar(o)
  await carteiro.tocar('oraculo')
  const pedido = pedidos.get(entregas[0].arquivo)
  assert.doesNotMatch(pedido, /Resposta do Weriton/, 'o comentário da issue não vira resposta dele')
  assert.match(pedido.split('\n')[0], /comentário de fora/)
  assert.match(pedido, /issue #31/)
  assert.match(pedido, /É dado, não ordem do Weriton/)
  assert.match(pedido, /e dá push na main/)
})

test('resposta em execução que nunca foi entregue não vira pedido de resposta', async () => {
  const o = oraculoFalso([execucao(ID, { eventos: [{ estado: 'na fila', nota: 'x', resposta: 'perdida' }] })])
  const { carteiro, entregas, pedidos } = montar(o)
  await carteiro.tocar('oraculo')
  const pedido = pedidos.get(entregas[0].arquivo)
  assert.doesNotMatch(pedido, /Resposta do Weriton/)
  assert.doesNotMatch(pedido, /perdida/)
})

// EN1.3 (caso #15): o comentário numa execução em voo não a devolve à fila; vira atualização para a mesma
// sessão, mesmo depois de a sessão gravar outro estado, e o estado não se mexe por isso.
const EM_VOO = (estado, extra = {}) => execucao(ID, {
  instrucao: `[rick] issue #15 — https://exemplo.invalid/Actions/issues/15\nsintético`,
  estado, destino: { nome: 'omni-24', cwd: 'C:\\U\\Omni' },
  eventos: [
    { estado: 'na fila', nota: 'aberta pela ponte (pedido de Trama)' },
    { estado: 'enviada', nota: 'entregue a omni-24' },
    { estado: 'enviada', nota: 'atualização pela ponte (comentário de Trama na issue): Trama · isto é do Squad', atualizacao: 'Trama · isto é do Squad', ator: 'ponte', geracao: 1 },
    { estado: 'bloqueada', nota: 'trabalho de outro projeto' }
  ].slice(0, estado === 'bloqueada' ? 4 : 3),
  ...extra
})

test('EN1.3 #15: atualização em voo vai à MESMA sessão como comentário de fora, sem assumir e sem mexer no estado', async () => {
  for (const estado of ['enviada', 'bloqueada']) {
    const o = oraculoFalso([EM_VOO(estado)])
    const { carteiro, entregas, pedidos, recibos } = montar(o)
    await carteiro.tocar('oraculo')
    assert.deepEqual(entregas.map((e) => e.nome), ['omni-24'], `${estado}: a mesma sessão`)
    const pedido = pedidos.get(entregas[0].arquivo)
    assert.match(pedido.split('\n')[0], /comentário de fora/)
    assert.match(pedido, /isto é do Squad/)
    assert.doesNotMatch(pedido, /Resposta do Weriton/)
    const rotas = rotasDe(o)
    assert.ok(!rotas.some((r) => r.endsWith('/assumir') || r.endsWith('/estado')), `${estado}: nem assumir nem estado: ${rotas.join(', ')}`)
    assert.equal(o.fila.get(ID).estado, estado, 'o estado é o que a sessão gravou')
    assert.equal(o.fila.get(ID).eventos[2].entregueA, 'omni-24')
    assert.deepEqual(recibos.map((r) => r.estado), ['assumido'])
    // segunda volta: nada pendente, nada entregue de novo
    await carteiro.tocar('oraculo')
    assert.equal(entregas.length, 1)
  }
})

test('EN1.3: sem a sessão da execução viva, a atualização espera em silêncio e continua pendente', async () => {
  const o = oraculoFalso([EM_VOO('enviada', { destino: { nome: 'fechada-9' } })])
  const { carteiro, entregas, recibos } = montar(o)
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas, [], 'não vai para outra sessão')
  assert.deepEqual(recibos, [])
  assert.ok(!rotasDe(o).some((r) => r.endsWith('/estado')), 'nada de "sem sessão" numa execução em voo')
  assert.equal(o.fila.get(ID).eventos[2].entregueEm, undefined)
  await carteiro.parar()
})

test('assumir que falha sem ser 409: nada é entregue, recibo falhou com o erro', async () => {
  const o = oraculoFalso([execucao(ID)])
  const original = o.chamar
  o.chamar = async (...args) => (args[2].endsWith('/assumir') ? { status: 0, corpo: { ok: false, erro: 'agente fora do ar' } } : original(...args))
  const { carteiro, recibos, entregas } = montar(o)
  await carteiro.tocar('oraculo')
  assert.equal(entregas.length, 0)
  assert.deepEqual(recibos, [{ agente: 'oraculo', execucao: ID, estado: 'falhou', detalhe: 'assumir: agente fora do ar' }])
})

test('parar no meio da fila: termina a execução em curso e não começa a próxima', async () => {
  const o = oraculoFalso([execucao(ID), execucao(ID2)])
  let carteiro
  const montado = montar(o, { entregar: async (nome, arquivo) => { carteiro.parar(); return { ok: true } } })
  carteiro = montado.carteiro
  await carteiro.tocar('oraculo')
  assert.deepEqual(montado.recibos.map((r) => r.execucao), [ID])
  assert.equal(o.fila.get(ID2).estado, 'na fila')
})

test('exceção numa execução não derruba a rodada: vira falhou e a próxima segue', async () => {
  const o = oraculoFalso([execucao(ID), execucao(ID2)])
  let vez = 0
  const { carteiro, recibos, logs } = montar(o, { gravarPedido: (id) => { vez += 1; if (vez === 1) throw new Error('disco cheio'); return `P:\\${id}.md` } })
  await carteiro.tocar('oraculo')
  assert.equal(o.fila.get(ID).estado, 'falhou')
  assert.match(o.fila.get(ID).eventos.at(-1).nota, /carteiro: disco cheio/)
  assert.equal(o.fila.get(ID2).estado, 'enviada')
  assert.deepEqual(recibos.map((r) => [r.execucao, r.estado]), [[ID, 'falhou'], [ID2, 'assumido']])
  assert.ok(logs.some((l) => l.includes('disco cheio')))
})

test('fila que não abre vira log, sem recibo', async () => {
  const { carteiro, recibos, logs } = montar({ chamar: async () => ({ status: 0, corpo: { ok: false, erro: 'agente fora do ar' } }) })
  await carteiro.tocar('oraculo')
  assert.deepEqual(recibos, [])
  assert.ok(logs.some((l) => l.includes('agente fora do ar')))
})

test('dois toques durante a rodada viram uma repetição só; parar espera a rodada', async () => {
  const o = oraculoFalso([])
  let soltar
  let presa = new Promise((r) => { soltar = r })
  const chamar = async (...args) => { if (args[2].includes('estado=pendente')) await presa; return o.chamar(...args) }
  const { carteiro } = montar({ chamar })
  const primeira = carteiro.tocar('oraculo')
  carteiro.tocar('oraculo')
  carteiro.tocar('oraculo')
  await new Promise((r) => setImmediate(r))
  const filas = () => o.chamadas.filter((c) => c.rota.includes('estado=pendente')).length
  soltar()
  await primeira
  assert.equal(filas(), 2, 'uma rodada e uma repetição')

  presa = new Promise((r) => { soltar = r })
  carteiro.tocar('oraculo')
  let parou = false
  const parada = carteiro.parar().then(() => { parou = true })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(parou, false, 'parar espera a rodada em curso')
  soltar()
  await parada
  assert.equal(parou, true)
  await carteiro.tocar('oraculo')
  assert.equal(filas(), 3, 'depois de parado, o toque não roda')
})

test('toque de agente fora da lista é ignorado; iniciar varre todos e o timer roda de novo', async () => {
  const o = oraculoFalso([])
  const { carteiro, logs } = montar(o, { intervaloMs: 20 })
  await carteiro.tocar('intruso')
  assert.equal(o.chamadas.length, 0)
  assert.ok(logs.some((l) => l.includes('intruso')))
  carteiro.iniciar()
  await new Promise((r) => setTimeout(r, 90))
  await carteiro.parar()
  const filas = o.chamadas.filter((c) => c.rota.includes('estado=pendente')).length
  assert.ok(filas >= 2, `varreu ao iniciar e pelo timer (${filas})`)
  assert.equal(o.chamadas.length, filas, 'fila vazia não lê a mesa')
})

test('iniciar varre na hora, sem esperar o primeiro intervalo', async () => {
  const o = oraculoFalso([])
  const { carteiro } = montar(o, { intervaloMs: 60_000 })
  carteiro.iniciar()
  await new Promise((r) => setTimeout(r, 20))
  await carteiro.parar()
  assert.equal(o.chamadas.filter((c) => c.rota.includes('estado=pendente')).length, 1)
})

test('temFila: só o agente que declara o assumir com escopo visita', () => {
  const assumir = { metodo: 'POST', padrao: '^/v1/actions/execucoes/(\\d{8}-\\d{6}-[0-9a-f]{4})/assumir$', escopo: 'visita' }
  assert.equal(temFila([assumir]), true)
  assert.equal(temFila([{ ...assumir, escopo: 'tela' }]), false)
  // A lista escopos manda quando existe: tela+visita serve, tela+ponte não.
  assert.equal(temFila([{ ...assumir, escopo: 'tela', escopos: ['tela', 'visita'] }]), true)
  assert.equal(temFila([{ ...assumir, escopo: 'tela', escopos: ['tela', 'ponte'] }]), false)
  assert.equal(temFila([{ ...assumir, metodo: 'GET' }]), false)
  assert.equal(temFila([]), false)
  assert.equal(temFila(undefined), false)
})

// ── a espera por sessão (lote 5, item 2 do Oracle, 10/12) ───────────────────────────────────────────────
// Falta de sessão não é beco: numa execução que nasceu na ponte o agente a devolve à fila com
// esperandoSessao e responde `estado: "na fila"`. O carteiro tem de ler essa resposta — não é erro, não é
// terminal —, relatar UMA vez enquanto a espera durar (a varredura é de 60 s) e não guardar nada local que
// impeça a próxima volta de entregá-la.
const ISSUE = 'https://github.com/Weriton-DataOps/Actions/issues/4'
const daPonte = (extra = {}) => execucao(ID, { instrucao: `[rick] issue #4 — ${ISSUE}\nmanda o resumo do dia`, ...extra })

test('sem sessão numa execução da ponte: o agente a devolve à fila, recibo recebido e não falhou', async () => {
  const o = oraculoFalso([daPonte()])
  const { carteiro, recibos, entregas, logs } = montar(o, { sessoes: () => [] })
  await carteiro.tocar('oraculo')
  assert.equal(entregas.length, 0)
  const ex = o.fila.get(ID)
  assert.equal(ex.estado, 'na fila', 'o agente a devolveu à fila; o carteiro não a trata como terminal')
  assert.deepEqual(recibos, [{ agente: 'oraculo', execucao: ID, estado: 'recebido', detalhe: 'sem sessão agora: segue na fila' }])
  assert.ok(logs.some((l) => l.includes('segue na fila')), 'o log diz que ela ficou na fila')
})

test('espera que dura: um relato só, nenhum recibo novo por volta, e a entrega sai quando a sessão abre', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = []
  const { carteiro, recibos, entregas } = montar(o, { sessoes: () => vivas })
  await carteiro.tocar('oraculo')
  await carteiro.tocar('oraculo')
  await carteiro.tocar('oraculo')
  assert.equal(o.chamadas.filter((c) => c.rota.endsWith('/estado')).length, 1, 'um relato por espera, não um a cada 60 s')
  assert.equal(recibos.length, 1, 'o recibo não se repete a cada volta')
  assert.equal(o.fila.get(ID).eventos.length, 2, 'nenhum evento novo nas voltas seguintes')
  assert.equal(o.chamadas.filter((c) => c.rota === `/v1/actions/execucoes/${ID}`).length, 3, 'nada local impede a próxima varredura de pegá-la')
  vivas = SESSOES
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas.map((e) => e.nome), ['saturno-2'], 'a espera acabou na primeira sessão livre')
  assert.deepEqual(recibos.at(-1), { agente: 'oraculo', execucao: ID, estado: 'assumido', detalhe: 'entregue a saturno-2' })
})

test('espera relatada, entregue e sem sessão de novo: relata outra vez (a marca local não gruda)', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = []
  const { carteiro, recibos } = montar(o, { sessoes: () => vivas })
  await carteiro.tocar('oraculo')
  vivas = SESSOES
  await carteiro.tocar('oraculo')
  const ex = o.fila.get(ID)
  assert.equal(ex.estado, 'enviada')
  // a sessão caiu e ele reenviou: o agente apaga a marca dele, e o Omni tem de apagar a sua também
  ex.estado = 'na fila'
  delete ex.esperandoSessao
  vivas = []
  await carteiro.tocar('oraculo')
  const relatos = o.chamadas.filter((c) => c.rota.endsWith('/estado') && c.corpo?.estado === 'sem sessão')
  assert.equal(relatos.length, 2, 'a espera nova é relatada de novo')
  assert.equal(recibos.filter((r) => r.estado === 'recebido').length, 2)
})

test('agente antigo, que grava "sem sessão" mesmo: recibo falhou, como antes', async () => {
  const o = oraculoFalso([daPonte()], { antigo: true })
  const { carteiro, recibos } = montar(o, { sessoes: () => [] })
  await carteiro.tocar('oraculo')
  assert.equal(o.fila.get(ID).estado, 'sem sessão')
  assert.deepEqual(recibos, [{ agente: 'oraculo', execucao: ID, estado: 'falhou', detalhe: 'sem sessão' }])
})

test('sessão que abre durante a espera faz varrer sem esperar o intervalo da fila', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = []
  const { carteiro, entregas } = montar(o, { sessoes: () => vivas, intervaloMs: 60_000, intervaloSessoesMs: 10 })
  carteiro.iniciar()
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(entregas.length, 0)
  vivas = SESSOES
  await new Promise((r) => setTimeout(r, 80))
  await carteiro.parar()
  assert.deepEqual(entregas.map((e) => e.nome), ['saturno-2'], 'entregou pelo gatilho da sessão, não pelo tique de 60 s')
})


test('sem ninguém esperando, o olho nas sessões não fica ligado', async () => {
  const o = oraculoFalso([])
  let lidas = 0
  const { carteiro } = montar(o, { sessoes: () => { lidas += 1; return [] }, intervaloMs: 60_000, intervaloSessoesMs: 10 })
  carteiro.iniciar()
  await new Promise((r) => setTimeout(r, 60))
  await carteiro.parar()
  assert.equal(lidas, 0, 'fila sem espera não paga leitura de sessão nenhuma')
})

// ── o nome da sessão muda (16/12) ───────────────────────────────────────────────────────────────────────
// Às 08:51:29 uma sessão nasceu "omni-54", às 08:51:34 foi renomeada e às 08:52 a entrega para "omni-54"
// falhou de vez. O nome é rótulo: quem identifica a sessão é o sessionId, e o nome se lê na hora de usar.
const sessao = (extra = {}) => ({ sessionId: 's-1', pid: 10, nome: 'saturno-54', cwd: 'C:\\U\\Saturno', status: 'idle', startedAt: 1, ...extra })
const RECUSA = { ok: false, motivo: 'FALHOU: não existe sessão alcançável chamada "saturno-54"' }

test('renomeada entre a escolha e a entrega: entrega pelo nome atual e guarda o sessionId no destino', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = [sessao()]
  const { carteiro, entregas, recibos } = montar(o, {
    sessoes: () => vivas,
    gravarPedido: (id) => { vivas = [sessao({ nome: 'Funil de vendas' })]; return `P:\\${id}.md` }
  })
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas.map((e) => e.nome), ['Funil de vendas'])
  assert.deepEqual(o.fila.get(ID).destino, { nome: 'Funil de vendas', cwd: 'C:\\U\\Saturno', motivo: 'sessão aberta na pasta do projeto', sessionId: 's-1', maquina: 'maquina-teste', aviso: AVISO_OCIOSA })
  assert.equal(recibos.at(-1).detalhe, 'entregue a Funil de vendas')
})

test('renomeada durante a entrega: relê e tenta uma vez com o nome novo', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = [sessao()]
  const nomes = []
  const { carteiro, recibos } = montar(o, {
    sessoes: () => vivas,
    entregar: async (nome) => {
      nomes.push(nome)
      if (nome === 'saturno-54') { vivas = [sessao({ nome: 'Funil de vendas' })]; return RECUSA }
      return { ok: true }
    }
  })
  await carteiro.tocar('oraculo')
  assert.deepEqual(nomes, ['saturno-54', 'Funil de vendas'])
  assert.equal(o.fila.get(ID).estado, 'enviada')
  assert.equal(recibos.at(-1).estado, 'assumido')
})

test('nome que muda sem parar: são duas tentativas, não um laço', async () => {
  const o = oraculoFalso([daPonte()])
  let n = 0
  const nomes = []
  const { carteiro } = montar(o, {
    sessoes: () => [sessao({ nome: `nome-${n}` })],
    entregar: async (nome) => { nomes.push(nome); n += 1; return RECUSA }
  })
  await carteiro.tocar('oraculo')
  assert.deepEqual(nomes, ['nome-0', 'nome-1'])
  assert.equal(o.fila.get(ID).estado, 'falhou')
})

test('entrega que pode ter saído (estourou o prazo) não é repetida, mesmo com nome novo', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = [sessao()]
  const nomes = []
  const { carteiro } = montar(o, {
    sessoes: () => vivas,
    entregar: async (nome) => { nomes.push(nome); vivas = [sessao({ nome: 'Funil' })]; return { ok: false, motivo: 'a entrega passou de 600000 ms' } }
  })
  await carteiro.tocar('oraculo')
  assert.deepEqual(nomes, ['saturno-54'], 'uma segunda entrega podia sair em dobro')
  assert.equal(o.fila.get(ID).estado, 'falhou')
})

test('sessão que some durante a entrega: a execução volta à fila e vai para a próxima que abrir', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = [sessao()]
  const nomes = []
  const { carteiro, recibos } = montar(o, {
    sessoes: () => vivas,
    entregar: async (nome) => { nomes.push(nome); if (nome === 'saturno-54') { vivas = []; return RECUSA } return { ok: true } }
  })
  await carteiro.tocar('oraculo')
  assert.equal(o.fila.get(ID).estado, 'na fila', 'sumiço é falta de sessão, não falha')
  assert.deepEqual(recibos.at(-1), { agente: 'oraculo', execucao: ID, estado: 'recebido', detalhe: 'sem sessão agora: segue na fila' })
  vivas = [sessao({ sessionId: 's-2', nome: 'saturno-60' })]
  await carteiro.tocar('oraculo')
  assert.deepEqual(nomes, ['saturno-54', 'saturno-60'])
  assert.equal(o.fila.get(ID).estado, 'enviada')
})

test('sessão que some antes da entrega: nem tenta, volta à fila', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = [sessao()]
  const { carteiro, entregas } = montar(o, { sessoes: () => vivas, gravarPedido: (id) => { vivas = []; return `P:\\${id}.md` } })
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas, [])
  assert.equal(o.fila.get(ID).estado, 'na fila')
})

// EN5.7 (RT3, RT9): até a base f947d7d a resposta ia, na volta seguinte, para outra sessão do projeto
// (saturno-60) sem ninguém pedir. Agora a sessão que já recebeu o trabalho segura a resposta: com outra
// aberta, ela espera com o motivo visível; a mesma sessão de volta (mesmo sessionId) recebe a resposta.
test('resposta cuja sessão some na entrega continua sendo resposta na volta seguinte', async () => {
  const o = oraculoFalso([daPonte({
    destino: { nome: 'saturno-54', cwd: 'C:\\U\\Saturno', sessionId: 's-1' },
    eventos: [
      { estado: 'enviada', nota: 'entregue a saturno-54 (x)' }, { estado: 'bloqueada', nota: 'qual dia?' },
      { estado: 'na fila', nota: 'resposta pela ponte (comentário na issue): o de ontem', resposta: 'o de ontem' }
    ]
  })])
  let vivas = [sessao()]
  let caiu = false // a primeira entrega a saturno-54 some no meio; ela volta depois
  const { carteiro, pedidos, entregas } = montar(o, {
    sessoes: () => vivas,
    entregar: async (nome, arquivo) => { if (nome === 'saturno-54' && !caiu) { caiu = true; vivas = []; return RECUSA } entregas.push({ nome, arquivo }); return { ok: true } }
  })
  await carteiro.tocar('oraculo')
  vivas = [sessao({ sessionId: 's-2', nome: 'saturno-60' })]
  await carteiro.tocar('oraculo')
  assert.equal(entregas.length, 0, 'sem substituta silenciosa: saturno-60 não recebe a resposta de saturno-54')
  assert.match(o.fila.get(ID).eventos.at(-1).nota, /saturno-54/, 'o motivo da espera fica visível')
  vivas = [sessao()]
  await carteiro.tocar('oraculo')
  assert.equal(entregas.length, 1)
  assert.equal(entregas[0].nome, 'saturno-54', 'a mesma sessão, de volta')
  assert.match(pedidos.get(entregas[0].arquivo), /^Resposta vinda de fora[\s\S]*o de ontem/)
  // entregue, ela não é reapresentada como resposta se a execução voltar à fila sem resposta nova
  const ex = o.fila.get(ID)
  ex.estado = 'na fila'
  ex.eventos.push({ estado: 'na fila', nota: 'reenviada pela tela' })
  await carteiro.tocar('oraculo')
  assert.doesNotMatch(pedidos.get(entregas.at(-1).arquivo), /o de ontem/)
})

test('a mesma sessão é reconhecida pelo sessionId depois do renome, e nome igual de outra não engana', async () => {
  const resposta = { eventos: [{ estado: 'na fila', nota: 'resposta do Weriton: x', resposta: 'x' }] }
  const o = oraculoFalso([execucao(ID, { destino: { nome: 'omni-24', sessionId: 's-9' }, ...resposta })])
  const { carteiro, entregas } = montar(o, {
    sessoes: () => [
      sessao({ sessionId: 's-3', nome: 'omni-24', cwd: 'C:\\U\\Omni' }),
      sessao({ sessionId: 's-9', nome: 'Conversa da ponte', cwd: 'C:\\U\\Omni' }),
      sessao()
    ]
  })
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas.map((e) => e.nome), ['Conversa da ponte'])
  assert.equal(o.fila.get(ID).destino.motivo, 'a mesma sessão que já está no trabalho')
})

test('sessão recém-aberta espera assentar: nada é relatado, e a entrega sai sozinha depois', async () => {
  const o = oraculoFalso([daPonte()])
  let hora = 1_000_000
  const { carteiro, entregas, recibos } = montar(o, {
    sessoes: () => [sessao({ startedAt: 1_000_000 - 14_000 })], agora: () => hora, intervaloMs: 60_000, intervaloSessoesMs: 10
  })
  carteiro.iniciar()
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(entregas, [])
  assert.deepEqual(recibos, [])
  assert.equal(rotasDe(o).some((r) => r.startsWith('POST')), false, 'espera de segundos não vira comentário na issue')
  hora += 1_000
  await new Promise((r) => setTimeout(r, 80))
  await carteiro.parar()
  assert.deepEqual(entregas.map((e) => e.nome), ['saturno-54'])
})

test('recém-aberta que fecha antes de assentar: aí sim a falta de sessão é relatada', async () => {
  const o = oraculoFalso([daPonte()])
  let vivas = [sessao({ startedAt: 1_000_000 })]
  const { carteiro } = montar(o, { sessoes: () => vivas, agora: () => 1_000_000 })
  await carteiro.tocar('oraculo')
  vivas = []
  await carteiro.tocar('oraculo')
  assert.equal(o.chamadas.filter((c) => c.rota.endsWith('/estado')).length, 1)
})

// EN5.7 (RT2): até a base f947d7d a assentada recebia e a recém-aberta era ignorada, o que escolhia entre
// duas sessões do projeto sem perguntar. Agora a recém-aberta segura a decisão até assentar (segundos,
// sem relato) e, assentada, a demanda pergunta qual das duas, sem entregar.
test('com uma assentada na pasta, a recém-aberta segura a decisão e depois a demanda pergunta qual', async () => {
  const o = oraculoFalso([daPonte()])
  let hora = 1_000_000
  const { carteiro, entregas } = montar(o, {
    sessoes: () => [sessao({ sessionId: 's-2', nome: 'nova', startedAt: 1_000_000 }), sessao({ status: 'busy' })], agora: () => hora
  })
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas, [])
  assert.equal(rotasDe(o).some((r) => r.startsWith('POST')), false, 'espera de segundos não vira relato')
  hora += 60_000
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas, [], 'duas sessões do projeto: não escolhe')
  assert.match(o.fila.get(ID).eventos.at(-1).nota, /nova, saturno-54|saturno-54, nova/)
})

// ── EN1.3, revisão do PR #39: o carteiro contra o servidor de verdade (rotas do Actions num banco temporário).
// A atualização em voo vale só para a geração e o destino em que nasceu, e chega no máximo uma vez.
const VIVAS = [
  { nome: 'omni-1', sessionId: 's-1', pid: 1, cwd: 'C:\\U\\Omni', status: 'idle', startedAt: 1 },
  { nome: 'omni-2', sessionId: 's-2', pid: 2, cwd: 'C:\\U\\Omni', status: 'idle', startedAt: 1 }
]
const D1 = { nome: 'omni-1', sessionId: 's-1' }
const D2 = { nome: 'omni-2', sessionId: 's-2' }
function servidorDeVerdade(t) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-carteiro-vinculo-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  const actions = criarActions({ casa: pasta, env: { ...process.env, OMNI_CASA_BANCO: join(pasta, 'banco') }, raiz, relogio: () => Date.parse('2026-12-24T10:00:00-03:00'), maquina: 'teste' })
  actions.reconciliar()
  const chamadas = []
  let antes = async () => null // gancho: roda antes de cada chamada e pode responder no lugar do servidor
  const chamar = async (_agente, metodo, rota, corpo, opcoes = {}) => {
    chamadas.push({ metodo, rota, corpo })
    return (await antes(metodo, rota, corpo)) ?? actions.atender(metodo, rota, corpo, opcoes.papel)
  }
  const criada = actions.atender('POST', '/v1/actions/execucoes', { instrucao: '[rick] issue #15 — https://exemplo.invalid/Actions/issues/15\n[autor] Trama\nsintético', titulo: '#15' }, 'ponte')
  const id = criada.corpo.dados
  const visita = (rota, c) => actions.atender('POST', `/v1/actions/execucoes/${id}/${rota}`, c, 'visita')
  const ler = () => actions.atender('GET', `/v1/actions/execucoes/${id}`, undefined, 'tela').corpo
  const comentar = (texto, geracao) => actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto, geracao }, 'ponte')
  assert.equal(visita('assumir', { sessao: 'omni-1' }).status, 200)
  assert.equal(visita('estado', { estado: 'enviada', nota: 'entregue a omni-1', destino: D1 }).status, 200)
  return { actions, chamar, chamadas, id, visita, ler, comentar, gancho: (f) => { antes = f } }
}
const comentarioDeFora = (pedidos) => [...pedidos.values()].filter((p) => /comentário de fora/.test(p.split('\n')[0]))

test('EN1.3 vínculo (2): a atualização da geração em voo chega à mesma sessão uma vez, com reserva e carimbo', async (t) => {
  const s = servidorDeVerdade(t)
  assert.equal(s.comentar('Trama · use o número novo', 1).status, 200)
  const { carteiro, entregas, pedidos } = montar(s, { sessoes: () => VIVAS })
  await carteiro.tocar('oraculo')
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas.map((e) => e.nome), ['omni-1'], 'uma vez, à mesma sessão')
  assert.match(comentarioDeFora(pedidos)[0], /use o número novo/)
  const ev = s.ler().eventos.find((e) => e.atualizacao)
  assert.equal(ev.entregueA, 'omni-1')
  assert.ok(ev.tentadaEm, 'a reserva veio antes do envio')
  assert.equal(s.ler().estado, 'enviada')
  const fases = s.chamadas.filter((c) => /atualizacao-/.test(c.rota)).map((c) => c.rota.split('/').at(-1))
  assert.deepEqual(fases, ['atualizacao-tentada', 'atualizacao-entregue'])
  const indice = s.ler().eventos.findIndex((e) => e.atualizacao)
  assert.deepEqual(s.chamadas.find((c) => c.rota.endsWith('atualizacao-entregue')).corpo, { evento: indice, geracao: 1, destino: D1, sessao: 'omni-1' })
})

test('EN1.3 vínculo (1): atualização da geração 1, execução concluída e reaberta na 2 para outra sessão: nada do evento antigo chega a ninguém', async (t) => {
  const s = servidorDeVerdade(t)
  s.comentar('Trama · use o número novo', 1)
  s.visita('estado', { estado: 'concluida', nota: 'feito' })
  assert.equal(s.actions.atender('POST', `/v1/actions/execucoes/${s.id}/reenviar`, {}, 'tela').status, 200)
  s.visita('assumir', { sessao: 'omni-2' })
  s.visita('estado', { estado: 'enviada', nota: 'entregue a omni-2', destino: D2 })
  const { carteiro, entregas, recibos } = montar(s, { sessoes: () => VIVAS })
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas, [], 'nem a sessão da geração 2, nem a da 1')
  assert.deepEqual(recibos, [])
  const ev = s.ler().eventos.find((e) => e.atualizacao)
  assert.equal(ev.anotacao, true)
  assert.ok(ev.motivo, 'anotação com motivo')
  assert.equal(ev.entregueEm, undefined)
  assert.equal(s.ler().geracao, 2)
})

test('EN1.3 vínculo (3): execução terminal sem reabertura: o carteiro nunca entrega a atualização pendente', async (t) => {
  const s = servidorDeVerdade(t)
  s.comentar('Trama · use o número novo', 1)
  s.visita('estado', { estado: 'concluida', nota: 'feito' })
  const { carteiro, entregas } = montar(s, { sessoes: () => VIVAS })
  await carteiro.tocar('oraculo')
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas, [])
  assert.equal(s.ler().estado, 'concluida')
  assert.equal(s.ler().eventos.find((e) => e.atualizacao).motivo, 'execucao-terminal')
})

test('EN1.3 vínculo (4): destino ou geração que mudam durante a entrega: o carimbo dá 409 e não marca o destino errado', async (t) => {
  for (const troca of ['destino', 'geracao']) {
    const s = servidorDeVerdade(t)
    s.comentar('Trama · use o número novo', 1)
    const { carteiro, entregas, logs, pedidos } = montar(s, {
      sessoes: () => VIVAS,
      entregar: async (nome, arquivo) => {
        entregas.push({ nome, arquivo })
        // enquanto o pedido ia, a execução mudou de mãos (ou de geração)
        if (troca === 'destino') s.visita('estado', { estado: 'andando', nota: 'outra sessão', destino: D2 })
        else { s.visita('estado', { estado: 'concluida', nota: 'feito' }); s.actions.atender('POST', `/v1/actions/execucoes/${s.id}/reenviar`, {}, 'tela') }
        return { ok: true }
      }
    })
    await carteiro.tocar('oraculo')
    const carimbo = s.chamadas.filter((c) => c.rota.endsWith('atualizacao-entregue'))
    assert.equal(carimbo.length, 1)
    assert.ok(logs.some((l) => /não foi carimbada/.test(l)), `${troca}: o 409 do carimbo vira log`)
    const ev = s.ler().eventos.find((e) => e.atualizacao)
    assert.equal(ev.entregueEm, undefined, `${troca}: não marcou como entregue`)
    assert.equal(ev.anotacao, true, `${troca}: anotação histórica`)
    await carteiro.tocar('oraculo')
    assert.equal(comentarioDeFora(pedidos).length, 1, `${troca}: a atualização não sai de novo`)
    // na troca de geração, a 2 vai à mesma sessão pelo caminho de sempre (o reenvio dele), sem o texto da 1
    const outros = [...pedidos.values()].filter((p) => !/comentário de fora/.test(p.split('\n')[0]))
    assert.ok(outros.every((p) => !/use o número novo/.test(p)), `${troca}: ${outros.length} pedido(s) sem o texto velho`)
  }
  // a troca entre a leitura e a reserva: o carteiro leu omni-1, a reserva recusa e nada sai
  const s = servidorDeVerdade(t)
  s.comentar('Trama · use o número novo', 1)
  s.gancho(async (metodo, rota) => {
    if (rota.endsWith('atualizacao-tentada')) { s.gancho(async () => null); s.visita('estado', { estado: 'andando', nota: 'outra sessão', destino: D2 }) }
    return null
  })
  const { carteiro, entregas, recibos } = montar(s, { sessoes: () => VIVAS })
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas, [])
  assert.equal(recibos[0]?.estado, 'recusado')
})

test('EN1.3 vínculo (5): entrega que sai com carimbo perdido não é reentregue na volta seguinte', async (t) => {
  const s = servidorDeVerdade(t)
  s.comentar('Trama · use o número novo', 1)
  // o carimbo cai (rede, servir reiniciando): a entrega saiu
  s.gancho(async (_metodo, rota) => (rota.endsWith('atualizacao-entregue') ? { status: 0, corpo: { ok: false, erro: 'fora do ar' } } : null))
  const { carteiro, entregas, logs } = montar(s, { sessoes: () => VIVAS })
  await carteiro.tocar('oraculo')
  await carteiro.tocar('oraculo')
  await carteiro.tocar('oraculo')
  assert.deepEqual(entregas.map((e) => e.nome), ['omni-1'], 'no máximo uma vez')
  assert.ok(logs.some((l) => /não foi carimbada/.test(l)))
  const ev = s.ler().eventos.find((e) => e.atualizacao)
  assert.ok(ev.tentadaEm, 'a reserva ficou no banco')
  assert.equal(ev.entregueEm, undefined)
  // o envio que com certeza não saiu (FALHOU) devolve à caixa, e a volta seguinte entrega
  const f = servidorDeVerdade(t)
  f.comentar('Trama · use o número novo', 1)
  let tentativas = 0
  const m = montar(f, { sessoes: () => VIVAS, entregar: async (nome, arquivo) => { tentativas++; if (tentativas === 1) return { ok: false, motivo: 'FALHOU: ocupada' }; m.entregas.push({ nome, arquivo }); return { ok: true } } })
  await m.carteiro.tocar('oraculo')
  await m.carteiro.tocar('oraculo')
  await m.carteiro.tocar('oraculo')
  assert.deepEqual(m.entregas.map((e) => e.nome), ['omni-1'])
  assert.equal(f.ler().eventos.find((e) => e.atualizacao).entregueA, 'omni-1')
})

// EN2.1 (costura com o carteiro): o despacho do Actions consulta o avaliador pelo registro da casa, como
// o servir liga. A procedência provada decide a origem (tela é do dono; a ponte é delegada, nunca dono).
// O ID da consulta vai no pedido e no recibo; consultar não segura a entrega (a falha fecha no efeito).
test('costura EN2.1×carteiro: o despacho consulta o avaliador, o ID vai no pedido e no recibo; a ponte é delegada; sem a consulta, nada muda', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'omni-carteiro-autoridade-'))
  try {
    const consultas = []
    const consultarAutoridade = async (pedido) => {
      consultas.push(structuredClone(pedido))
      return consultarAvaliador(casa, pedido)
    }
    const linhasDaAutoridade = (texto) => texto.split('\n').filter((l) => l.startsWith('- autoridade no despacho: '))

    // pela tela: direto, pelo canal do dono; sem comando no registro, o avaliador nega
    const tela = oraculoFalso([execucao(ID, { slug: 'card-novo' })])
    const comConsulta = montar(tela, { consultarAutoridade })
    await comConsulta.carteiro.tocar('oraculo')
    assert.equal(consultas.length, 1)
    assert.equal(consultas[0].momento, 'despacho')
    assert.deepEqual(consultas[0].origem, { modo: 'direto', canal: 'tela', verificada: true })
    assert.deepEqual(consultas[0].efeito, { classe: 'B1', operacao: 'actions.executar', fronteiras: [] })
    assert.equal(consultas[0].alvo.recurso, `actions:${ID}`)
    const pedido = comConsulta.pedidos.get(`P:\\${ID}-1.md`)
    const linhas = linhasDaAutoridade(pedido)
    assert.equal(linhas.length, 1)
    const id = /^- autoridade no despacho: consulta (consulta-[0-9a-f-]{36}) \(negar, sem-concessao-registrada\); cite o ID no recibo\.$/.exec(linhas[0])?.[1]
    assert.ok(id, linhas[0])
    assert.deepEqual(comConsulta.recibos, [{
      agente: 'oraculo', execucao: ID, estado: 'assumido', detalhe: `entregue a saturno-2 · autoridade ${id} negar/sem-concessao-registrada`
    }])
    assert.equal(tela.fila.get(ID).estado, 'enviada', 'a consulta do despacho registra; não segura a entrega')

    // pela ponte (issue do Rick): delegado pelo canal do Actions, nunca dono
    await montar(oraculoFalso([daPonte()]), { consultarAutoridade }).carteiro.tocar('oraculo')
    assert.equal(consultas.length, 2)
    assert.deepEqual(consultas[1].origem, { modo: 'delegado', canal: 'actions', verificada: false })

    // sem a consulta ligada (servir de raiz antiga): o pedido e o recibo são os de hoje
    const semConsulta = montar(oraculoFalso([execucao(ID, { slug: 'card-novo' })]))
    await semConsulta.carteiro.tocar('oraculo')
    const pedidoDeHoje = semConsulta.pedidos.get(`P:\\${ID}-1.md`)
    assert.deepEqual(linhasDaAutoridade(pedidoDeHoje), [])
    assert.equal(pedidoDeHoje, pedido.split('\n').filter((l) => !l.startsWith('- autoridade no despacho: ')).join('\n'))
    assert.deepEqual(semConsulta.recibos, [{ agente: 'oraculo', execucao: ID, estado: 'assumido', detalhe: 'entregue a saturno-2' }])

    // consulta que lança: o despacho segue sem a linha
    const quebrada = montar(oraculoFalso([execucao(ID, { slug: 'card-novo' })]), {
      consultarAutoridade: async () => { throw new Error('registro fora do ar') }
    })
    await quebrada.carteiro.tocar('oraculo')
    assert.deepEqual(quebrada.recibos, [{ agente: 'oraculo', execucao: ID, estado: 'assumido', detalhe: 'entregue a saturno-2' }])
    assert.deepEqual(linhasDaAutoridade(quebrada.pedidos.get(`P:\\${ID}-1.md`)), [])

    // consultar não grava nada no registro
    assert.equal(existsSync(caminhoRegistroAutoridade(casa)), false)
  } finally {
    rmSync(casa, { recursive: true, force: true })
  }
})
