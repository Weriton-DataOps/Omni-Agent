// EN4.2 · Volta independente e verificada; ativação incerta e degradado (r35; AC25, RI.1 P1-2, V17 a
// V20, V32, 107.3; notas E §3.1). A porta de ativação troca a versão com o ponteiro por último; a volta
// parte da versão anterior guardada, com o plugin fixado por versão. Mapa: conferência antes (artefato,
// alvo, volta testada, concessão) → volta → readback por raiz → estado do contrato da fundação.
//
// Tudo em casa temporária, com duas versões falsas (N e N+1) seladas pela impressão digital de verdade
// e um plugin falso: nada toca a casa real, o versoes\ real nem o plugin instalado.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { FONTE_PEDIDO_DO_DONO, origemDoDono, registrarPedidoDoDono } from '../runtime/autoridade-efeito.mjs'
import { carregarSqlite } from '../runtime/casa/banco.mjs'
import { validarRegistroTransicao } from '../runtime/fundacao/estados.mjs'
import { calcularFingerprintPayload } from '../runtime/integridade-release.mjs'
import {
  OPERACAO_ATIVAR,
  OPERACAO_VOLTA,
  ativarVersao,
  caminhoDaContencao,
  decidirEstadoDaAtivacao,
  lerEstadoDaAtivacao,
  recursoDaVersao,
  voltarVersao
} from '../runtime/porta-ativacao.mjs'

const SHA_N = 'a'.repeat(40)
const SHA_N1 = 'b'.repeat(40)
const VERSAO_N = '0.1.0'
const VERSAO_N1 = '0.2.0'
// Sem OMNI_CASA_BANCO nem APPDATA: o banco mora em <casa>\casa, dentro da pasta temporária.
const ENV = Object.freeze({})
const MISSAO = Object.freeze({ id: 'missao-volta-teste', geracao: 1 })
const AUTORIDADE = Object.freeze({ origem: origemDoDono('sessao-pc-do-dono'), missao: MISSAO })

const hashDoArquivo = (arquivo) => createHash('sha256').update(readFileSync(arquivo)).digest('hex')
const lerAtual = (base) => JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'))
const trilha = (estado) => estado.registros.map((r) => `${r.de}>${r.para}:${r.gatilho}`)

function usarBanco(arquivo, uso) {
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(arquivo)
  try {
    return uso(db)
  } finally {
    db.close()
  }
}

// Versão falsa com o payload mínimo e o contrato de integridade selado pela impressão digital real.
async function versaoFalsa(base, sha, versao) {
  const raiz = join(base, 'versoes', sha)
  const arquivos = {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'omni', version: versao }),
    'contratos/marca.json': JSON.stringify({ versao }),
    'dist/marca.js': `export const versao = '${versao}'\n`,
    'hooks/hooks.json': JSON.stringify({ hooks: {} }),
    'runtime/marca.mjs': `export const versao = '${versao}'\n`,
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

async function instalacao(t) {
  const base = await mkdtemp(join(tmpdir(), 'omni-porta-base-'))
  const casa = await mkdtemp(join(tmpdir(), 'omni-porta-casa-'))
  t.after(() => Promise.all([rm(base, { recursive: true, force: true }), rm(casa, { recursive: true, force: true })]))
  const raizN = await versaoFalsa(base, SHA_N, VERSAO_N)
  const raizN1 = await versaoFalsa(base, SHA_N1, VERSAO_N1)
  await writeFile(join(base, 'versoes', 'atual.json'), JSON.stringify({
    sha: SHA_N, versao: VERSAO_N, anterior: null, instalada_em: '2026-12-25T00:00:00.000Z'
  }), 'utf8')
  const pastaBanco = join(casa, 'casa')
  await mkdir(pastaBanco, { recursive: true })
  usarBanco(join(pastaBanco, 'omni.db'), (db) => {
    db.exec('CREATE TABLE t (v TEXT)')
    db.prepare('INSERT INTO t VALUES (?)').run('antes')
  })
  return { base, casa, raizN, raizN1, pastaBanco }
}

