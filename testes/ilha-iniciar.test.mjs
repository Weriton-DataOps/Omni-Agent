// Armadilha 7: o apps\omni-ilha\iniciar.ps1 completa a dist do Electron com o tar do Windows, que abre
// zip. Em sessão de agente o PATH costuma trazer C:\Program Files\Git\usr\bin na frente do System32, e
// o tar do MSYS não abre zip: o -SoPreparar morria com "falha ao extrair". Aqui o PATH vai sabotado de
// propósito — o teste só passa se o script chamar o tar.exe pelo caminho absoluto do System32.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const RAIZ = resolve(import.meta.dirname, '..')
const VERSAO = '33.0.0'
const MSYS = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'usr', 'bin')
const SYSTEM32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
// Por caminho absoluto: o PATH do teste vai sabotado, e o powershell.exe mora num canto do System32.
const POWERSHELL = join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const windows = process.platform === 'win32'

// O tar que não abre zip: o do MSYS, quando o Git está aqui; senão, um tar.exe de mentira que só erra.
function pastaDoTarRuim(pasta) {
  if (existsSync(join(MSYS, 'tar.exe'))) return MSYS
  const falsa = join(pasta, 'tar-ruim')
  mkdirSync(falsa, { recursive: true })
  copyFileSync(join(SYSTEM32, 'findstr.exe'), join(falsa, 'tar.exe'))
  return falsa
}

function prepararIlha(t) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-ilha-iniciar-'))
  t.after(() => { try { rmSync(pasta, { recursive: true, force: true }) } catch { /* sobra temporária */ } })
  const electron = join(pasta, 'node_modules', 'electron')
  mkdirSync(electron, { recursive: true })
  writeFileSync(join(electron, 'package.json'), JSON.stringify({ name: 'electron', version: VERSAO }))
  copyFileSync(join(RAIZ, 'apps', 'omni-ilha', 'iniciar.ps1'), join(pasta, 'iniciar.ps1'))
  // Cache como o do npm: o zip do Electron da versão, com o electron.exe dentro.
  const cache = join(pasta, 'cache', 'omni')
  mkdirSync(cache, { recursive: true })
  const dentro = join(pasta, 'zip')
  mkdirSync(dentro, { recursive: true })
  writeFileSync(join(dentro, 'electron.exe'), 'electron de mentira')
  writeFileSync(join(dentro, 'LICENSE'), 'licença de mentira')
  const zip = join(cache, `electron-v${VERSAO}-win32-x64.zip`)
  const compactar = spawnSync(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    `Compress-Archive -Path (Join-Path $env:DENTRO '*') -DestinationPath $env:ZIP -Force`],
  { env: { ...process.env, DENTRO: dentro, ZIP: zip }, encoding: 'utf8', timeout: 120_000 })
  assert.equal(compactar.status, 0, compactar.stderr)
  return { pasta, electron, cache: join(pasta, 'cache') }
}

function soPreparar({ pasta, cache }, caminho) {
  const env = { ...process.env, electron_config_cache: cache, PATH: caminho, Path: caminho, ELECTRON_RUN_AS_NODE: '1' }
  return spawnSync(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(pasta, 'iniciar.ps1'), '-SoPreparar'],
    { env, encoding: 'utf8', timeout: 180_000 })
}

test('-SoPreparar completa a dist do Electron mesmo com o tar do MSYS na frente do PATH', { skip: !windows }, (t) => {
  const ilha = prepararIlha(t)
  const ruim = pastaDoTarRuim(ilha.pasta)
  const r = soPreparar(ilha, `${ruim};${SYSTEM32}`)
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  assert.ok(existsSync(join(ilha.electron, 'dist', 'electron.exe')), 'o electron.exe não saiu do zip')
  assert.equal(readFileSync(join(ilha.electron, 'path.txt'), 'utf8'), 'electron.exe')
})

test('-SoPreparar não mexe em nada quando o Electron já está de pé', { skip: !windows }, (t) => {
  const ilha = prepararIlha(t)
  const dist = join(ilha.electron, 'dist')
  mkdirSync(dist, { recursive: true })
  writeFileSync(join(dist, 'electron.exe'), 'o de sempre')
  const r = soPreparar(ilha, `${SYSTEM32}`)
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  assert.equal(readFileSync(join(dist, 'electron.exe'), 'utf8'), 'o de sempre')
  assert.equal(existsSync(join(ilha.electron, 'path.txt')), false, 'nem o path.txt foi reescrito')
})
