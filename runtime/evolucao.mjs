import { createHash } from 'node:crypto'
import { readFileSync, renameSync } from 'node:fs'
import { access, mkdir, open, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'

import { deriveOperationalArtifacts } from '../dist/core/release/release-state.js'
import {
  fingerprintSemanticoMelhoria,
  lerCicloOperacional,
  marcarMelhoriaOperacional
} from './ciclo-operacional.mjs'
import { verificarIntegridadeRelease } from './integridade-release.mjs'
import { pareceConterSegredo } from './memoria.mjs'
import { registrarDegradacao } from './casa/banco.mjs'
import { resolverImplementacaoOperacionalAuditoria } from './auditoria-autocorrecao.mjs'
import { validarSuite } from './eval-personalidade.mjs'
import {
  commitarEntradaIsolada,
  desfazerEfeitoIsolado,
  desfazerRefIsolada,
  desligarMaterializacaoIsolada,
  diferencasDoCheckout,
  executarGit,
  fotografarCheckout,
  lerBlobDoCommit,
  lerChaveIsolamento
} from './ramo-isolado.mjs'
import { registrarRecibo } from './recibos-evolucao.mjs'
import {
  ESTADOS_DECISAO_DONO,
  chaveDaCandidata,
  decisaoDoDonoDaCandidata,
  idDaEntidade,
  registrarArtefatoDaEntidade,
  recusaPorRecuperacaoPendente,
  registrarEfeitoVetadoDaEntidade,
  registrarEntidadeDaCandidata
} from './registro-entidades.mjs'

/**
 * EN5.10 (V8): portão único da decisão do dono para todo caminho que materializa artefato de melhoria
 * (configurado, CLI, isolado e a manutenção com baseline). Lê o registro de entidades e o ledger (o veto
 * que chegou só pelo pacote também segura). Devolve null quando nada segura; senão a recusa, que quem
 * chama devolve antes do primeiro efeito. Sem conseguir ler a decisão, recusa (falha fechada). Cada
 * caminho consulta de novo sob a trava, imediatamente antes de gravar, para o veto concorrente.
 * EN5.10c: e consulta uma terceira vez depois do efeito (rechecagem compensatória); com veto, desfaz só
 * o efeito próprio e anota vetado-durante-o-efeito na entidade. Ordem das travas: a do repositório é
 * sempre a de fora; ciclo, ledger e registro são folhas (tomadas uma de cada vez, nunca uma dentro da
 * outra, e nunca antes da do repositório). Quem veta toma só ledger e depois registro, em sequência, e
 * nunca a do repositório: o veto não espera o efeito e não há ciclo de espera.
 */
export async function portaoDecisaoDoDono(casa, candidate) {
  const candidateId = candidate?.id ?? null
  let decisao
  try {
    decisao = await decisaoDoDonoDaCandidata(casa, candidate)
  } catch {
    return { result: 'owner-decision-unverified', candidateId }
  }
  if (!decisao) return null
  return { result: 'owner-decision', candidateId, entityId: decisao.entityId, decision: decisao }
}

// Materializações que viram conhecimento ativo local (regra, procedimento, caso de eval) entram
// no ledger recibo-com-veto. Personalidade fica de fora aqui: ela tem o próprio fluxo revisado.
const RECIBO_POR_DESTINO_OPERACIONAL = Object.freeze({
  'operational-rule': 'operational-rule',
  procedure: 'procedure',
  eval: 'eval'
})

const CONFIG_SCHEMA_VERSION = 1

const DESTINATIONS = {
  'operational-rule': ['contratos', 'operacao', 'regras-aprendidas.json', 'rules'],
  personality: ['contratos', 'eval', 'casos-aprendidos.json', 'cases'],
  procedure: ['contratos', 'operacao', 'procedimentos-aprendidos.json', 'procedures'],
  eval: ['contratos', 'eval', 'casos-aprendidos.json', 'cases']
}

const SOURCE_CHANGE_DESTINATIONS = {
  routing: 'runtime/roteamento',
  hook: 'runtime/hook-contexto.mjs',
  'runtime-fix': 'runtime',
  capability: 'skills e contratos/capacidades/catalogo.json'
}
const PAYLOAD_ROOTS = new Set(['adaptadores', 'contratos', 'dist', 'hooks', 'runtime', 'scripts', 'skills', 'src'])

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function agora(value) {
  return value ? new Date(value).toISOString() : new Date().toISOString()
}

function caminhoPortatil(value) {
  const path = String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!path || isAbsolute(path) || path.split('/').includes('..') || !PAYLOAD_ROOTS.has(path.split('/')[0])) {
    throw new Error('O artefato precisa usar caminho portatil dentro das fontes ou do payload do Omni.')
  }
  return path
}

async function resolverArtefato(root, portablePath) {
  const canonicalRoot = await realpath(root)
  const target = await realpath(join(root, ...portablePath.split('/')))
  if (target !== canonicalRoot && !target.startsWith(`${canonicalRoot}${sep}`)) {
    throw new Error('O artefato instalado escapa da raiz integra do plugin.')
  }
  return target
}

