// Conexão por processo do hook: o executável curto do hook reaproveita a conexão do mesmo banco em vez de
// abrir, conferir o esquema e fechar a cada chamada; só volta conexão limpa, e processo que não liga segue
// no abre-e-fecha de sempre.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { ativarConexaoPorProcesso, comBanco, comBancoDaCasa, exigirQuiescencia, situacaoDoEsquema } from '../runtime/casa/banco.mjs'

const M1 = { versao: 1, nome: 't', sql: 'CREATE TABLE t (v INTEGER)' }
const M2 = { versao: 2, nome: 'u', sql: 'CREATE TABLE u (v INTEGER)' }
// Limpeza que nunca lança: conexão vazada trava a pasta no Windows, e o EPERM do finally não pode
// engolir a asserção que aponta o vazamento.
const limpar = (pasta) => { try { rmSync(pasta, { recursive: true, force: true }) } catch {} }
const temporaria = (rotulo) => mkdtempSync(join(tmpdir(), `omni-conexao-${rotulo}-`))

async function comConexaoPorProcesso(corpo) {
  const desligar = ativarConexaoPorProcesso()
  try {
    return await corpo()
  } finally {
    desligar()
  }
}

test('sem ligar, cada chamada abre e fecha a própria conexão (o padrão de sempre)', () => {
  const pasta = temporaria('padrao')
  try {
    const arquivo = join(pasta, 't.db')
    const primeira = comBanco(arquivo, [M1], (db) => db)
    const segunda = comBanco(arquivo, [M1], (db) => db)
    assert.notEqual(primeira, segunda)
    assert.equal(primeira.isOpen, false, 'a conexão fecha ao fim da chamada')
    assert.equal(segunda.isOpen, false)
  } finally {
    limpar(pasta)
  }
})

test('ligada, a segunda chamada ao mesmo arquivo reaproveita a conexão e a desativação fecha tudo', async () => {
  const pasta = temporaria('reuso')
  try {
    const arquivo = join(pasta, 't.db')
    let guardada
    await comConexaoPorProcesso(() => {
      const primeira = comBanco(arquivo, [M1], (db) => {
        db.prepare('INSERT INTO t (v) VALUES (1)').run()
        return db
      })
      const segunda = comBanco(arquivo, [M1], (db) => db)
      assert.equal(segunda, primeira, 'a mesma conexão volta para a próxima chamada')
      assert.equal(primeira.isOpen, true, 'a conexão segue aberta entre as chamadas')
      assert.equal(comBanco(arquivo, [M1], (db) => db.prepare('SELECT count(*) AS n FROM t').get().n), 1)
      guardada = primeira
    })
    assert.equal(guardada.isOpen, false, 'desligar fecha as conexões guardadas')
  } finally {
    limpar(pasta)
  }
})

test('ligada, transação deixada aberta pelo uso não volta: a conexão fecha e a gravação solta se perde como antes', async () => {
  const pasta = temporaria('transacao')
  try {
    const arquivo = join(pasta, 't.db')
    await comConexaoPorProcesso(() => {
      const suja = comBanco(arquivo, [M1], (db) => {
        db.exec('BEGIN')
        db.prepare('INSERT INTO t (v) VALUES (7)').run()
        return db
      })
      assert.equal(suja.isOpen, false, 'conexão em transação não fica guardada')
      const proxima = comBanco(arquivo, [M1], (db) => db)
      assert.notEqual(proxima, suja)
      assert.equal(comBanco(arquivo, [M1], (db) => db.prepare('SELECT count(*) AS n FROM t').get().n), 0,
        'a transação solta não vira gravação')
    })
  } finally {
    limpar(pasta)
  }
})

test('ligada, uso que lança fecha a conexão e a próxima chamada abre outra', async () => {
  const pasta = temporaria('lanca')
  try {
    const arquivo = join(pasta, 't.db')
    await comConexaoPorProcesso(() => {
      let vista
      assert.throws(() => comBanco(arquivo, [M1], (db) => {
        vista = db
        throw new Error('falha no uso')
      }), /falha no uso/)
      assert.equal(vista.isOpen, false, 'a conexão do uso que lançou foi fechada')
      assert.notEqual(comBanco(arquivo, [M1], (db) => db), vista)
    })
  } finally {
    limpar(pasta)
  }
})

