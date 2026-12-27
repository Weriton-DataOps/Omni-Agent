// Registro canônico de entidades de melhoria (V2, EN3.3; r34 108 V2, RF.1, AC19). Uma melhoria é
// identificada por chave explícita (origem, alvo, impressão do conteúdo), nunca por parecença de
// texto. Candidato, job, proposta, recibo, rodada e padrão de falha apontam para a entidade por
// apelido: os IDs antigos continuam valendo e nenhum registro antigo é renomeado nem regravado.
// Colisão de chave (dois registros do mesmo tipo, com IDs diferentes, na mesma chave) deixa a
// entidade ambígua e pendente, sem fusão. Estado novo em arquivo aditivo (sem migração do omni.db).
// EN5.10 (V8, V27, V28): o registro é a base da fila única. A entidade ganha o estado do dono (vetada,
// rejeitada), que segura a melhoria contra ocorrência nova, reinício e reimportação; e a fila guarda o
// que espera decisão (a recusa de permissão, com o motivo). Decisão do dono ≠ rejeição da avaliação: a
// avaliação continua no store dela; aqui só entra o que o dono decidiu. Compatibilidade: sem decisão
// nem fila o arquivo continua v1 (a raiz antiga lê); com elas vira v2, com a cópia datada do v1 ao lado.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { fingerprintSemanticoMelhoria, lerCicloOperacionalSemGravar } from './ciclo-operacional.mjs'
import { pareceConterSegredo } from './memoria.mjs'

export const REGISTRO_ENTIDADES_SCHEMA_VERSION = 2
export const CONTRATO_REGISTRO_ENTIDADES = 'omni-improvement-entity-registry-v2'
export const CONTRATO_REGISTRO_ENTIDADES_V1 = 'omni-improvement-entity-registry-v1'
/** Estado da identidade (EN3.3). */
export const ESTADOS_IDENTIDADE = Object.freeze(['resolved', 'ambiguous-pending'])
/** Estado do dono (EN5.10): só decisão dele; a avaliação nunca grava aqui. */
export const ESTADOS_DECISAO_DONO = Object.freeze(['vetada', 'rejeitada'])
export const ESTADOS_ENTIDADE = Object.freeze([...ESTADOS_IDENTIDADE, ...ESTADOS_DECISAO_DONO])
export const ORIGENS_DECISAO_DONO = Object.freeze(['owner-veto', 'owner-decision'])
/** Itens da fila que esperam decisão e não são melhoria (V28). */
// EN5.8 (V14): reprovação da avaliação de personalidade que o corretor não trata entra aqui, visível, sem
// nova tentativa automática nem trabalho de implementação aberto sozinho.
// EN5.13 (RF.3): regressão atribuída que ficou contida (volta não segura, não testada, fora da concessão ou
// com dependentes) ou cuja volta divergiu: a decisão é do dono, com a recomendação, sem nova tentativa.
export const TIPOS_ITEM_FILA = Object.freeze(['permission-denied', 'personality-eval-not-auto-correctable', 'attributed-regression'])
// pending espera o dono; closed já foi decidido/encerrado e é o único que o teto pode descartar.
const ESTADOS_ITEM_FILA = Object.freeze(['pending', 'closed'])
// Teto da fila ativa. No excesso, sai primeiro o encerrado (com trilha); pendência nunca some: vai para o
// arquivo, que a consulta continua mostrando.
const MAXIMO_ITENS_FILA = 500
const MAXIMO_EVIDENCIAS_ITEM = 20
const MAXIMO_TRILHA_FILA = 500
const ACOES_TRILHA_FILA = Object.freeze(['archived', 'restored', 'closed', 'discarded-closed'])
const ITEM_FILA = /^queue-[a-f0-9]{40}$/
// EN5.14 (AC22, RF.1, V35, V8): destino do saneamento por entidade inventariada, sempre com motivo. Campo
// aditivo do v2 (sem coluna nem migração): o v1 nunca o guarda. Lacuna não ganha destino; vetada não volta.
export const DESTINOS_SANEAMENTO = Object.freeze(['fila-canonica', 'arquivada', 'vetada'])
export const POPULACOES_SANEAMENTO = Object.freeze(['melhoria', 'orfao', 'falha', 'padrao', 'delegacao'])
const MAXIMO_DESTINOS_SANEAMENTO = 50_000
const MAXIMO_HISTORICO_DESTINO = 20
const REF_SANEAMENTO = /^[^\u0000-\u001f\u007f]{1,300}$/
/** Marcação gravada no lugar de um campo livre que parece segredo. */
export const MOTIVO_REDIGIDO = '[redigido: parece segredo]'
// Controles C0/C1, separadores de linha/parágrafo, larguras zero e controles bidirecionais.
const CONTROLES = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/g
export const TIPOS_APELIDO = Object.freeze(['candidate', 'job', 'proposal', 'receipt', 'round', 'pattern'])
// O candidato operacional mantém o prefixo improvement- (o espelho do omni.db exige
// `id GLOB 'improvement-?*'` em aprendizado_achados); quem muda é a proposta do autoaperfeiçoamento.
export const PREFIXO_CANDIDATO = 'improvement-'
export const PREFIXO_PROPOSTA = 'proposal-'
// Estados terminais do job de melhoria no store (automacao-melhorias.mjs): concluído, aprendido do
// legado, teto esgotado e irrecuperável. Só eles saem da checagem de jobs vivos duplicados; qualquer
// outro estado, inclusive a release preparada que espera o dono, ainda ocupa a candidata.
export const ESTADOS_TERMINAIS_JOB_MELHORIA = Object.freeze(['completed', 'learned', 'exhausted', 'unrecoverable'])
const PADRAO_DE_FALHA = /^failure-pattern-[A-Za-z0-9-]{1,80}$/
const HASH = /^[a-f0-9]{64}$/
const ESTADOS_ARTEFATO = new Set(['materialized', 'missing'])

function sha256(valor) {
  return createHash('sha256').update(String(valor ?? ''), 'utf8').digest('hex')
}

function agora(valor) {
  return valor ? new Date(valor).toISOString() : new Date().toISOString()
}

function dataValida(valor) {
  return typeof valor === 'string' && Number.isFinite(Date.parse(valor))
}

export function padraoDeFalhaValido(valor) {
  return typeof valor === 'string' && PADRAO_DE_FALHA.test(valor)
}

/** Chave da candidata operacional: origem (padrão de falha ou categoria), alvo e conteúdo semântico. */
export function chaveDaCandidata(candidate) {
  return {
    origem: padraoDeFalhaValido(candidate?.patternId)
      ? `failure-pattern:${candidate.patternId}`
      : `operational:${String(candidate?.category ?? 'sem-categoria')}`,
    alvo: String(candidate?.destination ?? 'sem-alvo'),
    conteudo: fingerprintSemanticoMelhoria(candidate ?? {})
  }
}

/** Chave da proposta de autoaperfeiçoamento: a fonte declarada, o destino e o rascunho. */
export function chaveDaProposta(proposal) {
  return {
    origem: `${String(proposal?.source?.kind ?? 'sem-fonte')}:${String(proposal?.source?.id ?? 'sem-id')}`,
    alvo: String(proposal?.destination ?? 'sem-alvo'),
    conteudo: sha256(JSON.stringify(proposal?.draft ?? null))
  }
}

export function impressaoDaChave(chave) {
  return sha256(JSON.stringify([chave.origem, chave.alvo, chave.conteudo]))
}

export function idDaEntidade(chave) {
  return `entity-${impressaoDaChave(chave).slice(0, 40)}`
}

function apelidosDaCandidata(candidate) {
  const apelidos = [{ kind: 'candidate', id: candidate.id }]
  if (padraoDeFalhaValido(candidate.patternId)) apelidos.push({ kind: 'pattern', id: candidate.patternId })
  for (const ref of Array.isArray(candidate.sourceRefs) ? candidate.sourceRefs : []) {
    if (ref?.kind === 'personality-eval' && HASH.test(ref.evalRoundFingerprint ?? '')) {
      apelidos.push({ kind: 'round', id: ref.evalRoundFingerprint })
    }
  }
  return apelidos
}

function apelidosDaProposta(proposal) {
  const apelidos = [{ kind: 'proposal', id: proposal.id }]
  if (proposal?.source?.kind === 'failure-pattern' && padraoDeFalhaValido(proposal.source.id)) {
    apelidos.push({ kind: 'pattern', id: proposal.source.id })
  }
  return apelidos
}

const chaveDoApelido = (apelido) => `${apelido.kind}:${apelido.id}`

