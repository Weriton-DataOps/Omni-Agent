// EN5.14 · AC22 · saneamento do passivo, fase que grava destinos (r35 linhas 512-517; 192; 3647-3649; V35, V8).
// Tudo em CÓPIA sintética montada aqui (casa temporária com mkdtemp); nada lê nem grava a casa real. Os dados
// são fictícios. Critérios: aplicar, ler de volta, voltar e ler de novo igual ao antes (hashes); reexecutar não
// duplica; nenhum registro apagado e arquivar não apaga; vetado não volta (V8); divergência no readback volta
// pela porta e o destino fica pendente; cobertura por destino e motivo; proposta recontada no dia; casa real
// desligada por padrão.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm as removeFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import {
  caminhoDoRegistroEntidades,
  chaveDaCandidata,
  chaveDaProposta,
  enfileirarItemDaFila,
  idDaEntidade,
  lerRegistroEntidades,
  registrarEntidadeDaCandidata,
  rejeitarEntidade
} from '../runtime/registro-entidades.mjs'

// Import tolerante: na base o módulo não existe e o teste fica vermelho pela asserção, não pelo import.
const san = await import('../runtime/saneamento-destinos.mjs').catch(() => ({}))

const rm = (path, options) => removeFixture(path, { ...options, maxRetries: 8, retryDelay: 25 })
const sha = (texto) => createHash('sha256').update(texto).digest('hex')
const AT = '2031-03-01T00:00:00.000Z'
const AT2 = '2031-03-02T00:00:00.000Z'
// Sem APPDATA nem LOCALAPPDATA: a casa temporária nunca é confundida com a real.
const ENV = Object.freeze({})

function exigirModulo() {
  assert.equal(typeof san.aplicarDestinosDoSaneamento, 'function', 'runtime/saneamento-destinos.mjs exporta aplicarDestinosDoSaneamento')
  assert.equal(typeof san.voltarDestinosDoSaneamento, 'function', 'runtime/saneamento-destinos.mjs exporta voltarDestinosDoSaneamento')
  assert.equal(typeof san.planejarDestinosDoSaneamento, 'function', 'runtime/saneamento-destinos.mjs exporta planejarDestinosDoSaneamento')
}

const FONTES = Object.freeze([
  'runs/operational-cycle.json',
  'runs/operational-improvement-automation.json',
  'learning/self-improvement.json',
  'learning/evolution-receipts.json',
  'learning/failures.json',
  'learning/failure-automation.json'
])

function candidata(id, statement, campos = {}) {
  return {
    id, category: 'owner-correction', destination: 'operational-rule', statement, status: 'ready',
    artifactRef: null, installedReadback: null, loadedReadback: null, supersededBy: null,
    createdAt: '2031-02-01T00:00:00.000Z', updatedAt: '2031-02-01T00:00:00.000Z', ...campos
  }
}

const ENTRADA = (entryId) => ({ kind: 'portable-entry', path: 'contratos/procedimentos.json', collection: 'procedures', entryId })

