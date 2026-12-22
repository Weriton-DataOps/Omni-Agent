#!/usr/bin/env node
// `node runtime/maos-actions.mjs <comando> [argumentos]`: as mãos do Actions. A visita das 07h e a sessão do
// VS Code que recebeu uma execução mexem no depósito e devolvem o estado por aqui.
// Desde 22/12/2026 o Actions é módulo nativo do Omni (runtime/actions/): as mãos rodam as rotas do Actions
// no próprio processo, no actions.db da casa — sem Oracle, sem servir no ar e sem token. Os comandos estão
// no cabeçalho de runtime/actions/maos.mjs. A saída é sempre um JSON no stdout; erro sai com código 1.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ErroDasMaos, executarMaos, raizConferida } from './actions/maos.mjs'
import { arquivoServir } from './casa/acesso-agente.mjs'
import { processoVivo } from './casa/sessoes-vivas.mjs'
import { casaDoNucleo } from './nucleo.mjs'

export { arquivoServir }

export async function rodarMaos(argv, { env = process.env, saida = process.stdout, casa = casaDoNucleo(env), vivo = processoVivo, relogio = Date.now } = {}) {
  let r
  try {
    const raiz = raizConferida({ env, arquivoServir: arquivoServir(casa, env), vivo })
    r = executarMaos(argv, { casa, env, raiz, relogio })
  } catch (falha) {
    if (!(falha instanceof ErroDasMaos)) throw falha
    r = { codigo: 1, saida: { ok: false, erro: falha.message } }
  }
  saida.write(`${JSON.stringify(r.saida, null, 1)}\n`)
  return r.codigo
}

const direto = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (direto) {
  try {
    process.exitCode = await rodarMaos(process.argv.slice(2))
  } catch {
    process.stdout.write(`${JSON.stringify({ ok: false, erro: 'falha inesperada nas mãos do Actions' })}\n`)
    process.exitCode = 1
  }
}
