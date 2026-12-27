// EN6.1 · RF.4 em fixture: caminho inteiro e desvios (plano r35, linhas 532-535 e 3398-3404; AC39; V38).
//
// Casa, banco, repositório e git temporários, como E1 a E6: APPDATA, LOCALAPPDATA, USERPROFILE, HOME,
// OMNI_HOME e CLAUDE_PLUGIN_DATA apontam para um diretório temporário durante cada caso, e as portas recebem
// casa e base absolutas desse diretório. O caso percorre, pelos módulos reais do runtime:
//   trabalho real (transcrição sintética) → sinal (revisão por intervalo, EN5.12; observador) → lição
//   (régua das lições, EN5.11) → experimento (ramo isolado num git temporário, portão do dono, EN5.10)
//   → ativação autorizada (porta da EN4.2 com o avaliador único, EN5.10) → uso (registro por turno, EN5.1)
//   → efeito só no carregado (EN5.16) ou retorno (RF.3, EN5.13) → relatório → auditoria (só leitura).
// E um caso por desvio de RF.4: interrupção em cada fase, sessão ou máquina indisponível (EN5.7, EN5.12),
// retomada do checkpoint, repetição do mesmo passo, regressão, veto, autorização pendente e revogada entre
// o despacho e o efeito. O desvio sem suporte no runtime fica `todo` com a EN dona e o motivo.
//
// Fixture não promove (V38): verde aqui prova que o mecanismo funciona, não que melhora o trabalho. Nenhum
// dado real: projeto, sessões, frases e versões são fictícios. O último caso é a prova de intocado: os
// arquivos que estas portas gravariam na casa real e na base real, e o HEAD, o status e as refs do checkout,
// com o mesmo hash antes e depois.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { ORIGEM_ROTINA, FONTE_PEDIDO_DO_DONO, origemDoDono, registrarConcessaoProposta, registrarPedidoDoDono, revogarAutoridade } from '../runtime/autoridade-efeito.mjs'
import { ativarAprendizadosOperacionais } from '../runtime/automacao-melhorias.mjs'
import { carregarSqlite, pastaDoBanco } from '../runtime/casa/banco.mjs'
import { listarRegistrosTurno } from '../runtime/casa/loja-registro-turno.mjs'
import { criarCarteiro } from '../runtime/casa/carteiro.mjs'
import { MIGRACOES_OMNI } from '../runtime/casa/esquemas.mjs'
import { comBanco } from '../runtime/casa/banco.mjs'
import { criarActions } from '../runtime/actions/rotas.mjs'
import { lerCicloOperacional } from '../runtime/ciclo-operacional.mjs'
import { avaliarRodadaComportamental } from '../runtime/eval-comportamental.mjs'
import { configurarRepositorioCanonico, materializarMelhoriaIsolada } from '../runtime/evolucao.mjs'
import { tratarHook } from '../runtime/hook-contexto.mjs'
import { calcularFingerprintPayload } from '../runtime/integridade-release.mjs'
import { lerMemoria } from '../runtime/memoria.mjs'
import { maquinaDoContrato } from '../runtime/percepcao/normalizar.mjs'
import { registrarProjeto } from '../runtime/percepcao/projetos.mjs'
import {
  OPERACAO_ATIVAR,
  OPERACAO_VOLTA,
  ativarVersao,
  caminhoDaContencao,
  lerEstadoDaAtivacao,
  recursoDaVersao
} from '../runtime/porta-ativacao.mjs'
import { lerRecibos, marcarRevertido, vetarRecibo } from '../runtime/recibos-evolucao.mjs'
import { lerFilaDeDecisoes, registrarEntidadeDaCandidata, rejeitarEntidade } from '../runtime/registro-entidades.mjs'
import { caminhoDoRelatorioDeRegressoes, lerRelatorioDeRegressoes, tratarRegressaoConfirmada } from '../runtime/regressao-confirmada.mjs'
import { reverterRecibo } from '../runtime/reversao-recibos.mjs'
import { lerEstadoVarredura, varrerAtividadesDoDia } from '../runtime/varredura-diaria.mjs'
import { concessaoDeTeste, gravarConcessoes } from './autoridade-fixture.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))
const sha256 = (conteudo) => createHash('sha256').update(conteudo).digest('hex')

// ---------------------------------------------------------------------------------------------------
// Prova de intocado: fotografada ao carregar o arquivo, antes de qualquer caso isolar o ambiente.

