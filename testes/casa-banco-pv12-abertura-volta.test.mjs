// PV-12 · As três provas do ramo, além do teste do achado (casa-banco-mais-novo-pv12):
// 1. abertura compatível: banco na migração do código e banco mais antigo que migra normalmente abrem para
//    escrita como antes (nada muda para quem não está à frente);
// 2. recusa segura: banco à frente abre só leitura, nenhuma escrita passa por nenhum caminho (loja, SQL
//    cru, migração explícita, executor instalar) e o arquivo fica byte a byte igual (hash antes e depois);
// 3. volta com banco já migrado: o caminho de volta do instalador (instalar de novo o sha anterior) não
//    restaura o banco, recusa e não muda nada; a foto `antes-da-migracao-*` que a migração tira não é lida
//    por nenhum caminho do executor; exportar antes e importar --substituir depois, por cima do banco já
//    migrado, também recusa (casa-mais-nova) sem mudar nada, e o snapshot VACUUM INTO do pacote restaura o
//    gravado antes da foto numa casa sem banco.
//
// "Versão nova" aqui é o esquema desta raiz com uma migração sintética a mais, aplicada pelo mesmo
// migrarBancosDaCasa que o instalarCasa da versão nova chamaria. "Versão antiga" é o código desta raiz.
// Casa temporária e ambiente vazio (só OMNI_HOME apontando para ela): a casa real nunca é tocada.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import * as banco from '../runtime/casa/banco.mjs'
import { BANCOS, MIGRACOES_OMNI } from '../runtime/casa/esquemas.mjs'
import { instalarCasa } from '../runtime/casa/instalar-casa.mjs'
import { registrarDespacho } from '../runtime/casa/loja-despachos.mjs'
import { rodarExecutor } from '../runtime/executor.mjs'

const { arquivoDoBanco, comBancoDaCasa, estadoDoBanco, migrarBancosDaCasa, pastaDoBanco } = banco

const ULTIMA = Math.max(...MIGRACOES_OMNI.map((migracao) => migracao.versao))
const FUTURA = Object.freeze({ versao: ULTIMA + 1, nome: 'tabela sintetica da versao nova', sql: 'CREATE TABLE futuro_sintetico (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)' })
const DA_VERSAO_NOVA = Object.freeze({ ...BANCOS, omni: Object.freeze({ ...BANCOS.omni, migracoes: Object.freeze([...MIGRACOES_OMNI, FUTURA]) }) })
const MAIS_NOVO = 'estado-mais-novo-que-o-codigo'
const RAIZ = fileURLToPath(new URL('..', import.meta.url))

