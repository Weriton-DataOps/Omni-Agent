import { createHash } from 'node:crypto'

import { pareceConterSegredo, registrarMemoriaAnalisada } from './memoria.mjs'
import { guardarNaSessao } from './memoria-sessao.mjs'
import { normalizarNome, resolverProjeto } from './percepcao/projetos.mjs'
import { registrarRecibo } from './recibos-evolucao.mjs'
import { ownerStatement } from '../dist/core/personality/owner-feedback.js'
import { declaredProjectFact, isTransientMemory } from '../dist/core/memory/extraction-signals.js'

export const MEMORY_WRITE_PIPELINE_VERSION = 2

/**
 * EN5.4 (04·M1) · ID de ocorrência de um prompt: sessão + impressão do prompt, o mesmo para o hook (ao
 * vivo) e para a varredura diária (relendo a transcrição). Reenvio do mesmo evento dá o mesmo ID e não
 * conta como ocorrência nova. Sem sessão não há como afirmar a identidade do evento: null.
 */
export function idDeOcorrenciaDoPrompt(sessionId, prompt) {
  const sessao = typeof sessionId === 'string' ? sessionId.trim() : ''
  const texto = typeof prompt === 'string' ? prompt.trim() : ''
  if (!sessao || !texto) return null
  const impressao = createHash('sha256').update(texto, 'utf8').digest('hex')
  return `occ-${createHash('sha256').update(`prompt:${sessao}:${impressao}`, 'utf8').digest('hex').slice(0, 32)}`
}

/**
 * EN5.4 (04·M1, revisão r3) · Ocorrência de um prompt com a identidade do evento quando o host a dá
 * (UserPromptSubmit.prompt_id; na transcrição, promptId): dois pedidos iguais e independentes na mesma
 * sessão são duas ocorrências, e o replay do mesmo evento é uma. Sem ela, cai no ID textual (sessão +
 * texto) e a deduplicação é conservadora. Devolve { id, textual, deduplicacao } ou null sem sessão.
 */
export function ocorrenciaDoPrompt(sessionId, prompt, eventoId = null) {
  const textual = idDeOcorrenciaDoPrompt(sessionId, prompt)
  if (!textual) return null
  const evento = typeof eventoId === 'string' || typeof eventoId === 'number' ? String(eventoId).trim() : ''
  if (!evento) return { id: textual, textual, deduplicacao: 'conservadora' }
  const id = `occ-${createHash('sha256').update(`evento:${sessionId.trim()}:${evento}`, 'utf8').digest('hex').slice(0, 32)}`
  return { id, textual, deduplicacao: 'evento' }
}

// G6 (captura de preferência duradoura): formas naturais de o dono declarar uma regra que vale dali em diante.
// O sinal automático (preferência do dono, escopo user, autoconfirmada) só vale com marcador de dono ou de
// escopo duradouro na própria frase; "sempre" ou "daqui em diante" soltos numa descrição não bastam.
// 0.47.9: "quero que cada/toda ..." e "daqui em diante + toda/cada ..." saíram do sinal automático (pegavam
// pedido de escopo local, "quero que cada PR deste pacote ...", e descrição local, "daqui em diante toda
// chamada deste módulo ..."). Frase com escopo local ou atribuída a terceiro nunca entra por aqui: segue pelos
// caminhos de sempre (candidata, trabalho ou sessão).
const DECLARACAO_DURADOURA_DO_DONO = [
  /(?<!\bnao (?:e|eh|era|foi) (?:uma |a )?)\b(?:minha preferencia|preferencia minha)\b/,
  /\bvale (?:para|pra|em) (?:todos os meus projetos|qualquer projeto meu)\b/,
  /^(?:sempre|nunca),? (?:comece|comecem|termine|terminem|use|usem|escreva|escrevam|responda|respondam|coloque|coloquem|ponha|ponham|inclua|incluam|mantenha|mantenham|deixe|deixem|evite|evitem|prefira|traga|tragam|mostre|mostrem|cite|citem|siga|sigam)\b/,
  /\bquero que (?:\S+ ){0,4}?(?:sempre|nunca)\b/
]
const ESCOPO_LOCAL = /\b(?:dest[ea]s?|nest[ea]s?|dess[ea]s?|ness[ea]s?)\b|\b(?:est[ea]|ess[ea]) (?:pr|pacote|entrega|arquivo|modulo|tarefa|sessao|trabalho|sprint|branch|ramo|tela|demanda|release|versao)\b/
const FALA_DE_TERCEIRO = /^(?:segundo|conforme|de acordo com)\b|(?<!\beu )\b(?:disse|falou|escreveu|pediu|comentou|avisou)\b/

