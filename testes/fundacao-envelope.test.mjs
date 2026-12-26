// EN0.4 · Contrato de identidade e envelope. Verdes: o validador puro aceita o válido e recusa o
// inválido com mensagem; o esquema JSON e o validador dizem a mesma coisa; nada do runtime importa a
// fundação. Todo: o comportamento futuro, que falha hoje pela asserção (r34 EX, portão G0 → G1).
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { observarEvento } from '../runtime/ciclo-operacional.mjs'
import {
  CAMPOS_ENVELOPE,
  CAMPOS_ENVELOPE_V2,
  CAMPOS_PRODUTOR,
  CANAIS,
  CONTRATO_ENVELOPE,
  CONTRATO_ENVELOPE_V2,
  ESTADOS_PROJETO,
  IDENTIDADES,
  MAXIMO_REFERENCIAS,
  TIPOS_AUTOR,
  TIPOS_EVENTO,
  TIPOS_IDENTIDADE_GERADA,
  TIPOS_REFERENCIA,
  VERSAO_ENVELOPE,
  VERSAO_ENVELOPE_V2,
  compararGeracao,
  validarEnvelope,
  validarEnvelopeV2,
  validarIdentidadeGerada
} from '../runtime/fundacao/envelope.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))
const RAIZ = 'a'.repeat(64)

// Era o todo do G0; a linha saiu de contratos/fundacao/g0-todos-falhando.json quando a EN5.3 o tornou verde.
const MSG_EN04_CICLO = 'EN5.3/AC30: o evento que o ciclo operacional grava (observarEvento) precisa carregar o envelope v2 válido'

function envelopeValido(extra = {}) {
  return {
    schemaVersion: 1,
    contract: 'omni-fundacao-envelope-v1',
    id: 'claude-code:toolu_01TESTE',
    canal: 'claude-code',
    tipo: 'ferramenta',
    maquina: 'pc-teste-01',
    sessao: 'sessao-teste-1',
    projeto: 'projeto-teste',
    produtor: { componente: 'runtime/hook-contexto.mjs', versao: '0.42.0', raiz: RAIZ },
    refs: [
      { tipo: 'tool-use', valor: 'toolu_01TESTE' },
      { tipo: 'missao', valor: 'missao-teste-1', geracao: 2 }
    ],
    registradoEm: '2026-12-24T12:00:00.000Z',
    ...extra
  }
}

function semCampo(valor, campo) {
  const copia = structuredClone(valor)
  delete copia[campo]
  return copia
}

async function lerEsquema() {
  return JSON.parse(await readFile(join(RAIZ_REPO, 'contratos', 'fundacao', 'envelope.schema.json'), 'utf8'))
}

test('envelope v1 válido passa no validador puro, com e sem autor e digital', () => {
  assert.deepEqual(validarEnvelope(envelopeValido()), { ok: true, erros: [] })
  const completo = envelopeValido({
    autor: { tipo: 'dono', fronteira: 'sessao-pc-verificada' },
    digital: 'b'.repeat(64),
    sessao: null,
    projeto: null
  })
  assert.deepEqual(validarEnvelope(completo), { ok: true, erros: [] })
  assert.equal(validarEnvelope(envelopeValido({ autor: { tipo: 'desconhecido', fronteira: null } })).ok, true)
})

test('envelope sem máquina ou sem versão do produtor reprova com a mensagem do campo', () => {
  const semMaquina = validarEnvelope(semCampo(envelopeValido(), 'maquina'))
  assert.equal(semMaquina.ok, false)
  assert.deepEqual(semMaquina.erros, ['envelope.maquina: ausente'])

  const produtor = { componente: 'runtime/hook-contexto.mjs', raiz: RAIZ }
  const semVersao = validarEnvelope(envelopeValido({ produtor }))
  assert.equal(semVersao.ok, false)
  assert.deepEqual(semVersao.erros, ['envelope.produtor.versao: ausente'])

  const versaoRuim = validarEnvelope(envelopeValido({ produtor: { ...produtor, versao: 'ultima' } }))
  assert.deepEqual(versaoRuim.erros, ['envelope.produtor.versao: formato inválido'])
})

