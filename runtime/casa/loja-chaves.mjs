// Chaves da casa (0.38.0): interruptores explícitos e reversíveis desta máquina, no nucleo.db.
// Cada chave tem nome fixo no catálogo abaixo, nasce DESLIGADA (linha ausente = desligada) e só muda
// por comando do dono (`node runtime/nucleo.mjs chave --nome <chave> --ligar | --desligar`). Quem usa
// a chave só lê: nada liga a si mesmo. Como a instalação, a chave é por máquina — ligar aqui não liga
// no PC do lado —, e cada mudança vai ao _diario do nucleo.db.
import { agoraIso, maquinaAtual, transacao } from './banco.mjs'
import { NucleoError } from './loja-nucleo.mjs'

export const CHAVES = Object.freeze({
  'ponte-vigia': Object.freeze({
    descricao: 'liga a vigia da ponte do GitHub do Actions (o antigo PONTE_VIGIA) como filha do servir do Omni, com o token do escopo ponte nascido no servir',
    padrao: false
  })
})

function exigirChave(chave) {
  if (typeof chave !== 'string' || !Object.hasOwn(CHAVES, chave)) {
    throw new NucleoError('chave-desconhecida', 'Chave da casa desconhecida.', Object.keys(CHAVES))
  }
  return CHAVES[chave]
}

function exigirMaquina(maquina) {
  if (typeof maquina !== 'string' || maquina.length === 0 || maquina.length > 253 || maquina !== maquina.toLowerCase() || maquina.includes('/')) {
    throw new NucleoError('dados-invalidos', 'Nome de máquina inválido.')
  }
}

const linhaDaChave = (db, maquina, chave) =>
  db.prepare('SELECT ligada, desde FROM chaves WHERE id = ? AND apagado_em IS NULL').get(`${maquina}/${chave}`)

export function lerChave(db, chave, { maquina = maquinaAtual() } = {}) {
  const catalogo = exigirChave(chave)
  exigirMaquina(maquina)
  const linha = linhaDaChave(db, maquina, chave)
  return {
    chave,
    ligada: linha ? linha.ligada === 1 : catalogo.padrao,
    desde: linha ? linha.desde : null,
    descricao: catalogo.descricao
  }
}

export function listarChaves(db, { maquina = maquinaAtual() } = {}) {
  return Object.keys(CHAVES).map((chave) => lerChave(db, chave, { maquina }))
    .map(({ chave, ligada, desde, descricao }) => ({ chave, ligada, desde, descricao }))
}

export function definirChave(db, chave, ligada, { maquina = maquinaAtual(), agora = agoraIso() } = {}) {
  exigirChave(chave)
  if (ligada !== true && ligada !== false) throw new NucleoError('dados-invalidos', 'A chave só aceita ligada ou desligada.')
  exigirMaquina(maquina)
  const id = `${maquina}/${chave}`
  const valor = ligada ? 1 : 0
  const mudou = transacao(db, () => {
    const atual = db.prepare('SELECT ligada, apagado_em FROM chaves WHERE id = ?').get(id)
    if (!atual) {
      db.prepare(`INSERT INTO chaves (id, maquina, chave, ligada, desde, origem_maquina, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, maquina, chave, valor, agora, maquina, agora, agora)
      return true
    }
    if (atual.ligada === valor && atual.apagado_em === null) return false
    db.prepare(`UPDATE chaves SET ligada = ?, desde = ?, origem_maquina = ?, atualizado_em = ?, apagado_em = NULL,
      versao = versao + 1 WHERE id = ?`).run(valor, agora, maquina, agora, id)
    return true
  })
  return { chave, ligada, mudou }
}
