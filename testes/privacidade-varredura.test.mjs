import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  aplicarExcecoes,
  excecoesPublicas,
  formatarAchado,
  lerListaLocal,
  varrerArquivos,
  varrerTexto
} from '../scripts/privacidade-varrer.mjs'

// Mecanismo da varredura de privacidade, só com termos FICTÍCIOS e uma chave fictícia. A lista real de termos
// e as digitais das linhas com dado real ficam em arquivos locais fora do repositório e nunca entram aqui;
// este teste prova que o scanner acha, casa a exceção com a ocorrência concreta e falha certo.

const CHAVE = Buffer.from('b2'.repeat(32), 'hex')
// Calculadas aqui de forma independente do módulo: linha inteira sem \r e sem espaço nas pontas.
const digital = (linha) => createHmac('sha256', CHAVE).update(linha.replace(/\r$/, '').trim()).digest('hex').slice(0, 32)
const ancora = (linha) => createHash('sha256').update(linha.replace(/\r$/, '').trim()).digest('hex').slice(0, 32)

const LISTA = [
  '# termos fictícios',
  'termo: zulu',
  'termo: kilo lima',
  'termo: 198 51 100',
  `excecao: a/permitido.mjs:1 | zulu | ${digital('zulu antigo')} | fixture que exercita a regra`,
  `excecao: a/permitido.mjs:3 | zulu | ${digital('  zulu de novo\r')} | segunda ocorrência justificada`,
  `excecao: a/velho.mjs:1 | kilo lima | ${digital('kilo lima')} | já saiu do arquivo`
].join('\n')

const classes = (achados) => achados.map((a) => `${a.arquivo}:${a.linha} ${a.classe}`).sort()

