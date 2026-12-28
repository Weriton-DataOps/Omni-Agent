// Documentos .md da memória do Claude Code no omni.db (plano 2 da F1): o banco é a fonte e a
// pasta memory/ de cada projeto é projeção reconciliada por três hashes — disco, banco e o último
// que os dois tiveram em comum nesta máquina. Tudo roda numa casa temporária com a pasta de
// projetos dentro dela; o ~/.claude/projects real nunca é lido.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

import { acquireLocalFileLock } from '../dist/adapters/local-json/node-local-file-lock.js'
import { arquivoDoBanco, comBancoDaCasa, pastaDoBanco, sha256 } from '../runtime/casa/banco.mjs'
import { lerSeExistir } from '../runtime/casa/projecao.mjs'
import { pastaDeProjetosDoClaude, projetarDocumentos, reconciliarDocumentosMd } from '../runtime/documentos-md.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { caminhoDoRegistroProjetos, incluirProjeto, registroVazio } from '../runtime/percepcao/projetos.mjs'

// Arquivo de teste nasce com mtime antigo: qualquer regravação o traz para agora.
const ANTIGO = new Date('2020-01-01T00:00:00Z')
const ZERADAS = Object.freeze({ lidos: 0, atuais: 0, ingeridos: 0, apagados: 0, projetados: 0, pulados: 0 })

// Cerca (G6 P6): só reconcilia a pasta cujo nome é o slug do Claude Code de um caminho desta máquina
// no registro de projetos da casa. Os projetos da fixture são caminhos sintéticos, nunca lidos.
const FIXTURE = { proj: 'C:/fixture/proj', 'proj-a': 'C:/fixture/proj-a', 'proj-b': 'C:/fixture/proj-b' }
const P = 'C--fixture-proj'
const PA = 'C--fixture-proj-a'
const PB = 'C--fixture-proj-b'

function registrarProjetos(casa, caminhos, maquina = maquinaDoContrato()) {
  let registro = registroVazio()
  for (const [nome, caminho] of Object.entries(caminhos)) {
    registro = incluirProjeto(registro, { nome, caminhos: [{ maquina, caminho }] }, { at: '2026-01-01T00:00:00Z' }).registro
  }
  const arquivo = caminhoDoRegistroProjetos(casa)
  mkdirSync(dirname(arquivo), { recursive: true })
  writeFileSync(arquivo, `${JSON.stringify(registro, null, 2)}\n`)
}

function casaNova() {
  const casa = mkdtempSync(join(tmpdir(), 'omni-documentos-md-'))
  registrarProjetos(casa, FIXTURE)
  return { casa, raiz: join(casa, 'projetos') }
}

// Faxina de melhor esforço: erro aqui mascararia a asserção que falhou.
function apagar(casa) {
  try {
    rmSync(casa, { recursive: true, force: true })
  } catch {
    // Sobra pasta temporária; o teste que importa já disse o motivo.
  }
}

const idDe = (projeto, nome) => `claude-projects/${projeto}/memory/${nome}`
const caminhoDe = (raiz, projeto, nome) => join(raiz, projeto, 'memory', nome)
const intocado = (caminho) => statSync(caminho).mtimeMs === ANTIGO.getTime()
const contagens = (parcial) => ({ ...ZERADAS, ...parcial })

function escreverMd(raiz, projeto, nome, conteudo) {
  const caminho = caminhoDe(raiz, projeto, nome)
  mkdirSync(join(raiz, projeto, 'memory'), { recursive: true })
  writeFileSync(caminho, conteudo)
  utimesSync(caminho, ANTIGO, ANTIGO)
  return caminho
}

// Outra ponta (a ilha, outra máquina) muda o documento direto no banco, subindo a versão.
function avancarBanco(casa, id, texto) {
  comBancoDaCasa(casa, 'omni', (db) => {
    db.prepare('UPDATE documentos SET conteudo = ?, sha256 = ?, bytes = ?, versao = versao + 1 WHERE id = ?')
      .run(texto, sha256(texto), Buffer.byteLength(texto), id)
  })
}

function documentos(casa) {
  return comBancoDaCasa(casa, 'omni', (db) => new Map(
    db.prepare('SELECT id, formato, conteudo, sha256, bytes, versao, apagado_em FROM documentos ORDER BY id').all()
      .map(({ id, ...linha }) => [id, { ...linha }])
  ))
}

function confirmados(casa) {
  return comBancoDaCasa(casa, 'omni', (db) => new Map(
    db.prepare('SELECT id, sha256 FROM _documentos_no_disco ORDER BY id').all().map((linha) => [linha.id, linha.sha256])
  ))
}

function importacoes(casa) {
  return comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT tipo, fonte, fonte_sha256, contagens FROM _importacoes ORDER BY rowid').all()
    .map((linha) => ({ ...linha, contagens: JSON.parse(linha.contagens) })))
}

function degradacoes(casa) {
  const texto = lerSeExistir(join(pastaDoBanco(casa), 'degradacoes.jsonl'))
  return texto === null ? [] : texto.trim().split('\n').map((linha) => JSON.parse(linha))
}

function listarRecursivo(pasta) {
  return readdirSync(pasta, { recursive: true }).map(String).sort()
}

