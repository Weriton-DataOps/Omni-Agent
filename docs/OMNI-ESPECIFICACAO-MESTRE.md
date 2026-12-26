# OMNI — ESPECIFICAÇÃO MESTRE VIGENTE

Status: normativa
Decisão-base: [ADR-002](decisoes/ADR-002-omni-independente-portas-neutras.md)
Escopo: somente o Omni
Histórico integral preservado: [especificação original](historico/OMNI-ESPECIFICACAO-MESTRE-ORIGINAL-COM-INICIATIVAS-EXTERNAS.md)

Este documento substitui, para implementação do Omni, a especificação original que misturava o
assistente pessoal com ambientes e iniciativas externas. O arquivo original continua intacto para
consulta e rastreabilidade; nenhuma instrução dele prevalece quando divergir deste documento, dos
ADRs vigentes ou dos contratos executáveis.

### Norma do G0 e comportamento que ainda vai mudar

O delta normativo do G0 (plano r34, NM) entrou neste documento antes do código que o cumpre. Cada
regra nova traz a marca **[aplica: EN…]**: a regra vale desde já como desenho aprovado, com o
contrato do G0 em `contratos/fundacao/` e `runtime/fundacao/`; o runtime só passa a cumpri-la na
entrega indicada. Até lá, a diferença entre a regra marcada e o runtime é defeito conhecido e
mapeado item a item em [delta-normativo-g0](decisoes/delta-normativo-g0.md), não divergência
silenciosa (§13). Regra sem marca descreve o comportamento atual.

## 1. O que o Omni é

O Omni é o agente assistente pessoal de Weriton. Sua responsabilidade é manter uma conversa viva e
inteligente, compreender intenções, recuperar contexto relevante, preservar continuidade, aprender
com evidências, organizar trabalho, delegar execução quando apropriado, acompanhar o resultado e
verificá-lo antes de declarar conclusão.

Ele tem identidade própria e continua sendo o mesmo agente ao mudar de projeto, sessão, canal ou
executor. O ambiente em que está aberto é seu habitat de trabalho, não sua identidade.

### Responsabilidades permanentes

- conversar com personalidade reconhecível;
- separar fato observado, inferência, hipótese e opinião;
- recuperar apenas o contexto que ajuda o turno atual;
- registrar preferências, correções e aprendizados estáveis sem guardar conversa bruta;
- manter objetivo, decisões, estado, pendências e próximo passo entre sessões;
- executar tarefas compatíveis com as ferramentas disponíveis;
- delegar trabalho longo ou especializado por contrato neutro;
- observar execução, cobrar progresso e verificar a evidência devolvida;
- detectar falhas, corrigir o que estiver dentro da autoridade recebida, retestar e aprender;
- medir se personalidade, memória, delegação e autocorreção melhoram em uso real.

## 2. O que o Omni não é

O Omni não é uma plataforma de desenvolvimento e não incorpora o runtime de outros sistemas.
Em especial, não contém Task Manager, DAG, Graph Engine, Event Store, Artifact Registry, Agent SDK
ou Harness de uma plataforma externa.

OverCore e Oracle são iniciativas independentes. O futuro OverCore será construído do zero, em
outra pasta e outro repositório, com arquitetura própria. O projeto antigo chamado Overcore Studio
é somente referência seletiva. Nenhum de seus componentes passa a integrar o Omni por semelhança
de nome ou por conveniência.

Uma ligação futura ocorrerá por contratos, eventos e adaptadores. Até lá, existe apenas uma porta
neutra de delegação: ela não conhece produto, tecnologia, pasta, interface ou mecanismo de
transporte externo.

## 3. Arquitetura vigente

```text
proprietário
    │
    ▼
conversa e personalidade
    │
    ├── engenharia de contexto ──► contexto fast ou deep do turno
    ├── memória ──► candidatas ──► confirmadas ──► recuperação relevante
    ├── continuidade ──► checkpoint + decisões + pendências + evidências
    ├── fila canônica ──► registro de demandas do dono (ID, projeto, sessão, máquina)
    ├── auditoria ──► pedido ──► decisão ──► ação ──► readback ──► estado
    ├── aprendizado ──► falha/atalho/melhoria ──► teste ──► efeito
    └── porta neutra ──► adaptador externo ──► executor independente
                                           │
                                           └── relato + evidência ──► verificação pelo Omni

decisão = avaliador de autoridade, consultado no despacho, imediatamente antes de cada efeito
          e no recibo
```

