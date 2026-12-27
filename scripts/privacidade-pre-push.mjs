// Portão de privacidade antes do push, com a lista LOCAL de termos (nunca versionada). Três passadas:
//   1. árvore rastreada inteira, com as exceções por arquivo, classe e contagem (a árvore precisa estar
//      limpa: o que se varre é o que vai no commit);
//   2. linhas acrescentadas em `git diff <base>..HEAD`: achado só passa em arquivo e classe com exceção,
//      cuja contagem a passada 1 já limita;
//   3. mensagens dos commits <base>..HEAD: nenhum achado passa.
// Imprime só arquivo:linha e classe, nunca o valor. Sai 0 limpo, 1 com achado, 2 se não deu para varrer.
// Não instala hook: roda-se à mão antes do push.
//
// uso: node scripts/privacidade-pre-push.mjs [--base <ref>] [--termos <arquivo>] [--sem-lista]
//   base padrão: o merge-base de HEAD com origin/main.

import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  argumentos,
  caminhoPadraoDaLista,
  carregarLista,
  excecoesGenericas,
  formatarAchado,
  relatar,
  varrerRepositorio,
  varrerTexto
} from './privacidade-varrer.mjs'

const git = (raiz, args) => execFileSync('git', ['-C', raiz, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 })

// Linhas acrescentadas por arquivo, com o número da linha no arquivo novo.
export function linhasAcrescentadas(diff) {
  const porArquivo = new Map()
  let arquivo = null
  let linha = 0
  for (const bruta of diff.split('\n')) {
    if (bruta.startsWith('+++ ')) { arquivo = bruta === '+++ /dev/null' ? null : bruta.slice(6); continue }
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

export function portao({ raiz, base, termos, excecoes }) {
  const sujo = git(raiz, ['status', '--porcelain'])
  if (sujo.trim()) throw new Error('árvore com mudança fora de commit: commite ou guarde antes de varrer')
  const arvore = varrerRepositorio({ raiz, termos, excecoes })

  const permitido = new Set(excecoes.map((e) => `${e.arquivo}\u0000${e.classe}`))
  const doDiff = []
  for (const [arquivo, linhas] of linhasAcrescentadas(git(raiz, ['diff', '-U0', '--no-color', '--no-ext-diff', `${base}..HEAD`]))) {
    for (const { linha, texto } of linhas) {
      for (const achado of varrerTexto({ arquivo, texto, termos })) {
        if (!permitido.has(`${arquivo}\u0000${achado.classe}`)) doDiff.push({ ...achado, linha })
      }
    }
  }

  const doLog = []
  for (const sha of git(raiz, ['rev-list', `${base}..HEAD`]).split('\n').filter(Boolean)) {
    const mensagem = git(raiz, ['log', '-1', '--format=%B', sha])
    doLog.push(...varrerTexto({ arquivo: `commit ${sha.slice(0, 7)}`, texto: mensagem, termos }))
  }
  return { arvore, doDiff, doLog, ok: arvore.ok && !doDiff.length && !doLog.length }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const raiz = process.cwd()
    const opcoes = argumentos(process.argv.slice(2))
    const base = opcoes.base || git(raiz, ['merge-base', 'HEAD', 'origin/main']).trim()
    const lista = carregarLista({ caminho: opcoes.termos || caminhoPadraoDaLista(), semLista: opcoes.semLista })
    const r = portao({ raiz, base, termos: lista.termos, excecoes: [...excecoesGenericas(), ...lista.excecoes] })
    relatar(r.arvore)
    for (const a of r.doDiff) console.log(`no diff  ${formatarAchado(a)}`)
    for (const a of r.doLog) console.log(`na mensagem  ${formatarAchado(a)}`)
    console.log(`portão de privacidade (base ${base.slice(0, 7)}, ${lista.termos.length} termos locais): árvore ${r.arvore.fora.length + r.arvore.excedidas.length + r.arvore.obsoletas.length} problemas, diff ${r.doDiff.length}, mensagens ${r.doLog.length}, ${r.arvore.binarios.length} binários não lidos`)
    process.exitCode = r.ok ? 0 : 1
  } catch (erro) {
    console.error(`portão interrompido: ${erro.message}`)
    process.exitCode = 2
  }
}
