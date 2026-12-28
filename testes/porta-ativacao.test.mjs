// EN4.2 · Volta independente e verificada; ativação incerta e degradado (r35; AC25, RI.1 P1-2, V17 a
// V20, V32, 107.3; notas E §3.1). A porta de ativação troca a versão com o ponteiro por último; a volta
// parte da versão anterior guardada, com o plugin fixado por versão. Mapa: conferência antes (artefato,
// alvo, volta testada, concessão) → volta → readback por raiz → estado do contrato da fundação.
//
// Tudo em casa temporária, com duas versões falsas (N e N+1) seladas pela impressão digital de verdade
// e um plugin falso: nada toca a casa real, o versoes\ real nem o plugin instalado.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'

import { FONTE_PEDIDO_DO_DONO, origemDoDono, registrarPedidoDoDono, revogarAutoridade } from '../runtime/autoridade-efeito.mjs'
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
  lerReadbackPorRaiz,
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
  return registrarPedidoDoDono(casa, {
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

// O que o readback por raiz diz sobre a instalação, sem o campo `anterior` (que a volta muda de propósito)
// e sem o banco: o backup é um snapshot (VACUUM INTO), que repete o conteúdo commitado e não os bytes de
// antes; o banco restaurado se confere ao hash do backup, à parte.
function identidade(readback) {
  return {
    ponteiro: { sha: readback?.ponteiro?.sha, versao: readback?.ponteiro?.versao },
    raiz: readback?.raiz,
    plugin: readback?.plugin
  }
}

const linhasDe = (arquivo) => usarBanco(arquivo, (db) => db.prepare('SELECT v FROM t ORDER BY rowid').all().map((l) => l.v))

// Escritor concorrente no omni.db: WAL sem checkpoint automático, uma linha commitada e uma transação de
// escrita aberta com outra linha. `prenderLeitor`: um leitor com snapshot anterior ao commit, que impede
// o checkpoint de levar a linha commitada para o arquivo principal.
function escritorConcorrente(arquivo, { prenderLeitor = false } = {}) {
  const { DatabaseSync } = carregarSqlite()
  const escritor = new DatabaseSync(arquivo)
  escritor.exec('PRAGMA journal_mode = WAL')
  escritor.exec('PRAGMA wal_autocheckpoint = 0')
  const leitor = prenderLeitor ? new DatabaseSync(arquivo) : null
  if (leitor) {
    leitor.exec('BEGIN')
    leitor.prepare('SELECT count(*) AS n FROM t').get()
  }
  escritor.prepare('INSERT INTO t VALUES (?)').run('commitada')
  escritor.exec('BEGIN IMMEDIATE')
  escritor.prepare('INSERT INTO t VALUES (?)').run('nao-commitada')
  return () => {
    escritor.exec('ROLLBACK')
    escritor.close()
    if (leitor) {
      leitor.exec('COMMIT')
      leitor.close()
    }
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

// EN4.6 (gate da PR #52): sem foto da trava o banco volta pela cópia do preparo; mesmo com o readback igual
// ao antes isso não prova recuperação, e a volta fica degradada com recuperação necessária.
test('instalar N+1 e voltar a N sem foto da trava: readback igual ao antes e banco com o hash do backup, mas degradado com recuperação necessária', async (t) => {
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
  assert.equal(volta.estado, 'degradado', JSON.stringify(volta))
  assert.deepEqual([volta.voltou, volta.recuperacaoNecessaria], [false, true])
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
    'aplicado>degradado:volta-falhou'
  ])
  conferirRegistros(estado)
})

test('pane: ponteiro mudado e plugin não → ativação incerta → volta sem foto da trava → readback igual ao antes → degradado com recuperação necessária', async (t) => {
  const { base, casa, raizN, pastaBanco } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N, { mentePara: VERSAO_N1 })

  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, migrar: migrarCriandoTabela })
  const estado = await lerEstadoDaAtivacao(base)
  assert.deepEqual(trilha(estado), [
    'preparado>em-execucao:ativacao',
    'em-execucao>ativacao-incerta:falha-parcial',
    'ativacao-incerta>degradado:volta-falhou'
  ])
  const incerta = estado.registros[1]
  assert.ok(incerta.efeitos.includes('ponteiro') && incerta.efeitos.includes('banco'), JSON.stringify(incerta))
  assert.equal(r.estado, 'degradado')
  assert.deepEqual([r.volta.voltou, r.volta.recuperacaoNecessaria], [false, true])
  assert.ok(r.volta.preservado && existsSync(join(r.volta.preservado, 'omni.db')), 'o banco de depois fica guardado')
  assert.equal(r.volta.igualAoAntes, true)
  assert.deepEqual(identidade(r.volta.readback), identidade(r.antes))
  assert.equal(lerAtual(base).sha, SHA_N)
  assert.equal(r.volta.banco.backup['omni.db'], hashDoArquivo(join(pastaBanco, 'omni.db')), 'hash do banco restaurado = hash do backup')
  assert.equal(existsSync(caminhoDaContencao(base)), true, 'volta sem foto da trava deixa contenção até o dono decidir')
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

// P1 (revisão da volta) · Este teste fixava a volta que tirava do banco vivo o gravado depois de aplicado
// (ficava só em depois-da-ativacao-*, com o banco vivo no backup). A norma é "preserva ou recusa sem efeito,
// com o motivo": com escrita depois da ativação, a volta recusa gravado-depois-da-ativacao antes de mover
// qualquer coisa. "Nada posterior se perde" continua sendo o que se prova, agora no banco vivo.
test('V19 · nada posterior se perde: com escrita depois da ativação a volta recusa sem efeito, o gravado segue vivo e a N+1 continua em versoes', async (t) => {
  const { base, casa, raizN, pastaBanco } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N)
  const ativacao = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE })
  assert.equal(ativacao.estado, 'aplicado')
  usarBanco(join(pastaBanco, 'omni.db'), (db) => db.prepare('INSERT INTO t VALUES (?)').run('posterior'))
  const depois = hashDoArquivo(join(pastaBanco, 'omni.db'))
  const atualAntes = readFileSync(join(base, 'versoes', 'atual.json'), 'utf8')
  const chamadasDoPlugin = plugin.chamadas.length

  const volta = await voltarVersao({ base, casa, env: ENV, plugin, autoridade: AUTORIDADE })
  assert.deepEqual([volta.recusado, volta.motivo, volta.bancos], [true, 'gravado-depois-da-ativacao', ['omni.db']], JSON.stringify(volta))
  assert.match(volta.detalhe, /nada foi movido/)
  assert.deepEqual(volta.passos, [], 'nenhum passo da volta')
  assert.equal(hashDoArquivo(join(pastaBanco, 'omni.db')), depois, 'o banco vivo ficou byte a byte igual')
  const vivas = usarBanco(join(pastaBanco, 'omni.db'), (db) => db.prepare('SELECT v FROM t ORDER BY rowid').all().map((l) => l.v))
  assert.deepEqual(vivas, ['antes', 'posterior'], 'o gravado depois da ativação segue no banco vivo')
  assert.deepEqual(readdirSync(pastaBanco).filter((nome) => nome.startsWith('depois-da-ativacao-')), [])
  assert.equal(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'), atualAntes, 'o ponteiro não andou')
  assert.equal(plugin.chamadas.length, chamadasDoPlugin, 'o plugin não foi tocado')
  assert.equal((await lerEstadoDaAtivacao(base)).item.estado, 'aplicado', 'recusa sem efeito: o item segue aplicado')
  assert.equal(existsSync(caminhoDaContencao(base)), false, 'recusa sem efeito não contém')
  assert.ok(readdirSync(join(base, 'versoes')).includes(SHA_N1), 'a N+1 continua em versoes')
})

