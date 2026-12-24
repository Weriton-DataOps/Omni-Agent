// A conversa dos agentes e as demandas da caixa, como a aba "Conversas" da janela do Actions as lê
// (lote 10). Migração 0008.
//
// As regras que mandam aqui:
//  1. **a tela nunca fala com o GitHub** — a vigia grava o retrato, a tela lê o banco. Uma janela aberta
//     não gasta chamada de API nem vaza token para o navegador;
//  2. **"situação" é conta do servidor**, em função pura (`situacaoDaMensagem`, `situacaoDaExecucao`):
//     a tela desenha a frase pronta. Regra em dois lugares é regra que desencontra;
//  3. **o texto é de fora** — entra como TEXTO (nada de HTML, nada de escapar na gravação) e sai
//     escapado na tela. Quem escapa é quem desenha, uma vez só;
//  4. o id do comentário é a chave: reinício, 304 e edição não duplicam linha;
//  5. nada de id técnico, marca invisível, nome de rota ou termo de dentro nas frases — quem lê é ele.
import { contexto } from './escrita.mjs'
import { listarExecucoes } from './leitura.mjs'
import { AGENTES, LIMITE_TEXTO_CONVERSA, marcaDe, marcaDeConversa } from './ponte/rick.mjs'

export const CANAIS = ['conversa', 'demanda']
export const GRUPOS = ['espera-voce', 'andando', 'espera-agente', 'concluida']
const LIMITE = { titulo: 300, url: 500, texto: LIMITE_TEXTO_CONVERSA, id: 64 }
const CURTO = 90

const soPonte = (c, o) => { if (c.ator !== 'ponte') throw new Error(`${o} só pela vigia da ponte`) }
const limpo = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max)
const umaLinha = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim()
const encurtar = (t) => (t.length > CURTO ? `${t.slice(0, CURTO)}…` : t)
const agente = (dito) => AGENTES.find((a) => a === dito) ?? null

// ── o texto que ele lê ───────────────────────────────────────────────────────────────────────────────
// A 1ª linha (assinatura) e a linha `para:` viram nome e destinatário na tela, então saem do texto; a
// marca invisível do livro-caixa também. O que sobra é o que o agente de fato disse.
const MARCA_HTML = /<!--[\s\S]*?-->/g
const MARCA_LINHA = /^\[[a-zà-ú]+\] #[^\n]*\n?/i
const ASSINATURA = new RegExp(`^(?:\\*\\*|__|\\*|_)?[ \\t]*(?:${AGENTES.join('|')})[ \\t]*(?:\\*\\*|__|\\*|_)?[ \\t]*·[ \\t]*`, 'i')
const SO_PARA = /^[ \t]*(?:\*\*|__|\*|_)?[ \t]*para[ \t]*:[ \t]*([^\n]+?)[ \t]*(?:\*\*|__|\*|_)?[ \t]*$/i

const ehLinhaDePara = (linha) => {
  const m = SO_PARA.exec(String(linha ?? ''))
  return Boolean(m) && m[1].split(',').every((d) => AGENTES.some((a) => a.toLowerCase() === d.trim().toLowerCase()))
}

export function textoLimpo(texto) {
  const linhas = String(texto ?? '').replace(MARCA_HTML, '').replace(MARCA_LINHA, '').split('\n')
  if (linhas.length) linhas[0] = linhas[0].replace(ASSINATURA, '')
  for (let i = 0; i < Math.min(2, linhas.length); i += 1) {
    if (ehLinhaDePara(linhas[i])) { linhas.splice(i, 1); break }
  }
  while (linhas.length && !linhas[0].trim()) linhas.shift()
  while (linhas.length && !linhas.at(-1).trim()) linhas.pop()
  // o `para\:` que a ponte escapou no corpo (EN1.4) é, para quem lê, o `para:` que a sessão escreveu
  return linhas.map((l) => l.replace(PARA_ESCAPADO, '$1:')).join('\n').trim()
}
const PARA_ESCAPADO = /^([ \t]*(?:[>*+-][ \t]*)*(?:\*\*|__|\*|_)?[ \t]*para[ \t]*)\\:/i

