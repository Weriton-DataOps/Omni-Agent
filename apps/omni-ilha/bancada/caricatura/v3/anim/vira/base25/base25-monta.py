# Monta base25.html autossuficiente: camadas reduzidas para LADO px em data URI + perfil do rosto.
# Uso: python base25-monta.py <pasta> [lado]
import sys, os, base64
import cv2
import numpy as np

pasta = sys.argv[1]
lado = int(sys.argv[2]) if len(sys.argv) > 2 else 640


def reduz_rgba(nome):
    im = cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_UNCHANGED).astype(np.float32)
    a = im[..., 3:4] / 255.0
    pm = cv2.resize(im[..., :3] * a, (lado, lado), interpolation=cv2.INTER_AREA)
    a = cv2.resize(a[..., 0], (lado, lado), interpolation=cv2.INTER_AREA)[..., None]
    cor = np.where(a > 0.004, pm / np.maximum(a, 1e-4), 0)
    out = np.dstack([np.clip(cor, 0, 255), a * 255]).astype(np.uint8)
    return cv2.imencode('.png', out, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def reduz_rgb(nome):
    im = cv2.resize(cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_COLOR), (lado, lado), interpolation=cv2.INTER_AREA)
    return cv2.imencode('.png', im, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def uri(b):
    return 'data:image/png;base64,' + base64.b64encode(b).decode()


html = open(os.path.join(pasta, 'base25-modelo.html'), encoding='utf-8').read()
cab, ros, aux, ore = reduz_rgba('b25-cabelo.png'), reduz_rgba('b25-face.png'), reduz_rgb('b2-aux.png'), reduz_rgba('b25-orelhas.png')
perfil = open(os.path.join(pasta, 'b25-perfil.json'), encoding='utf-8').read()
html = (html.replace('__CABELO__', uri(cab)).replace('__ROSTO__', uri(ros)).replace('__AUX__', uri(aux))
        .replace('__ORELHAS__', uri(ore)).replace('__PERFIL__', perfil))
open(os.path.join(pasta, 'base25.html'), 'w', encoding='utf-8').write(html)
print('base25.html', len(html) // 1024, 'KB')
