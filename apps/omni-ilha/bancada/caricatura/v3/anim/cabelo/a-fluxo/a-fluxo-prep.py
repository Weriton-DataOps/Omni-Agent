# Pré-cálculo do mapa de fluxo do cabelo (variante a-fluxo).
#   a-fluxo-fluxo.png  RGB 512 px:  R,G = direção*velocidade do escoamento (0,5 = parado; y para baixo, igual à arte)
#                                   B   = distância com sinal até a borda do cabelo (0,5 = borda, ±32 px da arte 1024)
#   a-fluxo-prova-fluxo.png         prova visual (setas sobre o cabelo)
# Também imprime a paleta cel do cabelo (k-means por luminância) para o shader re-quantizar a tinta.
# Uso: python a-fluxo-prep.py <pasta>
import sys, os
import cv2
import numpy as np

pasta = sys.argv[1]
LADO = 512
cab = cv2.imread(os.path.join(pasta, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
ros = cv2.imread(os.path.join(pasta, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
H, W = cab.shape[:2]
A = cab[..., 3] / 255.0
cor = cab[..., :3][..., ::-1]  # RGB
lum = (0.299 * cor[..., 0] + 0.587 * cor[..., 1] + 0.114 * cor[..., 2]) / 255.0
mcab = A > 0.5
mros = ros[..., 3] > 127

# ---- paleta: k-means nos pixels firmes do cabelo, fora da faixa escondida atrás do rosto ----
viz = mcab & (cv2.dilate(mros.astype(np.uint8), np.ones((15, 15), np.uint8)) == 0) & (A > 0.97)
px = cor[viz].reshape(-1, 3).astype(np.float32)
crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 50, 0.5)
_, rot, cen = cv2.kmeans(px, 6, None, crit, 4, cv2.KMEANS_PP_CENTERS)
cnt = np.bincount(rot.ravel(), minlength=6)
lc = 0.299 * cen[:, 0] + 0.587 * cen[:, 1] + 0.114 * cen[:, 2]
ordem = np.argsort(lc)
print('paleta (RGB 0..1, lum, fração):')
for i in ordem:
    c = cen[i] / 255.0
    print('  vec3(%.3f, %.3f, %.3f)  lum %.3f  %.1f%%' % (c[0], c[1], c[2], lc[i] / 255.0, 100 * cnt[i] / cnt.sum()))

# ---- distância da raiz (sem o teto do aux) ----
cranio = np.zeros((H, W), np.uint8)
cv2.ellipse(cranio, (512, 470), (190, 80), 0, 0, 360, 1, -1)
base = (cranio | mros.astype(np.uint8))
D = cv2.distanceTransform((1 - base).astype(np.uint8), cv2.DIST_L2, 5)
Db = cv2.GaussianBlur(D, (0, 0), 8)
gx = cv2.Sobel(Db, cv2.CV_32F, 1, 0, ksize=5)
gy = cv2.Sobel(Db, cv2.CV_32F, 0, 1, ksize=5)
gn = np.sqrt(gx * gx + gy * gy) + 1e-6
gx, gy = gx / gn, gy / gn

# ---- orientação das pinceladas (tensor de estrutura da luminância) ----
lb = cv2.GaussianBlur(np.where(mcab, lum, 0).astype(np.float32), (0, 0), 1.5)
ix = cv2.Sobel(lb, cv2.CV_32F, 1, 0, ksize=3)
iy = cv2.Sobel(lb, cv2.CV_32F, 0, 1, ksize=3)
s = 14
jxx = cv2.GaussianBlur(ix * ix, (0, 0), s)
jxy = cv2.GaussianBlur(ix * iy, (0, 0), s)
jyy = cv2.GaussianBlur(iy * iy, (0, 0), s)
tr = jxx + jyy
det = np.sqrt((jxx - jyy) ** 2 + 4 * jxy * jxy)
coer = (det / (tr + 1e-6)) ** 2
th = 0.5 * np.arctan2(2 * jxy, jxx - jyy) + np.pi / 2  # ao longo da pincelada
vx, vy = np.cos(th), np.sin(th)
# referência: para fora da raiz e para cima
rx, ry = gx * 0.8, gy * 0.8 - 0.7
rn = np.sqrt(rx * rx + ry * ry) + 1e-6
rx, ry = rx / rn, ry / rn
sinal = np.sign(vx * rx + vy * ry + 1e-6)
vx, vy = vx * sinal, vy * sinal
ab = cv2.GaussianBlur(mcab.astype(np.float32), (0, 0), 6)
peso = np.clip(coer * 1.4, 0, 0.85) * ab
fx = rx * (1 - peso) + vx * peso
fy = ry * (1 - peso) + vy * peso
# fora do cabelo: sobe, abrindo um pouco para fora
fora = 1 - ab
ox, oy = gx * 0.45, gy * 0.45 - 1.0
on = np.sqrt(ox * ox + oy * oy) + 1e-6
fx = fx * (1 - fora) + ox / on * fora
fy = fy * (1 - fora) + oy / on * fora
# suaviza o campo (campo áspero rasga a pintura)
fx = cv2.GaussianBlur(fx, (0, 0), 10)
fy = cv2.GaussianBlur(fy, (0, 0), 10)
fn = np.sqrt(fx * fx + fy * fy) + 1e-6
fx, fy = fx / fn, fy / fn
# velocidade: zero na raiz, cresce para as pontas
dn = np.clip(D / 330.0, 0, 1.2)
vel = np.clip((dn - 0.02) / 0.40, 0, 1)
vel = vel * vel * (3 - 2 * vel)
vel = cv2.GaussianBlur(vel, (0, 0), 4)
fx, fy = fx * vel, fy * vel

# ---- distância com sinal até a borda do cabelo ----
mb = mcab.astype(np.uint8)
din = cv2.distanceTransform(mb, cv2.DIST_L2, 5)
dout = cv2.distanceTransform(1 - mb, cv2.DIST_L2, 5)
sdf = din - dout
sdf_e = np.clip(0.5 + sdf / 64.0, 0, 1)

red = lambda x: cv2.resize(x.astype(np.float32), (LADO, LADO), interpolation=cv2.INTER_AREA)
R = np.clip(red(fx) * 0.5 + 0.5, 0, 1)
G = np.clip(red(fy) * 0.5 + 0.5, 0, 1)
B = np.clip(red(sdf_e), 0, 1)
out = np.dstack([B, G, R]) * 255  # cv2 grava BGR: R = fx, G = fy, B = sdf
cv2.imwrite(os.path.join(pasta, 'a-fluxo-fluxo.png'), np.round(out).astype(np.uint8))

# prova: setas
pv = cv2.cvtColor((np.clip(lum, 0, 1) * 200 * mcab).astype(np.uint8), cv2.COLOR_GRAY2BGR)
for y in range(20, H, 32):
    for x in range(20, W, 32):
        if ab[y, x] < 0.05 and D[y, x] > 400:
            continue
        dx, dy = fx[y, x] * 26, fy[y, x] * 26
        cv2.arrowedLine(pv, (x, y), (int(x + dx), int(y + dy)), (60, 220, 255), 1, tipLength=0.35)
cv2.imwrite(os.path.join(pasta, 'a-fluxo-prova-fluxo.png'), pv)
print('ok fluxo', LADO, 'px; coerência média no cabelo %.2f' % float(coer[mcab].mean()))
