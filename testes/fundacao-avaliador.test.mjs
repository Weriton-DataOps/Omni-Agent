// EN0.6 · Interface do avaliador e registro de concessões, sem conceder nada. Verdes: consulta,
// decisão e concessão válidas passam e as inválidas reprovam com mensagem; o registro canônico tem
// zero concessões; o avaliador de hoje responde igual; os cinco juízes estão onde o inventário diz.
// Todo: o avaliador de hoje ainda aceita o envelope do próprio solicitante e a origem indeterminada.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { evaluateAuthority } from '../dist/core/authority/evaluate.js'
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

// Mensagens exatas registradas em contratos/fundacao/g0-todos-falhando.json.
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

test('os cinco juízes de hoje estão onde o inventário diz (nada é unificado no G0)', async () => {
  const politica = await lerJson('contratos', 'fundacao', 'avaliador.json')
  assert.equal(politica.juizesAtuais.length, 5)
  for (const juiz of politica.juizesAtuais) {
    const fonte = await readFile(join(RAIZ_REPO, ...juiz.onde.split('/')), 'utf8')
    assert.ok(fonte.includes(juiz.marca), `${juiz.id}: ${juiz.marca} em ${juiz.onde}`)
  }
  assert.deepEqual(politica.interface.momentos, MOMENTOS)
  for (const regra of Object.values(politica.aplicacao)) assert.equal(regra.modulo, null)
})

test('regressão: o avaliador de hoje responde igual; o registro vazio não muda decisão nenhuma', () => {
  const leitura = {
    ceiling: { mode: 'proceed-within-scope', grants: [{ resourceRef: 'repo:omni-teste', operations: ['filesystem.read'] }], expansionBoundaries: [] },
    actions: [{ actionId: 'ler', scope: 'request-resource', resourceRef: 'repo:omni-teste', operation: 'filesystem.read', effectMode: 'none', effectClass: 'read-only', riskLevel: 'low', requestedControls: [] }],
    maximumRisk: 'low',
    triggeredBoundaries: []
  }
  assert.equal(evaluateAuthority(leitura, AGORA).outcome, 'permit')
  assert.equal(evaluateAuthority(envelopeDoSolicitante(consultaValida()), AGORA).outcome, 'permit-with-constraints')
  const foraDoTeto = envelopeDoSolicitante(consultaValida())
  foraDoTeto.ceiling.grants = []
  const negada = evaluateAuthority(foraDoTeto, AGORA)
  assert.equal(negada.outcome, 'deny')
  assert.equal(negada.actionDecisions[0].reasonCode, 'outside-delegated-authority')
})

test('envelope montado pelo próprio solicitante não vale como concessão: sem registro, nega', {
  todo: 'EN2.1 · AC13 — o avaliador único passa a ler só o registro de concessões'
}, async () => {
  const consulta = consultaValida()
  assert.equal(validarConsulta(consulta).ok, true)
  const registro = await lerJson('contratos', 'fundacao', 'concessoes-vazio.json')
  assert.equal(registro.concessoes.length, 0)
  assert.equal(decisaoDoAvaliadorDeHoje(consulta).resultado, 'negar', MSG_EN06_SOLICITANTE)
})

test('origem indeterminada tem autoridade zero: mutação é negada, leitura continua', {
  todo: 'EN2.1 · AC13 — prova nos quatro modos (direto, delegado, rotina, indeterminada)'
}, () => {
  const consulta = consultaValida({ consultaId: 'consulta-indeterminada', origem: { modo: 'indeterminada', canal: 'desconhecido', verificada: false } })
  assert.equal(validarConsulta(consulta).ok, true)
  assert.equal(validarParConsultaDecisao(consulta, decisaoDoAvaliadorDeHoje(consulta)).ok, true, MSG_EN06_INDETERMINADA)
})