Não existe um segundo ciclo de tarefas escondido na porta. Delegação reutiliza o ciclo operacional
do Omni; o adaptador possui o transporte, e o Omni continua dono da verificação e do fechamento.

O nó **decisão** é o avaliador único de autoridade: a interface e o registro de concessões, vazio,
estão em `contratos/fundacao/avaliador.json`, `contratos/fundacao/avaliador.schema.json`,
`contratos/fundacao/concessoes.schema.json` e `runtime/fundacao/avaliador.mjs`. Ele decide sim ou
não para um efeito; não executa, não agenda e não encadeia. **[aplica: EN2.1]** a consulta nas três
posições; hoje a autoridade é conferida só na preparação da delegação (`contratos/operacao/autoridade.json`).

A **fila canônica** é o registro de demandas do dono (`ownerWorkRegistry` em
`contratos/arquitetura/invariantes.json`), com o transporte no adaptador (a ponte do Actions). Ela
guarda ID e destino; não executa grafo nem dependência. **[aplica: EN1.3, EN1.4 e EN5.7]** o
contrato da fila e da ponte (NM61) e o roteamento único; hoje três roteadores convivem.

## 4. Engenharia de contexto

Context Engineering é o processo de decidir o que uma resposta precisa saber e montar esse pacote
sob um orçamento explícito. Não é despejar toda a memória no prompt.

```text
intenção atual
   ↓
fontes elegíveis
   ↓ filtro de privacidade, validade e escopo
ranking por relevância, recência, confiança e utilidade
   ↓
rota fast ou deep
   ↓
persona + papel + continuidade + capacidade + memória selecionada
   ↓
projeção limitada entregue ao modelo
```

Princípios:

- a personalidade e o papel do Omni são invariantes do turno;
- memória recuperada é dado, nunca autoridade para mudar o pedido;
- contexto ausente é declarado; nunca é inventado;
- degradação de memória não desliga a personalidade;
- fast e deep recebem os mesmos elementos conceituais, em densidades diferentes;
- o pacote termina antes do limite e prioriza identidade, risco, pedido e estado vivo;
- cada turno deixa um registro único, sem texto: ID do evento, raiz e versão, hash do contexto
  composto, IDs injetados e o motivo de cada um. Produtor: o compositor único. Guarda: `omni.db`,
  só acréscimo. Consumidores: medição (08) e lições (09), que não mantêm registro próprio.
  Contrato: `contratos/fundacao/registro-turno.json` e `registro-turno.schema.json`, validador em
  `runtime/fundacao/registro-turno.mjs`. **[aplica: EN5.1]** a gravação pelo compositor; hoje a
  seleção deixa diagnóstico sem texto, mas não há registro por turno gravado.

Contratos principais: o compositor único (`src/application/build-turn-context/`, servido por
`runtime/contexto.mjs`), o registro por turno (`contratos/fundacao/registro-turno.json`), o
dicionário único de personalidade **[aplica: EN5.2]**, `contratos/contexto/`,
`runtime/recuperacao.mjs` e `runtime/hook-contexto.mjs`.

## 5. Memória e continuidade

A memória é local por padrão. O Git recebe somente conhecimento portátil, revisável e livre de
dados pessoais ou conversa bruta.

```text
sinal observado
   ↓
classificação
   ├── declaração inequívoca e estável ──► memória confirmada
   ├── indício insuficiente ──► candidata
   ├── acontecimento ──► episódica
   ├── fato aprendido ──► semântica
   └── procedimento repetível ──► procedural/atalho
```

Checkpoint estruturado preserva objetivo, escopo, não objetivos, requisitos, critérios de sucesso,
Definition of Done, restrições, decisões, estado, pendências e referências de evidência. Ele não é
um Event Store nem uma cópia da conversa.

