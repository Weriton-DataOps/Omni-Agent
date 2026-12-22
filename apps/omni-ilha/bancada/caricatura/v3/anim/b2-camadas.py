# Separa a arte B2 em camadas para a animação na GPU:
#   b2-cabelo.png  RGBA  cabelo (com o pedaço escondido atrás do rosto preenchido por inpaint)
#   b2-rosto.png   RGBA  rosto de obsidiana + orelhas + sigilo (rígido)
#   b2-aux.png     RGBA  R = distância da raiz (0 no couro, 1 nas pontas), G = alfa do cabelo borrado (emissor de fumaça),
#                        B = máscara do sigilo, A = brilho do sigilo (borrado)
#   b2-mascara-prova.png  prova visual da separação
# Uso: python b2-camadas.py <arte.png> <pasta_saida>
import sys, os
import cv2
import numpy as np

arte, saida = sys.argv[1], sys.argv[2]
im = cv2.imread(arte, cv2.IMREAD_COLOR)[:, :, ::-1].astype(np.float32)
H, W, _ = im.shape
fundo = np.median(np.concatenate([im[:40, :40].reshape(-1, 3), im[-40:, -40:].reshape(-1, 3), im[:40, -40:].reshape(-1, 3)]), axis=0)
print('fundo', fundo)

R, G, B = im[..., 0], im[..., 1], im[..., 2]
lum = 0.299 * R + 0.587 * G + 0.114 * B
dif = np.abs(im - fundo).max(axis=2)


def preenche_buracos(m):
    m = m.astype(np.uint8)
    inv = (1 - m).copy()
    cc = np.zeros((H + 2, W + 2), np.uint8)
    cv2.floodFill(inv, cc, (0, 0), 2)
    return (m == 1) | (inv == 1)


# 1. silhueta inteira (tudo que não é fundo): rosto é MAIS escuro que o fundo, cabelo mais claro; o contorno azul fecha o rosto
sil = dif > 6
sil = cv2.morphologyEx(sil.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
sil = preenche_buracos(sil)
n, rot, est, _ = cv2.connectedComponentsWithStats(sil.astype(np.uint8))
maior = 1 + np.argmax(est[1:, cv2.CC_STAT_AREA])
sil = rot == maior

# 2. o que tem cor de cabelo: azul saturado ou claro
cabeloso = ((B > 80) & (B - R > 55)) | (lum > 175)

# 3. rosto + orelhas = parte escura da silhueta conectada às sementes do rosto e das orelhas
# rosto: preto ou cinza-azulado pouco saturado (reflexo vítreo); cabelo e contorno têm B-R alto ou são quase brancos
escuro = sil & ((((B - R) < 55) & (lum < 175)) | (lum < 40))
escuro = cv2.morphologyEx(escuro.astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
n, rot, est, _ = cv2.connectedComponentsWithStats(escuro)
sementes = [(512, 760), (420, 640), (600, 640), (325, 640), (705, 640), (512, 860)]
ids = {rot[y, x] for x, y in sementes if rot[y, x] > 0}
print('componentes do rosto', ids, [est[i, cv2.CC_STAT_AREA] for i in ids])
rosto = np.isin(rot, list(ids))
# fecha o sigilo e os reflexos dentro do rosto, e engole o contorno azul fino
rosto = cv2.morphologyEx(rosto.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (25, 25))) > 0
rosto = preenche_buracos(rosto)
rosto_d = cv2.dilate(rosto.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))) > 0
rosto = rosto_d & sil  # contorno azul do rosto fica no rosto
# o contorno pode passar do limite com o cabelo: no topo (linha do cabelo) não deixa invadir pixel claro de cabelo
topo = np.zeros_like(rosto)
topo[:470] = True
rosto = rosto & ~(topo & cabeloso & ~cv2.erode(rosto.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool))

# abaixo das orelhas não existe cabelo: sobra de contorno vai para o rosto
baixo = np.zeros_like(rosto)
baixo[640:] = True
rosto = rosto | (sil & baixo)

