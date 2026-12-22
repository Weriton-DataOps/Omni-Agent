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
folha('zoom-fumaca', [205, 208, 211, 214, 217, 220, 223, 226], cols=4, crop=(60, 0, 420, 300), cel=384)
folha('zoom-frente', [0, 60, 100, 135, 268, 300, 315, 359], cols=4, crop=(180, 180, 588, 588), cel=384)
folha('zoom-perfil', [176, 178, 180, 182, 214, 216, 218, 220], cols=4, crop=(150, 100, 618, 720), cel=384)
folha('zoom-nuca', [195, 198, 200, 202], cols=4, crop=(120, 60, 648, 720), cel=384)
