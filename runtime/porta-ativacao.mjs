// EN4.2 · Porta de ativação: volta independente e verificada; ativação incerta e degradado (r35; AC25,
// RI.1 P1-2, V17 a V20, V32, 107.3; notas E §3.1). Aplica a regra ativacao-falha-parcial do contrato de
// estados da fundação (contratos/fundacao/estados.json, perfil item-evolucao).
//
// Ativar a versão N+1 (já baixada e conferida em <base>\versoes\<sha>):
//   conferência antes (artefato, alvo, volta testada, concessão) → banco → plugin → ponteiro (por último)
//   → readback por raiz → estado. A volta testada é a versão N guardada: um snapshot consistente de cada
//   banco (VACUUM INTO num arquivo novo, que leva o que já foi commitado, inclusive o que ainda está no
//   WAL, e nada do que está em transação aberta) em versoes\.volta\<N>\banco com o hash de cada arquivo,
//   ensaiado numa cópia (integridade do SQLite) e o readback de antes, tudo em versoes\.volta\<N>\volta.json.
//   A volta guardada anterior só sai depois que a nova entrou no lugar.
// Voltar para N (modo de volta; sozinho quando a ativação fica incerta):
//   conferência antes (artefato N confere com o readback guardado, alvo, volta testada de novo,
//   concessão) → banco restaurado do backup (o de depois fica guardado ao lado: V19, nada posterior se
//   perde) → plugin fixado em N → ponteiro em N (por último) → readback por raiz comparado ao de antes
//   (o banco, ao backup) → estado: preparado se igual; degradado com contenção se a volta falha depois de
//   mexer em algo ou não reproduz o antes, venha ela da ativação incerta ou de aplicado (contrato v3).
//
// A concessão B2 é conferida no preparo e de novo, pelo mesmo avaliador e com os mesmos critérios,
// imediatamente antes de cada mutação (banco, plugin, ponteiro): concessão revogada no meio para antes
// do efeito seguinte, e o estado diz o que já mudou.
//
// O readback do banco só afirma um hash quando o checkpoint do WAL assentou (busy 0 e log igual a
// checkpointed); senão o banco fica como não assentado e nunca compara igual a nada.
//
// O plugin entra por adaptador fixado por versão ({ ler(), fixar({ versao, raiz, sha }) }): a porta pede
// sempre a versão e a raiz exatas, nunca "a mais nova", e confere a identidade inteira (versão, raiz e
// impressão digital da raiz), nunca só a versão. A contenção (versoes\contencao.json) trava toda
// ativação e toda volta até o dono decidir pela fila de decisões (degradado, AO.5).
//
// Casa e base são obrigatórias: esta porta nunca adivinha a casa real.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { withLocalFileLock } from '../dist/adapters/local-json/node-local-json-store.js'
import { consultarAvaliador, maquinaAtual } from './autoridade-efeito.mjs'
import { carregarSqlite, mesmoCaminho, pastaDoBanco } from './casa/banco.mjs'
import { BANCOS } from './casa/esquemas.mjs'
import { CONTRATO_TRANSICAO, decidirTransicao, validarRegistroTransicao } from './fundacao/estados.mjs'
import { verificarIntegridadeRelease } from './integridade-release.mjs'

export const OPERACAO_ATIVAR = 'omni.ativar-versao'
export const OPERACAO_VOLTA = 'omni.voltar-versao'
// Trocar a versão instalada nesta máquina, com volta guardada: classe concedível, nunca publicação.
export const CLASSE_DA_TROCA = 'B2'
export const CONTRATO_ESTADO_ATIVACAO = 'omni-porta-ativacao-v1'
export const CONTRATO_VOLTA = 'omni-porta-ativacao-volta-v1'

const GRAVADO_POR = 'runtime/porta-ativacao.mjs'
const PERFIL = 'item-evolucao'
const SHA_GIT = /^[0-9a-f]{40}$/
const MAXIMO_REGISTROS = 200
const PENDENTES = Object.freeze(['em-execucao', 'ativacao-incerta', 'degradado'])
const COM_VOLTA = Object.freeze(['aplicado', 'ativacao-incerta'])
const ORDEM_DA_CONFERENCIA = Object.freeze(['artefato', 'alvo', 'voltaTestada', 'concessao'])

export const recursoDaVersao = (sha) => `omni-versao:${sha}`
export const caminhoDoEstadoDaAtivacao = (base) => join(base, 'versoes', 'ativacao.json')
export const caminhoDaContencao = (base) => join(base, 'versoes', 'contencao.json')
const caminhoDoAtual = (base) => join(base, 'versoes', 'atual.json')
const raizDaVersao = (base, sha) => join(base, 'versoes', sha)
const pastaDaVolta = (base, sha) => join(base, 'versoes', '.volta', sha)

function exigirAbsoluto(valor, nome) {
  if (typeof valor !== 'string' || !isAbsolute(valor)) throw new Error(`Porta de ativação exige ${nome} absoluta.`)
}

const sha256 = (conteudo) => createHash('sha256').update(conteudo).digest('hex')
const hashDoArquivo = (arquivo) => sha256(readFileSync(arquivo))
const textoCurto = (texto) => String(texto ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)

// ---------------------------------------------------------------------------------------------------
// Regra do contrato (pura): o estado que a porta grava depois dos passos de uma ativação.

function eventoDaAtivacao(passos, geracao) {
  const lista = Array.isArray(passos) ? passos : []
  const efeitos = lista.filter((p) => p?.efeito === true).map((p) => String(p.passo))
  const falha = lista.find((p) => p?.falhou === true)
  if (falha) {
    const motivo = textoCurto(`${falha.passo}: ${falha.erro ?? 'falhou'}`)
    return efeitos.length > 0
      ? { para: 'ativacao-incerta', gatilho: 'falha-parcial', origem: 'omni', geracao, motivo, efeitos }
      : { para: 'preparado', gatilho: 'falha-sem-efeito', origem: 'omni', geracao, motivo, efeitos: [] }
  }
  const readback = lista.find((p) => p?.passo === 'readback')
  if (!readback) return null
  return { para: 'aplicado', gatilho: 'readback', origem: 'omni', geracao, evidencia: readback.evidencia ?? 'readback-por-raiz', efeitos }
}

/**
 * Aplicador da regra ativacao-falha-parcial (contrato de estados, EN4.2). Dos passos de uma ativação em
 * execução: passo que falhou depois de outro com efeito → ativacao-incerta (nunca preparado); falha sem
 * nenhum efeito → preparado; sem falha e com readback → aplicado; sem readback ainda → em-execucao.
 * Decide pelo validador do contrato e lança se a transição não for gravável.
 */
