// AU-03 · Autoridade imediatamente antes do efeito na porta de delegação e no carteiro do Actions.
// A mestre §10 pede a consulta no despacho, imediatamente antes de cada efeito e no recibo. Nesses dois
// caminhos a consulta existe só no despacho e não barra nada (autoridade-fonte-unica.test.mjs fixa isso
// como o comportamento atual: "despacho sozinho é registro, não proteção").
// Aqui fica:
//  (1) a prova do achado: com "negar" vigente, o padrão de hoje entrega o pedido do Actions e prepara o
//      despacho do delegado, sem consulta antes do efeito;
//  (2) a correção, desligada por padrão: com a política `sempre` a consulta imediatamente antes do efeito
//      barra a entrega e o despacho negados;
//  (3) o impacto: nenhum registro, nem o mais completo que a casa sabe gravar, faz a consulta do Actions
//      ou da delegação do turno dar `permitir` (o comando do dono exige geração de missão, e a consulta
//      leva a do despacho); a autocorreção permanente é rotina e só abre com concessão de rotina vigente,
//      que a casa real não tem. Com `sempre`, a ponte e a autocorreção param inteiras; a leitura segue;
//  (4) a alternativa de menor impacto, `risco`: só barra a negada acima de B1 ou com fronteira.
// Casa temporária, fila falsa, sessão falsa e entrega espiã: nada sai para sessão nenhuma.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { abrirTurnoAuditoria } from '../runtime/auditoria-autocorrecao.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { concessaoDeTeste, EVIDENCIA_DE_TESTE, gravarConcessoes, JANELA_LARGA } from './autoridade-fixture.mjs'

const autoridade = await import('../runtime/autoridade-efeito.mjs')
const porta = await import('../runtime/porta-delegacao.mjs')
const { criarCarteiro } = await import('../runtime/casa/carteiro.mjs')

const NOTA_DA_TELA = 'mandada pela tela do Actions'
const SESSOES = Object.freeze([{ nome: 'alfa-1', cwd: 'C:\\U\\Alfa', status: 'idle', startedAt: 1 }])
const MESA = Object.freeze({ raiz: 'C:\\U\\Actions', projetos: [{ nome: 'Alfa', pasta: 'C:\\U\\Alfa', fase: 'teste', dor: 'nenhuma', itens: [] }] })

async function novaCasa(t) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-au03-'))
  t.after(() => rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  return casa
}

// ---- Actions: fila falsa no formato do agente; a entrega é o espião ----
function filaFalsa(id) {
  const fila = new Map([[id, {
    id, slug: '', projeto: 'alfa', titulo: 'Alfa', instrucao: 'troca o rótulo do botão', estado: 'na fila', destino: null,
    eventos: [{ em: 1, estado: 'na fila', nota: NOTA_DA_TELA }]
  }]])
  const naoAchou = { status: 404, corpo: { ok: false, erro: 'não encontrado' } }
  const chamar = async (agente, metodo, rota, corpo) => {
    let m
    if (metodo === 'GET' && rota === '/v1/actions/execucoes?estado=pendente') {
      return { status: 200, corpo: { execucoes: [...fila.values()].filter((e) => e.estado === 'na fila').map((e) => structuredClone(e)) } }
    }
    if (metodo === 'GET' && rota === '/v1/actions/mesa') return { status: 200, corpo: structuredClone(MESA) }
    if (metodo === 'GET' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)$/.exec(rota))) {
      return fila.has(m[1]) ? { status: 200, corpo: structuredClone(fila.get(m[1])) } : naoAchou
    }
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

