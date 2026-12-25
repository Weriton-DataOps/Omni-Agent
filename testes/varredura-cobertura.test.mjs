// EN5.12 · RF.2 (AC37; V36): cobertura da revisão noturna por intervalo, não por data.
// O cursor é por arquivo e por offset; linha de outra data não é pulada com o cursor avançando;
// arquivo pulado vira lacuna registrada; o resultado é completo, parcial, sem trabalho novo ou
// indisponível, e completo nunca convive com lacuna. Tudo em casas e pastas temporárias.
// Os horários são locais (new Date(ano, mês, dia, hora)): a fronteira do dia é a da máquina.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { comMigracaoRecusada } from '../runtime/casa/banco.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'
import * as varredura from '../runtime/varredura-diaria.mjs'

const { caminhoDaVarredura, lerEstadoVarredura, varrerAtividadesDoDia } = varredura
// Import por namespace: no código de antes do EN5.12b a função não existe e o teste fica vermelho
// pela asserção, não por erro de carga do módulo.
const arquivarLacunaDaVarredura = (...args) =>
  typeof varredura.arquivarLacunaDaVarredura === 'function'
    ? varredura.arquivarLacunaDaVarredura(...args)
    : Promise.resolve({ result: 'arquivamento-inexistente' })

function local(dia, hora, minuto = 0) {
  const [ano, mes, d] = dia.split('-').map(Number)
  return new Date(ano, mes - 1, d, hora, minuto)
}

function registro(sessionId, uuid, quando, role, content) {
  return JSON.stringify({
    type: role,
    uuid,
    timestamp: quando.toISOString(),
    cwd: 'C:\\projetos\\teste',
    sessionId,
    message: { role, content }
  })
}

const ativacao = (s, quando) => registro(s, `ativacao-${quando.getTime()}`, quando, 'user', '<command-name>/omni:omni</command-name>')
const pedido = (s, id, quando, texto) => registro(s, id, quando, 'user', texto)
const resposta = (s, id, quando) => registro(s, id, quando, 'assistant', [{ type: 'text', text: 'Registrado.' }])
const linhas = (lista) => `${lista.join('\n')}\n`

// Varredura que nunca rejeita: o resultado da asserção-alvo é que decide o vermelho, não um throw.
async function varrer(home, opcoes) {
  try {
    return await varrerAtividadesDoDia(home, opcoes)
  } catch (erro) {
    return { result: 'lancou', erro: String(erro?.message ?? erro) }
  }
}

async function casaTemporaria(nome) {
  const root = await mkdtemp(join(tmpdir(), `omni-cobertura-${nome}-`))
  const home = join(root, 'home')
  const projects = join(root, 'projects')
  await mkdir(projects, { recursive: true })
  return { root, home, projects }
}

const D = '2026-09-10'
const D1 = '2026-09-11'

