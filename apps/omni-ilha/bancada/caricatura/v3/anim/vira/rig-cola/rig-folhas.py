# Folhas de contato do rig: rig-tira.png (10 momentos do roteiro) e rig-giro.png (24 quadros seguidos da travessia).
# Uso: python rig-folhas.py <pasta_quadros> <pasta_saida> [fps=30]
import sys, os
import cv2
import numpy as np

q, saida = sys.argv[1], sys.argv[2]
fps = float(sys.argv[3]) if len(sys.argv) > 3 else 30.0
X, Y, W, H = 124, 40, 520, 700   # recorte da cabeça no quadro de 768


def quadro(t):
    i = int(round(t * fps)) + 1
    im = cv2.imread(os.path.join(q, '%04d.png' % i))
    return im[Y:Y + H, X:X + W], i


def rotula(im, txt):
    im = im.copy()
    cv2.putText(im, txt, (10, im.shape[0] - 12), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (150, 140, 130), 1, cv2.LINE_AA)
    return im


# tira: frente, antecipação, meio do giro, passa do ponto, segura esq., cruza a frente, passa do ponto, segura dir., volta, frente
momentos = [(0.50, 'frente'), (1.34, 'antecipa'), (1.70, 'gira'), (2.00, 'passa'), (2.90, 'segura esq'),
            (4.08, 'cruza'), (4.48, 'passa'), (5.40, 'segura dir'), (6.55, 'volta'), (8.20, 'frente')]
tira = []
for t, nome in momentos:
    im, i = quadro(t)
    im = cv2.resize(im, None, fx=0.6, fy=0.6, interpolation=cv2.INTER_AREA)
    tira.append(rotula(im, '%s %.2fs' % (nome, t)))
cv2.imwrite(os.path.join(saida, 'rig-tira.png'), np.hstack(tira))

# giro: 24 quadros consecutivos da travessia esquerda -> direita (3,68 s a 4,48 s)
ini = int(round(3.68 * fps)) + 1
cel = []
for k in range(24):
    i = ini + k
    im = cv2.imread(os.path.join(q, '%04d.png' % i))[Y:Y + H, X:X + W]
    im = cv2.resize(im, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    cel.append(rotula(im, '#%d %.3fs' % (i, (i - 1) / fps)))
linhas = [np.hstack(cel[r * 8:(r + 1) * 8]) for r in range(3)]
cv2.imwrite(os.path.join(saida, 'rig-giro.png'), np.vstack(linhas))
print('folhas ok, giro', ini, '..', ini + 23)