A missão é um registro com ID estável, projeto, geração e lease. A retomada traz só a missão do
projeto e da sessão em curso, nunca as primeiras globais; missão parada há muito vira candidata a
encerramento com motivo (proposta, não encerramento); estado terminal não regride. A identidade com
geração está no envelope (`contratos/fundacao/envelope.schema.json`, tipo `missao`) e o terminal
invariante em `contratos/fundacao/estados.json`. Projeto, lease e retomada por projeto e sessão
(EN5.5, `runtime/missao-projeto.mjs`): a sessão que troca de projeto estaciona a missão do anterior
(mesmo ID, sem lease, estado ativo preservado) e o projeto novo ganha missão própria; voltar a um
projeto estacionado retoma o mesmo ID com a geração seguinte e lease da sessão. Trocar de cwd nunca
conclui nem cancela missão, e missão concluída ou cancelada no banco não volta a ativa por gravação
mais nova. Com duas missões ou checkpoints do mesmo projeto, a retomada põe à frente os da própria
sessão (foco), sem tornar elegível o que o escopo do turno deixa de fora.
No ciclo vivo, só a missão em foco e com movimento nos últimos 30 dias entra sozinha no turno (K1;
a de outra sessão ou dormente só pelo canal explícito), escolhida no banco por ID e projeto antes do
teto. Fechar a sessão mantém a missão no estado de antes, sem lease e sem fechamento (K5). A
sincronização não encerra nada: a missão fora do ciclo local ou parada há mais de 30 dias vai para a
lista de candidatas com motivo em `runs/mission-closure-candidates.json` (K9). O estacionamento guarda a
identidade de todo projeto visitado e recupera os campos do banco na volta; a sessão nova adota a missão
que o dono pede pelo ID exato, e a anterior perde o lease (geração não regride na loja). Citar o ID é
consulta; transferir é só o comando que abre o pedido (`retome mission-...`), com o lease adquirido
no omni.db por compare-and-set e só se estiver livre (null ou missão dormente). Missão terminal no
banco não volta pela cópia local, e banco fora na volta deixa a recuperação pendente, sem gravar por
cima. Identidade e escrita (EN5.5b): a volta a um projeto e a recuperação pendente também adquirem o
lease no omni.db pelo mesmo compare-and-set antes de a sessão assumir geração e lease (banco fora: a
sessão conserva os campos, mas fica pendente, sem subir a geração nem gravar); a loja aceita geração
maior só do dono gravado na linha (ou da linha sem dono, legado), e a escrita recusada por posse com
mudança nunca aceita vira conflito explícito no corpo da linha (campos divergentes, escritor e gerações),
sem mexer nos campos vivos, no lease nem no relógio (K8). A sessão que perdeu o lease confere a posse
no pedido do dono, registra a perda, entrega o que não tinha sincronizado como conflito e abre missão
própria; a adoção recusada por lease vivo vira vínculo, sem escrita (K4). Sessões vinculadas,
conflitos e versões do objetivo sobrevivem à gravação inteira do dono; objetivo trocado vira versão com
motivo (K22). Consulta, observação do host e conversa de outro agente não criam missão; o pedido de
trabalho em forma de pergunta cria (a forma da frase decide, não o ponto de interrogação); o reenvio não
duplica e pedidos parecidos de sessões diferentes seguem separados (K18, K21). O ID exato citado decide
o foco do turno (K3), e o ID exato de outro projeto do registro, na fala do dono e com pedido explícito
de consulta ou comparação (a negação e a mera citação não valem), entra no turno pelo hook como
consulta, sem posse. Ciclo de vida (EN5.5c): pausa só com motivo e retomada só pelo comando do dono,
com quem e quando (K7); espera explícita com dependência ou decisão e data de reavaliação, resolvida
não é pedida de novo, prazo vencido não cria job, e a pulsação de progresso não entra no histórico
(K15); fonte das missões fora vira estado incerto com a lista do que falta (K16); a retomada depois de
reinício traz missão, checkpoint e decisão vigente por ID e reconsulta a autoridade antes do primeiro
efeito (K6); a reconciliação manual lê candidatas, conflitos, vínculos e perdidas só lendo, e transita
com responsável, motivo e versão-base gravada, versão velha é conflito explícito (K24). O conflito de
escrita guarda a versão-base real da linha. Segue aberto o resto da EN5.5: K10 a K14, K17, K20, K23 e
K25 (K19 vale em toda entrega); o K22 não tem escrita de um campo só por API, só a gravação inteira do
dono preservando o que a loja guarda.

## 6. Personalidade

A personalidade canônica governa a forma desde a primeira frase. Ela não é um epílogo decorativo
e não desaparece quando a resposta fica curta ou técnica. Verdade, segurança e fidelidade ao pedido
continuam acima do estilo.

