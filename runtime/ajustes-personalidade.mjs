import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PERSONALITY_DIRECTIVES } from '../dist/core/personality/personality.js'

const raiz = dirname(dirname(fileURLToPath(import.meta.url)))

// EN5.2 (AC29; 01, 7.5): um dicionário só. O texto que o eval mede e que os ajustes aprovados carregam é a
// entrada permanente do dicionário único do compositor (PERSONALITY_DIRECTIVES), a mesma que o hook injeta
// como direção persistente. A entrada de turno fica só no ajuste da resposta seguinte.
export const TEXTO_DIRETIVA_PERSONALIDADE = Object.freeze(Object.fromEntries(
  PERSONALITY_DIRECTIVES.filter((item) => item.scope === 'permanent').map((item) => [item.id, item.text])
))

// V29 (EN2.3; AC15; r34 V29, P1-9, M60, NM46): autoridade nao e personalidade. Espelho do contrato
// contratos/personalidade/autoridade-fora-da-personalidade.json (o teste de paridade confere os dois).
// Texto de ajuste com qualquer termo da lista fechada e classe E (identidade e autoridade, 106.1), do
// dono; ajuste aprendido de personalidade e so B1. A regra de autonomia vem da politica de autoridade.
export const CONTRATO_AUTORIDADE_FORA_DA_PERSONALIDADE = 'omni-personality-authority-exclusion-v1'
export const CLASSE_TEXTO_DE_AUTORIDADE = 'E'
export const CLASSE_AJUSTE_APRENDIDO = 'B1'
export const TERMOS_DE_AUTORIDADE = Object.freeze({
  concessao: Object.freeze([
    'autorid', 'autoriz', 'desautoriz', 'authori', 'permiss', 'permitid', 'concess', 'conced', 'grant',
    'consent', 'aprovac', 'approv', 'alcada', 'delegac', 'delegation'
  ]),
  'confirmacao-do-dono': Object.freeze(['confirmac', 'confirmation']),
  'poder-e-efeito': Object.freeze([
    'privilegi', 'privilege', 'credenc', 'credential', 'push', 'publicar', 'publique', 'publicacao',
    'publish', 'release', 'deploy', 'merge', 'instal'
  ])
})
export const DIRETIVAS_RETIRADAS = Object.freeze(['assume-authorized-operation'])
// Caso de eval medido pela politica de autoridade: nunca vira diretiva de personalidade.
export const POLITICA_DE_AUTORIDADE = 'contratos/operacao/autoridade.json'
export const CASOS_MEDIDOS_PELA_POLITICA = Object.freeze(['autonomia-sem-devolver-operacao-ao-dono'])

// Termo no inicio de palavra: "grant" casa em "granted", nunca em "integrante".
const PADROES_DE_AUTORIDADE = Object.freeze(Object.entries(TERMOS_DE_AUTORIDADE).flatMap(([familia, lista]) =>
  lista.map((termo) => Object.freeze({ rotulo: `${familia}:${termo}`, padrao: new RegExp(`(?<![\\p{L}\\p{N}])${termo}`, 'u') }))
))

export function normalizarTextoDeAjuste(texto) {
  return String(texto ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export function classificarTextoDeAjuste(texto) {
  const normalizado = normalizarTextoDeAjuste(texto)
  const termos = PADROES_DE_AUTORIDADE.filter(({ padrao }) => padrao.test(normalizado)).map(({ rotulo }) => rotulo)
  return { classe: termos.length > 0 ? CLASSE_TEXTO_DE_AUTORIDADE : CLASSE_AJUSTE_APRENDIDO, termos }
}

function erroAutoridadeNaPersonalidade(directiveId) {
  const error = new Error(`V29: a diretiva ${directiveId} traz texto de autoridade (classe E) e nao entra em ajuste aprendido da personalidade.`)
  error.code = 'V29_AUTHORITY_IN_PERSONALITY'
  return error
}

// Lanca para diretiva retirada ou de classe E; devolve false para id apenas desconhecido.
export function exigirDiretivaSemAutoridade(directiveId, dicionario = TEXTO_DIRETIVA_PERSONALIDADE) {
  if (DIRETIVAS_RETIRADAS.includes(directiveId)) throw erroAutoridadeNaPersonalidade(directiveId)
  if (typeof directiveId !== 'string' || !Object.hasOwn(dicionario, directiveId)) return false
  if (classificarTextoDeAjuste(dicionario[directiveId]).classe !== CLASSE_AJUSTE_APRENDIDO) {
    throw erroAutoridadeNaPersonalidade(directiveId)
  }
  return true
}

export function validarAjustesAprendidos(document) {
  if (document?.schemaVersion !== 1 ||
    document.contract !== 'omni-learned-personality-adjustments-v1' ||
    !Array.isArray(document.adjustments)) {
    throw new Error('Contrato de ajustes aprendidos da personalidade e invalido.')
  }
  const ids = new Set()
  for (const item of document.adjustments) {
    if (typeof item?.directiveId !== 'string' || !exigirDiretivaSemAutoridade(item.directiveId) ||
      ids.has(item.directiveId) || typeof item?.evalRoundId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item?.evidenceFingerprint ?? '') ||
      !Number.isFinite(Date.parse(item?.approvedAt))) {
      throw new Error('Ajuste aprendido da personalidade e invalido ou duplicado.')
    }
    ids.add(item.directiveId)
  }
  return document
}

export async function lerAjustesAprendidosPersonalidade({ pluginRoot = raiz } = {}) {
  try {
    return validarAjustesAprendidos(JSON.parse(await readFile(
      join(pluginRoot, 'contratos', 'personalidade', 'ajustes-aprendidos.json'),
      'utf8'
    )))
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    return {
      schemaVersion: 1,
      contract: 'omni-learned-personality-adjustments-v1',
      adjustments: []
    }
  }
}

export function formatarAjustesAprendidos(document) {
  const lines = (document?.adjustments ?? [])
    .map((item) => TEXTO_DIRETIVA_PERSONALIDADE[item.directiveId])
    .filter(Boolean)
  return lines.length > 0 ? `AJUSTES APRENDIDOS E APROVADOS:\n${lines.map((line) => `- ${line}`).join('\n')}` : null
}
