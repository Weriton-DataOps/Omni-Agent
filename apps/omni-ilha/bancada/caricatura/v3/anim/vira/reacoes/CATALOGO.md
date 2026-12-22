# Omni: catálogo de reações

Fonte única: `reacoes.json`, embutido em `reacoes.html` por `reacoes-monta.py`. Para refazer tudo: `reacoes-produz.ps1`.

## Uso

- `reacoes.html?estado=<nome>`: entra direto na reação.
- `omniEstado('<nome>')`: troca em tempo real, com transição.
- `omniEstados()` / `omniReacoes()` / `omniEmanatas()`: listam o que existe.
- `?ciclo=<nome>`: laço de 4 s (normal, reação, normal).
- `?emanata=<tipo>[&espelho]`: só o símbolo, com a cabeça passeando.
- `?semEmanata`: desliga os símbolos.
- `?parado`: congela o movimento.

## Regra de cor

Quem carrega a cor é o cabelo. O especular do rosto inferior não troca de matiz: o aro azul da mandíbula e do queixo e os planos cinza-azulados ficam como estão. No rosto só entram três coisas, sempre sutis:

- tinta no meio-tom (`pal`, `sub`), mascarada fora do especular;
- rebote da luz do cabelo na linha do cabelo (`quica`, só na metade de cima);
- tinta leve no aro (`aroC`, também só em cima).

A única coisa que pode mudar no especular é o ganho (`refG`, um escalar).

**Prova.** É o Δ de matiz circular, ponderado pelo croma, dentro da máscara especular, normal contra estado. A máscara é o rosto inferior: arte y > 0,656, luminância > 0,30, fora do sigilo.

- O pior caso é a raiva, com +0,55°.
- O medo dá +0,03°, o triste −0,74° (só ganho) e o orgulho −0,01°.
- Os demais ficam em 0,00°.

## Identidade

`estado=normal` e o padrão sem estado produzem os mesmos bytes do `vira\curto\curto.mp4`: 838869 bytes, sha1 `C0384B40FD59FF54C26DC252E4F5DF4B8F1A6583`. O normal roda o programa do expr sem mudança (PROG0). O PROG1 só entra quando há reação ativa.

## Reações

| nome | movimento | cor (cabelo / sigilo / rosto) | emanata |
|---|---|---|---|
| normal | respiração base do curto | azul do curto / ciano | nenhum |
| pensando | pose 7/6/2,5° com oscilação lenta | lavanda fria / lilás, varredura | reticências (0,5 s) |
| falando | fala (cabeceio na sílaba) | ciano claro / ciano em fala | nenhum |
| erro | recuo + não ×2 | vinho → coral / vermelho em falha / rebote vermelho 0,35 | raio |
| medo | encolhe (p −4) + tremor | azul gelado / cinza-azul piscando / meio-tom frio, aro cinza | gota (escorre, espelhada) |
| raiva | tranco (respiração pesada) | brasa vermelho-laranja / laranja brasa / sangue contido no meio-tom, aro quente 0,6 | veia (decalque) + vapor ×2 |
| surpresa | salto com pico | flash branco-ciano / ciano em pico, pupila dilata / rebote no pico | exclamação + impacto (1,2 s) |
| nervoso | sacudida | azul → ciano alternando / ciano / rebote cintilando | gotas ×2 |
| triste | cabeça baixa (p −6,5) | índigo apagado / azul fraco / especular a 50% | sombra (linhas na testa) |
| orgulho | balanço | azul com pontas douradas / ciano forte / aro dourado discreto 0,25 | estrela |
| concordar | aceno ×2 | verde-azulado / verde-água / rebote teal | nenhum |
| discordar | não ×2 + baixar | magenta escuro / magenta | nenhum |
| curioso | inclinar 9° com oscilação | verde-menta / verde, dilata | interrogação |
| desconfiado | olhar de lado + ida-e-volta | teal escuro / amarelo-ácido | nenhum |
| entediado | inclinar −6° + respiração | cinza-azul / azul fraco / especular 75% | nenhum |
| rindo | quique rápido | ciano com pontas laranja / ciano a 12 Hz | gotas ×2 |
| ideia | salto | dourado / ouro em pico | lâmpada |
| buscando | varredura | azul / azul-ciano, varredura | reticências |
| sucesso | salto + aceno | verde com pontas douradas / verde em pico | faísca |
| alerta | recuo + 2 ida-e-volta + tremor | âmbar / âmbar batendo | exclamação (tremendo) |
| sono | cochilo (cai e volta) | azul-marinho / azul fraco / especular 60% | zzz |
| acordando | sobressalto (p −7) + sacudida curta | marinho saindo / sobe para ciano | zzz que vira fumaça (0,6 s) |
| sem graça | inclinar −5° + respiração | rosa-ameixa / rosa / meio-tom rosado 0,18 | gota |
| quê?! | recuo + inclinar + salto | azul-violeta / ciano em pico, dilata | interrobang |
| alívio | ida-e-volta + solta (p cai) + respiração | verde-água / desce de 1,15 para 0,85 | notas |
| foco | baixar | azul profundo / azul, pupila contrai / aro ciano 0,3 | impacto (linhas de concentração, encolhe) |
| tonto | giro | roxo / violeta, varredura | espiral |

## Emanatas (17)

Todos são procedurais (SDF + cel), sem nenhum fal.

- **Traço:** 3 tons de cel, contorno de tinta e um brilho pequeno, sem neon.
- **Rig:** o símbolo tem âncora 3D no espaço da cabeça e é iluminado pela luz do mundo. A camada vem da profundidade: na frente da cabeça, entre a cabeça e o cabelo, ou atrás da silhueta.
- **Modos:**
  - **cartão:** solto, atrasa no giro como as pontas do cabelo;
  - **decalque:** pintado no rosto e acompanhando a curvatura.

| tipo | modo | laço | uso |
|---|---|---|---|
| interrogacao | cartão | balança | curioso |
| exclamacao | cartão | flutua (ou treme) | surpresa, alerta |
| interrobang | cartão | treme | quê?! |
| gota | cartão colado no crânio | escorre pela curvatura | medo, sem graça |
| veia | decalque | pulsa, com reflexo vermelho no rosto | raiva |
| faisca | cartão | flutua | sucesso |
| impacto | cartão atrás da cabeça | (sai em fumaça) | surpresa, foco |
| sombra | decalque | entra devagar, escurece a testa | triste |
| zzz | cartão | sobe | sono, acordando |
| vapor | cartão | sopra | raiva |
| espiral | cartão | gira | tonto |
| lampada | cartão | flutua | ideia |
| estrela | cartão | flutua | orgulho |
| reticencias | cartão | pontos em sequência | pensando, buscando |
| notas | cartão | balança | alívio |
| raio | cartão | treme | erro |
| gotas | cartão | saltam | nervoso, rindo |

Cada reação pode sobrescrever qualquer campo do emanata: `atraso`, `dur`, `espelho`, `tam`, `laco`, `entrada` (mola `w`/`z`) e `saida` (`encolhe` ou `fumaca`).

## Arquivos

| arquivo | o que é |
|---|---|
| `reacoes-grade.mp4` | 27 reações, 6 colunas, células de 240 px, laço de 4 s, 12 s |
| `reacoes-catalogo.png` | o pico de cada reação (t = 2 s do ciclo) |
| `reacoes-emanata.mp4` / `reacoes-emanata.png` | os 17 emanatas com a cabeça passeando em yaw e pitch |
| `reacoes-giro.png` | close nos extremos yaw ±20 e pitch ±12: o emanata gira com a cabeça |
