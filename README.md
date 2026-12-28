# Omni

Núcleo canônico de um único agente pessoal: conversa, continuidade de trabalho, memória, contexto,
execução e aprendizado operacional. A interface local é a ilha, em `apps/omni-ilha`. O Omni Desktop
(o Crachá) foi aposentado em 10/11/2026, junto com o broker de acesso e o PostgreSQL 5433.

O fluxo externo de tarefas do Overcore está ligado ao operador, mantendo os projetos
independentes. Consulte [configuração, evidências e limites](docs/integracoes/overcore-task-flow.md).

## O que funciona hoje

```text
pedido
  ↓
personalidade + contexto + memória + estado vivo
  ↓
conversa ou execução/delegação
  ↓
auditoria do turno + evidência verificada
  ↓
aprendizado local
  ↓
regra/procedimento/eval/capacidade portável
```

O plugin escuta mensagens, ferramentas, falhas, subagentes, tarefas e encerramentos. Preferências
estáveis podem ser confirmadas automaticamente; correções geram observações de falha e melhorias;
conclusões verificadas alimentam atalhos. O contexto seguinte recebe apenas o recorte relevante.
Uma conferência diária assíncrona percorre somente sessões ativadas pelo Omni, recupera lacunas dos
sensores e reconhece rotinas repetidas. Evidências já capturadas não são contadas novamente.

Ao atingir o limiar de padrão de falha, uma candidata entra numa fila idempotente. O próximo turno
disponível reivindica no máximo um trabalho, registra `dispatch-requested` e entrega o briefing ao
host. Somente hooks de início provam que um executor realmente começou; uma instrução ou despacho,
sozinho, não prova execução. O ciclo não pede confirmação;
ele herda o objetivo, os alvos e os efeitos já autorizados. Risco muda a preparação — checkpoint,
isolamento, rollback ou compensação e leitura posterior. Somente uma expansão material do objetivo,
um efeito sem recuperação crível ou um novo segredo, privilégio ou compromisso financeiro exige uma
nova decisão. Publicação e promoção global continuam separadas.

Antes de encerrar um pedido executável, o Omni confronta pedido, ações, evidências e estado real. Uma
divergência solicita a correção e pode bloquear o encerramento uma única vez; ela não prova que o
reparo ocorreu. Relato de subagente não vale como sucesso até uma leitura
independente, registrada pela auditoria depois do relato e vinculada ao mesmo objeto. A auditoria sistêmica diária mede recorrência, cobertura de evidência, correção no mesmo
turno, delegações verificadas, efeito do aprendizado e resultados ou alegações de personalidade
registrados; observação real só existe quando uma rodada revisada a comprova.

Pendências agora sobrevivem à sessão em uma fila durável. Em `SessionStart` e `Stop`, o reconciliador
leve executa três etapas sob seu próprio lock, enquanto a manutenção executa seis etapas sob um
single-flight separado e não repete a reconciliação. Os dois perfis permanecem silenciosos e registram
telemetria independente, de modo que uma rodada saudável não esconda a falha do outro. Trabalho com o mesmo fingerprint
do novo pedido pode ser reivindicado, mas só é encerrado depois de nova execução e readback. Registros antigos
sem referência executável viram `owner-reconfirmation-required` ou `historical-unverifiable`; nunca
ganham sucesso retroativo. Delegações órfãs expiram como `cancelled`, e relatos legados sem prova
independente terminam em `archived`. O gate separa essas classes da dívida realmente acionável.

Cada rodada dos reparadores guarda apenas perfil, etapa, estado e fingerprint em
`%APPDATA%\omni\audits\self-repair-runs.json` (schema v2, também lido pela raiz anterior: recebe a
reconciliação) e `self-repair-runs-v3.json` (a manutenção com as seis etapas). O v2 migra o formato
anterior; store inválido vai para quarentena; store de versão futura é lido com aviso e nunca é
regravado. Uma falha de etapa fica observável sem persistir erro,
conversa, ferramenta ou caminho bruto, e nunca vira checklist operacional para o proprietário.

