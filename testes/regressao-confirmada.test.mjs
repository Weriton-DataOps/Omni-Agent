// EN5.13 · RF.3 regressão confirmada (r35 linhas 506-511 e 3392-3397; AC38; V37, V19, V22; 96.1; 107.3).
// Observada não é atribuída: piora no uso depois de uma mudança é suspeita, nunca causa, e nada volta por
// correlação. Atribuída (protocolo de 96.1: mesmo tipo de tarefa, critério prévio, controle), dentro de
// uma concessão vigente, com a volta já testada e os dependentes tratados, volta sozinha pelo modo de volta
// da porta (EN4.2), com readback por raiz e relatório. Fora disso, contém os novos efeitos daquela mudança
// e põe a decisão na fila, com a recomendação. Volta que diverge no readback não tenta de novo sozinha.
// Nunca amplia a autoridade: a volta autônoma pede só como rotina, e comando do dono não vale para ela.
//
// Tudo em casa temporária, com duas versões falsas (N e N+1) seladas pela impressão digital real e um
// plugin falso: nada toca a casa real, o versoes\ real nem o plugin instalado. Nada é revertido de verdade.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import {
  FONTE_PEDIDO_DO_DONO,
  ORIGEM_ROTINA,
  caminhoRegistroAutoridade,
  executarEfeitoComAutoridade,
  maquinaAtual,
  origemDoDono,
  registrarPedidoDoDono
} from '../runtime/autoridade-efeito.mjs'
import { carregarSqlite } from '../runtime/casa/banco.mjs'
import { calcularFingerprintPayload } from '../runtime/integridade-release.mjs'
import {
  OPERACAO_ATIVAR,
  OPERACAO_VOLTA,
  ativarVersao,
  caminhoDaContencao,
  lerEstadoDaAtivacao,
  recursoDaVersao
} from '../runtime/porta-ativacao.mjs'
import { enfileirarItemDaFila, lerFilaDeDecisoes } from '../runtime/registro-entidades.mjs'
import { concessaoDeTeste, gravarConcessoes } from './autoridade-fixture.mjs'

// Import tolerante: na base o módulo não existe e o teste fica vermelho pela asserção, não pelo import.
const rf3 = await import('../runtime/regressao-confirmada.mjs').catch(() => ({}))

const SHA_N = 'a'.repeat(40)
const SHA_N1 = 'b'.repeat(40)
const VERSAO_N = '0.1.0'
const VERSAO_N1 = '0.2.0'
// Sem OMNI_CASA_BANCO nem APPDATA: o banco mora em <casa>\casa, dentro da pasta temporária.
const ENV = Object.freeze({})
const MISSAO = Object.freeze({ id: 'missao-rf3-teste', geracao: 1 })
const AUTORIDADE_DONO = Object.freeze({ origem: origemDoDono('sessao-pc-do-dono'), missao: MISSAO })

const lerAtual = (base) => JSON.parse(readFileSync(join(base, 'versoes', 'atual.json'), 'utf8'))
const trilha = (estado) => estado.registros.map((r) => `${r.de}>${r.para}:${r.gatilho}`)

function exigirModulo() {
  assert.equal(typeof rf3.tratarRegressaoConfirmada, 'function', 'runtime/regressao-confirmada.mjs exporta tratarRegressaoConfirmada')
  assert.equal(typeof rf3.atribuicaoDaRegressao, 'function', 'runtime/regressao-confirmada.mjs exporta atribuicaoDaRegressao')
  assert.equal(typeof rf3.lerRelatorioDeRegressoes, 'function', 'runtime/regressao-confirmada.mjs exporta lerRelatorioDeRegressoes')
}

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
  const base = await mkdtemp(join(tmpdir(), 'omni-rf3-base-'))
  const casa = await mkdtemp(join(tmpdir(), 'omni-rf3-casa-'))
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

// Plugin falso fixado por versão. mentePara: diz que fixou aquela versão e não fixa.
function pluginFalso(raiz, versao, { mentePara = null } = {}) {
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
      if ([].concat(mentePara).includes(alvo)) return
      Object.assign(estado, { versao: alvo, raiz: raizAlvo })
    }
  }
}

