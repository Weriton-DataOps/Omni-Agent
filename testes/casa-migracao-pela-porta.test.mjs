// EN4.4 · AC28 · A migração sai da abertura do banco e passa a rodar só pela porta de ativação (o
// instalador da casa também migra pelo caminho explícito, com backup). Abrir um banco atrás do esquema
// esperado não grava nada: abre só para leitura e expõe `migracao-pendente`. A migração explícita roda
// numa transação só por banco (falha no meio desfaz tudo), confere a raiz dentro da trava e é idempotente.
//
// Tudo em casa e instalação temporárias, com versões falsas seladas pela impressão digital de verdade:
// nada toca a casa real, o versoes\ real nem o plugin instalado.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { FONTE_PEDIDO_DO_DONO, origemDoDono, registrarPedidoDoDono } from '../runtime/autoridade-efeito.mjs'
import * as banco from '../runtime/casa/banco.mjs'
import { MIGRACOES_OMNI } from '../runtime/casa/esquemas.mjs'
import { OPERACAO_MIGRACAO, comConferenciaNaTrava } from '../runtime/conferencia-raiz.mjs'
import { rodarExecutor } from '../runtime/executor.mjs'
import { calcularFingerprintPayload } from '../runtime/integridade-release.mjs'
import { OPERACAO_ATIVAR, OPERACAO_VOLTA, ativarVersao, recursoDaVersao } from '../runtime/porta-ativacao.mjs'

const { arquivoDoBanco, carregarSqlite, comBanco, comBancoDaCasa, pastaDoBanco } = banco

const MSG_ABERTURA = 'EN4.4/AC28: abrir um banco antigo pela casa aplicou migração; a abertura só lê e a migração fica para a porta de ativação'
const MSG_SEM_PORTA = 'EN4.4: falta a migração explícita (migrarBancosDaCasa em runtime/casa/banco.mjs)'
const MSG_SEM_APLICADOR = 'EN4.4: falta o aplicador migracao-so-pela-porta (runtime/casa/migracao-pela-porta.mjs#migrarPelaPorta)'

const SHA_N = 'a'.repeat(40)
const SHA_N1 = 'b'.repeat(40)
const VERSAO_N = '0.1.0'
const VERSAO_N1 = '0.2.0'
// Sem OMNI_CASA_BANCO nem APPDATA: o banco mora em <casa>\casa, dentro da pasta temporária.
const ENV = Object.freeze({})
const MISSAO = Object.freeze({ id: 'missao-en44-teste', geracao: 1 })
const AUTORIDADE = Object.freeze({ origem: origemDoDono('sessao-pc-do-dono'), missao: MISSAO })

// Esquema de mentira das versões falsas: a v1 já está na casa; a N+1 traz a v2 (e, na pane, a v3 quebrada).
const V1 = Object.freeze({ versao: 1, nome: 'notas', sql: 'CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)' })
const V2 = Object.freeze({ versao: 2, nome: 'etiqueta', sql: 'ALTER TABLE notas ADD COLUMN etiqueta TEXT; CREATE TABLE etiquetas (nome TEXT PRIMARY KEY)' })
const V3_RUIM = Object.freeze({ versao: 3, nome: 'quebrada', sql: 'CREATE TABLE (' })

const hashDoArquivo = (arquivo) => createHash('sha256').update(readFileSync(arquivo)).digest('hex')

function casaIsolada(t) {
  const casa = mkdtempSync(join(tmpdir(), 'omni-en44-casa-'))
  t.after(() => rmSync(casa, { recursive: true, force: true }))
  return { casa, pastaBanco: pastaDoBanco(casa, ENV), arquivo: arquivoDoBanco(casa, 'omni', ENV) }
}

// Lê o arquivo sem passar pela casa, só para leitura: esquema, migrações registradas e linhas.
function retrato(arquivo) {
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(arquivo, { readOnly: true })
  try {
    const temMigracoes = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migracoes'").get()
    const temNotas = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notas'").get()
    return {
      esquema: db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all().map((l) => `${l.type}:${l.name}:${l.sql}`),
      versoes: temMigracoes ? db.prepare('SELECT versao FROM _migracoes ORDER BY versao').all().map((l) => l.versao) : [],
      notas: temNotas ? db.prepare('SELECT texto FROM notas ORDER BY id').all().map((l) => l.texto) : []
    }
  } finally {
    db.close()
  }
}

