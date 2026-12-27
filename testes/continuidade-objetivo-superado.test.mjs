// G6 · S3: objetivo inferido superado não vira Objetivo vivo (EN5.5 continuidade).
// Defeito observado na 0.47.0: uma sessão longa, reaberta dias depois, recebia em RELEVANT WORK CONTINUITY
// "Objetivo vivo: <primeiro pedido da sessão, já concluído e de outro assunto>" em todo turno que tinha uma
// palavra em comum com ele. O ciclo grava como objetivo da sessão o PRIMEIRO pedido de trabalho (sem objetivo
// declarado) e não o troca pelos pedidos seguintes (testes/objetivo-sessao.test.mjs: é a identidade da missão e
// fica). O turno, porém, mostrava esse primeiro pedido como objetivo VIVO dias e centenas de pedidos depois.
// Os pedidos daqui são sintéticos, com a forma dos do defeito (longos, de trabalho, com uma palavra em comum).
// Regras provadas aqui, pelo hook (UserPromptSubmit até o texto composto) em casa temporária:
// - objetivo inferido do primeiro pedido, superado por um pedido de trabalho mais novo do dono na mesma sessão,
//   não é Objetivo vivo do turno (nem no turno do pedido novo nem nos seguintes, com a linha no omni.db ou só
//   no ciclo local); a linha durável da missão não muda;
// - objetivo declarado pelo dono ("meu objetivo é...") segue Objetivo vivo depois de outros pedidos;
// - objetivo inferido segue vivo enquanto o dono só consulta ("onde paramos?"), sem pedir outro trabalho;
// - superado o objetivo próprio, o objetivo de outra sessão (a de prova) também não aparece;
// - sem missão em foco nem objetivo válido, o pedido de continuidade recebe "Sem objetivo vivo nesta sessão",
//   sem inventar um objetivo.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { lerCicloOperacional, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { transicionarMissao } from '../runtime/missao-ciclo-de-vida.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import { sincronizarMissoesDuraveis } from '../runtime/sincronizacao-missoes-duraveis.mjs'

