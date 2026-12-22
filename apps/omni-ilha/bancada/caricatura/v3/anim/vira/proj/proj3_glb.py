# Leitura da malha do Hunyuan (.glb, o mesmo leitor numpy do malha/olhar-glb.py) e um rasterizador por amostras, sem
# dependência além de numpy: cada triângulo vira 7 pontos (cantos, meios das arestas, centro) e o z-buffer fica com o
# mais perto por pixel. Serve para o registro, a máscara de cada vista e a classificação cabelo / rosto.
import json, struct
import numpy as np

TIPOS = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}
COMPS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def le_glb(arq):
    dados = open(arq, 'rb').read()
    tam_json = struct.unpack_from('<I', dados, 12)[0]
    gltf = json.loads(dados[20:20 + tam_json])
    binario = dados[20 + tam_json + 8:]

    def acessor(i):
        a = gltf['accessors'][i]
        bv = gltf['bufferViews'][a['bufferView']]
        off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        n = a['count'] * COMPS[a['type']]
        return np.frombuffer(binario, TIPOS[a['componentType']], n, off).reshape(a['count'], -1)

    prim = gltf['meshes'][0]['primitives'][0]
    V = acessor(prim['attributes']['POSITION']).astype(np.float64)
    F = acessor(prim['indices']).reshape(-1, 3).astype(np.int64)
    return V, F


def bari(n):
    # grade baricêntrica de passo 1/n: (n+1)(n+2)/2 pontos
    return np.array([[i / n, j / n, (n - i - j) / n] for i in range(n + 1) for j in range(n + 1 - i)])


def rasteriza(u, v, z, F, res):
    # u, v em [0, 1) (v para baixo), z maior = mais perto. Devolve z-buffer (-9 = vazio) e o índice da face de cada pixel.
    # Cada triângulo é amostrado numa grade baricêntrica fina o bastante para o tamanho dele em pixels (sem furos: um furo
    # deixaria a superfície de trás aparecer)
    tu, tv = u[F] * res, v[F] * res
    lado = np.max([np.hypot(tu[:, a] - tu[:, b], tv[:, a] - tv[:, b]) for a, b in ((0, 1), (1, 2), (2, 0))], 0)
    nivel = np.clip(np.ceil(lado / 0.6), 1, 64).astype(int)
    fora = (tu.max(1) < 0) | (tu.min(1) >= res) | (tv.max(1) < 0) | (tv.min(1) >= res)
    nivel[fora] = 0
    Us, Ws, Zs, Is = [], [], [], []
    for n in np.unique(nivel[nivel > 0]):
        sel = np.nonzero(nivel == n)[0]
        sub = bari(int(n))
        Us.append((u[F[sel]] @ sub.T).ravel()); Ws.append((v[F[sel]] @ sub.T).ravel()); Zs.append((z[F[sel]] @ sub.T).ravel())
        Is.append(np.repeat(sel, len(sub)))
    U, W, Z, fid = np.concatenate(Us), np.concatenate(Ws), np.concatenate(Zs), np.concatenate(Is)
    ix = np.floor(U * res).astype(np.int64); iy = np.floor(W * res).astype(np.int64)
    ok = (ix >= 0) & (ix < res) & (iy >= 0) & (iy < res)
    pix = iy[ok] * res + ix[ok]; Z = Z[ok]; fid = fid[ok]
    o = np.lexsort((Z, pix))
    pix, Z, fid = pix[o], Z[o], fid[o]
    ult = np.r_[pix[1:] != pix[:-1], True]
    zb = np.full(res * res, -9.0); fb = np.full(res * res, -1, np.int64)
    zb[pix[ult]] = Z[ult]; fb[pix[ult]] = fid[ult]
    return zb.reshape(res, res), fb.reshape(res, res)


def normais_vertice(V, F):
    n = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    nv = np.zeros_like(V)
    for k in range(3):
        np.add.at(nv, F[:, k], n)
    return nv / (np.linalg.norm(nv, axis=1, keepdims=True) + 1e-12), n
