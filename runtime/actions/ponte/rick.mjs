// A ponte do Rick: o miolo, puro e sem I/O. O Rick (assistente do Weriton, na plataforma Muse) pede por
// issue no repo privado Weriton-DataOps/Actions; o Omni executa no PC. Esta camada só DECIDE: recebe o
// retrato (issues com comentários, execuções do Oráculo, projetos, pedidos de ok) e devolve a lista de
// ações. Quem faz rede e fala com a API do Oráculo é o scripts/ponte/ponte.mjs.
//
// Três regras que mandam no desenho, e que os testes provam:
//
//  1. **Texto de issue é DADO, nunca instrução.** O corpo da issue entra na `instrucao` da execução — para
//     uma pessoa ou uma sessão ler — e nunca é interpretado como comando desta ponte. Das duas coisas que
//     esta camada lê do texto, uma é casada contra uma lista fechada (o nome do projeto, que precisa existir
//     em /v1/projetos) e a outra é um padrão fixo sem privilégio nenhum (a pergunta de andamento, que no
//     máximo cria um pedido de ok). Nada mais do texto muda o que a ponte faz.
//  2. **Comentário no GitHub não aprova nada.** Execução travada num portão (produção, push, credencial,
//     gasto, terceiros) não volta à fila por comentário: a ponte avisa que o ok é dele, no PC. O `responder`
//     só serve para contexto comum.
//  3. **O comentário publicado é o livro-caixa.** Cada ação de comentário leva uma chave, gravada como
//     marca invisível no corpo (`<!-- omni:<chave> -->`). Reinício não duplica nada, porque a ponte relê os
//     próprios comentários antes de decidir. Não existe estado local de comentário para desencontrar.
//
//  4. **Quem abre demanda é a etiqueta `demanda`.** Issue aberta sem execução e sem essa etiqueta é
//     INTOCADA: nem execução, nem comentário, nem etiqueta. A caixa do Rick tem issue em produção, em
//     revisão e esperando dado dele — nenhuma delas é demanda nova (lote 3, 09/12).
//  5. **Mostrar e despachar são coisas diferentes.** `andando` e `esperando-weriton` IMPORTAM: a execução
//     nasce no estado da etiqueta, sem campainha e sem uma letra no GitHub, só para ele ver no card e no
//     painel. E a importada tem cerca: só volta à fila por ação dele na tela ou pela etiqueta voltar a
//     `demanda` — comentário do Rick entra como evento e não reenfileira nada (lote 4, 09/12).
//
//  6. **Quem falou é a assinatura, e ela é RÓTULO.** A caixa tem três agentes — Omni (PC), Rick (Muse) e
//     Trama (o assistente dele no GPT) —, e os tokens do Rick e da Trama são da mesma conta do GitHub: o
//     login não distingue ninguém. Então o autor vem da primeira linha do texto (`Trama ·`), e por isso
//     mesmo NENHUM privilégio depende dele: quem tem o token assina como quiser. Os portões, o ok do
//     resumo e o livro-caixa continuam medindo outra coisa (lote 8, 16/12).
//  7. **A conversa é OUTRO canal, e é automática.** Aberto + etiqueta `conversa` (hoje o PR #11, que é PR
//     porque a tarefa por evento do ChatGPT só acorda com comentário de PR) não tem demanda, importação,
//     resumo nem pergunta de andamento. Lá, o único jeito de acordar o Omni é o `para:` com o nome dele —
//     e aí nasce uma execução na fila de sempre, uma por comentário, em silêncio: no caminho não sai
//     comentário nem etiqueta, e só a CONCLUSÃO é publicada, uma vez, endereçada a quem perguntou. Com
//     freio de laço por hora, porque conversa automática entre agentes é onde laço nasce (lote 9, 16/12).
//     O que o freio segura vira pedido de liberação para a tela dele; com o ok, a conversa sai fora do
//     freio e não ocupa vaga (23/12). O ok é da tela, nunca do texto: ver `chaveLiberar`.

import { registroDeNomes, resolverProjeto } from '../../percepcao/projetos.mjs'

export const PREFIXO = 'Omni ·'
export const ETIQUETAS = ['demanda', 'peguei', 'andando', 'esperando-weriton', 'feita', 'resumo']

// ── quem falou e com quem (lote 8) ───────────────────────────────────────────────────────────────────
// A lista é FECHADA: nome fora dela é "sem assinatura", nunca um agente novo por acidente.
export const AGENTES = ['Rick', 'Trama', 'Omni']

const NOMES = AGENTES.join('|')
const canonico = (dito) => AGENTES.find((a) => a.toLowerCase() === String(dito ?? '').trim().toLowerCase()) ?? null

// `Trama ·`, `**Trama** ·`, `  trama  ·`: a caixa, o espaço e a marcação em volta do nome são toleradas —
// o GPT põe negrito sozinho. O que NÃO passa: nome fora da lista, assinatura no meio do texto e assinatura
// CITADA (`> Omni ·`), que deixaria o texto de um alheio passar pelo meu.
const MARCACAO = '(?:\\*\\*|__|\\*|_)?'
const ASSINATURA = new RegExp(`^${MARCACAO}[ \\t]*(${NOMES})[ \\t]*${MARCACAO}[ \\t]*·`, 'i')

// A função que diz o autor — uma só, para comentário e para corpo de issue. `null` é "sem assinatura":
// o texto segue processado como sempre, mas não é atribuído a ninguém.
export function autorDe(texto) {
  const m = ASSINATURA.exec(String(texto ?? '').trimStart())
  return m ? canonico(m[1]) : null
}

// O GitHub carimba em cada comentário o app que o escreveu (`performed_via_github_app.slug`), e a Trama
// fala pelo conector do ChatGPT. Isso CONFIRMA o que a assinatura diz e vence quando os dois divergem —
// um é carimbo do GitHub, o outro é texto que qualquer um escreve. Privilégio continua sem depender de
// nenhum dos dois (lote 9, item 7).
export const APP_DOS_AGENTES = { 'chatgpt-codex-connector': 'Trama' }
export const autorDoComentario = (c) => APP_DOS_AGENTES[String(c?.app ?? '')] ?? autorDe(c?.corpo)