// EN5.4 r5c: no Windows um lock recem-liberado ainda segurado por outro handle (antivirus, exclusao
// pendente) devolve EPERM ou EACCES ao abrir com wx. E contencao, como EEXIST (falhas.mjs, r4).
const CONTENCAO_DA_TRAVA = new Set(['EEXIST', 'EPERM', 'EACCES'])

async function adquirirTravaRepositorio(root) {
  const path = join(root, '.git', 'omni-evolution.lock')
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const handle = await open(path, 'wx')
      return async () => {
        await handle.close()
        await unlink(path).catch(() => undefined)
      }
    } catch (error) {
      if (!CONTENCAO_DA_TRAVA.has(error?.code)) throw error
      const info = await stat(path).catch(() => null)
      if (info && Date.now() - info.mtimeMs > 120_000) await unlink(path).catch(() => undefined)
      await new Promise((resolveWait) => setTimeout(resolveWait, 25))
    }
  }
  throw new Error('Outra materializacao do Omni esta alterando o repositorio canonico.')
}

/**
 * EN5.10c: desfaz só o efeito próprio no arquivo do checkout, e só quando ninguém mexeu depois: o conteúdo
 * atual precisa ser idêntico ao que este efeito escreveu, conferido na leitura e de novo imediatamente antes do
 * rename, com o temporário já pronto. Em qualquer divergência (outro mexeu, o dono à mão inclusive, na entrada
 * do Omni ou em outra; arquivo ausente ou ilegível), nada é tocado nem regravado: a recuperação fica pendente
 * (recovery-pending) e quem chama a registra. Falha de gravação também não toca o arquivo e fica pendente.
 * Janela residual: entre a segunda leitura e o rename (síncronos, sem nenhum await no meio), uma escrita alheia
 * ainda pode ser coberta; o sistema de arquivos não oferece troca condicional pelo conteúdo.
 */