export function decidirEstadoDaAtivacao({ item = 'ativacao', passos = [], geracao = 1 } = {}) {
  const evento = eventoDaAtivacao(passos, geracao)
  if (!evento) return 'em-execucao'
  const veredito = decidirTransicao({ perfil: PERFIL, estado: 'em-execucao', geracao }, evento)
  if (veredito.decisao !== 'aplicar') throw new Error(`Ativação ${item} fora do contrato de estados: ${veredito.motivo}.`)
  return evento.para
}

// ---------------------------------------------------------------------------------------------------
// Leituras: ponteiro, raiz, plugin e banco.

function lerAtual(base) {
  try {
    const lido = JSON.parse(readFileSync(caminhoDoAtual(base), 'utf8').replace(/^\uFEFF/, ''))
    return {
      sha: typeof lido?.sha === 'string' ? lido.sha : null,
      versao: typeof lido?.versao === 'string' ? lido.versao : null,
      anterior: typeof lido?.anterior === 'string' ? lido.anterior : null
    }
  } catch {
    return null
  }
}

async function integridadeDaRaiz(raiz) {
  try {
    const lida = await verificarIntegridadeRelease(raiz)
    return { versao: lida.releaseVersion ?? null, fingerprint: lida.fingerprint ?? null, verificada: lida.status === 'verified' }
  } catch {
    return { versao: null, fingerprint: null, verificada: false }
  }
}

async function lerPlugin(plugin) {
  if (!plugin) return null
  let lido = null
  try {
    lido = await plugin.ler()
  } catch {
    lido = null
  }
  const raiz = typeof lido?.raiz === 'string' ? lido.raiz : null
  const integridade = raiz && isAbsolute(raiz) ? await integridadeDaRaiz(raiz) : { fingerprint: null, verificada: false }
  return { versao: lido?.versao ?? null, raiz, fingerprint: integridade.fingerprint, verificada: integridade.verificada }
}

function arquivosDoBanco(casa, env) {
  const pasta = pastaDoBanco(casa, env)
  return Object.values(BANCOS).map(({ arquivo }) => ({ nome: arquivo, caminho: join(pasta, arquivo) }))
}

// Leva o que estiver no WAL para o arquivo principal e lê o retorno do checkpoint: busy ≠ 0 (escritor
// aberto, leitor preso num snapshot antigo) ou log ≠ checkpointed (páginas que ficaram no WAL) quer
// dizer que NÃO assentou, e aí o arquivo principal sozinho não é o banco inteiro. Banco sem WAL devolve
// log e checkpointed -1: assentado. Nunca lança: banco que não abre também não assentou.
function assentarBanco(caminho) {
  let db = null
  try {
    const { DatabaseSync } = carregarSqlite()
    db = new DatabaseSync(caminho)
    const linha = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() ?? {}
    const [busy, log, checkpointed] = [linha.busy, linha.log, linha.checkpointed].map(Number)
    return { assentado: busy === 0 && log === checkpointed, busy, log, checkpointed }
  } catch (error) {
    return { assentado: false, erro: textoCurto(error?.message ?? error) }
  } finally {
    try {
      db?.close()
    } catch {
      // fechar o que nem abriu direito não muda o veredito
    }
  }
}

// Hash de cada banco só com o checkpoint assentado. Banco que não assentou (ou não abre) fica marcado
// como tal, sem hash: o readback nunca afirma igualdade com ele e a porta grava o estado em vez de lançar.
function hashesDoBanco(casa, env) {
  const hashes = {}
  for (const { nome, caminho } of arquivosDoBanco(casa, env)) {
    if (!existsSync(caminho)) continue
    const assento = assentarBanco(caminho)
    hashes[nome] = assento.assentado ? hashDoArquivo(caminho) : { ...assento }
  }
  return hashes
}

// O banco só é prova quando todo arquivo tem hash (todos assentaram).
const bancoConfirmado = (banco) =>
  Boolean(banco) && typeof banco === 'object' && Object.values(banco).every((hash) => typeof hash === 'string')
const mesmoBanco = (a, b) => bancoConfirmado(a) && bancoConfirmado(b) && isDeepStrictEqual(a, b)

// Identidade inteira do plugin: versão, raiz e impressão digital da raiz. Mesma versão com outra raiz é
// outro plugin (efeito incerto), nunca o mesmo.
function mesmoPlugin(a, b) {
  if (!a || !b) return !a && !b
  return a.versao === b.versao &&
    typeof a.raiz === 'string' && typeof b.raiz === 'string' && mesmoCaminho(a.raiz, b.raiz) &&
    a.fingerprint === b.fingerprint
}

/**
 * Readback por raiz (V20): o ponteiro (atual.json), a raiz que ele aponta (versão e impressão digital
 * recalculada), o plugin (versão, raiz e impressão digital da raiz que ele diz carregar) e o hash de cada
 * banco, ou { assentado: false, busy, log, checkpointed } quando o checkpoint do WAL não assentou.
 */
export async function lerReadbackPorRaiz({ base, casa, plugin = null, env = process.env } = {}) {
  exigirAbsoluto(base, 'base')
  exigirAbsoluto(casa, 'casa')
  const atual = lerAtual(base)
  const raiz = atual?.sha && SHA_GIT.test(atual.sha) ? await integridadeDaRaiz(raizDaVersao(base, atual.sha)) : null
  return {
    ponteiro: atual,
    raiz,
    plugin: await lerPlugin(plugin),
    banco: hashesDoBanco(casa, env)
  }
}

function identidade(readback) {
  return {
    ponteiro: { sha: readback?.ponteiro?.sha ?? null, versao: readback?.ponteiro?.versao ?? null },
    raiz: readback?.raiz ?? null,
    plugin: readback?.plugin ?? null,
    banco: readback?.banco ?? null
  }
}

// O banco depois da volta se compara ao backup que ela restaurou (o snapshot não repete os bytes de
// antes, repete o conteúdo commitado); ponteiro, raiz e plugin se comparam ao readback de antes.
function divergenciasDoReadback(esperado, lido, bancoEsperado = esperado?.banco ?? null) {
  const a = identidade(esperado)
  const b = identidade(lido)
  const divergencias = ['ponteiro', 'raiz'].filter((campo) => !isDeepStrictEqual(a[campo], b[campo]))
  if (!mesmoPlugin(a.plugin, b.plugin) || a.plugin?.verificada !== b.plugin?.verificada) divergencias.push('plugin')
  if (!mesmoBanco(bancoEsperado, b.banco)) divergencias.push('banco')
  return divergencias
}

