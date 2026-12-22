# Camadas do giro curto do Omni (yaw ate ~20 graus, aceno e rolagem). Tudo sai da propria B2 (nada de arte nova).
# Entra (mesma pasta): rig-cabelo.png, rig-face.png, rig-perfil.json, b2-rosto.png  (copias do rig-cola)
# Sai:
#   curto-cabelo.png  RGBA  cabelo do rig-cola + o buraco embaixo do rosto preenchido (so ate y=0.58): o rosto cobre;
#                           no lado que se afasta, o que aparece na borda e cabelo, nunca fundo
#   curto-alt.png     RGB   ALTURA do cabelo (z na cabeca) em 16 bits (G alto, B baixo; (z + 0.25) / 0.5):
#                           dentro da pegada do cranio = a MESMA superficie do cranio do shader (raiz colada no couro);
#                           fora = cai com inclinacao <= K e assenta atras do eixo (massa de tras com paralaxe propria)
#   curto-sombra.png  cinza sombra de contato que o cabelo faz na testa e nas temporas (espaco do rosto)
#   curto-mechas.png  RGBA  mechas da temporada por cima da borda do rosto (espaco do rosto)
# Uso: python -E -P curto-camadas.py <pasta>
import sys, os, json
import cv2
import numpy as np

p = sys.argv[1]
PER = json.load(open(os.path.join(p, 'rig-perfil.json')))
cab = cv2.imread(os.path.join(p, 'rig-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
fac = cv2.imread(os.path.join(p, 'rig-face.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
ros = cv2.imread(os.path.join(p, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
H, W = cab.shape[:2]
a_cab = cab[..., 3] / 255.0
a_ros = ros[..., 3] / 255.0
sst = lambda a, b, x: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1))

# ---------- cranio: identico ao shader (perfil por linha + domo + afinamento do queixo) ----------
SK0, SK1, DOMO_Y, DOMO_R = 0.22, 0.94, 0.40, 0.18
pa = np.array(PER['cxhw'], np.float64)
def cranio(y):
    f = np.clip((y - PER['y0']) / (PER['y1'] - PER['y0']), 0, 1) * (PER['n'] - 1)
    i = np.floor(f).astype(int); j = np.minimum(i + 1, PER['n'] - 1); fr = f - i
    pf = pa[i] * (1 - fr)[..., None] + pa[j] * fr[..., None]
    q = (DOMO_Y - y) / DOMO_R
    dm = np.where(y < DOMO_Y, np.sqrt(np.clip(1 - q * q, 0, 1)), 1.0)
    tp = 1 - 0.55 * sst(0.76, 0.945, y)
    return pf[..., 0], np.maximum(pf[..., 1] * dm, 1e-4), np.maximum(pf[..., 2] * dm * tp, 1e-4), 0.03 * sst(0.52, 0.92, y)

def altura(N, K):
    ys = (np.arange(N) + 0.5) / N
    xs = (np.arange(N) + 0.5) / N
    cx, hw, hd, cw = cranio(ys)
    ex = (xs[None, :] - cx[:, None]) / hw[:, None]
    dentro = (np.abs(ex) < 1) & (ys[:, None] > SK0) & (ys[:, None] < SK1)
    zs = cw[:, None] + hd[:, None] * np.sqrt(np.clip(1 - ex * ex, 0, 1))
    # VOLUME: onde ha cabelo pintado fora do rosto, a folha sobe acima do couro (0 na linha do cabelo = raiz colada,
    # ate ESP a DV dela). No lado que se afasta esse volume passa na frente do canto da testa (nada de capacete).
    face = cv2.resize((a_ros > 0.5).astype(np.uint8), (N, N), interpolation=cv2.INTER_NEAREST)
    dist = cv2.distanceTransform(1 - face, cv2.DIST_L2, 5) / N
    cabm = cv2.resize(a_cab, (N, N), interpolation=cv2.INTER_AREA)
    sobe = ESP * sst(0.0, DV, dist) * sst(0.3, 0.9, cabm)
    zs = zs + np.where(dentro, sobe, 0.0)
    f = np.where(dentro, zs, -1.0).astype(np.float32)
    # envelope de Lipschitz (so sobe): max_q f(q) - K |p - q|  (vizinhanca 3x3 repetida = metrica de Chebyshev)
    env = f.copy(); passo = np.float32(K / N); k3 = np.ones((3, 3), np.uint8)
    for it in range(2 * N):
        nv = np.maximum(env, cv2.dilate(env, k3) - passo)
        if it % 16 == 0 and np.abs(nv - env).max() < 1e-7: env = nv; break
        env = nv
    # chao: a massa de fora assenta logo atras do eixo do pescoco (z=-0.035); as mechas laterais de baixo um tico mais
    # para tras (andam ao contrario do rosto). Chao suave (inclinacao << K) = continua K-Lipschitz.
    X, Y = np.meshgrid(xs, ys)
    lado = np.clip((np.abs(X - 0.505) - 0.15) / 0.12, 0, 1) * sst(0.30, 0.50, Y)
    chao = -0.04 - 0.035 * lado
    chao = cv2.GaussianBlur(chao.astype(np.float32), (0, 0), N / 40)
    z = np.maximum(env, chao)
    # dentro do rosto a folha e o couro exato (o envelope nao pode inflar o volume para cima da pintura da face)
    # (transicao suave para dentro: sem penhasco, o ponto fixo do raio converge e a borda nao serrilha)
    din = cv2.distanceTransform(face, cv2.DIST_L2, 5) / N
    fs = np.where(dentro, sst(0.0, 0.03, din), 0.0)
    z = (z * (1 - fs) + zs * fs).astype(np.float32)
    z = cv2.GaussianBlur(z, (0, 0), max(1.0, N / 400))
    return z, zs, dentro

NA = 512
KL = 1.30
ESP, DV = 0.030, 0.050
z, zs, dentro = altura(NA, KL)
g = np.hypot(*np.gradient(z.astype(np.float64), 1.0 / NA))
print('altura: min %.3f max %.3f | inclinacao max %.3f p99 %.3f (K=%.2f)' % (z.min(), z.max(), g.max(), np.percentile(g, 99), KL))
sub = (z - zs)[dentro]
print('subida sobre o cranio: mediana %.4f p95 %.4f max %.4f' % (np.median(sub), np.percentile(sub, 95), sub.max()))
z16 = np.round(np.clip((z + 0.25) / 0.5, 0, 1) * 65535).astype(np.int64)
cv2.imwrite(os.path.join(p, 'curto-alt.png'), np.dstack([z16 & 255, z16 >> 8, np.zeros_like(z16)]).astype(np.uint8))

# ---------- cabelo: preenche o buraco do rosto (so a parte de cima, onde ha cabelo dos dois lados) ----------
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
buraco = (a_cab < 0.98) & (a_ros > 0.02) & (yy < 0.60 * H)
# O buraco cresce 4 px para engolir a costura pontilhada (pixels de borda semitransparentes e escuros da B2),
# e a cor vem de convolucao normalizada do cabelo opaco em volta: sem a mancha clara de borda dura que aparecia
# na tempora do lado que se afasta quando a cabeca gira.
ki = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
bur_d = cv2.dilate(((a_cab < 0.98) & (a_ros > 0.02)).astype(np.uint8), ki) > 0
bur_d &= (yy < 0.60 * H) & (a_ros > 0.02)
val = ((a_cab > 0.98) & ~bur_d).astype(np.float32)
num = cv2.GaussianBlur(cab[..., :3] * val[..., None], (0, 0), 14)
den = cv2.GaussianBlur(val, (0, 0), 14)[..., None]
num2 = cv2.GaussianBlur(cab[..., :3] * val[..., None], (0, 0), 40)
den2 = cv2.GaussianBlur(val, (0, 0), 40)[..., None]
pint = np.where(den > 0.05, num / np.maximum(den, 1e-4), num2 / np.maximum(den2, 1e-4))
pint = cv2.GaussianBlur(pint.astype(np.float32), (0, 0), 6)
dist_b = cv2.distanceTransform(bur_d.astype(np.uint8), cv2.DIST_L2, 5)
f = (sst(0.0, 4.0, dist_b) * bur_d)[..., None]
a_fill = np.where(buraco | bur_d, 1.0, 0.0) * (1 - sst(0.56, 0.60, yy / H))
a_n = np.maximum(a_cab, a_fill)
cor_n = cab[..., :3] * (1 - f) + pint * f
cv2.imwrite(os.path.join(p, 'curto-cabelo.png'), np.dstack([cor_n, a_n * 255]).clip(0, 255).astype(np.uint8))

# ---------- sombra de contato na testa e nas temporas (o cabelo de fora encosta no rosto) ----------
fora = a_cab * (1 - a_ros)
fonte = np.roll(fora, 5, axis=0)
sh = cv2.GaussianBlur(fonte, (0, 0), 7)
sh = np.clip(sh * 1.5, 0, 1) * a_ros * (1 - sst(0.50, 0.58, yy / H))
cv2.imwrite(os.path.join(p, 'curto-sombra.png'), (sh * 255).clip(0, 255).astype(np.uint8))
print('sombra: max %.2f, px>0.2: %d' % (sh.max(), int((sh > 0.2).sum())))

# ---------- mechas das temporas: pontas do proprio cabelo passando por cima da borda do rosto ----------
m = a_ros > 0.5
Lb = np.full(H, np.nan); Rb = np.full(H, np.nan)
for y in range(H):
    xs_ = np.nonzero(m[y])[0]
    if len(xs_): Lb[y], Rb[y] = xs_.min(), xs_.max()
def bez(p0, p1, p2, t):
    t = t[:, None]
    return (1 - t) ** 2 * p0 + 2 * (1 - t) * t * p1 + t ** 2 * p2
SS = 4
mech = np.zeros((H * SS, W * SS, 4), np.float32)
CESC = np.array([168, 79, 51], np.float32)   # BGR: azul escuro do cabelo
CMED = np.array([219, 143, 102], np.float32)
CFUN = np.array([110, 45, 30], np.float32)
def mecha(raiz, ctrl, ponta, larg, claro_lado):
    t = np.linspace(0, 1, 40)
    p0, p1, p2 = [np.array(v, np.float64) for v in (raiz, ctrl, ponta)]
    c = bez(p0, p1, p2, t)
    tg = np.gradient(c, axis=0); tg /= np.linalg.norm(tg, axis=1, keepdims=True)
    nrm = np.stack([-tg[:, 1], tg[:, 0]], 1)
    w = larg * (1 - t) ** 0.85
    for camada, (escala, desl, cor_) in enumerate(((1.0, 0.0, CFUN), (0.78, 0.0, CESC), (0.34, claro_lado * 0.30, CMED))):
        e1 = c + nrm * (w * escala * (0.5 + desl))[:, None]
        e2 = c - nrm * (w * escala * (0.5 - desl))[:, None]
        poly = np.concatenate([e1, e2[::-1]]) * SS
        msk = np.zeros((H * SS, W * SS), np.uint8)
        cv2.fillPoly(msk, [np.round(poly).astype(np.int32)], 255)
        a = msk.astype(np.float32) / 255
        if camada == 2:  # brilho so na metade da raiz (ponta escura)
            yv = np.arange(H * SS, dtype=np.float32)[:, None] / SS
            a *= np.clip((p2[1] - yv) / max(1.0, (p2[1] - p0[1]) * 0.55), 0, 1)
        mech[..., :3] = mech[..., :3] * (1 - a[..., None]) + cor_ * a[..., None]
        mech[..., 3] = np.maximum(mech[..., 3], a)
# esquerda e direita desenhadas separadas (nao espelhadas): comprimentos e curvas diferentes
for (y0, comp, larg, ang) in ((452, 34, 15, 0.0), (474, 22, 10, 0.12)):
    xr = Lb[y0]
    yt = y0 + comp
    mecha((xr - 8, y0 - 6), (xr - 1, y0 + comp * 0.45), (Lb[int(yt)] + 9 + 6 * ang, yt), larg, -1)
for (y0, comp, larg, ang) in ((448, 28, 13, 0.0), (472, 18, 9, 0.1)):
    xr = Rb[y0]
    yt = y0 + comp
    mecha((xr + 8, y0 - 6), (xr + 1, y0 + comp * 0.5), (Rb[int(yt)] - 8 - 5 * ang, yt), larg, 1)
mech = cv2.resize(mech, (W, H), interpolation=cv2.INTER_AREA)
# cor do cabelo de verdade ali perto, para a mecha nao parecer adesivo
viz = cv2.GaussianBlur(cab[..., :3] * a_cab[..., None], (0, 0), 6) / np.maximum(cv2.GaussianBlur(a_cab, (0, 0), 6), 1e-3)[..., None]
mech[..., :3] = mech[..., :3] * 0.7 + np.clip(viz, 0, 255) * 0.3 * (mech[..., 3:] > 0)
cv2.imwrite(os.path.join(p, 'curto-mechas.png'), np.dstack([mech[..., :3], mech[..., 3] * 255]).clip(0, 255).astype(np.uint8))
print('mechas px', int((mech[..., 3] > 0.5).sum()), 'temporas L', Lb[452], Lb[474], 'R', Rb[448], Rb[472])