## Separação de dados

```text
Git                                    %APPDATA%\omni
────────────────────────────           ───────────────────────────
personalidade e contratos              memória pessoal
runtime e hooks                        sessões e delegações
regras portáveis                       eventos resumidos
procedimentos portáveis                falhas e atalhos locais
testes e documentação                  evidências e votos em fingerprints
```

Conversa, resposta bruta, log bruto, erro bruto, credencial e dado pessoal permanecem fora do
repositório. O feedback explícito sobre a personalidade guarda somente fingerprints, polaridade e
dimensões; ajusta a resposta seguinte de forma reversível e sinais repetidos viram candidatas
revisáveis, nunca edição silenciosa da identidade.

## Estrutura

```text
Omni/
├── .claude-plugin/          manifesto e marketplace
├── contratos/              arquitetura, contexto, memória, operação, evals e personalidade
├── docs/                   arquitetura, cobertura e validação
├── hooks/                  sensores do ciclo do Claude Code
├── runtime/                motores do Omni
├── scripts/                operador PowerShell
├── skills/omni/            entrada /omni:omni
└── testes/                 gates locais sem chamadas pagas
```

## Uso principal

```text
/omni:omni
/omni:omni atualizar
/omni:omni estado
/omni:omni contexto <tema>
/omni:omni ciclo
/omni:omni delegacoes
/omni:omni melhorias
/omni:omni varredura
/omni:omni auditoria-sistema
```

O operador técnico também expõe `delegacao-preparar`, `delegacao-estado`, `delegacao-leitura-de-volta`,
`melhoria-operacional-promover`, `auditoria-sistema` e `eval-comportamental` por
`scripts/omni.ps1`. Para conferir um dia específico:

```powershell
# O retorno traz dispatch.prompt completo; o estado local guarda somente fingerprints.
.\scripts\omni.ps1 delegacao-preparar --destino executor --prompt "Corrija e teste" --sessao sessao-123 --efeitos "editar|testar" --risco reversible --alcance local-isolated --dados project --modo proceed

# Checkpoint e rollback também atravessam a API pública sem serem persistidos em texto bruto.
.\scripts\omni.ps1 delegacao-estado delegation-UUID running --evidencia agent-start-123 --checkpoint snapshot-123 --rollback restore-123
```

Por padrão, `delegacao-preparar` emite autoridade `owner-intent` herdada e publica o briefing no
estado `visible`. O retorno traz o `delegationId`; todo evento posterior precisa repetir esse ID, e o
adaptador recusa início sem correlação em vez de escolher uma delegação por proximidade. A automação
de falhas preserva o mesmo ID no binding do trabalho para que o hook nativo possa traduzi-lo. A sessão
precisa ter um turno ativo aberto pelo hook; o envelope guarda apenas o fingerprint desse vínculo. `--fonte` e
`--pai` permitem continuar uma autoridade realmente existente no ciclo — um hash inventado é recusado.
Risco altera o preparo, não retira silenciosamente a liberdade de executar dentro do objetivo autorizado.

Para promover `reported` a `verified`, use os IDs de uma ação e de sua evidência `state-readback` na
auditoria (`--acao-auditoria` e `--evidencia-auditoria`). Texto livre em `--evidencia` não prova a
verificação. O prompt integral aparece em `dispatch.prompt`, mas não é persistido no estado do Omni.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\omni.ps1 varredura-dia --data 2026-08-26 --forcar
```

A varredura roda também na abertura da sessão e, no máximo uma vez por hora, após uma resposta. Ela
é uma rede de conferência; o aprendizado por hooks continua sendo o caminho principal.

O comando de varredura coleta, deduplica e classifica evidências locais; ele não publica arbitrariamente
toda candidata encontrada. Quando a varredura é solicitada pelo proprietário, a instrução operacional do Omni
manda o agente continuar, no mesmo fluxo autorizado, com avaliação, materialização portátil, gates,
commit, push e confirmação do `origin/main`. O relatório final precisa separar o que foi encontrado,
o que valeu publicar e o que possui comprovação remota. A manutenção automática em segundo plano
permanece silenciosa. Ela pode acionar o fluxo autônomo estritamente controlado de personalidade;
nesse fluxo, publicação só ocorre depois de eval aprovado, gates, commit versionado, push confirmado,
instalação e readback do mesmo fingerprint.

Uma única configuração local liga o aprendizado ao repositório fonte:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\omni.ps1 repo-configurar --caminho "C:\caminho\do\Omni"
```

