// EN5.7 (AC34; RT1 a RT9, CF.4; plano r35 l.476-480, RT.2 l.680-685, decisões de desenho D1 e D2 de
// 24/12): o roteamento passa pela fila canônica (o actions.db) e decide pela tabela de RT.2. Exatamente um
// destino compatível recebe, com o ID da sessão e da máquina, e a ociosa recebe com aviso; mais de um, ou
// nenhum, pergunta (qual sessão, abrir sessão nova ou rodar em segundo plano), nunca a mais recente; a
// referência explícita vai à sessão pedida, sem substituta; conversa que pede outro projeto não cai no
// Omni. F11: a fila de decisões (recusas de permissão) ganha leitor de produção, só leitura.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { criarActions } from '../runtime/actions/rotas.mjs'
import { ETIQUETA_CONVERSA, marcaDeConversa, plano } from '../runtime/actions/ponte/rick.mjs'
import { criarCarteiro } from '../runtime/casa/carteiro.mjs'
import { enfileirarItemDaFila, lerFilaDeDecisoes } from '../runtime/registro-entidades.mjs'

const AGORA = Date.parse('2026-12-26T10:00:00-03:00')
const MAQUINA = 'maquina-teste'

// A casa do Actions numa pasta temporária: actions.db de verdade, projetos.md com três projetos e pasta.
function casaDoActions(t) {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-en57-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  const pastas = { Saturno: join(pasta, 'Saturno'), Lens: join(pasta, 'Lens'), Omni: join(pasta, 'Omni') }
  const bloco = (nome) => `## ${nome}\n**Pasta:** ${pastas[nome]}\n**Fase:** construção\n**Plano de origem:** —\n**Ideias ligadas:** —\n**Entregas:**\n- [ ] tela — 30/12/2026\n`
  writeFileSync(join(raiz, 'projetos.md'), `# Projetos\n\n${Object.keys(pastas).map(bloco).join('\n')}`)
  const despachos = []
  const actions = criarActions({
    casa: pasta, env: { ...process.env, OMNI_CASA_BANCO: join(pasta, 'banco') }, raiz,
    relogio: () => AGORA, maquina: 'teste', aoDespachar: (id) => despachos.push(id)
  })
  actions.reconciliar()
  const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.corpo)); return r.corpo?.dados }
  return {
    actions, pastas, raiz, despachos,
    criar: (instrucao, projeto = 'Saturno') => ok(actions.atender('POST', '/v1/actions/execucoes', { instrucao, projeto }, 'tela')),
    ler: (id) => actions.atender('GET', `/v1/actions/execucoes/${id}`, undefined, 'tela').corpo,
    responder: (id, texto) => ok(actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto }, 'tela')),
    visita: (id, rota, corpo) => ok(actions.atender('POST', `/v1/actions/execucoes/${id}/${rota}`, corpo, 'visita'))
  }
}

const sessao = (nome, cwd, status = 'idle', startedAt = 1) => ({ sessionId: `sid-${nome}`, nome, cwd, status, pid: startedAt + 100, kind: 'interactive', startedAt })

function carteiroSobre(casa, sessoes) {
  const entregas = []
  const pedidos = new Map()
  const recibos = []
  const carteiro = criarCarteiro({
    chamar: async (_agente, metodo, rota, corpo, opcoes = {}) => casa.actions.atender(metodo, rota, corpo, opcoes.papel),
    agentes: () => ['oraculo'],
    sessoes: () => sessoes,
    entregar: async (nome, arquivo) => { entregas.push({ nome, arquivo }); return { ok: true } },
    gravarPedido: (id, texto, n) => { const arquivo = `P:\\${id}-${n}.md`; pedidos.set(arquivo, texto); return arquivo },
    marcar: (recibo) => { recibos.push(recibo) },
    maos: 'M.mjs',
    pastaActions: casa.raiz,
    maquina: MAQUINA
  })
  return { carteiro, entregas, pedidos, recibos, quem: () => entregas.map((e) => e.nome) }
}

const ultimaNota = (ex) => String(ex.eventos.at(-1)?.nota ?? '')

