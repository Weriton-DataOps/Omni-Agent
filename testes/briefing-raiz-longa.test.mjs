import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 0.47.6: o briefing do despacho de falha cita o operador pela raiz da instalação. Na 0.47.5 o turno
// de automação não interativo (UserPromptSubmit com agent_id) cabia com poucas dezenas de caracteres
// de folga: na raiz instalada (~85 caracteres) o briefing saía por orçamento ("Saíram:
// turn:automation") e o despacho não acontecia. O runtime roda aqui de uma junção de nome longo, em
// processo filho com --preserve-symlinks, para que o caminho longo chegue de verdade ao briefing.

const repositorio = dirname(dirname(fileURLToPath(import.meta.url)))
const fixture = join(repositorio, 'testes', 'fixtures', 'turno-automacao-raiz.mjs')

async function raizComComprimento(base, comprimento) {
  const prefixo = join(base, 'r')
  const nome = `r${'x'.repeat(Math.max(1, comprimento - prefixo.length))}`
  const caminho = join(base, nome)
  await symlink(repositorio, caminho, 'junction')
  return caminho
}

function turnoDeAutomacao(raizDoRuntime, casa) {
  const execucao = spawnSync(process.execPath, ['--preserve-symlinks', fixture, raizDoRuntime, casa], {
    encoding: 'utf8',
    env: process.env,
    timeout: 60_000
  })
  assert.equal(execucao.status, 0, execucao.stderr)
  return JSON.parse(execucao.stdout.trim().split('\n').at(-1))
}

for (const comprimento of [40, 100, 180]) {
  test(`turno de automação não interativo: o briefing entra inteiro com raiz de ${comprimento} caracteres`, async () => {
    const base = await mkdtemp(join(tmpdir(), 'omni-raiz-'))
    let raizDoRuntime = null
    try {
      raizDoRuntime = await raizComComprimento(base, comprimento)
      assert.ok(raizDoRuntime.length >= comprimento, `raiz de ${raizDoRuntime.length} caracteres`)
      const casa = join(base, 'casa')
      await mkdir(casa, { recursive: true })
      const saida = turnoDeAutomacao(raizDoRuntime, casa)
      assert.equal(saida.aviso?.includes('turn:automation') ?? false, false, `briefing descartado por orçamento: ${saida.aviso}`)
      assert.equal(saida.despacho, true)
      assert.equal(saida.briefingFechado, true)
      assert.equal(saida.operador, true, 'o operador do briefing aponta a raiz carregada')
      // O que é obrigatório continua no turno: RULES e a fronteira de autoridade.
      assert.equal(saida.regras, true)
      assert.equal(saida.fronteira, true)
      assert.ok(saida.caracteres <= 9_900)
      assert.deepEqual(saida.job, { state: 'queued', dispatchState: 'requested', attempts: 0 })
    } finally {
      // A junção sai antes da pasta: o rm nunca atravessa para o repositório.
      if (raizDoRuntime) await unlink(raizDoRuntime).catch(() => {})
      await rm(base, { recursive: true, force: true })
    }
  })
}
