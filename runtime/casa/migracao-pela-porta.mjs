// EN4.4 · AC28 · Aplicador da regra migracao-so-pela-porta do contrato de compatibilidade da fundação
// (contratos/fundacao/compatibilidade.json, `aplicacao`). A abertura do banco não migra mais; a migração
// é o passo de banco da porta de ativação: runtime/porta-ativacao.mjs chama `migrar({ pastaBanco, raiz,
// versao })` depois de guardar a volta testada, e este aplicador sobe os bancos para o esquema da versão
// que está sendo ativada, lido da raiz dela (runtime/casa/esquemas.mjs da versão nova, já conferida pela
// porta). EN4.6: o backup que a volta usa para o banco migrado é a foto tirada aqui dentro da trava de
// escrita (versoes\.volta\<N>\trava, com hash registrado pela porta); a volta guardada no preparo
// (versoes\.volta\<N>\banco) segue para o ensaio e para quem não migrou. A migração em si é a de
// banco.mjs: uma transação por banco, conferência da raiz na trava, idempotente.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { OPERACAO_MIGRACAO } from '../conferencia-raiz.mjs'
import { classeDaOperacao } from '../fundacao/compatibilidade.mjs'
import { ativarVersao } from '../porta-ativacao.mjs'
import { migrarBancosDaCasa } from './banco.mjs'
import { BANCOS } from './esquemas.mjs'

export const REGRA_MIGRACAO = 'migracao-so-pela-porta'

const ARQUIVO_DE_BANCO = /^[a-z][a-z0-9-]{0,40}\.db$/

// O esquema que a versão nova declara. Nome de arquivo fora do formato (caminho, barra, extensão
// estranha) reprova: a porta nunca grava fora da pasta do banco.
function conferirEsquema(bancos) {
  if (!bancos || typeof bancos !== 'object') throw new Error('O esquema da versão a ativar não exporta BANCOS.')
  for (const [nome, definicao] of Object.entries(bancos)) {
    if (!ARQUIVO_DE_BANCO.test(String(definicao?.arquivo))) throw new Error(`Banco ${nome}: arquivo fora do formato no esquema da versão a ativar.`)
    if (!Array.isArray(definicao.migracoes) || definicao.migracoes.some((m) => !Number.isInteger(m?.versao) || typeof m?.sql !== 'string')) {
      throw new Error(`Banco ${nome}: migrações fora do formato no esquema da versão a ativar.`)
    }
  }
  return bancos
}

/** BANCOS da raiz dada (a versão a ativar); sem raiz, o desta raiz. Raiz sem esquema reprova. */
export async function esquemaDaRaiz(raiz = null) {
  if (raiz === null || raiz === undefined) return BANCOS
  const arquivo = join(raiz, 'runtime', 'casa', 'esquemas.mjs')
  if (!existsSync(arquivo)) throw new Error('A versão a ativar não traz runtime/casa/esquemas.mjs: sem esquema, a porta não migra.')
  return conferirEsquema((await import(pathToFileURL(arquivo).href)).BANCOS)
}

/**
 * O `migrar` da porta de ativação. A classe da migração vem do contrato da fundação: ela é incompatível
 * (nunca roda numa raiz divergente) e por isso só sai por aqui; se o contrato deixar de dizer isso, o
 * aplicador recusa em vez de migrar.
 */
export async function migrarPelaPorta({ pastaBanco, raiz = null, versao = null, env = process.env, fotoEm = null } = {}) {
  const classe = classeDaOperacao(OPERACAO_MIGRACAO)
  if (classe !== 'incompativel') throw new Error(`A migração está como ${classe} no contrato de compatibilidade; a porta só migra operação incompatível.`)
  const bancos = await esquemaDaRaiz(raiz)
  // EN4.6 · Com `fotoEm` (a porta passa a pasta da volta dela), cada banco que vai mudar é fotografado
  // dentro da própria trava de escrita, antes do primeiro DDL: é essa foto, e não a volta guardada no
  // preparo, que a volta da porta restaura. O que foi gravado entre o preparo e o DDL fica nela.
  return { regra: REGRA_MIGRACAO, versao, ...migrarBancosDaCasa({ pastaBanco, bancos, env, backup: Boolean(fotoEm), fotoEm }) }
}
// A porta só usa a regra da foto da trava com um aplicador que a declara.
migrarPelaPorta.fotografaNaTrava = true

/**
 * RL-20/RL-22 · Prova isolada, desligada: o passo de banco e o ponteiro do instalador (no omni-instalar.ps1,
 * Instalar-Casa e Apontar-Versao) pela porta de ativação, com este aplicador. Com ela, falha no meio deixa
 * estado gravado em versoes\ativacao.json (ativacao-incerta, volta pela foto da trava; volta que falha vai a
 * degradado com versoes\contencao.json, que o ps1 já lê), em vez de casa meio migrada. Nenhum chamador de
 * produção: o ps1 e o executor seguem pelo instalarCasa, e este módulo não está no caminho deles. Não liga B2
 * nem DP4: a autoridade é só a que quem chama trouxer, conferida pela porta antes de cada mutação; sem ela, a
 * porta recusa sem efeito. O aplicador migra com o mesmo ambiente da ativação.
 */
export async function ativarPeloInstalador({ base, casa, sha, env = process.env, plugin = null, autoridade = null, agora } = {}) {
  const migrar = Object.assign((pedido) => migrarPelaPorta({ ...pedido, env }), { fotografaNaTrava: migrarPelaPorta.fotografaNaTrava })
  const ativacao = await ativarVersao({ base, casa, env, sha, plugin, autoridade, migrar, ...(agora ? { agora } : {}) })
  return { ok: ativacao.estado === 'aplicado', estado: ativacao.recusado ? 'recusado' : ativacao.estado, ativacao }
}
