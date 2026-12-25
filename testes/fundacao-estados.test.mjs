// EN0.5 · Contrato de estados com dono e validade; terminal como invariante. Verdes: a tabela é
// coerente, o validador puro decide e recusa com motivo, o JSON canônico e o módulo são o mesmo
// contrato. Consumidores: a ponte (EN1.3) e a porta de ativação (EN4.2, runtime/porta-ativacao.mjs).
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { corpoComentario, marcar, plano } from '../runtime/actions/ponte/rick.mjs'
import {
  APLICACAO,
  CAMPOS_TRANSICAO,
  CONTRATO_ESTADOS,
  ESTADOS,
  EXIGENCIAS,
  GATILHOS,
  LEGADO,
  NOMES_ESTADOS,
  ORIGENS,
  ORIGENS_POR_GATILHO,
  PERFIS,
  TERMINAIS,
  TRANSICOES,
  VALIDADES,
  decidirTransicao,
  documentoDoContrato,
  estadoCanonico,
  transicaoPermitida,
  validarRegistroTransicao
} from '../runtime/fundacao/estados.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))

// Mensagens exatas registradas em contratos/fundacao/g0-todos-falhando.json.
const MSG_EN05_PONTE = 'EN1.3/AC09: a ponte ainda pede responder-execucao para um comentário de agente numa execução concluída; o contrato manda anotar (terminal não regride)'
const MSG_EN05_ATIVACAO = 'EN4.2/AC25: nenhum consumidor aplica a regra ativacao-falha-parcial; falha parcial com ponteiro mudado não tem quem grave ativação incerta em vez de preparado'

const lerJson = async (...partes) => JSON.parse(await readFile(join(RAIZ_REPO, ...partes), 'utf8'))

const atual = (estado, geracao = 1, perfil = 'execucao-actions') => ({ perfil, estado, geracao })

function registroValido(extra = {}) {
  return {
    schemaVersion: 1,
    contract: 'omni-fundacao-transicao-v2',
    entidade: { perfil: 'delegacao', id: 'delegacao-teste-1', geracao: 2 },
    de: 'relatado',
    para: 'verificado',
    gatilho: 'verificacao',
    origem: 'omni',
    gravadoPor: 'runtime/ciclo-operacional.mjs',
    versaoBase: 7,
    motivo: null,
    evidencia: 'leitura-destino-1',
    autorizacao: null,
    efeitos: [],
    chaveIdempotencia: 'delegacao-teste-1/2/verificacao',
    em: '2026-12-24T12:00:00.000Z',
    ...extra
  }
}

test('paridade: contratos/fundacao/estados.json é exatamente o contrato do módulo puro', async () => {
  assert.deepEqual(await lerJson('contratos', 'fundacao', 'estados.json'), JSON.parse(JSON.stringify(documentoDoContrato())))
  assert.equal(documentoDoContrato().contract, CONTRATO_ESTADOS)
})

test('paridade: o esquema do registro de transição e o validador puro têm os mesmos campos e valores', async () => {
  const esquema = await lerJson('contratos', 'fundacao', 'transicao.schema.json')
  assert.deepEqual(esquema.required, CAMPOS_TRANSICAO.obrigatorios)
  assert.deepEqual(Object.keys(esquema.properties).sort(), [...CAMPOS_TRANSICAO.obrigatorios].sort())
  assert.equal(esquema.additionalProperties, false)
  assert.deepEqual(esquema.$defs.estado.enum, NOMES_ESTADOS)
  assert.deepEqual(esquema.properties.gatilho.enum, GATILHOS)
  assert.deepEqual(esquema.properties.origem.enum, ORIGENS)
  assert.deepEqual(esquema.properties.entidade.properties.perfil.enum, Object.keys(PERFIS))
})

test('cada estado tem dono, quem grava, quem confere e validade; terminal vale só na geração', () => {
  for (const nome of NOMES_ESTADOS) {
    const e = ESTADOS[nome]
    for (const campo of ['dono', 'gravadoPor', 'conferidoPor']) assert.ok(e[campo].length > 3, `${nome}.${campo}`)
    assert.ok(VALIDADES.includes(e.validade), `${nome}.validade`)
    assert.equal(e.terminal, e.validade === 'terminal-na-geracao', `${nome}: terminal e validade concordam`)
    assert.notEqual(e.gravadoPor, e.conferidoPor, `${nome}: quem grava não é quem confere`)
  }
  assert.deepEqual(TERMINAIS, ['concluida', 'cancelada', 'falhou'])
  for (const exigido of ['ativacao-incerta', 'degradado', 'nao-verificado', 'preparado', 'aplicado']) {
    assert.ok(NOMES_ESTADOS.includes(exigido), `estado ${exigido} exigido pelo EN0.5`)
  }
})

