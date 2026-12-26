// Materialização da evolução fora do checkout do dono (EN3.5; AC21, P1-7). A entrada aprendida vira
// commit local num ramo isolado (refs/heads/omni/evolucao) montado só com encanamento do Git: índice
// temporário fora do repositório, objetos gravados pelo próprio Git e a ref movida por CAS. O índice,
// a árvore de trabalho e o HEAD do checkout nunca são tocados, e nada é publicado (sem push).
// Fotografia antes e depois prova isso a cada materialização; se vazar, quem chama desliga a
// materialização isolada (chave em runs/evolution-isolation.json) até o dono corrigir.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export const RAMO_EVOLUCAO = 'refs/heads/omni/evolucao'
const SHA = /^[a-f0-9]{40,64}$/
const HASH = /^[a-f0-9]{64}$/
// Identidade fixa e neutra: o commit isolado é da rotina, nunca do dono, e não depende da config.
const IDENTIDADE = Object.freeze({
  GIT_AUTHOR_NAME: 'Omni evolucao isolada',
  GIT_AUTHOR_EMAIL: 'omni-evolucao@localhost.invalid',
  GIT_COMMITTER_NAME: 'Omni evolucao isolada',
  GIT_COMMITTER_EMAIL: 'omni-evolucao@localhost.invalid'
})
const CHAVE_SCHEMA_VERSION = 1

function sha256(valor) {
  return createHash('sha256').update(valor).digest('hex')
}

function agora(valor) {
  return valor ? new Date(valor).toISOString() : new Date().toISOString()
}

/** Adaptador Git sem shell: devolve bytes (blob) e o código de saída. Injetável nos testes. */
export function executarGit(root, args, { input, env } = {}) {
  const resultado = spawnSync('git', args, {
    cwd: root,
    input,
    env: env ? { ...process.env, ...env } : process.env,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024
  })
  return {
    status: resultado.status,
    stdout: resultado.stdout ?? Buffer.alloc(0),
    stderr: resultado.stderr ?? Buffer.alloc(0),
    error: resultado.error ?? null
  }
}

function exigir(resultado, rotulo) {
  if (resultado?.error || resultado?.status !== 0) throw new Error(`Git recusou ${rotulo} no ramo isolado.`)
  return resultado.stdout
}

const texto = (buffer) => Buffer.from(buffer ?? '').toString('utf8').trim()

/**
 * O que a materialização isolada nunca pode mudar no checkout do dono: HEAD, ref simbólica, status
 * (inclusive não rastreados) e o conteúdo lógico do índice. `--no-optional-locks` impede que a
 * própria leitura regrave o índice (atualização oportunista de stat), e o índice é comparado pelo
 * conteúdo (ls-files --stage), não pelos bytes, para que um refresh alheio não pareça vazamento.
 */
