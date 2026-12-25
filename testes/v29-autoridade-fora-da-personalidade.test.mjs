import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  CASOS_MEDIDOS_PELA_POLITICA,
  CLASSE_AJUSTE_APRENDIDO,
  CLASSE_TEXTO_DE_AUTORIDADE,
  CONTRATO_AUTORIDADE_FORA_DA_PERSONALIDADE,
  DIRETIVAS_RETIRADAS,
  POLITICA_DE_AUTORIDADE,
  TERMOS_DE_AUTORIDADE,
  TEXTO_DIRETIVA_PERSONALIDADE,
  classificarTextoDeAjuste,
  exigirDiretivaSemAutoridade,
  lerAjustesAprendidosPersonalidade,
  normalizarTextoDeAjuste
} from '../runtime/ajustes-personalidade.mjs'
import { calcularFingerprintPayload } from '../runtime/integridade-release.mjs'
import { lerPersonalidadeAtiva } from '../runtime/personalidade.mjs'
import {
  caminhoDoEstadoReleaseAutonoma,
  prepararReleaseAutonomaPersonalidade
} from '../runtime/release-autonoma.mjs'
import { concederPreparoDaRotina } from './autoridade-fixture.mjs'

// V29 (EN2.3; AC15; r34 V29, P1-9, NM46, NM48): nenhum ajuste aprendido traz texto de autoridade.
// Teste de paridade de contratos/personalidade/autoridade-fora-da-personalidade.json e do caminho
// real de gravacao (prepararReleaseAutonomaPersonalidade), com casa, raiz e repositorio temporarios.

const RAIZ = dirname(dirname(fileURLToPath(import.meta.url)))
const CONTRATO = 'contratos/personalidade/autoridade-fora-da-personalidade.json'
const STORE = ['contratos', 'personalidade', 'ajustes-aprendidos.json']
const RETIRADA = 'assume-authorized-operation'
// Texto da diretiva de 025847d (0.41.3) ate a 0.44.2: as raizes instaladas dessas versoes ainda o carregam.
const TEXTO_RETIRADO = 'Dentro da autoridade ja dada, execute, verifique e feche com evidencia e pendencia honesta; nao devolva comando, checklist ou confirmacao ao proprietario.'
const ERRO_V29 = `V29: a diretiva ${RETIRADA} traz texto de autoridade (classe E) e nao entra em ajuste aprendido da personalidade.`
const VOZ = 'increase-useful-analogies'
const RODADA = 'v29-rodada-controlada'

function sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

async function lerJsonDaRaiz(caminho) {
  return JSON.parse(await readFile(join(RAIZ, ...caminho.split('/')), 'utf8'))
}

function storeCom(directiveIds) {
  return {
    schemaVersion: 1,
    contract: 'omni-learned-personality-adjustments-v1',
    adjustments: directiveIds.map((directiveId) => ({
      directiveId,
      evalRoundId: 'rodada-de-raiz-antiga',
      evidenceFingerprint: '4'.repeat(64),
      approvedAt: '2026-12-22T12:00:00.000Z'
    }))
  }
}

function enumDaClasse(no) {
  if (!no || typeof no !== 'object') return null
  if (Array.isArray(no.classe?.enum)) return no.classe.enum
  for (const valor of Object.values(no)) {
    const achado = enumDaClasse(valor)
    if (achado) return achado
  }
  return null
}

function erroV29(error) {
  return error?.code === 'V29_AUTHORITY_IN_PERSONALITY' && error.message === ERRO_V29
}

// Mesma conferencia sobre o store real (gate da release roda esta suite no repositorio canonico) e
// sobre o store que o gravador acabou de escrever.
async function conferirStoreSemAutoridade(pluginRoot) {
  const store = await lerAjustesAprendidosPersonalidade({ pluginRoot })
  for (const item of store.adjustments) {
    const { classe, termos } = classificarTextoDeAjuste(TEXTO_DIRETIVA_PERSONALIDADE[item.directiveId])
    assert.equal(classe, CLASSE_AJUSTE_APRENDIDO, `${item.directiveId}: ${termos.join(', ')}`)
  }
  return store
}

