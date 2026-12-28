// P1 · Volta de ponta a ponta, isolada. Numa casa temporária: instalar a versão N com dados, migrar para
// N+1 (uma migração sintética a mais no omni.db), gravar dados legítimos pela N+1 depois da migração e então
// voltar para N por cada caminho de volta que existe. O critério é "preserva ou recusa": a volta ou mantém
// vivo o que a N+1 gravou depois da migração, ou recusa sem deixar a casa meio migrada.
//
//  1. omni-instalar.ps1 atualizar -Sha <N> (a volta que o instalador oferece: o `anterior` do atual.json).
//     De ponta a ponta, pelo .ps1 de verdade sobre uma origem git selada: RECUSA no passo casa (o executor
//     da N sai 3 com OMNI_BANCO_MAIS_NOVO), antes de agentes, plugin e ponteiro. O ponteiro fica na N+1, os
//     quatro bancos ficam byte a byte iguais e no esquema da N+1, e o gravado depois da migração continua
//     vivo. Cumpre o critério, pela recusa. O modo importar do .ps1 não repassa --substituir e recusa
//     casa-existente, sem mudar nada.
//  2. exportar antes e `executor importar --substituir` depois (manual, pelo executor): com o banco da casa
//     numa migração que a N não conhece, recusa casa-mais-nova (saída 3) antes de mover qualquer coisa; o
//     gravado pela N+1 segue vivo. Cumpre, pela recusa.
//  3. voltarVersao da porta de ativação (sem chamador hoje; é a que o RL-20 liga): a partir de aplicado, com
//     o banco diferente do assentado em aplicado, recusa gravado-depois-da-ativacao sem mover nada; sem
//     escrita depois da ativação, volta pela foto da trava. Cumpre, pela recusa.
//  4. Quiescência: uma conexão de escrita aberta pela versão antiga antes da migração, em transação ou
//     ociosa, faz a migração recusar ocupada (conexão aberta), sem efeito; fechada, a retomada migra. A
//     conexão antiga nunca fica "em dia" num banco migrado.
//  5. Quiescência contínua (trava exclusiva da prova ao efeito): quem chega entre a conferência e o efeito,
//     na migração e na volta da porta, recebe BUSY; no importar --substituir, a conferência casa-mais-nova se
//     repete no banco já fora do lugar e quieto, e a N+1 que migrou no intervalo faz a importação recusar.
//
// Casa, base, origem, APPDATA e LOCALAPPDATA temporários; nenhum OMNI_* do ambiente real passa. Os
// gestos de descarte (voltar perdendo de propósito o gravado pela N+1) não existem: são decisão do dono.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test, { after, before } from 'node:test'

import * as banco from '../runtime/casa/banco.mjs'
import { BANCOS, MIGRACOES_OMNI } from '../runtime/casa/esquemas.mjs'
import { registrarDespacho } from '../runtime/casa/loja-despachos.mjs'
import { listarInstalados } from '../runtime/casa/loja-nucleo.mjs'
import { importarCasa } from '../runtime/casa/pacote-casa.mjs'
import { migrarPelaPorta } from '../runtime/casa/migracao-pela-porta.mjs'
import { rodarExecutor } from '../runtime/executor.mjs'
import { ativarVersao, caminhoDaContencao, lerEstadoDaAtivacao, voltarVersao } from '../runtime/porta-ativacao.mjs'
import { criarOrigem } from './fixtures/origem-selada.mjs'
import { AUTORIDADE_DO_DONO, ENV, SHA_N, SHA_N1, instalacaoDaPorta, versoesELinhas } from './fixtures/porta-versao-falsa.mjs'

const { arquivoDoBanco, comBanco, comBancoDaCasa, estadoDoBanco, migrarBancosDaCasa, pastaDoBanco, situacaoDoEsquema } = banco

const RAIZ = resolve(import.meta.dirname, '..')
const SCRIPT = join(RAIZ, 'scripts', 'omni-instalar.ps1')
const MAJOR = process.versions.node.split('.')[0]
const windows = process.platform === 'win32'
const BASICO = ['-SemIlha', '-SemWhatsApp', '-SemTarefas', '-SemPlugin', '-NaoAbrir', '-SemWinget']
const MAIS_NOVO = banco.ESQUEMA_MAIS_NOVO

const ULTIMA = Math.max(...MIGRACOES_OMNI.map((migracao) => migracao.versao))
const FUTURA = Object.freeze({ versao: ULTIMA + 1, nome: 'tabela sintetica da versao nova', sql: 'CREATE TABLE futuro_sintetico (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)' })
const DA_VERSAO_NOVA = Object.freeze({ ...BANCOS, omni: Object.freeze({ ...BANCOS.omni, migracoes: Object.freeze([...MIGRACOES_OMNI, FUTURA]) }) })

const hash = (arquivo) => createHash('sha256').update(readFileSync(arquivo)).digest('hex')

