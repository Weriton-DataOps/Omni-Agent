// EN4.5 · Pacote entre máquinas (r35): cifra, união de vetos e revogações, concessão por máquina com
// frescor e a lista exata do que viaja. Duas casas isoladas em pasta temporária, cada uma com o nome de
// máquina injetado (maquina-a, maquina-b): nada aqui toca a casa real nem o cofre DPAPI. A frase-mestra
// e os parâmetros rápidos do scrypt são de teste.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  ORIGEM_ROTINA,
  caminhoRegistroAutoridade,
  decidirAutoridade,
  lerRegistroAutoridade,
  montarConsulta,
  registrarComandoDoDono,
  registroAutoridadeVazio,
  revogarAutoridade
} from '../runtime/autoridade-efeito.mjs'
import { carregarSqlite, comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { CATALOGO, gravarEstado, recomporEstado } from '../runtime/casa/loja-estados.mjs'
import { registrarMaquina } from '../runtime/casa/loja-nucleo.mjs'
import {
  O_QUE_VIAJA, exportarCasa, exportarPacoteCifrado, importarCasa, importarPacoteCifrado, retratoDoBanco
} from '../runtime/casa/pacote-casa.mjs'
import { abrirPacote, selarPacote } from '../runtime/casa/pacote-cofre.mjs'
import { lerRecibos, registrarRecibo, vetarRecibo } from '../runtime/recibos-evolucao.mjs'
import { EVIDENCIA_DE_TESTE, JANELA_LARGA, concessaoDeTeste, gravarConcessoes } from './autoridade-fixture.mjs'

// Os donos dos recibos gravam pela ponte com o env do processo: sem OMNI_CASA_BANCO, o banco de cada
// casa de teste mora em <casa>\casa, o mesmo lugar que o env de cada casa aponta abaixo.
delete process.env.OMNI_CASA_BANCO

const FRASE = 'frase-mestra de teste do pacote'
const RAPIDO = Object.freeze({ N: 2 ** 14, r: 8, p: 1 })
const ALVO = Object.freeze({ recurso: 'omni:casa-de-teste', operacoes: ['arquivo.escrever'], ambiente: 'teste' })
const FRESCOR = '2027-01-10T00:00:00.000Z'

async function comDuasCasas(uso) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-pacote-maquinas-'))
  const casa = (nome, maquina) => {
    const raiz = join(pasta, nome)
    return { casa: raiz, maquina, env: { ...process.env, OMNI_HOME: raiz, OMNI_CASA_BANCO: join(raiz, 'casa') } }
  }
  try {
    return await uso({ pasta, a: casa('casa-a', 'maquina-a'), b: casa('casa-b', 'maquina-b') })
  } finally {
    rmSync(pasta, { recursive: true, force: true })
  }
}
const opcoes = (c, extra = {}) => ({ frase: FRASE, parametros: RAPIDO, env: c.env, maquina: c.maquina, omni: '9.9.9', ...extra })
function semear(c) {
  comBancoDaCasa(c.casa, 'nucleo', (db) => registrarMaquina(db, { maquina: c.maquina, nome: c.maquina, sistema: 'teste' }), c.env)
}
const recibo = (nome) => ({
  kind: 'memory-confirm', summary: `recibo ${nome} de teste`, reason: 'fixture sintética', revert: { strategy: 'memory-unconfirm', ref: `mem-${nome}` }
})
const situacaoDosRecibos = async (casa) => Object.fromEntries((await lerRecibos(casa)).receipts.map((item) => [item.id, item.status]))
const retratoOmni = (c) => comBancoDaCasa(c.casa, 'omni', (db) => retratoDoBanco(db), c.env)
const lerTalvez = (arquivo) => (existsSync(arquivo) ? readFileSync(arquivo, 'utf8') : null)
const motivo = (r) => [r.decisao.resultado, r.decisao.motivo]
const pedidoDaRotina = (maquina) => montarConsulta({
  momento: 'antes-do-efeito',
  efeito: { classe: 'B1', operacao: 'arquivo.escrever', fronteiras: [] },
  alvo: { recurso: ALVO.recurso, ambiente: ALVO.ambiente, maquina },
  origem: ORIGEM_ROTINA,
  geracao: null,
  concessaoCitada: null
})
const concessaoDeA = (extra = {}) => concessaoDeTeste({
  id: 'concessao-de-a', maquina: 'maquina-a', outrasMaquinas: [{ maquina: 'maquina-b', frescorAte: FRESCOR }],
  alvos: [{ ...ALVO, operacoes: [...ALVO.operacoes] }], validade: JANELA_LARGA, ...extra
})