test('envelope recusa campo fora do contrato, esquema errado, máquina com nome cru e referência repetida', () => {
  const extra = validarEnvelope(envelopeValido({ estado: 'concluida' }))
  assert.deepEqual(extra.erros, ['envelope.estado: fora do contrato'])

  const versao = validarEnvelope(envelopeValido({ schemaVersion: 2, contract: 'outro' }))
  assert.deepEqual(versao.erros, [
    'envelope.schemaVersion: precisa ser 1',
    'envelope.contract: precisa ser "omni-fundacao-envelope-v1"'
  ])

  assert.deepEqual(validarEnvelope(envelopeValido({ maquina: 'PC Casa/1' })).erros, ['envelope.maquina: formato inválido'])

  const repetida = validarEnvelope(envelopeValido({
    refs: [{ tipo: 'job', valor: 'job-1' }, { tipo: 'job', valor: 'job-1' }]
  }))
  assert.deepEqual(repetida.erros, ['envelope.refs[1]: referência repetida'])

  const geracaoZero = validarEnvelope(envelopeValido({ refs: [{ tipo: 'despacho', valor: 'd-1', geracao: 0 }] }))
  assert.deepEqual(geracaoZero.erros, [`envelope.refs[0].geracao: precisa ser inteiro em 1..${Number.MAX_SAFE_INTEGER}`])

  assert.equal(validarEnvelope(envelopeValido({ refs: Array.from({ length: MAXIMO_REFERENCIAS + 1 }, (_, i) => ({ tipo: 'job', valor: `job-${i}` })) })).ok, false)
  assert.deepEqual(validarEnvelope(null).erros, ['envelope: precisa ser um objeto'])
  assert.deepEqual(validarEnvelope(undefined).erros, ['envelope: ausente'])
})

test('autor dono sem fronteira verificada reprova; ausência de prova deixa o autor desconhecido', () => {
  const veredito = validarEnvelope(envelopeValido({ autor: { tipo: 'dono', fronteira: null } }))
  assert.deepEqual(veredito.erros, [
    'envelope.autor.fronteira: autor dono exige fronteira verificada; sem ela o autor é desconhecido'
  ])
})

test('identidade com geração de missão, concessão, despacho e job', () => {
  for (const tipo of TIPOS_IDENTIDADE_GERADA) {
    assert.deepEqual(validarIdentidadeGerada({ tipo, id: `${tipo}-1`, geracao: 1 }), { ok: true, erros: [] })
  }
  assert.deepEqual(validarIdentidadeGerada({ tipo: 'missao', id: 'm-1' }).erros, ['identidade.geracao: ausente'])
  assert.deepEqual(validarIdentidadeGerada({ tipo: 'sessao', id: 's-1', geracao: 1 }).erros, [
    'identidade.tipo: precisa ser um de missao, concessao, despacho, job'
  ])
})

test('comparação de geração: corrente muda estado, antiga vira anotação, futura é incerta', () => {
  assert.equal(compararGeracao(3, 3), 'corrente')
  assert.equal(compararGeracao(3, 2), 'antiga')
  assert.equal(compararGeracao(3, 4), 'futura')
  assert.equal(compararGeracao(0, 1), 'invalida')
  assert.equal(compararGeracao(2, '2'), 'invalida')
})

test('paridade: o esquema JSON e o validador puro descrevem o mesmo envelope v1', async () => {
  const esquema = await lerEsquema()
  const envelope = esquema.$defs.envelope
  assert.equal(esquema.$ref, '#/$defs/envelope')
  assert.deepEqual(envelope.required, CAMPOS_ENVELOPE.obrigatorios)
  assert.deepEqual(Object.keys(envelope.properties).sort(), [...CAMPOS_ENVELOPE.obrigatorios, ...CAMPOS_ENVELOPE.opcionais].sort())
  assert.equal(envelope.additionalProperties, false)
  assert.equal(envelope.properties.schemaVersion.const, VERSAO_ENVELOPE)
  assert.equal(envelope.properties.contract.const, CONTRATO_ENVELOPE)
  assert.deepEqual(envelope.properties.canal.enum, CANAIS)
  assert.deepEqual(envelope.properties.tipo.enum, TIPOS_EVENTO)
  assert.equal(envelope.properties.refs.maxItems, MAXIMO_REFERENCIAS)
  assert.deepEqual(esquema.$defs.referencia.properties.tipo.enum, TIPOS_REFERENCIA)
  assert.deepEqual(esquema.$defs.produtor.required, CAMPOS_PRODUTOR)
  assert.deepEqual(esquema.$defs.autor.properties.tipo.enum, TIPOS_AUTOR)
  assert.deepEqual(esquema.$defs.identidadeGerada.properties.tipo.enum, TIPOS_IDENTIDADE_GERADA)
  assert.deepEqual(esquema.$defs.identidadeGerada.required, ['tipo', 'id', 'geracao'])
  for (const nome of ['referencia', 'produtor', 'autor', 'identidadeGerada']) {
    assert.equal(esquema.$defs[nome].additionalProperties, false, `${nome} precisa ser fechado`)
  }
})

