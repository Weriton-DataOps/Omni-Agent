// Cerca da raiz antiga no store de melhorias (G1, EN1.9/EN1.10): o store passa de v1 para v2 para que
// o código anterior à 0.44.2, que exige schemaVersion === 1 e lança sem gravar, deixe de ler e escrever
// esse estado (laço de release do R-G1-04, regravação dos learned por prompt). Mesmo molde do v5→v6
// da automação de falhas (R-G1-01): backup do arquivo antigo, migração na primeira escrita, leitura pura.
// EN3.8 sobe para v3 pelo mesmo motivo contra a 0.44.2: ela lê v1 e v2, converteria job em learned e
// giraria o legado sem terminal; diante do v3 ela lança "mais nova que este plugin" sem gravar.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  caminhoDaAutomacaoMelhorias,
  lerAutomacaoMelhorias,
  sincronizarAutomacaoMelhorias
} from '../runtime/automacao-melhorias.mjs'

const H = (c) => c.repeat(64)
const STORE_ID = 'omni-local-operational-improvement-automation'

function jobAntigo() {
  return {
    id: 'improvement-job-00000000-0000-4000-8000-000000000001',
    candidateId: 'improvement-00000000-0000-4000-8000-000000000002',
    candidateFingerprint: H('a'),
    targetFingerprint: H('b'),
    state: 'awaiting-release',
    generation: 1,
    attempts: 0,
    delegationId: null,
    dispatchSessionFingerprint: null,
    executorFingerprint: null,
    reasonFingerprint: H('c'),
    retryAt: null,
    baselineRepositoryFingerprint: null,
    baselineCommitSha: null,
    baselineBranchFingerprint: null,
    baselineStatusFingerprint: null,
    baselineCapturedAt: null,
    artifactFingerprint: null,
    implementationReceiptFingerprint: null,
    releaseAttempts: 0,
    releaseRetryAt: null,
    createdAt: '2026-10-09T19:32:34.259Z',
    updatedAt: '2026-12-24T20:06:35.998Z'
  }
}

function storeV(versao, jobs = [jobAntigo()]) {
  return {
    schemaVersion: versao,
    store: { id: STORE_ID, createdAt: '2026-09-23T00:00:00.000Z', updatedAt: '2026-12-24T20:06:35.998Z' },
    jobs
  }
}

// O que o código até a 0.44.1 exige para ler (validarStore, primeira cláusula): schemaVersion === 1.
function leitorAteA0441(store) {
  if (store?.schemaVersion !== 1) throw new Error('Automacao de melhorias fora do contrato v1')
  return store
}

// O que a 0.44.2 (1e30601, lerComOrigem) faz: versão acima da dela (v2) lança sem gravar; lê v1 e v2.
function leitorDaA0442(store) {
  if (Number.isInteger(store?.schemaVersion) && store.schemaVersion > 2) {
    throw new Error(`Automacao de melhorias v${store.schemaVersion} é mais nova que este plugin.`)
  }
  if (![1, 2].includes(store?.schemaVersion)) throw new Error('Automacao de melhorias fora do contrato v2')
  return store
}

async function casaCom(conteudo) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-cerca-melhorias-'))
  const path = caminhoDaAutomacaoMelhorias(casa)
  await mkdir(join(casa, 'runs'), { recursive: true })
  const bruto = `${JSON.stringify(conteudo, null, 2)}\n`
  await writeFile(path, bruto, 'utf8')
  return { casa, path, bruto }
}

test('cerca: a primeira escrita migra v1 para v3 com backup, preserva os jobs e a raiz antiga deixa de ler', async () => {
  const { casa, path, bruto } = await casaCom(storeV(1))
  try {
    assert.doesNotThrow(() => leitorAteA0441(JSON.parse(bruto)), 'pré-condição: a raiz antiga lê o v1')
    await sincronizarAutomacaoMelhorias(casa, { at: '2026-12-24T21:00:00.000Z' })
    const depois = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(depois.schemaVersion, 3)
    assert.deepEqual(depois.jobs, storeV(1).jobs, 'a migração não mexe em job nenhum')
    assert.equal(await readFile(`${path}.v1.backup`, 'utf8'), bruto, 'backup com os bytes do v1')
    assert.throws(() => leitorAteA0441(depois), /fora do contrato v1/)
    assert.throws(() => leitorDaA0442(depois), /v3 é mais nova que este plugin/)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('cerca EN3.8: a primeira escrita migra v2 para v3 com backup do v2; a 0.44.2 deixa de ler sem gravar', async () => {
  const { casa, path, bruto } = await casaCom(storeV(2))
  try {
    assert.doesNotThrow(() => leitorDaA0442(JSON.parse(bruto)), 'pré-condição: a 0.44.2 lê o v2')
    await sincronizarAutomacaoMelhorias(casa, { at: '2026-12-24T21:00:00.000Z' })
    const depois = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(depois.schemaVersion, 3)
    assert.deepEqual(depois.jobs, storeV(2).jobs, 'a migração não mexe em job nenhum')
    assert.equal(await readFile(`${path}.v2.backup`, 'utf8'), bruto, 'backup com os bytes do v2')
    await assert.rejects(stat(`${path}.v1.backup`), { code: 'ENOENT' })
    assert.throws(() => leitorDaA0442(depois), /v3 é mais nova que este plugin/)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('cerca: ler um v1 ou um v2 promove só em memória e não grava (ler não grava, EN1.6)', async () => {
  for (const versao of [1, 2]) {
    const { casa, path, bruto } = await casaCom(storeV(versao))
    try {
      const lido = await lerAutomacaoMelhorias(casa)
      assert.equal(lido.schemaVersion, 3)
      assert.equal(await readFile(path, 'utf8'), bruto, `o arquivo continua v${versao} byte a byte`)
      await assert.rejects(stat(`${path}.v${versao}.backup`), { code: 'ENOENT' })
    } finally {
      await rm(casa, { recursive: true, force: true })
    }
  }
})

test('cerca: store de versão futura é recusado na leitura e na escrita, sem tocar o arquivo', async () => {
  const { casa, path, bruto } = await casaCom(storeV(4))
  try {
    await assert.rejects(lerAutomacaoMelhorias(casa), /mais nova que este plugin/)
    await assert.rejects(sincronizarAutomacaoMelhorias(casa, { at: '2026-12-24T21:00:00.000Z' }), /mais nova que este plugin/)
    assert.equal(await readFile(path, 'utf8'), bruto)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('cerca: backup existente não é sobrescrito e a segunda sincronização não regrava', async () => {
  const { casa, path } = await casaCom(storeV(1))
  try {
    await writeFile(`${path}.v1.backup`, 'backup anterior\n', 'utf8')
    await sincronizarAutomacaoMelhorias(casa, { at: '2026-12-24T21:00:00.000Z' })
    assert.equal(await readFile(`${path}.v1.backup`, 'utf8'), 'backup anterior\n')
    const migrado = await readFile(path, 'utf8')
    await sincronizarAutomacaoMelhorias(casa, { at: '2026-12-24T22:00:00.000Z' })
    assert.equal(await readFile(path, 'utf8'), migrado, 'v3 sem mudança não é regravado')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
