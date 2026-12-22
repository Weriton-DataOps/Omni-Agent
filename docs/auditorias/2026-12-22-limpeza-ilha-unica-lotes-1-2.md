# Limpeza "Ilha única": lotes 1 e 2 (instalação e pasta local), 22/12/2026

Continua o [lote 0](2026-12-22-limpeza-ilha-unica-lote0.md). Decisões do Weriton no mesmo dia: rodar o 6b
(T4.1 e T4.2) e passar o Actions para dentro do Omni, **com limpeza completa, sem deixar resto**.
Nada foi reiniciado: Ilha, casa, WhatsApp e ponte seguiram vivos o tempo todo.

## 1. Três camadas, cada uma no seu lugar

| Camada | Onde mora | Regra |
|---|---|---|
| Código versionado | `Documents\Omni` (checkout de desenvolvimento, em `main`) e `%LOCALAPPDATA%\omni\versoes\<sha>` (instalado) | o que roda é sempre o instalado; o checkout é só oficina |
| Build reproduzível | `node_modules`, `dist`, `out`, `.test-dist` | apaga-se sem medo; o `npm ci` e o build refazem |
| Estado persistente | `%LOCALAPPDATA%\omni\casa` (bancos SQLite), `%APPDATA%\omni\memory`, `%LOCALAPPDATA%\omni\rotinas` | nunca dentro de checkout; backup datado antes de mexer |

Exceção que fica registrada: o MCP do WhatsApp das sessões aponta para `servicos\whatsapp\omni\mcp.mjs`
**do checkout**, então o `node_modules` e o `dist` de `servicos\whatsapp` continuam lá. O serviço e a ponte
rodam da versão instalada.

## 2. PostgreSQL 5433 e broker (6b T4.1 e T4.2)

1. Ponto datado do `omni.db` (`VACUUM INTO`, `integrity_check` ok).
2. Exportação somente leitura do 5433 e importação no `omni.db`, com verificação e recibo:
   missões 1632, eventos 10619, achados 1237, eventos de achado 2178, memórias 2881.
3. `omni-desligar-5433.ps1`: ensaio, depois `-Executar`. A porta 5433 fechou, o broker morreu e o
   `Omni Runtime.lnk` saiu da Inicialização (guardado em `%APPDATA%\omni\atalhos-desativados`).
4. A pasta `runtime\postgresql-5433` saiu do checkout **depois** de copiada e conferida arquivo a arquivo
   (1333 = 1333) para o backup datado fora do repo. As duas credenciais do 5433 e do broker saíram do
   Gerenciador de Credenciais.

Memórias que só existiam no 5433 (2458): 2453 eram fixtures de teste que suítes antigas gravavam no
banco real, 33 eram episódicas vencidas (o GC apagou de propósito) e 5 eram sem validade mas já
desmentidas. Nada vivo se perdeu, e o despejo completo está no backup.

## 3. Rotinas que moravam no checkout

EquipeDev (diário) e Perfis (coletar e analisar) rodavam de `scripts\` do checkout e **não existem no
`main`**. Foram para `%LOCALAPPDATA%\omni\rotinas`, com as três tarefas agendadas reapontadas e
provadas por `Start-ScheduledTask` (resultado 0). O coletor de Perfis agora importa o WhatsApp da
versão instalada que estiver valendo (`versoes\atual.json`), e não de um checkout.

Tarefas retiradas: `Omni Actions - visita` e `vigia de sessoes` (estavam desligadas e apontavam para o
checkout). O XML de cada tarefa removida ou reapontada está no backup.

## 4. Git

- Checkout trocado do ramo de antes do T4 (`omni-agenda-e-correcoes`, publicado) para `main` = versão
  instalada. Marcos de volta: `checkpoint/20261222-main` e `checkpoint/20261222-ramo-velho`.
- 12 worktrees removidas (5 limpas, 4 de agente e 3 cujas mudanças eram só fim de linha, com os commits
  guardados nos ramos); uma mudança inacabada do broker virou patch no backup antes.
- 31 ramos locais contidos no `origin/main` apagados. `.git` foi de 99 MB para 80 MB.
- `testes/omni-overcore-mao.test.mjs` estava escondido em `.git/info/exclude` desde 22/10, protegendo
  um script versionado (token só no cabeçalho, rota maliciosa recusada). Verde (4/4), entra no repo.

## 5. Pasta local: antes e depois (raiz de `Documents\Omni`, MB)

| Item | Antes | Depois | O quê |
|---|---:|---:|---|
| `apps\` | 2803,6 | 27,7 | `omni-desktop` aposentado (520 MB de resto ignorado) e a bancada de arte (6032 arquivos) movida para fora do repo |
| `out\` | 74,6 | 0 | resíduo de build e um snapshot de eval órfão |
| `.claude\` | 71,8 | 0 | worktrees de agente |
| `.git\` | 99,3 | 79,6 | worktrees, ramos e `gc` |
| `servicos\` | 629,0 | 629,3 | fica: dependências do MCP do WhatsApp |
| `.test-dist\`, `debug.log` | 0,3 | 0 | resíduo |
| **Total** | **3681,7** | **789,4** | |

## 6. O que ainda falta

- Lote 3, Actions nativo: em andamento no ramo `actions-nativo`; a virada (migração de dados, tarefa de
  visita, ponte) e o reinício da Ilha esperam o ok do Weriton.
- Lote 4, Oracle e Overcore como adaptadores opcionais.
- Resíduos de texto do Desktop em `apps/omni-ilha/{README.md,main.js}` e
  `contratos/arquitetura/{escopo,invariantes}.json`.

Suíte `.mjs` neste ramo, a partir do `main`: 1339/1339 verde. Os dois vermelhos vistos no ramo velho
(impressão digital de `integridade-release` e a bomba-relógio de `varredura-diaria`) não existem no `main`.
