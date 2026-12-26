// EN5.4 · complexo 04 (memória): ID de unidade, versão e ocorrência; filtros antes do ranking; frequência por
// injeção não pesa; JSON externo em quarentena; backup pela API do SQLite com recibo de hash e restauração.
// Casas descartáveis em diretório temporário e fixtures fictícias (o projeto "Aurora" e os relatórios são
// inventados). Cada caso separa o que ficou no banco (escrita) do que chegou ao turno (entrega).
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { arquivoDoBanco, comBancoDaCasa, pastaDoBanco, sha256 } from '../runtime/casa/banco.mjs'
import { shaDaMemoriaNoBanco } from '../runtime/casa/loja-memoria.mjs'
import { lerSeExistir } from '../runtime/casa/projecao.mjs'
import { montarContexto } from '../runtime/contexto.mjs'
import {
  atualizarMemoria,
  caminhoDaMemoria,
  fotografarMemoria,
  lembrarExplicitamente,
  lerMemoria,
  marcarMemoriaObsoleta,
  prepararMemoria,
  registrarMemoriaAnalisada,
  restaurarMemoria
} from '../runtime/memoria.mjs'
import { idDeOcorrenciaDoPrompt, processarExperiencia } from '../runtime/pipeline-memoria.mjs'
import { incluirProjeto, registroVazio, resolverProjeto } from '../runtime/percepcao/projetos.mjs'
import { ranquearMemorias } from '../runtime/recuperacao.mjs'

const NOW = Date.parse('2026-08-25T12:00:00.000Z')

async function casaNova() {
  return mkdtemp(join(tmpdir(), 'omni-en54-'))
}

async function apagar(casa) {
  try {
    await rm(casa, { recursive: true, force: true })
  } catch {
    // Sobra pasta temporária; a asserção que importa já falou.
  }
}

async function semear(casa, ...fatos) {
  for (const fato of fatos) await lembrarExplicitamente(casa, fato)
  await lerMemoria(casa)
}

const noBanco = (casa, uso) => comBancoDaCasa(casa, 'omni', uso)
const lerArquivo = (casa) => readFile(caminhoDaMemoria(casa), 'utf8')
const textos = (lista) => lista.map((item) => item.text)
const lapidesConfirmadas = (casa) => noBanco(casa, (db) =>
  db.prepare("SELECT count(*) AS n FROM memorias WHERE raia = 'confirmed' AND apagado_em IS NOT NULL").get().n)
const quarentenas = async (casa) =>
  (await readdir(dirname(caminhoDaMemoria(casa)))).filter((nome) => nome.startsWith('memory.json.quarentena.'))
const degradacoes = (casa) => {
  const texto = lerSeExistir(join(pastaDoBanco(casa), 'degradacoes.jsonl'))
  return texto === null ? [] : texto.trim().split('\n').map((linha) => JSON.parse(linha))
}
const ultimaImportacao = (casa, tipo) => noBanco(casa, (db) => {
  const linha = db.prepare('SELECT fonte, fonte_sha256, contagens FROM _importacoes WHERE tipo = ? ORDER BY id DESC LIMIT 1').get(tipo)
  return linha ? { ...linha, contagens: JSON.parse(linha.contagens) } : null
})

function analise(text, overrides = {}) {
  return {
    text,
    type: 'preference',
    scope: { type: 'user' },
    source: 'user-prompt-pipeline-v2',
    confidence: 0.9,
    importance: 0.75,
    autoConfirm: false,
    evidenceKind: 'observed-user-signal',
    validationReasons: ['persistent-language-signal'],
    ...overrides
  }
}

function memoria(id, text, overrides = {}) {
  return {
    id,
    type: 'semantic',
    scope: { type: 'user' },
    projectId: null,
    text,
    source: 'explicit-plugin-command',
    status: 'confirmed',
    confidence: 0.8,
    importance: 0.6,
    occurrences: 1,
    usageCount: 0,
    validation: { status: 'confirmed', reasons: [] },
    createdAt: '2026-08-24T12:00:00.000Z',
    updatedAt: '2026-08-24T12:00:00.000Z',
    lastValidatedAt: '2026-08-24T12:00:00.000Z',
    expiresAt: null,
    ...overrides
  }
}

