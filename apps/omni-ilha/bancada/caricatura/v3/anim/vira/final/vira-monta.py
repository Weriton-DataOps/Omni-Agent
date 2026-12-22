# Monta o vira.html autossuficiente: camadas das 7 vistas reduzidas para LADO px + fluxos + linhas, embutidos no modelo.
# Uso: python vira-monta.py <pasta_final> [lado=640]
import sys, os, base64, json
import cv2
import numpy as np

FIN = sys.argv[1]
lado = int(sys.argv[2]) if len(sys.argv) > 2 else 640
CAM = os.path.join(FIN, 'camadas')
L = json.load(open(os.path.join(FIN, 'linhas.json'), encoding='utf-8'))


def uri(b):
    return 'data:image/png;base64,' + base64.b64encode(b).decode()


def reduz_rgba(arq):
    im = cv2.imread(os.path.join(CAM, arq), cv2.IMREAD_UNCHANGED).astype(np.float32)
    a = im[..., 3:4] / 255.0
    pm = cv2.resize(im[..., :3] * a, (lado, lado), interpolation=cv2.INTER_AREA)
    a = cv2.resize(a[..., 0], (lado, lado), interpolation=cv2.INTER_AREA)[..., None]
    cor = np.where(a > 0.004, pm / np.maximum(a, 1e-4), 0)
    return uri(cv2.imencode('.png', np.dstack([np.clip(cor, 0, 255), a * 255]).astype(np.uint8), [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes())


def reduz_rgb(arq, tam=None):
    im = cv2.imread(os.path.join(CAM, arq), cv2.IMREAD_COLOR)
    if tam:
        im = cv2.resize(im, (tam, tam), interpolation=cv2.INTER_AREA)
    return uri(cv2.imencode('.png', im, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes())


ch = L['chaves']            # rostos (os da direita são espelhos dos da esquerda)
cc = L['chaves_cab']        # cabelos (os da direita são das chaves direitas, ajustados ao crânio espelhado)
img = {'cab': [reduz_rgba(k + '-cabelo.png') for k in cc], 'ros': [reduz_rgba(k + '-rosto.png') for k in ch],
       'aux': [reduz_rgb(k + '-aux.png', lado) for k in cc], 'flu': []}
for i in range(len(cc) - 1):
    img['flu'] += [reduz_rgb(f'flu-{i}-f.png'), reduz_rgb(f'flu-{i}-t.png')]
img['fr'] = []               # fluxo residual do rosto entre vistas vizinhas (v4)
for i in range(len(ch) - 1):
    img['fr'] += [reduz_rgb(f'fr-{i}-f.png'), reduz_rgb(f'fr-{i}-t.png')]
dados = {'chaves': ch, 'chaves_cab': cc, 'angulos': L['angulos'], 'angulos_cab': L['angulos_cab'], 'fmaxr': L['fmaxr'], 'troca_cab': L['troca_cab'],
         'sig': [[round(L['info'][k]['sig'][0] / 1024, 5), round(L['info'][k]['sig'][1] / 1024, 5)] for k in ch], 'nr': L['nr'], 'fmax': L['fmax'],
         'linhas': [{'y0': l['y0'], 'y1': l['y1'], 'lcr': [[round(v, 5) for v in x] for x in l['lcr']]} for l in L['linhas']], 'img': img}
html = open(os.path.join(FIN, 'vira-modelo.html'), encoding='utf-8').read().replace('__DADOS__', json.dumps(dados, separators=(',', ':')))
open(os.path.join(FIN, 'vira.html'), 'w', encoding='utf-8').write(html)
tam = {k: sum(len(x) for x in v) // 1024 for k, v in img.items()}
print('vira.html', len(html) // 1024, 'KB', tam)
