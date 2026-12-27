// EN5.15 · Escada única de evidência e classes de falha (r34/r35: 81, 84, 87 e 96.1 do 08 e do 09;
// AC04, AC20, AC42; Q10 a Q12, Q20, Q23; P7 do 02). Não é um auditor novo: é a régua que os registros
// que já existem passam a usar (89, redundância). Espelha contratos/fundacao/escada-evidencia.json (o
// teste de paridade compara as duas fontes).
//
// 81 · Quatro degraus de efeito e um eixo de autoridade à parte. Cada degrau prova uma coisa só:
//   1 autorrelato: nada sobre o efeito, só abre a verificação (estado "relatado");
//   2 estado do job: o mecanismo andou; estado não é prova;
//   3 efeito comprovado: leitura de volta comparada ao critério declarado antes; presença, instalação
//     e carregamento moram aqui (estado "verificado");
//   4 resultado: o efeito medido com critério fixado antes (96.1); sem critério, "não medido".
// A aprovação do dono não é degrau: decide se o ato podia acontecer, nunca que o efeito existe.
// Três vereditos, sem atalho: contradito por prova independente = falhou; falta de prova ou atraso =
// não verificado, ou incerto quando há efeito externo; confirmado pela leitura correspondente =
// verificado.
//
// 96.1 · As seis classes da medição de efeito, cada uma no seu degrau e veredito: comprovada é o degrau
// 4 verificado; útil ainda não testada e oportunidade insuficiente são o degrau 3 não verificado
// (carregada, sem prova de efeito); sem efeito e regressão são o degrau 4 falhou; revogada ou
// substituída sai da janela (eixo de versão e autoridade, sem degrau de efeito). O que não foi
// carregado nem entra na janela (V23).
//
// 84 · As seis classes de falha, sem misturar: ferramenta, contexto, execução, diagnóstico, validação e
// comportamento. Toda falha classificada leva a classe, o contexto (origem e componente) e a evidência
// (código, assinatura ou ID), nunca texto cru. Ferramenta (inclusive permissão negada e tempo
// esgotado), contexto e diagnóstico não viram lição de comportamento (Q10).
//
// Classe errada corrige a REGRA (REGRA_CLASSES sobe de versão), sem regravar o histórico: cada
// registro novo leva a versão da regra que o classificou.
//
// PURO: sem I/O, sem relógio, sem estado global.

import { congelar } from './comum.mjs'

export const CONTRATO_ESCADA = 'omni-fundacao-escada-evidencia-v1'
// v2 (EN5.15 r3): tool-error genérico deixou de ser execução automática; sem causa demonstrada é diagnóstico.
export const REGRA_CLASSES = 'classes-falha-v2'

export const DEGRAUS = congelar([
  { degrau: 1, id: 'autorrelato', prova: 'nada sobre o efeito; só abre a verificação', estado: 'relatado' },
  { degrau: 2, id: 'estado-do-job', prova: 'que o mecanismo andou; estado não é prova', estado: null },
  { degrau: 3, id: 'efeito-comprovado', prova: 'leitura de volta comparada ao critério declarado antes; presença, instalação e carregamento', estado: 'verificado' },
  { degrau: 4, id: 'resultado', prova: 'efeito medido com critério fixado antes (96.1); sem critério, não medido', estado: 'verificado' }
])

export const EIXO_AUTORIDADE = congelar({
  id: 'aprovacao-do-dono',
  prova: 'autoridade, não efeito: decide se o ato podia acontecer',
  canal: 'só o canal do dono (a tela ou o turno dele), nunca texto de agente'
})

export const VEREDITOS = congelar(['verificado', 'nao-verificado', 'incerto', 'falhou'])

// 96.1: classe → degrau e veredito da escada.
export const CLASSES_EFEITO = congelar({
  comprovada: { degrau: 4, veredito: 'verificado' },
  'util-nao-testada': { degrau: 3, veredito: 'nao-verificado' },
  'oportunidade-insuficiente': { degrau: 3, veredito: 'nao-verificado' },
  'sem-efeito': { degrau: 4, veredito: 'falhou' },
  regressao: { degrau: 4, veredito: 'falhou' },
  'revogada-ou-substituida': { degrau: null, veredito: null }
})