function casaIsolada(t) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-pv12-volta-'))
  t.after(() => rmSync(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  // Só a casa temporária: sem APPDATA, LOCALAPPDATA nem OMNI_CASA_BANCO, o banco mora em <casa>\casa.
  const env = Object.freeze({ OMNI_HOME: casa })
  return { casa, env, pasta: pastaDoBanco(casa, env), arquivo: arquivoDoBanco(casa, 'omni', env) }
}

const hash = (arquivo) => createHash('sha256').update(readFileSync(arquivo)).digest('hex')
// O banco e o que mora ao lado dele (-wal, -shm, pastas de foto): a recusa não pode deixar nem sobra.
const retratoDaPasta = (pasta) => readdirSync(pasta).sort()

async function executor(argv, env) {
  let saida = ''
  let erro = ''
  const codigo = await rodarExecutor(argv, { env, saida: { write: (x) => { saida += x } }, erro: { write: (x) => { erro += x } } })
  const ultima = saida.trim().split(/\r?\n/).pop()
  return { codigo, json: ultima ? JSON.parse(ultima) : null, erro }
}

const despachos = (casa, env) => comBancoDaCasa(casa, 'omni', (db) =>
  db.prepare('SELECT execucao FROM despachos ORDER BY execucao').all().map((linha) => linha.execucao), env)
const gravarDespacho = (casa, env, execucao) =>
  comBancoDaCasa(casa, 'omni', (db) => registrarDespacho(db, { agente: 'agente-sintetico', execucao }, { maquina: 'maquina-sintetica' }), env)

// A versão nova passa pela casa: migra (com a foto antes-da-migracao-*) e grava no esquema dela.
function versaoNovaMigraEGrava(casa, env, pasta) {
  const r = migrarBancosDaCasa({ pastaBanco: pasta, bancos: DA_VERSAO_NOVA, env })
  assert.deepEqual(r.bancos.omni.aplicadas, [FUTURA.versao], 'a versão nova aplicou a migração dela')
  banco.comBanco(join(pasta, 'omni.db'), DA_VERSAO_NOVA.omni.migracoes, (db) => {
    db.prepare('INSERT INTO futuro_sintetico (texto) VALUES (?)').run('gravado pela versao nova')
    registrarDespacho(db, { agente: 'agente-sintetico', execucao: 'depois-da-migracao' }, { maquina: 'maquina-sintetica' })
  }, env)
  return r
}

// --- 1. abertura compatível -------------------------------------------------------------------------

test('PV-12 abertura compatível: banco na migração do código abre em dia e grava, como antes', async (t) => {
  const { casa, env, arquivo } = casaIsolada(t)
  const instalado = await executor(['instalar'], env)
  assert.equal(instalado.codigo, 0, instalado.erro)
  assert.equal(instalado.json.bancos.omni.migracao, ULTIMA)
  assert.deepEqual(estadoDoBanco(arquivo, MIGRACOES_OMNI, env), { estado: banco.ESQUEMA_EM_DIA, pendentes: [] })
  gravarDespacho(casa, env, 'na-mesma-migracao')
  assert.deepEqual(comBancoDaCasa(casa, 'omni', (db) => banco.situacaoDoEsquema(db), env), { estado: banco.ESQUEMA_EM_DIA, pendentes: [] },
    'a situação de banco em dia não ganhou campo novo')
  assert.deepEqual(despachos(casa, env), ['na-mesma-migracao'])
  // Instalar de novo a mesma versão: nada a aplicar, nenhuma foto, os bytes do banco iguais.
  const antes = hash(arquivo)
  const denovo = await executor(['instalar'], env)
  assert.equal(denovo.codigo, 0, denovo.erro)
  assert.deepEqual(denovo.json.bancos.omni.aplicadas, [])
  assert.equal(denovo.json.backup, null)
  assert.equal(hash(arquivo), antes)
})

test('PV-12 abertura compatível: banco mais antigo abre só leitura com migração pendente, o instalar migra e ele volta a gravar', async (t) => {
  const { casa, env, arquivo } = casaIsolada(t)
  banco.comBanco(arquivo, MIGRACOES_OMNI.slice(0, -1), (db) => {
    registrarDespacho(db, { agente: 'agente-sintetico', execucao: 'antes-de-migrar' }, { maquina: 'maquina-sintetica' })
  }, env)
  assert.deepEqual(estadoDoBanco(arquivo, MIGRACOES_OMNI, env), { estado: banco.MIGRACAO_PENDENTE, pendentes: [ULTIMA] },
    'atrás do código: pendente, sem a marca de banco à frente')
  assert.throws(() => gravarDespacho(casa, env, 'sem-migrar'), /readonly/i, 'atrás do esquema a abertura segue só leitura, como antes')

  const instalado = await executor(['instalar'], env)
  assert.equal(instalado.codigo, 0, instalado.erro)
  assert.deepEqual(instalado.json.bancos.omni.aplicadas, [ULTIMA])
  assert.ok(instalado.json.backup && existsSync(join(instalado.json.backup, 'omni.db')), 'foto antes da migração, como antes')
  gravarDespacho(casa, env, 'depois-de-migrar')
  assert.deepEqual(despachos(casa, env), ['antes-de-migrar', 'depois-de-migrar'])
})

// --- 2. recusa segura -------------------------------------------------------------------------------

test('PV-12 recusa segura: banco à frente abre só leitura, nenhuma escrita passa e o arquivo fica byte a byte igual', async (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  assert.equal((await executor(['instalar'], env)).codigo, 0)
  gravarDespacho(casa, env, 'legitimo')
  versaoNovaMigraEGrava(casa, env, pasta)
  const hashAntes = hash(arquivo)
  const pastaAntes = retratoDaPasta(pasta)

  // Leitura degradada segue.
  assert.deepEqual(despachos(casa, env), ['depois-da-migracao', 'legitimo'])
  assert.deepEqual(comBancoDaCasa(casa, 'omni', (db) => banco.situacaoDoEsquema(db), env),
    { estado: MAIS_NOVO, pendentes: [], desconhecidas: [FUTURA.versao] })

  // Nenhuma escrita: pela loja, por SQL cru (DML, DDL e pragma persistente) e pelas migrações explícitas.
  const tentativas = {
    loja: () => gravarDespacho(casa, env, 'pelo-codigo-antigo'),
    insert: () => comBancoDaCasa(casa, 'omni', (db) => db.prepare('INSERT INTO futuro_sintetico (texto) VALUES (?)').run('x'), env),
    update: () => comBancoDaCasa(casa, 'omni', (db) => db.exec("UPDATE despachos SET agente = 'outro'"), env),
    delete: () => comBancoDaCasa(casa, 'omni', (db) => db.exec('DELETE FROM despachos'), env),
    ddl: () => comBancoDaCasa(casa, 'omni', (db) => db.exec('CREATE TABLE do_passado (id INTEGER)'), env),
    pragma: () => comBancoDaCasa(casa, 'omni', (db) => db.exec('PRAGMA user_version = 99'), env)
  }
  for (const [nome, tentar] of Object.entries(tentativas)) assert.throws(tentar, /readonly/i, `escrita ${nome} recusada`)
  assert.throws(() => banco.migrarBanco(arquivo, MIGRACOES_OMNI, env), { code: 'OMNI_BANCO_MAIS_NOVO' })
  assert.throws(() => migrarBancosDaCasa({ pastaBanco: pasta, env }), { code: 'OMNI_BANCO_MAIS_NOVO' })
  assert.throws(() => instalarCasa(casa, RAIZ, { env }), { code: 'OMNI_BANCO_MAIS_NOVO' })
  const pelaCasca = await executor(['instalar'], env)
  // O executor recusa (saída 3) com o motivo no JSON, que é o que o passo casa do instalador mostra antes
  // do ponteiro; não é "falha inesperada" (saída 1, sem JSON, com degradação gravada ao lado do banco).
  assert.equal(pelaCasca.codigo, 3, pelaCasca.erro)
  assert.equal(pelaCasca.json?.ok, false)
  assert.equal(pelaCasca.json?.codigo, 'OMNI_BANCO_MAIS_NOVO')
  assert.match(pelaCasca.json?.erro ?? '', new RegExp(`migração ${FUTURA.versao} e este Omni conhece até a ${ULTIMA}`))

  assert.equal(hash(arquivo), hashAntes, 'o omni.db ficou byte a byte igual')
  assert.deepEqual(retratoDaPasta(pasta), pastaAntes, 'nenhuma sobra (-wal, -shm, foto nova) ao lado do banco')
  assert.deepEqual(despachos(casa, env), ['depois-da-migracao', 'legitimo'])
})

// --- 3. volta com o banco já migrado ----------------------------------------------------------------

test('PV-12 volta pelo caminho do instalador: reinstalar a versão anterior não restaura o banco migrado, recusa e não muda nada', async (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  assert.equal((await executor(['instalar'], env)).codigo, 0)
  gravarDespacho(casa, env, 'legitimo-antes-da-versao-nova')
  const migracao = versaoNovaMigraEGrava(casa, env, pasta)
  const foto = join(migracao.backup, 'omni.db')
  assert.ok(existsSync(foto), 'a migração da versão nova tirou a foto VACUUM INTO antes do DDL')
  const hashAntes = hash(arquivo)

  // O "voltar" do omni-instalar.ps1 é instalar o sha anterior (atual.json.anterior): passo casa = executor
  // instalar da raiz antiga. Recusa; o banco segue o da versão nova; a foto fica onde estava, sem uso.
  const volta = await executor(['instalar'], env)
  assert.equal(volta.codigo, 3, volta.erro)
  assert.equal(volta.json?.codigo, 'OMNI_BANCO_MAIS_NOVO')
  assert.equal(hash(arquivo), hashAntes, 'a volta não restaurou nem gravou')
  assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, MAIS_NOVO)
  assert.ok(existsSync(foto) && hash(foto) !== hashAntes, 'a foto da migração continua lá, com o esquema antigo, e ninguém a lê')

  // Nem o importar do executor aceita a pasta da foto: ela não é pacote (sem manifesto).
  const pelaFoto = await executor(['importar', '--pacote', migracao.backup, '--substituir'], env)
  assert.equal(pelaFoto.codigo, 3)
  assert.equal(pelaFoto.json.codigo, 'pacote-invalido')
  assert.equal(hash(arquivo), hashAntes)
})

