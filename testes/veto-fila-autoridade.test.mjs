// EN5.10 (V8, V19, V27, V28): veto que segura, fila única e recusa de permissão sem repetição.
// Dados fictícios; tudo em casa temporária.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm as removeFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as autoridade from '../runtime/autoridade-efeito.mjs'
import {
  ativarAprendizadosOperacionais,
  lerAutomacaoMelhorias,
  materializarMelhoriaComBaselineConfigurada
} from '../runtime/automacao-melhorias.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional, caminhoDoCiclo } from '../runtime/ciclo-operacional.mjs'
import {
  configurarRepositorioCanonico,
  materializarMelhoriaConfigurada,
  materializarMelhoriaIsolada,
  materializarMelhoriaOperacional
} from '../runtime/evolucao.mjs'
import { RAMO_EVOLUCAO, executarGit } from '../runtime/ramo-isolado.mjs'
import { lerFalhas } from '../runtime/falhas.mjs'
import { lerDegradacoes } from '../runtime/casa/degradacoes.mjs'
import * as aprendizado from '../runtime/aprendizado-resultados.mjs'
import { montarContexto } from '../runtime/contexto.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { lembrarExplicitamente, lerMemoria } from '../runtime/memoria.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import * as observador from '../runtime/observador.mjs'
import {
  caminhoDosRecibos,
  lerRecibos,
  marcarRevertido,
  registrarRecibo,
  unirVetos,
  vetarRecibo
} from '../runtime/recibos-evolucao.mjs'
import * as entidades from '../runtime/registro-entidades.mjs'

const rm = (path, options) => removeFixture(path, { ...options, maxRetries: 8, retryDelay: 25 })
const casaTemp = (rotulo) => mkdtemp(join(tmpdir(), `omni-en510-${rotulo}-`))

const MELHORIA = Object.freeze({
  category: 'owner-correction',
  destination: 'operational-rule',
  statement: 'Confirmar a leitura de volta antes de declarar a entrega pronta.'
})

async function reciboDaCandidata(casa, candidate, extra = {}) {
  return registrarRecibo(casa, {
    kind: 'operational-rule',
    summary: `Incorporei ${candidate.destination}`,
    reason: `Melhoria ${candidate.id} materializada (fixture).`,
    subjectId: candidate.id,
    revert: { strategy: 'contract-revert', ref: `fixture#${candidate.id}` },
    ...extra
  })
}

