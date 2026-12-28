// AU-03 · Negativas e revogações nos modos atuais, sem ligar nada (a política do efeito segue `registro`).
//
// A opção a/c (documentada em p1-volta-au03-rl20.md): a consulta do Actions e da delegação leva a geração
// da MISSÃO no lugar da do despacho, e o dono registra um comando por missão, ou por geração em (c). É a
// única opção que já está na norma (comando direto delimitado à missão) e no código (julgarComando). A
// regressão que resta é o teste #43 (actions-recibo-geracao), que fixa `tipo: 'despacho'` na consulta.
//
// O risco de abrir a/c é o comando do dono passar a dar `permitir`. Aqui fica provado, pelo avaliador e
// pelo carteiro de verdade (a forma da consulta da opção é trocada só na fixture), que:
//  1. comando revogado não é contornado: com a missão na consulta, revogado ele nega (concessao-revogada) em
//     todo momento, em toda política e nos modos direto e delegado; a concessão de rotina vigente para o
//     mesmo alvo não o reabre (ela só vale para a origem rotina); nos pontos que barram (política `sempre`,
//     executarEfeitoComAutoridade, consumo de uso único) nada sai; a revogação entre o despacho e o efeito é
//     vista no efeito;
//  2. negativa do avaliador não vira efeito nos quatro modos (direto, delegado, rotina, indeterminada) nem
//     na geração seguinte sem gesto novo (c);
//  3. o que os modos `registro` (padrão) e `risco` fazem hoje com a mesma negativa no Actions (B1): gravam o
//     `negar` no pedido e entregam. É o AU-03 de hoje, inalterado; nenhum modo transforma `negar` em
//     `permitir`.
// Casa temporária, fila falsa, sessão falsa e entrega espiã: nada sai para sessão nenhuma.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { concessaoDeTeste, EVIDENCIA_DE_TESTE, gravarConcessoes, JANELA_LARGA } from './autoridade-fixture.mjs'

const autoridade = await import('../runtime/autoridade-efeito.mjs')
const { criarCarteiro } = await import('../runtime/casa/carteiro.mjs')

const OPERACAO_ACTIONS = 'actions.executar'
const EFEITO_B1 = Object.freeze({ classe: 'B1', operacao: OPERACAO_ACTIONS, fronteiras: [] })
const SESSOES = Object.freeze([{ nome: 'alfa-1', cwd: 'C:\\U\\Alfa', status: 'idle', startedAt: 1 }])
const MESA = Object.freeze({ raiz: 'C:\\U\\Actions', projetos: [{ nome: 'Alfa', pasta: 'C:\\U\\Alfa', fase: 'teste', dor: 'nenhuma', itens: [] }] })
const POLITICAS = Object.freeze(['registro', 'risco', 'sempre'])

async function novaCasa(t) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-au03-neg-'))
  t.after(() => rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  return casa
}

// Fila do Actions com uma execução mandada pela tela (origem direta do dono).
function filaFalsa(id) {
  const fila = new Map([[id, {
    id, slug: '', projeto: 'alfa', titulo: 'Alfa', instrucao: 'troca o rótulo do botão', estado: 'na fila', destino: null,
    eventos: [{ em: 1, estado: 'na fila', nota: 'mandada pela tela do Actions' }]
  }]])
  const naoAchou = { status: 404, corpo: { ok: false, erro: 'não encontrado' } }
  const chamar = async (agente, metodo, rota, corpo) => {
    let m
    if (metodo === 'GET' && rota === '/v1/actions/execucoes?estado=pendente') {
      return { status: 200, corpo: { execucoes: [...fila.values()].filter((e) => e.estado === 'na fila').map((e) => structuredClone(e)) } }
    }
    if (metodo === 'GET' && rota === '/v1/actions/mesa') return { status: 200, corpo: structuredClone(MESA) }
    if (metodo === 'GET' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)$/.exec(rota))) return fila.has(m[1]) ? { status: 200, corpo: structuredClone(fila.get(m[1])) } : naoAchou
    if (metodo === 'POST' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)\/assumir$/.exec(rota))) {
      const e = fila.get(m[1])
      if (!e || e.estado !== 'na fila') return { status: 409, corpo: { ok: false, erro: 'fora da fila' } }
      Object.assign(e, { estado: 'enviada', destino: { nome: corpo.sessao } })
      e.eventos.push({ estado: 'enviada', nota: `assumida por ${corpo.sessao}` })
      return { status: 200, corpo: { ok: true, dados: { id: e.id, estado: e.estado, destino: e.destino } } }
    }
    if (metodo === 'POST' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)\/estado$/.exec(rota))) {
      const e = fila.get(m[1])
      e.estado = corpo.estado
      if (corpo.destino !== undefined) e.destino = corpo.destino
      e.eventos.push({ estado: corpo.estado, nota: corpo.nota })
      return { status: 200, corpo: { ok: true, dados: { id: e.id, estado: e.estado } } }
    }
    return naoAchou
  }
  return { fila, chamar }
}