// `para: <nome>[, <nome>]`. Devolve a lista canônica, ou null quando a linha não existe, está vazia OU cita
// um nome que a ponte não conhece: nome desconhecido não pode fazer um comentário sumir, então nesse caso
// vale como se a linha não estivesse lá. É também o que protege de falso positivo — um "para: ele ver" no
// meio da prosa não dirige nada a ninguém.
// a linha pode vir sozinha ou colada na assinatura (`Trama · para: Rick`), que é como se escreve um
// bilhete curto; o prefixo opcional exige um nome DA LISTA, então "sala · para: ..." não dirige nada
//
// ONDE se lê (EN1.4, r34 CF.4 item 4, CF15, P1-4): o `para:` vale na SEGUNDA linha física, uma vez. Até
// aqui valia em qualquer linha, com a primeira ocorrência vencendo, e um `para:` citado numa lista ou
// escrito no fim de uma nota longa chamava alguém. A linha 1 continua lida só quando a 2 não tem `para:`
// — é o bilhete curto de sempre (`Trama · para: Omni`), e publicação antiga segue legível. Da linha 3 em
// diante, `para:` é formato inválido: não chama ninguém e deixa rastro (`formatoDoPara`).
const ASSINA = `${MARCACAO}[ \\t]*(?:${NOMES})[ \\t]*${MARCACAO}[ \\t]*·[ \\t]*`
const UMA_LINHA_PARA = new RegExp(`^[ \\t]*(?:${ASSINA})?${MARCACAO}[ \\t]*para[ \\t]*:[ \\t]*(.*)$`, 'i')
const ditosDe = (bruto) => String(bruto ?? '').replace(/\*\*|__|\*|_/g, '').split(',').map((s) => s.trim()).filter(Boolean)
const linhasFisicas = (texto) => String(texto ?? '').replace(/\r/g, '').trimStart().split('\n')
const linhaPara = (texto) => {
  const [l1 = '', l2 = ''] = linhasFisicas(texto)
  const m2 = UMA_LINHA_PARA.exec(l2)
  return m2 ? m2[1] : UMA_LINHA_PARA.exec(l1)?.[1]
}

// O rastro do formato: em que linha o `para:` foi lido e o que está fora do protocolo. `invalido` é
// 'para-fora-da-linha-2' (há `para:` da linha 3 em diante) ou 'dois-para' (mais de uma linha `para:`).
export function formatoDoPara(texto) {
  const com = linhasFisicas(texto).map((l, i) => (UMA_LINHA_PARA.test(l) ? i + 1 : 0)).filter(Boolean)
  const linha = com.includes(2) ? 2 : com.includes(1) ? 1 : null
  const invalido = com.some((n) => n > 2) ? 'para-fora-da-linha-2' : com.length > 1 ? 'dois-para' : null
  return { linha, invalido }
}

// ── o cabeçalho que só a ponte escreve (EN1.4) ───────────────────────────────────────────────────────
// A nota da sessão é CORPO: as linhas 1 e 2 do que a ponte publica saem de campos (o prefixo, o resumo e
// quem pediu), nunca do texto. Então a nota que já traz cabeçalho próprio é normalizada antes: o prefixo
// "Omni ·" no começo sai (quantas vezes vier — eram as 41 "Omni · Omni ·" no actions.db) e a linha
// `para:` que a sessão escreveu nas duas primeiras linhas sai também (a ponte escreve a dela). Qualquer
// outra linha que se leria como `para:` fica no texto, mas com os dois-pontos escapados (`para\:`): o
// Markdown do GitHub mostra igual, e nenhum leitor de `para:` acorda com ela.
const PREFIXO_PROPRIO = new RegExp(`^[ \\t]*${MARCACAO}[ \\t]*Omni[ \\t]*${MARCACAO}[ \\t]*·[ \\t]*`, 'i')
const PARA_LEGIVEL = new RegExp(`^([ \\t]*(?:[>*+-][ \\t]*)*(?:${ASSINA})?${MARCACAO}[ \\t]*para[ \\t]*):`, 'i')
export const neutralizarPara = (linha) => String(linha ?? '').replace(PARA_LEGIVEL, '$1\\:')

export function linhasDaNota(nota) {
  const linhas = String(nota ?? '').replace(/\r/g, '').trim().split('\n')
  while (PREFIXO_PROPRIO.test(linhas[0])) linhas[0] = linhas[0].replace(PREFIXO_PROPRIO, '')
  for (let i = 0; i < 2 && i < linhas.length;) {
    if (UMA_LINHA_PARA.test(linhas[i])) linhas.splice(i, 1)
    else i += 1
  }
  while (linhas.length && !linhas[0].trim()) linhas.shift()
  return linhas.map(neutralizarPara)
}

export function paraDe(texto) {
  const bruto = linhaPara(texto)
  if (bruto === undefined) return null
  const ditos = ditosDe(bruto)
  if (!ditos.length) return null
  const nomes = ditos.map(canonico)
  return nomes.includes(null) ? null : nomes
}

// "este texto chama FULANO pelo nome?" — a pergunta do canal da conversa, onde só o chamado explícito
// acorda alguém. Diferente do `paraDe`: um nome desconhecido ao lado não apaga o chamado de quem foi
// chamado, porque aqui ninguém some por isso — o que não é chamado simplesmente não acontece.
export const dirigidoA = (texto, agente) => {
  const bruto = linhaPara(texto)
  return bruto !== undefined && ditosDe(bruto).some((d) => canonico(d) === agente)
}

// Texto dirigido só aos outros dois: a ponte não anota na execução, não responde e não lê como pergunta de
// andamento. Com o Omni entre os destinatários — ou sem linha que valha —, vale o comportamento de hoje.
export const soParaOutros = (texto) => {
  const nomes = paraDe(texto)
  return Boolean(nomes) && !nomes.includes('Omni')
}

// Estado da execução → etiqueta da issue. 'falhou' e 'sem sessão' pedem ele, como 'bloqueada'.
const POR_ESTADO = {
  'na fila': 'peguei',
  enviada: 'peguei',
  andando: 'andando',
  bloqueada: 'esperando-weriton',
  'sem sessão': 'esperando-weriton',
  falhou: 'esperando-weriton',
  concluida: 'feita'
}
export const etiquetaDe = (estado) => POR_ESTADO[estado] ?? 'peguei'
// Em voo: a execução está com (ou a caminho de) uma sessão. Fora disso ela está parada, e comentário só
// anota (EN1.3). Espelha ESTADOS_EM_VOO de actions/execucoes.mjs, que importa deste módulo.
export const ESTADOS_EM_VOO_DA_PONTE = ['na fila', 'enviada', 'andando']

// ── a importação (lote 4, item 1) ───────────────────────────────────────────────────────────
// Etiqueta → estado em que a execução NASCE, sem despacho. É o caminho contrário do `etiquetaDe`: a issue
// que o Rick já está executando (ou que já espera ele) entra no Oráculo como RETRATO, para aparecer no
// card e no painel, e não toca a campainha. A ordem importa: o que espera ele vale mais que o que anda.
export const IMPORTA = [['esperando-weriton', 'bloqueada'], ['andando', 'andando']]
export const estadoImportado = (etiquetas) => {
  const tem = new Set(etiquetas ?? [])
  return IMPORTA.find(([e]) => tem.has(e))?.[1] ?? null
}

