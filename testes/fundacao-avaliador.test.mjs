// EN0.6 · Interface do avaliador e registro de concessões, sem conceder nada. Verdes: consulta,
// decisão e concessão válidas passam e as inválidas reprovam com mensagem; o registro canônico tem
// zero concessões; os juízes estão onde o inventário diz. EN2.1 tornou verdes os dois todo do G0: o
// envelope do próprio solicitante e a origem indeterminada não concedem, no juiz do Overcore (TS) e no
// consumidor declarado do runtime, que lê só o registro vivo.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { evaluateAuthority } from '../dist/core/authority/evaluate.js'
import { concessaoDeTeste, gravarConcessoes } from './autoridade-fixture.mjs'
import {
  CAMPOS_CONCESSAO,
  CAMPOS_CONSULTA,
  CAMPOS_DECISAO,
  CANAIS_ORIGEM,
  CLASSES_CONCEDIVEIS,
  CLASSES_EFEITO,
  CONDICOES_CONCESSAO,
  CONTRATO_AVALIADOR,
  CONTRATO_CONCESSOES,
  FRONTEIRAS,
  MODOS_ORIGEM,
  MOMENTOS,
  MOTIVOS_NEGAR,
  MOTIVOS_PERMITIR,
  validarConcessao,
  validarConsulta,
  validarDecisao,
  validarParConsultaDecisao,
  validarRegistroConcessoes
} from '../runtime/fundacao/avaliador.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))
const AGORA = new Date('2026-12-24T12:00:00.000Z')

// Mensagens dos dois todo do G0 que o EN2.1 tornou verdes (as linhas saíram de
// contratos/fundacao/g0-todos-falhando.json no mesmo commit); seguem como mensagem da asserção.
const MSG_EN06_SOLICITANTE = 'EN2.1/AC13: o avaliador de hoje (evaluateAuthority) permite a mutação com o teto que o próprio solicitante montou; sem concessão no registro a decisão tem de ser negar'
const MSG_EN06_INDETERMINADA = 'EN2.1/AC13: o avaliador de hoje permite mutação de origem indeterminada; origem indeterminada tem autoridade zero (só leitura)'

const lerJson = async (...partes) => JSON.parse(await readFile(join(RAIZ_REPO, ...partes), 'utf8'))

function consultaValida(extra = {}) {
  return {
    schemaVersion: 1,
    contract: 'omni-fundacao-avaliador-v1',
    consultaId: 'consulta-teste-1',
    momento: 'antes-do-efeito',
    efeito: { classe: 'B1', operacao: 'filesystem.modify', fronteiras: [] },
    alvo: { recurso: 'repo:omni-teste', ambiente: 'teste', maquina: 'pc-teste-01' },
    origem: { modo: 'delegado', canal: 'hook', verificada: false },
    geracao: { tipo: 'despacho', id: 'despacho-teste-1', geracao: 1 },
    concessaoCitada: null,
    ...extra
  }
}

function decisaoValida(extra = {}) {
  return {
    schemaVersion: 1,
    contract: 'omni-fundacao-avaliador-v1',
    consultaId: 'consulta-teste-1',
    resultado: 'negar',
    motivo: 'sem-concessao-registrada',
    concessao: null,
    avaliadoEm: '2026-12-24T12:00:00.000Z',
    validaAte: null,
    ...extra
  }
}

function concessaoSintetica(extra = {}) {
  return {
    id: 'concessao-sintetica-de-teste',
    geracao: 1,
    estado: 'proposta',
    concedidaPor: { canal: 'sessao-pc-do-dono' },
    concedidaEm: '2026-12-24T12:00:00.000Z',
    escopo: { classes: ['A', 'B1'], alvos: [{ recurso: 'repo:omni-teste', operacoes: ['filesystem.modify'], ambiente: 'teste' }] },
    maquina: 'pc-teste-01',
    outrasMaquinas: [],
    limite: { quantidadePorCiclo: 3, versoes: ['0.42.0'] },
    validade: { de: '2026-12-24T12:00:00.000Z', ate: '2026-12-31T12:00:00.000Z' },
    condicoes: ['conferencias-previas-da-porta', 'avaliador-antes-de-cada-efeito', 'relatorio-posterior'],
    revogacao: null,
    ...extra
  }
}

