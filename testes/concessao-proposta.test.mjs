// EN2.5 · Concessão de política A/B1 preparada, não vigente (r34 AC17; D4 resolvida: preparo agora,
// aprovação do dono na implantação; P1-8; AO.5; 65; 106.2b). Tudo em casa temporária.
// - O rascunho entra no registro de concessões pela API, sempre como proposta: classes A e B1; alvo =
//   ramo isolado, árvore isolada ou casa de teste; escrita de arquivo e commit local; nunca push.
// - Proposta não vale: o avaliador nega a rotina em todo alvo e operação do rascunho.
// - Na fixture, a mesma concessão vigente permite A e B1 no escopo e nega push, B2, fronteira, alvo e
//   máquina fora; o dono direto e a delegação não usam concessão de rotina.
// - Nada promove proposta a vigente: a API recusa estado e todo campo que não é dela, sem gravar; escopo
//   errado vira nova versão (geração nova, também proposta), nunca edição; nenhuma escrita do módulo, nem
//   o tempo, muda o estado; nenhum arquivo de produção escreve "vigente" nem chama a API.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as autoridade from '../runtime/autoridade-efeito.mjs'
import { OPERACAO_PREPARAR, decidirPreparo, recursoDoPreparo } from '../runtime/publicacao.mjs'
import { EVIDENCIA_DE_TESTE, JANELA_LARGA, gravarConcessoes } from './autoridade-fixture.mjs'

const RAIZ = fileURLToPath(new URL('..', import.meta.url))
const MAQUINA = autoridade.maquinaAtual()
const VALIDADE = Object.freeze({ de: '2026-01-01T00:00:00.000Z', ate: '2099-12-31T00:00:00.000Z' })
// Escopo da linha do EN2.5 no plano, fixado aqui literal (a constante do módulo não é comparada consigo mesma).
const ESCOPO_DO_PLANO = {
  classes: ['A', 'B1'],
  alvos: [
    { recurso: 'omni-agent:ramo-isolado', operacoes: ['arquivo.escrever', 'git.commit-local'], ambiente: 'casa' },
    { recurso: 'omni-agent:arvore-isolada', operacoes: ['arquivo.escrever', 'git.commit-local'], ambiente: 'casa' },
    { recurso: 'omni:casa-de-teste', operacoes: ['arquivo.escrever'], ambiente: 'teste' }
  ]
}
const CONDICOES = ['conferencias-previas-da-porta', 'avaliador-antes-de-cada-efeito', 'relatorio-posterior']
const CAMPOS = ['id', 'geracao', 'estado', 'concedidaPor', 'concedidaEm', 'escopo', 'maquina', 'outrasMaquinas', 'limite', 'validade', 'condicoes', 'revogacao']

