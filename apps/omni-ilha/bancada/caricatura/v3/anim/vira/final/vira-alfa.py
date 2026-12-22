# Diagnóstico: alfa do cabelo (realce de 0.6..1) e canais do aux, recorte, para as chaves pedidas.
# Uso: python vira-alfa.py <pasta_camadas> <saida.png> <chaves>
import sys, os, cv2, numpy as np
C, out = sys.argv[1], sys.argv[2]
lin = []
for k in sys.argv[3].split(','):
    c = cv2.imread(os.path.join(C, k + '-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
    a = c[..., 3] / 255
    x = cv2.imread(os.path.join(C, k + '-aux.png')).astype(np.float32) / 255   # BGR: B sigilo, G emissor, R raiz
    real = np.clip((a - 0.6) / 0.4, 0, 1) * 255
    fum = (x[..., 1] * np.clip((x[..., 2] - 0.45) / 0.45, 0, 1)) * 255 * 2
    cel = [real, x[..., 2] * 255, x[..., 1] * 255, fum]
    lin.append(np.hstack([cv2.resize(np.clip(v, 0, 255), (256, 256), interpolation=cv2.INTER_AREA) for v in cel]))
    print(k, 'alfa: px 0.05<a<0.95 =', int(((a > 0.05) & (a < 0.95)).sum()))
cv2.imwrite(out, np.vstack(lin).astype(np.uint8))
