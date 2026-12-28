// EN0.5 · Contrato de estados com dono e validade; terminal como invariante (r34: 106.1, V20, Q22,
// RI.1 P1-2; revisão 27; 55 do 05; 74 do 07; 81 e 83 do 08). Máquina de estados ÚNICA: cada estado
// diz quem o define (dono), quem grava, quem confere e até quando vale; a tabela diz as transições
// permitidas. Espelha contratos/fundacao/estados.json (o teste de paridade compara as duas fontes) e
// valida o registro de transição de contratos/fundacao/transicao.schema.json.
//
// Invariante terminal (83, Q4, Q21, Q22): transição terminal monotônica por ID e geração. De um
// estado terminal só se sai por reabertura explícita e autorizada (tela, reenvio ou portão), que abre
// a geração seguinte; comentário, resposta e evento tardio viram anotação e nunca trabalho novo.
// Falha parcial (P1-2, 106.1): sem efeito volta a "preparado"; com efeito vira "ativação incerta";
// a volta que falha deixa "degradado". Origem indeterminada tem autoridade zero.
//
// Cancelamento em dois tempos (v2; r35 X11, 76): cancelar o que está em execução marca o store e não
// para o executor real, por isso vira "cancelamento pedido". Só o evento de término do host leva
// adiante, e leva a "cancelamento incerto": término confirmado não prova ausência de efeito externo
// nem de processo filho. "Cancelada" só vem da leitura de volta sem efeito. Efeito achado na leitura
// vira "aguardando". Enquanto o pedido espera o host, relato e bloqueio do executor viram anotação.
//
// Volta manual a partir de aplicado (v3; revisão do EN4.2): a volta pedida com o item aplicado que
// falha depois de mexer em algo ou que não reproduz o antes não deixa o item em "aplicado" (seria
// mentir sobre o estado): vai a "degradado" pelo mesmo gatilho volta-falhou, com motivo, contenção e o
// dono decidindo pela fila. Sem estado nem gatilho novo; o registro de transição segue v2.
//
// PURO: sem I/O, sem relógio. Nenhum consumidor usa isto no G0 (EN1.3, EN3.1, EN4.2 e EN5.5 aplicam).

import { compararGeracao } from './envelope.mjs'
import {
  SEM_ESPACO,
  conferirConstante,
  conferirEnum,
  conferirInstante,
  conferirInteiro,
  conferirLista,
  conferirObjeto,
  conferirTexto,
  congelar,
  criarColetor,
  ehObjeto,
  resultado
} from './comum.mjs'

export const CONTRATO_ESTADOS = 'omni-fundacao-estados-v3'
export const CONTRATO_TRANSICAO = 'omni-fundacao-transicao-v2'

export const VALIDADES = congelar([
  'ate-proxima-transicao',
  'ate-mudar-a-base',
  'ate-resolver-ou-reavaliar',
  'ate-verificacao',
  'ate-nova-prova',
  'ate-readback',
  'ate-terminacao-do-host',
  'ate-decisao-do-dono',
  'terminal-na-geracao'
])

const estado = (dono, gravadoPor, conferidoPor, validade, terminal = false) =>
  ({ dono, gravadoPor, conferidoPor, validade, terminal })