// Banco "antigo": só a v1 aplicada, com uma linha de dado.
function bancoNaV1(arquivo) {
  comBanco(arquivo, [V1], (db) => db.prepare('INSERT INTO notas (texto) VALUES (?)').run('antes'), ENV)
}

const bancosFalsos = (migracoes, extra = {}) => ({ omni: { arquivo: 'omni.db', migracoes }, ...extra })

// Versão falsa com payload mínimo, o esquema dela em runtime/casa/esquemas.mjs e o contrato de
// integridade selado pela impressão digital real (a porta confere o artefato antes de qualquer efeito).
async function versaoFalsa(base, sha, versao, migracoes = null, extra = {}) {
  const raiz = join(base, 'versoes', sha)
  const arquivos = {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'omni', version: versao }),
    'contratos/marca.json': JSON.stringify({ versao }),
    'dist/marca.js': `export const versao = '${versao}'\n`,
    'hooks/hooks.json': JSON.stringify({ hooks: {} }),
    'runtime/marca.mjs': `export const versao = '${versao}'\n`,
    'scripts/leia.txt': `versao ${versao}\n`,
    'skills/omni/SKILL.md': `# Omni ${versao}\n`
  }
  if (migracoes) {
    arquivos['runtime/casa/esquemas.mjs'] = `export const BANCOS = Object.freeze(${JSON.stringify(bancosFalsos(migracoes, extra))})\n`
  }
  for (const [caminho, conteudo] of Object.entries(arquivos)) {
    await mkdir(dirname(join(raiz, caminho)), { recursive: true })
    await writeFile(join(raiz, caminho), conteudo, 'utf8')
  }
  const { fingerprint } = await calcularFingerprintPayload(raiz)
  await mkdir(join(raiz, 'contratos', 'atualizacao'), { recursive: true })
  await writeFile(join(raiz, 'contratos', 'atualizacao', 'integridade.json'), JSON.stringify({
    schemaVersion: 1,
    contract: 'omni-release-integrity-v1',
    identity: { version: versao, releaseFingerprint: fingerprint }
  }), 'utf8')
  return raiz
}

async function instalacao(t, migracoesDaNova, { extraVelha = {}, extraNova = {} } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'omni-en44-base-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const { casa, pastaBanco, arquivo } = casaIsolada(t)
  await versaoFalsa(base, SHA_N, VERSAO_N, [V1], extraVelha)
  await versaoFalsa(base, SHA_N1, VERSAO_N1, migracoesDaNova, extraNova)
  await writeFile(join(base, 'versoes', 'atual.json'), JSON.stringify({
    sha: SHA_N, versao: VERSAO_N, anterior: null, instalada_em: '2026-12-25T00:00:00.000Z'
  }), 'utf8')
  bancoNaV1(arquivo)
  await registrarPedidoDoDono(casa, {
    fonte: { tipo: FONTE_PEDIDO_DO_DONO, origem: origemDoDono('sessao-pc-do-dono') },
    comando: {
      missao: MISSAO,
      classes: ['B2'],
      alvos: [SHA_N, SHA_N1].map((sha) => ({ recurso: recursoDaVersao(sha), operacoes: [OPERACAO_ATIVAR, OPERACAO_VOLTA], ambiente: 'casa' })),
      janela: { de: '2026-01-01T00:00:00.000Z', ate: '2099-12-31T00:00:00.000Z' },
      canal: 'sessao-pc-do-dono',
      evidencia: { algoritmo: 'sha256', valor: 'e'.repeat(64) }
    }
  })
  return { base, casa, pastaBanco, arquivo }
}

async function aplicador() {
  try {
    return (await import('../runtime/casa/migracao-pela-porta.mjs')).migrarPelaPorta
  } catch {
    return undefined
  }
}

const lerAtual = (base) => JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'))

