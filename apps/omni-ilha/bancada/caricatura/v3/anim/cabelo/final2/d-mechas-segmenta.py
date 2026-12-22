# Segmenta o cabelo do B2 em mechas/linguas articuladas.
# Entrada: b2-cabelo.png (RGBA) e b2-aux.png (R = distancia da raiz) da pasta do B2.
# Saida (na pasta desta variante):
#   d-mecha1.png  RGB  R,G = tangente da espinha (0.5+0.5*t, aponta para a ponta), B = fase da mecha (0..1)
#   d-mecha2.png  RGB  R = coordenada ao longo da espinha (0 raiz, 1 ponta), G = maciez (0 dura, 1 chicoteia), B = largura local
#   d-mechas.json      pontas: posicao, tangente, fase, maciez, tamanho (para as volutas no shader)
#   d-mechas-prova.png prova visual: mechas coloridas, espinhas e pontas
# Costuras: os campos sao misturados por pesos gaussianos da distancia a cada espinha (particao da unidade),
# entao o deslocamento e continuo e nao abre buraco entre mechas.
# Uso: python d-mechas-segmenta.py <pasta_b2> <pasta_saida>
import sys, os, json, heapq
import cv2
import numpy as np

b2, saida = sys.argv[1], sys.argv[2]
cab = cv2.imread(os.path.join(b2, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED)
aux = cv2.imread(os.path.join(b2, 'b2-aux.png'), cv2.IMREAD_COLOR)  # BGR: B = sigilo, G = emissor, R = raiz
H, W = cab.shape[:2]
alfa = cab[..., 3].astype(np.float32) / 255.0
raiz = aux[..., 2].astype(np.float32) / 255.0
mask = (alfa > 0.5).astype(np.uint8)
mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))

# ---- 1. pontas: maximos locais da distancia da raiz ao longo do contorno externo ----
cs, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
c = max(cs, key=cv2.contourArea)[:, 0, :]
rc = raiz[c[:, 1], c[:, 0]]
N = len(c)
cand = []
JAN = 45
for i in range(N):
    jan = rc[[(i + k) % N for k in range(-JAN, JAN + 1)]]
    if rc[i] >= jan.max() - 1e-6 and rc[i] > 0.22 and c[i, 1] < 600:
        cand.append((rc[i], i))
cand.sort(reverse=True)
pontas = []
for r, i in cand:
    p = c[i].astype(np.float32)
    if all(np.hypot(*(p - q)) > 75 for q, _ in pontas):
        pontas.append((p, r))
pontas = pontas[:9]
print('pontas', [(int(p[0]), int(p[1]), round(float(r), 2)) for p, r in pontas])

# ---- 2. espinhas: caminho minimo da raiz ate cada ponta, preferindo o miolo da lingua ----
S = 256
f = W / S
m_s = cv2.resize(mask, (S, S), interpolation=cv2.INTER_NEAREST)
edt = cv2.distanceTransform(m_s, cv2.DIST_L2, 5)
r_s = cv2.resize(raiz, (S, S), interpolation=cv2.INTER_AREA)
custo = np.where(m_s > 0, 1.0 / (edt + 0.6) ** 1.3, 40.0)
fonte = (r_s < 0.03)
dist = np.full((S, S), np.inf)
pai = np.full((S, S, 2), -1, np.int32)
fila = []
for y, x in zip(*np.nonzero(fonte)):
    dist[y, x] = 0
    heapq.heappush(fila, (0.0, y, x))
viz = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]
while fila:
    d0, y, x = heapq.heappop(fila)
    if d0 > dist[y, x]:
        continue
    for dy, dx in viz:
        yy, xx = y + dy, x + dx
        if 0 <= yy < S and 0 <= xx < S:
            nd = d0 + 0.5 * (custo[y, x] + custo[yy, xx]) * (1.4142 if dy and dx else 1.0)
            if nd < dist[yy, xx]:
                dist[yy, xx] = nd
                pai[yy, xx] = (y, x)
                heapq.heappush(fila, (nd, yy, xx))

