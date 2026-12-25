import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { diagnosticarRuntime } from '../runtime/diagnostico.mjs'
import { consultarCapacidadesOvercore } from '../runtime/overcore-task-flow.mjs'
import { abrirTurnoAuditoria, registrarAcaoAuditoria } from '../runtime/auditoria-autocorrecao.mjs'
import { verificarIntegridadeRelease } from '../runtime/integridade-release.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { caminhoDaAutomacaoFalhas, sincronizarAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { registrarDegradacao } from '../runtime/casa/banco.mjs'

async function ambiente() {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-diagnostic-hook-'))
  return { raiz, env: { ...process.env, OMNI_HOME: join(raiz, 'omni-home'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') } }
}

// EN1.2 (P0-3): antes este teste afirmava o briefing inteiro, que só cabia (4.614 car.)
// rebaixando a RULES de 8 para 2 linhas sob o aviso de "preservadas". Invertido: a RULES
// fica inteira; o briefing entra inteiro ou sai inteiro, listado no aviso.
test('diagnostico legado no hook real mantém a RULES inteira e o briefing entra inteiro ou sai listado no aviso', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-diagnostico-legado'
  try {
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' }, env)
    for (let n = 0; n < 3; n++) await registrarFalha(env.OMNI_HOME, {
      agent: 'omni', action: 'executar Bash', failureClass: 'permission',
      signature: 'diagnostico legado sem recibo', evidenceId: `legacy-proof-${n}` })
    const store = await sincronizarAutomacaoFalhas(env.OMNI_HOME)
    Object.assign(store.jobs[0], { state: 'needs-owner', authorityFingerprint: 'a'.repeat(64),
      reasonClass: 'owner-authority', requiredEffectFingerprint: 'b'.repeat(64),
      targetFingerprint: 'c'.repeat(64), attempts: 6, strategyFingerprints: ['d'.repeat(64)] })
    await writeFile(caminhoDaAutomacaoFalhas(env.OMNI_HOME), JSON.stringify(store))
    const output = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'continue o trabalho' }, env)
    const context = output.hookSpecificOutput.additionalContext
    assert.ok(context.length <= 9_900)
    assert.match(context, /PERSONALIDADE omni-persona-v3-candidate/)
    if (/CONTEXTO AUXILIAR TRUNCADO/.test(context)) assert.match(context, /Regras obrigatórias \(RULES\): inteiras\./)
    assert.doesNotMatch(context, /rebaixad/)
    if (/<\/failure-dispatch-briefing>/.test(context)) {
      assert.match(context, /\[failure-dispatch-required\][\s\S]*diagnóstico local somente leitura[\s\S]*<\/failure-dispatch-briefing>/)
    } else {
      assert.match(context, /Saíram: [^.]*turn:automation/)
      assert.doesNotMatch(context, /failure-dispatch-briefing|diagnóstico local somente leitura/, 'nenhum fragmento do briefing que saiu')
    }
  } finally { await rm(raiz, { recursive: true, force: true }) }
})

