// Varredura de privacidade do repositório público. Genérica: não carrega nenhum termo real. A lista de termos
// e as exceções que tratam de dado real vêm de arquivos LOCAIS, fora do repositório, na mesma pasta (padrão:
// %LOCALAPPDATA%/omni/privacidade/termos.txt, ou OMNI_PRIVACIDADE_TERMOS). Sem lista, valem só os padrões
// genéricos: perfil de usuário do Windows com nome fora da lista sintética e IP de rede privada.
//
// A saída nunca mostra o valor achado: cada achado é arquivo, linha e classe (lista#N, perfil,
// perfil-codificado ou ip-privado). Arquivo cujo NOME tem achado aparece só como "entrada N".
//
// Exceção é CONCRETA: aponta uma ocorrência já justificada pela linha inteira (sem \r e sem espaço nas
// pontas). Qualquer mudança na linha invalida a exceção; ocorrência nova do mesmo tipo no mesmo arquivo não
// casa com nada e falha; exceção que não casa com nada é obsoleta e falha. Há duas camadas:
//   - local (na lista): digital = HMAC-SHA256 da linha com a chave local (chave.hmac na mesma pasta, ou
//     OMNI_PRIVACIDADE_CHAVE), 32 hexadecimais. É a única que pode tratar de linha com dado real, e nunca sai
//     da máquina.
//   - pública (scripts/privacidade-excecoes.json): ancora = SHA-256 da linha, 32 hexadecimais. Só para classe
//     genérica em linha comprovadamente sintética (faixa de exemplo, teste de terceiro), que já é pública;
//     âncora pública casada com linha que tem termo da lista é erro.
//
// Formato da lista local, uma entrada por linha (# comenta):
//   termo: <palavras>
//   excecao: <arquivo>[:<linha>] | <termo da lista ou classe genérica> | <digital> | <motivo>
//
// uso: node scripts/privacidade-varrer.mjs [--termos <arquivo>] [--sem-lista]
//        varre os arquivos rastreados (git ls-files) da raiz atual; sai 1 com achado fora de exceção.
//      node scripts/privacidade-varrer.mjs --digitais [--termos <arquivo>]
//        lista arquivo:linha, classe, digital local e âncora pública de cada achado, sem o valor.
//      node scripts/privacidade-varrer.mjs --criar-chave
//        cria a chave local se ela não existe (nunca a mostra).

import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CLASSES_GENERICAS = Object.freeze(['perfil', 'perfil-codificado', 'ip-privado'])
export const NOMES_SINTETICOS = Object.freeze(new Set(['x', 'alguem', 'usuario', 'pessoa', 'public', 'default']))
const HEX32 = /^[0-9a-f]{32}$/