function ordenarApelidos(apelidos) {
  const vistos = new Map()
  for (const apelido of apelidos) {
    if (TIPOS_APELIDO.includes(apelido?.kind) && typeof apelido.id === 'string' && apelido.id) {
      vistos.set(chaveDoApelido(apelido), { kind: apelido.kind, id: apelido.id })
    }
  }
  return [...vistos.values()].sort((a, b) => chaveDoApelido(a).localeCompare(chaveDoApelido(b)))
}

/**
 * Derivação pura: lê as fontes e diz a que entidade cada registro pertence, sem gravar nada.
 * Devolve entidades (com apelidos), órfãos (registro que aponta para quem não existe) e duplicatas:
 * colisão de chave (dois registros do mesmo tipo na mesma chave), ID repetido na mesma fonte, ou
 * dois jobs vivos para a mesma candidata. Candidata, proposta, job e recibo pertencem a uma única
 * entidade; padrão de falha e rodada podem gerar várias, e o resolvedor devolve todas.
 */
export function derivarEntidades({ candidatos = [], jobs = [], propostas = [], recibos = [] } = {}) {
  const entidades = new Map()
  const porApelido = new Map()
  const duplicatas = []
  const orfaos = []
  const indexar = (apelido, entidadeId) => {
    const chave = chaveDoApelido(apelido)
    const destino = porApelido.get(chave) ?? new Set()
    destino.add(entidadeId)
    porApelido.set(chave, destino)
  }
  const unica = (kind, id) => {
    const destino = porApelido.get(`${kind}:${id}`)
    return destino?.size === 1 ? [...destino][0] : null
  }

  const anexar = (chave, apelidos, tipoPrincipal) => {
    const id = idDaEntidade(chave)
    const principal = apelidos.find((item) => item.kind === tipoPrincipal)
    if (porApelido.has(chaveDoApelido(principal))) {
      // O mesmo ID duas vezes na fonte: acusa e não anexa de novo (nada é deduplicado em silêncio).
      duplicatas.push({ kind: tipoPrincipal, reason: 'repeated-id', entityId: id, ids: [principal.id] })
      return id
    }
    const atual = entidades.get(id) ?? {
      id, key: chave, keyFingerprint: impressaoDaChave(chave), status: 'resolved', aliases: []
    }
    const mesmoTipo = atual.aliases.filter((item) => item.kind === tipoPrincipal)
    if (mesmoTipo.length > 0) {
      // Colisão de chave: ambígua e pendente; os registros ficam como estão, nada é fundido.
      atual.status = 'ambiguous-pending'
      duplicatas.push({
        kind: tipoPrincipal,
        reason: 'key-collision',
        entityId: id,
        ids: [...mesmoTipo.map((item) => item.id), principal.id].sort()
      })
    }
    atual.aliases = ordenarApelidos([...atual.aliases, ...apelidos])
    entidades.set(id, atual)
    for (const apelido of apelidos) indexar(apelido, id)
    return id
  }

  for (const candidate of candidatos) {
    if (typeof candidate?.id !== 'string' || !candidate.id) continue
    anexar(chaveDaCandidata(candidate), apelidosDaCandidata(candidate), 'candidate')
  }
  for (const proposal of propostas) {
    if (typeof proposal?.id !== 'string' || !proposal.id) continue
    anexar(chaveDaProposta(proposal), apelidosDaProposta(proposal), 'proposal')
  }
  const vivosPorCandidata = new Map()
  for (const job of jobs) {
    if (typeof job?.id !== 'string' || !job.id) continue
    const alvo = unica('candidate', job.candidateId)
    if (!alvo) {
      orfaos.push({ kind: 'job', id: job.id, ref: { kind: 'candidate', id: job.candidateId ?? null } })
      continue
    }
    if (porApelido.has(`job:${job.id}`)) {
      duplicatas.push({ kind: 'job', reason: 'repeated-id', entityId: alvo, ids: [job.id] })
      continue
    }
    const entidade = entidades.get(alvo)
    entidade.aliases = ordenarApelidos([...entidade.aliases, { kind: 'job', id: job.id }])
    indexar({ kind: 'job', id: job.id }, alvo)
    // O próprio store só admite um job não terminal por candidata (sincronizarAutomacaoMelhorias).
    if (!ESTADOS_TERMINAIS_JOB_MELHORIA.includes(job.state)) {
      const vivos = vivosPorCandidata.get(job.candidateId) ?? []
      vivos.push(job.id)
      vivosPorCandidata.set(job.candidateId, vivos)
    }
  }
  for (const [candidateId, ids] of vivosPorCandidata) {
    if (ids.length > 1) {
      duplicatas.push({ kind: 'job', reason: 'live-jobs', entityId: unica('candidate', candidateId), ids: [...ids].sort() })
    }
  }
  for (const recibo of recibos) {
    if (typeof recibo?.id !== 'string' || !recibo.id || typeof recibo.subjectId !== 'string') continue
    const alvo = unica('candidate', recibo.subjectId) ?? unica('proposal', recibo.subjectId)
    if (!alvo) {
      // Recibo de memória ou de rodada aponta para outra coisa: só acusa o que diz ser de melhoria.
      if (/^(?:improvement|proposal)-/.test(recibo.subjectId)) {
        orfaos.push({ kind: 'receipt', id: recibo.id, ref: { kind: 'subject', id: recibo.subjectId } })
      }
      continue
    }
    const entidade = entidades.get(alvo)
    entidade.aliases = ordenarApelidos([...entidade.aliases, { kind: 'receipt', id: recibo.id }])
    indexar({ kind: 'receipt', id: recibo.id }, alvo)
  }
  const lista = [...entidades.values()].sort((a, b) => a.id.localeCompare(b.id))
  return {
    entidades: lista,
    orfaos,
    duplicatas,
    ambiguas: lista.filter((item) => item.status === 'ambiguous-pending').map((item) => item.id),
    apelidos: lista.reduce((total, item) => total + item.aliases.length, 0),
    resolver: (kind, id) => [...(porApelido.get(`${kind}:${id}`) ?? [])].sort()
  }
}

async function lerJsonSeExistir(caminho) {
  try {
    return JSON.parse(await readFile(caminho, 'utf8'))
  } catch (erro) {
    if (erro?.code === 'ENOENT') return null
    throw erro
  }
}

/**
 * Reconcilia a partir dos arquivos da casa (ou de uma cópia datada), só lendo: nenhum store é
 * aberto pelo dono (que poderia migrar e gravar) e nada é escrito. Serve à reconciliação e à
 * contagem de apelidos na cópia (EN3.3).
 */
export async function reconciliarEntidadesDaCasa(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  const [ciclo, automacao, autoaperfeicoamento, recibos] = await Promise.all([
    lerJsonSeExistir(join(casa, 'runs', 'operational-cycle.json')),
    lerJsonSeExistir(join(casa, 'runs', 'operational-improvement-automation.json')),
    lerJsonSeExistir(join(casa, 'learning', 'self-improvement.json')),
    lerJsonSeExistir(join(casa, 'learning', 'evolution-receipts.json'))
  ])
  return derivarEntidades({
    candidatos: ciclo?.improvementCandidates ?? [],
    jobs: automacao?.jobs ?? [],
    propostas: autoaperfeicoamento?.proposals ?? [],
    recibos: recibos?.receipts ?? []
  })
}

/** Uso real do V2: candidatas nascidas de falha, criadas desde `desde`, sem patternId. */
export function candidatasDeFalhaSemPadrao(candidatos = [], { desde = null, categorias = ['repeated-tool-failure', 'owner-correction'] } = {}) {
  return candidatos.filter((item) =>
    categorias.includes(item?.category) &&
    (desde === null || Date.parse(item.createdAt) >= Date.parse(desde)) &&
    !padraoDeFalhaValido(item.patternId)
  )
}

// ----- Estado persistido (aditivo): apelidos, lição e artefato por entidade -----

export function caminhoDoRegistroEntidades(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  return join(casa, 'learning', 'improvement-entities.json')
}

function vazio(at = agora()) {
  return {
    schemaVersion: REGISTRO_ENTIDADES_SCHEMA_VERSION,
    contract: CONTRATO_REGISTRO_ENTIDADES,
    store: { id: 'omni-local-improvement-entities', createdAt: at, updatedAt: at },
    entities: [],
    queue: []
  }
}

const decidida = (entidade) => ESTADOS_DECISAO_DONO.includes(entidade?.status)