export const ESTADOS = congelar({
  preparado: estado('10 (106.1)', 'preparo B1 em ramo ou árvore isolada', 'portão técnico: teste, regressão e verificação (105)', 'ate-mudar-a-base'),
  'na-fila': estado('CF e 05', 'fila canônica, ao registrar a demanda ou o despacho', 'despachante ao assumir, por compare-and-set na geração', 'ate-proxima-transicao'),
  'em-execucao': estado('07 (74)', 'despachante ao assumir ou início com correlação explícita', 'Omni, pela correlação explícita do início', 'ate-proxima-transicao'),
  aguardando: estado('05 (55)', 'quem bloqueia, com o motivo e o que resolve', 'Omni na retomada', 'ate-resolver-ou-reavaliar'),
  pausada: estado('05 (55)', 'Omni ou dono, com motivo', 'Omni na retomada', 'ate-proxima-transicao'),
  relatado: estado('07 e 08 (81, degrau 1)', 'executor, por autorrelato', 'Omni, por leitura independente do destino (81, degrau 3)', 'ate-verificacao'),
  'nao-verificado': estado('08 (81)', 'Omni, quando falta prova ou vence o prazo da verificação', 'Omni na reconciliação', 'ate-nova-prova'),
  verificado: estado('08 (81, degrau 3)', 'Omni, com leitura de volta comparada ao critério declarado antes', 'evidência do destino registrada por ID', 'ate-proxima-transicao'),
  incerta: estado('05 (55)', 'Omni, quando a fonte some ou o efeito externo fica sem recibo', 'leitura de volta no destino antes de repetir', 'ate-readback'),
  'cancelamento-pedido': estado('07 (76, X11)', 'quem pede o cancelamento, com motivo; o store marca e o executor real segue de pé', 'evento de término do host correlacionado ao executor', 'ate-terminacao-do-host'),
  'cancelamento-incerto': estado('07 (76, X11)', 'Omni, pelo evento de término do host correlacionado ao executor', 'leitura de volta do efeito externo e dos processos filhos', 'ate-readback'),
  aplicado: estado('10 (106.1, V20)', 'porta de ativação, depois do readback por raiz', 'readback por raiz (V20)', 'ate-mudar-a-base'),
  'ativacao-incerta': estado('10 (106.1, RI.1 P1-2)', 'porta de ativação, quando um passo teve efeito e outro falhou', 'readback da volta já testada', 'ate-readback'),
  degradado: estado('10 (106.1)', 'porta de ativação, quando a volta falha (da ativação incerta ou a manual a partir de aplicado)', 'dono, pela fila de decisões (AO.5)', 'ate-decisao-do-dono'),
  publicado: estado('10 (106.1, classe C)', 'pipeline de publicação com autorização do dono', 'leitura no remoto (destino)', 'ate-proxima-transicao'),
  concluida: estado('05 e 08 (83)', 'Omni, depois de verificado ou aplicado', 'evidência registrada da verificação', 'terminal-na-geracao', true),
  cancelada: estado('05 (55)', 'decisão com motivo; nunca por silêncio, idade ou poda', 'registro da decisão', 'terminal-na-geracao', true),
  falhou: estado('08 (81)', 'Omni, quando prova independente contradiz o efeito', 'evidência contraditória registrada', 'terminal-na-geracao', true)
})

export const NOMES_ESTADOS = congelar(Object.keys(ESTADOS))
export const TERMINAIS = congelar(NOMES_ESTADOS.filter((nome) => ESTADOS[nome].terminal))

export const GATILHOS = congelar([
  'despacho', 'assumir', 'relato', 'verificacao', 'falta-de-prova', 'contradicao', 'bloqueio',
  'resolucao', 'resposta', 'pausa', 'retomada', 'encerramento', 'cancelamento',
  'terminacao-confirmada', 'revogacao', 'fonte-indisponivel', 'readback', 'readback-sem-efeito',
  'ativacao', 'falha-sem-efeito', 'falha-parcial', 'volta', 'volta-falhou', 'publicacao', 'desfazer',
  'reabertura', 'comentario', 'evento-tardio'
])

// `host`: o evento do próprio host (o fim do subagente que o Claude Code dispara), lido pelo
// adaptador do Omni. Não é o executor dizendo que parou.
export const ORIGENS = congelar([
  'dono-tela', 'dono-sessao', 'dono-canal-autenticado', 'reenvio-tela', 'portao', 'omni', 'host',
  'executor', 'ponte', 'comentario-de-agente', 'rotina', 'indeterminada'
])

// Gatilhos que nunca mudam estado: viram anotação (83, Q1 a Q4).
export const SO_ANOTACAO = congelar(['comentario', 'evento-tardio'])