// Onde o contrato é "não falha", a rejeição vira asserção, não tropeço.
async function semRejeitar(promessa) {
  let valor
  await assert.doesNotReject(async () => { valor = await promessa })
  return valor
}

const reconciliar = (casa, raiz, opcoes = {}) => semRejeitar(reconciliarDocumentosMd(casa, { projectsRoot: raiz, ...opcoes }))

test('primeira passada ingere os .md de memory/ de cada projeto e ignora o resto', async () => {
  const { casa, raiz } = casaNova()
  try {
    const arquivos = {
      [idDe(PA, 'a.md')]: escreverMd(raiz, PA, 'a.md', '# A\nprimeiro\n'),
      [idDe(PA, 'b.md')]: escreverMd(raiz, PA, 'b.md', 'acentuação e emoji 🚀\n'),
      [idDe(PB, 'c.md')]: escreverMd(raiz, PB, 'c.md', 'linha com CRLF\r\n')
    }
    escreverMd(raiz, PA, 'notas.txt', 'nao e md')
    escreverMd(raiz, PA, '.oculto.md', 'oculto')
    writeFileSync(join(raiz, PA, 'README.md'), 'fora de memory/')
    mkdirSync(join(raiz, PA, 'memory', 'sub'))
    writeFileSync(join(raiz, PA, 'memory', 'sub', 'x.md'), 'subpasta')

    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 3, ingeridos: 3 }) })

    const banco = documentos(casa)
    const base = confirmados(casa)
    assert.deepEqual([...banco.keys()], Object.keys(arquivos).sort())
    for (const [id, caminho] of Object.entries(arquivos)) {
      const bytes = readFileSync(caminho)
      assert.deepEqual(banco.get(id), {
        formato: 'md', conteudo: bytes.toString('utf8'), sha256: sha256(bytes), bytes: bytes.length, versao: 1, apagado_em: null
      }, id)
      assert.equal(base.get(id), sha256(bytes), id)
      assert.ok(intocado(caminho), `${id} não pode ser regravado na ingestão`)
    }
    const fonte = sha256(JSON.stringify(Object.keys(arquivos).sort().map((id) => [id, sha256(readFileSync(arquivos[id]))])))
    assert.deepEqual(importacoes(casa), [
      { tipo: 'documentos-md', fonte: 'claude-projects', fonte_sha256: fonte, contagens: { lidos: 3, ingeridos: 3, apagados: 0 } }
    ])
  } finally {
    apagar(casa)
  }
})

test('passada sem mudanca nao escreve no disco, nao sobe versao nem registra importacao', async () => {
  const { casa, raiz } = casaNova()
  try {
    const caminhos = [
      escreverMd(raiz, PA, 'a.md', 'a\n'),
      escreverMd(raiz, PA, 'b.md', 'b\n'),
      escreverMd(raiz, PB, 'c.md', 'c\n')
    ]
    await reconciliar(casa, raiz)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 3, atuais: 3 }) })
    for (const caminho of caminhos) assert.ok(intocado(caminho), caminho)
    assert.deepEqual([...documentos(casa).values()].map((linha) => linha.versao), [1, 1, 1])
    assert.equal(importacoes(casa).length, 1)
  } finally {
    apagar(casa)
  }
})

test('edicao externa no disco vira versao nova no banco e o arquivo fica como esta', async () => {
  const { casa, raiz } = casaNova()
  try {
    escreverMd(raiz, P, 'a.md', 'texto 1\n')
    await reconciliar(casa, raiz)
    const caminho = escreverMd(raiz, P, 'a.md', 'texto 2, editado à mão\n')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, ingeridos: 1 }) })
    const linha = documentos(casa).get(idDe(P, 'a.md'))
    assert.equal(linha.conteudo, 'texto 2, editado à mão\n')
    assert.equal(linha.sha256, sha256(readFileSync(caminho)))
    assert.equal(linha.versao, 2)
    assert.equal(confirmados(casa).get(idDe(P, 'a.md')), sha256(readFileSync(caminho)))
    assert.ok(intocado(caminho))
    assert.deepEqual(importacoes(casa).map((item) => item.contagens), [
      { lidos: 1, ingeridos: 1, apagados: 0 },
      { lidos: 1, ingeridos: 1, apagados: 0 }
    ])
  } finally {
    apagar(casa)
  }
})

test('voltar o arquivo a um texto antigo e edicao legitima, nao copia defasada', async () => {
  const { casa, raiz } = casaNova()
  try {
    escreverMd(raiz, P, 'a.md', 'texto 1\n')
    await reconciliar(casa, raiz)
    escreverMd(raiz, P, 'a.md', 'texto 2\n')
    await reconciliar(casa, raiz)
    const caminho = escreverMd(raiz, P, 'a.md', 'texto 1\n')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, ingeridos: 1 }) })
    const linha = documentos(casa).get(idDe(P, 'a.md'))
    assert.equal(linha.conteudo, 'texto 1\n')
    assert.equal(linha.versao, 3)
    assert.equal(readFileSync(caminho, 'utf8'), 'texto 1\n')
    assert.ok(intocado(caminho))
  } finally {
    apagar(casa)
  }
})

