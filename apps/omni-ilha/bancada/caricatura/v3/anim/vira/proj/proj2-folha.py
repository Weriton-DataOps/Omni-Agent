# Folha de poses em linhas: junta pose_<yaw>p<pitch>.png com yaw e pitch escritos embaixo; '/' separa as linhas.
# Uso: python proj2-folha.py <pasta_poses> <saida.png> <yaw[:pitch],...[/yaw[:pitch],...]> [lado=300]
import sys, os
import cv2
import numpy as np

pasta, saida, linhas = sys.argv[1], sys.argv[2], sys.argv[3].split('/')
lado = int(sys.argv[4]) if len(sys.argv) > 4 else 300
fundo = (24, 21, 20)
blocos = []
for linha in linhas:
    tiles = []
    for g in linha.split(','):
        yaw, pit = (g.split(':') + ['0'])[:2]
        im = cv2.resize(cv2.imread(os.path.join(pasta, 'pose_%sp%s.png' % (yaw, pit))), (lado, lado), interpolation=cv2.INTER_AREA)
        faixa = np.full((34, lado, 3), fundo, np.uint8)
        txt = 'yaw %s' % yaw + ('  pitch %+d' % int(pit) if int(pit) else '')
        (w, _), _ = cv2.getTextSize(txt, cv2.FONT_HERSHEY_SIMPLEX, 0.55, 1)
        cv2.putText(faixa, txt, ((lado - w) // 2, 23), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (166, 147, 138), 1, cv2.LINE_AA)
        tiles.append(np.vstack([im, faixa]))
    blocos.append(np.hstack(tiles))
larg = max(b.shape[1] for b in blocos)
blocos = [np.hstack([b, np.full((b.shape[0], larg - b.shape[1], 3), fundo, np.uint8)]) for b in blocos]
cv2.imwrite(saida, np.vstack(blocos))
print(saida)
