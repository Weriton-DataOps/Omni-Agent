# Recorte de camadas de cabelo (sobre o fundo) e das vistas, lado a lado, para caçar traço espúrio.
# Uso: python vira-recorte.py <pasta_final> <saida.png> <chaves> <y0,y1,x0,x1>
import sys, os, cv2, numpy as np
F, out = sys.argv[1], sys.argv[2]
y0, y1, x0, x1 = [int(v) for v in sys.argv[4].split(',')]
fundo = np.array([0x18, 0x15, 0x14], np.float32)
cel = []
for k in sys.argv[3].split(','):
    c = cv2.imread(os.path.join(F, 'camadas', k + '-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
    a = c[..., 3:4] / 255
    comp = c[..., :3] * a + fundo * (1 - a)
    v = cv2.imread(os.path.join(F, 'vistas', k + '.png')).astype(np.float32)
    for im in (comp, v):
        r = np.clip(im[y0:y1, x0:x1], 0, 255).astype(np.uint8).copy(); cv2.putText(r, k, (5, 16), 0, 0.5, (255, 255, 255), 1); cel.append(r)
cv2.imwrite(out, np.hstack(cel).clip(0, 255).astype(np.uint8))