// Despejo pelo slice da retenção (policy.improvementRetention), reproduzido direto no arquivo do ciclo.
async function despejarCandidata(casa, id) {
  const caminho = caminhoDoCiclo(casa)
  const store = JSON.parse(await readFile(caminho, 'utf8'))
  store.improvementCandidates = store.improvementCandidates.filter((item) => item.id !== id)
  await writeFile(caminho, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
}

// ----- V8 / V19: veto e revertido não saem do ledger por contagem -----

test('V8/V19: veto e revertido sobrevivem à retenção por contagem do ledger', async () => {
  const casa = await casaTemp('retencao')
  try {
    const base = { kind: 'procedure', reason: 'fixture', revert: { strategy: 'contract-revert', ref: 'fixture' } }
    const vetado = await registrarRecibo(casa, { ...base, summary: 'recibo que o dono vetou' })
    const revertido = await registrarRecibo(casa, { ...base, summary: 'recibo que foi revertido' })
    await vetarRecibo(casa, vetado.id)
    await marcarRevertido(casa, revertido.id)
    for (let i = 0; i < 205; i += 1) await registrarRecibo(casa, { ...base, summary: `recibo ativo ${i}` })
    const store = await lerRecibos(casa)
    const ids = store.receipts.map((item) => item.id)
    assert.ok(ids.includes(vetado.id), 'o veto continua no ledger depois de 205 recibos novos')
    assert.ok(ids.includes(revertido.id), 'o revertido continua no ledger depois de 205 recibos novos')
    assert.equal(store.receipts.filter((item) => item.status === 'active').length, 200, 'só os ativos respeitam a retenção')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ----- V8: veto ligado à entidade; candidata não renasce -----

test('V8: vetar o recibo liga o veto à entidade da candidata', async () => {
  const casa = await casaTemp('liga')
  try {
    const { candidate } = await proporMelhoriaOperacional(casa, MELHORIA)
    const recibo = await reciboDaCandidata(casa, candidate)
    const veto = await vetarRecibo(casa, recibo.id, { at: '2031-03-01T00:00:00.000Z' })
    assert.equal(veto.result, 'vetoed')
    const entidade = await entidades.entidadeDaCandidata(casa, candidate)
    assert.equal(entidade?.status, 'vetada', 'a entidade da candidata fica vetada')
    assert.equal(entidade.decision.receiptId, recibo.id)
    assert.equal(entidade.decision.origin, 'owner-veto')
    assert.ok(entidade.aliases.some((item) => item.kind === 'receipt' && item.id === recibo.id))
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('V8: candidata vetada não é reforçada nem renasce depois do despejo pelo slice', async () => {
  const casa = await casaTemp('renasce')
  try {
    const { candidate } = await proporMelhoriaOperacional(casa, MELHORIA)
    await vetarRecibo(casa, (await reciboDaCandidata(casa, candidate)).id)

    const reforco = await proporMelhoriaOperacional(casa, MELHORIA)
    assert.equal(reforco.result, 'owner-decision', 'ocorrência nova não reforça a candidata vetada')
    let ciclo = await lerCicloOperacional(casa)
    assert.equal(ciclo.improvementCandidates.find((item) => item.id === candidate.id).occurrences, 1)

    await despejarCandidata(casa, candidate.id)
    const renascida = await proporMelhoriaOperacional(casa, MELHORIA)
    assert.equal(renascida.result, 'owner-decision', 'a candidata despejada não renasce como observing')
    assert.equal(renascida.candidate, null)
    ciclo = await lerCicloOperacional(casa)
    assert.equal(ciclo.improvementCandidates.length, 0)

    // Outra melhoria, sem veto, segue o caminho normal (o veto é por entidade, não geral).
    const outra = await proporMelhoriaOperacional(casa, { ...MELHORIA, statement: 'Outra regra fictícia sem veto.' })
    assert.equal(outra.result, 'observing')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('V8: veto que chega pelo pacote (só o ledger) também segura a candidata', async () => {
  const origem = await casaTemp('pacote-a')
  const destino = await casaTemp('pacote-b')
  try {
    const { candidate } = await proporMelhoriaOperacional(origem, MELHORIA)
    const entityId = entidades.idDaEntidade(entidades.chaveDaCandidata(candidate))
    const recibo = await reciboDaCandidata(origem, candidate, { entityId })
    await vetarRecibo(origem, recibo.id)
    const vetados = (await lerRecibos(origem)).receipts.filter((item) => item.status !== 'active')
    const { store } = unirVetos(null, vetados)
    await mkdir(join(destino, 'learning'), { recursive: true })
    await writeFile(caminhoDosRecibos(destino), `${JSON.stringify(store, null, 2)}\n`, 'utf8')
    const tentativa = await proporMelhoriaOperacional(destino, MELHORIA)
    assert.equal(tentativa.result, 'owner-decision', 'a máquina que recebeu o veto não recria a candidata')
    assert.equal(tentativa.entityId, entityId)
  } finally {
    await rm(origem, { recursive: true, force: true })
    await rm(destino, { recursive: true, force: true })
  }
})

// ----- V27: fila única, estado do dono no registro de entidades -----

test('V27: registro de entidades conhece vetada e rejeitada, e a colisão não apaga o veto', async () => {
  assert.ok(entidades.ESTADOS_ENTIDADE.includes('vetada'))
  assert.ok(entidades.ESTADOS_ENTIDADE.includes('rejeitada'))
  const casa = await casaTemp('estados')
  try {
    const { candidate } = await proporMelhoriaOperacional(casa, MELHORIA)
    await entidades.registrarEntidadeDaCandidata(casa, candidate)
    const caminho = entidades.caminhoDoRegistroEntidades(casa)
    const v1 = await readFile(caminho, 'utf8')
    assert.equal(JSON.parse(v1).schemaVersion, 1, 'sem decisão do dono o arquivo segue legível pela raiz antiga')

    await vetarRecibo(casa, (await reciboDaCandidata(casa, candidate)).id)
    const v2 = JSON.parse(await readFile(caminho, 'utf8'))
    assert.equal(v2.schemaVersion, 2)
    const copias = (await readdir(join(casa, 'learning'))).filter((nome) => /^improvement-entities\.v1-.*\.json$/.test(nome))
    assert.equal(copias.length, 1, 'a migração para v2 deixa a cópia datada do v1 ao lado')
    assert.equal(await readFile(join(casa, 'learning', copias[0]), 'utf8'), v1)

    // Mesma chave com outra candidata (texto com acento e espaço diferentes): ambígua, mas o veto fica.
    await entidades.registrarEntidadeDaCandidata(casa, { ...candidate, id: 'improvement-0e0e0e0e-0000-4000-8000-0000000000e1', statement: `${MELHORIA.statement}  ` })
    const depois = await entidades.entidadeDaCandidata(casa, candidate)
    assert.equal(depois.status, 'vetada')
    assert.equal(depois.decision.priorStatus, 'ambiguous-pending')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('V27: rejeição do dono é estado próprio, com motivo, e segura a candidata', async () => {
  const casa = await casaTemp('rejeita')
  try {
    const { candidate } = await proporMelhoriaOperacional(casa, MELHORIA)
    const entidade = await entidades.registrarEntidadeDaCandidata(casa, candidate)
    await assert.rejects(entidades.rejeitarEntidade(casa, entidade.id, {}), /motivo/)
    const rejeitada = await entidades.rejeitarEntidade(casa, entidade.id, { motivo: 'nao-agrega', at: '2031-03-02T00:00:00.000Z' })
    assert.equal(rejeitada.result, 'rejected')
    assert.equal(rejeitada.entity.status, 'rejeitada')
    assert.equal(rejeitada.entity.decision.origin, 'owner-decision')
    assert.equal(rejeitada.entity.decision.reason, 'nao-agrega')
    assert.equal((await proporMelhoriaOperacional(casa, MELHORIA)).result, 'owner-decision')
    // Veto depois da rejeição não rebaixa nem duplica a decisão do dono.
    const repetida = await entidades.rejeitarEntidade(casa, entidade.id, { motivo: 'nao-agrega' })
    assert.equal(repetida.result, 'already-decided')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ----- V28: recusa de permissão nunca vira procedimento de repetição; vira item de fila -----

const RECUSA = 'Permission for this tool use was denied. Reason: action outside the allowed scope (fixture).'

test('V28: recusa de permissão repetida não gera candidata nem procedimento e vira item de fila com motivo', async () => {
  const casa = await casaTemp('recusa')
  try {
    for (let i = 0; i < 4; i += 1) {
      const resultado = await observador.observarFerramenta(casa, {
        hook_event_name: 'PostToolUseFailure',
        session_id: 's-recusa',
        tool_use_id: `tool-recusa-${i}`,
        tool_name: 'Bash',
        tool_input: { command: 'git push origin main' },
        cwd: 'C:\\projeto-ficticio',
        error: RECUSA
      })
      assert.equal(resultado.improvement, null, `ocorrência ${i + 1}: nenhuma melhoria proposta`)
    }
    const ciclo = await lerCicloOperacional(casa)
    assert.equal(ciclo.improvementCandidates.length, 0, 'nenhuma candidata nasce da recusa')
    assert.equal(ciclo.improvementCandidates.some((item) => /repetir/.test(item.statement)), false)
    const falhas = await lerFalhas(casa)
    assert.equal(falhas.patterns.some((item) => item.status === 'candidate'), false, 'recusa não vira padrão de falha a corrigir')
    const fila = await entidades.lerFilaDeDecisoes(casa)
    assert.equal(fila.length, 1, 'as quatro recusas consolidam num item só')
    assert.equal(fila[0].kind, 'permission-denied')
    assert.equal(fila[0].occurrences, 4)
    assert.equal(fila[0].state, 'pending')
    assert.match(fila[0].reason, /denied/)
    assert.equal(fila[0].toolName, 'Bash')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('V28: o evento PermissionDenied do host vai para a fila e nunca pede nova tentativa', async () => {
  const casa = await casaTemp('evento')
  try {
    const resultado = await observador.observarRecusaDePermissao(casa, {
      hook_event_name: 'PermissionDenied',
      session_id: 's-evento',
      tool_use_id: 'tool-evento-1',
      tool_name: 'Bash',
      tool_input: { command: 'git push origin main' },
      reason: 'denied by the permission policy (fixture)'
    })
    assert.equal(resultado.retry, false)
    assert.equal(resultado.queueItem.kind, 'permission-denied')
    assert.match(resultado.queueItem.reason, /permission policy/)
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.length, 0)
    // A mesma chamada recusada que também chega como falha é o mesmo item e a mesma evidência.
    await observador.observarFerramenta(casa, {
      hook_event_name: 'PostToolUseFailure', session_id: 's-evento', tool_use_id: 'tool-evento-1',
      tool_name: 'Bash', tool_input: { command: 'git push origin main' }, error: RECUSA
    })
    const fila = await entidades.lerFilaDeDecisoes(casa)
    assert.equal(fila.length, 1)
    assert.equal(fila[0].occurrences, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ----- V31 (guarda de regressão): B2 sem concessão vigente não executa -----

test('V31: sem concessão vigente nenhum efeito B2 executa, nem com a proposta de B2 gravada', async () => {
  const casa = await casaTemp('b2')
  try {
    const recurso = 'omni-agent:ramo-isolado'
    const pedido = {
      efeito: { classe: 'B2', operacao: 'arquivo.escrever', fronteiras: [] },
      alvo: { recurso, ambiente: 'casa', maquina: autoridade.maquinaAtual() },
      origem: { ...autoridade.ORIGEM_ROTINA },
      geracao: { tipo: 'job', id: 'job-b2-ficticio', geracao: 1 },
      concessaoCitada: null
    }
    let executou = 0
    const efeito = async () => { executou += 1; return 'nao-deveria-rodar' }
    const vazio = await autoridade.executarEfeitoComAutoridade(casa, { pedido, efeito })
    assert.equal(vazio.efeitoExecutado, false)
    assert.equal(vazio.estado, 'preparado')

    const validade = { de: new Date(Date.now() - 3_600_000).toISOString(), ate: new Date(Date.now() + 3_600_000).toISOString() }
    await autoridade.registrarConcessaoProposta(casa, {
      id: 'proposta-b2-ficticia',
      escopo: { classes: ['B2'], alvos: [{ recurso, operacoes: ['arquivo.escrever'], ambiente: 'casa' }] },
      limite: { quantidadePorCiclo: 1, versoes: [] },
      validade,
      canal: 'sessao-pc-do-dono'
    })
    for (const origem of [autoridade.ORIGEM_ROTINA, autoridade.ORIGEM_DELEGADA, autoridade.ORIGEM_INDETERMINADA]) {
      const r = await autoridade.executarEfeitoComAutoridade(casa, { pedido: { ...pedido, origem: { ...origem } }, efeito })
      assert.equal(r.efeitoExecutado, false, origem.modo)
      assert.equal(r.estado, 'preparado', origem.modo)
    }
    assert.equal(executou, 0, 'o efeito B2 nunca rodou')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ===== Revisão do EN5.10: portão único do dono nos caminhos de artefato, fila sem perda, motivo limpo =====

const ARTEFATO_REGRA = ['contratos', 'operacao', 'regras-aprendidas.json']
const REGRA_PRONTA = Object.freeze({
  category: 'owner-correction',
  destination: 'operational-rule',
  statement: 'Conferir o estado real do artefato antes de anunciar a entrega (fixture do portao).'
})

function gitDoTeste(repo, args) {
  const resultado = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(resultado.status, 0, resultado.stderr || resultado.stdout)
  return resultado.stdout
}

// Repositório canônico fictício. Com `git: true` é um repositório de verdade (caminho isolado).
async function repoCanonico(base, { git = false } = {}) {
  const repo = join(base, 'repo')
  await mkdir(join(repo, ...ARTEFATO_REGRA.slice(0, 2)), { recursive: true })
  await writeFile(join(repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: '1.0.0' })}\n`, 'utf8')
  await writeFile(join(repo, ...ARTEFATO_REGRA), `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`, 'utf8')
  if (git) {
    for (const args of [
      ['init'], ['config', 'user.email', 'omni-tests@example.invalid'], ['config', 'user.name', 'Omni Tests'],
      ['config', 'core.autocrlf', 'false'], ['add', '.'], ['commit', '-m', 'fixture baseline']
    ]) gitDoTeste(repo, args)
  } else {
    await mkdir(join(repo, '.git'), { recursive: true })
  }
  return repo
}

// Candidata `ready` preexistente (duas ocorrências), sem nenhum veto ainda. EN5.11 r2: as duas ocorrências
// trazem o projeto que o produtor real (observarPrompt) manda quando a porta resolve o registro; sem ele a
// lição teria escopo ambíguo e ficaria fora da recuperação.
const PROJETO_DO_PRODUTOR = 'projeto-ficticio-g5'
async function candidataPronta(casa, entrada = REGRA_PRONTA) {
  const comOrigem = { provenance: { projectId: PROJETO_DO_PRODUTOR }, ...entrada }
  await proporMelhoriaOperacional(casa, comOrigem, { at: '2031-04-01T00:00:00.000Z' })
  const pronta = await proporMelhoriaOperacional(casa, comOrigem, { at: '2031-04-01T00:01:00.000Z' })
  assert.equal(pronta.candidate.status, 'ready')
  return pronta.candidate
}

// Veto que chegou só pelo ledger (pacote de outra máquina): nada no registro de entidades.
function documentoDoLedgerVetado(candidate, { comEntidade }) {
  const at = '2031-04-02T00:00:00.000Z'
  return `${JSON.stringify({
    schemaVersion: 1,
    store: { id: 'omni-evolution-receipts', createdAt: at, updatedAt: at },
    receipts: [{
      id: 'receipt-0f0f0f0f-0000-4000-8000-00000000f001',
      kind: 'operational-rule',
      summary: 'recibo vetado em outra maquina (fixture)',
      reason: 'fixture',
      subjectId: candidate.id,
      ...(comEntidade ? { entityId: entidades.idDaEntidade(entidades.chaveDaCandidata(candidate)) } : {}),
      revert: { strategy: 'contract-revert', ref: 'fixture' },
      status: 'vetoed',
      at,
      vetoedAt: at
    }]
  }, null, 2)}\n`
}

async function gravarVetoSoNoLedger(casa, candidate, opcoes) {
  await mkdir(join(casa, 'learning'), { recursive: true })
  await writeFile(caminhoDosRecibos(casa), documentoDoLedgerVetado(candidate, opcoes), 'utf8')
}

function gravarVetoSoNoLedgerSync(casa, candidate, opcoes) {
  mkdirSync(join(casa, 'learning'), { recursive: true })
  writeFileSync(caminhoDosRecibos(casa), documentoDoLedgerVetado(candidate, opcoes), 'utf8')
}

const lerOuNulo = (caminho) => readFile(caminho, 'utf8').catch((erro) => (erro?.code === 'ENOENT' ? null : Promise.reject(erro)))

// O que nenhum caminho de materialização pode mudar quando o dono decidiu: artefato, ciclo, registro.
async function fotoDoEfeito(casa, repo) {
  return {
    artefato: await readFile(join(repo, ...ARTEFATO_REGRA), 'utf8'),
    ciclo: await readFile(caminhoDoCiclo(casa), 'utf8'),
    registro: await lerOuNulo(entidades.caminhoDoRegistroEntidades(casa)),
    trava: existsSync(join(repo, '.git', 'omni-evolution.lock'))
  }
}

// Ramo, worktree e objetos do repositório isolado: o bloqueio vem antes de qualquer um deles.
function fotoDoGit(repo) {
  return {
    refs: gitDoTeste(repo, ['for-each-ref', '--format=%(refname)']).trim(),
    worktrees: gitDoTeste(repo, ['worktree', 'list', '--porcelain']).trim(),
    objetos: gitDoTeste(repo, ['count-objects', '-v']).split('\n').filter((linha) => /^(count|in-pack):/.test(linha)).join('|')
  }
}

test('portao do dono: veto so no ledger segura a materializacao configurada antes de qualquer escrita', async () => {
  const base = await casaTemp('portao-config')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const rota = await candidataPronta(casa, { category: 'owner-correction', destination: 'routing', statement: 'Rota ficticia vetada antes da implementacao.' })
    await gravarVetoSoNoLedger(casa, candidate, { comEntidade: true })
    const ledger = JSON.parse(await readFile(caminhoDosRecibos(casa), 'utf8'))
    ledger.receipts.push({ ...ledger.receipts[0], id: 'receipt-0f0f0f0f-0000-4000-8000-00000000f002', subjectId: rota.id, entityId: entidades.idDaEntidade(entidades.chaveDaCandidata(rota)) })
    await writeFile(caminhoDosRecibos(casa), `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
    const antes = await fotoDoEfeito(casa, repo)

    const resultado = await materializarMelhoriaConfigurada(casa, candidate.id)
    assert.equal(resultado.result, 'owner-decision', 'o veto do ledger segura a candidata ready preexistente')
    assert.equal(resultado.decision.source, 'ledger')
    // Mudança de fonte também para antes de marcar implementation-required (escrita no ciclo).
    const fonte = await materializarMelhoriaConfigurada(casa, rota.id)
    assert.equal(fonte.result, 'owner-decision')
    assert.deepEqual(await fotoDoEfeito(casa, repo), antes, 'nada foi gravado: artefato, ciclo e registro intactos, sem trava')
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === rota.id).status, 'ready')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('portao do dono: a CLI segue o mesmo portao, com veto do pacote sem entityId', async () => {
  const base = await casaTemp('portao-cli')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    const candidate = await candidataPronta(casa)
    await gravarVetoSoNoLedger(casa, candidate, { comEntidade: false })
    const antes = await fotoDoEfeito(casa, repo)
    const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url))
    const run = spawnSync(process.execPath, [cli, 'melhoria-operacional-promover', candidate.id, '--repo', repo], {
      encoding: 'utf8', env: { ...process.env, OMNI_HOME: casa }, windowsHide: true
    })
    assert.equal(run.status, 0, run.stderr)
    const saida = JSON.parse(run.stdout)
    assert.equal(saida.improvement.result, 'owner-decision', 'recibo vetado pelo sujeito (sem entityId) também segura')
    assert.deepEqual(await fotoDoEfeito(casa, repo), antes)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('portao do dono: sem conseguir ler a decisao, a materializacao recusa sem gravar', async () => {
  const base = await casaTemp('portao-ilegivel')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    const candidate = await candidataPronta(casa)
    await mkdir(join(casa, 'learning'), { recursive: true })
    await writeFile(entidades.caminhoDoRegistroEntidades(casa), '{ "schemaVersion": 2, quebrado', 'utf8')
    const antes = await fotoDoEfeito(casa, repo)
    const resultado = await materializarMelhoriaOperacional(casa, candidate.id, repo)
    assert.equal(resultado.result, 'owner-decision-unverified')
    assert.deepEqual(await fotoDoEfeito(casa, repo), antes)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('portao do dono: veto que chega entre a decisao e a gravacao (configurado) e rechecado sob a trava', async () => {
  const base = await casaTemp('portao-corrida')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    const candidate = await candidataPronta(casa)
    const antes = await fotoDoEfeito(casa, repo)
    // Outra materialização segura a trava do repositório: a chamada passa pelo primeiro portão e espera.
    const trava = join(repo, '.git', 'omni-evolution.lock')
    await writeFile(trava, '', 'utf8')
    let terminou = false
    const chamada = materializarMelhoriaOperacional(casa, candidate.id, repo).finally(() => { terminou = true })
    await new Promise((resolver) => setTimeout(resolver, 400))
    assert.equal(terminou, false, 'a chamada ainda espera a trava')
    gravarVetoSoNoLedgerSync(casa, candidate, { comEntidade: true })
    await rm(trava, { force: true })
    const resultado = await chamada
    assert.equal(resultado.result, 'owner-decision', 'o veto concorrente é visto imediatamente antes da escrita')
    const depois = await fotoDoEfeito(casa, repo)
    assert.equal(depois.artefato, antes.artefato, 'o artefato não foi gravado')
    assert.equal(depois.ciclo, antes.ciclo, 'a candidata não foi marcada')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('portao do dono: caminho isolado direto nao cria ramo, objeto nem registro com veto so no ledger', async () => {
  const base = await casaTemp('portao-isolado')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base, { git: true })
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    await gravarVetoSoNoLedger(casa, candidate, { comEntidade: false })
    const antes = { ...(await fotoDoEfeito(casa, repo)), git: fotoDoGit(repo) }
    const commitSha = gitDoTeste(repo, ['rev-parse', 'HEAD']).trim()
    const resultado = await materializarMelhoriaIsolada(casa, candidate.id, { baseline: { commitSha } })
    assert.equal(resultado.result, 'owner-decision')
    assert.deepEqual({ ...(await fotoDoEfeito(casa, repo)), git: fotoDoGit(repo) }, antes, 'sem ramo omni/evolucao, sem objeto, sem worktree, sem registro')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('portao do dono: a manutencao com baseline nao prende job nem captura com veto so no ledger', async () => {
  const base = await casaTemp('portao-manutencao')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base, { git: true })
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    await gravarVetoSoNoLedger(casa, candidate, { comEntidade: true })
    const antes = fotoDoGit(repo)
    const resultado = await materializarMelhoriaComBaselineConfigurada(casa, candidate.id, { at: '2031-04-03T00:00:00.000Z' })
    assert.equal(resultado.result, 'owner-decision')
    assert.deepEqual(fotoDoGit(repo), antes)
    const automacao = await lerOuNulo(join(casa, 'runs', 'operational-improvement-automation.json'))
    const jobs = automacao ? JSON.parse(automacao).jobs ?? [] : []
    assert.equal(jobs.some((job) => job.candidateId === candidate.id), false, 'nenhum job da candidata vetada nasce')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('portao do dono: veto que chega entre a decisao e o commit isolado e rechecado sob a trava', async () => {
  const base = await casaTemp('portao-corrida-isolada')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base, { git: true })
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const antes = fotoDoGit(repo)
    const commitSha = gitDoTeste(repo, ['rev-parse', 'HEAD']).trim()
    let vetou = false
    // O primeiro git roda já sob a trava (a fotografia do checkout): é ali que o veto do pacote chega.
    const git = (root, args, opcoes) => {
      if (!vetou) { vetou = true; gravarVetoSoNoLedgerSync(casa, candidate, { comEntidade: false }) }
      return executarGit(root, args, opcoes)
    }
    const resultado = await materializarMelhoriaIsolada(casa, candidate.id, { baseline: { commitSha }, git })
    assert.equal(vetou, true)
    assert.equal(resultado.result, 'owner-decision')
    assert.deepEqual(fotoDoGit(repo), antes, 'nenhum commit, objeto ou ramo depois do veto concorrente')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

// ----- Fila: o teto nunca some com pendência aberta -----

async function enfileirarDistintos(casa, quantos, { inicio = 0 } = {}) {
  const base = Date.parse('2031-05-01T00:00:00.000Z')
  for (let i = inicio; i < inicio + quantos; i += 1) {
    await entidades.enfileirarItemDaFila(casa, {
      kind: 'permission-denied', signature: `assinatura-ficticia-${i}`, reason: `recusa ficticia ${i}`, toolName: 'Bash', evidenceId: `tool-${i}`
    }, { at: new Date(base + i * 1000).toISOString() })
  }
}

test('fila: mais de 500 pendencias distintas arquivam com trilha e contador, sem perder nenhuma', async () => {
  const casa = await casaTemp('fila-teto')
  try {
    await enfileirarDistintos(casa, 503)
    const fila = await entidades.lerFilaDeDecisoes(casa)
    assert.equal(fila.length, 503, 'as 503 pendências continuam na consulta')
    assert.ok(fila.every((item) => item.state === 'pending'))
    const arquivadas = fila.filter((item) => item.archived)
    assert.deepEqual(arquivadas.map((item) => item.reason), ['recusa ficticia 0', 'recusa ficticia 1', 'recusa ficticia 2'], 'só as mais antigas vão para o arquivo')
    let resumo = await entidades.resumoDaFilaDeDecisoes(casa)
    assert.equal(resumo.pending, 503)
    assert.equal(resumo.active, 500)
    assert.equal(resumo.archived, 3)
    assert.equal(resumo.archivedTotal, 3)
    assert.equal(resumo.trail.filter((item) => item.action === 'archived').length, 3)

    // A mesma recusa de novo traz a arquivada de volta (consolidada), e a mais antiga ativa vai no lugar.
    const volta = await entidades.enfileirarItemDaFila(casa, {
      kind: 'permission-denied', signature: 'assinatura-ficticia-0', reason: 'recusa ficticia 0', toolName: 'Bash', evidenceId: 'tool-0-bis'
    }, { at: '2031-06-01T00:00:00.000Z' })
    assert.equal(volta.result, 'restored')
    assert.equal(volta.item.occurrences, 2)
    resumo = await entidades.resumoDaFilaDeDecisoes(casa)
    assert.equal(resumo.pending, 503)
    assert.equal(resumo.restoredTotal, 1)
    assert.equal(resumo.archivedTotal, 4)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('fila: o teto descarta primeiro o item ja encerrado, com trilha, e nunca a pendencia', async () => {
  const casa = await casaTemp('fila-encerrado')
  try {
    await enfileirarDistintos(casa, 500)
    const [primeiro] = await entidades.lerFilaDeDecisoes(casa)
    await assert.rejects(entidades.encerrarItemDaFila(casa, primeiro.id, {}), /motivo/)
    const encerrado = await entidades.encerrarItemDaFila(casa, primeiro.id, { motivo: 'decidido pelo dono (fixture)', at: '2031-05-02T00:00:00.000Z' })
    assert.equal(encerrado.item.state, 'closed')
    await enfileirarDistintos(casa, 1, { inicio: 500 })
    const fila = await entidades.lerFilaDeDecisoes(casa)
    assert.equal(fila.length, 500, 'as 500 pendências ficam; o encerrado não espera decisão')
    assert.equal(fila.some((item) => item.archived), false, 'nenhuma pendência foi arquivada: saiu o encerrado')
    const resumo = await entidades.resumoDaFilaDeDecisoes(casa)
    assert.equal(resumo.discardedClosedTotal, 1)
    assert.deepEqual(resumo.trail.filter((item) => item.action === 'discarded-closed').map((item) => item.itemId), [primeiro.id])
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ----- Motivo do host sanitizado antes de persistir -----

// Formatos de segredo montados em tempo de execução: nenhum literal com cara de credencial no repositório.
const TOKEN_FALSO = ['gh', 'p_', 'F1XTURE'.repeat(5)].join('')

test('recusa: motivo com segredo, quebras de linha e texto longo nunca vai cru para a fila', async () => {
  const casa = await casaTemp('motivo')
  try {
    // O filtro em si, antes da validação do contrato (que é a segunda linha de defesa).
    const filtrado = entidades.sanitizarTextoLivre(`a\u0007b\r\nc\u2028d ${'y'.repeat(1000)}`, 300)
    assert.ok(filtrado.length <= 300, `o filtro limita o tamanho (${filtrado.length})`)
    assert.match(filtrado, /^a b c d y/, 'o filtro troca controle e quebra de linha por espaço')
    assert.equal(entidades.sanitizarTextoLivre(`x ${TOKEN_FALSO}`, 300), entidades.MOTIVO_REDIGIDO)

    const comSegredo = await observador.observarRecusaDePermissao(casa, {
      hook_event_name: 'PermissionDenied', session_id: 's-motivo', tool_use_id: 'tool-motivo-1', tool_name: 'Bash',
      tool_input: { command: 'git push origin main' },
      reason: `denied (fixture)\nsegunda linha com ${TOKEN_FALSO}\r\nfim`
    })
    assert.equal(comSegredo.queueItem.reason, entidades.MOTIVO_REDIGIDO, 'parece segredo: grava a marcação, não o texto')

    const longo = await observador.observarRecusaDePermissao(casa, {
      hook_event_name: 'PermissionDenied', session_id: 's-motivo', tool_use_id: 'tool-motivo-2', tool_name: 'Write',
      tool_input: { file_path: 'C:\\projeto-ficticio\\a.txt' },
      error: `negado\u0007 pela politica\r\nlinha dois\u001b[31m ${'x'.repeat(900)}`
    })
    const motivo = longo.queueItem.reason
    assert.ok(motivo.length <= 300, `tamanho limitado (${motivo.length})`)
    assert.equal(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(motivo), false, 'sem quebra de linha nem controle')
    assert.match(motivo, /^negado pela politica linha dois/)

    // Direto na fila: qualquer campo livre passa pelo mesmo filtro.
    const direto = await entidades.enfileirarItemDaFila(casa, {
      kind: 'permission-denied', signature: 'assinatura-direta', reason: `token: ${'F1xture'.repeat(3)}`, toolName: `Bash\n${TOKEN_FALSO}`
    })
    assert.equal(direto.item.reason, entidades.MOTIVO_REDIGIDO)
    assert.equal(direto.item.toolName, entidades.MOTIVO_REDIGIDO)
    const bruto = await readFile(entidades.caminhoDoRegistroEntidades(casa), 'utf8')
    assert.equal(bruto.includes(TOKEN_FALSO), false, 'o token falso não está no arquivo')
    assert.equal(bruto.includes('F1xtureF1xture'), false)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ===== EN5.10c: veto do dono que chega com o efeito em voo (depois da rechecagem, durante a gravação) =====
// O gancho `aoEfetuar` roda exatamente entre o efeito (rename, ref) e a rechecagem compensatória; o veto é
// gravado ali, sem sleep de corrida. No caminho isolado o veto entra pelo próprio adaptador Git, logo depois
// do update-ref, ainda dentro do commitarEntradaIsolada.

const travaDoRepo = (repo) => join(repo, '.git', 'omni-evolution.lock')
const RECIBO_SO_NO_REGISTRO = 'receipt-0c0c0c0c-0000-4000-8000-00000000c001'

// Veto confirmado só no registro de entidades (o ledger não muda).
const vetarSoNoRegistro = (casa, candidate) =>
  entidades.vetarEntidadeDoRecibo(casa, { id: RECIBO_SO_NO_REGISTRO, subjectId: candidate.id })

// Veto que chega só pelo ledger, acrescentado ao que já existe (recibo de outra entidade fica).
function acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade, id = 'receipt-0f0f0f0f-0000-4000-8000-00000000f0a1' }) {
  const caminho = caminhoDosRecibos(casa)
  const [veto] = JSON.parse(documentoDoLedgerVetado(candidate, { comEntidade })).receipts
  const atual = existsSync(caminho) ? JSON.parse(readFileSync(caminho, 'utf8')) : JSON.parse(documentoDoLedgerVetado(candidate, { comEntidade }))
  if (atual.receipts.some((item) => item.id === veto.id)) atual.receipts = atual.receipts.filter((item) => item.id !== veto.id)
  atual.receipts.push({ ...veto, id })
  mkdirSync(join(casa, 'learning'), { recursive: true })
  writeFileSync(caminho, `${JSON.stringify(atual, null, 2)}\n`, 'utf8')
}

const caminhoDaRegra = (repo) => join(repo, ...ARTEFATO_REGRA)
const regrasDoArtefato = async (repo) => JSON.parse(await readFile(caminhoDaRegra(repo), 'utf8')).rules
const recibosDaCandidata = async (casa, id) => (await lerRecibos(casa)).receipts.filter((item) => item.subjectId === id)
const sobrasTemporarias = async (repo) => (await readdir(join(repo, ...ARTEFATO_REGRA.slice(0, 2)))).filter((nome) => nome.endsWith('.novo'))
// Contrato do desfazer isolado (revisão do EN5.10c): só a ref volta por CAS; objeto Git nunca é apagado nem o
// reflog reescrito. O objeto do Omni pode seguir como órfão inerte (GC normal); ref e worktree do Omni, nunca.
const refsEWorktrees = (repo) => { const { refs, worktrees } = fotoDoGit(repo); return { refs, worktrees } }
const objetoExiste = (repo, sha) => spawnSync('git', ['cat-file', '-e', sha], { cwd: repo, windowsHide: true }).status === 0
function fsckLimpo(repo) {
  const fsck = spawnSync('git', ['fsck', '--full', '--no-dangling'], { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(fsck.status, 0, `git fsck --full sem erro: ${fsck.stderr || fsck.stdout}`)
}
// Recuperação pendente do desfazer configurado: nada foi regravado, e ela fica visível no registro da entidade
// (caminho e entrada a recuperar) e nas degradações da casa, pela porta que já existe.
async function recuperacaoPendenteVisivel(casa, candidate, resultado) {
  assert.equal(resultado.undo, 'recovery-pending', 'o desfecho do desfazer é recuperação pendente')
  const entidade = await entidades.entidadeDaCandidata(casa, candidate)
  assert.deepEqual(
    { undo: entidade?.effectVeto?.undo, path: entidade?.effectVeto?.path, entryId: entidade?.effectVeto?.entryId },
    { undo: 'recovery-pending', path: ARTEFATO_REGRA.join('/'), entryId: candidate.id },
    'o registro da entidade guarda a recuperação pendente, com o caminho e a entrada')
  const degradacoes = await lerDegradacoes(casa)
  assert.ok(degradacoes.operacoes.some((item) => item.operacao === 'evolucao.desfazer-pendente'),
    'a recuperação pendente aparece nas degradações da casa')
}
const pontaDoRamo = (repo) => spawnSync('git', ['rev-parse', '--verify', '-q', RAMO_EVOLUCAO], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim()
const reflogDoRamo = (repo) => spawnSync('git', ['reflog', 'show', '--format=%H %gs', RAMO_EVOLUCAO], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim()

test('EN5.10c: veto no registro durante o rename (configurado) desfaz o arquivo do Omni e nao promove', async () => {
  const base = await casaTemp('janela-config-registro')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const antes = await fotoDoEfeito(casa, repo)
    let durante = null
    const resultado = await materializarMelhoriaConfigurada(casa, candidate.id, {
      aoEfetuar: async () => {
        durante = { regras: (await regrasDoArtefato(repo)).map((item) => item.id), trava: existsSync(travaDoRepo(repo)) }
        await vetarSoNoRegistro(casa, candidate)
      }
    })
    assert.deepEqual(durante, { regras: [candidate.id], trava: true }, 'o veto chegou com o arquivo já renomeado e a trava do efeito presa')
    const depois = await fotoDoEfeito(casa, repo)
    assert.equal(depois.artefato, antes.artefato, 'o arquivo que o Omni renomeou volta byte a byte ao que era')
    assert.equal(depois.ciclo, antes.ciclo, 'a candidata não é promovida nem marcada')
    assert.equal((await recibosDaCandidata(casa, candidate.id)).length, 0, 'nenhum recibo de incorporação')
    assert.deepEqual(await sobrasTemporarias(repo), [], 'nenhum temporário do Omni fica para trás')
    assert.equal(depois.trava, false)
    const entidade = await entidades.entidadeDaCandidata(casa, candidate)
    assert.equal(entidade.artifact, null, 'nenhum artefato registrado para a entidade vetada')
    assert.equal(entidade.effectVeto?.state, 'vetoed-during-effect', 'o registro diz vetado-durante-o-efeito')
    assert.equal(entidade.effectVeto.undo, 'undone')
    assert.equal(resultado.result, 'owner-decision')
    assert.equal(resultado.effect, 'vetoed-during-effect')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: veto so no ledger durante o rename (configurado) tambem desfaz e nao promove', async () => {
  const base = await casaTemp('janela-config-ledger')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const antes = await fotoDoEfeito(casa, repo)
    let vetou = false
    const resultado = await materializarMelhoriaConfigurada(casa, candidate.id, {
      aoEfetuar: async () => {
        assert.deepEqual((await regrasDoArtefato(repo)).map((item) => item.id), [candidate.id])
        acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: false })
        vetou = true
      }
    })
    assert.equal(vetou, true)
    const depois = await fotoDoEfeito(casa, repo)
    assert.equal(depois.artefato, antes.artefato, 'o veto que veio só pelo ledger também desfaz o arquivo do Omni')
    assert.equal(depois.ciclo, antes.ciclo, 'a candidata não é promovida')
    assert.equal((await recibosDaCandidata(casa, candidate.id)).filter((item) => item.status === 'active').length, 0)
    const entidade = await entidades.entidadeDaCandidata(casa, candidate)
    assert.equal(entidade?.artifact ?? null, null)
    assert.equal(entidade?.effectVeto?.state, 'vetoed-during-effect', 'o registro diz vetado-durante-o-efeito (veto do ledger)')
    assert.equal(resultado.result, 'owner-decision')
    assert.equal(resultado.decision?.source, 'ledger')
    assert.equal(resultado.effect, 'vetoed-during-effect')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: veto durante o commitarEntradaIsolada nao deixa ref nem worktree do Omni e nao registra o artefato', async () => {
  const base = await casaTemp('janela-isolada')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base, { git: true })
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const antes = { git: fotoDoGit(repo), ciclo: await readFile(caminhoDoCiclo(casa), 'utf8') }
    const commitSha = gitDoTeste(repo, ['rev-parse', 'HEAD']).trim()
    let durante = null
    // O veto do pacote chega logo depois do update-ref, ainda dentro do commitarEntradaIsolada.
    const git = (root, args, opcoes) => {
      const resultado = executarGit(root, args, opcoes)
      if (!durante && args[0] === 'update-ref' && args.includes(RAMO_EVOLUCAO) && resultado.status === 0) {
        durante = { ponta: pontaDoRamo(repo) }
        acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: false })
      }
      return resultado
    }
    const resultado = await materializarMelhoriaIsolada(casa, candidate.id, { baseline: { commitSha }, git })
    assert.match(durante?.ponta ?? '', /^[a-f0-9]{40}$/, 'o veto chegou com a ref do Omni já criada')
    assert.deepEqual(refsEWorktrees(repo), { refs: antes.git.refs, worktrees: antes.git.worktrees }, 'não sobra ref nem worktree do Omni')
    assert.equal(pontaDoRamo(repo), '', 'o ramo do Omni, que não existia, foi apagado por CAS')
    fsckLimpo(repo)
    const entidade = await entidades.entidadeDaCandidata(casa, candidate)
    assert.equal(entidade.artifact, null, 'o artefato da entidade vetada não é registrado')
    assert.equal(entidade.effectVeto?.state, 'vetoed-during-effect', 'o registro diz vetado-durante-o-efeito (caminho isolado)')
    assert.equal(await readFile(caminhoDoCiclo(casa), 'utf8'), antes.ciclo, 'a candidata não é promovida')
    assert.equal(resultado.result, 'owner-decision')
    assert.equal(resultado.effect, 'vetoed-during-effect')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: na manutencao, veto durante o efeito desfaz a ref e tira o job da fila serial sem nova tentativa', async () => {
  const base = await casaTemp('janela-manutencao')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base, { git: true })
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const antes = fotoDoGit(repo)
    let durante = null
    const resultado = await materializarMelhoriaComBaselineConfigurada(casa, candidate.id, {
      at: '2031-04-03T00:00:00.000Z',
      aoEfetuar: async ({ commit }) => {
        durante = { esperado: commit.commitSha, ponta: pontaDoRamo(repo) }
        await vetarSoNoRegistro(casa, candidate)
      }
    })
    assert.equal(durante?.ponta, durante?.esperado, 'o veto chegou com a ref do Omni já movida')
    assert.deepEqual(refsEWorktrees(repo), { refs: antes.refs, worktrees: antes.worktrees }, 'a ref do Omni desfeita, sem worktree')
    fsckLimpo(repo)
    assert.equal((await entidades.entidadeDaCandidata(casa, candidate)).artifact, null)
    const job = (await lerAutomacaoMelhorias(casa)).jobs.find((item) => item.candidateId === candidate.id)
    assert.equal(job?.state, 'prepared-awaiting-owner', 'o job sai da fila serial esperando o dono, sem nova tentativa')
    assert.equal(job.retryAt, null)
    assert.equal(resultado.result, 'owner-decision')
    assert.equal(resultado.effect, 'vetoed-during-effect')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: o veto gravado enquanto o efeito segura a trava termina sem esperar por ela', async () => {
  const base = await casaTemp('janela-sem-espera')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const recibo = await reciboDaCandidata(casa, candidate)
    const antes = await fotoDoEfeito(casa, repo)
    let durante = null
    const resultado = await materializarMelhoriaConfigurada(casa, candidate.id, {
      aoEfetuar: async () => {
        const travaPresa = existsSync(travaDoRepo(repo))
        // O efeito só continua quando o veto termina: se o veto esperasse a trava do efeito, nunca terminaria.
        const veto = await vetarRecibo(casa, recibo.id).catch((erro) => ({ result: 'falhou', erro: erro?.message }))
        durante = { travaPresa, veto: veto.result, entidade: veto.entidade?.result ?? null, travaAinda: existsSync(travaDoRepo(repo)) }
      }
    })
    assert.deepEqual(durante, { travaPresa: true, veto: 'vetoed', entidade: 'linked', travaAinda: true },
      'o veto gravou no ledger e ligou a entidade com a trava do efeito presa')
    assert.equal((await fotoDoEfeito(casa, repo)).artefato, antes.artefato, 'e o efeito em voo foi desfeito')
    assert.equal(resultado.result, 'owner-decision')
    assert.equal(resultado.effect, 'vetoed-during-effect')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: desfazer no caminho isolado nao toca ramo, ref nem objeto de outra entidade ou de terceiro', async () => {
  const base = await casaTemp('janela-terceiro-isolado')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base, { git: true })
    await configurarRepositorioCanonico(casa, repo)
    const commitSha = gitDoTeste(repo, ['rev-parse', 'HEAD']).trim()
    const outra = await candidataPronta(casa, { ...REGRA_PRONTA, statement: 'Regra ficticia de outra entidade, ja no ramo isolado.' })
    assert.equal((await materializarMelhoriaIsolada(casa, outra.id, { baseline: { commitSha } })).result, 'materialized-pending-release')
    await writeFile(join(base, 'terceiro.txt'), 'objeto de terceiro (fixture)\n', 'utf8')
    const blobDoTerceiro = gitDoTeste(repo, ['hash-object', '-w', join(base, 'terceiro.txt')]).trim()
    gitDoTeste(repo, ['update-ref', 'refs/heads/terceiro', commitSha])
    const candidate = await candidataPronta(casa)
    const antes = {
      git: fotoDoGit(repo),
      ponta: pontaDoRamo(repo),
      reflog: reflogDoRamo(repo),
      artefatoDaOutra: (await entidades.entidadeDaCandidata(casa, outra)).artifact
    }
    let blobDuranteOEfeito = null
    let doOmni = null
    const resultado = await materializarMelhoriaIsolada(casa, candidate.id, {
      baseline: { commitSha },
      aoEfetuar: async ({ commit }) => {
        doOmni = commit
        assert.equal(commit.previousRef, antes.ponta, 'o commit do Omni foi em cima do da outra entidade')
        // Um terceiro grava um objeto com o efeito do Omni em voo; o desfazer não pode levá-lo junto.
        await writeFile(join(base, 'terceiro-em-voo.txt'), 'objeto de terceiro gravado durante o efeito (fixture)\n', 'utf8')
        blobDuranteOEfeito = gitDoTeste(repo, ['hash-object', '-w', join(base, 'terceiro-em-voo.txt')]).trim()
        acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: true })
      }
    })
    assert.equal(pontaDoRamo(repo), antes.ponta, 'o ramo volta ao commit da outra entidade (CAS), não é apagado')
    const depois = fotoDoGit(repo)
    assert.deepEqual({ refs: depois.refs, worktrees: depois.worktrees }, { refs: antes.git.refs, worktrees: antes.git.worktrees }, 'refs (a do terceiro inclusive) e worktrees como antes')
    // O reflog não é reescrito: os passos anteriores ficam intactos e os dois do Omni (o commit e a volta por
    // CAS) ficam no topo, como registro do que aconteceu.
    const reflog = reflogDoRamo(repo)
    assert.ok(reflog.endsWith(antes.reflog), 'os passos anteriores do reflog ficam como estavam')
    const [volta, ida] = reflog.split(/\r?\n/)
    assert.deepEqual([volta?.split(' ')[0], ida?.split(' ')[0]], [antes.ponta, doOmni.commitSha], 'nenhum passo do reflog é apagado: a ida e a volta do Omni ficam no topo')
    assert.equal(objetoExiste(repo, blobDuranteOEfeito), true, 'o objeto que o terceiro gravou em voo fica')
    assert.equal(objetoExiste(repo, blobDoTerceiro), true, 'o objeto anterior do terceiro fica')
    fsckLimpo(repo)
    assert.deepEqual((await entidades.entidadeDaCandidata(casa, outra)).artifact, antes.artefatoDaOutra, 'o artefato da outra entidade fica intacto')
    assert.equal((await entidades.entidadeDaCandidata(casa, candidate)).artifact, null)
    assert.equal(resultado.result, 'owner-decision')
    assert.equal(resultado.effect, 'vetoed-during-effect')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: ref de terceiro criada em voo para o commit do Omni continua integra depois do veto', async () => {
  const base = await casaTemp('janela-ref-terceiro')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base, { git: true })
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const commitSha = gitDoTeste(repo, ['rev-parse', 'HEAD']).trim()
    const worktreesAntes = fotoDoGit(repo).worktrees
    let doOmni = null
    const resultado = await materializarMelhoriaIsolada(casa, candidate.id, {
      baseline: { commitSha },
      aoEfetuar: async ({ commit }) => {
        // Com o efeito em voo, um terceiro passa a referenciar o commit do Omni (sem tocar o ramo do Omni) e o
        // veto chega pelo pacote. A cópia exclusiva dos objetos não enxerga esse uso: só o Git sabe dele.
        doOmni = { commitSha: commit.commitSha, tree: gitDoTeste(repo, ['rev-parse', `${commit.commitSha}^{tree}`]).trim(), blob: commit.blobSha }
        gitDoTeste(repo, ['update-ref', 'refs/heads/terceiro', commit.commitSha])
        acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: false })
      }
    })
    assert.equal(resultado.effect, 'vetoed-during-effect')
    assert.equal(objetoExiste(repo, doOmni.commitSha), true, 'o commit que a ref do terceiro aponta continua no repositório')
    assert.equal(objetoExiste(repo, doOmni.tree), true, 'a árvore do commit do terceiro continua no repositório')
    assert.equal(objetoExiste(repo, doOmni.blob), true, 'o blob do commit do terceiro continua no repositório')
    fsckLimpo(repo)
    assert.equal(gitDoTeste(repo, ['rev-parse', 'refs/heads/terceiro']).trim(), doOmni.commitSha, 'a ref do terceiro segue onde ele a pôs')
    assert.equal(pontaDoRamo(repo), '', 'o ramo do Omni, que não existia, foi apagado por CAS')
    assert.equal(fotoDoGit(repo).worktrees, worktreesAntes, 'nenhuma worktree do Omni')
    assert.equal((await entidades.entidadeDaCandidata(casa, candidate)).artifact, null, 'o artefato da entidade vetada não é registrado')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: terceiro que move o proprio ramo do Omni com o efeito em voo nao e atropelado pelo desfazer (CAS)', async () => {
  const base = await casaTemp('janela-ramo-movido')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base, { git: true })
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const commitSha = gitDoTeste(repo, ['rev-parse', 'HEAD']).trim()
    // O ramo do Omni já existe (aponta para a base): o desfazer teria um "anterior" para onde voltar.
    gitDoTeste(repo, ['update-ref', RAMO_EVOLUCAO, commitSha])
    const doTerceiro = gitDoTeste(repo, ['commit-tree', `${commitSha}^{tree}`, '-p', commitSha, '-m', 'commit de terceiro (fixture)']).trim()
    const resultado = await materializarMelhoriaIsolada(casa, candidate.id, {
      baseline: { commitSha },
      aoEfetuar: async () => {
        // Com o efeito em voo, um terceiro move o próprio ramo do Omni para um commit dele, e o veto chega.
        gitDoTeste(repo, ['update-ref', RAMO_EVOLUCAO, doTerceiro])
        acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: false })
      }
    })
    assert.equal(resultado.effect, 'vetoed-during-effect')
    assert.equal(pontaDoRamo(repo), doTerceiro, 'o ramo fica onde o terceiro o pôs: o desfazer não volta por cima dele')
    assert.equal(resultado.undo, 'kept-foreign-move', 'o desfecho diz que a ref foi movida por outro')
    fsckLimpo(repo)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: dono edita o mesmo arquivo com o efeito em voo: nada e regravado e a recuperacao fica pendente e visivel', async () => {
  const base = await casaTemp('janela-terceiro-config')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    await configurarRepositorioCanonico(casa, repo)
    const outra = await candidataPronta(casa, { ...REGRA_PRONTA, statement: 'Regra ficticia de outra entidade, ja materializada no arquivo.' })
    assert.equal((await materializarMelhoriaConfigurada(casa, outra.id)).result, 'materialized-pending-release')
    const [regraDaOutra] = await regrasDoArtefato(repo)
    const candidate = await candidataPronta(casa)
    const regraDoDono = { id: 'regra-do-dono-ficticia', destination: 'operational-rule', text: 'Regra que o dono escreveu a mao (fixture).', status: 'active' }
    let deixado = null
    const resultado = await materializarMelhoriaConfigurada(casa, candidate.id, {
      aoEfetuar: async () => {
        // O dono edita o mesmo arquivo à mão com o efeito em voo, e o veto chega pelo ledger.
        const documento = JSON.parse(await readFile(caminhoDaRegra(repo), 'utf8'))
        documento.rules.push(regraDoDono)
        deixado = `${JSON.stringify(documento, null, 2)}\n`
        await writeFile(caminhoDaRegra(repo), deixado, 'utf8')
        acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: true })
      }
    })
    assert.equal(await readFile(caminhoDaRegra(repo), 'utf8'), deixado, 'o arquivo fica exatamente como o dono deixou: nada é regravado')
    const regras = await regrasDoArtefato(repo)
    assert.deepEqual(regras[0], regraDaOutra, 'a entrada da outra entidade fica intacta')
    assert.deepEqual(await sobrasTemporarias(repo), [], 'nenhum temporário do Omni fica para trás')
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === outra.id).status, 'materialized-pending-release')
    assert.equal(resultado.result, 'owner-decision')
    assert.equal(resultado.effect, 'vetoed-during-effect')
    await recuperacaoPendenteVisivel(casa, candidate, resultado)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: edicao concorrente entre a leitura e o rename do desfazer sobrevive e a recuperacao fica pendente', async () => {
  const base = await casaTemp('janela-edicao-no-desfazer')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    const regraDoDono = { id: 'regra-do-dono-no-desfazer', destination: 'operational-rule', text: 'Edicao do dono no meio do desfazer (fixture).', status: 'active' }
    let deixado = null
    const resultado = await materializarMelhoriaConfigurada(casa, candidate.id, {
      aoEfetuar: () => vetarSoNoRegistro(casa, candidate),
      // O gancho roda depois que o desfazer leu o arquivo (idêntico ao que o Omni escreveu) e antes do rename.
      aoDesfazer: async () => {
        const documento = JSON.parse(await readFile(caminhoDaRegra(repo), 'utf8'))
        documento.rules.push(regraDoDono)
        deixado = `${JSON.stringify(documento, null, 2)}\n`
        await writeFile(caminhoDaRegra(repo), deixado, 'utf8')
      }
    })
    assert.ok(deixado, 'o gancho do desfazer rodou')
    assert.equal(await readFile(caminhoDaRegra(repo), 'utf8'), deixado, 'a edição concorrente do dono sobrevive ao desfazer')
    assert.deepEqual(await sobrasTemporarias(repo), [], 'nenhum temporário do Omni fica para trás')
    assert.equal(resultado.result, 'owner-decision')
    await recuperacaoPendenteVisivel(casa, candidate, resultado)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('EN5.10c: se o dono editou a propria entrada do Omni com o efeito em voo, o desfazer nao a apaga', async () => {
  const base = await casaTemp('janela-edicao-da-entrada')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    await configurarRepositorioCanonico(casa, repo)
    const candidate = await candidataPronta(casa)
    let editada = null
    const resultado = await materializarMelhoriaConfigurada(casa, candidate.id, {
      aoEfetuar: async () => {
        // O dono corrige à mão a entrada que o Omni acabou de gravar (mesmo id, conteúdo dele), e o veto chega.
        const documento = JSON.parse(await readFile(caminhoDaRegra(repo), 'utf8'))
        const entrada = documento.rules.find((item) => item.id === candidate.id)
        entrada.ownerNote = 'ajuste manual do dono (fixture)'
        editada = structuredClone(entrada)
        await writeFile(caminhoDaRegra(repo), `${JSON.stringify(documento, null, 2)}\n`, 'utf8')
        acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: true })
      }
    })
    const regras = await regrasDoArtefato(repo)
    assert.deepEqual(regras, [editada], 'a entrada que o dono editou fica como ele deixou')
    assert.equal(resultado.result, 'owner-decision')
    await recuperacaoPendenteVisivel(casa, candidate, resultado)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

// ===== EN5.11: lição operacional de candidata vetada não fica ativa =====

const PROCEDIMENTO = Object.freeze({
  category: 'owner-correction',
  destination: 'procedure',
  statement: 'Ler de volta o estado instalado antes de anunciar a entrega pronta (fixture EN5.11).'
})
const licaoAtiva = (memoria, statement) => memoria.confirmed.find((item) => item.text.includes(statement)) ?? null

test('EN5.11: a ativacao nao liga a licao de candidata vetada (registro ou so ledger) e segue com a livre', async () => {
  const casa = await casaTemp('licao-nova')
  try {
    const vetada = await candidataPronta(casa, PROCEDIMENTO)
    const soLedger = await candidataPronta(casa, { ...PROCEDIMENTO, statement: 'Procedimento ficticio vetado so pelo pacote de outra maquina (EN5.11).' })
    const livre = await candidataPronta(casa, { ...PROCEDIMENTO, statement: 'Procedimento ficticio sem veto, que segue aprendendo (EN5.11).' })
    await vetarSoNoRegistro(casa, vetada)
    acrescentarVetoNoLedgerSync(casa, soLedger, { comEntidade: false })
    const ativacao = await ativarAprendizadosOperacionais(casa, { at: '2031-04-04T00:00:00.000Z' })
    const memoria = await lerMemoria(casa)
    assert.equal(licaoAtiva(memoria, vetada.statement), null, 'a lição da candidata vetada no registro não fica ativa')
    assert.equal(licaoAtiva(memoria, soLedger.statement), null, 'a lição da candidata vetada só no ledger não fica ativa')
    assert.ok(licaoAtiva(memoria, livre.statement), 'a candidata sem veto aprende normalmente')
    assert.deepEqual(ativacao.memoryIds, [licaoAtiva(memoria, livre.statement).id])
    const jobs = (await lerAutomacaoMelhorias(casa)).jobs
    assert.equal(jobs.some((job) => [vetada.id, soLedger.id].includes(job.candidateId)), false, 'nenhum job nasce da lição vetada')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.11: licao ja ativa antes do veto sai de uso na proxima ativacao', async () => {
  const casa = await casaTemp('licao-antiga')
  try {
    const candidate = await candidataPronta(casa, PROCEDIMENTO)
    const primeira = await ativarAprendizadosOperacionais(casa, { at: '2031-04-04T00:00:00.000Z' })
    assert.equal(primeira.memoryIds.length, 1)
    const [memoryId] = primeira.memoryIds
    assert.ok(licaoAtiva(await lerMemoria(casa), PROCEDIMENTO.statement))
    await vetarSoNoRegistro(casa, candidate)
    await ativarAprendizadosOperacionais(casa, { at: '2031-04-04T00:05:00.000Z' })
    const memoria = await lerMemoria(casa)
    assert.equal(licaoAtiva(memoria, PROCEDIMENTO.statement), null, 'a lição da candidata vetada deixa de estar ativa')
    assert.ok(memoria.archive.some((item) => item.memoryId === memoryId && item.action === 'obsolete'), 'vai para o arquivo com trilha')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.11: o veto nao retira a memoria do dono que coincide com o texto da licao', async () => {
  const casa = await casaTemp('licao-do-dono')
  try {
    const candidate = await candidataPronta(casa, PROCEDIMENTO)
    const texto = `Lição operacional observada: ${PROCEDIMENTO.statement} Aplicar conforme a tarefa e as preferências atuais do proprietário; não amplia autorização.`
    // EN5.11 r2: a memória do dono coincide no texto e no escopo da lição (o projeto do produtor).
    const doDono = await lembrarExplicitamente(casa, texto, 'semantic', { type: 'project', id: PROJETO_DO_PRODUTOR })
    const ativacao = await ativarAprendizadosOperacionais(casa, { at: '2031-04-04T00:00:00.000Z' })
    assert.deepEqual(ativacao.memoryIds, [doDono.memory.id], 'a lição caiu na memória que o dono já tinha')
    await vetarSoNoRegistro(casa, candidate)
    await ativarAprendizadosOperacionais(casa, { at: '2031-04-04T00:05:00.000Z' })
    const memoria = await lerMemoria(casa)
    assert.equal(licaoAtiva(memoria, PROCEDIMENTO.statement)?.id, doDono.memory.id, 'a memória do dono continua ativa')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ===== EN5.11 (revisão): veto concorrente com a ativação da lição =====
// O gancho `aoAtivar` roda nos pontos exatos (antes do efeito, depois do efeito e depois do job e do registro da
// lição); o veto é gravado ali, sem sleep. A retirada que falha não pode sumir num catch.

const AT_LICAO = '2031-04-04T00:00:00.000Z'
const LOTE = Object.freeze([
  'Conferir o recibo instalado antes de anunciar a entrega ao dono (fixture EN5.11 lote A).',
  'Rodar a bateria focal depois de mexer no registro de entidades (fixture EN5.11 lote B).',
  'Guardar copia datada do arquivo de ambiente antes de editar (fixture EN5.11 lote C).'
])
const VETOS_DA_LICAO = Object.freeze({
  registro: (casa, candidate) => vetarSoNoRegistro(casa, candidate),
  ledger: async (casa, candidate) => acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: false })
})
const jobDaCandidata = async (casa, candidate) => (await lerAutomacaoMelhorias(casa)).jobs.find((job) => job.candidateId === candidate.id) ?? null
const licaoNoArquivo = (memoria, statement) => memoria.archive.some((item) => item.snapshot?.text?.includes(statement))
const falhaDeRetirada = async () => { throw new Error('trava da memoria ocupada (fixture)') }
const retiradaNaoEngolida = (erro) => {
  assert.equal(erro?.code, 'lesson-retirement-failed', 'a falha da retirada vira erro visível com código próprio')
  assert.match(erro.message, /retirada da lição vetada falhou/i)
  return true
}

for (const [origem, vetar] of Object.entries(VETOS_DA_LICAO)) {
  test(`EN5.11: veto (${origem}) entre a leitura da decisao e a ativacao nao deixa licao nem job ativos`, async () => {
    const casa = await casaTemp(`licao-concorrente-${origem}`)
    try {
      const candidate = await candidataPronta(casa, PROCEDIMENTO)
      let vetou = false
      const ativacao = await ativarAprendizadosOperacionais(casa, {
        at: AT_LICAO,
        aoAtivar: async ({ stage }) => {
          if (stage !== 'before-effect' || vetou) return
          await vetar(casa, candidate)
          vetou = true
        }
      })
      assert.equal(vetou, true, 'o veto chegou entre a leitura da decisão e o efeito')
      const memoria = await lerMemoria(casa)
      assert.equal(licaoAtiva(memoria, PROCEDIMENTO.statement), null, 'a lição da candidata vetada não fica ativa')
      assert.deepEqual(ativacao.memoryIds, [], 'nenhuma lição é anunciada como aprendida')
      assert.equal(await jobDaCandidata(casa, candidate), null, 'nenhum job fica para a candidata vetada')
      assert.equal((await entidades.entidadeDaCandidata(casa, candidate))?.lesson ?? null, null,
        'a lição da vetada nem chega a ser anotada na entidade: a rechecagem logo depois do efeito a segura')
    } finally {
      await rm(casa, { recursive: true, force: true })
    }
  })

  test(`EN5.11: veto (${origem}) no meio de varias candidatas: anteriores e seguintes seguem, a vetada nunca liga`, async () => {
    const casa = await casaTemp(`licao-lote-${origem}`)
    try {
      const criadas = []
      for (const statement of LOTE) criadas.push(await candidataPronta(casa, { ...PROCEDIMENTO, statement }))
      const ordem = (await lerCicloOperacional(casa)).improvementCandidates
        .map((item) => criadas.find((criada) => criada.id === item.id)).filter(Boolean)
      assert.equal(ordem.length, 3)
      const [primeira, meio, ultima] = ordem
      let vetou = false
      const ativacao = await ativarAprendizadosOperacionais(casa, {
        at: AT_LICAO,
        // O veto da do meio chega com a primeira já gravada (depois do efeito dela), antes de a do meio ser lida.
        aoAtivar: async ({ stage, candidate }) => {
          if (stage !== 'after-effect' || candidate?.id !== primeira.id || vetou) return
          await vetar(casa, meio)
          vetou = true
        }
      })
      assert.equal(vetou, true)
      const memoria = await lerMemoria(casa)
      assert.equal(licaoAtiva(memoria, meio.statement), null, 'a lição da vetada não fica ativa')
      assert.equal(licaoNoArquivo(memoria, meio.statement), false,
        'a lição da vetada nunca chega a ser gravada: a decisão é relida fresca imediatamente antes do efeito')
      assert.ok(licaoAtiva(memoria, primeira.statement), 'a anterior segue aprendida')
      assert.ok(licaoAtiva(memoria, ultima.statement), 'a seguinte segue aprendida')
      assert.deepEqual(ativacao.memoryIds, [licaoAtiva(memoria, primeira.statement).id, licaoAtiva(memoria, ultima.statement).id])
      assert.ok(await jobDaCandidata(casa, primeira), 'a anterior ganha o job')
      assert.ok(await jobDaCandidata(casa, ultima), 'a seguinte ganha o job')
      assert.equal(await jobDaCandidata(casa, meio), null, 'a vetada não ganha job')
    } finally {
      await rm(casa, { recursive: true, force: true })
    }
  })
}

test('EN5.11: veto depois do job e do registro da licao retira a licao e o job criado para a vetada', async () => {
  const casa = await casaTemp('licao-pos-registro')
  try {
    const candidate = await candidataPronta(casa, PROCEDIMENTO)
    let vetou = false
    const ativacao = await ativarAprendizadosOperacionais(casa, {
      at: AT_LICAO,
      aoAtivar: async ({ stage }) => {
        if (stage !== 'after-record' || vetou) return
        assert.ok(await jobDaCandidata(casa, candidate), 'o job já estava gravado quando o veto chegou')
        await vetarSoNoRegistro(casa, candidate)
        vetou = true
      }
    })
    assert.equal(vetou, true)
    const memoria = await lerMemoria(casa)
    assert.equal(licaoAtiva(memoria, PROCEDIMENTO.statement), null, 'a lição gravada antes do veto sai de uso')
    assert.ok(memoria.archive.some((item) => item.action === 'obsolete' && item.snapshot?.text?.includes(PROCEDIMENTO.statement)), 'com trilha no arquivo')
    assert.equal(await jobDaCandidata(casa, candidate), null, 'o job criado para a candidata vetada é retirado')
    assert.deepEqual(ativacao.memoryIds, [], 'a lição retirada não é anunciada como aprendida')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.11: licao gravada sem lessonMemoryId na entidade sai de uso pela referencia da licao', async () => {
  const casa = await casaTemp('licao-sem-id')
  try {
    const candidate = await candidataPronta(casa, PROCEDIMENTO)
    // A lição foi gravada sem passar pela ativação (ou a anotação na entidade se perdeu): a entidade não sabe o id.
    const recibo = await aprendizado.aprenderMelhoria(casa, candidate)
    assert.ok(recibo?.memoryId)
    await vetarSoNoRegistro(casa, candidate)
    assert.equal((await entidades.entidadeDaCandidata(casa, candidate)).lesson ?? null, null, 'a entidade não guarda a lição')
    await ativarAprendizadosOperacionais(casa, { at: AT_LICAO })
    const memoria = await lerMemoria(casa)
    assert.equal(licaoAtiva(memoria, PROCEDIMENTO.statement), null, 'a lição achada pela fonte atribuída e pela referência sai de uso')
    assert.ok(memoria.archive.some((item) => item.memoryId === recibo.memoryId && item.action === 'obsolete'))
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.11: retirada que falha depois do efeito nao fica engolida: erro visivel, degradacao e nenhum job da vetada', async () => {
  const casa = await casaTemp('licao-retirada-falha')
  try {
    const candidate = await candidataPronta(casa, PROCEDIMENTO)
    let vetou = false
    await assert.rejects(ativarAprendizadosOperacionais(casa, {
      at: AT_LICAO,
      aoAtivar: async ({ stage }) => {
        if (stage !== 'after-effect' || vetou) return
        await vetarSoNoRegistro(casa, candidate)
        vetou = true
      },
      retirarLicao: falhaDeRetirada
    }), retiradaNaoEngolida)
    assert.equal(vetou, true)
    const degradacoes = await lerDegradacoes(casa)
    assert.ok(degradacoes.operacoes.some((item) => item.operacao === 'aprendizado.retirada-licao-vetada'),
      'a falha da retirada fica registrada nas degradações da casa')
    assert.equal(await jobDaCandidata(casa, candidate), null, 'a vetada não ganha job, mesmo com a retirada falhando')
    // Com a porta de volta, a próxima ativação retira a lição que ficou.
    await ativarAprendizadosOperacionais(casa, { at: '2031-04-04T00:05:00.000Z' })
    assert.equal(licaoAtiva(await lerMemoria(casa), PROCEDIMENTO.statement), null, 'a próxima ativação completa a retirada')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('EN5.11: retirada que falha da licao ja ativa antes do veto nao fica engolida', async () => {
  const casa = await casaTemp('licao-antiga-retirada-falha')
  try {
    const candidate = await candidataPronta(casa, PROCEDIMENTO)
    assert.equal((await ativarAprendizadosOperacionais(casa, { at: AT_LICAO })).memoryIds.length, 1)
    await vetarSoNoRegistro(casa, candidate)
    await assert.rejects(ativarAprendizadosOperacionais(casa, { at: '2031-04-04T00:05:00.000Z', retirarLicao: falhaDeRetirada }), retiradaNaoEngolida)
    const degradacoes = await lerDegradacoes(casa)
    assert.ok(degradacoes.operacoes.some((item) => item.operacao === 'aprendizado.retirada-licao-vetada'),
      'a falha da retirada fica registrada nas degradações da casa')
    await ativarAprendizadosOperacionais(casa, { at: '2031-04-04T00:10:00.000Z' })
    assert.equal(licaoAtiva(await lerMemoria(casa), PROCEDIMENTO.statement), null, 'a próxima ativação completa a retirada')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ===== G5 gate de recuperacao (revisão do EN5.11): o turno não consome a lição da entidade vetada =====
// Entre o veto e a próxima ativação, a memória atribuída (runtime-attributed-learning-v1) ainda existe. O
// contexto do turno é lido IMEDIATAMENTE depois do veto, sem nova ativação, e a asserção é sobre o texto
// composto, com um marcador único na lição.

const LICAO_VETADA = Object.freeze({
  category: 'owner-correction',
  destination: 'procedure',
  statement: 'Conferir o painel quasar vetado antes de anunciar a entrega do relatorio (fixture G5).'
})
const LICAO_LIVRE = Object.freeze({
  category: 'owner-correction',
  destination: 'procedure',
  statement: 'Conferir o painel quasar livre antes de anunciar a entrega do relatorio (fixture G5).'
})
const MARCADOR_VETADA = /quasar vetado/
const MARCADOR_LIVRE = /quasar livre/
const INTENCAO_G5 = 'conferir o painel quasar antes de anunciar a entrega do relatorio'
const PROJETO_G5 = PROJETO_DO_PRODUTOR
const textoDaLicao = (statement) =>
  `Lição operacional observada: ${statement} Aplicar conforme a tarefa e as preferências atuais do proprietário; não amplia autorização.`
const contextoDoTurno = (casa) => montarContexto(casa, { intent: INTENCAO_G5, projectId: PROJETO_G5 })
const textoDoTurno = async (casa) => {
  const contexto = await contextoDoTurno(casa)
  return `${contexto.projections.fast.text}\n${contexto.projections.deep.text}`
}
const ocorrencias = (texto, padrao) => texto.split(padrao).length - 1

for (const [origem, vetar] of Object.entries({
  registro: (casa, candidate) => vetarSoNoRegistro(casa, candidate),
  'so o ledger': async (casa, candidate) => acrescentarVetoNoLedgerSync(casa, candidate, { comEntidade: false })
})) {
  test(`G5 gate de recuperacao: veto (${origem}) e o contexto lido logo depois, sem nova ativacao, nao serve a licao`, async () => {
    const casa = await casaTemp(`g5-contexto-${origem.replace(/\s+/g, '-')}`)
    try {
      const candidate = await candidataPronta(casa, LICAO_VETADA)
      assert.equal((await ativarAprendizadosOperacionais(casa, { at: AT_LICAO })).memoryIds.length, 1)
      assert.match(await textoDoTurno(casa), MARCADOR_VETADA, 'antes do veto a lição chega ao texto do turno (a fixture alcança o texto)')
      await vetar(casa, candidate)
      const texto = await textoDoTurno(casa)
      assert.doesNotMatch(texto, MARCADOR_VETADA, `a lição da entidade vetada (${origem}) não aparece no texto do turno`)
      assert.ok(licaoAtiva(await lerMemoria(casa), LICAO_VETADA.statement),
        'sem nova ativação a lição ainda está na memória: a janela existe e quem segura é o gate do contexto')
    } finally {
      await rm(casa, { recursive: true, force: true })
    }
  })
}

test('G5 gate de recuperacao pelo hook integrado: o UserPromptSubmit logo depois do veto nao injeta a licao', async () => {
  const casa = await casaTemp('g5-hook')
  const env = { ...process.env, OMNI_HOME: casa, CLAUDE_PLUGIN_DATA: join(casa, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA, OMNI_CASA_BANCO: process.env.OMNI_CASA_BANCO }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  delete process.env.OMNI_CASA_BANCO
  const injetado = async () => (await tratarHook(
    { hook_event_name: 'UserPromptSubmit', session_id: 'sessao-g5-hook', prompt: INTENCAO_G5, cwd: casa }, env, { contextOnly: true }
  ))?.hookSpecificOutput?.additionalContext ?? ''
  try {
    // EN5.11 r2: a lição tem o escopo do projeto do produtor; o turno do hook resolve o mesmo projeto pelo registro.
    await registrarProjeto(casa, { id: PROJETO_DO_PRODUTOR, nome: 'Ficticio G5', caminhos: [{ maquina: maquinaDoContrato(), caminho: casa }] })
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: 'sessao-g5-hook', prompt: '/omni:omni', cwd: casa }, env)
    const candidate = await candidataPronta(casa, LICAO_VETADA)
    assert.equal((await ativarAprendizadosOperacionais(casa, { at: AT_LICAO })).memoryIds.length, 1)
    assert.match(await injetado(), MARCADOR_VETADA, 'antes do veto o hook injeta a lição (a fixture alcança o texto do hook)')
    await vetarSoNoRegistro(casa, candidate)
    assert.doesNotMatch(await injetado(), MARCADOR_VETADA, 'logo depois do veto, o hook integrado não injeta a lição da entidade vetada')
    assert.ok(licaoAtiva(await lerMemoria(casa), LICAO_VETADA.statement), 'a lição ainda está na memória: quem segura é o gate do turno')
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(casa, { recursive: true, force: true })
  }
})

test('G5 gate de recuperacao: candidata vetada ja despejada do ciclo tambem nao serve a licao (pelo ID no motivo)', async () => {
  const casa = await casaTemp('g5-contexto-despejada')
  try {
    const candidate = await candidataPronta(casa, LICAO_VETADA)
    assert.equal((await ativarAprendizadosOperacionais(casa, { at: AT_LICAO })).memoryIds.length, 1)
    await vetarSoNoRegistro(casa, candidate)
    // A retenção despeja a candidata do ciclo: a referência da lição não acha mais a candidata.
    await despejarCandidata(casa, candidate.id)
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.some((item) => item.id === candidate.id), false)
    assert.doesNotMatch(await textoDoTurno(casa), MARCADOR_VETADA, 'a lição da candidata vetada e despejada não aparece no turno')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('G5 gate de recuperacao: licao gravada por duas candidatas de mesmo texto sai do turno quando a ligada so pela referencia e vetada', async () => {
  const casa = await casaTemp('g5-contexto-referencia')
  try {
    const primeira = await candidataPronta(casa, LICAO_VETADA)
    // Outra entidade (outra categoria) com o mesmo enunciado: a lição cai na mesma memória, e só a referência
    // dela (na evidência) a liga à memória; o motivo candidate:<id> é o da primeira.
    const segunda = await candidataPronta(casa, { ...LICAO_VETADA, category: 'compatibility-refusal' })
    const ativacao = await ativarAprendizadosOperacionais(casa, { at: AT_LICAO })
    assert.equal(new Set(ativacao.memoryIds).size, 1, 'as duas lições caem na mesma memória')
    const memoria = licaoAtiva(await lerMemoria(casa), LICAO_VETADA.statement)
    assert.ok(memoria.validation.reasons.includes(`candidate:${primeira.id}`))
    assert.equal(memoria.validation.reasons.includes(`candidate:${segunda.id}`), false, 'a segunda só está na evidência, pela referência')
    assert.match(await textoDoTurno(casa), MARCADOR_VETADA)
    await vetarSoNoRegistro(casa, segunda)
    assert.doesNotMatch(await textoDoTurno(casa), MARCADOR_VETADA, 'a lição ligada à candidata vetada pela referência não aparece no turno')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('G5 gate de recuperacao: a licao vetada nao derruba a de outra candidata livre de texto parecido nem a memoria do dono com o mesmo texto', async () => {
  const casa = await casaTemp('g5-contexto-variante')
  try {
    const vetada = await candidataPronta(casa, LICAO_VETADA)
    const livre = await candidataPronta(casa, LICAO_LIVRE)
    const ativacao = await ativarAprendizadosOperacionais(casa, { at: AT_LICAO })
    assert.equal(ativacao.memoryIds.length, 2, 'as duas lições ficam ativas')
    const memoria = await lerMemoria(casa)
    const daVetada = licaoAtiva(memoria, LICAO_VETADA.statement)
    // A memória do dono com o mesmo texto da lição vetada (escopo do dono: fica separada da atribuída, que desde a
    // EN5.11 r2 tem o escopo do projeto do produtor).
    const doDono = await lembrarExplicitamente(casa, textoDaLicao(LICAO_VETADA.statement), 'procedural', { type: 'user' })
    assert.notEqual(doDono.memory.id, daVetada.id)
    let contexto = await contextoDoTurno(casa)
    assert.equal(ocorrencias(contexto.projections.deep.text, MARCADOR_VETADA), 2, 'antes do veto: a lição atribuída e a memória do dono')
    // Veto do pacote pela entidade (recibo com entityId), só no ledger.
    acrescentarVetoNoLedgerSync(casa, vetada, { comEntidade: true })
    contexto = await contextoDoTurno(casa)
    const deep = contexto.projections.deep
    assert.equal(ocorrencias(deep.text, MARCADOR_VETADA), 1, 'só a memória do dono com o mesmo texto fica no turno')
    assert.ok(deep.selected.includes(doDono.memory.id), 'a memória do dono entra normalmente')
    assert.equal(deep.selected.includes(daVetada.id), false, 'a lição atribuída da candidata vetada não entra')
    assert.match(deep.text, MARCADOR_LIVRE, 'a lição da candidata livre de texto parecido continua no turno')
    assert.ok(deep.selected.includes(licaoAtiva(memoria, livre.statement).id))
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('G5 gate de recuperacao: sem conseguir ler a decisao, so as memorias atribuidas ficam fora do turno', async () => {
  const casa = await casaTemp('g5-contexto-falha')
  try {
    await candidataPronta(casa, LICAO_LIVRE)
    assert.equal((await ativarAprendizadosOperacionais(casa, { at: AT_LICAO })).memoryIds.length, 1)
    await lembrarExplicitamente(casa, 'Memoria do dono sobre o painel quasar dono antes de anunciar a entrega do relatorio (fixture G5).', 'procedural')
    assert.match(await textoDoTurno(casa), MARCADOR_LIVRE, 'com a decisão legível a lição livre chega ao turno')
    // O registro de entidades fica ilegível (JSON quebrado): a decisão do dono não pode ser lida.
    await writeFile(entidades.caminhoDoRegistroEntidades(casa), '{ registro quebrado (fixture G5)', 'utf8')
    const texto = await textoDoTurno(casa)
    assert.doesNotMatch(texto, MARCADOR_LIVRE, 'sem ler a decisão a memória atribuída não entra (falha fechada)')
    assert.match(texto, /quasar dono/, 'a memória do dono entra normalmente')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('G5 gate de recuperacao: turno sem memoria atribuida nao le ciclo, registro nem ledger; com atribuidas, uma leitura de cada', async () => {
  const filtrar = aprendizado.filtrarLicoesVetadasDoTurno
  assert.equal(typeof filtrar, 'function', 'o gate de recuperação do contexto existe')
  const casa = await casaTemp('g5-contexto-custo')
  try {
    const leituras = { candidatas: 0, decisoes: 0, consultas: 0 }
    const leitores = {
      lerCandidatas: async () => { leituras.candidatas += 1; return [] },
      lerDecisoes: async () => { leituras.decisoes += 1; return async () => { leituras.consultas += 1; return null } }
    }
    const doDono = (id) => ({ id, source: 'explicit-plugin-command', text: `memoria do dono ${id}`, evidence: [], validation: { reasons: [] } })
    const semAtribuida = { confirmed: [doDono('mem-a'), doDono('mem-b')], candidates: [] }
    const resultado = await filtrar(casa, semAtribuida, leitores)
    assert.deepEqual(leituras, { candidatas: 0, decisoes: 0, consultas: 0 }, 'sem memória atribuída: nenhuma leitura extra no turno')
    assert.equal(resultado.memory, semAtribuida, 'a memória do turno passa intacta, sem cópia')
    const atribuida = (id, candidateId) => ({
      id, source: 'runtime-attributed-learning-v1', text: `licao ${id}`,
      evidence: [{ kind: 'attributed-learning', reference: 'a'.repeat(64) }],
      validation: { reasons: ['automatic-useful-learning', `candidate:${candidateId}`] }
    })
    const comAtribuidas = { confirmed: [doDono('mem-a'), atribuida('mem-x', 'improvement-x'), atribuida('mem-y', 'improvement-y')], candidates: [] }
    const filtrada = await filtrar(casa, comAtribuidas, leitores)
    assert.deepEqual({ candidatas: leituras.candidatas, decisoes: leituras.decisoes }, { candidatas: 1, decisoes: 1 },
      'com memórias atribuídas: uma leitura do ciclo e uma do registro (e ledger) por turno, não por memória')
    assert.deepEqual(filtrada.memory.confirmed.map((item) => item.id), ['mem-a', 'mem-x', 'mem-y'], 'sem decisão do dono, nada sai')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ===== G5 (revisão do EN5.10c): a recuperação pendente segura a promoção da entrada vetada =====

test('G5 recuperacao pendente: outra candidata de mesmo texto nao promove a entrada vetada por deduplicacao ate a resolucao', async () => {
  const base = await casaTemp('g5-recuperacao-dedup')
  const casa = join(base, 'home')
  try {
    const repo = await repoCanonico(base)
    await configurarRepositorioCanonico(casa, repo)
    const vetada = await candidataPronta(casa)
    const resultado = await materializarMelhoriaConfigurada(casa, vetada.id, {
      aoEfetuar: async () => {
        const documento = JSON.parse(await readFile(caminhoDaRegra(repo), 'utf8'))
        documento.rules.push({ id: 'regra-do-dono-g5', destination: 'operational-rule', text: 'Regra que o dono escreveu a mao (fixture G5).', status: 'active' })
        await writeFile(caminhoDaRegra(repo), `${JSON.stringify(documento, null, 2)}\n`, 'utf8')
        acrescentarVetoNoLedgerSync(casa, vetada, { comEntidade: true })
      }
    })
    await recuperacaoPendenteVisivel(casa, vetada, resultado)
    // Outra entidade (outra categoria), com o mesmo texto: a materialização cairia na entrada vetada do Omni.
    const outra = await candidataPronta(casa, { ...REGRA_PRONTA, category: 'compatibility-refusal' })
    assert.notEqual(entidades.idDaEntidade(entidades.chaveDaCandidata(outra)), entidades.idDaEntidade(entidades.chaveDaCandidata(vetada)))
    const arquivoAntes = await readFile(caminhoDaRegra(repo), 'utf8')
    const recusa = await materializarMelhoriaConfigurada(casa, outra.id)
    assert.equal(recusa.result, 'owner-veto-recovery-pending', 'a deduplicação na entrada vetada pendente é recusada com motivo estável')
    assert.equal(recusa.recovery?.pending?.[0]?.entryId, vetada.id, 'a recusa nomeia a entrada pendente')
    assert.equal(await readFile(caminhoDaRegra(repo), 'utf8'), arquivoAntes, 'nada é gravado no arquivo')
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.find((item) => item.id === outra.id).status, 'ready',
      'a outra candidata não é marcada materialized-pending-release em cima da entrada vetada')
    // O dono tira a entrada do Omni do arquivo: a recuperação está resolvida e a outra segue com entrada própria.
    const documento = JSON.parse(await readFile(caminhoDaRegra(repo), 'utf8'))
    documento.rules = documento.rules.filter((item) => item.id !== vetada.id)
    await writeFile(caminhoDaRegra(repo), `${JSON.stringify(documento, null, 2)}\n`, 'utf8')
    const segue = await materializarMelhoriaConfigurada(casa, outra.id)
    assert.equal(segue.result, 'materialized-pending-release', 'resolvida a recuperação, a outra candidata materializa')
    assert.equal(segue.artifactRef.entryId, outra.id, 'com entrada própria, não a vetada')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