// ---------------------------------------------------------------------------------------------------
// Estado do item (perfil item-evolucao) e contenção.

function estadoVazio() {
  return { schemaVersion: 1, contract: CONTRATO_ESTADO_ATIVACAO, item: null, registros: [] }
}

async function gravarJson(caminho, valor) {
  await mkdir(dirname(caminho), { recursive: true })
  const temporario = `${caminho}.novo`
  await writeFile(temporario, `${JSON.stringify(valor, null, 2)}\n`, 'utf8')
  await rename(temporario, caminho)
}

async function lerEstado(base) {
  let bruto
  try {
    bruto = await readFile(caminhoDoEstadoDaAtivacao(base), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return estadoVazio()
    throw error
  }
  const lido = JSON.parse(bruto)
  if (lido?.schemaVersion !== 1 || lido.contract !== CONTRATO_ESTADO_ATIVACAO || !Array.isArray(lido.registros)) {
    throw new Error('Estado da porta de ativação fora do contrato: nada é gravado por cima.')
  }
  return lido
}

/** O estado gravado pela porta: o item corrente e os registros de transição (contrato da fundação). */
export async function lerEstadoDaAtivacao(base) {
  exigirAbsoluto(base, 'base')
  return lerEstado(base)
}

function transitar(doc, evento, em) {
  const item = doc.item
  const veredito = decidirTransicao(
    { perfil: PERFIL, estado: item.estado, geracao: item.geracao },
    { ...evento, geracao: item.geracao }
  )
  if (veredito.decisao !== 'aplicar') {
    throw new Error(`Transição ${item.estado} → ${evento.para} recusada pelo contrato: ${veredito.motivo}.`)
  }
  const registro = {
    schemaVersion: 1,
    contract: CONTRATO_TRANSICAO,
    entidade: { perfil: PERFIL, id: item.id, geracao: item.geracao },
    de: item.estado,
    para: evento.para,
    gatilho: evento.gatilho,
    origem: evento.origem,
    gravadoPor: GRAVADO_POR,
    versaoBase: item.versaoBase,
    motivo: evento.motivo ?? null,
    evidencia: evento.evidencia ?? null,
    autorizacao: evento.autorizacao ?? null,
    efeitos: evento.efeitos ?? [],
    chaveIdempotencia: `${item.id}/${item.geracao}/${item.versaoBase}/${evento.gatilho}`,
    em: em.toISOString()
  }
  const validacao = validarRegistroTransicao(registro)
  if (!validacao.ok) throw new Error(`Registro de transição fora do contrato: ${validacao.erros.join('; ')}`)
  doc.registros = [...doc.registros, registro].slice(-MAXIMO_REGISTROS)
  doc.item = { ...item, estado: evento.para, versaoBase: item.versaoBase + 1 }
  return registro
}

async function conter(base, { item, estado, motivo, em }) {
  const contencao = { schemaVersion: 1, item, estado, motivo: textoCurto(motivo), em: em.toISOString(), decide: 'dono' }
  await gravarJson(caminhoDaContencao(base), contencao)
  return contencao
}

// ---------------------------------------------------------------------------------------------------
// Concessão (avaliador único, imediatamente antes do efeito) e volta guardada.

async function conferirConcessao(casa, autoridade, operacao, sha) {
  if (!autoridade?.origem) return { ok: false, motivo: 'sem-origem' }
  const missao = autoridade.missao
  const resposta = await consultarAvaliador(casa, {
    momento: 'antes-do-efeito',
    efeito: { classe: CLASSE_DA_TROCA, operacao, fronteiras: [] },
    alvo: { recurso: recursoDaVersao(sha), ambiente: 'casa', maquina: maquinaAtual() },
    origem: autoridade.origem,
    geracao: missao ? { tipo: 'missao', id: missao.id, geracao: missao.geracao } : null
  })
  return {
    ok: resposta.decisao.resultado === 'permitir',
    motivo: resposta.decisao.motivo,
    consultaId: resposta.consulta.consultaId
  }
}

// A conferência do preparo não prova que a concessão vale no instante do efeito: cada mutação pergunta
// de novo, ao mesmo avaliador, com a mesma operação e o mesmo alvo.
const concessaoNoEfeito = (casa, autoridade, operacao, sha) => () => conferirConcessao(casa, autoridade, operacao, sha)

// Volta testada: cada arquivo guardado tem o hash do manifesto, é autocontido (sem WAL ao lado: o
// arquivo principal sozinho seria parcial) e abre íntegro numa cópia de ensaio.
function ensaiarVolta(pasta, manifesto) {
  if (!manifesto || typeof manifesto !== 'object') return { ok: false, motivo: 'sem-manifesto-do-banco' }
  const ensaio = join(pasta, '.ensaio')
  rmSync(ensaio, { recursive: true, force: true })
  try {
    mkdirSync(ensaio, { recursive: true })
    const { DatabaseSync } = carregarSqlite()
    for (const [nome, hash] of Object.entries(manifesto)) {
      const guardado = join(pasta, 'banco', nome)
      if (!existsSync(guardado)) return { ok: false, motivo: `backup-ausente:${nome}` }
      if (['-wal', '-journal'].some((sufixo) => existsSync(`${guardado}${sufixo}`))) return { ok: false, motivo: `backup-nao-autocontido:${nome}` }
      if (hashDoArquivo(guardado) !== hash) return { ok: false, motivo: `backup-diverge:${nome}` }
      const copia = join(ensaio, nome)
      copyFileSync(guardado, copia)
      const db = new DatabaseSync(copia)
      let resultado
      try {
        resultado = db.prepare('PRAGMA integrity_check').all().map((linha) => Object.values(linha)[0]).join('; ')
      } finally {
        db.close()
      }
      if (resultado !== 'ok') return { ok: false, motivo: `backup-corrompido:${nome}` }
    }
    return { ok: true, arquivos: Object.keys(manifesto).length }
  } catch (error) {
    return { ok: false, motivo: textoCurto(`ensaio-falhou: ${error?.message ?? error}`) }
  } finally {
    rmSync(ensaio, { recursive: true, force: true })
  }
}

// Snapshot consistente do banco vivo num arquivo novo (VACUUM INTO): lê dentro de uma transação de
// leitura, então leva tudo o que já foi commitado (também o que está no WAL sem assentar) e nada da
// transação que um escritor ainda tem aberta. Não depende do checkpoint nem copia o arquivo principal.
function snapshotDoBanco(origem, destino) {
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(origem)
  try {
    db.prepare('VACUUM INTO ?').run(destino)
  } finally {
    db.close()
  }
}

// EN4.6 · Fotos da trava. O aplicador que declara `fotografaNaTrava` (migrarPelaPorta) fotografa cada banco
// que vai migrar dentro da própria trava de escrita, antes do primeiro DDL, em .volta\<sha>\trava. A porta
// registra hash e esquema de cada foto em trava.json. Na volta, o banco cujo esquema atual passou do da
// foto (a migração dele foi confirmada) volta pela foto, que tem tudo o que foi gravado até o DDL; banco
// sem foto, ou que não passou dela (a transação dele desfez, como o segundo banco que falha), não foi
// mudado pela ativação e fica como está. Sem trava.json vale a regra antiga (a volta do preparo).
const CONTRATO_TRAVA = 'omni-volta-trava-v1'
const pastaDaTrava = (base, sha) => join(pastaDaVolta(base, sha), 'trava')
const caminhoDaTrava = (base, sha) => join(pastaDaVolta(base, sha), 'trava.json')

function versaoDoEsquema(arquivo) {
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(arquivo, { readOnly: true })
  try {
    const existe = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migracoes'").get()
    return existe ? Number(db.prepare('SELECT max(versao) AS v FROM _migracoes').get().v ?? 0) : 0
  } finally {
    db.close()
  }
}

async function registrarFotosDaTrava(base, sha) {
  const pasta = pastaDaTrava(base, sha)
  const fotos = {}
  if (existsSync(pasta)) {
    for (const nome of readdirSync(pasta)) {
      if (!/\.db$/.test(nome)) continue
      const arquivo = join(pasta, nome)
      fotos[nome] = { hash: hashDoArquivo(arquivo), esquema: versaoDoEsquema(arquivo) }
    }
  }
  await gravarJson(caminhoDaTrava(base, sha), { schemaVersion: 1, contract: CONTRATO_TRAVA, fotos, em: new Date().toISOString() })
}

function lerFotosDaTrava(base, sha) {
  try {
    const lido = JSON.parse(readFileSync(caminhoDaTrava(base, sha), 'utf8'))
    return lido?.contract === CONTRATO_TRAVA && lido.fotos && typeof lido.fotos === 'object' ? lido : null
  } catch {
    return null
  }
}

// Guarda o banco de agora numa pasta nova e só troca a volta anterior depois do ensaio aprovado; a
// anterior fica de lado até a nova estar no lugar, e volta se a troca falhar.
async function guardarVolta(base, casa, env, registro) {
  const destino = pastaDaVolta(base, registro.sha)
  const novo = join(base, 'versoes', '.volta', `.${registro.sha}.guardando`)
  const deLado = join(base, 'versoes', '.volta', `.${registro.sha}.anterior`)
  rmSync(novo, { recursive: true, force: true })
  mkdirSync(join(novo, 'banco'), { recursive: true })
  const manifesto = {}
  for (const { nome, caminho } of arquivosDoBanco(casa, env)) {
    if (!existsSync(caminho)) continue
    const copia = join(novo, 'banco', nome)
    try {
      snapshotDoBanco(caminho, copia)
    } catch (error) {
      rmSync(novo, { recursive: true, force: true })
      return { ok: false, motivo: textoCurto(`snapshot-falhou:${nome}: ${error?.message ?? error}`) }
    }
    manifesto[nome] = hashDoArquivo(copia)
  }
  const teste = ensaiarVolta(novo, manifesto)
  if (!teste.ok) {
    rmSync(novo, { recursive: true, force: true })
    return { ok: false, motivo: teste.motivo }
  }
  const volta = {
    schemaVersion: 1, contract: CONTRATO_VOLTA, ...registro, banco: manifesto, snapshot: 'vacuum-into', testadaEm: new Date().toISOString()
  }
  await writeFile(join(novo, 'volta.json'), `${JSON.stringify(volta, null, 2)}\n`, 'utf8')
  rmSync(deLado, { recursive: true, force: true })
  const tinhaAnterior = existsSync(destino)
  if (tinhaAnterior) renameSync(destino, deLado)
  try {
    await rename(novo, destino)
  } catch (error) {
    if (tinhaAnterior && !existsSync(destino)) renameSync(deLado, destino)
    rmSync(novo, { recursive: true, force: true })
    return { ok: false, motivo: textoCurto(`troca-da-volta-falhou: ${error?.message ?? error}`) }
  }
  rmSync(deLado, { recursive: true, force: true })
  return { ok: true, arquivos: teste.arquivos, volta }
}

function lerVolta(base, sha) {
  if (!SHA_GIT.test(sha ?? '')) return null
  try {
    const lido = JSON.parse(readFileSync(join(pastaDaVolta(base, sha), 'volta.json'), 'utf8'))
    return lido?.contract === CONTRATO_VOLTA && lido.sha === sha ? lido : null
  } catch {
    return null
  }
}

async function apontar(base, { sha, versao, anterior }) {
  await gravarJson(caminhoDoAtual(base), { sha, versao, anterior, instalada_em: new Date().toISOString() })
}

// Um passo de mutação. `antesDoEfeito` é a concessão perguntada de novo imediatamente antes: negada,
// o passo falha sem efeito e nada dele é executado.
async function passo(nome, efeitoNaFalha, executar, { antesDoEfeito = null } = {}) {
  let autorizacao = null
  if (antesDoEfeito) {
    let concessao
    try {
      concessao = await antesDoEfeito()
    } catch (error) {
      concessao = { ok: false, motivo: textoCurto(error?.message ?? error) }
    }
    if (concessao?.ok !== true) {
      return { passo: nome, efeito: false, falhou: true, erro: `concessao-no-efeito: ${concessao?.motivo ?? 'negada'}` }
    }
    autorizacao = concessao.consultaId ?? null
  }
  try {
    const detalhe = await executar()
    return {
      passo: nome,
      efeito: detalhe?.efeito !== false,
      ...(detalhe?.detalhe ? { detalhe: detalhe.detalhe } : {}),
      ...(autorizacao ? { autorizacao } : {})
    }
  } catch (error) {
    let efeito = true
    try {
      efeito = await efeitoNaFalha()
    } catch {
      efeito = true
    }
    return { passo: nome, efeito, falhou: true, erro: textoCurto(error?.message ?? error) }
  }
}

function recusa(motivo, extra = {}) {
  return { recusado: true, motivo, ...extra }
}

function primeiraFalha(conferencia) {
  return ORDEM_DA_CONFERENCIA.find((chave) => conferencia[chave]?.ok !== true) ?? null
}

function naOrdem(conferencia) {
  return Object.fromEntries(ORDEM_DA_CONFERENCIA.map((chave) => [chave, conferencia[chave] ?? { ok: false, motivo: 'nao-conferido' }]))
}

function comTrava(base, trabalho) {
  mkdirSync(join(base, 'versoes'), { recursive: true })
  return withLocalFileLock(join(base, 'versoes', '.ativacao.lock'), trabalho)
}

// ---------------------------------------------------------------------------------------------------
// Volta (com a trava na mão).

// O que a volta faria no banco, sem fazer: os bancos presentes, os que ela restaura (e de onde) e os que ela
// moveria para depois-da-ativacao-*. Foto da trava que diverge do registro lança, sem mover nada.
function planoDaVolta({ base, casa, env, volta, fotos }) {
  const presentes = arquivosDoBanco(casa, env).filter(({ caminho }) => existsSync(caminho))
  if (!fotos) {
    const aRestaurar = Object.entries(volta.banco).map(([nome, hash]) => ({ nome, origem: join(pastaDaVolta(base, volta.sha), 'banco', nome), hash, doPreparo: true }))
    return { presentes, aRestaurar, mover: presentes }
  }
  const aRestaurar = []
  for (const { nome, caminho } of presentes) {
    const foto = fotos.fotos[nome]
    const arquivoDaFoto = join(pastaDaTrava(base, volta.sha), nome)
    if (!foto || !existsSync(arquivoDaFoto)) {
      // Sem foto mas com o esquema acima do da volta do preparo: migrou sem foto. Nunca fica na versão
      // nova calado; volta pela volta do preparo, como antes.
      const doPreparo = join(pastaDaVolta(base, volta.sha), 'banco', nome)
      if (nome in volta.banco && existsSync(doPreparo) && versaoDoEsquema(caminho) > versaoDoEsquema(doPreparo)) {
        aRestaurar.push({ nome, origem: doPreparo, hash: volta.banco[nome], doPreparo: true })
      }
      continue
    }
    if (hashDoArquivo(arquivoDaFoto) !== foto.hash) throw new Error(`a foto da trava de ${nome} diverge do registro: nada foi movido`)
    if (versaoDoEsquema(caminho) > foto.esquema) aRestaurar.push({ nome, origem: arquivoDaFoto, hash: foto.hash })
  }
  return { presentes, aRestaurar, mover: presentes.filter(({ nome }) => aRestaurar.some((r) => r.nome === nome)) }
}

// P1 · Os bancos a mover cujo hash assentado agora não é o assentado em aplicado. Sem hash em aplicado (o
// readback não assentou) ou sem assentar agora (conexão com transação aberta) não há prova: conta como
// divergente. O assento é o mesmo do readback (checkpoint do WAL): não muda o conteúdo.
function gravadoDepoisDaAtivacao(bancoAplicado, mover) {
  return mover.filter(({ nome, caminho }) => {
    const registrado = bancoAplicado?.[nome]
    if (typeof registrado !== 'string') return true
    return !assentarBanco(caminho).assentado || hashDoArquivo(caminho) !== registrado
  }).map(({ nome }) => nome)
}

async function voltarComTrava({ base, casa, env, plugin, autoridade, agora }) {
  const doc = await lerEstado(base)
  const item = doc.item
  if (!item || !COM_VOLTA.includes(item.estado)) return recusa('estado-sem-volta', { estado: item?.estado ?? null })
  const volta = lerVolta(base, item.voltaPara)
  const atual = lerAtual(base)

  const conferencia = {}
  const artefato = volta ? await integridadeDaRaiz(raizDaVersao(base, volta.sha)) : null
  conferencia.artefato = {
    ok: Boolean(volta) && artefato.verificada && artefato.versao === volta.versao &&
      artefato.fingerprint === volta.antes?.raiz?.fingerprint,
    versao: artefato?.versao ?? null
  }
  conferencia.alvo = {
    ok: Boolean(volta) && volta.sha !== volta.paraSha && [volta.sha, volta.paraSha].includes(atual?.sha),
    de: atual?.sha ?? null,
    para: volta?.sha ?? null
  }
  conferencia.voltaTestada = volta ? ensaiarVolta(pastaDaVolta(base, volta.sha), volta.banco) : { ok: false, motivo: 'sem-volta-guardada' }
  conferencia.concessao = await conferirConcessao(casa, autoridade, OPERACAO_VOLTA, volta?.sha ?? item.voltaPara)
  const falhaAntes = primeiraFalha(conferencia)

  const resultado = { conferencia: naOrdem(conferencia), antes: volta?.antes ?? null, passos: [] }
  if (falhaAntes) {
    const motivo = `conferencia-antes:${falhaAntes}${conferencia[falhaAntes]?.motivo ? `:${conferencia[falhaAntes].motivo}` : ''}`
    if (item.estado !== 'ativacao-incerta') return { ...recusa(falhaAntes, { estado: item.estado }), ...resultado }
    const em = agora()
    transitar(doc, { para: 'degradado', gatilho: 'volta-falhou', origem: 'omni', motivo: textoCurto(motivo) }, em)
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)
    const contencao = await conter(base, { item: item.id, estado: 'degradado', motivo, em })
    return { ...resultado, estado: 'degradado', voltou: false, igualAoAntes: false, contencao }
  }

  const pastaBanco = pastaDoBanco(casa, env)
  const raizVolta = raizDaVersao(base, volta.sha)
  // EN4.6 · Com trava.json (ativação pelo aplicador que fotografa na trava), só volta o banco que a
  // ativação migrou, e volta pela foto da trava; o resto fica como está. Sem ele, a regra antiga.
  const fotos = lerFotosDaTrava(base, volta.sha)

  // P1 · Volta a partir de aplicado: o banco que ela moveria tem de ser o mesmo assentado em aplicado. Hash
  // diferente (ou banco que não assenta agora, ou sem hash assentado em aplicado) é escrita depois da
  // ativação, ou conexão viva, que a volta perderia do banco vivo: recusa sem efeito, com o motivo, e o item
  // segue aplicado. Liberar a volta com descarte explícito é decisão do dono e não existe aqui.
  if (item.estado === 'aplicado') {
    let divergentes = []
    try {
      const { mover } = planoDaVolta({ base, casa, env, volta, fotos })
      divergentes = gravadoDepoisDaAtivacao(item.bancoAplicado, mover)
    } catch {
      // Plano que não se monta (foto divergente): o passo do banco recusa pelo motivo dele, sem mover nada.
    }
    if (divergentes.length > 0) {
      return {
        ...recusa('gravado-depois-da-ativacao', {
          estado: item.estado,
          bancos: divergentes,
          detalhe: `${divergentes.join(', ')} mudou depois da ativação (ou não assenta, ou não tem hash assentado em aplicado); a volta tiraria isso do banco vivo, e nada foi movido`
        }),
        ...resultado
      }
    }
  }

  let preservado = null
  let mexeuNoBanco = false
  const naHora = { antesDoEfeito: concessaoNoEfeito(casa, autoridade, OPERACAO_VOLTA, volta.sha) }
  const passos = []
  let bancoEsperado = volta.banco
  // EN4.6 · Bancos que voltaram pela cópia do preparo (sem foto da trava) depois de o banco de agora ir para
  // depois-da-ativacao-*: o que foi gravado entre o preparo e a volta ficou só lá, sem ser reaplicado.
  let semFoto = []
  passos.push(await passo('banco', async () => mexeuNoBanco, async () => {
    const { presentes, aRestaurar, mover } = planoDaVolta({ base, casa, env, volta, fotos })
    // V19: o banco de depois (com o que foi gravado após a ativação) fica inteiro numa pasta datada. Só
    // se move banco assentado: com escritor aberto ou WAL sem assentar, recusa antes de mexer em nada.
    for (const { nome, caminho } of mover) {
      const assento = assentarBanco(caminho)
      if (!assento.assentado) {
        throw new Error(`banco ${nome} não assentou (busy ${assento.busy}, log ${assento.log}, checkpointed ${assento.checkpointed}${assento.erro ? `, ${assento.erro}` : ''}): nada foi movido`)
      }
    }
    if (mover.length > 0) {
      preservado = join(pastaBanco, `depois-da-ativacao-${agora().toISOString().replace(/[:.]/g, '-')}`)
      mkdirSync(preservado, { recursive: true })
      for (const { nome, caminho } of mover) {
        mexeuNoBanco = true
        renameSync(caminho, join(preservado, nome))
        for (const sufixo of ['-wal', '-shm']) {
          if (existsSync(`${caminho}${sufixo}`)) renameSync(`${caminho}${sufixo}`, join(preservado, `${nome}${sufixo}`))
        }
      }
    }
    semFoto = aRestaurar.filter((r) => r.doPreparo && mover.some(({ nome }) => nome === r.nome)).map(({ nome }) => nome)
    for (const { nome, origem, hash } of aRestaurar) {
      mexeuNoBanco = true
      copyFileSync(origem, join(pastaBanco, nome))
      if (hashDoArquivo(join(pastaBanco, nome)) !== hash) throw new Error(`banco ${nome} restaurado com hash diferente do backup`)
    }
    if (fotos) {
      // O esperado do readback: a foto para o que voltou; o próprio arquivo, assentado, para o que ficou.
      bancoEsperado = Object.fromEntries(aRestaurar.map(({ nome, hash }) => [nome, hash]))
      for (const { nome, caminho } of presentes) {
        if (nome in bancoEsperado) continue
        const assento = assentarBanco(caminho)
        bancoEsperado[nome] = assento.assentado ? hashDoArquivo(caminho) : { ...assento }
      }
    }
  }, naHora))
  if (!passos.at(-1).falhou) {
    const pluginAntes = await lerPlugin(plugin)
    passos.push(await passo('plugin', async () => !mesmoPlugin(await lerPlugin(plugin), pluginAntes), async () => {
      if (!plugin) return { efeito: false, detalhe: 'sem-plugin' }
      await plugin.fixar({ versao: volta.versao, raiz: raizVolta, sha: volta.sha })
    }, naHora))
  }
  if (!passos.at(-1).falhou) {
    passos.push(await passo('ponteiro', async () => lerAtual(base)?.sha === volta.sha, async () => {
      if (lerAtual(base)?.sha === volta.sha) return { efeito: false, detalhe: 'ja-apontava' }
      await apontar(base, { sha: volta.sha, versao: volta.versao, anterior: volta.paraSha })
    }, naHora))
  }

  const depois = await lerReadbackPorRaiz({ base, casa, plugin, env })
  const divergencias = divergenciasDoReadback(volta.antes, depois, bancoEsperado)
  const falhou = passos.find((p) => p.falhou)
  const igualAoAntes = !falhou && divergencias.length === 0
  const evidencia = `readback:${sha256(JSON.stringify(identidade(depois)))}`
  passos.push({ passo: 'readback', efeito: false, ...(igualAoAntes ? { evidencia } : { falhou: true, erro: `diverge: ${divergencias.join(', ') || 'passo anterior falhou'}` }) })

  const em = agora()
  const banco = {
    backup: { ...bancoEsperado }, restaurado: depois.banco, preservado,
    ...(fotos ? { regra: 'foto-da-trava' } : {}),
    ...(semFoto.length > 0 ? { semFotoDaTrava: [...semFoto] } : {})
  }
  // EN4.6 · Gate da PR #52: só a volta pela foto da trava (ou sem banco a restaurar pela cópia do preparo)
  // prova recuperação. Banco que voltou pela cópia do preparo deixou os commits entre o preparo e a volta só
  // em depois-da-ativacao-*: preserva, não restaura. Mesmo com o readback igual ao antes, isso não é
  // "voltou"/"preparado": vai a degradado (volta-falhou), com contenção até o dono decidir e recuperação
  // necessária apontando a cópia de depois.
  const recuperacaoNecessaria = semFoto.length > 0 && Boolean(preservado)
  if (igualAoAntes && !recuperacaoNecessaria) {
    transitar(doc, item.estado === 'aplicado'
      ? { para: 'preparado', gatilho: 'desfazer', origem: 'omni', evidencia }
      : { para: 'preparado', gatilho: 'volta', origem: 'omni', evidencia }, em)
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)
    return { ...resultado, passos, readback: depois, igualAoAntes, voltou: true, estado: 'preparado', recuperacaoNecessaria: false, banco, contencao: null }
  }
  if (igualAoAntes) {
    const motivo = `volta-sem-foto-da-trava: ${semFoto.join(', ')} voltou pela cópia do preparo; o gravado entre o preparo e a volta ficou em ${basename(preservado)} e não foi reaplicado`
    const efeitos = passos.filter((p) => p.efeito === true).map((p) => p.passo)
    transitar(doc, { para: 'degradado', gatilho: 'volta-falhou', origem: 'omni', motivo: textoCurto(motivo), efeitos }, em)
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)
    const contencao = await conter(base, { item: item.id, estado: 'degradado', motivo, em })
    return {
      ...resultado, passos, readback: depois, igualAoAntes, voltou: false, estado: 'degradado',
      recuperacaoNecessaria: true, preservado, banco, contencao
    }
  }
  // EN5.13 (RF.3, r35:3397) · Readback inconclusivo: nenhum passo falhou, ponteiro, raiz e plugin batem e a
  // única divergência é um banco sem hash (checkpoint do WAL não assentou ou o banco não abriu). Não se sabe
  // o que ficou de pé, e isso não prova que a volta falhou. O estado continua o da v3 (degradado, com
  // contenção, sem nova tentativa automática); só o motivo e o resultado registram a incerteza.
  const readbackInconclusivo = !falhou && divergencias.length > 0 && divergencias.every((campo) => campo === 'banco') &&
    !(bancoConfirmado(bancoEsperado) && bancoConfirmado(depois.banco))
  const motivo = falhou
    ? `${falhou.passo}: ${falhou.erro}`
    : `${readbackInconclusivo ? 'readback-inconclusivo: banco sem hash assentado, o readback não prova o estado; ' : ''}readback diverge do antes: ${divergencias.join(', ')}`
  // A volta que falhou ou não reproduz o antes: da ativação incerta, sempre degradado; de aplicado,
  // degradado assim que algum passo teve efeito (contrato v3), porque o que está instalado já não é o
  // aplicado nem o de antes. Só sem efeito nenhum (concessão negada, banco sem assentar) o item segue
  // aplicado de verdade. Nos dois casos a contenção trava tudo até o dono decidir.
  const efeitos = passos.filter((p) => p.efeito === true).map((p) => p.passo)
  let estado = item.estado
  if (item.estado === 'ativacao-incerta' || efeitos.length > 0) {
    transitar(doc, { para: 'degradado', gatilho: 'volta-falhou', origem: 'omni', motivo: textoCurto(motivo), efeitos }, em)
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)
    estado = 'degradado'
  }
  const contencao = await conter(base, { item: item.id, estado, motivo, em })
  return {
    ...resultado, passos, readback: depois, igualAoAntes: false, voltou: false, estado, banco, contencao, readbackInconclusivo,
    ...(recuperacaoNecessaria ? { recuperacaoNecessaria: true, preservado } : {})
  }
}