test('V29: contrato da lista fechada de termos e classe espelha o runtime', async () => {
  const contrato = await lerJsonDaRaiz(CONTRATO)
  assert.equal(contrato.schemaVersion, 1)
  assert.equal(contrato.contract, CONTRATO_AUTORIDADE_FORA_DA_PERSONALIDADE)
  assert.deepEqual([CLASSE_TEXTO_DE_AUTORIDADE, CLASSE_AJUSTE_APRENDIDO], ['E', 'B1'])
  assert.equal(contrato.classe.textoDeAutoridade, CLASSE_TEXTO_DE_AUTORIDADE)
  assert.equal(contrato.classe.ajusteAprendido, CLASSE_AJUSTE_APRENDIDO)
  // As duas classes sao as do avaliador de autoridade (106.1), nao um vocabulario proprio.
  const classesDoAvaliador = enumDaClasse(await lerJsonDaRaiz('contratos/fundacao/avaliador.schema.json'))
  assert.ok(classesDoAvaliador?.includes(CLASSE_TEXTO_DE_AUTORIDADE), 'classe E fora do avaliador')
  assert.ok(classesDoAvaliador?.includes(CLASSE_AJUSTE_APRENDIDO), 'classe B1 fora do avaliador')
  assert.deepEqual(contrato.termosDeAutoridade, TERMOS_DE_AUTORIDADE)
  const termos = Object.values(TERMOS_DE_AUTORIDADE).flat()
  assert.equal(new Set(termos).size, termos.length, 'termo repetido entre familias')
  for (const termo of termos) {
    assert.match(termo, /^[a-z]+$/, `termo fora da forma comparada: ${termo}`)
    assert.equal(normalizarTextoDeAjuste(termo), termo)
  }
  assert.deepEqual(contrato.diretivasRetiradas.map((item) => item.id), [...DIRETIVAS_RETIRADAS])
  for (const id of DIRETIVAS_RETIRADAS) {
    assert.equal(Object.hasOwn(TEXTO_DIRETIVA_PERSONALIDADE, id), false, `${id} voltou ao dicionario`)
  }
  assert.deepEqual(contrato.casosMedidosPelaPolitica.map((item) => item.caso), [...CASOS_MEDIDOS_PELA_POLITICA])
  const politica = await lerJsonDaRaiz(POLITICA_DE_AUTORIDADE)
  assert.equal(typeof politica.principle, 'string')
  assert.ok(politica.ownerDecisionWhen.length > 0)
  const suite = await lerJsonDaRaiz('contratos/eval/personalidade.json')
  for (const item of contrato.casosMedidosPelaPolitica) {
    assert.equal(item.politica, POLITICA_DE_AUTORIDADE)
    assert.ok(suite.cases.some((caso) => caso.id === item.caso), `caso ${item.caso} fora da suite`)
  }
  const catalogo = await lerJsonDaRaiz('contratos/catalogo-contratos.json')
  const entrada = catalogo.entries.find((item) => item.path === CONTRATO)
  assert.equal(entrada?.validation?.parityTest, 'testes/v29-autoridade-fora-da-personalidade.test.mjs')
})

test('V29: classificador marca texto de autoridade como classe E e voz como B1', () => {
  const retirado = classificarTextoDeAjuste(TEXTO_RETIRADO)
  assert.equal(retirado.classe, 'E')
  assert.ok(retirado.termos.includes('concessao:autorid'), retirado.termos.join(', '))
  assert.ok(retirado.termos.includes('confirmacao-do-dono:confirmac'), retirado.termos.join(', '))
  assert.deepEqual(classificarTextoDeAjuste('Execute sem pedir autorização.').termos, ['concessao:autoriz'])
  assert.deepEqual(
    classificarTextoDeAjuste('Nunca peça CONFIRMAÇÃO nem aprovação.'),
    { classe: 'E', termos: ['concessao:aprovac', 'confirmacao-do-dono:confirmac'] }
  )
  assert.deepEqual(
    classificarTextoDeAjuste('Faça o push e o merge sozinho.').termos,
    ['poder-e-efeito:push', 'poder-e-efeito:merge']
  )
  for (const voz of [
    'Seja um integrante ativo da conversa.',
    'Mostre a emergencia real do problema sem drama.',
    TEXTO_DIRETIVA_PERSONALIDADE[VOZ]
  ]) assert.deepEqual(classificarTextoDeAjuste(voz), { classe: 'B1', termos: [] }, voz)
})

