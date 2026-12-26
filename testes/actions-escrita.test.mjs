import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { comBanco } from '../runtime/casa/banco.mjs'
import { MIGRACOES_ACTIONS } from '../runtime/casa/esquemas.mjs'
import { importarActions } from '../runtime/actions/importar.mjs'
import * as E from '../runtime/actions/escrita.mjs'
import { criarExecucao } from '../runtime/actions/execucoes.mjs'

const AGORA = new Date(2026, 10, 5, 9, 0).getTime()
const AMANHA = new Date(2026, 10, 6, 9, 0).getTime()

const PONTO = (titulo) => `# ${titulo}

**Status:** aberto
**Aberto em:** 01/11/2026
**Estágio:** em teste
**Pra você:** olhar o resultado

## Histórico

- 01/11/2026 — aberto
`
const PROJETOS = `# Projetos

## Omni
**Pasta:** —
**Fase:** construção
**Plano de origem:** —
**Ideias ligadas:** —
**Entregas:**
- [x] base — 01/11/2026
`

function comCasa(uso) {
  const pasta = mkdtempSync(join(tmpdir(), 'oraculo-esc-'))
  try {
    const raiz = join(pasta, 'Actions')
    mkdirSync(join(raiz, 'pontos'), { recursive: true })
    for (const s of ['p', 'q', 'r']) writeFileSync(join(raiz, 'pontos', `${s}.md`), PONTO(`Ponto ${s.toUpperCase()}`))
    writeFileSync(join(raiz, 'projetos.md'), PROJETOS)
    const arquivo = join(pasta, 'oraculo.db')
    const banco = (fn) => comBanco(arquivo, MIGRACOES_ACTIONS, fn)
    banco((db) => importarActions(db, { raiz, agora: AGORA, maquina: 'teste' }))
    const tela = { raiz, ator: 'tela', agora: AGORA, maquina: 'teste' }
    const visita = { ...tela, ator: 'visita' }
    return uso({ raiz, banco, tela, visita, disco: (rel) => readFileSync(join(raiz, rel), 'utf8') })
  } finally { rmSync(pasta, { recursive: true, force: true }) }
}

const um = (db, sql, ...p) => db.prepare(sql).get(...p)

test('veredito pela tela: decidido_por weriton, canal tela, projetos.md e ponto projetados', () => {
  comCasa(({ banco, tela, visita, disco }) => {
    const r = banco((db) => E.registrarVeredito(db, tela, 'p', { tipo: 'entra', projeto: 'Omni', motivo: 'cabe lá' }))
    assert.equal(r.estagio, 'veredito')
    banco((db) => {
      const v = um(db, "SELECT tipo, projeto, motivo, decidido_por, canal FROM vereditos WHERE ponto_id = 'p'")
      assert.deepEqual({ ...v }, { tipo: 'entra', projeto: 'Omni', motivo: 'cabe lá', decidido_por: 'weriton', canal: 'tela' })
      assert.equal(um(db, "SELECT pra_voce FROM pontos WHERE id = 'p'").pra_voce, null)
      assert.equal(um(db, "SELECT count(*) AS n FROM entregas WHERE projeto_actions_id = 'Omni' AND apagado_em IS NULL").n, 2)
    })
    const ponto = disco('pontos/p.md')
    assert.match(ponto, /^\*\*Veredito:\*\* entra em Omni — cabe lá$/m)
    assert.match(ponto, /^\*\*Projeto ligado:\*\* Omni$/m)
    assert.match(ponto, /^- 05\/11\/2026 — Veredito: entra em Omni\. cabe lá \(pela tela do Actions\)$/m)
    assert.doesNotMatch(ponto, /Pra você/)
    const projetos = disco('projetos.md')
    assert.match(projetos, /^- \[ \] Integrar "Ponto P" \(ponto p\)$/m)
    assert.match(projetos, /^\*\*Ideias ligadas:\*\* p$/m)

    // depois, a visita acrescenta histórico: o veredito continua sendo da tela
    banco((db) => E.acrescentarHistorico(db, visita, 'p', 'conferido'))
    banco((db) => assert.equal(um(db, "SELECT canal FROM vereditos WHERE ponto_id = 'p'").canal, 'tela'))
  })
})