async function despacharPeloActions(casa, id, { politicaNoEfeito, consultar } = {}) {
  const { fila, chamar } = filaFalsa(id)
  const entregas = []
  const pedidos = []
  const recibos = []
  const momentos = []
  const carteiro = criarCarteiro({
    chamar,
    agentes: () => ['agente-teste'],
    sessoes: () => SESSOES,
    entregar: async (nome, arquivo) => { entregas.push({ nome, arquivo }); return { ok: true } },
    gravarPedido: (idDaExecucao, texto, n) => { pedidos.push(texto); return `P:\\${idDaExecucao}-${n}.md` },
    marcar: (recibo) => { recibos.push(recibo) },
    maos: 'M.mjs',
    consultarAutoridade: async (pedido) => {
      momentos.push(pedido.momento)
      return consultar ? consultar(pedido) : autoridade.consultarAvaliador(casa, pedido)
    },
    ...(politicaNoEfeito ? { politicaNoEfeito } : {})
  })
  await carteiro.tocar('agente-teste')
  await carteiro.parar()
  const ex = fila.get(id)
  return { estado: ex.estado, eventos: ex.eventos, entregas, pedidos, recibos, momentos }
}

// ---- delegado: a porta neutra, no turno auditado (origem delegada) e na autocorreção permanente ----
function solicitacaoDoTurno(sessionId, chave, effectClasses = ['read', 'execute']) {
  return {
    sessionId,
    idempotencyKey: `au03-${chave}`,
    destinationCapability: `capacidade-${chave}`,
    brief: {
      objective: `Objetivo sintetico ${chave}`,
      scope: [`escopo-${chave}`],
      constraints: ['preservar o estado existente'],
      successCriteria: ['evidencia independente']
    },
    effectClasses,
    risk: { reversibility: 'reversible', reach: 'local-isolated', data: 'project', mode: 'proceed' }
  }
}

function solicitacaoDaAutocorrecao(sessionId, chave) {
  return {
    sessionId,
    idempotencyKey: `operational-improvement:${chave}:1`,
    destinationCapability: 'omni-self-correction',
    authorityMode: 'standing-self-correction',
    brief: {
      objective: `Implementar autocorrecao operacional ${chave}`,
      scope: [`candidate:${chave}`, `target-fingerprint:${'c'.repeat(64)}`],
      constraints: ['somente repositorio canonico configurado do Omni'],
      successCriteria: ['readback posterior do mesmo artefato']
    },
    effectClasses: ['read', 'execute', 'write'],
    risk: { reversibility: 'reversible', reach: 'single-scoped-target', data: 'project', mode: 'proceed' }
  }
}

async function turnoAberto(casa, sessionId) {
  await abrirTurnoAuditoria(casa, { session_id: sessionId, prompt: 'Delegue este trabalho e acompanhe com evidencia.' })
}

async function estadoDaDelegacao(casa, id) {
  return (await lerCicloOperacional(casa)).delegations.find((item) => item.id === id)?.state ?? null
}

// O registro mais completo que a casa sabe gravar hoje para estes alvos: comando do dono com origem
// verificada (classe B1, o alvo e a operação exatos, janela larga) e concessão de rotina vigente.
async function registroMaisCompleto(casa, idDaExecucao) {
  const alvoActions = { recurso: `actions:${idDaExecucao}`, operacoes: ['actions.executar'], ambiente: 'casa' }
  const alvoDelegado = { recurso: 'capacidade:capacidade-completo', operacoes: ['delegacao.executar'], ambiente: 'casa' }
  const alvoAutocorrecao = { recurso: 'capacidade:omni-self-correction', operacoes: ['delegacao.executar'], ambiente: 'casa' }
  await autoridade.registrarPedidoDoDono(casa, {
    fonte: { tipo: autoridade.FONTE_PEDIDO_DO_DONO, origem: autoridade.origemDoDono('tela') },
    comando: {
      missao: { id: 'missao-au03', geracao: 1 },
      classes: ['B1'],
      alvos: [alvoActions, alvoDelegado],
      fronteiras: [],
      janela: { ...JANELA_LARGA },
      canal: 'tela',
      evidencia: { ...EVIDENCIA_DE_TESTE }
    }
  })
  await gravarConcessoes(casa, [concessaoDeTeste({ id: 'concessao-au03', classes: ['B1'], alvos: [alvoActions, alvoDelegado, alvoAutocorrecao] })])
}

