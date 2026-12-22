// Importador do Actions: Documents\Actions (pontos, projetos.md, visitas, execuções) e os logs de
// %APPDATA%\omni\actions para o oraculo.db. Desenho §3; plano B2.
//
// Duas fases: lê tudo do disco fora da transação, depois grava numa transação curta e síncrona.
// O texto integral de cada arquivo vai para `documentos` (é dele que sai a projeção byte a byte);
// as colunas de pontos, vereditos, histórico, projetos e entregas são derivadas pela mesma leitura
// da ilha (formato.mjs), e só para documento novo ou mudado.
//
// Idempotente: a fonte inteira tem um hash (caminho + sha de cada arquivo); fonte já importada não
// toca o banco. O importador só acrescenta e atualiza, nunca apaga linha por arquivo sumido: depois
// do corte, arquivo sumido é `sem-arquivo` e o banco vence (projeção, B3).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import { agoraIso, maquinaAtual, sha256, transacao, uuidv7 } from './banco.mjs'
import { apagarAusentes, sincronizarLinha } from './linhas.mjs'
import { SLUG, campo, lerHistorico, lerProjetosTexto, resumir } from './formato.mjs'
import { ingerirDocumento, lerDocumento } from './documento.mjs'

export { lerDocumento }

const barra = (p) => p.split(sep).join('/')

function arquivosMd(pasta, extensao) {
  if (!existsSync(pasta)) return []
  return readdirSync(pasta, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(extensao))
    .map((e) => e.name)
    .sort()
}

function todosOsArquivos(pasta) {
  if (!existsSync(pasta)) return []
  return readdirSync(pasta, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? e.path, e.name))
    .sort()
}

// Documento do Actions: id lógico 'actions/<caminho relativo com barra>'. Os tipos que viram texto:
const TIPOS = [
  { pasta: 'pontos', extensao: '.md', formato: 'md', tipo: 'ponto' },
  { pasta: 'visitas', extensao: '.md', formato: 'md', tipo: 'visita' },
  { pasta: 'execucoes', extensao: '.json', formato: 'json', tipo: 'execucao' }
]

export function caminhoDoDocumento(raiz, id) {
  if (!id.startsWith('actions/')) throw new Error(`documento fora do Actions: ${id}`)
  return join(raiz, ...id.slice('actions/'.length).split('/'))
}

// O que existe hoje no disco, sem ler o conteúdo: [{ id, caminho, formato, tipo, nome }].
export function documentosNoDisco(raiz) {
  const lista = []
  if (existsSync(join(raiz, 'projetos.md'))) {
    lista.push({ id: 'actions/projetos.md', caminho: join(raiz, 'projetos.md'), formato: 'md', tipo: 'projetos', nome: 'projetos.md' })
  }
  for (const t of TIPOS) {
    for (const n of arquivosMd(join(raiz, t.pasta), t.extensao)) {
      lista.push({ id: `actions/${t.pasta}/${n}`, caminho: join(raiz, t.pasta, n), formato: t.formato, tipo: t.tipo, nome: n })
    }
  }
  return lista
}

// Material dos pontos (pontos/<slug>/**) e logs: o bruto fica no disco; aqui só o índice com hash.
// [{ id, sha, bytes, slug }] em ordem. Também é o que o verificar compara com o banco.
export function anexosNoDisco({ raiz, logs = null, slugs = null }) {
  const anexos = []
  const pastaPontos = join(raiz, 'pontos')
  // `slugs` é o recorte de quem só quer os anexos de certos pontos (a escrita da visita): sem ele, varre
  // todas as pastas, que é o que o importador e o `verificar` pedem.
  const quer = slugs ? new Set(slugs) : null
  if (existsSync(pastaPontos)) {
    for (const e of readdirSync(pastaPontos, { withFileTypes: true }).filter((x) => x.isDirectory() && (!quer || quer.has(x.name))).sort((a, b) => a.name.localeCompare(b.name))) {
      for (const c of todosOsArquivos(join(pastaPontos, e.name))) {
        const bruto = readFileSync(c)
        anexos.push({ id: `pontos/${barra(relative(pastaPontos, c))}`, sha: sha256(bruto), bytes: bruto.length, slug: e.name })
      }
    }
  }
  if (logs) {
    for (const c of todosOsArquivos(logs)) {
      const bruto = readFileSync(c)
      anexos.push({ id: `logs/${barra(relative(logs, c))}`, sha: sha256(bruto), bytes: bruto.length, slug: null })
    }
  }
  return anexos
}