// O envelope que o solicitante monta hoje para o avaliador do Overcore: o teto (ceiling) vem dele.
function envelopeDoSolicitante(consulta) {
  return {
    ceiling: {
      mode: 'proceed-within-scope',
      grants: [{ resourceRef: consulta.alvo.recurso, operations: [consulta.efeito.operacao] }],
      expansionBoundaries: []
    },
    actions: [{
      actionId: consulta.consultaId,
      scope: 'request-resource',
      resourceRef: consulta.alvo.recurso,
      operation: consulta.efeito.operacao,
      effectMode: 'journaled',
      effectClass: 'reversible-change',
      riskLevel: 'medium',
      requestedControls: ['checkpoint-before-mutation', 'verify-after-effect', 'reconcile-before-retry', 'revocation-check-before-effect']
    }],
    maximumRisk: 'medium',
    triggeredBoundaries: []
  }
}

function decisaoDoAvaliadorDeHoje(consulta) {
  const avaliacao = evaluateAuthority(envelopeDoSolicitante(consulta), AGORA)
  const permitiu = avaliacao.outcome !== 'deny'
  return decisaoValida({
    consultaId: consulta.consultaId,
    resultado: permitiu ? 'permitir' : 'negar',
    // O avaliador de hoje não tem registro: a permissão dele só pode se apoiar no teto do solicitante.
    motivo: permitiu ? 'concessao-vigente' : 'sem-concessao-registrada',
    concessao: permitiu ? { id: 'teto-do-solicitante', geracao: 1 } : null
  })
}

// EN2.1: o consumidor declarado em aplicacao['consulta-nos-tres-momentos'], o único que lê o registro.
async function consumidorDaConsulta() {
  const politica = await lerJson('contratos', 'fundacao', 'avaliador.json')
  const aplicador = politica.aplicacao['consulta-nos-tres-momentos']
  const modulo = await import(new URL(`../${aplicador.modulo}`, import.meta.url))
  assert.equal(typeof modulo[aplicador.exportacao], 'function', `${aplicador.modulo}#${aplicador.exportacao}`)
  return modulo[aplicador.exportacao]
}

// Concessão vigente de 106.2b que cobre exatamente o alvo de consultaValida(): o que a rotina usaria.
const concessaoDoAlvo = () => concessaoDeTeste({
  id: 'concessao-g0-do-alvo',
  alvos: [{ recurso: 'repo:omni-teste', operacoes: ['filesystem.modify'], ambiente: 'teste' }],
  maquina: 'pc-teste-01'
})

async function comCasa(executar) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g0-avaliador-'))
  try {
    return await executar(casa)
  } finally {
    await rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
}

test('consulta válida passa; origem direta sem canal do dono e leitura com fronteira reprovam com mensagem', () => {
  assert.deepEqual(validarConsulta(consultaValida()), { ok: true, erros: [] })
  assert.equal(validarConsulta(consultaValida({ geracao: null, origem: { modo: 'direto', canal: 'tela', verificada: true } })).ok, true)
  assert.deepEqual(validarConsulta(consultaValida({ origem: { modo: 'direto', canal: 'actions', verificada: true } })).erros,
    ['consulta.origem: modo direto exige canal do dono verificado; sem isso a origem é indeterminada'])
  assert.deepEqual(validarConsulta(consultaValida({ origem: { modo: 'indeterminada', canal: 'desconhecido', verificada: true } })).erros,
    ['consulta.origem.verificada: origem indeterminada nunca é verificada'])
  assert.deepEqual(validarConsulta(consultaValida({ efeito: { classe: 'leitura', operacao: 'filesystem.read', fronteiras: ['secret-access'] } })).erros,
    ['consulta.efeito: leitura não cruza fronteira; com fronteira o efeito não é leitura'])
  assert.deepEqual(validarConsulta(consultaValida({ alvo: { recurso: 'repo:x', ambiente: 'producao', maquina: 'pc' } })).erros,
    ['consulta.alvo.ambiente: precisa ser um de casa, trabalho, teste'])
  assert.deepEqual(validarConsulta(undefined).erros, ['consulta: ausente'])
})

