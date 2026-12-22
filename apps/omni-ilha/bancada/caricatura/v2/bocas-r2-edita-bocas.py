"""Edita bocas-r1-quadro3.png: troca só as bocas 6, 7, 9 e os rótulos 7 e 9."""
import sys
import numpy as np
import cv2
from PIL import Image, ImageDraw, ImageFilter

SRC, OUT = sys.argv[1], sys.argv[2]
im = np.array(Image.open(SRC).convert('RGB'))
orig = im.copy()
lum = im.max(axis=2).astype(int)

# ---------- 1. localizar centro do rosto na altura da boca ----------
def face_center(cx, y):
    row = lum[y]
    l = cx
    while row[l] < 120: l -= 1
    r = cx
    while row[r] < 120: r += 1
    return (l + r) / 2.0, l, r

# linha de cada boca (y do núcleo): fileira 1 = 221 medido; demais pelo rótulo
CELLS = {6: (1207.5, 544), 7: (311.5, 864), 9: (1207.5, 864)}

# ---------- 2. apagar as bocas antigas ----------
def erase(cx, cy, hw=40, up=22, dn=16):
    x0, x1, y0, y1 = cx - hw, cx + hw, cy - up, cy + dn
    L = lum[y0:y1, x0:x1].astype(np.uint8)
    hi = (L > 110).astype(np.uint8)
    n, lab, st, _ = cv2.connectedComponentsWithStats(hi, 8)
    mouth = np.zeros_like(hi); cont = np.zeros_like(hi)
    H, W = hi.shape
    for i in range(1, n):
        x, y, w, h, a = st[i]
        touches = x == 0 or y == 0 or x + w >= W or y + h >= H
        (cont if touches else mouth)[lab == i] = 1
    bg = np.median(L[(mouth == 0) & (cont == 0)])
    near = cv2.dilate(mouth, np.ones((19, 19), np.uint8))
    m = near & (L > bg + 6).astype(np.uint8)
    m = m & (1 - cv2.dilate(cont, np.ones((5, 5), np.uint8)))
    # resto de brilho quente (boca dourada) ou qualquer excesso sobre o rosto
    sub = orig[y0:y1, x0:x1].astype(int)
    bgR = np.median(sub[..., 0][(mouth == 0) & (cont == 0)])
    near2 = cv2.dilate(mouth, np.ones((27, 27), np.uint8))
    warm = ((sub[..., 0] > bgR + 3) & (sub[..., 0] > sub[..., 2] * 0.45)).astype(np.uint8)
    m = m | (near2 & warm & (1 - cv2.dilate(cont, np.ones((5, 5), np.uint8))))
    m = cv2.dilate(m, np.ones((5, 5), np.uint8)) & (1 - cv2.dilate(cont, np.ones((3, 3), np.uint8)))
    full = np.zeros(lum.shape, np.uint8); full[y0:y1, x0:x1] = m * 255
    return full

mask = np.zeros(lum.shape, np.uint8)
for k, (cx, cy) in CELLS.items():
    mask |= erase(int(cx), cy)
bgr = cv2.cvtColor(im, cv2.COLOR_RGB2BGR)
bgr = cv2.inpaint(bgr, mask, 7, cv2.INPAINT_TELEA)
im = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
Image.fromarray(mask).save(OUT.replace('.png', '-mascara.png'))

# ---------- 3. desenhar bocas novas (núcleo + halo, como a boca 1) ----------
SS = 4
CORE_W = 2.6   # px a 1x
GLOW_SIG = 2.6
GLOW_COL = np.array([0, 95, 190], float)
CORE_COL = np.array([228, 242, 253], float)

def draw_mouth(img, cx, cy, pts):
    pad = 30
    x0, y0 = int(cx - 50), int(cy - 30)
    w, h = 100, 60
    canvas = Image.new('L', (w * SS, h * SS), 0)
    d = ImageDraw.Draw(canvas)
    P = [((cx + px - x0) * SS, (cy + py - y0) * SS) for px, py in pts]
    lw = int(round(CORE_W * SS))
    d.line(P, fill=255, width=lw, joint='curve')
    rr = lw / 2
    for (x, y) in (P[0], P[-1]):
        d.ellipse((x - rr, y - rr, x + rr, y + rr), fill=255)
    core = np.array(canvas.resize((w, h), Image.LANCZOS)).astype(float) / 255
    glow = np.array(canvas.resize((w, h), Image.LANCZOS).filter(ImageFilter.GaussianBlur(GLOW_SIG))).astype(float) / 255
    glow = np.clip(glow * 2.2, 0, 1)
    reg = img[y0:y0 + h, x0:x0 + w].astype(float)
    reg = np.clip(reg + glow[..., None] * GLOW_COL, 0, 255)
    a = np.clip(core * 1.15, 0, 1)[..., None]
    reg = reg * (1 - a) + CORE_COL * a
    img[y0:y0 + h, x0:x0 + w] = np.clip(reg, 0, 255).astype(np.uint8)