async function desfazerArquivoProprio({ path, id, original, escrito, aoDesfazer }) {
  let atual
  try {
    atual = await readFile(path, 'utf8')
  } catch {
    return 'recovery-pending'
  }
  if (atual !== escrito) return 'recovery-pending'
  const temporary = `${path}.${process.pid}.${id}.desfaz.novo`
  try {
    await writeFile(temporary, original, 'utf8')
    if (aoDesfazer) await aoDesfazer({ path })
    // Reconferência imediatamente antes do rename: a edição que chegou depois da primeira leitura sobrevive.
    let antesDoRename = null
    try {
      antesDoRename = readFileSync(path, 'utf8')
    } catch {
      return 'recovery-pending'
    }
    if (antesDoRename !== escrito) return 'recovery-pending'
    renameSync(temporary, path)
    return 'undone'
  } catch {
    return 'recovery-pending'
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

async function validarRepositorio(repoRoot) {
  if (!isAbsolute(repoRoot ?? '')) throw new Error('O repositorio canonico precisa usar caminho absoluto.')
  const root = resolve(repoRoot)
  await access(join(root, '.git'))
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (pkg.name !== 'omni-agent') throw new Error('O destino nao e o repositorio canonico do Omni.')
  return root
}

function caminhoDaConfiguracao(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  return join(casa, 'config', 'source-repository.json')
}

export async function configurarRepositorioCanonico(casa, repoRoot) {
  const root = await validarRepositorio(repoRoot)
  const path = caminhoDaConfiguracao(casa)
  const temporary = `${path}.${process.pid}.novo`
  const document = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    sourceRepository: root,
    configuredAt: new Date().toISOString()
  }
  await mkdir(join(casa, 'config'), { recursive: true })
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
  return { result: 'configured', sourceRepository: root }
}

export async function lerRepositorioCanonico(casa) {
  const path = caminhoDaConfiguracao(casa)
  try {
    const document = JSON.parse(await readFile(path, 'utf8'))
    if (document?.schemaVersion !== CONFIG_SCHEMA_VERSION) {
      throw new Error('Configuracao do repositorio canonico fora da versao 1.')
    }
    const sourceRepository = await validarRepositorio(document.sourceRepository)
    return { status: 'configured', sourceRepository }
  } catch (error) {
    if (error?.code === 'ENOENT') return { status: 'unconfigured', sourceRepository: null }
    throw error
  }
}

function sourceRefs(candidate) {
  return Array.isArray(candidate?.sourceRefs) ? candidate.sourceRefs : []
}

function coverageFromSources(candidate, canonicalCaseIds) {
  const caseIds = [...new Set(
    sourceRefs(candidate).map((item) => item.canonicalCaseId).filter(Boolean)
  )]
  if (caseIds.length === 1 && canonicalCaseIds.has(caseIds[0])) {
    return {
      readiness: 'covered-by-canonical-case',
      scenario: { caseId: caseIds[0] }
    }
  }
  return { readiness: 'pending-scenario', scenario: null }
}

function mergeSourceRefs(...collections) {
  const merged = new Map()
  for (const item of collections.flat()) {
    if (!item || item.kind !== 'personality-feedback' || typeof item.turnFingerprint !== 'string') continue
    merged.set(`${item.kind}:${item.turnFingerprint}`, item)
  }
  return [...merged.values()]
}

async function canonicalPersonalityCaseIds(root) {
  try {
    const document = validarSuite(JSON.parse(
      await readFile(join(root, 'contratos', 'eval', 'personalidade.json'), 'utf8')
    ))
    return new Set(document.cases.map((item) => item?.id).filter((id) => typeof id === 'string'))
  } catch (error) {
    if (error?.code === 'ENOENT') return new Set()
    throw error
  }
}

function artefato(candidate, canonicalCaseIds = new Set()) {
  const precisaDeCenario = candidate.destination === 'personality' || candidate.destination === 'eval'
  const references = sourceRefs(candidate)
  return {
    id: candidate.id,
    category: candidate.category,
    destination: candidate.destination,
    text: candidate.statement,
    evidence: {
      occurrences: candidate.occurrences,
      fingerprint: candidate.fingerprint,
      ...(references.length > 0 ? { sourceRefs: references } : {})
    },
    status: precisaDeCenario ? 'candidate' : 'active',
    ...(precisaDeCenario ? coverageFromSources(candidate, canonicalCaseIds) : {}),
    learnedAt: candidate.updatedAt
  }
}

function textoNormalizado(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function alvoNormalizado(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function mesmoArtefato(item, candidate) {
  return item?.destination === candidate.destination && (
    item?.evidence?.fingerprint === candidate.fingerprint ||
    textoNormalizado(item?.text) === textoNormalizado(candidate.statement)
  )
}

function referenciaDaEntrada(path, collection, item, candidate) {
  return {
    kind: 'portable-entry',
    path,
    collection,
    entryId: item.id,
    semanticFingerprint: fingerprintSemanticoMelhoria(candidate),
    contentFingerprint: null
  }
}

// Mudança de fonte (rota, hook, runtime, capacidade) não vira arquivo aqui: a candidata só passa a
// exigir implementação auditada. Vale para o caminho do CLI e para a materialização isolada.
async function marcarImplementacaoNecessaria(casa, id, candidate, sourceTarget) {
  const marked = await marcarMelhoriaOperacional(casa, id, {
    status: 'implementation-required',
    artifact: sourceTarget
  })
  return {
    result: 'implementation-required',
    candidateId: id,
    destination: candidate.destination,
    route: {
      kind: 'source-change',
      targetHint: sourceTarget,
      requiredGates: ['patch', 'regression-test', 'full-suite', 'release-fingerprint', 'installed-readback']
    },
    candidate: marked.candidate
  }
}

export async function materializarMelhoriaOperacional(casa, id, repoRoot, { aoEfetuar, aoDesfazer } = {}) {
  const root = await validarRepositorio(repoRoot)
  const cycle = await lerCicloOperacional(casa)
  const candidate = cycle.improvementCandidates.find((item) => item.id === id)
  if (!candidate) throw new Error(`Melhoria operacional inexistente: ${id}`)
  if (candidate.status !== 'ready') return { result: 'not-ready', candidate }
  if (pareceConterSegredo(candidate.statement)) throw new Error('Melhoria contem material sensivel.')
  // Antes do primeiro efeito (marcar implementação, travar, gravar): decisão do dono segura a candidata.
  const bloqueio = await portaoDecisaoDoDono(casa, candidate)
  if (bloqueio) return bloqueio
  const sourceTarget = SOURCE_CHANGE_DESTINATIONS[candidate.destination]
  if (sourceTarget) return marcarImplementacaoNecessaria(casa, id, candidate, sourceTarget)
  const destination = DESTINATIONS[candidate.destination]
  if (!destination) return { result: 'local-only', candidate }
  const release = await adquirirTravaRepositorio(root)
  try {
    const [directory, area, file, collection] = destination
    const portablePath = [directory, area, file].join('/')
    const path = join(root, directory, area, file)
    const original = await readFile(path, 'utf8')
    const document = JSON.parse(original)
    if (!Array.isArray(document[collection])) throw new Error(`Artefato de destino invalido: ${path}`)
    const canonicalCaseIds = candidate.destination === 'personality' || candidate.destination === 'eval'
      ? await canonicalPersonalityCaseIds(root)
      : new Set()
    const existing = document[collection].find((item) =>
      item.id === candidate.id || mesmoArtefato(item, candidate)
    )
    // Rechecagem sob a trava, imediatamente antes de gravar: o veto pode ter chegado durante a espera.
    const vetoTardio = await portaoDecisaoDoDono(casa, candidate)
    if (vetoTardio) return vetoTardio
    // G5 (revisão do EN5.10c): a deduplicação cairia na entrada de um efeito vetado que ficou no arquivo
    // (recuperação pendente); marcar esta candidata em cima dela promoveria a entrada vetada. Recusa antes de gravar.
    if (existing && existing.id !== candidate.id) {
      const recuperacao = await recusaPorRecuperacaoPendente(casa, { root, paths: [portablePath] })
      const naEntrada = recuperacao?.recovery.pending.filter((item) => item.entryId === existing.id) ?? []
      if (recuperacao && (!recuperacao.recovery.verified || naEntrada.length)) {
        return { ...recuperacao, candidateId: id, recovery: { ...recuperacao.recovery, pending: naEntrada } }
      }
    }
    let materialized = existing
    // EN5.10c: o que este efeito escreveu, para desfazer só o próprio se o dono vetar com ele em voo.
    let efeito = null
    if (!existing) {
      materialized = artefato(candidate, canonicalCaseIds)
      document[collection].push(materialized)
      const escrito = `${JSON.stringify(document, null, 2)}\n`
      const temporary = `${path}.${process.pid}.${id}.novo`
      efeito = { escrito, entryId: materialized.id }
      await writeFile(temporary, escrito, 'utf8')
      await rename(temporary, path)
    } else if (existing.id !== candidate.id) {
      const references = mergeSourceRefs(existing.evidence?.sourceRefs ?? [], candidate.sourceRefs ?? [])
      existing.evidence = {
        ...existing.evidence,
        occurrences: Math.max(existing.evidence?.occurrences ?? 0, candidate.occurrences),
        fingerprint: existing.evidence?.fingerprint ?? candidate.fingerprint,
        ...(references.length > 0 ? { sourceRefs: references } : {}),
        mergedCandidateIds: [...new Set([
          ...(existing.evidence?.mergedCandidateIds ?? []),
          candidate.id
        ])]
      }
      if (
        references.length > 0 &&
        existing.status === 'candidate' &&
        existing.readiness !== 'executable'
      ) {
        const coverage = coverageFromSources({ sourceRefs: references }, canonicalCaseIds)
        existing.readiness = coverage.readiness
        existing.scenario = coverage.scenario
      }
      const escrito = `${JSON.stringify(document, null, 2)}\n`
      const temporary = `${path}.${process.pid}.${id}.novo`
      efeito = { escrito, entryId: existing.id }
      await writeFile(temporary, escrito, 'utf8')
      await rename(temporary, path)
    }
    if (aoEfetuar) await aoEfetuar({ kind: 'working-tree-file', path })
    // EN5.10c: rechecagem compensatória depois do efeito. O veto que chegou depois da rechecagem acima e
    // durante a gravação (registro ou só ledger) impede a promoção: o Omni desfaz o próprio arquivo, só se
    // ninguém mexeu depois, e anota. Com mudança alheia, nada é regravado: a recuperação fica pendente, com o
    // caminho e a entrada no registro da entidade e nas degradações da casa (porta que já existe).
    const vetoNoEfeito = await portaoDecisaoDoDono(casa, candidate)
    if (vetoNoEfeito) {
      const undo = efeito
        ? await desfazerArquivoProprio({ path, id, original, escrito: efeito.escrito, aoDesfazer })
        : 'no-own-effect'
      const pendente = undo === 'recovery-pending' ? { path: portablePath, entryId: efeito.entryId } : null
      if (pendente) {
        registrarDegradacao(casa, 'evolucao.desfazer-pendente', Object.assign(new Error(
          `Desfazer pendente em ${pendente.path}, entrada ${pendente.entryId}: o arquivo mudou depois do efeito vetado e não foi regravado.`
        ), { code: 'RECOVERY_PENDING' }))
      }
      const nota = await registrarEfeitoVetadoDaEntidade(casa, candidate, {
        kind: 'working-tree-file', path: portablePath, undo, ...(pendente ? { entryId: pendente.entryId, root } : {})
      }).then(() => true, () => false)
      return { ...vetoNoEfeito, effect: 'vetoed-during-effect', undo, recorded: nota, ...(pendente ? { recovery: pendente } : {}) }
    }
    const reference = referenciaDaEntrada(portablePath, collection, materialized, candidate)
    const marked = await marcarMelhoriaOperacional(casa, id, {
      status: 'materialized-pending-release',
      artifactRef: reference
    })
    const reciboKind = RECIBO_POR_DESTINO_OPERACIONAL[candidate.destination]
    if (reciboKind) {
      try {
        // contract-revert não roda git aqui: a reversão concreta do contrato fica no portão humano.
        await registrarRecibo(casa, {
          kind: reciboKind,
          summary: `Incorporei localmente ${candidate.destination}: "${String(candidate.statement ?? '').slice(0, 180)}"`,
          reason: `Melhoria operacional ${id} materializada em ${portablePath} após evidência repetida.`,
          subjectId: id,
          entityId: idDaEntidade(chaveDaCandidata(candidate)),
          revert: { strategy: 'contract-revert', ref: `${portablePath}#${id}` }
        })
      } catch {
        // Retrovisor opcional: um recibo que não grava não pode desfazer a materialização.
      }
    }
    return {
      result: 'materialized-pending-release',
      candidateId: id,
      destination: candidate.destination,
      artifact: portablePath,
      artifactRef: reference,
      deduplicated: Boolean(existing && existing.id !== candidate.id),
      candidate: marked.candidate,
      next: ['npm.cmd run check', 'npm.cmd test', 'review', 'version', 'commit', 'publish', 'installed-readback']
    }
  } finally {
    await release()
  }
}

export async function materializarMelhoriaConfigurada(casa, id, opcoes = {}) {
  const configuration = await lerRepositorioCanonico(casa)
  if (configuration.status !== 'configured') return { result: 'unconfigured', candidateId: id }
  return materializarMelhoriaOperacional(casa, id, configuration.sourceRepository, opcoes)
}

function casosCanonicosDoCommit(root, commitSha, git) {
  const blob = lerBlobDoCommit(root, commitSha, 'contratos/eval/personalidade.json', git)
  if (!blob) return new Set()
  const document = validarSuite(JSON.parse(blob.toString('utf8')))
  return new Set(document.cases.map((item) => item?.id).filter((caseId) => typeof caseId === 'string'))
}

/**
 * EN3.5 (AC21, P1-7): a manutenção materializa a evolução num ramo isolado com commit local, nunca no
 * checkout de trabalho do dono e nunca com push. O baseline limpo (mesmo portão de hoje, sem exceção)
 * é a base do commit. V1: "materializado" só com commit verificado e impressão do conteúdo, gravados
 * no registro de entidades (EN3.3). Se a fotografia do checkout mudar durante a operação, a ref é
 * desfeita, a materialização isolada é desligada e quem chama deixa o job em preparado.
 */
export async function materializarMelhoriaIsolada(casa, id, { baseline, at, git = executarGit, aoEfetuar } = {}) {
  const configuration = await lerRepositorioCanonico(casa)
  if (configuration.status !== 'configured') return { result: 'unconfigured', candidateId: id }
  const root = configuration.sourceRepository
  const chave = await lerChaveIsolamento(casa)
  if (chave.state !== 'enabled') {
    return { result: 'isolated-materialization-disabled', candidateId: id, reason: chave.reason }
  }
  const cycle = await lerCicloOperacional(casa)
  const candidate = cycle.improvementCandidates.find((item) => item.id === id)
  if (!candidate) throw new Error(`Melhoria operacional inexistente: ${id}`)
  if (candidate.status !== 'ready') return { result: 'not-ready', candidate }
  if (pareceConterSegredo(candidate.statement)) throw new Error('Melhoria contem material sensivel.')
  // Antes do primeiro efeito (registro da entidade, trava, objeto, ref): o mesmo portão do dono.
  const bloqueio = await portaoDecisaoDoDono(casa, candidate)
  if (bloqueio) return bloqueio
  const sourceTarget = SOURCE_CHANGE_DESTINATIONS[candidate.destination]
  if (sourceTarget) return marcarImplementacaoNecessaria(casa, id, candidate, sourceTarget)
  const destination = DESTINATIONS[candidate.destination]
  if (!destination) return { result: 'local-only', candidate }
  if (!/^[a-f0-9]{40,64}$/.test(baseline?.commitSha ?? '')) {
    throw new Error('Materializacao isolada exige o baseline limpo capturado antes.')
  }
  // V2: colisão de chave deixa a entidade ambígua e pendente; nada é fundido por texto.
  const entidade = await registrarEntidadeDaCandidata(casa, candidate, { at })
  // EN5.10 (V8): entidade vetada ou rejeitada pelo dono não materializa de novo.
  if (ESTADOS_DECISAO_DONO.includes(entidade.status)) {
    return { result: 'owner-decision', candidateId: id, entityId: entidade.id, decision: entidade.status }
  }
  if (entidade.status === 'ambiguous-pending') {
    return { result: 'ambiguous-entity', candidateId: id, entityId: entidade.id }
  }
  const [directory, area, file, collection] = destination
  const portablePath = [directory, area, file].join('/')
  const release = await adquirirTravaRepositorio(root)
  let commit
  let registrado = null
  try {
    const antes = fotografarCheckout(root, git)
    const verificarVazamento = async () => {
      const vazou = diferencasDoCheckout(antes, fotografarCheckout(root, git))
      if (vazou.length === 0) return null
      if (commit?.result === 'committed') desfazerRefIsolada(root, commit, git)
      await desligarMaterializacaoIsolada(casa, { motivo: 'isolated-tree-leaked', diferencas: vazou, at })
      return { result: 'isolated-tree-leaked', candidateId: id, changed: vazou, checkout: 'changed' }
    }
    try {
      const canonicalCaseIds = candidate.destination === 'personality' || candidate.destination === 'eval'
        ? casosCanonicosDoCommit(root, baseline.commitSha, git)
        : new Set()
      // Rechecagem sob a trava, imediatamente antes do objeto e da ref: o veto pode ter chegado agora.
      const vetoTardio = await portaoDecisaoDoDono(casa, candidate)
      if (vetoTardio) return vetoTardio
      commit = await commitarEntradaIsolada({
        root,
        baseCommitSha: baseline.commitSha,
        caminho: portablePath,
        colecao: collection,
        entrada: artefato(candidate, canonicalCaseIds),
        mesmaEntradaPorTexto: (item) => item?.id !== candidate.id && mesmoArtefato(item, candidate),
        mensagem: `evolucao(omni): ${candidate.destination} ${id} [isolada, sem push]`,
        git
      })
      if (aoEfetuar && commit.result !== 'ambiguous-entry') await aoEfetuar({ kind: 'isolated-branch', commit })
    } catch (error) {
      // Falha no meio do encanamento também passa pela fotografia: vazamento nunca fica escondido.
      const vazamento = await verificarVazamento()
      if (vazamento) return vazamento
      throw error
    }
    const vazamento = await verificarVazamento()
    if (vazamento) return vazamento
    if (commit.result !== 'ambiguous-entry') {
      // EN5.10c: rechecagem compensatória depois do efeito, ainda sob a trava do repositório (ninguém do
      // Omni constrói em cima do commit) e atômica com o registro do artefato: o registro relê a decisão
      // do dono (registro e ledger) sob a trava dele. Com veto, nada é registrado e o Omni desfaz só o
      // próprio: só a ref, por CAS. Objeto e reflog não são tocados (o commit fica órfão para o GC do Git).
      try {
        registrado = await registrarArtefatoDaEntidade(casa, candidate, {
          path: commit.path,
          branch: commit.branch,
          commitSha: commit.commitSha,
          baseCommitSha: commit.parentSha,
          blobSha: commit.blobSha,
          contentFingerprint: commit.contentFingerprint,
          entryFingerprint: commit.entryFingerprint
        }, { at })
      } catch (error) {
        // Sem conseguir ler a decisão (ou registrar), o efeito não fica sem dono: desfaz e propaga.
        await desfazerEfeitoIsolado(root, commit, git).catch(() => undefined)
        throw error
      }
      if (registrado.result === 'owner-decision') {
        const desfeito = await desfazerEfeitoIsolado(root, commit, git)
        const nota = await registrarEfeitoVetadoDaEntidade(casa, candidate, {
          kind: 'isolated-branch', path: portablePath, undo: desfeito.state, at
        }).then(() => true, () => false)
        return {
          result: 'owner-decision',
          candidateId: id,
          entityId: entidade.id,
          decision: registrado.decision,
          effect: 'vetoed-during-effect',
          undo: desfeito.state,
          undone: desfeito,
          recorded: nota
        }
      }
    }
  } finally {
    await release()
  }
  if (commit.result === 'ambiguous-entry') {
    return { result: 'ambiguous-entity', candidateId: id, entityId: entidade.id, reason: 'text-equal-entry-with-other-id' }
  }
  if (registrado.result !== 'recorded') {
    return { result: registrado.result === 'owner-decision' ? 'owner-decision' : 'ambiguous-entity', candidateId: id, entityId: entidade.id }
  }
  const reference = referenciaDaEntrada(portablePath, collection, { id: candidate.id }, candidate)
  const marked = await marcarMelhoriaOperacional(casa, id, {
    status: 'materialized-pending-release',
    artifactRef: reference
  })
  const reciboKind = RECIBO_POR_DESTINO_OPERACIONAL[candidate.destination]
  if (reciboKind) {
    try {
      await registrarRecibo(casa, {
        kind: reciboKind,
        summary: `Incorporei no ramo isolado ${candidate.destination}: "${String(candidate.statement ?? '').slice(0, 180)}"`,
        reason: `Melhoria operacional ${id} materializada em ${portablePath} no ramo omni/evolucao (commit ${commit.commitSha.slice(0, 12)}), sem tocar o checkout e sem push.`,
        subjectId: id,
        entityId: entidade.id,
        revert: { strategy: 'contract-revert', ref: `${portablePath}#${id}` }
      })
    } catch {
      // Retrovisor opcional: um recibo que não grava não pode desfazer a materialização.
    }
  }
  return {
    result: 'materialized-pending-release',
    candidateId: id,
    destination: candidate.destination,
    artifact: portablePath,
    artifactRef: reference,
    isolated: {
      branch: commit.branch,
      commitSha: commit.commitSha,
      contentFingerprint: commit.contentFingerprint,
      reused: commit.result === 'reused'
    },
    checkout: 'untouched',
    candidate: marked.candidate,
    next: ['owner-review', 'owner-merge', 'release', 'installed-readback']
  }
}

export async function registrarImplementacaoOperacional(casa, id, repoRoot, artifactPath, {
  now,
  mutationActionId,
  mutationEvidenceId,
  verificationActionId,
  verificationEvidenceId
} = {}) {
  const root = await validarRepositorio(repoRoot)
  const portablePath = caminhoPortatil(artifactPath)
  const cycle = await lerCicloOperacional(casa)
  const candidate = cycle.improvementCandidates.find((item) => item.id === id)
  if (!candidate) throw new Error(`Melhoria operacional inexistente: ${id}`)
  if (candidate.status !== 'implementation-required') return { result: 'not-ready', candidate }
  const target = await resolverArtefato(root, portablePath)
  const requiredAt = [...candidate.transitionHistory]
    .reverse()
    .find((item) => item.to === 'implementation-required')?.recordedAt
  const audit = await resolverImplementacaoOperacionalAuditoria(casa, {
    mutationActionId,
    mutationEvidenceId,
    verificationActionId,
    verificationEvidenceId,
    targetFingerprints: [...new Set([
      hash(alvoNormalizado(portablePath)),
      hash(alvoNormalizado(join(root, ...portablePath.split('/')))),
      hash(alvoNormalizado(target))
    ])],
    notBefore: requiredAt
  })
  if (audit.result !== 'verified') {
    throw new Error('A implementacao exige mutacao auditada no proprio artefato e readback posterior, ambos depois de implementation-required.')
  }
  const raw = await readFile(target)
  const reference = {
    kind: 'source-file',
    path: portablePath,
    collection: null,
    entryId: null,
    semanticFingerprint: fingerprintSemanticoMelhoria(candidate),
    contentFingerprint: hash(raw),
    implementationReceipt: audit.receipt
  }
  const marked = await marcarMelhoriaOperacional(casa, id, {
    status: 'materialized-pending-release',
    artifactRef: reference
  }, { at: now })
  return { result: marked.result, candidate: marked.candidate, artifactRef: reference }
}

async function localizarEntradaInstalada(pluginRoot, candidate) {
  const reference = candidate.artifactRef
  const sourcePath = caminhoPortatil(reference.path)
  const installedPath = reference.kind === 'source-file' && sourcePath.startsWith('src/')
    ? deriveOperationalArtifacts(sourcePath).find((path) => path !== sourcePath)
    : sourcePath
  if (!installedPath) return null
  const target = await resolverArtefato(pluginRoot, caminhoPortatil(installedPath))
  if (reference.kind === 'source-file') {
    if (!reference.implementationReceipt) return null
    const raw = await readFile(target)
    if (installedPath === sourcePath && hash(raw) !== reference.contentFingerprint) return null
    return { fingerprint: hash(raw), entry: null }
  }
  const document = JSON.parse(await readFile(target, 'utf8'))
  if (!Array.isArray(document[reference.collection])) return null
  const matches = document[reference.collection].filter((item) =>
    item?.id === reference.entryId ||
    item?.id === candidate.id ||
    item?.evidence?.mergedCandidateIds?.includes(candidate.id) ||
    mesmoArtefato(item, candidate)
  )
  const entry = matches.find((item) =>
    fingerprintSemanticoMelhoria({ destination: item.destination, statement: item.text }) ===
      reference.semanticFingerprint
  )
  return entry ? {
    fingerprint: hash(JSON.stringify(entry)),
    entry,
    semanticFingerprint: fingerprintSemanticoMelhoria({
      destination: entry.destination,
      statement: entry.text
    })
  } : null
}

async function localizarSupersessaoInstalada(
  pluginRoot,
  candidate,
  cycle,
  installedByCandidate,
  installedCandidateIds,
  { version, payloadFingerprint, verifiedAt }
) {
  const reference = candidate.artifactRef
  if (reference?.kind !== 'portable-entry') return null
  const target = await resolverArtefato(pluginRoot, caminhoPortatil(reference.path))
  const document = JSON.parse(await readFile(target, 'utf8'))
  if (!Array.isArray(document[reference.collection])) return null

  const canonicalEntry = document[reference.collection].find((item) => item?.id === reference.entryId)
  if (!canonicalEntry) return null
  const semanticFingerprint = fingerprintSemanticoMelhoria({
    destination: canonicalEntry.destination,
    statement: canonicalEntry.text
  })
  if (semanticFingerprint === reference.semanticFingerprint) return null

  const mergedCandidateIds = canonicalEntry.evidence?.mergedCandidateIds
  if (!Array.isArray(mergedCandidateIds) || mergedCandidateIds.length === 0) return null
  const canonicalFingerprint = hash(JSON.stringify(canonicalEntry))
  const replacements = cycle.improvementCandidates.filter((replacement) => {
    const installed = installedByCandidate.get(replacement.id)
    return replacement.id !== candidate.id &&
      mergedCandidateIds.includes(replacement.id) &&
      installedCandidateIds.has(replacement.id) &&
      replacement.fingerprint === canonicalEntry.evidence?.fingerprint &&
      replacement.artifactRef?.kind === 'portable-entry' &&
      replacement.artifactRef.path === reference.path &&
      replacement.artifactRef.collection === reference.collection &&
      replacement.artifactRef.semanticFingerprint === semanticFingerprint &&
      installed?.fingerprint === canonicalFingerprint &&
      installed?.semanticFingerprint === semanticFingerprint
  })
  if (replacements.length !== 1) return null

  return {
    proof: 'explicit-merged-candidate',
    replacementCandidateId: replacements[0].id,
    canonicalEntryId: canonicalEntry.id,
    path: reference.path,
    collection: reference.collection,
    semanticFingerprint,
    artifactFingerprint: canonicalFingerprint,
    version,
    payloadFingerprint,
    verifiedAt
  }
}

export async function registrarReadbackOperacionalInstalado(casa, {
  pluginRoot,
  version,
  payloadFingerprint,
  now
} = {}) {
  if (!isAbsolute(pluginRoot ?? '')) throw new Error('O plugin instalado precisa usar caminho absoluto.')
  if (typeof version !== 'string' || !version.trim()) throw new Error('A versao instalada e obrigatoria.')
  if (!/^[a-f0-9]{64}$/.test(payloadFingerprint ?? '')) {
    throw new Error('O readback operacional exige fingerprint do payload instalado.')
  }
  const integrity = await verificarIntegridadeRelease(resolve(pluginRoot))
  if (
    integrity.status !== 'verified' ||
    integrity.versionMatchesManifest !== true ||
    integrity.releaseVersion !== version ||
    integrity.fingerprint !== payloadFingerprint ||
    integrity.declaredFingerprint !== payloadFingerprint
  ) {
    throw new Error('O readback operacional exige release instalada integra, identificada e da mesma versao.')
  }
  const cycle = await lerCicloOperacional(casa)
  let verified = 0
  const verifiedAt = agora(now)
  const installedByCandidate = new Map()
  for (const candidate of cycle.improvementCandidates) {
    if (!candidate.artifactRef || !['materialized-pending-release', 'installed-verified', 'loaded-verified'].includes(candidate.status)) {
      continue
    }
    const installed = await localizarEntradaInstalada(pluginRoot, candidate)
    if (!installed) continue
    installedByCandidate.set(candidate.id, installed)
  }
  for (const candidate of cycle.improvementCandidates) {
    if (candidate.status !== 'materialized-pending-release' || !candidate.artifactRef) continue
    const installed = installedByCandidate.get(candidate.id)
    if (!installed) continue
    await marcarMelhoriaOperacional(casa, candidate.id, {
      status: 'installed-verified',
      installedReadback: {
        verified: true,
        version,
        payloadFingerprint,
        artifactFingerprint: installed.fingerprint,
        verifiedAt
      }
    }, { at: now })
    verified += 1
  }
  return { result: 'checked-installed', verified, superseded: 0, version, payloadFingerprint }
}

export async function registrarReadbackOperacionalCarregado(casa, {
  pluginRoot,
  version,
  payloadFingerprint,
  verificationFingerprint,
  now
} = {}) {
  if (!isAbsolute(pluginRoot ?? '')) throw new Error('O runtime carregado precisa usar caminho absoluto.')
  if (typeof version !== 'string' || !version.trim()) throw new Error('A versao carregada e obrigatoria.')
  if (!/^[a-f0-9]{64}$/.test(payloadFingerprint ?? '') || !/^[a-f0-9]{64}$/.test(verificationFingerprint ?? '')) {
    throw new Error('O readback carregado exige fingerprints SHA-256 do payload e da verificacao.')
  }
  const loadedRoot = await realpath(resolve(pluginRoot))
  const integrity = await verificarIntegridadeRelease(loadedRoot)
  if (
    integrity.status !== 'verified' ||
    integrity.versionMatchesManifest !== true ||
    integrity.releaseVersion !== version ||
    integrity.fingerprint !== payloadFingerprint ||
    integrity.declaredFingerprint !== payloadFingerprint
  ) throw new Error('O runtime carregado nao corresponde a release instalada integra.')

  const cycle = await lerCicloOperacional(casa)
  const verifiedAt = agora(now)
  const loadedByCandidate = new Map()
  const loadedCandidateIds = new Set()
  let verified = 0
  let superseded = 0
  for (const candidate of cycle.improvementCandidates) {
    if (!candidate.artifactRef || !['installed-verified', 'loaded-verified'].includes(candidate.status)) continue
    const loaded = await localizarEntradaInstalada(loadedRoot, candidate)
    if (!loaded) continue
    if (
      candidate.installedReadback?.version !== version ||
      candidate.installedReadback?.payloadFingerprint !== payloadFingerprint ||
      candidate.installedReadback?.artifactFingerprint !== loaded.fingerprint
    ) continue
    loadedByCandidate.set(candidate.id, loaded)
    loadedCandidateIds.add(candidate.id)
    if (candidate.status === 'installed-verified') {
      await marcarMelhoriaOperacional(casa, candidate.id, {
        status: 'loaded-verified',
        loadedReadback: {
          verified: true,
          root: loadedRoot,
          version,
          payloadFingerprint,
          artifactFingerprint: loaded.fingerprint,
          verificationFingerprint,
          verifiedAt
        }
      }, { at: now })
      verified += 1
    }
  }

  for (const candidate of cycle.improvementCandidates) {
    if (!['materialized-pending-release', 'installed-verified'].includes(candidate.status) || !candidate.artifactRef) continue
    if (loadedByCandidate.has(candidate.id)) continue
    const supersededBy = await localizarSupersessaoInstalada(
      loadedRoot,
      candidate,
      cycle,
      loadedByCandidate,
      loadedCandidateIds,
      { version, payloadFingerprint, verifiedAt }
    )
    if (!supersededBy) continue
    await marcarMelhoriaOperacional(casa, candidate.id, {
      status: 'superseded',
      supersededBy
    }, { at: now })
    superseded += 1
  }
  return { result: 'checked-loaded', verified, superseded, root: loadedRoot, version, payloadFingerprint }
}