async function arquivosAbaixo(pasta, aceitar) {
  const saida = []
  let entradas
  try {
    entradas = await readdir(pasta, { withFileTypes: true })
  } catch (erro) {
    if (erro?.code === 'ENOENT') return saida
    throw erro
  }
  for (const entrada of entradas) {
    const caminho = join(pasta, entrada.name)
    if (entrada.isDirectory()) {
      if (entrada.name === 'node_modules' || entrada.name === 'postgresql-5433') continue
      saida.push(...await arquivosAbaixo(caminho, aceitar))
    } else if (entrada.isFile() && aceitar(entrada.name)) saida.push(caminho)
  }
  return saida
}

// Desde o G1, a EN dona liga o consumidor e o declara no contrato (`aplicacao.*.modulo` em
// contratos/fundacao/*.json; EN1.3 foi o primeiro). Fora desses módulos declarados, nada importa a
// fundação: consumidor não declarado continua reprovando aqui.
async function aplicadoresDeclarados() {
  const pasta = join(RAIZ_REPO, 'contratos', 'fundacao')
  const declarados = new Set()
  for (const nome of (await readdir(pasta)).filter((n) => n.endsWith('.json'))) {
    const doc = JSON.parse(await readFile(join(pasta, nome), 'utf8'))
    for (const regra of Object.values(doc?.aplicacao ?? {})) if (typeof regra?.modulo === 'string') declarados.add(regra.modulo)
  }
  return [...declarados].sort()
}

test('G0 só contrato: nenhum hook, servir, rotina ou adaptador importa runtime/fundacao', async () => {
  const pastaFundacao = join(RAIZ_REPO, 'runtime', 'fundacao') + sep
  const codigo = (nome) => /\.(?:mjs|cjs|js|ts|ps1|json)$/.test(nome)
  const candidatos = (await Promise.all(
    ['runtime', 'hooks', 'scripts', 'executor', 'adaptadores', 'src', 'skills', 'dist']
      .map((pasta) => arquivosAbaixo(join(RAIZ_REPO, pasta), codigo))
  )).flat().filter((caminho) => !caminho.startsWith(pastaFundacao))
  assert.ok(candidatos.length > 50, 'a varredura precisa enxergar o runtime inteiro')
  const importadores = []
  for (const caminho of candidatos) {
    if (/fundacao[\\/]/.test(await readFile(caminho, 'utf8'))) importadores.push(relative(RAIZ_REPO, caminho).split(sep).join('/'))
  }
  // Do G1 em diante só importa a fundação o aplicador que a EN dona registrou no `aplicacao` do contrato
  // (EN1.3 e EN1.7 até aqui); declaração sem importador real também reprova.
  assert.deepEqual(importadores.sort(), await aplicadoresDeclarados())
})

