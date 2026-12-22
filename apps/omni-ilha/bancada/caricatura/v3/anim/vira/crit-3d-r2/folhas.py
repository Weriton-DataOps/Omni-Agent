import cv2, numpy as np, os, sys
D = os.path.dirname(os.path.abspath(__file__))
Q = os.path.join(D, 'q')
def q(i): return cv2.imread(os.path.join(Q, 'f%03d.png' % i))
def folha(idx, nome, cols, tam, crop=None):
    ims = []
    for i in idx:
        im = q(i)
        if crop: x0, y0, x1, y1 = crop; im = im[y0:y1, x0:x1]
        im = cv2.resize(im, (tam, int(tam * im.shape[0] / im.shape[1])), interpolation=cv2.INTER_AREA)
        cv2.putText(im, str(i), (4, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 255, 255), 1, cv2.LINE_AA)
        ims.append(im)
    h, w = ims[0].shape[:2]
    rows = (len(ims) + cols - 1) // cols
    out = np.full((rows * h, cols * w, 3), 40, np.uint8)
    for k, im in enumerate(ims):
        r, c = divmod(k, cols); out[r*h:(r+1)*h, c*w:(c+1)*w] = im
    cv2.imwrite(os.path.join(D, nome), out)
# travessia esquerda->direita (t 4.00..5.08)
folha(range(121, 151), 'giro30-travessia.png', 6, 256)
# primeira virada (frente -> esquerda) 30 quadros
folha(range(36, 66), 'giro30-primeira.png', 6, 256)
# volta final (direita -> frente)
folha(range(208, 238), 'giro30-volta.png', 6, 256)
esp = [0, 24, 45, 64, 82, 105, 130, 160, 190, 215, 240, 270]
folha(esp, 'espalhados12.png', 4, 384)
# zoom testa / linha do cabelo
folha(range(121, 151), 'zoom-testa-travessia.png', 6, 256, crop=(190, 220, 580, 480))
folha(range(36, 66), 'zoom-testa-primeira.png', 6, 256, crop=(190, 220, 580, 480))
# diferenca media entre vizinhos (todos)
prev = None; dif = []
for i in range(285):
    im = q(i).astype(np.float32)
    if prev is not None: dif.append(float(np.abs(im - prev).mean()))
    prev = im
s = ' '.join('%d:%.1f' % (i + 1, d) for i, d in enumerate(dif))
open(os.path.join(D, 'dif.txt'), 'w').write(s)
print(s)