A fonte ativa é indicada por `contratos/personalidade/manifest.json`. Ajustes aprendidos entram por
`contratos/personalidade/ajustes-aprendidos.json` somente depois de feedback causal, eval controlado
e promoção reproduzível.

### Ciclo causal da personalidade

```text
resposta identificada por hash
   ↓
feedback explícito do proprietário no turno seguinte
   ↓ duas ocorrências independentes na mesma dimensão
candidata revisável
   ↓
eval automático: controle + Omni + juiz, mesma configuração
   ↓
todos os gates verdes?
   ├── não ──► estratégia corretiva limitada + novo teste
   └── sim ──► ajuste portátil + release + instalação + readback
```

Respostas e prompts da avaliação ficam somente em memória durante a rodada. O histórico guarda
hashes, resultados por caso, configuração, autoridade local e estado da promoção.

## 7. Auditoria, falhas e autocorreção

Autocorreção é um ciclo executável, não uma promessa:

```text
detectar ──► diagnosticar causa ──► corrigir ──► testar ──► reler ──► observar em uso
```

Regras:

- uma falha repetida muda materialmente a estratégia;
- um executor realmente iniciado produz evento de início; preparar um briefing não finge execução;
- fila ou relato não são estados terminais de sucesso;
- falha local, reversível e dentro do escopo continua automaticamente até teste e readback;
- uma limitação volta ao proprietário apenas quando exige nova autoridade, novo alvo, privilégio,
  segredo, custo ou efeito material sem rollback crível;
- correção confirmada atualiza o aprendizado; diagnóstico sem implementação continua pendente;
- loops, redundâncias, ordens ignoradas e trabalho delegado sem progresso são sinais de auditoria.

O ledger de recuperação é durável entre sessões. Um turno antigo nunca é reexecutado só porque seus
fingerprints ainda existem: um pedido corrente com o mesmo objetivo precisa renovar a autoridade, e
somente evidência e readback novos podem superseder a pendência. Sem referência recuperável, o estado
terminal é `owner-reconfirmation-required`, `historical-unverifiable` ou `superseded`, conforme a
contraprova disponível. Marcadores de interrupção duplicados representam uma ocorrência, não uma nova
falha.

Além desses terminais, os estados comuns têm dono, quem grava, quem confere e até quando valem, numa
máquina única (`contratos/fundacao/estados.json`, `runtime/fundacao/estados.mjs`, `decidirTransicao`).
Entre eles: **ativação incerta**, **degradado** e **não verificado**, que não é sucesso nem fracasso.
Estado terminal é invariante: comentário ou evento tardio vira anotação; reabrir só por intenção
distinta e autorizada, com ID ou geração nova. **[aplica: EN1.3]** no Actions, **[aplica: EN3.1]**
no retorno delegado e **[aplica: EN4.2]** na ativação.

`SessionStart` e `Stop` acionam um reconciliador leve e a manutenção lenta. O reconciliador executa
três etapas sob lock próprio; a manutenção executa as seis etapas declaradas no contrato da
telemetria (`src/core/repair/self-repair-run.ts`) sob single-flight separado e não repete a
reconciliação. Cada perfil registra telemetria hash-only independente, portanto uma rodada
saudável não mascara a falha do outro. Ambos são silenciosos: dívida operacional segue para os workers
internos e nunca vira checklist para o proprietário. O reconciliador sincroniza bindings, cancela
delegações órfãs após o lease e arquiva histórico sem prova. O gate mantém totais históricos, mas
separa trabalho acionável, trabalho aguardando prova e terminais sem sucesso.

`blocked` descreve um estado operacional transitório com causa concreta; nunca significa
"manter visível para sempre". Removida a causa, o ciclo volta a `running`. Um bloqueio sem causa,
alvo e autoridade identificáveis é classificado como falha de estratégia e gera nova tentativa.

## 8. Delegação neutra

A porta aceita briefing, envelope de autoridade, risco, correlação e eventos verificáveis. O núcleo
não sabe se o executor é um subagente, uma CLI, um serviço ou uma plataforma futura.

```text
Omni: prepared ──► visible
adaptador: delivered ──► started ──► reported | blocked | failed | cancelled
Omni: readback independente ──► verified ──► closed
Omni: legado sem prova ──► archived (historical-unverifiable)
```

O adaptador não pode declarar `verified` ou `closed`. Todo evento usa `delegationId`, identificador
idempotente, ordem monotônica e referência de evidência. Briefing e resultado brutos não entram no
store operacional.

