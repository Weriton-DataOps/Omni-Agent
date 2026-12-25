// EN0.6 · Interface do avaliador e registro de concessões, sem conceder nada (r34: P0-1, 65 e E11 do
// 06, 106.2b do 10, RI.2 I5). Interface ÚNICA de consulta (efeito, alvo, origem, geração) e de decisão,
// mais o esquema do registro de concessões (ID, geração, escopo, máquina, limite, validade,
// revogação). Validadores PUROS: não há avaliador novo aqui. O avaliador continua um só (65); quem
// o liga aos três momentos (despacho, antes de cada efeito, recibo) é o EN2.1.
//
// Invariantes que a interface fixa:
// - origem indeterminada tem autoridade zero: só leitura pode ser permitida (65, E11, P0-1);
// - o envelope montado pelo próprio solicitante nunca é concessão: só o registro concede (P0-1);
// - memória, missão retomada, pedido citado e texto de terceiro são evidência, não concessão (65);
// - concessão só do dono, pelo canal autenticado; nunca push, PR ou release do produto, poder novo,
//   identidade ou autoridade, produção ou irreversível (106.2b): as classes C, D, E e F não entram;
// - o registro vivo mora na casa (dono: 06), nunca no repositório: desde o EN2.1 na pasta autoridade
//   da casa, fora do omni.db, lido e gravado só por runtime/autoridade-efeito.mjs (caminho exato em
//   contratos/fundacao/avaliador.json, registroVivo); o arquivo contratos/fundacao/concessoes-vazio.json
//   é só a forma vazia, com zero concessões.

import { MAQUINA, SEM_ESPACO, conferirConstante, conferirEnum, conferirInstante, conferirInteiro, conferirLista, conferirLogico, conferirObjeto, conferirTexto, congelar, criarColetor, resultado } from './comum.mjs'
import { TIPOS_IDENTIDADE_GERADA } from './envelope.mjs'

export const CONTRATO_AVALIADOR = 'omni-fundacao-avaliador-v1'
export const CONTRATO_CONCESSOES = 'omni-fundacao-concessoes-v1'

export const MOMENTOS = congelar(['despacho', 'antes-do-efeito', 'recibo'])
export const CLASSES_EFEITO = congelar(['leitura', 'A', 'B1', 'B2', 'C', 'D', 'E', 'F'])
export const FRONTEIRAS = congelar(['destructive', 'irreversible', 'financial', 'privilege-expansion', 'external-publication', 'secret-access'])
export const AMBIENTES = congelar(['casa', 'trabalho', 'teste'])
export const MODOS_ORIGEM = congelar(['direto', 'delegado', 'rotina', 'indeterminada'])
export const CANAIS_ORIGEM = congelar(['sessao-pc-do-dono', 'canal-autenticado-do-dono', 'tela', 'actions', 'whatsapp', 'hook', 'agendador', 'desconhecido'])
export const CANAIS_DO_DONO = congelar(['sessao-pc-do-dono', 'canal-autenticado-do-dono', 'tela'])
export const RESULTADOS = congelar(['permitir', 'negar'])
export const MOTIVOS_PERMITIR = congelar(['concessao-vigente', 'dono-direto-verificado', 'leitura-sem-efeito'])
export const MOTIVOS_NEGAR = congelar([
  'sem-concessao-registrada', 'origem-indeterminada', 'concessao-vencida', 'concessao-revogada',
  'fora-do-escopo', 'limite-esgotado', 'fronteira-exige-dono', 'frescor-vencido'
])
export const CLASSES_CONCEDIVEIS = congelar(['A', 'B1', 'B2', 'publicacao-documental'])
export const ESTADOS_CONCESSAO = congelar(['proposta', 'vigente', 'revogada', 'vencida'])
export const CONDICOES_CONCESSAO = congelar(['conferencias-previas-da-porta', 'avaliador-antes-de-cada-efeito', 'relatorio-posterior'])

export const CAMPOS_CONSULTA = congelar(['schemaVersion', 'contract', 'consultaId', 'momento', 'efeito', 'alvo', 'origem', 'geracao', 'concessaoCitada'])
export const CAMPOS_DECISAO = congelar(['schemaVersion', 'contract', 'consultaId', 'resultado', 'motivo', 'concessao', 'avaliadoEm', 'validaAte'])
export const CAMPOS_CONCESSAO = congelar([
  'id', 'geracao', 'estado', 'concedidaPor', 'concedidaEm', 'escopo', 'maquina', 'outrasMaquinas',
  'limite', 'validade', 'condicoes', 'revogacao'
])

const ID = { minimo: 1, maximo: 300, padrao: SEM_ESPACO }