// Origens aceitas por gatilho sensível. Gatilho fora desta tabela aceita qualquer origem com
// autoridade (nunca "indeterminada"). Verificar é leitura do Omni, nunca do executor (79 Mantém).
export const ORIGENS_POR_GATILHO = congelar({
  reabertura: ['dono-tela', 'reenvio-tela', 'portao'],
  publicacao: ['dono-tela', 'dono-sessao', 'dono-canal-autenticado'],
  verificacao: ['omni'],
  contradicao: ['omni'],
  readback: ['omni'],
  'readback-sem-efeito': ['omni'],
  encerramento: ['omni', 'dono-tela', 'dono-sessao'],
  ativacao: ['omni', 'rotina'],
  revogacao: ['dono-tela', 'dono-sessao', 'dono-canal-autenticado', 'omni'],
  cancelamento: ['dono-tela', 'dono-sessao', 'dono-canal-autenticado', 'omni', 'ponte'],
  'terminacao-confirmada': ['host'],
  desfazer: ['omni', 'dono-tela', 'dono-sessao'],
  resposta: ['dono-tela', 'dono-sessao', 'dono-canal-autenticado', 'ponte', 'comentario-de-agente']
})

// O que cada gatilho exige do evento. efeitos: "nenhum" = lista vazia; "algum" = lista não vazia.
export const EXIGENCIAS = congelar({
  verificacao: { evidencia: true },
  contradicao: { evidencia: true },
  readback: { evidencia: true },
  'readback-sem-efeito': { evidencia: true },
  volta: { evidencia: true },
  desfazer: { evidencia: true },
  'terminacao-confirmada': { evidencia: true },
  bloqueio: { motivo: true },
  cancelamento: { motivo: true },
  'falta-de-prova': { motivo: true },
  'fonte-indisponivel': { motivo: true },
  'volta-falhou': { motivo: true },
  revogacao: { motivo: true },
  'falha-sem-efeito': { motivo: true, efeitos: 'nenhum' },
  'falha-parcial': { motivo: true, efeitos: 'algum' },
  ativacao: { autorizacao: true },
  publicacao: { autorizacao: true },
  reabertura: { autorizacao: true }
})

const t = (de, para, gatilho) => ({ de, para, gatilho })

export const TRANSICOES = congelar([
  t('preparado', 'na-fila', 'despacho'),
  t('preparado', 'em-execucao', 'ativacao'),
  t('preparado', 'cancelada', 'cancelamento'),
  t('na-fila', 'em-execucao', 'assumir'),
  t('na-fila', 'preparado', 'revogacao'),
  t('na-fila', 'cancelada', 'cancelamento'),
  t('em-execucao', 'relatado', 'relato'),
  t('em-execucao', 'verificado', 'verificacao'),
  t('em-execucao', 'aguardando', 'bloqueio'),
  t('em-execucao', 'pausada', 'pausa'),
  t('em-execucao', 'incerta', 'fonte-indisponivel'),
  t('em-execucao', 'incerta', 'revogacao'),
  t('em-execucao', 'cancelamento-pedido', 'cancelamento'),
  t('em-execucao', 'aplicado', 'readback'),
  t('em-execucao', 'preparado', 'falha-sem-efeito'),
  t('em-execucao', 'ativacao-incerta', 'falha-parcial'),
  t('pausada', 'em-execucao', 'retomada'),
  t('pausada', 'cancelada', 'cancelamento'),
  t('aguardando', 'na-fila', 'resposta'),
  t('aguardando', 'em-execucao', 'resolucao'),
  t('aguardando', 'cancelada', 'cancelamento'),
  t('relatado', 'verificado', 'verificacao'),
  t('relatado', 'nao-verificado', 'falta-de-prova'),
  t('relatado', 'falhou', 'contradicao'),
  t('relatado', 'em-execucao', 'retomada'),
  t('nao-verificado', 'verificado', 'verificacao'),
  t('nao-verificado', 'falhou', 'contradicao'),
  t('incerta', 'verificado', 'readback'),
  t('incerta', 'falhou', 'contradicao'),
  t('incerta', 'na-fila', 'readback-sem-efeito'),
  t('cancelamento-pedido', 'cancelamento-incerto', 'terminacao-confirmada'),
  t('cancelamento-incerto', 'cancelada', 'readback-sem-efeito'),
  t('cancelamento-incerto', 'aguardando', 'bloqueio'),
  t('verificado', 'concluida', 'encerramento'),
  t('aplicado', 'publicado', 'publicacao'),
  t('aplicado', 'preparado', 'desfazer'),
  t('aplicado', 'concluida', 'encerramento'),
  t('aplicado', 'degradado', 'volta-falhou'),
  t('ativacao-incerta', 'preparado', 'volta'),
  t('ativacao-incerta', 'degradado', 'volta-falhou'),
  t('degradado', 'aguardando', 'bloqueio'),
  t('publicado', 'concluida', 'encerramento')
])

