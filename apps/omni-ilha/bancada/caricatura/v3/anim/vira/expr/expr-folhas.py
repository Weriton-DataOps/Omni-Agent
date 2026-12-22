# Folhas das expressoes a partir dos quadros do ?demo (32 s, 30 fps, 720):
#   - copia rotulada de cada quadro (rotulo pequeno embaixo, troca em fusao pelo peso dos estados) -> para o expr.mp4
#   - expr-estados.png (2x2: normal, pensando, falando, erro) e expr-cardapio.png (5x2, os 10 estados)
# Uso: python -E -P expr-folhas.py <quadros_demo> <saida_rotulados> <pasta_expr>
import sys, os, json
import numpy as np
from PIL import Image, ImageDraw, ImageFont

qd, rot, px = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(rot, exist_ok=True)
NOME = {'normal': 'normal', 'pensando': 'pensando', 'falando': 'falando', 'erro': 'erro', 'medo': 'medo', 'raiva': 'raiva',
        'surpresa': 'surpresa', 'nervoso': 'nervoso', 'triste': 'triste / cansado', 'orgulho': 'orgulho / feliz'}
FONTE = r'C:\Windows\Fonts\segoeui.ttf'
est = json.load(open(os.path.join(qd, 'estado.json')))
f18 = ImageFont.truetype(FONTE, 18)
CINZA = np.array([138, 146, 158], np.float32)


def rotulo(texto, w, h, fonte):
    m = Image.new('L', (w, h), 0)
    d = ImageDraw.Draw(m)
    d.text((w / 2, h - 12), texto, fill=255, font=fonte, anchor='ms')   # linha de base fixa (descendentes nao mexem a altura)
    return np.asarray(m, np.float32)[..., None] / 255.0


cache = {}
for e in est:
    im = np.asarray(Image.open(os.path.join(qd, '%04d.png' % e['q'])).convert('RGB'), np.float32)
    H, W = im.shape[:2]
    a = np.zeros((40, W, 1), np.float32)
    for n, p in e['peso'].items():
        if p <= 0.5: continue
        if n not in cache: cache[n] = rotulo(NOME[n], W, 40, f18)
        a = np.maximum(a, cache[n] * min(1.0, max(0.0, (p - 0.5) * 2.5)))   # so o nome com mais de metade do peso: um sai, o outro entra, sem sobrepor
    faixa = im[H - 56:H - 16]
    im[H - 56:H - 16] = faixa * (1 - a) + CINZA * a
    Image.fromarray(np.clip(im + 0.5, 0, 255).astype(np.uint8)).save(os.path.join(rot, '%04d.png' % e['q']), compress_level=1)

# quadro caracteristico de cada estado (instante dentro da janela de 3 s do demo)
CARAC = [('normal', 1.6), ('pensando', 4.6), ('falando', 7.3), ('erro', 10.0), ('medo', 13.5),
         ('raiva', 16.2), ('surpresa', 18.25), ('nervoso', 22.2), ('triste', 26.0), ('orgulho', 28.6)]


def celula(n, t, lado, fonte, alt):
    q = int(round(t * 30)) + 1
    im = Image.open(os.path.join(qd, '%04d.png' % q)).convert('RGB')
    c = 600; x0 = (im.width - c) // 2; y0 = (im.height - c) // 2 - 10
    im = im.crop((x0, y0, x0 + c, y0 + c)).resize((lado, lado), Image.LANCZOS)
    fundo = im.getpixel((4, 4))
    cel = Image.new('RGB', (lado, lado + alt), fundo)
    cel.paste(im, (0, 0))
    d = ImageDraw.Draw(cel)
    d.text((lado / 2, lado + alt - 16), NOME[n], fill=(170, 177, 188), font=fonte, anchor='ms')
    return cel, q


def grade(itens, cols, lado, fonte, alt, saida):
    cels = [celula(n, t, lado, fonte, alt) for n, t in itens]
    rows = (len(cels) + cols - 1) // cols
    g = Image.new('RGB', (cols * lado, rows * (lado + alt)), cels[0][0].getpixel((4, 4)))
    for i, (c, _) in enumerate(cels):
        g.paste(c, ((i % cols) * lado, (i // cols) * (lado + alt)))
    g.save(saida)
    return [q for _, q in cels]


qe = grade(CARAC[:4], 2, 520, ImageFont.truetype(FONTE, 24), 48, os.path.join(px, 'expr-estados.png'))
qc = grade(CARAC, 5, 360, ImageFont.truetype(FONTE, 20), 44, os.path.join(px, 'expr-cardapio.png'))
print('rotulados', len(est), 'estados q', qe, 'cardapio q', qc)
