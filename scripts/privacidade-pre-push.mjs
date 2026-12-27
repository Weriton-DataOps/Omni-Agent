// Portão de privacidade antes do push, com a lista LOCAL de termos (nunca versionada). O push publica todo o
// histórico novo, então o portão olha:
//   1. a árvore rastreada final, com as exceções concretas (a árvore precisa estar limpa: o que se varre é o
//      que vai no commit), inclusive os nomes de arquivo;
//   2. CADA commit ainda não publicado (o que HEAD tem e nenhum ramo do remoto origin tem), um a um:
//      - as linhas que o commit inclui (contra o pai; num merge, só o que é novo contra todos os pais). Linha
//        incluída com achado só passa se é a mesma linha de uma exceção concreta, no mesmo arquivo e classe;
//        o que entra num commit e sai no seguinte também falha, no commit que incluiu;
//      - os nomes de arquivo acrescentados, renomeados ou copiados;
//      - a mensagem do commit. Nome e mensagem não têm exceção.
// Imprime só arquivo:linha e classe (nome de arquivo como "entrada N"), nunca o valor. Sai 0 limpo, 1 com
// achado, 2 se não deu para varrer. Não instala hook: roda-se à mão antes do push.
//
// uso: node scripts/privacidade-pre-push.mjs [--base <ref>] [--termos <arquivo>] [--sem-lista]
//   sem --base, os commits são `git rev-list HEAD --not --remotes=origin`; com --base, <ref>..HEAD.

import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  argumentos,
  carregarTudo,
  formatarAchado,
  indiceDeExcecoes,
  relatar,
  varrerNomes,
  varrerRepositorio,
  varrerTexto
} from './privacidade-varrer.mjs'

const git = (raiz, args, input) => execFileSync('git', ['-C', raiz, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 1 << 28, input })

const semAspas = (caminho) => (caminho.startsWith('"') && caminho.endsWith('"') ? JSON.parse(caminho) : caminho)

// Linhas acrescentadas por arquivo, com o número da linha no arquivo novo.
export function linhasAcrescentadas(diff) {
  const porArquivo = new Map()
  let arquivo = null
  let linha = 0
  for (const bruta of diff.split('\n')) {
    if (bruta.startsWith('+++ ')) { arquivo = bruta === '+++ /dev/null' ? null : semAspas(bruta.slice(4)).replace(/^b\//, ''); continue }
    const bloco = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(bruta)
    if (bloco) { linha = Number(bloco[1]); continue }
    if (!arquivo || bruta.startsWith('--- ')) continue
    if (bruta.startsWith('+')) {
      if (!porArquivo.has(arquivo)) porArquivo.set(arquivo, [])
      porArquivo.get(arquivo).push({ linha, texto: bruta.slice(1) })
      linha++
    } else if (!bruta.startsWith('-') && !bruta.startsWith('\\')) linha++
  }
  return porArquivo
}

// Nomes novos (A, e o destino de R e C) de `git diff --name-status -z`.
export function nomesNovos(saida) {
  const partes = saida.split('\0').filter((p) => p !== '')
  const novos = []
  for (let i = 0; i < partes.length;) {
    const status = partes[i]
    if (/^[RC]/.test(status)) { novos.push(partes[i + 2]); i += 3 } else { if (status === 'A') novos.push(partes[i + 1]); i += 2 }
  }
  return novos
}

function multiconjunto(itens) {
  const m = new Map()
  for (const item of itens) m.set(item, (m.get(item) ?? 0) + 1)
  return m
}

// Um commit: o que ele inclui contra cada pai; num merge, só conta o que é novo contra TODOS os pais.
function doCommit(raiz, sha, vazia) {
  const pais = git(raiz, ['log', '-1', '--format=%P', sha]).trim().split(/\s+/).filter(Boolean)
  const contra = pais.length ? pais : [vazia]
  const diffs = contra.map((pai) => linhasAcrescentadas(git(raiz, ['diff', '-U0', '-M', '--no-color', '--no-ext-diff', pai, sha])))
  const nomes = contra.map((pai) => nomesNovos(git(raiz, ['diff', '--name-status', '-z', '-M', '-C', '--no-ext-diff', pai, sha])))
  const outrosDiffs = diffs.slice(1).map((d) => new Map([...d].map(([arquivo, linhas]) => [arquivo, multiconjunto(linhas.map((l) => l.texto))])))
  const linhas = []
  for (const [arquivo, lista] of diffs[0]) {
    for (const l of lista) {
      if (outrosDiffs.every((d) => (d.get(arquivo)?.get(l.texto) ?? 0) > 0)) linhas.push({ arquivo, ...l })
    }
  }
  const outrosNomes = nomes.slice(1).map((n) => new Set(n))
  return { linhas, nomes: nomes[0].filter((n) => outrosNomes.every((s) => s.has(n))) }
}

export function commitsNaoPublicados(raiz, base) {
  const faixa = base ? [`${base}..HEAD`] : ['HEAD', '--not', '--remotes=origin']
  return git(raiz, ['rev-list', '--reverse', ...faixa]).split('\n').filter(Boolean)
}

export function portao({ raiz, base, termos, excecoes, chave }) {
  const sujo = git(raiz, ['status', '--porcelain'])
  if (sujo.trim()) throw new Error('árvore com mudança fora de commit: commite ou guarde antes de varrer')
  const arvore = varrerRepositorio({ raiz, termos, excecoes, chave })

  const justificada = indiceDeExcecoes(excecoes)
  const vazia = git(raiz, ['hash-object', '-t', 'tree', '--stdin'], '').trim()
  const commits = commitsNaoPublicados(raiz, base)
  const problemas = []
  for (const sha of commits) {
    const curto = sha.slice(0, 7)
    const { linhas, nomes } = doCommit(raiz, sha, vazia)
    for (const { arquivo, linha, texto } of linhas) {
      for (const achado of varrerTexto({ arquivo, texto, termos, chave })) {
        if (!justificada(achado)) problemas.push(`commit ${curto}: inclusão  ${formatarAchado({ ...achado, linha })}`)
      }
    }
    for (const n of varrerNomes(nomes, termos)) problemas.push(`commit ${curto}: nome de arquivo  entrada ${n.entrada} ${n.classe}`)
    const mensagem = git(raiz, ['log', '-1', '--format=%B', sha])
    for (const a of varrerTexto({ arquivo: '', texto: mensagem, termos })) problemas.push(`commit ${curto}: mensagem  linha ${a.linha} ${a.classe}`)
  }
  return { arvore, commits, problemas, ok: arvore.ok && !problemas.length }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const raiz = process.cwd()
    const opcoes = argumentos(process.argv.slice(2))
    const { termos, excecoes, chave } = carregarTudo(opcoes)
    const r = portao({ raiz, base: opcoes.base, termos, excecoes, chave })
    const daArvore = []
    relatar(r.arvore, (l) => daArvore.push(l))
    for (const l of [...daArvore, ...r.problemas]) console.log(l)
    const faixa = opcoes.base ? `${opcoes.base}..HEAD` : 'HEAD fora de origin'
    console.log(`portão de privacidade (${faixa}, ${r.commits.length} commits, ${termos.length} termos locais, ${excecoes.length} exceções): árvore ${daArvore.length} problemas, commits ${r.problemas.length} problemas, ${r.arvore.binarios.length} binários não lidos`)
    process.exitCode = r.ok ? 0 : 1
  } catch (erro) {
    console.error(`portão interrompido: ${erro.message}`)
    process.exitCode = 2
  }
}