const PERFIL = /[a-z]:[\\/]+users[\\/]+([^\\/\s'"`<>$%{}()]+)/gi
const PERFIL_CODIFICADO = /\b[a-z]--users-([a-z0-9]+)-/gi
const IP_PRIVADO = /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?![\d.]*\d)/

export function normalizar(texto) {
  return String(texto ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim()
}

const linhaCanonica = (linha) => String(linha).replace(/\r$/, '').trim()
export const digitalDaLinha = (chave, linha) => createHmac('sha256', chave).update(linhaCanonica(linha)).digest('hex').slice(0, 32)
export const ancoraDaLinha = (linha) => createHash('sha256').update(linhaCanonica(linha)).digest('hex').slice(0, 32)

function localPadrao(env, nome) {
  const base = env.LOCALAPPDATA || (env.HOME ? join(env.HOME, '.local', 'share') : '')
  return base ? join(base, 'omni', 'privacidade', nome) : ''
}

export const caminhoPadraoDaLista = (env = process.env) => env.OMNI_PRIVACIDADE_TERMOS || localPadrao(env, 'termos.txt')
export const caminhoPadraoDaChave = (env = process.env) => env.OMNI_PRIVACIDADE_CHAVE || localPadrao(env, 'chave.hmac')

// Sem arquivo de chave devolve null; chave ilegível é erro.
export function lerChave(caminho) {
  if (!caminho || !existsSync(caminho)) return null
  const hex = readFileSync(caminho, 'utf8').trim()
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('chave local da varredura ilegível')
  return Buffer.from(hex, 'hex')
}

export function criarChave(caminho) {
  if (!caminho) throw new Error('sem pasta local para a chave')
  if (existsSync(caminho)) return false
  mkdirSync(dirname(caminho), { recursive: true })
  writeFileSync(caminho, randomBytes(32).toString('hex'), { flag: 'wx' })
  return true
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
    const [onde, alvo, digital, motivo] = excecao[1].split('|').map((parte) => parte.trim())
    if (!HEX32.test(digital ?? '')) throw new Error(`digital inválida na linha ${i + 1} da lista local`)
    if (!onde || !motivo) throw new Error(`exceção incompleta na linha ${i + 1} da lista local`)
    const [, arquivo, numero] = /^(.*?)(?::(\d+))?$/.exec(onde.replace(/\\/g, '/'))
    pendentes.push({ origem: i + 1, arquivo, linha: numero ? Number(numero) : undefined, alvo, digital, motivo })
  })
  const excecoes = pendentes.map((p) => {
    const classe = CLASSES_GENERICAS.includes(p.alvo)
      ? p.alvo
      : termos.find((t) => t.palavras.join(' ') === normalizar(p.alvo))?.id
    if (!classe) throw new Error(`exceção da linha ${p.origem} cita termo ou classe desconhecida`)
    return { arquivo: p.arquivo, linha: p.linha, classe, digital: p.digital, motivo: p.motivo }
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
    let igual = true
    for (let j = 0; j < n && igual; j++) igual = palavras[i + j] === termo.palavras[j]
    if (igual) return true
  }
  return false
}

// Classes achadas num texto de uma linha (sem o valor).
export function classesDaLinha(linha, termos = []) {
  const classes = new Set()
  const leituras = termos.length ? palavrasDe(linha) : []
  for (const termo of termos) if (leituras.some((palavras) => contem(palavras, termo))) classes.add(termo.id)
  for (const m of linha.matchAll(PERFIL)) if (!NOMES_SINTETICOS.has(m[1].toLowerCase())) classes.add('perfil')
  for (const m of linha.matchAll(PERFIL_CODIFICADO)) if (!NOMES_SINTETICOS.has(m[1].toLowerCase())) classes.add('perfil-codificado')
  if (IP_PRIVADO.test(linha)) classes.add('ip-privado')
  return classes
}

// Cada achado leva a âncora pública da linha e, com a chave, a digital local. Nunca o texto.
export function varrerTexto({ arquivo, texto, termos = [], chave = null }) {
  const achados = []
  String(texto ?? '').split('\n').forEach((linha, indice) => {
    const classes = classesDaLinha(linha, termos)
    if (!classes.size) return
    const marcas = { ancora: ancoraDaLinha(linha), ...(chave ? { digital: digitalDaLinha(chave, linha) } : {}) }
    for (const classe of classes) achados.push({ arquivo, linha: indice + 1, classe, ...marcas })
  })
  return achados
}

// Nomes de arquivo também são publicados: achado no nome sai como "entrada N", sem o nome.
export function varrerNomes(nomes, termos = []) {
  const achados = []
  nomes.forEach((nome, i) => { for (const classe of classesDaLinha(nome, termos)) achados.push({ entrada: i + 1, classe }) })
  return achados
}

// ler(arquivo) devolve um Buffer. Falha de leitura de arquivo rastreado é erro, nunca arquivo pulado.
export function varrerArquivos({ arquivos, ler, termos = [], chave = null }) {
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
    achados.push(...varrerTexto({ arquivo, texto: bruto.toString('utf8'), termos, chave }))
  }
  return { achados, binarios }
}

const marcaDaExcecao = (e) => (e.digital ? `d:${e.digital}` : `a:${e.ancora}`)
const marcasDoAchado = (a) => [a.digital && `d:${a.digital}`, `a:${a.ancora}`].filter(Boolean)
const chaveDe = (arquivo, classe, marca) => `${arquivo}\u0000${classe}\u0000${marca}`

export function exigirChave(excecoes, chave) {
  if (!chave && excecoes.some((e) => e.digital)) throw new Error('há exceção local e falta a chave local da varredura (use --criar-chave ou OMNI_PRIVACIDADE_CHAVE)')
}

// Para a varredura commit a commit: a linha incluída só passa se é a mesma linha de uma exceção.
export function indiceDeExcecoes(excecoes) {
  const indice = new Set(excecoes.map((e) => chaveDe(e.arquivo, e.classe, marcaDaExcecao(e))))
  return (achado) => marcasDoAchado(achado).some((m) => indice.has(chaveDe(achado.arquivo, achado.classe, m)))
}

// Cada exceção cobre UMA ocorrência. Âncora pública casada com linha que tem termo da lista é erro: ela
// seria digital pública de uma linha com dado real.
export function aplicarExcecoes(achados, excecoes = []) {
  const livres = new Map()
  for (const e of excecoes) {
    const k = chaveDe(e.arquivo, e.classe, marcaDaExcecao(e))
    if (!livres.has(k)) livres.set(k, [])
    livres.get(k).push(e)
  }
  const comLista = new Set(achados.filter((a) => a.classe.startsWith('lista#')).map((a) => `${a.arquivo}:${a.linha}`))
  const fora = []
  const ancorasEmLinhaComTermo = []
  for (const achado of achados) {
    const marca = marcasDoAchado(achado).find((m) => livres.get(chaveDe(achado.arquivo, achado.classe, m))?.length)
    if (!marca) { fora.push(achado); continue }
    livres.get(chaveDe(achado.arquivo, achado.classe, marca)).shift()
    if (marca.startsWith('a:') && comLista.has(`${achado.arquivo}:${achado.linha}`)) ancorasEmLinhaComTermo.push(achado)
  }
  const obsoletas = [...livres.values()].flat()
  return { ok: !fora.length && !obsoletas.length && !ancorasEmLinhaComTermo.length, fora, obsoletas, ancorasEmLinhaComTermo }
}

