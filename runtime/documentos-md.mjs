// Documentos .md da memória do Claude Code (~/.claude/projects/<projeto>/memory/*.md) no omni.db
// (plano 2 da F1, §3.2 do desenho): o banco é a fonte e a pasta é projeção. A reconciliação
// compara três hashes por documento — D no disco, B vivo no banco e C, o último que os dois
// tiveram em comum nesta máquina (_documentos_no_disco) — e decide:
//   D = B                em dia (acerta C se precisar);
//   D ≠ B, C = D         o banco andou e o disco não: projeta B, relendo o hash antes de escrever;
//   D, nos demais casos  arquivo novo, ressurreição ou edição externa: ingere (o disco vence o
//                        conflito, e voltar a um texto antigo também é edição);
//   sem D, C = B         apagado com irmãos .md no mesmo memory/: lápide no banco;
//   sem D, nos demais    memory/ sem nenhum .md, ou o banco andou depois: projeta B.
// Projeto apagado inteiro fica como está; item que não é arquivo de texto UTF-8 legível fica
// intocado; a F1 nunca apaga arquivo do disco. Roda na varredura diária, depois do estado dela salvo.
// Cerca (G6 P6, 27/12: uma bancada criou pastas em ~/.claude/projects e 320 cópias de memória entraram
// no omni.db vivo): só entra na reconciliação a pasta cujo nome é o slug do Claude Code de um caminho
// desta máquina no registro de projetos da casa (percepcao/projetos.json, o mesmo que dá o projeto do
// turno). Pasta fora do registro (bancada, projeto alheio) é tratada como projeto ausente: nada ingerido,
// nenhuma lápide, nenhuma projeção, e o que o banco já tem dela fica como está; o nome vai em ignoradas
// e na degradação documentos.fora-da-cerca. Slug ambíguo (o slug não é injetivo) fica de fora com motivo
// próprio (ambiguas, documentos.ambigua). Sem caminho desta máquina no registro, a reconciliação e a
// projeção ficam desativadas e dizem isso (resultado desativada, documentos.desativada); registro
// ilegível degrada. Nos dois casos nada entra e nada do banco sai.
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { acquireLocalFileLock } from '../dist/adapters/local-json/node-local-file-lock.js'
import {
  agoraIso,
  comBancoDaCasa,
  maquinaAtual,
  mesmoCaminho,
  registrarDegradacao,
  sha256,
  sqliteDisponivel,
  transacao
} from './casa/banco.mjs'
import {
  apagarDocumento,
  confirmadosNoDisco,
  confirmarNoDisco,
  conteudoDoDocumento,
  documentosNoBanco,
  esquecerNoDisco,
  gravarDocumento,
  idDoDocumento,
  partesDoId,
  registrarImportacaoDeDocumentos,
  segmentoValido
} from './casa/loja-documentos.mjs'
import { escreverAtomico, lerSeExistir } from './casa/projecao.mjs'
import { maquinaDoContrato } from './percepcao/normalizar.mjs'
import { lerRegistroProjetos, normalizarCaminho } from './percepcao/projetos.mjs'

// Uma reconciliação por casa de cada vez; a segunda desiste rápido e a próxima varredura refaz.
const TRAVA = {
  acquisitionTimeoutMs: 250,
  retryDelayMs: 25,
  staleLockMs: 120_000,
  heartbeatMs: 20_000,
  timeoutMessage: 'A reconciliação dos documentos .md já está em andamento.'
}

// fatal: byte inválido não vira U+FFFD (o arquivo fica intocado em vez de ingerido torto);
// ignoreBOM: o BOM fica no texto, e a projeção devolve o arquivo byte a byte.
const decodificador = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function zeradas() {
  return { lidos: 0, atuais: 0, ingeridos: 0, apagados: 0, projetados: 0, pulados: 0 }
}

