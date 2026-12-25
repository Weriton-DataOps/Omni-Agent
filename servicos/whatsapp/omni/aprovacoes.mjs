// Omni — aprovação por reação (21/10). A visita do Actions pede antes de rodar código de terceiro ou algo
// pago: manda ao Weriton uma mensagem de risco e espera a reação dele NAQUELA mensagem.
//   👍 roda · 👎 não · ❓ explica (a visita manda o detalhe e espera nova reação) · resposta em texto
//   citando a mensagem = "outra resposta" (a ponte grava aqui e a visita segue o texto)
// Só vale vindo do número dele, naquela mensagem, uma vez, antes de expirar e para o mesmo commit e
// comando do pedido. Reação retirada antes do início cancela; trocada, vale a última; emoji fora da
// tabela não autoriza nada. O motor já guarda as reações em metadata.reactions da mensagem.
//
// EN2.1 · sétimo juiz (achado no EN2.1; errata do inventário do EN2.4). Quem decide se a visita roda
// deixou de ser este arquivo: o 👍 do dono, pelo número dele e NAQUELA mensagem, vira comando direto no
// registro de autoridade da casa (fonte única), com escopo fechado: só a assinatura commit+comando que
// ele viu na mensagem, uso único e 4 h contadas da mensagem no serviço, pelo relógio real.
// aprovacoes.json segue como caixa de entrada e evidência (pedidos, textos, reações) e nunca mais
// decide: adulterá-lo não autoriza nada. Reação retirada, trocada por 👎 ou ❓ antes do uso revoga o
// comando (nega; a visita não roda); 👍 de novo abre uma geração nova (vale a última). O consumo é único
// dentro do registro, sob lock, e leva o ID da visita. O recibo (terceiro momento) é reciboDaAprovacao
// (subcomando `recibo` do scripts/omni-actions.mjs, que o roteiro runtime/actions/visita.md manda chamar
// depois de rodar): reação que saiu ou mudou com o efeito em curso revoga, o recibo negado deixa o efeito
// incerto, com leitura de volta, e o recibo fica gravado no registro com o ID da consulta, ligado ao
// consumo. A visita é uma sessão de modelo: que ela obedeça ao roteiro só se prova no uso real.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { arquivo, api, sessaoBot, dono, usuario, enviarAoDono, anotar } from './config.mjs'
import {
  FONTE_PEDIDO_DO_DONO,
  casaDaAutoridade,
  consultarAvaliador,
  consumirComandoDoDono,
  lerRegistroAutoridade,
  maquinaAtual,
  origemDoDono,
  registrarPedidoDoDono,
  registrarReciboDoConsumo,
  resumoDaConsulta,
  revogarAutoridade
} from '../../../runtime/autoridade-efeito.mjs'

const REGISTRO = () => arquivo('aprovacoes.json')
export const VALIDADE_MS = 4 * 3600_000
const SIM = /^👍(?:[\u{1F3FB}-\u{1F3FF}])?$/u
const NAO = /^👎(?:[\u{1F3FB}-\u{1F3FF}])?$/u
const EXPLICA = /^[❓❔](?:️)?$/u