/**
 * Modo de volta: da versão corrente para a versão anterior guardada pela última ativação (item em
 * aplicado ou em ativação incerta). Conferência antes → volta → readback por raiz → estado.
 */
export async function voltarVersao({ base, casa, env = process.env, plugin = null, autoridade = null, esperado = null, agora = () => new Date() } = {}) {
  exigirAbsoluto(base, 'base')
  exigirAbsoluto(casa, 'casa')
  return comTrava(base, async () => {
    if (existsSync(caminhoDaContencao(base))) return recusa('contencao')
    // RF.3 · Quem leu o item fora desta trava (a regressão confirmada) diz qual item espera voltar. A porta
    // revalida aqui, com a trava na mão e antes de qualquer efeito: outro item, outra geração, outro alvo, outro
    // estado ou o ponteiro em outra versão quer dizer que a porta mudou no intervalo, e a volta não desfaz
    // outra release. Nada é tocado.
    if (esperado) {
      const item = (await lerEstado(base)).item
      const atual = lerAtual(base)
      const confere = Boolean(item) && item.id === esperado.item && item.geracao === esperado.geracao &&
        item.para === esperado.para && item.estado === 'aplicado' && atual?.sha === esperado.para
      if (!confere) {
        return recusa('alvo-mudou', {
          esperado: { item: esperado.item ?? null, geracao: esperado.geracao ?? null, para: esperado.para ?? null },
          encontrado: { item: item?.id ?? null, geracao: item?.geracao ?? null, para: item?.para ?? null, estado: item?.estado ?? null, ponteiro: atual?.sha ?? null }
        })
      }
    }
    return voltarComTrava({ base, casa, env, plugin, autoridade, agora })
  })
}