test('EN5.7 RT2: várias sessões abertas do mesmo projeto e nenhuma referência: pergunta qual, não escolhe a mais recente nem a ociosa', async (t) => {
  const casa = casaDoActions(t)
  const id = casa.criar('migra o card do Saturno')
  const vivas = [
    sessao('saturno-velha', casa.pastas.Saturno, 'idle', 1),
    sessao('saturno-nova', casa.pastas.Saturno, 'busy', 9),
    sessao('omni-1', casa.pastas.Omni, 'idle', 5)
  ]
  const c = carteiroSobre(casa, vivas)
  await c.carteiro.tocar('oraculo')
  assert.deepEqual(c.quem(), [], 'sem destino inequívoco nada é entregue: nem a ociosa, nem a mais nova, nem o Omni')
  const ex = casa.ler(id)
  assert.equal(ex.estado, 'sem sessão', 'não assumiu: a demanda espera a resposta')
  const nota = ultimaNota(ex)
  for (const trecho of ['saturno-velha', 'saturno-nova', 'sessão nova', 'segundo plano']) assert.ok(nota.includes(trecho), `a pergunta cita ${trecho}: ${nota}`)
  assert.doesNotMatch(nota, /omni-1/, 'sessão de outro projeto não é opção')
})

test('EN5.7 RT1 e D2: dois projetos em paralelo, cada pedido na sessão do seu projeto, com ID de sessão e máquina; a ociosa recebe com aviso', async (t) => {
  const casa = casaDoActions(t)
  const daSaturno = casa.criar('migra o card do Saturno', 'Saturno')
  const daLens = casa.criar('ajusta o filtro do Lens', 'Lens')
  const vivas = [
    sessao('saturno-1', casa.pastas.Saturno, 'idle', 1),
    sessao('lens-1', casa.pastas.Lens, 'busy', 2),
    sessao('omni-1', casa.pastas.Omni, 'idle', 5)
  ]
  const c = carteiroSobre(casa, vivas)
  await c.carteiro.tocar('oraculo')
  assert.deepEqual([...c.quem()].sort(), ['lens-1', 'saturno-1'], '0 cruzado e o Omni não recebe nada')
  const textoDe = (nome) => c.pedidos.get(c.entregas.find((e) => e.nome === nome).arquivo)
  assert.match(textoDe('saturno-1'), /migra o card do Saturno/)
  assert.match(textoDe('lens-1'), /ajusta o filtro do Lens/)

  const s = casa.ler(daSaturno)
  assert.equal(s.estado, 'enviada')
  assert.equal(s.destino.sessionId, 'sid-saturno-1', 'ID estável da sessão')
  assert.equal(s.destino.maquina, MAQUINA, 'ID da máquina')
  assert.equal(typeof s.destino.aviso, 'string', 'a ociosa recebeu sem ninguém pedir: aviso registrado')
  assert.match(ultimaNota(s), /aviso/, 'o aviso aparece no evento que a tela e a issue mostram')

  const l = casa.ler(daLens)
  assert.equal(l.destino.sessionId, 'sid-lens-1')
  assert.equal(l.destino.maquina, MAQUINA)
  assert.equal(l.destino.aviso, undefined, 'sessão ocupada do projeto recebe a demanda dela sem aviso de ociosa')
})

test('EN5.7 RT6: nenhuma sessão do projeto: pergunta se abre sessão nova ou roda em segundo plano; nada roda noutra pasta', async (t) => {
  const casa = casaDoActions(t)
  const id = casa.criar('migra o card do Saturno')
  const c = carteiroSobre(casa, [sessao('omni-1', casa.pastas.Omni), sessao('lens-1', casa.pastas.Lens)])
  await c.carteiro.tocar('oraculo')
  assert.deepEqual(c.quem(), [])
  const ex = casa.ler(id)
  assert.equal(ex.estado, 'sem sessão')
  const nota = ultimaNota(ex)
  assert.ok(nota.includes('sessão nova') && nota.includes('segundo plano'), `a pergunta de RT6: ${nota}`)
  assert.ok(nota.includes(casa.pastas.Saturno), 'diz onde a sessão nova abriria')
})

test('EN5.7 RT9: referência explícita vai à sessão pedida; fechada ou de outro projeto, espera com o motivo e sem substituta', async (t) => {
  const vivas = (casa) => [
    sessao('saturno-1', casa.pastas.Saturno, 'idle', 1),
    sessao('saturno-2', casa.pastas.Saturno, 'busy', 9),
    sessao('omni-1', casa.pastas.Omni, 'idle', 5)
  ]
  await t.test('viva e do projeto: vai a ela, mesmo ocupada e com outra ociosa ao lado', async (t2) => {
    const casa = casaDoActions(t2)
    const id = casa.criar('migra o card\nsessão: saturno-2')
    const c = carteiroSobre(casa, vivas(casa))
    await c.carteiro.tocar('oraculo')
    assert.deepEqual(c.quem(), ['saturno-2'])
    const ex = casa.ler(id)
    assert.equal(ex.destino.sessionId, 'sid-saturno-2')
    assert.match(ex.destino.motivo, /pedida/)
  })
  for (const [rotulo, nome] of [['fechada', 'saturno-9'], ['de outro projeto', 'omni-1']]) {
    await t.test(`${rotulo}: espera com o motivo, ninguém substitui`, async (t2) => {
      const casa = casaDoActions(t2)
      const id = casa.criar(`migra o card\nsessão: ${nome}`)
      const c = carteiroSobre(casa, vivas(casa))
      await c.carteiro.tocar('oraculo')
      assert.deepEqual(c.quem(), [], 'sem substituta silenciosa')
      const ex = casa.ler(id)
      assert.equal(ex.estado, 'sem sessão')
      assert.ok(ultimaNota(ex).includes(nome), `o motivo cita a sessão pedida: ${ultimaNota(ex)}`)
    })
  }
})