// Opção (a): a consulta leva a geração da missão (a própria execução, por geração) no lugar da do despacho.
const levarMissao = (pedido) => ({ ...pedido, geracao: { tipo: 'missao', id: pedido.geracao.id, geracao: pedido.geracao.geracao } })

// O carteiro de verdade. `politica` ausente = o padrão de produção. `depoisDe(momento)` roda logo depois de
// cada consulta (para revogar entre o despacho e o efeito).
async function despachar(casa, id, { politica, formato = levarMissao, depoisDe = async () => {} } = {}) {
  const { fila, chamar } = filaFalsa(id)
  const entregas = []
  const pedidos = []
  const consultas = []
  const carteiro = criarCarteiro({
    chamar,
    agentes: () => ['agente-teste'],
    sessoes: () => SESSOES,
    entregar: async (nome, arquivo) => { entregas.push({ nome, arquivo }); return { ok: true } },
    gravarPedido: (idDaExecucao, texto, n) => { pedidos.push(texto); return `P:\\${idDaExecucao}-${n}.md` },
    marcar: () => {},
    maos: 'M.mjs',
    consultarAutoridade: async (pedido) => {
      const r = await autoridade.consultarAvaliador(casa, formato(pedido))
      consultas.push([pedido.momento, r.decisao.resultado, r.decisao.motivo])
      await depoisDe(pedido.momento)
      return r
    },
    ...(politica ? { politicaNoEfeito: politica } : {})
  })
  await carteiro.tocar('agente-teste')
  await carteiro.parar()
  const ex = fila.get(id)
  return { estado: ex.estado, nota: ex.eventos.at(-1).nota, entregas: entregas.length, pedidos, consultas }
}

const missaoDaExecucao = (id, geracao = 1) => ({ id: `actions-${id}`, geracao })
const alvoDaExecucao = (id) => ({ recurso: `actions:${id}`, operacoes: [OPERACAO_ACTIONS], ambiente: 'casa' })

function comandoDoDono(casa, { missao, alvo, canal = 'tela' }) {
  return autoridade.registrarPedidoDoDono(casa, {
    fonte: { tipo: autoridade.FONTE_PEDIDO_DO_DONO, origem: autoridade.origemDoDono(canal) },
    comando: { missao, classes: ['B1'], alvos: [alvo], fronteiras: [], janela: { ...JANELA_LARGA }, canal, evidencia: { ...EVIDENCIA_DE_TESTE } }
  })
}

const revogar = (casa, comando) =>
  autoridade.revogarAutoridade(casa, { alvo: { tipo: 'comando', id: comando.id, geracao: comando.geracao }, canal: 'tela', motivo: 'dono-revogou-no-teste' })

function pedidoDoEfeito(id, origem, geracao) {
  return { efeito: { ...EFEITO_B1 }, alvo: { recurso: `actions:${id}`, ambiente: 'casa', maquina: autoridade.maquinaAtual() }, origem, geracao }
}

const consultarNoEfeito = (casa, pedido) => autoridade.consultarAvaliador(casa, { ...pedido, momento: 'antes-do-efeito' })

// Efeito espião sob as três consultas: conta se rodou.
async function efeitoSobAutoridade(casa, pedido, extra = {}) {
  let rodou = 0
  const r = await autoridade.executarEfeitoComAutoridade(casa, { pedido, efeito: async () => { rodou += 1; return 'feito' }, ...extra })
  return { ...r, rodou }
}

// ---------------------------------------------------------------------------------------------------

