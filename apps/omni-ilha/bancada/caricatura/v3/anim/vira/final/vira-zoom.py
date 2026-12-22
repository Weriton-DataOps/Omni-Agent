# Recorte ampliado (resolução cheia) de quadros, lado a lado: rosto + têmpora + orelha.
# Uso: python vira-zoom.py <pasta_quadros> <saida.png> <ids> [y0,y1,x0,x1]
import sys, cv2, numpy as np
Q, out = sys.argv[1], sys.argv[2]; ids = [int(x) for x in sys.argv[3].split(',')]
y0, y1, x0, x1 = [int(v) for v in (sys.argv[4] if len(sys.argv) > 4 else '220,700,190,590').split(',')]
t = []
for i in ids:
    im = cv2.imread(Q + '\\%04d.png' % i)[y0:y1, x0:x1].copy()
    cv2.putText(im, str(i), (6, 20), 0, 0.6, (220, 220, 220), 1, cv2.LINE_AA); t.append(im)
cv2.imwrite(out, np.hstack(t))
