// Escrita no Actions pelo banco. Desenho §2.2; plano B4. Porte das regras de apps/omni-ilha/escrita.js
// (botões da tela) e de scripts/omni-actions.mjs (as mãos da visita), com o banco no lugar do disco:
//
//   1. reconcilia os documentos tocados (edição à mão no disco entra antes, nada se perde);
//   2. numa transação: lê o texto do banco, aplica a mesma transformação de texto da ilha e
//      rederiva as colunas pelo mesmo caminho do importador (papel 'escrita');
//   3. depois do COMMIT, projeta no disco. Se a projeção falhar, o banco já vale e a próxima
//      reconciliação acerta o arquivo (o sha velho é conhecido: `defasada`).
//
// Quem chama diz quem é: ator 'tela' (o Weriton, pela tela) ou 'visita'. Os limites que não dependem
// da boa vontade de quem chama ficam aqui:
//   - veredito, "já olhei" e mexer em item: só a tela. O veredito grava decidido_por='weriton',
//     canal 'tela';
//   - a visita mexe só nos campos da lista, Estágio só semente/em teste, Prazo só se faltar;
//   - histórico só de acréscimo; quebra de linha vira espaço (ninguém injeta seção ou campo);
//   - 2 propostas de veredito por dia, gastas na mesma transação (proposta recusada não gasta);
//   - ponto com cabeçalho ilegível não é reescrito.
// Plano de origem fora do Actions não é escrito por aqui (não há nenhum hoje: todos são "—").
import { resolve } from 'node:path'

import { maquinaAtual, sha256, transacao } from './banco.mjs'
import { caminhoDoDocumento, indexarAnexos, processarDocumento } from './importar.mjs'
import { reconciliarActions } from './projecao.mjs'
import { CHECK, PROPOSTO, SLUG, formatarData, hojeMs, resumir } from './formato.mjs'

// 'ponte' é a ponte do Rick (escopo da API com o mesmo nome): ela só cria e responde execução, e os
// limites do que ela não pode continuam sendo os `soTela` daqui.
const ATORES = new Set(['tela', 'visita', 'ponte'])
const PROJETOS = 'actions/projetos.md'
const idDoPonto = (slug) => `actions/pontos/${slug}.md`
const CAMPOS_DA_VISITA = new Set(['Estágio', 'Próximo passo', 'Potencial', 'Projeto ligado', 'Pra você', 'Status'])
const ESTAGIOS_DA_VISITA = new Set(['semente', 'em teste'])
const LIMITE = { propostas: 2 }
const DATA = /^\d{2}\/\d{2}\/\d{4}$/

// ── contexto ──────────────────────────────────────────────────────────────────────────────────────────
export function contexto(op) {
  if (!ATORES.has(op?.ator)) throw new Error('ator inválido: tela, visita ou ponte')
  if (!op.raiz) throw new Error('falta a raiz do Actions')
  const agora = op.agora ?? Date.now()
  return { raiz: op.raiz, ator: op.ator, agora, maquina: op.maquina ?? maquinaAtual(), hoje: formatarData(hojeMs(agora)) }
}
const soTela = (c, o) => { if (c.ator !== 'tela') throw new Error(`${o} só pela tela, por ele`) }
const umaLinha = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim()
function conferirSlug(slug) {
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw new Error('ponto inválido')
  return slug
}

// ── núcleo: reconcilia, muda no banco, projeta ────────────────────────────────────────────────────────
const NAO_ACHADO = (id) => (id === PROJETOS ? 'projetos.md não está no banco' : id.startsWith('actions/execucoes/') ? 'execução não encontrada' : 'ponto não encontrado')
function tipoDoDocumento(id) {
  if (id === PROJETOS) return { tipo: 'projetos', formato: 'md' }
  if (id.startsWith('actions/pontos/')) return { tipo: 'ponto', formato: 'md' }
  if (id.startsWith('actions/execucoes/')) return { tipo: 'execucao', formato: 'json' }
  throw new Error('documento fora do que a escrita conhece')
}