test('EN5.7 RT3: a sessão que já recebeu o trabalho fechou: a resposta espera com o motivo, sem substituta; a resposta dele com `sessão:` escolhe', async (t) => {
  const casa = casaDoActions(t)
  const id = casa.criar('migra o card do Saturno')
  casa.visita(id, 'assumir', { sessao: 'saturno-velha' })
  casa.visita(id, 'estado', {
    estado: 'enviada', nota: 'entregue a saturno-velha (sessão aberta na pasta do projeto)',
    destino: { nome: 'saturno-velha', sessionId: 'sid-saturno-velha', cwd: casa.pastas.Saturno, motivo: 'sessão aberta na pasta do projeto' }
  })
  casa.visita(id, 'estado', { estado: 'bloqueada', nota: 'qual banco?' })
  casa.responder(id, 'usa a homolog')
  const vivas = [sessao('saturno-1', casa.pastas.Saturno, 'idle', 1), sessao('omni-1', casa.pastas.Omni, 'idle', 5)]
  const c = carteiroSobre(casa, vivas)
  await c.carteiro.tocar('oraculo')
  assert.deepEqual(c.quem(), [], 'a resposta não vai para outra sessão sem ele dizer')
  const ex = casa.ler(id)
  assert.equal(ex.estado, 'sem sessão')
  assert.ok(ultimaNota(ex).includes('saturno-velha'), `motivo visível: ${ultimaNota(ex)}`)

  // a resposta dele pela tela, com a referência explícita, é o que escolhe outra sessão
  casa.responder(id, 'sessão: saturno-1\nusa a homolog')
  await c.carteiro.tocar('oraculo')
  assert.deepEqual(c.quem(), ['saturno-1'])
  assert.match(c.pedidos.get(c.entregas[0].arquivo), /^Resposta do Weriton/)
  assert.equal(casa.ler(id).destino.sessionId, 'sid-saturno-1')
})

// ── RT8 (CF.4, CF10; caso Squad, conversa do PR #11): a ponte ───────────────────────────────────────────
const URL_PR = 'https://github.com/exemplo/Actions/pull/11'
const PR = (comentarios) => ({ numero: 11, url: URL_PR, titulo: 'conversa dos agentes', corpo: 'canal fixo', etiquetas: [ETIQUETA_CONVERSA], comentarios })
const DA_TRAMA = (id, texto) => ({ id, corpo: `Trama · para: Omni\n${texto}`, em: AGORA - 60_000 })
const PROJETOS = ['Omni', 'Saturno', 'Lens']