test('veto dado em B sobrevive à importação em A, e o veto que A já tinha continua (vetos só crescem)', () => comDuasCasas(async ({ pasta, a, b }) => {
  semear(a)
  const r = await registrarRecibo(a.casa, recibo('r'))
  const ida = join(pasta, 'ida.omnicasa')
  await exportarPacoteCifrado(a.casa, ida, opcoes(a))
  await importarPacoteCifrado(b.casa, ida, opcoes(b))
  assert.equal((await vetarRecibo(b.casa, r.id)).result, 'vetoed')
  // Depois da ida, A vetou um recibo que B nunca viu.
  const q = await registrarRecibo(a.casa, recibo('q'))
  assert.equal((await vetarRecibo(a.casa, q.id)).result, 'vetoed')

  const volta = join(pasta, 'volta.omnicasa')
  await exportarPacoteCifrado(b.casa, volta, opcoes(b))
  await importarPacoteCifrado(a.casa, volta, opcoes(a, { substituir: true }))
  assert.deepEqual(await situacaoDosRecibos(a.casa), { [r.id]: 'vetoed', [q.id]: 'vetoed' })
  // A carga seguinte (banco + arquivo, pela ponte) não ressuscita nenhum dos dois.
  const n = await registrarRecibo(a.casa, recibo('n'))
  assert.deepEqual(await situacaoDosRecibos(a.casa), { [r.id]: 'vetoed', [q.id]: 'vetoed', [n.id]: 'active' })
}))

test('revogação dada em B se une às de A na importação, e nenhuma some', () => comDuasCasas(async ({ pasta, a, b }) => {
  semear(a)
  await gravarConcessoes(a.casa, [concessaoDeA()])
  const comando = await registrarComandoDoDono(a.casa, {
    missao: { id: 'missao-de-a', geracao: 1 }, classes: ['B1'], alvos: [{ ...ALVO, operacoes: [...ALVO.operacoes] }],
    janela: JANELA_LARGA, canal: 'sessao-pc-do-dono', evidencia: EVIDENCIA_DE_TESTE, maquina: 'maquina-a'
  })
  const ida = join(pasta, 'ida.omnicasa')
  await exportarPacoteCifrado(a.casa, ida, opcoes(a))
  await importarPacoteCifrado(b.casa, ida, opcoes(b))
  const chegou = await lerRegistroAutoridade(b.casa)
  assert.deepEqual(chegou.concessoes.concessoes.map((item) => item.id), ['concessao-de-a'], 'a concessão viajou')
  assert.deepEqual(chegou.comandos, [], 'o comando do dono é preso à máquina e não viaja')

  await revogarAutoridade(b.casa, { alvo: { tipo: 'concessao', id: 'concessao-de-a', geracao: 1 }, canal: 'sessao-pc-do-dono', motivo: 'dono-revogou-em-b' })
  await revogarAutoridade(a.casa, { alvo: { tipo: 'comando', id: comando.id, geracao: 1 }, canal: 'sessao-pc-do-dono', motivo: 'dono-revogou-em-a' })
  const volta = join(pasta, 'volta.omnicasa')
  await exportarPacoteCifrado(b.casa, volta, opcoes(b))
  await importarPacoteCifrado(a.casa, volta, opcoes(a, { substituir: true }))

  const registro = await lerRegistroAutoridade(a.casa)
  assert.deepEqual(registro.revogacoes.map((item) => `${item.alvo.tipo}:${item.alvo.id}:${item.motivo}`).sort(),
    [`comando:${comando.id}:dono-revogou-em-a`, 'concessao:concessao-de-a:dono-revogou-em-b'])
  assert.deepEqual(registro.comandos.map((item) => item.id), [comando.id], 'o comando local de A fica')
  assert.deepEqual(motivo(decidirAutoridade(registro, pedidoDaRotina('maquina-a'), new Date('2026-12-26T00:00:00.000Z'))),
    ['negar', 'concessao-revogada'])
}))

