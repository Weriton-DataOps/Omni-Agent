// EN0.4 · Contrato de identidade e envelope (r34: RI.2 I1/I4/I5, P1-12, 26.1 do 02, 55 do 05).
// Validador PURO do envelope de evento (máquina, esquema, produtor e versão, referências opacas) e
// da identidade com geração de missão, concessão, despacho e job. Espelha
// contratos/fundacao/envelope.schema.json; o teste de paridade confere as duas fontes.
//
// Regras que o esquema fixa e o validador repete:
// - a geração só entra numa referência quando o evento nativo a trouxer: o adaptador transporta,
//   nunca calcula (26.1);
// - o vínculo da observação com a missão é do 05, não do envelope: estado, próxima ação e prazo
//   não entram aqui;
// - autor "dono" só com fronteira verificada; sem fronteira, o autor é desconhecido (26.1);
// - mudou o contrato: versão nova do esquema, nunca edição silenciosa (recuperação do EN0.4).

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
  conferirObjeto,
  conferirTexto,
  congelar,
  criarColetor,
  resultado
} from './comum.mjs'

export const CONTRATO_ENVELOPE = 'omni-fundacao-envelope-v1'
export const VERSAO_ENVELOPE = 1

export const CANAIS = congelar(['claude-code', 'whatsapp', 'actions', 'varredura', 'ilha'])
export const TIPOS_EVENTO = congelar(['fala', 'ferramenta', 'parada', 'delegacao', 'sistema'])
export const TIPOS_AUTOR = congelar(['dono', 'agente', 'automacao', 'terceiro', 'desconhecido'])
export const TIPOS_REFERENCIA = congelar([
  'actions-execucao',
  'actions-comentario',
  'whatsapp-mensagem',
  'tool-use',
  'delegacao',
  'missao',
  'despacho',
  'job',
  'concessao'
])
export const TIPOS_IDENTIDADE_GERADA = congelar(['missao', 'concessao', 'despacho', 'job'])

export const CAMPOS_ENVELOPE = congelar({
  obrigatorios: [
    'schemaVersion',
    'contract',
    'id',
    'canal',
    'tipo',
    'maquina',
    'sessao',
    'projeto',
    'produtor',
    'refs',
    'registradoEm'
  ],
  opcionais: ['autor', 'digital']
})
export const CAMPOS_PRODUTOR = congelar(['componente', 'versao', 'raiz'])
export const MAXIMO_REFERENCIAS = 20

function conferirIdOpaco(valor, caminho, coletor, { nulo = false } = {}) {
  conferirTexto(valor, caminho, coletor, { minimo: 1, maximo: 300, padrao: SEM_ESPACO, nulo })
}

function conferirIdentidadeGerada(valor, caminho, coletor) {
  if (!conferirObjeto(valor, caminho, coletor, { obrigatorias: ['tipo', 'id', 'geracao'] })) return
  conferirEnum(valor.tipo, `${caminho}.tipo`, coletor, TIPOS_IDENTIDADE_GERADA)
  conferirIdOpaco(valor.id, `${caminho}.id`, coletor)
  conferirInteiro(valor.geracao, `${caminho}.geracao`, coletor, { minimo: 1 })
}

function conferirReferencia(valor, caminho, coletor) {
  if (!conferirObjeto(valor, caminho, coletor, { obrigatorias: ['tipo', 'valor'], opcionais: ['geracao'] })) return
  conferirEnum(valor.tipo, `${caminho}.tipo`, coletor, TIPOS_REFERENCIA)
  conferirIdOpaco(valor.valor, `${caminho}.valor`, coletor)
  if (Object.hasOwn(valor, 'geracao')) conferirInteiro(valor.geracao, `${caminho}.geracao`, coletor, { minimo: 1 })
}

function conferirProdutor(valor, caminho, coletor) {
  if (!conferirObjeto(valor, caminho, coletor, { obrigatorias: CAMPOS_PRODUTOR })) return
  conferirTexto(valor.componente, `${caminho}.componente`, coletor, { maximo: 120, padrao: SEM_ESPACO })
  conferirTexto(valor.versao, `${caminho}.versao`, coletor, { maximo: 64, padrao: SEMVER })
  conferirTexto(valor.raiz, `${caminho}.raiz`, coletor, { minimo: 64, maximo: 64, padrao: SHA256_HEX })
}