// EN4.6 · Gate da PR #52: sem foto da trava, a volta restaura pela cópia do preparo e o commit feito entre o
// preparo e a volta fica só em depois-da-ativacao-* (V19), sem ser reaplicado. Isso preserva, mas não
// restaura: nunca "voltou" nem "preparado". Degradado (volta-falhou) com contenção, recuperação necessária
// e o caminho da cópia de depois no resultado.
test('EN4.6 · volta sem foto da trava: degradado com recuperação necessária, nunca voltou/preparado, e o commit pós-preparo fica preservado', async (t) => {
  const { base, casa, raizN, pastaBanco } = await instalacao(t)
  await concederAoDono(casa)
  const plugin = pluginFalso(raizN, VERSAO_N)
  // P1 · O commit pós-preparo entra na janela entre o preparo (volta guardada) e o DDL, dentro da ativação.
  // Gravado depois de aplicado, a volta agora recusa antes de mexer (gravado-depois-da-ativacao; ver o V19).
  const migrarComCommitPosPreparo = (pedido) => {
    usarBanco(join(pedido.pastaBanco, 'omni.db'), (db) => db.prepare('INSERT INTO t VALUES (?)').run('pos-preparo'))
    return migrarCriandoTabela(pedido)
  }
  const ativacao = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, migrar: migrarComCommitPosPreparo })
  assert.equal(ativacao.estado, 'aplicado', JSON.stringify(ativacao.passos ?? ativacao))
  assert.equal(existsSync(join(base, 'versoes', '.volta', SHA_N, 'trava.json')), false, 'aplicador sem foto: não há trava.json')

  const volta = await voltarVersao({ base, casa, env: ENV, plugin, autoridade: AUTORIDADE })
  assert.notEqual(volta.estado, 'preparado', `sem foto a volta não é sucesso: ${JSON.stringify({ estado: volta.estado, voltou: volta.voltou })}`)
  assert.equal(volta.estado, 'degradado')
  assert.equal(volta.voltou, false)
  assert.equal(volta.recuperacaoNecessaria, true)
  assert.ok(volta.preservado && existsSync(join(volta.preservado, 'omni.db')), JSON.stringify(volta.banco))
  assert.match(basename(volta.preservado), /^depois-da-ativacao-/)
  assert.equal(volta.banco.preservado, volta.preservado)
  assert.deepEqual(linhasDe(join(volta.preservado, 'omni.db')), ['antes', 'pos-preparo'], 'o commit pós-preparo continua preservado na cópia de depois')
  assert.deepEqual(linhasDe(join(pastaBanco, 'omni.db')), ['antes'], 'o banco vivo é a cópia do preparo: o commit não foi reaplicado')

  const estado = await lerEstadoDaAtivacao(base)
  assert.equal(trilha(estado).at(-1), 'aplicado>degradado:volta-falhou')
  assert.match(estado.registros.at(-1).motivo, /sem-foto-da-trava/)
  conferirRegistros(estado)
  const contencao = JSON.parse(await readFile(caminhoDaContencao(base), 'utf8'))
  assert.deepEqual([contencao.item, contencao.estado, contencao.decide], [estado.item.id, 'degradado', 'dono'])
  const outra = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE })
  assert.deepEqual([outra.recusado, outra.motivo], [true, 'contencao'], 'até o dono decidir, nada mais ativa')
  t.diagnostic(`estado ${volta.estado}; preservado ${basename(volta.preservado)}; contenção: ${contencao.motivo}`)
})