function pastaTemp(t, prefixo) {
  const pasta = mkdtempSync(join(tmpdir(), prefixo))
  t.after(() => rmSync(pasta, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  return pasta
}

// O que mora na pasta do banco: arquivo com o hash dele, pasta só pelo nome. A recusa não pode mudar nada.
function retratoDaPasta(pasta) {
  return Object.fromEntries(readdirSync(pasta).sort().map((nome) => {
    const caminho = join(pasta, nome)
    return [nome, statSync(caminho).isDirectory() ? 'pasta' : hash(caminho)]
  }))
}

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
const linhasFuturas = (arquivo) => {
  const { DatabaseSync } = banco.carregarSqlite()
  const db = new DatabaseSync(arquivo, { readOnly: true })
  try {
    return db.prepare('SELECT texto FROM futuro_sintetico ORDER BY id').all().map((linha) => linha.texto)
  } finally {
    db.close()
  }
}

// --- 1. a volta do instalador, de ponta a ponta pelo .ps1 ------------------------------------------

let origem
before(async () => { if (windows) origem = await criarOrigem() })
after(() => origem?.apagar())

// Ambiente do .ps1: o do processo sem APPDATA, LOCALAPPDATA e OMNI_* reais; os dois primeiros apontam para
// pastas temporárias (o PowerShell os quer), a casa e o banco moram na casa temporária.
function ambienteDoInstalador(t, casa) {
  const env = {}
  for (const [nome, valor] of Object.entries(process.env)) {
    if (/^(APPDATA|LOCALAPPDATA|OMNI_.*)$/i.test(nome)) continue
    env[nome] = valor
  }
  const perfil = pastaTemp(t, 'omni-p1-perfil-')
  for (const pasta of ['Roaming', 'Local']) mkdirSync(join(perfil, pasta))
  return {
    ...env,
    APPDATA: join(perfil, 'Roaming'),
    LOCALAPPDATA: join(perfil, 'Local'),
    OMNI_HOME: casa,
    OMNI_CASA_BANCO: join(casa, 'banco'),
    OMNI_INSTALAR_NODE: process.execPath,
    OMNI_INSTALAR_NODE_MINIMO: MAJOR
  }
}

function instalador(t, { base, env }, argumentos) {
  const cintos = ['-PrefixoTarefa', 'OmniTesteNuncaP1', '-PastaAtalhos', pastaTemp(t, 'omni-p1-atalhos-'), '-PastaInicializar', pastaTemp(t, 'omni-p1-inic-')]
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...argumentos, ...BASICO, ...cintos, '-Base', base], {
    encoding: 'utf8', timeout: 180_000, env
  })
  const ultima = String(r.stdout ?? '').trim().split(/\r?\n/).pop()
  let json = null
  try { json = ultima ? JSON.parse(ultima) : null } catch { json = null }
  return { status: r.status, json, erro: r.stderr }
}

const passo = (json, nome) => json?.passos?.find((p) => p.passo === nome)
const lerAtual = (base) => JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8').replace(/^\uFEFF/, ''))

// A N+1 é a origem com uma migração sintética a mais no omni.db, empurrada antes do BANCOS congelar.
const comMigracaoSintetica = (repo) => {
  const arquivo = join(repo, 'runtime', 'casa', 'esquemas.mjs')
  const texto = readFileSync(arquivo, 'utf8')
  const marca = 'export const BANCOS = Object.freeze({'
  assert.equal(texto.split(marca).length, 2, 'o esquema tem um BANCOS só')
  writeFileSync(arquivo, texto.replace(marca, `MIGRACOES_OMNI.push(${JSON.stringify(FUTURA)})\n\n${marca}`))
}

