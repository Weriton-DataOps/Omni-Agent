// Fixtures do registro de autoridade (EN2.1) para os testes. Tudo em casa temporária: nada aqui
// toca a casa real. A concessão de rotina e o comando do dono são sintéticos, de teste.
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import {
  FONTE_PEDIDO_DO_DONO,
  caminhoRegistroAutoridade,
  lerRegistroAutoridade,
  maquinaAtual,
  origemDoDono,
  registrarPedidoDoDono,
  revogarAutoridade
} from '../runtime/autoridade-efeito.mjs'
import {
  OPERACAO_PREPARAR,
  escopoDoComandoDePublicacao,
  recursoDoPreparo
} from '../runtime/publicacao.mjs'

export const JANELA_LARGA = Object.freeze({ de: '2026-01-01T00:00:00.000Z', ate: '2099-12-31T00:00:00.000Z' })
export const EVIDENCIA_DE_TESTE = Object.freeze({ algoritmo: 'sha256', valor: 'e'.repeat(64) })
export const MISSAO_DE_TESTE = Object.freeze({ id: 'missao-publicar-teste', geracao: 1 })

/** Concessão de 106.2b sintética (estado, escopo e validade configuráveis). */
export function concessaoDeTeste({
  id = 'concessao-rotina-teste',
  geracao = 1,
  estado = 'vigente',
  classes = ['A', 'B1'],
  alvos,
  maquina = maquinaAtual(),
  outrasMaquinas = [],
  validade = JANELA_LARGA,
  revogacao = null
} = {}) {
  return {
    id,
    geracao,
    estado,
    concedidaPor: { canal: 'sessao-pc-do-dono' },
    concedidaEm: '2026-01-01T00:00:00.000Z',
    escopo: { classes, alvos },
    maquina,
    outrasMaquinas,
    limite: { quantidadePorCiclo: 3, versoes: [] },
    validade: { ...validade },
    condicoes: ['conferencias-previas-da-porta', 'avaliador-antes-de-cada-efeito', 'relatorio-posterior'],
    revogacao
  }
}

/**
 * Grava concessões direto no registro da casa de teste. Concessão vigente só existe por aqui: a API do
 * EN2.5 (registrarConcessaoProposta) grava só proposta e nenhum código de produção promove.
 */
export async function gravarConcessoes(casa, concessoes) {
  const registro = await lerRegistroAutoridade(casa)
  registro.concessoes.concessoes.push(...concessoes)
  registro.atualizadoEm = new Date().toISOString()
  const caminho = caminhoRegistroAutoridade(casa)
  await mkdir(dirname(caminho), { recursive: true })
  await writeFile(caminho, `${JSON.stringify(registro, null, 2)}\n`)
  return registro
}

/** Concessão vigente de rotina para preparar (B1) as releases dos caminhos dados. */
export function concederPreparoDaRotina(casa, { caminhos = ['personalidade', 'operacional'], ...extra } = {}) {
  return gravarConcessoes(casa, [concessaoDeTeste({
    alvos: caminhos.map((caminho) => ({ recurso: recursoDoPreparo(caminho), operacoes: [OPERACAO_PREPARAR], ambiente: 'casa' })),
    ...extra
  })])
}

/**
 * Registra o comando do dono para publicar um item pela porta do EN2.2 (o pedido do dono com origem
 * verificada no canal dado) e devolve o pedido de publicação que o cita. Nada é declarado pelo
 * chamador além da citação.
 */
export async function comandoDePublicacao(casa, {
  caminho,
  identidade,
  missao = MISSAO_DE_TESTE,
  janela = JANELA_LARGA,
  canal = 'sessao-pc-do-dono'
} = {}) {
  const comando = await registrarPedidoDoDono(casa, {
    fonte: { tipo: FONTE_PEDIDO_DO_DONO, origem: origemDoDono(canal) },
    comando: {
      missao,
      ...escopoDoComandoDePublicacao({ caminho, identidade }),
      janela,
      canal,
      evidencia: EVIDENCIA_DE_TESTE
    }
  })
  return { publicar: true, classe: 'C', comando: { id: comando.id, geracao: comando.geracao }, missao: { ...missao } }
}

/**
 * Revoga o comando citado por um pedido de publicação (pelo canal do dono). A revogação vale na hora
 * em que é gravada, pelo relógio real; não há instante de quem chama.
 */
export function revogarComando(casa, publicacao, { motivo = 'dono-revogou-no-teste' } = {}) {
  return revogarAutoridade(casa, {
    alvo: { tipo: 'comando', id: publicacao.comando.id, geracao: publicacao.comando.geracao },
    canal: 'tela',
    motivo
  })
}
