// Fundação da casa do Omni em SQLite embutido (node:sqlite): sem servidor, porta nem instalação.
// Desenho: docs/superpowers/specs/2026-11-04-casa-unica-tres-agentes-design.md (§3).
//
// Regras que mantêm a fila de gravação curta (§3.5):
// 1. transação curta, síncrona, nunca aberta durante chamada de modelo, rede ou ferramenta;
// 2. gravação sempre em BEGIN IMMEDIATE (ler e promover depois devolve SQLITE_BUSY sem esperar);
// 3. toda conexão fecha ao fim do uso; ninguém segura o arquivo aberto à toa.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { OPERACAO_MIGRACAO, exigirConferenciaNaTrava } from '../conferencia-raiz.mjs'
import { BANCOS } from './esquemas.mjs'

export const ESPERA_OCUPADO_MS = 5_000

export class BancoIndisponivelError extends Error {
  constructor(motivo) {
    super(`SQLite embutido indisponível: ${motivo}`)
    this.name = 'BancoIndisponivelError'
    this.code = 'OMNI_CASA_SQLITE_INDISPONIVEL'
  }
}

// EN1.7: o hook numa raiz que diverge da instalada não migra (o manifesto recusa a migração). Dentro
// de comMigracaoRecusada, criar banco novo ou migrar falha só naquela operação, sem DDL nem arquivo
// novo; banco que já existe abre normalmente (em dia, ou só para leitura se tiver migração pendente).
export class MigracaoRecusadaError extends Error {
  constructor(motivo) {
    super(`Migração recusada: ${motivo}`)
    this.name = 'MigracaoRecusadaError'
    this.code = 'OMNI_CASA_MIGRACAO_RECUSADA'
  }
}

const recusaDeMigracao = new AsyncLocalStorage()

export function comMigracaoRecusada(motivo, trabalho) {
  return recusaDeMigracao.run({ motivo }, trabalho)
}

let moduloSqlite

// Node 22 emite ExperimentalWarning ao carregar node:sqlite (como string + tipo, objeto de
// opções ou Error nomeado); Node 24 não emite mais. Só esse aviso é calado.
export function ehAvisoExperimentalDoSqlite(aviso, tipoOuOpcoes) {
  const tipo = typeof tipoOuOpcoes === 'string' ? tipoOuOpcoes : tipoOuOpcoes?.type ?? aviso?.name
  return tipo === 'ExperimentalWarning' && /sqlite/i.test(String(aviso?.message ?? aviso))
}

// Carrega node:sqlite sem sujar o stderr dos hooks. Electron 33 (Node 20) não tem o módulo.
export function carregarSqlite(env = process.env) {
  if (env.OMNI_CASA_SEM_SQLITE === '1') {
    throw new BancoIndisponivelError('desligado por OMNI_CASA_SEM_SQLITE=1')
  }
  if (moduloSqlite === undefined) {
    const emitir = process.emitWarning
    process.emitWarning = function filtrarAvisoDoSqlite(aviso, ...resto) {
      if (ehAvisoExperimentalDoSqlite(aviso, resto[0])) return
      return emitir.call(process, aviso, ...resto)
    }
    try {
      moduloSqlite = typeof process.getBuiltinModule === 'function'
        ? process.getBuiltinModule('node:sqlite') ?? null
        : null
    } catch {
      moduloSqlite = null
    } finally {
      process.emitWarning = emitir
    }
  }
  if (moduloSqlite === null) {
    throw new BancoIndisponivelError(`Node ${process.versions.node} não traz node:sqlite`)
  }
  return moduloSqlite
}

export function sqliteDisponivel(env = process.env) {
  try {
    carregarSqlite(env)
    return true
  } catch {
    return false
  }
}

// Caminhos absolutos já resolvidos; no Windows, maiúscula e minúscula são o mesmo caminho.
export function mesmoCaminho(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

// Onde moram os arquivos .db. A casa de produção (%APPDATA%\omni) guarda o banco em
// %LOCALAPPDATA%\omni\casa: o Roaming pode ser copiado pelo perfil do domínio, e banco aberto
// não pode morar em pasta que outro processo copia por baixo (§3). Qualquer outra casa
// (teste, casa alternativa) guarda o banco dentro dela, em <casa>\casa.
export function pastaDoBanco(casa, env = process.env) {
  if (env.OMNI_CASA_BANCO) return resolve(env.OMNI_CASA_BANCO)
  const absoluta = resolve(casa)
  if (env.APPDATA && env.LOCALAPPDATA && mesmoCaminho(absoluta, resolve(env.APPDATA, 'omni'))) {
    return join(env.LOCALAPPDATA, 'omni', 'casa')
  }
  return join(absoluta, 'casa')
}

export function sha256(conteudo) {
  return createHash('sha256').update(conteudo).digest('hex')
}

export function agoraIso() {
  return new Date().toISOString()
}

export function maquinaAtual() {
  return hostname().toLowerCase()
}

// UUID v7 (RFC 9562): 48 bits de milissegundos + aleatório; ordena por tempo de criação.
export function uuidv7(agoraMs = Date.now()) {
  const bytes = randomBytes(16)
  let ms = BigInt(agoraMs)
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = Number(ms & 0xffn)
    ms >>= 8n
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const h = bytes.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export function transacao(db, trabalho) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const resultado = trabalho()
    if (resultado !== null && typeof resultado?.then === 'function') {
      throw new Error('Transação do banco não pode ser assíncrona: abriria a trava durante espera externa.')
    }
    db.exec('COMMIT')
    return resultado
  } catch (erro) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // A transação já pode ter sido desfeita pelo próprio SQLite.
    }
    throw erro
  }
}