test('EN5.7 RT8: conversa que pede trabalho noutro projeto vira rascunho na fila canônica com o projeto dela, nunca no Omni; RT5 sem duplicata', async (t) => {
  const [noSaturno] = plano({ issues: [PR([DA_TRAMA(601, 'projeto: Saturno\nmigra o card do Saturno')])], projetos: PROJETOS, agora: AGORA })
  assert.equal(noSaturno?.tipo, 'criar-execucao')
  assert.equal(noSaturno.projeto, 'Saturno', 'o ID do projeto que a conversa declarou, não o Omni')
  assert.equal(noSaturno.estado, 'bloqueada', 'rascunho: a conversa não autoriza trabalho noutro projeto; espera destino na fila')
  assert.deepEqual(marcaDeConversa(noSaturno.instrucao), { numero: 11, comentario: '601', url: URL_PR, autor: 'Trama' }, 'mesmo ID: o comentário')

  const [squad] = plano({ issues: [PR([DA_TRAMA(602, 'projeto: Squad de Dados\nroda a carga do squad')])], projetos: PROJETOS, agora: AGORA })
  assert.equal(squad.projeto, '', 'não cadastrado: nada de destino adivinhado')
  assert.equal(squad.projetoDeclarado, 'Squad de Dados', 'espera com o nome exato (RT7, CF10)')
  assert.equal(squad.estado, 'bloqueada')

  // conversa endereçada ao Omni sem pedir outro projeto segue sendo conversa com o Omni (regressão)
  const [comOmni] = plano({ issues: [PR([DA_TRAMA(603, 'qual o número de ontem?')])], projetos: PROJETOS, agora: AGORA })
  assert.equal(comOmni.projeto, 'Omni')
  assert.equal(comOmni.estado, undefined)

  // RT5: a ponte relida (reinício) com a execução já criada não cria outra
  const ja = [{ id: '20261226-100000-aaaa', estado: 'bloqueada', criadoEm: new Date(AGORA).toISOString(), instrucao: noSaturno.instrucao }]
  const segunda = plano({ issues: [PR([DA_TRAMA(601, 'projeto: Saturno\nmigra o card do Saturno')])], execucoes: ja, projetos: PROJETOS, agora: AGORA })
  assert.deepEqual(segunda.filter((a) => a.tipo === 'criar-execucao'), [], '0 duplicata pelo ID do comentário')

  // na fila canônica: nasce sem despacho; só a tela a põe na fila, e aí vai à sessão do projeto dela
  const casa = casaDoActions(t)
  const r = casa.actions.atender('POST', '/v1/actions/execucoes',
    { instrucao: noSaturno.instrucao, titulo: noSaturno.titulo, projeto: noSaturno.projeto, estado: noSaturno.estado }, 'ponte')
  assert.equal(r.status, 200, JSON.stringify(r.corpo))
  const id = r.corpo.dados
  assert.deepEqual(casa.despachos, [], 'rascunho não toca a campainha')
  assert.equal(casa.ler(id).projeto, 'Saturno')
  const vivas = [sessao('saturno-1', casa.pastas.Saturno, 'idle', 1), sessao('omni-1', casa.pastas.Omni, 'idle', 5)]
  const c = carteiroSobre(casa, vivas)
  await c.carteiro.tocar('oraculo')
  assert.deepEqual(c.quem(), [], 'rascunho não sai sozinho')
  assert.equal(casa.actions.atender('POST', `/v1/actions/execucoes/${id}/reenviar`, {}, 'tela').status, 200)
  await c.carteiro.tocar('oraculo')
  assert.deepEqual(c.quem(), ['saturno-1'], 'com o ok dele pela tela, vai à sessão do projeto, nunca ao Omni')
})

// ── F11: leitor de produção da fila de decisões (recusas de permissão) ───────────────────────────────────
const CLI = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url))

test('F11: a fila de decisões tem leitor de produção pela CLI, só leitura: as recusas aparecem e continuam no registro', async (t) => {
  const raiz = mkdtempSync(join(tmpdir(), 'omni-en57-f11-'))
  t.after(() => rmSync(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const env = { ...process.env }
  for (const k of ['OMNI_CASA_BANCO', 'OMNI_CASA_SEM_SQLITE', 'OMNI_API', 'OMNI_API_TOKEN', 'OMNI_ACTIONS', 'OVERCORE_URL', 'OVERCORE_LOCAL_TOKEN']) delete env[k]
  for (const [k, d] of Object.entries({ OMNI_HOME: 'casa', CLAUDE_PLUGIN_DATA: 'plugin-data', APPDATA: 'appdata', LOCALAPPDATA: 'localappdata', USERPROFILE: 'home', HOME: 'home' })) {
    env[k] = join(raiz, d)
    mkdirSync(env[k], { recursive: true })
  }
  const casa = env.OMNI_HOME
  await enfileirarItemDaFila(casa, { kind: 'permission-denied', signature: 'Bash:rm -rf x', reason: 'classificador recusou rm', toolName: 'Bash', evidenceId: 'e1' })
  await enfileirarItemDaFila(casa, { kind: 'permission-denied', signature: 'Bash:git push', reason: 'push sem pedido', toolName: 'Bash', evidenceId: 'e2' })
  await enfileirarItemDaFila(casa, { kind: 'permission-denied', signature: 'Bash:rm -rf x', reason: 'classificador recusou rm', toolName: 'Bash', evidenceId: 'e3' })

  const ler = () => spawnSync(process.execPath, [CLI, 'fila-decisoes'], { encoding: 'utf8', env, windowsHide: true })
  const primeira = ler()
  assert.equal(primeira.status, 0, `${primeira.stdout}${primeira.stderr}`)
  const saida = JSON.parse(primeira.stdout)
  assert.equal(saida.ok, true)
  assert.deepEqual(saida.items.map((i) => [i.kind, i.reason, i.occurrences]).sort(),
    [['permission-denied', 'classificador recusou rm', 2], ['permission-denied', 'push sem pedido', 1]])
  assert.equal(saida.summary.pending, 2)
  assert.equal(ler().status, 0)
  assert.equal((await lerFilaDeDecisoes(casa)).length, 2, 'ler não consome nem apaga o registro de recusas')
})
