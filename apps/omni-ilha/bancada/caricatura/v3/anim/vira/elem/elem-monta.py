# Monta elem.html autossuficiente: malha da cabeça (elem-cabeca.json), cards do cabelo (elem-cards.json) e os dois atlas
# em data URI. Uso: python -E -P elem-monta.py <pasta elem>
import sys, os, base64, json
import numpy as np

pasta = sys.argv[1]


def uri(nome):
    return 'data:image/png;base64,' + base64.b64encode(open(os.path.join(pasta, nome), 'rb').read()).decode()


cab = json.load(open(os.path.join(pasta, 'elem-cabeca.json'), encoding='utf-8'))
cards = json.load(open(os.path.join(pasta, 'elem-cards.json'), encoding='utf-8'))
html = open(os.path.join(pasta, 'elem-modelo.html'), encoding='utf-8').read()
troca = {
    '__CABECA__': json.dumps(cab, separators=(',', ':')),
    '__CARDS__': json.dumps(cards, separators=(',', ':')),
    '__ATLASAUX__': uri('elem-atlas-aux.png'),   # antes de __ATLAS__: um é prefixo do outro
    '__ATLAS__': uri('elem-atlas.png'),
    '__SDF__': base64.b64encode(np.load(os.path.join(pasta, 'elem-sdf512.npy')).astype('<f2').tobytes()).decode(),
    '__CASCA__': base64.b64encode(np.load(os.path.join(pasta, 'elem-casca128.npy')).astype('<f4').tobytes()).decode(),
}
for k, v in troca.items():
    assert k in html, k
    html = html.replace(k, v)
open(os.path.join(pasta, 'elem.html'), 'w', encoding='utf-8').write(html)
print('elem.html', len(html) // 1024, 'KB')
