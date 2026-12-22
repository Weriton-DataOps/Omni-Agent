# Corta o cabelo do B2 (e das vistas desenhadas) em mechas de chama e empacota num atlas para os cards 3D.
#   F = frente: b2-cabelo.png (o cabelo exato do B2, com o pedaço atrás do rosto já pintado)
#   B = nuca:   vistas-c/costas180-pro.png
#   L = lado esquerdo da arte (aparece em yaw +90): vistas-b/recorte1024-5-perfil-dir.png
#   R = lado direito da arte (aparece em yaw -90):  vistas-b/recorte1024-1-perfil-esq.png
# Cada mecha vira um card plano ancorado na raiz (ponto 3D no couro/volume do cabelo), com uma margem de pixels
# reais da vizinha (não inventados) para tapar fresta de paralaxe. Saída: elem-atlas.png, elem-atlas-aux.png, elem-cards.json
# Uso: python -E -P pecas.py <pasta_anim> <pasta_elem>
import sys, os, json
import cv2
import numpy as np

anim, elem = sys.argv[1], sys.argv[2]
H = 1024
CX0 = 0.5045
PISO = 0.30
EXT = 40          # margem (px) de pixels reais da vizinha
PAD = 4
rng = np.random.default_rng(7)

zfrente = np.load(os.path.join(elem, 'elem-zfrente.npy'))
zfundo = np.load(os.path.join(elem, 'elem-zfundo.npy'))
lado = np.load(os.path.join(elem, 'elem-lado.npy'))
CF, CB, CW = np.load(os.path.join(elem, 'elem-casca.npy'))   # cascas (elem-casca.py): a mesma superfície do shader
# volume do cabelo (elipsoide que abraça a silhueta de frente e de perfil)
VC = np.array([CX0, 0.43, -0.02])
VS = np.array([0.33, 0.37, 0.235])


def vol(x, y, z=None):
    """meia-profundidade (se z None) ou meia-largura do volume na posição"""
    dx, dy = (x - VC[0]) / VS[0], (y - VC[1]) / VS[1]
    if z is None:
        return VS[2] * np.sqrt(max(0.0, 1 - dx * dx - dy * dy))
    dz = (z - VC[2]) / VS[2]
    return VS[0] * np.sqrt(max(0.0, 1 - dy * dy - dz * dz))


def fundo_de(im):
    c = np.concatenate([im[:40, :40].reshape(-1, 3), im[:40, -40:].reshape(-1, 3), im[-40:, :40].reshape(-1, 3)])
    return np.median(c, axis=0)


def tira_pequenos(m, minimo):
    n, rot, est, _ = cv2.connectedComponentsWithStats(m.astype(np.uint8), 8)
    ok = np.zeros(n, bool)
    ok[1:] = est[1:, cv2.CC_STAT_AREA] >= minimo
    return ok[rot]


def enche_buracos(m):
    m8 = m.astype(np.uint8) * 255
    f = m8.copy()
    mask = np.zeros((m.shape[0] + 2, m.shape[1] + 2), np.uint8)
    cv2.floodFill(f, mask, (0, 0), 255)
    return m | (f == 0)


