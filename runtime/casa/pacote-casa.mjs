// Pacote da casa (§4.2, §5): retrato por tabela, exportação por VACUUM INTO e importação conferida.
// O pacote é uma pasta com nucleo.db, omni.db, actions.db e manifesto.json. O cofre não entra: o blob DPAPI
// só abre na máquina que o cifrou, e o cofre já tem o próprio pacote cifrado (cofre.mjs exportar).
// O actions.db entrou em 22/12/2026, quando o Actions virou módulo nativo do Omni. Pacote mais antigo, só
// com nucleo e omni, continua válido: conferir e importar andam sobre os bancos que o manifesto traz, e a
// importação dele não toca no actions.db que a casa já tiver.
// EN4.5 (25/12/2026): a pasta em claro é o retrato local e só volta na máquina que o gerou; entre
// máquinas o pacote vai num arquivo cifrado pela frase-mestra (exportarPacoteCifrado), com a parte do
// registro de autoridade que viaja. Em toda importação os vetos só crescem: os da casa se unem aos do
// pacote, e cada estado que viaja é projetado no disco para o arquivo antigo não voltar por cima.
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync,
  writeFileSync, writeSync
} from 'node:fs'
import { basename, join, resolve } from 'node:path'

import {
  AUTORIDADE_QUE_FICA, AUTORIDADE_QUE_VIAJA, autoridadeQueViaja, comRegistroDeAutoridadeTravado, lerRegistroAutoridade, unirAutoridadeRecebida
} from '../autoridade-efeito.mjs'
import { recibosVetados, unirVetos } from '../recibos-evolucao.mjs'
import { BANCOS } from './esquemas.mjs'
import {
  ESPERA_OCUPADO_MS, ESQUEMA_MAIS_NOVO, QUIESCENCIA_NAO_PROVADA, agoraIso, carregarSqlite, comBancoDaCasa, estadoDoBanco, exigirQuiescencia, fotografarBanco, maquinaAtual, migrarBancosDaCasa, pastaDoBanco, sha256, transacao
} from './banco.mjs'
import { escreverEstado, recomporEstado, shaDoEstado } from './loja-estados.mjs'
import { unirMissoesRecebidas } from './loja-operacao.mjs'
import { PARAMETROS_PADRAO, PacoteCofreError, abrirPacote, conferirFrase, selarPacote } from './pacote-cofre.mjs'
import { escreverAtomico, lerSeExistir } from './projecao.mjs'

export const FORMATO_PACOTE = 'omni-casa-pacote'
export const BANCOS_DO_PACOTE = Object.freeze(['nucleo', 'omni', 'actions'])
export const BANCOS_OBRIGATORIOS = Object.freeze(['nucleo', 'omni'])
// Os bancos que este pacote traz, na ordem do BANCOS_DO_PACOTE. O manifesto já passou pelo lerManifesto.
export const bancosDoManifesto = (manifesto) => BANCOS_DO_PACOTE.filter((nome) => manifesto.bancos?.[nome] !== undefined)
export const MANIFESTO = 'manifesto.json'

export class PacoteCasaError extends Error {
  constructor(codigo, mensagem, detalhes = {}) {
    super(mensagem)
    this.name = 'PacoteCasaError'
    this.code = codigo
    Object.assign(this, detalhes)
  }
}

const ident = (nome) => `"${String(nome).replaceAll('"', '""')}"`

// sha256 do cabeçalho de colunas e de uma linha por registro, na ordem da chave primária (ou de
// todas as colunas). O quote() escapa aspas e escreve blob em hexadecimal: sem ambiguidade.
export function retratoDaTabela(db, tabela) {
  const colunas = db.prepare(`PRAGMA table_info(${ident(tabela)})`).all()
  const chave = colunas.filter((coluna) => coluna.pk > 0).sort((a, b) => a.pk - b.pk)
  const ordem = (chave.length > 0 ? chave : colunas).map((coluna) => ident(coluna.name)).join(', ')
  const linha = colunas.map((coluna) => `quote(${ident(coluna.name)})`).join(` || ',' || `)
  const hash = createHash('sha256').update(`${colunas.map((coluna) => coluna.name).join(',')}\n`)
  const linhas = db.prepare(`SELECT ${linha} AS l FROM ${ident(tabela)} ORDER BY ${ordem}`).all()
  for (const { l } of linhas) hash.update(`${l}\n`)
  return { linhas: linhas.length, sha256: hash.digest('hex') }
}

