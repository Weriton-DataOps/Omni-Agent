// Execuções do Actions pelo banco. Desenho §4; plano D1. Porte de apps/omni-ilha/execucoes.js
// (criar, atualizar, responder, visto): o JSON da execução é o documento actions/execucoes/<id>.json,
// serializado como a ilha serializa (JSON.stringify com recuo 1), e a escrita passa pelo mesmo núcleo
// do escrita.mjs (reconcilia → transação → projeta).
//
// Quem pode: criar e responder, a tela e a ponte do Rick; "já olhei", só a tela; mudar o estado, a tela
// (reenviar) e a visita (a sessão executora devolvendo o andamento). O rastro no histórico do ponto vai
// numa escrita à parte e não derruba a execução se o ponto estiver quebrado, como na ilha. Entregar à
// sessão (o despacho) não é daqui: quem chama recebe o id e despacha.
import { randomBytes } from 'node:crypto'

import { autorDaInstrucao, autorDe, marcaDe } from './ponte/rick.mjs'
import { acrescentarHistorico, contexto, escrever } from './escrita.mjs'
import { lerPonto, lerProjetos } from './leitura.mjs'

export const ID_EXECUCAO = /^\d{8}-\d{6}-[0-9a-f]{4}$/
export const ESTADOS = ['na fila', 'enviada', 'andando', 'concluida', 'bloqueada', 'falhou', 'sem sessão']
// Os dois únicos estados em que uma execução pode NASCER sem despacho (lote 4, item 1): a issue que o
// Rick já está executando entra como retrato em 'andando', e a que espera ele, em 'bloqueada'.
export const ESTADOS_IMPORTADOS = ['andando', 'bloqueada']
const LIMITE_TEXTO = 4000

const limpo = (s, max = LIMITE_TEXTO) => String(s ?? '').replace(/\r/g, '').trim().slice(0, max)
const umaLinha = (s, max) => limpo(s, max).replace(/\n+/g, ' ')
const idDoDocumento = (id) => `actions/execucoes/${id}.json`
const serializar = (ex) => JSON.stringify(ex, null, 1)
const soTela = (c, o) => { if (c.ator !== 'tela') throw new Error(`${o} só pela tela, por ele`) }
// Criar e responder também pela ponte do Rick (lote 2, item 1): o escopo `ponte` da API abre só estas
// duas escritas. Quem fala aparece no rastro — nenhuma palavra do Rick é assinada como dele.
const telaOuPonte = (c, o) => { if (c.ator !== 'tela' && c.ator !== 'ponte') throw new Error(`${o} só pela tela ou pela ponte`) }

function conferirId(id) {
  if (!ID_EXECUCAO.test(String(id))) throw new Error('execução inválida')
  return String(id)
}