test('pacote sem cifra é recusado e a casa não muda', () => comDuasCasas(async ({ pasta, a, b }) => {
  semear(a)
  const claro = join(pasta, 'claro')
  exportarCasa(a.casa, claro, { env: a.env, maquina: a.maquina })
  await assert.rejects(importarPacoteCifrado(b.casa, claro, opcoes(b)), { code: 'pacote-sem-cifra' })
  // O conteúdo de um pacote da casa escrito em claro num arquivo também é recusado.
  const emClaro = join(pasta, 'em-claro.omnicasa')
  writeFileSync(emClaro, JSON.stringify({ formato: 'omni-casa-pacote', versao: 2, manifesto: {}, arquivos: {}, autoridade: {} }))
  await assert.rejects(importarPacoteCifrado(b.casa, emClaro, opcoes(b)), { code: 'pacote-sem-cifra' })
  // O pacote do cofre é cifrado, mas não é pacote da casa: o formato vai autenticado no cabeçalho.
  const doCofre = join(pasta, 'cofre.pacote')
  writeFileSync(doCofre, selarPacote({ formato: 'omni-casa-pacote', versao: 2 }, FRASE, RAPIDO))
  await assert.rejects(importarPacoteCifrado(b.casa, doCofre, opcoes(b)), { code: 'pacote-invalido' })
  // O pacote em claro da própria casa (retrato local) não atravessa máquina.
  assert.throws(() => importarCasa(b.casa, claro, { env: b.env, maquina: b.maquina }), { code: 'pacote-sem-cifra' })
  assert.ok(!existsSync(join(b.casa, 'casa', 'omni.db')), 'nada entrou na casa B')

  const cifrado = join(pasta, 'cifrado.omnicasa')
  await exportarPacoteCifrado(a.casa, cifrado, opcoes(a))
  assert.ok(statSync(cifrado).isFile(), 'o pacote cifrado é um arquivo só')
  const texto = readFileSync(cifrado, 'utf8')
  for (const claroDentro of ['SQLite format 3', Buffer.from('SQLite format 3').toString('base64').slice(0, 16), 'maquina-a', FRASE]) {
    assert.ok(!texto.includes(claroDentro), `nada em claro: ${claroDentro}`)
  }
  await assert.rejects(importarPacoteCifrado(b.casa, cifrado, opcoes(b, { frase: 'outra frase-mestra qualquer' })), { code: 'frase-ou-pacote' })
  assert.ok(!existsSync(join(b.casa, 'casa', 'omni.db')))
}))

test('concessão de A para de valer em B quando o frescor vence; na própria máquina, não', () => comDuasCasas(async ({ pasta, a, b }) => {
  semear(a)
  await gravarConcessoes(a.casa, [concessaoDeA()])
  const ida = join(pasta, 'ida.omnicasa')
  await exportarPacoteCifrado(a.casa, ida, opcoes(a))
  await importarPacoteCifrado(b.casa, ida, opcoes(b))
  const registroB = await lerRegistroAutoridade(b.casa)
  const em = (maquina, instante) => motivo(decidirAutoridade(registroB, pedidoDaRotina(maquina), new Date(instante)))
  assert.deepEqual(em('maquina-b', '2027-01-09T23:59:59.999Z'), ['permitir', 'concessao-vigente'])
  assert.deepEqual(em('maquina-b', FRESCOR), ['negar', 'frescor-vencido'])
  assert.deepEqual(em('maquina-b', '2027-06-01T00:00:00.000Z'), ['negar', 'frescor-vencido'])
  assert.deepEqual(em('maquina-a', '2027-06-01T00:00:00.000Z'), ['permitir', 'concessao-vigente'])
  assert.deepEqual(em('maquina-c', '2027-01-01T00:00:00.000Z'), ['negar', 'fora-do-escopo'])
}))