function decisaoValida(item) {
  const decisao = item.decision ?? null
  if (!decidida(item)) return decisao === null
  return Boolean(
    decisao && decisao.state === item.status && ORIGENS_DECISAO_DONO.includes(decisao.origin) &&
    ESTADOS_IDENTIDADE.includes(decisao.priorStatus) && dataValida(decisao.decidedAt) &&
    (decisao.receiptId === null || (typeof decisao.receiptId === 'string' && decisao.receiptId.length > 0)) &&
    typeof decisao.reason === 'string' && decisao.reason.length > 0 && decisao.reason.length <= 300
  )
}

const textoCurtoValido = (valor, maximo) => typeof valor === 'string' && valor.length > 0 && valor.length <= maximo

function itemFilaValido(item, { arquivado = false } = {}) {
  const encerrado = item?.state === 'closed'
  return Boolean(
    item && ITEM_FILA.test(item.id ?? '') && TIPOS_ITEM_FILA.includes(item.kind) &&
    ESTADOS_ITEM_FILA.includes(item.state) && textoCurtoValido(item.reason, 300) &&
    (item.toolName === null || textoCurtoValido(item.toolName, 100)) &&
    HASH.test(item.signature ?? '') && Number.isSafeInteger(item.occurrences) && item.occurrences >= 1 &&
    Number.isSafeInteger(item.version) && item.version >= 1 && Array.isArray(item.evidence) &&
    item.evidence.length <= MAXIMO_EVIDENCIAS_ITEM && item.evidence.every((valor) => HASH.test(valor ?? '')) &&
    dataValida(item.firstSeenAt) && dataValida(item.lastSeenAt) &&
    (encerrado
      ? dataValida(item.closedAt) && textoCurtoValido(item.closeReason, 300)
      : item.closedAt === undefined && item.closeReason === undefined) &&
    // O arquivo só guarda pendência (o encerrado fica na fila ativa até o teto descartá-lo, com trilha).
    (arquivado ? !encerrado && dataValida(item.archivedAt) : item.archivedAt === undefined)
  )
}

function arquivoDaFilaValido(arquivo) {
  if (arquivo === undefined) return true
  const contador = (valor) => Number.isSafeInteger(valor) && valor >= 0
  return Boolean(
    arquivo && Array.isArray(arquivo.items) && arquivo.items.every((item) => itemFilaValido(item, { arquivado: true })) &&
    contador(arquivo.archivedTotal) && contador(arquivo.restoredTotal) && contador(arquivo.discardedClosedTotal) &&
    Array.isArray(arquivo.trail) && arquivo.trail.length <= MAXIMO_TRILHA_FILA &&
    arquivo.trail.every((passo) => ACOES_TRILHA_FILA.includes(passo?.action) && ITEM_FILA.test(passo.itemId ?? '') && dataValida(passo.at))
  )
}

function passoDeDestinoValido(passo) {
  return Boolean(passo && DESTINOS_SANEAMENTO.includes(passo.destination) && textoCurtoValido(passo.reason, 300) && dataValida(passo.recordedAt))
}

function destinoSaneamentoValido(item) {
  return Boolean(
    item && REF_SANEAMENTO.test(item.ref ?? '') && POPULACOES_SANEAMENTO.includes(item.population) &&
    passoDeDestinoValido(item) && typeof item.unverified === 'boolean' && Array.isArray(item.history) &&
    item.history.length <= MAXIMO_HISTORICO_DESTINO && item.history.every(passoDeDestinoValido)
  )
}

function saneamentoValido(saneamento) {
  if (saneamento === undefined) return true
  const refs = Array.isArray(saneamento?.destinations) ? saneamento.destinations.map((item) => item?.ref) : null
  return Boolean(
    refs && refs.length <= MAXIMO_DESTINOS_SANEAMENTO && saneamento.destinations.every(destinoSaneamentoValido) &&
    new Set(refs).size === refs.length && HASH.test(saneamento.proposalFingerprint ?? '') && dataValida(saneamento.countedAt)
  )
}

function filaSemRepeticao(registro) {
  const ids = [...registro.queue, ...(registro.queueArchive?.items ?? [])].map((item) => item.id)
  return new Set(ids).size === ids.length
}

function licaoValida(valor) {
  return valor === null || Boolean(
    valor && valor.state === 'learned' && typeof valor.memoryId === 'string' && valor.memoryId &&
    HASH.test(valor.candidateFingerprint ?? '') && dataValida(valor.recordedAt)
  )
}

function artefatoValido(valor) {
  // Materialização legada (na árvore de trabalho, antes do EN3.5) nunca é afirmada aqui como
  // materializada: só entra para anotar a ausência (V1).
  if (valor?.kind === 'legacy-working-tree') {
    return valor.state === 'missing' && (valor.path === null || typeof valor.path === 'string') &&
      typeof valor.missingReason === 'string' && dataValida(valor.missingSince) && dataValida(valor.recordedAt)
  }
  return valor === null || Boolean(
    valor && ESTADOS_ARTEFATO.has(valor.state) && valor.kind === 'isolated-branch' &&
    typeof valor.path === 'string' && typeof valor.branch === 'string' &&
    /^[a-f0-9]{40,64}$/.test(valor.commitSha ?? '') && /^[a-f0-9]{40,64}$/.test(valor.baseCommitSha ?? '') &&
    /^[a-f0-9]{40,64}$/.test(valor.blobSha ?? '') && HASH.test(valor.contentFingerprint ?? '') &&
    HASH.test(valor.entryFingerprint ?? '') && dataValida(valor.recordedAt) &&
    (valor.state !== 'missing' || (typeof valor.missingReason === 'string' && dataValida(valor.missingSince)))
  )
}

const TIPOS_EFEITO_VETADO = new Set(['working-tree-file', 'isolated-branch'])
// recovery-pending (revisão do EN5.10c): outro mexeu no arquivo depois do efeito vetado e o Omni não regravou
// nada; a recuperação fica pendente, com a entrada (entryId) a recuperar. kept-foreign-change é só leitura do
// que a primeira versão deste ramo pode ter gravado: o código novo não grava mais esse desfecho.
// recovery-resolved (G5): a entrada do Omni já não está no arquivo (o dono a tirou, ou o arquivo sumiu); fica a
// data da resolução, e a entrada, para a trilha.
const DESFECHOS_EFEITO_VETADO = new Set(['undone', 'no-own-effect', 'recovery-pending', 'recovery-resolved', 'kept-foreign-change', 'kept-foreign-move'])
const DESFECHOS_COM_ENTRADA = new Set(['recovery-pending', 'recovery-resolved'])

function efeitoVetadoValido(valor) {
  return valor === null || Boolean(
    valor && valor.state === 'vetoed-during-effect' && TIPOS_EFEITO_VETADO.has(valor.kind) &&
    textoCurtoValido(valor.path, 400) && DESFECHOS_EFEITO_VETADO.has(valor.undo) && dataValida(valor.recordedAt) &&
    (DESFECHOS_COM_ENTRADA.has(valor.undo) ? textoCurtoValido(valor.entryId, 200) : valor.entryId === undefined) &&
    (valor.undo === 'recovery-resolved' ? dataValida(valor.resolvedAt) : valor.resolvedAt === undefined) &&
    (valor.root === undefined || (DESFECHOS_COM_ENTRADA.has(valor.undo) && textoCurtoValido(valor.root, 1000) && isAbsolute(valor.root)))
  )
}

function entidadeValida(item, versao = REGISTRO_ENTIDADES_SCHEMA_VERSION) {
  return Boolean(
    item && typeof item.id === 'string' && item.id.startsWith('entity-') &&
    item.key && typeof item.key.origem === 'string' && typeof item.key.alvo === 'string' &&
    HASH.test(item.key.conteudo ?? '') && item.keyFingerprint === impressaoDaChave(item.key) &&
    item.id === idDaEntidade(item.key) && (versao === 1 ? ESTADOS_IDENTIDADE : ESTADOS_ENTIDADE).includes(item.status) &&
    decisaoValida(item) &&
    Array.isArray(item.aliases) && item.aliases.every((apelido) => TIPOS_APELIDO.includes(apelido?.kind) && typeof apelido.id === 'string') &&
    licaoValida(item.lesson ?? null) && artefatoValido(item.artifact ?? null) &&
    efeitoVetadoValido(item.effectVeto ?? null) &&
    dataValida(item.createdAt) && dataValida(item.updatedAt)
  )
}