const digitalDe = (valor) => createHash('sha256').update(String(valor), 'utf8').digest('hex')
const contextoDe = (saida) => saida?.hookSpecificOutput?.additionalContext ?? ''
const linhaDoObjetivoVivo = (texto) => (texto.match(/Objetivo vivo: "[^"]*"/u) ?? [''])[0]
const SEM_OBJETIVO = /Sem objetivo vivo nesta sessão/u

// Pedidos sintéticos com a forma dos do defeito: o antigo (uma frase longa de trabalho) e o da reabertura
// (várias frases de trabalho), com o "Omni" que os dois têm em comum: uma palavra em comum bastava para o
// compositor mostrar o antigo.
const PEDIDO_ANTIGO = 'enquanto isso mantenha a fila de exportacao parada, eu nao autorizei mudar o formato das planilhas, gere os relatorios que faltarem do Omni na pasta de rascunhos e anexe tudo no chamado aberto, depois feche o chamado'
const VAZOU_ANTIGO = /fila de exportacao parada/u
const PEDIDO_NOVO = 'Omni, atualize o calendario de entregas e confira se os lembretes de cobranca sairam para todos os clientes. Depois revise os contratos marcados em amarelo, registre as pendencias e siga com a proxima fase do cronograma.'
const PEDIDO_DE_PROVA = 'conte de um a tres em voz baixa, repita a contagem mais uma vez e no fim escreva somente: pronto'
const VAZOU_PROVA = /conte de um a tres/u

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-g6-objetivo-superado-'))
  const env = { ...process.env, OMNI_HOME: join(raiz, 'casa'), CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data') }
  delete env.OMNI_CASA_BANCO
  delete env.OMNI_CASA_SEM_SQLITE
  const anteriores = { OMNI_HOME: process.env.OMNI_HOME, CLAUDE_PLUGIN_DATA: process.env.CLAUDE_PLUGIN_DATA, OMNI_CASA_BANCO: process.env.OMNI_CASA_BANCO }
  Object.assign(process.env, { OMNI_HOME: env.OMNI_HOME, CLAUDE_PLUGIN_DATA: env.CLAUDE_PLUGIN_DATA })
  delete process.env.OMNI_CASA_BANCO
  try {
    const cwd = join(raiz, 'Omni')
    await mkdir(cwd, { recursive: true })
    await registrarProjeto(env.OMNI_HOME, { nome: 'Omni', caminhos: [{ maquina: maquinaDoContrato(), caminho: cwd }] })
    return await executar({ env, casa: env.OMNI_HOME, cwd })
  } finally {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

const turno = (env, session_id, cwd, prompt, opcoes) => tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd }, env, opcoes)
const ativar = (env, session_id, cwd) => turno(env, session_id, cwd, '/omni:omni')

// Chamadas que podem lançar viram falha por asserção (regra da mutação: morte por exceção não conta).
async function semLancar(rotulo, executar) {
  try {
    return await executar()
  } catch (erro) {
    assert.fail(`${rotulo} lançou: ${erro?.stack ?? erro}`)
  }
}

async function sessaoDe(casa, session_id) {
  const { sessions } = await lerCicloOperacional(casa)
  return sessions.find((s) => s.sessionFingerprint === digitalDe(session_id)) ?? null
}

const objetivoNoBanco = (casa, id) => comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT objetivo FROM missoes WHERE id = ?').get(id)?.objetivo ?? null, {})
const parar = (casa, sessionId) => semLancar(`Stop de ${sessionId}`, () => observarEvento(casa, { eventType: 'stop', sessionId, summary: 'Resposta concluida (40 caracteres)' }))

// A sessão abre com o pedido antigo (vira o objetivo inferido), responde e para.
async function sessaoComPedidoAntigo({ env, casa, cwd }, sessionId, sincronizar) {
  await ativar(env, sessionId, cwd)
  const primeiro = contextoDe(await turno(env, sessionId, cwd, PEDIDO_ANTIGO))
  await parar(casa, sessionId)
  if (sincronizar) await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
  const sessao = await sessaoDe(casa, sessionId)
  assert.equal(sessao?.objective, PEDIDO_ANTIGO, 'controle: o primeiro pedido virou o objetivo inferido da sessão')
  return { primeiro, sessao }
}

for (const sincronizar of [true, false]) {
  const rotulo = sincronizar ? 'missão no omni.db' : 'só o ciclo local'
  test(`defeito observado (${rotulo}): o primeiro pedido, superado por um pedido de trabalho mais novo do dono, não é Objetivo vivo`, async () => {
    await comCasa(async (ctx) => {
      const { env, casa, cwd } = ctx
      const { sessao } = await sessaoComPedidoAntigo(ctx, 'sessao-principal', sincronizar)
      // Controle: enquanto o dono só consulta, o objetivo inferido é o vivo (ainda é o trabalho em curso).
      const consulta = contextoDe(await turno(env, 'sessao-principal', cwd, 'onde paramos com os relatorios do Omni?'))
      assert.match(linhaDoObjetivoVivo(consulta), VAZOU_ANTIGO, `controle: sem outro pedido de trabalho, o objetivo inferido segue vivo (veio: ${linhaDoObjetivoVivo(consulta) || 'nada'})`)
      await parar(casa, 'sessao-principal')
      // O pedido de trabalho novo do dono, como na reabertura.
      const reabertura = contextoDe(await turno(env, 'sessao-principal', cwd, PEDIDO_NOVO))
      assert.doesNotMatch(linhaDoObjetivoVivo(reabertura), VAZOU_ANTIGO, `o pedido antigo, já superado, virou Objetivo vivo do turno do pedido novo (veio: ${linhaDoObjetivoVivo(reabertura)})`)
      await parar(casa, 'sessao-principal')
      if (sincronizar) await semLancar('sincronização depois do pedido novo', () => sincronizarMissoesDuraveis(casa))
      const seguinte = contextoDe(await turno(env, 'sessao-principal', cwd, 'Omni, onde paramos no objetivo?'))
      assert.doesNotMatch(linhaDoObjetivoVivo(seguinte), VAZOU_ANTIGO, `o pedido antigo, já superado, virou Objetivo vivo do turno seguinte (veio: ${linhaDoObjetivoVivo(seguinte)})`)
      assert.match(seguinte, SEM_OBJETIVO, 'sem objetivo válido, o pedido de continuidade precisa dizer que não há objetivo vivo')
      // Nada é apagado: a missão guarda o primeiro pedido como objetivo (identidade da missão).
      const depois = await sessaoDe(casa, 'sessao-principal')
      assert.equal(depois?.objective, PEDIDO_ANTIGO, 'o objetivo gravado da sessão mudou; a correção é só no que o turno recebe')
      if (sincronizar) assert.equal(objetivoNoBanco(casa, sessao.missionId), PEDIDO_ANTIGO, 'o objetivo da missão no omni.db mudou')
    })
  })
}

test('superado o objetivo próprio, o objetivo de outra sessão do mesmo projeto (a de prova) também não vira Objetivo vivo', async () => {
  await comCasa(async (ctx) => {
    const { env, casa, cwd } = ctx
    await sessaoComPedidoAntigo(ctx, 'sessao-principal', true)
    await ativar(env, 'sessao-de-prova', cwd)
    await turno(env, 'sessao-de-prova', cwd, PEDIDO_DE_PROVA)
    await parar(casa, 'sessao-de-prova')
    await turno(env, 'sessao-principal', cwd, PEDIDO_NOVO)
    await parar(casa, 'sessao-principal')
    await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
    const prova = await sessaoDe(casa, 'sessao-de-prova')
    assert.equal(prova?.objective, PEDIDO_DE_PROVA, 'controle: o pedido de prova é o objetivo da outra sessão, a mais recente da casa')
    for (const pedido of ['Omni, onde paramos no objetivo?', 'consulte projeto-omni: onde paramos no objetivo?']) {
      const texto = contextoDe(await turno(env, 'sessao-principal', cwd, pedido, { contextOnly: true }))
      assert.doesNotMatch(linhaDoObjetivoVivo(texto), VAZOU_ANTIGO, `o pedido antigo virou Objetivo vivo (${pedido}; veio: ${linhaDoObjetivoVivo(texto)})`)
      assert.doesNotMatch(linhaDoObjetivoVivo(texto), VAZOU_PROVA, `o pedido da sessão de prova virou Objetivo vivo da principal (${pedido}; veio: ${linhaDoObjetivoVivo(texto)})`)
      assert.equal(linhaDoObjetivoVivo(texto), '', `nenhum objetivo é vivo na principal (${pedido}; veio: ${linhaDoObjetivoVivo(texto)})`)
    }
  })
})

test('guarda: objetivo declarado pelo dono segue Objetivo vivo depois de outros pedidos de trabalho', async () => {
  await comCasa(async ({ env, casa, cwd }) => {
    await ativar(env, 'sessao-declarada', cwd)
    await turno(env, 'sessao-declarada', cwd, 'Meu objetivo é fechar a entrega OBJ-DECLARADO da etapa seis.')
    await parar(casa, 'sessao-declarada')
    await turno(env, 'sessao-declarada', cwd, 'revise agora o teste do relatório da entrega e rode a bateria')
    await parar(casa, 'sessao-declarada')
    await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
    const texto = contextoDe(await turno(env, 'sessao-declarada', cwd, 'onde paramos no objetivo?'))
    assert.match(linhaDoObjetivoVivo(texto), /OBJ-DECLARADO/u, `o objetivo declarado precisa seguir vivo (veio: ${linhaDoObjetivoVivo(texto) || 'nada'})`)
    assert.doesNotMatch(texto, SEM_OBJETIVO, 'com objetivo vivo, o turno não pode dizer que não há')
  })
})

// A varredura (que leva o ciclo ao omni.db) roda no SessionStart e no Stop; entre uma e outra a linha do banco
// guarda o objetivo e o passo da varredura anterior. A sessão declarou objetivo novo e o turno seguinte ainda
// mostrava o pedido antigo (a linha), com "Passo atual" de horas antes.
test('com missão em foco, o objetivo declarado agora é o Objetivo vivo do turno seguinte, mesmo com a linha do omni.db da varredura anterior', async () => {
  await comCasa(async (ctx) => {
    const { env, casa, cwd } = ctx
    const { sessao } = await sessaoComPedidoAntigo(ctx, 'sessao-principal', true)
    await turno(env, 'sessao-principal', cwd, 'Meu objetivo é prosseguir com a etapa OBJ-FOCO conforme o plano de revisao.')
    await parar(casa, 'sessao-principal')
    assert.equal(objetivoNoBanco(casa, sessao.missionId), PEDIDO_ANTIGO, 'controle: sem varredura, a linha do omni.db ainda guarda o objetivo antigo')
    const texto = contextoDe(await turno(env, 'sessao-principal', cwd, 'analise onde paramos no objetivo?'))
    assert.match(linhaDoObjetivoVivo(texto), /OBJ-FOCO/u, `a missão em foco precisa aparecer com o objetivo declarado agora (veio: ${linhaDoObjetivoVivo(texto) || 'nada'})`)
    assert.doesNotMatch(texto, VAZOU_ANTIGO, 'o objetivo antigo da linha do omni.db entrou no turno')
    assert.match(texto, /Passo atual: "Pedido recebido \(33 caracteres\)"/u, 'o Passo atual precisa ser o pedido deste turno, não o da varredura anterior')
  })
})

// Revisão do G6: a marca de inferido e a de superado não podem sobreviver à escolha explícita do dono. Antes, o
// objetivo A inferido e superado por B continuava "inferido" e "superado" quando o dono o declarava ou o
// retomava com o MESMO texto: a digital era a mesma, então A sumia do turno e o pedido seguinte o superava de
// novo. O pedido longo passa dos 240 caracteres que o ciclo guarda, então a declaração que o repete com "meu
// objetivo" depois do corte grava exatamente o mesmo objetivo.
const PEDIDO_LONGO = 'organize a pasta de relatorios do trimestre por cliente e por mes, gere o indice com os totais de cada cliente, confira se os arquivos antigos do servidor de arquivos foram migrados para a pasta nova e apague as copias duplicadas que sobrarem depois da conferencia completa de todos os clientes'
const OBJETIVO_LONGO = PEDIDO_LONGO.slice(0, 240)
const VAZOU_LONGO = /pasta de relatorios do trimestre/u
const versaoDe = (casa, id) => comBancoDaCasa(casa, 'omni', (db) => db.prepare('SELECT versao FROM missoes WHERE id = ?').get(id)?.versao ?? null, {})

// A inferido, B o supera (controle: A fora do turno).
async function inferidoESuperado({ env, casa, cwd }, sessionId) {
  await ativar(env, sessionId, cwd)
  await turno(env, sessionId, cwd, PEDIDO_LONGO)
  await parar(casa, sessionId)
  await semLancar('sincronização', () => sincronizarMissoesDuraveis(casa))
  const sessao = await sessaoDe(casa, sessionId)
  assert.equal(sessao?.objective, OBJETIVO_LONGO, 'controle: o pedido longo virou o objetivo inferido')
  await turno(env, sessionId, cwd, PEDIDO_NOVO)
  await parar(casa, sessionId)
  const superado = contextoDe(await turno(env, sessionId, cwd, 'onde paramos no objetivo?'))
  assert.doesNotMatch(linhaDoObjetivoVivo(superado), VAZOU_LONGO, `controle: B superou A (veio: ${linhaDoObjetivoVivo(superado)})`)
  return sessao
}

// Depois da escolha explícita do dono, A é o Objetivo vivo e continua vivo depois de outros pedidos de trabalho.
async function aSegueVivo({ env, casa, cwd }, sessionId, rotulo) {
  const logo = contextoDe(await turno(env, sessionId, cwd, 'onde paramos no objetivo?'))
  assert.match(linhaDoObjetivoVivo(logo), VAZOU_LONGO, `${rotulo}: A precisa voltar a ser o Objetivo vivo (veio: ${linhaDoObjetivoVivo(logo) || 'nada'})`)
  await parar(casa, sessionId)
  for (const pedido of ['revise o teste do indice de clientes e rode a bateria inteira', 'ajuste o nome das colunas da planilha de totais e gere de novo']) {
    await turno(env, sessionId, cwd, pedido)
    await parar(casa, sessionId)
  }
  await semLancar('sincronização depois dos outros pedidos', () => sincronizarMissoesDuraveis(casa))
  const depois = contextoDe(await turno(env, sessionId, cwd, 'onde paramos no objetivo?'))
  assert.match(linhaDoObjetivoVivo(depois), VAZOU_LONGO, `${rotulo}: A precisa seguir vivo depois de outros pedidos (veio: ${linhaDoObjetivoVivo(depois) || 'nada'})`)
  assert.doesNotMatch(depois, SEM_OBJETIVO, `${rotulo}: com A vivo, o turno não pode dizer que não há objetivo`)
  assert.equal((await sessaoDe(casa, sessionId))?.objective, OBJETIVO_LONGO, `${rotulo}: o objetivo gravado mudou`)
}

test('regressão: A inferido, B o supera, o dono declara A literalmente: A volta a ser o Objetivo vivo e continua vivo depois de outros pedidos', async () => {
  await comCasa(async (ctx) => {
    await inferidoESuperado(ctx, 'sessao-declara')
    await turno(ctx.env, 'sessao-declara', ctx.cwd, `${PEDIDO_LONGO}, e esse e meu objetivo para esta semana`)
    assert.equal((await sessaoDe(ctx.casa, 'sessao-declara'))?.objective, OBJETIVO_LONGO, 'controle: a declaração gravou exatamente o objetivo A')
    await aSegueVivo(ctx, 'sessao-declara', 'declaração')
  })
})

test('regressão: A inferido, B o supera, o dono retoma a missão de A pelo comando: A volta a ser o Objetivo vivo e continua vivo depois de outros pedidos', async () => {
  await comCasa(async (ctx) => {
    const { env, casa, cwd } = ctx
    const sessao = await inferidoESuperado(ctx, 'sessao-retoma')
    await semLancar('sincronização antes da pausa', () => sincronizarMissoesDuraveis(casa))
    // O dono pausa a missão de A; o comando de retomada dele a traz de volta à mesma sessão.
    const pausa = transicionarMissao(casa, 'pausar', { missionId: sessao.missionId, responsavel: 'dono', motivo: 'esperar a conferencia', versaoBase: versaoDe(casa, sessao.missionId) })
    assert.equal(pausa.ok, true, `controle: a pausa falhou: ${JSON.stringify(pausa)}`)
    await turno(env, 'sessao-retoma', cwd, `retomar ${sessao.missionId}`)
    const retomada = await sessaoDe(casa, 'sessao-retoma')
    assert.deepEqual([retomada?.missionId, retomada?.objective], [sessao.missionId, OBJETIVO_LONGO], 'controle: o comando do dono retomou a missão de A nesta sessão')
    await aSegueVivo(ctx, 'sessao-retoma', 'retomada')
  })
})

test('sem missão em foco nem objetivo válido, o pedido de continuidade diz que não há objetivo vivo e não inventa', async () => {
  await comCasa(async (ctx) => {
    const { env, casa, cwd } = ctx
    // Outra sessão do projeto tem objetivo vivo e recente; a sessão nova não tem missão própria.
    await sessaoComPedidoAntigo(ctx, 'sessao-principal', true)
    await ativar(env, 'sessao-nova', cwd)
    const texto = contextoDe(await turno(env, 'sessao-nova', cwd, 'onde paramos no objetivo?'))
    assert.equal(linhaDoObjetivoVivo(texto), '', `a sessão nova recebeu um Objetivo vivo que não é dela (veio: ${linhaDoObjetivoVivo(texto)})`)
    assert.match(texto, SEM_OBJETIVO, 'sem foco nem objetivo, o pedido de continuidade precisa dizer que não há objetivo vivo')
    // Pedido que não pede continuidade não ganha a linha (nada de ruído em todo turno).
    const outro = contextoDe(await turno(env, 'sessao-nova', cwd, 'qual a capital da França?', { contextOnly: true }))
    assert.doesNotMatch(outro, SEM_OBJETIVO, 'a linha de ausência entrou num pedido que não pede continuidade')
  })
})
