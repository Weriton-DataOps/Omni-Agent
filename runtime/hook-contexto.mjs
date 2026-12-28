import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ClaudeActivationStore } from '../dist/adapters/claude/activation-store.js'
import {
  isOmniActivationCommand,
  isPrimaryClaudeScope,
  parseClaudeHookInput
} from '../dist/adapters/claude/host-input.js'
import {
  buildActivationContext,
  buildCompactEventContext,
  buildHookTurnContext,
  EVIDENCE_BOUNDARY_RULE,
  limitLegacyAdditionalContext,
  renderLegacyAdditionalContext
} from '../dist/application/build-turn-context/build-hook-context.js'
import { DEFAULT_INLINE_CONTEXT_BUDGET } from '../dist/core/context/context-block.js'
import {
  renderCompactPersonalityAnchor,
  renderPersistentPersonalityDirection,
  renderTurnPersonalityAdjustment
} from '../dist/core/personality/personality.js'
import { montarContexto, regrasGlobaisDoDono } from './contexto.mjs'
import { citacoesDeMissao } from './missao-projeto.mjs'
import { falaDoDono, fronteiraWhatsappDoProcesso, textoEhNaoDono } from './percepcao/origem.mjs'
import {
  ativacaoJaEmitidaNoPrompt,
  EVENTOS_DA_ATIVACAO,
  gravarRegistroDoTurno,
  idDaAtivacao,
  identidadeDoTurnoOuNada,
  memoriasAplicadas,
  promptDoHost
} from './compositor-turno.mjs'
import { contextoFluxosOvercore } from './overcore-task-flow.mjs'
import { casaDoOmni } from './memoria.mjs'
import { registrarDegradacao } from './casa/banco.mjs'
import { classeDaFalhaDeComponente, ehClasseFalha } from './fundacao/escada-evidencia.mjs'
import { maquinaDoContrato } from './percepcao/normalizar.mjs'
import { citacoesDeProjeto, leitorDoRegistroProjetos, resolverProjeto } from './percepcao/projetos.mjs'
import { ocorrenciaDoPrompt, processarExperiencia } from './pipeline-memoria.mjs'
import { lerPersonalidadeAtiva } from './personalidade.mjs'
import { resumirFeedbackPersonalidade } from './feedback-personalidade.mjs'
import { recibosAtivos, resumoParaRadar } from './recibos-evolucao.mjs'
import {
  observarFerramenta,
  observarParada,
  observarPrompt,
  observarRecusaDePermissao
} from './observador.mjs'
import { observarEvento } from './ciclo-operacional.mjs'
import { registrarCoberturaAoVivo } from './varredura-diaria.mjs'
import {
  exigirInicioDespachoAntesDaParada
} from './automacao-falhas.mjs'
import { exigirInicioDespachoMelhoriaAntesDaParada, ativarAprendizadosOperacionais } from './automacao-melhorias.mjs'
import {
  adaptarFimSubagenteClaude,
  adaptarInicioSubagenteClaude,
  contextoProximaAutomacaoClaude,
  enriquecerEventoFerramentaClaude,
  registrarAcaoSubagenteClaude
} from './adaptador-claude-delegacao.mjs'
import { consumirContextoAuditoriaSistema } from './auditoria-sistema.mjs'
import {
  abrirTurnoAuditoria,
  auditarParada,
  encerrarSessaoAuditoria,
  registrarAcaoAuditoria,
  registrarConclusaoTarefaAuditoria,
} from './auditoria-autocorrecao.mjs'

const raiz = dirname(dirname(fileURLToPath(import.meta.url)))

export {
  avisoDegradacao as avisoDeDegradacao,
  saidaDaParada,
  limitLegacyAdditionalContext as limitarContextoAdicional,
  renderLegacyAdditionalContext as contextoAdicional
}

function saidaVazia() {
  return { suppressOutput: true }
}

// Parada: repassa o bloqueio só quando a auditoria, no modo "block" do contrato, decidiu bloquear no Stop.
// Falha da auditoria, "advise", "in-progress" ou StopFailure devolvem a parada vazia (consultiva).
function saidaDaParada(input, auditoria) {
  const resultado = auditoria?.status === 'fulfilled' ? auditoria.value : null
  if (input?.hook_event_name !== 'Stop' || resultado?.decision !== 'block' || !resultado.reason) return saidaVazia()
  return { decision: 'block', reason: resultado.reason }
}

/**
 * Gira a janela de exemplos de voz por evento. Determinística para o mesmo
 * evento (o hook pode repetir) e diferente entre turnos, para que a amostra não
 * vire um bloco fixo que o modelo passa a ignorar.
 */
function sementeDaGaleria(input) {
  return [
    input?.session_id ?? '',
    input?.tool_use_id ?? '',
    typeof input?.prompt === 'string' ? input.prompt.slice(0, 120) : ''
  ].join('|')
}

function mensagemDoErro(erro) {
  const nome = typeof erro?.name === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(erro.name)
    ? erro.name
    : 'Error'
  const codigo = typeof erro?.code === 'string' && /^[A-Z0-9_-]{1,40}$/.test(erro.code)
    ? erro.code
    : null
  return codigo ? `${nome}/${codigo}` : nome
}

