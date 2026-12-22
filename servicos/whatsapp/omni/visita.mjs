// Como a ponte acorda a visita do Actions: pela tarefa nativa omni/actions-visita (o Actions é do Omni desde
// 22/12/2026), rodada pelo tarefa-agente.mjs da mesma versão instalada — a trava, o teto e o registro moram lá.
// Módulo à parte porque a ponte tem efeito colateral no import e o teste precisa só do comando.
import { fileURLToPath } from 'node:url'

const TAREFA_AGENTE = fileURLToPath(new URL('../../../runtime/tarefa-agente.mjs', import.meta.url))

export function comandoDaVisita(motivo) {
  return [process.execPath, [TAREFA_AGENTE, 'rodar', 'omni', 'actions-visita', '--motivo', String(motivo)]]
}