test('P1 · volta pelo instalador, de ponta a ponta: atualizar para a N depois da N+1 migrar e gravar recusa no passo casa, antes do ponteiro; nada muda e o gravado depois da migração fica vivo', { skip: !windows }, async (t) => {
  const base = pastaTemp(t, 'omni-p1-base-')
  const casa = pastaTemp(t, 'omni-p1-casa-')
  const env = ambienteDoInstalador(t, casa)
  const daCasa = Object.freeze({ OMNI_HOME: casa, OMNI_CASA_BANCO: join(casa, 'banco') })
  const pasta = pastaDoBanco(casa, daCasa)
  const omni = arquivoDoBanco(casa, 'omni', daCasa)
  const shaN = origem.sha

  // Versão N, com dado.
  const n = instalador(t, { base, env }, ['instalar', '-Origem', origem.repo, '-Sha', shaN])
  assert.equal(n.status, 0, n.erro)
  gravarDespacho(casa, daCasa, 'legitimo-em-N')
  const pacote = join(pastaTemp(t, 'omni-p1-pacote-'), 'antes-da-N1')
  const exportado = instalador(t, { base, env }, ['exportar', '-Saida', pacote])
  assert.equal(exportado.status, 0, exportado.erro)

  // Versão N+1: migra (com a foto antes-da-migracao-*) e grava pelo esquema dela.
  const shaN1 = await origem.commitar(comMigracaoSintetica)
  const n1 = instalador(t, { base, env }, ['atualizar', '-Origem', origem.repo, '-Sha', shaN1])
  assert.equal(n1.status, 0, n1.erro)
  assert.equal(passo(n1.json, 'casa')?.ok, true)
  assert.deepEqual([lerAtual(base).sha, lerAtual(base).anterior], [shaN1, shaN])
  const esquemaDaN1 = (await import(pathToFileURL(join(realpathSync.native(join(base, 'versoes', shaN1)), 'runtime', 'casa', 'esquemas.mjs')).href)).BANCOS
  assert.equal(esquemaDaN1.omni.migracoes.at(-1).versao, FUTURA.versao, 'a raiz instalada da N+1 traz a migração sintética')
  assert.deepEqual(estadoDoBanco(omni, esquemaDaN1.omni.migracoes, daCasa), { estado: banco.ESQUEMA_EM_DIA, pendentes: [] })
  assert.equal(readdirSync(pasta).filter((nome) => nome.startsWith('antes-da-migracao-')).length, 1, 'a N+1 tirou a foto antes do DDL')
  comBanco(omni, esquemaDaN1.omni.migracoes, (db) => {
    db.prepare('INSERT INTO futuro_sintetico (texto) VALUES (?)').run('gravado pela N+1')
    registrarDespacho(db, { agente: 'agente-sintetico', execucao: 'gravado-pela-N1-depois-da-migracao' }, { maquina: 'maquina-sintetica' })
  }, daCasa)
  const omniDaN1 = () => comBancoDaCasa(casa, 'nucleo', (db) => listarInstalados(db).find((i) => i.agente === 'omni')?.raiz, daCasa)
  const raizRegistrada = omniDaN1()
  const antes = retratoDaPasta(pasta)

  // A volta que o instalador oferece: atualizar para o `anterior`.
  const volta = instalador(t, { base, env }, ['atualizar', '-Origem', origem.repo, '-Sha', shaN])
  assert.equal(volta.status, 1, volta.erro)
  assert.equal(passo(volta.json, 'versao')?.detalhe, 'já instalada', 'a N está guardada como anterior; nada é baixado')
  assert.equal(passo(volta.json, 'casa')?.ok, false)
  assert.match(passo(volta.json, 'casa').detalhe, new RegExp(`^OMNI_BANCO_MAIS_NOVO: O omni\\.db está na migração ${FUTURA.versao} e este Omni conhece até a ${ULTIMA}`))
  assert.deepEqual(volta.json.passos.map((p) => p.passo), ['prerequisitos', 'versao', 'casa'], 'para no passo casa: nem agentes, nem plugin, nem ponteiro')
  assert.deepEqual([lerAtual(base).sha, lerAtual(base).anterior], [shaN1, shaN], 'o ponteiro fica na N+1, que é a do banco')

  // Sem casa meio migrada: os quatro bancos byte a byte iguais, todos no esquema da N+1, e o registro do Omni
  // no núcleo segue a raiz da N+1.
  assert.deepEqual(retratoDaPasta(pasta), antes, 'a recusa não mexeu em nada da pasta do banco (nem foto nova)')
  for (const [nome, { migracoes }] of Object.entries(esquemaDaN1)) {
    assert.deepEqual(estadoDoBanco(arquivoDoBanco(casa, nome, daCasa), migracoes, daCasa).estado, banco.ESQUEMA_EM_DIA, `${nome} no esquema da N+1`)
  }
  assert.equal(omniDaN1(), raizRegistrada)
  assert.deepEqual(despachos(casa, daCasa), ['gravado-pela-N1-depois-da-migracao', 'legitimo-em-N'], 'o gravado depois da migração segue vivo')
  assert.deepEqual(linhasFuturas(omni), ['gravado pela N+1'])

  // O modo importar do .ps1 não repassa --substituir: numa casa existente recusa, sem mudar nada. (As
  // leituras acima abrem só leitura e deixam -wal/-shm vazios ao lado; o retrato é tirado depois delas.)
  const antesDoImportar = retratoDaPasta(pasta)
  const importado = instalador(t, { base, env }, ['importar', '-Pacote', pacote])
  assert.equal(importado.status, 1, importado.erro)
  assert.match(passo(importado.json, 'importar')?.detalhe ?? '', /^casa-existente/)
  assert.deepEqual(retratoDaPasta(pasta), antesDoImportar)
})

// --- 2. exportar antes e importar --substituir depois -----------------------------------------------

function casaIsolada(t) {
  const casa = pastaTemp(t, 'omni-p1-volta-')
  const env = Object.freeze({ OMNI_HOME: casa })
  return { casa, env, pasta: pastaDoBanco(casa, env), arquivo: arquivoDoBanco(casa, 'omni', env) }
}

