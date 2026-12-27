// PV-12 · Store mais novo que o código falha explícito, sem sobrescrita (mestre §10;
// contratos/fundacao/compatibilidade.json `politica.estadoMaisNovoQueOCodigo` = ler-degradado-sem-gravar).
// O JSON da memória e o pacote da casa já recusam; o SQLite da casa só olhava as migrações que conhece, então
// um omni.db com a migração N+1 abria "em dia", para leitura e escrita, num código que conhece só até N.
// Aqui: um banco sintético com a migração N+1 aberto por código que conhece N. A abertura fica só leitura,
// com a situação `estado-mais-novo-que-o-codigo` e as versões desconhecidas; a escrita é recusada; a migração
// explícita (instalador e porta) recusa com OMNI_BANCO_MAIS_NOVO, sem mudar nada; o estado do arquivo diz o
// mesmo. Casa temporária e ambiente sem as variáveis do Omni: a casa real nunca é tocada.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import * as banco from '../runtime/casa/banco.mjs'
import { MIGRACOES_OMNI } from '../runtime/casa/esquemas.mjs'

// Nenhuma variável do Omni nem pasta de perfil: o banco só pode nascer dentro da casa temporária.
const ENV = Object.fromEntries(Object.entries(process.env)
  .filter(([chave]) => !/^OMNI_/i.test(chave) && !['APPDATA', 'LOCALAPPDATA'].includes(chave.toUpperCase())))

const V1 = Object.freeze({ versao: 1, nome: 'base sintetica', sql: 'CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)' })
const V2 = Object.freeze({ versao: 2, nome: 'coluna do futuro', sql: 'ALTER TABLE notas ADD COLUMN marca TEXT' })
const DO_CODIGO = Object.freeze([V1])
const DO_FUTURO = Object.freeze([V1, V2])
const SITUACAO = 'estado-mais-novo-que-o-codigo'

function casaTemporaria(t) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-pv12-'))
  t.after(() => rmSync(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  return casa
}

function retrato(arquivo, migracoes) {
  return banco.comBanco(arquivo, migracoes, (db) => ({
    migracoes: db.prepare('SELECT versao FROM _migracoes ORDER BY versao').all().map((linha) => linha.versao),
    notas: db.prepare('SELECT count(*) AS n FROM notas').get().n
  }), ENV)
}

test('PV-12: banco com a migração N+1 aberto por código que conhece N abre só leitura, diz por quê e recusa a escrita', (t) => {
  const arquivo = join(casaTemporaria(t), 'casa', 'sintetico.db')
  banco.migrarBanco(arquivo, DO_FUTURO, ENV)
  banco.comBanco(arquivo, DO_FUTURO, (db) => { db.prepare('INSERT INTO notas (texto, marca) VALUES (?, ?)').run('nota do futuro', 'x') }, ENV)
  const antes = retrato(arquivo, DO_FUTURO)
  assert.deepEqual(antes, { migracoes: [1, 2], notas: 1 })

  const db = banco.abrirBanco(arquivo, DO_CODIGO, ENV)
  try {
    assert.deepEqual(banco.situacaoDoEsquema(db), { estado: SITUACAO, pendentes: [], desconhecidas: [2] },
      'o código que conhece só a 1 diz que o banco está à frente, e qual versão não conhece')
    assert.equal(db.prepare('SELECT count(*) AS n FROM notas').get().n, 1, 'a leitura segue (ler degradado)')
    assert.throws(() => db.prepare('INSERT INTO notas (texto) VALUES (?)').run('nota do passado'), /readonly/i, 'a escrita é recusada')
  } finally {
    db.close()
  }
  assert.deepEqual(retrato(arquivo, DO_FUTURO), antes, 'nada foi sobrescrito')
})

test('PV-12: a migração explícita recusa o banco à frente com erro claro, sem mudar nada; o estado do arquivo diz o mesmo', (t) => {
  const arquivo = join(casaTemporaria(t), 'casa', 'sintetico.db')
  banco.migrarBanco(arquivo, DO_FUTURO, ENV)
  const antes = retrato(arquivo, DO_FUTURO)

  assert.throws(() => banco.migrarBanco(arquivo, DO_CODIGO, ENV), (erro) =>
    erro?.code === 'OMNI_BANCO_MAIS_NOVO' && /migra[çc][ãa]o 2/.test(erro.message) && /conhece at[ée] a 1/.test(erro.message))
  assert.deepEqual(retrato(arquivo, DO_FUTURO), antes, 'a recusa não mexe no banco')
  assert.deepEqual(banco.estadoDoBanco(arquivo, DO_CODIGO, ENV), { estado: SITUACAO, pendentes: [], desconhecidas: [2] })
  // O código que conhece o esquema segue normal: em dia, leitura e escrita.
  assert.deepEqual(banco.estadoDoBanco(arquivo, DO_FUTURO, ENV), { estado: banco.ESQUEMA_EM_DIA, pendentes: [] })
})

test('PV-12: o omni.db da casa com uma migração além das que este Omni conhece abre só leitura pelo comBancoDaCasa', (t) => {
  const casa = casaTemporaria(t)
  const arquivo = banco.arquivoDoBanco(casa, 'omni', ENV)
  assert.ok(arquivo.startsWith(casa), 'o omni.db do teste mora na casa temporária')
  const ultima = Math.max(...MIGRACOES_OMNI.map((migracao) => migracao.versao))
  const futura = { versao: ultima + 1, nome: 'tabela do futuro', sql: 'CREATE TABLE futuro_sintetico (id INTEGER PRIMARY KEY)' }
  banco.migrarBanco(arquivo, [...MIGRACOES_OMNI, futura], ENV)

  const situacao = banco.comBancoDaCasa(casa, 'omni', (db) => banco.situacaoDoEsquema(db), ENV)
  assert.deepEqual(situacao, { estado: SITUACAO, pendentes: [], desconhecidas: [ultima + 1] })
  assert.throws(() => banco.comBancoDaCasa(casa, 'omni', (db) => db.exec('CREATE TABLE gravada_pelo_passado (id INTEGER)'), ENV), /readonly/i)
  assert.throws(() => banco.migrarBancosDaCasa({ pastaBanco: banco.pastaDoBanco(casa, ENV), env: ENV, bancos: { omni: { arquivo: 'omni.db', migracoes: MIGRACOES_OMNI } } }),
    (erro) => erro?.code === 'OMNI_BANCO_MAIS_NOVO')
})
