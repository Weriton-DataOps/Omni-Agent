// EN3.2 · Ler não grava no caminho quente do UserPromptSubmit (revisão do #43, item 3: latência perto do
// limite de 10 s do host). Com a trava do ciclo ocupada, o turno esperava três vezes a mesma trava em
// fila (observador, aprendizado e contexto da memória, cerca de 2 s cada) e chegava a 8,6 s numa cópia
// da casa e a 9,8 s em uso real. Dois desses só LEEM o ciclo: o contexto do turno e o aprendizado
// operacional. Aqui eles leem sem a trava (o gravador troca o arquivo inteiro por rename, então a
// leitura vê o ciclo anterior ou o novo) e sem regravar; quem grava continua esperando e falha fechado
// com o código estável. A trava fica segurada o teste inteiro: quem a tomasse lançaria.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ativarAprendizadosOperacionais } from '../runtime/automacao-melhorias.mjs'
import { lerCicloOperacional, observarEvento } from '../runtime/ciclo-operacional.mjs'
import { montarContexto } from '../runtime/contexto.mjs'

test('com a trava do ciclo ocupada, o contexto do turno e o aprendizado leem sem esperar nem regravar; o gravador segue falhando fechado', async () => {
  const casa = await mkdtemp(join(tmpdir(), 'omni-ler-sem-trava-'))
  try {
    await observarEvento(casa, { eventType: 'tool-success', sessionId: 'sessao-ler-sem-trava', evidenceId: 'evento-antes-da-trava', summary: 'antes da trava' })
    const ciclo = join(casa, 'runs', 'operational-cycle.json')
    const bytesAntes = await readFile(ciclo, 'utf8')
    const mtimeAntes = (await stat(ciclo)).mtimeMs
    await writeFile(join(casa, 'runs', 'operational-cycle.lock'), 'gravador sintetico\n', { flag: 'wx' })

    let contexto = null
    await assert.doesNotReject(async () => {
      contexto = await montarContexto(casa, { intent: 'Onde paramos e qual é o próximo passo?' })
    }, 'o contexto do turno lê o ciclo sem a trava')
    assert.equal(typeof contexto?.routing?.selected, 'string', 'a projeção da memória saiu')
    let aprendizado = null
    await assert.doesNotReject(async () => {
      aprendizado = await ativarAprendizadosOperacionais(casa)
    }, 'o aprendizado lê as candidatas sem a trava')
    assert.deepEqual(aprendizado, { result: 'idle', memoryIds: [] })

    // Quem toma a trava (o leitor que regrava e o gravador) espera a trava inteira e falha fechado.
    await assert.rejects(lerCicloOperacional(casa), { code: 'OMNI_CICLO_TRAVA_OCUPADA' })
    await assert.rejects(
      observarEvento(casa, { eventType: 'tool-success', sessionId: 'sessao-ler-sem-trava', evidenceId: 'evento-com-a-trava' }),
      { code: 'OMNI_CICLO_TRAVA_OCUPADA' }
    )
    assert.equal(await readFile(ciclo, 'utf8'), bytesAntes, 'ler não regravou o ciclo')
    assert.equal((await stat(ciclo)).mtimeMs, mtimeAntes)
  } finally {
    await rm(casa, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})
