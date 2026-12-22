# Procura pixels "vermelhos" (R > G+40 e R > B) nos quadros gravados — a B2 não tem vermelho, então qualquer um é defeito.
# Uso: python vira-vermelho.py <pasta_quadros>
import cv2, numpy as np, sys, os, glob
Q = sys.argv[1]
tot = 0; pior = []
arqs = sorted(glob.glob(os.path.join(Q, '*.png')))
for f in arqs:
    im = cv2.imread(f).astype(np.int32); b, g, r = im[..., 0], im[..., 1], im[..., 2]
    m = (r > g + 40) & (r > b)
    n = int(m.sum()); tot += n
    if n:
        ys, xs = np.nonzero(m); pior.append((os.path.basename(f), n, int(xs.mean()), int(ys.mean()), int(r[m].max())))
print('quadros lidos:', len(arqs), '| quadros com vermelho:', len(pior), '| pixels:', tot)
for p in sorted(pior, key=lambda x: -x[1])[:15]: print(p)
