import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { comBanco, sha256 } from '../runtime/casa/banco.mjs'
import { MIGRACOES_ACTIONS } from '../runtime/casa/esquemas.mjs'
import { importarActions, indexarAnexos } from '../runtime/actions/importar.mjs'
import { campo, lerVeredito } from '../runtime/actions/formato.mjs'

const AGORA = new Date(2026, 10, 5, 9, 0).getTime()

const PONTO_A = `# Ponto A

**Status:** decidido
**Aberto em:** 01/11/2026
**Estágio:** em teste
**Potencial:** ▲▲ — bom
**Veredito:** entra em Omni — cabe lá

## Histórico

- 01/11/2026 — aberto
- 03/11/2026 — testado
  com detalhe
`
const PONTO_ILEGIVEL = '# Sem data de abertura\n\n## Histórico\n\n- 01/11/2026 — x\n'
const PROJETOS = `# Projetos

## Omni
**Pasta:** —
**Fase:** construção
**Plano de origem:** —
**Ideias ligadas:** ponto-a
**Entregas:**
- [x] base — 01/11/2026
- [ ] tela — 10/11/2026
`
const VISITA = '# Visita 2026-11-05-0700\n\n**Motivo:** diaria\n**Situação:** concluída\n**Resumo:** tudo certo\n'
const EXECUCAO = JSON.stringify({ id: '20261105-0900-abcd', slug: 'ponto-a', projeto: 'Omni', titulo: 't', instrucao: 'i', estado: 'feita', destino: { tipo: 'sessao', pasta: 'x' }, criadoEm: 'x', atualizadoEm: 'y', vistoEm: null, eventos: [{ e: 1 }] }, null, 2)

function montarFonte(pasta) {
  const raiz = join(pasta, 'Actions')
  const logs = join(pasta, 'logs')
  mkdirSync(join(raiz, 'pontos', 'ponto-a'), { recursive: true })
  mkdirSync(join(raiz, 'visitas'))
  mkdirSync(join(raiz, 'execucoes'))
  mkdirSync(logs)
  writeFileSync(join(raiz, 'pontos', 'ponto-a.md'), PONTO_A)
  writeFileSync(join(raiz, 'pontos', 'ponto-a', 'nota.txt'), 'material')
  writeFileSync(join(raiz, 'pontos', 'ilegivel.md'), PONTO_ILEGIVEL)
  writeFileSync(join(raiz, 'projetos.md'), PROJETOS)
  writeFileSync(join(raiz, 'visitas', '2026-11-05-0700.md'), VISITA)
  writeFileSync(join(raiz, 'execucoes', '20261105-0900-abcd.json'), EXECUCAO)
  writeFileSync(join(logs, 'visita.log'), 'linha')
  return { raiz, logs }
}

function comTemp(uso) {
  const pasta = mkdtempSync(join(tmpdir(), 'oraculo-imp-'))
  try { return uso(pasta, join(pasta, 'oraculo.db')) } finally { rmSync(pasta, { recursive: true, force: true }) }
}

const contar = (db, t, onde = 'apagado_em IS NULL') => db.prepare(`SELECT count(*) AS n FROM ${t} WHERE ${onde}`).get().n

test('importar actions: contagens batem com a fonte; ilegível fica de fora e anotado', () => {
  comTemp((pasta, arquivo) => {
    const fonte = montarFonte(pasta)
    const r = comBanco(arquivo, MIGRACOES_ACTIONS, (db) => importarActions(db, { ...fonte, agora: AGORA, maquina: 'teste' }))
    assert.equal(r.jaImportado, false)
    assert.deepEqual(r.contagens, {
      documentos: 5, pontos: 1, pontos_ilegiveis: 1, vereditos: 1, vereditos_fora_do_formato: 0,
      historico: 2, projetos_actions: 1, entregas: 2, visitas: 1, execucoes: 1, execucoes_ilegiveis: 0, anexos: 2
    })
    comBanco(arquivo, MIGRACOES_ACTIONS, (db) => {
      assert.equal(contar(db, 'documentos'), 5)
      const v = db.prepare('SELECT tipo, projeto, motivo, decidido_por, canal FROM vereditos').get()
      assert.deepEqual({ ...v }, { tipo: 'entra', projeto: 'Omni', motivo: 'cabe lá', decidido_por: 'weriton', canal: 'importacao' })
      const h = db.prepare("SELECT texto FROM historico WHERE ponto_id = 'ponto-a' ORDER BY ordem").all().map((l) => l.texto)
      assert.deepEqual(h, ['- 01/11/2026 — aberto', '- 03/11/2026 — testado\n  com detalhe'])
      const doc = db.prepare("SELECT conteudo FROM documentos WHERE id = 'actions/pontos/ilegivel.md'").get()
      assert.equal(doc.conteudo, PONTO_ILEGIVEL)
      const anexos = db.prepare('SELECT id, ponto_id FROM anexos ORDER BY id').all().map((l) => `${l.id}|${l.ponto_id}`)
      assert.deepEqual(anexos, ['logs/visita.log|null', 'pontos/ponto-a/nota.txt|ponto-a'])
      assert.equal(contar(db, '_importacoes', '1'), 1)
    })
  })
})

