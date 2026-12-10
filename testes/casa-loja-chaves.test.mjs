import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { CHAVES, definirChave, lerChave, listarChaves } from '../runtime/casa/loja-chaves.mjs'
import { NucleoError } from '../runtime/casa/loja-nucleo.mjs'

const MAQUINA = hostname().toLowerCase()

function comNucleo(uso) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-casa-chaves-'))
  try {
    return comBancoDaCasa(casa, 'nucleo', uso)
  } finally {
    try { rmSync(casa, { recursive: true, force: true }) } catch { /* sobra temporária */ }
  }
}

const diario = (db) => db.prepare("SELECT tabela, linha, operacao, versao FROM _diario WHERE tabela = 'chaves' ORDER BY seq").all()
  .map((l) => `${l.linha}:${l.operacao}:${l.versao}`)

function recusa(codigo, uso) {
  try {
    uso()
  } catch (falha) {
    assert.ok(falha instanceof NucleoError, `esperava NucleoError, veio ${falha?.name}`)
    assert.equal(falha.code, codigo)
    return falha
  }
  return assert.fail(`esperava a recusa ${codigo}`)
}

test('a chave da ponte existe no catálogo e nasce desligada', () => {
  assert.deepEqual(Object.keys(CHAVES), ['ponte-vigia'])
  assert.equal(CHAVES['ponte-vigia'].padrao, false, 'nasce desligada')
  assert.match(CHAVES['ponte-vigia'].descricao, /PONTE_VIGIA/)
  comNucleo((db) => {
    const lida = lerChave(db, 'ponte-vigia')
    assert.deepEqual({ chave: lida.chave, ligada: lida.ligada, desde: lida.desde }, { chave: 'ponte-vigia', ligada: false, desde: null })
    assert.equal(lida.descricao, CHAVES['ponte-vigia'].descricao)
    assert.equal(db.prepare('SELECT count(*) AS n FROM chaves').get().n, 0, 'ler não grava linha')
    assert.deepEqual(diario(db), [])
  })
})

test('ligar e desligar é reversível, só muda quando muda, e cada mudança vai ao diário', () => comNucleo((db) => {
  assert.deepEqual(definirChave(db, 'ponte-vigia', true, { agora: '2026-12-10T01:00:00.000Z' }), { chave: 'ponte-vigia', ligada: true, mudou: true })
  const ligada = lerChave(db, 'ponte-vigia')
  assert.equal(ligada.ligada, true)
  assert.equal(ligada.desde, '2026-12-10T01:00:00.000Z')

  assert.deepEqual(definirChave(db, 'ponte-vigia', true, { agora: '2026-12-10T02:00:00.000Z' }), { chave: 'ponte-vigia', ligada: true, mudou: false })
  assert.equal(lerChave(db, 'ponte-vigia').desde, '2026-12-10T01:00:00.000Z', 'ligar de novo não mexe no desde')

  assert.deepEqual(definirChave(db, 'ponte-vigia', false, { agora: '2026-12-10T03:00:00.000Z' }), { chave: 'ponte-vigia', ligada: false, mudou: true })
  assert.equal(lerChave(db, 'ponte-vigia').ligada, false)
  assert.deepEqual(diario(db), [`${MAQUINA}/ponte-vigia:I:1`, `${MAQUINA}/ponte-vigia:U:2`])
}))

test('listar traz todas as chaves conhecidas com o estado desta máquina', () => comNucleo((db) => {
  assert.deepEqual(listarChaves(db), Object.entries(CHAVES).map(([chave, c]) => ({ chave, ligada: false, desde: null, descricao: c.descricao })))
  definirChave(db, 'ponte-vigia', true, { agora: '2026-12-10T01:00:00.000Z' })
  const lista = listarChaves(db)
  assert.deepEqual(lista.map((c) => [c.chave, c.ligada]), [['ponte-vigia', true]])
  assert.equal(lista[0].desde, '2026-12-10T01:00:00.000Z')
}))

test('chave de outra máquina não vale aqui: cada máquina liga a sua', () => comNucleo((db) => {
  definirChave(db, 'ponte-vigia', true, { maquina: 'outra-maquina', agora: '2026-12-10T01:00:00.000Z' })
  assert.equal(lerChave(db, 'ponte-vigia').ligada, false, 'a chave desta máquina segue desligada')
  assert.equal(lerChave(db, 'ponte-vigia', { maquina: 'outra-maquina' }).ligada, true)
}))

test('chave desconhecida e estado fora de ligado/desligado são recusa, sem gravar nada', () => comNucleo((db) => {
  recusa('chave-desconhecida', () => lerChave(db, 'ponte-vigia-nova'))
  recusa('chave-desconhecida', () => definirChave(db, 'ponte-vigia-nova', true))
  recusa('chave-desconhecida', () => definirChave(db, 'PONTE-VIGIA', true))
  recusa('dados-invalidos', () => definirChave(db, 'ponte-vigia', 'ligar'))
  recusa('dados-invalidos', () => definirChave(db, 'ponte-vigia', 1))
  recusa('dados-invalidos', () => definirChave(db, 'ponte-vigia', true, { maquina: 'COM/BARRA' }))
  assert.equal(db.prepare('SELECT count(*) AS n FROM chaves').get().n, 0)
}))
