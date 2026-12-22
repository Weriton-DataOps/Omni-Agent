# Recorte ampliado do cabelo em quadros seguidos (para olhar o escoamento de perto).
# Uso: python recorte.py <pasta_quadros> <saida.png> <q0> <passo> <n>
import sys, os
import cv2
import numpy as np

pasta, saida, q0, passo, n = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
tiles = []
for i in range(n):
    im = cv2.imread(os.path.join(pasta, '%04d.png' % (q0 + i * passo)))
    c = im[30:270, 110:410]
    c = cv2.resize(c, (c.shape[1] * 3 // 2, c.shape[0] * 3 // 2), interpolation=cv2.INTER_NEAREST)
    cv2.putText(c, str(q0 + i * passo), (6, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (200, 200, 200), 1)
    tiles.append(c)
linhas = [np.hstack(tiles[j:j + 3]) for j in range(0, len(tiles), 3)]
cv2.imwrite(saida, np.vstack(linhas))
print('ok')
