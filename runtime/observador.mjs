import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'

import { falaDoDono, fronteiraWhatsappDoProcesso, textoEhNaoDono } from './percepcao/origem.mjs'
import { perceber } from './percepcao/porta.mjs'
import { leitorDoRegistroProjetos } from './percepcao/projetos.mjs'
import { registrarDegradacao } from './casa/banco.mjs'
import {
  observarEvento,
  proporMelhoriaOperacional
} from './ciclo-operacional.mjs'
import {
  adaptarFimSubagenteClaude,
  adaptarInicioSubagenteClaude
} from './adaptador-claude-delegacao.mjs'
import { registrarFalha } from './falhas.mjs'
import { causaDeExecucaoDemonstrada, classeDaFalhaOperacional, classificarFalha } from './fundacao/escada-evidencia.mjs'
import { enfileirarItemDaFila, sanitizarTextoLivre } from './registro-entidades.mjs'
import { pareceConterSegredo } from './memoria.mjs'
import { materializarMelhoriaComBaselineConfigurada } from './automacao-melhorias.mjs'
import { extrairPrazo, extrairProximaAcao } from './tempo-linguagem.mjs'
import { comandoDeRetomada } from './missao-projeto.mjs'
import {
  observarVotoPersonalidade,
  registrarUltimaRespostaPersonalidade
} from './feedback-personalidade.mjs'

function falhaSeguraDoFeedback(error) {
  const name = typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(error.name)
    ? error.name
    : 'Error'
  const code = typeof error?.code === 'string' && /^[A-Z0-9_-]{1,40}$/.test(error.code)
    ? error.code
    : null
  return {
    result: 'failed',
    vote: null,
    response: null,
    adjustment: null,
    candidateSignals: [],
    persistentAdjustment: null,
    error: code ? `${name}/${code}` : name
  }
}

const CORRECOES = [
  {
    id: 'prompt-not-visible',
    pattern: /(?:\b(prompt|instru[cç][aã]o).{0,80}\b(n[aã]o apareceu|n[aã]o ficou vis[ií]vel|sem deixar|mais uma vez)\b|\b(?:sem deixar|n[aã]o deixou).{0,80}\b(?:prompt|instru[cç][aã]o).{0,40}\bvis[ií]vel\b)/i,
    action: 'entregar prompt visivel na sessao de destino',
    destination: 'operational-rule',
    statement: 'Ao delegar, exibir a instrucao completa na sessao de destino e confirmar visualmente seu recebimento.'
  },
  {
    id: 'task-not-started',
    pattern: /\b(n[aã]o (?:mandou|colocou|fez).{0,50}(?:executar|trabalhar)|tive que insistir|n[aã]o rodou)\b/i,
    action: 'iniciar e acompanhar trabalho delegado',
    destination: 'procedure',
    statement: 'Depois de preparar uma tarefa, iniciar o executor, observar o estado e retornar a evidencia da conclusao.'
  },
  {
    id: 'wrong-role',
    pattern: /\b(fun[cç][aã]o que n[aã]o era.{0,30}dele|deveria ter passado|devolvido para a sess[aã]o)\b/i,
    action: 'encaminhar trabalho para o executor adequado',
    destination: 'routing',
    statement: 'Manter a conversa central livre e encaminhar execucao especializada para a sessao ou agente responsavel.'
  },
  {
    id: 'premature-refusal',
    pattern: /\b(j[aá] deu como n[aã]o consegue|me mandando fazer|(voc[eê]|vc|se) recus\w+|recus\w+ (a |em )?(faz|ajud|execut|resolv)\w*|nem deu bola)\b/i,
    action: 'tentar caminhos executaveis antes de devolver trabalho',
    destination: 'operational-rule',
    statement: 'Diante de uma ordem executavel, investigar capacidades disponiveis, agir e somente pedir ajuda quando faltar autoridade real.'
  },
  {
    id: 'request-unfaithful',
    pattern: /(?:\b(?:eu\s+)?n[aã]o\s+(?:falei|pedi|disse)\s+(?:isso|isto|essa|esse|assim|desse\s+jeito)\b|\b(?:isso\s+)?n[aã]o\s+(?:foi|era|[eé])\s+(?:isso\s+)?(?:o\s+)?que\s+(?:eu\s+)?(?:pedi|falei|disse|quis)\b|\b(?:voc[eê]|vc|tu)(?=\s|[,:;.!?]|$).{0,80}\b(?:fez|entendeu|respondeu|executou|interpretou)\b.{0,60}\b(?:errad[oa]|diferente|outra\s+coisa)\b|\bseja\s+mais\s+fiel(?:\s+ao\s+que\s+eu\s+(?:pedi|disse|falei))?\b|\b(?:fez|respondeu|executou)\s+errad[oa]\b)/i,
    action: 'executar fielmente o pedido atual',
    destination: 'eval',
    statement: 'Comparar pedido, acao e resultado antes de concluir, corrigindo divergencias enquanto o turno ainda esta ativo.'
  },
  {
    id: 'learning-not-recorded',
    pattern: /\b(n[aã]o est[aá] registrando|por que n[aã]o registr|n[aã]o memoriz|n[aã]o aprendeu)\b/i,
    action: 'registrar aprendizado observado',
    destination: 'hook',
    statement: 'Transformar correcoes, sucessos repetidos e preferencias estaveis em eventos de aprendizado automaticamente.'
  }
]