test('abrir um banco antigo pela casa não altera esquema nem dados: abre só para leitura com migração pendente', (t) => {
  const { casa, arquivo } = casaIsolada(t)
  comBanco(arquivo, [MIGRACOES_OMNI[0]], (db) => {
    db.exec(`INSERT INTO documentos (id, formato, conteudo, sha256, bytes, origem_maquina, criado_em, atualizado_em)
      VALUES ('claude-projects/p/memory/a.md', 'md', 'a', 'sha-a', 1, 'pc', 't0', 't0')`)
  }, ENV)
  const bytesAntes = hashDoArquivo(arquivo)
  const antes = retrato(arquivo)

  const lido = comBancoDaCasa(casa, 'omni', (db) => {
    let gravacao = 'gravou'
    try {
      db.exec(`INSERT INTO documentos (id, formato, conteudo, sha256, bytes, origem_maquina, criado_em, atualizado_em)
        VALUES ('claude-projects/p/memory/b.md', 'md', 'b', 'sha-b', 1, 'pc', 't1', 't1')`)
    } catch (erro) {
      gravacao = String(erro?.message ?? erro)
    }
    return {
      versoes: db.prepare('SELECT versao FROM _migracoes ORDER BY versao').all().map((l) => l.versao),
      documento: db.prepare('SELECT conteudo FROM documentos WHERE id = ?').get('claude-projects/p/memory/a.md')?.conteudo,
      situacao: typeof banco.situacaoDoEsquema === 'function' ? banco.situacaoDoEsquema(db) : null,
      gravacao
    }
  }, ENV)

  assert.deepEqual(lido.versoes, [1], MSG_ABERTURA)
  assert.equal(hashDoArquivo(arquivo), bytesAntes, 'os bytes do banco antigo saem iguais da abertura')
  assert.deepEqual(retrato(arquivo), antes, 'esquema e migrações registradas iguais')
  assert.equal(lido.documento, 'a', 'o leitor lê o que existe')
  assert.deepEqual(lido.situacao, { estado: 'migracao-pendente', pendentes: [2, 3, 4, 5, 6] })
  assert.match(lido.gravacao, /readonly/i, 'com migração pendente a conexão não grava')
})

test('migrar pela porta sobe o esquema da versão nova, com o backup da volta tirado antes', async (t) => {
  const migrarPelaPorta = await aplicador()
  assert.equal(typeof migrarPelaPorta, 'function', MSG_SEM_APLICADOR)
  const { base, casa, arquivo } = await instalacao(t, [V1, V2])
  const bytesAntes = hashDoArquivo(arquivo)
  const conteudoAntes = retrato(arquivo)

  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE, migrar: migrarPelaPorta })
  assert.equal(r.estado, 'aplicado', JSON.stringify(r.passos ?? r))
  assert.deepEqual(r.passos.map((p) => [p.passo, p.efeito === true]), [['banco', true], ['plugin', false], ['ponteiro', true], ['readback', false]])
  assert.equal(lerAtual(base).sha, SHA_N1)

  const depois = retrato(arquivo)
  assert.deepEqual(depois.versoes, [1, 2], 'o banco sobe para o esquema da versão ativada')
  assert.deepEqual(depois.notas, ['antes'], 'o dado de antes atravessa a migração')
  assert.ok(depois.esquema.some((linha) => linha.startsWith('table:etiquetas:')))

  const copia = join(base, 'versoes', '.volta', SHA_N, 'banco', 'omni.db')
  // EN4.2 (revisão): o backup da volta é snapshot por VACUUM INTO, que repete o conteúdo commitado e não
  // os bytes; o que se prova é o conteúdo de antes (esquema, versões e dados), não o hash do arquivo.
  assert.deepEqual(retrato(copia), conteudoAntes, 'o backup da volta tem o conteúdo de antes da migração')
  assert.deepEqual(retrato(copia).versoes, [1], 'o backup foi tirado antes: ainda na v1')
  assert.equal(r.antes.banco['omni.db'], bytesAntes)
})