// ── o tempo em português ─────────────────────────────────────────────────────────────────────────────
export function duracao(ms) {
  const m = Math.round(Number(ms) / 60_000)
  if (!Number.isFinite(m) || m <= 0) return 'menos de 1 min'
  if (m < 60) return `${m} min`
  const h = Math.round(m / 60)
  return h < 24 ? `${h} h` : `${Math.round(h / 24)} d`
}

export function desde(em, agora = Date.now()) {
  const ms = Number(agora) - Number(em)
  return !Number.isFinite(ms) || ms < 45_000 ? 'agora mesmo' : `há ${duracao(ms)}`
}

// ── as frases do trabalho ────────────────────────────────────────────────────────────────────────────
// Um evento da execução vira uma linha da conversa. `texto` é o que aparece; `detalhe` é o motivo
// inteiro, que a tela abre no clique (falha longa não cabe na linha, mas não pode sumir).
export function frasesDoEvento(ev, ex = null) {
  const detalhe = String(ev?.nota ?? '')
  const nota = umaLinha(detalhe.replace(MARCA_HTML, '').replace(MARCA_LINHA, ''))
  const sessao = ex?.destino?.nome ? ` ${ex.destino.nome}` : ' aberta'
  const com = (rotulo) => (nota ? `${rotulo}: ${encurtar(nota)}` : rotulo)
  const mapa = {
    'na fila': () => 'recebi',
    enviada: () => `com a sessão${sessao}`,
    andando: () => com('trabalhando'),
    concluida: () => com('concluí'),
    'sem sessão': () => 'nenhuma sessão do Omni aberta',
    bloqueada: () => com('parada, esperando você'),
    falhou: () => com('falhou')
  }
  const fazer = mapa[String(ev?.estado ?? '')]
  return { texto: fazer ? fazer() : encurtar(nota), detalhe }
}

const ESPERA_DO_ESTADO = {
  'na fila': 'Omni', enviada: 'Omni', andando: 'Omni',
  'sem sessão': 'weriton', bloqueada: 'weriton', falhou: 'weriton',
  concluida: null
}

// anotação e atualização em voo (EN1.3) carregam o estado de agora, mas não são ele: a frase vem do
// evento que o pôs
const eventoDoEstado = (ex) => {
  const eventos = ex?.eventos ?? []
  return [...eventos].reverse().find((e) => e.estado === ex?.estado && !e.anotacao && !e.atualizacao) ?? eventos.at(-1) ?? null
}

// A situação de uma execução solta (a demanda da caixa, que não nasceu de mensagem dirigida).
export function situacaoDaExecucao(ex, agora = Date.now()) {
  if (!ex) return { espera: null, frase: 'sem execução aberta' }
  const { texto } = frasesDoEvento(eventoDoEstado(ex), ex)
  // `concluida` espera NINGUÉM, e `?? 'Omni'` apagaria isso: estado conhecido manda, mesmo valendo null
  const estado = String(ex.estado)
  return { espera: Object.hasOwn(ESPERA_DO_ESTADO, estado) ? ESPERA_DO_ESTADO[estado] : 'Omni', frase: texto || estado }
}

// A situação de UMA mensagem dirigida — a função pura do item "situação se calcula no servidor".
// Ordem das perguntas: sem destinatário é aviso; respondida fecha a conta; ao Omni manda a execução;
// a outro agente, espera ele. `agora` entra por parâmetro: nada de relógio escondido.
export function situacaoDaMensagem({ mensagem, resposta = null, execucao: ex = null, agora = Date.now() } = {}) {
  const para = (mensagem?.para ?? []).filter(Boolean)
  if (!para.length) return { espera: null, frase: 'aviso, não espera resposta' }
  if (resposta) return { espera: null, frase: `respondida em ${duracao(Number(resposta.em) - Number(mensagem.em))}` }
  if (!para.includes('Omni')) return { espera: para[0], frase: `esperando ${para.join(' e ')} ${desde(mensagem.em, agora)}` }
  if (!ex) return { espera: 'Omni', frase: `esperando o Omni ${desde(mensagem.em, agora)}` }
  const ev = eventoDoEstado(ex)
  const { texto } = frasesDoEvento(ev, ex)
  switch (String(ex.estado)) {
    case 'na fila': return { espera: 'Omni', frase: `na fila do Omni ${desde(ex.criadoEm, agora)}` }
    case 'enviada':
    case 'andando': return { espera: 'Omni', frase: `o Omni está nela ${desde(ex.criadoEm, agora)}` }
    case 'sem sessão': return { espera: 'weriton', frase: 'na fila: nenhuma sessão do Omni aberta' }
    case 'concluida': return { espera: null, frase: `concluída em ${duracao(Number(ev?.em ?? agora) - Number(mensagem.em))}, respondendo` }
    case 'bloqueada':
    case 'falhou': return { espera: 'weriton', frase: texto }
    default: return { espera: 'Omni', frase: texto }
  }
}

