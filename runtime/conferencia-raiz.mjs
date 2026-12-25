// EN4.1 · Manifesto aplicado dentro da trava (r35; AC24, P1-1, V21). O EN1.7 consulta o manifesto no
// início do hook; entre essa conferência e o efeito pode chegar uma instalação nova (outra sessão roda o
// omni-instalar.ps1). Aqui o hook deixa um conferente no contexto assíncrono da operação, e cada efeito
// (etapa, migração, commit, push, instalação, confirmação da release carregada na volta) confere de
// novo, com a trava na mão: relê só a identidade do atual.json (síncrono, um arquivo pequeno) e, se ela
// mudou desde a conferência inicial, a raiz instalada passa a ser desconhecida e a decisão é a da
// divergência indeterminada (incompatível e exige reinício recusam; a segura segue).
//
// Fora de um hook (linha de comando, testes, operador manual) não há conferente e nada muda. Sem
// dependências além do Node: o banco importa este módulo no caminho quente.
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const RESULTADO_RECUSADO = 'recusado-pela-compatibilidade'
export const OPERACAO_MIGRACAO = 'casa.migrar-banco-ao-abrir'

export class CompatibilidadeRecusadaError extends Error {
  constructor(recusa) {
    super(`Operação recusada pela compatibilidade: ${recusa?.operacao ?? 'desconhecida'} (${recusa?.motivo ?? 'sem-motivo'}).`)
    this.name = 'CompatibilidadeRecusadaError'
    this.code = 'OMNI_COMPATIBILIDADE_RECUSADA'
    this.recusa = recusa
  }
}

const contexto = new AsyncLocalStorage()

/** Só a identidade da raiz instalada ({ versao, sha }); null se não há instalação legível. */
export function normalizarIdentidade(lido) {
  if (!lido || typeof lido !== 'object') return null
  return {
    versao: typeof lido.versao === 'string' ? lido.versao : null,
    sha: typeof lido.sha === 'string' ? lido.sha : null
  }
}

/** Lê versoes/atual.json da instalação de forma síncrona. Nunca lança. */
export function identidadeInstalada(base) {
  if (!base) return null
  try {
    return normalizarIdentidade(JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8').replace(/^\uFEFF/, '')))
  } catch {
    return null
  }
}

function mesmaIdentidade(a, b) {
  return (a?.versao ?? null) === (b?.versao ?? null) && (a?.sha ?? null) === (b?.sha ?? null) && Boolean(a) === Boolean(b)
}

/** Roda `trabalho` com o conferente da operação no contexto; efeitos lá dentro conferem de novo. */
export function comConferenciaNaTrava(conferente, operacao, trabalho) {
  if (!conferente) return trabalho()
  return contexto.run({ conferente, operacao }, trabalho)
}

/**
 * Confere com o conferente dado (sem depender do contexto). Devolve null se pode seguir, ou a recusa
 * { operacao, momento, decisao, motivo }, anotada em conferente.recusas.
 */
export function conferirCom(conferente, operacao, momento) {
  if (!conferente) return null
  let decisao = conferente.decidir(operacao)
  let motivo = 'raiz-divergente'
  if (!decisao.startsWith('recusar')) {
    if (mesmaIdentidade(identidadeInstalada(conferente.base), conferente.identidade)) return null
    decisao = conferente.decidirNaTroca(operacao)
    motivo = 'raiz-trocada'
    if (!decisao.startsWith('recusar')) return null
  }
  const recusa = { operacao, momento, decisao, motivo }
  conferente.recusas.push(recusa)
  return recusa
}

/** Conferência dentro da trava, pelo contexto. Sem conferente no contexto: null (nada a conferir). */
export function conferirNaTrava(momento, { operacao } = {}) {
  const atual = contexto.getStore()
  if (!atual) return null
  return conferirCom(atual.conferente, operacao ?? atual.operacao, momento)
}

/** Igual a conferirNaTrava, mas lança CompatibilidadeRecusadaError (para código síncrono, como o banco). */
export function exigirConferenciaNaTrava(momento, opcoes) {
  const recusa = conferirNaTrava(momento, opcoes)
  if (recusa) throw new CompatibilidadeRecusadaError(recusa)
}