// P7 (EN5.3): a falha do componente fica no aviso do turno e também em degradacoes.jsonl da casa, para
// o diagnóstico ver depois. O log leva só a classe e o código do erro (mensagemDoErro), nunca a mensagem
// crua: ela pode trazer caminho, trecho de memória ou do pedido.
// EN5.15 (Q12, 84): a classe da causa sai do erro original (tipo e código), aqui, antes de virar texto;
// vai no aviso e na linha do registro. "Error" sozinho, sem classe, não sai mais.
async function tentarComponente(casa, nome, executar, falhas) {
  try {
    return await executar()
  } catch (erro) {
    const mensagem = mensagemDoErro(erro)
    const classe = classeDaFalhaDeComponente(erro)
    falhas.push({ nome, mensagem: mensagem || 'falha sem mensagem', classe })
    registrarDegradacao(casa, `hook.${nome}`, {
      code: typeof erro?.code === 'string' && /^[A-Z0-9_-]{1,40}$/.test(erro.code) ? erro.code : null,
      message: mensagem,
      classe
    })
    return null
  }
}

// Q23: a mesma causa (componente, classe e motivo) aparece uma vez no aviso do evento; causas diferentes
// do mesmo componente continuam todas. Falha sem classe (a ativação, em TS) ganha a da regra.
// EN5.15 (Q11, C1): no subagente o aviso é neutro. Mantém o alerta (marcador e componentes) e a
// fronteira de autoridade, que já vai no texto do SubagentStart, mas não leva regra de persona nem de
// autonomia do dono: evento de subagente nunca herda a personalidade do pai.
function avisoDegradacao(falhas, { subagente = false } = {}) {
  if (falhas.length === 0) return null
  const unicas = new Map()
  for (const { nome, mensagem, classe } of falhas) {
    const classeDecidida = ehClasseFalha(classe) ? classe : classeDaFalhaDeComponente(mensagem)
    const chave = `${nome}\u0000${classeDecidida}\u0000${mensagem}`
    if (!unicas.has(chave)) unicas.set(chave, { nome, mensagem, classe: classeDecidida })
  }
  const detalhes = [...unicas.values()]
    .sort((a, b) => a.nome.localeCompare(b.nome))
    .map(({ nome, mensagem, classe }) => `${nome}: ${mensagem} (classe ${classe})`)
    .join(' | ')
  if (subagente) {
    return [
      'ESTADO DE CONTEXTO: DEGRADADO.',
      `Componentes que falharam neste evento: ${detalhes}`,
      'Não invente o contexto ausente.'
    ].join(' ')
  }
  return [
    'ESTADO DE CONTEXTO: DEGRADADO.',
    'A personalidade do Omni permanece ativa; não volte ao assistente genérico.',
    `Componentes que falharam neste evento: ${detalhes}`,
    'Não invente o contexto ausente. Tente a recuperação segura dentro da autoridade atual e não transfira manutenção ao proprietário.',
    'Só exponha uma limitação se ela bloquear o pedido por falta de nova autoridade, dado indispensável ou decisão material; nesse caso, faça uma única pergunta contextual.'
  ].join(' ')
}

// O `delivered` só vale para o briefing que entrou no texto final: o compositor pode tirá-lo
// inteiro quando não cabe (EN1.2). Saiu: nada de entrega e a contagem do briefing volta.
// Entrou mas a confirmação falhou: remonta sem ele, para visível e registrado não divergirem.
async function montarComEntrega(casa, montar, automacao, idDoBloco, falhas) {
  const montagem = montar(automacao?.context ?? null)
  const entrega = automacao?.entrega
  if (!entrega) return montagem
  if (!montagem.included.includes(idDoBloco)) {
    const devolvida = await tentarComponente(casa, 'adaptador-claude-entrega', () => entrega.devolver(), falhas)
    return devolvida === null ? montar(automacao.context) : montagem
  }
  const confirmada = await tentarComponente(
    casa,
    'adaptador-claude-entrega',
    async () => { await entrega.confirmar(); return true },
    falhas
  )
  return confirmada ? montagem : montar(null)
}

function saidaComContexto(hookEventName, additionalContext, metadata = null) {
  const text = String(additionalContext ?? '')
  if (text.length > DEFAULT_INLINE_CONTEXT_BUDGET) {
    throw new Error(`Contexto do hook excedeu o orçamento block-aware de ${DEFAULT_INLINE_CONTEXT_BUDGET} caracteres.`)
  }
  return {
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName,
      additionalContext: text,
      ...(metadata ? { omniMetadata: metadata } : {})
    }
  }
}

const IMMEDIATE_OWNER_CORRECTIONS = Object.freeze({
  'prompt-not-visible': 'O Omni torna o briefing visível no destino e confirma o recebimento sem pedir ao proprietário que faça essa ponte.',
  'task-not-started': 'O Omni inicia e acompanha o trabalho já autorizado, em vez de devolver a execução ao proprietário.',
  'wrong-role': 'O Omni encaminha a execução ao worker adequado e mantém a conversa central responsável pelo resultado.',
  'premature-refusal': 'O Omni investiga as capacidades disponíveis, age e só faz uma pergunta se faltar nova autoridade, dado indispensável ou decisão material.',
  'request-unfaithful': 'O Omni compara o pedido atual com a ação e corrige a divergência neste mesmo turno.',
  'learning-not-recorded': 'O Omni registra a correção observada e aplica o ajuste seguro imediatamente, sem aguardar uma nova reclamação.'
})