test('falha no meio da migração desfaz tudo: nenhum pedaço do esquema novo fica, nem pela porta', async (t) => {
  assert.equal(typeof banco.migrarBancosDaCasa, 'function', MSG_SEM_PORTA)
  const migrarPelaPorta = await aplicador()
  assert.equal(typeof migrarPelaPorta, 'function', MSG_SEM_APLICADOR)

  // Direto: v2 aplica, v3 quebra; a transação do banco inteiro volta.
  const direto = casaIsolada(t)
  bancoNaV1(direto.arquivo)
  // P1 · A prova conferida é a do conteúdo (esquema, migrações e linhas), não a dos bytes: a migração prova
  // a quiescência saindo do WAL e voltando antes da transação, o que muda o cabeçalho do arquivo sem mudar
  // o que ele guarda.
  const antes = retrato(direto.arquivo)
  assert.throws(
    () => banco.migrarBancosDaCasa({ pastaBanco: direto.pastaBanco, bancos: bancosFalsos([V1, V2, V3_RUIM]), backup: false, env: ENV }),
    (erro) => /syntax error/.test(erro.message) && erro.semEfeito === true
  )
  assert.deepEqual(retrato(direto.arquivo), antes, 'sem schema pela metade: nem a coluna nem a tabela da v2')

  // Pela porta: o passo do banco falha sem efeito, o ponteiro fica e o item volta a preparado.
  const { base, casa, arquivo } = await instalacao(t, [V1, V2, V3_RUIM])
  const antesDaPorta = retrato(arquivo)
  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE, migrar: migrarPelaPorta })
  assert.equal(r.passos[0].passo, 'banco')
  assert.equal(r.passos[0].falhou, true)
  assert.equal(r.passos[0].efeito, false, 'rollback: o banco não mudou')
  assert.equal(r.estado, 'preparado', JSON.stringify(r.passos))
  assert.equal(lerAtual(base).sha, SHA_N, 'o ponteiro não andou')
  assert.deepEqual(retrato(arquivo), antesDaPorta)
  assert.deepEqual(retrato(arquivo).versoes, [1])
})

test('migrar duas vezes não muda nada: a segunda não aplica, não faz backup e deixa os bytes iguais', (t) => {
  assert.equal(typeof banco.migrarBancosDaCasa, 'function', MSG_SEM_PORTA)
  const { pastaBanco, arquivo } = casaIsolada(t)
  bancoNaV1(arquivo)
  const bancos = bancosFalsos([V1, V2])

  const primeira = banco.migrarBancosDaCasa({ pastaBanco, bancos, env: ENV, agora: '2026-12-25T10:00:00.000Z' })
  assert.deepEqual(primeira.bancos.omni.aplicadas, [2])
  assert.ok(primeira.backup && existsSync(join(primeira.backup, 'omni.db')), 'backup antes de migrar banco existente')
  assert.deepEqual(retrato(join(primeira.backup, 'omni.db')).versoes, [1], 'o backup é do banco de antes')
  const bytes = hashDoArquivo(arquivo)
  const pastas = readdirSync(pastaBanco).sort()

  const segunda = banco.migrarBancosDaCasa({ pastaBanco, bancos, env: ENV, agora: '2026-12-25T10:05:00.000Z' })
  assert.deepEqual(segunda.bancos.omni.aplicadas, [], 'nada a aplicar')
  assert.equal(segunda.backup, null, 'sem migração, sem backup')
  assert.equal(hashDoArquivo(arquivo), bytes, 'bytes iguais depois da segunda')
  assert.deepEqual(readdirSync(pastaBanco).sort(), pastas)
  assert.deepEqual(retrato(arquivo).versoes, [1, 2])
})

test('a migração confere a raiz dentro da trava do banco: recusada ali, nada é aplicado', (t) => {
  assert.equal(typeof banco.migrarBancosDaCasa, 'function', MSG_SEM_PORTA)
  const { pastaBanco, arquivo } = casaIsolada(t)
  bancoNaV1(arquivo)
  const antes = retrato(arquivo)
  const { DatabaseSync } = carregarSqlite()
  let travaNaMao = null
  const conferente = {
    base: null,
    identidade: null,
    recusas: [],
    // Quem confere tenta pegar a trava de escrita numa segunda conexão: ocupada = a conferência está na trava.
    decidir(operacao) {
      const outra = new DatabaseSync(arquivo)
      try {
        outra.exec('PRAGMA busy_timeout = 0')
        outra.exec('BEGIN IMMEDIATE')
        outra.exec('ROLLBACK')
        travaNaMao = false
      } catch (erro) {
        travaNaMao = /locked|busy/i.test(String(erro?.message))
      } finally {
        outra.close()
      }
      return operacao === OPERACAO_MIGRACAO ? 'recusar' : 'executar'
    },
    decidirNaTroca: () => 'recusar'
  }
  assert.throws(
    () => comConferenciaNaTrava(conferente, 'varredura.daily-scan', () =>
      banco.migrarBancosDaCasa({ pastaBanco, bancos: bancosFalsos([V1, V2]), backup: false, env: ENV })),
    (erro) => erro.code === 'OMNI_COMPATIBILIDADE_RECUSADA'
  )
  assert.deepEqual(conferente.recusas.map((r) => [r.operacao, r.momento]), [[OPERACAO_MIGRACAO, 'antes-da-migracao']])
  assert.equal(travaNaMao, true, 'a conferência roda com a trava de escrita do banco na mão')
  assert.deepEqual(retrato(arquivo), antes, 'nada aplicado')
})

