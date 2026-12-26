// EN5.4 r4 · contencao das travas de arquivo no Windows. No runner do CI, um lock recem-liberado ainda
// segurado por outro handle (antivirus, exclusao pendente) devolve EPERM ou EACCES ao abrir com 'wx'.
// Isso e contencao, igual ao EEXIST: quem grava espera a vez, nao derruba a escrita. O adaptador TS
// (node-local-file-lock) ja tratava assim; a trava de failures.lock so reconhecia EEXIST.
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { sincronizarAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import { sincronizarAutomacaoMelhorias } from '../runtime/automacao-melhorias.mjs'
import { proporMelhoriaOperacional } from '../runtime/ciclo-operacional.mjs'
import { materializarMelhoriaOperacional } from '../runtime/evolucao.mjs'
import { lerFalhas, registrarFalha } from '../runtime/falhas.mjs'

const failure = {
  agent: 'omni',
  action: 'consultar disponibilidade do banco',
  failureClass: 'dependency',
  signature: 'ECONNREFUSED ao abrir conexao do Postgres'
}

// Troca o open do builtin pelas proximas N aberturas de failures.lock, devolvendo o codigo pedido,
// e restaura no fim. syncBuiltinESMExports propaga a troca para o import nomeado de falhas.mjs.
async function comAberturasRecusadas(codigo, vezes, executar) {
  const original = fsp.open
  let recusadas = 0
  fsp.open = async (caminho, ...resto) => {
    if (String(caminho).endsWith('failures.lock') && recusadas < vezes) {
      recusadas += 1
      throw Object.assign(new Error(`${codigo}: operation not permitted, open '${caminho}'`), { code: codigo })
    }
    return original(caminho, ...resto)
  }
  syncBuiltinESMExports()
  try {
    await executar()
    return recusadas
  } finally {
    fsp.open = original
    syncBuiltinESMExports()
  }
}

for (const codigo of ['EPERM', 'EACCES']) {
  test(`r4 trava de falhas: ${codigo} ao abrir o lock e contencao, a escrita espera e grava`, async () => {
    const casa = await mkdtemp(join(tmpdir(), 'omni-trava-contencao-'))
    try {
      const recusadas = await comAberturasRecusadas(codigo, 3, async () => {
        await assert.doesNotReject(registrarFalha(casa, { ...failure, evidenceId: `contencao-${codigo}` }))
      })
      assert.equal(recusadas, 3, 'a troca do open alcancou a trava')
      const store = await lerFalhas(casa)
      assert.equal(store.patterns.length, 1)
      assert.equal(store.patterns[0].occurrences, 1)
    } finally {
      await rm(casa, { recursive: true, force: true })
    }
  })
}

test('r4 trava de falhas: erro que nao e contencao continua subindo na hora', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-trava-contencao-'))
  try {
    await comAberturasRecusadas('ENOSPC', 1, async () => {
      await assert.rejects(registrarFalha(casa, { ...failure, evidenceId: 'contencao-enospc' }), { code: 'ENOSPC' })
    })
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('r4 trava de falhas: contencao sem fim ainda termina em trava ocupada, sem esperar para sempre', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-trava-contencao-'))
  try {
    await comAberturasRecusadas('EPERM', 1_000, async () => {
      await assert.rejects(registrarFalha(casa, { ...failure, evidenceId: 'contencao-sem-fim' }), { code: 'OMNI_REGISTRO_FALHAS_TRAVA_OCUPADA' })
    })
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// EN5.4 r5 · a mesma contencao nas duas travas do arbitro de automacoes. A medicao da trava do ciclo
// (depois da correcao, sem carga) ainda teve 1 rodada em 8 caindo com EPERM na trava de falhas do
// arbitro: lock() de automacao-falhas e adquirirTrava() de automacao-melhorias so reconheciam EEXIST.
async function comAberturasRecusadasEm(sufixo, codigo, vezes, executar) {
  const original = fsp.open
  let recusadas = 0
  fsp.open = async (caminho, ...resto) => {
    if (String(caminho).endsWith(sufixo) && recusadas < vezes) {
      recusadas += 1
      throw Object.assign(new Error(`${codigo}: operation not permitted, open '${caminho}'`), { code: codigo })
    }
    return original(caminho, ...resto)
  }
  syncBuiltinESMExports()
  try {
    await executar()
    return recusadas
  } finally {
    fsp.open = original
    syncBuiltinESMExports()
  }
}

const TRAVAS_DO_ARBITRO = [
  { nome: 'automacao de falhas', sufixo: 'failure-automation.lock', ocupada: 'OMNI_FALHAS_TRAVA_OCUPADA', tomar: (casa) => sincronizarAutomacaoFalhas(casa) },
  { nome: 'automacao de melhorias', sufixo: 'operational-improvement-automation.lock', ocupada: 'OMNI_MELHORIAS_TRAVA_OCUPADA', tomar: (casa) => sincronizarAutomacaoMelhorias(casa) }
]

for (const trava of TRAVAS_DO_ARBITRO) {
  for (const codigo of ['EPERM', 'EACCES']) {
    test(`r5 trava da ${trava.nome}: ${codigo} ao abrir o lock e contencao, a escrita espera e segue`, async () => {
      const casa = await mkdtemp(join(tmpdir(), 'omni-trava-contencao-'))
      try {
        const recusadas = await comAberturasRecusadasEm(trava.sufixo, codigo, 3, async () => {
          await assert.doesNotReject(trava.tomar(casa))
        })
        assert.equal(recusadas, 3, 'a troca do open alcancou a trava')
      } finally {
        await rm(casa, { recursive: true, force: true })
      }
    })
  }

  test(`r5 trava da ${trava.nome}: erro que nao e contencao sobe na hora e contencao sem fim termina em trava ocupada`, async () => {
    const casa = await mkdtemp(join(tmpdir(), 'omni-trava-contencao-'))
    try {
      await comAberturasRecusadasEm(trava.sufixo, 'ENOSPC', 1, async () => {
        await assert.rejects(trava.tomar(casa), { code: 'ENOSPC' })
      })
      await comAberturasRecusadasEm(trava.sufixo, 'EPERM', 1_000, async () => {
        await assert.rejects(trava.tomar(casa), { code: trava.ocupada })
      })
    } finally {
      await rm(casa, { recursive: true, force: true })
    }
  })
}

// EN5.4 r5c · a trava do repositorio canonico da evolucao (.git/omni-evolution.lock) tem o mesmo defeito:
// so reconhecia EEXIST. No runner Windows do CI, dez materializacoes concorrentes cairam com EPERM ao abrir o
// lock (evolucao.test.mjs, materializacoes concorrentes). EPERM e EACCES sao contencao: espera a vez.
async function repositorioComMelhoriaPronta(base) {
  const casa = join(base, 'home')
  const repo = join(base, 'repo')
  await mkdir(join(repo, '.git'), { recursive: true })
  await mkdir(join(repo, 'contratos', 'operacao'), { recursive: true })
  await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'omni-agent' }), 'utf8')
  await writeFile(join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'), JSON.stringify({
    schemaVersion: 1, contract: 'omni-learned-rules-v1', rules: []
  }), 'utf8')
  const input = { category: 'owner-correction', destination: 'operational-rule', statement: 'Regra confirmada da contencao.' }
  await proporMelhoriaOperacional(casa, input)
  const id = (await proporMelhoriaOperacional(casa, input)).candidate.id
  return { casa, repo, id }
}

