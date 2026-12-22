# Tira o sigilo da arte original do Omni e deixa só a chama, para as variantes animarem a chama
# de verdade em vez de imitá-la. Rodar de novo regenera tudo:
#   python extrair.py "C:\Users\wp.santos\Documents\Overcore Studio\apps\omni-pessoal\recursos\arte-omni.png"
#
# Saídas (nesta pasta):
#   chama-omni.png    RGBA só da chama (o preto da arte vira alfa; cor desmultiplicada), recortada
#   chama-omni.json   onde o anel do sigilo estava no recorte (cx, cy, R em px) para alinhar com o
#                     sigilo vetorial do nucleo.js, que usa as mesmas unidades de R
#   mascara-sigilo.png  o que foi apagado (conferência)
#   arte-recorte.png  a arte inteira no mesmo recorte (referência para crítica lado a lado)
import json
import sys
from pathlib import Path

import cv2
import numpy as np

aqui = Path(__file__).resolve().parent
arte = cv2.imread(sys.argv[1], cv2.IMREAD_COLOR)
if arte is None:
    sys.exit(f'não abriu {sys.argv[1]}')

hsv = cv2.cvtColor(arte, cv2.COLOR_BGR2HSV)
# o traço do sigilo é branco quase puro; a chama, mesmo nas bordas claras, puxa para o azul
branco = ((hsv[..., 2] > 225) & (hsv[..., 1] < 110)).astype(np.uint8)
n, rotulos, stats, _ = cv2.connectedComponentsWithStats(branco, 8)
# só os pedaços grandes são traço; faísca e fio claro de chama são pequenos
grandes = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] > 2000]
traco = np.isin(rotulos, grandes).astype(np.uint8)

# anel: a linha em que o traço é mais largo é o diâmetro horizontal (cy), e as pontas dão cx ± R
ys, xs = np.nonzero(traco)
larguras = {}
for y in range(ys.min(), ys.max() + 1):
    linha = xs[ys == y]
    if len(linha):
        larguras[y] = (linha.min(), linha.max())
cy = max(larguras, key=lambda y: larguras[y][1] - larguras[y][0])
x0, x1 = larguras[cy]
cx = (x0 + x1) / 2
# a medida do nucleo.js é o eixo do traço; o branco vai até a borda externa, então desconta meio traço
espessura = int(np.sum(traco[cy, int(x0):int(x0) + 60]))
R = (x1 - x0) / 2 - espessura / 2

# apaga o traço com folga para levar junto o miolo do halo, e preenche com a chama em volta
folga = max(3, int(R * 0.07))
mascara = cv2.dilate(traco * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * folga + 1,) * 2))
limpa = cv2.inpaint(arte, mascara, max(9, int(R * 0.08)), cv2.INPAINT_TELEA)

# preto vira alfa: alfa = canal mais forte, cor = cor / alfa (desmultiplica do fundo preto)
f = limpa.astype(np.float32) / 255
alfa = f.max(axis=2)
cor = np.where(alfa[..., None] > 1e-3, f / np.maximum(alfa[..., None], 1e-3), 0)
rgba = np.dstack([cor * 255, alfa * 255]).clip(0, 255).astype(np.uint8)

# recorta na caixa da chama (alfa visível) com margem
vis = np.nonzero(alfa > 0.04)
m = int(R * 0.15)
t, b = max(0, vis[0].min() - m), min(arte.shape[0], vis[0].max() + m)
l, r = max(0, vis[1].min() - m), min(arte.shape[1], vis[1].max() + m)
cv2.imwrite(str(aqui / 'chama-omni.png'), rgba[t:b, l:r])
cv2.imwrite(str(aqui / 'mascara-sigilo.png'), mascara[t:b, l:r])
cv2.imwrite(str(aqui / 'arte-recorte.png'), arte[t:b, l:r])
meta = {
    'origem': sys.argv[1],
    'largura': int(r - l), 'altura': int(b - t),
    'cx': round(float(cx - l), 1), 'cy': round(float(cy - t), 1), 'R': round(float(R), 1),
    'espessuraTraco': espessura,
    'nota': 'cx, cy, R em px do recorte; mesmo R do nucleo.js (eixo do traço do anel)',
}
(aqui / 'chama-omni.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf-8')

# A mesma chama embutida num .js como data: URI. Em file:// (bancada e ilha), imagem lida do disco
# contamina o canvas e o WebGL recusa a textura (SecurityError); data: não contamina. 640 px de altura
# sobra para a lupa 5× em tela 2× (~400 px de chama).
import base64
escala = 640 / (b - t)
menor = cv2.resize(rgba[t:b, l:r], None, fx=escala, fy=escala, interpolation=cv2.INTER_AREA)
ok, png = cv2.imencode('.png', menor)
dados = {
    'src': 'data:image/png;base64,' + base64.b64encode(png.tobytes()).decode('ascii'),
    'largura': int(menor.shape[1]), 'altura': int(menor.shape[0]),
    'cx': round(meta['cx'] * escala, 2), 'cy': round(meta['cy'] * escala, 2), 'R': round(meta['R'] * escala, 2),
}
(aqui / 'chama-omni-dados.js').write_text(
    "'use strict';\n// Gerado por extrair.py: a chama da arte do Omni sem o sigilo, como data: URI (não contamina\n"
    "// canvas nem WebGL em file://). cx, cy, R = onde estava o anel, em px desta imagem.\n"
    'window.OmniChama = ' + json.dumps(dados) + ';\n', encoding='utf-8')
print(json.dumps(meta, ensure_ascii=False))
print('embutida', dados['largura'], 'x', dados['altura'], len(dados['src']) // 1024, 'KB')
