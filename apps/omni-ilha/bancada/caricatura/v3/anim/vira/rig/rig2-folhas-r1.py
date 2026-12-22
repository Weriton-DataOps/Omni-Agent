# Folhas do rig2 (guinada + aceno):
#   rig2-tira.png   momentos do roteiro de 12 s (2 linhas de 7), tirados dos quadros gravados
#   rig2-folhas.png matriz de poses paradas guinada x aceno (5 x 5), tiradas de <pasta_poses>/pose_<g>_<p>.png (512 px)
# Uso: python rig2-folhas.py <pasta_quadros> <pasta_poses> <pasta_saida> [fps=30] [pmax=18]
import sys, os
import cv2
import numpy as np

q, pp, saida = sys.argv[1], sys.argv[2], sys.argv[3]
fps = float(sys.argv[4]) if len(sys.argv) > 4 else 30.0
pmax = float(sys.argv[5]) if len(sys.argv) > 5 else 18.0
X, Y, W, H = 124, 20, 520, 730   # recorte da cabeça no quadro de 768 (o aceno sobe e desce a cabeça inteira)


def rotula(im, txt, esc=0.55):
    im = im.copy()
    cv2.putText(im, txt, (10, im.shape[0] - 12), cv2.FONT_HERSHEY_SIMPLEX, esc, (150, 140, 130), 1, cv2.LINE_AA)
    return im


momentos = [(0.50, 'frente'), (1.02, 'antecipa'), (1.65, 'passa esq'), (2.30, 'segura esq'), (3.33, 'olha cima'),
            (3.95, 'segura cima'), (5.00, 'volta'),
            (5.95, 'cruza'), (6.40, 'passa dir'), (7.00, 'segura dir'), (8.12, 'olha baixo'), (8.70, 'segura baixo'),
            (9.82, 'diagonal'), (11.90, 'frente')]
cel = []
for t, nome in momentos:
    i = int(round(t * fps)) + 1
    im = cv2.imread(os.path.join(q, '%04d.png' % i))[Y:Y + H, X:X + W]
    im = cv2.resize(im, None, fx=0.45, fy=0.45, interpolation=cv2.INTER_AREA)
    cel.append(rotula(im, '%s %.2fs' % (nome, t), 0.45))
cv2.imwrite(os.path.join(saida, 'rig2-tira.png'), np.vstack([np.hstack(cel[:7]), np.hstack(cel[7:])]))

# matriz: colunas = guinada -30..30, linhas = aceno +pmax (cima) .. -pmax (baixo)
k = 512 / 768
x, y, w, h = int(X * k), int(Y * k), int(W * k), int(H * k)
gs = [-30, -15, 0, 15, 30]
ps = [pmax, pmax / 2, 0, -pmax / 2, -pmax]
lin = []
for p in ps:
    row = []
    for g in gs:
        nome = 'pose_%s_%s.png' % (g, ('%g' % p))
        im = cv2.imread(os.path.join(pp, nome))
        if im is None:
            raise SystemExit('falta ' + nome)
        row.append(rotula(im[y:y + h, x:x + w], 'guinada %+d  aceno %+g' % (g, p), 0.42))
    lin.append(np.hstack(row))
cv2.imwrite(os.path.join(saida, 'rig2-folhas.png'), np.vstack(lin))
print('folhas ok')
