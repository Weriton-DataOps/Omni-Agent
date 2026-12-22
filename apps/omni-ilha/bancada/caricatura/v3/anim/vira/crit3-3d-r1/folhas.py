import sys, os, json
import numpy as np
from PIL import Image, ImageDraw
D = r'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\bancada\caricatura\v3\anim\vira\crit3-3d-r1'
FR = os.path.join(D, 'fr')
N = 360
def load(i): return Image.open(os.path.join(FR, 'f%03d.png' % i)).convert('RGB')

# diferenca entre quadros consecutivos (saltos / congelado)
arrs = None
diffs = []
prev = None
bb = [9999, 9999, 0, 0]
for i in range(N):
    a = np.asarray(load(i)).astype(np.int16)
    if prev is not None:
        diffs.append(float(np.abs(a - prev).mean()))
    m = (np.abs(a - a[2, 2]).sum(2) > 30)
    ys, xs = np.nonzero(m)
    if len(xs):
        bb = [min(bb[0], xs.min()), min(bb[1], ys.min()), max(bb[2], xs.max()), max(bb[3], ys.max())]
    prev = a
json.dump({'diffs': diffs, 'bbox': [int(v) for v in bb]}, open(os.path.join(D, 'diffs.json'), 'w'))
print('bbox', bb)

def folha(nome, idx, crop, cell, cols):
    rows = (len(idx) + cols - 1) // cols
    W = cell[0] * cols; H = (cell[1] + 14) * rows
    out = Image.new('RGB', (W, H), (20, 20, 24))
    d = ImageDraw.Draw(out)
    for k, i in enumerate(idx):
        im = load(i).crop(crop).resize(cell, Image.LANCZOS)
        x = (k % cols) * cell[0]; y = (k // cols) * (cell[1] + 14)
        out.paste(im, (x, y + 14))
        d.text((x + 3, y + 1), 'f%d t%.2f' % (i, i / 30), fill=(255, 220, 90))
    out.save(os.path.join(D, nome))
    print(nome, out.size)

cab = (134, 30, 634, 690)   # cabeca inteira (ajustado pelo bbox)
testa = (214, 60, 554, 380) # testa e linha do cabelo
seq = lambda a, b: list(range(a, b))
folha('01-olha-cima.png', seq(42, 72), cab, (200, 264), 6)
folha('02-olha-baixo.png', seq(80, 110), cab, (200, 264), 6)
folha('03-olhar-testa-zoom.png', list(range(42, 113, 3))[:24], testa, (255, 240), 6)
gi = [int(round(v)) for v in np.linspace(132, 266, 40)]
folha('04-giro-40.png', gi, cab, (200, 264), 8)
folha('05-giro-nuca-30.png', seq(184, 214), cab, (200, 264), 6)
folha('06-perfil-a-30.png', seq(155, 185), cab, (200, 264), 6)
folha('07-perfil-b-30.png', seq(214, 244), cab, (200, 264), 6)
folha('08-giro-testa-zoom.png', gi, testa, (192, 180), 8)
folha('09-assenta-30.png', seq(248, 278), cab, (200, 264), 6)
folha('10-virada-lado-30.png', seq(275, 305), cab, (200, 264), 6)
folha('11-volta-30.png', seq(325, 355), cab, (200, 264), 6)
folha('12-virada-testa-zoom.png', seq(275, 305), testa, (255, 240), 6)
folha('13-laco.png', seq(345, 360) + seq(0, 15), cab, (200, 264), 6)
