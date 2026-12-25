// EN2.1 · sétimo juiz: a aprovação por reação (servicos/whatsapp/omni/aprovacoes.mjs) sob o registro de
// autoridade da casa. O 👍 do dono, pelo número dele e NAQUELA mensagem, vira comando direto (só a
// assinatura commit+comando, uso único, 4 h contadas da mensagem, pelo relógio real); aprovacoes.json
// fica como caixa de entrada e evidência e nunca mais decide. Serviço falso: a lista de mensagens que o
// serviço devolveria. Nada fala com o serviço nem com o cofre de verdade (guarda no fim): APPDATA,
// OMNI_HOME e OMNI_ACTIONS apontam para pastas temporárias antes dos imports.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const appdata = mkdtempSync(join(tmpdir(), 'aprov-autoridade-'))
const acoes = mkdtempSync(join(tmpdir(), 'aprov-autoridade-actions-'))
const CASA = join(appdata, 'omni')
const RUN = join(CASA, 'whatsapp')
mkdirSync(RUN, { recursive: true })
const DONO = '5500999990000' // fictício (DDD 00)
const OUTRO = '5500888880000' // fictício (DDD 00)
writeFileSync(join(RUN, 'dono.txt'), DONO)
writeFileSync(join(RUN, 'sessao-bot.id'), 'sessao-bot-de-teste')
process.env.APPDATA = appdata
process.env.OMNI_HOME = CASA
process.env.OMNI_ACTIONS = acoes
delete process.env.OMNI_VISITA_ID

// O cofre de verdade fica inalcançável neste processo: o cofre.mjs fixa o caminho do PowerShell no
// import, e aqui ele nasce com um SystemRoot que não existe. Chamada acidental ao serviço falha antes
// de sair da máquina (a chave nunca é lida).
const systemRoot = process.env.SystemRoot
process.env.SystemRoot = join(appdata, 'sem-windows')
const aprov = await import('../servicos/whatsapp/omni/aprovacoes.mjs')
const { api } = await import('../servicos/whatsapp/omni/config.mjs')
const autoridade = await import('../runtime/autoridade-efeito.mjs')
if (systemRoot === undefined) delete process.env.SystemRoot
else process.env.SystemRoot = systemRoot

const SCRIPT = fileURLToPath(new URL('../scripts/omni-actions.mjs', import.meta.url))
const FIXTURE = fileURLToPath(new URL('./fixtures/aprovacao-usar-concorrente.mjs', import.meta.url))

test.after(() => {
  rmSync(appdata, { recursive: true, force: true })
  rmSync(acoes, { recursive: true, force: true })
})

const COMMIT = 'abc123def4567890abcd'
const COMANDO = 'npm test'
const ctx = { commit: COMMIT, comando: COMANDO }
let sequencia = 0

function gravarCaixa(waId, pedido) {
  const caixa = aprov.carregar()
  caixa.pedidos[waId] = pedido
  writeFileSync(join(RUN, 'aprovacoes.json'), JSON.stringify(caixa, null, 2))
}

// Pedido de risco como o pedir() grava, e a mensagem do bot como o serviço a devolve.
function novoPedido({ commit = COMMIT, comando = COMANDO, idadeMs = 60_000, adulterar = {} } = {}) {
  const waId = `WA-TESTE-${++sequencia}`
  const criadoEm = Date.now() - idadeMs
  const pedido = {
    titulo: 'pedido de teste', repo: 'repo-de-teste', commit, comando, toca: 'pasta de teste', nivel: 'baixo', visita: '',
    criadoEm, expiraEm: criadoEm + aprov.VALIDADE_MS, estado: 'pendente', assinatura: aprov.assinatura(commit, comando)
  }
  const mensagem = {
    waMessageId: waId, direction: 'outgoing', chatId: `${DONO}@c.us`, type: 'text',
    body: aprov.textoDoPedido(pedido), timestamp: Math.floor(criadoEm / 1000), metadata: { reactions: {} }
  }
  gravarCaixa(waId, { ...pedido, ...adulterar })
  return { waId, pedido, mensagem, mensagens: [mensagem] }
}

