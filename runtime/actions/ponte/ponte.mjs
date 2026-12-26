#!/usr/bin/env node
// A ponte do Rick: a casca (módulo Actions do Omni desde 22/12/2026; veio do Oracle, scripts/ponte/ponte.mjs).
// O miolo que decide é o runtime/actions/ponte/rick.mjs, puro; aqui mora o que tem I/O — GitHub, a API do
// Actions (as rotas /v1/actions do servir do Omni) e o laço da vigia.
//
//   node runtime/actions/ponte/ponte.mjs uma-volta            uma passada só (lê, decide, aplica) e sai
//   node runtime/actions/ponte/ponte.mjs vigiar --ligar       o laço, de 20 em 20 s (o --ligar é obrigatório)
//   node runtime/actions/ponte/ponte.mjs pedidos              os pedidos de ok, sem publicar nada
//   node runtime/actions/ponte/ponte.mjs ok <id|chave>        manutenção: autoriza aquele resumo (escopo tela)
//   node runtime/actions/ponte/ponte.mjs negar <id|chave>     manutenção: recusa
//   node runtime/actions/ponte/ponte.mjs assumir <pr> <comentario> <recibo>
//                                                             o Omni atendeu à mão um chamado que o freio
//                                                             segurou: publica o recibo com a marca que
//                                                             impede o despacho tardio de executar de novo
//
// Ambiente:
//   ACTIONS_API          base da API local, http://127.0.0.1:<porta>/v1 (o servir do Omni diz a porta)
//   ACTIONS_TOKEN        token do escopo `ponte` (nasce no servir, só na memória) — abre só criar/responder
//                        execução, os resumos e o retrato das conversas
//   ACTIONS_TOKEN_TELA   token do escopo `tela`, só para os verbos `ok`/`negar` (manutenção)
//   PONTE_REPO           dono/repo da caixa de demandas (padrão: Weriton-DataOps/Actions)
//   PONTE_GITHUB         base da API do GitHub (só os testes mexem nisto)
//
// Onde o ok dele mora (lote 2, item 4): nas rotas `POST /v1/actions/resumos/<id>/ok` e `…/recusar`, do
// escopo tela. O card do Actions na ilha é o botão; o WhatsApp dele entra depois, pelo Omni, chamando a
// MESMA rota. Comentário no GitHub nunca chega lá — o token desta ponte é do escopo `ponte` e toma 403
// nessas duas rotas (provado em testes/actions-rotas.test.mjs). Os verbos `ok`/`negar` daqui são ferramenta de teste
// e manutenção: por isso pedem outra variável de ambiente, com o token da tela.
//
// O token do GitHub é lido em tempo de execução, por `gh auth token --user Weriton-DataOps`, e nunca é
// gravado em arquivo nem impresso.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { mesmoCaminho } from '../caminho.mjs'
import { ETIQUETAS, ETIQUETA_CONVERSA, MARCA_COMENTARIO, PREFIXO, canaisParaGravar, chaveAssumida, plano, textoDoResumo } from './rick.mjs'

export const REPO_PADRAO = 'Weriton-DataOps/Actions'
export const CONTA = 'Weriton-DataOps'
const INTERVALO_MS = 20_000
const ID = '\\d{8}-\\d{6}-[0-9a-f]{4}'

class Uso extends Error {}

// ── a API do Actions: lista fechada de rotas ─────────────────────────────────────────────────────────
// A ponte usa nove rotas e só. O escopo `ponte` já fecha a porta do lado do servidor; esta lista é a
// segunda tranca, do lado de cá: rota fora dela nem sai da máquina.
export const ROTAS = [
  // os nomes do projetos.md do Actions (lote 5, item 1): a lista onde o carteiro do Omni procura a pasta.
  // Era `/projetos`, os projetos vigiados pelo Oracle, e nenhum `projeto:` de issue casava com ela.
  { metodo: 'GET', re: /^\/actions\/projetos$/ },
  { metodo: 'GET', re: /^\/actions\/execucoes$/ },
  { metodo: 'POST', re: /^\/actions\/execucoes$/ },
  { metodo: 'POST', re: new RegExp(`^/actions/execucoes/${ID}/responder$`) },
  // a cerca da importada (lote 4): os dois únicos jeitos de a ponte mover uma execução que ela importou
  { metodo: 'POST', re: new RegExp(`^/actions/execucoes/${ID}/enfileirar$`) },
  { metodo: 'POST', re: new RegExp(`^/actions/execucoes/${ID}/concluir$`) },
  { metodo: 'GET', re: /^\/actions\/resumos$/ },
  { metodo: 'POST', re: /^\/actions\/resumos$/ },
  { metodo: 'POST', re: new RegExp(`^/actions/resumos/${ID}/publicado$`) },
  // lote 10: o retrato do que os agentes disseram, para a aba "Conversas" da janela do Actions
  { metodo: 'POST', re: /^\/actions\/conversas$/ }
]
// as duas rotas do ok dele são do escopo TELA e não entram na lista acima: só os verbos de manutenção
// `ok`/`negar` as falam, com o token da tela. A ponte, a que roda sozinha, não tem como decidir nada.
export const ROTAS_MANUTENCAO = [
  { metodo: 'GET', re: /^\/actions\/resumos$/ },
  { metodo: 'POST', re: new RegExp(`^/actions/resumos/${ID}/(?:ok|recusar)$`) }
]
export const rotaPermitida = (metodo, rota, rotas = ROTAS) => rotas.some((r) => r.metodo === metodo && r.re.test(rota))

