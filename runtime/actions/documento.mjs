// Documento: o texto integral de um arquivo projetado (Actions, state, registry). Comum a todos os
// importadores e à reconciliação: lê o bruto com limite, só aceita o que volta idêntico em UTF-8 (senão
// a projeção não seria byte a byte) e grava em `documentos` registrando o sha em `_projecoes`.
import { readFileSync, statSync } from 'node:fs'

import { sha256 } from './banco.mjs'
import { registrarProjecao } from './projecao-disco.mjs'
import { sincronizarLinha } from './linhas.mjs'

export const LIMITE_DOCUMENTO = 512 * 1024 // um ponto passa de 30 KB; isto só barra arquivo estranho

export function lerBruto(caminho) {
  const st = statSync(caminho)
  if (st.size > LIMITE_DOCUMENTO) throw new Error(`arquivo maior que o limite: ${caminho}`)
  return readFileSync(caminho)
}

export function comoTexto(bruto, id) {
  const texto = bruto.toString('utf8')
  if (!Buffer.from(texto, 'utf8').equals(bruto)) throw new Error(`não é UTF-8 válido: ${id}`)
  return texto
}

// entrada: { id, caminho, formato, ... } → + { sha, bytes, texto, mtimeMs }
export function lerDocumento(entrada) {
  const { mtimeMs } = statSync(entrada.caminho)
  const bruto = lerBruto(entrada.caminho)
  return { ...entrada, sha: sha256(bruto), bytes: bruto.length, texto: comoTexto(bruto, entrada.id), mtimeMs }
}

// Documento montado a partir de um texto (a escrita pelo banco). mtimeMs: a hora da escrita.
export function documentoDeTexto(entrada, texto, mtimeMs = Date.now()) {
  const bruto = Buffer.from(texto, 'utf8')
  return { ...entrada, sha: sha256(bruto), bytes: bruto.length, texto, mtimeMs }
}

// Grava o documento; devolve true quando é novo ou mudou. papel: 'ingerida' (veio do disco) ou
// 'escrita' (o banco mudou e o disco vai receber). `extra`: colunas a mais de documentos (ex.: interno).
// mtime_ms só acompanha mudança de conteúdo (migração 0004) e não sobe versão.
export function ingerirDocumento(db, d, { maquina, papel = 'ingerida', extra = {} }) {
  const r = sincronizarLinha(db, 'documentos', d.id, { formato: d.formato, conteudo: d.texto, sha256: d.sha, bytes: d.bytes, ...extra }, { maquina })
  registrarProjecao(db, d.id, d.sha, papel)
  const mudou = r !== 'igual'
  if (mudou) db.prepare('UPDATE documentos SET mtime_ms = ? WHERE id = ?').run(d.mtimeMs ?? Date.now(), d.id)
  return mudou
}