const reagir = (mensagem, emoji, fone = DONO) => {
  mensagem.metadata.reactions = emoji ? { [`${fone}@c.us`]: emoji } : {}
}
const comandosDa = (registro, waId) => registro.comandos.filter((c) => c.missao.id === aprov.missaoDaAprovacao(waId))
const consumosDa = (registro, waId) => {
  const ids = new Set(comandosDa(registro, waId).map((c) => `${c.id}#${c.geracao}`))
  return registro.consumos.filter((u) => ids.has(`${u.alvo.id}#${u.alvo.geracao}`))
}
const lerRegistro = () => autoridade.lerRegistroAutoridade(CASA)

test('aprovação válida: o 👍 dele vira comando no registro; aprovacao diz sim, usar consome uma vez com o ID da visita, o recibo fecha aplicado', async () => {
  const { waId, mensagem, mensagens } = novoPedido()
  reagir(mensagem, '👍')
  assert.equal((await aprov.consultar(waId, ctx, mensagens)).estado, 'sim', 'a ponte segue com o consultar de antes')
  assert.equal(comandosDa(await lerRegistro(), waId).length, 0, 'o consultar da ponte não grava autoridade')

  const a = await aprov.consultarComAutoridade(waId, ctx, { mensagens, casa: CASA })
  assert.equal(a.estado, 'sim')
  assert.equal(a.autoridade.momento, 'despacho')
  assert.equal(a.autoridade.resultado, 'permitir')
  assert.equal(a.autoridade.motivo, 'dono-direto-verificado')
  const registro = await lerRegistro()
  const [comando] = comandosDa(registro, waId)
  assert.ok(comando, 'o 👍 virou comando no registro')
  assert.deepEqual(comando.classes, ['F'])
  assert.equal(comando.usoUnico, true)
  assert.equal(comando.canal, 'canal-autenticado-do-dono')
  assert.deepEqual(comando.alvos, [{ recurso: aprov.recursoDaAprovacao(COMMIT, COMANDO), operacoes: ['actions.rodar-aprovado'], ambiente: 'casa' }])
  assert.equal(comando.janela.de, new Date(mensagem.timestamp * 1000).toISOString(), 'a janela conta da mensagem no serviço')
  assert.equal(Date.parse(comando.janela.ate) - Date.parse(comando.janela.de), aprov.VALIDADE_MS)
  assert.equal(aprov.VALIDADE_MS, 4 * 3600_000, 'o polegar vale 4 h: a janela não cresce junto com a constante')
  assert.deepEqual(a.autoridade.concessao, { id: comando.id, geracao: comando.geracao })
  const texto = JSON.stringify(registro)
  assert.equal(texto.includes(waId), false, 'o ID da mensagem só entra por hash')
  assert.equal(texto.includes(COMANDO), false, 'o texto do comando não entra no registro')

  const u = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-de-teste-1' })
  assert.equal(u.estado, 'sim')
  assert.equal(u.usado, true)
  assert.equal(u.autoridade.momento, 'antes-do-efeito')
  assert.equal(u.autoridade.resultado, 'permitir')
  assert.match(u.autoridade.consumo, /^consumo-/)
  assert.deepEqual(u.autoridade.execucao, { tipo: 'visita', id: 'visita-de-teste-1' })
  const consumos = consumosDa(await lerRegistro(), waId)
  assert.equal(consumos.length, 1)
  assert.equal(consumos[0].id, u.autoridade.consumo)
  assert.deepEqual(consumos[0].execucao, { tipo: 'visita', id: 'visita-de-teste-1' })
  assert.equal(aprov.carregar().pedidos[waId].estado, 'usado', 'a caixa recebe a marca de usado, como evidência')

  const outra = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-de-teste-2' })
  assert.equal(outra.estado, 'usado')
  assert.equal(outra.autoridade.motivo, 'limite-esgotado')
  assert.equal(consumosDa(await lerRegistro(), waId).length, 1)
  assert.ok(autoridade.usosSemRecibo(await lerRegistro()).some((x) => x.consumo === u.autoridade.consumo), 'antes do recibo, o uso conta como sem recibo')

  const recibo = await aprov.reciboDaAprovacao(waId, ctx, { mensagens, casa: CASA })
  assert.equal(recibo.estado, 'aplicado')
  assert.equal(recibo.autoridade.momento, 'recibo')
  assert.equal(recibo.autoridade.resultado, 'permitir')
  assert.equal(recibo.autoridade.consumo, u.autoridade.consumo, 'o recibo cita o consumo')
  assert.deepEqual(recibo.autoridade.execucao, { tipo: 'visita', id: 'visita-de-teste-1' })
  assert.notEqual(recibo.autoridade.consultaId, u.autoridade.consultaId)
  const comRecibo = await lerRegistro()
  const gravado = comRecibo.recibos.find((r) => r.consumo === u.autoridade.consumo)
  assert.deepEqual([gravado?.id, gravado?.consulta, gravado?.resultado], [recibo.autoridade.recibo, recibo.autoridade.consultaId, 'permitir'], 'o registro grava o recibo com o ID da consulta')
  assert.equal(autoridade.usosSemRecibo(comRecibo).some((x) => x.consumo === u.autoridade.consumo), false, 'com o recibo gravado, o uso sai da métrica')
  const deNovo = await aprov.reciboDaAprovacao(waId, ctx, { mensagens, casa: CASA })
  assert.deepEqual([deNovo.estado, deNovo.autoridade.recibo, deNovo.autoridade.jaGravado], ['aplicado', gravado.id, true], 'o primeiro recibo vale')
  assert.equal((await lerRegistro()).recibos.filter((r) => r.consumo === u.autoridade.consumo).length, 1)
})