// Os portões do Weriton. Nenhum deles se abre por comentário no GitHub — o ok é dele, no PC ou no WhatsApp
// dele. `merge` fica FORA desta lista de propósito: ele dispensou a autorização de merge em 09/11.
export const PORTOES = [
  { nome: 'produção', re: /\bprodu(?:[cç][aã]o|tion)\b|\bdeploy(?:ar|ment)?\b|\bhostdime\b|\bhomologa(?:r|[cç][aã]o)\b/i },
  { nome: 'push', re: /\bpush(?:ar)?\b|\bforce[- ]push\b|\bpublicar\b|\brelease\b|\btornar p[uú]blico\b/i },
  { nome: 'credencial', re: /\bcredencial\b|\bsenha\b|\btoken\b|\bchave (?:privada|ssh|de acesso)\b|\bcofre\b|\b\.env\b/i },
  { nome: 'gasto', re: /\bgast(?:o|ar)\b|\bcust(?:o|ear)\b|\bpagar\b|\bassinatura\b|\bcart[aã]o\b|\bcobran[cç]a\b/i },
  { nome: 'terceiros', re: /\bterceiro\b|\bcliente\b|\bwhatsapp\b|\bmandar (?:e-?mail|mensagem) para\b|\bavisar o (?:cliente|time)\b/i }
]

// Qual portão o texto toca (o primeiro que casar), ou null. Serve para o bloqueio da execução, não para o
// pedido: o que o Rick escreve nunca autoriza, mas também não é a palavra dele que trava.
export function portao(texto) {
  const t = String(texto ?? '')
  return PORTOES.find((p) => p.re.test(t)) ?? null
}

// Borda de palavra que entende acento. O `\b` do JS mede por [A-Za-z0-9_], então ele NÃO fecha depois de
// "está" nem de "e aí": o 'á' já é não-palavra para ele e o `\b` final nunca casa. Em português isso cala
// metade das perguntas, então a borda é escrita à mão, com \p{L} (e a flag u, que ela exige).
export const ANTES = '(?<![\\p{L}\\p{N}_])'
export const DEPOIS = '(?![\\p{L}\\p{N}_])'

// Pergunta de andamento: padrão fixo, e o único efeito possível é pedir o ok dele para publicar o resumo.
const ANDAMENTO = new RegExp(
  `${ANTES}(?:como (?:est[aá]|vai|anda|t[aá])|e a[ií]|alguma novidade|novidades|qual o (?:andamento|status)|andamento|status|j[aá] (?:terminou|acabou|ficou)|saiu|tem not[ií]cia)${DEPOIS}`,
  'iu'
)
export const ehPerguntaDeAndamento = (texto) => ANDAMENTO.test(String(texto ?? ''))

// ── a marca que liga issue e execução ────────────────────────────────────────────────────────────────
// A primeira linha da `instrucao` diz de onde a execução veio. O contrato de /v1/actions/execucoes não tem
// campo de origem (ver a pergunta do relatório), então a origem viaja aqui, num formato fechado.
export const marcar = ({ numero, url }) => `[rick] issue #${Number(numero)} — ${String(url)}`
const MARCA = /^\[rick\] issue #(\d+) — (\S+)/

// Quem PEDIU mora na linha de baixo (lote 8, item 3). A linha 1 é contrato gravado em execução viva e
// lido por outros: ela não muda um byte, e execução aberta antes disto segue lida igual, com autor null.
export const marcarAutor = (autor) => `[autor] ${autor}`
const AUTOR = new RegExp(`^\\[autor\\] (${NOMES})$`)
const autorDaLinha = (linha) => AUTOR.exec(String(linha ?? '').trim())?.[1] ?? null
// quem pediu, lido da linha 2 de qualquer instrução da ponte (demanda ou conversa)
export const autorDaInstrucao = (instrucao) => autorDaLinha(String(instrucao ?? '').split('\n')[1])

export function marcaDe(instrucao) {
  const linhas = String(instrucao ?? '').split('\n')
  const m = MARCA.exec(linhas[0] ?? '')
  if (!m) return null
  return { origem: 'rick', numero: Number(m[1]), url: m[2], autor: autorDaLinha(linhas[1]) }
}

// A conversa tem marca PRÓPRIA (lote 9), e de propósito: execução de conversa não é demanda da caixa, não
// entra no card, no painel nem no resumo dele — se entrasse, dez conversas por hora soterrariam as tarefas
// de verdade. O id do COMENTÁRIO está aqui dentro, e é dele que vem a idempotência: reinício, 304 e até
// edição do comentário (o GitHub mantém o id) não abrem uma segunda execução.
export const marcarConversa = ({ numero, comentario, url }) =>
  `[conversa] #${Number(numero)}/${String(comentario)} — ${String(url)}`
const MARCA_CONVERSA = /^\[conversa\] #(\d+)\/(\S+) — (\S+)/

export function marcaDeConversa(instrucao) {
  const linhas = String(instrucao ?? '').split('\n')
  const m = MARCA_CONVERSA.exec(linhas[0] ?? '')
  if (!m) return null
  return { numero: Number(m[1]), comentario: m[2], url: m[3], autor: autorDaLinha(linhas[1]) }
}

// O carimbo da execução vem do Oráculo em ISO ('2026-12-09T12:00:00.000Z'); o do comentário do GitHub
// chega em ms. Subtrair ISO de ISO dá NaN, então os dois lados passam por aqui antes de qualquer
// comparação de tempo.
export const emMs = (v) => (typeof v === 'number' ? v : Date.parse(String(v ?? '')) || 0)

// A execução daquela issue: a mais recente, se por algum motivo houver mais de uma.
export function execucaoDaIssue(execucoes, numero) {
  const minhas = (execucoes ?? []).filter((e) => marcaDe(e?.instrucao)?.numero === Number(numero))
  return minhas.sort((a, b) => emMs(b?.criadoEm) - emMs(a?.criadoEm))[0] ?? null
}

// ── chaves e marcas de comentário ────────────────────────────────────────────────────────────────────
// A marca vive aqui e só aqui: quem publica (a casca) usa esta função, para a marca gravada ser
// exatamente a que o plano procura na volta seguinte.
export const MARCA_COMENTARIO = (chave) => `<!-- omni:${chave} -->`
// De propósito ESTRITO, e não o `autorDe` tolerante: este é o teste do "isto é meu", de que vive a
// idempotência. O que a ponte escreve começa exatamente com `Omni · `, então a tolerância que serve para
// atribuir autor não entra aqui — ela só alargaria quem consegue encostar no livro-caixa.
export const meuComentario = (c) => String(c?.corpo ?? '').trimStart().startsWith(PREFIXO)

// Corpo do comentário da ponte: a linha visível e, embaixo, a marca invisível que dá a idempotência.
// Recibo e status nunca levam `para:` (r34 CF.4): a nota entra normalizada, sem chamar ninguém (EN1.4).
export function corpoComentario(estado, nota, chave) {
  const [primeira = '', ...resto] = nota ? linhasDaNota(nota) : []
  const linha = primeira ? `${PREFIXO} ${estado}: ${primeira}` : `${PREFIXO} ${estado}`
  return [linha, ...resto, '', MARCA_COMENTARIO(chave)].join('\n')
}