// A casa de produção (%APPDATA%\omni) reconcilia a pasta real do Claude Code; qualquer outra casa
// (teste, casa alternativa) usa <casa>\claude\projects e nunca encosta na real.
export function pastaDeProjetosDoClaude(casa, env = process.env) {
  const absoluta = resolve(casa)
  if (env.APPDATA && mesmoCaminho(absoluta, resolve(env.APPDATA, 'omni'))) return join(homedir(), '.claude', 'projects')
  return join(absoluta, 'claude', 'projects')
}

// O Claude Code nomeia a pasta do projeto pelo cwd: todo caractere fora de [a-zA-Z0-9] vira '-'
// (C:\x\Omni -> C--x-Omni). Separador no fim não conta.
export function pastaDoClaudeParaCaminho(caminho) {
  if (typeof caminho !== 'string') return null
  const limpo = caminho.trim().replace(/[\\/]+$/, '')
  return limpo ? limpo.replace(/[^a-zA-Z0-9]/g, '-') : null
}

// Caminho de Windows (unidade ou UNC) não distingue caixa, e o Claude grava a unidade como veio
// (c-- ou C--); caminho POSIX compara exato.
const caminhoDoWindows = (caminho) => /^(?:[a-zA-Z]:|[\\/]{2})/.test(caminho.trim())

// Sem nenhum caminho desta máquina no registro, a reconciliação e a projeção ficam DESATIVADAS, e o
// resultado e a degradação dizem isso (nunca uma passada calada que só não faz nada).
export const MOTIVO_DESATIVADA = 'desativada: sem registro de projetos legítimo'
export const ALTERNATIVA_NATIVA = 'a auto-memória do Claude Code segue na pasta nativa dela (<projeto>/memory/), ' +
  'sem cópia no omni.db e sem projeção; o que o banco já tem fica como está'

// A chave da cerca: o slug, sem caixa quando o caminho é de Windows.
function chaveDaPasta(nome, windows) {
  return windows ? `w:${nome.toLowerCase()}` : `p:${nome}`
}

// A cerca: os nomes de pasta legítimos são os slugs dos caminhos desta máquina no registro. Só o
// nome exato vale (sem prefixo: "Omni-wt-x" não é subpasta de "Omni", e o slug não diz a diferença).
// O slug não é injetivo (C:/a_b, C:/a.b e C:/a-b viram todos C--a-b): slug que vem de mais de um
// caminho do registro é ambíguo e fica de fora. classificar(nome) -> { estado: 'legitima', caminho }
// | { estado: 'ambigua' } | { estado: 'fora' }; ativa = há ao menos um caminho desta máquina.
export function cercaDoRegistro(registro, maquina = maquinaDoContrato()) {
  const caminhos = new Map()
  for (const projeto of Array.isArray(registro?.projetos) ? registro.projetos : []) {
    for (const apelido of Array.isArray(projeto?.caminhos) ? projeto.caminhos : []) {
      if (apelido?.maquina !== maquina) continue
      const pasta = pastaDoClaudeParaCaminho(apelido.caminho)
      const normal = normalizarCaminho(apelido.caminho)
      if (!pasta || !normal) continue
      const chave = chaveDaPasta(pasta, caminhoDoWindows(apelido.caminho))
      if (!caminhos.has(chave)) caminhos.set(chave, new Set())
      caminhos.get(chave).add(normal)
    }
  }
  const classificar = (nome) => {
    const achados = [chaveDaPasta(nome, false), chaveDaPasta(nome, true)].flatMap((chave) => [...(caminhos.get(chave) ?? [])])
    if (achados.length === 0) return { estado: 'fora' }
    if (achados.length > 1) return { estado: 'ambigua' }
    return { estado: 'legitima', caminho: achados[0] }
  }
  return { ativa: caminhos.size > 0, classificar }
}

// O caminho que de fato gerou a pasta está nas transcrições dela (*.jsonl na raiz do projeto): o cwd
// do primeiro registro que o traz. Só o cwd é lido, nos primeiros LIMITE_CWD bytes de cada arquivo;
// nada da conversa sai daqui. Devolve os cwds normalizados.
const LIMITE_CWD = 64 * 1024

