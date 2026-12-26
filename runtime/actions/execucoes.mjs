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

import { compararGeracao } from '../fundacao/envelope.mjs'
import { TERMINAIS, decidirTransicao, estadoCanonico } from '../fundacao/estados.mjs'
import { ESTADOS_EM_VOO_DA_PONTE, autorDaInstrucao, autorDe, marcaDe } from './ponte/rick.mjs'
import { registroDeNomes, resolverProjeto } from '../percepcao/projetos.mjs'
import { acrescentarHistorico, contexto, escrever } from './escrita.mjs'
import { lerPonto, lerProjetos } from './leitura.mjs'
import {
  assentarAtualizacoes, atualizacoesPendentes, geracaoDoEvento, identidadeDoDestino, mesmoDestino, situacaoDaAtualizacao
} from './vinculo-atualizacao.mjs'

export const ID_EXECUCAO = /^\d{8}-\d{6}-[0-9a-f]{4}$/
export const ESTADOS = ['na fila', 'enviada', 'andando', 'concluida', 'bloqueada', 'falhou', 'sem sessão']

// ── a guarda de transição (EN1.3, r34 CF.4, CF2, CF3, Q4, Q22; caso #15; P0-2) ───────────────────────
// Comentário do GitHub NUNCA muda o estado de uma execução: no contrato de estados do G0
// (runtime/fundacao/estados.mjs) o gatilho `comentario` só anota. O que muda é para onde a anotação vai:
//   - execução em voo (na fila, enviada, andando): vira ATUALIZAÇÃO da mesma geração, entregue à mesma
//     sessão pelo carteiro, sem devolver a execução à fila. Era o re-enfileirar que perdia a atualização
//     do #15: a sessão gravava `bloqueada` 10 s depois e o carteiro só leva `na fila`;
//   - execução parada (concluída, bloqueada, falhou, sem sessão): vira ANOTAÇÃO, e o estado não muda,
//     qualquer que seja o texto. Reabrir é só pela tela dele (resposta ou reenvio), com geração nova.
// A geração mora no próprio documento da execução (`geracao`, ausente = 1): campo novo num JSON que já
// existe, sem coluna nova no actions.db.
export const ESTADOS_EM_VOO = ESTADOS_EM_VOO_DA_PONTE
export const geracaoDe = (ex) => (Number.isSafeInteger(ex?.geracao) && ex.geracao >= 1 ? ex.geracao : 1)
const noContrato = (ex) => ({ perfil: 'execucao-actions', estado: estadoCanonico('actions', ex.estado), geracao: geracaoDe(ex) })
const terminalNoContrato = (ex) => TERMINAIS.includes(estadoCanonico('actions', ex.estado))
// a atualização que ainda pode chegar à sessão: da geração corrente, execução fora do terminal e o destino
// prometido (vinculo-atualizacao.mjs). A que perdeu o vínculo vira anotação a cada escrita (`mexer`).
export { atualizacoesPendentes }