function validar(registro, caminho) {
  const v1 = registro?.schemaVersion === 1 && registro.contract === CONTRATO_REGISTRO_ENTIDADES_V1 &&
    !Object.hasOwn(registro, 'queue') && !Object.hasOwn(registro, 'queueArchive') && !Object.hasOwn(registro, 'sanitation')
  const v2 = registro?.schemaVersion === 2 && registro.contract === CONTRATO_REGISTRO_ENTIDADES &&
    Array.isArray(registro.queue) && registro.queue.length <= MAXIMO_ITENS_FILA &&
    registro.queue.every((item) => itemFilaValido(item)) && arquivoDaFilaValido(registro.queueArchive) && filaSemRepeticao(registro) &&
    saneamentoValido(registro.sanitation)
  if (
    !(v1 || v2) ||
    registro.store?.id !== 'omni-local-improvement-entities' ||
    !Array.isArray(registro.entities) || !registro.entities.every((item) => entidadeValida(item, registro.schemaVersion))
  ) throw new Error(`Registro de entidades fora do contrato v${registro?.schemaVersion === 1 ? 1 : REGISTRO_ENTIDADES_SCHEMA_VERSION}: ${caminho}`)
  return registro
}

// v1 sobe para v2 só em memória: ler não grava (a gravação decide a forma em disco, abaixo).
function emMemoriaV2(registro) {
  if (registro.schemaVersion === REGISTRO_ENTIDADES_SCHEMA_VERSION) return registro
  return {
    schemaVersion: REGISTRO_ENTIDADES_SCHEMA_VERSION,
    contract: CONTRATO_REGISTRO_ENTIDADES,
    store: registro.store,
    entities: registro.entities,
    queue: []
  }
}

// Forma em disco: v1 enquanto nada do v2 existe (decisão do dono, fila, arquivo da fila ou destinos do
// saneamento), para a raiz antiga seguir lendo.
function formaEmDisco(registro) {
  if (registro.queue.length > 0 || registro.queueArchive !== undefined || registro.sanitation !== undefined || registro.entities.some(decidida)) return registro
  return {
    schemaVersion: 1,
    contract: CONTRATO_REGISTRO_ENTIDADES_V1,
    store: registro.store,
    entities: registro.entities
  }
}

async function lerComBruto(casa) {
  const caminho = caminhoDoRegistroEntidades(casa)
  let bruto
  try {
    bruto = await readFile(caminho, 'utf8')
  } catch (erro) {
    if (erro?.code === 'ENOENT') return { bruto: null, versaoEmDisco: null, registro: vazio() }
    throw erro
  }
  const registro = JSON.parse(bruto)
  if (Number.isInteger(registro?.schemaVersion) && registro.schemaVersion > REGISTRO_ENTIDADES_SCHEMA_VERSION) {
    throw new Error(`Registro de entidades v${registro.schemaVersion} é mais novo que este plugin.`)
  }
  validar(registro, caminho)
  return { bruto, versaoEmDisco: registro.schemaVersion, registro: emMemoriaV2(registro) }
}

export async function lerRegistroEntidades(casa) {
  return (await lerComBruto(casa)).registro
}

// Cópia datada do v1 antes da primeira gravação v2 (regra da casa: arquivo de estado só com cópia ao lado).
async function copiarV1AoLado(caminho, bruto) {
  const carimbo = new Date().toISOString().replace(/[:.]/g, '-')
  for (let tentativa = 0; tentativa < 5; tentativa += 1) {
    const sufixo = tentativa === 0 ? '' : `-${tentativa}`
    try {
      await writeFile(caminho.replace(/\.json$/, `.v1-${carimbo}${sufixo}.json`), bruto, { encoding: 'utf8', flag: 'wx' })
      return
    } catch (erro) {
      if (erro?.code !== 'EEXIST') throw erro
    }
  }
  throw new Error('Cópia do registro de entidades v1 não foi gravada: a migração para v2 não segue sem ela.')
}

async function adquirirTrava(casa) {
  const caminho = join(casa, 'learning', 'improvement-entities.lock')
  await mkdir(dirname(caminho), { recursive: true })
  for (let tentativa = 0; tentativa < 80; tentativa += 1) {
    try {
      const handle = await open(caminho, 'wx')
      return async () => {
        await handle.close()
        await unlink(caminho).catch(() => undefined)
      }
    } catch (erro) {
      if (!['EEXIST', 'EPERM'].includes(erro?.code)) throw erro
      const info = await stat(caminho).catch(() => null)
      if (info && Date.now() - info.mtimeMs > 60_000) await unlink(caminho).catch(() => undefined)
      await new Promise((resolver) => setTimeout(resolver, 25))
    }
  }
  throw new Error('Registro de entidades ocupado por outra escrita.')
}

// `depoisDeGravar` (opcional) roda ainda sob a trava, só quando houve escrita: quem precisa ler de volta o
// que gravou faz isso aqui, sem janela para outro escritor entre a escrita e o readback.
async function alterar(casa, mutar, { depoisDeGravar = null } = {}) {
  const soltar = await adquirirTrava(casa)
  try {
    const { bruto, versaoEmDisco, registro } = await lerComBruto(casa)
    const antes = JSON.stringify(registro)
    const resultado = await mutar(registro, { bruto })
    // Ler não grava: sem mudança de conteúdo, nada é regravado nem carimbado.
    if (JSON.stringify(registro) === antes) return resultado
    registro.store.updatedAt = agora()
    const caminho = caminhoDoRegistroEntidades(casa)
    const disco = formaEmDisco(registro)
    validar(disco, caminho)
    if (versaoEmDisco === 1 && disco.schemaVersion === 2) await copiarV1AoLado(caminho, bruto)
    const temporario = `${caminho}.${process.pid}.${randomUUID()}.novo`
    await writeFile(temporario, `${JSON.stringify(disco, null, 2)}\n`, 'utf8')
    await rename(temporario, caminho)
    if (typeof depoisDeGravar === 'function') return await depoisDeGravar(resultado)
    return resultado
  } finally {
    await soltar()
  }
}

function entidadeDoRegistro(registro, candidate, at) {
  const chave = chaveDaCandidata(candidate)
  const id = idDaEntidade(chave)
  let entidade = registro.entities.find((item) => item.id === id)
  if (!entidade) {
    entidade = {
      id, key: chave, keyFingerprint: impressaoDaChave(chave), status: 'resolved', aliases: [],
      lesson: null, artifact: null, createdAt: at, updatedAt: at
    }
    registro.entities.push(entidade)
  }
  const outras = entidade.aliases.filter((item) => item.kind === 'candidate' && item.id !== candidate.id)
  if (outras.length > 0 && entidade.status === 'resolved') {
    entidade.status = 'ambiguous-pending'
    entidade.updatedAt = at
  } else if (outras.length > 0 && decidida(entidade) && entidade.decision.priorStatus === 'resolved') {
    // A colisão nunca apaga a decisão do dono: a ambiguidade fica anotada embaixo dela (V8).
    entidade.decision.priorStatus = 'ambiguous-pending'
    entidade.updatedAt = at
  }
  const apelidos = ordenarApelidos([...entidade.aliases, ...apelidosDaCandidata(candidate)])
  if (JSON.stringify(apelidos) !== JSON.stringify(entidade.aliases)) {
    entidade.aliases = apelidos
    entidade.updatedAt = at
  }
  return entidade
}

/** Entidade persistida da candidata (ou null), sem gravar. */
export async function entidadeDaCandidata(casa, candidate) {
  const registro = await lerRegistroEntidades(casa)
  return registro.entities.find((item) => item.id === idDaEntidade(chaveDaCandidata(candidate))) ?? null
}

/** Garante a entidade da candidata e anexa apelidos extras (job, recibo). Devolve a entidade. */
export async function registrarEntidadeDaCandidata(casa, candidate, { at, apelidos = [] } = {}) {
  const instante = agora(at)
  return alterar(casa, (registro) => {
    const entidade = entidadeDoRegistro(registro, candidate, instante)
    const juntos = ordenarApelidos([...entidade.aliases, ...apelidos])
    if (JSON.stringify(juntos) !== JSON.stringify(entidade.aliases)) {
      entidade.aliases = juntos
      entidade.updatedAt = instante
    }
    return structuredClone(entidade)
  })
}

function anotarLicao(entidade, recibo, instante) {
  if (entidade.lesson?.memoryId === recibo.memoryId && entidade.lesson?.candidateFingerprint === recibo.candidateFingerprint) return
  entidade.lesson = {
    state: 'learned',
    memoryId: recibo.memoryId,
    candidateFingerprint: recibo.candidateFingerprint,
    recordedAt: entidade.lesson?.recordedAt ?? instante
  }
  entidade.updatedAt = instante
}

/**
 * Lição (09) separada do artefato (10): grava só o recibo da memória, sem tocar o artefato. Em lote
 * (EN3.8): a ativação das lições roda a cada prompt, então são uma trava e uma escrita só, e só
 * quando algo mudou. `itens` = [{ candidate, receipt }]. Devolve os IDs das entidades.
 */
