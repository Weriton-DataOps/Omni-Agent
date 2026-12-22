# folha de inspeção do C360: B2 de frente + poses (prova/<nome>/*.png) e sobreposição da silhueta de frente
# uso: c360-ver.py <nome> <celula> <arquivo1> <arquivo2> ...   (o primeiro arquivo deve ser a pose de frente)
import sys, os, cv2, numpy as np
c = os.path.dirname(os.path.abspath(__file__))
nome, cel = sys.argv[1], int(sys.argv[2])
arqs = sys.argv[3:]
pasta = os.path.join(c, 'prova', nome)
b2 = cv2.resize(cv2.imread(os.path.join(c, '..', '..', 'b2-arte.png')), (cel, cel), interpolation=cv2.INTER_AREA)
ims = [b2] + [cv2.resize(cv2.imread(os.path.join(pasta, a)), (cel, cel), interpolation=cv2.INTER_AREA) for a in arqs]
def masc(im): return (np.abs(im.astype(int) - im[4, 4].astype(int)).sum(2) > 30).astype(np.uint8)
a, b = masc(b2), masc(ims[1])
ov = np.zeros((cel, cel, 3), np.uint8); ov[..., 2] = a * 200; ov[..., 1] = b * 200
ims.append(ov)
cols = 4
rows = (len(ims) + cols - 1) // cols
folha = np.full((rows * cel, cols * cel, 3), (24, 21, 20), np.uint8)
rots = ['B2'] + [os.path.splitext(x)[0] for x in arqs] + ['silhueta: vermelho B2, verde C360']
for k, im in enumerate(ims):
    r, q = divmod(k, cols); folha[r*cel:(r+1)*cel, q*cel:(q+1)*cel] = im
    cv2.putText(folha, rots[k], (q*cel + 8, r*cel + 22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 220, 255), 1)
cv2.imwrite(os.path.join(c, 'prova', 'ver-' + nome + '.png'), folha)
def ext(m):
    ys, xs = np.where(m); return xs.min(), xs.max(), ys.min(), ys.max()
print('iou %.3f' % ((a & b).sum() / max(1, (a | b).sum())), 'b2', ext(a), 'c360', ext(b))