function git(raiz, args, { permitirFalha = false } = {}) {
  const r = spawnSync('git', args, { cwd: raiz, encoding: 'utf8', windowsHide: true })
  if (!permitirFalha) assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr || r.stdout}`)
  return r.status === 0 ? r.stdout.trim() : ''
}

// Só os arquivos que as portas deste caminho gravam (autoridade, medição da regressão, estado da porta,
// contenção, relatório e ponteiro) e a lista de versões: o resto da casa viva muda sozinho com as sessões
// abertas e não diz nada sobre este teste.
const CASA_REAL = process.env.APPDATA ? join(process.env.APPDATA, 'omni') : null
const BASE_REAL = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'omni') : null
const VIGIADOS = [
  [CASA_REAL, 'autoridade/registro.json'],
  [CASA_REAL, 'learning/medicoes-regressao'],
  [BASE_REAL, 'versoes/atual.json'],
  [BASE_REAL, 'versoes/ativacao.json'],
  [BASE_REAL, 'versoes/contencao.json'],
  [BASE_REAL, 'versoes/regressoes.json'],
  [BASE_REAL, 'versoes']
]

function fotoDoIntocado() {
  const arquivos = VIGIADOS.map(([raiz, rel]) => {
    if (!raiz) return `${rel}=sem-raiz`
    const caminho = join(raiz, rel)
    if (!existsSync(caminho)) return `${rel}=ausente`
    const st = statSync(caminho)
    if (st.isDirectory()) return `${rel}=dir:${readdirSync(caminho).sort().join('|')}`
    return `${rel}=${sha256(readFileSync(caminho))}:${st.size}:${st.mtimeMs}`
  })
  return {
    arquivos,
    head: git(RAIZ_REPO, ['rev-parse', 'HEAD']),
    status: git(RAIZ_REPO, ['status', '--porcelain', '--untracked-files=all']),
    refs: git(RAIZ_REPO, ['for-each-ref', '--format=%(refname) %(objectname)'])
  }
}
const INTOCADO_ANTES = fotoDoIntocado()

// ---------------------------------------------------------------------------------------------------
// Mundo temporário (E1 a E6).

const VARIAVEIS = ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'OMNI_HOME', 'CLAUDE_PLUGIN_DATA', 'OMNI_CASA_BANCO', 'OMNI_CASA_SEM_SQLITE']
const PROJETO = 'projeto-alfa'
const DIA = '2026-09-10'
const ENUNCIADO = 'Depois de preparar uma tarefa, iniciar o executor, observar o estado e retornar a evidencia da conclusao.'
const ARTEFATO = 'contratos/operacao/procedimentos-aprendidos.json'
const RAMO = 'refs/heads/omni/evolucao'
const VERSAO_N = '0.1.0'
const VERSAO_N1 = '0.2.0'
const MISSAO = Object.freeze({ id: 'missao-en61-fixture', geracao: 1 })
const AUTORIDADE_DONO = Object.freeze({ origem: origemDoDono('sessao-pc-do-dono'), missao: MISSAO })
const AUTORIDADE_ROTINA = Object.freeze({ origem: { ...ORIGEM_ROTINA } })

async function mundo(t) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en61-'))
  const anteriores = Object.fromEntries(VARIAVEIS.map((chave) => [chave, process.env[chave]]))
  const perfil = join(raiz, 'perfil')
  Object.assign(process.env, {
    APPDATA: join(perfil, 'Roaming'),
    LOCALAPPDATA: join(perfil, 'Local'),
    USERPROFILE: perfil,
    HOME: perfil,
    OMNI_HOME: join(raiz, 'casa'),
    CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data')
  })
  delete process.env.OMNI_CASA_BANCO
  delete process.env.OMNI_CASA_SEM_SQLITE
  t.after(async () => {
    for (const [chave, valor] of Object.entries(anteriores)) {
      if (valor === undefined) delete process.env[chave]
      else process.env[chave] = valor
    }
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }).catch(() => {})
  })
  const m = {
    raiz,
    casa: join(raiz, 'casa'),
    base: join(raiz, 'base'),
    repo: join(raiz, 'repo'),
    transcricoes: join(raiz, 'transcricoes'),
    pasta: join(raiz, PROJETO),
    env: process.env
  }
  for (const pasta of [m.casa, m.base, m.transcricoes, m.pasta]) await mkdir(pasta, { recursive: true })
  await registrarProjeto(m.casa, { id: PROJETO, nome: 'Projeto Alfa', caminhos: [{ maquina: maquinaDoContrato(), caminho: m.pasta }] })
  return m
}

// Fotografia do mundo inteiro (casa, base e repositório), para provar que uma fase só lê.
function fotoDoMundo(raiz) {
  const saida = {}
  const andar = (pasta) => {
    for (const nome of readdirSync(pasta).sort()) {
      const caminho = join(pasta, nome)
      const st = statSync(caminho)
      if (st.isDirectory()) andar(caminho)
      else saida[relative(raiz, caminho)] = sha256(readFileSync(caminho))
    }
  }
  andar(raiz)
  return saida
}

// ---------------------------------------------------------------------------------------------------
// Fase 1 · trabalho real: duas correções do dono na transcrição da sessão do projeto (texto fictício).

function local(dia, hora, minuto = 0) {
  const [ano, mes, d] = dia.split('-').map(Number)
  return new Date(ano, mes - 1, d, hora, minuto)
}

function linhasDoTrabalho(m, sessao = 'sessao-alfa-1') {
  const linha = (id, quando, papel, conteudo) => JSON.stringify({
    type: papel, uuid: `${sessao}-${id}`, timestamp: quando.toISOString(), cwd: m.pasta, sessionId: sessao, message: { role: papel, content: conteudo }
  })
  const resposta = [{ type: 'text', text: 'Registrado.' }]
  return [
    linha('a0', local(DIA, 8), 'user', '<command-name>/omni:omni</command-name>'),
    linha('p1', local(DIA, 9), 'user', 'Tive que insistir para a tarefa ficticia de exemplo comecar.'),
    linha('r1', local(DIA, 9, 1), 'assistant', resposta),
    linha('p2', local(DIA, 10), 'user', 'A rotina ficticia de exemplo nao rodou outra vez.'),
    linha('r2', local(DIA, 10, 1), 'assistant', resposta)
  ]
}

async function trabalhoReal(m) {
  const linhas = linhasDoTrabalho(m)
  await writeFile(join(m.transcricoes, 'alfa.jsonl'), `${linhas.join('\n')}\n`, 'utf8')
  return linhas
}

// Fase 2 · sinal: a revisão por intervalo lê a transcrição e o observador propõe a melhoria.
const revisar = (m, opcoes = {}) => varrerAtividadesDoDia(m.casa, { date: DIA, projectsRoot: m.transcricoes, now: local(DIA, 12), ...opcoes })
const candidatas = async (m) => (await lerCicloOperacional(m.casa)).improvementCandidates.filter((c) => c.statement === ENUNCIADO)
async function candidata(m) {
  const lista = await candidatas(m)
  assert.ok(lista.length <= 1, `uma candidata por enunciado, achei ${lista.length}`)
  return lista[0] ?? null
}

// Fase 3 · lição.
const licoesDaCandidata = (memoria, c) => memoria.confirmed.filter((item) => (item.validation?.reasons ?? []).includes(`candidate:${c.id}`))
const recibosDaMemoria = async (m, memoryId) => (await lerRecibos(m.casa)).receipts.filter((r) => r.subjectId === memoryId)

// Fase 4 · experimento: repositório canônico temporário com git de verdade e o ramo isolado.
async function prepararRepositorio(m) {
  await mkdir(join(m.repo, 'contratos', 'operacao'), { recursive: true })
  await writeFile(join(m.repo, 'package.json'), `${JSON.stringify({ name: 'omni-agent', version: VERSAO_N })}\n`, 'utf8')
  await writeFile(join(m.repo, 'contratos', 'operacao', 'regras-aprendidas.json'), `${JSON.stringify({ schemaVersion: 1, rules: [] })}\n`, 'utf8')
  await writeFile(join(m.repo, ARTEFATO), `${JSON.stringify({ schemaVersion: 1, contract: 'omni-learned-procedures-v1', procedures: [] })}\n`, 'utf8')
  for (const args of [
    ['init', '-q'], ['config', 'user.email', 'fixture@example.invalid'], ['config', 'user.name', 'Fixture EN6.1'],
    ['config', 'core.autocrlf', 'false'], ['add', '.'], ['commit', '-qm', 'linha de base da fixture']
  ]) git(m.repo, args)
  await configurarRepositorioCanonico(m.casa, m.repo)
  m.shaBase = git(m.repo, ['rev-parse', 'HEAD'])
  return m.shaBase
}
const pontaDoRamo = (m) => git(m.repo, ['rev-parse', '--verify', '-q', RAMO], { permitirFalha: true })
const experimento = (m, c, opcoes = {}) => materializarMelhoriaIsolada(m.casa, c.id, { baseline: { commitSha: m.shaBase }, ...opcoes })

// Fase 5 · ativação: a versão N (linha de base) e a N+1 (o commit do experimento, com o artefato dele)
// seladas pela impressão digital real, com o plugin falso fixado por versão.
async function versaoFalsa(base, sha, versao, extras = {}) {
  const raiz = join(base, 'versoes', sha)
  const arquivos = {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'omni', version: versao }),
    'contratos/marca.json': JSON.stringify({ versao }),
    'dist/marca.js': `export const versao = '${versao}'\n`,
    'hooks/hooks.json': JSON.stringify({ hooks: {} }),
    'runtime/marca.mjs': `export const versao = '${versao}'\n`,
    'scripts/leia.txt': `versao ${versao}\n`,
    'skills/omni/SKILL.md': `# Omni ${versao}\n`,
    ...extras
  }
  for (const [caminho, conteudo] of Object.entries(arquivos)) {
    await mkdir(dirname(join(raiz, caminho)), { recursive: true })
    await writeFile(join(raiz, caminho), conteudo, 'utf8')
  }
  const { fingerprint } = await calcularFingerprintPayload(raiz)
  await mkdir(join(raiz, 'contratos', 'atualizacao'), { recursive: true })
  await writeFile(join(raiz, 'contratos', 'atualizacao', 'integridade.json'), JSON.stringify({
    schemaVersion: 1, contract: 'omni-release-integrity-v1', identity: { version: versao, releaseFingerprint: fingerprint }
  }), 'utf8')
  return { raiz, fingerprint }
}

