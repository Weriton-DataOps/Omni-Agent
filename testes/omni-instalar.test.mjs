// O executor do Windows (F2, plano 5b-2): scripts/omni-instalar.ps1 de verdade, com pasta base, casa e
// programas de fora trocados por temporários e falsos. Só roda no Windows.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { listarInstalados } from '../runtime/casa/loja-nucleo.mjs'
import { agenteFalso } from './fixtures/agente-instalavel.mjs'
import { copiarPayloadSelado, criarOrigem, selar } from './fixtures/origem-selada.mjs'

const RAIZ = resolve(import.meta.dirname, '..')
const SCRIPT = join(RAIZ, 'scripts', 'omni-instalar.ps1')
const VERSAO = JSON.parse(readFileSync(join(RAIZ, 'package.json'), 'utf8')).version
const MAJOR = process.versions.node.split('.')[0]
const windows = process.platform === 'win32'

// Tudo que mexe no Windows de verdade fica desligado por padrão; cada teste liga o que examina.
const BASICO = ['-SemIlha', '-SemWhatsApp', '-SemTarefas', '-SemPlugin', '-NaoAbrir', '-SemWinget']

// A tarefa de verdade desta máquina se chama "Omni - vigia do WhatsApp". Todo teste roda com um prefixo
// OmniTeste, para nenhum descuido (um -SemTarefas esquecido, um mutante) sobrescrever a real, e o after
// varre qualquer OmniTeste que tenha sobrado.
const PREFIXO_TESTE = 'OmniTeste'
function powershell(comando, env = {}) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', comando], { encoding: 'utf8', env: { ...process.env, ...env } })
}
const varrerTarefasDeTeste = () => powershell(`Get-ScheduledTask -TaskName '${PREFIXO_TESTE}*' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false`)

let origem
before(async () => { if (windows) origem = await criarOrigem() })
after(() => { origem?.apagar(); if (windows) varrerTarefasDeTeste() })

function pastaTemp(t, prefixo) {
  const pasta = mkdtempSync(join(tmpdir(), prefixo))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  return pasta
}

// Cofre falso com os parâmetros do servicos/whatsapp/omni/cofre.ps1: guarda em cofre\<nome>.txt ao lado
// dele, ler sai 2 quando não existe, e cada chamada anota a linha de comando inteira em chamadas.log
// (para provar que o segredo nunca vai por argumento).
const COFRE_FALSO = `param([string]$Acao, [string]$Nome)
[IO.File]::AppendAllText((Join-Path $PSScriptRoot 'chamadas.log'), [Environment]::CommandLine + [Environment]::NewLine)
$pasta = Join-Path $PSScriptRoot 'cofre'
$arquivo = Join-Path $pasta (($Nome -replace '/', '_') + '.txt')
switch ($Acao) {
  'gravar' { $s = [Console]::In.ReadToEnd().Trim(); if (-not $s) { exit 1 }; [IO.Directory]::CreateDirectory($pasta) | Out-Null; [IO.File]::WriteAllText($arquivo, $s); 'ok' }
  'ler' { if (-not (Test-Path -LiteralPath $arquivo)) { exit 2 }; [Console]::Out.Write([IO.File]::ReadAllText($arquivo)) }
  'apagar' { if (Test-Path -LiteralPath $arquivo) { Remove-Item -LiteralPath $arquivo; 'ok' } else { exit 2 } }
}
`
function cofreFalso(t) {
  const pasta = pastaTemp(t, 'omni-cofre-')
  writeFileSync(join(pasta, 'cofre.ps1'), COFRE_FALSO)
  const admin = join(pasta, 'cofre', 'omni_whatsapp_admin.txt')
  const log = join(pasta, 'chamadas.log')
  return { cofre: join(pasta, 'cofre.ps1'), admin, chamadas: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') }
}

function instalar(t, argumentos, { base = pastaTemp(t, 'omni-base-'), casa = pastaTemp(t, 'omni-casa-'), env = {} } = {}) {
  // E o cinto do segredo: nenhum teste lê ou grava o Gerenciador de Credenciais de verdade.
  const cofrePadrao = env.OMNI_INSTALAR_COFRE ? {} : { OMNI_INSTALAR_COFRE: cofreFalso(t).cofre }
  const dadosPadrao = env.OMNI_INSTALAR_WHATSAPP_DADOS ? {} : { OMNI_INSTALAR_WHATSAPP_DADOS: pastaTemp(t, 'omni-wa-') }
  // Mesmo cinto para os atalhos: sem pasta dada, nunca a Área de Trabalho nem o Inicializar de verdade.
  const cintos = [
    ...(argumentos.includes('-PrefixoTarefa') ? [] : ['-PrefixoTarefa', `${PREFIXO_TESTE}Nunca`]),
    ...(argumentos.includes('-PastaAtalhos') ? [] : ['-PastaAtalhos', pastaTemp(t, 'omni-atalhos-')]),
    ...(argumentos.includes('-PastaInicializar') ? [] : ['-PastaInicializar', pastaTemp(t, 'omni-inicializar-')])
  ]
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...argumentos, ...cintos, '-Base', base], {
    encoding: 'utf8',
    timeout: 180_000,
    env: {
      ...process.env,
      OMNI_HOME: casa,
      OMNI_CASA_BANCO: join(casa, 'banco'),
      OMNI_INSTALAR_NODE: process.execPath,
      OMNI_INSTALAR_NODE_MINIMO: MAJOR, // o CI roda Node 22; o mínimo de produção (24) tem teste próprio abaixo
      ...cofrePadrao,
      ...dadosPadrao,
      ...env
    }
  })
  const ultima = r.stdout.trim().split(/\r?\n/).pop()
  let json = null
  try { json = ultima ? JSON.parse(ultima) : null } catch { /* saída sem JSON */ }
  return { status: r.status, json, saida: r.stdout, erro: r.stderr, base, casa }
}

const passo = (json, nome) => json?.passos?.find((p) => p.passo === nome)
const versoes = (base) => (existsSync(join(base, 'versoes')) ? readdirSync(join(base, 'versoes')) : [])

test('instalar busca o commit, confere a impressão digital e promove para versoes\\<sha>', { skip: !windows }, (t) => {
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...BASICO])
  assert.equal(r.status, 0, r.erro)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.sha, origem.sha)
  assert.equal(r.json.versao, VERSAO)
  assert.equal(passo(r.json, 'versao').ok, true)
  assert.ok(existsSync(join(r.base, 'versoes', origem.sha, 'runtime', 'executor.mjs')))
  const atual = JSON.parse(readFileSync(join(r.base, 'versoes', 'atual.json'), 'utf8'))
  assert.equal(atual.sha, origem.sha)
  assert.equal(atual.versao, VERSAO)
  assert.deepEqual(versoes(r.base).sort(), [origem.sha, 'atual.json'].sort(), 'nenhuma pasta temporária sobra')
  assert.equal(passo(r.json, 'tarefas'), undefined, '-SemTarefas não registra nada')
})

test('a mesma versão de novo não baixa nem reescreve', { skip: !windows }, (t) => {
  const primeira = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...BASICO])
  assert.equal(primeira.status, 0, primeira.erro)
  const arquivo = join(primeira.base, 'versoes', origem.sha, 'runtime', 'executor.mjs')
  const antes = statSync(arquivo).mtimeMs
  const segunda = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...BASICO], { base: primeira.base })
  assert.equal(segunda.status, 0, segunda.erro)
  assert.equal(passo(segunda.json, 'versao').detalhe, 'já instalada')
  assert.equal(statSync(arquivo).mtimeMs, antes)
})

test('commit com o payload adulterado não vira versão instalada', { skip: !windows }, async (t) => {
  const adulterado = await origem.commitar((repo) => appendFileSync(join(repo, 'runtime', 'servir.mjs'), '\n// adulterado\n'), { selar: false })
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', adulterado, ...BASICO])
  assert.equal(r.status, 1, r.erro)
  assert.equal(r.json.ok, false)
  assert.equal(passo(r.json, 'versao').ok, false)
  assert.match(passo(r.json, 'versao').detalhe, /integridade/)
  assert.deepEqual(versoes(r.base), [], 'nem a pasta da versão nem atual.json nem temporária')
})