function passivo() {
  const C = {
    aberta: candidata('improvement-00000000-0000-4000-8000-0000000000a1', 'Candidata aberta ficticia.'),
    comJob: candidata('improvement-00000000-0000-4000-8000-0000000000a2', 'Candidata com job vivo ficticia.'),
    substituida: candidata('improvement-00000000-0000-4000-8000-0000000000a3', 'Candidata substituida ficticia.', { status: 'superseded' }),
    instalada: candidata('improvement-00000000-0000-4000-8000-0000000000a4', 'Candidata instalada presente ficticia.', {
      status: 'installed-verified', artifactRef: ENTRADA('entrada-presente'), installedReadback: { version: '0.40.0' }
    }),
    carregadaAusente: candidata('improvement-00000000-0000-4000-8000-0000000000a5', 'Candidata carregada ausente ficticia.', {
      status: 'loaded-verified', artifactRef: ENTRADA('entrada-ausente'), loadedReadback: { version: '0.41.0' }
    }),
    vetadaLedger: candidata('improvement-00000000-0000-4000-8000-0000000000a6', 'Candidata vetada no ledger ficticia.'),
    rejeitadaDono: candidata('improvement-00000000-0000-4000-8000-0000000000a7', 'Candidata rejeitada pelo dono ficticia.'),
    semRegra: candidata('improvement-00000000-0000-4000-8000-0000000000a8', 'Candidata em estado sem regra ficticia.', { status: 'estado-sem-regra' })
  }
  const P = {
    rascunho: { id: 'proposal-00000000-0000-4000-8000-0000000000b1', status: 'draft', destination: 'capability', source: { kind: 'shortcut', id: 'atalho-1' }, draft: { n: 1 }, approval: null },
    rejeitadaDono: { id: 'proposal-00000000-0000-4000-8000-0000000000b2', status: 'rejected', destination: 'capability', source: { kind: 'shortcut', id: 'atalho-2' }, draft: { n: 2 }, approval: { decision: 'rejected', portable: false, roleFit: false, decidedAt: AT } },
    rejeitadaAvaliacao: { id: 'proposal-00000000-0000-4000-8000-0000000000b3', status: 'rejected', destination: 'capability', source: { kind: 'shortcut', id: 'atalho-3' }, draft: { n: 3 }, approval: null }
  }
  const jobs = [
    { id: 'improvement-job-00000000-0000-4000-8000-0000000000c1', candidateId: C.comJob.id, state: 'queued' },
    { id: 'improvement-job-00000000-0000-4000-8000-0000000000c2', candidateId: C.vetadaLedger.id, state: 'running' },
    { id: 'improvement-job-00000000-0000-4000-8000-0000000000c3', candidateId: 'improvement-sem-candidata-ficticia', state: 'queued' }
  ]
  const recibos = [
    { id: 'receipt-00000000-0000-4000-8000-0000000000d1', subjectId: C.vetadaLedger.id, status: 'vetoed', kind: 'improvement', at: AT }
  ]
  const falhasAuto = [
    { id: 'failure-job-00000000-0000-4000-8000-0000000000e1', patternId: 'failure-pattern-00000000-0000-4000-8000-0000000000f8', state: 'completed', reasonClass: 'resolvida', evidenceFingerprint: 'e'.repeat(64), queuedAt: AT },
    { id: 'failure-job-00000000-0000-4000-8000-0000000000e2', patternId: 'failure-pattern-00000000-0000-4000-8000-0000000000f9', state: 'completed', reasonClass: 'resolvida', queuedAt: AT },
    { id: 'failure-job-00000000-0000-4000-8000-0000000000e3', patternId: 'failure-pattern-00000000-0000-4000-8000-0000000000fa', state: 'needs-owner', queuedAt: AT }
  ]
  const padroes = [
    { id: 'failure-pattern-00000000-0000-4000-8000-0000000000f1', status: 'observing', createdAt: AT, updatedAt: AT },
    { id: 'failure-pattern-00000000-0000-4000-8000-0000000000f2', status: 'evaluated', createdAt: AT, updatedAt: AT }
  ]
  const delegacoes = [
    // As "170": job autodeclarado concluído sem verificação independente (motivo gravado só como hash).
    { id: 'delegation-00000000-0000-4000-8000-000000000101', state: 'failed', target: 'claude', reasonFingerprint: sha('Job comprovado, mas a delegacao nao possui verificacao independente compativel.'), createdAt: AT },
    { id: 'delegation-00000000-0000-4000-8000-000000000102', state: 'prepared', target: 'claude', createdAt: AT },
    { id: 'delegation-00000000-0000-4000-8000-000000000103', state: 'running', target: 'claude', transitionHistory: [{ from: 'prepared', to: 'running', kind: 'session-only' }], createdAt: AT }
  ]
  return { C, P, jobs, recibos, falhasAuto, padroes, delegacoes }
}

async function gravarJson(casa, rel, valor) {
  const arquivo = join(casa, ...rel.split('/'))
  await mkdir(dirname(arquivo), { recursive: true })
  await writeFile(arquivo, `${JSON.stringify(valor, null, 2)}\n`, 'utf8')
}

