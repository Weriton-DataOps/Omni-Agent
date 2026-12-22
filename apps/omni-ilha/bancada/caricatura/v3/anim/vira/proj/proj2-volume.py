# Projeção por peças, rodada 2: o cabelo vira UM volume 3D esculpido pelas silhuetas de 10 vistas (5 vistas-b, 4 vistas-c
# e o espelho da costas135 fazendo o papel de 225°), registrado no crânio do rig. Cobre o giro inteiro de 360°.
# Rosto, sigilo, orelhas e aro continuam sendo a geometria do rig (rig-face, rig-perfil); aqui só nasce o cabelo.
#   python proj2-volume.py <pasta proj> [N=192]
# Registro: vista com sigilo à mostra se prende pelo sigilo (como na rodada 1); vista de costas (sem sigilo) se prende pela
# silhueta: escala e centro que melhor casam a casca já esculpida pelas vistas da frente com o contorno dela.
# Saídas (na pasta): proj2-vol.png (atlas: R densidade, G distância ao crânio), proj2-vista-*.png (cor do cabelo, A = máscara),
# proj2-prof-*.png (profundidade de cada vista, cinza), proj2-vistas.json (registro de cada vista).
import sys, os, json
import cv2
import numpy as np

A = sys.argv[1]
N = int(sys.argv[2]) if len(sys.argv) > 2 else 192
VB = os.path.join(A, '..', 'vistas-b')
VC = os.path.join(A, '..', 'vistas-c')
X0, Y0, Z0, L = 0.02, 0.0, -0.48, 0.96     # caixa do volume, em unidades da arte (1 = 1024 px)
CX0 = 0.5045                               # eixo do giro (= centro das linhas do crânio do rig, perfil.cx)
ZC, LADO = 0.030, 768
# nome, arquivo, graus (+ = rosto para a direita da tela), espelho, registro
FONTES = [
    ('1-perfil-esq', os.path.join(VB, 'vista-1-perfil-esq.png'), -85, False, 'sigilo'),
    ('m67-esq', os.path.join(VC, 'meio67-esq-pro.png'), -67, False, 'sigilo'),
    ('2-tres-quartos-esq', os.path.join(VB, 'vista-2-tres-quartos-esq.png'), -30, False, 'sigilo'),
    ('3-frente', os.path.join(VB, 'vista-3-frente.png'), 0, False, 'sigilo'),
    ('4-tres-quartos-dir', os.path.join(VB, 'vista-4-tres-quartos-dir.png'), 30, False, 'sigilo'),
    ('m67-dir', os.path.join(VC, 'meio67-dir-pro.png'), 67, False, 'sigilo'),
    ('5-perfil-dir', os.path.join(VB, 'vista-5-perfil-dir.png'), 85, False, 'sigilo'),
    ('c135', os.path.join(VC, 'costas135-pro.png'), 135, False, 'silhueta'),
    ('c180', os.path.join(VC, 'costas180-pro.png'), 180, False, 'silhueta'),
    ('c225', os.path.join(VC, 'costas135-pro.png'), -135, True, 'silhueta'),
]
FRENTE = 3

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
for nome, arq, graus, espelho, modo in FONTES:
    im = cv2.imread(arq, cv2.IMREAD_COLOR)
    assert im is not None and im.shape[:2] == (1024, 1024), arq
    if espelho:
        im = np.ascontiguousarray(im[:, ::-1])
    fg, cab, cabeca, sig = mascaras(im)
    v = dict(nome=nome, im=im, fg=fg, cab=cab, cabeca=cabeca, graus=graus, modo=modo)
    if modo == 'sigilo' and sig.sum() < 200:   # sigilo pintado em outro tom: prende pela silhueta
        print('  %s: sigilo não achado (%d px), registro pela silhueta' % (nome, int(sig.sum())))
        v['modo'] = 'silhueta'
    elif modo == 'sigilo':
        v['sx'], v['sy'], v['sh'] = marco_sigilo(sig)
    VIS.append(v)
Q = SHB / VIS[FRENTE]['sh']   # px da arte por px da vista (a escala das vistas-b já foi igualada no alinhamento.json)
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


def esculpe(regs, n, vis=None):
    X, Y, Z = grade(n)
    cr = cranio(X, Y, Z)
    fica = np.ones(X.shape, bool)
    for v, r in zip(vis or VIS, regs):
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


YCORTE = 0.80   # abaixo disso as costas mostram o toco de pescoço, que o rig não tem: fica fora da comparação
RB = 256