function pluginFalso(raiz, versao, { falhaNaPrimeira = false } = {}) {
  const estado = { versao, raiz }
  const chamadas = []
  let falhar = falhaNaPrimeira
  return {
    estado,
    chamadas,
    async ler() { return { ...estado } },
    async fixar({ versao: alvo, raiz: raizAlvo }) {
      chamadas.push(alvo)
      if (falhar) { falhar = false; throw new Error('queda simulada antes de fixar o plugin') }
      Object.assign(estado, { versao: alvo, raiz: raizAlvo })
    }
  }
}

async function versoesDoExperimento(m, opcoesPlugin = {}) {
  m.shaN = m.shaBase
  m.shaN1 = pontaDoRamo(m)
  assert.match(m.shaN1, /^[0-9a-f]{40}$/, 'o experimento deixou o commit no ramo isolado')
  m.artefatoDoExperimento = git(m.repo, ['show', `${m.shaN1}:${ARTEFATO}`])
  m.versaoN = await versaoFalsa(m.base, m.shaN, VERSAO_N)
  m.versaoN1 = await versaoFalsa(m.base, m.shaN1, VERSAO_N1, { [ARTEFATO]: m.artefatoDoExperimento })
  await writeFile(join(m.base, 'versoes', 'atual.json'), JSON.stringify({
    sha: m.shaN, versao: VERSAO_N, anterior: null, instalada_em: '2026-09-10T00:00:00.000Z'
  }), 'utf8')
  m.plugin = pluginFalso(m.versaoN.raiz, VERSAO_N, opcoesPlugin)
}

const lerAtual = (m) => JSON.parse(readFileSync(join(m.base, 'versoes', 'atual.json'), 'utf8'))

function pedidoDoDono(m, { operacoes = [OPERACAO_ATIVAR], valor = 'e' } = {}) {
  return registrarPedidoDoDono(m.casa, {
    fonte: { tipo: FONTE_PEDIDO_DO_DONO, origem: origemDoDono('sessao-pc-do-dono') },
    comando: {
      missao: MISSAO,
      classes: ['B2'],
      alvos: [m.shaN, m.shaN1].map((sha) => ({ recurso: recursoDaVersao(sha), operacoes, ambiente: 'casa' })),
      janela: { de: '2026-01-01T00:00:00.000Z', ate: '2099-12-31T00:00:00.000Z' },
      canal: 'sessao-pc-do-dono',
      evidencia: { algoritmo: 'sha256', valor: valor.repeat(64) }
    }
  })
}

const semMigracao = async () => {}
semMigracao.fotografaNaTrava = true
const ativar = (m, autoridade = AUTORIDADE_DONO, extra = {}) => ativarVersao({
  base: m.base, casa: m.casa, env: m.env, sha: m.shaN1, plugin: m.plugin, autoridade, migrar: semMigracao, ...extra
})

// Fase 6 · uso: turnos reais pelo hook na pasta do projeto; o registro por turno diz o que foi entregue.
const PEDIDO_DE_USO = 'Prepare a tarefa ficticia de exemplo, inicie o executor e traga a evidencia da conclusao.'
async function usar(m, sessao = 'sessao-alfa-uso') {
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: sessao, prompt: '/omni:omni', cwd: m.pasta }, m.env)
  const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: sessao, prompt: PEDIDO_DE_USO, cwd: m.pasta }, m.env)
  return saida?.hookSpecificOutput?.additionalContext ?? ''
}
const turnosComALicao = (m, memoryId) => listarRegistrosTurno(m.casa, m.env)
  .filter((r) => (r.injetados ?? []).some((i) => i.id === memoryId && i.natureza === 'contexto-entregue'))

// Fase 7 · efeito só no carregado: duas sessões que usaram a versão N+1, readback por sessão do hook.
const SESSOES_DE_USO = ['6a0e1c62-0000-4000-8000-00000000e601', '6a0e1c62-0000-4000-8000-00000000e602']
async function sessoesDeUso(m) {
  const caminhos = []
  for (const [i, sessionId] of SESSOES_DE_USO.entries()) {
    const linha = (type, content, minuto) => JSON.stringify({ type, sessionId, timestamp: `2026-09-11T10:${String(minuto).padStart(2, '0')}:00.000Z`, message: { content } })
    const linhas = [linha('user', '<command-name>/omni:omni</command-name>', 0)]
    for (let turno = 0; turno < 4; turno += 1) {
      const pedido = i === 0 && turno === 1 ? 'Voce fez errado a tarefa ficticia; refaca com cuidado.' : `Pedido ficticio ${i}-${turno} sobre a tarefa de exemplo.`
      linhas.push(linha('user', pedido, turno + 1))
      const content = [{ type: 'text', text: `Resposta ficticia ${i}-${turno}: executor iniciado e evidencia anexada.` }]
      if (turno === 2) content.push({ type: 'tool_use', name: i === 0 ? 'Agent' : 'Bash', input: {} })
      linhas.push(linha('assistant', content, turno + 1))
    }
    const caminho = join(m.raiz, 'sessoes-de-uso', `${sessionId}.jsonl`)
    await mkdir(dirname(caminho), { recursive: true })
    await writeFile(caminho, `${linhas.join('\n')}\n`, 'utf8')
    caminhos.push(caminho)
  }
  return caminhos
}

async function sessaoCarregou(m, sessionId, { versao = VERSAO_N1, fingerprint = m.versaoN1.fingerprint } = {}) {
  const sessionKey = sha256(sessionId)
  const pasta = join(m.casa, 'runtime', 'loaded-sessions')
  await mkdir(pasta, { recursive: true })
  await writeFile(join(pasta, `${sessionKey}.json`), JSON.stringify({
    schemaVersion: 1, source: 'executed-hook', hookEvent: 'UserPromptSubmit', sessionKey, rootFingerprint: 'r'.repeat(64),
    version: versao, payloadFingerprint: fingerprint, integrity: 'verified', observedAt: '2026-09-11T10:30:00.000Z',
    identidadeDesde: '2026-09-11T09:00:00.000Z',
    carimbo: { version: versao, integrity: 'verified', rootFingerprint: 'r'.repeat(64), payloadFingerprint: fingerprint }
  }), 'utf8')
}

function revisaoDoDono() {
  const dimensoes = ['voice-from-first-line', 'voice-through-long-conversation', 'intelligence-and-causal-reading',
    'contextual-humor-or-sarcasm', 'useful-analogy', 'order-fidelity', 'natural-conversation']
  return {
    reviewer: 'owner', approved: true, crossSessionMemory: true, source: 'owner-live-local-review-v1', verified: true,
    scores: Object.fromEntries(dimensoes.map((d) => [d, 4]))
  }
}

async function medirEfeito(m, caminhos) {
  const fp = m.versaoN1.fingerprint
  return avaliarRodadaComportamental({
    casa: m.casa, pluginRoot: m.versaoN1.raiz, transcriptPaths: caminhos, humanReview: revisaoDoDono(),
    trustedTranscriptRoots: [join(m.raiz, 'sessoes-de-uso')],
    verifyIntegrity: async () => ({ fingerprint: fp, declaredFingerprint: fp, status: 'verified' })
  })
}
const portaoDoCarregado = (run) => run.gates.find((g) => g.id === 'evaluated-release-loaded-in-sessions')

