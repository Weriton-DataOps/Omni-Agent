// EN0.7 · Contrato do registro por turno: um produtor, uma guarda (r34: RI.1 P1-11; C30 do 03, 46 do
// 04, A8 do 09, V12 do 10). Um registro só por turno: ID do evento (02), raiz e versão carregadas,
// hash do contexto composto, IDs injetados com versão, natureza e motivo da seleção. Produtor: o
// compositor (01). Guarda: o omni.db (04). Consumidores: 08 e 09. Só por acréscimo. Sem conteúdo:
// nenhum texto de memória, prompt ou resposta entra aqui (A8, Q25).
//
// PURO: só valida. Nenhuma migração de banco e nenhuma gravação no G0; quem passa a produzir e
// guardar é o EN5.1.

import {
  MAQUINA,
  SEMVER,
  SEM_ESPACO,
  SHA256_HEX,
  conferirConstante,
  conferirEnum,
  conferirInstante,
  conferirInteiro,
  conferirLista,
  conferirLogico,
  conferirObjeto,
  conferirTexto,
  congelar,
  criarColetor,
  ehObjeto,
  resultado
} from './comum.mjs'

export const CONTRATO_REGISTRO_TURNO = 'omni-fundacao-registro-turno-v1'
export const PRODUTOR = 'compositor'
export const TIPOS_INJETADO = congelar(['memoria', 'licao', 'missao', 'decisao', 'regra', 'documento', 'bloco'])
// C30: contexto entregue no turno × evidência recuperável por ID. A recordação da resposta (o que só
// o histórico do host lembra) nunca é registrada como uma das duas.
export const NATUREZAS = congelar(['contexto-entregue', 'evidencia-recuperavel'])
export const MOTIVO = /^[a-z0-9]+(?:[:-][a-z0-9]+)*$/
export const MAXIMO_INJETADOS = 200

export const CAMPOS_REGISTRO = congelar([
  'schemaVersion', 'contract', 'eventoId', 'sessao', 'maquina', 'raiz', 'contexto', 'injetados', 'produtor', 'gravadoEm'
])
export const CAMPOS_CONTEXTO = congelar(['hash', 'caracteres', 'incluidos', 'compactados', 'omitidos', 'truncado'])
export const CAMPOS_INJETADO = congelar(['id', 'tipo', 'versao', 'natureza', 'motivo'])

const ID = { minimo: 1, maximo: 300, padrao: SEM_ESPACO }

function conferirIds(valor, caminho, coletor) {
  if (!conferirLista(valor, caminho, coletor, { maximo: MAXIMO_INJETADOS })) return
  valor.forEach((id, i) => conferirTexto(id, `${caminho}[${i}]`, coletor, ID))
}

/** Valida um registro por turno v1. Nunca lança. */
export function validarRegistroTurno(valor) {
  const coletor = criarColetor()
  const c = 'turno'
  if (valor === undefined) coletor.erro(c, 'ausente')
  if (!conferirObjeto(valor, c, coletor, { obrigatorias: CAMPOS_REGISTRO })) return resultado(coletor)
  conferirConstante(valor.schemaVersion, `${c}.schemaVersion`, coletor, 1)
  conferirConstante(valor.contract, `${c}.contract`, coletor, CONTRATO_REGISTRO_TURNO)
  conferirTexto(valor.eventoId, `${c}.eventoId`, coletor, ID)
  conferirTexto(valor.sessao, `${c}.sessao`, coletor, { ...ID, nulo: true })
  conferirTexto(valor.maquina, `${c}.maquina`, coletor, { maximo: 253, padrao: MAQUINA })
  if (conferirObjeto(valor.raiz, `${c}.raiz`, coletor, { obrigatorias: ['versao', 'fingerprint'] })) {
    conferirTexto(valor.raiz.versao, `${c}.raiz.versao`, coletor, { maximo: 64, padrao: SEMVER })
    conferirTexto(valor.raiz.fingerprint, `${c}.raiz.fingerprint`, coletor, { minimo: 64, maximo: 64, padrao: SHA256_HEX })
  }
  if (conferirObjeto(valor.contexto, `${c}.contexto`, coletor, { obrigatorias: CAMPOS_CONTEXTO })) {
    conferirTexto(valor.contexto.hash, `${c}.contexto.hash`, coletor, { minimo: 64, maximo: 64, padrao: SHA256_HEX })
    conferirInteiro(valor.contexto.caracteres, `${c}.contexto.caracteres`, coletor, { minimo: 0 })
    for (const lista of ['incluidos', 'compactados', 'omitidos']) conferirIds(valor.contexto[lista], `${c}.contexto.${lista}`, coletor)
    conferirLogico(valor.contexto.truncado, `${c}.contexto.truncado`, coletor)
    const cortados = (valor.contexto.compactados?.length ?? 0) + (valor.contexto.omitidos?.length ?? 0)
    if (valor.contexto.truncado === false && cortados > 0) {
      coletor.erro(`${c}.contexto.truncado`, 'com bloco compactado ou omitido o turno foi truncado')
    }
  }
  if (conferirLista(valor.injetados, `${c}.injetados`, coletor, { maximo: MAXIMO_INJETADOS })) {
    const vistos = new Set()
    valor.injetados.forEach((item, i) => {
      const ci = `${c}.injetados[${i}]`
      if (!conferirObjeto(item, ci, coletor, { obrigatorias: CAMPOS_INJETADO })) return
      conferirTexto(item.id, `${ci}.id`, coletor, ID)
      conferirEnum(item.tipo, `${ci}.tipo`, coletor, TIPOS_INJETADO)
      conferirTexto(item.versao, `${ci}.versao`, coletor, { maximo: 64, padrao: SEM_ESPACO })
      conferirEnum(item.natureza, `${ci}.natureza`, coletor, NATUREZAS)
      conferirTexto(item.motivo, `${ci}.motivo`, coletor, { maximo: 80, padrao: MOTIVO })
      const chave = `${item.tipo}\u0000${item.id}`
      if (vistos.has(chave)) coletor.erro(ci, 'ID injetado repetido no mesmo turno')
      vistos.add(chave)
    })
  }
  conferirConstante(valor.produtor, `${c}.produtor`, coletor, PRODUTOR)
  conferirInstante(valor.gravadoEm, `${c}.gravadoEm`, coletor)
  return resultado(coletor)
}

/**
 * Confere a regra "só por acréscimo" entre duas leituras da guarda: a nova começa exatamente pela
 * anterior (mesmo eventoId e mesmo hash, na mesma ordem) e nenhum evento aparece duas vezes.
 */
export function validarAcrescimo(anteriores, atuais) {
  const coletor = criarColetor()
  if (!Array.isArray(anteriores) || !Array.isArray(atuais)) {
    coletor.erro('acrescimo', 'as duas leituras precisam ser listas')
    return resultado(coletor)
  }
  if (atuais.length < anteriores.length) coletor.erro('acrescimo', 'registro encolheu: só acréscimo')
  anteriores.forEach((antes, i) => {
    const depois = atuais[i]
    if (!ehObjeto(antes) || !ehObjeto(depois) || antes.eventoId !== depois.eventoId || antes.contexto?.hash !== depois.contexto?.hash) {
      coletor.erro(`acrescimo[${i}]`, 'registro anterior reescrito: só acréscimo')
    }
  })
  const vistos = new Set()
  atuais.forEach((item, i) => {
    if (vistos.has(item?.eventoId)) coletor.erro(`acrescimo[${i}]`, 'evento com dois registros: um registro só por turno')
    vistos.add(item?.eventoId)
  })
  return resultado(coletor)
}
