// O card Actions da ilha (lote 5 do Oracle, 10/12): o resumo passou a trazer `hoje`, `acumulado` e `fora`, e
// `pedidos` com 5 linhas. O card dizia "PRA VOCÊ 102" — o depósito inteiro, 97 dele de decisão sem data — e
// desenhava 3 linhas. Agora o número grande é o que mexeu, o acumulado fica pequeno ao lado, as 5 linhas
// aparecem com o "+N" do resto, e a linha da caixa do Rick mostra o estado dela na tela, não só no title.
// A conta é um módulo puro; quantas linhas aparecem é o CSS do index.html, lido aqui como ele é.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { vistaDeDecisao, LINHAS } = require('../apps/omni-ilha/actions-card.js')

const html = readFileSync(new URL('../apps/omni-ilha/index.html', import.meta.url), 'utf8')
const renderer = readFileSync(new URL('../apps/omni-ilha/renderer.js', import.meta.url), 'utf8')
const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '')
const cardActions = html.slice(html.indexOf('id="card-actions"'), html.indexOf('id="card-whats"'))
const doActions = renderer.slice(renderer.indexOf('── card Actions'), renderer.indexOf('── card Oracle'))

// a caixa medida em 10/12: 104 linhas, 7 do que mexeu, 97 de decisão sem data nenhuma
const daPonte = (n, texto) => ({ tipo: 'execucao-rick', titulo: `#${n} — assunto`, texto })
const RESUMO = {
  total: 58,
  praVoce: 104,
  hoje: 7,
  acumulado: 97,
  fora: 99,
  pedidos: [
    daPonte(4, 'esperando você: o resumo do dia precisa do ok dele'),
    daPonte(5, 'esperando sessão: sem sessão agora: segue na fila até abrir uma sessão'),
    daPonte(3, 'andando: peguei'),
    { tipo: 'veredito', titulo: 'ponto vencido', texto: 'prazo vencido; a visita ainda não trouxe proposta' },
    { tipo: 'item-proposto', titulo: 'projeto x', texto: 'item novo — 12/12' }
  ],
  recentes: []
}

test('o número grande é o que mexeu hoje; o acumulado fica pequeno ao lado', () => {
  const vista = vistaDeDecisao(RESUMO)
  assert.equal(vista.numero, '7', 'o 104 do depósito inteiro não é a tarefa de hoje')
  assert.equal(vista.rotulo, 'PRA VOCÊ')
  assert.equal(vista.acumulado, '+97')
})

test('nada acumulado: o pequeno ao lado não mostra zero', () => {
  const vista = vistaDeDecisao({ ...RESUMO, praVoce: 7, hoje: 7, acumulado: 0, fora: 2 })
  assert.equal(vista.numero, '7')
  assert.equal(vista.acumulado, '')
})

test('o card desenha 5 linhas e diz "+N" do que ficou para o painel', () => {
  assert.equal(LINHAS, 5)
  const vista = vistaDeDecisao(RESUMO)
  assert.equal(vista.linhas.length, 5)
  assert.deepEqual(vista.linhas.map((l) => l.nome), ['#4 — assunto', '#5 — assunto', '#3 — assunto', 'ponto vencido', 'projeto x'])
  assert.equal(vista.mais, '+99 no painel')
  assert.equal(vistaDeDecisao({ ...RESUMO, fora: 0 }).mais, '', 'nada fora, nada a dizer')
  const seis = [...RESUMO.pedidos, daPonte(9, 'andando: peguei')]
  assert.equal(vistaDeDecisao({ ...RESUMO, pedidos: seis }).linhas.length, 5, 'Oracle falante não estica o card')
})

test('a linha da caixa do Rick mostra o estado; quem espera por ele pisca, o que anda não', () => {
  const [esperaVoce, esperaSessao, andando, veredito, item] = vistaDeDecisao(RESUMO).linhas
  assert.equal(esperaVoce.rotulo, 'esperando você')
  assert.equal(esperaSessao.rotulo, 'esperando sessão')
  assert.equal(andando.rotulo, 'andando')
  assert.deepEqual([veredito.rotulo, item.rotulo], ['veredito', 'item'], 'as linhas da mesa seguem no rótulo do tipo')
  assert.deepEqual([esperaVoce.pulsa, esperaSessao.pulsa, andando.pulsa], [true, false, false])
  assert.deepEqual([esperaVoce.tom, esperaSessao.tom, andando.tom], ['st-espera', 'st-andamento', 'st-andamento'])
  assert.deepEqual([veredito.pulsa, veredito.tom], [true, 'st-espera'], 'decisão parada continua chamando')
  // o texto inteiro segue no title, inclusive a nota depois do estado
  assert.equal(esperaSessao.texto, 'esperando sessão: sem sessão agora: segue na fila até abrir uma sessão')
})

test('estado que a ilha não conhece chama atenção em vez de passar batido', () => {
  const [linha] = vistaDeDecisao({ ...RESUMO, pedidos: [daPonte(7, 'estado novo: alguma nota')] }).linhas
  assert.equal(linha.rotulo, 'estado novo')
  assert.deepEqual([linha.pulsa, linha.tom], [true, 'st-espera'])
})

test('estado é coisa da ponte: texto de ponto com dois pontos não virou rótulo nenhum', () => {
  const [linha] = vistaDeDecisao({ ...RESUMO, pedidos: [{ tipo: 'veredito', titulo: 'ponto x', texto: 'atenção: prazo vencido' }] }).linhas
  assert.equal(linha.rotulo, 'veredito', 'o rótulo do tipo manda nas linhas da mesa')
})

