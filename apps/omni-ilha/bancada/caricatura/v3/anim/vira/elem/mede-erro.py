# Erro da pose yaw 0 / pitch 0 (enq=arte) contra o b2-arte. Uso: python -E -P mede-erro.py <pasta_anim> <pose.png> [saida_dif.png]
# Mede erro absoluto médio (0..255, média dos 3 canais) na tela toda, no rosto (b2-rosto) e no cabelo (b2-cabelo alfa),
# e a fração de pixels com erro > 40. A arte do B2 é um quadro parado; a pose tem a chama animada (t = 2 s).
import sys, os
import cv2
import numpy as np

anim, pose = sys.argv[1], sys.argv[2]
arte = cv2.imread(os.path.join(anim, 'b2-arte.png'), cv2.IMREAD_COLOR)
img = cv2.imread(pose, cv2.IMREAD_COLOR)
H = img.shape[0]
arte = cv2.resize(arte, (H, H), interpolation=cv2.INTER_AREA).astype(np.float32)
img = img.astype(np.float32)
rosto = cv2.imread(os.path.join(anim, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED)
cab = cv2.imread(os.path.join(anim, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED)


def masc(m):
    a = m[..., 3] if m.ndim == 3 and m.shape[2] == 4 else (m if m.ndim == 2 else m.max(-1))
    return cv2.resize(a, (H, H), interpolation=cv2.INTER_AREA) > 127


mr, mc = masc(rosto), masc(cab)
d = np.abs(img - arte).mean(-1)
for nome, m in (('tela', np.ones_like(mr)), ('rosto', mr & ~mc), ('cabelo', mc)):
    print(nome, 'erro medio', round(float(d[m].mean()), 2), '| >40:', round(float((d[m] > 40).mean() * 100), 1), '%')
if len(sys.argv) > 3:
    cv2.imwrite(sys.argv[3], np.clip(d * 3, 0, 255).astype(np.uint8))