def silhueta(regs, vis, n=128):
    # casca (cabelo + crânio) esculpida pelas vistas já registradas, em coordenadas de tela por ângulo: (x_tela, y)
    X, Y, Z, cr, cab = esculpe(regs, n, vis)
    sol = (cab | cr) & (Y < YCORTE)
    return X[sol], Y[sol], Z[sol]


def casa_silhueta(v, graus, casca, ay0):
    # busca escala e centro: a casca projetada no ângulo da vista contra o contorno da vista (correlação por FFT)
    th = np.radians(graus)
    S, C = np.sin(th), np.cos(th)
    X, Y, Z = casca
    xs = CX0 + (X - CX0) * C + Z * S
    alvo0 = cv2.resize(v['fg'].astype(np.uint8), (RB, RB), interpolation=cv2.INTER_AREA).astype(np.float32)
    melhor = None
    for k in np.arange(0.90, 1.1001, 0.01) / Q:
        m = np.zeros((RB, RB), np.float32)
        m[np.clip((Y * k * RB).astype(int), 0, RB - 1), np.clip((xs * k * RB).astype(int), 0, RB - 1)] = 1
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
        corte = int(round((ay0 + YCORTE * k) * RB))
        alvo = alvo0.copy(); alvo[corte:] = 0
        P = 2 * RB
        Fm = np.fft.rfft2(m, (P, P)); Ft = np.fft.rfft2(alvo, (P, P))
        cc = np.fft.irfft2(Ft * np.conj(Fm), (P, P))
        R = 40
        for dy in range(-R, R + 1, 1):
            linha = cc[dy % P]
            dxs = np.arange(-R, R + 1)
            inter = linha[dxs % P]
            iou = inter / (m.sum() + alvo.sum() - inter)
            i = int(np.argmax(iou))
            if melhor is None or iou[i] > melhor[0]:
                melhor = (float(iou[i]), k, dxs[i] / RB, dy / RB)
    io, k, ax, ay = melhor
    return dict(S=S, C=C, ax=ax, ay=ay, k=k, graus=graus), io


REGS = [None] * len(VIS)
for i, v in enumerate(VIS):
    if v['modo'] == 'sigilo':
        REGS[i] = registro(v, v['graus'])
frente = [i for i, v in enumerate(VIS) if v['modo'] == 'sigilo']
ay0 = float(np.mean([REGS[i]['ay'] for i in frente]))
casca = silhueta([REGS[i] for i in frente], [VIS[i] for i in frente])
for i, v in enumerate(VIS):
    r, io = casa_silhueta(v, v['graus'], casca, ay0)
    if v['modo'] == 'silhueta':
        REGS[i] = r
    else:   # conferência: o registro pela silhueta deve cair perto do sigilo
        print('  %-20s sigilo k %.4f ax %.4f ay %.4f | silhueta k %.4f ax %.4f ay %.4f (IoU %.3f)' % (
            v['nome'], REGS[i]['k'], REGS[i]['ax'], REGS[i]['ay'], r['k'], r['ax'], r['ay'], io))
    if v['modo'] == 'silhueta':
        print('  %-20s silhueta k %.4f ax %.4f ay %.4f (IoU %.3f)' % (v['nome'], r['k'], r['ax'], r['ay'], io))
# a casca só da frente é gorda na diagonal de trás (ninguém a viu): refaz cada vista de silhueta contra a casca de todas as
# outras, que já inclui as costas
for passada in range(2):
    for i, v in enumerate(VIS):
        if v['modo'] != 'silhueta':
            continue
        outras = [j for j in range(len(VIS)) if j != i]
        casca = silhueta([REGS[j] for j in outras], [VIS[j] for j in outras])
        REGS[i], io = casa_silhueta(v, v['graus'], casca, ay0)
        print('  passada %d %-14s silhueta k %.4f ax %.4f ay %.4f (IoU %.3f)' % (passada + 1, v['nome'], REGS[i]['k'], REGS[i]['ax'], REGS[i]['ay'], io))