// ---------------------------------------------------------------------------------------------------
// Revisão intermediária do EN4.2: as três lacunas.

test('lacuna 1 · aplicado → volta manual que falha no meio do efeito → degradado com contenção; nunca fica aplicado nem finge que voltou', async (t) => {
  const { base, casa, raizN } = await instalacao(t)
  await concederAoDono(casa)
  // Fixa a N+1 sem problema e quebra ao fixar de volta a N: a volta já restaurou o banco quando o plugin falha.
  const plugin = pluginFalso(raizN, VERSAO_N, { quebraEm: VERSAO_N })
  const ativacao = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, migrar: migrarCriandoTabela })
  assert.equal(ativacao.estado, 'aplicado', JSON.stringify(ativacao.passos ?? ativacao))

  const volta = await voltarVersao({ base, casa, env: ENV, plugin, autoridade: AUTORIDADE })
  assert.equal(volta.estado, 'degradado', `a volta que falhou depois de mexer no banco não pode deixar aplicado: ${JSON.stringify(volta.passos)}`)
  assert.equal(volta.voltou, false)
  assert.equal(volta.igualAoAntes, false)
  const estado = await lerEstadoDaAtivacao(base)
  assert.equal(estado.item.estado, 'degradado')
  assert.deepEqual(trilha(estado), [
    'preparado>em-execucao:ativacao',
    'em-execucao>aplicado:readback',
    'aplicado>degradado:volta-falhou'
  ])
  assert.deepEqual(estado.registros.at(-1).efeitos, ['banco'], 'o registro diz o que a volta já tinha mudado')
  conferirRegistros(estado)
  const contencao = JSON.parse(await readFile(caminhoDaContencao(base), 'utf8'))
  assert.deepEqual([contencao.item, contencao.estado, contencao.decide], [estado.item.id, 'degradado', 'dono'])
  assert.match(contencao.motivo, /plugin/)
  assert.equal(lerAtual(base).sha, SHA_N1, 'o ponteiro não foi movido: a volta não diz que voltou')
  t.diagnostic(`trilha ${trilha(estado).join(' | ')}; contenção: ${contencao.motivo}`)
})