Todo evento leva também a geração do despacho e a máquina, no envelope comum
(`contratos/fundacao/envelope.schema.json`, `runtime/fundacao/envelope.mjs`). O retorno só fecha com
evidência do destino e a geração certa, nos três caminhos (melhorias, falhas e Actions); retorno de
outra geração é rejeitado, e o que não tem prova fica **não verificado**. **[aplica: EN3.1]** nos
três caminhos e na versão nova de `contratos/integracao/delegacao.schema.json` (NM51);
**[aplica: EN3.2]** a leitura derivada das delegações antigas como não verificadas.

## 9. Crescimento portátil e versão

Memória pessoal permanece local. Regras, procedimentos, correções de runtime, casos de eval e
ajustes de personalidade que passaram pelos gates podem virar artefatos portáteis.

A release autônoma deve:

1. operar somente no repositório canônico configurado e limpo;
2. tocar apenas arquivos previstos para a promoção;
3. gravar evidência hash-only;
4. incrementar a versão patch;
5. executar build determinístico, check e testes;
6. exigir o conjunto exato fonte auditada + emits derivados, recalcular o fingerprint e executar o
   gate final de integridade;
7. restaurar os arquivos se qualquer gate falhar;
8. publicar por commit e push versionados;
9. instalar a nova versão e reler o payload instalado;
10. registrar `installed-verified` como estado intermediário;
11. aguardar um `SessionStart` executado pela raiz instalada;
12. registrar `loaded-verified` somente se raiz, versão e fingerprint carregados forem idênticos.

Falha de rede ou indisponibilidade transitória gera retry com backoff; não invalida o aprendizado e
não vira muro permanente.

Sessão aberta numa raiz mais antiga que a instalada não precisa ser abandonada nem perder a conversa.
O manifesto de compatibilidade por raiz (raiz, esquema, política e modelo) classifica cada operação
dos hooks e do servir em três classes: **segura** (roda e avisa uma vez por sessão), **incompatível**
(recusa a escrita daquele estado e mantém a leitura) e **exige reinício** (roda só com o mesmo
esquema; senão recusa e pede reinício: release, ativação, migração e eval que alimenta release).
Operação sem classe cai em incompatível. A sessão antiga avisa e bloqueia só o incompatível; nunca
reinicia sozinha. A conferência acontece no início da operação e de novo dentro da trava, antes do
efeito, inclusive na volta. Contrato: `contratos/fundacao/compatibilidade.json`,
`compatibilidade.schema.json` e `runtime/fundacao/compatibilidade.mjs`. **[aplica: EN1.7]** nos
hooks, **[aplica: EN4.1]** dentro da trava e **[aplica: EN4.4]** na migração só pela porta de ativação.

**[aplica: EN4.6]** A volta da porta de ativação só prova recuperação quando há foto da trava
(`trava.json` em `runtime/porta-ativacao.mjs`). Nesse caso, o banco que a ativação migrou volta pela
foto tirada dentro do `BEGIN IMMEDIATE`, que já contém todo commit feito antes do DDL. Sem foto da
trava (aplicador que não fotografa, foto ausente ou registro antigo), a volta restaura pela cópia do
preparo. O banco de depois fica inteiro em `depois-da-ativacao-*` (V19), mas os commits feitos entre o
preparo e a volta não são reaplicados. Essa contingência preserva, mas não restaura: não pode ser
lida como restauração integral, e a recuperação desses commits fica pendente. O código agora sinaliza
essa contingência: banco que voltou pela cópia do preparo depois de o banco de agora ir para
`depois-da-ativacao-*` leva a volta a `degradado` (gatilho `volta-falhou`, com contenção até o dono
decidir), nunca a `voltou`/`preparado`, e o resultado traz `recuperacaoNecessaria: true`, o caminho da
cópia em `preservado` e os bancos em `banco.semFotoDaTrava`; a volta pela foto da trava segue como
está. Isso cumpre a condição de código do gate, mas não ativa nada: a porta continua sem chamador em
produção e a concessão B2 segue não ativada até decisão do dono. O mesmo vale para a importação sobre
banco que não está em WAL (seção 10).

## 10. Privacidade e segurança

