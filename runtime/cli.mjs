import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'

import { montarContexto } from './contexto.mjs'
import {
  atualizarMemoria,
  casaDoOmni,
  consolidarMemorias,
  decidirCandidata,
  executarManutencaoMemoria,
  lembrarExplicitamente,
  lerMemoria,
  marcarMemoriaObsoleta,
  proporLicao
} from './memoria.mjs'
import { processarExperiencia } from './pipeline-memoria.mjs'
import { verificarVersao } from './versao.mjs'
import { atualizarPlugin, resumirAtualizacaoPublica } from './atualizacao.mjs'
import { lerPersonalidadeAtiva } from './personalidade.mjs'
import { lerAtalhos, registrarObservacaoAtalho, validarAtalho, vinculoVerificacaoAtalho } from './atalhos.mjs'
import {
  avaliarMelhoria,
  decidirMelhoria,
  lerAutoaperfeicoamento,
  promoverMelhoria,
  proporMelhoriaDeAtalho,
  proporMelhoriaDeFalha
} from './autoaperfeicoamento.mjs'
import {
  analisarPadraoFalha,
  avaliarPadraoFalha,
  lerFalhas,
  listarEvidenciasVerificadasFalha,
  registrarFalha,
  testarCorrecaoFalha
} from './falhas.mjs'
import {
  bloquearAutomacaoFalha,
  concluirAutomacaoFalha,
  reivindicarAutomacaoFalha,
  lerAutomacaoFalhas,
  diagnosticarAutomacaoFalhas
} from './automacao-falhas.mjs'
import {
  compararRodadasEval,
  lerHistoricoEval,
  lerSuiteOmni,
  registrarRodadaEval
} from './historico-evals.mjs'
import {
  lerHistoricoComportamental,
  registrarRodadaComportamental
} from './eval-comportamental.mjs'
import {
  criarPlanoRodadaPersonalidade,
  lerHistoricoPersonalidade,
  registrarRodadaPersonalidade
} from './rodada-personalidade.mjs'
import { processarFilaEvalPersonalidade } from './executor-eval-personalidade.mjs'
import {
  lerPersistenciaContexto,
  registrarCheckpoint,
  registrarDescoberta,
  resolverDescoberta
} from './persistencia-contexto.mjs'
import {
  atualizarDelegacao,
  lerCicloOperacional,
  registrarLeituraDeVoltaCancelamento
} from './ciclo-operacional.mjs'
import {
  CONTRATO_PORTA_DELEGACAO,
  criarSolicitacaoDelegacao,
  receberEventoDelegacao
} from './porta-delegacao.mjs'
import { registrarEntregaClaude } from './adaptador-claude-delegacao.mjs'
import {
  configurarRepositorioCanonico,
  lerRepositorioCanonico,
  materializarMelhoriaOperacional,
  registrarImplementacaoOperacional
} from './evolucao.mjs'
import { arquivarLacunaDaVarredura, lerEstadoVarredura, varrerAtividadesDoDia } from './varredura-diaria.mjs'
import { auditarSaudeSistema, lerAuditoriaSistema } from './auditoria-sistema.mjs'
import { resumirFeedbackPersonalidade } from './feedback-personalidade.mjs'
import { abrirProjetoNoVscode } from './workspace-vscode.mjs'
import {
  lerRecibos,
  marcarRevertido,
  recibosAtivos,
  resumoParaRadar,
  vetarRecibo
} from './recibos-evolucao.mjs'
import { reverterRecibo } from './reversao-recibos.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const [action = 'estado', ...parts] = process.argv.slice(2)
const text = parts.join(' ').trim()
const home = casaDoOmni()

function memoryType(value) {
  const normalized = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  // Prefer\u00eancia \u00e9 o dono falando de si ("prefiro", "gosto de"); um fato que s\u00f3 cita a
  // palavra "prefer\u00eancia" continua fato. Tipado como preference, ele disputava a vaga fixa
  // de diretriz em todo turno (visto em 29/09/2026).
  if (/\b(prefiro|eu gosto|gosto de|gosto que|nao gosto)\b/.test(normalized)) return 'preference'
  if (/\b(objetivo|meta|quero chegar|estou construindo)\b/.test(normalized)) return 'objective'
  if (/\b(sempre que|procedimento|passo a passo|quando eu disser)\b/.test(normalized)) return 'procedural'
  if (/\b(aconteceu|ontem|hoje|na ultima vez)\b/.test(normalized)) return 'episodic'
  return 'semantic'
}

// EN5.3 (C4): o vínculo de origem do checkpoint e da descoberta. O projeto é o ID do registro: o
// `--projeto` explícito precisa existir lá (senão recusa, em vez de gravar sem vínculo); sem ele, o cwd
// desta máquina resolve pelo registro, como no hook. Cwd fora do registro grava sem projeto (nunca o
// caminho como identidade). A sessão, quando vier, vira digital na persistência.
async function vinculoDoRegistro(home, options) {
  const { lerRegistroProjetos, resolverProjeto } = await import('./percepcao/projetos.mjs')
  const { maquinaDoContrato } = await import('./percepcao/normalizar.mjs')
  const vinculo = options.sessao ? { sessionId: options.sessao } : {}
  let registro
  try {
    registro = await lerRegistroProjetos(home)
  } catch (erro) {
    // Registro ilegível não impede guardar o checkpoint; sem projeto, ele só não entra em turno alheio.
    if (options.projeto) throw erro
    return vinculo
  }
  if (options.projeto) {
    const porId = resolverProjeto(registro, { id: options.projeto })
    if (porId.estado !== 'resolvido') throw new Error(`Projeto ${options.projeto} não está no registro de projetos.`)
    return { ...vinculo, projectId: porId.projetoId }
  }
  const pelaPasta = resolverProjeto(registro, { caminho: process.cwd(), maquina: maquinaDoContrato() })
  return pelaPasta.estado === 'resolvido' ? { ...vinculo, projectId: pelaPasta.projetoId } : vinculo
}

function lerOpcoes(argumentos) {
  const options = {}
  const positionals = []
  for (let index = 0; index < argumentos.length; index += 1) {
    const part = argumentos[index]
    if (!part.startsWith('--')) {
      positionals.push(part)
      continue
    }
    const key = part.slice(2)
    if (key === 'falhou' || key === 'portavel' || key === 'aderente' || key === 'necessaria' || key === 'forcar') {
      options[key] = true
      continue
    }
    const value = argumentos[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`A opção --${key} exige um valor.`)
    options[key] = value
    index += 1
  }
  return { options, positionals }
}