def cabelo_da_vista(caminho):
    """alpha (0..1) e cor reta (BGR float 0..255) do cabelo de uma vista desenhada sobre fundo escuro"""
    im = cv2.imread(caminho, cv2.IMREAD_COLOR).astype(np.float32)
    bg = fundo_de(im)
    b, g, r = im[..., 0], im[..., 1], im[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    dif = np.abs(im - bg).max(axis=2)
    nucleo = ((lum > 52) & ((b - r) > 38)) | ((lum > 150) & (dif > 60))
    nucleo = cv2.morphologyEx(nucleo.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))) > 0
    nucleo = tira_pequenos(nucleo, 1500)
    nucleo = enche_buracos(nucleo)
    perto = cv2.dilate(nucleo.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))) > 0
    a = np.clip((dif - 6) / 40.0, 0, 1) * perto
    dentro = cv2.erode(nucleo.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0
    a = np.where(dentro, 1.0, a)
    cor = bg + (im - bg) / np.maximum(a, 0.08)[..., None]
    cor = np.clip(cor, 0, 255)
    escuro = (lum < 48) & (dif > 6)   # obsidiana (rosto, orelha, pescoço)
    return a.astype(np.float32), cor, escuro, im


def raiz_de(nucleo_cabeca):
    d = cv2.distanceTransform((~nucleo_cabeca).astype(np.uint8), cv2.DIST_L2, 5)
    return np.clip(d / 330.0, 0, 1).astype(np.float32)


def elipse(cx, cy, ax, ay):
    m = np.zeros((H, H), np.uint8)
    cv2.ellipse(m, (cx, cy), (ax, ay), 0, 0, 360, 1, -1)
    return m > 0


def corta(alpha, cor, K, semente):
    """divide o cabelo em K mechas: k-means nas posições + watershed na cor (corta na beirada das chamas)"""
    ys, xs = np.nonzero(alpha > 0.5)
    sel = rng.choice(len(xs), min(len(xs), 40000), replace=False)
    pts = np.stack([xs[sel], ys[sel] * 1.15], 1).astype(np.float32)
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 60, 0.5)
    cv2.setRNGSeed(semente)
    _, _, cen = cv2.kmeans(pts, K, None, crit, 6, cv2.KMEANS_PP_CENTERS)
    mk = np.zeros((H, H), np.int32)
    for i, (cx, cy) in enumerate(cen):
        cy = cy / 1.15
        j = np.argmin((xs - cx) ** 2 + (ys - cy) ** 2)
        cv2.circle(mk, (int(xs[j]), int(ys[j])), 6, i + 1, -1)
    fora = cv2.dilate((alpha > 0.003).astype(np.uint8), np.ones((15, 15), np.uint8)) == 0
    mk[fora] = K + 1
    img8 = np.clip(cor * np.clip(alpha, 0, 1)[..., None] + 20 * (1 - alpha[..., None]), 0, 255).astype(np.uint8)
    img8 = cv2.GaussianBlur(img8, (0, 0), 1.2)
    lab = cv2.watershed(img8, mk.copy())
    valido = (lab >= 1) & (lab <= K)
    for _ in range(12):
        if valido[alpha > 0.003].all():
            break
        cresce = cv2.dilate(np.where(valido, lab, 0).astype(np.float32), np.ones((3, 3), np.uint8)).astype(np.int32)
        novo = (~valido) & (cresce > 0)
        lab = np.where(novo, cresce, lab)
        valido = (lab >= 1) & (lab <= K)
    lab = np.where(valido, lab, 0)
    return lab


cards = []
blocos = []   # (cor RGBA uint8, aux RGBA uint8) por card, na ordem de cards


def junta(nome, alpha, cor, raiz, emissor, sobrosto, lab, K, posicao, U, N, recorte=None):
    """posicao(ax, ay) -> anchor 3D; recorte(alpha_card, x0, y0, ax, ay, A) -> alpha recortado"""
    for k in range(1, K + 1):
        nuc = (lab == k) & (alpha > 0.003)
        if nuc.sum() < 300:
            continue
        d = cv2.distanceTransform((~nuc).astype(np.uint8), cv2.DIST_L2, 5)
        ext = (d <= EXT) & (alpha > 0.95)
        pena = np.clip((EXT - d) / 20.0, 0, 1)
        acard = np.where(nuc, alpha, np.where(ext, alpha * pena, 0))
        emi = np.where(d <= EXT, emissor, 0)
        cobre = (acard > 0.003) | (emi > 0.02)
        ys, xs = np.nonzero(cobre)
        x0, x1 = max(0, xs.min() - PAD), min(H, xs.max() + 1 + PAD)
        y0, y1 = max(0, ys.min() - PAD), min(H, ys.max() + 1 + PAD)
        # raiz da mecha: média dos pixels do núcleo mais perto do couro
        yk, xk = np.nonzero(nuc)
        rv = raiz[yk, xk]
        lim = np.percentile(rv, 6)
        sel = rv <= lim
        ax, ay = float(xk[sel].mean()), float(yk[sel].mean())
        A = posicao(ax, ay)
        # plano do card: tangente horizontal do volume na âncora, puxada para a direção da casca; k = largura de tela
        # do eixo na vista de projeto (o shader divide por k: na vista de projeto o card é a arte exata)
        Us = np.array([U[0], U[2]], float)
        nh = np.array([(A[0] - VC[0]) / VS[0] ** 2, (A[2] - VC[2]) / VS[2] ** 2])
        nh = nh / max(np.linalg.norm(nh), 1e-9)
        tg = np.array([-nh[1], nh[0]])
        if tg @ Us < 0:
            tg = -tg
        uu = 0.45 * Us + 0.55 * tg
        uu = uu / np.linalg.norm(uu)
        if uu @ Us < 0.55 or nome in ('L', 'R'):   # perfis: plano puro (de quina em yaw 0, não aparecem de frente)
            uu = Us
        Uc = [round(float(uu[0]), 5), 0.0, round(float(uu[1]), 5)]
        kc = round(float(uu @ Us), 5)
        Nc = [round(-Uc[2], 5), 0.0, round(Uc[0], 5)]
        if recorte is not None:
            acard = recorte(acard, ax, ay, A, Uc[0] / kc)
        sub = (slice(y0, y1), slice(x0, x1))
        rgba = np.zeros((y1 - y0, x1 - x0, 4), np.uint8)
        rgba[..., :3] = np.clip(cor[sub], 0, 255).astype(np.uint8)
        rgba[..., 3] = np.clip(acard[sub] * 255, 0, 255).astype(np.uint8)
        aux = np.zeros_like(rgba)
        aux[..., 0] = np.clip(sobrosto[sub] * 255, 0, 255).astype(np.uint8)   # B = debaixo do rosto
        aux[..., 1] = np.clip(emi[sub] * 255, 0, 255).astype(np.uint8)        # G = emissor
        aux[..., 2] = np.clip(raiz[sub] * 255, 0, 255).astype(np.uint8)       # R = raiz
        aux[..., 3] = 255
        cards.append({'c': nome, 'a': [round(float(v), 5) for v in A], 's': [round(ax / H, 5), round(ay / H, 5)],
                      'r': [x0 / H, y0 / H, x1 / H, y1 / H], 'u': Uc, 'k': kc, 'n': Nc, 'area': int(nuc.sum())})
        blocos.append((rgba, aux))