# 4. cabelo = silhueta menos rosto; alfa suave nas bordas com o fundo
a_sil = np.clip((dif - 4) / 18.0, 0, 1)
a_sil = np.maximum(a_sil, cv2.erode(sil.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32))
cabelo = sil & ~rosto
a_cab = np.where(cabelo, a_sil, 0).astype(np.float32)
# cor do cabelo "desmisturada" do fundo (alfa reto)
cor_cab = (im - fundo * (1 - a_cab[..., None])) / np.maximum(a_cab[..., None], 1e-3)
cor_cab = np.clip(cor_cab, 0, 255)
# preenche o cabelo escondido atrás do rosto (faixa larga), para não abrir buraco quando o cabelo balança
faixa = (cv2.dilate(cabelo.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (91, 91))) > 0) & rosto & ~baixo
src = np.clip(cor_cab, 0, 255).astype(np.uint8)
buraco = (rosto | (a_cab < 0.5)).astype(np.uint8) * 255
# só pinta dentro do rosto; o resto do fundo não importa
pint = cv2.inpaint(src[..., ::-1].copy(), (rosto.astype(np.uint8) * 255), 21, cv2.INPAINT_TELEA)[..., ::-1]
cor_cab = np.where(faixa[..., None], pint.astype(np.float32), cor_cab)
a_cab = np.where(faixa, np.clip(cv2.GaussianBlur(faixa.astype(np.float32), (0, 0), 6) * 1.6, 0, 1), a_cab)
a_cab = np.where(rosto & ~faixa, 0, a_cab)

# 5. rosto RGBA (borda levemente suavizada)
a_ros = cv2.GaussianBlur(rosto.astype(np.float32), (0, 0), 1.0)
a_ros = np.minimum(a_ros, np.maximum(a_sil, cv2.erode(rosto.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32)))
cor_ros = (im - fundo * (1 - a_ros[..., None])) / np.maximum(a_ros[..., None], 1e-3)
cor_ros = np.clip(cor_ros, 0, 255)

# 6. sigilo: pixels claros e cianos dentro do rosto
sig = rosto & (lum > 90) & (B > 120)
sig = sig & (cv2.erode(rosto.astype(np.uint8), np.ones((31, 31), np.uint8)) > 0)  # tira reflexo da borda
caixa = np.zeros_like(sig)
caixa[440:695, 445:590] = True  # o sigilo mora no centro da testa; o reflexo cinza fica fora desta caixa
sig = sig & caixa & ((G - R > 25) | (lum > 200))
sig_f = np.clip((lum - 60) / 150.0, 0, 1) * sig
sig_f = cv2.GaussianBlur(sig_f.astype(np.float32), (0, 0), 0.8)
brilho = cv2.GaussianBlur(sig.astype(np.float32), (0, 0), 14)
brilho = brilho / max(brilho.max(), 1e-3)
ys, xs = np.nonzero(sig)
print('sigilo bbox', xs.min(), xs.max(), ys.min(), ys.max())

# 7. distância da raiz: distância (px) até o rosto, normalizada; pontas mais altas ~1
dist = cv2.distanceTransform((~rosto).astype(np.uint8), cv2.DIST_L2, 5)
# o cabelo também se prende na "caixa craniana" escondida: elipse acima do rosto
crânio = np.zeros((H, W), np.uint8)
cv2.ellipse(crânio, (512, 470), (190, 80), 0, 0, 360, 1, -1)
dist2 = cv2.distanceTransform((1 - (crânio | rosto.astype(np.uint8))).astype(np.uint8), cv2.DIST_L2, 5)
raiz = np.clip(dist2 / 330.0, 0, 1)

emissor = cv2.GaussianBlur(np.where(cabelo, a_cab, 0).astype(np.float32), (0, 0), 10)

def salva(nome, rgba):
    cv2.imwrite(os.path.join(saida, nome), cv2.cvtColor(np.clip(rgba, 0, 255).astype(np.uint8), cv2.COLOR_RGBA2BGRA))

salva('b2-cabelo.png', np.dstack([cor_cab, a_cab * 255]))
salva('b2-rosto.png', np.dstack([cor_ros, a_ros * 255]))
# aux sem canal alfa: o navegador desmultiplicaria RGB por A e perderia os dados; o brilho do sigilo sai do mipmap na GPU
cv2.imwrite(os.path.join(saida, 'b2-aux.png'), np.dstack([sig_f * 255, emissor * 255, raiz * 255]).clip(0, 255).astype(np.uint8))

# prova: cabelo em vermelho, rosto em verde, sigilo em branco, raiz como brilho
prova = np.zeros((H, W, 3), np.float32)
prova[..., 0] = a_cab * (80 + 175 * raiz)
prova[..., 1] = a_ros * 160
prova = np.maximum(prova, sig_f[..., None] * 255)
cv2.imwrite(os.path.join(saida, 'b2-mascara-prova.png'), prova[..., ::-1].astype(np.uint8))
print('ok', 'rosto px', int(rosto.sum()), 'cabelo px', int(cabelo.sum()))