test('ligada, chamada aninhada ao mesmo arquivo usa outra conexão e nunca fecha a de fora', async () => {
  const pasta = temporaria('aninhada')
  try {
    const arquivo = join(pasta, 't.db')
    let dentro
    let fora
    await comConexaoPorProcesso(() => {
      comBanco(arquivo, [M1], () => null) // aquece: deixa uma guardada
      const resultado = comBanco(arquivo, [M1], (conexaoDeFora) => {
        fora = conexaoDeFora
        assert.throws(() => comBanco(arquivo, [M1], () => { throw new Error('aninhada lança') }), /aninhada lança/)
        dentro = comBanco(arquivo, [M1], (db) => db)
        assert.notEqual(dentro, fora, 'a aninhada não recebe a conexão em uso')
        fora.prepare('INSERT INTO t (v) VALUES (3)').run()
        return fora.prepare('SELECT count(*) AS n FROM t').get().n
      })
      assert.equal(resultado, 1, 'a conexão de fora seguiu útil depois das aninhadas')
    })
    assert.equal(dentro.isOpen, false, 'a conexão que a aninhada devolveu não vaza: fecha com as demais')
    assert.equal(fora.isOpen, false)
  } finally {
    limpar(pasta)
  }
})

test('ligada, conexão de migração pendente (só leitura) nunca fica guardada', async () => {
  const pasta = temporaria('pendente')
  try {
    const arquivo = join(pasta, 't.db')
    comBanco(arquivo, [M1], () => null) // banco na v1, não vazio
    await comConexaoPorProcesso(() => {
      const primeira = comBanco(arquivo, [M1, M2], (db) => db)
      assert.equal(primeira.isOpen, false, 'a de migração pendente fecha ao fim da chamada')
      assert.notEqual(comBanco(arquivo, [M1, M2], (db) => db), primeira)
    })
  } finally {
    limpar(pasta)
  }
})

test('ligada, o desligamento por ambiente vale também para a conexão guardada', async () => {
  const pasta = temporaria('desligado')
  try {
    await comConexaoPorProcesso(() => {
      comBancoDaCasa(pasta, 'omni', () => null)
      assert.throws(() => comBancoDaCasa(pasta, 'omni', () => null, { ...process.env, OMNI_CASA_SEM_SQLITE: '1' }),
        /OMNI_CASA_SEM_SQLITE/)
    })
  } finally {
    limpar(pasta)
  }
})

test('ligada, o mesmo arquivo pedido com outro contrato de migrações não recebe a conexão em dia do contrato antigo', async () => {
  const pasta = temporaria('contrato')
  try {
    const arquivo = join(pasta, 't.db')
    await comConexaoPorProcesso(() => {
      const antiga = comBanco(arquivo, [M1], (db) => db)
      assert.equal(antiga.isOpen, true, 'a conexão do contrato [M1] ficou guardada')
      const nova = comBanco(arquivo, [M1, M2], (db) => ({ db, situacao: situacaoDoEsquema(db)?.estado }))
      assert.notEqual(nova.db, antiga, 'contrato diferente reabre e confere o esquema de novo')
      assert.equal(nova.situacao, 'migracao-pendente', 'o banco na v1 está atrás do contrato [M1, M2]')
      assert.equal(antiga.isOpen, false, 'a conexão do contrato antigo fecha em vez de servir')
    })
  } finally {
    limpar(pasta)
  }
})

// Processo filho que liga a conexão por processo, grava, avisa e segura a conexão até mandarem sair.
const FILHO_QUE_SEGURA = [
  'const { ativarConexaoPorProcesso, comBanco } = await import(process.env.OMNI_TESTE_BANCO)',
  'ativarConexaoPorProcesso()',
  'const M1 = { versao: 1, nome: \'t\', sql: \'CREATE TABLE t (v INTEGER)\' }',
  'comBanco(process.env.OMNI_TESTE_ARQUIVO, [M1], (db) => db.prepare(\'INSERT INTO t (v) VALUES (42)\').run())',
  'process.stdout.write(\'pronto\\n\')',
  'process.stdin.once(\'data\', () => process.exit(0))'
].join('\n')