function conferirAutor(valor, caminho, coletor) {
  if (!conferirObjeto(valor, caminho, coletor, { obrigatorias: ['tipo', 'fronteira'] })) return
  conferirEnum(valor.tipo, `${caminho}.tipo`, coletor, TIPOS_AUTOR)
  conferirTexto(valor.fronteira, `${caminho}.fronteira`, coletor, { maximo: 120, padrao: SEM_ESPACO, nulo: true })
  if (valor.tipo === 'dono' && valor.fronteira === null) {
    coletor.erro(`${caminho}.fronteira`, 'autor dono exige fronteira verificada; sem ela o autor é desconhecido')
  }
}

/** Valida um envelope de evento v1. Nunca lança: devolve { ok, erros }. */
export function validarEnvelope(valor) {
  const coletor = criarColetor()
  const caminho = 'envelope'
  if (valor === undefined) coletor.erro(caminho, 'ausente')
  if (!conferirObjeto(valor, caminho, coletor, {
    obrigatorias: CAMPOS_ENVELOPE.obrigatorios,
    opcionais: CAMPOS_ENVELOPE.opcionais
  })) return resultado(coletor)
  conferirConstante(valor.schemaVersion, `${caminho}.schemaVersion`, coletor, VERSAO_ENVELOPE)
  conferirConstante(valor.contract, `${caminho}.contract`, coletor, CONTRATO_ENVELOPE)
  conferirIdOpaco(valor.id, `${caminho}.id`, coletor)
  conferirEnum(valor.canal, `${caminho}.canal`, coletor, CANAIS)
  conferirEnum(valor.tipo, `${caminho}.tipo`, coletor, TIPOS_EVENTO)
  conferirTexto(valor.maquina, `${caminho}.maquina`, coletor, { maximo: 253, padrao: MAQUINA })
  conferirIdOpaco(valor.sessao, `${caminho}.sessao`, coletor, { nulo: true })
  conferirIdOpaco(valor.projeto, `${caminho}.projeto`, coletor, { nulo: true })
  conferirProdutor(valor.produtor, `${caminho}.produtor`, coletor)
  if (conferirLista(valor.refs, `${caminho}.refs`, coletor, { maximo: MAXIMO_REFERENCIAS })) {
    const vistas = new Set()
    valor.refs.forEach((referencia, indice) => {
      conferirReferencia(referencia, `${caminho}.refs[${indice}]`, coletor)
      const chave = `${referencia?.tipo}\u0000${referencia?.valor}`
      if (vistas.has(chave)) coletor.erro(`${caminho}.refs[${indice}]`, 'referência repetida')
      vistas.add(chave)
    })
  }
  conferirInstante(valor.registradoEm, `${caminho}.registradoEm`, coletor)
  if (Object.hasOwn(valor, 'autor')) conferirAutor(valor.autor, `${caminho}.autor`, coletor)
  if (Object.hasOwn(valor, 'digital')) {
    conferirTexto(valor.digital, `${caminho}.digital`, coletor, { minimo: 64, maximo: 64, padrao: SHA256_HEX })
  }
  return resultado(coletor)
}

// ── Envelope v2 (EN5.3, AC30; P1, P4, P12 e P5 do 02) ───────────────────────────────────────────────
// O v1 acima segue fechado e intacto. O v2 é o v1 com o que a porta de percepção decide antes de
// gravar: o autor passa a ser obrigatório (sem fronteira, desconhecido), o invólucro não dono fica
// nomeado, o projeto carrega o estado da resolução pelo registro (nunca adivinhado: projeto só quando
// resolvido) e a identidade diz de onde veio o id do evento (nativa, ocorrência ou incerta), separada
// da digital do conteúdo (P2, P12, P13). Espelha contratos/fundacao/envelope-v2.schema.json.
export const CONTRATO_ENVELOPE_V2 = 'omni-fundacao-envelope-v2'
export const VERSAO_ENVELOPE_V2 = 2
export const ESTADOS_PROJETO = congelar(['resolvido', 'ambiguo-pendente', 'desconhecido-pendente', 'nao-consultado'])
export const IDENTIDADES = congelar(['nativa', 'ocorrencia', 'incerta'])
export const CAMPOS_ENVELOPE_V2 = congelar({
  obrigatorios: [...CAMPOS_ENVELOPE.obrigatorios, 'autor', 'involucro', 'projetoEstado', 'identidade'],
  opcionais: ['digital']
})

