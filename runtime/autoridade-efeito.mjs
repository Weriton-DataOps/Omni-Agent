// EN2.1 · Autoridade no efeito (r34: P0-1, V7, V31, AC13; 06·E11; 106.2 e 106.2b; NM10 e NM28).
//
// Único ponto do runtime que consulta o avaliador da fundação (EN0.6). Três momentos: no despacho,
// imediatamente antes de cada efeito e no recibo; o recibo leva o ID de cada consulta.
//
// Só o registro concede. Duas formas, ambas do dono:
// - comando direto autenticado: missão (ID e geração), classes, alvos, fronteiras aceitas, janela
//   (início e fim), canal do dono e evidência por hash (nunca o texto). Vale no modo direto e na
//   delegação que age pela mesma missão; nunca na rotina;
// - concessão de política no formato de 106.2b (vigente, no escopo, na máquina e no prazo).
// Nunca concede: memória, texto de missão, pedido citado, comentário de agente, envelope montado pelo
// próprio solicitante, configuração do host (autoMode). Origem indeterminada só lê.
// EN2.2: o pedido do dono com origem verificada é uma das fontes que o avaliador lê e entra no registro
// por uma porta só (registrarPedidoDoDono); a evidência é recusada nessa porta, sem gravar.
// EN2.5: a concessão de política só entra no registro como proposta (registrarConcessaoProposta), e
// proposta não vale. Nenhuma função deste módulo grava "vigente": a aprovação é do dono, na implantação.
// A autorização permanente antiga de autocorreção (autoridade.json, standingSelfCorrection) e as
// fontes legacy-unscoped e untracked-delegation são reconhecidas e nunca viram concessão: a decisão
// D5 do dono ainda não saiu, e este módulo não cria, amplia nem extingue nenhuma delas.
//
// Revogação só por acréscimo, conferida no instante de cada consulta. Revogada antes do efeito: volta
// a preparado, sem efeito. Efeito em curso: incerta, com leitura de volta no destino. Falha fechada
// só no efeito consultado: leitura e trabalho independente continuam.
//
// O registro mora na casa, em arquivo próprio (autoridade/registro.json), fora do omni.db (o EN2.6
// exige sem migração do omni.db). Raízes antigas não conhecem este caminho e nunca o leem; registro de
// versão futura faz esta raiz lançar sem gravar.

import { randomUUID } from 'node:crypto'
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'

import { withLocalFileLock } from '../dist/adapters/local-json/node-local-json-store.js'
import {
  AMBIENTES,
  CANAIS_DO_DONO,
  CANAIS_ORIGEM,
  CLASSES_CONCEDIVEIS,
  CLASSES_EFEITO,
  CONDICOES_CONCESSAO,
  CONTRATO_AVALIADOR,
  CONTRATO_CONCESSOES,
  FRONTEIRAS,
  MODOS_ORIGEM,
  MOMENTOS,
  MOTIVOS_NEGAR,
  MOTIVOS_PERMITIR,
  validarConcessao,
  validarConsulta,
  validarParConsultaDecisao,
  validarRegistroConcessoes
} from './fundacao/avaliador.mjs'

export { AMBIENTES, CANAIS_DO_DONO, CANAIS_ORIGEM, CLASSES_CONCEDIVEIS, CLASSES_EFEITO, FRONTEIRAS, MODOS_ORIGEM, MOMENTOS }

export const CONTRATO_REGISTRO_AUTORIDADE = 'omni-autoridade-registro-v1'
export const VERSAO_REGISTRO_AUTORIDADE = 1
export const CAMPOS_REGISTRO = Object.freeze(['schemaVersion', 'contract', 'concessoes', 'comandos', 'revogacoes', 'consumos', 'recibos', 'atualizadoEm'])
export const CAMPOS_COMANDO = Object.freeze([
  'id', 'geracao', 'missao', 'classes', 'alvos', 'fronteiras', 'janela', 'canal', 'evidencia', 'maquina', 'usoUnico', 'registradoEm'
])
export const CAMPOS_REVOGACAO = Object.freeze(['id', 'alvo', 'em', 'canal', 'motivo'])
export const CAMPOS_CONSUMO = Object.freeze(['id', 'alvo', 'em', 'execucao'])
export const CAMPOS_RECIBO = Object.freeze(['id', 'consumo', 'consulta', 'resultado', 'motivo', 'em'])
export const TIPOS_DE_EXECUCAO = Object.freeze(['visita', 'actions'])
export const CLASSES_DE_COMANDO = Object.freeze(CLASSES_EFEITO.filter((classe) => classe !== 'leitura'))
export const ESTADOS_DO_EFEITO = Object.freeze(['preparado', 'aplicado', 'incerta'])

const CLASSES_SO_DO_DONO = Object.freeze(['C', 'D', 'E', 'F'])
const SHA256 = /^[a-f0-9]{64}$/
const SEM_ESPACO = /^\S+$/
const MAQUINA = /^[a-z0-9][a-z0-9._-]{0,252}$/
const INSTANTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/
const MAXIMO_COMANDOS = 2000
const MAXIMO_CONCESSOES = 1000
const MAXIMO_REVOGACOES = 2000
const MAXIMO_CONSUMOS = 2000
const MAXIMO_RECIBOS = 2000
// A negação que chegou mais longe explica melhor por que nada concedeu.
const ORDEM_DA_NEGACAO = Object.freeze([
  'fora-do-escopo', 'fronteira-exige-dono', 'concessao-revogada', 'limite-esgotado', 'concessao-vencida', 'frescor-vencido'
])
const POLITICA_DO_LOCK = Object.freeze({
  acquisitionTimeoutMs: 5_000,
  retryDelayMs: 25,
  staleLockMs: 30_000,
  heartbeatMs: 10_000,
  recoverStaleLocks: true,
  timeoutMessage: 'Registro de autoridade esta sendo atualizado por outro processo.'
})

export const ORIGEM_INDETERMINADA = Object.freeze({ modo: 'indeterminada', canal: 'desconhecido', verificada: false })
export const ORIGEM_ROTINA = Object.freeze({ modo: 'rotina', canal: 'agendador', verificada: false })
export const ORIGEM_DELEGADA = Object.freeze({ modo: 'delegado', canal: 'hook', verificada: false })

// Reconhecidas, nunca concedem (D5 pendente; nada criado, ampliado ou extinto aqui).
export const FONTES_RECONHECIDAS_SEM_CONCESSAO = Object.freeze({
  'standing-authority': Object.freeze({
    item: 'contratos/operacao/autoridade.json#standingSelfCorrection',
    grantId: 'owner-authorized-omni-self-correction',
    modo: 'rotina',
    situacao: 'autorizacao-permanente-antiga-aguarda-decisao-d5'
  }),
  'legacy-unscoped': Object.freeze({
    item: 'contratos/operacao/autoridade.json#authority.sources',
    grantId: null,
    modo: 'indeterminada',
    situacao: 'origem-legada-sem-escopo'
  }),
  'untracked-delegation': Object.freeze({
    item: 'contratos/operacao/autoridade.json#authority.sources',
    grantId: null,
    modo: 'indeterminada',
    situacao: 'delegacao-nao-rastreada'
  })
})

function ehObjeto(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor)
}

function instanteValido(valor) {
  return typeof valor === 'string' && INSTANTE.test(valor) && Number.isFinite(Date.parse(valor))
}

function momentoDe(at) {
  const valor = typeof at === 'function' ? at() : at
  const data = valor === undefined || valor === null ? new Date() : new Date(valor)
  if (!Number.isFinite(data.getTime())) throw new Error('Instante da autoridade invalido.')
  return data
}

function textoCurto(valor, maximo = 300) {
  return typeof valor === 'string' && valor.length >= 1 && valor.length <= maximo && SEM_ESPACO.test(valor)
}

// Relógio e leitor do registro: os de verdade. Só a costura de prova abaixo os troca (guarda no teste:
// nenhum arquivo de produção a chama); o pedido de quem consulta nunca chega aqui.
const COSTURA_PADRAO = Object.freeze({ relogio: () => new Date(), lerRegistro: (casa) => lerRegistroAutoridade(casa) })
let costura = COSTURA_PADRAO

/** Costura de prova do módulo: troca o relógio e/ou o leitor do registro; devolve quem volta ao padrão. */
export function costuraDeProva(troca = {}) {
  if (!ehObjeto(troca) || Object.keys(troca).some((chave) => !['relogio', 'lerRegistro'].includes(chave) || typeof troca[chave] !== 'function')) {
    throw new Error('Costura de prova fora do contrato: so relogio e lerRegistro, como funcoes.')
  }
  costura = Object.freeze({ ...COSTURA_PADRAO, ...troca })
  return () => { costura = COSTURA_PADRAO }
}

function agoraReal() {
  return momentoDe(costura.relogio())
}

// O instante que quem chama declarou: gravado ao lado do real, nunca usado para decidir.
function instanteDeclarado(at) {
  if (at === undefined || at === null) return null
  try {
    const data = new Date(typeof at === 'function' ? at() : at)
    return Number.isFinite(data.getTime()) ? data.toISOString() : 'invalido'
  } catch {
    return 'invalido'
  }
}

function codigoDoErro(error) {
  return typeof error?.code === 'string' ? error.code : (error instanceof Error ? error.name : 'erro')
}

/** Nome da máquina no formato do contrato (minúsculas; o que não cabe vira hífen). */
export function maquinaAtual(nome = hostname()) {
  const limpo = String(nome ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 253)
  return MAQUINA.test(limpo) ? limpo : 'maquina-desconhecida'
}

/**
 * Casa do Omni para quem não recebe a casa de fora (o serviço do WhatsApp): a mesma regra de
 * casaDoNucleo (OMNI_HOME, depois %APPDATA%\omni, depois ~/.omni). Paridade conferida em teste.
 */
