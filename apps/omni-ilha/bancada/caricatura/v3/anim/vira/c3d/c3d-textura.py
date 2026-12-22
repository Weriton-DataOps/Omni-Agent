# Texturas do cabelo r2 a partir da arte B2 (mesmo enquadramento da tela: X=(px-515)/154.2, Y=(629-py)/154.2)
#   tex/cor.webp    pintura do cabelo vista de frente (cor reta, estendida para fora da mÃ¡scara)
#   tex/costas.webp a mesma pintura "penteada para baixo" para a nuca (o buraco do rosto vira cabelo caindo)
#   tex/campo.png   R,G = distÃ¢ncia com sinal da mÃ¡scara do volume do cabelo (16 bits, Â±1.5 unidades)
#                   B   = distÃ¢ncia com sinal da mÃ¡scara do rosto (8 bits, Â±0.5) -> corte da testa e costura
#   prova/textura.png  prova visual
#   imprime a tabela de meia-largura do rosto (para o crÃ¢nio)
# uso: c3d-textura.py
import os, cv2, numpy as np
c = os.path.dirname(os.path.abspath(__file__))
anim = os.path.join(c, '..', '..')
cab = cv2.imread(os.path.join(anim, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
ros = cv2.imread(os.path.join(anim, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
H, W = cab.shape[:2]
ESC, CX, CY = 154.2, 515.0, 629.0
def lin(Y): return int(round(CY - Y * ESC))
ys = np.arange(H)[:, None].astype(np.float32); xs = np.arange(W)[None, :].astype(np.float32)
Yg = (CY - ys) / ESC + 0 * xs; Xg = (xs - CX) / ESC + 0 * ys

a_cab = cab[..., 3] / 255.0
a_ros = ros[..., 3] / 255.0
bgr = cab[..., :3]
lum = bgr @ np.array([0.114, 0.587, 0.299], np.float32)
rosto = a_ros > 0.5
# tira as orelhas da mÃ¡scara do rosto (sÃ³ para a tabela e o corte: as orelhas sÃ£o SDF prÃ³prias)
# meia-largura por linha medida onde nÃ£o hÃ¡ orelha (Y>0.42 ou Y<-0.72), interpolada na faixa das orelhas
mw = np.zeros(H, np.float32); ok = np.zeros(H, bool)
for r in range(H):
    Y = (CY - r) / ESC
    xr = np.nonzero(rosto[r])[0]
    if len(xr) and (Y > 0.56 or Y < -0.74):
        mw[r] = (xr.max() - xr.min()) / 2 / ESC; ok[r] = True
lin_ok = np.nonzero(ok)[0]
dentro_y = np.nonzero(rosto.any(1))[0]
for r in range(dentro_y.min(), dentro_y.max() + 1):
    if not ok[r]: mw[r] = np.interp(r, lin_ok, mw[lin_ok])
face = rosto & (np.abs(Xg) <= mw[:, None])
face = cv2.morphologyEx(face.astype(np.uint8), cv2.MORPH_OPEN, np.ones((9, 9), np.uint8)) > 0

# ---- mÃ¡scara do volume do cabelo: cabelo pintado + o que fica atrÃ¡s do rosto acima de Y=0.45 ----
cabelo = (a_cab > 0.5) & (lum > 55)
cabelo = cabelo & ~((Yg < 0.62) & rosto)          # fora a sujeira escura do inpaint nas orelhas
vol = cabelo & ~face                               # o rosto e a nuca ficam com a casca rente ao crânio
vol = cv2.GaussianBlur(vol.astype(np.float32), (0, 0), 1.2) > 0.5
n, rot, est, _ = cv2.connectedComponentsWithStats(vol.astype(np.uint8))
vol = rot == (1 + np.argmax(est[1:, cv2.CC_STAT_AREA]))

def sdf(m):
    m = m.astype(np.uint8)
    fora = cv2.distanceTransform(1 - m, cv2.DIST_L2, 5)
    dentro = cv2.distanceTransform(m, cv2.DIST_L2, 5)
    return (fora - dentro) / ESC
d_vol = sdf(vol); d_face = sdf(face)

# ---- cor: estende a pintura para fora (preenchimento por borrÃµes normalizados) ----
def estende(cor, peso):
    out = cor.copy(); feito = peso > 0.5
    for s in (1.5, 3, 6, 12, 24, 48, 96):
        num = cv2.GaussianBlur(cor * peso[..., None], (0, 0), s); den = cv2.GaussianBlur(peso, (0, 0), s)
        novo = (~feito) & (den > 0.02)
        out[novo] = num[novo] / den[novo][:, None]; feito = feito | novo
    return out
peso = (cabelo & (a_cab > 0.9)).astype(np.float32)
cor = estende(bgr, peso)

# ---- costas: em cada coluna que cruza o rosto, estica o cabelo de cima atÃ© Y=0.45 ----
alvo = lin(0.45)
topo_cab = np.full(W, H, np.float32); topo_ros = np.full(W, float(alvo), np.float32)
for x in range(W):
    col = np.nonzero(cabelo[:, x])[0]
    if len(col): topo_cab[x] = col.min()
    f = np.nonzero(face[:, x])[0]
    if len(f): topo_ros[x] = min(f.min(), alvo)
topo_ros = cv2.GaussianBlur(topo_ros[None, :], (0, 0), 30)[0]
mx = np.zeros((H, W), np.float32); my = np.zeros((H, W), np.float32)
for x in range(W):
    t, f = topo_cab[x], topo_ros[x]
    r = np.arange(H, dtype=np.float32)
    if t < f - 4:
        k = (f - t) / max(alvo - t, 1.0)
        src = np.where(r <= alvo, t + (r - t) * k, r - alvo + f)
        src = np.where(r < t, r, src)
    else:
        src = r
    my[:, x] = src; mx[:, x] = x
costas = cv2.remap(cor, mx, my, cv2.INTER_LINEAR)

os.makedirs(os.path.join(c, 'tex'), exist_ok=True)
def u8(v): return np.clip(v, 0, 255).astype(np.uint8)
cv2.imwrite(os.path.join(c, 'tex', 'cor.webp'), u8(cor), [cv2.IMWRITE_WEBP_QUALITY, 92])
cv2.imwrite(os.path.join(c, 'tex', 'costas.webp'), u8(costas), [cv2.IMWRITE_WEBP_QUALITY, 88])
N = 512
dv = cv2.resize(d_vol, (N, N), interpolation=cv2.INTER_AREA)
df = cv2.resize(d_face, (N, N), interpolation=cv2.INTER_AREA)
v16 = np.clip((dv + 1.5) / 3.0, 0, 1) * 65535.0
v16 = np.round(v16).astype(np.uint32)
hi = (v16 >> 8).astype(np.uint8); lo = (v16 & 255).astype(np.uint8)
fb = u8(np.clip((df + 0.5), 0, 1) * 255.0)
cv2.imwrite(os.path.join(c, 'tex', 'campo.png'), np.dstack([fb, lo, hi]))   # BGR -> R=hi G=lo B=rosto

# ---- tabela de meia-largura do rosto (Y de -1.92 a 1.68, passo 0.2), mÃ©dia esquerda/direita ----
tab = []
for i in range(19):
    Y = -1.92 + 0.2 * i
    r = lin(Y)
    if r < 0 or r >= H: tab.append(0.0); continue
    xsr = np.nonzero(face[r])[0]
    if len(xsr) == 0: tab.append(0.0); continue
    tab.append(round(float((xsr.max() - xsr.min()) / 2 / ESC) - 0.03, 3))
print('meia-largura', tab)
fy = np.nonzero(face.any(1))[0]; print('rosto Y', (CY - fy.max()) / ESC, (CY - fy.min()) / ESC)
cy = np.nonzero(vol.any(1))[0]; cx = np.nonzero(vol.any(0))[0]
print('volume X', (cx.min() - CX) / ESC, (cx.max() - CX) / ESC, 'Y', (CY - cy.max()) / ESC, (CY - cy.min()) / ESC)
prova = np.zeros((H, W * 3, 3), np.uint8)
prova[:, :W] = u8(cor * vol[..., None] + 30 * face[..., None])
prova[:, W:2 * W] = u8(costas)
z = np.clip(0.5 + dv[:, :, None] * 0 , 0, 1)
prova[:, 2 * W:, 2] = u8(np.clip(0.5 - d_vol * 1.5, 0, 1) * 255); prova[:, 2 * W:, 1] = u8(np.clip(0.5 - d_face * 3, 0, 1) * 255)
cv2.imwrite(os.path.join(c, 'prova', 'textura.png'), cv2.resize(prova, (W * 3 // 2, H // 2)))
for k in ('cor.webp', 'costas.webp', 'campo.png'): print(k, os.path.getsize(os.path.join(c, 'tex', k)) // 1024, 'KB')
