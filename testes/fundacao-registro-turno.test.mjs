// EN0.7 · Contrato do registro por turno (um produtor, uma guarda). Verdes: o validador puro aceita o
// registro válido, reprova o turno sem hash do contexto e confere a regra do só acréscimo; esquema e
// validador concordam. EN5.1: o compositor entrega o registro do turno com o hash do contexto composto.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { buildHookTurnContext } from '../dist/application/build-turn-context/build-hook-context.js'
import { lerPersonalidadeAtiva } from '../runtime/personalidade.mjs'
import {
  CAMPOS_CONTEXTO,
  CAMPOS_INJETADO,
  CAMPOS_REGISTRO,
  CONTRATO_REGISTRO_TURNO,
  NATUREZAS,
  PRODUTOR,
  TIPOS_INJETADO,
  validarAcrescimo,
  validarRegistroTurno
} from '../runtime/fundacao/registro-turno.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))

// Mensagem que o todo registrava em contratos/fundacao/g0-todos-falhando.json até o EN5.1.
const MSG_EN07_COMPOSITOR = 'EN5.1/AC29: o compositor (buildHookTurnContext) não entrega registro por turno; sem hash do contexto composto o turno reprova no validador'

const lerJson = async (...partes) => JSON.parse(await readFile(join(RAIZ_REPO, ...partes), 'utf8'))

function registroValido(extra = {}) {
  return {
    schemaVersion: 1,
    contract: 'omni-fundacao-registro-turno-v1',
    eventoId: 'claude-code:prompt-teste-1',
    sessao: 'sessao-teste-1',
    maquina: 'pc-teste-01',
    raiz: { versao: '0.42.0', fingerprint: 'c'.repeat(64) },
    contexto: {
      hash: 'd'.repeat(64),
      caracteres: 3697,
      incluidos: ['turn:personality', 'turn:voice-anchor', 'turn:closing'],
      compactados: [],
      omitidos: [],
      truncado: false
    },
    injetados: [
      { id: 'memoria-teste-1', tipo: 'memoria', versao: '3', natureza: 'contexto-entregue', motivo: 'faixa-fixa:decisao' },
      { id: 'missao-teste-1', tipo: 'missao', versao: '2', natureza: 'evidencia-recuperavel', motivo: 'projeto-em-foco' }
    ],
    produtor: 'compositor',
    gravadoEm: '2026-12-24T12:00:00.000Z',
    ...extra
  }
}

test('registro por turno válido passa no validador puro', () => {
  assert.deepEqual(validarRegistroTurno(registroValido()), { ok: true, erros: [] })
  assert.equal(validarRegistroTurno(registroValido({ sessao: null, injetados: [] })).ok, true)
})

test('turno sem hash do contexto composto reprova no validador, com a mensagem do campo', () => {
  const semHash = registroValido()
  delete semHash.contexto.hash
  assert.deepEqual(validarRegistroTurno(semHash).erros, ['turno.contexto.hash: ausente'])
  const hashRuim = registroValido({ contexto: { ...registroValido().contexto, hash: 'texto-do-contexto' } })
  assert.deepEqual(validarRegistroTurno(hashRuim).erros, ['turno.contexto.hash: tamanho fora de 64..64'])
})

test('registro reprova produtor alheio, conteúdo bruto, motivo em prosa e ID repetido', () => {
  assert.deepEqual(validarRegistroTurno(registroValido({ produtor: 'memoria' })).erros, ['turno.produtor: precisa ser "compositor"'])
  assert.deepEqual(validarRegistroTurno(registroValido({ conteudo: 'texto do prompt' })).erros, ['turno.conteudo: fora do contrato'])
  const prosa = registroValido()
  prosa.injetados[0].motivo = 'porque o dono pediu isso ontem'
  assert.deepEqual(validarRegistroTurno(prosa).erros, ['turno.injetados[0].motivo: formato inválido'])
  const repetido = registroValido()
  repetido.injetados.push({ ...repetido.injetados[0] })
  assert.deepEqual(validarRegistroTurno(repetido).erros, ['turno.injetados[2]: ID injetado repetido no mesmo turno'])
  const recordacao = registroValido()
  recordacao.injetados[0].natureza = 'recordacao-da-resposta'
  assert.deepEqual(validarRegistroTurno(recordacao).erros, ['turno.injetados[0].natureza: precisa ser um de contexto-entregue, evidencia-recuperavel'])
  const truncado = registroValido({ contexto: { ...registroValido().contexto, omitidos: ['turn:system-audit'] } })
  assert.deepEqual(validarRegistroTurno(truncado).erros, ['turno.contexto.truncado: com bloco compactado ou omitido o turno foi truncado'])
  assert.deepEqual(validarRegistroTurno(undefined).erros, ['turno: ausente'])
})