// EN4.4 · A abertura não migra. Banco inexistente (ou arquivo vazio, sem objeto nenhum) nasce no esquema
// atual inteiro ao abrir: não há dado a perder, e a criação passa pela mesma recusa e pela mesma
// conferência da raiz na trava que a migração. Banco que já existe e está atrás do esquema esperado abre
// só para leitura, com a situação `migracao-pendente`; ele só sobe pela migração explícita
// (migrarBancosDaCasa), que a porta de ativação e o instalador da casa chamam, com backup antes.
export const ESQUEMA_EM_DIA = 'em-dia'
export const MIGRACAO_PENDENTE = 'migracao-pendente'

const situacoes = new WeakMap()

/** { estado: 'em-dia' | 'migracao-pendente', pendentes: [versões] } da conexão aberta pela casa. */
export function situacaoDoEsquema(db) {
  return situacoes.get(db) ?? null
}

const DDL_MIGRACOES = `CREATE TABLE IF NOT EXISTS _migracoes (
    versao INTEGER PRIMARY KEY,
    nome TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    aplicada_em TEXT NOT NULL
  )`

function bancoVazio(db) {
  return !db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()
}

// As migrações que faltam. Migração aplicada nunca muda: o hash das já registradas é conferido sempre.
function migracoesPendentes(db, migracoes) {
  if (migracoes.length === 0) return []
  const existe = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migracoes'").get()
  const aplicadas = new Map(existe
    ? db.prepare('SELECT versao, sha256 FROM _migracoes').all().map((linha) => [linha.versao, linha.sha256])
    : [])
  const pendentes = []
  for (const migracao of migracoes) {
    if (!aplicadas.has(migracao.versao)) {
      pendentes.push(migracao)
    } else if (aplicadas.get(migracao.versao) !== sha256(migracao.sql)) {
      throw new Error(`Migração ${migracao.versao} (${migracao.nome}) mudou depois de aplicada; crie uma migração nova.`)
    }
  }
  return pendentes
}

// Aplica as pendentes numa transação só: falha no meio desfaz o banco inteiro, sem esquema pela metade.
// Releitura, recusa (EN1.7) e conferência da raiz (EN4.1) com a trava na mão. `soSeVazio` é a criação
// inicial: se outro processo criou o banco enquanto esperávamos a vez, a abertura não aplica nada.
function aplicarNaTrava(db, migracoes, { soSeVazio = false } = {}) {
  return transacao(db, () => {
    if (soSeVazio && !bancoVazio(db)) return []
    const pendentes = migracoesPendentes(db, migracoes)
    if (pendentes.length === 0) return []
    const recusa = recusaDeMigracao.getStore()
    if (recusa) throw new MigracaoRecusadaError(recusa.motivo)
    exigirConferenciaNaTrava('antes-da-migracao', { operacao: OPERACAO_MIGRACAO })
    db.exec(DDL_MIGRACOES)
    for (const migracao of pendentes) {
      db.exec(migracao.sql)
      db.prepare('INSERT INTO _migracoes (versao, nome, sha256, aplicada_em) VALUES (?, ?, ?, ?)')
        .run(migracao.versao, migracao.nome, sha256(migracao.sql), agoraIso())
    }
    return pendentes.map((migracao) => migracao.versao)
  })
}

