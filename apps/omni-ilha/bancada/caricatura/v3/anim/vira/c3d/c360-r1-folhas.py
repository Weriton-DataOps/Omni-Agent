# folhas do C360: em cima as poses paradas (giro inteiro a cada 30 graus + olhar cima/baixo), embaixo quadros do
# vídeo durante o giro de 360 (a cada 5 quadros = 1/6 s). Rótulo em cada célula.
# uso: c360-folhas.py <saida.png> <pasta_poses> <pasta_quadros>
import sys, os, cv2, numpy as np
out, poses, quadros = sys.argv[1], sys.argv[2], sys.argv[3]
W = 256
def cel(p, rot):
    im = cv2.resize(cv2.imread(p), (W, W), interpolation=cv2.INTER_AREA)
    cv2.putText(im, rot, (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 220, 255), 1, cv2.LINE_AA)
    return im
def grade(ims, cols, titulo):
    rows = (len(ims) + cols - 1) // cols
    g = np.full((rows * W + 30, cols * W, 3), (24, 21, 20), np.uint8)
    cv2.putText(g, titulo, (8, 21), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (235, 235, 235), 1, cv2.LINE_AA)
    for k, im in enumerate(ims):
        r, c = divmod(k, cols); g[30 + r * W:30 + (r + 1) * W, c * W:(c + 1) * W] = im
    return g
nomes = sorted(f for f in os.listdir(poses) if f.endswith('.png'))
ordem = [n for n in nomes if len(n) == 8] + [n for n in nomes if len(n) > 8]   # p000..p330, depois as com pitch
def rot(n):
    b = n[:-4]; y = int(b[1:4]) * (-1 if b[0] == 'm' else 1); s = 'yaw %d' % y
    if len(b) > 4: s += ' pitch %s%d' % ('+' if b[4] == 'c' else '-', int(b[5:]))
    return s
a = grade([cel(os.path.join(poses, n), rot(n)) for n in ordem], 8, 'poses paradas: giro a cada 30 graus e olhar para cima/baixo')
qs = list(range(139, 139 + 5 * 24, 5))   # t = 4,6 s a 8,6 s (o giro inteiro)
b = grade([cel(os.path.join(quadros, '%04d.png' % q), 't=%.2fs' % ((q - 1) / 30)) for q in qs], 8, 'video: o giro de 360 quadro a quadro (a cada 1/6 s)')
cv2.imwrite(out, np.vstack([a, b]))
