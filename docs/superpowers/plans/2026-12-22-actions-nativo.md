# Actions nativo do Omni

> **Para agentes:** use superpowers:executing-plans. Caixas `- [ ]` marcam o progresso.

**Decisão do dono (Weriton, 22/12/2026):** a Ilha é a única interface. O Actions é estrutura nativa do
Omni e vem na instalação dele. Oracle e Overcore são aplicações independentes: não são donos do Actions
e ele não depende de nenhum dos dois.

**Ramo:** `actions-nativo`, a partir de `origin/main` `0d49006` (0.38.5). Sem push, PR, release ou
instalação neste ramo. O corte na máquina é a seção 5, e quem dispara é o dono.

---

## 1. Inventário (o que era do Oracle, com evidência)

A fonte lida é o Oracle instalado em `%LOCALAPPDATA%\omni\agentes\oraculo\5283734` (16/12), só leitura.
O banco foi lido por uma cópia (`VACUUM INTO` a partir de uma conexão `readOnly`).

| Peça | Onde estava no Oracle | Tamanho / estado medido |
|---|---|---|
| Domínio (pontos, vereditos, execuções, projeção, conversas, resumos) | `src/actions/*.mjs`, `src/importar/{actions,documento}.mjs`, `src/banco/{linhas,projecao,reconciliar}.mjs`, `src/caminho.mjs` | 7 + 2 + 3 + 1 módulos |
| Rotas HTTP do Actions | `src/api/servidor.mjs` (junto das rotas do próprio Oracle) | escopos `tela`, `visita`, `ponte` |
| Ponte do GitHub (Rick / Trama) | `scripts/ponte/ponte.mjs` (504 linhas), `src/ponte/rick.mjs` (557), `src/executor/vigia-da-ponte.mjs` | filha do servir do Oracle com `PONTE_VIGIA`; usa o `gh`; sem estado em arquivo (o estado é o GitHub e o banco) |
| Mãos da visita | `scripts/actions/omni-actions.mjs` + roteiro `scripts/actions/omni-actions-visita.md` | chamadas HTTP com o token `visita` do cofre |
| Tela | `interface/actions/{actions.html,actions.js,conversas.js,actions-preload.js}` | aberta pela Ilha **dentro do painel do Oracle** (`abrirAgente('oraculo', 'actions/actions.html')`) |
| Tarefa | `actions-visita` no `executor/agente.json` do Oracle, diária 07:00 | tarefa real `Omni - oraculo - actions-visita` → `omni-tarefa.vbs oraculo actions-visita agendada` |
| Esquema | `migrations/0001..0008` | o Actions espalhado por 0001, 0002, 0003, 0004, 0006, 0007, 0008 |

**Dados no `oraculo.db` (cópia de 22/12):**

| Tabela | Linhas | Do Actions? |
|---|---|---|
| documentos | 101 | 93 `actions/%`; 1 `registry/` e 7 `state/` são do Oracle |
| pontos / vereditos / historico | 18 / 0 / 634 | sim |
| projetos_actions / entregas | 8 / 68 | sim |
| visitas / execucoes / anexos | 46 / 28 / 283 | sim (execuções: 22 concluídas, 3 andando, 1 bloqueada, 1 falhou, 1 sem sessão) |
| _projecoes | 235 | 223 `actions/%`; o resto é do Oracle |
| _importacoes | 3 | 1 do tipo `actions` |
| _cotas / _resumos_ponte | 0 / 1 | sim |
| _conversas_canais / _conversas | 13 / 93 | sim |
| projetos (5), _credenciais_api (3), _diario (1437), _migracoes (8) | — | **não**: ficam no Oracle |