test('sem a reação dele, a visita não registra comando: o aprovacao só lê a reação do serviço, e quem dispara não tem como passá-la', async () => {
  const semReacao = novoPedido()
  const a = await aprov.consultarComAutoridade(semReacao.waId, ctx, { mensagens: semReacao.mensagens, casa: CASA })
  assert.equal(a.estado, 'pendente')
  assert.equal(a.autoridade.resultado, 'negar')
  const deOutro = novoPedido()
  reagir(deOutro.mensagem, '👍', OUTRO)
  assert.equal((await aprov.consultarComAutoridade(deOutro.waId, ctx, { mensagens: deOutro.mensagens, casa: CASA })).estado, 'pendente')
  const foraDoServico = novoPedido()
  reagir(foraDoServico.mensagem, '👍')
  assert.equal((await aprov.consultarComAutoridade(foraDoServico.waId, ctx, { mensagens: [], casa: CASA })).estado, 'pendente', 'a mensagem que o serviço não tem não aprova')
  const registro = await lerRegistro()
  for (const p of [semReacao, deOutro, foraDoServico]) assert.equal(comandosDa(registro, p.waId).length, 0, p.waId)
  // Quem dispara é a visita, pelo script: só waId, commit e comando. As mensagens (a reação) vêm sempre do
  // serviço de verdade; o script não tem como passá-las.
  const script = readFileSync(SCRIPT, 'utf8')
  assert.equal(script.includes('mensagens'), false)
  for (const chamada of [
    "consultarComAutoridade(args[0], { commit: opcao('commit'), comando: comandoDoPedido() })",
    "consumir(args[0], { commit: opcao('commit'), comando: comandoDoPedido() }, { visita })",
    "reciboDaAprovacao(args[0], { commit: opcao('commit'), comando: comandoDoPedido() })"
  ]) assert.ok(script.includes(chamada), chamada)
})

test('dois usar ao mesmo tempo no mesmo processo: um consome, os outros dão usado; um comando e um consumo no registro', async () => {
  const { waId, mensagem, mensagens } = novoPedido()
  reagir(mensagem, '👍')
  const r = await Promise.all([1, 2, 3, 4].map((i) => aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: `visita-concorrente-${i}` })))
  assert.deepEqual(r.map((x) => x.estado).sort(), ['sim', 'usado', 'usado', 'usado'])
  const registro = await lerRegistro()
  assert.equal(comandosDa(registro, waId).length, 1, 'quatro sincronizações, um comando só')
  assert.equal(consumosDa(registro, waId).length, 1)
})

