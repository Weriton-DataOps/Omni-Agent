// EN5.10 (V8, V19, V27, V28): veto que segura, fila única e recusa de permissão sem repetição.
// Dados fictícios; tudo em casa temporária.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm as removeFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as autoridade from '../runtime/autoridade-efeito.mjs'
import { materializarMelhoriaComBaselineConfigurada } from '../runtime/automacao-melhorias.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional, caminhoDoCiclo } from '../runtime/ciclo-operacional.mjs'
import {
  configurarRepositorioCanonico,
  materializarMelhoriaConfigurada,
  materializarMelhoriaIsolada,
  materializarMelhoriaOperacional
} from '../runtime/evolucao.mjs'
import { executarGit } from '../runtime/ramo-isolado.mjs'
import { lerFalhas } from '../runtime/falhas.mjs'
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

// Candidata `ready` preexistente (duas ocorrências), sem nenhum veto ainda.
async function candidataPronta(casa, entrada = REGRA_PRONTA) {
  await proporMelhoriaOperacional(casa, entrada, { at: '2031-04-01T00:00:00.000Z' })
  const pronta = await proporMelhoriaOperacional(casa, entrada, { at: '2031-04-01T00:01:00.000Z' })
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
