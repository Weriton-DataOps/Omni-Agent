// EN5.14-r2 · revisão externa do saneamento: a volta (automática e explícita) nunca perde alteração posterior.
// (a) veto concorrente gravado depois da gravação não é perdido e nenhum destino antigo volta; (b) volta explícita
// com foto obsoleta não sobrescreve a mudança posterior (CAS sob a trava: alvo-mudou, sem efeito); (c) volta na
// casa real sem concessão é recusada sem efeito, pelo mesmo avaliador do aplicar; (d) sem concorrência, aplicar e
// voltar continua dando o antes byte a byte. Tudo em casa temporária (mkdtemp) com dados fictícios; nada lê nem
// grava a casa real: a "casa real" de (c) é uma pasta temporária apontada por APPDATA.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm as removeFixture, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { ORIGEM_ROTINA, origemDoDono } from '../runtime/autoridade-efeito.mjs'
import {
  caminhoDoRegistroEntidades,
  chaveDaCandidata,
  enfileirarItemDaFila,
  idDaEntidade,
  lerRegistroEntidades,
  registrarEntidadeDaCandidata,
  vetarEntidadeDoRecibo
} from '../runtime/registro-entidades.mjs'
import * as san from '../runtime/saneamento-destinos.mjs'
import { concessaoDeTeste, gravarConcessoes } from './autoridade-fixture.mjs'

const rm = (path, options) => removeFixture(path, { ...options, maxRetries: 8, retryDelay: 25 })
const sha = (texto) => createHash('sha256').update(texto).digest('hex')
const AT = '2031-04-01T00:00:00.000Z'
const AT2 = '2031-04-02T00:00:00.000Z'
const AT3 = '2031-04-03T00:00:00.000Z'
// Sem APPDATA nem LOCALAPPDATA: a casa temporária nunca é confundida com a real.
const ENV = Object.freeze({})

function candidata(id, statement, campos = {}) {
  return {
    id, category: 'owner-correction', destination: 'operational-rule', statement, status: 'ready',
    artifactRef: null, installedReadback: null, loadedReadback: null, supersededBy: null,
    createdAt: '2031-03-01T00:00:00.000Z', updatedAt: '2031-03-01T00:00:00.000Z', ...campos
  }
}

const A = candidata('improvement-00000000-0000-4000-8000-0000000001a1', 'Candidata A aberta ficticia.')
const B = candidata('improvement-00000000-0000-4000-8000-0000000001a2', 'Candidata B aberta ficticia.')
const refA = idDaEntidade(chaveDaCandidata(A))
const refB = idDaEntidade(chaveDaCandidata(B))
const RECIBO_VETO_A = Object.freeze({ id: 'receipt-00000000-0000-4000-8000-0000000001d1', entityId: refA, status: 'vetoed', kind: 'improvement', at: AT2 })

// O veto do dono pelo código de hoje: a entidade da candidata e o veto do recibo, cada um sob a trava do registro.
async function vetarA(casa, at) {
  await registrarEntidadeDaCandidata(casa, A, { at })
  return vetarEntidadeDoRecibo(casa, RECIBO_VETO_A, { at })
}

async function gravarJson(casa, rel, valor) {
  const arquivo = join(casa, ...rel.split('/'))
  await mkdir(dirname(arquivo), { recursive: true })
  await writeFile(arquivo, `${JSON.stringify(valor, null, 2)}\n`, 'utf8')
}

const gravarCiclo = (casa, candidatas) => gravarJson(casa, 'runs/operational-cycle.json', { schemaVersion: 7, improvementCandidates: candidatas, delegations: [] })

async function montar(raizTemp, { casa = join(raizTemp, 'casa'), comRegistro = true } = {}) {
  await gravarCiclo(casa, [A, B])
  // Registro já existente (com uma pendência na fila), para a foto do antes não ser "ausente".
  if (comRegistro) {
    await enfileirarItemDaFila(casa, { kind: 'permission-denied', signature: 'assinatura-ficticia-r2', reason: 'recusa de permissao ficticia', toolName: 'Bash' }, { at: AT })
  }
  return casa
}

const brutoDoRegistro = async (casa) => {
  const caminho = caminhoDoRegistroEntidades(casa)
  return existsSync(caminho) ? readFile(caminho, 'utf8') : null
}
const destino = (registro, ref) => registro.sanitation?.destinations.find((item) => item.ref === ref) ?? null