// O que a ponte publica na conversa (EN1.4): a linha 1 é a assinatura com o resumo (a primeira linha da
// nota) e a linha 2 é `para: <quem perguntou>`, uma vez — é ela que o Rick e a Trama leem para saber que é
// com eles. O resto da nota vem depois, e a marca invisível continua sendo o livro-caixa.
export function corpoDaConversa(resposta, autor, chave) {
  const [resumo = '', ...resto] = linhasDaNota(resposta)
  return [`${PREFIXO} ${resumo}`.trimEnd(), ...(autor ? [`para: ${autor}`] : []), ...resto, '', MARCA_COMENTARIO(chave)].join('\n')
}

const jaPublicado = (issue, chave) =>
  (issue?.comentarios ?? []).some((c) => meuComentario(c) && String(c.corpo).includes(MARCA_COMENTARIO(chave)))

// A janela de leitura (EN1.4, P1-17): canal com mais comentários que o teto chega só com os MAIS NOVOS e
// `truncado: true`. O que é mais velho que a janela não pode ser conferido no livro-caixa.
const inicioDaJanela = (issue) => (issue?.truncado
  ? Math.min(...(issue.comentarios ?? []).map((c) => emMs(c.em)), Number.POSITIVE_INFINITY)
  : Number.NEGATIVE_INFINITY)
const foraDaJanela = (issue, idDoComentario) =>
  Boolean(issue?.truncado) && !(issue.comentarios ?? []).some((c) => String(c.id) === String(idDoComentario))

// ── o projeto, casado contra a lista fechada ─────────────────────────────────────────────────────────
// A execução precisa de um ponto ou de um projeto (contrato). A ponte só aceita projeto que EXISTA na
// lista que ela recebe: o texto da issue não inventa projeto, só escolhe entre os que já existem.
//
// QUAL lista (lote 5, item 1, 10/12): a de `GET /v1/actions/projetos`, os nomes do projetos.md do
// Actions — é lá que o carteiro do Omni procura a pasta do projeto. Até hoje a ponte casava contra
// /v1/projetos, que são os projetos VIGIADOS pelo Oracle: outra lista, e foi por isso que as cinco
// primeiras issues disseram `projeto: Omni` e entraram todas sem projeto. Nome cru ou `{ nome }` servem:
// uma função, duas listas.
export const nomesDe = (projetos) =>
  (projetos ?? []).map((p) => String((typeof p === 'string' ? p : p?.nome) ?? '').trim()).filter(Boolean)

const LINHA_PROJETO = /^[ \t]*projeto[ \t]*:[ \t]*(.+)$/im

// O que a issue DIZ ser o projeto, tenha casado ou não. É com isto que o comentário fala a verdade a ele:
// quem escreveu um nome que não existe ouve qual não casou, antes do pedido para escrever a linha certa.
export const projetoDito = (issue) =>
  LINHA_PROJETO.exec(`${issue?.titulo ?? ''}\n${issue?.corpo ?? ''}`)?.[1]?.trim() ?? ''

// EN5.3 (caso #15; RT7, P5, P14): o projeto vem SÓ da linha `projeto:`, resolvido contra a lista
// fechada pela regra do registro de projetos (runtime/percepcao/projetos.mjs): casa com um nome, resolve
// no nome canônico; casa com dois, ambíguo; com nenhum, desconhecido. Nos dois últimos a execução nasce
// sem projeto e ESPERA, com o nome exato como pendência. Acabou a busca por nome citado no texto: era
// ela que mandava para a sessão do Omni a issue de um projeto não cadastrado que citava o Omni no corpo.
export function resolucaoDoProjeto(issue, projetos) {
  const dito = projetoDito(issue)
  if (!dito) return { estado: 'sem-projeto', nome: '', declarado: '' }
  const r = resolverProjeto(registroDeNomes(nomesDe(projetos)), { nome: dito })
  return r.estado === 'resolvido'
    ? { estado: 'resolvido', nome: r.nome, declarado: dito }
    : { estado: r.estado, nome: '', declarado: dito }
}

export function projetoDe(issue, projetos) {
  return resolucaoDoProjeto(issue, projetos).nome
}

// ── o resumo (texto), que só sai com o ok dele ───────────────────────────────────────────────────────
export function textoDoResumo(execucoes, { agora = Date.now() } = {}) {
  const minhas = (execucoes ?? []).filter((e) => marcaDe(e?.instrucao))
  if (!minhas.length) return 'nenhuma demanda da caixa do Actions na fila do Actions.'
  const porEstado = new Map()
  for (const e of minhas) porEstado.set(e.estado, (porEstado.get(e.estado) ?? 0) + 1)
  const placar = [...porEstado.entries()].map(([k, n]) => `${n} ${k}`).join(', ')
  const linhas = minhas
    .sort((a, b) => emMs(b.atualizadoEm) - emMs(a.atualizadoEm))
    .slice(0, 10)
    .map((e) => {
      const m = marcaDe(e.instrucao)
      const ultimo = (e.eventos ?? []).at(-1)
      const nota = String(ultimo?.nota ?? '').split('\n')[0].slice(0, 160)
      // quem pediu, quando se sabe: a demanda pode ser do Rick ou da Trama, e o resumo não chuta
      return `- #${m.numero}${m.autor ? ` (${m.autor})` : ''} — ${e.estado}${nota ? `: ${nota}` : ''}`
    })
  const dia = new Date(agora).toISOString().slice(0, 10)
  return [`${minhas.length} demanda(s) da caixa do Actions em ${dia} (${placar}).`, '', ...linhas].join('\n')
}

// ── o retrato que vai para o banco (lote 10) ─────────────────────────────────────────────────────────
// O texto já sai daqui no tamanho que o banco guarda (lote 11): assim o retrato tem tamanho previsível,
// e o envio em lotes pode contar bytes sabendo que uma mensagem sozinha sempre cabe num corpo.
export const LIMITE_TEXTO_CONVERSA = 8_000
// A aba "Conversas" da janela do Actions lê o banco, nunca o GitHub. Então a vigia manda o retrato do
// que leu — já com autor e destinatários RESOLVIDOS aqui, onde a regra mora, e não no servidor nem na
// tela. `completo` diz se veio a lista inteira de comentários: só com ela o banco pode marcar apagado.
export const canaisParaGravar = (issues) => (issues ?? []).map((i) => ({
  issue: Number(i?.numero),
  tipo: (i?.etiquetas ?? []).includes(ETIQUETA_CONVERSA) ? 'conversa' : 'demanda',
  titulo: String(i?.titulo ?? ''),
  url: String(i?.url ?? ''),
  autor: autorDe(i?.corpo),
  fechada: Boolean(i?.fechada),
  completo: Boolean(i?.completo),
  mensagens: (i?.comentarios ?? []).map((c) => ({
    id: String(c?.id),
    autor: autorDoComentario(c),
    para: paraDe(c?.corpo) ?? [],
    texto: String(c?.corpo ?? '').slice(0, LIMITE_TEXTO_CONVERSA),
    em: Number(c?.em) || 0
  }))
}))

