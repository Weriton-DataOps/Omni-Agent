# Rodada 3: o cabelo deixa de ser o volume esculpido por silhuetas e passa a ser a malha 3D do Hunyuan3D multi-view
# (malha/limpo-21). Rosto, sigilo, orelhas e aro continuam sendo a geometria do rig; da malha só fica o cabelo.
#   python -E -P proj3-malha.py <pasta proj> [faces=60000]
# 1. registro: o anel do sigilo em relevo na testa da malha casa com o anel do sigilo do b2 (centro e raio); a profundidade
#    prende a superfície da malha sobre o sigilo na frente do crânio do rig (hd + zc daquela linha)
# 2. cabelo: cada face da malha pergunta às vistas que a enxergam (mesmo peso cos(normal, vista)^k x visibilidade) se ali é
#    cabelo; rosto, queixo, orelhas e o "dente" atrás do queixo (a ponta de queixo que sobrou na costas180-sem-pescoco) saem
# 3. dizima por agrupamento de vértices até ~faces; a malha inteira dizimada fica como oclusor das vistas (mapa de sombra)
# Saída: proj4-malha.bin (float32 posição + normal + g; uint32 índices do cabelo e do oclusor) e proj4-malha.json
import sys, os, json, time
import cv2
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from proj3_glb import le_glb, rasteriza, normais_vertice

A = sys.argv[1]
ALVO = int(sys.argv[2]) if len(sys.argv) > 2 else 60000
DBG = os.environ.get('PROJ_DBG')
GLB = os.path.join(A, '..', 'malha', 'limpo-21', 'multiview_mesh-1792524390-21.glb')
VB = os.path.join(A, '..', 'vistas-b')
VC = os.path.join(A, '..', 'vistas-c')
REG = json.load(open(os.path.join(A, 'proj2-vistas.json'), encoding='utf-8'))
PERF = json.load(open(os.path.join(A, 'rig-perfil.json'), encoding='utf-8'))
TAB = np.array(PERF['cxhw'])
CX0, ZC = REG['CX0'], 0.030
ARQ = {'1-perfil-esq': (VB, 'vista-1-perfil-esq.png', False), 'm67-esq': (VC, 'meio67-esq-pro.png', False),
       '2-tres-quartos-esq': (VB, 'vista-2-tres-quartos-esq.png', False), '3-frente': (VB, 'vista-3-frente.png', False),
       '4-tres-quartos-dir': (VB, 'vista-4-tres-quartos-dir.png', False), 'm67-dir': (VC, 'meio67-dir-pro.png', False),
       '5-perfil-dir': (VB, 'vista-5-perfil-dir.png', False), 'c135': (VC, 'costas135-pro.png', False),
       'c180': (VC, 'costas180-pro.png', False), 'c225': (VC, 'costas135-pro.png', True)}


def perfil(y):
    f = np.clip((y - PERF['y0']) / (PERF['y1'] - PERF['y0']), 0, 1) * (PERF['n'] - 1)
    i = np.floor(f).astype(int); j = np.minimum(i + 1, PERF['n'] - 1); t = (f - i)[..., None]
    return TAB[i] * (1 - t) + TAB[j] * t


def zc_de(y):
    t = np.clip((y - 0.52) / 0.40, 0, 1)
    return ZC * t * t * (3 - 2 * t)