test('lacuna 2 · escritor concorrente enquanto a porta prepara a volta: o backup é snapshot com o que já foi commitado, sem a transação aberta; nunca parcial', async (t) => {
  const { base, casa, raizN, pastaBanco } = await instalacao(t)
  await concederAoDono(casa)
  const vivo = join(pastaBanco, 'omni.db')
  const soltar = escritorConcorrente(vivo, { prenderLeitor: true })
  let r
  try {
    r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin: pluginFalso(raizN, VERSAO_N), autoridade: AUTORIDADE, voltarSozinho: false })
  } finally {
    soltar()
  }
  const guardado = join(base, 'versoes', '.volta', SHA_N, 'banco', 'omni.db')
  assert.equal(r.conferencia?.voltaTestada?.ok, true, JSON.stringify(r))
  assert.deepEqual(linhasDe(guardado), ['antes', 'commitada'], 'o backup tem a linha commitada que ainda estava no WAL e não tem a da transação aberta')
  assert.equal(existsSync(`${guardado}-wal`), false, 'o backup é autocontido')
  const voltaGuardada = JSON.parse(readFileSync(join(base, 'versoes', '.volta', SHA_N, 'volta.json'), 'utf8'))
  assert.equal(voltaGuardada.banco['omni.db'], hashDoArquivo(guardado))
  assert.notEqual(typeof r.antes.banco['omni.db'], 'string', `checkpoint ocupado: o readback de antes não afirma hash (${JSON.stringify(r.antes.banco)})`)
  assert.equal(r.estado, 'aplicado')

  // P1 (revisão da volta) · Antes, com o escritor solto, a volta movia o banco vivo para depois-da-ativacao-*
  // e restaurava o snapshot. Em aplicado o readback não assentou (o escritor ainda segurava o banco): não há
  // hash assentado de aplicado, e a volta não prova que nada foi gravado depois da ativação. Recusa sem
  // efeito, com o motivo; o banco vivo fica como está.
  assert.notEqual(typeof (await lerEstadoDaAtivacao(base)).item.bancoAplicado?.['omni.db'], 'string', 'aplicado sem hash assentado')
  const volta = await voltarVersao({ base, casa, env: ENV, plugin: pluginFalso(join(base, 'versoes', SHA_N1), VERSAO_N1), autoridade: AUTORIDADE })
  assert.deepEqual([volta.recusado, volta.motivo, volta.bancos], [true, 'gravado-depois-da-ativacao', ['omni.db']], JSON.stringify(volta))
  assert.deepEqual(volta.passos, [])
  assert.deepEqual(linhasDe(vivo), ['antes', 'commitada'])
  assert.deepEqual(readdirSync(pastaBanco).filter((nome) => nome.startsWith('depois-da-ativacao-')), [])
  assert.equal(lerAtual(base).sha, SHA_N1, 'o ponteiro não andou')
  t.diagnostic(`backup ${linhasDe(guardado).join(',')}; antes.banco ${JSON.stringify(r.antes.banco)}; volta recusada: ${volta.motivo}`)
})

