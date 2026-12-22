# Separa as 7 vistas-chave (conjunto A) em camadas para o vira.html e mede o que o shader precisa.
#   camadas/<k>-cabelo.png RGBA, <k>-rosto.png RGBA, <k>-aux.png RGB (R raiz, G emissor, B sigilo)  — mesmo contrato do B2
#   linhas.json  por vista e por linha: L (borda esq. da cabeça sem orelha), C (linha central: sigilo -> queixo), R
#   camadas/flu-<i>-<j>.png  fluxo óptico do cabelo (DIS, suavizado) da vista i para a j, R=dx G=dy (uv/0.5+0.5), 256 px
#   prova-camadas.png  prova visual
# Uso: python vira-camadas.py <pasta_final>
import sys, os, json
import cv2
import numpy as np

FIN = sys.argv[1]
VIS = os.path.join(FIN, 'vistas')
CAM = os.path.join(FIN, 'camadas')
os.makedirs(CAM, exist_ok=True)
CHAVES = ['perfil-esq', '34esq', '20esq', 'frente', '28dir', '45dir', '65dir']
H = W = 1024
NR = 256          # linhas amostradas no mapa do rosto
FMAX = 0.25       # alcance do fluxo codificado (uv)


def preenche_buracos(m):
    m = m.astype(np.uint8)
    inv = (1 - m).copy()
    cc = np.zeros((H + 2, W + 2), np.uint8)
    cv2.floodFill(inv, cc, (0, 0), 2)
    return (m == 1) | (inv == 1)


def elipse(n):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (n, n))


