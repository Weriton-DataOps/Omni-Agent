// EN5.3 · Porta única de percepção (AC30; P1, P4, P5, P12 do 02). Todo adaptador entra por aqui e sai
// com o envelope v2: normalizar → origem → classificar → (só se precisar) projeto pelo registro →
// identidade da ocorrência → envelope validado.
//
// Custo (exigência do caminho quente do hook): normalizar, origem e classificar são puros e vêm
// ANTES de qualquer leitura. Evento que não precisa de projeto (PostToolUse tranquilo, invólucro não
// dono, parada, delegação) sai sem chamar `obterRegistro`. O que precisa chama uma vez; com o leitor em
// cache da casa (leitorDoRegistroProjetos) isso custa 1 stat + 1 leitura do arquivo por processo.
//
// Identidade (P2, P12, P13): o id do evento vem do id nativo (tool_use_id, prompt_id), ou da ocorrência
// que o adaptador declarar; sem nenhum dos dois é declarado incerto e único, nunca sessão + hash do texto.
// A semelhança de conteúdo fica na digital, à parte.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CONTRATO_ENVELOPE_V2, VERSAO_ENVELOPE_V2, validarEnvelopeV2 } from '../fundacao/envelope.mjs'
import { detectarOrigem } from './origem.mjs'
import { classificarEvento, idOpaco, maquinaDoContrato, normalizarClaudeCode } from './normalizar.mjs'
import { digitalDoTexto, sha256 } from './privacidade.mjs'
import { resolverProjeto } from './projetos.mjs'

const RAIZ_DO_PLUGIN = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const RAIZ_DESCONHECIDA = '0'.repeat(64)
let identidadeDaRelease = null

/** Versão e fingerprint da release instalada, lidos uma vez por processo; nunca lança. */
function release() {
  if (identidadeDaRelease) return identidadeDaRelease
  try {
    const contrato = JSON.parse(readFileSync(join(RAIZ_DO_PLUGIN, 'contratos', 'atualizacao', 'integridade.json'), 'utf8'))
    identidadeDaRelease = {
      versao: String(contrato?.identity?.version ?? '0.0.0'),
      raiz: /^[a-f0-9]{64}$/.test(contrato?.identity?.releaseFingerprint ?? '') ? contrato.identity.releaseFingerprint : RAIZ_DESCONHECIDA
    }
  } catch {
    identidadeDaRelease = { versao: '0.0.0', raiz: RAIZ_DESCONHECIDA }
  }
  return identidadeDaRelease
}

/** Produtor do envelope: componente + versão e raiz da release instalada. */
export function produtorDoPlugin(componente) {
  const { versao, raiz } = release()
  return { componente, versao, raiz }
}

/** Identidade do evento, separada da digital do conteúdo. */
export function identidadeDaOcorrencia({ canal, sessao = null, idNativo = null, ocorrencia = null }) {
  if (idNativo) return { id: `${canal}:nativa:${sha256(JSON.stringify([canal, idNativo]))}`, identidade: 'nativa' }
  if (ocorrencia) return { id: `${canal}:ocorrencia:${sha256(JSON.stringify([canal, sessao, ocorrencia]))}`, identidade: 'ocorrencia' }
  return { id: `${canal}:incerta:${randomUUID()}`, identidade: 'incerta' }
}

/** Monta o envelope v2 (puro). Quem chama valida com validarEnvelopeV2. */
export function montarEnvelope({
  id, identidade, canal, tipo, maquina, sessao = null, projeto = null, projetoEstado = 'nao-consultado',
  produtor, refs = [], registradoEm, autor = { tipo: 'desconhecido', fronteira: null }, involucro = null, digital = null
}) {
  return {
    schemaVersion: VERSAO_ENVELOPE_V2,
    contract: CONTRATO_ENVELOPE_V2,
    id,
    canal,
    tipo,
    maquina,
    sessao,
    projeto,
    produtor,
    refs,
    registradoEm,
    autor,
    involucro,
    projetoEstado,
    identidade,
    ...(digital ? { digital } : {})
  }
}

/** Monta e valida; nunca lança. { ok, envelope, erros }: inválido sai com o motivo e envelope null. */
export function envelopeValidado(campos) {
  const envelope = montarEnvelope(campos)
  const veredito = validarEnvelopeV2(envelope)
  return veredito.ok ? { ok: true, envelope, erros: [] } : { ok: false, envelope: null, erros: veredito.erros }
}

const PROJETO_NAO_CONSULTADO = Object.freeze({ estado: 'nao-consultado', projetoId: null, nome: null, via: null, candidatos: [] })

/**
 * A porta. input: o evento nativo do adaptador (hoje o hook do Claude Code). Opções: obterRegistro
 * (async, só chamado quando o evento precisa do projeto), maquina, produtor, agora, fronteira (do prompt
 * interativo; o padrão do Claude Code é o UserPromptSubmit do host) e fronteiraWhatsapp.
 */
export async function perceber(input, {
  obterRegistro = null,
  maquina = maquinaDoContrato(),
  produtor = produtorDoPlugin('runtime/percepcao/porta.mjs'),
  agora = new Date().toISOString(),
  fronteira,
  fronteiraWhatsapp = null
} = {}) {
  const observacao = normalizarClaudeCode(input)
  const fronteiraDoPrompt = fronteira === undefined
    ? (observacao.evento === 'UserPromptSubmit' ? 'claude-code-prompt' : null)
    : fronteira
  const origem = detectarOrigem({ texto: observacao.texto, agentId: observacao.agentId, fronteira: fronteiraDoPrompt, fronteiraWhatsapp })
  const classe = classificarEvento(observacao, origem)
  let projeto = PROJETO_NAO_CONSULTADO
  if (classe.precisaProjeto && typeof obterRegistro === 'function') {
    projeto = observacao.cwd
      ? resolverProjeto(await obterRegistro(), { caminho: observacao.cwd, maquina })
      : { ...PROJETO_NAO_CONSULTADO, estado: 'desconhecido-pendente' }
  }
  const canal = origem.canal ?? observacao.canal
  const { id, identidade } = identidadeDaOcorrencia({ canal, sessao: observacao.sessao, idNativo: observacao.idNativo, ocorrencia: observacao.ocorrencia })
  const refs = observacao.tipoIdNativo === 'tool-use' ? [{ tipo: 'tool-use', valor: observacao.idNativo }] : []
  const projetoEstado = projeto.estado === 'sem-consulta' ? 'desconhecido-pendente' : projeto.estado
  const montado = envelopeValidado({
    id,
    identidade,
    canal,
    tipo: classe.tipo,
    maquina,
    sessao: observacao.sessao,
    projeto: projetoEstado === 'resolvido' ? projeto.projetoId : null,
    projetoEstado,
    produtor,
    refs,
    registradoEm: agora,
    autor: origem.autor,
    involucro: origem.involucro,
    digital: digitalDoTexto(observacao.texto)
  })
  return { ...montado, evidenceId: id, origem, classe, projeto, observacao: { ...observacao, texto: undefined } }
}

export { idOpaco }
