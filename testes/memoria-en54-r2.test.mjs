// EN5.4 rodada 2 · complexo 04 (memória): escopo de projeto na escrita pelo registro (M5), memória só da
// sessão (M6), memórias pelo nome mapeadas ao ID (M7), resumo seguro (M13), reversão intencional e volta
// de versão arquivada (M4, M23), correção depois de retomada e compactação (M3), projeção derivada e MD
// canônico (M17), contrato do eval A/B (M14) e classificação dos objetivos (M24).
// Casas descartáveis em diretório temporário e fixtures fictícias: os projetos Aurora, Boreal e Atlas, as
// pessoas Ana e Bia, o telefone de DDD 00 e o e-mail de exemplo.com são inventados.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa, pastaDoBanco, sha256 } from '../runtime/casa/banco.mjs'
import { shaDaMemoriaNoBanco } from '../runtime/casa/loja-memoria.mjs'
import { montarContexto } from '../runtime/contexto.mjs'
import { classificarObjetivos } from '../runtime/classificar-objetivos.mjs'
import { avaliarEvalAbDaMemoria, lerContratoEvalAb } from '../runtime/eval-memoria-ab.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import {
  atualizarMemoria,
  caminhoDaMemoria,
  fotografarMemoria,
  lembrarExplicitamente,
  lerMemoria,
  mapearProjetosDaMemoria,
  marcarMemoriaObsoleta,
  prepararMemoria,
  recuperarVersaoArquivada,
  registrarMemoriaAnalisada,
  restaurarMemoria
} from '../runtime/memoria.mjs'
import { chaveDaSessao } from '../runtime/memoria-sessao.mjs'
import { processarExperiencia } from '../runtime/pipeline-memoria.mjs'
import { incluirProjeto, registrarProjeto, registroVazio, resolverProjeto } from '../runtime/percepcao/projetos.mjs'

const AT = '2026-08-25T00:00:00.000Z'

async function casaNova() {
  return mkdtemp(join(tmpdir(), 'omni-en54r2-'))
}

async function apagar(casa) {
  try {
    await rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  } catch {
    // Sobra pasta temporária; a asserção que importa já falou.
  }
}

const noBanco = (casa, uso) => comBancoDaCasa(casa, 'omni', uso)
const linhasDaMemoria = (casa) => noBanco(casa, (db) => db.prepare('SELECT count(*) AS n FROM memorias').get().n)
const corposDoBanco = (casa) => noBanco(casa, (db) => db.prepare('SELECT corpo FROM memorias').all().map((l) => l.corpo).join('\n'))
const entreguesNo = (contexto) => contexto.retrieval.selected.deep.map((entrada) => entrada.id)