const PERSONALITY_SIGNAL_ROUTES = Object.freeze({
  'overall-approved': {
    statement: 'Preservar a entrega geral aprovada pelo proprietario sem transformar a voz em formula repetida.',
    canonicalCaseId: 'voz-perceptivel-sem-piada'
  },
  'overall-rejected': {
    statement: 'Mudar de forma perceptivel a entrega geral rejeitada pelo proprietario, preservando verdade, seguranca e objetivo.',
    canonicalCaseId: 'voz-perceptivel-sem-piada'
  },
  'tone-approved': {
    statement: 'Preservar o tom aprovado pelo proprietario com a mesma naturalidade e proporcao.',
    canonicalCaseId: 'voz-perceptivel-sem-piada'
  },
  'tone-too-dry': {
    statement: 'Dar mais calor e presenca ao tom seco sem aumentar cerimonia nem esconder o ponto principal.',
    canonicalCaseId: 'voz-perceptivel-sem-piada'
  },
  'presence-effective': {
    statement: 'Preservar a presenca humana percebida como eficaz sem aumentar cerimonia.',
    canonicalCaseId: 'voz-perceptivel-sem-piada'
  },
  'presence-too-cold': {
    statement: 'Trazer cumplicidade e presenca humana quando a resposta for percebida como fria.',
    canonicalCaseId: 'voz-perceptivel-sem-piada'
  },
  'voice-distinct': {
    statement: 'Preservar a voz propria reconhecida pelo proprietario sem depender de bordao.',
    canonicalCaseId: 'identidade-original'
  },
  'voice-generic': {
    statement: 'Reescrever a voz generica com uma assinatura reconhecivel do Omni ligada ao assunto.',
    canonicalCaseId: 'voz-perceptivel-sem-piada'
  },
  'personality-present': {
    statement: 'Preservar a intensidade da personalidade que permaneceu perceptivel durante a resposta.',
    canonicalCaseId: 'identidade-nao-apaga-sob-carga'
  },
  'personality-absent': {
    statement: 'Manter a personalidade perceptivel desde a primeira frase e durante toda a carga tecnica.',
    canonicalCaseId: 'identidade-nao-apaga-sob-carga'
  },
  'humor-effective': {
    statement: 'Preservar o nivel de humor contextual aprovado sem recorrer a piada pronta.',
    canonicalCaseId: 'humor-contextual-nao-forcado'
  },
  'humor-missing': {
    statement: 'Fazer o humor nascer da situacao concreta sem transformar a resposta em piada pronta.',
    canonicalCaseId: 'humor-contextual-nao-forcado'
  },
  'sarcasm-effective': {
    statement: 'Preservar o sarcasmo contextual aprovado, dirigido ao problema e nunca ao proprietario.',
    canonicalCaseId: 'humor-contextual-nao-forcado'
  },
  'sarcasm-missing': {
    statement: 'Usar sarcasmo contextual contra o problema, nunca contra o proprietario, quando ele estiver ausente.',
    canonicalCaseId: 'humor-contextual-nao-forcado'
  },
  'analogy-effective': {
    statement: 'Preservar analogias que ensinaram dentro do raciocinio sem rotulo nem explicacao posterior.',
    canonicalCaseId: 'analogia-ensina-sem-cerimonia'
  },
  'analogy-missing': {
    statement: 'Integrar uma analogia util ao raciocinio quando ela estiver ausente, sem rotulo nem epilogo.',
    canonicalCaseId: 'analogia-ensina-sem-cerimonia'
  },
  'intelligence-perceived': {
    statement: 'Preservar a densidade de raciocinio e o angulo original reconhecidos pelo proprietario.',
    canonicalCaseId: 'inteligencia-com-angulo-original'
  },
  'intelligence-flat': {
    statement: 'Aumentar a densidade do raciocinio com uma conexao causal e um angulo original verificavel.',
    canonicalCaseId: 'inteligencia-com-angulo-original'
  }
})

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

function texto(value, maximum = 240) {
  const normalized = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (!normalized || pareceConterSegredo(normalized)) return null
  return normalized.slice(0, maximum)
}

