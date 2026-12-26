// EN5.5d (K25; AC32, AC27) · Backup e restauração do estado das missões (missoes e missao_eventos do omni.db).
// - Backup consistente pelo MESMO caminho de foto da EN4.6 (fotografarBanco: VACUUM INTO por conexão só de
//   leitura, com o -wal, conferido por integrity_check), lido da foto, nunca do banco vivo: as duas tabelas saem
//   do mesmo instante. O pacote é um arquivo JSON novo (nunca sobrescreve) com o retrato por tabela (o mesmo
//   retratoDaTabela do pacote da casa: sha256 linha a linha na ordem da chave) e o sha256 do conteúdo inteiro.
// - Restauração: o sha256 do conteúdo confere antes de tocar no banco (pacote adulterado é recusado); o estado
//   atual vai antes para um backup datado ao lado do banco; as duas tabelas são trocadas numa transação só e o
//   retrato de cada uma é conferido DENTRO dela contra o do pacote. Qualquer falha no meio desfaz tudo: nunca
//   há estado misto. O recibo traz o sha256 do pacote e o retrato conferido; a restauração entra em _importacoes.
// O sha256 do conteúdo prova integridade, não autoria: entre máquinas o estado viaja pelo pacote cifrado da casa.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import { BANCOS } from './esquemas.mjs'
import { agoraIso, arquivoDoBanco, carregarSqlite, comBancoDaCasa, fotografarBanco, maquinaAtual, pastaDoBanco, sha256, transacao, uuidv7 } from './banco.mjs'
import { retratoDaTabela } from './pacote-casa.mjs'

export const FORMATO_BACKUP_MISSOES = 'omni-missoes-backup'
export const VERSAO_BACKUP_MISSOES = 1
export const TABELAS_DAS_MISSOES = Object.freeze(['missoes', 'missao_eventos'])

export class BackupMissoesError extends Error {
  constructor(codigo, mensagem, detalhes = {}) {
    super(mensagem)
    this.name = 'BackupMissoesError'
    this.code = codigo
    Object.assign(this, detalhes)
  }
}

const objeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor)
const HEX64 = /^[a-f0-9]{64}$/u

// sha256 do conteúdo do pacote sem o próprio campo sha256 (ordem de chaves fixa: a do pacote gravado).
function shaDoConteudo(conteudo) {
  const { sha256: _sha, ...resto } = conteudo
  return sha256(JSON.stringify(resto))
}

const ident = (nome) => `"${String(nome).replaceAll('"', '""')}"`
const colunasDe = (db, tabela) => db.prepare(`PRAGMA table_info(${ident(tabela)})`).all().map((coluna) => coluna.name)

/**
 * Backup das missões da casa num arquivo novo. Devolve o recibo { saida, sha256, tabelas, migracao }.
 */
export function fazerBackupDasMissoes(casa, saida, { env = process.env, agora = agoraIso(), maquina = maquinaAtual() } = {}) {
  const destino = resolve(saida)
  if (existsSync(destino)) throw new BackupMissoesError('saida-existe', 'O arquivo de saída já existe; o backup não sobrescreve.')
  const origem = arquivoDoBanco(casa, 'omni', env)
  if (!existsSync(origem)) throw new BackupMissoesError('sem-banco', 'A casa não tem omni.db; não há missões para o backup.')
  const temporaria = join(pastaDoBanco(casa, env), `.backup-missoes-${randomUUID()}`)
  try {
    mkdirSync(temporaria, { recursive: true })
    const foto = fotografarBanco(origem, join(temporaria, BANCOS.omni.arquivo), env)
    const { DatabaseSync } = carregarSqlite(env)
    const db = new DatabaseSync(foto, { readOnly: true })
    let conteudo
    try {
      const migracao = db.prepare('SELECT max(versao) AS v FROM _migracoes').get().v ?? 0
      const tabelas = {}
      const linhas = {}
      for (const tabela of TABELAS_DAS_MISSOES) {
        tabelas[tabela] = { colunas: colunasDe(db, tabela), ...retratoDaTabela(db, tabela) }
        linhas[tabela] = db.prepare(`SELECT * FROM ${ident(tabela)} ORDER BY id`).all().map((linha) => ({ ...linha }))
      }
      conteudo = { formato: FORMATO_BACKUP_MISSOES, versao: VERSAO_BACKUP_MISSOES, criado_em: agora, maquina, migracao, tabelas, linhas }
    } finally {
      db.close()
    }
    const pacote = { ...conteudo, sha256: shaDoConteudo(conteudo) }
    writeFileSync(destino, `${JSON.stringify(pacote)}\n`, { encoding: 'utf8', flag: 'wx' })
    return {
      saida: destino,
      sha256: pacote.sha256,
      migracao: conteudo.migracao,
      tabelas: Object.fromEntries(TABELAS_DAS_MISSOES.map((tabela) => [tabela, { linhas: conteudo.tabelas[tabela].linhas, sha256: conteudo.tabelas[tabela].sha256 }]))
    }
  } finally {
    rmSync(temporaria, { recursive: true, force: true })
  }
}

