// Quanto tempo a voz tem para terminar. Módulo à parte, sem efeito no import, para o teste medir só a conta.
//
// A OpenAI responde rápido: 3 min bastam. A transcrição local não: o prazo cresce com o áudio, porque um teto
// fixo de 3 min matava todo áudio acima de ~5 min de fala (10/11/2026: 10,5 min de fala levaram 339 s com
// beam 5 e a CPU a 50%; 136 s com beam 1). Voz do WhatsApp é opus a ~20 kbit/s (~2,5 kB/s); contar 2 kB/s
// superestima a duração de propósito, e o prazo dá 1x a duração + 3 min, com teto de 30 min.
export const PRAZO_PADRAO_MS = 180_000
export const PRAZO_TETO_MS = 30 * 60_000

export function prazoLocal(entrada) {
  const bytes = Buffer.isBuffer(entrada) ? entrada.length : Buffer.byteLength(String(entrada ?? ''))
  return Math.min(PRAZO_TETO_MS, PRAZO_PADRAO_MS + Math.round(bytes / 2000) * 1000)
}

export const minutosDoPrazo = (prazo) => Math.round(prazo / 60_000)