// Grava o índice de `anexos` a partir do que se leu do disco. Pede transação aberta (quem chama abre):
// é o trecho que o importador rodava inline, agora num lugar só, porque a reconciliação usa o mesmo.
// `ponto_id` só aponta ponto vivo — a coluna é chave estrangeira de `pontos`, então os documentos têm de
// ser processados antes. Devolve o que mudou, para o log de quem chamou.
function gravarAnexos(db, anexos, { maquina }) {
  const temPonto = db.prepare('SELECT 1 AS sim FROM pontos WHERE id = ? AND apagado_em IS NULL')
  const conta = { novos: 0, mudados: 0, iguais: 0 }
  const coluna = { inserida: 'novos', atualizada: 'mudados', igual: 'iguais' }
  for (const a of anexos) {
    const ponto = a.slug && temPonto.get(a.slug) ? a.slug : null
    const r = sincronizarLinha(db, 'anexos', a.id, { caminho: a.id, sha256: a.sha, bytes: a.bytes, ponto_id: ponto }, { maquina })
    conta[coluna[r]] += 1
  }
  return conta
}

// Põe o índice de anexos em dia sem importação inteira (lote 7, item 1). Dois chamadores: a subida do
// `servir`, com a raiz do Actions inteira, e a escrita da visita, com os slugs dos pontos que ela tocou
// — aí só a pasta desses pontos é lida e resumida. Arquivo sumido do disco NÃO é apagado: depois do
// corte, o banco vence (projeção, B3), como no importador.
export function indexarAnexos(db, { raiz, logs = null, slugs = null, maquina = maquinaAtual() }) {
  const anexos = anexosNoDisco({ raiz, logs, slugs })
  return transacao(db, () => gravarAnexos(db, anexos, { maquina }))
}

// Fase 1: o que há na fonte, sem tocar o banco.
function lerFonte({ raiz, logs }) {
  const documentos = documentosNoDisco(raiz).map(lerDocumento)

  const anexos = anexosNoDisco({ raiz, logs })
  const assinatura = sha256([...documentos, ...anexos].map((a) => `${a.id}\t${a.sha}`).join('\n'))
  return { documentos, anexos, assinatura }
}

function derivarPonto(db, d, slug, ctx, contagens, agora) {
  const r = resumir(slug, d.texto, 0, agora)
  const historico = lerHistorico(d.texto)
  const v = r.veredito
  if (v?.tipo === 'outro') contagens.vereditos_fora_do_formato += 1
  else if (v) contagens.vereditos += 1
  contagens.pontos += 1
  contagens.historico += historico.length
  if (!ctx.mudou) return
  // a leitura da ilha devolve '' para campo ausente; no banco, ausente é null
  const ou = (v) => (v === '' ? null : v)
  sincronizarLinha(db, 'pontos', slug, {
    titulo: r.titulo,
    status: ou(r.status),
    aberto_em: r.abertoEm,
    origem: ou(r.origem),
    material: ou(campo(d.texto, 'Material')),
    estagio: ou(r.estagio),
    prazo_veredito: ou(r.prazo),
    proximo_passo: ou(r.proximoPasso),
    potencial_nivel: r.potencial.nivel,
    potencial_motivo: ou(r.potencial.motivo),
    projeto_ligado: ou(r.projetoLigado),
    proposta_veredito: ou(r.proposta),
    pra_voce: ou(r.praVoce),
    documento_id: d.id
  }, ctx)
  const vivosVeredito = []
  if (v && v.tipo !== 'outro') {
    // veredito escrito no arquivo é do Weriton (só a tela dele grava esse campo). O canal é por onde
    // ele chegou: com o mesmo texto, mantém o canal que já tinha (rederivar por uma linha de
    // histórico não transforma veredito da tela em importação).
    const texto = campo(d.texto, 'Veredito')
    const anterior = db.prepare('SELECT texto, canal FROM vereditos WHERE id = ? AND apagado_em IS NULL').get(slug)
    sincronizarLinha(db, 'vereditos', slug, {
      ponto_id: slug, tipo: v.tipo, projeto: v.projeto, ate: v.ate, motivo: v.motivo,
      texto, decidido_por: 'weriton', canal: anterior?.texto === texto ? anterior.canal : ctx.canal
    }, ctx)
    vivosVeredito.push(slug)
  }
  apagarAusentes(db, 'vereditos', 'ponto_id', slug, vivosVeredito, ctx)
  const ids = historico.map((h) => {
    const id = `${slug}#${h.ordem}`
    sincronizarLinha(db, 'historico', id, { ponto_id: slug, ordem: h.ordem, data: h.data, texto: h.texto }, ctx)
    return id
  })
  apagarAusentes(db, 'historico', 'ponto_id', slug, ids, ctx)
}

