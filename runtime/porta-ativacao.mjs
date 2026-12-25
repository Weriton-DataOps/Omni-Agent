// EN4.2 · Porta de ativação: volta independente e verificada; ativação incerta e degradado (r35; AC25,
// RI.1 P1-2, V17 a V20, V32, 107.3; notas E §3.1). Aplica a regra ativacao-falha-parcial do contrato de
// estados da fundação (contratos/fundacao/estados.json, perfil item-evolucao).
//
// Ativar a versão N+1 (já baixada e conferida em <base>\versoes\<sha>):
//   conferência antes (artefato, alvo, volta testada, concessão) → banco → plugin → ponteiro (por último)
//   → readback por raiz → estado. A volta testada é a versão N guardada: o banco copiado para
//   versoes\.volta\<N>\banco com o hash de cada arquivo, ensaiado numa cópia (integridade do SQLite) e o
//   readback de antes, tudo em versoes\.volta\<N>\volta.json.
// Voltar para N (modo de volta; sozinho quando a ativação fica incerta):
//   conferência antes (artefato N confere com o readback guardado, alvo, volta testada de novo,
//   concessão) → banco restaurado do backup (o de depois fica guardado ao lado: V19, nada posterior se
//   perde) → plugin fixado em N → ponteiro em N (por último) → readback por raiz comparado ao de antes →
//   estado: preparado se igual; degradado com contenção se a volta falha ou não reproduz o antes.
//
// O plugin entra por adaptador fixado por versão ({ ler(), fixar({ versao, raiz, sha }) }): a porta pede
// sempre a versão e a raiz exatas, nunca "a mais nova". A contenção (versoes\contencao.json) trava toda
// ativação e toda volta até o dono decidir pela fila de decisões (degradado, AO.5).
//
// Casa e base são obrigatórias: esta porta nunca adivinha a casa real.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { withLocalFileLock } from '../dist/adapters/local-json/node-local-json-store.js'
import { consultarAvaliador, maquinaAtual } from './autoridade-efeito.mjs'
import { carregarSqlite, pastaDoBanco } from './casa/banco.mjs'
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

// Leva o que estiver no WAL para o arquivo principal, para o hash e a cópia verem o banco inteiro.
function assentarBanco(caminho) {
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(caminho)
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } finally {
    db.close()
  }
}

function hashesDoBanco(casa, env, { assentar = true } = {}) {
  const hashes = {}
  for (const { nome, caminho } of arquivosDoBanco(casa, env)) {
    if (!existsSync(caminho)) continue
    // Banco que não abre (volta pela metade, arquivo estragado) não derruba o readback: o hash dos
    // bytes basta para mostrar que diverge, e a porta grava o estado em vez de sair lançando.
    if (assentar) {
      try {
        assentarBanco(caminho)
      } catch {
        // segue para o hash dos bytes como estão
      }
    }
    hashes[nome] = hashDoArquivo(caminho)
  }
  return hashes
}