test('banco adiante projeta a versao nova no disco byte a byte e a passada seguinte fica em dia', async () => {
  const { casa, raiz } = casaNova()
  try {
    const caminho = escreverMd(raiz, P, 'a.md', 'texto 1\n')
    await reconciliar(casa, raiz)
    const novo = 'segunda versão\r\nvinda do banco 🚀\r\n'
    avancarBanco(casa, idDe(P, 'a.md'), novo)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, projetados: 1 }) })
    assert.deepEqual(readFileSync(caminho), Buffer.from(novo, 'utf8'))
    assert.equal(confirmados(casa).get(idDe(P, 'a.md')), sha256(novo))
    assert.equal(documentos(casa).get(idDe(P, 'a.md')).versao, 2)
    assert.equal(importacoes(casa).length, 1)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1 }) })
  } finally {
    apagar(casa)
  }
})

test('disco e banco mudaram desde a ultima passada: o disco vence e vira versao nova', async () => {
  const { casa, raiz } = casaNova()
  try {
    escreverMd(raiz, P, 'a.md', 'texto 1\n')
    await reconciliar(casa, raiz)
    avancarBanco(casa, idDe(P, 'a.md'), 'do banco\n')
    const caminho = escreverMd(raiz, P, 'a.md', 'do disco\n')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, ingeridos: 1 }) })
    const linha = documentos(casa).get(idDe(P, 'a.md'))
    assert.equal(linha.conteudo, 'do disco\n')
    assert.equal(linha.versao, 3)
    assert.equal(readFileSync(caminho, 'utf8'), 'do disco\n')
    assert.ok(intocado(caminho))
  } finally {
    apagar(casa)
  }
})

test('disco e banco chegam ao mesmo texto por caminhos diferentes: fica em dia e a base acompanha', async () => {
  const { casa, raiz } = casaNova()
  try {
    escreverMd(raiz, P, 'a.md', 'texto 1\n')
    await reconciliar(casa, raiz)
    avancarBanco(casa, idDe(P, 'a.md'), 'texto 2\n')
    const caminho = escreverMd(raiz, P, 'a.md', 'texto 2\n')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1 }) })
    assert.equal(confirmados(casa).get(idDe(P, 'a.md')), sha256('texto 2\n'))
    assert.ok(intocado(caminho))
    // Com a base em dia, o banco que anda de novo é projetado, e não atropelado pelo disco.
    avancarBanco(casa, idDe(P, 'a.md'), 'texto 3\n')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, projetados: 1 }) })
    assert.equal(readFileSync(caminho, 'utf8'), 'texto 3\n')
    assert.equal(documentos(casa).get(idDe(P, 'a.md')).versao, 3)
  } finally {
    apagar(casa)
  }
})

test('apagar um .md com irmaos vivos vira lapide no banco e o arquivo nao volta', async () => {
  const { casa, raiz } = casaNova()
  try {
    const a = escreverMd(raiz, P, 'a.md', 'a apagar\n')
    escreverMd(raiz, P, 'b.md', 'b fica\n')
    await reconciliar(casa, raiz)
    rmSync(a)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1, apagados: 1 }) })
    const linha = documentos(casa).get(idDe(P, 'a.md'))
    assert.notEqual(linha.apagado_em, null)
    assert.equal(linha.conteudo, 'a apagar\n')
    assert.equal(linha.versao, 2)
    assert.equal(confirmados(casa).has(idDe(P, 'a.md')), false)
    assert.deepEqual(importacoes(casa).map((item) => item.contagens).at(-1), { lidos: 1, ingeridos: 0, apagados: 1 })
    assert.equal(existsSync(a), false)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1 }) })
    assert.equal(existsSync(a), false)
  } finally {
    apagar(casa)
  }
})

test('arquivo apagado depois que o banco andou volta com a versao do banco, sem lapide', async () => {
  const { casa, raiz } = casaNova()
  try {
    const a = escreverMd(raiz, P, 'a.md', 'a 1\n')
    escreverMd(raiz, P, 'b.md', 'b\n')
    await reconciliar(casa, raiz)
    avancarBanco(casa, idDe(P, 'a.md'), 'a 2\n')
    rmSync(a)
    // Apagar a versão velha não derruba a nova: a do banco volta.
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1, projetados: 1 }) })
    assert.equal(readFileSync(a, 'utf8'), 'a 2\n')
    const linha = documentos(casa).get(idDe(P, 'a.md'))
    assert.equal(linha.apagado_em, null)
    assert.equal(linha.versao, 2)
    assert.equal(confirmados(casa).get(idDe(P, 'a.md')), sha256('a 2\n'))
  } finally {
    apagar(casa)
  }
})

test('lapide feita fora da reconciliacao so esquece a base desta maquina', async () => {
  const { casa, raiz } = casaNova()
  try {
    const a = escreverMd(raiz, P, 'a.md', 'a\n')
    escreverMd(raiz, P, 'b.md', 'b\n')
    await reconciliar(casa, raiz)
    // Outra ponta apaga a.md no banco, e o arquivo também sumiu daqui.
    comBancoDaCasa(casa, 'omni', (db) => {
      db.prepare("UPDATE documentos SET apagado_em = 'em outra ponta', versao = versao + 1 WHERE id = ?").run(idDe(P, 'a.md'))
    })
    rmSync(a)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1 }) })
    assert.equal(confirmados(casa).has(idDe(P, 'a.md')), false)
    const linha = documentos(casa).get(idDe(P, 'a.md'))
    assert.equal(linha.apagado_em, 'em outra ponta')
    assert.equal(linha.versao, 2)
    assert.equal(existsSync(a), false)
    assert.equal(importacoes(casa).length, 1)
  } finally {
    apagar(casa)
  }
})

