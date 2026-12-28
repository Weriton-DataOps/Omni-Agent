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

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

import { caminhoRegistroAutoridade } from '../runtime/autoridade-efeito.mjs'
import * as banco from '../runtime/casa/banco.mjs'
import { MIGRACOES_OMNI } from '../runtime/casa/esquemas.mjs'
import { ativarPeloInstalador } from '../runtime/casa/migracao-pela-porta.mjs'
import { rodarExecutor } from '../runtime/executor.mjs'
import { caminhoDaContencao, caminhoDoEstadoDaAtivacao, lerEstadoDaAtivacao } from '../runtime/porta-ativacao.mjs'
import { AUTORIDADE_DO_DONO, ENV, SHA_N, SHA_N1, VERSAO_N, instalacaoDaPorta, versoesELinhas as versoesEValores } from './fixtures/porta-versao-falsa.mjs'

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

// --- Prova isolada da integração (RL-20/22): ativarPeloInstalador, desligada ---------------------------
// ativarVersao com migrarPelaPorta no lugar do passo de banco e do ponteiro do instalador. Base, versões e
// casa de mentira (fixtures/porta-versao-falsa.mjs); a autoridade é o comando direto do dono para a
// instalação do sha (missão), nunca concessão B2 nem DP4.

const soOmni = (migracoes, extra = {}) => ({ omni: { arquivo: 'omni.db', migracoes }, ...extra })
const comActions = (omni, actions) => soOmni(omni, { actions: { arquivo: 'actions.db', migracoes: actions } })
const hashDe = (arquivo) => createHash('sha256').update(readFileSync(arquivo)).digest('hex')
const lerPonteiro = (base) => JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'))

async function casaDaPorta(t, { velha, nova, comando = true }) {
  const inst = await instalacaoDaPorta(t, { velha, nova, comando })
  const omni = join(inst.pastaBanco, 'omni.db')
  comBanco(omni, velha.omni.migracoes, (db) => db.prepare("INSERT INTO notas (texto) VALUES ('antes')").run(), ENV)
  if (velha.actions) comBanco(join(inst.pastaBanco, 'actions.db'), velha.actions.migracoes, (db) => db.prepare("INSERT INTO fila (item) VALUES ('antes')").run(), ENV)
  return { ...inst, omni, actions: join(inst.pastaBanco, 'actions.db') }
}

const transicoes = async (base) => (await lerEstadoDaAtivacao(base)).registros.map((r) => [r.de, r.para])

test('RL-20 · prova isolada: pela porta, a mesma pane no meio deixa estado gravado (ativacao-incerta, volta pela foto da trava, preparado) e a casa inteira na versão de antes', async (t) => {
  const { base, casa, omni, actions } = await casaDaPorta(t, { velha: comActions([V1], [A1]), nova: comActions([V1, V2], [A1, A2_RUIM]) })
  const r = await ativarPeloInstalador({ base, casa, sha: SHA_N1, env: ENV, autoridade: AUTORIDADE_DO_DONO })
  assert.deepEqual([r.ok, r.estado], [false, 'preparado'], JSON.stringify(r.ativacao.passos))
  assert.deepEqual([r.ativacao.passos[0].passo, r.ativacao.passos[0].falhou, r.ativacao.passos[0].efeito], ['banco', true, true], 'o primeiro banco migrou, o segundo falhou')
  assert.deepEqual([r.ativacao.volta.voltou, r.ativacao.volta.banco.regra, r.ativacao.volta.recuperacaoNecessaria], [true, 'foto-da-trava', false])
  assert.deepEqual(await transicoes(base), [['preparado', 'em-execucao'], ['em-execucao', 'ativacao-incerta'], ['ativacao-incerta', 'preparado']],
    'o estado fica gravado em versoes\\ativacao.json')
  // Contra o caminho real com a mesma pane (teste acima): omni [1,2] e actions [1], sem estado nenhum.
  assert.deepEqual(versoesEValores(omni, 'notas', 'texto'), { versoes: [1], linhas: ['antes'] }, 'o banco que migrou voltou pela foto')
  assert.deepEqual(versoesEValores(actions, 'fila', 'item'), { versoes: [1], linhas: ['antes'] }, 'o que falhou ficou como estava')
  assert.equal(lerPonteiro(base).sha, SHA_N, 'o ponteiro não andou')
  assert.equal(existsSync(caminhoDaContencao(base)), false)
})

