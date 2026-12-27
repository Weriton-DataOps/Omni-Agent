// EN5.13 · RF.3 regressão confirmada (r35 linhas 506-511 e 3392-3397; AC38; V37, V19, V22; 96.1; 107.3).
//
// Observada não é atribuída. Piora no uso depois de uma mudança é suspeita, nunca causa: só a medição pelo
// protocolo de 96.1 (carregada, critério fixado antes, oportunidades suficientes, mesmo tipo de tarefa e
// controle) atribui a regressão a uma mudança, e nada volta por correlação.
//
// Atribuída, a volta autônoma só acontece com a concessão vigente (o avaliador único, consultado pela porta
// imediatamente antes de cada efeito), a volta já testada (conferência da porta), efeito reversível e
// dependentes tratados (V22). Ela roda pelo modo de volta da porta do EN4.2 (voltarVersao), que faz o
// readback por raiz; o relatório leva impacto, volta executada, versão antes e depois e a evidência da
// atribuição. Faltando qualquer conferência, contém os novos efeitos daquela mudança (a contenção da porta:
// nenhuma ativação nem volta até o dono decidir; o resto segue) e põe a decisão na fila, com a recomendação.
// Volta que diverge no readback fica no estado que a porta grava (contrato de estados v3: degradado, com
// contenção) e nunca é tentada de novo sozinha: a mesma regressão devolve o que já foi tratado, e outra
// medição da mesma mudança encontra a contenção. O registro separa a divergência conclusiva (estadoReal
// 'divergente': a volta não reproduziu o antes) da inconclusiva (estadoReal 'desconhecido', ativacaoIncerta:
// o readback não provou o banco), sem afirmar causa e sem abrir volta automática.
//
// Nunca amplia a autoridade: a volta autônoma pede sempre como rotina, que o avaliador só julga contra
// concessões; comando do dono não vale para ela, e este módulo não grava nada no registro de autoridade.
//
// O relatório mora ao lado do estado da porta (<base>\versoes\regressoes.json), fora do banco que a volta
// restaura (V19: nada posterior se perde). Retenção por contagem só nos registros; os totais agregados
// ficam para a comparação depois (Q25), sem texto bruto: o impacto e o motivo passam pela sanitização.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import { withLocalFileLock } from '../dist/adapters/local-json/node-local-json-store.js'
import { ORIGEM_ROTINA } from './autoridade-efeito.mjs'
import { classificarEfeito } from './fundacao/escada-evidencia.mjs'
import { caminhoDaContencao, conterAtivacao, lerEstadoDaAtivacao, voltarVersao } from './porta-ativacao.mjs'
import { enfileirarItemDaFila, sanitizarTextoLivre } from './registro-entidades.mjs'

export const CONTRATO_RELATORIO_REGRESSOES = 'omni-regressao-confirmada-v1'
export const TIPO_ITEM_FILA_REGRESSAO = 'attributed-regression'
export const DECISOES_REGRESSAO = Object.freeze(['observada', 'voltou', 'contida', 'degradado'])
const MAXIMO_REGISTROS = 200
const SHA_GIT = /^[0-9a-f]{40}$/
const ID_REGRESSAO = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/
const TOTAIS = Object.freeze(['observadas', 'voltaram', 'contidas', 'degradadas', 'revertidasPorCorrelacao'])
const TOTAL_DA_DECISAO = Object.freeze({ observada: 'observadas', voltou: 'voltaram', contida: 'contidas', degradado: 'degradadas' })

export const caminhoDoRelatorioDeRegressoes = (base) => join(base, 'versoes', 'regressoes.json')

function exigirAbsoluto(valor, nome) {
  if (typeof valor !== 'string' || !isAbsolute(valor)) throw new Error(`A regressão confirmada exige ${nome} absoluta.`)
}

const texto = (valor, maximo = 300) => sanitizarTextoLivre(typeof valor === 'string' ? valor : String(valor ?? ''), maximo)

// Classe do efeito de 96.1 → motivo de não atribuir. Só 'regressao' atribui.
const MOTIVO_DA_CLASSE = Object.freeze({
  'util-nao-testada': 'sem-criterio-previo',
  'oportunidade-insuficiente': 'oportunidade-insuficiente',
  comprovada: 'nao-piorou',
  'sem-efeito': 'nao-piorou',
  'revogada-ou-substituida': 'fora-da-janela'
})