/** Valida um envelope de evento v2. Nunca lança: devolve { ok, erros }. */
export function validarEnvelopeV2(valor) {
  const coletor = criarColetor()
  const caminho = 'envelope'
  if (valor === undefined) coletor.erro(caminho, 'ausente')
  if (!conferirObjeto(valor, caminho, coletor, {
    obrigatorias: CAMPOS_ENVELOPE_V2.obrigatorios,
    opcionais: CAMPOS_ENVELOPE_V2.opcionais
  })) return resultado(coletor)
  conferirConstante(valor.schemaVersion, `${caminho}.schemaVersion`, coletor, VERSAO_ENVELOPE_V2)
  conferirConstante(valor.contract, `${caminho}.contract`, coletor, CONTRATO_ENVELOPE_V2)
  conferirIdOpaco(valor.id, `${caminho}.id`, coletor)
  conferirEnum(valor.canal, `${caminho}.canal`, coletor, CANAIS)
  conferirEnum(valor.tipo, `${caminho}.tipo`, coletor, TIPOS_EVENTO)
  conferirTexto(valor.maquina, `${caminho}.maquina`, coletor, { maximo: 253, padrao: MAQUINA })
  conferirIdOpaco(valor.sessao, `${caminho}.sessao`, coletor, { nulo: true })
  conferirIdOpaco(valor.projeto, `${caminho}.projeto`, coletor, { nulo: true })
  conferirProdutor(valor.produtor, `${caminho}.produtor`, coletor)
  if (conferirLista(valor.refs, `${caminho}.refs`, coletor, { maximo: MAXIMO_REFERENCIAS })) {
    const vistas = new Set()
    valor.refs.forEach((referencia, indice) => {
      conferirReferencia(referencia, `${caminho}.refs[${indice}]`, coletor)
      const chave = `${referencia?.tipo}\u0000${referencia?.valor}`
      if (vistas.has(chave)) coletor.erro(`${caminho}.refs[${indice}]`, 'referência repetida')
      vistas.add(chave)
    })
  }
  conferirInstante(valor.registradoEm, `${caminho}.registradoEm`, coletor)
  conferirAutor(valor.autor, `${caminho}.autor`, coletor)
  conferirTexto(valor.involucro, `${caminho}.involucro`, coletor, { maximo: 120, padrao: SEM_ESPACO, nulo: true })
  conferirEnum(valor.projetoEstado, `${caminho}.projetoEstado`, coletor, ESTADOS_PROJETO)
  conferirEnum(valor.identidade, `${caminho}.identidade`, coletor, IDENTIDADES)
  if (ESTADOS_PROJETO.includes(valor.projetoEstado) && (valor.projetoEstado === 'resolvido') !== (typeof valor.projeto === 'string')) {
    coletor.erro(`${caminho}.projeto`, 'projeto só com estado resolvido, e resolvido exige projeto')
  }
  if (Object.hasOwn(valor, 'digital')) {
    conferirTexto(valor.digital, `${caminho}.digital`, coletor, { minimo: 64, maximo: 64, padrao: SHA256_HEX })
  }
  return resultado(coletor)
}

/** Valida a identidade com geração de missão, concessão, despacho ou job. Nunca lança. */
export function validarIdentidadeGerada(valor) {
  const coletor = criarColetor()
  if (valor === undefined) coletor.erro('identidade', 'ausente')
  conferirIdentidadeGerada(valor, 'identidade', coletor)
  return resultado(coletor)
}

/**
 * Compara a geração recebida com a corrente do mesmo ID (55 do 05; 83 e Q22 do 08).
 * corrente: pode mudar o estado; antiga: vira anotação, nunca trabalho novo; futura: ninguém
 * calcula geração adiante, então é incerta e vai à reconciliação; invalida: fora do contrato.
 */
export function compararGeracao(corrente, recebida) {
  if (!Number.isSafeInteger(corrente) || corrente < 1 || !Number.isSafeInteger(recebida) || recebida < 1) {
    return 'invalida'
  }
  if (recebida === corrente) return 'corrente'
  return recebida < corrente ? 'antiga' : 'futura'
}
