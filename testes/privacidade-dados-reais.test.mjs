import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// Guarda de privacidade do repositório público: código e testes usam fixtures sintéticos; caminho local
// real e nome de sistema da empresa não entram nos arquivos versionados. Os termos vigiados ficam só como
// hash (sha256 truncado do termo normalizado), nunca em claro. Cada arquivo que ainda precisa de um termo
// está na lista EXCECOES com o motivo; exceção que não encontra mais o termo também falha, para a lista
// não guardar folga.

const RAIZ = dirname(dirname(fileURLToPath(import.meta.url)))

// Normalização: minúsculas, sem acento, tudo que não é [a-z0-9] vira um espaço. O termo é a sequência de
// 1 a 3 palavras dessa forma; `n` é quantas palavras ele tem e `primeira` é o hash da primeira palavra.
const TERMOS = Object.freeze([
  { id: 'local-01', n: 2, primeira: 'bd2b8a407c25757e310c791e', hash: 'e4390ca202c114cfaa20be9b' },
  { id: 'local-02', n: 1, primeira: 'ba048357f042cff89c6b9bc6', hash: 'ba048357f042cff89c6b9bc6' },
  { id: 'empresa-01', n: 1, primeira: '9b4ef3e5b7b4d1759cb8f880', hash: '9b4ef3e5b7b4d1759cb8f880' },
  { id: 'empresa-02', n: 1, primeira: 'a7be73ad25c48de694edd94b', hash: 'a7be73ad25c48de694edd94b' },
  { id: 'empresa-03', n: 1, primeira: '92811b045c373851391092a0', hash: '92811b045c373851391092a0' },
  { id: 'empresa-04', n: 1, primeira: '0c56150703592fd8f515967d', hash: '0c56150703592fd8f515967d' },
  { id: 'empresa-05', n: 1, primeira: '003706ffbb32964c67e81e40', hash: '003706ffbb32964c67e81e40' },
  { id: 'empresa-06', n: 1, primeira: 'ebeab670d3dc5965377f046b', hash: 'ebeab670d3dc5965377f046b' },
  { id: 'empresa-07', n: 1, primeira: '833b43e03588c1cea930c226', hash: '833b43e03588c1cea930c226' },
  { id: 'empresa-08', n: 1, primeira: '68faf1e2acb93ab42aa60d09', hash: '68faf1e2acb93ab42aa60d09' },
  { id: 'empresa-09', n: 2, primeira: '183ee0870433a102edb987ee', hash: '3d3301b91ba97b144d0250a7' },
  { id: 'empresa-10', n: 2, primeira: '183ee0870433a102edb987ee', hash: '77e41b68dee06afe29d5b7f9' },
  { id: 'empresa-11', n: 2, primeira: '183ee0870433a102edb987ee', hash: 'ef57724523e9f9d707003213' },
  { id: 'empresa-12', n: 3, primeira: '68519a9eca55c68c72658a2a', hash: '823c9e79f602354daf5d03f6' },
  { id: 'empresa-13', n: 3, primeira: 'eb3be230bbd2844b1f5d8f2e', hash: '2b19ee9043a20c92e460181d' },
  { id: 'empresa-14', n: 3, primeira: 'eb3be230bbd2844b1f5d8f2e', hash: '70a60fb4cbead8be27a9b8f0' },
  { id: 'empresa-15', n: 2, primeira: '183ee0870433a102edb987ee', hash: 'e494581e56dcb9c5286e49a8' },
  { id: 'empresa-16', n: 2, primeira: '183ee0870433a102edb987ee', hash: 'ea315c24ce49a0bc011e53fd' }
])

