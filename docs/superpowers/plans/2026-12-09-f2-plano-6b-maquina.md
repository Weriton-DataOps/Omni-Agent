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
- [ ] **T3.2 ↩** `node scripts\omni-conferir-cracha.mjs --exportacao <lista do psql>`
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
desfazer: o passo é só leitura. Saída da impasse na pergunta 1.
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
- [ ] **T4.2 🔒 Executar. NÃO RODOU em 09/12 — travado pelo vermelho do T3.2.** A ordem do Weriton é
  "5433 desligado só com TUDO verde (fumaça incluída)", e o Crachá está reprovado. **O PostgreSQL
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

- [ ] **T5.1 ↩ Desregistrar `Omni Actions - visita`.** Hoje ela chama
  `Documents\Omni\scripts\omni-actions-visita.vbs`, arquivo que a main já apagou em `049e534`: ela
  funciona só porque o checkout está 133 commits atrás. **Desabilitar primeiro, não apagar** (é o passo
  1 da E3). Apagar só no passo 10, depois da primeira visita nova inteira.
  - Conferência: Agendador mostra `Disabled`; nenhum `claude` de visita vivo.
  - ↩ reabilitar.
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
| 3-Omni | O comando do lado do Omni é `node runtime/executor.mjs instalar-agente --raiz C:\Users\wp.santos\Documents\Oracle`: ele confere requisitos, **gera os tokens, grava no cofre**, chama o `instalar --stdin` do agente e registra no núcleo | Omni | saída 0, JSON do passo; o agente aparece instalado no `nucleo.db` | ⚠ **os tokens nascem aqui.** Rodar de novo gera token novo e invalida o anterior. A volta é estacionar o banco do Oráculo e refazer; o cofre fica com o token válido mais recente. **Token nunca em texto, nunca em log, nunca no WhatsApp** |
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

## Em aberto (agora)

1. **O vermelho do Crachá (T3.2)** — `postgresql-local-access-broker v1` cita um alvo que o
   Gerenciador não tem, enquanto o segredo real vive em outro nome. **É o que trava o T4 e o
   desligamento do 5433.** Sugestão: marcar a versão como `disabled` no PG (o broker foi aposentado
   por desenho na 0.36.0, e `disabled` está no conjunto `APOSENTADAS` do conferidor), deixando o
   segredo onde está.
2. **A sessão do Oráculo** — sem ela os passos 2, 4, 5 e 6 da virada E3 não têm quem os rode.
3. **Dois defeitos reais do instalador** achados neste turno (armadilhas 8 e 9): o `-NaoAbrir`
   freando a troca do WhatsApp e o `Subir-WhatsApp` pendurando no pipe herdado. Valem um PR pequeno,
   depois do 6b.
