// EN3.3 (V2): registro canônico de entidades de melhoria com chave explícita. Os dados são fictícios.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm as removeFixture, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'

import { lerAutomacaoMelhorias, sincronizarAutomacaoMelhorias } from '../runtime/automacao-melhorias.mjs'
import { lerAutoaperfeicoamento } from '../runtime/autoaperfeicoamento.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { configurarRepositorioCanonico, materializarMelhoriaConfigurada } from '../runtime/evolucao.mjs'
import { lerFalhas } from '../runtime/falhas.mjs'
import { observarFerramenta, observarPrompt } from '../runtime/observador.mjs'
import { lerRecibos } from '../runtime/recibos-evolucao.mjs'
import {
  caminhoDoRegistroEntidades,
  candidatasDeFalhaSemPadrao,
  derivarEntidades,
  entidadeDaCandidata,
  lerRegistroEntidades,
  marcarArtefatoAusente,
  reconciliarEntidadesDaCasa,
  registrarArtefatoDaEntidade,
  registrarEntidadeDaCandidata,
  registrarLicoesDasEntidades
} from '../runtime/registro-entidades.mjs'

const rm = (path, options) => removeFixture(path, { ...options, maxRetries: 8, retryDelay: 25 })

const PADRAO_B = 'failure-pattern-00000000-0000-4000-8000-0000000000b1'
// IDs de entidade fixados como literais (sha256 da chave explícita); nunca recalculados no teste.
const ENTIDADE_A = 'entity-bfb240b906e1c664df022b1773f52f333c1e3902'
const ENTIDADE_B = 'entity-4bade6e4704359182689bb33a962aa6f8937b12d'
const ENTIDADE_C = 'entity-35a9219a0e348204c74267a71743c9576dd15edd'
const ENTIDADE_P = 'entity-281931dbe620510c453b31356e07e775da3a6676'
const ENTIDADE_Q = 'entity-f2a74cdd2f2e4890287413f387dfa84a293170da'

function candidata(campos) {
  return {
    lifecycleVersion: 2,
    fingerprint: 'f'.repeat(64),
    sourceRefs: [],
    status: 'ready',
    occurrences: 2,
    artifact: null,
    artifactRef: null,
    materializedAt: null,
    installedReadback: null,
    loadedReadback: null,
    supersededBy: null,
    transitionHistory: [{ from: null, to: 'ready', kind: 'candidate-created', recordedAt: '2031-02-01T00:00:00.000Z' }],
    createdAt: '2031-02-01T00:00:00.000Z',
    updatedAt: '2031-02-01T00:00:00.000Z',
    ...campos
  }
}