test('a mesma concessão nos dois lados fica no estado mais restrito: revogada em A não volta a vigente pelo pacote de B', () => comDuasCasas(async ({ pasta, a, b }) => {
  semear(a)
  await gravarConcessoes(a.casa, [concessaoDeA()])
  const ida = join(pasta, 'ida.omnicasa')
  await exportarPacoteCifrado(a.casa, ida, opcoes(a))
  await importarPacoteCifrado(b.casa, ida, opcoes(b))
  // Em A a concessão passou a revogada no próprio registro (forma de 106.2b); B ainda a tem vigente.
  const registroA = await lerRegistroAutoridade(a.casa)
  registroA.concessoes.concessoes = [concessaoDeA({ estado: 'revogada', revogacao: { em: '2026-12-24T00:00:00.000Z', canal: 'sessao-pc-do-dono', motivo: 'dono-revogou-em-a' } })]
  gravarRegistro(a.casa, `${JSON.stringify(registroA, null, 2)}\n`)
  const volta = join(pasta, 'volta.omnicasa')
  await exportarPacoteCifrado(b.casa, volta, opcoes(b))
  const resultado = await importarPacoteCifrado(a.casa, volta, opcoes(a, { substituir: true })).then(() => 'importou', (erro) => erro.code)
  assert.equal(resultado, 'importou')
  const depois = await lerRegistroAutoridade(a.casa)
  assert.deepEqual(depois.concessoes.concessoes.map((item) => [item.id, item.estado]), [['concessao-de-a', 'revogada']])
  assert.deepEqual(motivo(decidirAutoridade(depois, pedidoDaRotina('maquina-a'), new Date('2026-12-26T00:00:00.000Z'))), ['negar', 'concessao-revogada'])
}))

test('permissão não é promovida pelo pacote: proposta local em B fica proposta com a vigente de A, e o avaliador nega', () => comDuasCasas(async ({ pasta, a, b }) => {
  semear(a)
  await gravarConcessoes(a.casa, [concessaoDeA()])
  await gravarConcessoes(b.casa, [concessaoDeA({ estado: 'proposta' })])
  const ida = join(pasta, 'ida.omnicasa')
  await exportarPacoteCifrado(a.casa, ida, opcoes(a))
  const resultado = await importarPacoteCifrado(b.casa, ida, opcoes(b)).then(() => 'importou', (erro) => erro.code)
  assert.equal(resultado, 'importou')
  const registroB = await lerRegistroAutoridade(b.casa)
  assert.deepEqual(registroB.concessoes.concessoes.map((item) => [item.id, item.estado]), [['concessao-de-a', 'proposta']])
  assert.deepEqual(motivo(decidirAutoridade(registroB, pedidoDaRotina('maquina-b'), new Date('2027-01-01T00:00:00.000Z'))),
    ['negar', 'sem-concessao-registrada'])
}))

test('dentro da restrição vale a ordem: vencida do pacote de A não rebaixa a revogada local de B', () => comDuasCasas(async ({ pasta, a, b }) => {
  semear(a)
  await gravarConcessoes(a.casa, [concessaoDeA({ estado: 'vencida' })])
  await gravarConcessoes(b.casa, [concessaoDeA({ estado: 'revogada', revogacao: { em: '2026-12-24T00:00:00.000Z', canal: 'sessao-pc-do-dono', motivo: 'dono-revogou-em-b' } })])
  const ida = join(pasta, 'ida.omnicasa')
  await exportarPacoteCifrado(a.casa, ida, opcoes(a))
  const resultado = await importarPacoteCifrado(b.casa, ida, opcoes(b)).then(() => 'importou', (erro) => erro.code)
  assert.equal(resultado, 'importou')
  const registroB = await lerRegistroAutoridade(b.casa)
  assert.deepEqual(registroB.concessoes.concessoes.map((item) => [item.id, item.estado, item.revogacao?.motivo ?? null]),
    [['concessao-de-a', 'revogada', 'dono-revogou-em-b']])
  assert.deepEqual(motivo(decidirAutoridade(registroB, pedidoDaRotina('maquina-b'), new Date('2027-01-01T00:00:00.000Z'))),
    ['negar', 'concessao-revogada'])
}))