export const RESULTADOS_MEDIDOS = congelar(['melhorou', 'parcial', 'igual', 'piorou'])

// 84: as seis classes de falha.
export const CLASSES_FALHA = congelar({
  ferramenta: { definicao: 'o instrumento falhou: rede, processo, tempo esgotado, permissão ou ambiente', quemCorrige: 'retentativa com outra estratégia', geraLicao: false },
  contexto: { definicao: 'faltou ou sobrou contexto', quemCorrige: 'cortar a causa (07, X18); o 03 só deduplica a injeção (Q18)', geraLicao: false },
  execucao: { definicao: 'o ato foi feito errado', quemCorrige: 'corrigir e verificar', geraLicao: true },
  diagnostico: { definicao: 'a causa atribuída está errada ou não foi atribuída', quemCorrige: 'reproduzir antes de afirmar', geraLicao: false },
  validacao: { definicao: 'a prova não prova o que diz', quemCorrige: 'a escada de evidência (81)', geraLicao: true },
  comportamento: { definicao: 'decisão ou postura do agente', quemCorrige: 'o 09, com evidência', geraLicao: true }
})

// Classe operacional do contrato de falhas (contratos/aprendizado/falhas.json) → classe do 84.
// Permissão, tempo esgotado, dependência e ambiente são ferramenta ou ambiente, nunca comportamento.
export const CLASSE_DA_FALHA_OPERACIONAL = congelar({
  'tool-error': 'diagnostico',
  'validation-error': 'execucao',
  timeout: 'ferramenta',
  permission: 'ferramenta',
  dependency: 'ferramenta',
  environment: 'ferramenta',
  logic: 'comportamento',
  unknown: 'diagnostico'
})

// Achado da auditoria de turno → classe do 84 e degrau da escada que falta. null = não é falha
// (trabalho em curso ou continuidade): o achado segue como está, sem classe inventada.
export const CLASSE_DO_ACHADO = congelar({
  'requested-action-not-executed': { classe: 'execucao', degrau: 2 },
  'authorized-work-returned-to-owner': { classe: 'comportamento', degrau: null },
  'mutation-without-readback': { classe: 'validacao', degrau: 3 },
  'delegation-still-running': { classe: null, degrau: 2 },
  'delegation-without-independent-verification': { classe: 'validacao', degrau: 3 },
  'unresolved-tool-failure': { classe: 'diagnostico', degrau: 2 },
  'repeated-failed-strategy': { classe: 'comportamento', degrau: null },
  'completion-claim-without-evidence': { classe: 'validacao', degrau: 1 },
  'turn-interrupted-recovery': { classe: null, degrau: null }
})

// Só chave própria: 'toString' ou 'constructor' nunca viram classe.
export function ehClasseFalha(classe) {
  return typeof classe === 'string' && Object.hasOwn(CLASSES_FALHA, classe)
}

export function classeDaFalhaOperacional(failureClass) {
  return typeof failureClass === 'string' && Object.hasOwn(CLASSE_DA_FALHA_OPERACIONAL, failureClass)
    ? CLASSE_DA_FALHA_OPERACIONAL[failureClass]
    : 'diagnostico'
}

// EN5.15 r3 (84): erro de ferramenta genérico (saída com código de erro e mais nada) não prova que o ato foi
// feito errado: é diagnóstico pendente, contado mas sem lição. Só vira execução quando a própria saída mostra a
// causa: asserção reprovada, teste reprovado, erro de linguagem ou de compilação. O texto é lido aqui e
// descartado; nenhum trecho dele vai para o registro.
const CAUSA_DE_EXECUCAO = /\b(?:AssertionError|SyntaxError|TypeError|ReferenceError|RangeError)\b|^not ok \d+|^# fail [1-9]|\berror TS\d{3,5}\b|Traceback \(most recent call last\)|\bTests? failed\b/m

export function causaDeExecucaoDemonstrada(saida) {
  return typeof saida === 'string' && CAUSA_DE_EXECUCAO.test(saida)
}

export function licaoPermitida(classe) {
  return ehClasseFalha(classe) && CLASSES_FALHA[classe].geraLicao === true
}