const grupoDe = (espera) => (espera === 'weriton' ? 'espera-voce' : espera === 'Omni' ? 'andando' : espera ? 'espera-agente' : 'concluida')

// ── gravar (só a vigia) ──────────────────────────────────────────────────────────────────────────────
// `completo` é o freio do apagado: a vigia só diz `true` quando leu TODAS as páginas de comentários do
// canal. Leitura que parou no meio chega com `false`, e aí nada é marcado como apagado — retrato parcial
// nunca pode apagar história.
//
// Canal grande vai dividido em vários envios (o corpo da API tem limite): cada pedaço traz um naco das
// mensagens, e só o último traz `completo: true` com `ids`, a lista INTEIRA dos comentários do canal. É
// ela que diz o que existe lá fora — o que o pedaço trouxe nunca pode apagar o que veio no pedaço antes.
export function gravarConversas(db, op, { canais } = {}) {
  const c = contexto(op)
  soPonte(c, 'gravar a conversa dos agentes')
  if (!Array.isArray(canais)) throw new Error('canais: uma lista de canais')
  const conta = { canais: 0, mensagens: 0, apagadas: 0 }
  for (const bruto of canais) {
    const issue = Number(bruto?.issue)
    if (!Number.isInteger(issue) || issue <= 0) throw new Error('issue: um número inteiro positivo')
    if (!CANAIS.includes(bruto?.tipo)) throw new Error(`tipo: ${CANAIS.join(' ou ')}`)
    db.prepare(`INSERT INTO _conversas_canais (issue, tipo, titulo, url, autor, fechada, visto_em)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (issue) DO UPDATE SET tipo = excluded.tipo, titulo = excluded.titulo, url = excluded.url,
        autor = excluded.autor, fechada = excluded.fechada, visto_em = excluded.visto_em`)
      .run(issue, bruto.tipo, limpo(bruto.titulo, LIMITE.titulo), limpo(bruto.url, LIMITE.url),
        agente(bruto.autor), bruto.fechada ? 1 : 0, c.agora)
    conta.canais += 1

    const vistas = new Set()
    for (const m of bruto.mensagens ?? []) {
      const id = limpo(m?.id, LIMITE.id)
      if (!id) throw new Error('mensagem sem id do comentário')
      vistas.add(id)
      const texto = limpo(m?.texto, LIMITE.texto)
      const para = (m?.para ?? []).map(agente).filter(Boolean).join(',')
      const antes = db.prepare('SELECT texto, para, apagado_em FROM _conversas WHERE id = ?').get(id)
      // nada mudou? então nada é escrito: a volta que relê os mesmos comentários não toca no banco.
      // Edição no GitHub muda o texto e carimba QUANDO mudou; texto igual nunca carimba nada.
      if (antes && antes.texto === texto && antes.para === para && antes.apagado_em === null) continue
      db.prepare(`INSERT INTO _conversas (id, issue, autor, para, texto, em, editado_em, apagado_em)
        VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
        ON CONFLICT (id) DO UPDATE SET autor = excluded.autor, para = excluded.para, texto = excluded.texto,
          editado_em = ?, apagado_em = NULL`)
        .run(id, issue, agente(m?.autor), para, texto, Number(m?.em) || 0, c.agora)
      conta.mensagens += 1
    }
    if (bruto?.completo) {
      const conhecidos = Array.isArray(bruto.ids) ? new Set(bruto.ids.map((i) => limpo(i, LIMITE.id))) : vistas
      for (const l of db.prepare('SELECT id FROM _conversas WHERE issue = ? AND apagado_em IS NULL').all(issue)) {
        if (conhecidos.has(l.id)) continue
        db.prepare('UPDATE _conversas SET apagado_em = ? WHERE id = ?').run(c.agora, l.id)
        conta.apagadas += 1
      }
    }
  }
  return conta
}