# ---------------- F: o cabelo do B2 ----------------
cab = cv2.imread(os.path.join(anim, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
auxb2 = cv2.imread(os.path.join(anim, 'b2-aux.png'), cv2.IMREAD_COLOR).astype(np.float32) / 255
ros = cv2.imread(os.path.join(anim, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
aF = cab[..., 3] / 255
corF = cab[..., :3]
raizF, emiF = auxb2[..., 2], auxb2[..., 1]
sobF = ros[..., 3] / 255
labF = corta(aF, corF, 18, 11)


def posF(ax, ay):
    x, y = ax / H, ay / H
    return [x, y, float(CF[int(ay), int(ax)])]


junta('F', aF, corF, raizF, emiF, sobF, labF, 18, posF, [1, 0, 0], [0, 0, 1])

# pegada da arte de frente (cabelo + rosto): o que B, L e R não podem ultrapassar em yaw 0
pegada = np.maximum(aF, sobF)
pegada = cv2.GaussianBlur(cv2.dilate(pegada, np.ones((3, 3), np.uint8)), (0, 0), 1.0)


def recorta_yaw0(xw_de):
    """fx: escala horizontal (com sinal) do card em yaw 0; xw_de(A): x de tela da âncora em yaw 0"""
    def f(acard, ax, ay, A, fx):
        X0 = xw_de(A) * H
        xs = np.arange(H, dtype=np.float32)
        xt = X0 + (xs - ax) * fx                 # coluna de tela de cada coluna do card
        mapx = np.repeat(xt[None, :].astype(np.float32), H, 0)
        mapy = np.repeat(np.arange(H, dtype=np.float32)[:, None], H, 1)
        p = cv2.remap(pegada, mapx, mapy, cv2.INTER_LINEAR, borderValue=0)
        return acard * np.clip(p * 1.2, 0, 1)
    return f


# ---------------- B: nuca (costas180) ----------------
aB, corB, escB, imB = cabelo_da_vista(os.path.join(anim, 'vira', 'vistas-c', 'costas180-pro.png'))
aB[860:] = 0   # pescoço não é cabelo
raizB = raiz_de(elipse(510, 590, 175, 120) | (escB & (np.arange(H)[:, None] > 560)))
emiB = cv2.GaussianBlur(aB, (0, 0), 10)
labB = corta(aB, corB, 14, 23)
XB = 510.0


def posB(ax, ay):
    x, y = CX0 - (ax - XB) / H, ay / H
    return [x, y, float(CB[int(ay), int(np.clip(x * H, 0, H - 1))])]


junta('B', aB, corB, raizB, emiB, np.zeros_like(aB), labB, 14, posB, [-1, 0, 0], [0, 0, -1],
      recorte=recorta_yaw0(lambda A: A[0]))

# ---------------- L e R: perfis ----------------
XV = 517.0


def pos_lado(sinal):
    def f(ax, ay):
        y = ay / H
        z = (ax - XV) / H * (1 if sinal < 0 else -1)
        zi = int(np.clip(z * H + 512, 0, H - 1))
        return [CX0 + sinal * float(CW[int(ay), zi]), y, z]
    return f


aL, corL, escL, imL = cabelo_da_vista(os.path.join(anim, 'vira', 'vistas-b', 'recorte1024-5-perfil-dir.png'))
aL[465:, 680:] = 0   # rosto de perfil (aro e sigilo) não é cabelo
raizL = raiz_de(elipse(600, 560, 140, 95) | escL)
emiL = cv2.GaussianBlur(aL, (0, 0), 10)
labL = corta(aL, corL, 12, 37)
junta('L', aL, corL, raizL, emiL, np.zeros_like(aL), labL, 12, pos_lado(-1), [0, 0, 1], [-1, 0, 0])

aR, corR, escR, imR = cabelo_da_vista(os.path.join(anim, 'vira', 'vistas-b', 'recorte1024-1-perfil-esq.png'))
aR[465:, :344] = 0
raizR = raiz_de(elipse(430, 560, 140, 95) | escR)
emiR = cv2.GaussianBlur(aR, (0, 0), 10)
labR = corta(aR, corR, 12, 41)
junta('R', aR, corR, raizR, emiR, np.zeros_like(aR), labR, 12, pos_lado(1), [0, 0, -1], [1, 0, 0])

# ---------------- atlas (prateleiras) ----------------
LARG = 2048
ordem = sorted(range(len(blocos)), key=lambda i: -blocos[i][0].shape[0])
x = y = alt = 0
pos = {}
for i in ordem:
    h, w = blocos[i][0].shape[:2]
    if x + w > LARG:
        x, y, alt = 0, y + alt + 2, 0
    pos[i] = (x, y)
    x += w + 2
    alt = max(alt, h)
ALT = y + alt
ALT = int(2 ** np.ceil(np.log2(ALT)))
atl = np.zeros((ALT, LARG, 4), np.uint8)
atx = np.zeros((ALT, LARG, 4), np.uint8)
for i, (c, a) in enumerate(blocos):
    px, py = pos[i]
    h, w = c.shape[:2]
    atl[py:py + h, px:px + w] = c
    atx[py:py + h, px:px + w] = a
    cards[i]['t'] = [px / LARG, py / ALT, (px + w) / LARG, (py + h) / ALT]
cv2.imwrite(os.path.join(elem, 'elem-atlas.png'), atl)
cv2.imwrite(os.path.join(elem, 'elem-atlas-aux.png'), atx)
json.dump({'cards': cards, 'atlas': [LARG, ALT], 'piso': PISO}, open(os.path.join(elem, 'elem-cards.json'), 'w'))
print('cards', len(cards), 'atlas', LARG, 'x', ALT, {k: sum(1 for c in cards if c['c'] == k) for k in 'FBLR'})

# ---------------- provas ----------------
def prova(nome, alpha, cor, lab, K, filtro):
    cores = (rng.random((K + 2, 3)) * 200 + 55).astype(np.uint8)
    im = np.clip(cor * alpha[..., None] * 0.55, 0, 255).astype(np.uint8)
    over = cores[np.clip(lab, 0, K + 1)]
    im = np.where((alpha[..., None] > 0.05) & (lab[..., None] > 0), (im * 0.5 + over * 0.5).astype(np.uint8), im)
    for c in cards:
        if c['c'] != filtro:
            continue
        cv2.circle(im, (int(c['s'][0] * H), int(c['s'][1] * H)), 6, (255, 255, 255), -1)
        cv2.putText(im, '%.2f' % c['a'][2] if filtro in 'FB' else '%.2f' % c['a'][0], (int(c['s'][0] * H) + 7, int(c['s'][1] * H)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 255, 255), 1)
    cv2.imwrite(os.path.join(elem, 'prova-pecas-' + nome + '.png'), im)


prova('F', aF, corF, labF, 18, 'F')
prova('B', aB, corB, labB, 14, 'B')
prova('L', aL, corL, labL, 12, 'L')
prova('R', aR, corR, labR, 12, 'R')