// EN4.6 · Costura: a foto do backup sai com a trava de escrita na mão. Logo depois da foto, um escritor
// de outra conexão tenta gravar sem espera: tem de dar ocupado. Com a foto fora da trava, ele gravaria
// entre a foto e a migração, e a linha dele não estaria no backup que diz ser "o banco de antes".
test('EN4.6: nenhum escritor grava entre a foto do backup e a migração; o que chega depois espera e cai no esquema novo', (t) => {
  const { pastaBanco, arquivo } = casaIsolada(t)
  bancoNaV1(arquivo)
  const { DatabaseSync } = carregarSqlite()
  let tentativa = null
  const r = banco.migrarBancosDaCasa({
    pastaBanco, bancos: bancosFalsos([V1, V2]), env: ENV, agora: '2026-12-25T11:00:00.000Z',
    aposFoto: () => {
      const outra = new DatabaseSync(arquivo)
      try {
        outra.exec('PRAGMA busy_timeout = 0')
        outra.exec("INSERT INTO notas (texto) VALUES ('no-meio')")
        tentativa = 'gravou'
      } catch (erro) {
        tentativa = /locked|busy/i.test(String(erro?.message)) ? 'ocupado' : String(erro?.message)
      } finally {
        outra.close()
      }
    }
  })
  assert.equal(tentativa, 'ocupado', 'entre a foto e a migração a trava de escrita está na mão: ninguém grava')
  assert.deepEqual(r.bancos.omni.aplicadas, [2])
  assert.ok(r.backup)
  const foto = retrato(join(r.backup, 'omni.db'))
  assert.deepEqual([foto.versoes, foto.notas], [[1], ['antes']], 'a foto é o banco de antes, sem nada do meio')
  comBanco(arquivo, [V1, V2], (db) => db.prepare("INSERT INTO notas (texto, etiqueta) VALUES ('depois', 'x')").run(), ENV)
  assert.deepEqual(retrato(arquivo).notas, ['antes', 'depois'], 'quem chega depois grava já no esquema novo')
})

test('EN4.6: banco com a escrita presa além do prazo recusa sem mudar nada, sem backup, e a retomada migra', (t) => {
  const { pastaBanco, arquivo } = casaIsolada(t)
  bancoNaV1(arquivo)
  const antes = retrato(arquivo)
  const { DatabaseSync } = carregarSqlite()
  const escritor = new DatabaseSync(arquivo)
  t.after(() => { try { escritor.close() } catch { /* já fechado */ } })
  escritor.exec('BEGIN IMMEDIATE')
  assert.throws(
    () => banco.migrarBancosDaCasa({ pastaBanco, bancos: bancosFalsos([V1, V2]), env: ENV, agora: '2026-12-25T11:10:00.000Z' }),
    (erro) => erro.code === 'OMNI_BANCO_OCUPADO' && erro.semEfeito === true
  )
  escritor.exec('ROLLBACK')
  escritor.close()
  assert.deepEqual(retrato(arquivo), antes, 'recusa honesta: nada aplicado')
  assert.deepEqual(readdirSync(pastaBanco).filter((nome) => nome.startsWith('antes-da-migracao')), [], 'sem trava, sem foto')
  const retomada = banco.migrarBancosDaCasa({ pastaBanco, bancos: bancosFalsos([V1, V2]), env: ENV, agora: '2026-12-25T11:11:00.000Z' })
  assert.deepEqual(retomada.bancos.omni.aplicadas, [2])
  assert.deepEqual(retrato(arquivo).versoes, [1, 2])
})