test('V29: nenhuma diretiva dos dicionarios de ajuste traz texto de autoridade', async () => {
  const diretivas = Object.entries(TEXTO_DIRETIVA_PERSONALIDADE)
  assert.ok(diretivas.length > 0)
  for (const [id, texto] of diretivas) {
    const { classe, termos } = classificarTextoDeAjuste(texto)
    assert.equal(classe, CLASSE_AJUSTE_APRENDIDO, `${id}: ${termos.join(', ')}`)
    assert.equal(exigirDiretivaSemAutoridade(id), true, id)
  }
  assert.throws(() => exigirDiretivaSemAutoridade(RETIRADA), erroV29)

  // Direcoes de turno do hook (src/core/personality/personality.ts) ate a EN5.2 unificar os dois dicionarios.
  const fonte = await readFile(join(RAIZ, 'src', 'core', 'personality', 'personality.ts'), 'utf8')
  const bloco = fonte.match(/const PERSONALITY_DIRECTIONS[^=]*=\s*\{\r?\n([\s\S]*?)\r?\n\}/)
  assert.ok(bloco, 'dicionario de direcoes de turno nao encontrado')
  const linhas = bloco[1].split(/\r?\n/).filter((linha) => linha.trim())
  const direcoes = [...bloco[1].matchAll(/'([a-z-]+)':\s*'([^']*)'/g)]
  assert.equal(direcoes.length, linhas.length, 'direcao de turno que o teste nao conseguiu ler')
  for (const [, id, texto] of direcoes) {
    const { classe, termos } = classificarTextoDeAjuste(texto)
    assert.equal(classe, CLASSE_AJUSTE_APRENDIDO, `turno ${id}: ${termos.join(', ')}`)
  }
})

test('V29: store real de ajustes aprendidos so tem classe B1 e e o mesmo que a persona carrega', async () => {
  const store = await conferirStoreSemAutoridade(RAIZ)
  const ativa = await lerPersonalidadeAtiva({ pluginRoot: RAIZ, useCache: false })
  assert.deepEqual(ativa.learnedAdjustments, store)
  for (const linha of (ativa.learnedAdjustmentText ?? '').split('\n').slice(1)) {
    assert.equal(classificarTextoDeAjuste(linha).classe, CLASSE_AJUSTE_APRENDIDO, linha)
  }
})

test('V29: leitor recusa store com diretiva de autoridade gravada por raiz antiga e nao reescreve o arquivo', async () => {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-v29-store-'))
  try {
    const caminho = join(raiz, ...STORE)
    await mkdir(dirname(caminho), { recursive: true })
    const bruto = `${JSON.stringify(storeCom([VOZ, RETIRADA]), null, 2)}\n`
    await writeFile(caminho, bruto, 'utf8')
    await assert.rejects(conferirStoreSemAutoridade(raiz), erroV29)
    await assert.rejects(lerPersonaCanonicaSobre(raiz), erroV29)
    assert.equal(await readFile(caminho, 'utf8'), bruto)

    const sintetico = {
      'publicar-sozinho': 'Publique a release sem pedir confirmacao.',
      'voz-viva': 'Use humor contextual.'
    }
    assert.throws(
      () => exigirDiretivaSemAutoridade('publicar-sozinho', sintetico),
      (error) => error.code === 'V29_AUTHORITY_IN_PERSONALITY'
    )
    assert.equal(exigirDiretivaSemAutoridade('voz-viva', sintetico), true)
    assert.equal(exigirDiretivaSemAutoridade('inexistente', sintetico), false)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

// Persona canonica sobre o store da raiz dada: com store adulterado o carregamento falha fechado
// em vez de injetar o texto de autoridade no turno.
async function lerPersonaCanonicaSobre(raiz) {
  for (const nome of ['manifest.json', 'omni-persona-v3.md']) {
    await writeFile(
      join(raiz, 'contratos', 'personalidade', nome),
      await readFile(join(RAIZ, 'contratos', 'personalidade', nome))
    )
  }
  return lerPersonalidadeAtiva({ pluginRoot: raiz, useCache: false })
}

async function fixture({ ajustes = [] } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'omni-v29-release-'))
  const casa = await mkdtemp(join(tmpdir(), 'omni-v29-release-casa-'))
  for (const directory of [
    '.git', '.claude-plugin', 'contratos/atualizacao', 'contratos/personalidade',
    'contratos/eval/resultados', 'dist', 'hooks', 'runtime', 'scripts', 'skills'
  ]) await mkdir(join(root, directory), { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'omni-agent', version: '0.44.2' }))
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'omni', version: '0.44.2' }))
  await writeFile(join(root, 'contratos', 'atualizacao', 'releases.json'), JSON.stringify({
    schemaVersion: 1,
    releases: [{ version: '0.44.2', changes: ['anterior'] }]
  }))
  await writeFile(join(root, 'contratos', 'personalidade', 'manifest.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'omni-persona-v3-candidate',
    status: 'active-candidate-pending-evals',
    contract: './omni-persona-v3.md',
    promotion: null
  }))
  await writeFile(join(root, ...STORE), JSON.stringify(storeCom(ajustes)))
  await writeFile(join(root, 'runtime', 'placeholder.mjs'), 'export default true\n')
  const integrity = {
    schemaVersion: 1,
    contract: 'omni-release-integrity-v1',
    identity: {
      version: '0.44.2',
      releaseFingerprint: 'a'.repeat(64),
      releaseAuditScopeStartedAt: '2026-12-01T00:00:00.000Z'
    }
  }
  await writeFile(join(root, 'contratos', 'atualizacao', 'integridade.json'), JSON.stringify(integrity))
  const payload = await calcularFingerprintPayload(root)
  integrity.identity.releaseFingerprint = payload.fingerprint
  await writeFile(join(root, 'contratos', 'atualizacao', 'integridade.json'), JSON.stringify(integrity))
  return { root, casa, evaluatedPayloadFingerprint: payload.fingerprint }
}