export function novoId(agoraMs = Date.now()) {
  const d = new Date(agoraMs)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${randomBytes(2).toString('hex')}`
}

function rastro(db, op, ex, texto) {
  if (!ex.slug) return
  try { acrescentarHistorico(db, op, ex.slug, `Execução ${ex.id}: ${texto}`) } catch { /* ponto quebrado não derruba a execução */ }
}

// muda uma execução existente numa escrita só; `mudar(ex)` altera o objeto no lugar
function mexer(db, c, id, mudar) {
  const doc = idDoDocumento(conferirId(id))
  return escrever(db, c, [doc], (ler, gravar) => {
    let ex
    try { ex = JSON.parse(ler(doc)) } catch (e) { throw e.message === 'execução não encontrada' ? e : new Error('execução ilegível no banco') }
    mudar(ex)
    gravar(doc, serializar(ex))
    return ex
  })
}

// nova execução, pela tela ou pela ponte. slug (ponto) e/ou projeto; pelo menos um dos dois — menos
// quando quem manda é a ponte (lote 2, item 5): issue sem a linha `projeto:` não trava, abre execução
// sem projeto — e sem projeto ela ESPERA, porque desde 10/12 o carteiro do Omni não despacha demanda sem
// projeto para sessão nenhuma. `titulo` só serve a quem não tem ponto: com ponto, o título é o do ponto,
// como sempre.
// `estado` é a importação (lote 4, item 1): só a ponte, só na criação e só nos dois estados de retrato. A
// execução nasce marcada como `importada`, e é a API que NÃO chama o despachante quando ele vem.
export function criarExecucao(db, op, { slug = '', projeto = '', instrucao = '', titulo: dito = '', estado: importado = '' } = {}) {
  const c = contexto(op)
  telaOuPonte(c, 'mandar executar')
  if (importado && (c.ator !== 'ponte' || !ESTADOS_IMPORTADOS.includes(importado))) {
    throw new Error(`estado: só a ponte importa execução, em ${ESTADOS_IMPORTADOS.join(' ou ')}`)
  }
  const texto = limpo(instrucao)
  if (!texto) throw new Error('diga o que é para fazer')
  slug = limpo(slug, 120); projeto = limpo(projeto, 120)
  let titulo = ''
  if (slug) {
    const p = lerPonto(db, slug, { agora: c.agora })
    if (!p) throw new Error('ponto não encontrado')
    titulo = p.titulo
    if (!projeto && p.projetoLigado && !/^(novo|—|-)$/i.test(p.projetoLigado)) projeto = p.projetoLigado
  }
  if (projeto && !lerProjetos(db, { raiz: c.raiz, agora: c.agora }).projetos.some((pr) => pr.nome.toLowerCase() === projeto.toLowerCase())) projeto = ''
  if (!slug && !projeto && c.ator !== 'ponte') throw new Error('a execução precisa de um ponto ou de um projeto')
  const agora = c.agora
  // título: o do ponto manda; depois o DITO por quem mandou (`#12 — assunto`, que é o que o card e o
  // painel mostram) e só por último o nome do projeto, que não diz qual tarefa é (lote 4, item 3).
  const nasce = importado || 'na fila'
  // QUEM pediu (lote 8, item 3): a caixa do Actions tem três agentes e a demanda pode ser do Rick ou da
  // Trama, então o nome sai da assinatura que viaja na instrução — e, sem assinatura, a nota diz isso em
  // vez de chutar um nome. É esta nota que o card da ilha e o painel mostram.
  const autor = autorDaInstrucao(texto)
  const quem = autor ? `pedido de ${autor}` : 'sem assinatura'
  // Lote 11, item 3: desde 16/12 o carteiro do Omni só trata como pedido DELE a execução cuja primeira
  // nota é exatamente `mandada pela tela do Actions`. Então a frase é presa ao ator `tela` pelo lado
  // positivo, e não por não ser a ponte: ator novo nunca herda a frase por descuido. test/contrato-omni.
  const nota = importado
    ? `importada da caixa (${quem})`
    : c.ator === 'tela' ? 'mandada pela tela do Actions' : `aberta pela ponte (${quem})`
  const ex = {
    id: novoId(agora), slug, projeto, titulo: titulo || umaLinha(dito, 120) || projeto || 'sem projeto', instrucao: texto,
    estado: nasce, destino: null, criadoEm: agora, atualizadoEm: agora, vistoEm: null,
    ...(importado ? { importada: true } : {}),
    eventos: [{ em: agora, estado: nasce, nota }]
  }
  const doc = idDoDocumento(ex.id)
  escrever(db, c, [doc], (ler, gravar) => {
    if (ler(doc, { opcional: true }) !== null) throw new Error('execução já existe')
    gravar(doc, serializar(ex))
  })
  rastro(db, op, ex, `mandada executar — "${texto.slice(0, 200)}"`)
  return ex
}

// Uma importada que vai à fila deixa de ser retrato e passa a ser execução de verdade. Os eventos que ela
// já tinha são o retrato de ONTEM: `desdeEvento` diz de onde o acompanhamento na issue começa — contando
// o evento que está sendo acrescentado agora —, senão a importação silenciosa viraria barulho na issue um
// dia depois. Quem lê isso é o `plano` da ponte; quem põe a marca é só esta função.
const saiDoRetrato = (ex) => {
  if (!ex.importada) return
  delete ex.importada
  ex.desdeEvento = (ex.eventos ?? []).length + 1
}

