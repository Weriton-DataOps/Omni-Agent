# Prepara as camadas da virada 2.5D a partir das camadas do B2 (sem arte nova).
#   b25-face.png     RGBA  rosto SEM orelhas e SEM o sigilo pintado (o sigilo passa a ser desenhado pelo shader, na superfície)
#   b25-orelhas.png  RGBA  só as duas orelhas
#   b25-perfil.json  por linha da arte: centro e meia-largura do rosto (secção transversal do "elipsoide")
#   b25-prova.png    prova visual (face verde, orelhas vermelhas, borda ajustada em branco)
# Uso: python base25-camadas.py <pasta>
import sys, os, json
import cv2
import numpy as np

p = sys.argv[1]
ros = cv2.imread(os.path.join(p, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)  # BGRA, alfa reto
aux = cv2.imread(os.path.join(p, 'b2-aux.png'), cv2.IMREAD_COLOR).astype(np.float32) / 255.0   # BGR: B=sigilo, G=emissor, R=raiz
H, W = ros.shape[:2]
alfa = ros[..., 3] / 255.0
m = alfa > 0.5

# 1. bordas do rosto por linha; nas linhas das orelhas (562..724) a borda vem de um ajuste cúbico das linhas limpas vizinhas
E0, E1 = 560, 726
L = np.full(H, np.nan); R = np.full(H, np.nan)
for y in range(H):
    xs = np.nonzero(m[y])[0]
    if len(xs): L[y], R[y] = xs.min(), xs.max() + 1
limpas = np.r_[470:E0, E1:820]
for borda in (L, R):
    c = np.polyfit(limpas, borda[limpas], 3)
    ys = np.arange(E0, E1)
    borda[E0:E1] = np.polyval(c, ys)
print('borda y=600', L[600], R[600], 'y=680', L[680], R[680])

# 2. orelhas = rosto fora da borda ajustada, nas linhas das orelhas (transição de 2 px)
xx = np.arange(W)[None, :].astype(np.float32)
fora = np.zeros((H, W), np.float32)
for y in range(E0 - 4, E1 + 4):
    if np.isnan(L[y]): continue
    fora[y] = np.clip((L[y] - xx[0]) / 2.0 + 0.5, 0, 1) + np.clip((xx[0] - R[y]) / 2.0 + 0.5, 0, 1)
fora = np.clip(fora, 0, 1)
a_ore = alfa * fora
a_face = alfa * (1 - fora)

# 3. tira o sigilo pintado (e o halo) do rosto: inpaint numa máscara dilatada
sig = aux[..., 0]
reg = (cv2.dilate((sig > 0.02).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (75, 75))) > 0)
bgr = ros[..., :3].clip(0, 255).astype(np.uint8)
# fora do rosto o RGB guarda cor de cabelo: troca por obsidiana escura antes do inpaint, senão ele puxa claro do bico da testa
escuro = np.median(bgr[(alfa > 0.95) & ~reg & (np.arange(H)[:, None] < 760)], axis=0)
fonte = np.where((alfa < 0.95)[..., None], escuro, bgr).astype(np.uint8)
lisa = cv2.inpaint(fonte, reg.astype(np.uint8) * 255, 15, cv2.INPAINT_TELEA)
# o halo é suave: mistura com borda macia para não deixar costura
suave = cv2.GaussianBlur(reg.astype(np.float32), (0, 0), 8)
suave = np.clip(suave * 1.4, 0, 1)[..., None]
cor_face = bgr.astype(np.float32) * (1 - suave) + lisa.astype(np.float32) * suave

def salva(nome, cor, a):
    cv2.imwrite(os.path.join(p, nome), np.dstack([cor, a[..., None] * 255]).clip(0, 255).astype(np.uint8))

salva('b25-face.png', cor_face, a_face)
salva('b25-orelhas.png', ros[..., :3], a_ore)

# cabelo: atrás das orelhas o B2 tinha preenchimento escondido (inpaint com cor errada); quando a orelha de trás
# recolhe, aquilo aparece. Zera o alfa do cabelo onde havia orelha.
cab = cv2.imread(os.path.join(p, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
ore_d = cv2.dilate((a_ore > 0.02).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))).astype(np.float32)
ore_d = cv2.GaussianBlur(ore_d, (0, 0), 1.5)
cab[..., 3] *= (1 - ore_d)
cv2.imwrite(os.path.join(p, 'b25-cabelo.png'), cab.clip(0, 255).astype(np.uint8))

# 4. perfil: N amostras de y em [Y0, Y1]; acima da testa (linha do cabelo) usa a secção da linha 470 (crânio continua sob o cabelo)
Y0, Y1, N = 0.36, 0.94, 96
perf = []
for i in range(N):
    yy = int(round((Y0 + (Y1 - Y0) * i / (N - 1)) * H))
    yy = min(max(yy, 470), 912)
    cx = (L[yy] + R[yy]) / 2 / W
    hw = (R[yy] - L[yy]) / 2 / W
    perf.append([round(float(cx), 5), round(float(hw), 5)])
json.dump({'y0': Y0, 'y1': Y1, 'n': N, 'cxhw': perf}, open(os.path.join(p, 'b25-perfil.json'), 'w'))

# 5. prova
pv = np.zeros((H, W, 3), np.float32)
pv[..., 1] = a_face * 150
pv[..., 2] = a_ore * 255
pv[..., 0] = np.maximum(pv[..., 0], sig * 255)
for y in range(400, 915):
    if not np.isnan(L[y]):
        for x in (L[y], R[y]):
            pv[y, int(x) - 1:int(x) + 1] = 255
cv2.imwrite(os.path.join(p, 'b25-prova.png'), pv.astype(np.uint8))
print('ok orelhas px', int((a_ore > 0.5).sum()), 'face px', int((a_face > 0.5).sum()))
