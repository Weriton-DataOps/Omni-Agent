import cv2, numpy as np, sys
F = sys.argv[1]; t = []
for k in ['34esq','20esq','frente','20dir','28dir','45dir','65dir']:
    im = cv2.imread(F + '\\vistas\\' + k + '.png'); im = cv2.resize(im, (400, 400), interpolation=cv2.INTER_AREA)
    for y in (int(914*400/1024), int(560*400/1024), int(380*400/1024), int(50*400/1024)): cv2.line(im, (0, y), (399, y), (60, 60, 90), 1)
    cv2.putText(im, k, (8, 22), 0, 0.6, (220,220,220), 1, cv2.LINE_AA); t.append(im)
cv2.imwrite(F + '\\gera\\folha3.png', np.hstack(t))
