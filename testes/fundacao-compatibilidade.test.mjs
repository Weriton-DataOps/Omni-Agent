// EN0.8 · Manifesto de compatibilidade e três classes de operação. Verdes: o manifesto válido passa e o
// inválido reprova com a mensagem do campo; raiz 0.38.5 com atual.json em 0.42.0 classifica release,
// eval e migração como incompatíveis; operação sem classe cai em incompatível só nela; o inventário
// aponta para código real de cada hook e do servir; esquema, documento e módulo dizem a mesma coisa.
// O hook de varredura consulta o manifesto (EN1.7, ligado). Abrir o banco não migra mais: a migração
// só sai pela porta de ativação (EN4.4, ligado).
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { arquivoDoBanco, comBanco, comBancoDaCasa } from '../runtime/casa/banco.mjs'
import { BANCOS } from '../runtime/casa/esquemas.mjs'
import {
  CLASSES,
  CONTRATO_COMPATIBILIDADE,
  DECISAO,
  OPERACOES,
  POLITICA,
  classificarOperacao,
  compararRaizes,
  documentoDoContrato,
  manifestoDaRaiz,
  validarAtual,
  validarManifesto
} from '../runtime/fundacao/compatibilidade.mjs'
import { tratarHookVarredura } from '../runtime/hook-varredura.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))

// Mensagens exatas registradas em contratos/fundacao/g0-todos-falhando.json.
const MSG_EN17_HOOK = 'EN1.7/AC11: o hook de varredura numa raiz antiga (0.38.5) com atual.json em 0.42.0 ainda roda eval, release e as etapas que exigem reinício; o manifesto manda não executar e avisar'
const MSG_EN44_MIGRACAO = 'EN4.4/AC28: abrir o banco pela casa (comBancoDaCasa) ainda aplica migrações; migração só pela porta de ativação, com backup'

// As duas raízes reais: 0.38.5 (a148480, a raiz presa do P1-1) e 0.42.0 (22c507f). Bancos medidos com
// `git show <sha>:runtime/casa/esquemas.mjs`: a 0.39.0 trouxe o actions.db; os outros coincidem.
const SHA_0385 = 'a14848056eb24086fd621ea73bb70afe6090aa56'
const SHA_0420 = '22c507f0fd10e256ffeb6cd16782bdeb14f8a049'
const BANCOS_0385 = { nucleo: 2, omni: 5, cofre: 1 }
const BANCOS_0420 = { nucleo: 2, omni: 5, cofre: 1, actions: 1 }
const CARREGADO_0385 = manifestoDaRaiz({ versao: '0.38.5', sha: SHA_0385, bancos: BANCOS_0385 })
const MANIFESTO_0420 = manifestoDaRaiz({ versao: '0.42.0', sha: SHA_0420, bancos: BANCOS_0420 })
const ATUAL_0420 = { versao: '0.42.0', sha: SHA_0420, manifesto: MANIFESTO_0420 }

const lerJson = async (...partes) => JSON.parse(await readFile(join(RAIZ_REPO, ...partes), 'utf8'))
const lerTexto = (relativo) => readFile(join(RAIZ_REPO, relativo), 'utf8')

test('manifesto válido passa; manifesto fora do contrato reprova com a mensagem do campo', () => {
  assert.deepEqual(validarManifesto(MANIFESTO_0420), { ok: true, erros: [] })
  assert.equal(validarManifesto(manifestoDaRaiz({ versao: '0.42.0', bancos: BANCOS_0420, modelo: 'modelo-opaco' })).ok, true)
  const semVersao = manifestoDaRaiz({ versao: '0.42.0', sha: SHA_0420, bancos: BANCOS_0420 })
  delete semVersao.raiz.versao
  assert.deepEqual(validarManifesto(semVersao).erros, ['manifesto.raiz.versao: ausente'])
  const politica = manifestoDaRaiz({ versao: '0.42.0', bancos: BANCOS_0420 })
  politica.politica.reinicio = 'automatico'
  assert.deepEqual(validarManifesto(politica).erros, ['manifesto.politica.reinicio: precisa ser "nunca-automatico" na v1'])
  const classe = manifestoDaRaiz({ versao: '0.42.0', bancos: BANCOS_0420 })
  classe.operacoes['varredura.personality-eval'] = 'liberada'
  assert.deepEqual(validarManifesto(classe).erros, ['manifesto.operacoes.varredura.personality-eval: precisa ser um de segura, incompativel, exige-reinicio'])
  assert.deepEqual(validarManifesto({ ...MANIFESTO_0420, extra: 1 }).erros, ['manifesto.extra: fora do contrato'])
  assert.deepEqual(validarManifesto({ ...MANIFESTO_0420, esquema: { bancos: { omni: -1 } } }).erros, ['manifesto.esquema.bancos.omni: precisa ser inteiro em 0..9007199254740991'])
  assert.deepEqual(validarManifesto(undefined).erros, ['manifesto: ausente'])
  assert.deepEqual(validarAtual({ versao: '0.42.0', sha: 'curto' }).erros, ['atual.sha: tamanho fora de 40..40'])
  assert.deepEqual(validarAtual({ ...ATUAL_0420, manifesto: { ...MANIFESTO_0420, modelo: 7 } }).erros, ['atual.manifesto.modelo: precisa ser texto ou null'])
})

