# Procura a origem do vermelho nas camadas: pixels com cor (premultiplicada pelo alfa) R > G+40/255*... e R > B.
# Uso: python vira-vermelho-camadas.py <pasta_camadas> [vistas]
import cv2, numpy as np, sys, os, glob
C = sys.argv[1]
for f in sorted(glob.glob(os.path.join(C, '*-rosto.png')) + glob.glob(os.path.join(C, '*-cabelo.png'))):
    im = cv2.imread(f, cv2.IMREAD_UNCHANGED).astype(np.float32)
    a = im[..., 3] / 255.0
    b, g, r = im[..., 0], im[..., 1], im[..., 2]
    m = (r > g + 40) & (r > b) & (a > 0.02)
    pm = (r * a > g * a + 15) & (r > b) & (a > 0.02)
    ys, xs = np.nonzero(m)
    s = '' if not len(xs) else ' centro (%d,%d) alfa medio %.2f R max %d' % (xs.mean(), ys.mean(), a[m].mean(), r[m].max())
    print(os.path.basename(f), 'cru', int(m.sum()), 'premult', int(pm.sum()), s)
if len(sys.argv) > 2:
    for f in sorted(glob.glob(os.path.join(sys.argv[2], '*.png'))):
        im = cv2.imread(f).astype(np.int32); b, g, r = im[..., 0], im[..., 1], im[..., 2]
        m = (r > g + 40) & (r > b)
        print('vista', os.path.basename(f), int(m.sum()))