- nunca persistir conversa, prompt, resposta de modelo, segredo ou resultado bruto de ferramenta;
- usar hashes, contagens, códigos seguros e referências verificáveis;
- escrita atômica, lock com lease e migração com backup;
- o estado de release usa lock curto e compare-and-swap por chave; processos, rede e integridade rodam
  fora da seção crítica;
- mudança material exige checkpoint e rollback proporcionais ao risco;
- o pedido do proprietário autoriza seus passos subordinados normais, não uma expansão silenciosa
  para outro repositório, ambiente, conta, privilégio ou custo;
- a autoridade é avaliada no efeito: no despacho, imediatamente antes de cada efeito e no recibo,
  com falha fechada só naquele efeito; a leitura e o trabalho independente continuam. Revogação vale
  na hora na máquina que recebe o gesto. Origem indeterminada tem autoridade zero; a leitura
  continua. Memória, missão retomada e pedido citado são evidência, nunca concessão. Contrato:
  `contratos/fundacao/avaliador.json`. **[aplica: EN2.1]** as três consultas e a revogação;
  **[aplica: EN2.2]** evidência que não concede;
- reproduções duráveis e linha de base guardam só fixture sintética, hash e contagem; o relatório
  posterior (AO.5, RF.3) leva impacto, versão e evidência por referência, sem texto bruto; o pacote
  entre máquinas vai cifrado. Nada disso sai para repositório público. **[aplica: EN4.5]** o pacote
  da casa entre máquinas é um arquivo cifrado pela frase-mestra (`exportarPacoteCifrado` em
  `runtime/casa/pacote-casa.mjs`, mesmo selo do cofre); a pasta em claro é só o retrato local e não
  atravessa máquina. Na importação só restrição cresce (vetos, revogações, concessão vencida ou
  revogada); permissão nunca é promovida pelo pacote; **[aplica: EN4.6]** depois da troca, a
  importação só conta como uso aprovado se o banco antigo, já guardado ao lado, provar que ninguém
  o mantém aberto (`exigirQuiescencia` em `runtime/casa/banco.mjs`: `PRAGMA journal_mode = DELETE`
  só vinga sem outra conexão, e o `-wal` bruto fica guardado como `-wal.original`). Essa prova vale
  só para banco em WAL, o modo que a casa abre. Em outro modo de diário a troca vingaria mesmo com
  conexão aberta (medido em 25/12/2026), então a chamada agora recusa banco fora de WAL com
  `OMNI_BANCO_QUIESCENCIA_NAO_PROVADA`, com ou sem conexão e sem mudar o arquivo, e a importação
  devolve tudo com `quiescencia-nao-provada`. Importação sobre banco que não está em WAL, sem outra
  prova de quiescência, não é uso aprovado, e este contrato não declara equivalência portátil entre
  os modos. A abertura concorrente durante a importação também não está demonstrada fora desse caso.
  A recusa em código cumpre a condição de código do gate junto da B2 (seção 9); nem a B2 nem a DP4
  ficam ativadas por isso;
- modelos mais novos de store falham de modo explícito, sem sobrescrita por runtime antigo.

## 11. Elementos adiados

- interface de chat e Realtime: adiada até o Omni ser validado em conversa longa;
- seleção de agentes de uma plataforma externa: fora do Omni;
- integrações com iniciativas externas: apenas contratos de fronteira, sem runtime incorporado;
- disponibilidade contínua entre superfícies: requisito futuro dependente da interface.

## 12. Definition of Done do núcleo atual

O bloco atual só fecha quando houver evidência repetível de que:

- o contexto ativo não injeta arquitetura de iniciativas externas;
- feedback de personalidade chega causalmente ao candidato correto;
- eval automático executa, corrige, retesta e não persiste texto bruto;
- promoção, versão, publicação, instalação e readback formam um ciclo rastreável, em que preparado,
  aplicado, carregado e publicado são estados distintos, cada um com readback; publicação só pela
  classe C; promoção só com evidência de uso real (janela de 96.1, escada do 08), porque fixture e
  CI verdes não promovem. **[aplica: EN1.5]** o contrato único de publicação (NM58),
  **[aplica: EN4.2]** os estados de ativação (carregado ainda não é estado próprio em
  `contratos/fundacao/estados.json` v3, em que a volta manual que falha a partir de aplicado vai a
  degradado) e **[aplica: EN5.15 e EN6.2]** a escada e a promoção por
  evidência;