// Caminho de perfil do Windows (X:\Users\<nome>\ e a forma codificada das pastas de projeto, X--Users-<nome>-):
// só nomes sintéticos passam.
const PERFIL = /[a-z]:[\\/]+users[\\/]+([^\\/\s'"`<>$]+)/gi
const PERFIL_CODIFICADO = /\b[a-z]--users-([a-z0-9]+)-/gi
const NOMES_SINTETICOS = new Set(['x', 'alguem', 'usuario', 'pessoa'])

// Exceções (classe b, ou falso positivo marcado como tal): arquivo + termo + motivo. O que é runtime fica
// listado para decisão do dono, porque trocar o valor muda comportamento e não é correção de fixture.
const EXCECOES = Object.freeze([
  { arquivo: 'servicos/whatsapp/omni/ponte.mjs', termos: ['local-01', 'perfil', 'empresa-06'], motivo: 'runtime da ponte: pastas liberadas e exemplo do prompt; trocar muda o que a ponte lê (pendente de decisão do dono)' },
  { arquivo: 'servicos/whatsapp/omni/vigia-sessoes.mjs', termos: ['local-01', 'perfil-codificado', 'empresa-01', 'empresa-06'], motivo: 'runtime da vigia: pastas de sessão vigiadas; trocar muda o que é vigiado (pendente de decisão do dono)' },
  { arquivo: 'servicos/whatsapp/omni/transcrever-local.py', termos: ['empresa-04', 'empresa-07'], motivo: 'runtime da transcrição: vocabulário de nomes próprios que melhora o reconhecimento (pendente de decisão do dono)' },
  { arquivo: 'apps/omni-ilha/motor/provas/comum.js', termos: ['local-01', 'perfil'], motivo: 'script de prova da ilha: caminho fixo do ffmpeg; trocar muda o executável usado (pendente de decisão do dono)' },
  { arquivo: 'servicos/sentinel/cliente.mjs', termos: ['empresa-08', 'empresa-16'], motivo: 'endereço padrão do serviço integrado; configuração funcional, sobrescrevível por variável de ambiente' },
  { arquivo: 'servicos/sentinel/triagem.mjs', termos: ['empresa-12'], motivo: 'regra que barra endereço da rede interna na resposta automática; é a própria proteção' },
  { arquivo: 'testes/sentinel-checagem.test.mjs', termos: ['empresa-12'], motivo: 'exercita a regra da triagem que barra a rede interna; sem o endereço o teste não prova a regra' },
  { arquivo: 'runtime/actions/ponte/rick.mjs', termos: ['empresa-07'], motivo: 'classificador de pedido de produção; o nome do provedor é o gatilho da trava' },
  { arquivo: 'runtime/actions/visita.md', termos: ['empresa-07'], motivo: 'roteiro da visita: lista do que nunca se faz sozinho; o nome do provedor é a regra' },
  { arquivo: 'runtime/casa/pedido-execucao.mjs', termos: ['empresa-07'], motivo: 'texto do pedido montado: repete a regra de produção do dono; trocar muda a instrução entregue (pendente de decisão do dono)' },
  { arquivo: 'docs/superpowers/plans/2026-11-04-f1-casa-sqlite.md', termos: ['empresa-08'], motivo: 'doc operacional: conta de push usada no passo registrado' },
  { arquivo: 'docs/superpowers/plans/2026-11-05-f1-plano-2-documentos-md.md', termos: ['empresa-08'], motivo: 'doc operacional: conta de push usada no passo registrado' },
  { arquivo: 'docs/superpowers/plans/2026-11-05-f1-plano-3-estados-aprendizado-feedback.md', termos: ['empresa-08'], motivo: 'doc operacional: conta de push usada no passo registrado' },
  { arquivo: 'docs/superpowers/plans/2026-11-06-f1-plano-4-cofre.md', termos: ['empresa-08'], motivo: 'doc operacional: conta de push usada no passo registrado' },
  { arquivo: 'docs/superpowers/plans/2026-11-09-f2-plano-3-api-do-omni.md', termos: ['empresa-08'], motivo: 'doc operacional: conta de push usada no passo registrado' },
  { arquivo: 'docs/superpowers/plans/2026-12-09-f2-plano-6b-maquina.md', termos: ['empresa-08'], motivo: 'doc operacional: conta de push usada no passo registrado' },
  { arquivo: 'docs/historico/OMNI-ESPECIFICACAO-MESTRE-ORIGINAL-COM-INICIATIVAS-EXTERNAS.md', termos: ['empresa-01'], motivo: 'falso positivo: nome de ambiente do Overcore na especificação histórica, não o sistema da empresa' }
])

const hashDe = (texto) => createHash('sha256').update(texto).digest('hex').slice(0, 24)
const normalizar = (linha) => linha.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

function rastreados() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: RAIZ, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean)
}