test('a tabela de transições é fechada: estados, gatilhos e perfis conhecidos; nada sai de terminal', () => {
  const vistas = new Set()
  for (const { de, para, gatilho } of TRANSICOES) {
    assert.ok(NOMES_ESTADOS.includes(de) && NOMES_ESTADOS.includes(para), `${de} -> ${para}`)
    assert.ok(GATILHOS.includes(gatilho), gatilho)
    assert.ok(!TERMINAIS.includes(de), `terminal ${de} não tem saída na tabela (só reabertura com geração nova)`)
    const chave = `${de}|${para}|${gatilho}`
    assert.ok(!vistas.has(chave), `transição repetida ${chave}`)
    vistas.add(chave)
  }
  for (const [perfil, estados] of Object.entries(PERFIS)) {
    for (const e of estados) assert.ok(NOMES_ESTADOS.includes(e), `${perfil}: ${e}`)
  }
  for (const [gatilho, origens] of Object.entries(ORIGENS_POR_GATILHO)) {
    assert.ok(GATILHOS.includes(gatilho))
    assert.ok(origens.every((o) => ORIGENS.includes(o) && o !== 'indeterminada'), gatilho)
  }
  for (const gatilho of Object.keys(EXIGENCIAS)) assert.ok(GATILHOS.includes(gatilho))
  for (const [sistema, mapa] of Object.entries(LEGADO)) {
    for (const [legado, canonico] of Object.entries(mapa)) assert.ok(NOMES_ESTADOS.includes(canonico), `${sistema}.${legado}`)
  }
  assert.equal(estadoCanonico('actions', 'na fila'), 'na-fila')
  assert.equal(estadoCanonico('delegacao', 'archived'), 'nao-verificado')
  assert.equal(estadoCanonico('actions', 'inventado'), null)
})

test('terminal não regride: comentário, resposta e evento tardio sobre concluída viram anotação', () => {
  const concluida = atual('concluida', 3)
  assert.deepEqual(decidirTransicao(concluida, { para: 'na-fila', gatilho: 'comentario', origem: 'comentario-de-agente', geracao: 3 }),
    { decisao: 'anotar', motivo: 'gatilho-so-anota' })
  assert.deepEqual(decidirTransicao(concluida, { para: 'na-fila', gatilho: 'resposta', origem: 'comentario-de-agente', geracao: 3 }),
    { decisao: 'anotar', motivo: 'terminal-nao-regride' })
  assert.deepEqual(decidirTransicao(concluida, { para: 'em-execucao', gatilho: 'assumir', origem: 'ponte', geracao: 3 }),
    { decisao: 'anotar', motivo: 'terminal-nao-regride' })
  assert.deepEqual(decidirTransicao(atual('em-execucao', 3), { para: 'relatado', gatilho: 'relato', origem: 'executor', geracao: 2 }),
    { decisao: 'anotar', motivo: 'evento-de-geracao-antiga' })
  assert.equal(transicaoPermitida('concluida', 'na-fila', 'resposta'), false)
})

test('reabertura só explícita, autorizada, pela tela, reenvio ou portão, e com a geração seguinte', () => {
  const concluida = atual('concluida', 3)
  const pedido = { para: 'na-fila', gatilho: 'reabertura', origem: 'dono-tela', geracao: 3, geracaoNova: 4, autorizacao: 'tela-reenvio-1' }
  assert.deepEqual(decidirTransicao(concluida, pedido), { decisao: 'aplicar', motivo: 'reabertura-com-geracao-nova' })
  assert.equal(decidirTransicao(concluida, { ...pedido, origem: 'comentario-de-agente' }).motivo, 'reabertura-sem-origem-autorizada')
  assert.equal(decidirTransicao(concluida, { ...pedido, autorizacao: undefined }).motivo, 'reabertura-sem-autorizacao')
  assert.equal(decidirTransicao(concluida, { ...pedido, geracaoNova: 3 }).motivo, 'reabertura-exige-geracao-seguinte')
  assert.equal(decidirTransicao(atual('em-execucao', 3), pedido).motivo, 'reabertura-so-de-terminal')
})

