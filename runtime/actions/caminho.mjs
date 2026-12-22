// O mesmo lugar tem mais de um nome: no Windows, o curto (8.3) e o longo, a caixa trocada, uma junção;
// em qualquer sistema, um link simbólico. real() devolve um nome só: o realpath nativo da parte do
// caminho que existe (com a caixa do disco), mais o resto como foi escrito, porque o relatório ou a
// pasta podem ainda não existir. Para comparar dois caminhos, os DOIS lados passam por canonico()
// (item 13, Q5).
import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

const NO_WINDOWS = process.platform === 'win32'

export function real(p) {
  let base = resolve(p)
  const resto = []
  for (;;) {
    try {
      const existe = realpathSync.native(base)
      return resto.length ? join(existe, ...resto) : existe
    } catch { /* não existe (ou não se lê): sobe um nível */ }
    const pai = dirname(base)
    if (pai === base) return resolve(p)
    resto.unshift(basename(base))
    base = pai
  }
}

export const canonico = (p) => (NO_WINDOWS ? real(p).toLowerCase() : real(p))

export const mesmoCaminho = (a, b) => canonico(a) === canonico(b)

export function dentro(filho, pai) {
  const a = canonico(filho)
  const b = canonico(pai)
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep)
}