// O dono ativa N+1 por comando dele (origem verificada). `comVolta`: o comando também cobre a volta, que só
// vale para quem tem a origem do dono; a rotina não herda isso (V37: nunca amplia autoridade).
async function donoAtiva(casa, { comVolta = false } = {}) {
  return registrarPedidoDoDono(casa, {
    fonte: { tipo: FONTE_PEDIDO_DO_DONO, origem: origemDoDono('sessao-pc-do-dono') },
    comando: {
      missao: MISSAO,
      classes: ['B2'],
      alvos: [SHA_N, SHA_N1].map((sha) => ({
        recurso: recursoDaVersao(sha), operacoes: comVolta ? [OPERACAO_ATIVAR, OPERACAO_VOLTA] : [OPERACAO_ATIVAR], ambiente: 'casa'
      })),
      janela: { de: '2026-01-01T00:00:00.000Z', ate: '2099-12-31T00:00:00.000Z' },
      canal: 'sessao-pc-do-dono',
      evidencia: { algoritmo: 'sha256', valor: 'e'.repeat(64) }
    }
  })
}

// Concessão vigente (aprovada na implantação, 106.2b) para a rotina voltar a N por esta porta.
const concederVoltaARotina = (casa) => gravarConcessoes(casa, [concessaoDeTeste({
  id: 'concessao-volta-rf3',
  classes: ['B2'],
  alvos: [{ recurso: recursoDaVersao(SHA_N), operacoes: [OPERACAO_VOLTA], ambiente: 'casa' }]
})])

// Aplicador sem migração que declara a foto da trava: a volta não precisa restaurar banco nenhum.
const semMigracao = async () => {}
semMigracao.fotografaNaTrava = true

async function aplicado(t, { plugin: opcoesPlugin = {}, comVolta = false } = {}) {
  const inst = await instalacao(t)
  await donoAtiva(inst.casa, { comVolta })
  const plugin = pluginFalso(inst.raizN, VERSAO_N, opcoesPlugin)
  const ativacao = await ativarVersao({ base: inst.base, casa: inst.casa, env: ENV, sha: SHA_N1, plugin, autoridade: AUTORIDADE_DONO, migrar: semMigracao })
  assert.equal(ativacao.estado, 'aplicado', JSON.stringify(ativacao.passos ?? ativacao))
  return { ...inst, plugin }
}

// Medição pelo protocolo de 96.1: carregada, critério fixado antes, oportunidades suficientes, mesmo tipo
// de tarefa, controle e resultado pior. `extra` sobrescreve campos da medição.
function regressao(id, { medicao = {}, ...extra } = {}) {
  return {
    id,
    mudanca: SHA_N1,
    impacto: 'Relatórios saíram sem a leitura de volta em 3 de 4 tarefas do mesmo tipo (fixture).',
    evidencia: `medicao-${id}`,
    medicao: {
      carregada: true,
      criterioPrevio: true,
      oportunidades: 4,
      resultado: 'piorou',
      mesmoTipoDeTarefa: true,
      controle: true,
      ...medicao
    },
    dependentes: [],
    ...extra
  }
}

const tratar = (ctx, r) => rf3.tratarRegressaoConfirmada({ base: ctx.base, casa: ctx.casa, env: ENV, plugin: ctx.plugin, regressao: r })

// ---------------------------------------------------------------------------------------------------

test('atribuição pelo protocolo de 96.1: sem critério, sem controle, fora da janela ou poucas oportunidades é observada', () => {
  exigirModulo()
  assert.equal(rf3.atribuicaoDaRegressao(regressao('r-ok')).atribuida, true)
  const casos = {
    'sem-criterio-previo': regressao('r1', { medicao: { criterioPrevio: false } }),
    'sem-controle': regressao('r2', { medicao: { controle: false } }),
    'outro-tipo-de-tarefa': regressao('r3', { medicao: { mesmoTipoDeTarefa: false } }),
    'fora-da-janela': regressao('r4', { medicao: { carregada: false } }),
    'oportunidade-insuficiente': regressao('r5', { medicao: { oportunidades: 1 } }),
    'nao-piorou': regressao('r6', { medicao: { resultado: 'igual' } }),
    'sem-mudanca-atribuida': regressao('r7', { mudanca: 'versao-nova' }),
    'sem-evidencia': regressao('r8', { evidencia: '' })
  }
  for (const [motivo, caso] of Object.entries(casos)) {
    const a = rf3.atribuicaoDaRegressao(caso)
    assert.equal(a.atribuida, false, `${motivo}: observada, nunca atribuída`)
    assert.equal(a.motivo, motivo)
  }
})

