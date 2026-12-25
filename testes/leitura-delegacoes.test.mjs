import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm as removerFixture } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  atualizarDelegacao,
  caminhoDoCiclo,
  lerCicloOperacional,
  prepararDelegacao
} from '../runtime/ciclo-operacional.mjs'
import { APLICACAO, PERFIS } from '../runtime/fundacao/estados.mjs'
import { lerDelegacoesProjetadas, projetarDelegacao } from '../runtime/leitura-delegacoes.mjs'

// EN3.2 (r34 RI.5 ★07 e 71, 81, 87): leitura derivada das delegações. "Falhou" sem prova de falha
// aparece como "não verificado"; o registro original nunca é regravado (hash igual antes e depois).
// Os motivos abaixo são os textos que a 0.44.2 grava; o registro só guarda o hash deles.

const rm = (path) => removerFixture(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
const sha = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex')
const CONVERSAO = 'Job comprovado, mas a delegacao nao possui verificacao independente compativel.'
const LEASE = 'Lease do executor expirou antes da conclusao verificavel.'
const BINDING = 'Executor de validacao perdeu o binding ativo durante o lease.'
const STOP_SEM_EVIDENCIA = 'SubagentStop sem evidencia verificavel do relato.'
const REAGENDADA = 'Tentativa falhou e foi reagendada com estrategia diferente.'

function registro(id, state, { motivo = null, inicio = 'explicit-transition', finalOutcome = null } = {}) {
  const historico = [{ from: null, to: 'prepared', kind: 'briefing-prepared' }, { from: 'prepared', to: 'visible', kind: 'explicit-transition' }]
  if (!['prepared', 'visible'].includes(state)) historico.push({ from: 'visible', to: 'running', kind: inicio })
  if (!['prepared', 'visible', 'running'].includes(state)) historico.push({ from: 'running', to: state, kind: 'explicit-transition' })
  return { id, state, finalOutcome, reasonFingerprint: motivo === null ? null : sha(motivo), transitionHistory: historico }
}

const projecao = (item) => {
  const { projetado, motivo } = projetarDelegacao(item)
  return `${projetado}|${motivo}`
}

test('aplicador registrado no contrato de estados: delegacao-por-evidencia', async () => {
  const aplicador = APLICACAO['delegacao-por-evidencia']
  assert.deepEqual({ ...aplicador }, { en: 'EN3.2', modulo: 'runtime/leitura-delegacoes.mjs', exportacao: 'projetarDelegacao' })
  const modulo = await import(new URL(`../${aplicador.modulo}`, import.meta.url))
  assert.equal(modulo[aplicador.exportacao], projetarDelegacao)
  const contrato = JSON.parse(readFileSync(new URL('../contratos/fundacao/estados.json', import.meta.url), 'utf8'))
  assert.deepEqual(contrato.aplicacao['delegacao-por-evidencia'], { ...aplicador })
})

test('projeção por evidência: falha sem prova é não verificado; falha declarada segue falhou; início sem correlação não sustenta execução', () => {
  const casos = {
    // A conversão do 71 e os prazos vencidos não provam fracasso.
    conversao: [registro('d-1', 'failed', { motivo: CONVERSAO, finalOutcome: 'failed' }), 'nao-verificado|falha-sem-prova:job-autodeclarado'],
    lease: [registro('d-2', 'failed', { motivo: LEASE, finalOutcome: 'failed' }), 'nao-verificado|falha-sem-prova:prazo-vencido'],
    binding: [registro('d-3', 'failed', { motivo: BINDING, finalOutcome: 'failed' }), 'nao-verificado|falha-sem-prova:executor-sumiu'],
    stop: [registro('d-4', 'failed', { motivo: STOP_SEM_EVIDENCIA, finalOutcome: 'failed' }), 'nao-verificado|falha-sem-prova:relato-sem-evidencia'],
    // Falha declarada pelo executor e motivo desconhecido não são reclassificados.
    reagendada: [registro('d-5', 'failed', { motivo: REAGENDADA, finalOutcome: 'failed' }), 'falhou|motivo-registrado:tentativa-reagendada'],
    outroMotivo: [registro('d-6', 'failed', { motivo: 'A avaliacao do padrao reprovou o retorno relatado pelo executor.', finalOutcome: 'failed' }), 'falhou|motivo-registrado'],
    // Inícios falsos da 0.44.2 (vínculo pela heurística, sem correlação positiva do destino).
    relatadaSemCorrelacao: [registro('d-7', 'reported'), 'nao-verificado|inicio-sem-correlacao'],
    emExecucaoSemCorrelacao: [registro('d-8', 'running'), 'nao-verificado|inicio-sem-correlacao'],
    bloqueadaSemCorrelacao: [registro('d-9', 'blocked', { motivo: 'aguarda contexto' }), 'nao-verificado|inicio-sem-correlacao'],
    // Com correlação positiva, o estado gravado vale.
    relatada: [registro('d-10', 'reported', { inicio: 'correlated-start' }), 'relatado|estado-gravado'],
    emExecucao: [registro('d-11', 'running', { inicio: 'correlated-start' }), 'em-execucao|estado-gravado'],
    aguardando: [registro('d-12', 'blocked', { inicio: 'correlated-start', motivo: 'lease vencido' }), 'aguardando|estado-gravado'],
    naFila: [registro('d-13', 'visible'), 'na-fila|estado-gravado'],
    preparada: [registro('d-14', 'prepared'), 'na-fila|estado-gravado'],
    encerrada: [registro('d-15', 'closed', { finalOutcome: 'verified' }), 'concluida|estado-gravado'],
    encerradaSemVerificacao: [registro('d-16', 'closed', { finalOutcome: 'historical-unverifiable' }), 'nao-verificado|encerrada-sem-verificacao'],
    arquivada: [registro('d-17', 'archived', { motivo: 'sem prova', finalOutcome: 'historical-unverifiable' }), 'nao-verificado|estado-gravado'],
    cancelada: [registro('d-18', 'cancelled', { motivo: 'substituida', finalOutcome: 'cancelled' }), 'cancelada|estado-gravado'],
    foraDoContrato: [{ id: 'd-19', state: 'inventado' }, 'null|fora-do-contrato']
  }
  for (const [nome, [item, esperado]] of Object.entries(casos)) assert.equal(projecao(item), esperado, nome)
  // Todo estado projetado pertence ao perfil `delegacao` do contrato.
  for (const [item] of Object.values(casos)) {
    const { projetado } = projetarDelegacao(item)
    if (projetado !== null) assert.ok(PERFIS.delegacao.includes(projetado), projetado)
  }
  // O registro de entrada não muda.
  const original = registro('d-20', 'failed', { motivo: CONVERSAO, finalOutcome: 'failed' })
  const copia = structuredClone(original)
  projetarDelegacao(original)
  assert.deepEqual(original, copia)
})

function fotografar(casa) {
  const arquivo = caminhoDoCiclo(casa)
  return {
    sha: sha(readFileSync(arquivo, 'utf8')),
    mtime: statSync(arquivo).mtimeMs,
    arquivos: readdirSync(join(casa, 'runs')).sort()
  }
}

test('leitura derivada não grava: hash, data e pasta iguais antes e depois; a leitura que migra regravaria a mesma casa', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-leitura-delegacoes-'))
  try {
    const at = '2099-07-01T10:00:00.000Z'
    const preparar = async (sufixo) => (await prepararDelegacao(casa, {
      prompt: `Valide a correcao sintetica ${sufixo} e devolva evidencia.`,
      target: 'executor-ficticio',
      sessionId: 'sessao-ficticia-leitura'
    }, { at })).delegation.id
    const iniciar = async (id, sufixo) => {
      await atualizarDelegacao(casa, id, 'visible', { evidence: `visivel-${sufixo}` }, { at })
      await atualizarDelegacao(casa, id, 'running', { evidence: `inicio-${sufixo}` }, { at })
    }
    const conversao = await preparar('a')
    await iniciar(conversao, 'a')
    await atualizarDelegacao(casa, conversao, 'failed', { reason: CONVERSAO, evidence: 'terminal-a' }, { at })
    const reagendada = await preparar('b')
    await iniciar(reagendada, 'b')
    await atualizarDelegacao(casa, reagendada, 'failed', { reason: REAGENDADA, evidence: 'terminal-b' }, { at })
    const naFila = await preparar('c')
    await atualizarDelegacao(casa, naFila, 'visible', { evidence: 'visivel-c' }, { at })
    const semCorrelacao = await preparar('d')
    await iniciar(semCorrelacao, 'd')

    // Registro como os antigos, sem um campo que a migração devolve em memória.
    const arquivo = caminhoDoCiclo(casa)
    const bruto = JSON.parse(readFileSync(arquivo, 'utf8'))
    delete bruto.delegations.find((item) => item.id === naFila).correlationFingerprint
    writeFileSync(arquivo, `${JSON.stringify(bruto, null, 2)}\n`, 'utf8')

    const antes = fotografar(casa)
    const lida = await lerDelegacoesProjetadas(casa)
    assert.deepEqual(fotografar(casa), antes)
    assert.equal(lida.fonte, arquivo)
    assert.equal(lida.total, 4)
    const porId = Object.fromEntries(lida.delegacoes.map((item) => [item.id, `${item.gravado}>${item.projetado}`]))
    assert.deepEqual(porId, {
      [conversao]: 'failed>nao-verificado',
      [reagendada]: 'failed>falhou',
      [naFila]: 'visible>na-fila',
      [semCorrelacao]: 'running>nao-verificado'
    })
    assert.deepEqual({ ...lida.porEstado }, { 'nao-verificado': 2, falhou: 1, 'na-fila': 1 })

    // A mesma casa lida pela leitura que migra é regravada: a prova acima não é vazia.
    await lerCicloOperacional(casa)
    assert.notEqual(fotografar(casa).sha, antes.sha)
  } finally {
    await rm(casa)
  }
})

test('casa sem ciclo: a leitura derivada devolve zero e não cria arquivo nem pasta', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-leitura-vazia-'))
  try {
    const lida = await lerDelegacoesProjetadas(casa)
    assert.deepEqual([lida.total, { ...lida.porEstado }], [0, {}])
    assert.equal(existsSync(join(casa, 'runs')), false)
  } finally {
    await rm(casa)
  }
})
