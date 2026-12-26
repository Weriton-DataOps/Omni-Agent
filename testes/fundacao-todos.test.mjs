// Portão G0 → G1 (r34 EX): os testes todo dos contratos da fundação ficam registrados com a mensagem
// exata da falha em contratos/fundacao/g0-todos-falhando.json. Este teste só confere o registro
// contra os arquivos de teste (nenhum todo sem registro, nenhum registro sem todo, mesma mensagem).
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))

async function lerRegistro() {
  return JSON.parse(await readFile(join(RAIZ_REPO, 'contratos', 'fundacao', 'g0-todos-falhando.json'), 'utf8'))
}

async function todosNosTestes() {
  const nomes = (await readdir(join(RAIZ_REPO, 'testes'))).filter((nome) => /^fundacao-.+\.test\.mjs$/.test(nome))
  const achados = []
  for (const nome of nomes.sort()) {
    const fonte = await readFile(join(RAIZ_REPO, 'testes', nome), 'utf8')
    for (const casamento of fonte.matchAll(/test\('([^']+)',\s*\{\s*todo:/g)) {
      achados.push({ arquivo: `testes/${nome}`, teste: casamento[1] })
    }
  }
  return achados
}

test('registro dos todo do G0: cabeçalho e campos de cada linha', async () => {
  const registro = await lerRegistro()
  assert.equal(registro.schemaVersion, 1)
  assert.equal(registro.contract, 'omni-fundacao-g0-todos-v1')
  // EN5.1 e EN5.3 fecharam os dois ultimos todos do G0: a lista vazia e o estado final do portao
  assert.ok(Array.isArray(registro.todos))
  for (const linha of registro.todos) {
    assert.deepEqual(Object.keys(linha).sort(), ['ac', 'arquivo', 'contrato', 'en', 'erro', 'mensagem', 'teste'])
    assert.match(linha.contrato, /^EN0\.[4-8]$/)
    assert.match(linha.en, /^EN[1-6]\.\d+$/)
    assert.match(linha.ac, /^AC\d{2}$/)
    assert.equal(linha.erro, 'AssertionError')
    assert.ok(linha.mensagem.startsWith(`${linha.en}/${linha.ac}: `), `${linha.teste}: a mensagem começa pela EN que ativa`)
  }
})

test('registro dos todo do G0 bate com os testes: todo todo registrado, mesma mensagem literal no arquivo', async () => {
  const registro = await lerRegistro()
  const achados = await todosNosTestes()
  const chave = (item) => `${item.arquivo}\u0000${item.teste}`
  assert.deepEqual(registro.todos.map(chave).sort(), achados.map(chave).sort())
  for (const linha of registro.todos) {
    const fonte = await readFile(join(RAIZ_REPO, linha.arquivo), 'utf8')
    assert.ok(fonte.includes(`'${linha.mensagem}'`), `${linha.teste}: mensagem registrada não está literal no teste`)
  }
})