// O retrato inteiro sai de uma leitura só, para o hook que escreve ao lado não partir a foto.
export function retratoDoBanco(db) {
  db.exec('BEGIN')
  try {
    const nomes = db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`)
      .all().map((linha) => linha.name)
    const tabelas = Object.fromEntries(nomes.map((nome) => [nome, retratoDaTabela(db, nome)]))
    const migracao = nomes.includes('_migracoes') ? db.prepare('SELECT MAX(versao) AS v FROM _migracoes').get().v ?? 0 : 0
    return { migracao, tabelas }
  } finally {
    db.exec('COMMIT')
  }
}

export function compararRetratos(esperado, real) {
  const nomes = [...new Set([...Object.keys(esperado.tabelas), ...Object.keys(real.tabelas)])].sort()
  return nomes.flatMap((tabela) => {
    const e = esperado.tabelas[tabela] ?? null
    const r = real.tabelas[tabela] ?? null
    return e && r && e.linhas === r.linhas && e.sha256 === r.sha256 ? [] : [{ tabela, esperado: e, real: r }]
  })
}

// Arquivo de pacote ou cópia recém-chegada: sem migração, só leitura.
function retratoDoArquivo(arquivo, env) {
  const { DatabaseSync } = carregarSqlite(env)
  const db = new DatabaseSync(arquivo)
  try {
    db.exec(`PRAGMA busy_timeout = ${ESPERA_OCUPADO_MS}`)
    return retratoDoBanco(db)
  } finally {
    db.close()
  }
}

export function resumirRetrato(retrato) {
  const tabelas = Object.values(retrato.tabelas)
  return { migracao: retrato.migracao, tabelas: tabelas.length, linhas: tabelas.reduce((soma, t) => soma + t.linhas, 0) }
}

// VACUUM INTO tira uma cópia consistente com a casa viva aberta (os hooks seguem escrevendo).
// A cópia já sai em rollback journal (cabeçalho 1/1), um arquivo só: o teste confere.
export function exportarCasa(casa, saida, { env = process.env, omni = null, agora = agoraIso(), maquina = maquinaAtual() } = {}) {
  const destino = resolve(saida)
  const pastaNova = !existsSync(destino)
  if (!pastaNova && readdirSync(destino).length > 0) {
    throw new PacoteCasaError('saida-existe', 'A pasta de saída já tem arquivos; o pacote não sobrescreve.')
  }
  mkdirSync(destino, { recursive: true })
  const gravados = []
  try {
    const bancos = {}
    for (const nome of BANCOS_DO_PACOTE) {
      const arquivo = join(destino, BANCOS[nome].arquivo)
      gravados.push(arquivo)
      comBancoDaCasa(casa, nome, (db) => { db.prepare('VACUUM INTO ?').run(arquivo) }, env)
      bancos[nome] = { arquivo: BANCOS[nome].arquivo, ...retratoDoArquivo(arquivo, env), sha256: sha256(readFileSync(arquivo)) }
    }
    const manifesto = { formato: FORMATO_PACOTE, versao: 1, criado_em: agora, maquina, omni, bancos }
    const caminhoManifesto = join(destino, MANIFESTO)
    gravados.push(caminhoManifesto)
    writeFileSync(caminhoManifesto, `${JSON.stringify(manifesto, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    return { saida: destino, bancos: Object.fromEntries(BANCOS_DO_PACOTE.map((nome) => [nome, resumirRetrato(bancos[nome])])) }
  } catch (erro) {
    for (const arquivo of gravados) rmSync(arquivo, { force: true })
    if (pastaNova) rmSync(destino, { recursive: true, force: true })
    throw erro
  }
}
const HEX64 = /^[a-f0-9]{64}$/

function lerManifestoDoPacote(pasta) {
  let manifesto
  try { manifesto = JSON.parse(readFileSync(join(pasta, MANIFESTO), 'utf8')) }
  catch { throw new PacoteCasaError('pacote-invalido', 'Não achei um manifesto legível no pacote.') }
  const bancoValido = (nome) => {
    const banco = manifesto.bancos?.[nome]
    return banco?.arquivo === BANCOS[nome].arquivo && HEX64.test(banco.sha256 ?? '') &&
      Number.isInteger(banco.migracao) && banco.tabelas !== null && typeof banco.tabelas === 'object'
  }
  // Obrigatório tem que estar e estar bem descrito; opcional, se vier, também.
  const valido = manifesto?.formato === FORMATO_PACOTE && manifesto.versao === 1 &&
    manifesto.bancos !== null && typeof manifesto.bancos === 'object' &&
    BANCOS_OBRIGATORIOS.every(bancoValido) &&
    BANCOS_DO_PACOTE.every((nome) => manifesto.bancos[nome] === undefined || bancoValido(nome))
  if (!valido) throw new PacoteCasaError('pacote-invalido', 'O manifesto não descreve um pacote da casa do Omni.')
  return manifesto
}

// Confere o pacote contra o próprio manifesto: arquivo presente, sha256 do arquivo e retrato por tabela.
export function conferirPacote(pasta, { env = process.env } = {}) {
  const origem = resolve(pasta)
  const manifesto = lerManifestoDoPacote(origem)
  const divergencias = []
  for (const nome of bancosDoManifesto(manifesto)) {
    const esperado = manifesto.bancos[nome]
    const arquivo = join(origem, esperado.arquivo)
    if (!existsSync(arquivo)) { divergencias.push({ banco: nome, arquivo: 'ausente' }); continue }
    if (sha256(readFileSync(arquivo)) !== esperado.sha256) { divergencias.push({ banco: nome, arquivo: 'sha256' }); continue }
    for (const d of compararRetratos(esperado, retratoDoArquivo(arquivo, env))) divergencias.push({ banco: nome, ...d })
  }
  if (divergencias.length > 0) {
    throw new PacoteCasaError('pacote-corrompido', 'O pacote não confere com o próprio manifesto.', { divergencias })
  }
  return manifesto
}
const SOBRAS = ['', '-wal', '-shm', '-journal']
const OCUPADO = new Set(['EBUSY', 'EPERM', 'EACCES'])

// Importa o pacote em claro, conferido: é o retrato local da casa, e só volta na máquina que o gerou
// (EN4.5: entre máquinas o pacote vai cifrado, importarPacoteCifrado). A máquina vem do manifesto.
export function importarCasa(casa, pasta, { substituir = false, env = process.env, agora = agoraIso(), maquina = maquinaAtual(), aoPasso = null } = {}) {
  const origem = resolve(pasta)
  const manifesto = conferirPacote(origem, { env })
  if (manifesto.maquina !== maquina) throw pacoteSemCifra()
  return importarPastaDaCasa(casa, origem, manifesto, { substituir, env, agora, maquina, aoPasso })
}

const pacoteSemCifra = () => new PacoteCasaError('pacote-sem-cifra',
  'Pacote em claro só volta na máquina que o gerou; entre máquinas o pacote da casa vai cifrado com a frase-mestra.')

const RECIBOS = 'learning/evolution-receipts.json'
const ORDEM_DO_VETO = Object.freeze(['active', 'vetoed', 'reverted'])
const arquivoDoEstado = (casa, rel) => join(resolve(casa), ...rel.split('/'))

// Os vetos que a casa tem: do omni.db em `arquivo` e do arquivo dos recibos. O banco é lido numa foto
// consistente (EN4.6: VACUUM INTO por conexão só de leitura, o banco e o -wal num arquivo só, sem ler um
// depois do outro; a leitura não aplica nem apaga o -wal que vai para o backup). Banco que não se lê
// recusa a importação: ela não substitui o que não sabe preservar. Arquivo quebrado não conta (o banco é a
// fonte; a ponte já socorre arquivo quebrado). A importação lê duas vezes: antes de mexer (para recusar
// cedo) e depois de o banco antigo sair do lugar, no backup (para pegar o veto gravado no meio).
function vetosDaCasa(casa, pastaBanco, env, arquivo = join(pastaBanco, BANCOS.omni.arquivo)) {
  const vetos = []
  if (existsSync(arquivo)) {
    const copia = join(pastaBanco, `.lendo-vetos-${randomUUID()}`)
    try {
      mkdirSync(copia)
      const foto = fotografarBanco(arquivo, join(copia, BANCOS.omni.arquivo), env)
      const { DatabaseSync } = carregarSqlite(env)
      const db = new DatabaseSync(foto, { readOnly: true })
      try {
        const temEstados = db.prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'estados'`).get()
        if (temEstados && shaDoEstado(db, RECIBOS) !== null) vetos.push(...recibosVetados(JSON.parse(recomporEstado(db, RECIBOS))))
      } finally {
        db.close()
      }
    } catch {
      throw new PacoteCasaError('casa-ilegivel', 'Não consegui ler os vetos do banco atual da casa; a importação não substitui o que não sabe preservar.')
    } finally {
      rmSync(copia, { recursive: true, force: true })
    }
  }
  const texto = lerSeExistir(arquivoDoEstado(casa, RECIBOS))
  if (texto !== null) {
    try { vetos.push(...recibosVetados(JSON.parse(texto))) } catch { /* quebrado: o banco é a fonte */ }
  }
  return vetos
}

// Depois da cópia conferida: une os vetos da casa aos do pacote (só crescem), confere que nenhum dos dois
// lados perdeu veto e projeta no disco cada estado que viaja, para o arquivo antigo da casa não voltar por
// cima do banco importado na próxima carga. O arquivo que muda tem a versão anterior guardada ao lado
// (.antes-de-importar.<data>) e entra em `mexidos`, para a devolução repor. Sem veto a unir o banco não
// muda: o retrato segue igual ao do pacote.
function unirVetosEProjetar(casa, vetos, { env, agora, maquina, mexidos }) {
  const carimbo = agora.replace(/[^0-9]/g, '')
  return comBancoDaCasa(casa, 'omni', (db) => transacao(db, () => {
    const lerRecibosDoBanco = () => (shaDoEstado(db, RECIBOS) === null ? null : JSON.parse(recomporEstado(db, RECIBOS)))
    const doPacote = lerRecibosDoBanco()
    const vetosDoPacote = recibosVetados(doPacote)
    let unido
    try { unido = unirVetos(doPacote, vetos, { at: agora }) } catch (erro) {
      throw new PacoteCasaError('pacote-perderia-dado', `Os vetos não se unem sem perda (${erro.message}); a importação devolveu e o banco anterior voltou.`)
    }
    if (unido.mudou) escreverEstado(db, RECIBOS, unido.store, `${JSON.stringify(unido.store, null, 2)}\n`, { maquina, agora })
    const final = lerRecibosDoBanco()
    const perdidos = [...vetos, ...vetosDoPacote].filter((veto) => !(final?.receipts ?? [])
      .some((item) => item.id === veto.id && ORDEM_DO_VETO.indexOf(item.status) >= ORDEM_DO_VETO.indexOf(veto.status)))
    if (perdidos.length > 0) {
      throw new PacoteCasaError('pacote-perderia-dado', `${perdidos.length} veto(s) não chegariam ao banco importado; a importação devolveu e o banco anterior voltou.`)
    }
    for (const rel of O_QUE_VIAJA.estados) {
      if (shaDoEstado(db, rel) === null) continue
      const texto = recomporEstado(db, rel)
      const arquivo = arquivoDoEstado(casa, rel)
      const anterior = lerSeExistir(arquivo)
      if (anterior === texto) continue
      const guarda = anterior === null ? null : `${arquivo}.antes-de-importar.${carimbo}`
      if (guarda) writeFileSync(guarda, anterior, { flag: 'wx' })
      mexidos.push({ arquivo, anterior, guarda })
      escreverAtomico(arquivo, texto)
    }
    return { vetosDaCasa: vetos.length, vetosDoPacote: vetosDoPacote.length, recibosMudaram: unido.mudou, estadosProjetados: mexidos.length }
  }), env)
}

// O miolo da importação (pacote já conferido). Casa com banco só com substituir: o atual vai inteiro (com
// -wal e -shm) para antes-de-importar-<data>, e qualquer falha devolve tudo ao lugar, inclusive os
// arquivos de estado projetados. Migra só depois da cópia conferir. `aoFechar` (síncrono) roda por
// último, ainda dentro da devolução: se lançar, o banco anterior volta.
// `aoPasso` (síncrono) é ponto de observação: 'vetos-lidos' logo depois da primeira leitura dos vetos e
// 'banco-guardado' logo depois de o banco antigo sair do lugar (EN4.6; o teste grava ali o veto do meio).
function importarPastaDaCasa(casa, origem, manifesto, { substituir, env, agora, maquina, aoFechar = null, aoPasso = null }) {
  const doPacote = bancosDoManifesto(manifesto)
  for (const nome of doPacote) {
    const conhecida = Math.max(0, ...BANCOS[nome].migracoes.map((m) => m.versao))
    if (manifesto.bancos[nome].migracao > conhecida) {
      throw new PacoteCasaError('pacote-mais-novo', `O pacote traz o ${nome}.db na migração ${manifesto.bancos[nome].migracao} e este Omni conhece até a ${conhecida}; atualize o Omni antes de importar.`)
    }
  }
  const pastaBanco = pastaDoBanco(casa, env)
  const existentesAgora = () => doPacote
    .flatMap((nome) => SOBRAS.map((sufixo) => join(pastaBanco, `${BANCOS[nome].arquivo}${sufixo}`)))
    .filter((arquivo) => existsSync(arquivo))
  if (existentesAgora().length > 0 && !substituir) {
    throw new PacoteCasaError('casa-existente', 'Esta casa já tem banco; com --substituir o atual vai para um backup datado antes da cópia.')
  }
  // P1 · Volta depois de migrar: banco da casa numa migração que este Omni não conhece foi migrado (e pode ter
  // sido gravado) por uma versão mais nova. Substituí-lo pelo pacote tiraria do banco vivo, calado, o que
  // ela gravou depois da migração. Recusa antes de ler os vetos e de mover qualquer coisa: nada muda.
  const maisNovos = doPacote.filter((nome) =>
    estadoDoBanco(join(pastaBanco, BANCOS[nome].arquivo), BANCOS[nome].migracoes, env).estado === ESQUEMA_MAIS_NOVO)
  if (maisNovos.length > 0) {
    const lista = maisNovos.map((nome) => BANCOS[nome].arquivo).join(', ')
    throw new PacoteCasaError('casa-mais-nova', `Banco desta casa numa migração que este Omni não conhece (${lista}): uma versão mais nova migrou e pode ter gravado depois disso. Importar por cima descartaria esse gravado; nada mudou. Use a versão mais nova, que lê e grava este banco.`)
  }
  const vetosAntes = vetosDaCasa(casa, pastaBanco, env)
  if (aoPasso) aoPasso('vetos-lidos')
  const existentes = existentesAgora()
  mkdirSync(pastaBanco, { recursive: true })
  const backup = existentes.length > 0 ? join(pastaBanco, `antes-de-importar-${agora.replace(/[:.]/g, '-')}`) : null
  const movidos = []
  const copiados = []
  const mexidos = []
  const dobrados = new Set()
  // EN4.6 · Devolução honesta: cada passo é tentado mesmo que um anterior falhe, e o backup só some se
  // tudo voltou. Sobrou algo fora do lugar: devolucao-incompleta, com o backup inteiro e a lista do que
  // não voltou (nunca o erro de um rename no lugar do motivo real).
  const devolver = (causa) => {
    const naoVoltou = []
    const tentar = (rotulo, trabalho) => {
      try { trabalho() } catch (erro) { naoVoltou.push(`${rotulo}: ${erro?.code ?? erro?.message ?? erro}`) }
    }
    for (const { arquivo, anterior, guarda } of mexidos.reverse()) {
      tentar(basename(arquivo), () => {
        if (anterior === null) rmSync(arquivo, { force: true })
        else escreverAtomico(arquivo, anterior)
        if (guarda) rmSync(guarda, { force: true })
      })
    }
    for (const arquivo of copiados) tentar(basename(arquivo), () => rmSync(arquivo, { force: true }))
    for (const [de, para] of movidos.reverse()) {
      // Banco que saiu do WAL na prova de quiescência já assentou o -wal no arquivo principal: o -wal e o
      // -shm dele podem não existir mais, e isso não é perda.
      if (!existsSync(para) && dobrados.has(para.replace(/-(wal|shm)$/, ''))) continue
      tentar(basename(de), () => renameSync(para, de))
    }
    if (naoVoltou.length === 0) {
      if (backup) rmSync(backup, { recursive: true, force: true })
      return
    }
    throw new PacoteCasaError('devolucao-incompleta',
      `A importação falhou (${causa?.code ?? causa?.message ?? causa}) e a devolução não repôs tudo; o banco anterior está inteiro em ${backup}.`,
      { backup, naoVoltou, causa: causa?.code ?? null })
  }
  if (backup) {
    mkdirSync(backup)
    try {
      for (const de of existentes) {
        const para = join(backup, basename(de))
        renameSync(de, para)
        movidos.push([de, para])
      }
    } catch (erro) {
      devolver(erro)
      if (OCUPADO.has(erro.code)) {
        throw new PacoteCasaError('casa-ocupada', 'Um processo está com o banco da casa aberto; feche o Omni (servir, ilha e sessões) e tente de novo.')
      }
      throw erro
    }
  }
  try {
    // EN4.6 · O banco antigo já saiu do lugar: ninguém mais grava nele pelo caminho da casa. Relido aqui, no
    // backup, ele traz o veto gravado entre a primeira leitura e a troca; a união leva os dois.
    let vetos = vetosAntes
    if (aoPasso) aoPasso('banco-guardado')
    // EN4.6 · O rename não é trava: no Linux quem já tinha o banco aberto segue gravando no arquivo
    // movido. Antes de reler e de substituir, a importação prova que nenhuma conexão segura o banco antigo
    // (sair do WAL só passa sem outra conexão aberta, nem ociosa); sem prova, recusa e devolve tudo.
    // Sair do WAL assenta o -wal no arquivo principal: o conteúdo fica, os bytes mudam. O -wal cru vai antes
    // para <banco>-wal.original, para nem quadro órfão de processo morto (que o SQLite não aplicaria) sumir.
    for (const [, para] of movidos) {
      if (!para.endsWith('.db')) continue
      if (existsSync(`${para}-wal`)) copyFileSync(`${para}-wal`, `${para}-wal.original`, constants.COPYFILE_EXCL)
      try {
        exigirQuiescencia(para, env)
        dobrados.add(para)
      } catch (erro) {
        // Fora de WAL a chamada não prova nada (a troca vinga com conexão aberta): sem outra prova, não é
        // uso aprovado, e a importação devolve tudo em vez de presumir que ninguém segura o banco.
        if (erro?.code === QUIESCENCIA_NAO_PROVADA) {
          throw new PacoteCasaError('quiescencia-nao-provada',
            `O ${basename(para)} antigo não está em WAL, e só em WAL a importação prova que nenhuma conexão o segura; sem essa prova ela não substitui e o banco anterior voltou ao lugar.`)
        }
        if (erro?.code !== 'OMNI_BANCO_COM_CONEXAO') throw erro
        throw new PacoteCasaError('casa-ocupada',
          `Uma conexão ainda segura o ${basename(para)} antigo depois da troca; a importação não substitui o que pode estar sendo gravado. Feche o Omni (servir, ilha e sessões) e tente de novo.`)
      }
    }
    // P1 · A conferência casa-mais-nova de novo, agora no banco antigo já fora do lugar e com a quiescência
    // provada: nenhuma conexão o segura e nenhum caminho da casa grava nele, então o que se lê aqui é o que
    // seria substituído, sem janela até o efeito. Uma versão mais nova que migrou (e gravou) entre a primeira
    // conferência e a troca é vista aqui: recusa, e a devolução põe tudo de volta.
    const maisNovosNaTroca = movidos.map(([, para]) => para).filter((para) => para.endsWith('.db')).flatMap((para) => {
      const nome = doPacote.find((n) => BANCOS[n].arquivo === basename(para))
      return nome && estadoDoBanco(para, BANCOS[nome].migracoes, env).estado === ESQUEMA_MAIS_NOVO ? [basename(para)] : []
    })
    if (maisNovosNaTroca.length > 0) {
      throw new PacoteCasaError('casa-mais-nova', `Banco desta casa numa migração que este Omni não conhece (${maisNovosNaTroca.join(', ')}), visto na troca: uma versão mais nova migrou e pode ter gravado depois da conferência. Importar por cima descartaria esse gravado; o banco anterior voltou ao lugar. Use a versão mais nova, que lê e grava este banco.`)
    }
    if (backup && existsSync(join(backup, BANCOS.omni.arquivo))) {
      vetos = semRepetir([...vetosAntes, ...vetosDaCasa(casa, pastaBanco, env, join(backup, BANCOS.omni.arquivo))])
    }
    for (const nome of doPacote) {
      const destino = join(pastaBanco, BANCOS[nome].arquivo)
      copiados.push(...SOBRAS.map((sufixo) => `${destino}${sufixo}`), `${destino}.importando`)
      copyFileSync(join(origem, manifesto.bancos[nome].arquivo), `${destino}.importando`, constants.COPYFILE_EXCL)
      renameSync(`${destino}.importando`, destino)
      const divergencias = compararRetratos(manifesto.bancos[nome], retratoDoArquivo(destino, env))
      if (divergencias.length > 0) {
        throw new PacoteCasaError('copia-divergente', 'A cópia na casa não bateu com o pacote; o banco anterior voltou.', { divergencias: divergencias.map((d) => ({ banco: nome, ...d })) })
      }
    }
    // EN4.4: a abertura não migra mais. A importação é operação explícita do dono pelo executor e migra
    // aqui, às claras, o que acabou de copiar; o backup é o próprio pacote, intocado e conferido acima.
    // A união dos vetos (EN4.5) vem depois, porque grava no banco e precisa do esquema atual.
    migrarBancosDaCasa({
      pastaBanco,
      bancos: Object.fromEntries(doPacote.map((nome) => [nome, BANCOS[nome]])),
      env,
      backup: false
    })
    const uniao = unirVetosEProjetar(casa, vetos, { env, agora, maquina, mexidos })
    const bancos = {}
    const migracoes = {}
    for (const nome of doPacote) {
      bancos[nome] = comBancoDaCasa(casa, nome, (db) => resumirRetrato(retratoDoBanco(db)), env)
      migracoes[nome] = { pacote: manifesto.bancos[nome].migracao, casa: bancos[nome].migracao }
    }
    const autoridade = aoFechar ? aoFechar() : null
    return { importado: true, backup, migracoes, bancos, uniao: { ...uniao, ...(autoridade ? { autoridade } : {}) } }
  } catch (erro) {
    devolver(erro)
    throw erro
  }
}

// O mesmo veto lido duas vezes (antes e depois da troca) conta uma vez só.
function semRepetir(vetos) {
  const vistos = new Set()
  return vetos.filter((veto) => {
    const chave = `${veto.id}\u0000${veto.status}`
    if (vistos.has(chave)) return false
    vistos.add(chave)
    return true
  })
}

// EN4.5 · Pacote entre máquinas (r35; mestre §10; NM23, NM56). Um arquivo só, cifrado pela frase-mestra
// do dono com o mesmo selo do pacote do cofre (scrypt + AES-256-GCM, formato autenticado no cabeçalho):
// o DPAPI não serve, ele só abre na máquina que cifrou. A chave nasce da frase a cada uso e não fica
// guardada em lugar nenhum. Dentro: o manifesto e os três bancos (o mesmo retrato conferido de sempre),
// a parte do registro de autoridade que viaja e a lista do que viaja.
//
// Lista exata do que viaja, escrita à mão de propósito: o teste a confere contra o CATALOGO da
// loja-estados, e estado novo no catálogo só passa a viajar (e a ser projetado no disco na chegada)
// depois de entrar aqui. Fica: o cofre (blob DPAPI; tem o próprio pacote) e, do registro de autoridade,
// o que é preso à máquina do efeito (comandos, consumos e recibos).
export const VERSAO_PACOTE_CIFRADO = 2
export const O_QUE_VIAJA = Object.freeze({
  bancos: BANCOS_DO_PACOTE,
  estados: Object.freeze([
    'learning/failures.json',
    'learning/failure-automation.json',
    'learning/self-improvement.json',
    'learning/shortcuts.json',
    'learning/evolution-receipts.json',
    'feedback/personality-feedback.json',
    'feedback/personality-continuity.json',
    'feedback/personality-owner-directions.json'
  ]),
  autoridade: AUTORIDADE_QUE_VIAJA,
  fica: Object.freeze(['cofre', ...AUTORIDADE_QUE_FICA.map((nome) => `autoridade.${nome}`)])
})

const pacoteInvalido = (mensagem = 'O arquivo não é um pacote cifrado da casa do Omni.') => new PacoteCasaError('pacote-invalido', mensagem)

/**
 * Exporta a casa num pacote cifrado (arquivo novo; nunca sobrescreve). A frase-mestra chega de quem chama
 * e só deriva a chave; os bancos passam por uma pasta temporária dentro da pasta do banco da casa (onde
 * eles já moram em claro) e ela some no fim, com ou sem erro.
 */
export async function exportarPacoteCifrado(casa, arquivo, {
  frase, parametros = PARAMETROS_PADRAO, env = process.env, omni = null, agora = agoraIso(), maquina = maquinaAtual()
} = {}) {
  conferirFrase(frase)
  const destino = resolve(arquivo)
  if (existsSync(destino)) throw new PacoteCasaError('saida-existe', 'O arquivo de saída já existe; o pacote não sobrescreve.')
  const registro = await lerRegistroAutoridade(casa)
  const temporaria = join(pastaDoBanco(casa, env), `.exportando-${randomUUID()}`)
  let descritor = null
  let gravado = false
  try {
    const { bancos } = exportarCasa(casa, temporaria, { env, omni, agora, maquina })
    const manifesto = JSON.parse(readFileSync(join(temporaria, MANIFESTO), 'utf8'))
    const arquivos = Object.fromEntries(BANCOS_DO_PACOTE.map((nome) =>
      [BANCOS[nome].arquivo, readFileSync(join(temporaria, BANCOS[nome].arquivo)).toString('base64')]))
    const autoridade = autoridadeQueViaja(registro)
    const conteudo = { formato: FORMATO_PACOTE, versao: VERSAO_PACOTE_CIFRADO, viaja: O_QUE_VIAJA, manifesto, arquivos, autoridade }
    const texto = selarPacote(conteudo, frase, parametros, { formato: FORMATO_PACOTE })
    try { descritor = openSync(destino, 'wx', 0o600) } catch (erro) {
      if (erro.code === 'EEXIST') throw new PacoteCasaError('saida-existe', 'O arquivo de saída já existe; o pacote não sobrescreve.')
      throw erro
    }
    writeSync(descritor, texto)
    gravado = true
    return { saida: destino, bancos, autoridade: { concessoes: autoridade.concessoes.length, revogacoes: autoridade.revogacoes.length } }
  } finally {
    if (descritor !== null) closeSync(descritor)
    if (descritor !== null && !gravado) rmSync(destino, { force: true })
    rmSync(temporaria, { recursive: true, force: true })
  }
}

// Abre o pacote cifrado e confere a forma do conteúdo. Pasta com manifesto, ou o conteúdo do pacote escrito
// em claro num arquivo, é pacote sem cifra: recusado. Cifrado de outro formato (o do cofre) não abre.
function abrirPacoteDaCasa(caminho, frase) {
  let info
  try { info = statSync(caminho) } catch { throw pacoteInvalido('Não achei o pacote.') }
  if (info.isDirectory()) {
    if (existsSync(join(caminho, MANIFESTO))) throw pacoteSemCifra()
    throw pacoteInvalido()
  }
  const texto = readFileSync(caminho, 'utf8')
  let externo
  try { externo = JSON.parse(texto) } catch { throw pacoteInvalido() }
  if (typeof externo?.cabecalho !== 'string') {
    if (externo?.formato === FORMATO_PACOTE || externo?.manifesto !== undefined || externo?.bancos !== undefined) throw pacoteSemCifra()
    throw pacoteInvalido()
  }
  let conteudo
  try {
    conteudo = abrirPacote(texto, frase, { formato: FORMATO_PACOTE })
  } catch (erro) {
    if (!(erro instanceof PacoteCofreError)) throw erro
    if (erro.code === 'formato') throw pacoteInvalido()
    throw new PacoteCasaError(erro.code, erro.message)
  }
  const manifesto = conteudo?.manifesto
  const forma = conteudo?.formato === FORMATO_PACOTE && conteudo.versao === VERSAO_PACOTE_CIFRADO &&
    manifesto !== null && typeof manifesto === 'object' && manifesto.bancos !== null && typeof manifesto.bancos === 'object' &&
    conteudo.arquivos !== null && typeof conteudo.arquivos === 'object' &&
    bancosDoManifesto(manifesto).every((nome) => typeof conteudo.arquivos[BANCOS[nome].arquivo] === 'string') &&
    conteudo.autoridade !== null && typeof conteudo.autoridade === 'object'
  if (!forma) throw pacoteInvalido('O conteúdo do pacote cifrado não tem a forma do pacote da casa.')
  return conteudo
}

/**
 * Importa o pacote cifrado de outra máquina. Os bancos passam pela mesma conferência e pela mesma
 * devolução do pacote local; os vetos da casa e os do pacote se unem (só crescem); a autoridade que
 * chegou se une ao registro da casa dentro do lock dele, como último passo: se a união perderia
 * revogação ou concessão, a importação devolve e o banco anterior volta. Pacote sem cifra é recusado.
 */
export async function importarPacoteCifrado(casa, arquivo, {
  frase, substituir = false, env = process.env, agora = agoraIso(), maquina = maquinaAtual(), aoPasso = null
} = {}) {
  const conteudo = abrirPacoteDaCasa(resolve(arquivo), frase)
  const temporaria = join(pastaDoBanco(casa, env), `.importando-pacote-${randomUUID()}`)
  try {
    mkdirSync(temporaria, { recursive: true })
    for (const nome of bancosDoManifesto(conteudo.manifesto)) {
      const nomeDoArquivo = BANCOS[nome].arquivo
      writeFileSync(join(temporaria, nomeDoArquivo), Buffer.from(conteudo.arquivos[nomeDoArquivo], 'base64'), { flag: 'wx' })
    }
    writeFileSync(join(temporaria, MANIFESTO), JSON.stringify(conteudo.manifesto), { flag: 'wx' })
    const manifesto = conferirPacote(temporaria, { env })
    return await comRegistroDeAutoridadeTravado(casa, (atual, gravar) => importarPastaDaCasa(casa, temporaria, manifesto, {
      substituir, env, agora, maquina, aoPasso,
      aoFechar: () => {
        let unido
        try {
          unido = unirAutoridadeRecebida(atual, conteudo.autoridade)
        } catch (erro) {
          if (erro?.code === 'OMNI_AUTORIDADE_UNIAO_PERDERIA') {
            throw new PacoteCasaError('pacote-perderia-dado', 'A autoridade do pacote não se une ao registro desta casa sem perder revogação ou concessão; a importação devolveu e o banco anterior voltou.')
          }
          if (erro?.code === 'OMNI_AUTORIDADE_RECEBIDA_FORA_DO_CONTRATO') throw pacoteInvalido('A autoridade do pacote está fora do contrato; a importação devolveu e o banco anterior voltou.')
          throw erro
        }
        gravar(unido)
        const ficou = autoridadeQueViaja(unido)
        return { concessoes: ficou.concessoes.length, revogacoes: ficou.revogacoes.length }
      }
    }))
  } catch (erro) {
    if (typeof erro?.code === 'string' && erro.code.startsWith('OMNI_AUTORIDADE_')) {
      throw new PacoteCasaError('registro-ilegivel', 'O registro de autoridade desta casa não se lê; a importação não une o que não lê e nada mudou.')
    }
    if (erro?.name === 'LocalJsonLockTimeoutError') {
      throw new PacoteCasaError('casa-ocupada', 'O registro de autoridade está sendo gravado por outro processo; feche o Omni e tente de novo.')
    }
    throw erro
  } finally {
    rmSync(temporaria, { recursive: true, force: true })
  }
}

// As linhas cruas das missões e dos eventos do omni.db de um pacote já conferido (só leitura). Pacote de antes
// das missões no SQLite (sem a tabela) não traz nenhuma.
function missoesDoArquivo(arquivo, env) {
  const { DatabaseSync } = carregarSqlite(env)
  const db = new DatabaseSync(arquivo, { readOnly: true })
  try {
    db.exec(`PRAGMA busy_timeout = ${ESPERA_OCUPADO_MS}`)
    const tem = (tabela) => Boolean(db.prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?`).get(tabela))
    return {
      missoes: tem('missoes') ? db.prepare('SELECT * FROM missoes ORDER BY id').all().map((linha) => ({ ...linha })) : [],
      eventos: tem('missao_eventos') ? db.prepare('SELECT * FROM missao_eventos ORDER BY id').all().map((linha) => ({ ...linha })) : []
    }
  } finally {
    db.close()
  }
}

/**
 * EN5.5d (K20; AC27, AC32) · Duas casas. Recebe de outra máquina, pelo MESMO pacote cifrado da EN4.5, só o
 * estado das missões e a autoridade que viaja, SEM substituir o banco desta casa (a casa que trabalhou offline
 * não perde o que fez). O pacote é aberto e conferido como na importação (cifra, manifesto, sha256 e retrato
 * por tabela); a autoridade se une primeiro, no lock do registro (revogação e restrição só crescem: a revogação
 * dada na outra casa vale aqui a partir desta chegada); depois as missões se unem pela história
 * (unirMissoesRecebidas), numa transação, com o recibo em _importacoes. Devolve o recibo: sha256 do arquivo e do
 * omni.db do pacote, a máquina de origem, contagens por resultado, o resultado de cada missão e a autoridade.
 */
export async function receberMissoesDoPacoteCifrado(casa, arquivo, { frase, env = process.env, agora = agoraIso(), maquina = maquinaAtual() } = {}) {
  const caminho = resolve(arquivo)
  const conteudo = abrirPacoteDaCasa(caminho, frase)
  const temporaria = join(pastaDoBanco(casa, env), `.recebendo-missoes-${randomUUID()}`)
  try {
    mkdirSync(temporaria, { recursive: true })
    for (const nome of bancosDoManifesto(conteudo.manifesto)) {
      const nomeDoArquivo = BANCOS[nome].arquivo
      writeFileSync(join(temporaria, nomeDoArquivo), Buffer.from(conteudo.arquivos[nomeDoArquivo], 'base64'), { flag: 'wx' })
    }
    writeFileSync(join(temporaria, MANIFESTO), JSON.stringify(conteudo.manifesto), { flag: 'wx' })
    const manifesto = conferirPacote(temporaria, { env })
    const { missoes, eventos } = missoesDoArquivo(join(temporaria, BANCOS.omni.arquivo), env)
    const pacote = { sha256: sha256(readFileSync(caminho)), omniSha256: manifesto.bancos.omni.sha256, maquina: manifesto.maquina ?? null }
    return await comRegistroDeAutoridadeTravado(casa, (atual, gravar) => {
      let unido
      try {
        unido = unirAutoridadeRecebida(atual, conteudo.autoridade)
      } catch (erro) {
        if (erro?.code === 'OMNI_AUTORIDADE_UNIAO_PERDERIA') throw new PacoteCasaError('pacote-perderia-dado', 'A autoridade do pacote não se une ao registro desta casa sem perder revogação ou concessão; nada mudou.')
        if (erro?.code === 'OMNI_AUTORIDADE_RECEBIDA_FORA_DO_CONTRATO') throw pacoteInvalido('A autoridade do pacote está fora do contrato; nada mudou.')
        throw erro
      }
      gravar(unido)
      const uniao = comBancoDaCasa(casa, 'omni', (db) => unirMissoesRecebidas(db, {
        missoes, eventos, origem: { maquina: pacote.maquina, sha256: pacote.sha256 }, recibo: { fonte: basename(caminho), fonteSha256: pacote.sha256 }, maquina, agora
      }), env)
      const ficou = autoridadeQueViaja(unido)
      return { recebido: true, pacote, ...uniao, autoridade: { concessoes: ficou.concessoes.length, revogacoes: ficou.revogacoes.length } }
    })
  } catch (erro) {
    if (typeof erro?.code === 'string' && erro.code.startsWith('OMNI_AUTORIDADE_')) {
      throw new PacoteCasaError('registro-ilegivel', 'O registro de autoridade desta casa não se lê; a recepção não une o que não lê e nada mudou.')
    }
    throw erro
  } finally {
    rmSync(temporaria, { recursive: true, force: true })
  }
}