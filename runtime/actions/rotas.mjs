// As rotas do Actions, nativas do Omni (22/12/2026). Antes moravam na API do Oracle (src/api/servidor.mjs
// dele); agora são uma tabela pura, sem HTTP, que três bocas usam com o escopo de quem fala:
//   - a API do Omni (runtime/casa/api-omni.mjs): o token da ilha fala como `tela`, o da ponte como `ponte`;
//   - as mãos da visita e da sessão executora (runtime/maos-actions.mjs): `visita`, no próprio processo;
//   - o carteiro do servir (runtime/casa/carteiro.mjs): `visita`, no próprio processo.
// Ninguém precisa do Oracle para isto: o banco é o actions.db da casa e o depósito é o OMNI_ACTIONS.
//
// Ordem das guardas: rota e método (404 / 405), escopo da rota (403), corpo objeto (400). Leitura devolve o
// objeto; escrita devolve { ok, dados } ou { ok: false, erro } — a mesma forma de sempre, que a tela, a
// ponte e o carteiro já entendem. Nenhum corpo ou trecho de ponto vai para log ou mensagem de erro.
import { BancoIndisponivelError, comBancoDoActions, maquinaAtual } from './banco.mjs'
import { gravarConversas, listarConversas } from './conversas.mjs'
import { acrescentarHistorico, campoPelaVisita, dispensarPraVoce, lerCota, mexerNoItem, proporItem, proporVeredito, registrarVeredito } from './escrita.mjs'
import {
  ESTADOS, ESTADOS_IMPORTADOS, assumirExecucao, atualizacaoEntregue, atualizacaoTentada, atualizacoesPendentes, atualizarExecucao, concluirExecucao,
  criarExecucao, enfileirarExecucao, execucaoVista, responderExecucao
} from './execucoes.mjs'
import { indexarAnexos } from './importar.mjs'
import { filaDeExecucoes, lerExecucao, lerPonto, listarPontos, montarMesa, nomesDeProjeto, resumoActions } from './leitura.mjs'
import { reconciliarActions } from './projecao.mjs'
import { ESTADOS_DO_RESUMO, decidirResumo, listarResumos, pedirOkDeResumo, resumoPublicado } from './resumos.mjs'

export const ESCOPOS = Object.freeze(['tela', 'visita', 'ponte'])
export const PREFIXO = '/v1/actions'

export class ErroHttp extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status }
}

const SLUG = '([a-z0-9][a-z0-9-]*)'
const EXEC = '(\\d{8}-\\d{6}-[0-9a-f]{4})'
const texto = (v) => String(v ?? '')