print('notas IoU por vista', dict(zip([v['nome'] for v in VIS], np.round(nota(REGS), 3))))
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
# nuca: as costas pintadas acabam num toco de pescoço que o rig não tem; abaixo do cabelo sobraria obsidiana pelada.
# Casca colada no crânio por trás, da altura do cabelo das costas até o fim do crânio, afinando para os lados.
pf = perfil(Y)
ez = (Z - zc_de(Y)) / pf[..., 2]
esp = 6.0 * np.clip((-0.25 - ez) / 0.30, 0, 1) * np.clip((Y - 0.60) / 0.06, 0, 1)
NUCA = ~CR & (dist >= 1) & (dist <= esp) & (Y <= PERF['y1'] + 0.01)
print('voxels de nuca', int((NUCA & ~CAB).sum()))
CAB = CAB | NUCA
dens = borra3(CAB.astype(np.float32), 0.9)
vol = np.stack([np.clip(dens * 255, 0, 255), dist / 40 * 255], -1).astype(np.uint8).transpose(2, 0, 1, 3)   # [z, y, x, 2]
COL = 16
LIN = (N + COL - 1) // COL
atl = np.zeros((LIN * N, COL * N, 3), np.uint8)
for z in range(N):
    r, c = divmod(z, COL)
    atl[r * N:(r + 1) * N, c * N:(c + 1) * N, 2] = vol[z, :, :, 0]   # BGR: R = densidade
    atl[r * N:(r + 1) * N, c * N:(c + 1) * N, 1] = vol[z, :, :, 1]   # G = distância ao crânio
cv2.imwrite(os.path.join(A, 'proj2-vol.png'), atl, [cv2.IMWRITE_PNG_COMPRESSION, 9])

# profundidade de cada vista (cabelo + crânio do rig): o shader só pega cor de quem enxerga o ponto
sol = (dens > 0.5) | CR
profs = []
for r in REGS:
    d = mapa_prof(r, X, Y, Z, sol)
    profs.append(np.where(d < -8, 0, np.clip((d + 0.5) * 255, 1, 255)).astype(np.uint8))
if os.environ.get('PROJ_DBG'):   # conferência do registro: contorno do sólido esculpido sobre cada vista
    tiles = []
    for v, r in zip(VIS, REGS):
        u, vv, _ = projeta(r, X[sol], Y[sol], Z[sol])
        m = np.zeros((1024, 1024), np.uint8)
        m[np.clip((vv * 1024).astype(int), 0, 1023), np.clip((u * 1024).astype(int), 0, 1023)] = 255
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
        im = v['im'].copy()
        cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(im, cs, -1, (0, 0, 255), 3)
        tiles.append(cv2.resize(im, (360, 360), interpolation=cv2.INTER_AREA))
    cv2.imwrite(os.environ['PROJ_DBG'], np.vstack([np.hstack(tiles[:5]), np.hstack(tiles[5:])]))
for v, p in zip(VIS, profs):   # cinza, sem alfa (o navegador estraga RGB sob alfa baixo)
    cv2.imwrite(os.path.join(A, 'proj2-prof-%s.png' % v['nome']), p)

def enche(col, m):
    # puxa-empurra: o que sobrou sem cor recebe a média do cabelo em volta, de níveis cada vez mais grossos
    cs, ms = [col * m[..., None]], [m]
    while cs[-1].shape[0] > 8:
        cs.append(cv2.pyrDown(cs[-1])); ms.append(cv2.pyrDown(ms[-1]))
    cur = cs[-1].reshape(-1, 3).sum(0) / max(ms[-1].sum(), 1e-6) * np.ones_like(cs[-1])
    for c, a in zip(cs[::-1], ms[::-1]):
        up = cv2.resize(cur, (c.shape[1], c.shape[0]), interpolation=cv2.INTER_LINEAR)
        a = np.clip(a, 0, 1)[..., None]
        cur = np.where(a > 1e-4, c / np.maximum(a, 1e-4), 0) * a + up * (1 - a)
    return cur


# cor do cabelo de cada vista: máscara macia e a cor vazada para fora (o filtro bilinear na borda não puxa preto);
# o resto enche pela média vizinha: a nuca e os pontos rasantes pegam cor de cabelo, não de pescoço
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
    col = enche(col, mm)
    a = cv2.GaussianBlur(v['cab'].astype(np.float32), (5, 5), 1.0)
    out = np.dstack([col, a * 255])
    out = cv2.resize(out, (LADO, LADO), interpolation=cv2.INTER_AREA)
    cv2.imwrite(os.path.join(A, 'proj2-vista-%s.png' % v['nome']), np.clip(out, 0, 255).astype(np.uint8))

json.dump(dict(N=N, col=COL, lin=LIN, X0=X0, Y0=Y0, Z0=Z0, L=L, CX0=CX0,
               vistas=[dict(nome=v['nome'], graus=r['graus'], S=r['S'], C=r['C'], ax=r['ax'], ay=r['ay'], k=r['k'])
                       for v, r in zip(VIS, REGS)]),
          open(os.path.join(A, 'proj2-vistas.json'), 'w', encoding='utf-8'), indent=1)
print('voxels de cabelo', int(CAB.sum()), 'crânio', int(CR.sum()), 'atlas', atl.shape)
