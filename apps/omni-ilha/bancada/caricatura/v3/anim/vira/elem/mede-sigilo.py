# Mede a geometria do sigilo no b2-aux (canal B = máscara do sigilo; cv2 lê BGR, então é o índice 0).
import sys, os
import cv2
import numpy as np

aux = cv2.imread(os.path.join(sys.argv[1], 'b2-aux.png'), cv2.IMREAD_COLOR)
s = aux[..., 0].astype(np.float32) / 255
m = s > 0.35
ys, xs = np.nonzero(m)
print('bbox', xs.min(), xs.max(), ys.min(), ys.max())
# traço vertical: colunas com muitas linhas
col = m.sum(0)
xc = np.argmax(col)
lin = np.nonzero(m[:, xc - 1:xc + 2].any(1))[0]
print('coluna do traço', xc, 'linhas', lin.min(), lin.max())
larg = [np.nonzero(m[y])[0] for y in (520, 640, 660)]
print('largura do traço (linhas 640/660):', [(l.min(), l.max()) for l in larg[1:] if len(l)])
# ponto: componente no topo
n, rot, est, cen = cv2.connectedComponentsWithStats(m.astype(np.uint8))
for i in range(1, n):
    print('comp', i, est[i], cen[i])
# anel: pixels longe do traço
ann = m.copy(); ann[:, xc - 5:xc + 6] = False
ys2, xs2 = np.nonzero(ann[500:700]); ys2 = ys2 + 500
# ajuste de círculo por mínimos quadrados
A = np.c_[2 * xs2, 2 * ys2, np.ones(len(xs2))]
b = xs2 ** 2 + ys2 ** 2
cx, cy, c = np.linalg.lstsq(A, b, rcond=None)[0]
r = np.sqrt(c + cx ** 2 + cy ** 2)
d = np.sqrt((xs2 - cx) ** 2 + (ys2 - cy) ** 2)
print('anel centro', cx, cy, 'raio', r, 'esp', d.min(), d.max())
# perfil da intensidade cruzando o anel na horizontal (linha do centro)
y = int(round(cy))
print('perfil linha', y, (s[y, int(cx + r) - 8:int(cx + r) + 9] * 100).astype(int))
# ponto: maior componente acima da linha 500
top = m.copy(); top[495:] = False
ys3, xs3 = np.nonzero(top)
print('ponto centro', xs3.mean(), ys3.mean(), 'raio', np.sqrt(len(xs3) / np.pi))
