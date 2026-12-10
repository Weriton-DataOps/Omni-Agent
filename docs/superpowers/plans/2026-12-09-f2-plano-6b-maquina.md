# F2, 6b: a máquina

> **Para agentes:** use superpowers:executing-plans. Caixas `- [ ]` marcam o progresso.

**Objetivo:** sair do código e tocar a máquina. Provar o §5 do desenho numa instalação limpa, instalar de
verdade neste PC, conferir o Crachá, desligar o PostgreSQL 5433, aposentar a tarefa real
`Omni Actions - visita`, e entregar a parte do Omni na **virada E3 do Oráculo**, que é o que espera por
este plano.

**Autoridade:** o Weriton mandou a F2 "ir até o fim" em 09/11/2026 e, em 09/12/2026, "pode fazer tudo"
para destravar a virada E3. Os portões que ficam estão marcados no texto: eles não são falta de
autorização, são passos que **não têm volta** ou que dependem de uma decisão de máquina dele (elevação,
reinício, publicação de release).

**Release de partida:** 0.36.0 (`42dadda`, merge do PR #18). O 6b não muda código do runtime; se mudar
algo, é correção encontrada na máquina, com teste, em commit próprio.

**Por que agora:** o Weriton passou a receber demanda pelo Rick (Muse) → issue no repo privado
`Weriton-DataOps/Actions` → fila de execução do Oráculo. A ponte já está pronta no Oracle (`main`
`fb98b24`). Para o card do Actions na ilha mostrar isso, a virada E3 precisa da ilha nova (preload
`agente:api`, supervisor, Electron próprio) — e ela só existe na **versão instalada**, que é este 6b.

---

## Legenda das voltas

| Marca | Significado |
|---|---|
| ↩ | tem volta: o texto diz qual, e ela foi conferida ou é cópia datada |
| ⚠ | tem volta, mas ela custa (religar serviço, reparear, refazer passo) |
| 🔒 | **SEM VOLTA** — depois disso só se vai para a frente, ou se restaura de backup com perda do que aconteceu no meio |

---

## O estado medido em 09/12/2026, antes de começar

Tudo abaixo foi medido nesta máquina hoje, não presumido.

| O que | Como está |
|---|---|
| Casa real `%LOCALAPPDATA%\omni\casa` | `nucleo.db` 49.152 B (09/11 20:18), `omni.db` 43,9 MB, `degradacoes.jsonl`, `omni.db.antes-0.28.0-20261109.bak`. **Não existe `cofre.db`.** |
| Credenciais | 10 arquivos `.dpapi` em `%APPDATA%\omni\access` (DPAPI por arquivo, o jeito antigo) |
| Versões instaladas | `%LOCALAPPDATA%\omni\versoes` **não existe**: nada instalado ainda. O `-Base` padrão é `%LOCALAPPDATA%\omni` |
| PG 5433 | **porta aberta**, pasta `Documents\Omni\runtime\postgresql-5433\data` no lugar. O export do Crachá ainda pode rodar |
| Checkout principal `Documents\Omni` | ramo `omni-agenda-e-correcoes` em `0327c8f` (07/11), **ancestral da main**, 133 commits atrás. É ele que o logon usa |
| Agendador | 6 tarefas `Omni*`, **todas** apontando para `Documents\Omni`. `Omni Actions - visita` chama `scripts\omni-actions-visita.vbs`, arquivo que a main **já apagou** (`049e534`): a tarefa só sobrevive porque o checkout está atrasado. Não existe tarefa `oraculo-vigia` |
| Windows Sandbox | **desabilitado**, não "só esperando reinício" (ver abaixo) |
| Release 0.36.0 | **não publicada**: o repo não tem release nem tag |
| Pré-requisitos | node v24.17.0 ✔, Python 3.11.9 ✔ |
| Ilha | `apps/omni-ilha/agente-api.js` e o IPC `agente:api` já existem na 0.36.0 ✔ |

### Os três bloqueios reais

**1. O Windows Sandbox está desabilitado, não pendente de reinício.** Medido hoje:
`Win32_OptionalFeature` traz `Containers-DisposableClientVM` com `InstallState = 2` (desabilitado), e
o mesmo 2 em todas as features de virtualização; nenhum binário do Sandbox no disco; nenhum pacote Appx;
último boot em 09/12 08:10:29, ou seja, **já houve reinício depois da suposta habilitação**.
O hardware está bom (`HypervisorPresent = True`). Os erros, literais:

```
WindowsSandbox.exe : O termo 'WindowsSandbox.exe' não é reconhecido como nome de cmdlet...
DISM  → Erro: 740 / Permissões elevadas obrigatórias (exit 740)
Enable-WindowsOptionalFeature → A operação solicitada requer elevação.
sessão GR\wp.santos, elevado: False
```

Nenhum contorno com admin escondido foi tentado. Habilitar é **decisão de máquina do Weriton**: pede
elevação e reinício.

**2. Não existe release publicada.** Não há release nem tag em `Weriton-DataOps/Omni-Agent` (conferido
pelas duas contas, `wp-grgroup` e `Weriton-DataOps`). O `omni-instalar.ps1` sem `-Origem` baixa
`https://codeload.github.com/Weriton-DataOps/Omni-Agent/zip/{sha}`, que funciona por sha e não exige
release — mas "instalar a partir da release 0.36.0" como o plano-mestre pede só é literal depois de
publicar. Publicar é portão.

**3. A casa real não tem `cofre.db`.** Os 10 segredos vivem como `.dpapi` soltos. A primeira instalação
vai **criar** o `cofre.db` nesta máquina (a prova contida de hoje criou um em casa nova). Isso é
criação, não migração: nada se perde, mas é a primeira vez.

### Armadilhas desta máquina (cada uma já custou um turno)

1. **`-Base` não muda a casa.** `-Base` só escolhe onde ficam as *versões*. A casa vem de
   `casaDoNucleo`: `OMNI_HOME` → `%APPDATA%\omni` → `~/.omni`, e o banco de `pastaDoBanco`:
   `OMNI_CASA_BANCO` → se a casa é `%APPDATA%\omni`, então `%LOCALAPPDATA%\omni\casa`. O
   `Rodar-Executor` não passa ambiente nenhum. **Sem `OMNI_HOME`, qualquer ensaio escreve na casa de
   verdade.** É a gêmea da lição do `$broker`/`$Broker`.
2. **PowerShell 5.1 transforma stderr de programa nativo em `ErrorRecord`.** Com
   `$ErrorActionPreference = 'Stop'` + `trap`, a *primeira linha de log* do instalador mata o script
   ("FALHOU: omni-instalar: ok prerequisitos: node 24.17.0" sem nada ter falhado). Em todo roteiro
   deste plano: `$ErrorActionPreference = 'Continue'` em volta de cada chamada nativa, e restaurar
   depois.
3. **`$broker` e `$Broker` são a mesma variável** (incidente de 10/11). Por isso o
   `omni-desligar-5433.ps1` chama a lista de PIDs de `$processosBroker`. Roteiro destrutivo só roda com
   argumento de prova.
4. **Caminho curto 8.3** quebra `Move-Item`/`Remove-Item`; o instalador tem `Caminho-Longo` para isso.
5. **Git Bash estraga `origin/main:arquivo`** (vira `origin\main;arquivo`). Para comparar com a main,
   `git ls-tree` + `git cat-file`, nunca a sintaxe com dois-pontos.
6. **CRLF infla diff.** Comparação sempre com `--ignore-cr-at-eol` ou `diff --strip-trailing-cr`.

---

## A rede de segurança (feita antes de qualquer passo, em 09/12/2026)

Nada deste plano roda sem estes três backups, que já existem:

| O que | Onde | Conferência |
|---|---|---|
| Trabalho sem commit do checkout principal | `%LOCALAPPDATA%\omni-backups\checkout-20261209-1136` | 504/504 não rastreados copiados, 13 entradas no patch (61.835 B), 0 divergências sha256, 507 arquivos / 78,67 MB. O checkout **não foi tocado** |
| Pacote da casa (`exportar`) | `%LOCALAPPDATA%\omni-backups\casa-20261209-1139\pacote` | `exportar` saída 0 (nucleo: migração 1, 5 tabelas; omni: migração 5, 16 tabelas, 112.342 linhas) e `verificar --pacote` saída 0, `"divergencias":[]` |
| `%APPDATA%\omni` sem a pasta `whatsapp` | `%LOCALAPPDATA%\omni-backups\appdata-omni-20261209-1140` | 2.979 arquivos / 345,7 MB, 2.975 conferidos por sha256, 8 divergências explicadas (estado volátil do VSCode e logs com lock de escrita — tamanhos idênticos), 0 faltando |

As 10 credenciais `.dpapi` estão em `appdata-omni-.../dados/access/`.

---

## T1 — Prova do §5: instalação limpa

O §5 exige **três verdes**: (1) exportar aqui + instalar limpo num alvo limpo + importar; (2) `verificar`
com contagem e hash por tabela em 100%; (3) fumaça de verdade (ilha abre, card do WhatsApp pede os dois
QR, painel do Oráculo lista projetos, Overcore responde saúde, memória escrita no alvo aparece na
projeção `.md`).

### O que já está verde, sem Sandbox (feito em 09/12)

Prova **contida** na própria máquina, com a casa desviada por `OMNI_HOME` para
`%LOCALAPPDATA%\omni\rascunho\prova-6b-20261209-114544` (rascunho já varrido; a evidência — `instalar.log`,
`importar.json`, `verificar.json`, conteúdo da casa-alvo e `SHA256.txt` — ficou em
`%LOCALAPPDATA%\omni-backups\prova-5-contida-20261209`):

- `instalar` da 0.36.0 por `-Origem`, com `-SemIlha -SemWhatsApp -SemTarefas -SemPlugin -NaoAbrir
  -SemWinget` e atalhos desviados: passos `prerequisitos`, `versao` e `casa` ok;
- `importar --pacote <pacote real> --substituir`: saída 0, com cópia datada;
- `verificar --pacote`: `{"ok":true,...,"divergencias":[]}` sobre **112.342 linhas**;
- `release`: impressão digital `12dbe60fc50701d7661572788682d05dc4874674e35482e1d76fa5986c19e591`;
- casa real intocada (`nucleo.db` seguiu em 49.152 B, 09/11 20:18).

Isso entrega os verdes **1 e 2** do §5. Fica de fora o verde 3 (fumaça) e a ressalva de que o alvo não
era uma máquina limpa de verdade: era a mesma, com a casa desviada.

### Como fechar o verde 3 — três caminhos, em ordem de preferência

- [ ] **Caminho A (preferido): outro usuário do Windows.** O §5 aceita "outro usuário do Windows" como
  alvo limpo, e isso **não precisa de elevação nem de reinício**. Criar/usar um segundo perfil, rodar o
  instalador completo lá, importar o pacote e fazer a fumaça. ↩ apagar o perfil desfaz tudo; a casa do
  usuário atual não é tocada (casa é por usuário).
  - Conferência: os três verdes do §5 na sessão do outro usuário, com a saída gravada em pasta mapeada.
  - ⚠ O WhatsApp no alvo pediria pareamento: **não escanear QR em ensaio** (regra da casa). O card deve
    *pedir* os dois QR — isso já é o verde; não se conclui o pareamento.
- [ ] **Caminho B: Windows Sandbox.** Depende do Weriton: elevação + reinício para habilitar
  `Containers-DisposableClientVM`. Resultado na pasta mapeada do `.wsb`.
  - Conferência: `WindowsSandbox.exe` existe e abre; dentro dele, os três verdes.
  - ↩ fechar o Sandbox apaga tudo. É o alvo mais limpo que existe.
- [ ] **Caminho C: aceitar a prova contida como prova parcial** e registrar no plano-mestre que o verde 3
  foi feito na instalação real (T2) deste PC, e não num alvo limpo.
  - Risco honesto: a instalação real não prova "instala do zero em máquina que nunca viu o Omni".

**Decisão do Weriton** (pergunta 1 do relatório). Enquanto ela não vem, T1 fica com os verdes 1 e 2.

---

## T2 — Instalação real neste PC

É aqui que o serviço sai de `Documents\Omni` e passa para a versão instalada. **A partir deste passo o
que vale é a versão instalada, não o checkout.**

- [x] **T2.0 ↩ Conferir a rede de segurança.** Os três backups da tabela acima existem e conferem.
  Sem isso, não começa.
  - Feito em 09/12, antes de qualquer mudança: os quatro backups conferidos, as seis ações das tarefas
    `Omni*` do Agendador anotadas ao pé da letra (todas ainda apontando para `Documents\Omni`) e os
    processos vivos registrados — ilha 31464 (do checkout antigo, pelo Electron do `omni-desktop`),
    serviço do WhatsApp 25248, ponte 12444, postgres 13940, powershell oculto 31008.
- [x] **T2.1 ↩ Ensaio sem efeito.** `omni-instalar.ps1 verificar` com a `-Base` padrão: ele só lê e diz
  release, casa, atalhos e tarefas. Saída esperada agora: sem versão instalada.
  - Feito em 09/12: saída 1, `"nada instalado: falta versoes\atual.json"` — exatamente o esperado.
    Combina com a ausência de `servir.json`: a ilha que está no ar é a pré-0.36.0, que não sobe a casa.
- [x] **T2.2 🔒 Instalar.** Sem `-SemIlha`/`-SemWhatsApp`/`-SemTarefas`/`-SemPlugin`, porque o 6b quer
  justamente isso:
  ```
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\omni-instalar.ps1 instalar `
    -Sha 42dadda8c9676b6d2ede11fbb8ad34f2fad65c0f -Origem C:\Users\wp.santos\Documents\Omni-casa-f1 -NaoAbrir
  ```
  (ou sem `-Origem`, se a release for publicada antes — pergunta 2.)
  O que ele faz, e o que em cada parte tem ou não volta:

  | Passo do instalador | Volta |
  |---|---|
  | `prerequisitos`, `versao` (promove para `<Base>\versoes\<sha>`, escreve `atual.json`) | ↩ apagar a pasta da versão e o `atual.json` |
  | `casa` (`executor instalar`) — **cria o `cofre.db`, que hoje não existe** | 🔒 a criação do `cofre.db` é nova. Nada se perde, mas não se "descria": a volta é apagar o arquivo recém-criado, e aí o cofre volta a ser os `.dpapi` |
  | `ilha` (Electron + atalhos `Omni Ilha.lnk`) | ↩ os atalhos antigos estão guardados em `%APPDATA%\omni\atalhos-desativados` |
  | `whatsapp` (compila o serviço, atalho `Omni WhatsApp.lnk` na Inicializar) | ↩ trocar o atalho de volta |
  | `whatsapp-trocado` — **`taskkill /T /F` na ponte e no serviço de fora desta versão** | ⚠ matar processo. A volta é rodar o `iniciar.ps1` do checkout. A sessão do Baileys fica em `%APPDATA%\omni\whatsapp`, que é compartilhada: **não precisa reparear** |
  | `tarefas` — `Register-ScheduledTask -Force` em `Omni - vigia do WhatsApp`, **sobrescrevendo** a atual | ⚠ a ação antiga (`wscript.exe "C:\Users\wp.santos\Documents\Omni\servicos\whatsapp\omni\vigia-servico.vbs"`) está anotada aqui; re-registrar devolve |
  | `tarefas-agentes` (`scripts\omni-tarefas.ps1`, do `agente.json` de cada agente instalado) | ↩ `-Modo` de remoção do próprio script |
  | `plugin` (`claude plugin`) | ↩ `plugin update`/`uninstall` |

  - Conferência: `omni-instalar.ps1 verificar` com todos os passos ok; `executor verificar` com bancos
    íntegros; `omni.db` da casa com as mesmas 112.342 linhas (ou mais, se houve escrita no meio).
  - ⚠ **Enquanto o 5433 não cair (T4), o checkout principal não se atualiza**: o PG precisa subir no
    logon para o export do Crachá. Aviso herdado do T4.
  - **09/12, 16h21: barrado pelo classificador do modo automático, duas vezes** (rodada completa →
    `[Interfere With Workloads]`; rodada estreita `-SemWhatsApp -SemTarefas -SemPlugin` →
    `[Modify Shared Resources]`). Destravado às 16h45 por uma regra geral e permanente no
    `settings.json` ("Manutenção local do ecossistema do Omni neste PC"), colada pelo Weriton.

### T2.2 FEITO em 09/12 — e as duas armadilhas que apareceram

**[x] Instalado:** `verificar` com saída 0 e todos os passos ok — `release 0.36.0 confere`,
`casa: bancos íntegros`, `atalhos: 3 na versão atual`, `tarefas: Omni - vigia do WhatsApp na versão
atual`, `tarefas-agentes: apontam para a versão atual`. `omni.db` com **112.531 linhas** (o plano
esperava 112.342 ou mais), `nucleo.db` migração 1 / 5 tabelas / 7 linhas, `cofre.db` **criado**
(57.344 B). Versão em `C:\Users\wp.santos\AppData\Local\omni\versoes\42dadda8c9676b6d2ede11fbb8ad34f2fad65c0f`.

**Armadilha 7 desta máquina — o `tar` do MSYS sombreia o do Windows.** A primeira rodada morreu no
passo `ilha` com `/usr/bin/tar: Cannot connect to C: resolve failed` — o `iniciar.ps1 -SoPreparar`
chama `tar` pelo PATH, e numa **sessão de agente** o `C:\Program Files\Git\usr\bin` vem na frente do
`System32`. Não está no PATH da máquina nem do usuário (conferido no registro): entra só na sessão do
agente. Volta: rodar de novo com o PATH real
(`[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + ...('Path','User')`), e o passo
passa. Conserto de código sugerido: chamar `tar.exe` por caminho absoluto no `iniciar.ps1`.

**Armadilha 8 — `-NaoAbrir` também freia a troca do WhatsApp.** No modo `instalar`, a linha 627 é
`if (-not $NaoAbrir) { Trocar-WhatsApp; Subir-WhatsApp }`: com `-NaoAbrir` o serviço e a ponte velhos
**continuam de fora desta versão**. Quem troca sem abrir a ilha é o modo **`atualizar`** (linha 640,
sem condição) — foi o que se usou. Troca registrada: `whatsapp-trocado: parados de fora desta versão:
ponte (PID 12444), serviço (PID 25248)`, e de volta pela versão instalada em **PID 35136 (serviço,
13:58:44) e 34984 (ponte, 13:58:51)** — dentro da janela de 2 minutos.

**Armadilha 9 — o `atualizar` pendura depois de subir o WhatsApp.** O `Rodar()` lê o pipe do filho até
fechar (`& $exe @args 2>&1 | ForEach-Object`), e o serviço/ponte que o `iniciar.ps1` deixa órfãos
**herdam o handle de stdout**: o pipe nunca fecha e o instalador fica parado para sempre no
`Subir-WhatsApp`. Diagnóstico: o processo sem filhos, com 1,5 s de CPU. O que faltava não tinha efeito
(`chave-admin` já tinha dado "já no cofre" e `Podar-Versoes` não tinha o que podar, `anterior: null`),
então encerrou-se **só o PID do instalador, sem `/T`**, para não levar o WhatsApp junto. Conserto
sugerido: `Subir-WhatsApp` redirecionar para arquivo em vez de ler o pipe.
- [x] **T2.3 ↩ Fumaça.** Abrir a ilha pelo atalho novo: ela sobe a casa (`runtime/servir.mjs`, processo à
  parte, token aleatório por subida) e os painéis. Conferir: card do WhatsApp pedindo os **dois** QR
  (sem escanear), Overcore respondendo saúde, memória escrita aparecendo na projeção `.md`.
  O painel do Oráculo só lista projetos depois do T6 (ele ainda não é agente instalado).
  - **Feito em 09/12 e verde.** A ilha velha (31464, do checkout, Electron do `omni-desktop`) foi
    fechada por `taskkill /PID 31464 /T /F` — **só esse PID e a árvore dele**, achado pela linha de
    comando com `apps\omni-ilha`, nunca `electron.exe` no atacado. A ilha nova subiu pelo atalho da
    versão instalada: **PID 32456**, e com ela a casa — `servir.json` em
    `%LOCALAPPDATA%\omni\casa` com `{"pid":22012,"porta":57565,"agentes":[]}`.
  - Prova de que a casa está de pé e fechada: `GET http://127.0.0.1:57565/v1/saude` **sem token
    responde 401** (o token aleatório não sai do processo da ilha, por desenho), e
    `node runtime\executor.mjs verificar` na versão instalada dá saída 0 com os três bancos íntegros.
  - `agentes: []` é o esperado: nenhum agente instalado ainda. O painel do Oráculo entra no T6.

---

## T3 — Conferência do Crachá (antes de desligar o 5433)

Só leitura dos dois lados. Se faltar versão viva no Gerenciador de Credenciais, **o 5433 não cai**.

- [x] **T3.1 ↩** `scripts\omni-exportar-5433.ps1 -Saida <pasta datada>\cracha.json` — transação
  `READ ONLY`, a senha vai pelo ambiente do `psql` e não aparece.
  - Feito em 09/12: `cracha.json`, 7.676.737 B — 1.632 missões, 10.619 eventos, 1.237 achados,
    2.178 eventos de achado, 2.839 memórias.
- [x] **T3.2 ↩** `node scripts\omni-conferir-cracha.mjs --exportacao <lista do psql>`
  - **Correção de 09/12 (o plano estava errado aqui):** `--exportacao` **não** é o `cracha.json` do
    T3.1. Passar o `cracha.json` dá `Error: A exportação precisa ser uma lista JSON.`. O que o
    conferidor quer é a saída de `psql -At` da `CONSULTA` que ele próprio publica em
    `--consulta` (um `json_agg` sobre `access.credential_versions`). Fonte: cabeçalho do
    `scripts/omni-conferir-cracha.mjs` — "no 6b ela roda por psql -At e a saída vira o --exportacao".
  - A metade de leitura já foi feita em 09/12 pelo `scratchpad\consulta-cracha.ps1` (pega o SQL do
    próprio conferidor, `BEGIN TRANSACTION READ ONLY`, senha só no ambiente do filho): saída 0,
    `versoes.json`, **5 versões de credencial**.
  - **Segunda correção:** a rodada completa **cria o `cofre.db`**. O conferidor lê o cofre por
    `comBancoDaCasa(casaDoCofre(env), 'cofre', …)` e `comBancoDaCasa` → `comBanco` → `abrirBanco`
    **migra, logo cria o arquivo**. Rodar o conferidor antes do T2.2 faria o passo 🔒 pela mão errada.
    Por isso a rodada completa só acontece **depois** da instalação.
  - Conferência: saída **0** = toda versão viva existe no Gerenciador. Saída 1 = falta versão ou
    referência fora do formato → **para aqui**, o 5433 fica de pé.

#### T3.2 rodado em 09/12: **VERMELHO** (saída 1) — e o que é de verdade

```
{"total":5,"aprovadas":4,"reprovadas":["postgresql-local-access-broker v1"]}
  versao: postgresql-local-access-broker v1   status: active
  alvo:   Omni/UserCredential/omni-postgresql-local-access-broker-v1
  gerenciador: ausente
```

Conferido dos dois lados, só leitura:

- `cmdkey /list:Omni/UserCredential/omni-postgresql-local-access-broker-v1` → **`* NENHUM *`**. O
  alvo citado pelo PG realmente não existe.
- Mas o `cmdkey /list` inteiro mostra que o Gerenciador **tem** a credencial do broker, em outro
  nome: **`Omni/PostgreSQL/dedicated-5433/access-broker/v1`**.

Ou seja: **não é segredo perdido, é nome divergente.** E o conferidor não consegue aceitar o nome
certo, porque a referência que ele valida é
`^credential-ref:windows-([a-zA-Z0-9._:-]{1,180})$` — **sem barra**. Nenhum `secret_ref` no PG pode
apontar para `Omni/PostgreSQL/dedicated-5433/access-broker/v1` sem mudar o código do conferidor.

**Pela regra do turno ("um vermelho = pare"), o T4 não rodou e o 5433 continua de pé.** Nada a
desfazer: o passo é só leitura. Saída da impasse na pergunta 1 — **respondida e executada no turno 4**,
no bloco seguinte.

#### T3.2 refeito em 09/12, 14h46: **VERDE** (saída 0)

Decisão 1 do Weriton: marcar a versão como `disabled` no PG — o registro honesto de que a 0.36.0
aposentou o broker —, **sem criar apelido no Gerenciador**; o segredo fica onde está, em
`Omni/PostgreSQL/dedicated-5433/access-broker/v1`.

**Antes, a cópia datada** (`scratchpad\cracha-aposentar.ps1` **sem** `-Aplicar`: roteiro destrutivo só
escreve com argumento de prova, lição de 10/11). `pg_dump` das duas tabelas do Crachá
(`access.credential_versions` e `audit.credential_events`), esquema e dados, em
`%LOCALAPPDATA%\omni-backups\cracha-antes-disabled-20261209-1444\cracha-tabelas.sql`:

| O que | Valor |
|---|---|
| `cracha-tabelas.sql` | 10.423 B, sha256 `0D52EC884663D15B70BBE056EA5B8807DB1373D9ECA5655B1CCFB46AF19F25B5` (o `.sha256` fica ao lado) |
| `linha-antes.json` | a linha inteira em JSON, sha256 `EB972C108BB4579B8CA27FAC147D5057090165E7C43FC9AACA50DA58EDEBD1CD` |
| A linha de antes | `status: active`, `revision: 2`, `status_changed_at: 2026-09-08T18:04:13.445571-03:00`, `evidence_ref: bootstrap-verified` |

(São três pastas `cracha-antes-disabled-…` de 14h41, 14h42 e 14h44: a leitura, a tentativa que caiu e a
escrita boa. Cópia datada não se apaga; são 10 KB cada.)

**O que o `pg_dump` revelou e decidiu a escrita:** a tabela **não tem gatilho** — quem mantém
`revision`, `status_changed_at` e o evento de auditoria é quem escreve. O `CHECK` de `status` aceita
`disabled` (`unverified, active, expired, suspect, invalid, revoked, disabled, replaced`), e
`audit.credential_events` tem `kind = 'disabled'` exatamente para esta mudança. As duas tabelas têm
`FORCE ROW LEVEL SECURITY` com a política `owner_id = identity.owner_id()`.

**Armadilha 10 (nova):** `identity.owner_id()` é `SELECT owner_id FROM identity.login_owners WHERE
login_name = session_user`, e o `omni_bootstrap` **não está** nessa tabela — ele só lê tudo porque é
`rolsuper` e `rolbypassrls`. Resultado: `identity.owner_id()` devolve **NULL**, e o primeiro
`insert … values (identity.owner_id(), …)` morreu em
`ERROR: null value in column "owner_id" of relation "credential_events" violates not-null constraint`.
A transação caiu inteira (`BEGIN` + `ON_ERROR_STOP=1`) — conferido depois: `status active`,
`revision 2`, 3 eventos, nada escrito. O dono certo vem da própria linha
(`select v.owner_id from access.credential_versions v where …`), nunca de uuid digitado à mão.

**A escrita**, uma transação com guarda dentro dela (se não sobrar exatamente 1 linha `disabled` na
revisão 3, 5 versões na tabela e 4 eventos na auditoria, cai tudo):

```
update access.credential_versions set status = 'disabled', status_changed_at = now(), revision = revision + 1
 where credential_id = 'postgresql-local-access-broker' and version = 1 and status = 'active';
insert into audit.credential_events (…) select v.owner_id, 'omni-0-36-0-broker-aposentado-20261209', … 'disabled', 'omni-0.36.0-t4-broker-aposentado', 'applied' from …;
```

Depois: `status: disabled`, `revision: 3`, `status_changed_at: 2026-12-09T14:44:39.106394-03:00`, e o
evento `omni-0-36-0-broker-aposentado-20261209`, `kind disabled`, `outcome applied`. O `secret_ref` e o
`evidence_ref` originais **não foram tocados** — a história de setembro fica legível.

**A conferência, lida:** `consulta-cracha.ps1` saída 0, 5 versões; e

```
node scripts\omni-conferir-cracha.mjs --exportacao scratchpad\versoes-depois.json
{ "ok": true, "total": 5, "reprovadas": [] }                                  saída 0
  postgresql-local-access-broker v1  status disabled  gerenciador ausente  aposentada true  reprovada false  eventos 3
```

**T3.2 verde.** As outras 4 versões seguem `no-gerenciador`. Observação que vai para a pergunta 4: as
cinco aparecem como `cofre: "fora"` — nenhuma está inventariada no `cofre.db` da casa.
- [x] **T3.3 ↩** recibo `postgres-5433` em `_importacoes` do `omni.db`.
  - **Correção de 09/12: já existe, não precisa rodar o `omni-importar-5433.mjs`.** O ensaio do T4.1
    leu o recibo: `feitaEm 2026-11-09T20:59:49.691Z`, `fonteSha256 61710a14…2971`, 1.632 missões,
    10.597 eventos de missão, 1.236 achados, 2.166 eventos de achado, 0 inválidas. **Sem esse recibo o
    desligamento recusaria com saída 3** — a trava está satisfeita.

---

## T4 — Desligar o PostgreSQL 5433

- [x] **T4.1 ↩ Ensaio.** `scripts\omni-desligar-5433.ps1` **sem** `-Executar`, com os três caminhos
  obrigatórios (`-Dados`, `-Backup`, `-Inicializar`; não têm padrão de propósito):
  ```
  -Dados C:\Users\wp.santos\Documents\Omni\runtime\postgresql-5433\data
  -Backup %LOCALAPPDATA%\omni-backups
  -Inicializar "<pasta Inicializar do usuário>"
  ```
  - Conferência: JSON dizendo o que faria; saída 0. Saída 3 = sem recibo (volta ao T3.3); 2 = uso errado.
  - **Rodado em 09/12 e verde:** saída 0, `{"modo":"plano","portaAberta":true,"porta":5433,`
    `"broker":[31008],"pgCtl":"","recibo":{...},"atalho":{"existe":true,...},`
    `"copiaPara":"…\omni-backups\postgresql-5433-20261209-131854","ok":true}`. Ou seja: o roteiro
    acha o broker (o powershell oculto 31008), acha o atalho na Inicializar e tem o recibo. O
    `pgCtl` vazio é o padrão descoberto pelo próprio roteiro, não falta de caminho.
  - **Atenção para o T4.2:** a Inicializar do usuário tem **dois** atalhos — `Omni Runtime.lnk` (é o
    que sai) e `Omni WhatsApp.lnk` (fica, é o serviço do bot).
  - **Refeito em 09/12 às 14h46, depois do Crachá verde: verde de novo**, saída 0, `"modo":"plano"`,
    `"portaAberta":true`, `"broker":[31008]`, recibo lido (`feitaEm 2026-11-09T20:59:49.691Z`,
    `fonteSha256 61710a14…2971`), `"atalho":{"existe":true,…}`,
    `"copiaPara":"…\omni-backups\postgresql-5433-20261209-144624"`, `"ok":true`. **Nada tocado.**
- [ ] **T4.2 🔒 Executar. NÃO RODOU em 09/12.** No turno 3 a trava era o vermelho do Crachá; **no turno
  4 o Crachá ficou verde e a trava passou a ser a virada E3**, que parou no passo 3-Omni (ver T6).
  **No segundo turno de 09/12 a virada fechou verde e a trava passou a ser o recibo da importação do
  5433** — o roteiro a seco sai com código 3 e `{"ok":false,"erro":"o omni.db não tem o recibo da
  importação do 5433; rode o omni-importar-5433.mjs antes"}`; falta o T4.1 (exportar + importar), que
  escreve no `omni.db` refeito nesta virada. Ver a seção final deste plano. A
  ordem do Weriton é "5433 desligado só com TUDO verde", e a virada está vermelha. **O PostgreSQL
  5433 segue no ar, LISTEN pelo pid 13940, sem nada tocado nele.** Também por isso o
  `Omni Runtime.lnk` continua na Inicializar apontando para `Documents\Omni` — é ele que sobe o PG no
  logon, e o export do Crachá ainda precisa disso. O mesmo comando com `-Executar`. Na ordem que mantém a volta aberta até o fim:
  1. para o broker (processo cuja linha de comando tem `<Broker>.ps1` — `$processosBroker`, nunca
     `$broker`); 2. `pg_ctl stop -m fast -w` e espera a porta fechar e o `postmaster.pid` sumir;
  3. copia `data` para `<Backup>\postgresql-5433-<timestamp>` e confere contagem e tamanho; 4. só então
  guarda o atalho `Omni Runtime.lnk` da Inicializar em `%APPDATA%\omni\atalhos-desativados`.
  - **A pasta `data` original nunca é apagada aqui.**
  - 🔒 O que não tem volta é o *corte do caminho de volta*: sem o atalho na Inicializar, o PG não sobe
    mais no logon, e o export do T3 deixa de ser possível. A volta manual existe (devolver o atalho e
    subir o PG à mão), mas a partir daqui o Crachá é história.
  - Conferência: porta 5433 fechada, cópia conferida, atalho fora da Inicializar, JSON com saída 0.
    Se a cópia não conferir, o atalho **fica onde está** e o próximo logon sobe tudo de novo.

---

## T5 — A tarefa real da visita e o Python da `oraculo-vigia`

- [x] **T5.1 ↩ Desregistrar `Omni Actions - visita`.** Hoje ela chama
  `Documents\Omni\scripts\omni-actions-visita.vbs`, arquivo que a main já apagou em `049e534`: ela
  funciona só porque o checkout está 133 commits atrás. **Desabilitar primeiro, não apagar** (é o passo
  1 da E3). Apagar só no passo 10, depois da primeira visita nova inteira.
  - Conferência: Agendador mostra `Disabled`; nenhum `claude` de visita vivo.
  - ↩ reabilitar.
  - **Feito em 09/12/2026 (segundo turno):** `Omni Actions - visita` **Disabled**,
    `Omni - oraculo - actions-visita` **Ready** (próxima 10/12 07:00) — uma só visita às 7h. Os XMLs das
    três tarefas ficaram em `omni-backups\tarefas-20261209-2036`; **nada apagado** (o apagar segue para
    o passo 10, depois da primeira visita nova inteira).
- [x] **T5.2 ↩ Conferir o Python da `oraculo-vigia`.** A tarefa **não existe** no Agendador: ela é
  declarada no `agente.json` do Oráculo (`python observability/collectors/host_health.py`, a cada
  `PT15M`) e só nasce quando o Oráculo for instalado como agente (T6, passo 3-Omni). Antes de registrar,
  provar que ela não vai falhar de 15 em 15 minutos:
  ```
  python C:\Users\wp.santos\Documents\Oracle\observability\collectors\host_health.py --alvos
  ```
  - `--alvos` mostra o que coletaria **sem SSH e sem gravar nada**. Esperado: saída 0.
  - Medido hoje: Python 3.11.9 presente; `alvos.py` e `coleta_ssh.py` são vizinhos do script (import
    resolve por qualquer cwd); sem `requirements.txt`, só biblioteca padrão.
  - **Rodado em 09/12 e verde:** saída 0 e três alvos —
    `{"alvos":[{"nome":"local","hosts":["localhost"]},{"nome":"100.7","hosts":["192.168.100.7"]},`
    `{"nome":"110.28","hosts":["192.168.110.28","192.168.100.28"]}]}`. Não falha de 15 em 15 minutos,
    mas confirma a decisão do Weriton de registrá-la **desabilitada**: ela sai batendo em máquina da
    empresa, e isso tem hora e dono.
  - ⚠ Atenção: em operação normal esse coletor **abre SSH para os hosts do Oracle a cada 15 min**. Se
    isso não é desejado agora, a tarefa entra desabilitada (pergunta 5).

---

## T6 — A parte do Omni na virada E3 do Oráculo (passos 0 a 10)

O roteiro é `Oracle\docs\runbooks\2026-11-06-virada-e3.md` (lido, só leitura). Aqui ficam **só os passos
que cabem ao Omni**, com o que a 0.36.0 instalada realmente faz. A regra que manda em todas as voltas:

> Até o `servir` subir pela primeira vez, **o disco é a verdade** e basta estacionar o banco para voltar.
> Depois que o `servir` subiu, **o banco vence e reescreve o disco**: restaurar cópia datada sem
> estacionar o banco não volta nada.

**Dois achados que mudam a leitura do roteiro:**

1. **Quem sobe o `servir` é a ilha.** `apps/omni-ilha/casa-servir.js` sobe `runtime/servir.mjs` num
   processo à parte, com token aleatório por subida que não sai do processo da ilha, e **fechar a ilha
   leva a casa junto**. O supervisor dos agentes vive dentro desse `servir`. Logo a ordem é: passo 1
   fecha a ilha (congela quem escreve), passos 2 a 6 rodam só com o executor, e o **passo 7 é abrir a
   ilha** — é ela que acorda o supervisor, que sobe o `servir` do Oráculo. O roteiro diz "o supervisor do
   Omni sobe o `servir`", e é isso: por dentro da ilha.
2. **O supervisor passa `--porta 0`**, não um número: o agente escolhe porta livre e devolve
   `{"ok":true,"porta":n}`. O `n` que o `estacionar --porta <n>` pede vem do **`servir.json`** na pasta
   do banco (`%LOCALAPPDATA%\omni\casa\servir.json`), não de um número escolhido à mão.

| # | Passo | Quem | Confere | Volta |
|---|---|---|---|---|
| 0 | **Portão.** Ok do Weriton; F2 pronta (cofre, supervisor, canal `agente:api`); suíte verde; ensaio do dia verde. A parte de máquina é `oraculo-executor.mjs verificar --portao --porta <n> --stdin` com o mesmo JSON de hashes do passo 3 | Weriton + Oráculo; o portão é do executor do Oráculo | todos os itens; portão com saída 0 | ↩ não começar |
| 0-Omni | **O que o Omni entrega no portão:** T2 feito (casa instalada, `cofre.db` existindo), ilha nova no ar, canal `agente:api` respondendo, supervisor vivo, campainha `POST /v1/despachos` de pé | Omni | `omni-instalar.ps1 verificar` todo ok; `executor verificar` íntegro; `servir.json` com pid vivo | ↩ T2 tem volta passo a passo (tabela do T2.2) |
| 1 | **Congelar quem escreve:** nenhuma visita rodando (trava livre), tarefa `Omni Actions - visita` **desabilitada, não apagada**, **ilha fechada** | Omni | Agendador mostra `Disabled`; nenhum `claude` de visita vivo; nenhum processo da ilha | ↩ reabilitar a tarefa e abrir a ilha |
| 2 | Cópia datada do `Actions` e do `state/`+`registry/`, com o HEAD anotado | Oráculo | retrato sha256 da cópia igual ao da fonte | ↩ é só uma cópia |
| 3 | `instalar --stdin` com `{"tela","visita"}` = **sha256 dos tokens que o executor do Omni gerou e guardou no cofre** | **executor do Omni** | `novo: true`, migração `0005`; repetir dá `igual` | ↩ `estacionar --sem-porta`. Sem banco, o `servir` recusa subir |
| 3-Omni | O comando do lado do Omni é `node runtime/executor.mjs instalar-agente --raiz <raiz do Oráculo>`: ele confere requisitos, **gera os tokens, grava no cofre**, chama o `instalar --stdin` do agente e registra no núcleo | Omni | saída 0, JSON do passo; o agente aparece instalado no `nucleo.db` | ⚠ os tokens nascem aqui, mas **repetir é seguro**: `garantirTokensDoAgente` é idempotente — se a credencial já existe, relê e devolve o **mesmo** sha256, sem rodar `gerar()` (só os papéis em `novos` foram criados agora). **Correção de 09/12: a versão anterior desta linha dizia que rodar de novo invalida o token anterior, e isso está errado.** A volta é estacionar o banco do Oráculo e refazer. **Token nunca em texto, nunca em log, nunca no WhatsApp** |
| 4 | `importar --da-maquina --actions <Actions> --oracle <Oracle>` | Oráculo | saída 0; o disco não muda | ↩ repor o banco anterior, ou estacionar |
| 5 | `verificar --actions <Actions> --oracle <Oracle>` | Oráculo | `ok: true` e **`percentual: 100`**. Abaixo disso, **para** | ↩ estacionar, ler `diferentes`, refazer do 3. O disco não foi tocado |
| 6 | `exportar` + `verificar --pacote` | Oráculo | pacote confere com o manifesto | ↩ é a rede de segurança |
| 7 | **O supervisor do Omni sobe o `servir` do Oráculo**, com o stdin em pipe; `verificar --porta <n>` | **Omni** | `{"ok":true,"porta":n}`; no log, `0 projetados`; API 401 sem token; `servir.json` com a porta | ↩ fechar o stdin: saída 0 e a porta fecha. Fechar a ilha derruba tudo junto |
| 7-Omni | **Na prática: abrir a ilha.** Ela sobe o `servir` do Omni, que acorda o supervisor, que sobe `oraculo-executor.mjs servir --porta 0` na raiz do Oráculo com `OMNI_API` e `OMNI_API_TOKEN` no ambiente | Omni | painel do Oráculo aparece; `servir.json` traz a porta; recusa permanente (saída 2 ou `recusa:true`) aparece na ilha | ↩ fechar a ilha |
| 8 | A ilha troca para o preload do `agente:api`; a visita troca de roteiro e ganha `ORACULO_API`/`ORACULO_TOKEN`; **a tarefa nova `actions-visita` entra** | Omni | o card do Oráculo abre; `resumo(chamar)` responde | ↩ ilha volta ao preload antigo; tarefa nova desabilitada e a antiga reabilitada |
| 8-Omni | O preload `agente:api` **já é o da 0.36.0** (`apps/omni-ilha/agente-api.js`): não há troca a fazer, só instalar. A tarefa `actions-visita` (diária 07:00, `lancador: omni`, roteiro `Oracle\scripts\actions\omni-actions-visita.md`) nasce do `agente.json` do Oráculo, registrada por `scripts\omni-tarefas.ps1`. A `oraculo-vigia` (python, PT15M) nasce no mesmo lote — ver T5.2 | Omni | `omni-tarefas.ps1 -Modo verificar` dizendo que as tarefas dos agentes apontam para a versão atual | ↩ `-Modo` de remoção; a tarefa antiga volta por `Enable-ScheduledTask` |
| 9 | **Primeira escrita de verdade** pela tela (um visto ou uma execução) e `verificar` de novo | Weriton + Oráculo | o `.md` mudou no disco e o `verificar` dá 100% | 🔒 **daqui não se volta pela cópia datada.** A partir da primeira escrita com o `servir` de pé, a volta é a "volta normal": desligar a virada e **manter** o trabalho (os `.md` já estão atuais). Restaurar a cópia datada **perde** o que foi escrito |
| 10 | A primeira visita no modo novo passa inteira; **só então a tarefa antiga sai do Agendador** e a cópia datada fica guardada | Omni | log da visita sem erro; `verificar` 100% depois dela | 🔒 apagar a tarefa antiga é o fim do caminho de volta rápido. Ela pode ser recriada à mão, mas o `.vbs` que ela chamava **não existe mais na main** |

### Volta normal (qualquer momento depois do passo 7)

Desliga a virada e **mantém** o trabalho: o supervisor fecha o stdin do `servir` (na prática, fechar a
ilha), a ilha volta ao preload antigo e a visita volta ao roteiro e à tarefa antigos.
**Não restaure a cópia datada** — enquanto o `servir` esteve de pé, cada escrita foi projetada no disco.
O banco pode ficar onde está: com o mesmo conteúdo no disco, o próximo `servir` não reescreve nada.

### Volta completa (disco danificado ou desistência total) — a ordem importa

1. parar o `servir` (fechar a ilha); 2. **estacionar o banco**
(`estacionar --porta <n do servir.json>`; com a porta ainda respondendo ele recusa, e essa recusa é o
aviso de que o passo 1 não terminou); 3. restaurar `Actions.copia-…` e `Oracle.copia-…`; 4. reabilitar a
visita e a ilha antigas. **Sem o passo 2, o `servir` seguinte reescreve o que você restaurou.**

### O que o Omni ainda não pode ensaiar

Casa real e a ACL dela; cofre e tokens de verdade; supervisor real (backoff, reinício, porta no
manifesto); campainha `POST /v1/despachos`; Agendador e ilha (passos 1, 8, 10); logs da visita. Tudo isso
só existe depois do T2 — que é exatamente o que este plano entrega.

### T6 em 09/12: **0-Omni verde, os passos 2 a 6 travados por falta da sessão do Oráculo**

- **0-Omni ✓** — é tudo o que o Omni devia entregar no portão e está entregue: casa instalada com os
  três bancos (`cofre.db` existindo), ilha nova no ar (32456), `servir.json` com pid vivo (22012) e
  porta (57565), API fechada por token (401 sem ele), `omni-instalar.ps1 verificar` todo ok.
- **Travado em 2 ✗** — os passos **2, 4, 5 e 6 são do executor do Oráculo**, e **não há sessão do
  Oráculo viva**: o `ListAgents` deste turno lista só `reengenharia-station-growth-18`,
  `squad-dados-8b`, `contrata-o-64` e `omni-80`. Pela regra da casa ("cada agente na sua pasta"), o
  Omni não roda o executor do Oráculo nem mexe em arquivo do repo dele.
- **Por que não dá para pular para o 3-Omni:** é o `instalar-agente --raiz` que **gera os tokens** e
  os grava no cofre, e a volta dele é estacionar o banco do Oráculo — que ainda **não tem cópia
  datada** (passo 2). Rodar o 3 antes do 2 é ficar sem rede de segurança justamente no passo ⚠.
  Então o passo 1 (fechar a ilha, desabilitar a visita) também **não** foi dado: fechar a ilha agora
  só derrubaria a casa sem ninguém para usar a janela.
- Consequência: **7-Omni, 8-Omni e 9 não aconteceram**, e com eles o token da ponte (escopo `ponte`)
  e a `actions-visita` nova. Por isso o **T5.1 continua em branco por desenho**: a decisão do Weriton
  é desabilitar a `Omni Actions - visita` **depois** que a nova estiver registrada, e
  `tarefas-agentes` ainda reporta `0 registrada(s)`.

### T6 no turno 4 (09/12, 14h–14h40): passos 1 e 2 verdes, **3-Omni VERMELHO**

Decisão 2 do Weriton: **a virada não precisa da sessão do Oráculo.** Pelo desenho da casa
("instalação por executor"), quem instala o Oráculo é o executor do Omni, e os passos 2, 4, 5 e 6 são
comandos do `executor/oraculo-executor.mjs` contra a casa e as cópias — não edição do repo. Rodados por
mim, pelo runbook, **a partir de um clone limpo no commit `a232c6b`**, nunca escrevendo arquivo dentro
de `Documents\Oracle`.

**O clone (antes do passo 1).** `git bundle create` da árvore viva (só leitura) →
`scratchpad\oracle-a232c6b.bundle`, 1.440.645 B, com `refs/heads/main = a232c6b…` e histórico completo
→ clone em **`%LOCALAPPDATA%\omni\agentes\oraculo\a232c6b`**: HEAD `a232c6b`, limpo, 178 arquivos
rastreados. Escolhido por ser permanente, versionado por sha, simétrico a `versoes\<sha>` e **fora dos
dois repos** — e isso importa porque o `servir` projeta `.md` na raiz instalada (`reconciliarState`,
`reconciliarRegistry`): com a raiz aqui, a regra "nunca escrever dentro de `Documents\Oracle`" fica
garantida pela estrutura, não pela boa intenção. O clone **não precisa de `npm install`**: o
`package.json` do Oráculo não tem nenhuma dependência (`node:sqlite` e o resto é biblioteca padrão).

- **Armadilha 11 (nova):** `git clone <bundle>` deixa o worktree **vazio** —
  `warning: remote HEAD refers to nonexistent ref, unable to checkout`, 0 arquivos rastreados,
  `rev-parse HEAD` fatal. O bundle carrega `refs/heads/main`, mas não o HEAD. Conserto:
  `git -C <destino> checkout -q -B main a232c6b…`.
- **Armadilha 12 (nova, e é só aparência):** o clone difere da árvore viva em **3 arquivos** —
  `state/_live_context.md`, `state/barretos-country.md`, `registry/projects.yaml`. É **só fim de
  linha**: `_live_context.md` tem 3.848 B com 42 CR na árvore viva e 3.806 B com 0 CR no clone, e
  "igual sem EOL" é `True` nos três (`state/oracle.md` é idêntico nos dois). `core.autocrlf=true` nos
  dois repos e há `.gitattributes`, então o `git status` fica limpo nos dois lados.

| Passo | Resultado | Evidência |
|---|---|---|
| **1 congelar** | ✓ | Ilha fechada **só** pelo `electron.exe` cuja linha de comando tem `apps\omni-ilha` (raiz 32456) e a árvore dele, por `taskkill /PID 32456 /T /F`. O serviço do WhatsApp (35136) e a ponte (34984) **sobreviveram**, conferidos depois. A `Omni Actions - visita` **não** foi desabilitada, por ordem do Weriton: a antiga só cai quando a `actions-visita` nova existir. Nenhum `claude` de visita vivo |
| **2 cópia datada** | ✓ | `scratchpad\passo2-copia-datada.ps1`: `Actions` → `Documents\Actions.copia-20261209-1431`, **379 arquivos, 0 diferentes**; `state/` (7) e `registry/` (1) → `Documents\Oracle.copia-20261209-1431`, 0 diferentes. HEAD anotado: `a232c6b533f3be462b266a1e1955ab2a327f4930`. O script saiu 1 **só** pela minha conferência extra clone-vs-árvore-viva (armadilha 12); a conferência que o runbook pede, cópia contra fonte, deu **100% igual**. Backup da casa antes do passo 3: `%LOCALAPPDATA%\omni-backups\casa-antes-passo3-20261209-1433` |
| **0 portão** (rodado depois, para isolar a causa) | ✗ só pelos hashes | `node executor/oraculo-executor.mjs verificar --portao` → `casa ok`, **`casa vazia ok, presentes: []`**, `migrações ok, total 7, atual 0007_resumos_da_ponte`, `credenciais ok:false, faltam: ["tela","visita"]`. Ou seja: a casa está pronta; o que falta são exatamente os tokens que o passo 3-Omni não chegou a gerar |
| **3-Omni** | ✗ **VERMELHO (saída 3)** | abaixo |

```
node runtime/executor.mjs instalar-agente --raiz C:\Users\wp.santos\AppData\Local\omni\agentes\oraculo\a232c6b
{"ok":false,"codigo":"manifesto-invalido","erro":"Manifesto recusado: 2 problema(s).",
 "erros":["interface.rotas[25].escopo: qualquer, tela ou visita",
          "interface.rotas[26].escopo: qualquer, tela ou visita"]}
```

**A causa, lida no código instalado** (`runtime/casa/loja-nucleo.mjs`):

```js
const ESCOPOS = new Set(['qualquer', 'tela', 'visita'])
…
if (!ESCOPOS.has(rota.escopo)) erros.push(`${onde}.escopo: qualquer, tela ou visita`)
```

As rotas 25 e 26 do `agente.json` do Oráculo são as duas com `"escopo": "ponte"` —
`POST ^/v1/actions/resumos$` e `POST ^/v1/actions/resumos/(\d{8}-\d{6}-[0-9a-f]{4})/publicado$`, do
lote 2 (`a232c6b`, migração `0006_escopo_ponte`). **A 0.36.0 instalada não conhece o escopo `ponte`.**
Não é configuração, é código: sem PR não passa.

**É a mesma lacuna em duas metades**, e a segunda é pior para a ordem do Weriton ("token da ponte
gerado e no cofre"):

1. **Não aceita** `ponte` no manifesto — o `ESCOPOS` acima. (E o campo `escopos: ["tela","ponte"]`,
   que o Oráculo usa em outras duas rotas, **não existe** para a 0.36.0: `grep escopos` em
   `loja-nucleo.mjs` não acha nada. Essas duas passam só porque têm `"escopo": "tela"` ao lado.)
2. **Não gera** token de ponte: `runtime/casa/credenciais-agente.mjs` tem
   `export const PAPEIS = Object.freeze(['tela', 'visita'])`, e o `instalarAgente` manda no stdin
   `JSON.stringify({ tela: tokens.tela, visita: tokens.visita })`. Logo os nomes no cofre seriam
   **`api/oraculo/tela`** e **`api/oraculo/visita`**, e **`api/oraculo/ponte` não pode existir** na
   0.36.0. O `oraculo-executor.mjs` aceita `--ponte <sha256>` e trata a ponte como opcional; quem não
   tem o papel é o Omni.

**Nada a desfazer: o passo 3 recusou antes de escrever.** A validação roda antes de qualquer escrita
(`lerManifesto` → `validarManifesto` → requisitos → tokens → `instalar --stdin` → `registrarAgente`), e
a prova foi lida depois:

- a casa **não tem** `oraculo.db` (e o portão confirma: `casa vazia, presentes: []`);
- `cofre.db` e `nucleo.db` são **sha256 idênticos** aos do backup `casa-antes-passo3-20261209-1433`;
- `node runtime/tarefa-agente.mjs listar` → `{"ok":true,"tarefas":[]}`;
- `degradacoes.jsonl` sem nenhuma linha nova (a última é de 11/11);
- o `omni.db` mudou, e isso é o esperado: o hook do runtime grava a sessão carregada a cada turno.

Pela regra ("um vermelho = pare, volte pelo roteiro do passo"), **os passos 4 a 9 não rodaram**. A
volta do passo 3 no runbook é `estacionar --sem-porta`, e ela **não se aplica**: não há banco para
estacionar. A volta do passo 1 foi dada: **a ilha está aberta de novo** (14h39) e a casa subiu com ela.

**Correção de rumo no runbook (só anotada, não editada — o repo do Oráculo é só leitura para o
Omni):** o passo 3 espera "migração `0005`", mas o Oráculo já está em **7 migrações, atual
`0007_resumos_da_ponte`** (medido pelo portão). Vai na pergunta 3.

---

## T7 — Vassoura (regra da casa)

- [x] **Feito em 09/12/2026**, depois de copiar a evidência para
  `%LOCALAPPDATA%\omni-backups\prova-5-contida-20261209`: apagados `p4c`, `prova-6b-20261209-114512`,
  `prova-6b-20261209-114544`, `prova-p5c-20261110-084750`, `prova-p5c-20261110-085005` e
  `prova-p5c-20261110-090737`. O `%LOCALAPPDATA%\omni\rascunho` saiu de **159.868 arquivos / 1.984,32 MB**
  para **26 arquivos / 0,6 MB** (ficaram `falha-54785d6a`, `origem-dbg`, `ci-14.txt`, `p6-instalar.tap` e
  `suite-p5b1.txt`, que são de outras tarefas).
- [x] O `%LOCALAPPDATA%\omni-backups` **fica**: é rede de segurança datada, não fóssil.
- [x] **Segunda passada, depois da instalação (09/12, fim do turno):** o `rascunho` está em **5
  arquivos / 0,58 MB**, só coisa de outras tarefas. Os logs deste turno (`instalar.log`,
  `instalar-2.log`, `atualizar.log`, `versoes.json`, `consulta-cracha.ps1`) ficam no rascunho da
  sessão, fora do repo e fora da casa — somem com a sessão. **Nenhum deles tem segredo**: o
  `consulta-cracha.ps1` põe a senha só no ambiente do filho e a apaga, e o `versoes.json` traz apenas
  metadado de versão de credencial.
- [x] **Terceira passada (turno 4):** o que nasceu neste turno e **fica** — o clone em
  `%LOCALAPPDATA%\omni\agentes\oraculo\a232c6b` (é a raiz instalada do Oráculo, trabalho em pé, não
  fóssil), as duas cópias datadas do passo 2, o backup da casa e as três pastas
  `cracha-antes-disabled-…`. O que é de sessão e some com ela: `oracle-a232c6b.bundle`,
  `passo2-copia-datada.ps1`, `passo2-retrato-*.json`, `cracha-aposentar.ps1`, `cracha-identidade.ps1`,
  `identidade.sql`, `versoes-depois.json`. **Nenhum tem segredo:** todos passam a senha só pelo
  ambiente do processo filho e a removem depois; o `identidade.sql` só lê catálogo e status.

---

## O veredito do trabalho sem commit do checkout principal

Diagnóstico de fundo: o checkout está em `0327c8f` (07/11), **ancestral da main**, 133 commits atrás.
Quase tudo que parece "novo" lá é, na verdade, **o estado antigo** — ou coisa que a main já aposentou de
propósito.

### Vale PR (o núcleo é um só: transcrição local grande)

| Arquivo | Por quê |
|---|---|
| `servicos/whatsapp/omni/avisar.mjs` | lê só os últimos 600 kB por `openSync`/`readSync` em vez de `readFileSync` inteiro: transcrição de sessão longa passa de 512 MB e estoura o limite de string do Node (`ERR_STRING_TOO_LONG`). A main **não tem** isso |
| `servicos/whatsapp/omni/transcrever-local.py` | `cpu_threads` por núcleo físico e `beam_size=1`: medido 136 s contra 339 s em 10,5 min de fala |
| `servicos/whatsapp/omni/config.mjs` — **só a parte do `prazoLocal`** | prazo da transcrição cresce com o áudio (1× duração + 3 min, teto 30 min); o teto fixo de 3 min matava todo áudio acima de ~5 min. Par do item acima |
| `.gitignore` — **com duas correções** | passar a versionar o *código* da bancada e ignorar só a arte faz sentido. Mas a lista local esquece **`.webm`** (3 vídeos entrariam no repo) e remove `/.suite-*.txt`, que ignora saída de suíte pesada. Com `.webm` na lista e `/.suite-*.txt` de volta, vale PR |

### Já está na main (nada a fazer)

`formato.mjs`, `relatorio.mjs`, `vigia-pedidos.mjs`, `baileys-events.ts`, `baileys-media-abort.spec.ts`,
`testes/vigia-pedidos.test.mjs` — idênticos à main, só o fim de linha difere.
`scripts/omni-overcore.mjs`, `scripts/omni-guardar-chave-da-area-de-transferencia.ps1`,
`servicos/whatsapp/omni/{aprovacoes,saude,saude-openai,vigia-sessoes}.mjs|ps1` — idênticos, aparecem
como "não rastreados" só porque o índice do checkout é de 07/11.

### Lixo (não vai para a main)

| O que | Por quê |
|---|---|
| `servicos/whatsapp/omni/terceiros.mjs` | troca os nomes fictícios por **nomes reais de uma pessoa de verdade**. A main pôs o fictício de propósito em `7ff921e` (09/11) porque o repo é público. **Isto não sobe.** |
| `servicos/whatsapp/omni/ponte.mjs` | desfaz o `comandoDaVisita`/`visita.mjs` da main e volta ao script local `scripts/omni-actions-visita.ps1`. É o estado **velho**, e bate de frente com o passo 8 da E3 |
| `config.mjs` — remoção do `OMNI_WHATSAPP_BASE` | a main mantém a variável para prova com serviço falso; tirar é regressão |
| `servicos/whatsapp/PROVENIENCIA.md` | texto **mais curto e antigo** que o da main (que já descreve `--papel pessoal/bot/fechar` e o `pareamento.mjs`) |
| `servicos/whatsapp/omni/mcp.mjs` apagado | a main mantém o arquivo; a remoção local é fóssil |
| `servicos/whatsapp/omni/vigia-sessoes.vbs` | troca o caminho derivado da pasta do script por `C:\Users\wp.santos\Documents\Omni\...` fixo. Exatamente o que a instalação do T2 precisa **deixar de existir** |
| `scripts/omni-actions-visita.{ps1,vbs,md}`, `omni-actions-agendar.ps1`, `omni-actions-despachar.mjs`, `testes/actions-organizador.test.mjs` | pilha velha do Actions: nasceu em `e38e76f` e **a main já apagou** em `049e534`/`18254d0` |
| `scripts/omni-actions.mjs` | byte a byte igual à versão de `e38e76f`; a main evoluiu o arquivo desde então |
| `scripts/omni-credential-write-ops.ps1`, `testes/credential-write-ops.test.ps1` | **aposentados pelo T4** (`59eacaf`) junto com o Crachá |
| `docs/superpowers/specs/2026-11-04-casa-unica-tres-agentes-design.md` | 184 linhas **a menos** que a main: é a versão antiga |
| `docs/superpowers/specs/2026-10-21-actions-organizador-design.md` | troca `%USERPROFILE%` por caminho absoluto desta máquina: regressão |
| `.suite-full.txt` | saída de suíte pesada; a main ignora por `/.suite-*.txt` |
| 484 arquivos em `apps/omni-ilha/bancada/` | aparecem **só** por causa do `.gitignore` local. Seguem o destino da decisão do `.gitignore`: hoje, fora do git (a regra nasceu quando 1,3 GB por cópia encheu o C: em 22/10) |

Tudo isso está preservado em `%LOCALAPPDATA%\omni-backups\checkout-20261209-1136`, com `MANIFESTO.md` e
`SHA256.txt`. **O checkout não foi tocado.**

---

## Decidido pelo Weriton em 09/12/2026, 16h09 ("pode fazer a instalação real agora")

1. **Alvo limpo do §5:** Caminho **C** — aceitar a prova contida, com a fumaça na instalação real. Sem
   Sandbox e sem usuário novo do Windows.
2. **Release:** instalar por **`-Origem`** do clone local; publicar a 0.36.0 depois, em passo próprio.
3. **`cofre.db`:** criar agora, **sem migrar segredo**; os `.dpapi` ficam como estão, migração em plano
   próprio.
4. **Janela da virada E3:** ilha **fechada nos passos 1 a 6, aberta no 7** (é ela que sobe o `servir`).
5. **`oraculo-vigia`:** registrar **desabilitada**.
6. **PR da transcrição local:** depois do 6b.

Regras de execução que ele deu junto: antes de cada passo ⚠/🔒, conferir a volta do anterior e registrar
o estado; **um vermelho = parar**, voltar pelo roteiro do próprio passo e reportar; não improvisar fora do
plano. Fechar a ilha é só o `electron.exe` cuja linha de comando tem `apps\omni-ilha` e os filhos dele por
PID — **nunca `node.exe`/`electron.exe` no atacado**. Se o serviço do WhatsApp não voltar em 2 minutos,
reverter para o antigo e reportar. `verificar` abaixo de 100% = parar. **Passo 10 (a tarefa antiga sair do
Agendador) não é deste turno** — só desabilitada. O 5433 só cai depois de **tudo** verde; qualquer coisa
amarela, o 5433 fica de pé. Token da ponte (escopo `ponte`) pelo executor do Oráculo, guardado no cofre,
nunca em texto. **Não ligar a vigia.**

## Decidido pelo Weriton em 09/12/2026, turno 4 ("parar no vermelho do Crachá foi o certo")

1. **Crachá: SIM**, marcar `postgresql-local-access-broker v1` como `disabled` no PG 5433 — registro
   honesto da aposentadoria da 0.36.0. Antes: cópia datada da linha (ou da tabela) com sha256; depois:
   T3.2 verde lido. **Nada de criar apelido no Gerenciador; o segredo fica onde está.**
2. **Virada E3: não precisa da sessão do Oráculo.** Pelo desenho "instalação por executor", quem
   instala o Oráculo é o executor do Omni; os passos 2, 4, 5 e 6 são comandos do
   `oraculo-executor.mjs` contra a casa e as cópias. Rodar pelo runbook, **de um clone limpo no
   `a232c6b`**, nunca escrevendo dentro de `Documents\Oracle`; a cópia datada do passo 2 vai para pasta
   irmã. Ordem: 1 (congelar; a tarefa antiga só é desabilitada quando a `actions-visita` nova existir)
   → 2 → 3-Omni → 4 → 5 (abaixo de 100% para) → 6 → 7 (abrir a ilha) → 8 → 9. **Passo 10 fica para
   depois da visita das 7h.** Token da ponte gerado e no cofre; **vigia da ponte desligada**.
3. **Depois da virada verde:** T3.2 → T4.1 → T4.2, desligando o 5433 **só com tudo verde**.
4. **Os dois PRs** (os defeitos do instalador e a transcrição local) saem depois do 6b, juntos.

### Estado do Oráculo neste turno (só leitura para o Omni)

`main a232c6b` no remoto **privado** `Weriton-DataOps/Oraculo` — lote 2: migrações 0006 (escopo `ponte`)
e 0007 (resumos), vigia da ponte desenhada e **desligada**. Como o repo é privado, se o instalador fosse
baixar por `codeload`/HTTPS sem token, a origem é o clone local `C:\Users\wp.santos\Documents\Oracle` no
commit `a232c6b`, **por clone limpo via bundle** (como o próprio Oráculo já faz), **nunca a árvore viva**.

---

## O que ficou de pé em 09/12, 17h (fim do turno 3)

| O que | Onde | Estado |
|---|---|---|
| Versão instalada | `%LOCALAPPDATA%\omni\versoes\42dadda8c9676b6d2ede11fbb8ad34f2fad65c0f` | 0.36.0, `atual.json` com `anterior: null`, `instalada_em 2026-12-09T16:48:02Z` |
| Ilha | PID 32456, atalho da versão instalada | no ar |
| Casa (`servir.mjs`) | PID 22012, porta 57565 | no ar, 401 sem token |
| Serviço do WhatsApp / ponte | PID 35136 / 34984, da versão instalada | no ar |
| Bancos | `%LOCALAPPDATA%\omni\casa` | `omni.db` 43.970.560 B (112.531 linhas), `nucleo.db` 49.152 B, `cofre.db` 57.344 B — íntegros |
| **PostgreSQL 5433** | `Documents\Omni\runtime\postgresql-5433` | **DE PÉ, LISTEN pid 13940, intocado** |
| `Omni Runtime.lnk` (Inicializar) | aponta para `Documents\Omni` | **fica**, é quem sobe o PG no logon |
| `Omni - vigia do WhatsApp` | Agendador | repontada para a versão instalada |
| `Omni Actions - visita`, `EquipeDev - diario`, `Perfis - analise`, `Perfis - coletar` | Agendador | ainda em `Documents\Omni`, **de propósito** |
| `Omni - vigia de sessoes` | Agendador | `Disabled`, como já estava |
| Tarefas de agente | — | `0 registrada(s)` — nascem no T6 |

## O que ficou de pé em 09/12, 15h (fim do turno 4)

| O que | Onde | Estado |
|---|---|---|
| Versão instalada | `%LOCALAPPDATA%\omni\versoes\42dadda8c9676b6d2ede11fbb8ad34f2fad65c0f` | 0.36.0, intocada neste turno |
| Ilha | PID **31272** (+ 29012, 32396, 11668) | **reaberta às 14h39** (volta do passo 1) |
| Casa (`servir.mjs`) | PID **26764**, porta **49681**, `agentes: []` | no ar, **401 sem token** |
| Serviço do WhatsApp / ponte | PID 35136 / 34984, da versão instalada | no ar, atravessaram o fecha-e-abre da ilha |
| Bancos da casa | `%LOCALAPPDATA%\omni\casa` | `omni.db` 44.011.520 B, `nucleo.db` 49.152 B, `cofre.db` 57.344 B — **e nenhum `oraculo.db`** |
| `cofre.db` | idem | **0 credenciais vivas**; nenhum `api/oraculo/*` (o passo 3 recusou antes de gerar) |
| Clone do Oráculo | `%LOCALAPPDATA%\omni\agentes\oraculo\a232c6b` | HEAD `a232c6b`, limpo, 178 arquivos, sem `node_modules` (não precisa) |
| Cópias datadas da virada | `Documents\Actions.copia-20261209-1431`, `Documents\Oracle.copia-20261209-1431`, `%LOCALAPPDATA%\omni-backups\casa-antes-passo3-20261209-1433` | rede de segurança, **não se apagam** |
| **Crachá (PG 5433)** | `access.credential_versions` | `postgresql-local-access-broker v1` = **`disabled`**, revisão 3, com evento de auditoria; **T3.2 verde (saída 0)** |
| **PostgreSQL 5433** | `Documents\Omni\runtime\postgresql-5433` | **DE PÉ, LISTEN pid 13940** — a virada está vermelha, então o T4.2 não rodou |
| `Omni Runtime.lnk` (Inicializar) | aponta para `Documents\Omni` | **fica**, é quem sobe o PG no logon |
| Agendador | — | `Omni Actions - visita` **Ready**, próxima 10/12 07:00 (por ordem: só cai quando a nova existir); `vigia do WhatsApp` Ready; `vigia de sessoes` Disabled, como já estava; nada registrado ou removido neste turno |
| Tarefas de agente | `tarefa-agente.mjs listar` | `{"ok":true,"tarefas":[]}` — nascem no passo 8 |

Nenhuma recusa do classificador neste turno. Duas recusas de **sintaxe** do hook, ambas legítimas e
contornadas reescrevendo o comando: comando composto do Bash começando por `cd`, e `$()` dentro de
string com aspas duplas no PowerShell.

## Em aberto (agora)

1. **O escopo `ponte` da 0.36.0 — o que trava a virada.** Precisa de PR no Omni, em duas metades:
   aceitar `ponte` no `ESCOPOS` do `loja-nucleo.mjs` (e tratar o campo `escopos`, hoje ignorado) **e**
   acrescentar `ponte` ao `PAPEIS` do `credenciais-agente.mjs`, repassando-o no `instalar --stdin` do
   `instalarAgente`. Sem a segunda metade, "token da ponte gerado e no cofre" é inalcançável:
   `api/oraculo/ponte` não pode existir.
2. **Onde fica a raiz instalada do Oráculo** — hoje o clone em `%LOCALAPPDATA%\omni\agentes\oraculo\a232c6b`.
   Se um dia apontar para `Documents\Oracle`, o primeiro `servir` normaliza os 3 arquivos de CRLF para LF.
3. **O runbook da virada ainda diz "migração `0005`"** no passo 3; o medido é 7 migrações, atual
   `0007_resumos_da_ponte`. Correção no repo do Oráculo, que é só leitura para o Omni.
4. **`config/.env` do Oráculo é gitignored**, logo não existe no clone. Importa quando a `oraculo-vigia`
   for habilitada; e as 5 versões do Crachá aparecem como `cofre: "fora"` — nenhuma inventariada no
   `cofre.db` antes do 5433 cair.
5. **Dois defeitos reais do instalador** (armadilhas 8 e 9): o `-NaoAbrir` freando a troca do WhatsApp
   e o `Subir-WhatsApp` pendurando no pipe herdado. Valem um PR pequeno, depois do 6b.

---

## Decidido pelo Weriton em 09/12/2026, turno 5 ("SIM ao PR do escopo `ponte`, agora")

| # | Decisão dele | O que muda no plano |
|---|---|---|
| 1 | **PR do escopo `ponte` agora, com push, PR e merge autorizados** neste repo (conta `Weriton-DataOps`, autor e committer dela; `gh pr merge N --merge --match-head-commit <sha>`, nunca squash/rebase; `gh auth switch --user wp-grgroup` no fim) | nasce o **T8** abaixo; o PR leva o ramo `casa-f2-6b` inteiro (plano + correções) e as duas metades do escopo `ponte` |
| 2 | Exigência de prova: **teste vermelho antes, mutantes mortos pela asserção no validador e no repasse, suíte inteira verde lida, typecheck** | T8.2 e T8.3 |
| 3 | **Release 0.37.0** pelo processo de release do repo (bump, fingerprint/integridade, CI) | T8.5 |
| 4 | Depois de mesclado: **instalar a 0.37.0 nesta máquina** (modo atualizar, versão anterior guardada em `versoes\`) **e o plugin do Claude Code na mesma versão**, com o readback `verified` do hook | T8.6 — e só então a virada (T6, passos 1 a 9) |
| 5 | **SIM**: a raiz instalada do Oráculo fica em `%LOCALAPPDATA%\omni\agentes\oraculo\a232c6b` | fecha o item 2 de "Em aberto"; `Documents\Oracle` segue só leitura |
| 6 | **SIM**: anotar aqui a divergência do runbook (migração `0005` → `0007_resumos_da_ponte`) | anotado logo abaixo; a correção do texto é no repo do Oráculo, que é só leitura para o Omni |
| 7 | **SIM**: inventariar as **4 versões vivas do Crachá** no `cofre.db` — **só metadado, o segredo fica no Gerenciador** — em passo próprio, **antes do T4.2** | nasce o **T9**, que vira pré-requisito do T4.2 |

**Ordem fechada por ele:** T8 (PR → CI verde → merge → release 0.37.0 → instalar/plugin) → T6 passos 1 a 9
(com o token da ponte no cofre e **a vigia da ponte desligada**) → T9 (inventário do cofre) → **T4.2
(desligar o 5433) só com tudo verde**. Regra do turno: *"um vermelho = pare, volte pelo roteiro, reporte;
classificador recusou = não contorne, reporte"*. **Passo 10 continua para depois da visita das 7h.**

### A divergência do runbook da virada E3 (decisão 6)

O runbook `C:\Users\wp.santos\Documents\Oracle\docs\runbooks\2026-11-06-virada-e3.md` diz, no passo 3,
que a migração esperada é a **`0005`**. O medido no clone limpo `a232c6b` é **7 migrações**, a última
`0007_resumos_da_ponte` — o lote 2 (escopo `ponte` + resumos) entrou depois de o runbook ser escrito.
Quem rodar o passo 3 deve conferir `0007_resumos_da_ponte`, não `0005`; ver `0005` é sinal de clone
velho. A correção do texto é um commit no repo do Oráculo e **não é do Omni** (só leitura).

---

## T8 — O PR do escopo `ponte` (turno 5)

Sem este PR a virada não anda: o passo 3 recusa a rota de escopo `ponte` do `agente.json` do Oráculo, e
`api/oraculo/ponte` não pode nascer no cofre.

### T8.1 — As duas metades, e a semântica escolhida para `escopos`

- [x] **(a) validador** — `runtime/casa/loja-nucleo.mjs`: `ponte` entra no `ESCOPOS`, e o campo
      `escopos` (hoje ignorado) passa a ser **tratado de verdade**: lista opcional, não vazia, sem
      repetir, com itens dentre `tela|visita|ponte` (**`qualquer` é proibido dentro da lista**) e que
      **precisa conter o `escopo` da própria rota**.
      *Por que a última regra:* uma casa antiga, que só lê `escopo`, nunca pode ficar **mais permissiva**
      que a lista; exigir que a lista contenha o escopo da rota fecha esse degrau.
- [x] **(a') conferência em tempo de chamada** — `runtime/casa/chamar-agente.mjs`: a lista efetiva é
      `escopos ?? [escopo]` (`escoposDaRota`), e `aceitaPapel` passa quando a lista traz o papel ou
      `qualquer`. A recusa diz os papéis aceitos: `rota do escopo tela+ponte, pedida com o papel visita`.
      `runtime/casa/carteiro.mjs` passou a usar `aceitaPapel` para detectar fila (antes comparava o
      `escopo` na mão e perderia uma rota com `escopos: ['tela','visita']`).
- [x] **(b) papel do token** — `runtime/casa/credenciais-agente.mjs`: `PAPEIS` = `tela|visita|ponte`,
      o retorno de `garantirTokensDoAgente` leva o `ponte`, e `runtime/casa/instalar-casa.mjs` **repassa
      o sha256 da ponte no `instalar --stdin`**. É isso que faz `api/oraculo/ponte` nascer no cofre.

### T8.2 — Prova (exigência 2 do Weriton)

- [x] **Vermelho antes**: com o runtime da 0.36.0, a fixture com rota `escopo: 'ponte'` e a lista
      `escopos` recusava (`interface.rotas[3].escopo: qualquer, tela ou visita`), e o stdin do
      `instalar` não tinha a chave `ponte`.
- [x] **Verde depois nos 5 arquivos tocados**: `casa-loja-nucleo`, `casa-chamar-agente`,
      `casa-credenciais-agente`, `casa-carteiro`, `executor-instalar` → **tests 116, pass 116, fail 0**.
- [x] **Mutação: 11 mutantes, 11 mortos pela asserção** (roteiro em `scratchpad/mutantes-ponte.sh`,
      árvore restaurada e conferida por `cmp` no fim):
      M1 `ponte` fora do `ESCOPOS` (67 falhas) · M2 lista repetida aceita · M3 sem exigir o próprio
      escopo (2 falhas) · M4 lista vazia aceita · M5 `qualquer` dentro da lista · M6 não-lista aceita ·
      M7 `chamar` ignora `escopos` · M8 `chamar` aceita qualquer papel (3 falhas) · M9 stdin sem a
      ponte · M10 retorno sem a ponte (3 falhas) · M11 `PAPEIS` sem a ponte.
- [x] **M4 exigiu teste novo.** Ele sobreviveu primeiro porque a tabela `RECUSAS` só confere o
      **prefixo do campo**, e a lista vazia caía no outro ramo com erro do *mesmo* campo. O teste
      `'as duas recusas da lista escopos se distinguem pela mensagem'` passou a exigir a **mensagem
      exata** das duas recusas; reaplicado, o M4 morreu por asserção. *Lição da casa: tabela que casa
      por prefixo não distingue dois erros do mesmo campo.*
- [x] **`npm run check` verde**, com `typecheck` (`tsc -p tsconfig.json`) e
      `verify:generated {"ok":true,"sourceFiles":49,"typescriptFiles":47}`.

### T8.3 — O vermelho da `varredura-diaria`: uma bomba de calendário, resolvida

`testes/varredura-diaria.test.mjs:141` falhava (`AssertionError … actual: 0, expected: 1`) na asserção
`assert.equal(first.scan.changes.shortcuts, 1)` do teste
`'varredura recupera lacunas do Omni, aprende rotina repetida e nao duplica evidencia'`.

**A primeira hipótese estava errada.** Não era diferença de Node (24.17 local contra o 22 da CI) nem
`prepararMemoria`: a **CI do PR #19 reprovou o mesmo teste no Node 22** (`tests 1258, pass 1257, fail 1`,
job 148648090350), com a mesma linha e os mesmos números. O que mudou entre a CI verde do `main`
(run 42908741005, de 10/11) e hoje não foi o código — foi **a data**.

**Causa.** O teste simula o dia **2026-08-26** e injeta `now` naquele dia. O atalho que a varredura
aprende nasce `validated` com `lastSucceededAt` em 2026-08-26, e
`contratos/aprendizado/atalhos.json` traz `validatedInactivityDays: 90`. Mas o placar da varredura
(`contadores`, `runtime/varredura-diaria.mjs`) chamava `lerAtalhos(casa)` **sem relógio**, e
`lerAtalhos` → `prepararAtalhos` → `aplicarDecaimento` mede a inatividade pelo **relógio de parede**.
Logo, a leitura do `after` **arquivava como inativo o atalho que aquela mesma varredura acabara de
aprender**, e `changes.shortcuts` virava 0. O teste passava enquanto 2026-08-26 estivesse a menos de
90 dias de hoje — ele venceu em **24/11/2026**. Em 10/11 faltavam 14 dias; em 09/12 já eram 105.

É **a outra metade de um bug que o próprio código já reconhecia**: o comentário em
`runtime/atalhos.mjs` (acima de `prepararAtalhos(casa, { now: recordedAt })`, dentro de
`registrarObservacaoAtalho`) diz, com estas palavras, que "a varredura retroativa arquivava como
inativo o atalho que ela mesma acabara de criar". Consertaram a escrita e esqueceram a leitura.

**Conserto (commit próprio neste PR, como o Weriton mandou).**

- `runtime/atalhos.mjs`: `lerAtalhos(casa, { now } = {})` repassa o relógio a `prepararAtalhos`.
  Parâmetro opcional — os outros seis chamadores seguem iguais.
- `runtime/varredura-diaria.mjs`: `contadores(casa, now)` lê os atalhos com **o relógio da varredura**,
  nas duas pontas (`before` e `after`).
- `testes/varredura-diaria.test.mjs`: a leitura de prova usa o mesmo relógio
  (`lerAtalhos(home, { now: relogio })`). Sem isso o teste seguiria sendo uma bomba de calendário: ele
  passaria a falhar na asserção seguinte, agora pela leitura dele mesmo.

Em produção nada muda (a varredura do dia roda com o relógio de hoje); quem ganha é a varredura
retroativa (`omni varredura --data <passado>`), que antes aprendia e arquivava no mesmo passo.

**Prova.** Vermelho antes (local e na CI, mesma linha e mesmos números). Verde depois. Dois mutantes,
cada um matando uma metade, **pela asserção** e não pelo setup:

| Mutante | Linha que morre | Mensagem |
| --- | --- | --- |
| `contadores` volta a `lerAtalhos(casa)` | `:145` (`changes.shortcuts`) | `actual: 0, expected: 1` |
| a leitura do teste volta a `lerAtalhos(home)` | `:156` (`shortcuts.shortcuts.length`) | `actual: 0, expected: 1` |

Vizinhos do juiz alterado, porque `lerAtalhos` é usado por mais gente: `varredura-diaria`, `atalhos`,
`observador`, `contexto` → **50/50 verde**; `autoaperfeicoamento`, `cli`, `aprendizado-resultados`,
`sincronizacao-aprendizado-operacional` → **30/30 verde**.

**Efeito na release:** o payload do `releaseFingerprint` inclui `runtime/`, então o mesmo commit
regrava `contratos/atualizacao/integridade.json` —
`680d39c4…` → `c6279bd8dd68839c83ea5bb56d7681cf693dd873b80de49b76073a7eafb626d5`, 225 arquivos,
declarado == calculado, `entrypointCoverage.ok = true`. A versão continua 0.37.0 (o conserto entra na
mesma release, antes do merge).

### T8.4 — Commit, push, PR e merge (autorizados no turno 5)

- [ ] Commit no `casa-f2-6b` com **autor e committer `Weriton-DataOps`** passados no próprio comando
      (`git -c user.name=… -c user.email=… commit`), sem mexer na config global.
- [ ] `gh auth status` → `gh auth switch --user Weriton-DataOps` → `git push -u origin casa-f2-6b`.
      *Armadilha conhecida deste repo:* o helper do `gh` morre no `sh.exe` quando a região do MSYS está
      presa por bash de outra sessão; o desvio provado em 10/11 é o helper sem shell
      (`-c credential.helper=…ghcred.cmd`), e **esperar a região zerar dentro do próprio comando**, nunca matar.
- [ ] PR para o `main` com as duas metades + o plano; **ler a CI inteira verde** antes de qualquer merge.
- [ ] `gh pr merge N --merge --match-head-commit <sha>` — **merge commit, nunca squash/rebase**.

### T8.5 — Release 0.37.0

- [ ] Bump em `package.json`, `package-lock.json` (2 lugares), `.claude-plugin/plugin.json`,
      `executor/agente.json` e `contratos/atualizacao/integridade.json` (`identity.version` +
      `releaseFingerprint`), mais a entrada nova em `contratos/atualizacao/releases.json`.
- [ ] O `releaseFingerprint` é sha256 canônico (CRLF→LF) sobre os payload roots **incluindo `dist`**:
      calcular **depois** de `npm run build:ts`, senão nasce errado.
- [ ] CI verde lida; merge pela mesma regra do T8.4.

### T8.6 — Instalar a 0.37.0 nesta máquina e o plugin na mesma versão

- [ ] `instalar` em **modo atualizar** (a 0.36.0 fica guardada em `%LOCALAPPDATA%\omni\versoes\`).
- [ ] Plugin do Claude Code na **mesma** versão.
- [ ] **Readback do hook `verified`** na 0.37.0 — é o sinal de que a troca pegou de verdade.
- [ ] **Fumaça visual do renderer, com log** (pedido do peer `omni-80`, medido por ele e conferido por
      mim em 09/12): a única ilha no ar é a **instalada** (PID 31272 + filhos, da `42dadda`) — não existe
      ilha do checkout principal rodando, logo os cards vazios que o Weriton vê são da 0.36.0 instalada,
      e a causa é **renderer/IPC**, não empacotamento (248 arquivos da ilha no repo = 248 instalados;
      `diff -rq --strip-trailing-cr` vazio). Como o PID 31272 não subiu com `--enable-logging`, não há
      log de renderer dele; a captura exige reabrir a ilha — e a reabertura já acontece aqui. Então:
      abrir a ilha da 0.37.0 com log do renderer em arquivo, **ler o erro** e anexar a fumaça (cards
      preenchidos, ou o erro exato) **antes** da virada. O conserto do renderer vai em **PR próprio**:
      o PR do turno 5 é por escopo (`ponte`), e misturar renderer embaralha o bisect e a 0.37.0, que é
      a versão com que a virada vai rodar.

> **Como ler a fumaça do renderer (critério fechado com o `omni-80`):** se o log apontar o caminho
> `agente:api`/preload, isso é um **vermelho e para antes do passo 1 da virada** — virar com o IPC
> quebrado é trocar o motor com o painel apagado, e o erro exato vai ao Weriton e ao `omni-80` antes de
> qualquer passo. Se o erro for alheio à virada (CSS, asset, card de agente não instalado), a virada
> segue e o PR do renderer vem logo depois.

- [ ] Só com os três ✓ acima a virada (T6, passos 1 a 9) começa.

---

## O reinício de 09/12 às 17:19 e o autostart que a ilha não tem

O PC reiniciou às **17:19:44** de 09/12 (boot medido) e matou o turno no meio do `git push`. O que o
Windows devolveu sozinho, medido depois e sem supor:

| O que | Voltou? | Prova |
| --- | --- | --- |
| PostgreSQL 5433 | **sim** | PID 29348 às 17:28:36, `-D …/runtime/postgresql-5433/data -p 5433 -h 127.0.0.1`, lançado pelo `cmd.exe` 29268, log em `%APPDATA%\omni\logs\postgresql-5433.log` |
| Serviço do WhatsApp | **sim** | node 28268, `ipv4-primeiro.cjs` + `servicos/whatsapp/dist/main.js` da versão 42dadda |
| Ponte do WhatsApp | **sim** | node 10296, `omni/ponte.mjs` |
| Ilha (`apps\omni-ilha`) | **não** | zero `electron.exe` no ar |
| Casa servindo | **não** | nenhuma porta da casa escutando; só a 5433 |

Tarefas do Agendador logo depois do boot: `Omni - vigia de sessoes` **Disabled**; `Omni - vigia do
WhatsApp` Ready (última às 17:33:37, resultado 0); `Omni Actions - visita` resultado **1073807364**;
`Omni EquipeDev - diario`, `Omni Perfis - analise` e `Omni Perfis - coletar` com resultado 0.

### O achado: ninguém criou o autostart da ilha quando ela virou a interface única

O Startup do usuário tem **dois** atalhos, e nenhum é da ilha:

- `Omni Runtime.lnk` → `wscript` em `Documents\Omni\scripts\start-user-omni-runtime-hidden.vbs`, que
  roda o `start-user-omni-runtime.ps1` escondido. **É ele que sobe o PG 5433.**
- `Omni WhatsApp.lnk` → `conhost` no `iniciar.ps1` da versão 42dadda. Sobe serviço e ponte.

`Omni Desktop.lnk` e `Omni.lnk` estão em `%APPDATA%\omnitalhos-desativados`, com um `LEIA.txt` de
21/10 dizendo que "a interface única agora é a ilha (`apps\omni-ilha`)". Quando as duas interfaces
antigas foram aposentadas, os atalhos delas foram guardados e **o substituto nunca foi criado**: por
isso a ilha não volta sozinha depois de um reinício. Não é pane nem efeito do 6b — é lacuna de
instalação, e **a ilha é a única das quatro peças que depende de alguém abrir à mão**.

Não vou criar o atalho neste turno (o 6b não tem essa ordem, e o autostart da ilha interage com a
virada E3 que ainda vai acontecer). Fica como pergunta numerada ao Weriton: criar
`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Omni Ilha.lnk` apontando para o mesmo
executável que o T8.6 usa para reabrir a ilha, depois da virada verde.

### Às 17:53 alguém abriu a ilha à mão — e ela subiu a casa

Medido às 18h: `electron.exe` **5928** nascido em 17:53:38 sobre
`%LOCALAPPDATA%\omniersoes"dadda…pps\omni-ilha` (a 0.36.0 instalada), e debaixo dele o
node **17348** com `runtime/servir.mjs --porta 0`, escutando em **127.0.0.1:50774**
(`casa\servir.json` = `{"pid":17348,"porta":50774,"agentes":[]}`). Confirma o parágrafo de cima pelo
avesso: a ilha só voltou porque **uma pessoa clicou**. `agentes: []` — nenhum agente registrado, então
a campainha está no ar sem nada para entregar. O T8.6 fecha esse `electron.exe` por PID e árvore
(nunca `node.exe`/`electron.exe` no atacado) e reabre na 0.37.0.

### Os backups de antes do reinício, conferidos contra o estado de agora

| Banco | Backup `casa-antes-passo3-20261209-1433` | Agora | Decisão |
| --- | --- | --- | --- |
| `cofre.db` | `0b91aaadaf45c63d…` | igual | **vale** |
| `nucleo.db` | `8aa0d2642818c83f…` | igual | **vale** |
| `omni.db` | `7a1c0fed7077918f…` | `17e32dcffa6e5fce…` | **refeito** |

O `omni.db` é alvo móvel (o hook da sessão grava a cada chamada: cresceu de 43,98 MB para 44,21 MB
e mudou de hash *entre* duas medições do mesmo minuto). Ponto novo em
`omni-backups\casa-pos-reinicio-20261209-1805`, com o `omni.db` copiado por **`VACUUM INTO`** — e não
por cópia de bytes, que de um banco em uso sai inconsistente: `PRAGMA integrity_check` = `ok`,
17 tabelas, 42,39 MB, `SHA256.txt` ao lado. O `cofre.db` e o `nucleo.db` foram junto, idênticos.

## T9 — Inventário das 4 versões vivas do Crachá no `cofre.db` (decisão 7)

**Pré-requisito do T4.2.** Hoje as versões do Crachá aparecem como `cofre: "fora"`: nada do
`postgresql-local-access-broker` está inventariado no `cofre.db`, e o 5433 cai levando o único registro
de que elas existiram.

- [x] Listar as **4 versões vivas** (a v1 ficou `disabled` no T3.2) de `access.credential_versions` do
      PG 5433: nome, revisão, estado, datas e onde o segredo mora.
- [x] Cadastrar cada uma no `cofre.db` **como metadado puro** — nome, serviço, notas com a origem e a
      revisão. **O segredo não se move: ele fica no Gerenciador de Credenciais do Windows**, e o
      inventário só aponta para lá (ordem do Weriton no turno 4: "nada de criar apelido no Gerenciador;
      o segredo fica onde está").
- [x] Conferir por leitura: as 4 linhas no `cofre.db`, **nenhum valor de segredo** em nenhuma delas.
- **Feito em 09/12/2026 (segundo turno), pelo código da release instalada:**
  `{"inventariadas":4,"ausentes":0,"ignoradas":0}`. Readback só de colunas sem valor: 4 ×
  `guarda='gerenciador-windows'` com **blob NULL** e `alvo_windows` apontando para
  `Omni/UserCredential/…`, mais as 3 `dpapi` da API do agente. Cópia do cofre antes em
  `omni-backups\cofre-antes-t9-20261209-2040`.

### Medido antes de executar (turno 5, continuação)

A API é `registrarInventarioWindows(db, entradas, { maquina, agora })` de
`runtime/casa/loja-cofre.mjs:251`: grava `guarda: 'gerenciador-windows'`, `blob: null` e
`alvo_windows = <alvo>` — **metadado puro, nenhum segredo é lido, aberto ou movido**. Ela só aceita
alvo que comece com `Omni/` (`ehDoOmni`) e que case `^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$`; o que não
passa volta como `ignoradas`, nunca apagado.

Os `secret_ref` do Crachá (`credential-ref:windows-<id>`) omitem o prefixo real do Gerenciador. Os
**4 alvos vivos**, conferidos um a um no `cmdkey /list`, são:

| credencial (Crachá) | versão | estado | alvo no Gerenciador |
| --- | --- | --- | --- |
| `google-cloud-concise-wharf-278720-ga4-omni` | v1 | `unverified` | `Omni/UserCredential/google-cloud-concise-wharf-278720-ga4-omni-4eea46d1…a594f` |
| `portal-wp-santos` | v1 | `unverified` | `Omni/UserCredential/portal-wp-santos-3d175ab2…da06` |
| `verecel-pessoal` | v1 | `unverified` | `Omni/UserCredential/verecel-pessoal-bdd4c6c1…70a2` |
| `verecel-pessoal` | v2 | `active` (expira 2026-12-17) | `Omni/UserCredential/verecel-pessoal-989afba4…8416` |

A v1 do `postgresql-local-access-broker` (alvo `credential-ref:windows-omni-postgresql-local-access-broker-v1`)
está `disabled` desde o T3.2 e **fica fora**, como o Weriton pediu.

`cofre.db` em `%LOCALAPPDATA%\omni\casa\cofre.db` tem **0 credenciais vivas hoje** (medido por
leitura `readOnly`), então as 4 entram como as primeiras linhas e o resultado esperado é
`inventariadas: 4, ausentes: 0, ignoradas: 0`.

> **Ponto para o Weriton:** o `cmdkey /list` ainda mostra `Omni/PostgreSQL/dedicated-5433/admin/v1` e
> `Omni/PostgreSQL/dedicated-5433/access-broker/v1`. Elas não são versões do Crachá (são as senhas do
> próprio PG que vai ser desligado), então não entram nas 4. Sugestão: inventariar as duas também, no
> mesmo passo, para o 5433 cair sem levar o registro de que existiram — é metadado, reversível e some
> da lista se ele não quiser.

> **O T4.2 (desligar o 5433) só roda depois do T9 verde e da virada verde.** Sem o inventário, desligar
> o PG apaga a memória do Crachá; é a diferença entre aposentar e perder.

## A virada E3 de 09/12 (turno 5): passos 1–8 verdes, passo 9 vermelho

Runbook: `C:\Users\wp.santos\Documents\Oracle\docs\runbooks\2026-11-06-virada-e3.md`. Rodada a partir
de clone limpo em `%LOCALAPPDATA%\omni\agentes\oraculo\e36811d`, HEAD
`e36811db4c7d220d80e27d0483327fdc206e7319`, **sem escrever um único arquivo dentro de
`Documents\Oracle`**. Backup e retratos em `%LOCALAPPDATA%\omni-backups\virada-e3-20261209-1904`.

| Passo | Resultado | Evidência |
|---|---|---|
| **1 congelar** | ✓ | Ilha fechada **só** pelo `electron.exe` com `apps\omni-ilha` na linha de comando (raiz 5452) e a árvore dele. WhatsApp (7736) e ponte (34088) sobreviveram; nenhuma visita viva; `Omni Actions - visita` preservada em `Ready` |
| **1b ensaio do dia** | ✓ | `scripts/virada/ensaio-e3.mjs` sobre o dado real: `{"ok":true,…,"passos":[…11 ok…],"pastaRemovida":true}` — `copia-datada` 379/8 e 0 diferentes, `verificar` 100% (329 itens), `exportar` 16 tabelas/2180 linhas, `servir` 401/200, `escrita-pela-api` 200/200 |
| **2 cópia datada** | ✓ | `Documents\Actions.copia-20261209-1904` (379/379) e `Documents\Oracle.copia-20261209-1904` (8/8), retrato sha256 idêntico; HEAD `e36811d` anotado |
| **3 instalar-agente** | ✓ | Três tokens novos `api/oraculo/{tela,visita,ponte}` no cofre (`guarda: dpapi`, `agentes: ["omni"]`, valor **nunca** exibido); `_credenciais_api` no `oraculo.db` só com `escopo,sha256,definido_em`; migrações **7**, atual `0007_resumos_da_ponte`; instalação `grgynest03/oraculo` no `nucleo.db`; repetição idempotente |
| **4 importar** | ✓ | Contagens iguais às do ensaio; disco intocado |
| **5 verificar** | ✓ | **100%**, 329 itens — o `percentual: 100` que o runbook exige |
| **6 exportar** | ✓ | Pacote de 16 tabelas / 2180 linhas, conferido |
| **7 servir** | ✓ | Casa na **51472**, Oráculo na **51473** (`%LOCALAPPDATA%\omni\casa\servir.json`); `verificar --porta` ok; **401 sem token**; 0 projetados, provado pelo disco |
| **8 ilha** | ✓ | `card-oracle` e `card-actions` fora de `ausente`, `ainda ausentes: []`; painel abrindo por `window.ilha.abrirOraculo()` (o clique programático não serve); `window.oraculo.resumo()` → `ok:true` com 5 projetos; **0 exceções no caminho `agente:api`/preload**; tarefas `Omni - oraculo - actions-visita` (07:00) e `Omni - oraculo - oraculo-vigia` (PT15M) registradas, `verificar` sem divergência |
| **9 escrita pela tela** | ✗ **VERMELHO** | abaixo |
| **10** | — | fica para depois da visita das 7h, por ordem do Weriton |

### O passo 9: a escrita funcionou, o `verificar` caiu a 99,09%

A escrita de verdade pela tela foi ponta a ponta:
`window.actions.executar({slug:"", projeto:"Omni", instrucao:"Prova do passo 9…"})` →
`{"ok":true,"dados":"20261209-192423-31e2"}`, **exatamente 1 arquivo novo no disco**
(`Documents\Actions\execucoes\20261209-192423-31e2.json`), e o despacho chegou à sessão `omni-55`,
que assumiu e concluiu (`na fila` → `enviada` "assumida por omni-55" → `enviada` "entregue a omni-55"
→ `concluida`). O ciclo campainha → sessão → estado → disco está provado.

O vermelho veio do `verificar --actions --oracle`, **código 1**, mensagem exata:

```json
{"ok":false,"modo":"verificar","percentual":99.09,"verificacoes":[…,{"nome":"fonte","ok":false,"itens":330,"iguais":327,"divergentes":3,"diferentes":[{"id":"state/_live_context.md","motivo":"conteúdo diferente"},{"id":"state/barretos-country.md","motivo":"conteúdo diferente"},{"id":"registry/projects.yaml","motivo":"conteúdo diferente"}],"ilegiveis":[]}]}
```

### A causa: o `servir` reconciliou com a raiz do clone, não com a pasta viva

O primeiro diagnóstico (fim de linha) era o **sintoma**. A causa, medida, é a raiz padrão do `--oracle`:

- `executor/oraculo-executor.mjs:102` → `oracle: v.oracle ?? REPO`, e `src/executor/modos.mjs:28` →
  `export const REPO = fileURLToPath(new URL('../../', import.meta.url))`. Sem `--oracle`, a fonte dos
  documentos passa a ser **a raiz do próprio executor**. Na mesma linha, o Actions usa
  `actionsPadrao() = OMNI_ACTIONS || <home>\Documents\Actions` — pasta viva, certa. Por isso os **189
  arquivos CRLF do Actions não divergiram** e só os do Oracle divergiram.
- `runtime/casa/supervisor.mjs:67` (Omni 0.37.0) sobe o agente com
  `[...comando.argumentos, 'servir', '--porta', '0']` e `cwd: v.raiz`, **sem passar `--actions` nem
  `--oracle`** — então quem decide é o padrão acima.
- Prova por conteúdo: no banco, os 3 documentos têm sha256 **idêntico ao arquivo do clone**:
  `_live_context.md` banco/clone `c3eaf63ca49f3813` (3806 B, 0 CR) × vivo `1654b376fd63e1a6` (3848 B,
  42 CR); `barretos-country.md` banco/clone `e15c2c0c8221e825` (149 B) × vivo `1490298d7259388c`
  (158 B); `projects.yaml` banco/clone `968c69e436b34b46` (1883 B) × vivo `2d8d765b5c5fde6f` (1890 B).
  O `mtime_ms` gravado é `1796853500135` — o do arquivo **no clone**, de hoje, não o de julho do vivo.
- Os 3 foram regravados às `2026-12-09T22:12:25.5Z` (`versao: 2`), o instante em que o `servir` subiu;
  antes disso o `verificar` dava 100%. O `importar` e o `verificar` acertaram porque eu **passei**
  `--actions` e `--oracle` explícitos; só o `servir`, subido pelo supervisor, caiu no padrão.
- Disco intacto, provado por três lados: mtime de julho/2026 nos três, **0 diferenças** contra
  `Documents\Oracle.copia-20261209-1904` (8/8 documentos), `git status` limpo no clone.

> **Armadilha 13 (nova, e a 12 era o aviso que eu li como "só aparência"):** a armadilha 12 anotou que
> clone e árvore viva diferem nesses **mesmos 3 arquivos** só no fim de linha. Era verdade e era
> inofensivo *enquanto o executor rodava de dentro de `Documents\Oracle`* — ali `REPO` **era** a fonte
> viva e o padrão acertava por acidente. A virada E3 passou a rodar de clone limpo, exatamente como o
> runbook manda, e o padrão virou veneno. Pior que o EOL: como o `mtime_ms` do clone é sempre o de
> hoje, **o clone sempre vence a reconciliação** — uma edição na pasta viva feita depois do commit
> seria sobrescrita no banco pela versão congelada do repo.

**Conserto proposto (não executado: o Weriton mandou parar no vermelho e reportar).** No Oráculo,
trocar `?? REPO` por `OMNI_ORACLE || <home>\Documents\Oracle`, simétrico ao `actionsPadrao()`, ou
exigir `--oracle` no `servir`; teste que suba o `servir` de uma raiz diferente da fonte e cobre que o
banco seguiu a fonte. No Omni, o `supervisor.mjs` passar as fontes explicitamente em vez de confiar no
padrão do agente — **mudança de contrato** (o de 05/11 não previa), então vai como pergunta, não como
commit. Avisado ao peer `oracle-df`, com as linhas e os hashes.

### A volta pelo roteiro (volta normal), feita

Como o critério é "`verificar` abaixo de 100% = PARE", desliguei a virada sem restaurar nada:

- ilha fechada **por PID** (`electron.exe` da `omni-ilha`, raiz 17920 + árvore) → o supervisor fechou o
  stdin e o `servir` da casa e do Oráculo saíram;
- `Omni - oraculo - actions-visita` e `Omni - oraculo - oraculo-vigia` → **`Disabled`**;
  `Omni Actions - visita` segue **`Ready`** (uma visita às 7h, não duas);
- **não** estaquei o banco e **não** restaurei a cópia datada, por desenho da volta normal;
- estado final medido: `oraculo.db` no lugar, `integrity_check: ok`, 7 migrações, `documentos 71`,
  `pontos 18`, `execucoes 2`, `_credenciais_api 3` (só sha256); Actions com 380 arquivos (379 + a
  execução do passo 9) e **0 conteúdos diferentes** contra a cópia; WhatsApp 7736/34088 e PG 5433
  (29348) intactos; vigia da ponte **DESLIGADA**.
- Detalhe honesto: `oraculo.db-wal` e `-shm` ficaram no disco, porque o `servir` saiu pelo fim do
  stdin e não por `estacionar`, que é quem faz checkpoint. Integridade `ok` e tudo legível (o WAL é
  recuperado na abertura); some no próximo `estacionar`.

---

## A virada E3 fechada (09/12/2026, segundo turno do 6b)

O turno anterior parou no passo 9 vermelho, com a raiz medida no padrão do `--oracle`. O Oráculo
consertou (`fix 4836f53`, merge **`3e483fa`**: `oraclePadrao() = OMNI_ORACLE || <home>\Documents\Oracle`,
simétrico ao `actionsPadrao()`), e este turno retomou pelo roteiro, do começo.

### O segundo defeito, que o primeiro escondia: o banco reescreve a fonte viva

O conserto do padrão impede o banco de **ler** a fonte errada, mas não desfaz o que já estava gravado —
e, pior, o dano era **persistente e ativo**:

- `src/banco/projecao.mjs:31-37` decide o estado por `_projecoes`, **não** por mtime: se o sha256 do
  arquivo no disco já está registrado como projetado, o documento vira `defasada`;
- `src/banco/reconciliar.mjs:48-51`, em `defasada`, faz `escreverAtomico(caminho, doc.conteudo)` — o
  banco **sobrescreve o arquivo vivo** com o conteúdo congelado do clone;
- a idempotência de `_importacoes` (`actions.mjs:217`, `state.mjs:39`, `registry.mjs:45`) devolve
  `{jaImportado:true}`, então um `importar` novo **não cura** — e não existe `--refazer`/`--reparar`.

Ou seja: o banco herdado do turno anterior tinha 3 documentos do Oracle com o sha do clone e ficaria,
a cada subida do `servir`, pronto para regravar a pasta viva. Com autorização do `omni-55` (e sob os
três trincos dele), o banco foi **refeito** em vez de remendado.

**Armadilha 14 (nova):** reconciliação que decide por `_projecoes` e escreve de volta transforma uma
importação errada em **dano recorrente**. Não basta consertar a leitura: tem de existir um caminho de
cura (`--refazer`/`--reparar`), e ele foi pedido ao `oracle-df` neste turno.

### O que foi feito, em ordem, com a prova de cada passo

| # | Passo | Prova |
|---|---|---|
| 1 | Ponto datado do `oraculo.db` e medição do estado | `omni-backups\virada-e3-p2-20261209-2004` |
| 2 | Clone atualizado para `3e483fa` **pelo caminho oficial** (`instalar-agente --raiz`) | `nucleo.db.instalacoes` → `…\agentes\oraculo\3e483fa`, `versao 2`, readback do sha |
| 3 | Banco refeito: `estacionar --sem-porta` + `importar --da-maquina --actions --oracle` | banco antigo intacto em `casa\estacionado-20261209T231833Z-5ea6` (com `estamento.json`: bytes+sha256); `verificar` **100% (331/331)** antes de subir |
| 4 | Passo 7 (`servir` pela ilha, pelo supervisor) | `verificar` **100%** *depois* do servir; `Documents\Oracle\state` e `registry` com **0 bytes mudados** |
| 5 | Passo 8 (cards e painel) | CDP: `ausente:false` nos dois cards, `ainda ausentes: []`; painel em `agentes/oraculo/3e483fa/interface/index.html`, `oraculo.resumo()` → `{"ok":true,"vigiando":false,"total":5}`, **zero exceção** no preload |
| 6 | Passo 9 (escrita de verdade pela tela) | `window.actions.executar({projeto:"Omni",…})` → `{"ok":true,"dados":"20261209-203019-57a4"}`; **1 único arquivo novo** no Actions; despacho assumido por `omni-55` (eventos "assumida por omni-55" → "entregue a omni-55" 23:30:59 → "prova do passo 9 recebida" 23:31:05) |
| 7 | **O reinício do `servir` não regrava nada** (era aí que o defeito nascia) | matando **só** o PID do `servir` (32868 → supervisor subiu 17840; `servir.json` porta 62337 → 61078): `verificar` **100%**, retrato com **0 bytes mudados** em state/registry e, no Actions, só o JSON da própria execução |
| 8 | Visita das 7h passa a ser a do agente | `Omni - oraculo - actions-visita` **Ready**, próxima 10/12 07:00; `Omni Actions - visita` **Disabled** (não apagada), XMLs das três tarefas em `omni-backups\tarefas-20261209-2036` |
| 9 | Autostart da ilha (a dívida do turno anterior) | `Startup\Omni Ilha.lnk` no molde do instalador (`conhost --headless powershell … -File iniciar.ps1`), com readback e prova pela trava de instância única (`main.js:77`): **0 pids novos** |
| 10 | **T9** — Crachá inventariado no cofre | `registrarInventarioWindows` pelo código da release instalada: `{inventariadas:4, ausentes:0, ignoradas:0}`; readback só de colunas sem valor: 4 × `guarda='gerenciador-windows'` com **blob NULL** + 3 × `dpapi`; cofre copiado antes em `omni-backups\cofre-antes-t9-20261209-2040` |
| 11 | Varredura de fósseis | clones mortos `agentes\oraculo\{a232c6b,e36811d}` (git limpo, HEAD = sha do nome, nada não-versionado) movidos para `omni-backups\clones-oraculo-antigos-20261209`; pasta de agentes só com `3e483fa`; `verificar` **100%** e **0 bytes mudados** depois da varredura |

Os quatro retratos sha256 pedidos pelo `omni-55` estão em `scratchpad\retratos\`
(`antes-de-refazer`, `antes-do-passo-7`, `depois-do-servir`, `depois-da-escrita`, `depois-do-reinicio`,
`depois-da-varredura`): em `state` e `registry`, **nenhum byte mudou em nenhum ponto**; no `Actions`, o
único arquivo novo em todo o turno é a execução `20261209-203019-57a4`.

### O que ficou vermelho: T4.2 (desligar o 5433)

Medido: porta 5433 aberta, `postgres.exe -D "C:/Users/wp.santos/Documents/Omni/runtime/postgresql-5433/data" -p 5433`
(pid 29348), serviço `postgresql-x64-18` Running, `pg_ctl` em `C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe`.
O roteiro oficial rodado **a seco** (sem `-Executar`) saiu com **código 3** e esta mensagem:

```json
{"ok":false,"erro":"o omni.db não tem o recibo da importação do 5433; rode o omni-importar-5433.mjs antes"}
```

Confirmado pelo caminho oficial de leitura: `node scripts/omni-importar-5433.mjs --recibo` →
`{"recibo":false}`, exit 3. **Nada foi alterado no 5433.** O T4.2 depende do T4.1 (exportar as missões e
o livro de aprendizado por `omni-exportar-5433.ps1` e importar com `omni-importar-5433.mjs`), que
**escreve no `omni.db` recém-refeito** — justamente o banco que acabou de ser provado 100% neste turno.
Pela ordem do dono ("se o T4.2 tiver qualquer dúvida, deixe para depois; ele não segura nada"), fica
para um turno próprio, com ponto datado do `omni.db` antes da importação.

### Decisões que ficaram com o dono

- **`Omni - oraculo - oraculo-vigia` deixada `Disabled` de propósito.** Ela é
  `python observability/collectors/host_health.py` a cada 15 min e faz **SSH** para `192.168.100.7` e
  `192.168.110.28`, gravando em `<clone>\observability\history\host_health.jsonl`. SSH automático não
  entra sem a palavra dele.
- **Dívida do instalador:** `omni-instalar.ps1::Criar-Atalho` cria e `Verificar-Atalhos` afere o
  `Omni Ilha.lnk` só no **Desktop** e no **Menu Iniciar**; o do **Startup** criado aqui não será
  atualizado por ele e ficará preso ao sha `3aa7c64…` na próxima release. Conserto vai no PR seguinte.
- **PR de depois da virada** (autorizado como "PR próprio, depois"): `supervisor.mjs` passar `--actions`
  e `--oracle` explícitos, a armadilha 10 + `tar` com caminho absoluto, e o atalho do Startup na
  varredura do instalador.
- A **vigia da ponte segue DESLIGADA**, esperando o lote 4 do Oracle.

## O lote 0.38.0 — a chave da vigia da ponte, as armadilhas e os cards (09/12/2026, terceiro turno do 6b)

Ordem do dono, pelo `omni-55`: **um PR**, release 0.38.0, com cinco itens, e **parar com a chave da vigia
desligada**. O que cada item virou.

### 1. A chave da casa que leva a vigia ao `servir` do `oraculo`

O buraco: o Oracle liga a vigia com `PONTE_VIGIA=ligar` + `ORACULO_TOKEN` (escopo ponte) no ambiente do
`servir` (desenho `docs/desenho/2026-12-09-vigia-da-ponte.md`, no repo dele), e o `subir()` do supervisor
só passava `OMNI_API` e `OMNI_API_TOKEN`: o token `api/oraculo/ponte`, que está no cofre desde a 0.37.0,
não chegava ao filho. O token **não** foi para variável do Windows nem para arquivo.

- **`runtime/casa/loja-chaves.mjs` (novo)** — catálogo congelado (`CHAVES`), hoje com uma chave:
  `ponte-vigia`, padrão **desligada**. Tabela `chaves` no `nucleo.db` (migração `versao: 2`), id
  `maquina || '/' || chave`, linha ausente = desligada, e cada mudança cai no `_diario` por gatilho.
  `lerChave` **não grava** (leitura é leitura) e `definirChave` devolve `mudou: false` quando nada muda.
- **`runtime/nucleo.mjs`** — `nucleo chaves` lista o catálogo com o estado de cada chave;
  `nucleo chave --nome <x>` lê; `--ligar` / `--desligar` mudam. Os dois juntos é erro de uso (2) e chave
  fora do catálogo é recusa (3), sem eco do argumento.
- **`runtime/casa/ambiente-agente.mjs` (novo)** — o ambiente extra de **um** agente e de mais nenhum:
  fora do `oraculo` devolve `{}`; chave desligada devolve `{}` **sem abrir o cofre**; token fora do
  formato conta como ausente. Qualquer falha vira degradação `servir.ponte-vigia` e `{}` — a falta da
  ponte não derruba o `servir`. O valor **nunca** vai ao log: só o `code`/`message`, cortados em 120.
- **`runtime/casa/supervisor.mjs`** — opção `ambiente`, pedida **a cada subida**, dentro de try/catch (o
  segredo de ontem pode não valer hoje), e espalhada **antes** de `OMNI_API`/`OMNI_API_TOKEN`: nada troca
  a API do Omni nem o token dele por este caminho.
- **`runtime/servir.mjs`** — liga as três pontas: `chaveLigada` lê o `nucleo.db`, `token` pede ao cofre
  com motivo próprio (`vigia da ponte no servir` — uma linha em `usos` por subida, separada do cache do
  `chamar`), `degradar` grava em `degradacoes.jsonl`.

### 2. As fontes explícitas: fora, com razão

O contrato do executor só tem `executor.comando` e `executor.modos` (o `VARIAVEL` do validador é de
`tarefa.variaveis`, do agendador, não do `servir`). Um campo de fontes exigiria mudar o
`executor/agente.json` **do repo do Oracle**, que não posso tocar, e o validador de todos os agentes.
Além disso a única fonte que existe hoje, `PONTE_REPO`, já tem por padrão `Weriton-DataOps/Actions` — o
repo certo — e, se mudar, atravessa por herança do env de quem sobe o `servir`, sem código novo; e
`ORACULO_API` é proibido vir de fora, porque a vigia o sobrescreve com a porta real. Ficou fora, como o
dono autorizou ("se não couber simples, deixe fora e diga").

### 3. As três armadilhas

- **Armadilha 10 (a Listagem-Tem e o ❯):** o passo do plugin lia o **desenho** da lista do
  `claude plugin list`, e o marcador muda com o shell (`>` no PowerShell, `❯` no Git Bash). No Git Bash o
  instalador concluía que nada estava instalado e tentava instalar em cima. Agora as duas listagens vão
  com `--json` e a escolha é por campo — mercado por `name`, plugin por `id` —, e JSON que não parseia é
  **falha do passo**, nunca "não instalado".
- **Armadilha 7 (tar):** o `iniciar.ps1` da ilha chama o `tar.exe` pelo **caminho absoluto** do System32.
  Em sessão de agente o PATH traz `C:\Program Files\Git\usr\bin` na frente e o tar do MSYS não abre zip:
  era "falha ao extrair" com o zip inteiro, baixado e conferido, parado no cache.
- **O atalho do Startup:** a `Verificar-Atalhos` passou a conferir o `Omni Ilha.lnk` da inicialização, não
  só o do Desktop e o do menu — era a dívida anotada neste documento (o único atalho que envelhecia calado).

### 4. Os cards da ilha e o nome Oracle

- `ce687f6` do ramo local `fix/ilha-cards` veio por `cherry-pick -x`: o card do agente ausente esmaece só
  o ícone e o olho, e não o card inteiro. Confirmado contra o `index.html` de agora — os seletores da
  regra nova (`.lugar-icone`, `.or-palco`, `#actions-rotulo`, `#oracle-rotulo`, `#oracle-estado`,
  `.card-oracle`) existem nos cards vivos, e o `.int-vazio` é o nó que o `renderer.js` cria.
- Nos textos visíveis, o nome é **Oracle**. O rótulo do painel passou a sair do catálogo da ilha e não do
  `painel` do `agente.json` — o manifesto é arquivo do repo do Oracle, segue com a grafia antiga, e era
  ele que nomeava a janela do painel instalado. Os nomes técnicos ficam todos: id do agente, pasta, rota,
  banco e token continuam `oraculo`.

### 5. As provas

| prova | resultado |
| --- | --- |
| teste vermelho primeiro | lido em cada item: `--json` (`actual: ['plugin marketplace add …','plugin install …']`), tar (`/usr/bin/tar: Cannot connect to D: resolve failed`), atalho (`actual: '2 na versão atual'`), nome (`actual: ['agentes.js','main.js','preload.js','renderer.js']`) |
| mutantes por asserção | **17/17 mortos**, cada um pela asserção certa: M1 agente, M2 chave desligada, M3 formato do token, M4 token no log, M5 ordem no env, M6 cache do extra, M7 `mudou`, M8 leitura que grava, M9 `--desligar` como leitura, M10 `ambiente` sem chegar ao supervisor, M11 token pelo cache do `chamar`, M12 grafia antiga no catálogo, M13 rótulo saindo do manifesto, M14 catálogo rotulando desconhecido, M15 card apagado inteiro (o defeito de 09/12), M16 "NÃO INSTALADO" cobrindo o INSTALAR, M17 nada marcando o ausente |
| integridade do release | `testes/integridade-release.test.mjs` 6/6 verde, com o `releaseFingerprint` regravado depois do `build:ts` |

### O estado em que este lote para

A **chave `ponte-vigia` nasce e fica DESLIGADA**: nenhuma linha em `chaves`, nada de `PONTE_VIGIA` nem de
`ORACULO_TOKEN` no env de ninguém, e o `servir` sobe como antes. Ligar é um comando do dono
(`nucleo chave --nome ponte-vigia --ligar`), reversível pelo `--desligar`, e o estado se lê sem mudar nada.