function declaracaoDuradouraDoDono(normalized) {
  if (ESCOPO_LOCAL.test(normalized) || FALA_DE_TERCEIRO.test(normalized)) return false
  return DECLARACAO_DURADOURA_DO_DONO.some((pattern) => pattern.test(normalized))
}

// EN5.4/EN5.11 (04·M6): as várias formas de dizer "só por agora" (sessão, chat, conversa, "por enquanto",
// "até eu avisar"). A captura manda para a sessão; a regra global do SessionStart as deixa de fora.
const SO_POR_AGORA = /\b(?:so nesta sessao|somente nesta sessao|so agora|hoje apenas|temporariamente|nesta sessao|por enquanto|neste chat|nesta conversa|(?:durante (?:esta|essa)|pelo resto d(?:esta|essa)) (?:conversa|sessao)|ate eu avisar)\b/

/**
 * G6 (regras globais no SessionStart) · O texto guardado é regra duradoura declarada pelo dono, pelo mesmo
 * critério da captura: marcador de dono ou de escopo duradouro, sem escopo local, sem fala de terceiro e sem
 * "só por agora". Função pura: só olha o texto.
 */
export function ehRegraGlobalDeclarada(texto) {
  if (typeof texto !== 'string' || !texto.trim()) return false
  const normalizado = normalizar(texto)
  if (SO_POR_AGORA.test(normalizado) || isTransientMemory(texto)) return false
  return declaracaoDuradouraDoDono(normalizado)
}

// A moldura da declaração (marcadores e verbos de regra) e palavras vazias não dizem o assunto da regra.
const MOLDURA_DA_REGRA = new Set([
  'uma', 'minha', 'preferencia', 'vale', 'para', 'pra', 'todos', 'todas', 'meus', 'projetos', 'qualquer', 'projeto',
  'meu', 'sempre', 'nunca', 'quero', 'que', 'daqui', 'diante', 'partir', 'agora', 'isso', 'toda', 'todo', 'cada',
  'com', 'por', 'sem', 'dos', 'das', 'nos', 'nas', 'num', 'numa', 'pelo', 'pela', 'ele', 'ela', 'voce', 'omni',
  'comece', 'comecem', 'comeca', 'termine', 'terminem', 'use', 'usem', 'escreva', 'escrevam', 'coloque', 'coloquem',
  'ponha', 'ponham', 'inclua', 'incluam', 'mantenha', 'mantenham', 'deixe', 'deixem', 'evite', 'evitem', 'prefira',
  'traga', 'tragam', 'mostre', 'mostrem', 'cite', 'citem', 'siga', 'sigam', 'fica', 'ficam', 'tem', 'ter', 'seja',
  'sejam', 'venha', 'venham', 'leva', 'levam', 'sai', 'saem'
])
const PALAVRAS_DO_ASSUNTO = 4
// A regra universal fala da própria resposta ao dono; o resto é temático (na dúvida, temático: é a forma
// inerte, que só vale quando a tarefa toca o assunto). Critério estrutural, sem motor semântico: "resposta"
// só é a resposta ao dono quando nada a qualifica, isto é, quando depois dela vem o fim da frase, pontuação
// ou um verbo/advérbio da própria regra ("as respostas sempre tragam", "toda resposta termina"). Com
// qualificador ("respostas HTTP", "respostas de SQL", "resposta da API") é o assunto de uma tarefa: temática.
const SOBRE_A_RESPOSTA = /\b(?:respostas?|responda|respondam)\b(?=\s*(?:$|[.,;:!?)]|(?:sempre|nunca|tragam?|terminem?|termina|comecem?|comeca|sejam?|venham?|tenham?|levem?|saiam?|fiquem?|usem?|citem?|mostrem?|em (?:portugues|ingles|espanhol))\b))/

