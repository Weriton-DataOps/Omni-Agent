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
import { escoparContextoEstruturado, escoparContinuidadeDoTurno } from './percepcao/escopo.mjs'
import { sha256 } from './percepcao/privacidade.mjs'
import { identidadeDaMissaoViva } from './missao-projeto.mjs'
import { resolverProjeto } from './percepcao/projetos.mjs'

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

// EN5.3 (C4): o projeto atual do escopo é o ID do registro. O que o registro não resolve (caminho sem
// apelido, casa sem registro) fica null: o turno recebe só a própria sessão, nunca a recência global.
function projetoAtualDoTurno(projectId, registroProjetos) {
  if (!registroProjetos || typeof projectId !== 'string' || !projectId) return null
  const resolucao = resolverProjeto(registroProjetos, { id: projectId })
  return resolucao.estado === 'resolvido' ? resolucao.projetoId : null
}

// Ler não grava (EN3.2): o contexto do turno só lê o ciclo. Sem a trava, um gravador ocupado não soma
// espera ao UserPromptSubmit (limite de 10 s do host) nem derruba a projeção da memória; o gravador troca
// o arquivo inteiro por rename, então a leitura vê o ciclo anterior ou o novo, nunca meio.
// EN5.3 (C4, AC30): sessões e missões passam pelo escopo do turno (própria sessão ou projeto resolvido)
// antes de virar continuidade; o que é de outro projeto ou sem projeto conhecido fica de fora.
// EN5.5 (foco, portão do G5, caso b): com duas missões ou checkpoints do mesmo projeto, a retomada
// respeita a missão em foco, não a mais recente nem a de mais palavras em comum. Em foco = item da
// PRÓPRIA sessão (digital do id cru, como o escopo) no projeto do turno; turno sem projeto conhecido
// aceita o da própria sessão. O foco só ORDENA (build-turn-context.ts); quem decide o que é elegível
// continua sendo o escopo do C4. Nada sai do texto livre.
function focadoNoTurno(digitalDaSessao, projetoAtual, { sessionFingerprint, projectId }) {
  if (!digitalDaSessao || sessionFingerprint !== digitalDaSessao) return false
  return projetoAtual === null || projectId === projetoAtual
}

// EN5.5: ID da missão da própria sessão para o projeto do turno: a viva quando a sessão está nele (ou o
// turno não tem projeto conhecido, ou a sessão ainda não tem projeto); a estacionada quando a sessão está
// em outro projeto e já passou por este; nenhuma quando nunca passou.
function missaoEmFocoDaSessao(sessao, projetoAtual) {
  if (!sessao) return null
  if (projetoAtual === null || !sessao.projectId || sessao.projectId === projetoAtual) return identidadeDaMissaoViva(sessao).missionId
  const estacionada = sessao.parkedProjects?.[projetoAtual]
  return typeof estacionada?.missionId === 'string' && estacionada.missionId ? estacionada.missionId : null
}

async function carregarCicloDoTurno(home, { sessionId = null, projectId = null } = {}, registroProjetos = null, projetosSolicitados = []) {
  const { store: local } = await lerCicloOperacionalSemGravar(home)
  const escopo = { sessaoAtual: sessionId, projetoAtual: projetoAtualDoTurno(projectId, registroProjetos), projetosSolicitados }
  const digitalDaSessao = typeof sessionId === 'string' && sessionId ? sha256(sessionId) : null
  const sessoes = Array.isArray(local.sessions) ? local.sessions : []
  const soLocal = () => ({
    ...local,
    sessions: escoparContinuidadeDoTurno({ sessoes, missoes: [] }, escopo).sessoes
      .map((sessao) => ({ ...sessao, focused: focadoNoTurno(digitalDaSessao, escopo.projetoAtual, { sessionFingerprint: sessao.sessionFingerprint, projectId: sessao.projectId ?? null }) }))
  })
  try {
    const missions = comBancoDaCasa(home, 'omni', (db) => listarMissoesAtivas(db))
    if (missions.length === 0) return soLocal()
    const { missoes } = escoparContinuidadeDoTurno({ sessoes, missoes: missions }, escopo)
    // EN5.5: a missão em foco é a da própria sessão no projeto do turno, decidida pelo ciclo LOCAL e não
    // pelo lease do banco: o banco só aprende a retomada na varredura seguinte, e o contexto do turno é
    // montado antes de o evento do turno chegar ao ciclo. Por isso, no primeiro turno de volta a Alfa a
    // sessão local ainda está em Beta e a missão em foco é a estacionada de Alfa.
    const idEmFoco = missaoEmFocoDaSessao(sessoes.find((sessao) => digitalDaSessao !== null && sessao?.sessionFingerprint === digitalDaSessao), escopo.projetoAtual)
    const emFoco = (mission) => idEmFoco !== null && mission.id === idEmFoco
    return { ...local, sessions: missoes.map((mission) => ({ id: mission.id, state: mission.state, updatedAt: mission.updatedAt, objective: mission.objective, currentStep: typeof mission.payload.currentStep === 'string' ? mission.payload.currentStep : null, focused: emFoco(mission) })) }
  } catch (erro) {
    // Banco fora do ar não derruba o contexto: cai para o ciclo local e anota.
    registrarDegradacao(home, 'missoes.listar', erro)
    return soLocal()
  }
}