test('RL-20 · prova isolada: volta que falha depois da pane vai a degradado com contenção gravada (a que o ps1 já lê) e a próxima ativação recusa', async (t) => {
  const { base, casa, omni } = await casaDaPorta(t, { velha: soOmni([V1]), nova: soOmni([V1, V2]) })
  // Plugin que recusa toda fixação: na ativação falha depois do banco migrar; na volta, falha de novo.
  const plugin = { ler: async () => ({ versao: VERSAO_N, raiz: join(base, 'versoes', SHA_N) }), fixar: async () => { throw new Error('plugin sintetico recusou') } }
  const r = await ativarPeloInstalador({ base, casa, sha: SHA_N1, env: ENV, autoridade: AUTORIDADE_DO_DONO, plugin })
  assert.deepEqual([r.ok, r.estado], [false, 'degradado'], JSON.stringify(r.ativacao.volta?.passos ?? r.ativacao.passos))
  assert.deepEqual((await transicoes(base)).at(-1), ['ativacao-incerta', 'degradado'])
  const contencao = JSON.parse(readFileSync(caminhoDaContencao(base), 'utf8'))
  assert.deepEqual([contencao.estado, contencao.decide], ['degradado', 'dono'])
  assert.match(contencao.motivo, /^plugin: plugin sintetico recusou/)
  assert.deepEqual(versoesEValores(omni, 'notas', 'texto'), { versoes: [1], linhas: ['antes'] }, 'o banco voltou antes do plugin falhar de novo')
  assert.equal(lerPonteiro(base).sha, SHA_N)
  const denovo = await ativarPeloInstalador({ base, casa, sha: SHA_N1, env: ENV, autoridade: AUTORIDADE_DO_DONO })
  assert.deepEqual([denovo.ok, denovo.estado, denovo.ativacao.motivo], [false, 'recusado', 'contencao'])
})

test('RL-20 · prova isolada: sem autoridade a porta recusa sem efeito (B2 não ligado): sem origem, ou origem do dono sem comando registrado', async (t) => {
  const { base, casa, omni } = await casaDaPorta(t, { velha: soOmni([V1]), nova: soOmni([V1, V2]), comando: false })
  const bytes = hashDe(omni)
  const semOrigem = await ativarPeloInstalador({ base, casa, sha: SHA_N1, env: ENV })
  const semComando = await ativarPeloInstalador({ base, casa, sha: SHA_N1, env: ENV, autoridade: AUTORIDADE_DO_DONO })
  assert.deepEqual([semOrigem.estado, semOrigem.ativacao.motivo, semOrigem.ativacao.conferencia.concessao.motivo], ['recusado', 'concessao', 'sem-origem'])
  assert.deepEqual([semComando.estado, semComando.ativacao.motivo, semComando.ativacao.conferencia.concessao.motivo], ['recusado', 'concessao', 'sem-concessao-registrada'])
  assert.equal(hashDe(omni), bytes)
  assert.equal(existsSync(caminhoDoEstadoDaAtivacao(base)), false, 'recusa antes do preparo: nenhum estado')
  assert.equal(lerPonteiro(base).sha, SHA_N)
})

test('RL-20 · prova isolada: o aplicador migra com o mesmo ambiente da ativação (banco desligado no ambiente: o passo de banco falha sem efeito)', async (t) => {
  const { base, casa, omni } = await casaDaPorta(t, { velha: soOmni([V1]), nova: soOmni([V1, V2]) })
  const r = await ativarPeloInstalador({ base, casa, sha: SHA_N1, env: Object.freeze({ OMNI_CASA_SEM_SQLITE: '1' }), autoridade: AUTORIDADE_DO_DONO })
  assert.deepEqual([r.estado, r.ativacao.passos[0].passo, r.ativacao.passos[0].efeito], ['preparado', 'banco', false], JSON.stringify(r.ativacao.passos))
  assert.match(r.ativacao.passos[0].erro, /OMNI_CASA_SEM_SQLITE/)
  assert.deepEqual(versoesEValores(omni, 'notas', 'texto').versoes, [1])
})

