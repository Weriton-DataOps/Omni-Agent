// Identidade da raiz (versão e releaseFingerprint do contrato de integridade), lida uma vez por processo
// e por raiz. Fonte única do registro por turno (EN5.1) e do produtor do envelope (EN5.3): os dois no
// mesmo evento custam uma leitura só. Leitura que falha não fica em cache e lança; quem chama decide
// se degrada.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const identidades = new Map()

export function lerIdentidadeDaRaiz(raiz) {
  if (identidades.has(raiz)) return identidades.get(raiz)
  const identity = JSON.parse(readFileSync(join(raiz, 'contratos', 'atualizacao', 'integridade.json'), 'utf8'))?.identity ?? {}
  const identidade = Object.freeze({ version: identity.version, fingerprint: identity.releaseFingerprint })
  identidades.set(raiz, identidade)
  return identidade
}