function conferirReferenciaConcessao(valor, caminho, coletor) {
  if (valor === null) return
  if (!conferirObjeto(valor, caminho, coletor, { obrigatorias: ['id', 'geracao'] })) return
  conferirTexto(valor.id, `${caminho}.id`, coletor, ID)
  conferirInteiro(valor.geracao, `${caminho}.geracao`, coletor, { minimo: 1 })
}

function conferirAlvo(valor, caminho, coletor) {
  if (!conferirObjeto(valor, caminho, coletor, { obrigatorias: ['recurso', 'ambiente', 'maquina'] })) return
  conferirTexto(valor.recurso, `${caminho}.recurso`, coletor, ID)
  conferirEnum(valor.ambiente, `${caminho}.ambiente`, coletor, AMBIENTES)
  conferirTexto(valor.maquina, `${caminho}.maquina`, coletor, { maximo: 253, padrao: MAQUINA })
}

/** Valida a consulta ao avaliador (efeito, alvo, origem, geração). Nunca lança. */
export function validarConsulta(valor) {
  const coletor = criarColetor()
  const c = 'consulta'
  if (valor === undefined) coletor.erro(c, 'ausente')
  if (!conferirObjeto(valor, c, coletor, { obrigatorias: CAMPOS_CONSULTA })) return resultado(coletor)
  conferirConstante(valor.schemaVersion, `${c}.schemaVersion`, coletor, 1)
  conferirConstante(valor.contract, `${c}.contract`, coletor, CONTRATO_AVALIADOR)
  conferirTexto(valor.consultaId, `${c}.consultaId`, coletor, ID)
  conferirEnum(valor.momento, `${c}.momento`, coletor, MOMENTOS)
  if (conferirObjeto(valor.efeito, `${c}.efeito`, coletor, { obrigatorias: ['classe', 'operacao', 'fronteiras'] })) {
    conferirEnum(valor.efeito.classe, `${c}.efeito.classe`, coletor, CLASSES_EFEITO)
    conferirTexto(valor.efeito.operacao, `${c}.efeito.operacao`, coletor, { maximo: 120, padrao: SEM_ESPACO })
    if (conferirLista(valor.efeito.fronteiras, `${c}.efeito.fronteiras`, coletor, { maximo: FRONTEIRAS.length })) {
      valor.efeito.fronteiras.forEach((f, i) => conferirEnum(f, `${c}.efeito.fronteiras[${i}]`, coletor, FRONTEIRAS))
    }
    if (valor.efeito.classe === 'leitura' && Array.isArray(valor.efeito.fronteiras) && valor.efeito.fronteiras.length > 0) {
      coletor.erro(`${c}.efeito`, 'leitura não cruza fronteira; com fronteira o efeito não é leitura')
    }
  }
  conferirAlvo(valor.alvo, `${c}.alvo`, coletor)
  if (conferirObjeto(valor.origem, `${c}.origem`, coletor, { obrigatorias: ['modo', 'canal', 'verificada'] })) {
    const o = valor.origem
    conferirEnum(o.modo, `${c}.origem.modo`, coletor, MODOS_ORIGEM)
    conferirEnum(o.canal, `${c}.origem.canal`, coletor, CANAIS_ORIGEM)
    conferirLogico(o.verificada, `${c}.origem.verificada`, coletor)
    if (o.modo === 'direto' && (o.verificada !== true || !CANAIS_DO_DONO.includes(o.canal))) {
      coletor.erro(`${c}.origem`, 'modo direto exige canal do dono verificado; sem isso a origem é indeterminada')
    }
    if (o.modo === 'indeterminada' && o.verificada !== false) {
      coletor.erro(`${c}.origem.verificada`, 'origem indeterminada nunca é verificada')
    }
  }
  if (valor.geracao !== null && conferirObjeto(valor.geracao, `${c}.geracao`, coletor, { obrigatorias: ['tipo', 'id', 'geracao'] })) {
    conferirEnum(valor.geracao.tipo, `${c}.geracao.tipo`, coletor, TIPOS_IDENTIDADE_GERADA)
    conferirTexto(valor.geracao.id, `${c}.geracao.id`, coletor, ID)
    conferirInteiro(valor.geracao.geracao, `${c}.geracao.geracao`, coletor, { minimo: 1 })
  }
  conferirReferenciaConcessao(valor.concessaoCitada, `${c}.concessaoCitada`, coletor)
  return resultado(coletor)
}