test('observada ≠ atribuída: piora por correlação, mesmo com concessão vigente, não volta nada nem contém', async (t) => {
  exigirModulo()
  const ctx = await aplicado(t)
  await concederVoltaARotina(ctx.casa)
  const chamadasAntes = ctx.plugin.chamadas.length

  const r = await tratar(ctx, regressao('r-correlacao', { medicao: { controle: false } }))
  assert.equal(r.resultado, 'observada')
  assert.equal(r.registro.voltou, false)
  assert.equal(lerAtual(ctx.base).sha, SHA_N1, 'o ponteiro segue na N+1: nada volta por correlação')
  assert.equal(ctx.plugin.chamadas.length, chamadasAntes, 'o plugin não foi tocado')
  assert.equal((await lerEstadoDaAtivacao(ctx.base)).item.estado, 'aplicado')
  assert.equal(existsSync(caminhoDaContencao(ctx.base)), false, 'observada não contém')
  assert.deepEqual(await lerFilaDeDecisoes(ctx.casa), [], 'observada não pede decisão')
  const relatorio = await rf3.lerRelatorioDeRegressoes(ctx.base)
  assert.equal(relatorio.resumo.observadas, 1)
  assert.equal(relatorio.resumo.revertidasPorCorrelacao, 0, 'uso real: regressões revertidas por correlação = 0')
})

test('atribuída sob concessão vigente volta sozinha pelo modo de volta, com readback por raiz e relatório', async (t) => {
  exigirModulo()
  const ctx = await aplicado(t)
  await concederVoltaARotina(ctx.casa)
  // V19: o que foi registrado depois da ativação (uma pendência na fila) continua depois da volta.
  await enfileirarItemDaFila(ctx.casa, { kind: 'permission-denied', signature: 'pos-ativacao', reason: 'recusa depois da ativacao (fixture)', toolName: 'Bash' })
  const registroAutoridadeAntes = await readFile(caminhoRegistroAutoridade(ctx.casa), 'utf8')

  const r = await tratar(ctx, regressao('r-atribuida', { dependentes: [{ id: 'dep-tratado', tratada: true }] }))
  assert.equal(r.resultado, 'voltou', JSON.stringify(r))
  const estado = await lerEstadoDaAtivacao(ctx.base)
  assert.equal(estado.item.estado, 'preparado')
  assert.equal(trilha(estado).at(-1), 'aplicado>preparado:desfazer')
  assert.equal(lerAtual(ctx.base).sha, SHA_N, 'o ponteiro voltou para N')
  assert.equal(ctx.plugin.estado.versao, VERSAO_N, 'o plugin voltou para N')
  assert.equal(existsSync(caminhoDaContencao(ctx.base)), false)

  const registro = r.registro
  assert.equal(registro.decisao, 'voltou')
  assert.equal(registro.atribuida, true)
  assert.deepEqual(registro.versaoAntes, { sha: SHA_N1, versao: VERSAO_N1 })
  assert.deepEqual(registro.versaoDepois, { sha: SHA_N, versao: VERSAO_N })
  assert.equal(registro.evidenciaAtribuicao, 'medicao-r-atribuida')
  assert.match(registro.impacto, /leitura de volta/)
  assert.match(registro.volta.readback, /^readback:[0-9a-f]{64}$/, 'a volta só conta com o readback por raiz')
  assert.deepEqual(registro.volta.passos.map((p) => p.passo), ['banco', 'plugin', 'ponteiro', 'readback'])

  const relatorio = await rf3.lerRelatorioDeRegressoes(ctx.base)
  assert.deepEqual(relatorio.registros.map((item) => item.id), [registro.id], 'o relatório seguinte traz a volta executada')
  assert.equal(relatorio.resumo.voltaram, 1)
  assert.equal(relatorio.resumo.revertidasPorCorrelacao, 0)
  assert.equal(await readFile(caminhoRegistroAutoridade(ctx.casa), 'utf8'), registroAutoridadeAntes, 'a volta não grava nem amplia autoridade')
  const fila = await lerFilaDeDecisoes(ctx.casa)
  assert.deepEqual(fila.map((item) => item.kind), ['permission-denied'], 'V19: a pendência posterior continua; a volta segura não pede decisão')
  assert.equal(existsSync(join(ctx.base, 'versoes', SHA_N1)), true, 'V19: a N+1 continua guardada')
})

