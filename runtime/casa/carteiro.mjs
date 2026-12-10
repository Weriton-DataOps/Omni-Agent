// O carteiro (F2, plano 4a, §3.5): a fila de execuções mora no agente (o Oráculo, no E3); o Omni tira
// dela, escolhe a sessão do VS Code, assume (o agente devolve 409 se outra mão levou), grava o pedido e
// entrega por um `claude -p` de vida curta. Tudo pelo `chamar`, com o token de visita. Cada execução
// termina num recibo (assumido, recusado ou falhou) que vira a linha do despacho no omni.db.
import { aceitaPapel, rotaDeclarada } from './chamar-agente.mjs'
import { donoDaExecucao, escolherDestino, montarPedido } from './pedido-execucao.mjs'

const AMOSTRA_ASSUMIR = '/v1/actions/execucoes/20261109-120000-abcd/assumir'
const VISITA = { papel: 'visita' }

export function temFila(rotas) {
  const rota = rotaDeclarada(rotas, 'POST', AMOSTRA_ASSUMIR)
  return rota !== null && aceitaPapel(rota, 'visita')
}

const erroDe = (r) => r?.corpo?.erro || `status ${r?.status}`
// O estado que o agente REALMENTE gravou (envelope { ok, dados } da escrita). É o que diz se a execução
// voltou à fila ou parou de vez.
const estadoGravado = (r) => (r?.status === 200 ? String(r?.corpo?.dados?.estado ?? '') : '')

// A espera por sessão (lote 5, item 2 do Oracle, 10/12): relatar "sem sessão" numa execução que nasceu na
// ponte a devolve à FILA — a resposta vem `na fila`. Não é erro nem fim: a próxima volta a entrega na
// primeira sessão livre. O que não pode acontecer é um relato (e um comentário na issue) a cada 60 s, nem
// um recibo "falhou/sem sessão" se repetindo no omni.db por horas.
const NA_FILA = 'na fila'
const SEGUE_NA_FILA = 'sem sessão agora: segue na fila'