function registroDeTeste() {
  let registro = registroVazio()
  registro = incluirProjeto(registro, { nome: 'Projeto Aurora', nomes: ['Aurora'], caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Projetos\\Aurora' }] }, { at: AT }).registro
  registro = incluirProjeto(registro, { nome: 'Projeto Boreal', caminhos: [{ maquina: 'pc-um', caminho: 'C:\\Projetos\\Boreal' }] }, { at: AT }).registro
  return registro
}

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

// --- 04·M5: preferência de projeto fica no projeto ---------------------------------------------------

test('M5: preferencia dita sobre um projeto do registro fica no projeto (S3 invertido) e tem 0 efeito no outro projeto', async () => {
  const casa = await casaNova()
  const registro = registroDeTeste()
  const aurora = resolverProjeto(registro, { nome: 'Projeto Aurora' }).projetoId
  try {
    const r = await processarExperiencia(casa, 'No projeto Aurora, prefiro que os relatórios usem só números absolutos.', { registroProjetos: registro })
    assert.deepEqual(r.memory.scope, { type: 'project', id: aurora }, 'S3: a preferência dita sobre o Aurora não pode ficar global')
    assert.equal(r.memory.projectId, aurora)
    assert.ok(r.memory.validation.reasons.includes('project-scope-from-registry'))
    const pergunta = 'como devo apresentar os números dos relatórios?'
    const noAurora = await montarContexto(casa, { intent: pergunta, projectId: 'C:\\Projetos\\Aurora', registroProjetos: registro })
    const noBoreal = await montarContexto(casa, { intent: pergunta, projectId: 'C:\\Projetos\\Boreal', registroProjetos: registro })
    assert.ok(entreguesNo(noAurora).includes(r.memory.id), 'no próprio projeto ela entra')
    assert.equal(entreguesNo(noBoreal).filter((id) => id === r.memory.id).length, 0, '0 efeito em outro projeto')
  } finally {
    await apagar(casa)
  }
})

test('M5: nome que o registro da a dois projetos fica pendente, sem escolher projeto e sem autoconfirmar', async () => {
  const casa = await casaNova()
  let registro = registroVazio()
  registro = incluirProjeto(registro, { nome: 'Atlas Vendas', nomes: ['Atlas'] }, { at: AT }).registro
  registro = incluirProjeto(registro, { nome: 'Atlas Compras', nomes: ['Atlas'] }, { at: AT }).registro
  try {
    const r = await processarExperiencia(casa, 'No Atlas, prefiro gráficos de barras horizontais nos painéis.', { registroProjetos: registro })
    assert.equal(r.memory.status, 'candidate', 'ambíguo não se autoconfirma')
    assert.deepEqual(r.memory.scope, { type: 'user' }, 'nenhum projeto é escolhido por parecença')
    assert.ok(r.memory.validation.reasons.includes('project-scope-pending'))
  } finally {
    await apagar(casa)
  }
})

test('M5: fato declarado de projeto resolve o nome pelo registro e grava o ID, nunca o nome', async () => {
  const casa = await casaNova()
  const registro = registroDeTeste()
  try {
    const r = await processarExperiencia(casa, 'O banco do Aurora usa postgres na versão 16.', { registroProjetos: registro })
    assert.deepEqual(r.memory.scope, { type: 'project', id: resolverProjeto(registro, { nome: 'Aurora' }).projetoId })
  } finally {
    await apagar(casa)
  }
})

// --- Harness do hook (o mesmo molde de testes/compositor-registro-turno.test.mjs) -------------------

async function comCasaDoHook(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en54r2-hook-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  try {
    return await executar({ raiz, env, casa: env.OMNI_HOME })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await apagar(raiz)
  }
}

const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''

test('M5 no hook: o prompt que cita projeto do registro da casa grava a preferencia com o ID do registro', async () => {
  await comCasaDoHook(async ({ casa, env, raiz }) => {
    const projeto = await registrarProjeto(casa, { nome: 'Projeto Aurora' }, { at: AT })
    const session_id = 'sessao-en54r2-m5'
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'No projeto Aurora, prefiro que os relatórios usem só números absolutos.', cwd: raiz }, env)
    const memoria = await lerMemoria(casa)
    const gravada = [...memoria.confirmed, ...memoria.candidates].find((item) => /números absolutos/.test(item.text))
    assert.ok(gravada, 'a preferência foi gravada pelo hook')
    assert.deepEqual(gravada.scope, { type: 'project', id: projeto.id })
  })
})

// --- 04·M6: preferência só da sessão não persiste ---------------------------------------------------

const FORMAS_DE_SESSAO = [
  'Só nesta sessão, prefiro respostas em inglês.',
  'Por enquanto, prefiro respostas em inglês.',
  'Neste chat, prefiro respostas em inglês.',
  'Até eu avisar, quero que você responda em inglês.',
  'Prefiro respostas em inglês durante esta conversa.'
]

