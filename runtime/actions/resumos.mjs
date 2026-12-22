// Os pedidos de ok do resumo da ponte do Rick (lote 2, item 4). Migração 0007.
//
// A regra que manda aqui: **o ok é dele, e chega pela tela** — o card do Actions na ilha, ou, depois, o
// WhatsApp dele passando pelo Omni, que chama a mesma rota. Comentário no GitHub não chega nestas
// funções: quem cria o pedido é a ponte (escopo `ponte`), quem decide é a tela (escopo `tela`), e a ponte
// não tem rota para decidir. Essa separação vive na tabela de rotas da API e está provada lá.
//
// Estado: 'esperando' → 'ok' | 'negado'. Publicar é outro passo, e só depois do ok: assim o livro-caixa
// (o comentário publicado no GitHub) e o banco contam a mesma história.
import { contexto } from './escrita.mjs'
import { novoId } from './execucoes.mjs'

export const ID_RESUMO = /^\d{8}-\d{6}-[0-9a-f]{4}$/
export const ESTADOS_DO_RESUMO = ['esperando', 'ok', 'negado']
const LIMITE = { chave: 200, url: 500, pergunta: 500, motivo: 500 }

const erroHttp = (http, mensagem) => Object.assign(new Error(mensagem), { http })
const limpo = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max)
const soPonte = (c, o) => { if (c.ator !== 'ponte') throw new Error(`${o} só pela ponte`) }
const soTela = (c, o) => { if (c.ator !== 'tela') throw new Error(`${o} só pela tela, por ele`) }

const COLUNAS = 'id, chave, issue, url, pergunta, estado, motivo, pedido_em, decidido_em, publicado_em'
const comoObjeto = (l) => (l
  ? {
      id: l.id,
      chave: l.chave,
      issue: l.issue,
      url: l.url,
      pergunta: l.pergunta,
      estado: l.estado,
      motivo: l.motivo ?? null,
      pedidoEm: l.pedido_em,
      decididoEm: l.decidido_em ?? null,
      publicadoEm: l.publicado_em ?? null
    }
  : null)

function conferirId(id) {
  if (!ID_RESUMO.test(String(id))) throw erroHttp(404, 'resumo inválido')
  return String(id)
}

function porId(db, id) {
  const l = db.prepare(`SELECT ${COLUNAS} FROM _resumos_ponte WHERE id = ?`).get(conferirId(id))
  if (!l) throw erroHttp(404, 'resumo não encontrado')
  return comoObjeto(l)
}

// A ponte pede o ok. Mesma chave duas vezes (reinício da vigia antes de o comentário sair) devolve o
// pedido que já existe, intocado: nenhum pedido novo, nenhum carimbo mexido.
export function pedirOkDeResumo(db, op, { chave, issue, url, pergunta } = {}) {
  const c = contexto(op)
  soPonte(c, 'pedir o ok de um resumo')
  const ch = limpo(chave, LIMITE.chave)
  if (!ch) throw new Error('o pedido precisa de chave')
  const n = Number(issue)
  if (!Number.isInteger(n) || n <= 0) throw new Error('issue: um número inteiro positivo')
  const linha = {
    chave: ch,
    issue: n,
    url: limpo(url, LIMITE.url),
    pergunta: limpo(pergunta, LIMITE.pergunta),
    estado: 'esperando',
    pedido_em: c.agora
  }
  const gravar = db.prepare(`INSERT INTO _resumos_ponte (id, chave, issue, url, pergunta, estado, pedido_em)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (chave) DO NOTHING`)
  // o id tem a hora e 2 bytes de sorte; se der azar com um id já usado, tenta outro (a chave é que manda)
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const id = novoId(c.agora)
    try {
      gravar.run(id, linha.chave, linha.issue, linha.url, linha.pergunta, linha.estado, linha.pedido_em)
      break
    } catch (e) {
      if (tentativa === 2 || !String(e?.message ?? '').includes('UNIQUE')) throw e
    }
  }
  return comoObjeto(db.prepare(`SELECT ${COLUNAS} FROM _resumos_ponte WHERE chave = ?`).get(ch))
}

// Leitura: a lista para o card da ilha. Sem estado, vem tudo (o mais novo primeiro).
export function listarResumos(db, { estado = '' } = {}) {
  const e = String(estado ?? '')
  if (e && !ESTADOS_DO_RESUMO.includes(e)) throw new Error(`estado: ${ESTADOS_DO_RESUMO.join(', ')}`)
  const sql = `SELECT ${COLUNAS} FROM _resumos_ponte${e ? ' WHERE estado = ?' : ''} ORDER BY pedido_em DESC, id DESC`
  return (e ? db.prepare(sql).all(e) : db.prepare(sql).all()).map(comoObjeto)
}

// O ok (ou a recusa) dele, pela tela. Duas vezes não vale: pedido já decidido responde 409.
export function decidirResumo(db, op, id, { ok, motivo = '' } = {}) {
  const c = contexto(op)
  soTela(c, 'o ok do resumo')
  const atual = porId(db, id)
  if (atual.estado !== 'esperando') throw erroHttp(409, `esse resumo já foi ${atual.estado === 'ok' ? 'autorizado' : 'recusado'}`)
  const estado = ok ? 'ok' : 'negado'
  db.prepare('UPDATE _resumos_ponte SET estado = ?, motivo = ?, decidido_em = ? WHERE id = ?')
    .run(estado, limpo(motivo, LIMITE.motivo) || null, c.agora, atual.id)
  return porId(db, atual.id)
}

// A ponte avisa que publicou. Sem o ok dele não existe publicação: a trava fica aqui também, e não só
// no plano da ponte.
export function resumoPublicado(db, op, id) {
  const c = contexto(op)
  soPonte(c, 'marcar o resumo como publicado')
  const atual = porId(db, id)
  if (atual.estado !== 'ok') throw erroHttp(409, 'resumo sem o ok dele não se publica')
  if (atual.publicadoEm) return atual
  db.prepare('UPDATE _resumos_ponte SET publicado_em = ? WHERE id = ?').run(c.agora, atual.id)
  return porId(db, atual.id)
}
