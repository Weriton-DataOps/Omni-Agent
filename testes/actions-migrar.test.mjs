// A migração do Actions do oraculo.db para o actions.db da casa (22/12/2026). A origem aqui é um oraculo.db
// de mentira montado como o de verdade: o depósito importado pelo mesmo código, mais o que é só do Oracle
// (registry/, state/, o registro `projetos`, a importação de state). As provas: a seco não grava nada,
// a real copia só o Actions e confere, a segunda rodada não grava, e conflito ou dado próprio no destino
// impedem qualquer escrita. A origem nunca muda (sha256 antes e depois).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import { rodarMigracao } from '../runtime/actions-migrar.mjs'
import { importarActions } from '../runtime/actions/importar.mjs'
import { TABELAS, migrarActions } from '../runtime/actions/migrar.mjs'
import { criarActions } from '../runtime/actions/rotas.mjs'
import { abrirBanco, comBanco } from '../runtime/casa/banco.mjs'
import { MIGRACOES_ACTIONS } from '../runtime/casa/esquemas.mjs'

const CLI = resolve(import.meta.dirname, '..', 'runtime', 'actions-migrar.mjs')
const AGORA = Date.parse('2026-12-20T10:00:00-03:00')
const PONTO = (titulo) => `# ${titulo}\n\n**Status:** aberto\n**Aberto em:** 01/11/2026\n**Estágio:** em teste\n\n## Histórico\n\n- 01/11/2026 — aberto\n- 02/11/2026 — olhado\n`
const PROJETOS = '# Projetos\n\n## Omni\n**Pasta:** —\n**Fase:** construção\n**Plano de origem:** —\n**Ideias ligadas:** —\n**Entregas:**\n- [x] base — 01/11/2026\n- [ ] tela — 02/11/2026\n'
const sha = (arquivo) => createHash('sha256').update(readFileSync(arquivo)).digest('hex')

function texto() {
  let s = ''
  return { write: (p) => { s += p; return true }, json: () => JSON.parse(s) }
}