async function montarCopia(raizTemp, p = passivo(), { casa = join(raizTemp, 'casa') } = {}) {
  const raiz = join(raizTemp, 'raiz')
  await gravarJson(raiz, 'contratos/procedimentos.json', { schemaVersion: 1, procedures: [{ id: 'entrada-presente' }] })
  await gravarJson(casa, FONTES[0], { schemaVersion: 7, improvementCandidates: Object.values(p.C), delegations: p.delegacoes })
  await gravarJson(casa, FONTES[1], { schemaVersion: 3, jobs: p.jobs })
  await gravarJson(casa, FONTES[2], { schemaVersion: 2, proposals: Object.values(p.P) })
  await gravarJson(casa, FONTES[3], { schemaVersion: 2, receipts: p.recibos })
  await gravarJson(casa, FONTES[4], { schemaVersion: 2, patterns: p.padroes })
  await gravarJson(casa, FONTES[5], { schemaVersion: 2, jobs: p.falhasAuto })
  // Registro já existente: decisão do dono (rejeição, V27) e uma pendência na fila (V28), pelo código de hoje.
  const entidade = await registrarEntidadeDaCandidata(casa, p.C.rejeitadaDono, { at: AT })
  await rejeitarEntidade(casa, entidade.id, { motivo: 'o dono recusou a melhoria ficticia', at: AT })
  await enfileirarItemDaFila(casa, { kind: 'permission-denied', signature: 'assinatura-ficticia', reason: 'recusa de permissao ficticia', toolName: 'Bash' }, { at: AT })
  return { casa, raiz, p }
}

const refC = (c) => idDaEntidade(chaveDaCandidata(c))
const refP = (proposta) => idDaEntidade(chaveDaProposta(proposta))

async function hashes(casa) {
  const saida = {}
  for (const rel of [...FONTES, 'learning/improvement-entities.json']) {
    const arquivo = join(casa, ...rel.split('/'))
    saida[rel] = existsSync(arquivo) ? sha(await readFile(arquivo)) : null
  }
  return saida
}

const destinoGravado = (registro, ref) => registro.sanitation?.destinations.find((item) => item.ref === ref) ?? null

async function comCopia(trabalho) {
  const raizTemp = await mkdtemp(join(tmpdir(), 'omni-en514-'))
  try {
    return await trabalho(raizTemp)
  } finally {
    await rm(raizTemp, { recursive: true, force: true })
  }
}

