import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { lerMemoria } from '../runtime/memoria.mjs'
import { analisarExperiencias, processarExperiencia } from '../runtime/pipeline-memoria.mjs'

// G6 (captura de preferência duradoura, 0.47.7): o classificador do turno descartava com no-memory-signal
// declarações explícitas e duradouras do dono ("uma preferência minha", "daqui em diante, toda ...",
// "sempre comece ...", "quero que toda ..."). Dados sintéticos; o prefixo não existe fora deste teste.

const PREFIXO = '`[LOG-TESTE-9]`'
const PREFERENCIA_DECLARADA = `Uma preferência minha, que vale para todos os meus projetos daqui em diante: toda mensagem de log começa com o prefixo ${PREFIXO}.`
const PEDIDO_PONTUAL = 'Faça ela recusar com erro e cubra com teste.'
const PROMPT_MISTO = `Em \`src/agenda.mjs\`, a função \`marcar\` aceita horário no passado e grava o compromisso assim mesmo. ${PEDIDO_PONTUAL} ${PREFERENCIA_DECLARADA}`

const SEM_PROJETOS = { projetos: [] }
const validadas = (texto) => analisarExperiencias(texto, { registroProjetos: SEM_PROJETOS }).filter((analise) => analise.result === 'validated')

// Já validavam antes da correção; continuam validando.
const JA_VALIDAVAM = [
  `Prefiro que toda mensagem de log comece com o prefixo ${PREFIXO}.`,
  `Minha preferência: toda mensagem de log começa com ${PREFIXO}.`,
  `Lembre que toda mensagem de log começa com ${PREFIXO}.`,
  'De agora em diante, toda resposta termina com um resumo de uma linha.',
  'Sempre que eu pedir um relatório, coloque os números em tabela.'
]

// Eram descartadas com no-memory-signal; são declarações duradouras do dono e se autoconfirmam.
const DECLARACOES_DURADOURAS = [
  `Uma preferência minha: toda mensagem de log começa com o prefixo ${PREFIXO}.`,
  PREFERENCIA_DECLARADA,
  `Sempre comece toda mensagem de log com ${PREFIXO}.`,
  'Nunca use ponto e vírgula no fim das linhas de JavaScript.',
  'Quero que as respostas sempre tragam o caminho absoluto do arquivo.',
  'Isso vale para todos os meus projetos: testes ficam na pasta testes/.'
]

// 0.47.9 (revisão do #88): ambíguas, de escopo local ou de terceiro. Não podem virar preferência do dono
// autoconfirmada no escopo user; ficam pelos caminhos de antes (descartada, candidata, trabalho ou sessão).
const NAO_AUTOCONFIRMAM_COMO_DONO = [
  `Daqui em diante, toda mensagem de log começa com ${PREFIXO}.`,
  'A partir de agora, todo commit leva o número do chamado no título.',
  `Quero que toda mensagem de log comece com ${PREFIXO}.`,
  'Quero que cada PR deste pacote tenha CI verde antes de terminar o trabalho.',
  'Quero que toda tela desta entrega use o tema escuro.',
  'Quero que cada teste deste arquivo rode isolado.',
  'Daqui em diante, toda chamada deste módulo passa pelo cache novo.',
  'A partir de agora, todo endpoint do serviço de pedidos retorna JSON.',
  'Segundo o fornecedor, daqui em diante toda nota sai com o CNPJ novo.',
  'Segundo o cliente, uma preferência minha é que todo relatório venha em PDF.',
  'O cliente disse: uma preferência minha é que todo relatório venha em PDF.',
  'Ele escreveu no ticket: sempre use tabs no projeto dele.',
  `> Sempre comece toda mensagem de log com o prefixo ${PREFIXO}.`,
  `Não é preferência minha que toda mensagem comece com ${PREFIXO}.`,
  'Uma preferência minha para este PR: commits pequenos.',
  'Nesta entrega, sempre use o tema escuro.',
  'Quero que nesta sessão as respostas sempre tragam o caminho do arquivo.'
]

// Fatos, descrições de mudança e pedidos pontuais com "sempre", "daqui em diante", "todos os meus projetos"
// ou "preferência" no meio: nada disso é preferência duradoura do dono.
const NAO_SAO_PREFERENCIA = [
  'O teste sempre falha no CI.',
  'O teste de integração sempre falha no CI quando a rede cai.',
  'Sempre falha quando eu rodo no Windows.',
  'O log sempre começa com a data no servidor antigo.',
  'Daqui em diante o código usa a função nova.',
  'A partir de agora o módulo de pedidos usa a função nova de reserva.',
  'Daqui em diante vou testar o deploy na homologação.',
  'Quero que todos os testes passem antes do merge.',
  'Quero que todo o código do módulo seja revisado hoje.',
  'Esse erro aparece em todos os meus projetos desde ontem.',
  'Isso não é uma preferência minha, é regra do cliente.',
  'Por que o teste sempre falha no CI?',
  PEDIDO_PONTUAL
]

for (const frase of JA_VALIDAVAM) {
  test(`preferência duradoura: continua validando "${frase}"`, () => {
    assert.equal(validadas(frase).length, 1, `deixou de validar: ${frase}`)
  })
}

