# Delta normativo do G0 (plano r34, seção NM)

Status: registro de aplicação, 24/12/2026
Base: `origin/main` 8e911ea (contratos do G0 em `contratos/fundacao/` e `runtime/fundacao/`, versão 0.43.0)
Pedido: correção da Trama na validação do G0. A norma do G0 (especificação mestre, ADR e contratos de
fronteira) entra antes dos consumidores; o que depende de entrega posterior fica mapeado aqui, item a item.

## Regra de decisão

- **aplicado**: muda a norma para descrever o desenho aprovado sem alterar o comportamento do runtime
  (texto da mestre ou do ADR, invariante declarativa, contrato inerte). Na mestre, toda regra que o
  runtime ainda não cumpre leva a marca **[aplica: EN…]** (ver o início da mestre), para que a
  diferença seja defeito conhecido e não divergência silenciosa (§13).
- **adiado**: aplicar agora quebraria um consumidor vivo (contrato lido e validado pelo runtime e
  pelos testes) ou contradiria o comportamento que só muda numa EN posterior. Não foi aplicado; a EN
  consumidora aplica a norma junto com o código.
- **entregue no G0**: o contrato novo pedido já existe na base, criado pelas EN0.3 a EN0.8 (PR #36 e
  #37). Este delta só passa a citá-lo na norma.
- Itens de classe risco (NM23, NM30, NM31) tiveram leitura conservadora: nenhum deles muda a semântica
  de autoridade (não concede, não amplia, não troca a fonte da decisão), por isso foram aplicados só
  como texto que restringe ou explica.

Commits do G0 citados: EN0.3 `859098c`, EN0.4 `863ed0c`, EN0.5 `4754b58`, EN0.6 `be25121`, EN0.7
`14e2bff`, EN0.8 `010c79f`. "Este commit" é o commit `docs(norma): delta normativo do G0` que traz
este arquivo.

## Mapa item a item

| id | arquivo | decisão | EN consumidora | motivo | commit |
|---|---|---|---|---|---|
| NM01 | docs/OMNI-ESPECIFICACAO-MESTRE.md §3 | aplicado | EN2.1 (consulta nas três posições); EN1.3, EN1.4, EN5.7 (fila e ponte) | nó "decisão" e fila canônica entram no diagrama; frase "Não existe um segundo ciclo de tarefas escondido na porta" mantida; aponta para `contratos/fundacao/avaliador.json` | este commit |
| NM04 | mestre §4 | aplicado | EN5.1 (gravação pelo compositor); EN5.2 (dicionário único) | registro único por turno descrito e ligado a `contratos/fundacao/registro-turno.*`; hoje não há registro gravado | este commit |
| NM06 | mestre §5 | aplicado; entregue na EN5.5 | EN5.5 | missão com ID, projeto, geração e lease; identidade com geração em `envelope.schema.json`, terminal em `estados.json`; projeto, lease e retomada por projeto e sessão entregues na EN5.5 (`runtime/missao-projeto.mjs`, aplicação `missao-geracao-e-lease`; a marca saiu da mestre §5) | este commit; EN5.5 |
| NM11 | mestre §7 | aplicado | EN1.3 (Actions), EN3.1 (retorno delegado), EN4.2 (ativação) | estados comuns e terminal invariante descritos e ligados a `contratos/fundacao/estados.json` | este commit |
| NM14 | mestre §8 | aplicado | EN3.1; EN3.2 (leitura derivada das 170) | geração e máquina no envelope, retorno com geração certa, "não verificado" sem prova; o esquema da delegação só muda com NM51 | este commit |
| NM19 | mestre §9 | aplicado | EN1.7 (hooks), EN4.1 (trava), EN4.4 (migração) | manifesto e três classes ligados a `contratos/fundacao/compatibilidade.*`; o parágrafo "pode precisar recarregar o plugin" saiu. Nome da terceira classe segue o contrato do G0 (`exige-reinicio`), não o texto da NM19 ("exige versão válida"): ver lacunas | este commit |
| NM22 | mestre §10 | aplicado | EN2.1; EN2.2 | princípio mantido; autoridade no efeito, revogação na hora, origem indeterminada = zero; texto igual às invariantes de `contratos/fundacao/avaliador.json` | este commit |
| NM23 (risco) | mestre §10 | aplicado | EN4.5 (cifra do pacote) | só restringe (privacidade); não toca autoridade. O pacote da casa hoje não é cifrado (`runtime/casa/pacote-casa.mjs:1-3`, só o cofre viaja cifrado): marcado | este commit |
| NM24 | mestre §12 | aplicado | nenhuma (EN0.3 já entregou) | "check e release gate" mantidos e somados ao critério do EN0.3; cita `testes/fixadores-de-defeito.json` e a guarda | este commit |
| NM25 | mestre §12 | aplicado | EN1.5 (publicação só C, NM58), EN4.2 (estados de ativação), EN5.15 e EN6.2 (escada e promoção por uso real) | critério do DoD; hoje a release autônoma publica por push (`execucao-automatica.json`) e há o fixador F01 | este commit |
| NM29 | mestre §13 | aplicado | EN1.5, EN1.3/EN1.4/EN5.7, EN3.4, EN4.5 (fontes que faltam); EN2.1 (política de autoridade) | fontes do G0 listadas com caminho; o par oposto `execucao-automatica.json` (push) × `varredura-diaria.json:16` (`runtimeGitPublication: false`) registrado como defeito aberto | este commit |
| NM30 (risco) | docs/decisoes/ADR-002-omni-independente-portas-neutras.md | aplicado | nenhuma | nota de aplicação separada, sem mudar a decisão (quadro NM.6 da r34); diz que nenhuma linha concede autoridade. A forma (nota ou ADR novo curto) continua decisão do dono: trocar é reversível | este commit |
| NM31 (risco) | contratos/arquitetura/invariantes.json e invariantes.md | aplicado | nenhuma | chave nova `architecture.recordAndDecisionAllowed` (com `grantsAuthority: false`), sem alterar `forbiddenComponentsMeaning`; nenhum consumidor lê essas chaves (o compositor só lê `identity.operationalRole` e `operationalRole.promptRules`, `build-turn-context.ts:194-205`). Muda o payload de integridade: carimbo do coordenador | este commit |
| NM33 | contratos/arquitetura/invariantes.md | aplicado | EN5.15 e EN6.2 (medição) | "rodada humana de 27/08/2026" trocada por uso real na janela de 96.1 com a escada do 08; nenhum teste lê o texto. Muda o payload | este commit |
| NM34 | contratos/operacao/autoridade.json | adiado | EN2.1 (três consultas, revogação, geração, máquina, frescor, referência reconsultada, schema próprio); EN2.4 (inventário antes de zerar `legacy-unscoped` e `untracked-delegation`) | consumidor vivo: `runtime/ciclo-operacional.mjs:142-170` valida o arquivo campo a campo (`delegationCarriesAuthority === true`, `sources.length >= 4`); "origem legada = autoridade zero" muda a semântica de autoridade, o que a regra de risco manda adiar. A norma já está no contrato inerte `contratos/fundacao/avaliador.json` | não aplicado |
| NM36 | contratos/operacao/ciclo.json (delegação) | adiado | EN2.1 (herança da referência com reconsulta); EN3.1 (geração no despacho e no retorno, desfecho "não verificado" separado de `failed`) | consumidor vivo: `ciclo-operacional.mjs:104-135` e `automacao-melhorias.mjs` validam estados e transições por igualdade; `authorityIsInherited: false` sem a reconsulta deixaria a delegação sem autoridade | não aplicado |
| NM37 | contratos/operacao/ciclo.json (melhoria) | adiado | EN3.1 (máquina comum aplicada às melhorias); EN4.2 (ativação incerta, degradado, falha parcial) | `IMPROVEMENT_TRANSITIONS` é comparado por igualdade em `ciclo-operacional.mjs:128`. O mapa proposto está abaixo, como proposta para a EN3.1 | não aplicado |
| NM50 | contratos/contexto/schema.json | adiado | EN5.1 (registro por turno gravado); EN1.2 (aviso de truncamento com a lista do que saiu) | esquema com `canonicalSha256` no catálogo e `parityTest` `testes/contexto.test.mjs`; o snapshot é a saída do compositor. A base do registro já existe sem `text` em `contratos/fundacao/registro-turno.schema.json`. Conferência pedida: no hook, `projections[rota].text` só é injetado (`hook-contexto.mjs:525-526`), não achei gravação do snapshot com texto; o CLI `contexto` o devolve pela saída padrão. Conferência completa na EN5.1 | não aplicado |
| NM51 | contratos/integracao/delegacao.schema.json | adiado | EN2.1 (`authority.ref` resolvido no registro e reconsultado); EN3.1 (geração e máquina no pedido e nos eventos, `schemaVersion` sobe) | esquema com `canonicalSha256` no catálogo, decodificado por `runtime/porta-delegacao.mjs` e conferido por `testes/porta-delegacao.test.mjs`; subir a versão sem o produtor quebra a porta | não aplicado |
| NM56 | contrato novo (concessões) | entregue no G0 | EN2.1 (registro de revogação vivo); EN4.5 (união de vetos e revogações entre máquinas); EN5.4 e EN5.5 (04 e 05 guardam só referência) | `contratos/fundacao/concessoes.schema.json`, `concessoes-vazio.json`, `avaliador.json` (dono 06, zero concessões); mora em `contratos/fundacao/`, não em `contratos/operacao/` como a NM56 sugeria | be25121 |
| NM57 | contrato novo (compatibilidade) | entregue no G0 | EN1.7, EN4.1, EN4.4; EN5.2 (hash do dicionário) | `contratos/fundacao/compatibilidade.*` com raiz, esquema por banco, política e modelo, e as três classes; mora em `contratos/fundacao/`. Faltam hash da política e do dicionário e esquema por estado: ver lacunas | 010c79f |
| NM59 | contrato novo (estados comuns) | entregue no G0 | EN1.3, EN3.1, EN4.2 | `contratos/fundacao/estados.json` com dono, validade, `ativacao-incerta`, `degradado`, `nao-verificado` e terminal invariante | 4754b58 |
| NM60 | contrato novo (envelope e missão) | entregue no G0 (envelope); missão entregue na EN5.5 | EN5.3 (adaptadores pela porta com o envelope); EN5.5 (projeto e lease da missão) | `contratos/fundacao/envelope.schema.json` com máquina, canal, esquema, produtor, versão, referências opacas e identidade com geração (`missao`, `concessao`, `despacho`, `job`). Projeto e lease da missão: EN5.5, no corpo da missão durável (`projectId`, `generation`, `lease`) e em `estados.json`, aplicação `missao-geracao-e-lease` → `runtime/missao-projeto.mjs` | 863ed0c; EN5.5 |
| NM64 | lugar e formato da linha de base e das reproduções | entregue no G0 + norma aplicada | nenhuma | marca e lista no repositório (`testes/fixadores-de-defeito.json`, marcadores `FIXADOR-DE-DEFEITO` e `COBERTURA-FALTANTE`, guarda `testes/fixadores-de-defeito.test.mjs`); reproduções e linha de base numa pasta irmã fora de qualquer repositório (EN0.1, EN0.2), por privacidade (NM23). Mestre §12 diz o lugar e o formato | 859098c + este commit |

## Proposta de mapa dos estados de melhoria (NM37), para a EN3.1

Não normativo até a EN3.1 gravar em versão nova de `contratos/operacao/ciclo.json` ou de
`contratos/fundacao/estados.json` (campo `legado`, que hoje só tem `actions`, `delegacao` e `missao`).

| estado de hoje (`ciclo.json`) | estado comum (`estados.json`) | observação |
|---|---|---|
| `observing` | fora da máquina comum | sinal em observação, ainda sem demanda |
| `ready` | `na-fila` | |
| `implementation-required` | `aguardando` | motivo: implementação |
| `materialized-pending-release` | `preparado` | B1 em ramo ou árvore isolada (EN3.5) |
| `installed-verified` | `aplicado` | readback por raiz da instalada |
| `loaded-verified` | `aplicado` + carregado | carregado não é estado em `estados.json` v1: lacuna L2 |
| `superseded` | `cancelada`, motivo substituída | terminal sem sucesso |
| falha parcial na ativação | `ativacao-incerta`; se a volta falhar, `degradado` | nunca volta a `preparado` (EN4.2) |

## Requisito do G2 pedido pela Trama

> O avaliador distingue política autônoma permanente (não autoriza C) de comando direto autenticado,
> temporário e delimitado à missão (PR, release e deploy rotineiros), com evidência, consulta de
> revogação e escopo no efeito, prova de transmissão de autoridade nos quatro modos e teste de
> revogação; sem bypass do host.

| parte | EN | onde já há base |
|---|---|---|
| consulta de revogação e escopo no efeito; prova nos quatro modos (direto, delegado, rotina, origem indeterminada); teste de revogação entre despacho e efeito | **EN2.1** (dona do requisito) | `contratos/fundacao/avaliador.json` (momentos, falha fechada, revogada antes ou em curso); todo do G0 em `contratos/fundacao/g0-todos-falhando.json` |
| comando direto autenticado entra como fonte do avaliador, com evidência; memória e pedido citado não concedem | EN2.2 | invariantes de `avaliador.json`; motivo `dono-direto-verificado` em `avaliador.schema.json` |
| política autônoma permanente não autoriza C | EN2.5 (concessão A/B1 preparada; nega push e B2) e EN2.4 (inventário das autorizações permanentes) | `concessoes.schema.json` só admite `A`, `B1`, `B2` e `publicacao-documental`; C, D, E e F nunca entram em concessão prévia |
| sem bypass do host | EN2.1 | o avaliador soma um portão ao do host (permissões do Claude Code); nunca o substitui nem o contorna |

Lacuna do contrato: o avaliador v1 do G0 reconhece origem `direto` verificada e devolve `validaAte`,
mas a consulta não liga o comando direto a uma missão nem ao seu prazo. "Temporário e delimitado à
missão" exige versão nova de `avaliador.schema.json` na EN2.1, com teste e carimbo do coordenador.

## Pendências vivas

- **F13** (`testes/executor-eval-personalidade.test.mjs`, diretiva `assume-authorized-operation` no
  dicionário de personalidade): fixador achado fora da lista da r34; invertido na **EN2.3** (o caso
  de autonomia é medido pela política de autoridade; teste do V29 em
  `testes/v29-autoridade-fora-da-personalidade.test.mjs`); a entrada saiu do registro.
- **F14** (`testes/self-repair-run.typescript.test.ts`, telemetria com 4 das 6 etapas): fora da lista
  da r34; só roda depois de `build:test:ts`, que o G0 não executou; inverte na **EN3.4**.
- **C01** (`testes/release-session.test.mjs`): cobertura faltante, sem defeito afirmado; ganhou o caso
  do Q17 (divergência instalada × carregada vira aviso único por sessão, sem bloquear a observação
  segura) na **EN4.1**; a entrada saiu do registro.
- **Cursor da varredura sem teste = cobertura faltante AOE3.** A r34 (AO E3, V36) fala em testes que
  fixam o cursor por data, mas nenhum caso de `testes/varredura-diaria.test.mjs` nem de
  `testes/hook-varredura.test.mjs` afirma o cursor (`examinadosSemFixador` em
  `testes/fixadores-de-defeito.json`). Não há fixador a inverter: falta o teste. Entra com o cursor
  por intervalo na **EN5.12** (RF.2, AC37).
- **Sete lacunas da linha de base do EN0.2** (medidas que a linha de base não conseguiu tomar; a
  comparação da EN1.9 e da EN6.2 não pode afirmá-las):
  1. Q19 revisão humana em minutos por tarefa: não há ID de tarefa comparável nas transcrições.
  2. Q19 custo real: a fatura por mensagem não está na casa; o comparável fica nos tokens por modelo.
  3. Q19 qualidade por tarefa: nenhum registro guarda critério de pronto por tarefa.
  4. R6 a R8 (replay do 07): o teste de replay não está no material durável nem foi reexecutado no EN0.1.
  5. SubagentStart fora de transcrição: o ciclo não grava o início ignorado.
  6. Regravação de `learned` exata por prompt: os jobs de melhoria não são projetados no `omni.db`.
  7. Resíduo `.novo` órfão (§86): não medido, para não ler a casa viva.

## Lacunas deste delta

- **L1.** NM19 chama a terceira classe de "exige versão válida"; o contrato do G0 (`compatibilidade.json`)
  a chama de `exige-reinicio` e decide "recusar e pedir reinício" sob esquema divergente. A mestre segue
  o contrato vigente; se a Trama quiser o nome da NM19, é versão nova do contrato (EN1.7).
- **L2.** NM25 e NM37 pedem preparado, aplicado, carregado e publicado como estados distintos;
  `estados.json` v1 não tem carregado. Fica para a EN4.2 (versão nova do contrato de estados).
- **L3.** NM57 pede hash da política e do dicionário e esquema por estado; o manifesto v1 tem raiz,
  esquema por banco, política por regras e modelo. Hash do dicionário depende do dicionário único
  (EN5.2); o resto entra na EN4.1.
- **L4.** NM60 pede o contrato da missão com projeto e lease; o envelope só traz ID e geração. Fechada
  na EN5.5: projeto, geração e lease vão no corpo da missão durável, com o aplicador declarado em
  `estados.json` (`missao-geracao-e-lease` → `runtime/missao-projeto.mjs`).
- **L5.** Os contratos tocados aqui (`invariantes.json`, `invariantes.md`) estão no payload de
  integridade: o fingerprint da 0.43.0 deixa de bater até o carimbo do coordenador.