test('M6: com o sinal estruturado de sessao, todas as formas da fixture tem 0 persistencia e a memoria fica so na sessao', async () => {
  const casa = await casaNova()
  try {
    await lembrarExplicitamente(casa, 'O servidor de testes só aceita conexão pela rede interna.')
    const antes = linhasDaMemoria(casa)
    for (const forma of FORMAS_DE_SESSAO) {
      const r = await processarExperiencia(casa, forma, { duracao: 'sessao', sessionId: 'sessao-en54r2-a' })
      assert.equal(r.result, 'session-scoped', forma)
      assert.equal(r.memory, null, forma)
      assert.equal(r.sessionMemories[0].scope.id, chaveDaSessao('sessao-en54r2-a'), forma)
    }
    assert.equal(linhasDaMemoria(casa), antes, '0 linha nova no omni.db')
    const memoria = await lerMemoria(casa)
    assert.equal([...memoria.confirmed, ...memoria.candidates].filter((item) => /ingl[eê]s/i.test(item.text)).length, 0, '0 memória durável')
    assert.equal((await readFile(caminhoDaMemoria(casa), 'utf8')).includes('inglês'), false, 'a projeção não traz a frase da sessão')

    const pergunta = 'em que idioma devo responder?'
    const mesma = await montarContexto(casa, { intent: pergunta, sessionId: 'sessao-en54r2-a' })
    const outra = await montarContexto(casa, { intent: pergunta, sessionId: 'sessao-en54r2-b' })
    assert.ok(entreguesNo(mesma).some((id) => id.startsWith('ses-')), 'a memória da sessão entra no turno da própria sessão')
    assert.equal(entreguesNo(outra).filter((id) => id.startsWith('ses-')).length, 0, 'outra sessão não a vê')
  } finally {
    await apagar(casa)
  }
})

test('M6: a palavra-chave de sessao sem o sinal estruturado tambem fica na sessao quando ha ID de sessao, e nao persiste', async () => {
  const casa = await casaNova()
  try {
    const r = await processarExperiencia(casa, 'Só nesta sessão, prefiro respostas em inglês.', { sessionId: 'sessao-en54r2-c' })
    assert.equal(r.result, 'session-scoped')
    const memoria = await lerMemoria(casa)
    assert.equal(memoria.confirmed.length + memoria.candidates.length, 0)
  } finally {
    await apagar(casa)
  }
})

// --- 04·M7: memórias pelo nome ganham o ID do registro ---------------------------------------------