test('sem concessão vigente contém os novos efeitos e põe na fila; o comando do dono não vale para a volta autônoma', async (t) => {
  exigirModulo()
  // O dono tem comando que cobre a volta, mas só para a origem dele: a rotina não o herda.
  const ctx = await aplicado(t, { comVolta: true })
  const chamadasAntes = ctx.plugin.chamadas.length
  const registroAutoridadeAntes = await readFile(caminhoRegistroAutoridade(ctx.casa), 'utf8')

  const r = await tratar(ctx, regressao('r-sem-concessao'))
  assert.equal(r.resultado, 'contida', JSON.stringify(r))
  assert.match(r.registro.motivo, /concessao/)
  assert.equal(r.registro.voltou, false)
  assert.equal(lerAtual(ctx.base).sha, SHA_N1, 'nada foi voltado')
  assert.equal(ctx.plugin.chamadas.length, chamadasAntes)
  assert.equal((await lerEstadoDaAtivacao(ctx.base)).item.estado, 'aplicado', 'o estado diz a verdade: segue aplicado, contido')

  const contencao = JSON.parse(await readFile(caminhoDaContencao(ctx.base), 'utf8'))
  assert.equal(contencao.item, `ativacao-${SHA_N1}`)
  assert.equal(contencao.decide, 'dono')
  assert.match(contencao.motivo, /regressao-atribuida/)
  // Não promove dependentes: nova ativação pela porta fica recusada até o dono decidir.
  const outra = await ativarVersao({ base: ctx.base, casa: ctx.casa, env: ENV, sha: SHA_N1, plugin: ctx.plugin, autoridade: AUTORIDADE_DONO, migrar: semMigracao })
  assert.equal(outra.recusado, true)
  assert.equal(outra.motivo, 'contencao')

  const fila = await lerFilaDeDecisoes(ctx.casa)
  assert.equal(fila.length, 1)
  assert.equal(fila[0].kind, 'attributed-regression')
  assert.equal(fila[0].state, 'pending')
  assert.match(fila[0].reason, /Recomenda/)
  assert.equal(r.registro.filaItemId, fila[0].id)
  assert.equal(await readFile(caminhoRegistroAutoridade(ctx.casa), 'utf8'), registroAutoridadeAntes, 'nunca amplia a própria autoridade')

  // A pendência na fila não paralisa trabalho independente coberto por concessão (V22).
  const recurso = 'omni-agent:ramo-isolado'
  await gravarConcessoes(ctx.casa, [concessaoDeTeste({ id: 'concessao-b1-rf3', alvos: [{ recurso, operacoes: ['arquivo.escrever'], ambiente: 'casa' }] })])
  const independente = await executarEfeitoComAutoridade(ctx.casa, {
    pedido: {
      efeito: { classe: 'B1', operacao: 'arquivo.escrever', fronteiras: [] },
      alvo: { recurso, ambiente: 'casa', maquina: maquinaAtual() },
      origem: { ...ORIGEM_ROTINA },
      geracao: { tipo: 'job', id: 'job-independente-rf3', geracao: 1 }
    },
    efeito: async () => 'preparado-em-ramo'
  })
  assert.equal(independente.efeitoExecutado, true, 'o resto continua andando')
})

test('V22: dependentes não tratados contêm antes de qualquer efeito, mesmo com concessão vigente', async (t) => {
  exigirModulo()
  const ctx = await aplicado(t)
  await concederVoltaARotina(ctx.casa)
  const chamadasAntes = ctx.plugin.chamadas.length

  const r = await tratar(ctx, regressao('r-dependentes', { dependentes: [{ id: 'dep-ok', tratada: true }, { id: 'dep-pendente', tratada: false }] }))
  assert.equal(r.resultado, 'contida')
  assert.match(r.registro.motivo, /dependentes-nao-tratados/)
  assert.match(r.registro.motivo, /dep-pendente/)
  assert.doesNotMatch(r.registro.motivo, /dep-ok/)
  assert.equal(lerAtual(ctx.base).sha, SHA_N1)
  assert.equal(ctx.plugin.chamadas.length, chamadasAntes, 'a volta nem começou')
  assert.equal(existsSync(caminhoDaContencao(ctx.base)), true)
  assert.deepEqual((await lerFilaDeDecisoes(ctx.casa)).map((item) => item.kind), ['attributed-regression'])
})

