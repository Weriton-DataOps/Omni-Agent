// EN5.14 · AC22 · Saneamento do passivo, fase que GRAVA destinos (r35 linhas 512-517, 192 e 3647-3649; RF.1
// passos 4 e 5; V35, V8). Pré-requisito do G3→G5: a proposta da EN3.6, recontada no dia da escrita.
//
// A proposta é a regra de destino da fase de leitura da EN3.6 (scratchpad g3/en3-6/inventario-v2.mjs, que vivia
// fora do repo), portada sem regra nova e com os achados do mapa do G5: o veto vem da decisão do dono no registro
// e do recibo vetado ou revertido do ledger (approval.vetoedAt não existe), e a proposta rejeitada pelo dono
// (approval.decision = rejected) é vetada pelo V8, não "rejeitada pela avaliação". Destinos do RF.1: fila
// canônica, arquivada ou vetada, sempre com motivo; sem regra que decida, lacuna com motivo e destino pendente
// (nunca destino por palpite). Órfão é inventariado e fica pendente.
//
// Gravar: aplicar reconta a proposta das fontes (nunca usa um plano velho), grava pelo registro de entidades
// (campo aditivo do v2, sem coluna nem migração: a porta de migração do EN4.4 não entra) e segue o molde da volta
// do G4: foto com hash dentro da trava antes do efeito, readback na mesma trava, volta que restaura a foto e
// confere o hash do antes, o "depois" guardado ao lado (V19). Divergência no readback (falha real de escrita,
// não corrida) volta sob a mesma trava e deixa o destino pendente, sem nova tentativa. A volta explícita é
// condicional (CAS): só restaura se o registro, lido sob a trava, ainda for o que a aplicação gravou; se outro
// escritor mexeu depois (veto, decisão, fila), recusa com alvo-mudou e não perde nada. Fontes nunca são
// regravadas: arquivar não apaga, veto e histórico ficam intactos.
//
// Casa real: desligada por padrão, para aplicar e para voltar. Só com a confirmação explícita
// (CONFIRMACAO_CASA_REAL) e a concessão vigente no avaliador único, consultado imediatamente antes do efeito;
// sem as duas, recusa sem gravar. O plano (só leitura) segue disponível em qualquer casa.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { consultarAvaliador, maquinaAtual } from './autoridade-efeito.mjs'
import { projetarDelegacao } from './leitura-delegacoes.mjs'
import {
  ESTADOS_DECISAO_DONO,
  ESTADOS_TERMINAIS_JOB_MELHORIA,
  caminhoDoRegistroEntidades,
  derivarEntidades,
  gravarDestinosDoSaneamento,
  lerRegistroEntidades,
  restaurarRegistroEntidades
} from './registro-entidades.mjs'

export const OPERACAO_SANEAMENTO = 'omni.saneamento-gravar-destinos'
export const CONFIRMACAO_CASA_REAL = 'aplicar-saneamento-na-casa-real-com-ordem-do-dono'
const CLASSE_DO_SANEAMENTO = 'B2'
const RECURSO_DO_SANEAMENTO = 'omni-registro-entidades'

const sha = (texto) => createHash('sha256').update(texto, 'utf8').digest('hex')

function exigirAbsoluto(valor, nome) {
  if (typeof valor !== 'string' || !isAbsolute(valor)) throw new Error(`O saneamento exige ${nome} absoluta.`)
}

// ---------- Fontes: só leitura, sem abrir o store pelo dono (que poderia migrar e gravar) ----------

async function lerJson(caminho) {
  let texto
  try {
    texto = await readFile(caminho, 'utf8')
  } catch (erro) {
    if (erro?.code === 'ENOENT') return null
    throw erro
  }
  return JSON.parse(texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto)
}

