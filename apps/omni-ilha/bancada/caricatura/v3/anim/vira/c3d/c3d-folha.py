# folha de contato: c3d-folha.py <saida.png> <colunas> <largura_celula> <img1> <img2> ...
import sys, cv2, numpy as np
out, cols, w = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
ims = []
for p in sys.argv[4:]:
    im = cv2.imread(p); h = int(im.shape[0] * w / im.shape[1]); ims.append(cv2.resize(im, (w, h), interpolation=cv2.INTER_AREA))
h = max(i.shape[0] for i in ims); rows = (len(ims) + cols - 1) // cols
folha = np.full((rows * h, cols * w, 3), (24, 21, 20), np.uint8)
for k, im in enumerate(ims):
    r, c = divmod(k, cols); folha[r*h:r*h+im.shape[0], c*w:c*w+w] = im
cv2.imwrite(out, folha)
