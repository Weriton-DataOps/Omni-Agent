# Limpeza "Ilha única, Actions nativo": lote 0 (linha de base e inventário), 22/12/2026

Origem: execução 20261218/20261222-090507-7498 do Actions (conversa #11, Trama). Este lote só **mediu**,
criou marcos de volta e removeu fósseis inequívocos. Nada foi alterado na instalação viva.

## 1. O que roda de verdade no PC (medido às 09h20)

| Peça | De onde roda | Situação |
|---|---|---|
| Ilha (Electron) | `%LOCALAPPDATA%\omni\versoes\0d490067…` (0.38.5 = `origin/main`), Electron **próprio** em `apps\omni-ilha\node_modules` | ok: a dependência do `omni-desktop` só existe no ramo velho |
| Casa (`runtime\servir.mjs`) | versão instalada | ok |
| WhatsApp (serviço + ponte) | versão instalada | ok |
| Ponte do Oracle (`vigiar --ligar`) | `%LOCALAPPDATA%\omni\agentes\oraculo\5283734` | é do Oracle |
| **PostgreSQL 5433** | `Documents\Omni\runtime\postgresql-5433\data` (checkout) | **vivo, 0 conexões abertas** |
| **Broker do crachá** | `Documents\Omni\scripts\start-user-omni-access-broker.ps1` (checkout) | **vivo**; código aposentado no `main` (T4) |
| Atalho `Omni Runtime.lnk` (Inicializar) | `Documents\Omni\scripts\start-user-omni-runtime-hidden.vbs` | é ele que sobe o 5433 e o broker no logon |
| Tarefas `EquipeDev - diario`, `Perfis - coletar`, `Perfis - analise` | scripts do checkout, **ausentes no `main`** | Ready, vivas |
| Tarefas `Omni Actions - visita`, `vigia de sessoes` | checkout | Disabled |
| Tarefas `Omni - oraculo - actions-visita` / `oraculo-vigia` | versão instalada, em nome do Oracle | Ready |

**Consequência:** o checkout `Documents\Omni` ainda é chão de produção (dados do 5433, broker, três
tarefas). Trocar o ramo dele antes do 6b quebra o 5433 e mata EquipeDev e Perfis em silêncio.

## 2. Git

- `main` local está 244 commits atrás de `origin/main`; o checkout está em `omni-agenda-e-correcoes`
  (ramo de antes do T4): 173 atrás e 6 à frente do `main`, publicado hoje.
- Marcos criados: `checkpoint/20261222-main` (0d49006) e `checkpoint/20261222-ramo-velho` (ec0b361).
- Ramos só locais com trabalho único: `actions/eol-lf-worktree`, `actions/ledger-reversivel`,
  `actions/overcore-local-code-execution`, `fix/feedback-focus-financas` (1 commit cada) e
  `backup/0381-wip` (3). Os outros 11 só locais já estão contidos no `main`.
- Worktrees com mudanças (ficam): 4 de agente em `.claude\worktrees` (cerca de 60 arquivos cada),
  `Omni-casa-f1` (47), `Omni-fix-auditoria-trava` (59), `Omni-fix-feedback-focus` (3).

## 3. Manter / retirar / separar

| Item | Veredito | Evidência |
|---|---|---|
| `apps/omni-desktop`, crachá, broker (código) | **já retirados no `main`** (T4, 10/11) | `origin/main:apps/` só tem `omni-ilha` |
| Resíduos de texto do Desktop no `main` | retirar (lote 1) | `apps/omni-ilha/{README.md,main.js}`, `contratos/arquitetura/{escopo,invariantes}.json`; os testes `aposentadoria-cracha` e `pacote` citam de propósito |
| PostgreSQL 5433 + broker + `Omni Runtime.lnk` | **retirar da instalação, nunca os dados** | roteiro pronto: plano 6b T4.1 (exportar e importar com ponto datado do `omni.db`) e T4.2 (`omni-desligar-5433.ps1 -Executar`) |
| EquipeDev, Perfis | **manter, vivos** | tarefas Ready; precisam ganhar casa na versão instalada antes do checkout mudar |
| WhatsApp, Sentinel, agenda, cofre, hooks, auditoria, memória, atualização | manter | rodam da versão instalada ou são lidos por ela |
| Actions | **separar do Oracle (decisão)** | no `main`, `runtime/maos-actions.mjs` diz "o Actions mora no agente oraculo"; foi decisão de 04/11 |
| Oracle e Overcore | separar: adaptador opcional | 35 arquivos citam oracle e 30 citam overcore no código vivo do `main` (ilha, runtime, scripts) |
| `oraculo-vigia` (SSH automático) | fica Disabled | já era decisão do dono |
| 5 worktrees limpas e contidas no `main` | **removidas neste lote** | `release-0.24.2..0.24.5` e `fix-ledger-subagente`; ramos mantidos |

## 4. Decisões que são do Weriton

1. Rodar o 6b T4.1 e T4.2 agora: importa o 5433 no `omni.db` com ponto datado e depois desliga o
   5433, o broker e o `Omni Runtime.lnk`. A pasta `data` fica guardada, nunca apagada.
2. Confirmar a inversão: o Actions sai do Oracle e vira módulo nativo do Omni. Isso reverte a decisão
   de 04/11.
3. EquipeDev e Perfis: portar para a versão instalada (recomendado) ou aposentar.
4. Os 5 ramos só locais com 1 a 3 commits únicos: publicar como `arquivo/*` ou deixar como estão.

Sem as decisões 1 e 2, os lotes 1 a 4 não começam: o lote 1 depende de o checkout deixar de ser
produção, e os lotes 3 e 4 dependem da direção do Actions.
