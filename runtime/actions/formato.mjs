// Leitura pura do formato do Actions: o ponto (pontos/<slug>.md) e o projetos.md.
// Porte de apps/omni-ilha/pontos.js e projetos.js do Omni, com o mesmo resultado (o teste de
// paridade compara com o original sobre uma cópia do Actions real). A diferença é que aqui nada lê
// disco por conta própria: quem chama passa o texto. O plano de origem do projetos.md é a única
// leitura externa e entra por `lerPlano`.
//
// Formato do ponto (CLAUDE.md do Actions): "# Título", linhas de cabeçalho **Campo:** valor e um
// histórico só de acréscimo com entradas "- dd/mm/aaaa — ...". O ciclo (desde 21/10): Estágio,
// Prazo do veredito, Próximo passo, Potencial, Projeto ligado, Proposta de veredito, Pra você, Veredito.
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

export const SLUG = /^[a-z0-9][a-z0-9-]*$/
export const LIMITE = 512 * 1024 // um ponto passa de 30 KB; isto só barra arquivo estranho
const DIA = 86400e3

export function campo(texto, nome) {
  const m = texto.match(new RegExp(`^\\*\\*${nome}:\\*\\*\\s*(.+)$`, 'mi'))
  return m ? m[1].trim() : ''
}

// "dd/mm/aaaa" → número ordenável (aaaammdd); 0 quando não há data
export function dataOrdem(d) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(d || '')
  return m ? Number(m[3] + m[2] + m[1]) : 0
}

// "dd/mm/aaaa" → meia-noite local em ms; null quando não é data
export function dataMs(d) {
  const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(d || '')
  return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime() : null
}