// ── ler (a tela) ─────────────────────────────────────────────────────────────────────────────────────
const execucoesDoCanal = (todas, canal) => todas.filter((e) => {
  const m = canal.tipo === 'conversa' ? marcaDeConversa(e?.instrucao) : marcaDe(e?.instrucao)
  return Boolean(m) && Number(m.numero) === Number(canal.issue)
})

export function listarConversas(db, { agora = Date.now(), execucoes } = {}) {
  const todas = execucoes ?? listarExecucoes(db)
  const canais = []
  for (const canal of db.prepare('SELECT * FROM _conversas_canais').all()) {
    const mensagens = db.prepare('SELECT * FROM _conversas WHERE issue = ? ORDER BY em, id').all(canal.issue)
      .map((l) => ({ ...l, para: l.para ? l.para.split(',') : [] }))
    const minhas = execucoesDoCanal(todas, canal)
    // a execução que nasceu DAQUELA mensagem (conversa) — a demanda não tem mensagem de origem
    const porComentario = new Map()
    for (const e of minhas) {
      const m = marcaDeConversa(e?.instrucao)
      if (m) porComentario.set(String(m.comentario), e)
    }
    const linha = []
    const situacoes = []
    for (const m of mensagens) {
      // respondida = alguém de quem ela esperava falou depois (a conclusão publicada pelo Omni conta)
      const resposta = mensagens.find((o) => Number(o.em) > Number(m.em) && m.para.includes(String(o.autor)))
      const execucao = porComentario.get(m.id) ?? null
      const s = situacaoDaMensagem({ mensagem: m, resposta: resposta ?? null, execucao, agora })
      situacoes.push(s)
      linha.push({
        tipo: 'mensagem',
        id: m.id,
        autor: m.autor ?? 'sem assinatura',
        paraQuem: m.para.join(' e '),
        texto: textoLimpo(m.texto),
        em: m.em,
        editado: Boolean(m.editado_em),
        apagado: Boolean(m.apagado_em),
        espera: s.espera,
        frase: s.frase
      })
    }
    for (const e of minhas) {
      for (const ev of e.eventos ?? []) {
        const { texto, detalhe } = frasesDoEvento(ev, e)
        if (texto) linha.push({ tipo: 'evento', estado: ev.estado, texto, detalhe, em: ev.em })
      }
      // execução sem mensagem de origem (a demanda da caixa) entra na conta da situação do canal
      if (!marcaDeConversa(e?.instrucao)) situacoes.push(situacaoDaExecucao(e, agora))
    }
    linha.sort((a, b) => Number(a.em) - Number(b.em))

    const melhor = situacoes.slice().sort((a, b) => GRUPOS.indexOf(grupoDe(a.espera)) - GRUPOS.indexOf(grupoDe(b.espera)))[0]
    const ultima = mensagens.at(-1) ?? null
    // "há quanto tempo": a última fala; a demanda da caixa não tem fala nenhuma, e aí vale o último
    // passo do trabalho — dizer "agora mesmo" porque a vigia acabou de passar por ali seria mentira
    const quando = Number(ultima?.em ?? linha.at(-1)?.em ?? canal.visto_em)
    const grupo = melhor ? grupoDe(melhor.espera) : canal.fechada ? 'concluida' : 'espera-agente'
    canais.push({
      tipo: canal.tipo,
      issue: canal.issue,
      titulo: canal.titulo,
      url: canal.url,
      fechada: Boolean(canal.fechada),
      quemPediu: ultima?.autor ?? canal.autor ?? 'sem assinatura',
      paraQuem: ultima?.para.join(' e ') || '—',
      quando,
      desde: desde(quando, agora),
      grupo,
      agora: melhor ? melhor.frase : canal.fechada ? 'fechada na caixa' : 'ninguém pegou ainda',
      linha
    })
  }
  const peso = (c) => GRUPOS.indexOf(c.grupo) * 10 + (c.tipo === 'conversa' ? 0 : 1)
  canais.sort((a, b) => peso(a) - peso(b) || b.quando - a.quando)
  return { ok: true, esperandoVoce: canais.filter((c) => c.grupo === 'espera-voce').length, canais }
}