/**
 * G6 (regras globais no SessionStart) · Alcance da regra declarada: 'universal' (vale em qualquer tarefa) ou
 * 'tematica' (só quando a tarefa envolver o assunto). O assunto é o texto sem a moldura da declaração.
 * Devolve null quando o texto não é regra global declarada.
 */
export function alcanceDaRegraGlobal(texto) {
  if (!ehRegraGlobalDeclarada(texto)) return null
  const normalizado = normalizar(texto)
  const assunto = [...new Set(normalizado.replace(/[^a-z0-9\s]/g, ' ').split(' ')
    .filter((palavra) => palavra.length >= 3 && !MOLDURA_DA_REGRA.has(palavra)))]
    .slice(0, PALAVRAS_DO_ASSUNTO)
  return { alcance: SOBRE_A_RESPOSTA.test(normalizado) ? 'universal' : 'tematica', assunto }
}

/**
 * G6 (regras globais no SessionStart) · A regra sem a moldura da declaração: "Uma preferência minha, que vale
 * para todos os meus projetos daqui em diante: <regra>" vira "<regra>". Só corta quando tudo antes dos dois
 * pontos é moldura (nenhuma palavra de assunto) e sobra regra depois; senão, devolve o texto inteiro.
 */
export function corpoDaRegraGlobal(texto) {
  if (typeof texto !== 'string') return ''
  const doisPontos = texto.indexOf(':')
  if (doisPontos < 0) return texto
  const moldura = normalizar(texto.slice(0, doisPontos)).replace(/[^a-z0-9\s]/g, ' ').split(' ').filter((palavra) => palavra.length >= 3)
  const corpo = texto.slice(doisPontos + 1).trim()
  return moldura.length > 0 && moldura.every((palavra) => MOLDURA_DA_REGRA.has(palavra)) && corpo.length >= 12 ? corpo : texto
}

const SINAIS = [
  {
    type: 'preference',
    pattern: { test: declaracaoDuradouraDoDono },
    confidence: 0.9,
    importance: 0.75
  },
  {
    type: 'preference',
    pattern: /\b(?:eu\s+)?(?:prefiro|gosto de|nao gosto de|minha preferencia|nao quero|quero que voce|quero que o omni|me explique sempre)\b/,
    confidence: 0.9,
    importance: 0.75
  },
  {
    type: 'procedural',
    pattern: /\b(?:sempre que|quando eu disser|de agora em diante|da proxima vez|o procedimento|passo a passo)\b/,
    confidence: 0.85,
    importance: 0.85
  },
  {
    type: 'objective',
    pattern: /\b(?:meu objetivo|o objetivo|minha meta|a intencao|quero construir|estou construindo|quero chegar)\b/,
    confidence: 0.82,
    importance: 0.85
  },
  {
    type: 'capability',
    pattern: /\b(?:agora voce consegue|voce aprendeu a|funcionou quando|passou a conseguir)\b/,
    confidence: 0.72,
    importance: 0.75
  },
  {
    type: 'semantic',
    pattern: /\b(?:aprendi que|descobri que|fica definido que|lembre que)\b/,
    confidence: 0.76,
    importance: 0.7
  },
  {
    type: 'episodic',
    pattern: /\b(?:percebi que|na ultima vez|aconteceu quando|ontem funcionou)\b/,
    confidence: 0.65,
    importance: 0.55
  }
]

