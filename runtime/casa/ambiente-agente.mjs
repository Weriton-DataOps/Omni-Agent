// Ambiente extra do filho supervisionado (0.38.0): o que vai no env de UM agente e de mais nenhum.
// Hoje serve só à vigia da ponte do Oracle (docs/desenho/2026-12-09-vigia-da-ponte.md, no repo dele):
// com a chave `ponte-vigia` da casa ligada, o filho do agente `oraculo` recebe PONTE_VIGIA=ligar e o
// ORACULO_TOKEN do escopo ponte, lido do cofre a cada subida (cada leitura vira linha em `usos`).
// Três regras que não se negociam:
// - a ponte é opcional: chave desligada, cofre fechado, token ausente ou fora de formato = sobe SEM
//   vigia e registra degradação (menos a chave desligada, que é escolha do dono, não defeito);
// - nada aqui derruba o servir: toda falha morre neste arquivo, virando {} e uma linha de log;
// - o valor do token nunca entra em log, nem em pedaço, nem em hash.
import { CHAVES } from './loja-chaves.mjs'

export const AGENTE_DA_PONTE = 'oraculo'
export const CHAVE_DA_PONTE = 'ponte-vigia'

// O que o cofre devolve é um token de verdade: texto visível, sem espaço, nada de vazio nem de número.
const VALOR = /^\S{8,512}$/

export function criarAmbienteDoAgente({ chaveLigada, token, log = () => {}, degradar = () => {} } = {}) {
  if (!Object.hasOwn(CHAVES, CHAVE_DA_PONTE)) throw new Error(`a casa não conhece a chave ${CHAVE_DA_PONTE}`)
  return (agente) => {
    if (agente !== AGENTE_DA_PONTE) return {}
    try {
      if (!chaveLigada(CHAVE_DA_PONTE)) return {}
      const valor = token(AGENTE_DA_PONTE, 'ponte')
      if (typeof valor !== 'string' || !VALOR.test(valor)) throw new Error('o token api/oraculo/ponte do cofre não serve')
      log(`${agente}: vigia da ponte ligada (token do cofre, escopo ponte)`)
      return { PONTE_VIGIA: 'ligar', ORACULO_TOKEN: valor }
    } catch (falha) {
      degradar('servir.ponte-vigia', falha)
      log(`${agente}: sem vigia da ponte (${String(falha?.code ?? falha?.message ?? falha).slice(0, 120)})`)
      return {}
    }
  }
}
