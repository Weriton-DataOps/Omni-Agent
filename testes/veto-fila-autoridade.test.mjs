// EN5.10 (V8, V19, V27, V28): veto que segura, fila única e recusa de permissão sem repetição.
// Dados fictícios; tudo em casa temporária.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm as removeFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import * as autoridade from '../runtime/autoridade-efeito.mjs'
import { lerCicloOperacional, proporMelhoriaOperacional, caminhoDoCiclo } from '../runtime/ciclo-operacional.mjs'
import { lerFalhas } from '../runtime/falhas.mjs'
import * as observador from '../runtime/observador.mjs'
import {
  caminhoDosRecibos,
  lerRecibos,
  marcarRevertido,
  registrarRecibo,
  unirVetos,
  vetarRecibo
} from '../runtime/recibos-evolucao.mjs'
import * as entidades from '../runtime/registro-entidades.mjs'

const rm = (path, options) => removeFixture(path, { ...options, maxRetries: 8, retryDelay: 25 })
const casaTemp = (rotulo) => mkdtemp(join(tmpdir(), `omni-en510-${rotulo}-`))

const MELHORIA = Object.freeze({
  category: 'owner-correction',
  destination: 'operational-rule',
  statement: 'Confirmar a leitura de volta antes de declarar a entrega pronta.'
})

async function reciboDaCandidata(casa, candidate, extra = {}) {
  return registrarRecibo(casa, {
    kind: 'operational-rule',
    summary: `Incorporei ${candidate.destination}`,
    reason: `Melhoria ${candidate.id} materializada (fixture).`,
    subjectId: candidate.id,
    revert: { strategy: 'contract-revert', ref: `fixture#${candidate.id}` },
    ...extra
  })
}