function primeiroCwd(arquivo) {
  const fd = openSync(arquivo, 'r')
  try {
    const buffer = Buffer.alloc(LIMITE_CWD)
    const lidos = readSync(fd, buffer, 0, LIMITE_CWD, 0)
    const linhas = buffer.subarray(0, lidos).toString('utf8').split('\n')
    if (lidos === LIMITE_CWD) linhas.pop()
    for (const linha of linhas) {
      if (!linha.includes('"cwd"')) continue
      try {
        const registro = JSON.parse(linha)
        if (typeof registro?.cwd === 'string' && registro.cwd) return registro.cwd
      } catch {
        // Linha que não é JSON não diz o cwd.
      }
    }
    return null
  } finally {
    closeSync(fd)
  }
}

function cwdsDaPasta(pasta, casa, env) {
  const cwds = new Set()
  for (const item of readdirSync(pasta, { withFileTypes: true })) {
    if (!item.isFile() || !item.name.endsWith('.jsonl')) continue
    try {
      const cwd = primeiroCwd(join(pasta, item.name))
      const normal = cwd === null ? null : normalizarCaminho(cwd)
      if (normal) cwds.add(normal)
    } catch (erro) {
      registrarDegradacao(casa, 'documentos.ler', erro, env)
    }
  }
  return cwds
}

function ehPasta(caminho) {
  try {
    return statSync(caminho).isDirectory()
  } catch {
    return false
  }
}

// Fotografia do disco. projetos: nome -> { temMd }, ou null quando memory/ não pôde ser lida
// (projeto intocado). arquivos: id -> { conteudo, sha, bytes }. intocados: ids com nome .md que
// existem mas não são arquivo de texto UTF-8 legível — nem ingeridos, nem lápide, nem projetados.
// ignoradas: pastas de projeto fora da cerca, que nem chegam a ser lidas. ambiguas: pastas cujo slug
// vem de mais de um caminho do registro, ou cujas transcrições mostram um cwd diferente do caminho
// registrado (outro caminho que gera o mesmo slug); também ficam de fora, com motivo próprio.
function lerDisco(raiz, casa, env, cerca) {
  const projetos = new Map()
  const arquivos = new Map()
  const intocados = new Set()
  const ignoradas = []
  const ambiguas = []
  for (const entrada of readdirSync(raiz, { withFileTypes: true })) {
    if (!entrada.isDirectory() || !segmentoValido(entrada.name)) continue
    const projeto = entrada.name
    const classe = cerca.classificar(projeto)
    if (classe.estado === 'fora') {
      ignoradas.push(projeto)
      continue
    }
    if (classe.estado === 'ambigua' || [...cwdsDaPasta(join(raiz, projeto), casa, env)].some((cwd) => cwd !== classe.caminho)) {
      ambiguas.push(projeto)
      continue
    }
    const pasta = join(raiz, projeto, 'memory')
    let itens
    try {
      itens = readdirSync(pasta, { withFileTypes: true })
    } catch (erro) {
      if (erro?.code === 'ENOENT') {
        projetos.set(projeto, { temMd: false })
      } else {
        registrarDegradacao(casa, 'documentos.ler', erro, env)
        projetos.set(projeto, null)
      }
      continue
    }
    let temMd = false
    for (const item of itens) {
      const id = idDoDocumento(projeto, item.name)
      if (!id) continue
      temMd = true
      if (!item.isFile()) {
        intocados.add(id)
        continue
      }
      let bytes
      try {
        bytes = readFileSync(join(pasta, item.name))
      } catch (erro) {
        registrarDegradacao(casa, 'documentos.ler', erro, env)
        intocados.add(id)
        continue
      }
      let conteudo
      try {
        conteudo = decodificador.decode(bytes)
      } catch (erro) {
        registrarDegradacao(casa, 'documentos.codificacao', erro, env)
        intocados.add(id)
        continue
      }
      arquivos.set(id, { conteudo, sha: sha256(bytes), bytes: bytes.length })
    }
    projetos.set(projeto, { temMd })
  }
  return { projetos, arquivos, intocados, ignoradas: ignoradas.sort(), ambiguas: ambiguas.sort() }
}