function varrer(arquivos, lerArquivo, termos = TERMOS) {
  const memo = new Map()
  const hash = (texto) => {
    let h = memo.get(texto)
    if (h === undefined) { h = hashDe(texto); memo.set(texto, h) }
    return h
  }
  const primeiras = new Set(termos.map((t) => t.primeira))
  const achados = []
  for (const arquivo of arquivos) {
    const bruto = lerArquivo(arquivo)
    if (!bruto || bruto.includes(0)) continue
    bruto.toString('utf8').split('\n').forEach((linha, indice) => {
      const ids = new Set()
      // duas leituras: a linha como está e a linha sem os escapes \b \d \s \w de expressão regular
      for (const forma of [linha, linha.replace(/\\[bdsw]/gi, ' ')]) {
        const palavras = normalizar(forma).split(' ').filter(Boolean)
        for (let i = 0; i < palavras.length; i++) {
          if (!primeiras.has(hash(palavras[i]))) continue
          for (const termo of termos) {
            if (i + termo.n > palavras.length) continue
            if (hash(palavras.slice(i, i + termo.n).join(' ')) === termo.hash) ids.add(termo.id)
          }
        }
      }
      for (const m of linha.matchAll(PERFIL)) if (!NOMES_SINTETICOS.has(m[1].toLowerCase())) ids.add('perfil')
      for (const m of linha.matchAll(PERFIL_CODIFICADO)) if (!NOMES_SINTETICOS.has(m[1].toLowerCase())) ids.add('perfil-codificado')
      for (const id of ids) achados.push({ arquivo, linha: indice + 1, id })
    })
  }
  return achados
}

const ler = (arquivo) => { try { return readFileSync(join(RAIZ, arquivo)) } catch { return null } }

test('privacidade: nenhum caminho local real nem sistema da empresa fora das exceções justificadas', () => {
  const excecao = new Map(EXCECOES.map((e) => [e.arquivo, new Set(e.termos)]))
  const achados = varrer(rastreados(), ler)
  const fora = achados.filter((a) => !excecao.get(a.arquivo)?.has(a.id)).map((a) => `${a.arquivo}:${a.linha} ${a.id}`)
  assert.deepEqual(fora, [], `dado real em arquivo versionado (troque por sintético ou justifique em EXCECOES):\n${fora.join('\n')}`)
  const usados = new Set(achados.map((a) => `${a.arquivo} ${a.id}`))
  const folga = EXCECOES.flatMap((e) => e.termos.filter((id) => !usados.has(`${e.arquivo} ${id}`)).map((id) => `${e.arquivo} ${id}`))
  assert.deepEqual(folga, [], 'exceção que não acha mais o termo sai da lista')
})

test('privacidade: a varredura acha termo de 1 a 3 palavras em qualquer separador, dentro de regex, e o perfil real', () => {
  // Termos sintéticos montados aqui mesmo: a varredura é a mesma, só a lista muda.
  const termo = (id, texto) => ({ id, n: texto.split(' ').length, primeira: hashDe(texto.split(' ')[0]), hash: hashDe(texto) })
  const termos = [termo('s1', 'zulu'), termo('s2', 'kilo lima'), termo('s3', '10 0 2')]
  const linhas = {
    'a.txt': 'Zulu-Kilo.Lima em 10.0.2.15',
    'b.txt': 'const re = /\\bzulu\\b/i',
    'c.txt': 'kilozulu kilo e lima 10.0 e zúlu',
    'd.txt': 'C:\\Users\\usuario\\Documents e c--Users-x-Documents-Omni e C:/Users/Alguem/AppData',
    // montada em pedaços para a própria linha do teste não casar com a guarda quando ela varre este arquivo
    'e.txt': 'cwd: "C:\\\\' + 'Users\\\\outra.pessoa\\\\AppData" e { pasta: \'c--' + 'Users-outra-pessoa-Documents-x\' }',
    'f.bin': '\u0000zulu'
  }
  const achados = varrer(Object.keys(linhas), (a) => Buffer.from(linhas[a]), termos)
  assert.deepEqual(achados.map((a) => `${a.arquivo}:${a.linha} ${a.id}`).sort(), [
    'a.txt:1 s1', 'a.txt:1 s2', 'a.txt:1 s3',
    'b.txt:1 s1',
    'c.txt:1 s1',
    'e.txt:1 perfil', 'e.txt:1 perfil-codificado'
  ])
})