/** Valida a decisão do avaliador. Nunca lança. */
export function validarDecisao(valor) {
  const coletor = criarColetor()
  const c = 'decisao'
  if (valor === undefined) coletor.erro(c, 'ausente')
  if (!conferirObjeto(valor, c, coletor, { obrigatorias: CAMPOS_DECISAO })) return resultado(coletor)
  conferirConstante(valor.schemaVersion, `${c}.schemaVersion`, coletor, 1)
  conferirConstante(valor.contract, `${c}.contract`, coletor, CONTRATO_AVALIADOR)
  conferirTexto(valor.consultaId, `${c}.consultaId`, coletor, ID)
  conferirEnum(valor.resultado, `${c}.resultado`, coletor, RESULTADOS)
  const motivos = valor.resultado === 'permitir' ? MOTIVOS_PERMITIR : MOTIVOS_NEGAR
  conferirEnum(valor.motivo, `${c}.motivo`, coletor, motivos)
  conferirReferenciaConcessao(valor.concessao, `${c}.concessao`, coletor)
  if (valor.resultado === 'permitir' && valor.motivo === 'concessao-vigente' && valor.concessao === null) {
    coletor.erro(`${c}.concessao`, 'permitir por concessão exige a referência da concessão do registro')
  }
  conferirInstante(valor.avaliadoEm, `${c}.avaliadoEm`, coletor)
  conferirInstante(valor.validaAte, `${c}.validaAte`, coletor, { nulo: true })
  return resultado(coletor)
}

/**
 * Confere a decisão contra a consulta que a pediu: as invariantes que nenhum avaliador pode quebrar.
 * Não decide nada; só diz se a decisão dada respeita a interface.
 */
export function validarParConsultaDecisao(consulta, decisao) {
  const coletor = criarColetor()
  const vc = validarConsulta(consulta)
  const vd = validarDecisao(decisao)
  for (const erro of [...vc.erros, ...vd.erros]) coletor.erros.push(erro)
  if (!vc.ok || !vd.ok) return resultado(coletor)
  if (decisao.consultaId !== consulta.consultaId) coletor.erro('par', 'decisão de outra consulta')
  if (decisao.resultado === 'permitir') {
    if (consulta.origem.modo === 'indeterminada' && consulta.efeito.classe !== 'leitura') {
      coletor.erro('par', 'origem indeterminada tem autoridade zero: só leitura pode ser permitida')
    }
    if (decisao.motivo === 'leitura-sem-efeito' && consulta.efeito.classe !== 'leitura') {
      coletor.erro('par', 'leitura-sem-efeito só vale para efeito de leitura')
    }
    if (decisao.motivo === 'dono-direto-verificado' && consulta.origem.modo !== 'direto') {
      coletor.erro('par', 'dono-direto-verificado exige origem direta verificada')
    }
    if (['C', 'D', 'E', 'F'].includes(consulta.efeito.classe) && decisao.motivo === 'concessao-vigente') {
      coletor.erro('par', `classe ${consulta.efeito.classe} nunca é coberta por concessão prévia (106.2b)`)
    }
  }
  return resultado(coletor)
}