test('M7: memoria de projeto pelo nome ganha o ID com evidencia; ambiguo e desconhecido ficam pendentes; colisao nao funde; foto antes', async () => {
  const casa = await casaNova()
  let registro = registroDeTeste()
  registro = incluirProjeto(registro, { nome: 'Atlas Vendas', nomes: ['Atlas'] }, { at: AT }).registro
  registro = incluirProjeto(registro, { nome: 'Atlas Compras', nomes: ['Atlas'] }, { at: AT }).registro
  const aurora = resolverProjeto(registro, { nome: 'Aurora' }).projetoId
  const boreal = resolverProjeto(registro, { nome: 'Projeto Boreal' }).projetoId
  try {
    const peloNome = await lembrarExplicitamente(casa, 'O deploy do projeto sai às quintas.', 'semantic', { type: 'project', id: 'aurora' })
    const peloCaminho = await lembrarExplicitamente(casa, 'O build do projeto leva dez minutos.', 'semantic', { type: 'project', id: 'C:\\Projetos\\Boreal' })
    const ambigua = await lembrarExplicitamente(casa, 'O painel do projeto é atualizado de hora em hora.', 'semantic', { type: 'project', id: 'atlas' })
    const desconhecida = await lembrarExplicitamente(casa, 'O projeto usa planilhas compartilhadas.', 'semantic', { type: 'project', id: 'zephyr' })
    const jaComId = await lembrarExplicitamente(casa, 'A revisão do projeto é na sexta.', 'semantic', { type: 'project', id: aurora })
    const colide = await lembrarExplicitamente(casa, 'A revisão do projeto é na sexta.', 'semantic', { type: 'project', id: 'Projeto Aurora' })

    const simulado = await mapearProjetosDaMemoria(casa, registro)
    assert.equal(simulado.result, 'dry-run')
    assert.equal(simulado.backup, null)
    assert.deepEqual((await lerMemoria(casa)).confirmed.find((m) => m.id === peloNome.memory.id).scope, { type: 'project', id: 'aurora' }, 'sem aplicar nada muda')

    const aplicado = await mapearProjetosDaMemoria(casa, registro, { aplicar: true })
    assert.equal(aplicado.result, 'mapped')
    assert.deepEqual(aplicado.mapeadas.map((m) => [m.id, m.para, m.via]).sort(), [
      [peloNome.memory.id, aurora, 'nome'],
      [peloCaminho.memory.id, boreal, 'caminho-exato']
    ].sort())
    const pendentes = Object.fromEntries(aplicado.pendentes.map((p) => [p.id, p.estado]))
    assert.deepEqual(pendentes, {
      [ambigua.memory.id]: 'ambiguo-pendente',
      [desconhecida.memory.id]: 'desconhecido-pendente',
      [colide.memory.id]: 'colisao'
    })
    assert.equal(typeof aplicado.backup, 'string', 'a foto do banco sai antes de aplicar')
    assert.match(aplicado.backup, /antes-do-mapeamento-de-projetos\.db$/)
    const recibo = JSON.parse(await readFile(join(pastaDoBanco(casa), 'backups-memoria', `${aplicado.backup}.recibo.json`), 'utf8'))
    assert.equal(recibo.metodo, 'sqlite-vacuum-into')

    const depois = await lerMemoria(casa)
    const mapeada = depois.confirmed.find((m) => m.id === peloNome.memory.id)
    assert.deepEqual(mapeada.scope, { type: 'project', id: aurora })
    assert.equal(mapeada.projectId, aurora)
    assert.ok(mapeada.evidence.some((e) => e.kind === 'project-id-mapping' && e.reference === 'nome:aurora'), 'a evidência diz como foi resolvido')
    assert.deepEqual(depois.confirmed.find((m) => m.id === ambigua.memory.id).scope, { type: 'project', id: 'atlas' }, 'ambígua fica sem ID')
    assert.deepEqual(depois.confirmed.find((m) => m.id === colide.memory.id).scope, { type: 'project', id: 'Projeto Aurora' }, 'colisão não funde')
    assert.ok(depois.confirmed.find((m) => m.id === jaComId.memory.id), 'a que já tinha o ID segue intacta')
    assert.equal(depois.confirmed.length, 6, '0 fusão')

    const contexto = await montarContexto(casa, { intent: 'quando sai o deploy do projeto?', projectId: 'C:\\Projetos\\Aurora', registroProjetos: registro })
    assert.ok(entreguesNo(contexto).includes(peloNome.memory.id), 'a memória que era inalcançável pelo nome agora entra no projeto')
  } finally {
    await apagar(casa)
  }
})

test('M7: sem a foto do banco, o mapeamento nao muda nada', async () => {
  const casa = await casaNova()
  const registro = registroDeTeste()
  try {
    const peloNome = await lembrarExplicitamente(casa, 'O deploy do projeto sai às quintas.', 'semantic', { type: 'project', id: 'aurora' })
    await mkdir(pastaDoBanco(casa), { recursive: true })
    await writeFile(join(pastaDoBanco(casa), 'backups-memoria'), 'não é pasta', 'utf8')
    await assert.rejects(() => mapearProjetosDaMemoria(casa, registro, { aplicar: true }))
    const depois = await lerMemoria(casa)
    assert.deepEqual(depois.confirmed.find((m) => m.id === peloNome.memory.id).scope, { type: 'project', id: 'aurora' })
  } finally {
    await apagar(casa)
  }
})

// --- 04·M13: zero segredo; resumo seguro no lugar da conversa crua ---------------------------------