/** As fontes do passivo, lidas da casa (ou da cópia) sem gravar nada. */
export async function lerFontesDoSaneamento(casa) {
  exigirAbsoluto(casa, 'casa')
  const [ciclo, melhorias, propostas, recibos, padroes, falhas, registro] = await Promise.all([
    lerJson(join(casa, 'runs', 'operational-cycle.json')),
    lerJson(join(casa, 'runs', 'operational-improvement-automation.json')),
    lerJson(join(casa, 'learning', 'self-improvement.json')),
    lerJson(join(casa, 'learning', 'evolution-receipts.json')),
    lerJson(join(casa, 'learning', 'failures.json')),
    lerJson(join(casa, 'learning', 'failure-automation.json')),
    lerRegistroEntidades(casa)
  ])
  return {
    candidatos: ciclo?.improvementCandidates ?? [],
    delegacoes: ciclo?.delegations ?? [],
    jobs: melhorias?.jobs ?? [],
    propostas: propostas?.proposals ?? [],
    recibos: recibos?.receipts ?? [],
    padroes: padroes?.patterns ?? [],
    jobsFalha: falhas?.jobs ?? [],
    registro
  }
}

// ---------- Proposta (pura): a regra de destino da EN3.6 ----------

const dentro = (filho, pai) => {
  const r = relative(pai, filho)
  return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}

// A entrada portátil existe no arquivo da raiz carregada? Sem raiz, não é verificável por leitura.
function leitorDaRaiz(raiz) {
  const cache = new Map()
  return (ref) => {
    if (!raiz) return 'sem-raiz-carregada'
    if (!ref || ref.kind !== 'portable-entry' || typeof ref.path !== 'string') return 'sem-ref-portatil'
    const alvo = resolve(raiz, ref.path)
    if (!dentro(alvo, resolve(raiz))) return 'caminho-fora-da-raiz'
    if (!cache.has(alvo)) {
      let doc = null
      if (existsSync(alvo)) {
        try { doc = JSON.parse(readFileSync(alvo, 'utf8')) } catch { doc = 'ilegivel' }
      }
      cache.set(alvo, doc)
    }
    const doc = cache.get(alvo)
    if (doc === null) return 'arquivo-ausente-na-raiz'
    if (doc === 'ilegivel') return 'arquivo-ilegivel'
    const colecao = Array.isArray(doc?.[ref.collection]) ? doc[ref.collection] : null
    if (!colecao) return 'colecao-ausente'
    return colecao.some((e) => e?.id === ref.entryId || e?.entryId === ref.entryId) ? 'presente' : 'ausente'
  }
}

const VETO_NO_LEDGER = new Set(['vetoed', 'reverted'])
const destino = (d, motivo, naoVerificado = false) => ({ destino: d, motivo, naoVerificado })
const lacuna = (motivo) => ({ destino: null, motivo: `lacuna: ${motivo}`, naoVerificado: false })

function vetoDaEntidade(ent, { decididas, recibosVetados, propPorId }) {
  const decidida = decididas.get(ent.id)
  if (decidida) return destino('vetada', `decisão do dono no registro de entidades (${decidida})`)
  const sujeitos = new Set(ent.aliases.filter((a) => a.kind === 'candidate' || a.kind === 'proposal').map((a) => a.id))
  const recibos = new Set(ent.aliases.filter((a) => a.kind === 'receipt').map((a) => a.id))
  if (recibosVetados.some((r) => r.entityId === ent.id || recibos.has(r.id) || sujeitos.has(r.subjectId))) {
    return destino('vetada', 'veto do dono no ledger de recibos')
  }
  const rejeitadaPeloDono = ent.aliases.some((a) => a.kind === 'proposal' &&
    propPorId.get(a.id)?.status === 'rejected' && propPorId.get(a.id)?.approval?.decision === 'rejected')
  if (rejeitadaPeloDono) return destino('vetada', 'rejeitada pelo dono (V8)')
  return null
}

