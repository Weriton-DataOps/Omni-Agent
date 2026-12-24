// EN1.5 · Contrato único de publicação (r34 V5, A24, M52; 106.1, 106.3; P0-4, E6).
//
// Um contrato só (contratos/atualizacao/publicacao.json), lido pelos dois caminhos de release
// (personalidade e operacional) e pelo adaptador Git antes de montar qualquer `git push`.
// - Preparar é B1: materializa, roda os gates, calcula a impressão e devolve a árvore como estava.
//   Nunca faz commit, push nem instalação. O eval aprovado termina aqui.
// - Publicar é C: commit no ramo publicado, push e instalação. Só com a flag explícita
//   `publicar: true`, `classe: 'C'` e uma autorização vinculada do dono ao item (identidade).
// - Concessão prévia nunca cobre C (106.2b); o juiz local não é autoridade de publicação (106.3).
// - Contrato ilegível ou contraditório fecha: nada publica.
//
// As classes e os canais do dono são os do avaliador da fundação (EN0.6), sem conceder nada: este
// módulo não cria concessão nem autoridade; só confere a que o chamador trouxe. Nenhum caminho
// automático do runtime (eval, varredura, automação de melhorias) passa `publicacao`.
// O G0 proíbe o runtime de importar os módulos da fundação até o EN2.1 ligar o avaliador; por isso
// as três listas abaixo são cópias, presas ao avaliador por teste de paridade
// (testes/release-autonoma.test.mjs).

import { readFileSync } from 'node:fs'

export const CLASSES_EFEITO = Object.freeze(['leitura', 'A', 'B1', 'B2', 'C', 'D', 'E', 'F'])
export const CLASSES_CONCEDIVEIS = Object.freeze(['A', 'B1', 'B2', 'publicacao-documental'])
export const CANAIS_DO_DONO = Object.freeze(['sessao-pc-do-dono', 'canal-autenticado-do-dono', 'tela'])

export const CONTRATO_PUBLICACAO = 'omni-publication-v1'
export const CAMINHOS_PUBLICACAO = Object.freeze(['personalidade', 'operacional'])
export const RESULTADO_PREPARADO = 'prepared-awaiting-owner'
export const RESULTADO_AGUARDANDO_DONO = 'awaiting-owner-authorization'

const HASH_SHA256 = /^[a-f0-9]{64}$/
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
    value.publicar?.classe !== 'C' ||
    !CLASSES_EFEITO.includes(value.publicar.classe) ||
    CLASSES_CONCEDIVEIS.includes(value.publicar.classe) ||
    value.publicar.concessaoPreviaCobre !== false ||
    value.publicar.juizLocalEAutoridade !== false ||
    value.publicar.autorizacao?.tipo !== 'autorizacao-vinculada' ||
    value.publicar.semAutorizacao !== RESULTADO_AGUARDANDO_DONO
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

function negar(motivo, caminho, identidade) {
  return Object.freeze({
    permitido: false,
    classe: 'B1',
    motivo,
    caminho: caminho ?? null,
    identidade: HASH_SHA256.test(identidade ?? '') ? identidade : null
  })
}

/**
 * Decide se um item pode sair da máquina (classe C). Nunca lança: sem flag, sem classe C, sem
 * autorização vinculada do dono ao mesmo item, ou com contrato ilegível, o item fica em B1.
 */
export function decidirPublicacao({ caminho, identidade, publicacao } = {}, opcoes = {}) {
  try {
    lerContratoPublicacao(opcoes)
  } catch {
    return negar('contrato-de-publicacao-invalido', caminho, identidade)
  }
  if (!CAMINHOS_PUBLICACAO.includes(caminho)) return negar('caminho-desconhecido', caminho, identidade)
  if (!HASH_SHA256.test(identidade ?? '')) return negar('item-sem-identidade', caminho, identidade)
  if (publicacao === undefined || publicacao === null) return negar('sem-pedido-de-publicacao', caminho, identidade)
  if (publicacao.publicar !== true) return negar('sem-flag-explicita', caminho, identidade)
  if (publicacao.classe !== 'C') return negar('classe-nao-e-c', caminho, identidade)
  const autorizacao = publicacao.autorizacao
  if (!autorizacao || typeof autorizacao !== 'object') return negar('sem-autorizacao-vinculada', caminho, identidade)
  if (autorizacao.tipo === 'concessao' || autorizacao.concessao !== undefined) {
    return negar('concessao-previa-nao-cobre-c', caminho, identidade)
  }
  if (autorizacao.tipo !== 'autorizacao-vinculada') return negar('sem-autorizacao-vinculada', caminho, identidade)
  if (!CANAIS_DO_DONO.includes(autorizacao.canal)) return negar('canal-nao-e-do-dono', caminho, identidade)
  if (autorizacao.identidade !== identidade) return negar('autorizacao-de-outro-item', caminho, identidade)
  if (!Number.isFinite(Date.parse(autorizacao.concedidaEm ?? ''))) {
    return negar('autorizacao-sem-instante', caminho, identidade)
  }
  return Object.freeze({
    permitido: true,
    classe: 'C',
    motivo: 'classe-c-autorizada-pelo-dono',
    caminho,
    identidade
  })
}
