// A vigia da ponte do Rick, supervisionada pelo `servir` do Omni (módulo Actions nativo, 22/12/2026; veio do
// Oracle, src/executor/vigia-da-ponte.mjs, lote 2, item 6).
//
// Sobe com o `servir`, cai com ele, religa com backoff. Ela não liga nada sozinha: quem decide é a chave
// `ponte-vigia` da casa (nucleo.db), lida pelo servir. Desligada, `vigiaDaPonte` devolve null e nenhum
// processo nasce. A chave é explícita de propósito: a ponte fala com o GitHub de verdade.
//
// Cercas da casa, provadas em testes/actions-vigia-da-ponte.test.mjs:
// - só o filho que ela mesma criou é morto, pelo objeto do spawn (nunca por nome: `node` em massa, nunca);
// - o filho herda o ambiente MENOS os tokens que não são dele (o da ilha e o da tela): a ponte não pode
//   dar o ok de resumo nenhum, e o escopo `ponte` das rotas é a outra tranca (testes/actions-rotas.test.mjs);
// - o token do escopo ponte nasce no servir, aleatório, e só existe na memória dele e no env do filho;
// - a ACTIONS_API do filho é a porta que o `servir` REALMENTE abriu, não a que pediram (--porta 0);
// - nenhum token entra em log: o que sai do filho é relido linha a linha e vai cortado.
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export class ErroDaVigia extends Error {}

export const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'ponte.mjs')
// backoff: a primeira queda religa rápido, a enésima espera um minuto. Repo fora do ar não vira enxurrada.
export const ESPERAS_MS = [2_000, 5_000, 15_000, 30_000, 60_000]
// filho que viveu isto é filho saudável: a próxima queda volta ao começo da escada
export const SAUDAVEL_MS = 120_000
// da ordem de parar ao SIGKILL
export const GRACA_MS = 5_000
// o que o filho não recebe: token que não é do escopo dele (o da ilha, o da tela e os do Oracle de antes)
export const VARIAVEIS_FORA = ['ACTIONS_TOKEN_TELA', 'OMNI_API_TOKEN', 'ORACULO_TOKEN', 'ORACULO_TOKEN_TELA', 'ORACULO_API']

export function ambienteDoFilho(env, porta, token) {
  const fora = new Set(VARIAVEIS_FORA)
  const filho = {}
  for (const [chave, valor] of Object.entries(env)) if (!fora.has(chave) && valor !== undefined) filho[chave] = valor
  filho.ACTIONS_API = `http://127.0.0.1:${porta}/v1`
  filho.ACTIONS_TOKEN = token
  return filho
}

// as linhas do filho vão para o log do servir, cortadas e prefixadas: o log é do Omni, a voz é da ponte
const aparar = (texto) => String(texto).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)

export function vigiaDaPonte({
  ligada = false, token = '', env = process.env, porta, log = () => {}, criar = spawn,
  agenda = setTimeout, cancela = clearTimeout, agora = () => Date.now()
} = {}) {
  if (!ligada) return null
  // pediu a vigia sem o token dela: é erro, como a campainha sem o token do Omni. Meia-vigia não existe —
  // ela subiria para morrer em laço, e o `servir` ficaria de pé mentindo que a ponte está viva.
  if (!/^[\x21-\x7e]{8,512}$/.test(String(token ?? ''))) {
    throw new ErroDaVigia('a vigia da ponte precisa do token do escopo ponte')
  }
  if (!Number.isInteger(porta) || porta <= 0) throw new ErroDaVigia('a vigia da ponte precisa da porta que o servir abriu')

  let filho = null
  let prazo = null
  let passo = 0
  let subiuEm = 0
  let parada = null

  const subir = () => {
    prazo = null
    filho = criar(process.execPath, [SCRIPT, 'vigiar', '--ligar'], {
      env: ambienteDoFilho(env, porta, token),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    subiuEm = agora()
    for (const cano of [filho.stdout, filho.stderr]) {
      cano?.setEncoding?.('utf8')
      cano?.on?.('data', (d) => { for (const l of aparar(d)) log(`ponte: ${l.slice(0, 300)}`) })
    }
    filho.on('error', (e) => log(`ponte: a vigia não subiu (${e.code || e.name})`))
    filho.on('exit', (codigo, sinal) => {
      filho = null
      if (parada) return
      if (agora() - subiuEm >= SAUDAVEL_MS) passo = 0
      const espera = ESPERAS_MS[Math.min(passo, ESPERAS_MS.length - 1)]
      passo += 1
      log(`ponte: a vigia caiu (${sinal ? `sinal ${sinal}` : `código ${codigo}`}); religa em ${espera / 1000}s`)
      prazo = agenda(subir, espera)
      prazo?.unref?.()
    })
    log(`ponte: vigia de pé (pid ${filho.pid ?? '?'})`)
  }

  // a parada é a mesma do servir: ordem graciosa, SIGKILL se o filho não for embora, e nada religa depois
  const parar = () => (parada ??= new Promise((pronto) => {
    if (prazo) cancela(prazo)
    prazo = null
    if (!filho) return pronto()
    const alvo = filho
    const forca = agenda(() => alvo.kill('SIGKILL'), GRACA_MS)
    forca?.unref?.()
    alvo.once('exit', () => { cancela(forca); pronto() })
    alvo.kill()
  }))

  subir()
  return { parar, pid: () => filho?.pid ?? null, passo: () => passo }
}