test('janela perdida invertida: o fim do dia e o dia sem varredura entram na varredura seguinte', async () => {
  const { root, home, projects } = await casaTemporaria('janela')
  const path = join(projects, 'janela.jsonl')
  const s = 'sessao-janela'
  try {
    await writeFile(path, linhas([
      ativacao(s, local(D, 8)),
      pedido(s, 'p1', local(D, 21), 'Prefiro tabelas curtas no resumo.'),
      resposta(s, 'r1', local(D, 21, 1))
    ]), 'utf8')
    const primeira = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 22) })
    assert.equal(primeira.result, 'completed')
    assert.equal(primeira.scan.activitiesProcessed, 1)

    // Depois da varredura das 22 h: um pedido às 23:30 e outro no dia seguinte.
    await appendFile(path, linhas([
      pedido(s, 'p2', local(D, 23, 30), 'Prefiro listas numeradas para passos.'),
      resposta(s, 'r2', local(D, 23, 31)),
      pedido(s, 'p3', local(D1, 9), 'Prefiro titulos objetivos nos relatorios.'),
      resposta(s, 'r3', local(D1, 9, 1))
    ]), 'utf8')
    const seguinte = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 10) })
    assert.equal(seguinte.scan?.activitiesProcessed, 2, 'o pedido das 23:30 se perdeu na varredura do dia seguinte')
    assert.equal(seguinte.result, 'completed')
    assert.deepEqual(seguinte.scan.coverage.activitiesByDay, { [D]: 1, [D1]: 1 })
    assert.deepEqual(seguinte.scan.coverage.gaps, [])

    // Repetir uma data já coberta não relê o intervalo nem duplica: sem trabalho novo.
    const repetida = await varrer(home, { date: D, projectsRoot: projects, now: local(D1, 10, 5) })
    assert.equal(repetida.result, 'no-new-work')
    assert.equal(repetida.scan.activitiesProcessed, 0)
    assert.equal(repetida.scan.bytes, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('linha de data posterior ao corte nao avanca o cursor e entra na varredura do dia dela', async () => {
  const { root, home, projects } = await casaTemporaria('corte')
  const s = 'sessao-corte'
  try {
    await writeFile(join(projects, 'corte.jsonl'), linhas([
      ativacao(s, local(D, 8)),
      pedido(s, 'p1', local(D, 10), 'Prefiro graficos de barra simples.'),
      resposta(s, 'r1', local(D, 10, 1)),
      pedido(s, 'p2', local(D1, 9), 'Prefiro anexos em PDF quando houver tabela.'),
      resposta(s, 'r2', local(D1, 9, 1))
    ]), 'utf8')
    // Varredura retroativa do dia D feita no dia seguinte: o corte é o fim de D.
    const retroativa = await varrer(home, { date: D, projectsRoot: projects, now: local(D1, 12) })
    assert.equal(retroativa.scan?.activitiesProcessed, 1)
    const doDia = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 12, 5) })
    assert.equal(doDia.scan?.activitiesProcessed, 1, 'a linha do dia seguinte foi pulada e o cursor passou por ela')
    assert.equal(doDia.result, 'completed')
    assert.equal(retroativa.scan.coverage?.cut, new Date(local(D, 23, 59).getTime() + 59_999).toISOString())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('limite de arquivos vira lacuna registrada, resultado parcial, e a lacuna e retomada', async () => {
  const { root, home, projects } = await casaTemporaria('limite-arquivos')
  try {
    for (const nome of ['a', 'b']) {
      const s = `sessao-${nome}`
      await writeFile(join(projects, `${nome}.jsonl`), linhas([
        ativacao(s, local(D, 8)),
        pedido(s, `p-${nome}`, local(D, 9), `Prefiro o relatorio ${nome} em topicos.`),
        resposta(s, `r-${nome}`, local(D, 9, 1))
      ]), 'utf8')
    }
    const limits = { maximumFilesPerScan: 1 }
    const primeira = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12), limits })
    assert.equal(primeira.result, 'partial', 'arquivo pulado pelo limite foi tratado como varredura completa')
    assert.equal(primeira.scan.activitiesProcessed, 1)
    assert.deepEqual(primeira.scan.coverage.gaps.map((gap) => gap.reason), ['limite-de-arquivos'])
    assert.match(primeira.scan.coverage.gaps[0].pathFingerprint, /^[a-f0-9]{64}$/)
    assert.ok(primeira.scan.coverage.gaps[0].unreadBytes > 0)
    const estado = await lerEstadoVarredura(home)
    assert.deepEqual(estado.coverage.openGaps.map((gap) => gap.reason), ['limite-de-arquivos'])
    assert.equal(estado.coverage.sources[0].coveredUntil, null, 'cobertura parcial avancou o fim coberto')

    const segunda = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 5), limits })
    assert.equal(segunda.result, 'completed')
    assert.equal(segunda.scan.activitiesProcessed, 1)
    assert.deepEqual(segunda.scan.coverage.gaps, [])
    const depois = await lerEstadoVarredura(home)
    assert.deepEqual(depois.coverage.openGaps, [])
    assert.equal(depois.coverage.sources[0].coveredUntil, local(D, 12, 5).toISOString())
    assert.equal(depois.coverage.sources[0].lagMs, 0)
    // Completo nunca convive com lacuna, em nenhuma varredura gravada.
    for (const scan of depois.scans) {
      if (scan.result === 'completed') assert.deepEqual(scan.coverage.gaps, [])
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('arquivo acima do limite de bytes e lido ate o limite e o resto vira lacuna retomada', async () => {
  const { root, home, projects } = await casaTemporaria('limite-bytes')
  const s = 'sessao-grande'
  const lista = [
    ativacao(s, local(D, 8)),
    pedido(s, 'p1', local(D, 9), 'Prefiro resumo executivo antes do detalhe.'),
    resposta(s, 'r1', local(D, 9, 1)),
    pedido(s, 'p2', local(D, 9, 5), 'Prefiro numeros com separador de milhar.'),
    resposta(s, 'r2', local(D, 9, 6))
  ]
  try {
    const path = join(projects, 'grande.jsonl')
    await writeFile(path, linhas(lista), 'utf8')
    const orcamento = Buffer.byteLength(`${lista.slice(0, 4).join('\n')}\n`)
    const tamanho = (await stat(path)).size
    const primeira = await varrer(home, {
      date: D, projectsRoot: projects, now: local(D, 12), limits: { maximumBytesPerScan: orcamento }
    })
    assert.equal(primeira.result, 'partial', 'arquivo grande foi pulado sem registro')
    assert.equal(primeira.scan.activitiesProcessed, 1)
    assert.deepEqual(primeira.scan.coverage.gaps.map((gap) => [gap.reason, gap.unreadBytes]), [['limite-de-bytes', tamanho - orcamento]])
    const segunda = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 5) })
    assert.equal(segunda.result, 'completed')
    assert.equal(segunda.scan.activitiesProcessed, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('atividade incompleta recua o cursor ate o pedido e e lida inteira depois', async () => {
  const { root, home, projects } = await casaTemporaria('recuo')
  const path = join(projects, 'recuo.jsonl')
  const s = 'sessao-recuo'
  try {
    await writeFile(path, linhas([
      ativacao(s, local(D, 8)),
      pedido(s, 'p1', local(D, 10), 'Prefiro checklists no fim da entrega.')
    ]), 'utf8')
    const semResposta = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 10, 1) })
    assert.equal(semResposta.scan.activitiesProcessed, 0)
    await appendFile(path, linhas([resposta(s, 'r1', local(D, 10, 2))]), 'utf8')
    // Respondida, mas ainda dentro da janela de assentamento: continua pendente.
    const naoAssentada = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 10, 3) })
    assert.equal(naoAssentada.scan.activitiesProcessed, 0)
    assert.equal(naoAssentada.scan.parsedLines, 2, 'o cursor nao recuou ate o pedido incompleto')
    const assentada = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 10, 30) })
    assert.equal(assentada.scan.activitiesProcessed, 1)
    assert.equal(assentada.scan.parsedLines, 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('fonte ausente e indisponivel desde a primeira falta, sem mexer em cursor', async () => {
  const { root, home } = await casaTemporaria('fonte-ausente')
  const ausente = join(root, 'nao-existe')
  try {
    const primeira = await varrer(home, { date: D, projectsRoot: ausente, now: local(D, 12) })
    assert.equal(primeira.result, 'unavailable', 'fonte ausente virou varredura completa')
    assert.equal(primeira.scan.coverage.unavailable.reason, 'fonte-ausente')
    const segunda = await varrer(home, { date: D, projectsRoot: ausente, now: local(D, 13) })
    assert.equal(segunda.result, 'unavailable')
    const estado = await lerEstadoVarredura(home)
    assert.equal(estado.coverage.sources[0].unavailableSince, local(D, 12).toISOString())
    assert.equal(estado.coverage.sources[0].unavailableReason, 'fonte-ausente')
    assert.deepEqual(estado.fileCursors, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('o piso do escopo fica registrado: linha anterior ao primeiro dia varrido nao vira atividade', async () => {
  const { root, home, projects } = await casaTemporaria('piso')
  const s = 'sessao-piso'
  try {
    await writeFile(join(projects, 'piso.jsonl'), linhas([
      ativacao(s, local('2026-09-08', 8)),
      pedido(s, 'antigo', local('2026-09-08', 9), 'Prefiro mensagens antigas fora do escopo.'),
      resposta(s, 'r-antigo', local('2026-09-08', 9, 1)),
      pedido(s, 'novo', local(D, 9), 'Prefiro conclusoes em uma linha.'),
      resposta(s, 'r-novo', local(D, 9, 1))
    ]), 'utf8')
    const result = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12) })
    assert.equal(result.scan?.coverage?.floor, local(D, 0).toISOString())
    assert.equal(result.scan.coverage.beforeFloor, 1)
    assert.equal(result.scan.activitiesProcessed, 1)
    assert.equal(result.scan.activatedSessions, 1, 'a ativacao anterior ao piso deixou de valer')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('cursor corrompido volta ao ultimo intervalo gravado e rele o mesmo intervalo sem duplicar', async () => {
  const { root, home, projects } = await casaTemporaria('cursor-corrompido')
  const s = 'sessao-cursor'
  try {
    await writeFile(join(projects, 'cursor.jsonl'), linhas([
      ativacao(s, local(D, 8)),
      pedido(s, 'p1', local(D, 9), 'Prefiro links no rodape do relatorio.'),
      resposta(s, 'r1', local(D, 9, 1))
    ]), 'utf8')
    const primeira = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12) })
    assert.equal(primeira.scan.activitiesProcessed, 1)
    const chave = primeira.scan.coverage?.intervals?.[0]?.key
    assert.match(chave ?? '', /^[a-f0-9]{64}$/)

    // Offset no meio de uma linha: não é um lugar onde o cursor possa ter parado.
    const path = caminhoDaVarredura(home)
    const estado = JSON.parse(await readFile(path, 'utf8'))
    estado.fileCursors[0].offset = 7
    await writeFile(path, JSON.stringify(estado), 'utf8')
    const segunda = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 5) })
    assert.deepEqual(segunda.scan?.coverage?.recoveredCursors?.map((item) => item.reason), ['fora-da-fronteira'])
    assert.equal(segunda.scan.coverage.intervals[0].key, chave, 'a releitura nao foi o mesmo intervalo')
    assert.equal(segunda.scan.activitiesProcessed, 0)
    assert.equal(segunda.scan.activitiesAlreadyKnown, 1)
    assert.equal(segunda.result, 'completed')

    // Cursor fora do formato: não derruba a varredura; volta ao último intervalo gravado.
    const outro = JSON.parse(await readFile(path, 'utf8'))
    outro.fileCursors[0].offset = -1
    await writeFile(path, JSON.stringify(outro), 'utf8')
    const terceira = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 10) })
    assert.notEqual(terceira.result, 'lancou', terceira.erro)
    assert.deepEqual(terceira.scan.coverage.recoveredCursors.map((item) => item.reason), ['cursor-ausente'])
    assert.equal(terceira.scan.activitiesProcessed, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function estadoV2(at = '2026-09-09T10:00:00.000Z') {
  return {
    schemaVersion: 2,
    store: { id: 'omni-local-daily-scan', createdAt: at, updatedAt: at },
    lastAutomaticCheckAt: null,
    activatedSessionFingerprints: ['c'.repeat(64)],
    fileCursors: [{ pathFingerprint: 'd'.repeat(64), offset: 123, size: 456, date: '2026-09-09' }],
    capturedLiveEvidence: ['a'.repeat(64)],
    processedEvidence: ['b'.repeat(64)],
    scans: [
      { id: 'daily-scan-1', date: '2026-09-08', completedAt: '2026-09-08T23:00:00.000Z' },
      { id: 'daily-scan-2', date: '2026-09-09', completedAt: '2026-09-09T23:00:00.000Z' }
    ]
  }
}

test('estado v2 migra para v3 com backup, cursores sem data e piso no primeiro dia varrido', async () => {
  const { root, home } = await casaTemporaria('migracao-v3')
  const path = caminhoDaVarredura(home)
  try {
    await mkdir(join(home, 'learning'), { recursive: true })
    const raw = `${JSON.stringify(estadoV2(), null, 2)}\n`
    await writeFile(path, raw, 'utf8')
    const migrado = await lerEstadoVarredura(home)
    assert.equal(migrado.schemaVersion, 3)
    assert.equal(await readFile(`${path}.v2.backup`, 'utf8').catch(() => null), raw)
    assert.deepEqual(migrado.fileCursors, [{ pathFingerprint: 'd'.repeat(64), offset: 123, size: 456 }])
    assert.equal(migrado.coverage.method, 'interval-v1')
    assert.equal(migrado.coverage.floor, local('2026-09-08', 0).toISOString())
    assert.equal(migrado.coverage.migratedFrom.schemaVersion, 2)
    assert.deepEqual(migrado.processedEvidence, ['b'.repeat(64)])
    assert.deepEqual(migrado.scans.map((scan) => scan.date), ['2026-09-08', '2026-09-09'])
    assert.equal(JSON.parse(await readFile(path, 'utf8')).schemaVersion, 3)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[G4] raiz divergente nao migra o v2: leitura explicita, nada gravado, raiz antiga intacta', async () => {
  const { root, home, projects } = await casaTemporaria('migracao-recusada')
  const path = caminhoDaVarredura(home)
  try {
    await mkdir(join(home, 'learning'), { recursive: true })
    const raw = `${JSON.stringify(estadoV2(), null, 2)}\n`
    await writeFile(path, raw, 'utf8')
    const result = await comMigracaoRecusada('raiz-divergente', () =>
      varrer(home, { date: D, projectsRoot: projects, now: local(D, 12) }))
    assert.equal(result.result, 'unavailable', 'a raiz divergente migrou ou varreu o estado da raiz instalada')
    assert.equal(result.reason, 'migracao-recusada')
    const leitura = await comMigracaoRecusada('raiz-divergente', () => lerEstadoVarredura(home))
    assert.equal(leitura.degraded?.reason, 'migracao-recusada')
    assert.equal(leitura.degraded.readOnly, true)
    assert.equal(leitura.schemaVersion, 3)
    assert.equal(await readFile(path, 'utf8'), raw)
    assert.equal(existsSync(`${path}.v2.backup`), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('estado mais novo que o codigo: le degradado sem gravar e nunca lanca', async () => {
  const { root, home, projects } = await casaTemporaria('estado-futuro')
  const path = caminhoDaVarredura(home)
  try {
    await mkdir(join(home, 'learning'), { recursive: true })
    const futuro = { ...estadoV2(), schemaVersion: 4, scans: [{ id: 'x', date: D, completedAt: local(D, 9).toISOString() }] }
    const raw = `${JSON.stringify(futuro)}\n`
    await writeFile(path, raw, 'utf8')
    const result = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12) })
    assert.equal(result.result, 'unavailable', result.erro)
    assert.equal(result.reason, 'estado-mais-novo-que-o-codigo')
    let leitura
    await assert.doesNotReject(async () => { leitura = await lerEstadoVarredura(home) })
    assert.equal(leitura.degraded.reason, 'estado-mais-novo-que-o-codigo')
    assert.equal(leitura.scans.length, 1)
    assert.equal(await readFile(path, 'utf8'), raw)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('contrato da varredura declara a cobertura por intervalo e os quatro resultados', async () => {
  const contrato = JSON.parse(await readFile(new URL('../contratos/aprendizado/varredura-diaria.json', import.meta.url), 'utf8'))
  assert.equal(contrato.coverage?.method, 'interval-v1')
  assert.equal(contrato.coverage.storeSchemaVersion, 3)
  assert.deepEqual(contrato.coverage.results, ['completed', 'partial', 'no-new-work', 'unavailable'])
  assert.equal(contrato.coverage.completedNeverWithGaps, true)
  assert.deepEqual(contrato.coverage.gapReasons, ['limite-de-arquivos', 'limite-de-bytes', 'sem-acesso', 'linha-invalida'])
  // EN5.12b: o trecho herdado não é coberto até reconciliar; lacuna que some fica com estado.
  assert.equal(contrato.coverage.historicalRecovery?.inheritedIsCovered, false)
  assert.equal(contrato.coverage.historicalRecovery.completedWhileUnreconciled, false)
  assert.ok(Number.isInteger(contrato.coverage.historicalRecovery.maximumBytesPerScan))
  assert.ok(contrato.coverage.historicalRecovery.maximumBytesPerScan <= contrato.maximumBytesPerScan)
  assert.deepEqual(contrato.coverage.gapPersistence?.states, ['aberta', 'fonte-ausente', 'inacessivel'])
})

// ---------------------------------------------------------------------------------------------
// EN5.12b: o trecho herdado do v2 (antes do offset herdado) não conta como coberto. Ele é relido
// por replay idempotente (a evidência processada impede duplicar), limitado pelo orçamento e
// retomado entre execuções; enquanto não reconcilia, nada diz completo. Lacuna de arquivo que some
// fica registrada com estado até ser resolvida ou arquivada com motivo.

const sha = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const evidencia = (sessionId, uuid) => sha(`${sessionId}:${uuid}:user`)
const impressao = (path) => sha(path.toLowerCase())

function normalizado(texto) {
  return String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

async function memoriasCom(home, trecho) {
  const memoria = await lerMemoria(home)
  return [...memoria.confirmed, ...memoria.candidates].filter((item) => normalizado(item.text).includes(trecho)).length
}

// Estado v2 como a v2 deixava: cursor por arquivo com data, evidência do que ela processou e as
// varreduras gravadas (o piso migrado é o primeiro dia delas).
function v2Com({ cursores, processadas, ativadas = [], varreduras }) {
  const at = varreduras[0].completedAt
  return {
    schemaVersion: 2,
    store: { id: 'omni-local-daily-scan', createdAt: at, updatedAt: at },
    lastAutomaticCheckAt: null,
    activatedSessionFingerprints: ativadas,
    fileCursors: cursores,
    capturedLiveEvidence: [],
    processedEvidence: processadas,
    scans: varreduras.map((scan, index) => ({ id: `daily-scan-v2-${index}`, ...scan }))
  }
}

async function gravarV2(home, estado) {
  await mkdir(join(home, 'learning'), { recursive: true })
  await writeFile(caminhoDaVarredura(home), `${JSON.stringify(estado, null, 2)}\n`, 'utf8')
}

// O caso real da janela perdida: a v2 varreu D às 22 h; um pedido das 23:30 de D foi gravado depois;
// a varredura v2 de D+1 pulou a linha (data diferente) e levou o offset até o fim do arquivo.
async function janelaPerdidaDaV2(projects, home) {
  const path = join(projects, 'janela-v2.jsonl')
  const s = 'sessao-janela-v2'
  await writeFile(path, linhas([
    ativacao(s, local(D, 8)),
    pedido(s, 'p1', local(D, 21), 'Prefiro tabelas curtas no resumo.'),
    resposta(s, 'r1', local(D, 21, 1))
  ]), 'utf8')
  await appendFile(path, linhas([
    pedido(s, 'p2', local(D, 23, 30), 'Prefiro listas numeradas para passos.'),
    resposta(s, 'r2', local(D, 23, 31)),
    pedido(s, 'p3', local(D1, 9), 'Prefiro titulos objetivos nos relatorios.'),
    resposta(s, 'r3', local(D1, 9, 1))
  ]), 'utf8')
  const tamanho = (await stat(path)).size
  await gravarV2(home, v2Com({
    cursores: [{ pathFingerprint: impressao(path), offset: tamanho, size: tamanho, date: D1 }],
    processadas: [evidencia(s, 'p1'), evidencia(s, 'p3')],
    ativadas: [sha(s)],
    varreduras: [
      { date: D, completedAt: local(D, 22).toISOString() },
      { date: D1, completedAt: local(D1, 10).toISOString() }
    ]
  }))
  return { path, s, tamanho }
}

test('[EN5.12b] v2 que passou por cima da linha: a migracao recupera o pedido perdido uma unica vez', async () => {
  const { root, home, projects } = await casaTemporaria('historico-janela')
  try {
    const { s } = await janelaPerdidaDaV2(projects, home)
    const recuperacao = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 10, 30) })
    assert.notEqual(recuperacao.result, 'lancou', recuperacao.erro)
    assert.equal(recuperacao.scan.coverage.historical?.activitiesProcessed, 1, 'o pedido das 23:30 que a v2 pulou nao foi recuperado')
    assert.deepEqual(recuperacao.scan.coverage.historical.activitiesByDay, { [D]: 1 })
    assert.equal(recuperacao.scan.activitiesProcessed, 1)
    assert.equal(recuperacao.scan.activitiesAlreadyKnown, 2, 'o que a v2 ja tinha processado foi reprocessado')
    assert.equal(await memoriasCom(home, 'listas numeradas'), 1)
    // A v2 processou p1 e p3: se o replay os reprocessasse, a memoria deles apareceria agora.
    assert.equal(await memoriasCom(home, 'tabelas curtas'), 0)
    assert.equal(await memoriasCom(home, 'titulos objetivos'), 0)
    assert.equal(recuperacao.result, 'completed')
    assert.equal(recuperacao.scan.coverage.historical.status, 'reconciliada')

    // Reconciliado: não relê o herdado nem duplica.
    const depois = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 10, 40) })
    assert.equal(depois.result, 'no-new-work')
    assert.equal(depois.scan.activitiesProcessed, 0)
    assert.equal(depois.scan.coverage.historical.files, 0)
    assert.equal(await memoriasCom(home, 'listas numeradas'), 1)
    const estado = await lerEstadoVarredura(home)
    assert.equal(estado.processedEvidence.filter((item) => item === evidencia(s, 'p2')).length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[EN5.12b] enquanto o historico nao reconcilia o resultado nao e completo e a cobertura historica e nao comprovada', async () => {
  const { root, home, projects } = await casaTemporaria('historico-pendente')
  try {
    const { path, s, tamanho } = await janelaPerdidaDaV2(projects, home)
    // Um segundo arquivo que a v2 leu e que já não existe: o trecho herdado dele não tem como provar.
    const estadoV2Gravado = JSON.parse(await readFile(caminhoDaVarredura(home), 'utf8'))
    const fantasma = impressao(join(projects, 'sumiu.jsonl'))
    estadoV2Gravado.fileCursors.push({ pathFingerprint: fantasma, offset: 900, size: 900, date: D1 })
    await writeFile(caminhoDaVarredura(home), JSON.stringify(estadoV2Gravado), 'utf8')

    const migrado = await lerEstadoVarredura(home)
    assert.equal(migrado.coverageSummary?.historicalRecovery?.status, 'nao-comprovada', 'o trecho herdado do v2 foi declarado coberto')
    assert.equal(migrado.coverageSummary.historicalRecovery.proven, false)
    assert.equal(migrado.coverageSummary.historicalRecovery.pendingFiles, 2)
    assert.equal(migrado.coverageSummary.historicalRecovery.pendingBytes, tamanho + 900)
    assert.equal(migrado.coverageSummary.provenCoverage.coveredUntil, null)

    // Trabalho novo que consome todo o orçamento: o replay fica para depois.
    const novo = linhas([pedido(s, 'p4', local(D1, 11), 'Prefiro datas no formato dia mes ano.'), resposta(s, 'r4', local(D1, 11, 1))])
    await appendFile(path, novo, 'utf8')
    const adiada = await varrer(home, {
      date: D1, projectsRoot: projects, now: local(D1, 11, 30), limits: { maximumBytesPerScan: Buffer.byteLength(novo) }
    })
    assert.notEqual(adiada.result, 'lancou', adiada.erro)
    assert.equal(adiada.scan.coverage.newResult, 'completed')
    assert.deepEqual(adiada.scan.coverage.gaps, [])
    assert.equal(adiada.result, 'partial', 'resultado completo com o trecho herdado sem reconciliar')
    assert.equal(adiada.scan.coverage.coveredUntil, null)
    assert.equal(adiada.scan.coverage.newCoveredUntil, local(D1, 11, 30).toISOString())
    assert.equal(adiada.scan.coverage.historical.status, 'nao-comprovada')
    assert.deepEqual(adiada.scan.coverage.historical.deferred.map((item) => item.reason), ['limite-de-bytes'])
    const estado = await lerEstadoVarredura(home)
    assert.equal(estado.coverage.sources[0].coveredUntil, null, 'o fim coberto avancou sobre o passado nao lido')
    assert.equal(estado.coverage.sources[0].historicalCoverage, 'nao-comprovada')

    // Sem limite: o arquivo real reconcilia, o que sumiu continua não comprovado.
    const real = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 11, 40) })
    assert.equal(real.scan.coverage.historical.activitiesProcessed, 1)
    assert.equal(real.result, 'partial')
    assert.deepEqual(real.scan.coverage.historical.byState, { reconciliado: 1, 'fonte-ausente': 1 })
    const pendente = (await lerEstadoVarredura(home)).coverage.historical[0].files.find((file) => file.pathFingerprint === fantasma)
    assert.equal(pendente.state, 'fonte-ausente')
    assert.equal(pendente.stateSince, local(D1, 11, 30).toISOString())

    // Sai só arquivado, com motivo e trilha; aí a cobertura fecha.
    const arquivada = await arquivarLacunaDaVarredura(home, { key: pendente.key, motivo: 'transcricao apagada pela limpeza do Claude Code', now: local(D1, 11, 45) })
    assert.equal(arquivada.result, 'archived')
    const fechada = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 11, 50) })
    assert.equal(fechada.result, 'no-new-work')
    const final = await lerEstadoVarredura(home)
    // EN5.12c: arquivar encerra a pendência com justificativa, não prova cobertura.
    assert.equal(final.coverageSummary.historicalRecovery.status, 'reconciliada-com-ressalva')
    assert.equal(final.coverageSummary.historicalRecovery.proven, false)
    assert.equal(final.coverage.archivedGaps[0].kind, 'historico')
    assert.equal(final.coverage.archivedGaps[0].archiveReason, 'transcricao apagada pela limpeza do Claude Code')
    assert.equal(final.coverage.sources[0].coveredUntil, local(D1, 11, 50).toISOString())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[EN5.12b] replay limitado por bytes retoma na execucao seguinte sem duplicar nem pular', async () => {
  const { root, home, projects } = await casaTemporaria('historico-retomado')
  const path = join(projects, 'retomado.jsonl')
  const s = 'sessao-retomada'
  const textos = [
    'Prefiro resumo com tres bullets.',
    'Prefiro tabelas com cabecalho fixo.',
    'Prefiro graficos sem legenda redundante.',
    'Prefiro anexos nomeados por data.'
  ]
  try {
    const lista = [ativacao(s, local(D, 8, 30))]
    textos.forEach((texto, index) => {
      lista.push(pedido(s, `q${index}`, local(D, 9, index * 10), texto), resposta(s, `a${index}`, local(D, 9, index * 10 + 1)))
    })
    await writeFile(path, linhas(lista), 'utf8')
    const tamanho = (await stat(path)).size
    // A v2 varreu D às 8 h e D+1 às 10 h; na de D+1 pulou as quatro linhas de D e foi ao fim.
    await gravarV2(home, v2Com({
      cursores: [{ pathFingerprint: impressao(path), offset: tamanho, size: tamanho, date: D1 }],
      processadas: [],
      varreduras: [
        { date: D, completedAt: local(D, 8).toISOString() },
        { date: D1, completedAt: local(D1, 10).toISOString() }
      ]
    }))
    // Orçamento até o fim da segunda resposta: a segunda atividade fica aberta e recua.
    const orcamento = Buffer.byteLength(linhas(lista.slice(0, 5)))
    const primeira = await varrer(home, {
      date: D1, projectsRoot: projects, now: local(D1, 12), limits: { maximumHistoricalBytesPerScan: orcamento }
    })
    assert.notEqual(primeira.result, 'lancou', primeira.erro)
    assert.equal(primeira.result, 'partial')
    assert.equal(primeira.scan.coverage.historical?.activitiesProcessed, 1)
    assert.deepEqual(primeira.scan.coverage.historical.deferred.map((item) => item.reason), ['limite-de-bytes'])
    const meio = (await lerEstadoVarredura(home)).coverage.historical[0].files[0]
    assert.equal(meio.state, 'em-recuperacao')
    assert.equal(meio.next, Buffer.byteLength(linhas(lista.slice(0, 3))), 'o replay nao parou no pedido aberto')

    const segunda = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 12, 10) })
    assert.equal(segunda.scan.coverage.historical.intervals[0].from, primeira.scan.coverage.historical.intervals[0].to, 'a retomada nao continuou de onde parou')
    assert.equal(segunda.scan.coverage.historical.activitiesProcessed, 3)
    assert.equal(segunda.result, 'completed')
    for (const trecho of ['tres bullets', 'cabecalho fixo', 'sem legenda', 'nomeados por data']) {
      assert.equal(await memoriasCom(home, trecho), 1, `memoria de "${trecho}" duplicada ou perdida`)
    }
    const estado = await lerEstadoVarredura(home)
    assert.equal(estado.coverageSummary.historicalRecovery.status, 'reconciliada')
    assert.equal(new Set(estado.processedEvidence).size, estado.processedEvidence.length)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[EN5.12b] lacuna de arquivo aberto que some da listagem continua registrada ate ser arquivada', async () => {
  const { root, home, projects } = await casaTemporaria('lacuna-persistente')
  try {
    for (const [nome, hora] of [['velho', 8], ['novo', 9]]) {
      const s = `sessao-${nome}`
      const path = join(projects, `${nome}.jsonl`)
      await writeFile(path, linhas([
        ativacao(s, local(D, hora)),
        pedido(s, `p-${nome}`, local(D, hora, 5), `Prefiro o arquivo ${nome} resumido.`),
        resposta(s, `r-${nome}`, local(D, hora, 6))
      ]), 'utf8')
      await utimes(path, local(D, hora, 10), local(D, hora, 10))
    }
    const primeira = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12), limits: { maximumFilesPerScan: 1 } })
    assert.deepEqual(primeira.scan.coverage.gaps.map((gap) => gap.reason), ['limite-de-arquivos'])
    const aberta = (await lerEstadoVarredura(home)).coverage.openGaps[0]
    assert.equal(aberta.pathFingerprint, impressao(join(projects, 'velho.jsonl')))

    await rm(join(projects, 'velho.jsonl'))
    const sumiu = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 10) })
    assert.equal(sumiu.result, 'partial', 'a lacuna do arquivo que sumiu foi apagada e a cobertura disse completo')
    const estado = await lerEstadoVarredura(home)
    assert.deepEqual(estado.coverage.openGaps.map((gap) => [gap.key, gap.reason, gap.state]), [[aberta.key, 'limite-de-arquivos', 'fonte-ausente']])
    assert.equal(estado.coverage.openGaps[0].stateSince, local(D, 12, 10).toISOString())
    assert.equal(estado.coverage.openGaps[0].firstSeenAt, local(D, 12).toISOString())
    assert.equal(estado.coverage.sources[0].coveredUntil, null)

    const deNovo = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 20) })
    assert.equal(deNovo.result, 'partial')
    assert.equal(deNovo.scan.coverage.persistedGaps[0].stateSince, local(D, 12, 10).toISOString(), 'a data do estado foi reescrita')

    const arquivada = await arquivarLacunaDaVarredura(home, { key: aberta.key, motivo: 'arquivo removido pelo dono', now: local(D, 12, 25) })
    assert.equal(arquivada.result, 'archived')
    await assert.rejects(arquivarLacunaDaVarredura(home, { key: aberta.key, motivo: '' }), /motivo/)
    // A mesma saída pelo cli: chave já arquivada não é achada de novo.
    const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url))
    const pelaCli = spawnSync(process.execPath, [cli, 'varredura-arquivar', '--chave', aberta.key, '--motivo', 'repetido'], {
      encoding: 'utf8', env: { ...process.env, OMNI_HOME: home }, windowsHide: true
    })
    assert.equal(pelaCli.status, 0, pelaCli.stderr)
    assert.equal(JSON.parse(pelaCli.stdout).dailyAudit.result, 'not-found')
    const fechada = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 30) })
    assert.equal(fechada.result, 'no-new-work')
    const final = await lerEstadoVarredura(home)
    assert.deepEqual(final.coverage.openGaps, [])
    assert.deepEqual(
      final.coverage.archivedGaps.map((gap) => [gap.kind, gap.key, gap.state, gap.archiveReason, gap.archivedAt]),
      [['lacuna', aberta.key, 'fonte-ausente', 'arquivo removido pelo dono', local(D, 12, 25).toISOString()]]
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[EN5.12b] consulta separa cobertura nova da recuperacao historica (lerEstadoVarredura e cli)', async () => {
  const { root, home, projects } = await casaTemporaria('historico-consulta')
  try {
    const { path, s } = await janelaPerdidaDaV2(projects, home)
    const novo = linhas([pedido(s, 'p4', local(D1, 11), 'Prefiro datas no formato dia mes ano.'), resposta(s, 'r4', local(D1, 11, 1))])
    await appendFile(path, novo, 'utf8')
    const adiada = await varrer(home, {
      date: D1, projectsRoot: projects, now: local(D1, 11, 30), limits: { maximumBytesPerScan: Buffer.byteLength(novo) }
    })
    assert.notEqual(adiada.result, 'lancou', adiada.erro)

    const conferir = (resumo, onde) => {
      assert.equal(resumo?.newCoverage?.coveredUntil, local(D1, 11, 30).toISOString(), `${onde}: cobertura nova ausente`)
      assert.equal(resumo.newCoverage.lastResult, 'completed', onde)
      assert.equal(resumo.provenCoverage.coveredUntil, null, `${onde}: a cobertura nova foi apresentada como comprovada`)
      assert.equal(resumo.provenCoverage.lastResult, 'partial', onde)
      assert.equal(resumo.historicalRecovery.status, 'nao-comprovada', onde)
      assert.equal(resumo.historicalRecovery.origin, 'v2-offsets', onde)
      assert.equal(resumo.historicalRecovery.pendingFiles, 1, onde)
    }
    conferir((await lerEstadoVarredura(home)).coverageSummary, 'lerEstadoVarredura')
    const env = { ...process.env, OMNI_HOME: home }
    const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url))
    for (const acao of ['varreduras', 'estado']) {
      const run = spawnSync(process.execPath, [cli, acao], { encoding: 'utf8', env, windowsHide: true })
      assert.equal(run.status, 0, run.stderr)
      conferir(JSON.parse(run.stdout).dailyAudit?.coverageSummary, `cli ${acao}`)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[EN5.12b] v3 gravado pelo EN5.12 sem registro historico rele do inicio ate o cursor e recupera sem duplicar', async () => {
  const { root, home, projects } = await casaTemporaria('historico-v3-antigo')
  try {
    const { s } = await janelaPerdidaDaV2(projects, home)
    // O que o EN5.12 gravava ao migrar: cursores sem data, sem `historical` nem `archivedGaps`.
    const v2 = JSON.parse(await readFile(caminhoDaVarredura(home), 'utf8'))
    const v3Antigo = {
      ...v2,
      schemaVersion: 3,
      fileCursors: v2.fileCursors.map(({ pathFingerprint, offset, size }) => ({ pathFingerprint, offset, size })),
      coverage: { method: 'interval-v1', floor: local(D, 0).toISOString(), migratedFrom: { schemaVersion: 2, at: local(D1, 10, 5).toISOString() }, sources: [], openGaps: [] }
    }
    await writeFile(caminhoDaVarredura(home), JSON.stringify(v3Antigo), 'utf8')
    const lido = await lerEstadoVarredura(home)
    assert.equal(lido.coverageSummary?.historicalRecovery?.origin, 'v3-sem-registro-historico')
    assert.equal(lido.coverageSummary.historicalRecovery.status, 'nao-comprovada')
    const recuperacao = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 10, 30) })
    assert.equal(recuperacao.scan?.coverage?.historical?.activitiesProcessed, 1, recuperacao.erro)
    assert.equal(recuperacao.result, 'completed')
    assert.equal(await memoriasCom(home, 'listas numeradas'), 1)
    assert.equal(await memoriasCom(home, 'tabelas curtas'), 0)
    assert.equal((await lerEstadoVarredura(home)).processedEvidence.filter((item) => item === evidencia(s, 'p2')).length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[EN5.12b] atividade aberta na fronteira do offset herdado passa a cobertura nova e entra uma vez', async () => {
  const { root, home, projects } = await casaTemporaria('historico-fronteira')
  const path = join(projects, 'fronteira.jsonl')
  const s = 'sessao-fronteira'
  try {
    const antes = linhas([
      ativacao(s, local(D, 8)),
      pedido(s, 'p1', local(D, 9), 'Prefiro respostas com exemplo concreto.')
    ])
    await writeFile(path, `${antes}${linhas([resposta(s, 'r1', local(D, 9, 1))])}`, 'utf8')
    const tamanho = (await stat(path)).size
    // A v2 parou entre o pedido e a resposta: o offset herdado corta a atividade ao meio.
    await gravarV2(home, v2Com({
      cursores: [{ pathFingerprint: impressao(path), offset: Buffer.byteLength(antes), size: tamanho, date: D }],
      processadas: [],
      ativadas: [sha(s)],
      varreduras: [{ date: D, completedAt: local(D, 9, 0).toISOString() }]
    }))
    const primeira = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12) })
    assert.equal(primeira.scan?.coverage?.historical?.handedOver, 1, primeira.erro)
    assert.equal(primeira.scan.coverage.historical.status, 'reconciliada')
    const cursor = (await lerEstadoVarredura(home)).fileCursors.find((item) => item.pathFingerprint === impressao(path))
    assert.equal(cursor.offset, Buffer.byteLength(linhas([ativacao(s, local(D, 8))])), 'o cursor novo nao recuou ate o pedido aberto')
    const segunda = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 10) })
    assert.equal(primeira.scan.activitiesProcessed + segunda.scan.activitiesProcessed, 1)
    assert.equal(segunda.result, 'completed')
    assert.equal(await memoriasCom(home, 'exemplo concreto'), 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// EN5.12c: comprovado só quando tudo foi relido de fato. Arquivar (fonte extinta) e linha ilegível
// encerram a pendência com ressalva, em estado final estável que não reprocessa; mtime não prova
// nada; a fronteira antiga de um v3 legado não aparece como comprovada antes do replay.

test('[EN5.12c] arquivar a unica fonte ausente encerra com ressalva, nao prova, e o estado e estavel', async () => {
  const { root, home, projects } = await casaTemporaria('historico-arquivado')
  try {
    const fantasma = impressao(join(projects, 'sumiu.jsonl'))
    await gravarV2(home, v2Com({
      cursores: [{ pathFingerprint: fantasma, offset: 900, size: 900, date: D }],
      processadas: [],
      varreduras: [{ date: D, completedAt: local(D, 8).toISOString() }]
    }))
    const antes = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12) })
    assert.equal(antes.result, 'partial', antes.erro)
    const chave = (await lerEstadoVarredura(home)).coverage.historical[0].files[0].key
    assert.equal((await arquivarLacunaDaVarredura(home, { key: chave, motivo: 'transcricao apagada', now: local(D, 12, 5) })).result, 'archived')

    const depois = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 10) })
    assert.equal(depois.result, 'no-new-work', 'a ressalva virou pendencia eterna')
    assert.equal(depois.scan.coverage.historical.status, 'reconciliada-com-ressalva', 'arquivar foi tratado como prova de cobertura')
    const estado = await lerEstadoVarredura(home)
    const resumo = estado.coverageSummary
    assert.equal(resumo.historicalRecovery.status, 'reconciliada-com-ressalva')
    assert.equal(resumo.historicalRecovery.proven, false)
    assert.equal(resumo.historicalRecovery.reservation?.archivedFiles, 1)
    assert.equal(resumo.provenCoverage.proven, false)
    assert.equal(resumo.provenCoverage.coveredUntil, null, 'fim coberto apresentado como comprovado com fonte arquivada')
    assert.equal(resumo.provenCoverage.claimedCoveredUntil, local(D, 12, 10).toISOString())
    const arquivado = estado.coverage.historical[0].files[0]
    assert.deepEqual([arquivado.state, arquivado.archiveReason, arquivado.stateSince], ['arquivado', 'transcricao apagada', local(D, 12, 5).toISOString()])

    // Estável: não volta a pendente, não relê, não muda a data.
    const outra = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 20) })
    assert.equal(outra.result, 'no-new-work')
    assert.equal(outra.scan.coverage.historical.files, 0)
    assert.deepEqual(outra.scan.coverage.historical.deferred, [])
    const ainda = (await lerEstadoVarredura(home)).coverage.historical[0].files[0]
    assert.deepEqual([ainda.state, ainda.stateSince], ['arquivado', local(D, 12, 5).toISOString()])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[EN5.12c] linha invalida no historico reconcilia com ressalva, nao como comprovada; mtime nao prova', async () => {
  const { root, home, projects } = await casaTemporaria('historico-linha-invalida')
  const path = join(projects, 'invalida.jsonl')
  const s = 'sessao-invalida'
  try {
    await writeFile(path, linhas([
      ativacao(s, local(D, 8)),
      '{"isto nao e json',
      pedido(s, 'p1', local(D, 9), 'Prefiro codigo comentado em portugues.'),
      resposta(s, 'r1', local(D, 9, 1))
    ]), 'utf8')
    const tamanho = (await stat(path)).size
    // mtime anterior ao piso: não pode servir de prova para dar o arquivo por reconciliado sem reler.
    await utimes(path, local('2026-09-01', 8), local('2026-09-01', 8))
    await gravarV2(home, v2Com({
      cursores: [{ pathFingerprint: impressao(path), offset: tamanho, size: tamanho, date: D1 }],
      processadas: [],
      ativadas: [sha(s)],
      varreduras: [{ date: D, completedAt: local(D, 8, 30).toISOString() }]
    }))
    const primeira = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12) })
    assert.equal(primeira.scan?.coverage?.historical?.activitiesProcessed, 1, 'o arquivo foi dado por reconciliado pelo mtime, sem reler')
    assert.equal(await memoriasCom(home, 'comentado em portugues'), 1)
    assert.equal(primeira.scan.coverage.historical.status, 'reconciliada-com-ressalva', 'linha ilegivel reconciliou como comprovada')
    assert.equal(primeira.result, 'completed')
    const estado = await lerEstadoVarredura(home)
    const arquivo = estado.coverage.historical[0].files[0]
    assert.deepEqual([arquivo.state, arquivo.invalidLines, arquivo.detail], ['reconciliado-com-ressalva', 1, 'linhas-invalidas'])
    assert.equal(estado.coverageSummary.historicalRecovery.proven, false)
    assert.deepEqual(estado.coverageSummary.historicalRecovery.reservation, { archivedFiles: 0, filesWithInvalidLines: 1, invalidLines: 1 })
    assert.equal(estado.coverageSummary.provenCoverage.coveredUntil, null)

    // Ressalva é estado final: não relê nem conta de novo.
    const segunda = await varrer(home, { date: D, projectsRoot: projects, now: local(D, 12, 10) })
    assert.equal(segunda.result, 'no-new-work')
    assert.equal(segunda.scan.coverage.historical.files, 0)
    assert.equal((await lerEstadoVarredura(home)).coverage.historical[0].files[0].invalidLines, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('[EN5.12c] v3 legado com coveredUntil: o resumo nao mostra a fronteira antiga como comprovada antes do replay', async () => {
  const { root, home, projects } = await casaTemporaria('historico-legado-coberto')
  try {
    await janelaPerdidaDaV2(projects, home)
    const v2 = JSON.parse(await readFile(caminhoDaVarredura(home), 'utf8'))
    const fronteiraAntiga = local(D1, 10).toISOString()
    await writeFile(caminhoDaVarredura(home), JSON.stringify({
      ...v2,
      schemaVersion: 3,
      fileCursors: v2.fileCursors.map(({ pathFingerprint, offset, size }) => ({ pathFingerprint, offset, size })),
      coverage: {
        method: 'interval-v1',
        floor: local(D, 0).toISOString(),
        migratedFrom: { schemaVersion: 2, at: local(D1, 10, 5).toISOString() },
        sources: [{ source: 'claude-code-jsonl', coveredUntil: fronteiraAntiga, lagMs: 0, lastResult: 'completed', lastScanId: 'daily-scan-legado', unavailableSince: null, unavailableReason: null }],
        openGaps: []
      }
    }), 'utf8')
    const lido = (await lerEstadoVarredura(home)).coverageSummary
    assert.equal(lido.historicalRecovery.status, 'nao-comprovada')
    assert.equal(lido.provenCoverage.coveredUntil, null, 'a fronteira antiga apareceu como comprovada antes do replay')
    assert.equal(lido.provenCoverage.claimedCoveredUntil, fronteiraAntiga)
    assert.equal(lido.provenCoverage.proven, false)

    const replay = await varrer(home, { date: D1, projectsRoot: projects, now: local(D1, 10, 30) })
    assert.equal(replay.result, 'completed', replay.erro)
    const depois = (await lerEstadoVarredura(home)).coverageSummary
    assert.equal(depois.historicalRecovery.status, 'reconciliada')
    assert.equal(depois.provenCoverage.proven, true)
    assert.equal(depois.provenCoverage.coveredUntil, local(D1, 10, 30).toISOString())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