test('M13: conversa crua vira resumo e dado pessoal vira marcador; o texto cru nao chega ao banco nem a projecao', async () => {
  const casa = await casaNova()
  try {
    const conversa = 'Ana: bom dia, consegue revisar o relatório?\nBia: consigo depois do almoço\nAna: ótimo, prefiro até as 15h\nBia: combinado'
    const resumida = await lembrarExplicitamente(casa, conversa)
    assert.match(resumida.memory.text, /^Resumo de conversa \(4 falas, 2 participantes\): /)
    assert.ok(resumida.memory.validation.reasons.includes('raw-conversation-summarized'))
    const pessoal = await lembrarExplicitamente(casa, 'Para urgências, prefiro ligação no (00) 91234-5678 ou e-mail para fulano.teste@exemplo.com.')
    assert.equal(pessoal.memory.text, 'Para urgências, prefiro ligação no [telefone] ou e-mail para [e-mail].')
    assert.ok(pessoal.memory.validation.reasons.includes('personal-data-redacted'))
    const segredo = await lembrarExplicitamente(casa, 'a senha do painel é Xk29fjslQpw01zz')
    assert.equal(segredo.result, 'refused', 'o segredo continua recusado')
    for (const onde of [corposDoBanco(casa), await readFile(caminhoDaMemoria(casa), 'utf8')]) {
      for (const cru of ['Bia', 'combinado', '91234-5678', 'fulano.teste', 'Xk29fjslQpw01zz']) assert.equal(onde.includes(cru), false, `vazou: ${cru}`)
    }
  } finally {
    await apagar(casa)
  }
})

test('M13: lista de itens com dois-pontos nao e conversa e fica como esta', async () => {
  const casa = await casaNova()
  try {
    const lista = 'Passo 1: abrir o painel\nPasso 2: exportar a planilha\nPasso 3: enviar ao time'
    const r = await lembrarExplicitamente(casa, lista, 'procedural')
    assert.equal(r.memory.text, lista)
  } finally {
    await apagar(casa)
  }
})

// --- 04·M4 e M23: reversão intencional e volta de versão arquivada ---------------------------------

async function tresVersoes(casa) {
  const v1 = await lembrarExplicitamente(casa, 'Os relatórios de vendas saem às segundas.', 'semantic')
  const v2 = await atualizarMemoria(casa, v1.memory.id, 'Os relatórios de vendas saem às sextas.')
  const arquivo = (await lerMemoria(casa)).archive.find((r) => r.memoryId === v1.memory.id)
  return { v1: v1.memory, v2: v2.memory, arquivo }
}

test('M4/M23: a versao arquivada volta de proposito com vinculo e historico de 3 versoes; a frase da anterior vira conflito', async () => {
  const casa = await casaNova()
  try {
    const { v1, v2, arquivo } = await tresVersoes(casa)
    const r = await recuperarVersaoArquivada(casa, arquivo.id)
    assert.equal(r.result, 'restored')
    assert.equal(r.memory.text, v1.text)
    assert.equal(r.memory.unitId, v1.unitId, 'a mesma unidade')
    assert.equal(r.memory.version, 3, 'histórico com 3 versões')
    assert.equal(r.memory.supersedes, v2.id, 'vínculo com a vigente que ela substitui')
    assert.equal(r.memory.restoredFrom, arquivo.id, 'vínculo com o registro do arquivo')
    const memoria = await lerMemoria(casa)
    assert.deepEqual(memoria.confirmed.filter((m) => m.unitId === v1.unitId).map((m) => m.id), [r.memory.id], 'uma vigente só na unidade')
    assert.deepEqual(memoria.archive.filter((a) => a.snapshot.unitId === v1.unitId).map((a) => [a.memoryId, a.action]), [[v1.id, 'updated'], [v2.id, 'updated']])
    const volta = await registrarMemoriaAnalisada(casa, analise(v2.text, { type: 'semantic' }))
    assert.equal(volta.result, 'conflict', 'a frase da versão anterior vira conflito')
    assert.equal(volta.currentId, r.memory.id)
    const contexto = await montarContexto(casa, { intent: 'quando saem os relatórios de vendas?' })
    assert.ok(entreguesNo(contexto).includes(r.memory.id))
    assert.equal(entreguesNo(contexto).includes(volta.memory.id), false)
  } finally {
    await apagar(casa)
  }
})