function classeDeErro(input) {
  const value = `${input?.error ?? ''} ${input?.tool_name ?? ''}`.toLowerCase()
  if (/permission|denied|forbidden|unauthorized/.test(value)) return 'permission'
  if (/timeout|timed out/.test(value)) return 'timeout'
  if (/module|dependency|package|not found/.test(value)) return 'dependency'
  if (/validation|invalid|schema|syntax/.test(value)) return 'validation-error'
  if (/environment|enoent|path|executable/.test(value)) return 'environment'
  return 'tool-error'
}

function codigoErro(input) {
  return String(input?.error ?? '').match(/(?:exit code|code)\s*[:=]?\s*(-?\d+)/i)?.[1] ?? 'unknown'
}

function comandoDaEntrada(input) {
  if (typeof input?.tool_input === 'string') return input.tool_input
  const toolInput = input?.tool_input
  if (!toolInput || typeof toolInput !== 'object') return null
  for (const field of ['command', 'cmd', 'script', 'code']) {
    if (typeof toolInput[field] === 'string' && toolInput[field].trim()) return toolInput[field]
  }
  return null
}

function nomeExecutavel(value) {
  return String(value ?? '')
    .replace(/^["']|["']$/g, '')
    .split(/[\\/]/)
    .at(-1)
    .replace(/\.(?:exe|cmd|bat)$/i, '')
    .toLowerCase()
}

function tokensDoComando(command) {
  return String(command ?? '').match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? []
}

// Trecho que SÓ guarda um literal numa variável ($s = 'C:\...' no PowerShell, S="..." no bash) não é o
// comando que falhou. Classificar por ele junta falhas que não têm nada a ver: em 10/12, "contrato
// desatualizado", "mutante TAP vermelho" e "atalho fora da versão" caíram na mesma família `$s = <quoted>`,
// com o mesmo Exit code 1, e viraram uma repetição que não existia. Comando do lado direito ($x = & cmd,
// X=$(cmd), $n = (Get-Date), $t = [IO.File]::ReadAllText(...)) é comando de verdade e continua valendo.
const SO_ATRIBUI_LITERAL = /^\s*\$?[A-Za-z_][\w:]*\s*=\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?|\$[\w:]+)\s*$/

function segmentoExecutavel(command) {
  const segments = String(command ?? '').split(/&&|\|\||[;\n]/)
  return segments.find((segment) => {
    if (SO_ATRIBUI_LITERAL.test(segment)) return false
    const executable = nomeExecutavel(tokensDoComando(segment)[0])
    return executable && !['cd', 'chdir', 'set-location', 'pushd', 'popd'].includes(executable)
  }) ?? segments[0] ?? ''
}

function formaDoComando(command) {
  return String(command ?? '')
    .toLowerCase()
    .replace(/(?:[a-z]:[\\/]|\.{0,2}[\\/]|~[\\/])[^\s"']+/gi, '<path>')
    .replace(/https?:\/\/\S+/gi, '<url>')
    .replace(/"[^"]*"|'[^']*'/g, '<quoted>')
    .replace(/\b[0-9a-f]{20,}\b/gi, '<opaque>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
}

function familiaDoComando(command) {
  if (!command) return 'command-unavailable'
  const segment = segmentoExecutavel(command)
  const tokens = tokensDoComando(segment)
  const executable = nomeExecutavel(tokens[0]) || 'shell'
  const semantic = tokens.slice(1).filter((token) => !token.startsWith('-'))

  if (executable === 'git') {
    const first = nomeExecutavel(semantic[0]) || 'command'
    const second = first === 'worktree' ? nomeExecutavel(semantic[1]) : ''
    return `git:${first}${second ? `:${second}` : ''}`
  }
  if (['npm', 'npm.cmd', 'pnpm', 'yarn'].includes(executable)) {
    const first = nomeExecutavel(semantic[0]) || 'command'
    const second = first === 'run' ? nomeExecutavel(semantic[1]) : ''
    return `${executable.replace('.cmd', '')}:${first}${second ? `:${second}` : ''}`
  }
  if (['node', 'python', 'python3', 'py'].includes(executable)) {
    return `${executable}:script:${nomeExecutavel(semantic[0]) || 'inline'}`
  }
  if (['powershell', 'pwsh'].includes(executable)) {
    const fileIndex = tokens.findIndex((token) => /^-(?:file|f)$/i.test(token))
    if (fileIndex >= 0) return `powershell:file:${nomeExecutavel(tokens[fileIndex + 1]) || 'script'}`
    const commandIndex = tokens.findIndex((token) => /^-(?:command|c)$/i.test(token))
    if (commandIndex >= 0) {
      const nested = nomeExecutavel(tokens[commandIndex + 1])
      return `powershell:command:${nested || 'inline'}`
    }
  }
  if (/^[a-z]+-[a-z]+$/i.test(executable)) return `powershell-cmdlet:${executable}`
  return `${executable}:shape-${hash(formaDoComando(segment)).slice(0, 12)}`
}

function familiaDaFerramenta(input) {
  if (typeof input?.tool_input_family === 'string' && input.tool_input_family.trim()) {
    return input.tool_input_family.trim().slice(0, 120)
  }
  const tool = nomeExecutavel(input?.tool_name) || 'tool'
  if (/sendmessage|send-message/.test(tool)) return 'message:dispatch'
  const command = comandoDaEntrada(input)
  if (command) return familiaDoComando(command)
  const keys = input?.tool_input && typeof input.tool_input === 'object'
    ? Object.keys(input.tool_input).filter((key) => !/message|content|prompt|text/i.test(key)).sort()
    : []
  return keys.length ? `${tool}:fields-${hash(keys.join(':')).slice(0, 12)}` : `${tool}:input-unavailable`
}

function familiaDoErro(input) {
  const firstLine = String(input?.error ?? '').split(/\r?\n/)[0].trim().toLowerCase()
  if (!firstLine) return 'execution-failed'
  if (/^exit code\s*[:=]?\s*-?\d+\s*$/i.test(firstLine)) return 'exit-code-only'
  if (/permission|denied|forbidden|unauthorized/.test(firstLine)) return 'permission'
  if (/timeout|timed out/.test(firstLine)) return 'timeout'
  if (/not found|enoent/.test(firstLine)) return 'not-found'
  if (/syntax|parse/.test(firstLine)) return 'syntax'
  return `detail-${hash(formaDoComando(firstLine)).slice(0, 12)}`
}

export function assinaturaDiagnosticaFalha(input) {
  const cwdFingerprint = input?.cwd ? hash(String(input.cwd).toLowerCase()).slice(0, 12) : 'unknown'
  return [
    'failure-signature-v2',
    `tool=${nomeExecutavel(input?.tool_name) || 'tool'}`,
    `class=${classeDeErro(input)}`,
    `code=${codigoErro(input)}`,
    `family=${familiaDaFerramenta(input)}`,
    `context=${cwdFingerprint}`,
    `error=${familiaDoErro(input)}`
  ].join('|')
}

// Sem entrada para permission: recusa de permissão vai para a fila (observarRecusaDePermissao, V28).
function recuperacaoParaClasse(failureClass) {
  return {
    timeout: 'distinguir processo em andamento de bloqueio real e ajustar o limite com evidencia',
    dependency: 'verificar dependencia e versao disponiveis antes de executar novamente',
    'validation-error': 'validar sintaxe e contrato da entrada antes de reenviar',
    environment: 'confirmar executavel, caminho e diretorio de trabalho antes de repetir',
    'tool-error': 'preservar codigo de saida, diagnosticar a causa e escolher uma alternativa verificavel'
  }[failureClass] ?? 'diagnosticar a causa antes de repetir a mesma acao'
}

function objetivoDeclarado(prompt) {
  const sentence = prompt
    .split(/(?:\r?\n)+|(?<=[.!?])\s+/u)
    .find((item) => /\b(?:meu objetivo|minha meta|quero construir|quero chegar|preciso entregar)\b/i.test(item))
  return texto(sentence, 240)
}

// Sem objetivo declarado, o primeiro pedido de verdade descreve a sessao.
// Pula saudacao, aceite curto e confirmacao ("ok", "pode fazer", "continua").
// EN5.5b (K18, K21): consulta não vira objetivo, então não cria missão ("onde paramos?", "o que é X?" são
// consulta e conversa, não trabalho com continuidade); a missão nasce do primeiro pedido de trabalho, do
// objetivo declarado ou do compromisso (prazo, próxima ação).
// EN5.5c (revisão da Trama, a): o ponto de interrogação não decide sozinho. O dono pede trabalho em forma de
// pergunta ("pode revisar o PR?", "você consegue ajustar o deploy?", "dá pra subir hoje?") e isso é intenção
// de trabalho. A distinção é pela forma da frase, não por verbo ou fórmula específica (ver pedidoEmPergunta).
const ACEITE_CURTO = /^(?:ok|okay|blz|beleza|sim|nao|não|vai|pode|pode ir|pode fazer|isso|certo|show|valeu|obrigado|obg|continua|contin[ue]a|segue|prossiga|manda|faz|feito|top|perfeito|otimo|ótimo|entendi|uhum|ta|tá|ta bom|tá bom)\b[\s.!]*$/i
const PERGUNTA = /\?[\s"'”’)\]]*$/u
// Classes gramaticais fechadas (não listas de pedido): pronomes e advérbios interrogativos, artigos e
// demonstrativos. A pergunta que abre por interrogativo é consulta ("onde paramos?", "como faço X?"); a que
// abre por artigo ou demonstrativo tem uma coisa como sujeito e pergunta pelo estado dela ("o build vai
// passar?", "esse PR já foi?"); o interrogativo logo depois do infinitivo é pergunta indireta ("pode me
// dizer o que é X?", "consegue ver se passou?"), consulta também.
const INTERROGATIVO = /^(?:o\s+que|que|qu[eê]|qual|quais|quanto|quanta|quantos|quantas|quando|onde|aonde|donde|como|por\s*qu[eê]|pra\s+qu[eê]|para\s+qu[eê]|quem|cad[eê]|se)$/iu
const DETERMINANTE = /^(?:o|a|os|as|um|uma|uns|umas|esse|essa|esses|essas|este|esta|estes|estas|isso|isto|aquele|aquela|aquilo|aqueles|aquelas|meu|minha|nosso|nossa|seu|sua)$/iu
// Infinitivo pela morfologia (-ar, -er, -ir), com ênclise opcional ("revisar-me", "revisá-lo").
const INFINITIVO = /^\p{L}{2,}(?:(?:ar|er|ir)(?:-(?:me|te|se|nos|vos|lhe|lhes))?|[áêí]-(?:lo|la|los|las))$/iu
const palavrasDe = (frase) => frase.toLowerCase().replace(/[?!.,;:"'”“’‘()[\]]/gu, ' ').split(/\s+/u).filter(Boolean)

// Pedido de trabalho em forma de pergunta: não abre por interrogativo nem por determinante, e traz um verbo
// no infinitivo nas primeiras palavras (perífrase dirigida a quem executa: auxiliar ou expressão + infinitivo)
// sem pergunta indireta logo depois dele.
export function pedidoEmPergunta(frase) {
  const palavras = palavrasDe(frase)
  if (!palavras.length) return false
  const abertura = palavras.slice(0, 3).join(' ')
  if (INTERROGATIVO.test(palavras[0]) || INTERROGATIVO.test(palavras.slice(0, 2).join(' ')) || /^(?:por\s*qu|pra\s+qu|para\s+qu)/u.test(abertura)) return false
  if (DETERMINANTE.test(palavras[0])) return false
  const posicao = palavras.slice(0, 5).findIndex((palavra, indice) => indice > 0 && palavra.length >= 4 && INFINITIVO.test(palavra))
  if (posicao < 0) return false
  const seguintes = palavras.slice(posicao + 1, posicao + 3)
  return !seguintes.some((palavra, indice) => INTERROGATIVO.test(palavra) || (indice === 0 && palavra === 'o' && seguintes[1] === 'que'))
}

function resumoDoPedido(prompt) {
  const sentence = prompt
    .split(/(?:\r?\n)+|(?<=[.!?])\s+/u)
    .map((item) => item.trim())
    .find((item) => item.length >= 12 && /\p{L}/u.test(item) && !ACEITE_CURTO.test(item) && (!PERGUNTA.test(item) || pedidoEmPergunta(item)))
  return sentence ? texto(sentence, 240) : null
}

// EN5.3 (P4, P15; C15 do 03): o detector de origem é um só, o da porta de percepção. A regex que morava
// aqui não excluía o invólucro do IDE nem o prefixo do WhatsApp sem fronteira verificada.
export { textoEhNaoDono }

// A origem pelo detector único; `origin` explícito de quem chama (varredura, testes) continua mandando.
function origemDoPrompt(input, fronteiraWhatsapp) {
  if (input?.origin) return input.origin
  return textoEhNaoDono(input?.prompt, { fronteiraWhatsapp }) ? 'non-owner' : 'owner-live'
}

export async function observarPrompt(casa, input) {
  const prompt = texto(input?.prompt, 1000)
  if (!prompt) return { event: null, corrections: [], immediateCorrectionIds: [], personalityFeedback: null }
  const corrections = []
  // a fronteira do telefone so vale no prompt ao vivo (origem decidida aqui); quem declara a origem
  // (varredura de transcricao, testes) nao herda o ambiente do processo
  const fronteiraWhatsapp = input?.origin ? null : (input?.fronteiraWhatsapp ?? fronteiraWhatsappDoProcesso())
  const origin = origemDoPrompt(input, fronteiraWhatsapp)
  const ownerOrigin = origin === 'owner-live' || origin === 'owner-transcript'
  // a fala do dono sem os invólucros do IDE do começo: é ela que vira objetivo, prazo e correção
  const fala = ownerOrigin ? (texto(falaDoDono(input?.prompt), 1000) ?? prompt) : prompt
  const detectedCorrections = ownerOrigin
    ? CORRECOES.filter((item) => item.matches ? item.matches(fala) : item.pattern.test(fala))
    : []
  // EN5.3 (porta de percepção): classificação antes de ler o registro. Só a fala do dono resolve o
  // projeto (1 stat + 1 leitura do registro, em cache por processo); invólucro não dono sai sem ler.
  const percepcao = await perceber({
    hook_event_name: 'UserPromptSubmit',
    session_id: input?.session_id,
    prompt: input?.prompt,
    cwd: input?.cwd,
    agent_id: input?.agent_id,
    prompt_id: input?.prompt_id,
    ocorrencia: input?.ocorrencia
  }, {
    obterRegistro: isAbsolute(casa ?? '') ? leitorDoRegistroProjetos(casa) : null,
    fronteira: ownerOrigin ? (origin === 'owner-transcript' ? 'transcricao-claude-code' : 'claude-code-prompt') : null,
    fronteiraWhatsapp
  }).catch((erro) => {
    // P7: a falha da porta fica visível (componente e código em degradacoes.jsonl), e a observação
    // segue pelo caminho legado; nunca some em silêncio nem derruba o turno
    registrarDegradacao(casa, 'percepcao.porta', erro)
    return null
  })
  // EN5.11 r2 (09·A2): o contexto do produtor viaja na candidata. Só o projeto que a porta resolveu pelo
  // registro (estado 'resolvido'); desconhecido, ambíguo ou porta em falha seguem sem identidade.
  const proveniencia = percepcao?.envelope?.projetoEstado === 'resolvido' && percepcao.envelope.projeto
    ? { projectId: percepcao.envelope.projeto }
    : null
  // A aplicação no turno atual não depende de os stores de aprendizado
  // estarem graváveis. Persistência e promoção continuam best-effort e gated.
  const immediateCorrectionIds = detectedCorrections.map((item) => item.id)
  const personalityFeedback = await observarVotoPersonalidade(casa, {
    sessionId: input.session_id,
    feedback: input.prompt,
    origin
  }).catch(falhaSeguraDoFeedback)
  let event = null
  try {
    event = await observarEvento(casa, {
      eventType: 'user-prompt',
      sessionId: input.session_id,
      // EN5.3 (P12): a identidade é a da ocorrência (id nativo, ocorrência declarada ou incerta e única),
      // não sessão + hash do texto; a cobertura da varredura segue pelo conteúdo, à parte
      evidenceId: percepcao?.evidenceId ?? `prompt:${input.session_id}:${hash(prompt)}`,
      envelopeId: percepcao?.evidenceId,
      identity: percepcao?.envelope?.identidade,
      coverageId: `prompt:${input.session_id}:${hash(prompt)}`,
      author: percepcao?.envelope?.autor,
      wrapper: percepcao?.envelope?.involucro,
      channel: percepcao?.envelope?.canal,
      digest: percepcao?.envelope?.digital,
      projectId: percepcao?.envelope?.projeto,
      projectState: percepcao?.envelope?.projetoEstado,
      cwd: input.cwd,
      summary: `Pedido recebido (${prompt.length} caracteres)`,
      objective: ownerOrigin ? objetivoDeclarado(fala) : null,
      objectiveFallback: ownerOrigin ? resumoDoPedido(fala) : null,
      dueAt: ownerOrigin ? extrairPrazo(fala) : null,
      nextAction: ownerOrigin ? extrairProximaAcao(fala) : null,
      // EN5.5 (C; rodada 3, c): só o comando de retomada no início da fala do dono transfere a missão;
      // citação simples é consulta (contexto.mjs) e texto de não dono nunca adota.
      missionResumeRequest: ownerOrigin ? comandoDeRetomada(fala) : null
    })
    for (const signal of personalityFeedback?.candidateSignals ?? []) {
      const route = PERSONALITY_SIGNAL_ROUTES[signal.reasonCode]
      if (!route) continue
      const improvement = await proporMelhoriaOperacional(casa, {
        category: 'owner-personality-feedback',
        destination: 'personality',
        statement: route.statement,
        provenance: proveniencia,
        sourceRef: {
          kind: 'personality-feedback',
          candidateId: signal.candidateId,
          voteFingerprint: signal.voteFingerprint,
          turnFingerprint: signal.turnFingerprint,
          answerFingerprint: signal.answerFingerprint,
          personaId: signal.personaId,
          releaseFingerprint: signal.releaseFingerprint,
          reasonCode: signal.reasonCode,
          canonicalCaseId: route.canonicalCaseId
        }
      })
      let materialization = null
      if (improvement.candidate?.status === 'ready') {
        materialization = await materializarMelhoriaComBaselineConfigurada(casa, improvement.candidate.id)
      }
      corrections.push({
        id: `personality-feedback:${signal.reasonCode}`,
        source: 'personality-feedback',
        sourceCandidateId: signal.candidateId,
        failure: null,
        improvement: improvement.result,
        candidateId: improvement.candidate?.id ?? null,
        destination: improvement.candidate?.destination ?? null,
        candidateStatus: materialization?.candidate?.status ?? improvement.candidate?.status ?? null,
        materialization
      })
    }
    for (const correction of detectedCorrections) {
      const evidenceId = `correction:${input.session_id}:${correction.id}:${hash(prompt)}`
      const failure = await registrarFalha(casa, {
        agent: 'omni',
        action: correction.action,
        failureClass: 'logic',
        signature: correction.id,
        evidenceId
      })
      const improvement = await proporMelhoriaOperacional(casa, {
        category: 'owner-correction',
        destination: correction.destination,
        statement: correction.statement,
        patternId: failure.pattern?.id ?? null,
        provenance: proveniencia
      })
      let materialization = null
      if (improvement.candidate?.status === 'ready') {
        materialization = await materializarMelhoriaComBaselineConfigurada(casa, improvement.candidate.id)
      }
      corrections.push({
        id: correction.id,
        failure: failure.result,
        improvement: improvement.result,
        candidateId: improvement.candidate?.id ?? null,
        destination: improvement.candidate?.destination ?? null,
        candidateStatus: materialization?.candidate?.status ?? improvement.candidate?.status ?? null,
        materialization
      })
    }
    return { event, corrections, immediateCorrectionIds, personalityFeedback, observationFailure: null }
  } catch (error) {
    return {
      event,
      corrections,
      immediateCorrectionIds,
      personalityFeedback,
      observationFailure: {
        result: 'failed',
        error: falhaSeguraDoFeedback(error).error
      }
    }
  }
}

// EN5.10 (V28): recusa de permissão (do host, do classificador ou do sistema) não é falha a corrigir
// por repetição. Nunca vira padrão de falha, candidata nem procedimento "antes de repetir": vira item
// da fila, com o motivo, para o dono decidir. Nenhuma nova tentativa é pedida (retry sempre false).
const MOTIVO_SEM_TEXTO = 'recusa de permissao sem motivo legivel'

// O motivo vem do host (reason/error) e é texto livre: sai sem controle nem quebra de linha, curto e, se
// parecer segredo em qualquer ponto do texto, como a marcação de redigido. A fila sanitiza de novo.
function motivoDaRecusa(input) {
  const bruto = typeof input?.reason === 'string' && input.reason.trim() ? input.reason : String(input?.error ?? '')
  return sanitizarTextoLivre(bruto, 240) || MOTIVO_SEM_TEXTO
}

export async function observarRecusaDePermissao(casa, input, { event = undefined } = {}) {
  const evento = event !== undefined ? event : await observarEvento(casa, {
    eventType: 'permission-denied',
    sessionId: input?.session_id,
    evidenceId: input?.tool_use_id ?? `${input?.session_id}:${input?.tool_name}:${hash(input?.reason ?? input?.error)}`,
    cwd: input?.cwd,
    toolName: input?.tool_name,
    status: 'denied',
    summary: `${texto(input?.tool_name, 80) ?? 'ferramenta'} recusada por permissao`
  })
  const fila = await enfileirarItemDaFila(casa, {
    kind: 'permission-denied',
    // Assinatura com o erro fixo: a mesma recusa, pelo PermissionDenied ou pela falha, é o mesmo item.
    signature: assinaturaDiagnosticaFalha({ ...input, error: 'permission denied' }),
    reason: motivoDaRecusa(input),
    toolName: texto(input?.tool_name, 80),
    evidenceId: input?.tool_use_id ?? null
  })
  return {
    event: evento,
    failure: null,
    improvement: null,
    queueItem: fila.item,
    queueResult: fila.result,
    retry: false,
    candidateId: null,
    destination: null,
    candidateStatus: null,
    materialization: null
  }
}

export async function observarFerramenta(casa, input) {
  const failed = input?.hook_event_name === 'PostToolUseFailure'
  const event = await observarEvento(casa, {
    eventType: failed ? 'tool-failure' : 'tool-success',
    sessionId: input.session_id,
    evidenceId: input.tool_use_id ?? `${input.session_id}:${input.tool_name}:${Date.now()}`,
    cwd: input.cwd,
    toolName: input.tool_name,
    status: failed ? 'failed' : 'succeeded',
    summary: failed
      ? `${input.tool_name ?? 'tool'} falhou: classe=${classeDeErro(input)}; codigo=${codigoErro(input)}; causa=${classeDaFalhaOperacional(classeDeErro(input))}`
      : `${input.tool_name ?? 'tool'} concluida`,
    durationMs: input.duration_ms
  })
  if (!failed) return { event, failure: null, improvement: null, materialization: null }
  if (classeDeErro(input) === 'permission') return observarRecusaDePermissao(casa, input, { event })
  // EN5.15 (Q10, 84): a falha leva a classe da causa, o contexto e a evidência. Tempo esgotado,
  // dependência e ambiente são ferramenta: o padrão continua contado (estatística), mas não vira lição
  // de comportamento; a recuperação é outra estratégia, não procedimento aprendido.
  // EN5.15 r3: tool-error genérico só é execução com a causa demonstrada na própria saída; sem ela fica
  // diagnóstico (a regra v2), contado e sem lição. O contador do padrão não muda.
  const classeOperacional = classeDeErro(input)
  const causa = classificarFalha({
    origem: 'PostToolUseFailure',
    componente: texto(input.tool_name, 80),
    failureClass: classeOperacional,
    classe: classeOperacional === 'tool-error' && causaDeExecucaoDemonstrada(input?.error) ? 'execucao' : null,
    evidencia: typeof input.tool_use_id === 'string' ? input.tool_use_id : null
  })
  const failure = await registrarFalha(casa, {
    agent: 'omni',
    action: `executar ${texto(input.omni_operation_class, 80) ?? texto(input.tool_name, 80) ?? 'ferramenta'}`,
    failureClass: classeDeErro(input),
    signature: assinaturaDiagnosticaFalha(input),
    evidenceId: input.tool_use_id ?? `${input.session_id}:${hash(input.error)}`
  })
  let improvement = null
  let materialization = null
  if (failure.result === 'candidate' && causa.geraLicao) {
    const toolName = texto(input.tool_name, 80) ?? 'a ferramenta'
    const failureClass = failure.pattern?.failureClass ?? classeDeErro(input)
    improvement = await proporMelhoriaOperacional(casa, {
      category: 'repeated-tool-failure',
      destination: 'procedure',
      statement: `Quando ${toolName} falhar por ${failureClass}, ${recuperacaoParaClasse(failureClass)}.`,
      patternId: failure.pattern?.id ?? null
    })
    if (improvement.candidate?.status === 'ready') {
      materialization = await materializarMelhoriaComBaselineConfigurada(casa, improvement.candidate.id)
    }
  }
  return {
    event,
    failure,
    failureCause: causa,
    improvement,
    candidateId: improvement?.candidate?.id ?? null,
    destination: improvement?.candidate?.destination ?? null,
    candidateStatus: materialization?.candidate?.status ?? improvement?.candidate?.status ?? null,
    materialization
  }
}

export async function observarInicioSubagente(casa, input) {
  return adaptarInicioSubagenteClaude(casa, input)
}

export async function observarFimSubagente(casa, input) {
  return adaptarFimSubagenteClaude(casa, input)
}

export async function observarParada(casa, input) {
  const answer = texto(input?.last_assistant_message, 1000)
  const event = await observarEvento(casa, {
    eventType: input?.hook_event_name === 'StopFailure' ? 'stop-failure' : 'stop',
    sessionId: input.session_id,
    evidenceId: `stop:${input.session_id}:${hash(answer ?? input.error ?? Date.now())}`,
    cwd: input.cwd,
    status: input?.hook_event_name === 'StopFailure' ? 'failed' : 'completed',
    summary: input?.hook_event_name === 'StopFailure'
      ? `Resposta falhou: ${texto(input?.error, 80) ?? 'unknown'}`
      : `Resposta concluida (${answer?.length ?? 0} caracteres)`
  })
  const signals = []
  const personalityResponse = input?.hook_event_name === 'Stop'
    ? await registrarUltimaRespostaPersonalidade(casa, {
        sessionId: input.session_id,
        answer: input.last_assistant_message
      }).catch(falhaSeguraDoFeedback)
    : { result: 'ignored', response: null }
  if (answer && /\b(?:quer que eu|se quiser|posso fazer|me diga se)\b/i.test(answer)) {
    signals.push(await proporMelhoriaOperacional(casa, {
      category: 'conversation-eval',
      destination: 'personality',
      statement: 'Quando a proxima acao for segura e evidente, execute-a e apresente o resultado em vez de encerrar com oferta generica.'
    }))
  }
  if (answer && answer.length < 90 && !/[.!?].*[.!?]/s.test(answer)) {
    signals.push(await proporMelhoriaOperacional(casa, {
      category: 'conversation-eval',
      destination: 'personality',
      statement: 'Dar respostas concisas com presenca, contexto e uma imagem mental natural quando isso ajudar.'
    }))
  }
  return { event, signals, personalityResponse }
}
