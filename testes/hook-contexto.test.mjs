import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { caminhoDaAutomacaoFalhas } from '../runtime/automacao-falhas.mjs'
import {
  contextoAdicional,
  limitarContextoAdicional,
  tratarHook
} from '../runtime/hook-contexto.mjs'
import { lembrarExplicitamente, lerMemoria } from '../runtime/memoria.mjs'
import { caminhoDaCoberturaAoVivo } from '../runtime/varredura-diaria.mjs'
import { registrarFalha } from '../runtime/falhas.mjs'
import { lerAuditoriaAutocorrecao } from '../runtime/auditoria-autocorrecao.mjs'
import {
  lerFeedbackPersonalidade,
  registrarUltimaRespostaPersonalidade
} from '../runtime/feedback-personalidade.mjs'
import {
  atualizarDelegacao,
  lerCicloOperacional,
  prepararDelegacao
} from '../runtime/ciclo-operacional.mjs'
import { briefingDoContexto, gravarTranscritoSubagente } from './fixtures/transcrito-subagente.mjs'
import { EVIDENCE_BOUNDARY_RULE } from '../dist/application/build-turn-context/build-hook-context.js'

const hookCli = fileURLToPath(new URL('../runtime/hook-contexto.mjs', import.meta.url))

test('contexto adicional preserva todos os blocos nomeados na ordem sem coercao de objeto', () => {
  const sentinels = {
    persona: 'SENTINEL_PERSONA',
    projection: 'SENTINEL_PROJECTION',
    persistentDirection: 'SENTINEL_PERSISTENT_DIRECTION',
    turnAdjustment: 'SENTINEL_TURN_ADJUSTMENT',
    ownerCorrection: 'SENTINEL_OWNER_CORRECTION',
    automation: 'SENTINEL_AUTOMATION',
    audit: 'SENTINEL_AUDIT',
    systemAudit: 'SENTINEL_SYSTEM_AUDIT',
    degradation: 'SENTINEL_DEGRADATION'
  }
  const context = contextoAdicional(sentinels)
  const expectedOrder = [
    sentinels.persona,
    sentinels.persistentDirection,
    sentinels.turnAdjustment,
    sentinels.ownerCorrection,
    sentinels.degradation,
    sentinels.automation,
    sentinels.audit,
    sentinels.systemAudit,
    sentinels.projection
  ]
  let previous = -1
  for (const sentinel of expectedOrder) {
    const index = context.indexOf(sentinel)
    assert.ok(index > previous, `${sentinel} precisa preservar a ordem do contrato`)
    assert.equal(context.indexOf(sentinel, index + 1), -1)
    previous = index
  }
  assert.doesNotMatch(context, /\[object Object\]/)
})

function executarCli(input, env) {
  const execucao = spawnSync(process.execPath, [hookCli], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env,
    windowsHide: true
  })
  assert.equal(execucao.status, 0, execucao.stderr)
  return JSON.parse(execucao.stdout)
}

async function ambiente() {
  const raiz = await mkdtemp(join(tmpdir(), 'omni-hook-'))
  return {
    raiz,
    env: {
      ...process.env,
      OMNI_HOME: join(raiz, 'omni-home'),
      CLAUDE_PLUGIN_DATA: join(raiz, 'plugin-data')
    }
  }
}