// reabertura pela tela: só de estado terminal no contrato, com a geração seguinte (Q22)
function reabrir(ex, origem, autorizacao) {
  const g = geracaoDe(ex)
  const v = decidirTransicao(noContrato(ex), { para: 'na-fila', gatilho: 'reabertura', origem, autorizacao, geracao: g, geracaoNova: g + 1 })
  if (v.decisao !== 'aplicar') throw erroHttp(409, `reabertura recusada (${v.motivo})`)
  ex.geracao = g + 1
  return ex.geracao
}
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
    // depois de qualquer mudança: a atualização que perdeu geração, destino ou a execução em voo vira
    // anotação com motivo, na mesma transação (EN1.3, revisão do PR #39)
    assentarAtualizacoes(ex, c.agora)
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
  // EN5.3 RT7 (caso #15): o nome que a lista não tinha era zerado aqui em silêncio. Agora ele é
  // resolvido pela regra do registro de projetos: um projeto, nome canônico; dois, ambíguo; nenhum,
  // desconhecido. Nos dois últimos a execução nasce sem projeto (e espera) com a pendência explícita.
  let projetoPendente = null
  if (projeto) {
    const nomes = lerProjetos(db, { raiz: c.raiz, agora: c.agora }).projetos.map((pr) => pr.nome)
    const r = resolverProjeto(registroDeNomes(nomes), { nome: projeto })
    if (r.estado === 'resolvido') projeto = r.nome
    else {
      projetoPendente = { nome: projeto, estado: r.estado }
      projeto = ''
    }
  }
  if (!slug && !projeto && c.ator !== 'ponte') {
    throw new Error(projetoPendente
      ? `projeto \`${projetoPendente.nome}\` não cadastrado (${projetoPendente.estado}): a execução precisa de um ponto ou de um projeto`
      : 'a execução precisa de um ponto ou de um projeto')
  }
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
  const montar = (id) => ({
    id, slug, projeto, titulo: titulo || umaLinha(dito, 120) || projeto || 'sem projeto', instrucao: texto,
    estado: nasce, destino: null, criadoEm: agora, atualizadoEm: agora, vistoEm: null,
    ...(importado ? { importada: true } : {}),
    ...(projetoPendente ? { projetoPendente } : {}),
    eventos: [{ em: agora, estado: nasce, nota }]
  })
  // O id tem o segundo e 2 bytes de sorte: várias execuções no mesmo segundo (a ponte importando a caixa)
  // podem sortear o mesmo sufixo. Com o id já usado, sorteia outro, como em resumos.mjs; o formato
  // (ID_EXECUCAO) não muda. Só depois de 8 azares seguidos é que a execução não nasce, sem gravar nada.
  // op.gerarId existe só para o teste tornar a repetição determinística; em produção o sorteio é o novoId.
  const gerarId = typeof op?.gerarId === 'function' ? op.gerarId : novoId
  let ex = null
  for (let tentativa = 0; tentativa < 8 && !ex; tentativa++) {
    const candidata = montar(conferirId(gerarId(agora)))
    const doc = idDoDocumento(candidata.id)
    const gravou = escrever(db, c, [doc], (ler, gravar) => {
      if (ler(doc, { opcional: true }) !== null) return false
      gravar(doc, serializar(candidata))
      return true
    })
    if (gravou) ex = candidata
  }
  if (!ex) throw new Error('execução já existe')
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
// `geracao` (EN1.3): quem a diz escreve naquela geração. Relato de geração antiga vira anotação e não muda
// o estado atual (Q22); geração futura ou inválida é recusada. O pedido montado leva a geração em cada
// comando de recibo (montarPedido), e o carteiro diz a que leu.
// Sem ela (recibo legado, de pedido montado antes do vínculo): na geração 1 só existe uma geração e vale a
// corrente; depois de uma reabertura o legado não diz a que geração pertence, então não vale como corrente
// nem como geração nova: vira anotação incerta e o estado não se mexe (revisão do #43). O dono, pela tela,
// segue sem precisar dela: a tela age sempre sobre a geração que ele vê.
// O reenvio pela tela de uma execução terminal (concluída, falhou) é reabertura: abre a geração seguinte.
export function atualizarExecucao(db, op, id, { estado, nota = '', destino, geracao } = {}) {
  const c = contexto(op)
  conferirId(id)
  if (!ESTADOS.includes(estado)) throw new Error(`estado: ${ESTADOS.join(', ')}`)
  let anotada = false
  const ex = mexer(db, c, id, (atual) => {
    if (geracao !== undefined) {
      const comparada = compararGeracao(geracaoDe(atual), geracao)
      if (comparada === 'invalida' || comparada === 'futura') throw erroHttp(409, `geração ${comparada} para esta execução`)
      if (comparada === 'antiga') {
        anotada = true
        atual.eventos.push({ em: c.agora, estado: atual.estado, geracao: geracaoDe(atual), anotacao: true, motivo: 'evento-de-geracao-antiga',
          nota: `relato da geração ${geracao} anotado, sem mudar o estado (${estado}${nota ? `: ${limpo(nota, 1000)}` : ''})` })
        return
      }
    } else if (c.ator !== 'tela' && geracaoDe(atual) > 1) {
      anotada = true
      atual.eventos.push({ em: c.agora, estado: atual.estado, geracao: geracaoDe(atual), anotacao: true, incerto: true,
        motivo: 'relato-sem-geracao-apos-reabertura',
        nota: `relato sem geração anotado como incerto, sem mudar o estado (${estado}${nota ? `: ${limpo(nota, 1000)}` : ''})` })
      return
    }
    if (c.ator === 'tela' && estado === 'na fila' && terminalNoContrato(atual)) reabrir(atual, 'reenvio-tela', 'reenvio pela tela do Actions')
    else if (terminalNoContrato(atual)) {
      // Guarda terminal no servidor (EN3.1; r34 Q1 a Q4, Q21, Q22): de concluída ou falhou não se sai
      // por relato da sessão, entrega tardia do carteiro ou disputa da mesma geração; vira anotação.
      // Reabrir é só pela tela, com a geração seguinte (acima).
      const v = decidirTransicao(noContrato(atual), {
        para: estadoCanonico('actions', estado) ?? 'na-fila',
        gatilho: 'relato',
        origem: c.ator === 'ponte' ? 'ponte' : c.ator === 'tela' ? 'dono-tela' : 'executor',
        geracao: geracaoDe(atual)
      })
      anotada = true
      atual.eventos.push({ em: c.agora, estado: atual.estado, geracao: geracaoDe(atual), anotacao: true, motivo: v.motivo,
        nota: `relato de ${estado} anotado, sem sair de ${atual.estado}${nota ? ` (${limpo(nota, 1000)})` : ''}` })
      return
    }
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
    atual.eventos.push({ em: c.agora, estado, nota: limpo(nota, 2000), ...(atual.geracao ? { geracao: atual.geracao } : {}) })
  })
  if (!anotada && ['concluida', 'bloqueada', 'falhou'].includes(estado)) rastro(db, op, ex, `${estado}${nota ? ` — ${limpo(nota, 300)}` : ''}`)
  return ex
}