function versaoNovaMigraEGrava(env, pasta) {
  const r = migrarBancosDaCasa({ pastaBanco: pasta, bancos: DA_VERSAO_NOVA, env })
  assert.deepEqual(r.bancos.omni.aplicadas, [FUTURA.versao])
  comBanco(join(pasta, 'omni.db'), DA_VERSAO_NOVA.omni.migracoes, (db) => {
    db.prepare('INSERT INTO futuro_sintetico (texto) VALUES (?)').run('gravado pela N+1')
    registrarDespacho(db, { agente: 'agente-sintetico', execucao: 'gravado-pela-N1-depois-da-migracao' }, { maquina: 'maquina-sintetica' })
  }, env)
  return r
}

test('P1 · volta por exportar e importar --substituir: preserva o gravado pela N+1 depois da migração, ou recusa sem mudar nada', async (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  assert.equal((await executor(['instalar'], env)).codigo, 0)
  gravarDespacho(casa, env, 'legitimo-em-N')
  const pacote = join(casa, 'pacote-antes-da-N1')
  assert.equal((await executor(['exportar', '--saida', pacote], env)).codigo, 0)
  versaoNovaMigraEGrava(env, pasta)
  const hashAntes = hash(arquivo)

  const importado = await executor(['importar', '--pacote', pacote, '--substituir'], env)
  const vivos = despachos(casa, env)
  const preservou = vivos.includes('gravado-pela-N1-depois-da-migracao')
  const recusou = importado.codigo !== 0 && hash(arquivo) === hashAntes && estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado === MAIS_NOVO
  assert.ok(preservou || recusou,
    `volta com perda calada: saída ${importado.codigo}, despachos vivos ${JSON.stringify(vivos)}; o gravado depois da migração ficou só em ${importado.json?.backup}`)
  if (recusou) {
    // A recusa diz o motivo e não deixa backup nem pasta nova: nada foi movido.
    assert.equal(importado.codigo, 3)
    assert.equal(importado.json?.codigo, 'casa-mais-nova')
    assert.match(importado.json?.erro ?? '', /omni\.db.*nada mudou/)
    assert.deepEqual(readdirSync(pasta).filter((nome) => nome.startsWith('antes-de-importar-')), [])
    assert.deepEqual(linhasFuturas(arquivo), ['gravado pela N+1'])
  }
})

// --- 3. a volta da porta de ativação ---------------------------------------------------------------

const V1 = Object.freeze({ versao: 1, nome: 'notas', sql: 'CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)' })
const V2 = Object.freeze({ versao: 2, nome: 'etiqueta', sql: 'ALTER TABLE notas ADD COLUMN etiqueta TEXT' })
const soOmni = (migracoes) => ({ omni: { arquivo: 'omni.db', migracoes } })

test('P1 · volta pela porta de ativação depois de aplicado: preserva o gravado pela N+1 depois da migração, ou recusa sem mudar nada', async (t) => {
  const { base, casa, pastaBanco } = await instalacaoDaPorta(t, { velha: soOmni([V1]), nova: soOmni([V1, V2]) })
  const arquivo = join(pastaBanco, 'omni.db')
  comBanco(arquivo, [V1], (db) => db.prepare("INSERT INTO notas (texto) VALUES ('em-N')").run(), ENV)
  const ativada = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE_DO_DONO, migrar: migrarPelaPorta })
  assert.equal(ativada.estado, 'aplicado', JSON.stringify(ativada.passos ?? ativada))
  comBanco(arquivo, [V1, V2], (db) => db.prepare("INSERT INTO notas (texto, etiqueta) VALUES ('pela-N1-depois-da-migracao', 'x')").run(), ENV)
  const hashAntes = hash(arquivo)

  const volta = await voltarVersao({ base, casa, env: ENV, autoridade: AUTORIDADE_DO_DONO })
  const vivas = versoesELinhas(arquivo, 'notas', 'texto').linhas
  const preservou = vivas.includes('pela-N1-depois-da-migracao')
  const recusou = volta.voltou !== true && hash(arquivo) === hashAntes
  assert.ok(preservou || recusou,
    `volta com perda calada: voltou ${volta.voltou}, estado ${volta.estado}, recuperação necessária ${volta.recuperacaoNecessaria}; notas vivas ${JSON.stringify(vivas)}; o gravado depois da migração ficou só em ${volta.banco?.preservado}`)
  assert.ok(existsSync(join(base, 'versoes', SHA_N)))
  if (recusou) {
    // A recusa diz o motivo e não mexe em nada: item em aplicado, ponteiro na N+1, sem contenção e sem
    // depois-da-ativacao-*.
    assert.deepEqual([volta.recusado, volta.motivo, volta.bancos], [true, 'gravado-depois-da-ativacao', ['omni.db']])
    assert.deepEqual(volta.passos, [])
    assert.equal((await lerEstadoDaAtivacao(base)).item.estado, 'aplicado')
    assert.equal(JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8')).sha, SHA_N1)
    assert.equal(existsSync(caminhoDaContencao(base)), false)
    assert.deepEqual(readdirSync(pastaBanco).filter((nome) => nome.startsWith('depois-da-ativacao-')), [])
  }
})

