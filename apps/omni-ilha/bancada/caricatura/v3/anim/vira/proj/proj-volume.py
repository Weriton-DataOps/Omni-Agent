# Projeção por peças: o cabelo vira UM volume 3D, esculpido pelas silhuetas das 5 vistas-b e registrado no crânio do rig.
# Rosto, sigilo, orelhas e aro continuam sendo a geometria do rig (rig-face, rig-perfil); aqui só nasce o cabelo.
#   python proj-volume.py <pasta proj> [N=192] [busca]
# Saídas (na pasta): proj-vol.png (atlas das fatias: R densidade, G distância ao crânio), proj-vista-*.png (cor do cabelo de
# cada vista, A = máscara do cabelo), proj-prof-a/b.png (mapa de profundidade de cada vista, para saber quem enxerga o ponto),
# proj-vistas.json (registro de cada vista: ângulo e transformação para a imagem).
import sys, os, json
import cv2
import numpy as np

A = sys.argv[1]
N = int(sys.argv[2]) if len(sys.argv) > 2 else 192
BUSCA = len(sys.argv) > 3 and sys.argv[3] == 'busca'
VB = os.path.join(A, '..', 'vistas-b')
X0, Y0, Z0, L = 0.02, 0.0, -0.48, 0.96     # caixa do volume, em unidades da arte (1 = 1024 px)
CX0 = 0.5045                               # eixo do giro (= centro das linhas do crânio do rig, perfil.cx)
ZC, LADO = 0.030, 768
NOMES = ['1-perfil-esq', '2-tres-quartos-esq', '3-frente', '4-tres-quartos-dir', '5-perfil-dir']

PERF = json.load(open(os.path.join(A, 'rig-perfil.json'), encoding='utf-8'))
TAB = np.array(PERF['cxhw'])
FACE_A = cv2.imread(os.path.join(A, 'rig-face.png'), cv2.IMREAD_UNCHANGED)[..., 3].astype(np.float32) / 255


def perfil(y):
    f = np.clip((y - PERF['y0']) / (PERF['y1'] - PERF['y0']), 0, 1) * (PERF['n'] - 1)
    i = np.floor(f).astype(int); j = np.minimum(i + 1, PERF['n'] - 1); t = (f - i)[..., None]
    return TAB[i] * (1 - t) + TAB[j] * t


def zc_de(y):
    t = np.clip((y - 0.52) / 0.40, 0, 1)
    return ZC * t * t * (3 - 2 * t)


def mascaras(im):
    b, g, r = [im[..., i].astype(np.int32) for i in range(3)]
    fundo = np.median(np.concatenate([im[:20].reshape(-1, 3), im[-20:].reshape(-1, 3)]), 0)
    dif = np.abs(im.astype(np.int32) - fundo).max(-1)
    # a obsidiana tem a cor do fundo: a cabeça é o que o contorno (aro, cabelo) cerca. Fecha o contorno e enche os buracos.
    borda = cv2.morphologyEx((dif > 9).astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))
    inv = (1 - borda).astype(np.uint8)
    n, lab = cv2.connectedComponents(inv)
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
    return fg, cab, fg & ~cab, sig


def marco_sigilo(sig):
    ys, xs = np.nonzero(sig)
    return xs.mean(), (ys.min() + ys.max()) / 2, ys.max() - ys.min()


arte = cv2.imread(os.path.join(A, 'b2-arte.png'), cv2.IMREAD_COLOR)
_, _, _, sigb2 = mascaras(arte)
SXB, SYB, SHB = marco_sigilo(sigb2)
VIS = []
for nome in NOMES:
    im = cv2.imread(os.path.join(VB, 'vista-%s.png' % nome), cv2.IMREAD_COLOR)
    fg, cab, cabeca, sig = mascaras(im)
    sx, sy, sh = marco_sigilo(sig)
    VIS.append(dict(nome=nome, im=im, fg=fg, cab=cab, cabeca=cabeca, sx=sx, sy=sy, sh=sh))
Q = SHB / VIS[2]['sh']   # px da arte por px da vista (a escala das vistas já foi igualada no alinhamento.json)
YS = SYB / 1024
PS = perfil(np.array(YS))
PROF_SIG = PS[2] + zc_de(YS)   # o sigilo fica na frente da linha: Z = hd + zc


def registro(v, graus):
    th = np.radians(graus)
    S, C = np.sin(th), np.cos(th)
    xs_sig = SXB + 1024 * PROF_SIG * S
    return dict(S=S, C=C, ax=(v['sx'] - xs_sig / Q) / 1024, ay=(v['sy'] - SYB / Q) / 1024, k=1 / Q, graus=graus)