// ler(id) devolve o texto (ou erro); ler(id, { opcional: true }) devolve null quando não existe.
export function escrever(db, c, ids, mudar) {
  const opc = { raiz: c.raiz, agora: c.agora, maquina: c.maquina, somente: ids }
  const antes = reconciliarActions(db, opc)
  if (antes.ilegivel.length) throw new Error(`arquivo ilegível no disco, conserte à mão antes: ${antes.ilegivel.map((x) => x.id).join(', ')}`)
  const resultado = transacao(db, () => {
    const ler = (id, { opcional = false } = {}) => {
      const l = db.prepare('SELECT conteudo FROM documentos WHERE id = ? AND apagado_em IS NULL').get(id)
      if (!l && !opcional) throw new Error(NAO_ACHADO(id))
      return l ? l.conteudo : null
    }
    const gravar = (id, texto) => {
      const bytes = Buffer.from(texto, 'utf8')
      const nome = id.split('/').pop()
      const d = { id, caminho: caminhoDoDocumento(c.raiz, id), ...tipoDoDocumento(id), nome, texto, sha: sha256(bytes), bytes: bytes.length, mtimeMs: c.agora }
      processarDocumento(db, d, { raiz: c.raiz, agora: c.agora, maquina: c.maquina, canal: c.ator === 'tela' ? 'tela' : 'importacao', papel: 'escrita' })
    }
    return mudar(ler, gravar)
  })
  try {
    reconciliarActions(db, opc)
    // Lote 7, item 1: o gatilho do meio do dia. A visita das 07h larga os anexos na pasta do ponto e
    // grava o histórico (ou a proposta) na mesma hora, com o `servir` já no ar — então o índice se põe
    // em dia aqui, resumindo só a pasta dos pontos desta escrita. Nada de relógio para parar na
    // descida, nada pago enquanto ninguém escreve. Falha aqui cai no mesmo 202 da projeção: o que foi
    // gravado está gravado e o índice fica para a próxima reconciliação.
    const slugs = ids.map((id) => /^actions\/pontos\/(.+)\.md$/.exec(id)?.[1]).filter(Boolean)
    if (slugs.length) indexarAnexos(db, { raiz: c.raiz, slugs, maquina: c.maquina })
  } catch (erro) {
    const e = new Error(`gravado no banco; a projeção no disco falhou e fica para a próxima reconciliação: ${erro?.message ?? erro}`)
    e.gravado = true
    throw e
  }
  return resultado
}

// ── transformações de texto (as da ilha, iguais) ─────────────────────────────────────────────────────
const EOL = (texto) => (texto.includes('\r\n') ? '\r\n' : '\n')