// Pela porta: o escritor segura a escrita enquanto a migração espera e, ao soltar, confirma uma linha dele.
// O banco mudou, mas não pela porta: a recusa é sem efeito, o item volta a preparado (não fica incerto nem
// dispara volta) e a linha do escritor fica. A retomada ativa.
test('EN4.6: pela porta, banco ocupado é falha sem efeito: preparado, a linha do escritor fica e a retomada ativa', async (t) => {
  const migrarPelaPorta = await aplicador()
  const { base, casa, arquivo } = await instalacao(t, [V1, V2])
  const { DatabaseSync } = carregarSqlite()
  const migrarComEscritor = async (args) => {
    const escritor = new DatabaseSync(arquivo)
    escritor.exec('BEGIN IMMEDIATE')
    try {
      return await migrarPelaPorta(args)
    } finally {
      escritor.exec("INSERT INTO notas (texto) VALUES ('do-escritor')")
      escritor.exec('COMMIT')
      escritor.close()
    }
  }
  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE, migrar: migrarComEscritor })
  assert.equal(r.passos[0].passo, 'banco')
  assert.equal(r.passos[0].falhou, true)
  // P1 · A migração prova a quiescência antes de esperar a trava: com o escritor aberto, recusa já pela
  // conexão aberta, sem efeito, com o motivo e o que fazer.
  assert.match(r.passos[0].erro, /Outra conexão está aberta em omni\.db .*nada mudou/)
  assert.equal(r.passos[0].efeito, false, 'o que o escritor gravou não é efeito da porta')
  assert.equal(r.estado, 'preparado', JSON.stringify(r.passos))
  assert.equal(lerAtual(base).sha, SHA_N, 'o ponteiro não andou')
  assert.deepEqual(retrato(arquivo).notas, ['antes', 'do-escritor'], 'o trabalho vivo não foi morto nem desfeito')
  assert.deepEqual(retrato(arquivo).versoes, [1])

  const retomada = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE, migrar: migrarPelaPorta })
  assert.equal(retomada.estado, 'aplicado', JSON.stringify(retomada.passos ?? retomada))
  assert.deepEqual(retrato(arquivo).versoes, [1, 2])
  assert.deepEqual(retrato(arquivo).notas, ['antes', 'do-escritor'])
})

// EN4.6 · Janela entre o preparo (volta guardada) e o DDL, pelo aplicador real: o commit feito nela volta
// na reversão, porque a volta restaura a foto tirada dentro da trava e não a do preparo. O segundo banco
// falha (a transação dele desfaz): ele não foi mudado pela ativação e fica como está, com o que foi
// gravado nele na janela.
const A1 = Object.freeze({ versao: 1, nome: 'fila', sql: 'CREATE TABLE fila (id INTEGER PRIMARY KEY, item TEXT NOT NULL)' })
const A2_RUIM = Object.freeze({ versao: 2, nome: 'quebrada', sql: 'CREATE TABLE (' })
const actionsFalso = (migracoes) => ({ actions: { arquivo: 'actions.db', migracoes } })
function lerFila(arquivo) {
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(arquivo, { readOnly: true })
  try {
    return {
      versoes: db.prepare('SELECT versao FROM _migracoes ORDER BY versao').all().map((l) => l.versao),
      itens: db.prepare('SELECT item FROM fila ORDER BY id').all().map((l) => l.item)
    }
  } finally {
    db.close()
  }
}

test('EN4.6: pela porta, o commit entre o preparo e o DDL volta na reversão pela foto da trava, com falha do segundo banco', async (t) => {
  const migrarPelaPorta = await aplicador()
  assert.equal(migrarPelaPorta.fotografaNaTrava, true, 'o aplicador real declara que fotografa na trava')
  const { base, casa, pastaBanco, arquivo } = await instalacao(t, [V1, V2], { extraVelha: actionsFalso([A1]), extraNova: actionsFalso([A1, A2_RUIM]) })
  const arquivoActions = join(pastaBanco, 'actions.db')
  comBanco(arquivoActions, [A1], () => {}, ENV)
  // O migrar da porta é o aplicador real; antes dele, já com a volta guardada, outro processo confirma uma
  // linha em cada banco.
  const comEscritaNaJanela = Object.assign(async (args) => {
    comBanco(arquivo, [V1], (db) => db.prepare("INSERT INTO notas (texto) VALUES ('na-janela')").run(), ENV)
    comBanco(arquivoActions, [A1], (db) => db.prepare("INSERT INTO fila (item) VALUES ('na-janela')").run(), ENV)
    return migrarPelaPorta(args)
  }, { fotografaNaTrava: true })

  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE, migrar: comEscritaNaJanela })
  assert.equal(r.passos[0].passo, 'banco')
  assert.equal(r.passos[0].falhou, true, 'o segundo banco falha no DDL')
  assert.equal(r.passos[0].efeito, true, 'o primeiro banco migrou: efeito incerto, volta sozinha')
  assert.equal(r.volta?.voltou, true, JSON.stringify(r.volta?.passos ?? r))
  assert.equal(r.estado, 'preparado')
  assert.equal(r.volta.recuperacaoNecessaria, false, 'com foto da trava a volta prova a recuperação')
  assert.equal(r.volta.banco.regra, 'foto-da-trava')
  const omni = retrato(arquivo)
  assert.deepEqual(omni.versoes, [1], 'o banco migrado voltou ao esquema de antes')
  assert.deepEqual(omni.notas, ['antes', 'na-janela'], 'o commit da janela está na cópia usada na reversão')
  assert.deepEqual(lerFila(arquivoActions), { versoes: [1], itens: ['na-janela'] }, 'o segundo banco não foi mudado e fica como está')
  assert.equal(lerAtual(base).sha, SHA_N)
})

