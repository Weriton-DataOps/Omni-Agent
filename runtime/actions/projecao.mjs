// Projeção do Actions: banco → Documents\Actions, com reconciliação por arquivo. Desenho §2.2;
// plano B3. O motor (as cinco situações) está em banco/reconciliar.mjs; aqui fica só a fonte.
import { reconciliar } from './reconciliar.mjs'
import { caminhoDoDocumento, documentosNoDisco, processarDocumento } from './importar.mjs'

export function fonteActions(raiz) {
  return {
    prefixo: 'actions/',
    noDisco: () => documentosNoDisco(raiz),
    caminho: (id) => caminhoDoDocumento(raiz, id),
    entrada: (id) => ({ id, caminho: caminhoDoDocumento(raiz, id), ...tipoPeloId(id) }),
    processar: (db, d, opc) => processarDocumento(db, d, { raiz, ...opc })
  }
}

export function reconciliarActions(db, { raiz, ...opc }) {
  return reconciliar(db, fonteActions(raiz), opc)
}

function tipoPeloId(id) {
  const [, pasta, nome] = id.split('/')
  if (pasta === 'projetos.md') return { formato: 'md', tipo: 'projetos', nome: 'projetos.md' }
  const tipo = { pontos: 'ponto', visitas: 'visita', execucoes: 'execucao' }[pasta]
  return { formato: pasta === 'execucoes' ? 'json' : 'md', tipo, nome }
}
