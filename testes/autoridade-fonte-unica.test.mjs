// EN2.1 · Fonte única nos caminhos reais (revisão do #43, item 3). Uma casa e um registro só
// (<casa>/autoridade/registro.json) servem os consumidores de produção de todos os caminhos:
//  - direto: publicação classe C pelo comando do dono (publicacao.decidirPublicacao; a release
//    autônoma o chama no despacho, antes de cada efeito e no recibo: release-autonoma.test.mjs);
//  - rotina: preparo B1 (publicacao.decidirPreparo), sem concessão vigente, como na casa real;
//  - delegado: porta de delegação (só no despacho; a consulta fica gravada e não barra o despacho);
//  - Actions: carteiro, com a consulta ligada como o servir liga (só no despacho; idem);
//  - WhatsApp, sexto juiz: envio a terceiro (despacho, imediatamente antes de cada envio, recibo);
//  - WhatsApp, sétimo juiz: polegar da visita (despacho, consumo sob o lock imediatamente antes do
//    efeito, recibo ligado ao consumo).
// Cada caminho tem a sua prova na própria casa (release-autonoma, terceiros-autoridade,
// aprovacoes-autoridade, autoridade-costuras, casa-carteiro). Aqui fica o que nenhuma delas prova
// sozinha: (1) todos leem o mesmo arquivo, na hora, sem decisão guardada: com o registro ilegível a
// mutação é negada em todos de uma vez, a leitura segue e ninguém regrava o arquivo; restaurado, volta
// a valer; (2) a consulta do despacho do delegado e do Actions é registro, não proteção do efeito: o
// despacho segue com "negar" gravado enquanto os caminhos protegidos não executam; (3) revogação entre
// a reserva e o efeito, recibo correlacionado e consumo sem recibo, lidos no mesmo registro; (4) o
// inventário: todo chamador de produção do avaliador está no mapa, com as posições que consulta.
// Serviço falso, espião no lugar do envio, espelho mudo, cofre inalcançável e números fictícios (DDD
// 00): nenhuma mensagem real. Nenhuma concessão A/B1 é gravada.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// APPDATA e casa temporários ANTES dos imports do WhatsApp (config.mjs fixa os caminhos no load).
const APP = mkdtempSync(join(tmpdir(), 'omni-fonte-unica-'))
const CASA = join(APP, 'omni')
const RUN = join(CASA, 'whatsapp')
mkdirSync(RUN, { recursive: true })
const DONO = '5500900000077' // fictício (DDD 00)
const NUMERO = '5500900000071' // fictício (DDD 00)
writeFileSync(join(RUN, 'dono.txt'), DONO)
writeFileSync(join(RUN, 'sessao-bot.id'), 'bot-teste')
writeFileSync(join(RUN, 'sessao.id'), 'pessoal-teste')
process.env.APPDATA = APP
process.env.OMNI_HOME = CASA
process.env.OMNI_ACTIONS = join(APP, 'actions')
delete process.env.OMNI_VISITA_ID
// O cofre de verdade fica inalcançável: o cofre.mjs fixa o caminho do PowerShell no import, e aqui ele
// nasce com um SystemRoot que não existe.
const systemRoot = process.env.SystemRoot
process.env.SystemRoot = join(APP, 'sem-windows')
const terceiros = await import('../servicos/whatsapp/omni/terceiros.mjs')
const aprov = await import('../servicos/whatsapp/omni/aprovacoes.mjs')
if (systemRoot === undefined) delete process.env.SystemRoot
else process.env.SystemRoot = systemRoot
const autoridade = await import('../runtime/autoridade-efeito.mjs')
const { decidirPreparo, decidirPublicacao, escopoDoComandoDePublicacao } = await import('../runtime/publicacao.mjs')
const { criarSolicitacaoDelegacao } = await import('../runtime/porta-delegacao.mjs')
const { criarCarteiro } = await import('../runtime/casa/carteiro.mjs')
const { casaDoNucleo } = await import('../runtime/nucleo.mjs')
const { casaDoOmni } = await import('../runtime/memoria.mjs')
const { EVIDENCIA_DE_TESTE, JANELA_LARGA } = await import('./autoridade-fixture.mjs')

test.after(() => rmSync(APP, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))

const RAIZ = fileURLToPath(new URL('../', import.meta.url))
const REGISTRO = autoridade.caminhoRegistroAutoridade(CASA)
const ID_DA_CONSULTA = /^consulta-[0-9a-f-]{36}$/
const IDENTIDADE = 'f'.repeat(64)
const MISSAO = Object.freeze({ id: 'missao-fonte-unica', geracao: 1 })
const LINHA_DO_CARTEIRO = /^- autoridade no despacho: consulta (consulta-[0-9a-f-]{36}) \((permitir|negar), ([a-z-]+)\); cite o ID no recibo\.$/m

