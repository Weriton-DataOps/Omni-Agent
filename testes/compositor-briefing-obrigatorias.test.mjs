import assert from 'node:assert/strict'
import test from 'node:test'

import { buildHookTurnContext } from '../dist/application/build-turn-context/build-hook-context.js'

// EN1.2 (AC08; r34 RI.1 P0-3; critérios 3 e 6 do 01). Prova corte.mjs invertida: o briefing
// de automação fica fora do orçamento das regras obrigatórias, o hook não sai com erro e o aviso
// de truncamento lista exatamente o que saiu. Fixture sintética, igual à da prova.
const ORCAMENTO = 9_900
const persona = {
  manifest: { id: 'omni-persona-v3-candidate' },
  nucleus: 'PERSONALIDADE omni-persona-v3-candidate. núcleo',
  textAdapter: 'adaptador '.repeat(30),
  continuityAnchor: 'âncora '.repeat(60),
  gallery: [{ situation: 's', line: 'exemplo de voz '.repeat(15) }]
}
const invariantes = Array.from({ length: 7 }, (_, i) => `- INVARIANTE-${i + 1}: regra obrigatória número ${i + 1} ${'x'.repeat(80)}`)

function projecao(regrasExtras = []) {
  return ['OMNI CONTEXT V1 - FAST', '## RULES', '- procedimento aprendido A', '- persona', ...invariantes, ...regrasExtras,
    '## CONFIRMED MEMORY', '- mem 1', '- mem 2', '- mem 3'].join('\n')
}

function montar(automation, extra = {}) {
  return buildHookTurnContext({
    persona,
    projection: projecao(),
    automation,
    audit: 'turno=t1 tipo=x vinculo=y',
    gallerySeed: 's',
    budgetCharacters: ORCAMENTO,
    ...extra
  })
}

function despacho(tamanho) {
  return 'failure-dispatch dispatch-required ' + 'b'.repeat(tamanho)
}

function invariantesInteiras(texto) {
  return invariantes.filter((linha) => texto.includes(linha)).length
}

function avisoDe(texto) {
  const aviso = texto.split('\n\n').find((parte) => parte.startsWith('CONTEXTO AUXILIAR TRUNCADO'))
  if (!aviso) return null
  const lista = (rotulo) => {
    const achado = aviso.match(new RegExp(`${rotulo}: (.+?)\\.(?: |$)`, 'u'))
    assert.ok(achado, `o aviso devia ter a lista "${rotulo}": ${aviso}`)
    return achado[1] === 'nenhum' ? [] : achado[1].split(', ')
  }
  return { texto: aviso, sairam: lista('Saíram'), compactados: lista('Compactados') }
}

function ordenado(lista) {
  return [...lista].sort()
}

test('sem despacho o turno tem 7/7 invariantes e nenhum aviso de truncamento', () => {
  const r = montar(null)
  assert.equal(invariantesInteiras(r.text), 7)
  assert.equal(r.truncated, false)
  assert.equal(avisoDe(r.text), null)
})

test('briefing de despacho de 5,6 a 6 mil caracteres não corta as regras obrigatórias (7/7)', () => {
  for (const tamanho of [5_600, 5_800, 6_000]) {
    const r = montar(despacho(tamanho))
    assert.ok(r.characters <= ORCAMENTO, `despacho ${tamanho}: ${r.characters} > ${ORCAMENTO}`)
    assert.equal(invariantesInteiras(r.text), 7, `despacho ${tamanho}: invariantes cortadas`)
    assert.ok(!r.compacted.some((id) => id.startsWith('projection:rules:')), `despacho ${tamanho}: RULES compactada`)
    assert.ok(!r.omitted.some((id) => id.startsWith('projection:rules:')), `despacho ${tamanho}: RULES omitida`)
  }
})