// Plugin falso fixado por versão. mentePara: diz que fixou aquela versão e não fixa (a pane do
// ponteiro mudado com o plugin não). quebraEm: lança ao fixar aquela versão.
function pluginFalso(raiz, versao, { mentePara = null, quebraEm = null } = {}) {
  const estado = { versao, raiz }
  const chamadas = []
  return {
    estado,
    chamadas,
    async ler() {
      return { ...estado }
    },
    async fixar({ versao: alvo, raiz: raizAlvo }) {
      chamadas.push(alvo)
      if (quebraEm === alvo) throw new Error(`plugin ${alvo} não instalou`)
      if ([].concat(mentePara).includes(alvo)) return
      Object.assign(estado, { versao: alvo, raiz: raizAlvo })
    }
  }
}

// Comando do dono (sessão do PC, origem verificada) para ativar e voltar entre N e N+1 nesta casa.
async function concederAoDono(casa) {
  await registrarPedidoDoDono(casa, {
    fonte: { tipo: FONTE_PEDIDO_DO_DONO, origem: origemDoDono('sessao-pc-do-dono') },
    comando: {
      missao: MISSAO,
      classes: ['B2'],
      alvos: [SHA_N, SHA_N1].map((sha) => ({
        recurso: recursoDaVersao(sha), operacoes: [OPERACAO_ATIVAR, OPERACAO_VOLTA], ambiente: 'casa'
      })),
      janela: { de: '2026-01-01T00:00:00.000Z', ate: '2099-12-31T00:00:00.000Z' },
      canal: 'sessao-pc-do-dono',
      evidencia: { algoritmo: 'sha256', valor: 'e'.repeat(64) }
    }
  })
}

const migrarCriandoTabela = ({ pastaBanco }) =>
  usarBanco(join(pastaBanco, 'omni.db'), (db) => db.exec('CREATE TABLE migrada (x INTEGER)'))

// O que o readback por raiz diz sobre a instalação, sem o campo `anterior` (que a volta muda de propósito).
function identidade(readback) {
  return {
    ponteiro: { sha: readback?.ponteiro?.sha, versao: readback?.ponteiro?.versao },
    raiz: readback?.raiz,
    plugin: readback?.plugin,
    banco: readback?.banco
  }
}

function conferirRegistros(estado) {
  for (const registro of estado.registros) {
    const v = validarRegistroTransicao(registro)
    assert.equal(v.ok, true, `registro gravado fora do contrato: ${JSON.stringify(v.erros)}`)
  }
}

test('decidirEstadoDaAtivacao segue o contrato: readback ok aplica, falha sem efeito volta a preparado, falha com efeito fica incerta', () => {
  assert.equal(decidirEstadoDaAtivacao({ item: 'i', passos: [{ passo: 'ponteiro', efeito: true }, { passo: 'readback', efeito: false }] }), 'aplicado')
  assert.equal(decidirEstadoDaAtivacao({ item: 'i', passos: [{ passo: 'banco', efeito: false, falhou: true }] }), 'preparado')
  assert.equal(decidirEstadoDaAtivacao({ item: 'i', passos: [{ passo: 'banco', efeito: true }, { passo: 'plugin', falhou: true }] }), 'ativacao-incerta')
  assert.equal(decidirEstadoDaAtivacao({ item: 'i', passos: [{ passo: 'ponteiro', efeito: true }, { passo: 'readback', falhou: true }] }), 'ativacao-incerta')
})