function contextoCorrecaoImediata(correctionIds) {
  const routes = [...new Set((correctionIds ?? [])
    .map((id) => IMMEDIATE_OWNER_CORRECTIONS[id])
    .filter(Boolean))]
  if (routes.length === 0) return null
  return [
    'CORREÇÃO OPERACIONAL EXPLÍCITA DO PROPRIETÁRIO PARA ESTE TURNO:',
    ...routes.map((route) => `- ${route}`),
    'Aplique agora sem anunciar o mecanismo e sem transformar a correção em instruções para o proprietário.'
  ].join('\n')
}

async function motivoDeBloqueioComPersonalidade(casa, motivo) {
  const falhas = []
  const persona = await tentarComponente(
    casa,
    'personalidade',
    () => lerPersonalidadeAtiva({ pluginRoot: raiz }),
    falhas
  )
  return [
    '<omni-autocorrecao-interna>',
    'BLOQUEIO OPERACIONAL INTERNO: este motivo orienta a próxima ação do Omni e nunca deve ser repetido como ordem ou checklist para o proprietário.',
    motivo,
    '',
    'O Omni deve assumir a correção coberta pela autoridade existente, usar as ferramentas e verificar o resultado antes de encerrar.',
    'Só faça uma pergunta se faltar nova autoridade, dado indispensável ou decisão material; nunca mande o proprietário executar comandos, abrir ferramentas ou cumprir etapas operacionais.',
    'Ao corrigir antes de parar, preserve a voz do Omni; autocorreção não vira memorando corporativo.',
    renderCompactPersonalityAnchor(persona, avisoDegradacao(falhas)),
    '</omni-autocorrecao-interna>'
  ].join('\n')
}