test('arquivo recriado depois da lapide ressuscita o documento com versao nova', async () => {
  const { casa, raiz } = casaNova()
  try {
    const a = escreverMd(raiz, P, 'a.md', 'a\n')
    escreverMd(raiz, P, 'b.md', 'b\n')
    await reconciliar(casa, raiz)
    rmSync(a)
    await reconciliar(casa, raiz)
    escreverMd(raiz, P, 'a.md', 'a de volta\n')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 2, atuais: 1, ingeridos: 1 }) })
    const linha = documentos(casa).get(idDe(P, 'a.md'))
    assert.equal(linha.apagado_em, null)
    assert.equal(linha.conteudo, 'a de volta\n')
    assert.equal(linha.versao, 3)
    assert.equal(confirmados(casa).get(idDe(P, 'a.md')), sha256('a de volta\n'))
    assert.deepEqual(importacoes(casa).map((item) => item.contagens).at(-1), { lidos: 2, ingeridos: 1, apagados: 0 })
  } finally {
    apagar(casa)
  }
})

test('memory/ apagada inteira ou sem nenhum .md volta do banco byte a byte, com BOM e tudo', async () => {
  const { casa, raiz } = casaNova()
  try {
    const comBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# com BOM\n', 'utf8')])
    const a = escreverMd(raiz, PA, 'a.md', comBom)
    const b = escreverMd(raiz, PA, 'b.md', 'b\n')
    const c = escreverMd(raiz, PB, 'c.md', 'c\n')
    escreverMd(raiz, PB, 'notas.txt', 'sem md')
    await reconciliar(casa, raiz)

    rmSync(join(raiz, PA, 'memory'), { recursive: true })
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1, projetados: 2 }) })
    assert.deepEqual(readFileSync(a), comBom)
    assert.deepEqual(readFileSync(b), Buffer.from('b\n'))
    assert.equal(confirmados(casa).get(idDe(PA, 'a.md')), sha256(comBom))

    // Sobrou só um .txt: a pasta não tem mais nenhum .md e o último apagado volta.
    rmSync(c)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 2, atuais: 2, projetados: 1 }) })
    assert.equal(readFileSync(c, 'utf8'), 'c\n')
    for (const linha of documentos(casa).values()) {
      assert.equal(linha.apagado_em, null)
      assert.equal(linha.versao, 1)
    }
    assert.equal(importacoes(casa).length, 1)
  } finally {
    apagar(casa)
  }
})

test('projeto apagado inteiro nao e recriado nem vira lapide', async () => {
  const { casa, raiz } = casaNova()
  try {
    escreverMd(raiz, PA, 'a.md', 'a\n')
    escreverMd(raiz, PB, 'c.md', 'c\n')
    await reconciliar(casa, raiz)
    rmSync(join(raiz, PA), { recursive: true })
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1 }) })
    assert.equal(existsSync(join(raiz, PA)), false)
    const linha = documentos(casa).get(idDe(PA, 'a.md'))
    assert.equal(linha.apagado_em, null)
    assert.equal(linha.versao, 1)
  } finally {
    apagar(casa)
  }
})

test('sem SQLite a reconciliacao nao abre banco, nao trava e nao toca no disco', async () => {
  const { casa, raiz } = casaNova()
  try {
    const caminho = escreverMd(raiz, P, 'a.md', 'a\n')
    const resultado = await reconciliar(casa, raiz, { env: { ...process.env, OMNI_CASA_SEM_SQLITE: '1' } })
    assert.deepEqual(resultado, { resultado: 'sem-banco', contagens: contagens({}) })
    assert.deepEqual(readdirSync(casa), ['percepcao', 'projetos'], 'só o registro da fixture e a pasta de projetos')
    assert.ok(intocado(caminho))
  } finally {
    apagar(casa)
  }
})

test('banco ilegivel degrada sem vazar texto de memoria e sem tocar no disco', async () => {
  const { casa, raiz } = casaNova()
  try {
    const caminho = escreverMd(raiz, P, 'a.md', 'frase distintiva da memoria\n')
    mkdirSync(pastaDoBanco(casa), { recursive: true })
    writeFileSync(arquivoDoBanco(casa, 'omni'), 'isto nao e um banco sqlite. '.repeat(100), 'utf8')
    const resultado = await reconciliar(casa, raiz)
    assert.equal(resultado.resultado, 'degradada')
    assert.deepEqual(degradacoes(casa).map((linha) => linha.operacao), ['documentos.banco'])
    assert.doesNotMatch(readFileSync(join(pastaDoBanco(casa), 'degradacoes.jsonl'), 'utf8'), /distintiva/)
    assert.ok(intocado(caminho))
  } finally {
    apagar(casa)
  }
})

