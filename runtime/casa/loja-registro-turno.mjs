// EN5.1 · Guarda do registro por turno no omni.db (tabela registro_turnos, v6). Um produtor (o compositor),
// uma guarda (esta loja), só por acréscimo (r34 RI.1 P1-11; C30, 46, A8, V12). O registro entra validado
// pelo contrato puro do EN0.7 (runtime/fundacao/registro-turno.mjs) e sai do jeito que entrou. O mesmo
// evento duas vezes é recusado pelo UNIQUE; UPDATE e DELETE, pelos gatilhos da migração.
//
// A abertura não migra (EN4.4): numa casa ainda na v5 a tabela não existe e a gravação lança; quem chama
// (runtime/compositor-turno.mjs) anota a degradação e o turno segue.
import { comBancoDaCasa } from './banco.mjs'
import { validarRegistroTurno } from '../fundacao/registro-turno.mjs'

export class RegistroTurnoInvalidoError extends Error {
  constructor(erros) {
    super(`registro por turno fora do contrato: ${erros.join('; ')}`)
    this.name = 'RegistroTurnoInvalidoError'
    this.code = 'OMNI_REGISTRO_TURNO_INVALIDO'
  }
}

/** Grava um registro por turno. Lança se o registro sair do contrato, se o evento já tiver registro ou se o banco não aceitar. */
export function gravarRegistroTurno(casa, registro, env = process.env) {
  const validacao = validarRegistroTurno(registro)
  if (!validacao.ok) throw new RegistroTurnoInvalidoError(validacao.erros)
  return comBancoDaCasa(casa, 'omni', (db) => {
    const resultado = db.prepare(`INSERT INTO registro_turnos
      (evento_id, sessao, maquina, raiz_versao, raiz_fingerprint, contexto_hash, caracteres, corpo, gravado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      registro.eventoId,
      registro.sessao,
      registro.maquina,
      registro.raiz.versao,
      registro.raiz.fingerprint,
      registro.contexto.hash,
      registro.contexto.caracteres,
      JSON.stringify(registro),
      registro.gravadoEm
    )
    return { seq: Number(resultado.lastInsertRowid), eventoId: registro.eventoId }
  }, env)
}

/** Registros na ordem de gravação (o mais antigo primeiro); com `sessao`, só os dela. */
export function listarRegistrosTurno(casa, env = process.env, { sessao } = {}) {
  return comBancoDaCasa(casa, 'omni', (db) => {
    const linhas = sessao === undefined
      ? db.prepare('SELECT corpo FROM registro_turnos ORDER BY seq').all()
      : db.prepare('SELECT corpo FROM registro_turnos WHERE sessao IS ? ORDER BY seq').all(sessao)
    return linhas.map((linha) => JSON.parse(linha.corpo))
  }, env)
}

/** C30: algum destes eventos já tem registro nesta sessão? (a ativação já entregue neste prompt). Só leitura.
 * O escopo é a sessão: o id do prompt vem do host e o registro de outra sessão não prova nada sobre esta. */
export function existeRegistroTurno(casa, eventoIds, sessao, env = process.env) {
  if (!Array.isArray(eventoIds) || eventoIds.length === 0) return false
  if (typeof sessao !== 'string' || !sessao) return false
  return comBancoDaCasa(casa, 'omni', (db) => db.prepare(
    `SELECT 1 FROM registro_turnos WHERE sessao = ? AND evento_id IN (${eventoIds.map(() => '?').join(', ')}) LIMIT 1`
  ).get(sessao, ...eventoIds) !== undefined, env)
}

/** Quantos turnos têm registro (uso real: turnos com registro na janela, contagem no omni.db). */
export function contarRegistrosTurno(casa, env = process.env, { desde = null } = {}) {
  return comBancoDaCasa(casa, 'omni', (db) => (desde === null
    ? db.prepare('SELECT count(*) AS n FROM registro_turnos').get().n
    : db.prepare('SELECT count(*) AS n FROM registro_turnos WHERE gravado_em >= ?').get(desde).n), env)
}