test('lacuna 2 · readback com checkpoint que não assentou (escritor com transação aberta) não afirma o hash do banco', async (t) => {
  const { base, casa, pastaBanco } = await instalacao(t)
  const soltar = escritorConcorrente(join(pastaBanco, 'omni.db'))
  let lido
  try {
    lido = await lerReadbackPorRaiz({ base, casa, env: ENV })
  } finally {
    soltar()
  }
  const banco = lido.banco['omni.db']
  assert.notEqual(typeof banco, 'string', `busy no checkpoint: sem hash afirmado (${JSON.stringify(banco)})`)
  assert.deepEqual([banco.assentado, banco.busy], [false, 1])
  const solto = await lerReadbackPorRaiz({ base, casa, env: ENV })
  assert.equal(typeof solto.banco['omni.db'], 'string', 'escritor fechado: o checkpoint assenta e o hash volta')
  t.diagnostic(`ocupado ${JSON.stringify(banco)}`)
})

// Revoga o comando do dono na primeira vez que o gatilho é chamado.
function revogarUmaVez(casa, comando) {
  let feita = false
  return async () => {
    if (feita) return
    feita = true
    await revogarAutoridade(casa, {
      alvo: { tipo: 'comando', id: comando.id, geracao: comando.geracao }, canal: 'sessao-pc-do-dono', motivo: 'revogada-no-teste'
    })
  }
}