for (const codigo of ['EPERM', 'EACCES']) {
  test(`r5c trava do repositorio da evolucao: ${codigo} ao abrir o lock e contencao, a materializacao espera e grava`, async () => {
    const base = await mkdtemp(join(tmpdir(), 'omni-trava-contencao-evolucao-'))
    try {
      const { casa, repo, id } = await repositorioComMelhoriaPronta(base)
      let resultado = null
      const recusadas = await comAberturasRecusadasEm('omni-evolution.lock', codigo, 3, async () => {
        await assert.doesNotReject(async () => {
          resultado = await materializarMelhoriaOperacional(casa, id, repo)
        }, 'contencao na trava nao derruba a materializacao')
      })
      assert.equal(recusadas, 3, 'a troca do open alcancou a trava')
      assert.equal(resultado?.result, 'materialized-pending-release')
      const regras = JSON.parse(await readFile(join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'), 'utf8')).rules
      assert.equal(regras.length, 1)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
}

test('r5c trava do repositorio da evolucao: erro que nao e contencao sobe na hora e nada e gravado', async () => {
  const base = await mkdtemp(join(tmpdir(), 'omni-trava-contencao-evolucao-'))
  try {
    const { casa, repo, id } = await repositorioComMelhoriaPronta(base)
    await comAberturasRecusadasEm('omni-evolution.lock', 'ENOSPC', 1, async () => {
      await assert.rejects(materializarMelhoriaOperacional(casa, id, repo), { code: 'ENOSPC' })
    })
    const regras = JSON.parse(await readFile(join(repo, 'contratos', 'operacao', 'regras-aprendidas.json'), 'utf8')).rules
    assert.equal(regras.length, 0)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
