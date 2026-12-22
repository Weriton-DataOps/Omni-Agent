# Folha das poses paradas: linha 1 = esquerda (0, -6 ... -50), linha 2 = direita (0, 6 ... 50).
# Uso: python vira-folha-poses.py <pasta_poses> <saida.png> [lista de módulos de ângulo]
import sys, os, cv2, numpy as np
P, OUT = sys.argv[1], sys.argv[2]
angs = [int(x) for x in (sys.argv[3] if len(sys.argv) > 3 else '0,6,12,24,34,42,50').split(',')]
def cel(g):
    im = cv2.imread(os.path.join(P, 'ang%d.png' % g))
    c = im[30:480, 56:456].copy()
    cv2.putText(c, '%+d' % g, (8, 22), 0, 0.6, (220, 220, 220), 1, cv2.LINE_AA); return c
cv2.imwrite(OUT, np.vstack([np.hstack([cel(-g if g else 0) for g in angs]), np.hstack([cel(g) for g in angs])]))