test('só por acréscimo: reescrever, encolher ou registrar o mesmo evento duas vezes reprova', () => {
  const a = registroValido()
  const b = registroValido({ eventoId: 'claude-code:prompt-teste-2' })
  assert.equal(validarAcrescimo([a], [a, b]).ok, true)
  assert.deepEqual(validarAcrescimo([a, b], [a]).erros, ['acrescimo: registro encolheu: só acréscimo', 'acrescimo[1]: registro anterior reescrito: só acréscimo'])
  const reescrito = registroValido({ contexto: { ...a.contexto, hash: 'e'.repeat(64) } })
  assert.deepEqual(validarAcrescimo([a], [reescrito]).erros, ['acrescimo[0]: registro anterior reescrito: só acréscimo'])
  assert.deepEqual(validarAcrescimo([a], [a, a]).erros, ['acrescimo[1]: evento com dois registros: um registro só por turno'])
})

test('paridade: esquema, política e validador do registro por turno dizem a mesma coisa', async () => {
  const esquema = await lerJson('contratos', 'fundacao', 'registro-turno.schema.json')
  assert.deepEqual(esquema.required, CAMPOS_REGISTRO)
  assert.equal(esquema.additionalProperties, false)
  assert.equal(esquema.properties.contract.const, CONTRATO_REGISTRO_TURNO)
  assert.equal(esquema.properties.produtor.const, PRODUTOR)
  assert.deepEqual(esquema.properties.contexto.required, CAMPOS_CONTEXTO)
  assert.deepEqual(esquema.properties.injetados.items.required, CAMPOS_INJETADO)
  assert.deepEqual(esquema.properties.injetados.items.properties.tipo.enum, TIPOS_INJETADO)
  assert.deepEqual(esquema.properties.injetados.items.properties.natureza.enum, NATUREZAS)
  const politica = await lerJson('contratos', 'fundacao', 'registro-turno.json')
  assert.equal(politica.produtor, 'compositor (01)')
  assert.equal(politica.guarda, 'omni.db (04)')
  assert.deepEqual(politica.consumidores, ['08', '09'])
  assert.equal(politica.modo, 'so-acrescimo')
  assert.deepEqual(politica.aplicacao['compositor-grava-registro'], {
    en: 'EN5.1',
    saida: 'registroDoTurno',
    modulo: 'runtime/casa/loja-registro-turno.mjs',
    exportacao: 'gravarRegistroTurno',
    produtor: 'dist/application/build-turn-context/build-hook-context.js#buildHookTurnContext'
  })
})

// EN5.1 entregou: o todo saiu e a linha saiu de g0-todos-falhando.json. O compositor não inventa a
// identidade do evento: o hook a passa em `record` (runtime/compositor-turno.mjs#identidadeDoTurno).
test('o compositor entrega o registro do turno com o hash do contexto composto', async () => {
  const persona = await lerPersonalidadeAtiva({ pluginRoot: RAIZ_REPO })
  const record = { eventId: 'claude-code:user-prompt:teste-1', session: 'sessao-teste-1', machine: 'pc-teste-01', root: { version: '0.45.1', fingerprint: 'c'.repeat(64) }, recordedAt: '2026-12-25T12:00:00.000Z' }
  const montado = buildHookTurnContext({ persona, projection: '', record })
  assert.equal(typeof montado.text, 'string')
  assert.equal(validarRegistroTurno(montado.registroDoTurno).ok, true, MSG_EN07_COMPOSITOR)
  assert.equal(montado.registroDoTurno.contexto.hash, createHash('sha256').update(montado.text, 'utf8').digest('hex'))
})
