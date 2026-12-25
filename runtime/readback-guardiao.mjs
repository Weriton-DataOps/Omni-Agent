// EN4.3 · Guardião global versionado e no readback por raiz (r35; V20).
//
// O PreToolUse global da máquina é um arquivo fora do repo (na pasta de hooks do Claude no home), e o
// settings do usuário também lê scripts/omni-trava-guarda.mjs direto do checkout. Este módulo só lê:
// para cada artefato de guarda, em cada uma das quatro raízes (hooks globais, checkout, raiz instalada
// da release em versoes/<sha> e cache do plugin), devolve caminho, se existe, tamanho, sha256 calculado
// na hora e a versão quando o arquivo traz o carimbo VERSAO_GUARDIAO. Nunca devolve nem copia o conteúdo.
//
// Divergência acusada: o guardião global diferente do runtime/guardiao.mjs da raiz instalada; a
// trava-guarda do checkout diferente da instalada; o cache diferente da instalada. Erro de leitura ou raiz
// desconhecida vira estado 'aviso': a função nunca lança e não grava nada.
//
// A troca do guardião vivo é classe D, do proprietário, nunca automática. O runtime/guardiao.mjs
// versionado fica só preparado na release (ativo só quando o guardião global for byte a byte ele). Se
// os dois divergem, a troca fica bloqueada por equivalência não provada: o vivo pode ter restrições que o
// versionado não tem, e trocar nunca pode afrouxar. Nenhum código daqui troca o hook global ou o settings.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { baseDaInstalacao } from './compatibilidade-raiz.mjs'

export const CAMINHO_GUARDIAO_GLOBAL = Object.freeze(['.claude', 'hooks', 'omni-guardiao.mjs'])
export const TROCA_DO_GUARDIAO = Object.freeze({ classe: 'D', dono: 'proprietario', automatica: false })
export const TROCA_BLOQUEADA = 'equivalencia-nao-provada'

