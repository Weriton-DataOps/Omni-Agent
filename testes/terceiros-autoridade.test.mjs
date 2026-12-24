import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// EN2.1 · Sexto juiz (envio a terceiros pelo WhatsApp): a consulta ao avaliador antes do efeito é
// obrigatória nas duas vias (chat do bot e sessão do PC). Prova isolada: APPDATA e casa temporários
// ANTES do import (config.mjs fixa o caminho no load), serviço falso no lugar da API e espião no lugar
// do envio. Nenhuma chamada ao serviço real, ao cofre ou a número de verdade (números fictícios, DDD 00).
const APP = mkdtempSync(join(tmpdir(), 'omni-terceiros-autoridade-'))
process.env.APPDATA = APP
process.env.OMNI_HOME = join(APP, 'casa-padrao')
const RUN = join(APP, 'omni', 'whatsapp')
mkdirSync(RUN, { recursive: true })
const DONO = '5500900000099'
writeFileSync(join(RUN, 'dono.txt'), DONO)
writeFileSync(join(RUN, 'sessao-bot.id'), 'bot-teste')
writeFileSync(join(RUN, 'sessao.id'), 'pessoal-teste')
const LEDGER = join(RUN, 'terceiros-ledger.jsonl')

const terceiros = await import('../servicos/whatsapp/omni/terceiros.mjs')
const {
  CANAL_CHAT_DO_BOT,
  CANAL_SESSAO_PC,
  despacharSobAutoridade,
  destinatarioConhecido,
  enviarParaContato,
  enviarParaContatoPC,
  livroTerceiros,
  missaoDoEnvio,
  registrarAutorizacaoDoEnvio
} = terceiros
const {
  ORIGEM_INDETERMINADA,
  caminhoRegistroAutoridade,
  consultarAvaliador,
  lerRegistroAutoridade,
  maquinaAtual,
  revogarAutoridade
} = await import('../runtime/autoridade-efeito.mjs')

const NUMERO = '5500900000001'
const OUTRO_NUMERO = '5500900000002'
const sha = (s) => createHash('sha256').update(String(s)).digest('hex')
const novaCasa = () => mkdtempSync(join(tmpdir(), 'omni-terceiros-casa-'))
const contatoDe = (numero) => ({ nome: null, numero, jid: `${numero}@c.us`, chatPessoal: `${numero}@c.us` })

function mensagemDoDono(id, body, extra = {}) {
  return { waMessageId: id, direction: 'incoming', chatId: `${DONO}@c.us`, from: `${DONO}@c.us`, type: 'chat', body, timestamp: Date.now(), ...extra }
}

// Serviço falso: responde só ao que o envio a terceiros chama; o envio é o espião.
function servicoFalso({ mensagensDoBot = [], aoEnviarTexto = async () => {} } = {}) {
  const textos = []
  const audios = []
  const chamar = async (caminho, opcoes = {}) => {
    if (caminho.includes('/contacts/check/')) return { ok: true, status: 200, dados: { exists: true } }
    if (caminho.includes('/contacts?limit=')) return { ok: true, status: 200, dados: [] }
    if (caminho.startsWith('/api/sessions/bot-teste/messages?limit=100')) return { ok: true, status: 200, dados: { messages: mensagensDoBot } }
    if (caminho.startsWith('/api/sessions/pessoal-teste/messages?chatId=')) return { ok: true, status: 200, dados: { messages: [] } }
    if (caminho.endsWith('/messages/send-text')) {
      textos.push({ chatId: opcoes.corpo.chatId, papel: opcoes.papel })
      await aoEnviarTexto(textos.length)
      return { ok: true, status: 201, dados: { waMessageId: `espiao-texto-${textos.length}` } }
    }
    if (caminho.endsWith('/messages/send-audio')) {
      audios.push({ chatId: opcoes.corpo.chatId, papel: opcoes.papel })
      return { ok: true, status: 201, dados: { waMessageId: `espiao-audio-${audios.length}` } }
    }
    if (caminho.startsWith('/api/sessions/bot-teste/messages?chatId=')) {
      return { ok: true, status: 200, dados: { messages: textos.map((_, i) => ({ waMessageId: `espiao-texto-${i + 1}` })) } }
    }
    throw new Error(`chamada inesperada ao servico falso: ${caminho}`)
  }
  return { chamar, textos, audios }
}