async function comCasa(trabalho) {
  const raizTemp = await mkdtemp(join(tmpdir(), 'omni-en514r2-'))
  try {
    return await trabalho(raizTemp)
  } finally {
    await rm(raizTemp, { recursive: true, force: true })
  }
}

test('EN5.14-r2 (a) veto concorrente gravado depois da gravação não é perdido e nenhum destino antigo volta', async () => {
  await comCasa(async (raizTemp) => {
    const casa = await montar(raizTemp)
    const primeira = await san.aplicarDestinosDoSaneamento(casa, { at: AT, env: ENV })
    assert.equal(primeira.result, 'aplicado')
    assert.equal(destino(await lerRegistroEntidades(casa), refB)?.destination, 'fila-canonica')
    // A fonte avança: B é substituída, a recontagem muda o destino dela para arquivada.
    await gravarCiclo(casa, [A, { ...B, status: 'superseded' }])
    let veto = null
    const segunda = await san.aplicarDestinosDoSaneamento(casa, {
      at: AT2, env: ENV,
      // O dono veta A por outro escritor (que respeita a trava) logo depois da gravação dos destinos.
      aposGravar: async () => { veto = await vetarA(casa, AT2) }
    })
    assert.equal(veto?.result, 'linked', 'o veto concorrente foi gravado')
    const lido = await lerRegistroEntidades(casa)
    const entidadeA = lido.entities.find((item) => item.id === refA)
    assert.equal(entidadeA?.status, 'vetada', 'o veto do dono continua no registro (decisão ativa preservada)')
    assert.equal(entidadeA?.decision?.receiptId, RECIBO_VETO_A.id)
    assert.equal(destino(lido, refB)?.destination, 'arquivada', 'o destino antigo (fila-canonica) não volta')
    assert.deepEqual(destino(lido, refB)?.history.map((h) => h.destination), ['fila-canonica'])
    assert.equal(lido.queue.length, 1, 'a fila segue intacta')
    assert.equal(segunda.result, 'aplicado', 'escritor posterior não é divergência de readback')
    // A recontagem seguinte honra o veto: A vira vetada e não volta.
    const terceira = await san.aplicarDestinosDoSaneamento(casa, { at: AT3, env: ENV })
    assert.equal(terceira.result, 'aplicado')
    assert.equal(destino(await lerRegistroEntidades(casa), refA)?.destination, 'vetada')
  })
})

test('EN5.14-r2 (b) volta explícita com foto obsoleta não sobrescreve a mudança posterior (alvo-mudou, sem efeito)', async () => {
  await comCasa(async (raizTemp) => {
    const casa = await montar(raizTemp)
    const aplicado = await san.aplicarDestinosDoSaneamento(casa, { at: AT, env: ENV })
    assert.equal(aplicado.result, 'aplicado')
    // Depois da aplicação: o dono veta A e uma recusa nova entra na fila.
    assert.equal((await vetarA(casa, AT2)).result, 'linked')
    await enfileirarItemDaFila(casa, { kind: 'permission-denied', signature: 'assinatura-posterior-r2', reason: 'recusa posterior ficticia', toolName: 'Edit' }, { at: AT2 })
    const posterior = await brutoDoRegistro(casa)
    const voltou = await san.voltarDestinosDoSaneamento(casa, aplicado.volta, { env: ENV })
    assert.equal(voltou.result, 'volta-recusada', 'a volta não restaura por cima de mudança posterior')
    assert.equal(voltou.motivo, 'alvo-mudou')
    assert.equal(await brutoDoRegistro(casa), posterior, 'o registro segue byte a byte o posterior')
    const lido = await lerRegistroEntidades(casa)
    assert.equal(lido.entities.find((item) => item.id === refA)?.status, 'vetada', 'o veto posterior continua')
    assert.equal(lido.queue.length, 2, 'a fila posterior continua')
    assert.equal(destino(lido, refA)?.destination, 'fila-canonica', 'os destinos gravados ficam (a volta fica pendente)')
  })
})