test('AU-03 hoje (padrão registro): com "negar" vigente o Actions entrega e o delegado prepara o despacho, sem consulta antes do efeito', async (t) => {
  const casa = await novaCasa(t)
  const actions = await despacharPeloActions(casa, '20261227-100000-aaaa')
  assert.deepEqual(actions.momentos, ['despacho'], 'só a consulta do despacho')
  assert.equal(actions.entregas.length, 1, 'o pedido chegou à sessão')
  assert.equal(actions.estado, 'enviada')
  assert.match(actions.pedidos[0], /autoridade no despacho: consulta consulta-[0-9a-f-]{36} \(negar, sem-concessao-registrada\)/)
  assert.equal(actions.recibos[0].estado, 'assumido')

  await turnoAberto(casa, 'sessao-au03-hoje')
  const delegado = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDoTurno('sessao-au03-hoje', 'hoje'))
  assert.deepEqual([delegado.result, delegado.dispatchRequired, delegado.authority.dispatchConsultation.resultado, delegado.authority.enforcement],
    ['prepared', true, 'negar', 'record-at-dispatch-fail-closed-at-effect'])
  assert.equal(delegado.authority.effectConsultation ?? null, null, 'nenhuma consulta antes do efeito no padrão')

  const autocorrecao = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDaAutocorrecao('sessao-au03-hoje', 'hoje'))
  assert.deepEqual([autocorrecao.dispatchRequired, autocorrecao.authority.dispatchConsultation.resultado, autocorrecao.authority.dispatchConsultation.motivo],
    [true, 'negar', 'sem-concessao-registrada'], 'a autocorreção permanente é rotina sem concessão vigente e segue')
})

test('AU-03 correção, política sempre: negado imediatamente antes do efeito, o Actions não entrega e o delegado não sai', async (t) => {
  const casa = await novaCasa(t)
  const actions = await despacharPeloActions(casa, '20261227-100500-bbbb', { politicaNoEfeito: 'sempre' })
  assert.deepEqual(actions.momentos, ['despacho', 'antes-do-efeito'], 'a segunda consulta é imediatamente antes da entrega')
  assert.equal(actions.entregas.length, 0, 'nada chegou à sessão')
  assert.equal(actions.pedidos.length, 0, 'nenhum pedido gravado para entregar')
  assert.equal(actions.estado, 'bloqueada', 'a demanda espera o dono, visível na tela')
  assert.match(actions.eventos.at(-1).nota, /^autoridade negou imediatamente antes da entrega: consulta consulta-[0-9a-f-]{36} \(sem-concessao-registrada\)/)
  assert.equal(actions.recibos[0].estado, 'recusado')
  assert.match(actions.recibos[0].detalhe, /antes do efeito: consulta consulta-[0-9a-f-]{36} negar\/sem-concessao-registrada/)

  // A política respeita o registro: com a consulta permitida, a mesma demanda é entregue.
  const permitida = await despacharPeloActions(casa, '20261227-100600-cccc', {
    politicaNoEfeito: 'sempre',
    consultar: (pedido) => ({ consulta: { ...pedido }, decisao: { consultaId: `consulta-${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`, resultado: 'permitir', motivo: 'dono-direto-verificado', concessao: null, avaliadoEm: new Date().toISOString(), validaAte: null } })
  })
  assert.deepEqual([permitida.entregas.length, permitida.estado], [1, 'enviada'])

  await turnoAberto(casa, 'sessao-au03-sempre')
  const pedido = solicitacaoDoTurno('sessao-au03-sempre', 'sempre')
  const erro = await porta.criarSolicitacaoDelegacao(casa, pedido, { politicaNoEfeito: 'sempre' }).then(() => null, (e) => e)
  assert.ok(erro, 'o despacho negado não volta como pronto para sair')
  assert.equal(erro.code, porta.ERRO_DELEGACAO_NEGADA_NO_EFEITO)
  assert.ok(porta.ERRO_DELEGACAO_NEGADA_NO_EFEITO, 'o código do erro é exportado')
  assert.deepEqual([erro.autoridade.antesDoEfeito.momento, erro.autoridade.antesDoEfeito.resultado, erro.autoridade.antesDoEfeito.motivo],
    ['antes-do-efeito', 'negar', 'sem-concessao-registrada'])
  assert.equal(await estadoDaDelegacao(casa, erro.delegationId), 'prepared', 'sem efeito: a delegação fica preparada, nunca entregue')
  // De novo, pela mesma chave: a mesma delegação, consultada de novo (nenhuma decisão guardada).
  const outra = await porta.criarSolicitacaoDelegacao(casa, pedido, { politicaNoEfeito: 'sempre' }).then(() => null, (e) => e)
  assert.equal(outra?.delegationId, erro.delegationId)
  assert.notEqual(outra.autoridade.antesDoEfeito.consultaId, erro.autoridade.antesDoEfeito.consultaId)

  const autocorrecao = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDaAutocorrecao('sessao-au03-sempre', 'sempre'), { politicaNoEfeito: 'sempre' })
    .then(() => null, (e) => e)
  assert.deepEqual([autocorrecao?.code, autocorrecao?.autoridade.antesDoEfeito.motivo], [porta.ERRO_DELEGACAO_NEGADA_NO_EFEITO, 'sem-concessao-registrada'],
    'sem concessão de rotina vigente (a casa real não tem nenhuma), a autocorreção de falhas e melhorias para inteira')
})