export async function registrarLicoesDasEntidades(casa, itens = [], { at } = {}) {
  if (!itens.length) return []
  const instante = agora(at)
  const anotar = (registro) => itens.map(({ candidate, receipt }) => {
    const entidade = entidadeDoRegistro(registro, candidate, instante)
    anotarLicao(entidade, receipt, instante)
    return entidade.id
  })
  // Prévia sem trava: no prompt sem lição nova nada muda, e então nem a trava é tomada.
  const previa = await lerRegistroEntidades(casa)
  const antes = JSON.stringify(previa)
  const ids = anotar(previa)
  if (JSON.stringify(previa) === antes) return ids
  return alterar(casa, anotar)
}

/**
 * Artefato materializado fora do checkout (EN3.5): commit isolado com impressão do conteúdo.
 * EN5.10c: é também a rechecagem compensatória depois do efeito. Sob a trava do registro, a decisão do
 * dono é lida de novo, no registro e no ledger (o veto que veio só do ledger também segura); com decisão,
 * nada é registrado e quem chama desfaz o próprio efeito. A trava do ledger nunca é tomada aqui: só leitura.
 */
export async function registrarArtefatoDaEntidade(casa, candidate, artefato, { at } = {}) {
  const instante = agora(at)
  return alterar(casa, async (registro) => {
    const entidade = entidadeDoRegistro(registro, candidate, instante)
    const doRegistro = decisaoDoRegistro(entidade, entidade.id)
    if (doRegistro) return { result: 'owner-decision', decision: doRegistro, entity: structuredClone(entidade) }
    const doLedger = vetoDoLedger(await lerLedgerDaDecisao(casa), entidade.id, entidade, candidate)
    if (doLedger) return { result: 'owner-decision', decision: doLedger, entity: structuredClone(entidade) }
    if (entidade.status === 'ambiguous-pending') return { result: 'ambiguous-entity', entity: structuredClone(entidade) }
    // Só os campos verificáveis entram; estado e tipo são deste módulo, nunca de quem chama (V9).
    const proximo = {
      state: 'materialized',
      kind: 'isolated-branch',
      path: artefato?.path,
      branch: artefato?.branch,
      commitSha: artefato?.commitSha,
      baseCommitSha: artefato?.baseCommitSha,
      blobSha: artefato?.blobSha,
      contentFingerprint: artefato?.contentFingerprint,
      entryFingerprint: artefato?.entryFingerprint,
      recordedAt: instante
    }
    if (!artefatoValido(proximo)) throw new Error('Artefato isolado sem commit, blob e impressão verificáveis.')
    entidade.artifact = proximo
    entidade.updatedAt = instante
    return { result: 'recorded', entity: structuredClone(entidade) }
  })
}

/**
 * EN5.10c: o dono vetou com o efeito do Omni em voo. Fica anotado na entidade (sem artefato, que nunca é
 * registrado para a entidade vetada): o tipo e o caminho do efeito e o desfecho do desfazer (desfeito; ref
 * mantida porque outro a moveu; ou recuperação pendente, com a entrada, porque outro mexeu no arquivo e nada
 * foi regravado). Campo aditivo: a raiz antiga o preserva ao regravar.
 */
export async function registrarEfeitoVetadoDaEntidade(casa, candidate, { kind, path, undo, entryId, root, at } = {}) {
  const instante = agora(at)
  const nota = {
    state: 'vetoed-during-effect', kind, path, undo,
    ...(entryId !== undefined ? { entryId } : {}),
    ...(root !== undefined ? { root } : {}),
    recordedAt: instante
  }
  if (!efeitoVetadoValido(nota)) throw new Error('Efeito vetado sem tipo, caminho ou desfecho verificáveis.')
  return alterar(casa, (registro) => {
    const entidade = entidadeDoRegistro(registro, candidate, instante)
    entidade.effectVeto = nota
    entidade.updatedAt = instante
    return structuredClone(entidade)
  })
}

export const MOTIVO_RECUPERACAO_PENDENTE = 'owner-veto-recovery-pending'
export const MOTIVO_RECUPERACAO_NAO_VERIFICADA = 'owner-veto-recovery-unverified'
const AUSENCIA_DO_ARQUIVO = new Set(['ENOENT', 'ENOTDIR'])

// A entrada do Omni (entryId) continua no arquivo e ainda é da entidade vetada: pelo id de uma candidata dela
// (a entrada que o Omni criou) ou pela fusão que o Omni gravou (mergedCandidateIds). Só a ausência provada
// (arquivo inexistente, ou JSON legível sem a entrada) conta como fora; o resto é presença (falha fechada).
// A raiz onde a entrada foi escrita fica na nota: conferida a partir de outro repositório, a ausência lá não
// prova nada e a pendência continua (falha fechada). Nota antiga, sem raiz, segue a regra de antes.
function mesmaRaiz(a, b) {
  const normal = (valor) => resolve(valor).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? normal(a).toLowerCase() === normal(b).toLowerCase() : normal(a) === normal(b)
}

async function entradaDoOmniNoArquivo(root, { path, entryId, root: raizDoEfeito }, entidade) {
  const partes = String(path).split('/')
  if (!isAbsolute(root ?? '') || isAbsolute(path) || partes.some((parte) => !parte || parte === '..')) return true
  if (raizDoEfeito !== undefined && !mesmaRaiz(root, raizDoEfeito)) return true
  let documento
  try {
    documento = JSON.parse(await readFile(join(root, ...partes), 'utf8'))
  } catch (erro) {
    return !AUSENCIA_DO_ARQUIVO.has(erro?.code)
  }
  const candidatas = new Set(entidade.aliases.filter((item) => item.kind === 'candidate').map((item) => item.id))
  const colecoes = documento && typeof documento === 'object' ? Object.values(documento).filter(Array.isArray) : []
  return colecoes.some((lista) => lista.some((item) => item?.id === entryId && (
    candidatas.has(item.id) || (Array.isArray(item.evidence?.mergedCandidateIds) && item.evidence.mergedCandidateIds.some((id) => candidatas.has(id)))
  )))
}

/**
 * G5 (revisão do EN5.10c): a recuperação pendente (effectVeto.undo === 'recovery-pending') segura promoção e
 * ativação do que está no repositório canônico até ser resolvida. Lê o registro uma vez; sem pendência, é só
 * isso. Com pendência, relê o arquivo de cada uma em `root`: se a entrada do Omni não está mais lá (o dono a
 * tirou, ou o arquivo sumiu), a recuperação está resolvida e fica anotada como recovery-resolved, com a data,
 * sob a trava do registro e só se ainda for a mesma pendência. Arquivo ilegível ou JSON quebrado não prova
 * ausência: segue pendente. `paths` restringe aos caminhos dados. Registro ilegível lança: quem chama recusa.
 */
export async function conferirRecuperacoesPendentes(casa, { root, paths = null, at } = {}) {
  const registro = await lerRegistroEntidades(casa)
  const pendentes = registro.entities.filter((item) => item.effectVeto?.undo === 'recovery-pending' &&
    (paths === null || paths.includes(item.effectVeto.path)))
  if (!pendentes.length) return { result: 'clear', pending: [], resolved: [] }
  const pending = []
  const resolvidas = []
  for (const entidade of pendentes) {
    const alvo = { entityId: entidade.id, path: entidade.effectVeto.path, entryId: entidade.effectVeto.entryId }
    const raizDoEfeito = entidade.effectVeto.root
    if (await entradaDoOmniNoArquivo(root, { ...alvo, root: raizDoEfeito }, entidade)) pending.push(alvo)
    else resolvidas.push(alvo)
  }
  if (resolvidas.length) {
    const instante = agora(at)
    await alterar(casa, (atual) => {
      for (const alvo of resolvidas) {
        const entidade = atual.entities.find((item) => item.id === alvo.entityId)
        const efeito = entidade?.effectVeto
        if (efeito?.undo !== 'recovery-pending' || efeito.path !== alvo.path || efeito.entryId !== alvo.entryId) continue
        entidade.effectVeto = { ...efeito, undo: 'recovery-resolved', resolvedAt: instante }
        entidade.updatedAt = instante
      }
    })
  }
  return { result: pending.length ? 'recovery-pending' : 'clear', pending, resolved: resolvidas }
}

/**
 * A recusa que cada caminho de promoção devolve enquanto houver recuperação pendente (null quando nada segura).
 * Sem conseguir ler o registro, recusa também (falha fechada), com o motivo de não verificada.
 */
