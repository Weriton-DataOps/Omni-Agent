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
folha('nuca-30', R(185, 215))
folha('perfil1-30', R(160, 190))
folha('perfil2-30', R(210, 240))
folha('testa-perfil1', R(160, 190), crop=(120, 40, 648, 520))
folha('testa-nuca', R(185, 215), crop=(120, 40, 648, 520))
