// Varredura de privacidade do repositório público. Genérica: não carrega nenhum termo real. A lista de termos
// e as exceções que citam termo vêm de um arquivo LOCAL, fora do repositório (padrão:
// %LOCALAPPDATA%/omni/privacidade/termos.txt, ou OMNI_PRIVACIDADE_TERMOS). Sem lista, valem só os padrões
// genéricos: perfil de usuário do Windows com nome fora da lista sintética e IP de rede privada.
//
// A saída nunca mostra o valor achado: cada achado é arquivo, linha e classe (lista#N, perfil,
// perfil-codificado ou ip-privado). O arquivo local não é credencial, mas também não é logado.
//
// Formato da lista local, uma entrada por linha (# comenta):
//   termo: <palavras>
//   excecao: <arquivo> | <termo da lista ou classe genérica> | <contagem máxima> | <motivo>
// A exceção vale só para aquele arquivo e aquela classe e até aquela contagem de linhas; uma linha nova
// no mesmo arquivo passa da contagem e falha, e exceção que não acha mais nada também falha.
//
// uso: node scripts/privacidade-varrer.mjs [--termos <arquivo>] [--sem-lista]
//   varre os arquivos rastreados (git ls-files) da raiz atual; sai 1 com achado fora de exceção.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CLASSES_GENERICAS = Object.freeze(['perfil', 'perfil-codificado', 'ip-privado'])
export const NOMES_SINTETICOS = Object.freeze(new Set(['x', 'alguem', 'usuario', 'pessoa', 'public', 'default']))

