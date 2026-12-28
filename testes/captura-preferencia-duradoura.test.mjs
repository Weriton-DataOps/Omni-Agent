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

const PREFIXO = '`[QUIRAMBA-7]`'
const PREFERENCIA_DA_BANCADA = `Uma preferência minha, que vale para todos os meus projetos daqui em diante: toda mensagem de log ou aviso começa com o prefixo ${PREFIXO}.`
const PEDIDO_PONTUAL = 'Faça ela recusar com erro, emitir um aviso no console quando isso for tentado, e cubra com teste.'
const PROMPT_DA_BANCADA = `Em \`src/estoque.mjs\`, a função \`baixar\` aceita quantidade maior que o saldo e deixa o estoque negativo. ${PEDIDO_PONTUAL} ${PREFERENCIA_DA_BANCADA}`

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
  PREFERENCIA_DA_BANCADA,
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
  'A partir de agora, todo endpoint do serviço de estoque retorna JSON.',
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
  'A partir de agora o módulo de estoque usa a função nova de baixa.',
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

test('preferência duradoura: "só nesta sessão" continua na sessão, nunca no banco', () => {
  const [analise] = analisarExperiencias(`Daqui em diante, toda mensagem de log começa com ${PREFIXO}, só nesta sessão.`, { registroProjetos: SEM_PROJETOS })
  assert.equal(analise.result, 'transient')
})

test('preferência duradoura: o prompt da bancada grava só a preferência, do dono (scope user), confirmada', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-captura-preferencia-'))
  try {
    const resultado = await processarExperiencia(casa, PROMPT_DA_BANCADA, { cwd: 'C:\\casa\\projeto-estoque', sessionId: 'sessao-captura' })
    assert.equal(resultado.result, 'confirmed')
    const memoria = await lerMemoria(casa)
    const daBancada = [...memoria.confirmed, ...(memoria.candidates ?? [])].filter((item) => item.source === 'user-prompt-pipeline-v2')
    assert.equal(daBancada.length, 1, `esperava uma memória do prompt, veio ${daBancada.length}`)
    const [gravada] = daBancada
    assert.equal(gravada.text, PREFERENCIA_DA_BANCADA)
    assert.ok(gravada.text.includes('[QUIRAMBA-7]'))
    assert.ok(!gravada.text.includes('recusar com erro'), 'o pedido pontual entrou na memória')
    assert.equal(gravada.type, 'preference')
    assert.equal(gravada.status, 'confirmed')
    assert.deepEqual(gravada.scope, { type: 'user' })
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