function destinoDaMelhoria(ent, contexto) {
  const veto = vetoDaEntidade(ent, contexto)
  if (veto) return veto
  if (ent.status === 'ambiguous-pending') return lacuna('colisão de chave, ambígua e pendente; sem fusão por texto')
  const { candPorId, propPorId, jobsPorCand, padraoPorId, naRaiz } = contexto
  const cands = ent.aliases.filter((a) => a.kind === 'candidate').map((a) => candPorId.get(a.id)).filter(Boolean)
  const props = ent.aliases.filter((a) => a.kind === 'proposal').map((a) => propPorId.get(a.id)).filter(Boolean)
  if (cands.length === 1) {
    const c = cands[0]
    if ((jobsPorCand.get(c.id) ?? []).some((j) => !ESTADOS_TERMINAIS_JOB_MELHORIA.includes(j.state))) return destino('fila-canonica', 'job vivo da candidata')
    if (c.status === 'superseded') return destino('arquivada', 'substituída; histórico intacto')
    if (['ready', 'observing', 'implementation-required'].includes(c.status)) return destino('fila-canonica', 'candidata aberta sem job vivo')
    if (['materialized-pending-release', 'installed-verified', 'loaded-verified'].includes(c.status)) {
      // Readback gravado de instalado/carregado é congelado: não verificado (r33, correção 4).
      const congelado = c.status !== 'materialized-pending-release'
      const estado = naRaiz(c.artifactRef)
      if (estado === 'presente') return destino('arquivada', 'artefato presente na raiz carregada; estado gravado fica como histórico', congelado)
      if (estado === 'ausente') return destino('fila-canonica', 'estado gravado sem a entrada na raiz carregada: não verificado, reverificar', true)
      return lacuna(`artefato não verificável por leitura (${estado})`)
    }
    return lacuna(`estado de candidata sem regra (${c.status})`)
  }
  if (props.length === 1 && cands.length === 0) {
    const p = props[0]
    if (p.status === 'draft') return destino('fila-canonica', 'rascunho aberto')
    if (p.status === 'approved') return p.promotion ? destino('arquivada', 'aprovada e promovida') : destino('fila-canonica', 'aprovada sem promoção')
    if (p.status === 'evaluated') {
      if (!p.evaluation?.passed) return destino('arquivada', 'avaliada e reprovada')
      const pt = padraoPorId.get(p.source?.id)
      if (!pt) return destino('arquivada', 'aprovada pela avaliação; o padrão de origem não existe mais')
      if (Date.parse(pt.updatedAt) > Date.parse(p.source?.updatedAt)) return destino('arquivada', 'aprovada pela avaliação; a fonte avançou depois')
      return destino('fila-canonica', 'aprovada pela avaliação, fonte inalterada, aguarda o dono')
    }
    if (p.status === 'rejected') return destino('arquivada', 'rejeitada pela avaliação, sem decisão do dono')
    if (p.status === 'retracted') return destino('arquivada', 'retirada')
    return lacuna(`estado de proposta sem regra (${p.status})`)
  }
  return lacuna(`entidade com ${cands.length} candidata(s) e ${props.length} proposta(s)`)
}

function destinoDoJobDeFalha(j) {
  if (j.state === 'completed') {
    return j.evidenceFingerprint
      ? destino('arquivada', 'concluída com evidência gravada')
      : destino('arquivada', 'concluída sem evidência gravada: não verificado', true)
  }
  if (j.state === 'superseded') return destino('arquivada', 'substituída')
  if (j.state === 'needs-owner') return destino('fila-canonica', 'aguarda o dono (needs-owner)')
  if (j.state === 'start-unconfirmed') return destino('fila-canonica', 'start-unconfirmed (X18): teto de gerações sem início, incerto e explícito')
  if (j.state === 'queued' || j.state === 'running') return destino('fila-canonica', 'despacho vivo')
  return lacuna(`estado de job de falha sem regra (${j.state})`)
}

function destinoDoPadrao(p) {
  if (['observing', 'candidate', 'analyzed'].includes(p.status)) return destino('fila-canonica', 'observação viva do observador de falhas')
  if (p.status === 'evaluated') return destino('arquivada', 'avaliado, sem proposta nem job')
  return lacuna(`estado de padrão sem regra (${p.status})`)
}

const EM_EXECUCAO_GRAVADA = new Set(['running', 'reported', 'blocked'])

