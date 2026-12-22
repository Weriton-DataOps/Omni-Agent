# Monta o d-mechas.html autossuficiente: camadas do B2 reduzidas a LADO px + campos das mechas + pontas, embutidos.
# Uso: python d-mechas-monta.py <pasta_b2> <pasta_variante> [lado]
import sys, os, base64
import cv2
import numpy as np

b2, pasta = sys.argv[1], sys.argv[2]
lado = int(sys.argv[3]) if len(sys.argv) > 3 else 640


def reduz_rgba(nome):
    im = cv2.imread(os.path.join(b2, nome), cv2.IMREAD_UNCHANGED).astype(np.float32)
    a = im[..., 3:4] / 255.0
    pm = im[..., :3] * a
    pm = cv2.resize(pm, (lado, lado), interpolation=cv2.INTER_AREA)
    a = cv2.resize(a[..., 0], (lado, lado), interpolation=cv2.INTER_AREA)[..., None]
    cor = np.where(a > 0.004, pm / np.maximum(a, 1e-4), 0)
    out = np.dstack([np.clip(cor, 0, 255), a * 255]).astype(np.uint8)
    return cv2.imencode('.png', out, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def reduz_rgb(caminho):
    im = cv2.imread(caminho, cv2.IMREAD_COLOR)
    if im.shape[0] != lado:
        im = cv2.resize(im, (lado, lado), interpolation=cv2.INTER_AREA)
    return cv2.imencode('.png', im, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def uri(b):
    return 'data:image/png;base64,' + base64.b64encode(b).decode()


html = open(os.path.join(pasta, 'd-mechas-modelo.html'), encoding='utf-8').read()
cab, ros = reduz_rgba('b2-cabelo.png'), reduz_rgba('b2-rosto.png')
aux = reduz_rgb(os.path.join(b2, 'b2-aux.png'))
m1 = reduz_rgb(os.path.join(pasta, 'd-mecha1.png'))
m2 = reduz_rgb(os.path.join(pasta, 'd-mecha2.png'))
pontas = open(os.path.join(pasta, 'd-mechas.json'), encoding='utf-8').read()
for k, v in (('__CABELO__', uri(cab)), ('__ROSTO__', uri(ros)), ('__AUX__', uri(aux)),
             ('__MECHA1__', uri(m1)), ('__MECHA2__', uri(m2)), ('__PONTAS__', pontas)):
    html = html.replace(k, v)
open(os.path.join(pasta, 'd-mechas.html'), 'w', encoding='utf-8').write(html)
print('d-mechas.html', len(html) // 1024, 'KB')
