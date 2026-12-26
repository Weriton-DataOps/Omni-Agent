// EN5.3 · Registro de projetos com ID portátil (AC30; P5, P14 do 02). O projeto é um ID estável; o
// caminho de cada máquina e os nomes são apelidos. Caminho ou nome desconhecido fica pendente com o
// valor exato, nunca adivinhado; nome que casa com dois projetos fica ambíguo, sem fusão.
// Tudo em casa temporária, com nomes e caminhos fictícios.
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import {
  anotarProjetoPendente,
  caminhoDoRegistroProjetos,
  criarLeitorRegistroProjetos,
  incluirProjeto,
  lerRegistroProjetos,
  registrarApelidoProjeto,
  registrarProjeto,
  registroVazio,
  resolverProjeto,
  validarRegistroProjetos
} from '../runtime/percepcao/projetos.mjs'

const AT = '2026-12-25T12:00:00.000Z'

function registroAlfaBeta() {
  let registro = registroVazio()
  registro = incluirProjeto(registro, {
    nome: 'Projeto Alfa',
    nomes: ['alfa', 'app'],
    caminhos: [
      { maquina: 'pc-um', caminho: 'C:\\Trabalho\\Alfa' },
      { maquina: 'pc-dois', caminho: '/home/dev/alfa' }
    ]
  }, { at: AT }).registro
  registro = incluirProjeto(registro, {
    nome: 'Projeto Beta',
    nomes: ['app'],
    caminhos: [{ maquina: 'pc-um', caminho: 'D:\\Outro\\Alfa' }]
  }, { at: AT }).registro
  return registro
}

async function casaTemporaria(t) {
  const casa = await mkdtemp(join(tmpdir(), 'omni-en53-projetos-'))
  t.after(() => rm(casa, { recursive: true, force: true }))
  return casa
}

test('P5: o mesmo projeto em dois PCs, por caminhos diferentes, resolve para um ID só', () => {
  const registro = registroAlfaBeta()
  const noPcUm = resolverProjeto(registro, { caminho: 'c:/trabalho/alfa/src', maquina: 'pc-um' })
  const noPcDois = resolverProjeto(registro, { caminho: '/home/dev/alfa', maquina: 'pc-dois' })
  assert.equal(noPcUm.estado, 'resolvido')
  assert.equal(noPcUm.projetoId, 'projeto-projeto-alfa')
  assert.equal(noPcUm.via, 'caminho-prefixo')
  assert.equal(noPcDois.estado, 'resolvido')
  assert.equal(noPcDois.projetoId, noPcUm.projetoId)
  assert.equal(noPcDois.via, 'caminho-exato')
  // homônimo de pasta (outra unidade, outro projeto) não é o mesmo projeto
  assert.equal(resolverProjeto(registro, { caminho: 'D:\\Outro\\Alfa', maquina: 'pc-um' }).projetoId, 'projeto-projeto-beta')
  assert.deepEqual(validarRegistroProjetos(registro), { ok: true, erros: [] })
})

test('caminho desconhecido fica pendente com o valor exato: nem pasta irmã, nem pasta mãe, nem outra máquina', () => {
  const registro = registroAlfaBeta()
  for (const consulta of [
    { caminho: 'C:\\Trabalho\\Alfa-copia', maquina: 'pc-um' },
    { caminho: 'C:\\Trabalho', maquina: 'pc-um' },
    { caminho: 'C:\\Trabalho\\Alfa', maquina: 'pc-tres' }
  ]) {
    const r = resolverProjeto(registro, consulta)
    assert.equal(r.estado, 'desconhecido-pendente', JSON.stringify(consulta))
    assert.equal(r.projetoId, null)
  }
  assert.equal(resolverProjeto(registro, {}).estado, 'sem-consulta')
})

test('P14: nome que casa com 1 projeto resolve, com 2 fica ambíguo e pendente, sem projeto fica desconhecido; 0 fusão', () => {
  const registro = registroAlfaBeta()
  const um = resolverProjeto(registro, { nome: 'ALFA' })
  assert.equal(um.estado, 'resolvido')
  assert.equal(um.projetoId, 'projeto-projeto-alfa')
  assert.equal(um.via, 'nome')
  const dois = resolverProjeto(registro, { nome: 'app' })
  assert.equal(dois.estado, 'ambiguo-pendente')
  assert.equal(dois.projetoId, null)
  assert.deepEqual(dois.candidatos, ['projeto-projeto-alfa', 'projeto-projeto-beta'])
  const nenhum = resolverProjeto(registro, { nome: 'Projeto Fantasma' })
  assert.equal(nenhum.estado, 'desconhecido-pendente')
  assert.equal(registro.projetos.length, 2, 'nenhum projeto fundido nem criado pela consulta')
})