function destinoDaDelegacao(d) {
  const p = projetarDelegacao(d)
  switch (p.projetado) {
    case null: return lacuna(`estado gravado fora do contrato (${d.state})`)
    case 'cancelamento-pedido':
    case 'cancelamento-incerto': return destino('fila-canonica', 'cancelamento sem leitura de volta (X11): segura a vaga até a EN5.6')
    case 'na-fila':
    case 'em-execucao':
    case 'aguardando': return destino('fila-canonica', `viva (${p.projetado})`)
    case 'relatado': return destino('fila-canonica', 'relatada sem verificação: aguarda evidência do destino')
    case 'incerta': return destino('fila-canonica', 'incerta: reverificar pela evidência')
    case 'nao-verificado':
      return EM_EXECUCAO_GRAVADA.has(d.state)
        ? destino('fila-canonica', 'gravada em execução sem início correlacionado: não verificado, reverificar', true)
        : destino('arquivada', `não verificado (${p.motivo}): nem sucesso nem fracasso, histórico`, true)
    case 'verificado':
    case 'concluida': return destino('arquivada', p.projetado)
    case 'cancelada': return destino('arquivada', 'cancelada, sem execução viva pela leitura derivada')
    case 'falhou': return destino('arquivada', `falha com motivo registrado (${p.motivo})`)
    default: return lacuna(`estado projetado sem regra (${p.projetado})`)
  }
}

/**
 * A proposta da EN3.6 sobre as fontes dadas (pura, sem gravar). Cada entidade inventariada sai com ref,
 * população, destino (ou null, a lacuna) e motivo; naoVerificado marca o que a leitura não sustenta.
 */
export function proporDestinos(fontes, { raiz = null } = {}) {
  const { candidatos = [], jobs = [], propostas = [], recibos = [], padroes = [], jobsFalha = [], delegacoes = [], registro = null } = fontes ?? {}
  const derivado = derivarEntidades({ candidatos, jobs, propostas, recibos })
  const contexto = {
    candPorId: new Map(candidatos.map((c) => [c.id, c])),
    propPorId: new Map(propostas.map((p) => [p.id, p])),
    padraoPorId: new Map(padroes.map((p) => [p.id, p])),
    jobsPorCand: jobs.reduce((m, j) => m.set(j.candidateId, [...(m.get(j.candidateId) ?? []), j]), new Map()),
    decididas: new Map((registro?.entities ?? []).filter((e) => ESTADOS_DECISAO_DONO.includes(e.status)).map((e) => [e.id, e.status])),
    recibosVetados: recibos.filter((r) => VETO_NO_LEDGER.has(r?.status)),
    naRaiz: leitorDaRaiz(raiz)
  }
  const itens = []
  for (const ent of derivado.entidades) itens.push({ ref: ent.id, populacao: 'melhoria', ...destinoDaMelhoria(ent, contexto) })
  for (const o of derivado.orfaos) {
    itens.push({ ref: `orfao:${o.kind}:${o.id}`, populacao: 'orfao', ...lacuna(`órfão (${o.kind} aponta para ${o.ref?.kind} que não existe)`) })
  }
  for (const j of jobsFalha) if (typeof j?.id === 'string') itens.push({ ref: `failure-job:${j.id}`, populacao: 'falha', ...destinoDoJobDeFalha(j) })
  const comEntidade = (pid) => derivado.resolver('pattern', pid).length > 0 || jobsFalha.some((j) => j?.patternId === pid)
  for (const p of padroes) if (typeof p?.id === 'string' && !comEntidade(p.id)) itens.push({ ref: `pattern:${p.id}`, populacao: 'padrao', ...destinoDoPadrao(p) })
  for (const d of delegacoes) if (typeof d?.id === 'string') itens.push({ ref: `delegation:${d.id}`, populacao: 'delegacao', ...destinoDaDelegacao(d) })
  return itens.sort((a, b) => a.ref.localeCompare(b.ref))
}