// A resposta a uma execução. Pela tela é a palavra dele: devolve à fila (mesma sessão) e, se a execução
// era terminal no contrato (concluída, falhou), reabre com a geração seguinte. Pela ponte é comentário da
// issue, e comentário não muda estado (EN1.3): em voo vira atualização da mesma geração para a mesma
// sessão; parada vira anotação. A nota diz quem falou — ninguém lê o Rick (ou a Trama) achando que foi o
// Weriton. `geracao` é a que a ponte viu ao decidir: comentário de geração antiga só anota.
export function responderExecucao(db, op, id, texto, { geracao } = {}) {
  const c = contexto(op)
  telaOuPonte(c, 'responder execução')
  conferirId(id)
  const t = limpo(texto)
  if (!t) throw new Error('resposta vazia')
  const autor = c.ator === 'ponte' ? autorDe(t) : null
  const comentario = `comentário${autor ? ` de ${autor}` : ''} na issue`
  return mexer(db, c, id, (ex) => {
    // a cerca da importada (lote 4, item 2): comentário do Rick numa importada é EVENTO, não ordem — ela
    // continua como está, e o carteiro não a entrega a ninguém (retrato não tem sessão).
    if (c.ator === 'ponte' && ex.importada) {
      ex.atualizadoEm = c.agora
      ex.eventos.push({ em: c.agora, estado: ex.estado, nota: `resposta pela ponte (${comentario}): ${t}`, resposta: t })
      return
    }
    if (c.ator === 'ponte') {
      const g = geracaoDe(ex)
      const v = decidirTransicao(noContrato(ex), { gatilho: 'comentario', origem: 'comentario-de-agente', geracao: geracao ?? g })
      // `anotar` é o único veredito de aplicar estado que um comentário pode ter; `recusar` (geração
      // futura ou inválida, restauração de backup) também só anota: a ponte não pode travar a volta
      const emVoo = v.decisao === 'anotar' && v.motivo === 'gatilho-so-anota' && ESTADOS_EM_VOO.includes(ex.estado)
      // o vínculo: a geração e, fora da fila, a sessão que está no trabalho. Na fila ainda não há a quem
      // prometer; quem assumir e reservar a entrega fixa o destino.
      const vinculo = ex.estado === 'na fila' ? null : identidadeDoDestino(ex.destino)
      ex.eventos.push(emVoo
        ? { em: c.agora, estado: ex.estado, geracao: g, ator: 'ponte', nota: `atualização pela ponte (${comentario}): ${t}`, atualizacao: t, ...(vinculo ? { vinculo } : {}) }
        : { em: c.agora, estado: ex.estado, geracao: g, ator: 'ponte', anotacao: true, motivo: v.motivo,
          nota: `anotação pela ponte (${comentario}), sem mudar o estado: ${t}` })
      return
    }
    const reaberta = terminalNoContrato(ex) ? reabrir(ex, 'dono-tela', 'resposta do Weriton pela tela do Actions') : null
    saiDoRetrato(ex)
    ex.estado = 'na fila'
    ex.atualizadoEm = c.agora
    ex.eventos.push({ em: c.agora, estado: 'na fila', nota: `resposta do Weriton: ${t}`, resposta: t, ...(reaberta ? { geracao: reaberta, reabertura: true } : {}) })
  })
}

