# Cascas do cabelo: a superfície 3D onde cada pintura de cabelo é "vestida".
#   zF(x, y): profundidade da casca da frente (b2-cabelo), por cima do rosto/couro
#   zB(x, y): profundidade da casca da nuca (costas180), por trás do crânio
#   w(y, z):  meia-largura da casca lateral (perfis), por fora do crânio
# Volume = elipsoide achatado (expoente 0.75: a borda não fica de quina, então a pintura não estica ao infinito),
# sempre pelo menos 0.012 por fora da cabeça analítica. Fora do volume a casca vira aleta no plano do meio.
# Saída: elem-casca.npy (1024x1024x3, para as âncoras) e elem-casca128.npy (128x128x4, vai para o shader).
# Uso: python -E -P elem-casca.py <pasta_elem>
import sys, os
import cv2
import numpy as np

elem = sys.argv[1]
H = 1024
CX0 = 0.5045
VC = np.array([CX0, 0.43, -0.02])
VS = np.array([0.33, 0.37, 0.235])
EXP = 0.75
FOLGA = 0.012

zfrente = np.load(os.path.join(elem, 'elem-zfrente.npy'))
zfundo = np.load(os.path.join(elem, 'elem-zfundo.npy'))
lado = np.load(os.path.join(elem, 'elem-lado.npy'))

g = (np.arange(H) + 0.5) / H
X, Y = np.meshgrid(g, g)                     # [y, x]
dx, dy = (X - VC[0]) / VS[0], (Y - VC[1]) / VS[1]
f = np.clip(1 - dx * dx - dy * dy, 0, 1) ** EXP
zF = VC[2] + VS[2] * f
zF = np.where(zfrente > -1, np.maximum(zF, zfrente + FOLGA), zF)
zB = VC[2] - VS[2] * f
zB = np.where(zfundo < 1, np.minimum(zB, zfundo - FOLGA), zB)

Z, Y2 = np.meshgrid(g - 0.5, g)              # lado: índice [y, z + 0.5]
dz, dy2 = (Z - VC[2]) / VS[2], (Y2 - VC[1]) / VS[1]
w = VS[0] * np.clip(1 - dz * dz - dy2 * dy2, 0, 1) ** EXP
w = np.where(lado > 0, np.maximum(w, lado + FOLGA), w)


def suave(m):
    return cv2.GaussianBlur(m.astype(np.float32), (0, 0), 5)


# suaviza só para cima/fora (o borrão não pode enterrar a casca na cabeça)
zF = np.maximum(suave(zF), zF - 0.0)
zB = np.minimum(suave(zB), zB)
w = np.maximum(suave(w), w)
zF, zB, w = suave(zF), suave(zB), suave(w)
zF = np.where(zfrente > -1, np.maximum(zF, zfrente + FOLGA * 0.5), zF)
zB = np.where(zfundo < 1, np.minimum(zB, zfundo - FOLGA * 0.5), zB)
w = np.where(lado > 0, np.maximum(w, lado + FOLGA * 0.5), w)

np.save(os.path.join(elem, 'elem-casca.npy'), np.stack([zF, zB, w]).astype(np.float32))
peq = np.stack([cv2.resize(m, (128, 128), interpolation=cv2.INTER_AREA) for m in (zF, zB, w, np.zeros_like(w))], -1)
np.save(os.path.join(elem, 'elem-casca128.npy'), peq.astype(np.float32))
for y in (100, 300, 500, 700):
    print('y', y, 'zF centro', round(float(zF[y, 516]), 3), 'zB centro', round(float(zB[y, 516]), 3), 'w z=0', round(float(w[y, 512]), 3), 'w z=-0.2', round(float(w[y, 307]), 3))