test('instalar N+1 e voltar a N: o readback depois da volta é igual ao de antes e o banco restaurado tem o hash do backup', async (t) => {
  const { base, casa, raizN, raizN1, pastaBanco } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N)

  const ativacao = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, migrar: migrarCriandoTabela })
  assert.equal(ativacao.estado, 'aplicado', JSON.stringify(ativacao.passos ?? ativacao))
  assert.deepEqual([lerAtual(base).sha, lerAtual(base).anterior], [SHA_N1, SHA_N])
  assert.deepEqual(plugin.estado, { versao: VERSAO_N1, raiz: raizN1 }, 'plugin fixado na versão ativada')
  assert.deepEqual(ativacao.passos.map((p) => p.passo), ['banco', 'plugin', 'ponteiro', 'readback'], 'ponteiro por último, readback depois')
  assert.deepEqual(Object.values(ativacao.conferencia).map((c) => c.ok), [true, true, true, true])
  assert.deepEqual(Object.keys(ativacao.conferencia), ['artefato', 'alvo', 'voltaTestada', 'concessao'])

  const volta = await voltarVersao({ base, casa, env: ENV, plugin, autoridade: AUTORIDADE })
  assert.equal(volta.estado, 'preparado', JSON.stringify(volta))
  assert.equal(volta.igualAoAntes, true)
  assert.deepEqual(identidade(volta.readback), identidade(ativacao.antes), 'readback depois da volta = antes da ativação')
  assert.deepEqual(plugin.estado, { versao: VERSAO_N, raiz: raizN }, 'plugin fixado de volta em N')
  assert.equal(lerAtual(base).sha, SHA_N)
  const restaurado = hashDoArquivo(join(pastaBanco, 'omni.db'))
  assert.equal(volta.banco.restaurado['omni.db'], restaurado)
  assert.equal(volta.banco.backup['omni.db'], restaurado, 'hash do banco restaurado = hash do backup')
  t.diagnostic(`omni.db restaurado ${restaurado} = backup ${volta.banco.backup['omni.db']}`)

  const estado = await lerEstadoDaAtivacao(base)
  assert.deepEqual(trilha(estado), [
    'preparado>em-execucao:ativacao',
    'em-execucao>aplicado:readback',
    'aplicado>preparado:desfazer'
  ])
  conferirRegistros(estado)
})

test('pane: ponteiro mudado e plugin não → ativação incerta → volta → readback igual ao antes → preparado', async (t) => {
  const { base, casa, raizN, pastaBanco } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N, { mentePara: VERSAO_N1 })

  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, migrar: migrarCriandoTabela })
  const estado = await lerEstadoDaAtivacao(base)
  assert.deepEqual(trilha(estado), [
    'preparado>em-execucao:ativacao',
    'em-execucao>ativacao-incerta:falha-parcial',
    'ativacao-incerta>preparado:volta'
  ])
  const incerta = estado.registros[1]
  assert.ok(incerta.efeitos.includes('ponteiro') && incerta.efeitos.includes('banco'), JSON.stringify(incerta))
  assert.equal(r.estado, 'preparado')
  assert.equal(r.volta.igualAoAntes, true)
  assert.deepEqual(identidade(r.volta.readback), identidade(r.antes))
  assert.equal(lerAtual(base).sha, SHA_N)
  assert.equal(r.volta.banco.backup['omni.db'], hashDoArquivo(join(pastaBanco, 'omni.db')), 'hash do banco restaurado = hash do backup')
  assert.equal(existsSync(caminhoDaContencao(base)), false, 'volta que confere não deixa contenção')
  conferirRegistros(estado)
  t.diagnostic(`trilha ${trilha(estado).join(' | ')}`)
})

test('volta que falha → degradado com contenção; nova ativação é recusada até o dono decidir', async (t) => {
  const { base, casa, raizN } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N, { mentePara: VERSAO_N1, quebraEm: VERSAO_N })

  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE })
  const estado = await lerEstadoDaAtivacao(base)
  assert.deepEqual(trilha(estado), [
    'preparado>em-execucao:ativacao',
    'em-execucao>ativacao-incerta:falha-parcial',
    'ativacao-incerta>degradado:volta-falhou'
  ])
  assert.equal(r.estado, 'degradado')
  conferirRegistros(estado)
  const contencao = JSON.parse(await readFile(caminhoDaContencao(base), 'utf8'))
  assert.equal(contencao.estado, 'degradado')
  assert.equal(contencao.item, estado.item.id)
  assert.match(contencao.motivo, /plugin/)

  const atualAntes = readFileSync(join(base, 'versoes', 'atual.json'), 'utf8')
  const outra = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin: pluginFalso(raizN, VERSAO_N), autoridade: AUTORIDADE })
  assert.equal(outra.recusado, true)
  assert.equal(outra.motivo, 'contencao')
  assert.equal(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'), atualAntes, 'a contenção não deixa ninguém mexer no ponteiro')
  t.diagnostic(`contenção: ${contencao.motivo}`)
})