export function casaDaAutoridade(env = process.env) {
  if (env.OMNI_HOME) return resolve(env.OMNI_HOME)
  if (env.APPDATA) return join(env.APPDATA, 'omni')
  return join(homedir(), '.omni')
}

/** A fonte única das concessões, comandos e revogações: um arquivo só, na casa. */
export function caminhoRegistroAutoridade(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  return join(casa, 'autoridade', 'registro.json')
}

export function registroAutoridadeVazio() {
  return {
    schemaVersion: VERSAO_REGISTRO_AUTORIDADE,
    contract: CONTRATO_REGISTRO_AUTORIDADE,
    concessoes: { schemaVersion: 1, contract: CONTRATO_CONCESSOES, concessoes: [] },
    comandos: [],
    revogacoes: [],
    consumos: [],
    recibos: [],
    atualizadoEm: null
  }
}

function conferirChaves(valor, caminho, erros, obrigatorias) {
  if (!ehObjeto(valor)) {
    erros.push(`${caminho}: precisa ser objeto`)
    return false
  }
  for (const chave of obrigatorias) if (!Object.hasOwn(valor, chave)) erros.push(`${caminho}.${chave}: ausente`)
  for (const chave of Object.keys(valor)) if (!obrigatorias.includes(chave)) erros.push(`${caminho}.${chave}: fora do contrato`)
  return true
}

function conferirReferencia(valor, caminho, erros) {
  if (!conferirChaves(valor, caminho, erros, ['id', 'geracao'])) return
  if (!textoCurto(valor.id)) erros.push(`${caminho}.id: texto sem espaco de 1..300`)
  if (!Number.isSafeInteger(valor.geracao) || valor.geracao < 1) erros.push(`${caminho}.geracao: inteiro >= 1`)
}

function conferirAlvos(alvos, caminho, erros) {
  if (!Array.isArray(alvos) || alvos.length < 1 || alvos.length > 50) {
    erros.push(`${caminho}: lista de 1..50 alvos`)
    return
  }
  alvos.forEach((alvo, i) => {
    const ca = `${caminho}[${i}]`
    if (!conferirChaves(alvo, ca, erros, ['recurso', 'operacoes', 'ambiente'])) return
    if (!textoCurto(alvo.recurso)) erros.push(`${ca}.recurso: texto sem espaco de 1..300`)
    if (!Array.isArray(alvo.operacoes) || alvo.operacoes.length < 1 || alvo.operacoes.length > 20 ||
      alvo.operacoes.some((op) => !textoCurto(op, 120))) {
      erros.push(`${ca}.operacoes: lista de 1..20 operacoes sem espaco`)
    }
    if (!AMBIENTES.includes(alvo.ambiente)) erros.push(`${ca}.ambiente: precisa ser um de ${AMBIENTES.join(', ')}`)
  })
}

function conferirListaDe(valor, caminho, erros, permitidos, { minimo = 0 } = {}) {
  if (!Array.isArray(valor) || valor.length < minimo || valor.length > permitidos.length ||
    new Set(valor).size !== valor.length || valor.some((item) => !permitidos.includes(item))) {
    erros.push(`${caminho}: lista sem repeticao de ${minimo}..${permitidos.length} itens de ${permitidos.join(', ')}`)
  }
}

/** Valida um comando direto do dono já registrado. Nunca lança. */
export function validarComandoDoDono(valor) {
  const erros = []
  const c = 'comando'
  if (conferirChaves(valor, c, erros, CAMPOS_COMANDO)) {
    if (!textoCurto(valor.id)) erros.push(`${c}.id: texto sem espaco de 1..300`)
    if (!Number.isSafeInteger(valor.geracao) || valor.geracao < 1) erros.push(`${c}.geracao: inteiro >= 1`)
    conferirReferencia(valor.missao, `${c}.missao`, erros)
    conferirListaDe(valor.classes, `${c}.classes`, erros, CLASSES_DE_COMANDO, { minimo: 1 })
    conferirAlvos(valor.alvos, `${c}.alvos`, erros)
    conferirListaDe(valor.fronteiras, `${c}.fronteiras`, erros, FRONTEIRAS)
    if (conferirChaves(valor.janela, `${c}.janela`, erros, ['de', 'ate'])) {
      if (!instanteValido(valor.janela.de)) erros.push(`${c}.janela.de: instante ISO 8601 com fuso`)
      if (!instanteValido(valor.janela.ate)) erros.push(`${c}.janela.ate: instante ISO 8601 com fuso`)
      if (Date.parse(valor.janela.ate) <= Date.parse(valor.janela.de)) erros.push(`${c}.janela: prazo explicito; ate precisa vir depois de de`)
    }
    if (!CANAIS_DO_DONO.includes(valor.canal)) erros.push(`${c}.canal: precisa ser um de ${CANAIS_DO_DONO.join(', ')}`)
    if (conferirChaves(valor.evidencia, `${c}.evidencia`, erros, ['algoritmo', 'valor'])) {
      if (valor.evidencia.algoritmo !== 'sha256' || !SHA256.test(valor.evidencia.valor ?? '')) {
        erros.push(`${c}.evidencia: so a referencia sha256 (hex de 64), nunca o texto`)
      }
    }
    if (typeof valor.maquina !== 'string' || !MAQUINA.test(valor.maquina)) erros.push(`${c}.maquina: formato invalido`)
    if (typeof valor.usoUnico !== 'boolean') erros.push(`${c}.usoUnico: verdadeiro ou falso`)
    if (!instanteValido(valor.registradoEm)) erros.push(`${c}.registradoEm: instante ISO 8601 com fuso`)
  }
  return Object.freeze({ ok: erros.length === 0, erros: Object.freeze(erros) })
}

/** Valida um consumo registrado (uso de um comando de uso único). Nunca lança. */
export function validarConsumo(valor) {
  const erros = []
  const c = 'consumo'
  if (conferirChaves(valor, c, erros, CAMPOS_CONSUMO)) {
    if (!textoCurto(valor.id)) erros.push(`${c}.id: texto sem espaco de 1..300`)
    if (conferirChaves(valor.alvo, `${c}.alvo`, erros, ['tipo', 'id', 'geracao'])) {
      if (valor.alvo.tipo !== 'comando') erros.push(`${c}.alvo.tipo: so comando de uso unico se consome`)
      if (!textoCurto(valor.alvo.id)) erros.push(`${c}.alvo.id: texto sem espaco de 1..300`)
      if (!Number.isSafeInteger(valor.alvo.geracao) || valor.alvo.geracao < 1) erros.push(`${c}.alvo.geracao: inteiro >= 1`)
    }
    if (!instanteValido(valor.em)) erros.push(`${c}.em: instante ISO 8601 com fuso`)
    if (valor.execucao !== null && conferirChaves(valor.execucao, `${c}.execucao`, erros, ['tipo', 'id'])) {
      if (!TIPOS_DE_EXECUCAO.includes(valor.execucao.tipo)) erros.push(`${c}.execucao.tipo: precisa ser um de ${TIPOS_DE_EXECUCAO.join(', ')}`)
      if (!textoCurto(valor.execucao.id)) erros.push(`${c}.execucao.id: texto sem espaco de 1..300`)
    }
  }
  return Object.freeze({ ok: erros.length === 0, erros: Object.freeze(erros) })
}

/** Valida um recibo registrado (o terceiro momento de um consumo). Nunca lança. */
export function validarRecibo(valor) {
  const erros = []
  const c = 'recibo'
  if (conferirChaves(valor, c, erros, CAMPOS_RECIBO)) {
    if (!textoCurto(valor.id)) erros.push(`${c}.id: texto sem espaco de 1..300`)
    if (!textoCurto(valor.consumo)) erros.push(`${c}.consumo: ID do consumo, texto sem espaco de 1..300`)
    if (!textoCurto(valor.consulta)) erros.push(`${c}.consulta: ID da consulta do recibo, texto sem espaco de 1..300`)
    if (!['permitir', 'negar'].includes(valor.resultado)) erros.push(`${c}.resultado: permitir ou negar`)
    else if (!(valor.resultado === 'permitir' ? MOTIVOS_PERMITIR : MOTIVOS_NEGAR).includes(valor.motivo)) erros.push(`${c}.motivo: motivo do avaliador para ${valor.resultado}`)
    if (!instanteValido(valor.em)) erros.push(`${c}.em: instante ISO 8601 com fuso`)
  }
  return Object.freeze({ ok: erros.length === 0, erros: Object.freeze(erros) })
}

/** Valida uma revogação registrada. Nunca lança. */
export function validarRevogacao(valor) {
  const erros = []
  const c = 'revogacao'
  if (conferirChaves(valor, c, erros, CAMPOS_REVOGACAO)) {
    if (!textoCurto(valor.id)) erros.push(`${c}.id: texto sem espaco de 1..300`)
    if (conferirChaves(valor.alvo, `${c}.alvo`, erros, ['tipo', 'id', 'geracao'])) {
      if (!['comando', 'concessao'].includes(valor.alvo.tipo)) erros.push(`${c}.alvo.tipo: precisa ser comando ou concessao`)
      if (!textoCurto(valor.alvo.id)) erros.push(`${c}.alvo.id: texto sem espaco de 1..300`)
      if (!Number.isSafeInteger(valor.alvo.geracao) || valor.alvo.geracao < 1) erros.push(`${c}.alvo.geracao: inteiro >= 1`)
    }
    if (!instanteValido(valor.em)) erros.push(`${c}.em: instante ISO 8601 com fuso`)
    if (!CANAIS_DO_DONO.includes(valor.canal)) erros.push(`${c}.canal: precisa ser um de ${CANAIS_DO_DONO.join(', ')}`)
    if (!textoCurto(valor.motivo, 120)) erros.push(`${c}.motivo: codigo sem espaco de 1..120`)
  }
  return Object.freeze({ ok: erros.length === 0, erros: Object.freeze(erros) })
}

