# Monta proj3.html autossuficiente: a malha do cabelo (proj3-malha.bin), cor das 10 vistas (as da rodada 2), profundidade
# das vistas com a malha (proj3-prof-*), camadas do rig reduzidas para LADO px, perfil do crânio e registro, em data URI.
# Uso: python proj3-monta.py <pasta> [lado=768]
import sys, os, base64, json
import cv2
import numpy as np

pasta = sys.argv[1]
lado = int(sys.argv[2]) if len(sys.argv) > 2 else 768


def reduz_rgba(nome, lin=None):
    # reduz em cor pré-multiplicada (a borda não puxa preto) e volta a separar; lin = só as linhas (perfil do aro)
    im = cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_UNCHANGED).astype(np.float32)
    tam = (im.shape[1] if lin else lado, lado)
    a = im[..., 3:4] / 255.0
    pm = cv2.resize(im[..., :3] * a, tam, interpolation=cv2.INTER_AREA)
    a = cv2.resize(a[..., 0], tam, interpolation=cv2.INTER_AREA)[..., None]
    cor = np.where(a > 0.004, pm / np.maximum(a, 1e-4), 0)
    out = np.dstack([np.clip(cor, 0, 255), a * 255]).astype(np.uint8)
    return cv2.imencode('.png', out, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def reduz_rgb(nome):
    im = cv2.resize(cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_COLOR), (lado, lado), interpolation=cv2.INTER_AREA)
    return cv2.imencode('.png', im, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def cru(nome):
    return open(os.path.join(pasta, nome), 'rb').read()


def uri(b):
    return 'data:image/png;base64,' + base64.b64encode(b).decode()


reg = json.load(open(os.path.join(pasta, 'proj2-vistas.json'), encoding='utf-8'))
vistas = [uri(cru('proj2-vista-%s.png' % v['nome'])) for v in reg['vistas']]
profs = [uri(cru('proj3-prof-%s.png' % v['nome'])) for v in reg['vistas']]
mj = json.load(open(os.path.join(pasta, 'proj3-malha.json'), encoding='utf-8'))
binario = cru('proj3-malha.bin')
assert len(binario) == mj['nv'] * 28 + mj['nf'] * 12, (len(binario), mj['nv'], mj['nf'])
html = open(os.path.join(pasta, 'proj3-modelo.html'), encoding='utf-8').read()
troca = {
    '__MALHAJ__': json.dumps({'nv': mj['nv'], 'nf': mj['nf']}),
    '__MALHA__': base64.b64encode(binario).decode(),
    '__VISTAS__': json.dumps(vistas),
    '__PROFS__': json.dumps(profs),
    '__ROSTO__': uri(reduz_rgba('rig-face.png')),
    '__AUX__': uri(reduz_rgb('b2-aux.png')),
    '__ORELHAS__': uri(reduz_rgba('rig-orelhas.png')),
    '__BRILHO__': uri(reduz_rgb('rig-brilho.png')),
    '__ARO__': uri(reduz_rgba('rig-aro.png', lin=True)),
    '__PERFIL__': open(os.path.join(pasta, 'rig-perfil.json'), encoding='utf-8').read(),
    '__REG__': json.dumps(reg),
}
for k, v in troca.items():   # __MALHAJ__ antes de __MALHA__: um é prefixo do outro
    assert k in html, k
    html = html.replace(k, v)
open(os.path.join(pasta, 'proj3.html'), 'w', encoding='utf-8').write(html)
print('proj3.html', len(html) // 1024, 'KB')
