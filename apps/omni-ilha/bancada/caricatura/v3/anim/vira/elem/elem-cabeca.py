# Cabeça do Omni por geometria analítica (nada de malha de IA):
#   sólido por linhas: em cada altura y, uma seção superelíptica com meia-largura w(y) (contorno de frente do b2-rosto),
#   profundidade da frente Zf(y) e da nuca Zb(y) (perfil medido nas vistas-b 5 e 1), plano da borda do rosto Ze(y).
#   orelhas = folhas (lente) pequenas, coladas, com ponta discreta.
# Coordenadas = as da arte de frente: x direita, y para baixo, em [0,1] da arte 1024; z para quem olha. Eixo do giro x = CX0, z = 0.
# Saída: elem-cabeca.json (malha empacotada em base64 + tabela da linha do cabelo) e elem-zfrente.npy (z da frente em yaw 0, por pixel)
# Uso: python -E -P elem-cabeca.py <pasta_anim> <pasta_elem>
import sys, os, json, base64
import cv2
import numpy as np

anim, elem = sys.argv[1], sys.argv[2]
ros = cv2.imread(os.path.join(anim, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED)
A = ros[..., 3] > 127
H = A.shape[0]
CX0 = 0.5045

# ---------- contorno de frente por linha (px), orelhas tiradas por ajuste suave ----------
lin = {}
for y in range(H):
    xs = np.nonzero(A[y])[0]
    if len(xs):
        lin[y] = (xs.min(), xs.max())
ys_ok = [y for y in lin if (470 <= y <= 555) or (725 <= y <= 800)]
c0 = np.polyfit(ys_ok, [lin[y][0] for y in ys_ok], 3)
c1 = np.polyfit(ys_ok, [lin[y][1] for y in ys_ok], 3)


def borda_bruta(y):
    if 556 <= y <= 724:
        return np.polyval(c0, y), np.polyval(c1, y)
    return lin[int(y)]


# contorno suavizado na vertical: o recorte por linha de pixel tem degrau de 1 px, e de lado (yaw 90) o aro do rosto
# amplifica esse degrau em serrilha; aqui vira curva contínua, interpolada em y fracionário
_ly = np.arange(min(lin), max(lin) + 1)
_lb = np.array([borda_bruta(y) for y in _ly], np.float64)
_nu = np.exp(-0.5 * (np.arange(-8, 9) / 2.2) ** 2)
_nu /= _nu.sum()
_lb = np.stack([np.convolve(np.pad(_lb[:, k], 8, mode='edge'), _nu, mode='valid') for k in range(2)], 1)


def borda(y):  # (x0, x1) em px na linha y (px), sem orelha
    return float(np.interp(y, _ly, _lb[:, 0])), float(np.interp(y, _ly, _lb[:, 1]))


Y_TOPO_ROSTO = 525.0   # acima disto a seção vira cúpula (crânio escondido no cabelo)
Y_CUPULA = 292.0       # topo da cúpula
Y_QUEIXO = max(lin) + 0.5

# perfil (px na arte; z relativo ao eixo): linhas do b2 -> (frente, borda do rosto)
PERF_Y = np.array([457, 510, 600, 667, 719, 772, 824, 876, Y_QUEIXO])
PERF_F = np.array([218, 228, 229, 228, 221, 205, 188, 171, 151.0])
PERF_E = np.array([36, 33, 33, 33, 33, 36, 63, 103, 147.0])
# fundo do crânio atrás do plano da borda (px)
NUCA_Y = np.array([457, 640, 700, 760, 800, 840, 876, Y_QUEIXO])
NUCA_B = np.array([205, 205, 185, 140, 100, 60, 28, 0.0])


def secao(ypx):
    """(c, w, Ze, Zf, Zb) em unidades da arte para a linha ypx (px)."""
    if ypx >= Y_TOPO_ROSTO:
        x0, x1 = borda(min(ypx, Y_QUEIXO - 0.5))
        c, w = (x0 + x1) / 2, (x1 - x0) / 2 + 0.5
        if ypx > Y_QUEIXO - 3:
            w = w * max(0.0, (Y_QUEIXO - ypx) / 3.0)
        f = 1.0
    else:
        x0, x1 = borda(Y_TOPO_ROSTO)
        c, w0 = (x0 + x1) / 2, (x1 - x0) / 2 + 0.5
        u = (Y_TOPO_ROSTO - ypx) / (Y_TOPO_ROSTO - Y_CUPULA)
        f = np.sqrt(max(0.0, 1 - u * u))
        w = w0 * f
    yy = max(ypx, 457)
    fr = np.interp(yy, PERF_Y, PERF_F)
    ze = np.interp(yy, PERF_Y, PERF_E)
    zb = np.interp(yy, NUCA_Y, NUCA_B)
    zf = (fr - ze) * (f ** 0.7 if ypx < Y_TOPO_ROSTO else 1.0)
    zb = zb * (f ** 0.7)
    return c / H, w / H, ze / H, zf / H, zb / H


def sgnp(v, e):
    return np.sign(v) * np.abs(v) ** e


NR, NC = 220, 256
PF, PB = 2.3, 2.0
ys = np.linspace(Y_CUPULA, Y_QUEIXO, NR)
# mais linhas perto do queixo e da cúpula (curvas fortes): reparametriza
t = np.linspace(0, 1, NR)
ys = Y_CUPULA + (Y_QUEIXO - Y_CUPULA) * (t - 0.06 * np.sin(2 * np.pi * t) / (2 * np.pi) * 6 * 0.25)
ths = np.arange(NC) / NC * 2 * np.pi
P = np.zeros((NR, NC, 3))
CO = np.zeros((NR, NC))
for i, ypx in enumerate(ys):
    c, w, ze, zf, zb = secao(ypx)
    s, co = np.sin(ths), np.cos(ths)
    frente = co >= 0
    x = c + w * np.where(frente, sgnp(s, 2 / PF), sgnp(s, 2 / PB))
    z = np.where(frente, ze + zf * np.abs(co) ** (2 / PF), ze - zb * np.abs(co) ** (2 / PB))
    P[i, :, 0], P[i, :, 1], P[i, :, 2] = x, ypx / H, z
    CO[i] = co
P[:, :, 0] -= 0.0  # (x já nas coordenadas da arte)

# normais pela grade (giro fechado em θ)
dth = np.roll(P, -1, axis=1) - np.roll(P, 1, axis=1)
dy = np.zeros_like(P)
dy[1:-1] = P[2:] - P[:-2]
dy[0] = P[1] - P[0]
dy[-1] = P[-1] - P[-2]
N = np.cross(dy, dth)
# orienta para fora (do eixo do sólido para o ponto)
cen = np.stack([np.array([secao(y)[0] for y in ys])[:, None].repeat(NC, 1), (ys / H)[:, None].repeat(NC, 1),
                np.array([secao(y)[2] for y in ys])[:, None].repeat(NC, 1)], -1)
fora = P - cen
sinal = np.sign(np.sum(N * fora, -1, keepdims=True))
sinal[sinal == 0] = 1
N = N * sinal
nl = np.linalg.norm(N, axis=-1, keepdims=True)
N = N / np.maximum(nl, 1e-9)
# polos: topo para cima, queixo para baixo e para a frente
N[0] = [0, -1, 0]
N[-1] = np.array([0, 0.75, 0.66]) / np.linalg.norm([0, 0.75, 0.66])
# linhas degeneradas perto dos polos: média com a vizinha
for i in (1, NR - 2):
    j = 2 if i == 1 else NR - 3
    m = N[i] + N[j]
    N[i] = m / np.linalg.norm(m, axis=-1, keepdims=True)

pos_c = P.reshape(-1, 3)
nor_c = N.reshape(-1, 3)
attr_c = np.zeros((NR * NC, 4))
attr_c[:, 0] = CO.reshape(-1)
attr_c[:, 1] = 0  # região: cabeça
attr_c[:, 2] = np.repeat(np.arange(NR) / (NR - 1), NC)
attr_c[:, 3] = np.tile(np.arange(NC) / NC, NR)
idx = []
for i in range(NR - 1):
    for j in range(NC):
        a, b = i * NC + j, i * NC + (j + 1) % NC
        c_, d = (i + 1) * NC + j, (i + 1) * NC + (j + 1) % NC
        idx += [a, c_, b, b, c_, d]
idx_c = np.array(idx, np.int64)

# ---------- orelhas: folha em lente, ponta discreta no alto, levemente inclinada para fora ----------
ORE = dict(y=0.630, z=-0.020, ry=0.078, rz=0.047, esp=0.0130, inclina=np.radians(17), abre=np.radians(28))   # B2: ~40 px de largura de frente, y 563-713


def orelha(lado):
    nrho, nphi = 26, 72
    rho = np.linspace(0, 1, nrho)
    phi = np.arange(nphi) / nphi * 2 * np.pi
    R, F = np.meshgrid(rho, phi, indexing='ij')
    # contorno: elipse com ponta no alto e atrás (phi = -90° é o alto, y para baixo)
    zl = ORE['rz'] * R * np.cos(F)
    yl = ORE['ry'] * R * np.sin(F)
    alto = np.clip(-np.sin(F), 0, 1) ** 3 * R ** 2
    yl = yl - 0.022 * alto                     # puxa o alto para cima (ponta)
    zl = zl * (1 - 0.55 * alto) - 0.010 * alto  # afina e leva um pouco para trás
    th = ORE['esp'] * np.sqrt(np.clip(1 - R ** 2, 0, 1)) + 0.0015
    pts, nos, ats, ids = [], [], [], []
    base = 0
    for face in (1, -1):  # 1 = de fora, -1 = de dentro (colada na cabeça)
        lat = face * th
        # concha: a face de fora afunda no miolo
        if face == 1:
            lat = lat - 0.007 * np.exp(-((R / 0.55) ** 2))
        X = np.stack([lat, yl, zl], -1)
        pts.append(X.reshape(-1, 3))
        ats.append(np.stack([np.zeros_like(R) + 1, np.zeros_like(R) + 1, R, np.zeros_like(R) + (face > 0)], -1).reshape(-1, 4))
        for i in range(nrho - 1):
            for j in range(nphi):
                a, b = base + i * nphi + j, base + i * nphi + (j + 1) % nphi
                c_, d = base + (i + 1) * nphi + j, base + (i + 1) * nphi + (j + 1) % nphi
                ids += ([a, c_, b, b, c_, d] if face == 1 else [a, b, c_, b, d, c_])
        base += nrho * nphi
    X = np.concatenate(pts)
    at = np.concatenate(ats)
    # normais pela grade de cada face
    Ns = []
    for k in range(2):
        G = X[k * nrho * nphi:(k + 1) * nrho * nphi].reshape(nrho, nphi, 3)
        dphi = np.roll(G, -1, 1) - np.roll(G, 1, 1)
        drho = np.zeros_like(G)
        drho[1:-1] = G[2:] - G[:-2]
        drho[0] = G[1] - G[0]
        drho[-1] = G[-1] - G[-2]
        n = np.cross(drho, dphi)
        sgn = 1 if k == 0 else -1
        n = n * np.sign(n[..., 0:1] * sgn + 1e-12)
        n[0] = [sgn, 0, 0]
        Ns.append(n.reshape(-1, 3))
    Nn = np.concatenate(Ns)
    Nn = Nn / np.maximum(np.linalg.norm(Nn, axis=1, keepdims=True), 1e-9)
    # gira: abre para a frente (em torno de y) e inclina o alto para fora (em torno de z); lado -1 = esquerda da arte
    def rot(v):
        ca, sa = np.cos(ORE['abre']), np.sin(ORE['abre'])
        v = np.stack([v[:, 0] * ca + v[:, 2] * sa, v[:, 1], -v[:, 0] * sa + v[:, 2] * ca], 1)  # face de fora olha um pouco para a frente
        ci, si = np.cos(ORE['inclina']), np.sin(ORE['inclina'])
        v = np.stack([v[:, 0] * ci + v[:, 1] * si, -v[:, 0] * si + v[:, 1] * ci, v[:, 2]], 1)   # alto (y<0) vai para fora (x>0)
        return v
    Xr, Nr = rot(X), rot(Nn)
    # encaixe: a face de dentro encosta na lateral do crânio
    c, w, ze, zf, zb = secao(ORE['y'] * H)
    xc = c + w + 0.016
    Xr = Xr + np.array([xc - c, ORE['y'], ORE['z']])
    Xr[:, 0] += c
    if lado < 0:
        Xr[:, 0] = 2 * c - Xr[:, 0]
        Nr[:, 0] = -Nr[:, 0]
        tri = np.array(ids).reshape(-1, 3)[:, [0, 2, 1]].reshape(-1)
    else:
        tri = np.array(ids)
    return Xr, Nr, at, tri


partes = [(pos_c, nor_c, attr_c, idx_c)]
for lado in (-1, 1):
    partes.append(orelha(lado))
pos, nor, att, tri = [], [], [], []
base = 0
for p, n, a, i in partes:
    pos.append(p); nor.append(n); att.append(a); tri.append(i + base)
    base += len(p)
pos = np.concatenate(pos).astype(np.float32)
nor = np.concatenate(nor)
att = np.concatenate(att)
tri = np.concatenate(tri)
assert base < 65536, base
nor8 = np.clip(np.round(nor * 32767), -32767, 32767).astype(np.int16)   # int16: o int8 dava degrau no reflexo
att8 = np.clip(np.round((att * np.array([0.5, 1, 1, 1]) + np.array([0.5, 0, 0, 0])) * 255), 0, 255).astype(np.uint8)  # co de [-1,1] -> [0,1]

# ---------- linha do cabelo: topo do rosto por coluna (px) ----------
hl = np.full(H, 2.0)
for x in range(H):
    yy = np.nonzero(A[:560, x])[0]
    if len(yy):
        hl[x] = yy.min() / H
hl_s = cv2.GaussianBlur(hl.reshape(1, -1).astype(np.float32), (0, 0), 2.0).reshape(-1)
hl_s = np.where(hl > 1.5, 2.0, hl_s)
amostra = np.linspace(0.30, 0.71, 97)
hl_t = np.interp(amostra * H, np.arange(H), hl_s)

# ---------- z da frente em yaw 0 (rasteriza a malha), para o cabelo saber onde passar atrás do rosto ----------
zbuf = np.full((H, H), -9.0, np.float32)
T = tri.reshape(-1, 3)
for k in range(0, len(T)):
    pass  # (rasterização por pontos abaixo, mais rápida em numpy)
# amostra densa: baricêntricos de cada triângulo
bc = []
for a in np.linspace(0, 1, 7):
    for b in np.linspace(0, 1 - a, max(2, int(round(7 * (1 - a))))):
        bc.append((a, b, 1 - a - b))
bc = np.array(bc)
V = pos.astype(np.float64)
pts = (bc[None, :, 0:1] * V[T[:, 0]][:, None] + bc[None, :, 1:2] * V[T[:, 1]][:, None] + bc[None, :, 2:3] * V[T[:, 2]][:, None]).reshape(-1, 3)
px = np.clip(np.round(pts[:, 0] * H - 0.5).astype(int), 0, H - 1)
py = np.clip(np.round(pts[:, 1] * H - 0.5).astype(int), 0, H - 1)
np.maximum.at(zbuf, (py, px), pts[:, 2].astype(np.float32))
zbuf = cv2.morphologyEx(zbuf, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
np.save(os.path.join(elem, 'elem-zfrente.npy'), zbuf)
zfun = np.full((H, H), 9.0, np.float32)
np.minimum.at(zfun, (py, px), pts[:, 2].astype(np.float32))
zfun = cv2.morphologyEx(zfun, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
np.save(os.path.join(elem, 'elem-zfundo.npy'), zfun)
# meia-largura lateral por (y, z): índice [y_px, z_px + 512]
lado = np.zeros((H, H), np.float32)
pz = np.clip(np.round(pts[:, 2] * H + 512).astype(int), 0, H - 1)
np.maximum.at(lado, (py, pz), np.abs(pts[:, 0] - CX0).astype(np.float32))
lado = cv2.morphologyEx(lado, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
np.save(os.path.join(elem, 'elem-lado.npy'), lado)
# contorno de frente do sólido (x = c +- w) em y fino, para o campo de distância do aro (elem-sdf.py)
_yc = np.linspace(Y_CUPULA, Y_QUEIXO, 2400)
_sc = np.array([secao(y)[:2] for y in _yc])
np.save(os.path.join(elem, 'elem-contorno.npy'), np.stack([_yc / H, _sc[:, 0] - _sc[:, 1], _sc[:, 0] + _sc[:, 1]], 1))

dados = {
    'CX0': CX0, 'nv': int(base), 'ni': int(len(tri)),
    'pos': base64.b64encode(pos.tobytes()).decode(),
    'nor': base64.b64encode(nor8.tobytes()).decode(),
    'att': base64.b64encode(att8.tobytes()).decode(),
    'idx': base64.b64encode(tri.astype(np.uint16).tobytes()).decode(),
    'hl0': float(amostra[0]), 'hl1': float(amostra[-1]), 'hl': [round(float(v), 5) for v in hl_t],
}
json.dump(dados, open(os.path.join(elem, 'elem-cabeca.json'), 'w'))
print('vértices', base, 'triângulos', len(tri) // 3, 'z frente máx', float(pos[:, 2].max()), 'z fundo mín', float(pos[:, 2].min()))
for y in (300, 400, 450, 500, 600, 700, 800, 880, 905):
    print(y, [round(v * H, 1) for v in secao(y)])
# prova: o z da frente em tons
zv = np.where(zbuf > -1, (zbuf + 0.25) / 0.5, 0)
cv2.imwrite(os.path.join(elem, 'prova-zfrente.png'), (np.clip(zv, 0, 1) * 255).astype(np.uint8))