// Documento canônico mínimo de cada estado do catálogo (espelho: só observations).
function docDeTeste(rel) {
  if (CATALOGO[rel].modo === 'espelho') return { schemaVersion: 1, observations: [{ fingerprint: `f-${rel}`, nota: 'sintética' }] }
  if (rel === 'learning/evolution-receipts.json') {
    return {
      schemaVersion: 1,
      store: { id: 'omni-evolution-receipts', createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z' },
      receipts: [{
        id: 'receipt-de-teste', kind: 'memory-confirm', summary: 'sintético', reason: 'fixture', subjectId: null,
        revert: { strategy: 'memory-unconfirm', ref: 'mem-de-teste' }, status: 'vetoed', at: '2026-12-25T00:00:00.000Z', vetoedAt: '2026-12-25T00:00:00.000Z'
      }]
    }
  }
  return { schemaVersion: 1, store: { id: rel, updatedAt: '2026-12-25T00:00:00.000Z' }, itens: [{ id: `item-${rel}`, valor: 1 }] }
}

test('a lista do que viaja é exata e confere com o catálogo da loja-estados', () => comDuasCasas(async ({ pasta, a, b }) => {
  assert.deepEqual(O_QUE_VIAJA.estados, Object.keys(CATALOGO), 'todo estado do catálogo viaja, na ordem dele')
  assert.deepEqual(O_QUE_VIAJA.bancos, ['nucleo', 'omni', 'actions'])
  assert.deepEqual(O_QUE_VIAJA.autoridade, ['concessoes', 'revogacoes'])
  assert.deepEqual(O_QUE_VIAJA.fica, ['cofre', 'autoridade.comandos', 'autoridade.consumos', 'autoridade.recibos'])

  semear(a)
  const textos = {}
  comBancoDaCasa(a.casa, 'omni', (db) => {
    for (const rel of Object.keys(CATALOGO)) {
      gravarEstado(db, rel, `${JSON.stringify(docDeTeste(rel), null, 2)}\n`, { maquina: a.maquina })
      textos[rel] = recomporEstado(db, rel)
    }
  }, a.env)
  await gravarConcessoes(a.casa, [concessaoDeA()])
  const pacote = join(pasta, 'pacote.omnicasa')
  await exportarPacoteCifrado(a.casa, pacote, opcoes(a))
  assert.ok(statSync(pacote).isFile(), 'o pacote cifrado é um arquivo só')
  const conteudo = abrirPacote(readFileSync(pacote, 'utf8'), FRASE, { formato: 'omni-casa-pacote' })
  assert.deepEqual(conteudo.viaja, JSON.parse(JSON.stringify(O_QUE_VIAJA)))
  assert.deepEqual(Object.keys(conteudo.autoridade), ['concessoes', 'revogacoes'])
  assert.deepEqual(Object.keys(conteudo.arquivos), ['nucleo.db', 'omni.db', 'actions.db'])

  await importarPacoteCifrado(b.casa, pacote, opcoes(b))
  comBancoDaCasa(b.casa, 'omni', (db) => {
    for (const rel of Object.keys(CATALOGO)) assert.equal(recomporEstado(db, rel), textos[rel], `banco: ${rel}`)
  }, b.env)
  for (const rel of Object.keys(CATALOGO)) {
    assert.equal(lerTalvez(join(b.casa, ...rel.split('/'))), textos[rel], `arquivo projetado: ${rel}`)
  }
}))

function registroComRevogacoes(prefixo, quantas) {
  const registro = registroAutoridadeVazio()
  registro.revogacoes = Array.from({ length: quantas }, (_, i) => ({
    id: `revogacao-${prefixo}-${i}`,
    alvo: { tipo: 'concessao', id: `concessao-${prefixo}-${i}`, geracao: 1 },
    em: '2026-12-20T00:00:00.000Z',
    canal: 'sessao-pc-do-dono',
    motivo: 'fixture-sintetica'
  }))
  registro.atualizadoEm = '2026-12-20T00:00:00.000Z'
  return `${JSON.stringify(registro, null, 2)}\n`
}
function gravarRegistro(casa, texto) {
  mkdirSync(join(casa, 'autoridade'), { recursive: true })
  writeFileSync(caminhoRegistroAutoridade(casa), texto)
}

test('importação que perderia dado devolve e não substitui o banco; a leitura segue', () => comDuasCasas(async ({ pasta, a, b }) => {
  semear(a)
  const vetado = await registrarRecibo(a.casa, recibo('vetado-em-a'))
  await vetarRecibo(a.casa, vetado.id)
  gravarRegistro(a.casa, registroComRevogacoes('a', 1001))
  semear(b)
  gravarRegistro(b.casa, registroComRevogacoes('b', 1000))
  const pacote = join(pasta, 'pacote.omnicasa')
  await exportarPacoteCifrado(b.casa, pacote, opcoes(b))

  const arquivoRecibos = join(a.casa, 'learning', 'evolution-receipts.json')
  const antes = { omni: retratoOmni(a), recibos: lerTalvez(arquivoRecibos), registro: lerTalvez(caminhoRegistroAutoridade(a.casa)) }
  await assert.rejects(importarPacoteCifrado(a.casa, pacote, opcoes(a, { substituir: true })), { code: 'pacote-perderia-dado' })
  assert.deepEqual(retratoOmni(a), antes.omni, 'o omni.db de A voltou inteiro')
  assert.equal(lerTalvez(arquivoRecibos), antes.recibos, 'o arquivo dos recibos de A não mudou')
  assert.equal(lerTalvez(caminhoRegistroAutoridade(a.casa)), antes.registro, 'o registro de A não mudou')
  assert.deepEqual(readdirSync(join(a.casa, 'casa')).filter((nome) => nome.startsWith('antes-de-importar') || nome.startsWith('.')), [])
  assert.deepEqual(readdirSync(join(a.casa, 'learning')).filter((nome) => nome.includes('antes-de-importar')), [])
  // A leitura e o trabalho independente seguem: o veto continua lá e a leitura é permitida.
  assert.deepEqual(await situacaoDosRecibos(a.casa), { [vetado.id]: 'vetoed' })
  const leitura = montarConsulta({ ...pedidoDaRotina('maquina-a'), efeito: { classe: 'leitura', operacao: 'arquivo.ler', fronteiras: [] } })
  assert.deepEqual(motivo(decidirAutoridade(await lerRegistroAutoridade(a.casa), leitura)), ['permitir', 'leitura-sem-efeito'])
}))

// EN4.6 · Costura da importação (3f15). O veto do meio é gravado como outro processo gravaria pela ponte
// (no omni.db e no arquivo dos recibos), de forma síncrona, logo depois da primeira leitura dos vetos e
// antes de o banco sair do lugar.
const RECIBOS_REL = 'learning/evolution-receipts.json'
function vetarNoBanco(c, id) {
  const texto = comBancoDaCasa(c.casa, 'omni', (db) => {
    const store = JSON.parse(recomporEstado(db, RECIBOS_REL))
    const item = store.receipts.find((r) => r.id === id)
    item.status = 'vetoed'
    item.vetoedAt = '2026-12-25T12:00:00.000Z'
    const novo = `${JSON.stringify(store, null, 2)}\n`
    gravarEstado(db, RECIBOS_REL, novo)
    return novo
  }, c.env)
  writeFileSync(join(c.casa, ...RECIBOS_REL.split('/')), texto)
}
const sobrasDaImportacao = (c) => readdirSync(join(c.casa, 'casa')).filter((nome) => nome.startsWith('antes-de-importar') || nome.startsWith('.'))

test('EN4.6: veto gravado no banco da casa depois da primeira leitura e antes da troca sobrevive à importação', () => comDuasCasas(async ({ pasta, a }) => {
  semear(a)
  const r = await registrarRecibo(a.casa, recibo('do-meio'))
  const pacote = join(pasta, 'pacote.omnicasa')
  await exportarPacoteCifrado(a.casa, pacote, opcoes(a))
  const passos = []
  await importarPacoteCifrado(a.casa, pacote, opcoes(a, {
    substituir: true,
    aoPasso: (passo) => {
      passos.push(passo)
      if (passo === 'vetos-lidos') vetarNoBanco(a, r.id)
    }
  }))
  assert.deepEqual(passos, ['vetos-lidos', 'banco-guardado'])
  assert.deepEqual(await situacaoDosRecibos(a.casa), { [r.id]: 'vetoed' }, 'o veto gravado no meio chegou ao banco importado')
}))

test('EN4.6: pane depois da troca devolve o banco com o veto do meio, sem sobra, e a retomada importa sem perder veto', () => comDuasCasas(async ({ pasta, a }) => {
  semear(a)
  const r = await registrarRecibo(a.casa, recibo('retomada'))
  const pacote = join(pasta, 'pacote.omnicasa')
  await exportarPacoteCifrado(a.casa, pacote, opcoes(a))
  await assert.rejects(importarPacoteCifrado(a.casa, pacote, opcoes(a, {
    substituir: true,
    aoPasso: (passo) => {
      if (passo === 'vetos-lidos') vetarNoBanco(a, r.id)
      if (passo === 'banco-guardado') throw new Error('pane simulada depois da troca')
    }
  })), /pane simulada/)
  assert.deepEqual(await situacaoDosRecibos(a.casa), { [r.id]: 'vetoed' }, 'o banco anterior voltou com o veto do meio')
  assert.deepEqual(sobrasDaImportacao(a), [], 'devolução inteira: sem backup nem temporário')
  await importarPacoteCifrado(a.casa, pacote, opcoes(a, { substituir: true }))
  assert.deepEqual(await situacaoDosRecibos(a.casa), { [r.id]: 'vetoed' }, 'a retomada une o veto da casa ao pacote')
}))

// EN4.6 · O rename não é trava. Uma conexão aberta no banco antigo depois da troca (o escritor do Linux
// com o descritor velho) faz a importação recusar: no Linux a devolução repõe tudo (casa-ocupada); no
// Windows o arquivo aberto também segura a devolução e o erro diz isso (devolucao-incompleta por
// casa-ocupada), com o banco anterior inteiro no backup. Nos dois, nenhum veto se perde.
test('EN4.6: conexão aberta no banco antigo depois da troca recusa a importação sem perder veto', () => comDuasCasas(async ({ pasta, a }) => {
  semear(a)
  const r = await registrarRecibo(a.casa, recibo('quieto'))
  await vetarRecibo(a.casa, r.id)
  const pacote = join(pasta, 'pacote.omnicasa')
  await exportarPacoteCifrado(a.casa, pacote, opcoes(a))
  const { DatabaseSync } = carregarSqlite()
  let presa = null
  let guardado = null
  let erro = null
  await importarPacoteCifrado(a.casa, pacote, opcoes(a, {
    substituir: true,
    aoPasso: (passo) => {
      if (passo !== 'banco-guardado') return
      const pastaGuardada = readdirSync(join(a.casa, 'casa')).find((nome) => nome.startsWith('antes-de-importar'))
      guardado = join(a.casa, 'casa', pastaGuardada, 'omni.db')
      presa = new DatabaseSync(guardado)
      presa.prepare('SELECT count(*) AS n FROM sqlite_master').get()
    }
  })).catch((e) => { erro = e })
  presa?.close()
  const recusou = erro?.code === 'casa-ocupada' || (erro?.code === 'devolucao-incompleta' && erro.causa === 'casa-ocupada')
  assert.ok(recusou, `a importação recusa sem quiescência: ${String(erro?.stack ?? erro)}`)
  if (erro.code === 'casa-ocupada') {
    assert.deepEqual(await situacaoDosRecibos(a.casa), { [r.id]: 'vetoed' }, 'a casa voltou com o veto')
  } else {
    const db = new DatabaseSync(guardado, { readOnly: true })
    try {
      const store = JSON.parse(recomporEstado(db, RECIBOS_REL))
      assert.equal(store.receipts.find((item) => item.id === r.id)?.status, 'vetoed', 'o veto está no banco anterior guardado')
    } finally {
      db.close()
    }
  }
}))

test('EN4.6: devolução que não repõe tudo diz isso (devolucao-incompleta) e guarda o banco anterior inteiro no backup', () => comDuasCasas(async ({ pasta, a }) => {
  semear(a)
  const r = await registrarRecibo(a.casa, recibo('guardado'))
  await vetarRecibo(a.casa, r.id)
  const pacote = join(pasta, 'pacote.omnicasa')
  await exportarPacoteCifrado(a.casa, pacote, opcoes(a))
  let erro = null
  await importarPacoteCifrado(a.casa, pacote, opcoes(a, {
    substituir: true,
    // Uma pasta no lugar do omni.db: a cópia não entra e o banco antigo não consegue voltar para lá.
    aoPasso: (passo) => { if (passo === 'banco-guardado') mkdirSync(join(a.casa, 'casa', 'omni.db')) }
  })).catch((e) => { erro = e })
  assert.equal(erro?.code, 'devolucao-incompleta', String(erro?.stack ?? erro))
  assert.ok(erro.naoVoltou.some((linha) => linha.startsWith('omni.db:')), JSON.stringify(erro.naoVoltou))
  const guardado = join(erro.backup, 'omni.db')
  assert.ok(existsSync(guardado), 'o banco anterior ficou no backup')
  const { DatabaseSync } = carregarSqlite()
  const db = new DatabaseSync(guardado, { readOnly: true })
  try {
    const store = JSON.parse(recomporEstado(db, RECIBOS_REL))
    assert.equal(store.receipts.find((item) => item.id === r.id)?.status, 'vetoed', 'o veto está no backup')
  } finally {
    db.close()
  }
  assert.ok(existsSync(join(a.casa, 'casa', 'nucleo.db')), 'o que pôde voltar voltou')
}))