// P1 (revisão da volta) · Este teste fixava a volta com perda: importar --substituir por cima do banco que a
// versão nova migrou saía 0 e tirava do banco vivo, calado, o que ela gravou depois da migração (ficava só no
// backup antes-de-importar-*). A norma é "preserva ou recusa sem efeito, com o motivo": a importação recusa
// casa-mais-nova antes de mover qualquer coisa. A intenção do teste fica: o snapshot VACUUM INTO do pacote é
// consistente e restaura o gravado antes da foto, agora numa casa sem banco, onde não descarta nada. Liberar a
// volta por cima com descarte explícito é decisão do dono e não existe aqui.
test('PV-12 volta com snapshot consistente: depois da migração da versão nova, importar --substituir recusa sem efeito (casa-mais-nova) e o gravado por ela segue vivo; o snapshot VACUUM INTO restaura o gravado antes numa casa sem banco', async (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  assert.equal((await executor(['instalar'], env)).codigo, 0)
  gravarDespacho(casa, env, 'legitimo-1')
  gravarDespacho(casa, env, 'legitimo-2')
  const pacote = join(casa, 'pacote-antes-da-versao-nova')
  const exportado = await executor(['exportar', '--saida', pacote], env)
  assert.equal(exportado.codigo, 0, exportado.erro)

  versaoNovaMigraEGrava(casa, env, pasta)
  assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, MAIS_NOVO)
  // Os quatro bancos byte a byte e a pasta. A leitura só leitura que confere o esquema (a mesma do
  // estadoDoBanco) deixa -wal/-shm vazios ao lado de banco em WAL, como qualquer leitor: eles ficam fora do
  // retrato e se prova que estão vazios (nada por assentar).
  const bancosAntes = Object.fromEntries(Object.values(BANCOS).map(({ arquivo: nome }) => [nome, hash(join(pasta, nome))]))
  const semLados = (lista) => lista.filter((nome) => !/-(wal|shm)$/.test(nome))
  const pastaAntes = retratoDaPasta(pasta)

  // Volta por cima: a raiz antiga tenta importar o pacote que ela mesma exportou. Recusa, sem mover nada.
  const importado = await executor(['importar', '--pacote', pacote, '--substituir'], env)
  assert.equal(importado.codigo, 3, JSON.stringify(importado.json))
  assert.equal(importado.json?.codigo, 'casa-mais-nova')
  assert.match(importado.json?.erro ?? '', /omni\.db.*nada mudou/)
  assert.deepEqual(Object.fromEntries(Object.keys(bancosAntes).map((nome) => [nome, hash(join(pasta, nome))])), bancosAntes,
    'os quatro bancos ficaram byte a byte iguais')
  assert.deepEqual(semLados(retratoDaPasta(pasta)), semLados(pastaAntes), 'nem backup antes-de-importar-*, nem foto nova ao lado do banco')
  for (const nome of retratoDaPasta(pasta).filter((n) => n.endsWith('-wal'))) {
    assert.equal(statSync(join(pasta, nome)).size, 0, `${nome} vazio: nada gravado nem por assentar`)
  }
  assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, MAIS_NOVO)
  assert.deepEqual(despachos(casa, env), ['depois-da-migracao', 'legitimo-1', 'legitimo-2'], 'o gravado pela versão nova segue vivo')

  // O snapshot é consistente: numa casa sem banco o mesmo pacote entra conferido e restaura o gravado antes
  // da foto, e a casa grava.
  const outra = casaIsolada(t)
  const restaurado = await executor(['importar', '--pacote', pacote], outra.env)
  assert.equal(restaurado.codigo, 0, JSON.stringify(restaurado.json))
  assert.equal(restaurado.json.migracoes.omni.casa, ULTIMA)
  assert.deepEqual(estadoDoBanco(outra.arquivo, MIGRACOES_OMNI, outra.env), { estado: banco.ESQUEMA_EM_DIA, pendentes: [] })
  assert.deepEqual(despachos(outra.casa, outra.env), ['legitimo-1', 'legitimo-2'])
  gravarDespacho(outra.casa, outra.env, 'depois-da-volta')
  assert.deepEqual(despachos(outra.casa, outra.env), ['depois-da-volta', 'legitimo-1', 'legitimo-2'])
})
