import assert from 'node:assert/strict'
import test from 'node:test'

import { AGENTE_DA_PONTE, CHAVE_DA_PONTE, criarAmbienteDoAgente } from '../runtime/casa/ambiente-agente.mjs'

const SEGREDO = 'token-da-ponte-que-nunca-aparece-em-log'

function preparar({ ligada = true, token = () => SEGREDO } = {}) {
  const logs = []
  const degradadas = []
  const pedidos = []
  const chaves = []
  const ambiente = criarAmbienteDoAgente({
    chaveLigada: (chave) => { chaves.push(chave); return typeof ligada === 'function' ? ligada() : ligada },
    token: (agente, papel) => { pedidos.push(`${agente}/${papel}`); return token() },
    log: (texto) => logs.push(texto),
    degradar: (operacao, erro) => degradadas.push({ operacao, erro })
  })
  return { ambiente, logs, degradadas, pedidos, chaves }
}

test('o agente da ponte e a chave são os do contrato', () => {
  assert.equal(AGENTE_DA_PONTE, 'oraculo')
  assert.equal(CHAVE_DA_PONTE, 'ponte-vigia')
})

test('com a chave ligada, só o filho do oraculo recebe PONTE_VIGIA e o token do cofre', () => {
  const p = preparar()
  const extra = p.ambiente(AGENTE_DA_PONTE)
  assert.deepEqual(Object.keys(extra), ['PONTE_VIGIA', 'ORACULO_TOKEN'])
  assert.equal(extra.PONTE_VIGIA, 'ligar')
  assert.equal(extra.ORACULO_TOKEN, SEGREDO)
  assert.deepEqual(p.chaves, [CHAVE_DA_PONTE])
  assert.deepEqual(p.pedidos, [`${AGENTE_DA_PONTE}/ponte`], 'o token é o do escopo ponte, pelo cofre')
  assert.ok(!p.logs.join('\n').includes(SEGREDO), p.logs.join('\n'))
  assert.deepEqual(p.degradadas, [])
})

test('outro agente não recebe nada e nem faz o cofre abrir', () => {
  const p = preparar()
  for (const agente of ['overcore', 'falso', 'oraculo-2']) assert.deepEqual(p.ambiente(agente), {}, agente)
  assert.deepEqual(p.pedidos, [])
  assert.deepEqual(p.chaves, [], 'sem o agente da ponte, nem a chave é lida')
})

test('chave desligada: nada no ambiente e o cofre não é aberto (sem linha em usos)', () => {
  const p = preparar({ ligada: false })
  assert.deepEqual(p.ambiente(AGENTE_DA_PONTE), {})
  assert.deepEqual(p.chaves, [CHAVE_DA_PONTE])
  assert.deepEqual(p.pedidos, [], 'chave desligada não abre o cofre')
  assert.deepEqual(p.degradadas, [], 'desligada de propósito não é degradação')
})

test('token ausente: sobe sem vigia, registra degradação e não derruba nada', () => {
  const erro = new Error('Não há credencial chamada api/oraculo/ponte.')
  erro.code = 'inexistente'
  const p = preparar({ token: () => { throw erro } })
  assert.deepEqual(p.ambiente(AGENTE_DA_PONTE), {}, 'sem token, sobe SEM vigia')
  assert.deepEqual(p.degradadas.map((d) => d.operacao), ['servir.ponte-vigia'])
  assert.equal(p.degradadas[0].erro, erro)
  assert.match(p.logs.join('\n'), /sem vigia/)
  assert.ok(!p.logs.join('\n').includes(SEGREDO))
})

test('token vazio ou fora de formato vale como ausente', () => {
  for (const valor of ['', null, undefined, 123, 'com espaço']) {
    const p = preparar({ token: () => valor })
    assert.deepEqual(p.ambiente(AGENTE_DA_PONTE), {}, JSON.stringify(valor))
    assert.deepEqual(p.degradadas.map((d) => d.operacao), ['servir.ponte-vigia'], JSON.stringify(valor))
  }
})

test('chave ilegível (nucleo.db fora do ar) não derruba o servir: sobe sem vigia', () => {
  const p = preparar({ ligada: () => { throw new Error('nucleo.db indisponível') } })
  assert.deepEqual(p.ambiente(AGENTE_DA_PONTE), {})
  assert.deepEqual(p.pedidos, [])
  assert.deepEqual(p.degradadas.map((d) => d.operacao), ['servir.ponte-vigia'])
})
