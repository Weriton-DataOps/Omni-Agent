import cv2, numpy as np, sys
F = sys.argv[1]; t = []
for k in ['34esq','frente','20dir','28dir','45dir','65dir']:
    c = cv2.imread(F + '\\camadas\\' + k + '-cabelo.png', cv2.IMREAD_UNCHANGED).astype(np.float32)
    r = cv2.imread(F + '\\camadas\\' + k + '-rosto.png', cv2.IMREAD_UNCHANGED).astype(np.float32)
    bg = np.array([24, 21, 20], np.float32)
    o = c[..., :3] * (c[..., 3:] / 255) + bg * (1 - c[..., 3:] / 255)
    o = r[..., :3] * (r[..., 3:] / 255) + o * (1 - r[..., 3:] / 255)
    o = o[330:960, 200:830]
    t.append(cv2.resize(o, (420, 420), interpolation=cv2.INTER_AREA))
cv2.imwrite(F + '\\gera\\camadas-sem-sigilo.png', np.hstack(t).astype(np.uint8))