// ── a espera por sessão (lote 5, item 2, 10/12) ──────────────────────────────────────────────────────
// A #4 nasceu às 06:36:17, não havia sessão ociosa no instante e em 130 ms ela era `sem sessão` — fora da
// fila, na mesa do "pede você" e com a issue dizendo `esperando-weriton`. Ninguém tentava de novo: ele
// teria de reenviar na tela, e ele disparou a demanda pelo celular, longe do PC.
//
// A regra: falta de sessão é condição passageira da CASA, não decisão dele. Numa execução que nasceu na
// ponte (a marca na linha 1 da instrução) e não é retrato, o relato `sem sessão` a devolve à FILA com a
// marca `esperandoSessao` — o carteiro do Omni varre `na fila` a cada 60 s e a entrega na primeira sessão
// livre. Relato repetido é silêncio: nem evento, nem carimbo, nem documento novo, senão a varredura de
// 60 s viraria spam de comentário na issue. Desenho: docs/desenho/2026-12-10-sem-sessao-segue-na-fila.md.
//
// Fica FORA: a execução mandada pela tela (ele está no PC; quem reenvia é ele) e o retrato importado (a
// cerca do lote 4). Decisão dele continua sendo `bloqueada` + `esperando-weriton`, intocada.
const NOTA_ESPERA = 'sem sessão agora: segue na fila até abrir uma sessão'
const esperaPorSessao = (ex, estado) => estado === 'sem sessão' && !ex.importada && Boolean(marcaDe(ex.instrucao))

// muda o estado e acrescenta o evento. Concluída, bloqueada e falhou deixam rastro no ponto.
export function atualizarExecucao(db, op, id, { estado, nota = '', destino } = {}) {
  const c = contexto(op)
  conferirId(id)
  if (!ESTADOS.includes(estado)) throw new Error(`estado: ${ESTADOS.join(', ')}`)
  const ex = mexer(db, c, id, (atual) => {
    if (esperaPorSessao(atual, estado)) {
      if (atual.esperandoSessao) return
      atual.estado = 'na fila'
      atual.esperandoSessao = true
      atual.atualizadoEm = c.agora
      atual.eventos.push({ em: c.agora, estado: 'na fila', nota: nota ? `${NOTA_ESPERA} (${limpo(nota, 1000)})` : NOTA_ESPERA })
      return
    }
    // a ação dele na tela (`reenviar`) é um dos dois jeitos de uma importada ir à fila (lote 4, item 2)
    if (estado === 'na fila') saiDoRetrato(atual)
    // qualquer outro relato apaga a marca da espera: sessão que caiu depois de assumida, ou reenvio dele,
    // voltam a valer um evento novo quando faltar sessão de novo. Isso é informação, não laço.
    delete atual.esperandoSessao
    atual.estado = estado
    atual.atualizadoEm = c.agora
    if (destino !== undefined) atual.destino = destino
    if (['concluida', 'bloqueada', 'falhou', 'sem sessão'].includes(estado)) atual.vistoEm = null
    atual.eventos.push({ em: c.agora, estado, nota: limpo(nota, 2000) })
  })
  if (['concluida', 'bloqueada', 'falhou'].includes(estado)) rastro(db, op, ex, `${estado}${nota ? ` — ${limpo(nota, 300)}` : ''}`)
  return ex
}

