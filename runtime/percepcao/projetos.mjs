// EN5.3 · Registro de projetos com ID portátil (AC30; P5 e P14 do 02; caso #15, RT7).
// O projeto é um ID estável (`projeto-<slug>`); o caminho de cada máquina e os nomes são apelidos.
// O registro mora na casa (percepcao/projetos.json) e viaja com ela: noutro PC, o mesmo ID resolve
// pelo caminho de lá. Molde do "ambíguo pendente" de registro-entidades.mjs:
// - caminho ou nome que não casa com nenhum projeto fica desconhecido e pendente, com o valor exato;
// - nome que casa com dois projetos fica ambíguo e pendente; nada é fundido nem escolhido por parecença;
// - um caminho não pode ser apelido de dois projetos (recusa ao registrar).
// Estado novo em arquivo aditivo da casa, sem tabela no omni.db nesta fatia (a migração é do integrador).
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

export const REGISTRO_PROJETOS_SCHEMA_VERSION = 1
export const CONTRATO_REGISTRO_PROJETOS = 'omni-percepcao-projetos-v1'
export const ESTADOS_RESOLUCAO = Object.freeze(['resolvido', 'ambiguo-pendente', 'desconhecido-pendente', 'sem-consulta'])
export const MAXIMO_PENDENTES = 200
const ID_PROJETO = /^projeto-[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/
const MAQUINA = /^[a-z0-9][a-z0-9._-]{0,252}$/

// EN5.5b (comparação explícita entre projetos): o pedido cita o ID EXATO do registro (`projeto-...`, token
// inteiro, no formato do contrato). Nome, apelido ou palavra parecida nunca contam; quem confere se o ID
// existe no registro carregado é o montador do turno (projetosSolicitadosValidos, contexto.mjs).
const RE_CITACAO_DE_PROJETO = /(?<![A-Za-z0-9_-])projeto-[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?(?![A-Za-z0-9_-])/gu
const LIMITE_CITACOES_DE_PROJETO = 3

// EN5.5c (revisão da Trama, b): citar o ID não basta. Só entra o projeto pedido com intenção explícita de
// consulta ou comparação na mesma oração: verbo de consultar/comparar/trazer (imperativo ou infinitivo) ou
// marca de comparação (versus, contra, em relação a) antes do ID, ou a oração é uma pergunta sobre ele. A
// negação perto do pedido ("não consulte projeto-beta", "compare com Alfa e não com projeto-beta") anula, e a
// mera citação ("projeto-beta é o do faturamento") não traz nada.
const INTENCAO_DE_CONSULTA = /(?<![\p{L}\d-])(?:compar(?:e|em|ar|a|ando)|consult(?:e|em|ar|a|ando)|ve(?:ja|jam|r)|olh(?:e|em|ar|a)|confir(?:a|am|ir)|cruz(?:e|em|ar)|tra(?:ga|gam|zer|z)|pux(?:e|em|ar)|inclu(?:a|am|ir)|use|usar|versus|vs\.?|contra|em\s+rela[cç][aã]o\s+(?:a|ao|à))(?![\p{L}\d-])/giu
const NEGACAO = /(?<![\p{L}\d-])(?:n[aã]o|nunca|nem|sem|jamais|evite|evitar)(?![\p{L}\d-])/iu
const palavrasAntes = (trecho, quantas) => trecho.trim().split(/\s+/u).slice(-quantas).join(' ')

function pedidoNaOracao(oracao, posicaoDoId) {
  const antes = oracao.slice(0, posicaoDoId)
  const verbos = [...antes.matchAll(INTENCAO_DE_CONSULTA)]
  if (verbos.length) {
    const ultimo = verbos.at(-1)
    // negação nas 3 palavras antes do verbo ou entre o verbo e o ID
    const janela = `${palavrasAntes(antes.slice(0, ultimo.index), 3)} ${antes.slice(ultimo.index)}`
    return !NEGACAO.test(janela)
  }
  // pergunta sobre o projeto ("onde paramos em projeto-beta?"), sem negação nas 4 palavras antes do ID
  return /\?\s*$/u.test(oracao) && !NEGACAO.test(palavrasAntes(antes, 4))
}

// EN5.5d (revisão da Trama sobre o PR 70): o pedido é só a fala PRÓPRIA do dono. Pela estrutura, não por mais
// listas de verbos:
// - trecho citado é dado, não pedido: entre aspas (retas, curvas, angulares, simples pareadas, crase), bloco de
//   código e linha de bloco citado (`>`) saem antes da leitura; aspas abertas e não fechadas levam o resto;
// - fala atribuída a terceiro também é dado: depois de um rótulo de quem fala no início da oração ("Rick: ...")
//   ou de uma marca de relato (verbo de dizer em terceira pessoa, "segundo", "conforme");
// - negação que se refere ao pedido anula: logo depois do ID ("veja projeto-beta, não"), ou na oração seguinte
//   que começa negando ou retratando ("Não.", "Esqueça.") ou nega retomando o pedido ("não faça isso");
//   a oração que nega e cita outro ID é outro pedido, e não anula o anterior.
// Na dúvida, não traz: o custo de não trazer é uma pergunta; o de trazer é contexto alheio no turno.
const RE_TRECHO_CITADO = /"[^"\n]*"|“[^”]*”|«[^»]*»|(?<![\p{L}\d])'[^'\n]*'(?![\p{L}\d])|‘[^’]*’|`[^`\n]*`/gu
const ABRE_CITACAO = /["“«‘`]/u
const ROTULO_DE_QUEM_FALA = /^\s*[\p{Lu}][\p{L}\d-]*(?:\s+[\p{Lu}][\p{L}\d-]*)?\s*:/u
const MARCA_DE_RELATO = /(?<![\p{L}\d-])(?:disse|diz|dizia|falou|escreveu|pediu|mandou|comentou|respondeu|perguntou|sugeriu|avisou|segundo|conforme)(?![\p{L}\d-])/iu
const RETRATACAO = /^\s*(?:n[aã]o|nunca|nem|esque[cç]a|esquece|desconsidere|ignore|cancele|deixa\s+pra\s+l[aá])(?![\p{L}\d-])/iu
const RETOMA_O_PEDIDO = /(?<![\p{L}\d-])(?:isso|isto|aquilo|disso|nisso)(?![\p{L}\d-])/iu
const NEGACAO_LOGO_DEPOIS = /^[\s,;:—–-]*(?:n[aã]o|nunca)(?![\p{L}\d-])/iu

function semTrechosCitados(texto) {
  const semBlocos = texto.replace(/```[\s\S]*?(?:```|$)/gu, ' ').split(/\r?\n/u).filter((linha) => !/^\s*>/u.test(linha)).join('\n')
  const semPares = semBlocos.replace(RE_TRECHO_CITADO, ' ')
  const aberta = semPares.search(ABRE_CITACAO)
  return aberta === -1 ? semPares : semPares.slice(0, aberta)
}

function retrataOAnterior(oracao) {
  if ([...oracao.matchAll(RE_CITACAO_DE_PROJETO)].length > 0) return false
  return RETRATACAO.test(oracao) || (NEGACAO.test(oracao) && RETOMA_O_PEDIDO.test(oracao))
}

export function citacoesDeProjeto(texto) {
  if (typeof texto !== 'string' || !texto) return []
  let pedidos = []
  for (const oracao of semTrechosCitados(texto).split(/(?<=[.;!?])\s+|\r?\n+/u)) {
    if (retrataOAnterior(oracao)) { pedidos = []; continue }
    if (ROTULO_DE_QUEM_FALA.test(oracao)) continue
    for (const achado of oracao.matchAll(RE_CITACAO_DE_PROJETO)) {
      const antes = oracao.slice(0, achado.index)
      const depois = oracao.slice(achado.index + achado[0].length)
      if (MARCA_DE_RELATO.test(antes) || NEGACAO_LOGO_DEPOIS.test(depois)) continue
      if (ID_PROJETO.test(achado[0]) && pedidoNaOracao(oracao, achado.index)) pedidos.push(achado[0])
    }
  }
  return [...new Set(pedidos)].slice(0, LIMITE_CITACOES_DE_PROJETO)
}

function erroComCodigo(mensagem, code) {
  return Object.assign(new Error(mensagem), { code })
}

function agora(valor) {
  return valor ? new Date(valor).toISOString() : new Date().toISOString()
}

/** Caminho comparável: barras normais, sem barra final; Windows (letra de unidade) sem caixa. */
export function normalizarCaminho(valor) {
  if (typeof valor !== 'string') return null
  let caminho = valor.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (caminho.length > 1) caminho = caminho.replace(/\/+$/, '')
  if (!caminho) return null
  return /^[a-z]:(?:\/|$)/i.test(caminho) ? caminho.toLowerCase() : caminho
}

/** Nome comparável: espaços colapsados e sem caixa; acento continua contando (não funde nomes). */
export function normalizarNome(valor) {
  if (typeof valor !== 'string') return null
  const nome = valor.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
  return nome || null
}

function slug(nome) {
  return String(nome ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/, '')
}

export function registroVazio() {
  return { schemaVersion: REGISTRO_PROJETOS_SCHEMA_VERSION, contract: CONTRATO_REGISTRO_PROJETOS, projetos: [], pendentes: [] }
}

function copiar(registro) {
  return structuredClone(registro ?? registroVazio())
}

function conferirMaquina(maquina) {
  if (typeof maquina !== 'string' || !MAQUINA.test(maquina)) {
    throw erroComCodigo(`Máquina fora do contrato: ${String(maquina)}`, 'OMNI_PROJETO_MAQUINA_INVALIDA')
  }
}

function donoDoCaminho(registro, maquina, caminho) {
  const alvo = normalizarCaminho(caminho)
  return registro.projetos.find((p) => p.caminhos.some((c) => c.maquina === maquina && normalizarCaminho(c.caminho) === alvo)) ?? null
}

function anexarApelidos(registro, projeto, { nomes = [], caminhos = [] }) {
  for (const nome of nomes) {
    const normal = normalizarNome(nome)
    if (!normal) throw erroComCodigo('Apelido de nome vazio.', 'OMNI_PROJETO_APELIDO_INVALIDO')
    if (!projeto.nomes.some((n) => normalizarNome(n) === normal) && normalizarNome(projeto.nome) !== normal) {
      projeto.nomes.push(nome.trim())
    }
  }
  for (const apelido of caminhos) {
    conferirMaquina(apelido?.maquina)
    if (!normalizarCaminho(apelido?.caminho)) throw erroComCodigo('Apelido de caminho vazio.', 'OMNI_PROJETO_APELIDO_INVALIDO')
    const dono = donoDoCaminho(registro, apelido.maquina, apelido.caminho)
    if (dono && dono.id !== projeto.id) {
      throw erroComCodigo(`O caminho já é apelido de ${dono.id} nesta máquina.`, 'OMNI_PROJETO_APELIDO_EM_USO')
    }
    if (!dono) projeto.caminhos.push({ maquina: apelido.maquina, caminho: apelido.caminho.trim() })
  }
}

/** Puro: devolve um registro novo com o projeto incluído. Recusa ID repetido e caminho de outro projeto. */
export function incluirProjeto(registro, { id, nome, nomes = [], caminhos = [] } = {}, { at } = {}) {
  const novo = copiar(registro)
  const nomeLimpo = typeof nome === 'string' ? nome.replace(/\s+/g, ' ').trim() : ''
  if (!nomeLimpo) throw erroComCodigo('Projeto sem nome.', 'OMNI_PROJETO_SEM_NOME')
  const projetoId = id ?? `projeto-${slug(nomeLimpo)}`
  if (!ID_PROJETO.test(projetoId)) throw erroComCodigo(`ID de projeto fora do contrato: ${projetoId}`, 'OMNI_PROJETO_ID_INVALIDO')
  if (novo.projetos.some((p) => p.id === projetoId)) {
    throw erroComCodigo(`O ID ${projetoId} já existe; registre um apelido ou dê outro ID.`, 'OMNI_PROJETO_ID_EM_USO')
  }
  const quando = agora(at)
  const projeto = { id: projetoId, nome: nomeLimpo, nomes: [], caminhos: [], criadoEm: quando, atualizadoEm: quando }
  anexarApelidos(novo, projeto, { nomes, caminhos })
  novo.projetos.push(projeto)
  return { registro: novo, projeto }
}

/** Puro: acrescenta apelido (nome ou caminho de uma máquina) sem mudar o ID. */
export function incluirApelido(registro, projetoId, apelido = {}, { at } = {}) {
  const novo = copiar(registro)
  const projeto = novo.projetos.find((p) => p.id === projetoId)
  if (!projeto) throw erroComCodigo(`Projeto ${projetoId} não registrado.`, 'OMNI_PROJETO_DESCONHECIDO')
  anexarApelidos(novo, projeto, {
    nomes: apelido.nome === undefined ? [] : [apelido.nome],
    caminhos: apelido.caminho === undefined ? [] : [{ maquina: apelido.maquina, caminho: apelido.caminho }]
  })
  projeto.atualizadoEm = agora(at)
  return { registro: novo, projeto }
}

/**
 * Registro só de nomes, para listas fechadas que já existem (projetos.md do Actions): a mesma regra de
 * resolução, sem caminhos. Cada nome vira um projeto próprio; nomes iguais ficam ambíguos, não fundidos.
 */
export function registroDeNomes(nomes = []) {
  const registro = registroVazio()
  for (const [indice, nome] of nomes.entries()) {
    const limpo = typeof nome === 'string' ? nome.trim() : ''
    if (!limpo) continue
    registro.projetos.push({ id: `projeto-lista-${indice}`, nome: limpo, nomes: [], caminhos: [], criadoEm: null, atualizadoEm: null })
  }
  return registro
}

const RESOLUCAO_VAZIA = Object.freeze({ projetoId: null, nome: null, via: null, candidatos: [] })

function resolvido(projeto, via) {
  return { estado: 'resolvido', projetoId: projeto.id, nome: projeto.nome, via, candidatos: [projeto.id] }
}

function pendente(estado, candidatos = []) {
  return { ...RESOLUCAO_VAZIA, estado, candidatos: [...candidatos].sort() }
}

function contem(raiz, caminho) {
  return caminho === raiz || caminho.startsWith(raiz.endsWith('/') ? raiz : `${raiz}/`)
}

function resolverCaminho(registro, caminho, maquina) {
  const alvo = normalizarCaminho(caminho)
  let melhor = 0
  let achados = new Map()
  for (const projeto of registro.projetos) {
    for (const apelido of projeto.caminhos) {
      if (maquina && apelido.maquina !== maquina) continue
      const raiz = normalizarCaminho(apelido.caminho)
      if (!raiz || !contem(raiz, alvo)) continue
      if (raiz.length > melhor) {
        melhor = raiz.length
        achados = new Map([[projeto.id, { projeto, exato: raiz === alvo }]])
      } else if (raiz.length === melhor) achados.set(projeto.id, { projeto, exato: raiz === alvo })
    }
  }
  if (achados.size === 0) return pendente('desconhecido-pendente')
  if (achados.size > 1) return pendente('ambiguo-pendente', achados.keys())
  const [{ projeto, exato }] = achados.values()
  return resolvido(projeto, exato ? 'caminho-exato' : 'caminho-prefixo')
}

function resolverNome(registro, nome) {
  const alvo = normalizarNome(nome)
  const achados = registro.projetos.filter((p) => normalizarNome(p.nome) === alvo || p.nomes.some((n) => normalizarNome(n) === alvo))
  if (achados.length === 0) return pendente('desconhecido-pendente')
  if (achados.length > 1) return pendente('ambiguo-pendente', achados.map((p) => p.id))
  return resolvido(achados[0], 'nome')
}

/**
 * Puro: { id } | { caminho, maquina? } | { nome }. Caminho casa pelo apelido mais longo que o contém
 * (pasta do projeto ou subpasta), só da máquina pedida quando ela vem; empate entre projetos = ambíguo.
 * Nunca adivinha: sem apelido que case, desconhecido e pendente.
 */
export function resolverProjeto(registro, consulta = {}) {
  const base = registro && Array.isArray(registro.projetos) ? registro : registroVazio()
  if (typeof consulta.id === 'string' && consulta.id) {
    const projeto = base.projetos.find((p) => p.id === consulta.id)
    return projeto ? resolvido(projeto, 'id') : pendente('desconhecido-pendente')
  }
  if (normalizarCaminho(consulta.caminho)) return resolverCaminho(base, consulta.caminho, consulta.maquina ?? null)
  if (normalizarNome(consulta.nome)) return resolverNome(base, consulta.nome)
  return pendente('sem-consulta')
}

/** Puro: anota a consulta que não resolveu, com o valor exato; repetição só soma ocorrência. */
export function anotarPendenteNoRegistro(registro, consulta, resolucao, { at } = {}) {
  if (!['ambiguo-pendente', 'desconhecido-pendente'].includes(resolucao?.estado)) return copiar(registro)
  const novo = copiar(registro)
  const tipo = normalizarCaminho(consulta?.caminho) ? 'caminho' : 'nome'
  const valor = String(tipo === 'caminho' ? consulta.caminho : consulta.nome)
  const maquina = tipo === 'caminho' && typeof consulta.maquina === 'string' ? consulta.maquina : null
  const quando = agora(at)
  const existente = novo.pendentes.find((p) => p.tipo === tipo && p.valor === valor && p.maquina === maquina)
  if (existente) {
    existente.ocorrencias += 1
    existente.ultimaVez = quando
    existente.estado = resolucao.estado
    existente.candidatos = [...resolucao.candidatos]
  } else {
    novo.pendentes.push({ tipo, valor, maquina, estado: resolucao.estado, candidatos: [...resolucao.candidatos], ocorrencias: 1, primeiraVez: quando, ultimaVez: quando })
    novo.pendentes = novo.pendentes.slice(-MAXIMO_PENDENTES)
  }
  return novo
}

/** Valida o registro inteiro. Nunca lança: { ok, erros }. */
export function validarRegistroProjetos(registro) {
  const erros = []
  if (registro?.schemaVersion !== REGISTRO_PROJETOS_SCHEMA_VERSION) erros.push('schemaVersion')
  if (registro?.contract !== CONTRATO_REGISTRO_PROJETOS) erros.push('contract')
  if (!Array.isArray(registro?.projetos)) erros.push('projetos')
  if (!Array.isArray(registro?.pendentes)) erros.push('pendentes')
  if (erros.length) return { ok: false, erros }
  const ids = new Set()
  const caminhos = new Map()
  registro.projetos.forEach((p, i) => {
    if (!ID_PROJETO.test(p?.id ?? '')) erros.push(`projetos[${i}].id`)
    else if (ids.has(p.id)) erros.push(`projetos[${i}].id repetido`)
    ids.add(p?.id)
    if (typeof p?.nome !== 'string' || !p.nome.trim()) erros.push(`projetos[${i}].nome`)
    if (!Array.isArray(p?.nomes) || !p.nomes.every((n) => typeof n === 'string' && n.trim())) erros.push(`projetos[${i}].nomes`)
    if (!Array.isArray(p?.caminhos)) erros.push(`projetos[${i}].caminhos`)
    for (const [j, c] of (Array.isArray(p?.caminhos) ? p.caminhos : []).entries()) {
      if (!MAQUINA.test(c?.maquina ?? '') || !normalizarCaminho(c?.caminho)) {
        erros.push(`projetos[${i}].caminhos[${j}]`)
        continue
      }
      const chave = `${c.maquina}\u0000${normalizarCaminho(c.caminho)}`
      if (caminhos.has(chave) && caminhos.get(chave) !== p.id) erros.push(`projetos[${i}].caminhos[${j}] em dois projetos`)
      caminhos.set(chave, p.id)
    }
  })
  registro.pendentes.forEach((p, i) => {
    if (!['caminho', 'nome'].includes(p?.tipo) || typeof p?.valor !== 'string' || !['ambiguo-pendente', 'desconhecido-pendente'].includes(p?.estado) ||
      !Number.isSafeInteger(p?.ocorrencias) || p.ocorrencias < 1) erros.push(`pendentes[${i}]`)
  })
  return { ok: erros.length === 0, erros }
}

// ── a casa ───────────────────────────────────────────────────────────────────────────────────────────

export function caminhoDoRegistroProjetos(casa) {
  if (!isAbsolute(casa ?? '')) throw new Error('A casa do Omni precisa usar caminho absoluto.')
  return join(casa, 'percepcao', 'projetos.json')
}

function interpretar(bruto, caminho) {
  const registro = JSON.parse(bruto)
  const veredito = validarRegistroProjetos(registro)
  if (!veredito.ok) {
    throw erroComCodigo(`Registro de projetos fora do contrato v1 (${veredito.erros.slice(0, 3).join(', ')}): ${caminho}`, 'OMNI_PROJETOS_FORA_DO_CONTRATO')
  }
  return registro
}

/** Lê o registro (sem cache). Casa sem registro = vazio, sem criar arquivo. */
export async function lerRegistroProjetos(casa, { lerArquivo = readFile } = {}) {
  const caminho = caminhoDoRegistroProjetos(casa)
  try {
    return interpretar(await lerArquivo(caminho, 'utf8'), caminho)
  } catch (erro) {
    if (erro?.code === 'ENOENT') return registroVazio()
    throw erro
  }
}

/**
 * Leitor com cache por processo: um stat por chamada e uma leitura só quando o arquivo muda (mtime e
 * tamanho). O hook é um processo por evento, então no caminho quente o custo é 1 stat + 1 leitura no
 * evento que precisa do projeto, e 0 no que não precisa (a porta nem chama o leitor).
 */
export function criarLeitorRegistroProjetos(casa, { lerArquivo = readFile, statArquivo = stat } = {}) {
  const caminho = caminhoDoRegistroProjetos(casa)
  let cache = null
  let emVoo = null
  return async function lerComCache() {
    let info
    try {
      info = await statArquivo(caminho)
    } catch (erro) {
      if (erro?.code === 'ENOENT') {
        cache = null
        return registroVazio()
      }
      throw erro
    }
    const marca = `${info.mtimeMs}:${info.size}`
    if (cache?.marca === marca) return cache.registro
    // EN5.4 (04·M5): o pipeline de memória e o observador pedem o registro juntos no mesmo evento; a
    // segunda chamada espera a leitura que já está em voo, e o turno segue lendo o arquivo uma vez só.
    if (emVoo?.marca === marca) return emVoo.promessa
    const promessa = lerRegistroProjetos(casa, { lerArquivo })
    emVoo = { marca, promessa }
    try {
      const registro = await promessa
      cache = { marca, registro }
      return registro
    } finally {
      if (emVoo?.promessa === promessa) emVoo = null
    }
  }
}

const leitoresPorCasa = new Map()
/** O leitor em cache da casa, um por processo. */
export function leitorDoRegistroProjetos(casa) {
  if (!leitoresPorCasa.has(casa)) leitoresPorCasa.set(casa, criarLeitorRegistroProjetos(casa))
  return leitoresPorCasa.get(casa)
}

async function travar(casa) {
  const caminho = join(casa, 'percepcao', 'projetos.lock')
  await mkdir(dirname(caminho), { recursive: true })
  for (let tentativa = 0; tentativa < 80; tentativa += 1) {
    try {
      const handle = await open(caminho, 'wx')
      return async () => {
        await handle.close()
        await unlink(caminho).catch(() => undefined)
      }
    } catch (erro) {
      if (!['EEXIST', 'EPERM'].includes(erro?.code)) throw erro
      const info = await stat(caminho).catch(() => null)
      if (info && Date.now() - info.mtimeMs > 30_000) await unlink(caminho).catch(() => undefined)
      await new Promise((resolver) => setTimeout(resolver, 25))
    }
  }
  throw erroComCodigo('O registro de projetos está ocupado por outra escrita.', 'OMNI_PROJETOS_TRAVA_OCUPADA')
}

async function alterar(casa, mudar) {
  const soltar = await travar(casa)
  try {
    const atual = await lerRegistroProjetos(casa)
    const { registro, resultado } = mudar(atual)
    if (registro === atual) return resultado
    const veredito = validarRegistroProjetos(registro)
    if (!veredito.ok) throw erroComCodigo(`Registro de projetos ficaria fora do contrato: ${veredito.erros.join(', ')}`, 'OMNI_PROJETOS_FORA_DO_CONTRATO')
    const caminho = caminhoDoRegistroProjetos(casa)
    const temporario = `${caminho}.${process.pid}.${randomUUID()}.novo`
    await writeFile(temporario, `${JSON.stringify(registro, null, 2)}\n`, 'utf8')
    await rename(temporario, caminho)
    return resultado
  } finally {
    await soltar()
  }
}

export async function registrarProjeto(casa, dados, { at } = {}) {
  return alterar(casa, (atual) => {
    const { registro, projeto } = incluirProjeto(atual, dados, { at })
    return { registro, resultado: projeto }
  })
}

export async function registrarApelidoProjeto(casa, projetoId, apelido, { at } = {}) {
  return alterar(casa, (atual) => {
    const { registro, projeto } = incluirApelido(atual, projetoId, apelido, { at })
    return { registro, resultado: projeto }
  })
}

/** Resolve e, se não resolver, anota a pendência na casa com o valor exato. Devolve a resolução. */
export async function anotarProjetoPendente(casa, consulta, { at } = {}) {
  return alterar(casa, (atual) => {
    const resolucao = resolverProjeto(atual, consulta)
    if (resolucao.estado === 'resolvido') return { registro: atual, resultado: resolucao }
    return { registro: anotarPendenteNoRegistro(atual, consulta, resolucao, { at }), resultado: resolucao }
  })
}