test('EN5.14-r2 (c) volta na casa real passa pelo avaliador: sem confirmação, sem origem ou sem concessão, recusa sem efeito', async () => {
  await comCasa(async (raizTemp) => {
    // A "casa real" é sintética: APPDATA aponta para a pasta temporária do teste.
    const envReal = Object.freeze({ APPDATA: raizTemp })
    const casa = await montar(raizTemp, { casa: join(raizTemp, 'omni') })
    // Aplicado fora da regra da casa real (env vazio); a volta é pedida como casa real.
    const antes = await brutoDoRegistro(casa)
    const aplicado = await san.aplicarDestinosDoSaneamento(casa, { at: AT, env: ENV })
    assert.equal(aplicado.result, 'aplicado')
    const depois = await brutoDoRegistro(casa)
    const semConfirmacao = await san.voltarDestinosDoSaneamento(casa, aplicado.volta, { env: envReal })
    assert.equal(semConfirmacao.result, 'volta-recusada')
    assert.equal(semConfirmacao.motivo, 'casa-real-desligada')
    const semOrigem = await san.voltarDestinosDoSaneamento(casa, aplicado.volta, { env: envReal, confirmacao: san.CONFIRMACAO_CASA_REAL })
    assert.equal(semOrigem.result, 'volta-recusada')
    assert.equal(semOrigem.motivo, 'sem-origem')
    for (const origem of [ORIGEM_ROTINA, origemDoDono('sessao-pc-do-dono')]) {
      const semConcessao = await san.voltarDestinosDoSaneamento(casa, aplicado.volta, {
        env: envReal, confirmacao: san.CONFIRMACAO_CASA_REAL, autoridade: { origem: { ...origem } }
      })
      assert.equal(semConcessao.result, 'volta-recusada', `o avaliador nega a volta sem concessão (${origem.modo})`)
      assert.equal(semConcessao.motivo, 'sem-concessao-registrada')
    }
    assert.equal(await brutoDoRegistro(casa), depois, 'nada restaurado na casa real')
    // Com a concessão vigente (B2, o recurso e a operação do saneamento), o mesmo avaliador libera a volta.
    await gravarConcessoes(casa, [concessaoDeTeste({
      id: 'concessao-saneamento-r2', classes: ['B2'],
      alvos: [{ recurso: 'omni-registro-entidades', operacoes: [san.OPERACAO_SANEAMENTO], ambiente: 'casa' }]
    })])
    const comConcessao = await san.voltarDestinosDoSaneamento(casa, aplicado.volta, {
      env: envReal, confirmacao: san.CONFIRMACAO_CASA_REAL, autoridade: { origem: { ...ORIGEM_ROTINA } }
    })
    assert.equal(comConcessao.result, 'voltou')
    assert.equal(await brutoDoRegistro(casa), antes, 'voltou ao antes byte a byte')
  })
})

test('EN5.14-r2 (d) caminho feliz: sem concorrência, aplicar e voltar dá o antes byte a byte (registro existente e ausente)', async () => {
  for (const comRegistro of [true, false]) {
    await comCasa(async (raizTemp) => {
      const casa = await montar(raizTemp, { comRegistro })
      const antes = await brutoDoRegistro(casa)
      assert.equal(antes === null, !comRegistro)
      const aplicado = await san.aplicarDestinosDoSaneamento(casa, { at: AT, env: ENV })
      assert.equal(aplicado.result, 'aplicado')
      const gravado = await brutoDoRegistro(casa)
      assert.equal(aplicado.hashes.depois, sha(gravado), 'o hash do depois é o do registro lido de volta')
      assert.equal(aplicado.volta.depois, sha(gravado), 'a volta leva o hash do depois para a conferência')
      // Volta sem o hash do depois (formato antigo) não restaura às cegas.
      const { depois: _semDepois, ...antiga } = aplicado.volta
      const recusada = await san.voltarDestinosDoSaneamento(casa, antiga, { env: ENV })
      assert.equal(recusada.result, 'volta-recusada')
      assert.equal(recusada.motivo, 'sem-hash-do-depois')
      assert.equal(await brutoDoRegistro(casa), gravado)
      const voltou = await san.voltarDestinosDoSaneamento(casa, aplicado.volta, { env: ENV })
      assert.equal(voltou.result, 'voltou')
      assert.equal(await brutoDoRegistro(casa), antes, `voltou ao antes byte a byte (registro ${comRegistro ? 'existente' : 'ausente'})`)
    })
  }
})