def mascaras(im):   # a mesma separação do proj2-volume.py: cabeça inteira, cabelo, sigilo
    b, g, r = [im[..., i].astype(np.int32) for i in range(3)]
    fundo = np.median(np.concatenate([im[:20].reshape(-1, 3), im[-20:].reshape(-1, 3)]), 0)
    dif = np.abs(im.astype(np.int32) - fundo).max(-1)
    borda = cv2.morphologyEx((dif > 9).astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))
    n, lab = cv2.connectedComponents((1 - borda).astype(np.uint8))
    fora = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    fg = ~np.isin(lab, list(fora)) | (dif > 9)
    fg = cv2.morphologyEx(fg.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(fg)
    fg = lab == 1 + np.argmax(st[1:, cv2.CC_STAT_AREA])
    azul = (b - r > 45) & (b > 110)
    branco = (r > 165) & (g > 170) & (b > 185)
    cab = cv2.morphologyEx(((azul | branco) & fg).astype(np.uint8), cv2.MORPH_OPEN, np.ones((7, 7), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(cab)
    cab = np.isin(lab, [i for i in range(1, n) if st[i, cv2.CC_STAT_AREA] > 8000])
    cab = (cv2.morphologyEx(cab.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0) & fg
    sig = (r > 200) & (g > 200) & (b > 200) & ~(cv2.dilate(cab.astype(np.uint8), np.ones((15, 15), np.uint8)) > 0) & fg
    n, lab, st, _ = cv2.connectedComponentsWithStats(sig.astype(np.uint8))
    sig = np.isin(lab, [i for i in range(1, n) if st[i, cv2.CC_STAT_AREA] > 40])
    return fg, cab, sig


def anel(img, rmin, rmax, dp=2.0, p2=40):
    # centro pelo Hough; raio pelo pico do perfil radial em volta dele (o relevo marca as duas bordas da faixa do anel)
    b8 = np.clip(img / max(img.max(), 1e-6) * 255 * 1.5, 0, 255).astype(np.uint8)
    cs = cv2.HoughCircles(cv2.GaussianBlur(b8, (0, 0), 3), cv2.HOUGH_GRADIENT, dp=dp, minDist=50, param1=60, param2=p2,
                          minRadius=rmin, maxRadius=rmax)
    assert cs is not None, 'anel do sigilo não achado'
    # o anel é o círculo de maior contraste no meio da faixa (o sigilo fica no centro do recorte, em baixo)
    h, w = img.shape
    cand = [q for q in cs[0][:8] if abs(q[0] - w / 2) < 0.15 * w] or list(cs[0][:1])
    x0, y0, _ = cand[0]
    L = rmax + 30
    ox, oy = int(max(0, x0 - L)), int(max(0, y0 - L))
    sub = img[oy:int(y0 + L), ox:int(x0 + L)]
    yy, xx = np.mgrid[0:sub.shape[0], 0:sub.shape[1]]
    melhor = None
    for dx in range(-10, 11, 2):
        for dy in range(-10, 11, 2):
            rr = np.clip(np.hypot(xx + ox - x0 - dx, yy + oy - y0 - dy), 0, rmax + 20).astype(int).ravel()
            hist = np.bincount(rr, sub.ravel(), rmax + 21) / np.maximum(np.bincount(rr, None, rmax + 21), 1)
            prof = cv2.GaussianBlur(hist.astype(np.float32)[None], (0, 0), 2)[0]
            r = rmin + int(np.argmax(prof[rmin:rmax]))
            if melhor is None or prof[r] > melhor[0]:
                melhor = (prof[r], x0 + dx, y0 + dy, r)
    return melhor[1:]


t0 = time.time()
V, F = le_glb(GLB)
print('malha original: %d vértices, %d faces' % (len(V), len(F)))
c = (V.min(0) + V.max(0)) / 2
s = (V.max(0) - V.min(0)).max() * 1.05
NV, NF = normais_vertice(V, F)
NF = NF / (np.linalg.norm(NF, axis=1, keepdims=True) + 1e-12)

# ---------- 1. registro pelo anel do sigilo ----------
U0, V0, W, R = 0.38, 0.45, 0.24, 1200
uu = ((V[:, 0] - c[0]) / s + 0.5 - U0) / W
vv = (-(V[:, 1] - c[1]) / s + 0.5 - V0) / W
zb, fb = rasteriza(uu, vv, V[:, 2], F, R)
m = fb >= 0
Nm = np.zeros((R, R, 3), np.float32); Nm[m] = NF[fb[m]]
Nl = cv2.GaussianBlur(Nm, (0, 0), 14); Nl /= np.linalg.norm(Nl, axis=2, keepdims=True) + 1e-9
dev = 1 - (Nm * Nl).sum(2); dev[~m] = 0
dev = cv2.GaussianBlur(dev, (0, 0), 1.2)
dev[:R // 2] = 0   # o anel fica na metade de baixo do recorte (em cima é a franja)
ax_, ay_, ar_ = anel(dev, 200, 330)
mx_r = ((ax_ + 0.5) / R * W + U0 - 0.5) * s + c[0]
my_r = -(((ay_ + 0.5) / R * W + V0 - 0.5) * s) + c[1]
mr = ar_ / R * W * s
iz = (zb > -8)[int(ay_) - 4:int(ay_) + 5, int(ax_) - 4:int(ax_) + 5]
mz_r = float(np.median(zb[int(ay_) - 4:int(ay_) + 5, int(ax_) - 4:int(ax_) + 5][iz]))
arte = cv2.imread(os.path.join(A, 'b2-arte.png'), cv2.IMREAD_COLOR)
_, _, sigb2 = mascaras(arte)
bx, by, br = anel(cv2.GaussianBlur(sigb2.astype(np.float32), (0, 0), 1.5), 30, 80, dp=1.0, p2=20)
Xr, Yr = (bx + 0.5) / 1024, (by + 0.5) / 1024
pr = perfil(np.array(Yr))
Zr = float(pr[2] + zc_de(Yr))
print('anel malha: centro (%.4f, %.4f, z %.4f) raio %.4f | anel b2: (%.1f, %.1f) raio %.1f px' % (
    mx_r, my_r, mz_r, mr, bx, by, br))


def para_rig(P, k, dz=0.0, inc=0.0, norm=False):
    # glTF (y para cima, z para quem olha) -> objeto do rig (y para baixo, Z para quem olha), 1 = 1024 px da arte.
    # O centro do anel do sigilo é o ponto fixo: escala e inclinação (graus) giram em torno dele. norm: só gira e vira o y
    a = np.radians(inc)
    dy, dzm = (P[:, 1], P[:, 2]) if norm else (P[:, 1] - my_r, P[:, 2] - mz_r)
    y2, z2 = dy * np.cos(a) + dzm * np.sin(a), -dy * np.sin(a) + dzm * np.cos(a)
    if norm:
        return np.stack([P[:, 0], -y2, z2], 1)
    return np.stack([Xr + (P[:, 0] - mx_r) * k, Yr - y2 * k, Zr + dz + z2 * k], 1)


def projeta(r, P):
    xs = CX0 + (P[:, 0] - CX0) * r['C'] + P[:, 2] * r['S']
    zs = -(P[:, 0] - CX0) * r['S'] + P[:, 2] * r['C']
    return r['ax'] + xs * r['k'], r['ay'] + P[:, 1] * r['k'], zs


VIS = []
for r in REG['vistas']:
    pasta, arq, esp = ARQ[r['nome']]
    im = cv2.imread(os.path.join(pasta, arq), cv2.IMREAD_COLOR)
    if esp:
        im = np.ascontiguousarray(im[:, ::-1])
    fg, cab, _ = mascaras(im)
    VIS.append(dict(r=r, im=im, fg=fg, cab=cab))


def silhuetas(P, F, res=256, corte=None):
    ious = []
    for v in VIS:
        u, w, z = projeta(v['r'], P)
        zb, _ = rasteriza(u, w, z, F, res)
        msk = cv2.morphologyEx((zb > -8).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0
        alvo = cv2.resize(v['fg'].astype(np.uint8), (res, res), interpolation=cv2.INTER_AREA) > 0
        ious.append((msk & alvo).sum() / max(1, (msk | alvo).sum()))
    return np.array(ious)


def silhuetas_rapidas(P, res=160):
    # contorno pelos vértices (332k pontos cobrem a casca a 160 px), para a busca de escala e profundidade
    ious = []
    for v in VIS:
        u, w, _ = projeta(v['r'], P)
        msk = np.zeros((res, res), np.uint8)
        ok = (u >= 0) & (u < 1) & (w >= 0) & (w < 1)
        msk[(w[ok] * res).astype(int), (u[ok] * res).astype(int)] = 1
        msk = cv2.morphologyEx(msk, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0
        ious.append((msk & v['alvo']).sum() / max(1, (msk | v['alvo']).sum()))
    return np.array(ious)


for v in VIS:
    v['alvo'] = cv2.resize(v['fg'].astype(np.uint8), (160, 160), interpolation=cv2.INTER_AREA) > 0
Vb = V[::3]   # a busca não precisa dos 332k
melhor = None
if os.environ.get('PROJ_REG'):   # "k,dz,inc" de uma busca anterior (a busca leva ~1 min)
    melhor = (1.0,) + tuple(float(x) for x in os.environ['PROJ_REG'].split(','))
for inc in [] if melhor else np.arange(-20, 20.1, 5):
    for k in np.arange(0.74, 0.9301, 0.02):
        for dz in np.arange(-0.12, 0.0401, 0.02):
            io = silhuetas_rapidas(para_rig(Vb, k, dz, inc))
            if melhor is None or io.mean() > melhor[0]:
                melhor = (io.mean(), k, dz, inc)
for passo in () if os.environ.get('PROJ_REG') else (0.01, 0.004):   # refino em volta do melhor
    _, K0, D0, I0 = melhor
    for inc in I0 + np.array([-2, -1, 0, 1, 2]) * passo * 250:
        for k in K0 + np.array([-1, 0, 1]) * passo:
            for dz in D0 + np.array([-1, 0, 1]) * passo:
                io = silhuetas_rapidas(para_rig(Vb, k, dz, inc))
                if io.mean() > melhor[0]:
                    melhor = (io.mean(), k, dz, inc)
_, KK, DZ, INC = melhor
print('escala pelo raio do anel %.4f | pela silhueta das 10 vistas %.4f, profundidade %+.4f, inclinação %+.1f' % ((br / 1024) / mr, KK, DZ, INC))
P = para_rig(V, KK, DZ, INC)
NVr = para_rig(NV, 1, inc=INC, norm=True); NFr = para_rig(NF, 1, inc=INC, norm=True)
print('caixa no rig', P.min(0).round(3), P.max(0).round(3))
io = silhuetas(P, F)
print('IoU da malha inteira por vista', dict(zip([v['r']['nome'] for v in VIS], io.round(3))), 'média %.3f' % io.mean())
if DBG and os.environ.get('PROJ_SO_REGISTRO'):
    tiles = []
    for v in VIS:
        u, w, z = projeta(v['r'], P)
        zb, _ = rasteriza(u, w, z, F, 1024)
        msk = cv2.morphologyEx((zb > -8).astype(np.uint8) * 255, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
        im = v['im'].copy()
        cs, _ = cv2.findContours(msk, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(im, cs, -1, (0, 0, 255), 3)
        tiles.append(cv2.resize(im, (360, 360), interpolation=cv2.INTER_AREA))
    cv2.imwrite(DBG + '-registro.png', np.vstack([np.hstack(tiles[:5]), np.hstack(tiles[5:])]))
print('registro em %.1f s' % (time.time() - t0))
if os.environ.get('PROJ_SO_REGISTRO'):
    sys.exit(0)


# ---------- 2. cola no crânio do rig ----------
# o rosto, a testa e a nuca são a elipse do rig em cada linha: o que da malha cair dentro dela some atrás da obsidiana
# (a franja enterrada na testa, o cabelo da nuca coberto pelo crânio de costas). Empurra para fora pela própria elipse, só
# nas linhas em que o crânio é desenhado; quem já está fora quase não mexe (f(r) = r a partir de R1, derivada contínua)
def cola(P):
    pf = perfil(P[:, 1])
    cx, hw, hd = pf[:, 0], pf[:, 1], pf[:, 2]
    zc = zc_de(P[:, 1])
    ex, ez = (P[:, 0] - cx) / hw, (P[:, 2] - zc) / hd
    r = np.maximum(np.hypot(ex, ez), 1e-6)
    R0, R1 = 1.015, 1.06
    f = np.where(r < R1, R0 + (R1 - R0) * (np.minimum(r, R1) / R1) ** (R1 / (R1 - R0)), r)
    t = np.clip((P[:, 1] - 0.455) / 0.015, 0, 1) * (1 - np.clip((P[:, 1] - 0.93) / 0.02, 0, 1))
    r2 = r + (f - r) * t
    Q = P.copy()
    Q[:, 0] = cx + ex * r2 / r * hw
    Q[:, 2] = zc + ez * r2 / r * hd
    return Q, (r < 1) & (t > 0.5)


P, dentro = cola(P)
print('vértices dentro do crânio do rig, empurrados para a casca: %d (%.1f%%)' % (dentro.sum(), 100 * dentro.mean()))


# ---------- 3. o que é cabelo ----------
# cada pixel de cada vista vota nos 3 cantos da face que ele enxerga: peso cos(normal, vista)^4 (o mesmo do shader) e
# o voto é a máscara de cabelo daquela vista. Vértice sem voto (dobra que ninguém vê) herda dos vizinhos
RC = 512
NVT = len(P)


def vizinhos(val):
    # média de cada vértice pelas faces em volta (cada face = média dos 3 cantos)
    fm = val[F].mean(1)
    acc = sum(np.bincount(F[:, k], fm, NVT) for k in range(3))
    cnt = sum(np.bincount(F[:, k], None, NVT) for k in range(3))
    return np.where(cnt > 0, acc / np.maximum(cnt, 1), val)


S_ = np.zeros(NVT); W_ = np.zeros(NVT)
for v in VIS:
    r = v['r']
    u, w, z = projeta(r, P)
    _, fb = rasteriza(u, w, z, F, RC)
    v['fb'] = fb
    ok = fb >= 0
    f = fb[ok]
    co = np.clip(NFr[f] @ np.array([-r['S'], 0, r['C']]), 0, 1)
    wt = (co + 0.05) ** 4
    voto = cv2.resize(v['cab'].astype(np.float32), (RC, RC), interpolation=cv2.INTER_AREA)[ok]
    for k in range(3):
        S_ += np.bincount(F[f, k], wt * voto, NVT); W_ += np.bincount(F[f, k], wt, NVT)
nota = np.where(W_ > 0, S_ / np.maximum(W_, 1e-12), np.nan)
print('vértices sem voto de nenhuma vista: %.1f%%' % (100 * np.isnan(nota).mean()))
for _ in range(200):
    falta = np.isnan(nota)
    if not falta.any():
        break
    fm = np.where(np.isnan(nota[F]), 0, nota[F]).sum(1); fk = (~np.isnan(nota[F])).sum(1)
    acc = sum(np.bincount(F[:, k], fm, NVT) for k in range(3)); cnt = sum(np.bincount(F[:, k], fk, NVT) for k in range(3))
    nota = np.where(falta & (cnt > 0), acc / np.maximum(cnt, 1), nota)
nota = np.nan_to_num(nota, nan=0.0)
for _ in range(4):
    nota = vizinhos(nota)
# a borda do cabelo da têmpora para baixo sai serrilhada (voto ruidoso entre vistas rasantes): ali alisa bem mais; as
# pontas de cima (as chamas) ficam com o alisamento curto, senão afinam
baixo = np.clip((P[:, 1] - 0.45) / 0.10, 0, 1)
baixo = baixo * baixo * (3 - 2 * baixo)
for _ in range(int(os.environ.get('PROJ_ALISA', '60'))):
    nota = nota + (vizinhos(nota) - nota) * baixo
# rodada 4: no perfil a arte pinta crânio entre a franja e o rosto, mas a malha tem cabelo descendo a lateral até a orelha.
# O voto arrancava esse cabelo; agora o voto só decide abaixo da orelha (queixo, nuca). Acima dela é tudo cabelo, menos o
# escudo do rosto: o que a vista de frente enxerga dentro da máscara do rosto (pele e orelha da arte), até DELTA atrás da
# superfície visível (a borda grossa do escudo e a orelha entram; o cabelo lateral, escondido atrás do escudo, não)
vf = next(v for v in VIS if v['r']['nome'] == '3-frente')
uf, wf, zf_ = projeta(vf['r'], P)
zbF, _ = rasteriza(uf, wf, zf_, F, RC)
mrosto = cv2.resize((vf['fg'] & ~vf['cab']).astype(np.float32), (RC, RC), interpolation=cv2.INTER_AREA) > 0.5
ix = np.clip((uf * RC).astype(int), 0, RC - 1); iy = np.clip((wf * RC).astype(int), 0, RC - 1)
DELTA = float(os.environ.get('PROJ_DELTA', '0.04'))
rosto = (mrosto[iy, ix] & (zf_ > zbF[iy, ix] - DELTA)).astype(np.float64)
for _ in range(6):
    rosto = vizinhos(rosto)
YLIM = float(os.environ.get('PROJ_YLIM', '0.76'))
acima = 1 - np.clip((P[:, 1] - YLIM + 0.02) / 0.04, 0, 1)
nota = np.maximum(nota, acima) * (1 - rosto)
FN = nota[F].mean(1)
CEN = P[F].mean(1)
ROSTO = rosto[F].mean(1) > 0.5
# o dente: a ponta de queixo que sobrou na foto de costas sem pescoço vira um toco atrás e abaixo do queixo. Nenhuma vista
# chama aquilo de cabelo, mas uma pincelada de borda pode; pela geometria ele é o que fica abaixo da nuca pintada
pfc = perfil(CEN[:, 1])
ezc = (CEN[:, 2] - zc_de(CEN[:, 1])) / pfc[:, 2]
DENTE = (CEN[:, 1] > float(os.environ.get('PROJ_DENTE_Y', '0.80'))) & (ezc < 0.3)
CAB = (FN > 0.5) & ~DENTE
print('faces de cabelo %d de %d (dente %d, escudo do rosto %d)' % (CAB.sum(), len(F), DENTE.sum(), ROSTO.sum()))


# ---------- 4. dizima o cabelo por agrupamento de vértices ----------
def dizima(Fh, h):
    usados = np.unique(Fh)
    q = np.floor(P[usados] / h).astype(np.int64)
    _, inv = np.unique(q, axis=0, return_inverse=True)
    inv = inv.ravel()
    nc = inv.max() + 1
    cnt = np.bincount(inv, None, nc)
    pos = np.stack([np.bincount(inv, P[usados, c], nc) / cnt for c in range(3)], 1)
    nor = np.stack([np.bincount(inv, NVr[usados, c], nc) for c in range(3)], 1)
    cl = np.full(NVT, -1); cl[usados] = inv
    Fd = cl[Fh]
    Fd = Fd[(Fd[:, 0] != Fd[:, 1]) & (Fd[:, 1] != Fd[:, 2]) & (Fd[:, 0] != Fd[:, 2])]
    _, idx = np.unique(np.sort(Fd, 1), axis=0, return_index=True)
    return pos, nor, Fd[np.sort(idx)]


def componentes(Fd, n):
    lab = np.arange(n)
    while True:
        ant = lab.copy()
        m = lab[Fd].min(1)
        for k in range(3):
            np.minimum.at(lab, Fd[:, k], m)
        for _ in range(4):
            lab = lab[lab]
        if (lab == ant).all():
            return lab


# furos: remendo de "não cabelo" no meio do cabelo (a máscara da vista não cobre a casca ali) vira cabelo; o rosto e o
# queixo são a ilha grande e continuam fora
Fo = np.nonzero(~CAB)[0]
lab_o = componentes(F[Fo], NVT)[F[Fo, 0]]
tam_o = np.bincount(lab_o, None, NVT)[lab_o]
furo = Fo[(tam_o < 0.02 * len(F)) & ~ROSTO[Fo]]   # a orelha solta é ilha pequena e continua fora
CAB[furo] = True
print('furos tapados: %d faces em %d ilhas' % (len(furo), len(np.unique(lab_o[tam_o < 0.02 * len(F)]))))
Fh = F[CAB]
lo, hi = 1e-4, 0.05
for _ in range(18):
    h = np.sqrt(lo * hi)
    pos, nor, Fd = dizima(Fh, h)
    if len(Fd) > ALVO:
        lo = h
    else:
        hi = h
# pedaços soltos (respingo de borda, ponta isolada): fica só o que tem pelo menos 1% das faces
lab = componentes(Fd, len(pos))
fl = lab[Fd[:, 0]]
tam = np.bincount(fl, None, len(pos))
Fd = Fd[tam[fl] >= 0.01 * len(Fd)]
usa = np.unique(Fd)
novo = np.full(len(pos), -1); novo[usa] = np.arange(len(usa))
pos, nor, Fd = pos[usa], nor[usa], novo[Fd]
nor /= np.linalg.norm(nor, axis=1, keepdims=True) + 1e-12
# no rig o y desce: a ordem dos cantos herdada do glTF ficou do avesso; acerta para a normal da face apontar para fora
nf = np.cross(pos[Fd[:, 1]] - pos[Fd[:, 0]], pos[Fd[:, 2]] - pos[Fd[:, 0]])
if (nf * nor[Fd].mean(1)).sum(1).mean() < 0:
    Fd = Fd[:, [0, 2, 1]]
print('cabelo dizimado: %d vértices, %d faces (célula %.4f)' % (len(pos), len(Fd), h))

# g = distância ao crânio do rig (o mesmo canal G do proj2-vol, 0 colado .. 1 = 40 voxels): peso do sopro e do contato
atl = cv2.imread(os.path.join(A, 'proj2-vol.png'), cv2.IMREAD_COLOR)[..., 1].astype(np.float32) / 255
N, COL = REG['N'], REG['col']
ijk = np.floor((pos - np.array([REG['X0'], REG['Y0'], REG['Z0']])) / REG['L'] * N).astype(int)
den = ((ijk >= 0) & (ijk < N)).all(1)
ijk = np.clip(ijk, 0, N - 1)
g = atl[(ijk[:, 2] // COL) * N + ijk[:, 1], (ijk[:, 2] % COL) * N + ijk[:, 0]]
g = np.where(den, g, 1.0)


# ---------- 5. profundidade de cada vista: malha inteira colada (sem o dente) + crânio do rig ----------
def malha_cranio(ny=72, nl=128):
    ys = np.linspace(0.462, PERF['y1'], ny)
    ph = np.linspace(-np.pi, np.pi, nl, endpoint=False)
    pf = perfil(ys)
    X = pf[:, :1] + pf[:, 1:2] * np.sin(ph)[None]
    Z = zc_de(ys)[:, None] + pf[:, 2:3] * np.cos(ph)[None]
    Pc = np.stack([X, np.repeat(ys[:, None], nl, 1), Z], -1).reshape(-1, 3)
    i, j = np.meshgrid(np.arange(ny - 1), np.arange(nl), indexing='ij')
    a, b = i * nl + j, i * nl + (j + 1) % nl
    c, d = a + nl, b + nl
    Fc = np.concatenate([np.stack([a, b, c], -1).reshape(-1, 3), np.stack([b, d, c], -1).reshape(-1, 3)])
    return Pc, Fc


Pc, Fc = malha_cranio()
Pall = np.concatenate([P, Pc]); Fall = np.concatenate([F[~DENTE], Fc + len(P)])
RP = 512
for v in VIS:
    u, w, z = projeta(v['r'], Pall)
    zb, _ = rasteriza(u, w, z, Fall, RP)
    cv2.imwrite(os.path.join(A, 'proj4-prof-%s.png' % v['r']['nome']),
                np.where(zb < -8, 0, np.clip((zb + 0.5) * 255, 1, 255)).astype(np.uint8))

# ---------- saída ----------
pos32, nor32, g32 = pos.astype(np.float32), nor.astype(np.float32), g.astype(np.float32)
idx32 = Fd.astype(np.uint32)
with open(os.path.join(A, 'proj4-malha.bin'), 'wb') as fh:
    for arr in (pos32, nor32, g32, idx32):
        fh.write(arr.tobytes())
json.dump(dict(nv=len(pos), nf=len(Fd), registro=dict(k=KK, dz=DZ, inc=INC, iou=io.round(4).tolist()),
               caixa=[pos.min(0).round(4).tolist(), pos.max(0).round(4).tolist()]),
          open(os.path.join(A, 'proj4-malha.json'), 'w', encoding='utf-8'), indent=1)
print('proj4-malha.bin %d KB' % (os.path.getsize(os.path.join(A, 'proj4-malha.bin')) // 1024))

if DBG:
    # classificação sobre cada vista (vermelho = cabelo, ciano = o resto, amarelo = dente) e o cabelo final sombreado
    tiles, tiles2 = [], []
    for v in VIS:
        fb = v['fb']
        im = cv2.resize(v['im'], (RC, RC), interpolation=cv2.INTER_AREA).astype(np.float32)
        ok = fb >= 0
        cor = np.zeros((RC, RC, 3), np.float32)
        cor[ok] = np.where(CAB[fb[ok]][:, None], [40, 40, 255], np.where(DENTE[fb[ok]][:, None], [0, 230, 255], [255, 220, 0]))
        tiles.append((im * 0.55 + cor * 0.45 * ok[..., None] + im * 0.45 * ~ok[..., None]).astype(np.uint8))
        r = v['r']
        u, w, z = projeta(r, pos)
        zb, fbd = rasteriza(u, w, z, Fd, RC)
        okd = fbd >= 0
        nn = nor[Fd[fbd[okd]]].mean(1)
        l = np.clip(nn @ np.array([-r['S'], 0, r['C']]), 0, 1)
        sh = np.zeros((RC, RC, 3), np.float32)
        sh[okd] = (60 + 190 * l)[:, None] * np.array([1.0, 0.85, 0.7])
        tiles2.append((im * 0.35 + sh * okd[..., None] * 0.65 + im * 0.65 * ~okd[..., None]).astype(np.uint8))
    lin = lambda t: np.vstack([np.hstack(t[:5]), np.hstack(t[5:])])
    cv2.imwrite(DBG + '-classe.png', cv2.resize(lin(tiles), None, fx=0.7, fy=0.7, interpolation=cv2.INTER_AREA))
    cv2.imwrite(DBG + '-cabelo.png', cv2.resize(lin(tiles2), None, fx=0.7, fy=0.7, interpolation=cv2.INTER_AREA))
print('total %.1f s' % (time.time() - t0))