export const REABERTURA = congelar({ gatilho: 'reabertura', de: 'terminal', para: 'na-fila', geracao: 'corrente+1' })

// X11: o único gatilho que tira do pedido é o término confirmado pelo host; o resto vira anotação.
export const CANCELAMENTO_EM_DOIS_TEMPOS = congelar({
  pedido: 'cancelamento-pedido',
  confirmacao: 'terminacao-confirmada',
  incerto: 'cancelamento-incerto',
  motivoDaAnotacao: 'cancelamento-pedido-aguarda-o-host'
})

export const PERFIS = congelar({
  missao: ['na-fila', 'em-execucao', 'aguardando', 'pausada', 'incerta', 'cancelamento-pedido', 'cancelamento-incerto', 'verificado', 'concluida', 'cancelada'],
  'execucao-actions': ['na-fila', 'em-execucao', 'aguardando', 'relatado', 'nao-verificado', 'verificado', 'incerta', 'cancelamento-pedido', 'cancelamento-incerto', 'concluida', 'cancelada', 'falhou'],
  delegacao: ['na-fila', 'em-execucao', 'aguardando', 'relatado', 'nao-verificado', 'verificado', 'incerta', 'cancelamento-pedido', 'cancelamento-incerto', 'concluida', 'cancelada', 'falhou'],
  job: ['na-fila', 'em-execucao', 'aguardando', 'relatado', 'nao-verificado', 'verificado', 'incerta', 'cancelamento-pedido', 'cancelamento-incerto', 'concluida', 'cancelada', 'falhou'],
  'item-evolucao': ['preparado', 'na-fila', 'em-execucao', 'aguardando', 'cancelamento-pedido', 'cancelamento-incerto', 'aplicado', 'ativacao-incerta', 'degradado', 'publicado', 'concluida', 'cancelada', 'falhou']
})

// Leitura derivada dos estados de hoje (sem renomear nada no runtime): EN3.1 e EN3.2 usam isto.
export const LEGADO = congelar({
  actions: {
    'na fila': 'na-fila',
    enviada: 'em-execucao',
    andando: 'em-execucao',
    bloqueada: 'aguardando',
    'sem sessão': 'incerta',
    concluida: 'concluida',
    falhou: 'falhou'
  },
  delegacao: {
    prepared: 'na-fila',
    visible: 'na-fila',
    running: 'em-execucao',
    reported: 'relatado',
    verified: 'verificado',
    closed: 'concluida',
    blocked: 'aguardando',
    failed: 'falhou',
    cancelled: 'cancelada',
    archived: 'nao-verificado'
  },
  missao: {
    open: 'em-execucao',
    'in-progress': 'em-execucao',
    blocked: 'aguardando',
    completed: 'concluida',
    cancelled: 'cancelada'
  }
})

