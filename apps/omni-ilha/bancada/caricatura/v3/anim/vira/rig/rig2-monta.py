# Monta rig2.html (rig com yaw + pitch) autossuficiente: camadas do rig reduzidas para LADO px em data URI + perfil do crânio.
# Uso: python rig-monta.py <pasta> [lado]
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


html = open(os.path.join(pasta, 'rig2-modelo.html'), encoding='utf-8').read()
ros = reduz_rgba('rig2-face.png')
aux = reduz_rgb('rig2-aux.png')
ore = reduz_rgba('rig2-orelhas.png')
def reduz_prof(nome):
    # profundidade em 16 bits (G alto, B baixo): reduz em float e só depois separa de novo (reduzir canal por canal estraga)
    im = cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_COLOR).astype(np.float64)
    z = im[..., 1] * 256 + im[..., 0]
    z = cv2.resize(z, (lado, lado), interpolation=cv2.INTER_AREA)
    cola = cv2.resize(im[..., 2], (lado, lado), interpolation=cv2.INTER_AREA)
    z16 = np.clip(np.round(z), 0, 65535).astype(np.int64)
    out = np.dstack([z16 & 255, z16 >> 8, np.clip(np.round(cola), 0, 255)]).astype(np.uint8)
    return cv2.imencode('.png', out, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def reduz_vol(nome):
    # volume do cabelo: distâncias (px da arte de 1024) e profundidade; reduz em float, os valores continuam na mesma escala
    im = cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_COLOR).astype(np.float32)
    out = cv2.resize(im, (lado, lado), interpolation=cv2.INTER_AREA)
    return cv2.imencode('.png', np.clip(np.round(out), 0, 255).astype(np.uint8), [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


vol = reduz_vol('rig2-vol.png')
cabf = reduz_rgb('rig2-cabelo-cheio.png')
bri = reduz_rgb('rig2-brilho.png')


def reduz_aro(nome):
    # perfil do aro: 128 colunas (distância à borda em px da arte de 1024, esq | dir) ficam; só as linhas reduzem
    im = cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_UNCHANGED).astype(np.float32)
    a = im[..., 3:4] / 255.0
    pm = cv2.resize(im[..., :3] * a, (im.shape[1], lado), interpolation=cv2.INTER_AREA)
    a = cv2.resize(a[..., 0], (im.shape[1], lado), interpolation=cv2.INTER_AREA)[..., None]
    cor = np.where(a > 0.004, pm / np.maximum(a, 1e-4), 0)
    out = np.dstack([np.clip(cor, 0, 255), a * 255]).astype(np.uint8)
    return cv2.imencode('.png', out, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


aro = reduz_aro('rig2-aro.png')
perfil = open(os.path.join(pasta, 'rig2-perfil.json'), encoding='utf-8').read()
html = (html.replace('__CABELOF__', uri(cabf)).replace('__VOL__', uri(vol)).replace('__ROSTO__', uri(ros)).replace('__AUX__', uri(aux))
        .replace('__ORELHAS__', uri(ore)).replace('__BRILHO__', uri(bri)).replace('__ARO__', uri(aro)).replace('__PERFIL__', perfil).replace('__ROLO0__', str(float(os.environ.get('RIG2_ROLO0', '0')))))
open(os.path.join(pasta, 'rig2.html'), 'w', encoding='utf-8').write(html)
print('rig2.html', len(html) // 1024, 'KB')