test('apelido de caminho que já é de outro projeto é recusado: um caminho não vira dois projetos', () => {
  const registro = registroAlfaBeta()
  assert.throws(
    () => incluirProjeto(registro, { nome: 'Gama', caminhos: [{ maquina: 'pc-um', caminho: 'c:/trabalho/alfa/' }] }, { at: AT }),
    (erro) => erro.code === 'OMNI_PROJETO_APELIDO_EM_USO'
  )
  assert.throws(() => incluirProjeto(registro, { nome: 'Projeto Alfa' }, { at: AT }), (erro) => erro.code === 'OMNI_PROJETO_ID_EM_USO')
})

test('casa: registra, ganha apelido de outra máquina sem mudar o ID e anota pendência sem adivinhar', async (t) => {
  const casa = await casaTemporaria(t)
  const criado = await registrarProjeto(casa, { nome: 'Projeto Alfa', caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Trabalho\\Alfa' }] }, { at: AT })
  assert.equal(criado.id, 'projeto-projeto-alfa')
  const comApelido = await registrarApelidoProjeto(casa, criado.id, { maquina: 'pc-dois', caminho: '/home/dev/alfa' }, { at: AT })
  assert.equal(comApelido.id, criado.id, 'apelido novo não muda o ID')

  const desconhecido = await anotarProjetoPendente(casa, { caminho: 'C:\\Trabalho\\Squad', maquina: 'pc-um' }, { at: AT })
  assert.equal(desconhecido.estado, 'desconhecido-pendente')
  await anotarProjetoPendente(casa, { caminho: 'C:\\Trabalho\\Squad', maquina: 'pc-um' }, { at: '2026-12-25T13:00:00.000Z' })
  const conhecido = await anotarProjetoPendente(casa, { caminho: '/home/dev/alfa/docs', maquina: 'pc-dois' }, { at: AT })
  assert.equal(conhecido.estado, 'resolvido')

  const registro = await lerRegistroProjetos(casa)
  assert.equal(registro.projetos.length, 1)
  assert.equal(registro.pendentes.length, 1, 'só o desconhecido fica pendente')
  assert.equal(registro.pendentes[0].valor, 'C:\\Trabalho\\Squad', 'o valor exato, sem normalizar nem adivinhar')
  assert.equal(registro.pendentes[0].estado, 'desconhecido-pendente')
  assert.equal(registro.pendentes[0].ocorrencias, 2)
  assert.deepEqual(validarRegistroProjetos(registro), { ok: true, erros: [] })
})

test('P5 portátil: o registro copiado para a casa de outro PC resolve o mesmo ID pelo caminho de lá', async (t) => {
  const casaUm = await casaTemporaria(t)
  const casaDois = await casaTemporaria(t)
  const criado = await registrarProjeto(casaUm, {
    nome: 'Projeto Alfa',
    caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Trabalho\\Alfa' }, { maquina: 'pc-dois', caminho: '/srv/alfa' }]
  }, { at: AT })
  await mkdir(dirname(caminhoDoRegistroProjetos(casaDois)), { recursive: true })
  await copyFile(caminhoDoRegistroProjetos(casaUm), caminhoDoRegistroProjetos(casaDois))
  const r = resolverProjeto(await lerRegistroProjetos(casaDois), { caminho: '/srv/alfa/lib', maquina: 'pc-dois' })
  assert.equal(r.projetoId, criado.id)
})

test('leitor do registro com cache por processo: 1 leitura do arquivo, depois só stat até ele mudar', async (t) => {
  const casa = await casaTemporaria(t)
  await registrarProjeto(casa, { nome: 'Projeto Alfa', caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Trabalho\\Alfa' }] }, { at: AT })
  const contagem = { leituras: 0, stats: 0 }
  const ler = criarLeitorRegistroProjetos(casa, {
    lerArquivo: async (...args) => { contagem.leituras += 1; return readFile(...args) },
    statArquivo: async (...args) => { contagem.stats += 1; return stat(...args) }
  })
  const primeiro = await ler()
  const segundo = await ler()
  assert.equal(primeiro.projetos.length, 1)
  assert.equal(segundo, primeiro, 'a segunda chamada devolve o mesmo objeto em cache')
  assert.deepEqual(contagem, { leituras: 1, stats: 2 })
  const bruto = JSON.parse(await readFile(caminhoDoRegistroProjetos(casa), 'utf8'))
  bruto.projetos[0].nomes = ['alfa-renomeado-para-mudar-o-tamanho']
  await writeFile(caminhoDoRegistroProjetos(casa), `${JSON.stringify(bruto, null, 2)}\n`)
  const terceiro = await ler()
  assert.deepEqual(terceiro.projetos[0].nomes, ['alfa-renomeado-para-mudar-o-tamanho'])
  assert.equal(contagem.leituras, 2, 'arquivo mudado é relido')
  // casa sem registro: vazio, sem erro e sem criar arquivo
  const vazia = await casaTemporaria(t)
  assert.deepEqual((await criarLeitorRegistroProjetos(vazia)()).projetos, [])
})