export async function recusaPorRecuperacaoPendente(casa, { root, paths = null, at } = {}) {
  let conferencia
  try {
    conferencia = await conferirRecuperacoesPendentes(casa, { root, paths, at })
  } catch {
    return { result: MOTIVO_RECUPERACAO_PENDENTE, reason: MOTIVO_RECUPERACAO_NAO_VERIFICADA, recovery: { verified: false, pending: [] } }
  }
  if (conferencia.result === 'clear') return null
  return { result: MOTIVO_RECUPERACAO_PENDENTE, reason: MOTIVO_RECUPERACAO_PENDENTE, recovery: { verified: true, pending: conferencia.pending } }
}

/** V1: artefato ausente rebaixa o estado da entidade, com anotação; o registro antigo fica como está. */
export async function marcarArtefatoAusente(casa, candidate, { motivo, at } = {}) {
  const instante = agora(at)
  return alterar(casa, (registro) => {
    const entidade = entidadeDoRegistro(registro, candidate, instante)
    if (entidade.artifact?.state === 'missing' && entidade.artifact.missingReason === motivo) return structuredClone(entidade)
    entidade.artifact = entidade.artifact
      ? { ...entidade.artifact, state: 'missing', missingReason: motivo, missingSince: instante }
      : {
          state: 'missing',
          kind: 'legacy-working-tree',
          path: typeof candidate?.artifactRef?.path === 'string' ? candidate.artifactRef.path : null,
          missingReason: motivo,
          missingSince: instante,
          recordedAt: instante
        }
    entidade.updatedAt = instante
    return structuredClone(entidade)
  })
}

// ----- EN5.10: decisão do dono (V8, V27) e fila (V28) -----

/**
 * Campo livre antes de persistir (motivo do host, ferramenta, motivo do dono): sem controle nem quebra de
 * linha, espaço colapsado, tamanho limitado e, se parecer segredo (no texto inteiro, antes do corte e
 * também com os controles retirados, que poderiam partir um token), a marcação de redigido no lugar.
 * Devolve '' quando não sobra texto.
 */
export function sanitizarTextoLivre(valor, maximo = 300) {
  if (typeof valor !== 'string') return ''
  const limpo = valor.replace(CONTROLES, ' ').replace(/\s+/g, ' ').trim()
  if (!limpo) return ''
  if (pareceConterSegredo(limpo) || pareceConterSegredo(valor.replace(CONTROLES, ''))) return MOTIVO_REDIGIDO
  return limpo.length > maximo ? `${limpo.slice(0, maximo - 1).trimEnd()}…` : limpo
}

function textoDoMotivo(valor, rotulo) {
  const bruto = typeof valor === 'string' ? valor.replace(CONTROLES, ' ').replace(/\s+/g, ' ').trim() : ''
  if (!bruto || bruto.length > 300) throw new Error(`${rotulo} exige motivo de 1 a 300 caracteres.`)
  return sanitizarTextoLivre(bruto, 300)
}

// Grava a decisão do dono uma vez: decisão existente não é rebaixada nem trocada (devolve false).
function decidir(entidade, { state, origin, reason, receiptId = null }, instante) {
  if (decidida(entidade)) return false
  entidade.decision = { state, origin, reason, receiptId, priorStatus: entidade.status, decidedAt: instante }
  entidade.status = state
  entidade.updatedAt = instante
  return true
}

function anexarApelido(entidade, apelido, instante) {
  const juntos = ordenarApelidos([...entidade.aliases, apelido])
  if (JSON.stringify(juntos) !== JSON.stringify(entidade.aliases)) {
    entidade.aliases = juntos
    entidade.updatedAt = instante
  }
}

/**
 * Liga o veto de um recibo à entidade (V8): pelo entityId do recibo, pelo apelido do recibo ou do
 * sujeito (candidata ou proposta) e, se a entidade ainda não existe, pela candidata do ciclo. Recibo de
 * outra coisa (memória, rodada) devolve no-entity. Idempotente.
 */
export async function vetarEntidadeDoRecibo(casa, recibo, { at } = {}) {
  if (typeof recibo?.id !== 'string' || !recibo.id) throw new Error('Veto sem recibo.')
  const instante = agora(at)
  const sujeito = typeof recibo.subjectId === 'string' ? recibo.subjectId : null
  let candidate = null
  if (sujeito?.startsWith(PREFIXO_CANDIDATO)) {
    const { store } = await lerCicloOperacionalSemGravar(casa)
    candidate = store.improvementCandidates.find((item) => item.id === sujeito) ?? null
  }
  return alterar(casa, (registro) => {
    let entidade = (recibo.entityId ? registro.entities.find((item) => item.id === recibo.entityId) : null) ??
      registro.entities.find((item) => item.aliases.some((apelido) =>
        (apelido.kind === 'receipt' && apelido.id === recibo.id) ||
        (['candidate', 'proposal'].includes(apelido.kind) && apelido.id === sujeito))) ??
      null
    if (!entidade && candidate) entidade = entidadeDoRegistro(registro, candidate, instante)
    if (!entidade) return { result: 'no-entity', entityId: recibo.entityId ?? null }
    anexarApelido(entidade, { kind: 'receipt', id: recibo.id }, instante)
    const mudou = decidir(entidade, { state: 'vetada', origin: 'owner-veto', reason: 'veto-do-recibo', receiptId: recibo.id }, instante)
    return { result: mudou ? 'linked' : 'already-decided', entityId: entidade.id, status: entidade.status }
  })
}

/** Rejeição do dono (V27): estado próprio, com motivo; não é a rejeição da avaliação. */
export async function rejeitarEntidade(casa, entityId, { motivo, at } = {}) {
  const reason = textoDoMotivo(motivo, 'A rejeição do dono')
  const instante = agora(at)
  return alterar(casa, (registro) => {
    const entidade = registro.entities.find((item) => item.id === entityId)
    if (!entidade) return { result: 'not-found', entityId }
    const mudou = decidir(entidade, { state: 'rejeitada', origin: 'owner-decision', reason }, instante)
    return { result: mudou ? 'rejected' : 'already-decided', entity: structuredClone(entidade) }
  })
}

const VETO_NO_LEDGER = Object.freeze(['vetoed', 'reverted'])

async function lerLedgerDaDecisao(casa) {
  const ledger = await lerJsonSeExistir(join(casa, 'learning', 'evolution-receipts.json'))
  if (ledger !== null && !Array.isArray(ledger?.receipts)) throw new Error('Ledger de recibos ilegível para conferir a decisão do dono.')
  return ledger
}

function decisaoDoRegistro(entidade, entityId) {
  if (!decidida(entidade)) return null
  return { entityId, state: entidade.status, origin: entidade.decision.origin, receiptId: entidade.decision.receiptId, source: 'registry' }
}

function vetoDoLedger(ledger, entityId, entidade, candidate) {
  const recibosDaEntidade = new Set((entidade?.aliases ?? []).filter((item) => item.kind === 'receipt').map((item) => item.id))
  const candidateId = typeof candidate?.id === 'string' && candidate.id ? candidate.id : null
  const vetado = (ledger?.receipts ?? []).find((item) => VETO_NO_LEDGER.includes(item?.status) && (
    item.entityId === entityId ||
    recibosDaEntidade.has(item.id) ||
    (candidateId !== null && item.subjectId === candidateId)
  ))
  return vetado ? { entityId, state: 'vetada', origin: 'owner-veto', receiptId: vetado.id, source: 'ledger' } : null
}

/**
 * Fotografia da decisão do dono para várias candidatas (só leitura): o registro é lido uma vez e o ledger só
 * se alguma candidata não estiver decidida no registro. Devolve (candidate) => decisão | null. É fotografia:
 * serve para filtrar; quem vai gravar relê a decisão fresca (decisaoDoDonoDaCandidata) no ponto do efeito.
 * porApelido (G5 gate de recuperação do contexto): a candidata que já saiu do ciclo chega só com o ID; sem a
 * entidade pela chave, ela é achada pelo apelido de candidata. Só filtra (mais estrito), nunca libera.
 */
export async function leitorDecisoesDoDono(casa, { porApelido = false } = {}) {
  const registro = await lerRegistroEntidades(casa)
  let ledger
  let ledgerLido = false
  return async (candidate) => {
    const chave = idDaEntidade(chaveDaCandidata(candidate))
    const entidade = registro.entities.find((item) => item.id === chave) ?? (porApelido
      ? registro.entities.find((item) => item.aliases.some((apelido) => apelido.kind === 'candidate' && apelido.id === candidate?.id))
      : undefined)
    const entityId = entidade?.id ?? chave
    const doRegistro = decisaoDoRegistro(entidade, entityId)
    if (doRegistro) return doRegistro
    if (!ledgerLido) {
      ledger = await lerLedgerDaDecisao(casa)
      ledgerLido = true
    }
    return vetoDoLedger(ledger, entityId, entidade, candidate)
  }
}