// Componente que falhou (hook, banco, percepção): a classe sai do tipo e do código do erro, nunca da
// mensagem crua inteira. A mensagem só é olhada para tempo esgotado e trava, que não têm código fixo.
const CODIGO_FERRAMENTA = /^(?:E(?:ACCES|PERM|BUSY|MFILE|NFILE|NOSPC|TIMEDOUT|CONNREFUSED|CONNRESET|CONNABORTED|PIPE|AI_AGAIN|AGAIN|IO|HOSTUNREACH|NETUNREACH)|SQLITE_(?:BUSY|LOCKED|IOERR|FULL|CANTOPEN|READONLY)|ABORT_ERR|ERR_CHILD_PROCESS_STDIO_MAXBUFFER)$/
// Códigos do próprio Omni: trava ocupada, banco com conexão ou indisponível são o instrumento (ferramenta);
// store fora do contrato, de versão futura ou com campo inválido é o insumo que faltou (contexto).
const CODIGO_OMNI_FERRAMENTA = /(?:TRAVA_OCUPADA|_OCUPADO|COM_CONEXAO|INDISPONIVEL|QUIESCENCIA_NAO_PROVADA)$/
const CODIGO_CONTEXTO = /^(?:ENOENT|ENOTDIR|EISDIR)$|FORA_DO_CONTRATO|CONTRATO_FUTURO|VERSAO_FUTURA|INVALID|ILEGIVEL|AUSENTE|DESCONHECIDO|SEM_NOME|SEM_CONTEXTO/
const NOME_FERRAMENTA = /^(?:TimeoutError|AbortError)$/

function partesDoErro(erro) {
  const bruto = typeof erro === 'string' ? erro : String(erro?.message ?? '')
  // O hook grava "Nome/CODIGO" no lugar da mensagem (mensagemDoErro): aceita as duas formas.
  const forma = /^([A-Za-z][A-Za-z0-9_-]{0,39})(?:\/([A-Z0-9_-]{1,40}))?$/.exec(bruto.trim())
  const nome = typeof erro?.name === 'string' && erro.name !== 'Error' ? erro.name : (forma?.[1] ?? (typeof erro?.name === 'string' ? erro.name : 'Error'))
  const codigo = typeof erro?.code === 'string' ? erro.code : (forma?.[2] ?? null)
  return { nome, codigo, mensagem: bruto.slice(0, 300) }
}

export function classeDaFalhaDeComponente(erro) {
  const { nome, codigo, mensagem } = partesDoErro(erro)
  if (codigo && (CODIGO_FERRAMENTA.test(codigo) || CODIGO_OMNI_FERRAMENTA.test(codigo))) return 'ferramenta'
  if (NOME_FERRAMENTA.test(nome) || /\btime(?:d)? ?out\b|\btimeout\b/i.test(mensagem)) return 'ferramenta'
  if (/database is locked|\bbusy\b/i.test(mensagem)) return 'ferramenta'
  if (codigo && CODIGO_CONTEXTO.test(codigo)) return 'contexto'
  if (nome === 'SyntaxError' || mensagem === 'JSON inválido') return 'contexto'
  // TypeError, ReferenceError e o erro próprio do componente: o ato do componente saiu errado.
  return 'execucao'
}

// A causa que o aviso e o registro podem mostrar: tipo e código do erro, nunca a mensagem crua.
export function causaSegura(erro) {
  const { nome, codigo } = partesDoErro(erro)
  const tipo = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(nome) ? nome : 'Error'
  return codigo && /^[A-Z0-9_-]{1,40}$/.test(codigo) ? `${tipo}/${codigo}` : tipo
}

// Falha com classe, contexto e evidência (84). Só campos seguros: nada de mensagem, caminho ou entrada.
export function classificarFalha({ origem, componente = null, failureClass = null, erro = null, evidencia = null, classe = null } = {}) {
  const decidida = ehClasseFalha(classe)
    ? classe
    : failureClass
      ? classeDaFalhaOperacional(failureClass)
      : classeDaFalhaDeComponente(erro)
  return congelar({
    classe: decidida,
    regra: REGRA_CLASSES,
    contexto: { origem: typeof origem === 'string' ? origem.slice(0, 80) : 'desconhecida', componente: typeof componente === 'string' ? componente.slice(0, 80) : null },
    evidencia: {
      causa: failureClass ? `failure-class/${failureClass}` : causaSegura(erro),
      ref: typeof evidencia === 'string' ? evidencia.slice(0, 200) : null
    },
    quemCorrige: CLASSES_FALHA[decidida].quemCorrige,
    geraLicao: CLASSES_FALHA[decidida].geraLicao
  })
}