O caminho fica em `%APPDATA%\omni\config`, fora do Git. Depois disso, uma melhoria operacional
repetida e pronta pode ser materializada no artefato correspondente, mas permanece como
`materialized-pending-release`. `installed-verified` prova apenas que os arquivos chegaram à raiz de
instalação. Ela só conta como aprendizado efetivo depois que um `SessionStart` executado pela nova
raiz confirmar a mesma versão e fingerprint e o estado chegar a `loaded-verified`.
O hook e a publicação não mantêm lock de estado durante build, Git, rede ou verificação de
integridade: cada gravação usa compare-and-swap curto por transação, preservando outras releases e
impedindo regressão de uma chave que já avançou.
Se uma skill materializada for formalmente retirada e substituída por correção de runtime, o
readback encerra o registro como `retracted`, preservando a prova da troca sem fingir que a skill foi
instalada. Se uma entrada declarativa antiga for explicitamente incorporada por uma candidata
canônica instalada, ela termina como `superseded`; não conta como efeito e não fica presa para sempre
na fila de release.
Mudanças de runtime, hook, roteamento ou capacidade entram em `implementation-required` e são
encaminhadas automaticamente à fila de implementação pela porta neutra. O estado só avança quando um
arquivo executável real é vinculado ao candidato. Esse vínculo exige recibo hash-only da
auditoria: mutação no próprio artefato e readback posterior do mesmo alvo, ambos posteriores ao
estado `implementation-required`. Um arquivo que já existia, sozinho, não prova implementação.
Quando o artefato auditado está em `src/**/*.ts`, a release controla exatamente a fonte e seu emit
`dist/**/*.js`; ambos precisam aparecer depois dos gates e qualquer arquivo extra bloqueia o commit.

O registro técnico desse vínculo usa
`melhoria-operacional-registrar-implementacao <id> --repo <raiz> --artefato <caminho-portátil>` com
os IDs das ações/evidências de mutação e readback produzidos pela auditoria. Ele só leva a
`materialized-pending-release`; gates, release instalada íntegra e o handshake do runtime carregado
ainda são necessários.

## Verificação

A identidade verificável da release vive em `contratos/atualizacao/integridade.json`. O manifesto do
plugin mantém apenas campos suportados; o runtime compara versão pública, versão canônica e
fingerprint do payload, preservando cache e marcando bundles antigos como não verificáveis.
`dist/**` é raiz obrigatória do payload, e o gate enumera entrypoints de hooks, scripts, package e
imports executáveis para impedir que um adapter emitido fique fora do fingerprint.

```powershell
npm.cmd run check
npm.cmd test
npm.cmd pack --dry-run
claude plugin validate .
```

Leia [a arquitetura ativa](docs/arquitetura-ativa.md), a [cobertura real](docs/cobertura.md), o
[backlog de TypeScript, contexto e personalidade](docs/backlog/typescript-e-personalidade.md), a
[auditoria de personalidade, contexto e VS Code](docs/auditorias/2026-08-31-personalidade-contexto-vscode.md),
a [auditoria da autocorreção histórica](docs/auditorias/2026-08-31-autocorrecao-historica.md) e o
[Definition of Done reservado para 27/08/2026](docs/validacao/definition-of-done-2026-08-27.md).