test('P1 · volta pela porta de ativação depois de aplicado, sem escrita depois da ativação: volta pela foto da trava (a guarda não barra a volta limpa)', async (t) => {
  const { base, casa, pastaBanco } = await instalacaoDaPorta(t, { velha: soOmni([V1]), nova: soOmni([V1, V2]) })
  const arquivo = join(pastaBanco, 'omni.db')
  comBanco(arquivo, [V1], (db) => db.prepare("INSERT INTO notas (texto) VALUES ('em-N')").run(), ENV)
  const ativada = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE_DO_DONO, migrar: migrarPelaPorta })
  assert.equal(ativada.estado, 'aplicado', JSON.stringify(ativada.passos ?? ativada))
  assert.equal(typeof (await lerEstadoDaAtivacao(base)).item.bancoAplicado?.['omni.db'], 'string', 'aplicado guarda o hash assentado')
  // Só leitura pela N+1 depois da ativação: não é escrita.
  assert.deepEqual(versoesELinhas(arquivo, 'notas', 'texto').linhas, ['em-N'])

  const volta = await voltarVersao({ base, casa, env: ENV, autoridade: AUTORIDADE_DO_DONO })
  assert.deepEqual([volta.voltou, volta.estado, volta.recuperacaoNecessaria], [true, 'preparado', false], JSON.stringify(volta))
  assert.deepEqual(versoesELinhas(arquivo, 'notas', 'texto').linhas, ['em-N'])
})

// --- 4. quiescência: a conexão de escrita da versão antiga, aberta antes da migração ---------------

function fechar(db) {
  try { db.close() } catch { /* já fechada */ }
}

test('P1 · quiescência durante a migração: a conexão de escrita da versão antiga, em transação ou ociosa, faz a migração recusar ocupada sem efeito; fechada ela, a retomada migra', (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  migrarBancosDaCasa({ pastaBanco: pasta, env })
  gravarDespacho(casa, env, 'legitimo-em-N')
  const antiga = banco.abrirBanco(arquivo, MIGRACOES_OMNI, env) // o processo longo da versão N, aberto antes
  try {
    quiescenciaDurante({ casa, env, pasta, arquivo, antiga })
  } finally {
    fechar(antiga) // antes de apagar a casa: no Windows a conexão aberta segura a pasta
  }
})

// A recusa prova conteúdo igual, não bytes iguais: a prova da quiescência que passa (sair do WAL e voltar)
// muda o cabeçalho do arquivo sem mudar o que ele guarda. Esquema e linhas de cada tabela, só leitura.
function conteudoDoBanco(arquivo) {
  const { DatabaseSync } = banco.carregarSqlite()
  const db = new DatabaseSync(arquivo, { readOnly: true })
  try {
    const objetos = db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all()
    const linhas = objetos.filter((o) => o.type === 'table')
      .map((o) => [o.name, db.prepare(`SELECT * FROM "${o.name}" ORDER BY rowid`).all()])
    return JSON.stringify({ esquema: objetos.map((o) => [o.type, o.name, o.sql]), linhas })
  } finally {
    db.close()
  }
}

const ocupadoSemEfeito = (erro) => erro?.code === 'OMNI_BANCO_OCUPADO' && erro.semEfeito === true

function quiescenciaDurante({ casa, env, pasta, arquivo, antiga }) {
  assert.equal(situacaoDoEsquema(antiga).estado, banco.ESQUEMA_EM_DIA, 'a versão antiga abriu para escrita')
  const conteudoAntes = conteudoDoBanco(arquivo)
  const semFoto = () => readdirSync(pasta).filter((nome) => nome.startsWith('antes-da-migracao-'))

  // Escrita em curso na conexão antiga: a migração recusa ocupada, sem mudar nenhum banco.
  antiga.exec('BEGIN IMMEDIATE')
  assert.throws(() => migrarBancosDaCasa({ pastaBanco: pasta, bancos: DA_VERSAO_NOVA, env, agora: '2026-12-27T10:00:00.000Z' }), ocupadoSemEfeito)
  antiga.exec('COMMIT')
  assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, banco.ESQUEMA_EM_DIA, 'nada migrou')
  assert.deepEqual(semFoto(), [], 'sem trava, sem foto')

  // Ociosa (aberta, fora de transação): também segura. Seguir com ela aberta seria deixá-la "em dia" num
  // banco migrado; a migração recusa com o motivo, sem foto e sem mudar o conteúdo.
  assert.throws(() => migrarBancosDaCasa({ pastaBanco: pasta, bancos: DA_VERSAO_NOVA, env, agora: '2026-12-27T10:00:30.000Z' }),
    (erro) => ocupadoSemEfeito(erro) && erro.motivo === 'conexao-aberta' && /Feche o Omni/.test(erro.message))
  assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, banco.ESQUEMA_EM_DIA, 'nada migrou com a ociosa')
  assert.equal(conteudoDoBanco(arquivo), conteudoAntes, 'as recusas não mudaram o conteúdo')
  assert.deepEqual(semFoto(), [], 'sem prova, sem foto')

  // A versão antiga fecha a conexão: a retomada migra, com a foto antes do DDL.
  fechar(antiga)
  const migrou = migrarBancosDaCasa({ pastaBanco: pasta, bancos: DA_VERSAO_NOVA, env, agora: '2026-12-27T10:01:00.000Z' })
  assert.deepEqual(migrou.bancos.omni.aplicadas, [FUTURA.versao])
  assert.ok(existsSync(join(migrou.backup, 'omni.db')))
  // Conexão NOVA da versão antiga: abre só leitura (PV-12) e não grava.
  assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, MAIS_NOVO)
  assert.throws(() => gravarDespacho(casa, env, 'conexao-nova-da-versao-antiga'), /readonly/i)
}

