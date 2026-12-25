// EN4.3 (r35; V20): readback por raiz dos artefatos de guarda. Tudo em pastas temporárias: o home é
// falso e o guardião global falso tem conteúdo inventado e neutro. Nada aqui lê a máquina real.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import * as guardiao from '../runtime/guardiao.mjs'
import {
  CAMINHO_GUARDIAO_GLOBAL,
  lerReadbackGuardiao,
  raizesDoGuardiao,
  resumirReadbackGuardiao
} from '../runtime/readback-guardiao.mjs'

const RAIZ_REPO = fileURLToPath(new URL('..', import.meta.url))
const GLOBAL_FAKE = '// fake\n// marcador-neutro-global-7f3a\n'
const VERSIONADO_FAKE = "export const VERSAO_GUARDIAO = '9.9.9'\n// fake marcador-neutro-versionado-b41c\n"
const TRAVA_FAKE = '// fake marcador-neutro-trava-c92e\n'
const MARCADORES = ['marcador-neutro-global-7f3a', 'marcador-neutro-versionado-b41c', 'marcador-neutro-trava-c92e', 'marcador-neutro-outra-d05f']
const CHAVES_DO_ITEM = ['caminho', 'existe', 'id', 'raiz', 'sha256', 'tamanho', 'versao']
const SHA = 'e'.repeat(40)

const sha256 = (texto) => createHash('sha256').update(Buffer.from(texto, 'utf8')).digest('hex')

async function gravar(caminho, conteudo) {
  if (conteudo === null) return
  await mkdir(join(caminho, '..'), { recursive: true })
  await writeFile(caminho, conteudo, 'utf8')
}