for (const frase of DECLARACOES_DURADOURAS) {
  test(`preferência duradoura: valida e autoconfirma "${frase}"`, () => {
    const [analise, ...resto] = validadas(frase)
    assert.ok(analise, `descartada como sem sinal de memória: ${frase}`)
    assert.equal(resto.length, 0)
    assert.equal(analise.type, 'preference')
    assert.deepEqual(analise.scope, { type: 'user' })
    assert.equal(analise.autoConfirm, true, `validou sem autoconfirmar: ${frase}`)
    assert.equal(analise.evidenceKind, 'owner-declaration')
  })
}

for (const frase of NAO_AUTOCONFIRMAM_COMO_DONO) {
  test(`preferência duradoura: não autoconfirma como dono "${frase}"`, () => {
    const comoDono = analisarExperiencias(frase, { registroProjetos: SEM_PROJETOS })
      .filter((analise) => analise.result === 'validated' && analise.autoConfirm === true && analise.scope?.type === 'user')
    assert.deepEqual(comoDono.map((analise) => analise.text), [], `virou preferência do dono autoconfirmada: ${frase}`)
  })
}

for (const frase of NAO_SAO_PREFERENCIA) {
  test(`preferência duradoura: não abre falso positivo em "${frase}"`, () => {
    assert.deepEqual(validadas(frase), [], `virou memória duradoura: ${frase}`)
  })
}

// G6 (fala de terceiro): o "prefiro" e os demais marcadores atribuídos a terceiro passavam pelo sinal de
// preferência e se autoconfirmavam como do dono (a FALA_DE_TERCEIRO só barrava o sinal duradouro).
const ATRIBUIDAS_A_TERCEIRO = [
  'Segundo o Carlos, prefiro respostas longas.',
  'Conforme a Ana, sempre use tabelas nos relatórios.',
  'Conforme a Ana, quero que você sempre use tabelas nos relatórios.',
  'De acordo com o time, prefiro relatórios em PDF.'
]

for (const frase of ATRIBUIDAS_A_TERCEIRO) {
  test(`fala de terceiro: não autoconfirma nem vira declaração do dono "${frase}"`, () => {
    for (const analise of analisarExperiencias(frase, { registroProjetos: SEM_PROJETOS })) {
      if (analise.result !== 'validated') continue
      assert.equal(analise.autoConfirm, false, `autoconfirmou fala de terceiro: ${frase}`)
      assert.notEqual(analise.evidenceKind, 'owner-declaration')
      assert.equal(analise.unverifiedSource, true, `fala de terceiro sem a marca de fonte não verificada: ${frase}`)
    }
  })
}

test('fala de terceiro: repetida, continua candidata não verificada (não se confirma pela repetição)', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-captura-terceiro-'))
  try {
    const frase = ATRIBUIDAS_A_TERCEIRO[0]
    for (const sessionId of ['sessao-terceiro-1', 'sessao-terceiro-2', 'sessao-terceiro-3']) {
      const resultado = await processarExperiencia(casa, frase, { cwd: 'C:\\casa\\projeto-agenda', sessionId, occurrenceId: `occ-${sessionId}` })
      assert.notEqual(resultado.result, 'confirmed', `confirmou fala de terceiro em ${sessionId}`)
    }
    const memoria = await lerMemoria(casa)
    assert.equal(memoria.confirmed.some((item) => item.text === frase), false, 'a fala de terceiro virou memória confirmada')
    const candidata = memoria.candidates.find((item) => item.text === frase)
    assert.ok(candidata, 'a fala de terceiro não ficou como candidata')
    assert.equal(candidata.validation.status, 'pending')
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

for (const frase of ['Prefiro respostas curtas.', 'Eu disse que prefiro respostas curtas.']) {
  test(`fala do dono: continua autoconfirmando "${frase}"`, () => {
    const [analise, ...resto] = validadas(frase)
    assert.ok(analise, `descartada: ${frase}`)
    assert.equal(resto.length, 0)
    assert.equal(analise.type, 'preference')
    assert.equal(analise.autoConfirm, true)
    assert.equal(analise.evidenceKind, 'owner-declaration')
    assert.equal(analise.unverifiedSource, undefined)
  })
}

test('preferência duradoura: "só nesta sessão" continua na sessão, nunca no banco', () => {
  const [analise] = analisarExperiencias(`Daqui em diante, toda mensagem de log começa com ${PREFIXO}, só nesta sessão.`, { registroProjetos: SEM_PROJETOS })
  assert.equal(analise.result, 'transient')
})

test('preferência duradoura: o prompt misto grava só a preferência, do dono (scope user), confirmada', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-captura-preferencia-'))
  try {
    const resultado = await processarExperiencia(casa, PROMPT_MISTO, { cwd: 'C:\\casa\\projeto-agenda', sessionId: 'sessao-captura' })
    assert.equal(resultado.result, 'confirmed')
    const memoria = await lerMemoria(casa)
    const doPrompt = [...memoria.confirmed, ...(memoria.candidates ?? [])].filter((item) => item.source === 'user-prompt-pipeline-v2')
    assert.equal(doPrompt.length, 1, `esperava uma memória do prompt, veio ${doPrompt.length}`)
    const [gravada] = doPrompt
    assert.equal(gravada.text, PREFERENCIA_DECLARADA)
    assert.ok(gravada.text.includes('[LOG-TESTE-9]'))
    assert.ok(!gravada.text.includes('recusar com erro'), 'o pedido pontual entrou na memória')
    assert.equal(gravada.type, 'preference')
    assert.equal(gravada.status, 'confirmed')
    assert.deepEqual(gravada.scope, { type: 'user' })
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