test('EN4.6: aplicador que diz fotografar e migra sem foto não deixa a volta calada na versão nova', async (t) => {
  const migrarPelaPorta = await aplicador()
  const { base, casa, pastaBanco, arquivo } = await instalacao(t, [V1, V2], { extraVelha: actionsFalso([A1]), extraNova: actionsFalso([A1, A2_RUIM]) })
  comBanco(join(pastaBanco, 'actions.db'), [A1], () => {}, ENV)
  const semFoto = Object.assign(async ({ fotoEm, ...resto }) => migrarPelaPorta(resto), { fotografaNaTrava: true })
  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE, migrar: semFoto })
  assert.deepEqual(retrato(arquivo).versoes, [1], 'sem foto, o banco migrado volta pela volta do preparo')
  // EN4.6 (gate da PR #52): foto ausente é a mesma contingência; a volta pela cópia do preparo não é
  // "voltou": degradado, com recuperação necessária e a cópia de depois guardada com o esquema novo.
  assert.equal(r.volta?.voltou, false, JSON.stringify(r.volta?.passos ?? r))
  assert.equal(r.estado, 'degradado')
  assert.equal(r.volta.recuperacaoNecessaria, true)
  assert.deepEqual(r.volta.banco.semFotoDaTrava, ['omni.db'])
  assert.deepEqual(retrato(join(r.volta.preservado, 'omni.db')).versoes, [1, 2], 'o banco de depois fica inteiro na cópia preservada')
})

test('o instalador da casa (executor instalar) migra a casa antiga pelo caminho explícito, com backup antes', async (t) => {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-en44-instalar-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const env = { ...process.env, OMNI_HOME: pasta, OMNI_CASA_BANCO: join(pasta, 'banco') }
  const arquivo = arquivoDoBanco(pasta, 'omni', env)
  comBanco(arquivo, [MIGRACOES_OMNI[0]], (db) => {
    db.exec(`INSERT INTO documentos (id, formato, conteudo, sha256, bytes, origem_maquina, criado_em, atualizado_em)
      VALUES ('claude-projects/p/memory/a.md', 'md', 'a', 'sha-a', 1, 'pc', 't0', 't0')`)
  }, env)
  const bytesAntes = hashDoArquivo(arquivo)
  let saida = ''
  let erro = ''
  const codigo = await rodarExecutor(['instalar'], { env, saida: { write: (x) => { saida += x } }, erro: { write: (x) => { erro += x } } })
  assert.equal(codigo, 0, erro)
  const json = JSON.parse(saida)
  assert.equal(json.bancos.omni.migracao, 6)
  assert.deepEqual(json.bancos.omni.aplicadas, [2, 3, 4, 5, 6])
  assert.ok(json.backup, 'o instalador guarda o banco antes de migrar')
  const copia = join(json.backup, 'omni.db')
  assert.deepEqual(retrato(copia).versoes, [1])
  assert.notEqual(hashDoArquivo(arquivo), bytesAntes)
  const situacao = comBancoDaCasa(pasta, 'omni', (db) => ({
    documento: db.prepare('SELECT conteudo FROM documentos WHERE id = ?').get('claude-projects/p/memory/a.md')?.conteudo,
    situacao: banco.situacaoDoEsquema(db)
  }), env)
  assert.deepEqual(situacao, { documento: 'a', situacao: { estado: 'em-dia', pendentes: [] } })
})
