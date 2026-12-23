// Leitura do Actions pelo banco: o que actions:listar/ler/mesa/resumo da ilha devolvem hoje, com o
// banco no lugar do disco. Desenho §4; plano D1. Porte de apps/omni-ilha/pontos.js (listarPontos,
// lerPonto), mesa.js (montarMesa, ultimaVisita) e execucoes.js (listar, paraMesa): mesma forma, mesma
// ordem, mesmos filtros. `alteradoEm` é documentos.mtime_ms (o mtime do arquivo na ingestão, ou a hora
// da escrita pelo banco). Só lê.
import { join } from 'node:path'

import { ehPedidoDeLiberar, marcaDe, marcaDeConversa, retratoDoFreio } from './ponte/rick.mjs'
import { SLUG, lerProjetosTexto, resumir } from './formato.mjs'

const ID_EXECUCAO = /^\d{8}-\d{6}-[0-9a-f]{4}$/
const NOME_VISITA = /^\d{4}-\d{2}-\d{2}-\d{4}\.md$/

function documentosDe(db, prefixo) {
  return db.prepare(`SELECT id, conteudo, mtime_ms, atualizado_em FROM documentos
    WHERE substr(id, 1, ?) = ? AND apagado_em IS NULL ORDER BY id`).all(prefixo.length, prefixo)
}
const alteradoEm = (l) => l.mtime_ms ?? Date.parse(l.atualizado_em)
const nomeDe = (id) => id.split('/').pop()

export function listarPontos(db, { raiz, agora = Date.now() }) {
  const pontos = []
  for (const l of documentosDe(db, 'actions/pontos/')) {
    const nome = nomeDe(l.id)
    if (!nome.endsWith('.md')) continue
    const slug = nome.slice(0, -3)
    if (!SLUG.test(slug)) continue
    try { pontos.push(resumir(slug, l.conteudo, alteradoEm(l), agora)) } catch { /* ilegível fica de fora */ }
  }
  pontos.sort((a, b) => b.alteradoEm - a.alteradoEm)
  return { raiz, pontos }
}

export function lerPonto(db, slug, { agora = Date.now() } = {}) {
  if (typeof slug !== 'string' || !SLUG.test(slug)) return null
  const l = db.prepare('SELECT id, conteudo, mtime_ms, atualizado_em FROM documentos WHERE id = ? AND apagado_em IS NULL').get(`actions/pontos/${slug}.md`)
  if (!l) return null
  try { return { ...resumir(slug, l.conteudo, alteradoEm(l), agora), texto: l.conteudo } } catch { return null }
}

export function lerProjetos(db, { raiz, agora = Date.now(), lerPlano } = {}) {
  const arquivo = join(raiz, 'projetos.md')
  const l = db.prepare("SELECT conteudo FROM documentos WHERE id = 'actions/projetos.md' AND apagado_em IS NULL").get()
  if (!l) return { arquivo, projetos: [] }
  return lerProjetosTexto(l.conteudo, { arquivo, raiz, agora, ...(lerPlano ? { lerPlano } : {}) })
}

// Só os NOMES do projetos.md, para a ponte casar o `projeto:` da issue (lote 5, item 1). Nome e nada
// mais: pasta, fase, entregas e plano de origem não interessam a quem só precisa casar uma linha, e a
// mesa inteira não se abre para a ponte por causa disso.
export function nomesDeProjeto(db, { raiz, agora = Date.now() } = {}) {
  return { projetos: (lerProjetos(db, { raiz, agora })?.projetos ?? []).map((p) => String(p?.nome ?? '').trim()).filter(Boolean) }
}

export function listarExecucoes(db) {
  const lista = []
  for (const l of documentosDe(db, 'actions/execucoes/')) {
    const nome = nomeDe(l.id)
    if (!nome.endsWith('.json') || !ID_EXECUCAO.test(nome.slice(0, -5))) continue
    try { lista.push(JSON.parse(l.conteudo)) } catch { /* ilegível fica de fora */ }
  }
  return lista.filter(Boolean).sort((a, b) => b.criadoEm - a.criadoEm)
}