// a resposta a uma execução bloqueada: vira evento e volta para a fila (mesma sessão). Pela tela é a
// palavra dele; pela ponte é um comentário da issue, e a nota diz isso — ninguém lê o Rick (ou a Trama)
// achando que foi o Weriton que respondeu. Quem assinou sai nomeado; sem assinatura, a nota é a de sempre.
export function responderExecucao(db, op, id, texto) {
  const c = contexto(op)
  telaOuPonte(c, 'responder execução')
  conferirId(id)
  const t = limpo(texto)
  if (!t) throw new Error('resposta vazia')
  const autor = c.ator === 'ponte' ? autorDe(t) : null
  const quem = c.ator === 'ponte'
    ? `resposta pela ponte (comentário${autor ? ` de ${autor}` : ''} na issue)`
    : 'resposta do Weriton'
  return mexer(db, c, id, (ex) => {
    // a cerca da importada (lote 4, item 2): comentário do Rick numa importada é EVENTO, não ordem — ela
    // continua como está. Pela tela, a palavra dele vale como sempre e a põe na fila.
    const fica = c.ator === 'ponte' && ex.importada
    if (!fica) saiDoRetrato(ex)
    const estado = fica ? ex.estado : 'na fila'
    ex.estado = estado
    ex.atualizadoEm = c.agora
    ex.eventos.push({ em: c.agora, estado, nota: `${quem}: ${t}`, resposta: t })
  })
}

// E3, item C: o despachante do Omni tira da fila. Campainha e consulta podem chegar juntas; quem achar
// 'na fila' leva (a escrita é uma transação só), o outro recebe conflito. `http` diz à API o status.
const erroHttp = (http, mensagem) => Object.assign(new Error(mensagem), { http })
export function assumirExecucao(db, op, id, sessao) {
  const c = contexto(op)
  if (c.ator !== 'visita') throw new Error('assumir execução só pelo despachante (escopo visita)')
  conferirId(id)
  const s = String(sessao ?? '').trim()
  if (!s) throw new Error('diga qual sessão assume')
  if (s.length > 200 || /[\r\n]/.test(s)) throw new Error('sessão: uma linha, até 200 caracteres')
  try {
    return mexer(db, c, id, (ex) => {
      if (ex.estado !== 'na fila') throw erroHttp(409, `execução não está na fila (${ex.estado})`)
      delete ex.esperandoSessao
      ex.estado = 'enviada'
      ex.destino = { nome: s }
      ex.atualizadoEm = c.agora
      ex.eventos.push({ em: c.agora, estado: 'enviada', nota: `assumida por ${s}` })
    })
  } catch (e) {
    if (e.message === 'execução não encontrada') throw erroHttp(404, e.message)
    throw e
  }
}

// ── a cerca da importada (lote 4, item 2) ────────────────────────────────────────────────
// Os dois únicos movimentos que a ponte pode fazer numa execução, e só numa que ELA importou: enfileirar
// (a etiqueta voltou a `demanda`) e concluir (a issue fechou com `feita`). Execução que a tela abriu não
// se mexe por etiqueta no GitHub — isso é 409, de propósito.
function soImportada(db, c, id, mudar) {
  try {
    return mexer(db, c, id, (ex) => {
      if (!ex.importada) throw erroHttp(409, `execução não é retrato importado da caixa do Rick (${ex.estado})`)
      mudar(ex)
    })
  } catch (e) {
    if (e.message === 'execução não encontrada') throw erroHttp(404, e.message)
    throw e
  }
}

export function enfileirarExecucao(db, op, id) {
  const c = contexto(op)
  if (c.ator !== 'ponte') throw new Error('enfileirar retrato importado só pela ponte do Rick')
  conferirId(id)
  return soImportada(db, c, id, (ex) => {
    saiDoRetrato(ex)
    ex.estado = 'na fila'
    ex.atualizadoEm = c.agora
    ex.eventos.push({ em: c.agora, estado: 'na fila', nota: 'etiqueta `demanda` de volta na caixa do Rick' })
  })
}

export function concluirExecucao(db, op, id) {
  const c = contexto(op)
  if (c.ator !== 'ponte') throw new Error('concluir retrato importado só pela ponte do Rick')
  conferirId(id)
  return soImportada(db, c, id, (ex) => {
    saiDoRetrato(ex)
    ex.estado = 'concluida'
    ex.atualizadoEm = c.agora
    ex.vistoEm = null
    ex.eventos.push({ em: c.agora, estado: 'concluida', nota: 'issue fechada com `feita` na caixa do Rick' })
  })
}

export function execucaoVista(db, op, id) {
  const c = contexto(op)
  soTela(c, '"já olhei"')
  return mexer(db, c, id, (ex) => { ex.vistoEm = c.agora })
}