espinhas = []
for p, r in pontas:
    x, y = int(p[0] / f), int(p[1] / f)
    x, y = min(S - 1, x), min(S - 1, y)
    cam = [(x, y)]
    while pai[y, x, 0] >= 0:
        y, x = pai[y, x]
        cam.append((x, y))
    cam = np.array(cam[::-1], np.float32) * f + f * 0.5  # raiz -> ponta, em px da arte
    cam[-1] = p
    # suaviza (media movel) e reamostra por comprimento de arco
    k = 7
    if len(cam) > 2 * k:
        pad = np.concatenate([np.repeat(cam[:1], k, 0), cam, np.repeat(cam[-1:], k, 0)])
        ker = np.ones(2 * k + 1) / (2 * k + 1)
        cam = np.stack([np.convolve(pad[:, j], ker, 'valid') for j in range(2)], 1)
        cam[-1] = p
    seg = np.hypot(*np.diff(cam, axis=0).T)
    arco = np.concatenate([[0], np.cumsum(seg)])
    L = arco[-1]
    n = max(8, int(L / 6))
    u = np.linspace(0, L, n)
    cam = np.stack([np.interp(u, arco, cam[:, j]) for j in range(2)], 1)
    espinhas.append(cam)

# ---- 3. campos a 640 px (calculados a 320 e ampliados: sao suaves por construcao) ----
# final2: a versao anterior usava o ROTULO do ponto de espinha mais perto (distanceTransformWithLabels -> tg[ip], ip/(n-1)):
# arco e tangente constantes por celula de Voronoi, com fronteiras RETAS em leque; e a particao exp(-(d/SIG)^2) fica afiada
# longe das espinhas (largura da troca ~ SIG^2/2d), entao a fase pulava 0,31 volta numa reta vertical entre as duas linguas
# do topo. O deslocamento herdava esses saltos: fio escuro, borda cortada por reta. Agora:
#   - arco e tangente por projecao MACIA na espinha (media ponderada gaussiana pela distancia a cada ponto, relativa ao mais
#     perto): continua em todo lugar;
#   - particao entre espinhas por soft-min LINEAR exp(-(d - dmin)/TAU): a troca tem largura fixa ~3*TAU, nao afia com a distancia.
M = 640
g = M / W
Q = 320
gq = Q / W
ys, xs = np.mgrid[0:Q, 0:Q].astype(np.float32)
SIGP = 7.0      # px a 320: maciez da projecao na espinha
TAU = 11.0      # px a 320: largura da troca entre mechas
dists, arcos, tans = [], [], []
for cam in espinhas:
    cm = cam * gq
    n = len(cm)
    tg = np.gradient(cm, axis=0)
    tg /= np.maximum(np.hypot(tg[:, 0], tg[:, 1])[:, None], 1e-6)
    s_pt = np.linspace(0, 1, n)
    d2 = (xs[..., None] - cm[None, None, :, 0]) ** 2 + (ys[..., None] - cm[None, None, :, 1]) ** 2  # Q x Q x n
    dmin2 = d2.min(-1, keepdims=True)
    wpt = np.exp(-(d2 - dmin2) / (2 * SIGP * SIGP))
    wsum = wpt.sum(-1)
    arcos.append((wpt * s_pt).sum(-1) / wsum)
    tans.append(np.stack([(wpt * tg[:, 0]).sum(-1), (wpt * tg[:, 1]).sum(-1)], -1) / wsum[..., None])
    dists.append(np.sqrt(dmin2[..., 0]))
    del d2, wpt
D = np.stack(dists)
P = np.exp(-(D - D.min(0, keepdims=True)) / TAU)
P /= P.sum(0, keepdims=True)
A = (P * np.stack(arcos)).sum(0)
T = (P[..., None] * np.stack(tans)).sum(0)
T /= np.maximum(np.hypot(T[..., 0], T[..., 1])[..., None], 1e-6)
amplia = lambda x: cv2.resize(x.astype(np.float32), (M, M), interpolation=cv2.INTER_CUBIC)
A = amplia(A)
T = np.dstack([amplia(T[..., 0]), amplia(T[..., 1])])
T /= np.maximum(np.hypot(T[..., 0], T[..., 1])[..., None], 1e-6)
P = np.stack([amplia(p) for p in P])