test('EN5.14 em cópia: aplicar grava destino e motivo, lê de volta igual, voltar e ler de novo dá o hash do antes', async () => {
  exigirModulo()
  await comCopia(async (raizTemp) => {
    const { casa, raiz, p } = await montarCopia(raizTemp)
    const antes = await hashes(casa)
    const registroAntes = await lerRegistroEntidades(casa)

    const aplicado = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT, env: ENV })
    assert.equal(aplicado.result, 'aplicado')
    assert.equal(aplicado.hashes.antes, antes['learning/improvement-entities.json'], 'a foto da volta é o registro de antes')
    const depois = await hashes(casa)
    assert.notEqual(depois['learning/improvement-entities.json'], antes['learning/improvement-entities.json'], 'o registro mudou')
    assert.equal(aplicado.hashes.depois, depois['learning/improvement-entities.json'])

    // Ler de volta: cada entidade inventariada com o destino e o motivo da proposta.
    const lido = await lerRegistroEntidades(casa)
    const esperado = {
      [refC(p.C.aberta)]: 'fila-canonica',
      [refC(p.C.comJob)]: 'fila-canonica',
      [refC(p.C.substituida)]: 'arquivada',
      [refC(p.C.instalada)]: 'arquivada',
      [refC(p.C.carregadaAusente)]: 'fila-canonica',
      [refC(p.C.vetadaLedger)]: 'vetada',
      [refC(p.C.rejeitadaDono)]: 'vetada',
      [refP(p.P.rascunho)]: 'fila-canonica',
      [refP(p.P.rejeitadaDono)]: 'vetada',
      [refP(p.P.rejeitadaAvaliacao)]: 'arquivada',
      [`failure-job:${p.falhasAuto[0].id}`]: 'arquivada',
      [`failure-job:${p.falhasAuto[1].id}`]: 'arquivada',
      [`failure-job:${p.falhasAuto[2].id}`]: 'fila-canonica',
      [`pattern:${p.padroes[0].id}`]: 'fila-canonica',
      [`pattern:${p.padroes[1].id}`]: 'arquivada',
      [`delegation:${p.delegacoes[0].id}`]: 'arquivada',
      [`delegation:${p.delegacoes[1].id}`]: 'fila-canonica',
      [`delegation:${p.delegacoes[2].id}`]: 'fila-canonica'
    }
    for (const [ref, destino] of Object.entries(esperado)) {
      const gravado = destinoGravado(lido, ref)
      assert.equal(gravado?.destination, destino, `destino de ${ref}`)
      assert.ok(gravado.reason.length > 0, `motivo de ${ref}`)
    }
    assert.equal(lido.sanitation.destinations.length, Object.keys(esperado).length, 'lacuna não ganha destino por palpite')
    assert.equal(destinoGravado(lido, refC(p.C.semRegra)), null, 'estado sem regra fica pendente')
    // Anotação "não verificado" (as 170 e o readback congelado), só onde a leitura não sustenta o estado.
    assert.equal(destinoGravado(lido, `delegation:${p.delegacoes[0].id}`)?.unverified, true)
    assert.equal(destinoGravado(lido, refC(p.C.instalada))?.unverified, true)
    assert.equal(destinoGravado(lido, `failure-job:${p.falhasAuto[1].id}`)?.unverified, true)
    assert.equal(destinoGravado(lido, `failure-job:${p.falhasAuto[0].id}`)?.unverified, false)
    assert.equal(destinoGravado(lido, refC(p.C.aberta))?.unverified, false)

    // Voltar e ler de novo: o registro volta byte a byte ao antes; as fontes nunca mudaram.
    const voltou = await san.voltarDestinosDoSaneamento(casa, aplicado.volta)
    assert.equal(voltou.result, 'voltou')
    assert.deepEqual(await hashes(casa), antes, 'hashes depois da volta iguais aos de antes')
    assert.deepEqual(await lerRegistroEntidades(casa), registroAntes, 'ler de novo igual ao antes')
  })
})

test('EN5.14 cobertura = entidades com destino ÷ inventariadas, com resultado por destino e motivo', async () => {
  exigirModulo()
  await comCopia(async (raizTemp) => {
    const { casa, raiz } = await montarCopia(raizTemp)
    const aplicado = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT, env: ENV })
    const { cobertura } = aplicado
    assert.equal(cobertura.inventariadas, 20)
    assert.equal(cobertura.comDestino, 18)
    assert.equal(cobertura.fracao, 18 / 20)
    assert.deepEqual(cobertura.porDestino, { 'fila-canonica': 8, arquivada: 7, vetada: 3, pendente: 2 })
    assert.equal(cobertura.naoVerificadas, 5)
    assert.equal(cobertura.porMotivo['vetada · rejeitada pelo dono (V8)'], 1)
    assert.equal(cobertura.porMotivo['vetada · decisão do dono no registro de entidades (rejeitada)'], 1)
    assert.equal(cobertura.porMotivo['vetada · veto do dono no ledger de recibos'], 1)
    assert.equal(cobertura.porMotivo['arquivada · rejeitada pela avaliação, sem decisão do dono'], 1)
    assert.equal(Object.values(cobertura.porMotivo).reduce((a, b) => a + b, 0), 20)
  })
})

test('EN5.14 reexecutar não duplica: mesma proposta não regrava, não fotografa de novo nem repete destino', async () => {
  exigirModulo()
  await comCopia(async (raizTemp) => {
    const { casa, raiz } = await montarCopia(raizTemp)
    const primeira = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT, env: ENV })
    assert.equal(primeira.result, 'aplicado')
    const depois = await hashes(casa)
    const arquivos = (await readdir(join(casa, 'learning'))).sort()
    const segunda = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT2, env: ENV })
    assert.equal(segunda.result, 'sem-mudanca')
    assert.deepEqual(await hashes(casa), depois, 'nada regravado')
    assert.deepEqual((await readdir(join(casa, 'learning'))).sort(), arquivos, 'nenhuma foto nova')
    const lido = await lerRegistroEntidades(casa)
    const refs = lido.sanitation.destinations.map((item) => item.ref)
    assert.equal(new Set(refs).size, refs.length, 'nenhum destino repetido')
    assert.equal(refs.length, 18)
    assert.ok(lido.sanitation.destinations.every((item) => item.recordedAt === AT && item.history.length === 0))
  })
})