test('AU-03 · comando revogado não é contornado: com a missão na consulta ele nega em toda política e nos modos direto e delegado, e a concessão de rotina do mesmo alvo não o reabre', async (t) => {
  assert.equal(autoridade.POLITICA_NO_EFEITO_PADRAO, 'registro', 'o padrão continua registro')
  const casa = await novaCasa(t)
  const id = '20261227-130000-aaaa'
  const comando = await comandoDoDono(casa, { missao: missaoDaExecucao(id), alvo: alvoDaExecucao(id) })
  await gravarConcessoes(casa, [concessaoDeTeste({ id: 'concessao-rotina-mesmo-alvo', classes: ['B1'], alvos: [alvoDaExecucao(id)] })])

  // Controle: antes da revogação o comando cobre a entrega, levando a missão.
  const antes = await despachar(casa, id, { politica: 'sempre' })
  assert.deepEqual([antes.entregas, antes.consultas.map(([, resultado]) => resultado)], [1, ['permitir', 'permitir']])

  await revogar(casa, comando)
  const porPolitica = {}
  for (const politica of POLITICAS) porPolitica[politica] = await despachar(casa, id, { politica })
  for (const [politica, r] of Object.entries(porPolitica)) {
    assert.ok(r.consultas.length > 0 && r.consultas.every(([, resultado, motivo]) => resultado === 'negar' && motivo === 'concessao-revogada'),
      `${politica}: nenhuma consulta vira permitir com o comando revogado: ${JSON.stringify(r.consultas)}`)
  }
  assert.deepEqual([porPolitica.sempre.entregas, porPolitica.sempre.estado], [0, 'bloqueada'], 'sempre: nada é entregue')
  assert.match(porPolitica.sempre.nota, /^autoridade negou imediatamente antes da entrega: consulta consulta-[0-9a-f-]{36} \(concessao-revogada\)/)
  // O AU-03 de hoje, inalterado: registro e risco (B1) gravam o negar no pedido e entregam.
  assert.deepEqual(porPolitica.registro.consultas.map(([momento]) => momento), ['despacho'], 'registro: só o despacho é consultado')
  assert.deepEqual([porPolitica.registro.entregas, porPolitica.risco.entregas], [1, 1])
  for (const politica of ['registro', 'risco']) {
    assert.match(porPolitica[politica].pedidos[0], /autoridade no despacho: consulta consulta-[0-9a-f-]{36} \(negar, concessao-revogada\)/, `${politica}: o negar vai gravado no pedido`)
  }

  // Os modos, pelo avaliador: direto e delegado da mesma missão negam pela revogação; a concessão de rotina
  // é outra fonte e só vale para a origem rotina; origem indeterminada tem zero.
  const geracao = { tipo: 'missao', ...missaoDaExecucao(id) }
  const modos = {
    direto: autoridade.origemDoDono('tela'),
    delegado: { ...autoridade.ORIGEM_DELEGADA },
    rotina: { ...autoridade.ORIGEM_ROTINA },
    indeterminada: { ...autoridade.ORIGEM_INDETERMINADA }
  }
  const decisoes = {}
  for (const [modo, origem] of Object.entries(modos)) {
    const r = await consultarNoEfeito(casa, pedidoDoEfeito(id, origem, geracao))
    decisoes[modo] = [r.decisao.resultado, r.decisao.motivo]
  }
  assert.deepEqual(decisoes, {
    direto: ['negar', 'concessao-revogada'],
    delegado: ['negar', 'concessao-revogada'],
    rotina: ['permitir', 'concessao-vigente'],
    indeterminada: ['negar', 'origem-indeterminada']
  })

  // No ponto que barra o efeito, nada roda.
  const efeito = await efeitoSobAutoridade(casa, pedidoDoEfeito(id, modos.direto, geracao))
  assert.deepEqual([efeito.estado, efeito.motivo, efeito.efeitoExecutado, efeito.rodou], ['preparado', 'concessao-revogada', false, 0])
})

test('AU-03 · revogação entre o despacho e o efeito: permitido no despacho, revogado antes da entrega, nada sai (sempre e executarEfeitoComAutoridade); o uso único revogado não consome', async (t) => {
  const casa = await novaCasa(t)
  const id = '20261227-130500-bbbb'
  const comando = await comandoDoDono(casa, { missao: missaoDaExecucao(id), alvo: alvoDaExecucao(id) })
  const r = await despachar(casa, id, { politica: 'sempre', depoisDe: async (momento) => { if (momento === 'despacho') await revogar(casa, comando) } })
  assert.deepEqual(r.consultas, [['despacho', 'permitir', 'dono-direto-verificado'], ['antes-do-efeito', 'negar', 'concessao-revogada']])
  assert.deepEqual([r.entregas, r.pedidos.length, r.estado], [0, 0, 'bloqueada'], 'a permissão do despacho não é carregada até o efeito')

  const casa2 = await novaCasa(t)
  const comando2 = await comandoDoDono(casa2, { missao: missaoDaExecucao(id), alvo: alvoDaExecucao(id) })
  const pedido = pedidoDoEfeito(id, autoridade.origemDoDono('tela'), { tipo: 'missao', ...missaoDaExecucao(id) })
  const despacho = await autoridade.consultarAvaliador(casa2, { ...pedido, momento: 'despacho' })
  assert.equal(despacho.decisao.resultado, 'permitir')
  await revogar(casa2, comando2)
  const efeito = await efeitoSobAutoridade(casa2, pedido, { despacho })
  assert.deepEqual([efeito.estado, efeito.motivo, efeito.rodou], ['preparado', 'concessao-revogada', 0])

  // Uso único: revogado, o consumo nega e não grava consumo.
  const casa3 = await novaCasa(t)
  const unico = await autoridade.registrarPedidoDoDono(casa3, {
    fonte: { tipo: autoridade.FONTE_PEDIDO_DO_DONO, origem: autoridade.origemDoDono('tela') },
    comando: { missao: missaoDaExecucao(id), classes: ['B1'], alvos: [alvoDaExecucao(id)], fronteiras: [], janela: { ...JANELA_LARGA }, canal: 'tela', evidencia: { ...EVIDENCIA_DE_TESTE }, usoUnico: true }
  })
  await revogar(casa3, unico)
  const consumo = await autoridade.consumirComandoDoDono(casa3, { pedido, comando: { id: unico.id, geracao: unico.geracao } })
  assert.deepEqual([consumo.decisao.resultado, consumo.decisao.motivo, consumo.consumo], ['negar', 'concessao-revogada', null])
  assert.deepEqual((await autoridade.lerRegistroAutoridade(casa3)).consumos, [])
})