// A tabela. `fazer(db, m, corpo, consulta, quem, ctx)` roda com o banco aberto e é síncrono (a conexão
// fecha ao fim da chamada); despachar só ANOTA o id, e quem toca a campainha é o atender, depois do banco.
function tabela() {
  const leitura = (padrao, fazer, escopos = ['qualquer']) => ({ metodo: 'GET', padrao, escopos, leitura: true, fazer })
  const escrita = (metodo, padrao, escopos, fazer) => ({ metodo, padrao, escopos: [].concat(escopos), leitura: false, fazer })
  const op = (ctx, ator) => ({ raiz: ctx.raiz, ator, agora: ctx.relogio(), maquina: ctx.maquina })
  return [
    leitura('/v1/actions/resumo', (db, _m, _c, _q, _quem, ctx) => resumoActions(db, { raiz: ctx.raiz, agora: ctx.relogio() })),
    leitura('/v1/actions/pontos', (db, _m, _c, _q, _quem, ctx) => listarPontos(db, { raiz: ctx.raiz, agora: ctx.relogio() })),
    leitura(`/v1/actions/pontos/${SLUG}`, (db, m, _c, _q, _quem, ctx) => lerPonto(db, m[1], { agora: ctx.relogio() })),
    leitura('/v1/actions/mesa', (db, _m, _c, _q, _quem, ctx) => montarMesa(db, { raiz: ctx.raiz, agora: ctx.relogio() })),
    leitura('/v1/actions/cota', (db, _m, _c, _q, _quem, ctx) => lerCota(db, { agora: ctx.relogio() })),
    // só a ponte: os NOMES do projetos.md, a lista onde o carteiro procura a pasta (lote 5, item 1)
    leitura('/v1/actions/projetos', (db, _m, _c, _q, _quem, ctx) => nomesDeProjeto(db, { raiz: ctx.raiz, agora: ctx.relogio() }), ['ponte']),
    // a caixa de correio do carteiro; a query fica fora do padrão, que casa só o caminho
    leitura('/v1/actions/execucoes', (db, _m, _c, q) => {
      const pedido = q.get('estado') ?? ''
      const estado = pedido === 'pendente' ? 'na fila' : pedido
      if (estado && !ESTADOS.includes(estado)) throw new ErroHttp(400, `estado: pendente ou ${ESTADOS.join(', ')}`)
      // `pendente` é a caixa do carteiro: a fila e, depois dela, a execução fora da fila com atualização
      // em voo ainda não entregue à sessão (EN1.3, caso #15): só a da geração corrente, fora do terminal e
      // com o destino prometido (vinculo-atualizacao.mjs)
      if (pedido !== 'pendente') return { execucoes: filaDeExecucoes(db, estado) }
      const comAtualizacao = filaDeExecucoes(db).filter((e) => e.estado !== 'na fila' && atualizacoesPendentes(e).length)
      return { execucoes: [...filaDeExecucoes(db, 'na fila'), ...comAtualizacao] }
    }),
    leitura(`/v1/actions/execucoes/${EXEC}`, (db, m) => lerExecucao(db, m[1])),
    leitura('/v1/actions/resumos', (db, _m, _c, q) => {
      const estado = q.get('estado') ?? ''
      if (estado && !ESTADOS_DO_RESUMO.includes(estado)) throw new ErroHttp(400, `estado: ${ESTADOS_DO_RESUMO.join(', ')}`)
      return { resumos: listarResumos(db, { estado }) }
    }),
    // a aba "Conversas" lê daqui e NUNCA do GitHub
    leitura('/v1/actions/conversas', (db, _m, _c, _q, _quem, ctx) => listarConversas(db, { agora: ctx.relogio() })),

    // a tela (o Weriton): veredito, visto, item, execuções
    escrita('POST', `/v1/actions/pontos/${SLUG}/veredito`, 'tela', (db, m, c, _q, _quem, ctx) => {
      registrarVeredito(db, op(ctx, 'tela'), m[1], { tipo: texto(c.tipo), motivo: texto(c.motivo), projeto: texto(c.projeto), ate: texto(c.ate) })
      return null
    }),
    escrita('POST', `/v1/actions/pontos/${SLUG}/visto`, 'tela', (db, m, _c, _q, _quem, ctx) => { dispensarPraVoce(db, op(ctx, 'tela'), m[1]); return null }),
    escrita('POST', '/v1/actions/itens', 'tela', (db, _m, c, _q, _quem, ctx) => mexerNoItem(db, op(ctx, 'tela'),
      { arquivo: texto(c.ref?.arquivo), linha: Number(c.ref?.linha), bruto: texto(c.ref?.bruto) }, texto(c.acao))),
    // as duas escritas que a ponte divide com a tela (lote 2, item 1)
    escrita('POST', '/v1/actions/execucoes', ['tela', 'ponte'], (db, _m, c, _q, quem, ctx) => {
      // com `estado`, a execução nasce como RETRATO da caixa do Rick e a campainha NÃO toca (lote 4, item 1)
      const estado = texto(c.estado)
      if (estado && quem !== 'ponte') throw new ErroHttp(400, 'estado: só a ponte importa execução')
      if (estado && !ESTADOS_IMPORTADOS.includes(estado)) throw new ErroHttp(400, `estado: ${ESTADOS_IMPORTADOS.join(', ')}`)
      const ex = criarExecucao(db, op(ctx, quem), { slug: texto(c.slug), projeto: texto(c.projeto), instrucao: texto(c.instrucao), titulo: texto(c.titulo), estado })
      if (!estado) ctx.despachar(ex.id)
      return ex.id
    }),
    escrita('POST', `/v1/actions/execucoes/${EXEC}/responder`, ['tela', 'ponte'], (db, m, c, _q, quem, ctx) => {
      // a geração que a ponte viu ao decidir (EN1.3): comentário de geração antiga só anota
      const geracao = quem === 'ponte' && c.geracao !== undefined ? c.geracao : undefined
      const ex = responderExecucao(db, op(ctx, quem), m[1], texto(c.texto), { geracao })
      if (ex.estado === 'na fila' || atualizacoesPendentes(ex).length) ctx.despachar(m[1])
      return null
    }),
    // a cerca da importada: só a ponte as fala, e só valem em execução que ela importou
    escrita('POST', `/v1/actions/execucoes/${EXEC}/enfileirar`, 'ponte', (db, m, _c, _q, _quem, ctx) => {
      enfileirarExecucao(db, op(ctx, 'ponte'), m[1])
      ctx.despachar(m[1])
      return null
    }),
    escrita('POST', `/v1/actions/execucoes/${EXEC}/concluir`, 'ponte', (db, m, _c, _q, _quem, ctx) => { concluirExecucao(db, op(ctx, 'ponte'), m[1]); return null }),
    escrita('POST', `/v1/actions/execucoes/${EXEC}/reenviar`, 'tela', (db, m, _c, _q, _quem, ctx) => {
      atualizarExecucao(db, op(ctx, 'tela'), m[1], { estado: 'na fila', nota: 'reenviada pela tela' })
      ctx.despachar(m[1])
      return null
    }),
    escrita('POST', `/v1/actions/execucoes/${EXEC}/vista`, 'tela', (db, m, _c, _q, _quem, ctx) => { execucaoVista(db, op(ctx, 'tela'), m[1]); return null }),

    // o ok do resumo é dele e só dele: a ponte não tem escopo para decidir
    escrita('POST', `/v1/actions/resumos/${EXEC}/ok`, 'tela', (db, m, c, _q, _quem, ctx) => {
      decidirResumo(db, op(ctx, 'tela'), m[1], { ok: true, motivo: texto(c.motivo) })
      return null
    }),
    escrita('POST', `/v1/actions/resumos/${EXEC}/recusar`, 'tela', (db, m, c, _q, _quem, ctx) => {
      decidirResumo(db, op(ctx, 'tela'), m[1], { ok: false, motivo: texto(c.motivo) })
      return null
    }),

    // a visita e a sessão executora
    escrita('PATCH', `/v1/actions/pontos/${SLUG}`, 'visita', (db, m, c, _q, _quem, ctx) => {
      // valor null = limpar o campo (o --apagar da visita)
      if (c.acao === 'campo') return campoPelaVisita(db, op(ctx, 'visita'), m[1], texto(c.nome), c.valor === null ? null : texto(c.valor))
      if (c.acao === 'historico') return acrescentarHistorico(db, op(ctx, 'visita'), m[1], texto(c.texto))
      if (c.acao === 'proposta') return proporVeredito(db, op(ctx, 'visita'), m[1], texto(c.texto))
      throw new ErroHttp(400, 'acao: campo, historico ou proposta')
    }),
    escrita('POST', `/v1/actions/execucoes/${EXEC}/estado`, 'visita', (db, m, c, _q, _quem, ctx) => {
      const destino = c.destino === undefined ? undefined : c.destino
      // `geracao` é opcional (EN1.3): quem a diz e está atrás da corrente só anota
      const ex = atualizarExecucao(db, op(ctx, 'visita'), m[1], { estado: texto(c.estado), nota: texto(c.nota), destino, geracao: c.geracao })
      return { id: ex.id, estado: ex.estado }
    }),
    escrita('POST', `/v1/actions/execucoes/${EXEC}/assumir`, 'visita', (db, m, c, _q, _quem, ctx) => {
      const ex = assumirExecucao(db, op(ctx, 'visita'), m[1], c.sessao)
      return { id: ex.id, estado: ex.estado, destino: ex.destino }
    }),
    // a atualização em voo em duas fases (EN1.3): o carteiro reserva antes de enviar e carimba depois; o
    // servidor confere a geração e o destino que o carteiro leu contra o documento atual (409 se mudaram)
    escrita('POST', `/v1/actions/execucoes/${EXEC}/atualizacao-tentada`, 'visita', (db, m, c, _q, _quem, ctx) => {
      const ex = atualizacaoTentada(db, op(ctx, 'visita'), m[1], { evento: c.evento, geracao: c.geracao, destino: c.destino, sessao: c.sessao, desfazer: c.desfazer === true })
      return { id: ex.id, estado: ex.estado }
    }),
    escrita('POST', `/v1/actions/execucoes/${EXEC}/atualizacao-entregue`, 'visita', (db, m, c, _q, _quem, ctx) => {
      const ex = atualizacaoEntregue(db, op(ctx, 'visita'), m[1], { evento: c.evento, geracao: c.geracao, destino: c.destino, sessao: c.sessao })
      return { id: ex.id, estado: ex.estado }
    }),
    escrita('POST', '/v1/actions/itens/propostos', 'visita', (db, _m, c, _q, _quem, ctx) =>
      proporItem(db, op(ctx, 'visita'), texto(c.projeto), texto(c.texto), c.data === undefined || c.data === null || c.data === '' ? undefined : texto(c.data))),

    // só a ponte: pedir o ok, dizer que publicou e o retrato das conversas
    escrita('POST', '/v1/actions/resumos', 'ponte', (db, _m, c, _q, _quem, ctx) =>
      pedirOkDeResumo(db, op(ctx, 'ponte'), { chave: texto(c.chave), issue: c.issue, url: texto(c.url), pergunta: texto(c.pergunta) }).id),
    escrita('POST', `/v1/actions/resumos/${EXEC}/publicado`, 'ponte', (db, m, _c, _q, _quem, ctx) => { resumoPublicado(db, op(ctx, 'ponte'), m[1]); return null }),
    escrita('POST', '/v1/actions/conversas', 'ponte', (db, _m, c, _q, _quem, ctx) => gravarConversas(db, op(ctx, 'ponte'), { canais: c.canais }))
  ].map((r) => ({ ...r, regex: new RegExp(`^${r.padrao}$`) }))
}

