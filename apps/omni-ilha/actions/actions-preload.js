'use strict';
// A ponte da janela do Actions (22/12/2026: o Actions é módulo nativo do Omni e a tela mora na ilha).
// Tudo passa pelo canal actions:api do main, que só aceita rotas /v1/actions/* e as leva à casa com o token
// da ilha (escopo tela). O token nunca chega aqui. A volta é { status, corpo }; status 0 = o main ou a casa
// recusou antes de chegar ao Actions. Não fala com agente nenhum: o Oracle pode nem estar instalado.
const { contextBridge, ipcRenderer } = require('electron');

const chamar = (metodo, rota, corpo) => ipcRenderer.invoke('actions:api', { metodo, rota, corpo });
const trecho = (v) => encodeURIComponent(String(v));

// leitura: 200 → o objeto; com nulo404, 404 → null; o resto rejeita (como uma exceção no handler antigo)
async function ler(rota, nulo404 = false) {
  const r = await chamar('GET', rota, null);
  if (r && r.status === 200) return r.corpo;
  if (nulo404 && r && r.status === 404) return null;
  throw new Error((r && r.corpo && r.corpo.erro) || `falha ao ler ${rota}`);
}

// escrita: o { ok, dados } / { ok: false, erro } da API, a forma que a tela já entende
async function escrever(rota, corpo) {
  const r = await chamar('POST', rota, corpo);
  const c = r && r.corpo;
  if (c && typeof c.ok === 'boolean') return c;
  return { ok: false, erro: `resposta inesperada da API (status ${r ? r.status : '?'})` };
}

contextBridge.exposeInMainWorld('actions', {
  listar: () => ler('/v1/actions/pontos'),
  ler: (slug) => ler(`/v1/actions/pontos/${trecho(slug)}`, true),
  mesa: () => ler('/v1/actions/mesa'),
  // a aba Conversas (lote 10): a tela lê o retrato que a vigia gravou, e nunca o GitHub
  conversas: () => ler('/v1/actions/conversas'),
  veredito: (slug, dados) => escrever(`/v1/actions/pontos/${trecho(slug)}/veredito`, {
    tipo: String(dados?.tipo || ''), motivo: String(dados?.motivo || ''), projeto: String(dados?.projeto || ''), ate: String(dados?.ate || ''),
  }),
  visto: (slug) => escrever(`/v1/actions/pontos/${trecho(slug)}/visto`, {}),
  executar: (dados) => escrever('/v1/actions/execucoes', {
    slug: String(dados?.slug || ''), projeto: String(dados?.projeto || ''), instrucao: String(dados?.instrucao || ''),
  }),
  responder: (id, texto) => escrever(`/v1/actions/execucoes/${trecho(id)}/responder`, { texto: String(texto || '') }),
  reenviar: (id) => escrever(`/v1/actions/execucoes/${trecho(id)}/reenviar`, {}),
  execucaoVista: (id) => escrever(`/v1/actions/execucoes/${trecho(id)}/vista`, {}),
  // o ok dele a um pedido da ponte (resumo ou liberar conversa segurada): rota do escopo tela
  pedidoPonte: (id, ok) => escrever(`/v1/actions/resumos/${trecho(id)}/${ok ? 'ok' : 'recusar'}`, {}),
  aoTrocarAba: (cb) => { ipcRenderer.on('aba', (_e, aba) => cb(String(aba))); },
  item: (ref, acao) => escrever('/v1/actions/itens', {
    ref: { arquivo: String(ref?.arquivo || ''), linha: Number(ref?.linha), bruto: String(ref?.bruto || '') }, acao: String(acao),
  }),
});

