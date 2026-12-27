// RL-20/RL-22 · O caminho real de instalação (omni-instalar.ps1 → executor instalar → instalarCasa →
// migrarBancosDaCasa) contra os requisitos da porta de ativação (EN4.2 estados, EN4.6 volta pela foto da
// trava, concessão B2). A porta tem cada requisito provado em fixture (porta-ativacao.test.mjs e
// casa-migracao-pela-porta.test.mjs) e nenhum chamador em produção. Aqui, o que falta no caminho real, com
// a mesma pane que a porta já cobre ('EN4.6: pela porta, o commit entre o preparo e o DDL volta na reversão
// pela foto da trava, com falha do segundo banco'):
//  1. o executor instalar migra sem consultar autoridade nenhuma (a porta recusa sem concessão B2);
//  2. falha no meio (primeiro banco migrou, segundo falhou no DDL): o caminho real só lança; a casa fica
//     meio migrada, sem estado de ativação (nem incerta, nem degradado), sem volta automática, e a foto da
//     trava fica no disco sem leitor;
//  3. o executor não conhece base, versoes\ nem ponteiro: estado de ativação e volta testada não existem.
// Casa temporária e ambiente vazio (só OMNI_HOME): nada toca a casa real. Nenhum mecanismo novo.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { caminhoRegistroAutoridade } from '../runtime/autoridade-efeito.mjs'
import * as banco from '../runtime/casa/banco.mjs'
import { MIGRACOES_OMNI } from '../runtime/casa/esquemas.mjs'
import { rodarExecutor } from '../runtime/executor.mjs'

const { carregarSqlite, comBanco, migrarBancosDaCasa, pastaDoBanco } = banco

const V1 = Object.freeze({ versao: 1, nome: 'notas', sql: 'CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)' })
const V2 = Object.freeze({ versao: 2, nome: 'etiqueta', sql: 'ALTER TABLE notas ADD COLUMN etiqueta TEXT' })
const A1 = Object.freeze({ versao: 1, nome: 'fila', sql: 'CREATE TABLE fila (id INTEGER PRIMARY KEY, item TEXT NOT NULL)' })
const A2_RUIM = Object.freeze({ versao: 2, nome: 'quebrada', sql: 'CREATE TABLE (' })

function casaIsolada(t) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-rl20-'))
  t.after(() => rmSync(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const env = Object.freeze({ OMNI_HOME: casa })
  return { casa, env, pasta: pastaDoBanco(casa, env) }
}

function versoesELinhas(arquivo, tabela) {
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(arquivo, { readOnly: true })
  try {
    return {
      versoes: db.prepare('SELECT versao FROM _migracoes ORDER BY versao').all().map((l) => l.versao),
      linhas: db.prepare(`SELECT count(*) AS n FROM ${tabela}`).get().n
    }
  } finally {
    db.close()
  }
}

async function executor(argv, env) {
  let saida = ''
  let erro = ''
  const codigo = await rodarExecutor(argv, { env, saida: { write: (x) => { saida += x } }, erro: { write: (x) => { erro += x } } })
  return { codigo, json: saida.trim() ? JSON.parse(saida.trim().split(/\r?\n/).pop()) : null, erro }
}

test('RL-20 · B2: o executor instalar migra a casa sem consultar autoridade (registro vazio, nenhuma consulta gravada); a porta recusaria sem concessão', async (t) => {
  const { casa, env, pasta } = casaIsolada(t)
  const arquivo = join(pasta, 'omni.db')
  comBanco(arquivo, MIGRACOES_OMNI.slice(0, -1), () => {}, env)
  const r = await executor(['instalar'], env)
  assert.equal(r.codigo, 0, r.erro)
  assert.deepEqual(r.json.bancos.omni.aplicadas, [MIGRACOES_OMNI.at(-1).versao], 'migrou')
  assert.equal(existsSync(caminhoRegistroAutoridade(casa)), false, 'nenhum registro de autoridade lido ou gravado: sem concessão, sem consulta, sem recibo')
})

test('RL-20 · pane no meio pelo caminho real: o primeiro banco migra, o segundo falha; nada de estado de ativação nem volta, a casa fica meio migrada e a foto da trava sem leitor', (t) => {
  const { casa, env, pasta } = casaIsolada(t)
  const omni = join(pasta, 'omni.db')
  const actions = join(pasta, 'actions.db')
  comBanco(omni, [V1], (db) => db.prepare("INSERT INTO notas (texto) VALUES ('antes')").run(), env)
  comBanco(actions, [A1], (db) => db.prepare("INSERT INTO fila (item) VALUES ('antes')").run(), env)

  // O mesmo migrarBancosDaCasa que o instalarCasa chama, com o esquema da "versão nova" quebrado no 2º banco.
  const bancos = { omni: { arquivo: 'omni.db', migracoes: [V1, V2] }, actions: { arquivo: 'actions.db', migracoes: [A1, A2_RUIM] } }
  assert.throws(() => migrarBancosDaCasa({ pastaBanco: pasta, bancos, env }), /syntax error|incomplete input/i, 'o caminho real só lança')

  assert.deepEqual(versoesELinhas(omni, 'notas'), { versoes: [1, 2], linhas: 1 }, 'o primeiro banco ficou na versão nova')
  assert.deepEqual(versoesELinhas(actions, 'fila'), { versoes: [1], linhas: 1 }, 'o segundo ficou na antiga: casa meio migrada')
  const fotos = readdirSync(pasta).filter((n) => n.startsWith('antes-da-migracao-'))
  assert.equal(fotos.length, 1, 'a foto da trava foi tirada')
  assert.deepEqual(versoesELinhas(join(pasta, fotos[0], 'omni.db'), 'notas'), { versoes: [1], linhas: 1 }, 'e tem o banco de antes, inteiro')
  // O que a porta faria aqui (ativacao-incerta → volta pela foto → preparado) não existe no caminho real:
  // nenhum arquivo de estado, nenhuma volta guardada, nada fora da pasta do banco.
  assert.deepEqual(readdirSync(casa).sort(), ['casa'], 'só a pasta do banco: sem versoes\\ativacao.json, sem versoes\\.volta, sem contenção')
  assert.deepEqual(readdirSync(pasta).filter((n) => !/^(omni|actions)\.db(-wal|-shm)?$/.test(n) && !n.startsWith('antes-da-migracao-')), [], 'nem marca de incerta ao lado do banco')
  // Rodar de novo com o mesmo esquema quebrado não recupera: falha igual, e a foto nova só acumula.
  assert.throws(() => migrarBancosDaCasa({ pastaBanco: pasta, bancos, env }), /syntax error|incomplete input/i)
  assert.deepEqual(versoesELinhas(omni, 'notas').versoes, [1, 2])
})

test('RL-20 · estados e volta testada: o executor não recebe base nem ponteiro; instalar e reinstalar não criam ativacao.json, .volta nem contencao.json em lugar nenhum da casa', async (t) => {
  const { casa, env } = casaIsolada(t)
  assert.equal((await executor(['instalar'], env)).codigo, 0)
  assert.equal((await executor(['instalar', '--base', casa], env)).codigo, 2, 'o executor nem aceita a base: estado e ponteiro são do ps1')
  const tudo = []
  const varrer = (pasta) => { for (const n of readdirSync(pasta, { withFileTypes: true })) { const p = join(pasta, n.name); tudo.push(n.name); if (n.isDirectory()) varrer(p) } }
  varrer(casa)
  assert.deepEqual(tudo.filter((n) => ['ativacao.json', '.volta', 'contencao.json', 'trava.json', 'volta.json'].includes(n)), [])
})