// --- 04·M1: ocorrência, unidade e versão ---------------------------------------------------------

test('M1: o ID de ocorrência e o mesmo para o hook e para a varredura, e nulo sem sessao', () => {
  const prompt = 'Gosto de revisar os relatórios de vendas na segunda-feira de manhã.'
  assert.equal(idDeOcorrenciaDoPrompt('sessao-1', prompt), idDeOcorrenciaDoPrompt('sessao-1', `  ${prompt}\n`))
  assert.notEqual(idDeOcorrenciaDoPrompt('sessao-1', prompt), idDeOcorrenciaDoPrompt('sessao-2', prompt))
  assert.match(idDeOcorrenciaDoPrompt('sessao-1', prompt), /^occ-[0-9a-f]{32}$/)
  assert.equal(idDeOcorrenciaDoPrompt('', prompt), null)
  assert.equal(idDeOcorrenciaDoPrompt(undefined, prompt), null)
})

test('M1: reenvio do mesmo evento e idempotente; ocorrencia independente reforca e confirma a preferencia', async () => {
  const casa = await casaNova()
  const frase = 'Gosto de revisar os relatórios de vendas na segunda-feira de manhã.'
  try {
    const primeira = await processarExperiencia(casa, frase, { occurrenceId: 'occ-evento-1' })
    assert.equal(primeira.result, 'candidate')
    const reenvio = await processarExperiencia(casa, frase, { occurrenceId: 'occ-evento-1' })
    assert.equal(reenvio.result, 'already-recorded', 'o mesmo evento reenviado não conta como segunda ocorrência')
    let memoriaLida = await lerMemoria(casa)
    assert.equal(memoriaLida.confirmed.length, 0)
    assert.equal(memoriaLida.candidates[0].occurrences, 1)
    assert.equal(memoriaLida.candidates[0].evidence.length, 1)
    assert.equal(memoriaLida.candidates[0].evidence[0].occurrence, 'occ-evento-1')

    const independente = await processarExperiencia(casa, frase, { occurrenceId: 'occ-evento-2' })
    assert.equal(independente.result, 'confirmed')
    memoriaLida = await lerMemoria(casa)
    assert.equal(memoriaLida.confirmed.length, 1)
    assert.equal(memoriaLida.confirmed[0].occurrences, 2)
    assert.match(memoriaLida.confirmed[0].unitId, /^unit-/)
    assert.equal(memoriaLida.confirmed[0].version, 1)
  } finally {
    await apagar(casa)
  }
})

test('M1: fato e procedimento repetidos por ocorrencias independentes nao se confirmam por contagem', async () => {
  const casa = await casaNova()
  try {
    for (const [tipo, frase] of [
      ['semantic', 'Descobri que o painel de vendas fecha às 18h.'],
      ['procedural', 'Sempre que o relatório atrasar, reprocesse o lote da madrugada.']
    ]) {
      await registrarMemoriaAnalisada(casa, analise(frase, { type: tipo, occurrenceId: `occ-${tipo}-1` }))
      const segunda = await registrarMemoriaAnalisada(casa, analise(frase, { type: tipo, occurrenceId: `occ-${tipo}-2` }))
      const terceira = await registrarMemoriaAnalisada(casa, analise(frase, { type: tipo, occurrenceId: `occ-${tipo}-3` }))
      assert.equal(segunda.result, 'reinforced', `${tipo}: repetição não prova`)
      assert.equal(terceira.result, 'reinforced', `${tipo}: repetição não prova`)
    }
    const memoriaLida = await lerMemoria(casa)
    assert.equal(memoriaLida.confirmed.length, 0)
    assert.deepEqual(memoriaLida.candidates.map((item) => item.occurrences), [3, 3])
  } finally {
    await apagar(casa)
  }
})

// --- 04·M2, M8, M9: correção vigente, frase antiga vira conflito ----------------------------------