test('RL-20 · prova isolada: o caminho real não chama a integração; só o aplicador a define e nada do executor, do instalador da casa ou do ps1 a importa', () => {
  const raiz = resolve(import.meta.dirname, '..')
  const citam = []
  const varrer = (pasta) => {
    for (const nome of readdirSync(pasta)) {
      const caminho = join(pasta, nome)
      if (statSync(caminho).isDirectory()) { if (nome !== 'node_modules') varrer(caminho); continue }
      if (!/\.(mjs|js|ps1|vbs|cmd|json)$/.test(nome)) continue
      if (/ativarPeloInstalador/.test(readFileSync(caminho, 'utf8'))) citam.push(caminho.slice(raiz.length + 1).replaceAll('\\', '/'))
    }
  }
  for (const pasta of ['runtime', 'scripts', 'hooks', 'adaptadores', 'executor', 'dist']) if (existsSync(join(raiz, pasta))) varrer(join(raiz, pasta))
  assert.deepEqual(citam, ['runtime/casa/migracao-pela-porta.mjs'])
  // O ps1 já está na varredura acima (não cita a integração); o executor e o instalador da casa não importam
  // nem a porta nem o aplicador.
  const importa = /(?:from\s+|import\s*\(\s*)['"][^'"]*(?:migracao-pela-porta|porta-ativacao)\.mjs['"]/
  for (const arquivo of ['runtime/executor.mjs', 'runtime/casa/instalar-casa.mjs']) {
    assert.doesNotMatch(readFileSync(join(raiz, arquivo), 'utf8'), importa, `${arquivo} segue fora da porta`)
  }
})

// Caracterização do descompasso normativo (sem mudar texto nem código): o contrato de compatibilidade diz que
// o EN4.4 se aplica pelo aplicador da porta (`aplicacao.migracao-so-pela-porta` → migrarPelaPorta), mas quem
// migra banco existente em produção é o instalar da casa e a importação de pacote, direto por
// migrarBancosDaCasa. Ligar o instalador à porta (opção a) ou assumir o instalador e podar a porta (opção b)
// deixa este teste vermelho de propósito: ele marca o estado de hoje, não uma regra.
test('RL-20 · descompasso EN4.4 fixado: o contrato aponta migrarPelaPorta, mas só instalarCasa e importarCasa migram banco existente em produção, sem a porta; a porta e o aplicador não têm chamador', () => {
  const raiz = resolve(import.meta.dirname, '..')
  const contrato = JSON.parse(readFileSync(join(raiz, 'contratos', 'fundacao', 'compatibilidade.json'), 'utf8'))
  assert.deepEqual(contrato.aplicacao['migracao-so-pela-porta'], { en: 'EN4.4', modulo: 'runtime/casa/migracao-pela-porta.mjs', exportacao: 'migrarPelaPorta' })
  const chamadores = { migrarBancosDaCasa: [], migrarPelaPorta: [], ativarVersao: [], voltarVersao: [] }
  const definidos = { migrarBancosDaCasa: 'runtime/casa/banco.mjs', migrarPelaPorta: 'runtime/casa/migracao-pela-porta.mjs', ativarVersao: 'runtime/porta-ativacao.mjs', voltarVersao: 'runtime/porta-ativacao.mjs' }
  const varrer = (pasta) => {
    for (const nome of readdirSync(pasta)) {
      const caminho = join(pasta, nome)
      if (statSync(caminho).isDirectory()) { if (nome !== 'node_modules') varrer(caminho); continue }
      if (!/\.(mjs|js|ps1)$/.test(nome)) continue
      const relativo = caminho.slice(raiz.length + 1).replaceAll('\\', '/')
      // só código: comentário de linha e de bloco saem antes de procurar a chamada
      const codigo = readFileSync(caminho, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(?:\/\/|#).*$/gm, '')
      for (const funcao of Object.keys(chamadores)) {
        if (relativo !== definidos[funcao] && new RegExp(`\\b${funcao}\\(`).test(codigo)) chamadores[funcao].push(relativo)
      }
      for (const modulo of Object.keys(importam)) {
        if (new RegExp(`(?:from\\s+|import\\s*\\(\\s*)['"][^'"]*/${modulo}['"]`).test(codigo)) importam[modulo].push(relativo)
      }
    }
  }
  const importam = { 'porta-ativacao.mjs': [], 'regressao-confirmada.mjs': [], 'migracao-pela-porta.mjs': [] }
  for (const pasta of ['runtime', 'scripts', 'hooks', 'servicos', 'apps', 'adaptadores']) if (existsSync(join(raiz, pasta))) varrer(join(raiz, pasta))
  for (const lista of Object.values(chamadores)) lista.sort()
  assert.deepEqual(chamadores, {
    // os dois caminhos que migram de verdade, fora da porta
    migrarBancosDaCasa: ['runtime/casa/instalar-casa.mjs', 'runtime/casa/migracao-pela-porta.mjs', 'runtime/casa/pacote-casa.mjs'],
    // o aplicador do contrato só é chamado pela integração desligada (ativarPeloInstalador, sem chamador)
    migrarPelaPorta: [],
    ativarVersao: ['runtime/casa/migracao-pela-porta.mjs'],
    // a volta só é chamada pela regressão confirmada (EN5.13), que também não tem chamador de produção
    voltarVersao: ['runtime/regressao-confirmada.mjs']
  })
  for (const lista of Object.values(importam)) lista.sort()
  assert.deepEqual(importam, {
    'porta-ativacao.mjs': ['runtime/casa/migracao-pela-porta.mjs', 'runtime/regressao-confirmada.mjs'],
    'regressao-confirmada.mjs': [],
    'migracao-pela-porta.mjs': []
  }, 'a porta só é importada pelo aplicador e pela regressão confirmada; nenhum dos dois é importado por código de produção')
})