const GUARDIAO_VERSIONADO = Object.freeze(['runtime', 'guardiao.mjs'])
const TRAVA_GUARDA = Object.freeze(['scripts', 'omni-trava-guarda.mjs'])
const CARIMBO = /^export const VERSAO_GUARDIAO\s*=\s*['"](\d+\.\d+\.\d+)['"]/m
// Mesmo formato do sha das pastas versoes/<sha> (40 hex minúsculos). Fica aqui para este módulo não
// importar a fundação (o G0 só aceita os aplicadores declarados).
const SHA_GIT = /^[0-9a-f]{40}$/

// Uma leitura por artefato e raiz. A ordem é a dos itens no resultado.
const ARTEFATOS = Object.freeze([
  { id: 'guardiao-global', raiz: 'global', pasta: 'home', partes: CAMINHO_GUARDIAO_GLOBAL },
  { id: 'guardiao-versionado', raiz: 'instalada', pasta: 'raizInstalada', partes: GUARDIAO_VERSIONADO },
  { id: 'trava-guarda', raiz: 'checkout', pasta: 'checkout', partes: TRAVA_GUARDA },
  { id: 'trava-guarda', raiz: 'instalada', pasta: 'raizInstalada', partes: TRAVA_GUARDA },
  { id: 'guardiao-versionado', raiz: 'cache', pasta: 'raizCache', partes: GUARDIAO_VERSIONADO },
  { id: 'trava-guarda', raiz: 'cache', pasta: 'raizCache', partes: TRAVA_GUARDA }
])

// [divergência, item A, item B]: A e B precisam ser o mesmo arquivo.
const COMPARACOES = Object.freeze([
  ['guardiao-global-x-versionado-instalado', ['guardiao-global', 'global'], ['guardiao-versionado', 'instalada']],
  ['trava-guarda-checkout-x-instalada', ['trava-guarda', 'checkout'], ['trava-guarda', 'instalada']],
  ['cache-x-instalada:guardiao-versionado', ['guardiao-versionado', 'cache'], ['guardiao-versionado', 'instalada']],
  ['cache-x-instalada:trava-guarda', ['trava-guarda', 'cache'], ['trava-guarda', 'instalada']]
])

function texto(valor) {
  return typeof valor === 'string' && valor.length > 0 ? valor : null
}

function mesmoCaminho(a, b) {
  if (!a || !b) return false
  const [x, y] = [resolve(a), resolve(b)]
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

function codigoDoErro(erro) {
  const codigo = erro?.code
  return typeof codigo === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(codigo) ? codigo : 'erro-de-leitura'
}

async function lerItem({ id, raiz, pasta, partes }, raizes, lerArquivo) {
  const base = texto(raizes[pasta])
  const vazio = { id, raiz, caminho: null, existe: null, tamanho: null, sha256: null, versao: null }
  if (!base) return { item: vazio, aviso: { item: id, raiz, codigo: 'raiz-desconhecida' } }
  const caminho = join(base, ...partes)
  try {
    const lido = await lerArquivo(caminho)
    const bytes = Buffer.isBuffer(lido) ? lido : Buffer.from(String(lido ?? ''), 'utf8')
    return {
      item: {
        id, raiz, caminho, existe: true, tamanho: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        versao: CARIMBO.exec(bytes.toString('utf8'))?.[1] ?? null
      }
    }
  } catch (erro) {
    if (erro?.code === 'ENOENT' || erro?.code === 'ENOTDIR') return { item: { ...vazio, caminho, existe: false } }
    return { item: { ...vazio, caminho }, aviso: { item: id, raiz, codigo: codigoDoErro(erro) } }
  }
}

// 'igual' | 'divergente' | 'indeterminado'. Os dois ausentes contam como iguais.
function comparar(a, b) {
  if (!a || !b || a.existe === null || b.existe === null) return 'indeterminado'
  if (!a.existe && !b.existe) return 'igual'
  return a.existe && b.existe && a.sha256 === b.sha256 ? 'igual' : 'divergente'
}

/** Resultado de aviso para quem não conseguiu nem montar o readback. */
export function readbackDeFalha(codigo = 'erro-interno') {
  return {
    schemaVersion: 1, estado: 'aviso', versaoPreparada: null, preparado: false, ativo: false,
    trocaBloqueada: null, cacheEhInstalada: false, divergencias: [],
    avisos: [{ item: 'readback', raiz: null, codigo }], itens: [], troca: { ...TROCA_DO_GUARDIAO }
  }
}

/**
 * Readback por raiz dos artefatos de guarda. `raizes`: { home, checkout, raizInstalada, raizCache }
 * (caminhos absolutos; ausente = raiz desconhecida). `lerArquivo` é injetável e só é chamado para ler.
 * Nunca lança, nunca grava, nunca devolve conteúdo.
 */
export async function lerReadbackGuardiao(raizes, { lerArquivo = readFile } = {}) {
  try {
    const r = raizes && typeof raizes === 'object' ? raizes : {}
    const cacheEhInstalada = mesmoCaminho(texto(r.raizCache), texto(r.raizInstalada))
    const itens = []
    const avisos = []
    for (const artefato of ARTEFATOS) {
      if (cacheEhInstalada && artefato.raiz === 'cache') continue
      const { item, aviso } = await lerItem(artefato, r, lerArquivo)
      itens.push(item)
      if (aviso) avisos.push(aviso)
    }
    const achar = ([id, raiz]) => itens.find((i) => i.id === id && i.raiz === raiz)
    const divergencias = []
    let indeterminado = false
    for (const [nome, a, b] of COMPARACOES) {
      if (cacheEhInstalada && nome.startsWith('cache-')) continue
      const resultado = comparar(achar(a), achar(b))
      if (resultado === 'divergente') divergencias.push(nome)
      if (resultado === 'indeterminado') indeterminado = true
    }
    const global = achar(['guardiao-global', 'global'])
    const versionado = achar(['guardiao-versionado', 'instalada'])
    const preparado = versionado?.existe === true && versionado.versao !== null
    const ativo = preparado && global?.existe === true && global.sha256 === versionado.sha256
    return {
      schemaVersion: 1,
      estado: avisos.length > 0 || indeterminado ? 'aviso' : divergencias.length > 0 ? 'divergente' : 'igual',
      versaoPreparada: versionado?.versao ?? null,
      preparado,
      ativo,
      trocaBloqueada: preparado && !ativo ? TROCA_BLOQUEADA : null,
      cacheEhInstalada,
      divergencias,
      avisos,
      itens,
      troca: { ...TROCA_DO_GUARDIAO }
    }
  } catch {
    return readbackDeFalha()
  }
}

/**
 * As quatro raízes para o hook: home do env (USERPROFILE ou HOME), checkout (OMNI_CHECKOUT ou
 * Documents/Omni no home), raiz instalada (base da instalação + sha da identidade lida pela
 * compatibilidade, sem reler o atual.json) e cache (a raiz carregada pelo hook do plugin).
 */
export function raizesDoGuardiao(env, raizCarregada, compatibilidade) {
  const e = env && typeof env === 'object' ? env : {}
  const home = texto(e.USERPROFILE) ?? texto(e.HOME)
  const checkout = texto(e.OMNI_CHECKOUT) ?? (home ? join(home, 'Documents', 'Omni') : null)
  const sha = compatibilidade?.identidade?.sha ?? compatibilidade?.atual?.sha
  const base = baseDaInstalacao(e)
  const raizInstalada = base && typeof sha === 'string' && SHA_GIT.test(sha) ? join(base, 'versoes', sha) : null
  return { home, checkout, raizInstalada, raizCache: texto(raizCarregada) }
}

/** Uma linha para o diagnóstico, a partir do readback gravado na sessão carregada. */
export function resumirReadbackGuardiao(readback) {
  if (!readback || typeof readback !== 'object' || typeof readback.estado !== 'string') {
    return 'guardião: sem readback nesta sessão (o readback roda no SessionStart)'
  }
  const lista = (valor) => (Array.isArray(valor) ? valor : [])
  const partes = [
    `guardião: ${readback.estado}`,
    readback.preparado ? `versionado preparado ${readback.versaoPreparada}` : 'versionado sem versão preparada',
    `ativo: ${readback.ativo ? 'sim' : 'não'}`
  ]
  if (readback.trocaBloqueada) partes.push(`troca bloqueada (${readback.trocaBloqueada}): só o dono troca`)
  const divergencias = lista(readback.divergencias)
  if (divergencias.length > 0) partes.push(`divergências: ${divergencias.join(', ')}`)
  const avisos = lista(readback.avisos)
  if (avisos.length > 0) partes.push(`avisos: ${avisos.map((a) => `${a?.item}@${a?.raiz}:${a?.codigo}`).join(', ')}`)
  return partes.join('; ').replace(/\s+/g, ' ')
}