/**
 * EN5.13 (RF.3) · Contenção sem volta: a regressão atribuída cuja volta não é segura, não foi testada ou
 * está fora da autoridade para os novos efeitos daquela mudança. Grava a mesma contenção da porta (toda
 * ativação e toda volta recusadas até o dono decidir pela fila), com o estado verdadeiro do item, que não
 * muda: nada é voltado aqui. Já contida, devolve a contenção que existe e não grava por cima.
 */
export async function conterAtivacao({ base, motivo, agora = () => new Date() } = {}) {
  exigirAbsoluto(base, 'base')
  if (!textoCurto(motivo)) throw new Error('A contenção da porta exige motivo.')
  return comTrava(base, async () => {
    if (existsSync(caminhoDaContencao(base))) {
      return { result: 'ja-contida', contencao: JSON.parse(readFileSync(caminhoDaContencao(base), 'utf8')) }
    }
    const doc = await lerEstado(base)
    if (!doc.item) return { result: 'sem-item', contencao: null }
    const contencao = await conter(base, { item: doc.item.id, estado: doc.item.estado, motivo, em: agora() })
    return { result: 'contida', contencao }
  })
}

// ---------------------------------------------------------------------------------------------------
// Ativação (com a trava na mão).

/**
 * Ativa a versão `sha` já baixada em versoes\<sha>: conferência antes (artefato, alvo, volta testada,
 * concessão), banco (migração da versão nova, se houver), plugin fixado na versão, ponteiro por último,
 * readback por raiz e estado. Ativação incerta volta sozinha pela volta guardada (voltarSozinho).
 */
