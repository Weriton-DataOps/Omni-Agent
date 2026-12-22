import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { comBanco, sha256 } from '../runtime/casa/banco.mjs'
import { MIGRACOES_ACTIONS } from '../runtime/casa/esquemas.mjs'
import { importarActions, documentosNoDisco } from '../runtime/actions/importar.mjs'
import { reconciliarActions } from '../runtime/actions/projecao.mjs'
import { campo, lerVeredito } from '../runtime/actions/formato.mjs'

const AGORA = new Date(2026, 10, 5, 9, 0).getTime()
const OPC = { agora: AGORA, maquina: 'teste' }

function comTemp(uso) {
  const pasta = mkdtempSync(join(tmpdir(), 'oraculo-proj-'))
  try { return uso(pasta, join(pasta, 'oraculo.db')) } finally { rmSync(pasta, { recursive: true, force: true }) }
}
const banco = (arquivo, uso) => comBanco(arquivo, MIGRACOES_ACTIONS, uso)
const shaDe = (c) => sha256(readFileSync(c))

const PONTO = (extra = '') => `# Ponto

**Aberto em:** 01/11/2026
**Estágio:** semente

## Histórico

- 01/11/2026 — aberto
${extra}`

function fonteSintetica(pasta) {
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  writeFileSync(join(raiz, 'pontos', 'p.md'), PONTO())
  writeFileSync(join(raiz, 'projetos.md'), '# Projetos\n')
  return raiz
}

const ACTIONS = join(homedir(), 'Documents', 'Actions')

test('PROVA F3: banco projetado em pasta vazia dá os arquivos byte a byte iguais ao Actions real', { skip: !existsSync(join(ACTIONS, 'pontos')) && 'sem Actions nesta máquina' }, () => {
  comTemp((pasta, arquivo) => {
    const origem = join(pasta, 'original')
    for (const p of ['pontos', 'visitas', 'execucoes', 'projetos.md']) {
      if (existsSync(join(ACTIONS, p))) cpSync(join(ACTIONS, p), join(origem, p), { recursive: true })
    }
    banco(arquivo, (db) => importarActions(db, { raiz: origem, ...OPC }))
    const destino = join(pasta, 'projetado')
    const r = banco(arquivo, (db) => reconciliarActions(db, { raiz: destino, ...OPC }))
    const originais = documentosNoDisco(origem)
    assert.equal(r.escrita.length, originais.length)
    assert.equal(r.ingerida.length + r.atual.length + r.ilegivel.length, 0)
    let iguais = 0
    for (const e of originais) {
      const projetado = join(destino, e.caminho.slice(origem.length + 1))
      assert.equal(shaDe(projetado), shaDe(e.caminho), e.id)
      iguais += 1
    }
    assert.equal(iguais, originais.length)
    // vereditos do banco = vereditos lidos dos arquivos projetados
    banco(arquivo, (db) => {
      for (const e of documentosNoDisco(destino).filter((x) => x.tipo === 'ponto')) {
        const v = lerVeredito(campo(readFileSync(join(destino, 'pontos', e.nome), 'utf8'), 'Veredito'))
        const b = db.prepare('SELECT tipo FROM vereditos WHERE ponto_id = ? AND apagado_em IS NULL').get(e.nome.slice(0, -3))
        assert.equal(b?.tipo ?? null, v && v.tipo !== 'outro' ? v.tipo : null, e.id)
      }
    })
    // segunda passada: tudo atual, nada escrito
    const r2 = banco(arquivo, (db) => reconciliarActions(db, { raiz: destino, ...OPC }))
    assert.equal(r2.atual.length, originais.length)
    assert.equal(r2.escrita.length + r2.ingerida.length, 0)
  })
})

test('reconciliação: externa ingere, sem-arquivo reescreve, defasada só volta à versão do banco por ação da casa', () => {
  comTemp((pasta, arquivo) => {
    const raiz = fonteSintetica(pasta)
    banco(arquivo, (db) => importarActions(db, { raiz, ...OPC }))
    const p = join(raiz, 'pontos', 'p.md')
    const v1 = readFileSync(p)

    // mão humana acrescenta histórico: externa, o banco absorve
    appendFileSync(p, '- 02/11/2026 — editado à mão\n')
    let r = banco(arquivo, (db) => reconciliarActions(db, { raiz, ...OPC }))
    assert.deepEqual(r.ingerida, ['actions/pontos/p.md'])
    banco(arquivo, (db) => {
      assert.equal(db.prepare("SELECT versao FROM documentos WHERE id = 'actions/pontos/p.md'").get().versao, 2)
      assert.equal(db.prepare("SELECT count(*) AS n FROM historico WHERE ponto_id = 'p' AND apagado_em IS NULL").get().n, 2)
    })
    const v2sha = shaDe(p)

    // cópia velha posta de volta: defasada. Na varredura (ninguém nomeou o documento, e a versão
    // corrente do banco nasceu de uma INGESTÃO) o freio do lote 4 segura: o arquivo vivo fica
    writeFileSync(p, v1)
    r = banco(arquivo, (db) => reconciliarActions(db, { raiz, ...OPC }))
    assert.deepEqual(r.escrita, [])
    assert.deepEqual(r.defasada, ['actions/pontos/p.md'])
    assert.equal(shaDe(p), sha256(v1), 'a cópia velha ficou no disco, byte a byte')

    // a mesma defasada NOMEADA é a escrita pela tela pedindo a projeção: aí o banco vence
    r = banco(arquivo, (db) => reconciliarActions(db, { raiz, ...OPC, somente: ['actions/pontos/p.md'] }))
    assert.deepEqual(r.escrita, ['actions/pontos/p.md'])
    assert.deepEqual(r.defasada, [])
    assert.equal(shaDe(p), v2sha)

    // arquivo apagado: sem-arquivo, o banco reescreve
    rmSync(p)
    r = banco(arquivo, (db) => reconciliarActions(db, { raiz, ...OPC }))
    assert.deepEqual(r.escrita, ['actions/pontos/p.md'])
    assert.equal(shaDe(p), v2sha)
  })
})

test('reconciliação: arquivo novo no disco entra; ilegível não para os outros', () => {
  comTemp((pasta, arquivo) => {
    const raiz = fonteSintetica(pasta)
    banco(arquivo, (db) => importarActions(db, { raiz, ...OPC }))
    writeFileSync(join(raiz, 'pontos', 'novo.md'), PONTO())
    writeFileSync(join(raiz, 'pontos', 'quebrado.md'), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]))
    const r = banco(arquivo, (db) => reconciliarActions(db, { raiz, ...OPC }))
    assert.deepEqual(r.ingerida, ['actions/pontos/novo.md'])
    assert.deepEqual(r.ilegivel.map((x) => x.id), ['actions/pontos/quebrado.md'])
    banco(arquivo, (db) => {
      assert.ok(db.prepare("SELECT 1 AS s FROM pontos WHERE id = 'novo'").get())
    })
  })
})
