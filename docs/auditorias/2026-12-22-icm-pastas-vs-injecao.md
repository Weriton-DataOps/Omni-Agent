# ICM (pastas + CONTEXT.md) contra o contexto do Omni — 22/12/2026

Origem: issue #13 do Actions (reel de Jake Van Clief, 17/12/2026, mandado pelo Weriton em 18/12).
Execução: 20261218-072736-b90f.

## Veredito

O ICM descreve o que o Omni **já faz no armazenamento** (`MEMORY.md` como índice + um arquivo
por fato, lido sob demanda) e o **contrário do que ele faz na injeção** (o hook empurra até
~9.900 caracteres de persona + memória ranqueada a cada prompt, inclusive em mensagem de outra
sessão). A ideia que vale pegar é **puxar em vez de empurrar**. Reescrever a memória em pastas por
etapa, não: o ICM resolve pipeline linear, e o Omni é conversa transversal.

## A fonte, com o calibre certo

- Paper: *Interpretable Context Methodology: Folder Structure as Agentic Architecture*,
  Van Clief & McDermott, arXiv:2603.16021 (v2, 18/03/2026). Lido o HTML, cerca de 45% do texto
  palavra por palavra; o resto, por resumo.
- Camadas: 0 `CLAUDE.md` (identidade) → 1 `CONTEXT.md` da raiz (roteamento) → 2 `CONTEXT.md` de
  cada etapa (contrato: entradas, processo, saídas) → 3 referência estável → 4 artefatos da execução.
- Números: 2–8 mil tokens por etapa contra 30–50 mil no prompt monolítico.
- **O que o reel não diz:** o paper não fala de RAG; o alvo dele são frameworks multiagente
  (CrewAI, LangChain, AutoGen). Diz que é complementar ao MCP.
- **Fraquezas que os próprios autores admitem:** nenhuma comparação controlada, uma só família de
  modelos (Claude 4.6), comunidade convidada de 52 pessoas, uso quase todo em produção de conteúdo.
  O "como conferir" é um humano editando o arquivo entre etapas; não há verificação automática.
- Não lido: o vídeo do YouTube (a página veio vazia) e o repositório citado (404).

## Mapa: camadas do ICM ↔ Omni

| ICM | Omni hoje | Situação |
|---|---|---|
| 0 identidade (`CLAUDE.md`) | `~/.claude/CLAUDE.md` + persona do hook | existe, mas a persona vai pelo hook, empurrada |
| 1 roteamento (`CONTEXT.md` raiz) | `MEMORY.md` (índice) | existe, mas o índice virou corpo (ver achado 3) |
| 2 contrato da etapa | — | não existe; só faz sentido onde há pipeline de verdade |
| 3 referência estável | um `.md` por memória, `docs/` | existe e é puxado sob demanda: é o ICM puro |
| 4 artefato da execução | scratchpad, `actions/pedidos/` | existe |

## Três achados medidos nesta sessão

1. **O objetivo vivo vaza para todo turno.**
   `src/application/build-turn-context/build-turn-context.ts:511` inclui o objetivo da sessão viva
   quando `textOverlap(intent, objective) > 0`, e `tokens()` (linha 144) aceita qualquer palavra de
   3 letras ou mais, sem lista de palavras vazias. "para", "que" e "como" bastam. Prova: o turno do
   reel recebeu "Objetivo vivo: apresentação para o Pedro", assunto sem relação nenhuma. É o
   problema que o paper chama de informação enterrada no meio, causado por nós.
2. **O teto de 9.900 caracteres estoura em mensagem de outra sessão.** Cada mensagem entre sessões
   dispara o `UserPromptSubmit` completo (persona + regras + recuperação DEEP). Nesta sessão foram
   cinco injeções completas em cerca de 4 minutos, todas com "CONTEXTO AUXILIAR TRUNCADO". Push
   puro, pago por mensagem.
3. **O índice virou corpo.** `MEMORY.md` tem 68 entradas em 16,5 KB; a maior linha tem 1.225
   caracteres (a da arquitetura de 3 agentes, que carrega o histórico de commits). No ICM, a camada
   1 só roteia: "onde está", nunca "o que aconteceu".

## Recomendação, em ordem

1. **Consertar o vazamento (achado 1):** lista de palavras vazias em `tokens()` e um mínimo de 2
   termos significativos em comum para incluir o objetivo vivo. Teste vermelho antes: uma intenção
   sem relação (como esta issue) não pode trazer o objetivo.
2. **Mensagem entre sessões e `agent-message` recebem só a âncora curta**, sem recuperação DEEP. O
   contexto do pedido vem na própria mensagem; o resto, o modelo puxa se precisar.
3. **Enxugar o `MEMORY.md`:** uma linha por memória, com no máximo cerca de 150 caracteres. O
   histórico desce para o arquivo da memória.
4. **`CONTEXT.md` só onde há etapa com contrato**, por exemplo `servicos/whatsapp/` (ponte →
   serviço → vigia) e o fluxo do Actions (pedido → execução → devolução). Nada de espalhar pela
   árvore.

## O ângulo que o reel esconde

O ICM funciona porque, num pipeline, **quem chama já sabe em que pasta está** (`01_research`,
`02_script`, com a ordem gravada no nome). Num assistente de conversa, o difícil é justamente
descobrir para onde ir, e é aí que mora a recuperação. Logo, pasta não substitui recuperação: o que
ela substitui é o empurrão. Recuperar para **decidir o que ler**, e não para **despejar o que foi
achado**, é a síntese que serve ao Omni.

Relacionado: memória `economia-contexto-injecao-vs-armazenamento` (13/10), que já tinha chegado ao
mesmo eixo.
