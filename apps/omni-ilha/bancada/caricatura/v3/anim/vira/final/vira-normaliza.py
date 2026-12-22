# Normaliza uma vista gerada para o enquadramento do conjunto A: escala pela distância sigilo->queixo (349 px na frente),
# queixo em y=914 e no x pedido; fundo uniformizado para #141518. Também mede a área do cabelo (para comparar com a frente).
# Uso: python vira-normaliza.py <entrada.png> <saida.png> <queixo_x>
import sys
import cv2
import numpy as np

ent, sai, qx = sys.argv[1], sys.argv[2], float(sys.argv[3])
FUNDO = np.array([0x18, 0x15, 0x14], np.float32)   # BGR
im = cv2.imread(ent).astype(np.float32)
H, W = im.shape[:2]
bg = np.median(np.concatenate([im[:40, :40].reshape(-1, 3), im[-40:, -40:].reshape(-1, 3), im[:40, -40:].reshape(-1, 3)]), 0)
dif = np.abs(im - bg).max(2)
sil = (dif > 10).astype(np.uint8)
sil = cv2.morphologyEx(sil, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
n, rot, est, _ = cv2.connectedComponentsWithStats(sil)
sil = rot == 1 + np.argmax(est[1:, cv2.CC_STAT_AREA])
ys, xs = np.nonzero(sil)
yq = ys.max(); xq = xs[ys >= yq - 3].mean()
B, G, R = im[..., 0], im[..., 1], im[..., 2]
cia = ((B > 190) & (G > 170) & (R < 160) & (B - R > 60)).astype(np.uint8)
cia[:int(H * 0.30)] = 0; cia[int(H * 0.80):] = 0
lum0 = 0.299 * R + 0.587 * G + 0.114 * B
esc = cv2.morphologyEx(((lum0 < 50) & (cv2.erode(sil.astype(np.uint8), np.ones((15, 15), np.uint8)) > 0)).astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
n0, r0, e0, _ = cv2.connectedComponentsWithStats(esc)
esc = (r0 == 1 + np.argmax(e0[1:, cv2.CC_STAT_AREA])).astype(np.uint8)
inv = (1 - esc).copy(); cc = np.zeros((H + 2, W + 2), np.uint8); cv2.floodFill(inv, cc, (0, 0), 2)
rost = (esc == 1) | (inv == 1)
cia = (lum0 > 190).astype(np.uint8); cia[:int(H * 0.30)] = 0; cia[int(H * 0.80):] = 0
cia &= (cv2.blur(lum0, (25, 25)) < 100).astype(np.uint8)
n, rot, est, cen = cv2.connectedComponentsWithStats(cv2.dilate(cia, np.ones((5, 5), np.uint8)))
k = 1 + np.argmax(est[1:, cv2.CC_STAT_AREA])
sy = cen[k][1]; sx = cen[k][0]
ytop = ys.min()
s = float(sys.argv[4]) / (yq - ytop) if len(sys.argv) > 4 else 1.0   # altura topo->queixo desejada
M = np.float32([[s, 0, qx - s * xq], [0, s, 914 - s * yq]])
a = np.clip((dif - 6) / 22, 0, 1)[..., None]
im2 = im * a + FUNDO * (1 - a)
out = cv2.warpAffine(im2, M, (1024, 1024), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_CONSTANT, borderValue=FUNDO.tolist())
cv2.imwrite(sai, np.clip(out, 0, 255).astype(np.uint8))
# área de cabelo aproximada (azul/branco acima do rosto) depois de normalizar
o = out.astype(np.float32); b, g, r = o[..., 0], o[..., 1], o[..., 2]
lum = 0.299 * r + 0.587 * g + 0.114 * b
cab = (((b > 80) & (b - r > 55)) | (lum > 175))
print(f'{ent}: altura {yq - ytop} escala {s:.4f} queixo ({xq:.0f},{yq}) sigilo ({sx:.0f},{sy:.0f}) -> cabelo_px {int(cab.sum())}')