test('hook valida a entrada unknown antes de tocar estado ou ecoar campos privados', async () => {
  const { raiz, env } = await ambiente()
  try {
    const invalida = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: { valor: 'nao-e-string' },
      cwd: join(raiz, 'caminho-privado'),
      prompt: '/omni:omni'
    }, env)
    assert.deepEqual(invalida, { suppressOutput: true })
    assert.doesNotMatch(JSON.stringify(invalida), /caminho-privado|nao-e-string/)

    const desconhecida = await tratarHook({
      hook_event_name: 'EventoFuturoNaoContratado',
      session_id: 'sessao-invalida'
    }, env)
    assert.deepEqual(desconhecida, { suppressOutput: true })
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('sessao Omni recebe personalidade e memoria relevante em cada novo turno', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-ativa'
  try {
    await lembrarExplicitamente(
      env.OMNI_HOME,
      'Ao explicar buracos negros, prefiro poucas palavras e uma analogia concreta.',
      'preference'
    )

    const ativacao = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    assert.equal(ativacao.hookSpecificOutput?.hookEventName, 'UserPromptSubmit')
    assert.match(ativacao.hookSpecificOutput?.additionalContext, /PERSONALIDADE CANÔNICA/)
    assert.match(ativacao.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)
    assert.match(ativacao.hookSpecificOutput?.additionalContext, /ADAPTADOR DO CANAL ESCRITO/)
    assert.match(ativacao.hookSpecificOutput?.additionalContext, /conversa escrita/i)

    const turno = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Como funciona um buraco negro?' },
      env
    )
    const contexto = turno.hookSpecificOutput?.additionalContext
    assert.match(contexto, /PERSONALIDADE CANÔNICA/)
    assert.match(contexto, /Inventor Cúmplice/)
    assert.match(contexto, /ADAPTADOR DO CANAL ESCRITO/)
    assert.match(contexto, /prefiro poucas palavras e uma analogia concreta/i)
    assert.match(contexto, /RELEVANT CONFIRMED MEMORY/)
    const liveCoverage = JSON.parse(await readFile(caminhoDaCoberturaAoVivo(env.OMNI_HOME), 'utf8'))
    assert.equal(liveCoverage.fingerprints.length, 1)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('hook não afeta sessão nunca ativada e preserva o estado da sessão ao fechar', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-controlada'
  try {
    const inativa = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'mensagem comum' },
      env
    )
    assert.equal(inativa.hookSpecificOutput, undefined)

    const ferramentaInativa = await tratarHook(
      {
        hook_event_name: 'PostToolUse',
        session_id,
        tool_use_id: 'tool-sessao-inativa',
        tool_name: 'Read'
      },
      env
    )
    assert.equal(ferramentaInativa.hookSpecificOutput, undefined)

    const expansao = await tratarHook(
      { hook_event_name: 'UserPromptExpansion', session_id, command_name: 'omni:omni' },
      env
    )
    assert.equal(expansao.hookSpecificOutput?.hookEventName, 'UserPromptExpansion')
    assert.match(expansao.hookSpecificOutput?.additionalContext, /PERSONALIDADE CANÔNICA/)
    assert.match(expansao.hookSpecificOutput?.additionalContext, /ADAPTADOR DO CANAL ESCRITO/)
    const ativa = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'mensagem do Omni' },
      env
    )
    assert.equal(ativa.hookSpecificOutput?.hookEventName, 'UserPromptSubmit')

    await tratarHook({ hook_event_name: 'SessionEnd', session_id, reason: 'other' }, env)
    const mesmaSessao = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'mensagem posterior' },
      env
    )
    assert.equal(mesmaSessao.hookSpecificOutput?.hookEventName, 'UserPromptSubmit')

    const retomada = await tratarHook(
      { hook_event_name: 'SessionStart', session_id, source: 'resume' },
      env
    )
    assert.match(retomada.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)

    const sessaoNova = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id: 'sessao-nova', prompt: 'mensagem comum' },
      env
    )
    assert.equal(sessaoNova.hookSpecificOutput, undefined)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('limite inline preserva projeção recuperada mesmo quando blocos anteriores estouram o orçamento', () => {
  const projection = [
    '# OMNI CONTEXT V1 - DEEP',
    '## RULES',
    '- SENTINEL_REGRA_RECUPERADA',
    '## RELEVANT CONFIRMED MEMORY',
    '- SENTINEL_MEMORIA_RECUPERADA'
  ].join('\n')
  const contexto = contextoAdicional({
    persona: `PERSONA_${'p'.repeat(7_000)}`,
    audit: `AUDITORIA_${'a'.repeat(5_000)}`,
    systemAudit: `SISTEMA_${'s'.repeat(3_000)}`,
    projection
  })
  const limitado = limitarContextoAdicional(contexto, 'SENTINEL_ENCERRAMENTO_CRITICO')

  assert.ok(limitado.length <= 9_900)
  assert.match(limitado, /CONTEXTO AUXILIAR TRUNCADO/)
  assert.match(limitado, /PERSONA_p{100}/)
  assert.match(limitado, /CONTEXTO RECUPERADO PARA ESTE TURNO/)
  assert.match(limitado, /SENTINEL_REGRA_RECUPERADA/)
  assert.match(limitado, /SENTINEL_MEMORIA_RECUPERADA/)
  assert.doesNotMatch(limitado, /AUDITORIA_|SISTEMA_/)
  assert.ok(limitado.endsWith('SENTINEL_ENCERRAMENTO_CRITICO'))
})

test('orçamento inline usa 9.900 caracteres, abaixo do corte de 10.000 do host', async () => {
  // O Claude Code troca additionalContext acima de 10.000 caracteres (contados em String.length)
  // por uma prévia em arquivo: a v3 vira resumo (AUD-177). 9.900 deixa 100 de margem.
  const { DEFAULT_INLINE_CONTEXT_BUDGET } = await import('../dist/core/context/context-block.js')
  assert.equal(DEFAULT_INLINE_CONTEXT_BUDGET, 9_900)
  assert.ok(DEFAULT_INLINE_CONTEXT_BUDGET < 10_000)
  const contexto = contextoAdicional({
    persona: `PERSONA_${'p'.repeat(9_300)}`,
    audit: `AUDITORIA_${'a'.repeat(2_000)}`
  })
  const limitado = limitarContextoAdicional(contexto, 'SENTINEL_ENCERRAMENTO_CRITICO')
  assert.ok(limitado.length > 9_500, `usou só ${limitado.length} caracteres`)
  assert.ok(limitado.length <= 9_900)
  assert.match(limitado, /PERSONA_p{9300}/)
})

