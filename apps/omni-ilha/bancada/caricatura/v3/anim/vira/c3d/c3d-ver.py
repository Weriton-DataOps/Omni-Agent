# folha de inspeÃ§Ã£o: B2 de frente + poses do C3D (prova/<nome>/*.png) e IoU da silhueta de frente
# uso: c3d-ver.py <nome> [yaw1,yaw2,...]
import sys, os, cv2, numpy as np
c = os.path.dirname(os.path.abspath(__file__))
nome = sys.argv[1]
yaws = [int(v) for v in (sys.argv[2] if len(sys.argv) > 2 else '0').split(',')]
pasta = os.path.join(c, 'prova', nome)
b2 = cv2.resize(cv2.imread(os.path.join(c, '..', '..', 'b2-arte.png')), (512, 512), interpolation=cv2.INTER_AREA)
def arq(y): return os.path.join(pasta, ('m' if y < 0 else 'p') + '%03d.png' % abs(y))
ims = [b2] + [cv2.resize(cv2.imread(arq(y)), (512, 512), interpolation=cv2.INTER_AREA) for y in yaws]
def masc(im): return (np.abs(im.astype(int) - im[4, 4].astype(int)).sum(2) > 30).astype(np.uint8)
fr = ims[1]
a, b = masc(b2), masc(fr)
ov = np.zeros((512, 512, 3), np.uint8); ov[..., 2] = a * 200; ov[..., 1] = b * 200
ims.append(ov)
cols = 4
rows = (len(ims) + cols - 1) // cols
folha = np.full((rows * 512, cols * 512, 3), (24, 21, 20), np.uint8)
for k, im in enumerate(ims):
    r, q = divmod(k, cols); folha[r*512:(r+1)*512, q*512:(q+1)*512] = im
    rot = 'B2' if k == 0 else ('sobrepos' if k == len(ims) - 1 else str(yaws[k - 1]))
    cv2.putText(folha, rot, (q*512 + 8, r*512 + 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (200, 200, 200), 1)
cv2.imwrite(os.path.join(c, 'prova', 'ver-' + nome + '.png'), folha)
# medidas: altura do cabelo vs rosto (fraÃ§Ã£o da altura total da silhueta)
def ext(m):
    ys, xs = np.where(m); return xs.min(), xs.max(), ys.min(), ys.max()
print('iou %.3f' % ((a & b).sum() / max(1, (a | b).sum())), 'b2', ext(a), 'c3d', ext(b))