// Quem aplica cada regra. modulo/exportacao ficam null até a EN dona ligar o consumidor; o teste
// todo da regra só fica verde quando o aplicador existe e se comporta como o contrato diz.
export const APLICACAO = congelar({
  'terminal-nao-regride-actions': { en: 'EN1.3', modulo: 'runtime/actions/execucoes.mjs', exportacao: 'responderExecucao' },
  'retorno-delegado-por-geracao': { en: 'EN3.1', modulo: 'runtime/retorno-delegado.mjs', exportacao: 'decidirRetornoDelegado' },
  'delegacao-por-evidencia': { en: 'EN3.2', modulo: 'runtime/leitura-delegacoes.mjs', exportacao: 'projetarDelegacao' },
  'cancelamento-em-dois-tempos': { en: 'EN3.1', modulo: 'runtime/retorno-delegado.mjs', exportacao: 'decidirCancelamentoDelegado' },
  // X11: a leitura de volta do Omni fecha o incerto; parar o subagente real pela porta segue fora.
  'cancelamento-pelo-host': { en: 'EN5.6', modulo: 'runtime/retorno-delegado.mjs', exportacao: 'decidirLeituraDeVoltaCancelamento' },
  'ativacao-falha-parcial': { en: 'EN4.2', modulo: 'runtime/porta-ativacao.mjs', exportacao: 'decidirEstadoDaAtivacao' },
  'missao-geracao-e-lease': { en: 'EN5.5', modulo: 'runtime/missao-projeto.mjs', exportacao: 'trocarProjetoDaSessao' },
  // EN5.5d (K10): escrita sobre missão terminal vira anotação; reabrir só pela origem autorizada e geração nova.
  'missao-terminal-anota-e-reabre': { en: 'EN5.5d', modulo: 'runtime/casa/loja-operacao.mjs', exportacao: 'reabrirMissao' }
})

export const CAMPOS_TRANSICAO = congelar({
  obrigatorios: [
    'schemaVersion', 'contract', 'entidade', 'de', 'para', 'gatilho', 'origem', 'gravadoPor',
    'versaoBase', 'motivo', 'evidencia', 'autorizacao', 'efeitos', 'chaveIdempotencia', 'em'
  ],
  opcionais: []
})

export function estadoCanonico(sistema, estadoLegado) {
  return Object.hasOwn(LEGADO, sistema) && Object.hasOwn(LEGADO[sistema], estadoLegado)
    ? LEGADO[sistema][estadoLegado]
    : null
}

export function transicaoPermitida(de, para, gatilho) {
  return TRANSICOES.some((item) => item.de === de && item.para === para && item.gatilho === gatilho)
}

const textoOuNulo = (valor) => valor === null || (typeof valor === 'string' && valor.length > 0 && valor.length <= 300)

function decisao(tipo, motivo) {
  return Object.freeze({ decisao: tipo, motivo })
}

/**
 * Decide o que um evento faz com o estado corrente da MESMA entidade.
 * atual: { perfil, estado, geracao }; evento: { para, gatilho, origem, geracao, motivo?, evidencia?,
 * autorizacao?, efeitos?, geracaoNova? }. Devolve { decisao: aplicar | anotar | recusar, motivo }.
 * Nunca lança e nunca grava: quem grava é o consumidor, com compare-and-set na versão-base.
 */