// Toda consulta do avaliador lê o registro pela costura de prova; aqui ela só conta e guarda a casa lida.
// O consumo e o recibo do uso único decidem sob o lock, lendo o mesmo arquivo direto (não passam aqui).
function contarLeituras() {
  const casas = []
  const voltar = autoridade.costuraDeProva({
    lerRegistro: async (casa) => {
      casas.push(casa)
      return autoridade.lerRegistroAutoridade(casa)
    }
  })
  const medir = async (fazer) => {
    const antes = casas.length
    const valor = await fazer()
    return { valor, lidas: casas.length - antes }
  }
  return { casas, voltar, medir }
}

// ---- direto e rotina: o consumidor da release (publicação C e preparo B1) ----
function comandoDePublicar() {
  return autoridade.registrarPedidoDoDono(CASA, {
    fonte: { tipo: autoridade.FONTE_PEDIDO_DO_DONO, origem: autoridade.origemDoDono('sessao-pc-do-dono') },
    comando: {
      missao: { ...MISSAO },
      ...escopoDoComandoDePublicacao({ caminho: 'operacional', identidade: IDENTIDADE }),
      janela: { ...JANELA_LARGA },
      canal: 'sessao-pc-do-dono',
      evidencia: { ...EVIDENCIA_DE_TESTE }
    }
  }, { unicoPorMissao: true })
}

function release(comando) {
  const pedido = {
    caminho: 'operacional',
    identidade: IDENTIDADE,
    publicacao: { publicar: true, classe: 'C', missao: { ...MISSAO }, comando: { id: comando.id, geracao: comando.geracao } }
  }
  return {
    publicar: (momento) => decidirPublicacao(pedido, { casa: CASA, momento }),
    prepararDoDono: (momento) => decidirPreparo(pedido, { casa: CASA, momento }),
    prepararDaRotina: (momento) => decidirPreparo({ caminho: 'operacional', identidade: IDENTIDADE }, { casa: CASA, momento })
  }
}

// ---- WhatsApp, sexto juiz: serviço falso, o envio é o espião ----
function servicoFalso({ aoEnviarTexto = async () => {} } = {}) {
  const textos = []
  const doDono = []
  const chamar = async (caminho, opcoes = {}) => {
    if (caminho.includes('/contacts/check/')) return { ok: true, status: 200, dados: { exists: true } }
    if (caminho.includes('/contacts?limit=')) return { ok: true, status: 200, dados: [] }
    if (caminho.startsWith('/api/sessions/bot-teste/messages?limit=100')) return { ok: true, status: 200, dados: { messages: doDono } }
    if (caminho.startsWith('/api/sessions/pessoal-teste/messages?chatId=')) return { ok: true, status: 200, dados: { messages: [] } }
    if (caminho.endsWith('/messages/send-text')) {
      textos.push({ chatId: opcoes.corpo.chatId, papel: opcoes.papel })
      await aoEnviarTexto(textos.length)
      return { ok: true, status: 201, dados: { waMessageId: `espiao-texto-${textos.length}` } }
    }
    if (caminho.startsWith('/api/sessions/bot-teste/messages?chatId=')) {
      return { ok: true, status: 200, dados: { messages: textos.map((_, i) => ({ waMessageId: `espiao-texto-${i + 1}` })) } }
    }
    throw new Error(`chamada inesperada ao servico falso: ${caminho}`)
  }
  // A autorização literal do dono no chat do bot: pede o envio e nomeia o destinatário na mesma mensagem.
  const autorizar = (id) => {
    doDono.push({ waMessageId: id, direction: 'incoming', chatId: `${DONO}@c.us`, from: `${DONO}@c.us`, type: 'chat', body: `manda pro ${NUMERO} o recado`, timestamp: Date.now() })
    return id
  }
  return { chamar, textos, autorizar }
}

const enviar = (servico, autorizacao) => terceiros.enviarParaContato(
  { destinatario: NUMERO, texto: 'recado', autorizacao },
  { chamar: servico.chamar, espelhar: async () => {} }
)

// ---- WhatsApp, sétimo juiz: o pedido de risco como o pedir() grava, e a mensagem do bot com o 👍 ----
const COMMIT = 'abc123def4567890abcd'
const COMANDO = 'npm test'
const CONTEXTO_DA_VISITA = { commit: COMMIT, comando: COMANDO }
let sequencia = 0