async function lerEntradaJson(caminho) {
  if (!isAbsolute(caminho ?? '')) throw new Error('O arquivo de entrada precisa usar caminho absoluto.')
  const raw = await readFile(caminho, 'utf8')
  if (raw.length > 1_000_000) throw new Error('O arquivo de entrada excede 1 MB.')
  return JSON.parse(raw)
}

function lerPassos(value, label) {
  if (!value) throw new Error(`Informe --${label} com etapas separadas por >.`)
  return value.split(/\s*(?:>|→)\s*/u).map((step) => step.trim()).filter(Boolean)
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function listaOpcao(value, fallback = []) {
  if (!value) return fallback
  const items = value.split(/\s*(?:\||;)\s*/u).map((item) => item.trim()).filter(Boolean)
  if (items.length === 0) throw new Error('A lista informada esta vazia.')
  return items
}

function efeitosDelegacao(value) {
  const aliases = new Map([
    ['ler', 'read'], ['leitura', 'read'], ['read', 'read'],
    ['executar', 'execute'], ['testar', 'execute'], ['execute', 'execute'],
    ['editar', 'write'], ['escrever', 'write'], ['write', 'write'],
    ['rede', 'network'], ['network', 'network'],
    ['escrita-remota', 'remote-write'], ['remote-write', 'remote-write'],
    ['destrutivo', 'destructive'], ['destructive', 'destructive'],
    ['financeiro', 'financial'], ['financial', 'financial'],
    ['privilegio', 'privilege'], ['privilege', 'privilege']
  ])
  const raw = listaOpcao(value, ['execute'])
  const normalized = raw.map((item) => aliases.get(item.toLowerCase()))
  if (normalized.some((item) => !item)) {
    throw new Error('Efeito fora do contrato neutro de delegacao.')
  }
  return [...new Set(normalized)]
}

function solicitacaoDelegacaoCli(options) {
  const brief = {
    objective: options.prompt,
    scope: listaOpcao(options.escopo, [`capacidade:${options.destino}`]),
    constraints: listaOpcao(options.restricoes, []),
    successCriteria: listaOpcao(options.criterios, ['devolver resultado com evidencia verificavel'])
  }
  return {
    sessionId: options.sessao,
    idempotencyKey: options.idempotencia ?? `cli-delegation:${hash(JSON.stringify({
      sessionId: options.sessao,
      destination: options.destino,
      brief
    }))}`,
    destinationCapability: options.destino,
    brief,
    effectClasses: efeitosDelegacao(options.efeitos),
    risk: {
      reversibility: options.reversibilidade ?? options.risco ?? 'unclassified',
      reach: options.alcance ?? 'unclassified',
      data: options.dados ?? 'unclassified',
      mode: options.modo ?? 'proceed'
    },
    ...(options.pai ? { parentAuthorityRef: options.pai } : {})
  }
}

function eventoDelegacaoCli(id, state, options) {
  const kinds = {
    visible: 'delivered',
    running: 'started',
    reported: 'reported',
    blocked: 'blocked',
    failed: 'failed',
    cancelled: 'cancelled'
  }
  const kind = kinds[state]
  if (!kind) throw new Error(`Estado externo fora do protocolo neutro: ${state}`)
  const executorRef = options.executor ?? null
  if (['started', 'reported', 'blocked'].includes(kind) && !executorRef) {
    throw new Error(`Estado ${state} exige --executor.`)
  }
  const evidenceRefs = [{
    kind: kind === 'delivered' ? 'delivery' : kind === 'reported' ? 'report' : 'execution',
    ref: options.evidencia ?? `cli-${kind}:${id}`
  }]
  if (options.checkpoint) evidenceRefs.push({ kind: 'checkpoint', ref: options.checkpoint })
  if (options.rollback) evidenceRefs.push({ kind: 'rollback', ref: options.rollback })
  return {
    schemaVersion: 1,
    contract: CONTRATO_PORTA_DELEGACAO,
    messageType: 'event',
    eventId: options.evento ?? `cli-event-${hash(JSON.stringify({ id, state, executorRef, evidenceRefs })).slice(0, 32)}`,
    delegationId: id,
    kind,
    occurredAt: new Date().toISOString(),
    executorRef,
    summary: options.resumo ?? `Estado ${state} registrado pelo operador local.`,
    evidenceRefs
  }
}

function resumirAtalho(item) {
  return {
    id: item.id,
    goal: item.goal,
    scope: item.scope,
    baselineSteps: item.baselineSteps,
    shortcutSteps: item.shortcutSteps,
    status: item.status,
    consecutiveSuccesses: item.consecutiveSuccesses,
    successCount: item.successCount,
    failureCount: item.failureCount,
    inconsistentCount: item.inconsistentCount,
    usageCount: item.usageCount,
    lastSucceededAt: item.lastSucceededAt,
    lastUsedAt: item.lastUsedAt,
    mergedFrom: item.mergedFrom,
    validation: item.validation
  }
}

function resumirMelhoria(item) {
  return {
    id: item.id,
    category: item.category,
    destination: item.destination,
    status: item.status,
    capability: item.draft.capability?.name ?? null,
    implementationRoute: item.draft.implementation?.kind ?? null,
    evaluationPassed: item.evaluation?.passed ?? null,
    ownerDecision: item.approval?.decision ?? null,
    portable: item.approval?.portable ?? false,
    roleFit: item.approval?.roleFit ?? false,
    promotion: item.promotion?.status ?? null
  }
}

function resumirFalha(item) {
  return {
    id: item.id,
    agent: item.agent,
    action: item.action,
    failureClass: item.failureClass,
    status: item.status,
    occurrences: item.occurrences,
    analyzed: item.analysis !== null,
    fixTests: item.fixTests.length,
    successfulFixTests: item.fixTests.filter((test) => test.verified && test.success && test.consistent).length,
    evaluationPassed: item.evaluation?.passed ?? null
  }
}

async function main() {
  if (action === 'diagnostico') {
    const { options } = lerOpcoes(parts)
    const { diagnosticarRuntime } = await import('./diagnostico.mjs')
    return diagnosticarRuntime(home, root, options.sessao)
  }
  if (action === 'overcore') {
    const { options } = lerOpcoes(parts)
    if (!options.sessao || !options.entrada) throw new Error('Use: overcore --sessao <id> --idempotencia <id-do-pedido> --entrada <JSON absoluto>.')
    const { executarFluxoOvercore } = await import('./overcore-task-flow.mjs')
    return { ok: true, externalTask: await executarFluxoOvercore(home, options.sessao, await lerEntradaJson(options.entrada), options.idempotencia) }
  }
  if (action === 'projeto-vscode-abrir') {
    const { options, positionals } = lerOpcoes(parts)
    const literalTarget = options.alvo ?? positionals.join(' ').trim()
    if (!literalTarget) {
      throw new Error('Use: projeto-vscode-abrir <Hub|caminho-absoluto> [--reutilizar].')
    }
    const workspace = abrirProjetoNoVscode({
      literalTarget,
      expectedRepository: options['repositorio-esperado'],
      reuseWindow: options.reutilizar === true,
      startClaudeSession: options['iniciar-claude'] === true
    })
    return {
      ok: workspace.state === 'workspace-opened' && workspace.success === true,
      workspace
    }
  }
  if (action === 'estado') {
    const [memory, persona, version, shortcutStore, improvementStore, failureStore, failureAutomation, evalStore, behaviorStore, personalityStore, personalityFeedback, contextStore, operationalCycle, sourceRepository, dailyScan, systemAudit] = await Promise.all([
      lerMemoria(home),
      lerPersonalidadeAtiva({ pluginRoot: root }),
      verificarVersao({ casa: home, pluginRoot: root }),
      lerAtalhos(home),
      lerAutoaperfeicoamento(home),
      lerFalhas(home),
      lerAutomacaoFalhas(home),
      lerHistoricoEval(home),
      lerHistoricoComportamental(home),
      lerHistoricoPersonalidade(home),
      resumirFeedbackPersonalidade(home),
      lerPersistenciaContexto(home),
      lerCicloOperacional(home),
      lerRepositorioCanonico(home),
      lerEstadoVarredura(home),
      lerAuditoriaSistema(home)
    ])
    return {
      ok: true,
      identity: {
        id: persona.manifest.id,
        name: persona.manifest.name,
        status: persona.manifest.status
      },
      memory: {
        schemaVersion: memory.schemaVersion,
        confirmed: memory.confirmed.length,
        candidates: memory.candidates.length,
        archived: memory.archive.length,
        lastMaintenanceAt: memory.store.lastMaintenanceAt
      },
      learning: {
        shortcutSchemaVersion: shortcutStore.schemaVersion,
        observing: shortcutStore.shortcuts.filter((item) => item.status === 'observing').length,
        active: shortcutStore.shortcuts.filter((item) => item.status === 'active').length,
        validated: shortcutStore.shortcuts.filter((item) => item.status === 'validated').length,
        total: shortcutStore.shortcuts.length,
        archived: shortcutStore.archive.length,
        effectiveAfterFirstSuccess: true,
        automaticPortablePromotion: false
      },
      selfImprovement: {
        scope: 'new-capability-admission-only',
        pipelineVersion: improvementStore.schemaVersion,
        drafts: improvementStore.proposals.filter((item) => item.status === 'draft').length,
        evaluated: improvementStore.proposals.filter((item) => item.status === 'evaluated').length,
        approved: improvementStore.proposals.filter((item) => item.status === 'approved').length,
        materialized: improvementStore.proposals.filter((item) => item.status === 'materialized-pending-version').length,
        retracted: improvementStore.proposals.filter((item) => item.status === 'retracted').length,
        capabilityProposals: improvementStore.proposals.length,
        operationalCandidates: operationalCycle.improvementCandidates.length,
        totalProposals: improvementStore.proposals.length + operationalCycle.improvementCandidates.length,
        automaticCapabilityPromotion: false,
        automaticOperationalCorrection: true,
        automaticPersonalityEvaluation: true,
        automaticGitPushForCapability: false
      },
      failureLearning: {
        schemaVersion: failureStore.schemaVersion,
        observing: failureStore.patterns.filter((item) => item.status === 'observing').length,
        candidates: failureStore.patterns.filter((item) => item.status === 'candidate').length,
        underTest: failureStore.patterns.filter((item) => ['analyzed', 'testing', 'ready-for-eval'].includes(item.status)).length,
        evaluated: failureStore.patterns.filter((item) => item.status === 'evaluated').length,
        totalPatterns: failureStore.patterns.length,
        automaticValidation: {
          queued: failureAutomation.jobs.filter((item) => item.state === 'queued').length,
          running: failureAutomation.jobs.filter((item) => item.state === 'running').length,
          blocked: 0,
          ...(await diagnosticarAutomacaoFalhas(home, failureAutomation)),
          completed: failureAutomation.jobs.filter((item) => item.state === 'completed').length,
          executorCapability: 'failure-validation',
          transport: 'adapter-owned',
          requiresOwnerPrompt: false
        },
        automaticGlobalRule: false,
        automaticPromotion: false
      },
      evaluation: {
        suite: 'omni-core-v1',
        recordedRuns: evalStore.runs.length,
        automaticExecution: true,
        realBehavior: {
          suite: 'omni-real-behavior-v1',
          recordedRuns: behaviorStore.runs.length,
          passedRuns: behaviorStore.runs.filter((item) => item.status === 'passed').length,
          lastRun: behaviorStore.runs.at(-1) ?? null
        },
        personality: {
          suite: 'omni-personality-v1',
          recordedRuns: personalityStore.runs.length,
          trustedPassedRuns: personalityStore.runs.filter((item) => item.status === 'passed').length,
          unverifiedClaims: personalityStore.runs.filter((item) => item.status.startsWith('unverified')).length,
          lastRun: personalityStore.runs.at(-1) ?? null,
          automaticExecution: true,
          automaticPromotion: true,
          autonomousLocalVersion: true,
          feedback: {
            ...personalityFeedback.counts,
            reviewableCandidates: personalityFeedback.candidates.length,
            rawConversationStored: false
          }
        }
      },
      structuredContext: {
        checkpoints: contextStore.checkpoints.length,
        backlog: contextStore.backlog.length,
        resolvedDiscoveries: contextStore.resolvedDiscoveries.length,
        rawConversationStored: false
      },
      operationalCycle: {
        sessions: operationalCycle.sessions.length,
        delegations: operationalCycle.delegations.length,
        events: operationalCycle.events.length,
        improvementCandidates: operationalCycle.improvementCandidates.length,
        improvements: {
          ready: operationalCycle.improvementCandidates.filter((item) => item.status === 'ready').length,
          implementationRequired: operationalCycle.improvementCandidates.filter((item) => item.status === 'implementation-required').length,
          materializedPendingRelease: operationalCycle.improvementCandidates.filter((item) => item.status === 'materialized-pending-release').length,
          installedVerified: operationalCycle.improvementCandidates.filter((item) => item.status === 'installed-verified').length,
          loadedVerified: operationalCycle.improvementCandidates.filter((item) => item.status === 'loaded-verified').length,
          superseded: operationalCycle.improvementCandidates.filter((item) => item.status === 'superseded').length
        }
      },
      dailyAudit: {
        schemaVersion: dailyScan.schemaVersion,
        completedScans: dailyScan.scans.length,
        lastScan: dailyScan.scans.at(-1) ?? null,
        capturedLiveEvidence: dailyScan.capturedLiveEvidence.length,
        processedEvidence: dailyScan.processedEvidence.length,
        // EN5.12: cobertura por fonte (fim coberto, atraso, indisponibilidade) e lacunas abertas;
        // `degraded` diz quando a leitura foi só de leitura (estado mais novo ou migração recusada).
        coverage: dailyScan.coverage ?? null,
        // EN5.12b: fim comprovado, cobertura nova e recuperação histórica, separados.
        coverageSummary: dailyScan.coverageSummary ?? null,
        degraded: dailyScan.degraded ?? null,
        rawConversationStored: false
      },
      systemAudit: {
        recordedRuns: systemAudit.runs.length,
        lastRun: systemAudit.runs.at(-1) ?? null,
        rawConversationStored: false
      },
      sourceRepository,
      version,
      context: { schemaVersion: 4, retrieval: 'hybrid-local-v1', projections: ['fast', 'deep'] }
    }
  }
  if (action === 'varredura-dia') {
    const { options } = lerOpcoes(parts)
    return {
      ok: true,
      dailyAudit: await varrerAtividadesDoDia(home, {
        date: options.data,
        projectsRoot: options.origem,
        force: options.forcar === true
      })
    }
  }
  if (action === 'varreduras') {
    const store = await lerEstadoVarredura(home)
    return {
      ok: true,
      dailyAudit: {
        scans: store.scans,
        processedEvidence: store.processedEvidence.length,
        coverage: store.coverage ?? null,
        coverageSummary: store.coverageSummary ?? null,
        degraded: store.degraded ?? null
      }
    }
  }
  if (action === 'varredura-arquivar') {
    // EN5.12b: lacuna (ou arquivo do trecho herdado) só sai da lista aberta arquivada, com motivo.
    const { options } = lerOpcoes(parts)
    return {
      ok: true,
      dailyAudit: await arquivarLacunaDaVarredura(home, { key: options.chave, motivo: options.motivo })
    }
  }
  if (action === 'personalidade') {
    const persona = await lerPersonalidadeAtiva({ pluginRoot: root })
    return {
      ok: true,
      personality: {
        id: persona.manifest.id,
        name: persona.manifest.name,
        status: persona.manifest.status,
        nucleus: persona.nucleus,
        textAdapter: persona.textAdapter,
        continuityAnchor: persona.continuityAnchor,
        feedback: await resumirFeedbackPersonalidade(home)
      }
    }
  }
  if (action === 'atualizar') {
    const update = await atualizarPlugin({ casa: home, pluginRoot: root })
    return { ok: true, update: resumirAtualizacaoPublica(update) }
  }
  if (action === 'eval-suite') {
    const suite = await lerSuiteOmni()
    return { ok: true, suite: { id: suite.suite, target: suite.target, cases: suite.cases } }
  }
  if (action === 'eval-historico') {
    const store = await lerHistoricoEval(home)
    return {
      ok: true,
      runs: store.runs,
      executionMode: 'manual-evidence-import',
      automaticPersonalityEvaluation: true
    }
  }
  if (action === 'eval-registrar') {
    const { options } = lerOpcoes(parts)
    if (!options.arquivo) throw new Error('Use: eval-registrar --arquivo <caminho absoluto>.')
    return { ok: true, evaluation: await registrarRodadaEval(home, await lerEntradaJson(options.arquivo)) }
  }
  if (action === 'eval-comparar') {
    const { positionals } = lerOpcoes(parts)
    if (positionals.length !== 2) throw new Error('Use: eval-comparar <rodada-anterior> <rodada-nova>.')
    return { ok: true, evaluation: await compararRodadasEval(home, positionals[0], positionals[1]) }
  }
  if (action === 'auditoria-sistema') {
    return { ok: true, audit: await auditarSaudeSistema(home, { pluginRoot: root, repair: true }) }
  }
  if (action === 'eval-comportamental') {
    const { options } = lerOpcoes(parts)
    if (!options.arquivo) {
      throw new Error('Use: eval-comportamental --arquivo <entrada JSON com transcritos e revisão>.')
    }
    const input = await lerEntradaJson(options.arquivo)
    return {
      ok: true,
      evaluation: await registrarRodadaComportamental(home, {
        ...input,
        humanReview: {
          ...(input.humanReview ?? {}),
          source: 'owner-live-local-review-v1',
          verified: true
        },
        pluginRoot: root
      })
    }
  }
  if (action === 'eval-personalidade-plano') {
    return { ok: true, evaluation: await criarPlanoRodadaPersonalidade({ pluginRoot: root }) }
  }
  if (action === 'eval-personalidade-historico') {
    const store = await lerHistoricoPersonalidade(home)
    return { ok: true, runs: store.runs, rawResponsesStored: false }
  }
  if (action === 'eval-personalidade-automatico') {
    return {
      ok: true,
      evaluation: await processarFilaEvalPersonalidade({ casa: home, pluginRoot: root })
    }
  }
  if (action === 'eval-personalidade-registrar') {
    const { options } = lerOpcoes(parts)
    if (!options.arquivo) {
      throw new Error('Use: eval-personalidade-registrar --arquivo <entrada JSON da rodada>.')
    }
    return {
      ok: true,
      evaluation: await registrarRodadaPersonalidade(home, {
        ...(await lerEntradaJson(options.arquivo)),
        pluginRoot: root
      })
    }
  }
  if (action === 'checkpoints') {
    const store = await lerPersistenciaContexto(home)
    return { ok: true, checkpoints: store.checkpoints, rawConversationStored: false }
  }
  if (action === 'ciclo') {
    const cycle = await lerCicloOperacional(home)
    return {
      ok: true,
      cycle: {
        sessions: cycle.sessions,
        delegations: cycle.delegations,
        improvements: cycle.improvementCandidates,
        eventCount: cycle.events.length
      }
    }
  }
  if (action === 'delegacoes') {
    const cycle = await lerCicloOperacional(home)
    return { ok: true, delegations: cycle.delegations }
  }
  if (action === 'delegacao-preparar') {
    const { options } = lerOpcoes(parts)
    if (!options.destino || !options.prompt || !options.sessao) {
      throw new Error([
        'Use: delegacao-preparar --destino <executor> --prompt <texto> --sessao <id>',
        '[--efeitos <item|item>] [--risco <reversibilidade>] [--alcance <classe>]',
        '[--dados <classe>] [--modo <modo>] [--fonte <fonte>] [--pai <sha256>].'
      ].join(' '))
    }
    const prepared = await criarSolicitacaoDelegacao(home, solicitacaoDelegacaoCli(options))
    const visible = await registrarEntregaClaude(home, prepared.request, { source: 'cli-json-output' })
    return {
      ok: true,
      delegation: visible.delegation,
      request: prepared.request,
      dispatch: {
        target: options.destino,
        prompt: options.prompt,
        authorityFingerprint: visible.delegation.authorityFingerprint
      },
      promptVisible: true,
      rawPromptPersistedInOmniState: false
    }
  }
  if (action === 'delegacao-estado') {
    const { options, positionals } = lerOpcoes(parts)
    const [id, state] = positionals
    if (!id || !state) {
      throw new Error([
        'Use: delegacao-estado <id> <estado> [--resumo <texto>] [--evidencia <id>]',
        '[--acao-auditoria <id>] [--evidencia-auditoria <id>]',
        '[--motivo <texto>] [--checkpoint <id>] [--rollback <id>].'
      ].join(' '))
    }
    const transition = ['verified', 'closed'].includes(state)
      ? await atualizarDelegacao(home, id, state, {
          summary: options.resumo,
          auditActionId: options['acao-auditoria'],
          auditEvidenceId: options['evidencia-auditoria']
        })
      : await receberEventoDelegacao(home, eventoDelegacaoCli(id, state, options), {
          ...(state === 'reported'
            ? {
                reportAudit: {
                  actionId: options['acao-auditoria'],
                  evidenceId: options['evidencia-auditoria']
                }
              }
            : {})
        })
    return { ok: true, result: transition.result, delegation: transition.delegation }
  }
  // EN5.6 (X11): leitura de volta do Omni depois do término confirmado pelo host. É do Omni, não
  // evento externo: não passa pela porta neutra, como verified e closed.
  if (action === 'delegacao-leitura-de-volta') {
    const { options, positionals } = lerOpcoes(parts)
    const [id, resultado] = positionals
    const outcome = { 'sem-efeito': 'no-effect', 'efeito-achado': 'effect-found' }[resultado]
    if (!id || !outcome) {
      throw new Error('Use: delegacao-leitura-de-volta <id> sem-efeito --evidencia <texto> | efeito-achado --motivo <texto>.')
    }
    const readback = await registrarLeituraDeVoltaCancelamento(home, id, {
      outcome,
      evidence: options.evidencia,
      reason: options.motivo
    })
    return { ok: true, result: readback.result, delegation: readback.delegation }
  }
  if (action === 'melhoria-operacional-promover') {
    const { options, positionals } = lerOpcoes(parts)
    if (!positionals[0] || !options.repo) {
      throw new Error('Use: melhoria-operacional-promover <id> --repo <caminho absoluto>.')
    }
    return {
      ok: true,
      improvement: await materializarMelhoriaOperacional(home, positionals[0], options.repo)
    }
  }
  if (action === 'repo-configurar') {
    const { options, positionals } = lerOpcoes(parts)
    const path = options.caminho ?? positionals[0]
    if (!path) throw new Error('Use: repo-configurar --caminho <caminho absoluto>.')
    return { ok: true, repository: await configurarRepositorioCanonico(home, path) }
  }
  if (action === 'repo-status') {
    return { ok: true, repository: await lerRepositorioCanonico(home) }
  }
  if (action === 'checkpoint-registrar') {
    const { options } = lerOpcoes(parts)
    if (!options.arquivo) throw new Error('Use: checkpoint-registrar --arquivo <caminho absoluto> [--projeto <id do registro>] [--sessao <id>].')
    const vinculo = await vinculoDoRegistro(home, options)
    return { ok: true, persistence: await registrarCheckpoint(home, await lerEntradaJson(options.arquivo), { vinculo }) }
  }
  if (action === 'backlog') {
    const store = await lerPersistenciaContexto(home)
    return {
      ok: true,
      discoveries: store.backlog,
      resolvedDiscoveries: store.resolvedDiscoveries,
      automaticImplementation: false
    }
  }
  if (action === 'descoberta-registrar') {
    const { options } = lerOpcoes(parts)
    const vinculo = await vinculoDoRegistro(home, options)
    return {
      ok: true,
      persistence: await registrarDescoberta(home, {
        title: options.titulo,
        reason: options.motivo,
        source: options.origem,
        requiredForDefinitionOfDone: options.necessaria === true
      }, { vinculo })
    }
  }
  if (action === 'descoberta-resolver') {
    const { options, positionals } = lerOpcoes(parts)
    if (!positionals[0] || !options.resolucao) {
      throw new Error('Use: descoberta-resolver <id> --resolucao <evidência da conclusão>.')
    }
    return {
      ok: true,
      persistence: await resolverDescoberta(home, positionals[0], { resolution: options.resolucao })
    }
  }
  if (action === 'atalhos') {
    const store = await lerAtalhos(home)
    return {
      ok: true,
      shortcuts: store.shortcuts.map(resumirAtalho),
      archive: store.archive,
      effectiveAfterFirstSuccess: true,
      automaticPortablePromotion: false
    }
  }
  if (action === 'atalho-observar') {
    const { options } = lerOpcoes(parts)
    if (!options.sessao || !options.execucao) {
      throw new Error('Use: atalho-observar --objetivo <texto> --base <passos> --atalho <passos> --sessao <id> --execucao <tool-use-id>.')
    }
    const observation = await registrarObservacaoAtalho(home, {
      goal: options.objetivo,
      baselineSteps: lerPassos(options.base, 'base'),
      shortcutSteps: lerPassos(options.atalho, 'atalho'),
      sessionId: options.sessao,
      executionId: options.execucao,
      durationMs: options.duracao === undefined ? undefined : Number(options.duracao),
      scope: { type: 'user' }
    })
    return { ok: true, learning: { ...observation, shortcut: resumirAtalho(observation.shortcut) } }
  }
  if (action === 'atalho-validar') {
    const { options, positionals } = lerOpcoes(parts)
    const id = positionals[0]
    if (!id || !options.sessao || !options.execucao) {
      throw new Error('Use: atalho-validar <id> --sessao <id> --execucao <tool-use-id>.')
    }
    const validation = await validarAtalho(home, id, {
      sessionId: options.sessao,
      executionId: options.execucao,
      durationMs: options.duracao === undefined ? undefined : Number(options.duracao)
    })
    let improvement = null
    if (validation.result === 'validated') {
      const proposed = await proporMelhoriaDeAtalho(home, validation.shortcut.id)
      improvement = proposed.proposal ? await avaliarMelhoria(home, proposed.proposal.id) : proposed
    }
    return {
      ok: true,
      learning: {
        ...validation,
        shortcut: validation.shortcut ? resumirAtalho(validation.shortcut) : null
      },
      selfImprovement: improvement?.proposal ? resumirMelhoria(improvement.proposal) : improvement
    }
  }
  if (action === 'melhorias') {
    const store = await lerAutoaperfeicoamento(home)
    return {
      ok: true,
      scope: 'new-capability-admission-only',
      proposals: store.proposals.map(resumirMelhoria),
      automaticCapabilityPromotion: false,
      automaticOperationalCorrection: true
    }
  }
  if (action === 'melhoria-propor') {
    if (!parts[0]) throw new Error('Use: melhoria-propor <id-do-atalho-validado>.')
    const proposal = await proporMelhoriaDeAtalho(home, parts[0])
    return { ok: true, improvement: proposal.proposal ? resumirMelhoria(proposal.proposal) : proposal }
  }
  if (action === 'melhoria-avaliar') {
    if (!parts[0]) throw new Error('Use: melhoria-avaliar <id>.')
    const evaluation = await avaliarMelhoria(home, parts[0])
    return { ok: true, improvement: evaluation.proposal ? resumirMelhoria(evaluation.proposal) : evaluation }
  }
  if (action === 'melhoria-aprovar' || action === 'melhoria-rejeitar') {
    const { options, positionals } = lerOpcoes(parts)
    const id = positionals[0]
    if (!id) throw new Error(`Use: ${action} <id>${action === 'melhoria-aprovar' ? ' --portavel --aderente' : ''}.`)
    const decision = await decidirMelhoria(
      home,
      id,
      action === 'melhoria-aprovar' ? 'approve' : 'reject',
      { portable: options.portavel === true, roleFit: options.aderente === true }
    )
    // Mesmo cuidado de falha-analisar: `portable-confirmation-required` e
    // `role-fit-confirmation-required` são recusas, não aprovações silenciosas.
    return {
      ok: ['approved', 'rejected'].includes(decision.result),
      result: decision.result,
      questions: decision.questions,
      improvement: decision.proposal ? resumirMelhoria(decision.proposal) : decision
    }
  }
  if (action === 'melhoria-promover') {
    const { options, positionals } = lerOpcoes(parts)
    const id = positionals[0]
    if (!id || !options.repo) throw new Error('Use: melhoria-promover <id> --repo <caminho absoluto>.')
    const promotion = await promoverMelhoria(home, id, options.repo)
    return { ok: true, improvement: promotion.proposal ? resumirMelhoria(promotion.proposal) : promotion }
  }
  if (action === 'falhas') {
    const [store, automation] = await Promise.all([
      lerFalhas(home),
      lerAutomacaoFalhas(home)
    ])
    return {
      ok: true,
      patterns: store.patterns.map(resumirFalha),
      automation: {
        queued: automation.jobs.filter((item) => item.state === 'queued').length,
        running: automation.jobs.filter((item) => item.state === 'running').length,
        blocked: 0,
        ...(await diagnosticarAutomacaoFalhas(home, automation)),
        completed: automation.jobs.filter((item) => item.state === 'completed').length
      },
      automaticGlobalRule: false
    }
  }
  if (action === 'falha-registrar') {
    const { options } = lerOpcoes(parts)
    const failure = await registrarFalha(home, {
      agent: options.agente,
      action: options.acao,
      failureClass: options.classe,
      signature: options.assinatura,
      evidenceId: options.execucao
    })
    return { ok: true, failure: failure.pattern ? resumirFalha(failure.pattern) : failure }
  }
  if (action === 'falha-analisar') {
    const { options, positionals } = lerOpcoes(parts)
    if (!positionals[0]) throw new Error('Use: falha-analisar <id> --causa <texto> --hipotese <texto>.')
    const analysis = await analisarPadraoFalha(home, positionals[0], {
      rootCause: options.causa,
      hypothesis: options.hipotese,
      generation: options.geracao
    })
    // O resultado da operação viaja junto: um padrão devolvido não prova que a análise
    // foi aceita. Sem isto, `not-ready` chega ao chamador vestido de sucesso.
    return {
      ok: analysis.result === 'analyzed',
      result: analysis.result,
      failure: analysis.pattern ? resumirFalha(analysis.pattern) : analysis
    }
  }
  if (action === 'atalho-vinculo') {
    const { options } = lerOpcoes(parts)
    if (!options.objetivo || !options.base || !options.atalho) {
      throw new Error('Use: atalho-vinculo --objetivo <texto> --base <passos> --atalho <passos>.')
    }
    const binding = vinculoVerificacaoAtalho({
      goal: options.objetivo,
      baselineSteps: lerPassos(options.base, 'base'),
      shortcutSteps: lerPassos(options.atalho, 'atalho'),
      scope: { type: 'user' }
    })
    return {
      ok: true,
      bindingMarker: `omni-shortcut-binding:${binding}`,
      instruction: 'Inclua este marcador no comando de verificaÃ§Ã£o; ele correlaciona a prova, mas nÃ£o substitui o teste.'
    }
  }
  if (action === 'melhoria-operacional-registrar-implementacao') {
    const { options, positionals } = lerOpcoes(parts)
    const required = [
      'repo',
      'artefato',
      'acao-mutacao',
      'evidencia-mutacao',
      'acao-readback',
      'evidencia-readback'
    ]
    if (!positionals[0] || required.some((key) => !options[key])) {
      throw new Error([
        'Use: melhoria-operacional-registrar-implementacao <id> --repo <caminho absoluto>',
        '--artefato <caminho portatil> --acao-mutacao <id> --evidencia-mutacao <id>',
        '--acao-readback <id> --evidencia-readback <id>.'
      ].join(' '))
    }
    return {
      ok: true,
      improvement: await registrarImplementacaoOperacional(
        home,
        positionals[0],
        options.repo,
        options.artefato,
        {
          mutationActionId: options['acao-mutacao'],
          mutationEvidenceId: options['evidencia-mutacao'],
          verificationActionId: options['acao-readback'],
          verificationEvidenceId: options['evidencia-readback']
        }
      )
    }
  }
  if (action === 'falha-evidencias') {
    const { options, positionals } = lerOpcoes(parts)
    if (!positionals[0] || !options.job) throw new Error('Use: falha-evidencias <id> --job <id-do-trabalho>.')
    const found = await listarEvidenciasVerificadasFalha(home, positionals[0], {
      automationJobId: options.job
    })
    return {
      ok: found.result === 'listed',
      result: found.result,
      failure: found.pattern ? resumirFalha(found.pattern) : null,
      bindingMarker: found.bindingMarker ?? null,
      evidence: found.evidence
    }
  }
  if (action === 'falha-testar') {
    const { options, positionals } = lerOpcoes(parts)
    if (!positionals[0] || !options.job || !options['acao-auditoria'] || !options.criterio) {
      throw new Error('Use: falha-testar <id> --job <id-do-trabalho> --acao-auditoria <id> --criterio <texto> [--evidencia-auditoria <id>].')
    }
    const testResult = await testarCorrecaoFalha(home, positionals[0], {
      auditActionId: options['acao-auditoria'],
      auditEvidenceId: options['evidencia-auditoria'],
      automationJobId: options.job,
      criterion: options.criterio,
      generation: options.geracao,
    })
    return {
      ok: Boolean(testResult.fixTest),
      result: testResult.result,
      failure: testResult.pattern ? resumirFalha(testResult.pattern) : testResult
    }
  }
  if (action === 'falha-automacao-reivindicar') {
    const { options } = lerOpcoes(parts)
    if (!options.executor) throw new Error('Use: falha-automacao-reivindicar --executor <id-unico> [--job <id-do-trabalho>].')
    const claimed = await reivindicarAutomacaoFalha(home, { executorId: options.executor, jobId: options.job })
    return {
      ok: ['start-event-required', 'already-started', 'empty'].includes(claimed.result),
      automation: claimed.job
        ? {
            result: claimed.result,
            jobId: claimed.job.id,
            patternId: claimed.job.patternId,
            prompt: claimed.prompt,
            startEvidence: 'neutral-delegation-started'
          }
        : { result: claimed.result }
    }
  }
  if (action === 'falha-automacao-concluir') {
    const { options, positionals } = lerOpcoes(parts)
    if (!positionals[0] || !options.execucao) {
      throw new Error('Use: falha-automacao-concluir <job-id> --execucao <id-da-evidencia>.')
    }
    const completed = await concluirAutomacaoFalha(home, positionals[0], options.execucao)
    // completion-requested: a conclusão do executor ficou registrada e fecha quando o Omni
    // verificar a delegação desta geração depois do relato (EN3.1).
    return {
      ok: ['completed', 'completion-requested'].includes(completed.result),
      automation: { result: completed.result, jobId: completed.job?.id ?? null, delegation: completed.delegation ?? null }
    }
  }
  if (action === 'falha-automacao-bloquear') {
    const { options, positionals } = lerOpcoes(parts)
    if (!positionals[0] || !options.motivo) {
      throw new Error('Use: falha-automacao-bloquear <job-id> --tipo <retryable|owner-authority> --motivo <texto-seguro> ...')
    }
    const kind = options.tipo ?? 'retryable'
    if (kind === 'retryable' && (!options.evidencia || !options.estrategia)) {
      throw new Error('Falha retryable exige --evidencia <id> e --estrategia <descricao>.')
    }
    if (kind === 'owner-authority' && (!options.efeito || !options.alvo || !options.limite || !options.evidencia)) {
      throw new Error('Expansao de autoridade exige --efeito, --alvo, --limite e --evidencia auditada da tentativa.')
    }
    const blocked = await bloquearAutomacaoFalha(home, positionals[0], options.motivo, {
      kind,
      evidenceId: options.evidencia,
      strategy: options.estrategia,
      effect: options.efeito,
      target: options.alvo,
      boundary: options.limite
    })
    return {
      ok: ['retry-scheduled', 'needs-owner', 'strategy-budget-exhausted'].includes(blocked.result),
      automation: { result: blocked.result, jobId: blocked.job?.id ?? null }
    }
  }
  if (action === 'falha-avaliar') {
    const { options, positionals } = lerOpcoes(parts)
    if (!positionals[0]) throw new Error('Use: falha-avaliar <id> [--geracao <hash>].')
    const evaluation = await avaliarPadraoFalha(home, positionals[0], { generation: options.geracao })
    let improvement = null
    if (evaluation.result === 'passed') {
      const proposed = await proporMelhoriaDeFalha(home, evaluation.pattern.id)
      improvement = proposed.proposal ? await avaliarMelhoria(home, proposed.proposal.id) : proposed
    }
    return {
      ok: ['passed', 'failed'].includes(evaluation.result),
      result: evaluation.result,
      failure: evaluation.pattern ? resumirFalha(evaluation.pattern) : evaluation,
      selfImprovement: improvement?.proposal ? resumirMelhoria(improvement.proposal) : improvement
    }
  }
  if (action === 'fila-decisoes') {
    // F11 (EN5.10 V28, EN5.7): o leitor de produção da fila de decisões. A recusa de permissão do host
    // vira item da fila sem nova tentativa; aqui ela é lida, só leitura: nada é consumido nem encerrado,
    // e o registro das recusas fica como está (encerrar segue sendo decisão do dono, por outro caminho).
    const { lerFilaDeDecisoes, resumoDaFilaDeDecisoes } = await import('./registro-entidades.mjs')
    return { ok: true, items: await lerFilaDeDecisoes(home), summary: await resumoDaFilaDeDecisoes(home) }
  }
  if (action === 'recibo-listar') {
    const store = await lerRecibos(home)
    return {
      ok: true,
      receipts: store.receipts,
      active: store.receipts.filter((item) => item.status === 'active').length
    }
  }
  if (action === 'recibos-radar') {
    const ativos = await recibosAtivos(home)
    return { ok: true, radar: resumoParaRadar(ativos), active: ativos.length }
  }
  if (action === 'recibo-vetar') {
    const { options, positionals } = lerOpcoes(parts)
    const id = positionals[0]
    if (!id) throw new Error('Use: recibo-vetar <id> [--repo <caminho absoluto>].')
    const veto = await vetarRecibo(home, id)
    if (veto.result === 'not-found') return { ok: false, result: 'not-found', id }
    // Despacha a reversão própria da estratégia do recibo. git/contrato não rodam git aqui:
    // o veto fica registrado e a publicação do revert aguarda o portão humano (gate 1).
    const reversal = await reverterRecibo(home, veto.recibo, {
      pluginRoot: root,
      repoRoot: options.repo ?? root
    })
    let receipt = veto.recibo
    if (reversal.reverted) {
      const closed = await marcarRevertido(home, id)
      if (closed.recibo) receipt = closed.recibo
    }
    return { ok: true, result: veto.result, reversal, receipt }
  }
  // EN5.5c (K24, K6): leitura só-leitura do reconciliador (candidatas, incertas, conflitos, vínculos, perdidas,
  // pausas e esperas) e da retomada de uma sessão; as transições exigem responsável, motivo e versão-base, e a
  // recusa sai com ok false e código de saída 1, sem escrever nada.
  if (action === 'missoes-reconciliacao') {
    const { lerReconciliacao } = await import('./missao-ciclo-de-vida.mjs')
    const reconciliacao = await lerReconciliacao(home)
    return { ok: reconciliacao.estado === 'confirmado', reconciliacao }
  }
  if (action === 'missao-retomada') {
    const { options } = lerOpcoes(parts)
    if (!options.sessao) throw new Error('Use: missao-retomada --sessao <id> [--projeto <id do registro>].')
    const { retomarAposReinicio } = await import('./missao-ciclo-de-vida.mjs')
    const retomada = await retomarAposReinicio(home, { sessionId: options.sessao, projectId: options.projeto ?? null })
    return { ok: retomada.estado === 'confirmado', retomada }
  }
  const transicoesDaCli = {
    'missao-reconciliar': (o) => ['reconciliar', { acao: o.acao, motivo: o.motivo }],
    'missao-pausar': (o) => ['pausar', { motivo: o.motivo }],
    'missao-retomar': (o) => ['retomar', o.motivo ? { motivo: o.motivo } : {}],
    'missao-esperar': (o) => ['esperar', { dependencia: o.dependencia ?? null, decisao: o.decisao ?? null, reavaliarEm: o['reavaliar-em'] }],
    'missao-resolver-espera': (o) => ['resolver-espera', { resolucao: o.resolucao }],
    'missao-pulsar': (o) => ['pulsar', { sessionId: o.sessao, progresso: o.progresso }]
  }
  if (Object.hasOwn(transicoesDaCli, action)) {
    const { options } = lerOpcoes(parts)
    if (!options.missao) throw new Error(`Use: ${action} --missao <mission-...> --responsavel <quem> --motivo <por quê> --versao-base <versão lida>.`)
    const { transicionarMissao } = await import('./missao-ciclo-de-vida.mjs')
    const [tipo, campos] = transicoesDaCli[action](options)
    const versaoBase = options['versao-base'] === undefined ? undefined : Number(options['versao-base'])
    const resultado = transicionarMissao(home, tipo, { missionId: options.missao, responsavel: options.responsavel, versaoBase, ...campos })
    if (resultado.ok !== true) process.exitCode = 1
    return resultado
  }
  // EN5.5d (K10): reabrir missão terminal pela CLI só pelo avaliador único. A origem vem do comando do dono
  // citado em --comando (o registro diz o canal); sem ele, ou sem autoridade, recusa com código 1 e nada muda.
  if (action === 'missao-reabrir') {
    const { options } = lerOpcoes(parts)
    if (!options.missao) throw new Error('Use: missao-reabrir --missao <mission-...> --responsavel <quem> --motivo <por quê> --versao-base <versão lida> --comando <id do comando do dono> [--comando-geracao <n>].')
    const { reabrirMissaoPeloComandoCitado } = await import('./missao-ciclo-de-vida.mjs')
    const numero = (valor) => (valor === undefined ? undefined : Number(valor))
    const resultado = await reabrirMissaoPeloComandoCitado(home, {
      missionId: options.missao,
      versaoBase: numero(options['versao-base']),
      responsavel: options.responsavel,
      motivo: options.motivo,
      comando: options.comando ?? null,
      geracaoDoComando: numero(options['comando-geracao']) ?? null
    })
    if (resultado.ok !== true) process.exitCode = 1
    return resultado
  }
  if (action === 'contexto') return { ok: true, context: await montarContexto(home, { intent: text }) }
  if (action === 'experiencia') {
    if (!text) throw new Error('Informe a experiência que deve ser analisada.')
    return { ok: true, pipeline: await processarExperiencia(home, text) }
  }
  if (action === 'candidatas') {
    const memory = await lerMemoria(home)
    return {
      ok: true,
      candidates: memory.candidates.map((item) => ({
        id: item.id,
        type: item.type,
        text: item.text,
        confidence: item.confidence,
        importance: item.importance,
        occurrences: item.occurrences
      }))
    }
  }
  if (action === 'arquivo') {
    const memory = await lerMemoria(home)
    return {
      ok: true,
      archived: memory.archive.map((item) => ({
        id: item.id,
        memoryId: item.memoryId,
        action: item.action,
        reason: item.reason,
        archivedAt: item.archivedAt,
        replacementId: item.replacementId
      }))
    }
  }
  if (action === 'manutencao') {
    return {
      ok: true,
      maintenance: await executarManutencaoMemoria(home, {
        dryRun: parts.includes('simular') || parts.includes('--dry-run')
      })
    }
  }
  if (action === 'lembrar') {
    if (!text) throw new Error('Informe o que deve ser lembrado.')
    return { ok: true, memory: await lembrarExplicitamente(home, text, memoryType(text)) }
  }
  if (action === 'licao') {
    if (!text) throw new Error('Informe a lição observada.')
    return { ok: true, memory: await proporLicao(home, text) }
  }
  if (action === 'confirmar' || action === 'descartar') {
    if (!text) throw new Error('Informe o id da memória candidata.')
    return { ok: true, memory: await decidirCandidata(home, text, action === 'confirmar' ? 'confirm' : 'discard') }
  }
  if (action === 'atualizar-memoria') {
    const [id, ...contentParts] = parts
    const content = contentParts.filter((part) => part !== '--').join(' ').trim()
    if (!id || !content) throw new Error('Use: atualizar-memoria <id> <novo texto>.')
    return { ok: true, memory: await atualizarMemoria(home, id, content) }
  }
  if (action === 'obsoleta') {
    const [id, ...reasonParts] = parts
    if (!id) throw new Error('Use: obsoleta <id> [razão].')
    return {
      ok: true,
      memory: await marcarMemoriaObsoleta(home, id, reasonParts.join(' ').trim() || 'explicit-owner-obsolete')
    }
  }
  if (action === 'consolidar') {
    const [idsPart, ...contentParts] = parts
    const ids = idsPart?.split(',').map((id) => id.trim()).filter(Boolean) ?? []
    const content = contentParts.filter((part) => part !== '--').join(' ').trim()
    if (ids.length < 2 || !content) {
      throw new Error('Use: consolidar <id1,id2> <texto canônico>.')
    }
    return { ok: true, memory: await consolidarMemorias(home, ids, content) }
  }
  throw new Error(`Ação desconhecida: ${action}`)
}

try {
  process.stdout.write(`${JSON.stringify(await main(), null, 2)}\n`)
} catch (error) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`)
  process.exitCode = 1
}
