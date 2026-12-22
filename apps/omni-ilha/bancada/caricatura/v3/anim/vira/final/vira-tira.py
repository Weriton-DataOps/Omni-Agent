# Tira de 8 quadros cobrindo o giro inteiro (recorte 600x690 de cada quadro 768, com o tempo e a pose).
# Uso: python vira-tira.py <pasta_quadros> <saida.png>
import sys, os
import cv2
import numpy as np

Q, OUT = sys.argv[1], sys.argv[2]
MOM = [(0.60, 'frente'), (1.80, 'virando p/ esq.'), (3.00, '3/4 esq. (segura)'), (4.10, 'cruzando'),
       (4.40, 'virando p/ dir.'), (5.70, '3/4 dir. (segura)'), (6.95, 'voltando'), (9.00, 'frente (assentou)')]
tiras = []
for t, rot in MOM:
    im = cv2.imread(os.path.join(Q, '%04d.png' % (int(round(t * 30)) + 1)))
    c = im[40:730, 84:684].copy()
    cv2.putText(c, '%.2f s  %s' % (t, rot), (14, 32), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (200, 205, 215), 2, cv2.LINE_AA)
    tiras.append(c)
cv2.imwrite(OUT, np.hstack(tiras))
print('tira', OUT)