export function decidirTransicao(atual, evento) {
  if (!ehObjeto(atual) || !ehObjeto(evento)) return decisao('recusar', 'fora-do-contrato')
  if (!NOMES_ESTADOS.includes(atual.estado)) return decisao('recusar', 'estado-atual-desconhecido')
  if (atual.perfil !== undefined && !(Object.hasOwn(PERFIS, atual.perfil) && PERFIS[atual.perfil].includes(atual.estado))) {
    return decisao('recusar', 'estado-fora-do-perfil')
  }
  if (!GATILHOS.includes(evento.gatilho)) return decisao('recusar', 'gatilho-desconhecido')
  if (!ORIGENS.includes(evento.origem)) return decisao('recusar', 'origem-desconhecida')

  const geracao = compararGeracao(atual.geracao, evento.geracao)
  if (geracao === 'invalida') return decisao('recusar', 'geracao-invalida')
  if (geracao === 'antiga') return decisao('anotar', 'evento-de-geracao-antiga')
  if (geracao === 'futura') return decisao('recusar', 'geracao-futura-incerta')
  if (SO_ANOTACAO.includes(evento.gatilho)) return decisao('anotar', 'gatilho-so-anota')

  if (TERMINAIS.includes(atual.estado)) {
    if (evento.gatilho !== 'reabertura') return decisao('anotar', 'terminal-nao-regride')
    if (!ORIGENS_POR_GATILHO.reabertura.includes(evento.origem)) return decisao('recusar', 'reabertura-sem-origem-autorizada')
    if (!textoOuNulo(evento.autorizacao) || !evento.autorizacao) return decisao('recusar', 'reabertura-sem-autorizacao')
    if (evento.para !== REABERTURA.para) return decisao('recusar', 'reabertura-fora-da-fila')
    if (evento.geracaoNova !== atual.geracao + 1) return decisao('recusar', 'reabertura-exige-geracao-seguinte')
    return decisao('aplicar', 'reabertura-com-geracao-nova')
  }
  if (evento.gatilho === 'reabertura') return decisao('recusar', 'reabertura-so-de-terminal')
  if (evento.origem === 'indeterminada') return decisao('recusar', 'origem-indeterminada-sem-autoridade')
  if (atual.estado === CANCELAMENTO_EM_DOIS_TEMPOS.pedido && evento.gatilho !== CANCELAMENTO_EM_DOIS_TEMPOS.confirmacao) {
    return decisao('anotar', CANCELAMENTO_EM_DOIS_TEMPOS.motivoDaAnotacao)
  }

  if (!NOMES_ESTADOS.includes(evento.para) || !transicaoPermitida(atual.estado, evento.para, evento.gatilho)) {
    return decisao('recusar', 'transicao-nao-permitida')
  }
  if (atual.perfil !== undefined && !PERFIS[atual.perfil].includes(evento.para)) {
    return decisao('recusar', 'destino-fora-do-perfil')
  }
  const origens = ORIGENS_POR_GATILHO[evento.gatilho]
  if (origens && !origens.includes(evento.origem)) return decisao('recusar', `origem-nao-autorizada:${evento.gatilho}`)

  const exige = EXIGENCIAS[evento.gatilho] ?? {}
  if (exige.evidencia && !(typeof evento.evidencia === 'string' && evento.evidencia.length > 0)) return decisao('recusar', 'falta-evidencia')
  if (exige.motivo && !(typeof evento.motivo === 'string' && evento.motivo.length > 0)) return decisao('recusar', 'falta-motivo')
  if (exige.autorizacao && !(typeof evento.autorizacao === 'string' && evento.autorizacao.length > 0)) return decisao('recusar', 'falta-autorizacao')
  if (exige.efeitos) {
    if (!Array.isArray(evento.efeitos)) return decisao('recusar', 'falta-lista-de-efeitos')
    if (exige.efeitos === 'nenhum' && evento.efeitos.length > 0) return decisao('recusar', 'houve-efeito:use-falha-parcial')
    if (exige.efeitos === 'algum' && evento.efeitos.length === 0) return decisao('recusar', 'sem-efeito:use-falha-sem-efeito')
  }
  return decisao('aplicar', 'transicao-permitida')
}