test('volta que não reproduz o antes não fecha: o plugin diz que voltou e não voltou → degradado com contenção', async (t) => {
  const { base, casa, raizN } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N, { mentePara: [VERSAO_N1, VERSAO_N] })
  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, voltarSozinho: false })
  assert.equal(r.estado, 'ativacao-incerta')
  // Daqui em diante o plugin fica preso numa raiz que não é a de antes.
  plugin.estado.raiz = join(base, 'versoes', SHA_N1)
  const volta = await voltarVersao({ base, casa, env: ENV, plugin, autoridade: AUTORIDADE })
  assert.deepEqual(volta.passos.filter((p) => p.falhou).map((p) => p.passo), ['readback'])
  assert.equal(volta.igualAoAntes, false)
  assert.equal(volta.estado, 'degradado')
  assert.match(volta.contencao.motivo, /plugin/)
  assert.deepEqual(trilha(await lerEstadoDaAtivacao(base)).at(-1), 'ativacao-incerta>degradado:volta-falhou')
})

test('backup adulterado: a conferência antes reprova a volta testada, a volta não mexe em nada e o item fica degradado', async (t) => {
  const { base, casa, raizN, pastaBanco } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N, { mentePara: VERSAO_N1 })
  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, voltarSozinho: false })
  assert.equal(r.estado, 'ativacao-incerta')

  const guardado = join(base, 'versoes', '.volta', SHA_N, 'banco', 'omni.db')
  await writeFile(guardado, 'adulterado', 'utf8')
  const bancoAntes = hashDoArquivo(join(pastaBanco, 'omni.db'))
  const atualAntes = readFileSync(join(base, 'versoes', 'atual.json'), 'utf8')

  const volta = await voltarVersao({ base, casa, env: ENV, plugin, autoridade: AUTORIDADE })
  assert.equal(volta.conferencia.voltaTestada.ok, false)
  assert.deepEqual(volta.passos, [], 'conferência reprovada: nenhum passo da volta')
  assert.equal(volta.estado, 'degradado')
  assert.equal(hashDoArquivo(join(pastaBanco, 'omni.db')), bancoAntes)
  assert.equal(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'), atualAntes)
  assert.equal(existsSync(caminhoDaContencao(base)), true)
})

test('sem concessão a conferência antes recusa a ativação: nada é escrito, nem backup', async (t) => {
  const { base, casa, raizN } = await instalacao(t)
  const plugin = pluginFalso(raizN, VERSAO_N)
  const atualAntes = readFileSync(join(base, 'versoes', 'atual.json'), 'utf8')
  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE })
  assert.equal(r.recusado, true)
  assert.equal(r.motivo, 'concessao')
  assert.equal(r.conferencia.concessao.ok, false)
  assert.equal(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'), atualAntes)
  assert.deepEqual(plugin.chamadas, [])
  assert.equal(existsSync(join(base, 'versoes', '.volta')), false)
})

test('V19 · nada posterior se perde: o banco de depois da ativação fica guardado e a N+1 continua em versoes como volta', async (t) => {
  const { base, casa, raizN, pastaBanco } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N)
  const ativacao = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE })
  assert.equal(ativacao.estado, 'aplicado')
  usarBanco(join(pastaBanco, 'omni.db'), (db) => db.prepare('INSERT INTO t VALUES (?)').run('posterior'))
  const depois = hashDoArquivo(join(pastaBanco, 'omni.db'))

  const volta = await voltarVersao({ base, casa, env: ENV, plugin, autoridade: AUTORIDADE })
  assert.equal(volta.estado, 'preparado')
  assert.ok(volta.banco.preservado && existsSync(join(volta.banco.preservado, 'omni.db')), JSON.stringify(volta.banco))
  assert.equal(hashDoArquivo(join(volta.banco.preservado, 'omni.db')), depois, 'o banco de depois fica inteiro, byte a byte')
  const linhas = usarBanco(join(volta.banco.preservado, 'omni.db'), (db) => db.prepare('SELECT v FROM t ORDER BY rowid').all().map((l) => l.v))
  assert.deepEqual(linhas, ['antes', 'posterior'])
  const vivas = usarBanco(join(pastaBanco, 'omni.db'), (db) => db.prepare('SELECT v FROM t ORDER BY rowid').all().map((l) => l.v))
  assert.deepEqual(vivas, ['antes'], 'o banco vivo é o do backup')
  assert.ok(readdirSync(join(base, 'versoes')).includes(SHA_N1), 'a N+1 não é apagada pela volta')
  assert.equal(lerAtual(base).anterior, SHA_N1, 'a N+1 vira a anterior: a poda não a apaga')
})
