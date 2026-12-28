// Fundação da casa do Omni em SQLite embutido (node:sqlite): sem servidor, porta nem instalação.
// Desenho: docs/superpowers/specs/2026-11-04-casa-unica-tres-agentes-design.md (§3).
//
// Regras que mantêm a fila de gravação curta (§3.5):
// 1. transação curta, síncrona, nunca aberta durante chamada de modelo, rede ou ferramenta;
// 2. gravação sempre em BEGIN IMMEDIATE (ler e promover depois devolve SQLITE_BUSY sem esperar);
// 3. toda conexão fecha ao fim do uso; ninguém segura o arquivo aberto à toa.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, constants as fsConstants, copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { OPERACAO_MIGRACAO, exigirConferenciaNaTrava } from '../conferencia-raiz.mjs'
import { BANCOS } from './esquemas.mjs'
import { REGRA_CLASSES, classeDaFalhaDeComponente, ehClasseFalha } from '../fundacao/escada-evidencia.mjs'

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

// EN5.12: os estados JSON que migram (learning/daily-scan.json) também respeitam a recusa. Devolve o
// motivo quando a operação corre dentro de comMigracaoRecusada; senão null.
export function motivoDaMigracaoRecusada() {
  return recusaDeMigracao.getStore()?.motivo ?? null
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

// Guarda de TESTE (G6 P10, 27/12: suítes rodadas com o OMNI_CASA_BANCO herdado da sessão trocaram o
// omni.db de uma sessão por um arquivo de 2.800 bytes). Só age dentro do executor de testes do Node
// (NODE_TEST_CONTEXT, que ele põe em cada arquivo de teste, ou --test no próprio processo); fora dele a
// função devolve o caminho como veio, e a produção não muda. Sob teste, OMNI_CASA_BANCO fora da pasta
// temporária do sistema, pelo caminho real (junction e symlink resolvidos), é recusado antes de qualquer
// banco ser aberto ou criado.
export const ERRO_TESTE_BANCO_FORA_DO_TEMP = 'OMNI_TESTE_BANCO_FORA_DO_TEMP'

function sobTesteDoNode() {
  return typeof process.env.NODE_TEST_CONTEXT === 'string' || process.execArgv.includes('--test')
}

// O caminho real, não o léxico: junction ou symlink dentro do temporário que aponta para fora não passa.
// O caminho ainda não existe por inteiro (o banco nasce depois): resolve o maior ancestral que existe e
// junta o resto. Sem nenhum ancestral resolvível, devolve null (recusa).
function caminhoReal(caminho) {
  let atual = resolve(caminho)
  const resto = []
  for (;;) {
    try {
      return join(realpathSync.native(atual), ...resto)
    } catch (erro) {
      const pai = dirname(atual)
      if (!['ENOENT', 'ENOTDIR'].includes(erro?.code) || pai === atual) return null
      resto.unshift(basename(atual))
      atual = pai
    }
  }
}

function dentroDoTemporario(caminho) {
  const raiz = caminhoReal(tmpdir())
  const real = caminhoReal(caminho)
  if (!raiz || !real) return false
  const dentro = relative(raiz, real)
  return dentro !== '' && !isAbsolute(dentro) && dentro.split(sep)[0] !== '..'
}

function guardaDeTeste(caminho) {
  if (!sobTesteDoNode() || dentroDoTemporario(caminho)) return caminho
  throw Object.assign(new Error(
    `Teste recusado: OMNI_CASA_BANCO aponta para fora da pasta temporária (${caminho}). Um teste nunca abre o banco ` +
    `de uma casa real: rode sem a variável (env -u OMNI_CASA_BANCO) ou aponte-a para uma pasta dentro de ${tmpdir()}.`
  ), { code: ERRO_TESTE_BANCO_FORA_DO_TEMP })
}

// Onde moram os arquivos .db. A casa de produção (%APPDATA%\omni) guarda o banco em
// %LOCALAPPDATA%\omni\casa: o Roaming pode ser copiado pelo perfil do domínio, e banco aberto
// não pode morar em pasta que outro processo copia por baixo (§3). Qualquer outra casa
// (teste, casa alternativa) guarda o banco dentro dela, em <casa>\casa.
export function pastaDoBanco(casa, env = process.env) {
  if (env.OMNI_CASA_BANCO) return guardaDeTeste(resolve(env.OMNI_CASA_BANCO))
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
// PV-12 · Banco com migração que este código não conhece (um Omni mais novo já passou por ele): a política
// é ler degradado sem gravar (compatibilidade.json `estadoMaisNovoQueOCodigo`). Abre só leitura com esta
// situação e as versões desconhecidas; a migração explícita recusa com OMNI_BANCO_MAIS_NOVO.
export const ESQUEMA_MAIS_NOVO = 'estado-mais-novo-que-o-codigo'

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

// O que falta migrar e se o banco esta vazio, na MESMA fotografia. Lidas em duas consultas soltas, outro
// processo podia concluir a migracao entre elas: sobrava pendente com banco nao vazio, a abertura tomava
// o banco por atrasado e o abria somente leitura, e a primeira escrita estourava readonly (G5, #57).
function fotografiaDoEsquema(db, migracoes) {
  db.exec('BEGIN')
  try {
    return { pendentes: migracoesPendentes(db, migracoes), vazio: bancoVazio(db), desconhecidas: versoesDesconhecidas(db, migracoes) }
  } finally {
    db.exec('COMMIT')
  }
}

// PV-12 · As versões registradas no banco que este código não conhece. Sem contrato de migrações não há
// com o que comparar.
function versoesDesconhecidas(db, migracoes) {
  if (migracoes.length === 0) return []
  const existe = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migracoes'").get()
  if (!existe) return []
  const conhecidas = new Set(migracoes.map((migracao) => migracao.versao))
  return db.prepare('SELECT versao FROM _migracoes ORDER BY versao').all()
    .map((linha) => linha.versao)
    .filter((versao) => !conhecidas.has(versao))
}

/** PV-12 · O banco está numa migração que este código não conhece: nada é gravado nem migrado. */
export class BancoMaisNovoError extends Error {
  constructor(arquivo, desconhecidas, migracoes) {
    const conhecida = Math.max(0, ...migracoes.map((migracao) => migracao.versao))
    super(`O ${basename(arquivo)} está na migração ${Math.max(...desconhecidas)} e este Omni conhece até a ${conhecida}; nada foi gravado nem migrado. Atualize o Omni antes de gravar neste banco.`)
    this.name = 'BancoMaisNovoError'
    this.code = 'OMNI_BANCO_MAIS_NOVO'
    this.desconhecidas = [...desconhecidas]
  }
}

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
// EN4.6 · `antesDeAplicar` roda com a trava de escrita na mão, depois da conferência e antes do primeiro
// DDL: é onde a migração tira a foto do backup, sem janela para um escritor gravar entre a foto e a migração.
function aplicarNaTrava(db, migracoes, { soSeVazio = false, antesDeAplicar = null } = {}) {
  return transacao(db, () => {
    if (soSeVazio && !bancoVazio(db)) return []
    const desconhecidas = versoesDesconhecidas(db, migracoes)
    if (desconhecidas.length > 0) throw new BancoMaisNovoError(db.location?.() ?? 'banco', desconhecidas, migracoes)
    const pendentes = migracoesPendentes(db, migracoes)
    if (pendentes.length === 0) return []
    const recusa = recusaDeMigracao.getStore()
    if (recusa) throw new MigracaoRecusadaError(recusa.motivo)
    exigirConferenciaNaTrava('antes-da-migracao', { operacao: OPERACAO_MIGRACAO })
    if (antesDeAplicar) antesDeAplicar()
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
    let { pendentes, vazio, desconhecidas } = fotografiaDoEsquema(db, migracoes)
    if (desconhecidas.length > 0) {
      // PV-12 · À frente do código: nada de DDL, pragma de escrita nem migração. Lê o que existe; quem
      // tenta gravar recebe o erro do SQLite (somente leitura) e a situação diz o porquê.
      db.close()
      db = abrirComEspera(DatabaseSync, arquivo, { readOnly: true })
      situacoes.set(db, { estado: ESQUEMA_MAIS_NOVO, pendentes: pendentes.map((migracao) => migracao.versao), desconhecidas })
      return db
    }
    if (pendentes.length > 0 && vazio) {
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
    const desconhecidas = versoesDesconhecidas(db, migracoes)
    if (desconhecidas.length > 0) return { estado: ESQUEMA_MAIS_NOVO, pendentes, desconhecidas }
    return { estado: pendentes.length > 0 ? MIGRACAO_PENDENTE : ESQUEMA_EM_DIA, pendentes }
  } finally {
    db.close()
  }
}

const ultimaRegistrada = (db) => {
  const existe = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migracoes'").get()
  return existe ? db.prepare('SELECT max(versao) AS v FROM _migracoes').get().v ?? 0 : 0
}

/**
 * EN4.6 · Foto consistente de um banco vivo: VACUUM INTO por uma conexão só de leitura (pega o último
 * estado confirmado, com o -wal, num arquivo só), conferida por integrity_check. A leitura não aplica nem
 * apaga o -wal do original. Serve ao backup da migração (tirado com a trava de escrita na mão) e à leitura
 * dos vetos da casa na importação. Destino que já existe reprova (o SQLite não sobrescreve).
 */
export function fotografarBanco(arquivo, destino, env = process.env) {
  copiarParaBackup(carregarSqlite(env).DatabaseSync, arquivo, destino)
  return destino
}

/**
 * EN4.6 · Quiescência comprovada de um banco da casa (todos vivem em WAL): sair do WAL (journal_mode =
 * DELETE) só passa quando nenhuma outra conexão está aberta no arquivo, nem ociosa; o SQLite recusa com
 * "database is locked" caso contrário. Passou: o -wal foi assentado no arquivo principal e removido, e
 * conexão nova só nasceria abrindo este caminho de novo. Não depende de o rename recusar arquivo aberto
 * (o Windows recusa; o Linux não). Recusa com OMNI_BANCO_COM_CONEXAO, sem mudar o conteúdo.
 * A prova só existe em WAL: em outro modo de diário a troca para DELETE vinga mesmo com conexão aberta
 * (medido em 25/12/2026), então banco fora de WAL recusa com OMNI_BANCO_QUIESCENCIA_NAO_PROVADA, sem
 * tentar a troca e sem presumir equivalência entre os modos. Nunca aprova sem a prova.
 */
export const QUIESCENCIA_NAO_PROVADA = 'OMNI_BANCO_QUIESCENCIA_NAO_PROVADA'

export function exigirQuiescencia(arquivo, env = process.env, { esperaMs = 500 } = {}) {
  const { DatabaseSync } = carregarSqlite(env)
  let db = null
  let modoAntes = null
  try {
    db = new DatabaseSync(arquivo)
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(esperaMs))}`)
    modoAntes = String(Object.values(db.prepare('PRAGMA journal_mode').get() ?? {})[0] ?? '').toLowerCase()
    if (modoAntes === 'wal') {
      const modo = String(Object.values(db.prepare('PRAGMA journal_mode = DELETE').get() ?? {})[0] ?? '').toLowerCase()
      if (modo !== 'delete') throw new Error(`o banco ficou em ${modo || 'modo desconhecido'}`)
      return { arquivo, modo }
    }
  } catch (erro) {
    const falha = new Error(`Outra conexão ainda está aberta em ${basename(arquivo)}: ${erro?.message ?? erro}`, { cause: erro })
    falha.code = 'OMNI_BANCO_COM_CONEXAO'
    throw falha
  } finally {
    fecharSemLancar(db)
  }
  const falha = new Error(`Quiescência não provada em ${basename(arquivo)}: o banco está em ${modoAntes || 'modo desconhecido'}, não em WAL; sair do WAL é a única prova de que nenhuma conexão o segura, e fora dele não há prova.`)
  falha.code = QUIESCENCIA_NAO_PROVADA
  throw falha
}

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
    if (integridade !== 'ok') throw new Error(`A foto de ${basename(arquivo)} não confere: ${integridade}`)
  } finally {
    copia.close()
  }
}

/**
 * EN4.4 · Migração explícita de um arquivo: cria o banco inexistente ou vazio no esquema inteiro, ou
 * aplica as pendentes de um banco existente numa transação só, com a conferência da raiz na trava.
 * Idempotente: banco em dia não é tocado. Devolve { migracao, aplicadas, criado }.
 */
export function migrarBanco(arquivo, migracoes, env = process.env, { backupEm = null, aposFoto = null, aposProva = null, conexao = null } = {}) {
  const { DatabaseSync } = carregarSqlite(env)
  // `conexao`: já tomada com a trava exclusiva por migrarBancosDaCasa; esta função passa a ser a dona dela.
  let tomada = Boolean(conexao)
  let db = conexao
  if (!db) {
    exigirLicencaParaCriar(arquivo, migracoes)
    mkdirSync(dirname(arquivo), { recursive: true })
    db = abrirComEspera(DatabaseSync, arquivo)
  }
  try {
    const vazio = bancoVazio(db)
    let aplicadas = []
    let backup = null
    const desconhecidas = versoesDesconhecidas(db, migracoes)
    if (desconhecidas.length > 0) throw new BancoMaisNovoError(arquivo, desconhecidas, migracoes)
    if (migracoesPendentes(db, migracoes).length > 0) {
      // P1 · Banco com dado: a trava exclusiva contínua, da prova de quiescência até o commit (tomarExclusivo).
      // A conexão que a versão antiga tinha aberta recusa a migração; a que chega depois não lê nem grava
      // até o commit, e então já vê o esquema novo. Banco vazio é criação: como antes.
      if (!vazio && !tomada) {
        tomarExclusivo(db, arquivo)
        tomada = true
      }
      if (!tomada) prepararConexao(db)
      if (aposProva && tomada) aposProva({ arquivo })
      // EN4.6 · Foto do backup com a trava na mão: o que ela tem é exatamente o que a migração recebe. Com a
      // trava exclusiva e fora do WAL, o arquivo principal é o banco inteiro e ninguém o muda: a foto é a
      // cópia do arquivo (outra conexão, como o VACUUM INTO, nem leria). Banco vazio não tem o que guardar.
      const antesDeAplicar = backupEm && !vazio
        ? () => {
          copiarSobATrava(DatabaseSync, arquivo, backupEm)
          backup = backupEm
          if (aposFoto) aposFoto({ arquivo, backup })
        }
        : null
      aplicadas = aplicarNaTrava(db, migracoes, { antesDeAplicar })
    }
    return { migracao: ultimaRegistrada(db), aplicadas, criado: vazio && aplicadas.length > 0, backup }
  } catch (erro) {
    throw traduzirOcupado(arquivo, erro)
  } finally {
    if (tomada) soltarExclusivo(db)
    fecharSemLancar(db)
  }
}

const CONEXAO_ABERTA = 'OMNI_BANCO_COM_CONEXAO'
const ESPERA_QUIESCENCIA_MS = 500
const modoDoDiario = (linha) => String(Object.values(linha ?? {})[0] ?? '').toLowerCase()

function traduzirOcupado(arquivo, erro) {
  if (erro?.code === CONEXAO_ABERTA) return new BancoOcupadoError(arquivo, erro, { motivo: 'conexao-aberta' })
  if ((erro?.errcode & 0xff) === SQLITE_BUSY) return new BancoOcupadoError(arquivo, erro)
  return erro
}

/**
 * P1 · Trava exclusiva contínua, com a prova de quiescência no mesmo gesto. O que o SQLite garante (medido
 * em 28/12/2026, node:sqlite):
 * - `locking_mode = EXCLUSIVE`: a conexão nunca solta a trava de arquivo que tomar, nem depois do COMMIT,
 *   até voltar a NORMAL e acessar de novo, ou fechar;
 * - sair do WAL (`journal_mode = DELETE`) exige a trava exclusiva do arquivo e só passa sem outra conexão
 *   aberta, nem ociosa ("database is locked" caso contrário). Com o modo exclusivo, a trava tomada nessa
 *   saída fica: a prova e a posse da trava são o mesmo passo, sem intervalo;
 * - daí até soltar, outra conexão (nova ou que abriu o arquivo sem ler) recebe SQLITE_BUSY em toda leitura
 *   e escrita. Quem esperar lê depois do commit, já no esquema novo, e a conferência dela (PV-12) vale.
 * Banco fora do WAL (a cópia do pacote e a foto chegam assim) toma a mesma trava por BEGIN EXCLUSIVE, que
 * falha se alguém lê ou grava naquele instante; conexão ociosa fora do WAL não segura trava e não é vista,
 * mas toda conexão de escrita do Omni põe o banco em WAL ao abrir e só se sai do WAL sem outra conexão:
 * banco fora do WAL não tem conexão de escrita do Omni aberta. Daqui em diante a trava vale igual.
 * Recusa com OMNI_BANCO_COM_CONEXAO, sem mudar o conteúdo.
 */
function tomarExclusivo(db, arquivo) {
  db.exec(`PRAGMA busy_timeout = ${ESPERA_QUIESCENCIA_MS}`)
  try {
    db.prepare('PRAGMA locking_mode = EXCLUSIVE').get()
    if (modoDoDiario(db.prepare('PRAGMA journal_mode').get()) === 'wal') {
      const modo = modoDoDiario(db.prepare('PRAGMA journal_mode = DELETE').get())
      if (modo !== 'delete') throw new Error(`o banco ficou em ${modo || 'modo desconhecido'}`)
    } else {
      db.exec('BEGIN EXCLUSIVE')
      db.exec('COMMIT')
    }
  } catch (erro) {
    try { db.prepare('PRAGMA locking_mode = NORMAL').get() } catch { /* a conexão fecha em seguida */ }
    const falha = new Error(`Outra conexão ainda está aberta em ${basename(arquivo)}: ${erro?.message ?? erro}`, { cause: erro })
    falha.code = CONEXAO_ABERTA
    throw falha
  } finally {
    db.exec(`PRAGMA busy_timeout = ${ESPERA_OCUPADO_MS}`)
  }
}

// Solta a trava exclusiva e devolve o banco ao WAL. Nunca lança: falhou, a próxima abertura de escrita
// põe o banco em WAL (prepararConexao).
function soltarExclusivo(db) {
  try {
    db.prepare('PRAGMA locking_mode = NORMAL').get()
    prepararConexao(db)
  } catch {
    // fica fora do WAL até a próxima abertura de escrita
  }
}

// A foto sob a trava exclusiva, fora do WAL e antes de qualquer escrita da transação: o arquivo principal é
// o banco inteiro. Destino que já existe reprova (como o VACUUM INTO); a cópia passa pelo integrity_check.
function copiarSobATrava(DatabaseSync, arquivo, destino) {
  mkdirSync(dirname(destino), { recursive: true })
  copyFileSync(arquivo, destino, fsConstants.COPYFILE_EXCL)
  const copia = abrirComEspera(DatabaseSync, destino, { readOnly: true })
  try {
    const integridade = copia.prepare('PRAGMA integrity_check').all().map((linha) => Object.values(linha)[0]).join('; ')
    if (integridade !== 'ok') throw new Error(`A foto de ${basename(arquivo)} não confere: ${integridade}`)
  } finally {
    copia.close()
  }
}

/**
 * P1 · Para a volta da porta: abre e toma o banco com a trava exclusiva contínua (tomarExclusivo). Quem
 * chama confere e muda o banco com ela na mão e fecha a conexão no fim (fechar solta a trava). Conexão viva
 * é BancoOcupadoError (conexao-aberta), sem efeito no conteúdo.
 */
export function tomarBancoComTravaExclusiva(arquivo, env = process.env) {
  const db = abrirComEspera(carregarSqlite(env).DatabaseSync, arquivo)
  try {
    tomarExclusivo(db, arquivo)
    return db
  } catch (erro) {
    fecharSemLancar(db)
    throw traduzirOcupado(arquivo, erro)
  }
}

const textoDoValor = (_chave, valor) => {
  if (typeof valor === 'bigint') return `${valor}n`
  if (valor instanceof Uint8Array) return `x'${Buffer.from(valor).toString('hex')}'`
  return valor
}

/**
 * P1 · Impressão do conteúdo de um banco pela conexão dada: objetos do esquema, user_version e as linhas de
 * cada tabela, na ordem em que a tabela as guarda. Muda com qualquer escrita; não muda com o modo de diário
 * nem com o checkpoint (que mexem nos bytes do arquivo, não no conteúdo).
 */
export function impressaoDoConteudo(db) {
  const h = createHash('sha256')
  const objetos = db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all()
  h.update(JSON.stringify(objetos.map((o) => [o.type, o.name, o.tbl_name, o.sql])))
  h.update(`\nuser_version=${Object.values(db.prepare('PRAGMA user_version').get() ?? {})[0]}\n`)
  for (const { type, name } of objetos) {
    if (type !== 'table') continue
    h.update(`\n#${name}\n`)
    for (const linha of db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}"`).iterate()) h.update(`${JSON.stringify(linha, textoDoValor)}\n`)
  }
  return h.digest('hex')
}

// P1 · Abre e toma, com a trava exclusiva, o banco existente que vai migrar (com dado e migração pendente).
// Ausente, vazio, em dia ou à frente do código: null (a migração dele decide sozinha).
function tomarSeVaiMigrar(arquivo, migracoes, env) {
  if (!existsSync(arquivo)) return null
  const db = abrirComEspera(carregarSqlite(env).DatabaseSync, arquivo)
  try {
    const { pendentes, vazio, desconhecidas } = fotografiaDoEsquema(db, migracoes)
    if (vazio || pendentes.length === 0 || desconhecidas.length > 0) {
      fecharSemLancar(db)
      return null
    }
    tomarExclusivo(db, arquivo)
    return db
  } catch (erro) {
    fecharSemLancar(db)
    throw traduzirOcupado(arquivo, erro)
  }
}

/**
 * EN4.6 · Outro processo segurou a escrita do banco além do prazo da espera. A migração não mata trabalho
 * vivo nem força a trava: recusa, sem mudar nada (a transação nem começou), e quem chamou pode tentar de
 * novo quando o escritor soltar. Na porta de ativação isso é falha sem efeito: o item volta a preparado.
 * P1 · `motivo: 'conexao-aberta'`: uma conexão (mesmo ociosa) segura o banco e a migração não prova a
 * quiescência; é a mesma recusa sem efeito, com o motivo e o que fazer (fechar o Omni e tentar de novo).
 */
export class BancoOcupadoError extends Error {
  constructor(arquivo, causa, { motivo = 'trava-ocupada' } = {}) {
    super(motivo === 'conexao-aberta'
      ? `Outra conexão está aberta em ${basename(arquivo)} (um Omni em uso: servir, ilha ou sessão) e a migração ou a volta exige o banco quieto; nada mudou. Feche o Omni e tente de novo.`
      : `Outro processo está gravando em ${basename(arquivo)} e não soltou a trava a tempo; a migração não mudou nada e pode ser tentada de novo.`, { cause: causa })
    this.name = 'BancoOcupadoError'
    this.code = 'OMNI_BANCO_OCUPADO'
    this.motivo = motivo
  }
}

/**
 * EN4.4 · A migração dos bancos da casa, no formato que a porta de ativação chama em `migrar`
 * ({ pastaBanco, raiz, versao }; raiz e versao ficam para o aplicador da porta). `bancos` é o esquema a
 * aplicar (padrão: o desta raiz). Um banco por transação; com `backup`, cada banco existente que vai
 * mudar é fotografado para <pastaBanco>\antes-da-migracao-<carimbo> dentro da própria trava de escrita,
 * depois da conferência e antes do primeiro DDL (EN4.6: sem janela entre a foto e a migração). `aposFoto`
 * é o ponto de observação logo depois da foto, ainda com a trava na mão; `aposProva`, logo depois da prova
 * de quiescência (trava exclusiva tomada), antes da conferência e do DDL. Trava que não vem no prazo é
 * BancoOcupadoError, sem mudança. `fotoEm` troca a pasta das fotos (a porta de ativação as guarda junto
 * da volta dela). Devolve { pastaBanco, bancos: { nome: { migracao, aplicadas, criado, backup } }, backup }.
 */
export function migrarBancosDaCasa({
  pastaBanco, bancos = BANCOS, env = process.env, backup = true, agora = agoraIso(), aposFoto = null, aposProva = null, fotoEm = null
} = {}) {
  if (typeof pastaBanco !== 'string' || pastaBanco === '') throw new Error('A migração da casa exige a pasta do banco.')
  const pasta = resolve(pastaBanco)
  const pastaDoBackup = fotoEm ? resolve(fotoEm) : join(pasta, `antes-da-migracao-${String(agora).replace(/[:.]/g, '-')}`)
  // P1 · Antes de criar ou migrar qualquer banco, toma com a trava exclusiva todos os que vão migrar: conexão
  // viva em qualquer um recusa a casa inteira sem efeito, em vez de deixar os bancos de antes já migrados.
  // Cada trava fica com a conexão até o commit do banco dela (sem intervalo entre a prova e o efeito).
  const tomadas = new Map()
  try {
    for (const [nome, { arquivo, migracoes }] of Object.entries(bancos)) {
      const db = tomarSeVaiMigrar(join(pasta, arquivo), migracoes, env)
      if (db) tomadas.set(nome, db)
    }
  } catch (erro) {
    for (const db of tomadas.values()) { soltarExclusivo(db); fecharSemLancar(db) }
    if (erro && typeof erro === 'object') erro.semEfeito = true // nenhum banco criado nem migrado ainda
    throw erro
  }
  const resultado = {}
  try {
    for (const [nome, { arquivo, migracoes }] of Object.entries(bancos)) {
      const existia = existsSync(join(pasta, arquivo))
      const conexao = tomadas.get(nome) ?? null
      tomadas.delete(nome)
      try {
        resultado[nome] = migrarBanco(join(pasta, arquivo), migracoes, env, {
          backupEm: backup ? join(pastaDoBackup, arquivo) : null,
          aposFoto,
          aposProva,
          conexao
        })
      } catch (erro) {
      // Falha sem nenhum banco anterior migrado nesta chamada: a casa saiu como entrou em conteúdo (o banco
      // que falhou desfez a transação dele). Com algum já migrado (uma transação por banco), ou com o banco
      // que falhou criado agora, a recusa não é sem efeito e quem chama não pode dizer que é. P1 · Vale para
      // toda falha, não só a ocupada: a prova da quiescência muda os bytes do cabeçalho sem mudar o conteúdo,
      // e quem chama (a porta) pergunta aqui em vez de inferir pelo hash do arquivo.
        if (erro && typeof erro === 'object') {
          erro.semEfeito = existia && Object.values(resultado).every((item) => item.aplicadas.length === 0)
        }
        throw erro
      }
    }
  } finally {
    for (const db of tomadas.values()) { soltarExclusivo(db); fecharSemLancar(db) }
  }
  const copiou = Object.values(resultado).some((item) => item.backup !== null)
  return { pastaBanco: pasta, bancos: resultado, backup: copiou ? pastaDoBackup : null }
}

// Abre, usa e fecha. No Windows, conexão esquecida aberta segura o arquivo e impede apagar a pasta.
// O uso é síncrono: uma promessa devolvida aqui seguiria usando a conexão depois do close.
// Conexão por processo, só para processo curto que a pede (o executável do hook): cada chamada a
// comBanco abria, conferia o esquema e fechava o omni.db; um UserPromptSubmit fazia isso uma dúzia de
// vezes. Ligada, a conexão com o esquema em dia volta para cá ao fim do uso e a próxima chamada ao mesmo
// arquivo a reaproveita; na saída do processo todas fecham. Só volta conexão limpa: em dia (nunca a de
// migração pendente, que é só leitura e precisa reabrir), aberta e fora de transação. Uso que lança fecha
// a conexão como antes. Durante o uso a conexão sai do mapa, então chamada aninhada ao mesmo arquivo abre
// a sua própria e nunca fecha a de fora. Processo longo e teste não ligam: no Windows, conexão presa
// impede apagar a pasta. A chave é o arquivo e o contrato de migrações com que a conexão foi conferida:
// o mesmo arquivo pedido com outro conjunto de migrações nunca recebe a conexão "em dia" do conjunto antigo.
let conexoesPorProcesso = null
const contratos = new WeakMap()

function contratoDasMigracoes(migracoes) {
  let contrato = contratos.get(migracoes)
  if (contrato === undefined) {
    contrato = sha256(migracoes.map((migracao) => `${migracao.versao}:${sha256(migracao.sql)}`).join('\n'))
    contratos.set(migracoes, contrato)
  }
  return contrato
}

export function ativarConexaoPorProcesso() {
  if (conexoesPorProcesso === null) {
    conexoesPorProcesso = new Map()
    process.once('exit', fecharConexoesPorProcesso)
  }
  return desativarConexaoPorProcesso
}

// Quem liga a conexão por processo só para um trecho (a seção crítica da memória) precisa saber se ela já
// estava ligada por outro dono (o executável do hook): nesse caso usa a dele e não a desliga no fim.
export function conexaoPorProcessoAtiva() {
  return conexoesPorProcesso !== null
}

export function fecharConexoesPorProcesso() {
  if (conexoesPorProcesso === null) return
  for (const { db } of conexoesPorProcesso.values()) fecharSemLancar(db)
  conexoesPorProcesso.clear()
}

export function desativarConexaoPorProcesso() {
  fecharConexoesPorProcesso()
  conexoesPorProcesso = null
  process.removeListener('exit', fecharConexoesPorProcesso)
}

function conexaoLimpa(db) {
  try {
    return situacoes.get(db)?.estado === ESQUEMA_EM_DIA && db.isOpen === true && db.isTransaction === false
  } catch {
    return false
  }
}

export function comBanco(arquivo, migracoes, uso, env = process.env) {
  let db = null
  if (conexoesPorProcesso !== null) {
    carregarSqlite(env) // o desligamento por ambiente vale também para a conexão guardada
    const guardada = conexoesPorProcesso.get(arquivo) ?? null
    conexoesPorProcesso.delete(arquivo)
    db = guardada?.db ?? null
    if (db !== null && (guardada.contrato !== contratoDasMigracoes(migracoes) || !conexaoLimpa(db))) {
      fecharSemLancar(db)
      db = null
    }
  }
  db ??= abrirBanco(arquivo, migracoes, env)
  let devolver = false
  try {
    const resultado = uso(db)
    if (resultado !== null && typeof resultado?.then === 'function') {
      throw new Error('Uso do banco não pode ser assíncrono: a conexão fecha ao fim da chamada.')
    }
    devolver = conexoesPorProcesso !== null && !conexoesPorProcesso.has(arquivo) && conexaoLimpa(db)
    return resultado
  } finally {
    if (devolver) conexoesPorProcesso.set(arquivo, { db, contrato: contratoDasMigracoes(migracoes) })
    else db.close()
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
      erro: erro instanceof SyntaxError ? 'JSON inválido' : String(erro?.message ?? erro).slice(0, 300),
      // EN5.15 (Q12, 84): a classe da causa vai no registro, com a versão da regra que classificou. Quem
      // sabe mais (o hook, pelo erro original) manda a classe; sem ela, a regra decide pelo tipo e código.
      classe: ehClasseFalha(erro?.classe) ? erro.classe : classeDaFalhaDeComponente(erro),
      regraClasse: REGRA_CLASSES
    }
    appendFileSync(join(pasta, 'degradacoes.jsonl'), `${JSON.stringify(linha)}\n`, 'utf8')
  } catch {
    // Anotar a degradação nunca pode virar a segunda falha.
  }
}
