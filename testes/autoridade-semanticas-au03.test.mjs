// AU-03 · As semânticas de autorização já previstas na norma para o efeito despachado, demonstradas em
// fixture, sem ligar nada no padrão (a política do efeito segue `registro` em produção).
//
// Fontes: mestre §3 e §10 (avaliador no despacho, antes de cada efeito e no recibo); delta, "Requisito do
// G2" (comando direto autenticado delimitado à missão; política autônoma permanente sem C; quatro modos);
// contratos/fundacao/avaliador.json (só o registro concede; comando do dono e concessão de política);
// runtime/autoridade-efeito.mjs (julgarComando: direto ou delegado da MESMA missão e geração; julgarConcessao:
// só para a rotina, EN2.5; FONTES_RECONHECIDAS_SEM_CONCESSAO: a autorização permanente antiga espera a D5).
//
// Cada opção roda pelo carteiro de verdade (política `sempre` passada só aqui) ou pelo avaliador de verdade,
// com casa temporária. Onde a opção pediria código novo, a fixture troca só o formato da consulta que o
// chamador mandaria e mostra o que o avaliador de hoje responde; nenhum módulo de produção muda.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { concessaoDeTeste, EVIDENCIA_DE_TESTE, gravarConcessoes, JANELA_LARGA } from './autoridade-fixture.mjs'

const autoridade = await import('../runtime/autoridade-efeito.mjs')
const { criarCarteiro } = await import('../runtime/casa/carteiro.mjs')

const NOTA_DA_TELA = 'mandada pela tela do Actions'
const SESSOES = Object.freeze([{ nome: 'alfa-1', cwd: 'C:\\U\\Alfa', status: 'idle', startedAt: 1 }])
const MESA = Object.freeze({ raiz: 'C:\\U\\Actions', projetos: [{ nome: 'Alfa', pasta: 'C:\\U\\Alfa', fase: 'teste', dor: 'nenhuma', itens: [] }] })
const OPERACAO_ACTIONS = 'actions.executar'

async function novaCasa(t) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-au03-sem-'))
  t.after(() => rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  return casa
}

// Procedência da execução pelo texto e pela nota, como a fila real grava (pedido-execucao.mjs).
const PROCEDENCIA = Object.freeze({
  tela: { instrucao: 'troca o rótulo do botão', nota: NOTA_DA_TELA },
  ponte: { instrucao: '[rick] issue #7 — https://exemplo.invalid/issues/7\ntroca o rótulo do botão', nota: 'criada pela ponte' },
  fora: { instrucao: 'troca o rótulo do botão', nota: 'origem desconhecida' }
})