export function esperar(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

const SQLITE_BUSY = 5

// O busy_timeout não cobre tudo: quem já tem leitura aberta e precisa promover para escrita
// recebe SQLITE_BUSY na hora (esperar ali seria impasse). Acontece quando processos abrem um
// banco recém-criado juntos e todos tentam virá-lo para WAL. Nesses pontos, tenta de novo até
// o mesmo prazo do busy_timeout, com espera crescente e sorteada para os processos se desencontrarem.
function insistirSeOcupado(executar) {
  const limite = Date.now() + ESPERA_OCUPADO_MS
  for (let tentativa = 0; ; tentativa += 1) {
    try {
      return executar()
    } catch (erro) {
      if ((erro?.errcode & 0xff) !== SQLITE_BUSY || Date.now() >= limite) throw erro
      esperar(Math.min(5 * 2 ** tentativa, 100) * (0.5 + Math.random()))
    }
  }
}

function prepararConexao(db) {
  insistirSeOcupado(() => db.exec('PRAGMA journal_mode = WAL'))
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA foreign_keys = ON')
}

function fecharSemLancar(db) {
  try {
    db.close()
  } catch {
    // Já fechada: nada a soltar.
  }
}

// Banco novo é migração inteira: recusa (EN1.7) e conferência (EN4.1) antes de criar o arquivo.
function exigirLicencaParaCriar(arquivo, migracoes) {
  if (migracoes.length === 0 || existsSync(arquivo)) return
  const recusa = recusaDeMigracao.getStore()
  if (recusa) throw new MigracaoRecusadaError(recusa.motivo)
  exigirConferenciaNaTrava('antes-da-migracao', { operacao: OPERACAO_MIGRACAO })
}

function abrirComEspera(DatabaseSync, arquivo, opcoes) {
  const db = opcoes ? new DatabaseSync(arquivo, opcoes) : new DatabaseSync(arquivo)
  try {
    db.exec(`PRAGMA busy_timeout = ${ESPERA_OCUPADO_MS}`)
    return db
  } catch (erro) {
    fecharSemLancar(db)
    throw erro
  }
}

export function abrirBanco(arquivo, migracoes = [], env = process.env) {
  const { DatabaseSync } = carregarSqlite(env)
  exigirLicencaParaCriar(arquivo, migracoes)
  mkdirSync(dirname(arquivo), { recursive: true })
  let db = abrirComEspera(DatabaseSync, arquivo)
  try {
    let preparada = false
    let pendentes = migracoesPendentes(db, migracoes)
    if (pendentes.length > 0 && bancoVazio(db)) {
      prepararConexao(db)
      preparada = true
      aplicarNaTrava(db, migracoes, { soSeVazio: true })
      pendentes = migracoesPendentes(db, migracoes)
    }
    if (pendentes.length > 0) {
      // Atrás do esquema: nada de DDL, pragma de escrita nem migração. O leitor lê o que existe; quem
      // tenta gravar recebe o erro do SQLite (somente leitura) e cai na própria degradação.
      db.close()
      db = abrirComEspera(DatabaseSync, arquivo, { readOnly: true })
      situacoes.set(db, { estado: MIGRACAO_PENDENTE, pendentes: pendentes.map((migracao) => migracao.versao) })
      return db
    }
    if (!preparada) prepararConexao(db)
    situacoes.set(db, { estado: ESQUEMA_EM_DIA, pendentes: [] })
    return db
  } catch (erro) {
    fecharSemLancar(db)
    throw erro
  }
}

/** Situação do arquivo sem abrir para escrita: ausente, vazio, em-dia ou migracao-pendente. */
export function estadoDoBanco(arquivo, migracoes, env = process.env) {
  if (!existsSync(arquivo)) return { estado: 'ausente', pendentes: migracoes.map((migracao) => migracao.versao) }
  const { DatabaseSync } = carregarSqlite(env)
  const db = abrirComEspera(DatabaseSync, arquivo, { readOnly: true })
  try {
    if (bancoVazio(db)) return { estado: 'vazio', pendentes: migracoes.map((migracao) => migracao.versao) }
    const pendentes = migracoesPendentes(db, migracoes).map((migracao) => migracao.versao)
    return { estado: pendentes.length > 0 ? MIGRACAO_PENDENTE : ESQUEMA_EM_DIA, pendentes }
  } finally {
    db.close()
  }
}

const ultimaRegistrada = (db) => {
  const existe = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migracoes'").get()
  return existe ? db.prepare('SELECT max(versao) AS v FROM _migracoes').get().v ?? 0 : 0
}

// Cópia consistente (VACUUM INTO, por uma conexão só de leitura), conferida antes de qualquer migração.
function copiarParaBackup(DatabaseSync, arquivo, destino) {
  mkdirSync(dirname(destino), { recursive: true })
  const origem = abrirComEspera(DatabaseSync, arquivo, { readOnly: true })
  try {
    origem.prepare('VACUUM INTO ?').run(destino)
  } finally {
    origem.close()
  }
  const copia = abrirComEspera(DatabaseSync, destino, { readOnly: true })
  try {
    const integridade = copia.prepare('PRAGMA integrity_check').all().map((linha) => Object.values(linha)[0]).join('; ')
    if (integridade !== 'ok') throw new Error(`O backup de ${basename(arquivo)} antes da migração não confere: ${integridade}`)
  } finally {
    copia.close()
  }
}

/**
 * EN4.4 · Migração explícita de um arquivo: cria o banco inexistente ou vazio no esquema inteiro, ou
 * aplica as pendentes de um banco existente numa transação só, com a conferência da raiz na trava.
 * Idempotente: banco em dia não é tocado. Devolve { migracao, aplicadas, criado }.
 */
export function migrarBanco(arquivo, migracoes, env = process.env) {
  const { DatabaseSync } = carregarSqlite(env)
  exigirLicencaParaCriar(arquivo, migracoes)
  mkdirSync(dirname(arquivo), { recursive: true })
  const db = abrirComEspera(DatabaseSync, arquivo)
  try {
    const vazio = bancoVazio(db)
    let aplicadas = []
    if (migracoesPendentes(db, migracoes).length > 0) {
      prepararConexao(db)
      aplicadas = aplicarNaTrava(db, migracoes)
    }
    return { migracao: ultimaRegistrada(db), aplicadas, criado: vazio && aplicadas.length > 0 }
  } finally {
    db.close()
  }
}

/**
 * EN4.4 · A migração dos bancos da casa, no formato que a porta de ativação chama em `migrar`
 * ({ pastaBanco, raiz, versao }; raiz e versao ficam para o aplicador da porta). `bancos` é o esquema a
 * aplicar (padrão: o desta raiz). Primeiro confere e, com `backup`, copia todo banco existente que vai
 * mudar para <pastaBanco>\antes-da-migracao-<carimbo>; só depois migra, um banco por transação.
 * Devolve { pastaBanco, bancos: { nome: { migracao, aplicadas, criado } }, backup }.
 */
export function migrarBancosDaCasa({ pastaBanco, bancos = BANCOS, env = process.env, backup = true, agora = agoraIso() } = {}) {
  if (typeof pastaBanco !== 'string' || pastaBanco === '') throw new Error('A migração da casa exige a pasta do banco.')
  const pasta = resolve(pastaBanco)
  const { DatabaseSync } = carregarSqlite(env)
  const pastaDoBackup = join(pasta, `antes-da-migracao-${String(agora).replace(/[:.]/g, '-')}`)
  let copiou = false
  for (const { arquivo, migracoes } of Object.values(bancos)) {
    const caminho = join(pasta, arquivo)
    if (!backup || estadoDoBanco(caminho, migracoes, env).estado !== MIGRACAO_PENDENTE) continue
    copiarParaBackup(DatabaseSync, caminho, join(pastaDoBackup, arquivo))
    copiou = true
  }
  const resultado = {}
  for (const [nome, { arquivo, migracoes }] of Object.entries(bancos)) {
    resultado[nome] = migrarBanco(join(pasta, arquivo), migracoes, env)
  }
  return { pastaBanco: pasta, bancos: resultado, backup: copiou ? pastaDoBackup : null }
}

// Abre, usa e fecha. No Windows, conexão esquecida aberta segura o arquivo e impede apagar a pasta.
// O uso é síncrono: uma promessa devolvida aqui seguiria usando a conexão depois do close.
export function comBanco(arquivo, migracoes, uso, env = process.env) {
  const db = abrirBanco(arquivo, migracoes, env)
  try {
    const resultado = uso(db)
    if (resultado !== null && typeof resultado?.then === 'function') {
      throw new Error('Uso do banco não pode ser assíncrono: a conexão fecha ao fim da chamada.')
    }
    return resultado
  } finally {
    db.close()
  }
}

export function arquivoDoBanco(casa, nome, env = process.env) {
  const definicao = BANCOS[nome]
  if (!definicao) throw new Error(`Banco desconhecido na casa: ${nome}`)
  return join(pastaDoBanco(casa, env), definicao.arquivo)
}

export function comBancoDaCasa(casa, nome, uso, env = process.env) {
  return comBanco(arquivoDoBanco(casa, nome, env), BANCOS[nome].migracoes, uso, env)
}

// Banco fora do ar não derruba o Omni: quem chama cai para o arquivo e anota aqui. O diagnóstico
// lê este registro; ele nunca leva conteúdo de memória nem segredo, só a operação e o erro.
export function registrarDegradacao(casa, operacao, erro, env = process.env) {
  try {
    const pasta = pastaDoBanco(casa, env)
    mkdirSync(pasta, { recursive: true })
    const linha = {
      em: agoraIso(),
      operacao,
      codigo: typeof erro?.code === 'string' ? erro.code : null,
      // A mensagem do JSON.parse traz trecho do texto lido; trecho de memória não vai para log.
      erro: erro instanceof SyntaxError ? 'JSON inválido' : String(erro?.message ?? erro).slice(0, 300)
    }
    appendFileSync(join(pasta, 'degradacoes.jsonl'), `${JSON.stringify(linha)}\n`, 'utf8')
  } catch {
    // Anotar a degradação nunca pode virar a segunda falha.
  }
}