export function carregar() {
  try { return JSON.parse(readFileSync(REGISTRO(), 'utf8')) } catch { return { pedidos: {} } }
}
function guardar(reg) {
  const tmp = `${REGISTRO()}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(reg, null, 2))
  renameSync(tmp, REGISTRO())
}

export const assinatura = (commit, comando) => createHash('sha256').update(`${String(commit).trim()}\n${String(comando).trim()}`).digest('hex')

export function textoDoPedido(p) {
  return [
    `⚠️ *Actions · pedido de risco* — ${p.titulo}`,
    '',
    `*O que é:* ${p.repo} @ ${String(p.commit).slice(0, 12)}`,
    `*O que vai rodar:* ${p.comando}`,
    `*O que pode tocar:* ${p.toca}`,
    `*Risco:* ${p.nivel}`,
    '',
    'Reaja nesta mensagem: 👍 roda / 👎 não / ❓ explica / responda pra outra coisa.',
    `Vale uma vez, só para este commit, até ${new Date(p.expiraEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`,
  ].join('\n')
}

// Decisão pura (testável): pedido + reações já resolvidas para telefone → estado.
//   reacoes: [{ fone, emoji }] — a do dono é a única que conta
export function decidir(pedido, reacoes, { donoFone, agora = Date.now(), commit, comando } = {}) {
  if (!pedido) return { estado: 'invalido', motivo: 'pedido desconhecido' }
  if (commit !== undefined && assinatura(commit, comando) !== pedido.assinatura) return { estado: 'invalido', motivo: 'o código ou o comando mudou: precisa de pedido novo' }
  if (pedido.estado === 'usado') return { estado: 'usado', motivo: 'esta aprovação já foi usada' }
  if (pedido.estado === 'cancelado') return { estado: 'cancelado', motivo: 'pedido cancelado' }
  if (agora > pedido.expiraEm) return { estado: 'expirado', motivo: 'passou da validade' }
  const dele = (reacoes || []).filter(r => r && r.fone && r.fone === donoFone && r.emoji)
  const emoji = dele.length ? dele[dele.length - 1].emoji : ''
  if (emoji && SIM.test(emoji)) return { estado: 'sim' }
  if (emoji && NAO.test(emoji)) return { estado: 'nao' }
  if (emoji && EXPLICA.test(emoji)) return { estado: 'explica', jaExplicado: !!pedido.explicadoEm }
  if (pedido.resposta?.texto) return { estado: 'outra', texto: pedido.resposta.texto }
  if (emoji) return { estado: 'pendente', motivo: `emoji fora da tabela (${emoji}) não autoriza nada` }
  return { estado: 'pendente', motivo: 'sem reação dele ainda' }
}

// metadata.reactions: { senderJid: emoji }. O jid pode ser @lid: resolve para telefone pela API.
async function resolver(reactions) {
  const saida = []
  for (const [jid, emoji] of Object.entries(reactions || {})) {
    let fone = usuario(jid)
    if (String(jid).endsWith('@lid')) {
      const r = await api(`/api/sessions/${sessaoBot()}/contacts/${encodeURIComponent(jid)}/phone`)
      fone = r.ok ? usuario(r.dados?.phone || r.dados?.phoneNumber || r.dados?.number || '') : ''
    }
    saida.push({ fone: String(fone).replace(/\D/g, ''), emoji: String(emoji || '') })
  }
  return saida
}

export async function reacoesDa(waId, mensagens) {
  let lista = mensagens
  if (!lista) {
    const r = await api(`/api/sessions/${sessaoBot()}/messages?limit=200&inlineMedia=false`)
    if (!r.ok) throw new Error(`não consegui ler as mensagens do bot (HTTP ${r.status})`)
    lista = r.dados?.messages || []
  }
  const m = lista.find(x => x.waMessageId === waId)
  return m ? resolver(m.metadata?.reactions) : null
}

export async function pedir({ titulo, repo, commit, comando, toca, nivel, visita = '' }) {
  for (const [k, v] of Object.entries({ titulo, repo, commit, comando, toca, nivel })) if (!String(v || '').trim()) throw new Error(`falta ${k}`)
  if (!/^(baixo|médio|medio|alto)$/i.test(nivel)) throw new Error('nível: baixo, médio ou alto')
  const reg = carregar()
  if (visita && Object.values(reg.pedidos).some(p => p.visita === visita)) throw new Error('esta visita já fez o seu pedido de risco (um por visita)')
  const agora = Date.now()
  const pedido = { titulo, repo, commit: String(commit).trim(), comando: String(comando).trim(), toca, nivel, visita, criadoEm: agora, expiraEm: agora + VALIDADE_MS, estado: 'pendente', assinatura: assinatura(commit, comando) }
  const waId = await enviarAoDono(textoDoPedido(pedido))
  anotar({ waMessageId: waId, identidade: 'Actions · visita', tipo: 'pedido-de-risco' })
  reg.pedidos[waId] = pedido
  guardar(reg)
  return { waId, expiraEm: pedido.expiraEm }
}

export async function consultar(waId, { commit, comando } = {}, mensagens) {
  const reg = carregar()
  const pedido = reg.pedidos[waId]
  const reacoes = pedido ? await reacoesDa(waId, mensagens) : []
  return decidir(pedido, reacoes || [], { donoFone: dono(), commit, comando })
}

export const CANAL_DA_REACAO = 'canal-autenticado-do-dono'
export const OPERACAO_RODAR_APROVADO = 'actions.rodar-aprovado'
// Classe F: só o comando direto do dono cobre; nenhuma concessão nem delegação chega aqui.
export const EFEITO_DA_APROVACAO = Object.freeze({ classe: 'F', fronteiras: Object.freeze([]) })
const ESTADOS_QUE_REVOGAM = Object.freeze(['nao', 'pendente', 'explica', 'outra'])
const sha = (s) => createHash('sha256').update(String(s)).digest('hex')
const instante = (m) => (m.timestamp > 1e12 ? m.timestamp : m.timestamp * 1000)
export const missaoDaAprovacao = (waId) => `aprovacao-${sha(waId).slice(0, 40)}`
export const recursoDaAprovacao = (commit, comando) => `aprovacao-actions:${assinatura(commit, comando)}`

async function noServico(waId, mensagens) {
  let lista = mensagens
  if (!lista) {
    const r = await api(`/api/sessions/${sessaoBot()}/messages?limit=200&inlineMedia=false`)
    if (!r.ok) throw new Error(`não consegui ler as mensagens do bot (HTTP ${r.status})`)
    lista = r.dados?.messages || []
  }
  const mensagem = lista.find(x => x.waMessageId === waId) ?? null
  return { mensagem, reacoes: mensagem ? await resolver(mensagem.metadata?.reactions) : [] }
}

// O que ele viu: a mensagem de risco é a do bot, no chat dele, e mostra exatamente este commit e este
// comando. O trecho é ancorado nas linhas vizinhas do textoDoPedido: prefixo não casa (aprovado
// "rm -rf build/tmp" não vale para "rm -rf build"; commit curto não vale pelo longo).
function evidenciaDaMensagem(mensagem, { commit, comando }) {
  if (!mensagem || mensagem.direction !== 'outgoing' || usuario(mensagem.chatId) !== dono()) return false
  const corpo = String(mensagem.body || '')
  const trecho = `@ ${String(commit).trim().slice(0, 12)}\n*O que vai rodar:* ${String(comando).trim()}\n*O que pode tocar:* `
  return corpo.includes(trecho) && Number.isFinite(instante(mensagem))
}

function pedidoDaAprovacao({ commit, comando, comandoDoDono, momento }) {
  return {
    momento,
    efeito: { classe: EFEITO_DA_APROVACAO.classe, operacao: OPERACAO_RODAR_APROVADO, fronteiras: [...EFEITO_DA_APROVACAO.fronteiras] },
    alvo: { recurso: recursoDaAprovacao(commit, comando), ambiente: 'casa', maquina: maquinaAtual() },
    origem: origemDoDono(CANAL_DA_REACAO),
    geracao: comandoDoDono ? { tipo: 'missao', id: comandoDoDono.missao.id, geracao: comandoDoDono.missao.geracao } : null,
    concessaoCitada: comandoDoDono ? { id: comandoDoDono.id, geracao: comandoDoDono.geracao } : null
  }
}

// O registro acompanha a reação dele: 👍 garante o comando (geração nova se a anterior foi revogada);
// reação que saiu ou mudou revoga o comando vigente. Uso único vale para a aprovação inteira.
// `comando` é o que pode ser usado; `citado` é a última geração da aprovação (vigente, revogada ou
// consumida), para a consulta dizer o motivo de verdade (revogada, esgotada) e não "outra missão".
async function sincronizarComando({ waId, commit, comando, estado, mensagem, casa }) {
  const missaoId = missaoDaAprovacao(waId)
  const registro = await lerRegistroAutoridade(casa)
  const daMissao = registro.comandos.filter(c => c.missao.id === missaoId).sort((a, b) => b.missao.geracao - a.missao.geracao)
  const ultima = daMissao[0] ?? null
  const foiRevogada = c => registro.revogacoes.some(r => r.alvo.tipo === 'comando' && r.alvo.id === c.id && r.alvo.geracao === c.geracao)
  const consumida = registro.consumos.some(u => daMissao.some(c => c.id === u.alvo.id && c.geracao === u.alvo.geracao))
  if (estado === 'sim') {
    if (consumida) return { comando: null, citado: ultima, usado: true, motivo: 'esta aprovação já foi usada' }
    if (!evidenciaDaMensagem(mensagem, { commit, comando })) {
      return { comando: null, citado: ultima, motivo: 'a mensagem que ele aprovou não mostra este commit e este comando' }
    }
    if (ultima && !foiRevogada(ultima)) return { comando: ultima, citado: ultima }
    const quando = instante(mensagem)
    // EN2.2: o polegar do número do dono é o pedido dele com origem verificada; entra pela porta única.
    const novo = await registrarPedidoDoDono(casa, {
      fonte: { tipo: FONTE_PEDIDO_DO_DONO, origem: origemDoDono(CANAL_DA_REACAO) },
      comando: {
        missao: { id: missaoId, geracao: (ultima?.missao.geracao ?? 0) + 1 },
        classes: [EFEITO_DA_APROVACAO.classe],
        alvos: [{ recurso: recursoDaAprovacao(commit, comando), operacoes: [OPERACAO_RODAR_APROVADO], ambiente: 'casa' }],
        janela: { de: new Date(quando).toISOString(), ate: new Date(quando + VALIDADE_MS).toISOString() },
        canal: CANAL_DA_REACAO,
        evidencia: { algoritmo: 'sha256', valor: sha(waId) },
        usoUnico: true
      }
    }, { unicoPorMissao: true })
    return { comando: novo, citado: novo }
  }
  if (ultima && !foiRevogada(ultima) && !consumida && ESTADOS_QUE_REVOGAM.includes(estado)) {
    await revogarAutoridade(casa, { alvo: { tipo: 'comando', id: ultima.id, geracao: ultima.geracao }, canal: CANAL_DA_REACAO, motivo: `reacao-${estado}` })
    return { comando: null, citado: ultima, revogado: true }
  }
  return { comando: null, citado: ultima }
}

async function autoridadeDaAprovacao(waId, { commit, comando }, { mensagens, casa }) {
  if (!String(commit ?? '').trim() || !String(comando ?? '').trim()) {
    return { d: { estado: 'invalido', motivo: 'falta o commit ou o comando do pedido' }, sinc: { comando: null, citado: null } }
  }
  const pedido = carregar().pedidos[waId]
  const { mensagem, reacoes } = pedido ? await noServico(waId, mensagens) : { mensagem: null, reacoes: [] }
  const d = decidir(pedido, reacoes, { donoFone: dono(), commit, comando })
  try {
    return { d, sinc: await sincronizarComando({ waId, commit, comando, estado: d.estado, mensagem, casa }) }
  } catch (e) {
    return { d, sinc: { comando: null, citado: null, motivo: `registro de autoridade indisponível (${e?.code || e?.name || 'erro'})` } }
  }
}

function negadoPeloRegistro(sinc, consulta, momento) {
  return {
    estado: sinc.usado ? 'usado' : 'negado',
    motivo: sinc.motivo ?? `o registro de autoridade negou ${momento} (${consulta.decisao.motivo})`
  }
}

// Estado do pedido para a visita (não consome): leva a consulta do despacho, e o "sim" só sai se o
// registro também permitir.
export async function consultarComAutoridade(waId, { commit, comando } = {}, { mensagens, casa = casaDaAutoridade() } = {}) {
  const { d, sinc } = await autoridadeDaAprovacao(waId, { commit, comando }, { mensagens, casa })
  const consulta = await consultarAvaliador(casa, pedidoDaAprovacao({ commit, comando, comandoDoDono: sinc.comando ?? sinc.citado, momento: 'despacho' }))
  const autoridade = resumoDaConsulta(consulta)
  if (d.estado !== 'sim') return { ...d, autoridade }
  if (consulta.decisao.resultado !== 'permitir') return { ...negadoPeloRegistro(sinc, consulta, 'no despacho'), autoridade }
  return { ...d, autoridade }
}

// usar a aprovação: só passa com 👍 válido E o registro permitindo imediatamente antes do efeito; a
// consulta e o consumo saem da mesma leitura do registro, sob lock (vale uma vez, mesmo com dois `usar`
// ao mesmo tempo). aprovacoes.json só recebe a marca de usado, como evidência.
export async function consumir(waId, { commit, comando } = {}, { mensagens, casa = casaDaAutoridade(), visita = process.env.OMNI_VISITA_ID || '' } = {}) {
  const { d, sinc } = await autoridadeDaAprovacao(waId, { commit, comando }, { mensagens, casa })
  const pedido = pedidoDaAprovacao({ commit, comando, comandoDoDono: sinc.comando ?? sinc.citado, momento: 'antes-do-efeito' })
  if (d.estado !== 'sim' || !sinc.comando) {
    const consulta = await consultarAvaliador(casa, pedido)
    const autoridade = resumoDaConsulta(consulta)
    return d.estado !== 'sim' ? { ...d, autoridade } : { ...negadoPeloRegistro(sinc, consulta, 'imediatamente antes'), autoridade }
  }
  const execucao = /^\S{1,300}$/.test(String(visita)) ? { tipo: 'visita', id: String(visita) } : null
  const r = await consumirComandoDoDono(casa, { pedido, comando: { id: sinc.comando.id, geracao: sinc.comando.geracao }, execucao })
  const autoridade = { ...resumoDaConsulta(r), consumo: r.consumo?.id ?? null, execucao }
  if (!r.consumo) {
    return r.decisao.motivo === 'limite-esgotado'
      ? { estado: 'usado', motivo: 'esta aprovação já foi usada', autoridade }
      : { ...negadoPeloRegistro({}, r, 'imediatamente antes'), autoridade }
  }
  const reg = carregar()
  if (reg.pedidos[waId]) {
    reg.pedidos[waId].estado = 'usado'
    reg.pedidos[waId].usadoEm = Date.now()
    guardar(reg)
  }
  return { estado: 'sim', usado: true, autoridade }
}

function reciboJaGravado(recibo, consumo) {
  const autoridade = {
    consultaId: recibo.consulta, momento: 'recibo', resultado: recibo.resultado, motivo: recibo.motivo,
    recibo: recibo.id, consumo: consumo.id, execucao: consumo.execucao, jaGravado: true
  }
  return recibo.resultado === 'permitir'
    ? { estado: 'aplicado', autoridade }
    : { estado: 'incerta', motivo: `o registro de autoridade negou o recibo (${recibo.motivo})`, readback: null, autoridade }
}

// A reação dele agora, sem passar pelo estado da caixa de entrada (que já diz "usado" depois do uso).
function reacaoDoDono(reacoes) {
  const dele = (reacoes || []).filter(r => r && r.fone && r.fone === dono() && r.emoji)
  const emoji = dele.length ? dele[dele.length - 1].emoji : ''
  if (emoji && SIM.test(emoji)) return 'sim'
  if (emoji && NAO.test(emoji)) return 'nao'
  if (emoji && EXPLICA.test(emoji)) return 'explica'
  return 'pendente'
}

// Recibo do uso (terceiro momento), depois de rodar o comando. Reação que saiu ou mudou com o efeito em
// curso revoga o comando consumido; o recibo negado (revogado, ou a janela de 4 h fechou no meio) deixa
// o efeito incerto, com a leitura de volta no destino (`readback`, de quem chama). Serviço fora do ar não
// revoga nem concede: quem decide é o registro. O recibo fica gravado no registro com o ID da consulta,
// ligado ao consumo (que leva a visita): o primeiro vale, e chamar de novo devolve o gravado. Nunca lança.
export async function reciboDaAprovacao(waId, { commit, comando } = {}, { mensagens, casa = casaDaAutoridade(), readback } = {}) {
  if (!String(commit ?? '').trim() || !String(comando ?? '').trim()) {
    return { estado: 'invalido', motivo: 'falta o commit ou o comando do pedido' }
  }
  let usado = null
  let motivoDoRegistro = null
  try {
    const registro = await lerRegistroAutoridade(casa)
    const daMissao = registro.comandos.filter(c => c.missao.id === missaoDaAprovacao(waId))
    const consumo = registro.consumos.find(u => daMissao.some(c => c.id === u.alvo.id && c.geracao === u.alvo.geracao)) ?? null
    if (consumo) {
      const alvo = daMissao.find(c => c.id === consumo.alvo.id && c.geracao === consumo.alvo.geracao)
      const revogado = registro.revogacoes.some(r => r.alvo.tipo === 'comando' && r.alvo.id === alvo.id && r.alvo.geracao === alvo.geracao)
      usado = { consumo, comando: alvo, revogado, recibo: registro.recibos.find(r => r.consumo === consumo.id) ?? null }
    }
  } catch (e) {
    motivoDoRegistro = `registro de autoridade indisponível (${e?.code || e?.name || 'erro'})`
  }
  if (usado?.recibo) return reciboJaGravado(usado.recibo, usado.consumo)
  let reacaoLida = false
  if (usado && !usado.revogado) {
    try {
      const { mensagem, reacoes } = await noServico(waId, mensagens)
      reacaoLida = !!mensagem
      const agora = mensagem ? reacaoDoDono(reacoes) : 'sim'
      if (agora !== 'sim') {
        await revogarAutoridade(casa, { alvo: { tipo: 'comando', id: usado.comando.id, geracao: usado.comando.geracao }, canal: CANAL_DA_REACAO, motivo: `reacao-${agora}-em-curso` })
      }
    } catch { /* serviço ou registro fora do ar: o recibo abaixo decide pelo registro */ }
  }
  const consulta = await consultarAvaliador(casa, pedidoDaAprovacao({ commit, comando, comandoDoDono: usado?.comando ?? null, momento: 'recibo' }))
  let recibo = null
  if (usado) {
    try { recibo = await registrarReciboDoConsumo(casa, { consumo: usado.consumo.id, consulta }) } catch { recibo = null }
    // Outro recibo do mesmo uso gravou primeiro: vale o gravado.
    if (recibo && recibo.consulta !== consulta.decisao.consultaId) return reciboJaGravado(recibo, usado.consumo)
  }
  const autoridade = {
    ...resumoDaConsulta(consulta),
    recibo: recibo?.id ?? null,
    consumo: usado?.consumo.id ?? null,
    execucao: usado?.consumo.execucao ?? null,
    reacaoLida
  }
  if (!usado && !motivoDoRegistro) return { estado: 'sem-uso', motivo: 'nenhum uso desta aprovação no registro', autoridade }
  if (usado && consulta.decisao.resultado === 'permitir') return { estado: 'aplicado', autoridade }
  let leitura = null
  if (typeof readback === 'function') {
    try { leitura = await readback() } catch { leitura = null }
  }
  return {
    estado: 'incerta',
    motivo: motivoDoRegistro ?? `o registro de autoridade negou o recibo (${consulta.decisao.motivo})`,
    readback: leitura,
    autoridade
  }
}

export async function explicar(waId, texto) {
  const reg = carregar()
  if (!reg.pedidos[waId]) throw new Error('pedido desconhecido')
  await enviarAoDono(`ℹ️ ${String(texto).trim()}\n\nSe ficou claro, troque a reação na mensagem do pedido: 👍 roda / 👎 não.`, waId)
  reg.pedidos[waId].explicadoEm = Date.now()
  guardar(reg)
}

// a ponte chama quando ele responde em texto citando o pedido; devolve true se era um pedido pendente
export function registrarResposta(waId, texto) {
  const reg = carregar()
  const p = reg.pedidos[waId]
  if (!p || p.estado !== 'pendente' || Date.now() > p.expiraEm) return false
  p.resposta = { texto: String(texto || '').slice(0, 2000), em: Date.now() }
  guardar(reg)
  return true
}

export const pendentes = () => Object.entries(carregar().pedidos).filter(([, p]) => p.estado === 'pendente' && Date.now() <= p.expiraEm).map(([waId, p]) => ({ waId, ...p }))
export const existe = () => existsSync(REGISTRO())