def separa(nome):
    im = cv2.imread(os.path.join(VIS, nome + '.png'), cv2.IMREAD_COLOR)[:, :, ::-1].astype(np.float32)
    fundo = np.median(np.concatenate([im[:40, :40].reshape(-1, 3), im[-40:, -40:].reshape(-1, 3), im[:40, -40:].reshape(-1, 3)]), axis=0)
    R, G, B = im[..., 0], im[..., 1], im[..., 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    dif = np.abs(im - fundo).max(axis=2)
    yy, xx = np.mgrid[0:H, 0:W]

    sil = dif > 6
    sil = cv2.morphologyEx(sil.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
    sil = preenche_buracos(sil)
    n, rot, est, _ = cv2.connectedComponentsWithStats(sil.astype(np.uint8))
    sil = rot == (1 + np.argmax(est[1:, cv2.CC_STAT_AREA]))

    cabeloso = ((B > 80) & (B - R > 55)) | (lum > 175)
    escuro = sil & ((((B - R) < 55) & (lum < 175)) | (lum < 40))
    escuro = cv2.morphologyEx(escuro.astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    n, rot, est, cen = cv2.connectedComponentsWithStats(escuro)
    # a cabeça: componente escuro que contém o ponto mais baixo da silhueta + escuros grandes da metade de baixo (orelhas)
    ys_s, xs_s = np.nonzero(sil)
    yb = ys_s.max()
    base = rot[max(0, yb - 25):yb - 5]
    ids = set(np.unique(base[base > 0]).tolist())
    principal = max(ids, key=lambda i: est[i, cv2.CC_STAT_AREA])
    for i in range(1, n):
        if est[i, cv2.CC_STAT_AREA] > 1500 and cen[i][1] > 470:
            ids.add(i)
    rosto = np.isin(rot, list(ids))
    rosto = cv2.morphologyEx(rosto.astype(np.uint8), cv2.MORPH_CLOSE, elipse(25)) > 0
    rosto = preenche_buracos(rosto)
    topo_r = np.nonzero(rosto.any(axis=1))[0].min()
    rosto = (cv2.dilate(rosto.astype(np.uint8), elipse(11)) > 0) & sil
    topo = yy < topo_r + 70
    rosto = rosto & ~(topo & cabeloso & ~cv2.erode(rosto.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool))
    baixo = yy > 830
    rosto = rosto | (sil & baixo)

    a_sil = np.clip((dif - 4) / 18.0, 0, 1)
    a_sil = np.maximum(a_sil, cv2.erode(sil.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32))
    cabelo = sil & ~rosto
    a_cab = np.where(cabelo, a_sil, 0).astype(np.float32)
    cor_cab = np.clip((im - fundo * (1 - a_cab[..., None])) / np.maximum(a_cab[..., None], 1e-3), 0, 255)
    faixa = (cv2.dilate(cabelo.astype(np.uint8), elipse(91)) > 0) & rosto & ~baixo
    src = cor_cab.astype(np.uint8)
    pint = cv2.inpaint(src[..., ::-1].copy(), (rosto.astype(np.uint8) * 255), 21, cv2.INPAINT_TELEA)[..., ::-1]
    cor_cab = np.where(faixa[..., None], pint.astype(np.float32), cor_cab)
    a_cab = np.where(faixa, np.clip(cv2.GaussianBlur(faixa.astype(np.float32), (0, 0), 6) * 1.6, 0, 1), a_cab)
    a_cab = np.where(rosto & ~faixa, 0, a_cab)

    a_ros = cv2.GaussianBlur(rosto.astype(np.float32), (0, 0), 1.0)
    a_ros = np.minimum(a_ros, np.maximum(a_sil, cv2.erode(rosto.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32)))
    cor_ros = np.clip((im - fundo * (1 - a_ros[..., None])) / np.maximum(a_ros[..., None], 1e-3), 0, 255)

    # sigilo: ciano claro e saturado dentro do rosto (na vista de perfil ele vira um ponto na borda)
    # o sigilo é o traço claro mais ALTO dentro do rosto (o branco do cabelo fica fora; na vista de perfil é o arco da borda)
    claro = (((lum > 200) & (B > 200)) & (cv2.dilate(rosto.astype(np.uint8), elipse(15)) > 0) & (yy > topo_r + 15) & (yy < 780)).astype(np.uint8)
    claro = cv2.dilate(claro, np.ones((5, 5), np.uint8))
    n2, rot2, est2, _ = cv2.connectedComponentsWithStats(claro)
    melhor = max(range(1, n2), key=lambda i: est2[i, cv2.CC_STAT_HEIGHT])
    nucleo_sig = rot2 == melhor
    sig = (cv2.dilate(nucleo_sig.astype(np.uint8), elipse(9)) > 0) & (lum > 90) & (B > 120) & rosto
    sig_f = cv2.GaussianBlur((np.clip((lum - 60) / 150.0, 0, 1) * sig).astype(np.float32), (0, 0), 0.8)
    ys, xs = np.nonzero(sig)
    sx, sy = float(xs.mean()), float(ys.mean())
    # apaga o sigilo pintado (núcleo + halo ciano) do rosto: o shader desenha um único sigilo na superfície
    nucleo_er = cv2.erode(rosto.astype(np.uint8), elipse(15)) > 0
    zona = (cv2.dilate(nucleo_sig.astype(np.uint8), elipse(45)) > 0) & nucleo_er
    halo = zona & (((B - R) > 28) & (B > 55) | sig)
    apaga = (cv2.dilate(halo.astype(np.uint8), elipse(9)) > 0) & nucleo_er
    bgr = np.clip(cor_ros[..., ::-1], 0, 255).astype(np.uint8).copy()
    cor_ros = cv2.inpaint(bgr, apaga.astype(np.uint8) * 255, 15, cv2.INPAINT_TELEA)[..., ::-1].astype(np.float32)

    # rosto sem orelha (abertura grande) para medir as bordas por linha; queixo fica do jeito que está
    oval = cv2.morphologyEx(rosto.astype(np.uint8), cv2.MORPH_OPEN, elipse(71)) > 0
    oval = np.where(yy > 800, rosto, oval)
    n3, rot3, est3, _ = cv2.connectedComponentsWithStats(oval.astype(np.uint8))
    oval = rot3 == (1 + np.argmax(est3[1:, cv2.CC_STAT_AREA]))
    ys_o, xs_o = np.nonzero(oval)
    y0, y1 = int(ys_o.min()), int(ys_o.max())
    chin_x = float(xs_o[ys_o >= y1 - 3].mean())

    # raiz do cabelo: distância até o rosto e até a caixa craniana (elipse acima do rosto)
    linha = oval[min(y1, y0 + 150)]
    cxs = np.nonzero(linha)[0]
    cx_top, larg = float(cxs.mean()), float(cxs.max() - cxs.min())
    cranio = np.zeros((H, W), np.uint8)
    cv2.ellipse(cranio, (int(cx_top), int(y0 + 70)), (int(0.6 * larg), 80), 0, 0, 360, 1, -1)
    dist2 = cv2.distanceTransform((1 - (cranio | rosto.astype(np.uint8))).astype(np.uint8), cv2.DIST_L2, 5)
    raiz = np.clip(dist2 / 330.0, 0, 1)
    emissor = cv2.GaussianBlur(np.where(cabelo, a_cab, 0).astype(np.float32), (0, 0), 10)

    def salva(arq, rgba):
        cv2.imwrite(os.path.join(CAM, arq), cv2.cvtColor(np.clip(rgba, 0, 255).astype(np.uint8), cv2.COLOR_RGBA2BGRA))
    salva(nome + '-cabelo.png', np.dstack([cor_cab, a_cab * 255]))
    salva(nome + '-rosto.png', np.dstack([cor_ros, a_ros * 255]))
    cv2.imwrite(os.path.join(CAM, nome + '-aux.png'), np.dstack([sig_f * 255, emissor * 255, raiz * 255]).clip(0, 255).astype(np.uint8))

    # mapa por linha (uv): L, C, R
    Ls, Rs = np.full(H, np.nan), np.full(H, np.nan)
    for y in range(y0, y1 + 1):
        c = np.nonzero(oval[y])[0]
        if len(c):
            Ls[y], Rs[y] = c.min(), c.max() + 1
    v = ~np.isnan(Ls)
    idx = np.arange(H)
    Ls = np.interp(idx, idx[v], Ls[v]); Rs = np.interp(idx, idx[v], Rs[v])
    Ls = cv2.GaussianBlur(Ls.reshape(-1, 1), (1, 0), 4).ravel() if False else np.convolve(np.pad(Ls, 12, mode='edge'), np.ones(25) / 25, 'valid')
    Rs = np.convolve(np.pad(Rs, 12, mode='edge'), np.ones(25) / 25, 'valid')
    # linha central: reta do sigilo ao queixo
    inc = (chin_x - sx) / max(1.0, (y1 - sy))
    Cs = sx + (idx - sy) * inc
    Cs = np.clip(Cs, Ls + 3, Rs - 3)
    amostra = np.linspace(y0, y1, NR)
    lin = [[float(np.interp(y, idx, Ls)) / W, float(np.interp(y, idx, Cs)) / W, float(np.interp(y, idx, Rs)) / W] for y in amostra]
    info = dict(y0=y0 / H, y1=y1 / H, sig=[sx, sy], queixo=[chin_x, y1], topo=int(topo_r), cranio=[cx_top, y0 + 70, 0.6 * larg],
                rosto_px=int(rosto.sum()), cabelo_px=int(cabelo.sum()))
    print(nome, json.dumps(info))
    return dict(lin=lin, y0=y0 / H, y1=y1 / H, info=info,
                cab=np.dstack([cor_cab, a_cab]), ros=np.dstack([cor_ros, a_ros]), oval=oval, sig=sig, Cs=Cs, Ls=Ls, Rs=Rs, y0p=y0, y1p=y1)


V = {k: separa(k) for k in CHAVES}


# ---- fluxo do cabelo entre vistas vizinhas (DIS), suavizado por convolução normalizada pelo alfa ----
def img_fluxo(v):
    c = v['cab']
    g = (0.299 * c[..., 0] + 0.587 * c[..., 1] + 0.114 * c[..., 2]) * c[..., 3] * 0.7 + c[..., 3] * 255 * 0.3
    return cv2.resize(np.clip(g, 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA), cv2.resize(c[..., 3], (512, 512), interpolation=cv2.INTER_AREA)


dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
dis.setPatchSize(16); dis.setPatchStride(4); dis.setGradientDescentIterations(25)
dis.setVariationalRefinementAlpha(40.0); dis.setVariationalRefinementIterations(10)


def suave(fl, peso, s):
    num = cv2.GaussianBlur(fl * peso[..., None], (0, 0), s)
    den = cv2.GaussianBlur(peso, (0, 0), s)[..., None]
    return num / np.maximum(den, 1e-4)


def fluxo(a, b):
    ga, aa = img_fluxo(V[a]); gb, _ = img_fluxo(V[b])
    fl = dis.calc(ga, gb, None)                       # px em 512: a(x) ~ b(x + fl)
    peso = np.clip(aa, 0, 1).astype(np.float32) + 1e-3
    f1 = suave(fl, peso, 10)
    f2 = suave(fl, peso, 40)                           # fora do cabelo: campo largo
    m = cv2.GaussianBlur(np.clip(aa * 1.5, 0, 1), (0, 0), 6)[..., None]
    fl = f1 * m + f2 * (1 - m)
    fl = cv2.resize(fl, (256, 256), interpolation=cv2.INTER_AREA) / 512.0   # uv
    return fl


def grava_fluxo(fl, arq):
    e = np.clip(fl / (2 * FMAX) + 0.5, 0, 1) * 255
    img = np.dstack([e[..., 0], e[..., 1], np.full(e.shape[:2], 128.0)])
    cv2.imwrite(os.path.join(CAM, arq), np.round(img[..., ::-1]).astype(np.uint8))
    return np.abs(fl).max()


for i in range(len(CHAVES) - 1):
    a, b = CHAVES[i], CHAVES[i + 1]
    fab, fba = fluxo(a, b), fluxo(b, a)
    print('fluxo', a, b, 'max uv', round(float(grava_fluxo(fab, f'flu-{i}-f.png')), 3), round(float(grava_fluxo(fba, f'flu-{i}-t.png')), 3))

json.dump({'chaves': CHAVES, 'nr': NR, 'fmax': FMAX,
           'linhas': [{'y0': V[k]['y0'], 'y1': V[k]['y1'], 'lcr': V[k]['lin']} for k in CHAVES],
           'info': {k: V[k]['info'] for k in CHAVES}}, open(os.path.join(FIN, 'linhas.json'), 'w'), indent=0)

# ---- prova: cada vista com rosto (verde), cabelo (vermelho), sigilo, e as linhas L/C/R ----
tiras = []
for k in CHAVES:
    v = V[k]
    p = np.zeros((H, W, 3), np.float32)
    p[..., 2] = v['cab'][..., 3] * 160
    p[..., 1] = v['ros'][..., 3] * 120
    p[v['oval']] += (0, 40, 40)
    p[v['sig']] = (255, 255, 255)
    for y in range(v['y0p'], v['y1p'] + 1, 3):
        for x, cor in ((v['Ls'][y], (255, 255, 0)), (v['Cs'][y], (0, 255, 255)), (v['Rs'][y], (255, 0, 255))):
            xi = int(round(x))
            if 0 <= xi < W:
                p[y, max(0, xi - 1):xi + 2] = cor
    tiras.append(cv2.resize(p, (300, 300), interpolation=cv2.INTER_AREA))
cv2.imwrite(os.path.join(FIN, 'prova-camadas.png'), np.hstack(tiras).clip(0, 255).astype(np.uint8))
print('ok')