test('projecao rele o hash antes de escrever e nao atropela escrita concorrente', () => {
  const { casa, raiz } = casaNova()
  try {
    const caminho = escreverMd(raiz, P, 'a.md', 'concorrente\n')
    const base = { id: idDe(P, 'a.md'), projeto: P, nome: 'a.md', conteudo: 'do banco\n', sha: sha256('do banco\n') }

    assert.deepEqual(projetarDocumentos(raiz, [{ ...base, esperado: sha256('outro texto\n') }], casa), { feitas: [], pulados: 1 })
    assert.equal(readFileSync(caminho, 'utf8'), 'concorrente\n')

    const certa = { ...base, esperado: sha256(readFileSync(caminho)) }
    assert.deepEqual(projetarDocumentos(raiz, [certa], casa), { feitas: [certa], pulados: 0 })
    assert.equal(readFileSync(caminho, 'utf8'), 'do banco\n')

    const nova = { ...base, id: idDe(P, 'nova.md'), nome: 'nova.md', esperado: null }
    assert.deepEqual(projetarDocumentos(raiz, [nova], casa), { feitas: [nova], pulados: 0 })
    assert.equal(readFileSync(caminhoDe(raiz, P, 'nova.md'), 'utf8'), 'do banco\n')
    // Esperava ausência, mas o arquivo apareceu nesse meio-tempo: fica o que está lá.
    assert.deepEqual(projetarDocumentos(raiz, [{ ...nova, conteudo: 'atrasado\n' }], casa), { feitas: [], pulados: 1 })
    assert.equal(readFileSync(caminhoDe(raiz, P, 'nova.md'), 'utf8'), 'do banco\n')

    // Falha de disco vira degradação anotada e pulo, nunca exceção.
    mkdirSync(caminhoDe(raiz, P, 'pasta.md'))
    const naPasta = { ...base, id: idDe(P, 'pasta.md'), nome: 'pasta.md', esperado: null }
    assert.deepEqual(projetarDocumentos(raiz, [naPasta], casa), { feitas: [], pulados: 1 })
    assert.deepEqual(degradacoes(casa).map((linha) => linha.operacao), ['documentos.projetar'])
  } finally {
    apagar(casa)
  }
})

test('arquivo que nao e UTF-8 valido fica intocado e nao vira lapide', async () => {
  const { casa, raiz } = casaNova()
  try {
    escreverMd(raiz, P, 'ruim.md', 'valido\n')
    escreverMd(raiz, P, 'bom.md', 'bom\n')
    await reconciliar(casa, raiz)
    const invalido = Buffer.from([0xc3, 0x28])
    const caminho = escreverMd(raiz, P, 'ruim.md', invalido)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1, pulados: 1 }) })
    assert.deepEqual(readFileSync(caminho), invalido)
    const linha = documentos(casa).get(idDe(P, 'ruim.md'))
    assert.equal(linha.conteudo, 'valido\n')
    assert.equal(linha.versao, 1)
    assert.equal(linha.apagado_em, null)
    assert.deepEqual(degradacoes(casa).map((item) => item.operacao), ['documentos.codificacao'])
  } finally {
    apagar(casa)
  }
})

test('pasta com nome de .md fica intocada e nao vira lapide', async () => {
  const { casa, raiz } = casaNova()
  try {
    const caminho = escreverMd(raiz, P, 'x.md', 'x\n')
    await reconciliar(casa, raiz)
    rmSync(caminho)
    mkdirSync(caminho)
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ pulados: 1 }) })
    assert.ok(statSync(caminho).isDirectory())
    assert.equal(documentos(casa).get(idDe(P, 'x.md')).apagado_em, null)
  } finally {
    apagar(casa)
  }
})

test('id malformado no banco e ignorado e nada e escrito fora de memory/', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'omni-documentos-md-'))
  registrarProjetos(casa, FIXTURE)
  const area = join(casa, 'area')
  const raiz = join(area, 'projetos')
  try {
    escreverMd(raiz, P, 'a.md', 'a\n')
    await reconciliar(casa, raiz)
    const antes = listarRecursivo(area)
    const malformados = [
      `claude-projects/${P}/memory/a\\..\\..\\..\\..\\fuga.md`,
      'claude-projects/../memory/fuga.md',
      `claude-projects/${P}/memory/sub/fuga.md`,
      `claude-projects/${P}/memoria/fuga.md`,
      `claude-projects/${P}/memory/.oculto.md`,
      `claude-projects/${P}/memory/C:fuga.md`
    ]
    comBancoDaCasa(casa, 'omni', (db) => {
      const inserir = db.prepare(`INSERT INTO documentos (id, formato, conteudo, sha256, bytes, origem_maquina, criado_em, atualizado_em)
        VALUES (?, 'md', 'fuga', ?, 4, 'pc', 't', 't')`)
      for (const id of malformados) inserir.run(id, sha256('fuga'))
    })
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 1, atuais: 1 }) })
    assert.deepEqual(listarRecursivo(area), antes)
  } finally {
    apagar(casa)
  }
})

test('reconciliacao concorrente sai como em-andamento sem abrir o banco', async () => {
  const { casa, raiz } = casaNova()
  try {
    const caminho = escreverMd(raiz, P, 'a.md', 'a\n')
    const trava = await acquireLocalFileLock(join(casa, 'runs', 'documentos-md.lock'), {
      acquisitionTimeoutMs: 1_000, retryDelayMs: 25, staleLockMs: 60_000, heartbeatMs: 5_000
    })
    try {
      assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'em-andamento', contagens: contagens({}) })
      assert.equal(existsSync(pastaDoBanco(casa)), false)
      assert.ok(intocado(caminho))
    } finally {
      await trava.release()
    }
  } finally {
    apagar(casa)
  }
})

