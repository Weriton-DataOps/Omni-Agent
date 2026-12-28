// Guarda de TESTE do OMNI_CASA_BANCO (G6 P10). Em 27/12, suítes rodadas com o OMNI_CASA_BANCO herdado
// da sessão trocaram o omni.db de uma sessão por um arquivo de 2.800 bytes. Sob o executor de testes do
// Node, a pasta do banco fora da temporária é recusada antes de qualquer banco ser aberto; fora dele
// (produção), nada muda. Para nunca encostar em pasta real, a "temporária" do teste é uma subpasta da
// temporária do sistema (TEMP/TMP trocados só aqui), e o "fora" é a pasta irmã dela.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { ERRO_TESTE_BANCO_FORA_DO_TEMP, arquivoDoBanco, comBancoDaCasa, pastaDoBanco } from '../runtime/casa/banco.mjs'

const URL_DO_BANCO = new URL('../runtime/casa/banco.mjs', import.meta.url).href
const VARIAVEIS = ['TEMP', 'TMP', 'TMPDIR', 'OMNI_CASA_BANCO']

// raiz/temp faz o papel da temporária do sistema; raiz/fora é "fora do temporário", e continua
// dentro da temporária real (o mutante que abrisse o banco ali não toca em nada de verdade).
function comTemporarioTrocado(corpo) {
  const raiz = mkdtempSync(join(tmpdir(), 'omni-guarda-banco-'))
  const temp = join(raiz, 'temp')
  const fora = join(raiz, 'fora')
  mkdirSync(temp)
  const antes = Object.fromEntries(VARIAVEIS.map((nome) => [nome, process.env[nome]]))
  process.env.TEMP = temp
  process.env.TMP = temp
  process.env.TMPDIR = temp
  try {
    return corpo({ raiz, temp, fora, casa: join(temp, 'casa') })
  } finally {
    for (const [nome, valor] of Object.entries(antes)) {
      if (valor === undefined) delete process.env[nome]
      else process.env[nome] = valor
    }
    rmSync(raiz, { recursive: true, force: true })
  }
}

const recusa = (fora) => (erro) => {
  assert.equal(erro?.code, ERRO_TESTE_BANCO_FORA_DO_TEMP)
  assert.match(erro.message, /^Teste recusado: OMNI_CASA_BANCO aponta para fora da pasta temporária/)
  assert.ok(erro.message.includes(resolve(fora)), 'a mensagem diz qual caminho foi recusado')
  assert.match(erro.message, /env -u OMNI_CASA_BANCO/)
  return true
}

test('guarda: OMNI_CASA_BANCO fora da pasta temporaria recusa o teste antes de abrir o banco', () => comTemporarioTrocado(({ casa, fora }) => {
  assert.equal(resolve(tmpdir()), resolve(join(fora, '..', 'temp')), 'a temporária do teste é a trocada')
  let abriu = false
  assert.throws(() => comBancoDaCasa(casa, 'omni', () => { abriu = true }, { OMNI_CASA_BANCO: fora }), recusa(fora))
  assert.equal(abriu, false)
  assert.equal(existsSync(fora), false, 'nem a pasta nem o banco nascem fora do temporário')
  // Herdado: o processo de teste com a variável no ambiente (o caso de 27/12) recusa pelo env padrão.
  process.env.OMNI_CASA_BANCO = fora
  assert.throws(() => pastaDoBanco(casa), recusa(fora))
  assert.throws(() => arquivoDoBanco(casa, 'omni'), recusa(fora))
  assert.equal(existsSync(fora), false)
}))

test('guarda: OMNI_CASA_BANCO dentro da pasta temporaria e sem a variavel seguem abrindo o banco', () => comTemporarioTrocado(({ casa, temp }) => {
  const dentro = join(temp, 'banco')
  assert.equal(pastaDoBanco(casa, { OMNI_CASA_BANCO: dentro }), dentro)
  assert.equal(comBancoDaCasa(casa, 'omni', () => 'aberto', { OMNI_CASA_BANCO: dentro }), 'aberto')
  assert.ok(existsSync(join(dentro, 'omni.db')))
  assert.equal(comBancoDaCasa(casa, 'omni', () => 'aberto', {}), 'aberto')
  assert.ok(existsSync(join(casa, 'casa', 'omni.db')))
}))

test('guarda: junction ou symlink dentro do temporario apontando para fora nao passa (caminho real)', () => comTemporarioTrocado(({ casa, temp, fora }) => {
  // No Windows, junction não pede admin; no resto, symlink de pasta.
  mkdirSync(fora)
  const ponte = join(temp, 'ponte')
  symlinkSync(fora, ponte, process.platform === 'win32' ? 'junction' : 'dir')
  const pelaPonte = join(ponte, 'banco')
  let abriu = false
  assert.throws(() => comBancoDaCasa(casa, 'omni', () => { abriu = true }, { OMNI_CASA_BANCO: pelaPonte }), recusa(pelaPonte))
  assert.throws(() => pastaDoBanco(casa, { OMNI_CASA_BANCO: ponte }), recusa(ponte))
  assert.equal(abriu, false)
  assert.deepEqual(readdirSync(fora), [], 'nada nasce do outro lado da ponte')
  // Positivo: a ponte que aponta para dentro do temporário segue valendo.
  const interna = join(temp, 'interna')
  mkdirSync(interna)
  symlinkSync(interna, join(temp, 'ponte-interna'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(comBancoDaCasa(casa, 'omni', () => 'aberto', { OMNI_CASA_BANCO: join(temp, 'ponte-interna', 'banco') }), 'aberto')
  assert.ok(existsSync(join(interna, 'banco', 'omni.db')))
}))

test('guarda: fora do executor de testes (producao) o caminho volta como veio', () => comTemporarioTrocado(({ temp, fora }) => {
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp }
  delete env.NODE_TEST_CONTEXT
  delete env.OMNI_CASA_BANCO
  const codigo = `const { pastaDoBanco } = await import(${JSON.stringify(URL_DO_BANCO)});` +
    `process.stdout.write(pastaDoBanco('casa', { OMNI_CASA_BANCO: ${JSON.stringify(fora)} }))`
  const filho = spawnSync(process.execPath, ['--input-type=module', '-e', codigo], { env, encoding: 'utf8', windowsHide: true })
  assert.equal(filho.status, 0, filho.stderr)
  assert.equal(filho.stdout, resolve(fora))
  assert.equal(existsSync(fora), false, 'só o caminho: nada é aberto')
}))
