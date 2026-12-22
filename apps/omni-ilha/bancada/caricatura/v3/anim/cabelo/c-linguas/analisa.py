# Analise rapida das cores do cabelo do B2 (paleta real para quantizar a chama).
import sys, os
import cv2
import numpy as np

p = os.path.dirname(os.path.abspath(__file__))
im = cv2.imread(os.path.join(p, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
a = im[..., 3] / 255.0
rgb = im[..., :3][..., ::-1]
m = a > 0.9
px = rgb[m].reshape(-1, 3).astype(np.float32)
lum = px @ np.array([0.299, 0.587, 0.114], np.float32)
print('px', len(px), 'lum pct', np.percentile(lum, [1, 5, 25, 50, 75, 95, 99]).round(1))
crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5)
for k in (4, 5):
    _, lab, cen = cv2.kmeans(px[::7].copy(), k, None, crit, 3, cv2.KMEANS_PP_CENTERS)
    ordem = np.argsort(cen @ np.array([0.299, 0.587, 0.114]))
    cont = np.bincount(lab.ravel(), minlength=k)
    print('k', k)
    for i in ordem:
        c = cen[i]
        print('  ', (c / 255).round(3), 'lum', round(float(c @ np.array([0.299, 0.587, 0.114])), 1), 'frac', round(cont[i] / len(lab), 3))
# pixels escuros nao azuis (orelhas pretas)
esc = m & (rgb.max(axis=2) < 60)
ys, xs = np.nonzero(esc)
print('escuros', esc.sum(), (xs.min(), xs.max(), ys.min(), ys.max()) if len(xs) else None)
ys, xs = np.nonzero(a > 0.5)
print('bbox cabelo', xs.min(), xs.max(), ys.min(), ys.max())