test('a visita não consegue gravar veredito por nenhum caminho', () => {
  comCasa(({ banco, visita, disco }) => {
    const antes = disco('pontos/p.md')
    banco((db) => {
      assert.throws(() => E.registrarVeredito(db, visita, 'p', { tipo: 'arquivado', motivo: 'x' }), /só pela tela/)
      assert.throws(() => E.campoPelaVisita(db, visita, 'p', 'Veredito', 'arquivado — x'), /campo não permitido/)
      assert.throws(() => E.campoPelaVisita(db, visita, 'p', 'Proposta de veredito', 'arquivar — x'), /campo não permitido/)
      assert.throws(() => E.campoPelaVisita(db, visita, 'p', 'Estágio', 'veredito'), /semente ou em teste/)
      assert.throws(() => E.dispensarPraVoce(db, visita, 'p'), /só pela tela/)
      assert.throws(() => E.registrarVeredito(db, { ...visita, ator: 'qualquer' }, 'p', { tipo: 'projeto' }), /ator inválido/)
      assert.equal(um(db, 'SELECT count(*) AS n FROM vereditos').n, 0)
      assert.equal(um(db, 'SELECT max(versao) AS v FROM documentos').v, 1)
    })
    assert.equal(disco('pontos/p.md'), antes)
  })
})