test('M2: correcao seguida da frase antiga 1 e 2 vezes: a correcao segue vigente e a antiga vira conflito', async () => {
  const casa = await casaNova()
  try {
    const original = await lembrarExplicitamente(casa, 'Prefiro tabelas compactas nos relatórios do Aurora.', 'preference')
    const correcao = await atualizarMemoria(casa, original.memory.id, 'Prefiro gráficos compactos nos relatórios do Aurora.')
    assert.equal(correcao.memory.unitId, original.memory.unitId, 'a correção é nova versão da mesma unidade')
    assert.equal(correcao.memory.version, 2)
    assert.equal(correcao.memory.supersedes, original.memory.id)

    const volta1 = await processarExperiencia(casa, 'Prefiro tabelas compactas nos relatórios do Aurora.', { occurrenceId: 'occ-volta-1' })
    const volta2 = await processarExperiencia(casa, 'Prefiro tabelas compactas nos relatórios do Aurora.', { occurrenceId: 'occ-volta-2' })
    const comando = await lembrarExplicitamente(casa, 'Prefiro tabelas compactas nos relatórios do Aurora.', 'preference')
    assert.equal(volta1.result, 'conflict')
    assert.equal(volta2.result, 'conflict')
    assert.equal(comando.result, 'conflict', 'nem o comando explícito repetindo a frase velha reverte; reverter é atualização explícita')

    const memoriaLida = await lerMemoria(casa)
    assert.deepEqual(textos(memoriaLida.confirmed), ['Prefiro gráficos compactos nos relatórios do Aurora.'])
    const [conflito, ...outras] = memoriaLida.candidates
    assert.deepEqual(outras, [])
    assert.equal(conflito.conflict.currentId, correcao.memory.id)
    assert.equal(conflito.conflict.unitId, original.memory.unitId)
    assert.equal(conflito.validation.status, 'pending')
    assert.equal(conflito.occurrences, 3)

    const contexto = await montarContexto(casa, { intent: 'como prefiro os relatórios do Aurora?' })
    const entregues = contexto.retrieval.selected.deep.map((entrada) => entrada.id)
    assert.ok(entregues.includes(correcao.memory.id))
    assert.ok(!entregues.includes(conflito.id))
  } finally {
    await apagar(casa)
  }
})

test('M4 (parte da identidade): reversao intencional e atualizacao explicita; a unidade guarda as 3 versoes', async () => {
  const casa = await casaNova()
  try {
    const v1 = await lembrarExplicitamente(casa, 'Prefiro tabelas compactas nos relatórios do Aurora.', 'preference')
    const v2 = await atualizarMemoria(casa, v1.memory.id, 'Prefiro gráficos compactos nos relatórios do Aurora.')
    const v3 = await atualizarMemoria(casa, v2.memory.id, 'Prefiro tabelas compactas nos relatórios do Aurora.')
    assert.deepEqual([v3.memory.unitId, v3.memory.version, v3.memory.supersedes], [v1.memory.unitId, 3, v2.memory.id])
    const memoriaLida = await lerMemoria(casa)
    assert.deepEqual(textos(memoriaLida.confirmed), ['Prefiro tabelas compactas nos relatórios do Aurora.'])
    const historico = memoriaLida.archive.filter((registro) => registro.action === 'updated')
    assert.deepEqual(historico.map((registro) => [registro.memoryId, registro.replacementId]), [[v1.memory.id, v2.memory.id], [v2.memory.id, v3.memory.id]])
    assert.ok(historico.every((registro) => registro.snapshot.unitId === v1.memory.unitId))
    // a versão 2, agora substituída, também vira conflito se a frase dela voltar
    assert.equal((await processarExperiencia(casa, 'Prefiro gráficos compactos nos relatórios do Aurora.', { occurrenceId: 'occ-v2' })).result, 'conflict')
  } finally {
    await apagar(casa)
  }
})

test('M8: a faixa fixa traz a ultima decisao vigente, nao a ultima repeticao da frase', async () => {
  const direcao = { type: 'preference', confidence: 1 }
  const resultado = await ranquearMemorias([
    memoria('mem-antiga', 'Prefiro respostas longas e detalhadas.', {
      ...direcao, source: 'user-prompt-pipeline-v2',
      createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-09T00:00:00.000Z'
    }),
    memoria('mem-correcao', 'Prefiro respostas curtas e diretas.', {
      ...direcao, source: 'explicit-memory-update',
      createdAt: '2026-08-05T00:00:00.000Z', updatedAt: '2026-08-05T00:00:00.000Z'
    })
  ], { intent: 'me responde sobre o relatório', now: NOW })
  assert.equal(resultado.ranked[0]?.memory.id, 'mem-correcao')
  assert.ok(!resultado.ranked.slice(0, 1).some((entrada) => entrada.memory.id === 'mem-antiga'))
})

