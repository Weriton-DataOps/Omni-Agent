// A migração do Actions do oraculo.db para o actions.db da casa do Omni (22/12/2026). Uma vez, no corte.
//
// O que vai: só o que é do Actions — os documentos `actions/%`, as tabelas de domínio (pontos, vereditos,
// histórico, projetos_actions, entregas, visitas, execuções, anexos), as projeções `actions/%`, a importação
// do tipo actions, a cota, os resumos da ponte e as conversas. O que é do Oracle (registry/, state/, o
// registro `projetos`, as credenciais, o diário dele) fica onde está.
//
// As garantias:
//   - a origem abre só para leitura (readOnly): o banco do Oracle nunca é escrito;
//   - nunca sobrescreve: linha que já existe no destino com a mesma chave e o mesmo conteúdo é "igual";
//     com conteúdo diferente é "conflito" e não é tocada;
//   - não mistura: se o destino já tem dado próprio (linha que não veio desta origem), ou se há conflito,
//     a migração real não grava nada — o Actions do Omni nasceu antes dela e quem decide é o dono;
//   - é idempotente: a segunda rodada acha tudo "igual" e não grava nada;
//   - confere por contagem: depois de gravar, cada linha da origem tem de existir igual no destino, tabela
//     por tabela, ainda dentro da transação; se a conta não bate, nada fica gravado (ROLLBACK).
// A seco, faz as mesmas contas e não abre o destino para escrita (se o actions.db não existe, nem o cria).
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { MIGRACOES_ACTIONS } from '../casa/esquemas.mjs'
import { comBanco } from '../casa/banco.mjs'
import { arquivoDoActions } from './banco.mjs'

// Em ordem de dependência (o ponto antes do veredito, o projeto antes da entrega). `onde` filtra a origem.
export const TABELAS = Object.freeze([
  { nome: 'documentos', chave: ['id'], onde: "id LIKE 'actions/%'" },
  { nome: 'pontos', chave: ['id'] },
  { nome: 'vereditos', chave: ['id'] },
  { nome: 'historico', chave: ['id'] },
  { nome: 'projetos_actions', chave: ['id'] },
  { nome: 'entregas', chave: ['id'] },
  { nome: 'visitas', chave: ['id'] },
  { nome: 'execucoes', chave: ['id'] },
  { nome: 'anexos', chave: ['id'] },
  { nome: '_projecoes', chave: ['arquivo', 'sha256'], onde: "arquivo LIKE 'actions/%'" },
  { nome: '_importacoes', chave: ['id'], onde: "tipo = 'actions'" },
  { nome: '_cotas', chave: ['dia', 'tipo'] },
  { nome: '_resumos_ponte', chave: ['id'] },
  { nome: '_conversas_canais', chave: ['issue'] },
  { nome: '_conversas', chave: ['id'] }
])

export class ErroDaMigracao extends Error {}

const colunasDe = (db, tabela) => db.prepare(`PRAGMA table_info(${tabela})`).all().map((c) => c.name)
const existeTabela = (db, tabela) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabela))
const chaveDe = (linha, chave) => JSON.stringify(chave.map((c) => linha[c]))
// Comparação de conteúdo: as colunas do destino, na ordem dele, com bytes como hexa.
const valor = (v) => (v instanceof Uint8Array ? `hex:${Buffer.from(v).toString('hex')}` : v)
const assinatura = (linha, colunas) => JSON.stringify(colunas.map((c) => valor(linha[c] ?? null)))

function lerOrigem(origem, t, colunas) {
  if (!existeTabela(origem, t.nome)) return []
  const daOrigem = new Set(colunasDe(origem, t.nome))
  const faltam = colunas.filter((c) => !daOrigem.has(c))
  if (faltam.length) throw new ErroDaMigracao(`a origem não tem ${t.nome}.${faltam.join(', ')}: o oraculo.db é de uma versão que esta migração não conhece`)
  return origem.prepare(`SELECT ${colunas.join(', ')} FROM ${t.nome}${t.onde ? ` WHERE ${t.onde}` : ''}`).all()
}

// As contas de uma tabela: { origem, novos, iguais, conflitos, proprias } e as linhas novas a gravar.
function contar(origem, destino, t, colunasDestino) {
  const linhas = lerOrigem(origem, t, colunasDestino)
  const noDestino = new Map()
  if (destino) for (const l of destino.prepare(`SELECT ${colunasDestino.join(', ')} FROM ${t.nome}`).all()) noDestino.set(chaveDe(l, t.chave), l)
  const novas = []
  let iguais = 0
  const conflitos = []
  const vistas = new Set()
  for (const l of linhas) {
    const k = chaveDe(l, t.chave)
    vistas.add(k)
    const ja = noDestino.get(k)
    if (!ja) novas.push(l)
    else if (assinatura(ja, colunasDestino) === assinatura(l, colunasDestino)) iguais += 1
    else conflitos.push(k)
  }
  const proprias = [...noDestino.keys()].filter((k) => !vistas.has(k)).length
  return { contas: { origem: linhas.length, novos: novas.length, iguais, conflitos: conflitos.length, proprias }, novas, conflitos }
}