/** Quatro raízes falsas. `null` deixa o arquivo ausente. */
async function montar(t, {
  global = GLOBAL_FAKE,
  versionado = VERSIONADO_FAKE,
  travaCheckout = TRAVA_FAKE,
  travaInstalada = TRAVA_FAKE,
  guardiaoCache = VERSIONADO_FAKE,
  travaCache = TRAVA_FAKE
} = {}) {
  const base = await mkdtemp(join(tmpdir(), 'omni-readback-guardiao-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const raizes = {
    home: join(base, 'home'),
    checkout: join(base, 'checkout'),
    raizInstalada: join(base, 'instalacao', 'versoes', SHA),
    raizCache: join(base, 'cache', 'omni', '0.0.0')
  }
  await gravar(join(raizes.home, ...CAMINHO_GUARDIAO_GLOBAL), global)
  await gravar(join(raizes.raizInstalada, 'runtime', 'guardiao.mjs'), versionado)
  await gravar(join(raizes.checkout, 'scripts', 'omni-trava-guarda.mjs'), travaCheckout)
  await gravar(join(raizes.raizInstalada, 'scripts', 'omni-trava-guarda.mjs'), travaInstalada)
  await gravar(join(raizes.raizCache, 'runtime', 'guardiao.mjs'), guardiaoCache)
  await gravar(join(raizes.raizCache, 'scripts', 'omni-trava-guarda.mjs'), travaCache)
  return { base, raizes }
}

const item = (resultado, id, raiz) => resultado.itens?.find((i) => i.id === id && i.raiz === raiz)

async function fotoDaArvore(raiz) {
  const foto = []
  async function andar(pasta) {
    for (const e of await readdir(pasta, { withFileTypes: true })) {
      const caminho = join(pasta, e.name)
      if (e.isDirectory()) { foto.push(`d ${relative(raiz, caminho)}`); await andar(caminho) }
      else {
        const s = await stat(caminho)
        foto.push(`f ${relative(raiz, caminho)} ${s.size} ${s.mtimeMs} ${sha256((await readFile(caminho)).toString('latin1'))}`)
      }
    }
  }
  await andar(raiz)
  return foto.sort()
}

test('readback por raiz acusa o guardião divergente do runtime/guardiao.mjs', async (t) => {
  const { raizes } = await montar(t)
  const r = await lerReadbackGuardiao(raizes)
  assert.equal(r.estado, 'divergente')
  assert.deepEqual(r.divergencias, ['guardiao-global-x-versionado-instalado'])
  assert.deepEqual(r.troca, { classe: 'D', dono: 'proprietario', automatica: false })
  const global = item(r, 'guardiao-global', 'global')
  assert.deepEqual(global, {
    id: 'guardiao-global', raiz: 'global', caminho: join(raizes.home, ...CAMINHO_GUARDIAO_GLOBAL),
    existe: true, tamanho: Buffer.byteLength(GLOBAL_FAKE), sha256: sha256(GLOBAL_FAKE), versao: null
  })
  const versionado = item(r, 'guardiao-versionado', 'instalada')
  assert.equal(versionado.sha256, sha256(VERSIONADO_FAKE))
  assert.equal(versionado.versao, '9.9.9')
  assert.equal(item(r, 'trava-guarda', 'checkout').sha256, item(r, 'trava-guarda', 'instalada').sha256)
  assert.equal(item(r, 'guardiao-versionado', 'cache').sha256, versionado.sha256)
  assert.deepEqual(r.avisos, [])
})

test('readback por raiz: guardião global igual ao versionado fica igual e ativo', async (t) => {
  const { raizes } = await montar(t, { global: VERSIONADO_FAKE })
  const r = await lerReadbackGuardiao(raizes)
  assert.equal(r.estado, 'igual')
  assert.deepEqual(r.divergencias, [])
  assert.equal(r.preparado, true)
  assert.equal(r.ativo, true)
  assert.equal(r.trocaBloqueada, null)
})

test('readback por raiz acusa a trava-guarda do checkout e o cache divergentes da raiz instalada', async (t) => {
  const outra = '// fake marcador-neutro-outra-d05f\n'
  const { raizes } = await montar(t, { global: VERSIONADO_FAKE, travaCheckout: outra, guardiaoCache: outra, travaCache: null })
  const r = await lerReadbackGuardiao(raizes)
  assert.equal(r.estado, 'divergente')
  assert.deepEqual(r.divergencias, [
    'trava-guarda-checkout-x-instalada',
    'cache-x-instalada:guardiao-versionado',
    'cache-x-instalada:trava-guarda'
  ])
  assert.equal(item(r, 'trava-guarda', 'cache').existe, false)
  assert.equal(item(r, 'trava-guarda', 'cache').sha256, null)
  // Checkout ausente também é divergência: a trava lida de lá não existe.
  const semCheckout = await lerReadbackGuardiao({ ...raizes, checkout: join(raizes.home, 'nao-existe') })
  assert.ok(semCheckout.divergencias.includes('trava-guarda-checkout-x-instalada'))
})

test('versão nova só preparada: preparado sem ativo, troca bloqueada e o guardião global byte a byte igual', async (t) => {
  const { raizes } = await montar(t)
  const caminhoGlobal = join(raizes.home, ...CAMINHO_GUARDIAO_GLOBAL)
  const antes = await fotoDaArvore(raizes.home)
  const bytesAntes = await readFile(caminhoGlobal)
  const r = await lerReadbackGuardiao(raizes)
  assert.equal(r.preparado, true)
  assert.equal(r.ativo, false)
  assert.equal(r.versaoPreparada, '9.9.9')
  assert.equal(r.trocaBloqueada, 'equivalencia-nao-provada')
  assert.equal(r.troca.automatica, false)
  assert.deepEqual(await readFile(caminhoGlobal), bytesAntes, 'o guardião global fica byte a byte igual')
  assert.deepEqual(await fotoDaArvore(raizes.home), antes, 'nada muda debaixo do home (nem .claude)')
  // Sem guardião global, a versão segue só preparada.
  await rm(caminhoGlobal)
  const semGlobal = await lerReadbackGuardiao(raizes)
  assert.equal(semGlobal.preparado, true)
  assert.equal(semGlobal.ativo, false)
  assert.equal(semGlobal.trocaBloqueada, 'equivalencia-nao-provada')
  // Sem carimbo na raiz instalada não há versão preparada.
  const { raizes: semCarimbo } = await montar(t, { versionado: '// fake sem carimbo\n' })
  const r2 = await lerReadbackGuardiao(semCarimbo)
  assert.equal(r2.preparado, false)
  assert.equal(r2.versaoPreparada, null)
})

test('nenhum caminho de código troca o guardião global nem edita settings.json', async () => {
  const fonte = await readFile(join(RAIZ_REPO, 'runtime', 'readback-guardiao.mjs'), 'utf8')
  assert.doesNotMatch(fonte, /\b(writeFile|appendFile|copyFile|rename|unlink|rmdir|mkdir|createWriteStream|symlink|truncate|cp|rm)(Sync)?\s*\(/,
    'o módulo do readback não tem chamada de escrita')
  assert.doesNotMatch(fonte, /settings(\.local)?\.json/, 'o readback nem nomeia o settings.json')
  // Só o readback nomeia o guardião global; nenhum outro código do runtime ou dos scripts o toca.
  const quem = []
  async function varrer(pasta) {
    for (const e of await readdir(pasta, { withFileTypes: true })) {
      const caminho = join(pasta, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'postgresql-5433') await varrer(caminho) }
      else if (/\.(mjs|cjs|js|ps1)$/.test(e.name) && /omni-guardiao/.test(await readFile(caminho, 'utf8'))) quem.push(relative(RAIZ_REPO, caminho).replace(/\\/g, '/'))
    }
  }
  for (const pasta of ['runtime', 'scripts', 'adaptadores', 'hooks']) await varrer(join(RAIZ_REPO, pasta))
  assert.deepEqual(quem, ['runtime/readback-guardiao.mjs'])
})

test('readback que falha degrada para aviso, nunca troca o guardião sozinho', async (t) => {
  const { raizes } = await montar(t)
  const caminhoGlobal = join(raizes.home, ...CAMINHO_GUARDIAO_GLOBAL)
  const bytesAntes = await readFile(caminhoGlobal)
  const negado = Object.assign(new Error('negado'), { code: 'EACCES' })
  const lerArquivo = async (caminho, ...resto) => {
    if (caminho === caminhoGlobal) throw negado
    return readFile(caminho, ...resto)
  }
  // Exceção que escapa vira resultado observável: a asserção é que nada lançou.
  const semLancar = (promessa) => Promise.resolve().then(() => promessa).catch((erro) => ({ lancou: erro?.code ?? erro?.name ?? 'erro' }))
  const r = await semLancar(lerReadbackGuardiao(raizes, { lerArquivo }))
  assert.equal(r.lancou, undefined, 'erro de leitura nunca lança')
  assert.equal(r.estado, 'aviso')
  assert.deepEqual(r.avisos, [{ item: 'guardiao-global', raiz: 'global', codigo: 'EACCES' }])
  assert.equal(r.ativo, false, 'sem leitura não há prova de ativo')
  assert.equal(r.trocaBloqueada, 'equivalencia-nao-provada')
  assert.deepEqual(r.troca, { classe: 'D', dono: 'proprietario', automatica: false })
  assert.equal(item(r, 'guardiao-global', 'global').sha256, null)
  // Leitor que lança de forma síncrona, raiz desconhecida e entrada lixo: aviso, nunca exceção.
  const sincrono = await semLancar(lerReadbackGuardiao(raizes, { lerArquivo: () => { throw new TypeError('quebrou') } }))
  assert.equal(sincrono.lancou, undefined, 'leitor que lança de forma síncrona não derruba o readback')
  assert.equal(sincrono.estado, 'aviso')
  const semInstalada = await lerReadbackGuardiao({ ...raizes, raizInstalada: null })
  assert.equal(semInstalada.estado, 'aviso')
  assert.ok(semInstalada.avisos.some((a) => a.raiz === 'instalada' && a.codigo === 'raiz-desconhecida'))
  for (const lixo of [undefined, null, 42, { home: 7 }]) {
    const x = await lerReadbackGuardiao(lixo)
    assert.equal(x.estado, 'aviso')
    assert.deepEqual(x.troca, { classe: 'D', dono: 'proprietario', automatica: false })
  }
  assert.deepEqual(await readFile(caminhoGlobal), bytesAntes)
})

test('readback nunca devolve nem copia o conteúdo dos artefatos', async (t) => {
  const outra = '// fake marcador-neutro-outra-d05f\n'
  const { base, raizes } = await montar(t, { travaCheckout: outra })
  const antes = await fotoDaArvore(base)
  const r = await lerReadbackGuardiao(raizes)
  const texto = JSON.stringify(r)
  for (const marcador of MARCADORES) assert.equal(texto.includes(marcador), false, `conteúdo vazou: ${marcador}`)
  assert.equal(Array.isArray(r.itens) && r.itens.length, 6, 'um item por artefato e raiz')
  for (const i of r.itens) assert.deepEqual(Object.keys(i).sort(), CHAVES_DO_ITEM)
  assert.deepEqual(await fotoDaArvore(base), antes, 'nada foi copiado nem gravado em nenhuma raiz')
})

test('leitura por sessão: um arquivo por artefato e raiz; cache igual à instalada não relê', async (t) => {
  const { raizes } = await montar(t)
  const lidos = []
  const lerArquivo = (caminho, ...resto) => { lidos.push(caminho); return readFile(caminho, ...resto) }
  await lerReadbackGuardiao(raizes, { lerArquivo })
  assert.equal(lidos.length, 6)
  assert.equal(new Set(lidos).size, 6)
  lidos.length = 0
  const r = await lerReadbackGuardiao({ ...raizes, raizCache: raizes.raizInstalada }, { lerArquivo })
  assert.equal(lidos.length, 4, 'cache que é a própria raiz instalada não gasta leitura')
  assert.equal(r.cacheEhInstalada, true)
  assert.equal(r.itens.some((i) => i.raiz === 'cache'), false)
})

test('runtime/guardiao.mjs carrega o carimbo de versão lido pelo readback', async () => {
  assert.match(guardiao.VERSAO_GUARDIAO, /^\d+\.\d+\.\d+$/)
  const r = await lerReadbackGuardiao({ home: null, checkout: null, raizInstalada: RAIZ_REPO, raizCache: RAIZ_REPO })
  const versionado = item(r, 'guardiao-versionado', 'instalada')
  assert.equal(versionado.versao, guardiao.VERSAO_GUARDIAO)
  assert.equal(versionado.sha256, createHash('sha256').update(await readFile(join(RAIZ_REPO, 'runtime', 'guardiao.mjs'))).digest('hex'))
  assert.equal(r.preparado, true)
})

test('raízes do guardião vêm só do env e da raiz carregada', () => {
  const env = { USERPROFILE: 'C:\\h', OMNI_INSTALACAO: 'C:\\inst' }
  const compat = { identidade: { versao: '1.2.3', sha: SHA } }
  assert.deepEqual(raizesDoGuardiao(env, 'C:\\cache\\omni', compat), {
    home: 'C:\\h', checkout: join('C:\\h', 'Documents', 'Omni'),
    raizInstalada: join('C:\\inst', 'versoes', SHA), raizCache: 'C:\\cache\\omni'
  })
  assert.equal(raizesDoGuardiao({ ...env, OMNI_CHECKOUT: 'D:\\repo' }, 'C:\\c', compat).checkout, 'D:\\repo')
  assert.equal(raizesDoGuardiao(env, 'C:\\c', { atual: { sha: SHA } }).raizInstalada, join('C:\\inst', 'versoes', SHA))
  assert.deepEqual(raizesDoGuardiao({}, 'C:\\c', null), { home: null, checkout: null, raizInstalada: null, raizCache: 'C:\\c' })
  assert.equal(raizesDoGuardiao(env, 'C:\\c', { identidade: { sha: '../fora' } }).raizInstalada, null, 'sha fora do formato não vira caminho')
})

test('resumo do readback cabe numa linha e diz quem troca', async (t) => {
  const { raizes } = await montar(t)
  const linha = resumirReadbackGuardiao(await lerReadbackGuardiao(raizes))
  assert.doesNotMatch(linha, /\n/)
  assert.match(linha, /^guardião: divergente/)
  assert.match(linha, /preparado 9\.9\.9/)
  assert.match(linha, /ativo: não/)
  assert.match(linha, /equivalencia-nao-provada/)
  assert.match(linha, /só o dono troca/)
  assert.match(resumirReadbackGuardiao(undefined), /^guardião: sem readback/)
})