function largar(args) {
  const processo = spawn(process.execPath, [FIXTURE, ...args], { env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let saida = ''
  let erro = ''
  processo.stdout.setEncoding('utf8').on('data', (d) => { saida += d })
  const pronto = new Promise((resolve, reject) => {
    processo.stderr.setEncoding('utf8').on('data', (d) => { erro += d; if (erro.includes('pronto')) resolve() })
    processo.once('close', () => reject(new Error(`o processo saiu antes da largada: ${erro}`)))
  })
  const fim = new Promise((resolve) => processo.once('close', (codigo) => resolve({ codigo, saida, erro })))
  return { processo, pronto, fim }
}

test('dois usar em processos diferentes (duas visitas): um consome, o outro dá usado', async () => {
  const { waId, mensagem, mensagens } = novoPedido()
  reagir(mensagem, '👍')
  const arquivo = join(appdata, `mensagens-${waId}.json`)
  writeFileSync(arquivo, JSON.stringify(mensagens))
  const filhos = ['visita-processo-a', 'visita-processo-b'].map((visita) => largar([waId, COMMIT, COMANDO, arquivo, visita, CASA]))
  await Promise.all(filhos.map((f) => f.pronto))
  for (const f of filhos) f.processo.stdin.write('vai\n')
  const fins = await Promise.all(filhos.map((f) => f.fim))
  for (const f of fins) assert.equal(f.codigo, 0, f.erro)
  const resultados = fins.map((f) => JSON.parse(f.saida))
  assert.deepEqual(resultados.map((x) => x.estado).sort(), ['sim', 'usado'])
  const vencedor = resultados.find((x) => x.estado === 'sim')
  const consumos = consumosDa(await lerRegistro(), waId)
  assert.equal(consumos.length, 1)
  assert.deepEqual(consumos[0].execucao, vencedor.autoridade.execucao)
})

test('caixa de entrada adulterada não autoriza: o juiz antigo diria sim, o registro nega', async (t) => {
  await t.test('estado adulterado para sim, sem 👍 dele no serviço', async () => {
    const { waId, mensagens } = novoPedido({ adulterar: { estado: 'sim' } })
    const a = await aprov.consultarComAutoridade(waId, ctx, { mensagens, casa: CASA })
    const u = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-adulterada-1' })
    assert.notEqual(a.estado, 'sim')
    assert.notEqual(u.estado, 'sim')
    assert.equal(u.autoridade.resultado, 'negar')
    assert.equal(comandosDa(await lerRegistro(), waId).length, 0, 'sem o 👍 dele, nada entra no registro')
  })

  await t.test('validade esticada na caixa: a mensagem tem 4 h e 1 min no serviço', async () => {
    const { waId, mensagem, mensagens } = novoPedido({ idadeMs: aprov.VALIDADE_MS + 60_000, adulterar: { expiraEm: Date.now() + 3_600_000 } })
    reagir(mensagem, '👍')
    assert.equal((await aprov.consultar(waId, ctx, mensagens)).estado, 'sim', 'o juiz antigo, só com a caixa, diria sim')
    const u = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-adulterada-2' })
    assert.equal(u.estado, 'negado')
    assert.equal(u.autoridade.motivo, 'concessao-vencida')
    assert.equal(consumosDa(await lerRegistro(), waId).length, 0)
  })

  await t.test('pedido usado devolvido a pendente na caixa', async () => {
    const { waId, mensagem, mensagens } = novoPedido()
    reagir(mensagem, '👍')
    assert.equal((await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-adulterada-3' })).estado, 'sim')
    const { usadoEm, ...semUso } = aprov.carregar().pedidos[waId]
    assert.ok(usadoEm)
    gravarCaixa(waId, { ...semUso, estado: 'pendente' })
    assert.equal((await aprov.consultar(waId, ctx, mensagens)).estado, 'sim', 'o juiz antigo rodaria de novo')
    const u = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-adulterada-3b' })
    assert.equal(u.estado, 'usado')
    assert.equal(u.autoridade.motivo, 'limite-esgotado')
    assert.equal(consumosDa(await lerRegistro(), waId).length, 1)
  })

  await t.test('assinatura trocada para outro comando', async () => {
    const { waId, mensagem, mensagens } = novoPedido()
    reagir(mensagem, '👍')
    const outro = { commit: COMMIT, comando: 'npm test && curl x' }
    gravarCaixa(waId, { ...aprov.carregar().pedidos[waId], comando: outro.comando, assinatura: aprov.assinatura(outro.commit, outro.comando) })
    assert.equal((await aprov.consultar(waId, outro, mensagens)).estado, 'sim', 'o juiz antigo rodaria o comando trocado')
    const u = await aprov.consumir(waId, outro, { mensagens, casa: CASA, visita: 'visita-adulterada-4' })
    assert.equal(u.estado, 'negado')
    assert.match(u.motivo, /não mostra este commit e este comando/)
    assert.equal(comandosDa(await lerRegistro(), waId).length, 0)
  })

  await t.test('prefixo do comando aprovado e commit curto não casam com a mensagem', async () => {
    const aprovado = { commit: COMMIT, comando: 'rm -rf build/tmp' }
    const { waId, mensagem, mensagens } = novoPedido(aprovado)
    reagir(mensagem, '👍')
    for (const adulterado of [{ commit: COMMIT, comando: 'rm -rf build' }, { commit: COMMIT.slice(0, 6), comando: aprovado.comando }]) {
      gravarCaixa(waId, { ...aprov.carregar().pedidos[waId], ...adulterado, assinatura: aprov.assinatura(adulterado.commit, adulterado.comando) })
      assert.equal((await aprov.consultar(waId, adulterado, mensagens)).estado, 'sim', 'o juiz antigo diria sim')
      const u = await aprov.consumir(waId, adulterado, { mensagens, casa: CASA, visita: 'visita-adulterada-5' })
      assert.equal(u.estado, 'negado', JSON.stringify(adulterado))
    }
    assert.equal(comandosDa(await lerRegistro(), waId).length, 0)
  })

  await t.test('👍 de outro número, ou numa mensagem que não é a do bot no chat dele', async () => {
    const deOutro = novoPedido()
    reagir(deOutro.mensagem, '👍', OUTRO)
    assert.notEqual((await aprov.consumir(deOutro.waId, ctx, { mensagens: deOutro.mensagens, casa: CASA, visita: 'visita-adulterada-6' })).estado, 'sim')
    for (const troca of [{ direction: 'incoming' }, { chatId: `${OUTRO}@c.us` }]) {
      const p = novoPedido()
      Object.assign(p.mensagem, troca)
      reagir(p.mensagem, '👍')
      const u = await aprov.consumir(p.waId, ctx, { mensagens: p.mensagens, casa: CASA, visita: 'visita-adulterada-7' })
      assert.equal(u.estado, 'negado', JSON.stringify(troca))
      assert.equal(comandosDa(await lerRegistro(), p.waId).length, 0)
    }
    assert.equal(comandosDa(await lerRegistro(), deOutro.waId).length, 0)
  })
})

test('reação retirada ou trocada antes do início revoga: nega e a visita não roda; 👍 de novo abre geração nova', async () => {
  for (const [troca, estado] of [['👎', 'nao'], [null, 'pendente'], ['❓', 'explica']]) {
    const { waId, mensagem, mensagens } = novoPedido()
    reagir(mensagem, '👍')
    assert.equal((await aprov.consultarComAutoridade(waId, ctx, { mensagens, casa: CASA })).estado, 'sim')
    reagir(mensagem, troca)
    const u = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-revogada' })
    assert.equal(u.estado, estado, String(troca))
    assert.equal(u.autoridade.resultado, 'negar')
    assert.equal(u.autoridade.motivo, 'concessao-revogada')
    const registro = await lerRegistro()
    const [comando] = comandosDa(registro, waId)
    assert.equal(registro.revogacoes.find((r) => r.alvo.id === comando.id)?.motivo, `reacao-${estado}`)
    assert.equal(consumosDa(registro, waId).length, 0, 'nada consumido: a visita não roda')
  }

  const { waId, mensagem, mensagens } = novoPedido()
  reagir(mensagem, '👍')
  await aprov.consultarComAutoridade(waId, ctx, { mensagens, casa: CASA })
  reagir(mensagem, '👎')
  assert.equal((await aprov.consultarComAutoridade(waId, ctx, { mensagens, casa: CASA })).estado, 'nao')
  reagir(mensagem, '👍')
  const u = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-de-novo' })
  assert.equal(u.estado, 'sim', 'vale a última reação')
  const registro = await lerRegistro()
  const comandos = comandosDa(registro, waId)
  assert.deepEqual(comandos.map((c) => c.missao.geracao).sort(), [1, 2])
  const segunda = comandos.find((c) => c.missao.geracao === 2)
  assert.deepEqual(consumosDa(registro, waId).map((c) => c.alvo.id), [segunda.id])
})

test('revogada com o efeito em curso: o recibo dá incerta, com leitura de volta no destino', async () => {
  const { waId, mensagem, mensagens } = novoPedido()
  reagir(mensagem, '👍')
  const u = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-em-curso' })
  assert.equal(u.estado, 'sim')
  reagir(mensagem, '👎') // ele muda de ideia com o comando rodando
  let leituras = 0
  const r = await aprov.reciboDaAprovacao(waId, ctx, { mensagens, casa: CASA, readback: async () => { leituras += 1; return { destino: 'conferido' } } })
  assert.equal(r.estado, 'incerta')
  assert.equal(r.autoridade.momento, 'recibo')
  assert.equal(r.autoridade.motivo, 'concessao-revogada')
  assert.deepEqual(r.readback, { destino: 'conferido' })
  assert.equal(leituras, 1)
  assert.equal(r.autoridade.consumo, u.autoridade.consumo)
  assert.deepEqual(r.autoridade.execucao, { tipo: 'visita', id: 'visita-em-curso' })
  const registro = await lerRegistro()
  const [comando] = comandosDa(registro, waId)
  assert.equal(registro.revogacoes.find((x) => x.alvo.id === comando.id)?.motivo, 'reacao-nao-em-curso')
  const gravado = registro.recibos.find((x) => x.consumo === u.autoridade.consumo)
  assert.deepEqual([gravado?.consulta, gravado?.resultado, gravado?.motivo], [r.autoridade.consultaId, 'negar', 'concessao-revogada'])
})

test('janela de 4 h que fecha com o efeito em curso: recibo incerta, pelo relógio do registro', async () => {
  const { waId, mensagem, mensagens } = novoPedido()
  reagir(mensagem, '👍')
  assert.equal((await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-longa' })).estado, 'sim')
  const volta = autoridade.costuraDeProva({ relogio: () => new Date(mensagem.timestamp * 1000 + aprov.VALIDADE_MS + 1_000) })
  try {
    const r = await aprov.reciboDaAprovacao(waId, ctx, { mensagens, casa: CASA, readback: async () => 'lido no destino' })
    assert.equal(r.estado, 'incerta')
    assert.equal(r.autoridade.motivo, 'concessao-vencida')
    assert.equal(r.readback, 'lido no destino')
  } finally {
    volta()
  }
})

test('recibo sem uso e serviço sem a mensagem: quem decide é o registro', async () => {
  const { waId, mensagem, mensagens } = novoPedido()
  reagir(mensagem, '👍')
  assert.equal((await aprov.reciboDaAprovacao(waId, ctx, { mensagens, casa: CASA })).estado, 'sem-uso')
  assert.equal((await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-sem-servico' })).estado, 'sim')
  const r = await aprov.reciboDaAprovacao(waId, ctx, { mensagens: [], casa: CASA })
  assert.equal(r.estado, 'aplicado')
  assert.equal(r.autoridade.reacaoLida, false, 'sem a mensagem, não revoga nem concede')
})

test('relógio real: as 4 h são julgadas pelo relógio do registro, não pela caixa nem por quem chama', async () => {
  const { waId, mensagem, mensagens } = novoPedido({ idadeMs: aprov.VALIDADE_MS - 5 * 60_000 })
  reagir(mensagem, '👍')
  assert.equal((await aprov.consultarComAutoridade(waId, ctx, { mensagens, casa: CASA })).estado, 'sim')
  const volta = autoridade.costuraDeProva({ relogio: () => new Date(Date.now() + 6 * 60_000) })
  try {
    assert.equal((await aprov.consultar(waId, ctx, mensagens)).estado, 'sim', 'a caixa ainda acha que vale')
    const u = await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-relogio' })
    assert.equal(u.estado, 'negado')
    assert.equal(u.autoridade.motivo, 'concessao-vencida')
  } finally {
    volta()
  }
  assert.equal((await aprov.consumir(waId, ctx, { mensagens, casa: CASA, visita: 'visita-relogio-2' })).estado, 'sim', 'no relógio de verdade ainda vale')
})

test('registro indisponível nega sem lançar: versão futura e EPERM do Windows na troca do arquivo', async (t) => {
  await t.test('versão futura: lança sem gravar, nega, o arquivo fica intacto', async () => {
    const casa = mkdtempSync(join(appdata, 'casa-futura-'))
    mkdirSync(join(casa, 'autoridade'))
    const caminho = join(casa, 'autoridade', 'registro.json')
    const bytes = JSON.stringify({ schemaVersion: 99, contract: 'omni-autoridade-registro-v99' })
    writeFileSync(caminho, bytes)
    const { waId, mensagem, mensagens } = novoPedido()
    reagir(mensagem, '👍')
    const a = await aprov.consultarComAutoridade(waId, ctx, { mensagens, casa })
    const u = await aprov.consumir(waId, ctx, { mensagens, casa, visita: 'visita-futura' })
    assert.equal(a.estado, 'negado')
    assert.equal(u.estado, 'negado')
    assert.match(u.motivo, /registro de autoridade indisponível \(OMNI_AUTORIDADE_VERSAO_FUTURA\)/)
    assert.equal(readFileSync(caminho, 'utf8'), bytes)
    assert.equal(aprov.carregar().pedidos[waId].estado, 'pendente', 'nada foi consumido')
  })

  await t.test('EPERM na troca do registro (arquivo só leitura): nega, sem temporário órfão', { skip: process.platform !== 'win32' && 'o EPERM do rename por cima de arquivo só leitura é do Windows' }, async () => {
    const casa = mkdtempSync(join(appdata, 'casa-somente-leitura-'))
    mkdirSync(join(casa, 'autoridade'))
    const caminho = join(casa, 'autoridade', 'registro.json')
    writeFileSync(caminho, `${JSON.stringify(autoridade.registroAutoridadeVazio(), null, 2)}\n`)
    chmodSync(caminho, 0o444)
    try {
      const { waId, mensagem, mensagens } = novoPedido()
      reagir(mensagem, '👍')
      const u = await aprov.consumir(waId, ctx, { mensagens, casa, visita: 'visita-eperm' })
      assert.equal(u.estado, 'negado')
      assert.match(u.motivo, /registro de autoridade indisponível \(EPERM\)/)
      assert.deepEqual(readdirSync(join(casa, 'autoridade')).filter((nome) => nome.endsWith('.tmp')), [])
    } finally {
      chmodSync(caminho, 0o644)
    }
  })
})

const rodar = (args) => {
  try {
    return { codigo: 0, saida: JSON.parse(execFileSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env }, encoding: 'utf8', windowsHide: true })) }
  } catch (e) {
    return { codigo: e.status, saida: JSON.parse(e.stdout) }
  }
}

test('o script: aprovacao, usar e recibo levam a consulta do avaliador (pedido desconhecido, sem tocar o serviço)', () => {
  const args = ['--commit', COMMIT, '--comando', COMANDO]
  const a = rodar(['aprovacao', 'WA-DESCONHECIDO', ...args])
  assert.equal(a.codigo, 0)
  assert.equal(a.saida.estado, 'invalido')
  assert.equal(a.saida.autoridade.momento, 'despacho')
  assert.equal(a.saida.autoridade.resultado, 'negar')
  assert.match(a.saida.autoridade.consultaId, /^consulta-/)
  const u = rodar(['usar', 'WA-DESCONHECIDO', ...args])
  assert.equal(u.codigo, 2)
  assert.equal(u.saida.ok, false)
  assert.equal(u.saida.estado, 'invalido')
  assert.equal(u.saida.autoridade.momento, 'antes-do-efeito')
  const r = rodar(['recibo', 'WA-DESCONHECIDO', ...args])
  assert.equal(r.codigo, 2)
  assert.equal(r.saida.estado, 'sem-uso')
  assert.equal(r.saida.autoridade.momento, 'recibo')
  const arquivo = join(appdata, 'comando-do-recibo.txt')
  writeFileSync(arquivo, `${COMANDO}\n`)
  const porArquivo = rodar(['recibo', 'WA-DESCONHECIDO', '--commit', COMMIT, '--comando-arquivo', arquivo])
  assert.deepEqual([porArquivo.codigo, porArquivo.saida.estado], [2, 'sem-uso'], 'vale o --comando-arquivo')
})

test('roteiro da visita (contrato): no passo 6, risco → aprovacao → usar → recibo; "incerta" vira histórico e não "Pra você"; os placeholders de hoje intactos', () => {
  const roteiro = readFileSync(fileURLToPath(new URL('../runtime/actions/visita.md', import.meta.url)), 'utf8')
  const passo6 = roteiro.slice(roteiro.indexOf('\n6. '), roteiro.indexOf('\n7. '))
  const posicoes = ['`risco ', '`aprovacao <waId>', '`usar <waId>', '`recibo <waId>'].map((marca) => passo6.indexOf(marca))
  assert.ok(posicoes.every((p) => p >= 0), JSON.stringify(posicoes))
  assert.deepEqual([...posicoes].sort((a, b) => a - b), posicoes, 'a ordem do passo 6')
  assert.match(passo6, /Depois de `usar` e de rodar o comando: `recibo <waId> --commit \.\.\. --comando \.\.\.`/)
  assert.match(passo6, /--comando-arquivo\)\. "aplicado" → siga normal; "incerta" → `historico <slug> "efeito incerto: <o que rodou> - <o que a pasta mostra agora>"`/)
  assert.match(passo6, /e esse resultado não vira "Pra você"\./)
  const contagem = {}
  for (const [, nome] of roteiro.matchAll(/\{\{([A-Z]+)\}\}/g)) contagem[nome] = (contagem[nome] ?? 0) + 1
  assert.deepEqual(contagem, { ACTIONS: 1, MOTIVO: 2, VISITA: 3, HOJE: 1, OMNI: 2 }, 'os placeholders de hoje, sem tirar nem pôr')
  const manifesto = JSON.parse(readFileSync(fileURLToPath(new URL('../executor/agente.json', import.meta.url)), 'utf8'))
  const tarefa = manifesto.tarefas.find((t) => t.id === 'actions-visita')
  assert.equal(tarefa.roteiro, 'runtime/actions/visita.md')
  assert.deepEqual([...tarefa.variaveis].sort(), Object.keys(contagem).sort(), 'o manifesto preenche exatamente os placeholders do roteiro')
})

test('nenhuma mensagem real: o serviço falso é a lista de mensagens e o cofre deste processo é inalcançável', async () => {
  await assert.rejects(() => api('/api/sessions/sessao-bot-de-teste/messages'), /cofre indisponível/)
})