test('ativação persiste por cwd apenas para sessões principais do mesmo escopo', async () => {
  const { raiz, env } = await ambiente()
  const cwdCentral = join(raiz, 'conversa-central')
  try {
    await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sessao-escopo-origem',
      cwd: cwdCentral,
      prompt: '/omni:omni'
    }, env)

    for (const secondaryFields of [
      { isSidechain: true },
      { agent_id: 'executor-reutilizando-sessao', agent_type: 'executor' }
    ]) {
      const secondary = await tratarHook({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'sessao-escopo-origem',
        cwd: cwdCentral,
        prompt: '/omni:omni',
        ...secondaryFields
      }, env)
      assert.equal(secondary.hookSpecificOutput, undefined)
    }

    for (const source of ['startup', 'clear']) {
      const novaSessao = await tratarHook({
        hook_event_name: 'SessionStart',
        session_id: `sessao-escopo-${source}`,
        source,
        cwd: cwdCentral
      }, env)
      assert.equal(novaSessao.hookSpecificOutput?.hookEventName, 'SessionStart')
      assert.match(novaSessao.hookSpecificOutput?.additionalContext, /Omni acaba de ser ativado nesta sessão/i)
      assert.match(novaSessao.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)
    }

    const fallbackSemSessionStart = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sessao-escopo-fallback',
      cwd: cwdCentral,
      prompt: 'retome o contexto deste projeto'
    }, env)
    assert.match(fallbackSemSessionStart.hookSpecificOutput?.additionalContext, /CONTEXTO RECUPERADO PARA ESTE TURNO/)

    const outroEscopo = await tratarHook({
      hook_event_name: 'SessionStart',
      session_id: 'sessao-outro-escopo',
      source: 'startup',
      cwd: join(raiz, 'executor-externo')
    }, env)
    assert.equal(outroEscopo.hookSpecificOutput, undefined)

    for (const input of [
      { isSidechain: true },
      { agent_id: 'subagente-1', agent_type: 'executor' }
    ]) {
      const executor = await tratarHook({
        hook_event_name: 'SessionStart',
        session_id: `sessao-neutra-${Object.keys(input)[0]}`,
        source: 'startup',
        cwd: cwdCentral,
        ...input
      }, env)
      assert.equal(executor.hookSpecificOutput, undefined)
    }
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('sessão ativada preserva a personalidade ao sair para resume e ao retomar', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-retomada'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await tratarHook(
      { hook_event_name: 'SessionEnd', session_id, reason: 'resume' },
      env
    )

    const retomada = await tratarHook(
      { hook_event_name: 'SessionStart', session_id, source: 'resume' },
      env
    )
    assert.equal(retomada.hookSpecificOutput?.hookEventName, 'SessionStart')
    assert.match(retomada.hookSpecificOutput?.additionalContext, /sessão já ativada do Omni acaba de ser retomada/i)
    assert.match(retomada.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)

    const turno = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Continue de onde parou.' },
      env
    )
    assert.match(turno.hookSpecificOutput?.additionalContext, /PERSONALIDADE CANÔNICA/)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('fechamento da interface preserva ativação para retomada posterior', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-fechada-retomavel'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await tratarHook(
      { hook_event_name: 'SessionEnd', session_id, reason: 'prompt_input_exit' },
      env
    )

    const retomada = await tratarHook(
      { hook_event_name: 'SessionStart', session_id, source: 'resume' },
      env
    )
    assert.match(retomada.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('compactação reinjeta a personalidade somente em sessão ativada', async () => {
  const { raiz, env } = await ambiente()
  const ativa = 'sessao-compactada-ativa'
  const inativa = 'sessao-compactada-inativa'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id: ativa, prompt: '/omni:omni' },
      env
    )

    const compactada = await tratarHook(
      { hook_event_name: 'SessionStart', session_id: ativa, source: 'compact' },
      env
    )
    assert.equal(compactada.hookSpecificOutput?.hookEventName, 'SessionStart')
    assert.match(compactada.hookSpecificOutput?.additionalContext, /passar por compactação/i)
    assert.match(compactada.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)

    const nuncaAtivadaResume = await tratarHook(
      { hook_event_name: 'SessionStart', session_id: inativa, source: 'resume' },
      env
    )
    const nuncaAtivadaCompact = await tratarHook(
      { hook_event_name: 'SessionStart', session_id: inativa, source: 'compact' },
      env
    )
    assert.equal(nuncaAtivadaResume.hookSpecificOutput, undefined)
    assert.equal(nuncaAtivadaCompact.hookSpecificOutput, undefined)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('retomada recupera ativação perdida somente do comando humano da própria sessão', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-recuperada-do-transcript'
  const transcript_path = join(raiz, `${session_id}.jsonl`)
  try {
    await writeFile(transcript_path, `${JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: '<command-message>omni:omni</command-message>\n<command-name>/omni:omni</command-name>'
      },
      origin: { kind: 'human' },
      isSidechain: false,
      sessionId: session_id
    })}\n`, 'utf8')

    const retomada = await tratarHook({
      hook_event_name: 'SessionStart',
      session_id,
      source: 'resume',
      transcript_path
    }, env)
    assert.equal(retomada.hookSpecificOutput?.hookEventName, 'SessionStart')
    assert.match(retomada.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)

    const turno = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id,
      prompt: 'Continue daqui.'
    }, env)
    assert.match(turno.hookSpecificOutput?.additionalContext, /PERSONALIDADE CANÔNICA/)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('retomada não confunde citação, metadado, sidechain ou outra sessão com ativação', async () => {
  const { raiz, env } = await ambiente()
  const comando = '<command-message>omni:omni</command-message>\n<command-name>/omni:omni</command-name>'
  const base = {
    type: 'user',
    message: { role: 'user', content: comando },
    origin: { kind: 'human' },
    isSidechain: false
  }
  const casos = [
    (sessionId) => ({ ...base, sessionId, message: { role: 'user', content: `citação: ${comando}` } }),
    (sessionId) => ({ ...base, sessionId, isMeta: true }),
    (sessionId) => ({ ...base, sessionId, isSidechain: true }),
    () => ({ ...base, sessionId: 'outra-sessao' }),
    (sessionId) => ({ ...base, sessionId, message: { role: 'user', content: [{ type: 'text', text: comando }] } }),
    (sessionId) => ({ ...base, sessionId, type: 'assistant', message: { role: 'assistant', content: comando } })
  ]
  try {
    for (const [indice, criarRegistro] of casos.entries()) {
      const session_id = `sessao-inativa-${indice}`
      const registro = criarRegistro(session_id)
      const transcript_path = join(raiz, `sessao-inativa-${indice}.jsonl`)
      await writeFile(
        transcript_path,
        `linha parcial inválida\n${JSON.stringify(registro)}\n`,
        'utf8'
      )
      const retomada = await tratarHook({
        hook_event_name: 'SessionStart',
        session_id,
        source: 'resume',
        transcript_path
      }, env)
      assert.equal(retomada.hookSpecificOutput, undefined)
    }
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('chamada implícita da Skill Omni ativa a sessão sem autoaprovar a ferramenta', async () => {
  const { raiz, env } = await ambiente()
  try {
    for (const [index, tool_input] of [
      { skill: 'omni' },
      { name: 'omni:omni' },
      { command: ' omni ' },
      { skill: 'omni', name: 'omni:omni' }
    ].entries()) {
      const session_id = `sessao-skill-implicita-${index}`
      const ativacao = await tratarHook({
        hook_event_name: 'PreToolUse',
        session_id,
        tool_name: 'Skill',
        tool_input
      }, env)
      assert.equal(ativacao.hookSpecificOutput?.hookEventName, 'PreToolUse')
      assert.match(ativacao.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)
      assert.equal(ativacao.hookSpecificOutput?.permissionDecision, undefined)
      assert.equal(ativacao.permissionDecision, undefined)

      const turno = await tratarHook({
        hook_event_name: 'UserPromptSubmit',
        session_id,
        prompt: 'Continue como Omni.'
      }, env)
      assert.match(turno.hookSpecificOutput?.additionalContext, /PERSONALIDADE CANÔNICA/)
    }

    for (const [index, tool_input] of [
      { skill: 'outra-skill' },
      { skill: 'outra-skill', name: 'omni' },
      { command: 'omni:omni atualizar' }
    ].entries()) {
      const inativa = await tratarHook({
        hook_event_name: 'PreToolUse',
        session_id: `sessao-skill-estranha-${index}`,
        tool_name: 'Skill',
        tool_input
      }, env)
      assert.equal(inativa.hookSpecificOutput, undefined)
    }
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('contexto deep permanece inline e preserva personalidade e ajuste explícito', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-contexto-inline'
  try {
    for (let index = 0; index < 14; index += 1) {
      await lembrarExplicitamente(
        env.OMNI_HOME,
        [
          `Ao analisar arquitetura e riscos, prefiro a evidência detalhada ${index}.`,
          'Inclua impacto, alternativa, verificação, dependências e contexto operacional relevante',
          'para que a decisão técnica seja rastreável sem perder o objetivo atual.'
        ].join(' '),
        'preference'
      )
    }
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await registrarUltimaRespostaPersonalidade(env.OMNI_HOME, {
      sessionId: session_id,
      answer: 'Resposta anterior neutra usada para ligar o voto ao turno.'
    })

    const turno = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id,
      origin: 'owner-live',
      cwd: raiz,
      prompt: 'Essa resposta sobre a analise dos riscos da arquitetura ficou seca e genérica; faltou humor e analogia.'
    }, env)
    const contexto = turno.hookSpecificOutput.additionalContext
    assert.ok(contexto.length <= 9_900)
    assert.match(contexto, /PERSONALIDADE omni-persona-v3-candidate/)
    assert.match(contexto, /Entregue evidência e resultado\./)
    assert.match(contexto, /AJUSTE EXPLÍCITO DO PROPRIETÁRIO PARA ESTA RESPOSTA/)
    assert.match(contexto, /mais humor nascido deste contexto/)
    assert.match(contexto, /analogia forte que ajude a entender/)
    assert.doesNotMatch(contexto, /CONTEXTO AUXILIAR TRUNCADO/)
    assert.ok(contexto.length < 9_900)
    assert.match(contexto, /CONTEXTO RECUPERADO PARA ESTE TURNO/)
    assert.match(contexto, /RELEVANT CONFIRMED MEMORY/)
    assert.match(contexto, /evidência detalhada/i)
    assert.match(contexto, /REGRA CRÍTICA DE PRECEDÊNCIA E ENTREGA/)
    assert.match(contexto, /Responda ao pedido atual como Omni/)
    assert.ok(contexto.trimEnd().endsWith('</omni-contexto-interno>'))
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('ferramenta tranquila não reinjeta a âncora (economia de contexto)', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-ancora-pos-ferramenta'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    const result = await tratarHook({
      hook_event_name: 'PostToolUse',
      session_id,
      tool_use_id: 'tool-ancora-1',
      tool_name: 'Read',
      tool_input: { file_path: join(raiz, 'exemplo.txt') },
      tool_response: 'conteúdo lido',
      cwd: raiz
    }, env)
    // Contrato novo: sem sinal (automação pendente ou degradação), o PostToolUse não emite
    // nada. A âncora de personalidade vive no SessionStart + recompactação, não em cada
    // tool call — o eco por chamada era o maior imposto de token controlável.
    assert.deepEqual(result, { suppressOutput: true })
    assert.equal(result.hookSpecificOutput, undefined)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('feedback explícito do proprietário ajusta a resposta seguinte sem reescrever o contrato', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-ajuste-personalidade'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await registrarUltimaRespostaPersonalidade(env.OMNI_HOME, {
      sessionId: session_id,
      answer: 'Resposta anterior propositalmente neutra para o teste.'
    })

    const turno = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id,
      origin: 'owner-live',
      prompt: 'Essa resposta ficou seca e genérica; faltou humor e analogia.'
    }, env)
    const contexto = turno.hookSpecificOutput?.additionalContext
    assert.match(contexto, /AJUSTE EXPLÍCITO DO PROPRIETÁRIO PARA ESTA RESPOSTA/)
    assert.match(contexto, /mais humor nascido deste contexto/)
    assert.match(contexto, /analogia forte que ajude a entender/)
    assert.match(contexto, /afaste-se do assistente genérico/)
    assert.match(contexto, /vale para esta resposta/)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('queixas reais de voz e trabalho devolvido corrigem o mesmo turno', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-correcao-imediata-real'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    const voice = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id,
      origin: 'owner-live',
      prompt: 'ta todo zoado, nem parece que é o Omni'
    }, env)
    assert.match(voice.hookSpecificOutput?.additionalContext, /AJUSTE EXPLÍCITO DO PROPRIETÁRIO/)
    assert.match(voice.hookSpecificOutput?.additionalContext, /aumente a intensidade da personalidade/i)
    assert.equal((await lerFeedbackPersonalidade(env.OMNI_HOME)).votes.length, 0)

    const ownership = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id,
      origin: 'owner-live',
      prompt: 'mais uma vez ele me mandando fazer coisas'
    }, env)
    const context = ownership.hookSpecificOutput?.additionalContext
    assert.match(context, /CORREÇÃO OPERACIONAL EXPLÍCITA DO PROPRIETÁRIO PARA ESTE TURNO/)
    assert.match(context, /O Omni investiga as capacidades disponíveis, age/i)
    assert.match(context, /sem transformar a correção em instruções para o proprietário/i)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('feedback recorrente injeta direcao persistente em turnos e ativacoes ate contraprova recorrente', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-direcao-persistente'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    for (let index = 1; index <= 2; index += 1) {
      await registrarUltimaRespostaPersonalidade(env.OMNI_HOME, {
        sessionId: session_id,
        answer: `Resposta seca ${index}`
      })
      await tratarHook({
        hook_event_name: 'UserPromptSubmit',
        session_id,
        origin: 'owner-live',
        prompt: 'A resposta ficou seca.'
      }, env)
    }

    const neutral = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id,
      origin: 'owner-live',
      prompt: 'Continue a tarefa.'
    }, env)
    assert.match(neutral.hookSpecificOutput?.additionalContext, /DIRECAO PERSISTENTE APRENDIDA/)
    // EN5.2 (A5, L4): a direção persistente usa a entrada permanente do dicionário único, não a de turno
    // ("aumente presença e calor", que a base afirmava aqui). Registro: testes/fixadores-de-defeito.json.
    assert.match(neutral.hookSpecificOutput?.additionalContext, /Diminua a secura e aumente presenca humana sem perder objetividade/)
    assert.doesNotMatch(neutral.hookSpecificOutput?.additionalContext, /aumente presença e calor/i)

    const newSession = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sessao-nova-com-direcao',
      prompt: '/omni:omni'
    }, env)
    assert.match(newSession.hookSpecificOutput?.additionalContext, /DIRECAO PERSISTENTE APRENDIDA/)

    for (let index = 1; index <= 2; index += 1) {
      await registrarUltimaRespostaPersonalidade(env.OMNI_HOME, {
        sessionId: session_id,
        answer: `Resposta aprovada ${index}`
      })
      await tratarHook({
        hook_event_name: 'UserPromptSubmit',
        session_id,
        origin: 'owner-live',
        prompt: 'Agora a resposta nao esta seca; esse tom ficou otimo.'
      }, env)
    }

    const afterCounterEvidence = await tratarHook({
      hook_event_name: 'UserPromptSubmit',
      session_id,
      origin: 'owner-live',
      prompt: 'Continue de onde parou.'
    }, env)
    const positiveDirection = afterCounterEvidence.hookSpecificOutput?.additionalContext
    assert.match(positiveDirection, /DIRECAO PERSISTENTE APRENDIDA/)
    assert.match(positiveDirection, /preserve o tom aprovado/i)
    assert.doesNotMatch(positiveDirection, /Diminua a secura e aumente presenca humana/)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('falha de contexto mantém a personalidade com fallback explícito e observável', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-contexto-degradado'
  const caminhoBloqueado = join(raiz, 'omni-home-bloqueado')
  try {
    await writeFile(caminhoBloqueado, 'isto é um arquivo, não um diretório', 'utf8')
    env.OMNI_HOME = caminhoBloqueado

    const ativacao = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    assert.match(ativacao.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)

    const turno = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Continue sem inventar contexto.' },
      env
    )
    const contextoTurno = turno.hookSpecificOutput?.additionalContext
    assert.match(contextoTurno, /PERSONALIDADE CANÔNICA:/)
    assert.match(contextoTurno, /Inventor Cúmplice/)
    assert.match(contextoTurno, /ESTADO DE CONTEXTO: DEGRADADO/)
    assert.match(contextoTurno, /contexto-memoria/i)
    assert.match(contextoTurno, /não invente o contexto ausente/i)

    const ferramenta = await tratarHook({
      hook_event_name: 'PostToolUse',
      session_id,
      tool_use_id: 'tool-contexto-degradado',
      tool_name: 'Read',
      cwd: raiz
    }, env)
    assert.match(ferramenta.hookSpecificOutput?.additionalContext, /<omni-ancora-compacta>/)
    assert.match(ferramenta.hookSpecificOutput?.additionalContext, /ESTADO DE CONTEXTO: DEGRADADO/)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('falha no marcador primário usa estado alternativo sem cortar a personalidade', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-estado-alternativo'
  const pluginDataBloqueado = join(raiz, 'plugin-data-bloqueado')
  try {
    await writeFile(pluginDataBloqueado, 'arquivo no lugar do diretorio', 'utf8')
    env.CLAUDE_PLUGIN_DATA = pluginDataBloqueado

    const ativacao = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    assert.match(ativacao.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)
    assert.match(ativacao.hookSpecificOutput?.additionalContext, /ESTADO DE CONTEXTO: DEGRADADO/)
    assert.match(ativacao.hookSpecificOutput?.additionalContext, /estado-sessao-primario/)

    const turno = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Continue com a mesma voz.' },
      env
    )
    assert.equal(turno.hookSpecificOutput?.hookEventName, 'UserPromptSubmit')
    assert.match(turno.hookSpecificOutput?.additionalContext, /Inventor Cúmplice/)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('entrada executável usada pelo Claude Code entrega JSON limpo', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-cli'
  try {
    const ativacao = executarCli(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    assert.equal(ativacao.suppressOutput, true)

    await lembrarExplicitamente(
      env.OMNI_HOME,
      'Prefiro analogias concretas ao estudar gravidade.',
      'preference'
    )
    const turno = executarCli(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'Explique a gravidade.' },
      env
    )
    assert.equal(turno.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
    assert.match(turno.hookSpecificOutput.additionalContext, /analogias concretas/i)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('hook confirma declaração persistente clara do proprietário', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-aprendizado'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await tratarHook(
      {
        hook_event_name: 'UserPromptSubmit',
        session_id,
        prompt: 'Prefiro mapas antes de explicações longas.'
      },
      env
    )
    const memory = await lerMemoria(env.OMNI_HOME)
    assert.equal(memory.confirmed.length, 1)
    assert.equal(memory.candidates.length, 0)
    assert.equal(memory.confirmed[0].type, 'preference')
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('hook aplica a rota fast ou deep escolhida pelo contexto', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-roteamento'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    const direta = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'bom dia' },
      env
    )
    assert.match(direta.hookSpecificOutput.additionalContext, /OMNI CONTEXT V1 - FAST/)

    const profunda = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'analise os riscos desta arquitetura' },
      env
    )
    assert.match(profunda.hookSpecificOutput.additionalContext, /OMNI CONTEXT V1 - DEEP/)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('candidata adia no turno do dono e despacha em contexto nao-interativo ate SubagentStart confirmar', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-automacao-falhas'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    const failure = {
      agent: 'omni',
      action: 'executar Bash',
      failureClass: 'permission',
      signature: 'permissao negada ao executar teste local'
    }
    for (let index = 1; index <= 3; index += 1) {
      await registrarFalha(env.OMNI_HOME, { ...failure, evidenceId: `hook-failure-${index}` })
    }
    // Portão de sessão viva: no turno interativo do dono o despacho é ADIADO —
    // nenhum executor nasce no meio do trabalho ao vivo (regressão da apresentação 13/10).
    const adiado = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'continue o trabalho' },
      env
    )
    assert.doesNotMatch(adiado.hookSpecificOutput?.additionalContext ?? '', /AUTOMAÇÃO DE FALHAS|failure-dispatch-required/)
    assert.equal((await lerCicloOperacional(env.OMNI_HOME)).delegations.length, 0)

    // Contexto não-interativo (automação/ocioso): o mesmo estado despacha e o ciclo segue.
    const turn = await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'continue o trabalho', agent_id: 'automacao-ociosa', agent_type: 'background-subagent' },
      env
    )
    const context = turn.hookSpecificOutput.additionalContext
    assert.match(context, /AUTOMAÇÃO DE FALHAS/)
    assert.match(context, /PERSONALIDADE omni-persona-v3-candidate/)
    assert.match(context, /ADAPTADOR DO CANAL ESCRITO/)
    assert.match(context, /AUDITORIA E AUTOCORREÇÃO INTERNAS OBRIGATÓRIAS/)
    assert.match(context, /CONTEXTO RECUPERADO PARA ESTE TURNO/)
    assert.match(context, /OMNI CONTEXT V1 - FAST/)
    assert.ok(context.length <= 9_900)
    assert.match(context, /subagente.*segundo plano/i)
    assert.match(context, /failure-dispatch-required/i)
    assert.match(context, /delegação .* está visível/i)
    assert.match(context, /attempts continua em zero.*não alega execução/i)
    assert.match(context, /sem repassar esta etapa nem pedir nova autorização ao proprietário/i)
    assert.match(context, /Entregue ao Omni: causa comprovada.*expansão concreta de autoridade/i)
    assert.match(context, /<\/failure-dispatch-briefing>/)
    const automation = JSON.parse(await readFile(caminhoDaAutomacaoFalhas(env.OMNI_HOME), 'utf8'))
    assert.equal(automation.jobs.length, 1)
    assert.equal(automation.jobs[0].state, 'queued')
    assert.equal(automation.jobs[0].dispatchState, 'requested')
    assert.equal(automation.jobs[0].attempts, 0)
    assert.equal(automation.jobs[0].executorFingerprint, null)
    const cycle = await lerCicloOperacional(env.OMNI_HOME)
    assert.equal(cycle.delegations.length, 1)
    assert.equal(cycle.delegations[0].state, 'visible')
    assert.equal(cycle.delegations[0].visiblePromptConfirmed, true)
    assert.equal(cycle.delegations[0].agentFingerprint, null)
    assert.match(context, new RegExp(cycle.delegations[0].id))
    assert.deepEqual(
      cycle.delegations[0].transitionHistory.map((item) => item.to),
      ['prepared', 'visible']
    )
    assert.doesNotMatch(JSON.stringify(cycle), /Objetivo obrigatório|permissao negada ao executar teste local/i)

    // Consultivo: o Stop do proprietario nao e mais bloqueado pelo despacho
    // pendente; o despacho continua registrado para a rota propria.
    const afterStop = await tratarHook({
      hook_event_name: 'Stop',
      session_id
    }, env)
    assert.notEqual(afterStop.decision, 'block')
    const stillPending = JSON.parse(await readFile(caminhoDaAutomacaoFalhas(env.OMNI_HOME), 'utf8')).jobs[0]
    assert.equal(stillPending.state, 'queued')
    assert.equal(stillPending.dispatchState, 'requested')

    // O executor real recebe o briefing (com a linha de vínculo) no próprio prompt.
    const { transcriptPath } = await gravarTranscritoSubagente(raiz, {
      sessionId: session_id,
      agentId: 'subagent-hook-test',
      prompt: briefingDoContexto(context)
    })
    await tratarHook({
      hook_event_name: 'SubagentStart',
      session_id,
      transcript_path: transcriptPath,
      agent_id: 'subagent-hook-test',
      agent_type: 'background-subagent',
      cwd: raiz
    }, env)
    const started = JSON.parse(await readFile(caminhoDaAutomacaoFalhas(env.OMNI_HOME), 'utf8')).jobs[0]
    assert.equal(started.state, 'running')
    assert.equal(started.attempts, 1)
    assert.ok(started.executorFingerprint)

    const duplicateStart = await tratarHook({
      hook_event_name: 'SubagentStart',
      session_id,
      transcript_path: transcriptPath,
      agent_id: 'subagent-hook-test',
      agent_type: 'background-subagent',
      cwd: raiz
    }, env)
    assert.equal(duplicateStart.hookSpecificOutput.hookEventName, 'SubagentStart')
    const afterDuplicate = JSON.parse(await readFile(caminhoDaAutomacaoFalhas(env.OMNI_HOME), 'utf8')).jobs[0]
    assert.equal(afterDuplicate.attempts, 1)

    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'agora trate outro assunto' },
      env
    )
    assert.equal((await lerCicloOperacional(env.OMNI_HOME)).delegations.length, 1)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('terceira falha de ferramenta no turno vivo do dono é adiada e não faz nascer executor', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-falha-imediata'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'execute o teste local e trate a falha' },
      env
    )
    let result
    for (let index = 1; index <= 3; index += 1) {
      result = await tratarHook({
        hook_event_name: 'PostToolUseFailure',
        session_id,
        tool_use_id: `tool-failure-${index}`,
        tool_name: 'Bash',
        error: 'permission denied ao criar artefato local',
        cwd: raiz
      }, env)
    }
    // Portão de sessão viva: PostToolUse só arbitra no turno do dono, e ali o despacho
    // é sempre ADIADO. A terceira falha NÃO faz nascer executor no meio do trabalho vivo —
    // era isso que abria janelas de console na apresentação (13/10). A observação da falha
    // já rodou acima do portão; só o despacho (spawn) espera contexto ocioso/não-interativo.
    assert.doesNotMatch(JSON.stringify(result ?? {}), /AUTOMAÇÃO DE FALHAS|failure-dispatch-required/)
    assert.equal((await lerCicloOperacional(env.OMNI_HOME)).delegations.length, 0)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('segundo Stop com despacho pendente preserva a falha auditada sem bloquear em loop', async () => {
  for (const hook_event_name of ['Stop', 'StopFailure']) {
    const { raiz, env } = await ambiente()
    const session_id = `recursao-${hook_event_name}`
    try {
      await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' }, env)
      for (let index = 1; index <= 3; index += 1) {
        await registrarFalha(env.OMNI_HOME, { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: 'permissao negada ao executar teste local', evidenceId: `recursao-${index}` })
      }
      await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'corrija o arquivo alvo.md' }, env)
      // Nao bloqueia a sessao do dono, mas continua registrando a auditoria.
      const parada = await tratarHook({ hook_event_name, session_id }, env)
      assert.notEqual(parada.decision, 'block')
      const audit = await lerAuditoriaAutocorrecao(env.OMNI_HOME)
      assert.ok(audit.turns.some(turn => turn.findings.length > 0), hook_event_name)
      assert.notEqual(audit.turns.at(-1).state, 'verified')
    } finally { await rm(raiz, { recursive: true, force: true }) }
  }
})