// Fase 7' · retorno (RF.3): a medição pelo protocolo de 96.1 gravada na casa, referenciada pelo sha256.
async function medicao(m, id, { controle = true, mudanca = m.shaN1 } = {}) {
  const caminho = join(m.casa, 'learning', 'medicoes-regressao', `${sha256(id)}.json`)
  await mkdir(dirname(caminho), { recursive: true })
  const bytes = `${JSON.stringify({
    schemaVersion: 1, contract: 'omni-medicao-regressao-v1', regressao: id, mudanca,
    medicao: { carregada: true, criterioPrevio: true, oportunidades: 4, resultado: 'piorou', mesmoTipoDeTarefa: true, controle },
    dependentes: [], efeitoExterno: false
  }, null, 2)}\n`
  await writeFile(caminho, bytes, 'utf8')
  return { id, mudanca, impacto: 'Tarefas ficticias do mesmo tipo terminaram sem evidencia em 3 de 4 (fixture).', evidencia: `sha256:${sha256(bytes)}` }
}
const concederVoltaARotina = (m) => gravarConcessoes(m.casa, [concessaoDeTeste({
  id: 'concessao-volta-en61', classes: ['B2'],
  alvos: [{ recurso: recursoDaVersao(m.shaN), operacoes: [OPERACAO_VOLTA], ambiente: 'casa' }]
})])
const tratarRetorno = async (m, regressao, extra = {}) => tratarRegressaoConfirmada({
  base: m.base, casa: m.casa, env: m.env, plugin: m.plugin, regressao, ...extra
})

// ---------------------------------------------------------------------------------------------------
// Percurso até uma fase (o checkpoint de cada desvio).

const FASES = ['trabalho', 'sinal', 'licao', 'experimento', 'ativacao', 'uso', 'efeito']

async function percorrer(m, ate) {
  const limite = FASES.indexOf(ate)
  assert.ok(limite >= 0, `fase desconhecida: ${ate}`)
  const r = {}
  r.linhas = await trabalhoReal(m)
  if (limite < 1) return r
  r.revisao = await revisar(m)
  assert.equal(r.revisao.result, 'completed', JSON.stringify(r.revisao.scan?.coverage ?? r.revisao))
  r.candidata = await candidata(m)
  assert.equal(r.candidata?.status, 'ready', 'duas correções do dono no mesmo projeto deixam a candidata pronta')
  if (limite < 2) return r
  r.licao = await ativarAprendizadosOperacionais(m.casa)
  assert.equal(r.licao.memoryIds.length, 1, JSON.stringify(r.licao))
  r.memoryId = r.licao.memoryIds[0]
  if (limite < 3) return r
  await prepararRepositorio(m)
  r.experimento = await experimento(m, r.candidata)
  assert.equal(r.experimento.result, 'materialized-pending-release', JSON.stringify(r.experimento))
  await versoesDoExperimento(m)
  if (limite < 4) return r
  await pedidoDoDono(m)
  r.ativacao = await ativar(m)
  assert.equal(r.ativacao.estado, 'aplicado', JSON.stringify(r.ativacao.passos ?? r.ativacao))
  if (limite < 5) return r
  r.contextoDoUso = await usar(m)
  if (limite < 6) return r
  const caminhos = await sessoesDeUso(m)
  for (const id of SESSOES_DE_USO) await sessaoCarregou(m, id)
  r.efeito = await medirEfeito(m, caminhos)
  return r
}

// Relatório do Omni: só leituras das portas, nunca escrita.
async function relatorio(m) {
  const ciclo = await lerCicloOperacional(m.casa)
  const memoria = await lerMemoria(m.casa)
  return {
    candidatas: ciclo.improvementCandidates.filter((c) => c.statement === ENUNCIADO),
    licoes: memoria.confirmed.filter((item) => item.source === 'runtime-attributed-learning-v1'),
    recibos: (await lerRecibos(m.casa)).receipts,
    ramo: pontaDoRamo(m),
    ativacao: await lerEstadoDaAtivacao(m.base),
    ponteiro: lerAtual(m),
    turnos: listarRegistrosTurno(m.casa, m.env),
    regressoes: await lerRelatorioDeRegressoes(m.base),
    fila: await lerFilaDeDecisoes(m.casa)
  }
}

// Auditoria (o papel da Trama, de fora): reconstrói a trilha por ID só com o relatório e o git.
function auditar(m, rel) {
  const [c] = rel.candidatas
  const elos = []
  const elo = (nome, ok, detalhe = '') => elos.push({ nome, ok: Boolean(ok), detalhe })
  elo('sinal→candidata com o projeto do produtor', c && c.scopeProvenance?.projectIds?.[0] === PROJETO, c?.id)
  const licao = rel.licoes.find((item) => (item.validation?.reasons ?? []).includes(`candidate:${c?.id}`))
  elo('candidata→lição pelo ID', licao, licao?.id)
  elo('lição→recibo vetável', rel.recibos.some((r) => r.subjectId === licao?.id && r.kind === 'memory-confirm'), licao?.id)
  const artefato = rel.ramo ? JSON.parse(git(m.repo, ['show', `${rel.ramo}:${ARTEFATO}`])) : null
  elo('candidata→experimento no ramo isolado', artefato?.procedures?.some((p) => p.id === c?.id), rel.ramo)
  elo('experimento→versão ativada (mesmo sha)', rel.ativacao.item?.para === rel.ramo, rel.ativacao.item?.id)
  elo('versão ativada carrega o artefato do experimento',
    existsSync(join(m.base, 'versoes', rel.ramo, ARTEFATO)) &&
    readFileSync(join(m.base, 'versoes', rel.ramo, ARTEFATO), 'utf8') === git(m.repo, ['show', `${rel.ramo}:${ARTEFATO}`]), rel.ramo)
  elo('lição→uso registrado no turno', rel.turnos.some((r) => (r.injetados ?? []).some((i) => i.id === licao?.id)), licao?.id)
  return elos
}

const ultimaNota = (ex) => String(ex.eventos.at(-1)?.nota ?? '')

// ===================================================================================================
// Caminho inteiro.