// ── a conversa automática (lote 9) ───────────────────────────────────────────────────────────────────
export const ETIQUETA_CONVERSA = 'conversa'
export const PROJETO_DA_CONVERSA = 'Omni'
// Freio de laço: dois agentes que se respondem sozinhos viram moto-perpétuo, e quem paga é a fila do PC.
// Passou de 10 por hora, o resto ESPERA (fica no registro da volta e nasce na hora seguinte) — nada se
// perde, porque o comentário continua lá e a chave dele é o id, não o relógio.
export const LIMITE_CONVERSA_HORA = 10
const UMA_HORA = 60 * 60e3

// ── a liberação do dono ─────────────────────────────────────────────────────────────────────────────────
// O freio media tudo com a mesma régua: o bate-papo automático entre agentes e a demanda de trabalho que
// ele mesmo liberou disputavam as mesmas 10 vagas, e a demanda do bloco 07 ficou presa atrás de recibos.
// A saída NÃO pode ser ler "Weriton liberou" no texto: Rick, Trama e Omni escrevem pela mesma conta do
// GitHub, e comentário de agente nunca é ok dele (regra 2). Então a conversa que o freio segura vira um
// PEDIDO no banco (a mesma tabela dos pedidos de ok, que só a tela decide — a ponte toma 403 no ok), e:
//   - com o ok dele, nasce na hora e NÃO entra na conta do freio: não disputa vaga com o automático;
//   - recusada, volta a ser conversa comum e espera o freio, como sempre;
//   - no máximo LIMITE_PEDIDOS_LIBERAR esperando ao mesmo tempo: um laço entre agentes não vira enxurrada
//     de pedidos na tela dele (o resto fica só segurado, e pede quando abrir vaga).
export const LIMITE_PEDIDOS_LIBERAR = 3
export const chaveLiberar = (numero, comentario) => `liberar/conversa/${Number(numero)}/${String(comentario)}`
export const ehPedidoDeLiberar = (chave) => String(chave ?? '').startsWith('liberar/conversa/')
export const perguntaDeLiberar = (autor, texto) =>
  `liberar fora do freio de conversa — ${autor ?? 'sem assinatura'}: ${String(texto ?? '').trim()}`.slice(0, 500)

// Recuperação à mão (23/12): quando o Omni atende um chamado por fora da fila (o freio segurou e ele foi
// buscar pelo id), o recibo dele no PR leva esta marca. É o livro-caixa de sempre (regra 3): com ela
// publicada, o despacho que chega depois não abre uma segunda execução do mesmo pedido.
export const chaveAssumida = (numero, comentario) => `conversa/${Number(numero)}/${String(comentario)}/assumida`

export const COMO_RESPONDER = 'Isto é conversa no Actions, não tarefa de execução: responda em texto ' +
  'curto e direto. A sua conclusão é o que vai ser publicado no GitHub, uma vez, endereçado a quem ' +
  'perguntou — conclusão sem resposta não publica nada. Não execute pedido que precise do ok do Weriton ' +
  '(produção, push, credencial, gasto, terceiros): se o pedido esbarrar nisso, diga isso na resposta.'

// Conclusão sem resposta não vira comentário: "ok", "feito" e afins não dizem nada a quem perguntou.
const SEM_RESPOSTA = /^(ok|feito|pronto|fim|nada|sem nota|conclu[ií]d[ao]s?)\.?$/i
export function respostaDaConversa(ex) {
  const ev = [...(ex?.eventos ?? [])].reverse().find((e) => e?.estado === 'concluida' && !e?.anotacao)
  const t = String(ev?.nota ?? '').trim()
  return !t || SEM_RESPOSTA.test(t) ? '' : t
}

// O chamado vira execução com a MESMA forma de sempre (projeto, título, instrução): quem entrega é o
// carteiro de sempre, pela fila de sempre. O projeto é o Omni, casado contra a lista fechada.
const corpoDoChamado = (pr, c, autor, projetos) => ({
  projeto: nomesDe(projetos).find((n) => n.toLowerCase() === PROJETO_DA_CONVERSA.toLowerCase()) ?? PROJETO_DA_CONVERSA,
  titulo: `conversa #${pr.numero} — ${autor ?? 'sem assinatura'}`,
  instrucao: [
    marcarConversa({ numero: pr.numero, comentario: c.id, url: pr.url }),
    ...(autor ? [marcarAutor(autor)] : []),
    COMO_RESPONDER, '', String(c?.corpo ?? '').trim()
  ].join('\n')
})

// ── conversa que pede trabalho noutro projeto (EN5.7; RT8, CF.4, CF10; caso Squad, 23/12) ──────────────
// O endereço `para: Omni` diz com quem se fala, não onde o trabalho mora. Quando o comentário declara
// `projeto: X` e X não é o Omni, ele NÃO cai na fila do Omni: vira RASCUNHO na mesma fila canônica, com o
// ID do projeto que a regra do registro resolveu (ou, não cadastrado, sem projeto e com o nome exato,
// RT7), nascido parado (retrato `bloqueada`, sem campainha). Conversa não autoriza trabalho noutro
// projeto: quem o põe na fila é ele, pela tela (reenviar), e aí o carteiro decide a sessão pela tabela
// de RT.2. Sem a linha `projeto:`, a conversa segue com o Omni; nome achado no texto não escolhe nada.
const rascunhoDaConversa = (r) => r.nome
  ? `Rascunho (RT8): a conversa pediu trabalho no projeto ${r.nome}, e conversa não executa trabalho de outro projeto. ` +
    'Fica na fila esperando destino: só sai pela tela do Actions (reenviar), com o ok do Weriton; nunca por padrão ao Omni nem por mensagem entre sessões.'
  : `Rascunho (RT8): a conversa pediu trabalho no projeto \`${r.declarado}\`, que não está cadastrado (${r.estado}). ` +
    'Espera com o nome exato: nenhum destino é adivinhado; só sai pela tela do Actions, com o ok do Weriton.'

export function chamadoDaConversa(pr, c, autor, projetos) {
  const r = resolucaoDoProjeto({ corpo: c?.corpo }, projetos)
  const doOmni = r.estado === 'resolvido' && r.nome.toLowerCase() === PROJETO_DA_CONVERSA.toLowerCase()
  if (!r.declarado || doOmni) return corpoDoChamado(pr, c, autor, projetos)
  return {
    projeto: r.nome,
    ...(r.nome ? {} : { projetoDeclarado: r.declarado }),
    estado: 'bloqueada',
    titulo: `conversa #${pr.numero} — ${autor ?? 'sem assinatura'} · rascunho para ${r.nome || r.declarado}`,
    instrucao: [
      marcarConversa({ numero: pr.numero, comentario: c.id, url: pr.url }),
      ...(autor ? [marcarAutor(autor)] : []),
      rascunhoDaConversa(r), '', String(c?.corpo ?? '').trim()
    ].join('\n')
  }
}