test('StopFailure registra a auditoria sem bloquear a sessao do dono', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-stop-failure-auditado'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'corrija o arquivo quebrado' },
      env
    )
    const result = await tratarHook({
      hook_event_name: 'StopFailure',
      session_id,
      error: 'a resposta falhou antes de executar a correcao'
    }, env)
    assert.notEqual(result.decision, 'block')
    const audit = await lerAuditoriaAutocorrecao(env.OMNI_HOME)
    assert.ok(audit.turns.some(turn => turn.findings.some(finding => finding.code === 'requested-action-not-executed')))
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('Stop registra a autocorreção sem bloquear a sessão do dono', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-stop-auditado-com-voz'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'corrija o arquivo quebrado' },
      env
    )
    const result = await tratarHook({
      hook_event_name: 'Stop',
      session_id
    }, env)
    assert.notEqual(result.decision, 'block')
    const audit = await lerAuditoriaAutocorrecao(env.OMNI_HOME)
    assert.ok(audit.turns.some(turn => turn.findings.some(finding => finding.code === 'requested-action-not-executed')))
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('SubagentStop liga o relato do ciclo à ação e evidência da auditoria', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-delegacao-auditada'
  try {
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' },
      env
    )
    await tratarHook(
      { hook_event_name: 'UserPromptSubmit', session_id, prompt: 'delegue e verifique a tarefa' },
      env
    )
    const prepared = await prepararDelegacao(env.OMNI_HOME, {
      target: 'executor',
      prompt: 'Execute a tarefa e devolva o artefato.',
      sessionId: session_id
    })
    await atualizarDelegacao(env.OMNI_HOME, prepared.delegation.id, 'visible', {
      evidence: 'prompt-visivel-hook'
    })
    await tratarHook({
      hook_event_name: 'SubagentStart',
      session_id,
      delegation_id: prepared.delegation.id,
      agent_id: 'agent-hook-auditado',
      agent_type: 'executor',
      cwd: raiz
    }, env)
    await tratarHook({
      hook_event_name: 'SubagentStop',
      session_id,
      delegation_id: prepared.delegation.id,
      agent_id: 'agent-hook-auditado',
      agent_type: 'executor',
      agent_transcript_path: join(raiz, 'agent-hook-auditado.jsonl'),
      last_assistant_message: 'Tarefa executada e artefato entregue.',
      cwd: raiz
    }, env)
    const cycle = await lerCicloOperacional(env.OMNI_HOME)
    const delegation = cycle.delegations.find((item) => item.id === prepared.delegation.id)
    assert.equal(delegation.state, 'reported')
    assert.match(delegation.reportAuditActionId, /^audit-action-/)
    assert.match(delegation.reportAuditEvidenceId, /^audit-evidence-/)
    assert.equal(delegation.verificationAuditActionId, null)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('EN5.10 · V28: PermissionDenied do host vira item da fila e nunca pede nova tentativa', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-recusa-permissao'
  try {
    const entidades = await import('../runtime/registro-entidades.mjs')
    const { lerFalhas } = await import('../runtime/falhas.mjs')
    const recusa = (index, sessao = session_id) => tratarHook({
      hook_event_name: 'PermissionDenied',
      session_id: sessao,
      tool_use_id: `recusa-${sessao}-${index}`,
      tool_name: 'Bash',
      tool_input: { command: 'git push origin main' },
      reason: 'negado pelo classificador do modo automatico',
      cwd: raiz
    }, env)
    // Sessão não ativada: o Omni não observa nada dela.
    assert.deepEqual(await recusa(0, 'sessao-de-outro-projeto'), { suppressOutput: true })
    assert.equal((await entidades.lerFilaDeDecisoes(env.OMNI_HOME)).length, 0)

    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni' }, env)
    for (let index = 1; index <= 3; index += 1) {
      const saida = await recusa(index)
      assert.deepEqual(saida, { suppressOutput: true }, `recusa ${index}: saída vazia`)
      assert.equal(saida?.hookSpecificOutput?.retry, undefined, `recusa ${index}: nunca retry`)
    }
    const fila = await entidades.lerFilaDeDecisoes(env.OMNI_HOME)
    assert.equal(fila.length, 1, 'as três recusas consolidam num item')
    assert.equal(fila[0].kind, 'permission-denied')
    assert.equal(fila[0].occurrences, 3)
    assert.match(fila[0].reason, /classificador/)
    const falhas = await lerFalhas(env.OMNI_HOME)
    assert.equal((falhas.patterns ?? []).some((item) => item.status === 'candidate'), false, 'recusa não vira padrão a corrigir')
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

// P9 (C1), guardas C.4(a): conta os caracteres que o hook injeta (additionalContext e motivo de bloqueio).
const caracteresInjetados = (saida) =>
  String(saida?.hookSpecificOutput?.additionalContext ?? '').length + String(saida?.reason ?? '').length

test('P9 guarda 1: numa sessão NÃO ativada, cada evento do hook injeta 0 caractere', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-comum-nao-ativada-p9'
  const base = { session_id, cwd: raiz }
  const eventos = [
    { hook_event_name: 'SessionStart', source: 'startup' },
    { hook_event_name: 'SessionStart', source: 'resume' },
    { hook_event_name: 'UserPromptSubmit', prompt: 'liste os arquivos desta pasta' },
    { hook_event_name: 'UserPromptExpansion', command_name: 'outro-comando' },
    { hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'outra-skill' } },
    { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'ferramenta-p9-1', tool_input: { command: 'ls' }, tool_response: { stdout: 'ok' } },
    { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'ferramenta-p9-2', tool_input: { command: 'ls' }, error: 'Exit code 1' },
    { hook_event_name: 'PermissionDenied', tool_name: 'Bash', tool_input: { command: 'ls' }, reason: 'negado' },
    { hook_event_name: 'SubagentStart', agent_id: 'subagente-comum-p9', agent_type: 'Explore' },
    { hook_event_name: 'SubagentStart', agent_type: 'Explore' },
    { hook_event_name: 'SubagentStop', agent_id: 'subagente-comum-p9', agent_type: 'Explore', last_assistant_message: 'feito' },
    { hook_event_name: 'PostToolUse', agent_id: 'subagente-comum-p9', agent_type: 'Explore', tool_name: 'Read', tool_use_id: 'ferramenta-p9-3', tool_input: {}, tool_response: {} },
    { hook_event_name: 'TaskCompleted', task_id: 'tarefa-p9', task_subject: 'tarefa ficticia' },
    { hook_event_name: 'Stop', stop_hook_active: false },
    { hook_event_name: 'StopFailure' },
    { hook_event_name: 'SessionEnd', reason: 'other' }
  ]
  try {
    const contagem = []
    for (const evento of eventos) {
      const saida = await tratarHook({ ...base, ...evento }, env)
      contagem.push([evento.hook_event_name, caracteresInjetados(saida)])
    }
    assert.deepEqual(contagem.filter(([, chars]) => chars !== 0), [], 'nenhum evento injeta texto em sessão comum')
    assert.equal(contagem.reduce((total, [, chars]) => total + chars, 0), 0)
    assert.equal(contagem.length, eventos.length)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('P9 guarda 2: num subagente comum de sessão ativada, os caracteres injetados são exatamente a fronteira', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-ativada-p9'
  try {
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    const { transcriptPath } = await gravarTranscritoSubagente(raiz, { sessionId: session_id, agentId: 'subagente-comum-p9', prompt: 'Resuma o arquivo de exemplo.' })
    const comAgente = await tratarHook({ hook_event_name: 'SubagentStart', session_id, transcript_path: transcriptPath, agent_id: 'subagente-comum-p9', agent_type: 'Explore', cwd: raiz }, env)
    const semAgente = await tratarHook({ hook_event_name: 'SubagentStart', session_id, agent_type: 'Explore', cwd: raiz }, env)
    for (const saida of [comAgente, semAgente]) {
      assert.equal(saida.hookSpecificOutput.hookEventName, 'SubagentStart')
      assert.equal(saida.hookSpecificOutput.additionalContext, EVIDENCE_BOUNDARY_RULE)
      assert.equal(caracteresInjetados(saida), EVIDENCE_BOUNDARY_RULE.length)
    }
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})

test('P9: o executor despachado ainda recebe o texto dele (fronteira e instruções de retorno), maior que a fronteira', async () => {
  const { raiz, env } = await ambiente()
  const session_id = 'sessao-executor-p9'
  try {
    await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: '/omni:omni', cwd: raiz }, env)
    const falha = { agent: 'omni', action: 'executar Bash', failureClass: 'permission', signature: 'permissao negada ficticia p9' }
    for (let indice = 1; indice <= 3; indice += 1) await registrarFalha(env.OMNI_HOME, { ...falha, evidenceId: `p9-executor-${indice}` })
    const despacho = await tratarHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt: 'continue o trabalho', agent_id: 'automacao-ociosa', agent_type: 'background-subagent', cwd: raiz }, env)
    assert.match(despacho.hookSpecificOutput?.additionalContext ?? '', /failure-dispatch-required/i)
    // Como no host: o SubagentStart do executor chega antes do transcrito dele (início adiado).
    const inicio = await tratarHook({ hook_event_name: 'SubagentStart', session_id, transcript_path: join(raiz, `${session_id}.jsonl`), agent_id: 'executor-p9', agent_type: 'general-purpose', cwd: raiz }, env)
    const texto = inicio.hookSpecificOutput.additionalContext
    assert.ok(texto.startsWith(EVIDENCE_BOUNDARY_RULE))
    assert.match(texto, /Escreva em português/)
    assert.ok(caracteresInjetados(inicio) > EVIDENCE_BOUNDARY_RULE.length)
  } finally {
    await rm(raiz, { recursive: true, force: true })
  }
})
