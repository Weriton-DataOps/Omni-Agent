// O carteiro (F2, plano 4a, §3.5): a fila de execuções mora no agente (o Oráculo, no E3); o Omni tira
// dela, escolhe a sessão do VS Code, assume (o agente devolve 409 se outra mão levou), grava o pedido e
// entrega por um `claude -p` de vida curta. Tudo pelo `chamar`, com o token de visita. Cada execução
// termina num recibo (assumido, recusado ou falhou) que vira a linha do despacho no omni.db.
import { aceitaPapel, rotaDeclarada } from './chamar-agente.mjs'
import { decidirDestino, donoDaExecucao, montarPedido, origemDaExecucao, origemDaResposta, perguntaDeDestino, referenciaDeSessao } from './pedido-execucao.mjs'
import { atualizacoesPendentes, geracaoDaExecucao, identidadeDoDestino } from '../actions/vinculo-atualizacao.mjs'
import {
  bloqueiaNoEfeito, exigeConsultaNoEfeito, maquinaAtual, origemDaExecucaoActions, POLITICA_NO_EFEITO_PADRAO, resumoDaConsulta, validarPoliticaNoEfeito
} from '../autoridade-efeito.mjs'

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

// O nome de uma sessão é rótulo e muda (16/12: "omni-54" virou outro nome 5 s depois de abrir, e a entrega
// feita por ele falhou de vez). Quem identifica é o sessionId; o nome só serve lido na hora de usar. O pid
// desempata a mesma conversa aberta em duas janelas. Retrato sem sessionId ainda casa pelo nome.
function acharSessao(vivas, alvo) {
  if (!alvo?.sessionId) return vivas.find((s) => s.nome === alvo?.nome) ?? null
  const mesmas = vivas.filter((s) => s.sessionId === alvo.sessionId)
  return mesmas.find((s) => s.pid === alvo.pid) ?? mesmas[0] ?? null
}

// A resposta que ainda não chegou a sessão nenhuma. Normalmente é o último evento; quando a sessão some
// entre o assumir e a entrega, sobram depois dela o "assumida por" e a volta à fila, e ela continua valendo.
// Se houve esse sumiço, só vale como resposta se o pedido original já tinha sido entregue a alguém.
function respostaPendente(eventos) {
  let sumiu = false
  for (const ev of [...(eventos ?? [])].reverse()) {
    if (ev?.resposta) return !sumiu || eventos.some((e) => /^entregue a /.test(e?.nota ?? '')) ? ev : null
    if (ev?.estado === 'enviada' && /^assumida por /.test(ev.nota ?? '')) sumiu = true
    else if (ev?.estado !== NA_FILA && ev?.estado !== 'sem sessão') return null
  }
  return null
}

// A sessão do destino já recebeu este trabalho (EN5.7, RT3): o carteiro grava o destino com a pasta e o
// sessionId, e a nota `entregue a`, só depois de uma entrega que deu certo. O destino que só veio do
// `assumir` ({ nome }) e nunca chegou não é continuidade: a demanda volta a ser decidida pela tabela.
const ENTREGUE = /^entregue a /
function jaRecebeu(ex) {
  if (!ex?.destino || (!ex.destino.nome && !ex.destino.sessionId)) return false
  return Boolean(ex.destino.cwd || ex.destino.sessionId) || (ex.eventos ?? []).some((e) => ENTREGUE.test(e?.nota ?? ''))
}

// A entrega foi nesta geração: a demanda está presa àquela sessão (RT3). Reaberta pela tela, a geração nova
// é outro despacho (CF.4, K10): a sessão anterior, se viva, continua a preferida; fechada, decide a tabela.
function recebeuNaGeracaoCorrente(ex) {
  const entregas = (ex?.eventos ?? []).filter((e) => ENTREGUE.test(e?.nota ?? ''))
  const g = geracaoDaExecucao(ex)
  if (entregas.length) return (Number.isSafeInteger(entregas.at(-1).geracao) ? entregas.at(-1).geracao : 1) === g
  return g === 1
}

// A atualização em voo mais antiga que ainda pode chegar à sessão (EN1.3): da geração corrente, numa
// execução fora do terminal, com o destino prometido e sem reserva. A regra é a mesma do servidor
// (vinculo-atualizacao.mjs); quem decide é ele, na reserva. Uma por volta, na ordem em que chegaram.
function atualizacaoPendente(ex) {
  const [primeira] = atualizacoesPendentes(ex)
  return primeira ?? null
}

