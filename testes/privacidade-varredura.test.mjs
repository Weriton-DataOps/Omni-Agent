import assert from 'node:assert/strict'
import test from 'node:test'

import {
  aplicarExcecoes,
  formatarAchado,
  lerListaLocal,
  varrerArquivos,
  varrerTexto
} from '../scripts/privacidade-varrer.mjs'

// Mecanismo da varredura de privacidade, só com termos FICTÍCIOS. A lista real de termos fica num arquivo
// local fora do repositório e nunca entra aqui; este teste prova que o scanner acha, conta e falha certo.

const LISTA = [
  '# termos fictícios',
  'termo: zulu',
  'termo: kilo lima',
  'termo: 198 51 100',
  'excecao: a/permitido.mjs | zulu | 2 | fixture que exercita a regra',
  'excecao: a/velho.mjs | kilo lima | 1 | já saiu do arquivo'
].join('\n')

const classes = (achados) => achados.map((a) => `${a.arquivo}:${a.linha} ${a.classe}`).sort()

test('lista local: termos viram ids sem valor, exceções guardam arquivo, termo e contagem', () => {
  const lista = lerListaLocal(LISTA)
  assert.deepEqual(lista.termos.map((t) => t.id), ['lista#2', 'lista#3', 'lista#4'])
  assert.deepEqual(lista.excecoes.map((e) => [e.arquivo, e.classe, e.max]), [['a/permitido.mjs', 'lista#2', 2], ['a/velho.mjs', 'lista#3', 1]])
  assert.throws(() => lerListaLocal('excecao: x.mjs | termo-que-nao-existe | 1 | m'), /exceção da linha 1 cita termo ou classe desconhecida/)
  assert.throws(() => lerListaLocal('termo: zulu\nexcecao: x.mjs | zulu | dois | m'), /contagem inválida na linha 2/)
  assert.throws(() => lerListaLocal('linha solta'), /linha 1 da lista local não é termo nem exceção/)
})

test('acha o termo em separadores variados, sem acento, em várias palavras e dentro de regex', () => {
  const { termos } = lerListaLocal(LISTA)
  const texto = [
    'Zulu-Kilo.Lima em 198.51.100.15', // 1: as três formas
    'const re = /\\bzulu\\b/i', // 2: dentro de regex
    'kilozulu kilo e lima 198.51 e zúlu', // 3: só a palavra inteira; acento não esconde
    'C:\\caminho\\ZULU_x\\kilo_lima' // 4: separadores de caminho e sublinhado
  ].join('\n')
  assert.deepEqual(classes(varrerTexto({ arquivo: 'x.txt', texto, termos })), [
    'x.txt:1 lista#2', 'x.txt:1 lista#3', 'x.txt:1 lista#4',
    'x.txt:2 lista#2',
    'x.txt:3 lista#2',
    'x.txt:4 lista#2', 'x.txt:4 lista#3'
  ])
})

test('padrões genéricos sem lista: perfil de usuário fora da lista sintética e IP privado', () => {
  const montar = (...partes) => partes.join('')
  const texto = [
    montar('C:\\', 'Users\\usuario\\Documents'), // 1: sintético
    montar('cwd: "C:\\\\', 'Users\\\\outra.pessoa\\\\AppData"'), // 2: perfil real
    montar("pasta: 'c--", "Users-outra-pessoa-Documents-x'"), // 3: forma codificada
    montar('C:/', 'Users/x/Documents e c--', 'Users-x-Documents-Omni'), // 4: sintéticos
    montar('host 10.', '1.2.3 e 172.', '20.0.9 e 192.', '168.0.1'), // 5: privados
    'host 172.32.0.1, 192.0.2.7, 8.8.8.8 e versão 10.4' // 6: não privados
  ].join('\n')
  assert.deepEqual(classes(varrerTexto({ arquivo: 'g.txt', texto, termos: [] })), [
    'g.txt:2 perfil', 'g.txt:3 perfil-codificado', 'g.txt:5 ip-privado'
  ])
})

test('exceção vale por arquivo, termo e contagem máxima: uma ocorrência nova no mesmo arquivo falha', () => {
  const { termos, excecoes } = lerListaLocal(LISTA)
  const ler = (conteudo) => (arquivo) => Buffer.from(conteudo[arquivo])
  const base = { 'a/permitido.mjs': 'zulu\nnada\nzulu', 'a/velho.mjs': 'kilo lima' }
  const dentro = aplicarExcecoes(varrerArquivos({ arquivos: Object.keys(base), ler: ler(base), termos }).achados, excecoes)
  assert.deepEqual([dentro.ok, dentro.fora, dentro.excedidas, dentro.obsoletas], [true, [], [], []])

  const mais = { ...base, 'a/permitido.mjs': 'zulu\nzulu\nzulu' }
  const r = aplicarExcecoes(varrerArquivos({ arquivos: Object.keys(mais), ler: ler(mais), termos }).achados, excecoes)
  assert.equal(r.ok, false)
  assert.deepEqual(r.excedidas.map((e) => [e.arquivo, e.classe, e.max, e.encontradas]), [['a/permitido.mjs', 'lista#2', 2, 3]])

  const outro = { ...base, 'b/novo.mjs': 'tem zulu aqui' }
  const s = aplicarExcecoes(varrerArquivos({ arquivos: Object.keys(outro), ler: ler(outro), termos }).achados, excecoes)
  assert.deepEqual([s.ok, classes(s.fora)], [false, ['b/novo.mjs:1 lista#2']], 'a exceção não vale em outro arquivo')
})

test('exceção obsoleta falha: o termo saiu do arquivo e a exceção ficou', () => {
  const { termos, excecoes } = lerListaLocal(LISTA)
  const conteudo = { 'a/permitido.mjs': 'zulu', 'a/velho.mjs': 'limpo' }
  const r = aplicarExcecoes(varrerArquivos({ arquivos: Object.keys(conteudo), ler: (a) => Buffer.from(conteudo[a]), termos }).achados, excecoes)
  assert.equal(r.ok, false)
  assert.deepEqual(r.obsoletas.map((e) => [e.arquivo, e.classe]), [['a/velho.mjs', 'lista#3']])
})

test('erro de leitura de arquivo rastreado falha explicitamente; binário é contado, não some', () => {
  const { termos } = lerListaLocal(LISTA)
  const quebrado = (arquivo) => { if (arquivo === 'b.txt') throw Object.assign(new Error('sem acesso'), { code: 'EACCES' }); return Buffer.from('ok') }
  assert.throws(() => varrerArquivos({ arquivos: ['a.txt', 'b.txt'], ler: quebrado, termos }), /não consegui ler o arquivo rastreado b\.txt \(EACCES\)/)
  assert.throws(() => varrerArquivos({ arquivos: ['a.txt'], ler: () => null, termos }), /não consegui ler o arquivo rastreado a\.txt/)
  const r = varrerArquivos({ arquivos: ['f.bin', 'a.txt'], ler: (a) => Buffer.from(a === 'f.bin' ? '\u0000zulu' : 'zulu'), termos })
  assert.deepEqual([r.binarios, classes(r.achados)], [['f.bin'], ['a.txt:1 lista#2']])
})

test('a saída mostra só arquivo, linha e classe, nunca o valor achado', () => {
  const { termos } = lerListaLocal(LISTA)
  const [achado] = varrerTexto({ arquivo: 'x.txt', texto: 'o zulu está aqui', termos })
  const linha = formatarAchado(achado)
  assert.equal(linha, 'x.txt:1 lista#2')
  assert.doesNotMatch(JSON.stringify(achado), /zulu/)
})