async function comCasa(executar) {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-en25-'))
  try {
    return await executar({ raiz, casa: join(raiz, 'casa'), outraCasa: join(raiz, 'outra-casa') })
  } finally {
    await rm(raiz, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
}

const rascunho = (extra = {}) => ({ ...autoridade.rascunhoDaConcessaoDaRotina({ validade: VALIDADE, canal: 'sessao-pc-do-dono' }), ...extra })

function pedidoDaRotina({
  classe = 'A', operacao = 'arquivo.escrever', recurso = 'omni-agent:ramo-isolado', ambiente = 'casa',
  fronteiras = [], maquina = MAQUINA, origem = autoridade.ORIGEM_ROTINA,
  geracao = { tipo: 'job', id: 'evolucao-de-teste', geracao: 1 }, concessaoCitada = null
} = {}) {
  return { momento: 'antes-do-efeito', efeito: { classe, operacao, fronteiras }, alvo: { recurso, ambiente, maquina }, origem, geracao, concessaoCitada }
}

const resumo = (r) => [r.decisao.resultado, r.decisao.motivo, r.detalhe.regra]

function cadaEfeitoDoEscopo() {
  return ESCOPO_DO_PLANO.alvos.flatMap((alvo) => alvo.operacoes.flatMap((operacao) =>
    ESCOPO_DO_PLANO.classes.map((classe) => ({ classe, operacao, recurso: alvo.recurso, ambiente: alvo.ambiente }))))
}

test('o rascunho tem o escopo do plano: classes A e B1; ramo, árvore isolada ou casa de teste; escrita e commit local; nunca push', () => {
  const r = autoridade.RASCUNHO_CONCESSAO_ROTINA
  assert.equal(r.id, 'politica-rotina-a-b1')
  assert.deepEqual(r.escopo, ESCOPO_DO_PLANO)
  assert.deepEqual(r.limite, { quantidadePorCiclo: 1, versoes: [] })
  assert.deepEqual(Object.keys(r), ['id', 'escopo', 'limite'], 'o rascunho não traz estado')
  assert.deepEqual([...autoridade.OPERACOES_FORA_DE_CONCESSAO], ['git.push', 'git.pr', 'git.merge', 'release.publicar'])
  const operacoes = r.escopo.alvos.flatMap((alvo) => alvo.operacoes)
  for (const proibida of autoridade.OPERACOES_FORA_DE_CONCESSAO) assert.ok(!operacoes.includes(proibida), proibida)
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.escopo) && Object.isFrozen(r.escopo.alvos) && r.escopo.alvos.every((alvo) => Object.isFrozen(alvo) && Object.isFrozen(alvo.operacoes)))
  const entrada = autoridade.rascunhoDaConcessaoDaRotina({ validade: VALIDADE, canal: 'sessao-pc-do-dono' })
  assert.deepEqual(Object.keys(entrada).sort(), ['canal', 'escopo', 'id', 'limite', 'validade'])
  entrada.escopo.alvos[0].operacoes.push('git.push')
  assert.deepEqual(autoridade.RASCUNHO_CONCESSAO_ROTINA.escopo, ESCOPO_DO_PLANO, 'a entrada é cópia: mexer nela não muda o rascunho')
})

test('a API grava o rascunho só como proposta, no formato que o EN2.1 lê: relógio real, condições fixas, sem revogação', async () => {
  await comCasa(async ({ casa }) => {
    const antes = Date.now()
    const proposta = await autoridade.registrarConcessaoProposta(casa, rascunho())
    const depois = Date.now()
    assert.deepEqual(Object.keys(proposta), CAMPOS)
    assert.deepEqual(
      [proposta.id, proposta.geracao, proposta.estado, proposta.concedidaPor, proposta.maquina, proposta.outrasMaquinas, proposta.condicoes, proposta.revogacao],
      ['politica-rotina-a-b1', 1, 'proposta', { canal: 'sessao-pc-do-dono' }, MAQUINA, [], CONDICOES, null]
    )
    assert.deepEqual(proposta.escopo, ESCOPO_DO_PLANO)
    assert.deepEqual(proposta.validade, { ...VALIDADE })
    const instante = Date.parse(proposta.concedidaEm)
    assert.ok(instante >= antes - 5 && instante <= depois + 5, 'instante gravado é o real')
    const registro = await autoridade.lerRegistroAutoridade(casa)
    assert.deepEqual(registro.concessoes.concessoes, [proposta])
    assert.equal(autoridade.validarRegistroAutoridade(registro).ok, true)
    const disco = JSON.parse(await readFile(autoridade.caminhoRegistroAutoridade(casa), 'utf8'))
    assert.deepEqual([disco.schemaVersion, disco.contract, disco.concessoes.schemaVersion, disco.concessoes.contract],
      [1, 'omni-autoridade-registro-v1', 1, 'omni-fundacao-concessoes-v1'])
    assert.deepEqual([disco.comandos, disco.revogacoes, disco.consumos, disco.recibos], [[], [], [], []])
  })
})

test('proposta não vale: o avaliador nega a rotina em todo alvo, operação e classe do rascunho, citada ou não', async () => {
  await comCasa(async ({ casa }) => {
    const proposta = await autoridade.registrarConcessaoProposta(casa, rascunho())
    const efeitos = cadaEfeitoDoEscopo()
    assert.equal(efeitos.length, 10)
    for (const efeito of efeitos) {
      for (const concessaoCitada of [null, { id: proposta.id, geracao: proposta.geracao }]) {
        const r = await autoridade.consultarAvaliador(casa, pedidoDaRotina({ ...efeito, concessaoCitada }))
        assert.deepEqual(resumo(r), ['negar', 'sem-concessao-registrada', 'proposta-nao-vale'], JSON.stringify(efeito))
      }
    }
  })
})