export function baseActions(env = process.env) {
  const bruto = env.ACTIONS_API
  if (!bruto) throw new Uso('falta ACTIONS_API (http://127.0.0.1:<porta>/v1)')
  let u
  try { u = new URL(bruto) } catch { throw new Uso('ACTIONS_API não é uma URL') }
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || !u.port || u.username || u.password || u.search || u.hash) {
    throw new Uso('ACTIONS_API precisa ser http://127.0.0.1:<porta>/v1')
  }
  return u.href.replace(/\/+$/, '')
}

const DICA = {
  ACTIONS_TOKEN: 'o servir do Omni entrega o token do escopo ponte à vigia',
  ACTIONS_TOKEN_TELA: 'o ok é do escopo tela; só os verbos de manutenção pedem este'
}

export function clienteActions({ env = process.env, buscar = fetch, rotas = ROTAS, variavel = 'ACTIONS_TOKEN' } = {}) {
  const base = baseActions(env)
  const token = env[variavel]
  if (!token) throw new Uso(`falta ${variavel} (${DICA[variavel] ?? 'token da API do Actions'})`)
  return async function api(metodo, rota, corpo) {
    if (!rotaPermitida(metodo, rota, rotas)) throw new Error(`a ponte não fala ${metodo} ${rota}: fora da lista de rotas dela`)
    const pedido = { method: metodo, headers: { authorization: `Bearer ${token}` } }
    if (corpo !== undefined) {
      pedido.headers['content-type'] = 'application/json'
      pedido.body = JSON.stringify(corpo)
    }
    let res
    try { res = await buscar(`${base}${rota}`, pedido) } catch { throw new Error(`a API do Actions não respondeu em ${base}`) }
    let dados = null
    try { dados = await res.json() } catch { /* corpo vazio ou não JSON */ }
    if (!res.ok) throw new Error(dados?.erro || `a API do Actions respondeu ${res.status}`)
    return dados
  }
}

// ── o GitHub: condicional por ETag ───────────────────────────────────────────────────────────────────
// 304 não gasta cota. O ETag mora na memória do processo: reinício gasta uma chamada e segue, e não há
// arquivo de cache para desencontrar do que o GitHub tem.
export function tokenGitHub({ executar = spawnSync } = {}) {
  const r = executar('gh', ['auth', 'token', '--user', CONTA], { encoding: 'utf8' })
  if (r.error?.code === 'ENOENT') throw new Error('o gh não está no PATH: a ponte lê o token por `gh auth token`')
  const t = String(r.stdout ?? '').trim()
  // o valor nunca entra em mensagem: o stderr do gh pode trazer o token, então só o código importa
  if (r.status !== 0 || !t) throw new Error(`o gh não entregou token para ${CONTA} (código ${r.status}); rode \`gh auth login\``)
  return t
}

// `state=all` desde o lote 4: a issue fechada com `feita` é o que conclui uma importada. São as 50 mais
// recentes por atualização — fechada antiga sai da janela, e sair dela não muda nada no Oráculo (o `plano`
// não age em issue que não vê; quem ficou aberta no banco ele resolve na tela). A rota tem nome porque a
// memória é por consulta: ler a lista e lembrá-la têm de dizer a MESMA rota, letra por letra.
const ROTA_ISSUES = '/issues?state=all&sort=updated&direction=desc&per_page=50'
const rotaComentarios = (n) => `/issues/${Number(n)}/comments`
// Lote 11: o GitHub devolve comentário em ordem CRESCENTE, 100 por página. Sem paginar, a ponte parava
// no centésimo — e os que ficavam de fora eram justamente os novos. O PR da conversa é permanente: no
// comentário 101 ela deixaria de ouvir todo chamado novo, sem erro nenhum, e ainda perderia as marcas
// do livro-caixa (o que repete publicação). A página 1 mantém a rota de antes, letra por letra.
export const POR_PAGINA = 100
// teto de segurança: 20 páginas = 2.000 comentários numa issue. Batendo no teto, a leitura NÃO se diz
// completa — e canal incompleto nunca marca nada como apagado.
//
// EN1.4 (r34 P1-17, CF.4 item "Cursor", CF16): o teto era dos 2.000 MAIS VELHOS — no comentário 2.001 a
// ponte ficava surda, sem erro nenhum, e ainda republicava o que não via. Agora a janela é a dos 2.000
// MAIS NOVOS: a leitura segue até a última página e guarda só as últimas, e um cursor por canal (a última
// página conhecida) faz a volta seguinte começar perto do fim em vez de varrer tudo de novo. Perto do teto
// (90%) e acima dele há aviso, com rastro; o canal truncado chega ao plano marcado, e o que ficou fora da
// janela não é republicado.
export const MAX_PAGINAS = 20
export const TETO_COMENTARIOS = MAX_PAGINAS * POR_PAGINA
export const PERTO_DO_TETO = Math.floor(TETO_COMENTARIOS * 0.9)
// quantas páginas uma leitura pode varrer sem cursor (o primeiro olhar do processo num canal enorme): além
// disso ela para, avisa e a volta seguinte continua de onde parou
export const MAX_VARREDURA = 200
const rotaLerComentarios = (n, pagina = 1) =>
  `${rotaComentarios(n)}?per_page=${POR_PAGINA}${pagina > 1 ? `&page=${Number(pagina)}` : ''}`