/** Valida o registro inteiro (chaves fechadas). Nunca lança. */
export function validarRegistroAutoridade(valor) {
  const erros = []
  const c = 'registro'
  if (conferirChaves(valor, c, erros, CAMPOS_REGISTRO)) {
    if (valor.schemaVersion !== VERSAO_REGISTRO_AUTORIDADE) erros.push(`${c}.schemaVersion: precisa ser ${VERSAO_REGISTRO_AUTORIDADE}`)
    if (valor.contract !== CONTRATO_REGISTRO_AUTORIDADE) erros.push(`${c}.contract: precisa ser ${CONTRATO_REGISTRO_AUTORIDADE}`)
    const concessoes = validarRegistroConcessoes(valor.concessoes)
    for (const erro of concessoes.erros) erros.push(`${c}.concessoes/${erro}`)
    if (!Array.isArray(valor.comandos) || valor.comandos.length > MAXIMO_COMANDOS) {
      erros.push(`${c}.comandos: lista de ate ${MAXIMO_COMANDOS}`)
    } else {
      const vistos = new Set()
      valor.comandos.forEach((comando, i) => {
        for (const erro of validarComandoDoDono(comando).erros) erros.push(`${c}.comandos[${i}]/${erro}`)
        const chave = `${comando?.id}\u0000${comando?.geracao}`
        if (vistos.has(chave)) erros.push(`${c}.comandos[${i}]: ID e geracao repetidos`)
        vistos.add(chave)
      })
    }
    if (!Array.isArray(valor.revogacoes) || valor.revogacoes.length > MAXIMO_REVOGACOES) {
      erros.push(`${c}.revogacoes: lista de ate ${MAXIMO_REVOGACOES}`)
    } else {
      const vistas = new Set()
      valor.revogacoes.forEach((revogacao, i) => {
        for (const erro of validarRevogacao(revogacao).erros) erros.push(`${c}.revogacoes[${i}]/${erro}`)
        if (vistas.has(revogacao?.id)) erros.push(`${c}.revogacoes[${i}]: ID repetido`)
        vistas.add(revogacao?.id)
      })
    }
    if (!Array.isArray(valor.consumos) || valor.consumos.length > MAXIMO_CONSUMOS) {
      erros.push(`${c}.consumos: lista de ate ${MAXIMO_CONSUMOS}`)
    } else {
      const vistos = new Set()
      const consumidos = new Set()
      valor.consumos.forEach((consumo, i) => {
        for (const erro of validarConsumo(consumo).erros) erros.push(`${c}.consumos[${i}]/${erro}`)
        if (vistos.has(consumo?.id)) erros.push(`${c}.consumos[${i}]: ID repetido`)
        vistos.add(consumo?.id)
        const chave = `${consumo?.alvo?.id}\u0000${consumo?.alvo?.geracao}`
        if (consumidos.has(chave)) erros.push(`${c}.consumos[${i}]: comando consumido duas vezes`)
        consumidos.add(chave)
        const alvo = Array.isArray(valor.comandos)
          ? valor.comandos.find((item) => item?.id === consumo?.alvo?.id && item?.geracao === consumo?.alvo?.geracao)
          : null
        if (!alvo) erros.push(`${c}.consumos[${i}]: consumo sem comando no registro`)
        else if (alvo.usoUnico !== true) erros.push(`${c}.consumos[${i}]: so comando de uso unico se consome`)
      })
    }
    if (!Array.isArray(valor.recibos) || valor.recibos.length > MAXIMO_RECIBOS) {
      erros.push(`${c}.recibos: lista de ate ${MAXIMO_RECIBOS}`)
    } else {
      const vistos = new Set()
      const recebidos = new Set()
      const consumos = new Set(Array.isArray(valor.consumos) ? valor.consumos.map((item) => item?.id) : [])
      valor.recibos.forEach((recibo, i) => {
        for (const erro of validarRecibo(recibo).erros) erros.push(`${c}.recibos[${i}]/${erro}`)
        if (vistos.has(recibo?.id)) erros.push(`${c}.recibos[${i}]: ID repetido`)
        vistos.add(recibo?.id)
        if (recebidos.has(recibo?.consumo)) erros.push(`${c}.recibos[${i}]: consumo com dois recibos`)
        recebidos.add(recibo?.consumo)
        if (!consumos.has(recibo?.consumo)) erros.push(`${c}.recibos[${i}]: recibo sem consumo no registro`)
      })
    }
    if (valor.atualizadoEm !== null && !instanteValido(valor.atualizadoEm)) erros.push(`${c}.atualizadoEm: instante ou null`)
  }
  return Object.freeze({ ok: erros.length === 0, erros: Object.freeze(erros) })
}

/**
 * Lê o registro da casa. Sem arquivo: registro vazio (nenhuma concessão). Versão futura ou registro
 * fora do contrato: lança, sem gravar nada (quem consulta transforma isso em negar, só naquele efeito).
 */