test('AU-03 · negativa do avaliador não vira efeito nos quatro modos, nem na geração seguinte sem gesto novo (c)', async (t) => {
  const casa = await novaCasa(t)
  const id = '20261227-131000-cccc'
  const geracao = { tipo: 'missao', ...missaoDaExecucao(id) }
  const semAutoridade = {
    direto: autoridade.origemDoDono('tela'),
    delegado: { ...autoridade.ORIGEM_DELEGADA },
    rotina: { ...autoridade.ORIGEM_ROTINA },
    indeterminada: { ...autoridade.ORIGEM_INDETERMINADA }
  }
  const vistos = {}
  for (const [modo, origem] of Object.entries(semAutoridade)) {
    const r = await efeitoSobAutoridade(casa, pedidoDoEfeito(id, origem, geracao))
    vistos[modo] = [r.estado, r.motivo, r.rodou]
  }
  assert.deepEqual(vistos, {
    direto: ['preparado', 'sem-concessao-registrada', 0],
    delegado: ['preparado', 'sem-concessao-registrada', 0],
    rotina: ['preparado', 'sem-concessao-registrada', 0],
    indeterminada: ['preparado', 'origem-indeterminada', 0]
  })

  // (c): o gesto da geração 1 não cobre a reaberta; sem gesto novo, a geração 2 não roda nem é entregue.
  await comandoDoDono(casa, { missao: missaoDaExecucao(id, 1), alvo: alvoDaExecucao(id) })
  const g1 = await efeitoSobAutoridade(casa, pedidoDoEfeito(id, semAutoridade.direto, { tipo: 'missao', ...missaoDaExecucao(id, 1) }))
  const g2 = await efeitoSobAutoridade(casa, pedidoDoEfeito(id, semAutoridade.direto, { tipo: 'missao', ...missaoDaExecucao(id, 2) }))
  assert.deepEqual([g1.estado, g1.rodou], ['aplicado', 1], 'controle: a geração com gesto roda')
  assert.deepEqual([g2.estado, g2.motivo, g2.rodou], ['preparado', 'fora-do-escopo', 0])
  const reaberta = await despachar(casa, id, { politica: 'sempre', formato: (pedido) => ({ ...levarMissao(pedido), geracao: { tipo: 'missao', id: `actions-${id}`, geracao: 2 } }) })
  assert.deepEqual([reaberta.entregas, reaberta.estado, reaberta.consultas.at(-1)], [0, 'bloqueada', ['antes-do-efeito', 'negar', 'fora-do-escopo']])

  // Desde a (c) o próprio carteiro leva a missão: com o gesto da geração 1, o padrão registro grava `permitir`.
  const doCarteiro = await despachar(casa, id, { formato: (pedido) => pedido })
  assert.deepEqual([doCarteiro.consultas, doCarteiro.entregas], [[['despacho', 'permitir', 'dono-direto-verificado']], 1], 'padrão registro: o gesto da geração vale no gravado')
  // O formato antigo (geração de despacho, refeito só aqui) com o mesmo comando: o padrão só registra, sempre nega.
  const antigo = await despachar(casa, id, { formato: (pedido) => ({ ...pedido, geracao: { ...pedido.geracao, tipo: 'despacho' } }) })
  assert.deepEqual([antigo.consultas, antigo.entregas], [[['despacho', 'negar', 'fora-do-escopo']], 1], 'formato antigo: a negativa era gravada mesmo com o gesto')
})