test('G4: a quiescência recusa enquanto um processo do hook segura a conexão e libera depois da saída normal, sem perder a gravação', async () => {
  const pasta = temporaria('quiescencia')
  try {
    const arquivo = join(pasta, 't.db')
    const filho = spawn(process.execPath, ['--input-type=module', '-e', FILHO_QUE_SEGURA], {
      env: { ...process.env, OMNI_TESTE_BANCO: new URL('../runtime/casa/banco.mjs', import.meta.url).href, OMNI_TESTE_ARQUIVO: arquivo },
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
    })
    let erroDoFilho = ''
    filho.stderr.on('data', (parte) => { erroDoFilho += parte })
    const saida = new Promise((resolver) => filho.once('exit', resolver))
    await new Promise((resolver, rejeitar) => {
      filho.stdout.on('data', (parte) => { if (String(parte).includes('pronto')) resolver() })
      filho.once('exit', (codigo) => rejeitar(new Error(`o filho saiu antes de ficar pronto (${codigo}): ${erroDoFilho}`)))
    })
    assert.throws(() => exigirQuiescencia(arquivo, process.env, { esperaMs: 100 }), { code: 'OMNI_BANCO_COM_CONEXAO' },
      'com o hook segurando a conexão, a troca ou importação é recusada')
    filho.stdin.write('sair\n')
    assert.equal(await saida, 0, 'o processo do hook sai normalmente')
    assert.deepEqual(exigirQuiescencia(arquivo, process.env, { esperaMs: 100 }), { arquivo, modo: 'delete' },
      'depois da saída normal a quiescência é provada')
    assert.equal(comBanco(arquivo, [M1], (db) => db.prepare('SELECT v FROM t').get().v), 42, 'a gravação do processo que segurava a conexão ficou')
  } finally {
    limpar(pasta)
  }
})

test('o executável do hook abre o omni.db uma vez por UserPromptSubmit e a casa sai limpa ao fim', () => {
  const base = temporaria('hook')
  try {
    const contador = join(base, 'contar.cjs')
    writeFileSync(contador, [
      "const sqlite = require('node:sqlite')",
      "const { syncBuiltinESMExports } = require('node:module')",
      'const Original = sqlite.DatabaseSync',
      'let aberturas = 0',
      'sqlite.DatabaseSync = class extends Original { constructor (...a) { super(...a); if (String(a[0]).endsWith(\'omni.db\')) aberturas += 1 } }',
      'syncBuiltinESMExports()',
      "process.on('exit', () => require('node:fs').writeFileSync(process.env.OMNI_TESTE_CONTA, String(aberturas)))"
    ].join('\n'))
    const raiz = resolve(import.meta.dirname, '..')
    const env = { ...process.env, OMNI_HOME: join(base, 'casa'), CLAUDE_PLUGIN_DATA: join(base, 'plugin'), OMNI_TESTE_CONTA: join(base, 'conta.txt') }
    delete env.OMNI_CASA_BANCO
    delete env.OMNI_CASA_SEM_SQLITE
    const hook = (input) => spawnSync(process.execPath, ['--require', contador, join(raiz, 'runtime', 'hook-contexto.mjs')], {
      input: JSON.stringify(input), encoding: 'utf8', env, windowsHide: true, cwd: raiz
    })
    const sessao = 'sessao-conexao-processo'
    assert.equal(hook({ hook_event_name: 'UserPromptSubmit', session_id: sessao, prompt: '/omni:omni', cwd: base }).status, 0)
    const r = hook({ hook_event_name: 'UserPromptSubmit', session_id: sessao, prompt: 'qual o estado da varredura de ontem?', cwd: base })
    assert.equal(r.status, 0, r.stderr)
    const aberturas = Number(readFileSync(join(base, 'conta.txt'), 'utf8'))
    assert.equal(aberturas, 1, `o UserPromptSubmit abriu o omni.db ${aberturas} vezes (antes: uma dúzia)`)
    rmSync(join(base, 'casa'), { recursive: true }) // conexão presa no Windows impediria apagar
  } finally {
    limpar(base)
  }
})