test('commit que não existe na origem falha sem deixar rastro', { skip: !windows }, (t) => {
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', 'f'.repeat(40), ...BASICO])
  assert.equal(r.status, 1, r.erro)
  assert.equal(passo(r.json, 'versao').ok, false)
  assert.deepEqual(versoes(r.base), [])
})

test('Node abaixo do mínimo para antes de baixar qualquer coisa', { skip: !windows }, (t) => {
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...BASICO], { env: { OMNI_INSTALAR_NODE_MINIMO: '99' } })
  assert.equal(r.status, 1, r.erro)
  assert.equal(passo(r.json, 'prerequisitos').ok, false)
  assert.match(passo(r.json, 'prerequisitos').detalhe, /node/i)
  assert.equal(passo(r.json, 'versao'), undefined)
  assert.deepEqual(versoes(r.base), [])
})

test('o mínimo de produção é Node 24', { skip: !windows }, () => {
  assert.match(readFileSync(SCRIPT, 'utf8'), /OMNI_INSTALAR_NODE_MINIMO[^\n]*\b24\b/)
})

const instalados = (casa) => comBancoDaCasa(casa, 'nucleo', (db) => listarInstalados(db), { OMNI_HOME: casa, OMNI_CASA_BANCO: join(casa, 'banco') })
  .map((i) => [i.agente, i.raiz])

test('instalar cria a casa com o Omni da versão e instala os agentes pedidos', { skip: !windows }, (t) => {
  const falso = agenteFalso(t)
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, '-Agente', falso, ...BASICO])
  assert.equal(r.status, 0, r.erro)
  assert.equal(passo(r.json, 'casa').ok, true)
  assert.equal(passo(r.json, 'agente:falso').ok, true)
  assert.deepEqual(instalados(r.casa), [
    ['falso', realpathSync.native(falso)],
    ['omni', realpathSync.native(join(r.base, 'versoes', origem.sha))]
  ])

  const segunda = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, '-Agente', falso, ...BASICO], { base: r.base, casa: r.casa })
  assert.equal(segunda.status, 0, segunda.erro)
  assert.equal(passo(segunda.json, 'casa').ok, true)
  assert.equal(passo(segunda.json, 'agente:falso').ok, true)
  assert.match(passo(segunda.json, 'agente:falso').detalhe, /sem mudança/)
})

test('agente que recusa o instalar para o script com o código do executor', { skip: !windows }, (t) => {
  const falso = agenteFalso(t)
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, '-Agente', falso, ...BASICO], { env: { FALSO_SAIR: '3' } })
  assert.equal(r.status, 1, r.erro)
  assert.equal(r.json.ok, false)
  assert.equal(passo(r.json, 'casa').ok, true)
  assert.equal(passo(r.json, 'agente:falso').ok, false)
  assert.match(passo(r.json, 'agente:falso').detalhe, /agente-recusou/)
  assert.deepEqual(instalados(r.casa).map(([agente]) => agente), ['omni'])
})

// npm falso: anota "<pasta> | <argumentos>" em npm.log ao lado dele e, no ci, deixa um electron.exe vazio
// (o iniciar.ps1 -SoPreparar da ilha só completa o Electron quando ele falta).
const NPM_FALSO = `@echo off
>>"%~dp0npm.log" echo %CD% ^| %*
if defined FALSO_NPM_SAIR exit /b %FALSO_NPM_SAIR%
if "%1"=="ci" (
  if not exist node_modules\\electron\\dist mkdir node_modules\\electron\\dist
  type nul > node_modules\\electron\\dist\\electron.exe
)
exit /b 0
`

function npmFalso(t) {
  const pasta = pastaTemp(t, 'omni-npm-')
  writeFileSync(join(pasta, 'npm.cmd'), NPM_FALSO)
  return { npm: join(pasta, 'npm.cmd'), chamadas: () => (existsSync(join(pasta, 'npm.log')) ? readFileSync(join(pasta, 'npm.log'), 'utf8') : '')
    .split(/\r?\n/).filter(Boolean).map((l) => { const [cd, args] = l.split(' | '); return { cd: cd.trim(), args: (args ?? '').trim() } }) }
}

function lerAtalho(arquivo) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `$l = (New-Object -ComObject WScript.Shell).CreateShortcut('${arquivo.replaceAll("'", "''")}'); [pscustomobject]@{ alvo = $l.TargetPath; argumentos = $l.Arguments; pasta = $l.WorkingDirectory; icone = $l.IconLocation } | ConvertTo-Json -Compress`], { encoding: 'utf8' })
  return JSON.parse(r.stdout)
}

const SEM_ILHA_E_WHATSAPP = BASICO.filter((a) => a !== '-SemIlha' && a !== '-SemWhatsApp')

test('instalar prepara a ilha e o WhatsApp dentro da versão e cria os atalhos para lá', { skip: !windows }, (t) => {
  const { npm, chamadas } = npmFalso(t)
  const atalhos = pastaTemp(t, 'omni-atalhos-')
  const inicializar = pastaTemp(t, 'omni-inicializar-')
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...SEM_ILHA_E_WHATSAPP, '-PastaAtalhos', atalhos, '-PastaInicializar', inicializar],
    { env: { OMNI_INSTALAR_NPM: npm } })
  assert.equal(r.status, 0, r.erro)
  assert.equal(passo(r.json, 'ilha').ok, true)
  assert.equal(passo(r.json, 'whatsapp').ok, true)

  const versao = realpathSync.native(join(r.base, 'versoes', origem.sha))
  const ilha = join(versao, 'apps', 'omni-ilha')
  const whatsapp = join(versao, 'servicos', 'whatsapp')
  const feitas = chamadas().map((c) => `${c.cd.toLowerCase()} | ${c.args}`)
  assert.deepEqual(feitas, [`${ilha.toLowerCase()} | ci`, `${whatsapp.toLowerCase()} | ci`, `${whatsapp.toLowerCase()} | run build`])

  const atalhoIlha = lerAtalho(join(atalhos, 'Omni Ilha.lnk'))
  assert.match(atalhoIlha.alvo, /\\System32\\conhost\.exe$/i)
  assert.ok(atalhoIlha.argumentos.startsWith('--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File '), atalhoIlha.argumentos)
  assert.ok(atalhoIlha.argumentos.toLowerCase().includes(`"${join(ilha, 'iniciar.ps1').toLowerCase()}"`), atalhoIlha.argumentos)
  const atalhoWhatsapp = lerAtalho(join(inicializar, 'Omni WhatsApp.lnk'))
  assert.match(atalhoWhatsapp.alvo, /\\System32\\conhost\.exe$/i)
  assert.ok(atalhoWhatsapp.argumentos.toLowerCase().includes(`"${join(whatsapp, 'omni', 'iniciar.ps1').toLowerCase()}"`), atalhoWhatsapp.argumentos)
  for (const a of [atalhoIlha, atalhoWhatsapp]) assert.doesNotMatch(a.argumentos, /Documents\\Omni/i)
  assert.deepEqual(readdirSync(atalhos), ['Omni Ilha.lnk'])
  assert.deepEqual(readdirSync(inicializar), ['Omni WhatsApp.lnk'])
})

test('npm que falha para a instalação no passo da ilha, sem atalho', { skip: !windows }, (t) => {
  const { npm } = npmFalso(t)
  const atalhos = pastaTemp(t, 'omni-atalhos-')
  const inicializar = pastaTemp(t, 'omni-inicializar-')
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...SEM_ILHA_E_WHATSAPP, '-PastaAtalhos', atalhos, '-PastaInicializar', inicializar],
    { env: { OMNI_INSTALAR_NPM: npm, FALSO_NPM_SAIR: '1' } })
  assert.equal(r.status, 1, r.erro)
  assert.equal(passo(r.json, 'ilha').ok, false)
  assert.match(passo(r.json, 'ilha').detalhe, /npm ci/)
  assert.equal(passo(r.json, 'whatsapp'), undefined)
  assert.deepEqual(readdirSync(atalhos), [])
  assert.deepEqual(readdirSync(inicializar), [])
})