function anotarAmbiguas(casa, ambiguas, env) {
  if (ambiguas.length === 0) return
  const nomes = ambiguas.slice(0, 5).join(', ') + (ambiguas.length > 5 ? ', ...' : '')
  registrarDegradacao(casa, 'documentos.ambigua', Object.assign(
    new Error(`${ambiguas.length} pasta(s) de projeto com slug ambíguo (mais de um caminho gera o mesmo nome), sem reconciliar: ${nomes}`),
    { code: 'OMNI_DOCUMENTOS_PASTA_AMBIGUA' }
  ), env)
}

// Uma linha por passada que deixou pasta de fora, com a contagem e os primeiros nomes.
function anotarForaDaCerca(casa, ignoradas, env) {
  if (ignoradas.length === 0) return
  const nomes = ignoradas.slice(0, 5).join(', ') + (ignoradas.length > 5 ? ', ...' : '')
  registrarDegradacao(casa, 'documentos.fora-da-cerca', Object.assign(
    new Error(`${ignoradas.length} pasta(s) de projeto fora do registro de projetos da casa, sem reconciliar: ${nomes}`),
    { code: 'OMNI_DOCUMENTOS_FORA_DA_CERCA' }
  ), env)
}

// Roda dentro da transação; as contagens só valem para quem chama depois do commit.
function decidir(db, disco, carimbo) {
  const contagens = { atuais: 0, ingeridos: 0, apagados: 0 }
  const noBanco = documentosNoBanco(db)
  const confirmados = confirmadosNoDisco(db, carimbo.maquina)
  const projecoes = []
  const ids = [...new Set([...disco.arquivos.keys(), ...noBanco.keys(), ...confirmados.keys()])].sort()
  for (const id of ids) {
    const partes = partesDoId(id)
    const projeto = partes ? disco.projetos.get(partes.projeto) : null
    if (!projeto || disco.intocados.has(id)) continue
    const arquivo = disco.arquivos.get(id)
    const banco = noBanco.get(id)
    const B = banco?.vivo ? banco.sha : null
    const C = confirmados.get(id) ?? null
    if (arquivo) {
      const D = arquivo.sha
      if (D === B) {
        contagens.atuais += 1
        if (C !== D) confirmarNoDisco(db, id, D, carimbo)
      } else if (B !== null && C === D) {
        projecoes.push({ id, ...partes, esperado: D, sha: B })
      } else {
        gravarDocumento(db, { id, ...arquivo }, carimbo)
        confirmarNoDisco(db, id, D, carimbo)
        contagens.ingeridos += 1
      }
    } else if (B === null) {
      if (C !== null) esquecerNoDisco(db, id, carimbo)
    } else if (projeto.temMd && C === B) {
      apagarDocumento(db, id, carimbo)
      esquecerNoDisco(db, id, carimbo)
      contagens.apagados += 1
    } else {
      projecoes.push({ id, ...partes, esperado: null, sha: B })
    }
  }
  if (contagens.ingeridos + contagens.apagados > 0) {
    const fonteSha = sha256(JSON.stringify([...disco.arquivos.keys()].sort().map((id) => [id, disco.arquivos.get(id).sha])))
    registrarImportacaoDeDocumentos(db, {
      fonteSha,
      contagens: { lidos: disco.arquivos.size, ingeridos: contagens.ingeridos, apagados: contagens.apagados },
      ...carimbo
    })
  }
  for (const projecao of projecoes) projecao.conteudo = conteudoDoDocumento(db, projecao.id)
  return { projecoes, contagens }
}