export function hojeMs(agora = Date.now()) {
  const d = new Date(agora)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

export function formatarData(ms) {
  const d = new Date(ms)
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

export const ESTAGIOS = ['semente', 'em teste', 'veredito']

// "▲▲ — motivo": o nível é a contagem de ▲ (1 a 3); ▲▲▲ sem teste nenhum é proibido e cai para ▲▲
export function lerPotencial(valor, estagio) {
  const nivel = Math.min(3, (String(valor).match(/▲/g) || []).length)
  const motivo = String(valor).replace(/^[\s▲]*[—-]?\s*/, '').trim()
  if (nivel === 3 && estagio === 'semente') return { nivel: 2, motivo, rebaixado: true }
  return { nivel, motivo, rebaixado: false }
}

// "arquivado — motivo", "dormente até dd/mm/aaaa — motivo", "vira projeto — …", "entra em <projeto> — …"
export function lerVeredito(valor) {
  const v = String(valor || '').trim()
  if (!v) return null
  const [cabeca, ...resto] = v.split(/\s+—\s+/)
  const motivo = resto.join(' — ').trim()
  const c = cabeca.toLowerCase()
  if (c.startsWith('arquivado')) return { tipo: 'arquivado', motivo }
  if (c.startsWith('dormente')) return { tipo: 'dormente', ate: (cabeca.match(/\d{2}\/\d{2}\/\d{4}/) || [''])[0], motivo }
  if (c.startsWith('vira projeto')) return { tipo: 'projeto', motivo }
  if (c.startsWith('entra em')) return { tipo: 'entra', projeto: cabeca.replace(/^entra em\s*/i, '').trim(), motivo }
  return { tipo: 'outro', motivo: v }
}

export function resumir(slug, texto, mtimeMs, agora = Date.now()) {
  const tituloMatch = texto.match(/^#\s+(.+)$/m)
  const titulo = (tituloMatch?.[1] || slug).trim()
  // último toque: a linha datada de histórico com a maior data (o histórico nem sempre é a última seção)
  let ultimo = { data: '', texto: '' }
  for (const m of texto.matchAll(/^- (\d{2}\/\d{2}\/\d{4})[^—\n]*—\s*(.*)$/gm)) {
    if (dataOrdem(m[1]) >= dataOrdem(ultimo.data)) ultimo = { data: m[1], texto: m[2].trim() }
  }
  const veredito = lerVeredito(campo(texto, 'Veredito'))
  const estagioBruto = campo(texto, 'Estágio').toLowerCase()
  const estagio = veredito ? 'veredito' : ESTAGIOS.includes(estagioBruto) ? estagioBruto : 'semente'
  const prazo = campo(texto, 'Prazo do veredito')
  const prazoMs = dataMs(prazo)
  const abertoMs = dataMs(campo(texto, 'Aberto em'))
  // dormente com a data de volta já passada volta a pedir veredito
  const dormenteVencido = veredito?.tipo === 'dormente' && dataMs(veredito.ate) !== null && dataMs(veredito.ate) <= hojeMs(agora)
  return {
    slug,
    titulo,
    status: campo(texto, 'Status'),
    abertoEm: campo(texto, 'Aberto em'),
    origem: campo(texto, 'Origem'),
    estagio,
    prazo,
    proximoPasso: campo(texto, 'Próximo passo'),
    potencial: lerPotencial(campo(texto, 'Potencial'), estagio),
    projetoLigado: campo(texto, 'Projeto ligado'),
    proposta: campo(texto, 'Proposta de veredito'),
    praVoce: campo(texto, 'Pra você'),
    veredito,
    vencido: (!veredito && prazoMs !== null && prazoMs < hojeMs(agora)) || dormenteVencido,
    diasParaPrazo: prazoMs === null ? null : Math.round((prazoMs - hojeMs(agora)) / DIA),
    idadeDias: abertoMs === null ? null : Math.max(0, Math.round((hojeMs(agora) - abertoMs) / DIA)),
    // cabeçalho que a visita não deve reescrever: sem título ou sem a data de abertura
    ilegivel: !tituloMatch || abertoMs === null,
    ultimo,
    alteradoEm: mtimeMs
  }
}

// Entradas da seção "## Histórico": cada uma começa em "- dd/mm/aaaa" e leva consigo as linhas de
// continuação e os sub-itens até a próxima entrada (o histórico real tem as duas coisas). Linhas em
// branco no fim da entrada ficam de fora. Só para as colunas: o texto fiel mora em documentos.
const ENTRADA = /^- (\d{2}\/\d{2}\/\d{4})/

export function lerHistorico(texto) {
  const linhas = texto.split(/\r?\n/)
  const inicio = linhas.findIndex((l) => /^##\s+Histórico\s*$/.test(l))
  if (inicio < 0) return []
  const entradas = []
  let atual = null
  const fechar = () => {
    if (!atual) return
    while (atual.linhas.length && !atual.linhas.at(-1).trim()) atual.linhas.pop()
    entradas.push({ ordem: entradas.length + 1, data: atual.data, texto: atual.linhas.join('\n') })
    atual = null
  }
  for (let i = inicio + 1; i < linhas.length; i += 1) {
    const l = linhas[i]
    if (/^##?\s/.test(l)) break
    const m = ENTRADA.exec(l)
    if (m) { fechar(); atual = { data: m[1], linhas: [l] } } else if (atual) atual.linhas.push(l)
  }
  fechar()
  return entradas
}

// projetos.md ------------------------------------------------------------------------------------

export const CHECK = /^(\s*)- \[([ xX])\]\s+(.*)$/
export const PROPOSTO = /\s*\(proposto pelo Omni\)\s*$/i

function lerTextoLimitado(arquivo) {
  const st = statSync(arquivo)
  if (!st.isFile() || st.size > LIMITE) throw new Error('arquivo inválido')
  return readFileSync(arquivo, 'utf8')
}

// "texto — dd/mm/aaaa (proposto pelo Omni)" → partes
function lerItem(conteudo, agora) {
  const proposto = PROPOSTO.test(conteudo)
  const semMarca = conteudo.replace(PROPOSTO, '').trim()
  const m = /^(.*?)\s+—\s+(\d{2}\/\d{2}\/\d{4})\s*$/.exec(semMarca)
  const titulo = (m ? m[1] : semMarca).trim()
  const data = m ? m[2] : ''
  const ms = dataMs(data)
  return { titulo, data, proposto, dias: ms === null ? null : Math.round((ms - hojeMs(agora)) / DIA) }
}

function itensDe(linhas, inicio, fim, fonte, arquivo, agora) {
  const itens = []
  for (let i = inicio; i < fim; i += 1) {
    const c = CHECK.exec(linhas[i])
    if (!c) continue
    itens.push({ fonte, arquivo, linha: i, bruto: linhas[i], feito: c[2] !== ' ', ...lerItem(c[3], agora) })
  }
  return itens
}

// caminho do plano de origem: absoluto, ou relativo à pasta do Actions; "—" ou vazio = sem plano
export function resolverOrigem(valor, raiz) {
  const v = String(valor || '').replace(/`/g, '').trim()
  if (!v || /^[—-]+$/.test(v)) return null
  return resolve(raiz, v)
}

// Mesmo resultado de lerProjetos() da ilha, a partir do texto. Projeto com **Plano de origem:**
// apontando para um .md com checkboxes é espelhado: os itens vêm de lá; a lista local é ignorada.
export function lerProjetosTexto(texto, { arquivo, raiz, agora = Date.now(), lerPlano = lerTextoLimitado }) {
  const linhas = texto.split(/\r?\n/)
  const inicios = []
  linhas.forEach((l, i) => { if (/^##\s+\S/.test(l)) inicios.push(i) })
  const projetos = inicios.map((ini, k) => {
    const fim = k + 1 < inicios.length ? inicios[k + 1] : linhas.length
    const bloco = linhas.slice(ini, fim)
    const campoDoBloco = (nome) => {
      const m = bloco.map((l) => new RegExp(`^\\*\\*${nome}:\\*\\*\\s*(.*)$`, 'i').exec(l)).find(Boolean)
      return m ? m[1].trim() : ''
    }
    const nome = linhas[ini].replace(/^##\s+/, '').trim()
    const origem = resolverOrigem(campoDoBloco('Plano de origem'), raiz)
    const locais = itensDe(linhas, ini, fim, 'local', arquivo, agora)
    let itens = locais
    let aviso = ''
    let somenteLeitura = false
    if (origem) {
      try {
        const lo = lerPlano(origem).split(/\r?\n/)
        const espelhados = itensDe(lo, 0, lo.length, 'origem', origem, agora)
        if (!espelhados.length) { aviso = 'o plano de origem não tem checklist'; somenteLeitura = true } else {
          itens = espelhados
          if (locais.length) aviso = 'há itens locais além do plano de origem; valem os do plano'
        }
      } catch { aviso = 'o plano de origem sumiu'; somenteLeitura = true }
    }
    const datadas = itens.filter((i) => !i.feito && !i.proposto && i.dias !== null).sort((a, b) => a.dias - b.dias)
    const ideias = campoDoBloco('Ideias ligadas').split(',').map((s) => s.trim().replace(/\s*\(.*\)$/, '')).filter((s) => s && !/^[—-]+$/.test(s))
    const pastaBruta = campoDoBloco('Pasta').replace(/`/g, '').trim()
    return {
      nome,
      // onde o trabalho do projeto mora: o despacho do Actions procura sessão aberta nesta pasta
      pasta: pastaBruta && !/^[—-]+$/.test(pastaBruta) ? resolve(pastaBruta) : '',
      fase: campoDoBloco('Fase'),
      dor: campoDoBloco('Dor do momento'),
      origem,
      aviso,
      somenteLeitura,
      itens,
      ideias,
      proximo: datadas[0] || null,
      semData: !itens.some((i) => !i.proposto && i.dias !== null)
    }
  })
  return { arquivo, projetos }
}
