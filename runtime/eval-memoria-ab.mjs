// EN5.4 (04·M14) · Avaliador puro do eval A/B da memória (com e sem memória), pelo contrato
// contratos/memoria/eval-ab.json. Não roda modelo nem fixture: recebe as rodadas já medidas e diz se a
// comparação vale (mesmas fixtures, modelo e condições nos dois braços; casos obrigatórios; repetições
// mínimas) e, só então, o que é efeito e o que é ruído. As rodadas vêm do protocolo do 08 (EN0.2, EN5.15)
// e do avaliador que discrimina do 10 lote 3 (EN5.8); este módulo só fecha o contrato de leitura.
import { readFileSync } from 'node:fs'

export function lerContratoEvalAb() {
  return JSON.parse(readFileSync(new URL('../contratos/memoria/eval-ab.json', import.meta.url), 'utf8'))
}

function condicao(rodada, campos) {
  return JSON.stringify(campos.map((campo) => rodada[campo] ?? null))
}

function proporcao(rodadas, metrica) {
  const valores = rodadas.map((rodada) => rodada.resultados?.[metrica]).filter((valor) => typeof valor === 'boolean')
  return { n: valores.length, p: valores.length ? valores.filter(Boolean).length / valores.length : null }
}

/**
 * rodadas: [{ braco, caso, fixture, modelo, condicoes, resultados: { <métrica>: boolean } }]. Devolve
 * { estado: 'valido' | 'invalido' | 'incompleto' | 'inconclusivo', motivos, metricas, efeitos, erro }.
 * efeitos só aparecem com estado 'valido'; erro nunca é afirmado como zero (regra de três).
 */
export function avaliarEvalAbDaMemoria(rodadas = [], contrato = lerContratoEvalAb()) {
  const [com, sem] = contrato.bracos
  const motivos = []
  const porBraco = (braco) => rodadas.filter((rodada) => rodada.braco === braco)
  for (const caso of contrato.casosObrigatorios) {
    const condicoes = [com, sem].map((braco) => new Set(porBraco(braco).filter((r) => r.caso === caso).map((r) => condicao(r, contrato.mesmasCondicoes))))
    if (condicoes.some((conjunto) => conjunto.size === 0)) {
      motivos.push(`caso-ausente:${caso}`)
      continue
    }
    const iguais = condicoes[0].size === condicoes[1].size && [...condicoes[0]].every((item) => condicoes[1].has(item))
    if (!iguais) motivos.push(`condicoes-diferentes:${caso}`)
    for (const braco of [com, sem]) {
      const repeticoes = porBraco(braco).filter((r) => r.caso === caso).length
      if (repeticoes < contrato.repeticoesMinimas) motivos.push(`repeticoes-insuficientes:${caso}:${braco}:${repeticoes}`)
    }
  }
  const estado = motivos.some((m) => m.startsWith('condicoes-diferentes')) ? 'invalido'
    : motivos.some((m) => m.startsWith('caso-ausente')) ? 'incompleto'
      : motivos.length ? 'inconclusivo' : 'valido'
  const metricas = Object.fromEntries([com, sem].map((braco) => [
    braco,
    Object.fromEntries(contrato.metricas.map((metrica) => [metrica, proporcao(porBraco(braco), metrica)]))
  ]))
  const efeitos = {}
  if (estado === 'valido') {
    for (const metrica of contrato.metricas) {
      const a = metricas[com][metrica]
      const b = metricas[sem][metrica]
      if (!a.n || !b.n) {
        efeitos[metrica] = { diferenca: null, erroPadrao: null, veredito: 'sem-dado' }
        continue
      }
      const diferenca = a.p - b.p
      const erroPadrao = Math.sqrt((a.p * (1 - a.p)) / a.n + (b.p * (1 - b.p)) / b.n)
      const limite = contrato.ruido.errosPadrao * erroPadrao
      const veredito = diferenca !== 0 && Math.abs(diferenca) > limite ? 'efeito' : 'ruido'
      efeitos[metrica] = { diferenca: Math.round(diferenca * 1000) / 1000, erroPadrao: Math.round(erroPadrao * 1000) / 1000, veredito }
    }
  }
  const erros = porBraco(com).map((r) => r.resultados?.erro).filter((valor) => typeof valor === 'boolean')
  const observados = erros.filter(Boolean).length
  const erro = {
    observados,
    n: erros.length,
    taxaObservada: erros.length ? observados / erros.length : null,
    // Regra de três: 0 erro em n rodadas vira "no máximo 3/n com 95%", nunca zero.
    limiteSuperior95: erros.length && observados === 0 ? Math.min(1, 3 / erros.length) : null,
    ausenciaAfirmada: false
  }
  return { estado, motivos, metricas, efeitos, erro }
}