export function clienteGitHub({ env = process.env, buscar = fetch, executar = spawnSync, agora = () => Date.now() } = {}) {
  const base = String(env.PONTE_GITHUB ?? 'https://api.github.com').replace(/\/+$/, '')
  const repo = String(env.PONTE_REPO ?? REPO_PADRAO)
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Uso('PONTE_REPO precisa ser dono/repo')
  const etags = new Map()
  // o 304 é bom para a cota e péssimo para o livro-caixa: se a lista de comentários voltar vazia, o plano
  // perde as marcas que ele mesmo publicou e repete tudo. Então o que é `lembrar` guarda o último corpo e
  // o 304 devolve ESSE corpo; sem memória (primeira volta do processo), pede a lista inteira.
  const memoria = new Map()
  const naoMudou = Symbol('304')
  // Lote 7, item 3. A lista de issues só conta como VISTA depois que os comentários dela foram lidos:
  // até o `listaVista()`, o ETag e a memória dela esperam aqui. Volta que morre no meio da leitura dos
  // comentários não deixa a seguinte receber 304 e ler de memória comentários que nunca foram lidos —
  // ela pede a lista inteira, sem condição, e relê. O par ETag/memória de CADA issue continua a valer na
  // hora, porque ali os dois nascem da mesma leitura: um não fica adiantado em relação ao outro.
  let pendente = null
  // o token fica na memória do processo por 5 min: uma volta com 50 issues não lança 51 `gh`, e ele
  // continua sendo lido em tempo de execução, sem nunca ir para arquivo nenhum
  let guardado = { valor: '', ate: 0 }
  const token = () => {
    if (agora() >= guardado.ate) guardado = { valor: tokenGitHub({ executar }), ate: agora() + 300_000 }
    return guardado.valor
  }

  const urlDe = (rota) => `${base}/repos/${repo}${rota}`
  const chaveDe = (metodo, rota) => `${metodo} ${urlDe(rota)}`

  // `condicional`: manda o ETag e aceita 304. `lembrar`: no 304 devolve o último corpo em vez do símbolo.
  // `lembrado`: responde da memória ANTES de qualquer chamada — é por aqui que a volta do 304 lê a lista
  // e os comentários sem gastar uma chamada por issue (lote 6, item 1).
  async function gh(metodo, rota, corpo, { condicional = false, lembrar = false, lembrado = false, segurar = false } = {}) {
    const chave = chaveDe(metodo, rota)
    if (lembrado && memoria.has(chave)) return memoria.get(chave)
    const url = urlDe(rota)
    const headers = {
      authorization: `Bearer ${token()}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'omni-actions-ponte'
    }
    if (condicional && etags.has(chave)) headers['if-none-match'] = etags.get(chave)
    const pedido = { method: metodo, headers }
    if (corpo !== undefined) {
      headers['content-type'] = 'application/json'
      pedido.body = JSON.stringify(corpo)
    }
    const res = await buscar(url, pedido)
    if (res.status === 304) {
      if (!lembrar) return naoMudou
      if (memoria.has(chave)) return memoria.get(chave)
      // 304 sem memória: pede a lista inteira, sem condição, e guarda o corpo. Sem condição não há 304
      // honesto — se vier um, é erro de quem respondeu, e repetir o pedido seria laço infinito.
      if (!condicional) throw new Error(`o GitHub respondeu 304 em ${metodo} ${rota} sem pedido condicional`)
      return gh(metodo, rota, corpo, { lembrar: true })
    }
    const et = res.headers?.get?.('etag')
    if (condicional && et && !segurar) etags.set(chave, et)
    let dados = null
    try { dados = await res.json() } catch { /* corpo vazio */ }
    if (!res.ok) throw new Error(`o GitHub respondeu ${res.status} em ${metodo} ${rota}: ${String(dados?.message ?? '').slice(0, 200)}`)
    if (segurar) pendente = { chave, etag: condicional ? et : null, dados }
    else if (condicional || lembrar || lembrado) memoria.set(chave, dados)
    return dados
  }

  // O que a PRÓPRIA ponte publica entra no que ela lembra. O livro-caixa do plano é o comentário
  // publicado: se a memória ficasse na foto de antes, a volta seguinte com 304 repetiria o comentário que
  // ela acabou de escrever. Só mexe no que já está lembrado — sem memória, a volta seguinte pede a lista
  // ao GitHub e vê o comentário lá.
  function lembrarComentario(n, criado) {
    // o comentário novo entra na ÚLTIMA página lida, que é onde o GitHub o põe. Se aquela página já
    // estava cheia, o novo mora na página seguinte — que não está na memória, e por isso a volta
    // seguinte vai buscá-la no GitHub de verdade. Nos dois casos o livro-caixa continua inteiro.
    const onde = ultimaPagina.get(Number(n))
    if (!onde || onde.cheia || !criado) return
    const chave = chaveDe('GET', rotaLerComentarios(n, onde.pagina))
    const antes = memoria.get(chave)
    if (!Array.isArray(antes)) return
    memoria.set(chave, [...antes, criado])
  }

  // Lê o canal página por página até a primeira que não vem cheia, e devolve a JANELA dos mais novos (até
  // TETO_COMENTARIOS). Cada página tem o seu par ETag/memória: no 304 a volta lê todas elas sem gastar
  // chamada. Falha no meio ESTOURA — meia leitura não pode passar por completa, senão o banco marcaria
  // como apagado o que só não foi lido. `completo` só quando a leitura foi do comentário 1 ao último.
  const ultimaPagina = new Map()
  const cursores = new Map()
  async function lerTodasAsPaginas(n, lembrado) {
    const opcoes = lembrado ? { lembrado: true, lembrar: true } : { condicional: true, lembrar: true }
    const conhecida = cursores.get(Number(n)) ?? 0
    // com cursor, começa uma página antes da janela: a última pode estar quase vazia
    let inicio = conhecida > MAX_PAGINAS ? conhecida - MAX_PAGINAS : 1
    for (;;) {
      const paginas = []
      let pagina = inicio
      let fim = false
      for (; pagina < inicio + MAX_VARREDURA; pagina += 1) {
        const lista = await gh('GET', rotaLerComentarios(n, pagina), undefined, opcoes)
        const dados = Array.isArray(lista) ? lista : []
        paginas.push(dados)
        if (paginas.length > MAX_PAGINAS + 1) paginas.shift()
        if (dados.length < POR_PAGINA) { fim = true; break }
      }
      const ultima = fim ? pagina : pagina - 1
      // o canal encolheu (comentários apagados) e o cursor passou do fim: relê do começo, uma vez
      if (fim && inicio > 1 && paginas.every((p) => p.length === 0)) { cursores.delete(Number(n)); inicio = 1; continue }
      cursores.set(Number(n), ultima)
      ultimaPagina.set(Number(n), { pagina: ultima, cheia: !fim })
      const lidos = paginas.flat()
      const comentarios = lidos.slice(-TETO_COMENTARIOS)
      const total = (ultima - 1) * POR_PAGINA + (paginas.at(-1)?.length ?? 0)
      const truncado = !fim || inicio > 1 || lidos.length > comentarios.length
      return { comentarios, completo: fim && !truncado, truncado, total, paginas: ultima }
    }
  }

  // Idem para a etiqueta, e aqui o preço de esquecer é maior: o `tira` do plano sai das etiquetas que a
  // issue TEM na lista lembrada, então uma memória velha mandaria tirar de novo a que já saiu — e tirar
  // etiqueta que não está na issue é 404, que a ponte estoura.
  function lembrarEtiqueta(n, por, tira = []) {
    const chave = chaveDe('GET', ROTA_ISSUES)
    const antes = memoria.get(chave)
    if (!Array.isArray(antes)) return
    const fora = new Set(tira)
    memoria.set(chave, antes.map((i) => {
      if (Number(i?.number) !== Number(n)) return i
      const nomes = (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name))
      const ficam = nomes.filter((e) => e && e !== por && !fora.has(e))
      return { ...i, labels: [...ficam, por].map((name) => ({ name })) }
    }))
  }

  // Item 2 do lote 2: as seis etiquetas JÁ EXISTEM no repo dele. A ponte só CONFERE — ela não cria
  // etiqueta nenhuma — e para com erro claro, dizendo quais faltam. Uma vez por processo: a resposta não
  // muda no meio do dia, e o erro aparece antes de qualquer comentário ser publicado.
  let conferidas = false
  async function conferirEtiquetas() {
    if (conferidas) return ETIQUETAS
    const brutas = await gh('GET', '/labels?per_page=100')
    const tem = new Set((brutas ?? []).map((l) => String(typeof l === 'string' ? l : l?.name ?? '')))
    const faltam = ETIQUETAS.filter((e) => !tem.has(e))
    if (faltam.length) {
      throw new Error(`faltam etiquetas em ${repo}: ${faltam.join(', ')} — crie-as no GitHub (a ponte não cria etiqueta)`)
    }
    conferidas = true
    return ETIQUETAS
  }

  return {
    repo,
    naoMudou,
    conferirEtiquetas,
    issuesDaCaixa: () => gh('GET', ROTA_ISSUES, undefined, { condicional: true, segurar: true }),
    // a lista passa a valer: o ETag dela volta a ser mandado e o 304 volta a ler o lembrado. Quem chama
    // só diz isto depois de ler os comentários de todas as issues da lista.
    listaVista: () => {
      if (!pendente) return false
      const { chave, etag, dados } = pendente
      pendente = null
      if (etag) etags.set(chave, etag)
      memoria.set(chave, dados)
      return true
    },
    // as duas lembradas: o que a volta do 304 lê. Sem memória elas pedem a lista, e aí a volta vale o
    // mesmo que uma de 200 — nunca devolvem o símbolo, porque quem chama já sabe que o GitHub não mudou.
    issuesLembradas: () => gh('GET', ROTA_ISSUES, undefined, { lembrado: true, lembrar: true }),
    comentariosLembrados: (n) => lerTodasAsPaginas(n, true),
    comentarios: (n) => lerTodasAsPaginas(n, false),
    comentar: async (n, corpo) => {
      const criado = await gh('POST', rotaComentarios(n), { body: corpo })
      lembrarComentario(n, criado)
      return criado
    },
    etiquetar: async (n, por, tira = []) => {
      const feito = await Promise.all([
        gh('POST', `/issues/${Number(n)}/labels`, { labels: [por] }),
        ...tira.map((e) => gh('DELETE', `/issues/${Number(n)}/labels/${encodeURIComponent(e)}`))
      ])
      lembrarEtiqueta(n, por, tira)
      return feito
    }
  }
}

// ── o retrato em lotes que cabem no corpo (lote 11) ──────────────────────────────────────────────────
// A API recusa corpo acima de 64 KB (LIMITE_CORPO, e ele não aumenta: é o freio que protege o servidor).
// Um retrato de 140 comentários passa disso e tomaria 413, derrubando a volta INTEIRA — demandas,
// etiquetas e respostas junto. Então o retrato vai em lotes contados em BYTES (acento ocupa dois), com
// folga sob o limite, e um canal grande se divide em vários envios.
export const LIMITE_RETRATO = 48 * 1024
const bytes = (v) => Buffer.byteLength(JSON.stringify(v), 'utf8')

export function lotesDoRetrato(canais, limite = LIMITE_RETRATO) {
  const vazio = bytes({ canais: [] })
  const lotes = []
  let atual = []
  let usado = vazio
  const fechar = () => { if (atual.length) lotes.push(atual); atual = []; usado = vazio }

  for (const canal of canais ?? []) {
    const mensagens = canal.mensagens ?? []
    const cabecalho = bytes({ ...canal, mensagens: [], ids: [] }) + 2
    // 1) corta as mensagens em nacos que cabem sozinhos num corpo
    const partes = []
    let parte = []
    let custo = cabecalho
    for (const m of mensagens) {
      const tamanho = bytes(m) + 1
      if (parte.length && custo + tamanho > limite - vazio) { partes.push(parte); parte = []; custo = cabecalho }
      parte.push(m)
      custo += tamanho
    }
    partes.push(parte)
    // 2) só o ÚLTIMO naco fecha o canal, e fecha com a lista inteira de ids: o que ficou nos nacos
    // anteriores não pode ser tomado por apagado
    for (let i = 0; i < partes.length; i += 1) {
      const ultima = i === partes.length - 1
      const pedaco = { ...canal, mensagens: partes[i], completo: ultima ? Boolean(canal.completo) : false }
      if (ultima && canal.completo && partes.length > 1) pedaco.ids = mensagens.map((m) => m.id)
      const tam = bytes(pedaco) + 1
      if (atual.length && usado + tam > limite) fechar()
      atual.push(pedaco)
      usado += tam
    }
  }
  fechar()
  return lotes
}

// ── uma volta ────────────────────────────────────────────────────────────────────────────────────────
// Os pedidos de ok vivem no Oráculo (migração 0007), não em arquivo ao lado: é o mesmo lugar que o card
// da ilha lê e escreve, então não existe duas verdades para desencontrar.
// `estado` é o que a volta leva para a seguinte (hoje, só o retrato que ficou devendo). Quem chama é
// dono dele: a vigia cria um e reaproveita; o `uma-volta` do CLI nasce com um vazio, como deve ser.
export async function umaVolta({ gh, api, agora = () => Date.now(), registrar = () => {}, estado = {} } = {}) {
  // O 304 fala do lado do GITHUB, e só dele (lote 6, item 1): quem anda no Oráculo tem comentário e
  // etiqueta para sair, e sair no 304 deixava o relato preso até alguém mexer numa issue ou a vigia
  // reiniciar — foi o que atrasou os eventos da issue #4 em 10/12. Então a volta segue com a lista e os
  // comentários LEMBRADOS: se a lista não mudou, os comentários também não, e ninguém pergunta de novo,
  // issue por issue.
  const resposta = await gh.issuesDaCaixa()
  const noGitHub = resposta !== gh.naoMudou
  if (!noGitHub) registrar({ etapa: '304', nota: 'o GitHub não mudou; a volta segue com a lista lembrada' })
  const brutas = noGitHub ? resposta : await gh.issuesLembradas()
  const lerComentarios = noGitHub ? gh.comentarios : gh.comentariosLembrados
  const issues = []
  const avisos = []
  for (const i of brutas ?? []) {
    const etiquetas = (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name))
    // PR só entra pelo canal da conversa (lote 9): demanda, importação, resumo e andamento seguem sendo
    // coisa de issue, e um PR gritando `demanda` continua sendo pulado.
    if (i.pull_request && !etiquetas.includes(ETIQUETA_CONVERSA)) continue
    const { comentarios: cs, completo, truncado = false, total = (cs ?? []).length } = await lerComentarios(i.number)
    // o teto avisa em vez de calar (EN1.4, P1-17): perto dele e acima dele, uma linha no registro
    if (total >= PERTO_DO_TETO) {
      avisos.push({ issue: i.number, nivel: truncado ? 'teto' : 'perto-do-teto', total, lidos: (cs ?? []).length, teto: TETO_COMENTARIOS })
    }
    issues.push({
      numero: i.number,
      url: i.html_url,
      titulo: i.title ?? '',
      corpo: i.body ?? '',
      fechada: i.state === 'closed',
      etiquetas,
      // `completo` diz se TODAS as páginas de comentários vieram (lote 11). Leitura que bateu no teto de
      // páginas chega como false, e aí o banco não marca nada como apagado: retrato parcial não apaga.
      completo,
      // a janela tem só os mais novos (EN1.4): o plano não republica o que ficou fora dela
      truncado,
      // `app` é o `performed_via_github_app.slug` do GitHub: é ele que confirma a Trama (lote 9, item 7)
      comentarios: (cs ?? []).map((c) => ({
        id: c.id, corpo: c.body ?? '', em: Date.parse(c.created_at ?? 0) || 0,
        app: c.performed_via_github_app?.slug ?? null
      }))
    })
  }
  // Lote 7, item 3: só agora a lista conta como vista — com os comentários de todas as issues lidos. Se
  // a leitura de alguma falhar, a volta morre com o ETag da lista de fora, e a seguinte pede tudo de
  // novo em vez de tomar 304 e ler comentário velho da memória.
  gh.listaVista()

  // Lote 10: o que os agentes disseram vira linha no banco, para a aba "Conversas" da janela do Actions
  // ler sem falar com o GitHub. Só nas voltas em que o GitHub mudou (no 304 a lista é a mesma, e gravar
  // de novo seria escrita à toa) — ou quando o retrato anterior ficou devendo. O texto vai no CORPO da
  // chamada; no registro vai só a conta.
  //
  // Lote 11: o retrato é VITRINE, o plano é o SERVIÇO. Retrato que falha fica no registro, marca que
  // ficou devendo e sai da frente: demanda, etiqueta e resposta seguem na mesma volta.
  if (noGitHub || estado.retratoAtrasado) {
    estado.retratoAtrasado = false
    const lotes = lotesDoRetrato(canaisParaGravar(issues))
    try {
      for (const canais of lotes) await api('POST', '/actions/conversas', { canais })
      registrar({ etapa: 'conversas', nota: `${issues.length} canal(is) em ${lotes.length} envio(s)` })
    } catch (e) {
      estado.retratoAtrasado = true
      // o motivo é da API (status e erro dela), nunca o texto de ninguém
      registrar({ etapa: 'conversas-falhou', nota: String(e?.message ?? e).slice(0, 200) })
    }
  }

  const [{ projetos = [] } = {}, { execucoes = [] } = {}, { resumos = [] } = {}] = await Promise.all([
    api('GET', '/actions/projetos'), api('GET', '/actions/execucoes'), api('GET', '/actions/resumos')
  ])
  // Rastro uma vez por processo (EN1.4): o aviso do teto, quando o nível do canal muda, e o formato
  // inválido, por comentário. A vigia guarda o `estado` entre as voltas; sem isso, a cada 20 s o mesmo
  // comentário velho voltaria ao registro.
  const avisados = (estado.avisosDoTeto ??= new Map())
  const avisosNovos = avisos.filter((a) => avisados.get(a.issue) !== a.nivel)
  for (const a of avisosNovos) {
    avisados.set(a.issue, a.nivel)
    registrar({ etapa: 'teto-de-leitura', issue: a.issue, nota: `${a.nivel}: ${a.total} comentários no canal; a leitura vê os ${a.lidos} mais novos (teto ${a.teto})` })
  }
  const rastreados = (estado.formatosRastreados ??= new Set())
  const acoes = plano({ issues, execucoes, projetos, pedidos: resumos, agora: agora() }).filter((a) => {
    if (a.tipo !== 'formato-invalido') return true
    const chave = `${a.issue}/${a.comentario}`
    if (rastreados.has(chave)) return false
    rastreados.add(chave)
    return true
  })
  // etiqueta que falta é pane da casa, não da volta: confere ANTES de publicar o primeiro comentário
  if (acoes.some((a) => a.tipo === 'etiquetar')) await gh.conferirEtiquetas()

  for (const a of acoes) {
    if (a.tipo === 'comentar') await gh.comentar(a.issue, a.corpo)
    else if (a.tipo === 'etiquetar') await gh.etiquetar(a.issue, a.por, a.tira)
    else if (a.tipo === 'criar-execucao' || a.tipo === 'importar-execucao') {
      const corpo = { instrucao: a.instrucao, titulo: a.titulo }
      // issue sem a linha `projeto:` não trava (item 5): a execução nasce sem projeto e ESPERA — desde
      // 10/12 (lote 6, item 2) demanda sem projeto não vai para sessão nenhuma, nem para a ociosa
      if (a.projeto) corpo.projeto = a.projeto
      // EN5.3 RT7 (caso #15): o nome declarado que a lista não resolveu vai exato ao servidor, que
      // guarda a pendência (a execução nasce sem projeto e espera); nunca é descartado em silêncio
      else if (a.projetoDeclarado) corpo.projeto = a.projetoDeclarado
      // o `estado` é o que separa mostrar de despachar: com ele o servidor guarda a execução como
      // retrato e NÃO chama o despachante (lote 4, item 1)
      if (a.estado) corpo.estado = a.estado
      await api('POST', '/actions/execucoes', corpo)
    } else if (a.tipo === 'responder-execucao' || a.tipo === 'anotar-execucao') {
      // a mesma rota para as duas (EN1.3): quem decide o que o comentário vira é o servidor, pela geração e
      // pelo estado de agora; o plano só diz o que viu. Comentário nunca muda estado.
      await api('POST', `/actions/execucoes/${a.execucao}/responder`, { texto: a.texto, ...(a.geracao ? { geracao: a.geracao } : {}) })
    } else if (a.tipo === 'enfileirar-execucao') await api('POST', `/actions/execucoes/${a.execucao}/enfileirar`)
    else if (a.tipo === 'concluir-execucao') await api('POST', `/actions/execucoes/${a.execucao}/concluir`)
    else if (a.tipo === 'pedir-ok') {
      await api('POST', '/actions/resumos', { chave: a.chave, issue: a.issue, url: a.url, pergunta: a.pergunta })
    } else if (a.tipo === 'publicar-resumo') {
      const { execucoes: todas = [] } = (await api('GET', '/actions/execucoes')) ?? {}
      const corpo = `${PREFIXO} resumo: com o ok dele.\n\n${textoDoResumo(todas, { agora: agora() })}\n\n${MARCA_COMENTARIO(`${a.chave}/publicado`)}`
      await gh.comentar(a.issue, corpo)
      await api('POST', `/actions/resumos/${a.resumo}/publicado`)
    }
    // `conversa-segurada` nao cai em nenhum ramo de proposito (lote 9, item 5): o freio de laco se cumpre
    // justamente NAO fazendo nada — o comentario fica la, com a chave dele, e nasce na hora seguinte. O
    // que ele precisa e' aparecer no registro, e e' o que a linha abaixo faz.
    // `formato-invalido` também não cai em ramo nenhum (EN1.4): é só rastro, e a linha abaixo é ele
    registrar({ etapa: a.tipo, issue: a.issue, chave: a.chave ?? (a.motivo ? `${a.motivo}/${a.comentario}` : undefined) })
  }
  return { acoes, mudou: noGitHub, ...(avisosNovos.length ? { avisos: avisosNovos } : {}) }
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────
export async function principal(argv, { env = process.env, buscar = fetch, dormir = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const [cmd, ...resto] = argv
  const saida = (o, c = 0) => { console.log(JSON.stringify(o)); return c }
  try {
    if (cmd === 'pedidos') {
      const api = clienteActions({ env, buscar })
      const { resumos = [] } = (await api('GET', '/actions/resumos')) ?? {}
      return saida({ ok: true, pedidos: resumos })
    }
    if (cmd === 'ok' || cmd === 'negar') {
      // ferramenta de teste e manutenção: o ok de verdade é o botão do card da ilha, que chama esta MESMA
      // rota. Por isso aqui pede o token da tela — o da ponte toma 403 nela, e é isso que se quer.
      const alvo = resto[0]
      if (!alvo) throw new Uso(`uso: ${cmd} <id|chave> (veja em \`pedidos\`)`)
      const motivo = resto.slice(1).join(' ').trim()
      const api = clienteActions({ env, buscar, rotas: ROTAS_MANUTENCAO, variavel: 'ACTIONS_TOKEN_TELA' })
      const { resumos = [] } = (await api('GET', '/actions/resumos')) ?? {}
      const p = resumos.find((x) => x.id === alvo || x.chave === alvo)
      if (!p) throw new Uso('pedido não encontrado')
      await api('POST', `/actions/resumos/${p.id}/${cmd === 'ok' ? 'ok' : 'recusar'}`, motivo ? { motivo } : {})
      return saida({ ok: true, id: p.id, chave: p.chave, estado: cmd === 'ok' ? 'ok' : 'negado', nota: 'o resumo sai na próxima volta da vigia' })
    }
    if (cmd === 'assumir') {
      // o recibo é o livro-caixa (regra 3 do rick.mjs): publicado com a marca, o plano pula esse chamado
      // para sempre — reinício, 304 e fila destravada não abrem uma segunda execução dele
      const [pr, comentario, ...texto] = resto
      const recibo = texto.join(' ').trim()
      if (!/^\d+$/.test(String(pr ?? '')) || !/^\d+$/.test(String(comentario ?? '')) || !recibo) {
        throw new Uso('uso: assumir <pr> <comentario> <recibo>')
      }
      const gh = clienteGitHub({ env, buscar })
      const corpo = `${PREFIXO} ${recibo}\n\n${MARCA_COMENTARIO(chaveAssumida(pr, comentario))}`
      const criado = await gh.comentar(Number(pr), corpo)
      return saida({ ok: true, issue: Number(pr), comentario: String(comentario), recibo: criado?.id ?? null })
    }
    if (cmd === 'uma-volta' || cmd === 'vigiar') {
      // fora do `servir` o --ligar continua obrigatório. Quem sobe a vigia junto do despachante é o
      // runtime/actions/ponte/vigia.mjs, que o servir do Omni sobe, e é ELE que passa o --ligar.
      if (cmd === 'vigiar' && !resto.includes('--ligar')) {
        throw new Uso('a vigia só sobe com --ligar (ela fala com o GitHub de verdade)')
      }
      const gh = clienteGitHub({ env, buscar })
      const api = clienteActions({ env, buscar })
      if (cmd === 'uma-volta') {
        const r = await umaVolta({ gh, api })
        return saida({ ok: true, repo: gh.repo, mudou: r.mudou, acoes: r.acoes.map((a) => ({ tipo: a.tipo, issue: a.issue })), avisos: r.avisos })
      }
      console.log(JSON.stringify({ ok: true, vigia: 'de pé', repo: gh.repo, intervalo: `${INTERVALO_MS / 1000}s` }))
      // o estado atravessa as voltas: é por ele que o retrato que falhou é tentado de novo
      const estado = {}
      for (;;) {
        try {
          const r = await umaVolta({ gh, api, estado })
          if (r.acoes.length) console.log(JSON.stringify({ em: new Date().toISOString(), acoes: r.acoes.map((a) => ({ tipo: a.tipo, issue: a.issue })) }))
          // o teto avisa no log do servir (a vigia repassa as linhas), uma vez por mudança de nível
          if (r.avisos?.length) console.log(JSON.stringify({ em: new Date().toISOString(), avisos: r.avisos }))
        } catch (e) {
          console.log(JSON.stringify({ em: new Date().toISOString(), erro: String(e.message).slice(0, 300) }))
        }
        await dormir(INTERVALO_MS)
      }
    }
    throw new Uso(`comando desconhecido: ${cmd ?? '(nenhum)'}`)
  } catch (e) {
    return saida({ ok: false, erro: e.message }, e instanceof Uso ? 2 : 1)
  }
}

if (process.argv[1] && mesmoCaminho(process.argv[1], fileURLToPath(import.meta.url))) {
  principal(process.argv.slice(2)).then((c) => { process.exitCode = c })
}
