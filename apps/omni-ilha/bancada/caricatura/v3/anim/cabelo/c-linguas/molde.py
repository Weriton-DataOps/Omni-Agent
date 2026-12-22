# Gera c-linguas-molde.png (512 px, RGB sem alfa) a partir da pintura do cabelo do B2:
#   R = distancia com sinal da silhueta do cabelo (0,5 na borda; >0,5 dentro; +-96 px da arte de 1024 = 0..1)
#   G = indice de tom da pintura (0 = quase preto das orelhas, 0,125 / 0,375 / 0,625 / 0,875 = os 4 tons da paleta),
#       sem as estrelinhas e esticado um pouco para fora da borda (para o borrado do mipmap nao escurecer a beira)
#   B = estrelinhas pintadas (mascara)
# Uso: python molde.py <pasta>
import sys, os
import cv2
import numpy as np

pasta = sys.argv[1]
im = cv2.imread(os.path.join(pasta, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
H, W = im.shape[:2]
a = im[..., 3] / 255.0
B, G, R = im[..., 0], im[..., 1], im[..., 2]
lum = 0.299 * R + 0.587 * G + 0.114 * B

# silhueta e distancia com sinal (px da arte)
m = (a > 0.5).astype(np.uint8)
d_in = cv2.distanceTransform(m, cv2.DIST_L2, 5)
d_out = cv2.distanceTransform(1 - m, cv2.DIST_L2, 5)
sdf = d_in - d_out
r_ch = np.clip(0.5 + sdf / 192.0, 0, 1)

# estrelinhas: claras, pequenas, sobre fundo azul (a abertura morfologica tira o que e pequeno)
ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (27, 27))
aberto = cv2.morphologyEx(lum, cv2.MORPH_OPEN, ker)
topo = lum - aberto
est = ((topo > 75) & (lum > 195) & (aberto < 135) & (m > 0)).astype(np.uint8)
n, rot, st, _ = cv2.connectedComponentsWithStats(est)
for i in range(1, n):
    if st[i, cv2.CC_STAT_AREA] > 500:
        est[rot == i] = 0
print('estrelinhas', n - 1, 'px', int(est.sum()))
est_f = cv2.GaussianBlur(est.astype(np.float32), (0, 0), 1.2)
est_f = np.clip(est_f * 1.8, 0, 1)
lum_t = np.where(cv2.dilate(est, np.ones((7, 7), np.uint8)) > 0, aberto, lum)

# luminancia -> indice de tom (paleta medida por k-means: 57 / 88 / 143 / 229)
xs = [0, 25, 57, 88, 143, 229, 255]
ys = [0.0, 0.0, 0.125, 0.375, 0.625, 0.875, 0.95]
tom = np.interp(lum_t, xs, ys).astype(np.float32)
# estende o tom para fora da silhueta (faixa de ~40 px) para o mipmap nao puxar a beira para o escuro
fora = (m == 0).astype(np.uint8) * 255
tom8 = (tom * 255).clip(0, 255).astype(np.uint8)
tom8 = cv2.inpaint(tom8, fora, 9, cv2.INPAINT_TELEA)
tom = tom8.astype(np.float32) / 255.0

out = np.dstack([est_f * 255, tom * 255, r_ch * 255])  # BGR: B=estrelas, G=tom, R=sdf
out = cv2.resize(out, (512, 512), interpolation=cv2.INTER_AREA)
cv2.imwrite(os.path.join(pasta, 'c-linguas-molde.png'), out.clip(0, 255).astype(np.uint8))
# ---- penacho: para onde a materia das pontas sobe depois de sair da pintura ----
# E(x,y) = max sobre dy (sdf das pontas em (x, y+dy) - queda*dy): cone que afina para cima acima de cada ponta.
# G = altura (0..1) de onde veio o maximo (idade da fumaca: vento, baforada atrasada e escurecimento)
aux = cv2.imread(os.path.join(pasta, 'b2-aux.png'), cv2.IMREAD_COLOR).astype(np.float32)
raiz = aux[..., 2] / 255.0
we = np.clip((raiz - 0.36) / (0.70 - 0.36), 0, 1)
we = we * we * (3 - 2 * we)
base = np.where(we > 0.02, np.minimum(sdf, 14.0) * we + (1 - we) * -70.0, -70.0).astype(np.float32)
ALT, QUEDA = 160, 0.165
E = np.full_like(base, -70.0)
Hh = np.zeros_like(base)
for dy in range(0, ALT + 1, 2):
    sh = np.full_like(base, -70.0)
    sh[:H - dy] = base[dy:]          # o que esta dy px abaixo
    v = sh - QUEDA * dy
    mais = v > E
    E = np.where(mais, v, E)
    Hh = np.where(mais, dy / ALT, Hh)
E = cv2.GaussianBlur(E, (0, 0), 4.0)
Hh = cv2.GaussianBlur(Hh, (0, 0), 6.0)
E = np.maximum(E, -70.0)
pen = np.dstack([np.zeros_like(E), Hh * 255, np.clip(0.5 + (E / 1024.0) / 0.2, 0, 1) * 255])  # BGR: R=E, G=altura
pen = cv2.resize(pen, (512, 512), interpolation=cv2.INTER_AREA)
cv2.imwrite(os.path.join(pasta, 'c-linguas-penacho.png'), pen.clip(0, 255).astype(np.uint8))
cv2.imwrite(os.path.join(pasta, 'penacho-prova.png'), cv2.resize(np.dstack([(E > -20) * 90 + (E > 0) * 120, Hh * 255, (m > 0) * 255]), (512, 512)).clip(0, 255).astype(np.uint8))

# prova visual
prova = np.dstack([est_f * 255, tom * 255 * m, (r_ch > 0.5) * 120 + (np.abs(sdf) < 2) * 135])
cv2.imwrite(os.path.join(pasta, 'molde-prova.png'), cv2.resize(prova, (512, 512)).clip(0, 255).astype(np.uint8))
print('ok')