test('M9/M10/M11: acesso, vigencia e evidencia filtram antes do ranking; a conflitante sai como conflito', async () => {
  const relevante = 'o painel de vendas usa mapas por região'
  const resultado = await ranquearMemorias([
    memoria('mem-vigente', relevante),
    memoria('mem-conflito', relevante, { conflict: { currentId: 'mem-vigente', reason: 'superseded-version-reappeared', detectedAt: '2026-08-24T12:00:00.000Z' } }),
    memoria('mem-substituida', relevante, { supersededBy: 'mem-vigente' }),
    memoria('mem-nao-verificada', relevante, { validation: { status: 'pending', reasons: ['external-source-unverified'] } }),
    memoria('mem-candidata', relevante, { status: 'candidate' }),
    memoria('mem-irrelevante', 'o café preferido é sem açúcar', { confidence: 1, importance: 1, occurrences: 20 })
  ], { intent: 'mapa do painel de vendas', now: NOW })
  assert.deepEqual(resultado.ranked.map((entrada) => entrada.memory.id), ['mem-vigente'])
  assert.deepEqual(Object.fromEntries(resultado.excluded.map((item) => [item.id, item.reason])), {
    'mem-conflito': 'conflict',
    'mem-substituida': 'superseded',
    'mem-nao-verificada': 'unverified',
    'mem-candidata': 'not-confirmed',
    'mem-irrelevante': 'below-intent-threshold'
  })
  assert.deepEqual(resultado.conflicts, [{ id: 'mem-conflito', currentId: 'mem-vigente' }])
})

test('ranking: frequencia medida por injecao nao pesa; so ocorrencias independentes', async () => {
  const resultado = await ranquearMemorias([
    memoria('mem-a', 'o painel de vendas usa mapas por região', { usageCount: 0 }),
    memoria('mem-b', 'o painel de vendas usa mapas por região', { usageCount: 500 })
  ], { intent: 'mapa do painel de vendas', now: NOW })
  const [a, b] = ['mem-a', 'mem-b'].map((id) => resultado.ranked.find((entrada) => entrada.memory.id === id))
  assert.equal(b.components.frequency, a.components.frequency, 'injeção no prompt não é uso')
  assert.equal(b.score, a.score)
  assert.deepEqual(resultado.ranked.map((entrada) => entrada.memory.id), ['mem-a', 'mem-b'])
})

// --- 04·M10: fonte externa não verificada ---------------------------------------------------------

test('M10: fonte nao verificada nunca confirma; a fonte do dono confirma depois', async () => {
  const casa = await casaNova()
  const frase = 'Prefiro relatórios do Aurora com números absolutos.'
  try {
    const daVarredura = analise(frase, { autoConfirm: true, unverifiedSource: true, source: 'daily-activity-scan-v1', evidenceKind: 'daily-scan-evidence' })
    assert.equal((await registrarMemoriaAnalisada(casa, { ...daVarredura, occurrenceId: 'occ-v1' })).result, 'candidate')
    assert.equal((await registrarMemoriaAnalisada(casa, { ...daVarredura, occurrenceId: 'occ-v2' })).result, 'reinforced')
    let memoriaLida = await lerMemoria(casa)
    assert.equal(memoriaLida.confirmed.length, 0)
    assert.equal(memoriaLida.candidates[0].validation.status, 'pending')
    assert.ok(memoriaLida.candidates[0].validation.reasons.includes('external-source-unverified'))

    const doDono = await registrarMemoriaAnalisada(casa, analise(frase, { autoConfirm: true, evidenceKind: 'owner-declaration', occurrenceId: 'occ-dono' }))
    assert.equal(doDono.result, 'confirmed')
    memoriaLida = await lerMemoria(casa)
    assert.equal(memoriaLida.confirmed.length, 1)
  } finally {
    await apagar(casa)
  }
})

// --- 04·M12: outro projeto negado sem perder o global útil (registro de projetos) -----------------