test('na fixture, com ela vigente, permite A e B1 no escopo e nega push, B2, fronteira, alvo e máquina fora; direto e delegado não usam a concessão', async () => {
  await comCasa(async ({ casa, outraCasa }) => {
    const proposta = await autoridade.registrarConcessaoProposta(casa, rascunho())
    await gravarConcessoes(outraCasa, [{ ...proposta, estado: 'vigente' }])
    for (const efeito of cadaEfeitoDoEscopo()) {
      const r = await autoridade.consultarAvaliador(outraCasa, pedidoDaRotina(efeito))
      assert.deepEqual(resumo(r), ['permitir', 'concessao-vigente', 'registro-concede'], JSON.stringify(efeito))
      assert.deepEqual(r.decisao.concessao, { id: 'politica-rotina-a-b1', geracao: 1 })
    }
    const negados = [
      [{ classe: 'B1', operacao: 'git.push' }, ['negar', 'fora-do-escopo', 'alvo']],
      [{ classe: 'C', operacao: 'git.push', fronteiras: ['external-publication'] }, ['negar', 'fora-do-escopo', 'classe']],
      [{ classe: 'B1', operacao: 'git.pr' }, ['negar', 'fora-do-escopo', 'alvo']],
      [{ classe: 'B1', operacao: 'git.merge' }, ['negar', 'fora-do-escopo', 'alvo']],
      [{ classe: 'B2', operacao: 'arquivo.escrever' }, ['negar', 'fora-do-escopo', 'classe']],
      [{ classe: 'A', recurso: 'omni-agent:checkout-do-dono' }, ['negar', 'fora-do-escopo', 'alvo']],
      [{ classe: 'A', operacao: 'git.commit-local', recurso: 'omni:casa-de-teste', ambiente: 'teste' }, ['negar', 'fora-do-escopo', 'alvo']],
      [{ classe: 'A', ambiente: 'trabalho' }, ['negar', 'fora-do-escopo', 'alvo']],
      [{ classe: 'B1', fronteiras: ['destructive'] }, ['negar', 'fronteira-exige-dono', 'fronteira']],
      [{ classe: 'A', maquina: 'outra-maquina-de-teste' }, ['negar', 'fora-do-escopo', 'maquina']]
    ]
    for (const [pedido, esperado] of negados) {
      assert.deepEqual(resumo(await autoridade.consultarAvaliador(outraCasa, pedidoDaRotina(pedido))), esperado, JSON.stringify(pedido))
    }
    for (const origem of [autoridade.origemDoDono('sessao-pc-do-dono'), { ...autoridade.ORIGEM_DELEGADA }]) {
      const r = await autoridade.consultarAvaliador(outraCasa, pedidoDaRotina({ origem, geracao: { tipo: 'missao', id: 'missao-de-teste', geracao: 1 } }))
      assert.deepEqual(resumo(r), ['negar', 'sem-concessao-registrada', 'nada-no-registro'], origem.modo)
    }
  })
})

