// EN1.5 · Contrato único de publicação (r34 V5, A24, M52; 106.1, 106.3; P0-4, E6).
// EN2.1 · A publicação consulta o avaliador (r34 P0-1, V7, V31, AC13).
//
// Um contrato só (contratos/atualizacao/publicacao.json), lido pelos dois caminhos de release
// (personalidade e operacional) e pelo adaptador Git antes de montar qualquer `git push`.
// - Preparar é B1: materializa, roda os gates, calcula a impressão e devolve a árvore como estava.
//   Nunca faz commit, push nem instalação. Antes de preparar, o avaliador é consultado: a rotina
//   prepara só com concessão vigente no registro (106.1 B1; sem ela, espera autoridade).
// - Publicar é C: commit no ramo publicado, push e instalação. Só com a flag explícita
//   `publicar: true`, `classe: 'C'` e o comando direto do dono registrado na casa para este item,
//   citado pelo pedido (`comando` e `missao`). A autorização deixou de ser declarada pelo chamador:
//   quem decide é o avaliador, que lê o registro (janela, missão, alvo, revogação) a cada consulta.
// - Concessão prévia nunca cobre C (106.2b); o juiz local não é autoridade de publicação (106.3).
// - Contrato ilegível ou contraditório fecha: nada publica.
//
// As classes e os canais do dono vêm do avaliador da fundação, pelo módulo de autoridade no efeito
// (runtime/autoridade-efeito.mjs, o único do runtime que o importa). Nenhum caminho automático do
// runtime (eval, varredura, automação de melhorias) passa `publicacao`.

import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

import {
  CANAIS_DO_DONO,
  CLASSES_CONCEDIVEIS,
  CLASSES_EFEITO,
  ORIGEM_ROTINA,
  consultarAvaliador,
  lerRegistroAutoridade,
  maquinaAtual,
  origemDoDono,
  resumoDaConsulta
} from './autoridade-efeito.mjs'

export { CANAIS_DO_DONO, CLASSES_CONCEDIVEIS, CLASSES_EFEITO }

export const CONTRATO_PUBLICACAO = 'omni-publication-v1'
export const CAMINHOS_PUBLICACAO = Object.freeze(['personalidade', 'operacional'])
export const RESULTADO_PREPARADO = 'prepared-awaiting-owner'
export const RESULTADO_AGUARDANDO_DONO = 'awaiting-owner-authorization'
export const RESULTADO_AGUARDANDO_AUTORIDADE = 'awaiting-authority'
export const RESULTADO_AUTORIDADE_INCERTA = 'authority-revoked-in-flight'
export const OPERACAO_PREPARAR = 'release.preparar'
export const OPERACAO_PUBLICAR = 'release.publicar'
export const AMBIENTE_PADRAO = 'casa'

const HASH_SHA256 = /^[a-f0-9]{64}$/
const SEM_ESPACO = /^\S{1,300}$/
const CAMINHO_CONTRATO = new URL('../contratos/atualizacao/publicacao.json', import.meta.url)
const CAMINHO_VARREDURA = new URL('../contratos/aprendizado/varredura-diaria.json', import.meta.url)
const CAMINHO_EVAL = new URL('../contratos/eval/execucao-automatica.json', import.meta.url)
const REFERENCIA_CONTRATO = 'contratos/atualizacao/publicacao.json'

function lerJson(url) {
  return JSON.parse(readFileSync(url, 'utf8'))
}

/**
 * Lê o contrato de publicação e confere que os outros dois contratos dizem o mesmo
 * (varredura: runtimeGitPublication; eval: releaseFlow aponta para este contrato e não publica
 * sozinho). Lança se algo diverge; quem decide trata a falha como "não publica".
 */