// As colunas do actions.db como as migrações da casa o criam (para contar a seco sem destino).
function colunasDoEsquema() {
  const db = new DatabaseSync(':memory:')
  try {
    for (const m of MIGRACOES_ACTIONS) db.exec(m.sql)
    return new Map(TABELAS.map((t) => [t.nome, colunasDe(db, t.nome)]))
  } finally { db.close() }
}

function abrirOrigem(arquivo) {
  if (!arquivo || !existsSync(arquivo)) throw new ErroDaMigracao(`a origem não existe: ${arquivo}`)
  return new DatabaseSync(arquivo, { readOnly: true })
}

function resumir(tabelas) {
  const total = { origem: 0, novos: 0, iguais: 0, conflitos: 0, proprias: 0 }
  for (const c of Object.values(tabelas)) for (const k of Object.keys(total)) total[k] += c[k]
  return total
}

// migrarActions({ origem, casa, env, seco }) → { ok, seco, gravou, tabelas: { nome: contas }, total, motivo?, conferencia? }
// `origem` é o caminho do oraculo.db (ou de uma cópia dele). O destino é o actions.db da casa.
export function migrarActions({ origem: arquivoOrigem, casa, env = process.env, seco = false, arquivoDestino = arquivoDoActions(casa, env) } = {}) {
  const origem = abrirOrigem(arquivoOrigem)
  try {
    if (seco) {
      // a seco: o destino só é lido se já existe, e só para leitura
      const colunas = colunasDoEsquema()
      const destino = existsSync(arquivoDestino) ? new DatabaseSync(arquivoDestino, { readOnly: true }) : null
      try {
        const tabelas = {}
        for (const t of TABELAS) {
          const usar = destino && existeTabela(destino, t.nome) ? destino : null
          tabelas[t.nome] = contar(origem, usar, t, colunas.get(t.nome)).contas
        }
        const total = resumir(tabelas)
        const v = veredito(total)
        return { ok: true, seco: true, gravou: false, tabelas, total, gravaria: v.podeGravar, motivo: v.motivo }
      } finally { destino?.close() }
    }

    return comBanco(arquivoDestino, MIGRACOES_ACTIONS, (destino) => {
      const colunas = new Map(TABELAS.map((t) => [t.nome, colunasDe(destino, t.nome)]))
      const contagens = TABELAS.map((t) => ({ t, ...contar(origem, destino, t, colunas.get(t.nome)) }))
      const tabelas = Object.fromEntries(contagens.map((c) => [c.t.nome, c.contas]))
      const total = resumir(tabelas)
      const v = veredito(total)
      if (!v.podeGravar) return { ok: v.semNada, seco: false, gravou: false, tabelas, total, motivo: v.motivo }

      destino.exec('BEGIN IMMEDIATE')
      try {
        for (const { t, novas } of contagens) {
          const cols = colunas.get(t.nome)
          const inserir = destino.prepare(`INSERT INTO ${t.nome} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
          for (const l of novas) inserir.run(...cols.map((c) => l[c] ?? null))
        }
        // a conferência, ainda dentro da transação: cada linha da origem está igual no destino
        const conferencia = {}
        for (const t of TABELAS) {
          const c = contar(origem, destino, t, colunas.get(t.nome)).contas
          conferencia[t.nome] = { origem: c.origem, iguais: c.iguais }
          if (c.iguais !== c.origem || c.novos !== 0 || c.conflitos !== 0) {
            throw new ErroDaMigracao(`a conferência não bateu em ${t.nome}: ${c.origem} na origem, ${c.iguais} iguais no destino`)
          }
        }
        destino.exec('COMMIT')
        return { ok: true, seco: false, gravou: true, tabelas, total, conferencia }
      } catch (falha) {
        try { destino.exec('ROLLBACK') } catch { /* a transação já caiu */ }
        throw falha
      }
    }, env)
  } finally { origem.close() }
}

function veredito(total) {
  if (total.novos === 0) {
    return {
      podeGravar: false, semNada: true,
      motivo: total.conflitos ? `nada a migrar: tudo já está no destino (${total.conflitos} linha(s) mudaram no Omni desde a migração e ficam como estão)` : 'nada a migrar: tudo já está no destino'
    }
  }
  if (total.conflitos) return { podeGravar: false, semNada: false, motivo: `${total.conflitos} linha(s) com a mesma chave e conteúdo diferente no destino: nada foi gravado` }
  if (total.proprias) return { podeGravar: false, semNada: false, motivo: `o actions.db já tem ${total.proprias} linha(s) que não vieram desta origem (o Actions do Omni rodou antes da migração): nada foi gravado` }
  return { podeGravar: true, semNada: false }
}