// a fila do despachante (E3, item C): a mais antiga primeiro; `estado` vazio = todas
export function filaDeExecucoes(db, estado = '') {
  const lista = listarExecucoes(db).filter((e) => !estado || e.estado === estado)
  return lista.sort((a, b) => (a.criadoEm - b.criadoEm) || String(a.id).localeCompare(String(b.id)))
}

export function lerExecucao(db, id) {
  if (!ID_EXECUCAO.test(String(id))) return null
  const l = db.prepare('SELECT conteudo FROM documentos WHERE id = ? AND apagado_em IS NULL').get(`actions/execucoes/${id}.json`)
  try { return l ? JSON.parse(l.conteudo) : null } catch { return null }
}

export function execucoesParaMesa(db) {
  const todas = listarExecucoes(db)
  const pede = todas.filter((e) => ['bloqueada', 'sem sessão', 'falhou', 'concluida'].includes(e.estado) && !e.vistoEm)
  return { execucoes: todas.slice(0, 50), pede }
}

export function ultimaVisita(db) {
  const nomes = documentosDe(db, 'actions/visitas/').map((l) => nomeDe(l.id)).filter((n) => NOME_VISITA.test(n)).sort()
  const nome = nomes.pop()
  if (!nome) return null
  const l = db.prepare('SELECT conteudo FROM documentos WHERE id = ?').get(`actions/visitas/${nome}`)
  const texto = l.conteudo.slice(0, 64 * 1024)
  const resumo = (texto.match(/^\*\*Resumo:\*\*\s*(.+)$/m) || [])[1] || ''
  const interrompida = /^\*\*Situação:\*\*\s*interrompida/im.test(texto)
  const [a, m, d, hm] = nome.slice(0, -3).split('-')
  return { arquivo: nome, quando: `${d}/${m}/${a} ${hm.slice(0, 2)}h${hm.slice(2)}`, resumo: resumo.trim(), interrompida, texto }
}

const refItem = (it) => ({ arquivo: it.arquivo, linha: it.linha, bruto: it.bruto })
const ROT_EX = { bloqueada: 'execução bloqueada', 'sem sessão': 'execução sem sessão', falhou: 'execução falhou', concluida: 'execução concluída' }
const ORDEM_TIPO = { conserto: 0, 'ponte-ok': 1, execucao: 1, entrega: 2, veredito: 3, 'execucao-ok': 4, teste: 5, 'item-proposto': 6 }

// Os pedidos de ok da ponte (23/12): o ok é da tela, e até hoje a tela não os mostrava — o pedido nascia no
// banco e esperava para sempre. Entram os que esperam por ele, menos o pedido de liberar uma conversa que já
// nasceu por outro caminho (o freio abriu vaga antes do ok): esse não pede mais nada.
export function pedidosDeOkDaPonte(db) {
  let linhas
  try {
    linhas = db.prepare("SELECT id, chave, issue, pergunta, pedido_em FROM _resumos_ponte WHERE estado = 'esperando' ORDER BY pedido_em DESC").all()
  } catch { return [] } // banco antes da migração 0007: não há pedido nenhum
  const nascidas = new Set(listarExecucoes(db).map((e) => marcaDeConversa(e.instrucao)).filter(Boolean).map((m) => `${m.numero}/${m.comentario}`))
  return linhas.filter((l) => {
    if (!ehPedidoDeLiberar(l.chave)) return true
    const [, , numero, id] = String(l.chave).split('/')
    return !nascidas.has(`${numero}/${id}`)
  }).map((l) => ({
    tipo: 'ponte-ok',
    pedidoPonte: l.id,
    liberar: ehPedidoDeLiberar(l.chave),
    titulo: ehPedidoDeLiberar(l.chave) ? `conversa #${l.issue} segurada pelo freio` : `resumo para a issue #${l.issue}`,
    texto: l.pergunta,
    quando: l.pedido_em
  }))
}