function filaFalsa(id, de) {
  const { instrucao, nota } = PROCEDENCIA[de]
  const fila = new Map([[id, { id, slug: '', projeto: 'alfa', titulo: 'Alfa', instrucao, estado: 'na fila', destino: null, eventos: [{ em: 1, estado: 'na fila', nota }] }]])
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

// O carteiro de verdade com a política `sempre`. `formato` troca SÓ a forma da consulta que o carteiro
// monta (a opção em estudo); quem decide é o avaliador de verdade, lendo o registro da casa temporária.
async function despachar(casa, id, de, formato = (pedido) => pedido) {
  const { fila, chamar } = filaFalsa(id, de)
  const entregas = []
  const consultas = []
  const recibos = []
  const carteiro = criarCarteiro({
    chamar,
    agentes: () => ['agente-teste'],
    sessoes: () => SESSOES,
    entregar: async (nome, arquivo) => { entregas.push({ nome, arquivo }); return { ok: true } },
    gravarPedido: (idDaExecucao, texto, n) => `P:\\${idDaExecucao}-${n}.md`,
    marcar: (recibo) => { recibos.push(recibo) },
    maos: 'M.mjs',
    consultarAutoridade: async (pedido) => {
      const r = await autoridade.consultarAvaliador(casa, formato(pedido))
      consultas.push({ momento: pedido.momento, origem: pedido.origem.modo, geracao: pedido.geracao, resultado: r?.decisao?.resultado, motivo: r?.decisao?.motivo })
      return r
    },
    politicaNoEfeito: 'sempre'
  })
  await carteiro.tocar('agente-teste')
  await carteiro.parar()
  return { estado: fila.get(id).estado, entregas: entregas.length, consultas, recibos }
}

// Opção (a): a consulta leva a geração da missão do pedido do dono no lugar da do despacho. A missão de
// uma execução do Actions seria a própria execução, por geração (a reaberta é geração nova, CF.4).
const levarMissao = (pedido) => ({ ...pedido, geracao: { tipo: 'missao', id: pedido.geracao.id, geracao: pedido.geracao.geracao } })

async function comandoDoDono(casa, { missao, recurso, operacao = OPERACAO_ACTIONS, classes = ['B1'], canal = 'tela' }) {
  return autoridade.registrarPedidoDoDono(casa, {
    fonte: { tipo: autoridade.FONTE_PEDIDO_DO_DONO, origem: autoridade.origemDoDono(canal) },
    comando: {
      missao, classes, alvos: [{ recurso, operacoes: [operacao], ambiente: 'casa' }], fronteiras: [],
      janela: { ...JANELA_LARGA }, canal, evidencia: { ...EVIDENCIA_DE_TESTE }
    }
  })
}

function consultaDireta(pedido) {
  return autoridade.consultarAvaliador(pedido.casa, {
    momento: 'antes-do-efeito', efeito: pedido.efeito, alvo: { ...pedido.alvo, maquina: autoridade.maquinaAtual() }, origem: pedido.origem, geracao: pedido.geracao
  })
}

// ---------------------------------------------------------------------------------------------------

test('AU-03 (a) consulta levando a missão: com o comando do dono para a missão da execução, o Actions entrega; com a geração de despacho antiga, o mesmo registro nega', async (t) => {
  const casa = await novaCasa(t)
  const id = '20261227-120000-aaaa'
  await comandoDoDono(casa, { missao: { id: `actions-${id}`, geracao: 1 }, recurso: `actions:${id}` })

  // o formato antigo (até a 0.47.11), refeito só aqui: geração de despacho
  const antigo = await despachar(casa, id, 'tela', (pedido) => ({ ...pedido, geracao: { ...pedido.geracao, tipo: 'despacho' } }))
  assert.deepEqual([antigo.entregas, antigo.estado], [0, 'bloqueada'], 'formato antigo: geração de despacho')
  assert.deepEqual(antigo.consultas.map((c) => [c.momento, c.resultado, c.motivo]), [['despacho', 'negar', 'fora-do-escopo'], ['antes-do-efeito', 'negar', 'fora-do-escopo']])

  // (c): o próprio carteiro leva a missão, sem troca na fixture
  const casa2 = await novaCasa(t)
  await comandoDoDono(casa2, { missao: { id: `actions-${id}`, geracao: 1 }, recurso: `actions:${id}` })
  const comMissao = await despachar(casa2, id, 'tela')
  assert.deepEqual(comMissao.consultas.map((c) => c.geracao), [{ tipo: 'missao', id: `actions-${id}`, geracao: 1 }, { tipo: 'missao', id: `actions-${id}`, geracao: 1 }])
  assert.deepEqual([comMissao.entregas, comMissao.estado], [1, 'enviada'], 'levando a missão, o comando do dono cobre a entrega')
  assert.deepEqual(comMissao.consultas.map((c) => [c.momento, c.origem, c.resultado, c.motivo]),
    [['despacho', 'direto', 'permitir', 'dono-direto-verificado'], ['antes-do-efeito', 'direto', 'permitir', 'dono-direto-verificado']])
})

test('AU-03 (a) e a ponte: item da ponte é delegado; levando a missão ele só sai com comando do dono para aquela missão; sem comando, ou de origem desconhecida, para', async (t) => {
  const id = '20261227-120500-bbbb'
  const semComando = await despachar(await novaCasa(t), id, 'ponte', levarMissao)
  assert.deepEqual([semComando.entregas, semComando.estado, semComando.consultas.at(-1).motivo], [0, 'bloqueada', 'sem-concessao-registrada'],
    'a ponte para: comentário e issue nunca concedem')

  const casa = await novaCasa(t)
  await comandoDoDono(casa, { missao: { id: `actions-${id}`, geracao: 1 }, recurso: `actions:${id}` })
  const comComando = await despachar(casa, id, 'ponte', levarMissao)
  assert.deepEqual([comComando.entregas, comComando.consultas.at(-1).origem, comComando.consultas.at(-1).motivo], [1, 'delegado', 'concessao-vigente'],
    'o comando do dono para a missão cobre a delegação que age por ela (julgarComando)')

  const casaFora = await novaCasa(t)
  await comandoDoDono(casaFora, { missao: { id: `actions-${id}`, geracao: 1 }, recurso: `actions:${id}` })
  const fora = await despachar(casaFora, id, 'fora', levarMissao)
  assert.deepEqual([fora.entregas, fora.consultas.at(-1).motivo], [0, 'origem-indeterminada'], 'origem indeterminada tem autoridade zero mesmo com comando')
})

test('AU-03 (c) comando do dono por geração: o comando da geração 1 não cobre a reaberta (geração 2); cada geração pede o gesto do dono', async (t) => {
  const casa = await novaCasa(t)
  const id = '20261227-121000-cccc'
  await comandoDoDono(casa, { missao: { id: `actions-${id}`, geracao: 1 }, recurso: `actions:${id}` })
  const base = { casa, efeito: { classe: 'B1', operacao: OPERACAO_ACTIONS, fronteiras: [] }, alvo: { recurso: `actions:${id}`, ambiente: 'casa' }, origem: autoridade.origemDoDono('tela') }
  const g1 = await consultaDireta({ ...base, geracao: { tipo: 'missao', id: `actions-${id}`, geracao: 1 } })
  const g2 = await consultaDireta({ ...base, geracao: { tipo: 'missao', id: `actions-${id}`, geracao: 2 } })
  assert.deepEqual([g1.decisao.resultado, g2.decisao.resultado, g2.decisao.motivo], ['permitir', 'negar', 'fora-do-escopo'])
  await comandoDoDono(casa, { missao: { id: `actions-${id}`, geracao: 2 }, recurso: `actions:${id}` })
  const g2b = await consultaDireta({ ...base, geracao: { tipo: 'missao', id: `actions-${id}`, geracao: 2 } })
  assert.equal(g2b.decisao.resultado, 'permitir', 'com o gesto da geração 2, a reaberta sai')
})

test('AU-03 (b) concessão por classe: o avaliador de hoje só lê concessão para a rotina; a do Actions (direto ou delegado) nega com concessão vigente e alvo exato, e o alvo não generaliza', async (t) => {
  const casa = await novaCasa(t)
  const id = '20261227-121500-dddd'
  await gravarConcessoes(casa, [concessaoDeTeste({ id: 'concessao-classe-actions', classes: ['B1'], alvos: [{ recurso: `actions:${id}`, operacoes: [OPERACAO_ACTIONS], ambiente: 'casa' }] })])
  const ponte = await despachar(casa, id, 'ponte')
  assert.deepEqual([ponte.entregas, ponte.consultas.at(-1).motivo], [0, 'sem-concessao-registrada'], 'delegado: a concessão não é lida')
  const tela = await despachar(casa, '20261227-121500-dddd', 'tela')
  assert.deepEqual([tela.entregas, tela.consultas.at(-1).motivo], [0, 'sem-concessao-registrada'], 'direto: a concessão não é lida')

  const base = { casa, efeito: { classe: 'B1', operacao: OPERACAO_ACTIONS, fronteiras: [] }, geracao: { tipo: 'despacho', id: `actions-${id}`, geracao: 1 } }
  const comoRotina = await consultaDireta({ ...base, alvo: { recurso: `actions:${id}`, ambiente: 'casa' }, origem: { ...autoridade.ORIGEM_ROTINA } })
  assert.deepEqual([comoRotina.decisao.resultado, comoRotina.decisao.motivo], ['permitir', 'concessao-vigente'], 'a mesma concessão abre só com origem rotina')
  const outroItem = await consultaDireta({ ...base, alvo: { recurso: 'actions:20261227-999999-zzzz', ambiente: 'casa' }, origem: { ...autoridade.ORIGEM_ROTINA } })
  assert.deepEqual([outroItem.decisao.resultado, outroItem.decisao.motivo], ['negar', 'fora-do-escopo'], 'alvo é exato: uma concessão por item, ou alvo estável novo')
})

test('AU-03 (d) rotina: a proposta EN2.5 não vale; promovida, cobre só os alvos dela (ramo e árvore isolados, casa de teste), não o Actions nem a autocorreção', async (t) => {
  const casa = await novaCasa(t)
  const validade = { ...JANELA_LARGA }
  await autoridade.registrarConcessaoProposta(casa, autoridade.rascunhoDaConcessaoDaRotina({ validade, canal: 'sessao-pc-do-dono' }))
  const rotina = { ...autoridade.ORIGEM_ROTINA }
  const ramo = { casa, efeito: { classe: 'B1', operacao: 'git.commit-local', fronteiras: [] }, alvo: { recurso: 'omni-agent:ramo-isolado', ambiente: 'casa' }, origem: rotina, geracao: null }
  const proposta = await consultaDireta(ramo)
  assert.deepEqual([proposta.decisao.resultado, proposta.decisao.motivo], ['negar', 'sem-concessao-registrada'], 'proposta não vale (EN2.5)')

  const casaVigente = await novaCasa(t)
  await gravarConcessoes(casaVigente, [concessaoDeTeste({ id: autoridade.RASCUNHO_CONCESSAO_ROTINA.id, classes: [...autoridade.RASCUNHO_CONCESSAO_ROTINA.escopo.classes], alvos: structuredClone(autoridade.RASCUNHO_CONCESSAO_ROTINA.escopo.alvos) })])
  const vigente = await consultaDireta({ ...ramo, casa: casaVigente })
  assert.deepEqual([vigente.decisao.resultado, vigente.decisao.motivo], ['permitir', 'concessao-vigente'])
  const autocorrecao = await consultaDireta({ ...ramo, casa: casaVigente, efeito: { classe: 'B1', operacao: 'delegacao.executar', fronteiras: [] }, alvo: { recurso: 'capacidade:omni-self-correction', ambiente: 'casa' } })
  const actions = await consultaDireta({ ...ramo, casa: casaVigente, efeito: { classe: 'B1', operacao: OPERACAO_ACTIONS, fronteiras: [] }, alvo: { recurso: 'actions:20261227-122000-eeee', ambiente: 'casa' } })
  assert.deepEqual([autocorrecao.decisao.motivo, actions.decisao.motivo], ['fora-do-escopo', 'fora-do-escopo'], 'o rascunho de hoje não cobre a autocorreção nem o Actions')
})

test('AU-03 (e) autorização permanente antiga (D5) e delegação do turno: reconhecidas, nunca concedem; a delegação do turno só abre levando a missão com comando do dono', async (t) => {
  const casa = await novaCasa(t)
  const { origem, reconhecida } = autoridade.origemDaFonteDeDelegacao('standing-authority')
  assert.deepEqual([origem.modo, reconhecida.situacao], ['rotina', 'autorizacao-permanente-antiga-aguarda-decisao-d5'])
  const efeito = autoridade.efeitoDaDelegacao(['read', 'execute', 'write'])
  const permanente = await consultaDireta({ casa, efeito, alvo: { recurso: 'capacidade:omni-self-correction', ambiente: 'casa' }, origem, geracao: { tipo: 'despacho', id: 'delegacao-sintetica', geracao: 1 } })
  assert.deepEqual([permanente.decisao.resultado, permanente.decisao.motivo], ['negar', 'sem-concessao-registrada'], 'D5 pendente: o autoridade.json não concede')

  const turno = autoridade.origemDaFonteDeDelegacao('owner-intent').origem
  const alvo = { recurso: 'capacidade:capacidade-sintetica', ambiente: 'casa' }
  await comandoDoDono(casa, { missao: { id: 'missao-do-turno', geracao: 3 }, recurso: alvo.recurso, operacao: 'delegacao.executar' })
  const deHoje = await consultaDireta({ casa, efeito, alvo, origem: turno, geracao: { tipo: 'despacho', id: 'delegacao-sintetica', geracao: 1 } })
  const comMissao = await consultaDireta({ casa, efeito, alvo, origem: turno, geracao: { tipo: 'missao', id: 'missao-do-turno', geracao: 3 } })
  assert.deepEqual([deHoje.decisao.motivo, comMissao.decisao.resultado, comMissao.decisao.motivo], ['fora-do-escopo', 'permitir', 'concessao-vigente'])
  // Mesmo com um comando do dono que aceite a classe C e a fronteira de publicação para a missão.
  await autoridade.registrarPedidoDoDono(casa, {
    fonte: { tipo: autoridade.FONTE_PEDIDO_DO_DONO, origem: autoridade.origemDoDono('tela') },
    comando: {
      missao: { id: 'missao-do-turno-c', geracao: 1 }, classes: ['B1', 'C'], alvos: [{ recurso: alvo.recurso, operacoes: ['delegacao.executar'], ambiente: 'casa' }],
      fronteiras: ['external-publication'], janela: { ...JANELA_LARGA }, canal: 'tela', evidencia: { ...EVIDENCIA_DE_TESTE }
    }
  })
  const c = await consultaDireta({ casa, efeito: autoridade.efeitoDaDelegacao(['read', 'remote-write']), alvo, origem: turno, geracao: { tipo: 'missao', id: 'missao-do-turno-c', geracao: 1 } })
  assert.deepEqual([c.decisao.resultado, c.decisao.motivo], ['negar', 'fronteira-exige-dono'], 'delegado nunca leva C ou fronteira, nem com comando')
})