def grade(n):
    c = (np.arange(n) + 0.5) / n * L
    return np.meshgrid(X0 + c, Y0 + c, Z0 + c, indexing='xy')   # cada um [y, x, z]


def cranio(X, Y, Z):
    # o mesmo crânio do rig: elipse por linha (cx, hw, hd, zc), recortada pelo alfa da pintura do rosto pela longitude
    pf = perfil(Y)
    cx, hw, hd = pf[..., 0], pf[..., 1], pf[..., 2]
    zc = zc_de(Y)
    ex, ez = (X - cx) / hw, (Z - zc) / hd
    dentro = ex * ex + ez * ez <= 1
    phi = np.clip(np.arctan2(ex, ez), -np.pi / 2, np.pi / 2)
    mx = np.clip(np.round((cx + hw * np.sin(phi)) * 1024 - 0.5).astype(int), 0, 1023)
    my = np.clip(np.round(Y * 1024 - 0.5).astype(int), 0, 1023)
    al = FACE_A[my, mx]
    t0 = np.clip((Y - 0.462) / 0.013, 0, 1); t1 = np.clip((Y - 0.86) / 0.015, 0, 1)
    linha = t0 * t0 * (3 - 2 * t0) * (1 - t1 * t1 * (3 - 2 * t1))
    return dentro & ((al > 0.5) | (linha > 0.5)) & (Y >= PERF['y0']) & (Y <= PERF['y1'])


def projeta(r, X, Y, Z):
    xs = CX0 + (X - CX0) * r['C'] + Z * r['S']
    zs = -(X - CX0) * r['S'] + Z * r['C']
    return r['ax'] + xs * r['k'], r['ay'] + Y * r['k'], zs


def amostra(m, u, v):
    h, w = m.shape
    ix = np.clip(np.round(u * w - 0.5).astype(int), 0, w - 1)
    iy = np.clip(np.round(v * h - 0.5).astype(int), 0, h - 1)
    ok = (u >= 0) & (u < 1) & (v >= 0) & (v < 1)
    return m[iy, ix] & ok


def mapa_prof(r, X, Y, Z, ocup, res=256):
    u, v, zs = projeta(r, X[ocup], Y[ocup], Z[ocup])
    ix = np.clip((u * res).astype(int), 0, res - 1); iy = np.clip((v * res).astype(int), 0, res - 1)
    d = np.full((res, res), -9.0, np.float32)
    np.maximum.at(d, (iy, ix), zs.astype(np.float32))
    for _ in range(2):   # tapa os furos entre centros de voxel
        viz = cv2.dilate(d, np.ones((3, 3), np.uint8))
        d = np.where(d < -8, viz, d)
    return d


def esculpe(regs, n):
    X, Y, Z = grade(n)
    cr = cranio(X, Y, Z)
    fica = np.ones(X.shape, bool)
    for v, r in zip(VIS, regs):
        u, vv, zs = projeta(r, X, Y, Z)
        fg = cv2.dilate(v['fg'].astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
        fica &= amostra(fg, u, vv)
        # espaço livre: onde a vista mostra cabeça (rosto, orelha), nada fica na frente do crânio do rig
        dc = mapa_prof(r, X, Y, Z, cr)
        res = dc.shape[0]
        ix = np.clip((u * res).astype(int), 0, res - 1); iy = np.clip((vv * res).astype(int), 0, res - 1)
        dcp = dc[iy, ix]
        cabeca = cv2.erode(v['cabeca'].astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
        na_cabeca = amostra(cabeca, u, vv)
        frente = np.where(dcp > -8, zs > dcp + 0.012, zs > 0.05)
        fica &= ~(na_cabeca & frente)
    return X, Y, Z, cr, fica & ~cr


def nota(regs, n=80):
    X, Y, Z, cr, cab = esculpe(regs, n)
    sol = cab | cr
    ious = []
    for v, r in zip(VIS, regs):
        u, vv, _ = projeta(r, X[sol], Y[sol], Z[sol])
        m = np.zeros((256, 256), np.uint8)
        m[np.clip((vv * 256).astype(int), 0, 255), np.clip((u * 256).astype(int), 0, 255)] = 1
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0
        alvo = cv2.resize(v['fg'].astype(np.uint8), (256, 256), interpolation=cv2.INTER_AREA) > 0
        ious.append((m & alvo).sum() / max(1, (m | alvo).sum()))
    return np.array(ious)


if BUSCA:
    for p in (80, 85, 90):
        for t in range(20, 61, 5):
            ang = [-p, -t, 0, t, p]
            io = nota([registro(v, g) for v, g in zip(VIS, ang)])
            print('perfil %d  3/4 %d  min %.3f  media %.3f  %s' % (p, t, io.min(), io.mean(), np.round(io, 3)))
    sys.exit(0)

ANG = json.loads(os.environ.get('PROJ_ANG', '[-90,-45,0,45,90]'))
REGS = [registro(v, g) for v, g in zip(VIS, ANG)]
print('notas IoU por vista', np.round(nota(REGS), 3))
X, Y, Z, CR, CAB = esculpe(REGS, N)


def borra3(v, s):
    k = int(s * 3) * 2 + 1
    o = np.empty_like(v)
    for i in range(v.shape[0]):
        o[i] = cv2.GaussianBlur(v[i], (k, k), s)
    o2 = np.empty_like(o)
    for i in range(o.shape[1]):   # falta o eixo y: as fatias [:, x, :] são (y, z)
        o2[:, i, :] = cv2.GaussianBlur(np.ascontiguousarray(o[:, i, :]), (1, k), 0, sigmaY=s)
    return o2


# arrays [y, x, z]; a textura 3D quer [z, y, x]
dens = borra3(CAB.astype(np.float32), 0.9)
# distância ao crânio (em voxels), por dilatações sucessivas: dá o peso da fumaça (zero colado na cabeça)
dist = np.full(CR.shape, 40, np.float32)
cur = CR.copy()
cruz = np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], np.uint8)
for it in range(40):
    dist[cur & (dist == 40)] = it
    nxt = np.empty_like(cur)
    for i in range(cur.shape[0]):
        nxt[i] = cv2.dilate(cur[i].astype(np.uint8), cruz) > 0
    nxt[1:] |= cur[:-1]; nxt[:-1] |= cur[1:]   # as fatias [y] já dilataram em x e z; falta o y
    cur = nxt
