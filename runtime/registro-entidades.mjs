// Registro canônico de entidades de melhoria (V2, EN3.3; r34 108 V2, RF.1, AC19). Uma melhoria é
// identificada por chave explícita (origem, alvo, impressão do conteúdo), nunca por parecença de
// texto. Candidato, job, proposta, recibo, rodada e padrão de falha apontam para a entidade por
// apelido: os IDs antigos continuam valendo e nenhum registro antigo é renomeado nem regravado.
// Colisão de chave (dois registros do mesmo tipo, com IDs diferentes, na mesma chave) deixa a
// entidade ambígua e pendente, sem fusão. Estado novo em arquivo aditivo (sem migração do omni.db).
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import { fingerprintSemanticoMelhoria } from './ciclo-operacional.mjs'

export const REGISTRO_ENTIDADES_SCHEMA_VERSION = 1
export const CONTRATO_REGISTRO_ENTIDADES = 'omni-improvement-entity-registry-v1'
export const ESTADOS_ENTIDADE = Object.freeze(['resolved', 'ambiguous-pending'])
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
    entities: []
  }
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

function entidadeValida(item) {
  return Boolean(
    item && typeof item.id === 'string' && item.id.startsWith('entity-') &&
    item.key && typeof item.key.origem === 'string' && typeof item.key.alvo === 'string' &&
    HASH.test(item.key.conteudo ?? '') && item.keyFingerprint === impressaoDaChave(item.key) &&
    item.id === idDaEntidade(item.key) && ESTADOS_ENTIDADE.includes(item.status) &&
    Array.isArray(item.aliases) && item.aliases.every((apelido) => TIPOS_APELIDO.includes(apelido?.kind) && typeof apelido.id === 'string') &&
    licaoValida(item.lesson ?? null) && artefatoValido(item.artifact ?? null) &&
    dataValida(item.createdAt) && dataValida(item.updatedAt)
  )
}

function validar(registro, caminho) {
  if (
    registro?.schemaVersion !== REGISTRO_ENTIDADES_SCHEMA_VERSION ||
    registro.contract !== CONTRATO_REGISTRO_ENTIDADES ||
    registro.store?.id !== 'omni-local-improvement-entities' ||
    !Array.isArray(registro.entities) || !registro.entities.every(entidadeValida)
  ) throw new Error(`Registro de entidades fora do contrato v${REGISTRO_ENTIDADES_SCHEMA_VERSION}: ${caminho}`)
  return registro
}

export async function lerRegistroEntidades(casa) {
  const caminho = caminhoDoRegistroEntidades(casa)
  let bruto
  try {
    bruto = await readFile(caminho, 'utf8')
  } catch (erro) {
    if (erro?.code === 'ENOENT') return vazio()
    throw erro
  }
  const registro = JSON.parse(bruto)
  if (Number.isInteger(registro?.schemaVersion) && registro.schemaVersion > REGISTRO_ENTIDADES_SCHEMA_VERSION) {
    throw new Error(`Registro de entidades v${registro.schemaVersion} é mais novo que este plugin.`)
  }
  return validar(registro, caminho)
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

async function alterar(casa, mutar) {
  const soltar = await adquirirTrava(casa)
  try {
    const registro = await lerRegistroEntidades(casa)
    const antes = JSON.stringify(registro)
    const resultado = await mutar(registro)
    // Ler não grava: sem mudança de conteúdo, nada é regravado nem carimbado.
    if (JSON.stringify(registro) === antes) return resultado
    registro.store.updatedAt = agora()
    const caminho = caminhoDoRegistroEntidades(casa)
    validar(registro, caminho)
    const temporario = `${caminho}.${process.pid}.${randomUUID()}.novo`
    await writeFile(temporario, `${JSON.stringify(registro, null, 2)}\n`, 'utf8')
    await rename(temporario, caminho)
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
  if (outras.length > 0 && entidade.status !== 'ambiguous-pending') {
    entidade.status = 'ambiguous-pending'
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

/** Artefato materializado fora do checkout (EN3.5): commit isolado com impressão do conteúdo. */
export async function registrarArtefatoDaEntidade(casa, candidate, artefato, { at } = {}) {
  const instante = agora(at)
  return alterar(casa, (registro) => {
    const entidade = entidadeDoRegistro(registro, candidate, instante)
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