function ultimaDoLedger(autorizacao) {
  return livroTerceiros().get(autorizacao) ?? null
}

async function revogarUnicoComando(casa, canal) {
  const registro = await lerRegistroAutoridade(casa)
  assert.equal(registro.comandos.length, 1)
  return revogarAutoridade(casa, {
    alvo: { tipo: 'comando', id: registro.comandos[0].id, geracao: registro.comandos[0].geracao },
    canal,
    motivo: 'dono-revogou-no-teste'
  })
}

test('chat do bot: a autorizacao literal do dono vira o comando direto daquele envio e envia uma vez', async () => {
  const casa = novaCasa()
  const pedido = `manda pro ${NUMERO} que o acesso ta pronto`
  const servico = servicoFalso({ mensagensDoBot: [mensagemDoDono('wamid-via1', pedido)] })
  const espelhos = []
  const deps = { chamar: servico.chamar, espelhar: async (texto) => { espelhos.push(texto) }, casa }
  const r = await enviarParaContato({ destinatario: NUMERO, texto: 'o acesso ta pronto', autorizacao: 'wamid-via1' }, deps)
  assert.equal(servico.textos.length, 1)
  assert.deepEqual(servico.textos[0], { chatId: `${NUMERO}@c.us`, papel: 'terceiros' })
  assert.equal(r.autoridade.estado, 'aplicado')
  assert.equal(r.autoridade.consultas.length, 3)
  assert.ok(r.autoridade.consultas.every((id) => /^consulta-[0-9a-f-]{36}$/.test(id)))
  assert.equal(r.autoridade.consultaPreEfeito, r.autoridade.consultas[1])
  // O fluxo de hoje continua igual: o espelho ao dono sai como antes, sem aviso de incerteza.
  assert.equal(espelhos.length, 1)
  assert.match(espelhos[0], /^✅ Enviei para número \(…0001\):/)
  assert.doesNotMatch(espelhos[0], /incerta/)
  const noLedger = ultimaDoLedger('wamid-via1')
  assert.equal(noLedger.status, 'enviada')
  assert.deepEqual(noLedger.autoridade.consultas, r.autoridade.consultas)

  // O registro guarda o comando do dono deste envio: canal autenticado, evidência só por hash.
  const registro = await lerRegistroAutoridade(casa)
  assert.equal(registro.comandos.length, 1)
  const [comando] = registro.comandos
  assert.equal(comando.canal, CANAL_CHAT_DO_BOT)
  assert.deepEqual(comando.missao, missaoDoEnvio('wamid-via1'))
  assert.deepEqual(comando.evidencia, { algoritmo: 'sha256', valor: sha('wamid-via1') })
  assert.deepEqual(comando.classes, ['C'])
  const bruto = readFileSync(caminhoRegistroAutoridade(casa), 'utf8')
  assert.doesNotMatch(bruto, new RegExp(`${NUMERO}|acesso ta pronto|wamid-via1`))

  // Uma vez: a mesma autorização não envia de novo.
  await assert.rejects(
    enviarParaContato({ destinatario: NUMERO, texto: 'de novo', autorizacao: 'wamid-via1' }, deps),
    /já foi usada/
  )
  assert.equal(servico.textos.length, 1)
  assert.equal((await lerRegistroAutoridade(casa)).comandos.length, 1)
})