test('briefing de despacho acima de 6,4 mil caracteres não derruba o hook e mantém 7/7', () => {
  for (const tamanho of [6_400, 6_800, 20_000]) {
    let r
    assert.doesNotThrow(() => { r = montar(despacho(tamanho)) }, `despacho ${tamanho} lançou`)
    assert.ok(r.characters <= ORCAMENTO)
    assert.equal(invariantesInteiras(r.text), 7, `despacho ${tamanho}: invariantes cortadas`)
    assert.ok(r.omitted.includes('turn:automation'), `despacho ${tamanho}: o briefing que não cabe sai inteiro`)
    assert.doesNotMatch(r.text, /b{200}/u, 'nenhum fragmento do briefing que saiu')
    assert.match(r.text, /<\/omni-contexto-interno>\s*$/u, 'encerramento crítico presente')
    const aviso = avisoDe(r.text)
    assert.ok(aviso, `despacho ${tamanho}: corte sem aviso`)
    assert.ok(aviso.sairam.includes('turn:automation'), 'o aviso diz que o briefing saiu')
    // O espaço que o briefing não usou volta ao recuperável: só ele sai.
    assert.deepEqual(r.omitted, ['turn:automation'], `despacho ${tamanho}: saiu mais que o briefing`)
    assert.deepEqual(r.compacted, [])
  }
})

test('briefing de despacho que cabe ao lado das obrigatórias entra inteiro', () => {
  const briefing = despacho(2_000)
  const r = montar(briefing)
  assert.ok(r.text.includes(briefing))
  assert.equal(invariantesInteiras(r.text), 7)
  assert.ok(r.characters <= ORCAMENTO)
})

test('aviso de truncamento lista exatamente o que saiu e o que foi compactado (critério 6)', () => {
  for (const tamanho of [5_600, 6_000, 6_400, 20_000]) {
    const r = montar(despacho(tamanho), {
      systemAudit: `AUDITORIA_SISTEMA_${'s'.repeat(6_000)}`,
      externalTasks: 'Índice recuperável externo.\n'.repeat(300)
    })
    assert.equal(r.truncated, true)
    const aviso = avisoDe(r.text)
    assert.ok(aviso, `despacho ${tamanho}: corte sem aviso`)
    assert.deepEqual(ordenado(aviso.sairam), ordenado(r.omitted), `despacho ${tamanho}: lista de saídos errada`)
    assert.deepEqual(ordenado(aviso.compactados), ordenado(r.compacted), `despacho ${tamanho}: lista de compactados errada`)
    assert.ok(aviso.sairam.includes('turn:automation'))
    assert.ok(aviso.sairam.includes('turn:system-audit'))
    assert.doesNotMatch(r.text, /AUDITORIA_SISTEMA_/u)
    assert.equal(invariantesInteiras(r.text), 7)
    for (const id of aviso.sairam) assert.ok(!r.included.includes(id), `${id} listado como saído mas presente`)
    assert.match(aviso.texto, /Regras obrigatórias \(RULES\): inteiras\./u, 'RULES intacta é declarada inteira')
    assert.doesNotMatch(aviso.texto, /rebaixad/u, 'nenhuma obrigatória rebaixada por briefing')
  }
})

test('aviso não mente: RULES rebaixada em último recurso aparece como compactada, nunca como preservada', () => {
  // Só as regras já passam do orçamento: o último recurso compacta a RULES por linhas inteiras.
  const regrasDemais = Array.from({ length: 120 }, (_, i) => `- regra longa ${i} ${'r'.repeat(90)}`)
  let r
  assert.doesNotThrow(() => {
    r = buildHookTurnContext({ persona, projection: projecao(regrasDemais), budgetCharacters: ORCAMENTO, gallerySeed: 's' })
  })
  assert.ok(r.characters <= ORCAMENTO)
  const aviso = avisoDe(r.text)
  assert.ok(aviso)
  assert.deepEqual(ordenado(aviso.sairam), ordenado(r.omitted))
  assert.deepEqual(ordenado(aviso.compactados), ordenado(r.compacted))
  assert.ok(r.compacted.includes('projection:rules:0') || r.omitted.includes('projection:rules:0'))
  assert.match(aviso.texto, /Regras obrigatórias \(RULES\): rebaixadas\./u)
  assert.doesNotMatch(aviso.texto, /Regras obrigatórias \(RULES\): inteiras|preservad/u, 'o aviso não declara inteira a RULES rebaixada')
  assert.match(aviso.texto, /Personalidade: inteira\. .*Encerramento crítico: inteiro\./u)
})
