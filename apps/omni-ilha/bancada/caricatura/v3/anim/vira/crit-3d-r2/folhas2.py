import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cv2, numpy as np
D = os.path.dirname(os.path.abspath(__file__))
Q = os.path.join(D, 'q')
def folha(idx, nome, cols, tam, crop):
    ims = []
    for i in idx:
        im = cv2.imread(os.path.join(Q, 'f%03d.png' % i))
        x0, y0, x1, y1 = crop; im = im[y0:y1, x0:x1]
        im = cv2.resize(im, (tam, int(tam * im.shape[0] / im.shape[1])), interpolation=cv2.INTER_CUBIC)
        cv2.putText(im, str(i), (4, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 255), 1, cv2.LINE_AA)
        ims.append(im)
    h, w = ims[0].shape[:2]; rows = (len(ims) + cols - 1) // cols
    out = np.full((rows * h, cols * w, 3), 40, np.uint8)
    for k, im in enumerate(ims):
        r, c = divmod(k, cols); out[r*h:(r+1)*h, c*w:(c+1)*w] = im
    cv2.imwrite(os.path.join(D, nome), out)
# rosto/testa em zoom (regiao da cabeca inteira, sem topo das chamas)
folha(range(46, 66, 2), 'zoom-rosto-primeira.png', 5, 300, (180, 250, 600, 720))
folha(range(134, 154, 2), 'zoom-rosto-travessia.png', 5, 300, (180, 250, 600, 720))
folha([10, 100, 190, 270], 'zoom-testa-poses.png', 4, 384, (230, 260, 560, 480))