/**
 * Readback por raiz (V20): o ponteiro (atual.json), a raiz que ele aponta (versão e impressão digital
 * recalculada), o plugin (versão e impressão digital da raiz que ele diz carregar) e o hash de cada banco.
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

function divergenciasDoReadback(esperado, lido) {
  const a = identidade(esperado)
  const b = identidade(lido)
  return Object.keys(a).filter((campo) => !isDeepStrictEqual(a[campo], b[campo]))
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

// Volta testada: cada arquivo guardado tem o hash do manifesto e abre íntegro numa cópia de ensaio.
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

// Guarda o banco de agora numa pasta nova e só troca a volta anterior depois do ensaio aprovado.
async function guardarVolta(base, casa, env, registro) {
  const destino = pastaDaVolta(base, registro.sha)
  const novo = join(base, 'versoes', '.volta', `.${registro.sha}.guardando`)
  rmSync(novo, { recursive: true, force: true })
  mkdirSync(join(novo, 'banco'), { recursive: true })
  const manifesto = {}
  for (const { nome, caminho } of arquivosDoBanco(casa, env)) {
    if (!existsSync(caminho)) continue
    assentarBanco(caminho)
    const copia = join(novo, 'banco', nome)
    copyFileSync(caminho, copia)
    manifesto[nome] = hashDoArquivo(copia)
    if (manifesto[nome] !== hashDoArquivo(caminho)) throw new Error(`O backup de ${nome} não saiu igual ao banco.`)
  }
  const teste = ensaiarVolta(novo, manifesto)
  if (!teste.ok) {
    rmSync(novo, { recursive: true, force: true })
    return { ok: false, motivo: teste.motivo }
  }
  const volta = { schemaVersion: 1, contract: CONTRATO_VOLTA, ...registro, banco: manifesto, testadaEm: new Date().toISOString() }
  await writeFile(join(novo, 'volta.json'), `${JSON.stringify(volta, null, 2)}\n`, 'utf8')
  rmSync(destino, { recursive: true, force: true })
  await rename(novo, destino)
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

async function passo(nome, efeitoNaFalha, executar) {
  try {
    const detalhe = await executar()
    return { passo: nome, efeito: detalhe?.efeito !== false, ...(detalhe?.detalhe ? { detalhe: detalhe.detalhe } : {}) }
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
  let preservado = null
  const passos = []
  passos.push(await passo('banco', async () => true, async () => {
    // V19: o banco de depois (com o que foi gravado após a ativação) fica inteiro numa pasta datada.
    const presentes = arquivosDoBanco(casa, env).filter(({ caminho }) => existsSync(caminho))
    if (presentes.length > 0) {
      preservado = join(pastaBanco, `depois-da-ativacao-${agora().toISOString().replace(/[:.]/g, '-')}`)
      mkdirSync(preservado, { recursive: true })
      for (const { nome, caminho } of presentes) {
        assentarBanco(caminho)
        renameSync(caminho, join(preservado, nome))
        for (const sufixo of ['-wal', '-shm']) {
          if (existsSync(`${caminho}${sufixo}`)) renameSync(`${caminho}${sufixo}`, join(preservado, `${nome}${sufixo}`))
        }
      }
    }
    for (const [nome, hash] of Object.entries(volta.banco)) {
      copyFileSync(join(pastaDaVolta(base, volta.sha), 'banco', nome), join(pastaBanco, nome))
      if (hashDoArquivo(join(pastaBanco, nome)) !== hash) throw new Error(`banco ${nome} restaurado com hash diferente do backup`)
    }
  }))
  if (!passos.at(-1).falhou) {
    passos.push(await passo('plugin', async () => true, async () => {
      if (!plugin) return { efeito: false, detalhe: 'sem-plugin' }
      await plugin.fixar({ versao: volta.versao, raiz: raizVolta, sha: volta.sha })
    }))
  }
  if (!passos.at(-1).falhou) {
    passos.push(await passo('ponteiro', async () => lerAtual(base)?.sha === volta.sha, async () => {
      if (lerAtual(base)?.sha === volta.sha) return { efeito: false, detalhe: 'ja-apontava' }
      await apontar(base, { sha: volta.sha, versao: volta.versao, anterior: volta.paraSha })
    }))
  }

  const depois = await lerReadbackPorRaiz({ base, casa, plugin, env })
  const divergencias = divergenciasDoReadback(volta.antes, depois)
  const falhou = passos.find((p) => p.falhou)
  const igualAoAntes = !falhou && divergencias.length === 0
  const evidencia = `readback:${sha256(JSON.stringify(identidade(depois)))}`
  passos.push({ passo: 'readback', efeito: false, ...(igualAoAntes ? { evidencia } : { falhou: true, erro: `diverge: ${divergencias.join(', ') || 'passo anterior falhou'}` }) })

  const em = agora()
  const banco = { backup: { ...volta.banco }, restaurado: depois.banco, preservado }
  if (igualAoAntes) {
    transitar(doc, item.estado === 'aplicado'
      ? { para: 'preparado', gatilho: 'desfazer', origem: 'omni', evidencia }
      : { para: 'preparado', gatilho: 'volta', origem: 'omni', evidencia }, em)
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)
    return { ...resultado, passos, readback: depois, igualAoAntes, voltou: true, estado: 'preparado', banco, contencao: null }
  }
  const motivo = falhou ? `${falhou.passo}: ${falhou.erro}` : `readback diverge do antes: ${divergencias.join(', ')}`
  let estado = item.estado
  if (item.estado === 'ativacao-incerta') {
    transitar(doc, { para: 'degradado', gatilho: 'volta-falhou', origem: 'omni', motivo: textoCurto(motivo) }, em)
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)
    estado = 'degradado'
  }
  // Volta manual a partir de aplicado que falha no meio: o contrato v2 não leva aplicado a degradado;
  // o item fica como estava e a contenção trava tudo até o dono decidir.
  const contencao = await conter(base, { item: item.id, estado, motivo, em })
  return { ...resultado, passos, readback: depois, igualAoAntes: false, voltou: false, estado, banco, contencao }
}

/**
 * Modo de volta: da versão corrente para a versão anterior guardada pela última ativação (item em
 * aplicado ou em ativação incerta). Conferência antes → volta → readback por raiz → estado.
 */