// Despejo pelo slice da retenção (policy.improvementRetention), reproduzido direto no arquivo do ciclo.
async function despejarCandidata(casa, id) {
  const caminho = caminhoDoCiclo(casa)
  const store = JSON.parse(await readFile(caminho, 'utf8'))
  store.improvementCandidates = store.improvementCandidates.filter((item) => item.id !== id)
  await writeFile(caminho, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
}

// ----- V8 / V19: veto e revertido não saem do ledger por contagem -----

test('V8/V19: veto e revertido sobrevivem à retenção por contagem do ledger', async () => {
  const casa = await casaTemp('retencao')
  try {
    const base = { kind: 'procedure', reason: 'fixture', revert: { strategy: 'contract-revert', ref: 'fixture' } }
    const vetado = await registrarRecibo(casa, { ...base, summary: 'recibo que o dono vetou' })
    const revertido = await registrarRecibo(casa, { ...base, summary: 'recibo que foi revertido' })
    await vetarRecibo(casa, vetado.id)
    await marcarRevertido(casa, revertido.id)
    for (let i = 0; i < 205; i += 1) await registrarRecibo(casa, { ...base, summary: `recibo ativo ${i}` })
    const store = await lerRecibos(casa)
    const ids = store.receipts.map((item) => item.id)
    assert.ok(ids.includes(vetado.id), 'o veto continua no ledger depois de 205 recibos novos')
    assert.ok(ids.includes(revertido.id), 'o revertido continua no ledger depois de 205 recibos novos')
    assert.equal(store.receipts.filter((item) => item.status === 'active').length, 200, 'só os ativos respeitam a retenção')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ----- V8: veto ligado à entidade; candidata não renasce -----

test('V8: vetar o recibo liga o veto à entidade da candidata', async () => {
  const casa = await casaTemp('liga')
  try {
    const { candidate } = await proporMelhoriaOperacional(casa, MELHORIA)
    const recibo = await reciboDaCandidata(casa, candidate)
    const veto = await vetarRecibo(casa, recibo.id, { at: '2031-03-01T00:00:00.000Z' })
    assert.equal(veto.result, 'vetoed')
    const entidade = await entidades.entidadeDaCandidata(casa, candidate)
    assert.equal(entidade?.status, 'vetada', 'a entidade da candidata fica vetada')
    assert.equal(entidade.decision.receiptId, recibo.id)
    assert.equal(entidade.decision.origin, 'owner-veto')
    assert.ok(entidade.aliases.some((item) => item.kind === 'receipt' && item.id === recibo.id))
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('V8: candidata vetada não é reforçada nem renasce depois do despejo pelo slice', async () => {
  const casa = await casaTemp('renasce')
  try {
    const { candidate } = await proporMelhoriaOperacional(casa, MELHORIA)
    await vetarRecibo(casa, (await reciboDaCandidata(casa, candidate)).id)

    const reforco = await proporMelhoriaOperacional(casa, MELHORIA)
    assert.equal(reforco.result, 'owner-decision', 'ocorrência nova não reforça a candidata vetada')
    let ciclo = await lerCicloOperacional(casa)
    assert.equal(ciclo.improvementCandidates.find((item) => item.id === candidate.id).occurrences, 1)

    await despejarCandidata(casa, candidate.id)
    const renascida = await proporMelhoriaOperacional(casa, MELHORIA)
    assert.equal(renascida.result, 'owner-decision', 'a candidata despejada não renasce como observing')
    assert.equal(renascida.candidate, null)
    ciclo = await lerCicloOperacional(casa)
    assert.equal(ciclo.improvementCandidates.length, 0)

    // Outra melhoria, sem veto, segue o caminho normal (o veto é por entidade, não geral).
    const outra = await proporMelhoriaOperacional(casa, { ...MELHORIA, statement: 'Outra regra fictícia sem veto.' })
    assert.equal(outra.result, 'observing')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('V8: veto que chega pelo pacote (só o ledger) também segura a candidata', async () => {
  const origem = await casaTemp('pacote-a')
  const destino = await casaTemp('pacote-b')
  try {
    const { candidate } = await proporMelhoriaOperacional(origem, MELHORIA)
    const entityId = entidades.idDaEntidade(entidades.chaveDaCandidata(candidate))
    const recibo = await reciboDaCandidata(origem, candidate, { entityId })
    await vetarRecibo(origem, recibo.id)
    const vetados = (await lerRecibos(origem)).receipts.filter((item) => item.status !== 'active')
    const { store } = unirVetos(null, vetados)
    await mkdir(join(destino, 'learning'), { recursive: true })
    await writeFile(caminhoDosRecibos(destino), `${JSON.stringify(store, null, 2)}\n`, 'utf8')
    const tentativa = await proporMelhoriaOperacional(destino, MELHORIA)
    assert.equal(tentativa.result, 'owner-decision', 'a máquina que recebeu o veto não recria a candidata')
    assert.equal(tentativa.entityId, entityId)
  } finally {
    await rm(origem, { recursive: true, force: true })
    await rm(destino, { recursive: true, force: true })
  }
})

// ----- V27: fila única, estado do dono no registro de entidades -----

test('V27: registro de entidades conhece vetada e rejeitada, e a colisão não apaga o veto', async () => {
  assert.ok(entidades.ESTADOS_ENTIDADE.includes('vetada'))
  assert.ok(entidades.ESTADOS_ENTIDADE.includes('rejeitada'))
  const casa = await casaTemp('estados')
  try {
    const { candidate } = await proporMelhoriaOperacional(casa, MELHORIA)
    await entidades.registrarEntidadeDaCandidata(casa, candidate)
    const caminho = entidades.caminhoDoRegistroEntidades(casa)
    const v1 = await readFile(caminho, 'utf8')
    assert.equal(JSON.parse(v1).schemaVersion, 1, 'sem decisão do dono o arquivo segue legível pela raiz antiga')

    await vetarRecibo(casa, (await reciboDaCandidata(casa, candidate)).id)
    const v2 = JSON.parse(await readFile(caminho, 'utf8'))
    assert.equal(v2.schemaVersion, 2)
    const copias = (await readdir(join(casa, 'learning'))).filter((nome) => /^improvement-entities\.v1-.*\.json$/.test(nome))
    assert.equal(copias.length, 1, 'a migração para v2 deixa a cópia datada do v1 ao lado')
    assert.equal(await readFile(join(casa, 'learning', copias[0]), 'utf8'), v1)

    // Mesma chave com outra candidata (texto com acento e espaço diferentes): ambígua, mas o veto fica.
    await entidades.registrarEntidadeDaCandidata(casa, { ...candidate, id: 'improvement-0e0e0e0e-0000-4000-8000-0000000000e1', statement: `${MELHORIA.statement}  ` })
    const depois = await entidades.entidadeDaCandidata(casa, candidate)
    assert.equal(depois.status, 'vetada')
    assert.equal(depois.decision.priorStatus, 'ambiguous-pending')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('V27: rejeição do dono é estado próprio, com motivo, e segura a candidata', async () => {
  const casa = await casaTemp('rejeita')
  try {
    const { candidate } = await proporMelhoriaOperacional(casa, MELHORIA)
    const entidade = await entidades.registrarEntidadeDaCandidata(casa, candidate)
    await assert.rejects(entidades.rejeitarEntidade(casa, entidade.id, {}), /motivo/)
    const rejeitada = await entidades.rejeitarEntidade(casa, entidade.id, { motivo: 'nao-agrega', at: '2031-03-02T00:00:00.000Z' })
    assert.equal(rejeitada.result, 'rejected')
    assert.equal(rejeitada.entity.status, 'rejeitada')
    assert.equal(rejeitada.entity.decision.origin, 'owner-decision')
    assert.equal(rejeitada.entity.decision.reason, 'nao-agrega')
    assert.equal((await proporMelhoriaOperacional(casa, MELHORIA)).result, 'owner-decision')
    // Veto depois da rejeição não rebaixa nem duplica a decisão do dono.
    const repetida = await entidades.rejeitarEntidade(casa, entidade.id, { motivo: 'nao-agrega' })
    assert.equal(repetida.result, 'already-decided')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ----- V28: recusa de permissão nunca vira procedimento de repetição; vira item de fila -----

const RECUSA = 'Permission for this tool use was denied. Reason: action outside the allowed scope (fixture).'

test('V28: recusa de permissão repetida não gera candidata nem procedimento e vira item de fila com motivo', async () => {
  const casa = await casaTemp('recusa')
  try {
    for (let i = 0; i < 4; i += 1) {
      const resultado = await observador.observarFerramenta(casa, {
        hook_event_name: 'PostToolUseFailure',
        session_id: 's-recusa',
        tool_use_id: `tool-recusa-${i}`,
        tool_name: 'Bash',
        tool_input: { command: 'git push origin main' },
        cwd: 'C:\\projeto-ficticio',
        error: RECUSA
      })
      assert.equal(resultado.improvement, null, `ocorrência ${i + 1}: nenhuma melhoria proposta`)
    }
    const ciclo = await lerCicloOperacional(casa)
    assert.equal(ciclo.improvementCandidates.length, 0, 'nenhuma candidata nasce da recusa')
    assert.equal(ciclo.improvementCandidates.some((item) => /repetir/.test(item.statement)), false)
    const falhas = await lerFalhas(casa)
    assert.equal(falhas.patterns.some((item) => item.status === 'candidate'), false, 'recusa não vira padrão de falha a corrigir')
    const fila = await entidades.lerFilaDeDecisoes(casa)
    assert.equal(fila.length, 1, 'as quatro recusas consolidam num item só')
    assert.equal(fila[0].kind, 'permission-denied')
    assert.equal(fila[0].occurrences, 4)
    assert.equal(fila[0].state, 'pending')
    assert.match(fila[0].reason, /denied/)
    assert.equal(fila[0].toolName, 'Bash')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

test('V28: o evento PermissionDenied do host vai para a fila e nunca pede nova tentativa', async () => {
  const casa = await casaTemp('evento')
  try {
    const resultado = await observador.observarRecusaDePermissao(casa, {
      hook_event_name: 'PermissionDenied',
      session_id: 's-evento',
      tool_use_id: 'tool-evento-1',
      tool_name: 'Bash',
      tool_input: { command: 'git push origin main' },
      reason: 'denied by the permission policy (fixture)'
    })
    assert.equal(resultado.retry, false)
    assert.equal(resultado.queueItem.kind, 'permission-denied')
    assert.match(resultado.queueItem.reason, /permission policy/)
    assert.equal((await lerCicloOperacional(casa)).improvementCandidates.length, 0)
    // A mesma chamada recusada que também chega como falha é o mesmo item e a mesma evidência.
    await observador.observarFerramenta(casa, {
      hook_event_name: 'PostToolUseFailure', session_id: 's-evento', tool_use_id: 'tool-evento-1',
      tool_name: 'Bash', tool_input: { command: 'git push origin main' }, error: RECUSA
    })
    const fila = await entidades.lerFilaDeDecisoes(casa)
    assert.equal(fila.length, 1)
    assert.equal(fila[0].occurrences, 1)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// ----- V31 (guarda de regressão): B2 sem concessão vigente não executa -----

test('V31: sem concessão vigente nenhum efeito B2 executa, nem com a proposta de B2 gravada', async () => {
  const casa = await casaTemp('b2')
  try {
    const recurso = 'omni-agent:ramo-isolado'
    const pedido = {
      efeito: { classe: 'B2', operacao: 'arquivo.escrever', fronteiras: [] },
      alvo: { recurso, ambiente: 'casa', maquina: autoridade.maquinaAtual() },
      origem: { ...autoridade.ORIGEM_ROTINA },
      geracao: { tipo: 'job', id: 'job-b2-ficticio', geracao: 1 },
      concessaoCitada: null
    }
    let executou = 0
    const efeito = async () => { executou += 1; return 'nao-deveria-rodar' }
    const vazio = await autoridade.executarEfeitoComAutoridade(casa, { pedido, efeito })
    assert.equal(vazio.efeitoExecutado, false)
    assert.equal(vazio.estado, 'preparado')

    const validade = { de: new Date(Date.now() - 3_600_000).toISOString(), ate: new Date(Date.now() + 3_600_000).toISOString() }
    await autoridade.registrarConcessaoProposta(casa, {
      id: 'proposta-b2-ficticia',
      escopo: { classes: ['B2'], alvos: [{ recurso, operacoes: ['arquivo.escrever'], ambiente: 'casa' }] },
      limite: { quantidadePorCiclo: 1, versoes: [] },
      validade,
      canal: 'sessao-pc-do-dono'
    })
    for (const origem of [autoridade.ORIGEM_ROTINA, autoridade.ORIGEM_DELEGADA, autoridade.ORIGEM_INDETERMINADA]) {
      const r = await autoridade.executarEfeitoComAutoridade(casa, { pedido: { ...pedido, origem: { ...origem } }, efeito })
      assert.equal(r.efeitoExecutado, false, origem.modo)
      assert.equal(r.estado, 'preparado', origem.modo)
    }
    assert.equal(executou, 0, 'o efeito B2 nunca rodou')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