test('AU-03 impacto: com o registro mais completo que a casa sabe gravar, o Actions e a delegação do turno seguem negados; com sempre, só a autocorreção com concessão de rotina vigente e a leitura saem', async (t) => {
  const casa = await novaCasa(t)
  const id = '20261227-101000-dddd'
  await registroMaisCompleto(casa, id)
  const actions = await despacharPeloActions(casa, id, { politicaNoEfeito: 'sempre' })
  assert.deepEqual([actions.entregas.length, actions.estado], [0, 'bloqueada'])
  assert.match(actions.recibos[0].detalhe, /negar\/fora-do-escopo/, 'o comando do dono exige geração de missão; a do Actions é de despacho')

  await turnoAberto(casa, 'sessao-au03-completo')
  const delegado = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDoTurno('sessao-au03-completo', 'completo'), { politicaNoEfeito: 'sempre' })
    .then(() => null, (e) => e)
  assert.deepEqual([delegado?.code, delegado?.autoridade.antesDoEfeito.motivo], [porta.ERRO_DELEGACAO_NEGADA_NO_EFEITO, 'fora-do-escopo'])

  // A única porta que o registro abre: a autocorreção permanente é rotina, e a concessão de rotina
  // vigente (EN2.5; em produção só existe a proposta, e promover é decisão do dono) a cobre.
  const autocorrecao = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDaAutocorrecao('sessao-au03-completo', 'completo'), { politicaNoEfeito: 'sempre' })
  assert.deepEqual([autocorrecao.dispatchRequired, autocorrecao.authority.effectConsultation.resultado, autocorrecao.authority.effectConsultation.motivo],
    [true, 'permitir', 'concessao-vigente'], 'com concessão de rotina vigente, a autocorreção segue mesmo com sempre')

  const leitura = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDoTurno('sessao-au03-completo', 'leitura', ['read']), { politicaNoEfeito: 'sempre' })
  assert.deepEqual([leitura.dispatchRequired, leitura.authority.effectConsultation.resultado, leitura.authority.effectConsultation.motivo],
    [true, 'permitir', 'leitura-sem-efeito'], 'o diagnóstico só de leitura segue')
})