/**
 * Decisão do dono que segura uma melhoria (só leitura, fresca a cada chamada): a da entidade no registro ou,
 * para o veto que chegou só pelo ledger (pacote de outra máquina), o recibo vetado da mesma entidade: pelo
 * entityId, pelo apelido de recibo da entidade ou, no recibo sem entityId, pelo sujeito (o ID da candidata).
 * Null sem decisão. Registro ou ledger ilegível lança: quem chama recusa (sem leitura, nada segue).
 */
export async function decisaoDoDonoDaCandidata(casa, candidate) {
  return (await leitorDecisoesDoDono(casa))(candidate)
}

function arquivoDaFila(registro) {
  registro.queueArchive ??= { items: [], archivedTotal: 0, restoredTotal: 0, discardedClosedTotal: 0, trail: [] }
  return registro.queueArchive
}

function anotarTrilha(registro, action, itemId, instante) {
  const arquivo = arquivoDaFila(registro)
  arquivo.trail = [...arquivo.trail, { action, itemId, at: instante }].slice(-MAXIMO_TRILHA_FILA)
}

const maisAntigo = (lista, campo) => lista.reduce((atual, item) => (Date.parse(item[campo]) < Date.parse(atual[campo]) ? item : atual))

/**
 * Teto da fila ativa: no excesso sai primeiro o item já encerrado (descartado, com contador e trilha);
 * sem encerrado, a pendência mais antiga vai para o arquivo (com contador e trilha), nunca some.
 */
function aplicarTetoDaFila(registro, instante) {
  while (registro.queue.length > MAXIMO_ITENS_FILA) {
    const encerrados = registro.queue.filter((item) => item.state === 'closed')
    if (encerrados.length > 0) {
      const sai = maisAntigo(encerrados, 'closedAt')
      registro.queue = registro.queue.filter((item) => item !== sai)
      arquivoDaFila(registro).discardedClosedTotal += 1
      anotarTrilha(registro, 'discarded-closed', sai.id, instante)
      continue
    }
    const sai = maisAntigo(registro.queue, 'lastSeenAt')
    registro.queue = registro.queue.filter((item) => item !== sai)
    const arquivo = arquivoDaFila(registro)
    arquivo.items.push({ ...sai, archivedAt: instante })
    arquivo.archivedTotal += 1
    anotarTrilha(registro, 'archived', sai.id, instante)
  }
}

// Tira a pendência do arquivo e a devolve à fila ativa (o teto é reaplicado por quem chama).
function restaurarDoArquivo(registro, id, instante) {
  const arquivo = registro.queueArchive
  const indice = arquivo ? arquivo.items.findIndex((item) => item.id === id) : -1
  if (indice === -1) return null
  const [item] = arquivo.items.splice(indice, 1)
  delete item.archivedAt
  registro.queue.push(item)
  arquivo.restoredTotal += 1
  anotarTrilha(registro, 'restored', id, instante)
  return item
}

/**
 * Item da fila (V28), consolidado por tipo e assinatura: a mesma recusa soma ocorrência; motivo novo sobe
 * a versão. A mesma evidência (tool_use_id) não conta duas vezes. Nunca vira candidata nem procedimento.
 * Pendência arquivada pelo teto que recorre volta à fila ativa (restored). Motivo e ferramenta passam
 * pela sanitização antes de persistir.
 */
export async function enfileirarItemDaFila(casa, { kind, signature, reason, toolName = null, evidenceId = null } = {}, { at } = {}) {
  if (!TIPOS_ITEM_FILA.includes(kind)) throw new Error(`Tipo de item de fila desconhecido: ${kind}.`)
  if (typeof signature !== 'string' || !signature) throw new Error('Item de fila sem assinatura.')
  const motivo = sanitizarTextoLivre(reason, 300)
  if (!motivo) throw new Error('O item de fila exige motivo de 1 a 300 caracteres.')
  const instante = agora(at)
  const assinatura = sha256(signature)
  const id = `queue-${sha256(`${kind}:${assinatura}`).slice(0, 40)}`
  const evidencia = evidenceId ? sha256(evidenceId) : null
  const ferramenta = sanitizarTextoLivre(toolName, 100) || null
  return alterar(casa, (registro) => {
    const ativo = registro.queue.find((atual) => atual.id === id)
    const arquivado = ativo ? null : registro.queueArchive?.items.find((atual) => atual.id === id) ?? null
    const existente = ativo ?? arquivado
    if (!existente) {
      const item = {
        id, kind, state: 'pending', reason: motivo, toolName: ferramenta, signature: assinatura,
        occurrences: 1, version: 1, evidence: evidencia ? [evidencia] : [], firstSeenAt: instante, lastSeenAt: instante
      }
      registro.queue.push(item)
      aplicarTetoDaFila(registro, instante)
      return { result: 'queued', item: structuredClone(item) }
    }
    if (evidencia && existente.evidence.includes(evidencia)) return { result: 'duplicate-evidence', item: structuredClone(existente) }
    const item = arquivado ? restaurarDoArquivo(registro, id, instante) : ativo
    item.occurrences += 1
    item.lastSeenAt = instante
    if (evidencia) item.evidence = [...item.evidence, evidencia].slice(-MAXIMO_EVIDENCIAS_ITEM)
    if (item.reason !== motivo) {
      item.reason = motivo
      item.version += 1
    }
    aplicarTetoDaFila(registro, instante)
    return { result: arquivado ? 'restored' : 'reinforced', item: structuredClone(item) }
  })
}

/**
 * Encerra um item da fila (o dono decidiu), com motivo. O encerrado sai da consulta de pendências e é o
 * único que o teto pode descartar, com trilha. Recorrência depois do encerramento soma ocorrência sem
 * reabrir a decisão.
 */
export async function encerrarItemDaFila(casa, id, { motivo, at } = {}) {
  const reason = textoDoMotivo(motivo, 'O encerramento do item da fila')
  const instante = agora(at)
  return alterar(casa, (registro) => {
    const item = registro.queue.find((atual) => atual.id === id) ?? restaurarDoArquivo(registro, id, instante)
    if (!item) return { result: 'not-found', id }
    if (item.state === 'closed') return { result: 'already-closed', item: structuredClone(item) }
    item.state = 'closed'
    item.closedAt = instante
    item.closeReason = reason
    anotarTrilha(registro, 'closed', id, instante)
    aplicarTetoDaFila(registro, instante)
    return { result: 'closed', item: structuredClone(item) }
  })
}

/**
 * A fila que espera decisão (só leitura), da mais antiga para a mais nova: as pendências da fila ativa e
 * as arquivadas pelo teto (archived: true). O encerrado não espera decisão e fica de fora.
 */
export async function lerFilaDeDecisoes(casa) {
  const registro = await lerRegistroEntidades(casa)
  return [
    ...registro.queue.filter((item) => item.state === 'pending').map((item) => ({ ...structuredClone(item), archived: false })),
    ...(registro.queueArchive?.items ?? []).map((item) => ({ ...structuredClone(item), archived: true }))
  ].sort((a, b) => Date.parse(a.firstSeenAt) - Date.parse(b.firstSeenAt))
}

/** Contagem da fila (só leitura): pendências ativas e arquivadas, encerrados, contadores e trilha. */
export async function resumoDaFilaDeDecisoes(casa) {
  const registro = await lerRegistroEntidades(casa)
  const arquivo = registro.queueArchive
  const active = registro.queue.filter((item) => item.state === 'pending').length
  const archived = arquivo?.items.length ?? 0
  return {
    pending: active + archived,
    active,
    archived,
    closed: registro.queue.filter((item) => item.state === 'closed').length,
    archivedTotal: arquivo?.archivedTotal ?? 0,
    restoredTotal: arquivo?.restoredTotal ?? 0,
    discardedClosedTotal: arquivo?.discardedClosedTotal ?? 0,
    trail: structuredClone(arquivo?.trail ?? [])
  }
}

// ----- EN5.14: destinos do saneamento (AC22, RF.1, V35, V8) -----

const mesmoDestino = (a, b) =>
  a.destination === b.destination && a.reason === b.reason && a.unverified === b.unverified && a.population === b.population

/**
 * Mescla pura dos destinos propostos (`itens` = [{ ref, populacao, destino, motivo, naoVerificado }]) no bloco
 * do registro. Só destino do RF.1 entra: lacuna (destino null) não ganha destino por palpite. Nada some: o
 * destino gravado que a recontagem não cobre fica como está; destino que muda guarda o anterior no histórico.
 * V8: vetada não volta; a recontagem que já não acha o veto (recibo que saiu do ledger) não rebaixa o destino.
 */