test('P1 · quiescência depois da migração: a conexão de escrita aberta pela versão antiga antes da migração não grava no banco migrado (ou a migração recusa por conexão aberta)', (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  migrarBancosDaCasa({ pastaBanco: pasta, env })
  gravarDespacho(casa, env, 'legitimo-em-N')
  const antiga = banco.abrirBanco(arquivo, MIGRACOES_OMNI, env)
  try {
    quiescenciaDepois({ casa, env, pasta, arquivo, antiga })
  } finally {
    fechar(antiga)
  }
})

function quiescenciaDepois({ casa, env, pasta, arquivo, antiga }) {
  let migracao
  try {
    migracao = migrarBancosDaCasa({ pastaBanco: pasta, bancos: DA_VERSAO_NOVA, env, agora: '2026-12-27T10:02:00.000Z' })
  } catch (erro) {
    migracao = erro
  }
  if (migracao instanceof Error) {
    assert.ok(ocupadoSemEfeito(migracao) && migracao.motivo === 'conexao-aberta', `a migração recusou por outro motivo: ${migracao.code} ${migracao.message}`)
    assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, banco.ESQUEMA_EM_DIA, 'recusa sem efeito')
    assert.deepEqual(readdirSync(pasta).filter((nome) => nome.startsWith('antes-da-migracao-')), [], 'sem foto')
    // A conexão antiga segue na versão dela, num banco da versão dela: gravar ali é legítimo.
    registrarDespacho(antiga, { agente: 'agente-sintetico', execucao: 'pela-conexao-antiga-no-banco-dela' }, { maquina: 'maquina-sintetica' })
    return
  }
  let escrita
  try {
    registrarDespacho(antiga, { agente: 'agente-sintetico', execucao: 'pela-conexao-antiga-depois-da-migracao' }, { maquina: 'maquina-sintetica' })
    escrita = 'gravou'
  } catch (erro) {
    escrita = erro
  }
  assert.ok(escrita instanceof Error && /readonly|OMNI_BANCO_MAIS_NOVO/i.test(`${escrita.code} ${escrita.message}`),
    `a conexão antiga (situação ${situacaoDoEsquema(antiga)?.estado}) ${escrita === 'gravou' ? 'gravou' : `falhou por outro motivo: ${escrita?.message}`} no banco na migração ${FUTURA.versao}; despachos ${JSON.stringify(despachos(casa, env))}`)
}

// --- 5. o passo casa do instalador com o Omni em uso --------------------------------------------------

// O instalador (omni-instalar.ps1, passo casa) chama `executor instalar` da versão nova. Com uma conexão da
// versão em uso aberta no banco que vai migrar, o executor recusa com o motivo no JSON (saída 3, que o passo
// casa mostra antes do ponteiro), sem matar processo, sem gravar degradação e sem mudar o conteúdo.
test('P1 · instalador com o Omni em uso: o executor instalar recusa a migração com conexão viva (saída 3, motivo no JSON), sem matar nada nem mudar o banco', async (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  const anteriores = MIGRACOES_OMNI.slice(0, -1)
  comBanco(arquivo, anteriores, (db) => registrarDespacho(db, { agente: 'agente-sintetico', execucao: 'da-versao-em-uso' }, { maquina: 'maquina-sintetica' }), env)
  const emUso = banco.abrirBanco(arquivo, anteriores, env) // a versão em uso: em dia para ela, aberta para escrita
  try {
    assert.equal(situacaoDoEsquema(emUso).estado, banco.ESQUEMA_EM_DIA)
    const conteudoAntes = conteudoDoBanco(arquivo)
    const recusa = await executor(['instalar'], env)
    assert.equal(recusa.codigo, 3, recusa.erro)
    assert.deepEqual([recusa.json?.ok, recusa.json?.codigo, recusa.json?.motivo, recusa.json?.semEfeito], [false, 'OMNI_BANCO_OCUPADO', 'conexao-aberta', true])
    assert.match(recusa.json?.erro ?? '', /Outra conexão está aberta em omni\.db .*Feche o Omni e tente de novo/)
    assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, banco.MIGRACAO_PENDENTE, 'nada migrou')
    assert.equal(conteudoDoBanco(arquivo), conteudoAntes, 'o conteúdo é o mesmo')
    assert.equal(existsSync(join(pasta, 'degradacoes.jsonl')), false, 'recusa, não falha inesperada')
    assert.deepEqual(readdirSync(pasta).filter((nome) => nome.startsWith('antes-da-migracao-')), [], 'sem foto')
    // Ninguém foi morto: a conexão em uso segue viva e grava no banco da versão dela.
    registrarDespacho(emUso, { agente: 'agente-sintetico', execucao: 'depois-da-recusa' }, { maquina: 'maquina-sintetica' })
  } finally {
    fechar(emUso)
  }
  // Fechado o Omni, o mesmo passo migra.
  const migrou = await executor(['instalar'], env)
  assert.equal(migrou.codigo, 0, migrou.erro)
  assert.deepEqual(migrou.json.bancos.omni.aplicadas, [ULTIMA])
  assert.deepEqual(despachos(casa, env), ['da-versao-em-uso', 'depois-da-recusa'])
})

