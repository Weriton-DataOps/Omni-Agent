// EN5.4 r4 · contencao das travas de arquivo no Windows. No runner do CI, um lock recem-liberado ainda
// segurado por outro handle (antivirus, exclusao pendente) devolve EPERM ou EACCES ao abrir com 'wx'.
// Isso e contencao, igual ao EEXIST: quem grava espera a vez, nao derruba a escrita. O adaptador TS
// (node-local-file-lock) ja tratava assim; a trava de failures.lock so reconhecia EEXIST.
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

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