export async function tratarHook(input, env = process.env, { contextOnly = false, executorAvailable = true } = {}) {
  const parsedInput = parseClaudeHookInput(input)
  if (!parsedInput.ok) return saidaVazia()
  input = parsedInput.value

  const casa = casaDoOmni(env)
  const activationStore = new ClaudeActivationStore(casa, env)

  if (input.hook_event_name === 'SessionEnd') {
    if ((await activationStore.isSessionActive(input)).ativa) {
      await Promise.all([
        observarEvento(casa, {
          eventType: 'session-end',
          sessionId: input.session_id,
          evidenceId: `session-end:${input.session_id}:${input.reason ?? 'other'}`,
          cwd: input.cwd,
          status: 'closed',
          summary: `Sessao encerrada: ${input.reason ?? 'other'}`
        }),
        encerrarSessaoAuditoria(casa, input)
      ])
    }
    return saidaVazia()
  }

  if (input.hook_event_name === 'SessionStart') {
    let estadoSessao = await activationStore.isSessionActive(input)
    let ativadaPeloEscopo = false
    if (
      !estadoSessao.ativa &&
      (input.source === 'resume' || input.source === 'compact') &&
      await activationStore.transcriptConfirmsActivation(input)
    ) {
      const recuperacao = await activationStore.activate(input, { persistScope: true })
      estadoSessao = {
        ativa: true,
        falhas: [...estadoSessao.falhas, ...recuperacao.falhas]
      }
    }
    if (!estadoSessao.ativa) {
      const escopo = await activationStore.isScopeActive(input)
      if (escopo.ativa) {
        const recuperacao = await activationStore.activate(input)
        estadoSessao = {
          ativa: true,
          falhas: [...estadoSessao.falhas, ...escopo.falhas, ...recuperacao.falhas]
        }
        ativadaPeloEscopo = true
      }
    }
    if (!estadoSessao.ativa) return saidaVazia()
    if (!ativadaPeloEscopo) {
      estadoSessao.falhas.push(...await activationStore.persistActiveSessionScope(input))
    }
    const falhas = [...estadoSessao.falhas]
    const [persona, feedback] = await Promise.all([
      tentarComponente(
        casa,
        'personalidade',
        () => lerPersonalidadeAtiva({ pluginRoot: raiz }),
        falhas
      ),
      tentarComponente(
        casa,
        'feedback-personalidade',
        () => resumirFeedbackPersonalidade(casa),
        falhas
      )
    ])
    const recibos = await tentarComponente(casa, 'recibos-evolucao', () => recibosAtivos(casa), falhas)
    // G6: as regras globais que o dono declarou valem em qualquer projeto desde o início da sessão, sem
    // depender de uma palavra em comum com o pedido. Leitura pura (nada de uso nem de gravação na memória).
    const regras = await tentarComponente(casa, 'regras-globais', () => regrasGlobaisDoDono(casa, { env }), falhas)
    const modo = ativadaPeloEscopo
      ? 'activate'
      : input.source === 'compact' ? 'compact' : 'resume'
    // EN5.1: o SessionStart que entrega contexto é turno do compositor: hash e registro no omni.db.
    // Retrovisor de autoevolução (recibo-com-veto): o radar entra no fim, mas nunca derruba a
    // personalidade; se não couber, o compositor o deixa de fora em silêncio.
    const montagem = buildActivationContext({
      persona,
      mode: modo,
      degradation: avisoDegradacao(falhas),
      persistentDirection: renderPersistentPersonalityDirection(feedback),
      ownerRules: regras?.texto || null,
      injected: regras?.injetados ?? [],
      radar: resumoParaRadar(recibos ?? []),
      record: await identidadeDoTurnoOuNada(casa, { evento: `session-start-${modo}`, sessao: input.session_id }, env)
    })
    gravarRegistroDoTurno(casa, montagem.registroDoTurno, env)
    return saidaComContexto('SessionStart', montagem.text)
  }

  if (isOmniActivationCommand(input)) {
    const persistirEscopo = ['UserPromptSubmit', 'UserPromptExpansion'].includes(input.hook_event_name)
    const ativacao = await activationStore.activate(input, { persistScope: persistirEscopo })
    // C30: uma ativação por prompt. O marcador da sessão é gravado acima em todo evento (nada muda no
    // estado); só o texto não se repete quando outro evento do mesmo prompt já o entregou.
    const promptDoTurno = promptDoHost(input)
    if (ativacaoJaEmitidaNoPrompt(casa, promptDoTurno, input.session_id, env)) return saidaVazia()
    const falhas = [...ativacao.falhas]
    const [persona, feedback] = await Promise.all([
      tentarComponente(
        casa,
        'personalidade',
        () => lerPersonalidadeAtiva({ pluginRoot: raiz }),
        falhas
      ),
      tentarComponente(
        casa,
        'feedback-personalidade',
        () => resumirFeedbackPersonalidade(casa),
        falhas
      )
    ])
    // EN5.1: a ativação digitada é um turno (UserPromptSubmit) e grava registro. C30: com o prompt_id do
    // host, quem entregar a ativação primeiro no prompt (o prompt, a expansão ou o PreToolUse da Skill)
    // grava o registro com o prompt_id no id do evento; é ele que deduplica os outros eventos do prompt.
    const gravaRegistro = input.hook_event_name === 'UserPromptSubmit' || promptDoTurno !== null
    const montagem = buildActivationContext({
      persona,
      mode: 'activate',
      degradation: avisoDegradacao(falhas),
      persistentDirection: renderPersistentPersonalityDirection(feedback),
      record: gravaRegistro
        ? await identidadeDoTurnoOuNada(casa, { evento: EVENTOS_DA_ATIVACAO[input.hook_event_name], sessao: input.session_id, idDoEvento: idDaAtivacao(input.session_id, promptDoTurno) }, env)
        : null
    })
    if (gravaRegistro) gravarRegistroDoTurno(casa, montagem.registroDoTurno, env)
    return saidaComContexto(input.hook_event_name, montagem.text)
  }

  // O ciclo do executor e autenticado pela delegacao correlacionada ao
  // fingerprint da sessao. O adaptador roda sem consultar o marcador de
  // ativacao, pois eventos de subagente nunca herdam a personalidade do pai;
  // o marcador do pai so decide se ha texto a injetar (P9).
  if (input.hook_event_name === 'SubagentStart') {
    const falhas = []
    const inicio = await tentarComponente(
      casa,
      'adaptador-claude-delegacao-inicio',
      () => adaptarInicioSubagenteClaude(casa, input),
      falhas
    )
    // P9 (C1): o texto do SubagentStart só existe dentro de sessão ativada do Omni. A sessão do pai é lida
    // pela visão primária do mesmo session_id (só leitura, como o turno não interativo lá embaixo): o
    // marcador nunca vale para o subagente, mas diz se o pai é uma sessão do Omni. Sessão comum: 0 caractere.
    // O adaptador acima roda antes e do mesmo jeito, para o início do executor seguir correlacionado.
    const sessaoDoPai = { ...input, agent_id: undefined, agent_type: undefined, subagent_id: undefined, delegation_id: undefined }
    const paiAtivado = (await tentarComponente(casa, 'estado-sessao-pai', () => activationStore.isSessionActive(sessaoDoPai), falhas))?.ativa === true
    if (!paiAtivado) return saidaVazia()
    // P9 (C1): subagente comum (o adaptador provou que ele não é o executor de um despacho: sem agent_id,
    // ou transcrito sem o vínculo do briefing) recebe só a fronteira de evidência. Nada de aviso
    // DEGRADADO, persona, autonomia nem instrução de formato. O sinal de despacho pendente que um início
    // sem vínculo deixa (EN5.15, Q11: classe contexto) vai para degradacoes.jsonl, para o diagnóstico: o
    // adaptador não lança quando o início não correlaciona, e sem esse registro o job de falha ou melhoria
    // ficaria preso em "queued" sem nenhum sinal.
    if (inicio && ['ignored', 'uncorrelated'].includes(inicio.result)) {
      if (inicio.jobEsperando !== false) {
        registrarDegradacao(casa, 'hook.adaptador-claude-delegacao-inicio', {
          code: null,
          message: `inicio nao correlacionado a uma delegacao viva (${inicio.result}); a automacao de falha ou melhoria pendente pode nunca confirmar execucao real.`,
          classe: 'contexto'
        })
      }
      return saidaComContexto('SubagentStart', EVIDENCE_BOUNDARY_RULE)
    }
    // Executor (início correlacionado, adiado à espera do transcrito ou de delegação já terminada) ou
    // adaptador que falhou e não sabe dizer: segue o texto do executor, com o aviso neutro se degradou.
    // EN5.15 (Q11, 84): delegação terminal (ignored-stale) também é aviso, classe contexto.
    if (inicio?.result === 'ignored-stale') {
      falhas.push({
        nome: 'adaptador-claude-delegacao-inicio',
        mensagem: `inicio nao correlacionado a uma delegacao viva (${inicio.result}); a automacao de falha ou melhoria pendente pode nunca confirmar execucao real.`,
        classe: 'contexto'
      })
    }
    const degradation = avisoDegradacao(falhas, { subagente: true })
    // EN2.2: o subagente não recebe ordem fixa de autonomia (critério 10 do 01). Recebe a mesma
    // fronteira do turno do dono: o que ele traz é evidência e cada efeito consulta o avaliador.
    return saidaComContexto(
      'SubagentStart',
      [
        EVIDENCE_BOUNDARY_RULE,
        'Mantenha o pedido completo visivel nesta sessao e devolva resultado, verificacao com evidencias verificaveis e pendencias reais.',
        // O proprietario acompanha a narracao do executor na tela.
        'Escreva em português tudo o que o proprietário vê: mensagens de progresso, descrições de comandos, resumos e relatório final.',
        ...(degradation ? [degradation] : [])
      ].join(' ')
    )
  }

  if (input.hook_event_name === 'SubagentStop') {
    const falhas = []
    await tentarComponente(
      casa,
      'adaptador-claude-delegacao-relato',
      () => adaptarFimSubagenteClaude(casa, input),
      falhas
    )
    return saidaVazia()
  }

  // Ferramenta usada por executor delegado: o marcador de ativacao nunca vale
  // para subagente, mas a delegacao correlacionada autentica o registro.
  if (
    (input.hook_event_name === 'PostToolUse' || input.hook_event_name === 'PostToolUseFailure') &&
    !isPrimaryClaudeScope(input)
  ) {
    const falhas = []
    await tentarComponente(
      casa,
      'auditoria-acao-delegada',
      () => registrarAcaoSubagenteClaude(casa, input),
      falhas
    )
    return saidaVazia()
  }

  // Uma automação não-interativa chega como UserPromptSubmit marcado com agent_id/agent_type para
  // pedir despacho FORA do turno do dono — o árbitro lá embaixo lê exatamente esses campos como
  // interactiveOwnerSession=false. Ela roda DENTRO da sessão que o dono já ativou (mesmo session_id);
  // não é subagente de verdade, que já foi tratado e retornou acima (284-336). isPrimaryClaudeScope()
  // zera o marcador de sessão quando há campo de agente, então a VIVACIDADE é resolvida pela visão
  // primária do MESMO session_id — só na LEITURA (isSessionActive). As escritas ficam em `input`: um
  // turno etiquetado NUNCA persiste escopo de cwd (invariante "ativação por cwd é só de sessão
  // principal"). E lá no fim o portão de emissão garante que esse turno só devolve contexto quando há
  // despacho; senão saidaVazia, pra não herdar a personalidade do dono (mesma regra do subagente, 282).
  // Sidechain fica DE FORA: é conversa lateral exploratória, não a automação, e segue abortando antes.
  const turnoNaoInterativo = input.hook_event_name === 'UserPromptSubmit'
    && input.isSidechain !== true && input.is_sidechain !== true
    && ['agent_id', 'agent_type', 'subagent_id', 'delegation_id'].some(
      (campo) => typeof input[campo] === 'string' && input[campo].trim()
    )
  const entradaDaSessao = turnoNaoInterativo
    ? { ...input, agent_id: undefined, agent_type: undefined, subagent_id: undefined, delegation_id: undefined }
    : input
  let estadoSessao = await activationStore.isSessionActive(entradaDaSessao)
  if (!estadoSessao.ativa && input.hook_event_name === 'UserPromptSubmit') {
    const escopo = await activationStore.isScopeActive(input)
    if (escopo.ativa) {
      const recuperacao = await activationStore.activate(input)
      estadoSessao = {
        ativa: true,
        falhas: [...estadoSessao.falhas, ...escopo.falhas, ...recuperacao.falhas]
      }
    }
  }
  if (!estadoSessao.ativa) {
    return saidaVazia()
  }
  if (input.hook_event_name === 'UserPromptSubmit') {
    estadoSessao.falhas.push(...await activationStore.persistActiveSessionScope(input))
  }

  // EN5.10 (V28): a recusa de permissão do host vira item da fila, com o motivo, e nunca pede nova
  // tentativa: a saída é vazia, sem hookSpecificOutput.retry. Nada de persona, feedback nem registro.
  if (input.hook_event_name === 'PermissionDenied') {
    const falhas = [...estadoSessao.falhas]
    await tentarComponente(casa, 'observador-recusa', () => observarRecusaDePermissao(casa, input), falhas)
    return saidaVazia()
  }

  if (input.hook_event_name === 'PostToolUse' || input.hook_event_name === 'PostToolUseFailure') {
    const falhas = [...estadoSessao.falhas]
    const eventoFerramenta = enriquecerEventoFerramentaClaude(input)
    // Efeitos colaterais primeiro (observar a ferramenta, auditoria da ação, cobertura ao vivo): rodam em
    // todo PostToolUse, com ou sem saída.
    const [observacao] = await Promise.all([
      tentarComponente(casa, 'observador-ferramenta', () => observarFerramenta(casa, eventoFerramenta), falhas),
      tentarComponente(casa, 'auditoria-acao', () => registrarAcaoAuditoria(casa, input), falhas),
      tentarComponente(
        casa,
        'cobertura-ao-vivo',
        () => registrarCoberturaAoVivo(casa, { toolUseId: input.tool_use_id }),
        falhas
      )
    ])
    let arbitration = null
    if (!input.agent_id && !input.subagent_id && !input.agent_type &&
        (input.hook_event_name === 'PostToolUse' || observacao?.failure?.result === 'candidate')) {
      arbitration = await tentarComponente(
        casa,
        'arbitro-automacoes',
        () => contextoProximaAutomacaoClaude(casa, {
          sessionId: input.session_id,
          hookEventName: input.hook_event_name,
          onlyIfIdle: input.hook_event_name === 'PostToolUse',
          interactiveOwnerSession: true,
          entregaAposMontagem: true
        }),
        falhas
      )
    }
    const automacao = arbitration?.context ?? null
    // Economia de contexto (token): o eco da âncora saía em TODA tool call e ficava gravado
    // na transcrição para sempre (~1,6 KB por chamada). A âncora fixa já reancora no
    // SessionStart, inclusive após compactação, então aqui o PostToolUse só fala quando há
    // sinal NOVO — uma automação pendente (ex.: failure-dispatch) ou um componente degradado.
    // Os efeitos colaterais (observar ferramenta, auditoria, cobertura) já rodaram acima.
    // EN5.1 · Portão da saída vazia ANTES de qualquer leitura cara: a rota tranquila não lê persona nem
    // feedback e não abre registro por turno (PostToolUse não é turno). Toda costura de leitura que só
    // serve à saída (a porta de percepção do EN5.3 incluída) entra DEPOIS desta linha.
    if (!automacao && falhas.length === 0) return saidaVazia()
    const [persona, feedback] = await Promise.all([
      tentarComponente(
        casa,
        'personalidade',
        () => lerPersonalidadeAtiva({ pluginRoot: raiz }),
        falhas
      ),
      tentarComponente(casa, 'feedback-personalidade', () => resumirFeedbackPersonalidade(casa), falhas)
    ])
    const montagem = await montarComEntrega(casa, (automation) => buildCompactEventContext({
      persona,
      persistentDirection: renderPersistentPersonalityDirection(feedback),
      gallerySeed: input.tool_use_id ?? input.session_id,
      degradation: avisoDegradacao(falhas),
      automation
    }), arbitration, 'event:automation', falhas)
    return saidaComContexto(input.hook_event_name, montagem.text)
  }

  // Auto-correcao proativa e auditoria de parada sao CONSULTIVAS para a sessao
  // do proprietario: registram estado e aprendizado, mas nunca bloqueiam a
  // parada. O despacho de correcao acontece por rota propria, sem sequestrar a
  // conversa do dono. (owner-stop-nao-bloqueia)
  // EN5.15 (Q13): o modo vem do contrato (stopGate.mode). Em "advise", o acordado, a auditoria devolve
  // decision "advise" e a parada sai vazia; só o modo "block", decisão do dono, segura a parada, e só no
  // Stop, nunca no StopFailure. Contrato, registro (stopAdvicesIssued × stopBlocksIssued) e hook dizem o mesmo.
  if (input.hook_event_name === 'Stop' || input.hook_event_name === 'StopFailure') {
    const [, , auditoriaParada] = await Promise.allSettled([
      exigirInicioDespachoAntesDaParada(casa, { sessionId: input.session_id, stopHookActive: input.stop_hook_active === true }),
      exigirInicioDespachoMelhoriaAntesDaParada(casa, { sessionId: input.session_id, stopHookActive: input.stop_hook_active === true }),
      auditarParada(casa, input),
      observarParada(casa, input)
    ])
    return saidaDaParada(input, auditoriaParada)
  }

  if (input.hook_event_name === 'TaskCompleted') {
    await Promise.all([
      observarEvento(casa, {
        eventType: 'task-complete',
        sessionId: input.session_id,
        evidenceId: input.task_id ?? `${input.session_id}:${input.task_subject ?? 'task'}`,
        cwd: input.cwd,
        status: 'completed',
        summary: input.task_subject ?? input.task_description ?? 'Tarefa concluida'
      }),
      registrarConclusaoTarefaAuditoria(casa, input)
    ])
    return saidaVazia()
  }

  if (input.hook_event_name !== 'UserPromptSubmit') return saidaVazia()

  const intencao = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!intencao) return saidaVazia()

  const falhas = [...estadoSessao.falhas]
  const [experiencia, observacaoPrompt, auditoria] = contextOnly ? [] : await Promise.all([
    tentarComponente(casa, 'memoria-experiencia', () => processarExperiencia(casa, intencao, {
      // EN5.4 (04·M1, r3): a identidade do evento é o prompt_id do host, quando ele vem.
      ocorrencia: ocorrenciaDoPrompt(input.session_id, intencao, input.prompt_id),
      // EN5.4 (04·M5, M6): o escopo de projeto na escrita sai do mesmo registro (leitor em cache) do turno;
      // a sessão dá o escopo do que vale só para ela, no projeto do turno (cwd desta máquina).
      sessionId: typeof input.session_id === 'string' ? input.session_id : undefined,
      cwd: typeof input.cwd === 'string' ? input.cwd : undefined,
      maquina: maquinaDoContrato(),
      lerRegistroProjetos: leitorDoRegistroProjetos(casa)
    }), falhas),
    tentarComponente(casa, 'observador-prompt', () => observarPrompt(casa, input), falhas),
    tentarComponente(casa, 'auditoria-turno', () => abrirTurnoAuditoria(casa, input), falhas)
  ])
  if (!contextOnly) await tentarComponente(casa, 'aprendizado-operacional', () => ativarAprendizadosOperacionais(casa), falhas)
  // Replicação durável de missões e aprendizado operacional saiu daqui: eram ~23s de N+1 ao
  // broker/PG no caminho quente de cada UserPromptSubmit (decapitados pelo timeout de 10s do hook).
  // Agora rodam na hook-varredura (async, SessionStart/Stop), sob lock que coalesce o enxame.
  if (observacaoPrompt?.observationFailure?.result === 'failed') {
    falhas.push({
      nome: 'observador-prompt-operacional',
      mensagem: observacaoPrompt.observationFailure.error ?? 'Error'
    })
  }
  if (!contextOnly) await tentarComponente(
    casa,
    'cobertura-ao-vivo',
    () => registrarCoberturaAoVivo(casa, {
      sessionId: input.session_id,
      prompt: intencao
    }),
    falhas
  )
  // EN5.3 (C4, P5): o projeto do turno sai do registro da casa, pelo cwd desta máquina, só aqui, depois
  // do portão do prompt vazio. O leitor é o mesmo, em cache por processo, que a porta de percepção do
  // observador já usou neste evento: 1 stat a mais, nenhuma releitura. Registro ilegível degrada o
  // turno (aviso e degradacoes.jsonl) e o turno segue com o cwd, como antes do registro.
  const cwd = typeof input.cwd === 'string' ? input.cwd : undefined
  const percepcaoDoProjeto = cwd === undefined ? null : await tentarComponente(
    casa,
    'percepcao-projeto',
    async () => {
      const registro = await leitorDoRegistroProjetos(casa)()
      return { registro, resolucao: resolverProjeto(registro, { caminho: cwd, maquina: maquinaDoContrato() }) }
    },
    falhas
  )
  const projetoDoTurno = percepcaoDoProjeto?.resolucao?.estado === 'resolvido' ? percepcaoDoProjeto.resolucao.projetoId : null
  // EN5.5b (comparação explícita entre projetos): só a fala do dono cita, e só pelo ID exato do registro; o
  // montador valida contra o registro carregado (projetosSolicitadosValidos). É consulta: o projeto pedido
  // entra no contexto do turno, sem mudar o projeto da sessão nem transferir lease de nada.
  // EN5.5c (revisão da Trama, b): o ID só vale com intenção explícita de consulta ou comparação na oração;
  // mera citação e negação ("não consulte projeto-beta") não trazem o projeto (citacoesDeProjeto).
  const falaDoDonoNoTurno = textoEhNaoDono(intencao, { fronteiraWhatsapp: fronteiraWhatsappDoProcesso() }) ? null : falaDoDono(intencao)
  const [contexto, persona, automacao, auditoriaSistema, tarefasExternas] = await Promise.all([
    tentarComponente(
      casa,
      'contexto-memoria',
      () => montarContexto(casa, {
        intent: intencao,
        projectId: projetoDoTurno ?? cwd,
        environmentId: cwd,
        sessionId: typeof input.session_id === 'string' ? input.session_id : undefined,
        registroProjetos: percepcaoDoProjeto?.registro ?? null,
        // EN5.5 (rodada 3, c): o ID exato citado pelo dono é consulta no turno; texto de não dono não cita.
        missoesCitadas: falaDoDonoNoTurno === null ? [] : citacoesDeMissao(falaDoDonoNoTurno),
        projetosSolicitados: falaDoDonoNoTurno === null ? [] : citacoesDeProjeto(falaDoDonoNoTurno)
      }),
      falhas
    ),
    tentarComponente(
      casa,
      'personalidade',
      () => lerPersonalidadeAtiva({ pluginRoot: raiz }),
      falhas
    ),
    contextOnly || !executorAvailable ? null : tentarComponente(
      casa,
      'arbitro-automacoes',
      () => contextoProximaAutomacaoClaude(casa, {
        sessionId: input.session_id,
        hookEventName: input.hook_event_name,
        interactiveOwnerSession: !input.agent_id && !input.subagent_id && !input.agent_type,
        entregaAposMontagem: true
      }),
      falhas
    ),
    // 0.47.6: o turno de automação não interativo não mostra a auditoria do sistema (sai antes do
    // briefing ou o turno sai vazio); então também não a consome, para ela chegar ao turno do dono.
    contextOnly || turnoNaoInterativo ? null : tentarComponente(
      casa,
      'auditoria-sistema',
      () => consumirContextoAuditoriaSistema(casa),
      falhas
    ),
    tentarComponente(casa, 'tarefas-externas', () => contextoFluxosOvercore(casa, input.session_id, env, input.prompt), falhas)
  ])
  // Portão de emissão: o turno etiquetado só chegou até aqui para que o árbitro pudesse despachar uma
  // automação pendente. Sem despacho (`automacao.context` vazio) ele não é o loop do Omni e sim um
  // executor/delegação reutilizando a sessão — e esse não herda personalidade nem projeção do dono.
  if (turnoNaoInterativo && !automacao?.context) {
    return saidaVazia()
  }
  const rota = contexto?.routing?.selected
  const projecaoDaRota = (r) => (r && typeof contexto?.projections?.[r]?.text === 'string' ? contexto.projections[r].text : null)
  // EN5.1: identidade do evento para o registro por turno (lida depois de todos os portões de saída
  // vazia) e os IDs que a rota escolhida aplicou, da mesma fotografia, sem reler a memória.
  const identidadeDoRegistro = contextOnly
    ? null
    : await identidadeDoTurnoOuNada(casa, { evento: 'user-prompt', sessao: input.session_id, idDoEvento: auditoria?.turn?.id ?? null }, env)
  // G6 (bancada T13): o turno simples do dono ("Fez bem.", "ok") nunca carrega o briefing de automação. O
  // bloco fica de fora e montarComEntrega devolve a entrega como quando ele não cabe (sem confirmar, sem
  // gastar geração); a remontagem de devolução falha também segue sem ele. Turno não simples e turno de
  // automação não interativo ficam como estavam.
  const semAutomacaoNoTurno = !turnoNaoInterativo && contexto?.routing?.reason === 'simple-turn'
  const montarNaRota = (projecao, injetados) => (automationOferecida) => {
    const automation = semAutomacaoNoTurno ? null : automationOferecida
    return buildHookTurnContext({
    persona,
    projection: projecao,
    record: identidadeDoRegistro,
    injected: injetados,
    persistentDirection: renderPersistentPersonalityDirection(observacaoPrompt?.personalityFeedback),
    turnAdjustment: renderTurnPersonalityAdjustment(observacaoPrompt?.personalityFeedback),
    ownerCorrection: contextoCorrecaoImediata(observacaoPrompt?.immediateCorrectionIds),
    automation,
    audit: auditoria?.context,
    systemAudit: auditoriaSistema,
    externalTasks: tarefasExternas,
    degradation: avisoDegradacao(falhas),
    gallerySeed: sementeDaGaleria(input),
    // 0.47.6: o turno de automação não interativo é do despacho; o recuperável sai antes do briefing.
    backgroundDispatch: turnoNaoInterativo
    })
  }
  const montarDaRota = (r) => montarNaRota(projecaoDaRota(r), memoriasAplicadas(contexto, r))
  // Revisão do PR #85 (C): o turno fica na rota do roteador. Antes, qualquer automação pendente forçava a
  // fast no turno inteiro, mesmo quando o briefing não cabia e saía por orçamento (o turno perdia a rota e
  // as memórias dela sem ganhar o briefing). Agora a fast só substitui a rota escolhida quando é ela que
  // faz o briefing caber; senão a rota escolhida fica e o briefing sai e é devolvido como antes (mesma
  // geração, sem confirmar). As montagens de prova são puras: a entrega só é tocada em montarComEntrega.
  let rotaDaProjecao = rota
  const briefingCabe = (r) => montarDaRota(r)(automacao.context).included.includes('turn:automation')
  if (automacao?.context && !semAutomacaoNoTurno && rota !== 'fast' && projecaoDaRota(rota) !== null &&
      projecaoDaRota('fast') !== null && !briefingCabe(rota) && briefingCabe('fast')) {
    rotaDaProjecao = 'fast'
  }
  let projecao = projecaoDaRota(rotaDaProjecao)
  const injetados = projecao === null ? [] : memoriasAplicadas(contexto, rotaDaProjecao)
  if (projecao === null) {
    if (!falhas.some(({ nome }) => nome === 'contexto-memoria')) {
      falhas.push({
        nome: 'contexto-memoria',
        mensagem: 'projeção de contexto indisponível; nenhuma memória adicional foi carregada',
        classe: 'contexto'
      })
    }
    projecao = avisoDegradacao(falhas) ?? [
      'ESTADO DE CONTEXTO: DEGRADADO.',
      'Responda à intenção literal deste turno sem inventar memória, preferência ou estado ausente.'
    ].join('\n')
  }
  const montagem = await montarComEntrega(casa, montarNaRota(projecao, injetados), automacao, 'turn:automation', falhas)
  if (!contextOnly) gravarRegistroDoTurno(casa, montagem.registroDoTurno, env)
  // 0.47.7: `applied` conta só a memória que entrou inteira no texto final, pela mesma lista do registro
  // do turno (natureza contexto-entregue); o que a rota recuperou e o corte compactou ou tirou (ou o
  // turno de automação não ofereceu) fica em `retrieved`, sem inflar a medida de memória aplicada.
  const recuperadas = rotaDaProjecao
    ? (contexto?.retrieval?.applied?.[rotaDaProjecao] ?? []).map(item => typeof item === 'string' ? item : item.id).filter(Boolean)
    : []
  const entregues = (montagem.injetados ?? [])
    .filter((item) => item.tipo === 'memoria' && item.natureza === 'contexto-entregue')
    .map((item) => item.id)
  return saidaComContexto(
    'UserPromptSubmit',
    montagem.text,
    {
      ...(!contextOnly ? { persistence: { recorded: experiencia?.memories?.length ?? (experiencia?.memory ? 1 : 0) } } : {}),
      memory: {
        considered: contexto?.retrieval?.considered ?? 0,
        eligible: contexto?.retrieval?.eligible ?? 0,
        applied: entregues.length,
        appliedIds: entregues,
        retrieved: recuperadas.length,
        retrievedIds: recuperadas,
        route: rotaDaProjecao ?? null
      },
      degraded: falhas.length > 0
    }
  )
}

async function entradaPadrao() {
  let conteudo = ''
  for await (const parte of process.stdin) conteudo += parte
  return JSON.parse(conteudo)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // Processo curto do hook: uma conexão por banco no processo inteiro, fechada na saída (ver comBanco).
  const { ativarConexaoPorProcesso } = await import('./casa/banco.mjs')
  ativarConexaoPorProcesso()
  try {
    process.stdout.write(`${JSON.stringify(await tratarHook(await entradaPadrao()))}\n`)
  } catch (erro) {
    process.stderr.write(`${erro instanceof Error ? erro.message : String(erro)}\n`)
    process.exitCode = 1
  }
}