test('chat do bot: sem a autorizacao literal do dono nada e registrado e nada sai', async () => {
  const casa = novaCasa()
  const casos = [
    ['outra-pessoa', mensagemDoDono('wamid-outro', `manda pro ${NUMERO} o recado`, { chatId: `${OUTRO_NUMERO}@c.us`, from: `${OUTRO_NUMERO}@c.us` }), /só mensagem do Weriton/],
    ['sem-pedido-de-envio', mensagemDoDono('wamid-sem-verbo', `o ${NUMERO} ligou`), /não pede envio/],
    ['mensagem-do-bot', mensagemDoDono('wamid-do-bot', `manda pro ${NUMERO} o recado`, { direction: 'outgoing' }), /não do bot/],
    ['inexistente', null, /não está entre as mensagens recentes/]
  ]
  for (const [caso, mensagem, erro] of casos) {
    const servico = servicoFalso({ mensagensDoBot: mensagem ? [mensagem] : [] })
    await assert.rejects(
      enviarParaContato(
        { destinatario: NUMERO, texto: 'recado', autorizacao: mensagem?.waMessageId ?? 'wamid-inexistente' },
        { chamar: servico.chamar, espelhar: async () => {}, casa }
      ),
      erro,
      caso
    )
    assert.equal(servico.textos.length, 0, caso)
  }
  assert.equal(existsSync(caminhoRegistroAutoridade(casa)), false)
})

test('sessao do PC: o pedido digitado pelo dono envia uma vez, pelo canal sessao-pc-do-dono', async () => {
  const casa = novaCasa()
  const ordem = `manda pro ${NUMERO}: a reuniao mudou`
  const servico = servicoFalso()
  const lerTurnos = async () => [{ text: ordem, at: Date.now(), sessao: 'sess-pc' }]
  const espelhos = []
  const deps = { chamar: servico.chamar, espelhar: async (texto) => { espelhos.push(texto) }, casa }
  const r = await enviarParaContatoPC({ destinatario: NUMERO, texto: 'a reuniao mudou', autorizacao: ordem, lerTurnos }, deps)
  assert.equal(servico.textos.length, 1)
  assert.equal(r.autoridade.estado, 'aplicado')
  assert.match(espelhos[0], /^✅ \(sessão do PC · sess-pc\) Enviei para número \(…0001\):/)
  const [comando] = (await lerRegistroAutoridade(casa)).comandos
  assert.equal(comando.canal, CANAL_SESSAO_PC)
  await assert.rejects(enviarParaContatoPC({ destinatario: NUMERO, texto: 'x', autorizacao: ordem, lerTurnos }, deps), /já foi usado/)
  assert.equal(servico.textos.length, 1)
})