// A faixa da ponte (23/12): freio X/10, quantas conversas ele está segurando e os pedidos de liberar que
// esperam o ok dele. Lê só o banco — o retrato que a vigia grava — e roda a régua da própria ponte
// (`retratoDoFreio`): a tela nunca fala com o GitHub. Banco antes das migrações 0007/0008 → faixa zerada.
export function freioDaPonte(db, { agora = Date.now(), execucoes } = {}) {
  const todas = execucoes ?? listarExecucoes(db)
  let pedidos = []
  let issues = []
  try {
    pedidos = db.prepare('SELECT id, chave, issue, estado FROM _resumos_ponte').all()
  } catch { /* sem a 0007: nenhum pedido */ }
  try {
    const msgs = db.prepare('SELECT id, issue, texto, em FROM _conversas WHERE apagado_em IS NULL ORDER BY em, id').all()
    issues = db.prepare("SELECT issue, titulo, url, fechada FROM _conversas_canais WHERE tipo = 'conversa'").all().map((c) => ({
      numero: c.issue, titulo: c.titulo, url: c.url, fechada: Boolean(c.fechada), etiquetas: ['conversa'],
      comentarios: msgs.filter((m) => m.issue === c.issue).map((m) => ({ id: m.id, corpo: m.texto, em: Number(m.em) || 0, app: null }))
    }))
  } catch { /* sem a 0008: nenhuma conversa gravada */ }
  const r = retratoDoFreio({ issues, execucoes: todas, pedidos, agora })
  const liberar = pedidosDeOkDaPonte(db).filter((p) => p.liberar).map((p) => p.pedidoPonte)
  return { ...r, pedidos: liberar }
}

