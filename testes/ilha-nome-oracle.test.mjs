// O nome é Oracle (correção do Weriton, 09/12): nenhum texto que a ilha mostra escreve "Oráculo". Os
// nomes técnicos ficam — o id do agente, a pasta, a rota e o banco são `oraculo`, minúsculo e sem acento.
// O agente.json do Oracle ainda declara "painel": "Oráculo", e é arquivo do repo dele: por isso o rótulo
// visível sai do catálogo da ilha, não do manifesto. A varredura cobre o código da ilha inteiro (inclusive
// comentário) para a grafia antiga não voltar por cópia de uma linha vizinha.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { montarAgentes, CONHECIDOS } = require('../apps/omni-ilha/agentes.js')

const ILHA = join(import.meta.dirname, '..', 'apps', 'omni-ilha')
const RAIZ = join('C:\\', 'agentes', 'oraculo')
const MODULO = join(RAIZ, 'interface', 'index.html')
const existe = (lista) => (caminho) => lista.includes(caminho)
// O manifesto como o repo do Oracle o escreve hoje: o "painel" com a grafia antiga.
const DO_ORACLE = { agente: 'oraculo', versao: '0.3.0', raiz: RAIZ, modulo: 'interface/index.html', preload: null, painel: 'Oráculo', divergente: false, estado: 'no-ar' }

test('o catálogo da ilha chama o agente de Oracle, com o id técnico intacto', () => {
  assert.deepEqual(CONHECIDOS, [{ agente: 'oraculo', nome: 'Oracle' }])
})

test('o rótulo do painel é da ilha: o "painel" do manifesto não traz a grafia antiga de volta', () => {
  const [montado] = montarAgentes([DO_ORACLE], { existe: existe([MODULO]) })
  assert.equal(montado.nome, 'Oracle')
  assert.equal(montado.agente, 'oraculo', 'o id técnico não muda')
})

test('agente que a ilha não conhece segue com o nome do manifesto dele', () => {
  const [montado] = montarAgentes([{ ...DO_ORACLE, agente: 'outro', painel: 'Painel do Outro' }], { existe: existe([MODULO]) })
  assert.equal(montado.nome, 'Painel do Outro')
})

test('nenhum arquivo da ilha escreve "Oráculo"', () => {
  const arquivos = readdirSync(ILHA, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(mjs|cjs|js|html|css)$/.test(e.name))
    .map((e) => join(ILHA, e.name))
  assert.ok(arquivos.length >= 6, 'a varredura não achou os arquivos da ilha')
  const sujos = arquivos.filter((a) => /or[áÁ]culo/i.test(readFileSync(a, 'utf8'))).map((a) => a.slice(ILHA.length + 1))
  assert.deepEqual(sujos, [], 'o nome é Oracle')
})