// A tabela sem os executores: o que se pode mostrar (o teste amarra a tabela às rotas da ponte).
export function tabelaDeRotas() {
  return tabela().map(({ metodo, padrao, escopos }) => ({ metodo, padrao: `^${padrao}$`, escopos }))
}

// erro de validação das regras (mensagem curta, nossa) → 422; erro de máquina → 500 sem detalhe
function comoErro(e) {
  if (e instanceof ErroHttp) return [e.status, e.message]
  if (e instanceof BancoIndisponivelError) return [503, 'banco ocupado; tente de novo']
  if (e?.gravado) return [202, null]
  if (e?.http === 404 || e?.http === 409) return [e.http, String(e.message).slice(0, 300)]
  if ((e?.errcode & 0xff) === 5) return [503, 'banco ocupado; tente de novo']
  if (typeof e?.code === 'string' || e instanceof TypeError || e instanceof RangeError || e instanceof SyntaxError || e instanceof ReferenceError) return [500, 'erro interno']
  return [422, String(e?.message || e).slice(0, 300)]
}

// O Actions de uma casa. `raiz` é o depósito; `aoDespachar(id)` é a campainha (no servir, o carteiro).
export function criarActions({ casa, env = process.env, raiz, relogio = Date.now, maquina = maquinaAtual(), aoDespachar = () => {}, comBanco } = {}) {
  if (!casa && !comBanco) throw new Error('o Actions precisa da casa (o actions.db mora nela)')
  if (!raiz) throw new Error('o Actions precisa da raiz do depósito')
  const usarBanco = comBanco ?? ((uso) => comBancoDoActions(casa, uso, env))
  const rotas = tabela()

  // atender(metodo, rota com query, corpo, escopo) → { status, corpo }. Nunca lança: erro vira status.
  function atender(metodo, rota, corpo, quem) {
    const despachos = []
    const ctx = { raiz, relogio, maquina, despachar: (id) => despachos.push(id) }
    const resposta = (() => {
      try {
        if (!ESCOPOS.includes(quem)) throw new ErroHttp(403, 'escopo desconhecido')
        let url
        try { url = new URL(String(rota ?? ''), 'http://127.0.0.1') } catch { throw new ErroHttp(400, 'caminho inválido') }
        let caminho
        try { caminho = decodeURIComponent(url.pathname) } catch { throw new ErroHttp(400, 'caminho inválido') }
        const doCaminho = rotas.map((r) => ({ r, m: r.regex.exec(caminho) })).filter((x) => x.m)
        if (!doCaminho.length) throw new ErroHttp(404, 'rota desconhecida')
        const achado = doCaminho.find((x) => x.r.metodo === metodo)
        if (!achado) {
          const erro = new ErroHttp(405, 'método não aceito nesta rota')
          erro.permitidos = [...new Set(doCaminho.map((x) => x.r.metodo))]
          throw erro
        }
        const { r, m } = achado
        if (!r.escopos.includes('qualquer') && !r.escopos.includes(quem)) throw new ErroHttp(403, `rota só para o escopo ${r.escopos.join(' ou ')}`)
        if (r.leitura) {
          const dados = usarBanco((db) => r.fazer(db, m, {}, url.searchParams, quem, ctx))
          if (dados === null || dados === undefined) throw new ErroHttp(404, 'não encontrado')
          return { status: 200, corpo: dados }
        }
        const objeto = corpo === undefined || corpo === null ? {} : corpo
        if (typeof objeto !== 'object' || Array.isArray(objeto)) throw new ErroHttp(400, 'o corpo tem de ser um objeto JSON')
        try {
          return { status: 200, corpo: { ok: true, dados: usarBanco((db) => r.fazer(db, m, objeto, url.searchParams, quem, ctx)) ?? null } }
        } catch (e) {
          const [status, erro] = comoErro(e)
          if (status === 202) return { status: 202, corpo: { ok: true, dados: null, aviso: 'gravado no banco; a projeção no disco fica para a próxima reconciliação' } }
          return { status, corpo: { ok: false, erro } }
        }
      } catch (e) {
        const [status, erro] = comoErro(e)
        const r = { status, corpo: { ok: false, erro } }
        if (e?.permitidos) r.permitidos = e.permitidos
        return r
      }
    })()
    // a campainha só toca depois de o banco fechar, e falha dela nunca desfaz a escrita
    for (const id of despachos) {
      try { aoDespachar(id) } catch { /* a execução fica na fila e o carteiro a acha na varredura */ }
    }
    return resposta
  }

  // a subida: o disco entra no banco (edição à mão) e o banco volta ao disco; os anexos depois, porque
  // `anexos.ponto_id` aponta para `pontos`, que é a passada dos documentos que cria.
  function reconciliar() {
    return usarBanco((db) => {
      const r = reconciliarActions(db, { raiz, agora: relogio(), maquina })
      const anexos = indexarAnexos(db, { raiz, maquina })
      return {
        ingeridos: r.ingerida.length, projetados: r.escrita.length, ilegiveis: r.ilegivel.length, defasados: r.defasada.length,
        anexos: { novos: anexos.novos, mudados: anexos.mudados, iguais: anexos.iguais }
      }
    })
  }

  return { atender, reconciliar, raiz }
}
