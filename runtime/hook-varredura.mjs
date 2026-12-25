import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { auditarSaudeSistema } from './auditoria-sistema.mjs'
import { processarReleasePendenteMelhoria } from './automacao-melhorias.mjs'
import { comMigracaoRecusada } from './casa/banco.mjs'
import {
  OPERACAO_MIGRACAO,
  consultarManifesto,
  criarConferente,
  lerCompatibilidade,
  saidaDaCompatibilidade
} from './compatibilidade-raiz.mjs'
import { comConferenciaNaTrava, conferirCom } from './conferencia-raiz.mjs'
import { processarFilaEvalPersonalidade } from './executor-eval-personalidade.mjs'
import { casaDoOmni } from './memoria.mjs'
import { registrarTelemetriaAutocorrecao } from './telemetria-autocorrecao.mjs'
import { sincronizarAprendizadoOperacional } from './sincronizacao-aprendizado-operacional.mjs'
import { sincronizarMissoesDuraveis } from './sincronizacao-missoes-duraveis.mjs'
import { RESULTADOS_DA_COBERTURA, varrerAtividadesDoDia } from './varredura-diaria.mjs'
import { acquireLocalFileLock } from '../dist/adapters/local-json/node-local-file-lock.js'

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function fingerprintResultado(value) {
  try {
    return hash(JSON.stringify(value ?? null))
  } catch {
    return hash(`unserializable:${typeof value}`)
  }
}

function fingerprintErro(error) {
  const name = error instanceof Error ? error.name : typeof error
  const code = typeof error?.code === 'string' ? error.code : 'no-code'
  return hash(`${name}:${code}`)
}

// Código estável do Omni sai em claro (só o código, nunca a mensagem), para a recusa da telemetria
// dizer a causa sem expor texto bruto.
function codigoDaTelemetria(error) {
  return typeof error?.code === 'string' && /^OMNI_[A-Z0-9_]{1,60}$/.test(error.code)
    ? { telemetryErrorCode: error.code }
    : {}
}

async function withMaintenanceLock(casa, operation) {
  const held = await acquireLocalFileLock(join(casa, 'runs', 'self-repair-maintenance.lock'), {
    acquisitionTimeoutMs: 250,
    retryDelayMs: 25,
    staleLockMs: 120_000,
    heartbeatMs: 20_000,
    timeoutMessage: 'A manutencao do Omni ja esta em execucao.'
  })
  try {
    return await operation()
  } finally {
    await held.release()
  }
}

// EN5.12: a etapa da varredura diz o resultado da cobertura (completo, parcial, sem trabalho novo,
// indisponível ou fora do horário). Só o rótulo do contrato sai; nada do conteúdo.
function coberturaDaEtapa(stageId, resultado) {
  if (stageId !== 'daily-scan') return {}
  const rotulo = resultado?.result
  return RESULTADOS_DA_COBERTURA.includes(rotulo) || rotulo === 'not-due' ? { coverage: rotulo } : {}
}

function maintenanceDegradedOutput(error) {
  const errorFingerprint = fingerprintErro(error)
  return {
    suppressOutput: true,
    maintenance: 'rejected',
    maintenanceErrorFingerprint: errorFingerprint
  }
}