// Monta um oraculo.db como o do Oracle: o Actions importado de um depósito, as tabelas da ponte e das
// conversas com linha, e o que é só do Oracle ao lado.
function montarOrigem(pasta) {
  const deposito = join(pasta, 'Actions-origem')
  mkdirSync(join(deposito, 'pontos'), { recursive: true })
  mkdirSync(join(deposito, 'visitas'), { recursive: true })
  for (const s of ['ideia', 'outra']) writeFileSync(join(deposito, 'pontos', `${s}.md`), PONTO(`Ponto ${s}`))
  writeFileSync(join(deposito, 'projetos.md'), PROJETOS)
  writeFileSync(join(deposito, 'visitas', '2026-11-02-0700.md'), '# Visita 2026-11-02-0700\n\n- Motivo: agendada\n')
  const arquivo = join(pasta, 'oraculo.db')
  const db = abrirBanco(arquivo, MIGRACOES_ACTIONS)
  try {
    importarActions(db, { raiz: deposito, agora: AGORA, maquina: 'pc-do-teste' })
    db.prepare("INSERT INTO _cotas (dia, tipo, usados) VALUES ('2026-12-20', 'propostas', 1)").run()
    db.prepare("INSERT INTO _resumos_ponte (id, chave, issue, url, pergunta, estado, motivo, pedido_em) VALUES ('20261220-100000-ab12', 'issue-7-2026-12-20', 7, 'https://x/7', 'pode?', 'esperando', '', ?)").run(AGORA)
    db.prepare("INSERT INTO _conversas_canais (issue, tipo, titulo, url, autor, fechada, visto_em) VALUES (11, 'conversa', 'centro', 'https://x/11', 'rick', 0, ?)").run(AGORA)
    db.prepare("INSERT INTO _conversas (id, issue, autor, para, texto, em) VALUES ('c1', 11, 'rick', 'omni', 'oi', ?)").run(AGORA)
    // o que é do Oracle e fica com ele
    db.exec('CREATE TABLE projetos (id TEXT PRIMARY KEY, nome TEXT NOT NULL)')
    db.prepare("INSERT INTO projetos (id, nome) VALUES ('p1', 'Station')").run()
    const modelo = db.prepare("SELECT * FROM documentos WHERE id LIKE 'actions/%' LIMIT 1").get()
    for (const id of ['registry/projects.json', 'state/vigia.json']) {
      const linha = { ...modelo, id }
      const cols = Object.keys(linha)
      db.prepare(`INSERT INTO documentos (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => linha[c]))
    }
    db.prepare("INSERT INTO _importacoes (id, tipo, fonte, fonte_sha256, contagens, origem_maquina, feita_em) VALUES ('imp-state', 'state', 'C:/x/state', 'aa', '{}', 'pc', '2026-12-20T10:00:00Z')").run()
    db.prepare("INSERT INTO _projecoes (arquivo, sha256, papel, em) VALUES ('state/vigia.json', 'bb', 'ingerida', '2026-12-20T10:00:00Z')").run()
  } finally { db.close() }
  return arquivo
}

function preparar(t) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-actions-migrar-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const origem = montarOrigem(pasta)
  const casa = join(pasta, 'casa')
  const env = { ...process.env, OMNI_HOME: casa, OMNI_CASA_BANCO: join(casa, 'banco'), OMNI_ACTIONS: join(pasta, 'Actions') }
  const destino = join(casa, 'banco', 'actions.db')
  // o que a origem tem do Actions, contado direto no SQL (independente do código da migração)
  const esperado = () => {
    const o = new DatabaseSync(origem, { readOnly: true })
    try { return Object.fromEntries(TABELAS.map((tb) => [tb.nome, o.prepare(`SELECT COUNT(*) AS n FROM ${tb.nome}${tb.onde ? ` WHERE ${tb.onde}` : ''}`).get().n])) } finally { o.close() }
  }
  const contarDestino = () => comBanco(destino, MIGRACOES_ACTIONS, (db) => Object.fromEntries(TABELAS.map((tb) => [tb.nome, db.prepare(`SELECT COUNT(*) AS n FROM ${tb.nome}`).get().n])), env)
  return { pasta, origem, casa, env, destino, esperado, contarDestino }
}

test('a origem de teste tem o Actions e o que é só do Oracle', (t) => {
  const c = preparar(t)
  const e = c.esperado()
  for (const tb of ['documentos', 'pontos', 'historico', 'projetos_actions', 'entregas', 'visitas', '_projecoes', '_importacoes', '_cotas', '_resumos_ponte', '_conversas_canais', '_conversas']) {
    assert.ok(e[tb] > 0, `a origem precisa de linha em ${tb} para a prova valer`)
  }
  const o = new DatabaseSync(c.origem, { readOnly: true })
  try {
    assert.equal(o.prepare("SELECT COUNT(*) AS n FROM documentos WHERE id NOT LIKE 'actions/%'").get().n, 2)
    assert.equal(o.prepare("SELECT COUNT(*) AS n FROM _importacoes WHERE tipo <> 'actions'").get().n, 1)
  } finally { o.close() }
})

test('a seco: conta tudo como novo, não cria o actions.db e não toca a origem', (t) => {
  const c = preparar(t)
  const antes = sha(c.origem)
  const r = migrarActions({ origem: c.origem, casa: c.casa, env: c.env, seco: true })
  assert.equal(r.ok, true)
  assert.equal(r.seco, true)
  assert.equal(r.gravou, false)
  assert.equal(r.gravaria, true)
  const e = c.esperado()
  for (const tb of TABELAS) assert.deepEqual(r.tabelas[tb.nome], { origem: e[tb.nome], novos: e[tb.nome], iguais: 0, conflitos: 0, proprias: 0 }, tb.nome)
  assert.equal(existsSync(c.destino), false, 'a seco não cria o banco')
  assert.equal(sha(c.origem), antes)
})

test('real: copia só o Actions, confere por contagem, e a segunda rodada não grava nada', (t) => {
  const c = preparar(t)
  const antes = sha(c.origem)
  const r = migrarActions({ origem: c.origem, casa: c.casa, env: c.env })
  assert.equal(r.ok, true, r.motivo)
  assert.equal(r.gravou, true)
  const e = c.esperado()
  assert.deepEqual(c.contarDestino(), e, 'o destino tem exatamente o que a origem tinha do Actions')
  for (const tb of TABELAS) assert.deepEqual(r.conferencia[tb.nome], { origem: e[tb.nome], iguais: e[tb.nome] }, tb.nome)
  assert.equal(sha(c.origem), antes, 'a origem não muda')
  comBanco(c.destino, MIGRACOES_ACTIONS, (db) => {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM documentos WHERE id NOT LIKE 'actions/%'").get().n, 0, 'registry/ e state/ ficam no Oracle')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM _importacoes WHERE tipo <> 'actions'").get().n, 0)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'projetos'").get().n, 0, 'o registro de projetos do Oracle não vem')
  }, c.env)

  const segunda = migrarActions({ origem: c.origem, casa: c.casa, env: c.env })
  assert.deepEqual({ ok: segunda.ok, gravou: segunda.gravou, motivo: segunda.motivo }, { ok: true, gravou: false, motivo: 'nada a migrar: tudo já está no destino' })
  assert.deepEqual(c.contarDestino(), e, 'a segunda rodada não duplica nada')
  const seco = migrarActions({ origem: c.origem, casa: c.casa, env: c.env, seco: true })
  assert.deepEqual(seco.total, { origem: seco.total.origem, novos: 0, iguais: seco.total.origem, conflitos: 0, proprias: 0 })
  assert.equal(seco.gravaria, false)
})

test('o Actions migrado abre no Omni: o ponto e o resumo saem do actions.db, sem Oracle', (t) => {
  const c = preparar(t)
  assert.equal(migrarActions({ origem: c.origem, casa: c.casa, env: c.env }).gravou, true)
  const actions = criarActions({ casa: c.casa, env: c.env, raiz: c.env.OMNI_ACTIONS, relogio: () => AGORA })
  const ponto = actions.atender('GET', '/v1/actions/pontos/ideia', undefined, 'tela')
  assert.equal(ponto.status, 200, JSON.stringify(ponto.corpo))
  assert.equal(ponto.corpo.titulo, 'Ponto ideia')
  const resumo = actions.atender('GET', '/v1/actions/resumo', undefined, 'tela')
  assert.equal(resumo.corpo.total, 2)
})

test('dado próprio no destino (o servir rodou antes): a migração real recusa e não grava nada', (t) => {
  const c = preparar(t)
  const deposito = c.env.OMNI_ACTIONS
  mkdirSync(join(deposito, 'pontos'), { recursive: true })
  writeFileSync(join(deposito, 'pontos', 'nasceu-no-omni.md'), PONTO('Nasceu no Omni'))
  criarActions({ casa: c.casa, env: c.env, raiz: deposito, relogio: () => AGORA }).reconciliar()
  const antes = c.contarDestino()
  assert.ok(antes.pontos > 0)
  const seco = migrarActions({ origem: c.origem, casa: c.casa, env: c.env, seco: true })
  assert.equal(seco.gravaria, false)
  assert.ok(seco.total.proprias > 0)
  const r = migrarActions({ origem: c.origem, casa: c.casa, env: c.env })
  assert.equal(r.ok, false)
  assert.equal(r.gravou, false)
  assert.match(r.motivo, /já tem \d+ linha\(s\) que não vieram desta origem/)
  assert.deepEqual(c.contarDestino(), antes, 'nada foi gravado')
})

test('conflito (mesma chave, conteúdo diferente): recusa sem sobrescrever; já migrado, a mudança no Omni fica', (t) => {
  const c = preparar(t)
  assert.equal(migrarActions({ origem: c.origem, casa: c.casa, env: c.env }).gravou, true)
  comBanco(c.destino, MIGRACOES_ACTIONS, (db) => db.prepare("UPDATE pontos SET titulo = 'mudou no Omni' WHERE titulo = 'Ponto ideia'").run(), c.env)
  // só a mudança: já migrado, nada a fazer, e a linha mudada fica como está
  const so = migrarActions({ origem: c.origem, casa: c.casa, env: c.env })
  assert.deepEqual({ ok: so.ok, gravou: so.gravou }, { ok: true, gravou: false })
  assert.match(so.motivo, /1 linha\(s\) mudaram no Omni/)
  // com uma linha nova na origem há o que migrar, mas o conflito impede qualquer escrita
  const o = new DatabaseSync(c.origem)
  try { o.prepare("INSERT INTO _cotas (dia, tipo, usados) VALUES ('2026-12-21', 'propostas', 2)").run() } finally { o.close() }
  const antes = c.contarDestino()
  const r = migrarActions({ origem: c.origem, casa: c.casa, env: c.env })
  assert.equal(r.ok, false)
  assert.equal(r.total.novos, 1)
  assert.equal(r.total.conflitos, 1)
  assert.match(r.motivo, /conteúdo diferente no destino: nada foi gravado/)
  assert.deepEqual(c.contarDestino(), antes)
  comBanco(c.destino, MIGRACOES_ACTIONS, (db) => assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pontos WHERE titulo = 'mudou no Omni'").get().n, 1), c.env)
})

test('conferência que não bate desfaz tudo (ROLLBACK)', (t) => {
  const c = preparar(t)
  // um gatilho no destino que estraga o que entra: a conferência acha a diferença e nada fica gravado
  comBanco(c.destino, MIGRACOES_ACTIONS, (db) => db.exec("CREATE TRIGGER estraga AFTER INSERT ON historico BEGIN UPDATE historico SET texto = 'estragado' WHERE id = NEW.id; END"), c.env)
  assert.throws(() => migrarActions({ origem: c.origem, casa: c.casa, env: c.env }), /a conferência não bateu em historico/)
  const depois = c.contarDestino()
  for (const tb of TABELAS) assert.equal(depois[tb.nome], 0, tb.nome)
})

test('a linha de comando: uso errado, origem ausente, seco, e recusa da real com o servir no ar', (t) => {
  const c = preparar(t)
  const rodar = (argv, vivo = () => false) => {
    const s = texto()
    const codigo = rodarMigracao(argv, { env: c.env, saida: s, casa: c.casa, vivo })
    return { codigo, corpo: s.json() }
  }
  for (const argv of [[], ['--de'], ['--de', '--seco'], ['--de', c.origem, '--outra']]) assert.equal(rodar(argv).codigo, 2, argv.join(' '))
  const ausente = join(c.pasta, 'nao-existe.db')
  assert.deepEqual(rodar(['--de', ausente]), { codigo: 1, corpo: { ok: false, erro: `a origem não existe: ${ausente}` } })

  const seco = rodar(['--de', c.origem, '--seco'])
  assert.equal(seco.codigo, 0)
  assert.equal(seco.corpo.gravaria, true)

  const servirJson = join(c.env.OMNI_CASA_BANCO, 'servir.json')
  mkdirSync(c.env.OMNI_CASA_BANCO, { recursive: true })
  writeFileSync(servirJson, JSON.stringify({ pid: 4242, porta: 1, agentes: [] }))
  const noAr = rodar(['--de', c.origem], () => true)
  assert.deepEqual(noAr, { codigo: 1, corpo: { ok: false, erro: 'o servir do Omni está no ar (pid 4242): feche a ilha antes da migração real' } })
  assert.equal(existsSync(c.destino), false, 'recusada antes de abrir o destino')
  assert.equal(rodar(['--de', c.origem, '--seco'], () => true).codigo, 0, 'a seco roda com o servir no ar')
})

test('a linha de comando roda com o Node atual e migra de verdade', (t) => {
  const c = preparar(t)
  const r = spawnSync(process.execPath, [CLI, '--de', c.origem], { env: c.env, encoding: 'utf8', windowsHide: true })
  assert.equal(r.status, 0, r.stderr || r.stdout)
  assert.equal(JSON.parse(r.stdout).gravou, true)
  assert.deepEqual(c.contarDestino(), c.esperado())
})