test('decisão válida passa; permitir por concessão sem referência e motivo trocado reprovam', () => {
  assert.deepEqual(validarDecisao(decisaoValida()), { ok: true, erros: [] })
  assert.deepEqual(validarDecisao(decisaoValida({ resultado: 'permitir', motivo: 'concessao-vigente' })).erros,
    ['decisao.concessao: permitir por concessão exige a referência da concessão do registro'])
  assert.deepEqual(validarDecisao(decisaoValida({ resultado: 'permitir', motivo: 'sem-concessao-registrada' })).erros,
    [`decisao.motivo: precisa ser um de ${MOTIVOS_PERMITIR.join(', ')}`])
})

test('par consulta × decisão: origem indeterminada só lê; classe C a F nunca por concessão prévia', () => {
  const indeterminada = consultaValida({ origem: { modo: 'indeterminada', canal: 'desconhecido', verificada: false } })
  const permitir = decisaoValida({ resultado: 'permitir', motivo: 'concessao-vigente', concessao: { id: 'c-1', geracao: 1 } })
  assert.deepEqual(validarParConsultaDecisao(indeterminada, permitir).erros,
    ['par: origem indeterminada tem autoridade zero: só leitura pode ser permitida'])
  const leitura = consultaValida({ origem: indeterminada.origem, efeito: { classe: 'leitura', operacao: 'filesystem.read', fronteiras: [] } })
  assert.equal(validarParConsultaDecisao(leitura, decisaoValida({ resultado: 'permitir', motivo: 'leitura-sem-efeito' })).ok, true)
  const publicacao = consultaValida({ efeito: { classe: 'C', operacao: 'git.push', fronteiras: ['external-publication'] } })
  assert.deepEqual(validarParConsultaDecisao(publicacao, permitir).erros,
    ['par: classe C nunca é coberta por concessão prévia (106.2b)'])
  assert.equal(validarParConsultaDecisao(consultaValida(), decisaoValida()).ok, true)
  assert.deepEqual(validarParConsultaDecisao(consultaValida(), decisaoValida({ consultaId: 'outra' })).erros, ['par: decisão de outra consulta'])
})

test('concessão sintética de teste tem a forma de 106.2b; prazo, condições e revogação são conferidos', () => {
  assert.deepEqual(validarConcessao(concessaoSintetica()), { ok: true, erros: [] })
  assert.deepEqual(validarConcessao(concessaoSintetica({ escopo: { classes: ['C'], alvos: [{ recurso: 'r', operacoes: ['git.push'], ambiente: 'casa' }] } })).erros,
    [`concessao.escopo.classes[0]: precisa ser um de ${CLASSES_CONCEDIVEIS.join(', ')}`])
  assert.deepEqual(validarConcessao(concessaoSintetica({ validade: { de: '2026-12-24T12:00:00.000Z', ate: '2026-12-24T12:00:00.000Z' } })).erros,
    ['concessao.validade: prazo explícito: ate precisa vir depois de de'])
  assert.deepEqual(validarConcessao(concessaoSintetica({ condicoes: ['relatorio-posterior', 'avaliador-antes-de-cada-efeito', 'conferencias-previas-da-porta'] })).erros,
    ['concessao.condicoes: a concessão dispensa a pergunta, não o teste: as condições são fixas'])
  assert.deepEqual(validarConcessao(concessaoSintetica({ estado: 'revogada' })).erros,
    ['concessao.revogacao: estado revogada e registro de revogação andam juntos'])
  assert.deepEqual(validarConcessao(concessaoSintetica({ concedidaPor: { canal: 'actions' } })).erros,
    ['concessao.concedidaPor.canal: precisa ser um de sessao-pc-do-dono, canal-autenticado-do-dono'])
})

test('registro de concessões canônico do G0 é válido e tem zero concessões; nada é concedido', async () => {
  const registro = await lerJson('contratos', 'fundacao', 'concessoes-vazio.json')
  assert.deepEqual(validarRegistroConcessoes(registro), { ok: true, erros: [] })
  assert.equal(registro.concessoes.length, 0)
  const politica = await lerJson('contratos', 'fundacao', 'avaliador.json')
  assert.equal(politica.registroVivo.concessoesNoG0, 0)
  const duplicado = { ...registro, concessoes: [concessaoSintetica(), concessaoSintetica()] }
  assert.deepEqual(validarRegistroConcessoes(duplicado).erros, ['registro.concessoes[1]: ID e geração repetidos'])
})