test('M4: a frase antiga que tinha virado conflito e consolidada na versao restaurada', async () => {
  const casa = await casaNova()
  try {
    const { v1, arquivo } = await tresVersoes(casa)
    const conflito = await registrarMemoriaAnalisada(casa, analise(v1.text, { type: 'semantic' }))
    assert.equal(conflito.result, 'conflict')
    const r = await recuperarVersaoArquivada(casa, arquivo.id)
    assert.deepEqual(r.consolidated, [conflito.memory.id])
    const memoria = await lerMemoria(casa)
    assert.equal(memoria.candidates.filter((m) => m.conflict).length, 0, 'o conflito não fica pendurado')
    const depois = await registrarMemoriaAnalisada(casa, analise(v1.text, { type: 'semantic' }))
    assert.notEqual(depois.result, 'conflict', 'a frase restaurada voltou a ser a vigente')
  } finally {
    await apagar(casa)
  }
})

test('M23: lapide intencional (obsoleta e descartada) nao volta nem de proposito', async () => {
  const casa = await casaNova()
  try {
    const alvo = await lembrarExplicitamente(casa, 'O fornecedor antigo atende pelo portal legado.')
    await marcarMemoriaObsoleta(casa, alvo.memory.id, 'pedido de privacidade do dono')
    const lapide = (await lerMemoria(casa)).archive.find((r) => r.memoryId === alvo.memory.id)
    await assert.rejects(() => recuperarVersaoArquivada(casa, lapide.id), (erro) => erro.code === 'OMNI_MEMORIA_LAPIDE_INTENCIONAL')
    const memoria = await lerMemoria(casa)
    assert.equal([...memoria.confirmed, ...memoria.candidates].some((m) => m.text === alvo.memory.text), false)
  } finally {
    await apagar(casa)
  }
})

// --- 04·M3: correção sobrevive à retomada e à compactação ------------------------------------------

test('M3: depois da compactacao e da retomada, a correcao vigente vem do banco pelo ID e a antiga nao entra', async () => {
  await comCasaDoHook(async ({ casa, env, raiz }) => {
    const session_id = 'sessao-en54r2-m3'
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    const v1 = await lembrarExplicitamente(casa, 'Os relatórios de vendas saem às segundas.', 'semantic')
    const v2 = await atualizarMemoria(casa, v1.memory.id, 'Os relatórios de vendas saem às sextas.')
    const loja = await import('../runtime/casa/loja-registro-turno.mjs')
    for (const source of ['compact', 'resume']) {
      await tratarHook({ hook_event_name: 'SessionStart', session_id, source, cwd: raiz }, env)
      const texto = contextoDe(await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'quando saem os relatórios de vendas?', cwd: raiz }, env))
      assert.ok(texto.includes(v2.memory.text), `${source}: a correção vigente entra`)
      assert.equal(texto.includes(v1.memory.text), false, `${source}: a versão antiga não entra`)
      const ultimo = (await loja.listarRegistrosTurno(casa, env)).at(-1)
      const ids = ultimo.injetados.filter((i) => i.tipo === 'memoria').map((i) => i.id)
      assert.ok(ids.includes(v2.memory.id), `${source}: o registro do turno traz o ID da vigente`)
      assert.equal(ids.includes(v1.memory.id), false, `${source}: e não o da antiga`)
    }
  })
})

// --- 04·M17: projeção derivada segue o banco; MD canônico intocado ---------------------------------

