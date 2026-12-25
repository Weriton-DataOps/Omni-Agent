// EN0.8 · Manifesto de compatibilidade e três classes de operação (r34: AC05, RI P1-1, D6, V21, Q17).
// A sessão fica presa à raiz em que começou e nada compara o atual.json com a raiz carregada. Este
// contrato diz: o manifesto de cada raiz (raiz, esquema, política, modelo) e a classe de cada operação
// dos hooks e do servir, inventariada no código. Sob divergência entre a raiz carregada e a instalada:
// segura roda e avisa (Q17); incompatível (release, ativação, migração) não roda (V21); exige reinício
// só roda se o esquema coincide, e senão pede reinício. Nunca reinicia nada sozinho (D6). Operação sem
// classe cai em incompatível: falha fechada só naquela operação.
//
// PURO: só valida e classifica. Ninguém consulta este manifesto no G0; quem passa a consultar é o
// EN1.7 (hook), o EN4.1 (manifesto aplicado, conferido de novo dentro da trava) e o EN4.4 (a migração
// sai da abertura do banco e só roda pela porta de ativação).

import {
  SEMVER,
  conferirConstante,
  conferirEnum,
  conferirInteiro,
  conferirObjeto,
  conferirTexto,
  congelar,
  criarColetor,
  ehObjeto,
  resultado
} from './comum.mjs'

export const CONTRATO_COMPATIBILIDADE = 'omni-fundacao-compatibilidade-v1'
export const CONTRATO_POLITICA = 'omni-fundacao-compatibilidade-politica-v1'
export const CLASSES = congelar(['segura', 'incompativel', 'exige-reinicio'])
export const DIVERGENCIAS = congelar(['nenhuma', 'raiz', 'esquema', 'indeterminada'])
export const DECISOES = congelar(['executar', 'executar-e-avisar', 'recusar', 'recusar-e-pedir-reinicio'])
export const CLASSE_SEM_CLASSE = 'incompativel'
export const SHA_GIT = /^[0-9a-f]{40}$/
export const ID_OPERACAO = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/
export const NOME_BANCO = /^[a-z][a-z0-9-]{0,40}$/

// Uma política só para estado mais novo que o código (hoje são três: o SQLite segue, a telemetria põe em
// quarentena, os estados JSON lançam erro; P1-1). Fixa na v1: mudar é contrato novo.
export const POLITICA = congelar({
  estadoMaisNovoQueOCodigo: 'ler-degradado-sem-gravar',
  aviso: 'uma-vez-por-sessao',
  reinicio: 'nunca-automatico',
  conferencia: ['inicio-da-operacao', 'dentro-da-trava-antes-do-efeito'],
  operacaoSemClasse: CLASSE_SEM_CLASSE,
  modelo: 'informativo'
})

export const POLITICAS_ATUAIS = congelar([
  { onde: 'runtime/casa/banco.mjs (SQLite)', politica: 'abre so para leitura com migracao pendente; migra so pela porta de ativacao' },
  { onde: 'telemetria', politica: 'quarentena' },
  { onde: 'estados JSON', politica: 'lanca erro' }
])

// Divergência × classe → decisão. `nenhuma`: a raiz carregada é a instalada; tudo roda.
export const DECISAO = congelar({
  nenhuma: { segura: 'executar', 'exige-reinicio': 'executar', incompativel: 'executar' },
  raiz: { segura: 'executar-e-avisar', 'exige-reinicio': 'executar-e-avisar', incompativel: 'recusar' },
  esquema: { segura: 'executar-e-avisar', 'exige-reinicio': 'recusar-e-pedir-reinicio', incompativel: 'recusar' },
  indeterminada: { segura: 'executar-e-avisar', 'exige-reinicio': 'recusar-e-pedir-reinicio', incompativel: 'recusar' }
})

const HOOK_RELEASE = 'runtime/hook-release-loaded.mjs'
const HOOK_RECONCILIACAO = 'runtime/hook-reconciliacao.mjs'
const HOOK_VARREDURA = 'runtime/hook-varredura.mjs'
const HOOK_CONTEXTO = 'runtime/hook-contexto.mjs'
const SERVIR = 'runtime/servir.mjs'
const API = 'runtime/casa/api-omni.mjs'
const ROTAS_ACTIONS = 'runtime/actions/rotas.mjs'
const PARTIDA_PARADA = ['SessionStart', 'Stop']
const PROMPT = ['UserPromptSubmit']
const FERRAMENTA = ['PostToolUse', 'PostToolUseFailure']
const PARADA = ['Stop', 'StopFailure']
const ATIVACAO = ['SessionStart', 'UserPromptSubmit', 'UserPromptExpansion', 'PreToolUse']