export function montarMesa(db, { raiz, agora = Date.now(), lerPlano } = {}) {
  const { pontos } = listarPontos(db, { raiz, agora })
  const { projetos } = lerProjetos(db, { raiz, agora, lerPlano })
  const praVoce = []
  for (const p of pontos) {
    if (p.ilegivel) praVoce.push({ tipo: 'conserto', slug: p.slug, titulo: p.titulo, texto: 'o cabeçalho deste ponto precisa de conserto (título ou "Aberto em")' })
    if (p.vencido) praVoce.push({ tipo: 'veredito', slug: p.slug, titulo: p.titulo, texto: p.proposta || 'prazo vencido; a visita ainda não trouxe proposta', proposta: p.proposta, dias: p.diasParaPrazo })
    if (p.praVoce) praVoce.push({ tipo: 'teste', slug: p.slug, titulo: p.titulo, texto: p.praVoce })
  }
  for (const pr of projetos) {
    for (const it of pr.itens) {
      if (it.feito) continue
      if (it.proposto) praVoce.push({ tipo: 'item-proposto', projeto: pr.nome, item: refItem(it), titulo: pr.nome, texto: `${it.titulo}${it.data ? ` — ${it.data}` : ''}` })
      else if (it.dias !== null && it.dias < 0) praVoce.push({ tipo: 'entrega', projeto: pr.nome, item: refItem(it), titulo: pr.nome, texto: `${it.titulo} venceu em ${it.data}`, dias: it.dias })
    }
  }
  const { execucoes, pede } = execucoesParaMesa(db)
  for (const e of pede) {
    const ultima = e.eventos[e.eventos.length - 1]?.nota || ''
    praVoce.push({ tipo: e.estado === 'concluida' ? 'execucao-ok' : 'execucao', execucao: e.id, slug: e.slug || undefined, titulo: e.titulo, texto: `${ROT_EX[e.estado]}: ${ultima}`, estadoExecucao: e.estado })
  }
  for (const p of pedidosDeOkDaPonte(db)) praVoce.push(p)
  const porSlug = new Map(pontos.map((p) => [p.slug, p]))
  const exPorId = new Map(execucoes.map((e) => [e.id, e]))
  for (const p of praVoce) if (p.tipo !== 'ponte-ok') p.quando = p.execucao ? exPorId.get(p.execucao)?.atualizadoEm : p.slug ? porSlug.get(p.slug)?.alteradoEm : null
  praVoce.sort((a, b) => ORDEM_TIPO[a.tipo] - ORDEM_TIPO[b.tipo] || (a.dias ?? 0) - (b.dias ?? 0))

  const vivos = pontos.filter((p) => !p.veredito || p.veredito.tipo === 'dormente')
  const potencial = vivos.filter((p) => p.potencial.nivel > 0)
    .sort((a, b) => b.potencial.nivel - a.potencial.nivel || b.alteradoEm - a.alteradoEm)
  const enxuto = (p) => ({
    abertoEm: p.abertoEm, alteradoEm: p.alteradoEm, origem: p.origem.slice(0, 160),
    slug: p.slug, titulo: p.titulo, estagio: p.estagio, idadeDias: p.idadeDias, diasParaPrazo: p.diasParaPrazo,
    proximoPasso: p.proximoPasso, projetoLigado: p.projetoLigado, potencial: p.potencial, veredito: p.veredito, vencido: p.vencido
  })
  return {
    raiz,
    total: pontos.length,
    praVoce,
    potencial: potencial.map(enxuto),
    andamento: {
      semente: vivos.filter((p) => !p.veredito && p.estagio === 'semente').map(enxuto),
      emTeste: vivos.filter((p) => !p.veredito && p.estagio === 'em teste').map(enxuto),
      dormente: vivos.filter((p) => p.veredito?.tipo === 'dormente').map(enxuto)
    },
    decididos: pontos.filter((p) => p.veredito && ['projeto', 'entra'].includes(p.veredito.tipo)).map(enxuto),
    todos: pontos.map(enxuto),
    naoDeramCerto: pontos.filter((p) => p.veredito?.tipo === 'arquivado').map((p) => ({ ...enxuto(p), quando: p.ultimo.data })),
    projetos,
    execucoes,
    ponte: freioDaPonte(db, { agora }),
    ultimaVisita: ultimaVisita(db)
  }
}

// ── as demandas do Rick no card (lote 4, item 3) ──────────────────────────────────────────
// O Weriton olhou a ilha e disse "não parece as tarefas de hoje": só chegavam ao card as execuções que
// PEDEM algo (bloqueada, falhou, sem sessão, concluída). O que anda — e é o que ele quer ver — ficava
// invisível. Aqui entra toda execução ABERTA vinda da caixa do Rick (a marca na linha 1 da instrução diz
// de onde veio), na frente das linhas da mesa, e o que espera ele antes do que anda.
const ROT_PONTE = { bloqueada: 'esperando você', 'sem sessão': 'sem sessão', falhou: 'falhou', andando: 'andando', enviada: 'enviada', 'na fila': 'na fila' }
const ORDEM_PONTE = { bloqueada: 0, 'sem sessão': 0, falhou: 0, andando: 1, enviada: 1, 'na fila': 1 }

