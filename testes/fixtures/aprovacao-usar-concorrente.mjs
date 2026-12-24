// Prova do EN2.1 (sétimo juiz): um `usar` em processo próprio, com o serviço falso (a lista de
// mensagens vem de um arquivo do teste). APPDATA e OMNI_HOME chegam pelo ambiente do teste, em pastas
// temporárias; nada fala com o serviço real. Largada: avisa "pronto" no stderr e só consome depois que o
// teste escreve no stdin, para os dois processos disputarem o registro ao mesmo tempo.
import { readFileSync } from 'node:fs'

const [waId, commit, comando, arquivoMensagens, visita, casa] = process.argv.slice(2)
const { consumir } = await import(new URL('../../servicos/whatsapp/omni/aprovacoes.mjs', import.meta.url))
const mensagens = JSON.parse(readFileSync(arquivoMensagens, 'utf8'))

process.stderr.write('pronto\n')
await new Promise((resolve) => process.stdin.once('data', resolve))
process.stdin.destroy()
const r = await consumir(waId, { commit, comando }, { mensagens, casa, visita })
process.stdout.write(JSON.stringify(r))