test('AU-03 alternativa de menor impacto, política risco: Actions e autocorreção (B1) seguem com o negar gravado; só a delegação acima de B1 ou com fronteira para', async (t) => {
  const casa = await novaCasa(t)
  const actions = await despacharPeloActions(casa, '20261227-101500-eeee', { politicaNoEfeito: 'risco' })
  assert.deepEqual(actions.momentos, ['despacho', 'antes-do-efeito'])
  assert.deepEqual([actions.entregas.length, actions.estado], [1, 'enviada'], 'o Actions é sempre B1: risco não para a ponte')

  await turnoAberto(casa, 'sessao-au03-risco')
  const b1 = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDoTurno('sessao-au03-risco', 'b1', ['read', 'execute', 'write']), { politicaNoEfeito: 'risco' })
  assert.deepEqual([b1.dispatchRequired, b1.authority.effectConsultation.resultado, b1.authority.enforcement], [true, 'negar', 'fail-closed-at-effect:risco'])
  const autocorrecao = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDaAutocorrecao('sessao-au03-risco', 'risco'), { politicaNoEfeito: 'risco' })
  assert.equal(autocorrecao.dispatchRequired, true)

  const publicar = await porta.criarSolicitacaoDelegacao(casa, solicitacaoDoTurno('sessao-au03-risco', 'publicar', ['read', 'remote-write']), { politicaNoEfeito: 'risco' })
    .then(() => null, (e) => e)
  assert.equal(publicar?.code, porta.ERRO_DELEGACAO_NEGADA_NO_EFEITO, 'escrita remota (classe C, fronteira de publicação) para')
  assert.equal(await estadoDaDelegacao(casa, publicar.delegationId), 'prepared')
})

test('AU-03 política fora do contrato recusa antes de qualquer efeito; o predicado falha fechado', async (t) => {
  const casa = await novaCasa(t)
  assert.throws(() => criarCarteiro({ chamar: async () => ({}), agentes: () => [], sessoes: () => [], politicaNoEfeito: 'talvez' }), /Politica do efeito fora do contrato/)
  await turnoAberto(casa, 'sessao-au03-fora')
  await assert.rejects(porta.criarSolicitacaoDelegacao(casa, solicitacaoDoTurno('sessao-au03-fora', 'fora'), { politicaNoEfeito: 'talvez' }), /Politica do efeito fora do contrato/)
  assert.deepEqual((await lerCicloOperacional(casa)).delegations, [], 'nada foi preparado')

  const b1 = { classe: 'B1', operacao: 'x', fronteiras: [] }
  const c = { classe: 'C', operacao: 'x', fronteiras: ['external-publication'] }
  const negar = { decisao: { resultado: 'negar' } }
  const permitir = { decisao: { resultado: 'permitir' } }
  assert.equal(autoridade.POLITICA_NO_EFEITO_PADRAO, 'registro')
  // Quem decide se há consulta antes do efeito é o nome da política, não o padrão: com o padrão trocado
  // para `sempre`, a consulta tem que existir (rodada 2: comparar com o padrão a desligava).
  assert.deepEqual(['registro', 'risco', 'sempre'].map((p) => autoridade.exigeConsultaNoEfeito(p)), [false, true, true])
  assert.throws(() => autoridade.exigeConsultaNoEfeito('talvez'), /Politica do efeito fora do contrato/)
  assert.deepEqual(
    [
      autoridade.bloqueiaNoEfeito('registro', { efeito: c, resultado: negar }),
      autoridade.bloqueiaNoEfeito('sempre', { efeito: b1, resultado: negar }),
      autoridade.bloqueiaNoEfeito('sempre', { efeito: b1, resultado: permitir }),
      autoridade.bloqueiaNoEfeito('sempre', { efeito: b1, resultado: null }),
      autoridade.bloqueiaNoEfeito('risco', { efeito: b1, resultado: negar }),
      autoridade.bloqueiaNoEfeito('risco', { efeito: c, resultado: negar }),
      autoridade.bloqueiaNoEfeito('risco', { efeito: c, resultado: permitir }),
      autoridade.bloqueiaNoEfeito('risco', { efeito: undefined, resultado: null })
    ],
    [false, true, false, true, false, true, false, true]
  )
})
