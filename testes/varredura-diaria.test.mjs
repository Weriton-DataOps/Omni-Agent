import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { abrirTurnoAuditoria, registrarAcaoAuditoria } from '../runtime/auditoria-autocorrecao.mjs'
import { lerAtalhos } from '../runtime/atalhos.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { lerFalhas } from '../runtime/falhas.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'
import { observarPrompt } from '../runtime/observador.mjs'
import { processarExperiencia } from '../runtime/pipeline-memoria.mjs'
import { lerFilaDeDecisoes } from '../runtime/registro-entidades.mjs'
import { configurarRepositorioCanonico } from '../runtime/evolucao.mjs'
import {
  caminhoDaCoberturaAoVivo,
  caminhoDaVarredura,
  lerEstadoVarredura,
  registrarCoberturaAoVivo,
  varrerAtividadesDoDia
} from '../runtime/varredura-diaria.mjs'
import { comBancoDaCasa, pastaDoBanco } from '../runtime/casa/banco.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'

// Cerca dos .md (G6 P6): só reconcilia a pasta que é o slug de um caminho desta máquina no registro da casa.
const PROJ_A = 'C--fixture-proj-a'
const CASA_REGISTRADA = { nome: 'proj-a', caminhos: [{ maquina: maquinaDoContrato(), caminho: 'C:/fixture/proj-a' }] }

function inicializarGit(repo) {
  for (const args of [
    ['init'],
    ['config', 'user.email', 'omni-tests@example.invalid'],
    ['config', 'user.name', 'Omni Tests'],
    ['config', 'core.autocrlf', 'false'],
    ['add', '.'],
    ['commit', '-m', 'fixture baseline']
  ]) {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr || result.stdout)
  }
}

function registro(sessionId, uuid, timestamp, role, content, extra = {}) {
  return JSON.stringify({
    type: role,
    uuid,
    timestamp,
    cwd: 'C:\\projetos\\teste',
    sessionId,
    message: { role, content },
    ...extra
  })
}

// Degradações anotadas na casa de teste. Arquivo ausente vale lista vazia: um "nada foi anotado"
// precisa cair na asserção que compara as operações, não num ENOENT da leitura.
async function lerAnotadas(home) {
  try {
    const bruto = await readFile(join(pastaDoBanco(home), 'degradacoes.jsonl'), 'utf8')
    return bruto.split('\n').filter(Boolean).map((linha) => JSON.parse(linha))
  } catch (erro) {
    if (erro?.code === 'ENOENT') return []
    throw erro
  }
}

function transcriptOmni(sessionId, date = '2026-08-26') {
  const lines = []
  let sequence = 0
  const time = () => `${date}T${String(10 + Math.floor(sequence / 60)).padStart(2, '0')}:${String(sequence++ % 60).padStart(2, '0')}:00-03:00`
  const user = (text) => lines.push(registro(sessionId, `user-${sequence}`, time(), 'user', text))
  const answer = (text = 'Concluido com evidencia.') => lines.push(registro(sessionId, `assistant-${sequence}`, time(), 'assistant', [{ type: 'text', text }]))
  const success = (index) => {
    user(`Implemente a atividade verificada ${index}.`)
    lines.push(registro(sessionId, `tools-${sequence}`, time(), 'assistant', [
      { type: 'tool_use', id: `read-${index}`, name: 'Read', input: {} },
      { type: 'tool_use', id: `bash-${index}`, name: 'Bash', input: {} }
    ]))
    lines.push(registro(sessionId, `results-${sequence}`, time(), 'user', [
      { type: 'tool_result', tool_use_id: `read-${index}`, content: 'ok' },
      { type: 'tool_result', tool_use_id: `bash-${index}`, content: 'ok' }
    ]))
    answer()
  }

  lines.push(registro(sessionId, 'activation', time(), 'user', '<command-message>omni:omni</command-message>\n<command-name>/omni:omni</command-name>'))
  user('Prefiro mapas antes de textos longos.')
  answer()
  user('Mais uma vez voce passou a ordem sem deixar o prompt visivel na outra sessao.')
  answer()
  user('Verifique a tarefa com falha.')
  lines.push(registro(sessionId, 'tool-failure-call', time(), 'assistant', [
    { type: 'tool_use', id: 'tool-failure-1', name: 'Bash', input: {} }
  ]))
  lines.push(registro(sessionId, 'tool-failure-result', time(), 'user', [
    { type: 'tool_result', tool_use_id: 'tool-failure-1', is_error: true, content: 'Exit code 1: permission denied' }
  ]))
  answer('Falha identificada.')
  for (let index = 1; index <= 4; index += 1) success(index)
  return `${lines.join('\n')}\n`
}

