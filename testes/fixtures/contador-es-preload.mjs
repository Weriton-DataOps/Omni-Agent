// Preload (--import) dos testes do EN5.1: conta leituras e escritas de arquivo e aberturas/escritas de
// SQLite do processo do hook (um processo por evento, como o host roda) e grava a lista em SONDA_SAIDA
// ao sair. Só observa: não muda o resultado do hook.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const eventos = []
const tamanho = (valor) => typeof valor === 'string' ? Buffer.byteLength(valor) : (valor?.length ?? 0)
const anotar = (tipo, caminho, bytes, erro) => eventos.push({ tipo, caminho: String(caminho), bytes, ...(erro ? { erro } : {}) })

function embrulharAsync(alvo, nome, tipo, bytesDe) {
  const orig = alvo[nome]
  alvo[nome] = async function (caminho, ...resto) {
    try {
      const valor = await orig.call(this, caminho, ...resto)
      anotar(tipo, caminho, bytesDe(valor, resto))
      return valor
    } catch (erro) { anotar(tipo, caminho, 0, erro?.code ?? 'erro'); throw erro }
  }
}
function embrulharSync(alvo, nome, tipo, bytesDe) {
  const orig = alvo[nome]
  alvo[nome] = function (caminho, ...resto) {
    try {
      const valor = orig.call(this, caminho, ...resto)
      anotar(tipo, caminho, bytesDe(valor, resto))
      return valor
    } catch (erro) { anotar(tipo, caminho, 0, erro?.code ?? 'erro'); throw erro }
  }
}
const lido = (valor) => tamanho(valor)
const escrito = (_valor, resto) => tamanho(resto[0])
embrulharAsync(fs.promises, 'readFile', 'leitura', lido)
embrulharSync(fs, 'readFileSync', 'leitura', lido)
for (const nome of ['writeFile', 'appendFile', 'rename', 'mkdir', 'rm', 'unlink']) embrulharAsync(fs.promises, nome, 'escrita', escrito)
for (const nome of ['writeFileSync', 'appendFileSync', 'renameSync', 'mkdirSync', 'rmSync', 'unlinkSync']) embrulharSync(fs, nome, 'escrita', escrito)
syncBuiltinESMExports()

const ESCRITA_SQL = /^\s*(insert|update|delete|replace|create|alter|drop|begin)/i
try {
  const sqlite = process.getBuiltinModule?.('node:sqlite')
  if (sqlite?.DatabaseSync) {
    const Orig = sqlite.DatabaseSync
    class Contado extends Orig {
      constructor(arquivo, opcoes) {
        if (opcoes === undefined) super(arquivo)
        else super(arquivo, opcoes)
        this.__arquivo = String(arquivo)
        anotar(opcoes?.readOnly ? 'sqlite-abre-leitura' : 'sqlite-abre', arquivo, 0)
      }
      exec(sql) {
        if (ESCRITA_SQL.test(sql) && !/^\s*begin/i.test(sql)) anotar('sqlite-escrita', this.__arquivo, 0)
        return super.exec(sql)
      }
      prepare(sql) {
        const st = super.prepare(sql)
        if (ESCRITA_SQL.test(sql)) {
          const run = st.run.bind(st)
          const arquivo = this.__arquivo
          st.run = (...a) => { anotar('sqlite-escrita', arquivo, 0); return run(...a) }
        }
        return st
      }
    }
    sqlite.DatabaseSync = Contado
  }
} catch { /* sem sqlite: nada a contar */ }

process.on('exit', () => {
  if (process.env.SONDA_SAIDA) fs.writeFileSync(process.env.SONDA_SAIDA, JSON.stringify(eventos))
})
