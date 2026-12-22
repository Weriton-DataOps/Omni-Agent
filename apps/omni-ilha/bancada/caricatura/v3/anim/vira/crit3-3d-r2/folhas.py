import sys, os
from PIL import Image, ImageDraw
import numpy as np
D = os.path.dirname(os.path.abspath(__file__))
Q = os.path.join(D, 'q')
def img(i): return Image.open(os.path.join(Q, 'f%03d.png' % i)).convert('RGB')
def folha(nome, frames, cols=6, crop=None, cel=256):
    ims = []
    for f in frames:
        im = img(f)
        if crop: im = im.crop(crop)
        w, h = im.size
        im = im.resize((cel, int(cel * h / w)), Image.LANCZOS)
        d = ImageDraw.Draw(im); d.rectangle([0, 0, 44, 14], fill=(0, 0, 0)); d.text((3, 1), 'f%03d' % f, fill=(255, 255, 0))
        ims.append(im)
    w, h = ims[0].size; rows = (len(ims) + cols - 1) // cols
    S = Image.new('RGB', (cols * w, rows * h), (40, 40, 40))
    for k, im in enumerate(ims): S.paste(im, ((k % cols) * w, (k // cols) * h))
    S.save(os.path.join(D, nome + '.png')); print(nome, len(frames))
R = lambda a, b: list(range(a, b))
folha('cima-30', R(40, 70))
folha('baixo-30', R(76, 106))
folha('volta-antecipa-30', R(106, 136))
giro = [int(round(138 + k * (268 - 138) / 39)) for k in range(40)]
folha('giro-40', giro, cols=8, cel=192)
folha('lado-30', R(272, 302))
folha('volta-30', R(316, 346))
folha('laco-30', R(345, 360) + R(0, 15))
# testa zoom
T = (200, 150, 568, 470)
folha('testa-cima', R(40, 76, ) [::1][:30], crop=T)
folha('testa-baixo', R(76, 106), crop=T)
folha('testa-giro', giro, cols=8, crop=(120, 60, 648, 520), cel=192)
# diffs
prev = None; out = []
for i in range(361):
    a = np.asarray(img(i % 360), dtype=np.float32)
    if prev is not None: out.append((i - 1, i % 360, float(np.abs(a - prev).mean())))
    prev = a
with open(os.path.join(D, 'dif.txt'), 'w') as fh:
    for a, b, v in out: fh.write('%03d->%03d %.2f\n' % (a, b, v))