// define (ou remove, com valor null) a linha **Nome:** do cabeçalho; nova entra depois do último campo
export function definirCampo(texto, nome, valor) {
  const nl = EOL(texto)
  const linhas = texto.split(/\r?\n/)
  const re = new RegExp(`^\\*\\*${nome}:\\*\\*`, 'i')
  const limiteCab = (() => { const i = linhas.findIndex((l) => /^##\s/.test(l)); return i < 0 ? linhas.length : i })()
  const i = linhas.findIndex((l, k) => k < limiteCab && re.test(l))
  const nova = valor == null ? null : `**${nome}:** ${umaLinha(valor)}`
  if (i >= 0) { if (nova === null) linhas.splice(i, 1); else linhas[i] = nova; return linhas.join(nl) }
  if (nova === null) return texto
  let ultimo = -1
  for (let k = 0; k < limiteCab; k++) if (/^\*\*[^*]+:\*\*/.test(linhas[k])) ultimo = k
  if (ultimo < 0) ultimo = Math.max(0, linhas.findIndex((l) => /^#\s/.test(l)))
  linhas.splice(ultimo + 1, 0, nova)
  return linhas.join(nl)
}

// acrescenta "- dd/mm/aaaa — texto" no fim da seção ## Histórico (que nem sempre é a última)
export function acrescentarAoHistorico(texto, linha, hoje) {
  const nl = EOL(texto)
  const linhas = texto.split(/\r?\n/)
  const entrada = `- ${hoje} — ${umaLinha(linha)}`
  const h = linhas.findIndex((l) => /^##\s+Histórico/i.test(l))
  if (h < 0) {
    while (linhas.length && !linhas[linhas.length - 1].trim()) linhas.pop()
    linhas.push('', '## Histórico', entrada, '')
    return linhas.join(nl)
  }
  let fim = linhas.findIndex((l, k) => k > h && /^##\s/.test(l))
  if (fim < 0) fim = linhas.length
  let ins = fim
  while (ins > h + 1 && !linhas[ins - 1].trim()) ins--
  linhas.splice(ins, 0, entrada)
  return linhas.join(nl)
}

function blocoDoProjeto(linhas, nome) {
  const ini = linhas.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, '').trim().toLowerCase() === String(nome).trim().toLowerCase())
  if (ini < 0) return null
  let fim = linhas.findIndex((l, k) => k > ini && /^##\s+/.test(l))
  if (fim < 0) fim = linhas.length
  return { ini, fim }
}

function inserirItem(linhas, bloco, linhaItem) {
  const e = linhas.findIndex((l, k) => k > bloco.ini && k < bloco.fim && /^\*\*Entregas:\*\*/i.test(l))
  if (e < 0) {
    let ins = bloco.fim
    while (ins > bloco.ini + 1 && !linhas[ins - 1].trim()) ins--
    linhas.splice(ins, 0, '**Entregas:**', linhaItem)
    return
  }
  let k = e + 1
  while (k < bloco.fim && CHECK.test(linhas[k])) k++
  linhas.splice(k, 0, linhaItem)
}

function ligarIdeia(linhas, bloco, slug) {
  const i = linhas.findIndex((l, k) => k > bloco.ini && k < bloco.fim && /^\*\*Ideias ligadas:\*\*/i.test(l))
  if (i < 0) { linhas.splice(bloco.ini + 1, 0, `**Ideias ligadas:** ${slug}`); return }
  const atuais = linhas[i].replace(/^\*\*Ideias ligadas:\*\*\s*/i, '').split(',').map((s) => s.trim()).filter((s) => s && !/^[—-]+$/.test(s))
  if (!atuais.some((s) => s.replace(/\s*\(.*\)$/, '') === slug)) atuais.push(slug)
  linhas[i] = `**Ideias ligadas:** ${atuais.join(', ')}`
}

function nasLinhas(texto, fn) {
  const nl = EOL(texto)
  const linhas = texto.split(/\r?\n/)
  fn(linhas)
  return linhas.join(nl)
}

// ── pontos ────────────────────────────────────────────────────────────────────────────────────────────
function lerPonto(ler, slug, c) {
  const texto = ler(idDoPonto(slug))
  const r = resumir(slug, texto, 0, c.agora)
  if (r.ilegivel) throw new Error('cabeçalho ilegível: o ponto precisa de conserto à mão')
  return { texto, r }
}

function aplicarNoPonto(texto, { campos = {}, historico } = {}, hoje) {
  let novo = texto
  for (const [nome, valor] of Object.entries(campos)) novo = definirCampo(novo, nome, valor)
  if (historico) novo = acrescentarAoHistorico(novo, historico, hoje)
  return novo
}

// muda campos e acrescenta histórico num ponto, numa escrita só (interno: as regras ficam em quem chama)
function mexerNoPonto(db, c, slug, mudanca, antes = () => {}) {
  conferirSlug(slug)
  return escrever(db, c, [idDoPonto(slug)], (ler, gravar) => {
    const { texto, r } = lerPonto(ler, slug, c)
    antes(r)
    const novo = aplicarNoPonto(texto, mudanca, c.hoje)
    if (novo !== texto) gravar(idDoPonto(slug), novo)
    return resumir(slug, novo, 0, c.agora)
  })
}

export function acrescentarHistorico(db, op, slug, texto) {
  const c = contexto(op)
  if (!umaLinha(texto)) throw new Error('texto vazio')
  return mexerNoPonto(db, c, slug, { historico: texto })
}

// as mãos da visita num campo do ponto (omni-actions.mjs `campo`)
export function campoPelaVisita(db, op, slug, nome, valor) {
  const c = contexto(op)
  if (nome === 'Prazo do veredito') {
    if (!DATA.test(String(valor))) throw new Error('Prazo do veredito: dd/mm/aaaa')
    return mexerNoPonto(db, c, slug, { campos: { [nome]: valor }, historico: `Visita: prazo do veredito que faltava → ${valor}` }, (r) => {
      if (r.prazo) throw new Error('o ponto já tem prazo; prazo não se mexe pela visita')
    })
  }
  if (!CAMPOS_DA_VISITA.has(nome)) throw new Error(`campo não permitido. Use: ${[...CAMPOS_DA_VISITA].join(', ')}, Prazo do veredito (só se faltar)`)
  if (nome === 'Estágio' && !ESTAGIOS_DA_VISITA.has(String(valor))) throw new Error('Estágio: semente ou em teste (veredito só pela tela, por ele)')
  if (nome === 'Potencial' && valor !== null && !/^▲{1,3}\s+—\s+\S/.test(String(valor))) throw new Error('Potencial: "▲▲ — motivo" (o motivo é obrigatório)')
  const apagar = valor === null
  return mexerNoPonto(db, c, slug, { campos: { [nome]: valor }, historico: `Visita: ${nome} ${apagar ? 'limpo' : `→ ${umaLinha(valor)}`}` })
}

// o dia da cota: a chave no banco é aaaa-mm-dd; quem lê (a visita) vê dd/mm/aaaa, como no script original
function diaDaCota(agora) {
  const d = new Date(agora)
  const [a, m, dd] = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')]
  return { chave: `${a}-${m}-${dd}`, br: `${dd}/${m}/${a}` }
}
const usadosHoje = (db, chave, tipo) => db.prepare('SELECT usados FROM _cotas WHERE dia = ? AND tipo = ?').get(chave, tipo)?.usados ?? 0

// a cota de hoje, só leitura: o "cota" que a mesa da visita trazia (avisos são WhatsApp e ficam no Omni)
export function lerCota(db, { agora = Date.now() } = {}) {
  const dia = diaDaCota(agora)
  return { dia: dia.br, propostas: usadosHoje(db, dia.chave, 'propostas') }
}

function gastarCota(db, c, tipo) {
  const dia = diaDaCota(c.agora)
  const usados = usadosHoje(db, dia.chave, tipo)
  if (usados >= LIMITE[tipo]) throw new Error(`cota de hoje esgotada: ${LIMITE[tipo]} ${tipo} por dia`)
  db.prepare(`INSERT INTO _cotas (dia, tipo, usados) VALUES (?, ?, 1)
    ON CONFLICT (dia, tipo) DO UPDATE SET usados = usados + 1`).run(dia.chave, tipo)
  return { dia: dia.br, [tipo]: usados + 1 }
}

// proposta de veredito: a visita propõe, só a tela decide
export function proporVeredito(db, op, slug, texto) {
  const c = contexto(op)
  if (!/^(vira projeto|entra em .+|arquivar|dormente até \d{2}\/\d{2}\/\d{4})\s+—\s+\S/i.test(String(texto))) {
    throw new Error('proposta: "arquivar — motivo", "dormente até dd/mm/aaaa — motivo", "vira projeto — motivo" ou "entra em <projeto> — motivo"')
  }
  conferirSlug(slug)
  return escrever(db, c, [idDoPonto(slug)], (ler, gravar) => {
    const { texto: atual, r } = lerPonto(ler, slug, c)
    if (r.veredito && r.veredito.tipo !== 'dormente') throw new Error('o ponto já tem veredito')
    if (r.proposta) throw new Error('o ponto já tem proposta esperando por ele')
    const cota = gastarCota(db, c, 'propostas')
    gravar(idDoPonto(slug), aplicarNoPonto(atual, { campos: { 'Proposta de veredito': texto }, historico: `Visita propôs veredito: ${texto}` }, c.hoje))
    return { cota }
  })
}

// "já olhei" num teste pronto: limpa o Pra você e deixa o rastro
export function dispensarPraVoce(db, op, slug) {
  const c = contexto(op)
  soTela(c, '"já olhei"')
  conferirSlug(slug)
  return escrever(db, c, [idDoPonto(slug)], (ler, gravar) => {
    const { texto, r } = lerPonto(ler, slug, c)
    const novo = aplicarNoPonto(texto, { campos: { 'Pra você': null }, historico: `Weriton olhou: ${r.praVoce || 'o que estava pra ele'} (pela tela do Actions)` }, c.hoje)
    gravar(idDoPonto(slug), novo)
    return resumir(slug, novo, 0, c.agora)
  })
}

// ── veredito pela tela ────────────────────────────────────────────────────────────────────────────────
// tipo: projeto | entra | arquivado | dormente. arquivado exige motivo; dormente exige data; entra exige projeto.
export function registrarVeredito(db, op, slug, { tipo, motivo = '', projeto = '', ate = '' } = {}) {
  const c = contexto(op)
  soTela(c, 'veredito')
  conferirSlug(slug)
  motivo = umaLinha(motivo)
  projeto = umaLinha(projeto)
  let valor; let status; let hist
  if (tipo === 'arquivado') {
    if (!motivo) throw new Error('arquivar exige o motivo')
    valor = `arquivado — ${motivo}`; status = `arquivado em ${c.hoje}`; hist = `Veredito: arquivado. Motivo: ${motivo}`
  } else if (tipo === 'dormente') {
    if (!DATA.test(ate)) throw new Error('dormente exige a data de volta (dd/mm/aaaa)')
    valor = `dormente até ${ate}${motivo ? ` — ${motivo}` : ''}`; status = `dormente até ${ate}`; hist = `Veredito: dormente até ${ate}${motivo ? `. ${motivo}` : ''}`
  } else if (tipo === 'projeto') {
    valor = `vira projeto${motivo ? ` — ${motivo}` : ''}`; status = 'virou projeto'; hist = `Veredito: vira projeto${motivo ? `. ${motivo}` : ''}`
  } else if (tipo === 'entra') {
    if (!projeto) throw new Error('entrar em projeto exige o projeto')
    valor = `entra em ${projeto}${motivo ? ` — ${motivo}` : ''}`; status = `entrou em ${projeto}`; hist = `Veredito: entra em ${projeto}${motivo ? `. ${motivo}` : ''}`
  } else throw new Error('veredito desconhecido')

  const ids = tipo === 'entra' || tipo === 'projeto' ? [idDoPonto(slug), PROJETOS] : [idDoPonto(slug)]
  return escrever(db, c, ids, (ler, gravar) => {
    const { texto } = lerPonto(ler, slug, c)
    const titulo = (texto.match(/^#\s+(.+)$/m)?.[1] || slug).trim()
    if (tipo === 'entra') {
      gravar(PROJETOS, nasLinhas(ler(PROJETOS), (linhas) => {
        const b = blocoDoProjeto(linhas, projeto)
        if (!b) throw new Error(`projeto "${projeto}" não está no projetos.md`)
        inserirItem(linhas, b, `- [ ] Integrar "${titulo}" (ponto ${slug})`)
        ligarIdeia(linhas, blocoDoProjeto(linhas, projeto), slug)
      }))
    } else if (tipo === 'projeto') {
      const atual = ler(PROJETOS)
      const novo = nasLinhas(atual, (linhas) => {
        if (blocoDoProjeto(linhas, titulo)) return
        while (linhas.length && !linhas[linhas.length - 1].trim()) linhas.pop()
        linhas.push('', `## ${titulo}`, `**Fase:** nasceu do ponto ${slug} em ${c.hoje}`, '**Dor do momento:** a confirmar', '**Plano de origem:** —', `**Ideias ligadas:** ${slug}`, '**Entregas:**', '- [ ] Definir o primeiro marco (proposto pelo Omni)', '')
      })
      if (novo !== atual) gravar(PROJETOS, novo)
    }
    const novo = aplicarNoPonto(texto, {
      campos: { 'Veredito': valor, 'Estágio': 'veredito', 'Status': status, 'Proposta de veredito': null, 'Pra você': null, ...(tipo === 'entra' ? { 'Projeto ligado': projeto } : {}) },
      historico: `${hist} (pela tela do Actions)`
    }, c.hoje)
    gravar(idDoPonto(slug), novo)
    return resumir(slug, novo, 0, c.agora)
  })
}

// ── projetos.md ───────────────────────────────────────────────────────────────────────────────────────
// o Omni (ou a visita) propõe um item; ele só vale depois do ✓ dele na tela
export function proporItem(db, op, projeto, texto, data) {
  const c = contexto(op)
  const titulo = umaLinha(texto)
  if (!titulo) throw new Error('item vazio')
  if (data && !DATA.test(data)) throw new Error('data no formato dd/mm/aaaa')
  return escrever(db, c, [PROJETOS], (ler, gravar) => {
    gravar(PROJETOS, nasLinhas(ler(PROJETOS), (linhas) => {
      const b = blocoDoProjeto(linhas, projeto)
      if (!b) throw new Error(`projeto "${projeto}" não está no projetos.md`)
      inserirItem(linhas, b, `- [ ] ${titulo}${data ? ` — ${data}` : ''} (proposto pelo Omni)`)
    }))
    return true
  })
}

// marca/desmarca, aceita ou recusa um item. A tela manda {arquivo, linha, bruto}: se a linha não é mais a
// mesma (alguém editou no meio), recusa em vez de mexer na linha errada.
export function mexerNoItem(db, op, ref, acao) {
  const c = contexto(op)
  soTela(c, 'mexer em item')
  const arquivo = String(ref?.arquivo || '')
  const ehProjetos = arquivo === PROJETOS || resolve(arquivo).toLowerCase() === resolve(caminhoDoDocumento(c.raiz, PROJETOS)).toLowerCase()
  if (!ehProjetos) throw new Error('arquivo fora do Actions (plano de origem não é escrito por aqui)')
  return escrever(db, c, [PROJETOS], (ler, gravar) => {
    gravar(PROJETOS, nasLinhas(ler(PROJETOS), (linhas) => {
      let i = Number(ref.linha)
      if (linhas[i] !== ref.bruto) {
        const achados = linhas.map((l, k) => (l === ref.bruto ? k : -1)).filter((k) => k >= 0)
        if (achados.length !== 1) throw new Error('o item mudou desde que a tela leu; reabra a janela')
        i = achados[0]
      }
      const m = CHECK.exec(linhas[i])
      if (!m) throw new Error('a linha não é mais um item')
      if (acao === 'marcar') linhas[i] = `${m[1]}- [x] ${m[3]}`
      else if (acao === 'desmarcar') linhas[i] = `${m[1]}- [ ] ${m[3]}`
      else if (acao === 'aceitar') linhas[i] = `${m[1]}- [${m[2]}] ${m[3].replace(PROPOSTO, '').trimEnd()}`
      else if (acao === 'recusar') { if (!PROPOSTO.test(m[3])) throw new Error('só item proposto pode ser recusado'); linhas.splice(i, 1) }
      else throw new Error('ação desconhecida')
    }))
    return true
  })
}