export function criarCarteiro({
  chamar, agentes, sessoes, entregar, gravarPedido, marcar, maos,
  pastaActions = '', log = () => {}, intervaloMs = 60_000, intervaloSessoesMs = 5_000
}) {
  const corridas = new Map() // agente -> { promessa, repetir }
  const espera = new Set() // agente/execução cuja espera por sessão já foi relatada
  let parado = false
  let timer = null
  let olho = null
  let retrato = null

  const retratoDasSessoes = () => (sessoes() || []).map((s) => `${s?.nome}|${s?.status}|${s?.cwd}`).sort().join('|')

  // Enquanto alguém espera por sessão, dormir os 60 s inteiros é desperdício: a sessão que abre (ou que
  // desocupa) é o gatilho natural. O olho só existe durante a espera — fila sem espera não paga leitura de
  // sessão nenhuma — e nunca é o que faz a entrega acontecer: quem entrega é a varredura, com ou sem ele.
  function esperar(chave) {
    espera.add(chave)
    if (olho || parado) return
    retrato = retratoDasSessoes()
    olho = setInterval(() => {
      if (espera.size === 0) { apagarOlho(); return }
      const agora = retratoDasSessoes()
      if (agora === retrato) return
      retrato = agora
      varrer()
    }, intervaloSessoesMs)
    olho.unref?.()
  }

  function apagarOlho() {
    if (olho) { clearInterval(olho); olho = null }
  }

  async function estado(agente, id, corpo) {
    const r = await chamar(agente, 'POST', `/v1/actions/execucoes/${id}/estado`, corpo, VISITA)
    if (r.status !== 200) log(`${agente}/${id}: o estado ${corpo.estado} não foi gravado (${erroDe(r)})`)
    return r
  }

  // Devolve o recibo da execução, ou null quando não há nada novo a dizer (espera já relatada).
  async function despachar(agente, id, mesa) {
    const chave = `${agente}/${id}`
    // a marca da espera vale uma volta: cada rodada decide de novo. Entregue, recusada, falhada ou saída da
    // fila, ela cai aqui — só a espera que continua a recria, no `esperar` lá embaixo.
    const jaRelatada = espera.delete(chave)
    const lida = await chamar(agente, 'GET', `/v1/actions/execucoes/${id}`, undefined, VISITA)
    if (lida.status !== 200) return { estado: 'falhou', detalhe: `leitura: ${erroDe(lida)}` }
    const ex = lida.corpo
    if (ex.estado !== 'na fila') return { estado: 'recusado', detalhe: `fora da fila (${ex.estado})` }

    const projeto = ex.projeto ? mesa.projetos.find((p) => String(p?.nome).toLowerCase() === ex.projeto.toLowerCase()) ?? null : null
    let ponto = null
    if (ex.slug) {
      const r = await chamar(agente, 'GET', `/v1/actions/pontos/${ex.slug}`, undefined, VISITA)
      if (r.status === 200) ponto = r.corpo
    }
    // O evento vai junto com o texto: a procedência da resposta sai da nota que o agente gravou, não do que
    // o texto diz de si (montarPedido/origemDaResposta).
    const eventoResposta = ex.destino ? ex.eventos?.at(-1) : null
    const resposta = eventoResposta?.resposta || ''
    const vivas = sessoes()
    const dono = donoDaExecucao(ex, { projeto, pastaActions: mesa.raiz })
    const mesma = ex.destino && vivas.find((s) => s.nome === ex.destino.nome)
    const destino = mesma
      ? { ...mesma, motivo: 'a mesma sessão que já está no trabalho' }
      : escolherDestino(vivas, dono)
    if (!destino) {
      // a espera já relatada é silêncio: nem POST (que viraria comentário na issue), nem recibo novo — e
      // nada disso impede esta mesma rodada, ou a próxima, de entregá-la quando aparecer sessão.
      if (jaRelatada) { esperar(chave); return null }
      const falta = dono
        ? `nenhuma sessão do VS Code aberta para receber; abra uma em ${dono}`
        : ex.projeto
          ? `o projeto ${ex.projeto} não tem pasta cadastrada; sem dono, não vai para sessão nenhuma`
          : 'a demanda não diz de qual projeto é; sem dono, não vai para sessão nenhuma'
      const r = await estado(agente, id, { estado: 'sem sessão', nota: falta })
      if (estadoGravado(r) === NA_FILA) {
        // o agente a devolveu à fila: o recibo diz que ela está na caixa esperando, não que falhou, e é
        // gravado uma vez só (cada marca soma uma tentativa no omni.db).
        esperar(chave)
        return { estado: 'recebido', detalhe: SEGUE_NA_FILA }
      }
      return { estado: 'falhou', detalhe: 'sem sessão' }
    }

    const assumida = await chamar(agente, 'POST', `/v1/actions/execucoes/${id}/assumir`, { sessao: destino.nome }, VISITA)
    if (assumida.status === 409) return { estado: 'recusado', detalhe: erroDe(assumida) }
    if (assumida.status !== 200) return { estado: 'falhou', detalhe: `assumir: ${erroDe(assumida)}` }

    const texto = montarPedido(ex, { projeto, ponto, maos, resposta, eventoResposta })
    const arquivo = await gravarPedido(id, texto, ex.eventos?.length ?? 0)
    log(`${agente}/${id}: entregando a ${destino.nome} (${destino.motivo})`)
    const r = await entregar(destino.nome, arquivo)
    if (r.ok) {
      await estado(agente, id, { estado: 'enviada', nota: `entregue a ${destino.nome} (${destino.motivo})`, destino: { nome: destino.nome, cwd: destino.cwd, motivo: destino.motivo } })
      return { estado: 'assumido', detalhe: `entregue a ${destino.nome}` }
    }
    await estado(agente, id, { estado: 'falhou', nota: `a entrega para ${destino.nome} falhou: ${r.motivo}` })
    return { estado: 'falhou', detalhe: r.motivo }
  }

  async function rodada(agente) {
    const fila = await chamar(agente, 'GET', '/v1/actions/execucoes?estado=pendente', undefined, VISITA)
    if (fila.status !== 200 || !Array.isArray(fila.corpo?.execucoes)) { log(`${agente}: a fila não abriu (${erroDe(fila)})`); return }
    if (fila.corpo.execucoes.length === 0) return
    const m = await chamar(agente, 'GET', '/v1/actions/mesa', undefined, VISITA)
    const mesa = {
      raiz: (m.status === 200 && typeof m.corpo?.raiz === 'string' && m.corpo.raiz) || pastaActions,
      projetos: m.status === 200 && Array.isArray(m.corpo?.projetos) ? m.corpo.projetos : []
    }
    for (const { id } of fila.corpo.execucoes) {
      if (parado) break
      let recibo
      try {
        recibo = await despachar(agente, id, mesa)
      } catch (e) {
        log(`${agente}/${id}: carteiro: ${e.message}`)
        try { await estado(agente, id, { estado: 'falhou', nota: `carteiro: ${e.message}` }) } catch { /* o agente caiu junto */ }
        recibo = { estado: 'falhou', detalhe: `carteiro: ${e.message}` }
      }
      if (!recibo) continue
      log(`${agente}/${id}: ${recibo.estado} (${recibo.detalhe})`)
      try { await marcar({ agente, execucao: id, ...recibo }) } catch (e) { log(`${agente}/${id}: recibo não gravado (${e.message})`) }
    }
  }

  function tocar(agente) {
    if (parado) return Promise.resolve()
    if (!agentes().includes(agente)) { log(`toque de ${agente} ignorado: não é agente com fila`); return Promise.resolve() }
    const atual = corridas.get(agente)
    if (atual) { atual.repetir = true; return atual.promessa }
    const corrida = { repetir: false, promessa: null }
    corrida.promessa = (async () => {
      try {
        do {
          corrida.repetir = false
          try { await rodada(agente) } catch (e) { log(`${agente}: rodada caiu (${e.message})`) }
        } while (corrida.repetir && !parado)
      } finally {
        corridas.delete(agente)
      }
    })()
    corridas.set(agente, corrida)
    return corrida.promessa
  }

  const varrer = () => Promise.all(agentes().map((a) => tocar(a)))

  return {
    tocar,
    agentes,
    iniciar() {
      if (parado || timer) return
      varrer()
      timer = setInterval(varrer, intervaloMs)
      timer.unref?.()
    },
    async parar() {
      parado = true
      if (timer) { clearInterval(timer); timer = null }
      apagarOlho()
      await Promise.all([...corridas.values()].map((c) => c.promessa))
    }
  }
}