function pedidoDeRiscoComPolegar() {
  const waId = `WA-FONTE-UNICA-${++sequencia}`
  const criadoEm = Date.now() - 60_000
  const pedido = {
    titulo: 'pedido de teste', repo: 'repo-de-teste', commit: COMMIT, comando: COMANDO, toca: 'pasta de teste', nivel: 'baixo', visita: '',
    criadoEm, expiraEm: criadoEm + aprov.VALIDADE_MS, estado: 'pendente', assinatura: aprov.assinatura(COMMIT, COMANDO)
  }
  const mensagem = {
    waMessageId: waId, direction: 'outgoing', chatId: `${DONO}@c.us`, type: 'text',
    body: aprov.textoDoPedido(pedido), timestamp: Math.floor(criadoEm / 1000), metadata: { reactions: { [`${DONO}@c.us`]: '👍' } }
  }
  const caixa = aprov.carregar()
  caixa.pedidos[waId] = pedido
  writeFileSync(join(RUN, 'aprovacoes.json'), JSON.stringify(caixa, null, 2))
  const opcoes = { mensagens: [mensagem] }
  return {
    waId,
    mensagem,
    aprovacao: () => aprov.consultarComAutoridade(waId, CONTEXTO_DA_VISITA, opcoes),
    usar: (visita) => aprov.consumir(waId, CONTEXTO_DA_VISITA, { ...opcoes, visita }),
    recibo: (readback) => aprov.reciboDaAprovacao(waId, CONTEXTO_DA_VISITA, { ...opcoes, readback })
  }
}

// ---- delegado: a delegação de autocorreção, a fonte mais comum hoje (D5 pendente) ----
function solicitacaoDaAutocorrecao(chave) {
  return {
    sessionId: 'sessao-fonte-unica',
    idempotencyKey: `operational-improvement:${chave}:1`,
    destinationCapability: 'omni-self-correction',
    authorityMode: 'standing-self-correction',
    brief: {
      objective: `Implementar autocorrecao operacional ${chave}`,
      scope: [`candidate:${chave}`, `target-fingerprint:${'c'.repeat(64)}`],
      constraints: ['somente repositorio canonico configurado do Omni', 'publicacao e instalacao ficam para o ciclo de release'],
      successCriteria: ['mutacao auditada no menor artefato correto', 'readback posterior do mesmo artefato']
    },
    effectClasses: ['read', 'execute', 'write'],
    risk: { reversibility: 'reversible', reach: 'single-scoped-target', data: 'project', mode: 'proceed' }
  }
}

// ---- Actions: o carteiro com a consulta ligada como o servir liga (runtime/servir.mjs) ----
const SESSOES = Object.freeze([{ nome: 'saturno-2', cwd: 'C:\\U\\Saturno', status: 'idle', startedAt: 1 }])
const MESA = Object.freeze({ raiz: 'C:\\U\\Actions', projetos: [{ nome: 'Saturno', pasta: 'C:\\U\\Saturno', fase: 'go-live', dor: 'prazo', itens: [] }] })

async function despacharPeloActions(id) {
  const execucao = {
    id, slug: '', projeto: 'saturno', titulo: 'Saturno', instrucao: 'migra o card', estado: 'na fila', destino: null,
    eventos: [{ em: 1, estado: 'na fila', nota: 'mandada pela tela do Actions' }]
  }
  const fila = new Map([[id, execucao]])
  const naoAchou = { status: 404, corpo: { ok: false, erro: 'não encontrado' } }
  const chamar = async (agente, metodo, rota, corpo) => {
    let m
    if (metodo === 'GET' && rota === '/v1/actions/execucoes?estado=pendente') {
      return { status: 200, corpo: { execucoes: [...fila.values()].filter((e) => e.estado === 'na fila').map((e) => structuredClone(e)) } }
    }
    if (metodo === 'GET' && rota === '/v1/actions/mesa') return { status: 200, corpo: structuredClone(MESA) }
    if (metodo === 'GET' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)$/.exec(rota))) {
      return fila.has(m[1]) ? { status: 200, corpo: structuredClone(fila.get(m[1])) } : naoAchou
    }
    if (metodo === 'POST' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)\/assumir$/.exec(rota))) {
      const e = fila.get(m[1])
      if (!e || e.estado !== 'na fila') return { status: 409, corpo: { ok: false, erro: 'fora da fila' } }
      Object.assign(e, { estado: 'enviada', destino: { nome: corpo.sessao } })
      e.eventos.push({ estado: 'enviada', nota: `assumida por ${corpo.sessao}` })
      return { status: 200, corpo: { ok: true, dados: { id: e.id, estado: e.estado, destino: e.destino } } }
    }
    if (metodo === 'POST' && (m = /^\/v1\/actions\/execucoes\/([\w-]+)\/estado$/.exec(rota))) {
      const e = fila.get(m[1])
      e.estado = corpo.estado
      if (corpo.destino !== undefined) e.destino = corpo.destino
      e.eventos.push({ estado: corpo.estado, nota: corpo.nota })
      return { status: 200, corpo: { ok: true, dados: { id: e.id, estado: e.estado } } }
    }
    return naoAchou
  }
  const pedidos = new Map()
  const recibos = []
  const entregas = []
  const carteiro = criarCarteiro({
    chamar,
    agentes: () => ['oraculo'],
    sessoes: () => SESSOES,
    entregar: async (nome, arquivo) => { entregas.push({ nome, arquivo }); return { ok: true } },
    gravarPedido: (idDaExecucao, texto, n) => { const arquivo = `P:\\${idDaExecucao}-${n}.md`; pedidos.set(arquivo, texto); return arquivo },
    marcar: (recibo) => { recibos.push(recibo) },
    maos: 'M.mjs',
    pastaActions: 'C:\\U\\Reserva',
    consultarAutoridade: (pedido) => autoridade.consultarAvaliador(CASA, pedido)
  })
  await carteiro.tocar('oraculo')
  const pedido = pedidos.get(`P:\\${id}-1.md`) ?? ''
  const linha = LINHA_DO_CARTEIRO.exec(pedido)
  return { estado: fila.get(id).estado, entregas, recibos, consulta: linha ? { consultaId: linha[1], resultado: linha[2], motivo: linha[3] } : null }
}

