# Mede o contorno frontal do rosto (b2-rosto.png) e o perfil do rosto nas vistas-b 1 e 5 (recorte1024).
# Saída: elem-medidas.json com, por linha (px da arte 1024): frente = [x0, x1] do rosto sem orelhas;
# perfil5/perfil1 = [x0, x1] da obsidiana na vista de perfil. Uso: python -E -P mede-perfil.py <pasta_anim> <pasta_elem>
import sys, os, json
import cv2
import numpy as np

anim, elem = sys.argv[1], sys.argv[2]
vb = os.path.join(anim, 'vira', 'vistas-b')

ros = cv2.imread(os.path.join(anim, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED)
a = ros[..., 3] > 127
H, W = a.shape
frente = {}
for y in range(H):
    xs = np.nonzero(a[y])[0]
    if len(xs):
        frente[y] = [int(xs.min()), int(xs.max())]


def obsidiana(nome, semente):
    im = cv2.imread(os.path.join(vb, nome), cv2.IMREAD_COLOR).astype(np.float32)
    b, g, r = im[..., 0], im[..., 1], im[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    fundo = np.median(im[:30, :30].reshape(-1, 3), axis=0)
    dif = np.abs(im - fundo).max(axis=2)
    sil = dif > 8
    # obsidiana: pouco saturada e não muito clara, ou o aro azul fino (fecha a forma)
    esc = sil & (((b - r) < 60) & (lum < 150))
    esc = cv2.morphologyEx(esc.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    esc = cv2.morphologyEx(esc, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    n, rot, est, _ = cv2.connectedComponentsWithStats(esc)
    m = rot == rot[semente[1], semente[0]]
    m = cv2.dilate(m.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    m &= sil
    out = {}
    for y in range(m.shape[0]):
        xs = np.nonzero(m[y])[0]
        if len(xs):
            out[y] = [int(xs.min()), int(xs.max())]
    cv2.imwrite(os.path.join(elem, 'prova-' + nome), (m * 255).astype(np.uint8))
    return out, sil


p5, sil5 = obsidiana('recorte1024-5-perfil-dir.png', (650, 700))
p1, sil1 = obsidiana('recorte1024-1-perfil-esq.png', (380, 700))
p3, sil3 = obsidiana('recorte1024-3-frente.png', (512, 700))


def silh(s):
    o = {}
    for y in range(s.shape[0]):
        xs = np.nonzero(s[y])[0]
        if len(xs):
            o[y] = [int(xs.min()), int(xs.max())]
    return o


json.dump({'frente': frente, 'perfil5': p5, 'perfil1': p1, 'frente3': p3,
           'sil5': silh(sil5), 'sil1': silh(sil1), 'sil3': silh(sil3)}, open(os.path.join(elem, 'elem-medidas.json'), 'w'))
for y in range(360, 940, 20):
    print(y, frente.get(y), p3.get(y), '|', p5.get(y), p1.get(y))