// Escreve no disco as versões do banco. Antes de cada escrita relê o arquivo: se o hash não é
// mais o que a decisão viu (alguém escreveu no meio-tempo), pula, e a próxima passada decide de
// novo. Falha de disco vira degradação anotada e pulo, nunca exceção.
export function projetarDocumentos(raiz, projecoes, casa, env = process.env) {
  const feitas = []
  let pulados = 0
  for (const projecao of projecoes) {
    const caminho = join(raiz, projecao.projeto, 'memory', projecao.nome)
    try {
      const atual = lerSeExistir(caminho, null)
      if ((atual === null ? null : sha256(atual)) !== projecao.esperado) {
        pulados += 1
        continue
      }
      escreverAtomico(caminho, projecao.conteudo)
      feitas.push(projecao)
    } catch (erro) {
      registrarDegradacao(casa, 'documentos.projetar', erro, env)
      pulados += 1
    }
  }
  return { feitas, pulados }
}

// Nunca rejeita por falha de disco ou de banco: devolve o resultado e anota a degradação.
// projectsRoot só existe para teste; sem ele, a pasta vem da casa (pastaDeProjetosDoClaude).
export async function reconciliarDocumentosMd(casa, { projectsRoot, env = process.env } = {}) {
  const contagens = zeradas()
  if (!sqliteDisponivel(env)) return { resultado: 'sem-banco', contagens }
  const raiz = resolve(projectsRoot ?? pastaDeProjetosDoClaude(casa, env))
  if (!ehPasta(raiz)) return { resultado: 'sem-projetos', contagens }
  let trava
  try {
    trava = await acquireLocalFileLock(join(casa, 'runs', 'documentos-md.lock'), TRAVA)
  } catch (erro) {
    if (erro?.name === 'LocalJsonLockTimeoutError') return { resultado: 'em-andamento', contagens }
    throw erro
  }
  try {
    // A cerca sai do registro de projetos da casa; registro ilegível não abre a cerca: nada entra.
    let cerca
    try {
      cerca = cercaDoRegistro(await lerRegistroProjetos(casa))
    } catch (erro) {
      registrarDegradacao(casa, 'documentos.cerca', erro, env)
      return { resultado: 'degradada', contagens }
    }
    // Sem caminho legítimo desta máquina: desativada, dito no resultado e na degradação. Nem o disco
    // nem o banco são abertos, então nada do que o banco já tem some.
    if (!cerca.ativa) {
      registrarDegradacao(casa, 'documentos.desativada', Object.assign(
        new Error(`${MOTIVO_DESATIVADA}; ${ALTERNATIVA_NATIVA}`), { code: 'OMNI_DOCUMENTOS_DESATIVADA' }
      ), env)
      return { resultado: 'desativada', motivo: MOTIVO_DESATIVADA, alternativa: ALTERNATIVA_NATIVA, contagens }
    }
    let disco
    try {
      disco = lerDisco(raiz, casa, env, cerca)
    } catch (erro) {
      registrarDegradacao(casa, 'documentos.ler', erro, env)
      return { resultado: 'degradada', contagens }
    }
    anotarForaDaCerca(casa, disco.ignoradas, env)
    anotarAmbiguas(casa, disco.ambiguas, env)
    const fora = {
      ...(disco.ignoradas.length > 0 ? { ignoradas: disco.ignoradas } : {}),
      ...(disco.ambiguas.length > 0 ? { ambiguas: disco.ambiguas } : {})
    }
    contagens.lidos = disco.arquivos.size
    contagens.pulados = disco.intocados.size
    try {
      comBancoDaCasa(casa, 'omni', (db) => {
        const carimbo = { maquina: maquinaAtual(), agora: agoraIso() }
        const decisao = transacao(db, () => decidir(db, disco, carimbo))
        Object.assign(contagens, decisao.contagens)
        const { feitas, pulados } = projetarDocumentos(raiz, decisao.projecoes, casa, env)
        contagens.projetados = feitas.length
        contagens.pulados += pulados
        if (feitas.length > 0) {
          transacao(db, () => {
            for (const feita of feitas) confirmarNoDisco(db, feita.id, feita.sha, { maquina: carimbo.maquina, agora: agoraIso() })
          })
        }
      }, env)
    } catch (erro) {
      registrarDegradacao(casa, 'documentos.banco', erro, env)
      return { resultado: 'degradada', contagens, ...fora }
    }
    return { resultado: 'concluida', contagens, ...fora }
  } finally {
    await trava.release()
  }
}
