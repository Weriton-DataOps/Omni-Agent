// EN1.7 · O hook consulta o manifesto de compatibilidade (EN0.8) antes de eval, release e migração
// (r34: AC11, P1-1, V21 na parte do hook, D6). A raiz carregada é a deste código; a instalada é a que
// o atual.json da instalação aponta (scripts/omni-instalar.ps1: só sha e versão), e o manifesto dela
// vem da própria raiz instalada (versoes/<sha>/runtime/compatibilidade-raiz.mjs). Se não der para
// ler esse manifesto, a divergência fica indeterminada e fecha: o incompatível não roda.
// Nunca reinicia nada: só decide o que roda, o que não roda e o aviso que acompanha.
//
// Só vale para hooks desta release em diante: uma sessão presa numa raiz anterior roda o código
// antigo, que não tem esta consulta (decisão DP1).
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { BANCOS } from './casa/esquemas.mjs'
import { SHA_GIT, classificarOperacao, manifestoDaRaiz, validarManifesto } from './fundacao/compatibilidade.mjs'

export const RAIZ_DESTE_CODIGO = dirname(dirname(fileURLToPath(import.meta.url)))
export const MODULO_DO_MANIFESTO = 'runtime/compatibilidade-raiz.mjs'
export const OPERACAO_MIGRACAO = 'casa.migrar-banco-ao-abrir'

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
  if (!base) return { carregado, atual: null }
  let atual = null
  try {
    const lido = JSON.parse((await readFile(join(base, 'versoes', 'atual.json'), 'utf8')).replace(/^\uFEFF/, ''))
    atual = { versao: lido?.versao, sha: lido?.sha }
  } catch {
    return { carregado, atual: null }
  }
  const manifesto = await manifestoDaInstalada(base, atual)
  if (manifesto) atual.manifesto = manifesto
  return { carregado, atual }
}

function texto(valor) {
  return typeof valor === 'string' && valor ? valor : 'desconhecida'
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
  const pedeReinicio = recusadas.some((id) => decisoes[id].decisao === 'recusar-e-pedir-reinicio')
  const aviso = [
    `Omni: este hook roda a raiz ${carregada} e a instalada é ${instalada} (divergência: ${primeira.divergencia}).`,
    recusadas.length > 0
      ? `Não executei: ${recusadas.join(', ')}.`
      : 'Só rodaram operações compatíveis.',
    pedeReinicio || recusadas.length > 0
      ? 'Elas ficam para uma sessão aberta na raiz instalada; nada foi reiniciado.'
      : 'Nada foi reiniciado.'
  ].join(' ')
  return {
    pode,
    decisoes,
    recusadas,
    saida: {
      systemMessage: aviso,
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