function fontes() {
  const A = candidata({
    id: 'improvement-0a0a0a0a-0000-4000-8000-00000000000a',
    category: 'personality-eval-correction-exhausted',
    destination: 'runtime-fix',
    statement: 'Responder com o resultado verificado antes de oferecer proximos passos.',
    status: 'implementation-required',
    artifact: 'runtime',
    sourceRefs: [{
      kind: 'personality-eval',
      evalRoundFingerprint: 'b'.repeat(64),
      triggerFingerprint: 'c'.repeat(64),
      reasonCodeHash: 'd'.repeat(64),
      reasonCode: 'oferta-generica',
      canonicalCaseId: 'caso-ficticio-1'
    }]
  })
  const B = candidata({
    id: 'improvement-0b0b0b0b-0000-4000-8000-00000000000b',
    category: 'repeated-tool-failure',
    destination: 'procedure',
    statement: 'Quando Bash falhar por tool-error, confirme o diretorio antes de repetir.',
    patternId: PADRAO_B
  })
  // C1 e C2 diferem só em acento e espaço: o ciclo as guarda como duas candidatas (impressões
  // distintas), mas a chave explícita é a mesma. Colisão: ambígua e pendente, sem fusão.
  const C1 = candidata({
    id: 'improvement-0c0c0c0c-0000-4000-8000-0000000000c1',
    category: 'owner-correction',
    destination: 'operational-rule',
    statement: 'Confirmar a verificação antes de concluir.'
  })
  const C2 = candidata({
    id: 'improvement-0c0c0c0c-0000-4000-8000-0000000000c2',
    category: 'owner-correction',
    destination: 'operational-rule',
    statement: 'confirmar a verificacao  antes de concluir.'
  })
  const P = {
    id: 'improvement-0d0d0d0d-0000-4000-8000-00000000000d',
    category: 'failure-pattern',
    destination: 'procedure',
    status: 'draft',
    source: { kind: 'failure-pattern', id: PADRAO_B },
    draft: { procedure: { title: 'Procedimento ficticio', steps: ['passo um', 'passo dois'] } }
  }
  const Q = {
    id: 'proposal-0e0e0e0e-0000-4000-8000-00000000000e',
    category: 'shortcut',
    destination: 'capability',
    status: 'draft',
    source: { kind: 'shortcut', id: 'shortcut-ficticio-1' },
    draft: { capability: { name: 'atalho-ficticio', description: 'Atalho ficticio validado.' } }
  }
  const jobs = [
    { id: 'improvement-job-0000000a-0000-4000-8000-0000000000a1', candidateId: A.id, state: 'queued' },
    { id: 'improvement-job-0000000b-0000-4000-8000-0000000000b2', candidateId: B.id, state: 'awaiting-release' },
    { id: 'improvement-job-0000000b-0000-4000-8000-0000000000b3', candidateId: B.id, state: 'queued' },
    { id: 'improvement-job-0000000f-0000-4000-8000-0000000000f1', candidateId: 'improvement-sem-candidata-ficticia', state: 'queued' }
  ]
  const recibos = [
    { id: 'receipt-0000000a-0000-4000-8000-0000000000a9', subjectId: A.id },
    { id: 'receipt-0000000d-0000-4000-8000-0000000000d9', subjectId: P.id },
    { id: 'receipt-00000001-0000-4000-8000-000000000001', subjectId: 'mem-ficticia-1' },
    { id: 'receipt-0000000f-0000-4000-8000-0000000000f9', subjectId: 'improvement-fantasma-ficticia' }
  ]
  return { A, B, C1, C2, P, Q, jobs, recibos }
}

test('V2: candidato, job, proposta, recibo e rodada apontam para a entidade da chave explícita', () => {
  const { A, B, C1, C2, P, Q, jobs, recibos } = fontes()
  const derivado = derivarEntidades({ candidatos: [A, B, C1, C2], jobs, propostas: [P, Q], recibos })

  assert.deepEqual(derivado.entidades.map((item) => item.id).sort(), [ENTIDADE_P, ENTIDADE_C, ENTIDADE_B, ENTIDADE_A, ENTIDADE_Q].sort())
  assert.deepEqual(derivado.resolver('candidate', A.id), [ENTIDADE_A])
  assert.deepEqual(derivado.resolver('job', 'improvement-job-0000000a-0000-4000-8000-0000000000a1'), [ENTIDADE_A])
  assert.deepEqual(derivado.resolver('receipt', 'receipt-0000000a-0000-4000-8000-0000000000a9'), [ENTIDADE_A])
  assert.deepEqual(derivado.resolver('round', 'b'.repeat(64)), [ENTIDADE_A])
  assert.deepEqual(derivado.resolver('candidate', B.id), [ENTIDADE_B])
  assert.deepEqual(derivado.resolver('proposal', P.id), [ENTIDADE_P])
  assert.deepEqual(derivado.resolver('receipt', 'receipt-0000000d-0000-4000-8000-0000000000d9'), [ENTIDADE_P])
  assert.deepEqual(derivado.resolver('proposal', Q.id), [ENTIDADE_Q])
  // O mesmo padrão de falha gerou a candidata B e a proposta P: duas melhorias, nenhuma fusão.
  assert.deepEqual(derivado.resolver('pattern', PADRAO_B), [ENTIDADE_P, ENTIDADE_B].sort())
  const a = derivado.entidades.find((item) => item.id === ENTIDADE_A)
  assert.deepEqual(a.key, {
    origem: 'operational:personality-eval-correction-exhausted',
    alvo: 'runtime-fix',
    conteudo: 'ccd5c5b85799ec465cefa69a620fa87b248088c110fccf4212cdd5ef629f7b2e'
  })
  assert.equal(derivado.entidades.find((item) => item.id === ENTIDADE_B).key.origem, `failure-pattern:${PADRAO_B}`)
  // A: candidata, rodada, job, recibo; B: candidata, padrão, 2 jobs; C: 2 candidatas;
  // P: proposta, padrão, recibo; Q: proposta. Total de apelidos: 4 + 4 + 2 + 3 + 1.
  assert.equal(derivado.apelidos, 14)
})