# fase e maciez por mecha: vizinhas (ordem angular em volta da cabeca) com fase deslocada ~0,3 volta
cen = np.array([512.0, 470.0])
ang = [np.arctan2(*(cam[-1] - cen)[::-1]) for cam in espinhas]
ordem = np.argsort(ang)
fase = np.zeros(len(espinhas))
maci = np.zeros(len(espinhas))
for k, i in enumerate(ordem):
    fase[i] = (k * 0.31 + 0.07 * np.sin(k * 2.3)) % 1.0
    comp = np.hypot(*np.diff(espinhas[i], axis=0).T).sum()
    maci[i] = np.clip((comp - 180) / 260, 0, 1) * 0.7 + 0.3 * ((k * 0.618) % 1.0)
Fz = (P * fase[:, None, None]).sum(0)
Cz = (P * maci[:, None, None]).sum(0)
# largura local da lingua (para a erosao): distancia ate a borda do cabelo, normalizada
m640 = cv2.resize(mask, (M, M), interpolation=cv2.INTER_NEAREST)
larg = np.clip(cv2.distanceTransform(m640, cv2.DIST_L2, 5) / 40.0, 0, 1)
larg = cv2.GaussianBlur(larg, (0, 0), 2)

def salva(nome, r, gg, b):
    out = np.dstack([b, gg, r]) * 255
    cv2.imwrite(os.path.join(saida, nome), np.clip(out + 0.5, 0, 255).astype(np.uint8))

# campos suaves: um borrao leve tira a quina da particao
T0 = cv2.GaussianBlur(T, (0, 0), 3)
T0 /= np.maximum(np.hypot(T0[..., 0], T0[..., 1])[..., None], 1e-6)
salva('d-mecha1.png', 0.5 + 0.5 * T0[..., 0], 0.5 + 0.5 * T0[..., 1], cv2.GaussianBlur(Fz, (0, 0), 3))
salva('d-mecha2.png', cv2.GaussianBlur(A, (0, 0), 2), cv2.GaussianBlur(Cz, (0, 0), 3), larg)

# pontas para o shader (coordenadas da arte 0..1)
lista = []
for i, cam in enumerate(espinhas):
    p = cam[-1]
    tg = cam[-1] - cam[-4]
    tg /= max(np.hypot(*tg), 1e-6)
    pm = (cam[-6] * g).astype(int)
    tam = float(cv2.distanceTransform(m640, cv2.DIST_L2, 5)[min(M - 1, pm[1]), min(M - 1, pm[0])]) / M
    lista.append({'x': float(p[0] / W), 'y': float(p[1] / H), 'tx': float(tg[0]), 'ty': float(tg[1]),
                  'r': float(raiz[min(H - 1, int(p[1])), min(W - 1, int(p[0]))]),
                  'fase': float(fase[i]), 'maci': float(maci[i]), 'tam': max(0.012, min(0.04, tam)),
                  'comp': float(np.hypot(*np.diff(cam, axis=0).T).sum() / W)})
json.dump(lista, open(os.path.join(saida, 'd-mechas.json'), 'w'), indent=1)

# prova
cores = np.array([[255, 90, 90], [90, 255, 120], [90, 140, 255], [255, 220, 80], [240, 90, 255], [80, 240, 240], [255, 150, 60], [170, 255, 90], [200, 200, 255]], np.float32)
dono = np.argmax(P, 0)
a640 = cv2.resize(alfa, (M, M))
prova = (cores[dono % len(cores)] * (0.35 + 0.65 * A[..., None]) * a640[..., None]).astype(np.uint8)
for cam in espinhas:
    pts = np.round(cam * g).astype(np.int32)
    cv2.polylines(prova, [pts.reshape(-1, 1, 2)], False, (255, 255, 255), 1)
    cv2.circle(prova, tuple(pts[-1]), 5, (255, 255, 255), -1)
cv2.imwrite(os.path.join(saida, 'd-mechas-prova.png'), prova)
print('mechas', len(espinhas), 'fases', np.round(fase, 2).tolist(), 'maciez', np.round(maci, 2).tolist())