test('EN5.14 nenhum registro apagado; arquivar não apaga: fontes, entidades, decisão e fila intactas', async () => {
  exigirModulo()
  await comCopia(async (raizTemp) => {
    const { casa, raiz, p } = await montarCopia(raizTemp)
    const antes = await hashes(casa)
    const registroAntes = await lerRegistroEntidades(casa)
    const aplicado = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT, env: ENV })
    assert.equal(aplicado.result, 'aplicado')
    const depois = await hashes(casa)
    for (const rel of FONTES) assert.equal(depois[rel], antes[rel], `fonte ${rel} intacta`)
    const lido = await lerRegistroEntidades(casa)
    assert.deepEqual(lido.entities, registroAntes.entities, 'entidades, apelidos e decisão do dono intactos')
    assert.deepEqual(lido.queue, registroAntes.queue, 'fila intacta')
    assert.deepEqual(lido.queueArchive, registroAntes.queueArchive)
    // A arquivada continua inventariável: o registro antigo segue na fonte e o destino só anota.
    const ciclo = JSON.parse(await readFile(join(casa, 'runs', 'operational-cycle.json'), 'utf8'))
    assert.ok(ciclo.improvementCandidates.some((c) => c.id === p.C.substituida.id))
    assert.equal(destinoGravado(lido, refC(p.C.substituida))?.destination, 'arquivada')
    // A foto da volta fica ao lado, com o hash do antes.
    assert.equal(sha(await readFile(aplicado.volta.copia)), antes['learning/improvement-entities.json'])
  })
})

test('EN5.14 V8: vetado não volta, nem quando a recontagem já não acha o veto', async () => {
  exigirModulo()
  await comCopia(async (raizTemp) => {
    const { casa, raiz, p } = await montarCopia(raizTemp)
    const primeira = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT, env: ENV })
    assert.equal(primeira.result, 'aplicado')
    const ref = refC(p.C.vetadaLedger)
    assert.equal(destinoGravado(await lerRegistroEntidades(casa), ref)?.destination, 'vetada', 'o veto do ledger segura mesmo com job vivo')
    // O recibo vetado sai do ledger (retenção) e a candidata segue com job vivo: a recontagem diria fila.
    await gravarJson(casa, 'learning/evolution-receipts.json', { schemaVersion: 2, receipts: [] })
    const segunda = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT2, env: ENV })
    assert.ok(segunda.vetadasMantidas.includes(ref), 'a recontagem não rebaixa a vetada')
    const lido = await lerRegistroEntidades(casa)
    assert.equal(destinoGravado(lido, ref)?.destination, 'vetada')
    assert.equal(destinoGravado(lido, ref)?.recordedAt, AT)
    const dono = lido.entities.find((item) => item.id === refC(p.C.rejeitadaDono))
    assert.equal(dono.status, 'rejeitada', 'decisão do dono intacta')
    assert.equal(dono.decision.reason, 'o dono recusou a melhoria ficticia')
    assert.equal(destinoGravado(lido, refC(p.C.rejeitadaDono))?.destination, 'vetada')
  })
})