vol = np.stack([np.clip(dens * 255, 0, 255), dist / 40 * 255], -1).astype(np.uint8).transpose(2, 0, 1, 3)   # [z, y, x, 2]
COL = 16
LIN = (N + COL - 1) // COL
atl = np.zeros((LIN * N, COL * N, 3), np.uint8)
for z in range(N):
    r, c = divmod(z, COL)
    atl[r * N:(r + 1) * N, c * N:(c + 1) * N, 2] = vol[z, :, :, 0]   # BGR: R = densidade
    atl[r * N:(r + 1) * N, c * N:(c + 1) * N, 1] = vol[z, :, :, 1]   # G = distância ao crânio
cv2.imwrite(os.path.join(A, 'proj-vol.png'), atl, [cv2.IMWRITE_PNG_COMPRESSION, 9])

# profundidade de cada vista (cabelo + crânio do rig): o shader só pega cor de quem enxerga o ponto
sol = (dens > 0.5) | CR
profs = []
for r in REGS:
    d = mapa_prof(r, X, Y, Z, sol)
    profs.append(np.where(d < -8, 0, np.clip((d + 0.5) * 255, 1, 255)).astype(np.uint8))
cv2.imwrite(os.path.join(A, 'proj-prof-a.png'), np.dstack([profs[2], profs[1], profs[0]]))   # sem alfa (o navegador estraga RGB sob alfa baixo): R0 G1 B2
cv2.imwrite(os.path.join(A, 'proj-prof-b.png'), np.dstack([profs[4] * 0, profs[4], profs[3]]))   # R3 G4

# cor do cabelo de cada vista: máscara macia e a cor vazada para fora (o filtro bilinear na borda não puxa preto)
for v in VIS:
    im = v['im'].astype(np.float32)
    m = cv2.erode(v['cab'].astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32)
    col = im * m[..., None]
    mm = m.copy()
    for _ in range(24):
        pm = cv2.blur(col, (5, 5)); pa = cv2.blur(mm, (5, 5))
        novo = (mm < 0.5) & (pa > 0.01)
        col[novo] = pm[novo] / pa[novo][:, None]
        mm[novo] = 1
    a = cv2.GaussianBlur(v['cab'].astype(np.float32), (5, 5), 1.0)
    out = np.dstack([col, a * 255])
    out = cv2.resize(out, (LADO, LADO), interpolation=cv2.INTER_AREA)
    cv2.imwrite(os.path.join(A, 'proj-vista-%s.png' % v['nome']), np.clip(out, 0, 255).astype(np.uint8))

json.dump(dict(N=N, col=COL, lin=LIN, X0=X0, Y0=Y0, Z0=Z0, L=L, CX0=CX0,
               vistas=[dict(nome=v['nome'], graus=r['graus'], S=r['S'], C=r['C'], ax=r['ax'], ay=r['ay'], k=r['k'])
                       for v, r in zip(VIS, REGS)]),
          open(os.path.join(A, 'proj-vistas.json'), 'w', encoding='utf-8'), indent=1)
print('voxels de cabelo', int(CAB.sum()), 'crânio', int(CR.sum()), 'atlas', atl.shape)