// Lote 7, item 1: os anexos de `pontos/<slug>/**` só entravam pelo `importar`, e a reconciliação (a da
// subida e a da escrita) olhava só `documentos`. O índice agora se põe em dia pela MESMA função do
// importador, e ela também atende por ponto — a visita escreve num ponto, só a pasta dele é lida e
// cifrada.
test('lote 7: indexarAnexos põe o anexo novo e o mudado no banco, deixa o sumido vivo e respeita o slug', () => {
  comTemp((pasta, arquivo) => {
    const fonte = montarFonte(pasta)
    comBanco(arquivo, MIGRACOES_ACTIONS, (db) => importarActions(db, { ...fonte, agora: AGORA, maquina: 'teste' }))

    // a visita das 07h com o servir no ar: um anexo novo no ponto-a, o de ontem com outro conteúdo, e um
    // anexo de um ponto que o banco não conhece
    writeFileSync(join(fonte.raiz, 'pontos', 'ponto-a', 'nota.txt'), 'material novo')
    writeFileSync(join(fonte.raiz, 'pontos', 'ponto-a', 'print.png'), 'tela de hoje')
    mkdirSync(join(fonte.raiz, 'pontos', 'ponto-z'), { recursive: true })
    writeFileSync(join(fonte.raiz, 'pontos', 'ponto-z', 'solto.txt'), 'de ponto que o banco não tem')

    comBanco(arquivo, MIGRACOES_ACTIONS, (db) => {
      const vivos = () => db.prepare('SELECT id, sha256, bytes, ponto_id FROM anexos WHERE apagado_em IS NULL ORDER BY id').all()
      const um = (id) => vivos().find((l) => l.id === id)

      // só o ponto que a escrita tocou; o anexo do ponto-z nem é lido do disco
      assert.deepEqual(indexarAnexos(db, { raiz: fonte.raiz, slugs: ['ponto-a'], maquina: 'teste' }), { novos: 1, mudados: 1, iguais: 0 })
      assert.deepEqual(vivos().map((l) => l.id), ['logs/visita.log', 'pontos/ponto-a/nota.txt', 'pontos/ponto-a/print.png'])
      assert.equal(um('pontos/ponto-a/nota.txt').sha256, sha256(Buffer.from('material novo')))
      assert.equal(um('pontos/ponto-a/print.png').bytes, Buffer.byteLength('tela de hoje'))
      assert.equal(um('pontos/ponto-a/print.png').ponto_id, 'ponto-a', 'o dono é o ponto da pasta')

      // segunda volta, disco parado: 0 ações novas
      assert.deepEqual(indexarAnexos(db, { raiz: fonte.raiz, slugs: ['ponto-a'], maquina: 'teste' }), { novos: 0, mudados: 0, iguais: 2 })

      // arquivo sumido do disco segue a regra de hoje: nada é apagado (projeção, B3)
      rmSync(join(fonte.raiz, 'pontos', 'ponto-a', 'print.png'))
      assert.deepEqual(indexarAnexos(db, { raiz: fonte.raiz, slugs: ['ponto-a'], maquina: 'teste' }), { novos: 0, mudados: 0, iguais: 1 })
      assert.deepEqual(vivos().map((l) => l.id), ['logs/visita.log', 'pontos/ponto-a/nota.txt', 'pontos/ponto-a/print.png'])

      // sem slugs, varre os pontos todos; anexo de ponto que o banco não tem entra sem dono
      assert.deepEqual(indexarAnexos(db, { raiz: fonte.raiz, maquina: 'teste' }), { novos: 1, mudados: 0, iguais: 1 })
      assert.equal(um('pontos/ponto-z/solto.txt').ponto_id, null)
      // sem `logs`, o índice dos logs não é mexido: cada chamada cuida do que lhe deram
      assert.equal(um('logs/visita.log').sha256, sha256(Buffer.from('linha')))
    })
  })
})