/** Impressão da proposta recontada: muda quando muda qualquer destino, motivo ou anotação. */
export function impressaoDaProposta(itens) {
  return sha(JSON.stringify(itens.map((i) => [i.ref, i.populacao, i.destino, i.motivo, i.naoVerificado])))
}

const conta = (lista, chave) => lista.reduce((m, x) => {
  const k = chave(x)
  m[k] = (m[k] ?? 0) + 1
  return m
}, {})

/** Cobertura = entidades com destino ÷ inventariadas, por destino e por motivo (pendente = sem destino). */
export function coberturaDosDestinos(itens) {
  const comDestino = itens.filter((i) => i.destino).length
  return {
    inventariadas: itens.length,
    comDestino,
    fracao: itens.length ? comDestino / itens.length : 0,
    porDestino: conta(itens, (i) => i.destino ?? 'pendente'),
    porMotivo: conta(itens, (i) => `${i.destino ?? 'pendente'} · ${i.motivo}`),
    naoVerificadas: itens.filter((i) => i.naoVerificado).length
  }
}

/** O plano (só leitura): a proposta recontada agora, com a impressão e a cobertura. Nada é gravado. */
export async function planejarDestinosDoSaneamento(casa, { raiz = null } = {}) {
  const itens = proporDestinos(await lerFontesDoSaneamento(casa), { raiz })
  return { result: 'plano', proposalFingerprint: impressaoDaProposta(itens), itens, cobertura: coberturaDosDestinos(itens) }
}

// ---------- Gravar: casa real desligada, foto, gravação, readback e volta ----------

function dentroDaCasaReal(casa, env) {
  return [env?.APPDATA, env?.LOCALAPPDATA].filter(Boolean).some((base) => dentro(resolve(casa), resolve(base, 'omni')))
}

async function recusaDaCasaReal(casa, { env, confirmacao, autoridade }) {
  if (!dentroDaCasaReal(casa, env)) return null
  if (confirmacao !== CONFIRMACAO_CASA_REAL) return { result: 'recusado', motivo: 'casa-real-desligada' }
  if (!autoridade?.origem) return { result: 'recusado', motivo: 'sem-origem' }
  const missao = autoridade.missao
  const resposta = await consultarAvaliador(casa, {
    momento: 'antes-do-efeito',
    efeito: { classe: CLASSE_DO_SANEAMENTO, operacao: OPERACAO_SANEAMENTO, fronteiras: [] },
    alvo: { recurso: RECURSO_DO_SANEAMENTO, ambiente: 'casa', maquina: maquinaAtual() },
    origem: autoridade.origem,
    geracao: missao ? { tipo: 'missao', id: missao.id, geracao: missao.geracao } : null
  })
  return resposta.decisao.resultado === 'permitir' ? null : { result: 'recusado', motivo: resposta.decisao.motivo ?? 'sem-concessao' }
}

// Cobertura medida no que ficou gravado: a vetada mantida conta como vetada (V8), a lacuna como pendente.
function itensEfetivos(itens, saneamento) {
  const gravados = new Map((saneamento?.destinations ?? []).map((d) => [d.ref, d]))
  return itens.map((i) => {
    const g = gravados.get(i.ref)
    return g ? { ...i, destino: g.destination, motivo: g.reason, naoVerificado: g.unverified } : i
  })
}

/**
 * Aplica os destinos: reconta a proposta agora e grava (com a foto do antes, sob a trava). O readback sai de
 * dentro da mesma trava da gravação: se divergir (falha real de escrita, não corrida), a volta pela foto também
 * acontece sob ela e os destinos ficam pendentes, sem nova tentativa. Escritor que chega depois (veto, decisão,
 * fila) grava por cima do que ficou gravado e nunca é desfeito aqui. `aposEscreverNaTrava` só existe para o
 * ensaio da falha de escrita; `aposGravar`, para o ensaio do escritor concorrente (roda com a trava já solta).
 * Devolve o resultado, a volta (para voltarDestinosDoSaneamento, com o hash do depois para a conferência), os
 * hashes e a cobertura por destino e motivo.
 */