// ── a entrega da atualização em voo, em duas fases (EN1.3, revisão do PR #39) ──────────────────────────
// O carteiro diz o vínculo que LEU (geração e destino) e o servidor confere contra o documento ATUAL, na
// mesma transação da escrita. Qualquer troca entre a leitura e a escrita é 409 e nada é marcado.
//   1. `atualizacaoTentada`: a reserva, gravada ANTES do envio. Evento reservado sai da caixa do carteiro;
//      se a entrega sair e o carimbo se perder, a volta seguinte não reentrega (no máximo uma vez). Se o
//      envio não saiu (recusa, sessão sumiu), o carteiro desfaz a reserva (`desfazer`) e ela volta à caixa.
//   2. `atualizacaoEntregue`: o carimbo, só sobre a reserva e com o mesmo vínculo.
function conferirSessao(sessao) {
  const s = String(sessao ?? '').trim()
  if (!s || s.length > 200 || /[\r\n]/.test(s)) throw new Error('sessão: uma linha, até 200 caracteres')
  return s
}

function noVinculo(c, id, o, { evento, geracao, destino }, mudar) {
  if (c.ator !== 'visita') throw new Error(`${o} só pelo despachante (escopo visita)`)
  conferirId(id)
  if (!Number.isSafeInteger(evento) || evento < 0) throw new Error('evento: o índice do evento de atualização')
  if (!Number.isSafeInteger(geracao) || geracao < 1) throw new Error('geracao: a geração que o carteiro leu')
  const dito = identidadeDoDestino(destino)
  if (!dito) throw new Error('destino: a sessão que o carteiro leu ({ sessionId?, nome })')
  return (ex) => {
    const ev = ex.eventos?.[evento]
    const situacao = situacaoDaAtualizacao(ex, ev)
    if (situacao === null) throw erroHttp(409, 'esse evento não é atualização em voo')
    if (geracao !== geracaoDe(ex) || geracao !== geracaoDoEvento(ev)) throw erroHttp(409, `a geração mudou (lida ${geracao}, corrente ${geracaoDe(ex)}, do evento ${geracaoDoEvento(ev)})`)
    if (!mesmoDestino(dito, ex.destino)) throw erroHttp(409, 'o destino da execução mudou desde a leitura')
    if (ev.vinculo && !mesmoDestino(dito, ev.vinculo)) throw erroHttp(409, 'a atualização foi prometida a outra sessão')
    mudar(ex, ev, situacao)
  }
}

function comoHttp(f) {
  try { return f() } catch (e) {
    if (e.message === 'execução não encontrada') throw erroHttp(404, e.message)
    throw e
  }
}

export function atualizacaoTentada(db, op, id, { evento, geracao, destino, sessao, desfazer = false } = {}) {
  const c = contexto(op)
  const s = conferirSessao(sessao)
  const conferir = noVinculo(c, id, 'reservar a entrega da atualização', { evento, geracao, destino }, (ex, ev, situacao) => {
    if (desfazer) {
      if (situacao !== 'tentada' || ev.tentadaA !== s) throw erroHttp(409, `não há reserva desta sessão nesse evento (${situacao})`)
      delete ev.tentadaEm
      delete ev.tentadaA
      return
    }
    if (situacao !== 'pendente') throw erroHttp(409, `a atualização não está pendente (${situacao})`)
    ev.tentadaEm = c.agora
    ev.tentadaA = s
    ev.vinculo = ev.vinculo ?? identidadeDoDestino(ex.destino)
  })
  return comoHttp(() => mexer(db, c, id, conferir))
}

// O carimbo: o estado não muda. Uma vez só, e só sobre a reserva, com o mesmo vínculo (geração e destino;
// o nome pode ter mudado durante a entrega, o sessionId não).
export function atualizacaoEntregue(db, op, id, { evento, geracao, destino, sessao } = {}) {
  const c = contexto(op)
  const s = conferirSessao(sessao)
  const conferir = noVinculo(c, id, 'marcar atualização entregue', { evento, geracao, destino }, (_ex, ev, situacao) => {
    if (situacao !== 'tentada') throw erroHttp(409, `não há entrega reservada nesse evento (${situacao})`)
    ev.entregueEm = c.agora
    ev.entregueA = s
  })
  return comoHttp(() => mexer(db, c, id, conferir))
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