test('M12: memoria de outro projeto e negada; global relevante entra; outro projeto recuperado = 0', async () => {
  const casa = await casaNova()
  const at = '2026-08-25T00:00:00.000Z'
  let registro = registroVazio()
  registro = incluirProjeto(registro, { nome: 'Projeto Aurora', caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Projetos\\Aurora' }] }, { at }).registro
  registro = incluirProjeto(registro, { nome: 'Projeto Boreal', caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Projetos\\Boreal' }] }, { at }).registro
  const aurora = resolverProjeto(registro, { nome: 'Projeto Aurora' }).projetoId
  const boreal = resolverProjeto(registro, { nome: 'Projeto Boreal' }).projetoId
  try {
    const doAurora = await lembrarExplicitamente(casa, 'O servidor de testes do projeto usa a porta 8080.', 'semantic', { type: 'project', id: aurora })
    const doBoreal = await lembrarExplicitamente(casa, 'O servidor de testes do projeto usa a porta 9090.', 'semantic', { type: 'project', id: boreal })
    const global = await lembrarExplicitamente(casa, 'O servidor de testes só aceita conexão pela rede interna.', 'semantic')
    const contexto = await montarContexto(casa, { intent: 'qual a porta do servidor de testes?', projectId: 'C:\\Projetos\\Aurora', registroProjetos: registro })
    const entregues = contexto.retrieval.selected.deep.map((entrada) => entrada.id)
    assert.ok(entregues.includes(doAurora.memory.id))
    assert.ok(entregues.includes(global.memory.id), 'o global útil continua entrando')
    assert.equal(entregues.filter((id) => id === doBoreal.memory.id).length, 0, 'memória de outro projeto recuperada = 0')
  } finally {
    await apagar(casa)
  }
})

// --- 04·M15: JSON externo em quarentena -----------------------------------------------------------

test('M15: copia legada com registros a menos nao vira lapide; ausencia mantem o registro', async () => {
  const casa = await casaNova()
  try {
    await semear(casa, 'fato A')
    const legada = JSON.stringify(JSON.parse(await lerArquivo(casa)))
    await lembrarExplicitamente(casa, 'fato B')
    await lembrarExplicitamente(casa, 'fato C')
    await lembrarExplicitamente(casa, 'fato D')
    await writeFile(caminhoDaMemoria(casa), legada, 'utf8')

    const lida = await prepararMemoria(casa)
    assert.deepEqual(textos(lida.memory.confirmed), ['fato A', 'fato B', 'fato C', 'fato D'])
    assert.equal(lapidesConfirmadas(casa), 0, '0 lápide por ausência')
    assert.equal(lida.reconciliation.ausentesMantidas, 3)
    assert.equal(sha256(await lerArquivo(casa)), noBanco(casa, shaDaMemoriaNoBanco), 'a projeção volta a seguir o banco')
  } finally {
    await apagar(casa)
  }
})

test('M15: copia divergente que nao parte da versao corrente nao vence em silencio: conflito em quarentena', async () => {
  const casa = await casaNova()
  try {
    await semear(casa, 'fato A')
    const velha = JSON.parse(await lerArquivo(casa))
    await lembrarExplicitamente(casa, 'fato A')
    velha.confirmed.push({ ...structuredClone(velha.confirmed[0]), id: 'mem-novo-na-copia', unitId: 'unit-novo-na-copia', text: 'fato E da cópia' })
    await writeFile(caminhoDaMemoria(casa), JSON.stringify(velha), 'utf8')

    const lida = await prepararMemoria(casa)
    assert.deepEqual(textos(lida.memory.confirmed), ['fato A', 'fato E da cópia'], 'o novo entra; o divergente não troca o do banco')
    assert.equal(lida.memory.confirmed[0].occurrences, 2, 'o banco fica com a versão dele')
    assert.equal(lida.reconciliation.conflitos, 1)
    assert.equal(lida.reconciliation.novas, 1)
    const [arquivoDaQuarentena] = await quarentenas(casa)
    assert.ok(arquivoDaQuarentena, 'a cópia divergente fica guardada ao lado')
    const quarentena = JSON.parse(await readFile(join(dirname(caminhoDaMemoria(casa)), arquivoDaQuarentena), 'utf8'))
    assert.deepEqual(quarentena.registros.map((item) => [item.motivo, item.item.occurrences]), [['conflito', 1]])
    assert.ok(degradacoes(casa).some((linha) => linha.operacao === 'memoria.quarentena'), 'o conflito fica visível')
    assert.equal(ultimaImportacao(casa, 'memoria').contagens.mescla.conflitos, 1)
  } finally {
    await apagar(casa)
  }
})

test('M15: copia antiga editada a mao nao troca o registro do banco, mesmo sem data mais nova', async () => {
  const casa = await casaNova()
  try {
    await semear(casa, 'fato A', 'fato B')
    const antiga = JSON.parse(await lerArquivo(casa))
    await lembrarExplicitamente(casa, 'fato C')
    antiga.confirmed[0].text = 'fato A trocado numa cópia antiga'
    await writeFile(caminhoDaMemoria(casa), JSON.stringify(antiga), 'utf8')

    const lida = await prepararMemoria(casa)
    assert.deepEqual(textos(lida.memory.confirmed), ['fato A', 'fato B', 'fato C'], 'a cópia que não parte da versão corrente não vence')
    assert.equal(lida.reconciliation.conflitos, 1)
    assert.equal(lida.reconciliation.aplicadas, 0)
  } finally {
    await apagar(casa)
  }
})

test('M15: arquivamento feito com o banco fora do ar entra pelo registro de arquivamento, nao pela ausencia', async () => {
  const casa = await casaNova()
  const anterior = process.env.OMNI_CASA_SEM_SQLITE
  try {
    await semear(casa, 'fato A', 'fato B')
    const b = (await lerMemoria(casa)).confirmed[1]
    process.env.OMNI_CASA_SEM_SQLITE = '1'
    try {
      await marcarMemoriaObsoleta(casa, b.id, 'decisão do dono com o banco fora do ar')
    } finally {
      if (anterior === undefined) delete process.env.OMNI_CASA_SEM_SQLITE
      else process.env.OMNI_CASA_SEM_SQLITE = anterior
    }
    const lida = await prepararMemoria(casa)
    assert.deepEqual(textos(lida.memory.confirmed), ['fato A'])
    assert.equal(lida.memory.archive.at(-1).memoryId, b.id)
    assert.equal(lida.reconciliation.retiradas, 1)
    assert.equal(lapidesConfirmadas(casa), 1, 'a lápide vem do arquivamento explícito')
  } finally {
    await apagar(casa)
  }
})

test('M15/M23: lapide intencional nao volta sozinha por copia externa', async () => {
  const casa = await casaNova()
  try {
    await semear(casa, 'fato A', 'fato B')
    const copia = JSON.stringify(JSON.parse(await lerArquivo(casa)))
    const b = (await lerMemoria(casa)).confirmed[1]
    await marcarMemoriaObsoleta(casa, b.id, 'decisão do dono no teste')
    await writeFile(caminhoDaMemoria(casa), copia, 'utf8')

    const lida = await prepararMemoria(casa)
    assert.deepEqual(textos(lida.memory.confirmed), ['fato A'])
    assert.equal(lida.reconciliation.lapidesMantidas, 1)
    assert.equal((await quarentenas(casa)).length, 1)
  } finally {
    await apagar(casa)
  }
})

test('M15/M16: edicao da versao corrente entra com recibo da mescla e foto consistente do banco antes', async () => {
  const casa = await casaNova()
  try {
    await semear(casa, 'fato A')
    const editada = JSON.parse(await lerArquivo(casa))
    editada.confirmed[0].text = 'fato A corrigido à mão'
    await writeFile(caminhoDaMemoria(casa), JSON.stringify(editada), 'utf8')

    const lida = await prepararMemoria(casa)
    assert.deepEqual(textos(lida.memory.confirmed), ['fato A corrigido à mão'])
    assert.equal(lida.reconciliation.aplicadas, 1)
    assert.ok(lida.databaseBackup, 'mudança em registro existente passa antes por backup')
    const foto = join(pastaDoBanco(casa), 'backups-memoria', lida.databaseBackup)
    const bytes = await readFile(foto)
    const recibo = JSON.parse(await readFile(`${foto}.recibo.json`, 'utf8'))
    assert.equal(recibo.sha256, sha256(bytes))
    assert.equal(recibo.metodo, 'sqlite-vacuum-into')
    assert.deepEqual([bytes[18], bytes[19]], [1, 1], 'a foto é um arquivo só, fora do WAL')
  } finally {
    await apagar(casa)
  }
})

// --- 04·M16, M22: restauração pelo pacote consistente ----------------------------------------------

test('M16: restauracao pelo pacote com recibo volta integra; falha no meio nao deixa estado misto', async () => {
  const casa = await casaNova()
  try {
    await semear(casa, 'fato A', 'fato B')
    const pacote = fotografarMemoria(casa, { motivo: 'teste' })
    const a = (await lerMemoria(casa)).confirmed[0]
    await atualizarMemoria(casa, a.id, 'fato A reescrito')
    await lembrarExplicitamente(casa, 'fato C')

    noBanco(casa, (db) => db.exec(`CREATE TRIGGER teste_falha_restauracao BEFORE INSERT ON _importacoes
      WHEN NEW.tipo = 'memoria-restauracao' BEGIN SELECT RAISE(ABORT, 'falha simulada no meio da restauracao'); END`))
    const shaAntes = noBanco(casa, shaDaMemoriaNoBanco)
    const arquivoAntes = await lerArquivo(casa)
    await assert.rejects(restaurarMemoria(casa, pacote.arquivo), /falha simulada/)
    assert.equal(noBanco(casa, shaDaMemoriaNoBanco), shaAntes, 'banco intocado')
    assert.equal(await lerArquivo(casa), arquivoAntes, 'projeção intocada')
    noBanco(casa, (db) => db.exec('DROP TRIGGER teste_falha_restauracao'))

    const restaurada = await restaurarMemoria(casa, pacote.arquivo)
    assert.equal(restaurada.result, 'restored')
    assert.ok(restaurada.backupAntes, 'a restauração tem volta')
    assert.deepEqual(textos((await lerMemoria(casa)).confirmed), ['fato A', 'fato B'])
    assert.equal(sha256(await lerArquivo(casa)), noBanco(casa, shaDaMemoriaNoBanco))
    assert.equal(ultimaImportacao(casa, 'memoria-restauracao').fonte_sha256, pacote.recibo.sha256)
  } finally {
    await apagar(casa)
  }
})

test('M16/M22: pacote adulterado, sem recibo ou copia crua do banco em WAL e recusado sem tocar em nada', async () => {
  const casa = await casaNova()
  try {
    await semear(casa, 'fato A')
    const pacote = fotografarMemoria(casa, { motivo: 'teste' })
    const shaAntes = noBanco(casa, shaDaMemoriaNoBanco)

    // Outro pacote íntegro com o recibo deste: o hash não confere e nada é restaurado.
    await lembrarExplicitamente(casa, 'fato trocado no pacote')
    const outro = fotografarMemoria(casa, { motivo: 'outro' })
    const shaAntesDoAdulterado = noBanco(casa, shaDaMemoriaNoBanco)
    const adulterado = join(casa, 'adulterado.db')
    await copyFile(outro.arquivo, adulterado)
    await writeFile(`${adulterado}.recibo.json`, JSON.stringify({ ...pacote.recibo, arquivo: 'adulterado.db' }), 'utf8')
    await assert.rejects(restaurarMemoria(casa, adulterado), { code: 'OMNI_MEMORIA_PACOTE_HASH' })
    assert.equal(noBanco(casa, shaDaMemoriaNoBanco), shaAntesDoAdulterado)

    const semRecibo = join(casa, 'sem-recibo.db')
    await copyFile(pacote.arquivo, semRecibo)
    await assert.rejects(restaurarMemoria(casa, semRecibo), { code: 'OMNI_MEMORIA_PACOTE_SEM_RECIBO' })

    const cru = join(casa, 'cru.db')
    await copyFile(arquivoDoBanco(casa, 'omni'), cru)
    const bytesCru = await readFile(cru)
    await writeFile(`${cru}.recibo.json`, JSON.stringify({ ...pacote.recibo, arquivo: 'cru.db', sha256: sha256(bytesCru), bytes: bytesCru.length }), 'utf8')
    await assert.rejects(restaurarMemoria(casa, cru), { code: 'OMNI_MEMORIA_COPIA_CRUA' })

    assert.equal(noBanco(casa, shaDaMemoriaNoBanco), shaAntesDoAdulterado)
    assert.notEqual(shaAntes, shaAntesDoAdulterado)
  } finally {
    await apagar(casa)
  }
})