test('EN5.14 divergência no readback: volta pela porta, o destino fica pendente e o depois fica guardado ao lado', async () => {
  exigirModulo()
  await comCopia(async (raizTemp) => {
    const { casa, raiz, p } = await montarCopia(raizTemp)
    const antes = await hashes(casa)
    const registroAntes = await lerRegistroEntidades(casa)
    const caminho = caminhoDoRegistroEntidades(casa)
    const resultado = await san.aplicarDestinosDoSaneamento(casa, {
      raiz, at: AT, env: ENV,
      // Falha de escrita ensaiada sob a trava: o arquivo lido de volta não é o gravado (um destino trocado). Desde
      // a EN5.14-r2 o readback é da mesma trava da gravação, então só falha real de escrita diverge aqui; o
      // escritor concorrente (que respeita a trava) é o teste saneamento-cas-en514r2.
      aposEscreverNaTrava: async () => {
        const doc = JSON.parse(await readFile(caminho, 'utf8'))
        doc.sanitation.destinations.find((item) => item.ref === refC(p.C.vetadaLedger)).destination = 'fila-canonica'
        await writeFile(caminho, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
      }
    })
    assert.equal(resultado.result, 'readback-divergente')
    assert.ok(resultado.divergencias.includes('destinos'))
    assert.equal(resultado.volta.igualAoAntes, true)
    assert.equal(resultado.pendentes.length, 18, 'nenhum destino fica gravado')
    assert.ok(resultado.pendentes.includes(refC(p.C.vetadaLedger)))
    assert.deepEqual(await hashes(casa), antes, 'o registro voltou ao hash do antes')
    const lido = await lerRegistroEntidades(casa)
    assert.equal(lido.sanitation, undefined, 'destino pendente: nada gravado')
    assert.deepEqual(lido, registroAntes)
    const aoLado = (await readdir(join(casa, 'learning'))).filter((nome) => nome.includes('depois-saneamento'))
    assert.equal(aoLado.length, 1, 'o que estava gravado na hora da volta fica guardado (V19)')
  })
})

test('EN5.14 proposta recontada no dia da escrita: aplicar reconta as fontes, não usa o plano velho', async () => {
  exigirModulo()
  await comCopia(async (raizTemp) => {
    const { casa, raiz, p } = await montarCopia(raizTemp)
    const plano = await san.planejarDestinosDoSaneamento(casa, { raiz })
    assert.equal(plano.cobertura.inventariadas, 20)
    // Entre o plano e a escrita, o observador registra um padrão novo.
    await gravarJson(casa, 'learning/failures.json', { schemaVersion: 2, patterns: [...p.padroes, { id: 'failure-pattern-00000000-0000-4000-8000-0000000000f3', status: 'observing', createdAt: AT2, updatedAt: AT2 }] })
    const aplicado = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT2, env: ENV })
    assert.equal(aplicado.cobertura.inventariadas, 21)
    assert.notEqual(aplicado.proposalFingerprint, plano.proposalFingerprint)
    const lido = await lerRegistroEntidades(casa)
    assert.equal(lido.sanitation.proposalFingerprint, aplicado.proposalFingerprint)
    assert.equal(destinoGravado(lido, 'pattern:failure-pattern-00000000-0000-4000-8000-0000000000f3')?.destination, 'fila-canonica')
  })
})

test('EN5.14 casa real desligada por padrão: sem confirmação explícita e sem concessão, não grava', async () => {
  exigirModulo()
  await comCopia(async (raizTemp) => {
    // A "casa real" aqui é sintética: LOCALAPPDATA aponta para a pasta temporária do teste.
    const envReal = Object.freeze({ LOCALAPPDATA: raizTemp })
    const { casa, raiz } = await montarCopia(raizTemp, passivo(), { casa: join(raizTemp, 'omni') })
    const antes = await hashes(casa)
    const semConfirmacao = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT, env: envReal })
    assert.equal(semConfirmacao.result, 'recusado')
    assert.equal(semConfirmacao.motivo, 'casa-real-desligada')
    const semConcessao = await san.aplicarDestinosDoSaneamento(casa, { raiz, at: AT, env: envReal, confirmacao: san.CONFIRMACAO_CASA_REAL })
    assert.equal(semConcessao.result, 'recusado')
    assert.equal(semConcessao.motivo, 'sem-origem')
    assert.deepEqual(await hashes(casa), antes, 'nada gravado na casa real')
    // O plano (só leitura) segue disponível.
    const plano = await san.planejarDestinosDoSaneamento(casa, { raiz })
    assert.equal(plano.cobertura.inventariadas, 20)
    assert.deepEqual(await hashes(casa), antes)
  })
})
