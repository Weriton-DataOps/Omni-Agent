// EN1.7 · O hook consulta o manifesto de compatibilidade (EN0.8) antes de eval, release e migração
// (r34: AC11, P1-1, V21 na parte do hook, D6). A raiz carregada é a deste código; a instalada é a que
// o atual.json da instalação aponta (scripts/omni-instalar.ps1: só sha e versão), e o manifesto dela
// vem da própria raiz instalada (versoes/<sha>/runtime/compatibilidade-raiz.mjs). Se não der para
// ler esse manifesto, a divergência fica indeterminada e fecha: o incompatível não roda.
// Nunca reinicia nada: só decide o que roda, o que não roda e o aviso que acompanha.
//
// Só vale para hooks desta release em diante: uma sessão presa numa raiz anterior roda o código
// antigo, que não tem esta consulta (decisão DP1).
//
// EN4.1 (r35; AC24, Q17, V21): o mesmo resultado vira o conferente que acompanha a operação até a trava
// de cada efeito (runtime/conferencia-raiz.mjs), e o aviso sai uma vez por sessão (Q17), separado do
// bloqueio (V21): o que não roda segue sem rodar em toda chamada; só o texto não se repete.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { BANCOS } from './casa/esquemas.mjs'
import { OPERACAO_MIGRACAO, identidadeInstalada, normalizarIdentidade } from './conferencia-raiz.mjs'
import { SHA_GIT, classificarOperacao, manifestoDaRaiz, validarManifesto } from './fundacao/compatibilidade.mjs'

export const RAIZ_DESTE_CODIGO = dirname(dirname(fileURLToPath(import.meta.url)))
export const MODULO_DO_MANIFESTO = 'runtime/compatibilidade-raiz.mjs'
export { OPERACAO_MIGRACAO }

function bancosDesteCodigo() {
  return Object.fromEntries(Object.entries(BANCOS).map(([nome, d]) => [nome, Math.max(0, ...d.migracoes.map((m) => m.versao))]))
}

// A raiz instalada mora em versoes/<sha>; a pasta do plugin do Claude não diz o sha (fica null).
function shaDaPasta(raiz) {
  const nome = basename(raiz).toLowerCase()
  return SHA_GIT.test(nome) && basename(dirname(raiz)).toLowerCase() === 'versoes' ? nome : null
}

