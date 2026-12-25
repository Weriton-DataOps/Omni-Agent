// EN5.12 · RF.2 (AC37; V36): cobertura da revisão noturna por intervalo, não por data.
// O cursor é por arquivo e por offset; linha de outra data não é pulada com o cursor avançando;
// arquivo pulado vira lacuna registrada; o resultado é completo, parcial, sem trabalho novo ou
// indisponível, e completo nunca convive com lacuna. Tudo em casas e pastas temporárias.
// Os horários são locais (new Date(ano, mês, dia, hora)): a fronteira do dia é a da máquina.
import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comMigracaoRecusada } from '../runtime/casa/banco.mjs'
import { caminhoDaVarredura, lerEstadoVarredura, varrerAtividadesDoDia } from '../runtime/varredura-diaria.mjs'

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
})
