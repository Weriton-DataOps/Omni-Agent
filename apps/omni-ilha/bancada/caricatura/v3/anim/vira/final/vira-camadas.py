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


def suave1d(v, s):
    r = int(3 * s)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2); k /= k.sum()
    return np.convolve(np.pad(np.asarray(v, np.float64), r, mode='edge'), k, 'valid')


def raiz_de(rosto, oval):
    """raiz do cabelo: distância até o rosto e até a caixa craniana (elipse acima do rosto)."""
    ys_o = np.nonzero(oval.any(axis=1))[0]
    y0, y1 = int(ys_o.min()), int(ys_o.max())
    cxs = np.nonzero(oval[min(y1, y0 + 150)])[0]
    cx_top, larg = float(cxs.mean()), float(cxs.max() - cxs.min())
    cranio = np.zeros((H, W), np.uint8)
    cv2.ellipse(cranio, (int(cx_top), int(y0 + 70)), (int(0.6 * larg), 80), 0, 0, 360, 1, -1)
    dist2 = cv2.distanceTransform((1 - (cranio | rosto.astype(np.uint8))).astype(np.uint8), cv2.DIST_L2, 5)
    return np.clip(dist2 / 330.0, 0, 1), cx_top, larg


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
    # v4: o ARO do rosto (contorno preto + linha azul) é claro/azul como o cabelo e ficava na camada do cabelo; quando o
    # cabelo atrasava na virada, o aro saía junto e virava um segundo contorno ("casca"). Abaixo da linha do cabelo, tudo
    # o que está colado ao rosto (até ARO px) passa para o rosto, e lascas finas que sobrarem coladas a ele também.
    ARO = 11
    abaixo = yy > topo_r + 60
    perto_r = cv2.dilate(rosto.astype(np.uint8), elipse(2 * ARO + 1)) > 0
    rosto = rosto | (perto_r & sil & abaixo)
    cab0 = sil & ~rosto
    aberto = cv2.morphologyEx(cab0.astype(np.uint8), cv2.MORPH_OPEN, elipse(17)) > 0
    lasca = cab0 & ~aberto & (cv2.dilate(rosto.astype(np.uint8), elipse(41)) > 0) & abaixo
    rosto = rosto | lasca

    a_sil = np.clip((dif - 4) / 18.0, 0, 1)
    a_sil = np.maximum(a_sil, cv2.erode(sil.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32))
    cabelo = sil & ~rosto
    a_cab = np.where(cabelo, a_sil, 0).astype(np.float32)
    cor_cab = np.clip((im - fundo * (1 - a_cab[..., None])) / np.maximum(a_cab[..., None], 1e-3), 0, 255)
    # v4: a faixa embaixo do rosto (cobre o vão quando o cabelo atrasa) só existe onde há cabelo firme por perto, e a cor
    # dela é a do cabelo firme mais próximo (nunca a do rosto nem o ruído des-premultiplicado do fundo). Antes ela
    # descia pela mandíbula inteira com o aro borrado dentro e aparecia como casca/orelha fantasma.
    firme = cabelo & (a_cab > 0.45)
    dist, lab = cv2.distanceTransformWithLabels((~firme).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    fy, fx = np.nonzero(firme)
    mapa_l = np.zeros(lab.max() + 1, np.int64)
    zi = np.nonzero(firme.ravel())[0]
    mapa_l[lab.ravel()[zi]] = zi
    viz = mapa_l[lab.ravel()].reshape(H, W)
    cor_viz = cor_cab.reshape(-1, 3)[viz.ravel()].reshape(H, W, 3)
    cor_viz = cv2.GaussianBlur(cor_viz.astype(np.float32), (0, 0), 6)
    FX = 42
    faixa = rosto & (dist < FX) & ~baixo
    fraco = cabelo & (a_cab <= 0.45) & (dist < 30)
    cor_cab = np.where((faixa | fraco)[..., None], cor_viz, cor_cab)
    a_fx = np.clip((FX - dist) / 14.0, 0, 1)
    a_cab = np.where(faixa, a_fx, a_cab)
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

    raiz, cx_top, larg = raiz_de(rosto, oval)
    emissor = cv2.GaussianBlur(np.where(cabelo, a_cab, 0).astype(np.float32), (0, 0), 10)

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
    return dict(lin=lin, y0=y0 / H, y1=y1 / H, info=info, rosto=rosto, cabelo=cabelo, sig_f=sig_f, emissor=emissor, raiz=raiz,
                cab=np.dstack([cor_cab, a_cab]), ros=np.dstack([cor_ros, a_ros]), oval=oval, sig=sig, Cs=Cs, Ls=Ls, Rs=Rs, y0p=y0, y1p=y1)


ORIG = {k: separa(k) for k in CHAVES}

# ======================= v3: rosto da direita = ESPELHO do rosto da esquerda =======================
# O rosto de obsidiana e o sigilo são simétricos; as chaves direitas pintadas por outra chamada não batiam com a frente
# (dupla exposição, degrau na têmpora, segunda linha na bochecha). O rosto das chaves direitas passa a ser o espelho
# horizontal das esquerdas, em torno do eixo do pivô = x do queixo medido na frente. O CABELO continua das chaves direitas
# (o swoosh branco é assimétrico), com um warp horizontal leve por linha que leva o crânio delas ao crânio espelhado.
X0 = ORIG['frente']['info']['queixo'][0]
ESPELHO = {'e20esq': '20esq', 'e34esq': '34esq', 'eperfil-esq': 'perfil-esq'}
ROSTOS = ['perfil-esq', '34esq', '20esq', 'frente', 'e20esq', 'e34esq', 'eperfil-esq']
ANG_ROS = [-90, -34, -12, 0, 12, 34, 90]
# v4: o cabelo da direita também é espelho do da esquerda (a massa e a nuca ficam iguais dos dois lados). A +12 o cabelo
# é o da FRENTE deformado até o crânio espelhado (a +-12 a arte quase não muda; assim a antecipação e a chegada à frente
# não trocam de desenho); a troca para o espelho do 34esq acontece entre +12 e +34, como na esquerda entre -12 e -34.
CABELOS = ['perfil-esq', '34esq', '20esq', 'frente', 'frente+12', 'e34esq', 'eperfil-esq']
ANG_CAB = [-90, -34, -12, 0, 12, 34, 90]
# cabelo deformado: nome -> (chave de origem, rosto-alvo)
ALVO = {'frente+12': ('frente', 'e20esq')}
MESP = np.float32([[-1, 0, 2 * X0], [0, 1, 0]])


def esp_rgba(c):
    """espelha cor+alfa premultiplicando (sem franja) em torno de x = X0."""
    a = c[..., 3]
    pm = cv2.warpAffine(np.dstack([c[..., :3] * a[..., None], a]).astype(np.float32), MESP, (W, H), flags=cv2.INTER_LINEAR, borderValue=0)
    a2 = pm[..., 3]
    return np.dstack([np.where(a2[..., None] > 1e-3, pm[..., :3] / np.maximum(a2[..., None], 1e-3), 0), a2])


def esp_m(m):
    return cv2.warpAffine(m.astype(np.float32), MESP, (W, H), flags=cv2.INTER_LINEAR) > 0.5


def esp_f(f):
    return cv2.warpAffine(f.astype(np.float32), MESP, (W, H), flags=cv2.INTER_LINEAR)


def espelha(k):
    o = ORIG[k]
    Ls, Rs, Cs = 2 * X0 - o['Rs'] + 1, 2 * X0 - o['Ls'] + 1, 2 * X0 - o['Cs']
    idx = np.arange(H)
    amostra = np.linspace(o['y0p'], o['y1p'], NR)
    lin = [[float(np.interp(y, idx, Ls)) / W, float(np.interp(y, idx, Cs)) / W, float(np.interp(y, idx, Rs)) / W] for y in amostra]
    inf = dict(o['info']); inf['sig'] = [2 * X0 - o['info']['sig'][0], o['info']['sig'][1]]
    inf['queixo'] = [2 * X0 - o['info']['queixo'][0], o['info']['queixo'][1]]; inf['espelho_de'] = k; inf['eixo_x'] = X0
    return dict(lin=lin, y0=o['y0'], y1=o['y1'], info=inf, ros=esp_rgba(o['ros']), rosto=esp_m(o['rosto']), oval=esp_m(o['oval']),
                sig=esp_m(o['sig']), sig_f=esp_f(o['sig_f']), Ls=Ls, Rs=Rs, Cs=Cs, y0p=o['y0p'], y1p=o['y1p'])


VR = {k: (espelha(ESPELHO[k]) if k in ESPELHO else ORIG[k]) for k in ROSTOS}


def mapa_np(x, m, k):
    """mesmo mapa por trechos do shader: leva x da pose m para a vista k (m, k = (L, C, R) por linha)."""
    mL, mC, mR = m; kL, kC, kR = k
    a = kL + (x - mL) * (kC - kL) / np.maximum(mC - mL, 1e-4)
    b = kC + (x - mC) * (kR - kC) / np.maximum(mR - mC, 1e-4)
    out = np.where(x < mC, a, b)
    out = np.where(x <= mL, kL + (x - mL), out)
    return np.where(x >= mR, kR + (x - mR), out)


def ajusta_cabelo(k):
    """warp horizontal por linha: crânio da chave de origem -> crânio do rosto-alvo (espelhado)."""
    k, n1 = ALVO[k]
    o = ORIG[k]
    n2, f = n1, 0.0
    A, B = VR[n1], VR[n2]
    T = [A['Ls'] * (1 - f) + B['Ls'] * f, A['Cs'] * (1 - f) + B['Cs'] * f, A['Rs'] * (1 - f) + B['Rs'] * f]
    S = [o['Ls'], o['Cs'], o['Rs']]
    # acima da testa as linhas afinam até a ponta do oval; o crânio ali é o da altura da têmpora
    yr = int(max(o['y0p'], A['y0p']) + 70)
    yy = np.clip(np.arange(H), yr, None)
    T = [t[yy] for t in T]; S = [s[yy] for s in S]
    # as bordas do mapa ficam suaves (sem quina) para o swoosh não dobrar: suaviza a diferença na vertical
    D = [suave1d(t - s, 12) for t, s in zip(T, S)]
    T = [s + d for s, d in zip(S, D)]
    xx = np.arange(W, dtype=np.float32)[None, :].repeat(H, 0)
    Tm = [t[:, None].astype(np.float32) for t in T]; Sm = [s[:, None].astype(np.float32) for s in S]
    mx = mapa_np(xx, Tm, Sm).astype(np.float32)
    # transição suave no contorno: a quina do mapa por trechos vira uma rampa de ~24 px
    mx = cv2.GaussianBlur(mx, (0, 0), 6)
    my = np.arange(H, dtype=np.float32)[:, None].repeat(W, 1)
    c = o['cab']; a = c[..., 3]
    pm = cv2.remap(np.dstack([c[..., :3] * a[..., None], a]).astype(np.float32), mx, my, cv2.INTER_LINEAR, borderValue=0)
    a2 = pm[..., 3]
    cab = np.dstack([np.where(a2[..., None] > 1e-3, pm[..., :3] / np.maximum(a2[..., None], 1e-3), 0), a2])
    rm = lambda m: cv2.remap(m.astype(np.float32), mx, my, cv2.INTER_LINEAR) > 0.5
    rosto_w, oval_w, cabelo_w = rm(o['rosto']), rm(o['oval']), rm(o['cabelo'])
    # raiz: cabeça = rosto deformado U rosto espelhado que aparece neste ângulo (o que for maior)
    cabeca = rosto_w | (A['rosto'] if f < 0.5 else B['rosto'])
    raiz, _, _ = raiz_de(cabeca, oval_w)
    emissor = cv2.GaussianBlur(np.where(cabelo_w, cab[..., 3], 0).astype(np.float32), (0, 0), 10)
    dx = mx - xx
    print('cabelo', k, '-> crânio de', n1, n2, round(f, 2), '| desloc. px min/max', round(float(dx.min()), 1), round(float(dx.max()), 1))
    return dict(cab=cab, raiz=raiz, emissor=emissor, sig_f=(A if f < 0.5 else B)['sig_f'], warp=dx)


def espelha_cabelo(k):
    o = ORIG[k]
    return dict(cab=esp_rgba(o['cab']), raiz=esp_f(o['raiz']), emissor=esp_f(o['emissor']), cabelo=esp_m(o['cabelo']),
                sig_f=esp_f(o['sig_f']))


def cabelo_de(k):
    if k in ALVO:
        return dict(ORIG[ALVO[k][0]], **ajusta_cabelo(k))
    if k in ESPELHO:
        return espelha_cabelo(ESPELHO[k])
    return ORIG[k]


VC = {k: cabelo_de(k) for k in CABELOS}


def salva(arq, rgba):
    cv2.imwrite(os.path.join(CAM, arq), cv2.cvtColor(np.clip(rgba, 0, 255).astype(np.uint8), cv2.COLOR_RGBA2BGRA))


for k in ROSTOS:
    v = VR[k]; salva(k + '-rosto.png', np.dstack([v['ros'][..., :3], v['ros'][..., 3] * 255]))
for i, k in enumerate(CABELOS):
    v = VC[k]; salva(k + '-cabelo.png', np.dstack([v['cab'][..., :3], v['cab'][..., 3] * 255]))
    # aux da chave i: R raiz, G emissor (do cabelo i), B sigilo (do rosto i; o shader só lê o da frente)
    cv2.imwrite(os.path.join(CAM, k + '-aux.png'), np.dstack([VR[ROSTOS[i]]['sig_f'] * 255, v['emissor'] * 255, v['raiz'] * 255]).clip(0, 255).astype(np.uint8))
V = VC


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


for i in range(len(CABELOS) - 1):
    a, b = CABELOS[i], CABELOS[i + 1]
    fab, fba = fluxo(a, b), fluxo(b, a)
    print('fluxo', a, b, 'max uv', round(float(grava_fluxo(fab, f'flu-{i}-f.png')), 3), round(float(grava_fluxo(fba, f'flu-{i}-t.png')), 3))

# ---- v4: fluxo RESIDUAL do rosto entre vistas vizinhas ----
# O mapa por linha (L, C, R) alinha o oval, mas não o aro, os brilhos e a orelha: no meio da troca ficavam dois contornos.
# Para cada par (A, B): A é levado às linhas de B (A_B), e o fluxo DIS A_B <-> B (no quadro de B) é o que falta alinhar.
# O shader leva o ponto ao quadro de B, anda f (ou 1-f) desse fluxo, e só então volta para A: as duas vistas chegam
# com o mesmo contorno, e a troca pode ser longa sem casca.
FMAXR = 0.10


def leva_linhas(v, de, para):
    """imagem RGBA (cor, alfa 0..1) da vista v redesenhada nas linhas de outra vista: out(x) = v(mapa(x, para, de))."""
    xx = np.arange(W, dtype=np.float32)[None, :].repeat(H, 0)
    S = [de['Ls'], de['Cs'], de['Rs']]; T = [para['Ls'], para['Cs'], para['Rs']]
    mx = mapa_np(xx, [t[:, None].astype(np.float32) for t in T], [s[:, None].astype(np.float32) for s in S]).astype(np.float32)
    my = np.arange(H, dtype=np.float32)[:, None].repeat(W, 1)
    c = v['ros']; a = c[..., 3]
    pm = cv2.remap(np.dstack([c[..., :3] * a[..., None], a]).astype(np.float32), mx, my, cv2.INTER_LINEAR, borderValue=0)
    return pm  # premultiplicado


def img_rosto(pm):
    lum = 0.299 * pm[..., 0] + 0.587 * pm[..., 1] + 0.114 * pm[..., 2]
    g = np.clip(lum * 1.6, 0, 200) + pm[..., 3] * 55
    return cv2.resize(np.clip(g, 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA), cv2.resize(pm[..., 3], (512, 512), interpolation=cv2.INTER_AREA)


disr = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
disr.setPatchSize(12); disr.setPatchStride(3); disr.setGradientDescentIterations(25)
disr.setVariationalRefinementAlpha(30.0); disr.setVariationalRefinementIterations(10)


def fluxo_r(ga, gb, aa):
    fl = disr.calc(ga, gb, None)
    peso = np.clip(aa, 0, 1).astype(np.float32) + 1e-3
    f1 = suave(fl, peso, 11)
    f2 = suave(fl, peso, 30)
    m = cv2.GaussianBlur(np.clip(aa * 1.5, 0, 1), (0, 0), 4)[..., None]
    fl = f1 * m + f2 * (1 - m)
    return cv2.resize(fl, (256, 256), interpolation=cv2.INTER_AREA) / 512.0


def grava_fr(fl, arq):
    e = np.clip(fl / (2 * FMAXR) + 0.5, 0, 1) * 255
    img = np.dstack([e[..., 0], e[..., 1], np.full(e.shape[:2], 128.0)])
    cv2.imwrite(os.path.join(CAM, arq), np.round(img[..., ::-1]).astype(np.uint8))
    return np.abs(fl).max()


for i in range(len(ROSTOS) - 1):
    A, B = VR[ROSTOS[i]], VR[ROSTOS[i + 1]]
    AB = leva_linhas(A, A, B)
    pmB = np.dstack([B['ros'][..., :3] * B['ros'][..., 3:4], B['ros'][..., 3]])
    gA, aA = img_rosto(AB); gB, aB = img_rosto(pmB)
    fab, fba = fluxo_r(gA, gB, aA), fluxo_r(gB, gA, aB)
    print('fluxo rosto', ROSTOS[i], ROSTOS[i + 1], 'max uv', round(float(grava_fr(fab, f'fr-{i}-f.png')), 3), round(float(grava_fr(fba, f'fr-{i}-t.png')), 3))

# chaves = rostos (linhas, sigilo, ângulos do rosto); chaves_cab = cabelos (+ aux e fluxos), cada um com seu ângulo
# troca do cabelo por par (centro, meia-largura em fração do intervalo). Os pares da mesma família de arte trocam devagar,
# levados pelo fluxo. O par frente+12 -> e34esq muda de família (a mecha branca troca de lado): a troca é curta e fica
# em ~25 graus, faixa que o roteiro só atravessa depressa (a antecipação para em +20 e o assentamento perto de 0).
TROCA_CAB = [[0.5, 0.30, 0]] * (len(CABELOS) - 1)
TROCA_CAB[4] = [0.625, 0.33, 1]  # troca por labareda (ver o shader), entre ~19 e ~33 graus
json.dump({'troca_cab': TROCA_CAB, 'chaves': ROSTOS, 'angulos': ANG_ROS, 'chaves_cab': CABELOS, 'angulos_cab': ANG_CAB, 'eixo_x': X0, 'nr': NR, 'fmax': FMAX, 'fmaxr': FMAXR,
           'linhas': [{'y0': VR[k]['y0'], 'y1': VR[k]['y1'], 'lcr': VR[k]['lin']} for k in ROSTOS],
           'info': {k: VR[k]['info'] for k in ROSTOS}}, open(os.path.join(FIN, 'linhas.json'), 'w'), indent=0)

# ---- prova: rosto i (verde) sobre cabelo i (vermelho) no mesmo ângulo de par, sigilo e linhas L/C/R do rosto ----
tiras = []
for i in range(len(ROSTOS)):
    v, c = VR[ROSTOS[i]], VC[CABELOS[i]]
    p = np.zeros((H, W, 3), np.float32)
    p[..., 2] = c['cab'][..., 3] * 160
    p[..., 1] = v['ros'][..., 3] * 120
    p[v['oval']] += (0, 40, 40)
    p[v['sig']] = (255, 255, 255)
    for y in range(v['y0p'], v['y1p'] + 1, 3):
        for x, cor in ((v['Ls'][y], (255, 255, 0)), (v['Cs'][y], (0, 255, 255)), (v['Rs'][y], (255, 0, 255))):
            xi = int(round(x))
            if 0 <= xi < W:
                p[y, max(0, xi - 1):xi + 2] = cor
    xi = int(round(X0)); p[:, xi:xi + 1] = (0, 128, 255)
    tiras.append(cv2.resize(p, (300, 300), interpolation=cv2.INTER_AREA))
cv2.imwrite(os.path.join(FIN, 'prova-camadas.png'), np.hstack(tiras).clip(0, 255).astype(np.uint8))
print('ok')