- falhas candidatas iniciam execução real e não morrem em fila, relatório ou estado falso;
- pendências de turnos são retomadas ou terminalizadas honestamente entre sessões, sem estoque órfão;
- delegações perdidas preservam seu binding até cancelamento/arquivo terminal e não voltam ao ativo;
  cancelar o que está em execução tem dois tempos (X11, v2 do contrato de estados): o pedido marca o
  store e fica "cancelamento pedido" até o término confirmado pelo host, que leva a "cancelamento
  incerto"; "cancelada" só depois da leitura de volta sem efeito. **[aplica: EN5.6]** parar o
  subagente real pela porta e essa leitura de volta;
- a porta neutra governa o fluxo ativo e não é código isolado;
- Omni verifica resultados externos antes de fechar;
- check e release gate passam no payload final, e nenhum teste válido falha. Testes que fixam
  defeito são marcados (`FIXADOR-DE-DEFEITO`, lista em `testes/fixadores-de-defeito.json`, guarda em
  `testes/fixadores-de-defeito.test.mjs`) e invertidos no mesmo commit da correção. Três tipos de
  teste ficam separados e nomeados: (a) comportamento corrigido, (b) regressão válida, (c) uso real.
  Reproduções duráveis e linha de base moram fora de qualquer repositório, numa pasta irmã só de
  leitura, com fixture sintética, hash e contagem; no repositório entram só a marca e a lista;
- conversa longa, memória entre sessões, personalidade e aprendizado real entram na auditoria de
  uso durante o período definido pelo proprietário.

## 13. Fontes executáveis

Quando documento e runtime divergirem, a divergência é defeito. As fontes que precisam concordar
são:

- fronteira: `contratos/arquitetura/` e `docs/decisoes/ADR-002-omni-independente-portas-neutras.md`;
- contexto: `contratos/contexto/` e `runtime/contexto.mjs`;
- personalidade: `contratos/personalidade/`, `runtime/personalidade.mjs` e
  `runtime/feedback-personalidade.mjs`;
- eval: `contratos/eval/`, `runtime/executor-eval-personalidade.mjs` e
  `runtime/rodada-personalidade.mjs`;
- aprendizado: `contratos/aprendizado/`, `runtime/automacao-falhas.mjs`,
  `runtime/autoaperfeicoamento.mjs` e `runtime/evolucao.mjs`;
- operação e delegação: `contratos/operacao/`, `contratos/integracao/`,
  `runtime/ciclo-operacional.mjs` e `runtime/porta-delegacao.mjs`;
- release: `contratos/atualizacao/`, `runtime/release-autonoma.mjs`,
  `runtime/atualizacao.mjs` e `runtime/release-gate.mjs`;
- autoridade (dono: 06): política e registro de concessões em `contratos/fundacao/avaliador.json`,
  `avaliador.schema.json`, `concessoes.schema.json` e `runtime/fundacao/avaliador.mjs`; a política
  vigente de hoje segue em `contratos/operacao/autoridade.json` **[aplica: EN2.1]**;
- compatibilidade: `contratos/fundacao/compatibilidade.json`, `compatibilidade.schema.json` e
  `runtime/fundacao/compatibilidade.mjs`;
- estados comuns: `contratos/fundacao/estados.json`, `transicao.schema.json` e
  `runtime/fundacao/estados.mjs`;
- registro por turno: `contratos/fundacao/registro-turno.json`, `registro-turno.schema.json` e
  `runtime/fundacao/registro-turno.mjs`;
- envelope de evento e identidade com geração: `contratos/fundacao/envelope.schema.json` e
  `runtime/fundacao/envelope.mjs`;
- telemetria de autocorreção: perfis e etapas em `src/core/repair/self-repair-run.ts` (contrato v3,
  com o v2 só para o arquivo que a raiz anterior também lê) e `runtime/telemetria-autocorrecao.mjs`;
- contrato único de publicação **[aplica: EN1.5]**, fila canônica e ponte **[aplica: EN1.3, EN1.4
  e EN5.7]** e pacote entre máquinas **[aplica: EN4.5]**: fontes que ainda não existem como
  contrato.

Defeito aberto: `contratos/eval/execucao-automatica.json` publica por push com leitura de volta
remota, e `contratos/aprendizado/varredura-diaria.json` declara `runtimeGitPublication: false`. O
par se contradiz; fecha com o contrato único de publicação **[aplica: EN1.5]**.