// Lê e confere o pacote antes de qualquer escrita: forma, versão e sha256 do conteúdo.
export function conferirBackupDasMissoes(arquivo) {
  let pacote
  try { pacote = JSON.parse(readFileSync(resolve(arquivo), 'utf8')) } catch {
    throw new BackupMissoesError('pacote-invalido', 'Não achei um backup de missões legível.')
  }
  const forma = objeto(pacote) && pacote.formato === FORMATO_BACKUP_MISSOES && pacote.versao === VERSAO_BACKUP_MISSOES &&
    HEX64.test(pacote.sha256 ?? '') && objeto(pacote.tabelas) && objeto(pacote.linhas) &&
    TABELAS_DAS_MISSOES.every((tabela) => objeto(pacote.tabelas[tabela]) && Array.isArray(pacote.tabelas[tabela].colunas) &&
      HEX64.test(pacote.tabelas[tabela].sha256 ?? '') && Number.isSafeInteger(pacote.tabelas[tabela].linhas) &&
      Array.isArray(pacote.linhas[tabela]) && pacote.linhas[tabela].length === pacote.tabelas[tabela].linhas)
  if (!forma) throw new BackupMissoesError('pacote-invalido', 'O arquivo não descreve um backup de missões do Omni.')
  if (shaDoConteudo(pacote) !== pacote.sha256) {
    throw new BackupMissoesError('pacote-adulterado', 'O conteúdo do backup não bate com o sha256 dele; a restauração não toca no banco.')
  }
  return pacote
}

/**
 * Restaura as missões do pacote na casa. Tudo ou nada: o estado atual vai antes para um backup datado (devolvido
 * em `antes`), as tabelas são trocadas numa transação e o retrato confere dentro dela. `aoPasso` (síncrono) é
 * ponto de observação: 'linhas-gravadas' depois de gravar e antes de conferir (o teste injeta a falha ali).
 */
export function restaurarMissoes(casa, arquivo, { env = process.env, agora = agoraIso(), maquina = maquinaAtual(), aoPasso = null } = {}) {
  const caminho = resolve(arquivo)
  const pacote = conferirBackupDasMissoes(caminho)
  const antes = existsSync(arquivoDoBanco(casa, 'omni', env))
    ? join(pastaDoBanco(casa, env), `missoes-antes-de-restaurar-${agora.replace(/[^0-9]/g, '')}-${randomUUID().slice(0, 8)}.json`)
    : null
  if (antes) fazerBackupDasMissoes(casa, antes, { env, agora, maquina })
  try {
    const conferido = comBancoDaCasa(casa, 'omni', (db) => transacao(db, () => {
      for (const tabela of TABELAS_DAS_MISSOES) {
        const colunas = colunasDe(db, tabela)
        if (JSON.stringify(colunas) !== JSON.stringify(pacote.tabelas[tabela].colunas)) {
          throw new BackupMissoesError('colunas-divergentes', `A tabela ${tabela} desta casa não tem as colunas do backup; atualize o Omni antes de restaurar.`)
        }
      }
      // Eventos antes das missões (sem chave estrangeira, mas a ordem é a mesma da gravação).
      db.exec('DELETE FROM missao_eventos')
      db.exec('DELETE FROM missoes')
      for (const tabela of TABELAS_DAS_MISSOES) {
        const colunas = pacote.tabelas[tabela].colunas
        const inserir = db.prepare(`INSERT INTO ${ident(tabela)} (${colunas.map(ident).join(', ')}) VALUES (${colunas.map(() => '?').join(', ')})`)
        for (const linha of pacote.linhas[tabela]) inserir.run(...colunas.map((coluna) => linha[coluna] ?? null))
      }
      if (aoPasso) aoPasso('linhas-gravadas')
      const retratos = {}
      for (const tabela of TABELAS_DAS_MISSOES) {
        const real = retratoDaTabela(db, tabela)
        if (real.linhas !== pacote.tabelas[tabela].linhas || real.sha256 !== pacote.tabelas[tabela].sha256) {
          throw new BackupMissoesError('restauracao-divergente', `A tabela ${tabela} restaurada não bate com o retrato do backup; nada mudou.`, { tabela, esperado: pacote.tabelas[tabela].sha256, real: real.sha256 })
        }
        retratos[tabela] = real
      }
      db.prepare('INSERT INTO _importacoes (id, tipo, fonte, fonte_sha256, contagens, origem_maquina, feita_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(uuidv7(), 'missoes-restauracao', basename(caminho), pacote.sha256, JSON.stringify(Object.fromEntries(TABELAS_DAS_MISSOES.map((tabela) => [tabela, retratos[tabela].linhas]))), maquina, agora)
      return retratos
    }), env)
    return { restaurado: true, sha256: pacote.sha256, origem: { maquina: pacote.maquina ?? null, criadoEm: pacote.criado_em ?? null }, tabelas: conferido, antes }
  } catch (erro) {
    // Nada mudou no banco (a transação desfez): o backup do antes é redundante e sai.
    if (antes) rmSync(antes, { force: true })
    throw erro
  }
}