// 267011 = 0x41303, SCHED_S_TASK_HAS_NOT_RUN: o registro não pode acordar o vigia (que mexe no WhatsApp real).
const NUNCA_RODOU = 267011
function lerTarefa(nome) {
  const r = powershell(`$t = Get-ScheduledTask -TaskName $env:NOME_TAREFA -ErrorAction SilentlyContinue
if (-not $t) { 'null' } else {
  $i = $t | Get-ScheduledTaskInfo
  [ordered]@{ execute = $t.Actions[0].Execute; argumentos = $t.Actions[0].Arguments; intervalo = $t.Triggers[0].Repetition.Interval;
    limite = $t.Settings.ExecutionTimeLimit; logon = [string]$t.Principal.LogonType; nivel = [string]$t.Principal.RunLevel;
    estado = [string]$t.State; resultado = $i.LastTaskResult } | ConvertTo-Json -Compress
}`, { NOME_TAREFA: nome })
  return JSON.parse(r.stdout.trim().split(/\r?\n/).pop())
}
const removerTarefa = (nome) => powershell('Unregister-ScheduledTask -TaskName $env:NOME_TAREFA -Confirm:$false -ErrorAction SilentlyContinue', { NOME_TAREFA: nome })

test('instalar registra o vigia do WhatsApp da versão, de 5 em 5 minutos, sem disparar na hora', { skip: !windows }, (t) => {
  const prefixo = `${PREFIXO_TESTE}${randomBytes(4).toString('hex')}`
  const nome = `${prefixo} - vigia do WhatsApp`
  t.after(() => { removerTarefa(nome); assert.equal(lerTarefa(nome), null, 'a tarefa de teste sumiu') })
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...BASICO.filter((a) => a !== '-SemTarefas'), '-PrefixoTarefa', prefixo])
  assert.equal(r.status, 0, r.erro)
  assert.equal(passo(r.json, 'tarefas')?.ok, true, 'passo tarefas')
  assert.match(passo(r.json, 'tarefas').detalhe, new RegExp(prefixo))
  const tarefa = lerTarefa(nome)
  assert.ok(tarefa, 'a tarefa existe')
  assert.equal(tarefa.execute.toLowerCase(), 'wscript.exe')
  const vbs = join(realpathSync.native(r.base), 'versoes', origem.sha, 'servicos', 'whatsapp', 'omni', 'vigia-servico.vbs')
  assert.equal(tarefa.argumentos.toLowerCase(), `"${vbs}"`.toLowerCase())
  assert.equal(tarefa.intervalo, 'PT5M')
  assert.equal(tarefa.limite, 'PT10M')
  assert.deepEqual([tarefa.logon, tarefa.nivel], ['Interactive', 'Limited'])
  assert.equal(tarefa.resultado, NUNCA_RODOU)
  const segunda = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...BASICO.filter((a) => a !== '-SemTarefas'), '-PrefixoTarefa', prefixo], { base: r.base, casa: r.casa })
  assert.equal(segunda.status, 0, segunda.erro)
  assert.equal(lerTarefa(nome).argumentos, tarefa.argumentos, 'registrar de novo substitui sem duplicar')
})

test('instalar registra as tarefas dos agentes e o verificar confere', { skip: !windows }, (t) => {
  const prefixo = `${PREFIXO_TESTE}${randomBytes(4).toString('hex')}`
  const nome = `${prefixo} - falso - limpeza`
  // 22/12: o Actions é nativo do Omni, e a visita dele vem no manifesto do próprio Omni (executor/agente.json)
  const visita = `${prefixo} - omni - actions-visita`
  t.after(() => { removerTarefa(nome); removerTarefa(visita); removerTarefa(`${prefixo} - vigia do WhatsApp`) })
  const falso = agenteFalso(t, (m) => ({ ...m, tarefas: [{ id: 'limpeza', comando: 'echo limpo', quando: { diaria: '04:00' }, seAtrasada: false }] }))
  const cintos = cintosFixos(t, prefixo)
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, '-Agente', falso, ...BASICO.filter((a) => a !== '-SemTarefas'), ...cintos])
  assert.equal(r.status, 0, r.erro)
  assert.equal(passo(r.json, 'tarefas-agentes')?.ok, true, r.erro)
  assert.match(passo(r.json, 'tarefas-agentes').detalhe, /2 registrada/)
  const tarefa = lerTarefa(nome)
  assert.ok(tarefa, 'a tarefa do agente existe')
  const vbs = join(realpathSync.native(r.base), 'versoes', origem.sha, 'scripts', 'omni-tarefa.vbs')
  assert.equal(tarefa.argumentos.toLowerCase(), `"${vbs}" falso limpeza agendada`.toLowerCase())
  assert.equal(tarefa.resultado, NUNCA_RODOU)
  const daVisita = lerTarefa(visita)
  assert.ok(daVisita, 'o instalador registra a visita do Actions em nome do Omni')
  assert.equal(daVisita.argumentos.toLowerCase(), `"${vbs}" omni actions-visita agendada`.toLowerCase())
  assert.equal(daVisita.resultado, NUNCA_RODOU)

  const v = instalar(t, ['verificar', ...cintos], { base: r.base, casa: r.casa })
  assert.equal(v.status, 0, v.erro)
  assert.equal(passo(v.json, 'tarefas-agentes')?.ok, true, v.erro)

  removerTarefa(nome)
  const sumiu = instalar(t, ['verificar', ...cintos], { base: r.base, casa: r.casa })
  assert.equal(sumiu.status, 1, sumiu.erro)
  assert.equal(passo(sumiu.json, 'tarefas-agentes')?.ok, false, JSON.stringify(sumiu.json))
  assert.match(passo(sumiu.json, 'tarefas-agentes').detalhe, new RegExp(`${nome}: não existe`))
})

// A oraculo-vigia estava Disabled de propósito (a coleta remota espera uma decisão dele) e o instalar das
// 23:00 a religou: o -Force recria a tarefa inteira e a recriada nasce habilitada. Quem desliga à mão é o
// dono da máquina — instalar de novo não religa, nem a do agente nem o vigia do WhatsApp, e o verificar
// mostra isso sem ficar vermelho.
test('instalar não religa tarefa desligada à mão, e o verificar mostra sem ficar vermelho', { skip: !windows }, (t) => {
  const prefixo = `${PREFIXO_TESTE}${randomBytes(4).toString('hex')}`
  const doAgente = `${prefixo} - falso - limpeza`
  const doWhatsApp = `${prefixo} - vigia do WhatsApp`
  t.after(() => { removerTarefa(doAgente); removerTarefa(doWhatsApp) })
  const falso = agenteFalso(t, (m) => ({ ...m, tarefas: [{ id: 'limpeza', comando: 'echo limpo', quando: { diaria: '04:00' }, seAtrasada: false }] }))
  const cintos = cintosFixos(t, prefixo)
  const comTarefas = ['-Origem', origem.repo, '-Sha', origem.sha, '-Agente', falso, ...BASICO.filter((a) => a !== '-SemTarefas'), ...cintos]
  const r = instalar(t, ['instalar', ...comTarefas])
  assert.equal(r.status, 0, r.erro)
  powershell('Disable-ScheduledTask -TaskName $env:A | Out-Null; Disable-ScheduledTask -TaskName $env:B | Out-Null', { A: doAgente, B: doWhatsApp })
  assert.deepEqual([lerTarefa(doAgente).estado, lerTarefa(doWhatsApp).estado], ['Disabled', 'Disabled'], 'o Disable à mão valeu')

  const segunda = instalar(t, ['instalar', ...comTarefas], { base: r.base, casa: r.casa })
  assert.equal(segunda.status, 0, segunda.erro)
  const depois = [lerTarefa(doAgente), lerTarefa(doWhatsApp)]
  assert.deepEqual(depois.map((x) => x.estado), ['Disabled', 'Disabled'], 'instalar de novo não religa o que foi desligado à mão')
  assert.deepEqual(depois.map((x) => x.resultado), [NUNCA_RODOU, NUNCA_RODOU], 'e não houve janela em que o Agendador pudesse disparar')
  assert.equal(passo(segunda.json, 'tarefas-agentes')?.ok, true, 'desligada à mão não deixa o passo vermelho')
  assert.match(passo(segunda.json, 'tarefas-agentes').detalhe, new RegExp(`desligada.*${doAgente}`))
  assert.equal(passo(segunda.json, 'tarefas')?.ok, true, segunda.erro)
  assert.match(passo(segunda.json, 'tarefas').detalhe, /desligada/)

  const v = instalar(t, ['verificar', ...cintos], { base: r.base, casa: r.casa })
  assert.equal(v.status, 0, v.erro)
  assert.equal(passo(v.json, 'tarefas-agentes')?.ok, true, v.erro)
  assert.match(passo(v.json, 'tarefas-agentes').detalhe, new RegExp(`desligada.*${doAgente}`))
  assert.equal(passo(v.json, 'tarefas')?.ok, true, v.erro)
  assert.match(passo(v.json, 'tarefas').detalhe, /desligada/)
})