// EN5.3 (C4): checkpoints e backlog passam pelo mesmo escopo do ciclo (própria sessão ou projeto
// resolvido pelo registro) antes de chegar ao selectContinuity, que só ordena dentro do elegível.
// Checkpoint de outro projeto não entra, então também não força a rota deep.
async function carregarContextoEstruturadoDoTurno(home, { sessionId = null, projectId = null } = {}, registroProjetos = null, projetosSolicitados = []) {
  const store = await lerPersistenciaContexto(home)
  const escopo = { sessaoAtual: sessionId, projetoAtual: projetoAtualDoTurno(projectId, registroProjetos), projetosSolicitados }
  const { checkpoints, backlog } = escoparContextoEstruturado({ checkpoints: store.checkpoints, backlog: store.backlog }, escopo)
  // EN5.5 (foco): o checkpoint da própria sessão no projeto do turno vem marcado; o seletor o põe à frente.
  const digitalDaSessao = typeof sessionId === 'string' && sessionId ? sha256(sessionId) : null
  const marcados = checkpoints.map((checkpoint) => ({
    ...checkpoint,
    focused: focadoNoTurno(digitalDaSessao, escopo.projetoAtual, { sessionFingerprint: checkpoint?.sessionFingerprint, projectId: checkpoint?.projectId ?? null })
  }))
  return { ...store, checkpoints: marcados, backlog }
}

// G5 gate de recuperação: a memória confirmada que o turno ranqueia já sai sem a lição atribuída de entidade
// vetada ou rejeitada (a próxima ativação a retira da memória; até lá, o turno não a consome). Sem memória
// atribuída, nada além da memória é lido. Sem ler a decisão, as atribuídas ficam fora e a casa anota.
async function memoriaDoTurno(home) {
  const filtrada = await filtrarLicoesVetadasDoTurno(home, await lerMemoria(home))
  if (filtrada.error) registrarDegradacao(home, 'aprendizado.gate-recuperacao', filtrada.error)
  return filtrada.memory
}

const fontesFixas = {
  loadMemory: memoriaDoTurno,
  loadCapabilityCatalog: () => lerJson(caminhos.capabilityCatalog),
  loadPersonality: () => lerPersonalidadeAtiva({ pluginRoot: raiz }),
  loadBudgetPolicy: () => lerJson(caminhos.budgetPolicy),
  loadArchitecture: () => lerJson(caminhos.architecture),
  loadShortcuts: lerAtalhos,
  loadLearnedRules: () => lerJson(caminhos.learnedRules),
  loadLearnedProcedures: () => lerJson(caminhos.learnedProcedures),
  selectShortcuts: (store, intent, query) => selecionarAtalhosRelevantes(store, intent, query),
  recordMemoryUsage: registrarUsoMemorias,
  recordShortcutUsage: registrarUsoAtalhos,
  shortHash: (value) => createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16),
  now: () => new Date()
}

// O registro de projetos é do turno, não do processo: o queryFrom do TS só repassa intent, projectId,
// taskId e environmentId, então rankMemories e o ciclo o recebem por um fecho criado a cada chamada.
// EN5.3 (C4, comparação solicitada): canal EXPLÍCITO. options.projetosSolicitados (IDs do registro)
// é o único jeito de pedir outro projeto no turno; o que não for string não vazia nem ID do registro
// carregado é ignorado. Nada é derivado do texto do pedido: detectar intenção de comparar é roteamento
// (EN5.5). O hook não passa a lista.
function projetosSolicitadosValidos(lista, registroProjetos) {
  if (!Array.isArray(lista) || !Array.isArray(registroProjetos?.projetos)) return []
  const ids = new Set(registroProjetos.projetos.map((projeto) => projeto?.id))
  return [...new Set(lista.filter((id) => typeof id === 'string' && id && ids.has(id)))]
}

export async function montarContexto(casa, options = {}) {
  const registroProjetos = options.registroProjetos ?? null
  const projetosSolicitados = projetosSolicitadosValidos(options.projetosSolicitados, registroProjetos)
  const construirContexto = createBuildTurnContext({
    ...fontesFixas,
    loadStructuredContext: (home, opcoes) => carregarContextoEstruturadoDoTurno(home, opcoes, registroProjetos, projetosSolicitados),
    loadOperationalCycle: (home, opcoes) => carregarCicloDoTurno(home, opcoes, registroProjetos, projetosSolicitados),
    rankMemories: (confirmed, query) => ranquearMemorias(confirmed, { ...query, registroProjetos })
  })
  return construirContexto(casa, options)
}
