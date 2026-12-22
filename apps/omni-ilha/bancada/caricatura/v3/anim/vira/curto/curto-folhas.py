# Folhas do giro curto: curto-tira.png (poses-chave do video, rotuladas) e curto-extremos.png (3x3 parado + B2 ao lado do centro)
# Uso: python -E -P curto-folhas.py <pasta_quadros> <pasta_poses_3x3> <pasta_saida> [fps=30]
import sys, os, json
import cv2
import numpy as np

qd, pp, out = sys.argv[1:4]
fps = float(sys.argv[4]) if len(sys.argv) > 4 else 30.0
est = json.load(open(os.path.join(qd, 'estado.json')))
FUNDO = (24, 21, 20)


def rotulo(im, linhas, cor=(225, 228, 235)):
    y = 26
    for i, t in enumerate(linhas):
        cv2.putText(im, t, (12, y), cv2.FONT_HERSHEY_SIMPLEX, 0.62 if i == 0 else 0.5, cor if i == 0 else (165, 172, 185), 1, cv2.LINE_AA)
        y += 24
    return im


# ---------- tira: um quadro por pose do roteiro (no meio de cada segura) ----------
poses = [('frente', 0.6), ('esquerda + rolagem', 2.4), ('cima', 4.4), ('direita + rolagem', 6.5), ('baixo', 8.6), ('volta', 11.2)]
cel = []
for nome, t in poses:
    q = int(round(t * fps)) + 1
    e = est[q - 1]
    im = cv2.imread(os.path.join(qd, '%04d.png' % q))
    im = np.vstack([np.full((76, 420, 3), FUNDO, np.uint8), cv2.resize(im, (420, 420), interpolation=cv2.INTER_AREA)])
    rotulo(im,[nome, 'q%d  t=%.2fs' % (q, e['t']), 'yaw %+.1f  pit %+.1f  rol %+.1f' % (e['yaw'], e['pit'], e['rol'])])
    cel.append(im)
tira = np.vstack([np.hstack(cel[:3]), np.hstack(cel[3:])])
cv2.imwrite(os.path.join(out, 'curto-tira.png'), tira)

# ---------- extremos 3x3: linhas = aceno neutro/cima/baixo, colunas = guinada -max/0/+max ----------
L = 400
lin = []
for p, np_ in ((0, 'neutro'), (12, 'cima'), (-12, 'baixo')):
    row = []
    for y in (-20, 0, 20):
        im = cv2.imread(os.path.join(pp, 'pose_%d_%d.png' % (y, p)))
        im = cv2.resize(im, (L, L), interpolation=cv2.INTER_AREA)
        rotulo(im, ['yaw %+d  pit %+d (%s)' % (y, p, np_)])
        row.append(im)
    if p == 0:
        # referencia B2 recortada no mesmo enquadramento do render (ORIG -0.10,-0.13, ESC 1.2), so ao lado do centro
        b = cv2.imread(os.path.join(out, 'b2-arte.png'))
        B = b.shape[0]
        x0, y0, x1, y1 = -0.10, -0.13, 1.10, 1.07
        pad = np.full((int(1.2 * B), int(1.2 * B), 3), FUNDO, np.uint8)
        ox, oy = int(0.10 * B), int(0.13 * B)
        h = min(B, pad.shape[0] - oy)
        pad[oy:oy + h, ox:ox + B] = b[:h]
        ref = cv2.resize(pad, (L, L), interpolation=cv2.INTER_AREA)
        rotulo(ref, ['B2 (referencia, lei)'], (120, 210, 255))
        row.append(np.full((L, 6, 3), 255, np.uint8)); row.append(ref)
    else:
        row.append(np.full((L, 6, 3), 255, np.uint8)); row.append(np.full((L, L, 3), FUNDO, np.uint8))
    lin.append(np.hstack(row))
cv2.imwrite(os.path.join(out, 'curto-extremos.png'), np.vstack(lin))
print('folhas ok')
