import cv2, numpy as np, sys
F = sys.argv[1]; t = []
for g in sys.argv[2].split(','):
    im = cv2.imread(F + '\\poses\\ang%s.png' % g)[10:390, 50:350]
    cv2.putText(im, g, (6, 20), 0, 0.55, (220,220,220), 1, cv2.LINE_AA); t.append(im)
cv2.imwrite(F + '\\gera\\poses.png', np.hstack(t))