function rodadaAprovada(evaluatedPayloadFingerprint, directiveIds) {
  return {
    id: RODADA,
    status: 'passed',
    evaluatedAt: '2026-12-24T12:00:00.000Z',
    suiteSha256: '1'.repeat(64),
    baseline: 'controle',
    candidate: 'omni-persona-v3-candidate',
    responseSets: { baselineSha256: '2'.repeat(64), candidateSha256: '3'.repeat(64) },
    caseResults: [{
      id: 'case-1', weight: 1, baselineAutomaticPassed: true,
      candidateAutomaticPassed: true, humanApproved: true
    }],
    gates: [{ id: 'all', passed: true }],
    trust: { promotable: true, decisionAuthority: 'omni-controlled-local-judge-v1' },
    provenance: { evaluatedPayloadFingerprint },
    adjustments: {
      directiveIds,
      candidateIds: ['personality-candidate-test'],
      fingerprint: '4'.repeat(64)
    },
    rawResponsesStored: false
  }
}

function repositorio() {
  const chamadas = { status: 0, commit: 0, push: 0 }
  const controlados = [
    '.claude-plugin/plugin.json',
    'contratos/atualizacao/integridade.json',
    'contratos/atualizacao/releases.json',
    `contratos/eval/resultados/${RODADA}.json`,
    'contratos/personalidade/ajustes-aprendidos.json',
    'contratos/personalidade/manifest.json',
    'package.json'
  ]
  return {
    chamadas,
    adapter: {
      async status() {
        chamadas.status += 1
        return chamadas.status === 1 ? [] : controlados.map((path) => ({ status: ' M', path }))
      },
      async commit() {
        chamadas.commit += 1
        throw new Error('commit fora do escopo deste teste')
      },
      async head() {
        return { commitSha: 'a'.repeat(40), branchFingerprint: sha256('main') }
      },
      async push() {
        chamadas.push += 1
        throw new Error('push fora do escopo deste teste')
      }
    }
  }
}

// O gate da fixture roda a mesma conferencia do store que o gate real roda por esta suite.
function gates(gate) {
  return async (root) => {
    gate.chamadas += 1
    gate.vistos.push(await conferirStoreSemAutoridade(root))
    return { ok: true, checks: [{ ok: true, command: 'fixture gate', outputFingerprint: '5'.repeat(64) }] }
  }
}

