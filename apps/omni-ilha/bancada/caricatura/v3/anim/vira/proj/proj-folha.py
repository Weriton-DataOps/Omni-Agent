# Folha de poses: junta pose_<graus>.png lado a lado com o ângulo escrito embaixo.
# Uso: python proj-folha.py <pasta_poses> <saida.png> <graus,graus,...> [lado=384]
import sys, os
import cv2
import numpy as np

pasta, saida, graus = sys.argv[1], sys.argv[2], sys.argv[3].split(',')
lado = int(sys.argv[4]) if len(sys.argv) > 4 else 384
tiles = []
for g in graus:
    im = cv2.resize(cv2.imread(os.path.join(pasta, 'pose_%s.png' % g)), (lado, lado), interpolation=cv2.INTER_AREA)
    faixa = np.full((34, lado, 3), (24, 21, 20), np.uint8)
    txt = '%s graus' % g
    (w, _), _ = cv2.getTextSize(txt, cv2.FONT_HERSHEY_SIMPLEX, 0.6, 1)
    cv2.putText(faixa, txt, ((lado - w) // 2, 23), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (166, 147, 138), 1, cv2.LINE_AA)
    tiles.append(np.vstack([im, faixa]))
cv2.imwrite(saida, np.hstack(tiles))
print(saida)
