# Recorta e amplia uma região de uma imagem (inspeção).  Uso: python zoom.py <img> <x0> <y0> <x1> <y1> <saida> [escala=3]
import sys
import cv2
im = cv2.imread(sys.argv[1], cv2.IMREAD_UNCHANGED)
x0, y0, x1, y1 = map(int, sys.argv[2:6])
k = float(sys.argv[7]) if len(sys.argv) > 7 else 3
r = im[y0:y1, x0:x1]
r = cv2.resize(r, None, fx=k, fy=k, interpolation=cv2.INTER_NEAREST)
cv2.imwrite(sys.argv[6], r)
