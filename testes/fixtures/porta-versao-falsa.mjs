// Instalação de mentira para a porta de ativação: base temporária com versoes\<N> e versoes\<N+1>
// seladas pela impressão digital de verdade, atual.json em N, casa temporária com o banco no esquema de N
// e o comando direto do dono para ativar e voltar esses dois sha (a missão é a instalação; não é
// concessão B2 nem DP4). O mesmo arranjo de casa-migracao-pela-porta.test.mjs, usado pelas provas
// P1 (volta) e RL-20 (instalador pela porta). Nada toca a casa real, o versoes\ real nem o plugin.
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { FONTE_PEDIDO_DO_DONO, origemDoDono, registrarPedidoDoDono } from '../../runtime/autoridade-efeito.mjs'
import { carregarSqlite, pastaDoBanco } from '../../runtime/casa/banco.mjs'
import { calcularFingerprintPayload } from '../../runtime/integridade-release.mjs'
import { OPERACAO_ATIVAR, OPERACAO_VOLTA, recursoDaVersao } from '../../runtime/porta-ativacao.mjs'

export const SHA_N = 'a'.repeat(40)
export const SHA_N1 = 'b'.repeat(40)
export const VERSAO_N = '0.1.0'
export const VERSAO_N1 = '0.2.0'
// Sem OMNI_CASA_BANCO nem APPDATA: o banco mora em <casa>\casa, dentro da pasta temporária.
export const ENV = Object.freeze({})
export const MISSAO_DA_INSTALACAO = Object.freeze({ id: 'missao-instalacao-teste', geracao: 1 })
export const AUTORIDADE_DO_DONO = Object.freeze({ origem: origemDoDono('sessao-pc-do-dono'), missao: MISSAO_DA_INSTALACAO })

/** Versão falsa com payload mínimo e o esquema `bancos` em runtime/casa/esquemas.mjs, selada. */
export async function versaoFalsa(base, sha, versao, bancos) {
  const raiz = join(base, 'versoes', sha)
  const arquivos = {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'omni', version: versao }),
    'contratos/marca.json': JSON.stringify({ versao }),
    'dist/marca.js': `export const versao = '${versao}'\n`,
    'hooks/hooks.json': JSON.stringify({ hooks: {} }),
    'runtime/marca.mjs': `export const versao = '${versao}'\n`,
    'runtime/casa/esquemas.mjs': `export const BANCOS = Object.freeze(${JSON.stringify(bancos)})\n`,
    'scripts/leia.txt': `versao ${versao}\n`,
    'skills/omni/SKILL.md': `# Omni ${versao}\n`
  }
  for (const [caminho, conteudo] of Object.entries(arquivos)) {
    await mkdir(dirname(join(raiz, caminho)), { recursive: true })
    await writeFile(join(raiz, caminho), conteudo, 'utf8')
  }
  const { fingerprint } = await calcularFingerprintPayload(raiz)
  await mkdir(join(raiz, 'contratos', 'atualizacao'), { recursive: true })
  await writeFile(join(raiz, 'contratos', 'atualizacao', 'integridade.json'), JSON.stringify({
    schemaVersion: 1,
    contract: 'omni-release-integrity-v1',
    identity: { version: versao, releaseFingerprint: fingerprint }
  }), 'utf8')
  return raiz
}

/**
 * Base e casa temporárias: N com o esquema `velha`, N+1 com `nova` (BANCOS de mentira), ponteiro em N e,
 * com `comando`, o comando direto do dono para ativar e voltar N e N+1.
 */
export async function instalacaoDaPorta(t, { velha, nova, comando = true }) {
  const base = mkdtempSync(join(tmpdir(), 'omni-porta-base-'))
  const casa = mkdtempSync(join(tmpdir(), 'omni-porta-casa-'))
  t.after(() => {
    rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    rmSync(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  })
  await versaoFalsa(base, SHA_N, VERSAO_N, velha)
  await versaoFalsa(base, SHA_N1, VERSAO_N1, nova)
  await writeFile(join(base, 'versoes', 'atual.json'), JSON.stringify({
    sha: SHA_N, versao: VERSAO_N, anterior: null, instalada_em: '2026-12-25T00:00:00.000Z'
  }), 'utf8')
  if (comando) {
    await registrarPedidoDoDono(casa, {
      fonte: { tipo: FONTE_PEDIDO_DO_DONO, origem: origemDoDono('sessao-pc-do-dono') },
      comando: {
        missao: MISSAO_DA_INSTALACAO,
        classes: ['B2'],
        alvos: [SHA_N, SHA_N1].map((sha) => ({ recurso: recursoDaVersao(sha), operacoes: [OPERACAO_ATIVAR, OPERACAO_VOLTA], ambiente: 'casa' })),
        janela: { de: '2026-01-01T00:00:00.000Z', ate: '2099-12-31T00:00:00.000Z' },
        canal: 'sessao-pc-do-dono',
        evidencia: { algoritmo: 'sha256', valor: 'e'.repeat(64) }
      }
    })
  }
  return { base, casa, pastaBanco: pastaDoBanco(casa, ENV) }
}

/** Versões registradas e linhas de uma tabela, lidas só para leitura (sem passar pela casa). */
export function versoesELinhas(arquivo, tabela, coluna) {
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(arquivo, { readOnly: true })
  try {
    return {
      versoes: db.prepare('SELECT versao FROM _migracoes ORDER BY versao').all().map((l) => l.versao),
      linhas: db.prepare(`SELECT ${coluna} AS v FROM ${tabela} ORDER BY id`).all().map((l) => l.v)
    }
  } finally {
    db.close()
  }
}
