import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// Portão de privacidade antes do push, num repositório git temporário e só com termos FICTÍCIOS.
// O portão roda pela linha de comando, como roda de verdade: lista, chave e exceções genéricas vêm de
// arquivos locais apontados por variável de ambiente; o que se varre são os commits ainda não publicados
// no remoto, um a um, e a árvore final.

const RAIZ = dirname(dirname(fileURLToPath(import.meta.url)))
const PORTAO = join(RAIZ, 'scripts', 'privacidade-pre-push.mjs')
const CHAVE = 'a1'.repeat(32)
// A digital da exceção é HMAC-SHA256 da linha inteira (sem \r, sem espaço nas pontas) com a chave local,
// truncada em 32 hexadecimais. Calculada aqui de forma independente do módulo.
const digital = (linha) => createHmac('sha256', Buffer.from(CHAVE, 'hex')).update(linha.replace(/\r$/, '').trim()).digest('hex').slice(0, 32)

function repo(t, { excecoes = [] } = {}) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-privacidade-portao-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const trabalho = join(pasta, 'trabalho')
  const remoto = join(pasta, 'remoto.git')
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Teste', '-c', 'user.email=teste@exemplo.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: trabalho, encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '-q', '--bare', remoto])
  mkdirSync(trabalho)
  git('init', '-q')
  git('checkout', '-q', '-b', 'main')
  const gravar = (arquivo, texto) => { mkdirSync(dirname(join(trabalho, arquivo)), { recursive: true }); writeFileSync(join(trabalho, arquivo), texto) }
  const commitar = (mensagem) => { git('add', '-A'); git('commit', '-q', '-m', mensagem); return git('rev-parse', '--short=7', 'HEAD') }
  gravar('a/permitido.mjs', 'const x = 1\n// zulu antigo justificado\n')
  gravar('b/limpo.mjs', 'ok\n')
  commitar('base')
  git('remote', 'add', 'origin', remoto)
  git('push', '-q', 'origin', 'main')
  const lista = join(pasta, 'termos.txt')
  writeFileSync(lista, ['termo: zulu', 'termo: kilo lima', ...excecoes.map((e) => `excecao: ${e}`)].join('\n') + '\n')
  writeFileSync(join(pasta, 'chave.hmac'), CHAVE)
  writeFileSync(join(pasta, 'excecoes.json'), JSON.stringify({ excecoes: [] }))
  const portao = () => {
    const r = spawnSync(process.execPath, [PORTAO], {
      cwd: trabalho,
      encoding: 'utf8',
      env: { ...process.env, OMNI_PRIVACIDADE_TERMOS: lista, OMNI_PRIVACIDADE_CHAVE: join(pasta, 'chave.hmac'), OMNI_PRIVACIDADE_EXCECOES: join(pasta, 'excecoes.json') }
    })
    const saida = `${r.stdout}${r.stderr}`
    const problemas = saida.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('portão de privacidade')).sort()
    return { status: r.status, saida, problemas }
  }
  return { gravar, commitar, portao, apagar: (arquivo) => rmSync(join(trabalho, arquivo)) }
}

const JUSTIFICADA = `a/permitido.mjs:2 | zulu | ${digital('// zulu antigo justificado')} | fixture que exercita a regra`

test('controle: ocorrência justificada intacta e commit limpo passam', (t) => {
  const r = repo(t, { excecoes: [JUSTIFICADA] })
  r.gravar('b/limpo.mjs', 'ok 2\n')
  r.commitar('ajuste limpo')
  const p = r.portao()
  assert.deepEqual([p.status, p.problemas], [0, []], p.saida)
})

test('(a) substituir a ocorrência justificada por outra, com a mesma contagem, falha', (t) => {
  const r = repo(t, { excecoes: [JUSTIFICADA] })
  r.gravar('a/permitido.mjs', 'const x = 1\n// zulu novo sem justificativa\n')
  const sha = r.commitar('troca o comentário')
  const p = r.portao()
  assert.equal(p.status, 1, p.saida)
  assert.deepEqual(p.problemas, [
    'árvore: exceção obsoleta  a/permitido.mjs:2 lista#1',
    'árvore: sem exceção  a/permitido.mjs:2 lista#1',
    `commit ${sha}: inclusão  a/permitido.mjs:2 lista#1`
  ].sort())
})

test('(b) termo incluído num commit e removido no seguinte falha no commit que incluiu', (t) => {
  const r = repo(t, { excecoes: [JUSTIFICADA] })
  r.gravar('b/limpo.mjs', 'ok\npasso por kilo lima\n')
  const inclui = r.commitar('inclui')
  r.gravar('b/limpo.mjs', 'ok\n')
  r.commitar('remove')
  const p = r.portao()
  assert.equal(p.status, 1, p.saida)
  assert.deepEqual(p.problemas, [`commit ${inclui}: inclusão  b/limpo.mjs:2 lista#2`])
})

test('(c) nome de arquivo acrescentado ou renomeado com termo falha, sem mostrar o nome', (t) => {
  const r = repo(t, { excecoes: [JUSTIFICADA] })
  r.gravar('docs/notas-zulu.md', 'texto limpo\n')
  const novo = r.commitar('nota nova')
  const p = r.portao()
  assert.equal(p.status, 1, p.saida)
  assert.deepEqual(p.problemas, [
    'árvore: nome de arquivo  entrada 3 lista#1',
    `commit ${novo}: nome de arquivo  entrada 1 lista#1`
  ].sort())
  assert.doesNotMatch(p.saida, /zulu/i, 'a saída não mostra o nome que tem o termo')
})

test('(c) renomear um arquivo para um nome com termo também falha', (t) => {
  const r = repo(t, { excecoes: [JUSTIFICADA] })
  r.apagar('b/limpo.mjs')
  r.gravar('b/kilo-lima.mjs', 'ok\n')
  const renomeia = r.commitar('renomeia')
  const p = r.portao()
  assert.equal(p.status, 1, p.saida)
  assert.deepEqual(p.problemas, [
    'árvore: nome de arquivo  entrada 2 lista#2',
    `commit ${renomeia}: nome de arquivo  entrada 1 lista#2`
  ].sort())
  assert.doesNotMatch(p.saida, /kilo/i)
})

test('(d) termo na mensagem de um commit intermediário falha', (t) => {
  const r = repo(t, { excecoes: [JUSTIFICADA] })
  r.gravar('b/limpo.mjs', 'ok 1\n')
  const meio = r.commitar('ajuste\n\nmexe no Kilo-Lima')
  r.gravar('b/limpo.mjs', 'ok 2\n')
  r.commitar('ajuste final')
  const p = r.portao()
  assert.equal(p.status, 1, p.saida)
  assert.deepEqual(p.problemas, [`commit ${meio}: mensagem  linha 3 lista#2`])
  assert.doesNotMatch(p.saida, /kilo/i)
})