test('execução da ponte sem estado legível não inventa rótulo nem quebra a linha', () => {
  const [sem] = vistaDeDecisao({ ...RESUMO, pedidos: [{ tipo: 'execucao-rick', titulo: '#8 — x', texto: 'nota solta sem dois pontos' }] }).linhas
  assert.equal(sem.rotulo, '')
  assert.equal(sem.texto, 'nota solta sem dois pontos')
  const vazia = vistaDeDecisao({ ...RESUMO, pedidos: [{ tipo: 'execucao-rick' }] }).linhas[0]
  assert.deepEqual([vazia.nome, vazia.rotulo, vazia.texto], ['', '', ''])
})

test('Oracle antigo, sem hoje/acumulado/fora: o card continua como era', () => {
  const antigo = { total: 58, praVoce: 102, pedidos: RESUMO.pedidos.slice(0, 3), recentes: [] }
  const vista = vistaDeDecisao(antigo)
  assert.equal(vista.numero, '102', 'sem a conta nova, o número grande é o total de sempre')
  assert.equal(vista.acumulado, '')
  assert.equal(vista.mais, '')
  assert.equal(vista.linhas.length, 3)
})

test('resumo sem pedido nenhum não arrebenta a vista', () => {
  const vista = vistaDeDecisao({ praVoce: 0 })
  assert.deepEqual([vista.numero, vista.acumulado, vista.mais, vista.linhas], ['0', '', '', []])
})

// ── quantas linhas o card mostra: as regras de display do index.html, como o Chromium as lê ──────────
function casaNth(formula, k) {
  const f = String(formula).replace(/\s+/g, '')
  if (/^\d+$/.test(f)) return Number(f) === k
  const m = /^([+-]?\d*)n([+-]\d+)?$/.exec(f)
  assert.ok(m, `fórmula de nth-child não entendida: ${formula}`)
  const a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : Number(m[1])
  const b = m[2] ? Number(m[2]) : 0
  if (a === 0) return k === b
  return (k - b) % a === 0 && (k - b) / a >= 0
}

// as regras que escondem uma .int-linha, separadas por card: o seletor com #actions-linhas é do Actions, e o
// da coluna vale para os outros cards (um :not(#actions-linhas) tira o Actions da regra geral).
function escondida(onde, k) {
  for (const [, seletores, declaracoes] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?:^|[;\s])display\s*:\s*none/.test(declaracoes)) continue
    for (const bruto of seletores.split(',')) {
      const seletor = bruto.trim()
      const formula = /\.int-linha:nth-child\(([^)]+)\)\s*$/.exec(seletor)?.[1]
      if (!formula) continue
      const nomeada = seletor.includes('#actions-linhas') && !seletor.includes(':not(#actions-linhas)')
      const geral = seletor.includes('.coluna-cards') && !nomeada
      const vale = onde === 'actions' ? nomeada || (geral && !seletor.includes(':not(')) : geral
      if (vale && casaNth(formula, k)) return seletor
    }
  }
  return ''
}

test('o CSS deixa as 5 linhas do card Actions aparecerem e corta a 6ª', () => {
  for (const k of [1, 2, 3, 4, 5]) assert.equal(escondida('actions', k), '', `a linha ${k} do Actions`)
  assert.ok(escondida('actions', 6), 'uma 6ª linha cortaria o card')
})

test('os outros cards da coluna seguem em 3 linhas', () => {
  for (const k of [1, 2, 3]) assert.equal(escondida('outro', k), '', `a linha ${k} do WhatsApp`)
  assert.ok(escondida('outro', 4), 'o corte na 4ª linha continua valendo fora do Actions')
})

test('o card Actions tem altura para as 5 linhas: ele é o maior da coluna', () => {
  assert.match(css, /\.coluna-cards\s*>\s*\.card-actions\s*\{[^}]*flex:\s*1\.[1-9]/, 'sem altura a mais, a 5ª linha fica fora da vista')
})

// ── a fiação: o renderer só desenha o que o módulo decide ────────────────────────────────────────────
test('o index.html carrega o módulo antes do renderer e tem os dois lugares no saldo', () => {
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1])
  assert.ok(scripts.includes('actions-card.js'), 'o index.html não carrega o actions-card.js')
  assert.ok(scripts.indexOf('actions-card.js') < scripts.indexOf('renderer.js'), 'o módulo precisa vir antes do renderer')
  assert.match(cardActions, /id="actions-acumulado"/, 'o acumulado pequeno ao lado do número')
  assert.match(cardActions, /id="actions-detalhe"/, 'o "+N" do que ficou fora')
})

test('o renderer desenha pela vista, por textContent, e a assinatura inclui as contas novas', () => {
  assert.match(doActions, /window\.actionsCard/)
  assert.match(doActions, /vistaDeDecisao\(r\)/)
  assert.doesNotMatch(doActions, /innerHTML|insertAdjacentHTML/, 'texto de issue entra só por textContent')
  const assinaturas = [...doActions.matchAll(/const assinatura = JSON\.stringify\((\[[\s\S]*?\])\)/g)].map((m) => m[1])
  const daVez = assinaturas.find((a) => a.includes('r.total'))
  assert.ok(daVez, 'não achei a assinatura que evita o redesenho')
  for (const campo of ['r.hoje', 'r.acumulado', 'r.fora', 'r.pedidos']) {
    assert.ok(daVez.includes(campo), `${campo} fora da assinatura: a conta muda e o card não redesenha`)
  }
})