test('EN6.1 · caminho inteiro: trabalho → sinal → lição → experimento → ativação → uso → efeito → relatório → auditoria', async (t) => {
  const m = await mundo(t)
  const r = await percorrer(m, 'uso')
  // Efeito só no carregado (V23): antes do readback das sessões, a medição não conta a versão N+1.
  const caminhos = await sessoesDeUso(m)
  const semCarga = await medirEfeito(m, caminhos)
  assert.equal(portaoDoCarregado(semCarga)?.passed, false, 'sem prova de carga a sessão fica fora da janela')
  assert.notEqual(semCarga.status, 'passed')
  for (const id of SESSOES_DE_USO) await sessaoCarregou(m, id)
  r.efeito = await medirEfeito(m, caminhos)

  // Sinal: a revisão leu o intervalo inteiro; a candidata nasceu do projeto que o produtor resolveu.
  assert.deepEqual(r.revisao.scan.coverage.gaps, [])
  assert.deepEqual(r.candidata.scopeProvenance, { projectIds: [PROJETO], unidentified: 0 })
  assert.equal(r.candidata.occurrences, 2)

  // Lição: escopo do projeto, validade finita, origem externa e um recibo vetável.
  const [licao] = licoesDaCandidata(await lerMemoria(m.casa), r.candidata)
  assert.ok(licao, 'a lição liga à candidata pelo ID')
  assert.deepEqual(licao.scope, { type: 'project', id: PROJETO })
  assert.equal(licao.origin, 'owner-signal')
  assert.notEqual(licao.expiresAt, null)
  assert.deepEqual((await recibosDaMemoria(m, licao.id)).map((x) => [x.kind, x.status]), [['memory-confirm', 'active']])

  // Experimento: só no ramo isolado; o checkout do repositório canônico segue na linha de base.
  assert.equal(git(m.repo, ['rev-parse', 'HEAD']), m.shaBase, 'o HEAD do repositório canônico não andou')
  assert.equal(git(m.repo, ['status', '--porcelain']), '', 'o checkout canônico continua limpo')
  assert.ok(JSON.parse(m.artefatoDoExperimento).procedures.some((p) => p.id === r.candidata.id), 'o commit isolado leva a candidata')

  // Ativação autorizada: pelo comando do dono, com readback por raiz.
  assert.equal(lerAtual(m).sha, m.shaN1)
  assert.equal(m.plugin.estado.versao, VERSAO_N1)
  assert.match(r.ativacao.passos.find((p) => p.passo === 'readback').evidencia, /^readback:[0-9a-f]{64}$/)

  // Uso: a lição entrou no contexto do turno e o registro por turno diz isso, sem o texto.
  const turnos = turnosComALicao(m, r.memoryId)
  assert.equal(turnos.length, 1, 'o turno do pedido de uso registrou a lição como contexto entregue')
  assert.equal(JSON.stringify(listarRegistrosTurno(m.casa, m.env)).includes(ENUNCIADO), false, 'o registro não guarda o texto')

  // Efeito: só com as sessões que carregaram a versão N+1.
  assert.equal(portaoDoCarregado(r.efeito)?.passed, true)
  assert.equal(r.efeito.status, 'passed', JSON.stringify(r.efeito.gates.filter((g) => !g.passed)))
  assert.equal(r.efeito.metrics.sessionsOutsideLoadedWindow, 0)

  // Relatório e auditoria: a trilha fecha por ID e auditar não grava nada.
  const antes = fotoDoMundo(m.raiz)
  const rel = await relatorio(m)
  const elos = auditar(m, rel)
  assert.deepEqual(elos.filter((e) => !e.ok), [], JSON.stringify(elos))
  assert.deepEqual(fotoDoMundo(m.raiz), antes, 'relatório e auditoria só leem')
  t.diagnostic(`trilha: ${elos.map((e) => e.nome).join(' | ')}`)
})

// ===================================================================================================
// Desvio · interrupção em cada fase.

test('EN6.1 · interrupção · trabalho real: pedido sem resposta não vira sinal; respondido, a revisão seguinte o lê inteiro', async (t) => {
  const m = await mundo(t)
  const linhas = linhasDoTrabalho(m)
  const arquivo = join(m.transcricoes, 'alfa.jsonl')
  await writeFile(arquivo, `${linhas.slice(0, 4).join('\n')}\n`, 'utf8')
  // Uma hora depois do pedido: fora da janela de assentamento, só a falta da resposta o segura.
  const parada = await revisar(m, { now: local(DIA, 11) })
  assert.equal(parada.scan.activitiesProcessed, 1, 'só a atividade completa entra')
  assert.equal((await candidata(m))?.occurrences, 1, 'o pedido sem resposta ainda não é sinal')
  await writeFile(arquivo, `${linhas.join('\n')}\n`, 'utf8')
  const retomada = await revisar(m, { now: local(DIA, 12) })
  assert.equal(retomada.scan.activitiesProcessed, 1, 'o cursor recuou até o pedido e a atividade entrou uma vez')
  assert.equal((await candidata(m)).occurrences, 2)
  assert.equal((await candidata(m)).status, 'ready')
})

test('EN6.1 · interrupção · sinal: revisão cortada no meio fica parcial com lacuna e a seguinte completa sem duplicar', async (t) => {
  const m = await mundo(t)
  const linhas = await trabalhoReal(m)
  const orcamento = Buffer.byteLength(`${linhas.slice(0, 4).join('\n')}\n`)
  const cortada = await revisar(m, { limits: { maximumBytesPerScan: orcamento } })
  assert.equal(cortada.result, 'partial')
  assert.deepEqual(cortada.scan.coverage.gaps.map((g) => g.reason), ['limite-de-bytes'])
  const meio = await candidata(m)
  assert.equal(meio?.occurrences, 1, 'só a primeira correção foi lida')
  assert.notEqual(meio.status, 'ready', 'com metade do intervalo a candidata não fica pronta')

  const retomada = await revisar(m, { now: local(DIA, 12, 5) })
  assert.equal(retomada.result, 'completed')
  assert.deepEqual(retomada.scan.coverage.gaps, [])
  const pronta = await candidata(m)
  assert.equal(pronta.occurrences, 2, 'a retomada leu só o resto: nenhuma ocorrência duplicada')
  assert.equal(pronta.status, 'ready')
})

test('EN6.1 · interrupção · lição: queda depois do efeito e do recibo não anuncia a lição; a retomada anuncia a mesma, com o mesmo recibo', async (t) => {
  const m = await mundo(t)
  const r = await percorrer(m, 'sinal')
  let caiu = false
  const queda = await ativarAprendizadosOperacionais(m.casa, {
    aoAtivar: async ({ stage }) => { if (stage === 'after-effect') { caiu = true; throw new Error('queda simulada depois do efeito') } }
  }).then((v) => ({ v }), (erro) => ({ erro }))
  assert.equal(caiu, true, 'a queda aconteceu no meio da ativação')
  assert.match(String(queda.erro?.message), /queda simulada/, 'a queda não é engolida')
  assert.equal(queda.v, undefined, 'nada é anunciado como aprendido')
  assert.ok(licoesDaCandidata(await lerMemoria(m.casa), r.candidata).length <= 1, 'no máximo a lição gravada antes da queda')

  const retomada = await ativarAprendizadosOperacionais(m.casa)
  assert.equal(retomada.memoryIds.length, 1, JSON.stringify(retomada))
  const recibos = (await lerRecibos(m.casa)).receipts.filter((x) => x.kind === 'memory-confirm' && x.subjectId === retomada.memoryIds[0])
  assert.equal(recibos.length, 1, 'um recibo só, mesmo com a queda no meio')
})

test('EN6.1 · interrupção · experimento: queda com o commit em voo não marca a candidata; a retomada adota o mesmo commit, sem duplicar', async (t) => {
  const m = await mundo(t)
  const r = await percorrer(m, 'licao')
  await prepararRepositorio(m)
  const queda = await experimento(m, r.candidata, { aoEfetuar: async () => { throw new Error('queda simulada com o commit em voo') } })
    .then((v) => ({ v }), (erro) => ({ erro }))
  assert.notEqual(queda.v?.result, 'materialized-pending-release', 'a queda não vira experimento pronto')
  assert.match(String(queda.erro?.message), /queda simulada/, 'a queda não é engolida')
  const sobra = pontaDoRamo(m)
  assert.equal(git(m.repo, ['rev-parse', 'HEAD']), m.shaBase, 'o checkout canônico não andou')
  assert.equal(git(m.repo, ['status', '--porcelain']), '', 'nem sujou')
  assert.equal((await candidata(m)).status, 'ready', 'a candidata segue pronta para a retomada')

  const retomada = await experimento(m, r.candidata).then((v) => v, (erro) => ({ result: `lancou: ${erro?.message}` }))
  assert.equal(retomada.result, 'materialized-pending-release', JSON.stringify(retomada))
  if (sobra) assert.equal(pontaDoRamo(m), sobra, 'a retomada adota o commit que a queda deixou, sem outro')
  assert.equal(git(m.repo, ['rev-list', '--count', `${m.shaBase}..${RAMO}`]), '1', 'um commit isolado só')
  assert.ok(JSON.parse(git(m.repo, ['show', `${RAMO}:${ARTEFATO}`])).procedures.filter((p) => p.id === r.candidata.id).length === 1, 'a candidata entra uma vez')
  assert.equal((await candidata(m)).status, 'materialized-pending-release')
})