test('V2: reconciliação acusa órfão e duplicata e deixa a colisão ambígua, sem fundir', () => {
  const { A, B, C1, C2, P, Q, jobs, recibos } = fontes()
  const antes = JSON.stringify([A, B, C1, C2, P, Q, jobs, recibos])
  const derivado = derivarEntidades({ candidatos: [A, B, C1, C2], jobs, propostas: [P, Q], recibos })

  assert.deepEqual(derivado.orfaos, [
    { kind: 'job', id: 'improvement-job-0000000f-0000-4000-8000-0000000000f1', ref: { kind: 'candidate', id: 'improvement-sem-candidata-ficticia' } },
    { kind: 'receipt', id: 'receipt-0000000f-0000-4000-8000-0000000000f9', ref: { kind: 'subject', id: 'improvement-fantasma-ficticia' } }
  ])
  assert.deepEqual(derivado.duplicatas, [
    { kind: 'candidate', reason: 'key-collision', entityId: ENTIDADE_C, ids: [C1.id, C2.id] },
    { kind: 'job', reason: 'live-jobs', entityId: ENTIDADE_B, ids: ['improvement-job-0000000b-0000-4000-8000-0000000000b2', 'improvement-job-0000000b-0000-4000-8000-0000000000b3'] }
  ])
  assert.deepEqual(derivado.ambiguas, [ENTIDADE_C])
  const c = derivado.entidades.find((item) => item.id === ENTIDADE_C)
  assert.equal(c.status, 'ambiguous-pending')
  // Sem fusão por texto: as duas candidatas seguem com ID, texto e registro próprios.
  assert.deepEqual(c.aliases, [{ kind: 'candidate', id: C1.id }, { kind: 'candidate', id: C2.id }])
  assert.deepEqual(derivado.resolver('candidate', C1.id), [ENTIDADE_C])
  assert.deepEqual(derivado.resolver('candidate', C2.id), [ENTIDADE_C])
  assert.equal(JSON.stringify([A, B, C1, C2, P, Q, jobs, recibos]), antes)
  // Recibo de memória não é órfão de melhoria; ID repetido na fonte é acusado, não engolido.
  assert.equal(derivado.orfaos.some((item) => item.id === 'receipt-00000001-0000-4000-8000-000000000001'), false)
  const repetido = derivarEntidades({ candidatos: [A, A] })
  assert.deepEqual(repetido.duplicatas, [{ kind: 'candidate', reason: 'repeated-id', entityId: ENTIDADE_A, ids: [A.id] }])
})

test('EN3.3 (achado do EN3.6): job terminal não conta como vivo na checagem de jobs vivos duplicados', () => {
  const { A, B } = fontes()
  const job = (sufixo, candidateId, state) => ({ id: `improvement-job-0000000${sufixo}-0000-4000-8000-00000000000${sufixo}`, candidateId, state })
  // Terminais do store (completed, learned do legado, exhausted, unrecoverable) ao lado de um vivo: sem duplicata.
  const terminais = derivarEntidades({
    candidatos: [A, B],
    jobs: [job('1', A.id, 'learned'), job('2', A.id, 'queued'), job('3', B.id, 'exhausted'), job('4', B.id, 'unrecoverable'), job('5', B.id, 'completed'), job('6', B.id, 'awaiting-release')]
  })
  assert.deepEqual(terminais.duplicatas, [])
  // Dois vivos na mesma candidata seguem acusados, inclusive a release preparada que espera o dono.
  const vivos = derivarEntidades({ candidatos: [A], jobs: [job('7', A.id, 'prepared-awaiting-owner'), job('8', A.id, 'queued')] })
  assert.deepEqual(vivos.duplicatas.map((item) => item.reason), ['live-jobs'])
})