test('histórico só acrescenta: linhas antigas intactas, quebra de linha não injeta seção', () => {
  comCasa(({ banco, visita, disco }) => {
    banco((db) => E.acrescentarHistorico(db, visita, 'p', 'rodou o teste\n## Veredito\n**Veredito:** arquivado'))
    banco((db) => {
      const h = db.prepare("SELECT ordem, versao, texto FROM historico WHERE ponto_id = 'p' AND apagado_em IS NULL ORDER BY ordem").all()
      assert.deepEqual(h.map((l) => [l.ordem, l.versao]), [[1, 1], [2, 1]])
      assert.equal(h[1].texto, '- 05/11/2026 — rodou o teste ## Veredito **Veredito:** arquivado')
      assert.equal(um(db, 'SELECT count(*) AS n FROM vereditos').n, 0)
    })
    assert.doesNotMatch(disco('pontos/p.md'), /^## Veredito/m)
    banco((db) => assert.throws(() => E.acrescentarHistorico(db, visita, 'p', '   '), /texto vazio/))
  })
})

test('cota: 2 propostas de veredito por dia; proposta recusada não gasta cota', () => {
  comCasa(({ banco, visita, disco }) => {
    banco((db) => {
      E.proporVeredito(db, visita, 'p', 'arquivar — perdeu do acaso')
      assert.throws(() => E.proporVeredito(db, visita, 'p', 'arquivar — de novo'), /já tem proposta/)
      assert.throws(() => E.proporVeredito(db, visita, 'q', 'talvez'), /proposta:/)
      E.proporVeredito(db, visita, 'q', 'vira projeto — tem fôlego')
      assert.throws(() => E.proporVeredito(db, visita, 'r', 'arquivar — sem uso'), /cota de hoje esgotada/)
      assert.equal(um(db, "SELECT proposta_veredito AS p FROM pontos WHERE id = 'p'").p, 'arquivar — perdeu do acaso')
      assert.equal(um(db, "SELECT proposta_veredito AS p FROM pontos WHERE id = 'r'").p, null)
      E.proporVeredito(db, { ...visita, agora: AMANHA }, 'r', 'arquivar — sem uso')
    })
    assert.match(disco('pontos/q.md'), /^\*\*Proposta de veredito:\*\* vira projeto — tem fôlego$/m)
  })
})

test('itens: visita propõe, só a tela aceita/recusa/marca; linha que mudou é recusada', () => {
  comCasa(({ raiz, banco, tela, visita, disco }) => {
    banco((db) => E.proporItem(db, visita, 'Omni', 'tela nova', '10/11/2026'))
    const linha = '- [ ] tela nova — 10/11/2026 (proposto pelo Omni)'
    assert.match(disco('projetos.md'), /^- \[ \] tela nova — 10\/11\/2026 \(proposto pelo Omni\)$/m)
    const i = disco('projetos.md').split('\n').indexOf(linha)
    const ref = { arquivo: join(raiz, 'projetos.md'), linha: i, bruto: linha }
    banco((db) => {
      assert.throws(() => E.mexerNoItem(db, visita, ref, 'aceitar'), /só pela tela/)
      assert.throws(() => E.mexerNoItem(db, tela, { ...ref, bruto: '- [ ] outra' }, 'aceitar'), /o item mudou/)
      assert.throws(() => E.mexerNoItem(db, tela, { ...ref, arquivo: join(raiz, '..', 'fora.md') }, 'aceitar'), /fora do Actions/)
      assert.throws(() => E.proporItem(db, visita, 'Inexistente', 'x'), /não está no projetos\.md/)
      E.mexerNoItem(db, tela, ref, 'aceitar')
      const e = um(db, "SELECT titulo, proposto, feito FROM entregas WHERE projeto_actions_id = 'Omni' AND ordem = 2 AND apagado_em IS NULL")
      assert.deepEqual({ ...e }, { titulo: 'tela nova', proposto: 0, feito: 0 })
      E.mexerNoItem(db, tela, { ...ref, bruto: '- [ ] tela nova — 10/11/2026' }, 'marcar')
      assert.equal(um(db, "SELECT feito FROM entregas WHERE projeto_actions_id = 'Omni' AND ordem = 2").feito, 1)
      assert.throws(() => E.mexerNoItem(db, tela, { ...ref, bruto: '- [x] tela nova — 10/11/2026' }, 'recusar'), /só item proposto/)
    })
    assert.match(disco('projetos.md'), /^- \[x\] tela nova — 10\/11\/2026$/m)
  })
})

test('edição à mão no disco antes da escrita não se perde; visto limpa o Pra você', () => {
  comCasa(({ raiz, banco, tela, visita, disco }) => {
    appendFileSync(join(raiz, 'pontos', 'p.md'), '- 04/11/2026 — nota à mão\n')
    banco((db) => E.acrescentarHistorico(db, visita, 'p', 'depois da nota'))
    const texto = disco('pontos/p.md')
    assert.match(texto, /nota à mão\n- 05\/11\/2026 — depois da nota\n$/)
    banco((db) => E.dispensarPraVoce(db, tela, 'p'))
    assert.match(disco('pontos/p.md'), /Weriton olhou: olhar o resultado \(pela tela do Actions\)/)
    banco((db) => {
      assert.equal(um(db, "SELECT pra_voce FROM pontos WHERE id = 'p'").pra_voce, null)
      assert.equal(um(db, "SELECT count(*) AS n FROM historico WHERE ponto_id = 'p' AND apagado_em IS NULL").n, 4)
      assert.throws(() => E.acrescentarHistorico(db, visita, '../fora', 'x'), /ponto inválido/)
      assert.throws(() => E.acrescentarHistorico(db, visita, 'nao-existe', 'x'), /ponto não encontrado/)
    })
  })
})

// 26/12 (revisão Trama 1aa9): a repetição forçada por um gerador injetado só no teste (op.gerarId), sem depender
// da sorte do sorteio: o id repetido sorteia outro, e 8 repetições seguidas recusam sem gravar nada.
const ID_A = '20261105-090000-aaaa'
const ID_B = '20261105-090000-bbbb'
const gerador = (...ids) => { const fila = [...ids]; return () => fila.length > 1 ? fila.shift() : fila[0] }
const execucoesNoBanco = (db) => db.prepare("SELECT id, conteudo FROM documentos WHERE id LIKE 'actions/execucoes/%' AND apagado_em IS NULL").all()

test('execução: id repetido (determinístico) sorteia outro e a anterior fica intacta', () => {
  comCasa(({ banco, tela }) => {
    banco((db) => {
      const primeira = criarExecucao(db, { ...tela, gerarId: gerador(ID_A) }, { projeto: 'Omni', instrucao: 'demanda um' })
      assert.equal(primeira.id, ID_A)
      let segunda
      try {
        segunda = criarExecucao(db, { ...tela, gerarId: gerador(ID_A, ID_B) }, { projeto: 'Omni', instrucao: 'demanda dois' })
      } catch (e) {
        assert.fail(`o id repetido recusou a demanda em vez de sortear outro (${e.message})`)
      }
      assert.equal(segunda.id, ID_B, 'com o primeiro id já usado, a segunda nasce com o próximo sorteado')
      const docs = execucoesNoBanco(db)
      assert.equal(docs.length, 2, 'duas demandas, duas execuções')
      assert.equal(JSON.parse(docs.find((d) => d.id.endsWith(`${ID_A}.json`)).conteudo).instrucao, 'demanda um', 'a anterior não foi sobrescrita')
    })
  })
})

test('execução: 8 repetições seguidas recusam sem gravar nem duplicar, e a demanda nasce na tentativa seguinte', () => {
  comCasa(({ banco, tela }) => {
    banco((db) => {
      criarExecucao(db, { ...tela, gerarId: gerador(ID_A) }, { projeto: 'Omni', instrucao: 'demanda um' })
      let chamadas = 0
      const sempreA = () => { chamadas += 1; return ID_A }
      assert.throws(() => criarExecucao(db, { ...tela, gerarId: sempreA }, { projeto: 'Omni', instrucao: 'demanda dois' }), /execução já existe/,
        'esgotadas as tentativas, a criação recusa com o motivo estável')
      assert.equal(chamadas, 8, 'tentou exatamente 8 ids antes de desistir')
      const depois = execucoesNoBanco(db)
      assert.equal(depois.length, 1, 'a recusa não gravou execução nova')
      assert.equal(JSON.parse(depois[0].conteudo).instrucao, 'demanda um', 'nem sobrescreveu a existente')
      const refeita = criarExecucao(db, { ...tela, gerarId: gerador(ID_B) }, { projeto: 'Omni', instrucao: 'demanda dois' })
      assert.equal(refeita.id, ID_B, 'a mesma demanda, tentada de novo, nasce uma vez')
      assert.equal(execucoesNoBanco(db).filter((d) => JSON.parse(d.conteudo).instrucao === 'demanda dois').length, 1, 'sem duplicar a demanda')
    })
  })
})

// rodada de mutação de 06/11: tirar a trava "execução já existe" não derrubava nenhum teste. O id é o segundo
// + 2 bytes aleatórios, então no mesmo segundo o sufixo repete (aniversário: ~300 criações dão 50%; com 1000
// a chance de não repetir é e^-7,6 em 1000). Desde 26/12 o sufixo repetido não recusa mais a execução (a ponte
// importando a caixa no mesmo segundo perdia execução legítima, e o CI sorteava vermelho): sorteia outro.
// A trava que importa continua: o id repetido nunca sobrescreve a execução anterior.
test('execução: id repetido no mesmo segundo sorteia outro e nunca sobrescreve a anterior', () => {
  comCasa(({ banco, tela }) => {
    banco((db) => {
      const instrucao = new Map()
      for (let i = 0; i < 1000; i++) {
        let ex
        try {
          ex = criarExecucao(db, tela, { projeto: 'Omni', instrucao: `tarefa ${i}` })
        } catch (e) {
          assert.fail(`a criação ${i} no mesmo segundo foi recusada (${e.message}): sufixo repetido não pode derrubar execução legítima`)
        }
        assert.ok(!instrucao.has(ex.id), `id ${ex.id} repetido e a criação passou: a "${instrucao.get(ex.id)}" foi sobrescrita`)
        instrucao.set(ex.id, ex.instrucao)
      }
      assert.equal(instrucao.size, 1000, 'as 1000 execuções do mesmo segundo nasceram, cada uma com o seu id')
      for (const [id, texto] of instrucao) {
        const l = um(db, 'SELECT conteudo FROM documentos WHERE id = ? AND apagado_em IS NULL', `actions/execucoes/${id}.json`)
        assert.equal(JSON.parse(l.conteudo).instrucao, texto, `${id} mudou`)
      }
    })
  })
})
