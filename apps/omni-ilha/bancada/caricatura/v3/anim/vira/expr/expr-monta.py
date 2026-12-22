# Monta expr.html autossuficiente: as MESMAS camadas do giro curto aprovado (lidas de ..\curto, so leitura) + expr-modelo.html.
# A reducao e identica a do curto-monta.py (por isso o estado normal sai bit a bit igual ao curto).
# Uso: python -E -P expr-monta.py <pasta_expr> [lado=768]
import sys, os, base64
import cv2
import numpy as np

pasta = sys.argv[1]
lado = int(sys.argv[2]) if len(sys.argv) > 2 else 768
curto = os.path.join(os.path.dirname(os.path.abspath(pasta)), 'curto')
le = lambda n, f=cv2.IMREAD_UNCHANGED: cv2.imread(os.path.join(curto, n), f)
png = lambda im: cv2.imencode('.png', im, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()
uri = lambda b: 'data:image/png;base64,' + base64.b64encode(b).decode()


def rgba(nome, w=None, h=None):
    im = le(nome).astype(np.float32)
    w = w or lado; h = h or lado
    a = im[..., 3:4] / 255.0
    pm = cv2.resize(im[..., :3] * a, (w, h), interpolation=cv2.INTER_AREA)
    a = cv2.resize(a[..., 0], (w, h), interpolation=cv2.INTER_AREA)[..., None]
    cor = np.where(a > 0.004, pm / np.maximum(a, 1e-4), 0)
    return png(np.dstack([np.clip(cor, 0, 255), a * 255]).astype(np.uint8))


def rgb(nome, n=None):
    n = n or lado
    return png(cv2.resize(le(nome, cv2.IMREAD_COLOR), (n, n), interpolation=cv2.INTER_AREA))


aro_h = le('rig-aro.png').shape[1]
camadas = {
    '__CABELO__': rgba('curto-cabelo.png'),
    '__ROSTO__': rgba('rig-face.png'),
    '__AUX__': rgb('b2-aux.png'),
    '__ORELHAS__': rgba('rig-orelhas.png'),
    '__ALT__': png(le('curto-alt.png', cv2.IMREAD_COLOR)),
    '__BRILHO__': rgb('rig-brilho.png'),
    '__ARO__': rgba('rig-aro.png', aro_h, lado),
    '__SOMBRA__': png(cv2.resize(le('curto-sombra.png', cv2.IMREAD_GRAYSCALE), (512, 512), interpolation=cv2.INTER_AREA)),
    '__MECHAS__': rgba('curto-mechas.png'),
}
html = open(os.path.join(pasta, 'expr-modelo.html'), encoding='utf-8').read()
for k, v in camadas.items():
    assert k in html, k
    html = html.replace(k, uri(v))
html = html.replace('__PERFIL__', open(os.path.join(curto, 'rig-perfil.json'), encoding='utf-8').read())
open(os.path.join(pasta, 'expr.html'), 'w', encoding='utf-8').write(html)
print('expr.html', len(html) // 1024, 'KB')