test('V2: candidata nascida de falha nasce com patternId pelo caminho real do observador', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-entidades-padrao-'))
  try {
    for (const indice of [1, 2, 3]) {
      await observarFerramenta(casa, {
        hook_event_name: 'PostToolUseFailure',
        session_id: 's-entidades-ficticia',
        tool_use_id: `entidades-${indice}`,
        tool_name: 'Bash',
        tool_input: { command: 'git status' },
        cwd: 'C:\\projeto-ficticio',
        // EN5.15 r3: só a causa demonstrada na saída vira lição (tool-error genérico é diagnóstico).
        error: 'Exit code 1\nAssertionError [ERR_ASSERTION]: resultado ficticio divergente'
      })
    }
    await observarPrompt(casa, {
      session_id: 's-entidades-correcao',
      prompt: 'Mais uma vez você passou a ordem sem deixar o prompt visível na outra sessão.'
    })
    const [ciclo, falhas] = await Promise.all([lerCicloOperacional(casa), lerFalhas(casa)])
    const daFerramenta = ciclo.improvementCandidates.find((item) => item.category === 'repeated-tool-failure')
    const daCorrecao = ciclo.improvementCandidates.find((item) => item.category === 'owner-correction')
    assert.ok(daFerramenta && daCorrecao)
    const padraoFerramenta = falhas.patterns.find((item) => item.occurrences === 3)
    const padraoCorrecao = falhas.patterns.find((item) => item.occurrences === 1)
    assert.match(daFerramenta.patternId, /^failure-pattern-[0-9a-f-]{36}$/)
    assert.equal(daFerramenta.patternId, padraoFerramenta.id)
    assert.equal(daCorrecao.patternId, padraoCorrecao.id)
    assert.deepEqual(candidatasDeFalhaSemPadrao(ciclo.improvementCandidates), [])
    const derivado = await reconciliarEntidadesDaCasa(casa)
    assert.equal(derivado.resolver('pattern', padraoFerramenta.id).length, 1)
    assert.deepEqual(derivado.resolver('pattern', padraoFerramenta.id), derivado.resolver('candidate', daFerramenta.id))
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

function git(repo, args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout.trim()
}

async function repositorioFicticio() {
  const repo = await mkdtemp(join(tmpdir(), 'omni-entidades-repo-'))
  await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'), `${JSON.stringify({ schemaVersion: 1, rules: [] }, null, 2)}\n`, 'utf8')
  for (const args of [
    ['init'], ['config', 'user.email', 'omni-tests@example.invalid'], ['config', 'user.name', 'Omni Tests'],
    ['config', 'core.autocrlf', 'false'], ['add', '.'], ['commit', '-m', 'fixture baseline']
  ]) git(repo, args)
  return repo
}

async function impressoesDaArvore(raiz) {
  const mapa = {}
  const visitar = async (pasta) => {
    for (const item of await readdir(pasta, { withFileTypes: true })) {
      const caminho = join(pasta, item.name)
      if (item.isDirectory()) await visitar(caminho)
      else mapa[relative(raiz, caminho).replaceAll('\\', '/')] = createHash('sha256').update(await readFile(caminho)).digest('hex')
    }
  }
  await visitar(raiz)
  return mapa
}

test('costura V2 × stores reais: candidata, job e recibo da mesma melhoria resolvem para uma entidade', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-entidades-costura-'))
  const repo = await repositorioFicticio()
  try {
    await configurarRepositorioCanonico(casa, repo)
    const entrada = { category: 'owner-correction', destination: 'operational-rule', statement: 'Mostrar a evidencia lida antes de declarar sucesso.' }
    await proporMelhoriaOperacional(casa, entrada, { at: '2031-02-01T00:00:00.000Z' })
    const pronta = await proporMelhoriaOperacional(casa, entrada, { at: '2031-02-01T00:01:00.000Z' })
    const materializada = await materializarMelhoriaConfigurada(casa, pronta.candidate.id)
    assert.equal(materializada.candidate.status, 'materialized-pending-release')
    await sincronizarAutomacaoMelhorias(casa)
    const [automacao, recibos] = await Promise.all([lerAutomacaoMelhorias(casa), lerRecibos(casa)])
    const job = automacao.jobs.find((item) => item.candidateId === pronta.candidate.id)
    const recibo = recibos.receipts.find((item) => item.subjectId === pronta.candidate.id)
    assert.ok(job && recibo)

    const derivado = await reconciliarEntidadesDaCasa(casa)
    const [entidade] = derivado.resolver('candidate', pronta.candidate.id)
    assert.match(entidade, /^entity-[0-9a-f]{40}$/)
    assert.deepEqual(derivado.resolver('job', job.id), [entidade])
    assert.deepEqual(derivado.resolver('receipt', recibo.id), [entidade])
    assert.deepEqual(derivado.orfaos, [])
    assert.deepEqual(derivado.duplicatas, [])
  } finally {
    await rm(casa, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('V2: IDs antigos seguem resolvendo e nenhum registro antigo é renomeado nem regravado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-entidades-legado-'))
  try {
    // Candidata no formato de hoje (sem patternId) e proposta com o prefixo antigo improvement-.
    const entrada = { category: 'repeated-tool-failure', destination: 'procedure', statement: 'Quando Read falhar por not-found, confirme o caminho antes de repetir.' }
    await proporMelhoriaOperacional(casa, entrada, { at: '2031-02-01T00:00:00.000Z' })
    const antiga = (await proporMelhoriaOperacional(casa, entrada, { at: '2031-02-01T00:01:00.000Z' })).candidate
    assert.equal(Object.hasOwn(antiga, 'patternId'), false)
    const propostaAntiga = {
      id: 'improvement-0f0f0f0f-0000-4000-8000-00000000000f',
      category: 'shortcut',
      destination: 'capability',
      status: 'draft',
      source: { kind: 'shortcut', id: 'shortcut-ficticio-legado', updatedAt: '2031-01-01T00:00:00.000Z' },
      draft: { capability: { name: 'atalho-legado-ficticio', description: 'Atalho legado ficticio.' } },
      evaluation: null,
      approval: null,
      promotion: null,
      createdAt: '2031-01-01T00:00:00.000Z',
      updatedAt: '2031-01-01T00:00:00.000Z'
    }
    await mkdir(join(casa, 'learning'), { recursive: true })
    await writeFile(join(casa, 'learning', 'self-improvement.json'), `${JSON.stringify({
      schemaVersion: 1,
      store: { id: 'omni-local-self-improvement', createdAt: '2031-01-01T00:00:00.000Z', updatedAt: '2031-01-01T00:00:00.000Z' },
      proposals: [propostaAntiga]
    }, null, 2)}\n`, 'utf8')
    const antes = await impressoesDaArvore(casa)

    const derivado = await reconciliarEntidadesDaCasa(casa)
    assert.equal(derivado.resolver('candidate', antiga.id).length, 1)
    assert.equal(derivado.resolver('proposal', propostaAntiga.id).length, 1)
    const entidade = await registrarEntidadeDaCandidata(casa, antiga, { at: '2031-02-02T00:00:00.000Z' })
    assert.deepEqual(entidade.aliases, [{ kind: 'candidate', id: antiga.id }])
    assert.deepEqual([entidade.id], derivado.resolver('candidate', antiga.id))

    const depois = await impressoesDaArvore(casa)
    // Só o registro aditivo nasce; todo arquivo antigo fica byte a byte como estava.
    assert.deepEqual(Object.keys(depois).filter((item) => !(item in antes)), ['learning/improvement-entities.json'])
    for (const [caminho, impressao] of Object.entries(antes)) assert.equal(depois[caminho], impressao, caminho)
    // O dono antigo segue lendo a proposta pelo ID antigo, sem renomear.
    const loja = await lerAutoaperfeicoamento(casa)
    assert.deepEqual(loja.proposals.find((item) => item.id === propostaAntiga.id), propostaAntiga)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('registro persistido: lição separada do artefato, colisão barra o artefato e ler não grava', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-entidades-registro-'))
  try {
    const { A, C1, C2 } = fontes()
    await registrarEntidadeDaCandidata(casa, A, { at: '2031-02-02T00:00:00.000Z' })
    const caminho = caminhoDoRegistroEntidades(casa)
    const primeiro = await stat(caminho)
    const textoAntes = await readFile(caminho, 'utf8')
    await registrarEntidadeDaCandidata(casa, A, { at: '2031-02-03T00:00:00.000Z' })
    assert.equal(await readFile(caminho, 'utf8'), textoAntes)
    assert.equal((await stat(caminho)).mtimeMs, primeiro.mtimeMs)

    const ids = await registrarLicoesDasEntidades(casa, [{ candidate: A, receipt: { memoryId: 'mem-ficticia-licao', candidateFingerprint: 'e'.repeat(64) } }], { at: '2031-02-04T00:00:00.000Z' })
    assert.deepEqual(ids, [ENTIDADE_A])
    const licao = await entidadeDaCandidata(casa, A)
    assert.deepEqual(licao.lesson, { state: 'learned', memoryId: 'mem-ficticia-licao', candidateFingerprint: 'e'.repeat(64), recordedAt: '2031-02-04T00:00:00.000Z' })
    assert.equal(licao.artifact, null)

    // O chamador não declara estado nem tipo do artefato (V9): o módulo é quem carimba.
    const artefato = await registrarArtefatoDaEntidade(casa, A, {
      state: 'missing', kind: 'legacy-working-tree',
      path: 'contratos/operacao/regras-aprendidas.json', branch: 'refs/heads/omni/evolucao',
      commitSha: '1'.repeat(40), baseCommitSha: '2'.repeat(40), blobSha: '3'.repeat(40),
      contentFingerprint: '4'.repeat(64), entryFingerprint: '5'.repeat(64)
    }, { at: '2031-02-05T00:00:00.000Z' })
    assert.equal(artefato.result, 'recorded')
    assert.equal(artefato.entity.artifact.state, 'materialized')
    assert.equal(artefato.entity.artifact.kind, 'isolated-branch')
    assert.equal(artefato.entity.lesson.memoryId, 'mem-ficticia-licao')
    await assert.rejects(
      registrarArtefatoDaEntidade(casa, A, { path: 'x', branch: 'y', commitSha: 'nao-e-sha' }),
      /sem commit, blob e impressão verificáveis/
    )
    const ausente = await marcarArtefatoAusente(casa, A, { motivo: 'artifact-missing', at: '2031-02-06T00:00:00.000Z' })
    assert.equal(ausente.artifact.state, 'missing')
    assert.equal(ausente.artifact.missingReason, 'artifact-missing')
    assert.equal(ausente.lesson.memoryId, 'mem-ficticia-licao')

    await registrarEntidadeDaCandidata(casa, C1, { at: '2031-02-07T00:00:00.000Z' })
    const colidida = await registrarArtefatoDaEntidade(casa, C2, {
      path: 'contratos/operacao/regras-aprendidas.json', branch: 'refs/heads/omni/evolucao',
      commitSha: '1'.repeat(40), baseCommitSha: '2'.repeat(40), blobSha: '3'.repeat(40),
      contentFingerprint: '4'.repeat(64), entryFingerprint: '5'.repeat(64)
    }, { at: '2031-02-08T00:00:00.000Z' })
    assert.equal(colidida.result, 'ambiguous-entity')
    assert.equal(colidida.entity.status, 'ambiguous-pending')
    assert.equal(colidida.entity.artifact, null)

    // EN5.10: a v2 é a atual (decisão do dono e fila); a futura passa a ser a v3.
    const futuro = `${JSON.stringify({ schemaVersion: 3, entities: [] })}\n`
    await writeFile(caminho, futuro, 'utf8')
    await assert.rejects(lerRegistroEntidades(casa), /mais novo que este plugin/)
    await assert.rejects(registrarEntidadeDaCandidata(casa, A), /mais novo que este plugin/)
    assert.equal(await readFile(caminho, 'utf8'), futuro)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('lição já registrada não toma a trava: o prompt sem lição nova não disputa o registro', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-entidades-trava-'))
  try {
    const { A } = fontes()
    const recibo = { memoryId: 'mem-ficticia-trava', candidateFingerprint: 'e'.repeat(64) }
    await registrarLicoesDasEntidades(casa, [{ candidate: A, receipt: recibo }], { at: '2031-02-04T00:00:00.000Z' })
    const caminho = caminhoDoRegistroEntidades(casa)
    const textoAntes = await readFile(caminho, 'utf8')
    const mtimeAntes = (await stat(caminho)).mtimeMs
    // Outra escrita segura a trava (arquivo recente, não vencido).
    await writeFile(join(casa, 'learning', 'improvement-entities.lock'), 'outra-escrita\n', 'utf8')
    const desfecho = (promessa) => promessa.then((ids) => ({ ids }), (erro) => ({ erro: erro.message }))

    const mesma = await desfecho(registrarLicoesDasEntidades(casa, [{ candidate: A, receipt: recibo }], { at: '2031-02-05T00:00:00.000Z' }))
    assert.deepEqual(mesma, { ids: [ENTIDADE_A] })

    // Controle: a trava vale; lição nova espera por ela e desiste sem gravar.
    const nova = await desfecho(registrarLicoesDasEntidades(casa, [{ candidate: A, receipt: { ...recibo, memoryId: 'mem-ficticia-trava-2' } }], { at: '2031-02-06T00:00:00.000Z' }))
    assert.deepEqual(nova, { erro: 'Registro de entidades ocupado por outra escrita.' })
    assert.equal(await readFile(caminho, 'utf8'), textoAntes)
    assert.equal((await stat(caminho)).mtimeMs, mtimeAntes)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