/** Manifesto da raiz deste código: versão do package.json da raiz, bancos e operações deste código. */
export function manifestoDestaRaiz(raiz = RAIZ_DESTE_CODIGO) {
  const absoluta = resolve(raiz)
  const pacote = JSON.parse(readFileSync(join(absoluta, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
  return manifestoDaRaiz({ versao: pacote.version, sha: shaDaPasta(absoluta), bancos: bancosDesteCodigo() })
}

/** As duas raízes iguais (a carregada é a instalada): para quem chama o hook fora de uma instalação. */
export function compatibilidadeNaPropriaRaiz(raiz = RAIZ_DESTE_CODIGO) {
  const manifesto = manifestoDestaRaiz(raiz)
  return { carregado: manifesto, atual: { versao: manifesto.raiz.versao, sha: manifesto.raiz.sha, manifesto } }
}

/** Pasta da instalação (a -Base do omni-instalar.ps1). Sem ela não há como saber a instalada. */
export function baseDaInstalacao(env = process.env) {
  if (env.OMNI_INSTALACAO) return resolve(env.OMNI_INSTALACAO)
  if (env.LOCALAPPDATA) return join(env.LOCALAPPDATA, 'omni')
  return null
}

// O manifesto da instalada é calculado pelo código da própria raiz instalada. Raiz anterior a este
// módulo, sha fora do formato ou manifesto inválido: nenhum manifesto (divergência indeterminada).
async function manifestoDaInstalada(base, atual) {
  if (typeof atual.sha !== 'string' || !SHA_GIT.test(atual.sha)) return null
  try {
    const raiz = join(base, 'versoes', atual.sha)
    const modulo = await import(pathToFileURL(join(raiz, MODULO_DO_MANIFESTO)).href)
    const manifesto = await modulo.manifestoDestaRaiz(raiz)
    if (!validarManifesto(manifesto).ok || manifesto.raiz.versao !== atual.versao) return null
    return manifesto
  } catch {
    return null
  }
}

/** Lê as duas raízes: { carregado, atual }. Nunca lança; o que não deu para ler fica null. */
export async function lerCompatibilidade(env = process.env, { raizCarregada = RAIZ_DESTE_CODIGO } = {}) {
  let carregado = null
  try {
    carregado = manifestoDestaRaiz(raizCarregada)
  } catch {
    carregado = null
  }
  const base = baseDaInstalacao(env)
  if (!base) return { carregado, atual: null, identidade: null }
  let atual = null
  let identidade = null
  try {
    const lido = JSON.parse((await readFile(join(base, 'versoes', 'atual.json'), 'utf8')).replace(/^\uFEFF/, ''))
    atual = { versao: lido?.versao, sha: lido?.sha }
    identidade = normalizarIdentidade(lido)
  } catch {
    return { carregado, atual: null, identidade: null }
  }
  const manifesto = await manifestoDaInstalada(base, atual)
  if (manifesto) atual.manifesto = manifesto
  return { carregado, atual, identidade }
}

/**
 * EN4.1 · Conferente da operação: guarda a decisão da conferência inicial e a identidade da instalada
 * daquele momento. Quem confere dentro da trava é runtime/conferencia-raiz.mjs. Quando o resultado
 * não veio de lerCompatibilidade (injetado), a identidade é lida agora, da mesma fonte que a trava relê.
 */
export function criarConferente(compatibilidade, { env = process.env } = {}) {
  const raizes = { carregado: compatibilidade?.carregado ?? null, atual: compatibilidade?.atual ?? null }
  const base = baseDaInstalacao(env)
  const identidade = compatibilidade && Object.hasOwn(compatibilidade, 'identidade')
    ? compatibilidade.identidade
    : identidadeInstalada(base)
  const decisoes = new Map()
  return {
    base,
    identidade,
    recusas: [],
    decidir(operacao) {
      if (!decisoes.has(operacao)) decisoes.set(operacao, classificarOperacao(operacao, raizes).decisao)
      return decisoes.get(operacao)
    },
    // A instalada mudou depois da conferência inicial: o manifesto lido não vale mais e ela passa a ser
    // desconhecida (divergência indeterminada), sem novo import no caminho da trava.
    decidirNaTroca(operacao) {
      return classificarOperacao(operacao, { carregado: raizes.carregado, atual: null }).decisao
    }
  }
}

function texto(valor) {
  return typeof valor === 'string' && valor ? valor : 'desconhecida'
}

// O texto do aviso. `q17`: a divergência ainda não foi avisada nesta sessão. `recusadas`: o que não
// rodou e ainda não foi contado nesta sessão (V21). Sem nada novo, não há aviso.
function montarAviso({ carregada, instalada, divergencia, q17, recusadas }) {
  if (!q17 && recusadas.length === 0) return null
  return [
    q17
      ? `Omni: este hook roda a raiz ${carregada} e a instalada é ${instalada} (divergência: ${divergencia}).`
      : `Omni: a raiz ${carregada} deste hook segue divergente da instalada (${instalada}).`,
    recusadas.length > 0
      ? `Não executei: ${recusadas.join(', ')}.`
      : 'Só rodaram operações compatíveis.',
    recusadas.length > 0
      ? 'Elas ficam para uma sessão aberta na raiz instalada; nada foi reiniciado.'
      : 'Nada foi reiniciado.'
  ].join(' ')
}

/**
 * Consulta o manifesto para cada operação. Devolve o que pode rodar e, se as raízes divergem, o
 * bloco `compatibilidade` e o aviso para a saída do hook. Raiz certa: saída sem nada a mais.
 */
export function consultarManifesto(compatibilidade, operacoes) {
  const raizes = { carregado: compatibilidade?.carregado ?? null, atual: compatibilidade?.atual ?? null }
  const decisoes = Object.fromEntries(operacoes.map((id) => [id, classificarOperacao(id, raizes)]))
  const primeira = decisoes[operacoes[0]]
  const recusadas = operacoes.filter((id) => decisoes[id].decisao.startsWith('recusar'))
  const pode = (id) => !(decisoes[id] ?? classificarOperacao(id, raizes)).decisao.startsWith('recusar')
  if (!primeira.avisar) return { pode, decisoes, recusadas, saida: {} }
  const carregada = texto(raizes.carregado?.raiz?.versao)
  const instalada = texto(raizes.atual?.versao)
  return {
    pode,
    decisoes,
    recusadas,
    saida: {
      systemMessage: montarAviso({ carregada, instalada, divergencia: primeira.divergencia, q17: true, recusadas }),
      compatibilidade: {
        divergencia: primeira.divergencia,
        motivos: primeira.motivos.filter((m) => m !== 'operacao-sem-classe'),
        carregada,
        instalada,
        recusadas: recusadas.map((id) => ({ operacao: id, decisao: decisoes[id].decisao })),
        executadasComAviso: operacoes.filter((id) => decisoes[id].decisao === 'executar-e-avisar')
      }
    }
  }
}

export const PASTA_AVISOS_DA_SESSAO = join('runtime', 'compatibilidade-avisos')

// Marca, uma vez por sessão, o que já foi dito. Cada marca é um arquivo criado em modo exclusivo: dois
// hooks da mesma sessão em paralelo (SessionStart roda o de release e o de varredura) não avisam em
// dobro. Só a chave da sessão (hash) vai para o disco. Falha ao marcar não cala o aviso: avisa de novo.
function marcadorDaSessao(casa, sessionId) {
  if (typeof casa !== 'string' || !casa || typeof sessionId !== 'string' || !sessionId) return null
  const pasta = join(casa, PASTA_AVISOS_DA_SESSAO, createHash('sha256').update(sessionId, 'utf8').digest('hex'))
  return async (nome) => {
    try {
      await mkdir(pasta, { recursive: true })
      await writeFile(join(pasta, `${nome}.json`), `${JSON.stringify({ schemaVersion: 1, marcadoEm: new Date().toISOString() })}\n`, { encoding: 'utf8', flag: 'wx' })
      return true
    } catch (erro) {
      return erro?.code !== 'EEXIST'
    }
  }
}

/**
 * EN4.1 · Saída do hook com a política do manifesto: Q17 (a divergência) avisa uma vez por sessão; V21
 * (o que não rodou) é contado uma vez por operação na sessão, mas o bloco `compatibilidade` sai em toda
 * chamada, e a recusa em si nunca depende do aviso. Recusas dentro da trava (a instalada mudou no meio
 * da operação) sempre avisam. Sem sessão, avisa como no EN1.7. Raiz certa e nada recusado: saída vazia.
 */
export async function saidaDaCompatibilidade(manifesto, conferente, { casa, sessionId } = {}) {
  const naTrava = conferente?.recusas ?? []
  const inicial = manifesto?.saida?.compatibilidade ?? null
  if (!inicial && naTrava.length === 0) return {}
  const compatibilidade = inicial ? { ...inicial } : {}
  const linhas = []
  if (inicial) {
    const marcar = marcadorDaSessao(casa, sessionId)
    const q17 = marcar ? await marcar('q17') : true
    const novas = []
    for (const { operacao } of inicial.recusadas) if (!marcar || await marcar(`v21.${operacao}`)) novas.push(operacao)
    compatibilidade.aviso = { q17: !marcar ? 'sem-sessao' : q17 ? 'emitido' : 'ja-emitido-na-sessao', v21: novas }
    const aviso = montarAviso({ ...inicial, q17, recusadas: novas })
    if (aviso) linhas.push(aviso)
  }
  if (naTrava.length > 0) {
    compatibilidade.recusadasNaTrava = naTrava.map((r) => ({ ...r }))
    const operacoes = (motivo) => [...new Set(naTrava.filter((r) => r.motivo === motivo).map((r) => r.operacao))]
    const trocadas = operacoes('raiz-trocada')
    const divergentes = operacoes('raiz-divergente')
    const partes = ['Omni:']
    if (trocadas.length > 0) partes.push(`a raiz instalada mudou durante a operação; não executei: ${trocadas.join(', ')} (conferido dentro da trava).`)
    if (divergentes.length > 0) partes.push(`com a raiz divergente, a trava também recusou: ${divergentes.join(', ')}.`)
    partes.push('Elas ficam para uma sessão aberta na raiz instalada; nada foi reiniciado.')
    linhas.push(partes.join(' '))
  }
  return linhas.length > 0 ? { systemMessage: linhas.join(' '), compatibilidade } : { compatibilidade }
}