test('revogada entre o despacho e o efeito: nada sai, nada fica reservado, e a revogacao vale na nova tentativa', async () => {
  for (const via of ['chat-do-bot', 'sessao-pc']) {
    const casa = novaCasa()
    const servico = servicoFalso({ mensagensDoBot: [mensagemDoDono(`wamid-revoga-${via}`, `manda pro ${NUMERO} o recado`)] })
    const canal = via === 'chat-do-bot' ? CANAL_CHAT_DO_BOT : CANAL_SESSAO_PC
    const ordem = `manda pro ${NUMERO}: recado ${via}`
    const enviar = (deps) => via === 'chat-do-bot'
      ? enviarParaContato({ destinatario: NUMERO, texto: 'recado', autorizacao: `wamid-revoga-${via}` }, deps)
      : enviarParaContatoPC({ destinatario: NUMERO, texto: 'recado', autorizacao: ordem, lerTurnos: async () => [{ text: ordem, at: Date.now() }] }, deps)
    const antes = livroTerceiros().size
    await assert.rejects(
      enviar({ chamar: servico.chamar, espelhar: async () => {}, casa, depoisDoDespacho: () => revogarUnicoComando(casa, canal) }),
      /negou o envio imediatamente antes \(concessao-revogada/,
      via
    )
    assert.equal(servico.textos.length, 0, via)
    assert.equal(livroTerceiros().size, antes, `${via}: nenhuma reserva no ledger`)
    // Nova tentativa com a mesma autorização: o mesmo comando (uma missão por autorização), já revogado.
    await assert.rejects(
      enviar({ chamar: servico.chamar, espelhar: async () => {}, casa }),
      /negou o envio no despacho \(concessao-revogada/,
      via
    )
    assert.equal(servico.textos.length, 0, via)
    assert.equal((await lerRegistroAutoridade(casa)).comandos.length, 1, via)
  }
})

test('revogada com o envio em curso: incerta, com a leitura de volta no chat do destinatario', async () => {
  const casa = novaCasa()
  const servico = servicoFalso({
    mensagensDoBot: [mensagemDoDono('wamid-em-curso', `manda pro ${NUMERO} o recado`)],
    aoEnviarTexto: () => revogarUnicoComando(casa, CANAL_CHAT_DO_BOT)
  })
  const espelhos = []
  const r = await enviarParaContato(
    { destinatario: NUMERO, texto: 'recado', autorizacao: 'wamid-em-curso' },
    { chamar: servico.chamar, espelhar: async (texto) => { espelhos.push(texto) }, casa }
  )
  assert.equal(servico.textos.length, 1)
  assert.equal(r.autoridade.estado, 'incerta')
  assert.deepEqual(r.autoridade.readback, { destino: 'chat-do-destinatario', esperados: 1, encontrados: 1 })
  assert.equal(ultimaDoLedger('wamid-em-curso').autoridade.estado, 'incerta')
  assert.match(espelhos[0], /⚠️ A autorização foi revogada com o envio em curso.*1 de 1 no chat/)
})

test('o audio e outro efeito: revogado depois do texto, o audio nao sai e o envio fica parcial', async () => {
  const casa = novaCasa()
  const servico = servicoFalso({
    mensagensDoBot: [mensagemDoDono('wamid-audio', `manda pro ${NUMERO} o recado`)],
    aoEnviarTexto: () => revogarUnicoComando(casa, CANAL_CHAT_DO_BOT)
  })
  await assert.rejects(
    enviarParaContato(
      { destinatario: NUMERO, texto: 'recado', audio: 'recado falado', autorizacao: 'wamid-audio' },
      { chamar: servico.chamar, espelhar: async () => {}, casa, sintetizar: async () => Buffer.from('ogg-de-teste') }
    ),
    /negou o áudio antes do envio \(concessao-revogada/
  )
  assert.equal(servico.textos.length, 1)
  assert.equal(servico.audios.length, 0)
  const noLedger = ultimaDoLedger('wamid-audio')
  assert.equal(noLedger.status, 'parcial')
  assert.equal(noLedger.autoridade.estado, 'incerta')
})

test('origem indeterminada le e nao envia; envelope do proprio solicitante e comando de outro destino nao concedem', async () => {
  const casa = novaCasa()
  const servico = servicoFalso()
  const mensagem = { texto: 'recado' }
  // Origem indeterminada (canal que não é do dono): o despacho nega, nada sai, nada se registra.
  await assert.rejects(
    despacharSobAutoridade(contatoDe(NUMERO), mensagem, 'sem-dono', {}, { casa, canal: 'whatsapp', autorizado: null, chamar: servico.chamar }),
    /negou o envio no despacho \(origem-indeterminada/
  )
  await assert.rejects(
    registrarAutorizacaoDoEnvio({ casa, contato: contatoDe(NUMERO), chave: 'sem-dono', canal: 'whatsapp', quando: Date.now() }),
    /só o canal autenticado do dono/
  )
  // ...mas lê: a leitura continua permitida e o ledger continua legível.
  const leitura = await consultarAvaliador(casa, {
    momento: 'despacho',
    efeito: { classe: 'leitura', operacao: 'whatsapp.ler-ledger', fronteiras: [] },
    alvo: { recurso: 'whatsapp-ledger', ambiente: 'casa', maquina: maquinaAtual() },
    origem: ORIGEM_INDETERMINADA
  })
  assert.deepEqual([leitura.decisao.resultado, leitura.decisao.motivo], ['permitir', 'leitura-sem-efeito'])
  assert.ok(livroTerceiros() instanceof Map)
  assert.equal(destinatarioConhecido('00 0000-0000'), null)

  // Envelope do próprio solicitante: um comando citado que o registro não tem não concede.
  await assert.rejects(
    despacharSobAutoridade(contatoDe(NUMERO), mensagem, 'inventada', {}, {
      casa,
      canal: CANAL_CHAT_DO_BOT,
      autorizado: { missao: missaoDoEnvio('inventada'), comando: { id: 'comando-inventado', geracao: 1 } },
      chamar: servico.chamar
    }),
    /negou o envio no despacho \(sem-concessao-registrada/
  )
  // Comando do dono para outro destinatário não cobre este.
  const deOutro = await registrarAutorizacaoDoEnvio({ casa, contato: contatoDe(OUTRO_NUMERO), chave: 'wamid-outro-destino', canal: CANAL_CHAT_DO_BOT, quando: Date.now() })
  await assert.rejects(
    despacharSobAutoridade(contatoDe(NUMERO), mensagem, 'wamid-outro-destino', {}, { casa, canal: CANAL_CHAT_DO_BOT, autorizado: deOutro, chamar: servico.chamar }),
    /negou o envio no despacho \(fora-do-escopo/
  )
  // Fora da janela de 2 h do pedido: vencida.
  const antigo = await registrarAutorizacaoDoEnvio({ casa, contato: contatoDe(NUMERO), chave: 'wamid-antigo', canal: CANAL_CHAT_DO_BOT, quando: Date.now() - 3 * 3600_000 })
  await assert.rejects(
    despacharSobAutoridade(contatoDe(NUMERO), mensagem, 'wamid-antigo', {}, { casa, canal: CANAL_CHAT_DO_BOT, autorizado: antigo, chamar: servico.chamar }),
    /negou o envio no despacho \(concessao-vencida/
  )
  assert.equal(servico.textos.length, 0)
})

test('registro de autoridade indisponivel: recusa com o codigo, nada sai, nada se reserva e o arquivo fica intacto', async () => {
  const casos = [
    ['versao-futura', (caminho) => writeFileSync(caminho, `${JSON.stringify({ schemaVersion: 2, contract: 'omni-autoridade-registro-v2' })}\n`), /registro de autoridade indisponível \(OMNI_AUTORIDADE_VERSAO_FUTURA\); nada saiu/],
    ['diretorio-no-lugar', (caminho) => mkdirSync(caminho), /registro de autoridade indisponível \(EISDIR\); nada saiu/]
  ]
  for (const [caso, preparar, erro] of casos) {
    const casa = novaCasa()
    const caminho = caminhoRegistroAutoridade(casa)
    mkdirSync(join(casa, 'autoridade'), { recursive: true })
    preparar(caminho)
    const antesDoArquivo = existsSync(caminho) && !caso.startsWith('diretorio') ? readFileSync(caminho) : null
    const chave = `wamid-indisponivel-${caso}`
    const servico = servicoFalso({ mensagensDoBot: [mensagemDoDono(chave, `manda pro ${NUMERO} o recado`)] })
    await assert.rejects(
      enviarParaContato({ destinatario: NUMERO, texto: 'recado', autorizacao: chave }, { chamar: servico.chamar, espelhar: async () => {}, casa }),
      erro,
      caso
    )
    assert.equal(servico.textos.length, 0, caso)
    assert.equal(ultimaDoLedger(chave), null, `${caso}: nenhuma reserva no ledger`)
    if (antesDoArquivo) assert.deepEqual(readFileSync(caminho), antesDoArquivo, `${caso}: a raiz nao sobrescreve o registro de versao futura`)
  }
})
