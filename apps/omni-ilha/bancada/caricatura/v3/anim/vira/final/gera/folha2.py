import cv2, numpy as np, sys
g = sys.argv[1]
def l(ns):
    t=[]
    for n in ns:
        im = cv2.imread(g+'\\'+n+'.png'); im = cv2.resize(im[100:980, 140:900], (380, 440), interpolation=cv2.INTER_AREA)
        cv2.putText(im, n, (8, 22), 0, 0.6, (220,220,220), 1, cv2.LINE_AA); t.append(im)
    return np.hstack(t)
cv2.imwrite(g+'\\folha2.png', np.vstack([l(['28dir-a','45dir-a','65dir-a']), l(['28dir-b','45dir-b','65dir-b'])]))