const LEITURA = Object.freeze({
  momento: 'antes-do-efeito',
  efeito: { classe: 'leitura', operacao: 'registro.ler', fronteiras: [] },
  alvo: { recurso: 'casa:registro', ambiente: 'casa', maquina: autoridade.maquinaAtual() },
  origem: autoridade.origemDoDono('tela')
})

test('fonte única: todo caminho lê o mesmo registro, na hora; ilegível nega a mutação em todos de uma vez, a leitura segue e ninguém regrava; restaurado, volta a valer', async () => {
  // A casa de cada consumidor em produção é a mesma regra: servir (núcleo), WhatsApp e hook (Omni).
  for (const env of [{ OMNI_HOME: CASA }, { APPDATA: APP }]) {
    assert.equal(autoridade.casaDaAutoridade(env), casaDoNucleo(env), JSON.stringify(env))
    assert.equal(autoridade.casaDaAutoridade(env), casaDoOmni(env), JSON.stringify(env))
  }
  // Os dois juízes do WhatsApp rodam aqui com a casa padrão de produção (o teste não passa casa a eles).
  assert.equal(autoridade.casaDaAutoridade(), CASA, 'os juízes do WhatsApp, pelo padrão, leem esta casa')

  const leituras = contarLeituras()
  try {
    // 1) Registro válido: cada posição de cada caminho lê o registro uma vez.
    const comando = await comandoDePublicar()
    const r = release(comando)
    for (const momento of autoridade.MOMENTOS) {
      const c = await leituras.medir(() => r.publicar(momento))
      assert.deepEqual([c.valor.permitido, c.valor.motivo, c.valor.consulta.momento, c.valor.consulta.resultado, c.lidas], [true, 'classe-c-autorizada-pelo-dono', momento, 'permitir', 1], `publicação C, ${momento}`)
      const b = await leituras.medir(() => r.prepararDoDono(momento))
      assert.deepEqual([b.valor.permitido, b.valor.consulta.momento, b.valor.consulta.motivo, b.lidas], [true, momento, 'dono-direto-verificado', 1], `preparo pelo comando do dono, ${momento}`)
      // A rotina segue sem concessão, como na casa real: nenhuma A/B1 gravada.
      const rotina = await leituras.medir(() => r.prepararDaRotina(momento))
      assert.deepEqual([rotina.valor.permitido, rotina.valor.motivo, rotina.lidas], [false, 'sem-concessao-registrada', 1], `preparo pela rotina, ${momento}`)
    }

    const servico = servicoFalso()
    const envio = await leituras.medir(() => enviar(servico, servico.autorizar('wamid-fonte-1')))
    assert.equal(servico.textos.length, 1)
    assert.equal(envio.valor.autoridade.estado, 'aplicado')
    assert.equal(envio.valor.autoridade.consultas.length, 3)
    assert.ok(envio.valor.autoridade.consultas.every((id) => ID_DA_CONSULTA.test(id)))
    assert.equal(envio.lidas, 3, 'sexto juiz: despacho, imediatamente antes do envio e recibo')

    const visita = pedidoDeRiscoComPolegar()
    const a = await leituras.medir(() => visita.aprovacao())
    assert.deepEqual([a.valor.estado, a.valor.autoridade.momento, a.valor.autoridade.resultado, a.lidas], ['sim', 'despacho', 'permitir', 1])
    const u = await leituras.medir(() => visita.usar('visita-fonte-1'))
    assert.deepEqual([u.valor.estado, u.valor.autoridade.momento, u.valor.autoridade.resultado], ['sim', 'antes-do-efeito', 'permitir'])
    assert.equal(u.lidas, 0, 'o consumo decide sob o lock, no mesmo arquivo, sem a leitura sem lock')
    const consumo = (await autoridade.lerRegistroAutoridade(CASA)).consumos.find((x) => x.id === u.valor.autoridade.consumo)
    assert.deepEqual(consumo?.execucao, { tipo: 'visita', id: 'visita-fonte-1' }, 'o consumo está no registro, ligado à visita')
    const recibo = await leituras.medir(() => visita.recibo())
    assert.deepEqual([recibo.valor.estado, recibo.valor.autoridade.momento, recibo.valor.autoridade.consumo, recibo.lidas], ['aplicado', 'recibo', u.valor.autoridade.consumo, 1])

    const delegacao = await leituras.medir(() => criarSolicitacaoDelegacao(CASA, solicitacaoDaAutocorrecao('fonte-1')))
    assert.deepEqual([delegacao.valor.result, delegacao.valor.authority.enforcement, delegacao.valor.authority.dispatchConsultation.momento, delegacao.lidas],
      ['prepared', 'record-at-dispatch-fail-closed-at-effect', 'despacho', 1])
    assert.equal(delegacao.valor.authority.dispatchConsultation.resultado, 'negar', 'a autocorreção permanente antiga não concede (D5)')

    // O registro já tem os comandos de outras missões (publicar, enviar, o 👍): o motivo "fora do escopo"
    // (e não "nada no registro") mostra que a consulta do Actions leu este mesmo arquivo.
    const actions = await leituras.medir(() => despacharPeloActions('20261225-100000-aaaa'))
    assert.deepEqual([actions.valor.estado, actions.valor.consulta?.resultado, actions.valor.consulta?.motivo, actions.lidas], ['enviada', 'negar', 'fora-do-escopo', 1])

    const lida = await leituras.medir(() => autoridade.consultarAvaliador(CASA, LEITURA))
    assert.deepEqual([lida.valor.decisao.resultado, lida.valor.decisao.motivo, lida.lidas], ['permitir', 'leitura-sem-efeito', 0], 'a leitura não depende do registro')
    // 9 da release, 3 do sexto juiz, 2 do sétimo (o consumo decide sob o lock), 1 do delegado, 1 do Actions.
    assert.equal(leituras.casas.length, 16)
    assert.ok(leituras.casas.every((casa) => casa === CASA), 'toda consulta de todo caminho leu esta casa')

    // 2) Registro ilegível: a mutação é negada em todos os caminhos de uma vez; o despacho do delegado e
    // do Actions segue com "negar" gravado (é registro, não proteção); a leitura segue; ninguém regrava.
    const valido = readFileSync(REGISTRO)
    const QUEBRADO = '{ registro ilegivel'
    writeFileSync(REGISTRO, QUEBRADO)
    for (const momento of autoridade.MOMENTOS) {
      const c = await r.publicar(momento)
      assert.deepEqual([c.permitido, c.motivo], [false, 'registro-de-autoridade-ilegivel'], `publicação C, ${momento}`)
      const b = await r.prepararDoDono(momento)
      assert.deepEqual([b.permitido, b.motivo], [false, 'sem-concessao-registrada'], `preparo, ${momento}`)
    }
    await assert.rejects(enviar(servico, servico.autorizar('wamid-fonte-2')), /registro de autoridade indisponível/)
    assert.equal(servico.textos.length, 1, 'sexto juiz: nada saiu')
    const outraVisita = pedidoDeRiscoComPolegar()
    const negada = await outraVisita.aprovacao()
    assert.deepEqual([negada.estado, negada.autoridade.resultado], ['negado', 'negar'], 'sétimo juiz: o 👍 não vira sim sem o registro')
    const naoUsada = await outraVisita.usar('visita-fonte-2')
    assert.deepEqual([naoUsada.estado, naoUsada.autoridade.resultado, naoUsada.autoridade.consumo ?? null], ['negado', 'negar', null])
    const delegacaoSegue = await criarSolicitacaoDelegacao(CASA, solicitacaoDaAutocorrecao('fonte-2'))
    assert.deepEqual([delegacaoSegue.result, delegacaoSegue.dispatchRequired, delegacaoSegue.authority.dispatchConsultation.resultado], ['prepared', true, 'negar'],
      'delegado: o despacho segue; a consulta dele é registro, a falha fecha no consumidor do efeito')
    const actionsSegue = await despacharPeloActions('20261225-100500-bbbb')
    assert.deepEqual([actionsSegue.estado, actionsSegue.entregas.length, actionsSegue.consulta?.resultado, actionsSegue.consulta?.motivo], ['enviada', 1, 'negar', 'sem-concessao-registrada'],
      'Actions: a entrega segue; a consulta do despacho é registro, não proteção do efeito')
    const leituraSegue = await autoridade.consultarAvaliador(CASA, LEITURA)
    assert.deepEqual([leituraSegue.decisao.resultado, leituraSegue.decisao.motivo], ['permitir', 'leitura-sem-efeito'])
    assert.equal(readFileSync(REGISTRO, 'utf8'), QUEBRADO, 'nenhum caminho regravou o registro ilegível')

    // 3) Restaurado: os mesmos pedidos voltam a valer na consulta seguinte (nenhuma decisão guardada).
    writeFileSync(REGISTRO, valido)
    assert.equal((await r.publicar('antes-do-efeito')).permitido, true)
    const reenvio = await enviar(servico, 'wamid-fonte-2')
    assert.deepEqual([servico.textos.length, reenvio.autoridade.estado], [2, 'aplicado'], 'a mesma autorização envia depois que o registro volta')
    assert.equal((await outraVisita.aprovacao()).estado, 'sim')
    const usada = await outraVisita.usar('visita-fonte-2')
    assert.equal(usada.estado, 'sim')
    assert.equal((await outraVisita.recibo()).estado, 'aplicado')
    assert.ok(leituras.casas.every((casa) => casa === CASA), 'nenhum caminho leu outra casa')
  } finally {
    leituras.voltar()
  }
})