// claude falso com as listagens do claude de verdade: o JSON de --json e, sem ele, o desenho de lista
// do terminal — cujo marcador muda com o shell (">" no PowerShell, "❯" no Git Bash). Vizinho de isca
// em toda listagem, para ninguém acertar por sorte.
// Depois de um install/update do omni, a listagem traz o item com o installPath de FALSO_CLAUDE_CACHE (o
// cache que o claude de verdade deixa em ~/.claude/plugins/cache), que o instalador lê de volta (EN4.6).
const CLAUDE_FALSO = `import { appendFileSync, existsSync, readFileSync } from 'node:fs'
const args = process.argv.slice(2).join(' ')
const log = new URL('./claude.log', import.meta.url)
const instalou = existsSync(log) && /plugin (install|update) omni@omni-hub/.test(readFileSync(log, 'utf8'))
appendFileSync(log, args + '\\n')
const tem = process.env.FALSO_CLAUDE_TEM ?? ''
const marca = process.env.FALSO_CLAUDE_MARCA ?? '>'
const json = process.argv.includes('--json')
const desenho = (titulo, itens, campo, segunda) => titulo + ':\\n\\n' + itens
  .map((i) => '  ' + marca + ' ' + i[campo] + '\\n    ' + segunda + '\\n').join('\\n')
if (args.startsWith('plugin marketplace list')) {
  const itens = [{ name: 'outro-hub', source: 'git', url: 'https://example.invalid/outro.git' }]
  if (tem.includes('marketplace')) itens.push({ name: 'omni-hub', source: 'git', url: 'https://github.com/Weriton-DataOps/Omni-Agent.git' })
  process.stdout.write(json ? JSON.stringify(itens, null, 2) + '\\n' : desenho('Configured marketplaces', itens, 'name', 'Source: Git'))
} else if (args.startsWith('plugin list')) {
  const itens = [{ id: 'outro@outro-hub', version: '1.0.0', scope: 'user', enabled: true }]
  if (instalou) itens.push({ id: 'omni@omni-hub', version: 'do-cache', scope: 'user', enabled: true, installPath: process.env.FALSO_CLAUDE_CACHE ?? '' })
  else if (tem.includes('plugin')) itens.push({ id: 'omni@omni-hub', version: '0.32.0', scope: 'user', enabled: true })
  process.stdout.write(json ? JSON.stringify(itens, null, 2) + '\\n' : desenho('Installed plugins', itens, 'id', 'Scope: user'))
} else if (process.env.FALSO_CLAUDE_SAIR) {
  process.exit(Number(process.env.FALSO_CLAUDE_SAIR))
}
`
function claudeFalso(t) {
  const pasta = pastaTemp(t, 'omni-claude-')
  writeFileSync(join(pasta, 'claude-falso.mjs'), CLAUDE_FALSO)
  writeFileSync(join(pasta, 'claude.cmd'), `@"${process.execPath}" "%~dp0claude-falso.mjs" %*\r\n`)
  const arquivo = join(pasta, 'claude.log')
  return {
    claude: join(pasta, 'claude.cmd'),
    // só o que muda alguma coisa: as listagens são consulta
    chamadas: () => (existsSync(arquivo) ? readFileSync(arquivo, 'utf8').split(/\r?\n/).filter(Boolean) : []),
    mudancas: () => (existsSync(arquivo) ? readFileSync(arquivo, 'utf8').split(/\r?\n/).filter((l) => l && !/ list( |$)/.test(l)) : []),
    zerar: () => rmSync(arquivo, { force: true })
  }
}
const COM_PLUGIN = BASICO.filter((a) => a !== '-SemPlugin')

test('plugin: adiciona o marketplace e instala, ou só atualiza o que já existe', { skip: !windows }, (t) => {
  const { claude, mudancas, zerar } = claudeFalso(t)
  const base = pastaTemp(t, 'omni-base-')
  const casa = pastaTemp(t, 'omni-casa-')
  const casos = [
    ['', ['plugin marketplace add https://github.com/Weriton-DataOps/Omni-Agent.git', 'plugin install omni@omni-hub --scope user']],
    ['marketplace', ['plugin marketplace update omni-hub', 'plugin install omni@omni-hub --scope user']],
    ['marketplace plugin', ['plugin marketplace update omni-hub', 'plugin update omni@omni-hub --scope user']]
  ]
  for (const [tem, esperado] of casos) {
    zerar()
    const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...COM_PLUGIN], {
      base, casa, env: { OMNI_INSTALAR_CLAUDE: claude, FALSO_CLAUDE_TEM: tem, FALSO_CLAUDE_CACHE: join(base, 'versoes', origem.sha) }
    })
    assert.equal(r.status, 0, r.erro)
    assert.equal(passo(r.json, 'plugin')?.ok, true, `passo plugin com "${tem}"`)
    assert.match(passo(r.json, 'plugin').detalhe, /confere com a raiz instalada/)
    assert.deepEqual(mudancas(), esperado, `com "${tem}" já presente`)
  }
})

// Armadilha 10: a listagem era lida pelo desenho do terminal ("  > nome"). Em sessão de agente o
// prompt do Git Bash marca com "❯", nada casava, e o instalador tentava instalar o que já estava
// instalado. Agora a resposta vem de --json, que não depende do shell de quem roda.
test('plugin: a escolha vem do --json, não do desenho da lista (o ❯ do Git Bash)', { skip: !windows }, (t) => {
  const { claude, chamadas, mudancas } = claudeFalso(t)
  const base = pastaTemp(t, 'omni-base-')
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...COM_PLUGIN], {
    base, env: { OMNI_INSTALAR_CLAUDE: claude, FALSO_CLAUDE_TEM: 'marketplace plugin', FALSO_CLAUDE_MARCA: '❯', FALSO_CLAUDE_CACHE: join(base, 'versoes', origem.sha) }
  })
  assert.equal(r.status, 0, r.erro)
  assert.equal(passo(r.json, 'plugin')?.ok, true, JSON.stringify(r.json))
  assert.deepEqual(mudancas(), ['plugin marketplace update omni-hub', 'plugin update omni@omni-hub --scope user'],
    'com o marketplace e o plugin já lá, é update dos dois — o marcador do prompt não entra na conta')
  assert.deepEqual(chamadas().filter((l) => / list( |$)/.test(l)), ['plugin marketplace list --json', 'plugin list --json', 'plugin list --json'],
    'as listagens são pedidas em json, inclusive a leitura de volta do cache depois do update')
})

// EN4.6 · O marketplace serve o main, não o sha instalado. Cache selado de outro conteúdo (mesma versão,
// outra impressão) reprova o passo do plugin, e o ponteiro, que é o último passo, não anda.
test('plugin: cache de outro commit reprova o passo e o atual.json não aponta para a versão nova', { skip: !windows }, async (t) => {
  const { claude } = claudeFalso(t)
  const base = pastaTemp(t, 'omni-base-')
  const outro = pastaTemp(t, 'omni-cache-outro-')
  await copiarPayloadSelado(outro)
  appendFileSync(join(outro, 'runtime', 'marca-do-main.mjs'), "export const marca = 'commit mais novo do main'\n")
  await selar(outro)
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...COM_PLUGIN], {
    base, env: { OMNI_INSTALAR_CLAUDE: claude, FALSO_CLAUDE_TEM: 'marketplace plugin', FALSO_CLAUDE_CACHE: outro }
  })
  assert.equal(r.status, 1, r.erro)
  assert.equal(passo(r.json, 'plugin')?.ok, false, JSON.stringify(r.json))
  assert.match(passo(r.json, 'plugin').detalhe, /não é a versão instalada/)
  assert.equal(existsSync(join(base, 'versoes', 'atual.json')), false, 'o ponteiro não andou')
})