test('efeito externo não é reversível pela volta local: contém e pede decisão', async (t) => {
  exigirModulo()
  const ctx = await aplicado(t)
  await concederVoltaARotina(ctx.casa)
  const r = await tratar(ctx, regressao('r-externo', { efeitoExterno: true }))
  assert.equal(r.resultado, 'contida')
  assert.match(r.registro.motivo, /efeito-externo/)
  assert.equal(lerAtual(ctx.base).sha, SHA_N1)
})

test('volta executada com readback divergente: não vira voltou, contém, relata na hora e nunca tenta de novo sozinha', async (t) => {
  exigirModulo()
  // O plugin diz que fixou a N na volta e não fixa: o readback por raiz não reproduz o antes.
  const ctx = await aplicado(t, { plugin: { mentePara: VERSAO_N } })
  await concederVoltaARotina(ctx.casa)

  const r = await tratar(ctx, regressao('r-diverge'))
  assert.notEqual(r.resultado, 'voltou')
  assert.equal(r.registro.voltou, false)
  assert.equal(r.registro.decisao, 'degradado', JSON.stringify(r.registro))
  assert.match(r.registro.motivo, /plugin/)
  // EN5.13 (r35:3397): divergência conclusiva (o plugin lido é outro): a volta falhou de fato, degradado é verdade.
  assert.equal(r.registro.ativacaoIncerta, false, 'conclusivo: a volta não reproduziu o antes')
  assert.equal(r.registro.estadoReal, 'divergente')
  assert.doesNotMatch(r.registro.motivo, /^readback-inconclusivo:/)
  const estado = await lerEstadoDaAtivacao(ctx.base)
  assert.notEqual(estado.item.estado, 'aplicado', 'nunca finge que segue aplicado')
  assert.notEqual(estado.item.estado, 'preparado', 'nunca finge que voltou')
  assert.equal(existsSync(caminhoDaContencao(ctx.base)), true)
  const fila = await lerFilaDeDecisoes(ctx.casa)
  assert.deepEqual(fila.map((item) => item.kind), ['attributed-regression'], 'relatório imediato: a decisão está na fila')
  assert.equal((await rf3.lerRelatorioDeRegressoes(ctx.base)).resumo.degradadas, 1)

  // Nenhuma nova tentativa automática: a mesma regressão de novo não toca o plugin, e outra medição da mesma
  // mudança encontra a contenção.
  const chamadas = ctx.plugin.chamadas.length
  const repetida = await tratar(ctx, regressao('r-diverge'))
  assert.equal(repetida.resultado, 'ja-tratada')
  const outra = await tratar(ctx, regressao('r-diverge-2'))
  assert.equal(outra.registro.voltou, false)
  assert.match(outra.registro.motivo, /contencao/)
  assert.equal(ctx.plugin.chamadas.length, chamadas, 'a mesma volta não roda de novo')
  assert.equal((await lerFilaDeDecisoes(ctx.casa)).length, 1, 'a fila consolida a mesma mudança num item só')
})

// Escritor com transação aberta no omni.db (o mesmo da EN4.2 em porta-ativacao.test.mjs): o checkpoint do
// WAL não assenta e o readback por raiz fica sem hash do banco, sem que o banco tenha mudado.
function escritorConcorrente(arquivo) {
  const { DatabaseSync } = carregarSqlite()
  const escritor = new DatabaseSync(arquivo)
  escritor.exec('PRAGMA journal_mode = WAL')
  escritor.exec('PRAGMA wal_autocheckpoint = 0')
  escritor.prepare('INSERT INTO t VALUES (?)').run('commitada')
  escritor.exec('BEGIN IMMEDIATE')
  escritor.prepare('INSERT INTO t VALUES (?)').run('nao-commitada')
  return () => {
    escritor.exec('ROLLBACK')
    escritor.close()
  }
}