// --- 6. trava contínua: o escritor que chega entre a prova e o efeito ----------------------------------

// A prova de quiescência e o efeito não têm intervalo: a migração toma o banco com a trava exclusiva na
// prova e só solta depois do commit. O gancho `aposProva` roda entre a prova (e a conferência) e o DDL: um
// escritor cru e uma conexão de escrita da versão antiga que chegam ali recebem BUSY. Nenhum dos dois grava
// no banco migrado, e a versão antiga nunca fica "em dia" nele.
test('P1 · trava contínua na migração: quem chega entre a prova e o efeito recebe BUSY e não grava no banco migrado', (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  migrarBancosDaCasa({ pastaBanco: pasta, env })
  gravarDespacho(casa, env, 'legitimo-em-N')
  const { DatabaseSync } = banco.carregarSqlite()
  const chegadas = {}
  let antigaQueAbriu = null
  const ocupado = (erro) => ((erro?.errcode & 0xff) === 5 || /locked|busy/i.test(String(erro?.message))) ? 'ocupado' : `outro: ${erro?.message}`
  try {
    const migrou = migrarBancosDaCasa({
      pastaBanco: pasta, bancos: DA_VERSAO_NOVA, env, agora: '2026-12-28T10:00:00.000Z',
      aposProva: ({ arquivo: qual }) => {
        if (!qual.endsWith('omni.db')) return
        const cru = new DatabaseSync(arquivo)
        try {
          cru.exec('PRAGMA busy_timeout = 0')
          registrarDespacho(cru, { agente: 'agente-sintetico', execucao: 'escritor-do-meio' }, { maquina: 'maquina-sintetica' })
          chegadas.cru = 'gravou'
        } catch (erro) {
          chegadas.cru = ocupado(erro)
        } finally {
          cru.close()
        }
        try {
          antigaQueAbriu = banco.abrirBanco(arquivo, MIGRACOES_OMNI, env) // a versão antiga abrindo no meio
          chegadas.antiga = situacaoDoEsquema(antigaQueAbriu).estado
        } catch (erro) {
          chegadas.antiga = ocupado(erro)
        }
      }
    })
    assert.deepEqual(migrou.bancos.omni.aplicadas, [FUTURA.versao])
    // Se a versão antiga tivesse conseguido abrir no meio, ela tentaria gravar agora, já no banco migrado.
    if (antigaQueAbriu) {
      try {
        registrarDespacho(antigaQueAbriu, { agente: 'agente-sintetico', execucao: 'antiga-que-abriu-no-meio' }, { maquina: 'maquina-sintetica' })
        chegadas.antigaDepois = 'gravou'
      } catch (erro) {
        chegadas.antigaDepois = /readonly/i.test(String(erro?.message)) ? 'so-leitura' : `outro: ${erro?.message}`
      }
    }
    assert.deepEqual(chegadas, { cru: 'ocupado', antiga: 'ocupado' },
      `quem chegou entre a prova e o efeito: ${JSON.stringify(chegadas)}; despachos ${JSON.stringify(despachos(casa, env))}`)
    assert.deepEqual(despachos(casa, env), ['legitimo-em-N'], 'nada do meio no banco migrado')
    const foto = join(migrou.backup, 'omni.db')
    assert.equal(estadoDoBanco(foto, MIGRACOES_OMNI, env).estado, banco.ESQUEMA_EM_DIA, 'a foto é o banco de antes')
    // Depois do commit a trava solta: a versão antiga abre só leitura (PV-12) e a nova grava.
    assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, MAIS_NOVO)
    comBanco(arquivo, DA_VERSAO_NOVA.omni.migracoes, (db) => db.prepare('INSERT INTO futuro_sintetico (texto) VALUES (?)').run('depois'), env)
    assert.deepEqual(linhasFuturas(arquivo), ['depois'])
  } finally {
    if (antigaQueAbriu) fechar(antigaQueAbriu)
  }
})

// --- 7. trava contínua na volta: a porta e a importação ---------------------------------------------