test('pasta de projetos ausente ou que nao e pasta nao cria trava nem banco', async () => {
  const { casa, raiz } = casaNova()
  try {
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'sem-projetos', contagens: contagens({}) })
    assert.deepEqual(readdirSync(casa), ['percepcao'], 'só o registro da fixture')
    writeFileSync(raiz, 'arquivo no lugar da pasta')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'sem-projetos', contagens: contagens({}) })
    assert.deepEqual(readdirSync(casa), ['percepcao', 'projetos'])
  } finally {
    apagar(casa)
  }
})

test('raiz padrao: a casa de producao usa ~/.claude/projects e qualquer outra casa usa a propria pasta', async () => {
  const { casa } = casaNova()
  try {
    assert.equal(pastaDeProjetosDoClaude(casa, {}), join(casa, 'claude', 'projects'))
    // Só comparação de caminho: nada aqui lê a pasta real.
    const appdata = resolve('C:/teste/Roaming')
    const real = join(homedir(), '.claude', 'projects')
    assert.equal(pastaDeProjetosDoClaude(join(appdata, 'omni'), { APPDATA: appdata }), real)
    if (process.platform === 'win32') {
      assert.equal(pastaDeProjetosDoClaude(join(appdata.toUpperCase(), 'OMNI'), { APPDATA: appdata }), real)
    }
    assert.equal(pastaDeProjetosDoClaude(join(appdata, 'outra'), { APPDATA: appdata }), join(appdata, 'outra', 'claude', 'projects'))

    escreverMd(join(casa, 'claude', 'projects'), P, 'a.md', 'a\n')
    const resultado = await semRejeitar(reconciliarDocumentosMd(casa))
    assert.deepEqual(resultado, { resultado: 'concluida', contagens: contagens({ lidos: 1, ingeridos: 1 }) })
    assert.deepEqual([...documentos(casa).keys()], [idDe(P, 'a.md')])
  } finally {
    apagar(casa)
  }
})

// ── Cerca (G6 P6) ────────────────────────────────────────────────────────────────────────────────
// Pasta de bancada e de projeto alheio (fora do registro de projetos da casa) nunca entram no banco,
// e o banco nunca escreve nelas; o que o banco já tem delas fica exatamente como está.
const BANCADA = 'D--tmp-bancada-sintetica-1'
const ALHEIO = 'C--fixture-alheio'

function linhasDoDisco(casa) {
  return comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT id, sha256 FROM _documentos_no_disco ORDER BY id').all())
}

test('cerca: pasta registrada reconcilia, inclusive com a unidade em outra caixa', async () => {
  const { casa, raiz } = casaNova()
  try {
    const legitima = escreverMd(raiz, PA, 'a.md', 'a\n')
    // O Claude grava a unidade como veio do cwd (c-- ou C--); no Windows é o mesmo caminho.
    const minuscula = escreverMd(raiz, P.toLowerCase(), 'b.md', 'b\n')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 2, ingeridos: 2 }) })
    assert.deepEqual([...documentos(casa).keys()], [idDe(PA, 'a.md'), idDe(P.toLowerCase(), 'b.md')].sort())
    assert.ok(intocado(legitima) && intocado(minuscula))
    // E o banco que anda continua sendo projetado na pasta registrada.
    avancarBanco(casa, idDe(PA, 'a.md'), 'a2\n')
    assert.deepEqual(await reconciliar(casa, raiz), { resultado: 'concluida', contagens: contagens({ lidos: 2, atuais: 1, projetados: 1 }) })
    assert.equal(readFileSync(legitima, 'utf8'), 'a2\n')
    assert.deepEqual(degradacoes(casa), [])
  } finally {
    apagar(casa)
  }
})

test('cerca: pasta de bancada e de projeto alheio nao entram no banco e ficam registradas', async () => {
  const { casa, raiz } = casaNova()
  try {
    escreverMd(raiz, PA, 'a.md', 'a\n')
    const daBancada = escreverMd(raiz, BANCADA, 'copia.md', 'copia sintetica\n')
    const doAlheio = escreverMd(raiz, ALHEIO, 'nota.md', 'nota sintetica\n')
    // Prefixo não vale: a pasta irmã com nome que começa igual continua fora.
    const irma = escreverMd(raiz, `${PA}-wt`, 'irma.md', 'irma\n')
    assert.deepEqual(await reconciliar(casa, raiz), {
      resultado: 'concluida',
      contagens: contagens({ lidos: 1, ingeridos: 1 }),
      ignoradas: [`${PA}-wt`, ALHEIO, BANCADA].sort()
    })
    assert.deepEqual([...documentos(casa).keys()], [idDe(PA, 'a.md')], 'só a pasta registrada entra no banco')
    assert.deepEqual(linhasDoDisco(casa).map((linha) => linha.id), [idDe(PA, 'a.md')])
    for (const caminho of [daBancada, doAlheio, irma]) assert.ok(intocado(caminho), caminho)
    const [anotada] = degradacoes(casa)
    assert.equal(anotada.operacao, 'documentos.fora-da-cerca')
    assert.equal(anotada.codigo, 'OMNI_DOCUMENTOS_FORA_DA_CERCA')
    assert.match(anotada.erro, /^3 pasta\(s\) de projeto fora do registro/)
    assert.ok(!anotada.erro.includes('sintetica\n'), 'texto de memória não vai para o registro')
  } finally {
    apagar(casa)
  }
})