function derivarProjetos(db, d, raiz, ctx, contagens, agora) {
  const { projetos } = lerProjetosTexto(d.texto, { arquivo: join(raiz, 'projetos.md'), raiz, agora })
  contagens.projetos_actions += projetos.length
  contagens.entregas += projetos.reduce((s, p) => s + p.itens.length, 0)
  if (!ctx.mudou) return
  const vivos = projetos.map((p, ordem) => {
    sincronizarLinha(db, 'projetos_actions', p.nome, {
      nome: p.nome, ordem: ordem + 1, pasta: p.pasta, fase: p.fase, dor: p.dor,
      plano_origem: p.origem, ideias: JSON.stringify(p.ideias)
    }, ctx)
    const entregas = p.itens.map((item, k) => {
      const id = `${p.nome}#${k + 1}`
      sincronizarLinha(db, 'entregas', id, {
        projeto_actions_id: p.nome, ordem: k + 1, titulo: item.titulo, data: item.data,
        feito: item.feito, proposto: item.proposto, linha: item.bruto
      }, ctx)
      return id
    })
    apagarAusentes(db, 'entregas', 'projeto_actions_id', p.nome, entregas, ctx)
    return p.nome
  })
  apagarAusentes(db, 'projetos_actions', null, null, vivos, ctx)
}

function derivarVisita(db, d, ctx, contagens) {
  contagens.visitas += 1
  if (!ctx.mudou) return
  sincronizarLinha(db, 'visitas', d.nome.slice(0, -3), {
    motivo: campo(d.texto, 'Motivo'), situacao: campo(d.texto, 'Situação'), resumo: campo(d.texto, 'Resumo'),
    documento_id: d.id
  }, ctx)
}

function derivarExecucao(db, d, ctx, contagens) {
  let o
  try { o = JSON.parse(d.texto) } catch { contagens.execucoes_ilegiveis += 1; return }
  contagens.execucoes += 1
  if (!ctx.mudou) return
  sincronizarLinha(db, 'execucoes', String(o.id || d.nome.slice(0, -5)), {
    slug: o.slug, projeto: o.projeto, titulo: o.titulo, instrucao: o.instrucao, estado: o.estado,
    destino: o.destino == null || typeof o.destino !== 'object' ? o.destino : JSON.stringify(o.destino),
    eventos: JSON.stringify(o.eventos ?? []), documento_id: d.id
  }, ctx)
}

export function contagensVazias() {
  return {
    documentos: 0, pontos: 0, pontos_ilegiveis: 0, vereditos: 0, vereditos_fora_do_formato: 0,
    historico: 0, projetos_actions: 0, entregas: 0, visitas: 0, execucoes: 0, execucoes_ilegiveis: 0, anexos: 0
  }
}

// Um documento do Actions para o banco: texto integral + colunas derivadas. Usado pelo importador e
// pela reconciliação (arquivo `externa`) e pela escrita (canal 'tela', papel 'escrita'). Chamar
// dentro de transação.
export function processarDocumento(db, d, { raiz, agora = Date.now(), maquina, canal = 'importacao', papel = 'ingerida' }, contagens = contagensVazias()) {
  const ctx = { maquina, canal, mudou: ingerirDocumento(db, d, { maquina, papel }) }
  if (d.tipo === 'ponto') {
    const slug = d.nome.slice(0, -3)
    // ilegível (slug fora do padrão, sem título ou sem "Aberto em"): o texto fica, a linha não
    if (!SLUG.test(slug) || resumir(slug, d.texto, 0, agora).ilegivel) { contagens.pontos_ilegiveis += 1; return contagens }
    derivarPonto(db, d, slug, ctx, contagens, agora)
  } else if (d.tipo === 'projetos') derivarProjetos(db, d, raiz, ctx, contagens, agora)
  else if (d.tipo === 'visita') derivarVisita(db, d, ctx, contagens)
  else if (d.tipo === 'execucao') derivarExecucao(db, d, ctx, contagens)
  return contagens
}

export function importarActions(db, { raiz, logs = null, agora = Date.now(), maquina = maquinaAtual(), refazer = false }) {
  const fonte = lerFonte({ raiz, logs })
  const ja = refazer ? null : db.prepare("SELECT contagens FROM _importacoes WHERE tipo = 'actions' AND fonte_sha256 = ?").get(fonte.assinatura)
  if (ja) return { jaImportado: true, contagens: JSON.parse(ja.contagens) }

  const contagens = { ...contagensVazias(), documentos: fonte.documentos.length, anexos: fonte.anexos.length }
  transacao(db, () => {
    for (const d of fonte.documentos) processarDocumento(db, d, { raiz, agora, maquina }, contagens)
    gravarAnexos(db, fonte.anexos, { maquina })
    db.prepare(`INSERT INTO _importacoes (id, tipo, fonte, fonte_sha256, contagens, origem_maquina, feita_em)
      VALUES (?, 'actions', ?, ?, ?, ?, ?)`).run(uuidv7(), raiz, fonte.assinatura, JSON.stringify(contagens), maquina, agoraIso())
  })
  return { jaImportado: false, contagens }
}