test('plugin: install que falha para o script; claude ausente só avisa', { skip: !windows }, (t) => {
  const { claude } = claudeFalso(t)
  const falhou = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...COM_PLUGIN], { env: { OMNI_INSTALAR_CLAUDE: claude, FALSO_CLAUDE_SAIR: '1' } })
  assert.equal(falhou.status, 1, falhou.erro)
  assert.equal(passo(falhou.json, 'plugin')?.ok, false)
  assert.match(passo(falhou.json, 'plugin').detalhe, /saiu com 1/)
  const ausente = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...COM_PLUGIN], { env: { OMNI_INSTALAR_CLAUDE: join(tmpdir(), 'nao-existe', 'claude.cmd') } })
  assert.equal(ausente.status, 0, ausente.erro)
  assert.equal(passo(ausente.json, 'plugin')?.ok, false)
  assert.match(passo(ausente.json, 'plugin').detalhe, /claude não encontrado/)
})

const SEM_WHATSAPP = BASICO.filter((a) => a !== '-SemWhatsApp')

test('a chave admin vai do .api-key para o cofre só pelo stdin, uma vez, sem aparecer em lugar nenhum', { skip: !windows }, (t) => {
  const { npm } = npmFalso(t)
  const { cofre, admin, chamadas } = cofreFalso(t)
  const dados = pastaTemp(t, 'omni-wa-')
  const valor = `chave-de-teste-${randomBytes(12).toString('hex')}`
  mkdirSync(join(dados, 'data'))
  writeFileSync(join(dados, 'data', '.api-key'), `${valor}\n`)
  const env = { OMNI_INSTALAR_NPM: npm, OMNI_INSTALAR_COFRE: cofre, OMNI_INSTALAR_WHATSAPP_DADOS: dados }
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...SEM_WHATSAPP], { env })
  assert.equal(r.status, 0, r.erro)
  assert.equal(passo(r.json, 'chave-admin')?.ok, true, 'passo chave-admin')
  assert.equal(readFileSync(admin, 'utf8'), valor)
  assert.ok(!r.saida.includes(valor) && !r.erro.includes(valor), 'o valor não sai no stdout nem no stderr')
  assert.ok(chamadas().length > 0 && !chamadas().includes(valor), 'nem na linha de comando do cofre')
  const gravadaEm = statSync(admin).mtimeMs
  const segunda = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...SEM_WHATSAPP], { base: r.base, casa: r.casa, env })
  assert.equal(segunda.status, 0, segunda.erro)
  assert.match(passo(segunda.json, 'chave-admin').detalhe, /já no cofre/)
  assert.equal(statSync(admin).mtimeMs, gravadaEm, 'não regrava')
  assert.ok(!segunda.saida.includes(valor) && !segunda.erro.includes(valor), 'nem quando lê o cofre para conferir')
})

test('sem .api-key o passo avisa e a instalação segue', { skip: !windows }, (t) => {
  const { npm } = npmFalso(t)
  const { admin } = cofreFalso(t)
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...SEM_WHATSAPP], { env: { OMNI_INSTALAR_NPM: npm } })
  assert.equal(r.status, 0, r.erro)
  assert.equal(passo(r.json, 'chave-admin')?.ok, false, 'passo chave-admin')
  assert.equal(passo(r.json, 'chave-admin').detalhe, 'serviço ainda não gerou a chave')
  assert.equal(existsSync(admin), false)
})

// Os modos de manutenção (T8) leem a versão atual do atual.json; os cintos de atalho e tarefa precisam ser
// os mesmos do instalar que os criou.
function cintosFixos(t, prefixo = `${PREFIXO_TESTE}Nunca`) {
  return ['-PrefixoTarefa', prefixo, '-PastaAtalhos', pastaTemp(t, 'omni-atalhos-'), '-PastaInicializar', pastaTemp(t, 'omni-inicializar-')]
}
const lerAtual = (base) => JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'))
const pastasDeVersao = (base) => versoes(base).filter((n) => /^[0-9a-f]{40}$/.test(n)).sort()

