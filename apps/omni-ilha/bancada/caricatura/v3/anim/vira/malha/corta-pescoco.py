# Tira o toco de pescoço da vista de costas: abaixo de y0 só sobra uma ponta de queixo (largura cai linear até y1), o resto vira fundo.
# Uso: python corta-pescoco.py <entrada.png> <saida.png> [y0=800] [y1=960] [meia_largura=190]
import sys
import numpy as np
from PIL import Image

ent, sai = sys.argv[1], sys.argv[2]
y0, y1, w0 = (int(a) for a in (sys.argv[3:] + ['800', '960', '190'][len(sys.argv[3:]):]))
img = np.array(Image.open(ent).convert('RGB')).astype(np.float32)
H, W, _ = img.shape
fundo = np.median(img[:40, :40].reshape(-1, 3), 0)
ys, xs = np.mgrid[0:H, 0:W]
meia = np.where(ys < y0, W, np.clip(w0 * (y1 - ys) / (y1 - y0), 0, None))
fora = np.abs(xs - W / 2) > meia
img[fora] = fundo
Image.fromarray(img.astype(np.uint8)).save(sai)
print(sai)
