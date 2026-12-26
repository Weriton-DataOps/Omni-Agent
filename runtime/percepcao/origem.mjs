// EN5.3 · Um detector de origem (AC30; P3, P4, P15 do 02; C15 do 03). Substitui a regex solta do
// observador (INVOLUCRO_NAO_DONO), que não excluía o invólucro do IDE nem o prefixo do WhatsApp.
// Regras, nesta ordem:
// - agent_id no evento: agente (fronteira do próprio host);
// - invólucro do harness (system-reminder, mensagem de outra sessão, notificação, saída de comando):
//   agente quando é outro agente falando, automação nos demais; nunca fala do dono;
// - invólucro do IDE (ide_opened_file e parentes) no começo sai do texto; se nada sobra, é automação;
//   se sobra texto, o que sobra é que se avalia (o dono escreveu depois do invólucro);
// - prefixo `[WhatsApp · …]`: canal whatsapp; dono só com a fronteira do telefone conferido que o
//   adaptador do WhatsApp entrega (fronteiraWhatsapp), nunca pelo texto; sem ela, desconhecido;
// - o resto: dono só com fronteira verificada (ex.: prompt interativo do host); sem ela, desconhecido.
// Origem não concede autoridade: é só quem falou, com a confiança da fronteira.

const HARNESS_AGENTE = ['teammate-message', 'agent-message', 'cross-session-message']
const HARNESS_AUTOMACAO = [
  'system-reminder', 'task-notification', 'tool-result', 'command-message', 'command-name',
  'local-command-stdout', 'local-command-caveat'
]
const HARNESS = new RegExp(`^<\\/?(${[...HARNESS_AGENTE, ...HARNESS_AUTOMACAO].join('|')})\\b`, 'i')
const TOOL_RESULT = /^\[tool result\]/i
const IDE = /^<(ide_opened_file|ide_selection|ide_diagnostics)\b[^>]*>[\s\S]*?<\/\1>\s*/i
const WHATSAPP = /^\[WhatsApp ·[^\]\n]*\]\s*/u

/** Tira os invólucros do IDE do começo do texto; devolve o que sobra e quais saíram. */
export function separarInvolucrosIde(valor) {
  let texto = String(valor ?? '').trim()
  const involucros = []
  for (let casamento = IDE.exec(texto); casamento; casamento = IDE.exec(texto)) {
    involucros.push(casamento[1].toLowerCase())
    texto = texto.slice(casamento[0].length).trim()
  }
  return { texto, involucros }
}

function semFala(autor, involucro, extra = {}) {
  return { autor, involucro, canal: null, fala: null, involucrosIde: [], ...extra }
}

/**
 * Quem falou. { texto, agentId?, fronteira?, fronteiraWhatsapp? } →
 * { autor: { tipo, fronteira }, involucro, canal, fala, involucrosIde }. `fala` é o texto do dono, só
 * quando o autor é o dono; invólucro nunca vira fala nem objetivo.
 */
export function detectarOrigem({ texto, agentId = null, fronteira = null, fronteiraWhatsapp = null } = {}) {
  const bruto = String(texto ?? '').trim()
  if (typeof agentId === 'string' && agentId.trim()) return semFala({ tipo: 'agente', fronteira: 'agent-id' }, 'agente')
  const harness = HARNESS.exec(bruto)
  if (harness) {
    const nome = harness[1].toLowerCase()
    const tipo = HARNESS_AGENTE.includes(nome) ? 'agente' : 'automacao'
    return semFala({ tipo, fronteira: null }, `harness:${nome}`)
  }
  if (TOOL_RESULT.test(bruto)) return semFala({ tipo: 'automacao', fronteira: null }, 'harness:tool-result')
  const { texto: restante, involucros: involucrosIde } = separarInvolucrosIde(bruto)
  if (involucrosIde.length && !restante) {
    return semFala({ tipo: 'automacao', fronteira: null }, `ide:${involucrosIde[0]}`, { involucrosIde })
  }
  const whatsapp = WHATSAPP.exec(restante)
  if (whatsapp) {
    const verificado = typeof fronteiraWhatsapp === 'string' && fronteiraWhatsapp.trim() ? fronteiraWhatsapp.trim() : null
    const autor = verificado ? { tipo: 'dono', fronteira: verificado } : { tipo: 'desconhecido', fronteira: null }
    return {
      autor,
      involucro: 'whatsapp',
      canal: 'whatsapp',
      fala: verificado ? restante.slice(whatsapp[0].length).trim() || null : null,
      involucrosIde
    }
  }
  const verificada = typeof fronteira === 'string' && fronteira.trim() ? fronteira.trim() : null
  return {
    autor: verificada ? { tipo: 'dono', fronteira: verificada } : { tipo: 'desconhecido', fronteira: null },
    involucro: null,
    canal: null,
    fala: verificada ? restante || null : null,
    involucrosIde
  }
}

/**
 * O texto, sozinho, é de quem não é o dono? (sem saber da fronteira: a fala crua conta como do dono,
 * como sempre contou no hook interativo; invólucro do harness, do IDE sem fala e WhatsApp sem a
 * fronteira do telefone não contam).
 */
export function textoEhNaoDono(valor, { fronteiraWhatsapp = null } = {}) {
  return detectarOrigem({ texto: valor, fronteira: 'texto-cru', fronteiraWhatsapp }).autor.tipo !== 'dono'
}

// A fronteira do telefone que a ponte do WhatsApp entrega ao processo do host que ela dispara (uma rodada
// por pedido conferido do número dele). Vem do ambiente do processo, nunca do texto do prompt: imitar o
// prefixo `[WhatsApp · …]` não a produz.
export const VARIAVEL_FRONTEIRA_WHATSAPP = 'OMNI_FRONTEIRA_WHATSAPP'

export function fronteiraWhatsappDoProcesso(ambiente = process.env) {
  const valor = String(ambiente?.[VARIAVEL_FRONTEIRA_WHATSAPP] ?? '').trim()
  return /^whatsapp-ponte:[A-Za-z0-9_.:-]{1,200}$/.test(valor) ? valor : null
}

/** O texto do dono, sem os invólucros do IDE do começo (o que vira objetivo e pedido). */
export function falaDoDono(valor) {
  return separarInvolucrosIde(valor).texto
}
