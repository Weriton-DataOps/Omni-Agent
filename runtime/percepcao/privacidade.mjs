// EN5.3 · Privacidade antes de gravar (porta de percepção; P6 parcial). O envelope nunca leva texto
// cru: só a digital do conteúdo (semelhança, para a memória reforçar e a varredura cobrir) e IDs opacos.
import { createHash } from 'node:crypto'

/** Digital do conteúdo, com espaços normalizados; null sem texto. */
export function digitalDoTexto(valor) {
  const texto = typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim() : ''
  return texto ? createHash('sha256').update(texto, 'utf8').digest('hex') : null
}

export function sha256(valor) {
  return createHash('sha256').update(String(valor ?? ''), 'utf8').digest('hex')
}
