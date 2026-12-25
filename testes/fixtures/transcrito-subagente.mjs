import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Transcrito de subagente no formato do host (Claude Code): <projeto>/<sessao>/subagents/
// agent-<id>.jsonl, com o prompt recebido na primeira entrada `user`. O host cria esse arquivo
// depois do SubagentStart; os eventos trazem transcript_path = <projeto>/<sessao>.jsonl (sessão-mãe)
// e o SubagentStop traz agent_transcript_path. Conteúdo fictício.

export function transcritoDaSessao(raiz, sessionId) {
  return join(raiz, 'projeto-claude', `${sessionId}.jsonl`)
}

export function transcritoDoSubagente(raiz, sessionId, agentId) {
  return join(raiz, 'projeto-claude', sessionId, 'subagents', `agent-${agentId}.jsonl`)
}

// `agenteDoConteudo` só para o caso de defesa: arquivo de um agente com entradas de outro.
export async function gravarTranscritoSubagente(raiz, { sessionId, agentId, prompt, agenteDoConteudo = agentId }) {
  const caminho = transcritoDoSubagente(raiz, sessionId, agentId)
  await mkdir(join(raiz, 'projeto-claude', sessionId, 'subagents'), { recursive: true })
  const linhas = [
    { type: 'user', isSidechain: true, agentId: agenteDoConteudo, sessionId, message: { role: 'user', content: prompt } },
    { type: 'attachment', isSidechain: true, agentId: agenteDoConteudo, sessionId, attachment: { type: 'sintetico' } }
  ]
  await writeFile(caminho, `${linhas.map((linha) => JSON.stringify(linha)).join('\n')}\n`, 'utf8')
  return { transcriptPath: transcritoDaSessao(raiz, sessionId), agentTranscriptPath: caminho }
}

// O conteúdo do bloco do briefing, como o executor real o recebe no prompt.
export function briefingDoContexto(texto, etiqueta = 'failure-dispatch-briefing') {
  const bloco = new RegExp(`<${etiqueta}>\\n([\\s\\S]*?)\\n</${etiqueta}>`, 'u').exec(texto ?? '')
  if (!bloco) throw new Error(`Contexto sem o bloco ${etiqueta}.`)
  return bloco[1]
}