// título para gente ler: `#12 — assunto`. As execuções abertas antes do lote 4 nasceram com o nome do
// projeto no título, então para essas o assunto sai da linha 2 da instrução (a linha 1 é a marca técnica,
// que nunca aparece no card).
function tituloDaPonte(e, numero) {
  if (/^#\d+ /.test(String(e.titulo ?? ''))) return e.titulo
  const assunto = String(e.instrucao ?? '').split('\n').slice(1).map((l) => l.trim()).find(Boolean)
  return `#${numero} — ${assunto || e.titulo || 'sem título'}`.slice(0, 160)
}

export function pedidosDaPonte(db) {
  const abertas = []
  for (const e of listarExecucoes(db)) {
    const m = marcaDe(e.instrucao)
    if (!m || ORDEM_PONTE[e.estado] === undefined) continue
    abertas.push({
      tipo: 'execucao-rick',
      execucao: e.id,
      issue: m.numero,
      titulo: tituloDaPonte(e, m.numero),
      // a espera por sessão (lote 5, item 2) é `na fila` com nome próprio: espera invisível seria pior que
      // o beco sem saída — ninguém confia numa fila que não se vê. Fica no grupo do que ANDA, porque não
      // pede nada dele.
      texto: `${e.esperandoSessao ? 'esperando sessão' : ROT_PONTE[e.estado]}: ${(e.eventos ?? []).at(-1)?.nota || 'sem nota'}`,
      estadoExecucao: e.estado,
      quando: e.atualizadoEm
    })
  }
  // o que espera ele vem antes do que anda; dentro do grupo, o mexido mais recente primeiro
  return abertas.sort((a, b) =>
    ORDEM_PONTE[a.estadoExecucao] - ORDEM_PONTE[b.estadoExecucao] ||
    (b.quando - a.quando) ||
    String(b.execucao).localeCompare(String(a.execucao)))
}

// quantas linhas a ilha desenha, e quais tipos contam como "andou hoje" (lote 5, item 3)
const LINHAS_DO_CARD = 5
const DE_HOJE = new Set(['execucao-rick', 'execucao', 'execucao-ok', 'conserto', 'entrega'])

// o card Actions da ilha (actions:resumo): quantos pontos, quantas decisões esperam e as linhas do card
export function resumoActions(db, { raiz, agora = Date.now() } = {}) {
  const { pontos } = listarPontos(db, { raiz, agora })
  let praVoce = []
  try { praVoce = montarMesa(db, { raiz, agora }).praVoce } catch { /* projetos.md quebrado não apaga o card */ }
  let daPonte = []
  try { daPonte = pedidosDaPonte(db) } catch { /* nem a caixa do Rick apaga o card */ }
  // a mesma execução não conta duas vezes: a bloqueada já chega pela mesa, e aqui ela vem com o título
  // legível e na ordem certa. A ilha desenha LINHAS_DO_CARD linhas; `fora` diz quantas ficaram para o
  // painel — ela ainda não usa esse número, e passou a precisar dele (lote 5, item 3).
  const daPonteIds = new Set(daPonte.map((d) => d.execucao))
  const linhas = [...daPonte, ...praVoce.filter((p) => !p.execucao || !daPonteIds.has(p.execucao))]
  // Duas contas sobre as MESMAS linhas (lote 5, item 3): "PRA VOCÊ 102" não são as tarefas de hoje. `hoje`
  // é o que se MEXEU — execução (da caixa do Rick ou da mesa), ponto quebrado, entrega vencida; `acumulado`
  // é a fila de decisão sem data (veredito, teste, item proposto): na caixa medida em 10/12 eram 97 de 104
  // linhas — 63 itens propostos, 17 vereditos, 17 testes. Corte por TEMPO é impossível hoje: `montarMesa`
  // não dá `quando` a item proposto nem a entrega. `praVoce` não muda de significado: quem quer o total
  // continua lendo o total.
  const hoje = linhas.filter((l) => DE_HOJE.has(l.tipo)).length
  return {
    total: pontos.length,
    praVoce: linhas.length,
    hoje,
    acumulado: linhas.length - hoje,
    pedidos: linhas.slice(0, LINHAS_DO_CARD).map((p) => ({ tipo: p.tipo, titulo: p.titulo, texto: String(p.texto).slice(0, 80) })),
    fora: Math.max(0, linhas.length - LINHAS_DO_CARD),
    recentes: pontos.slice(0, 3).map((p) => ({ slug: p.slug, titulo: p.titulo, status: p.status.slice(0, 80), alteradoEm: p.alteradoEm }))
  }
}