// Volta da porta a partir de aplicado: a conferência (conteúdo igual ao de aplicado) e o efeito (reescrever
// o banco pela foto) acontecem com a mesma trava exclusiva na mão. O gancho entre os dois é a chegada de um
// escritor cru e de uma conexão de escrita da N+1: os dois recebem BUSY, e o banco voltado não tem nada deles.
test('P1 · trava contínua na volta da porta: quem chega entre a conferência e o efeito recebe BUSY e não grava no banco voltado', { skip: !windows }, async (t) => {
  const { base, casa, pastaBanco } = await instalacaoDaPorta(t, { velha: soOmni([V1]), nova: soOmni([V1, V2]) })
  const arquivo = join(pastaBanco, 'omni.db')
  comBanco(arquivo, [V1], (db) => db.prepare("INSERT INTO notas (texto) VALUES ('em-N')").run(), ENV)
  const ativada = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, autoridade: AUTORIDADE_DO_DONO, migrar: migrarPelaPorta })
  assert.equal(ativada.estado, 'aplicado', JSON.stringify(ativada.passos ?? ativada))
  const { DatabaseSync } = banco.carregarSqlite()
  const chegadas = {}
  const ocupado = (erro) => ((erro?.errcode & 0xff) === 5 || /locked|busy/i.test(String(erro?.message))) ? 'ocupado' : `outro: ${erro?.message}`

  const volta = await voltarVersao({
    base, casa, env: ENV, autoridade: AUTORIDADE_DO_DONO,
    ganchos: {
      entreConferenciaEEfeito: ({ travadas }) => {
        chegadas.travadas = travadas
        const cru = new DatabaseSync(arquivo)
        try {
          cru.exec('PRAGMA busy_timeout = 0')
          cru.exec("INSERT INTO notas (texto, etiqueta) VALUES ('escritor-do-meio', 'x')")
          chegadas.cru = 'gravou'
        } catch (erro) {
          chegadas.cru = ocupado(erro)
        } finally {
          cru.close()
        }
        try {
          comBanco(arquivo, [V1, V2], (db) => db.prepare("INSERT INTO notas (texto, etiqueta) VALUES ('n1-do-meio', 'x')").run(), ENV)
          chegadas.n1 = 'gravou'
        } catch (erro) {
          chegadas.n1 = ocupado(erro)
        }
      }
    }
  })
  assert.deepEqual(chegadas, { travadas: ['omni.db'], cru: 'ocupado', n1: 'ocupado' }, `quem chegou entre a conferência e o efeito: ${JSON.stringify(chegadas)}`)
  assert.deepEqual([volta.voltou, volta.estado, volta.recuperacaoNecessaria], [true, 'preparado', false], JSON.stringify(volta.passos ?? volta))
  assert.deepEqual(versoesELinhas(arquivo, 'notas', 'texto'), { versoes: [1], linhas: ['em-N'] }, 'o banco voltado é a foto, sem nada do meio')
  assert.deepEqual(versoesELinhas(join(volta.banco.preservado, 'omni.db'), 'notas', 'texto').linhas, ['em-N'], 'nem no banco de depois: nada do meio gravou')
})

// importar --substituir: a primeira conferência (casa-mais-nova) acontece antes de mover; a segunda, no banco
// antigo já fora do lugar e com a quiescência provada, sem janela até o efeito. O gancho entre a primeira e a
// troca é a N+1 migrando e gravando: a importação recusa casa-mais-nova e a devolução põe tudo de volta.
test('P1 · importar --substituir: a N+1 que migra e grava entre a conferência e a troca é vista na troca; recusa e o gravado segue vivo', async (t) => {
  const { casa, env, pasta, arquivo } = casaIsolada(t)
  assert.equal((await executor(['instalar'], env)).codigo, 0)
  gravarDespacho(casa, env, 'legitimo-em-N')
  const pacote = join(casa, 'pacote-antes-da-N1')
  assert.equal((await executor(['exportar', '--saida', pacote], env)).codigo, 0)
  const passos = []
  assert.throws(() => importarCasa(casa, pacote, {
    substituir: true, env,
    aoPasso: (qual) => {
      passos.push(qual)
      if (qual === 'vetos-lidos') versaoNovaMigraEGrava(env, pasta) // a N+1 chega entre a conferência e a troca
    }
  }), (erro) => erro.code === 'casa-mais-nova' && /visto na troca/.test(erro.message))
  assert.deepEqual(passos, ['vetos-lidos', 'banco-guardado'], 'recusou na troca (banco antigo já fora do lugar), antes de reler os vetos e de copiar o pacote')
  assert.equal(estadoDoBanco(arquivo, MIGRACOES_OMNI, env).estado, MAIS_NOVO, 'o banco da N+1 voltou ao lugar')
  assert.deepEqual(despachos(casa, env), ['gravado-pela-N1-depois-da-migracao', 'legitimo-em-N'], 'o gravado pela N+1 segue vivo')
  assert.deepEqual(linhasFuturas(arquivo), ['gravado pela N+1'])
  assert.deepEqual(readdirSync(pasta).filter((nome) => nome.startsWith('antes-de-importar-')), [], 'a devolução completa apaga o backup vazio')
})