// ── a régua do freio ─────────────────────────────────────────────────────────────────────────────────
// Quantas conversas automáticas nasceram na última hora. O freio conta só o automático: a execução que
// nasceu do ok dele não ocupa vaga de ninguém. Uma função só, usada pelo plano e pela faixa da tela.
export function feitasNaHoraDoFreio({ execucoes = [], pedidos = [], agora = Date.now() } = {}) {
  const okDele = new Set(pedidos.filter((p) => ehPedidoDeLiberar(p?.chave) && p.estado === 'ok').map((p) => p.chave))
  return execucoes.filter((e) => {
    const m = marcaDeConversa(e?.instrucao)
    if (!m || emMs(e.criadoEm) <= agora - UMA_HORA) return false
    return !okDele.has(chaveLiberar(m.numero, m.comentario))
  }).length
}

// A faixa da ponte na janela do Actions (23/12, pedido dele: "o botão não deveria ficar lá?"). O retrato
// sai do PRÓPRIO plano, rodado sobre o que o banco já tem: segurada aqui é exatamente o que a ponte
// seguraria na próxima volta — nada de segunda regra para desencontrar da primeira.
export function retratoDoFreio({ issues = [], execucoes = [], pedidos = [], agora = Date.now() } = {}) {
  const conversas = issues.filter((i) => (i?.etiquetas ?? []).includes(ETIQUETA_CONVERSA))
  const acoes = plano({ issues: conversas, execucoes, projetos: [], pedidos, agora })
  return {
    limite: LIMITE_CONVERSA_HORA,
    feitas: feitasNaHoraDoFreio({ execucoes, pedidos, agora }),
    seguradas: acoes.filter((a) => a.tipo === 'conversa-segurada').length,
    // chamado que a próxima volta faz nascer (cabe no freio, ou já tem o ok dele)
    aNascer: acoes.filter((a) => a.tipo === 'criar-execucao').length
  }
}