/**
 * Atribuição pelo protocolo de 96.1 (pura). Devolve { atribuida, motivo, classe }: atribuída só com a
 * mudança nomeada (sha da versão), a evidência da medição, a classe 'regressao' da escada (carregada,
 * critério fixado antes, oportunidades suficientes, resultado pior), o mesmo tipo de tarefa e o controle.
 */
export function atribuicaoDaRegressao(regressao) {
  const medicao = regressao?.medicao ?? {}
  if (!SHA_GIT.test(regressao?.mudanca ?? '')) return { atribuida: false, motivo: 'sem-mudanca-atribuida', classe: null }
  if (typeof regressao?.evidencia !== 'string' || !regressao.evidencia.trim()) return { atribuida: false, motivo: 'sem-evidencia', classe: null }
  const efeito = classificarEfeito({
    carregada: medicao.carregada === true,
    criterioPrevio: medicao.criterioPrevio === true,
    oportunidades: medicao.oportunidades,
    resultado: medicao.resultado ?? null
  })
  if (efeito.classe === null) return { atribuida: false, motivo: 'fora-da-janela', classe: null }
  if (efeito.classe !== 'regressao') return { atribuida: false, motivo: MOTIVO_DA_CLASSE[efeito.classe] ?? 'nao-piorou', classe: efeito.classe }
  if (medicao.mesmoTipoDeTarefa !== true) return { atribuida: false, motivo: 'outro-tipo-de-tarefa', classe: efeito.classe }
  if (medicao.controle !== true) return { atribuida: false, motivo: 'sem-controle', classe: efeito.classe }
  return { atribuida: true, motivo: 'protocolo-96.1', classe: efeito.classe }
}

// ---------------------------------------------------------------------------------------------------
// Relatório (ao lado do estado da porta).

function totaisVazios() {
  return Object.fromEntries(TOTAIS.map((chave) => [chave, 0]))
}

function documentoVazio() {
  return { schemaVersion: 1, contract: CONTRATO_RELATORIO_REGRESSOES, registros: [], totais: totaisVazios() }
}