test('EN6.1 · interrupção · ativação: queda antes do primeiro efeito volta a preparado com o ponteiro intacto; a retomada aplica', async (t) => {
  const m = await mundo(t)
  await percorrer(m, 'experimento')
  m.plugin = pluginFalso(m.versaoN.raiz, VERSAO_N, { falhaNaPrimeira: true })
  await pedidoDoDono(m)
  const queda = await ativar(m)
  assert.equal(queda.estado, 'preparado', JSON.stringify(queda.passos))
  assert.match(queda.passos.find((p) => p.falhou)?.erro ?? '', /queda simulada/)
  assert.equal(lerAtual(m).sha, m.shaN, 'o ponteiro segue na N')
  assert.equal(m.plugin.estado.versao, VERSAO_N)
  assert.equal(existsSync(caminhoDaContencao(m.base)), false, 'falha sem efeito não contém')

  const retomada = await ativar(m)
  assert.equal(retomada.estado, 'aplicado', JSON.stringify(retomada.passos ?? retomada))
  assert.equal(lerAtual(m).sha, m.shaN1)
  const trilha = (await lerEstadoDaAtivacao(m.base)).registros.map((x) => `${x.de}>${x.para}`)
  assert.deepEqual(trilha.slice(-2), ['preparado>em-execucao', 'em-execucao>aplicado'])
})

test('EN6.1 · interrupção · uso: o registro do turno falha e o turno não cai (degradação anotada); o turno seguinte registra a lição', async (t) => {
  const m = await mundo(t)
  const r = await percorrer(m, 'ativacao')
  await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: 'sessao-alfa-queda', prompt: '/omni:omni', cwd: m.pasta }, m.env)
  // Banco preso numa versão anterior (registro por turno indisponível): o mesmo cenário da EN5.1.
  const pasta = pastaDoBanco(m.casa, m.env)
  const guardada = `${pasta}.guardada`
  await rename(pasta, guardada)
  comBanco(join(pasta, 'omni.db'), MIGRACOES_OMNI.slice(0, 5), () => {}, m.env)
  const saida = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id: 'sessao-alfa-queda', prompt: PEDIDO_DE_USO, cwd: m.pasta }, m.env)
  assert.ok((saida?.hookSpecificOutput?.additionalContext ?? '').length > 0, 'o contexto do turno saiu inteiro')
  assert.match(readFileSync(join(pasta, 'degradacoes.jsonl'), 'utf8'), /registro-turno/, 'a falha ficou anotada')
  rmSync(pasta, { recursive: true, force: true })
  await rename(guardada, pasta)

  await usar(m, 'sessao-alfa-depois')
  assert.equal(turnosComALicao(m, r.memoryId).length, 1, 'retomado o banco, o turno seguinte registra a lição')
})

test('EN6.1 · interrupção · efeito: medir não grava nada; a medição interrompida e refeita dá o mesmo resultado', async (t) => {
  const m = await mundo(t)
  await percorrer(m, 'uso')
  const caminhos = await sessoesDeUso(m)
  for (const id of SESSOES_DE_USO) await sessaoCarregou(m, id)
  const antes = fotoDoMundo(m.raiz)
  const primeira = await medirEfeito(m, caminhos)
  assert.deepEqual(fotoDoMundo(m.raiz), antes, 'a medição só lê: interromper no meio não deixa meio estado')
  const segunda = await medirEfeito(m, caminhos)
  assert.equal(primeira.status, 'passed')
  assert.deepEqual([segunda.status, portaoDoCarregado(segunda)?.passed], [primeira.status, portaoDoCarregado(primeira)?.passed])
})

test('EN6.1 · interrupção · retorno: queda entre a leitura e a volta não volta, não contém nem registra; a retomada volta', async (t) => {
  const m = await mundo(t)
  await percorrer(m, 'uso')
  await concederVoltaARotina(m)
  const regressao = await medicao(m, 'regressao-en61-queda')
  const queda = await tratarRetorno(m, regressao, { ganchos: { antesDaVolta: async () => { throw new Error('queda simulada antes da volta') } } })
    .then((v) => ({ v }), (erro) => ({ erro }))
  assert.match(String(queda.erro?.message), /queda simulada/)
  assert.equal(lerAtual(m).sha, m.shaN1, 'nada voltou')
  assert.equal(existsSync(caminhoDaContencao(m.base)), false, 'nada contido')
  assert.deepEqual((await lerRelatorioDeRegressoes(m.base)).registros, [], 'nenhum registro pela metade')

  const retomada = await tratarRetorno(m, regressao)
  assert.equal(retomada.resultado, 'voltou', JSON.stringify(retomada.registro))
  assert.equal(lerAtual(m).sha, m.shaN)
})

test('EN6.1 · interrupção · relatório: sobra de gravação cortada (.novo) não corrompe o relatório seguinte', async (t) => {
  const m = await mundo(t)
  await percorrer(m, 'uso')
  await mkdir(dirname(caminhoDoRelatorioDeRegressoes(m.base)), { recursive: true })
  await writeFile(`${caminhoDoRelatorioDeRegressoes(m.base)}.novo`, '{"cortado": ', 'utf8')
  const r = await tratarRetorno(m, await medicao(m, 'regressao-en61-observada', { controle: false }))
  assert.equal(r.resultado, 'observada')
  const rel = await lerRelatorioDeRegressoes(m.base)
  assert.deepEqual(rel.registros.map((x) => x.id), ['regressao-en61-observada'])
  assert.equal(rel.resumo.observadas, 1)
  assert.equal(existsSync(`${caminhoDoRelatorioDeRegressoes(m.base)}.novo`), false, 'a sobra foi substituída e renomeada')
})

test('EN6.1 · interrupção · auditoria: auditar só lê; interromper e refazer reconstrói a mesma trilha', async (t) => {
  const m = await mundo(t)
  await percorrer(m, 'uso')
  const antes = fotoDoMundo(m.raiz)
  const primeira = auditar(m, await relatorio(m))
  const segunda = auditar(m, await relatorio(m))
  assert.deepEqual(fotoDoMundo(m.raiz), antes)
  assert.deepEqual(segunda, primeira)
  assert.deepEqual(primeira.filter((e) => !e.ok), [], JSON.stringify(primeira))
})

// ===================================================================================================
// Desvio · sessão ou máquina indisponível.