test('lista local: termos viram ids sem valor, exceções guardam arquivo, linha, termo e digital da linha', () => {
  const lista = lerListaLocal(LISTA)
  assert.deepEqual(lista.termos.map((t) => t.id), ['lista#2', 'lista#3', 'lista#4'])
  assert.deepEqual(lista.excecoes.map((e) => [e.arquivo, e.linha, e.classe, e.digital]), [
    ['a/permitido.mjs', 1, 'lista#2', digital('zulu antigo')],
    ['a/permitido.mjs', 3, 'lista#2', digital('zulu de novo')],
    ['a/velho.mjs', 1, 'lista#3', digital('kilo lima')]
  ])
  assert.throws(() => lerListaLocal(`excecao: x.mjs | termo-que-nao-existe | ${'0'.repeat(32)} | m`), /exceção da linha 1 cita termo ou classe desconhecida/)
  assert.throws(() => lerListaLocal('termo: zulu\nexcecao: x.mjs | zulu | 2 | m'), /digital inválida na linha 2/)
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


const ler = (conteudo) => (arquivo) => Buffer.from(conteudo[arquivo])
const aplicar = (conteudo, excecoes, termos) => aplicarExcecoes(varrerArquivos({ arquivos: Object.keys(conteudo), ler: ler(conteudo), termos, chave: CHAVE }).achados, excecoes)

test('exceção concreta: vale só para a linha justificada; substituir com a mesma contagem falha, ocorrência nova falha', () => {
  const { termos, excecoes } = lerListaLocal(LISTA)
  // CRLF e espaço nas pontas não mudam a linha justificada
  const base = { 'a/permitido.mjs': 'zulu antigo\r\nnada\r\n  zulu de novo  ', 'a/velho.mjs': 'kilo lima' }
  const dentro = aplicar(base, excecoes, termos)
  assert.deepEqual([dentro.ok, dentro.fora, dentro.obsoletas], [true, [], []])

  const trocada = { ...base, 'a/permitido.mjs': 'zulu antigo\nnada\nzulu trocado' }
  const r = aplicar(trocada, excecoes, termos)
  assert.equal(r.ok, false, 'mesma contagem, outra linha: a exceção não cobre')
  assert.deepEqual(classes(r.fora), ['a/permitido.mjs:3 lista#2'])
  assert.deepEqual(r.obsoletas.map((e) => [e.arquivo, e.linha, e.classe]), [['a/permitido.mjs', 3, 'lista#2']])

  const mais = { ...base, 'a/permitido.mjs': 'zulu antigo\nzulu antigo\nzulu de novo' }
  const s = aplicar(mais, excecoes, termos)
  assert.deepEqual([s.ok, classes(s.fora)], [false, ['a/permitido.mjs:2 lista#2']], 'cada exceção cobre UMA ocorrência')

  const outro = { ...base, 'a/permitido.mjs': 'nada\nnada\nzulu de novo', 'b/novo.mjs': 'zulu antigo' }
  const u = aplicar(outro, excecoes, termos)
  assert.deepEqual([u.ok, classes(u.fora), u.obsoletas.map((e) => e.arquivo)], [false, ['b/novo.mjs:1 lista#2'], ['a/permitido.mjs']], 'a exceção não vale em outro arquivo')
})

test('exceção obsoleta falha: a linha justificada saiu do arquivo e a exceção ficou', () => {
  const { termos, excecoes } = lerListaLocal(LISTA)
  const r = aplicar({ 'a/permitido.mjs': 'zulu antigo\nzulu de novo', 'a/velho.mjs': 'limpo' }, excecoes, termos)
  assert.equal(r.ok, false)
  assert.deepEqual(r.obsoletas.map((e) => [e.arquivo, e.classe]), [['a/velho.mjs', 'lista#3']])
})

test('exceção pública: âncora de linha sintética, só classe genérica, nunca em linha com termo da lista', (t) => {
  const { termos } = lerListaLocal(LISTA)
  const montar = (...partes) => partes.join('')
  const sintetica = montar("bloqueia('10.", "0.0.1')")
  const publica = [{ arquivo: 'c/ssrf.spec.ts', classe: 'ip-privado', linha: 1, ancora: ancora(sintetica), motivo: 'faixa de exemplo' }]
  const ok = aplicarExcecoes(varrerArquivos({ arquivos: ['c/ssrf.spec.ts'], ler: () => Buffer.from(sintetica), termos }).achados, publica)
  assert.deepEqual([ok.ok, ok.fora], [true, []], 'a âncora pública não precisa da chave local')

  const trocada = montar("bloqueia('10.", "0.0.2')")
  const r = aplicarExcecoes(varrerArquivos({ arquivos: ['c/ssrf.spec.ts'], ler: () => Buffer.from(trocada), termos }).achados, publica)
  assert.deepEqual([r.ok, classes(r.fora), r.obsoletas.length], [false, ['c/ssrf.spec.ts:1 ip-privado'], 1])

  const comTermo = montar("bloqueia('10.", "0.0.1') // zulu")
  const comLista = [{ ...publica[0], ancora: ancora(comTermo) }, { arquivo: 'c/ssrf.spec.ts', classe: 'lista#2', digital: digital(comTermo) }]
  const s = aplicarExcecoes(varrerArquivos({ arquivos: ['c/ssrf.spec.ts'], ler: () => Buffer.from(comTermo), termos, chave: CHAVE }).achados, comLista)
  assert.equal(s.ok, false, 'âncora pública em linha com termo seria digital pública de dado real')
  assert.deepEqual(classes(s.ancorasEmLinhaComTermo), ['c/ssrf.spec.ts:1 ip-privado'])

  const pasta = mkdtempSync(join(tmpdir(), 'omni-privacidade-publicas-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const arquivo = (excecoes) => { const f = join(pasta, `${Math.random()}.json`); writeFileSync(f, JSON.stringify({ excecoes })); return f }
  assert.equal(excecoesPublicas(arquivo(publica)).length, 1)
  assert.throws(() => excecoesPublicas(arquivo([{ ...publica[0], classe: 'lista#2' }])), /exceção pública só pode usar classe genérica/)
  assert.throws(() => excecoesPublicas(arquivo([{ ...publica[0], digital: digital(sintetica) }])), /exceção pública não leva digital local/)
  assert.throws(() => excecoesPublicas(arquivo([{ ...publica[0], ancora: 'curta' }])), /exceção pública incompleta/)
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