async function lerDocumento(base) {
  let bruto
  try {
    bruto = await readFile(caminhoDoRelatorioDeRegressoes(base), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return documentoVazio()
    throw error
  }
  const lido = JSON.parse(bruto)
  if (lido?.schemaVersion !== 1 || lido.contract !== CONTRATO_RELATORIO_REGRESSOES || !Array.isArray(lido.registros) ||
    !TOTAIS.every((chave) => Number.isSafeInteger(lido.totais?.[chave]) && lido.totais[chave] >= 0)) {
    throw new Error('Relatório de regressões fora do contrato: nada é gravado por cima.')
  }
  return lido
}

async function gravarDocumento(base, doc) {
  const caminho = caminhoDoRelatorioDeRegressoes(base)
  await mkdir(dirname(caminho), { recursive: true })
  const temporario = `${caminho}.novo`
  await writeFile(temporario, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
  await rename(temporario, caminho)
}

/** O relatório da RF.3 (só leitura): os registros mais recentes e os totais agregados, que nunca caem. */
export async function lerRelatorioDeRegressoes(base) {
  exigirAbsoluto(base, 'base')
  const doc = await lerDocumento(base)
  return { registros: structuredClone(doc.registros), resumo: { ...doc.totais } }
}

// ---------------------------------------------------------------------------------------------------
// Tratamento.

function lerAtual(base) {
  try {
    const lido = JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8').replace(/^\uFEFF/, ''))
    return { sha: typeof lido?.sha === 'string' ? lido.sha : null, versao: typeof lido?.versao === 'string' ? lido.versao : null }
  } catch {
    return { sha: null, versao: null }
  }
}

function recomendacao(motivo) {
  if (motivo.startsWith('contencao-existente')) return 'decidir a contencao que ja esta na fila antes de qualquer nova volta'
  if (motivo.startsWith('mudanca-nao-aplicada')) return 'conferir a versao aplicada; a medicao aponta outra mudanca'
  if (motivo.startsWith('efeito-externo')) return 'decidir a correcao do efeito externo; a volta local nao o desfaz'
  if (motivo.startsWith('dependentes-nao-tratados')) return 'tratar os dependentes listados e so entao voltar pela porta'
  if (motivo.includes(':concessao')) return 'voltar pela porta com decisao do dono ou conceder a volta desta versao'
  if (motivo.startsWith('sem-evidencia-verificada')) return 'gravar a medicao pelo protocolo de 96.1 no registro da casa e medir de novo; sinal declarado nao volta nada'
  if (motivo.includes('alvo-mudou')) return 'a porta trocou de versao entre a medicao e a volta; medir de novo a versao aplicada antes de qualquer volta'
  if (motivo.startsWith('volta-nao-segura')) return 'refazer a volta testada da versao anterior antes de voltar'
  if (motivo.startsWith('readback-inconclusivo')) return 'conferir o banco com o escritor solto; estado real desconhecido, nenhuma nova tentativa automatica da mesma volta'
  return 'recuperar pelo estado preservado da porta e decidir; nenhuma nova tentativa automatica da mesma volta'
}

function resumoDosPassos(passos) {
  return (Array.isArray(passos) ? passos : []).map((p) => ({
    passo: String(p?.passo ?? ''),
    efeito: p?.efeito === true,
    ...(p?.falhou ? { falhou: true } : {})
  }))
}

async function porNaFila(casa, regressao, versao, decisao, motivo, agora, semEvidencia = false) {
  try {
    const enfileirado = await enfileirarItemDaFila(casa, {
      kind: TIPO_ITEM_FILA_REGRESSAO,
      signature: `regressao:${regressao.mudanca}`,
      reason: texto(`Regressao ${semEvidencia ? 'declarada sem evidencia verificada' : 'atribuida'} a ${versao ?? regressao.mudanca.slice(0, 12)} ${decisao}: ${motivo}. Recomendacao: ${recomendacao(motivo)}.`),
      evidenceId: regressao.id
    }, { at: agora().toISOString() })
    return { filaItemId: enfileirado.item.id, fila: enfileirado.result }
  } catch (error) {
    // A fila indisponível não esconde a contenção nem o relatório: o registro diz que a decisão não entrou.
    return { filaItemId: null, fila: 'fila-indisponivel', filaErro: texto(error?.code ?? error?.message ?? 'erro', 100) }
  }
}

// Registro de medição: a medição pelo protocolo de 96.1, os dependentes e o efeito externo só valem lidos daqui,
// conferidos pelo sha256 dos bytes que a regressão referencia em `evidencia` ('sha256:<hex>'). O que o chamador
// declara no próprio objeto nunca atribui nem libera a volta.
export const CONTRATO_MEDICAO_REGRESSAO = 'omni-medicao-regressao-v1'
const EVIDENCIA_SHA = /^sha256:([0-9a-f]{64})$/
const sha256 = (valor) => createHash('sha256').update(valor).digest('hex')

export const caminhoDaMedicaoDeRegressao = (casa, id) => join(casa, 'learning', 'medicoes-regressao', `${sha256(String(id))}.json`)

async function medicaoConferida(casa, regressao) {
  const referencia = EVIDENCIA_SHA.exec(typeof regressao?.evidencia === 'string' ? regressao.evidencia : '')
  if (!referencia) return { ok: false, motivo: 'sem-referencia' }
  let bytes
  try {
    bytes = await readFile(caminhoDaMedicaoDeRegressao(casa, regressao.id))
  } catch (error) {
    return { ok: false, motivo: error?.code === 'ENOENT' ? 'sem-registro' : 'registro-ilegivel' }
  }
  if (sha256(bytes) !== referencia[1]) return { ok: false, motivo: 'sha256-nao-confere' }
  let lido
  try {
    lido = JSON.parse(bytes.toString('utf8'))
  } catch {
    return { ok: false, motivo: 'registro-ilegivel' }
  }
  if (lido?.schemaVersion !== 1 || lido.contract !== CONTRATO_MEDICAO_REGRESSAO || lido.regressao !== regressao.id ||
    lido.mudanca !== regressao.mudanca || !lido.medicao || typeof lido.medicao !== 'object' ||
    !Array.isArray(lido.dependentes) || typeof lido.efeitoExterno !== 'boolean') {
    return { ok: false, motivo: 'registro-fora-do-contrato' }
  }
  return { ok: true, medicao: lido.medicao, dependentes: lido.dependentes, efeitoExterno: lido.efeitoExterno }
}

/**
 * RF.3: trata uma regressão medida em uso. `regressao`: { id, mudanca (sha da versão), impacto, evidencia
 * ('sha256:<hex>' do registro de medição em caminhoDaMedicaoDeRegressao) }. Medição, dependentes e efeito externo
 * vêm só do registro conferido; sem ele, a atribuição declarada contém e enfileira, sem voltar. Devolve
 * { resultado, registro }, com resultado observada, voltou, contida, degradado ou ja-tratada. Casa e base são
 * obrigatórias: nunca adivinha a real. `ganchos.antesDaVolta` existe para o teste da corrida (a porta mudar entre
 * a leitura e a volta); a revalidação de verdade é da porta, sob a trava dela.
 *
 * Produtor: hoje nenhum código de produção chama esta função (a medição em uso é do G6). A rotina NÃO está ligada.
 */
export async function tratarRegressaoConfirmada({ base, casa, env = process.env, plugin = null, regressao, ganchos = {}, agora = () => new Date() } = {}) {
  exigirAbsoluto(base, 'base')
  exigirAbsoluto(casa, 'casa')
  if (!ID_REGRESSAO.test(regressao?.id ?? '')) throw new Error('A regressão confirmada exige um id estável (1 a 121 caracteres seguros).')
  await mkdir(join(base, 'versoes'), { recursive: true })
  return withLocalFileLock(join(base, 'versoes', '.regressoes.lock'), async () => {
    const doc = await lerDocumento(base)
    const existente = doc.registros.find((item) => item.id === regressao.id)
    if (existente) return { resultado: 'ja-tratada', registro: structuredClone(existente) }

    const conferida = await medicaoConferida(casa, regressao)
    const sinais = conferida.ok
      ? { ...regressao, medicao: conferida.medicao, dependentes: conferida.dependentes, efeitoExterno: conferida.efeitoExterno }
      : null
    const atribuicao = sinais ? atribuicaoDaRegressao(sinais) : atribuicaoDaRegressao(regressao)
    // Sem registro conferido, o declarado nunca atribui. Contém e enfileira quando o declarado bastaria para
    // atribuir ou quando a regressão referencia um registro que não confere (ausente, alterado, fora do contrato).
    const semEvidencia = !conferida.ok && (atribuicao.atribuida || conferida.motivo !== 'sem-referencia')
    if (!conferida.ok) atribuicao.atribuida = false
    const antes = lerAtual(base)
    const registro = {
      id: regressao.id,
      mudanca: SHA_GIT.test(regressao.mudanca ?? '') ? regressao.mudanca : null,
      atribuida: atribuicao.atribuida,
      motivoAtribuicao: atribuicao.motivo,
      decisao: 'observada',
      motivo: atribuicao.motivo,
      voltou: false,
      impacto: texto(regressao.impacto) || null,
      evidenciaAtribuicao: texto(regressao.evidencia, 120) || null,
      versaoAntes: { sha: antes.sha, versao: antes.versao },
      versaoDepois: null,
      volta: null,
      contencao: false,
      filaItemId: null,
      em: agora().toISOString()
    }

    if (atribuicao.atribuida || semEvidencia) {
      let motivoDaContencao = null
      const estado = await lerEstadoDaAtivacao(base)
      const item = estado.item
      const pendentes = (Array.isArray(sinais?.dependentes) ? sinais.dependentes : [])
        .filter((dep) => dep?.tratada !== true)
        .map((dep) => texto(dep?.id, 60) || 'sem-id')
      if (semEvidencia) {
        motivoDaContencao = `sem-evidencia-verificada: ${conferida.motivo}`
      } else if (existsSync(caminhoDaContencao(base))) {
        let anterior = ''
        try {
          anterior = JSON.parse(readFileSync(caminhoDaContencao(base), 'utf8'))?.motivo ?? ''
        } catch {
          anterior = 'ilegivel'
        }
        registro.decisao = 'contida'
        registro.motivo = texto(`contencao-existente: ${anterior}`)
        registro.contencao = true
      } else if (item?.estado !== 'aplicado' || item.para !== regressao.mudanca) {
        motivoDaContencao = `mudanca-nao-aplicada: item ${item?.estado ?? 'ausente'}`
      } else if (sinais.efeitoExterno === true) {
        motivoDaContencao = 'efeito-externo-irreversivel'
      } else if (pendentes.length > 0) {
        motivoDaContencao = `dependentes-nao-tratados: ${pendentes.join(', ')}`
      } else {
        if (typeof ganchos?.antesDaVolta === 'function') await ganchos.antesDaVolta()
        // A autoridade da volta autônoma é sempre a da rotina: só concessão vigente a cobre (V37). O item lido
        // acima vai como esperado: a porta o revalida sob a trava dela, antes de qualquer efeito.
        const volta = await voltarVersao({
          base, casa, env, plugin, autoridade: { origem: { ...ORIGEM_ROTINA } },
          esperado: { item: item.id, geracao: item.geracao, para: regressao.mudanca }, agora
        })
        if (volta.recusado) {
          const conferida = volta.conferencia?.[volta.motivo]?.motivo
          motivoDaContencao = volta.motivo === 'contencao'
            ? 'contencao-existente'
            : `volta-nao-segura:${volta.motivo}${conferida ? `:${conferida}` : ''}`
        } else {
          const readback = (volta.passos ?? []).find((p) => p?.passo === 'readback')
          registro.volta = { estado: volta.estado ?? null, passos: resumoDosPassos(volta.passos), readback: readback?.evidencia ?? null }
          registro.versaoDepois = volta.readback?.ponteiro
            ? { sha: volta.readback.ponteiro.sha ?? null, versao: volta.readback.ponteiro.versao ?? null }
            : null
          if (volta.voltou === true && volta.estado === 'preparado') {
            registro.decisao = 'voltou'
            registro.voltou = true
            registro.motivo = 'volta-autonoma-sob-concessao'
          } else {
            // A porta já gravou o estado verdadeiro e a contenção: nada é tentado de novo aqui.
            registro.decisao = volta.estado === 'degradado' ? 'degradado' : 'contida'
            registro.motivo = texto(volta.contencao?.motivo ?? 'volta-sem-readback-igual')
            registro.contencao = Boolean(volta.contencao)
            if (volta.igualAoAntes === false) {
              // EN5.13 (r35:3397, r35:509): divergência conclusiva (ponteiro, raiz, plugin ou hashes do banco
              // diferentes) é a volta que falhou; a inconclusiva (banco sem hash) deixa o estado real
              // desconhecido. Os dois casos seguem no estado da porta, sem nova tentativa automática.
              const incerta = volta.readbackInconclusivo === true
              registro.estadoReal = incerta ? 'desconhecido' : 'divergente'
              registro.ativacaoIncerta = incerta
            }
          }
        }
      }
      if (motivoDaContencao) {
        registro.decisao = 'contida'
        registro.motivo = texto(motivoDaContencao)
        const prefixo = semEvidencia ? 'regressao-declarada-sem-evidencia-contida' : 'regressao-atribuida-contida'
        const contida = await conterAtivacao({ base, motivo: `${prefixo}: ${registro.motivo}`, agora })
        registro.contencao = Boolean(contida.contencao)
      }
      if (registro.decisao !== 'voltou') {
        Object.assign(registro, await porNaFila(casa, regressao, antes.versao, registro.decisao, registro.motivo, agora, semEvidencia))
      }
    }

    doc.registros = [...doc.registros, registro].slice(-MAXIMO_REGISTROS)
    doc.totais[TOTAL_DA_DECISAO[registro.decisao]] += 1
    if (registro.voltou && !registro.atribuida) doc.totais.revertidasPorCorrelacao += 1
    await gravarDocumento(base, doc)
    return { resultado: registro.decisao, registro: structuredClone(registro) }
  })
}
