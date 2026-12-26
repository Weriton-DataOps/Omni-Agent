// EN5.4 (04·M24) · Classificação dos objetivos da memória, pura e sem migrar (a migração espera o 05,
// EN5.5). Cada memória de tipo objective sai uma vez só, numa de três classes, com a evidência:
// - estado-vivo: uma missão do 05 a referencia pelo ID da memória (payload.memoryId, objectiveMemoryId ou
//   memoryIds). A cópia na memória é duplicidade e fica proposta para sair depois do 05, nunca agora;
// - meta-duravel: declaração do dono (pedido explícito, declaração ou atualização dele) e nenhuma missão;
// - pendente-decisao-do-dono: o resto. Texto idêntico ao objetivo de uma missão não decide sozinho
//   (seria fusão por texto): vira sugestão de estado-vivo para o dono confirmar.
// Nada é copiado: a saída é um plano, não uma escrita.
export const CONTRATO_CLASSIFICACAO_OBJETIVOS = 'omni-memoria-objetivos-v1'
const DECLARACAO_DO_DONO = new Set(['explicit-request', 'owner-declaration', 'explicit-owner-update', 'explicit-owner-restore'])

function normalizar(texto) {
  return String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

function referencias(missao) {
  const payload = missao?.payload && typeof missao.payload === 'object' ? missao.payload : {}
  return new Set([payload.memoryId, payload.objectiveMemoryId, ...(Array.isArray(payload.memoryIds) ? payload.memoryIds : [])]
    .filter((id) => typeof id === 'string' && id))
}

/** memorias: registros ativos (confirmed + candidates); missoes: [{ id, objective, payload }]. */
export function classificarObjetivos(memorias = [], missoes = []) {
  const objetivos = memorias.filter((item) => item?.type === 'objective')
  const itens = objetivos.map((objetivo) => {
    const ligadas = missoes.filter((missao) => referencias(missao).has(objetivo.id)).map((missao) => missao.id).sort()
    if (ligadas.length) {
      return {
        id: objetivo.id,
        classe: 'estado-vivo',
        evidencia: { via: 'referencia-da-missao', missoes: ligadas },
        copiaEmDuplicidade: true,
        acao: 'retirar-da-memoria-depois-do-05'
      }
    }
    const declarada = (objetivo.evidence ?? []).find((evidencia) => DECLARACAO_DO_DONO.has(evidencia?.kind))
    if (declarada) {
      return { id: objetivo.id, classe: 'meta-duravel', evidencia: { via: 'declaracao-do-dono', kind: declarada.kind }, copiaEmDuplicidade: false, acao: 'manter' }
    }
    const mesmoTexto = missoes.filter((missao) => normalizar(missao.objective) && normalizar(missao.objective) === normalizar(objetivo.text)).map((missao) => missao.id).sort()
    return {
      id: objetivo.id,
      classe: 'pendente-decisao-do-dono',
      evidencia: mesmoTexto.length ? { via: 'texto-identico', missoes: mesmoTexto, sugestao: 'estado-vivo' } : { via: 'sem-evidencia' },
      copiaEmDuplicidade: false,
      acao: 'perguntar-ao-dono'
    }
  })
  const contagens = itens.reduce((acc, item) => ({ ...acc, [item.classe]: (acc[item.classe] ?? 0) + 1 }), {})
  return { contract: CONTRATO_CLASSIFICACAO_OBJETIVOS, migracao: 'nenhuma-antes-do-05', total: itens.length, contagens, itens }
}
