// Reconciliação banco ↔ pasta, por arquivo. Desenho §2.2. Uma "fonte" diz onde mora cada documento
// e como um arquivo vira linhas; o motor é o mesmo para Actions, registry e state:
//   atual        nada a fazer;
//   sem-arquivo  o banco reescreve o arquivo;
//   defasada     cópia velha no disco (sha já visto em _projecoes): o banco só reescreve se a mudança
//                veio da casa — a passada nomeia o documento (`somente`, o que a escrita pela tela faz)
//                ou a versão corrente nasceu de uma escrita. Senão fica em `defasada`, intocada;
//   externa      mão humana, visita ou arquivo novo: o arquivo é ingerido pela fonte;
//   vazio        não acontece aqui: só se olha o que existe de um lado ou do outro.
// Um arquivo ilegível fica de fora e é relatado; os outros seguem. Cada ingestão é uma transação
// curta; a escrita em disco nunca acontece com transação aberta. `somente` (lista de ids) restringe
// a passada a esses documentos: é o que a escrita pelo banco usa antes e depois de mudar.
//
// O FREIO (lote 4, item 5): a varredura da subida do `servir` não nomeia documento nenhum, então uma
// `defasada` ali não é pedido de ninguém — é o banco querendo passar por cima de arquivo vivo do
// Weriton (state, registry). Só reescreve quem a casa mandou: a passada nomeada, ou a versão corrente
// que nasceu de `escrita`. O resto vira relato, e a cura é `importar --da-maquina --refazer`.
//
// fonte: {
//   prefixo,                   'actions/', 'registry/', 'state/'
//   noDisco(),                 [{ id, caminho, ... }] do que existe hoje
//   caminho(id),               onde o documento mora
//   entrada(id),               a entrada de um id (quando o arquivo existe mas noDisco não o listou)
//   processar(db, d, opc)      ingere o documento lido e deriva as linhas (dentro de transação)
// }
import { maquinaAtual, sha256, transacao } from './banco.mjs'
import { escreverAtomico, lerSeExistir, nascidaDeEscrita, registrarProjecao, situacaoDaProjecao } from './projecao-disco.mjs'
import { lerDocumento } from './documento.mjs'

export function reconciliar(db, fonte, { agora = Date.now(), maquina = maquinaAtual(), somente = null } = {}) {
  const relatorio = { atual: [], escrita: [], ingerida: [], defasada: [], ilegivel: [] }
  const alvo = somente ? new Set(somente) : null
  const noDisco = new Map(fonte.noDisco().filter((e) => !alvo || alvo.has(e.id)).map((e) => [e.id, e]))
  const noBanco = db.prepare('SELECT id, conteudo, sha256 FROM documentos WHERE substr(id, 1, ?) = ? AND apagado_em IS NULL ORDER BY id')
    .all(fonte.prefixo.length, fonte.prefixo)
    .filter((d) => !alvo || alvo.has(d.id))

  // o banco vence a cópia velha do disco quando a casa pediu: ou esta passada nomeia o documento
  // (a escrita pela tela), ou a versão corrente do banco nasceu de uma escrita que não chegou ao disco
  const podeVencer = (doc) => Boolean(alvo) || nascidaDeEscrita(db, doc.id, doc.sha256)

  const ingerir = (entrada) => {
    try {
      const d = lerDocumento(entrada)
      transacao(db, () => fonte.processar(db, d, { agora, maquina }))
      relatorio.ingerida.push(entrada.id)
    } catch (erro) {
      relatorio.ilegivel.push({ id: entrada.id, erro: String(erro?.message ?? erro).slice(0, 200) })
    }
  }

  for (const doc of noBanco) {
    const caminho = fonte.caminho(doc.id)
    const bruto = lerSeExistir(caminho, null)
    const situacao = situacaoDaProjecao(db, doc.id, bruto === null ? null : sha256(bruto), doc.sha256)
    if (situacao === 'atual') relatorio.atual.push(doc.id)
    else if (situacao === 'sem-arquivo' || (situacao === 'defasada' && podeVencer(doc))) {
      escreverAtomico(caminho, doc.conteudo)
      transacao(db, () => registrarProjecao(db, doc.id, doc.sha256, 'escrita'))
      relatorio.escrita.push(doc.id)
    } else if (situacao === 'defasada') relatorio.defasada.push(doc.id)
    else if (situacao === 'externa') ingerir(noDisco.get(doc.id) ?? fonte.entrada(doc.id))
    noDisco.delete(doc.id)
  }
  // o que só existe no disco: arquivo novo, ingerido
  for (const entrada of noDisco.values()) ingerir(entrada)
  return relatorio
}
