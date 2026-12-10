// O card de agente não instalado (F2, plano 4b). Esmaece só o que é do agente (o ícone, o olho): o convite a
// instalar e a máquina (disco, CPU e RAM moram no card do Oracle, mas são do Omni) continuam legíveis. Em
// 09/12 o card inteiro a 50% sobre o poço preto foi lido como defeito ("por que ficou mais escuro").
// A prova lê o index.html: para cada alvo, nenhuma regra do estado ausente apaga o alvo nem um ancestral dele.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const html = readFileSync(new URL('../apps/omni-ilha/index.html', import.meta.url), 'utf8')
const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '')
const corpo = html.slice(html.indexOf('<body>'), html.indexOf('</body>')).replace(/<!--[\s\S]*?-->/g, '')
const SEM_FECHO = new Set(['img', 'br', 'input', 'meta', 'link'])

// os elementos do documento até o de `id`, do mais externo ao próprio
function linhagem(id) {
  const pilha = []
  for (const [, fecha, tag, atributos, autoFecho] of corpo.matchAll(/<(\/?)([a-z][a-z0-9-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>/gi)) {
    if (fecha) { pilha.pop(); continue }
    const elemento = {
      id: / id="([^"]*)"/.exec(atributos)?.[1] ?? null,
      classes: (/ class="([^"]*)"/.exec(atributos)?.[1] ?? '').split(/\s+/).filter(Boolean)
    }
    if (elemento.id === id) return [...pilha, elemento]
    if (!autoFecho && !SEM_FECHO.has(tag.toLowerCase())) pilha.push(elemento)
  }
  return null
}

// regras do estado ausente que escondem ou esmaecem: [{ seletor, alvo }], alvo = o último composto do seletor
function queApagam() {
  const achadas = []
  for (const [, seletores, declaracoes] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(^|[;\s])(opacity|filter|visibility|display)\s*:/.test(declaracoes)) continue
    for (const bruto of seletores.split(',')) {
      const seletor = bruto.trim()
      if (/\.ausente\b/.test(seletor)) achadas.push({ seletor, alvo: seletor.split(/[\s>+~]+/).at(-1) })
    }
  }
  return achadas
}

function casa(composto, elemento) {
  const ids = [...composto.matchAll(/#([\w-]+)/g)].map((m) => m[1])
  const classes = [...composto.matchAll(/\.([\w-]+)/g)].map((m) => m[1]).filter((c) => c !== 'ausente')
  return ids.every((i) => i === elemento.id) && classes.every((c) => elemento.classes.includes(c))
}

const apagadoPor = (id) => {
  const elementos = linhagem(id)
  assert.ok(elementos, `#${id} não está no index.html`)
  return queApagam().filter(({ alvo }) => elementos.some((e) => casa(alvo, e))).map(({ seletor }) => seletor)
}

test('a máquina no card do Oracle fica legível sem o agente instalado', () => {
  for (const id of ['disco-valor', 'disco-pct', 'cpu-valor', 'mem-valor', 'pesados']) assert.deepEqual(apagadoPor(id), [], `#${id}`)
})

test('o convite a instalar fica legível nos dois cards', () => {
  for (const id of ['oracle-rotulo', 'oracle-linhas', 'actions-rotulo', 'actions-linhas']) assert.deepEqual(apagadoPor(id), [], `#${id}`)
})

test('o agente ausente continua marcado: o olho e o ícone esmaecem, e o estado não cobre o INSTALAR', () => {
  assert.ok(apagadoPor('or-olho').length > 0, 'o olho do Oracle')
  assert.ok(queApagam().some(({ alvo }) => alvo === '.lugar-icone'), 'o ícone do Actions')
  assert.ok(apagadoPor('oracle-estado').length > 0, '"NÃO INSTALADO" não cabe ao lado dos números')
})