// EN5.3 (AC30) tornou verde o todo do G0: o evento que o ciclo grava carrega o envelope v2, que é o v1
// com os campos novos da porta de percepção (origem, estado do projeto, identidade da ocorrência). O v1
// segue fechado e intacto acima; mudança de contrato é versão nova, nunca edição silenciosa.
test('evento do ciclo atual carrega máquina, produtor com versão e referências e passa no envelope v2', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g0-envelope-'))
  try {
    const gravado = await observarEvento(casa, {
      eventType: 'task-complete',
      sessionId: 'sessao-teste-g0',
      evidenceId: 'tarefa-teste-g0',
      cwd: casa,
      status: 'completed',
      summary: 'tarefa sintética do G0'
    }, { at: '2026-12-24T12:00:00.000Z' })
    assert.equal(gravado.result, 'recorded')
    const envelope = gravado.envelope
    assert.deepEqual(validarEnvelopeV2(envelope), { ok: true, erros: [] }, MSG_EN04_CICLO)
    assert.equal(envelope.schemaVersion, VERSAO_ENVELOPE_V2)
    assert.equal(envelope.sessao, 'sessao-teste-g0')
    assert.equal(envelope.registradoEm, '2026-12-24T12:00:00.000Z')
    assert.equal(envelope.projeto, null, 'o ciclo não adivinha projeto pelo cwd')
    assert.equal(envelope.projetoEstado, 'nao-consultado')
    assert.equal(envelope.produtor.componente, 'runtime/ciclo-operacional.mjs')
    // o evento gravado carrega a decisão da percepção em forma compacta, presa ao envelope pelo id
    const ciclo = JSON.parse(await readFile(join(casa, 'runs', 'operational-cycle.json'), 'utf8'))
    assert.deepEqual(ciclo.events.at(-1).percepcao, {
      maquina: envelope.maquina,
      versao: envelope.produtor.versao,
      projetoEstado: 'nao-consultado',
      identidade: 'ocorrencia',
      autor: 'desconhecido'
    })
    assert.ok(envelope.id.endsWith(ciclo.events.at(-1).evidenceFingerprint), 'o id do envelope é o da evidência do evento')
    assert.equal(ciclo.events.at(-1).envelopeRejection, undefined)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('envelope v2: v1 com autor obrigatório, invólucro, estado do projeto e identidade; projeto só quando resolvido', () => {
  const v2 = envelopeValido({
    schemaVersion: 2,
    contract: 'omni-fundacao-envelope-v2',
    autor: { tipo: 'dono', fronteira: 'claude-code-prompt' },
    involucro: null,
    projetoEstado: 'resolvido',
    identidade: 'nativa'
  })
  assert.deepEqual(validarEnvelopeV2(v2), { ok: true, erros: [] })
  assert.deepEqual(validarEnvelopeV2({ ...v2, projeto: null }).erros, ['envelope.projeto: projeto só com estado resolvido, e resolvido exige projeto'])
  assert.deepEqual(validarEnvelopeV2({ ...v2, projetoEstado: 'desconhecido-pendente' }).erros, ['envelope.projeto: projeto só com estado resolvido, e resolvido exige projeto'])
  assert.deepEqual(validarEnvelopeV2(semCampo(v2, 'autor')).erros, ['envelope.autor: ausente'])
  assert.deepEqual(validarEnvelopeV2({ ...v2, identidade: 'hash-do-texto' }).erros, [`envelope.identidade: precisa ser um de ${IDENTIDADES.join(', ')}`])
  assert.equal(validarEnvelopeV2(envelopeValido()).ok, false, 'um v1 não passa por v2')
  assert.equal(validarEnvelope(v2).ok, false, 'um v2 não passa por v1')
})

test('paridade: o esquema JSON v2 e o validador puro descrevem o mesmo envelope v2', async () => {
  const esquema = JSON.parse(await readFile(join(RAIZ_REPO, 'contratos', 'fundacao', 'envelope-v2.schema.json'), 'utf8'))
  const envelope = esquema.$defs.envelope
  assert.deepEqual(envelope.required, CAMPOS_ENVELOPE_V2.obrigatorios)
  assert.deepEqual(Object.keys(envelope.properties).sort(), [...CAMPOS_ENVELOPE_V2.obrigatorios, ...CAMPOS_ENVELOPE_V2.opcionais].sort())
  assert.equal(envelope.additionalProperties, false)
  assert.equal(envelope.properties.schemaVersion.const, VERSAO_ENVELOPE_V2)
  assert.equal(envelope.properties.contract.const, CONTRATO_ENVELOPE_V2)
  assert.deepEqual(envelope.properties.canal.enum, CANAIS)
  assert.deepEqual(envelope.properties.tipo.enum, TIPOS_EVENTO)
  assert.deepEqual(envelope.properties.projetoEstado.enum, ESTADOS_PROJETO)
  assert.deepEqual(envelope.properties.identidade.enum, IDENTIDADES)
  assert.deepEqual(esquema.$defs.referencia.properties.tipo.enum, TIPOS_REFERENCIA)
  assert.deepEqual(esquema.$defs.autor.properties.tipo.enum, TIPOS_AUTOR)
  for (const nome of ['referencia', 'produtor', 'autor']) assert.equal(esquema.$defs[nome].additionalProperties, false)
  // o v1 continua o mesmo arquivo, intocado
  assert.equal((await lerEsquema()).$defs.envelope.properties.contract.const, CONTRATO_ENVELOPE)
})
