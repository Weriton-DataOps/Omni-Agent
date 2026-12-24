import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// Guarda do registro de fixadores de defeito (EN0.3, AC01): cada entrada aponta
// para um teste que existe e carrega o marcador com a mesma EN; nenhum marcador
// vive no repositório sem entrada no registro.

const TESTES = dirname(fileURLToPath(import.meta.url))
const RAIZ = dirname(TESTES)
const ESTE_ARQUIVO = fileURLToPath(import.meta.url)
const CRITERIO = 'nenhum teste válido falha; fixador é invertido no mesmo commit da correção'
const PREFIXOS = { fixador: 'FIXADOR-DE-DEFEITO', coberturaFaltante: 'COBERTURA-FALTANTE' }
const MARCADOR = /(FIXADOR-DE-DEFEITO|COBERTURA-FALTANTE) ([FC]\d{2}): (inverter|remover|ganhar-caso) em (EN\d+\.\d+) \(/
const INICIO_DE_BLOCO = /^\s*(test\(|async function |function )/

async function registro() {
  return JSON.parse(await readFile(join(TESTES, 'fixadores-de-defeito.json'), 'utf8'))
}

function entradas(dados) {
  return [
    ...dados.fixadores.map((item) => ({ ...item, tipo: 'fixador' })),
    ...dados.coberturaFaltante.map((item) => ({ ...item, tipo: 'coberturaFaltante' }))
  ]
}

async function arquivosDeTeste() {
  const nomes = await readdir(TESTES)
  return nomes
    .filter((nome) => /\.test\.(mjs|ts)$/.test(nome))
    .map((nome) => join(TESTES, nome))
    .filter((caminho) => caminho !== ESTE_ARQUIVO)
}

function blocoQueContem(linhas, indice) {
  for (let atual = indice; atual >= 0; atual -= 1) {
    if (INICIO_DE_BLOCO.test(linhas[atual])) return linhas[atual]
  }
  return ''
}

test('registro grava o critério de aceite e ids únicos', async () => {
  const dados = await registro()
  assert.equal(dados.entrega, 'EN0.3')
  assert.equal(dados.criterioDeAceite, CRITERIO)
  assert.deepEqual(dados.marcadores, PREFIXOS)
  const ids = entradas(dados).map((item) => item.id)
  assert.equal(new Set(ids).size, ids.length, 'id repetido no registro')
  assert.ok(dados.fixadores.length > 0)
  assert.ok(dados.validosQueFicam.length > 0)
  for (const item of entradas(dados)) {
    assert.match(item.inverteEm, /^EN\d+\.\d+$/, item.id)
    assert.ok(item.afirmaHoje && item.depois && item.acDaCorrecao, `${item.id} sem descrição completa`)
  }
})

test('cada entrada aponta para arquivo existente com um único marcador da mesma EN, dentro do teste citado', async () => {
  const dados = await registro()
  for (const item of entradas(dados)) {
    const texto = await readFile(join(RAIZ, item.arquivo), 'utf8')
    const linhas = texto.split(/\r?\n/)
    const esperado = `${PREFIXOS[item.tipo]} ${item.id}: ${item.acao} em ${item.inverteEm} (`
    const achados = linhas
      .map((linha, indice) => ({ linha, indice }))
      .filter(({ linha }) => linha.includes(`${PREFIXOS[item.tipo]} ${item.id}:`))
    assert.equal(achados.length, 1, `${item.id}: esperado um marcador em ${item.arquivo}`)
    assert.ok(achados[0].linha.includes(esperado), `${item.id}: marcador diverge do registro (${esperado})`)
    assert.ok(texto.includes(item.ancora), `${item.id}: âncora ausente em ${item.arquivo}`)
    assert.ok(
      blocoQueContem(linhas, achados[0].indice).includes(item.ancora),
      `${item.id}: marcador fora do bloco "${item.ancora}"`
    )
  }
})

test('nenhum marcador sem entrada no registro e nenhum marcador malformado', async () => {
  const dados = await registro()
  const conhecidos = new Map(entradas(dados).map((item) => [item.id, item]))
  for (const caminho of await arquivosDeTeste()) {
    const linhas = (await readFile(caminho, 'utf8')).split(/\r?\n/)
    for (const linha of linhas) {
      if (!linha.includes(PREFIXOS.fixador) && !linha.includes(PREFIXOS.coberturaFaltante)) continue
      const achado = MARCADOR.exec(linha)
      assert.ok(achado, `marcador malformado em ${caminho}: ${linha.trim()}`)
      const item = conhecidos.get(achado[2])
      assert.ok(item, `marcador órfão ${achado[2]} em ${caminho}`)
      assert.equal(join(RAIZ, item.arquivo), caminho, `${achado[2]} registrado em outro arquivo`)
      assert.equal(achado[4], item.inverteEm, `${achado[2]} aponta para outra EN`)
    }
  }
})