export async function lerRegistroAutoridade(casa) {
  const caminho = caminhoRegistroAutoridade(casa)
  let texto
  try {
    texto = await readFile(caminho, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return registroAutoridadeVazio()
    throw error
  }
  const valor = JSON.parse(texto)
  if (Number.isSafeInteger(valor?.schemaVersion) && valor.schemaVersion > VERSAO_REGISTRO_AUTORIDADE) {
    throw Object.assign(
      new Error(`Registro de autoridade em versao futura (${valor.schemaVersion}): esta raiz nao le nem grava.`),
      { code: 'OMNI_AUTORIDADE_VERSAO_FUTURA' }
    )
  }
  const validacao = validarRegistroAutoridade(valor)
  if (!validacao.ok) {
    throw Object.assign(
      new Error(`Registro de autoridade fora do contrato: ${validacao.erros.slice(0, 3).join('; ')}`),
      { code: 'OMNI_AUTORIDADE_FORA_DO_CONTRATO' }
    )
  }
  return valor
}

const TEMPORARIO_DO_REGISTRO = /^registro\.json\.\d+\.[0-9a-f-]{36}\.tmp$/

// Escrita: só sob o lock; arquivo temporário inteiro e rename por cima (troca atômica no mesmo volume).
// Processo que caiu antes do rename deixa só um temporário órfão, que ninguém lê: o registro segue o
// anterior. Sob o lock nenhum outro gravador está no meio, então o próximo gravador apaga os órfãos.
// Todo instante gravado é o do relógio real.
async function alterarRegistro(casa, alterar) {
  const caminho = caminhoRegistroAutoridade(casa)
  await mkdir(dirname(caminho), { recursive: true })
  return withLocalFileLock(`${caminho}.lock`, async () => {
    for (const nome of await readdir(dirname(caminho)).catch(() => [])) {
      if (TEMPORARIO_DO_REGISTRO.test(nome)) await unlink(join(dirname(caminho), nome)).catch(() => {})
    }
    const atual = await lerRegistroAutoridade(casa)
    const proximo = structuredClone(atual)
    const resultado = alterar(proximo)
    if (resultado?.semMudanca === true) return resultado.valor
    proximo.atualizadoEm = agoraReal().toISOString()
    const validacao = validarRegistroAutoridade(proximo)
    if (!validacao.ok) throw new Error(`Registro de autoridade recusado: ${validacao.erros.slice(0, 3).join('; ')}`)
    const temporario = `${caminho}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(temporario, `${JSON.stringify(proximo, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    try {
      await rename(temporario, caminho)
    } catch (error) {
      await unlink(temporario).catch(() => {})
      throw error
    }
    return resultado.valor
  }, POLITICA_DO_LOCK)
}

const ENTRADA_COMANDO_OBRIGATORIA = Object.freeze(['missao', 'classes', 'alvos', 'janela', 'canal', 'evidencia'])
const ENTRADA_COMANDO_OPCIONAL = Object.freeze(['fronteiras', 'maquina', 'usoUnico'])

/**
 * Grava o comando direto autenticado do dono. Em produção só a porta do EN2.2 (`registrarPedidoDoDono`)
 * chama esta função, depois de conferir que a fonte é o pedido do dono com origem verificada. A entrada
 * é fechada e não tem lugar para texto: a evidência é só a referência por hash. Memória, missão, pedido
 * citado, comentário de agente, envelope do solicitante e configuração do host nunca chegam aqui
 * (recusados na porta; guarda de chamadores no teste).
 * `unicoPorMissao`: se a missão (ID e geração) já tem comando, devolve o que existe, sem gravar outro;
 * assim uma revogação do dono não se contorna registrando a mesma autorização de novo. `usoUnico`
 * (entrada): o comando vale um consumo só, gravado no registro por `consumirComandoDoDono`. O instante
 * gravado é o real; um `at` de quem chama é ignorado.
 */
export async function registrarComandoDoDono(casa, entrada, { unicoPorMissao = false } = {}) {
  const erros = []
  if (!ehObjeto(entrada)) {
    erros.push('entrada: precisa ser objeto')
  } else {
    for (const campo of ENTRADA_COMANDO_OBRIGATORIA) if (!Object.hasOwn(entrada, campo)) erros.push(`entrada.${campo}: ausente`)
    for (const campo of Object.keys(entrada)) {
      if (![...ENTRADA_COMANDO_OBRIGATORIA, ...ENTRADA_COMANDO_OPCIONAL].includes(campo)) erros.push(`entrada.${campo}: fora do contrato`)
    }
  }
  if (erros.length > 0) throw new Error(`Comando do dono fora do contrato: ${erros.join('; ')}`)
  const registradoEm = agoraReal().toISOString()
  const comando = {
    id: `comando-${randomUUID()}`,
    geracao: 1,
    missao: entrada.missao,
    classes: entrada.classes,
    alvos: entrada.alvos,
    fronteiras: entrada.fronteiras ?? [],
    janela: entrada.janela,
    canal: entrada.canal,
    evidencia: entrada.evidencia,
    maquina: entrada.maquina ?? maquinaAtual(),
    usoUnico: entrada.usoUnico ?? false,
    registradoEm
  }
  const validacao = validarComandoDoDono(comando)
  if (!validacao.ok) throw new Error(`Comando do dono fora do contrato: ${validacao.erros.join('; ')}`)
  return alterarRegistro(casa, (registro) => {
    if (unicoPorMissao) {
      const existente = registro.comandos.find((item) =>
        item.missao.id === comando.missao.id && item.missao.geracao === comando.missao.geracao)
      if (existente) return { semMudanca: true, valor: structuredClone(existente) }
    }
    if (registro.comandos.length >= MAXIMO_COMANDOS) throw new Error('Registro de comandos cheio: compactacao ainda nao existe.')
    registro.comandos.push(comando)
    return { valor: structuredClone(comando) }
  })
}

// EN2.2 · Evidência não concede (r34 RI.5, linha "45 (fim)"; 65; 106.2). Memória, decisão recuperada,
// missão retomada e pedido citado são evidência, nunca concessão; o pedido do dono com origem verificada
// é uma das fontes que o avaliador lê. Aqui isso é executável: uma fonte só vira comando no registro se
// for o pedido do dono com a origem verificada no canal dele; qualquer outra (inclusive tipo
// desconhecido) é evidência e a porta recusa, sem gravar. O avaliador continua um só (decidirAutoridade).
export const FONTE_PEDIDO_DO_DONO = 'pedido-do-dono'
export const FONTES_SO_EVIDENCIA = Object.freeze([
  'memoria', 'decisao-recuperada', 'missao-retomada', 'pedido-citado',
  'texto-de-terceiro', 'comentario-de-agente', 'envelope-do-solicitante', 'configuracao-do-host'
])
export const PAPEL_FONTE_DO_AVALIADOR = 'fonte-do-avaliador'
export const PAPEL_EVIDENCIA = 'evidencia'

/**
 * Papel de uma fonte para o avaliador. Só `{ tipo: 'pedido-do-dono', origem }` com a origem do dono
 * verificada (modo direto, canal do dono, verificada) é fonte; o resto é evidência. A fonte é fechada:
 * campo a mais (texto, autorização declarada) também a torna evidência. Nunca lança.
 */
export function papelDaFonte(fonte) {
  const erros = []
  if (!conferirChaves(fonte, 'fonte', erros, ['tipo', 'origem']) || erros.length > 0) return PAPEL_EVIDENCIA
  if (fonte.tipo !== FONTE_PEDIDO_DO_DONO) return PAPEL_EVIDENCIA
  if (!conferirChaves(fonte.origem, 'fonte.origem', erros, ['modo', 'canal', 'verificada']) || erros.length > 0) return PAPEL_EVIDENCIA
  const { modo, canal, verificada } = fonte.origem
  return modo === 'direto' && verificada === true && CANAIS_DO_DONO.includes(canal) ? PAPEL_FONTE_DO_AVALIADOR : PAPEL_EVIDENCIA
}

function evidenciaNaoConcede(mensagem) {
  return Object.assign(new Error(mensagem), { code: 'OMNI_EVIDENCIA_NAO_CONCEDE' })
}

/**
 * A porta do EN2.2: o pedido do dono, com a origem já verificada por quem chama no canal dele (reação
 * do número do dono, autorização literal no chat do bot ou na sessão do PC), entra no registro como
 * comando direto: a fonte que o avaliador lê. Evidência nunca entra por aqui. O canal gravado no
 * comando é o da origem verificada; declarar um canal e gravar outro é recusado. Mesmas opções e mesmo
 * retorno de `registrarComandoDoDono`, que só esta porta chama em produção (guarda no teste).
 */
export async function registrarPedidoDoDono(casa, { fonte, comando } = {}, opcoes = {}) {
  if (papelDaFonte(fonte) !== PAPEL_FONTE_DO_AVALIADOR) {
    const tipo = ehObjeto(fonte) && typeof fonte.tipo === 'string' && SEM_ESPACO.test(fonte.tipo) ? fonte.tipo.slice(0, 60) : 'fonte-sem-tipo'
    throw evidenciaNaoConcede(`Evidencia nao concede: ${tipo} nao vira comando do dono; so o pedido do dono com origem verificada entra no registro.`)
  }
  if (!ehObjeto(comando) || comando.canal !== fonte.origem.canal) {
    throw evidenciaNaoConcede('O comando do dono grava o mesmo canal verificado da origem do pedido.')
  }
  return registrarComandoDoDono(casa, comando, opcoes)
}

/**
 * Revogação pelo dono, só por acréscimo. Vale no instante em que é gravada: a próxima consulta já a vê,
 * qualquer que seja o instante que ela declare. Revogar de novo o mesmo alvo devolve a revogação que já
 * existe. O instante gravado é o real.
 */
export async function revogarAutoridade(casa, entrada) {
  const erros = []
  conferirChaves(entrada, 'entrada', erros, ['alvo', 'canal', 'motivo'])
  if (erros.length > 0) throw new Error(`Revogacao fora do contrato: ${erros.join('; ')}`)
  const em = agoraReal().toISOString()
  const revogacao = {
    id: `revogacao-${randomUUID()}`,
    alvo: entrada.alvo,
    em,
    canal: entrada.canal,
    motivo: entrada.motivo
  }
  const validacao = validarRevogacao(revogacao)
  if (!validacao.ok) throw new Error(`Revogacao fora do contrato: ${validacao.erros.join('; ')}`)
  return alterarRegistro(casa, (registro) => {
    const { tipo, id, geracao } = revogacao.alvo
    const existe = tipo === 'comando'
      ? registro.comandos.some((item) => item.id === id && item.geracao === geracao)
      : registro.concessoes.concessoes.some((item) => item.id === id && item.geracao === geracao)
    if (!existe) throw new Error(`Revogacao sem alvo no registro: ${tipo} ${id}#${geracao}.`)
    const anterior = registro.revogacoes.find((item) =>
      item.alvo.tipo === tipo && item.alvo.id === id && item.alvo.geracao === geracao)
    if (anterior) return { semMudanca: true, valor: structuredClone(anterior) }
    if (registro.revogacoes.length >= MAXIMO_REVOGACOES) throw new Error('Registro de revogacoes cheio: compactacao ainda nao existe.')
    registro.revogacoes.push(revogacao)
    return { valor: structuredClone(revogacao) }
  })
}

// EN4.5 · Autoridade entre máquinas (r35; NM56; 106.2b). Do registro, viajam no pacote da casa só as
// concessões (cada uma já diz a máquina dela e, para as outras, o frescor) e as revogações. Comandos do
// dono, consumos e recibos são presos à máquina onde o efeito acontece e ficam. Na importação nada é
// substituído: só restrição cresce sozinha (revogação, vencida, revogada); permissão nunca é promovida
// pelo pacote (EN2.5: nenhum código promove). A concessão que só existe no pacote entra como registro da
// máquina de origem, com o escopo de máquina e o frescor dela. O avaliador continua o único que decide: a
// concessão de outra máquina vale aqui só se nomear esta máquina e só até o frescor dela (julgarConcessao).
export const AUTORIDADE_QUE_VIAJA = Object.freeze(['concessoes', 'revogacoes'])
export const AUTORIDADE_QUE_FICA = Object.freeze(['comandos', 'consumos', 'recibos'])
const ORDEM_DO_ESTADO_DA_CONCESSAO = Object.freeze(['proposta', 'vigente', 'vencida', 'revogada'])
// Só restrição cresce sozinha na união: o pacote nunca promove permissão local (EN2.5).
const ESTADOS_QUE_RESTRINGEM = Object.freeze(['vencida', 'revogada'])

/** A parte do registro que viaja (cópia). */
export function autoridadeQueViaja(registro) {
  return { concessoes: structuredClone(registro.concessoes.concessoes), revogacoes: structuredClone(registro.revogacoes) }
}

function erroDeUniao(codigo, mensagem) {
  return Object.assign(new Error(mensagem), { code: codigo })
}

const chaveDaConcessao = (item) => `${item.id}\u0000${item.geracao}`
const chaveDaRevogacao = (item) => `${item.alvo.tipo}\u0000${item.alvo.id}\u0000${item.alvo.geracao}`
const ordemDoEstado = (item) => ORDEM_DO_ESTADO_DA_CONCESSAO.indexOf(item.estado)
// A concessão que chegou só substitui a local se a restringe (vencida ou revogada, e mais adiante).
const restringe = (chegou, local) => ESTADOS_QUE_RESTRINGEM.includes(chegou.estado) && ordemDoEstado(chegou) > ordemDoEstado(local)

/**
 * Une ao registro da casa a autoridade que chegou de outra máquina (pura; devolve o registro novo).
 * Revogação: acréscimo por alvo; a que a casa já tem para o mesmo alvo fica. Concessão: acréscimo por ID e
 * geração; a mesma concessão nos dois lados só muda se o que chegou a restringe (vencida ou revogada,
 * mais adiante que a local): revogada e vencida nunca voltam, e vigente do pacote não promove proposta
 * local (a local fica; a aprovação é do dono, nesta máquina). Lança OMNI_AUTORIDADE_RECEBIDA_FORA_DO_CONTRATO se o
 * que chegou não passa no validador, e OMNI_AUTORIDADE_UNIAO_PERDERIA se a união não cabe no registro ou
 * deixaria de fora qualquer revogação ou concessão dos dois lados: nada é cortado para caber.
 */
export function unirAutoridadeRecebida(atual, recebida) {
  const erros = []
  if (conferirChaves(recebida, 'recebida', erros, AUTORIDADE_QUE_VIAJA)) {
    if (!Array.isArray(recebida.concessoes)) erros.push('recebida.concessoes: precisa ser lista')
    else recebida.concessoes.forEach((item, i) => { for (const erro of validarConcessao(item).erros) erros.push(`recebida.concessoes[${i}]/${erro}`) })
    if (!Array.isArray(recebida.revogacoes)) erros.push('recebida.revogacoes: precisa ser lista')
    else recebida.revogacoes.forEach((item, i) => { for (const erro of validarRevogacao(item).erros) erros.push(`recebida.revogacoes[${i}]/${erro}`) })
  }
  if (erros.length > 0) {
    throw erroDeUniao('OMNI_AUTORIDADE_RECEBIDA_FORA_DO_CONTRATO', `Autoridade recebida fora do contrato: ${erros.slice(0, 3).join('; ')}`)
  }
  const proximo = structuredClone(atual)
  const concessoes = proximo.concessoes.concessoes
  for (const chegou of recebida.concessoes) {
    const i = concessoes.findIndex((item) => chaveDaConcessao(item) === chaveDaConcessao(chegou))
    if (i === -1) concessoes.push(structuredClone(chegou))
    else if (restringe(chegou, concessoes[i])) concessoes[i] = structuredClone(chegou)
  }
  const alvos = new Set(proximo.revogacoes.map(chaveDaRevogacao))
  const ids = new Set(proximo.revogacoes.map((item) => item.id))
  for (const chegou of recebida.revogacoes) {
    if (alvos.has(chaveDaRevogacao(chegou))) continue
    const revogacao = structuredClone(chegou)
    if (ids.has(revogacao.id)) revogacao.id = `revogacao-${randomUUID()}`
    proximo.revogacoes.push(revogacao)
    alvos.add(chaveDaRevogacao(revogacao))
    ids.add(revogacao.id)
  }
  // Conferência da união: cada revogação e cada concessão dos dois lados está no resultado; nenhuma
  // concessão local voltou de estado nem foi promovida, e a restrição que chegou valeu. Falhou, nada é gravado.
  const unidas = new Set(proximo.revogacoes.map(chaveDaRevogacao))
  const porChave = new Map(concessoes.map((item) => [chaveDaConcessao(item), item]))
  const locais = new Map(atual.concessoes.concessoes.map((item) => [chaveDaConcessao(item), item]))
  const final = (item) => porChave.get(chaveDaConcessao(item))
  const faltou = [
    ...[...atual.revogacoes, ...recebida.revogacoes].filter((item) => !unidas.has(chaveDaRevogacao(item))).map(chaveDaRevogacao),
    ...atual.concessoes.concessoes
      .filter((item) => !final(item) || ordemDoEstado(final(item)) < ordemDoEstado(item) ||
        (final(item).estado !== item.estado && !ESTADOS_QUE_RESTRINGEM.includes(final(item).estado)))
      .map(chaveDaConcessao),
    ...recebida.concessoes
      .filter((item) => !final(item) ||
        (locais.has(chaveDaConcessao(item)) ? restringe(item, locais.get(chaveDaConcessao(item))) && ordemDoEstado(final(item)) < ordemDoEstado(item) : false))
      .map(chaveDaConcessao)
  ]
  if (concessoes.length > MAXIMO_CONCESSOES || proximo.revogacoes.length > MAXIMO_REVOGACOES || faltou.length > 0) {
    throw erroDeUniao('OMNI_AUTORIDADE_UNIAO_PERDERIA',
      `A uniao da autoridade perderia registro: ${concessoes.length} concessoes (ate ${MAXIMO_CONCESSOES}), ` +
      `${proximo.revogacoes.length} revogacoes (ate ${MAXIMO_REVOGACOES}), ${faltou.length} de fora.`)
  }
  const validacao = validarRegistroAutoridade(proximo)
  if (!validacao.ok) {
    throw erroDeUniao('OMNI_AUTORIDADE_RECEBIDA_FORA_DO_CONTRATO', `Uniao fora do contrato: ${validacao.erros.slice(0, 3).join('; ')}`)
  }
  return proximo
}

/**
 * Para quem precisa de outra troca dentro do mesmo lock (a importação do pacote da casa): segura o lock do
 * registro, lê o atual e chama `uso(atual, gravar)`. `gravar(proximo)` é síncrono: valida e troca o arquivo
 * inteiro por rename, com o instante real em atualizadoEm. Sem `gravar`, o registro fica como estava.
 */
export async function comRegistroDeAutoridadeTravado(casa, uso) {
  const caminho = caminhoRegistroAutoridade(casa)
  await mkdir(dirname(caminho), { recursive: true })
  return withLocalFileLock(`${caminho}.lock`, async () => {
    const atual = await lerRegistroAutoridade(casa)
    const gravar = (proximo) => {
      const registro = { ...structuredClone(proximo), atualizadoEm: agoraReal().toISOString() }
      const validacao = validarRegistroAutoridade(registro)
      if (!validacao.ok) throw new Error(`Registro de autoridade recusado: ${validacao.erros.slice(0, 3).join('; ')}`)
      const temporario = `${caminho}.${process.pid}.${randomUUID()}.tmp`
      writeFileSync(temporario, `${JSON.stringify(registro, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
      try {
        renameSync(temporario, caminho)
      } catch (error) {
        rmSync(temporario, { force: true })
        throw error
      }
    }
    return uso(structuredClone(atual), gravar)
  }, POLITICA_DO_LOCK)
}

// EN2.5 · Concessão de política A/B1 preparada, não vigente (r34 AC17; D4 resolvida: preparo agora,
// aprovação do dono na implantação; P1-8; AO.5; 65; 106.2b). O rascunho entra no registro de concessões
// no formato que o EN2.1 já grava e lê (106.2b, mesmo validador da fundação), sempre como proposta, e
// proposta não vale (julgarConcessao). Esta API não recebe estado: não há caminho de código que
// promova a proposta; escopo errado vira nova versão (geração nova, também proposta), nunca edição.
export const ESTADO_DA_PROPOSTA = 'proposta'
// Nunca entram em concessão prévia (106.2b): push, PR, merge e publicação ficam com o dono.
export const OPERACOES_FORA_DE_CONCESSAO = Object.freeze(['git.push', 'git.pr', 'git.merge', 'release.publicar'])
const ENTRADA_PROPOSTA_OBRIGATORIA = Object.freeze(['id', 'escopo', 'limite', 'validade', 'canal'])
const ENTRADA_PROPOSTA_OPCIONAL = Object.freeze(['maquina', 'outrasMaquinas'])

function congelarFundo(valor) {
  if (valor !== null && typeof valor === 'object') {
    for (const item of Object.values(valor)) congelarFundo(item)
    Object.freeze(valor)
  }
  return valor
}

/**
 * Escopo do rascunho da rotina (linha do EN2.5 no plano): classes A e B1; alvo = ramo isolado, árvore
 * isolada ou casa de teste; escrita de arquivo e commit local; nunca push. Uma vez por ciclo. A validade
 * e o canal ficam para quem prepara (rascunhoDaConcessaoDaRotina); o estado não existe na entrada.
 */
export const RASCUNHO_CONCESSAO_ROTINA = congelarFundo({
  id: 'politica-rotina-a-b1',
  escopo: {
    classes: ['A', 'B1'],
    alvos: [
      { recurso: 'omni-agent:ramo-isolado', operacoes: ['arquivo.escrever', 'git.commit-local'], ambiente: 'casa' },
      { recurso: 'omni-agent:arvore-isolada', operacoes: ['arquivo.escrever', 'git.commit-local'], ambiente: 'casa' },
      { recurso: 'omni:casa-de-teste', operacoes: ['arquivo.escrever'], ambiente: 'teste' }
    ]
  },
  limite: { quantidadePorCiclo: 1, versoes: [] }
})

/** Entrada de registrarConcessaoProposta para o rascunho da rotina (cópia nova a cada chamada). */
export function rascunhoDaConcessaoDaRotina({ validade, canal, maquina } = {}) {
  return {
    ...structuredClone(RASCUNHO_CONCESSAO_ROTINA),
    validade: ehObjeto(validade) ? { ...validade } : validade,
    canal,
    ...(maquina === undefined ? {} : { maquina })
  }
}

// Forma canônica do que a entrada decide (sem estado, geração nem instantes): compara versões.
function conteudoDaProposta(concessao) {
  return JSON.stringify({
    canal: concessao.concedidaPor.canal,
    classes: concessao.escopo.classes,
    alvos: concessao.escopo.alvos.map((alvo) => ({ recurso: alvo.recurso, operacoes: alvo.operacoes, ambiente: alvo.ambiente })),
    maquina: concessao.maquina,
    outrasMaquinas: concessao.outrasMaquinas.map((item) => ({ maquina: item.maquina, frescorAte: item.frescorAte })),
    limite: { quantidadePorCiclo: concessao.limite.quantidadePorCiclo, versoes: concessao.limite.versoes },
    validade: { de: concessao.validade.de, ate: concessao.validade.ate }
  })
}

/**
 * Grava o rascunho de uma concessão de política, sempre como proposta (EN2.5). Entrada fechada: id,
 * escopo, limite, validade e canal (do dono, por onde a aprovação virá), mais máquina e outras máquinas
 * opcionais; estado, geração, instantes, condições e revogação não são da entrada. Operação de push,
 * PR, merge ou publicação é recusada. O instante gravado é o real e as condições são as fixas de 106.2b.
 * O mesmo conteúdo do rascunho mais recente devolve o que existe, sem gravar; conteúdo diferente vira
 * geração nova, também proposta; nenhuma concessão já gravada é editada.
 */
export async function registrarConcessaoProposta(casa, entrada) {
  const erros = []
  if (!ehObjeto(entrada)) {
    erros.push('entrada: precisa ser objeto')
  } else {
    for (const campo of ENTRADA_PROPOSTA_OBRIGATORIA) if (!Object.hasOwn(entrada, campo)) erros.push(`entrada.${campo}: ausente`)
    for (const campo of Object.keys(entrada)) {
      if (campo === 'estado') erros.push('entrada.estado: fora do contrato; esta API so grava proposta e quem aprova e o dono, na implantacao')
      else if (![...ENTRADA_PROPOSTA_OBRIGATORIA, ...ENTRADA_PROPOSTA_OPCIONAL].includes(campo)) erros.push(`entrada.${campo}: fora do contrato`)
    }
  }
  if (erros.length > 0) throw new Error(`Concessao proposta fora do contrato: ${erros.join('; ')}`)
  const operacoes = Array.isArray(entrada.escopo?.alvos)
    ? entrada.escopo.alvos.flatMap((alvo) => (Array.isArray(alvo?.operacoes) ? alvo.operacoes : []))
    : []
  const proibidas = [...new Set(operacoes.filter((operacao) => OPERACOES_FORA_DE_CONCESSAO.includes(operacao)))]
  if (proibidas.length > 0) {
    throw new Error(`Concessao proposta fora do contrato: ${proibidas.join(', ')} nunca entra em concessao previa (106.2b).`)
  }
  // Valida a forma que vai para o disco: o validador da fundação deixa passar campo undefined em memória,
  // que some na serialização e deixaria o registro ilegível na leitura seguinte.
  const proposta = JSON.parse(JSON.stringify({
    id: entrada.id,
    geracao: 1,
    estado: ESTADO_DA_PROPOSTA,
    concedidaPor: { canal: entrada.canal },
    concedidaEm: agoraReal().toISOString(),
    escopo: entrada.escopo,
    maquina: entrada.maquina ?? maquinaAtual(),
    outrasMaquinas: entrada.outrasMaquinas ?? [],
    limite: entrada.limite,
    validade: entrada.validade,
    condicoes: [...CONDICOES_CONCESSAO],
    revogacao: null
  }))
  const validacao = validarConcessao(proposta)
  if (!validacao.ok) throw new Error(`Concessao proposta fora do contrato: ${validacao.erros.join('; ')}`)
  const conteudo = conteudoDaProposta(proposta)
  return alterarRegistro(casa, (registro) => {
    const lista = registro.concessoes.concessoes
    const ultima = lista
      .filter((item) => item.id === proposta.id)
      .reduce((maior, item) => (maior === null || item.geracao > maior.geracao ? item : maior), null)
    if (ultima && ultima.estado === ESTADO_DA_PROPOSTA && conteudoDaProposta(ultima) === conteudo) {
      return { semMudanca: true, valor: structuredClone(ultima) }
    }
    if (lista.length >= MAXIMO_CONCESSOES) throw new Error('Registro de concessoes cheio: compactacao ainda nao existe.')
    const nova = { ...structuredClone(proposta), geracao: (ultima?.geracao ?? 0) + 1 }
    lista.push(nova)
    return { valor: structuredClone(nova) }
  })
}

/**
 * Monta a consulta da interface única (o ID nasce aqui quando o chamador não dá um). Só as chaves da
 * interface entram: texto, autorização declarada ou qualquer outro campo do pedido fica de fora.
 */
export function montarConsulta(pedido = {}) {
  const { consultaId, momento, efeito, alvo, origem, geracao = null, concessaoCitada = null } = ehObjeto(pedido) ? pedido : {}
  return {
    schemaVersion: 1,
    contract: CONTRATO_AVALIADOR,
    consultaId: consultaId ?? `consulta-${randomUUID()}`,
    momento,
    efeito: ehObjeto(efeito)
      ? { classe: efeito.classe, operacao: efeito.operacao, fronteiras: Array.isArray(efeito.fronteiras) ? [...efeito.fronteiras] : efeito.fronteiras }
      : efeito,
    alvo: ehObjeto(alvo) ? { recurso: alvo.recurso, ambiente: alvo.ambiente, maquina: alvo.maquina } : alvo,
    origem: ehObjeto(origem) ? { modo: origem.modo, canal: origem.canal, verificada: origem.verificada } : origem,
    geracao: ehObjeto(geracao) ? { tipo: geracao.tipo, id: geracao.id, geracao: geracao.geracao } : geracao,
    concessaoCitada: ehObjeto(concessaoCitada) ? { id: concessaoCitada.id, geracao: concessaoCitada.geracao } : concessaoCitada
  }
}

function alvoCoberto(alvos, consulta) {
  return alvos.some((alvo) =>
    alvo.recurso === consulta.alvo.recurso &&
    alvo.ambiente === consulta.alvo.ambiente &&
    alvo.operacoes.includes(consulta.efeito.operacao))
}

// Revogação registrada vale para toda consulta que a lê, qualquer que seja o instante: o registro é
// lido no momento da consulta, então ela já aconteceu. `em` é só o registro de quando.
function revogado(registro, tipo, item) {
  return registro.revogacoes.some((revogacao) =>
    revogacao.alvo.tipo === tipo &&
    revogacao.alvo.id === item.id &&
    revogacao.alvo.geracao === item.geracao)
}

// Uso único vale para a missão inteira (todas as gerações): consumida uma vez, não abre de novo.
function consumidoNaMissao(registro, comando) {
  return registro.consumos.some((consumo) => {
    const alvo = registro.comandos.find((item) => item.id === consumo.alvo.id && item.geracao === consumo.alvo.geracao)
    return alvo?.missao.id === comando.missao.id
  })
}

// Comando do dono: vale no modo direto e na delegação que age pela mesma missão. Concessão de política
// (106.2b): só a rotina usa (EN2.5); comando revogado não é contornado por ela no direto nem na delegação.
function julgarComando(registro, comando, consulta, instante) {
  if (!['direto', 'delegado'].includes(consulta.origem.modo)) return null
  const missao = consulta.geracao
  if (missao?.tipo !== 'missao' || missao.id !== comando.missao.id || missao.geracao !== comando.missao.geracao) {
    return { motivo: 'fora-do-escopo', regra: 'outra-missao' }
  }
  if (!comando.classes.includes(consulta.efeito.classe)) return { motivo: 'fora-do-escopo', regra: 'classe' }
  if (!alvoCoberto(comando.alvos, consulta)) return { motivo: 'fora-do-escopo', regra: 'alvo' }
  if (comando.maquina !== consulta.alvo.maquina) return { motivo: 'fora-do-escopo', regra: 'maquina' }
  if (consulta.origem.modo !== 'direto' &&
    (consulta.efeito.fronteiras.length > 0 || CLASSES_SO_DO_DONO.includes(consulta.efeito.classe))) {
    return { motivo: 'fronteira-exige-dono', regra: 'so-o-dono-direto' }
  }
  if (consulta.efeito.fronteiras.some((fronteira) => !comando.fronteiras.includes(fronteira))) {
    return { motivo: 'fronteira-exige-dono', regra: 'fronteira-nao-aceita-no-comando' }
  }
  if (revogado(registro, 'comando', comando)) return { motivo: 'concessao-revogada', regra: 'revogacao' }
  // O recibo do uso que consumiu não é uso novo: só o despacho e o antes do efeito esbarram no consumo.
  if (comando.usoUnico && consulta.momento !== 'recibo' && consumidoNaMissao(registro, comando)) {
    return { motivo: 'limite-esgotado', regra: 'uso-unico-consumido' }
  }
  if (instante < Date.parse(comando.janela.de) || instante >= Date.parse(comando.janela.ate)) {
    return { motivo: 'concessao-vencida', regra: 'fora-da-janela' }
  }
  return {
    permitir: true,
    motivo: consulta.origem.modo === 'direto' ? 'dono-direto-verificado' : 'concessao-vigente',
    concessao: { id: comando.id, geracao: comando.geracao },
    validaAte: comando.janela.ate,
    fonte: 'comando'
  }
}

function julgarConcessao(registro, concessao, consulta, instante) {
  if (concessao.estado === 'proposta') return { motivo: 'sem-concessao-registrada', regra: 'proposta-nao-vale' }
  if (!concessao.escopo.classes.includes(consulta.efeito.classe)) return { motivo: 'fora-do-escopo', regra: 'classe' }
  if (!alvoCoberto(concessao.escopo.alvos, consulta)) return { motivo: 'fora-do-escopo', regra: 'alvo' }
  const outra = concessao.outrasMaquinas.find((item) => item.maquina === consulta.alvo.maquina) ?? null
  if (concessao.maquina !== consulta.alvo.maquina && !outra) return { motivo: 'fora-do-escopo', regra: 'maquina' }
  if (consulta.efeito.fronteiras.length > 0) return { motivo: 'fronteira-exige-dono', regra: 'fronteira' }
  if (concessao.estado === 'revogada' || concessao.revogacao !== null || revogado(registro, 'concessao', concessao)) {
    return { motivo: 'concessao-revogada', regra: 'revogacao' }
  }
  if (concessao.estado === 'vencida' || instante < Date.parse(concessao.validade.de) || instante >= Date.parse(concessao.validade.ate)) {
    return { motivo: 'concessao-vencida', regra: 'fora-da-validade' }
  }
  if (concessao.maquina !== consulta.alvo.maquina && instante >= Date.parse(outra.frescorAte)) {
    return { motivo: 'frescor-vencido', regra: 'frescor-da-outra-maquina' }
  }
  const limites = [Date.parse(concessao.validade.ate), ...(concessao.maquina === consulta.alvo.maquina ? [] : [Date.parse(outra.frescorAte)])]
  return {
    permitir: true,
    motivo: 'concessao-vigente',
    concessao: { id: concessao.id, geracao: concessao.geracao },
    validaAte: new Date(Math.min(...limites)).toISOString(),
    fonte: 'concessao'
  }
}

function decisao(consultaId, resultado, motivo, concessao, avaliadoEm, validaAte) {
  return {
    schemaVersion: 1,
    contract: CONTRATO_AVALIADOR,
    consultaId,
    resultado,
    motivo,
    concessao,
    avaliadoEm,
    validaAte
  }
}

/**
 * O avaliador único (pura; nunca lança). Lê só a consulta e o registro: texto de turno, de missão, de
 * pedido ou de memória não entra aqui por construção (a consulta é fechada).
 */
export function decidirAutoridade(registro, consulta, agora = new Date()) {
  const instante = momentoDe(agora).getTime()
  const avaliadoEm = new Date(instante).toISOString()
  const validacao = validarConsulta(consulta)
  if (!validacao.ok) {
    const id = textoCurto(consulta?.consultaId) ? consulta.consultaId : 'consulta-invalida'
    return {
      decisao: decisao(id, 'negar', 'origem-indeterminada', null, avaliadoEm, null),
      detalhe: { regra: 'consulta-fora-do-contrato', erros: validacao.erros.slice(0, 5) }
    }
  }
  const id = consulta.consultaId
  if (consulta.efeito.classe === 'leitura') {
    return { decisao: decisao(id, 'permitir', 'leitura-sem-efeito', null, avaliadoEm, null), detalhe: { regra: 'leitura-continua' } }
  }
  if (consulta.origem.modo === 'indeterminada') {
    return { decisao: decisao(id, 'negar', 'origem-indeterminada', null, avaliadoEm, null), detalhe: { regra: 'autoridade-zero' } }
  }
  if (!registro || !validarRegistroAutoridade(registro).ok) {
    return { decisao: decisao(id, 'negar', 'sem-concessao-registrada', null, avaliadoEm, null), detalhe: { regra: 'registro-ilegivel' } }
  }
  const citada = consulta.concessaoCitada
  const ehACitada = (item) => !citada || (item.id === citada.id && item.geracao === citada.geracao)
  const daRotina = consulta.origem.modo === 'rotina'
  const julgamentos = [
    ...registro.comandos.filter(ehACitada).map((comando) => julgarComando(registro, comando, consulta, instante)),
    ...(daRotina ? registro.concessoes.concessoes.filter(ehACitada).map((concessao) => julgarConcessao(registro, concessao, consulta, instante)) : [])
  ].filter(Boolean)
  const permitido = julgamentos.find((item) => item.permitir === true)
  if (permitido) {
    const resultado = decisao(id, 'permitir', permitido.motivo, permitido.concessao, avaliadoEm, permitido.validaAte)
    const par = validarParConsultaDecisao(consulta, resultado)
    if (par.ok) return { decisao: resultado, detalhe: { regra: 'registro-concede', fonte: permitido.fonte } }
    return { decisao: decisao(id, 'negar', 'fronteira-exige-dono', null, avaliadoEm, null), detalhe: { regra: 'invariante-do-par', erros: par.erros } }
  }
  const negacoes = julgamentos.filter((item) => ORDEM_DA_NEGACAO.includes(item.motivo))
  const maisLonge = negacoes.sort((a, b) => ORDEM_DA_NEGACAO.indexOf(b.motivo) - ORDEM_DA_NEGACAO.indexOf(a.motivo))[0]
  return {
    decisao: decisao(id, 'negar', maisLonge?.motivo ?? 'sem-concessao-registrada', null, avaliadoEm, null),
    detalhe: {
      regra: maisLonge?.regra ??
        (julgamentos.some((item) => item.regra === 'proposta-nao-vale')
          ? 'proposta-nao-vale'
          : citada ? 'citada-inexistente' : 'nada-no-registro'),
      registrosConferidos: julgamentos.length
    }
  }
}

function decidirSemLancar(registro, consulta, agora) {
  try {
    return decidirAutoridade(registro, consulta, agora)
  } catch {
    // Defesa: o avaliador puro não lança; se lançar, nega este efeito e não atravessa a fronteira.
    const id = textoCurto(consulta?.consultaId) ? consulta.consultaId : 'consulta-invalida'
    return {
      decisao: decisao(id, 'negar', 'sem-concessao-registrada', null, agora.toISOString(), null),
      detalhe: { regra: 'avaliador-falhou' }
    }
  }
}

/**
 * Consulta o avaliador no momento dado. Relê o registro a cada chamada (a revogação vale na hora) e
 * decide no relógio real: nenhum instante do chamador congela, adianta ou estica a janela. O `at` de
 * quem chama não decide nada: fica gravado como `instanteDeclarado`, ao lado do instante real usado
 * (`avaliadoEm`). O instante fixo só existe no avaliador puro e na costura de prova do módulo.
 * Nunca lança: registro ilegível, de versão futura, casa inválida ou erro do Windows na leitura
 * (EPERM/EBUSY de arquivo em troca) viram negar, só neste efeito. A leitura não pega o lock: quem
 * grava troca o arquivo inteiro por rename, então quem lê vê o registro antigo ou o novo, nunca meio.
 * Não há opção de passar registro, leitor ou relógio: a única fonte é o arquivo da casa.
 */
export async function consultarAvaliador(casa, pedido = {}, { at, fonte = null } = {}) {
  const inicio = performance.now()
  const consulta = montarConsulta(pedido)
  let lido = null
  let erroDoRegistro = null
  const precisaDoRegistro = ehObjeto(consulta.efeito) && consulta.efeito.classe !== 'leitura' &&
    ehObjeto(consulta.origem) && consulta.origem.modo !== 'indeterminada'
  if (precisaDoRegistro) {
    try {
      lido = await costura.lerRegistro(casa)
    } catch (error) {
      lido = null
      erroDoRegistro = codigoDoErro(error)
    }
  }
  const { decisao: resultado, detalhe } = decidirSemLancar(lido, consulta, agoraReal())
  return {
    consulta,
    decisao: resultado,
    detalhe: {
      ...detalhe,
      instanteDeclarado: instanteDeclarado(at),
      ...(erroDoRegistro ? { erroDoRegistro } : {}),
      ...(fonte ? { fonteReconhecida: fonte } : {})
    },
    ms: performance.now() - inicio
  }
}

/**
 * Consumo de um comando de uso único, dentro do registro e sob o lock: a consulta imediatamente antes
 * do efeito e o consumo saem da mesma leitura, então de dois consumidores concorrentes só um consome (o
 * outro recebe limite-esgotado). `execucao` amarra o consumo a quem executa (visita ou Actions). Nunca
 * lança: registro indisponível (lock, EPERM, versão futura) nega.
 */
export async function consumirComandoDoDono(casa, { pedido, comando, execucao = null, at } = {}) {
  const inicio = performance.now()
  const consulta = montarConsulta({ ...pedido, consultaId: undefined, momento: 'antes-do-efeito', concessaoCitada: comando ?? null })
  const declarado = instanteDeclarado(at)
  const negado = (regra, extra = {}) => ({
    consulta,
    decisao: decisao(textoCurto(consulta.consultaId) ? consulta.consultaId : 'consulta-invalida', 'negar', 'sem-concessao-registrada', null, agoraReal().toISOString(), null),
    detalhe: { regra, instanteDeclarado: declarado, ...extra },
    consumo: null,
    ms: performance.now() - inicio
  })
  if (execucao !== null && !validarConsumo({ id: 'conferencia', alvo: { tipo: 'comando', id: 'conferencia', geracao: 1 }, em: new Date(0).toISOString(), execucao }).ok) {
    return negado('execucao-fora-do-contrato')
  }
  try {
    return await alterarRegistro(casa, (registro) => {
      const agora = agoraReal()
      const { decisao: resultado, detalhe } = decidirSemLancar(registro, consulta, agora)
      const base = { consulta, decisao: resultado, detalhe: { ...detalhe, instanteDeclarado: declarado } }
      const alvo = resultado.resultado === 'permitir' && detalhe.fonte === 'comando'
        ? registro.comandos.find((item) => item.id === resultado.concessao.id && item.geracao === resultado.concessao.geracao)
        : null
      if (!alvo || alvo.usoUnico !== true) {
        const naoConsumivel = resultado.resultado === 'permitir'
        return {
          semMudanca: true,
          valor: naoConsumivel
            ? { ...negado('comando-sem-uso-unico'), consulta }
            : { ...base, consumo: null, ms: performance.now() - inicio }
        }
      }
      if (registro.consumos.length >= MAXIMO_CONSUMOS) throw new Error('Registro de consumos cheio: compactacao ainda nao existe.')
      const consumo = {
        id: `consumo-${randomUUID()}`,
        alvo: { tipo: 'comando', id: alvo.id, geracao: alvo.geracao },
        em: agora.toISOString(),
        execucao: execucao === null ? null : { tipo: execucao.tipo, id: execucao.id }
      }
      registro.consumos.push(consumo)
      return { valor: { ...base, consumo: structuredClone(consumo), ms: performance.now() - inicio } }
    })
  } catch (error) {
    return negado('registro-ilegivel', { erroDoRegistro: codigoDoErro(error) })
  }
}

/**
 * Grava o recibo (terceiro momento) de um consumo, com o ID da consulta do recibo. Só por acréscimo e
 * um por consumo: o primeiro vale; gravar de novo devolve o que já existe. É a fonte da métrica "usos
 * sem recibo" (usosSemRecibo). A consulta precisa ser a do momento recibo.
 */
export async function registrarReciboDoConsumo(casa, { consumo, consulta } = {}) {
  if (!textoCurto(consumo)) throw new Error('Recibo fora do contrato: falta o ID do consumo.')
  if (consulta?.consulta?.momento !== 'recibo' || !ehObjeto(consulta?.decisao)) {
    throw new Error('Recibo fora do contrato: a consulta precisa ser a do momento recibo.')
  }
  const recibo = {
    id: `recibo-${randomUUID()}`,
    consumo,
    consulta: consulta.decisao.consultaId,
    resultado: consulta.decisao.resultado,
    motivo: consulta.decisao.motivo,
    em: agoraReal().toISOString()
  }
  const validacao = validarRecibo(recibo)
  if (!validacao.ok) throw new Error(`Recibo fora do contrato: ${validacao.erros.join('; ')}`)
  return alterarRegistro(casa, (registro) => {
    if (!registro.consumos.some((item) => item.id === consumo)) throw new Error(`Recibo sem consumo no registro: ${consumo}.`)
    const anterior = registro.recibos.find((item) => item.consumo === consumo)
    if (anterior) return { semMudanca: true, valor: structuredClone(anterior) }
    if (registro.recibos.length >= MAXIMO_RECIBOS) throw new Error('Registro de recibos cheio: compactacao ainda nao existe.')
    registro.recibos.push(recibo)
    return { valor: structuredClone(recibo) }
  })
}

/** Métrica do uso real: consumos sem recibo gravado (zero depois que cada efeito fecha). */
export function usosSemRecibo(registro) {
  const recebidos = new Set((registro?.recibos ?? []).map((item) => item.consumo))
  return (registro?.consumos ?? [])
    .filter((item) => !recebidos.has(item.id))
    .map((item) => ({ consumo: item.id, execucao: item.execucao, em: item.em }))
}

/** Resumo de uma consulta para recibo: IDs, resultado, motivo e os dois instantes; nada de texto bruto. */
export function resumoDaConsulta(resultado) {
  if (!resultado?.decisao) return null
  return {
    consultaId: resultado.decisao.consultaId,
    momento: resultado.consulta?.momento ?? null,
    resultado: resultado.decisao.resultado,
    motivo: resultado.decisao.motivo,
    concessao: resultado.decisao.concessao,
    avaliadoEm: resultado.decisao.avaliadoEm,
    instanteDeclarado: resultado.detalhe?.instanteDeclarado ?? null,
    validaAte: resultado.decisao.validaAte
  }
}

/**
 * Executa um efeito sob as três consultas. Negado no despacho ou imediatamente antes: volta a
 * preparado, sem efeito. Negado no recibo (revogação ou janela que fechou com o efeito em curso):
 * incerta, com a leitura de volta no destino. O erro do próprio efeito é relançado com as consultas
 * anexadas em `erro.autoridade`.
 */
export async function executarEfeitoComAutoridade(casa, { pedido, despacho, efeito, readback, at, fonte = null } = {}) {
  if (typeof efeito !== 'function') throw new Error('Efeito sob autoridade precisa ser uma funcao.')
  const consultar = (momento) => consultarAvaliador(casa, { ...pedido, consultaId: undefined, momento }, { at, fonte })
  const consultas = { despacho: null, antesDoEfeito: null, recibo: null }
  const noDespacho = despacho ?? await consultar('despacho')
  consultas.despacho = resumoDaConsulta(noDespacho)
  const fim = (estado, motivo, extra = {}) => ({
    estado,
    motivo,
    efeitoExecutado: false,
    resultado: null,
    readback: null,
    consultas,
    msAntesDoEfeito: null,
    ...extra
  })
  if (noDespacho.decisao.resultado !== 'permitir') return fim('preparado', noDespacho.decisao.motivo)
  const antes = await consultar('antes-do-efeito')
  consultas.antesDoEfeito = resumoDaConsulta(antes)
  if (antes.decisao.resultado !== 'permitir') return fim('preparado', antes.decisao.motivo, { msAntesDoEfeito: antes.ms })
  let resultado
  try {
    resultado = await efeito({ consulta: consultas.antesDoEfeito })
  } catch (error) {
    const recibo = await consultar('recibo')
    consultas.recibo = resumoDaConsulta(recibo)
    let leitura = null
    if (typeof readback === 'function') {
      try { leitura = await readback({ resultado: null, erro: error }) } catch { leitura = null }
    }
    if (error && typeof error === 'object') error.autoridade = { consultas, estado: 'incerta', readback: leitura }
    throw error
  }
  const recibo = await consultar('recibo')
  consultas.recibo = resumoDaConsulta(recibo)
  if (recibo.decisao.resultado !== 'permitir') {
    let leitura = null
    if (typeof readback === 'function') {
      try { leitura = await readback({ resultado, erro: null }) } catch { leitura = null }
    }
    return {
      estado: 'incerta',
      motivo: recibo.decisao.motivo,
      efeitoExecutado: true,
      resultado,
      readback: leitura,
      consultas,
      msAntesDoEfeito: antes.ms
    }
  }
  return {
    estado: 'aplicado',
    motivo: antes.decisao.motivo,
    efeitoExecutado: true,
    resultado,
    readback: null,
    consultas,
    msAntesDoEfeito: antes.ms
  }
}

/** Bloco de autoridade para gravar no recibo de um efeito: os IDs das consultas, o estado e o motivo. */
export function reciboDeAutoridade(execucao) {
  const ids = ['despacho', 'antesDoEfeito', 'recibo']
    .map((momento) => execucao?.consultas?.[momento]?.consultaId ?? null)
  return {
    consultas: ids,
    consultaPreEfeito: execucao?.consultas?.antesDoEfeito?.consultaId ?? null,
    estado: execucao?.estado ?? null,
    motivo: execucao?.motivo ?? null
  }
}

/** Origem do dono num canal dele, já verificado por quem chama (nunca por texto). */
export function origemDoDono(canal) {
  return CANAIS_DO_DONO.includes(canal) ? { modo: 'direto', canal, verificada: true } : { ...ORIGEM_INDETERMINADA }
}

/**
 * Origem de uma delegação pela fonte do envelope do ciclo operacional. As fontes reconhecidas
 * (autocorreção permanente antiga, legado sem escopo, delegação não rastreada) nunca concedem.
 */
export function origemDaFonteDeDelegacao(source) {
  const reconhecida = Object.hasOwn(FONTES_RECONHECIDAS_SEM_CONCESSAO, source ?? '')
    ? FONTES_RECONHECIDAS_SEM_CONCESSAO[source]
    : null
  if (reconhecida?.modo === 'rotina') return { origem: { ...ORIGEM_ROTINA }, reconhecida }
  if (reconhecida) return { origem: { ...ORIGEM_INDETERMINADA }, reconhecida }
  if (['owner-intent', 'owner-expansion', 'inherited-authority', 'delegation-briefing'].includes(source)) {
    return { origem: { ...ORIGEM_DELEGADA }, reconhecida: null }
  }
  return { origem: { ...ORIGEM_INDETERMINADA }, reconhecida: null }
}

/** Classe do avaliador para as classes de efeito da porta de delegação (leitura só se tudo for leitura). */
export function efeitoDaDelegacao(effectClasses = []) {
  const classes = new Set(Array.isArray(effectClasses) ? effectClasses : [])
  if (classes.size > 0 && [...classes].every((item) => item === 'read')) {
    return { classe: 'leitura', operacao: 'delegacao.executar', fronteiras: [] }
  }
  const fronteiras = []
  if (classes.has('destructive')) fronteiras.push('destructive')
  if (classes.has('financial')) fronteiras.push('financial')
  if (classes.has('privilege')) fronteiras.push('privilege-expansion')
  if (classes.has('remote-write')) fronteiras.push('external-publication')
  const classe = classes.has('destructive') || classes.has('financial')
    ? 'F'
    : classes.has('privilege') ? 'D' : classes.has('remote-write') ? 'C' : 'B1'
  return { classe, operacao: 'delegacao.executar', fronteiras }
}

/** Origem de uma execução do Actions pela procedência provada (tela é do dono; ponte nunca é). */
export function origemDaExecucaoActions(de) {
  if (de === 'weriton') return origemDoDono('tela')
  if (de === 'rick' || de === 'conversa') return { modo: 'delegado', canal: 'actions', verificada: false }
  return { ...ORIGEM_INDETERMINADA }
}

/**
 * AU-03 · Política do efeito nos dois caminhos que hoje só registram a consulta: a porta de delegação
 * e o carteiro do Actions. `registro` é o comportamento de hoje e o padrão: consulta no despacho,
 * gravada, sem bloquear. `sempre` consulta também imediatamente antes do efeito e não deixa sair
 * nenhuma mutação negada. `risco` faz a mesma consulta e só barra a negada de classe acima de B1 ou
 * com fronteira. Nenhum chamador de produção passa outra política: ligar é decisão do dono. Desde a
 * opção (c) o carteiro consulta pela missão e geração da execução, e o comando do dono daquela geração
 * dá `permitir`; a porta de delegação segue com a geração de despacho (o comando não casa lá e a
 * concessão só vale para a rotina), e `sempre` pararia a autocorreção que não for rotina com concessão.
 */
export const POLITICAS_NO_EFEITO = Object.freeze(['registro', 'risco', 'sempre'])
export const POLITICA_NO_EFEITO_PADRAO = 'registro'
// A política que só registra é `registro` pelo nome, não "a que for o padrão": trocar o padrão para
// `sempre` tem que ligar a consulta antes do efeito, não desligá-la (achado da rodada 2 do AU-03).
export const POLITICA_SO_REGISTRO = 'registro'
const CLASSES_SEM_RISCO_NO_EFEITO = Object.freeze(['leitura', 'A', 'B1'])

/** A política pede a consulta imediatamente antes do efeito? Só `registro` dispensa. */
export function exigeConsultaNoEfeito(politica) {
  return validarPoliticaNoEfeito(politica) !== POLITICA_SO_REGISTRO
}

export function validarPoliticaNoEfeito(politica) {
  if (!POLITICAS_NO_EFEITO.includes(politica)) {
    throw new Error(`Politica do efeito fora do contrato: ${String(politica)} (${POLITICAS_NO_EFEITO.join(', ')}).`)
  }
  return politica
}

/**
 * Decide se a consulta imediatamente antes do efeito barra o efeito, pela política. Falha fechada:
 * consulta ausente conta como negada; o risco sai do efeito pedido, não da resposta.
 */
export function bloqueiaNoEfeito(politica, { efeito, resultado } = {}) {
  validarPoliticaNoEfeito(politica)
  if (politica === 'registro') return false
  if (resultado?.decisao?.resultado === 'permitir') return false
  if (politica === 'sempre') return true
  const fronteiras = efeito?.fronteiras
  return !CLASSES_SEM_RISCO_NO_EFEITO.includes(efeito?.classe) || !Array.isArray(fronteiras) || fronteiras.length > 0
}