// EN5.1 subiu o omni.db para a v6 (registro por turno do compositor): a 0.42.0 real segue com omni 5 e o
// código desta raiz declara a 0.42.0 mais essa migração, que só sobe pela porta (EN4.4).
test('o código desta raiz declara os bancos da 0.42.0 mais a v6 do omni.db (EN5.1)', () => {
  const doCodigo = Object.fromEntries(Object.entries(BANCOS).map(([nome, d]) => [nome, Math.max(0, ...d.migracoes.map((m) => m.versao))]))
  assert.deepEqual(doCodigo, { ...BANCOS_0420, omni: 6 })
})

test('raiz 0.38.5 com atual.json em 0.42.0 classifica release, eval e migração como incompatíveis', () => {
  const comparacao = compararRaizes(CARREGADO_0385, ATUAL_0420)
  assert.equal(comparacao.divergencia, 'esquema')
  assert.deepEqual(comparacao.motivos, ['versao', 'sha', 'banco:actions'])
  for (const id of ['varredura.operational-release', 'release-loaded.confirmar-releases', 'varredura.personality-eval', 'casa.migrar-banco-ao-abrir']) {
    const r = classificarOperacao(id, { carregado: CARREGADO_0385, atual: ATUAL_0420 })
    assert.equal(r.classe, 'incompativel', id)
    assert.equal(r.decisao, 'recusar', id)
    assert.equal(r.avisar, true, id)
  }
  const segura = classificarOperacao('contexto.montar-contexto', { carregado: CARREGADO_0385, atual: ATUAL_0420 })
  assert.equal(segura.decisao, 'executar-e-avisar')
  const reinicio = classificarOperacao('varredura.durable-missions', { carregado: CARREGADO_0385, atual: ATUAL_0420 })
  assert.equal(reinicio.decisao, 'recusar-e-pedir-reinicio')
  assert.ok(Object.values(DECISAO).every((linha) => !Object.values(linha).some((d) => /reinic(iar|ia)-sozinh/.test(d))))
})

test('operação sem classe cai em incompatível, falha fechada só naquela operação', () => {
  const r = classificarOperacao('varredura.etapa-nova', { carregado: CARREGADO_0385, atual: ATUAL_0420 })
  assert.deepEqual(r, {
    operacao: 'varredura.etapa-nova',
    classe: 'incompativel',
    conhecida: false,
    divergencia: 'esquema',
    decisao: 'recusar',
    avisar: true,
    motivos: ['versao', 'sha', 'banco:actions', 'operacao-sem-classe']
  })
  assert.equal(classificarOperacao('varredura.daily-scan', { carregado: CARREGADO_0385, atual: ATUAL_0420 }).decisao, 'executar-e-avisar')
  const semDivergencia = classificarOperacao('varredura.etapa-nova', { carregado: MANIFESTO_0420, atual: ATUAL_0420 })
  assert.equal(semDivergencia.classe, 'incompativel')
  assert.equal(semDivergencia.decisao, 'executar')
})

