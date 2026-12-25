// As mãos do Actions, nativas do Omni (22/12/2026). A visita das 07h e a sessão executora mexem no depósito
// por aqui, e não editando à mão, porque aqui ficam os limites que não dependem da boa vontade delas:
//   - campos do ponto só da lista permitida; histórico só de acréscimo
//   - no máximo 2 propostas de veredito por dia (a cota mora no actions.db)
//   - a devolução da execução é do escopo `visita`, e o escopo é dito aqui, não por quem chama
// Porte do scripts/actions/omni-actions.mjs do Oracle: em vez de HTTP com token, as mesmas rotas
// (runtime/actions/rotas.mjs) rodam no próprio processo, no actions.db da casa. Não precisa do servir no
// ar, de token nem do Oracle instalado.
//
// Os comandos do WhatsApp (avisar, risco, aprovacao, usar, explicar, pendentes) continuam no
// scripts/omni-actions.mjs do Omni.
//
//   mesa                                         o que a tela mostra + a cota de propostas de hoje
//   ponto <slug>                                 o ponto inteiro
//   campo <slug> <Campo> <valor|--apagar>        Estágio, Próximo passo, Potencial, Projeto ligado, Pra você, Status
//   propor-veredito <slug> <texto>               ex.: "arquivar — backtest perdeu do acaso" (2 por dia)
//   historico <slug> <texto>                     linha datada no ## Histórico
//   propor-item <projeto> <texto> [dd/mm/aaaa]   item novo no projetos.md, esperando o ✓ dele
//   execucao <id> [--geracao <n>] --estado andando|concluida|bloqueada|falhou --nota <texto>   (a sessão executora devolve)
import { readFileSync } from 'node:fs'

import { mesmoCaminho } from './caminho.mjs'
import { raizDoActions } from './banco.mjs'
import { criarActions } from './rotas.mjs'

export const WHATSAPP = new Set(['avisar', 'risco', 'aprovacao', 'usar', 'explicar', 'pendentes'])
export const COMANDOS = new Set(['mesa', 'ponto', 'campo', 'propor-veredito', 'historico', 'propor-item', 'execucao'])
const ESTADOS_DA_SESSAO = ['andando', 'concluida', 'bloqueada', 'falhou']

export class ErroDasMaos extends Error {}

const slugDe = (s) => encodeURIComponent(String(s ?? ''))

// A raiz que o servir no ar usa (ele a publica no servir.json). Com outra raiz, a escrita da visita iria ao
// banco de verdade e projetaria arquivo na pasta errada: as mãos recusam antes de ler ou gravar qualquer
// coisa (a mesma cerca do Oracle, visita a seco de 10/11). Sem servir no ar, vale a raiz do ambiente.
export function raizConferida({ env = process.env, arquivoServir, vivo = () => false } = {}) {
  const minha = raizDoActions(env)
  if (!arquivoServir) return minha
  let publicado
  try { publicado = JSON.parse(readFileSync(arquivoServir, 'utf8')) } catch { return minha }
  if (!Number.isInteger(publicado?.pid) || !vivo(publicado.pid) || typeof publicado?.actions !== 'string' || !publicado.actions) return minha
  if (!mesmoCaminho(publicado.actions, minha)) {
    throw new ErroDasMaos(`a raiz do Actions não é a sua: o servir usa ${publicado.actions} e o seu OMNI_ACTIONS dá ${minha}. Nada foi lido nem gravado; corrija o OMNI_ACTIONS`)
  }
  return minha
}