function normalizar(texto) {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function arredondar(valor) {
  return Math.round(valor * 100) / 100
}

function escopoValido(scope) {
  return Boolean(
    scope &&
      ['user', 'project', 'task', 'environment'].includes(scope.type) &&
      (scope.type === 'user' || (typeof scope.id === 'string' && scope.id.trim()))
  )
}

// Texto comparável com os nomes do registro: mesma normalização do registro (caixa, espaços; acento conta)
// e pontuação vira espaço, para o nome casar como frase inteira e nunca como pedaço de palavra.
function paraBusca(valor) {
  const nome = normalizarNome(valor)
  return nome ? nome.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : ''
}

/**
 * EN5.4 (04·M5) · Projeto de que a frase fala, pelo registro de projetos do EN5.3 (a mesma fonte do turno):
 * os nomes e apelidos do registro citados na frase, cada um resolvido por resolverProjeto({ nome }). Um
 * projeto só, resolvido: { estado: 'resolvido', projetoId }. Nome que o registro dá a dois projetos, ou
 * dois projetos citados: { estado: 'ambiguo-pendente' }. Nenhum citado: null. Não há regra por palavra.
 */
function projetoCitado(registro, original) {
  if (!registro || !Array.isArray(registro.projetos) || registro.projetos.length === 0) return null
  const frase = ` ${paraBusca(original)} `
  const nomes = new Set()
  for (const projeto of registro.projetos) {
    for (const nome of [projeto.nome, ...(Array.isArray(projeto.nomes) ? projeto.nomes : [])]) {
      const alvo = paraBusca(nome)
      if (alvo && frase.includes(` ${alvo} `)) nomes.add(nome)
    }
  }
  if (nomes.size === 0) return null
  const resolucoes = [...nomes].map((nome) => resolverProjeto(registro, { nome }))
  const ids = new Set(resolucoes.flatMap((resolucao) => resolucao.candidatos))
  if (ids.size === 1 && resolucoes.every((resolucao) => resolucao.estado === 'resolvido')) {
    return { estado: 'resolvido', projetoId: resolucoes[0].projetoId }
  }
  return { estado: 'ambiguo-pendente', candidatos: [...ids].sort() }
}

/**
 * Escopo da frase na escrita. Fato declarado de projeto ("o banco do X usa ...") resolve o nome X pelo
 * registro; preferência que cita um projeto do registro fica nele. Sem registro, o comportamento de antes
 * (o fato leva o nome; o resto, o escopo pedido). Ambíguo ou desconhecido com registro: fica pendente, sem
 * autoconfirmar, e nunca escolhe um projeto.
 */
function escopoDaFrase(original, fact, scope, registro, registroIndisponivel = false) {
  // EN5.4 (04·M5, revisão r3): registro que falhou na leitura não é registro vazio. Sem ele não há como
  // saber se a frase fala de um projeto: nada se autoconfirma e o motivo fica na validação.
  if (registroIndisponivel) {
    return { scope: fact ? { type: 'project', id: fact.project } : scope, razoes: ['project-registry-unavailable'], pendente: true }
  }
  const temRegistro = Boolean(registro && Array.isArray(registro.projetos) && registro.projetos.length)
  if (fact) {
    if (!temRegistro) return { scope: { type: 'project', id: fact.project }, razoes: [], pendente: false }
    const resolucao = resolverProjeto(registro, { nome: fact.project })
    return resolucao.estado === 'resolvido'
      ? { scope: { type: 'project', id: resolucao.projetoId }, razoes: ['project-scope-from-registry'], pendente: false }
      : { scope: { type: 'project', id: fact.project }, razoes: ['project-scope-pending'], pendente: true }
  }
  const citado = projetoCitado(registro, original)
  if (!citado) return { scope, razoes: [], pendente: false }
  if (citado.estado === 'resolvido') {
    return { scope: { type: 'project', id: citado.projetoId }, razoes: ['project-scope-from-registry'], pendente: false }
  }
  return { scope, razoes: ['project-scope-pending'], pendente: true }
}

const DURACAO_DE_SESSAO = 'sessao'
// Os mesmos tipos que a varredura diária grava no projeto da atividade (varredura-diaria.mjs).
const TIPOS_DE_TRABALHO = new Set(['objective', 'episodic', 'semantic', 'capability'])

export function analisarExperiencia(texto, { scope = { type: 'user' }, registroProjetos = null, duracao = null } = {}) {
  return analisarExperiencias(texto, { scope, registroProjetos, duracao })[0] ?? { result: 'discarded', reason: 'no-memory-signal' }
}

/**
 * Opções: scope (escopo pedido), registroProjetos (EN5.3; resolve o projeto citado na escrita) e duracao
 * ('sessao' é o sinal estruturado de que tudo o que a mensagem declara vale só para a sessão: 04·M6).
 * Unidade só da sessão sai como { result: 'session', text, type, reason } e nunca como 'validated'.
 */
export function analisarExperiencias(texto, { scope = { type: 'user' }, escopoDeTrabalho = null, registroProjetos = null, registroIndisponivel = false, duracao = null } = {}) {
  const soDaSessao = duracao === DURACAO_DE_SESSAO
  const bruto = typeof texto === 'string' ? texto.trim() : ''
  if (!bruto) return [{ result: 'discarded', reason: 'empty' }]
  if (bruto.startsWith('/')) return [{ result: 'discarded', reason: 'command' }]
  if (pareceConterSegredo(bruto)) return [{ result: 'refused', reason: 'possible-secret' }]
  if (!escopoValido(scope)) return [{ result: 'discarded', reason: 'invalid-scope' }]
  if (bruto.length > 4_000) return [{ result: 'discarded', reason: 'experience-too-long' }]

  const units = bruto
    .split(/(?:\r?\n)+|(?<=[.!?])\s+/u)
    .map((unit) => unit.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const analyses = units.flatMap((original) => {
    original = ownerStatement(original).trim()
    if (!original) return []
    const normalized = normalizar(original)
    // A question can contain words such as "posso", "salvar" or "lembrar"
    // without defining anything durable.  Retain explicit statements in a
    // mixed message, but never turn a bare question into a permanent fact.
    const pergunta = /\?\s*$/u.test(original)
    const fact = pergunta ? null : declaredProjectFact(original)
    const signal = fact ? { type: 'semantic', confidence: 0.9, importance: 0.8 } : SINAIS.find((candidate) => candidate.pattern.test(normalized))
    // EN5.4 (04·M6): com o sinal estruturado de sessão, toda declaração da mensagem fica na sessão, diga-se
    // como se disser; sem ele, a palavra-chave de transitoriedade de antes continua valendo (S4).
    if (soDaSessao) {
      if (pergunta || original.length < 12 || original.length > 800) return []
      return [{ result: 'session', reason: 'structured-session-scope', text: original, type: signal?.type ?? 'semantic' }]
    }
    if (isTransientMemory(original)) return [{ result: 'transient', reason: 'explicitly-transient', ...(signal && !pergunta ? { text: original, type: signal.type } : {}) }]
    if (pergunta) return []
    if (!signal) return []
    // EN5.4/EN5.11 (04·M6): o hook não recebe sinal estruturado de duração do host; as várias formas de dizer
    // "só por agora" (sessão, chat, conversa, "por enquanto", "até eu avisar") ficam na sessão, nunca no banco.
    if (SO_POR_AGORA.test(normalized)) {
      return [{ result: 'transient', reason: 'explicitly-transient', text: original, type: signal.type }]
    }
    if (original.length < 12 || original.length > 800) return []
    // G6 (S2): objetivo, episódio, fato e capacidade são do trabalho da pasta em que nasceram, como na
    // varredura diária; sem citar projeto, ficam no projeto do turno (escopoDeTrabalho) e não viram do dono.
    const padrao = escopoDeTrabalho && TIPOS_DE_TRABALHO.has(signal.type) ? escopoDeTrabalho : scope
    const escopo = escopoDaFrase(original, fact, padrao, registroProjetos, registroIndisponivel)

    const specificity = Math.min(1, Math.max(0.35, original.length / 240))
    const score = arredondar(signal.confidence * 0.5 + signal.importance * 0.35 + specificity * 0.15)
    if (score < 0.6) return []
    // G6 (fala de terceiro): "Segundo o Carlos, prefiro ..." não é declaração do dono por sinal nenhum. A
    // FALA_DE_TERCEIRO já barrava o sinal duradouro; agora barra também o "prefiro" e os demais marcadores.
    // Fica no caminho da fonte de terceiro (unverifiedSource, M10): candidata pendente, que não se
    // autoconfirma na primeira vez nem pela repetição, até uma fonte do dono.
    const deTerceiro = FALA_DE_TERCEIRO.test(normalized)
    const explicitDeclaration = !deTerceiro && (Boolean(fact) || declaracaoDuradouraDoDono(normalized) || /\b(?:lembre|guarde|registre|fica definido|de agora em diante|sempre que|quando eu disser|prefiro|nao quero|quero que voce|quero que o omni|o objetivo|a intencao|me explique sempre)\b/.test(normalized))
    return [{
      result: 'validated',
      text: original,
      type: signal.type,
      scope: escopo.scope,
      confidence: arredondar(signal.confidence),
      importance: arredondar(signal.importance),
      score,
      autoConfirm: explicitDeclaration && score >= 0.72 && !escopo.pendente,
      source: 'user-prompt-pipeline-v2',
      evidenceKind: explicitDeclaration ? 'owner-declaration' : 'observed-user-signal',
      ...(deTerceiro ? { unverifiedSource: true } : {}),
      validationReasons: [
        'persistent-language-signal',
        `pipeline-score:${score.toFixed(2)}`,
        ...escopo.razoes,
        ...(explicitDeclaration && !escopo.pendente ? ['owner-declaration-auto-confirmed'] : []),
        ...(deTerceiro ? ['third-party-attribution'] : [])
      ]
    }]
  })
  return analyses.length ? analyses : [{ result: 'discarded', reason: 'no-memory-signal' }]
}

// O registro de projetos vem pronto (registroProjetos) ou por um leitor (lerRegistroProjetos, o mesmo em
// cache do turno). Registro ilegível não derruba a escrita, mas também não vira registro vazio: a frase
// segue sem autoconfirmar (project-registry-unavailable), e quem lê o registro no turno
// (percepcao-projeto) anota a degradação.
async function registroDaEscrita(options) {
  if (options.registroProjetos) return { registro: options.registroProjetos, indisponivel: false }
  if (typeof options.lerRegistroProjetos !== 'function') return { registro: null, indisponivel: false }
  try {
    return { registro: await options.lerRegistroProjetos(), indisponivel: false }
  } catch {
    return { registro: null, indisponivel: true }
  }
}

/**
 * EN5.4 (04·M6, revisão r3) · Projeto da memória só da sessão. Preferência global da sessão (globalNaSessao)
 * vale em qualquer projeto dela: projectId null. Senão, o projeto citado na frase pelo registro ou, sem
 * citação, o projeto do turno (cwd resolvido pelo registro). Registro indisponível, citação ambígua ou cwd
 * não resolvido (ambíguo ou não cadastrado): escopo pendente, que não entra em turno nenhum. Sem cwd:
 * sem projeto, só em turno sem projeto. Só o globalNaSessao explícito grava scopeGlobal e vale em todos.
 */
function projetoDaMemoriaDaSessao(texto, registro, indisponivel, options) {
  if (options.globalNaSessao === true) return { projectId: null, escopoPendente: false, escopoGlobal: true }
  if (indisponivel) return { projectId: null, escopoPendente: true }
  const citado = projetoCitado(registro, texto)
  if (citado?.estado === 'resolvido') return { projectId: citado.projetoId, escopoPendente: false }
  if (citado) return { projectId: null, escopoPendente: true }
  // Turno sem cwd (canal sem pasta, como o WhatsApp): não há pergunta de projeto. A memória fica sem projeto
  // e só entra em turno também sem projeto da mesma sessão; nunca vale em Alfa ou Beta.
  if (!(typeof options.cwd === 'string' && options.cwd)) return { projectId: null, escopoPendente: false }
  const doTurno = resolverProjeto(registro, { caminho: options.cwd, maquina: options.maquina ?? null })
  // a585: cwd ambíguo ou pasta não cadastrada não são preferência global da sessão; só o
  // globalNaSessao explícito vale em qualquer projeto. Projeto incerto fica pendente e não entra em turno nenhum.
  if (doTurno?.estado === 'resolvido') return { projectId: doTurno.projetoId, escopoPendente: false }
  return { projectId: null, escopoPendente: true }
}

export async function processarExperiencia(casa, texto, options = {}) {
  const { registro: registroProjetos, indisponivel } = await registroDaEscrita(options)
  // G6 (S2): o hook não pede escopo; com o cwd do turno, a memória de trabalho fica no projeto dele (o caminho,
  // como a varredura grava; a leitura o resolve pelo registro quando houver). Escopo pedido explícito vence.
  const escopoDeTrabalho = options.scope === undefined && typeof options.cwd === 'string' && options.cwd.trim()
    ? { type: 'project', id: options.cwd }
    : null
  const analyses = analisarExperiencias(texto, { ...options, escopoDeTrabalho, registroProjetos, registroIndisponivel: indisponivel })
  // EN5.4 (04·M6): o que vale só para a sessão fica no escopo dela (arquivo efêmero da sessão) e nunca
  // chega a registrar(): 0 escrita no omni.db e no memory.json. Sem ID de sessão, só não persiste.
  const daSessao = analyses.filter((analysis) => (analysis.result === 'session' || analysis.result === 'transient') && analysis.text)
    .map((analysis) => ({ ...analysis, ...projetoDaMemoriaDaSessao(analysis.text, registroProjetos, indisponivel, options) }))
  const sessao = daSessao.length ? guardarNaSessao(casa, options.sessionId, daSessao) : null
  const valid = analyses.filter((analysis) => analysis.result === 'validated')
  if (!valid.length) {
    const analysis = analyses[0]
    return {
      result: sessao?.result === 'session-scoped' ? 'session-scoped' : analysis.result === 'session' ? 'transient' : analysis.result,
      reason: analysis.reason,
      score: analysis.score ?? null,
      classification: null,
      memory: null,
      sessionMemories: sessao?.memories ?? [],
      pipelineVersion: MEMORY_WRITE_PIPELINE_VERSION
    }
  }

  const stored = []
  const occurrenceId = typeof options.occurrenceId === 'string' && options.occurrenceId ? options.occurrenceId : null
  const occurrence = options.ocorrencia && typeof options.ocorrencia.id === 'string' ? options.ocorrencia : null
  for (const analysis of valid) stored.push(await registrarMemoriaAnalisada(casa, { ...analysis, occurrenceId, occurrence }))
  // Recibo-com-veto (10/10/2026): toda confirmação feita pelo pipeline — seja na primeira captura
  // de uma declaração persistente, seja por evidência repetida de um candidato — entra no ledger de
  // autoevolução para o dono ver no radar e vetar. O filtro de segredo já rodou antes; aqui nada
  // reavalia o texto. A gravação do recibo é opcional: sua falha jamais invalida a memória gravada.
  for (const item of stored) {
    if (!['confirmed', 'auto-confirmed'].includes(item.result) || !item.memory?.id) continue
    try {
      await registrarRecibo(casa, {
        kind: 'memory-confirm',
        summary: `Confirmei sozinho uma memória: "${String(item.memory.text ?? '').slice(0, 180)}"`,
        reason: item.result === 'auto-confirmed'
          ? `Candidato reapareceu (${item.memory.occurrences} ocorrências) sem contraevidência.`
          : 'Declaração persistente capturada e confirmada sem comando explícito do dono.',
        subjectId: item.memory.id,
        revert: { strategy: 'memory-unconfirm', ref: item.memory.id }
      })
    } catch {
      // Retrovisor opcional: um recibo que não grava não pode derrubar a memória já persistida.
    }
  }
  return {
    result: stored.some((item) => ['confirmed', 'auto-confirmed'].includes(item.result)) ? 'confirmed' : stored[0].result,
    reason: null,
    score: valid[0].score,
    classification: valid[0].type,
    classifications: valid.map((item) => item.type),
    memory: stored[0].memory,
    memories: stored.map((item) => item.memory),
    sessionMemories: sessao?.memories ?? [],
    pipelineVersion: MEMORY_WRITE_PIPELINE_VERSION
  }
}