test('divergência: mesma raiz roda tudo; só a raiz mudou deixa exige-reinício rodar; sem saber, fecha', () => {
  const mesma = classificarOperacao('varredura.personality-eval', { carregado: MANIFESTO_0420, atual: ATUAL_0420 })
  assert.equal(mesma.divergencia, 'nenhuma')
  assert.equal(mesma.decisao, 'executar')
  assert.equal(mesma.avisar, false)
  const soRaiz = manifestoDaRaiz({ versao: '0.41.3', sha: 'f'.repeat(40), bancos: BANCOS_0420 })
  assert.deepEqual(compararRaizes(soRaiz, ATUAL_0420), { divergencia: 'raiz', motivos: ['versao', 'sha'] })
  assert.equal(classificarOperacao('varredura.durable-missions', { carregado: soRaiz, atual: ATUAL_0420 }).decisao, 'executar-e-avisar')
  assert.equal(classificarOperacao('varredura.operational-release', { carregado: soRaiz, atual: ATUAL_0420 }).decisao, 'recusar')
  assert.deepEqual(compararRaizes(MANIFESTO_0420, { versao: '0.42.0' }), { divergencia: 'indeterminada', motivos: ['atual-ilegivel'] })
  assert.deepEqual(compararRaizes(soRaiz, { versao: '0.42.0', sha: SHA_0420 }), { divergencia: 'indeterminada', motivos: ['versao', 'sha', 'sem-manifesto-instalado'] })
  assert.equal(classificarOperacao('varredura.durable-missions', { carregado: soRaiz, atual: { versao: '0.42.0', sha: SHA_0420 } }).decisao, 'recusar-e-pedir-reinicio')
  assert.deepEqual(compararRaizes({ raiz: 'ruim' }, ATUAL_0420), { divergencia: 'indeterminada', motivos: ['manifesto-carregado-invalido'] })
  const outroModelo = { ...ATUAL_0420, manifesto: { ...MANIFESTO_0420, modelo: 'modelo-novo' } }
  assert.deepEqual(compararRaizes(MANIFESTO_0420, outroModelo), { divergencia: 'nenhuma', motivos: ['modelo'] })
})

test('inventário: cada hook e o servir têm operações que apontam para código real', async () => {
  const hooks = await lerJson('hooks', 'hooks.json')
  const eventosPorArquivo = new Map()
  for (const [evento, grupos] of Object.entries(hooks.hooks)) {
    for (const grupo of grupos) {
      for (const h of grupo.hooks) {
        const arquivo = h.args[0].replace('${CLAUDE_PLUGIN_ROOT}/', '')
        if (!eventosPorArquivo.has(arquivo)) eventosPorArquivo.set(arquivo, new Set())
        eventosPorArquivo.get(arquivo).add(evento)
      }
    }
  }
  assert.deepEqual([...eventosPorArquivo.keys()].sort(), ['runtime/hook-contexto.mjs', 'runtime/hook-reconciliacao.mjs', 'runtime/hook-release-loaded.mjs', 'runtime/hook-varredura.mjs'])
  const ids = OPERACOES.map((o) => o.id)
  assert.equal(new Set(ids).size, ids.length, 'ID de operação repetido')
  for (const arquivo of eventosPorArquivo.keys()) {
    assert.ok(OPERACOES.some((o) => o.origem.arquivo === arquivo), `hook sem operação inventariada: ${arquivo}`)
  }
  for (const o of OPERACOES) {
    assert.ok(CLASSES.includes(o.classe), o.id)
    assert.ok((await lerTexto(o.origem.arquivo)).includes(o.origem.marca), `marca ausente no código: ${o.id}`)
    if (o.origem.tipo === 'hook') {
      for (const g of o.origem.gatilhos) assert.ok(eventosPorArquivo.get(o.origem.arquivo).has(g), `${o.id}: ${g} não dispara ${o.origem.arquivo}`)
    }
  }
  const etapas = [...(await lerTexto('runtime/hook-varredura.mjs')).matchAll(/id: '([a-z-]+)'/g)].map((m) => m[1])
  assert.deepEqual(etapas.filter((e) => !ids.includes(`varredura.${e}`)), [], 'etapa da varredura sem classe')
  assert.ok(OPERACOES.some((o) => o.origem.tipo === 'servir' && o.origem.arquivo === 'runtime/servir.mjs'))
  for (const rota of ['GET /v1/saude', 'GET /v1/agentes', 'GET /v1/despachos', 'POST /v1/despachos', 'GET /v1/actions/*', 'POST /v1/actions/*', 'PATCH /v1/actions/*']) {
    assert.ok(OPERACOES.some((o) => o.origem.gatilhos.includes(rota)), `rota sem classe: ${rota}`)
  }
})

