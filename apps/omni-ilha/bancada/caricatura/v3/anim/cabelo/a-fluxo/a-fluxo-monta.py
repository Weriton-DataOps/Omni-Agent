# Monta o a-fluxo.html autossuficiente (igual ao b2-monta.py + o mapa de fluxo de 512 px).
# Uso: python a-fluxo-monta.py <pasta> [lado=640]
import sys, os, base64
import cv2
import numpy as np

pasta = sys.argv[1]
lado = int(sys.argv[2]) if len(sys.argv) > 2 else 640


def reduz_rgba(nome):
    im = cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_UNCHANGED).astype(np.float32)
    a = im[..., 3:4] / 255.0
    pm = im[..., :3] * a  # pré-multiplica antes de reduzir (sem halo de cor de lixo)
    pm = cv2.resize(pm, (lado, lado), interpolation=cv2.INTER_AREA)
    a = cv2.resize(a[..., 0], (lado, lado), interpolation=cv2.INTER_AREA)[..., None]
    cor = np.where(a > 0.004, pm / np.maximum(a, 1e-4), 0)
    out = np.dstack([np.clip(cor, 0, 255), a * 255]).astype(np.uint8)
    return cv2.imencode('.png', out, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def reduz_rgb(nome, l):
    im = cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_COLOR)
    if im.shape[0] != l:
        im = cv2.resize(im, (l, l), interpolation=cv2.INTER_AREA)
    return cv2.imencode('.png', im, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def uri(b):
    return 'data:image/png;base64,' + base64.b64encode(b).decode()


html = open(os.path.join(pasta, 'a-fluxo-modelo.html'), encoding='utf-8').read()
cab, ros, aux = reduz_rgba('b2-cabelo.png'), reduz_rgba('b2-rosto.png'), reduz_rgb('b2-aux.png', lado)
flx = reduz_rgb('a-fluxo-fluxo.png', 512)
html = html.replace('__CABELO__', uri(cab)).replace('__ROSTO__', uri(ros)).replace('__AUX__', uri(aux)).replace('__FLUXO__', uri(flx))
open(os.path.join(pasta, 'a-fluxo.html'), 'w', encoding='utf-8').write(html)
print('a-fluxo.html', len(html) // 1024, 'KB', 'camadas', len(cab) // 1024, len(ros) // 1024, len(aux) // 1024, len(flx) // 1024, 'KB')