export const formatarAchado = (achado) => `${achado.arquivo}:${achado.linha} ${achado.classe}`

export function relatar(resultado, escrever = (l) => console.log(l), prefixo = 'árvore: ') {
  for (const a of resultado.fora) escrever(`${prefixo}sem exceção  ${formatarAchado(a)}`)
  for (const e of resultado.obsoletas) escrever(`${prefixo}exceção obsoleta  ${e.arquivo}${e.linha ? `:${e.linha}` : ''} ${e.classe}`)
  for (const a of resultado.ancorasEmLinhaComTermo ?? []) escrever(`${prefixo}âncora pública em linha com termo da lista  ${formatarAchado(a)}`)
  for (const n of resultado.nomes ?? []) escrever(`${prefixo}nome de arquivo  entrada ${n.entrada} ${n.classe}`)
}

const RAIZ = resolve(fileURLToPath(new URL('..', import.meta.url)))
export const caminhoDasExcecoesPublicas = (env = process.env) => env.OMNI_PRIVACIDADE_EXCECOES || join(RAIZ, 'scripts', 'privacidade-excecoes.json')

export function excecoesPublicas(arquivo = caminhoDasExcecoesPublicas()) {
  const lista = JSON.parse(readFileSync(arquivo, 'utf8')).excecoes
  for (const e of lista) {
    if (!CLASSES_GENERICAS.includes(e.classe)) throw new Error(`exceção pública só pode usar classe genérica: ${e.arquivo}`)
    if (e.digital !== undefined) throw new Error(`exceção pública não leva digital local: ${e.arquivo}`)
    if (!HEX32.test(e.ancora ?? '') || !e.motivo) throw new Error(`exceção pública incompleta: ${e.arquivo}`)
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

export function varrerRepositorio({ raiz, termos, excecoes, chave }) {
  exigirChave(excecoes, chave)
  const arquivos = rastreados(raiz)
  const { achados, binarios } = varrerArquivos({ arquivos, ler: (a) => readFileSync(join(raiz, a)), termos, chave })
  const nomes = varrerNomes(arquivos, termos)
  const r = aplicarExcecoes(achados, excecoes)
  return { ...r, ok: r.ok && !nomes.length, nomes, binarios, achados }
}

export function argumentos(argv) {
  const opcoes = { termos: '', semLista: false, base: '', digitais: false, criarChave: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--termos') opcoes.termos = argv[++i] ?? ''
    else if (argv[i] === '--sem-lista') opcoes.semLista = true
    else if (argv[i] === '--base') opcoes.base = argv[++i] ?? ''
    else if (argv[i] === '--digitais') opcoes.digitais = true
    else if (argv[i] === '--criar-chave') opcoes.criarChave = true
    else throw new Error(`argumento desconhecido: ${argv[i]}`)
  }
  return opcoes
}

export function carregarTudo(opcoes) {
  const lista = carregarLista({ caminho: opcoes.termos || caminhoPadraoDaLista(), semLista: opcoes.semLista })
  const excecoes = [...excecoesPublicas(), ...lista.excecoes]
  const chave = lerChave(caminhoPadraoDaChave())
  exigirChave(excecoes, chave)
  return { termos: lista.termos, excecoes, chave }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opcoes = argumentos(process.argv.slice(2))
    if (opcoes.criarChave) {
      console.log(criarChave(caminhoPadraoDaChave()) ? 'chave local criada' : 'chave local já existe; nada mudou')
    } else {
      const { termos, excecoes, chave } = carregarTudo(opcoes)
      const raiz = process.cwd()
      if (opcoes.digitais) {
        const { achados } = varrerArquivos({ arquivos: rastreados(raiz), ler: (a) => readFileSync(join(raiz, a)), termos, chave })
        for (const a of achados) console.log(`${formatarAchado(a)} ${a.digital ?? '-'} ${a.ancora}`)
      } else {
        const r = varrerRepositorio({ raiz, termos, excecoes, chave })
        relatar(r)
        console.log(`varredura: ${r.achados.length} achados, ${r.fora.length} sem exceção, ${r.obsoletas.length} exceções obsoletas, ${r.ancorasEmLinhaComTermo.length} âncoras públicas em linha com termo, ${r.nomes.length} nomes de arquivo, ${r.binarios.length} binários não lidos`)
        process.exitCode = r.ok ? 0 : 1
      }
    }
  } catch (erro) {
    console.error(`varredura interrompida: ${erro.message}`)
    process.exitCode = 2
  }
}