**Arquivos:** o depósito `Documents\Actions` (pontos/, visitas/, execucoes/, projetos.md) é dado do
usuário e **não muda de lugar**: o Omni usa a mesma pasta (`OMNI_ACTIONS`, ou `Documents\Actions`). Os
pedidos e logs de `%APPDATA%\omni\actions` já eram do Omni. `%LOCALAPPDATA%\omni\casa\oraculo\` é o
coletor do Oracle, não é Actions.

## 2. Desenho: um módulo de domínio no Omni

**Código versionado** (vai na instalação do Omni) separado do **estado** (casa) e dos **dados do usuário**
(depósito):

| Camada | Onde mora agora | Natureza |
|---|---|---|
| Domínio + rotas + mãos + migração + ponte | `runtime/actions/` (`rotas.mjs`, `maos.mjs`, `migrar.mjs`, `ponte/`, roteiro `visita.md`) | código, versionado |
| Banco | `actions.db` na casa (`%LOCALAPPDATA%\omni\casa`), migração `MIGRACOES_ACTIONS` v1 em `runtime/casa/esquemas.mjs`, entra no `BANCOS` | estado |
| Depósito | `Documents\Actions` (ou `OMNI_ACTIONS`); casa de teste (com `OMNI_CASA_BANCO`) cai ao lado dos bancos dela, nunca no depósito real | dado do usuário |
| Tela | `apps/omni-ilha/actions/` + porteiro `apps/omni-ilha/actions-api.js` | código, versionado |

**Uma tabela de rotas, três bocas, o escopo dito por quem atende:**

- a API do Omni (`runtime/casa/api-omni.mjs`): `/v1/actions/*` com o token da Ilha vale `tela`; com o
  token da ponte (novo, aleatório, só em memória no servir) vale `ponte` e **só** em `/v1/actions/*`;
  o token dos agentes leva 403 ali;
- as mãos (`runtime/maos-actions.mjs`): `visita`, no próprio processo, sem servir, sem token, sem Oracle;
  recusam com `OMNI_VISITA_SECO=1` e com raiz divergente da que o servir no ar publicou no `servir.json`;
- o carteiro do servir: a fila nativa `actions` é atendida no processo (escopo `visita`); filas de outros
  agentes continuam pelo `chamar`, como **adaptador opcional** (só se o manifesto deles declarar a fila).

**A ponte do GitHub** é filha do servir do **Omni**, ligada pela chave da casa `ponte-vigia`, com o token
do escopo ponte nascido no servir (nada de cofre). Falha da vigia vira degradação `servir.ponte-vigia`.
O supervisor nunca passa `PONTE_VIGIA` nem tokens da ponte a filho nenhum: um Oracle antigo que ainda
carregue a vigia dele não sobe uma segunda ponte ao lado da nativa.

**A tarefa de visita** é declarada no manifesto do Omni (`executor/agente.json`, `actions-visita`, diária
07:00, roteiro `runtime/actions/visita.md`). O `listar` do lançador tira de outros agentes os ids que o
Omni declara, então o registrar cria `Omni - omni - actions-visita` e a poda remove
`Omni - oraculo - actions-visita`.

**A Ilha** abre a janela do Actions da própria pasta (`apps/omni-ilha/actions/actions.html`, preload
`actions-preload.js`), navegação presa a `actions/`, IPC `actions:api` só da janela do Actions e só para
`/v1/actions/*`. O card lê `actions:resumo` da casa e nunca diz "Oracle não instalado": ou mostra o
resumo, ou o motivo de a casa não ter respondido.

## 3. Migração dos dados

`node runtime/actions-migrar.mjs --de <oraculo.db> [--seco]` (regra em `runtime/actions/migrar.mjs`):

- origem aberta `readOnly`; copia só o Actions (os filtros da tabela da seção 1);
- nunca sobrescreve: por chave primária, `novo` / `igual` / `conflito`; linha do destino que não veio da
  origem é `própria`;
- a real só grava se houver novos **e** nenhum conflito **e** nenhuma linha própria; grava numa transação
  e confere, ainda dentro dela, que cada linha da origem está igual no destino, tabela por tabela; se a
  conta não bate, `ROLLBACK`;
- idempotente: a segunda rodada dá "nada a migrar";
- a real recusa com o servir do Omni no ar (ele reconciliaria o depósito num banco vazio antes).

**Prova sobre a cópia de 22/12:** a seco 1509 linhas novas; a real gravou e conferiu 1509/1509 (93
documentos, 18 pontos, 634 históricos, 8 projetos, 68 entregas, 46 visitas, 28 execuções, 283 anexos,
223 projeções, 1 importação, 1 resumo da ponte, 13 canais, 93 conversas); a segunda rodada não gravou; o
sha256 da origem não mudou. Reconciliado com uma cópia do depósito real: 1 documento ingerido (o depósito
andou depois da cópia do banco), **0 projetados** (nenhum arquivo reescrito), 283 anexos iguais; a
segunda reconciliação deu tudo zero.

## 4. O que fica para a sessão do Oracle remover do repo dela (depois do corte)

Eu não removo nada no Oracle. Depois que o Omni com o Actions nativo estiver instalado e migrado:

- [ ] `src/actions/*`, `src/importar/actions.mjs`, `src/importar/documento.mjs` (se só o Actions usar), e
      o que de `src/banco/{linhas,projecao,reconciliar}.mjs` só o Actions usa;
- [ ] as rotas `/v1/actions/*` de `src/api/servidor.mjs` e do manifesto (`executor/agente.json`), e os
      escopos `visita` e `ponte` dos tokens dele, se nada mais os usar;
- [ ] a ponte: `scripts/ponte/`, `src/ponte/`, `src/executor/vigia-da-ponte.mjs` e a fiação dela no
      `src/executor/servir.mjs` (`PONTE_VIGIA`);
- [ ] `scripts/actions/*` (mãos e roteiro) e `interface/actions/*`; o `preload` do manifesto deixa de
      apontar para `interface/actions/actions-preload.js`;
- [ ] a tarefa `actions-visita` do `executor/agente.json` (a `oraculo-vigia` fica);
- [ ] as tabelas do Actions no `oraculo.db`, **só depois** da migração conferida (migração nova dele,
      com backup datado): documentos `actions/%`, pontos, vereditos, historico, projetos_actions,
      entregas, visitas, execucoes, anexos, _projecoes `actions/%`, _importacoes `actions`, _cotas,
      _resumos_ponte, _conversas_canais, _conversas;
- [ ] os testes correspondentes (`test/{escrita-actions,importar-actions,projecao-actions,formato,
      conversas,ponte-rick,vigia-da-ponte}.test.mjs` e as partes do Actions do `api.test.mjs`);
- [ ] o token `api/oraculo/ponte` do cofre do Omni deixa de ter uso (o da ponte nasce no servir agora).

## 5. O corte na máquina (o dono dispara; nada disto foi feito)

- [ ] **Backup datado** do banco do Oracle, com a Ilha fechada:
      `Copy-Item "$env:LOCALAPPDATA\omni\casa\oraculo.db" "$env:LOCALAPPDATA\omni\casa\oraculo.db.2026-12-22-antes-do-actions-nativo"`
      (com `-wal`/`-shm` se existirem; ou `VACUUM INTO` por uma conexão `readOnly`).
- [ ] **Instalar** a versão nova pelo instalador de sempre (`scripts\omni-instalar.ps1`): o
      `instalar-casa` cria o `actions.db` vazio e registra o Omni com a tarefa nova; o
      `Registrar-Tarefas` cria `Omni - omni - actions-visita` e poda `Omni - oraculo - actions-visita`.
- [ ] **Fechar a Ilha** (o servir sai junto; o `servir.json` some).
- [ ] **Migração a seco**, da pasta da versão instalada:
      `node runtime\actions-migrar.mjs --de "$env:LOCALAPPDATA\omni\casa\oraculo.db" --seco`
      → conferir `gravaria: true`, `proprias: 0`, `conflitos: 0` e as contagens da seção 3.
- [ ] **Migração real:** o mesmo comando sem `--seco` → `gravou: true` e a `conferencia` tabela por tabela.
- [ ] **Abrir a Ilha**: o servir novo sobe, reconcilia o depósito (esperado: 0 projetados) e o card do
      Actions acende com o resumo da casa; a janela do Actions abre da pasta da Ilha.
- [ ] **Ponte:** `node runtime\nucleo.mjs chave --nome ponte-vigia --ligar` (se não estiver ligada) e
      reabrir a Ilha; o log do servir diz "vigia da ponte do Actions de pé".
- [ ] **Conferir a tarefa:** `Get-ScheduledTask -TaskName 'Omni - omni - actions-visita'` existe e
      `Omni - oraculo - actions-visita` sumiu.
- [ ] Só então a sessão do Oracle faz a seção 4.

**Volta:** reinstalar a versão anterior (`atual.json` guarda a `anterior`); o `oraculo.db` nunca foi
escrito pela migração, e a tarefa antiga volta com o registrar da versão anterior.

## 6. Decisões que ficam com o dono

1. **O `actions.db` entra no pacote de exportação da casa (`BANCOS_DO_PACOTE`)?** Recomendo sim, num
   passo próprio: hoje o pacote leva `nucleo` e `omni`, e o Actions passa a ser dado do Omni.
2. **Manter o adaptador de fila externa no carteiro?** Recomendo manter: custa pouco, e é o que deixa um
   agente futuro ter fila própria sem mudar o Omni. Com o Oracle sem a fila, ele fica ocioso.
3. **`Documents\Actions\.backup-2026-10-21` e `Documents\Actions\CLAUDE.md`:** são do depósito e não
   foram tocados. Recomendo o backup ir para fora do depósito (ou apagar, se ele não quiser mais), e o
   `CLAUDE.md` ser revisto: ele manda a sessão usar `Documents\Omni\scripts\omni-actions.mjs` (o checkout,
   não a instalação) para comandos do depósito, que agora moram em `runtime\maos-actions.mjs`.