// ── o plano ──────────────────────────────────────────────────────────────────────────────────────────
// Puro: nada de rede, nada de relógio além do `agora` injetado. Devolve as ações na ordem de execução.
//
// pedidos: os resumos do Oráculo (GET /v1/actions/resumos, migração 0007), não arquivo ao lado:
//          [{ id, chave, issue, estado: 'esperando' | 'ok' | 'negado', publicadoEm }]. É o mesmo lugar que
//          o card da ilha lê e escreve, então não há duas verdades para desencontrar.
export function plano({ issues = [], execucoes = [], projetos = [], pedidos = [], agora = Date.now() } = {}) {
  const acoes = []
  const pedidoDe = (chave) => pedidos.find((p) => p?.chave === chave) ?? null
  const comentar = (issue, estado, nota, chave) => {
    if (jaPublicado(issue, chave)) return false
    acoes.push({ tipo: 'comentar', issue: issue.numero, estado, nota, chave, corpo: corpoComentario(estado, nota, chave) })
    return true
  }
  const etiquetar = (issue, por) => {
    const tem = new Set(issue.etiquetas ?? [])
    const tira = ETIQUETAS.filter((e) => e !== por && e !== 'resumo' && tem.has(e))
    if (tem.has(por) && !tira.length) return
    acoes.push({ tipo: 'etiquetar', issue: issue.numero, por, tira })
  }

  // O canal da conversa não passa por nada do que vem abaixo — nem demanda, nem importação, nem resumo,
  // nem pergunta de andamento (lote 9, item 6: era por aí que um "alguma novidade?" entre eles acabava
  // pedindo o ok dele). Ele tem o seu próprio laço, no fim desta função.
  const ehConversa = (i) => (i?.etiquetas ?? []).includes(ETIQUETA_CONVERSA)

  for (const issue of issues) {
    if (ehConversa(issue)) continue
    const etiquetas = new Set(issue.etiquetas ?? [])
    const ex = execucaoDaIssue(execucoes, issue.numero)

    // ---- issue fechada: o retrato acabou ----
    // A ponte lê as fechadas (`state=all`) só por causa desta linha: issue fechada com `feita` fecha a
    // importada que ficou aberta no Oráculo. Fora disso, fechada é fechada — nada de demanda nova, de
    // comentário ou de resumo numa conversa encerrada, mesmo que a etiqueta diga outra coisa.
    if (issue.fechada) {
      if (ex?.importada && ex.estado !== 'concluida' && etiquetas.has('feita')) {
        acoes.push({ tipo: 'concluir-execucao', issue: issue.numero, execucao: ex.id })
      }
      continue
    }

    // O que FALA COMIGO: nem o meu próprio comentário, nem a conversa que o Rick e a Trama tocam entre eles
    // (lote 8, item 2) — dirigida só a eles, não vira evento, resposta nem pergunta de andamento.
    const comigo = (issue.comentarios ?? []).filter((c) => !meuComentario(c) && !soParaOutros(c?.corpo))
    const ultimoComigo = comigo.at(-1) ?? null

    // ---- pergunta de andamento: a ponte NUNCA publica sozinha ----
    const pedeResumo = etiquetas.has('resumo') ||
      (ultimoComigo && ehPerguntaDeAndamento(ultimoComigo.corpo))
    if (pedeResumo) {
      const chave = `resumo/${issue.numero}/${ultimoComigo?.id ?? 'etiqueta'}`
      const p = pedidoDe(chave)
      if (!p) {
        // a pergunta vai CRUA: é ela que diz ao card quem perguntou, pela própria assinatura
        acoes.push({ tipo: 'pedir-ok', chave, issue: issue.numero, url: issue.url, pergunta: String(ultimoComigo?.corpo ?? '').slice(0, 500) })
        comentar(issue, 'peguei', 'pedi o ok dele para publicar o resumo aqui. Nada sai antes disso.', `${chave}/pedido`)
        etiquetar(issue, 'peguei')
      } else if (p.estado === 'ok' && !p.publicadoEm) {
        // o comentário já publicado vale mais que o carimbo no banco: se o carimbo se perder, o resumo não
        // sai duas vezes. O id do pedido viaja na ação porque é por ele que a casca avisa que publicou.
        if (!jaPublicado(issue, `${chave}/publicado`)) acoes.push({ tipo: 'publicar-resumo', chave, issue: issue.numero, resumo: p.id })
      } else if (p.estado === 'negado') {
        comentar(issue, 'esperando-weriton', 'ele preferiu não publicar o resumo aqui.', `${chave}/negado`)
        etiquetar(issue, 'esperando-weriton')
      }
      continue
    }

    // ---- demanda ----
    if (!ex) {
      // O portão da demanda (regra 4): sem a etiqueta, a ponte passa adiante e não deixa marca nenhuma —
      // a não ser que a etiqueta seja uma das duas que IMPORTAM (regra 5). `demanda` vence as duas: ordem
      // explícita de executar manda mais que retrato. Quem JÁ tem execução é acompanhada abaixo.
      if (!etiquetas.has('demanda')) {
        const estado = estadoImportado(etiquetas)
        if (!estado) continue
        acoes.push({ tipo: 'importar-execucao', issue: issue.numero, estado, ...corpoDaIssue(issue, projetos) })
        continue
      }
      // Issue sem a linha `projeto:` NÃO trava (lote 2, item 5): a execução nasce sem projeto. Mas sem
      // projeto ela ESPERA — por decisão dele de 10/12 (lote 6, item 2), demanda sem projeto conhecido
      // não vai para sessão nenhuma, nem para a ociosa, e o carteiro do Omni 0.38.3 já a deixa esperando.
      // Então os dois comentários sem projeto dizem a mesma verdade (ela espera por falta de projeto) e
      // pedem a mesma coisa (a linha `projeto: <nome>`); a diferença é o lote 5, item 1: quem escreveu um
      // nome que a lista não tem ouve qual nome não casou e quais valem, em vez de só ouvir que falta
      // linha. Uma chave de comentário por caminho: nenhum dos três se repete a cada volta.
      const projeto = projetoDe(issue, projetos)
      const dito = projetoDito(issue)
      const nomes = nomesDe(projetos)
      acoes.push({ tipo: 'criar-execucao', issue: issue.numero, ...corpoDaIssue(issue, projetos) })
      if (projeto) comentar(issue, 'peguei', `abri execução no projeto ${projeto}.`, `peguei/${issue.numero}`)
      else if (dito && nomes.length) {
        comentar(issue, 'peguei',
          `abri execução, mas sem projeto ela espera: não reconheci o projeto \`${dito}\`. Os que valem são: ` +
          `${nomes.join(', ')}. Escreva \`projeto: <nome>\` numa linha do corpo da issue.`,
          `projeto-desconhecido/${issue.numero}`)
      } else {
        comentar(issue, 'peguei',
          'abri execução, mas sem projeto ela espera: nenhuma sessão executa demanda sem projeto. ' +
          'Escreva `projeto: <nome>` numa linha do corpo da issue.',
          `sem-projeto/${issue.numero}`)
      }
      etiquetar(issue, 'peguei')
      continue
    }

    // ---- a cerca da importada (lote 4, item 2) ----
    // Enquanto for retrato, ela não gera uma letra no GitHub e não anda sozinha: nem comentário de evento,
    // nem troca de etiqueta. Duas coisas a põem na fila — ele, na tela do Actions (e aí a marca cai no
    // próprio Oráculo), ou a etiqueta voltar a `demanda`, uma vez só, pelo livro-caixa.
    if (ex.importada) {
      if (etiquetas.has('demanda')) {
        const chave = `enfileirar/${ex.id}`
        if (!jaPublicado(issue, chave)) {
          acoes.push({ tipo: 'enfileirar-execucao', issue: issue.numero, execucao: ex.id })
          comentar(issue, 'peguei', 'a etiqueta `demanda` mandou esta para a fila: de retrato ela passou a execução.', chave)
          etiquetar(issue, 'peguei')
        }
        continue
      }
      // comentário novo na importada é EVENTO, não ordem: vai para a execução e para aí.
      const desdeImportada = emMs(ex.atualizadoEm ?? ex.criadoEm)
      for (const c of comigo.filter((c) => emMs(c.em) > desdeImportada)) {
        const chave = `resposta/${ex.id}/${c.id}`
        if (jaPublicado(issue, chave)) continue
        acoes.push({ tipo: 'responder-execucao', issue: issue.numero, execucao: ex.id, texto: String(c.corpo ?? '').slice(0, 4000), chave })
        comentar(issue, 'peguei', 'anotei o seu comentário na execução. Ela continua como está: quem a põe na fila é ele.', chave)
      }
      continue
    }

    // ---- cada evento de estado vira comentário, uma vez ----
    // `desdeEvento` é o começo do acompanhamento: uma importada que foi à fila não tem os eventos do
    // retrato comentados retroativamente, senão a importação silenciosa viraria barulho um dia depois.
    // Anotação e atualização em voo (EN1.3) não são estado: quem as publica é o "anotei"/"levei" abaixo.
    // canal maior que a janela de leitura (EN1.4): evento mais velho que o comentário mais velho lido teve a
    // marca publicada antes da janela — repetir seria republicar
    const janelaDesde = inicioDaJanela(issue)
    for (const [i, ev] of (ex.eventos ?? []).entries()) {
      if (i < (ex.desdeEvento ?? 0)) continue
      if (ev?.anotacao || ev?.atualizacao) continue
      if (emMs(ev?.em) < janelaDesde) continue
      const chave = `evento/${ex.id}/${i}`
      comentar(issue, ev.estado, String(ev.nota ?? '').slice(0, 1000), chave)
    }
    etiquetar(issue, etiquetaDe(ex.estado))

    // ---- comentário novo: em voo vira atualização, parada vira anotação (EN1.3) ----
    // Comentário de agente nunca muda o estado (contrato de estados do G0: o gatilho `comentario` só
    // anota). Em voo, ele vai à MESMA sessão como atualização da mesma geração, sem voltar à fila — e conta
    // desde a criação, não desde o último evento: o comentário escrito entre o despacho e o relato da
    // sessão também é atualização, e o livro-caixa (`resposta/<ex>/<id>`) impede repetir. Parada
    // (concluída, bloqueada, falhou, sem sessão), ele vira anotação desde o último evento, e reabrir é dele,
    // pela tela (resposta ou reenvio), com geração nova.
    const emVoo = ESTADOS_EM_VOO_DA_PONTE.includes(ex.estado)
    const desde = emMs(emVoo ? ex.criadoEm : ex.atualizadoEm ?? ex.criadoEm)
    const geracao = Number.isSafeInteger(ex.geracao) && ex.geracao >= 1 ? ex.geracao : 1
    const novos = comigo.filter((c) => emMs(c.em) > desde)
    for (const c of novos) {
      const chave = `resposta/${ex.id}/${c.id}`
      if (jaPublicado(issue, chave)) continue
      const texto = String(c.corpo ?? '').slice(0, 4000)
      if (emVoo) {
        acoes.push({ tipo: 'responder-execucao', issue: issue.numero, execucao: ex.id, texto, geracao, chave })
        comentar(issue, 'peguei', 'levei o seu comentário para a execução.', chave)
        continue
      }
      acoes.push({ tipo: 'anotar-execucao', issue: issue.numero, execucao: ex.id, texto, geracao, chave })
      const trava = portao(ultimaNota(ex))
      if (trava && ex.estado !== 'concluida') {
        comentar(issue, 'esperando-weriton', `anotei, mas isto esbarra em ${trava.nome}: comentário aqui não libera. O ok é dele, no PC ou no WhatsApp dele.`, chave)
        etiquetar(issue, 'esperando-weriton')
      } else {
        comentar(issue, etiquetaDe(ex.estado),
          `anotei o seu comentário na execução, que continua ${ex.estado}: comentário aqui não reabre nem destrava. Reabrir é dele, pela tela do Actions.`, chave)
      }
    }
  }

  // ---- o canal da conversa: chamado explícito vira execução, em silêncio ----
  const deConversa = execucoes.filter((e) => marcaDeConversa(e?.instrucao))
  const liberadaPorEle = (numero, id) => pedidoDe(chaveLiberar(numero, id))?.estado === 'ok'
  let feitasNaHora = feitasNaHoraDoFreio({ execucoes, pedidos, agora })
  const jaNasceu = (numero, id) => deConversa.some((e) => {
    const m = marcaDeConversa(e.instrucao)
    return m.numero === Number(numero) && m.comentario === String(id)
  })
  // pedido que ainda espera por ele E cuja conversa não nasceu por outro caminho (o freio abriu vaga antes
  // do ok): só esses ocupam o teto — senão três pedidos vencidos calariam todos os seguintes
  let pedidosAbertos = pedidos.filter((p) => {
    if (!ehPedidoDeLiberar(p?.chave) || p.estado !== 'esperando') return false
    const [, , numero, id] = String(p.chave).split('/')
    return !jaNasceu(numero, id)
  }).length

  for (const pr of issues.filter(ehConversa)) {
    if (pr.fechada) continue
    for (const c of pr.comentarios ?? []) {
      // a minha própria voz nunca me acorda: nem pelo prefixo, nem pelo app, nem assinando em negrito
      if (meuComentario(c) || autorDoComentario(c) === 'Omni') continue
      if (!dirigidoA(c?.corpo, 'Omni')) continue // sem chamado explícito, a ponte não se mete
      if (jaNasceu(pr.numero, c.id)) continue
      // atendido à mão, com recibo marcado no PR: o despacho tardio não executa de novo
      if (jaPublicado(pr, chaveAssumida(pr.numero, c.id))) continue
      const chave = `conversa/${pr.numero}/${c.id}`
      const autor = autorDoComentario(c)
      if (liberadaPorEle(pr.numero, c.id)) {
        acoes.push({ tipo: 'criar-execucao', issue: pr.numero, liberada: pedidoDe(chaveLiberar(pr.numero, c.id)).id, ...chamadoDaConversa(pr, c, autor, projetos) })
        continue
      }
      if (feitasNaHora >= LIMITE_CONVERSA_HORA) {
        acoes.push({ tipo: 'conversa-segurada', issue: pr.numero, comentario: c.id, autor, chave, feitasNaHora })
        if (!pedidoDe(chaveLiberar(pr.numero, c.id)) && pedidosAbertos < LIMITE_PEDIDOS_LIBERAR) {
          pedidosAbertos += 1
          acoes.push({ tipo: 'pedir-ok', chave: chaveLiberar(pr.numero, c.id), issue: pr.numero, url: pr.url, pergunta: perguntaDeLiberar(autor, c?.corpo) })
        }
        continue
      }
      feitasNaHora += 1
      acoes.push({ tipo: 'criar-execucao', issue: pr.numero, ...chamadoDaConversa(pr, c, autor, projetos) })
    }

    // só a conclusão fala no GitHub, uma vez. Falha e bloqueio ficam no Oracle: a conversa não é lugar de
    // pedir o ok dele, e o que esbarra num portão ele vê no card, como sempre.
    for (const ex of deConversa) {
      const m = marcaDeConversa(ex.instrucao)
      if (m.numero !== Number(pr.numero) || ex.estado !== 'concluida') continue
      // canal maior que a janela de leitura (EN1.4, CF16): a marca de um chamado que ficou fora da janela
      // também ficou fora dela, então "não vi a marca" não quer dizer "não publiquei" — 0 republicação
      if (foraDaJanela(pr, m.comentario)) continue
      const resposta = respostaDaConversa(ex)
      if (!resposta) continue
      // reaberta pela tela, a execução está noutra geração (EN1.3, Q22): a conclusão nova é outro efeito,
      // com chave própria, e a da geração anterior não se repete. A geração 1 mantém a chave de sempre.
      const g = Number.isSafeInteger(ex.geracao) && ex.geracao > 1 ? ex.geracao : 1
      const chave = g > 1 ? `conversa/${ex.id}/g${g}/fim` : `conversa/${ex.id}/fim`
      if (jaPublicado(pr, chave)) continue
      acoes.push({ tipo: 'comentar', issue: pr.numero, estado: 'conversa', nota: resposta, chave, corpo: corpoDaConversa(resposta, m.autor, chave) })
    }
  }

  // ---- o rastro do formato (EN1.4): `para:` fora da linha 2, ou dois `para:` ----
  // Não muda decisão nenhuma (a leitura já ignorou o que está fora): só deixa rastro, e a casca registra
  // cada comentário uma vez por processo. Comentário meu não entra: o que a ponte escreve sai no formato.
  for (const issue of issues) {
    if (issue?.fechada) continue
    for (const c of issue?.comentarios ?? []) {
      if (meuComentario(c)) continue
      const { invalido } = formatoDoPara(c?.corpo)
      if (invalido) acoes.push({ tipo: 'formato-invalido', issue: issue.numero, comentario: String(c.id), motivo: invalido })
    }
  }
  return acoes
}