export async function aplicarDestinosDoSaneamento(casa, {
  raiz = null, at, env = process.env, confirmacao = null, autoridade = null, aposGravar = null, aposEscreverNaTrava = null
} = {}) {
  exigirAbsoluto(casa, 'casa')
  const recusa = await recusaDaCasaReal(casa, { env, confirmacao, autoridade })
  if (recusa) return recusa
  const itens = proporDestinos(await lerFontesDoSaneamento(casa), { raiz })
  const proposalFingerprint = impressaoDaProposta(itens)
  const gravado = await gravarDestinosDoSaneamento(casa, itens, { at, proposalFingerprint, aposEscreverNaTrava })
  const relatorio = { proposalFingerprint, vetadasMantidas: gravado.vetadasMantidas, lacunas: gravado.lacunas }
  if (!gravado.mudou) {
    return { result: 'sem-mudanca', ...relatorio, cobertura: coberturaDosDestinos(itensEfetivos(itens, gravado.saneamento)) }
  }
  if (typeof aposGravar === 'function') await aposGravar()
  if (gravado.divergencias?.length) {
    return {
      result: 'readback-divergente',
      ...relatorio,
      divergencias: gravado.divergencias,
      volta: gravado.volta,
      pendentes: itens.filter((i) => i.destino).map((i) => i.ref),
      cobertura: coberturaDosDestinos(itensEfetivos(itens, gravado.antes.sanitation))
    }
  }
  return {
    result: 'aplicado',
    ...relatorio,
    gravados: gravado.gravados,
    volta: gravado.foto,
    hashes: { antes: gravado.foto.sha, depois: gravado.foto.depois },
    cobertura: coberturaDosDestinos(itensEfetivos(itens, gravado.saneamento))
  }
}

const FOTO_DO_SANEAMENTO = /^improvement-entities\.antes-saneamento-[0-9TZ-]+(?:-\d)?\.json$/
const HASH_DO_DEPOIS = /^[a-f0-9]{64}$/

/**
 * Volta explícita de uma aplicação: restaura a foto do antes (ou tira o registro, se antes não existia) e lê de
 * novo. A foto precisa estar ao lado do registro e conferir com o hash guardado; senão, recusa sem mexer. Só
 * volta se o registro, lido sob a trava, ainda for o que a aplicação gravou (hash `depois`): se mudou depois,
 * recusa com alvo-mudou e nada é tocado (a decisão ativa e os destinos gravados ficam). Na casa real passa pela
 * mesma confirmação e pelo avaliador único, consultado imediatamente antes do efeito, como o aplicar.
 */
export async function voltarDestinosDoSaneamento(casa, volta, { env = process.env, confirmacao = null, autoridade = null } = {}) {
  exigirAbsoluto(casa, 'casa')
  let bruto = null
  if (!volta?.ausente) {
    const copia = String(volta?.copia ?? '')
    const lugar = dirname(caminhoDoRegistroEntidades(casa))
    if (!isAbsolute(copia) || resolve(dirname(copia)) !== resolve(lugar) || !FOTO_DO_SANEAMENTO.test(basename(copia))) {
      return { result: 'volta-recusada', motivo: 'foto-fora-do-lugar' }
    }
    bruto = await readFile(copia, 'utf8')
    if (sha(bruto) !== volta.sha) return { result: 'volta-recusada', motivo: 'foto-nao-confere' }
  }
  if (!HASH_DO_DEPOIS.test(volta?.depois ?? '')) return { result: 'volta-recusada', motivo: 'sem-hash-do-depois' }
  const recusa = await recusaDaCasaReal(casa, { env, confirmacao, autoridade })
  if (recusa) return { result: 'volta-recusada', motivo: recusa.motivo }
  const restaurado = await restaurarRegistroEntidades(casa, { bruto, sha: volta?.sha ?? null, depois: volta.depois })
  if (restaurado.alvoMudou) return { result: 'volta-recusada', motivo: 'alvo-mudou', sha: restaurado.sha }
  return { result: restaurado.igualAoAntes ? 'voltou' : 'volta-divergente', ...restaurado }
}