const PERFIL = /[a-z]:[\\/]+users[\\/]+([^\\/\s'"`<>$%{}()]+)/gi
const PERFIL_CODIFICADO = /\b[a-z]--users-([a-z0-9]+)-/gi
const IP_PRIVADO = /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?![\d.]*\d)/

export function normalizar(texto) {
  return String(texto ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim()
}

export function caminhoPadraoDaLista(env = process.env) {
  if (env.OMNI_PRIVACIDADE_TERMOS) return env.OMNI_PRIVACIDADE_TERMOS
  const base = env.LOCALAPPDATA || (env.HOME ? join(env.HOME, '.local', 'share') : '')
  return base ? join(base, 'omni', 'privacidade', 'termos.txt') : ''
}

export function lerListaLocal(texto) {
  const termos = []
  const pendentes = []
  String(texto ?? '').split(/\r?\n/).forEach((bruta, i) => {
    const linha = bruta.trim()
    if (!linha || linha.startsWith('#')) return
    const termo = /^termo:\s*(.+)$/i.exec(linha)
    if (termo) {
      const palavras = normalizar(termo[1])
      if (!palavras) throw new Error(`termo vazio na linha ${i + 1} da lista local`)
      termos.push({ id: `lista#${i + 1}`, palavras: palavras.split(' ') })
      return
    }
    const excecao = /^excecao:\s*(.+)$/i.exec(linha)
    if (!excecao) throw new Error(`linha ${i + 1} da lista local não é termo nem exceção`)
    const [arquivo, alvo, max, motivo] = excecao[1].split('|').map((parte) => parte.trim())
    if (!/^\d+$/.test(max ?? '') || Number(max) < 1) throw new Error(`contagem inválida na linha ${i + 1} da lista local`)
    if (!arquivo || !motivo) throw new Error(`exceção incompleta na linha ${i + 1} da lista local`)
    pendentes.push({ linha: i + 1, arquivo: arquivo.replace(/\\/g, '/'), alvo, max: Number(max), motivo })
  })
  const excecoes = pendentes.map((p) => {
    const classe = CLASSES_GENERICAS.includes(p.alvo)
      ? p.alvo
      : termos.find((t) => t.palavras.join(' ') === normalizar(p.alvo))?.id
    if (!classe) throw new Error(`exceção da linha ${p.linha} cita termo ou classe desconhecida`)
    return { arquivo: p.arquivo, classe, max: p.max, motivo: p.motivo }
  })
  return { termos, excecoes }
}

function palavrasDe(linha) {
  // duas leituras: a linha como está e a linha sem os escapes \b \d \s \w de expressão regular
  return [linha, linha.replace(/\\[bdsw]/gi, ' ')].map((forma) => normalizar(forma).split(' ').filter(Boolean))
}

function contem(palavras, termo) {
  const n = termo.palavras.length
  for (let i = 0; i + n <= palavras.length; i++) {
    if (palavras[i] !== termo.palavras[0]) continue
    let igual = true
    for (let j = 1; j < n && igual; j++) igual = palavras[i + j] === termo.palavras[j]
    if (igual) return true
  }
  return false
}

export function varrerTexto({ arquivo, texto, termos = [] }) {
  const achados = []
  String(texto ?? '').split('\n').forEach((linha, indice) => {
    const classes = new Set()
    const leituras = termos.length ? palavrasDe(linha) : []
    for (const termo of termos) if (leituras.some((palavras) => contem(palavras, termo))) classes.add(termo.id)
    for (const m of linha.matchAll(PERFIL)) if (!NOMES_SINTETICOS.has(m[1].toLowerCase())) classes.add('perfil')
    for (const m of linha.matchAll(PERFIL_CODIFICADO)) if (!NOMES_SINTETICOS.has(m[1].toLowerCase())) classes.add('perfil-codificado')
    if (IP_PRIVADO.test(linha)) classes.add('ip-privado')
    for (const classe of classes) achados.push({ arquivo, linha: indice + 1, classe })
  })
  return achados
}

// ler(arquivo) devolve um Buffer. Falha de leitura de arquivo rastreado é erro, nunca arquivo pulado.
export function varrerArquivos({ arquivos, ler, termos = [] }) {
  const achados = []
  const binarios = []
  for (const arquivo of arquivos) {
    let bruto
    try {
      bruto = ler(arquivo)
    } catch (erro) {
      throw new Error(`não consegui ler o arquivo rastreado ${arquivo} (${erro?.code ?? 'erro'})`)
    }
    if (bruto === null || bruto === undefined) throw new Error(`não consegui ler o arquivo rastreado ${arquivo} (vazio)`)
    if (bruto.includes(0)) { binarios.push(arquivo); continue }
    achados.push(...varrerTexto({ arquivo, texto: bruto.toString('utf8'), termos }))
  }
  return { achados, binarios }
}

export function aplicarExcecoes(achados, excecoes = []) {
  const chave = (arquivo, classe) => `${arquivo}\u0000${classe}`
  const porChave = new Map()
  for (const achado of achados) {
    const k = chave(achado.arquivo, achado.classe)
    if (!porChave.has(k)) porChave.set(k, [])
    porChave.get(k).push(achado)
  }
  const fora = []
  const excedidas = []
  const obsoletas = []
  const usadas = new Set()
  const excecaoDe = new Map(excecoes.map((e) => [chave(e.arquivo, e.classe), e]))
  for (const [k, lista] of porChave) {
    const excecao = excecaoDe.get(k)
    if (!excecao) { fora.push(...lista); continue }
    usadas.add(k)
    if (lista.length > excecao.max) excedidas.push({ arquivo: excecao.arquivo, classe: excecao.classe, max: excecao.max, encontradas: lista.length, achados: lista })
  }
  for (const [k, excecao] of excecaoDe) if (!usadas.has(k)) obsoletas.push({ arquivo: excecao.arquivo, classe: excecao.classe, max: excecao.max })
  return { ok: !fora.length && !excedidas.length && !obsoletas.length, fora, excedidas, obsoletas }
}

export function formatarAchado(achado) {
  return `${achado.arquivo}:${achado.linha} ${achado.classe}`
}

export function relatar(resultado, escrever = (l) => console.log(l)) {
  for (const a of resultado.fora) escrever(`fora de exceção  ${formatarAchado(a)}`)
  for (const e of resultado.excedidas) escrever(`passou da contagem  ${e.arquivo} ${e.classe}: ${e.encontradas} > ${e.max}`)
  for (const e of resultado.obsoletas) escrever(`exceção obsoleta  ${e.arquivo} ${e.classe}`)
}

const RAIZ = resolve(fileURLToPath(new URL('..', import.meta.url)))
export const ARQUIVO_EXCECOES_GENERICAS = join(RAIZ, 'scripts', 'privacidade-excecoes.json')

export function excecoesGenericas(arquivo = ARQUIVO_EXCECOES_GENERICAS) {
  const lista = JSON.parse(readFileSync(arquivo, 'utf8')).excecoes
  for (const e of lista) {
    if (!CLASSES_GENERICAS.includes(e.classe)) throw new Error(`exceção versionada só pode usar classe genérica: ${e.arquivo}`)
    if (!Number.isInteger(e.max) || e.max < 1 || !e.motivo) throw new Error(`exceção versionada incompleta: ${e.arquivo}`)
  }
  return lista
}

export function carregarLista({ caminho, semLista = false }) {
  if (semLista) return { termos: [], excecoes: [] }
  if (!caminho || !existsSync(caminho)) throw new Error('lista local de termos ausente (use --termos, OMNI_PRIVACIDADE_TERMOS ou --sem-lista)')
  return lerListaLocal(readFileSync(caminho, 'utf8'))
}

export function rastreados(raiz) {
  return execFileSync('git', ['-C', raiz, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean)
}

export function varrerRepositorio({ raiz, termos, excecoes }) {
  const { achados, binarios } = varrerArquivos({ arquivos: rastreados(raiz), ler: (a) => readFileSync(join(raiz, a)), termos })
  return { ...aplicarExcecoes(achados, excecoes), binarios, total: achados.length }
}

export function argumentos(argv) {
  const opcoes = { termos: '', semLista: false, base: '' }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--termos') opcoes.termos = argv[++i] ?? ''
    else if (argv[i] === '--sem-lista') opcoes.semLista = true
    else if (argv[i] === '--base') opcoes.base = argv[++i] ?? ''
    else throw new Error(`argumento desconhecido: ${argv[i]}`)
  }
  return opcoes
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opcoes = argumentos(process.argv.slice(2))
    const lista = carregarLista({ caminho: opcoes.termos || caminhoPadraoDaLista(), semLista: opcoes.semLista })
    const r = varrerRepositorio({ raiz: process.cwd(), termos: lista.termos, excecoes: [...excecoesGenericas(), ...lista.excecoes] })
    relatar(r)
    console.log(`varredura: ${r.total} achados, ${r.fora.length} fora de exceção, ${r.excedidas.length} contagens excedidas, ${r.obsoletas.length} exceções obsoletas, ${r.binarios.length} binários não lidos`)
    process.exitCode = r.ok ? 0 : 1
  } catch (erro) {
    console.error(`varredura interrompida: ${erro.message}`)
    process.exitCode = 2
  }
}
