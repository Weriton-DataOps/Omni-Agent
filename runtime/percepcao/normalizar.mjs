// EN5.3 · Normalizar e classificar (porta de percepção). Puro e sem leitura: o evento nativo de cada
// adaptador vira a mesma observação, e a classificação diz se o evento precisa do projeto. É ela que
// deixa a porta sair cedo, antes de qualquer leitura do registro ou de store (custo do hook).
import { hostname } from 'node:os'

const MAQUINA = /^[a-z0-9][a-z0-9._-]{0,252}$/

/** Nome da máquina no formato do contrato (minúsculas; o que não cabe vira hífen). */
export function maquinaDoContrato(nome = hostname()) {
  const limpo = String(nome ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 253)
  return MAQUINA.test(limpo) ? limpo : 'maquina-desconhecida'
}

/** ID opaco do contrato (sem espaço, até 300), ou null. */
export function idOpaco(valor, maximo = 300) {
  if (typeof valor !== 'string' && typeof valor !== 'number') return null
  const texto = String(valor).trim()
  if (!texto || /\s/.test(texto)) return null
  return texto.slice(0, maximo)
}

/** Evento de hook do Claude Code → observação comum. */
export function normalizarClaudeCode(input = {}) {
  const evento = typeof input.hook_event_name === 'string' ? input.hook_event_name : 'desconhecido'
  return {
    canal: 'claude-code',
    evento,
    sessao: idOpaco(input.session_id),
    idNativo: idOpaco(input.tool_use_id) ?? idOpaco(input.prompt_id) ?? null,
    tipoIdNativo: idOpaco(input.tool_use_id) ? 'tool-use' : null,
    ocorrencia: idOpaco(input.ocorrencia, 120),
    texto: typeof input.prompt === 'string' ? input.prompt : null,
    cwd: typeof input.cwd === 'string' ? input.cwd : null,
    agentId: idOpaco(input.agent_id) ?? idOpaco(input.subagent_id) ?? null,
    falhou: evento === 'PostToolUseFailure' || input.tool_response?.is_error === true || input.tool_response?.success === false
  }
}

const TIPO_DO_EVENTO = {
  UserPromptSubmit: 'fala',
  PostToolUse: 'ferramenta',
  PostToolUseFailure: 'ferramenta',
  PreToolUse: 'ferramenta',
  Stop: 'parada',
  SubagentStart: 'delegacao',
  SubagentStop: 'delegacao'
}

/**
 * Classifica antes de ler qualquer coisa. Precisa do projeto: a fala do dono e a falha de ferramenta.
 * Não precisa: PostToolUse tranquilo, invólucro não dono, parada, delegação e eventos do sistema.
 */
export function classificarEvento(observacao, origem) {
  const tipo = TIPO_DO_EVENTO[observacao?.evento] ?? 'sistema'
  if (tipo === 'fala') {
    return origem?.autor?.tipo === 'dono'
      ? { tipo, precisaProjeto: true, motivo: 'fala-do-dono' }
      : { tipo, precisaProjeto: false, motivo: origem?.involucro ? 'involucro-nao-dono' : 'autor-sem-fronteira' }
  }
  if (tipo === 'ferramenta') {
    return observacao.falhou
      ? { tipo, precisaProjeto: true, motivo: 'falha-de-ferramenta' }
      : { tipo, precisaProjeto: false, motivo: 'ferramenta-tranquila' }
  }
  return { tipo, precisaProjeto: false, motivo: `evento-${tipo}` }
}