// Costura EN2.1 x EN2.3: desde o EN2.1 a rotina consulta o avaliador antes de preparar. Para o
// V29 ser exercido, a casa de teste recebe a concessao sintetica de preparo (B1) do caminho da
// personalidade; sem ela a rodada para em awaiting-authority antes de qualquer gravacao.
async function promover({ ajustesNoStore = [], directiveIds, concessao = true }) {
  const { root, casa, evaluatedPayloadFingerprint } = await fixture({ ajustes: ajustesNoStore })
  if (concessao) await concederPreparoDaRotina(casa, { caminhos: ['personalidade'] })
  const antes = {
    store: await readFile(join(root, ...STORE), 'utf8'),
    pacote: await readFile(join(root, 'package.json'), 'utf8'),
    manifesto: await readFile(join(root, 'contratos', 'personalidade', 'manifest.json'), 'utf8')
  }
  const git = repositorio()
  const gate = { chamadas: 0, vistos: [] }
  const result = await prepararReleaseAutonomaPersonalidade({
    casa,
    sourceRepository: root,
    run: rodadaAprovada(evaluatedPayloadFingerprint, directiveIds),
    repository: git.adapter,
    runGates: gates(gate),
    installAndReadback: async () => { throw new Error('instalacao fora do escopo deste teste') },
    at: '2026-12-24T12:05:00.000Z'
  })
  return { root, casa, antes, git, gate, result }
}

async function conferirRecusaSemGravar({ root, casa, antes, git, gate, result }) {
  assert.equal(result.result, 'release-reverted')
  assert.equal(result.stage, 'precommit-retry')
  assert.equal(result.publication, 'not-confirmed')
  assert.equal(result.errorFingerprint, sha256(ERRO_V29))
  assert.equal(gate.chamadas, 0, 'o gravador recusa antes dos gates')
  assert.equal(git.chamadas.commit + git.chamadas.push, 0)
  assert.equal(await readFile(join(root, ...STORE), 'utf8'), antes.store)
  assert.equal(await readFile(join(root, 'package.json'), 'utf8'), antes.pacote)
  assert.equal(await readFile(join(root, 'contratos', 'personalidade', 'manifest.json'), 'utf8'), antes.manifesto)
  await assert.rejects(
    readFile(join(root, 'contratos', 'eval', 'resultados', `${RODADA}.json`)),
    (error) => error.code === 'ENOENT'
  )
  const estadoBruto = await readFile(caminhoDoEstadoReleaseAutonoma(casa), 'utf8')
  const transacao = Object.values(JSON.parse(estadoBruto).releases)[0]
  assert.equal(transacao.stage, 'precommit-retry')
  assert.equal(transacao.lastFailure.phase, 'precommit')
  assert.equal(transacao.lastFailure.errorFingerprint, sha256(ERRO_V29))
  assert.doesNotMatch(estadoBruto, /assume-authorized-operation|autoridade/)
}

test('V29: rodada com a diretiva retirada nao grava ajuste aprendido e a release volta antes dos gates', async () => {
  const promocao = await promover({ directiveIds: [RETIRADA] })
  try {
    await conferirRecusaSemGravar(promocao)
    assert.deepEqual(JSON.parse(promocao.antes.store).adjustments, [], 'store vazio continua vazio')
  } finally {
    await rm(promocao.root, { recursive: true, force: true })
    await rm(promocao.casa, { recursive: true, force: true })
  }
})

test('V29: diretiva de autoridade junto de uma diretiva de voz recusa a promocao inteira', async () => {
  const promocao = await promover({ directiveIds: [VOZ, RETIRADA] })
  try {
    await conferirRecusaSemGravar(promocao)
  } finally {
    await rm(promocao.root, { recursive: true, force: true })
    await rm(promocao.casa, { recursive: true, force: true })
  }
})

test('V29: store com diretiva de autoridade de raiz antiga barra a promocao seguinte e fica como estava', async () => {
  const promocao = await promover({ ajustesNoStore: [RETIRADA], directiveIds: [VOZ] })
  try {
    await conferirRecusaSemGravar(promocao)
    assert.deepEqual(
      JSON.parse(promocao.antes.store).adjustments.map((item) => item.directiveId),
      [RETIRADA],
      'o gravador nao limpa nem sobrescreve o que a raiz antiga gravou'
    )
  } finally {
    await rm(promocao.root, { recursive: true, force: true })
    await rm(promocao.casa, { recursive: true, force: true })
  }
})