test('cerca: memoria do projeto A nunca e projetada na pasta de outro projeto', async () => {
  const { casa, raiz } = casaNova()
  try {
    escreverMd(raiz, PA, 'a.md', 'a\n')
    await reconciliar(casa, raiz)
    // B registrado e o alheio existem com memory/ vazio; o banco tem um documento vivo do alheio
    // (o caso de 27/12: entrou antes da cerca). Nada do banco pode cair nessas pastas.
    mkdirSync(join(raiz, PB, 'memory'), { recursive: true })
    mkdirSync(join(raiz, ALHEIO, 'memory'), { recursive: true })
    comBancoDaCasa(casa, 'omni', (db) => {
      db.prepare(`INSERT INTO documentos (id, formato, conteudo, sha256, bytes, origem_maquina, criado_em, atualizado_em)
        VALUES (?, 'md', 'x', ?, 1, 'pc', 't', 't')`).run(idDe(ALHEIO, 'x.md'), sha256('x'))
    })
    avancarBanco(casa, idDe(PA, 'a.md'), 'a2\n')
    rmSync(join(raiz, PA), { recursive: true })
    const resultado = await reconciliar(casa, raiz)
    assert.deepEqual(resultado, { resultado: 'concluida', contagens: contagens({}), ignoradas: [ALHEIO] })
    assert.deepEqual(readdirSync(join(raiz, PB, 'memory')), [], 'nada de A em B')
    assert.deepEqual(readdirSync(join(raiz, ALHEIO, 'memory')), [], 'nada do banco na pasta alheia')
    assert.equal(existsSync(join(raiz, PA)), false, 'projeto apagado inteiro não é recriado')
  } finally {
    apagar(casa)
  }
})

test('cerca: o que o banco ja tem da pasta alheia fica como esta (nada e apagado nem ressuscitado)', async () => {
  const { casa, raiz } = casaNova()
  try {
    // Estado de antes da cerca: o alheio estava no registro e entrou no banco (um vivo, uma lápide).
    escreverMd(raiz, ALHEIO, 'vivo.md', 'vivo\n')
    const lapide = escreverMd(raiz, ALHEIO, 'lapide.md', 'lapide\n')
    registrarProjetos(casa, { ...FIXTURE, alheio: 'C:/fixture/alheio' })
    await reconciliar(casa, raiz)
    rmSync(lapide)
    await reconciliar(casa, raiz)
    const antes = documentos(casa)
    const baseAntes = linhasDoDisco(casa)
    assert.equal(antes.get(idDe(ALHEIO, 'lapide.md')).apagado_em !== null, true)

    // Sai do registro. No disco, o vivo some, a lápide volta e um novo aparece: nada disso pode mexer no banco.
    registrarProjetos(casa, FIXTURE)
    rmSync(join(raiz, ALHEIO, 'memory', 'vivo.md'))
    escreverMd(raiz, ALHEIO, 'lapide.md', 'lapide\n')
    escreverMd(raiz, ALHEIO, 'novo.md', 'novo\n')
    escreverMd(raiz, ALHEIO, 'outro.md', 'outro\n')
    const resultado = await reconciliar(casa, raiz)
    assert.deepEqual(resultado, { resultado: 'concluida', contagens: contagens({}), ignoradas: [ALHEIO] })
    assert.deepEqual(documentos(casa), antes, 'nenhuma lápide, ressurreição ou ingestão na pasta alheia')
    assert.deepEqual(linhasDoDisco(casa), baseAntes, 'a base do merge fica como estava')
    assert.equal(existsSync(join(raiz, ALHEIO, 'memory', 'vivo.md')), false, 'o vivo do banco não é reprojetado')
  } finally {
    apagar(casa)
  }
})

const DESATIVADA = Object.freeze({
  resultado: 'desativada',
  motivo: 'desativada: sem registro de projetos legítimo',
  alternativa: 'a auto-memória do Claude Code segue na pasta nativa dela (<projeto>/memory/), ' +
    'sem cópia no omni.db e sem projeção; o que o banco já tem fica como está',
  contagens: contagens({})
})

// Transcrição sintética do Claude Code: só o cwd importa para a cerca.
function escreverTranscricao(raiz, projeto, cwd) {
  mkdirSync(join(raiz, projeto), { recursive: true })
  writeFileSync(join(raiz, projeto, 'sessao-sintetica.jsonl'),
    `${JSON.stringify({ type: 'summary', summary: 'sem cwd' })}\n${JSON.stringify({ type: 'user', cwd, message: { content: 'x' } })}\n`)
}