export async function ativarVersao({
  base,
  casa,
  env = process.env,
  sha,
  plugin = null,
  autoridade = null,
  migrar = null,
  voltarSozinho = true,
  agora = () => new Date()
} = {}) {
  exigirAbsoluto(base, 'base')
  exigirAbsoluto(casa, 'casa')
  if (!SHA_GIT.test(sha ?? '')) throw new Error('Porta de ativação exige o sha completo da versão (40 dígitos).')
  return comTrava(base, async () => {
    if (existsSync(caminhoDaContencao(base))) return recusa('contencao')
    const doc = await lerEstado(base)
    if (doc.item && PENDENTES.includes(doc.item.estado)) return recusa('ativacao-pendente', { estado: doc.item.estado })
    const atual = lerAtual(base)
    const raizNova = raizDaVersao(base, sha)

    const conferencia = {}
    const nova = existsSync(raizNova) ? await integridadeDaRaiz(raizNova) : { versao: null, fingerprint: null, verificada: false }
    conferencia.artefato = { ok: nova.verificada, versao: nova.versao }
    const daVolta = atual?.sha && SHA_GIT.test(atual.sha) ? await integridadeDaRaiz(raizDaVersao(base, atual.sha)) : null
    conferencia.alvo = {
      ok: Boolean(daVolta) && atual.sha !== sha && daVolta.verificada && daVolta.versao === atual.versao,
      de: atual?.sha ?? null,
      para: sha
    }
    conferencia.concessao = await conferirConcessao(casa, autoridade, OPERACAO_ATIVAR, sha)
    const antesDoBackup = ['artefato', 'alvo', 'concessao'].find((chave) => !conferencia[chave].ok)
    if (antesDoBackup) {
      conferencia.voltaTestada = { ok: false, motivo: 'nao-ensaiada' }
      return recusa(antesDoBackup, { conferencia: naOrdem(conferencia), passos: [] })
    }

    const id = `ativacao-${sha}`
    const antes = await lerReadbackPorRaiz({ base, casa, plugin, env })
    const guardada = await guardarVolta(base, casa, env, {
      sha: atual.sha, versao: atual.versao, paraSha: sha, paraVersao: nova.versao, item: id, antes
    })
    conferencia.voltaTestada = guardada.ok ? { ok: true, arquivos: guardada.arquivos } : { ok: false, motivo: guardada.motivo }
    if (!guardada.ok) return recusa('voltaTestada', { conferencia: naOrdem(conferencia), passos: [] })

    // O banco assentado de uma aplicação anterior não vale para esta: sai, e volta só se esta chegar a aplicado.
    const itemPreparado = { ...(doc.item ?? {}) }
    delete itemPreparado.bancoAplicado
    doc.item = doc.item?.id === id && doc.item.estado === 'preparado'
      ? { ...itemPreparado, voltaPara: atual.sha }
      : { id, geracao: 1, estado: 'preparado', versaoBase: 0, para: sha, voltaPara: atual.sha }
    transitar(doc, { para: 'em-execucao', gatilho: 'ativacao', origem: 'omni', autorizacao: conferencia.concessao.consultaId }, agora())
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)

    const pastaBanco = pastaDoBanco(casa, env)
    // Banco sem assentar (antes ou agora) nunca conta como igual: mudou ou não se sabe, efeito incerto.
    const bancoMudou = async () => !mesmoBanco(hashesDoBanco(casa, env), antes.banco)
    const naHora = { antesDoEfeito: concessaoNoEfeito(casa, autoridade, OPERACAO_ATIVAR, sha) }
    const passos = []
    // EN4.6 · Banco ocupado por outro escritor além do prazo: a migração recusa antes de mudar qualquer
    // banco (semEfeito). O que o escritor gravou não é efeito da porta; o item volta a preparado e a
    // ativação pode ser tentada de novo, sem volta e sem matar o trabalho vivo.
    let ocupadoSemEfeito = false
    // EN4.6 · Aplicador que fotografa na trava: as fotos vão para .volta\<atual>\trava e o registro delas
    // (trava.json) é gravado com o passo terminando bem ou mal, porque a volta da ativação incerta precisa
    // justamente delas.
    const comFoto = typeof migrar === 'function' && migrar.fotografaNaTrava === true
    if (comFoto) {
      rmSync(pastaDaTrava(base, atual.sha), { recursive: true, force: true })
      rmSync(caminhoDaTrava(base, atual.sha), { force: true })
    }
    passos.push(await passo('banco', async () => (ocupadoSemEfeito ? false : bancoMudou()), async () => {
      if (typeof migrar !== 'function') return { efeito: false, detalhe: 'sem-migracao' }
      try {
        await migrar({ pastaBanco, raiz: raizNova, versao: nova.versao, ...(comFoto ? { fotoEm: pastaDaTrava(base, atual.sha) } : {}) })
      } catch (erro) {
        // P1 · A migração diz se ficou sem efeito (nenhum banco migrado, o que falhou desfez a transação):
        // a prova da quiescência muda o cabeçalho do arquivo sem mudar o conteúdo, então o hash não decide.
        ocupadoSemEfeito = erro?.semEfeito === true
        throw erro
      }
      return { efeito: await bancoMudou() }
    }, naHora))
    if (comFoto) await registrarFotosDaTrava(base, atual.sha)
    if (!passos.at(-1).falhou) {
      passos.push(await passo('plugin', async () => !mesmoPlugin(await lerPlugin(plugin), antes.plugin), async () => {
        if (!plugin) return { efeito: false, detalhe: 'sem-plugin' }
        await plugin.fixar({ versao: nova.versao, raiz: raizNova, sha })
      }, naHora))
    }
    if (!passos.at(-1).falhou) {
      passos.push(await passo('ponteiro', async () => lerAtual(base)?.sha === sha, () =>
        apontar(base, { sha, versao: nova.versao, anterior: atual.sha }), naHora))
    }
    let depois = null
    if (!passos.some((p) => p.falhou)) {
      depois = await lerReadbackPorRaiz({ base, casa, plugin, env })
      const divergencias = []
      if (depois.ponteiro?.sha !== sha) divergencias.push('ponteiro')
      if (!depois.raiz?.verificada || depois.raiz.fingerprint !== nova.fingerprint) divergencias.push('raiz')
      const pluginEsperado = { versao: nova.versao, raiz: raizNova, fingerprint: nova.fingerprint }
      if (plugin && (!depois.plugin?.verificada || !mesmoPlugin(depois.plugin, pluginEsperado))) divergencias.push('plugin')
      passos.push(divergencias.length === 0
        ? { passo: 'readback', efeito: false, evidencia: `readback:${sha256(JSON.stringify(identidade(depois)))}` }
        : { passo: 'readback', efeito: false, falhou: true, erro: `diverge: ${divergencias.join(', ')}` })
    }

    const evento = eventoDaAtivacao(passos, doc.item.geracao)
    // P1 · Em aplicado fica o hash assentado de cada banco no readback: a volta a partir de aplicado só move
    // banco que ainda é esse; se mudou, houve escrita depois da ativação e ela recusa sem efeito.
    if (evento.para === 'aplicado') doc.item = { ...doc.item, bancoAplicado: depois?.banco ?? null }
    transitar(doc, evento, agora())
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)
    const resultado = { estado: evento.para, item: id, conferencia: naOrdem(conferencia), antes, passos, readback: depois }
    if (evento.para !== 'ativacao-incerta' || !voltarSozinho) return resultado
    const volta = await voltarComTrava({ base, casa, env, plugin, autoridade, agora })
    return { ...resultado, estado: volta.estado ?? evento.para, volta }
  })
}