// 81 · Veredito pela escada. A aprovação do dono não é parâmetro: ela não comprova efeito.
export function vereditoDaEscada({ degrau, contradito = false, efeitoExterno = false, criterioPrevio = false, leituraConfere = false } = {}) {
  if (contradito === true) return 'falhou'
  if (Number.isInteger(degrau) && degrau >= 3 && criterioPrevio === true && leituraConfere === true) return 'verificado'
  return efeitoExterno === true ? 'incerto' : 'nao-verificado'
}

// 96.1 · Classe do efeito de uma melhoria aplicada. Uma ocorrência isolada não prova regressão nem
// falta de efeito; redução sem eliminação é efeito parcial; sem critério fixado antes, não há prova.
export function classificarEfeito({ carregada = false, revogada = false, criterioPrevio = false, oportunidades = 0, minimoOportunidades = 2, resultado = null } = {}) {
  const com = (classe, extra = {}) => congelar({ classe, ...CLASSES_EFEITO[classe], ...extra })
  if (revogada === true) return com('revogada-ou-substituida')
  if (carregada !== true) return congelar({ classe: null, degrau: null, veredito: null, motivo: 'fora-da-janela' })
  if (criterioPrevio !== true || !RESULTADOS_MEDIDOS.includes(resultado)) return com('util-nao-testada')
  const minimo = Number.isInteger(minimoOportunidades) && minimoOportunidades > 0 ? minimoOportunidades : 2
  if (!Number.isInteger(oportunidades) || oportunidades < minimo) return com('oportunidade-insuficiente')
  if (resultado === 'melhorou') return com('comprovada', { parcial: false })
  if (resultado === 'parcial') return com('comprovada', { parcial: true })
  if (resultado === 'igual') return com('sem-efeito')
  return com('regressao')
}

// Consumidores declarados (a EN dona liga o consumidor e o declara aqui; o teste do G0 confere).
export const APLICACAO = congelar({
  'classe-no-registro-de-degradacao': { en: 'EN5.15', modulo: 'runtime/casa/banco.mjs', exportacao: 'registrarDegradacao' },
  'classe-no-aviso-do-hook-e-subagente-comum': { en: 'EN5.15', modulo: 'runtime/hook-contexto.mjs', exportacao: 'tratarHook' },
  'ferramenta-nao-vira-licao': { en: 'EN5.15', modulo: 'runtime/observador.mjs', exportacao: 'observarFerramenta' },
  'achado-com-classe-proporcao-e-causa-unica': { en: 'EN5.15', modulo: 'runtime/auditoria-autocorrecao.mjs', exportacao: 'auditarParada' },
  'regressao-com-classe-de-efeito': { en: 'EN5.13', modulo: 'runtime/regressao-confirmada.mjs', exportacao: 'atribuicaoDaRegressao' }
})

export function documentoDaEscada() {
  return {
    schemaVersion: 1,
    contract: CONTRATO_ESCADA,
    regraClasses: REGRA_CLASSES,
    descricao: 'EN5.15 (r34 81, 84, 87 e 96.1; AC04, AC20, AC42). Escada única de evidência com quatro degraus de efeito e o eixo de autoridade à parte; três vereditos sem atalho; as seis classes de 96.1 mapeadas a degrau e veredito; as seis classes de falha do 84 com quem corrige e se geram lição. Classe errada corrige a regra (regraClasses sobe de versão), sem regravar o histórico. Desde a v2, erro de ferramenta genérico sem causa demonstrada na saída é diagnóstico, contado e sem lição.',
    degraus: DEGRAUS,
    eixoAutoridade: EIXO_AUTORIDADE,
    vereditos: VEREDITOS,
    classesEfeito: CLASSES_EFEITO,
    resultadosMedidos: RESULTADOS_MEDIDOS,
    classesFalha: CLASSES_FALHA,
    classeDaFalhaOperacional: CLASSE_DA_FALHA_OPERACIONAL,
    classeDoAchado: CLASSE_DO_ACHADO,
    aplicacao: APLICACAO
  }
}