export function criarCarteiro({
  chamar, agentes, sessoes, entregar, gravarPedido, marcar, maos,
  pastaActions = '', log = () => {}, intervaloMs = 60_000, intervaloSessoesMs = 5_000,
  agora = Date.now, assentarMs = 15_000, consultarAutoridade = null, maquina = maquinaAtual(),
  politicaNoEfeito = POLITICA_NO_EFEITO_PADRAO
}) {
  validarPoliticaNoEfeito(politicaNoEfeito)
  const EFEITO_DO_ACTIONS = Object.freeze({ classe: 'B1', operacao: 'actions.executar', fronteiras: [] })
  // EN2.1: consulta ao avaliador no despacho do Actions, gravada no pedido e no recibo, sem bloquear
  // (a falha fecha no efeito). A origem sai da procedência provada; comentário de agente nunca é dono.
  // AU-03: com a política do efeito ligada (padrão `registro`: desligada), consulta de novo imediatamente
  // antes da entrega e não entrega a negada; quem decide ligar é o dono.
  // `origem` só muda na atualização em voo: lá a procedência é a do comentário (origemDaResposta).
  async function consultar(ex, marca, origem = origemDaExecucaoActions(origemDaExecucao(ex).de)) {
    if (typeof consultarAutoridade !== 'function') return null
    try {
      return await consultarAutoridade({
        ...marca,
        efeito: { ...EFEITO_DO_ACTIONS, fronteiras: [] },
        alvo: { recurso: `actions:${String(ex.id).replace(/\s+/g, '-')}`, ambiente: 'casa', maquina: maquinaAtual() },
        origem,
        // AU-03 (c), por geração: a consulta leva a MISSÃO da execução com a geração real (revisão do #43).
        // O comando do dono vale só para a geração em que foi dado; revogado, nega `concessao-revogada`; a
        // reaberta (geração nova) é outro despacho e pede gesto novo. Em `registro` isso muda só o gravado.
        geracao: { tipo: 'missao', id: `actions-${String(ex.id).replace(/\s+/g, '-')}`, geracao: geracaoDaExecucao(ex) }
      })
    } catch {
      return null
    }
  }
  const consultaNoDespacho = async (ex) => resumoDaConsulta(await consultar(ex, { momento: 'despacho' }))
  const corridas = new Map() // agente -> { promessa, repetir }
  const espera = new Map() // agente/execução que espera por sessão -> a espera já foi relatada?
  const seguradas = new Set() // agente/execução#evento@geração: atualização em voo segurada, recibo já dado
  let parado = false
  let timer = null
  let olho = null
  let retrato = null

  // Sessão recém-aberta ainda está carregando e trocando de nome: espera assentar. Relógio que andou para
  // trás (idade negativa) não segura ninguém.
  function assentada(s) {
    const idade = agora() - (s?.startedAt || 0)
    return idade < 0 || idade >= assentarMs
  }

  const retratoDasSessoes = () => (sessoes() || []).map((s) => `${s?.nome}|${s?.status}|${s?.cwd}|${assentada(s)}`).sort().join('|')

  // Enquanto alguém espera por sessão, dormir os 60 s inteiros é desperdício: a sessão que abre (ou que
  // desocupa) é o gatilho natural. O olho só existe durante a espera — fila sem espera não paga leitura de
  // sessão nenhuma — e nunca é o que faz a entrega acontecer: quem entrega é a varredura, com ou sem ele.
  function esperar(chave, relatada = true) {
    espera.set(chave, relatada)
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

  // Falta de sessão, antes ou depois de assumir: o agente decide se a execução volta à fila. A geração é a
  // que o carteiro leu (revisão do #43): se o dono reabriu no meio, o relato dela só anota.
  async function relatarEspera(agente, id, chave, falta, geracao) {
    const r = await estado(agente, id, { estado: 'sem sessão', nota: falta, ...(geracao === undefined ? {} : { geracao }) })
    if (estadoGravado(r) === NA_FILA) {
      // o agente a devolveu à fila: o recibo diz que ela está na caixa esperando, não que falhou, e é
      // gravado uma vez só (cada marca soma uma tentativa no omni.db).
      esperar(chave)
      return { estado: 'recebido', detalhe: SEGUE_NA_FILA }
    }
    return { estado: 'falhou', detalhe: 'sem sessão' }
  }

  // Entrega à sessão escolhida pelo nome que ela tem AGORA. Recusada e com outro nome: mais uma tentativa,
  // e só uma. Só repete o que o mensageiro disse que não enviou (FALHOU): prazo estourado pode ter saído.
  async function entregarPelaIdentidade(alvo, arquivo) {
    const primeira = acharSessao(sessoes() || [], alvo)
    if (!primeira) return { sumiu: true }
    const r = await entregar(primeira.nome, arquivo)
    if (r.ok || !/FALHOU/.test(r.motivo ?? '')) return { ...r, nome: primeira.nome }
    const segunda = acharSessao(sessoes() || [], alvo)
    if (!segunda) return { sumiu: true }
    if (segunda.nome === primeira.nome) return { ...r, nome: primeira.nome }
    log(`${primeira.nome} agora se chama ${segunda.nome}: entregando de novo`)
    return { ...await entregar(segunda.nome, arquivo), nome: segunda.nome }
  }

  // Devolve o recibo da execução, ou null quando não há nada novo a dizer (espera já relatada).
  async function despachar(agente, id, mesa) {
    const chave = `${agente}/${id}`
    // a marca da espera vale uma volta: cada rodada decide de novo. Entregue, recusada, falhada ou saída da
    // fila, ela cai aqui — só a espera que continua a recria, no `esperar` lá embaixo.
    const jaRelatada = espera.get(chave) === true
    espera.delete(chave)
    const lida = await chamar(agente, 'GET', `/v1/actions/execucoes/${id}`, undefined, VISITA)
    if (lida.status !== 200) return { estado: 'falhou', detalhe: `leitura: ${erroDe(lida)}` }
    const ex = lida.corpo
    if (ex.estado !== 'na fila') {
      const pendente = atualizacaoPendente(ex)
      if (pendente) return entregarAtualizacao(agente, ex, pendente, mesa, chave)
      return { estado: 'recusado', detalhe: `fora da fila (${ex.estado})` }
    }

    const projeto = ex.projeto ? mesa.projetos.find((p) => String(p?.nome).toLowerCase() === ex.projeto.toLowerCase()) ?? null : null
    let ponto = null
    if (ex.slug) {
      const r = await chamar(agente, 'GET', `/v1/actions/pontos/${ex.slug}`, undefined, VISITA)
      if (r.status === 200) ponto = r.corpo
    }
    // O evento vai junto com o texto: a procedência da resposta sai da nota que o agente gravou, não do que
    // o texto diz de si (montarPedido/origemDaResposta).
    const eventoResposta = ex.destino ? respostaPendente(ex.eventos) : null
    const resposta = eventoResposta?.resposta || ''
    const vivas = sessoes() || []
    const dono = donoDaExecucao(ex, { projeto, pastaActions: mesa.raiz })
    // EN5.7 (RT.2): quem decide a sessão é a tabela, nesta ordem. A resposta dele com `sessão:` vale mais
    // que tudo; depois, a sessão que já recebeu o trabalho (continuidade: se fechou na mesma geração, a
    // demanda espera por ela, sem substituta, RT3); depois, a `sessão:` da instrução; por fim, a tabela do
    // projeto (RT1, RT2, RT6). O que só foi assumido e nunca chegou não prende a demanda a ninguém.
    const ref = referenciaDeSessao(ex)
    const recebeu = ref.de !== 'resposta' && jaRecebeu(ex)
    const mesma = recebeu ? acharSessao(vivas, ex.destino) : null
    const continua = Boolean(mesma) || (recebeu && recebeuNaGeracaoCorrente(ex))
    const decisao = continua ? null : decidirDestino(vivas, dono, { referencia: ref.referencia })
    const destino = mesma
      ? { ...mesma, motivo: 'a mesma sessão que já está no trabalho' }
      : decisao?.tipo === 'um' ? decisao.sessao : null
    // a sessão certa (ou uma candidata) acabou de abrir e ainda troca de nome: é questão de segundos, não
    // falta de sessão. Nada é relatado e nada é decidido antes de ela assentar.
    const assentando = mesma ? !assentada(mesma) : (decisao?.candidatas ?? []).some((s) => !assentada(s))
    if (assentando) {
      esperar(chave, jaRelatada)
      return null
    }
    if (!destino) {
      // a espera já relatada é silêncio: nem POST (que viraria comentário na issue), nem recibo novo — e
      // nada disso impede esta mesma rodada, ou a próxima, de entregá-la quando aparecer sessão.
      if (jaRelatada) { esperar(chave); return null }
      const falta = !dono
        ? ex.projeto
          ? `o projeto ${ex.projeto} não tem pasta cadastrada; sem dono, não vai para sessão nenhuma`
          : 'a demanda não diz de qual projeto é; sem dono, não vai para sessão nenhuma'
        : perguntaDeDestino(continua ? decidirDestino(vivas, dono) : decisao, {
          dono, projeto: ex.projeto, fechada: continua ? ex.destino.nome || ex.destino.sessionId : ''
        })
      return relatarEspera(agente, id, chave, falta, geracaoDaExecucao(ex))
    }

    const assumida = await chamar(agente, 'POST', `/v1/actions/execucoes/${id}/assumir`, { sessao: destino.nome }, VISITA)
    if (assumida.status === 409) return { estado: 'recusado', detalhe: erroDe(assumida) }
    if (assumida.status !== 200) return { estado: 'falhou', detalhe: `assumir: ${erroDe(assumida)}` }

    const autoridade = await consultaNoDespacho(ex)
    if (exigeConsultaNoEfeito(politicaNoEfeito)) {
      const antes = await consultar(ex, { momento: 'antes-do-efeito' })
      if (bloqueiaNoEfeito(politicaNoEfeito, { efeito: EFEITO_DO_ACTIONS, resultado: antes })) {
        const resumo = resumoDaConsulta(antes)
        const citada = resumo ? `consulta ${resumo.consultaId} (${resumo.motivo})` : 'sem consulta legível'
        await estado(agente, id, {
          estado: 'bloqueada',
          geracao: geracaoDaExecucao(ex),
          nota: `autoridade negou imediatamente antes da entrega: ${citada}; nada foi entregue. Reabra pela tela quando houver autoridade registrada.`
        })
        return {
          estado: 'recusado',
          detalhe: resumo ? `antes do efeito: consulta ${resumo.consultaId} ${resumo.resultado}/${resumo.motivo}` : 'antes do efeito: sem consulta legível'
        }
      }
    }
    const texto = montarPedido(ex, { projeto, ponto, maos, resposta, eventoResposta, autoridade })
    const arquivo = await gravarPedido(id, texto, ex.eventos?.length ?? 0)
    log(`${agente}/${id}: entregando a ${destino.nome} (${destino.motivo})`)
    const r = await entregarPelaIdentidade(destino, arquivo)
    if (r.sumiu) return relatarEspera(agente, id, chave, `a sessão ${destino.nome} fechou antes de receber`, geracaoDaExecucao(ex))
    if (r.ok) {
      // EN5.7 (D1): o destino leva o ID da sessão e o da máquina; a ociosa que recebeu sem ser pedida leva
      // o aviso no destino e no evento, que a tela e a issue mostram (RT1, D2)
      await estado(agente, id, {
        estado: 'enviada',
        geracao: geracaoDaExecucao(ex),
        nota: `entregue a ${r.nome} (${destino.motivo})${destino.aviso ? ` · aviso: ${destino.aviso}` : ''}`,
        destino: {
          nome: r.nome, cwd: destino.cwd, motivo: destino.motivo,
          ...(destino.sessionId ? { sessionId: destino.sessionId } : {}),
          maquina,
          ...(destino.aviso ? { aviso: destino.aviso } : {})
        }
      })
      return {
        estado: 'assumido',
        detalhe: autoridade
          ? `entregue a ${r.nome} · autoridade ${autoridade.consultaId} ${autoridade.resultado}/${autoridade.motivo}`
          : `entregue a ${r.nome}`
      }
    }
    await estado(agente, id, { estado: 'falhou', geracao: geracaoDaExecucao(ex), nota: `a entrega para ${r.nome} falhou: ${r.motivo}` })
    return { estado: 'falhou', detalhe: r.motivo }
  }

  // A atualização em voo (EN1.3, caso #15): comentário numa execução que já está com uma sessão não a
  // devolve à fila; ele vai para a MESMA sessão, como resposta de fora, e o estado não se mexe — nem aqui,
  // nem se a entrega falhar. Sem a sessão viva (ou ainda assentando), ela espera em silêncio: o evento
  // continua pendente no banco, e o relato que a sessão gravar depois não o apaga.
  //
  // O vínculo (revisão do PR #39): a geração e o destino que o carteiro LEU vão na reserva e no carimbo, e
  // o servidor os confere contra o documento atual. A reserva é gravada ANTES do envio; troca de geração ou
  // de destino entre a leitura e a reserva é 409 e nada sai. Entrega feita com carimbo perdido deixa a
  // reserva no banco, e a volta seguinte não a vê como pendente: a mesma atualização chega no máximo uma
  // vez. A reserva só é desfeita quando é certo que nada saiu (sessão sumiu, mensageiro disse FALHOU).
  async function entregarAtualizacao(agente, ex, { ev, indice }, mesa, chave) {
    const rota = (fase) => `/v1/actions/execucoes/${ex.id}/atualizacao-${fase}`
    const vinculo = { evento: indice, geracao: geracaoDaExecucao(ex), destino: identidadeDoDestino(ex.destino) }
    let reservada = null
    const desfazer = async () => {
      const r = await chamar(agente, 'POST', rota('tentada'), { ...vinculo, sessao: reservada, desfazer: true }, VISITA)
      if (r.status !== 200) log(`${agente}/${ex.id}: a reserva da atualização não foi desfeita (${erroDe(r)}); ela não sai de novo sozinha`)
    }
    try {
      const vivas = sessoes() || []
      const mesma = ex.destino ? acharSessao(vivas, ex.destino) : null
      if (!mesma || !assentada(mesma)) { esperar(chave); return null }
      // AU-03: entrega informativa não é autorização. Antes da reserva, a consulta da MESMA geração da
      // execução, com a procedência do comentário (origemDaResposta, nunca o texto dele): quem decide é o
      // comando do dono para aquela geração, e o comentário não promove nada a `permitir`. Em `registro`
      // a entrega segue como antes e a consulta só fica gravada (no pedido e no recibo).
      const origem = origemDaExecucaoActions(origemDaResposta(ev).de)
      const autoridade = resumoDaConsulta(await consultar(ex, { momento: 'despacho' }, origem))
      if (exigeConsultaNoEfeito(politicaNoEfeito)) {
        const antes = await consultar(ex, { momento: 'antes-do-efeito' }, origem)
        if (bloqueiaNoEfeito(politicaNoEfeito, { efeito: EFEITO_DO_ACTIONS, resultado: antes })) {
          // Conservador (o destino do comentário barrado é decisão do dono, não técnica): segura, sem
          // reserva e sem mexer no estado da execução; o evento segue pendente no servidor. O recibo sai uma
          // vez por atualização e geração, não a cada volta de 60 s; a consulta se repete a cada volta, e a
          // que passar a permitir entrega.
          const marca = `${chave}#${indice}@${vinculo.geracao}`
          if (seguradas.has(marca)) return null
          seguradas.add(marca)
          const resumo = resumoDaConsulta(antes)
          return {
            estado: 'recusado',
            detalhe: resumo
              ? `atualização segurada antes do efeito: consulta ${resumo.consultaId} ${resumo.resultado}/${resumo.motivo}`
              : 'atualização segurada antes do efeito: sem consulta legível'
          }
        }
      }
      const reserva = await chamar(agente, 'POST', rota('tentada'), { ...vinculo, sessao: mesma.nome }, VISITA)
      if (reserva.status === 409) return { estado: 'recusado', detalhe: `atualização: ${erroDe(reserva)}` }
      if (reserva.status !== 200) return { estado: 'falhou', detalhe: `atualização, reserva: ${erroDe(reserva)}` }
      reservada = mesma.nome
      const projeto = ex.projeto ? mesa.projetos.find((p) => String(p?.nome).toLowerCase() === ex.projeto.toLowerCase()) ?? null : null
      const texto = montarPedido(ex, { projeto, maos, resposta: ev.atualizacao, eventoResposta: ev, autoridade })
      const arquivo = await gravarPedido(ex.id, texto, indice + 1)
      log(`${agente}/${ex.id}: atualização em voo para ${mesma.nome}`)
      const r = await entregarPelaIdentidade(mesma, arquivo)
      if (r.sumiu) { await desfazer(); esperar(chave); return null }
      if (!r.ok) {
        // FALHOU é certeza de que nada saiu; prazo estourado pode ter saído, e então a reserva fica
        if (/FALHOU/.test(r.motivo ?? '')) await desfazer()
        return { estado: 'falhou', detalhe: `atualização para ${r.nome}: ${r.motivo}` }
      }
      const marcada = await chamar(agente, 'POST', rota('entregue'), { ...vinculo, sessao: r.nome }, VISITA)
      if (marcada.status !== 200) log(`${agente}/${ex.id}: a entrega da atualização não foi carimbada (${erroDe(marcada)}); a reserva segura a reentrega`)
      return {
        estado: 'assumido',
        detalhe: autoridade
          ? `atualização entregue a ${r.nome} · autoridade ${autoridade.consultaId} ${autoridade.resultado}/${autoridade.motivo}`
          : `atualização entregue a ${r.nome}`
      }
    } catch (e) {
      // exceção aqui não vira `falhou` na execução. Antes da reserva, a atualização segue pendente; depois,
      // a reserva fica (não se sabe se saiu) e ela não é reentregue
      return { estado: 'falhou', detalhe: `atualização: ${e.message}` }
    }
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