test('cerca: slug ambiguo no registro (C:/a_b e C:/a.b viram C--a-b) fica de fora e nada entra', async () => {
  const { casa, raiz } = casaNova()
  try {
    registrarProjetos(casa, { ...FIXTURE, 'ab-sublinhado': 'C:/fixture/a_b', 'ab-ponto': 'C:/fixture/a.b' })
    const AB = 'C--fixture-a-b'
    const ambigua = escreverMd(raiz, AB, 'x.md', 'x\n')
    escreverMd(raiz, PA, 'a.md', 'a\n')
    assert.deepEqual(await reconciliar(casa, raiz), {
      resultado: 'concluida', contagens: contagens({ lidos: 1, ingeridos: 1 }), ambiguas: [AB]
    })
    assert.deepEqual([...documentos(casa).keys()], [idDe(PA, 'a.md')], 'a ambígua não entra; a legítima segue')
    assert.ok(intocado(ambigua))
    const [anotada] = degradacoes(casa)
    assert.equal(anotada.operacao, 'documentos.ambigua')
    assert.equal(anotada.codigo, 'OMNI_DOCUMENTOS_PASTA_AMBIGUA')
    assert.match(anotada.erro, /^1 pasta\(s\) de projeto com slug ambíguo/)
  } finally {
    apagar(casa)
  }
})

test('cerca: transcricao com cwd diferente do caminho registrado (mesmo slug) deixa a pasta de fora', async () => {
  const { casa, raiz } = casaNova()
  try {
    // A pasta tem o slug de C:/fixture/proj-a, mas quem a gerou foi C:\fixture\proj_a: é outra.
    escreverTranscricao(raiz, PA, 'C:\\fixture\\proj_a')
    const alheia = escreverMd(raiz, PA, 'a.md', 'a\n')
    // Positivo: a transcrição de PB mostra o próprio caminho registrado (outra caixa e outra barra).
    escreverTranscricao(raiz, PB, 'c:\\FIXTURE\\proj-b')
    escreverMd(raiz, PB, 'b.md', 'b\n')
    assert.deepEqual(await reconciliar(casa, raiz), {
      resultado: 'concluida', contagens: contagens({ lidos: 1, ingeridos: 1 }), ambiguas: [PA]
    })
    assert.deepEqual([...documentos(casa).keys()], [idDe(PB, 'b.md')])
    assert.ok(intocado(alheia))
    assert.deepEqual(degradacoes(casa).map((linha) => linha.operacao), ['documentos.ambigua'])
  } finally {
    apagar(casa)
  }
})

test('cerca: sem registro em producao a reconciliacao fica desativada, dita, e a memoria legitima do banco fica', async () => {
  const { casa, raiz } = casaNova()
  try {
    const caminho = escreverMd(raiz, PA, 'a.md', 'a\n')
    await reconciliar(casa, raiz)
    avancarBanco(casa, idDe(PA, 'a.md'), 'a2\n')
    const antes = documentos(casa)
    const baseAntes = linhasDoDisco(casa)
    rmSync(join(casa, 'percepcao'), { recursive: true })
    rmSync(caminho)
    assert.deepEqual(await reconciliar(casa, raiz), DESATIVADA)
    assert.deepEqual(documentos(casa), antes, 'nenhuma memória legítima some nem vira lápide')
    assert.deepEqual(linhasDoDisco(casa), baseAntes)
    assert.equal(existsSync(caminho), false, 'nada é projetado de volta')
    const [anotada] = degradacoes(casa)
    assert.equal(anotada.operacao, 'documentos.desativada')
    assert.equal(anotada.codigo, 'OMNI_DOCUMENTOS_DESATIVADA')
    assert.match(anotada.erro, /^desativada: sem registro de projetos legítimo; a auto-memória do Claude Code segue na pasta nativa dela/)
  } finally {
    apagar(casa)
  }
})

test('cerca: sem registro, registro de outra maquina ou registro ilegivel, nenhuma pasta entra', async () => {
  const semRegistro = mkdtempSync(join(tmpdir(), 'omni-documentos-md-'))
  const outraMaquina = mkdtempSync(join(tmpdir(), 'omni-documentos-md-'))
  const ilegivel = mkdtempSync(join(tmpdir(), 'omni-documentos-md-'))
  try {
    registrarProjetos(outraMaquina, FIXTURE, 'outra-maquina-sintetica')
    mkdirSync(join(ilegivel, 'percepcao'), { recursive: true })
    writeFileSync(join(ilegivel, 'percepcao', 'projetos.json'), '{ quebrado')
    for (const casa of [semRegistro, outraMaquina]) {
      const raiz = join(casa, 'projetos')
      const caminho = escreverMd(raiz, PA, 'a.md', 'a\n')
      assert.deepEqual(await reconciliar(casa, raiz), DESATIVADA)
      assert.equal(existsSync(arquivoDoBanco(casa, 'omni')), false, 'desativada não abre o banco')
      assert.ok(intocado(caminho))
    }
    const raiz = join(ilegivel, 'projetos')
    escreverMd(raiz, PA, 'a.md', 'a\n')
    assert.deepEqual(await reconciliar(ilegivel, raiz), { resultado: 'degradada', contagens: contagens({}) })
    assert.equal(existsSync(arquivoDoBanco(ilegivel, 'omni')), false, 'registro ilegível não abre o banco')
    assert.deepEqual(degradacoes(ilegivel).map((linha) => linha.operacao), ['documentos.cerca'])
  } finally {
    for (const casa of [semRegistro, outraMaquina, ilegivel]) apagar(casa)
  }
})
