import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createBuildTurnContext } from '../dist/application/build-turn-context/build-turn-context.js'
import { filtrarLicoesVetadasDoTurno } from './aprendizado-resultados.mjs'
import { lerAtalhos, registrarUsoAtalhos, selecionarAtalhosRelevantes } from './atalhos.mjs'
import { lerCicloOperacionalSemGravar } from './ciclo-operacional.mjs'
import { lerMemoria, registrarUsoMemorias } from './memoria.mjs'
import { lerPersistenciaContexto } from './persistencia-contexto.mjs'
import { lerPersonalidadeAtiva } from './personalidade.mjs'
import { ranquearMemorias } from './recuperacao.mjs'
import { comBancoDaCasa, registrarDegradacao } from './casa/banco.mjs'
import { listarMissoesAtivas } from './casa/loja-operacao.mjs'

const raiz = dirname(dirname(fileURLToPath(import.meta.url)))
const caminhos = {
  capabilityCatalog: join(raiz, 'contratos', 'capacidades', 'catalogo.json'),
  budgetPolicy: join(raiz, 'contratos', 'contexto', 'orcamento.json'),
  architecture: join(raiz, 'contratos', 'arquitetura', 'invariantes.json'),
  learnedRules: join(raiz, 'contratos', 'operacao', 'regras-aprendidas.json'),
  learnedProcedures: join(raiz, 'contratos', 'operacao', 'procedimentos-aprendidos.json')
}

async function lerJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

// G5 gate de recuperação: a memória confirmada que o turno ranqueia já sai sem a lição atribuída de entidade
// vetada ou rejeitada (a próxima ativação a retira da memória; até lá, o turno não a consome). Sem memória
// atribuída, nada além da memória é lido. Sem ler a decisão, as atribuídas ficam fora e a casa anota.
async function memoriaDoTurno(home) {
  const filtrada = await filtrarLicoesVetadasDoTurno(home, await lerMemoria(home))
  if (filtrada.error) registrarDegradacao(home, 'aprendizado.gate-recuperacao', filtrada.error)
  return filtrada.memory
}

const construirContexto = createBuildTurnContext({
  loadMemory: memoriaDoTurno,
  loadCapabilityCatalog: () => lerJson(caminhos.capabilityCatalog),
  loadPersonality: () => lerPersonalidadeAtiva({ pluginRoot: raiz }),
  loadBudgetPolicy: () => lerJson(caminhos.budgetPolicy),
  loadArchitecture: () => lerJson(caminhos.architecture),
  loadStructuredContext: lerPersistenciaContexto,
  // Ler não grava (EN3.2): o contexto do turno só lê o ciclo. Sem a trava, um gravador ocupado não soma
  // espera ao UserPromptSubmit (limite de 10 s do host) nem derruba a projeção da memória; o gravador troca
  // o arquivo inteiro por rename, então a leitura vê o ciclo anterior ou o novo, nunca meio.
  loadOperationalCycle: async (home) => {
    const { store: local } = await lerCicloOperacionalSemGravar(home)
    try {
      const missions = comBancoDaCasa(home, 'omni', (db) => listarMissoesAtivas(db))
      if (missions.length === 0) return local
      return { ...local, sessions: missions.map((mission) => ({ id: mission.id, state: mission.state, updatedAt: mission.updatedAt, objective: mission.objective, currentStep: typeof mission.payload.currentStep === 'string' ? mission.payload.currentStep : null })) }
    } catch (erro) {
      // Banco fora do ar não derruba o contexto: cai para o ciclo local e anota.
      registrarDegradacao(home, 'missoes.listar', erro)
      return local
    }
  },
  loadShortcuts: lerAtalhos,
  loadLearnedRules: () => lerJson(caminhos.learnedRules),
  loadLearnedProcedures: () => lerJson(caminhos.learnedProcedures),
  rankMemories: (confirmed, query) => ranquearMemorias(confirmed, query),
  selectShortcuts: (store, intent, query) => selecionarAtalhosRelevantes(store, intent, query),
  recordMemoryUsage: registrarUsoMemorias,
  recordShortcutUsage: registrarUsoAtalhos,
  shortHash: (value) => createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16),
  now: () => new Date()
})

export async function montarContexto(casa, options = {}) {
  return construirContexto(casa, options)
}