export function mesclarDestinosDoSaneamento(saneamento, itens = [], { instante, proposalFingerprint } = {}) {
  const atual = saneamento ? structuredClone(saneamento) : { proposalFingerprint, countedAt: instante, destinations: [] }
  const porRef = new Map(atual.destinations.map((item) => [item.ref, item]))
  const contagem = { gravados: 0, inalterados: 0, lacunas: 0, vetadasMantidas: [] }
  for (const proposto of itens) {
    if (!DESTINOS_SANEAMENTO.includes(proposto?.destino)) {
      contagem.lacunas += 1
      continue
    }
    const novo = {
      ref: proposto.ref,
      population: proposto.populacao,
      destination: proposto.destino,
      reason: sanitizarTextoLivre(proposto.motivo, 300),
      unverified: proposto.naoVerificado === true
    }
    const existente = porRef.get(novo.ref)
    if (!existente) {
      const item = { ...novo, recordedAt: instante, history: [] }
      atual.destinations.push(item)
      porRef.set(item.ref, item)
      contagem.gravados += 1
      continue
    }
    if (existente.destination === 'vetada' && novo.destination !== 'vetada') {
      contagem.vetadasMantidas.push(novo.ref)
      continue
    }
    if (mesmoDestino(existente, novo)) {
      contagem.inalterados += 1
      continue
    }
    existente.history = [...existente.history, { destination: existente.destination, reason: existente.reason, recordedAt: existente.recordedAt }]
      .slice(-MAXIMO_HISTORICO_DESTINO)
    Object.assign(existente, novo, { recordedAt: instante })
    contagem.gravados += 1
  }
  const mudou = contagem.gravados > 0
  if (mudou) {
    atual.proposalFingerprint = proposalFingerprint
    atual.countedAt = instante
  }
  return { saneamento: mudou ? atual : saneamento, mudou, ...contagem }
}

// Cópia ao lado do registro (regra da casa), nunca por cima de outra: carimbo e sufixo por tentativa.
async function guardarAoLado(caminho, rotulo, bruto) {
  const carimbo = new Date().toISOString().replace(/[:.]/g, '-')
  for (let tentativa = 0; tentativa < 5; tentativa += 1) {
    const arquivo = caminho.replace(/\.json$/, `.${rotulo}-${carimbo}${tentativa === 0 ? '' : `-${tentativa}`}.json`)
    try {
      await writeFile(arquivo, bruto, { encoding: 'utf8', flag: 'wx' })
      return arquivo
    } catch (erro) {
      if (erro?.code !== 'EEXIST') throw erro
    }
  }
  throw new Error(`Cópia ${rotulo} do registro de entidades não foi gravada.`)
}

async function lerBrutoAtual(caminho) {
  try {
    return await readFile(caminho, 'utf8')
  } catch (erro) {
    if (erro?.code === 'ENOENT') return null
    throw erro
  }
}

// Readback do saneamento: os destinos são os gravados e entidades, decisão do dono e fila são as de antes.
function divergenciasDoReadback(lido, gravado) {
  const divergencias = []
  if (!isDeepStrictEqual(lido.sanitation, gravado.saneamento)) divergencias.push('destinos')
  for (const campo of ['entities', 'queue', 'queueArchive']) {
    if (!isDeepStrictEqual(lido[campo], gravado.antes[campo])) divergencias.push(campo)
  }
  return divergencias
}

// Restaura a foto (ou tira o registro, se antes não existia). Só roda com a trava já tomada por quem chama. O que
// estava gravado na hora fica guardado ao lado (V19). Devolve o hash lido depois e se ele é o do antes.
async function restaurarSobATrava(casa, bruto) {
  const caminho = caminhoDoRegistroEntidades(casa)
  const atual = await lerBrutoAtual(caminho)
  const depois = atual !== null && atual !== bruto ? await guardarAoLado(caminho, 'depois-saneamento', atual) : null
  if (bruto === null) {
    if (atual !== null) await unlink(caminho)
  } else if (atual !== bruto) {
    const temporario = `${caminho}.${process.pid}.${randomUUID()}.novo`
    await writeFile(temporario, bruto, 'utf8')
    await rename(temporario, caminho)
  }
  const lido = await lerBrutoAtual(caminho)
  return { depois, sha: lido === null ? null : sha256(lido), igualAoAntes: lido === bruto }
}

/**
 * Grava os destinos do saneamento sob a trava do registro. Antes do efeito, e dentro da mesma trava, a foto do
 * registro de antes vai para o lado com o hash conferido: é dela que a volta restaura (o molde da porta do
 * G4). Sem mudança (a mesma proposta de novo), nada é fotografado nem regravado. Entidades, decisão do dono e
 * fila nunca são tocadas. O readback também sai de dentro da mesma trava: divergência aqui é falha real de
 * escrita (nenhum escritor que respeita a trava gravou entre a foto, a escrita e a leitura), então a volta
 * automática restaura a foto ainda sob a trava, sem apagar trabalho de ninguém (o lido fica guardado ao lado).
 * Sem divergência, a foto sai com `depois`, o hash do registro lido de volta sob a trava: é a conferência (CAS)
 * da volta explícita. `aposEscreverNaTrava` só existe para o ensaio de falha de escrita.
 */
export async function gravarDestinosDoSaneamento(casa, itens = [], { at, proposalFingerprint, aposEscreverNaTrava = null } = {}) {
  if (!HASH.test(proposalFingerprint ?? '')) throw new Error('Destinos do saneamento sem a impressão da proposta recontada.')
  const instante = agora(at)
  const caminho = caminhoDoRegistroEntidades(casa)
  let brutoAntes = null
  return alterar(casa, async (registro, { bruto }) => {
    const antes = structuredClone(registro)
    const mescla = mesclarDestinosDoSaneamento(registro.sanitation, itens, { instante, proposalFingerprint })
    if (!mescla.mudou) return { ...mescla, antes, foto: null }
    let foto = { ausente: true, sha: null, copia: null }
    if (bruto !== null) {
      const copia = await guardarAoLado(caminho, 'antes-saneamento', bruto)
      const hash = sha256(bruto)
      if (sha256(await readFile(copia, 'utf8')) !== hash) throw new Error('A foto do registro antes do saneamento não confere: nada foi gravado.')
      foto = { ausente: false, sha: hash, copia }
    }
    brutoAntes = bruto
    registro.sanitation = mescla.saneamento
    return { ...mescla, antes, foto }
  }, {
    depoisDeGravar: async (resultado) => {
      if (typeof aposEscreverNaTrava === 'function') await aposEscreverNaTrava()
      let lido = null
      let divergencias
      try {
        lido = await lerBrutoAtual(caminho)
        divergencias = divergenciasDoReadback(emMemoriaV2(validar(JSON.parse(lido), caminho)), resultado)
      } catch {
        divergencias = ['registro-ilegivel']
      }
      if (divergencias.length === 0) return { ...resultado, foto: { ...resultado.foto, depois: sha256(lido) } }
      return { ...resultado, divergencias, volta: await restaurarSobATrava(casa, brutoAntes) }
    }
  })
}

/**
 * Volta explícita do saneamento: restaura o registro da foto (ou o tira, se antes não existia), sob a trava, só
 * se o registro atual, lido sob a mesma trava, ainda for exatamente o que a aplicação gravou (`depois`, o hash
 * do readback). Se mudou (veto, decisão, fila ou outro destino gravado depois), nada é tocado: devolve
 * `alvoMudou` e a decisão ativa fica como está. Foto que não confere com o hash recusa antes de mexer.
 */
export async function restaurarRegistroEntidades(casa, { bruto, sha, depois } = {}) {
  if (bruto !== null && sha256(bruto) !== sha) throw new Error('A foto da volta não confere com o hash guardado: nada foi restaurado.')
  if (!HASH.test(depois ?? '')) throw new Error('A volta não traz o hash do registro gravado pela aplicação: nada foi restaurado.')
  const caminho = caminhoDoRegistroEntidades(casa)
  const soltar = await adquirirTrava(casa)
  try {
    const atual = await lerBrutoAtual(caminho)
    const shaAtual = atual === null ? null : sha256(atual)
    if (shaAtual !== depois) return { alvoMudou: true, depois: null, sha: shaAtual, igualAoAntes: false }
    return { alvoMudou: false, ...(await restaurarSobATrava(casa, bruto)) }
  } finally {
    await soltar()
  }
}
