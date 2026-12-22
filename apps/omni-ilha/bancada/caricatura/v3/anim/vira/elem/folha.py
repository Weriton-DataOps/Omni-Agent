# Junta imagens lado a lado (mesma altura), com rótulo.  Uso: folha.py <saida> <altura> <img[=rótulo]> ...
import sys
import cv2
import numpy as np

saida, alt = sys.argv[1], int(sys.argv[2])
cols = []
for arg in sys.argv[3:]:
    nome, _, rot = arg.partition('=')
    im = cv2.imread(nome, cv2.IMREAD_COLOR)
    if im is None:
        im = np.zeros((alt, alt, 3), np.uint8)
    im = cv2.resize(im, (int(round(im.shape[1] * alt / im.shape[0])), alt), interpolation=cv2.INTER_AREA)
    if rot:
        cv2.putText(im, rot, (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 0), 3)
        cv2.putText(im, rot, (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
    cols.append(im)
cv2.imwrite(saida, np.concatenate(cols, 1))
