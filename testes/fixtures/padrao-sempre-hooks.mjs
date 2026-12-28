// AU-03 (c) · Só para teste, num processo próprio: troca o padrão da política do efeito de `registro` para
// `sempre` no texto de runtime/autoridade-efeito.mjs enquanto ele carrega (`node --import` deste arquivo).
// Nada no repositório muda e nenhum chamador de produção vê isto. Se a linha do padrão não estiver lá, o
// processo para: a prova não pode rodar com o padrão de produção achando que é `sempre`.
import { registerHooks } from 'node:module'

const LINHA = "export const POLITICA_NO_EFEITO_PADRAO = 'registro'"
let trocado = false

registerHooks({
  load(url, context, nextLoad) {
    const carregado = nextLoad(url, context)
    if (!url.endsWith('/runtime/autoridade-efeito.mjs')) return carregado
    const texto = String(carregado.source)
    if (!texto.includes(LINHA)) throw new Error('padrao-sempre-hooks: a linha do padrão não foi achada em autoridade-efeito.mjs')
    trocado = true
    return { ...carregado, source: texto.replace(LINHA, "export const POLITICA_NO_EFEITO_PADRAO = 'sempre'") }
  }
})

process.on('exit', () => {
  if (!trocado) process.stderr.write('padrao-sempre-hooks: autoridade-efeito.mjs não foi carregado por este processo\n')
})
