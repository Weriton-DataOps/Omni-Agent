'use strict';

// O Actions visto da ilha (22/12/2026). O Actions é módulo nativo do Omni: a ilha fala com ele direto na
// casa, pelas rotas /v1/actions/* da API do Omni, com o token da ilha (que a casa lê como escopo `tela`).
// Não passa por agente nenhum, então o Oracle pode estar ausente, parado ou desinstalado sem mudar nada aqui.
//
// O porteiro do IPC actions:api: só rotas do Actions, só os métodos que a tela usa, corpo objeto e pequeno.
// A volta é sempre { status, corpo }; status 0 quer dizer que nada chegou ao Actions (recusa aqui ou casa
// fora do ar, com o motivo no corpo).

const METODOS = new Set(['GET', 'POST', 'PATCH']);
const ROTA = /^\/v1\/actions\/[\x21-\x7e]{1,2000}$/;
const LIMITE_CORPO = 60 * 1024;

const recusa = (erro) => ({ status: 0, corpo: { ok: false, erro } });

function validar(entrada) {
  if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return 'o pedido precisa ser um objeto';
  if (!METODOS.has(entrada.metodo)) return 'método não aceito';
  const rota = entrada.rota;
  if (typeof rota !== 'string' || !ROTA.test(rota)) return 'esta janela só fala com o Actions';
  // nada de subir de pasta nem de barra dobrada: a rota é do Actions do começo ao fim
  const caminho = rota.split('?')[0];
  if (caminho.includes('//') || caminho.includes('\\') || caminho.split('/').some((p) => p === '..' || p === '.')) return 'rota fora do formato';
  const corpo = entrada.corpo;
  if (corpo === null || corpo === undefined) return null;
  if (typeof corpo !== 'object' || Array.isArray(corpo)) return 'o corpo precisa ser um objeto JSON';
  let texto;
  try { texto = JSON.stringify(corpo); } catch { return 'o corpo não vira JSON'; }
  if (Buffer.byteLength(texto) > LIMITE_CORPO) return `corpo acima de ${LIMITE_CORPO} bytes`;
  return null;
}

function criarActionsApi({ chamar }) {
  async function pedir(entrada) {
    const problema = validar(entrada);
    if (problema) return recusa(problema);
    const corpo = entrada.corpo === null || entrada.corpo === undefined ? undefined : entrada.corpo;
    let r;
    try {
      r = await chamar(entrada.metodo, entrada.rota, corpo);
    } catch {
      return recusa('a casa falhou ao atender o Actions');
    }
    if (!r || !Number.isInteger(r.status)) return recusa('a casa respondeu fora do formato');
    return { status: r.status, corpo: r.corpo ?? null };
  }

  // O card: o resumo do depósito, ou { ok: false, erro } com o motivo (casa fora do ar, banco travado).
  // Nunca { ausente: true }: o Actions vem com o Omni, não há o que instalar.
  async function resumo() {
    const r = await pedir({ metodo: 'GET', rota: '/v1/actions/resumo' });
    if (r.status === 200 && r.corpo && typeof r.corpo === 'object' && !Array.isArray(r.corpo)) return r.corpo;
    const erro = r.corpo && typeof r.corpo.erro === 'string' && r.corpo.erro.trim();
    return { ok: false, erro: erro || 'o Actions não respondeu' };
  }

  return { pedir, resumo };
}

module.exports = { criarActionsApi, LIMITE_CORPO };
