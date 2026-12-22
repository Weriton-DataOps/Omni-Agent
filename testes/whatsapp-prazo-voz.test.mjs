// O prazo da transcrição local cresce com o áudio (porte do veredito do plano 6b, 22/12/2026): o teto fixo
// de 3 min matava todo áudio de voz acima de ~5 min de fala.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { minutosDoPrazo, PRAZO_PADRAO_MS, PRAZO_TETO_MS, prazoLocal } from '../servicos/whatsapp/omni/prazo-voz.mjs'

// Opus do WhatsApp a ~20 kbit/s dá ~2,5 kB por segundo de fala.
const fala = (minutos) => Buffer.alloc(Math.round(minutos * 60 * 2500))

test('áudio curto fica nos 3 min de sempre', () => {
  assert.equal(PRAZO_PADRAO_MS, 180_000)
  assert.equal(prazoLocal(Buffer.alloc(0)), 180_000)
  assert.ok(prazoLocal(fala(0.5)) < 4 * 60_000)
})

test('10,5 min de fala ganham mais que os 339 s medidos com o beam 5', () => {
  const prazo = prazoLocal(fala(10.5))
  assert.ok(prazo > 339_000, `prazo ${prazo} ms`)
  // 1x a duração (superestimada por contar 2 kB/s) + 3 min
  assert.equal(prazo, 180_000 + Math.round(fala(10.5).length / 2000) * 1000)
})

test('o prazo cresce com o áudio e para no teto de 30 min', () => {
  assert.ok(prazoLocal(fala(6)) > prazoLocal(fala(5)))
  assert.equal(PRAZO_TETO_MS, 30 * 60_000)
  assert.equal(prazoLocal(fala(60)), PRAZO_TETO_MS)
  assert.equal(prazoLocal(Buffer.alloc(24 * 1024 * 1024)), PRAZO_TETO_MS)
})

test('entrada em texto conta os bytes do texto, e nada vira prazo negativo', () => {
  assert.equal(prazoLocal('x'.repeat(20_000)), 190_000)
  assert.equal(prazoLocal(undefined), 180_000)
  assert.equal(minutosDoPrazo(prazoLocal(fala(10.5))), Math.round(prazoLocal(fala(10.5)) / 60_000))
})

test('a transcrição local usa o prazo do áudio e o Python usa beam 1 com threads por núcleo físico', () => {
  const config = readFileSync(new URL('../servicos/whatsapp/omni/config.mjs', import.meta.url), 'utf8')
  assert.match(config, /'transcrever', prazoLocal\(entrada\)\)/)
  assert.doesNotMatch(config, /setTimeout\([^\n]*180_000\)/, 'nenhum teto fixo de 3 min sobrou no rodarVoz')
  const python = readFileSync(new URL('../servicos/whatsapp/omni/transcrever-local.py', import.meta.url), 'utf8')
  assert.match(python, /beam_size=1\b/)
  assert.doesNotMatch(python, /beam_size=5/)
  assert.equal((python.match(/cpu_threads=threads/g) ?? []).length, 2)
})
