"""Variante B: mesma operação nas 9 células.
- tira estrelinhas do fundo
- tira o reflexo cinza do topo do crânio
- fumaça em 3 tons sólidos (silhueta preservada: só recolore pixels que já são fumaça)
"""
import sys
import numpy as np
import cv2
from PIL import Image

src, out = sys.argv[1], sys.argv[2]
rgb = np.array(Image.open(src).convert('RGB'))
H, W = rgb.shape[:2]
hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV).astype(int)
Hh, S, V = hsv[..., 0], hsv[..., 1], hsv[..., 2]
R, G, B = [rgb[..., i].astype(int) for i in range(3)]

COLS = [311.5, 749.5, 1207.5]
SIG_END = [161, 484, 802]          # fim do traço do sigilo por fileira
TOPS = [20, 343, 663]

# ---------- neon (contornos ciano finos) ----------
lumu = rgb.max(axis=2)
cyan_core = ((G > 140) & (G > R + 35) & (Hh <= 103) & (B > 180)).astype(np.uint8)
opened = cv2.morphologyEx(lumu, cv2.MORPH_OPEN, np.ones((7, 7), np.uint8))
thin = ((lumu.astype(int) - opened.astype(int)) > 40).astype(np.uint8)
neon = cv2.dilate(cyan_core | (thin & ((Hh <= 100) & (G > 120)).astype(np.uint8)), np.ones((3, 3), np.uint8))
LABEL = np.zeros((H, W), bool)
for ya, yb in [(304, 332), (628, 656), (948, 978)]:
    LABEL[ya:yb] = True

# ---------- máscara do rosto por célula (flood fill do interior escuro) ----------
face = np.zeros((H, W), np.uint8)
barrier = (lumu > 95).astype(np.uint8)
for ri in range(3):
    for cx in COLS:
        seed = (int(cx) + 14, SIG_END[ri] + 30)  # ao lado do eixo, entre sigilo e boca
        ff = np.zeros((H + 2, W + 2), np.uint8)
        ff[1:-1, 1:-1] = barrier
        img = np.zeros((H, W), np.uint8)
        cv2.floodFill(img, ff, seed, 255, flags=8)
        reg = (img > 0).astype(np.uint8)
        reg = cv2.morphologyEx(reg, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
        face |= reg
# fecha furos (sigilo, bocas)
cnts, _ = cv2.findContours(face, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
face_f = np.zeros_like(face)
cv2.drawContours(face_f, cnts, -1, 1, -1)
print('rostos', len(cnts), 'areas', sorted(int(cv2.contourArea(c)) for c in cnts))

# ---------- reflexo do crânio: cinza pouco saturado na metade de cima do rosto ----------
refl = np.zeros((H, W), np.uint8)
for ri in range(3):
    top_lim = SIG_END[ri] - 25  # acima do anel do sigilo, aprox
    band = np.zeros((H, W), bool); band[:top_lim, :] = True; band[:TOPS[ri], :] = False
    m = (face_f > 0) & band & (V > 40) & (S < 130) & (neon == 0)
    refl |= m.astype(np.uint8)
sig_guard = cv2.dilate(cyan_core, np.ones((9, 9), np.uint8))
refl = cv2.dilate(refl, np.ones((3, 3), np.uint8)) & (1 - neon) & face_f & (1 - sig_guard)

# ---------- estrelinhas: componentes claros, pequenos, pouco saturados no fundo ----------
face_far = cv2.dilate(face_f, np.ones((41, 41), np.uint8))
star_core = ((V > 100) & (S < 70) & (face_far == 0) & ~LABEL).astype(np.uint8)
n, lab, st, _ = cv2.connectedComponentsWithStats(star_core, 8)
stars = np.zeros((H, W), np.uint8)
bgish = (V < 34).astype(np.uint8)
for i in range(1, n):
    x, y, w, h, a = st[i]
    if a > 60 or w > 14 or h > 14: continue
    x0, y0, x1, y1 = max(x - 6, 0), max(y - 6, 0), min(x + w + 6, W), min(y + h + 6, H)
    ring = bgish[y0:y1, x0:x1].mean()
    if ring > 0.6:
        stars[y0 + 3:y1 - 3, x0 + 3:x1 - 3] |= (V[y0 + 3:y1 - 3, x0 + 3:x1 - 3] > 24).astype(np.uint8)
print('estrelas px', int(stars.sum()), 'reflexo px', int(refl.sum()))

work = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
work = cv2.inpaint(work, (refl * 255).astype(np.uint8), 5, cv2.INPAINT_TELEA)
rgb2 = cv2.cvtColor(work, cv2.COLOR_BGR2RGB).astype(float)
# estrelas: cobre com a cor do fundo, borda suave
sa = cv2.GaussianBlur(cv2.dilate(stars, np.ones((3, 3), np.uint8)).astype(np.float32), (0, 0), 1.0)
sa = np.clip(sa * 1.6, 0, 1)[..., None]
rgb2 = rgb2 * (1 - sa) + np.array([18, 18, 19], float) * sa
rgb2 = np.clip(rgb2, 0, 255).astype(np.uint8)

# ---------- fumaça em 3 tons ----------
smoke = ((S > 70) & (V > 44) & (Hh >= 100) & (Hh <= 125) & (face_f == 0) & (neon == 0) & ~LABEL)
smoke |= ((S <= 70) & (V > 150) & (face_f == 0) & (neon == 0) & (Hh >= 95) & ~LABEL)  # miolo claro
# miolo claro de fumaça exige vizinhança de fumaça (não pegar contorno)
smoke = smoke.astype(np.uint8)
smoke = cv2.morphologyEx(smoke, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
Vs = V[smoke > 0]
t1, t2 = np.percentile(Vs, 50), np.percentile(Vs, 84)
print('limiares V', t1, t2)
med = lambda sel: np.median(rgb[sel], axis=0)
lo = (smoke > 0) & (V < t1); mi = (smoke > 0) & (V >= t1) & (V < t2); hi = (smoke > 0) & (V >= t2)
C1, C2, C3 = med(lo), med(mi), med(hi)
print('tons', C1, C2, C3)
# suaviza a escolha do tom (menos cachos internos): decide tom pela luminância borrada
Vb = cv2.GaussianBlur(V.astype(np.float32), (0, 0), 3.0)
def ss(x, e0, e1):
    t = np.clip((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t)
k1 = ss(Vb, t1 - 4, t1 + 4)[..., None]
k2 = ss(Vb, t2 - 4, t2 + 4)[..., None]
flat = C1 * (1 - k1) + C2 * k1
flat = flat * (1 - k2) + C3 * k2
# alfa de borda: preserva antisserrilhado contra o fundo
bgc = np.array([18, 18, 19], float)
a = np.clip((V - 30) / 25.0, 0, 1)[..., None]
res = rgb2.astype(float)
sm = smoke[..., None] > 0
mix = flat * a + bgc * (1 - a)
res = np.where(sm, mix, res)
out_img = np.clip(res, 0, 255).astype(np.uint8)
Image.fromarray(out_img).save(out)
Image.fromarray(((smoke * 120) + (face_f * 60) + (neon * 255)).clip(0, 255).astype(np.uint8)).save(out.replace('.png', '-masc.png'))
