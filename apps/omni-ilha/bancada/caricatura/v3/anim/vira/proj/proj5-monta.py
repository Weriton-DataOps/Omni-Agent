# Monta proj5.html autossuficiente: a malha inteira com materiais por vértice (proj5-malha.bin), o sigilo (b2-aux) e o
# registro, em data URI. Uso: python proj5-monta.py <pasta> [lado=768]
import sys, os, base64, json
import cv2

pasta = sys.argv[1]
lado = int(sys.argv[2]) if len(sys.argv) > 2 else 768


def reduz_rgb(nome):
    im = cv2.resize(cv2.imread(os.path.join(pasta, nome), cv2.IMREAD_COLOR), (lado, lado), interpolation=cv2.INTER_AREA)
    return cv2.imencode('.png', im, [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def uri(b):
    return 'data:image/png;base64,' + base64.b64encode(b).decode()


reg = json.load(open(os.path.join(pasta, 'proj2-vistas.json'), encoding='utf-8'))
mj = json.load(open(os.path.join(pasta, 'proj5-malha.json'), encoding='utf-8'))
binario = open(os.path.join(pasta, 'proj5-malha.bin'), 'rb').read()
assert len(binario) == mj['nv'] * 44 + mj['nf'] * 12, (len(binario), mj['nv'], mj['nf'])
html = open(os.path.join(pasta, 'proj5-modelo.html'), encoding='utf-8').read()
troca = {
    '__MALHAJ__': json.dumps({'nv': mj['nv'], 'nf': mj['nf'], 'sig': mj['sig']}),
    '__MALHA__': base64.b64encode(binario).decode(),
    '__AUX__': uri(reduz_rgb('b2-aux.png')),
    '__REG__': json.dumps({'CX0': reg['CX0']}),
}
for k, v in troca.items():   # __MALHAJ__ antes de __MALHA__: um é prefixo do outro
    assert k in html, k
    html = html.replace(k, v)
open(os.path.join(pasta, 'proj5.html'), 'w', encoding='utf-8').write(html)
print('proj5.html', len(html) // 1024, 'KB')