test('falha parcial: sem efeito volta a preparado; com ponteiro mudado é ativação incerta; volta falha é degradado', () => {
  const emAtivacao = atual('em-execucao', 1, 'item-evolucao')
  const semEfeito = { para: 'preparado', gatilho: 'falha-sem-efeito', origem: 'omni', geracao: 1, motivo: 'plugin falhou', efeitos: [] }
  assert.equal(decidirTransicao(emAtivacao, semEfeito).decisao, 'aplicar')
  assert.deepEqual(decidirTransicao(emAtivacao, { ...semEfeito, efeitos: ['ponteiro'] }),
    { decisao: 'recusar', motivo: 'houve-efeito:use-falha-parcial' })
  assert.equal(decidirTransicao(emAtivacao, { ...semEfeito, para: 'ativacao-incerta', gatilho: 'falha-parcial', efeitos: ['ponteiro'] }).decisao, 'aplicar')
  const incerta = atual('ativacao-incerta', 1, 'item-evolucao')
  assert.equal(decidirTransicao(incerta, { para: 'preparado', gatilho: 'volta', origem: 'omni', geracao: 1, evidencia: 'readback-volta-1' }).decisao, 'aplicar')
  assert.equal(decidirTransicao(incerta, { para: 'preparado', gatilho: 'volta', origem: 'omni', geracao: 1 }).motivo, 'falta-evidencia')
  assert.equal(decidirTransicao(incerta, { para: 'degradado', gatilho: 'volta-falhou', origem: 'omni', geracao: 1, motivo: 'volta falhou' }).decisao, 'aplicar')
  assert.equal(decidirTransicao(atual('em-execucao', 1, 'item-evolucao'), { para: 'aplicado', gatilho: 'readback', origem: 'executor', geracao: 1, evidencia: 'x' }).motivo, 'origem-nao-autorizada:readback')
})

test('v3 · volta manual que falha a partir de aplicado vai a degradado com motivo; nunca fica aplicado nem finge que voltou', () => {
  const aplicado = atual('aplicado', 1, 'item-evolucao')
  const falhou = { para: 'degradado', gatilho: 'volta-falhou', origem: 'omni', geracao: 1, motivo: 'plugin: não fixou N' }
  assert.deepEqual(decidirTransicao(aplicado, falhou), { decisao: 'aplicar', motivo: 'transicao-permitida' })
  assert.equal(decidirTransicao(aplicado, { ...falhou, motivo: undefined }).motivo, 'falta-motivo')
  // Fingir que voltou: preparado só pelo desfazer com evidência do readback, nunca pela volta que falhou.
  assert.equal(decidirTransicao(aplicado, { ...falhou, para: 'preparado' }).motivo, 'transicao-nao-permitida')
  assert.equal(ESTADOS.degradado.validade, 'ate-decisao-do-dono')
  assert.match(ESTADOS.degradado.conferidoPor, /dono/)
})

test('origem indeterminada não muda estado; executor não verifica; verificar exige evidência', () => {
  assert.deepEqual(decidirTransicao(atual('na-fila'), { para: 'em-execucao', gatilho: 'assumir', origem: 'indeterminada', geracao: 1 }),
    { decisao: 'recusar', motivo: 'origem-indeterminada-sem-autoridade' })
  assert.equal(decidirTransicao(atual('relatado'), { para: 'verificado', gatilho: 'verificacao', origem: 'executor', geracao: 1, evidencia: 'e' }).motivo, 'origem-nao-autorizada:verificacao')
  assert.equal(decidirTransicao(atual('relatado'), { para: 'verificado', gatilho: 'verificacao', origem: 'omni', geracao: 1 }).motivo, 'falta-evidencia')
  assert.equal(decidirTransicao(atual('relatado'), { para: 'verificado', gatilho: 'verificacao', origem: 'omni', geracao: 1, evidencia: 'e' }).decisao, 'aplicar')
  assert.equal(decidirTransicao(atual('na-fila'), { para: 'concluida', gatilho: 'encerramento', origem: 'omni', geracao: 1 }).motivo, 'transicao-nao-permitida')
  assert.equal(decidirTransicao(atual('na-fila'), { para: 'em-execucao', gatilho: 'assumir', origem: 'ponte', geracao: 2 }).motivo, 'geracao-futura-incerta')
  assert.equal(decidirTransicao(atual('aplicado', 1, 'execucao-actions'), { para: 'concluida', gatilho: 'encerramento', origem: 'omni', geracao: 1 }).motivo, 'estado-fora-do-perfil')
  assert.equal(decidirTransicao(null, {}).motivo, 'fora-do-contrato')
})