test('EN5.13 · readback inconclusivo (banco sem hash: o WAL não assentou) segue degradado, mas registra a incerteza: estado real desconhecido', async (t) => {
  exigirModulo()
  const ctx = await aplicado(t)
  await concederVoltaARotina(ctx.casa)
  const soltar = escritorConcorrente(join(ctx.pastaBanco, 'omni.db'))
  let r
  try {
    r = await tratar(ctx, regressao('r-inconclusivo'))
  } finally {
    soltar()
  }
  // A volta rodou (plugin e ponteiro voltaram para N); o readback só não conseguiu provar o banco.
  assert.equal(lerAtual(ctx.base).sha, SHA_N)
  assert.equal(ctx.plugin.estado.versao, VERSAO_N)
  assert.equal(r.resultado, 'degradado', JSON.stringify(r.registro))
  assert.equal(r.registro.voltou, false, 'readback sem prova nunca vira voltou')
  assert.equal(r.registro.ativacaoIncerta, true, 'inconclusivo: não se sabe o que ficou de pé')
  assert.equal(r.registro.estadoReal, 'desconhecido')
  assert.match(r.registro.motivo, /^readback-inconclusivo:/)
  assert.match(r.registro.motivo, /banco/)

  // O contrato v3 e a EN4.2 ficam de pé: o estado gravado é degradado, com contenção, e só o motivo diz a incerteza.
  const estado = await lerEstadoDaAtivacao(ctx.base)
  assert.equal(estado.item.estado, 'degradado')
  assert.equal(trilha(estado).at(-1), 'aplicado>degradado:volta-falhou')
  assert.match(estado.registros.at(-1).motivo, /^readback-inconclusivo:/)
  const contencao = JSON.parse(await readFile(caminhoDaContencao(ctx.base), 'utf8'))
  assert.match(contencao.motivo, /^readback-inconclusivo:/)

  // O registro em versoes\regressoes.json leva a incerteza; o total segue em degradadas.
  const relatorio = await rf3.lerRelatorioDeRegressoes(ctx.base)
  const gravado = relatorio.registros.find((item) => item.id === 'r-inconclusivo')
  assert.deepEqual([gravado.estadoReal, gravado.ativacaoIncerta], ['desconhecido', true])
  assert.equal(relatorio.resumo.degradadas, 1)
  const fila = await lerFilaDeDecisoes(ctx.casa)
  assert.deepEqual(fila.map((item) => item.kind), ['attributed-regression'])
  assert.match(fila[0].reason, /readback-inconclusivo/)

  // Nenhuma nova tentativa automática: outra medição da mesma mudança encontra a contenção.
  const chamadas = ctx.plugin.chamadas.length
  const outra = await tratar(ctx, regressao('r-inconclusivo-2'))
  assert.equal(outra.registro.voltou, false)
  assert.match(outra.registro.motivo, /contencao/)
  assert.equal(ctx.plugin.chamadas.length, chamadas, 'a mesma volta não roda de novo')
})

test('EN5.13 · banco sem hash não apaga a divergência conclusiva: plugin diferente com o WAL sem assentar segue divergente', async (t) => {
  exigirModulo()
  const ctx = await aplicado(t, { plugin: { mentePara: VERSAO_N } })
  await concederVoltaARotina(ctx.casa)
  const soltar = escritorConcorrente(join(ctx.pastaBanco, 'omni.db'))
  let r
  try {
    r = await tratar(ctx, regressao('r-plugin-e-banco'))
  } finally {
    soltar()
  }
  assert.equal(r.resultado, 'degradado', JSON.stringify(r.registro))
  assert.match(r.registro.motivo, /plugin/)
  assert.doesNotMatch(r.registro.motivo, /^readback-inconclusivo:/, 'o plugin lido é outro: a volta falhou, isso é conhecido')
  assert.deepEqual([r.registro.estadoReal, r.registro.ativacaoIncerta], ['divergente', false])
})

test('regressão atribuída a uma mudança que não é a aplicada não volta a aplicada: contém e pede decisão', async (t) => {
  exigirModulo()
  const ctx = await aplicado(t)
  await concederVoltaARotina(ctx.casa)
  const r = await tratar(ctx, regressao('r-outra-mudanca', { mudanca: 'c'.repeat(40) }))
  assert.equal(r.resultado, 'contida')
  assert.match(r.registro.motivo, /mudanca-nao-aplicada/)
  assert.equal(lerAtual(ctx.base).sha, SHA_N1)
})