test('importar actions: reimportar a mesma fonte não muda nada nem sobe versão', () => {
  comTemp((pasta, arquivo) => {
    const fonte = montarFonte(pasta)
    const opcoes = { ...fonte, agora: AGORA, maquina: 'teste' }
    comBanco(arquivo, MIGRACOES_ACTIONS, (db) => importarActions(db, opcoes))
    const diario = comBanco(arquivo, MIGRACOES_ACTIONS, (db) => contar(db, '_diario', '1'))
    const r = comBanco(arquivo, MIGRACOES_ACTIONS, (db) => importarActions(db, opcoes))
    assert.equal(r.jaImportado, true)
    comBanco(arquivo, MIGRACOES_ACTIONS, (db) => {
      assert.equal(contar(db, '_diario', '1'), diario)
      assert.equal(db.prepare('SELECT max(versao) AS v FROM documentos').get().v, 1)
      assert.equal(contar(db, '_importacoes', '1'), 1)
    })
  })
})

test('importar actions: ponto mudado sobe só a versão dele e acrescenta o histórico', () => {
  comTemp((pasta, arquivo) => {
    const fonte = montarFonte(pasta)
    const opcoes = { ...fonte, agora: AGORA, maquina: 'teste' }
    comBanco(arquivo, MIGRACOES_ACTIONS, (db) => importarActions(db, opcoes))
    appendFileSync(join(fonte.raiz, 'pontos', 'ponto-a.md'), '- 05/11/2026 — mais um\n')
    const r = comBanco(arquivo, MIGRACOES_ACTIONS, (db) => importarActions(db, opcoes))
    assert.equal(r.jaImportado, false)
    comBanco(arquivo, MIGRACOES_ACTIONS, (db) => {
      const versoes = db.prepare('SELECT id, versao FROM documentos WHERE versao > 1').all().map((l) => l.id)
      assert.deepEqual(versoes, ['actions/pontos/ponto-a.md'])
      assert.equal(contar(db, 'historico'), 3)
      assert.equal(db.prepare("SELECT versao FROM pontos WHERE id = 'ponto-a'").get().versao, 1)
      assert.equal(contar(db, '_projecoes', "arquivo = 'actions/pontos/ponto-a.md'"), 2)
    })
  })
})

const ACTIONS = join(homedir(), 'Documents', 'Actions')

test('importar actions: cópia do Actions real entra inteira e os vereditos batem', { skip: !existsSync(join(ACTIONS, 'pontos')) && 'sem Actions nesta máquina' }, () => {
  comTemp((pasta, arquivo) => {
    const raiz = join(pasta, 'Actions')
    for (const p of ['pontos', 'visitas', 'execucoes', 'projetos.md']) {
      if (existsSync(join(ACTIONS, p))) cpSync(join(ACTIONS, p), join(raiz, p), { recursive: true })
    }
    const r = comBanco(arquivo, MIGRACOES_ACTIONS, (db) => importarActions(db, { raiz, agora: AGORA, maquina: 'teste' }))
    const md = (d) => existsSync(join(raiz, d)) ? readdirSync(join(raiz, d)).filter((n) => n.endsWith('.md')) : []
    const pontos = md('pontos')
    const visitas = md('visitas')
    const execucoes = readdirSync(join(raiz, 'execucoes')).filter((n) => n.endsWith('.json'))
    assert.equal(r.contagens.documentos, 1 + pontos.length + visitas.length + execucoes.length)
    assert.equal(r.contagens.pontos + r.contagens.pontos_ilegiveis, pontos.length)
    assert.equal(r.contagens.visitas, visitas.length)
    assert.equal(r.contagens.execucoes, execucoes.length)
    comBanco(arquivo, MIGRACOES_ACTIONS, (db) => {
      for (const n of pontos) {
        const texto = readFileSync(join(raiz, 'pontos', n), 'utf8')
        const doArquivo = lerVeredito(campo(texto, 'Veredito'))
        const doBanco = db.prepare('SELECT tipo FROM vereditos WHERE ponto_id = ? AND apagado_em IS NULL').get(n.slice(0, -3))
        assert.equal(doBanco?.tipo ?? null, doArquivo && doArquivo.tipo !== 'outro' ? doArquivo.tipo : null, n)
        const doc = db.prepare('SELECT conteudo FROM documentos WHERE id = ?').get(`actions/pontos/${n}`)
        assert.equal(doc.conteudo, texto, n)
      }
    })
  })
})