test('paridade: esquema, documento da política e módulo do manifesto dizem a mesma coisa', async () => {
  const esquema = await lerJson('contratos', 'fundacao', 'compatibilidade.schema.json')
  assert.deepEqual(esquema.required, ['schemaVersion', 'contract', 'raiz', 'esquema', 'politica', 'modelo', 'operacoes'])
  assert.equal(esquema.additionalProperties, false)
  assert.equal(esquema.properties.contract.const, CONTRATO_COMPATIBILIDADE)
  assert.deepEqual(esquema.properties.operacoes.additionalProperties.enum, CLASSES)
  assert.deepEqual(esquema.properties.politica.required, Object.keys(POLITICA))
  for (const [chave, valor] of Object.entries(POLITICA)) assert.deepEqual(esquema.properties.politica.properties[chave].const, valor, chave)
  const documento = await lerJson('contratos', 'fundacao', 'compatibilidade.json')
  assert.deepEqual(documento, JSON.parse(JSON.stringify(documentoDoContrato())))
  // Aplicadores ligados (EN1.7, EN4.1, EN4.4) apontam para módulo real com a exportação; os demais seguem null até a EN dona.
  for (const [regra, aplicador] of Object.entries(documento.aplicacao)) {
    if (aplicador.modulo === null) continue
    const modulo = await import(new URL(`../${aplicador.modulo}`, import.meta.url))
    assert.equal(typeof modulo[aplicador.exportacao], 'function', regra)
  }
  assert.deepEqual(Object.entries(documento.aplicacao).filter(([, a]) => a.modulo !== null).map(([r]) => r), ['hook-consulta-manifesto', 'manifesto-aplicado-na-trava', 'migracao-so-pela-porta'])
})

test('hook de varredura na raiz antiga não roda eval nem release e avisa', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g0-compat-'))
  const rodadas = []
  const etapa = (id) => async () => {
    rodadas.push(id)
    return { ok: true }
  }
  try {
    const saida = await tratarHookVarredura({ hook_event_name: 'Stop', session_id: 'sessao-teste-compat' }, {}, {
      casaDoOmni: () => casa,
      withMaintenanceLock: (_casa, operacao) => operacao(),
      varrerAtividadesDoDia: etapa('daily-scan'),
      auditarSaudeSistema: etapa('system-audit'),
      processarFilaEvalPersonalidade: etapa('personality-eval'),
      processarReleasePendenteMelhoria: etapa('operational-release'),
      sincronizarMissoesDuraveis: etapa('durable-missions'),
      sincronizarAprendizadoOperacional: etapa('operational-learning'),
      registrarTelemetriaAutocorrecao: async () => undefined,
      compatibilidade: { carregado: CARREGADO_0385, atual: ATUAL_0420 }
    })
    const naoPodiam = rodadas.filter((id) =>
      classificarOperacao(`varredura.${id}`, { carregado: CARREGADO_0385, atual: ATUAL_0420 }).decisao.startsWith('recusar'))
    assert.deepEqual(naoPodiam, [], MSG_EN17_HOOK)
    // EN1.7: a segura roda e a saída avisa o que ficou de fora, migração incluída; nada reinicia.
    assert.deepEqual(rodadas, ['daily-scan'])
    assert.equal(saida.compatibilidade.divergencia, 'esquema')
    assert.deepEqual(saida.compatibilidade.recusadas.map((r) => r.operacao), [
      'varredura.system-audit', 'varredura.personality-eval', 'varredura.operational-release',
      'varredura.durable-missions', 'varredura.operational-learning', 'casa.migrar-banco-ao-abrir'
    ])
    assert.match(saida.systemMessage, /raiz 0\.38\.5 e a instalada é 0\.42\.0/)
    assert.match(saida.systemMessage, /nada foi reiniciado/)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})

// EN4.4: banco inexistente ainda nasce no esquema atual ao abrir (criação inicial, sem dado a perder);
// o que a abertura não faz mais é subir um banco que já existe. Por isso o banco aqui já existe, na v1.
test('abrir o banco pela casa não migra: migração só pela porta de ativação', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-g0-compat-banco-'))
  try {
    const env = { OMNI_CASA_BANCO: join(casa, 'banco') }
    comBanco(arquivoDoBanco(casa, 'omni', env), BANCOS.omni.migracoes.slice(0, 1), () => undefined, env)
    const aplicadas = comBancoDaCasa(casa, 'omni', (db) => {
      const tabela = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_migracoes'").get()
      return tabela ? db.prepare('SELECT COUNT(*) AS n FROM _migracoes').get().n : 0
    }, env)
    assert.equal(aplicadas, 1, MSG_EN44_MIGRACAO)
  } finally {
    await rm(casa, { recursive: true, force: true })
  }
})