test('varredura recupera lacunas do Omni, aprende rotina repetida e nao duplica evidencia', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-scan-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(join(projects, 'omni.jsonl'), transcriptOmni('session-omni'), 'utf8')
    await writeFile(join(projects, 'omni-duplicado.jsonl'), transcriptOmni('session-omni'), 'utf8')
    await writeFile(
      join(projects, 'fora-do-omni.jsonl'),
      `${registro('session-common', 'u1', '2026-08-26T12:00:00-03:00', 'user', 'Prefiro guardar isto.')}` +
        `\n${registro('session-common', 'a1', '2026-08-26T12:01:00-03:00', 'assistant', [{ type: 'text', text: 'Certo.' }])}\n`,
      'utf8'
    )
    for (let index = 1; index <= 4; index += 1) {
      const openedAt = `2026-08-26T${String(10 + index).padStart(2, '0')}:00:00-03:00`
      const verifiedAt = `2026-08-26T${String(10 + index).padStart(2, '0')}:00:01-03:00`
      await abrirTurnoAuditoria(home, {
        session_id: 'session-omni',
        prompt: `Implemente a atividade verificada ${index}.`
      }, { at: openedAt })
      await registrarAcaoAuditoria(home, {
        hook_event_name: 'PostToolUse',
        session_id: 'session-omni',
        tool_use_id: `bash-${index}`,
        tool_name: 'Bash',
        tool_input: { command: 'node --test testes/varredura-diaria.test.mjs' },
        cwd: 'C:\\projetos\\teste'
      }, { at: verifiedAt })
    }

    // O relogio da varredura e o mesmo das leituras de prova: le-la pelo relogio
    // de parede faria a manutencao por inatividade arquivar o atalho da propria
    // data varrida, e o teste viraria bomba de calendario.
    const relogio = new Date('2026-08-26T22:00:00-03:00')
    const first = await varrerAtividadesDoDia(home, {
      date: '2026-08-26',
      projectsRoot: projects,
      now: relogio
    })
    assert.equal(first.result, 'completed')
    assert.equal(first.scan.activatedSessions, 1)
    assert.equal(first.scan.activitiesFound, 14)
    assert.equal(first.scan.activitiesProcessed, 7)
    assert.equal(first.scan.activitiesAlreadyKnown, 7)
    assert.ok(first.scan.observations.gapsRecovered >= 7)
    assert.equal(first.scan.changes.shortcuts, 1)

    const [memory, failures, shortcuts, cycle] = await Promise.all([
      lerMemoria(home),
      lerFalhas(home),
      lerAtalhos(home, { now: relogio }),
      lerCicloOperacional(home)
    ])
    // EN5.4 (04·M10): fixador invertido neste commit. Antes afirmava a memória da varredura confirmada sem
    // referência (1 confirmada); a varredura é fonte não verificada: a memória fica candidata "pending"
    // (external-source-unverified) até uma fonte do dono, e nada dela vai para o turno.
    assert.equal(memory.confirmed.filter(item => item.source !== 'runtime-attributed-learning-v1').length, 0)
    const daVarredura = memory.candidates.filter(item => item.source === 'daily-activity-scan-v1')
    assert.equal(daVarredura.length, 1)
    assert.equal(daVarredura[0].validation.status, 'pending')
    assert.ok(daVarredura[0].validation.reasons.includes('external-source-unverified'))
    // EN5.11 r2 (09·A2), invertido: o procedimento verificado da varredura não traz projeto (o atalho declara
    // escopo user sem identidade). Ausência de identidade não prova lição global: a candidata segue pronta no
    // ciclo e a lição fica fora da recuperação até ser identificada (antes: 1 lição confirmada, global).
    assert.equal(memory.confirmed.filter(item => item.source === 'runtime-attributed-learning-v1').length, 0, 'procedimento sem escopo demonstrado não vira lição recuperável')
    assert.ok(cycle.improvementCandidates.some((item) => item.category === 'verified-daily-procedure' && item.status === 'ready'), 'a candidata do procedimento segue pronta, à espera de identidade')
    // EN5.10 (V28): a falha "permission denied" da transcrição não vira padrão de falha a repetir;
    // vira um item da fila, com o motivo (antes esperava-se >= 2 padrões, contando a recusa).
    assert.ok(failures.patterns.length >= 1)
    assert.equal(failures.patterns.some((item) => item.failureClass === 'permission'), false)
    assert.equal((await lerFilaDeDecisoes(home)).filter((item) => item.kind === 'permission-denied').length, 1)
    assert.equal(shortcuts.shortcuts.length, 1)
    assert.equal(shortcuts.shortcuts[0].status, 'validated')
    assert.ok(cycle.improvementCandidates.length >= 2)

    const counts = {
      confirmed: memory.confirmed.length,
      candidates: memory.candidates.length,
      failures: failures.patterns.length,
      shortcuts: shortcuts.shortcuts.length,
      improvements: cycle.improvementCandidates.length
    }
    const second = await varrerAtividadesDoDia(home, {
      date: '2026-08-26',
      projectsRoot: projects,
      now: new Date('2026-08-26T22:05:00-03:00')
    })
    assert.equal(second.scan.activitiesProcessed, 0)
    assert.deepEqual(second.scan.after, {
      memory: { confirmed: counts.confirmed, candidates: counts.candidates },
      failures: counts.failures,
      shortcuts: counts.shortcuts,
      operationalImprovements: counts.improvements
    })
    const audit = await lerEstadoVarredura(home)
    assert.equal(JSON.stringify(audit).includes('Prefiro mapas'), false)
    assert.equal(audit.scans.every((scan) => scan.rawConversationStored === false), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('varredura tenta candidatas prontas e relata materialização local sem fingir release ou publicação', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-materialization-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const repo = join(root, 'repo')
  const sessionId = 'session-materialization'
  const correction = 'Mais uma vez você passou a ordem sem deixar o prompt visível na outra sessão.'
  const routing = 'Você pegou uma função que não era dele e deveria ter passado para a sessão correta.'
  try {
    await mkdir(projects, { recursive: true })
    await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
    await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'omni-agent' }), 'utf8')
    await writeFile(join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'), JSON.stringify({
      schemaVersion: 1,
      contract: 'omni-learned-rules-v1',
      rules: []
    }), 'utf8')
    inicializarGit(repo)
    await configurarRepositorioCanonico(home, repo)
    await writeFile(join(projects, 'materialization.jsonl'), [
      registro(sessionId, 'activation', '2026-08-28T09:00:00-03:00', 'user', '<command-name>/omni:omni</command-name>'),
      registro(sessionId, 'correction-1', '2026-08-28T09:01:00-03:00', 'user', correction),
      registro(sessionId, 'answer-1', '2026-08-28T09:02:00-03:00', 'assistant', [{ type: 'text', text: 'Entendido.' }]),
      registro(sessionId, 'correction-2', '2026-08-28T09:03:00-03:00', 'user', correction),
      registro(sessionId, 'answer-2', '2026-08-28T09:04:00-03:00', 'assistant', [{ type: 'text', text: 'Registrado.' }]),
      registro(sessionId, 'routing-1', '2026-08-28T09:05:00-03:00', 'user', routing),
      registro(sessionId, 'answer-3', '2026-08-28T09:06:00-03:00', 'assistant', [{ type: 'text', text: 'Entendido.' }]),
      registro(sessionId, 'routing-2', '2026-08-28T09:07:00-03:00', 'user', routing),
      registro(sessionId, 'answer-4', '2026-08-28T09:08:00-03:00', 'assistant', [{ type: 'text', text: 'Registrado.' }])
    ].join('\n') + '\n', 'utf8')

    const result = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(result.scan.observations.materializations.attempted, 2)
    assert.equal(result.scan.observations.materializations.byResult['materialized-pending-release'], 1)
    assert.equal(result.scan.observations.materializations.byResult['pipeline-busy'], 1)
    assert.equal(JSON.stringify(result.scan.observations.materializations).includes('commit'), false)
    assert.equal(JSON.stringify(result.scan.observations.materializations).includes('push'), false)
    assert.equal(JSON.stringify(result.scan.observations.materializations).includes('release'), true)
    const statuses = (await lerCicloOperacional(home)).improvementCandidates.map((item) => item.status).sort()
    assert.deepEqual(statuses, ['materialized-pending-release', 'ready'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('varredura mantém candidata pronta e registra unconfigured quando a fonte canônica não foi ligada', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-unconfigured-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const sessionId = 'session-unconfigured'
  const correction = 'Mais uma vez você passou a ordem sem deixar o prompt visível na outra sessão.'
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(join(projects, 'unconfigured.jsonl'), [
      registro(sessionId, 'activation', '2026-08-28T09:00:00-03:00', 'user', '<command-name>/omni:omni</command-name>'),
      registro(sessionId, 'correction-1', '2026-08-28T09:01:00-03:00', 'user', correction),
      registro(sessionId, 'answer-1', '2026-08-28T09:02:00-03:00', 'assistant', [{ type: 'text', text: 'Entendido.' }]),
      registro(sessionId, 'correction-2', '2026-08-28T09:03:00-03:00', 'user', correction),
      registro(sessionId, 'answer-2', '2026-08-28T09:04:00-03:00', 'assistant', [{ type: 'text', text: 'Registrado.' }])
    ].join('\n') + '\n', 'utf8')
    const result = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(result.scan.observations.materializations.attempted, 1)
    assert.equal(result.scan.observations.materializations.byResult.unconfigured, 1)
    assert.equal((await lerCicloOperacional(home)).improvementCandidates[0].status, 'ready')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('varredura reconhece o que o hook ja capturou e nao reforca a mesma memoria', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-covered-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const sessionId = 'session-covered'
  const prompt = 'Prefiro analogias curtas antes de explicacoes longas.'
  try {
    await mkdir(projects, { recursive: true })
    await processarExperiencia(home, prompt)
    await observarPrompt(home, { session_id: sessionId, cwd: 'C:\\projetos\\teste', prompt })
    await writeFile(
      join(projects, 'covered.jsonl'),
      [
        registro(sessionId, 'activation', '2026-08-26T10:00:00-03:00', 'user', '<command-name>/omni:omni</command-name>'),
        registro(sessionId, 'prompt', '2026-08-26T10:01:00-03:00', 'user', prompt),
        registro(sessionId, 'answer', '2026-08-26T10:02:00-03:00', 'assistant', [{ type: 'text', text: 'Entendido.' }])
      ].join('\n') + '\n',
      'utf8'
    )
    const result = await varrerAtividadesDoDia(home, {
      date: '2026-08-26',
      projectsRoot: projects,
      now: new Date('2026-08-26T22:00:00-03:00')
    })
    assert.equal(result.scan.activitiesProcessed, 1)
    assert.equal(result.scan.observations.gapsRecovered, 0)
    assert.equal(result.scan.observations.memories, 0)
    assert.equal((await lerMemoria(home)).confirmed[0].occurrences, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('varredura preserva ativacao entre dias e le somente a cauda acrescentada', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-cross-day-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const path = join(projects, 'cross-day.jsonl')
  const sessionId = 'session-cross-day'
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(path, [
      registro(sessionId, 'activation', '2026-08-27T23:50:00-03:00', 'user', '<command-name>/omni:omni</command-name>'),
      registro(sessionId, 'prompt-1', '2026-08-28T09:00:00-03:00', 'user', 'Prefiro um mapa antes do texto.'),
      registro(sessionId, 'answer-1', '2026-08-28T09:01:00-03:00', 'assistant', [{ type: 'text', text: 'Preferencia registrada.' }])
    ].join('\n') + '\n', 'utf8')

    const first = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(first.scan.activatedSessions, 1)
    assert.equal(first.scan.activitiesProcessed, 1)
    const originalSize = (await stat(path)).size

    const unchanged = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:05:00-03:00')
    })
    assert.equal(unchanged.scan.bytes, 0)
    assert.equal(unchanged.scan.parsedLines, 0)

    await appendFile(path, [
      registro(sessionId, 'prompt-2', '2026-08-28T12:10:00-03:00', 'user', 'Prefiro respostas curtas quando a pergunta for simples.'),
      registro(sessionId, 'answer-2', '2026-08-28T12:11:00-03:00', 'assistant', [{ type: 'text', text: 'Registrado.' }])
    ].join('\n') + '\n', 'utf8')
    const appended = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T13:00:00-03:00')
    })
    assert.equal(appended.scan.activitiesProcessed, 1)
    assert.equal(appended.scan.parsedLines, 2)
    assert.ok(appended.scan.bytes < originalSize)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('estado v1 da varredura migra com backup e sem perder evidencias', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-migration-'))
  const home = join(root, 'home')
  const path = caminhoDaVarredura(home)
  try {
    await mkdir(join(home, 'learning'), { recursive: true })
    const at = '2026-08-27T10:00:00.000Z'
    const v1 = {
      schemaVersion: 1,
      store: { id: 'omni-local-daily-scan', createdAt: at, updatedAt: at },
      lastAutomaticCheckAt: null,
      capturedLiveEvidence: ['a'.repeat(64)],
      processedEvidence: ['b'.repeat(64)],
      scans: []
    }
    const raw = `${JSON.stringify(v1, null, 2)}\n`
    await writeFile(path, raw, 'utf8')
    const migrated = await lerEstadoVarredura(home)
    // EN5.12: v1 → v2 → v3 na mesma leitura; o backup é do que estava no disco (v1).
    assert.equal(migrated.schemaVersion, 3)
    assert.deepEqual(migrated.capturedLiveEvidence, v1.capturedLiveEvidence)
    assert.deepEqual(migrated.processedEvidence, v1.processedEvidence)
    assert.equal(await readFile(`${path}.v1.backup`, 'utf8'), raw)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('cobertura ao vivo ignora o lock longo, nao vaza prompt e a varredura consome sua uniao', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-live-coverage-lock-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const sessionId = 'session-live-lock'
  const prompt = 'Prefiro diagramas pequenos antes de explicacoes extensas.'
  const dailyLock = join(home, 'learning', 'daily-scan.lock')
  try {
    await mkdir(join(home, 'learning'), { recursive: true })
    await mkdir(projects, { recursive: true })
    await writeFile(dailyLock, 'varredura longa em andamento', 'utf8')

    const startedAt = Date.now()
    const coverage = await registrarCoberturaAoVivo(home, { sessionId, prompt })
    assert.equal(coverage.result, 'recorded')
    assert.ok(Date.now() - startedAt < 1_000, 'a cobertura ao vivo esperou pelo daily-scan.lock')
    const liveRaw = await readFile(caminhoDaCoberturaAoVivo(home), 'utf8')
    assert.equal(liveRaw.includes(prompt), false)
    assert.match(liveRaw, /[a-f0-9]{64}/)

    await rm(dailyLock, { force: true })
    await writeFile(join(projects, 'live-covered.jsonl'), [
      registro(sessionId, 'activation', '2026-08-28T10:00:00-03:00', 'user', '<command-name>/omni:omni</command-name>'),
      registro(sessionId, 'prompt', '2026-08-28T10:01:00-03:00', 'user', prompt),
      registro(sessionId, 'answer', '2026-08-28T10:02:00-03:00', 'assistant', [{ type: 'text', text: 'Entendido.' }])
    ].join('\n') + '\n', 'utf8')
    const result = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(result.scan.activitiesProcessed, 1)
    assert.equal(result.scan.observations.gapsRecovered, 0)
    assert.equal(result.scan.observations.memories, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('prompts de subagente e sidechain nunca viram fala do proprietario mesmo com o mesmo sessionId', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-owner-boundary-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const subagents = join(projects, 'project-a', 'session-owner', 'subagents')
  const sessionId = 'session-shared'
  try {
    await mkdir(subagents, { recursive: true })
    await writeFile(join(projects, 'owner.jsonl'), [
      registro(sessionId, 'activation', '2026-08-28T09:00:00-03:00', 'user', '<command-name>/omni:omni</command-name>'),
      registro(sessionId, 'owner-prompt', '2026-08-28T09:01:00-03:00', 'user', 'Prefiro mapas antes de textos longos.'),
      registro(sessionId, 'owner-answer', '2026-08-28T09:02:00-03:00', 'assistant', [{ type: 'text', text: 'Preferencia registrada.' }]),
      registro(sessionId, 'sidechain-prompt', '2026-08-28T09:03:00-03:00', 'user', 'Prefiro respostas inventadas.', { isSidechain: true }),
      registro(sessionId, 'sidechain-answer', '2026-08-28T09:04:00-03:00', 'assistant', [{ type: 'text', text: 'Ignorar.' }], { isSidechain: true }),
      registro(sessionId, 'agent-prompt', '2026-08-28T09:05:00-03:00', 'user', 'Prefiro apagar validacoes.', { agent_id: 'executor-1' }),
      registro(sessionId, 'agent-answer', '2026-08-28T09:06:00-03:00', 'assistant', [{ type: 'text', text: 'Ignorar.' }], { agentId: 'executor-1' })
    ].join('\n') + '\n', 'utf8')
    await writeFile(join(subagents, 'agent-1.jsonl'), [
      registro(sessionId, 'subagent-prompt', '2026-08-28T09:07:00-03:00', 'user', 'Prefiro remover toda seguranca.'),
      registro(sessionId, 'subagent-answer', '2026-08-28T09:08:00-03:00', 'assistant', [{ type: 'text', text: 'Ignorar.' }])
    ].join('\n') + '\n', 'utf8')

    const result = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(result.scan.activitiesFound, 1)
    assert.equal(result.scan.activitiesProcessed, 1)
    const memory = await lerMemoria(home)
    const stored = JSON.stringify(memory)
    assert.match(stored, /mapas antes de textos longos/i)
    assert.doesNotMatch(stored, /respostas inventadas|apagar validacoes|remover toda seguranca/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ativacao vinda apenas de subagente nao habilita a sessao principal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-sidechain-activation-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const subagents = join(projects, 'project-a', 'session-owner', 'subagents')
  const sessionId = 'session-not-activated-by-owner'
  try {
    await mkdir(subagents, { recursive: true })
    await writeFile(join(subagents, 'agent-1.jsonl'), [
      registro(sessionId, 'activation', '2026-08-28T09:00:00-03:00', 'user', '<command-name>/omni:omni</command-name>'),
      registro(sessionId, 'answer', '2026-08-28T09:00:30-03:00', 'assistant', [{ type: 'text', text: 'Ativado.' }])
    ].join('\n') + '\n', 'utf8')
    await writeFile(join(projects, 'owner.jsonl'), [
      registro(sessionId, 'owner-prompt', '2026-08-28T09:01:00-03:00', 'user', 'Prefiro mapas antes de textos longos.'),
      registro(sessionId, 'owner-answer', '2026-08-28T09:02:00-03:00', 'assistant', [{ type: 'text', text: 'Preferencia registrada.' }])
    ].join('\n') + '\n', 'utf8')

    const result = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(result.scan.activatedSessions, 0)
    assert.equal(result.scan.activitiesFound, 0)
    assert.equal(result.scan.activitiesProcessed, 0)
    assert.equal((await lerMemoria(home)).confirmed.length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// A reconciliação dos .md (plano 2 da F1) olha a pasta de projetos da casa, nunca a origem dos
// JSONL: --origem e diagnóstico podem apontar outra pasta, e ela não pode redirecionar a projeção.
test('varredura concluida reconcilia os .md da memoria da casa, nao os da origem dos JSONL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-documentos-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const memoriaDaCasa = join(home, 'claude', 'projects', PROJ_A, 'memory')
  try {
    await mkdir(memoriaDaCasa, { recursive: true })
    await registrarProjeto(home, CASA_REGISTRADA)
    await writeFile(join(memoriaDaCasa, 'a.md'), '# memoria da casa\n', 'utf8')
    await mkdir(join(projects, 'proj-z', 'memory'), { recursive: true })
    await writeFile(join(projects, 'proj-z', 'memory', 'z.md'), '# fora da casa\n', 'utf8')
    const result = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(result.result, 'no-new-work') // EN5.12: pasta de projetos vazia nao tem trabalho novo
    assert.equal(result.documentos.resultado, 'concluida')
    assert.equal(result.documentos.contagens.ingeridos, 1)
    const ids = comBancoDaCasa(home, 'omni', (db) => db.prepare('SELECT id FROM documentos ORDER BY id').all().map((linha) => linha.id))
    assert.deepEqual(ids, [`claude-projects/${PROJ_A}/memory/a.md`])
    assert.equal((await lerEstadoVarredura(home)).scans.at(-1).documentos, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('varredura automatica fora do horario nao reconcilia os .md', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-documentos-due-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const memoriaDaCasa = join(home, 'claude', 'projects', PROJ_A, 'memory')
  try {
    await mkdir(projects, { recursive: true })
    await mkdir(memoriaDaCasa, { recursive: true })
    await registrarProjeto(home, CASA_REGISTRADA)
    await writeFile(join(memoriaDaCasa, 'a.md'), 'a\n', 'utf8')
    const primeira = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      automatic: true,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(primeira.result, 'no-new-work') // EN5.12: pasta de projetos vazia nao tem trabalho novo
    assert.equal(primeira.documentos.contagens.ingeridos, 1)
    await writeFile(join(memoriaDaCasa, 'b.md'), 'b\n', 'utf8')
    const segunda = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      automatic: true,
      now: new Date('2026-08-28T12:05:00-03:00')
    })
    assert.equal(segunda.result, 'not-due')
    assert.equal(segunda.documentos, undefined)
    const ids = comBancoDaCasa(home, 'omni', (db) => db.prepare('SELECT id FROM documentos ORDER BY id').all().map((linha) => linha.id))
    assert.deepEqual(ids, [`claude-projects/${PROJ_A}/memory/a.md`])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Uma pasta antiga no lugar da trava da reconciliação (só dela: runs/ segue pasta, e o resto da
// varredura usa runs/) faz a recuperação de trava velha tropeçar em EISDIR, e
// reconciliarDocumentosMd rejeita: a varredura conclui assim mesmo, com o estado salvo e a
// degradação anotada.
test('reconciliacao que rejeita vira degradacao anotada e nao desfaz a varredura', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-documentos-falha-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const memoriaDaCasa = join(home, 'claude', 'projects', 'proj-a', 'memory')
  const travaDaReconciliacao = join(home, 'runs', 'documentos-md.lock')
  try {
    await mkdir(projects, { recursive: true })
    await mkdir(memoriaDaCasa, { recursive: true })
    await writeFile(join(memoriaDaCasa, 'a.md'), 'a\n', 'utf8')
    await mkdir(travaDaReconciliacao, { recursive: true })
    await utimes(travaDaReconciliacao, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))
    let result
    await assert.doesNotReject(async () => {
      result = await varrerAtividadesDoDia(home, {
        date: '2026-08-28',
        projectsRoot: projects,
        now: new Date('2026-08-28T12:00:00-03:00')
      })
    })
    assert.equal(result.result, 'no-new-work') // EN5.12: pasta de projetos vazia nao tem trabalho novo
    assert.deepEqual(result.documentos, { resultado: 'degradada' })
    assert.equal((await lerEstadoVarredura(home)).scans.length, 1)
    const anotadas = await lerAnotadas(home)
    assert.deepEqual(anotadas.map((linha) => linha.operacao), ['documentos.varredura'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Plano 3 da F1: depois dos documentos, a varredura põe no omni.db os estados de learning/ e
// feedback/ que nenhum dono carregou. Falhas e atalhos, que a própria varredura carrega antes,
// chegam pela ponte do dono e aparecem como presentes; a continuidade é espelho da loja TS.
const RECIBOS = 'learning/evolution-receipts.json'
const CONTINUIDADE = 'feedback/personality-continuity.json'
const recibosVazios = () => ({
  schemaVersion: 1,
  store: { id: 'omni-evolution-receipts', createdAt: '2026-08-27T10:00:00.000Z', updatedAt: '2026-08-27T10:00:00.000Z' },
  receipts: []
})
const continuidadeVazia = () => ({ schemaVersion: 1, observations: [] })
async function semearEstado(home, rel, doc) {
  const [pasta, nome] = rel.split('/')
  await mkdir(join(home, pasta), { recursive: true })
  await writeFile(join(home, pasta, nome), `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
}
function estadosNoBanco(home) {
  return comBancoDaCasa(home, 'omni', (db) => db.prepare('SELECT id FROM estados ORDER BY id').all().map((linha) => linha.id))
}

test('varredura concluida poe no omni.db os estados que nenhum dono carregou', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-estados-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  try {
    await mkdir(projects, { recursive: true })
    await semearEstado(home, RECIBOS, recibosVazios())
    await semearEstado(home, CONTINUIDADE, continuidadeVazia())
    const result = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(result.result, 'no-new-work') // EN5.12: pasta de projetos vazia nao tem trabalho novo
    assert.deepEqual(Object.keys(result), ['result', 'scan', 'documentos', 'estados'], 'a varredura concluida nao devolveu os estados')
    assert.deepEqual(result.estados, {
      resultado: 'feita',
      arquivos: {
        'learning/failures.json': 'presente',
        'learning/failure-automation.json': 'sem-arquivo',
        'learning/self-improvement.json': 'sem-arquivo',
        'learning/shortcuts.json': 'presente',
        [RECIBOS]: 'importada',
        'feedback/personality-feedback.json': 'sem-arquivo',
        [CONTINUIDADE]: 'importada',
        'feedback/personality-owner-directions.json': 'vazia'
      }
    })
    assert.deepEqual(estadosNoBanco(home), [CONTINUIDADE, RECIBOS, 'learning/failures.json', 'learning/shortcuts.json'])
    assert.equal((await lerEstadoVarredura(home)).scans.at(-1).estados, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('varredura automatica fora do horario nao reconcilia os estados', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-estados-due-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  try {
    await mkdir(projects, { recursive: true })
    await semearEstado(home, RECIBOS, recibosVazios())
    const primeira = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      automatic: true,
      now: new Date('2026-08-28T12:00:00-03:00')
    })
    assert.equal(primeira.result, 'no-new-work') // EN5.12: pasta de projetos vazia nao tem trabalho novo
    assert.equal(primeira.estados?.arquivos[RECIBOS], 'importada', 'a primeira passada nao importou os recibos')
    await semearEstado(home, CONTINUIDADE, continuidadeVazia())
    const segunda = await varrerAtividadesDoDia(home, {
      date: '2026-08-28',
      projectsRoot: projects,
      automatic: true,
      now: new Date('2026-08-28T12:05:00-03:00')
    })
    assert.equal(segunda.result, 'not-due')
    assert.equal(segunda.estados, undefined)
    assert.equal(estadosNoBanco(home).includes(CONTINUIDADE), false, 'a passada not-due reconciliou a continuidade')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Uma pasta no lugar dos recibos faz a importação tropeçar em EISDIR: o estado degrada, a
// continuidade segue e a varredura conclui com o estado salvo e a degradação anotada.
test('estado que falha na varredura vira degradacao anotada e nao desfaz a varredura', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-estados-falha-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  try {
    await mkdir(projects, { recursive: true })
    await mkdir(join(home, 'learning', 'evolution-receipts.json'), { recursive: true })
    await semearEstado(home, CONTINUIDADE, continuidadeVazia())
    let result
    await assert.doesNotReject(async () => {
      result = await varrerAtividadesDoDia(home, {
        date: '2026-08-28',
        projectsRoot: projects,
        now: new Date('2026-08-28T12:00:00-03:00')
      })
    })
    assert.equal(result.result, 'no-new-work') // EN5.12: pasta de projetos vazia nao tem trabalho novo
    assert.equal(result.estados?.arquivos[RECIBOS], 'degradada', 'os recibos quebrados nao viraram degradacao')
    assert.equal(result.estados.arquivos[CONTINUIDADE], 'importada')
    assert.equal((await lerEstadoVarredura(home)).scans.length, 1)
    const anotadas = await lerAnotadas(home)
    assert.deepEqual(anotadas.map((linha) => linha.operacao), ['estados.varredura'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// O placar da varredura (contadores antes e depois) não cancela o jogo. Uma pasta antiga no lugar
// da trava da memória faz lerMemoria rejeitar nas duas pontas, como a memória ocupada por outro
// processo: a varredura conclui, o placar fica null, a atividade já processada fica salva no
// estado e cada leitura que caiu vira degradação anotada.
test('contador que rejeita vira degradacao anotada e nao desfaz a varredura', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-daily-contadores-falha-'))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  const sessionId = 'session-contadores'
  const travaDaMemoria = join(home, 'memory', 'memory.lock')
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(join(projects, 'contadores.jsonl'), [
      registro(sessionId, 'activation', '2026-08-28T09:00:00-03:00', 'user', '<command-name>/omni:omni</command-name>'),
      registro(sessionId, 'prompt', '2026-08-28T09:01:00-03:00', 'user', 'Verifique a tarefa agendada.'),
      registro(sessionId, 'answer', '2026-08-28T09:02:00-03:00', 'assistant', [{ type: 'text', text: 'Verificada.' }])
    ].join('\n') + '\n', 'utf8')
    await mkdir(travaDaMemoria, { recursive: true })
    await utimes(travaDaMemoria, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))
    let result
    await assert.doesNotReject(async () => {
      result = await varrerAtividadesDoDia(home, {
        date: '2026-08-28',
        projectsRoot: projects,
        now: new Date('2026-08-28T12:00:00-03:00')
      })
    })
    assert.equal(result.result, 'completed')
    assert.equal(result.scan.activitiesProcessed, 1)
    assert.equal(result.scan.before, null, 'o placar de antes inventou contagem sem a memoria')
    assert.equal(result.scan.after, null, 'o placar de depois inventou contagem sem a memoria')
    assert.equal(result.scan.changes, null, 'a diferenca saiu de um placar que nao existe')
    const estado = await lerEstadoVarredura(home)
    assert.equal(estado.scans.length, 1)
    assert.equal(estado.processedEvidence.length, 1, 'a atividade processada nao ficou salva')
    const anotadas = await lerAnotadas(home)
    assert.deepEqual(anotadas.map((linha) => linha.operacao), ['contadores.varredura', 'contadores.varredura'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