test('diagnostico canonico integro conta como leitura e comando anexado nao herda excecao', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omni-diagnostic-audit-'))
  try {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const integrity = await verificarIntegridadeRelease(root)
    const session = 'diagnostic-audit-test'
    await abrirTurnoAuditoria(home, { session_id: session, prompt: 'verifique estado' })
    const command = `powershell -NoProfile -ExecutionPolicy Bypass -File "${join(root, 'scripts', 'omni.ps1')}" diagnostico --sessao ${session}`
    const record = suffix => registrarAcaoAuditoria(home, { session_id: session,
      hook_event_name: 'PostToolUse', tool_use_id: `diagnostic-${suffix}`, tool_name: 'Bash',
      tool_input: { command: command + suffix } })
    assert.equal((await record('')).action.effect, integrity.status === 'verified' ? 'verification' : 'execution')
    assert.equal((await record('; Set-Content arquivo.txt alterado')).action.effect, 'mutation')
    assert.notEqual((await record(' | node -e "console.log(1)"')).action.effect, 'verification')
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('diagnostico sem store nao cria nada nem inventa sessao carregada', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omni-diagnostic-'))
  try {
    const result = await diagnosticarRuntime(home, fileURLToPath(new URL('../', import.meta.url)), 'session-missing', {})
    assert.equal(result.loadedSession, null)
    assert.equal(result.failures.readOnly, true)
    assert.equal(result.overcore.status, 'unverified')
    assert.equal(result.degradacoes?.registro, 'ausente')
    assert.deepEqual(await readdir(home), [])
  } finally { await rm(home, { recursive: true, force: true }) }
})

// EN4.3 (r35; V20): o diagnóstico mostra numa linha o estado do guardião lido do readback da sessão
// carregada; não lê nenhum artefato de guarda por conta própria.
test('diagnostico mostra uma linha do estado do guardiao lida do readback da sessao', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omni-diagnostic-guardiao-'))
  try {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const sessao = 'sessao-diagnostico-guardiao'
    const id = createHash('sha256').update(sessao).digest('hex')
    await mkdir(join(home, 'runtime', 'loaded-sessions'), { recursive: true })
    await writeFile(join(home, 'runtime', 'loaded-sessions', `${id}.json`), JSON.stringify({
      schemaVersion: 1, version: '0.0.0', integrity: 'verified',
      guardiao: { estado: 'divergente', versaoPreparada: '9.9.9', preparado: true, ativo: false,
        trocaBloqueada: 'equivalencia-nao-provada', divergencias: ['guardiao-global-x-versionado-instalado'], avisos: [],
        itens: [], troca: { classe: 'D', dono: 'proprietario', automatica: false } }
    }))
    const result = await diagnosticarRuntime(home, root, sessao, {})
    assert.match(result.guardiao, /^guardião: divergente/)
    assert.match(result.guardiao, /equivalencia-nao-provada/)
    assert.doesNotMatch(result.guardiao, /\n/)
    const semSessao = await diagnosticarRuntime(home, root, 'sessao-sem-readback', {})
    assert.match(semSessao.guardiao, /^guardião: sem readback/)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('diagnostico resume as degradacoes da casa sem abrir o banco', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omni-diagnostic-degradacoes-'))
  try {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const resumo = ({ degradacoes }) => [degradacoes?.registro, degradacoes?.operacoes?.map(({ operacao, total, ultimoCodigo, ultimoErro }) => ({ operacao, total, ultimoCodigo, ultimoErro }))]
    registrarDegradacao(home, 'memoria.carregar', Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }), {})
    assert.deepEqual(resumo(await diagnosticarRuntime(home, root, 'session-missing', {})),
      ['presente', [{ operacao: 'memoria.carregar', total: 1, ultimoCodigo: 'SQLITE_BUSY', ultimoErro: 'database is locked' }]])
    // O env do diagnóstico chega à leitura: OMNI_CASA_BANCO troca a pasta do registro.
    const env = { OMNI_CASA_BANCO: join(home, 'banco') }
    registrarDegradacao(home, 'cofre.cli', new Error('cofre fechado'), env)
    assert.deepEqual(resumo(await diagnosticarRuntime(home, root, 'session-missing', env)),
      ['presente', [{ operacao: 'cofre.cli', total: 1, ultimoCodigo: null, ultimoErro: 'cofre fechado' }]])
    // Só os registros existem: o diagnóstico não cria o omni.db nem outra coisa na casa para lê-los.
    assert.deepEqual((await readdir(home)).sort(), ['banco', 'casa'])
    assert.deepEqual(await readdir(join(home, 'casa')), ['degradacoes.jsonl'])
    assert.deepEqual(await readdir(join(home, 'banco')), ['degradacoes.jsonl'])
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('capacidade atual e prova de tarefa sao distintas; endpoint ausente continua desconhecido', async () => {
  let healthy = true
  const server = createServer((req, res) => {
    assert.equal(req.url, '/v1/capabilities')
    assert.equal(req.method, 'GET')
    assert.equal(req.headers.authorization, 'Bearer token-diagnostic-test-only')
    res.writeHead(healthy ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(healthy ? { service: 'overcore-task-manager', protocolVersion: 1,
      scope: 'runtime-capabilities-not-task-success', startedAt: new Date().toISOString(),
      capabilities: ['inspection-direct-entries-snapshot-and-tool-telemetry-v1', 'unknown-instruction'] } : {}))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const env = { OVERCORE_LOCAL_TOKEN: 'token-diagnostic-test-only', OVERCORE_URL: `http://127.0.0.1:${server.address().port}` }
    const result = await consultarCapacidadesOvercore(env)
    assert.equal(result.status, 'observed')
    assert.equal(result.provesTaskSuccess, false)
    assert.deepEqual(result.capabilities, ['inspection-direct-entries-snapshot-and-tool-telemetry-v1'])
    healthy = false
    assert.equal((await consultarCapacidadesOvercore(env)).status, 'unverified')
  } finally { await new Promise(resolve => server.close(resolve)) }
})