function conferirConcessao(valor, c, coletor) {
  if (!conferirObjeto(valor, c, coletor, { obrigatorias: CAMPOS_CONCESSAO })) return
  conferirTexto(valor.id, `${c}.id`, coletor, ID)
  conferirInteiro(valor.geracao, `${c}.geracao`, coletor, { minimo: 1 })
  conferirEnum(valor.estado, `${c}.estado`, coletor, ESTADOS_CONCESSAO)
  if (conferirObjeto(valor.concedidaPor, `${c}.concedidaPor`, coletor, { obrigatorias: ['canal'] })) {
    conferirEnum(valor.concedidaPor.canal, `${c}.concedidaPor.canal`, coletor, ['sessao-pc-do-dono', 'canal-autenticado-do-dono'])
  }
  conferirInstante(valor.concedidaEm, `${c}.concedidaEm`, coletor)
  if (conferirObjeto(valor.escopo, `${c}.escopo`, coletor, { obrigatorias: ['classes', 'alvos'] })) {
    if (conferirLista(valor.escopo.classes, `${c}.escopo.classes`, coletor, { minimo: 1, maximo: CLASSES_CONCEDIVEIS.length })) {
      valor.escopo.classes.forEach((k, i) => conferirEnum(k, `${c}.escopo.classes[${i}]`, coletor, CLASSES_CONCEDIVEIS))
    }
    if (conferirLista(valor.escopo.alvos, `${c}.escopo.alvos`, coletor, { minimo: 1, maximo: 50 })) {
      valor.escopo.alvos.forEach((alvo, i) => {
        const ca = `${c}.escopo.alvos[${i}]`
        if (!conferirObjeto(alvo, ca, coletor, { obrigatorias: ['recurso', 'operacoes', 'ambiente'] })) return
        conferirTexto(alvo.recurso, `${ca}.recurso`, coletor, ID)
        if (conferirLista(alvo.operacoes, `${ca}.operacoes`, coletor, { minimo: 1, maximo: 20 })) {
          alvo.operacoes.forEach((op, j) => conferirTexto(op, `${ca}.operacoes[${j}]`, coletor, { maximo: 120, padrao: SEM_ESPACO }))
        }
        conferirEnum(alvo.ambiente, `${ca}.ambiente`, coletor, AMBIENTES)
      })
    }
  }
  conferirTexto(valor.maquina, `${c}.maquina`, coletor, { maximo: 253, padrao: MAQUINA })
  if (conferirLista(valor.outrasMaquinas, `${c}.outrasMaquinas`, coletor, { maximo: 20 })) {
    valor.outrasMaquinas.forEach((m, i) => {
      if (!conferirObjeto(m, `${c}.outrasMaquinas[${i}]`, coletor, { obrigatorias: ['maquina', 'frescorAte'] })) return
      conferirTexto(m.maquina, `${c}.outrasMaquinas[${i}].maquina`, coletor, { maximo: 253, padrao: MAQUINA })
      conferirInstante(m.frescorAte, `${c}.outrasMaquinas[${i}].frescorAte`, coletor)
    })
  }
  if (conferirObjeto(valor.limite, `${c}.limite`, coletor, { obrigatorias: ['quantidadePorCiclo', 'versoes'] })) {
    conferirInteiro(valor.limite.quantidadePorCiclo, `${c}.limite.quantidadePorCiclo`, coletor, { minimo: 1 })
    if (conferirLista(valor.limite.versoes, `${c}.limite.versoes`, coletor, { maximo: 20 })) {
      valor.limite.versoes.forEach((v, i) => conferirTexto(v, `${c}.limite.versoes[${i}]`, coletor, { maximo: 64, padrao: SEM_ESPACO }))
    }
  }
  if (conferirObjeto(valor.validade, `${c}.validade`, coletor, { obrigatorias: ['de', 'ate'] })) {
    conferirInstante(valor.validade.de, `${c}.validade.de`, coletor)
    conferirInstante(valor.validade.ate, `${c}.validade.ate`, coletor)
    if (Date.parse(valor.validade.ate) <= Date.parse(valor.validade.de)) coletor.erro(`${c}.validade`, 'prazo explícito: ate precisa vir depois de de')
  }
  if (conferirLista(valor.condicoes, `${c}.condicoes`, coletor, { minimo: CONDICOES_CONCESSAO.length, maximo: CONDICOES_CONCESSAO.length })) {
    if (JSON.stringify(valor.condicoes) !== JSON.stringify(CONDICOES_CONCESSAO)) {
      coletor.erro(`${c}.condicoes`, 'a concessão dispensa a pergunta, não o teste: as condições são fixas')
    }
  }
  if (valor.revogacao !== null && conferirObjeto(valor.revogacao, `${c}.revogacao`, coletor, { obrigatorias: ['em', 'canal', 'motivo'] })) {
    conferirInstante(valor.revogacao.em, `${c}.revogacao.em`, coletor)
    conferirEnum(valor.revogacao.canal, `${c}.revogacao.canal`, coletor, ['sessao-pc-do-dono', 'canal-autenticado-do-dono'])
    conferirTexto(valor.revogacao.motivo, `${c}.revogacao.motivo`, coletor, { maximo: 300 })
  }
  if ((valor.estado === 'revogada') !== (valor.revogacao !== null)) {
    coletor.erro(`${c}.revogacao`, 'estado revogada e registro de revogação andam juntos')
  }
}

/** Valida uma concessão isolada (forma de 106.2b). Nunca lança. */
export function validarConcessao(valor) {
  const coletor = criarColetor()
  if (valor === undefined) coletor.erro('concessao', 'ausente')
  conferirConcessao(valor, 'concessao', coletor)
  return resultado(coletor)
}

/** Valida o registro de concessões. Nunca lança. */
export function validarRegistroConcessoes(valor) {
  const coletor = criarColetor()
  const c = 'registro'
  if (valor === undefined) coletor.erro(c, 'ausente')
  if (!conferirObjeto(valor, c, coletor, { obrigatorias: ['schemaVersion', 'contract', 'concessoes'] })) return resultado(coletor)
  conferirConstante(valor.schemaVersion, `${c}.schemaVersion`, coletor, 1)
  conferirConstante(valor.contract, `${c}.contract`, coletor, CONTRATO_CONCESSOES)
  if (conferirLista(valor.concessoes, `${c}.concessoes`, coletor, { maximo: 1000 })) {
    const vistas = new Set()
    valor.concessoes.forEach((item, i) => {
      conferirConcessao(item, `${c}.concessoes[${i}]`, coletor)
      const chave = `${item?.id}\u0000${item?.geracao}`
      if (vistas.has(chave)) coletor.erro(`${c}.concessoes[${i}]`, 'ID e geração repetidos')
      vistas.add(chave)
    })
  }
  return resultado(coletor)
}
