// Fundação comum do G0 (r34, RI.4 lote 0): ajudantes dos validadores puros dos contratos de
// fundação. Sem I/O, sem relógio, sem estado global: cada função recebe o valor e devolve o veredito.
// Nenhum hook, servir ou rotina importa estes módulos no G0; quem passa a consumi-los é a EN dona
// de cada comportamento (G1 em diante).

export const SHA256_HEX = /^[a-f0-9]{64}$/
export const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
export const SEM_ESPACO = /^\S+$/
export const MAQUINA = /^[a-z0-9][a-z0-9._-]{0,252}$/
const INSTANTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

export function ehObjeto(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor)
}

export function criarColetor() {
  const erros = []
  return {
    erros,
    erro(caminho, problema) {
      erros.push(`${caminho}: ${problema}`)
    }
  }
}

export function resultado(coletor) {
  return Object.freeze({ ok: coletor.erros.length === 0, erros: Object.freeze([...coletor.erros]) })
}

// Confere o objeto e as chaves. Devolve false quando o valor nem é objeto (os campos não são lidos).
// Campo ausente é anotado uma vez só, aqui, pelo pai; os conferentes de campo ignoram undefined.
export function conferirObjeto(valor, caminho, coletor, { obrigatorias = [], opcionais = [] } = {}) {
  if (valor === undefined) return false
  if (!ehObjeto(valor)) {
    coletor.erro(caminho, 'precisa ser um objeto')
    return false
  }
  const permitidas = new Set([...obrigatorias, ...opcionais])
  for (const chave of obrigatorias) {
    if (!Object.hasOwn(valor, chave)) coletor.erro(`${caminho}.${chave}`, 'ausente')
  }
  for (const chave of Object.keys(valor)) {
    if (!permitidas.has(chave)) coletor.erro(`${caminho}.${chave}`, 'fora do contrato')
  }
  return true
}

export function conferirConstante(valor, caminho, coletor, esperado) {
  if (valor === undefined) return
  if (valor !== esperado) coletor.erro(caminho, `precisa ser ${JSON.stringify(esperado)}`)
}

export function conferirTexto(valor, caminho, coletor, { minimo = 1, maximo = 300, padrao = null, nulo = false } = {}) {
  if (valor === undefined || (valor === null && nulo)) return
  if (typeof valor !== 'string') {
    coletor.erro(caminho, nulo ? 'precisa ser texto ou null' : 'precisa ser texto')
    return
  }
  if (valor.length < minimo || valor.length > maximo) {
    coletor.erro(caminho, `tamanho fora de ${minimo}..${maximo}`)
    return
  }
  if (padrao && !padrao.test(valor)) coletor.erro(caminho, 'formato inválido')
}

export function conferirInteiro(valor, caminho, coletor, { minimo = 0, maximo = Number.MAX_SAFE_INTEGER } = {}) {
  if (valor === undefined) return
  if (!Number.isSafeInteger(valor) || valor < minimo || valor > maximo) {
    coletor.erro(caminho, `precisa ser inteiro em ${minimo}..${maximo}`)
  }
}

export function conferirLogico(valor, caminho, coletor) {
  if (valor === undefined) return
  if (typeof valor !== 'boolean') coletor.erro(caminho, 'precisa ser true ou false')
}

export function conferirEnum(valor, caminho, coletor, valores, { nulo = false } = {}) {
  if (valor === undefined || (valor === null && nulo)) return
  if (!valores.includes(valor)) coletor.erro(caminho, `precisa ser um de ${valores.join(', ')}`)
}

export function conferirInstante(valor, caminho, coletor, { nulo = false } = {}) {
  if (valor === undefined || (valor === null && nulo)) return
  if (typeof valor !== 'string' || !INSTANTE.test(valor) || !Number.isFinite(Date.parse(valor))) {
    coletor.erro(caminho, 'precisa ser instante ISO 8601 com fuso')
  }
}

export function conferirLista(valor, caminho, coletor, { minimo = 0, maximo = 50 } = {}) {
  if (valor === undefined) return false
  if (!Array.isArray(valor)) {
    coletor.erro(caminho, 'precisa ser lista')
    return false
  }
  if (valor.length < minimo || valor.length > maximo) {
    coletor.erro(caminho, `quantidade fora de ${minimo}..${maximo}`)
    return false
  }
  return true
}

export function congelar(valor) {
  if (valor && typeof valor === 'object' && !Object.isFrozen(valor)) {
    Object.freeze(valor)
    for (const item of Object.values(valor)) congelar(item)
  }
  return valor
}