export async function voltarVersao({ base, casa, env = process.env, plugin = null, autoridade = null, agora = () => new Date() } = {}) {
  exigirAbsoluto(base, 'base')
  exigirAbsoluto(casa, 'casa')
  return comTrava(base, async () => {
    if (existsSync(caminhoDaContencao(base))) return recusa('contencao')
    return voltarComTrava({ base, casa, env, plugin, autoridade, agora })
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

    doc.item = doc.item?.id === id && doc.item.estado === 'preparado'
      ? { ...doc.item, voltaPara: atual.sha }
      : { id, geracao: 1, estado: 'preparado', versaoBase: 0, para: sha, voltaPara: atual.sha }
    transitar(doc, { para: 'em-execucao', gatilho: 'ativacao', origem: 'omni', autorizacao: conferencia.concessao.consultaId }, agora())
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)

    const pastaBanco = pastaDoBanco(casa, env)
    const bancoMudou = async () => !isDeepStrictEqual(hashesDoBanco(casa, env), guardada.volta.banco)
    const passos = []
    passos.push(await passo('banco', bancoMudou, async () => {
      if (typeof migrar !== 'function') return { efeito: false, detalhe: 'sem-migracao' }
      await migrar({ pastaBanco, raiz: raizNova, versao: nova.versao })
      return { efeito: await bancoMudou() }
    }))
    if (!passos.at(-1).falhou) {
      passos.push(await passo('plugin', async () => (await lerPlugin(plugin))?.versao !== antes.plugin?.versao, async () => {
        if (!plugin) return { efeito: false, detalhe: 'sem-plugin' }
        await plugin.fixar({ versao: nova.versao, raiz: raizNova, sha })
      }))
    }
    if (!passos.at(-1).falhou) {
      passos.push(await passo('ponteiro', async () => lerAtual(base)?.sha === sha, () =>
        apontar(base, { sha, versao: nova.versao, anterior: atual.sha })))
    }
    let depois = null
    if (!passos.some((p) => p.falhou)) {
      depois = await lerReadbackPorRaiz({ base, casa, plugin, env })
      const divergencias = []
      if (depois.ponteiro?.sha !== sha) divergencias.push('ponteiro')
      if (!depois.raiz?.verificada || depois.raiz.fingerprint !== nova.fingerprint) divergencias.push('raiz')
      if (plugin && (depois.plugin?.versao !== nova.versao || depois.plugin?.fingerprint !== nova.fingerprint)) divergencias.push('plugin')
      passos.push(divergencias.length === 0
        ? { passo: 'readback', efeito: false, evidencia: `readback:${sha256(JSON.stringify(identidade(depois)))}` }
        : { passo: 'readback', efeito: false, falhou: true, erro: `diverge: ${divergencias.join(', ')}` })
    }

    const evento = eventoDaAtivacao(passos, doc.item.geracao)
    transitar(doc, evento, agora())
    await gravarJson(caminhoDoEstadoDaAtivacao(base), doc)
    const resultado = { estado: evento.para, item: id, conferencia: naOrdem(conferencia), antes, passos, readback: depois }
    if (evento.para !== 'ativacao-incerta' || !voltarSozinho) return resultado
    const volta = await voltarComTrava({ base, casa, env, plugin, autoridade, agora })
    return { ...resultado, estado: volta.estado ?? evento.para, volta }
  })
}
