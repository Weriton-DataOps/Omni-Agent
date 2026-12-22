# Campo de distância do contorno de frente do sólido (px da arte, + dentro), para o aro do rosto.
# O contorno sai de elem-cabeca.py (elem-contorno.npy: y, x0, x1 em unidades da arte, contínuos), é rasterizado a 4x
# e medido lá: assim o campo e a malha concordam até fração de pixel e o aro não serrilha quando o rosto vira de lado.
# Uso: python -E -P elem-sdf.py <pasta_elem>
import sys, os
import cv2
import numpy as np

elem = sys.argv[1]
c = np.load(os.path.join(elem, 'elem-contorno.npy'))
K = 4
N = 1024 * K
SH = 4   # bits de subpixel do fillPoly
pol = np.concatenate([np.stack([c[:, 1], c[:, 0]], 1), np.stack([c[::-1, 2], c[::-1, 0]], 1)]) * N
m = np.zeros((N, N), np.uint8)
cv2.fillPoly(m, [np.round(pol * (1 << SH) - 0.5 * (1 << SH)).astype(np.int32)], 1, lineType=cv2.LINE_8, shift=SH)
sdf = (cv2.distanceTransform(m, cv2.DIST_L2, 5) - cv2.distanceTransform(1 - m, cv2.DIST_L2, 5)) / K
peq = cv2.resize(sdf, (512, 512), interpolation=cv2.INTER_AREA)
np.save(os.path.join(elem, 'elem-sdf512.npy'), np.clip(peq, -60, 60).astype(np.float16))
ys, xs = np.nonzero(m)
print('contorno y', ys.min() / K, ys.max() / K, 'x', xs.min() / K, xs.max() / K)
