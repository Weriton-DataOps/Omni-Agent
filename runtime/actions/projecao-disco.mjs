// Projeção em arquivo com reconciliação por hash. Reprodução do molde da casa do Omni
// (runtime/casa/projecao.mjs), sem importar de lá. Desenho: §2.2.
//
// O banco é a fonte; a pasta (Documents\Actions, Oracle\state, registry) é cópia gerada para quem
// ainda lê e escreve .md: as sessões do Claude Code e a visita. O banco sabe o hash da versão
// corrente (documentos.sha256) e guarda em _projecoes o hash de toda versão que já escreveu ou
// ingeriu. Comparando o arquivo com isso, sai a situação:
//   vazio        o banco nunca recebeu este dado e não há arquivo;
//   atual        o arquivo é exatamente a versão corrente do banco: nada a fazer;
//   sem-arquivo  o arquivo sumiu: o banco vence e reescreve;
//   defasada     o arquivo é versão antiga já absorvida (projeção falhou depois do commit, ou
//                cópia velha posta de volta): quem vence depende de quem mudou — ver o freio em
//                reconciliar.mjs e `nascidaDeEscrita` aqui embaixo;
//   externa      hash nunca visto para este arquivo (mão humana, visita, primeira importação):
//                o arquivo é ingerido no banco.
// Aqui a reconciliação é por arquivo: um .md ilegível não para os outros.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { agoraIso, esperar } from './banco.mjs'

export function lerSeExistir(caminho, codificacao = 'utf8') {
  try {
    return readFileSync(caminho, codificacao)
  } catch (erro) {
    if (erro?.code === 'ENOENT') return null
    throw erro
  }
}

export function situacaoDaProjecao(db, arquivo, shaNoDisco, shaNoBanco) {
  if (shaNoBanco === null) return shaNoDisco === null ? 'vazio' : 'externa'
  if (shaNoDisco === null) return 'sem-arquivo'
  if (shaNoDisco === shaNoBanco) return 'atual'
  const conhecida = db.prepare('SELECT 1 AS sim FROM _projecoes WHERE arquivo = ? AND sha256 = ?').get(arquivo, shaNoDisco)
  return conhecida ? 'defasada' : 'externa'
}

// Histórico completo de propósito: podar abriria a porta para uma cópia muito velha voltar como
// "externa" e ser ingerida por cima do banco.
export function registrarProjecao(db, arquivo, sha, papel) {
  db.prepare(`INSERT INTO _projecoes (arquivo, sha256, papel, em) VALUES (?, ?, ?, ?)
    ON CONFLICT (arquivo, sha256) DO NOTHING`).run(arquivo, sha, papel, agoraIso())
}

// A versão corrente do banco nasceu de uma ESCRITA da casa (a tela gravou) e não de uma ingestão?
// É o que separa "a projeção falhou depois do commit, reescreva" de "alguém adiantou o banco por
// fora, não toque no arquivo vivo". Lote 4, item 5.
export function nascidaDeEscrita(db, arquivo, sha) {
  const l = db.prepare('SELECT papel FROM _projecoes WHERE arquivo = ? AND sha256 = ?').get(arquivo, sha)
  return l?.papel === 'escrita'
}

const CONTENCAO = new Set(['EPERM', 'EBUSY', 'EACCES'])

// Temporário no mesmo diretório e rename. No Windows o rename pode bater em antivírus, OneDrive ou
// leitor segurando o arquivo; tenta de novo por pouco tempo.
export function escreverAtomico(caminho, conteudo) {
  mkdirSync(dirname(caminho), { recursive: true })
  const temporario = join(dirname(caminho), `.${basename(caminho)}.${process.pid}.${randomUUID()}.tmp`)
  writeFileSync(temporario, conteudo, { flag: 'wx', mode: 0o600 })
  try {
    const limite = Date.now() + 2_000
    for (;;) {
      try {
        renameSync(temporario, caminho)
        return
      } catch (erro) {
        if (!CONTENCAO.has(erro?.code) || Date.now() >= limite) throw erro
        esperar(15)
      }
    }
  } finally {
    rmSync(temporario, { force: true })
  }
}