SHAPES = {
    6: [(-24, 2), (11, 2), (23, -9)],                       # SMIRK
    7: [(-15, 7), (0, -8), (15, 7)],                        # CHEVRON
    9: [(-24, 2), (-16, -6), (-8, 6), (0, -6), (8, 6), (16, -6), (24, 2)],  # ZIGZAG
}
for k, (cx, cy) in CELLS.items():
    c = cx
    draw_mouth(im, c, cy, SHAPES[k])

# ---------- 4. rótulos com glifos do próprio quadro ----------
def glyph(x0, x1, ya, yb):
    """recorta glifo (com 1px de folga) e devolve (array, top_offset_vs_texto)"""
    g = orig[ya:yb, x0 - 1:x1 + 2]
    return g

# faixas de texto por fileira (topo das maiúsculas)
def cap_top(ya, yb, x0, x1):
    L = orig[ya:yb, x0:x1 + 1].max(axis=2)
    rows = np.nonzero((L > 90).sum(axis=1))[0]
    return ya + rows.min(), ya + rows.max()

ROW3 = (950, 975)
ROW1 = (306, 330)
ROW2 = (630, 655)
G = {}
def add(ch, x0, x1, row):
    t, b = cap_top(row[0], row[1], x0, x1)
    G[ch] = (x0, x1, t, b)
# fileira 3
add('7', 254, 262, ROW3); add('9', 1146, 1154, ROW3)
add('G', 272, 282, ROW3); add('O', 286, 297, ROW3); add('I', 340, 342, ROW3)
add('N', 346, 356, ROW3); add('E', 360, 367, ROW3); add('R', 1225, 1232, ROW3)
add('Z', 776, 784, ROW3); add('A', 746, 756, ROW3)
# fileira 1
add('H', 300, 309, ROW1); add('C', 1157, 1167, ROW1); add('V', 1196, 1206, ROW1)
for ch, v in G.items():
    print('glifo', ch, v)

REF_TOP = G['G'][2]   # topo das maiúsculas na fileira 3
GAP = 3; SPACE = 9

def clean_label(x0, x1, y0, y1):
    global im
    m = np.zeros(lum.shape, np.uint8)
    sub = orig[y0:y1, x0:x1].max(axis=2) > 26
    m[y0:y1, x0:x1] = sub.astype(np.uint8) * 255
    m = cv2.dilate(m, np.ones((3, 3), np.uint8))
    b = cv2.inpaint(cv2.cvtColor(im, cv2.COLOR_RGB2BGR), m, 4, cv2.INPAINT_TELEA)
    im = cv2.cvtColor(b, cv2.COLOR_BGR2RGB)

def write_label(text, center):
    widths = []
    for ch in text:
        if ch == ' ': widths.append(None)
        else: widths.append(G[ch][1] - G[ch][0] + 1)
    total = 0
    for i, w in enumerate(widths):
        if w is None: total += SPACE
        else: total += w + (GAP if i < len(widths) - 1 and widths[i + 1] is not None else 0)
    x = int(round(center - total / 2))
    for i, ch in enumerate(text):
        if ch == ' ':
            x += SPACE; continue
        x0, x1, t, b = G[ch]
        src = orig[t - 2:b + 3, x0 - 1:x1 + 2].astype(int)
        # fundo do recorte: mediana da moldura, subtraída para não deixar caixa
        border = np.concatenate([src[0], src[-1], src[:, 0], src[:, -1]])
        sbg = np.median(border, axis=0)
        ink = np.clip(src - sbg, 0, 255)
        dy = REF_TOP - t
        ty = t - 2 + dy
        dst = im[ty:ty + src.shape[0], x - 1:x - 1 + src.shape[1]].astype(int)
        im[ty:ty + src.shape[0], x - 1:x - 1 + src.shape[1]] = np.clip(dst + ink * (255 - dst) / np.maximum(255 - sbg, 1), 0, 255).astype(np.uint8)
        x += (x1 - x0 + 1)
        if i < len(text) - 1 and text[i + 1] != ' ':
            x += GAP

# limpar rótulos antigos 7 e 9
clean_label(245, 375, 950, 976)
clean_label(1138, 1280, 950, 976)
write_label('7 CHEVRON', (254 + 367) / 2)
write_label('9 ZIGZAG', (1146 + 1270) / 2)

Image.fromarray(im).save(OUT)
diff = np.abs(im.astype(int) - orig.astype(int)).max(axis=2) > 0
ys, xs = np.nonzero(diff)
print('pixels alterados', diff.sum())
# confere que nada fora das 3 regiões de boca e 2 rótulos mudou
zones = [(1150, 1270, 515, 575), (250, 375, 835, 895), (1150, 1270, 835, 895), (240, 380, 945, 980), (1130, 1285, 945, 980)]
ok = np.zeros_like(diff)
for x0, x1, y0, y1 in zones: ok[y0:y1, x0:x1] = True
print('pixels alterados fora das zonas', (diff & ~ok).sum())
