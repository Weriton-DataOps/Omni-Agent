# Contrato de recuperação de memória

A seção 22 da especificação mestre é implementada por um ranking híbrido local. Nenhuma memória é
enviada a um serviço de embeddings e nenhuma chamada paga é necessária.

```text
intenção atual
      ↓
normalização + conceitos locais
      ↓
compatibilidade de escopo
      ↓
relevância semântica e lexical
      ↓
recência + frequência + confiança + importância + contexto
      ↓
ranking único
      ├── top 4  → fast
      └── top 10 → deep
```

## Regras

- filtros antes do ranking, nesta ordem (EN5.4, 04·M9 a M12): acesso (só confirmada participa),
  vigência (expirada, substituída ou em conflito com a versão vigente fica fora; a conflitante sai em
  `conflicts`, com a versão vigente, e nunca como fato), escopo (projeto pelo ID do registro de
  projetos; tarefa e ambiente pelo id) e evidência (não verificada fica fora);
- metadados fortes não tornam uma memória irrelevante elegível: primeiro ela precisa atingir o
  `minimumIntentMatch`;
- a faixa fixa de direções escolhe, por tema estreito, a última decisão vigente (a criação da versão),
  não a última repetição da frase;
- fast e deep são recortes do mesmo ranking, nunca buscas independentes;
- empates são resolvidos por identificador para produzir resultado repetível;
- `frequency` conta só ocorrências independentes da memória; a contagem de injeção não pesa no ranking
  (04, notas E V-20; 09 A8): só uso comprovado poderia pesar;
- cada seleção incrementa `usageCount`, que mede injeção no prompt e não uso, de forma atômica, sem
  alterar a data semântica da memória;
- o diagnóstico registra identificadores e componentes da pontuação, nunca o texto integral da
  memória;
- o léxico em `recuperacao.json` é versionado e pode crescer por evidência, sem misturar dados
  pessoais ao código.

## Limite da versão v1

`hybrid-local-v1` usa conceitos explícitos, raízes morfológicas e similaridade textual. Ele reconhece
sinônimos declarados sem depender de rede. Embeddings neurais poderão ser adicionados como outro
provedor, mas não são fingidos nem necessários para considerar esta etapa funcional.

