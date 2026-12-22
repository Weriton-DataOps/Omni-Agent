// O banco do Actions dentro da casa do Omni (22/12/2026: o Actions é módulo nativo do Omni, não do Oracle).
// O arquivo é o actions.db, na mesma pasta dos outros bancos da casa (%LOCALAPPDATA%\omni\casa), com as
// migrações de runtime/casa/esquemas.mjs (MIGRACOES_ACTIONS). Código versionado mora aqui, em
// runtime/actions/; dado do usuário mora no actions.db e no depósito em disco (OMNI_ACTIONS).
//
// Este arquivo é a única porta dos módulos do Actions para o banco: eles importam daqui as mesmas
// funções que importavam do banco do Oracle (o molde era o mesmo, copiado da casa), e o resto é a casa.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  BancoIndisponivelError, agoraIso, arquivoDoBanco, comBancoDaCasa, esperar, maquinaAtual, sha256, transacao, uuidv7
} from '../casa/banco.mjs'

export { BancoIndisponivelError, agoraIso, esperar, maquinaAtual, sha256, transacao, uuidv7 }

export const BANCO_DO_ACTIONS = 'actions'

// Abre o actions.db da casa, usa e fecha (o uso é síncrono, como em todo banco da casa).
export function comBancoDoActions(casa, uso, env = process.env) {
  return comBancoDaCasa(casa, BANCO_DO_ACTIONS, uso, env)
}

export function arquivoDoActions(casa, env = process.env) {
  return arquivoDoBanco(casa, BANCO_DO_ACTIONS, env)
}

// A pasta do depósito (pontos/, visitas/, execucoes/, projetos.md): OMNI_ACTIONS manda; sem ela,
// Documentos\Actions do usuário. É a regra única do servir, das mãos e do lançador de tarefas.
// A trava: uma casa que não é a de produção (OMNI_CASA_BANCO apontado para outro lugar, como nos testes e
// nas provas) nunca cai no depósito real — sem OMNI_ACTIONS, o depósito dela mora ao lado dos bancos dela.
// O servir reconcilia o disco na subida, e reconciliar o depósito real contra um banco de teste reescreveria
// as projeções do dono.
export function raizDoActions(env = process.env) {
  if (env.OMNI_ACTIONS) return resolve(env.OMNI_ACTIONS)
  if (env.OMNI_CASA_BANCO) return join(resolve(env.OMNI_CASA_BANCO), 'Actions')
  return join(env.USERPROFILE || homedir(), 'Documents', 'Actions')
}