export function lerContratoPublicacao({
  contrato = CAMINHO_CONTRATO,
  varredura = CAMINHO_VARREDURA,
  eval: evalAutomatico = CAMINHO_EVAL
} = {}) {
  const value = lerJson(contrato)
  const scan = lerJson(varredura)
  const auto = lerJson(evalAutomatico)
  const flow = auto?.promotion?.releaseFlow
  if (
    value?.schemaVersion !== 1 ||
    value.contract !== CONTRATO_PUBLICACAO ||
    value.runtimeGitPublication !== false ||
    JSON.stringify(value.caminhos) !== JSON.stringify(CAMINHOS_PUBLICACAO) ||
    value.preparar?.classe !== 'B1' ||
    value.preparar.resultado !== RESULTADO_PREPARADO ||
    value.preparar.commit !== false ||
    value.preparar.push !== false ||
    value.preparar.instalacao !== false ||
    value.preparar.arvoreDepoisDosGates !== 'restaurada' ||
    value.preparar.semAutoridade !== RESULTADO_AGUARDANDO_AUTORIDADE ||
    value.publicar?.classe !== 'C' ||
    !CLASSES_EFEITO.includes(value.publicar.classe) ||
    CLASSES_CONCEDIVEIS.includes(value.publicar.classe) ||
    value.publicar.concessaoPreviaCobre !== false ||
    value.publicar.juizLocalEAutoridade !== false ||
    value.publicar.autorizacao?.tipo !== 'autorizacao-vinculada' ||
    value.publicar.autorizacao?.fonte !== 'registro-de-autoridade-da-casa' ||
    value.publicar.autorizacao?.declaradaPeloChamador !== false ||
    JSON.stringify(value.publicar.autorizacao?.momentos) !== JSON.stringify(['despacho', 'antes-do-efeito', 'recibo']) ||
    value.publicar.semAutorizacao !== RESULTADO_AGUARDANDO_DONO ||
    value.publicar.revogadaEmCurso !== RESULTADO_AUTORIDADE_INCERTA
  ) throw new Error('Contrato de publicacao fora da versao 1.')
  if (scan?.requestedWorkflow?.runtimeGitPublication !== value.runtimeGitPublication) {
    throw new Error('Contrato da varredura diverge do contrato de publicacao.')
  }
  if (
    flow?.publicationContract !== REFERENCIA_CONTRATO ||
    auto.promotion.automaticStopsAt !== 'B1-prepared' ||
    !/^class-C-only/.test(flow.commit ?? '') ||
    !/^class-C-only/.test(flow.push ?? '') ||
    !/^class-C-only/.test(flow.pluginUpdate ?? '')
  ) throw new Error('Contrato do eval automatico diverge do contrato de publicacao.')
  return value
}

function negar(motivo, caminho, identidade, consulta = null) {
  return Object.freeze({
    permitido: false,
    classe: 'B1',
    motivo,
    caminho: caminho ?? null,
    identidade: HASH_SHA256.test(identidade ?? '') ? identidade : null,
    consulta: resumoDaConsulta(consulta)
  })
}

function referencia(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor) &&
    typeof valor.id === 'string' && SEM_ESPACO.test(valor.id) &&
    Number.isSafeInteger(valor.geracao) && valor.geracao >= 1
}

/** Recurso do avaliador para publicar um item (vínculo com a identidade do item). */
export function recursoDaPublicacao(caminho, identidade) {
  return `publicacao:${caminho}:${identidade}`
}

/** Recurso do avaliador para preparar (B1) a release de um caminho. */
export function recursoDoPreparo(caminho) {
  return `release:${caminho}`
}

/**
 * Escopo que o comando do dono precisa ter para publicar um item: preparar (B1) a release do
 * caminho e publicar (C) este item, com a fronteira de publicação externa aceita. É o que o pedido do
 * dono com origem verificada registra pela porta do EN2.2 (`registrarPedidoDoDono`), depois de quem
 * chama verificar o canal dele.
 */
export function escopoDoComandoDePublicacao({ caminho, identidade, ambiente = AMBIENTE_PADRAO } = {}) {
  return {
    classes: ['B1', 'C'],
    alvos: [
      { recurso: recursoDoPreparo(caminho), operacoes: [OPERACAO_PREPARAR], ambiente },
      { recurso: recursoDaPublicacao(caminho, identidade), operacoes: [OPERACAO_PUBLICAR], ambiente }
    ],
    fronteiras: ['external-publication']
  }
}

async function comandoCitado(casa, publicacao) {
  if (!referencia(publicacao?.comando) || !referencia(publicacao?.missao)) return { motivo: 'sem-comando-do-dono' }
  if (!isAbsolute(casa ?? '')) return { motivo: 'sem-registro-de-autoridade' }
  let registro
  try {
    registro = await lerRegistroAutoridade(casa)
  } catch {
    return { motivo: 'registro-de-autoridade-ilegivel' }
  }
  const comando = registro.comandos.find((item) =>
    item.id === publicacao.comando.id && item.geracao === publicacao.comando.geracao)
  if (!comando) return { motivo: 'sem-comando-do-dono' }
  return { registro, comando }
}

/**
 * Decide se um item pode sair da máquina (classe C) no momento dado (despacho, antes do efeito ou
 * recibo). Nunca lança: sem flag, sem classe C, com autorização declarada pelo chamador, sem o comando
 * do dono no registro, ou com o avaliador negando (revogado, fora da janela, de outra missão, de outro
 * item), o item fica em B1.
 */