test('nada promove pela API: estado e todo campo que não é dela são recusados sem gravar; push, classe C e canal de fora também; repetir não grava; escopo errado vira geração nova, também proposta', async () => {
  await comCasa(async ({ casa }) => {
    const caminho = autoridade.caminhoRegistroAutoridade(casa)
    await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, rascunho({ estado: 'vigente' })),
      /entrada\.estado: fora do contrato; esta API so grava proposta e quem aprova e o dono, na implantacao/)
    await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, rascunho({ estado: 'proposta' })), /entrada\.estado: fora do contrato/)
    for (const campo of ['geracao', 'concedidaEm', 'condicoes', 'revogacao', 'concedidaPor', 'texto']) {
      const valor = { geracao: 1, concedidaEm: '2026-01-01T00:00:00.000Z', condicoes: CONDICOES, revogacao: null, concedidaPor: { canal: 'sessao-pc-do-dono' }, texto: 'o dono aprovou' }[campo]
      await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, rascunho({ [campo]: valor })), new RegExp(`entrada\\.${campo}: fora do contrato`), campo)
    }
    const comPush = rascunho()
    comPush.escopo.alvos[0].operacoes.push('git.push')
    await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, comPush), /git\.push nunca entra em concessao previa \(106\.2b\)/)
    const comPublicacao = rascunho()
    comPublicacao.escopo.alvos[2].operacoes.push('release.publicar')
    await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, comPublicacao), /release\.publicar nunca entra em concessao previa/)
    const comC = rascunho()
    comC.escopo.classes.push('C')
    await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, comC), /Concessao proposta fora do contrato: concessao\.escopo\.classes\[2\]/)
    await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, rascunho({ canal: 'tela' })), /concessao\.concedidaPor\.canal/)
    // Campo obrigatório undefined some na serialização: recusado antes de gravar (o registro não fica ilegível).
    await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, autoridade.rascunhoDaConcessaoDaRotina({ validade: VALIDADE })),
      /Concessao proposta fora do contrato: concessao\.concedidaPor\.canal: ausente/)
    await assert.rejects(() => autoridade.registrarConcessaoProposta(casa, rascunho({ validade: undefined })),
      /Concessao proposta fora do contrato: concessao\.validade: ausente/)
    assert.equal(existsSync(caminho), false, 'nenhuma recusa gravou')

    const primeira = await autoridade.registrarConcessaoProposta(casa, rascunho())
    const bytes = await readFile(caminho)
    const repetida = await autoridade.registrarConcessaoProposta(casa, rascunho())
    assert.deepEqual(repetida, primeira, 'o mesmo rascunho devolve o que existe')
    assert.deepEqual(await readFile(caminho), bytes, 'repetir não regrava o registro')

    const estreito = rascunho()
    estreito.escopo.alvos = estreito.escopo.alvos.slice(0, 1)
    const segunda = await autoridade.registrarConcessaoProposta(casa, estreito)
    assert.deepEqual([segunda.id, segunda.geracao, segunda.estado], ['politica-rotina-a-b1', 2, 'proposta'])
    assert.deepEqual(segunda.escopo.alvos, ESCOPO_DO_PLANO.alvos.slice(0, 1))
    const registro = await autoridade.lerRegistroAutoridade(casa)
    assert.deepEqual(registro.concessoes.concessoes, [primeira, segunda], 'a primeira versão fica intacta; a nova entra ao lado')
    for (const geracao of [1, 2]) {
      const r = await autoridade.consultarAvaliador(casa, pedidoDaRotina({ concessaoCitada: { id: 'politica-rotina-a-b1', geracao } }))
      assert.deepEqual(resumo(r), ['negar', 'sem-concessao-registrada', 'proposta-nao-vale'], `geração ${geracao}`)
    }
  })
})

test('nada promove fora da API: porta do dono, consumo, recibo, revogação de comando e de concessão, e o relógio em 2099 deixam a proposta como proposta', async () => {
  await comCasa(async ({ casa }) => {
    const proposta = await autoridade.registrarConcessaoProposta(casa, rascunho())
    const missao = { id: 'missao-en25', geracao: 1 }
    const pedidoDoDono = pedidoDaRotina({ classe: 'B1', origem: autoridade.origemDoDono('sessao-pc-do-dono'), geracao: { tipo: 'missao', ...missao } })
    const comando = await autoridade.registrarPedidoDoDono(casa, {
      fonte: { tipo: autoridade.FONTE_PEDIDO_DO_DONO, origem: autoridade.origemDoDono('sessao-pc-do-dono') },
      comando: {
        missao,
        classes: ['B1'],
        alvos: [{ recurso: 'omni-agent:ramo-isolado', operacoes: ['arquivo.escrever'], ambiente: 'casa' }],
        janela: { ...JANELA_LARGA },
        canal: 'sessao-pc-do-dono',
        evidencia: { ...EVIDENCIA_DE_TESTE },
        usoUnico: true
      }
    })
    const consumo = await autoridade.consumirComandoDoDono(casa, { pedido: pedidoDoDono, comando: { id: comando.id, geracao: comando.geracao } })
    assert.ok(consumo.consumo, 'o comando do dono foi consumido')
    const doRecibo = await autoridade.consultarAvaliador(casa, { ...pedidoDoDono, momento: 'recibo', concessaoCitada: { id: comando.id, geracao: comando.geracao } })
    await autoridade.registrarReciboDoConsumo(casa, { consumo: consumo.consumo.id, consulta: doRecibo })
    await autoridade.revogarAutoridade(casa, { alvo: { tipo: 'comando', id: comando.id, geracao: comando.geracao }, canal: 'tela', motivo: 'teste-en25' })
    await autoridade.revogarAutoridade(casa, { alvo: { tipo: 'concessao', id: proposta.id, geracao: proposta.geracao }, canal: 'sessao-pc-do-dono', motivo: 'teste-en25' })
    const volta = autoridade.costuraDeProva({ relogio: () => new Date('2099-06-01T00:00:00.000Z') })
    try {
      const tarde = await autoridade.consultarAvaliador(casa, pedidoDaRotina())
      assert.deepEqual(resumo(tarde), ['negar', 'sem-concessao-registrada', 'proposta-nao-vale'], 'o tempo não promove')
    } finally {
      volta()
    }
    const registro = await autoridade.lerRegistroAutoridade(casa)
    assert.deepEqual(registro.concessoes.concessoes, [proposta], 'a concessão segue a mesma, byte a byte no conteúdo')
    assert.deepEqual([registro.comandos.length, registro.consumos.length, registro.recibos.length, registro.revogacoes.length], [1, 1, 1, 2])
  })
})