// executa um comando e devolve { codigo, saida } (a saída é o objeto que vira JSON)
export function executarMaos(argv, { casa, env = process.env, raiz, relogio = Date.now, actions } = {}) {
  const [cmd, ...args] = argv
  const opcao = (nome) => { const i = args.indexOf(`--${nome}`); return i >= 0 ? args[i + 1] : undefined }
  const falha = (erro) => ({ codigo: 1, saida: { ok: false, erro: String(erro?.message || erro) } })
  if (WHATSAPP.has(cmd)) return falha(`${cmd}: o WhatsApp da visita mora em scripts/omni-actions.mjs do Omni`)
  if (!COMANDOS.has(cmd)) return falha('comando desconhecido; veja o cabeçalho de runtime/actions/maos.mjs')
  // visita a seco: o banco é o de verdade, então as mãos não leem nem gravam nada (o lançador já avisa)
  if (env.OMNI_VISITA_SECO === '1') return falha('visita a seco: as mãos do Actions ficam desligadas; leia pelo disco da cópia')
  const a = actions ?? criarActions({ casa, env, raiz, relogio })

  // leitura: 200 → o objeto; 404 → null; o resto é erro com a mensagem da rota
  const ler = (rota) => {
    const r = a.atender('GET', rota, undefined, 'visita')
    if (r.status === 200) return r.corpo
    if (r.status === 404) return null
    throw new ErroDasMaos(r.corpo?.erro || `a rota respondeu ${r.status}`)
  }
  const escrever = (metodo, rota, corpo) => {
    const r = a.atender(metodo, rota, corpo, 'visita')
    if (r.status >= 200 && r.status < 300 && r.corpo?.ok) return r.corpo
    throw new ErroDasMaos(r.corpo?.erro || `a rota respondeu ${r.status}`)
  }

  try {
    switch (cmd) {
      case 'mesa': {
        const m = ler('/v1/actions/mesa')
        const cota = ler('/v1/actions/cota')
        return { codigo: 0, saida: { ok: true, cota, ...m, ultimaVisita: m?.ultimaVisita && { ...m.ultimaVisita, texto: undefined } } }
      }
      case 'ponto': {
        const p = ler(`/v1/actions/pontos/${slugDe(args[0])}`)
        if (!p) throw new ErroDasMaos('ponto não encontrado')
        return { codigo: 0, saida: { ok: true, ponto: p } }
      }
      case 'campo': {
        const [slug, nome, valor] = args
        const r = escrever('PATCH', `/v1/actions/pontos/${slugDe(slug)}`, { acao: 'campo', nome, valor: valor === '--apagar' ? null : valor })
        if (nome === 'Prazo do veredito') return { codigo: 0, saida: { ok: true } }
        return { codigo: 0, saida: { ok: true, ponto: { slug, estagio: r.dados?.estagio, potencial: r.dados?.potencial } } }
      }
      case 'propor-veredito': {
        const [slug, texto] = args
        const r = escrever('PATCH', `/v1/actions/pontos/${slugDe(slug)}`, { acao: 'proposta', texto })
        return { codigo: 0, saida: { ok: true, cota: r.dados?.cota } }
      }
      case 'historico': {
        const [slug, texto] = args
        if (!String(texto || '').trim()) throw new ErroDasMaos('texto vazio')
        escrever('PATCH', `/v1/actions/pontos/${slugDe(slug)}`, { acao: 'historico', texto })
        return { codigo: 0, saida: { ok: true } }
      }
      case 'propor-item': {
        const [projeto, texto, data] = args
        escrever('POST', '/v1/actions/itens/propostos', { projeto, texto, data: data ?? null })
        return { codigo: 0, saida: { ok: true } }
      }
      case 'execucao': {
        const estado = opcao('estado')
        if (!ESTADOS_DA_SESSAO.includes(estado)) throw new ErroDasMaos(`--estado ${ESTADOS_DA_SESSAO.join('|')}`)
        // A geração do pedido (montarPedido a escreve em cada comando): o recibo de geração antiga só
        // anota no servidor. Ausente é recibo legado, que o servidor só aceita na geração 1.
        const bruta = opcao('geracao')
        const geracao = bruta === undefined ? undefined : Number(bruta)
        if (bruta !== undefined && (!/^\d+$/u.test(String(bruta)) || !Number.isSafeInteger(geracao) || geracao < 1)) {
          throw new ErroDasMaos('--geracao: a geração escrita no pedido (inteiro a partir de 1)')
        }
        const r = escrever('POST', `/v1/actions/execucoes/${encodeURIComponent(String(args[0] ?? ''))}/estado`,
          { estado, nota: opcao('nota') || '', ...(geracao === undefined ? {} : { geracao }) })
        return { codigo: 0, saida: { ok: true, id: r.dados?.id, estado: r.dados?.estado } }
      }
    }
  } catch (e) {
    return falha(e)
  }
  return falha('comando desconhecido')
}
