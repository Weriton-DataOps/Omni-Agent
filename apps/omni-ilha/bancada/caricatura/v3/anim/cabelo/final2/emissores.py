# Emissores das baforadas: pontos espalhados pelo contorno de cima do cabelo (nao so as 8 pontas), com normal para fora,
# posicao na espinha, fase e maciez da mecha (para o JS replicar o deslocamento do shader), tom medio da tinta ali e peso.
# Uso: python emissores.py <pasta_b2> <pasta_variante>   ->  emissores.json
import sys, os, json
import cv2
import numpy as np

b2, pasta = sys.argv[1], sys.argv[2]
cab = cv2.imread(os.path.join(b2, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32) / 255
aux = cv2.imread(os.path.join(b2, 'b2-aux.png'), cv2.IMREAD_COLOR).astype(np.float32) / 255
m1 = cv2.imread(os.path.join(pasta, 'd-mecha1.png'), cv2.IMREAD_COLOR).astype(np.float32) / 255
m2 = cv2.imread(os.path.join(pasta, 'd-mecha2.png'), cv2.IMREAD_COLOR).astype(np.float32) / 255
H = cab.shape[0]
alfa = cab[..., 3]
lum = (cab[..., 2] * 0.299 + cab[..., 1] * 0.587 + cab[..., 0] * 0.114)
borr = cv2.GaussianBlur(alfa, (0, 0), 6)
gy, gx = np.gradient(borr)

cont, _ = cv2.findContours((alfa > 0.5).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
c = max(cont, key=len)[:, 0, :]
pts = []
for i in range(0, len(c), 5):
    x, y = int(c[i][0]), int(c[i][1])
    nx, ny = -gx[y, x], -gy[y, x]
    l = np.hypot(nx, ny)
    if l < 1e-6:
        continue
    nx, ny = nx / l, ny / l
    r = float(aux[y, x, 2])
    if r < 0.38 or ny > -0.15:
        continue
    # amostra dos campos um pouco para dentro (dentro da lingua)
    xi, yi = int(np.clip(x - nx * 8, 0, H - 1)), int(np.clip(y - ny * 8, 0, H - 1))
    q = lambda im: im[int(yi * im.shape[0] / H), int(xi * im.shape[1] / H)]
    a1, a2 = q(m1), q(m2)
    tx, ty = a1[2] * 2 - 1, a1[1] * 2 - 1
    tl = max(1e-6, float(np.hypot(tx, ty)))
    # tom medio da tinta num disco para dentro
    xs, ys = int(np.clip(x - nx * 16, 0, H - 1)), int(np.clip(y - ny * 16, 0, H - 1))
    ja = alfa[max(0, ys - 10):ys + 11, max(0, xs - 10):xs + 11]
    jl = lum[max(0, ys - 10):ys + 11, max(0, xs - 10):xs + 11]
    tom = float((jl * ja).sum() / max(1e-3, ja.sum()))
    s = float(a2[2])
    peso = (r ** 4) * (0.35 + s) * (0.5 - ny * 0.5)
    pts.append(dict(x=x / H, y=y / H, nx=float(nx), ny=float(ny), tx=float(tx / tl), ty=float(ty / tl), s=s,
                    fase=float(a1[0]), maci=float(a2[1]), r=r, tom=tom, peso=float(peso)))

# desbasta para no maximo 48, espalhados ao longo do contorno
if len(pts) > 48:
    idx = np.linspace(0, len(pts) - 1, 48).round().astype(int)
    pts = [pts[i] for i in idx]
tot = sum(p['peso'] for p in pts)
for p in pts:
    p['peso'] = round(p['peso'] / tot, 5)
    for k in list(p):
        p[k] = round(p[k], 4) if k != 'peso' else p[k]
json.dump(pts, open(os.path.join(pasta, 'emissores.json'), 'w'), indent=0)
print(len(pts), 'emissores; y min', min(p['y'] for p in pts), 'tom', min(p['tom'] for p in pts), max(p['tom'] for p in pts))
# prova visual
prova = (cab[..., :3] * alfa[..., None] * 255).astype(np.uint8).copy()
for p in pts:
    x, y = int(p['x'] * H), int(p['y'] * H)
    cv2.circle(prova, (x, y), int(3 + 60 * p['peso']), (0, 0, 255), 2)
    cv2.line(prova, (x, y), (int(x + p['nx'] * 25), int(y + p['ny'] * 25)), (0, 255, 255), 1)
cv2.imwrite(os.path.join(pasta, 'emissores-prova.png'), cv2.resize(prova, (512, 512), interpolation=cv2.INTER_AREA))
