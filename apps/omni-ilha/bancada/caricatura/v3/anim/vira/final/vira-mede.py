import cv2, numpy as np, sys, json
Q = sys.argv[1]
A, D, SX, INC = [], [], [], []
ant = None
for i in range(1, 301):
    im = cv2.imread(Q + '\\%04d.png' % i).astype(np.float32)
    b, g, r = im[..., 0], im[..., 1], im[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    cia = (g > 150) & (b > 150) & (r < 140) & (g > 0.82 * b)
    cab = ((((b > 80) & (b - r > 55)) | (lum > 175)) & ~cv2.dilate(cia.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool))
    A.append(int(cab.sum()))
    D.append(0 if ant is None else float(np.mean(np.abs(cab.astype(np.float32) - ant))))
    ant = cab.astype(np.float32)
    ys, xs = np.nonzero(cia)
    if len(xs) > 30:
        SX.append(float(xs.mean()))
        # inclinação da haste: ajuste x = a*y + c nos pixels ciano mais à esquerda/direita? usa PCA dos pixels finos
        c = np.cov(np.vstack([xs, ys])); w, v = np.linalg.eigh(c); ax = v[:, 1]
        INC.append(float(np.degrees(np.arctan2(ax[0], ax[1]))) if ax[1] != 0 else 90.0)
    else:
        SX.append(float('nan')); INC.append(float('nan'))
A = np.array(A); dA = np.abs(np.diff(A)) / A[:-1] * 100
print('area frente (q1-30) media', int(A[:30].mean()), '| max geral', A.max(), 'no quadro', A.argmax() + 1)
for a, b in ((60, 105), (135, 145), (150, 190), (200, 230), (250, 300)):
    print('area quadros %d-%d media %d max %d' % (a, b, A[a-1:b].mean(), A[a-1:b].max()))
o = np.argsort(dA)[::-1][:6]
print('maiores saltos de area (%):', [(int(k) + 1, int(k) + 2, round(float(dA[k]), 1)) for k in o])
D = np.array(D); o = np.argsort(D)[::-1][:6]
print('maior diferenca de cabelo entre quadros:', [(int(k), int(k) + 1, round(float(D[k]) * 100, 2)) for k in o], 'mediana', round(float(np.median(D[1:])) * 100, 2))
SX = np.array(SX); print('sigilo x q1..60 a cada 3:', [int(x) if x == x else -1 for x in SX[0:60:3]])
INC = np.array(INC); print('inclinacao do sigilo (graus) min/max:', round(float(np.nanmin(INC)), 1), round(float(np.nanmax(INC)), 1), 'quadros >5:', [int(k) + 1 for k in np.nonzero(np.abs(INC) > 5)[0]][:20])
dsx = np.abs(np.diff(SX)); print('maior pulo do sigilo em x (px):', [(int(k) + 1, round(float(dsx[k]), 1)) for k in np.argsort(np.nan_to_num(dsx))[::-1][:5]])