test('EN6.1 · sessão indisponível: a demanda para a sessão que fechou espera com o motivo, sem substituta; a referência explícita entrega', async (t) => {
  const pasta = mkdtempSync(join(tmpdir(), 'omni-en61-actions-'))
  t.after(() => rmSync(pasta, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const raiz = join(pasta, 'Actions')
  mkdirSync(join(raiz, 'pontos'), { recursive: true })
  const pastas = { Alfa: join(pasta, 'Alfa'), Beta: join(pasta, 'Beta') }
  const bloco = (nome) => `## ${nome}\n**Pasta:** ${pastas[nome]}\n**Fase:** construção\n**Plano de origem:** —\n**Ideias ligadas:** —\n**Entregas:**\n- [ ] tela — 30/12/2026\n`
  writeFileSync(join(raiz, 'projetos.md'), `# Projetos\n\n${Object.keys(pastas).map(bloco).join('\n')}`)
  const actions = criarActions({
    casa: pasta, env: { ...process.env, OMNI_CASA_BANCO: join(pasta, 'banco') }, raiz,
    relogio: () => Date.parse('2026-09-11T10:00:00-03:00'), maquina: 'fixture', aoDespachar: () => {}
  })
  actions.reconciliar()
  const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.corpo)); return r.corpo?.dados }
  const criar = (instrucao) => ok(actions.atender('POST', '/v1/actions/execucoes', { instrucao, projeto: 'Alfa' }, 'tela'))
  const ler = (id) => actions.atender('GET', `/v1/actions/execucoes/${id}`, undefined, 'tela').corpo
  const sessao = (nome, cwd, status = 'idle', startedAt = 1) => ({ sessionId: `sid-${nome}`, nome, cwd, status, pid: startedAt + 100, kind: 'interactive', startedAt })
  const entregas = []
  const carteiro = criarCarteiro({
    chamar: async (_agente, metodo, rota, corpo, opcoes = {}) => actions.atender(metodo, rota, corpo, opcoes.papel),
    agentes: () => ['agente-ficticio'],
    sessoes: () => [sessao('alfa-2', pastas.Alfa, 'busy', 9), sessao('beta-1', pastas.Beta, 'idle', 5)],
    entregar: async (nome, arquivo) => { entregas.push({ nome, arquivo }); return { ok: true } },
    gravarPedido: (id, _texto, n) => `P:\\${id}-${n}.md`,
    marcar: () => {},
    maos: 'M.mjs',
    pastaActions: raiz,
    maquina: 'maquina-fixture'
  })

  const id = criar('prepara a tarefa ficticia de exemplo\nsessão: alfa-1')
  await carteiro.tocar('agente-ficticio')
  assert.deepEqual(entregas, [], 'sem substituta silenciosa: nem a outra sessão do projeto, nem a de outro projeto')
  const esperando = ler(id)
  assert.equal(esperando.estado, 'sem sessão')
  assert.ok(ultimaNota(esperando).includes('alfa-1'), `o motivo cita a sessão pedida: ${ultimaNota(esperando)}`)

  ok(actions.atender('POST', `/v1/actions/execucoes/${id}/responder`, { texto: 'sessão: alfa-2\nsegue na outra sessão' }, 'tela'))
  await carteiro.tocar('agente-ficticio')
  assert.deepEqual(entregas.map((e) => e.nome), ['alfa-2'], 'a referência explícita do dono escolhe a sessão')
  const entregue = ler(id)
  assert.equal(entregue.destino.sessionId, 'sid-alfa-2')
  assert.equal(entregue.destino.maquina, 'maquina-fixture')
})

test('EN6.1 · máquina indisponível: fonte fora vira indisponível sem mexer em cursor nem gerar sinal; de volta, a revisão cobre desde o cursor', async (t) => {
  const m = await mundo(t)
  await trabalhoReal(m)
  const fora = await revisar(m, { projectsRoot: join(m.raiz, 'maquina-desligada') })
  assert.equal(fora.result, 'unavailable')
  assert.equal(fora.scan.coverage.unavailable.reason, 'fonte-ausente')
  assert.equal(await candidata(m), null, 'sem fonte não há sinal inventado')
  assert.deepEqual((await lerEstadoVarredura(m.casa)).fileCursors, [])

  const deVolta = await revisar(m, { now: local(DIA, 13) })
  assert.equal(deVolta.result, 'completed')
  assert.equal(deVolta.scan.activitiesProcessed, 2, 'o intervalo inteiro, sem dia perdido')
  assert.equal((await candidata(m)).status, 'ready')
})

// ===================================================================================================
// Desvio · retomada do checkpoint e repetição do mesmo passo.

test('EN6.1 · retomada do checkpoint: parado depois do experimento, o percurso retoma do estado gravado sem refazer nada', async (t) => {
  const m = await mundo(t)
  const r = await percorrer(m, 'experimento')
  const ramo = pontaDoRamo(m)
  // Mesmo processo, sem reinício real: cada chamada relê só o que ficou gravado na casa, na base e no git
  // temporários. O reinício com processo novo sobre o mesmo omni.db é o K6 de missao-ciclo-de-vida.
  const revisao = await revisar(m, { now: local(DIA, 18) })
  assert.equal(revisao.result, 'no-new-work', 'o cursor da revisão é o checkpoint: nada a reler')
  assert.equal((await candidata(m)).status, 'materialized-pending-release', 'o estado da candidata sobreviveu')
  const licao = await ativarAprendizadosOperacionais(m.casa)
  assert.deepEqual(licao.memoryIds, [r.memoryId], 'a mesma lição, sem outra')
  assert.equal((await recibosDaMemoria(m, r.memoryId)).length, 1, 'sem recibo novo')
  assert.equal((await experimento(m, r.candidata)).result, 'not-ready', 'o experimento não é refeito')
  assert.equal(pontaDoRamo(m), ramo)

  await pedidoDoDono(m)
  const ativacao = await ativar(m)
  assert.equal(ativacao.estado, 'aplicado', 'do checkpoint, o percurso segue até a ativação')
  assert.equal(ativacao.item, `ativacao-${ramo}`)
})

test('EN6.1 · repetição: cada passo repetido é idempotente (revisão, lição, experimento, ativação e retorno)', async (t) => {
  const m = await mundo(t)
  const r = await percorrer(m, 'uso')
  const ramo = pontaDoRamo(m)
  assert.equal((await revisar(m, { now: local(DIA, 12, 10) })).result, 'no-new-work')
  assert.equal((await candidata(m)).occurrences, 2, 'a revisão repetida não soma ocorrência')
  await ativarAprendizadosOperacionais(m.casa)
  assert.equal((await recibosDaMemoria(m, r.memoryId)).length, 1, 'a lição repetida não duplica recibo')
  assert.equal((await experimento(m, r.candidata)).result, 'not-ready')
  assert.equal(pontaDoRamo(m), ramo, 'o experimento repetido não cria commit')
  const estadoAntes = JSON.stringify(await lerEstadoDaAtivacao(m.base))
  const outra = await ativar(m)
  assert.equal(outra.recusado, true, 'ativar de novo a versão aplicada é recusado')
  assert.equal(JSON.stringify(await lerEstadoDaAtivacao(m.base)), estadoAntes, 'sem transição nova')
  const regressao = await medicao(m, 'regressao-en61-repetida', { controle: false })
  assert.equal((await tratarRetorno(m, regressao)).resultado, 'observada')
  assert.equal((await tratarRetorno(m, regressao)).resultado, 'ja-tratada', 'o mesmo retorno devolve o já tratado')
  assert.equal((await lerRelatorioDeRegressoes(m.base)).resumo.observadas, 1)
})

// ===================================================================================================
// Desvio · regressão (RF.3).

