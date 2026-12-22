import cv2, numpy as np, sys
g, v = sys.argv[1], sys.argv[2]
ns = [v+'\\frente.png', v+'\\20dir.png'] + [g+'\\%s-%s.png' % (k, s) for k in ('28dir','45dir','65dir') for s in 'ab'] + [v+'\\34dir.png']
rot = ['frente','20dir','28a','28b','45a','45b','65a','65b','34dir(velho)']
t = []
for n, r in zip(ns, rot):
    im = cv2.resize(cv2.imread(n), (340, 340), interpolation=cv2.INTER_AREA)
    cv2.putText(im, r, (8, 22), 0, 0.6, (220,220,220), 1, cv2.LINE_AA); t.append(im)
cv2.imwrite(g + '\\folha.png', np.hstack(t))