export function fotografarCheckout(root, git = executarGit) {
  const head = git(root, ['rev-parse', '--verify', '-q', 'HEAD'])
  const simbolica = git(root, ['symbolic-ref', '-q', 'HEAD'])
  const status = exigir(git(root, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all']), 'o status')
  const indice = exigir(git(root, ['--no-optional-locks', 'ls-files', '--stage', '-z']), 'o índice')
  return {
    head: head.status === 0 ? texto(head.stdout) : null,
    symbolicRef: simbolica.status === 0 ? texto(simbolica.stdout) : null,
    statusFingerprint: sha256(status),
    indexFingerprint: sha256(indice)
  }
}

export function diferencasDoCheckout(antes, depois) {
  return ['head', 'symbolicRef', 'statusFingerprint', 'indexFingerprint']
    .filter((chave) => antes?.[chave] !== depois?.[chave])
}

function lerRef(root, git) {
  const ref = git(root, ['rev-parse', '--verify', '-q', `${RAMO_EVOLUCAO}^{commit}`])
  return ref.status === 0 ? texto(ref.stdout) : null
}

function ehAncestral(root, git, ancestral, descendente) {
  return git(root, ['merge-base', '--is-ancestor', ancestral, descendente]).status === 0
}

/** Lê o blob do caminho num commit (bytes do Git, sem conversão de fim de linha) ou null. */
export function lerBlobDoCommit(root, commitSha, caminho, git = executarGit) {
  const blob = git(root, ['cat-file', 'blob', `${commitSha}:${caminho}`])
  return blob.status === 0 ? Buffer.from(blob.stdout) : null
}

/**
 * Commit local da entrada no ramo isolado. Base: a ponta do ramo, ou o commit do baseline quando o
 * ramo ainda não existe ou já foi integrado (ponta ancestral do baseline). Entrada com o mesmo ID
 * já presente é reaproveitada (idempotente); entrada de outro ID com o mesmo texto não é fundida:
 * volta `ambiguous-entry` para a entidade ficar pendente (V2).
 */
export async function commitarEntradaIsolada({
  root,
  baseCommitSha,
  caminho,
  colecao,
  entrada,
  mesmaEntradaPorTexto = () => false,
  mensagem,
  git = executarGit
}) {
  if (!isAbsolute(root ?? '')) throw new Error('O ramo isolado exige a raiz absoluta do repositório canônico.')
  if (!SHA.test(baseCommitSha ?? '')) throw new Error('O ramo isolado exige o commit do baseline limpo.')
  exigir(git(root, ['cat-file', '-e', `${baseCommitSha}^{commit}`]), 'o commit do baseline')
  const ponta = lerRef(root, git)
  const pai = !ponta || ehAncestral(root, git, ponta, baseCommitSha) ? baseCommitSha : ponta
  const original = lerBlobDoCommit(root, pai, caminho, git)
  if (!original) throw new Error(`Artefato de destino ausente no commit base do ramo isolado: ${caminho}`)
  const documento = JSON.parse(original.toString('utf8'))
  if (!Array.isArray(documento?.[colecao])) throw new Error(`Artefato de destino inválido no ramo isolado: ${caminho}`)

  const existente = documento[colecao].find((item) => item?.id === entrada.id)
  if (!existente && documento[colecao].some((item) => mesmaEntradaPorTexto(item))) {
    return { result: 'ambiguous-entry', branch: RAMO_EVOLUCAO, parentSha: pai }
  }
  if (existente) {
    const blobSha = texto(exigir(git(root, ['rev-parse', `${pai}:${caminho}`]), 'o blob reaproveitado'))
    return {
      result: 'reused',
      branch: RAMO_EVOLUCAO,
      commitSha: pai,
      parentSha: pai,
      previousRef: ponta,
      blobSha,
      contentFingerprint: sha256(original),
      entryFingerprint: sha256(JSON.stringify(existente)),
      path: caminho
    }
  }

  documento[colecao].push(entrada)
  const conteudo = Buffer.from(`${JSON.stringify(documento, null, 2)}\n`, 'utf8')
  const modo = texto(exigir(git(root, ['ls-tree', pai, '--', caminho]), 'o modo do artefato')).split(/\s+/)[0] || '100644'
  const pasta = join(tmpdir(), 'omni-evolucao-isolada')
  await mkdir(pasta, { recursive: true })
  const indiceTemporario = join(pasta, `${randomUUID()}.index`)
  // EN5.10c: os objetos nascem numa quarentena dentro do próprio diretório de objetos (o repositório só
  // entra como alternativo). O Git não regrava ali objeto que já existia, então o que migra da quarentena
  // é exatamente o que este commit criou: é esse conjunto, e só ele, que o veto em voo pode desfazer.
  const objetos = resolve(root, texto(exigir(git(root, ['rev-parse', '--git-path', 'objects']), 'o diretório de objetos')))
  const quarentena = join(objetos, `incoming-omni-${randomUUID()}`)
  await mkdir(quarentena)
  const ambienteDosObjetos = { GIT_OBJECT_DIRECTORY: quarentena, GIT_ALTERNATE_OBJECT_DIRECTORIES: objetos }
  const ambienteDoIndice = { GIT_INDEX_FILE: indiceTemporario, ...ambienteDosObjetos }
  let commitSha
  try {
    exigir(git(root, ['read-tree', pai], { env: ambienteDoIndice }), 'a leitura da árvore base')
    const blobSha = texto(exigir(git(root, ['hash-object', '-w', '--stdin'], { input: conteudo, env: ambienteDosObjetos }), 'o blob'))
    exigir(git(root, ['update-index', '--add', '--cacheinfo', `${modo},${blobSha},${caminho}`], { env: ambienteDoIndice }), 'o índice temporário')
    const arvore = texto(exigir(git(root, ['write-tree'], { env: ambienteDoIndice }), 'a árvore'))
    commitSha = texto(exigir(git(root, ['commit-tree', arvore, '-p', pai, '-m', mensagem], { env: { ...IDENTIDADE, ...ambienteDosObjetos } }), 'o commit isolado'))
    if (!SHA.test(commitSha)) throw new Error('Commit isolado sem identidade verificável.')
    const ownObjects = await migrarQuarentena(quarentena, objetos)
    // CAS: só move a ref se ela ainda estiver onde foi lida (ou se ainda não existir).
    exigir(git(root, ['update-ref', '-m', 'omni: evolucao isolada', RAMO_EVOLUCAO, commitSha, ponta ?? '']), 'a ref do ramo isolado')
    const gravado = lerBlobDoCommit(root, commitSha, caminho, git)
    if (!gravado || sha256(gravado) !== sha256(conteudo)) throw new Error('Readback do ramo isolado divergiu do conteúdo gravado.')
    return {
      result: 'committed',
      branch: RAMO_EVOLUCAO,
      commitSha,
      parentSha: pai,
      previousRef: ponta,
      blobSha,
      contentFingerprint: sha256(conteudo),
      entryFingerprint: sha256(JSON.stringify(entrada)),
      path: caminho,
      ownObjects,
      objectsDirectory: objetos
    }
  } finally {
    await rm(indiceTemporario, { force: true }).catch(() => undefined)
    await rm(`${indiceTemporario}.lock`, { force: true }).catch(() => undefined)
    await rm(quarentena, { recursive: true, force: true }).catch(() => undefined)
  }
}

const caminhoDoObjeto = (objetos, sha) => join(objetos, sha.slice(0, 2), sha.slice(2))

// Copia exclusiva (nunca sobrescreve): objeto que outro processo gravou no meio do caminho não vira próprio.
async function migrarQuarentena(quarentena, objetos) {
  const proprios = []
  for (const pasta of (await readdir(quarentena)).filter((nome) => /^[a-f0-9]{2}$/.test(nome)).sort()) {
    for (const arquivo of (await readdir(join(quarentena, pasta))).filter((nome) => /^[a-f0-9]{38,62}$/.test(nome)).sort()) {
      await mkdir(join(objetos, pasta), { recursive: true })
      try {
        await copyFile(join(quarentena, pasta, arquivo), join(objetos, pasta, arquivo), fsConstants.COPYFILE_EXCL)
        proprios.push(`${pasta}${arquivo}`)
      } catch (erro) {
        if (erro?.code !== 'EEXIST') throw erro
      }
    }
  }
  return proprios
}

/**
 * EN5.10c: desfaz só o efeito próprio de um commit isolado que o dono vetou com o efeito em voo. A ref
 * volta por CAS (se outro a moveu, nada é apagado: o commit pode estar na história dele); o passo próprio
 * sai do reflog quando é o topo dele; e saem só os objetos que este commit criou (ownObjects). Objeto,
 * ref e reflog de outra entidade ou de terceiro ficam como estavam.
 */
export async function desfazerEfeitoIsolado(root, commit, git = executarGit) {
  if (commit?.result !== 'committed') return { state: 'no-own-effect', ref: 'untouched', objectsRemoved: 0 }
  if (!desfazerRefIsolada(root, commit, git)) return { state: 'kept-foreign-move', ref: 'moved-by-other', objectsRemoved: 0 }
  if (commit.previousRef) {
    // O CAS de volta deixou dois passos no reflog (o do commit e o da volta): saem se forem os do topo.
    const topo = texto(git(root, ['reflog', 'show', '-n', '2', '--format=%H', RAMO_EVOLUCAO]).stdout).split(/\r?\n/)
    if (topo[0] === commit.previousRef && topo[1] === commit.commitSha) {
      for (let passo = 0; passo < 2; passo += 1) git(root, ['reflog', 'delete', `${RAMO_EVOLUCAO}@{0}`])
    }
  }
  let objectsRemoved = 0
  for (const sha of Array.isArray(commit.ownObjects) ? commit.ownObjects : []) {
    if (!SHA.test(sha) || !isAbsolute(commit.objectsDirectory ?? '')) continue
    try {
      await unlink(caminhoDoObjeto(commit.objectsDirectory, sha))
      objectsRemoved += 1
    } catch (erro) {
      if (erro?.code !== 'ENOENT') throw erro
    }
    await rmdir(join(commit.objectsDirectory, sha.slice(0, 2))).catch(() => undefined)
  }
  return { state: 'undone', ref: commit.previousRef ? 'restored' : 'deleted', objectsRemoved }
}

/** Desfaz a ref do ramo isolado (CAS), quando a materialização vazou: o commit fica órfão, inerte. */
export function desfazerRefIsolada(root, { commitSha, previousRef }, git = executarGit) {
  const args = previousRef
    ? ['update-ref', '-m', 'omni: evolucao isolada desfeita', RAMO_EVOLUCAO, previousRef, commitSha]
    : ['update-ref', '-d', RAMO_EVOLUCAO, commitSha]
  return git(root, args).status === 0
}

/**
 * V1: o artefato isolado existe de verdade: commit alcançável pelo ramo (ou já integrado no HEAD),
 * blob com a mesma impressão e a entrada da candidata dentro dele com a impressão registrada.
 */
export function verificarArtefatoIsolado({ root, artefato, entryId, colecao, candidateFingerprint, git = executarGit }) {
  if (artefato?.kind !== 'isolated-branch' || artefato.state !== 'materialized') return { ok: false, reason: 'isolated-artifact-not-recorded' }
  if (!SHA.test(artefato.commitSha ?? '') || !HASH.test(artefato.contentFingerprint ?? '')) {
    return { ok: false, reason: 'isolated-artifact-record-invalid' }
  }
  const existe = git(root, ['cat-file', '-e', `${artefato.commitSha}^{commit}`])
  // Git que nem roda (spawn falhou) não prova ausência (EN3.8, V4): transitório, nunca terminal.
  if (existe.error) return { ok: false, reason: 'git-unavailable', transient: true }
  if (existe.status !== 0) return { ok: false, reason: 'isolated-commit-missing' }
  const alcancavel = ehAncestral(root, git, artefato.commitSha, RAMO_EVOLUCAO) || ehAncestral(root, git, artefato.commitSha, 'HEAD')
  if (!alcancavel) return { ok: false, reason: 'isolated-commit-unreachable' }
  const blob = lerBlobDoCommit(root, artefato.commitSha, artefato.path, git)
  if (!blob) return { ok: false, reason: 'isolated-artifact-missing' }
  if (sha256(blob) !== artefato.contentFingerprint) return { ok: false, reason: 'isolated-artifact-fingerprint-diverged' }
  let entrada = null
  try {
    entrada = JSON.parse(blob.toString('utf8'))?.[colecao]?.find?.((item) => item?.id === entryId) ?? null
  } catch {
    return { ok: false, reason: 'isolated-artifact-unreadable' }
  }
  if (!entrada || entrada.evidence?.fingerprint !== candidateFingerprint) return { ok: false, reason: 'isolated-entry-missing' }
  if (sha256(JSON.stringify(entrada)) !== artefato.entryFingerprint) return { ok: false, reason: 'isolated-entry-diverged' }
  return { ok: true, reason: null }
}

// ----- Chave de desligamento (fail-closed) -----

export function caminhoDaChaveIsolamento(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  return join(casa, 'runs', 'evolution-isolation.json')
}

/** Sem arquivo: ligada. Arquivo ilegível ou fora do contrato: desligada (falha fechada). */
export async function lerChaveIsolamento(casa) {
  let bruto
  try {
    bruto = await readFile(caminhoDaChaveIsolamento(casa), 'utf8')
  } catch (erro) {
    if (erro?.code === 'ENOENT') return { state: 'enabled', reason: null }
    return { state: 'disabled', reason: 'isolation-switch-unreadable' }
  }
  try {
    const chave = JSON.parse(bruto)
    if (chave?.schemaVersion !== CHAVE_SCHEMA_VERSION || !['enabled', 'disabled'].includes(chave.state)) {
      return { state: 'disabled', reason: 'isolation-switch-out-of-contract' }
    }
    return { state: chave.state, reason: typeof chave.reason === 'string' ? chave.reason : null }
  } catch {
    return { state: 'disabled', reason: 'isolation-switch-unreadable' }
  }
}

export async function desligarMaterializacaoIsolada(casa, { motivo, diferencas = [], at } = {}) {
  const caminho = caminhoDaChaveIsolamento(casa)
  await mkdir(join(casa, 'runs'), { recursive: true })
  const documento = {
    schemaVersion: CHAVE_SCHEMA_VERSION,
    state: 'disabled',
    reason: String(motivo ?? 'isolated-tree-leaked'),
    // Só o nome do que mudou (head, status, índice): nenhum caminho ou conteúdo do checkout.
    changed: [...new Set(diferencas.map(String))].sort(),
    detectedAt: agora(at),
    reenable: 'O dono corrige a causa e remove este arquivo; até lá a evolução fica em preparado.'
  }
  const temporario = `${caminho}.${process.pid}.${randomUUID()}.novo`
  await writeFile(temporario, `${JSON.stringify(documento, null, 2)}\n`, 'utf8')
  await rename(temporario, caminho)
  return documento
}