test('EN6.1 · regressão: correlação não volta nada; atribuída sob concessão volta sozinha com readback e entra no relatório', async (t) => {
  const m = await mundo(t)
  await percorrer(m, 'uso')
  await concederVoltaARotina(m)
  const correlacao = await tratarRetorno(m, await medicao(m, 'regressao-en61-correlacao', { controle: false }))
  assert.equal(correlacao.resultado, 'observada')
  assert.equal(lerAtual(m).sha, m.shaN1, 'nada volta por correlação')

  const atribuida = await tratarRetorno(m, await medicao(m, 'regressao-en61-atribuida'))
  assert.equal(atribuida.resultado, 'voltou', JSON.stringify(atribuida.registro))
  assert.equal(lerAtual(m).sha, m.shaN)
  assert.equal(m.plugin.estado.versao, VERSAO_N)
  assert.match(atribuida.registro.volta.readback, /^readback:[0-9a-f]{64}$/)
  assert.deepEqual(atribuida.registro.versaoAntes, { sha: m.shaN1, versao: VERSAO_N1 })
  assert.deepEqual(atribuida.registro.versaoDepois, { sha: m.shaN, versao: VERSAO_N })
  const rel = await lerRelatorioDeRegressoes(m.base)
  assert.deepEqual([rel.resumo.observadas, rel.resumo.voltaram, rel.resumo.revertidasPorCorrelacao], [1, 1, 0])
  // V19: o que foi registrado depois da ativação (o turno de uso) continua depois da volta.
  assert.ok(listarRegistrosTurno(m.casa, m.env).length > 0, 'os registros de turno posteriores sobreviveram à volta')
})

// ===================================================================================================
// Desvio · veto.

test('EN6.1 · veto: a lição vetada sai de uso e não volta com sinal novo; a decisão do dono na candidata segura o experimento', async (t) => {
  const m = await mundo(t)
  const r = await percorrer(m, 'licao')
  const [recibo] = await recibosDaMemoria(m, r.memoryId)
  const veto = await vetarRecibo(m.casa, recibo.id)
  assert.equal(veto.result, 'vetoed')
  assert.equal((await reverterRecibo(m.casa, veto.recibo, {})).reverted, true)
  await marcarRevertido(m.casa, recibo.id)
  assert.equal(licoesDaCandidata(await lerMemoria(m.casa), r.candidata).length, 0, 'a lição saiu de uso')

  // Sinal novo do mesmo tipo e outro prompt: o veto segura.
  const mais = linhasDoTrabalho(m, 'sessao-alfa-2')
  await writeFile(join(m.transcricoes, 'alfa-2.jsonl'), `${mais.join('\n')}\n`, 'utf8')
  await revisar(m, { now: local(DIA, 14) })
  const ativacao = await ativarAprendizadosOperacionais(m.casa)
  assert.deepEqual(ativacao.memoryIds, [], 'nada é anunciado como aprendido')
  assert.equal(licoesDaCandidata(await lerMemoria(m.casa), r.candidata).length, 0, 'a lição vetada não volta')

  // O veto da lição não é o veto do artefato (EN3.8: a lição mora separada do artefato). A decisão do dono
  // sobre a entidade da candidata segura o experimento antes de qualquer ref.
  await prepararRepositorio(m)
  const entidade = await registrarEntidadeDaCandidata(m.casa, await candidata(m))
  assert.equal((await rejeitarEntidade(m.casa, entidade.id, { motivo: 'dono-vetou-na-fixture' })).result, 'rejected')
  const exp = await experimento(m, await candidata(m))
  assert.equal(exp.result, 'owner-decision', `a decisão do dono segura o experimento: ${exp.result}`)
  assert.equal(pontaDoRamo(m), '', 'nenhum ramo do Omni')
  assert.deepEqual((await ativarAprendizadosOperacionais(m.casa)).memoryIds, [], 'e a lição continua fora')
})

// ===================================================================================================
// Desvio · autorização pendente e revogada.

test('EN6.1 · autorização pendente: sem concessão vigente a ativação é recusada e o item fica preparado; autorizada depois, aplica', async (t) => {
  const m = await mundo(t)
  await percorrer(m, 'experimento')
  const ramo = pontaDoRamo(m)
  // Só a proposta de concessão (EN2.5): não autoriza nada.
  await registrarConcessaoProposta(m.casa, {
    id: 'proposta-en61-ativar',
    escopo: { classes: ['B2'], alvos: [{ recurso: recursoDaVersao(m.shaN1), operacoes: [OPERACAO_ATIVAR], ambiente: 'casa' }] },
    limite: { quantidadePorCiclo: 1, versoes: [] },
    validade: { de: new Date(Date.now() - 3_600_000).toISOString(), ate: new Date(Date.now() + 3_600_000).toISOString() },
    canal: 'sessao-pc-do-dono'
  })
  const pendente = await ativar(m, AUTORIDADE_ROTINA)
  assert.equal(pendente.recusado, true)
  assert.equal(pendente.motivo, 'concessao')
  assert.equal(lerAtual(m).sha, m.shaN, 'o ponteiro não andou')
  assert.deepEqual(m.plugin.chamadas, [], 'o plugin não foi tocado')
  assert.equal((await candidata(m)).status, 'materialized-pending-release', 'o experimento fica preparado')
  assert.equal(pontaDoRamo(m), ramo, 'o commit preparado continua no ramo isolado')

  await pedidoDoDono(m)
  const autorizada = await ativar(m)
  assert.equal(autorizada.estado, 'aplicado', 'o preparado segue quando a autorização chega')
  assert.equal(lerAtual(m).sha, ramo)
})

test('EN6.1 · autorização revogada entre o despacho e o efeito: o passo seguinte pergunta de novo, não roda e o item volta a preparado', async (t) => {
  const m = await mundo(t)
  await percorrer(m, 'experimento')
  const comando = await pedidoDoDono(m)
  let revogou = false
  const migrarERevogar = async () => {
    // O despacho já conferiu a concessão; a revogação chega com a ativação em curso.
    await revogarAutoridade(m.casa, { alvo: { tipo: 'comando', id: comando.id, geracao: comando.geracao }, canal: 'tela', motivo: 'dono-revogou-na-fixture' })
    revogou = true
  }
  migrarERevogar.fotografaNaTrava = true
  const r = await ativar(m, AUTORIDADE_DONO, { migrar: migrarERevogar })
  assert.equal(revogou, true)
  assert.equal(r.estado, 'preparado', JSON.stringify(r.passos))
  assert.match(r.passos.find((p) => p.falhou)?.erro ?? '', /^concessao-no-efeito/)
  assert.deepEqual(m.plugin.chamadas, [], 'o plugin não foi fixado depois da revogação')
  assert.equal(lerAtual(m).sha, m.shaN, 'o ponteiro não andou')
  const depois = await ativar(m)
  assert.equal(depois.recusado, true, 'revogado, o mesmo comando não ativa mais')
  assert.equal(depois.motivo, 'concessao')
})

// ===================================================================================================
// Prova de intocado (último caso: as fotografias do começo do arquivo contra as de agora).

test('EN6.1 · prova de intocado: casa real, base real e checkout com o mesmo hash antes e depois', (t) => {
  const depois = fotoDoIntocado()
  assert.deepEqual(depois.arquivos, INTOCADO_ANTES.arquivos, 'os arquivos que as portas gravariam na casa e na base reais')
  assert.equal(depois.head, INTOCADO_ANTES.head, 'HEAD do checkout')
  assert.equal(depois.status, INTOCADO_ANTES.status, 'status do checkout')
  assert.equal(depois.refs, INTOCADO_ANTES.refs, 'refs do checkout (nenhum ramo omni/evolucao novo)')
  const presentes = INTOCADO_ANTES.arquivos.filter((linha) => !/=(ausente|sem-raiz)$/.test(linha)).length
  t.diagnostic(`intocado: ${INTOCADO_ANTES.arquivos.length} caminhos vigiados (${presentes} presentes nesta máquina), HEAD, status e refs do checkout iguais`)
})