test('verificar confere release, casa, atalhos e tarefa da versão atual', { skip: !windows }, (t) => {
  const { npm } = npmFalso(t)
  const prefixo = `${PREFIXO_TESTE}${randomBytes(4).toString('hex')}`
  t.after(() => removerTarefa(`${prefixo} - vigia do WhatsApp`))
  const cintos = cintosFixos(t, prefixo)
  const env = { OMNI_INSTALAR_NPM: npm }
  const sem = SEM_ILHA_E_WHATSAPP.filter((a) => a !== '-SemTarefas')
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...sem, ...cintos], { env })
  assert.equal(r.status, 0, r.erro)

  const v = instalar(t, ['verificar', ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(v.status, 0, v.erro)
  assert.equal(v.json.ok, true)
  assert.equal(v.json.sha, origem.sha)
  for (const nome of ['release', 'casa', 'atalhos', 'tarefas']) assert.equal(passo(v.json, nome)?.ok, true, `passo ${nome}: ${passo(v.json, nome)?.detalhe}`)

  // Atalho apontando para fora da versão atual é falha, não aviso.
  const outra = cintosFixos(t, prefixo)
  const fora = instalar(t, ['verificar', '-PrefixoTarefa', prefixo, '-PastaAtalhos', outra[3], '-PastaInicializar', cintos[5]], { base: r.base, casa: r.casa, env })
  assert.equal(passo(fora.json, 'atalhos')?.ok, true, 'pasta sem atalho nenhum não reprova')
  const lnk = join(cintos[3], 'Omni Ilha.lnk')
  powershell(`$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $l.Arguments = '--headless powershell.exe -File "C:\\outra\\iniciar.ps1"'; $l.Save()`, { LNK: lnk })
  const torto = instalar(t, ['verificar', ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(torto.status, 1, torto.erro)
  assert.equal(passo(torto.json, 'atalhos')?.ok, false)
  assert.match(passo(torto.json, 'atalhos').detalhe, /Omni Ilha/)
})

// A ilha também sobe no logon por um "Omni Ilha.lnk" na pasta de inicialização (posto à mão: o instalar
// não o cria). A varredura precisa olhar para lá: era o único atalho que podia ficar na versão velha
// para sempre, apontando para uma pasta que o instalar acaba apagando.
test('verificar confere o Omni Ilha.lnk da inicialização, não só o do Desktop', { skip: !windows }, (t) => {
  const { npm } = npmFalso(t)
  const cintos = cintosFixos(t)
  const env = { OMNI_INSTALAR_NPM: npm }
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...SEM_ILHA_E_WHATSAPP, ...cintos], { env })
  assert.equal(r.status, 0, r.erro)
  const inicializar = cintos[5]
  assert.deepEqual(readdirSync(inicializar), ['Omni WhatsApp.lnk'], 'o instalar não põe a ilha na inicialização')

  // O atalho do logon da ilha, como o desta máquina: aponta para o iniciar.ps1 da versão atual.
  const ilha = join(realpathSync.native(join(r.base, 'versoes', origem.sha)), 'apps', 'omni-ilha', 'iniciar.ps1')
  const lnk = join(inicializar, 'Omni Ilha.lnk')
  const criar = (alvo) => powershell(
    `$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $l.TargetPath = (Join-Path $env:SystemRoot 'System32\\conhost.exe'); $l.Arguments = '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"' + $env:ALVO + '\"'; $l.Save()`,
    { LNK: lnk, ALVO: alvo })
  criar(ilha)
  const certo = instalar(t, ['verificar', ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(passo(certo.json, 'atalhos')?.ok, true, JSON.stringify(passo(certo.json, 'atalhos')))
  assert.match(passo(certo.json, 'atalhos').detalhe, /^3 na versão atual$/, 'os três atalhos entram na conta')

  // Mesmo atalho apontando para uma versão que já foi: é falha, como no Desktop.
  criar('C:\\outra\\apps\\omni-ilha\\iniciar.ps1')
  const torto = instalar(t, ['verificar', ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(torto.status, 1, torto.erro)
  assert.equal(passo(torto.json, 'atalhos')?.ok, false, JSON.stringify(passo(torto.json, 'atalhos')))
  assert.ok(passo(torto.json, 'atalhos').detalhe.includes(lnk), passo(torto.json, 'atalhos').detalhe)
})

test('verificar com atual.json apontando para um sha sem pasta sai 1', { skip: !windows }, (t) => {
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...BASICO])
  assert.equal(r.status, 0, r.erro)
  const atual = lerAtual(r.base)
  writeFileSync(join(r.base, 'versoes', 'atual.json'), JSON.stringify({ ...atual, sha: 'e'.repeat(40) }))
  const v = instalar(t, ['verificar', ...BASICO], { base: r.base, casa: r.casa })
  assert.equal(v.status, 1, v.erro)
  assert.equal(v.json.ok, false)
  assert.equal(passo(v.json, 'release')?.ok, false)
  assert.match(passo(v.json, 'release').detalhe, /eeeeeeee/)
})

test('verificar sem nada instalado sai 1', { skip: !windows }, (t) => {
  const v = instalar(t, ['verificar', ...BASICO])
  assert.equal(v.status, 1, v.erro)
  assert.equal(passo(v.json, 'versao')?.ok, false)
})

test('atualizar troca a versão atual, repontua os atalhos e guarda só a anterior como volta', { skip: !windows }, async (t) => {
  const { npm } = npmFalso(t)
  const cintos = cintosFixos(t)
  const env = { OMNI_INSTALAR_NPM: npm }
  const marcar = (n) => (repo) => appendFileSync(join(repo, 'runtime', 'servir.mjs'), `\n// versao de teste ${n}\n`)
  const shaA = origem.sha
  const shaB = await origem.commitar(marcar('B'))
  const shaC = await origem.commitar(marcar('C'))

  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', shaA, ...SEM_ILHA_E_WHATSAPP, ...cintos], { env })
  assert.equal(r.status, 0, r.erro)
  const atalhoDaIlha = () => lerAtalho(join(cintos[3], 'Omni Ilha.lnk')).argumentos.toLowerCase()
  const atalhoDoWhatsapp = () => lerAtalho(join(cintos[5], 'Omni WhatsApp.lnk')).argumentos.toLowerCase()
  const versao = (sha) => realpathSync.native(join(r.base, 'versoes', sha)).toLowerCase()

  const b = instalar(t, ['atualizar', '-Origem', origem.repo, '-Sha', shaB, ...SEM_ILHA_E_WHATSAPP, ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(b.status, 0, b.erro)
  assert.equal(b.json.modo, 'atualizar')
  assert.equal(lerAtual(r.base).sha, shaB)
  assert.equal(lerAtual(r.base).anterior, shaA)
  assert.deepEqual(pastasDeVersao(r.base), [shaA, shaB].sort(), 'a anterior fica como caminho de volta')
  assert.ok(atalhoDaIlha().includes(versao(shaB)), atalhoDaIlha())
  assert.ok(atalhoDoWhatsapp().includes(versao(shaB)), atalhoDoWhatsapp())
  for (const nome of ['casa', 'ilha', 'whatsapp', 'poda']) assert.equal(passo(b.json, nome)?.ok, true, `passo ${nome}`)
  assert.equal(passo(b.json, 'ilha-aberta'), undefined, 'atualizar não reabre a ilha')
  assert.equal(passo(b.json, 'whatsapp-no-ar'), undefined, 'nem sobe o serviço')
  assert.deepEqual(instalados(r.casa).find(([agente]) => agente === 'omni'), ['omni', realpathSync.native(join(r.base, 'versoes', shaB))])

  const c = instalar(t, ['atualizar', '-Origem', origem.repo, '-Sha', shaC, ...SEM_ILHA_E_WHATSAPP, ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(c.status, 0, c.erro)
  assert.deepEqual(pastasDeVersao(r.base), [shaB, shaC].sort(), 'a mais antiga some; ficam a atual e a anterior')
  assert.match(passo(c.json, 'poda').detalhe, new RegExp(shaA.slice(0, 12)))
  assert.deepEqual(versoes(r.base).filter((n) => n.startsWith('.')), [], 'nenhuma pasta temporária sobra')
  assert.ok(atalhoDaIlha().includes(versao(shaC)), atalhoDaIlha())

  // Voltar para a anterior é só atualizar para ela: nada é baixado de novo e ela continua guardada.
  const volta = instalar(t, ['atualizar', '-Origem', origem.repo, '-Sha', shaB, ...SEM_ILHA_E_WHATSAPP, ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(volta.status, 0, volta.erro)
  assert.equal(passo(volta.json, 'versao').detalhe, 'já instalada')
  assert.deepEqual([lerAtual(r.base).sha, lerAtual(r.base).anterior], [shaB, shaC])
  assert.deepEqual(pastasDeVersao(r.base), [shaB, shaC].sort())
})

// EN4.2: o ponteiro é o último passo da ativação. Até aqui o atual.json mudava logo depois do download, e
// um passo que falhava depois (casa, agente, plugin) deixava o ponteiro na versão nova com o resto na velha.
test('ponteiro por último: atualizar que falha depois de baixar deixa o atual.json na versão de antes', { skip: !windows }, async (t) => {
  const falso = agenteFalso(t)
  const shaA = origem.sha
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', shaA, ...BASICO])
  assert.equal(r.status, 0, r.erro)
  const shaB = await origem.commitar((repo) => appendFileSync(join(repo, 'runtime', 'servir.mjs'), '\n// versao de teste ponteiro\n'))
  const b = instalar(t, ['atualizar', '-Origem', origem.repo, '-Sha', shaB, '-Agente', falso, ...BASICO], { base: r.base, casa: r.casa, env: { FALSO_SAIR: '3' } })
  assert.equal(b.status, 1, b.erro)
  assert.equal(passo(b.json, 'agente:falso').ok, false)
  assert.equal(passo(b.json, 'ponteiro'), undefined, 'o ponteiro não chega a ser trocado')
  assert.deepEqual([lerAtual(r.base).sha, lerAtual(r.base).anterior], [shaA, null], 'o ponteiro fica na versão de antes')
})

// EN4.2: degradado com contenção (a volta falhou) trava toda troca de versão até o dono decidir, inclusive
// a que vem pelo instalador.
test('contenção da porta de ativação: atualizar recusa antes de baixar e não mexe no ponteiro', { skip: !windows }, async (t) => {
  const shaA = origem.sha
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', shaA, ...BASICO])
  assert.equal(r.status, 0, r.erro)
  writeFileSync(join(r.base, 'versoes', 'contencao.json'), JSON.stringify({ schemaVersion: 1, item: 'ativacao-teste', estado: 'degradado', motivo: 'plugin: falhou', em: '2026-12-25T00:00:00.000Z', decide: 'dono' }))
  const shaB = await origem.commitar((repo) => appendFileSync(join(repo, 'runtime', 'servir.mjs'), '\n// versao de teste contencao\n'))
  const b = instalar(t, ['atualizar', '-Origem', origem.repo, '-Sha', shaB, ...BASICO], { base: r.base, casa: r.casa })
  assert.equal(b.status, 1, b.erro)
  assert.equal(passo(b.json, 'contencao')?.ok, false)
  assert.match(passo(b.json, 'contencao').detalhe, /degradado/)
  assert.equal(lerAtual(r.base).sha, shaA)
  assert.deepEqual(pastasDeVersao(r.base), [shaA], 'nada é baixado')
})

// A ilha no logon: quem a quer subindo sozinha põe um "Omni Ilha.lnk" na pasta de inicialização à mão — o
// instalar nunca cria esse, e continua não criando. Mas o que já existe precisa ser reapontado junto com os
// do Desktop: ele ficava na versão do dia em que foi posto, a poda apaga aquela pasta, e no logon seguinte a
// ilha não subia. Até 10/12 o conserto era à mão, depois de cada troca.
test('instalar e atualizar reapontam o "Omni Ilha.lnk" do logon que já existe, e nunca criam um', { skip: !windows }, async (t) => {
  const { npm } = npmFalso(t)
  const cintos = cintosFixos(t)
  const env = { OMNI_INSTALAR_NPM: npm }
  const shaA = origem.sha
  const shaB = await origem.commitar((repo) => appendFileSync(join(repo, 'runtime', 'servir.mjs'), '\n// versao de teste logon\n'))

  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', shaA, ...SEM_ILHA_E_WHATSAPP, ...cintos], { env })
  assert.equal(r.status, 0, r.erro)
  const inicializar = cintos[5]
  assert.deepEqual(readdirSync(inicializar), ['Omni WhatsApp.lnk'], 'pasta sem o atalho da ilha: o instalar não inventa um')

  // Posto à mão, como nesta máquina: conhost sem janela chamando o iniciar.ps1 da versão de hoje.
  const lnk = join(inicializar, 'Omni Ilha.lnk')
  const versao = (sha) => realpathSync.native(join(r.base, 'versoes', sha))
  const ilhaDa = (sha) => join(versao(sha), 'apps', 'omni-ilha')
  powershell(`$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $l.TargetPath = (Join-Path $env:SystemRoot 'System32\\conhost.exe'); $l.Arguments = '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $env:ALVO + '"'; $l.Save()`,
    { LNK: lnk, ALVO: join(ilhaDa(shaA), 'iniciar.ps1') })

  const b = instalar(t, ['atualizar', '-Origem', origem.repo, '-Sha', shaB, ...SEM_ILHA_E_WHATSAPP, ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(b.status, 0, b.erro)
  const logon = lerAtalho(lnk)
  assert.match(logon.alvo, /\\System32\\conhost\.exe$/i)
  assert.ok(logon.argumentos.toLowerCase().includes(`"${join(ilhaDa(shaB), 'iniciar.ps1').toLowerCase()}"`), logon.argumentos)
  assert.equal(logon.pasta.toLowerCase(), ilhaDa(shaB).toLowerCase(), 'a pasta de trabalho vai junto')
  assert.ok(logon.icone.toLowerCase().startsWith(join(ilhaDa(shaB), 'omni.ico').toLowerCase()), logon.icone)
  assert.doesNotMatch(logon.argumentos, new RegExp(shaA.slice(0, 12)), 'nada da versão anterior sobra no atalho')
  assert.deepEqual(readdirSync(inicializar).sort(), ['Omni Ilha.lnk', 'Omni WhatsApp.lnk'], 'reaponta o que existe, sem criar mais nada')

  // E o verificar passa sem conserto à mão: os três atalhos na versão atual.
  const v = instalar(t, ['verificar', ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(v.status, 0, v.erro)
  assert.equal(passo(v.json, 'atalhos')?.ok, true, JSON.stringify(passo(v.json, 'atalhos')))
  assert.match(passo(v.json, 'atalhos').detalhe, /^3 na versão atual$/)

  // O modo instalar reaponta igual: a troca de versão não tem dois caminhos.
  const volta = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', shaA, ...SEM_ILHA_E_WHATSAPP, ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(volta.status, 0, volta.erro)
  const deVolta = lerAtalho(lnk)
  assert.ok(deVolta.argumentos.toLowerCase().includes(`"${join(ilhaDa(shaA), 'iniciar.ps1').toLowerCase()}"`), deVolta.argumentos)
})

// A troca do WhatsApp (plano 6a, T1). O iniciar.ps1 de mentira só anota de onde rodou, na pasta de dados do
// teste; a marca aleatória deixa cada commit diferente. O serviço e a ponte de mentira são node parados num
// setInterval com o caminho do WhatsApp na linha de comando: nenhum teste chega perto do serviço de verdade.
const comIniciarFalso = (repo) => writeFileSync(join(repo, 'servicos', 'whatsapp', 'omni', 'iniciar.ps1'),
  `# iniciar de teste ${randomBytes(4).toString('hex')}\r\n[IO.File]::AppendAllText((Join-Path $env:OMNI_INSTALAR_WHATSAPP_DADOS 'subiu.log'), $PSScriptRoot + [Environment]::NewLine)\r\n`)

function processoFalso(t, ...linha) {
  const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ...linha], { stdio: 'ignore', windowsHide: true })
  t.after(() => { try { process.kill(p.pid) } catch { /* já saiu */ } })
  return p.pid
}
const vivo = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const subidas = (dados) => (existsSync(join(dados, 'subiu.log')) ? readFileSync(join(dados, 'subiu.log'), 'utf8') : '')
  .split(/\r?\n/).filter(Boolean).map((l) => l.toLowerCase())
const pastaDoWhatsapp = (base, sha) => join(realpathSync.native(join(base, 'versoes', sha)), 'servicos', 'whatsapp')

test('atualizar troca o serviço e a ponte que rodam da versão anterior e deixa em paz o que não é dela', { skip: !windows }, async (t) => {
  const { npm } = npmFalso(t)
  const cintos = cintosFixos(t)
  const dados = pastaTemp(t, 'omni-wa-')
  const env = { OMNI_INSTALAR_NPM: npm, OMNI_INSTALAR_WHATSAPP_DADOS: dados }
  const shaA = await origem.commitar(comIniciarFalso)
  const shaB = await origem.commitar(comIniciarFalso)
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', shaA, ...SEM_ILHA_E_WHATSAPP, ...cintos], { env })
  assert.equal(r.status, 0, r.erro)
  assert.deepEqual(subidas(dados), [], 'o instalar com -NaoAbrir não sobe o serviço')

  const servico = processoFalso(t, join(pastaDoWhatsapp(r.base, shaA), 'dist', 'main.js'))
  const ponte = processoFalso(t, join(pastaDoWhatsapp(r.base, shaA), 'omni', 'ponte.mjs'))
  writeFileSync(join(dados, 'servico.pid'), `${servico}\r\n`)
  writeFileSync(join(dados, 'ponte.pid'), `${ponte}\r\n`)
  const b = instalar(t, ['atualizar', '-Origem', origem.repo, '-Sha', shaB, ...SEM_ILHA_E_WHATSAPP, ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(b.status, 0, b.erro)
  assert.equal(passo(b.json, 'whatsapp-trocado')?.ok, true, 'passo whatsapp-trocado')
  assert.match(passo(b.json, 'whatsapp-trocado').detalhe, new RegExp(`serviço \\(PID ${servico}\\)`))
  assert.match(passo(b.json, 'whatsapp-trocado').detalhe, new RegExp(`ponte \\(PID ${ponte}\\)`))
  assert.equal(vivo(servico), false, 'o serviço da versão anterior parou')
  assert.equal(vivo(ponte), false, 'a ponte da versão anterior parou')
  assert.deepEqual(subidas(dados), [join(pastaDoWhatsapp(r.base, shaB), 'omni').toLowerCase()], 'subiu pelo iniciar.ps1 da versão nova')
  assert.equal(passo(b.json, 'whatsapp-no-ar')?.ok, true)

  // pid reaproveitado por outro programa e ponte que já roda da versão atual: nada é parado nem subido.
  const estranho = processoFalso(t)
  const ponteAtual = processoFalso(t, join(pastaDoWhatsapp(r.base, shaB), 'omni', 'ponte.mjs'))
  writeFileSync(join(dados, 'servico.pid'), `${estranho}\r\n`)
  writeFileSync(join(dados, 'ponte.pid'), `${ponteAtual}\r\n`)
  const c = instalar(t, ['atualizar', '-Origem', origem.repo, '-Sha', shaB, ...SEM_ILHA_E_WHATSAPP, ...cintos], { base: r.base, casa: r.casa, env })
  assert.equal(c.status, 0, c.erro)
  assert.equal(passo(c.json, 'whatsapp-trocado'), undefined)
  assert.equal(passo(c.json, 'whatsapp-no-ar'), undefined)
  assert.equal(vivo(estranho), true, 'o pid de outro programa fica vivo')
  assert.equal(vivo(ponteAtual), true, 'a ponte da versão atual fica viva')
  assert.equal(subidas(dados).length, 1)
})

test('instalar troca o serviço que roda de fora das versões e sobe o da versão instalada', { skip: !windows }, async (t) => {
  const { npm } = npmFalso(t)
  const dados = pastaTemp(t, 'omni-wa-')
  mkdirSync(join(dados, 'data'))
  writeFileSync(join(dados, 'data', '.api-key'), `chave-de-teste-${randomBytes(8).toString('hex')}\n`)
  const sha = await origem.commitar(comIniciarFalso)
  const fora = pastaTemp(t, 'omni-fora-')
  const servico = processoFalso(t, join(fora, 'servicos', 'whatsapp', 'dist', 'main.js'))
  writeFileSync(join(dados, 'servico.pid'), `${servico}\r\n`)
  const abrindo = BASICO.filter((a) => a !== '-SemWhatsApp' && a !== '-NaoAbrir')
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', sha, ...abrindo], { env: { OMNI_INSTALAR_NPM: npm, OMNI_INSTALAR_WHATSAPP_DADOS: dados } })
  assert.equal(r.status, 0, r.erro)
  assert.match(passo(r.json, 'whatsapp-trocado')?.detalhe ?? '', new RegExp(`serviço \\(PID ${servico}\\)`))
  assert.equal(vivo(servico), false)
  assert.deepEqual(subidas(dados), [join(pastaDoWhatsapp(r.base, sha), 'omni').toLowerCase()])
  assert.equal(passo(r.json, 'whatsapp-no-ar')?.ok, true)
  assert.equal(passo(r.json, 'chave-admin')?.ok, true)
})

// O iniciar.ps1 de verdade deixa o serviço e a ponte rodando, e o Start-Process com -Redirect* cria esses
// filhos herdando os handles de quem chamou: lido por pipeline, o que ficar vivo segura o stdout do
// instalador — foi assim que o instalar de 09/12 23:00 ficou pendurado depois de subir o WhatsApp (o
// iniciar.log mostra o serviço e a ponte de pé às 23:00:31). O iniciar falso aqui deixa um node vivo por um
// minuto, pela mesma porta: o instalar tem de voltar antes de ele morrer.
const VIDA_DO_FILHO = 60_000
const comIniciarQueDeixaFilho = (repo) => writeFileSync(join(repo, 'servicos', 'whatsapp', 'omni', 'iniciar.ps1'), [
  `# iniciar de teste ${randomBytes(4).toString('hex')}`,
  '$dados = $env:OMNI_INSTALAR_WHATSAPP_DADOS',
  `[IO.File]::WriteAllText((Join-Path $dados 'filho.mjs'), 'setTimeout(() => {}, ${VIDA_DO_FILHO})')`,
  "$p = Start-Process -FilePath $env:OMNI_INSTALAR_NODE -ArgumentList ('\"' + (Join-Path $dados 'filho.mjs') + '\"') -WindowStyle Hidden -PassThru" +
    " -RedirectStandardOutput (Join-Path $dados 'filho.out.log') -RedirectStandardError (Join-Path $dados 'filho.err.log')",
  "[IO.File]::WriteAllText((Join-Path $dados 'filho.pid'), [string]$p.Id)",
  "[IO.File]::AppendAllText((Join-Path $dados 'subiu.log'), $PSScriptRoot + [Environment]::NewLine)"
].join('\r\n') + '\r\n')

test('instalar não fica pendurado no filho que o iniciar do WhatsApp deixa rodando', { skip: !windows }, async (t) => {
  const { npm } = npmFalso(t)
  const dados = pastaTemp(t, 'omni-wa-')
  mkdirSync(join(dados, 'data'))
  writeFileSync(join(dados, 'data', '.api-key'), `chave-de-teste-${randomBytes(8).toString('hex')}\n`)
  const sha = await origem.commitar(comIniciarQueDeixaFilho)
  const abrindo = BASICO.filter((a) => a !== '-SemWhatsApp' && a !== '-NaoAbrir')
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', sha, ...abrindo], { env: { OMNI_INSTALAR_NPM: npm, OMNI_INSTALAR_WHATSAPP_DADOS: dados } })
  const arquivo = join(dados, 'filho.pid')
  const filho = existsSync(arquivo) ? Number(readFileSync(arquivo, 'utf8').trim()) : 0
  try {
    assert.equal(r.status, 0, r.erro)
    assert.equal(passo(r.json, 'whatsapp-no-ar')?.ok, true, r.erro)
    assert.deepEqual(subidas(dados), [join(pastaDoWhatsapp(r.base, sha), 'omni').toLowerCase()])
    assert.equal(vivo(filho), true, 'o instalar voltou sem esperar o filho que o iniciar deixou rodando')
  } finally {
    // O filho morre aqui, e os logs dele saem com ele: o Windows só os solta um instante depois, e os cintos
    // do t.after saem na ordem inversa — sem esta espera o cinto da pasta de dados cairia em EPERM.
    if (filho) { try { process.kill(filho) } catch { /* já saiu */ } }
    for (let i = 0; i < 100; i++) {
      try { for (const log of ['filho.out.log', 'filho.err.log']) rmSync(join(dados, log), { force: true }); break }
      catch { await new Promise((pronto) => setTimeout(pronto, 50)) }
    }
  }
})

// Soltar o iniciar sem herança não pode custar o que ele tem a dizer: o código de saída dele continua
// decidindo o passo, e é por ele que o Weriton descobre que o WhatsApp não subiu.
const comIniciarQueFalha = (repo) => writeFileSync(join(repo, 'servicos', 'whatsapp', 'omni', 'iniciar.ps1'),
  `# iniciar de teste ${randomBytes(4).toString('hex')}\r\n` +
  "[IO.File]::AppendAllText((Join-Path $env:OMNI_INSTALAR_WHATSAPP_DADOS 'subiu.log'), $PSScriptRoot + [Environment]::NewLine)\r\nexit 3\r\n")

test('o iniciar do WhatsApp que falha chega ao passo com o código de saída dele', { skip: !windows }, async (t) => {
  const { npm } = npmFalso(t)
  const dados = pastaTemp(t, 'omni-wa-')
  mkdirSync(join(dados, 'data'))
  writeFileSync(join(dados, 'data', '.api-key'), `chave-de-teste-${randomBytes(8).toString('hex')}\n`)
  const sha = await origem.commitar(comIniciarQueFalha)
  const abrindo = BASICO.filter((a) => a !== '-SemWhatsApp' && a !== '-NaoAbrir')
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', sha, ...abrindo], { env: { OMNI_INSTALAR_NPM: npm, OMNI_INSTALAR_WHATSAPP_DADOS: dados } })
  assert.equal(r.status, 0, r.erro)
  assert.deepEqual(subidas(dados), [join(pastaDoWhatsapp(r.base, sha), 'omni').toLowerCase()], 'o iniciar rodou')
  assert.equal(passo(r.json, 'whatsapp-no-ar')?.ok, false, 'o passo não fica verde quando o iniciar falha')
  assert.match(passo(r.json, 'whatsapp-no-ar')?.detalhe ?? '', /saiu com 3; detalhe em logs\\iniciar\.log/)
})

test('exportar e importar repassam ao executor da versão atual e devolvem o JSON dele', { skip: !windows }, (t) => {
  const r = instalar(t, ['instalar', '-Origem', origem.repo, '-Sha', origem.sha, ...BASICO])
  assert.equal(r.status, 0, r.erro)
  const saida = join(pastaTemp(t, 'omni-pacote-'), 'casa.omnicasa')
  const e = instalar(t, ['exportar', '-Saida', saida, ...BASICO], { base: r.base, casa: r.casa })
  assert.equal(e.status, 0, e.erro)
  assert.equal(passo(e.json, 'exportar')?.ok, true)
  assert.equal(passo(e.json, 'exportar').resultado.ok, true)
  assert.ok(existsSync(saida), 'o pacote foi escrito')

  const outraCasa = pastaTemp(t, 'omni-casa-')
  const i = instalar(t, ['importar', '-Pacote', saida, ...BASICO], { base: r.base, casa: outraCasa })
  assert.equal(i.status, 0, i.erro)
  assert.equal(passo(i.json, 'importar')?.ok, true)
  assert.equal(passo(i.json, 'importar').resultado.ok, true)
  assert.deepEqual(instalados(outraCasa), instalados(r.casa))

  // A casa já ocupada recusa sem --substituir: o código do executor chega no passo e a saída é 1.
  const de_novo = instalar(t, ['importar', '-Pacote', saida, ...BASICO], { base: r.base, casa: outraCasa })
  assert.equal(de_novo.status, 1, de_novo.erro)
  assert.equal(passo(de_novo.json, 'importar')?.ok, false)
  assert.equal(passo(de_novo.json, 'importar').resultado.ok, false)
})

test('exportar sem -Saida e importar sem -Pacote são uso errado', { skip: !windows }, (t) => {
  assert.equal(instalar(t, ['exportar', ...BASICO]).status, 2)
  assert.equal(instalar(t, ['importar', ...BASICO]).status, 2)
})

test('instalar sem -Sha é uso errado', { skip: !windows }, (t) => {
  const r = instalar(t, ['instalar', ...BASICO])
  assert.equal(r.status, 2)
  assert.match(r.erro, /-Sha/)
})
