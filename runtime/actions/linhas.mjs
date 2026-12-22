// Gravação de linha viva com as regras da casa: insere com as colunas de sincronização, atualiza
// só quando algum campo muda (e então sobe a versão, o que leva a mudança ao _diario), e nunca
// apaga de fato: o que some vira lápide em apagado_em. Reimportar a mesma coisa não toca o banco.
import { agoraIso } from './banco.mjs'

const NOME = /^[a-z_][a-z0-9_]*$/

function conferirNome(n) {
  if (!NOME.test(n)) throw new Error(`nome de tabela ou coluna inválido: ${n}`)
  return n
}

// undefined vira null; booleano vira 0/1 (o SQLite não tem booleano)
function normalizar(dados) {
  const saida = {}
  for (const [k, v] of Object.entries(dados)) {
    conferirNome(k)
    saida[k] = v === undefined ? null : typeof v === 'boolean' ? Number(v) : v
  }
  return saida
}

// Devolve 'inserida', 'atualizada' ou 'igual'.
export function sincronizarLinha(db, tabela, id, dados, { maquina }) {
  conferirNome(tabela)
  const d = normalizar(dados)
  const atual = db.prepare(`SELECT * FROM ${tabela} WHERE id = ?`).get(id)
  const agora = agoraIso()
  if (!atual) {
    const linha = { id, ...d, origem_maquina: maquina, criado_em: agora, atualizado_em: agora }
    const cols = Object.keys(linha)
    db.prepare(`INSERT INTO ${tabela} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...Object.values(linha))
    return 'inserida'
  }
  const muda = atual.apagado_em !== null || Object.entries(d).some(([k, v]) => atual[k] !== v)
  if (!muda) return 'igual'
  const cols = Object.keys(d)
  db.prepare(`UPDATE ${tabela} SET ${cols.map((c) => `${c} = ?`).join(', ')},
    atualizado_em = ?, origem_maquina = ?, versao = versao + 1, apagado_em = NULL WHERE id = ?`)
    .run(...Object.values(d), agora, maquina, id)
  return 'atualizada'
}

// Lápide em toda linha viva do grupo (coluna = valor; sem coluna, a tabela inteira) cujo id não
// está em `vivos`. Devolve quantas viraram lápide.
export function apagarAusentes(db, tabela, coluna, valor, vivos, { maquina }) {
  conferirNome(tabela)
  const filtro = coluna ? `${conferirNome(coluna)} = ? AND ` : ''
  const params = coluna ? [valor] : []
  const ids = db.prepare(`SELECT id FROM ${tabela} WHERE ${filtro}apagado_em IS NULL`).all(...params).map((l) => l.id)
  const manter = new Set(vivos)
  const agora = agoraIso()
  const apagar = db.prepare(`UPDATE ${tabela} SET apagado_em = ?, atualizado_em = ?, origem_maquina = ?, versao = versao + 1 WHERE id = ?`)
  let n = 0
  for (const id of ids) {
    if (manter.has(id)) continue
    apagar.run(agora, agora, maquina, id)
    n += 1
  }
  return n
}