function op(id, classe, tipo, arquivo, gatilhos, marca, efeito) {
  return { id, classe, origem: { tipo, arquivo, gatilhos, marca }, efeito }
}

// Inventário lido no código (hooks/hooks.json, os quatro hooks e o servir) em 24/12/2026, raiz 0.42.0.
// `marca` é um trecho que existe no arquivo: o teste confere que cada operação aponta para código real.
export const OPERACOES = congelar([
  op('release-loaded.observar-runtime', 'segura', 'hook', HOOK_RELEASE, ['SessionStart', 'UserPromptSubmit'], 'observarRuntimeCarregado(', 'observa e anota a raiz carregada pela sessao'),
  op('release-loaded.confirmar-releases', 'incompativel', 'hook', HOOK_RELEASE, ['SessionStart'], 'confirmarReleasesCarregadas', 'confirma o handshake de release pendente (estado de release e ativacao)'),
  op('reconciliacao.automacao-falhas', 'exige-reinicio', 'hook', HOOK_RECONCILIACAO, PARTIDA_PARADA, 'sincronizarAutomacaoFalhas', 'sincroniza jobs da automacao de falhas'),
  op('reconciliacao.delegacoes', 'exige-reinicio', 'hook', HOOK_RECONCILIACAO, PARTIDA_PARADA, 'reconciliarDelegacoesOperacionais', 'reconcilia delegacoes operacionais'),
  op('reconciliacao.turnos-pendentes', 'exige-reinicio', 'hook', HOOK_RECONCILIACAO, PARTIDA_PARADA, 'reconciliarTurnosPendentesAuditoria', 'reconcilia turnos pendentes da auditoria'),
  op('reconciliacao.telemetria', 'segura', 'hook', HOOK_RECONCILIACAO, PARTIDA_PARADA, 'registrarTelemetriaAutocorrecao', 'anota a telemetria da reconciliacao'),
  op('varredura.daily-scan', 'segura', 'hook', HOOK_VARREDURA, PARTIDA_PARADA, "id: 'daily-scan'", 'varredura de atividades do dia'),
  op('varredura.system-audit', 'exige-reinicio', 'hook', HOOK_VARREDURA, PARTIDA_PARADA, "id: 'system-audit'", 'auditoria de saude com reparo'),
  op('varredura.personality-eval', 'incompativel', 'hook', HOOK_VARREDURA, PARTIDA_PARADA, "id: 'personality-eval'", 'roda a fila de eval de personalidade'),
  op('varredura.operational-release', 'incompativel', 'hook', HOOK_VARREDURA, PARTIDA_PARADA, "id: 'operational-release'", 'processa release pendente de melhoria'),
  op('varredura.durable-missions', 'exige-reinicio', 'hook', HOOK_VARREDURA, PARTIDA_PARADA, "id: 'durable-missions'", 'sincroniza missoes duraveis'),
  op('varredura.operational-learning', 'exige-reinicio', 'hook', HOOK_VARREDURA, PARTIDA_PARADA, "id: 'operational-learning'", 'sincroniza aprendizado operacional'),
  op('varredura.telemetria', 'segura', 'hook', HOOK_VARREDURA, PARTIDA_PARADA, 'registrarTelemetriaAutocorrecao', 'anota a telemetria da manutencao'),
  op('contexto.ativacao-sessao', 'segura', 'hook', HOOK_CONTEXTO, ATIVACAO, 'activationStore.activate(', 'ativa a sessao e persiste o escopo'),
  op('contexto.personalidade', 'segura', 'hook', HOOK_CONTEXTO, ['SessionStart', 'UserPromptSubmit', 'UserPromptExpansion', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure'], 'lerPersonalidadeAtiva(', 'le a personalidade ativa da raiz'),
  op('contexto.feedback-personalidade', 'segura', 'hook', HOOK_CONTEXTO, ['SessionStart', 'UserPromptSubmit', 'UserPromptExpansion', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure'], 'resumirFeedbackPersonalidade(', 'resume o feedback de personalidade'),
  op('contexto.recibos-evolucao', 'segura', 'hook', HOOK_CONTEXTO, ['SessionStart'], 'recibosAtivos(', 'le os recibos de evolucao ativos'),
  op('contexto.memoria-experiencia', 'exige-reinicio', 'hook', HOOK_CONTEXTO, PROMPT, 'processarExperiencia(', 'analisa a intencao e grava memoria'),
  op('contexto.observador-prompt', 'segura', 'hook', HOOK_CONTEXTO, PROMPT, 'observarPrompt(', 'observa o prompt'),
  op('contexto.auditoria-turno', 'segura', 'hook', HOOK_CONTEXTO, PROMPT, 'abrirTurnoAuditoria(', 'abre o turno na auditoria (acrescimo)'),
  op('contexto.aprendizado-operacional', 'exige-reinicio', 'hook', HOOK_CONTEXTO, PROMPT, 'ativarAprendizadosOperacionais(', 'ativa aprendizados operacionais'),
  op('contexto.cobertura-ao-vivo', 'segura', 'hook', HOOK_CONTEXTO, ['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure'], 'registrarCoberturaAoVivo(', 'anota a cobertura ao vivo'),
  op('contexto.montar-contexto', 'segura', 'hook', HOOK_CONTEXTO, PROMPT, 'montarContexto(', 'compoe o contexto do turno'),
  op('contexto.arbitro-automacoes', 'exige-reinicio', 'hook', HOOK_CONTEXTO, ['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure'], 'contextoProximaAutomacaoClaude(', 'arbitra e despacha a proxima automacao'),
  op('contexto.auditoria-sistema', 'segura', 'hook', HOOK_CONTEXTO, PROMPT, 'consumirContextoAuditoriaSistema(', 'consome o aviso da auditoria de sistema'),
  op('contexto.tarefas-externas', 'segura', 'hook', HOOK_CONTEXTO, PROMPT, 'contextoFluxosOvercore(', 'le fluxos de tarefas externas'),
  op('contexto.observador-ferramenta', 'segura', 'hook', HOOK_CONTEXTO, FERRAMENTA, 'observarFerramenta(', 'observa a ferramenta usada'),
  op('contexto.observador-recusa', 'segura', 'hook', HOOK_CONTEXTO, ['PermissionDenied'], 'observarRecusaDePermissao(', 'anota a recusa de permissao na fila, sem nova tentativa'),
  op('contexto.auditoria-acao', 'segura', 'hook', HOOK_CONTEXTO, FERRAMENTA, 'registrarAcaoAuditoria(', 'registra a acao na auditoria (acrescimo)'),
  op('contexto.auditoria-acao-delegada', 'segura', 'hook', HOOK_CONTEXTO, FERRAMENTA, 'registrarAcaoSubagenteClaude(', 'registra a acao do subagente (acrescimo)'),
  op('contexto.delegacao-inicio', 'exige-reinicio', 'hook', HOOK_CONTEXTO, ['SubagentStart'], 'adaptarInicioSubagenteClaude(', 'abre a delegacao do subagente'),
  op('contexto.delegacao-relato', 'exige-reinicio', 'hook', HOOK_CONTEXTO, ['SubagentStop'], 'adaptarFimSubagenteClaude(', 'fecha a delegacao com o relato'),
  op('contexto.exigir-despacho-falha', 'exige-reinicio', 'hook', HOOK_CONTEXTO, PARADA, 'exigirInicioDespachoAntesDaParada(', 'exige o inicio do despacho de falha antes da parada'),
  op('contexto.exigir-despacho-melhoria', 'exige-reinicio', 'hook', HOOK_CONTEXTO, PARADA, 'exigirInicioDespachoMelhoriaAntesDaParada(', 'exige o inicio do despacho de melhoria antes da parada'),
  op('contexto.auditar-parada', 'segura', 'hook', HOOK_CONTEXTO, PARADA, 'auditarParada(', 'audita a parada (acrescimo)'),
  op('contexto.observar-parada', 'segura', 'hook', HOOK_CONTEXTO, PARADA, 'observarParada(', 'observa a parada'),
  op('contexto.evento-tarefa-concluida', 'segura', 'hook', HOOK_CONTEXTO, ['TaskCompleted'], "eventType: 'task-complete'", 'anota a tarefa concluida no ciclo'),
  op('contexto.auditoria-conclusao-tarefa', 'segura', 'hook', HOOK_CONTEXTO, ['TaskCompleted'], 'registrarConclusaoTarefaAuditoria(', 'registra a conclusao na auditoria (acrescimo)'),
  op('contexto.evento-fim-sessao', 'segura', 'hook', HOOK_CONTEXTO, ['SessionEnd'], "eventType: 'session-end'", 'anota o fim da sessao no ciclo'),
  op('contexto.encerrar-sessao-auditoria', 'segura', 'hook', HOOK_CONTEXTO, ['SessionEnd'], 'encerrarSessaoAuditoria(', 'encerra a sessao na auditoria'),
  op('servir.api.saude', 'segura', 'servir', API, ['GET /v1/saude'], "'/v1/saude'", 'le a saude'),
  op('servir.api.agentes', 'segura', 'servir', API, ['GET /v1/agentes'], "'/v1/agentes'", 'le o estado dos agentes'),
  op('servir.api.despachos-ler', 'segura', 'servir', API, ['GET /v1/despachos'], "'/v1/despachos'", 'le a fila de despachos'),
  op('servir.api.despachos-campainha', 'exige-reinicio', 'servir', API, ['POST /v1/despachos'], "'/v1/despachos'", 'grava despacho e toca o carteiro'),
  op('servir.api.chamar-agente', 'exige-reinicio', 'servir', API, ['POST /v1/agentes/:agente/chamar'], 'chamarAgente(', 'repassa a chamada a um agente no ar'),
  op('servir.actions.leitura', 'segura', 'servir', ROTAS_ACTIONS, ['GET /v1/actions/*'], 'leitura(', 'le o actions.db'),
  op('servir.actions.escrita', 'exige-reinicio', 'servir', ROTAS_ACTIONS, ['POST /v1/actions/*', 'PATCH /v1/actions/*'], 'escrita(', 'grava no actions.db (veredito, execucao, resumo, conversa)'),
  op('servir.actions.reconciliar-na-subida', 'exige-reinicio', 'servir', SERVIR, ['subida'], 'actions.reconciliar()', 'reconcilia o deposito com o actions.db'),
  op('servir.carteiro', 'exige-reinicio', 'servir', SERVIR, ['subida', 'campainha'], 'criarCarteiro(', 'entrega despachos as sessoes'),
  op('servir.supervisor', 'exige-reinicio', 'servir', SERVIR, ['subida'], 'criarSupervisor(', 'sobe e supervisiona o servir dos agentes'),
  op('servir.ponte-vigia', 'exige-reinicio', 'servir', SERVIR, ['subida'], 'vigiaDaPonte', 'sobe a vigia da ponte do GitHub'),
  op('servir.publicar-servir-json', 'segura', 'servir', SERVIR, ['subida', 'mudanca-de-agente'], 'gravarJson(servirJson', 'publica onde cada agente escuta'),
  op('casa.migrar-banco-ao-abrir', 'incompativel', 'casa', 'runtime/casa/banco.mjs', ['abertura-de-banco'], 'aplicarNaTrava(db, migracoes, { soSeVazio: true })', 'so banco inexistente ou vazio nasce no esquema atual ao abrir; banco existente atras do esquema abre so para leitura e so migra pela porta de ativacao (EN4.4)')
])

export const APLICACAO = congelar({
  'hook-consulta-manifesto': { en: 'EN1.7', modulo: 'runtime/compatibilidade-raiz.mjs', exportacao: 'consultarManifesto' },
  'manifesto-aplicado-na-trava': { en: 'EN4.1', modulo: 'runtime/compatibilidade-raiz.mjs', exportacao: 'criarConferente' },
  'migracao-so-pela-porta': { en: 'EN4.4', modulo: 'runtime/casa/migracao-pela-porta.mjs', exportacao: 'migrarPelaPorta' }
})

const CLASSE_POR_ID = new Map(OPERACOES.map((o) => [o.id, o.classe]))

function conferirRaiz(raiz, caminho, coletor) {
  if (!conferirObjeto(raiz, caminho, coletor, { obrigatorias: ['versao', 'sha'] })) return
  conferirTexto(raiz.versao, `${caminho}.versao`, coletor, { maximo: 64, padrao: SEMVER })
  conferirTexto(raiz.sha, `${caminho}.sha`, coletor, { minimo: 40, maximo: 40, padrao: SHA_GIT, nulo: true })
}

function conferirBancos(bancos, caminho, coletor) {
  if (!ehObjeto(bancos)) {
    if (bancos !== undefined) coletor.erro(caminho, 'precisa ser um objeto')
    return
  }
  const nomes = Object.keys(bancos)
  if (nomes.length === 0) coletor.erro(caminho, 'precisa ter ao menos um banco')
  for (const nome of nomes) {
    if (!NOME_BANCO.test(nome)) coletor.erro(`${caminho}.${nome}`, 'nome de banco fora do formato')
    conferirInteiro(bancos[nome], `${caminho}.${nome}`, coletor, { minimo: 0 })
  }
}

/** Valida o manifesto de compatibilidade de uma raiz. Nunca lança. */
export function validarManifesto(valor) {
  const coletor = criarColetor()
  const c = 'manifesto'
  if (valor === undefined) coletor.erro(c, 'ausente')
  const campos = ['schemaVersion', 'contract', 'raiz', 'esquema', 'politica', 'modelo', 'operacoes']
  if (!conferirObjeto(valor, c, coletor, { obrigatorias: campos })) return resultado(coletor)
  conferirConstante(valor.schemaVersion, `${c}.schemaVersion`, coletor, 1)
  conferirConstante(valor.contract, `${c}.contract`, coletor, CONTRATO_COMPATIBILIDADE)
  conferirRaiz(valor.raiz, `${c}.raiz`, coletor)
  if (conferirObjeto(valor.esquema, `${c}.esquema`, coletor, { obrigatorias: ['bancos'] })) {
    conferirBancos(valor.esquema.bancos, `${c}.esquema.bancos`, coletor)
  }
  if (conferirObjeto(valor.politica, `${c}.politica`, coletor, { obrigatorias: Object.keys(POLITICA) })) {
    for (const [chave, esperado] of Object.entries(POLITICA)) {
      if (JSON.stringify(valor.politica[chave]) !== JSON.stringify(esperado)) {
        coletor.erro(`${c}.politica.${chave}`, `precisa ser ${JSON.stringify(esperado)} na v1`)
      }
    }
  }
  conferirTexto(valor.modelo, `${c}.modelo`, coletor, { maximo: 200, nulo: true })
  if (!ehObjeto(valor.operacoes)) {
    if (valor.operacoes !== undefined) coletor.erro(`${c}.operacoes`, 'precisa ser um objeto')
  } else {
    for (const [id, classe] of Object.entries(valor.operacoes)) {
      if (!ID_OPERACAO.test(id)) coletor.erro(`${c}.operacoes.${id}`, 'id de operacao fora do formato')
      conferirEnum(classe, `${c}.operacoes.${id}`, coletor, CLASSES)
    }
  }
  return resultado(coletor)
}

/** Valida o lado instalado: o que o atual.json diz ({versao, sha}) e, se lido, o manifesto daquela raiz. */
export function validarAtual(valor) {
  const coletor = criarColetor()
  const c = 'atual'
  if (valor === undefined) coletor.erro(c, 'ausente')
  if (!conferirObjeto(valor, c, coletor, { obrigatorias: ['versao', 'sha'], opcionais: ['manifesto'] })) return resultado(coletor)
  conferirRaiz({ versao: valor.versao, sha: valor.sha }, c, coletor)
  if (valor.manifesto !== undefined && valor.manifesto !== null) {
    for (const erro of validarManifesto(valor.manifesto).erros) coletor.erros.push(`${c}.${erro}`)
  }
  return resultado(coletor)
}

/** Manifesto de uma raiz com o inventário deste contrato. Puro: quem mede os bancos é quem chama. */
export function manifestoDaRaiz({ versao, sha = null, bancos, modelo = null }) {
  return {
    schemaVersion: 1,
    contract: CONTRATO_COMPATIBILIDADE,
    raiz: { versao, sha },
    esquema: { bancos: { ...bancos } },
    politica: JSON.parse(JSON.stringify(POLITICA)),
    modelo,
    operacoes: Object.fromEntries(OPERACOES.map((o) => [o.id, o.classe]))
  }
}

function mesmosBancos(a, b) {
  const nomes = new Set([...Object.keys(a), ...Object.keys(b)])
  const diferentes = []
  for (const nome of [...nomes].sort()) if (a[nome] !== b[nome]) diferentes.push(nome)
  return diferentes
}

/**
 * Compara a raiz carregada com a instalada. `indeterminada` quando não dá para saber (atual ilegível,
 * manifesto carregado inválido, ou raiz diferente sem o manifesto da instalada): conta como esquema
 * diferente. Qualquer banco a mais ou a menos é esquema diferente (leitura conservadora). Modelo só
 * aparece nos motivos: não muda a divergência.
 */
export function compararRaizes(carregado, atual) {
  const motivos = []
  if (!validarManifesto(carregado).ok) return { divergencia: 'indeterminada', motivos: ['manifesto-carregado-invalido'] }
  if (!validarAtual(atual).ok) return { divergencia: 'indeterminada', motivos: ['atual-ilegivel'] }
  const mesmaVersao = carregado.raiz.versao === atual.versao
  const mesmoSha = carregado.raiz.sha === null || atual.sha === null || carregado.raiz.sha === atual.sha
  if (!mesmaVersao) motivos.push('versao')
  if (!mesmoSha) motivos.push('sha')
  const instalado = atual.manifesto ?? null
  if (instalado && instalado.modelo !== carregado.modelo) motivos.push('modelo')
  if (mesmaVersao && mesmoSha) {
    const bancos = instalado ? mesmosBancos(carregado.esquema.bancos, instalado.esquema.bancos) : []
    if (bancos.length > 0) return { divergencia: 'esquema', motivos: [...motivos, ...bancos.map((b) => `banco:${b}`)] }
    return { divergencia: 'nenhuma', motivos }
  }
  if (!instalado) return { divergencia: 'indeterminada', motivos: [...motivos, 'sem-manifesto-instalado'] }
  const bancos = mesmosBancos(carregado.esquema.bancos, instalado.esquema.bancos)
  if (bancos.length > 0) return { divergencia: 'esquema', motivos: [...motivos, ...bancos.map((b) => `banco:${b}`)] }
  return { divergencia: 'raiz', motivos }
}

/**
 * Classifica uma operação diante da raiz carregada e da instalada. A classe vem do manifesto
 * carregado (é o código que roda que sabe o que faz); sem classe → incompatível. Nunca reinicia nada:
 * `recusar-e-pedir-reinicio` só diz que a operação espera uma sessão na raiz nova.
 */
export function classificarOperacao(operacao, { carregado, atual }) {
  const valido = validarManifesto(carregado).ok
  const declarada = valido && typeof operacao === 'string' ? carregado.operacoes[operacao] : undefined
  const conhecida = CLASSES.includes(declarada)
  const classe = conhecida ? declarada : CLASSE_SEM_CLASSE
  const { divergencia, motivos } = compararRaizes(carregado, atual)
  const decisao = DECISAO[divergencia][classe]
  return {
    operacao: typeof operacao === 'string' ? operacao : null,
    classe,
    conhecida,
    divergencia,
    decisao,
    avisar: divergencia !== 'nenhuma',
    motivos: conhecida ? motivos : [...motivos, 'operacao-sem-classe']
  }
}

/** Classe que este contrato dá a uma operação inventariada (sem classe → incompatível). */
export function classeDaOperacao(id) {
  return CLASSE_POR_ID.get(id) ?? CLASSE_SEM_CLASSE
}

export function documentoDoContrato() {
  return {
    schemaVersion: 1,
    contract: CONTRATO_POLITICA,
    descricao: 'EN0.8 (r34 AC05, RI P1-1, D6, V21, Q17). Manifesto de compatibilidade por raiz (raiz, esquema, politica, modelo) e classe de cada operacao dos hooks e do servir. Sob divergencia: segura roda e avisa uma vez por sessao (Q17); incompativel nao roda (V21); exige reinicio roda so com o mesmo esquema e senao pede reinicio. Nunca reinicia sozinho (D6). Operacao sem classe cai em incompativel. Mudanca: versao nova do contrato com teste.',
    esquema: 'contratos/fundacao/compatibilidade.schema.json',
    origemDoAtual: 'atual.json da casa (scripts/omni-instalar.ps1): sha e versao da raiz instalada; o manifesto da instalada vem da propria raiz',
    classes: CLASSES,
    divergencias: DIVERGENCIAS,
    decisoes: DECISOES,
    decisao: DECISAO,
    politica: POLITICA,
    politicasAtuais: POLITICAS_ATUAIS,
    operacoes: OPERACOES,
    aplicacao: APLICACAO
  }
}