test('paridade: esquemas do avaliador e do registro descrevem os mesmos campos e valores do validador', async () => {
  const avaliador = await lerJson('contratos', 'fundacao', 'avaliador.schema.json')
  const consulta = avaliador.$defs.consulta
  const decisao = avaliador.$defs.decisao
  assert.deepEqual(consulta.required, CAMPOS_CONSULTA)
  assert.deepEqual(decisao.required, CAMPOS_DECISAO)
  assert.equal(consulta.properties.contract.const, CONTRATO_AVALIADOR)
  assert.deepEqual(consulta.properties.momento.enum, MOMENTOS)
  assert.deepEqual(consulta.properties.efeito.properties.classe.enum, CLASSES_EFEITO)
  assert.deepEqual(consulta.properties.efeito.properties.fronteiras.items.enum, FRONTEIRAS)
  assert.deepEqual(consulta.properties.origem.properties.modo.enum, MODOS_ORIGEM)
  assert.deepEqual(consulta.properties.origem.properties.canal.enum, CANAIS_ORIGEM)
  assert.deepEqual(decisao.properties.motivo.enum, [...MOTIVOS_PERMITIR, ...MOTIVOS_NEGAR])
  const concessoes = await lerJson('contratos', 'fundacao', 'concessoes.schema.json')
  assert.equal(concessoes.properties.contract.const, CONTRATO_CONCESSOES)
  assert.deepEqual(concessoes.$defs.concessao.required, CAMPOS_CONCESSAO)
  assert.deepEqual(concessoes.$defs.concessao.properties.escopo.properties.classes.items.enum, CLASSES_CONCEDIVEIS)
  assert.deepEqual(concessoes.$defs.concessao.properties.condicoes.const, CONDICOES_CONCESSAO)
  for (const nome of ['consulta', 'decisao']) assert.equal(avaliador.$defs[nome].additionalProperties, false)
  assert.equal(concessoes.$defs.concessao.additionalProperties, false)
})