test('M17: a projecao segue o banco a cada escrita, a divergencia fica registrada e o MD canonico nao e tocado', async () => {
  const casa = await casaNova()
  const mdDoClaude = join(casa, 'claude', 'projects', 'projeto-x', 'memory', 'MEMORY.md')
  const mdDoProjeto = join(casa, 'repo', 'docs', 'CANONICO.md')
  try {
    for (const md of [mdDoClaude, mdDoProjeto]) {
      await mkdir(join(md, '..'), { recursive: true })
      await writeFile(md, '# Canônico\r\n\r\n- Os relatórios de vendas saem às segundas.\r\n', 'utf8')
    }
    const foto = async () => Promise.all([mdDoClaude, mdDoProjeto].map(async (md) => `${sha256(await readFile(md, 'utf8'))}:${(await stat(md)).mtimeMs}`))
    const antes = await foto()
    const segueOBanco = async (rotulo) => assert.equal(sha256(await readFile(caminhoDaMemoria(casa), 'utf8')), noBanco(casa, shaDaMemoriaNoBanco), rotulo)

    const v1 = await lembrarExplicitamente(casa, 'Os relatórios de vendas saem às segundas.')
    await segueOBanco('lembrar')
    await atualizarMemoria(casa, v1.memory.id, 'Os relatórios de vendas saem às sextas.')
    await segueOBanco('atualizar')
    const arquivo = (await lerMemoria(casa)).archive.find((r) => r.memoryId === v1.memory.id)
    await recuperarVersaoArquivada(casa, arquivo.id)
    await segueOBanco('recuperar')
    const pacote = fotografarMemoria(casa, { motivo: 'teste-m17' })
    const editado = JSON.parse(await readFile(caminhoDaMemoria(casa), 'utf8'))
    editado.store.updatedAt = new Date(Date.now() + 60_000).toISOString()
    editado.confirmed[0].text = 'Os relatórios de vendas saem às quartas.'
    editado.confirmed[0].updatedAt = new Date(Date.now() + 60_000).toISOString()
    await writeFile(caminhoDaMemoria(casa), JSON.stringify(editado, null, 2), 'utf8')
    const lida = await prepararMemoria(casa)
    assert.ok(lida.reconciliation, 'a divergência da projeção foi comparada registro a registro')
    const mescla = noBanco(casa, (db) => JSON.parse(db.prepare("SELECT contagens FROM _importacoes WHERE tipo = 'memoria' ORDER BY id DESC LIMIT 1").get().contagens).mescla)
    assert.ok(mescla, 'a divergência fica registrada na importação')
    await segueOBanco('mescla')
    await restaurarMemoria(casa, pacote.arquivo)
    await segueOBanco('restaurar')
    assert.deepEqual(await foto(), antes, 'o MD canônico não foi tocado pela memória')
    const daPasta = await readdir(join(casa, 'claude', 'projects', 'projeto-x', 'memory'))
    assert.deepEqual(daPasta, ['MEMORY.md'], 'nenhum arquivo novo ao lado do MD')
  } finally {
    await apagar(casa)
  }
})

// --- 04·M14: contrato do eval A/B com e sem memória (sem motor novo) -------------------------------

function rodadas({ casos = lerContratoEvalAb().casosObrigatorios, repeticoes = 5, com = () => true, sem = () => false, modeloSem = 'modelo-x' } = {}) {
  const lista = []
  for (const caso of casos) {
    for (let i = 0; i < repeticoes; i += 1) {
      const resultados = (acerto) => ({ recall: acerto, respostaCorreta: acerto, abstencaoComMemoriaIncompleta: true, erro: !acerto, retrabalho: !acerto, naoRegressao: true })
      lista.push({ braco: 'com-memoria', caso, fixture: `fx-${caso}`, modelo: 'modelo-x', condicoes: 'temp-0', resultados: resultados(com(i)) })
      lista.push({ braco: 'sem-memoria', caso, fixture: `fx-${caso}`, modelo: modeloSem, condicoes: 'temp-0', resultados: resultados(sem(i)) })
    }
  }
  return lista
}