const PASTAS_DE_PRODUCAO = ['runtime', 'hooks', 'scripts', 'executor', 'adaptadores', 'src', 'skills', 'servicos', 'apps']
function arquivosDeProducao() {
  const saida = []
  const andar = (pasta) => {
    let itens
    try { itens = readdirSync(pasta, { withFileTypes: true }) } catch { return }
    for (const item of itens) {
      if (item.name === 'node_modules' || item.name === 'dist' || item.name.startsWith('.')) continue
      const caminho = join(pasta, item.name)
      if (item.isDirectory()) andar(caminho)
      else if (/\.(mjs|cjs|js|ts|tsx)$/.test(item.name)) saida.push(caminho)
    }
  }
  for (const pasta of PASTAS_DE_PRODUCAO) andar(join(RAIZ, pasta))
  return saida.map((caminho) => ({ caminho: relative(RAIZ, caminho).split(sep).join('/'), texto: readFileSync(caminho, 'utf8') }))
}

test('guarda: nenhum arquivo de produção escreve estado vigente, chama a API da proposta ou mexe na lista de concessões fora do módulo do avaliador', () => {
  const arquivos = arquivosDeProducao()
  assert.ok(arquivos.length > 100, 'a varredura achou o código de produção')
  const quem = (teste) => arquivos.filter((a) => teste(a.texto)).map((a) => a.caminho).sort()
  assert.deepEqual(quem((texto) => /estado['"`]?\s*[:=]\s*['"`]vigente/u.test(texto)), [], 'ninguém grava vigente')
  assert.deepEqual(quem((texto) => texto.includes('registrarConcessaoProposta(')), ['runtime/autoridade-efeito.mjs'], 'só o módulo chama a API (o resto é teste)')
  assert.deepEqual(quem((texto) => texto.includes('concessoes.concessoes')), ['runtime/autoridade-efeito.mjs'])
})

test('costura com o consumidor do EN2.1 (publicação): preparo pela rotina com a concessão proposta pela API nega; a mesma vigente na fixture permite', async () => {
  await comCasa(async ({ casa, outraCasa }) => {
    const proposta = await autoridade.registrarConcessaoProposta(casa, {
      id: 'preparo-da-rotina-de-teste',
      escopo: { classes: ['B1'], alvos: [{ recurso: recursoDoPreparo('personalidade'), operacoes: [OPERACAO_PREPARAR], ambiente: 'casa' }] },
      limite: { quantidadePorCiclo: 1, versoes: [] },
      validade: { ...VALIDADE },
      canal: 'canal-autenticado-do-dono'
    })
    const item = { caminho: 'personalidade', identidade: 'a'.repeat(64) }
    const comProposta = await decidirPreparo(item, { casa })
    assert.deepEqual([comProposta.permitido, comProposta.motivo], [false, 'sem-concessao-registrada'])
    await gravarConcessoes(outraCasa, [{ ...proposta, estado: 'vigente' }])
    const comVigente = await decidirPreparo(item, { casa: outraCasa })
    assert.deepEqual([comVigente.permitido, comVigente.motivo, comVigente.consulta.concessao], [true, 'concessao-vigente', { id: 'preparo-da-rotina-de-teste', geracao: 1 }])
  })
})