test('no mesmo registro: revogação entre a reserva e o efeito, recibo correlacionado e consumo sem recibo ficam explícitos e verificáveis', async () => {
  // Sétimo juiz: a reserva é o consumo do uso único, sob o lock, imediatamente antes do efeito.
  const visita = pedidoDeRiscoComPolegar()
  assert.equal((await visita.aprovacao()).estado, 'sim')
  const u = await visita.usar('visita-reserva')
  assert.equal(u.estado, 'sim')
  const semRecibo = autoridade.usosSemRecibo(await autoridade.lerRegistroAutoridade(CASA))
  assert.ok(semRecibo.some((x) => x.consumo === u.autoridade.consumo && x.execucao?.id === 'visita-reserva'),
    'consumo sem recibo aparece na métrica, com a execução que o reservou')
  // Revogação entre a reserva e o efeito: ele tira o 👍 com o comando rodando.
  visita.mensagem.metadata.reactions = {}
  let lidasDeVolta = 0
  const recibo = await visita.recibo(async () => { lidasDeVolta += 1; return { destino: 'conferido' } })
  assert.deepEqual([recibo.estado, recibo.autoridade.momento, recibo.autoridade.motivo, recibo.readback, lidasDeVolta],
    ['incerta', 'recibo', 'concessao-revogada', { destino: 'conferido' }, 1], 'em curso vira incerta, com a leitura de volta no destino')
  const registro = await autoridade.lerRegistroAutoridade(CASA)
  const gravado = registro.recibos.find((x) => x.consumo === u.autoridade.consumo)
  assert.deepEqual([gravado?.consulta, gravado?.resultado, gravado?.motivo], [recibo.autoridade.consultaId, 'negar', 'concessao-revogada'],
    'o recibo gravado cita a consulta do recibo e o consumo')
  assert.equal(autoridade.usosSemRecibo(registro).some((x) => x.consumo === u.autoridade.consumo), false, 'com o recibo gravado, sai da métrica')
  visita.mensagem.metadata.reactions = { [`${DONO}@c.us`]: '👍' }
  assert.equal((await visita.usar('visita-reserva-2')).estado, 'usado', 'uso único: o 👍 de volta não reabre a reserva consumida')

  // Sexto juiz: revogada entre o despacho e o envio, nada sai e nada se reserva; revogada com o envio
  // em curso (depois da reserva no livro), sai e fica incerta, com a leitura de volta no chat.
  const revogarDaMissao = async (autorizacao) => {
    const missao = terceiros.missaoDoEnvio(autorizacao)
    const comando = (await autoridade.lerRegistroAutoridade(CASA)).comandos.find((c) => c.missao.id === missao.id)
    return autoridade.revogarAutoridade(CASA, { alvo: { tipo: 'comando', id: comando.id, geracao: comando.geracao }, canal: terceiros.CANAL_CHAT_DO_BOT, motivo: 'dono-revogou-no-teste' })
  }
  const antes = servicoFalso()
  const noLivroAntes = terceiros.livroTerceiros().size
  await assert.rejects(
    terceiros.enviarParaContato({ destinatario: NUMERO, texto: 'recado', autorizacao: antes.autorizar('wamid-reserva-1') }, {
      chamar: antes.chamar, espelhar: async () => {}, depoisDoDespacho: () => revogarDaMissao('wamid-reserva-1')
    }),
    /negou o envio imediatamente antes \(concessao-revogada/
  )
  assert.deepEqual([antes.textos.length, terceiros.livroTerceiros().size], [0, noLivroAntes], 'nada saiu e nada ficou reservado')

  const emCurso = servicoFalso({ aoEnviarTexto: () => revogarDaMissao('wamid-reserva-2') })
  const r = await terceiros.enviarParaContato({ destinatario: NUMERO, texto: 'recado', autorizacao: emCurso.autorizar('wamid-reserva-2') }, {
    chamar: emCurso.chamar, espelhar: async () => {}
  })
  assert.deepEqual([emCurso.textos.length, r.autoridade.estado, r.autoridade.readback], [1, 'incerta', { destino: 'chat-do-destinatario', esperados: 1, encontrados: 1 }])
  const noLivro = terceiros.livroTerceiros().get('wamid-reserva-2')
  assert.deepEqual([noLivro.status, noLivro.autoridade.estado, noLivro.autoridade.consultas], ['enviada', 'incerta', r.autoridade.consultas],
    'o recibo do envio, no livro, leva os IDs das três consultas')
  assert.equal(noLivro.autoridade.consultaPreEfeito, r.autoridade.consultas[1], 'efeito executado tem consulta imediatamente antes')

  // Direto: revogado entre o despacho e o efeito, o comando de publicar nega imediatamente antes.
  const comando = await comandoDePublicar()
  const pub = release(comando)
  assert.equal((await pub.publicar('despacho')).permitido, true)
  await autoridade.revogarAutoridade(CASA, { alvo: { tipo: 'comando', id: comando.id, geracao: comando.geracao }, canal: 'sessao-pc-do-dono', motivo: 'dono-revogou-no-teste' })
  const depois = await pub.publicar('antes-do-efeito')
  assert.deepEqual([depois.permitido, depois.motivo, depois.consulta.momento], [false, 'avaliador-concessao-revogada', 'antes-do-efeito'])

  // Métrica do uso real: todo efeito executado no livro tem consulta pré-efeito; todo consumo do
  // registro com recibo cita a consulta do recibo.
  const executados = [...terceiros.livroTerceiros().values()].filter((x) => ['enviada', 'parcial'].includes(x.status))
  assert.ok(executados.length >= 1)
  assert.deepEqual(executados.filter((x) => !ID_DA_CONSULTA.test(x.autoridade?.consultaPreEfeito ?? '')), [], 'efeitos sem consulta pré-efeito = 0')
  const final = await autoridade.lerRegistroAutoridade(CASA)
  assert.deepEqual(final.recibos.filter((x) => !ID_DA_CONSULTA.test(x.consulta) || !final.consumos.some((c) => c.id === x.consumo)), [],
    'todo recibo cita uma consulta e um consumo do registro')
})

// O mapa de hoje: quem consulta o avaliador em produção, em que posições literais, e se a consulta
// protege o efeito ou só fica gravada. Chamador novo sem entrada aqui reprova: o despacho sozinho não
// passa por proteção sem alguém decidir.
const MAPA = Object.freeze({
  'runtime/release-autonoma.mjs': { caminho: 'direto (C) e rotina (B1)', posicoes: ['antes-do-efeito', 'despacho', 'recibo'], protege: true },
  'runtime/publicacao.mjs': { caminho: 'consumidor da release; a posição vem de quem chama', posicoes: [], protege: true },
  'runtime/porta-ativacao.mjs': { caminho: 'porta de ativação (EN4.2): trocar e voltar a versão, B2, concessão na conferência antes', posicoes: ['antes-do-efeito'], protege: true },
  'servicos/whatsapp/omni/terceiros.mjs': { caminho: 'WhatsApp, sexto juiz (antes e recibo pelo executarEfeitoComAutoridade)', posicoes: ['antes-do-efeito', 'despacho'], protege: true },
  'servicos/whatsapp/omni/aprovacoes.mjs': { caminho: 'WhatsApp, sétimo juiz', posicoes: ['antes-do-efeito', 'despacho', 'recibo'], protege: true },
  'scripts/omni-actions.mjs': { caminho: 'visita: aprovacao, usar e recibo do sétimo juiz', posicoes: [], protege: true },
  // EN5.5c (K6): o primeiro efeito depois da retomada passa pelos três momentos do executarEfeitoComAutoridade,
  // sem consulta de fora (a do turno antigo é recusada); a posição vem de lá.
  'runtime/missao-ciclo-de-vida.mjs': { caminho: 'retomada da missão (K6): reconsulta antes do primeiro efeito', posicoes: [], protege: true },
  // EN5.14: a gravação de destinos na casa real só roda com confirmação explícita e consulta o avaliador
  // imediatamente antes do efeito (classe B2); sem concessão, recusa. Em cópia não consulta.
  'runtime/saneamento-destinos.mjs': { caminho: 'saneamento (EN5.14): gravar e voltar destinos na casa real', posicoes: ['antes-do-efeito'], protege: true },
  // AU-03 (g6/p1-provas): a consulta imediatamente antes do efeito existe nos dois, mas só com a política do
  // efeito ligada; o padrão segue `registro` (conferido abaixo), então eles continuam só registro em produção.
  // Ligar é decisão do dono: hoje toda consulta desses dois caminhos nega (autoridade-no-efeito-au03.test.mjs).
  'runtime/porta-delegacao.mjs': { caminho: 'delegado', posicoes: ['antes-do-efeito', 'despacho'], protege: false },
  'runtime/casa/carteiro.mjs': { caminho: 'Actions', posicoes: ['antes-do-efeito', 'despacho'], protege: false },
  'runtime/servir.mjs': { caminho: 'liga o carteiro ao registro da casa', posicoes: [], protege: false }
})
const CHAMADAS_DO_AVALIADOR = ['consultarAvaliador(', 'executarEfeitoComAutoridade(', 'consumirComandoDoDono(', 'registrarReciboDoConsumo(',
  'decidirPublicacao(', 'decidirPreparo(', 'consultarComAutoridade(', 'reciboDaAprovacao(', 'consultarAutoridade']
const PASTAS_DE_PRODUCAO = ['runtime', 'hooks', 'scripts', 'executor', 'adaptadores', 'src', 'skills', 'servicos']

function arquivosDeProducao() {
  const saida = []
  const andar = (pasta) => {
    let itens
    try { itens = readdirSync(pasta, { withFileTypes: true }) } catch { return }
    for (const item of itens) {
      if (item.name === 'node_modules' || item.name === 'dist' || item.name.startsWith('.')) continue
      const caminho = join(pasta, item.name)
      if (item.isDirectory()) andar(caminho)
      else if (/\.(mjs|cjs|js|ts)$/.test(item.name)) saida.push(caminho)
    }
  }
  for (const pasta of PASTAS_DE_PRODUCAO) andar(join(RAIZ, pasta))
  return saida
}

test('inventário: todo chamador de produção do avaliador está no mapa, com as posições que consulta; despacho sozinho é registro, não proteção', () => {
  const arquivos = arquivosDeProducao().map((caminho) => ({ caminho: relative(RAIZ, caminho).split(sep).join('/'), texto: readFileSync(caminho, 'utf8') }))
  assert.ok(arquivos.length > 100, 'a varredura achou o código de produção')
  const chamadores = arquivos
    .filter((a) => a.caminho !== 'runtime/autoridade-efeito.mjs' && CHAMADAS_DO_AVALIADOR.some((trecho) => a.texto.includes(trecho)))
    .map((a) => a.caminho)
    .sort()
  assert.deepEqual(chamadores, Object.keys(MAPA).sort(), 'chamador novo do avaliador precisa entrar no mapa')
  for (const { caminho, texto } of arquivos.filter((a) => Object.hasOwn(MAPA, a.caminho))) {
    const posicoes = [...new Set([...texto.matchAll(/momento: '([a-z-]+)'/g)].map((m) => m[1]))].sort()
    assert.deepEqual(posicoes, MAPA[caminho].posicoes, `${caminho}: posições literais`)
  }
  // Os dois que só consultam no despacho dizem isso no próprio retorno ou no comentário que liga a consulta.
  assert.match(arquivos.find((a) => a.caminho === 'runtime/porta-delegacao.mjs').texto, /enforcement: 'record-at-dispatch-fail-closed-at-effect'/)
  assert.match(arquivos.find((a) => a.caminho === 'runtime/casa/carteiro.mjs').texto, /consulta ao avaliador no despacho do Actions, gravada no pedido e no recibo, sem bloquear/)
  // AU-03: a política do efeito existe, mas nenhum chamador de produção a liga; o padrão é registro.
  assert.equal(autoridade.POLITICA_NO_EFEITO_PADRAO, 'registro')
  assert.deepEqual(arquivos.filter((a) => /politicaNoEfeito:/.test(a.texto)).map((a) => a.caminho), [],
    'nenhum chamador de produção passa a política do efeito')
  // O sexto juiz consulta imediatamente antes e no recibo pelo executor do efeito; o sétimo consome sob o lock e grava o recibo.
  assert.match(arquivos.find((a) => a.caminho === 'servicos/whatsapp/omni/terceiros.mjs').texto, /executarEfeitoComAutoridade\(casa, \{/)
  const setimo = arquivos.find((a) => a.caminho === 'servicos/whatsapp/omni/aprovacoes.mjs').texto
  assert.match(setimo, /consumirComandoDoDono\(casa, \{/)
  assert.match(setimo, /registrarReciboDoConsumo\(casa, \{/)
  // O servir liga o carteiro ao avaliador na casa do núcleo, a mesma regra da casa do registro.
  const servir = arquivos.find((a) => a.caminho === 'runtime/servir.mjs').texto
  assert.match(servir, /consultarAutoridade: \(pedido\) => consultarAvaliador\(casa, pedido\)/)
  assert.match(servir, /casa = casaDoNucleo\(env\)/)
  const protegidos = Object.entries(MAPA).filter(([, item]) => item.protege).map(([caminho]) => caminho)
  const soRegistro = Object.entries(MAPA).filter(([, item]) => !item.protege).map(([caminho]) => caminho)
  assert.deepEqual(soRegistro.filter((caminho) => MAPA[caminho].posicoes.length > 0), ['runtime/porta-delegacao.mjs', 'runtime/casa/carteiro.mjs'])
  assert.ok(protegidos.every((caminho) => !MAPA[caminho].posicoes.length || MAPA[caminho].posicoes.includes('antes-do-efeito')),
    'quem protege o efeito consulta imediatamente antes')
})