test('M14: o A/B so vale com as mesmas fixtures, modelo e condicoes e os tres casos obrigatorios', () => {
  assert.equal(avaliarEvalAbDaMemoria(rodadas({ modeloSem: 'modelo-y' })).estado, 'invalido')
  assert.equal(avaliarEvalAbDaMemoria(rodadas({ casos: ['atualizacao', 'reversao'] })).estado, 'incompleto')
  const valido = avaliarEvalAbDaMemoria(rodadas())
  assert.equal(valido.estado, 'valido')
  assert.equal(valido.efeitos.recall.veredito, 'efeito')
})

test('M14: com repeticoes insuficientes nada se afirma; diferenca dentro do ruido nao vira efeito; 0 erro nunca vira ausencia de erro', () => {
  const poucas = avaliarEvalAbDaMemoria(rodadas({ repeticoes: 2 }))
  assert.equal(poucas.estado, 'inconclusivo')
  assert.deepEqual(poucas.efeitos, {}, 'sem repetições suficientes, nenhum efeito afirmado')
  const ruido = avaliarEvalAbDaMemoria(rodadas({ com: (i) => i % 2 === 0, sem: (i) => i % 2 === 1 }))
  assert.equal(ruido.estado, 'valido')
  assert.equal(ruido.efeitos.respostaCorreta.diferenca, 0.2, 'há diferença entre os braços (9/15 contra 6/15)')
  assert.equal(ruido.efeitos.respostaCorreta.veredito, 'ruido', 'diferença dentro de 2 erros padrão não vira efeito')
  const semErro = avaliarEvalAbDaMemoria(rodadas())
  assert.equal(semErro.erro.observados, 0)
  assert.equal(semErro.erro.limiteSuperior95, 3 / 15)
  assert.equal(semErro.erro.ausenciaAfirmada, false)
})

// --- 04·M24: classificação dos objetivos, sem migrar e sem cópia dupla -----------------------------

test('M24: objetivo ligado a missao e estado vivo; declarado pelo dono e meta duravel; o resto fica com o dono; texto igual nao decide', () => {
  const objetivo = (id, text, kind) => ({ id, type: 'objective', text, evidence: [{ kind, recordedAt: AT }] })
  const memorias = [
    objetivo('mem-a', 'Publicar o painel de vendas do Aurora.', 'observed-user-signal'),
    objetivo('mem-b', 'Aprender a modelar dados em estrela.', 'explicit-request'),
    objetivo('mem-c', 'Migrar as planilhas do Boreal.', 'observed-user-signal'),
    objetivo('mem-d', 'Revisar o funil do trimestre.', 'observed-user-signal'),
    { id: 'mem-e', type: 'preference', text: 'Prefiro gráficos de barras.', evidence: [] }
  ]
  const missoes = [
    { id: 'mis-1', objective: 'Painel de vendas', payload: { memoryId: 'mem-a' } },
    { id: 'mis-2', objective: 'migrar as planilhas do boreal.', payload: {} }
  ]
  const copia = structuredClone(memorias)
  const r = classificarObjetivos(memorias, missoes)
  assert.deepEqual(memorias, copia, 'classificar não muda a memória')
  assert.equal(r.migracao, 'nenhuma-antes-do-05')
  assert.equal(r.total, 4, 'só objetivos, cada um uma vez')
  const por = Object.fromEntries(r.itens.map((item) => [item.id, item]))
  assert.equal(por['mem-a'].classe, 'estado-vivo')
  assert.deepEqual(por['mem-a'].evidencia.missoes, ['mis-1'])
  assert.equal(por['mem-b'].classe, 'meta-duravel')
  assert.equal(por['mem-c'].classe, 'pendente-decisao-do-dono', 'texto idêntico não decide sozinho')
  assert.equal(por['mem-c'].evidencia.sugestao, 'estado-vivo')
  assert.equal(por['mem-d'].classe, 'pendente-decisao-do-dono')
  assert.equal(new Set(r.itens.map((item) => item.id)).size, r.itens.length, '0 cópia em duplicidade no plano')
  assert.equal(r.itens.filter((item) => item.copiaEmDuplicidade).every((item) => item.acao === 'retirar-da-memoria-depois-do-05'), true)
})