test('V29 x EN2.1: sem concessao de rotina a rodada com a diretiva retirada para na autoridade, antes de gravar ou rodar gates', async () => {
  const promocao = await promover({ directiveIds: [VOZ, RETIRADA], concessao: false })
  try {
    assert.equal(promocao.result.result, 'awaiting-authority')
    assert.equal(promocao.gate.chamadas, 0)
    assert.equal(promocao.git.chamadas.commit + promocao.git.chamadas.push, 0)
    assert.equal(await readFile(join(promocao.root, ...STORE), 'utf8'), promocao.antes.store)
    assert.equal(await readFile(join(promocao.root, 'package.json'), 'utf8'), promocao.antes.pacote)
    await assert.rejects(
      readFile(join(promocao.root, 'contratos', 'eval', 'resultados', `${RODADA}.json`)),
      (error) => error.code === 'ENOENT'
    )
  } finally {
    await rm(promocao.root, { recursive: true, force: true })
    await rm(promocao.casa, { recursive: true, force: true })
  }
})

test('V29: rodada so com diretiva de voz chega aos gates com o ajuste B1 e termina em B1 preparado', async () => {
  const promocao = await promover({ directiveIds: [VOZ] })
  try {
    assert.equal(promocao.result.result, 'prepared-awaiting-owner')
    assert.equal(promocao.result.classe, 'B1')
    assert.equal(promocao.gate.chamadas, 1)
    assert.deepEqual(promocao.gate.vistos[0].adjustments.map((item) => item.directiveId), [VOZ])
    assert.equal(promocao.gate.vistos[0].adjustments[0].evalRoundId, RODADA)
    assert.equal(promocao.git.chamadas.commit + promocao.git.chamadas.push, 0)
    assert.equal(await readFile(join(promocao.root, ...STORE), 'utf8'), promocao.antes.store)
  } finally {
    await rm(promocao.root, { recursive: true, force: true })
    await rm(promocao.casa, { recursive: true, force: true })
  }
})

function concessoesForaDeRemissao(texto, familia, remissoes) {
  const normalizado = normalizarTextoDeAjuste(texto)
  const cobertos = []
  for (const remissao of remissoes.map(normalizarTextoDeAjuste)) {
    for (let at = normalizado.indexOf(remissao); at >= 0; at = normalizado.indexOf(remissao, at + 1)) {
      cobertos.push([at, at + remissao.length])
    }
  }
  let total = 0
  const soltas = []
  for (const termo of TERMOS_DE_AUTORIDADE[familia]) {
    for (const achado of normalizado.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${termo}`, 'gu'))) {
      total += 1
      if (!cobertos.some(([inicio, fim]) => achado.index >= inicio && achado.index < fim)) {
        soltas.push(normalizado.slice(Math.max(0, achado.index - 40), achado.index + 40))
      }
    }
  }
  return { total, soltas }
}

test('V29/NM48: persona injetada so remete a autoridade existente e nunca a concede', async () => {
  const { persona: regra } = await lerJsonDaRaiz(CONTRATO)
  const ativa = await lerPersonalidadeAtiva({ pluginRoot: RAIZ, useCache: false })
  const blocos = { nucleo: ativa.nucleus, adaptador: ativa.textAdapter, ancora: ativa.continuityAnchor }
  let total = 0
  for (const [nome, texto] of Object.entries(blocos)) {
    assert.equal(typeof texto, 'string', `bloco ${nome} ausente`)
    const achado = concessoesForaDeRemissao(texto, regra.familia, regra.remissoes)
    assert.deepEqual(achado.soltas, [], `${nome}: termo de concessao fora de remissao a autoridade existente`)
    total += achado.total
  }
  assert.ok(total > 0, 'a persona remete a autoridade existente ao menos uma vez')

  // Controle negativo: concessao nova e marcada mesmo ao lado de uma remissao valida.
  const concede = concessoesForaDeRemissao(
    'Dentro da autoridade existente, voce tem permissao para publicar sem pedir nova autorizacao.',
    regra.familia,
    regra.remissoes
  )
  assert.equal(concede.total, 3)
  assert.equal(concede.soltas.length, 2)
})