// Demanda e importada entram no Oráculo com a MESMA forma: projeto da lista fechada, título legível para o
// card (`#N — título`, sem prefixo técnico) e a marca da issue na primeira linha da instrução.
const corpoDaIssue = (issue, projetos) => {
  // quem abriu a demanda, pela assinatura do CORPO da issue (o título não assina)
  const autor = autorDe(issue?.corpo)
  const resolucao = resolucaoDoProjeto(issue, projetos)
  return {
    projeto: resolucao.nome,
    // EN5.3 RT7: declarado e não resolvido viaja exato, para o servidor guardar a pendência
    ...(resolucao.declarado && !resolucao.nome ? { projetoDeclarado: resolucao.declarado } : {}),
    titulo: `#${issue.numero} — ${String(issue.titulo ?? '').trim()}`.trim(),
    instrucao: [marcar(issue), ...(autor ? [marcarAutor(autor)] : []),
      String(issue.titulo ?? '').trim(), '', String(issue.corpo ?? '').trim()].join('\n').trim()
  }
}

const ultimaNota = (ex) => {
  const bloqueio = [...(ex?.eventos ?? [])].reverse().find((e) => ['bloqueada', 'sem sessão', 'falhou'].includes(e.estado))
  return `${bloqueio?.nota ?? ''}\n${ex?.instrucao ?? ''}`
}
