# Política de memória

Esta política implementa as seções 20–23 da especificação mestre.

## Separação obrigatória

```text
Git público                          Store local
────────────────────────────         ────────────────────────────
engine e contratos                  preferências pessoais
schemas e migrações                 episódios confirmados
testes                              conhecimento aprendido
documentação                        procedimentos e candidatas
```

O Git nunca recebe automaticamente o conteúdo do store local. Essa fronteira protege privacidade,
evita publicar segredos e impede que uma atualização do plugin apague a história do usuário.

## Ciclo de atualização

```text
plugin atualizado
      ↓
primeira ativação
      ↓
ler schemaVersion local
      ├── atual       → usar sem reescrever
      ├── antiga      → migrar atomicamente
      └── mais nova   → recusar sem sobrescrever
```

Migrações são versionadas no Git. Dados continuam em `%APPDATA%\omni\memory\memory.json` ou na casa
definida por `OMNI_HOME`.

## Escrita

- pedido explícito pode virar memória confirmada;
- experiência inferida nasce candidata;
- possível segredo é recusado antes da criação do arquivo;
- candidata só é promovida após validação;
- conversa comum não é persistida automaticamente.

## Régua das lições (EN5.11)

A lição que o runtime ativa sozinho (`runtime-attributed-learning-v1`) nasce com escopo declarado,
validade (`expiresAt`, 90 dias), origem (`origin`) e evidência que a liga à candidata, e ganha um recibo
vetável (`memory-confirm`, reversão `memory-unconfirm`) uma vez, na transição.

- origem `self-heuristic` (o Omni julgando a própria resposta) nunca confirma: fica candidata pendente,
  à espera de evidência externa ao assistente;
- o veto do dono segura: a frase descartada ou marcada obsoleta no mesmo escopo não volta por ocorrência
  nova nem por reprocessamento; a evidência nova fica na proposta, e só uma decisão expressa do dono a
  reativa, com o histórico do veto preservado.

## Importação

Arquivos antigos nunca entram em lote. Cada item deve passar por classificação, escopo, evidência,
confiança e decisão de importar ou descartar.

## Manutenção

A política `memory-gc-safe-v1` roda de forma conservadora: prazos explícitos podem expirar,
candidatas antigas de baixo sinal podem sair da fila ativa e duplicatas textuais exatas podem ser
unidas. Tudo vai para o arquivo local com snapshot completo; não existe exclusão permanente
automática. Memória confirmada sem prazo só muda por decisão explícita do proprietário.

Semelhança aproximada gera proposta, nunca fusão automática. O texto canônico de um padrão
semântico ou procedural precisa ser aprovado antes da consolidação.

## Evolução no Git

O crescimento possui duas trilhas diferentes:

```text
experiência pessoal → memória local confirmada ou candidata
aprendizado reutilizável e seguro → validação → eval → aprovação → contrato/capacidade versionada no Git
```

Código, schemas, migrações, contratos e aprendizados promovidos crescem no repositório. Conteúdo
pessoal bruto, conversa, credencial e evidência privada permanecem locais. Promoção nunca é automática:
ela exige retirar dados pessoais, demonstrar reutilização e passar pelo gate de avaliação.