/** Valida o registro de transição gravado (55: responsável, versão-base, motivo, origem, destino, chave). */
export function validarRegistroTransicao(valor) {
  const coletor = criarColetor()
  const caminho = 'transicao'
  if (valor === undefined) coletor.erro(caminho, 'ausente')
  if (!conferirObjeto(valor, caminho, coletor, { obrigatorias: CAMPOS_TRANSICAO.obrigatorios })) {
    return resultado(coletor)
  }
  conferirConstante(valor.schemaVersion, `${caminho}.schemaVersion`, coletor, 1)
  conferirConstante(valor.contract, `${caminho}.contract`, coletor, CONTRATO_TRANSICAO)
  if (conferirObjeto(valor.entidade, `${caminho}.entidade`, coletor, { obrigatorias: ['perfil', 'id', 'geracao'] })) {
    conferirEnum(valor.entidade.perfil, `${caminho}.entidade.perfil`, coletor, Object.keys(PERFIS))
    conferirTexto(valor.entidade.id, `${caminho}.entidade.id`, coletor, { padrao: SEM_ESPACO })
    conferirInteiro(valor.entidade.geracao, `${caminho}.entidade.geracao`, coletor, { minimo: 1 })
  }
  conferirEnum(valor.de, `${caminho}.de`, coletor, NOMES_ESTADOS)
  conferirEnum(valor.para, `${caminho}.para`, coletor, NOMES_ESTADOS)
  conferirEnum(valor.gatilho, `${caminho}.gatilho`, coletor, GATILHOS)
  conferirEnum(valor.origem, `${caminho}.origem`, coletor, ORIGENS)
  conferirTexto(valor.gravadoPor, `${caminho}.gravadoPor`, coletor, { maximo: 120, padrao: SEM_ESPACO })
  conferirInteiro(valor.versaoBase, `${caminho}.versaoBase`, coletor, { minimo: 0 })
  for (const campo of ['motivo', 'evidencia', 'autorizacao']) {
    conferirTexto(valor[campo], `${caminho}.${campo}`, coletor, { maximo: 300, nulo: true })
  }
  if (conferirLista(valor.efeitos, `${caminho}.efeitos`, coletor, { maximo: 20 })) {
    valor.efeitos.forEach((efeito, indice) => conferirTexto(efeito, `${caminho}.efeitos[${indice}]`, coletor, { maximo: 80, padrao: SEM_ESPACO }))
  }
  conferirTexto(valor.chaveIdempotencia, `${caminho}.chaveIdempotencia`, coletor, { maximo: 300, padrao: SEM_ESPACO })
  conferirInstante(valor.em, `${caminho}.em`, coletor)
  if (coletor.erros.length === 0) {
    const veredito = decidirTransicao(
      { perfil: valor.entidade.perfil, estado: valor.de, geracao: valor.entidade.geracao },
      {
        para: valor.para,
        gatilho: valor.gatilho,
        origem: valor.origem,
        geracao: valor.entidade.geracao,
        motivo: valor.motivo,
        evidencia: valor.evidencia,
        autorizacao: valor.autorizacao,
        efeitos: valor.efeitos,
        geracaoNova: valor.gatilho === 'reabertura' ? valor.entidade.geracao + 1 : undefined
      }
    )
    if (veredito.decisao !== 'aplicar') coletor.erro(caminho, `transição não gravável (${veredito.decisao}: ${veredito.motivo})`)
  }
  return resultado(coletor)
}

/** O documento canônico do contrato, na forma de contratos/fundacao/estados.json. */
export function documentoDoContrato() {
  return {
    schemaVersion: 1,
    contract: CONTRATO_ESTADOS,
    descricao: 'EN0.5 (r34 106.1, V20, Q22, RI.1 P1-2, revisao 27). Maquina de estados unica: cada estado diz dono, quem grava, quem confere e ate quando vale; transicoes permitidas em tabela; terminal monotonico por ID e geracao; reabertura so explicita, autorizada e com geracao nova; evento tardio e comentario viram anotacao. v2 (r35 X11, EN3.1): cancelar o que esta em execucao e pedido ate o termino confirmado pelo host, e depois incerto ate a leitura de volta do efeito; cancelada so sem efeito. v3 (revisao do EN4.2): a volta manual a partir de aplicado que falha depois de efeito ou nao reproduz o antes vai a degradado (volta-falhou, com motivo e contencao), nunca fica aplicado. Mudanca: versao nova do contrato com teste.',
    validades: VALIDADES,
    estados: ESTADOS,
    terminais: TERMINAIS,
    gatilhos: GATILHOS,
    origens: ORIGENS,
    soAnotacao: SO_ANOTACAO,
    origensPorGatilho: ORIGENS_POR_GATILHO,
    exigencias: EXIGENCIAS,
    transicoes: TRANSICOES,
    reabertura: REABERTURA,
    cancelamentoEmDoisTempos: CANCELAMENTO_EM_DOIS_TEMPOS,
    perfis: PERFIS,
    legado: LEGADO,
    aplicacao: APLICACAO
  }
}
