#!/usr/bin/env node
// `node runtime/actions-migrar.mjs --de <oraculo.db> [--seco]`: leva o Actions do banco do Oracle para o
// actions.db da casa do Omni (o corte de 22/12/2026). A origem abre só para leitura. A seco, só conta.
// A regra inteira (o que vai, o que nunca é sobrescrito, a conferência) está em runtime/actions/migrar.mjs.
// A saída é um JSON no stdout: as contas por tabela e o total. Código 0 = migrou ou não havia o que
// migrar; 1 = recusou (conflito, dado próprio no destino, conferência que não bateu); 2 = uso errado.
//
// O servir do Omni NÃO pode estar no ar durante a migração real: ele reconciliaria o depósito num
// actions.db vazio, e a migração recusaria por "dado próprio". O CLI confere pelo servir.json da casa.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ErroDaMigracao, migrarActions } from './actions/migrar.mjs'
import { arquivoServir } from './casa/acesso-agente.mjs'
import { processoVivo } from './casa/sessoes-vivas.mjs'
import { casaDoNucleo } from './nucleo.mjs'

const USO = 'uso: node runtime/actions-migrar.mjs --de <oraculo.db> [--seco]'

function servirNoAr(casa, env, vivo) {
  try {
    const s = JSON.parse(readFileSync(arquivoServir(casa, env), 'utf8'))
    return Number.isInteger(s?.pid) && vivo(s.pid) ? s.pid : null
  } catch { return null }
}

export function rodarMigracao(argv, { env = process.env, saida = process.stdout, casa = casaDoNucleo(env), vivo = processoVivo } = {}) {
  const escrever = (o) => saida.write(`${JSON.stringify(o, null, 1)}\n`)
  const i = argv.indexOf('--de')
  const de = i >= 0 ? argv[i + 1] : undefined
  const seco = argv.includes('--seco')
  const sobra = argv.filter((a, j) => a !== '--seco' && a !== '--de' && j !== i + 1)
  if (!de || de.startsWith('--') || sobra.length) {
    escrever({ ok: false, erro: USO })
    return 2
  }
  if (!seco) {
    const pid = servirNoAr(casa, env, vivo)
    if (pid) {
      escrever({ ok: false, erro: `o servir do Omni está no ar (pid ${pid}): feche a ilha antes da migração real` })
      return 1
    }
  }
  try {
    const r = migrarActions({ origem: resolve(de), casa, env, seco })
    escrever(r)
    return r.ok ? 0 : 1
  } catch (falha) {
    if (!(falha instanceof ErroDaMigracao)) throw falha
    escrever({ ok: false, erro: falha.message })
    return 1
  }
}

const direto = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (direto) {
  try {
    process.exitCode = rodarMigracao(process.argv.slice(2))
  } catch (falha) {
    process.stdout.write(`${JSON.stringify({ ok: false, erro: `falha inesperada na migração: ${String(falha?.message ?? falha).slice(0, 300)}` })}\n`)
    process.exitCode = 1
  }
}