export async function decidirPublicacao({ caminho, identidade, publicacao } = {}, opcoes = {}) {
  const {
    casa,
    // O instante de quem chama não decide: o avaliador usa o relógio real e grava este como declarado.
    at,
    momento = 'antes-do-efeito',
    ambiente = AMBIENTE_PADRAO,
    maquina = maquinaAtual(),
    ...contratos
  } = opcoes
  try {
    lerContratoPublicacao(contratos)
  } catch {
    return negar('contrato-de-publicacao-invalido', caminho, identidade)
  }
  if (!CAMINHOS_PUBLICACAO.includes(caminho)) return negar('caminho-desconhecido', caminho, identidade)
  if (!HASH_SHA256.test(identidade ?? '')) return negar('item-sem-identidade', caminho, identidade)
  if (publicacao === undefined || publicacao === null) return negar('sem-pedido-de-publicacao', caminho, identidade)
  if (publicacao.publicar !== true) return negar('sem-flag-explicita', caminho, identidade)
  if (publicacao.classe !== 'C') return negar('classe-nao-e-c', caminho, identidade)
  const declarada = publicacao.autorizacao
  if (publicacao.concessao !== undefined || declarada?.tipo === 'concessao' || declarada?.concessao !== undefined) {
    return negar('concessao-previa-nao-cobre-c', caminho, identidade)
  }
  // P0-1: o envelope montado pelo próprio solicitante nunca vale como autorização.
  if (declarada !== undefined) return negar('autorizacao-declarada-nao-concede', caminho, identidade)
  const citado = await comandoCitado(casa, publicacao)
  if (!citado.comando) return negar(citado.motivo, caminho, identidade)
  const consulta = await consultarAvaliador(casa, {
    momento,
    efeito: { classe: 'C', operacao: OPERACAO_PUBLICAR, fronteiras: ['external-publication'] },
    alvo: { recurso: recursoDaPublicacao(caminho, identidade), ambiente, maquina },
    // A origem é a do comando registrado pelo canal do dono, nunca a que o pedido diz de si.
    origem: origemDoDono(citado.comando.canal),
    geracao: { tipo: 'missao', id: publicacao.missao.id, geracao: publicacao.missao.geracao },
    concessaoCitada: { id: publicacao.comando.id, geracao: publicacao.comando.geracao }
  }, { at })
  if (consulta.decisao.resultado !== 'permitir') {
    return negar(`avaliador-${consulta.decisao.motivo}`, caminho, identidade, consulta)
  }
  return Object.freeze({
    permitido: true,
    classe: 'C',
    motivo: 'classe-c-autorizada-pelo-dono',
    caminho,
    identidade,
    consulta: resumoDaConsulta(consulta)
  })
}

/**
 * Consulta o avaliador para preparar (B1) a release de um item. Com o comando do dono citado (o
 * mesmo da publicação), consulta primeiro pela origem dele; se o comando não cobre (revogado, vencido,
 * de outra missão) ou não há pedido de publicação, consulta pela rotina, que só prepara com concessão
 * vigente no registro. Revogar o comando de publicar não revoga a concessão da rotina, e vice-versa.
 * Nunca lança. `consultas` traz as duas quando houve as duas (todas vão para o recibo).
 */
export async function decidirPreparo({ caminho, identidade, publicacao } = {}, opcoes = {}) {
  const { casa, at, momento = 'antes-do-efeito', ambiente = AMBIENTE_PADRAO, maquina = maquinaAtual() } = opcoes
  const alvo = { recurso: recursoDoPreparo(caminho), ambiente, maquina }
  const efeito = { classe: 'B1', operacao: OPERACAO_PREPARAR, fronteiras: [] }
  const doDono = publicacao?.publicar === true && publicacao?.autorizacao === undefined
    ? await comandoCitado(casa, publicacao)
    : null
  const feitas = []
  if (doDono?.comando) {
    feitas.push(await consultarAvaliador(casa, {
      momento,
      efeito,
      alvo,
      origem: origemDoDono(doDono.comando.canal),
      geracao: { tipo: 'missao', id: publicacao.missao.id, geracao: publicacao.missao.geracao },
      concessaoCitada: { id: publicacao.comando.id, geracao: publicacao.comando.geracao }
    }, { at }))
  }
  if (feitas.length === 0 || feitas[0].decisao.resultado !== 'permitir') {
    feitas.push(await consultarAvaliador(casa, {
      momento,
      efeito,
      alvo,
      origem: ORIGEM_ROTINA,
      geracao: { tipo: 'job', id: `release-${caminho}-${String(identidade ?? 'sem-identidade').slice(0, 24)}`, geracao: 1 }
    }, { at }))
  }
  const decisiva = feitas.at(-1)
  return Object.freeze({
    permitido: decisiva.decisao.resultado === 'permitir',
    motivo: decisiva.decisao.motivo,
    consulta: resumoDaConsulta(decisiva),
    consultas: feitas.map(resumoDaConsulta),
    ms: feitas.reduce((total, item) => total + item.ms, 0)
  })
}