test('lacuna 3a · concessão revogada entre o preparo e a primeira mutação: nenhuma mutação e o item volta a preparado', async (t) => {
  const { base, casa, raizN, pastaBanco } = await instalacao(t)
  const comando = await concederAoDono(casa)
  const revogar = revogarUmaVez(casa, comando)
  const plugin = pluginFalso(raizN, VERSAO_N)
  // O plugin é lido no readback de antes, depois da conferência do preparo e antes de qualquer mutação.
  const ler = plugin.ler
  plugin.ler = async () => {
    await revogar()
    return ler()
  }
  const bancoAntes = hashDoArquivo(join(pastaBanco, 'omni.db'))
  const atualAntes = readFileSync(join(base, 'versoes', 'atual.json'), 'utf8')
  let migrou = false
  const r = await ativarVersao({
    base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, migrar: (ctx) => { migrou = true; return migrarCriandoTabela(ctx) }
  })
  assert.equal(r.conferencia.concessao.ok, true, 'no preparo a concessão valia')
  assert.equal(migrou, false, 'a migração não rodou')
  assert.deepEqual(plugin.chamadas, [], 'o plugin não foi fixado')
  assert.equal(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'), atualAntes, 'o ponteiro não mudou')
  assert.equal(hashDoArquivo(join(pastaBanco, 'omni.db')), bancoAntes, 'o banco não mudou')
  assert.equal(r.estado, 'preparado')
  assert.match(r.passos[0].erro, /concessao-no-efeito/)
  const estado = await lerEstadoDaAtivacao(base)
  assert.deepEqual(trilha(estado), ['preparado>em-execucao:ativacao', 'em-execucao>preparado:falha-sem-efeito'])
  conferirRegistros(estado)
})

test('lacuna 3a · concessão revogada entre mutações: o passo seguinte não roda e o item fica em ativação incerta, com a volta guardada', async (t) => {
  const { base, casa, raizN } = await instalacao(t)
  const comando = await concederAoDono(casa)
  const revogar = revogarUmaVez(casa, comando)
  const plugin = pluginFalso(raizN, VERSAO_N)
  const atualAntes = readFileSync(join(base, 'versoes', 'atual.json'), 'utf8')
  const r = await ativarVersao({
    base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, voltarSozinho: false,
    migrar: async (ctx) => {
      migrarCriandoTabela(ctx)
      await revogar()
    }
  })
  assert.deepEqual(plugin.chamadas, [], 'concessão revogada depois do banco: o plugin não é fixado')
  assert.equal(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'), atualAntes, 'nem o ponteiro muda')
  assert.equal(r.estado, 'ativacao-incerta', JSON.stringify(r.passos))
  const estado = await lerEstadoDaAtivacao(base)
  assert.deepEqual(estado.registros.at(-1).efeitos, ['banco'])
  assert.match(r.passos.find((p) => p.passo === 'plugin').erro, /concessao-no-efeito/)
  assert.equal(existsSync(join(base, 'versoes', '.volta', SHA_N, 'volta.json')), true, 'a volta testada fica guardada')
  conferirRegistros(estado)
})

// Cópia fiel da raiz de uma versão em outro lugar: mesma versão e mesma impressão digital, outra raiz.
function copiaDaRaiz(base, sha, nome) {
  const copia = join(base, 'copias', nome)
  cpSync(join(base, 'versoes', sha), copia, { recursive: true })
  return copia
}

test('lacuna 3b · plugin que falha deixando a mesma versão em outra raiz é efeito: ativação incerta, nunca preparado', async (t) => {
  const { base, casa, raizN } = await instalacao(t)
  await concederAoDono(casa)
  const outraRaizN = copiaDaRaiz(base, SHA_N, 'n')
  const plugin = pluginFalso(raizN, VERSAO_N)
  plugin.fixar = async ({ versao }) => {
    plugin.chamadas.push(versao)
    plugin.estado.raiz = outraRaizN
    throw new Error('instalação parou no meio')
  }
  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, voltarSozinho: false })
  assert.equal(r.antes.plugin.versao, VERSAO_N)
  assert.equal(r.estado, 'ativacao-incerta', `mesma versão com outra raiz não é "sem efeito": ${JSON.stringify(r.passos)}`)
  const estado = await lerEstadoDaAtivacao(base)
  assert.deepEqual(estado.registros.at(-1).efeitos, ['plugin'])
  conferirRegistros(estado)
})

test('lacuna 3b · readback com o plugin na versão certa e outra raiz não fecha aplicado', async (t) => {
  const { base, casa, raizN, raizN1 } = await instalacao(t)
  await concederAoDono(casa)
  const outraRaizN1 = copiaDaRaiz(base, SHA_N1, 'n1')
  const plugin = pluginFalso(raizN, VERSAO_N)
  plugin.fixar = async ({ versao }) => {
    plugin.chamadas.push(versao)
    Object.assign(plugin.estado, { versao, raiz: outraRaizN1 })
  }
  const r = await ativarVersao({ base, casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE, voltarSozinho: false })
  assert.equal(r.passos.at(-1).passo, 'readback')
  assert.equal(r.estado, 'ativacao-incerta', `o plugin carrega ${outraRaizN1}, não ${raizN1}: ${JSON.stringify(r.passos)}`)
  assert.match(r.passos.at(-1).erro, /plugin/)
})