export async function tratarHookVarredura(input, env = process.env, deps = {}) {
  if (!['SessionStart', 'Stop'].includes(input?.hook_event_name)) return { suppressOutput: true }
  const casa = (deps.casaDoOmni ?? casaDoOmni)(env)
  const withinMaintenance = deps.withMaintenanceLock ?? withMaintenanceLock
  try {
    return await withinMaintenance(casa, async () => {
      const outcomes = []
      const stages = [
        {
          id: 'daily-scan',
          run: () => (deps.varrerAtividadesDoDia ?? varrerAtividadesDoDia)(casa, { automatic: true })
        },
        {
          id: 'system-audit',
          run: () => (deps.auditarSaudeSistema ?? auditarSaudeSistema)(casa, {
            repair: true,
            reconcile: false
          })
        },
        {
          id: 'personality-eval',
          run: () => (deps.processarFilaEvalPersonalidade ?? processarFilaEvalPersonalidade)({ casa })
        },
        {
          id: 'operational-release',
          run: () => (deps.processarReleasePendenteMelhoria ?? processarReleasePendenteMelhoria)(casa)
        },
        {
          // Saíram do caminho quente do UserPromptSubmit (N+1 ao broker/PG, ~23s somados); aqui
          // rodam off-turn e sob o lock de manutenção, que coalesce o enxame de sessões.
          id: 'durable-missions',
          run: () => (deps.sincronizarMissoesDuraveis ?? sincronizarMissoesDuraveis)(casa)
        },
        {
          id: 'operational-learning',
          run: () => (deps.sincronizarAprendizadoOperacional ?? sincronizarAprendizadoOperacional)(casa)
        }
      ]
      // EN1.7: manifesto consultado dentro da trava, antes de qualquer etapa. Etapa recusada diante da
      // raiz instalada não roda; migração recusada vale para tudo que abre banco. Nunca reinicia nada.
      const compatibilidade = deps.compatibilidade ?? await lerCompatibilidade(env)
      const manifesto = consultarManifesto(compatibilidade,
        [...stages.map((stage) => `varredura.${stage.id}`), OPERACAO_MIGRACAO])
      // EN4.1: o conferente leva a conferência inicial até a trava de cada efeito (etapa, migração,
      // commit, push, instalação). Se a instalada mudar no meio, o que não é seguro deixa de rodar.
      const conferente = criarConferente(compatibilidade, { env })
      const naRaiz = (operacao, run) => comConferenciaNaTrava(conferente, operacao, () =>
        manifesto.pode(OPERACAO_MIGRACAO) ? run() : comMigracaoRecusada('raiz-divergente', run))
      for (const stage of stages) {
        const operacao = `varredura.${stage.id}`
        if (!manifesto.pode(operacao)) continue
        // EN4.1: de novo, dentro da trava da manutenção, imediatamente antes da etapa.
        if (conferirCom(conferente, operacao, 'antes-da-etapa')) continue
        try {
          const resultado = await naRaiz(operacao, stage.run)
          outcomes.push({
            stage: stage.id,
            status: 'fulfilled',
            resultFingerprint: fingerprintResultado(resultado),
            ...coberturaDaEtapa(stage.id, resultado)
          })
        } catch (error) {
          outcomes.push({
            stage: stage.id,
            status: 'rejected',
            errorFingerprint: fingerprintErro(error)
          })
        }
      }
      let telemetryError = null
      try {
        await naRaiz('varredura.telemetria', () => (deps.registrarTelemetriaAutocorrecao ?? registrarTelemetriaAutocorrecao)(casa, {
          profile: 'maintenance',
          event: input.hook_event_name,
          stages: outcomes
        }))
      } catch (error) {
        telemetryError = error
      }
      const saidaCompatibilidade = await saidaDaCompatibilidade(manifesto, conferente, { casa, sessionId: input.session_id })
      if (!telemetryError) {
        return { suppressOutput: true, maintenance: 'completed', telemetry: 'persisted', stages: outcomes, ...saidaCompatibilidade }
      }
      return {
        ...maintenanceDegradedOutput(telemetryError),
        maintenance: 'completed-degraded',
        telemetry: 'rejected',
        telemetryErrorFingerprint: fingerprintErro(telemetryError),
        ...codigoDaTelemetria(telemetryError),
        stages: outcomes,
        ...saidaCompatibilidade
      }
    })
  } catch (error) {
    if (error?.name === 'LocalJsonLockTimeoutError') {
      return { suppressOutput: true, maintenance: 'coalesced-in-flight' }
    }
    return maintenanceDegradedOutput(error)
  }
}

async function entradaPadrao() {
  let conteudo = ''
  for await (const parte of process.stdin) conteudo += parte
  return conteudo.trim() ? JSON.parse(conteudo) : {}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.stdout.write(`${JSON.stringify(await tratarHookVarredura(await entradaPadrao()))}\n`)
  } catch (erro) {
    process.stderr.write(`Varredura diaria do Omni: ${fingerprintErro(erro)}\n`)
    process.stdout.write(`${JSON.stringify({ suppressOutput: true })}\n`)
  }
}