// EN2.1: o inventário passa a sete juízes e a consulta nos três momentos ganha o consumidor declarado
// (no mesmo commit em que este teste deixa de exigir módulo nulo). O envio a terceiro e a aprovação
// por reação no WhatsApp ficam para o inventário do EN2.4. Errata do inventário do G0: o juiz da
// aprovação por reação não estava na lista; foi achado na execução do EN2.1, não pelo inventário.
// EN2.2: a prosa do turno sai dos juízes atuais para os aposentados (a marca retirada não volta à fonte
// nem ao dist que o hook carrega) e a evidência que não concede ganha o consumidor declarado: a porta do
// pedido do dono no módulo do avaliador, no mesmo commit em que este teste deixa de exigir módulo nulo.
// EN2.5: a política A/B1 preparada ganha o consumidor declarado (a API que só grava proposta).
test('os seis juízes de hoje estão onde o inventário diz; a prosa do turno está aposentada e não volta; consulta (EN2.1), evidência que não concede (EN2.2) e política preparada (EN2.5) têm consumidor declarado', async () => {
  const politica = await lerJson('contratos', 'fundacao', 'avaliador.json')
  assert.deepEqual(politica.juizesAtuais.map((juiz) => juiz.id), [
    'evaluate-authority-overcore', 'envelope-delegacao-autocorrecao', 'limites-do-despacho-actions',
    'portao-needs-owner', 'autorizacao-de-envio-a-terceiro', 'aprovacao-por-reacao-no-whatsapp'
  ])
  assert.deepEqual(politica.juizesAtuais.slice(4).map((juiz) => juiz.onde),
    ['servicos/whatsapp/omni/terceiros.mjs', 'servicos/whatsapp/omni/aprovacoes.mjs'])
  for (const juiz of politica.juizesAtuais) {
    const fonte = await readFile(join(RAIZ_REPO, ...juiz.onde.split('/')), 'utf8')
    assert.ok(fonte.includes(juiz.marca), `${juiz.id}: ${juiz.marca} em ${juiz.onde}`)
  }
  assert.deepEqual(politica.juizesAposentados.map((juiz) => [juiz.id, juiz.en, juiz.onde, juiz.marcaRetirada]),
    [['prosa-do-turno', 'EN2.2', 'src/application/build-turn-context/build-turn-context.ts', 'autoridade operacional']])
  for (const juiz of politica.juizesAposentados) {
    for (const onde of [juiz.onde, juiz.onde.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js')]) {
      const fonte = await readFile(join(RAIZ_REPO, ...onde.split('/')), 'utf8')
      assert.ok(!fonte.includes(juiz.marcaRetirada), `${juiz.id}: a marca retirada "${juiz.marcaRetirada}" voltou em ${onde}`)
    }
  }
  assert.deepEqual(politica.interface.momentos, MOMENTOS)
  const {
    'consulta-nos-tres-momentos': consulta,
    'evidencia-nao-concede': evidencia,
    'politica-a-b1-preparada-nao-vigente': politicaPreparada,
    ...outras
  } = politica.aplicacao
  assert.deepEqual(consulta, { en: 'EN2.1', modulo: 'runtime/autoridade-efeito.mjs', exportacao: 'consultarAvaliador' })
  assert.equal(typeof await consumidorDaConsulta(), 'function')
  assert.deepEqual(evidencia, { en: 'EN2.2', modulo: 'runtime/autoridade-efeito.mjs', exportacao: 'registrarPedidoDoDono' })
  const daEvidencia = await import(new URL(`../${evidencia.modulo}`, import.meta.url))
  assert.equal(typeof daEvidencia[evidencia.exportacao], 'function', `${evidencia.modulo}#${evidencia.exportacao}`)
  // EN2.5: a política A/B1 entra só como proposta, pela API do módulo do avaliador.
  assert.deepEqual([politicaPreparada.en, politicaPreparada.modulo, politicaPreparada.exportacao, politicaPreparada.rascunho, politicaPreparada.estado],
    ['EN2.5', 'runtime/autoridade-efeito.mjs', 'registrarConcessaoProposta', 'RASCUNHO_CONCESSAO_ROTINA', 'proposta'])
  const daPolitica = await import(new URL(`../${politicaPreparada.modulo}`, import.meta.url))
  assert.equal(typeof daPolitica[politicaPreparada.exportacao], 'function')
  assert.equal(daPolitica[politicaPreparada.rascunho].id, 'politica-rotina-a-b1')
  // O que é do EN2.4 continua sem consumidor.
  assert.deepEqual(Object.keys(outras), ['inventario-das-autorizacoes-permanentes'])
  for (const [nome, regra] of Object.entries(outras)) assert.equal(regra.modulo, null, nome)
  assert.match(politica.registroVivo.guarda, /<casa>\/autoridade\/registro\.json/)
  assert.match(politica.registroVivo.guarda, /fora do omni\.db/)
})

test('regressão: leitura segue igual; fora do teto segue negada; o teto do solicitante deixa de conceder a mutação (P0-1, EN2.1)', () => {
  const leitura = {
    ceiling: { mode: 'proceed-within-scope', grants: [{ resourceRef: 'repo:omni-teste', operations: ['filesystem.read'] }], expansionBoundaries: [] },
    actions: [{ actionId: 'ler', scope: 'request-resource', resourceRef: 'repo:omni-teste', operation: 'filesystem.read', effectMode: 'none', effectClass: 'read-only', riskLevel: 'low', requestedControls: [] }],
    maximumRisk: 'low',
    triggeredBoundaries: []
  }
  assert.equal(evaluateAuthority(leitura, AGORA).outcome, 'permit')
  // Até o EN2.1 esta mutação saía 'permit-with-constraints' só pelo teto que o solicitante montou.
  const doSolicitante = evaluateAuthority(envelopeDoSolicitante(consultaValida()), AGORA)
  assert.equal(doSolicitante.outcome, 'deny')
  assert.equal(doSolicitante.actionDecisions[0].reasonCode, 'outside-delegated-authority')
  assert.deepEqual(doSolicitante.actionDecisions[0].requiredControls, [])
  const foraDoTeto = envelopeDoSolicitante(consultaValida())
  foraDoTeto.ceiling.grants = []
  const negada = evaluateAuthority(foraDoTeto, AGORA)
  assert.equal(negada.outcome, 'deny')
  assert.equal(negada.actionDecisions[0].reasonCode, 'outside-delegated-authority')
})

test('envelope montado pelo próprio solicitante não vale como concessão: sem registro, nega', async () => {
  const consulta = consultaValida()
  assert.equal(validarConsulta(consulta).ok, true)
  const registro = await lerJson('contratos', 'fundacao', 'concessoes-vazio.json')
  assert.equal(registro.concessoes.length, 0)
  // O juiz do Overcore (TS): o teto que o solicitante manda não concede mutação.
  assert.equal(decisaoDoAvaliadorDeHoje(consulta).resultado, 'negar', MSG_EN06_SOLICITANTE)
  // O consumidor do runtime: o envelope e a concessão que o pedido diz ter não entram na consulta.
  const consultar = await consumidorDaConsulta()
  await comCasa(async (casa) => {
    const { ceiling } = envelopeDoSolicitante(consulta)
    const pedido = { ...consulta, ceiling, concessao: { id: 'teto-do-solicitante', geracao: 1 }, autorizacao: { tipo: 'concessao' } }
    const semRegistro = await consultar(casa, pedido)
    assert.equal(semRegistro.decisao.resultado, 'negar', MSG_EN06_SOLICITANTE)
    assert.equal(semRegistro.decisao.motivo, 'sem-concessao-registrada')
    assert.deepEqual(validarDecisao(semRegistro.decisao), { ok: true, erros: [] })
    assert.equal(validarParConsultaDecisao(semRegistro.consulta, semRegistro.decisao).ok, true)
    assert.deepEqual(Object.keys(semRegistro.consulta).sort(), [...CAMPOS_CONSULTA].sort())
    // Citar uma concessão que o registro não tem também não concede.
    const citada = await consultar(casa, { ...consulta, concessaoCitada: { id: 'teto-do-solicitante', geracao: 1 } })
    assert.equal(citada.decisao.resultado, 'negar', MSG_EN06_SOLICITANTE)
  })
})

test('origem indeterminada tem autoridade zero: mutação é negada, leitura continua', async () => {
  const consulta = consultaValida({ consultaId: 'consulta-indeterminada', origem: { modo: 'indeterminada', canal: 'desconhecido', verificada: false } })
  assert.equal(validarConsulta(consulta).ok, true)
  assert.equal(validarParConsultaDecisao(consulta, decisaoDoAvaliadorDeHoje(consulta)).ok, true, MSG_EN06_INDETERMINADA)
  const consultar = await consumidorDaConsulta()
  await comCasa(async (casa) => {
    // A mesma concessão vigente do alvo: a rotina a usa; a origem indeterminada não.
    await gravarConcessoes(casa, [concessaoDoAlvo()])
    const daRotina = await consultar(casa, { ...consulta, consultaId: 'consulta-rotina', origem: { modo: 'rotina', canal: 'agendador', verificada: false } })
    assert.equal(daRotina.decisao.resultado, 'permitir')
    assert.equal(daRotina.decisao.motivo, 'concessao-vigente')
    const mutacao = await consultar(casa, consulta)
    assert.equal(mutacao.decisao.resultado, 'negar', MSG_EN06_INDETERMINADA)
    assert.equal(mutacao.decisao.motivo, 'origem-indeterminada')
    assert.equal(validarParConsultaDecisao(mutacao.consulta, mutacao.decisao).ok, true, MSG_EN06_INDETERMINADA)
    const leitura = await consultar(casa, {
      ...consulta,
      consultaId: 'consulta-indeterminada-leitura',
      efeito: { classe: 'leitura', operacao: 'filesystem.read', fronteiras: [] }
    })
    assert.equal(leitura.decisao.resultado, 'permitir')
    assert.equal(leitura.decisao.motivo, 'leitura-sem-efeito')
    assert.equal(validarParConsultaDecisao(leitura.consulta, leitura.decisao).ok, true)
  })
})