test('registro de transição: válido passa; campo fora, valor fora e transição proibida reprovam com mensagem', () => {
  assert.deepEqual(validarRegistroTransicao(registroValido()), { ok: true, erros: [] })
  assert.deepEqual(validarRegistroTransicao(registroValido({ extra: 1 })).erros, ['transicao.extra: fora do contrato'])
  assert.deepEqual(validarRegistroTransicao(registroValido({ versaoBase: -1 })).erros, [`transicao.versaoBase: precisa ser inteiro em 0..${Number.MAX_SAFE_INTEGER}`])
  assert.deepEqual(validarRegistroTransicao(registroValido({ de: 'concluida', para: 'na-fila', gatilho: 'resposta', origem: 'comentario-de-agente', evidencia: null })).erros,
    ['transicao: transição não gravável (anotar: terminal-nao-regride)'])
  assert.deepEqual(validarRegistroTransicao(registroValido({ origem: 'executor' })).erros,
    ['transicao: transição não gravável (recusar: origem-nao-autorizada:verificacao)'])
  assert.deepEqual(validarRegistroTransicao(undefined).erros, ['transicao: ausente'])
})

test('concluída → na fila por comentário é transição recusada: a ponte não pede resposta em execução terminal', () => {
  const AGORA = Date.parse('2026-12-24T12:00:00Z')
  const minutos = (n) => n * 60_000
  const execucao = {
    id: 'exec-g0-1',
    instrucao: marcar({ numero: 15, url: 'https://exemplo.invalid/issues/15' }),
    estado: 'concluida',
    criadoEm: AGORA - minutos(60),
    atualizadoEm: AGORA - minutos(30),
    eventos: [{ estado: 'concluida', nota: 'feito' }],
    desdeEvento: 0
  }
  const issue = {
    numero: 15,
    titulo: 'demanda sintética',
    corpo: 'Trama · x\nprojeto: Omni',
    url: 'https://exemplo.invalid/issues/15',
    etiquetas: ['feita'],
    fechada: false,
    comentarios: [
      { id: 'c0', corpo: corpoComentario('concluida', 'feito', 'evento/exec-g0-1/0'), em: AGORA - minutos(29) },
      { id: 'c1', corpo: 'Trama · obrigado, ok', em: AGORA - minutos(5) }
    ]
  }
  const acoes = plano({ issues: [issue], execucoes: [execucao], projetos: ['Omni'], agora: AGORA })
  // O servidor põe em 'na fila' a execução que recebe responder-execucao (actions/execucoes.mjs).
  const recusadasPeloContrato = acoes
    .filter((acao) => acao.tipo === 'responder-execucao')
    .map((acao) => decidirTransicao(
      { perfil: 'execucao-actions', estado: estadoCanonico('actions', execucao.estado), geracao: 1 },
      { para: estadoCanonico('actions', 'na fila'), gatilho: 'resposta', origem: 'comentario-de-agente', geracao: 1, chave: acao.chave }
    ))
    .filter((veredito) => veredito.decisao !== 'aplicar')
  assert.deepEqual(recusadasPeloContrato, [], MSG_EN05_PONTE)
})

test('falha parcial com ponteiro mudado grava ativação incerta, nunca preparado', async () => {
  const aplicador = APLICACAO['ativacao-falha-parcial']
  assert.ok(typeof aplicador.modulo === 'string' && typeof aplicador.exportacao === 'string', MSG_EN05_ATIVACAO)
  const modulo = await import(new URL(`../${aplicador.modulo}`, import.meta.url))
  const estadoGravado = await modulo[aplicador.exportacao]({
    item: 'item-teste-g0',
    passos: [{ passo: 'ponteiro', efeito: true }, { passo: 'plugin', falhou: true }]
  })
  assert.equal(estadoGravado, 'ativacao-incerta')
})
